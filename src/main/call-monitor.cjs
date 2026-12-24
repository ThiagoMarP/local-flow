const { spawn } = require("node:child_process");
const { createInterface } = require("node:readline");

const RESTART_DELAY_MS = 5000;
const MAX_FAILED_STARTS = 4;

// Keeps call-monitor.ps1 running and passes on what it sees. Its lines carry
// window titles, so they are never logged.
class CallMonitor {
  constructor({ scriptPath, onApps, logger, spawnProcess = spawn, restartDelayMs = RESTART_DELAY_MS }) {
    this.scriptPath = scriptPath;
    this.onApps = onApps;
    this.logger = logger;
    this.spawnProcess = spawnProcess;
    this.restartDelayMs = restartDelayMs;
    this.process = null;
    this.restartTimer = null;
    this.failedStarts = 0;
  }

  start() {
    if (this.process || this.restartTimer) return;
    const child = this.spawnProcess(
      "powershell.exe",
      ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", this.scriptPath],
      { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] },
    );
    this.process = child;
    // Nothing reads stderr, but a full pipe would block the monitor.
    child.stderr?.resume();
    child.stdin?.on("error", () => {});
    createInterface({ input: child.stdout }).on("line", (line) => {
      if (this.process === child) this.handleLine(line);
    });
    const gone = (code) => {
      if (this.process !== child) return;
      this.process = null;
      this.failedStarts += 1;
      this.logger?.warn("call_monitor_exited", { code: typeof code === "number" ? code : null });
      // What was open is unknown from here on.
      this.onApps([]);
      if (this.failedStarts >= MAX_FAILED_STARTS) return;
      this.restartTimer = setTimeout(() => {
        this.restartTimer = null;
        this.start();
      }, this.restartDelayMs);
      this.restartTimer.unref?.();
    };
    child.once("exit", gone);
    child.once("error", gone);
  }

  handleLine(line) {
    let payload;
    try {
      payload = JSON.parse(line);
    } catch {
      return;
    }
    if (payload.event !== "apps") return;
    this.failedStarts = 0;
    this.onApps(payload.apps);
  }

  stop() {
    clearTimeout(this.restartTimer);
    this.restartTimer = null;
    this.failedStarts = 0;
    const child = this.process;
    this.process = null;
    child?.kill();
  }
}

module.exports = { CallMonitor };
