const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const path = require("node:path");
const test = require("node:test");
const { OllamaRunner, findOllama } = require("../src/main/services/ollama-runner.cjs");

function setup({ open = false, opens = true, executable = "ollama.exe", ...options } = {}) {
  const calls = { spawned: [], stopped: 0 };
  let up = open;
  const runner = new OllamaRunner({
    endpoint: "http://127.0.0.1:11434",
    executable,
    fetchImpl: async () => {
      if (!up) throw new TypeError("fetch failed");
      return { ok: true };
    },
    spawnProcess: (file, args, spawnOptions) => {
      calls.spawned.push({ file, args, host: spawnOptions.env.OLLAMA_HOST });
      const child = new EventEmitter();
      if (opens) up = true;
      else setImmediate(() => child.emit("exit", 1));
      return child;
    },
    stopProcess: () => { calls.stopped += 1; up = false; },
    lingerMs: 5,
    ...options,
  });
  return { runner, calls };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 40));

test("abre o Ollama fechado para o trabalho e fecha depois", async () => {
  const { runner, calls } = setup();
  assert.equal(await runner.use(async () => {
    assert.equal(calls.stopped, 0);
    return "resumo";
  }), "resumo");
  assert.deepEqual(calls.spawned, [{ file: "ollama.exe", args: ["serve"], host: "127.0.0.1:11434" }]);
  await settle();
  assert.equal(calls.stopped, 1);
});

test("o Ollama que já estava aberto não é tocado", async () => {
  const { runner, calls } = setup({ open: true });
  await runner.use(async () => {});
  await settle();
  runner.stop();
  assert.deepEqual(calls, { spawned: [], stopped: 0 });
});

test("dois trabalhos juntos usam um servidor só, até o último acabar", async () => {
  const { runner, calls } = setup();
  let release;
  const long = runner.use(() => new Promise((resolve) => { release = resolve; }));
  await runner.use(async () => {});
  await settle();
  assert.equal(calls.stopped, 0);
  release();
  await long;
  await settle();
  assert.equal(calls.spawned.length, 1);
  assert.equal(calls.stopped, 1);
});

test("sem Ollama, ou com um que não abre, o trabalho roda e diz o que houve", async () => {
  for (const options of [{ executable: null }, { opens: false }]) {
    const { runner } = setup(options);
    assert.equal(await runner.use(async () => "sem resposta"), "sem resposta");
  }
});

test("o trabalho que falha também libera o servidor", async () => {
  const { runner, calls } = setup();
  await assert.rejects(runner.use(async () => { throw new Error("x"); }), /x/);
  await settle();
  assert.equal(calls.stopped, 1);
});

test("procura o Ollama na pasta de instalação e depois no PATH", () => {
  const installed = path.join("C:\\u", "Programs", "Ollama", "ollama.exe");
  const inPath = path.join("D:\\o", "ollama.exe");
  const env = { LOCALAPPDATA: "C:\\u", PATH: ["C:\\w", "D:\\o"].join(path.delimiter) };
  assert.equal(findOllama(env, () => true), installed);
  assert.equal(findOllama(env, (file) => file === inPath), inPath);
  assert.equal(findOllama(env, () => false), null);
});
