const assert = require("node:assert/strict");
const test = require("node:test");
const { registerSetupIpc } = require("../src/main/setup-ipc.cjs");

function setup(download) {
  const handlers = new Map();
  const logged = [];
  registerSetupIpc({
    ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
    modelInstaller: { download },
    logger: {
      info: async (event, data) => logged.push([event, data]),
      error: async (event, _error, data) => logged.push([event, data]),
    },
  });
  const event = { sender: { isDestroyed: () => false, send: () => {} } };
  return { logged, run: () => handlers.get("setup:download")(event, "fast") };
}

// Quem não tem o modelo ainda pode ser poupado de baixar 681 MB à toa. Quem já
// tem não paga a pergunta a cada abertura.
test("pergunta ao processador uma vez, e só enquanto o Parakeet não foi baixado", async () => {
  const asked = [];
  let available = false;
  const handlers = new Map();
  registerSetupIpc({
    ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
    appPaths: { whisperCli: "whisper-cli.exe" },
    modelInstaller: { status: async () => ({ parakeet: { profile: "parakeet", available } }) },
    inspectRuntime: async () => ({ whisperAvailable: true, parakeetAvailable: true }),
    revisionService: { inspect: async () => ({ available: false, models: [] }) },
    getActiveProfile: () => "parakeet",
    runsParakeet: async (cli) => { asked.push(cli); return false; },
  });
  const supported = async () => (await handlers.get("setup:status")()).parakeetSupported;
  available = true;
  assert.equal(await supported(), true);
  assert.deepEqual(asked, []);
  available = false;
  assert.equal(await supported(), false);
  assert.equal(await supported(), false);
  assert.deepEqual(asked, ["whisper-cli.exe"]);
});

test("download cancelado não é tratado como falha", async () => {
  const { run, logged } = setup(async (profile) => ({ profile, cancelled: true }));
  assert.deepEqual(await run(), { cancelled: true });
  assert.deepEqual(logged, [["model_download_cancelled", { profile: "fast" }]]);
});

test("falha de download chega ao painel e o log guarda a causa", async () => {
  const cause = new TypeError("fetch failed", { cause: Object.assign(new Error("dns"), { code: "ENOTFOUND" }) });
  const { run, logged } = setup(async () => { throw new Error("Sem conexão.", { cause }); });
  await assert.rejects(run(), /Sem conexão/);
  assert.deepEqual(logged, [["model_download_failed", { profile: "fast", causeCode: "ENOTFOUND" }]]);
});
