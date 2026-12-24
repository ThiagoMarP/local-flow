const os = require("node:os");
const path = require("node:path");
const { readFile } = require("node:fs/promises");
const { writeFileAtomic } = require("./services/meeting-files.cjs");

const MODEL_MISSING_MESSAGE =
  "O modelo de voz escolhido para reuniões não está instalado. Instale em Modelos antes de gravar.";
const PREVIOUS_KEPT_MESSAGE =
  "A nova tentativa não melhorou a transcrição. A anterior foi mantida.";

// What to tell the user when the summary could not be generated, by the
// reason meeting-summary-service reports.
function summaryFailureMessage(reason) {
  if (reason === "ollama-unavailable") {
    return "O Ollama não respondeu. Confira se ele está instalado e tente de novo.";
  }
  if (reason === "timeout") {
    return "O modelo demorou demais para resumir. Tente de novo ou escolha um modelo menor em Configurações → Reuniões.";
  }
  if (/^ollama-http-/.test(String(reason))) {
    return "O Ollama recusou o pedido. Confira se o modelo do resumo está instalado.";
  }
  return "Não foi possível gerar o resumo. Tente de novo.";
}

function turnsLabel(count) {
  return `${count} ${count === 1 ? "fala" : "falas"}`;
}

// Meeting capture: the start/stop toggle, the chunk writes coming from the
// renderer (which owns microphone + system audio) and the background queue
// that transcribes and summarizes each finished meeting, one at a time, so the
// renderer never waits on whisper + Ollama.
class MeetingController {
  constructor({
    windowManager,
    settingsStore,
    logger,
    meetingService,
    meetingSummaryService,
    meetingStore,
    meetingCaptureStore,
    notify,
    applyUiState,
    getActiveProfile,
    isDictationBusy,
    isDictationRecording,
    isModelInstalled = async () => true,
    // Opens Ollama while a summary needs it.
    withOllama = (work) => work(),
    // Recording started or stopped, whoever asked for it.
    onRecordingChange = () => {},
  }) {
    this.windowManager = windowManager;
    this.settingsStore = settingsStore;
    this.logger = logger;
    this.meetingService = meetingService;
    this.meetingSummaryService = meetingSummaryService;
    this.meetingStore = meetingStore;
    this.meetingCaptureStore = meetingCaptureStore;
    this.notify = notify;
    this.applyUiState = applyUiState;
    this.getActiveProfile = getActiveProfile;
    this.isDictationBusy = isDictationBusy;
    this.isDictationRecording = isDictationRecording;
    this.isModelInstalled = isModelInstalled;
    this.withOllama = withOllama;
    this.onRecordingChange = onRecordingChange;

    this.recording = false;
    this.stopping = false;
    // Between the shortcut and the start command, while the model is checked.
    this.checkingStart = false;
    // meeting:capture-start is creating the folder.
    this.openingSession = false;
    this.activeSessionId = null;
    this.finalizingSessionId = null;
    this.recovering = false;
    // Changes when the renderer dies, so a session it asked for is not kept.
    this.rendererEpoch = 0;
    this.latestMeetingId = null;
    this.chunkQueue = Promise.resolve();
    this.lastToggleAt = 0;
    this.queue = Promise.resolve();
    this.summaryQueue = Promise.resolve();
    this.summarizing = new Set();
    this.retrying = new Set();
  }

  get capturing() {
    return this.recording;
  }

  set capturing(value) {
    if (value === this.recording) return;
    this.recording = value;
    this.onRecordingChange(value);
  }

  send(channel, payload) {
    const dashboard = this.windowManager?.dashboardWindow;
    if (!dashboard || dashboard.isDestroyed?.()) return;
    dashboard.webContents.send(channel, payload);
  }

  publishStatus(state, message, id, { current = true } = {}) {
    this.send("meeting:status", { state, message, id, current });
  }

  publishProgress(id, stage, { part, parts }) {
    this.send("meeting:progress", { id, stage, part, parts });
  }

  // The recorder publishes capsule states without a model profile. Without the
  // active one, the tray would show the default model during a meeting.
  withActiveProfile(payload) {
    return payload?.profile ? payload : { ...payload, profile: this.getActiveProfile() };
  }

  // Dictation and meeting recording both need the microphone.
  blocksDictation() {
    return this.checkingStart || this.capturing || this.stopping || Boolean(this.activeSessionId);
  }

  // While a meeting records, dictation UI states must not repaint the capsule.
  ownsCapsule() {
    return this.capturing || this.stopping;
  }

  async isMeetingModelInstalled() {
    try {
      return await this.isModelInstalled(this.settingsStore.get().meetingProfile);
    } catch (error) {
      // A failed check must not stop a recording; the audio can be transcribed later.
      await this.logger?.warn("meeting_model_check_failed", { reason: error?.message || "Error" });
      return true;
    }
  }

  async toggle(desiredAction, { fromShortcut = false } = {}) {
    const dashboard = this.windowManager?.dashboardWindow;
    // A crashed or still loading renderer would never receive the command, and
    // the toggle here would be out of step with it from then on.
    if (!dashboard || dashboard.isDestroyed() || dashboard.webContents.isDestroyed() ||
      dashboard.webContents.isCrashed?.() || dashboard.webContents.isLoading?.()) {
      return {
        ok: false,
        code: "window-not-ready",
        reason: "A janela do Local Flow ainda não está pronta. Tente de novo em instantes.",
      };
    }
    // globalShortcut fires repeatedly while the key is held down: ignore
    // repeats that come too close, or they become a swarm of starts and stops.
    const now = Date.now();
    if (this.checkingStart || now - this.lastToggleAt < 600) {
      return { ok: false, code: "too-soon", reason: "Aguarde um instante." };
    }
    if (this.stopping) {
      return { ok: false, code: "saving", reason: "Aguarde a reunião terminar de salvar." };
    }
    if (!this.capturing && this.activeSessionId) {
      return { ok: false, code: "saving", reason: "A reunião anterior ainda está sendo salva." };
    }
    if (desiredAction === "start" && this.capturing) {
      return { ok: false, code: "already-recording", reason: "A reunião já está gravando." };
    }
    if (desiredAction === "stop" && !this.capturing) {
      return { ok: false, code: "not-recording", reason: "Não há reunião em gravação." };
    }
    this.lastToggleAt = now;
    if (this.capturing) {
      this.capturing = false;
      this.stopping = true;
      return this.sendCommand("stop");
    }
    // Mutually exclusive with RECORDING a dictation (both use the microphone).
    // A dictation being transcribed does not block starting a meeting.
    if (this.isDictationRecording()) {
      this.notify("Ditado em andamento. Finalize antes de gravar a reunião.");
      return {
        ok: false,
        code: "dictation-active",
        reason: "Finalize o ditado antes de gravar a reunião.",
      };
    }
    const epoch = this.rendererEpoch;
    this.checkingStart = true;
    try {
      if (!(await this.isMeetingModelInstalled())) {
        if (fromShortcut) this.notify(MODEL_MISSING_MESSAGE);
        return { ok: false, code: "model-missing", reason: MODEL_MISSING_MESSAGE };
      }
      if (epoch !== this.rendererEpoch) {
        return {
          ok: false,
          code: "window-not-ready",
          reason: "A janela do Local Flow foi recarregada. Tente de novo.",
        };
      }
      this.capturing = true;
    } finally {
      this.checkingStart = false;
    }
    return this.sendCommand("start");
  }

  sendCommand(action) {
    console.log(`LOCAL_FLOW_MEETING_TOGGLE=${JSON.stringify({ action })}`);
    this.send("meeting:command", { action });
    return { ok: true, action };
  }

  // Summaries run one at a time: Ollama would queue them anyway, and the wait
  // would count against each request's time limit.
  runSummary(id, transcript) {
    const run = this.summaryQueue.then(() => this.withOllama(() =>
      this.meetingSummaryService.summarize(transcript, {
        model: this.settingsStore.get().meetingSummaryModel,
        onProgress: (progress) => this.publishProgress(id, "summarizing", progress),
      })));
    this.summaryQueue = run.catch(() => {});
    return run;
  }

  // "Gerar resumo" / "Refazer resumo" on a meeting card: summarize the saved
  // transcript with the current summary model.
  async regenerateSummary(id) {
    if (this.summarizing.has(id)) {
      throw new Error("O resumo desta reunião já está sendo gerado.");
    }
    this.summarizing.add(id);
    try {
      const meeting = await this.meetingStore.get(id);
      if (meeting.state === "recording" || meeting.state === "processing" || this.retrying.has(id)) {
        throw new Error("Aguarde a reunião terminar de ser processada.");
      }
      if (!meeting.hasTranscript || !meeting.transcript?.trim()) {
        throw new Error("Esta reunião não tem transcrição para resumir.");
      }
      const summary = await this.runSummary(id, meeting.transcript);
      if (!summary.applied) {
        await this.logger.warn("meeting_summary_regenerate_failed", { reason: summary.reason });
        throw new Error(summaryFailureMessage(summary.reason));
      }
      const saved = await this.meetingStore.saveSummary(id, summary.markdown);
      await this.logger.info("meeting_summary_regenerated", { elapsedMs: summary.elapsedMs });
      return saved;
    } finally {
      this.summarizing.delete(id);
    }
  }

  // "Transcrever de novo": back through the same queue, from the audio still on
  // disk. Also for a finished meeting, which a better model can redo. Resolves as soon as the meeting is queued.
  async retryTranscription(id) {
    if (this.retrying.has(id)) throw new Error("Esta reunião já está sendo processada.");
    this.retrying.add(id);
    try {
      if (this.summarizing.has(id)) throw new Error("Aguarde o resumo desta reunião terminar.");
      const meeting = this.present(await this.meetingStore.record(id));
      if (meeting.state === "recording" || meeting.state === "processing") {
        throw new Error("Aguarde a reunião terminar de ser processada.");
      }
      if (!meeting.canRetryTranscription) {
        throw new Error("Não há áudio desta reunião para transcrever de novo.");
      }
      if (!(await this.isMeetingModelInstalled())) throw new Error(MODEL_MISSING_MESSAGE);
      const capture = await this.meetingCaptureStore.reopen(id);
      await this.logger.info("meeting_transcription_retry", { chunks: capture.chunkCount });
      this.enqueue(capture, "Transcrevendo a reunião de novo em segundo plano…");
      return this.present(await this.meetingStore.record(id));
    } finally {
      this.retrying.delete(id);
    }
  }

  // The folder can still say "recording" after a failed final write. If nobody
  // is recording it, show it as interrupted (retryable and removable) instead
  // of "gravando" until the next launch.
  present(meeting) {
    const live = this.openingSession || this.recovering ||
      meeting.id === this.activeSessionId || meeting.id === this.finalizingSessionId;
    if (meeting.state !== "recording" || live) return meeting;
    return {
      ...meeting,
      state: "failed",
      interrupted: true,
      error: "A gravação parou antes de ser finalizada.",
      canRetryTranscription: meeting.hasAudio === true,
    };
  }

  async list() {
    return (await this.meetingStore.list()).map((meeting) => this.present(meeting));
  }

  async remove(id) {
    const stored = await this.meetingStore.record(id);
    if (stored.state === "recording" && this.present(stored).state === "failed") {
      await this.meetingCaptureStore.finish(id, { state: "failed", interrupted: true });
    }
    return (await this.meetingStore.remove(id)).map((meeting) => this.present(meeting));
  }

  // A transcript saved before the app closed: only the summary is missing.
  async savedTranscript({ dir, transcribed, failures }) {
    if (!transcribed) return null;
    try {
      const [transcript, turns] = await Promise.all([
        readFile(path.join(dir, "transcript.txt"), "utf8"),
        readFile(path.join(dir, "turns.json"), "utf8").then(JSON.parse),
      ]);
      if (!transcript.trim() || !Array.isArray(turns)) return null;
      return { transcript, turns, failures: Array.isArray(failures) ? failures : [] };
    } catch {
      return null;
    }
  }

  async transcribe({ id, dir, chunkCount, previous }) {
    const { meetingProfile: profile, vocabulary, replacements } = this.settingsStore.get();
    const meeting = await this.meetingService.runFromChunkFiles({
      dir,
      chunkCount,
      profile,
      threads: os.cpus().length,
      vocabulary,
      replacements,
      onProgress: (progress) => this.publishProgress(id, "transcribing", progress),
    });
    const failures = meeting.failures || [];
    if (previous && failures.length > previous.failures.length) {
      const error = new Error("A nova tentativa teve mais falhas que a anterior.");
      error.failures = failures;
      throw error;
    }
    await writeFileAtomic(path.join(dir, "transcript.txt"), meeting.transcript);
    // Turns with speaker and timestamps, so the card can show who spoke when.
    await writeFileAtomic(path.join(dir, "turns.json"), JSON.stringify(meeting.turns));
    await this.meetingCaptureStore.finish(id, {
      transcribed: true,
      turns: meeting.turns.length,
      failures,
      profile,
    });
    console.log(
      `LOCAL_FLOW_MEETING_TRANSCRIBED=${JSON.stringify({
        dir,
        turns: meeting.turns.length,
        chars: meeting.transcript.length,
        elapsedMs: meeting.elapsedMs,
      })}`,
    );
    return { transcript: meeting.transcript, turns: meeting.turns, failures };
  }

  // Background phase of a meeting capture: transcribe both channels, interleave,
  // summarize, persist transcript.txt/resumo.md, refresh meta.json and fire the
  // completion pulse. Runs off the IPC response so the renderer can record again
  // immediately.
  async process(capture) {
    const { id, dir, micSeconds, systemSeconds, interrupted, previous } = capture;
    let result = await this.savedTranscript(capture);
    let transcribeError = null;
    if (!result) {
      try {
        result = await this.transcribe(capture);
      } catch (error) {
        transcribeError = error;
        console.log(
          `LOCAL_FLOW_MEETING_TRANSCRIBE_FAILED=${JSON.stringify({
            reason: error?.message || "Error",
          })}`,
        );
        await this.logger.warn("meeting_transcribe_failed", {
          reason: error?.message || "Error",
        });
      }
    }

    if (!result && previous) {
      await this.meetingCaptureStore.finish(id, { ...previous, transcribed: true, previous: null });
      this.conclude(id, { status: "partial", capsule: "error",
        message: PREVIOUS_KEPT_MESSAGE, capsuleMessage: "Transcrição anterior mantida" });
      return;
    }
    if (!result) {
      const silent = Array.isArray(transcribeError?.failures) && !transcribeError.failures.length;
      await this.meetingCaptureStore.finish(id, {
        state: "failed",
        error: silent
          ? "Nenhuma fala foi reconhecida na gravação."
          : "Não foi possível transcrever o áudio.",
        failures: transcribeError?.failures || [],
        turns: 0,
        profile: this.settingsStore.get().meetingProfile,
        previous: null,
      });
      this.conclude(id, {
        status: "error",
        capsule: "error",
        message: silent
          ? "Nenhuma fala foi reconhecida na reunião. O áudio continua salvo no disco."
          : "A reunião foi salva, mas a transcrição falhou. Você pode tentar de novo em Reuniões.",
        capsuleMessage: "Falha na transcrição da reunião",
      });
      return;
    }

    const { transcript, failures } = result;
    const turns = result.turns.length;
    const partial = failures.length > 0;
    // The transcript can be read already; a long summary takes minutes.
    this.publishStatus("processing", "Transcrição pronta. Gerando o resumo em segundo plano…", id,
      { current: this.latestMeetingId === id });

    let summaryReason = "summary-error";
    let summarized = false;
    try {
      const summary = await this.runSummary(id, transcript);
      if (summary.applied) {
        await writeFileAtomic(path.join(dir, "resumo.md"), summary.markdown);
        summarized = true;
        console.log(
          `LOCAL_FLOW_MEETING_SUMMARIZED=${JSON.stringify({
            dir,
            chars: summary.markdown.length,
            elapsedMs: summary.elapsedMs,
          })}`,
        );
      } else {
        summaryReason = summary.reason;
        console.log(
          `LOCAL_FLOW_MEETING_SUMMARY_SKIPPED=${JSON.stringify({ reason: summary.reason })}`,
        );
        await this.logger.warn("meeting_summary_failed", { reason: summary.reason });
      }
    } catch (error) {
      await this.logger.warn("meeting_summary_failed", { reason: error?.message || "Error" });
    }

    await this.meetingCaptureStore.finish(id, {
      state: partial ? "partial" : "done",
      error: partial
        ? failures.length === 1
          ? "1 trecho não pôde ser transcrito."
          : `${failures.length} trechos não puderam ser transcritos.`
        : null,
      failures,
      turns,
      // A retry whose summary failed still has the summary it had before.
      ...(summarized || !previous ? { summarized } : {}),
      summaryError: summarized ? null : summaryFailureMessage(summaryReason),
      previous: null,
    });
    await this.logger.info("meeting_capture_saved", {
      dir,
      micSeconds,
      systemSeconds,
      turns,
      summarized,
    });
    const title = partial
      ? "Reunião transcrita parcialmente"
      : interrupted ? "Reunião interrompida recuperada" : "Reunião transcrita";
    this.conclude(id, {
      status: partial ? "partial" : "success",
      capsule: partial ? "error" : "success",
      message: summarized
        ? `${title} · ${turnsLabel(turns)} e resumo`
        : `${title} · ${turnsLabel(turns)}. Sem resumo: ${summaryFailureMessage(summaryReason)}`,
      capsuleMessage: partial ? "Transcrição parcial da reunião" : "Reunião transcrita",
    });
  }

  conclude(id, { status, capsule, message, capsuleMessage }) {
    this.notify(message);
    const current = this.latestMeetingId === id;
    this.publishStatus(status, message, id, { current });
    // A meeting finishes in the background and may coincide with a new
    // dictation, which also uses "processing"; its own result comes first.
    if (current && !this.isDictationBusy() &&
      this.windowManager?.currentUiState?.state === "processing") {
      this.applyUiState({
        state: capsule,
        profile: this.getActiveProfile(),
        message: capsuleMessage,
      });
    }
  }

  enqueue(capture, message) {
    const { id } = capture;
    if (!capture.chunkCount) return;
    this.latestMeetingId = id;
    this.publishStatus("processing", message || (capture.interrupted
      ? "Recuperando gravação interrompida…"
      : "Transcrevendo reunião em segundo plano…"), id);
    this.queue = this.queue
      .then(() => this.process(capture))
      .catch(async (error) => {
        await this.logger.warn("meeting_process_failed", { reason: error?.message || "Error" });
        await this.settleAfterFailure(id);
        this.publishStatus("error", "Não foi possível concluir a reunião. O áudio continua salvo no disco.", id,
          { current: this.latestMeetingId === id });
      });
  }

  // Processing broke on a disk error. Never mark as failed a meeting whose
  // transcript is already saved.
  async settleAfterFailure(id) {
    try {
      const meta = await this.meetingCaptureStore.readMeta(id);
      const partial = meta.failures?.length > 0;
      await this.meetingCaptureStore.finish(id, meta.transcribed
        ? { state: partial ? "partial" : "done", error: null, previous: null }
        : meta.previous
          ? { ...meta.previous, transcribed: true, previous: null }
          : { state: "failed", error: "Não foi possível processar a reunião." });
    } catch {
      // Still "processing" on disk: the next launch picks it up again.
    }
  }

  async finalizeActive({ interrupted = false } = {}) {
    const id = this.activeSessionId;
    if (!id) return null;
    this.finalizingSessionId = id;
    this.activeSessionId = null;
    this.capturing = false;
    let capture;
    try {
      await this.chunkQueue;
      capture = await this.meetingCaptureStore.complete(id, { interrupted });
    } finally {
      if (this.finalizingSessionId === id) this.finalizingSessionId = null;
    }
    if (capture.chunkCount) this.enqueue(capture);
    else await this.finishWithoutAudio(id, capture);
    return { id, dir: capture.dir, chunkCount: capture.chunkCount,
      durationSeconds: capture.durationSeconds, interrupted: capture.interrupted };
  }

  // Started and stopped before the first audio frame. Nothing will be
  // processed, so take the capsule out of "processing" here.
  async finishWithoutAudio(id, capture) {
    if (!capture.interrupted) {
      await this.meetingCaptureStore.discardEmpty(id).catch(() => {});
    }
    this.publishStatus("error", "A reunião terminou antes de salvar áudio.", id);
    if (!this.isDictationBusy()) {
      this.applyUiState({
        state: "error",
        profile: this.getActiveProfile(),
        message: "Reunião sem áudio",
      });
    }
  }

  // Captures left on disk by a crash are transcribed on the next launch.
  async recoverPending() {
    this.recovering = true;
    try {
      const pending = await this.meetingCaptureStore.recoverPending();
      for (const capture of pending.sort((a, b) => a.at - b.at)) this.enqueue(capture);
    } catch (error) {
      await this.logger.warn("meeting_recovery_failed", { reason: error?.message || "Error" });
    } finally {
      this.recovering = false;
    }
  }

  // A renderer can disappear while the permission prompt is still open,
  // before it has created a capture session. Release the shortcut toggle in
  // that case too, or the next press would try to stop a nonexistent meeting.
  handleRendererInterrupted() {
    const wasCapturing = this.capturing;
    this.rendererEpoch += 1;
    this.capturing = false;
    this.stopping = false;
    if (!this.activeSessionId) {
      if (wasCapturing) {
        this.logger?.warn("meeting_renderer_interrupted_before_capture");
      }
      return;
    }
    // Say it now: the user is still talking, and the "recovered" notice only
    // comes when the transcription ends.
    if (!this.windowManager?.isQuitting) {
      this.notify("A gravação da reunião parou por uma falha. O áudio até aqui foi salvo. Inicie de novo para continuar gravando.");
      this.applyUiState({
        state: "error",
        profile: this.getActiveProfile(),
        message: "Gravação da reunião interrompida",
      });
    }
    this.finalizeActive({ interrupted: true }).catch((error) =>
      this.logger?.warn("meeting_renderer_interrupted", { reason: error?.message || "Error" }),
    );
  }

  onRendererEvent(payload) {
    console.log(`LOCAL_FLOW_MEETING_EVENT=${JSON.stringify(payload || {})}`);
    if (payload?.type === "started") {
      const stopKey = this.settingsStore.getPublic().meetingShortcutDisplay;
      let body;
      if (payload?.mode === "mic") {
        body = `Gravando só o seu microfone… ${stopKey} para parar.`;
      } else if (payload?.mode === "system") {
        body = `Gravando só o áudio do sistema… ${stopKey} para parar.`;
      } else if (payload?.hasSystemAudio) {
        body = `Gravando reunião… ${stopKey} para parar.`;
      } else {
        body = "Gravando só o seu microfone: o áudio do sistema não está disponível.";
      }
      this.notify(body);
    } else if (payload?.type === "track-lost") {
      // One source dropped and the recording goes on.
      const message = String(payload.message || "Uma fonte de áudio da reunião caiu.").slice(0, 160);
      this.notify(message);
      this.publishStatus("warning", message, this.activeSessionId);
      this.logger?.warn("meeting_track_lost", {
        channel: payload.channel === "mic" ? "mic" : "system",
        recovered: payload.recovered === true,
      });
    } else if (payload?.type === "not-capturing") {
      // A stop reached a renderer that is not recording (its start was lost).
      // An open session is still being saved and ends on its own.
      if (this.openingSession || this.activeSessionId || this.finalizingSessionId) return;
      this.capturing = false;
      this.stopping = false;
      this.publishStatus("idle", "Nenhuma reunião em gravação.", null);
      if (this.windowManager?.currentUiState?.state === "meeting") {
        this.applyUiState({ state: "idle", profile: this.getActiveProfile(), message: "Pronto" });
      }
    } else if (payload?.type === "error") {
      // Keep the toggle in step: if the capture failed to start, the next
      // shortcut is a "start" again.
      this.capturing = false;
      this.stopping = false;
      const message = String(payload?.message || "Não foi possível gravar a reunião.").slice(0, 160);
      this.notify(message);
      this.publishStatus("error", message, this.activeSessionId);
    }
  }

  async startSession(mode) {
    if (this.activeSessionId || this.openingSession) {
      throw new Error("Já existe uma reunião em gravação.");
    }
    const epoch = this.rendererEpoch;
    this.openingSession = true;
    try {
      const capture = await this.meetingCaptureStore.start({ mode });
      if (epoch !== this.rendererEpoch) {
        await this.meetingCaptureStore.discardEmpty(capture.id).catch(() => {});
        throw new Error("A janela do Local Flow foi recarregada.");
      }
      this.activeSessionId = capture.id;
      this.chunkQueue = Promise.resolve();
      return { id: capture.id };
    } finally {
      this.openingSession = false;
    }
  }

  registerIpc(ipcMain) {
    ipcMain.handle("meeting:toggle", (_event, desiredAction) => this.toggle(desiredAction));
    ipcMain.handle("meeting:capture-state", () => ({ capturing: this.capturing }));
    ipcMain.handle("meeting:capture-start", (_event, payload) => this.startSession(payload?.mode));
    ipcMain.handle("meeting:capture-chunk", (_event, payload) => {
      if (!payload?.id || payload.id !== this.activeSessionId) {
        throw new Error("Sessão de reunião não está ativa.");
      }
      const write = this.chunkQueue.then(() => this.meetingCaptureStore.append(payload));
      this.chunkQueue = write.catch(() => {});
      return write;
    });
    ipcMain.handle("meeting:capture-complete", async (_event, payload) => {
      if (!payload?.id || payload.id !== this.activeSessionId) {
        throw new Error("Sessão de reunião não está ativa.");
      }
      let saved;
      try {
        saved = await this.finalizeActive({ interrupted: payload.interrupted });
      } finally {
        this.capturing = false;
        this.stopping = false;
      }
      console.log(
        `LOCAL_FLOW_MEETING_SAVED=${JSON.stringify({
          dir: saved.dir,
          chunks: saved.chunkCount,
          seconds: saved.durationSeconds,
        })}`,
      );
      return saved;
    });
    ipcMain.handle("meetings:list", () => this.list());
    ipcMain.handle("meetings:get", async (_event, id) =>
      this.present(await this.meetingStore.get(id)));
    ipcMain.handle("meetings:remove", (_event, id) => this.remove(String(id)));
    ipcMain.handle("meetings:regenerate-summary", (_event, id) =>
      this.regenerateSummary(String(id)),
    );
    ipcMain.handle("meetings:retry-transcription", (_event, id) =>
      this.retryTranscription(String(id)),
    );
    ipcMain.on("meeting:event", (_event, payload) => this.onRendererEvent(payload));
  }
}

module.exports = { MODEL_MISSING_MESSAGE, MeetingController, summaryFailureMessage };
