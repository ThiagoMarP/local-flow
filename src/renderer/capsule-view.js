import { capsuleErrorLabel } from "./capsule-labels.js";

function duration(milliseconds) {
  const seconds = Math.floor(milliseconds / 1000);
  return [Math.floor(seconds / 60), seconds % 60]
    .map((part) => String(part).padStart(2, "0")).join(":");
}

// The two states worth reading or acting on: a failure, and a dictation whose
// text is waiting on the clipboard for a manual Ctrl+V.
export function takesClicks({ state, manualPaste }) {
  return state === "error" || (state === "success" && Boolean(manualPaste));
}

// What the pill shows in each state: the bars, alone or beside one short text,
// or a notice in their place.
export function capsuleView(state) {
  const recording = state.state === "recording";
  const hint = recording ? state.hint : null;
  let notice = null;
  if (state.state === "error") notice = "error";
  else if (takesClicks(state)) notice = "paste";
  else if (hint === "silent") notice = "silent";
  const view = {
    notice,
    error: notice === "error" ? capsuleErrorLabel(state.message) : "",
    // Tap again to stop. While Ctrl+Win is held there is no lock: releasing stops.
    locked: recording && !notice && Boolean(state.locked),
    meeting: state.state === "meeting",
    hint: "",
    urgent: hint === "countdown",
  };
  if (view.meeting) view.hint = duration(state.elapsedMs || 0);
  if (hint === "esc") view.hint = "Esc cancela";
  if (hint === "countdown") view.hint = `${Math.ceil((state.remainingMs || 0) / 1000)} s`;
  return view;
}
