import assert from "node:assert/strict";
import test from "node:test";
import { deferred, installFakeDom, settle } from "./fake-dom.mjs";
import { createMeetingControls } from "../src/renderer/meeting-controls.js";

const NOW = new Date(2026, 11, 22, 15).getTime();

function open(t, { dictating = false } = {}) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: NOW });
  const { document } = installFakeDom();
  const make = (tag) => {
    const node = document.createElement(tag);
    document.body.append(node);
    return node;
  };
  const nodes = {
    startButton: make("button"), stopButton: make("button"),
    status: make("p"), detail: make("p"), timer: make("span"),
    models: make("p"), settingsLink: make("button"),
  };
  const api = { command: null, news: null, events: [], toggled: [], answer: async () => ({ ok: true }) };
  window.localFlow = {
    onMeetingCommand: (listener) => { api.command = listener; },
    onMeetingStatus: (listener) => { api.news = listener; },
    reportMeetingEvent: (event) => api.events.push(event.type),
    toggleMeetingCapture: (action) => {
      api.toggled.push(action);
      return api.answer(action);
    },
  };
  // The capture itself, with the outcomes a test wants.
  const recorder = {
    startedAt: null,
    opening: Promise.resolve(),
    saved: { chunkCount: 3 },
    options: null,
    async startMeetingCapture(options) {
      recorder.options = options;
      await recorder.opening;
      recorder.startedAt = Date.now();
    },
    async stopMeetingCapture() {
      const { startedAt } = recorder;
      recorder.startedAt = null;
      return startedAt ? recorder.saved : null;
    },
    meetingStartedAt: () => recorder.startedAt,
    isMeetingCapturing: () => recorder.startedAt !== null,
  };
  const seen = { ticks: [], updated: 0, changes: 0 };
  const controls = createMeetingControls({
    ...nodes,
    getSettings: () => ({ microphoneId: "usb", meetingCaptureMode: "both" }),
    isDictating: () => dictating,
    onChange: () => { seen.changes += 1; },
    onTick: (elapsed) => seen.ticks.push(elapsed),
    onUpdated: () => { seen.updated += 1; },
    recorder,
  });
  controls.setModelReady(true);
  return {
    ...nodes, api, recorder, controls, seen,
    async order(action) { api.command({ action }); await settle(); },
  };
}

test("a ordem de gravar abre as fontes, conta o tempo e troca os botões", async (t) => {
  const { controls, order, recorder, startButton, stopButton, status, timer, settingsLink, seen } = open(t);
  assert.equal(startButton.disabled, false);
  assert.equal(stopButton.hidden, true);
  assert.equal(settingsLink.hidden, false);
  await order("start");
  assert.deepEqual(recorder.options, { microphoneId: "usb", mode: "both" });
  assert.equal(controls.phase, "recording");
  assert.equal(controls.blocksDictation, true);
  assert.equal(startButton.hidden, true);
  assert.equal(stopButton.disabled, false);
  assert.equal(settingsLink.hidden, true);
  assert.match(status.textContent, /Gravando reunião/);
  t.mock.timers.tick(61_000);
  assert.equal(timer.textContent, "01:01");
  assert.equal(seen.ticks.at(-1), 61_000);
});

test("parar salva, libera o ditado e o relógio para", async (t) => {
  const { controls, order, status, detail, timer, models, seen } = open(t);
  await order("start");
  assert.equal(models.hidden, false);
  t.mock.timers.tick(2_000);
  await order("stop");
  assert.equal(controls.phase, "processing");
  assert.equal(controls.blocksDictation, false);
  assert.equal(status.textContent, "Gravação salva");
  assert.match(detail.textContent, /segundo plano/);
  // O recado ocupa a linha dos modelos: a página não pula.
  assert.equal(models.hidden, true);
  assert.equal(timer.hidden, true);
  assert.equal(seen.updated, 1);
  const ticks = seen.ticks.length;
  t.mock.timers.tick(5_000);
  assert.equal(seen.ticks.length, ticks);
});

test("o foco passa de Iniciar para Parar, e volta", async (t) => {
  const { order, startButton, stopButton } = open(t);
  startButton.focus();
  await order("start");
  assert.equal(document.activeElement, stopButton);
  await order("stop");
  assert.equal(document.activeElement, startButton);
});

test("parar que chega com o microfone ainda abrindo espera a gravação começar", async (t) => {
  const { controls, api, recorder } = open(t);
  const opening = deferred();
  recorder.opening = opening.promise;
  api.command({ action: "start" });
  api.command({ action: "stop" });
  await settle();
  assert.equal(controls.phase, "starting");
  opening.resolve();
  await settle();
  assert.equal(controls.phase, "processing");
  assert.deepEqual(api.events, []);
});

test("parar sem gravação avisa o aplicativo, que achava que havia uma", async (t) => {
  const { controls, order, api, status } = open(t);
  await order("stop");
  assert.deepEqual(api.events, ["not-capturing"]);
  assert.equal(controls.phase, "idle");
  assert.equal(status.textContent, "Nenhuma reunião em gravação");
});

test("microfone recusado aparece na faixa e a reunião pode ser tentada de novo", async (t) => {
  const { controls, order, recorder, status, detail, startButton } = open(t);
  recorder.opening = Promise.reject(new Error("O microfone está em uso."));
  await order("start");
  assert.equal(controls.phase, "error");
  assert.equal(status.textContent, "Não foi possível iniciar a reunião");
  assert.equal(detail.textContent, "O microfone está em uso.");
  assert.equal(startButton.disabled, false);
  assert.equal(controls.blocksDictation, false);
});

test("terminar sem nenhum áudio é dito como falha", async (t) => {
  const { order, recorder, controls, status } = open(t);
  recorder.saved = { chunkCount: 0 };
  await order("start");
  await order("stop");
  assert.equal(controls.phase, "error");
  assert.match(status.textContent, /terminou antes de salvar áudio/);
});

test("o clique pede ao aplicativo uma vez só, e a recusa diz o motivo", async (t) => {
  const { controls, api, startButton, status } = open(t);
  const answer = deferred();
  api.answer = () => answer.promise;
  startButton.click();
  await settle();
  assert.equal(startButton.disabled, true);
  assert.equal(controls.blocksDictation, true);
  controls.toggle("start");
  assert.deepEqual(api.toggled, ["start"]);
  answer.resolve({ ok: false, code: "dictation-active", reason: "Termine o ditado antes de gravar a reunião." });
  await settle();
  assert.equal(controls.phase, "error");
  assert.equal(status.textContent, "Termine o ditado antes de gravar a reunião");
  assert.equal(startButton.disabled, false);
});

test("clique rápido demais é ignorado sem virar erro", async (t) => {
  const { controls, api, startButton } = open(t);
  api.answer = async () => ({ ok: false, code: "too-soon", reason: "Espere um instante." });
  startButton.click();
  await settle();
  assert.equal(controls.phase, "idle");
});

test("sem o modelo das reuniões, a faixa pede para instalar e volta quando ele chega", (t) => {
  const { controls, startButton, status } = open(t);
  controls.setModelReady(false);
  assert.equal(controls.phase, "setup-required");
  assert.equal(startButton.disabled, true);
  assert.match(status.textContent, /Instale em Modelos/);
  controls.setModelReady(true);
  assert.equal(controls.phase, "idle");
  assert.equal(startButton.disabled, false);
});

test("trocar o modelo no meio de uma reunião não interrompe a faixa", async (t) => {
  const { controls, order } = open(t);
  await order("start");
  controls.setModelReady(false);
  assert.equal(controls.phase, "recording");
});

test("notícia de uma reunião antiga atualiza a lista sem mexer na faixa", async (t) => {
  const { controls, api, order, seen, status } = open(t);
  api.news({ state: "error", current: false, message: "A reunião antiga falhou." });
  assert.equal(controls.phase, "idle");
  assert.equal(seen.updated, 1);

  await order("start");
  api.news({ state: "success", message: "Reunião concluída." });
  assert.equal(controls.phase, "recording");
  // Uma fonte que cai no meio é dita, e a gravação segue.
  api.news({ state: "warning", message: "O microfone foi desconectado. A gravação segue com o som do computador." });
  assert.equal(controls.phase, "recording");
  assert.equal(status.textContent, "O microfone foi desconectado");
});

test("ditando, a reunião não começa pelo painel", (t) => {
  const { startButton } = open(t, { dictating: true });
  assert.equal(startButton.disabled, true);
});
