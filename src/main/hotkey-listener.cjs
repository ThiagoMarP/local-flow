const { spawn } = require("node:child_process");
const { createInterface } = require("node:readline");
const { HotkeyController } = require("./hotkey-controller.cjs");

const HOTKEY_DISPLAY = "Ctrl + Win";
// A hook that dies before getting ready is tried again after 1, 2, 4, 8 and
// 16 s. After that only unlocking or waking the computer tries again.
const RESTART_DELAY_MS = 1000;
const MAX_FAILED_STARTS = 6;

// Spawns the native Ctrl+Win keyboard hook and feeds its key transitions into a
// HotkeyController. Mirrors the persistent-PowerShell pattern of WindowsBridge.
class HotkeyListener {
  constructor({
    scriptPath,
    controller,
    onStatus = () => {},
    onEscape = () => {},
    logger,
    spawnProcess = spawn,
  } = {}) {
    if (!scriptPath) throw new Error("scriptPath é obrigatório.");
    if (!controller) throw new Error("controller é obrigatório.");
    this.scriptPath = scriptPath;
    this.controller = controller;
    this.onStatus = onStatus;
    this.onEscape = onEscape;
    this.logger = logger;
    this.spawnProcess = spawnProcess;
    this.process = null;
    this.ready = false;
    this.stopping = false;
    this.restartTimer = null;
    this.failedStarts = 0;
  }

  start() {
    if (this.process) return;
    this.stopping = false;
    clearTimeout(this.restartTimer);
    this.restartTimer = null;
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
      { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] },
    );
    this.process = child;
    // Nothing reads stderr, but a full pipe would block the hook.
    child.stderr?.resume();
    // Writing to a hook that just died; its exit is handled below.
    child.stdin?.on("error", () => {});
    createInterface({ input: child.stdout }).on("line", (line) => {
      if (this.process === child) this.handleLine(line);
    });
    child.once("exit", (code) => {
      if (this.process === child) {
        this.logger?.warn?.("hotkey_listener_exited", { code });
        this.handleGone(code);
      }
    });
    child.once("error", (error) => {
      if (this.process !== child) return;
      this.logger?.error?.("hotkey_listener_error", error);
      this.handleGone();
    });
  }

  handleGone(code) {
    this.failedStarts = this.ready ? 0 : this.failedStarts + 1;
    this.ready = false;
    this.process = null;
    // The release of the held keys will never arrive: end the recording now, or
    // the microphone stays open.
    if (this.controller.holding) this.controller.pressUp();
    this.controller.reset();
    this.onStatus({ active: false, ready: false, code });
    if (this.stopping || this.failedStarts >= MAX_FAILED_STARTS) return;
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      if (!this.stopping) this.start();
    }, RESTART_DELAY_MS * 2 ** Math.max(0, this.failedStarts - 1));
  }

  // The lock screen swallows key releases (Win+L never reports Win going up),
  // so the hook would believe a key is still held and take a lone Ctrl for
  // Ctrl+Win. Called when the screen locks, unlocks or the computer wakes up.
  resetKeys() {
    this.controller.reset();
    if (this.process) {
      this.process.stdin?.write("reset\n");
    } else if (!this.stopping && !this.restartTimer) {
      this.failedStarts = 0;
      this.start();
    }
  }

  handleLine(line) {
    let payload;
    try {
      payload = JSON.parse(line);
    } catch {
      return;
    }
    switch (payload.event) {
      case "ready":
        this.ready = true;
        this.failedStarts = 0;
        this.onStatus({ active: true, ready: true });
        break;
      case "down":
        this.controller.pressDown();
        break;
      case "up":
        this.controller.pressUp();
        break;
      case "cancel":
        this.controller.pressCancel();
        break;
      case "escape":
        // A later release of Ctrl+Win must not stop/transcribe a discarded
        // push-to-talk recording.
        this.controller.reset();
        this.onEscape();
        break;
      case "error":
        this.ready = false;
        this.logger?.warn?.("hotkey_hook_error", { code: payload.code });
        this.onStatus({ active: false, ready: false, code: payload.code });
        break;
      default:
        break;
    }
  }

  dispose() {
    this.stopping = true;
    clearTimeout(this.restartTimer);
    this.restartTimer = null;
    this.controller.reset();
    const child = this.process;
    this.process = null;
    this.ready = false;
    child?.kill();
  }
}

// Wires the three gestures to the existing dictation controller. Hold uses the
// debounce-free start/stop; double tap reuses the toggle (fixed mode).
function createHotkeyTrigger({
  scriptPath,
  shortcutController,
  windowManager,
  getProfile = () => "standard",
  onEscape = () => {},
  onPrepare = () => {},
  onRelease = () => {},
  onStatus = () => {},
  logger,
  spawnProcess,
  holdThresholdMs,
  doubleTapWindowMs,
}) {
  const onError = (error) => {
    shortcutController.fail();
    logger?.error?.("hotkey_gesture_failed", error);
    windowManager?.applyUiState?.({
      state: "error",
      message: "O atalho não pôde iniciar o ditado.",
      profile: getProfile(),
    });
  };
  const guard = (promise) =>
    Promise.resolve(promise).catch(onError);

  const controller = new HotkeyController({
    holdThresholdMs,
    doubleTapWindowMs,
    // The press opens the microphone ahead of the gesture; a lone tap (or a
    // Ctrl+Win+key chord, which ends as a tap) closes it again.
    onPressDown: onPrepare,
    onSingleTap: onRelease,
    onHoldStart: () => guard(shortcutController.start()),
    onHoldStop: () => guard(shortcutController.stop()),
    onLockToggle: () => guard(shortcutController.toggle()),
  });

  const listener = new HotkeyListener({
    scriptPath,
    controller,
    logger,
    spawnProcess,
    onStatus: (status) => {
      windowManager?.setHotkeyStatus?.(status);
      onStatus(status);
    },
    onEscape: () => {
      // The press it interrupts may have opened the microphone.
      onRelease();
      onEscape();
    },
  });

  return { controller, listener };
}

module.exports = { HOTKEY_DISPLAY, HotkeyListener, createHotkeyTrigger };
