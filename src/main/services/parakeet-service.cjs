const { spawn } = require("node:child_process");
const { access, mkdir, mkdtemp, writeFile } = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { StringDecoder } = require("node:string_decoder");
const {
  engineExitError,
  parseEngineJson,
  removeJobDir,
  stripNonSpeech,
  validateWav,
} = require("../whisper-service.cjs");
const { createAbortError, throwIfAborted } = require("./cancellation.cjs");
const { MODEL_CATALOG, findInstalledModel } = require("./model-installer.cjs");
const { engineEnv } = require("./parakeet-engine.cjs");

const PARAKEET_PROFILE = "parakeet";

function getParakeetPaths(projectRoot, { parakeetCli, modelsDir } = {}) {
  if (!projectRoot && (!parakeetCli || !modelsDir)) {
    throw new Error("projectRoot ou os caminhos do runtime são obrigatórios.");
  }
  return {
    parakeetCli:
      parakeetCli ||
      path.join(projectRoot, "native", "parakeet", "bin", "nemo-speech.exe"),
    modelsDir: modelsDir || path.join(projectRoot, "models"),
  };
}

function runParakeetCli(executable, args, { cwd, timeoutMs = 120000, signal } = {}) {
  throwIfAborted(signal);
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { cwd, windowsHide: true, env: engineEnv() });
    let stdout = "";
    const stdoutDecoder = new StringDecoder("utf8");
    let settled = false;
    let aborted = false;
    let timedOut = false;

    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      if (error) reject(error);
      else resolve(result);
    };

    const onAbort = () => {
      if (settled) return;
      aborted = true;
      child.kill();
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    const timer = setTimeout(() => {
      if (settled || aborted) return;
      timedOut = true;
      child.kill();
    }, timeoutMs);

    child.stdout.on("data", (chunk) => {
      stdout += stdoutDecoder.write(chunk);
    });
    // Drained so the pipe never fills; the content is not kept.
    child.stderr.resume();
    child.once("error", (error) => {
      finish(aborted || signal?.aborted ? createAbortError() : error);
    });
    child.once("close", (code) => {
      if (settled) return;
      stdout += stdoutDecoder.end();
      if (aborted || signal?.aborted) {
        finish(createAbortError());
        return;
      }
      if (timedOut) {
        finish(new Error(
          `A transcrição excedeu o limite de ${Math.round(timeoutMs / 1000)} segundos.`,
        ));
        return;
      }
      if (code !== 0) {
        finish(engineExitError("Parakeet", code));
        return;
      }
      finish(null, stdout);
    });
    if (signal?.aborted) onAbort();
  });
}

const SENTENCE_END = /[.!?…]["')\]]*$/;
const MAX_PAUSE_MS = 900;
const MAX_SEGMENT_MS = 20_000;

// Parakeet reports words with start/end in seconds. Meetings interleave the two
// channels by time using Whisper-like segments, so group the words into
// segments in milliseconds: end one at a sentence end, a long pause, or when it
// would grow past MAX_SEGMENT_MS.
function wordsToSegments(words) {
  if (!Array.isArray(words)) return [];
  const segments = [];
  let current = null;
  for (const item of words) {
    const text = String(item?.word ?? "").trim();
    const from = Math.round(Number(item?.start) * 1000);
    const to = Math.round(Number(item?.end) * 1000);
    if (!text || !Number.isFinite(from) || !Number.isFinite(to)) continue;
    if (current && (from - current.to > MAX_PAUSE_MS || to - current.from > MAX_SEGMENT_MS)) {
      segments.push(current);
      current = null;
    }
    if (!current) current = { from, to, text };
    else {
      current.to = to;
      current.text += ` ${text}`;
    }
    if (SENTENCE_END.test(text)) {
      segments.push(current);
      current = null;
    }
  }
  if (current) segments.push(current);
  return segments;
}

async function transcribeParakeetWav({
  projectRoot,
  parakeetCli: parakeetCliOverride,
  modelsDir: modelsDirOverride,
  wavBuffer,
  profile = PARAKEET_PROFILE,
  timeoutMs = 120000,
  allowEmpty = false,
  withTimestamps = false,
  processRunner = runParakeetCli,
  server,
  onServerFallback = () => {},
  signal,
}) {
  throwIfAborted(signal);
  if (profile !== PARAKEET_PROFILE) {
    throw new Error(`Perfil de modelo inválido: ${profile}`);
  }
  const wavInfo = validateWav(wavBuffer);
  const { parakeetCli, modelsDir } = getParakeetPaths(projectRoot, {
    parakeetCli: parakeetCliOverride,
    modelsDir: modelsDirOverride,
  });

  try {
    await access(parakeetCli);
  } catch {
    throwIfAborted(signal);
    const error = new Error(
      "O motor de transcrição Parakeet não foi encontrado. Reinstale o Local Flow.",
    );
    error.code = "PARAKEET_CLI_MISSING";
    throw error;
  }
  throwIfAborted(signal);
  const model = await findInstalledModel(modelsDir, MODEL_CATALOG.parakeet);
  throwIfAborted(signal);
  if (!model) {
    const error = new Error(
      "O modelo Parakeet ainda não foi baixado. Baixe-o em Modelos antes de ditar.",
    );
    error.code = "MODEL_NOT_INSTALLED";
    throw error;
  }
  const modelPath = model.path;

  const finish = (rawText, startedAt, words) => {
    const text = stripNonSpeech(rawText);
    if (!text && !allowEmpty) {
      throw new Error("O Parakeet não reconheceu fala no áudio.");
    }
    return {
      text,
      segments: withTimestamps ? wordsToSegments(words) : [],
      profile,
      durationSeconds: wavInfo.durationSeconds,
      elapsedMs: Date.now() - startedAt,
    };
  };

  if (server?.available) {
    const startedAt = Date.now();
    let rawText;
    let words;
    try {
      const response = await server.transcribe({
        wavBuffer,
        modelPath,
        timeoutMs,
        signal,
        withWords: withTimestamps,
      });
      if (withTimestamps) ({ text: rawText, words } = response);
      else rawText = response;
    } catch (error) {
      if (error?.name === "AbortError" || signal?.aborted) throw error;
      // The warm server is only a speed-up; the CLI below still transcribes.
      onServerFallback(error);
    }
    throwIfAborted(signal);
    if (rawText !== undefined) return finish(rawText, startedAt, words);
  }

  const tempRoot = path.join(os.tmpdir(), "local-flow");
  await mkdir(tempRoot, { recursive: true });
  throwIfAborted(signal);
  const jobDir = await mkdtemp(path.join(tempRoot, "job-"));
  const audioPath = path.join(jobDir, "audio.wav");
  const startedAt = Date.now();

  try {
    throwIfAborted(signal);
    await writeFile(audioPath, wavBuffer);
    throwIfAborted(signal);
    // The official NeMo-Speech.cpp CLI writes plain results to stdout and
    // diagnostics to stderr. Parakeet TDT is offline-only, so do not use --stream.
    // --json adds per-word timestamps (meetings); plain text otherwise.
    const stdout = await processRunner(
      parakeetCli,
      [
        "--quiet",
        "transcribe",
        audioPath,
        "--model",
        modelPath,
        // The CLI is the fallback when the warm server (GPU) fails, so it
        // always runs on the CPU and a GPU problem never stops a dictation.
        "--device",
        "cpu",
        // Warming up only pays off in a process that stays open.
        "--no-warmup",
        ...(withTimestamps ? ["--json"] : ["--format", "text"]),
      ],
      { cwd: jobDir, timeoutMs, signal },
    );
    throwIfAborted(signal);
    if (!withTimestamps) return finish(stdout, startedAt);
    const parsed = parseEngineJson("Parakeet", stdout);
    return finish(String(parsed?.text || ""), startedAt, parsed?.words);
  } finally {
    await removeJobDir(jobDir);
  }
}

module.exports = {
  PARAKEET_PROFILE,
  getParakeetPaths,
  runParakeetCli,
  transcribeParakeetWav,
  wordsToSegments,
};
