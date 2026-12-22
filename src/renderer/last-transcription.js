// "Última transcrição" on Início: read it, select a piece of it or copy all.
import { wireCopy } from "./copy-button.js";
import { hasSelection } from "./dom.js";
import { countWords, dayLabel, plural, timeLabel } from "./format.js";

const EMPTY = "Nenhuma transcrição ainda.";
const FEEDBACK_MS = 1800;

export function createLastTranscription({ card, text, meta, copyButton, originalButton }) {
  let record = null;
  let resting = EMPTY;
  let timer;

  function flash(message) {
    meta.textContent = message;
    window.clearTimeout(timer);
    timer = window.setTimeout(() => { meta.textContent = resting; }, FEEDBACK_MS);
  }

  const copy = wireCopy(copyButton, () => text.textContent, {
    onResult: (copied) => flash(copied
      ? "Copiado. É só dar Ctrl + V."
      : "A área de transferência está ocupada. Tente de novo."),
  });
  wireCopy(originalButton, () => record?.originalText, {
    onResult: (copied) => flash(copied
      ? "Original copiado. Use Ctrl + V."
      : "A área de transferência está ocupada. Tente de novo."),
  });
  // Clicking anywhere on the card copies the text, so a quick Ctrl+V pastes it.
  card.addEventListener("click", () => {
    if (record && !hasSelection(card)) copy();
  });

  return {
    get id() {
      return record?.id || null;
    },
    // `note` says what happened to the text of a dictation that just ended.
    show(next, note = "") {
      window.clearTimeout(timer);
      record = next?.text ? next : null;
      card.classList.toggle("is-empty", !record);
      text.textContent = record ? record.correctedText || record.text : "";
      text.scrollTop = 0;
      copyButton.disabled = !record;
      originalButton.hidden = !record?.originalText || record.originalText === record.text;
      resting = record
        ? [
            record.at && `${dayLabel(record.at)}, ${timeLabel(record.at)}`,
            plural(countWords(text.textContent), "palavra", "palavras"),
            note,
          ].filter(Boolean).join(" · ")
        : EMPTY;
      meta.textContent = resting;
      // The line is cut on a narrow window.
      meta.title = resting;
    },
  };
}
