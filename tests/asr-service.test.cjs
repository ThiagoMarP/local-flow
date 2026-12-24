const assert = require("node:assert/strict");
const { mkdtemp, rm, writeFile } = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { createTranscriber, inspectAsrRuntime } = require("../src/main/services/asr-service.cjs");
const { MODEL_CATALOG } = require("../src/main/services/model-installer.cjs");
const { fakeModel } = require("./fake-model.cjs");

test("roteia o perfil Parakeet ao motor nativo", async () => {
  const calls = [];
  const transcribe = createTranscriber({
    parakeetCli: "C:\\nemo-speech.exe",
    whisperTranscribe: () => {
      throw new Error("Whisper não deveria executar");
    },
    parakeetTranscribe: async (options) => {
      calls.push(options);
      return { text: "Olá", profile: "parakeet" };
    },
  });
  const result = await transcribe({ profile: "parakeet", wavBuffer: Buffer.from("wav") });
  assert.equal(result.text, "Olá");
  assert.equal(calls[0].parakeetCli, "C:\\nemo-speech.exe");
});

test("mantém os perfis existentes no Whisper", async () => {
  const transcribe = createTranscriber({
    whisperTranscribe: async ({ profile }) => ({ text: profile }),
    parakeetTranscribe: () => {
      throw new Error("Parakeet não deveria executar");
    },
  });
  assert.equal((await transcribe({ profile: "fast" })).text, "fast");
  assert.equal((await transcribe({ profile: "accurate" })).text, "accurate");
});

const DRIFTED = "And my reunion with Flávio, he followed that he was for a Martin.";
const installed = (...files) => async (filePath) =>
  files.some((file) => filePath.endsWith(file));

test("retranscreve no Whisper quando o Parakeet sai em inglês", async () => {
  const events = [];
  const whisperCalls = [];
  const transcribe = createTranscriber({
    parakeetTranscribe: async () => ({ text: DRIFTED, profile: "parakeet" }),
    whisperTranscribe: async (options) => {
      whisperCalls.push(options);
      return { text: "E minha reunião com o Flávio.", profile: options.profile };
    },
    exists: installed("ggml-medium-q5_0.bin", "ggml-small-q5_1.bin"),
    onLanguageFallback: (event) => events.push(event),
  });
  const result = await transcribe({
    profile: "parakeet",
    projectRoot: "C:\\app",
    modelsDir: "C:\\models",
    wavBuffer: Buffer.from("wav"),
  });
  assert.equal(result.text, "E minha reunião com o Flávio.");
  assert.equal(result.fallbackFrom, "parakeet");
  assert.equal(whisperCalls[0].profile, "standard");
  assert.equal(events[0].fallbackProfile, "standard");
  assert.ok(events[0].englishHits >= 3);
});

test("usa o Small quando o Medium não está instalado", async () => {
  const whisperCalls = [];
  const transcribe = createTranscriber({
    parakeetTranscribe: async () => ({ text: DRIFTED }),
    whisperTranscribe: async (options) => {
      whisperCalls.push(options.profile);
      return { text: "ok" };
    },
    exists: installed("ggml-small-q5_1.bin"),
  });
  await transcribe({ profile: "parakeet", modelsDir: "C:\\models" });
  assert.deepEqual(whisperCalls, ["fast"]);
});

test("mantém o texto do Parakeet quando não há Whisper instalado", async () => {
  const events = [];
  const transcribe = createTranscriber({
    parakeetTranscribe: async () => ({ text: DRIFTED }),
    whisperTranscribe: () => {
      throw new Error("Whisper não deveria executar");
    },
    exists: installed(),
    onLanguageFallback: (event) => events.push(event),
  });
  const result = await transcribe({ profile: "parakeet", modelsDir: "C:\\models" });
  assert.equal(result.text, DRIFTED);
  assert.equal(events[0].fallbackProfile, null);
});

test("mantém o texto do Parakeet e avisa quando o Whisper falha", async () => {
  const failures = [];
  const transcribe = createTranscriber({
    parakeetTranscribe: async () => ({ text: DRIFTED }),
    whisperTranscribe: async () => {
      const error = new Error("whisper quebrou");
      error.code = "WHISPER_CLI_MISSING";
      throw error;
    },
    exists: installed("ggml-medium-q5_0.bin"),
    onLanguageFallbackFailed: (error, profile) =>
      failures.push({ code: error.code, profile }),
  });
  const result = await transcribe({ profile: "parakeet", modelsDir: "C:\\models" });
  assert.equal(result.text, DRIFTED);
  assert.deepEqual(failures, [{ code: "WHISPER_CLI_MISSING", profile: "standard" }]);
});

test("cancelar durante a retranscrição não cola o texto do Parakeet", async () => {
  const controller = new AbortController();
  const transcribe = createTranscriber({
    parakeetTranscribe: async () => ({ text: DRIFTED }),
    whisperTranscribe: async () => {
      controller.abort();
      const error = new Error("Ditado cancelado.");
      error.name = "AbortError";
      throw error;
    },
    exists: installed("ggml-medium-q5_0.bin"),
  });
  await assert.rejects(
    transcribe({ profile: "parakeet", modelsDir: "C:\\models", signal: controller.signal }),
    { name: "AbortError" },
  );
});

test("não chama o Whisper quando o Parakeet acerta o português", async () => {
  const transcribe = createTranscriber({
    parakeetTranscribe: async () => ({ text: "Faz o deploy e roda o build na main." }),
    whisperTranscribe: () => {
      throw new Error("Whisper não deveria executar");
    },
    exists: installed("ggml-medium-q5_0.bin"),
  });
  const result = await transcribe({ profile: "parakeet", modelsDir: "C:\\models" });
  assert.equal(result.text, "Faz o deploy e roda o build na main.");
});

test("chamada em inglês fica como o Parakeet ouviu; alfabeto estranho ainda refaz", async () => {
  let heard = DRIFTED;
  const transcribe = createTranscriber({
    parakeetTranscribe: async () => ({ text: heard, profile: "parakeet" }),
    whisperTranscribe: async () => ({ text: "refeito" }),
    exists: async () => true,
  });
  const options = { profile: "parakeet", projectRoot: "C:\\app", languageGuard: "foreign-script" };
  assert.equal((await transcribe(options)).text, DRIFTED);
  heard = "Привет, как дела сегодня";
  assert.equal((await transcribe(options)).text, "refeito");
});

test("quem só tem o Parakeet v3 continua pronto para ditar", async () => {
  const modelsDir = await mkdtemp(path.join(os.tmpdir(), "local-flow-asr-test-"));
  const parakeetCli = path.join(modelsDir, "nemo-speech.exe");
  const { parakeet } = MODEL_CATALOG;
  const inspect = async () =>
    (await inspectAsrRuntime(modelsDir, { modelsDir, parakeetCli })).profiles.parakeet;
  try {
    await fakeModel(modelsDir, parakeet.replaces);
    assert.equal((await inspect()).available, false, "sem o motor, o modelo não serve");
    await writeFile(parakeetCli, "");
    assert.deepEqual(await inspect(), {
      available: true, name: parakeet.replaces.name, file: parakeet.replaces.file,
    });
    await fakeModel(modelsDir, parakeet);
    assert.deepEqual(await inspect(), { available: true, name: parakeet.name, file: parakeet.file });
  } finally {
    await rm(modelsDir, { recursive: true, force: true });
  }
});
