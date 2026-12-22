const { spawn } = require("node:child_process");
const { createInterface } = require("node:readline");

// PowerShell compiles the helper before it answers anything. Under load that
// can outlast a request timeout, and killing it then would only start over.
const STARTUP_GRACE_MS = 20_000;

class WindowsBridge {
  constructor({
    scriptPath,
    timeoutMs = 5000,
    // A capture normally takes ~25 ms and the user is already speaking.
    captureTimeoutMs = 1500,
    startupGraceMs = STARTUP_GRACE_MS,
    spawnProcess = spawn,
  } = {}) {
    if (!scriptPath) {
      throw new Error("scriptPath é obrigatório.");
    }
    this.scriptPath = scriptPath;
    this.timeoutMs = timeoutMs;
    this.captureTimeoutMs = captureTimeoutMs;
    this.startupGraceMs = startupGraceMs;
    this.spawnProcess = spawnProcess;
    this.nextId = 1;
    this.pending = new Map();
    this.process = null;
    this.stderr = "";
    this.startedAt = 0;
    this.answered = false;
  }

  start() {
    if (this.process) return;
    const child = this.spawnProcess(
      "powershell.exe",
      [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        this.scriptPath,
      ],
      {
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
    this.process = child;
    this.stderr = "";
    this.startedAt = Date.now();
    this.answered = false;
    child.stderr.on("data", (chunk) => {
      this.stderr += chunk.toString();
      if (this.stderr.length > 8000) {
        this.stderr = this.stderr.slice(-8000);
      }
    });
    // Writing to a helper that just died; its exit rejects the request.
    child.stdin.on("error", () => {});
    createInterface({ input: child.stdout }).on("line", (line) => {
      if (this.process === child) this.handleLine(line);
    });
    child.once("exit", (code) => {
      this.handleGone(child, new Error(
        `O auxiliar do Windows foi encerrado com código ${code}. ${this.stderr}`.trim(),
      ));
    });
    child.once("error", (error) => this.handleGone(child, error));
  }

  // A replaced helper reports its exit late; it must not take the new one down.
  handleGone(child, error) {
    if (this.process !== child) return;
    this.process = null;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }

  // The helper runs one command at a time, so one that hangs (a frozen window
  // can block the focus calls) would fail every request after it. Replace it
  // right away: the next gesture then finds the new one already warm.
  replaceStuck(child, error) {
    if (this.process !== child) return;
    this.handleGone(child, error);
    child.kill();
    this.start();
  }

  handleLine(line) {
    let response;
    try {
      response = JSON.parse(line);
    } catch {
      return;
    }
    this.answered = true;
    const pending = this.pending.get(response.id);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pending.delete(response.id);
    if (!response.ok) {
      pending.reject(new Error(response.error || "Falha no auxiliar Windows."));
      return;
    }
    pending.resolve(response.result);
  }

  request(command, payload = {}, timeoutMs = this.timeoutMs) {
    this.start();
    const child = this.process;
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        const error = new Error(
          `O auxiliar Windows não respondeu ao comando ${command}.`,
        );
        reject(error);
        // A paste left in the queue would land later, on whatever the user is
        // doing by then, so it always goes away with its helper.
        const starting = !this.answered &&
          Date.now() - this.startedAt < this.startupGraceMs;
        if (command === "paste" || !starting) this.replaceStuck(child, error);
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      child.stdin.write(
        `${JSON.stringify({ id, command, ...payload })}\n`,
        "utf8",
      );
    });
  }

  captureForeground() {
    return this.request("capture", {}, this.captureTimeoutMs);
  }

  findByTitle(title) {
    return this.request("findByTitle", { title });
  }

  focusWindow(hwnd) {
    return this.request("focus", { hwnd: String(hwnd) });
  }

  pasteTo(hwnd, focusHwnd) {
    return this.request("paste", {
      hwnd: String(hwnd),
      focusHwnd: String(focusHwnd || "0"),
    });
  }

  sendToggleShortcut() {
    return this.request("sendToggleShortcut");
  }

  dispose() {
    const child = this.process;
    if (!child) return;
    this.handleGone(child, new Error("O auxiliar do Windows foi encerrado."));
    child.stdin.end();
    child.kill();
  }
}

module.exports = { WindowsBridge };
