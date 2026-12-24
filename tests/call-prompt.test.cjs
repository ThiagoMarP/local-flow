const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { EventEmitter } = require("node:events");
const path = require("node:path");
const { PassThrough } = require("node:stream");
const test = require("node:test");
const { CallMonitor } = require("../src/main/call-monitor.cjs");
const { CallPrompt } = require("../src/main/call-prompt.cjs");

const DISCORD = [{ name: "discord", capture: true, render: true, titles: [] }];

function setup(context, options = {}) {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const state = { shown: null, recording: false, enabled: true, notices: [], calls: [], refuse: null };
  const record = (value) => {
    state.recording = value;
    prompt.onRecordingChange(value);
  };
  const act = (name, value) => async () => {
    state.calls.push(name);
    if (state.refuse) return { ok: false, reason: state.refuse };
    record(value);
    return { ok: true };
  };
  const prompt = new CallPrompt({
    window: {
      show: ({ kind, label }) => { state.shown = `${kind} ${label}`; },
      hide: () => { state.shown = null; },
    },
    isEnabled: () => state.enabled,
    isRecording: () => state.recording,
    startRecording: act("start", true),
    stopRecording: act("stop", false),
    notify: (message) => state.notices.push(message),
    startPromptMs: 60000,
    detectorOptions: { startMs: 3000, endMs: 10000 },
    ...options,
  });
  const tick = (ms) => context.mock.timers.tick(ms);
  const enter = () => { prompt.onApps(DISCORD); tick(3000); };
  const leave = () => { prompt.onApps([]); tick(10000); };
  return { prompt, state, record, tick, enter, leave };
}

test("a chamada pergunta, aceitar grava, e o fim dela pergunta se para", async (context) => {
  const { prompt, state, enter, leave } = setup(context);
  enter();
  assert.equal(state.shown, "start Discord");
  await prompt.answer(true);
  assert.deepEqual([state.recording, state.shown], [true, null]);
  leave();
  assert.equal(state.shown, "end Discord");
  assert.equal(state.recording, true, "nunca para sozinho");
  await prompt.answer(true);
  assert.deepEqual([state.recording, state.shown], [false, null]);
  assert.deepEqual(state.calls, ["start", "stop"]);
});

test("agora não vale até a chamada acabar", async (context) => {
  const { prompt, state, tick, enter, leave } = setup(context);
  enter();
  await prompt.answer(false);
  prompt.onApps(DISCORD);
  tick(600000);
  assert.equal(state.shown, null);
  leave();
  assert.equal(state.shown, null);
  enter();
  assert.equal(state.shown, "start Discord");
  assert.deepEqual(state.calls, []);
});

test("sem resposta a pergunta sai, e sai também quando a chamada acaba", (context) => {
  const { state, tick, enter, leave } = setup(context);
  enter();
  tick(60000);
  assert.equal(state.shown, null);
  leave();
  enter();
  assert.equal(state.shown, "start Discord");
  leave();
  assert.equal(state.shown, null);
});

test("gravação começada pelo atalho dispensa a pergunta e ganha o aviso do fim", (context) => {
  const { state, record, tick, enter, leave } = setup(context);
  enter();
  record(true);
  assert.equal(state.shown, null);
  leave();
  assert.equal(state.shown, "end Discord");
  tick(600000);
  assert.equal(state.shown, "end Discord", "continua gravando, então a pergunta fica");
  record(false);
  assert.equal(state.shown, null);
});

test("quem já gravava quando a chamada começou não é interrompido", (context) => {
  const { state, record, enter, leave } = setup(context);
  record(true);
  enter();
  assert.equal(state.shown, null);
  leave();
  assert.equal(state.shown, "end Discord");
  enter();
  assert.equal(state.shown, null, "voltou para a chamada");
});

test("continuar gravando não pergunta de novo", async (context) => {
  const { prompt, state, record, enter, leave } = setup(context);
  enter();
  record(true);
  leave();
  await prompt.answer(false);
  assert.deepEqual([state.recording, state.shown], [true, null]);
});

test("recusa do gravador vira aviso, e clique repetido não conta duas vezes", async (context) => {
  const { prompt, state, enter } = setup(context);
  state.refuse = "Finalize o ditado antes.";
  enter();
  await Promise.all([prompt.answer(true), prompt.answer(true)]);
  assert.deepEqual(state.calls, ["start"]);
  assert.deepEqual(state.notices, ["Finalize o ditado antes."]);
  assert.equal(state.shown, null);
});

test("desligado nas configurações, não pergunta", (context) => {
  const { prompt, state, enter } = setup(context);
  state.enabled = false;
  enter();
  assert.equal(state.shown, null);
  state.enabled = true;
  prompt.reset();
  enter();
  assert.equal(state.shown, "start Discord");
  prompt.reset();
  assert.equal(state.shown, null);
});

test("monitor que cai volta sozinho, até um limite", (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const children = [];
  const seen = [];
  const monitor = new CallMonitor({
    scriptPath: "x.ps1",
    onApps: (apps) => seen.push(apps.length),
    restartDelayMs: 10,
    spawnProcess: () => {
      const child = Object.assign(new EventEmitter(), {
        stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
        kill() { this.killed = true; },
      });
      children.push(child);
      return child;
    },
  });
  monitor.start();
  monitor.start();
  assert.equal(children.length, 1);
  monitor.handleLine("lixo");
  monitor.handleLine(JSON.stringify({ event: "apps", apps: DISCORD }));
  assert.deepEqual(seen, [1]);
  for (let round = 0; round < 6; round += 1) {
    children.at(-1).emit("exit", 1);
    context.mock.timers.tick(10);
  }
  assert.equal(children.length, 4);
  assert.deepEqual(seen, [1, 0, 0, 0, 0]);
  monitor.stop();
  monitor.start();
  assert.equal(children.length, 5);
  monitor.stop();
  assert.equal(children[4].killed, true);
});

test("o script do monitor compila, responde e sai com o aplicativo", { skip: process.platform !== "win32" }, () => {
  const script = path.join(__dirname, "..", "native", "windows", "call-monitor.ps1");
  // stdin already closed: it answers "ready" and leaves on its own.
  const result = spawnSync("powershell.exe",
    ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script],
    { input: "", encoding: "utf8", timeout: 60000, windowsHide: true });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /"event":"ready"/);
});
