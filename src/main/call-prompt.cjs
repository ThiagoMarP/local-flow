const { CallDetector } = require("./call-detector.cjs");

// Unanswered, the question leaves by itself; the shortcut still records.
const START_PROMPT_MS = 60000;

// Decides when to ask "record this call?" and "the call ended, stop?". Never
// records or stops by itself: the user answers.
class CallPrompt {
  constructor({
    window,
    isEnabled,
    isRecording,
    startRecording,
    stopRecording,
    notify = () => {},
    logger,
    startPromptMs = START_PROMPT_MS,
    detectorOptions = {},
  }) {
    this.window = window;
    this.isEnabled = isEnabled;
    this.isRecording = isRecording;
    this.startRecording = startRecording;
    this.stopRecording = stopRecording;
    this.notify = notify;
    this.logger = logger;
    this.startPromptMs = startPromptMs;
    this.detector = new CallDetector({
      onStart: (call) => this.onCallStart(call),
      onEnd: (call) => this.onCallEnd(call),
      ...detectorOptions,
    });
    // { kind: "start" | "end", call } on the screen.
    this.asking = null;
    this.timer = null;
    // The call being recorded, whoever started the recording.
    this.recordedKey = null;
    this.answering = false;
  }

  onApps(apps) {
    this.detector.update(apps);
  }

  onCallStart(call) {
    this.logger?.info("call_detected", { app: call.label });
    if (this.isRecording()) {
      this.recordedKey ||= call.key;
      // Reconnected after the end was noticed: the question no longer applies.
      if (this.asking?.kind === "end") {
        this.recordedKey = call.key;
        this.dismiss();
      }
      return;
    }
    if (this.isEnabled()) this.ask("start", call);
  }

  onCallEnd(call) {
    if (this.asking?.kind === "start" && this.asking.call.key === call.key) this.dismiss();
    if (this.recordedKey !== call.key) return;
    this.recordedKey = null;
    if (this.isRecording() && this.isEnabled()) this.ask("end", call);
  }

  // A meeting started or stopped recording, from anywhere in the app.
  onRecordingChange(recording) {
    if (recording) {
      this.recordedKey = this.asking?.call.key || this.detector.current().at(-1)?.key || null;
      if (this.asking?.kind === "start") this.dismiss();
      return;
    }
    this.recordedKey = null;
    if (this.asking?.kind === "end") this.dismiss();
  }

  ask(kind, call) {
    clearTimeout(this.timer);
    this.asking = { kind, call };
    this.window.show({ kind, label: call.label });
    // The recording goes on until someone answers, so that question stays.
    if (kind === "start") {
      this.timer = setTimeout(() => this.dismiss(), this.startPromptMs);
      this.timer.unref?.();
    }
  }

  dismiss() {
    clearTimeout(this.timer);
    this.asking = null;
    this.window.hide();
  }

  async answer(accepted) {
    const asked = this.asking;
    if (!asked || this.answering) return;
    // Dismissed only after: starting looks at which call was being asked about.
    this.logger?.info("call_prompt_answered", { kind: asked.kind, accepted });
    if (!accepted) {
      this.dismiss();
      return;
    }
    this.answering = true;
    let result;
    try {
      result = await (asked.kind === "start" ? this.startRecording() : this.stopRecording());
    } finally {
      this.answering = false;
      if (this.asking === asked) this.dismiss();
    }
    if (!result?.ok && result?.reason) this.notify(result.reason);
  }

  // The switch in Settings was turned off, or the app is closing.
  reset() {
    this.detector.reset();
    this.recordedKey = null;
    if (this.asking) this.dismiss();
  }
}

module.exports = { CallPrompt };
