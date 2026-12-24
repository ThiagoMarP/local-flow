const { spawn } = require("node:child_process");
const { existsSync } = require("node:fs");
const path = require("node:path");

const POLL_MS = 250;
const START_TIMEOUT_MS = 30000;
const PROBE_TIMEOUT_MS = 2000;
// Two summaries in a row share one server.
const LINGER_MS = 60000;

function findOllama(env = process.env, exists = existsSync) {
  const folders = [
    env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, "Programs", "Ollama"),
    ...String(env.PATH || env.Path || "").split(path.delimiter),
  ];
  return folders.filter(Boolean)
    .map((folder) => path.join(folder, "ollama.exe"))
    .find((file) => exists(file)) || null;
}

// The runners holding the model are children of "ollama serve": killing only
// the parent would leave gigabytes in memory.
function killTree(child) {
  if (!child?.pid) return;
  spawn("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], {
    windowsHide: true,
    stdio: "ignore",
    detached: true,
  }).on("error", () => child.kill()).unref();
}

// Meetings end when nobody is thinking about Ollama, so a closed Ollama used to
// mean a meeting without a summary. This opens the server for the length of the
// work and closes it afterwards. One that was already open is left alone.
class OllamaRunner {
  constructor({
    endpoint,
    executable = findOllama(),
    spawnProcess = spawn,
    fetchImpl = fetch,
    stopProcess = killTree,
    startTimeoutMs = START_TIMEOUT_MS,
    lingerMs = LINGER_MS,
    logger,
  }) {
    this.endpoint = endpoint;
    this.executable = executable;
    this.spawnProcess = spawnProcess;
    this.fetch = fetchImpl;
    this.stopProcess = stopProcess;
    this.startTimeoutMs = startTimeoutMs;
    this.lingerMs = lingerMs;
    this.logger = logger;
    this.child = null;
    this.starting = null;
    this.users = 0;
    this.lingerTimer = null;
  }

  async answers() {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
    try {
      return (await this.fetch(`${this.endpoint}/api/version`, { signal: controller.signal })).ok;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  async start() {
    if (await this.answers()) return;
    if (!this.executable) {
      this.logger?.warn("ollama_not_found");
      return;
    }
    const startedAt = Date.now();
    const child = this.spawnProcess(this.executable, ["serve"], {
      windowsHide: true,
      stdio: "ignore",
      env: { ...process.env, OLLAMA_HOST: new URL(this.endpoint).host },
    });
    this.child = child;
    const gone = () => {
      if (this.child === child) this.child = null;
    };
    child.once("exit", gone);
    child.once("error", gone);
    while (this.child === child && Date.now() - startedAt < this.startTimeoutMs) {
      if (await this.answers()) {
        this.logger?.info("ollama_started", { elapsedMs: Date.now() - startedAt });
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
    this.logger?.warn("ollama_start_failed", { exited: this.child !== child });
    this.stop();
  }

  // Runs `work` with Ollama open. When it cannot be opened the work still runs,
  // and reports the server it did not reach in its own words.
  async use(work) {
    clearTimeout(this.lingerTimer);
    this.users += 1;
    try {
      this.starting ||= this.start().finally(() => { this.starting = null; });
      await this.starting.catch(() => {});
      return await work();
    } finally {
      this.users -= 1;
      if (!this.users && this.child) {
        this.lingerTimer = setTimeout(() => this.stop(), this.lingerMs);
        this.lingerTimer.unref?.();
      }
    }
  }

  stop() {
    clearTimeout(this.lingerTimer);
    const child = this.child;
    this.child = null;
    if (child) this.stopProcess(child);
  }
}

module.exports = { OllamaRunner, findOllama };
