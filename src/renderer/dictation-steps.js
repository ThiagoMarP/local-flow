// The path one dictation makes from voice to text, with the time each part
// really took. It only keeps the facts; home-view.js shows them.
import { formatElapsed } from "./format.js";

const LABELS = {
  speech: "Fala",
  transcription: "Transcrição",
  revision: "Revisão",
  delivery: "Entrega",
};
// The stages main reports, in the names used here.
const STAGES = { transcribing: "transcription", revising: "revision", delivering: "delivery" };

export function createDictationSteps({ now = () => performance.now() } = {}) {
  let steps = [];
  let startedAt = 0;

  const find = (id) => steps.find((step) => step.id === id);
  const active = () => steps.find((step) => step.status === "active");

  function close(status, note) {
    const step = active();
    if (!step) return;
    step.status = status;
    step.note = note ?? formatElapsed(now() - startedAt);
  }

  return {
    get list() {
      return steps.map((step) => ({ ...step }));
    },
    // The speech is over and the transcription starts. `revise` says whether
    // this dictation is going to be revised.
    begin({ speechMs = 0, revise = false } = {}) {
      const ids = ["speech", "transcription", ...(revise ? ["revision"] : []), "delivery"];
      steps = ids.map((id) => ({ id, label: LABELS[id], status: "todo", note: "" }));
      Object.assign(steps[0], { status: "done", note: speechMs ? formatElapsed(speechMs) : "" });
      steps[1].status = "active";
      startedAt = now();
    },
    // Only forwards: a late event cannot take the dictation back a stage.
    advance(stage) {
      const next = find(STAGES[stage]);
      if (!next || next.status !== "todo") return;
      close("done");
      for (const step of steps.slice(0, steps.indexOf(next))) {
        if (step.status === "todo") Object.assign(step, { status: "skipped", note: "não foi preciso" });
      }
      next.status = "active";
      startedAt = now();
    },
    finish(note) {
      for (const step of steps) if (step.status === "todo") step.status = "skipped";
      const delivery = find("delivery");
      if (!delivery) return;
      close("done");
      Object.assign(delivery, { status: "done", note });
    },
    fail() {
      close("failed", "parou aqui");
    },
    clear() {
      steps = [];
    },
  };
}
