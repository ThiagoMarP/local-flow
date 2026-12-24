const { spawn } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const net = require("node:net");
const { createAbortError, throwIfAborted } = require("./cancellation.cjs");
const { engineEnv, engineSeesGpu } = require("./parakeet-engine.cjs");

const DEFAULT_IDLE_MS = 10 * 60 * 1000;
const DEFAULT_STARTUP_TIMEOUT_MS = 30000;
const DEFAULT_START_RETRY_MS = 60 * 1000;
const READY_POLL_MS = 100;
const READY_TIMEOUT_MS = 2000;

function findFreePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.unref();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Rejects as soon as the dictation is cancelled; `promise` keeps running.
function untilAborted(promise, signal) {
  if (!signal) return promise;
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(createAbortError());
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(resolve, reject).finally(() => {
      signal.removeEventListener("abort", onAbort);
    });
  });
}

// Keeps one `nemo-speech serve` process with the Parakeet model loaded, so a
// dictation skips the ~600 ms model load the CLI pays on every run. The server
// starts on first use and stops after `idleMs` without requests to give the
// ~800 MB back to the system.
class ParakeetServer {
  constructor({
    executable,
    idleMs = DEFAULT_IDLE_MS,
    startupTimeoutMs = DEFAULT_STARTUP_TIMEOUT_MS,
    startRetryMs = DEFAULT_START_RETRY_MS,
    spawnProcess = spawn,
    fetchImpl = globalThis.fetch,
    pickPort = findFreePort,
    seesGpu = engineSeesGpu,
    onEvent = () => {},
  }) {
    this.executable = executable;
    this.idleMs = idleMs;
    this.startupTimeoutMs = startupTimeoutMs;
    this.startRetryMs = startRetryMs;
    this.spawnProcess = spawnProcess;
    this.fetchImpl = fetchImpl;
    this.pickPort = pickPort;
    this.seesGpu = seesGpu;
    this.onEvent = onEvent;
    this.current = null;
    this.starting = null;
    this.inFlight = 0;
    this.idleTimer = null;
    this.retryStartAt = 0;
    this.disposed = false;
  }

  // A failed start (busy port, GPU driver waking up) pauses the server for a
  // while instead of leaving every later dictation on the slow CPU fallback.
  get available() {
    return !this.disposed && Date.now() >= this.retryStartAt;
  }

  // `withWords` asks for per-word timestamps (verbose_json), which meetings
  // need to interleave speakers; it then resolves to { text, words }.
  async transcribe({ wavBuffer, modelPath, timeoutMs = 120000, signal, withWords = false }) {
    throwIfAborted(signal);
    // Cancelling must not wait for a slow start: the next dictation would be
    // refused while this one is still settling.
    const server = await untilAborted(this.ensureStarted(modelPath), signal);
    throwIfAborted(signal);
    this.inFlight += 1;
    this.clearIdleTimer();
    // It throws on a fraction, and a meeting's limit comes from its length.
    const limit = AbortSignal.timeout(Math.ceil(timeoutMs));
    const requestSignal = signal ? AbortSignal.any([signal, limit]) : limit;
    try {
      const form = new FormData();
      form.append("file", new Blob([wavBuffer], { type: "audio/wav" }), "audio.wav");
      form.append("response_format", withWords ? "verbose_json" : "json");
      const response = await this.fetchImpl(
        `${server.baseUrl}/v1/audio/transcriptions`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${server.apiKey}` },
          body: form,
          signal: requestSignal,
        },
      );
      if (!response.ok) {
        const error = new Error(`O servidor Parakeet respondeu HTTP ${response.status}.`);
        error.status = response.status;
        throw error;
      }
      const payload = await response.json();
      const text = typeof payload?.text === "string" ? payload.text : "";
      if (!withWords) return text;
      return { text, words: Array.isArray(payload?.words) ? payload.words : [] };
    } catch (error) {
      if (signal?.aborted) throw createAbortError();
      if (requestSignal.aborted) {
        // Hung with the process alive: without a restart, every following
        // dictation would wait for the whole timeout again.
        this.stopFailed(server);
        throw new Error(
          `A transcrição excedeu o limite de ${Math.round(timeoutMs / 1000)} segundos.`,
        );
      }
      // A 4xx is about this audio. Anything else is the server's fault, but do
      // not take down another request (a meeting) that may still be working.
      const rejectedRequest = error?.status >= 400 && error.status < 500;
      if (!rejectedRequest && this.inFlight === 1) this.stopFailed(server);
      // A JSON syntax error quotes the response, which is the dictated text,
      // and this message goes to the log.
      if (error instanceof SyntaxError) {
        throw new Error("O servidor Parakeet devolveu uma resposta inválida.");
      }
      throw error;
    } finally {
      this.inFlight -= 1;
      this.scheduleIdleStop();
    }
  }

  // Starting on the GPU takes ~3 s (shader compilation). Called when a
  // recording begins, so the start overlaps the speech instead of delaying the
  // transcription. Never throws: a failed start already marks the server
  // unavailable and dictation falls back to the CLI.
  async prewarm(modelPath) {
    if (!this.available) return;
    try {
      await this.ensureStarted(modelPath);
      this.scheduleIdleStop();
    } catch {
      // Reported through onEvent by start(); nothing else to do here.
    }
  }

  async ensureStarted(modelPath) {
    if (this.disposed) throw new Error("O servidor Parakeet foi encerrado.");
    if (this.current?.modelPath === modelPath && !this.current.exited) {
      return this.current;
    }
    if (this.starting?.modelPath === modelPath) return this.starting.promise;
    if (this.current) this.stop("model_changed");
    const promise = this.start(modelPath).finally(() => {
      if (this.starting?.promise === promise) this.starting = null;
    });
    this.starting = { modelPath, promise };
    return promise;
  }

  async start(modelPath, device = "auto") {
    const startedAt = Date.now();
    const port = await this.pickPort();
    const apiKey = randomBytes(24).toString("hex");
    const child = this.spawnProcess(
      this.executable,
      [
        "--quiet",
        "serve",
        "--asr-model",
        modelPath,
        // "auto" is the GPU: Vulkan on the Radeon 890M is 5-6x faster than
        // the CPU.
        "--device",
        device,
        "--host",
        "127.0.0.1",
        "--port",
        String(port),
        "--no-ui",
      ],
      {
        windowsHide: true,
        stdio: "ignore",
        // The docs recommend the environment over argv so the key does not
        // show up in process listings.
        env: engineEnv({
          NEMO_SPEECH_HTTP_API_KEY: apiKey,
          // AMD drivers before 2025 lack the Vulkan bfloat16 extension, and
          // ggml then fails to create the device at all. Not asking for
          // bfloat16 keeps the rest of Vulkan (fp16 included) working.
          GGML_VK_DISABLE_BFLOAT16: "1",
        }),
      },
    );
    const server = {
      child,
      modelPath,
      apiKey,
      baseUrl: `http://127.0.0.1:${port}`,
      exited: false,
    };
    child.once("exit", (code) => {
      server.exited = true;
      if (this.current === server) {
        this.current = null;
        this.clearIdleTimer();
        this.onEvent("parakeet_server_exited", { code });
      }
    });
    child.once("error", () => {
      server.exited = true;
    });

    const deadline = startedAt + this.startupTimeoutMs;
    while (Date.now() < deadline && !server.exited && !this.disposed) {
      let ready = false;
      try {
        // A listener that accepts and never answers must not outlast the deadline.
        ready = (await this.fetchImpl(`${server.baseUrl}/ready`, {
          signal: AbortSignal.timeout(
            Math.max(1, Math.min(READY_TIMEOUT_MS, deadline - Date.now())),
          ),
        })).ok;
      } catch {
        // The listener is not up yet.
      }
      if (ready && !this.disposed) {
        this.current = server;
        this.onEvent("parakeet_server_ready", { startupMs: Date.now() - startedAt, device });
        this.scheduleIdleStop();
        return server;
      }
      if (!ready) await delay(READY_POLL_MS);
    }
    if (this.disposed) {
      child.kill();
      throw new Error("O servidor Parakeet foi encerrado.");
    }
    child.kill();
    // Without a graphics card "auto" exits at once instead of using the CPU,
    // where a warm server still saves the model load of every dictation.
    if (device === "auto" && server.exited && !(await this.seesGpu(this.executable))) {
      return this.start(modelPath, "cpu");
    }
    this.retryStartAt = Date.now() + this.startRetryMs;
    this.onEvent("parakeet_server_start_failed", {
      exited: server.exited,
      elapsedMs: Date.now() - startedAt,
    });
    throw new Error("O servidor Parakeet não ficou pronto.");
  }

  scheduleIdleStop() {
    this.clearIdleTimer();
    if (!this.current || this.inFlight > 0) return;
    this.idleTimer = setTimeout(() => this.stop("idle"), this.idleMs);
    this.idleTimer.unref?.();
  }

  clearIdleTimer() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
  }

  stop(reason = "requested") {
    this.clearIdleTimer();
    const server = this.current;
    this.current = null;
    if (!server || server.exited) return;
    server.child.kill();
    this.onEvent("parakeet_server_stopped", { reason });
  }

  // The failed request may belong to a server that was already replaced.
  stopFailed(server) {
    if (this.current === server) this.stop("request_failed");
  }

  dispose() {
    this.disposed = true;
    this.stop("dispose");
  }
}

module.exports = { ParakeetServer, findFreePort };
