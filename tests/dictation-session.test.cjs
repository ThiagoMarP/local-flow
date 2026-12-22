const assert = require("node:assert/strict");
const test = require("node:test");
const { DictationSession } = require("../src/main/dictation-session.cjs");
const { EscapeShortcut } = require("../src/main/escape-shortcut.cjs");
const { ClipboardService } = require("../src/main/services/clipboard-service.cjs");
const { ToggleDictationController } = require("../src/main/shortcut-controller.cjs");

const flush = () => new Promise((resolve) => setImmediate(resolve));
const target = { hwnd: "42", processName: "bloco-de-notas", isSelf: false };

// The real session, shortcut, Escape and clipboard rules around a fake model,
// a fake paste helper and an in-memory clipboard. The test plays the renderer.
function setup({ usageStore, captureTarget = async () => target } = {}) {
  let clipboardText = "copiado antes";
  const pastes = [];
  const history = [];
  const warnings = [];
  const commands = [];
  const runs = [];
  const escape = {};
  const session = new DictationSession({
    clipboardService: new ClipboardService({
      clipboard: {
        readText: () => clipboardText,
        writeText: (text) => { clipboardText = text; },
      },
      windowsBridge: {
        pasteTo: async (hwnd) => {
          pastes.push([hwnd, clipboardText]);
          return { pasted: true, focusVerified: true };
        },
      },
    }),
    historyStore: {
      add: async (entry) => { history.push(entry); return { id: "h1" }; },
    },
    logger: {
      info: async () => {},
      warn: async (event) => { warnings.push(event); },
      error: async () => {},
    },
    settingsStore: {
      get: () => ({
        profile: "parakeet",
        vocabulary: [],
        autoPaste: true,
        restoreClipboard: false,
        revisionEnabled: false,
      }),
    },
    transcriptionPipeline: {
      run: ({ signal }) => new Promise((resolve, reject) => {
        signal.addEventListener("abort", () =>
          reject(Object.assign(new Error("cancelado"), { name: "AbortError" })));
        runs.push((text) => resolve({
          text,
          originalText: text,
          elapsedMs: 5,
          durationSeconds: 3.5,
          revision: { mode: "literal", applied: false },
          personalization: {},
        }));
      }),
    },
    usageStore,
    windowManager: {
      dashboardWindow: {
        isDestroyed: () => false,
        webContents: {
          isDestroyed: () => false,
          send: (_channel, command) => commands.push(command.action),
        },
      },
    },
  });
  const shortcut = new ToggleDictationController({
    captureTarget,
    onStateChange: () => session.syncEscapeShortcut(),
    onStart: async () => { commands.push("start"); },
    onStop: async () => { commands.push("stop"); },
  });
  const escapeShortcut = new EscapeShortcut({
    globalShortcut: {
      register: () => { escape.active = true; return true; },
      unregister: () => { escape.active = false; },
    },
    onEscape: () => session.cancel("escape"),
  });
  session.attachControls({ shortcutController: shortcut, escapeShortcut });

  const event = { sender: { send() {} } };
  return {
    session, shortcut, pastes, history, warnings, commands, escape,
    clipboard: () => clipboardText,
    render: (state, runId = "run-1") => session.onRendererState({ state, runId }),
    transcribe: (runId = "run-1") => session.run(event, { audio: new Uint8Array(4), runId }),
    finishModel: (text) => runs.shift()(text),
  };
}

// Limite de tempo, botão Parar do painel e microfone perdido encerram a
// gravação sem passar pelo atalho.
test("gravação encerrada pelo renderer cola no app de origem e solta o Escape", async () => {
  const app = setup();
  await app.shortcut.start();
  app.render("recording");
  assert.equal(app.escape.active, true);

  app.render("processing");
  const running = app.transcribe();
  app.finishModel("olá");
  const result = await running;
  assert.deepEqual(app.pastes, [["42", "olá"]]);
  assert.equal(result.autoPasted, true);
  assert.equal(app.shortcut.state, "idle");

  app.render("success");
  assert.equal(app.escape.active, false);
  assert.equal(app.session.isBusy(), false);
});

test("Esc antes de a gravação chegar ao painel não inutiliza o Esc seguinte", async () => {
  const targets = [];
  const app = setup({
    captureTarget: () => new Promise((resolve) => targets.push(() => resolve(target))),
  });
  const first = app.shortcut.start();
  assert.equal(app.session.cancel("escape").accepted, true);
  targets.shift()();
  assert.equal((await first).reason, "cancelled");
  assert.equal(app.escape.active, false);

  const second = app.shortcut.start();
  targets.shift()();
  await second;
  app.render("recording", "run-2");
  assert.equal(app.escape.active, true);
  assert.equal(app.session.cancel("escape").accepted, true);
});

test("Esc na gravação espera a resposta do painel antes de valer de novo", async () => {
  const app = setup();
  await app.shortcut.start();
  app.render("recording");
  app.session.cancel("escape");
  assert.equal(app.escape.active, false);
  app.render("recording"); // nível atrasado da gravação descartada
  assert.equal(app.escape.active, false);
  app.render("idle");
  await app.shortcut.start();
  assert.equal(app.escape.active, true);
});

test("tela bloqueada durante a transcrição guarda o texto sem colar", async () => {
  const app = setup();
  await app.shortcut.start();
  app.render("recording");
  await app.shortcut.stop();
  app.render("processing");
  const running = app.transcribe();
  await flush();
  assert.deepEqual(app.session.interruptForSystem("lock-screen"), {
    kept: true,
    cancelled: false,
  });
  app.finishModel("texto falado");
  const result = await running;
  assert.deepEqual(app.pastes, []);
  assert.equal(app.clipboard(), "texto falado");
  assert.equal(app.history[0].text, "texto falado");
  assert.equal(result.reason, "screen-locked");
  assert.equal(result.copiedToClipboard, true);
  assert.equal(app.commands.includes("cancel"), false);
  app.render("success");

  // Só o ditado interrompido deixa de colar.
  await app.shortcut.start();
  app.render("recording", "run-2");
  await app.shortcut.stop();
  app.render("processing", "run-2");
  const next = app.transcribe("run-2");
  app.finishModel("depois");
  await next;
  assert.deepEqual(app.pastes, [["42", "depois"]]);
});

test("tela bloqueada logo depois de soltar as teclas também guarda o texto", async () => {
  const app = setup();
  await app.shortcut.start();
  app.render("recording");
  await app.shortcut.stop(); // o painel ainda está fechando a gravação
  assert.equal(app.session.interruptForSystem("suspend").kept, true);
  app.render("processing");
  const running = app.transcribe();
  app.finishModel("texto falado");
  await running;
  assert.deepEqual(app.pastes, []);
  assert.equal(app.clipboard(), "texto falado");
});

test("bloqueio sem áudio aproveitável não segura a colagem seguinte", async () => {
  const app = setup();
  await app.shortcut.start();
  app.render("recording", null); // o painel ainda não disse qual é o ditado
  await app.shortcut.stop();
  app.session.interruptForSystem("lock-screen");
  app.render("error", null); // nenhuma fala detectada
  app.shortcut.fail();

  await app.shortcut.start();
  app.render("recording", "run-2");
  await app.shortcut.stop();
  app.render("processing", "run-2");
  const running = app.transcribe("run-2");
  app.finishModel("depois");
  await running;
  assert.deepEqual(app.pastes, [["42", "depois"]]);
});

test("tela bloqueada durante a gravação continua descartando", async () => {
  const app = setup();
  assert.deepEqual(app.session.interruptForSystem("lock-screen"), {
    kept: false,
    cancelled: false,
  });
  await app.shortcut.start();
  app.render("recording");
  assert.deepEqual(app.session.interruptForSystem("lock-screen"), {
    kept: false,
    cancelled: true,
  });
  assert.equal(app.commands.at(-1), "cancel");
  assert.equal(app.shortcut.state, "idle");
});

test("ditado concluído entra na contagem de uso com o horário do histórico", async () => {
  const records = [];
  const app = setup({ usageStore: { record: async (entry) => records.push(entry) } });
  app.render("recording");
  app.render("processing");
  const running = app.transcribe();
  app.finishModel("três palavras aqui");
  const result = await running;
  assert.equal(result.reason, "manual-recording");
  assert.deepEqual(records, [{
    text: "três palavras aqui",
    at: app.history[0].at,
    durationSeconds: 3.5,
  }]);

  // Cancelado não conta.
  app.render("success");
  const cancelled = app.transcribe("run-2");
  app.session.cancel("escape");
  await assert.rejects(cancelled, { name: "AbortError" });
  assert.equal(records.length, 1);
});

test("falha ou demora na contagem não atrapalha o ditado", async () => {
  const failures = [
    [() => { throw new Error("disco cheio"); }, ["usage_record_failed"]],
    [async () => { throw new Error("disco cheio"); }, ["usage_record_failed"]],
    [() => new Promise(() => {}), []],
  ];
  for (const [record, expectedWarnings] of failures) {
    const app = setup({ usageStore: { record } });
    const running = app.transcribe();
    app.finishModel("olá");
    assert.equal((await running).text, "olá");
    await flush();
    assert.deepEqual(app.warnings, expectedWarnings);
  }
});

// Ctrl+Alt+R durante um ditado do painel abriria os dois no mesmo microfone.
test("gravação iniciada pelo painel conta como microfone em uso", async () => {
  const app = setup();
  assert.equal(app.session.isRecording(), false);
  app.render("recording");
  assert.equal(app.session.isRecording(), true);
  app.render("processing");
  assert.equal(app.session.isRecording(), false);

  app.render("idle");
  await app.shortcut.start();
  assert.equal(app.session.isRecording(), true);
});

test("painel que cai durante a gravação devolve o atalho e o Escape", async () => {
  const app = setup();
  await app.shortcut.start();
  app.render("recording");
  app.session.handleRendererInterrupted();
  assert.equal(app.shortcut.state, "idle");
  assert.equal(app.escape.active, false);

  // O primeiro toque abre uma gravação nova, não encerra a que morreu.
  assert.equal((await app.shortcut.toggle()).action, "start");
  assert.equal(app.commands.at(-1), "start");
});
