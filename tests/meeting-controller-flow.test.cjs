const assert = require("node:assert/strict");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { access, mkdtemp, readFile, rm } = require("node:fs/promises");
const { MeetingController } = require("../src/main/meeting-controller.cjs");
const { MeetingCaptureStore } = require("../src/main/services/meeting-capture-store.cjs");
const { MeetingService } = require("../src/main/services/meeting-service.cjs");
const { MeetingStore } = require("../src/main/services/meeting-store.cjs");

function wav(seconds) {
  const bytes = seconds * 32000;
  const buffer = Buffer.alloc(44 + bytes);
  buffer.write("RIFF", 0);
  buffer.writeUInt32LE(36 + bytes, 4);
  buffer.write("WAVEfmt ", 8);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(16000, 24);
  buffer.writeUInt32LE(32000, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36);
  buffer.writeUInt32LE(bytes, 40);
  return buffer;
}

// Real stores and services on a temporary folder; only the window, the speech
// model and Ollama are fakes.
async function withApp(run, overrides = {}) {
  const base = await mkdtemp(path.join(os.tmpdir(), "lf-meeting-flow-"));
  const app = { base, sent: [], notices: [], asrCalls: 0, modelInstalled: true,
    transcribe: async () => ({ text: "oi", segments: [{ from: 0, to: 900, text: "oi" }] }),
    summarize: async () => ({ applied: true, markdown: "# Ata\n\nok" }) };
  const handlers = new Map();
  const windowManager = {
    currentUiState: { state: "idle" },
    dashboardWindow: {
      isDestroyed: () => false,
      webContents: {
        isDestroyed: () => false,
        send: (channel, payload) => app.sent.push({ channel, ...payload }),
      },
    },
  };
  app.windowManager = windowManager;
  app.store = new MeetingStore({ baseDir: base });
  app.captures = new MeetingCaptureStore({ baseDir: base });
  app.controller = new MeetingController({
    windowManager,
    settingsStore: {
      get: () => ({ meetingProfile: "parakeet", meetingSummaryModel: "m", vocabulary: [] }),
      getPublic: () => ({ meetingShortcutDisplay: "F9" }),
    },
    logger: { info: async () => {}, warn: async () => {} },
    meetingService: new MeetingService({ transcribeWav: (options) => {
      app.asrCalls += 1;
      return app.transcribe(options);
    } }),
    meetingSummaryService: { summarize: (text, options) => app.summarize(text, options) },
    meetingStore: app.store,
    meetingCaptureStore: app.captures,
    notify: (message) => app.notices.push(message),
    applyUiState: (state) => { windowManager.currentUiState = state; },
    getActiveProfile: () => "parakeet",
    isDictationBusy: () => false,
    isDictationRecording: () => false,
    isModelInstalled: async () => app.modelInstalled,
    ...overrides,
  });
  app.controller.registerIpc({
    handle: (channel, handler) => handlers.set(channel, handler),
    on: (channel, handler) => handlers.set(channel, handler),
  });
  app.invoke = async (channel, payload) => handlers.get(channel)({}, payload);
  app.capsule = () => windowManager.currentUiState.state;
  app.statuses = () => app.sent.filter((item) => item.channel === "meeting:status");
  app.toggle = (action, options) => {
    app.controller.lastToggleAt = 0;
    return app.controller.toggle(action, options);
  };
  app.record = async (chunks = 1) => {
    const { id } = await app.invoke("meeting:capture-start", { mode: "both" });
    for (let index = 0; index < chunks; index++) {
      await app.invoke("meeting:capture-chunk", { id, index, micWav: wav(1), systemWav: wav(0) });
    }
    return id;
  };
  app.finish = async (id) => {
    windowManager.currentUiState = { state: "processing" };
    await app.invoke("meeting:capture-complete", { id });
    await app.controller.queue;
  };
  try {
    await run(app);
    await app.controller.queue;
  } finally {
    await rm(base, { recursive: true, force: true });
  }
}

const failing = async () => { throw new Error("motor caiu"); };

test("modelo ausente recusa a gravação, e só o atalho avisa por notificação", () => withApp(async (app) => {
  app.modelInstalled = false;
  const refused = await app.invoke("meeting:toggle", "start");
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "model-missing");
  assert.match(refused.reason, /Modelos/);
  assert.equal(app.notices.length, 0);
  await app.toggle(undefined, { fromShortcut: true });
  assert.deepEqual(app.notices, [refused.reason]);
  assert.equal(app.controller.blocksDictation(), false);
  assert.equal(app.sent.length, 0);
}));

test("comando perdido volta ao repouso e libera o ditado", () => withApp(async (app) => {
  assert.deepEqual(await app.toggle("start"), { ok: true, action: "start" });
  assert.deepEqual(await app.toggle("stop"), { ok: true, action: "stop" });
  assert.equal(app.controller.blocksDictation(), true);
  app.windowManager.currentUiState = { state: "meeting" };
  await app.invoke("meeting:event", { type: "not-capturing" });
  assert.equal(app.controller.blocksDictation(), false);
  assert.equal(app.statuses().at(-1).state, "idle");
  assert.equal(app.capsule(), "idle");
  assert.equal((await app.toggle("start")).ok, true);
}));

test("not-capturing não derruba uma sessão que ainda está sendo salva", () => withApp(async (app) => {
  await app.toggle("start");
  const id = await app.record();
  await app.toggle("stop");
  await app.invoke("meeting:event", { type: "not-capturing" });
  assert.equal(app.controller.stopping, true);
  await app.finish(id);
  assert.equal((await app.store.record(id)).state, "done");
}));

test("painel travado ou carregando não recebe comando", () => withApp(async (app) => {
  const { webContents } = app.windowManager.dashboardWindow;
  for (const state of ["isCrashed", "isLoading"]) {
    webContents[state] = () => true;
    assert.equal((await app.toggle("start")).code, "window-not-ready");
    delete webContents[state];
  }
  assert.equal(app.controller.blocksDictation(), false);
}));

test("iniciar e desistir não deixa a cápsula presa nem pasta vazia", () => withApp(async (app) => {
  const id = await app.record(0);
  await app.finish(id);
  assert.equal(app.capsule(), "error");
  assert.equal(app.statuses().at(-1).state, "error");
  await assert.rejects(access(path.join(app.base, id)));
}));

test("queda do painel avisa na hora e salva o que já foi gravado", () => withApp(async (app) => {
  await app.toggle("start");
  const id = await app.record(2);
  app.windowManager.currentUiState = { state: "meeting" };
  app.controller.handleRendererInterrupted();
  assert.match(app.notices[0], /parou/);
  assert.equal(app.capsule(), "error");
  while (!app.controller.latestMeetingId) await new Promise(setImmediate);
  await app.controller.queue;
  const meeting = await app.store.record(id);
  assert.equal(meeting.state, "done");
  assert.equal(meeting.interrupted, true);
}));

test("queda de uma fonte publica aviso e a gravação continua", () => withApp(async (app) => {
  await app.toggle("start");
  const id = await app.record();
  const message = "O microfone desconectou.";
  await app.invoke("meeting:event", { type: "track-lost", channel: "mic", recovered: false, message });
  assert.deepEqual(app.statuses().at(-1),
    { channel: "meeting:status", state: "warning", message, id, current: true });
  assert.deepEqual(app.notices, [message]);
  assert.equal(app.controller.capturing, true);
  await app.finish(id);
}));

test("tentar de novo devolve processing na hora e conclui pela fila", () => withApp(async (app) => {
  const transcribe = app.transcribe;
  app.transcribe = failing;
  const id = await app.record();
  await app.finish(id);
  const failed = await app.invoke("meetings:get", id);
  assert.equal(failed.state, "failed");
  assert.equal(failed.canRetryTranscription, true);

  let release;
  app.transcribe = async (options) => {
    await new Promise((resolve) => { release = resolve; });
    return transcribe(options);
  };
  const queued = await app.invoke("meetings:retry-transcription", id);
  assert.equal(queued.state, "processing");
  await assert.rejects(app.invoke("meetings:retry-transcription", id), /Aguarde/);
  while (!release) await new Promise((resolve) => setTimeout(resolve, 5));
  release();
  await app.controller.queue;
  const meeting = await app.invoke("meetings:get", id);
  assert.equal(meeting.state, "done");
  assert.equal(meeting.transcript, "[Você] oi");
  await rm(path.join(app.base, id, "chunks"), { recursive: true });
  await assert.rejects(app.invoke("meetings:retry-transcription", id), /Não há áudio/);
}));

test("nova tentativa pior mantém a transcrição parcial anterior", () => withApp(async (app) => {
  const transcribe = app.transcribe;
  let window = 0;
  app.transcribe = (options) => (++window === 2 ? failing() : transcribe(options));
  const id = await app.record(13);
  await app.finish(id);
  const before = await app.invoke("meetings:get", id);
  assert.equal(before.state, "partial");

  app.transcribe = failing;
  await app.invoke("meetings:retry-transcription", id);
  await app.controller.queue;
  assert.deepEqual(await app.invoke("meetings:get", id), before);
}));

test("reunião pronta é refeita com o modelo atual, e só perde o texto para um melhor", () => withApp(async (app) => {
  const id = await app.record();
  await app.finish(id);
  const transcribe = app.transcribe;
  app.transcribe = failing;
  await app.invoke("meetings:retry-transcription", id);
  await app.controller.queue;
  const kept = await app.invoke("meetings:get", id);
  assert.equal(kept.state, "done");
  assert.equal(kept.transcript, "[Você] oi");
  assert.match(app.notices.at(-1), /A anterior foi mantida/);

  app.transcribe = async (options) => {
    await transcribe(options);
    return { text: "", segments: [{ from: 0, to: 900, text: "oi, tudo bem?" }] };
  };
  await app.invoke("meetings:retry-transcription", id);
  await app.controller.queue;
  assert.equal((await app.invoke("meetings:get", id)).transcript, "[Você] oi, tudo bem?");
}));

test("todo resumo roda com o Ollama aberto", () => {
  let open = false;
  const withOllama = async (work) => {
    open = true;
    try { return await work(); } finally { open = false; }
  };
  return withApp(async (app) => {
    app.summarize = async () => {
      assert.equal(open, true);
      return { applied: true, markdown: "# Ata" };
    };
    const id = await app.record();
    await app.finish(id);
    assert.equal((await app.store.record(id)).summarized, true);
    await app.invoke("meetings:regenerate-summary", id);
    assert.equal(open, false);
  }, { withOllama });
});

test("reinício com a transcrição pronta só refaz o resumo", () => withApp(async (app) => {
  const id = await app.record();
  await app.finish(id);
  assert.equal(app.asrCalls, 1);
  // The app closed while the summary was being generated.
  await app.captures.finish(id, { state: "processing" });
  await app.controller.recoverPending();
  await app.controller.queue;
  assert.equal(app.asrCalls, 1);
  assert.equal((await app.store.record(id)).state, "done");
}));

test("progresso da transcrição e do resumo chega ao painel", () => withApp(async (app) => {
  app.summarize = async (_text, { onProgress }) => {
    onProgress({ part: 1, parts: 2 });
    return { applied: true, markdown: "# Ata" };
  };
  const id = await app.record(13);
  await app.finish(id);
  await app.invoke("meetings:regenerate-summary", id);
  const summarizing = { channel: "meeting:progress", id, stage: "summarizing", part: 1, parts: 2 };
  assert.deepEqual(app.sent.filter((item) => item.channel === "meeting:progress"), [
    { channel: "meeting:progress", id, stage: "transcribing", part: 1, parts: 2 },
    { channel: "meeting:progress", id, stage: "transcribing", part: 2, parts: 2 },
    summarizing,
    summarizing,
  ]);
}));

test("resumos rodam um de cada vez", () => withApp(async (app) => {
  const ids = [await app.record()];
  await app.finish(ids[0]);
  ids.push(await app.record());
  await app.finish(ids[1]);
  let running = 0;
  let most = 0;
  app.summarize = async () => {
    most = Math.max(most, ++running);
    await new Promise((resolve) => setTimeout(resolve, 10));
    running -= 1;
    return { applied: true, markdown: "# Ata" };
  };
  await Promise.all(ids.map((id) => app.invoke("meetings:regenerate-summary", id)));
  assert.equal(most, 1);
}));

test("falha do resumo diz o motivo e fica no registro", () => withApp(async (app) => {
  app.summarize = async () => ({ applied: false, reason: "timeout" });
  const id = await app.record();
  await app.finish(id);
  const meeting = await app.store.record(id);
  assert.equal(meeting.state, "done");
  assert.match(meeting.summaryError, /demorou demais/);
  assert.match(app.notices.at(-1), /Sem resumo: O modelo demorou demais/);
}));

test("erro de disco no fim não marca como falha a reunião já transcrita", () => withApp(async (app) => {
  const id = await app.record();
  const finish = app.captures.finish.bind(app.captures);
  let failed = false;
  app.captures.finish = async (target, patch) => {
    if (patch.state === "done" && !failed) {
      failed = true;
      throw Object.assign(new Error("EIO"), { code: "EIO" });
    }
    return finish(target, patch);
  };
  await app.finish(id);
  assert.equal(failed, true);
  assert.equal((await app.store.record(id)).state, "done");
}));

test("gravação órfã aparece como interrompida, pode ser refeita ou excluída", () => withApp(async (app) => {
  const id = await app.record();
  assert.equal((await app.invoke("meetings:list"))[0].state, "recording");
  app.controller.activeSessionId = null; // the final write failed
  const [orphan] = await app.invoke("meetings:list");
  assert.equal(orphan.state, "failed");
  assert.equal(orphan.canRetryTranscription, true);
  await app.invoke("meetings:retry-transcription", id);
  await app.controller.queue;
  assert.equal((await app.store.record(id)).state, "done");

  const other = await app.record();
  app.controller.activeSessionId = null;
  const left = await app.invoke("meetings:remove", other);
  assert.deepEqual(left.map((meeting) => meeting.id), [id]);
}));

test("reunião sem fala nenhuma diz isso, em vez de falha genérica", () => withApp(async (app) => {
  app.transcribe = async () => ({ text: "", segments: [] });
  const id = await app.record();
  await app.finish(id);
  assert.equal((await app.store.record(id)).error, "Nenhuma fala foi reconhecida na gravação.");
}));

test("estado publicado sem perfil usa o perfil ativo", () => withApp(async (app) => {
  const { controller } = app;
  assert.equal(controller.withActiveProfile({ state: "meeting" }).profile, "parakeet");
  assert.equal(controller.withActiveProfile({ state: "meeting", profile: "fast" }).profile, "fast");
}));

test("preload expõe a nova tentativa e o progresso", async () => {
  const source = await readFile(path.join(__dirname, "../src/preload/preload.cjs"), "utf8");
  let api;
  const listeners = new Map();
  const invoked = [];
  const electron = {
    contextBridge: { exposeInMainWorld: (_name, value) => { api = value; } },
    ipcRenderer: {
      invoke: (...args) => invoked.push(args),
      on: (channel, handler) => listeners.set(channel, handler),
      removeListener: (channel) => listeners.delete(channel),
      send: () => {},
    },
  };
  new Function("require", source)(() => electron);
  api.retryMeetingTranscription("m1");
  assert.deepEqual(invoked, [["meetings:retry-transcription", "m1"]]);
  const seen = [];
  const off = api.onMeetingProgress((progress) => seen.push(progress));
  listeners.get("meeting:progress")({}, { id: "m1", part: 1 });
  assert.deepEqual(seen, [{ id: "m1", part: 1 }]);
  off();
  assert.equal(listeners.has("meeting:progress"), false);
});
