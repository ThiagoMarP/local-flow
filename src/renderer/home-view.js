// The top of Início: the logo, what the dictation is doing in plain words and
// the buttons that make sense now. It only shows; renderer.js decides.
import { createDictationSteps } from "./dictation-steps.js";
import { element, syncChildren } from "./dom.js";
import { formatClock, splitStatus } from "./format.js";
import { createVoiceWave } from "./voice-wave.js";

const RECORDING = new Set(["requesting", "recording"]);
const WORKING = new Set(["processing", "revising"]);
const MEETING_HOLDS = new Set(["starting", "recording", "stopping"]);
// A dictation that ended stays on screen for this long, then Início rests.
const RESTS = new Set(["success", "idle"]);
const REST_MS = 6000;

// What to show for a situation. No DOM in here, so each one can be checked.
//
// `slot` is the strip under the title: the shortcut, the live recording, the
// steps of the dictation or none. `actions` are the buttons, the main one first.
export function describeHero({
  state,
  message,
  meeting = "idle",
  rested = false,
  canRetry = false,
  committed = false,
  hasSteps = false,
}) {
  const dictating = RECORDING.has(state) || WORKING.has(state) || state === "discarding";
  if (MEETING_HOLDS.has(meeting) && !dictating) {
    return {
      mood: meeting === "recording" ? "recording" : "processing",
      title: {
        starting: "Abrindo as fontes de áudio…",
        recording: "Gravando reunião",
        stopping: "Salvando a gravação…",
      }[meeting],
      detail: "O ditado volta quando a reunião terminar.",
      slot: "meeting",
      actions: ["stopMeeting", "openMeetings"],
    };
  }
  if (rested && RESTS.has(state)) {
    return { mood: "idle", title: "Pronto para gravar", detail: "", slot: "hint", actions: ["record"] };
  }
  const { title, detail } = splitStatus(message);
  const view = { mood: state, title, detail, slot: "hint", actions: ["record"] };
  if (RECORDING.has(state)) return { ...view, slot: "live", actions: ["stop", "discard"] };
  if (WORKING.has(state)) return { ...view, slot: "steps", actions: committed ? [] : ["discard"] };
  if (state === "discarding") return { ...view, slot: hasSteps ? "steps" : "live", actions: [] };
  if (state === "success") return { ...view, slot: hasSteps ? "steps" : "hint" };
  if (state === "error" && canRetry) {
    return { ...view, slot: hasSteps ? "steps" : "hint", actions: ["retry", "record"] };
  }
  if (state === "setup-required") return { ...view, slot: "none", actions: ["setup"] };
  return view;
}

// "Ctrl + Win" as keycaps; the text stays the same for a screen reader.
function keycaps(display) {
  const keys = String(display || "").split("+").map((key) => key.trim()).filter(Boolean);
  if (keys.length < 2) return [element("span", "", display)];
  return keys.flatMap((key, index) => [
    ...(index ? [element("span", "key-plus", " + ")] : []),
    element("kbd", "", key),
  ]);
}

export function createHomeView({ root = document, onMood, now } = {}) {
  const find = (id) => root.querySelector(`#${id}`);
  const hero = find("hero");
  const title = find("status");
  const detail = find("statusDetail");
  const timer = find("timer");
  const stepList = find("steps");
  const slots = { hint: find("shortcutHint"), live: find("live"), steps: stepList };
  const waveCanvas = find("voiceWave");
  const shortcutKey = find("shortcutKey");
  const shortcutDescription = find("shortcutDescription");
  const shortcutStatus = find("shortcutStatus");
  const buttons = {
    record: find("recordButton"),
    stop: find("stopButton"),
    discard: find("discardRecordingButton"),
    retry: find("retryButton"),
    setup: find("heroSetupButton"),
    stopMeeting: find("heroMeetingStop"),
    openMeetings: find("heroMeetingOpen"),
  };
  const wave = createVoiceWave(waveCanvas);
  const steps = createDictationSteps(now ? { now } : {});
  const stepNodes = new Map();
  let situation = { state: "booting", message: title.textContent, meeting: "idle" };
  let rested = false;
  let restTimer;
  let hint = "";
  let refocus = false;

  function setText(node, text) {
    // A live region repeats itself when rewritten, even with the same words.
    if (node.textContent !== text) node.textContent = text;
  }

  function showActions(ids) {
    const all = Object.values(buttons);
    const focused = document.activeElement;
    if (all.includes(focused)) refocus = false;
    const hadFocus = all.includes(focused);
    for (const [id, node] of Object.entries(buttons)) node.hidden = !ids.includes(id);
    // One main button at a time: starting over is the second choice while the
    // dictation that failed can be tried again.
    buttons.record.classList.toggle("primary", ids[0] === "record");
    buttons.record.classList.toggle("secondary", ids[0] !== "record");
    if (hadFocus && focused.hidden) refocus = true;
    if (!refocus || (document.activeElement !== document.body && document.activeElement !== focused)) return;
    // The button under the keyboard left: go to the one that took its place, as
    // soon as it can be used.
    const next = buttons[ids[0]];
    if (!next || next.disabled) return;
    refocus = false;
    next.focus();
  }

  function showSteps() {
    const nodes = steps.list.map((step) => {
      let node = stepNodes.get(step.id);
      if (!node) {
        const marker = element("span", "step-marker");
        for (let cell = 0; cell < 9; cell += 1) marker.append(element("i"));
        node = element("li", "step");
        node.append(marker, element("span", "step-label", step.label), element("span", "step-note"));
        stepNodes.set(step.id, node);
      }
      node.dataset.status = step.status;
      if (step.status === "active") node.setAttribute("aria-current", "step");
      else node.removeAttribute("aria-current");
      setText(node.lastElementChild, step.note);
      return node;
    });
    syncChildren(stepList, nodes);
  }

  function render() {
    const view = describeHero({ ...situation, rested, hasSteps: steps.list.length > 0 });
    hero.dataset.state = view.mood;
    hero.dataset.slot = view.slot;
    setText(title, view.title);
    setText(detail, situation.state === "recording" && view.slot === "live" ? hint : view.detail);
    for (const [name, node] of Object.entries(slots)) {
      node.hidden = name !== (view.slot === "meeting" ? "live" : view.slot);
    }
    waveCanvas.hidden = view.slot === "meeting";
    if (view.slot === "steps") showSteps();
    showActions(view.actions);
    onMood?.(view.mood);
  }

  return {
    steps,
    // Any part of the situation: { state, message, meeting, canRetry, committed }.
    show(next) {
      const before = situation.state;
      situation = { ...situation, ...next };
      if (situation.state !== before) {
        window.clearTimeout(restTimer);
        rested = false;
        if (situation.state === "requesting") {
          steps.clear();
          wave.clear();
          hint = "";
        }
        if (RESTS.has(situation.state)) {
          restTimer = window.setTimeout(() => {
            rested = true;
            steps.clear();
            render();
          }, REST_MS);
        }
      }
      render();
    },
    setElapsed(milliseconds, { urgent = false } = {}) {
      setText(timer, formatClock(milliseconds));
      timer.classList.toggle("is-urgent", urgent);
    },
    feedVoice(peak) {
      wave.feed(peak);
    },
    // Under the title while recording, when there is something to warn about.
    setHint(text) {
      if (hint === text) return;
      hint = text;
      render();
    },
    // `ready`: it answers. `failed`: it does not. Neither: nobody knows yet.
    setShortcut({ keys, description, status, ready = false, failed = false }) {
      if (shortcutKey.dataset.keys !== keys) {
        shortcutKey.dataset.keys = keys;
        shortcutKey.replaceChildren(...keycaps(keys));
      }
      setText(shortcutDescription, description);
      setText(shortcutStatus, status);
      shortcutStatus.classList.toggle("is-ready", ready);
      shortcutStatus.classList.toggle("error", failed);
    },
    // The keys light up as soon as they go down, before the microphone opens.
    setKeysPressed(pressed) {
      shortcutKey.classList.toggle("is-pressed", pressed);
    },
  };
}
