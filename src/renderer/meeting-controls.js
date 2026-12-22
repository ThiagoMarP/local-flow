// Recording a meeting from the panel: the strip on top of Reuniões, the orders
// that come from the main process and what the rest of the panel needs to know
// about them. meeting-recorder.js does the capture itself.
import { createFocusKeeper, pressOnce, setText } from "./dom.js";
import { formatClock, splitStatus } from "./format.js";
import { ipcErrorMessage } from "./ipc-error.js";
import * as meetingRecorder from "./meeting-recorder.js";

const HOLDS_AUDIO = new Set(["starting", "recording", "stopping"]);
const RESTING = new Set(["idle", "error", "setup-required"]);

export function createMeetingControls({
  startButton,
  stopButton,
  status,
  detail,
  timer,
  // The line with the models of the next meeting.
  models,
  // Out of the way while the strip also has to fit the clock.
  settingsLink,
  getSettings,
  isDictating,
  // The phase, the message or whether a dictation can start changed.
  onChange,
  // Milliseconds recorded so far, twice a second.
  onTick,
  // A recording was saved, or main has news about one.
  onUpdated,
  recorder = meetingRecorder,
}) {
  let phase = "idle";
  let message = "Pronto para gravar.";
  let modelReady = false;
  let toggling = false;
  let ticking;
  let commands = Promise.resolve();
  const focus = createFocusKeeper([startButton, stopButton], startButton.closest(".meeting-recorder"));
  [startButton, stopButton].forEach(pressOnce);

  const canStop = () => !toggling && phase === "recording";

  function refresh() {
    const { title, detail: rest } = splitStatus(message);
    setText(status, title);
    setText(detail, rest);
    const recording = HOLDS_AUDIO.has(phase);
    focus.hold();
    startButton.disabled = toggling || !modelReady || isDictating() ||
      !["idle", "processing", "error"].includes(phase);
    stopButton.disabled = !canStop();
    startButton.hidden = recording;
    stopButton.hidden = !recording;
    timer.hidden = !recording;
    settingsLink.hidden = recording;
    // Saved: the detail takes this line, and the page does not move.
    models.hidden = phase === "processing";
    focus.release(recording ? stopButton : startButton);
  }

  function show(nextPhase, nextMessage) {
    phase = nextPhase;
    message = nextMessage;
    refresh();
    onChange();
  }

  function tick() {
    const startedAt = recorder.meetingStartedAt();
    if (!startedAt) {
      window.clearInterval(ticking);
      return;
    }
    const elapsed = Date.now() - startedAt;
    timer.textContent = formatClock(elapsed);
    onTick(elapsed);
  }

  async function start() {
    timer.textContent = formatClock(0);
    onTick(0);
    show("starting", "Abrindo as fontes de áudio…");
    try {
      const settings = getSettings();
      await recorder.startMeetingCapture({
        microphoneId: settings?.microphoneId,
        mode: settings?.meetingCaptureMode,
      });
      if (!recorder.isMeetingCapturing()) {
        show("error", "Não foi possível iniciar a reunião.");
        return;
      }
      window.clearInterval(ticking);
      ticking = window.setInterval(tick, 500);
      show("recording", "Gravando reunião…");
    } catch (error) {
      show("error", `Não foi possível iniciar a reunião: ${ipcErrorMessage(error)}`);
    }
  }

  async function stop() {
    show("stopping", "Salvando a gravação…");
    try {
      const saved = await recorder.stopMeetingCapture();
      if (!saved) {
        // The start never got here. Main still thinks a meeting is recording.
        window.localFlow.reportMeetingEvent({ type: "not-capturing" });
        show("idle", "Nenhuma reunião em gravação.");
        return;
      }
      if (saved.chunkCount === 0) {
        show("error", "A reunião terminou antes de salvar áudio.");
      } else if (phase === "stopping") {
        show("processing", "Gravação salva. Transcrevendo e resumindo em segundo plano…");
      }
      onUpdated();
    } catch (error) {
      show("error", `Não foi possível salvar a reunião: ${ipcErrorMessage(error)}`);
    }
  }

  window.localFlow.onMeetingCommand((command) => {
    // Stop can arrive while Windows is still opening a microphone or a display.
    // Preserve command order so it cannot overtake start.
    commands = commands.then(async () => {
      if (command?.action === "start") await start();
      else if (command?.action === "stop") await stop();
    }).catch((error) => {
      show("error", `Falha ao controlar a reunião: ${ipcErrorMessage(error)}`);
    });
  });

  async function toggle(action) {
    if (toggling) return;
    toggling = true;
    refresh();
    onChange();
    const failed = (code) => {
      if (recorder.isMeetingCapturing()) return "recording";
      return code === "model-missing" ? "setup-required" : "error";
    };
    try {
      const result = await window.localFlow.toggleMeetingCapture(action);
      if (!result?.ok && result?.code !== "too-soon") {
        show(failed(result?.code), result?.reason || "Não foi possível alterar a gravação.");
      }
    } catch (error) {
      show(failed(), `Falha ao controlar a reunião: ${ipcErrorMessage(error)}`);
    } finally {
      toggling = false;
      refresh();
      onChange();
    }
  }
  startButton.addEventListener("click", () => toggle("start"));
  stopButton.addEventListener("click", () => toggle("stop"));

  window.localFlow.onMeetingStatus((update) => {
    if (!update) return;
    if (update.state === "warning") {
      // One of the sources dropped and the recording goes on.
      if (recorder.isMeetingCapturing()) show("recording", update.message);
    } else if (update.current !== false && !recorder.isMeetingCapturing()) {
      const [next, fallback] = {
        processing: ["processing", "Processando reunião em segundo plano…"],
        idle: ["idle", "Pronto para gravar."],
        success: ["idle", "Reunião concluída."],
        partial: ["error", "A transcrição da reunião ficou parcial."],
        error: ["error", "A reunião foi salva, mas não pôde ser transcrita."],
      }[update.state] || [];
      if (next) show(next, update.message || fallback);
    }
    onUpdated();
  });

  return {
    get phase() {
      return phase;
    },
    // The microphone is taken, or about to be.
    get blocksDictation() {
      return toggling || HOLDS_AUDIO.has(phase) || recorder.isMeetingCapturing();
    },
    // Not while it is opening or already being saved.
    get canStop() {
      return canStop();
    },
    refresh,
    toggle,
    // Whether the model chosen for meetings is on the disk.
    setModelReady(ready) {
      modelReady = ready;
      if (!ready && RESTING.has(phase)) {
        show("setup-required", "Instale em Modelos o modelo escolhido para reuniões.");
      } else if (ready && phase === "setup-required") {
        show("idle", "Pronto para gravar.");
      } else {
        refresh();
      }
    },
  };
}
