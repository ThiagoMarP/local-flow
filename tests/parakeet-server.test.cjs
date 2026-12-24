const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const test = require("node:test");
const { ParakeetServer } = require("../src/main/services/parakeet-server.cjs");

function fakeRuntime({ readyAfter = 0, exitOnStart = false, exitWithoutCpu = false, respond } = {}) {
  const spawns = [];
  const requests = [];
  const spawnProcess = (executable, args, options) => {
    const child = new EventEmitter();
    child.killed = false;
    child.kill = () => {
      if (child.killed) return;
      child.killed = true;
      setImmediate(() => child.emit("exit", null));
    };
    const exits = exitOnStart || (exitWithoutCpu && !args.includes("cpu"));
    spawns.push({ executable, args, options, child, exits, readyPolls: 0 });
    if (exits) setImmediate(() => child.emit("exit", 1));
    return child;
  };
  const fetchImpl = async (url, init = {}) => {
    const current = spawns.at(-1);
    if (url.endsWith("/ready")) {
      current.readyPolls += 1;
      if (current.exits || current.child.killed || current.readyPolls <= readyAfter) {
        throw new Error("ECONNREFUSED");
      }
      return { ok: true };
    }
    requests.push({ url, init });
    if (respond) return respond(init);
    return { ok: true, json: async () => ({ text: "Olá." }) };
  };
  return { spawns, requests, spawnProcess, fetchImpl, pickPort: async () => 4321 };
}

function createServer(runtime, options = {}) {
  return new ParakeetServer({
    executable: "C:\\nemo-speech.exe",
    spawnProcess: runtime.spawnProcess,
    fetchImpl: runtime.fetchImpl,
    pickPort: runtime.pickPort,
    ...options,
  });
}

const wav = Buffer.from("RIFF");
const request = (extra = {}) => ({ wavBuffer: wav, modelPath: "m.gguf", ...extra });

test("sobe o servidor sob demanda e reaproveita entre ditados", async () => {
  const runtime = fakeRuntime({ readyAfter: 2 });
  const server = createServer(runtime);
  try {
    assert.equal(runtime.spawns.length, 0);
    assert.equal(await server.transcribe(request()), "Olá.");
    assert.equal(await server.transcribe(request()), "Olá.");
    assert.equal(runtime.spawns.length, 1);
    assert.deepEqual(runtime.spawns[0].args, [
      "--quiet", "serve", "--asr-model", "m.gguf", "--device", "auto",
      "--host", "127.0.0.1", "--port", "4321", "--no-ui",
    ]);
    assert.equal(
      runtime.requests[0].url,
      "http://127.0.0.1:4321/v1/audio/transcriptions",
    );
  } finally {
    server.dispose();
  }
});

test("passa a chave pela variável de ambiente, nunca pela linha de comando", async () => {
  const runtime = fakeRuntime();
  const server = createServer(runtime);
  try {
    await server.transcribe(request());
    const { args, options } = runtime.spawns[0];
    const key = options.env.NEMO_SPEECH_HTTP_API_KEY;
    assert.match(key, /^[0-9a-f]{48}$/);
    assert.ok(!args.some((arg) => arg.includes(key)));
    assert.equal(runtime.requests[0].init.headers.Authorization, `Bearer ${key}`);
  } finally {
    server.dispose();
  }
});

test("aceita limite de tempo fracionário, como o do fim de uma reunião", async () => {
  const runtime = fakeRuntime();
  const server = createServer(runtime);
  try {
    assert.equal(await server.transcribe(request({ timeoutMs: 136447.875 })), "Olá.");
  } finally {
    server.dispose();
  }
});

test("ditados simultâneos compartilham a mesma subida", async () => {
  const runtime = fakeRuntime({ readyAfter: 3 });
  const server = createServer(runtime);
  try {
    await Promise.all([server.transcribe(request()), server.transcribe(request())]);
    assert.equal(runtime.spawns.length, 1);
  } finally {
    server.dispose();
  }
});

test("desliga sozinho depois do tempo ocioso e sobe de novo no próximo ditado", async () => {
  const runtime = fakeRuntime();
  const events = [];
  const server = createServer(runtime, {
    idleMs: 20,
    onEvent: (event, metadata) => events.push({ event, metadata }),
  });
  try {
    await server.transcribe(request());
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(runtime.spawns[0].child.killed, true);
    assert.ok(events.some(
      (e) => e.event === "parakeet_server_stopped" && e.metadata.reason === "idle",
    ));
    await server.transcribe(request());
    assert.equal(runtime.spawns.length, 2);
  } finally {
    server.dispose();
  }
});

test("não desliga por ociosidade durante um ditado em andamento", async () => {
  let release;
  const runtime = fakeRuntime({
    respond: () => new Promise((resolve) => {
      release = () => resolve({ ok: true, json: async () => ({ text: "Longo." }) });
    }),
  });
  const server = createServer(runtime, { idleMs: 10 });
  try {
    const running = server.transcribe(request());
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(runtime.spawns[0].child.killed, false);
    release();
    assert.equal(await running, "Longo.");
  } finally {
    server.dispose();
  }
});

test("desativa o servidor quando ele não consegue subir", async () => {
  const runtime = fakeRuntime({ exitOnStart: true });
  const events = [];
  const server = createServer(runtime, { onEvent: (event) => events.push(event) });
  await assert.rejects(server.transcribe(request()));
  assert.equal(server.available, false);
  assert.ok(events.includes("parakeet_server_start_failed"));
});

test("cancelar o ditado rejeita com AbortError e mantém o servidor", async () => {
  const runtime = fakeRuntime({
    respond: (init) => new Promise((_, reject) => {
      init.signal.addEventListener("abort", () => reject(new Error("aborted")));
    }),
  });
  const server = createServer(runtime);
  const controller = new AbortController();
  try {
    const running = server.transcribe(request({ signal: controller.signal }));
    setTimeout(() => controller.abort(), 20);
    await assert.rejects(running, { name: "AbortError" });
    assert.equal(server.available, true);
  } finally {
    server.dispose();
  }
});

test("erro HTTP vira falha para o chamador recorrer ao CLI", async () => {
  const runtime = fakeRuntime({ respond: async () => ({ ok: false, status: 500 }) });
  const server = createServer(runtime);
  try {
    await assert.rejects(server.transcribe(request()), /HTTP 500/);
  } finally {
    server.dispose();
  }
});

test("encerrar o app mata o processo do servidor", async () => {
  const runtime = fakeRuntime();
  const server = createServer(runtime);
  await server.transcribe(request());
  server.dispose();
  assert.equal(runtime.spawns[0].child.killed, true);
  assert.equal(server.available, false);
});

// Reuniões precisam do horário de cada palavra para intercalar as falas.
test("com palavras, pede verbose_json e devolve texto e palavras", async () => {
  const words = [{ word: "Oi.", start: 0.2, end: 0.6 }];
  const runtime = fakeRuntime({
    respond: () => ({ ok: true, json: async () => ({ text: "Oi.", words }) }),
  });
  const server = createServer(runtime);
  const result = await server.transcribe(request({ withWords: true }));
  assert.deepEqual(result, { text: "Oi.", words });
  assert.equal(runtime.requests[0].init.body.get("response_format"), "verbose_json");
  server.dispose();
});

test("sem palavras, continua pedindo json e devolvendo só o texto", async () => {
  const runtime = fakeRuntime();
  const server = createServer(runtime);
  assert.equal(await server.transcribe(request()), "Olá.");
  assert.equal(runtime.requests[0].init.body.get("response_format"), "json");
  server.dispose();
});

// O servidor aquecido usa a GPU quando houver (5-6x mais rápido na Radeon
// 890M). Drivers AMD antigos não têm a extensão de bfloat16 do Vulkan e o
// dispositivo nem sobe; sem pedir bfloat16, o resto do Vulkan funciona.
test("servidor usa a GPU disponível sem exigir bfloat16 do driver", async () => {
  const runtime = fakeRuntime();
  const server = createServer(runtime);
  try {
    await server.transcribe(request());
    const { args, options } = runtime.spawns[0];
    assert.deepEqual(args.slice(args.indexOf("--device"), args.indexOf("--device") + 2), ["--device", "auto"]);
    assert.equal(options.env.GGML_VK_DISABLE_BFLOAT16, "1");
  } finally {
    server.dispose();
  }
});

// Neste motor, "auto" quer dizer GPU: sem placa ele sai na hora, e cada ditado
// pagaria de novo a carga do modelo pelo CLI.
test("sem placa de vídeo, o servidor sobe no processador", async () => {
  const runtime = fakeRuntime({ exitWithoutCpu: true });
  const ready = [];
  const server = createServer(runtime, { seesGpu: async () => false, onEvent: (name, data) => ready.push([name, data.device]) });
  try {
    assert.equal(await server.transcribe(request()), "Olá.");
    assert.deepEqual(runtime.spawns.map(({ args }) => args[args.indexOf("--device") + 1]), ["auto", "cpu"]);
    assert.deepEqual(ready, [["parakeet_server_ready", "cpu"]]);
  } finally {
    server.dispose();
  }
});

// Com placa, a falha é outra (driver acordando, porta ocupada): insistir no
// processador deixaria os próximos ditados lentos à toa.
test("com placa de vídeo, falhar ao subir não troca para o processador", async () => {
  const runtime = fakeRuntime({ exitWithoutCpu: true });
  const server = createServer(runtime, { seesGpu: async () => true });
  await assert.rejects(server.transcribe(request()), /não ficou pronto/);
  assert.equal(runtime.spawns.length, 1);
  assert.equal(server.available, false);
});

// Subir o servidor na GPU leva ~3 s (compilação de shaders). Aquecendo quando a
// gravação começa, a subida acontece enquanto a pessoa fala.
test("aquecer sobe o servidor uma vez e nunca lança erro", async () => {
  const runtime = fakeRuntime();
  const server = createServer(runtime);
  try {
    await server.prewarm("m.gguf");
    await server.prewarm("m.gguf");
    assert.equal(runtime.spawns.length, 1);
    assert.equal(await server.transcribe(request()), "Olá.");
    assert.equal(runtime.spawns.length, 1);
  } finally {
    server.dispose();
  }

  const broken = createServer(fakeRuntime({ exitOnStart: true }));
  await broken.prewarm("m.gguf");
  assert.equal(broken.available, false);
  broken.dispose();
});

// Like fetch on a server that stopped answering: it settles only when aborted,
// and its open socket keeps the process alive, which AbortSignal.timeout alone
// does not. Without that, Node 22 ends the run with the test still waiting.
const hangUntilAborted = ({ signal }) => new Promise((_, reject) => {
  const openSocket = setInterval(() => {}, 1000);
  signal.addEventListener("abort", () => {
    clearInterval(openSocket);
    reject(signal.reason);
  });
});

test("servidor travado é reiniciado no ditado seguinte", async () => {
  let hang = true;
  const runtime = fakeRuntime({
    respond: (init) => (hang
      ? hangUntilAborted(init)
      : { ok: true, json: async () => ({ text: "Voltou." }) }),
  });
  const server = createServer(runtime);
  try {
    await assert.rejects(server.transcribe(request({ timeoutMs: 30 })), /excedeu o limite/);
    assert.equal(runtime.spawns[0].child.killed, true);
    assert.equal(server.available, true);
    hang = false;
    assert.equal(await server.transcribe(request()), "Voltou.");
    assert.equal(runtime.spawns.length, 2);
  } finally {
    server.dispose();
  }
});

test("erro 5xx reinicia o servidor e erro 4xx não", async () => {
  for (const [status, killed] of [[500, true], [503, true], [400, false], [413, false]]) {
    const runtime = fakeRuntime({ respond: async () => ({ ok: false, status }) });
    const server = createServer(runtime);
    try {
      await assert.rejects(server.transcribe(request()), new RegExp(`HTTP ${status}`));
      assert.equal(runtime.spawns[0].child.killed, killed, String(status));
    } finally {
      server.dispose();
    }
  }
});

test("falha de um ditado não derruba o servidor no meio de outro", async () => {
  let release;
  let calls = 0;
  const runtime = fakeRuntime({
    respond: () => {
      calls += 1;
      if (calls > 1) return { ok: false, status: 500 };
      return new Promise((resolve) => {
        release = () => resolve({ ok: true, json: async () => ({ text: "Reunião." }) });
      });
    },
  });
  const server = createServer(runtime);
  try {
    await server.prewarm("m.gguf");
    const meeting = server.transcribe(request());
    await assert.rejects(server.transcribe(request()), /HTTP 500/);
    assert.equal(runtime.spawns[0].child.killed, false);
    release();
    assert.equal(await meeting, "Reunião.");
  } finally {
    server.dispose();
  }
});

test("falha ao subir vale por um tempo, não até reiniciar o app", async () => {
  const broken = fakeRuntime({ exitOnStart: true });
  const working = fakeRuntime();
  let runtime = broken;
  const server = new ParakeetServer({
    executable: "C:\\nemo-speech.exe",
    spawnProcess: (...args) => runtime.spawnProcess(...args),
    fetchImpl: (...args) => runtime.fetchImpl(...args),
    pickPort: async () => 4321,
    startRetryMs: 80,
  });
  try {
    await assert.rejects(server.transcribe(request()));
    assert.equal(server.available, false);
    runtime = working;
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.equal(server.available, true);
    assert.equal(await server.transcribe(request()), "Olá.");
  } finally {
    server.dispose();
  }
});

test("cancelar durante a subida libera o ditado na hora e mantém a subida", async () => {
  const runtime = fakeRuntime({ readyAfter: 8 });
  const server = createServer(runtime);
  const controller = new AbortController();
  try {
    const startedAt = performance.now();
    const running = server.transcribe(request({ signal: controller.signal }));
    setTimeout(() => controller.abort(), 20);
    await assert.rejects(running, { name: "AbortError", code: "ABORT_ERR" });
    assert.ok(performance.now() - startedAt < 400);
    assert.equal(await server.transcribe(request()), "Olá.");
    assert.equal(runtime.spawns.length, 1);
  } finally {
    server.dispose();
  }
});

test("porta que aceita e não responde não passa do limite de subida", { timeout: 5000 }, async () => {
  const runtime = fakeRuntime();
  const fetchImpl = (_url, init) => hangUntilAborted(init);
  const server = createServer({ ...runtime, fetchImpl }, { startupTimeoutMs: 150 });
  try {
    const startedAt = performance.now();
    await assert.rejects(server.transcribe(request()), /não ficou pronto/);
    assert.ok(performance.now() - startedAt < 1500);
    assert.equal(runtime.spawns[0].child.killed, true);
  } finally {
    server.dispose();
  }
});

test("resposta inválida não leva o texto ditado para a mensagem de erro", async () => {
  const runtime = fakeRuntime({
    respond: async () => ({ ok: true, json: async () => JSON.parse("segredo ditado") }),
  });
  const server = createServer(runtime);
  try {
    await assert.rejects(server.transcribe(request()), {
      message: "O servidor Parakeet devolveu uma resposta inválida.",
    });
  } finally {
    server.dispose();
  }
});
