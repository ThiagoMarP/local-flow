import { joinAndEncode } from "./audio.js";
import { createMicrophone } from "./microphone.js";
import { playStartCue, playStopCue } from "./sound-cues.js";
import { createSettingsController } from "./settings-controller.js";
import { createSetupController } from "./setup-controller.js";
import {
  isMeetingCapturing,
  meetingStartedAt,
  startMeetingCapture,
  stopMeetingCapture,
} from "./meeting-recorder.js";
import { createMeetingsController } from "./meetings-controller.js";
import { describeDelivery } from "./delivery.js";
import { ipcErrorMessage } from "./ipc-error.js";
import { recordingHint } from "./recording-hint.js";
import { formatTimeSaved, timeSavedMinutes } from "./stats.js";
import { panelShortcut } from "./panel-shortcuts.js";

const recordButton = document.querySelector("#recordButton");
const stopButton = document.querySelector("#stopButton");
const discardRecordingButton = document.querySelector("#discardRecordingButton");
const meetingStartButton = document.querySelector("#meetingStartButton");
const meetingStopButton = document.querySelector("#meetingStopButton");
const meetingStatusElement = document.querySelector("#meetingStatus");
const meetingTimerElement = document.querySelector("#meetingTimer");
const meetingShortcutHint = document.querySelector("#meetingShortcutHint");
const profileSelect = document.querySelector("#profileSelect");
const vocabularyInput = document.querySelector("#vocabularyInput");
const statusElement = document.querySelector("#status");
const timerElement = document.querySelector("#timer");
const meterFill = document.querySelector("#meterFill");
const lastMessageText = document.querySelector("#lastMessageText");
const lastMessageMeta = document.querySelector("#lastMessageMeta");
const copyLastButton = document.querySelector("#copyLastButton");
const copyLastOriginalButton = document.querySelector("#copyLastOriginalButton");
const lastMessagePanel = document.querySelector(".last-message-panel");
const historyList = document.querySelector("#historyList");
const historyCount = document.querySelector("#historyCount");
const historyClearButton = document.querySelector("#historyClearButton");
const historySearch = document.querySelector("#historySearch");
const statTotal = document.querySelector("#statTotal");
const statWords = document.querySelector("#statWords");
const statModel = document.querySelector("#statModel");
const statTimeSaved = document.querySelector("#statTimeSaved");
const navItems = [...document.querySelectorAll(".nav-item")];
const pages = [...document.querySelectorAll(".page")];
const modelsNavAlert = document.querySelector("#modelsNavAlert");
const meetingsController = createMeetingsController({
  listEl: document.querySelector("#meetingsList"),
  countEl: document.querySelector("#meetingsCount"),
  searchEl: document.querySelector("#meetingsSearch"),
});
const shortcutKey = document.querySelector("#shortcutKey");
const shortcutStatus = document.querySelector("#shortcutStatus");
const shortcutDescription = document.querySelector(
  "#shortcutDescription",
);
const microphoneSelect = document.querySelector("#microphoneSelect");
const shortcutSelect = document.querySelector("#shortcutSelect");
const meetingShortcutSelect = document.querySelector(
  "#meetingShortcutSelect",
);
const repasteShortcutSelect = document.querySelector(
  "#repasteShortcutSelect",
);
const meetingCaptureModeSelect = document.querySelector(
  "#meetingCaptureModeSelect",
);
const meetingProfileSelect = document.querySelector(
  "#meetingProfileSelect",
);
const meetingSummaryModelSelect = document.querySelector(
  "#meetingSummaryModelSelect",
);
const maxDurationSelect = document.querySelector("#maxDurationSelect");
const revisionEnabledInput = document.querySelector("#revisionEnabledInput");
const revisionModeSelect = document.querySelector(
  "#revisionModeSelect",
);
const revisionModelSelect = document.querySelector(
  "#revisionModelSelect",
);
const ollamaStatus = document.querySelector("#ollamaStatus");
const writingProfileSelect = document.querySelector(
  "#writingProfileSelect",
);
const replacementRulesTable = document.querySelector(
  "#replacementRulesTable",
);
const snippetRulesTable = document.querySelector(
  "#snippetRulesTable",
);
const autoPasteInput = document.querySelector("#autoPasteInput");
const restoreClipboardInput = document.querySelector(
  "#restoreClipboardInput",
);
const soundCuesInput = document.querySelector("#soundCuesInput");
const launchAtLoginInput = document.querySelector(
  "#launchAtLoginInput",
);
const startMinimizedInput = document.querySelector(
  "#startMinimizedInput",
);
const settingsSaveStatus = document.querySelector(
  "#settingsSaveStatus",
);
const appNotice = document.querySelector("#appNotice");
const appNoticeText = document.querySelector("#appNotice p");
const appNoticeButton = document.querySelector("#appNotice button");
const settingsController = createSettingsController({
  profileSelect,
  vocabularyInput,
  microphoneSelect,
  shortcutSelect,
  meetingShortcutSelect,
  repasteShortcutSelect,
  meetingCaptureModeSelect,
  meetingProfileSelect,
  meetingSummaryModelSelect,
  maxDurationSelect,
  revisionEnabledInput,
  revisionModeSelect,
  revisionModelSelect,
  writingProfileSelect,
  replacementRulesTable,
  snippetRulesTable,
  ruleTestInput: document.querySelector("#ruleTestInput"),
  ruleTestOutput: document.querySelector("#ruleTestOutput"),
  autoPasteInput,
  restoreClipboardInput,
  soundCuesInput,
  launchAtLoginInput,
  startMinimizedInput,
  shortcutKey,
  shortcutStatus,
  settingsSaveStatus,
  ollamaStatus,
  onSettingsSaved: showShortcuts,
});

// False when the app shipped without any speech engine: nothing can be dictated
// and only a reinstall fixes it.
let canTranscribe = true;
let availableProfileCount = 0;
let availableProfiles = {};
let meetingProfileAvailable = false;

function syncMeetingModelAvailability() {
  meetingProfileAvailable =
    availableProfiles[meetingProfileSelect.value]?.available === true;
  if (!meetingProfileAvailable && ["idle", "error", "setup-required"].includes(meetingPhase)) {
    setMeetingStatus(
      "setup-required",
      "Instale em Modelos o modelo escolhido para reuniões.",
    );
  } else if (meetingProfileAvailable && meetingPhase === "setup-required") {
    setMeetingStatus("idle", "Pronto para gravar.");
  } else {
    setMeetingStatus(meetingPhase, meetingStatusElement.textContent);
  }
}

function applyProfileAvailability(profiles) {
  if (!profiles) return;
  availableProfiles = profiles;
  availableProfileCount = settingsController.applyProfileAvailability(profiles);
  modelsNavAlert.hidden = availableProfileCount > 0;
  if (availableProfileCount > 0 && state === "setup-required") {
    setStatus("idle", "Pronto para gravar.");
  }
  syncMeetingModelAvailability();
}

const setupController = createSetupController({
  summaryStatus: document.querySelector("#setupSummaryStatus"),
  whisperEngineStatus: document.querySelector("#whisperEngineStatus"),
  modelsDirPath: document.querySelector("#modelsDirPath"),
  modelList: document.querySelector("#modelList"),
  onModelsChanged: applyProfileAvailability,
  onSetupRequired: () => showPage("models"),
  onUseModel: useModel,
});

// "Usar este" on the Modelos page goes through the same select as Settings, so
// saving, the Início summary and the "Em uso" badge all follow.
function useModel(profile) {
  const option = [...profileSelect.options].find((item) => item.value === profile);
  if (!option || option.disabled || isBusyState(state)) return;
  profileSelect.value = profile;
  profileSelect.dispatchEvent(new Event("change"));
}

const microphone = createMicrophone({
  onFrame: handleCaptureFrame,
  onLost: handleMicrophoneLost,
});
let chunks = [];
let recordingStartedAt = 0;
let timerInterval;
let state = "booting";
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
// Last microphone level, so the 250 ms timer publish does not drop the capsule
// bars to zero between level samples.
let currentLevel = 0;
let showEscHint = false;
const ESC_HINT_KEY = "localFlow.escHintsShown";
const ESC_HINT_RECORDINGS = 20;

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

function reportDictationEvent(event) {
  window.localFlow.reportDictationEvent({ runId: activeRunId, ...event });
}
let maxPeak = 0;
let speechFrameCount = 0;
let meetingPhase = "idle";
let meetingTogglePending = false;
// Require sustained energy instead of trusting one peak: a click or automatic
// gain spike must not send an otherwise empty recording to Whisper and Ollama.
const NO_SPEECH_PEAK = 0.02;
const NO_SPEECH_RMS = 0.004;
const MIN_SPEECH_FRAMES = 5;

function capsuleState(nextState) {
  // While the mic is opening we already show the recording wave (not a
  // spinner), so the idle line → wave transition stays fluid with no flash.
  if (nextState === "requesting") return "recording";
  if (
    [
      "idle",
      "recording",
      "processing",
      "revising",
      "success",
      "error",
    ].includes(nextState)
  ) {
    return nextState;
  }
  return "idle";
}

// Recording and both post-recording stages lock the same controls: changing the
// model or vocabulary mid-flight would not affect the run already in progress.
function isBusyState(value) {
  return (
    value === "requesting" ||
    value === "recording" ||
    value === "discarding" ||
    value === "processing" ||
    value === "revising"
  );
}

function publishUiState(overrides = {}) {
  const manualPaste = state === "success" && deliveryNeedsManualPaste;
  deliveryNeedsManualPaste = false;
  const recording = state === "recording";
  const payload = {
    source: "dictation",
    state: capsuleState(state),
    message: statusElement.textContent,
    profile: profileSelect.value,
    runId: activeRunId,
    elapsedMs: recording ? Date.now() - recordingStartedAt : 0,
    level: recording ? currentLevel : 0,
    manualPaste,
    ...overrides,
  };
  if (recording) {
    Object.assign(payload, recordingHint({
      elapsedMs: payload.elapsedMs,
      limitMs: (settingsController.get()?.maxRecordingSeconds || 0) * 1000,
      heardSound: maxPeak >= NO_SPEECH_PEAK,
      showEscHint,
    }));
  }
  // Main tracks dictation independently and preserves the meeting capsule
  // while a meeting is being captured.
  window.localFlow.updateUiState(payload);
}

// `capsule` replaces fields of what the capsule gets, when its few words must
// differ from the panel's sentence.
function setStatus(nextState, message, capsule) {
  state = nextState;
  statusElement.textContent = message;
  const isIdle =
    state === "idle" || state === "success" || state === "error";
  const busy = isBusyState(state);
  recordButton.disabled = !isIdle || !canTranscribe || isMeetingCapturing();
  stopButton.disabled = state !== "recording";
  discardRecordingButton.disabled = deliveryCommitted || ![
    "requesting",
    "recording",
    "processing",
    "revising",
  ].includes(state);
  settingsController.setDisabled(busy);
  setupController.setDisabled(busy);
  setMeetingStatus(meetingPhase, meetingStatusElement.textContent);
  publishUiState(capsule);
}

function setMeetingStatus(nextPhase, message) {
  meetingPhase = nextPhase;
  meetingStatusElement.textContent = message;
  meetingStartButton.disabled =
    meetingTogglePending ||
    !meetingProfileAvailable ||
    !["idle", "processing", "error"].includes(nextPhase) ||
    state === "recording" ||
    state === "requesting";
  meetingStopButton.disabled =
    meetingTogglePending || nextPhase !== "recording";
  recordButton.disabled =
    meetingTogglePending ||
    !canTranscribe ||
    ["starting", "recording", "stopping"].includes(nextPhase) ||
    isMeetingCapturing() ||
    !["idle", "success", "error"].includes(state);
}

function formatTimestamp(at) {
  if (!at) return "";
  try {
    return new Date(at).toLocaleString("pt-BR", {
      dateStyle: "short",
      timeStyle: "short",
    });
  } catch {
    return "";
  }
}

let lastMessageRestMeta = "Nenhuma transcrição ainda.";
let copyFeedbackTimer;
let lastOriginalText = null;
let lastMessageId = null;

function setLastMessage(record) {
  lastMessageId = record?.id || null;
  window.clearTimeout(copyFeedbackTimer);
  if (!record?.text) {
    lastMessageText.value = "";
    lastOriginalText = null;
    copyLastOriginalButton.hidden = true;
    lastMessageRestMeta = "Nenhuma transcrição ainda.";
    lastMessageMeta.textContent = lastMessageRestMeta;
    copyLastButton.disabled = true;
    return;
  }
  lastMessageText.value = record.correctedText || record.text;
  lastOriginalText = record.originalText && record.originalText !== record.text
    ? record.originalText
    : null;
  copyLastOriginalButton.hidden = !lastOriginalText;
  copyLastButton.disabled = false;
  const stamp = formatTimestamp(record.at);
  lastMessageRestMeta = stamp
    ? `Gravado em ${stamp}`
    : "Última transcrição.";
  lastMessageMeta.textContent = lastMessageRestMeta;
}

function setLastMessageDelivery(note) {
  if (!note) return;
  lastMessageRestMeta = `${lastMessageRestMeta} · ${note}`;
  lastMessageMeta.textContent = lastMessageRestMeta;
}

// Clicking anywhere on the card copies the last message, so a quick Ctrl+V
// pastes it — the button is just a visible affordance for the same action.
async function copyLastMessage() {
  if (!lastMessageText.value) return;
  await window.localFlow.copyText(lastMessageText.value);
  lastMessageMeta.textContent = "Copiado. É só dar Ctrl + V.";
  window.clearTimeout(copyFeedbackTimer);
  copyFeedbackTimer = window.setTimeout(() => {
    lastMessageMeta.textContent = lastMessageRestMeta;
  }, 1800);
}

function formatDuration(milliseconds) {
  const totalSeconds = Math.floor(milliseconds / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

function updateTimer() {
  const elapsedMs = Date.now() - recordingStartedAt;
  timerElement.textContent = formatDuration(elapsedMs);
  publishUiState({ elapsedMs });
  if (
    state === "recording" &&
    !maxDurationStopRequested &&
    settingsController.get()?.maxRecordingSeconds &&
    elapsedMs >= settingsController.get().maxRecordingSeconds * 1000
  ) {
    maxDurationStopRequested = true;
    stopAndTranscribe(recordingSource);
  }
}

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
  meterFill.style.width = `${Math.min(100, 4 + level * 96)}%`;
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
  if (!["idle", "success", "error"].includes(state) || isMeetingCapturing()) return;
  microphone.prepare(microphoneAttempts());
}

async function startRecording(source = "manual") {
  const generation = ++dictationGeneration;
  const runId = window.crypto.randomUUID();
  activeRunId = runId;
  transcriptionStarted = false;
  deliveryCommitted = false;
  // Left over from a start that failed, it would end this recording by itself.
  pendingShortcutStop = false;
  microphoneLost = false;
  dictationOptions = settingsController.getDictationOptions();
  try {
    recordingSource = source;
    maxDurationStopRequested = false;
    maxPeak = 0;
    speechFrameCount = 0;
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
    timerElement.textContent = "00:00";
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
  meterFill.style.width = "0";
}

async function cancelRecording(reason = "cancelled", acceptedByMain = false) {
  if (!["requesting", "recording", "processing", "revising"].includes(state)) {
    return false;
  }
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
    timerElement.textContent = "00:00";
    setStatus("idle", wasProcessing ? "Ditado cancelado." : "Gravação descartada.");
    reportDictationEvent({
      type: "cancelled",
      source: reason,
    });
  }
  return true;
}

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
  setStatus("processing", "Preparando o áudio…");
  const wav = buildWav();
  await stopAudioGraph();
  if (generation !== dictationGeneration) return;

  if (wav.byteLength <= 44) {
    setStatus("error", "Nenhum áudio foi capturado.");
    reportDictationEvent({
      type: "error",
      source,
      message: "Nenhum áudio foi capturado.",
    });
    return;
  }

  try {
    setStatus("processing", microphoneLost
      ? "O microfone desconectou. Transcrevendo o que foi gravado…"
      : "Transcrevendo localmente…");
    transcriptionStarted = true;
    const result = await window.localFlow.transcribe({
      runId,
      audio: wav,
      ...dictationOptions,
    });
    if (generation !== dictationGeneration || runId !== activeRunId) return;
    transcriptionStarted = false;
    setLastMessage({
      id: result.historyId,
      text: result.text,
      originalText: result.originalText !== result.text ? result.originalText : null,
      at: Date.now(),
    });
    loadHistory().catch(() => {});
    const delivery = describeDelivery(result);
    setLastMessageDelivery([
      delivery.note,
      result.revision?.fallback && "Revisão não aplicada; texto original mantido.",
      microphoneLost && "O microfone desconectou no meio; confira o final.",
    ].filter(Boolean).join(" "));
    deliveryNeedsManualPaste = delivery.manualPaste;
    setStatus(delivery.state, delivery.message, delivery.capsule);
    reportDictationEvent({
      type: "completed",
      source,
      autoPasted: result.autoPasted,
    });
  } catch (error) {
    if (generation !== dictationGeneration || runId !== activeRunId) return;
    transcriptionStarted = false;
    if (
      error?.name === "AbortError" ||
      error?.code === "ABORT_ERR" ||
      /\b(?:AbortError|ABORT_ERR)\b/.test(String(error?.message || error))
    ) {
      chunks = [];
      timerElement.textContent = "00:00";
      setStatus("idle", "Ditado cancelado.");
      reportDictationEvent({ type: "cancelled", source });
      return;
    }
    const message = ipcErrorMessage(error);
    setStatus("error", `Falha na transcrição: ${message}`);
    reportDictationEvent({
      type: "error",
      source,
      message,
    });
  } finally {
    if (generation === dictationGeneration) chunks = [];
  }
}

recordButton.addEventListener("click", () => startRecording("manual"));
stopButton.addEventListener("click", () =>
  stopAndTranscribe(recordingSource),
);
discardRecordingButton.addEventListener("click", () => {
  cancelRecording("manual");
});
window.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || event.repeat || deliveryCommitted) return;
  if (!["requesting", "recording", "processing", "revising"].includes(state)) return;
  event.preventDefault();
  event.stopPropagation();
  cancelRecording("escape");
}, true);
lastMessagePanel.addEventListener("click", copyLastMessage);
copyLastOriginalButton.addEventListener("click", async (event) => {
  event.stopPropagation();
  if (!lastOriginalText) return;
  await window.localFlow.copyText(lastOriginalText);
  lastMessageMeta.textContent = "Original copiado. Use Ctrl + V.";
  window.clearTimeout(copyFeedbackTimer);
  copyFeedbackTimer = window.setTimeout(() => {
    lastMessageMeta.textContent = lastMessageRestMeta;
  }, 1800);
});

function historyDayLabel(at) {
  if (!at) return "";
  const date = new Date(at);
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  const sameDay = (a, b) =>
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate();
  if (sameDay(date, today)) return "Hoje";
  if (sameDay(date, yesterday)) return "Ontem";
  return date.toLocaleDateString("pt-BR");
}

function historyDisplayText(item) {
  return item.correctedText || item.text;
}

let openHistoryEditor = null;

function createHistoryEditor(item, textNode, deliveredButton) {
  const editor = document.createElement("section");
  editor.className = "history-editor";
  const label = document.createElement("label");
  label.className = "history-editor-label";
  label.textContent = "Corrigir este ditado";
  const input = document.createElement("textarea");
  input.className = "history-editor-text";
  input.rows = 4;
  input.maxLength = 20000;
  input.value = historyDisplayText(item);
  label.append(input);
  const correctionHint = document.createElement("p");
  correctionHint.className = "history-editor-hint";
  correctionHint.textContent = "A correção altera o histórico. Se o texto já foi colado, copie a versão corrigida e substitua no campo.";

  const actions = document.createElement("div");
  actions.className = "history-editor-actions";
  const saveButton = document.createElement("button");
  saveButton.type = "button";
  saveButton.className = "button secondary tiny";
  saveButton.textContent = "Salvar correção";
  const copyButton = document.createElement("button");
  copyButton.type = "button";
  copyButton.className = "button tiny";
  copyButton.textContent = "Salvar e copiar";
  const closeButton = document.createElement("button");
  closeButton.type = "button";
  closeButton.className = "button secondary tiny";
  closeButton.textContent = "Fechar";
  actions.append(saveButton, copyButton, closeButton);

  const ruleDetails = document.createElement("details");
  ruleDetails.className = "history-rule";
  const ruleSummary = document.createElement("summary");
  ruleSummary.textContent = "Criar regra para próximos ditados (opcional)";
  const ruleHint = document.createElement("p");
  ruleHint.textContent = "Informe só o trecho que costuma sair errado e como ele deve ficar. A regra vale para futuros ditados.";
  const ruleFields = document.createElement("div");
  ruleFields.className = "history-rule-fields";
  const fromLabel = document.createElement("label");
  fromLabel.textContent = "Trecho errado";
  const fromInput = document.createElement("input");
  fromInput.type = "text";
  fromInput.maxLength = 120;
  fromLabel.append(fromInput);
  const toLabel = document.createElement("label");
  toLabel.textContent = "Trecho correto (vazio remove)";
  const toInput = document.createElement("input");
  toInput.type = "text";
  toInput.maxLength = 500;
  toLabel.append(toInput);
  const addRuleButton = document.createElement("button");
  addRuleButton.type = "button";
  addRuleButton.className = "button secondary tiny";
  addRuleButton.textContent = "Adicionar substituição";
  ruleFields.append(fromLabel, toLabel, addRuleButton);
  ruleDetails.append(ruleSummary, ruleHint, ruleFields);

  const feedback = document.createElement("p");
  feedback.className = "history-editor-feedback";
  feedback.setAttribute("role", "status");
  const setFeedback = (message, error = false) => {
    feedback.textContent = message;
    feedback.classList.toggle("error", error);
  };
  async function saveCorrection() {
    saveButton.disabled = true;
    copyButton.disabled = true;
    try {
      const saved = await window.localFlow.saveTranscriptionCorrection(item.id, input.value);
      Object.assign(item, saved);
      textNode.textContent = historyDisplayText(item);
      deliveredButton.hidden = !item.correctedText;
      if (lastMessageId && lastMessageId === item.id) setLastMessage(item);
      setFeedback("Correção salva no histórico.");
      return true;
    } catch (error) {
      setFeedback(error?.message || "Não foi possível salvar a correção.", true);
      return false;
    } finally {
      saveButton.disabled = false;
      copyButton.disabled = false;
    }
  }
  saveButton.addEventListener("click", saveCorrection);
  copyButton.addEventListener("click", async () => {
    if (!(await saveCorrection())) return;
    try {
      await window.localFlow.copyText(historyDisplayText(item));
      setFeedback("Correção salva e copiada.");
    } catch (error) {
      setFeedback(error?.message || "Correção salva, mas não foi possível copiar.", true);
    }
  });
  closeButton.addEventListener("click", () => {
    editor.remove();
    openHistoryEditor = null;
  });
  addRuleButton.addEventListener("click", async () => {
    addRuleButton.disabled = true;
    try {
      await settingsController.addReplacementRule(fromInput.value, toInput.value);
      setFeedback("Regra salva. Será aplicada aos próximos ditados.");
    } catch (error) {
      setFeedback(error?.message || "Não foi possível salvar a regra.", true);
    } finally {
      addRuleButton.disabled = false;
    }
  });
  editor.append(label, correctionHint, actions, ruleDetails, feedback);
  return { editor, input };
}

function renderHistory(items, query = "") {
  openHistoryEditor = null;
  historyCount.textContent = query
    ? `${items.length} de ${allHistory.length}`
    : String(items.length);
  historyList.replaceChildren();
  // "Limpar histórico" erases everything, whatever the search shows.
  historyClearButton.disabled = !allHistory.length;
  if (!items.length) {
    const empty = document.createElement("p");
    empty.className = "history-empty";
    empty.textContent = allHistory.length
      ? "Nenhuma transcrição com esse texto."
      : "Nenhuma transcrição ainda. Dite com o atalho e o texto aparece aqui.";
    historyList.append(empty);
    return;
  }
  let lastDay = null;
  for (const item of items) {
    const day = historyDayLabel(item.at);
    if (day && day !== lastDay) {
      lastDay = day;
      const header = document.createElement("p");
      header.className = "history-day";
      header.textContent = day;
      historyList.append(header);
    }
    const stamp = item.at
      ? new Date(item.at).toLocaleTimeString("pt-BR", {
          hour: "2-digit",
          minute: "2-digit",
        })
      : "";
    const button = document.createElement("button");
    button.type = "button";
    button.className = "history-item";
    button.title = "Clique para copiar a versão atual";
    const text = document.createElement("span");
    text.className = "history-item-text";
    text.textContent = historyDisplayText(item);
    const time = document.createElement("span");
    time.className = "history-item-time";
    time.textContent = stamp;
    button.append(text, time);
    button.addEventListener("click", async () => {
      await window.localFlow.copyText(historyDisplayText(item));
      button.classList.add("copied");
      time.textContent = "copiado!";
      window.setTimeout(() => {
        button.classList.remove("copied");
        time.textContent = stamp;
      }, 1500);
    });
    const row = document.createElement("div");
    row.className = "history-row";
    row.append(button);
    const editButton = document.createElement("button");
    editButton.type = "button";
    editButton.className = "history-secondary-button";
    editButton.textContent = "Editar";
    editButton.addEventListener("click", () => {
      if (openHistoryEditor?.id === item.id) {
        openHistoryEditor.editor.remove();
        openHistoryEditor = null;
        return;
      }
      openHistoryEditor?.editor.remove();
      const { editor, input } = createHistoryEditor(item, text, deliveredButton);
      row.after(editor);
      openHistoryEditor = { id: item.id, editor };
      input.focus();
    });
    row.append(editButton);
    const deliveredButton = document.createElement("button");
    deliveredButton.type = "button";
    deliveredButton.className = "history-secondary-button";
    deliveredButton.textContent = "Copiar inicial";
    deliveredButton.title = "Copiar o texto salvo antes da primeira correção manual";
    deliveredButton.hidden = !item.correctedText;
    deliveredButton.addEventListener("click", async () => {
      await window.localFlow.copyText(item.text);
      deliveredButton.textContent = "Inicial copiado!";
      window.setTimeout(() => { deliveredButton.textContent = "Copiar inicial"; }, 1500);
    });
    row.append(deliveredButton);
    if (item.originalText && item.originalText !== item.text) {
      const originalButton = document.createElement("button");
      originalButton.type = "button";
      originalButton.className = "history-secondary-button";
      originalButton.textContent = "Copiar bruto";
      originalButton.title = "Copiar a transcrição antes da revisão e das substituições";
      originalButton.addEventListener("click", async () => {
        await window.localFlow.copyText(item.originalText);
        originalButton.textContent = "Bruto copiado!";
        window.setTimeout(() => { originalButton.textContent = "Copiar bruto"; }, 1500);
      });
      row.append(originalButton);
    }
    historyList.append(row);
  }
}

let allHistory = [];
let historyLoadGeneration = 0;

function profileLabel(value) {
  return (
    {
      fast: "Small",
      standard: "Medium",
      accurate: "Large V3 Turbo",
      parakeet: "Parakeet v3",
    }[value] || "nenhum"
  );
}

// The dictation model shows by name on Início and is marked "Em uso" on the
// Modelos page.
function showActiveModel() {
  statModel.textContent = profileLabel(profileSelect.value);
  setupController.setActiveProfile(profileSelect.value);
}

// Counted by the main process as each dictation ends: the history only keeps
// the last 200 and can be cleared, so adding it up would undercount.
async function loadUsage() {
  const { week, total } = await window.localFlow.getUsageSummary();
  statTotal.textContent = total.transcriptions.toLocaleString("pt-BR");
  statWords.textContent = week.words.toLocaleString("pt-BR");
  statTimeSaved.textContent = formatTimeSaved(timeSavedMinutes(week.words));
}

function applyHistoryFilter() {
  const query = (historySearch?.value || "").trim().toLowerCase();
  const items = query
    ? allHistory.filter((item) =>
        [historyDisplayText(item), item.text, item.originalText]
          .filter(Boolean)
          .some((text) => text.toLowerCase().includes(query)))
    : allHistory;
  renderHistory(items, query);
}

async function loadHistory() {
  const generation = ++historyLoadGeneration;
  const items = await window.localFlow.getTranscriptionHistory();
  if (generation !== historyLoadGeneration) return null;
  allHistory = Array.isArray(items) ? items : [];
  applyHistoryFilter();
  loadUsage().catch(() => {});
  return allHistory;
}

historySearch?.addEventListener("input", applyHistoryFilter);

// Sidebar navigation: show one page at a time.
function showPage(name) {
  if (name !== "settings") settingsController.closeRevisionPicker();
  for (const item of navItems) {
    item.classList.toggle("active", item.dataset.page === name);
  }
  for (const page of pages) {
    page.hidden = page.dataset.page !== name;
  }
  if (name === "models") showActiveModel();
  // Ollama can have been opened or closed since the last look.
  if (name === "settings") settingsController.refreshOllama().catch(() => {});
  // Recarrega as reuniões ao abrir a página (uma captura pode ter ocorrido).
  if (name === "meetings") meetingsController.refresh().catch(() => {});
}
for (const item of navItems) {
  item.addEventListener("click", () => showPage(item.dataset.page));
}
// Section shortcuts at the top of Settings. Buttons, not #anchors: a hash
// change is a navigation, which main treats as the renderer being interrupted.
for (const button of document.querySelectorAll(".section-nav [data-section]")) {
  button.addEventListener("click", () => {
    document.getElementById(button.dataset.section)
      ?.scrollIntoView({ behavior: "smooth", block: "start" });
  });
}
window.localFlow.onRevisionEnabledChanged((enabled) => {
  settingsController.applyRevisionEnabled(enabled);
});
window.localFlow.onRevisionModeChanged((mode) => {
  settingsController.applyRevisionMode(mode);
});
// Ctrl+1..5, Ctrl+, and Ctrl+F inside the dashboard.
window.addEventListener("keydown", (event) => {
  const currentPage = navItems.find((item) => item.classList.contains("active"))?.dataset.page;
  const action = panelShortcut(event, currentPage);
  if (!action) return;
  event.preventDefault();
  showPage(action.page);
  if (action.focus) document.querySelector(action.focus)?.focus();
});
window.localFlow.onNavigate((page) => {
  if (navItems.some((item) => item.dataset.page === page)) showPage(page);
});

function selectedShortcutLabel(select) {
  return select.selectedOptions[0]?.textContent || "indisponível";
}

// Ctrl+Win is watched by a Windows helper that can stop answering; the other
// shortcut is registered by Electron and works on its own.
let nativeHotkey = { enabled: false, status: "starting", display: "Ctrl + Win" };
let dictationShortcut = { accelerator: "", display: "", registered: false, error: null };

function showDictationShortcut() {
  const usesHotkey = nativeHotkey.enabled && nativeHotkey.status !== "unavailable";
  const { registered, display, error } = dictationShortcut;
  if (usesHotkey) {
    shortcutKey.textContent = nativeHotkey.display;
    shortcutDescription.textContent =
      "Toque duas vezes para fixar a gravação ou segure para ditar." +
      (registered ? ` Alternativa: ${display}.` : "");
    shortcutStatus.textContent = nativeHotkey.status === "ready" ? "Ativo" : "Iniciando…";
    shortcutStatus.classList.toggle("error", false);
    return;
  }
  shortcutKey.textContent = display;
  shortcutDescription.textContent = error ||
    (nativeHotkey.enabled ? `O ${nativeHotkey.display} não está respondendo. Use este. ` : "") +
    "Pressione uma vez para iniciar e novamente para transcrever.";
  shortcutStatus.textContent = registered ? "Ativo" : "Indisponível";
  shortcutStatus.classList.toggle("error", !registered);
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
  meetingShortcutHint.textContent = settings.meetingShortcutDisplay;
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

meetingProfileSelect.addEventListener("change", syncMeetingModelAvailability);
// Reuniões page: which models the next meeting will use, so a Small left on
// by accident is visible before recording.
function showMeetingModels() {
  const hint = document.querySelector("#meetingModelHint");
  if (!hint) return;
  const transcription = selectedShortcutLabel(meetingProfileSelect);
  const summaryModel = meetingSummaryModelSelect.value || "nenhum";
  hint.textContent = `Transcrição: ${transcription} · Resumo: ${summaryModel}`;
}
meetingProfileSelect.addEventListener("change", showMeetingModels);
meetingSummaryModelSelect.addEventListener("change", showMeetingModels);
document.querySelector("#meetingSettingsLink")?.addEventListener("click", () => {
  showPage("settings");
  document.getElementById("settingsMeetings")?.scrollIntoView({ block: "start" });
});

let historyClearArmed = false;
historyClearButton.addEventListener("click", async () => {
  if (!historyClearArmed) {
    historyClearArmed = true;
    historyClearButton.textContent = allHistory.length === 1
      ? "Apagar 1 transcrição?"
      : `Apagar as ${allHistory.length} transcrições?`;
    window.setTimeout(() => {
      historyClearArmed = false;
      historyClearButton.textContent = "Limpar histórico";
    }, 3000);
    return;
  }
  historyClearArmed = false;
  historyClearButton.textContent = "Limpar histórico";
  await window.localFlow.clearTranscriptionHistory();
  setLastMessage(null);
  const remaining = await loadHistory();
  if (!lastMessageId && remaining?.[0]) setLastMessage(remaining[0]);
});
profileSelect.addEventListener("change", () => {
  publishUiState();
  showActiveModel();
});

window.addEventListener("beforeunload", () => {
  microphone.stop();
});

window.localFlow.onDictationCommand(async (command) => {
  if (command?.action === "prepare") {
    prepareRecording();
    return;
  }
  if (command?.action === "release") {
    microphone.release();
    return;
  }
  if (command?.action === "start") {
    if (canTranscribe && ["idle", "success", "error"].includes(state)) {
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

let meetingTimerInterval;
function showMeetingTime() {
  const startedAt = meetingStartedAt();
  if (startedAt) meetingTimerElement.textContent = formatDuration(Date.now() - startedAt);
  else window.clearInterval(meetingTimerInterval);
}

async function runMeetingCommand(command) {
  if (command?.action === "start") {
    setMeetingStatus("starting", "Abrindo as fontes de áudio…");
    meetingTimerElement.textContent = "00:00";
    try {
      await startMeetingCapture({
        microphoneId: settingsController.get()?.microphoneId,
        mode: settingsController.get()?.meetingCaptureMode,
      });
      if (isMeetingCapturing()) {
        setMeetingStatus("recording", "Gravando reunião…");
        window.clearInterval(meetingTimerInterval);
        meetingTimerInterval = window.setInterval(showMeetingTime, 500);
      } else {
        setMeetingStatus("error", "Não foi possível iniciar a reunião.");
      }
    } catch (error) {
      setMeetingStatus(
        "error",
        `Não foi possível iniciar a reunião: ${ipcErrorMessage(error)}`,
      );
    }
  } else if (command?.action === "stop") {
    setMeetingStatus("stopping", "Salvando a gravação…");
    try {
      const saved = await stopMeetingCapture();
      if (saved) {
        if (saved.chunkCount === 0) {
          setMeetingStatus("error", "A reunião terminou antes de salvar áudio.");
        } else if (meetingPhase === "stopping") {
          setMeetingStatus(
            "processing",
            "Gravação salva. Transcrevendo e resumindo em segundo plano…",
          );
        }
        await meetingsController.refresh().catch(() => {});
      } else {
        // The start never got here. Main still thinks a meeting is recording.
        window.localFlow.reportMeetingEvent({ type: "not-capturing" });
        setMeetingStatus("idle", "Nenhuma reunião em gravação.");
      }
    } catch (error) {
      setMeetingStatus(
        "error",
        `Não foi possível salvar a reunião: ${ipcErrorMessage(error)}`,
      );
    }
  }
}

let meetingCommandQueue = Promise.resolve();
window.localFlow.onMeetingCommand((command) => {
  // Stop can arrive while Windows is still opening a microphone or a display.
  // Preserve command order so it cannot overtake start.
  meetingCommandQueue = meetingCommandQueue
    .then(() => runMeetingCommand(command))
    .catch((error) => {
      setMeetingStatus(
        "error",
        `Falha ao controlar a reunião: ${ipcErrorMessage(error)}`,
      );
    });
});

async function requestMeetingToggle(desiredAction) {
  if (meetingTogglePending) return;
  meetingTogglePending = true;
  setMeetingStatus(meetingPhase, meetingStatusElement.textContent);
  try {
    const result = await window.localFlow.toggleMeetingCapture(desiredAction);
    if (!result?.ok && result?.code !== "too-soon") {
      const phase = result?.code === "model-missing" ? "setup-required" : "error";
      setMeetingStatus(
        isMeetingCapturing() ? "recording" : phase,
        result?.reason || "Não foi possível alterar a gravação.",
      );
    }
  } catch (error) {
    setMeetingStatus(
      isMeetingCapturing() ? "recording" : "error",
      `Falha ao controlar a reunião: ${ipcErrorMessage(error)}`,
    );
  } finally {
    meetingTogglePending = false;
    setMeetingStatus(meetingPhase, meetingStatusElement.textContent);
  }
}

meetingStartButton.addEventListener("click", () => requestMeetingToggle("start"));
meetingStopButton.addEventListener("click", () => requestMeetingToggle("stop"));

window.localFlow.onMeetingStatus((update) => {
  if (!update) return;
  if (update.state === "warning") {
    // One of the sources dropped and the recording goes on.
    if (isMeetingCapturing()) setMeetingStatus("recording", update.message);
  } else if (update.current !== false && !isMeetingCapturing()) {
    if (update.state === "processing") {
      setMeetingStatus(
        "processing",
        update.message || "Processando reunião em segundo plano…",
      );
    } else if (update.state === "idle") {
      setMeetingStatus("idle", update.message || "Pronto para gravar.");
    } else if (update.state === "success") {
      setMeetingStatus("idle", update.message || "Reunião concluída.");
    } else if (update.state === "partial") {
      setMeetingStatus("error", update.message || "A transcrição da reunião ficou parcial.");
    } else if (update.state === "error") {
      setMeetingStatus(
        "error",
        update.message || "A reunião foi salva, mas não pôde ser transcrita.",
      );
    }
  }
  meetingsController.refresh().catch(() => {});
});

window.localFlow.onTranscriptionProgress((progress) => {
  // Only advance a run that is already in flight, and only forwards
  // (transcribing → revising) so a late event can never rewind the capsule.
  if (
    !transcriptionStarted ||
    !activeRunId ||
    progress?.runId !== activeRunId ||
    !["processing", "revising"].includes(state)
  ) return;
  if (progress?.stage === "delivering") {
    deliveryCommitted = true;
    setStatus("processing", "Finalizando a colagem…");
  } else if (progress?.stage === "revising") {
    setStatus(
      "revising",
      progress.mode === "fast"
        ? "Aplicando limpeza rápida…"
        : progress.mode === "light"
          ? "Aplicando limpeza leve…"
          : "Revisando com o Ollama local…",
    );
  } else if (progress?.stage === "transcribing" && state !== "revising") {
    setStatus("processing", "Transcrevendo localmente…");
  }
});

// What main had to recover while opening (a damaged file set aside, settings
// that could not be read), in sentences ready to show.
function showNotices(notices) {
  if (!notices?.length) return;
  appNoticeText.textContent = notices.join(" ");
  appNotice.hidden = false;
}
appNoticeButton.addEventListener("click", () => {
  appNotice.hidden = true;
});

async function initialize() {
  try {
    const runtime = await window.localFlow.inspectRuntime();
    showNotices(runtime.notices);
    await setupController.refresh();
    try {
      setLastMessage(await window.localFlow.getLastTranscription());
      await loadHistory();
    } catch {
      // The notice above already says the history could not be read; dictation
      // does not depend on it.
    }
    canTranscribe = Boolean(runtime.whisperAvailable || runtime.parakeetAvailable);
    applyProfileAvailability(runtime.profiles);

    await settingsController.initialize(
      runtime.settings,
      runtime.revision,
    );
    // Settings can restore a profile after the first readiness pass. Apply the
    // model constraints again so an unavailable saved profile is never used.
    applyProfileAvailability(runtime.profiles);
    showActiveModel();
    syncMeetingModelAvailability();
    showMeetingModels();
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
      showPage("models");
      setStatus(
        "setup-required",
        "Baixe um modelo de voz para começar.",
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
      throw new Error(statusElement.textContent);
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

initialize();
