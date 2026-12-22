const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const {
  handleStartupFailure,
  runOptionalStep,
  shouldStartHidden,
  windowsAppId,
} = require("../src/main/startup.cjs");

test("só começa oculto quando o Windows abriu e a opção está ligada", () => {
  const fromWindows = ["app.exe", "--hidden"];
  assert.equal(shouldStartHidden(fromWindows, { startMinimized: true }), true);
  assert.equal(shouldStartHidden(fromWindows, { startMinimized: false }), false);
  assert.equal(shouldStartHidden(["app.exe"], { startMinimized: true }), false);
});

test("etapa opcional que falha é registrada e não interrompe a abertura", async () => {
  const logged = [];
  const logger = { error: async (...args) => logged.push(args) };
  assert.equal(await runOptionalStep(logger, "ok", async () => 7), 7);
  const failure = new Error("disco");
  assert.equal(await runOptionalStep(logger, "async", async () => { throw failure; }), undefined);
  assert.equal(await runOptionalStep(logger, "sync", () => { throw failure; }), undefined);
  assert.deepEqual(logged, [
    ["startup_step_failed", failure, { step: "async" }],
    ["startup_step_failed", failure, { step: "sync" }],
  ]);
});

test("a versão de desenvolvimento não toma o lugar do app instalado no menu Iniciar", () => {
  const builder = fs.readFileSync(path.join(__dirname, "..", "electron-builder.yml"), "utf8");
  const installed = windowsAppId({ isPackaged: true });
  assert.equal(installed, builder.match(/^appId: (\S+)/m)[1]);
  assert.notEqual(windowsAppId({ isPackaged: false }), installed);
});

function setup(overrides = {}) {
  const calls = [];
  return {
    calls,
    context: {
      app: { exit: (code) => calls.push(["exit", code]) },
      dialog: { showErrorBox: (title, body) => calls.push(["dialog", title, body]) },
      logger: { error: async (event) => calls.push(["log", event]) },
      windowManager: undefined,
      automatedRun: false,
      ...overrides,
    },
  };
}

test("falha na abertura sem janela avisa e encerra, em vez de sumir", async () => {
  const { calls, context } = setup();
  await handleStartupFailure(new Error("x"), context);
  assert.deepEqual(calls.map((call) => call[0]), ["log", "dialog", "exit"]);
  assert.match(calls[1][1], /não conseguiu abrir/);
  assert.equal(calls[2][1], 1);
});

test("falha com a janela já criada mostra a janela", async () => {
  const windowManager = { dashboardWindow: {}, showDashboard: () => calls.push(["show"]) };
  const { calls, context } = setup({ windowManager });
  await handleStartupFailure(new Error("x"), context);
  assert.deepEqual(calls, [["log", "startup_failed"], ["show"]]);
});

test("execução automatizada encerra com erro e sem caixa de diálogo", async (t) => {
  t.mock.method(console, "error", () => {});
  const { calls, context } = setup({ automatedRun: true });
  await handleStartupFailure(new Error("x"), context);
  assert.deepEqual(calls, [["log", "startup_failed"], ["exit", 1]]);
});
