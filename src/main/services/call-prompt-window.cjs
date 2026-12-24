const { BrowserWindow, screen } = require("electron");
const path = require("node:path");
const { calculateCapsuleBounds } = require("../window-layout.cjs");

// Room for the longest name ("Google Meet") and the shadow; the card hangs from
// the top of the window, 13 px down, like the capsule.
const WIDTH = 540;
const HEIGHT = 84;
// The capsule of a meeting being recorded is at the top: ask below it.
const BELOW_CAPSULE = 40;

// The question about a call, at the top of the screen where the cursor is. It
// never takes the focus from the call, and only the card itself takes clicks.
class CallPromptWindow {
  constructor({ projectRoot, ipcMain, onAnswer, logger }) {
    this.projectRoot = projectRoot;
    this.logger = logger;
    this.window = null;
    this.question = null;
    const fromPrompt = (event) => event.sender === this.window?.webContents;
    ipcMain.on("call-prompt:hover", (event, hovering) => {
      if (!fromPrompt(event) || !this.question) return;
      this.window.setIgnoreMouseEvents(hovering !== true, { forward: true });
    });
    ipcMain.on("call-prompt:answer", (event, accepted) => {
      if (fromPrompt(event)) onAnswer(accepted === true);
    });
  }

  // Created at the first question: most days need none.
  create() {
    const window = new BrowserWindow({
      width: WIDTH,
      height: HEIGHT,
      frame: false,
      transparent: true,
      backgroundColor: "#00000000",
      alwaysOnTop: true,
      skipTaskbar: true,
      focusable: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      show: false,
      hasShadow: false,
      webPreferences: {
        preload: path.join(this.projectRoot, "src", "preload", "call-prompt.cjs"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    window.setAlwaysOnTop(true, "screen-saver");
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.webContents.on("will-navigate", (event) => event.preventDefault());
    window.webContents.on("render-process-gone", (_event, details) => {
      this.logger?.warn("renderer_gone", { kind: "call-prompt", reason: details.reason });
      if (!window.isDestroyed()) window.destroy();
    });
    window.on("closed", () => {
      if (this.window === window) this.window = null;
    });
    window.webContents.once("did-finish-load", () => this.present());
    window.loadFile(path.join(this.projectRoot, "src", "renderer", "call-prompt.html"));
    this.window = window;
  }

  show(question) {
    this.question = question;
    if (!this.window || this.window.isDestroyed()) this.create();
    else if (!this.window.webContents.isLoading()) this.present();
  }

  present() {
    if (!this.question || !this.window || this.window.isDestroyed()) return;
    const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    this.window.setBounds(calculateCapsuleBounds(workArea, {
      width: WIDTH,
      height: HEIGHT,
      margin: this.question.kind === "end" ? BELOW_CAPSULE : 0,
      anchor: "top",
    }));
    this.window.setIgnoreMouseEvents(true, { forward: true });
    this.window.webContents.send("call-prompt:question", this.question);
    this.window.showInactive();
  }

  hide() {
    this.question = null;
    if (!this.window || this.window.isDestroyed()) return;
    this.window.setIgnoreMouseEvents(true);
    this.window.hide();
  }

  dispose() {
    this.question = null;
    if (this.window && !this.window.isDestroyed()) this.window.destroy();
  }
}

module.exports = { CallPromptWindow };
