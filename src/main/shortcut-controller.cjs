class ToggleDictationController {
  constructor({
    captureTarget,
    onStart,
    onStop,
    onStateChange = () => {},
    // Asked right before a recording would start; false refuses the gesture
    // (a meeting owns the microphone) and the callee tells the user why.
    canStart = () => true,
    debounceMs = 600,
    clock = () => Date.now(),
  }) {
    this.captureTarget = captureTarget;
    this.onStart = onStart;
    this.onStop = onStop;
    this.onStateChange = onStateChange;
    this.canStart = canStart;
    this.debounceMs = debounceMs;
    this.clock = clock;
    this.state = "idle";
    this.target = null;
    // How the current recording started: "hold" (push-to-talk, ends on
    // release) or "locked" (toggle, ends on the next gesture).
    this.mode = null;
    this.lastToggleAt = -Infinity;
    // A foreground-window lookup can still be pending when Escape cancels the
    // gesture. Its completion must not send a late start command.
    this.generation = 0;
    // Last state the renderer reported about the microphone. The renderer owns
    // the real recording, so this is our source of truth for self-healing when
    // our own state machine drifts (a dropped IPC, an ignored command, an empty
    // recording that never produced a transcription). `null` means "unknown" —
    // we never reset on an unknown state, only on a positive rest report.
    this.rendererState = null;
    // The gesture ended while the target window was still being looked up.
    this.stopRequested = false;
  }

  // Records the renderer's current microphone state (idle/recording/processing/
  // success/error). Driven from the renderer's UI-state reports in main.
  notifyRendererState(state) {
    if (typeof state === "string" && state) {
      this.rendererState = state;
    }
  }

  // True when the renderer has affirmatively reported it is NOT recording or
  // transcribing — i.e. nothing is actually in flight on its side.
  rendererAtRest() {
    return ["idle", "success", "error"].includes(this.rendererState);
  }

  // If we believe a dictation is in progress but the renderer has gone back to
  // rest, a command was lost or yielded no audio. Drop the stale state so the
  // next gesture starts fresh instead of wedging the shortcut forever. While
  // "starting" the renderer is at rest by definition: it was not told yet.
  recoverIfStale() {
    if (["recording", "processing"].includes(this.state) && this.rendererAtRest()) {
      this.reset();
    }
  }

  // The renderer ended the recording by itself (time limit, the panel's Stop
  // button, the microphone went away). Follow it, so the transcription still
  // finds the target and the shortcut is released when it finishes.
  markProcessing() {
    if (this.state === "recording") this.setState("processing");
  }

  // Begin a recording. Used directly by the push-to-talk (hold) gesture, which
  // must not be debounced because the user controls the press/release timing.
  // A caller that already knows where the text goes (the tray, which has taken
  // focus from the user's app) passes `target` and skips the capture.
  // `takeOver` ends a recording the panel started instead of starting another:
  // it only needs the target the text should go to.
  async start({ target: knownTarget, mode = "hold", takeOver = false } = {}) {
    this.recoverIfStale();
    if (this.state !== "idle") {
      return { accepted: false, reason: "busy", state: this.state };
    }
    if (!takeOver && !this.canStart()) {
      return { accepted: false, reason: "blocked", state: this.state };
    }
    this.mode = mode;
    this.setState("starting");
    const generation = this.generation;
    try {
      const target = knownTarget ?? await this.captureTarget();
      if (generation !== this.generation) {
        return { accepted: false, reason: "cancelled", state: this.state };
      }
      this.target = target;
      if (!takeOver) await this.onStart(target);
      if (generation !== this.generation) {
        return { accepted: false, reason: "cancelled", state: this.state };
      }
      this.setState("recording");
      if (takeOver || this.stopRequested) return this.stop();
      return { accepted: true, action: "start", target: this.target };
    } catch (error) {
      if (generation === this.generation) this.reset();
      throw error;
    }
  }

  async stop() {
    // Looking up the target takes a moment. A release in that window must not
    // be lost, or the microphone stays open with nobody holding the keys.
    if (this.state === "starting") {
      this.stopRequested = true;
      return { accepted: true, action: "stop", pending: true };
    }
    if (this.state !== "recording") {
      return { accepted: false, reason: "busy", state: this.state };
    }
    this.stopRequested = false;
    this.setState("processing");
    try {
      await this.onStop(this.target);
      return { accepted: true, action: "stop", target: this.target };
    } catch (error) {
      this.reset();
      throw error;
    }
  }

  // Toggle entry point for the accelerator and the double-tap gesture. A held
  // accelerator may arrive over and over (first after the keyboard's repeat
  // delay, 500 ms by default, then every ~33 ms). Each ignored call renews the
  // window, so holding the keys counts as one press however long it lasts.
  async toggle(options = {}) {
    const now = this.clock();
    const elapsed = now - this.lastToggleAt;
    this.lastToggleAt = now;
    if (elapsed < this.debounceMs) {
      return { accepted: false, reason: "debounce", state: this.state };
    }
    this.recoverIfStale();
    if (this.state === "idle") {
      return this.start({
        ...options,
        mode: "locked",
        takeOver: this.rendererState === "recording",
      });
    }
    if (["starting", "recording"].includes(this.state)) return this.stop();
    return { accepted: false, reason: "busy", state: this.state };
  }

  // True for a push-to-talk recording; the capsule shows a lock for every other
  // one. It stays true after the release: the renderer still reports a few
  // "recording" levels while it captures the end of the last word.
  isHoldGesture() {
    return this.mode === "hold";
  }

  setState(state) {
    this.state = state;
    this.onStateChange(state, this.target);
  }

  ownsProcessing(generation, target) {
    return this.state === "processing" &&
      this.generation === generation &&
      this.target === target;
  }

  complete() {
    this.reset();
  }

  fail() {
    this.reset();
  }

  reset() {
    this.generation += 1;
    this.state = "idle";
    this.target = null;
    this.mode = null;
    this.stopRequested = false;
    this.onStateChange(this.state, this.target);
  }
}

module.exports = { ToggleDictationController };

