// Meeting capture (Fase A). Records two independent streams — the microphone
// ("Você") and the system-audio loopback ("Chamada") — into two separate 16 kHz
// mono WAVs, then hands both to the main process. Kept fully isolated from the
// dictation flow in renderer.js on purpose: it only reuses the pure WAV encoder
// (audio.js) and the shared capture worklet (capture-worklet.js).
import { joinAndEncode } from "./audio.js";
import { ipcErrorMessage } from "./ipc-error.js";

let audioContext = null;
// One entry per source being recorded: { channel, stream, nodes }.
// null when the source was not requested, or dropped and did not come back.
let sources = { mic: null, system: null };
const buffers = { mic: [], system: [] };
let isCapturing = false;
// Trava síncrona: start e stop são assíncronos (abrem dispositivos, carregam o
// worklet). Sem isto, comandos sobrepostos se atropelam e corrompem o estado.
let isBusy = false;
// Estado da cápsula (Fase D): tempo decorrido e nível para a onda.
let startedAt = null;
let uiTimer = null;
let peak = 0;
const CHUNK_MS = 10_000;
const MAX_PENDING_CHUNKS = 6;
const WRITE_RETRY_MS = [250, 1000];
// A device that drops often comes back at once (default device changed) or
// within a few seconds (Bluetooth headset, dock).
const REOPEN_DELAYS_MS = [0, 1000, 3000];
let flushTimer = null;
let sessionId = null;
let nextChunkIndex = 0;
let pendingChunks = 0;
let writeQueue = Promise.resolve();
let captureFailure = null;
let stopRequested = false;
let onTrackLost = null;
// Channels being reopened after their track ended.
const reopening = new Set();
// Audio clock at the start of the block being filled.
let blockStartedAt = 0;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function writeFailure(error) {
  const reason = String(error?.message || error);
  console.error("Local Flow · reunião: bloco não foi salvo.", error);
  return new Error(/ENOSPC/.test(reason)
    ? "O disco está cheio e a gravação parou. O áudio salvo até aqui será transcrito."
    : "Não foi possível salvar o áudio no disco e a gravação parou. O que já foi salvo será transcrito.");
}

// A passing disk error must not end the meeting: main accepts the same block again.
async function writeChunk(payload) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await window.localFlow.appendMeetingCaptureChunk(payload);
    } catch (error) {
      const sessionClosed = /não está ativa/.test(String(error?.message));
      if (sessionClosed || attempt >= WRITE_RETRY_MS.length) throw writeFailure(error);
      await wait(WRITE_RETRY_MS[attempt]);
    }
  }
}

function reportCaptureFailure(error) {
  if (captureFailure) return;
  captureFailure = error instanceof Error ? error : new Error(String(error));
  console.error("Local Flow · reunião: gravação em blocos interrompida.", captureFailure);
  window.localFlow.reportMeetingEvent?.({ type: "error", message: captureFailure.message });
  window.localFlow.updateUiState?.({ state: "error", message: "Falha ao salvar reunião" });
  // Stop the audio graph and process chunks already committed on disk.
  queueMicrotask(() => stopMeetingCapture({ interrupted: true }).catch(() => {}));
}

function flushChunks() {
  if (!sessionId || (!buffers.mic.length && !buffers.system.length)) return Promise.resolve();
  if (pendingChunks >= MAX_PENDING_CHUNKS) {
    reportCaptureFailure(new Error("O disco não acompanhou a gravação; a captura foi interrompida para preservar o áudio já salvo."));
    return Promise.resolve();
  }
  // AudioWorklet callbacks hold these arrays as their sinks. Drain them in
  // place so subsequent frames still land in the active capture buffers.
  const mic = buffers.mic.splice(0);
  const system = buffers.system.splice(0);
  blockStartedAt = audioContext?.currentTime || 0;
  const sampleRate = audioContext?.sampleRate || 48000;
  const payload = {
    id: sessionId,
    index: nextChunkIndex++,
    micWav: joinAndEncode(mic, sampleRate, 16000),
    systemWav: joinAndEncode(system, sampleRate, 16000),
  };
  pendingChunks++;
  const write = writeQueue.then(() => writeChunk(payload));
  writeQueue = write.catch(reportCaptureFailure).finally(() => { pendingChunks--; });
  return writeQueue;
}

function micConstraints(microphoneId) {
  const audio = {
    channelCount: 1,
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
  };
  if (microphoneId && microphoneId !== "default") {
    audio.deviceId = { exact: microphoneId };
  }
  return audio;
}

async function openMicrophone(microphoneId) {
  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: micConstraints(microphoneId),
    });
  } catch (error) {
    // A chosen device may no longer satisfy the exact constraint; fall back to
    // the system default instead of failing the whole capture.
    if (error.name !== "OverconstrainedError") throw error;
    return navigator.mediaDevices.getUserMedia({
      audio: micConstraints(),
    });
  }
}

// System loopback ("Chamada"). On Windows the request must include video, so we
// ask for both and drop the video track immediately. null without an audio track.
async function openSystemAudio() {
  const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
  stream.getVideoTracks().forEach((track) => track.stop());
  return stream.getAudioTracks().length ? stream : null;
}

function stopSource(source) {
  for (const node of source.nodes) {
    try {
      node.disconnect();
    } catch {
      // node may already be detached — ignore
    }
  }
  source.stream.getTracks().forEach((track) => track.stop());
}

// Wire one MediaStream into the shared context: a source node → the capture
// worklet (which posts PCM frames) → a muted gain so the graph keeps pulling
// audio without playing anything back.
function pipeSource(channel, stream) {
  const sink = buffers[channel];
  const tracks = channel === "system" ? stream.getAudioTracks() : stream.getTracks();
  const input = audioContext.createMediaStreamSource(
    channel === "system" ? new MediaStream(tracks) : stream);
  const worklet = new AudioWorkletNode(audioContext, "capture-processor", {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    channelCount: 1,
  });
  worklet.port.onmessage = (event) => {
    if (!isCapturing || !event.data.samples) return;
    sink.push(event.data.samples);
    if (event.data.peak > peak) peak = event.data.peak;
  };
  const silent = audioContext.createGain();
  silent.gain.value = 0;
  input.connect(worklet);
  worklet.connect(silent);
  silent.connect(audioContext.destination);
  const source = { channel, stream, nodes: [input, worklet, silent] };
  sources[channel] = source;
  // "ended" fires when the device goes away, never for our own track.stop().
  for (const track of tracks) {
    track.addEventListener?.("ended", () => { handleTrackEnded(source); }, { once: true });
  }
}

// Silence for the time a source was away, so both channels stay aligned.
function padChannel(channel) {
  const elapsed = (audioContext?.currentTime || 0) - blockStartedAt;
  const buffered = buffers[channel].reduce((sum, samples) => sum + samples.length, 0);
  const missing = Math.round(elapsed * audioContext.sampleRate) - buffered;
  if (missing > 0) buffers[channel].push(new Float32Array(missing));
}

async function reopenSource(channel, session) {
  const sameRecording = () => isCapturing && sessionId === session;
  for (const delay of REOPEN_DELAYS_MS) {
    if (delay) await wait(delay);
    if (!sameRecording()) return false;
    let stream = null;
    try {
      stream = channel === "mic" ? await openMicrophone() : await openSystemAudio();
    } catch (error) {
      console.warn(`Local Flow · reunião: ${channel} não reabriu.`, error);
    }
    if (!stream) continue;
    if (!sameRecording()) {
      stream.getTracks().forEach((track) => track.stop());
      return false;
    }
    padChannel(channel);
    pipeSource(channel, stream);
    return true;
  }
  return false;
}

const TRACK_MESSAGES = {
  mic: {
    recovered: "O microfone desconectou. A gravação continua com o microfone padrão do Windows.",
    lost: "O microfone desconectou. A reunião continua gravando só o áudio do sistema.",
    ended: "O microfone desconectou e a gravação parou. O áudio salvo até aqui será transcrito.",
  },
  system: {
    recovered: "O áudio do sistema caiu e voltou. A gravação continua.",
    lost: "O áudio do sistema parou. A reunião continua gravando só o seu microfone.",
    ended: "O áudio do sistema parou e a gravação terminou. O áudio salvo até aqui será transcrito.",
  },
};

// A headset unplugged or an output device removed ends the track silently.
// Reopen it; if it does not come back, go on with the other channel and say so.
async function handleTrackEnded(source) {
  const { channel } = source;
  if (!isCapturing || sources[channel] !== source) return;
  const session = sessionId;
  stopSource(source);
  sources[channel] = null;
  reopening.add(channel);
  let recovered = false;
  try {
    recovered = await reopenSource(channel, session);
  } catch (error) {
    console.error("Local Flow · reunião: falha ao religar a fonte.", error);
  } finally {
    if (sessionId === session) reopening.delete(channel);
  }
  if (!isCapturing || sessionId !== session) return;
  if (!recovered && !sources.mic && !sources.system && !reopening.size) {
    reportCaptureFailure(new Error(TRACK_MESSAGES[channel].ended));
    return;
  }
  const event = { channel, recovered,
    message: TRACK_MESSAGES[channel][recovered ? "recovered" : "lost"] };
  window.localFlow.reportMeetingEvent?.({ type: "track-lost", ...event });
  onTrackLost?.(event);
}

// Drives the capsule's "meeting" state: ticks the elapsed timer and feeds the
// wave a level from the loudest recent frame (mic or system), then resets the
// peak so the bars settle when things go quiet — same feel as dictation.
function publishMeetingState() {
  window.localFlow.updateUiState?.({
    state: "meeting",
    elapsedMs: Date.now() - startedAt,
    level: Math.min(1, Math.sqrt(peak) * 2),
  });
  peak = 0;
}

async function teardown() {
  clearInterval(uiTimer);
  clearInterval(flushTimer);
  flushTimer = null;
  uiTimer = null;
  startedAt = null;
  const open = Object.values(sources).filter(Boolean);
  sources = { mic: null, system: null };
  open.forEach(stopSource);
  if (audioContext && audioContext.state !== "closed") {
    await audioContext.close();
  }
  audioContext = null;
}

function startErrorMessage(error) {
  if (error?.name === "NotAllowedError") {
    return "O Windows bloqueou o acesso ao áudio. Libere o microfone nas configurações de privacidade do Windows.";
  }
  if (error?.name === "NotFoundError") return "Nenhum microfone foi encontrado.";
  if (error?.name === "NotReadableError") return "O microfone está em uso por outro aplicativo.";
  return ipcErrorMessage(error, "Não foi possível gravar a reunião.");
}

export function isMeetingCapturing() {
  return isCapturing;
}

// When the current recording started (Date.now() ms), or null. The panel counts
// the time from it: "ui:state" goes to the capsule only.
export function meetingStartedAt() {
  return isCapturing ? startedAt : null;
}

// options: { microphoneId, mode, onTrackLost }. onTrackLost({ channel: "mic" |
// "system", recovered, message }) runs when a source drops and the recording goes on.
export async function startMeetingCapture(options = {}) {
  if (isCapturing || isBusy) return;
  isBusy = true;
  buffers.mic.length = 0;
  buffers.system.length = 0;
  reopening.clear();
  onTrackLost = typeof options.onTrackLost === "function" ? options.onTrackLost : null;
  sessionId = null;
  nextChunkIndex = 0;
  pendingChunks = 0;
  writeQueue = Promise.resolve();
  captureFailure = null;
  stopRequested = false;
  let micStream = null;
  let systemStream = null;
  // Modo de captura: "both" (padrão), "mic" (só microfone) ou "system" (só o
  // áudio do sistema). Abrimos apenas as fontes pedidas.
  const mode =
    options.mode === "mic" || options.mode === "system"
      ? options.mode
      : "both";
  const wantMic = mode !== "system";
  const wantSystem = mode !== "mic";
  try {
    if (wantMic) {
      micStream = await openMicrophone(options.microphoneId);
    }
    if (wantSystem) {
      systemStream = await openSystemAudio();
      if (mode === "system" && !systemStream) {
        throw new Error("A fonte escolhida não forneceu áudio do sistema.");
      }
    }

    // A single shared AudioContext keeps both streams on the same sample rate;
    // each is independently downsampled to 16 kHz when encoded.
    audioContext = new AudioContext();
    await audioContext.audioWorklet.addModule("./capture-worklet.js");

    const session = await window.localFlow.startMeetingCaptureSession({ mode });
    sessionId = session.id;

    isCapturing = true;
    blockStartedAt = audioContext.currentTime || 0;
    startedAt = Date.now();
    if (micStream) pipeSource("mic", micStream);
    const hasSystemAudio = Boolean(systemStream);
    if (systemStream) {
      pipeSource("system", systemStream);
    } else if (wantSystem) {
      console.warn(
        "Local Flow · reunião: sem trilha de áudio do sistema (loopback vazio).",
      );
    }
    window.localFlow.reportMeetingEvent?.({
      type: "started",
      mode,
      hasSystemAudio,
    });
    // Cápsula no estado "gravando reunião": primeiro quadro imediato e depois um
    // tique a cada 250ms para o timer e a onda.
    peak = 0;
    publishMeetingState();
    uiTimer = setInterval(publishMeetingState, 250);
    flushTimer = setInterval(() => { flushChunks().catch(() => {}); }, CHUNK_MS);
  } catch (error) {
    isCapturing = false;
    for (const stream of [micStream, systemStream]) {
      stream?.getTracks().forEach((track) => track.stop());
    }
    await teardown();
    if (sessionId) {
      await window.localFlow.saveMeetingCapture({ id: sessionId, interrupted: true }).catch(() => {});
      sessionId = null;
    }
    console.error(
      "Local Flow · reunião: falha ao iniciar a captura.",
      error,
    );
    window.localFlow.reportMeetingEvent?.({
      type: "error",
      message: startErrorMessage(error),
    });
    window.localFlow.updateUiState?.({ state: "idle", message: "Pronto" });
    throw error;
  } finally {
    isBusy = false;
    if (stopRequested && isCapturing) {
      stopRequested = false;
      queueMicrotask(() => stopMeetingCapture().catch(() => {}));
    }
  }
}

export async function stopMeetingCapture({ interrupted = false } = {}) {
  if (isBusy) {
    stopRequested = true;
    return null;
  }
  if (!isCapturing) return null;
  isBusy = true;
  isCapturing = false;
  clearInterval(uiTimer);
  uiTimer = null;
  clearInterval(flushTimer);
  flushTimer = null;
  // Mesmo "processando" do ditado; o main transcreve em segundo plano e dispara
  // o pulso de conclusão quando termina.
  window.localFlow.updateUiState?.(captureFailure
    ? { state: "error", message: "Falha ao salvar reunião" }
    : { state: "processing" });
  try {
    if (!captureFailure) await flushChunks();
    await writeQueue;
    buffers.mic.length = 0;
    buffers.system.length = 0;
    await teardown();
    const result = await window.localFlow.saveMeetingCapture({
      id: sessionId,
      interrupted: interrupted || Boolean(captureFailure),
    });
    sessionId = null;
    console.log("Local Flow · reunião: captura enviada.", result);
    return result;
  } catch (error) {
    window.localFlow.reportMeetingEvent?.({
      type: "error",
      message: ipcErrorMessage(error, "Não foi possível salvar a reunião."),
    });
    window.localFlow.updateUiState?.({ state: "error", message: "Falha ao salvar reunião" });
    throw error;
  } finally {
    isBusy = false;
    stopRequested = false;
  }
}
