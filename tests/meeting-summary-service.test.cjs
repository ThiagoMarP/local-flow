const test = require("node:test");
const assert = require("node:assert");
const {
  MeetingSummaryService,
  cleanMarkdown,
} = require("../src/main/services/meeting-summary-service.cjs");

test("cleanMarkdown remove cerca de código e preâmbulo antes do título", () => {
  assert.strictEqual(
    cleanMarkdown("```markdown\n# Ata\n\n## Resumo\nok\n```"),
    "# Ata\n\n## Resumo\nok",
  );
  assert.strictEqual(
    cleanMarkdown("Claro! Aqui está a ata:\n# Ata da Reunião\n## Resumo\nok"),
    "# Ata da Reunião\n## Resumo\nok",
  );
  assert.strictEqual(cleanMarkdown(""), "");
});

test("summarize retorna a ata em markdown do modelo", async () => {
  const fake = async (url, options) => {
    assert.match(url, /\/api\/generate$/);
    const body = JSON.parse(options.body);
    assert.strictEqual(body.format, undefined);
    assert.match(body.system, /^# \[assunto principal/m);
    assert.match(body.system, /## Resumo Executivo/);
    return {
      ok: true,
      json: async () => ({
        response: "# Ata da Reunião\n\n## Resumo Executivo\nTudo certo.",
      }),
    };
  };
  const service = new MeetingSummaryService({ fetchImpl: fake });
  const out = await service.summarize("[Você] oi\n[Chamada] tudo bem?");
  assert.strictEqual(out.applied, true);
  assert.match(out.markdown, /## Resumo Executivo/);
});

test("summarize faz fallback quando o Ollama está offline", async () => {
  const fake = async () => {
    throw new TypeError("fetch failed");
  };
  const service = new MeetingSummaryService({ fetchImpl: fake });
  const out = await service.summarize("[Você] oi");
  assert.strictEqual(out.applied, false);
  assert.strictEqual(out.reason, "ollama-unavailable");
  assert.strictEqual(out.markdown, null);
});

test("summarize faz fallback quando a resposta não tem título", async () => {
  const fake = async () => ({
    ok: true,
    json: async () => ({ response: "só um texto solto sem markdown" }),
  });
  const service = new MeetingSummaryService({ fetchImpl: fake });
  const out = await service.summarize("[Você] oi");
  assert.strictEqual(out.applied, false);
  assert.strictEqual(out.reason, "invalid-response");
});

test("summarize faz fallback com entrada vazia", async () => {
  const service = new MeetingSummaryService({ fetchImpl: async () => ({}) });
  const out = await service.summarize("");
  assert.strictEqual(out.applied, false);
  assert.strictEqual(out.reason, "empty-input");
});

const { PART_CHARS, splitTranscript, summaryBudget } = require("../src/main/services/meeting-summary-service.cjs");

// Uma reunião de ~40 min tinha o começo cortado (num_ctx fixo em 8192) e
// estourava o limite de 45 s mesmo no modelo pequeno. O orçamento acompanha o
// tamanho da transcrição.
test("contexto e tempo limite acompanham o tamanho da reunião", () => {
  const short = summaryBudget("x".repeat(3000));
  assert.strictEqual(short.numCtx, 8192);
  assert.ok(short.timeoutMs >= 90000);

  // The largest single request: more than this is summarized in parts.
  const part = summaryBudget("x".repeat(PART_CHARS));
  assert.ok(part.numCtx >= PART_CHARS / 3 + 2000, `numCtx ${part.numCtx}`);
  assert.strictEqual(part.numCtx % 1024, 0);
  assert.ok(part.timeoutMs > short.timeoutMs);
  assert.strictEqual(summaryBudget("x".repeat(400000)).timeoutMs, 900000);
});

test("pede sem raciocínio e com o contexto do orçamento", async () => {
  let body;
  const fake = async (_url, options) => {
    body = JSON.parse(options.body);
    return { ok: true, json: async () => ({ response: "# Ata da Reunião\n\n## Resumo Executivo\nok" }) };
  };
  const service = new MeetingSummaryService({ fetchImpl: fake });
  const transcript = "[Você] fala longa ".repeat(1300);
  await service.summarize(transcript);
  assert.strictEqual(body.think, false);
  assert.strictEqual(body.options.num_ctx, summaryBudget(transcript.trim()).numCtx);
  assert.ok(body.options.num_ctx > 8192);
});

test("tempo limite configurado menor não corta reunião longa", async () => {
  let aborted = false;
  const fake = (_url, options) => new Promise((resolve) => {
    options.signal.addEventListener("abort", () => { aborted = true; });
    setTimeout(() => resolve({ ok: true, json: async () => ({ response: "# Ata\n\nok" }) }), 1500);
  });
  const service = new MeetingSummaryService({ fetchImpl: fake, timeoutMs: 1000 });
  const out = await service.summarize("[Você] oi");
  assert.strictEqual(aborted, false);
  assert.strictEqual(out.applied, true);
});

function longTranscript(turns) {
  return Array.from({ length: turns }, (_, index) =>
    `[Você] ponto ${index} ${"palavra ".repeat(100)}`.trim()).join("\n");
}

function answering(reply) {
  const bodies = [];
  const service = new MeetingSummaryService({ fetchImpl: async (_url, options) => {
    const body = JSON.parse(options.body);
    bodies.push(body);
    return { ok: true, json: async () => ({ response: reply(body, bodies.length) }) };
  } });
  return { bodies, service };
}

const MINUTES = "# Ata da Reunião\n\nok";

test("reunião longa é resumida em partes, sem perder nenhuma fala", async () => {
  const transcript = longTranscript(200);
  const { bodies, service } = answering((body) =>
    /<notas>/.test(body.prompt) ? MINUTES : "## Tópicos\n* nota");
  const progress = [];
  const out = await service.summarize(transcript, { onProgress: (event) => progress.push(event) });
  assert.strictEqual(out.applied, true);
  const sent = bodies.slice(0, -1).map((body) => body.prompt).join("\n");
  for (let index = 0; index < 200; index++) assert.ok(sent.includes(`ponto ${index} `), `fala ${index}`);
  for (const body of bodies) assert.ok(body.prompt.length / 3 < body.options.num_ctx - 1500);
  assert.strictEqual(new Set(bodies.map((body) => body.options.num_ctx)).size, 1);
  assert.deepStrictEqual(progress, bodies.map((_, index) => ({ part: index + 1, parts: bodies.length })));
});

test("parte que falha é avisada no resumo", async () => {
  const { service } = answering((body) => /<notas>/.test(body.prompt) ? MINUTES
    : /^Parte 2 /.test(body.prompt) ? "" : "## Tópicos\n* nota");
  const out = await service.summarize(longTranscript(100));
  assert.strictEqual(out.applied, true);
  assert.match(out.markdown, /a parte 2 de \d+ da reunião não entrou neste resumo/);
});

test("fala única maior que uma parte é dividida e mantém quem falou", () => {
  const parts = splitTranscript(`[Chamada] ${"palavra ".repeat(9000)}`);
  assert.ok(parts.length > 1);
  for (const part of parts) {
    assert.ok(part.startsWith("[Chamada] "));
    assert.ok(part.length <= PART_CHARS);
  }
});

// Node's fetch drops a request whose headers take more than 300 s, which is
// how long a CPU summary can take. The default transport must not be fetch.
test("o pedido ao Ollama não passa pelo fetch do Node", async () => {
  const server = require("node:http").createServer((request, response) => {
    request.resume().on("end", () => response.end(JSON.stringify({ response: MINUTES })));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new TypeError("fetch failed"); };
  try {
    const service = new MeetingSummaryService({
      endpoint: `http://127.0.0.1:${server.address().port}` });
    const out = await service.summarize("[Você] oi");
    assert.strictEqual(out.applied, true, out.reason);
  } finally {
    globalThis.fetch = originalFetch;
    server.close();
  }
  const closed = new MeetingSummaryService({ endpoint: "http://127.0.0.1:1" });
  assert.strictEqual((await closed.summarize("[Você] oi")).reason, "ollama-unavailable");
});

test("modelo automático usa o melhor instalado", async () => {
  const chosen = async (installed) => {
    let model;
    const service = new MeetingSummaryService({ fetchImpl: async (url, options) => {
      if (url.endsWith("/api/tags")) {
        if (!installed) throw new TypeError("fetch failed");
        return { ok: true, json: async () => ({ models: installed.map((name) => ({ name })) }) };
      }
      ({ model } = JSON.parse(options.body));
      return { ok: true, json: async () => ({ response: MINUTES }) };
    } });
    const out = await service.summarize("[Você] oi", { model: "auto" });
    assert.strictEqual(out.model, model);
    return model;
  };
  assert.strictEqual(await chosen(["qwen2.5:3b", "qwen3.5:4b", "llama3:8b"]), "qwen3.5:4b");
  assert.strictEqual(await chosen(["llama3:8b"]), "llama3:8b");
  assert.strictEqual(await chosen([]), "qwen2.5:3b");
  assert.strictEqual(await chosen(null), "qwen2.5:3b");
});

test("no automático, um modelo lento demais dá lugar ao menor", async () => {
  const asked = [];
  const service = new MeetingSummaryService({ fetchImpl: async (url, options) => {
    if (url.endsWith("/api/tags")) {
      return { ok: true, json: async () => ({ models: [{ name: "qwen3.5:9b" }, { name: "qwen3.5:4b" }] }) };
    }
    const { model } = JSON.parse(options.body);
    asked.push(model);
    if (model === "qwen3.5:9b") throw Object.assign(new Error("lento"), { name: "AbortError" });
    return { ok: true, json: async () => ({ response: MINUTES }) };
  } });
  const out = await service.summarize("[Você] oi", { model: "auto" });
  assert.deepStrictEqual(asked, ["qwen3.5:9b", "qwen3.5:4b"]);
  assert.strictEqual(out.applied, true);
  assert.strictEqual(out.model, "qwen3.5:4b");
});
