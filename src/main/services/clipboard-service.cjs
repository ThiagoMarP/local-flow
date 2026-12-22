// Another program can hold the Windows clipboard for a moment, and then a write
// is dropped without an error.
const WRITE_ATTEMPTS = 5;

const normalizeNewlines = (text) => String(text).replace(/\r\n/g, "\n");

class ClipboardService {
  constructor({ clipboard, windowsBridge, delay = 450, writeRetryMs = 50 } = {}) {
    this.clipboard = clipboard;
    this.windowsBridge = windowsBridge;
    this.delay = delay;
    this.writeRetryMs = writeRetryMs;
  }

  // Resolves to true only when the clipboard really holds the text. Pasting
  // without checking would send whatever was copied before, maybe a password.
  async write(text) {
    for (let attempt = 1; ; attempt += 1) {
      this.clipboard.writeText(text);
      if (normalizeNewlines(this.clipboard.readText()) === normalizeNewlines(text)) {
        return true;
      }
      if (attempt === WRITE_ATTEMPTS) return false;
      await new Promise((resolve) => setTimeout(resolve, this.writeRetryMs));
    }
  }

  // Leaves the text on the clipboard without pasting; `reason` says why.
  async copyOnly(text, reason) {
    return this.fallback(await this.write(text) ? reason : "clipboard-busy");
  }

  snapshotText() {
    const formats = this.clipboard.availableFormats();
    const text = this.clipboard.readText();
    return {
      text,
      canRestore:
        text.length > 0 || formats.some((format) => /text/i.test(format)),
    };
  }

  async insert(text, target, settings) {
    if (!(await this.write(text))) return this.fallback("clipboard-busy");
    if (!settings.autoPaste) {
      return this.fallback("auto-paste-disabled");
    }
    if (!target?.hwnd || target.isSelf) {
      return this.fallback(
        target?.isSelf ? "local-flow-active" : "target-unavailable",
      );
    }

    let pasteResult;
    try {
      pasteResult = await this.windowsBridge.pasteTo(
        target.hwnd,
        target.focusHwnd,
      );
    } catch (error) {
      return this.fallback("windows-helper-failed", {
        errorCode: error.code || error.name,
      });
    }
    if (!pasteResult?.pasted || pasteResult.focusVerified === false) {
      return this.fallback(
        pasteResult?.reason ||
          (pasteResult?.focusVerified === false
            ? "target-focus-lost"
            : "focus-or-paste-failed"),
        pasteResult || null,
      );
    }

    let clipboardRestored = false;
    // A verified focus only proves where Ctrl+V was sent. It does not prove
    // the editor accepted the text, so keep the transcription available for
    // manual Ctrl+V unless the bridge can verify actual delivery.
    if (
      settings.restoreClipboard &&
      pasteResult.deliveryVerified === true &&
      target.clipboard?.canRestore
    ) {
      await new Promise((resolve) => setTimeout(resolve, this.delay));
      this.clipboard.writeText(target.clipboard.text);
      clipboardRestored = true;
    }
    return {
      autoPasted: true,
      clipboardRestored,
      reason: null,
    };
  }

  fallback(reason, diagnostics = null) {
    return {
      autoPasted: false,
      clipboardRestored: false,
      reason,
      diagnostics,
    };
  }
}

module.exports = { ClipboardService };
