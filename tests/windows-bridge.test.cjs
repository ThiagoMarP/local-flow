const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");
const test = require("node:test");
const { WindowsBridge } = require("../src/main/windows-bridge.cjs");

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Stand-in for the PowerShell helper: `answer(request)` returns the result, or
// undefined to hang on that command, as a frozen window makes the real one do.
function createHelpers(answer) {
  const helpers = [];
  const spawnProcess = () => {
    const child = new EventEmitter();
    const helper = { child, requests: [], killed: false };
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    // Like the real one, the exit is reported some time after the kill.
    child.kill = () => {
      helper.killed = true;
      setTimeout(() => child.emit("exit", null), 15);
    };
    child.stdin.on("data", (chunk) => {
      for (const line of chunk.toString().split("\n").filter(Boolean)) {
        const request = JSON.parse(line);
        helper.requests.push(request.command);
        const result = answer(request, helpers.length);
        if (result === undefined) continue;
        child.stdout.write(`${JSON.stringify({ id: request.id, ok: true, result })}\n`);
      }
    });
    helpers.push(helper);
    return child;
  };
  return { helpers, spawnProcess };
}

test("auxiliar travado é trocado e o gesto seguinte funciona", async () => {
  const { helpers, spawnProcess } = createHelpers((request, count) =>
    request.command === "paste" && count === 1 ? undefined : { hwnd: String(count) });
  const bridge = new WindowsBridge({ scriptPath: "x.ps1", timeoutMs: 20, spawnProcess });
  assert.equal((await bridge.captureForeground()).hwnd, "1");
  await assert.rejects(bridge.pasteTo("1", "1"), /não respondeu ao comando paste/);
  assert.equal(helpers[0].killed, true);
  assert.equal(helpers.length, 2, "o novo auxiliar sobe na hora, já aquecendo");

  const next = bridge.captureForeground();
  await wait(30); // a saída do antigo chega agora e não pode derrubar o novo
  assert.equal((await next).hwnd, "2");
  assert.equal((await bridge.captureForeground()).hwnd, "2");
  assert.equal(helpers.length, 2);
  bridge.dispose();
});

test("trocar o auxiliar rejeita também quem estava na fila", async () => {
  const { spawnProcess } = createHelpers((request) =>
    request.command === "capture" ? { hwnd: "1" } : undefined);
  const bridge = new WindowsBridge({ scriptPath: "x.ps1", timeoutMs: 20, spawnProcess });
  await bridge.captureForeground();
  const startedAt = Date.now();
  const paste = bridge.pasteTo("1", "1");
  const queued = bridge.request("focus", { hwnd: "1" }, 5000);
  await Promise.all([assert.rejects(paste), assert.rejects(queued)]);
  assert.ok(Date.now() - startedAt < 1000);
  bridge.dispose();
});

test("captura demorada durante a subida não reinicia o auxiliar", async () => {
  const { helpers, spawnProcess } = createHelpers(() => undefined);
  const bridge = new WindowsBridge({ scriptPath: "x.ps1", captureTimeoutMs: 10, spawnProcess });
  await assert.rejects(bridge.captureForeground(), /capture/);
  assert.equal(helpers.length, 1);
  assert.equal(helpers[0].killed, false);
  bridge.dispose();
});

test("auxiliar que nunca responde é trocado depois da tolerância", async () => {
  const { helpers, spawnProcess } = createHelpers((_request, count) =>
    count === 1 ? undefined : { hwnd: "2" });
  const bridge = new WindowsBridge({
    scriptPath: "x.ps1",
    captureTimeoutMs: 10,
    startupGraceMs: 0,
    spawnProcess,
  });
  await assert.rejects(bridge.captureForeground());
  assert.equal(helpers[0].killed, true);
  assert.equal((await bridge.captureForeground()).hwnd, "2");
  bridge.dispose();
});

// Uma colagem esquecida na fila sairia mais tarde, no app que estivesse aberto.
test("colagem que expira nunca fica na fila, nem durante a subida", async () => {
  const { helpers, spawnProcess } = createHelpers(() => undefined);
  const bridge = new WindowsBridge({ scriptPath: "x.ps1", timeoutMs: 10, spawnProcess });
  await assert.rejects(bridge.pasteTo("1", "1"));
  assert.equal(helpers[0].killed, true);
  bridge.dispose();
});

test("auxiliar que morre sozinho sobe de novo no pedido seguinte", async () => {
  const { helpers, spawnProcess } = createHelpers((request, count) =>
    request.command === "paste" ? undefined : { hwnd: String(count) });
  const bridge = new WindowsBridge({ scriptPath: "x.ps1", spawnProcess });
  await bridge.captureForeground();
  const paste = bridge.pasteTo("1", "1");
  helpers[0].child.emit("exit", 1);
  await assert.rejects(paste, /encerrado com código 1/);
  assert.equal((await bridge.captureForeground()).hwnd, "2");
  bridge.dispose();
});
