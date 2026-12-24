const assert = require("node:assert/strict");
const test = require("node:test");
const { mkdtemp, readFile } = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const {
  PrivacyLogger,
  sanitizeMetadata,
} = require("../src/main/services/privacy-logger.cjs");

test("redige conteúdo sensível", () => {
  assert.deepEqual(
    sanitizeMetadata({
      text: "segredo",
      clipboardValue: "segredo",
      profile: "fast",
      nested: { vocabulary: ["nome"] },
      replacements: [{ from: "zap", to: "WhatsApp" }],
      snippets: [{ trigger: "assinatura", expansion: "nome" }],
    }),
    {
      text: "[REDACTED]",
      clipboardValue: "[REDACTED]",
      profile: "fast",
      nested: { vocabulary: "[REDACTED]" },
      replacements: "[REDACTED]",
      snippets: "[REDACTED]",
    },
  );
});

test("log gravado não contém texto ditado", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "lf-logs-"));
  const logger = new PrivacyLogger({ directory });
  await logger.info("dictation_completed", {
    text: "conteúdo privado",
    elapsedMs: 1200,
  });
  await logger.flush();
  const raw = await readFile(
    path.join(directory, "local-flow.jsonl"),
    "utf8",
  );
  assert.equal(raw.includes("conteúdo privado"), false);
  assert.equal(raw.includes("[REDACTED]"), true);
});

// O erro de um motor que falhou depois de transcrever traz o texto na saída, e
// o erro de JSON cita o trecho que não conseguiu ler.
test("log de erro não leva o texto que vem junto da mensagem", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "lf-logs-"));
  const logger = new PrivacyLogger({ directory });
  await logger.error("engine", new Error("Motor falhou (1)\nminha senha\n at segredo"));
  let syntaxError;
  try {
    JSON.parse("minha senha");
  } catch (error) {
    syntaxError = error;
  }
  await logger.error("json", syntaxError);
  const raw = await readFile(path.join(directory, "local-flow.jsonl"), "utf8");
  assert.doesNotMatch(raw, /senha|segredo/);
  const [engine, json] = raw.trim().split("\n").map((line) => JSON.parse(line).metadata);
  assert.equal(engine.errorMessage, "Motor falhou (1)");
  assert.match(engine.errorStack, /^at .*privacy-logger\.test\.cjs:\d+:\d+/);
  assert.equal(json.errorName, "SyntaxError");
  assert.equal(json.errorMessage, null);
});
