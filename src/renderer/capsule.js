import { createCapsuleBars } from "./capsule-bars.js";
import { capsuleView, takesClicks } from "./capsule-view.js";

const part = (id) => document.querySelector(`#${id}`);
const capsule = part("capsule");
const canvas = part("bars");
const hint = part("hint");
const notices = { silent: part("silentNotice"), paste: part("pasteNotice"), error: part("errorNotice") };
const bars = createCapsuleBars(canvas);
const stillness = window.matchMedia("(prefers-reduced-motion: reduce)");
const MOVE = { duration: 220, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" };

let current = { state: "idle" };
let shown = "";
let moves = [];
// Tracked here instead of trusting :hover. Outside the notice states main
// stops forwarding mouse moves, so Chromium's hover state goes stale.
let pointerInside = false;

function fill(view) {
  part("lock").hidden = !view.locked;
  part("recordingDot").hidden = !view.meeting;
  canvas.hidden = Boolean(view.notice);
  hint.hidden = !view.hint;
  hint.textContent = view.hint;
  hint.classList.toggle("urgent", view.urgent);
  for (const [name, notice] of Object.entries(notices)) notice.hidden = name !== view.notice;
  part("errorLabel").textContent = view.error;
}

// The pill grows and shrinks around what it shows, and the bars slide along,
// instead of jumping. At the end the content sets the width again, so a text
// is never cut.
function show(view, moving) {
  const width = capsule.offsetWidth;
  const barsAt = canvas.hidden ? null : canvas.getBoundingClientRect().left;
  for (const move of moves) move.cancel();
  moves = [];
  fill(view);
  const nextWidth = capsule.offsetWidth;
  if (!moving || stillness.matches || nextWidth === width) return;
  if (barsAt !== null && !canvas.hidden) {
    const slide = barsAt - canvas.getBoundingClientRect().left;
    moves.push(canvas.animate({ transform: [`translateX(${slide}px)`, "none"] }, MOVE));
  }
  moves.push(capsule.animate({ width: [`${width}px`, `${nextWidth}px`] }, MOVE));
}

function render(state) {
  const wasVisible = current.state !== "idle";
  current = state;
  capsule.dataset.state = state.state;
  const view = capsuleView(state);
  // At rest the content stays as it was, for the pill to fade out with it.
  if (state.state !== "idle") {
    const key = JSON.stringify(view);
    if (key !== shown) show(view, wasVisible);
    shown = key;
    capsule.classList.toggle("clickable", takesClicks(state));
  }
  bars.update({
    state: view.notice ? "idle" : view.meeting ? "recording" : state.state,
    level: state.level,
  });
  // Main resets its hover flag on every new state. A notice replacing another
  // notice under a resting cursor fires no mouseenter, so report it again.
  if (!takesClicks(state)) pointerInside = false;
  else if (pointerInside) window.localFlow.capsuleHover(true);
}

// Main keeps the window click-through and only accepts clicks while the
// cursor is over the pill, which the capsule reports here.
capsule.addEventListener("mouseenter", () => {
  pointerInside = true;
  if (takesClicks(current)) window.localFlow.capsuleHover(true);
});
capsule.addEventListener("mouseleave", () => {
  pointerInside = false;
  window.localFlow.capsuleHover(false);
});
// Clicking an error opens the dashboard with the full message; clicking the
// Ctrl+V notice just dismisses it.
capsule.addEventListener("click", () => {
  if (current.state === "error") window.localFlow.capsuleAction("open");
  else if (takesClicks(current)) window.localFlow.capsuleAction("confirm");
});
part("discardButton").addEventListener("click", (event) => {
  event.stopPropagation();
  window.localFlow.capsuleAction("discard");
});

window.localFlow.onUiState(render);
window.localFlow.getUiState().then(render);
