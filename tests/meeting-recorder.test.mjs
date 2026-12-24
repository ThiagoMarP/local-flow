import test from "node:test";
import assert from "node:assert/strict";

function fakeStream() {
  return { getTracks: () => [{ stop() {} }] };
}

function installBrowser({ getUserMedia, getDisplayMedia, append = async () => ({}) } = {}) {
  const events = [];
  let started = 0;
  let saved;
  let worklet;
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { mediaDevices: {
      getUserMedia: getUserMedia || (async () => fakeStream()),
      getDisplayMedia,
    } },
  });
  globalThis.window = { localFlow: {
    startMeetingCaptureSession: async () => { started++; return { id: "session" }; },
    appendMeetingCaptureChunk: append,
    saveMeetingCapture: async (payload) => { saved = payload; return { dir: "fixture" }; },
    reportMeetingEvent: (event) => events.push(event),
    updateUiState: () => {},
  } };
  globalThis.AudioContext = class {
    constructor() {
      this.sampleRate = 48000;
      this.audioWorklet = { addModule: async () => {} };
      this.destination = {};
      this.state = "running";
    }
    createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
    createGain() { return { gain: { value: 0 }, connect() {}, disconnect() {} }; }
    async close() { this.state = "closed"; }
  };
  globalThis.AudioWorkletNode = class {
    constructor() { this.port = { onmessage: null }; worklet = this; }
    connect() {}
    disconnect() {}
  };
  return { events, get started() { return started; },
    get saved() { return saved; }, get worklet() { return worklet; } };
}

async function recorder() {
  return import(`../src/renderer/meeting-recorder.js?test=${Math.random()}`);
}

test("stop durante permissão pendente encerra depois que start termina", async () => {
  let allowMicrophone;
  const media = new Promise((resolve) => { allowMicrophone = resolve; });
  const browser = installBrowser({ getUserMedia: () => media });
  const module = await recorder();
  const starting = module.startMeetingCapture({ mode: "mic" });
  await module.stopMeetingCapture();
  allowMicrophone(fakeStream());
  await starting;
  for (let attempt = 0; attempt < 20 && !browser.saved; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.equal(module.isMeetingCapturing(), false);
  assert.equal(browser.saved.id, "session");
});

test("modo só sistema recusa fonte sem trilha de áudio antes de criar sessão", async () => {
  const video = { stop() {} };
  const browser = installBrowser({
    getDisplayMedia: async () => ({
      getVideoTracks: () => [video],
      getAudioTracks: () => [],
      getTracks: () => [video],
    }),
  });
  const module = await recorder();
  await assert.rejects(() => module.startMeetingCapture({ mode: "system" }), /não forneceu áudio/);
  assert.equal(browser.started, 0);
  assert.equal(module.isMeetingCapturing(), false);
  assert.equal(browser.events.some((event) => event.type === "error"), true);
});

test("falha ao salvar bloco encerra captura e preserva blocos já persistidos", async () => {
  const browser = installBrowser({ append: async () => { throw new Error("disk full"); } });
  const module = await recorder();
  await module.startMeetingCapture({ mode: "mic" });
  browser.worklet.port.onmessage({ data: { samples: new Float32Array(1024), peak: 0 } });
  await module.stopMeetingCapture();
  assert.equal(module.isMeetingCapturing(), false);
  assert.equal(browser.saved.interrupted, true);
  assert.equal(browser.events.some((event) => event.type === "error"), true);
});

test("blocos sucessivos de 10 s preservam as novas amostras do worklet", async () => {
  const timers = new Map();
  const originalSetInterval = globalThis.setInterval;
  const originalClearInterval = globalThis.clearInterval;
  let nextTimerId = 0;
  globalThis.setInterval = (callback, delay) => {
    const id = ++nextTimerId;
    timers.set(id, { callback, delay });
    return id;
  };
  globalThis.clearInterval = (id) => { timers.delete(id); };

  const written = [];
  const browser = installBrowser({ append: async (payload) => {
    written.push(payload);
    return {};
  } });
  const module = await recorder();
  try {
    await module.startMeetingCapture({ mode: "mic" });
    const tenSecondTick = [...timers.values()].find((timer) => timer.delay === 10_000)?.callback;
    assert.equal(typeof tenSecondTick, "function");

    browser.worklet.port.onmessage({
      data: { samples: new Float32Array(480).fill(0.25), peak: 0.25 },
    });
    tenSecondTick();
    await new Promise((resolve) => setImmediate(resolve));

    browser.worklet.port.onmessage({
      data: { samples: new Float32Array(480).fill(0.5), peak: 0.5 },
    });
    tenSecondTick();
    await new Promise((resolve) => setImmediate(resolve));

    assert.deepEqual(written.map(({ index }) => index), [0, 1]);
    assert.equal(written[0].micWav.byteLength, 44 + 160 * 2);
    assert.equal(written[1].micWav.byteLength, 44 + 160 * 2);
    const first = new DataView(written[0].micWav.buffer).getInt16(44, true);
    const second = new DataView(written[1].micWav.buffer).getInt16(44, true);
    assert.ok(first > 7_000 && first < 9_000, `primeiro bloco: ${first}`);
    assert.ok(second > 15_000 && second < 17_000, `segundo bloco: ${second}`);
  } finally {
    if (module.isMeetingCapturing()) await module.stopMeetingCapture();
    globalThis.setInterval = originalSetInterval;
    globalThis.clearInterval = originalClearInterval;
  }
});

// A stream whose track can be "unplugged".
function liveStream() {
  const listeners = [];
  const track = { stop() {}, addEventListener: (_type, listener) => listeners.push(listener) };
  return {
    getTracks: () => [track],
    getAudioTracks: () => [track],
    getVideoTracks: () => [],
    unplug: () => listeners.forEach((listener) => listener()),
  };
}

// Runs the retry delays at once and keeps the intervals in the test's hands.
async function withFakeClock(run) {
  const original = {
    setTimeout: globalThis.setTimeout,
    setInterval: globalThis.setInterval,
    clearInterval: globalThis.clearInterval,
    MediaStream: globalThis.MediaStream,
  };
  const intervals = new Map();
  let nextId = 0;
  globalThis.setTimeout = (callback) => original.setTimeout(callback, 0);
  globalThis.setInterval = (callback, delay) => {
    intervals.set(++nextId, { callback, delay });
    return nextId;
  };
  globalThis.clearInterval = (id) => intervals.delete(id);
  globalThis.MediaStream = class {};
  const settle = () => new Promise((resolve) => original.setTimeout(resolve, 60));
  const flush = () => [...intervals.values()].find(({ delay }) => delay === 10_000).callback();
  try {
    await run({ settle, flush });
  } finally {
    Object.assign(globalThis, original);
  }
}

const speak = (browser) => browser.worklet.port.onmessage({
  data: { samples: new Float32Array(4800).fill(0.5), peak: 0.5 },
});

test("microfone desconectado volta pelo padrão, alinhado, e avisa", () => withFakeClock(async ({ settle, flush }) => {
  const written = [];
  const opened = [];
  let current = liveStream();
  const browser = installBrowser({
    getUserMedia: async ({ audio }) => { opened.push(audio.deviceId?.exact); return current; },
    append: async (payload) => { written.push(payload); return {}; },
  });
  const contexts = [];
  const Base = globalThis.AudioContext;
  globalThis.AudioContext = class extends Base {
    constructor() { super(); this.currentTime = 0; contexts.push(this); }
  };
  const module = await recorder();
  const lost = [];
  await module.startMeetingCapture({ mode: "mic", microphoneId: "usb", onTrackLost: (event) => lost.push(event) });
  speak(browser);
  contexts[0].currentTime = 2;
  const unplugged = current;
  current = liveStream();
  unplugged.unplug();
  await settle();
  assert.deepEqual(opened, ["usb", undefined]);
  assert.equal(lost.length, 1);
  assert.equal(lost[0].channel, "mic");
  assert.equal(lost[0].recovered, true);
  assert.match(lost[0].message, /microfone padrão/);
  assert.deepEqual(browser.events.at(-1), { type: "track-lost", ...lost[0] });
  speak(browser);
  flush();
  await settle();
  // 2 s until the device came back plus the 0.1 s spoken after it.
  assert.equal(written[0].micWav.byteLength, 44 + 2.1 * 32000);
  await module.stopMeetingCapture();
}));

test("sem o áudio do sistema a reunião continua só com o microfone", () => withFakeClock(async ({ settle }) => {
  const system = liveStream();
  let displays = 0;
  const browser = installBrowser({ getDisplayMedia: async () => {
    if (displays++) throw new Error("sem saída de áudio");
    return system;
  } });
  const module = await recorder();
  await module.startMeetingCapture({ mode: "both" });
  system.unplug();
  await settle();
  assert.equal(displays, 4);
  assert.equal(module.isMeetingCapturing(), true);
  const event = browser.events.at(-1);
  assert.equal(event.type, "track-lost");
  assert.equal(event.recovered, false);
  assert.match(event.message, /continua gravando só o seu microfone/);
  await module.stopMeetingCapture();
}));

test("sem nenhuma fonte a gravação termina e salva o que tem", () => withFakeClock(async ({ settle }) => {
  const mic = liveStream();
  let opens = 0;
  const browser = installBrowser({ getUserMedia: async () => {
    if (opens++) throw new Error("NotFound");
    return mic;
  } });
  const module = await recorder();
  await module.startMeetingCapture({ mode: "mic" });
  speak(browser);
  mic.unplug();
  await settle();
  assert.equal(module.isMeetingCapturing(), false);
  assert.equal(browser.saved.interrupted, true);
  assert.match(browser.events.find((event) => event.type === "error").message, /microfone desconectou/);
}));

test("parar durante a reconexão não reabre o microfone na gravação seguinte", () => withFakeClock(async ({ settle }) => {
  const mic = liveStream();
  let reopen;
  let opens = 0;
  let stopped = 0;
  const browser = installBrowser({ getUserMedia: () => {
    if (!opens++) return Promise.resolve(mic);
    return new Promise((resolve) => { reopen = resolve; });
  } });
  const module = await recorder();
  await module.startMeetingCapture({ mode: "mic" });
  mic.unplug();
  await settle();
  await module.stopMeetingCapture();
  reopen({ getTracks: () => [{ stop() { stopped += 1; } }] });
  await settle();
  assert.equal(stopped, 1);
  assert.equal(browser.events.some((event) => event.type === "track-lost"), false);
}));

test("falha passageira ao salvar o bloco é repetida sem encerrar", () => withFakeClock(async ({ settle, flush }) => {
  const attempts = [];
  const browser = installBrowser({ append: async ({ index }) => {
    attempts.push(index);
    if (attempts.length < 3) throw new Error("EPERM: operation not permitted, rename");
    return {};
  } });
  const module = await recorder();
  await module.startMeetingCapture({ mode: "mic" });
  speak(browser);
  flush();
  await settle();
  assert.deepEqual(attempts, [0, 0, 0]);
  assert.equal(module.isMeetingCapturing(), true);
  await module.stopMeetingCapture();
  assert.equal(browser.saved.interrupted, false);
}));

test("erro de disco chega ao usuário em português, sem o texto do sistema", () => withFakeClock(async ({ settle, flush }) => {
  const browser = installBrowser({ append: async () => {
    throw new Error("Error invoking remote method: Error: ENOSPC: no space left on device, write");
  } });
  const module = await recorder();
  await module.startMeetingCapture({ mode: "mic" });
  speak(browser);
  flush();
  await settle();
  const { message } = browser.events.find((event) => event.type === "error");
  assert.match(message, /disco está cheio/);
  assert.doesNotMatch(message, /ENOSPC/);
}));

test("meetingStartedAt informa o início só enquanto grava", async () => {
  installBrowser();
  const module = await recorder();
  assert.equal(module.meetingStartedAt(), null);
  const before = Date.now();
  await module.startMeetingCapture({ mode: "mic" });
  assert.ok(module.meetingStartedAt() >= before && module.meetingStartedAt() <= Date.now());
  await module.stopMeetingCapture();
  assert.equal(module.meetingStartedAt(), null);
});
