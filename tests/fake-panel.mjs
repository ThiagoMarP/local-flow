// The whole panel in a test: its real page, the real preload and every real
// module, renderer.js included. Only what is outside of the page is made up:
// the main process, the microphone and the screen. Not a test file, like
// fake-dom.mjs.
import { readFileSync } from "node:fs";
import { MODEL_CATALOG } from "../src/main/services/model-installer.cjs";
import { normalizeSettings, publicSettings } from "../src/main/services/settings-store.cjs";
import { byId, installFakeDom, loadPage } from "./fake-dom.mjs";

const read = (file) => readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");
const PAGE = read("renderer/index.html");
const PRELOAD = read("preload/preload.cjs");
// Every panel opens on 22/12/2026, a Tuesday, at 15:00.
export const NOW = new Date(2026, 11, 22, 15, 0).getTime();
const DAY_MS = 86_400_000;
const STEP_MS = 50;

const flush = () => new Promise((resolve) => setImmediate(resolve));
let opened = 0;

export function dayKey(daysAgo = 0) {
  const date = new Date(NOW - daysAgo * DAY_MS);
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((part) => String(part).padStart(2, "0")).join("-");
}

// What main answers, by channel. A test replaces the answers it is about.
function createAnswers({ settings, history, meetings, models, outdated, engines, ollama, notices, week }) {
  let stored = normalizeSettings({ profile: "parakeet", meetingProfile: "parakeet", soundCues: false, ...settings });
  let items = history;
  let nextId = 0;
  const installed = (profile) => models.includes(profile);
  const describe = (entry) => {
    const { name, approxBytes } = outdated.includes(entry.profile) ? entry.replaces : entry;
    return { name, approxBytes, available: installed(entry.profile) };
  };
  const available = { whisperAvailable: engines.includes("whisper"), parakeetAvailable: engines.includes("parakeet") };
  return {
    "runtime:inspect": () => ({
      ...available,
      profiles: Object.fromEntries(Object.entries(MODEL_CATALOG).map(([id, entry]) => [id, describe(entry)])),
      revision: ollama,
      shortcut: {
        accelerator: stored.shortcut,
        display: publicSettings(stored).shortcutDisplay,
        registered: true,
        error: null,
      },
      hotkey: { enabled: true, ready: true, display: "Ctrl + Win" },
      settings: publicSettings(stored),
      notices,
    }),
    "setup:status": () => ({
      ...available,
      modelsDir: "C:\\modelos",
      activeProfile: stored.profile,
      models: Object.fromEntries(Object.entries(MODEL_CATALOG).map(([profile, entry]) =>
        [profile, { profile, ...describe(entry), update: outdated.includes(profile) ? entry : null }])),
      ollama,
    }),
    "settings:update": (patch) => {
      stored = normalizeSettings({ ...stored, ...patch });
      return publicSettings(stored);
    },
    "transcription:run": () => ({ text: "Texto ditado", historyId: `novo-${++nextId}`, autoPasted: true }),
    "transcription:cancel": () => ({ accepted: true }),
    "clipboard:write": () => true,
    "history:getLast": () => items[0] || null,
    "history:list": () => items,
    "history:saveCorrection": (id, text) => ({ ...items.find((item) => item.id === id), correctedText: text }),
    "history:remove": (id) => (items = items.filter((item) => item.id !== id)),
    "history:clear": () => (items = []),
    "usage:summary": () => ({
      days: week.map((words, index) =>
        ({ date: dayKey(6 - index), words, transcriptions: words ? 1 : 0, seconds: 0 })),
      week: { words: week.reduce((sum, words) => sum + words, 0) },
      total: { transcriptions: week.filter(Boolean).length },
    }),
    "meetings:list": () => meetings,
    "meeting:toggle": () => ({ ok: true }),
    "meeting:capture-start": () => ({ id: "reuniao" }),
    "meeting:capture-chunk": () => ({}),
    "meeting:capture-complete": () => ({ chunkCount: 1 }),
  };
}

// The Web Audio and the devices, up to what the capture worklet hands over.
function installAudio(getUserMedia) {
  const worklets = [];
  const tracks = [];
  const openTrack = () => {
    const track = { onended: null, stopped: false, stop() { track.stopped = true; } };
    tracks.push(track);
    return { getTracks: () => [track] };
  };
  const node = () => ({ gain: {}, connect() {}, disconnect() {} });
  globalThis.AudioContext = class {
    state = "running";
    sampleRate = 48_000;
    currentTime = 0;
    destination = {};
    audioWorklet = { addModule: async () => {} };
    createMediaStreamSource() { return node(); }
    createGain() { return node(); }
    async resume() { this.state = "running"; }
    async suspend() { this.state = "suspended"; }
    async close() { this.state = "closed"; }
  };
  globalThis.AudioWorkletNode = class {
    constructor() {
      const port = {
        onmessage: null,
        postMessage(message) { if (message === "flush") port.onmessage({ data: { flushed: true } }); },
      };
      Object.assign(this, { port, connect() {}, disconnect() {} });
      worklets.push(this);
    }
  };
  navigator.mediaDevices.getUserMedia = (constraints) =>
    (getUserMedia ? getUserMedia(constraints, openTrack) : Promise.resolve(openTrack()));
  return { worklets, tracks };
}

// Opens the panel and waits until it has settled. The clock is the test's: only
// pass() moves it.
//
// - settings: over the defaults, in the shape of the settings file
// - history, meetings: what main has stored, newest first
// - models, engines: what is installed ("parakeet", "whisper")
// - outdated: models whose file is still the one the current version replaced
// - week: words per day, oldest first
// - answers: by IPC channel, over what the made-up main process says
// - getUserMedia(constraints, openTrack), storage: the browser's own
export async function openPanel(t, {
  settings = {}, history = [], meetings = [], models = ["parakeet"], outdated = [], engines = ["whisper", "parakeet"],
  ollama = { available: false, models: [] }, notices = [], week = [0, 0, 0, 0, 0, 0, 0],
  answers = {}, getUserMedia, storage = {},
} = {}) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: NOW });
  const { window, document, press, Event } = installFakeDom();
  const audio = installAudio(getUserMedia);
  const main = {
    ...createAnswers({ settings, history, meetings, models, outdated, engines, ollama, notices, week }),
    ...answers,
  };
  const sent = [];
  const listeners = new Map();
  const ipcRenderer = {
    // As Electron does it: a copy goes each way and an error arrives wrapped.
    async invoke(channel, ...args) {
      const copies = structuredClone(args);
      sent.push({ channel, args: copies });
      try {
        if (!main[channel]) throw new Error(`No handler registered for '${channel}'`);
        return structuredClone(await main[channel](...copies));
      } catch (error) {
        throw new Error(`Error invoking remote method '${channel}': ${error}`);
      }
    },
    send(channel, ...args) { sent.push({ channel, args: structuredClone(args) }); },
    on(channel, handler) { listeners.set(channel, [...(listeners.get(channel) || []), handler]); },
  };
  const contextBridge = { exposeInMainWorld: (name, api) => { window[name] = api; } };
  new Function("require", PRELOAD)(() => ({ contextBridge, ipcRenderer }));

  let nextRun = 0;
  Object.assign(window, {
    document,
    performance,
    crypto: { randomUUID: () => `ditado-${++nextRun}` },
    location: { search: "" },
    localStorage: { getItem: (key) => storage[key] ?? null, setItem: (key, value) => { storage[key] = value; } },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    // The screen never asks for a frame, so the backdrop stays as it is.
    requestAnimationFrame: () => 1,
  });
  globalThis.ResizeObserver = class { observe() {} };
  loadPage(PAGE);
  await import(`../src/renderer/renderer.js?panel=${++opened}`);
  await flush();

  const calls = (channel) => sent.filter((item) => item.channel === channel).map(({ args }) => args[0]);
  return {
    main,
    storage,
    tracks: audio.tracks,
    // What the page sent through a channel, oldest first.
    calls,
    // The last thing the capsule was told.
    get capsule() { return calls("ui:update-state").at(-1); },
    // An event of the main process.
    async send(channel, payload) {
      for (const handler of listeners.get(channel)) handler({}, payload);
      await flush();
    },
    // `target` is an id or a node.
    async click(target) {
      (typeof target === "string" ? byId(target) : target).click();
      await flush();
    },
    async change(id, value) {
      const node = byId(id);
      if (typeof value === "boolean") node.checked = value;
      else node.value = value;
      node.dispatchEvent(new Event("change", { bubbles: true }));
      await flush();
    },
    // A key pressed where the focus is.
    async press(key, init) {
      const event = press(document.activeElement, key, init);
      await flush();
      return event;
    },
    // Lets time go by, and what was waiting for it.
    async pass(milliseconds) {
      for (let left = milliseconds; left > 0; left -= STEP_MS) {
        t.mock.timers.tick(Math.min(left, STEP_MS));
        await flush();
      }
    },
    // Ten milliseconds of sound per frame. Five are enough to count as speech.
    speak(frames = 5, peak = 0.2) {
      for (let frame = 0; frame < frames; frame += 1) {
        audio.worklets[0].port.onmessage({
          data: { samples: new Float32Array(480).fill(peak), peak, rms: peak / 2 },
        });
      }
    },
  };
}
