// The panel. It owns the dictation from the key press to the delivered text and
// connects the parts of the page; each part draws itself in its own module.
import { joinAndEncode } from "./audio.js";
import { describeDelivery } from "./delivery.js";
import { dayKey, formatClock, plural, shortModelName } from "./format.js";
import { createHistoryController } from "./history-controller.js";
import { createHomeView } from "./home-view.js";
import { ipcErrorMessage } from "./ipc-error.js";
import { createLastTranscription } from "./last-transcription.js";
import { createMeetingControls } from "./meeting-controls.js";
import { createMeetingsController } from "./meetings-controller.js";
import { createMicrophone } from "./microphone.js";
import { createPages, createTabs } from "./navigation.js";
import { panelShortcut } from "./panel-shortcuts.js";
import { recordingHint } from "./recording-hint.js";
import { createSettingsController } from "./settings-controller.js";
import { createSetupController } from "./setup-controller.js";
import { playStartCue, playStopCue } from "./sound-cues.js";
import { createStage } from "./stage.js";
import { createWeekActivity } from "./week-activity.js";

const recordButton = document.querySelector("#recordButton");
const stopButton = document.querySelector("#stopButton");
const retryButton = document.querySelector("#retryButton");
const discardRecordingButton = document.querySelector("#discardRecordingButton");
const heroMeetingStop = document.querySelector("#heroMeetingStop");
const profileSelect = document.querySelector("#profileSelect");
const meetingProfileSelect = document.querySelector("#meetingProfileSelect");
const meetingSummaryModelSelect = document.querySelector("#meetingSummaryModelSelect");
const statModel = document.querySelector("#statModel");
const modelsNavAlert = document.querySelector("#modelsNavAlert");
const meetingsNavLive = document.querySelector("#meetingsNavLive");
const meetingsNavTime = document.querySelector("#meetingsNavTime");
const announcer = document.querySelector("#announcer");
const appNotice = document.querySelector("#appNotice");
const settingsBody = document.querySelector("#settingsBody");

// Require sustained energy instead of trusting one peak: a click or automatic
// gain spike must not send an otherwise empty recording to Whisper and Ollama.
const NO_SPEECH_PEAK = 0.02;
const NO_SPEECH_RMS = 0.004;
const MIN_SPEECH_FRAMES = 5;
const ESC_HINT_KEY = "localFlow.escHintsShown";
const ESC_HINT_RECORDINGS = 20;
const RESTING_STATES = ["idle", "success", "error"];
const CANCELLABLE_STATES = ["requesting", "recording", "processing", "revising"];
const DAY_CHECK_MS = 60_000;

let state = "booting";
// The whole sentence. The page splits it in a title and a detail.
let statusMessage = "Verificando o mecanismo local…";
// What the capsule says instead, when it needs other words.
let capsuleMessage = null;
// False when the app shipped without any speech engine: nothing can be dictated
// and only a reinstall fixes it.
let canTranscribe = true;
let availableProfileCount = 0;
let availableProfiles = {};
let chunks = [];
let recordingStartedAt = 0;
let timerInterval;
let lastLevelPublish = 0;
let recordingSource = "manual";
let pendingShortcutStop = false;
let maxDurationStopRequested = false;
// Settings as they were when the recording started: later edits belong to the
// next dictation.
let dictationOptions = null;
// The run whose last words are still being captured after a stop.
let stoppingRunId = null;
let microphoneLost = false;
let dictationGeneration = 0;
let activeRunId = null;
let transcriptionStarted = false;
let cancelRequestPending = false;
let deliveryCommitted = false;
// The last dictation left its text only on the clipboard (copied only, or the
// paste failed). One-shot: only the publish that announces the success carries
// it, so a later republish (e.g. a profile change) does not replay the notice.
let deliveryNeedsManualPaste = false;
// The speech of a transcription that failed, so it can be tried again without
// speaking again. Only in memory, and gone with the next dictation.
let failedSpeech = null;
// Last microphone level, so the 250 ms timer publish does not drop the capsule
// bars to zero between level samples.
let currentLevel = 0;
let maxPeak = 0;
let speechFrameCount = 0;
let showEscHint = false;

const stage = createStage({
  backdrop: document.querySelector("#backdrop"),
  atom: document.querySelector("#atom"),
  mark: document.querySelector("#brandMark"),
  hero: document.querySelector("#hero"),
  cards: document.querySelector(".home-cards"),
});
const home = createHomeView({ onMood: stage.setState });
const lastTranscription = createLastTranscription({
  card: document.querySelector(".last-message-panel"),
  text: document.querySelector("#lastMessageText"),
  meta: document.querySelector("#lastMessageMeta"),
  copyButton: document.querySelector("#copyLastButton"),
  originalButton: document.querySelector("#copyLastOriginalButton"),
});
const settingsController = createSettingsController({
  profileSelect,
  vocabularyInput: document.querySelector("#vocabularyInput"),
  microphoneSelect: document.querySelector("#microphoneSelect"),
  shortcutSelect: document.querySelector("#shortcutSelect"),
  meetingShortcutSelect: document.querySelector("#meetingShortcutSelect"),
  repasteShortcutSelect: document.querySelector("#repasteShortcutSelect"),
  callPromptInput: document.querySelector("#callPromptInput"),
  meetingCaptureModeSelect: document.querySelector("#meetingCaptureModeSelect"),
  meetingProfileSelect,
  meetingSummaryModelSelect,
  maxDurationSelect: document.querySelector("#maxDurationSelect"),
  revisionEnabledInput: document.querySelector("#revisionEnabledInput"),
  revisionModeSelect: document.querySelector("#revisionModeSelect"),
  revisionModeHint: document.querySelector("#revisionModeHint"),
  revisionModelSelect: document.querySelector("#revisionModelSelect"),
  writingProfileSelect: document.querySelector("#writingProfileSelect"),
  replacementRulesTable: document.querySelector("#replacementRulesTable"),
  snippetRulesTable: document.querySelector("#snippetRulesTable"),
  ruleTestInput: document.querySelector("#ruleTestInput"),
  ruleTestOutput: document.querySelector("#ruleTestOutput"),
  autoPasteInput: document.querySelector("#autoPasteInput"),
  restoreClipboardInput: document.querySelector("#restoreClipboardInput"),
  soundCuesInput: document.querySelector("#soundCuesInput"),
  launchAtLoginInput: document.querySelector("#launchAtLoginInput"),
  startMinimizedInput: document.querySelector("#startMinimizedInput"),
  settingsSaveStatus: document.querySelector("#settingsSaveStatus"),
  ollamaStatus: document.querySelector("#ollamaStatus"),
  onSettingsSaved: showShortcuts,
  onAnnounce: announce,
});
const setupController = createSetupController({
  summaryStatus: document.querySelector("#setupSummaryStatus"),
  whisperEngineStatus: document.querySelector("#whisperEngineStatus"),
  modelsDirPath: document.querySelector("#modelsDirPath"),
  modelList: document.querySelector("#modelList"),
  onModelsChanged: applyProfileAvailability,
  onSetupRequired: () => pages.open("models"),
  onUseModel: useModel,
  onAnnounce: announce,
});
const meetingsController = createMeetingsController({
  listEl: document.querySelector("#meetingsList"),
  countEl: document.querySelector("#meetingsCount"),
  searchEl: document.querySelector("#meetingsSearch"),
  onAnnounce: announce,
});
const meetingControls = createMeetingControls({
  startButton: document.querySelector("#meetingStartButton"),
  stopButton: document.querySelector("#meetingStopButton"),
  status: document.querySelector("#meetingStatus"),
  detail: document.querySelector("#meetingStatusDetail"),
  timer: document.querySelector("#meetingTimer"),
  models: document.querySelector(".meeting-recorder-models"),
  settingsLink: document.querySelector("#meetingSettingsLink"),
  getSettings: settingsController.get,
  isDictating: () => state === "recording" || state === "requesting",
  onChange: showMeeting,
  onTick: showMeetingTime,
  onUpdated: () => { meetingsController.refresh().catch(() => {}); },
});
const historyController = createHistoryController({
  list: document.querySelector("#historyList"),
  count: document.querySelector("#historyCount"),
  search: document.querySelector("#historySearch"),
  clearButton: document.querySelector("#historyClearButton"),
  addReplacementRule: settingsController.addReplacementRule,
  onCorrected: (item) => {
    if (item.id === lastTranscription.id) lastTranscription.show(item);
  },
  onRemoved: (items) => {
    const { id } = lastTranscription;
    if (!items.length || (id && !items.some((item) => item.id === id))) {
      lastTranscription.show(items[0] || null);
    }
  },
  onAnnounce: announce,
});
const week = createWeekActivity({
  chart: document.querySelector("#weekChart"),
  figure: document.querySelector("#statWords"),
  unit: document.querySelector("#statWordsUnit"),
  saved: document.querySelector("#statTimeSaved"),
  total: document.querySelector("#statTotal"),
  onOpenDay: (day) => {
    pages.open("history");
    historyController.reveal(day);
  },
});
const pages = createPages({
  items: [...document.querySelectorAll(".nav-item")],
  pages: [...document.querySelectorAll(".page")],
  onOpen: (name) => {
    stage.setPage(name);
    if (name !== "settings") settingsController.closeRevisionPicker();
    // Ollama can have been opened or closed since the last look, and a meeting
    // can have been recorded.
    if (name === "settings") settingsController.refreshOllama().catch(() => {});
    if (name === "meetings") meetingsController.refresh().catch(() => {});
  },
});
const settingsTabs = createTabs({
  tabs: [...document.querySelectorAll(".section-tabs [data-section]")],
  panels: [...document.querySelectorAll(".settings-group")],
  scroller: settingsBody,
  onOpen: () => settingsController.closeRevisionPicker(),
});
const microphone = createMicrophone({
  onFrame: handleCaptureFrame,
  onLost: handleMicrophoneLost,
  onUnused: () => home.setKeysPressed(false),
});

// Always written again: the same sentence twice is news twice.
function announce(text) {
  announcer.textContent = text;
}

// ----- What the rest of the page and the capsule see of a dictation -----

function capsuleState(nextState) {
  // While the mic is opening we already show the recording wave (not a
  // spinner), so the idle line → wave transition stays fluid with no flash.
  if (nextState === "requesting") return "recording";
  if (["recording", "processing", "revising", ...RESTING_STATES].includes(nextState)) {
    return nextState;
  }
  return "idle";
}

// Recording and both post-recording stages lock the same controls: changing the
// model or vocabulary mid-flight would not affect the run already in progress.
function isBusyState(value) {
  return value === "discarding" || CANCELLABLE_STATES.includes(value);
}

function recordingLimitMs() {
  return (settingsController.get()?.maxRecordingSeconds || 0) * 1000;
}

function hintAt(elapsedMs) {
  return recordingHint({
    elapsedMs,
    limitMs: recordingLimitMs(),
    heardSound: maxPeak >= NO_SPEECH_PEAK,
    showEscHint,
  });
}

function publishUiState(overrides = {}) {
  const manualPaste = state === "success" && deliveryNeedsManualPaste;
  deliveryNeedsManualPaste = false;
  const recording = state === "recording";
  const payload = {
    source: "dictation",
    state: capsuleState(state),
    message: capsuleMessage ?? statusMessage,
    profile: profileSelect.value,
    runId: activeRunId,
    elapsedMs: recording ? Date.now() - recordingStartedAt : 0,
    level: recording ? currentLevel : 0,
    manualPaste,
    ...overrides,
  };
  if (recording) Object.assign(payload, hintAt(payload.elapsedMs));
  // Main tracks dictation independently and preserves the meeting capsule
  // while a meeting is being captured.
  window.localFlow.updateUiState(payload);
}

// Always followed by home.show(), which finds the focus a button to be on.
function syncButtons() {
  home.keepFocus();
  const canStart = RESTING_STATES.includes(state) && canTranscribe && !meetingControls.blocksDictation;
  recordButton.disabled = !canStart;
  retryButton.disabled = !canStart;
  stopButton.disabled = state !== "recording";
  heroMeetingStop.disabled = !meetingControls.canStop;
  discardRecordingButton.disabled = deliveryCommitted || !CANCELLABLE_STATES.includes(state);
}

function setStatus(nextState, message, forCapsule = null) {
  state = nextState;
  statusMessage = message;
  capsuleMessage = forCapsule;
  const busy = isBusyState(state);
  settingsController.setDisabled(busy);
  setupController.setDisabled(busy);
  meetingControls.refresh();
  syncButtons();
  home.show({ state, message, canRetry: Boolean(failedSpeech), committed: deliveryCommitted });
  publishUiState();
}

function reportDictationEvent(event) {
  window.localFlow.reportDictationEvent({ runId: activeRunId, ...event });
}

// "Esc cancela" is taught on the first recordings only; after that it would be
// noise. A per-install convenience, so storage failures just skip the hint.
function takeEscHint() {
  try {
    const shown = Number(window.localStorage.getItem(ESC_HINT_KEY)) || 0;
    if (shown >= ESC_HINT_RECORDINGS) return false;
    window.localStorage.setItem(ESC_HINT_KEY, String(shown + 1));
    return true;
  } catch {
    return false;
  }
}

// The capsule gives the same warnings in fewer words.
function recordingAdvice(hint) {
  if (hint === "countdown") {
    const limit = plural(recordingLimitMs() / 60000, "minuto", "minutos");
    return `O limite de ${limit} está chegando. A gravação para sozinha e é transcrita.`;
  }
  if (hint === "silent") {
    return "O microfone não está captando som. Confira qual está escolhido em Configurações.";
  }
  return "";
}

function updateTimer() {
  const elapsedMs = Date.now() - recordingStartedAt;
  const { hint } = hintAt(elapsedMs);
  home.setElapsed(elapsedMs, { urgent: hint === "countdown" });
  home.setHint(recordingAdvice(hint));
  publishUiState({ elapsedMs });
  const limitMs = recordingLimitMs();
  if (state === "recording" && !maxDurationStopRequested && limitMs && elapsedMs >= limitMs) {
    maxDurationStopRequested = true;
    stopAndTranscribe(recordingSource);
  }
}

// ----- Recording -----

function buildWav() {
  return joinAndEncode(chunks, microphone.sampleRate, 16000);
}

function soundCuesEnabled() {
  return settingsController.get()?.soundCues !== false;
}

function microphoneAttempts() {
  const processing = {
    channelCount: 1,
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
  };
  const microphoneId = settingsController.get()?.microphoneId;
  const attempts = [];
  if (microphoneId && microphoneId !== "default") {
    attempts.push({ audio: { ...processing, deviceId: { exact: microphoneId } } });
  }
  attempts.push({ audio: processing });
  // The final attempt requests the default input without optional processing,
  // which is broadly compatible.
  attempts.push({ audio: true });
  return attempts;
}

function handleCaptureFrame({ samples, peak, rms = 0 }) {
  if (state !== "recording") return;
  chunks.push(samples);
  if (peak > maxPeak) maxPeak = peak;
  if (peak >= NO_SPEECH_PEAK && rms >= NO_SPEECH_RMS) {
    speechFrameCount += 1;
  }
  // Square-root curve + gain: lifts a normal speaking volume into a lively
  // range instead of only reacting to loud speech, while silence stays low.
  const level = Math.min(1, Math.pow(peak, 0.5) * 2);
  currentLevel = level;
  home.feedVoice(peak);
  stage.setLevel(level);
  const now = Date.now();
  if (now - lastLevelPublish > 80) {
    lastLevelPublish = now;
    publishUiState({
      elapsedMs: now - recordingStartedAt,
      level,
    });
  }
}

// Unplugged or dropped by Bluetooth mid-sentence: what was already said is
// still good, so it is transcribed instead of recording silence.
function handleMicrophoneLost() {
  if (state !== "recording") return;
  microphoneLost = true;
  stopAndTranscribe(recordingSource);
}

// Ctrl+Win was pressed and may become a dictation: open the microphone now.
function prepareRecording() {
  if (!RESTING_STATES.includes(state) || meetingControls.blocksDictation) return;
  microphone.prepare(microphoneAttempts());
  home.setKeysPressed(true);
}

// A new dictation, spoken or tried again: nothing of the previous one is left.
function beginRun(source) {
  dictationGeneration += 1;
  activeRunId = window.crypto.randomUUID();
  recordingSource = source;
  transcriptionStarted = false;
  deliveryCommitted = false;
  failedSpeech = null;
  // Left over from a start that failed, it would end this recording by itself.
  pendingShortcutStop = false;
  microphoneLost = false;
  dictationOptions = settingsController.getDictationOptions();
  return { generation: dictationGeneration, runId: activeRunId };
}

async function startRecording(source = "manual") {
  const { generation } = beginRun(source);
  try {
    maxDurationStopRequested = false;
    maxPeak = 0;
    speechFrameCount = 0;
    home.setElapsed(0);
    setStatus("requesting", "Solicitando acesso ao microfone…");
    const preroll = await microphone.start(
      microphoneAttempts(),
      () => generation === dictationGeneration,
    );
    if (!preroll) return;

    chunks = [];
    recordingStartedAt = Date.now();
    currentLevel = 0;
    showEscHint = takeEscHint();
    timerInterval = window.setInterval(updateTimer, 250);
    setStatus("recording", "Ouvindo…");
    // What the microphone heard between the key press and now.
    for (const frame of preroll) handleCaptureFrame(frame);
    if (soundCuesEnabled()) playStartCue();
    reportDictationEvent({
      type: "started",
      source: recordingSource,
    });
    if (pendingShortcutStop) {
      pendingShortcutStop = false;
      await stopAndTranscribe("shortcut");
    }
  } catch (error) {
    if (generation !== dictationGeneration) return;
    await stopAudioGraph();
    if (generation !== dictationGeneration) return;
    const microphoneMessage =
      error?.name === "NotAllowedError"
        ? "A permissão foi bloqueada. Abra Configurações do Windows > Privacidade e segurança > Microfone e permita o Local Flow."
        : error?.name === "NotFoundError"
          ? "Nenhum microfone foi encontrado pelo Windows."
          : error?.message || "não foi possível iniciar a fonte de áudio";
    setStatus(
      "error",
      `Não foi possível acessar o microfone: ${microphoneMessage}`,
    );
    reportDictationEvent({
      type: "error",
      source: recordingSource,
      message: error?.message,
    });
  }
}

async function stopAudioGraph() {
  window.clearInterval(timerInterval);
  microphone.stop();
}

async function cancelRecording(reason = "cancelled", acceptedByMain = false) {
  if (!CANCELLABLE_STATES.includes(state)) return false;
  if (deliveryCommitted) return false;
  const generation = dictationGeneration;
  const wasProcessing = state === "processing" || state === "revising";
  if (state === "recording" && soundCuesEnabled()) playStopCue();
  if (wasProcessing && transcriptionStarted && !acceptedByMain) {
    if (cancelRequestPending) return false;
    cancelRequestPending = true;
    let cancellation;
    try {
      cancellation = await window.localFlow.cancelTranscription(activeRunId);
    } catch (error) {
      if (generation === dictationGeneration && isBusyState(state)) {
        setStatus(state, `Não foi possível cancelar: ${error.message}`);
      }
      return false;
    } finally {
      cancelRequestPending = false;
    }
    if (generation !== dictationGeneration) return true;
    if (!["processing", "revising"].includes(state)) return true;
    if (!cancellation?.accepted) {
      if (cancellation?.reason === "already-delivering" && isBusyState(state)) {
        deliveryCommitted = true;
        setStatus(state, "Finalizando a colagem…");
      }
      return false;
    }
  }
  if (generation !== dictationGeneration) return true;
  dictationGeneration += 1;
  transcriptionStarted = false;
  pendingShortcutStop = false;
  maxDurationStopRequested = false;
  // Invalidate the run before waiting for AudioContext.close(). A stop or a
  // late model result must not turn a cancelled dictation into a paste.
  setStatus("discarding", wasProcessing ? "Cancelando ditado…" : "Descartando gravação…");
  try {
    if (!wasProcessing) await stopAudioGraph();
  } finally {
    chunks = [];
    home.steps.clear();
    setStatus("idle", wasProcessing ? "Ditado cancelado." : "Gravação descartada.");
    reportDictationEvent({
      type: "cancelled",
      source: reason,
    });
  }
  return true;
}

// ----- From speech to text -----

async function stopAndTranscribe(source = recordingSource) {
  const generation = dictationGeneration;
  const runId = activeRunId;
  if (state !== "recording") {
    // Nothing to stop (the start was dropped, or a previous run is still
    // settling). Tell main so a shortcut-driven session doesn't stay wedged.
    if (source === "shortcut") {
      reportDictationEvent({ type: "cancelled", source });
    }
    return;
  }
  // A second stop while the first one is still collecting the last words.
  if (stoppingRunId === runId) return;
  stoppingRunId = runId;
  await microphone.drain();
  if (stoppingRunId === runId) stoppingRunId = null;
  if (generation !== dictationGeneration || state !== "recording") return;
  const speechMs = Date.now() - recordingStartedAt;
  // Only now, or the cue itself would be the end of the recording.
  if (soundCuesEnabled()) playStopCue();
  // Fast no-speech check: if the recording never crossed the speech threshold,
  // skip the whole transcription (model load + inference) and answer instantly
  // instead of making the user wait through a "loading" cycle for silence.
  if (maxPeak < NO_SPEECH_PEAK || speechFrameCount < MIN_SPEECH_FRAMES) {
    await stopAudioGraph();
    if (generation !== dictationGeneration) return;
    chunks = [];
    maxDurationStopRequested = false;
    setStatus("idle", microphoneLost
      ? "O microfone desconectou antes de captar fala."
      : "Nada detectado. Fale algo.");
    reportDictationEvent({
      type: "cancelled",
      source,
      reason: "no-speech",
    });
    return;
  }
  showSteps(speechMs);
  setStatus("processing", "Preparando o áudio…");
  const wav = buildWav();
  await stopAudioGraph();
  if (generation !== dictationGeneration) return;
  chunks = [];

  if (wav.byteLength <= 44) {
    home.steps.fail();
    setStatus("error", "Nenhum áudio foi capturado.");
    reportDictationEvent({
      type: "error",
      source,
      message: "Nenhum áudio foi capturado.",
    });
    return;
  }
  await transcribeSpeech({ wav, speechMs, microphoneLost }, { source, generation, runId });
}

function showSteps(speechMs) {
  const { revisionEnabled, revisionMode } = dictationOptions;
  home.steps.begin({ speechMs, revise: revisionEnabled && revisionMode !== "literal" });
}

async function transcribeSpeech(speech, { source, generation, runId }) {
  const isStale = () => generation !== dictationGeneration || runId !== activeRunId;
  try {
    setStatus("processing", speech.microphoneLost
      ? "O microfone desconectou. Transcrevendo o que foi gravado…"
      : "Transcrevendo localmente…");
    transcriptionStarted = true;
    const result = await window.localFlow.transcribe({
      runId,
      audio: speech.wav,
      ...dictationOptions,
    });
    if (isStale()) return;
    transcriptionStarted = false;
    const delivery = describeDelivery(result);
    lastTranscription.show({
      id: result.historyId,
      text: result.text,
      originalText: result.originalText,
      at: Date.now(),
    }, [
      delivery.note,
      result.revision?.fallback && "Revisão não aplicada; texto original mantido.",
      speech.microphoneLost && "O microfone desconectou no meio; confira o final.",
    ].filter(Boolean).join(" "));
    historyController.load().catch(() => {});
    showUsage().catch(() => {});
    deliveryNeedsManualPaste = delivery.manualPaste;
    if (delivery.state === "error") home.steps.fail();
    else home.steps.finish(result.autoPasted ? "enviado" : "copiado");
    setStatus(delivery.state, delivery.message, delivery.capsuleMessage);
    reportDictationEvent({
      type: "completed",
      source,
      autoPasted: result.autoPasted,
    });
  } catch (error) {
    if (isStale()) return;
    transcriptionStarted = false;
    if (
      error?.name === "AbortError" ||
      error?.code === "ABORT_ERR" ||
      /\b(?:AbortError|ABORT_ERR)\b/.test(String(error?.message || error))
    ) {
      home.steps.clear();
      setStatus("idle", "Ditado cancelado.");
      reportDictationEvent({ type: "cancelled", source });
      return;
    }
    const message = ipcErrorMessage(error);
    failedSpeech = speech;
    home.steps.fail();
    setStatus("error", `Falha na transcrição: ${message}`);
    reportDictationEvent({
      type: "error",
      source,
      message,
    });
  }
}

// The same speech again, with the settings as they are now: what failed may
// have been the model that was chosen. There is no field waiting for the text
// anymore, so main copies it.
async function retryTranscription() {
  const speech = failedSpeech;
  if (!speech || retryButton.disabled) return;
  const run = beginRun("manual");
  showSteps(speech.speechMs);
  await transcribeSpeech(speech, { source: "manual", ...run });
}

window.localFlow.onTranscriptionProgress((progress) => {
  // Only advance a run that is already in flight, and only forwards
  // (transcribing → revising) so a late event can never rewind the capsule.
  if (
    !transcriptionStarted ||
    !activeRunId ||
    progress?.runId !== activeRunId ||
    !["processing", "revising"].includes(state)
  ) return;
  home.steps.advance(progress.stage);
  if (progress.stage === "delivering") {
    deliveryCommitted = true;
    setStatus("processing", "Finalizando a colagem…");
  } else if (progress.stage === "revising") {
    setStatus(
      "revising",
      progress.mode === "fast"
        ? "Aplicando limpeza rápida…"
        : progress.mode === "light"
          ? "Aplicando limpeza leve…"
          : "Revisando com o Ollama local…",
    );
  }
});

// ----- Orders for the dictation -----

recordButton.addEventListener("click", () => startRecording("manual"));
stopButton.addEventListener("click", () => stopAndTranscribe(recordingSource));
retryButton.addEventListener("click", retryTranscription);
discardRecordingButton.addEventListener("click", () => {
  cancelRecording("manual");
});
window.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || event.repeat || deliveryCommitted) return;
  if (!CANCELLABLE_STATES.includes(state)) return;
  event.preventDefault();
  event.stopPropagation();
  cancelRecording("escape");
}, true);

window.localFlow.onDictationCommand(async (command) => {
  if (command?.action === "prepare") {
    prepareRecording();
    return;
  }
  // The keys went up again, or the dictation they asked for begins.
  home.setKeysPressed(false);
  if (command?.action === "release") {
    microphone.release();
    return;
  }
  if (command?.action === "start") {
    if (canTranscribe && RESTING_STATES.includes(state)) {
      await startRecording("shortcut");
    } else if (state !== "recording" && state !== "requesting") {
      // Busy with something we can't interrupt (e.g. a transcription), or no
      // model to dictate with. Let main reset so its state machine doesn't
      // drift away from ours, and take the capsule out of the "recording" it
      // shows as soon as the key is pressed.
      reportDictationEvent({
        type: "cancelled",
        source: "shortcut",
      });
      publishUiState(state === "setup-required"
        ? { state: "error", message: "Baixe um modelo de voz" }
        : {});
    }
    return;
  }
  if (command?.action === "stop") {
    if (state === "recording") {
      await stopAndTranscribe("shortcut");
    } else if (state === "requesting") {
      pendingShortcutStop = true;
    } else {
      // A stop arrived but there's nothing to stop. Acknowledge so main can
      // release the shortcut instead of staying stuck waiting for a result.
      reportDictationEvent({
        type: "cancelled",
        source: "shortcut",
      });
    }
    return;
  }
  if (command?.action === "cancel") {
    if (command.runId && command.runId !== activeRunId) return;
    await cancelRecording(command.source, true);
  }
});

// ----- Shortcuts shown on the page -----

// Ctrl+Win is watched by a Windows helper that can stop answering; the other
// shortcut is registered by Electron and works on its own.
let nativeHotkey = { enabled: false, status: "starting", display: "Ctrl + Win" };
let dictationShortcut = { accelerator: "", display: "", registered: false, error: null };

function showDictationShortcut() {
  const { registered, display, error } = dictationShortcut;
  if (nativeHotkey.enabled && nativeHotkey.status !== "unavailable") {
    const ready = nativeHotkey.status === "ready";
    home.setShortcut({
      keys: nativeHotkey.display,
      description: "Toque duas vezes para fixar a gravação ou segure para ditar." +
        (registered ? ` Alternativa: ${display}.` : ""),
      status: ready ? "Ativo" : "Iniciando…",
      ready,
    });
    return;
  }
  home.setShortcut({
    keys: display,
    description: error ||
      (nativeHotkey.enabled ? `O ${nativeHotkey.display} não está respondendo. Use este. ` : "") +
      "Pressione uma vez para iniciar e novamente para transcrever.",
    status: registered ? "Ativo" : "Indisponível",
    ready: registered,
    failed: !registered,
  });
}

// After a save, so a shortcut Windows refused never shows up as the active one.
function showShortcuts(settings) {
  if (settings.shortcut !== dictationShortcut.accelerator) {
    dictationShortcut = {
      accelerator: settings.shortcut,
      display: settings.shortcutDisplay,
      registered: true,
      error: null,
    };
  }
  document.querySelector("#meetingShortcutHint").textContent = settings.meetingShortcutDisplay;
  showDictationShortcut();
}

window.localFlow.onHotkeyStatus((status) => {
  nativeHotkey = {
    enabled: status.enabled,
    display: status.display,
    status: status.ready ? "ready" : "unavailable",
  };
  showDictationShortcut();
});

// ----- Models -----

function applyProfileAvailability(profiles) {
  if (!profiles) return;
  availableProfiles = profiles;
  availableProfileCount = settingsController.applyProfileAvailability(profiles);
  modelsNavAlert.hidden = availableProfileCount > 0;
  if (availableProfileCount > 0 && state === "setup-required") {
    setStatus("idle", "Pronto para gravar.");
  }
  // Until the settings are read, the selects show models nobody chose.
  if (!settingsController.get()) return;
  showActiveModel();
  syncMeetingModel();
}

// "Usar este" on the Modelos page goes through the same select as Settings, so
// saving, the sidebar and the "Em uso" badge all follow.
function useModel(profile) {
  const option = [...profileSelect.options].find((item) => item.value === profile);
  if (!option || option.disabled || isBusyState(state)) return;
  profileSelect.value = profile;
  profileSelect.dispatchEvent(new Event("change"));
}

// As main found it on the disk: whoever did not update still runs Parakeet v3.
function modelName(profile) {
  return shortModelName(availableProfiles[profile]?.name || "");
}

function showActiveModel() {
  statModel.textContent = availableProfileCount ? modelName(profileSelect.value) : "nenhum instalado";
  setupController.setActiveProfile(profileSelect.value);
}

profileSelect.addEventListener("change", () => {
  publishUiState();
  showActiveModel();
});

// ----- Meetings -----

function showMeeting() {
  meetingsNavLive.hidden = meetingControls.phase !== "recording";
  syncButtons();
  home.show({ meeting: meetingControls.phase });
}

function showMeetingTime(elapsedMs) {
  meetingsNavTime.textContent = formatClock(elapsedMs);
  // A dictation has its own clock on the screen.
  if (!isBusyState(state)) home.setElapsed(elapsedMs);
}

// Reuniões shows which models the next meeting will use, so a Small left on by
// accident is visible before recording.
function syncMeetingModel() {
  meetingControls.setModelReady(availableProfiles[meetingProfileSelect.value]?.available === true);
  const voice = modelName(meetingProfileSelect.value) || "um modelo a escolher";
  const summary = meetingSummaryModelSelect.value;
  const summaryText = summary === "auto" ? "resumo no melhor modelo instalado" : `resumo com ${summary}`;
  document.querySelector("#meetingModelHint").textContent =
    `Transcrição com ${voice}, ${summary ? summaryText : "sem resumo"}`;
}

meetingProfileSelect.addEventListener("change", syncMeetingModel);
meetingSummaryModelSelect.addEventListener("change", syncMeetingModel);
window.localFlow.onMeetingProgress((update) => meetingsController.showProgress(update));

// ----- The day -----

// The app stays in the tray for days: "Hoje" becomes "Ontem" and the week moves
// on, even without a dictation.
let today = dayKey(Date.now());

function followTheDay() {
  const day = dayKey(Date.now());
  if (day === today) return;
  today = day;
  lastTranscription.refreshDay();
  historyController.refreshDay();
  meetingsController.refresh().catch(() => {});
  showUsage().catch(() => {});
}
window.setInterval(followTheDay, DAY_CHECK_MS);
// The timers stop while the computer sleeps.
window.localFlow.onWindowState(({ visible }) => {
  if (visible) followTheDay();
});

// ----- Getting around -----

function openMeetingSettings() {
  pages.open("settings", { focusTitle: false });
  settingsTabs.open("settingsMeetings", { focus: true });
}

for (const [selector, action] of [
  ["#activeModelButton", () => pages.open("models")],
  ["#heroSetupButton", () => pages.open("models")],
  ["#heroMeetingOpen", () => pages.open("meetings")],
  ["#meetingSettingsLink", openMeetingSettings],
  ["#meetingModelLink", openMeetingSettings],
]) document.querySelector(selector).addEventListener("click", action);
heroMeetingStop.addEventListener("click", () => meetingControls.toggle("stop"));

// Ctrl+1..5, Ctrl+, and Ctrl+F inside the dashboard.
window.addEventListener("keydown", (event) => {
  const action = panelShortcut(event, pages.current);
  if (!action) return;
  event.preventDefault();
  pages.open(action.page);
  if (action.focus) document.querySelector(action.focus)?.focus();
});
window.localFlow.onNavigate((page) => pages.open(page));

window.localFlow.onRevisionEnabledChanged((enabled) => {
  settingsController.applyRevisionEnabled(enabled);
});
window.localFlow.onRevisionModeChanged((mode) => {
  settingsController.applyRevisionMode(mode);
});

// What main had to recover while opening (a damaged file set aside, settings
// that could not be read), in sentences ready to show.
function showNotices(notices) {
  if (!notices?.length) return;
  appNotice.querySelector("p").textContent = notices.join(" ");
  appNotice.hidden = false;
}
document.querySelector("#appNotice button").addEventListener("click", () => {
  appNotice.hidden = true;
  pages.focusTitle();
});

// ----- Opening -----

// Counted by the main process as each dictation ends: the history only keeps
// the last 200 and can be cleared, so adding it up would undercount.
async function showUsage() {
  week.show(await window.localFlow.getUsageSummary());
}

async function initialize() {
  // A model chosen before the saved choice is known would not be kept. The
  // settings form waits for the same reason: it starts inert in the page.
  setupController.setDisabled(true);
  try {
    // Each of these waits for Ollama, so they wait together.
    const [runtime] = await Promise.all([
      window.localFlow.inspectRuntime(),
      setupController.refresh(),
    ]);
    showNotices(runtime.notices);
    try {
      lastTranscription.show(await window.localFlow.getLastTranscription());
      await historyController.load();
    } catch {
      // The notice above already says the history could not be read; dictation
      // does not depend on it.
    }
    showUsage().catch(() => {});
    canTranscribe = Boolean(runtime.whisperAvailable || runtime.parakeetAvailable);
    applyProfileAvailability(runtime.profiles);

    await settingsController.initialize(
      runtime.settings,
      runtime.revision,
    );
    settingsBody.inert = false;
    // Settings can restore a profile after the first readiness pass. Apply the
    // model constraints again so an unavailable saved profile is never used.
    applyProfileAvailability(runtime.profiles);
    showActiveModel();
    dictationShortcut = runtime.shortcut;
    // A status that already arrived is newer than this snapshot.
    if (nativeHotkey.status === "starting") {
      nativeHotkey = {
        enabled: Boolean(runtime.hotkey?.enabled),
        display: runtime.hotkey?.display || nativeHotkey.display,
        status: runtime.hotkey?.ready ? "ready" : "starting",
      };
    }
    showShortcuts(runtime.settings);

    if (!canTranscribe) {
      setStatus(
        "error",
        "Falta a parte do aplicativo que transforma a voz em texto. Reinstale o Local Flow.",
      );
    } else if (availableProfileCount === 0) {
      pages.open("models");
      setStatus(
        "setup-required",
        "Baixe um modelo de voz para começar. É uma vez só: depois tudo funciona sem internet.",
      );
    } else {
      setStatus("idle", "Pronto para gravar.");
      microphone.warmUp();
    }
    if (
      new URLSearchParams(window.location.search).get("selfTest") ===
      "microphone"
    ) {
      await runMicrophoneSelfTest();
    }
  } catch (error) {
    setStatus("error", `Falha ao iniciar: ${ipcErrorMessage(error)}`);
  }
}

async function runMicrophoneSelfTest() {
  try {
    await startRecording();
    if (state !== "recording") {
      throw new Error(statusMessage);
    }
    await new Promise((resolve) => setTimeout(resolve, 1200));
    const wav = buildWav();
    await stopAudioGraph();
    await window.localFlow.reportSelfTest({
      wavBytes: wav.byteLength,
      chunks: chunks.length,
      inputSampleRate: microphone.sampleRate,
    });
  } catch (error) {
    await window.localFlow.reportSelfTest({
      error: error.message,
    });
  }
}

window.addEventListener("beforeunload", () => {
  microphone.stop();
});

initialize();
