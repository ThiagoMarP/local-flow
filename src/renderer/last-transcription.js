// "Última transcrição" on Início: read it, select a piece of it or copy all.
import { wireCopy } from "./copy-button.js";
import { hasSelection } from "./dom.js";
import { countWords, dayLabel, plural, timeLabel } from "./format.js";

const EMPTY = "Nenhuma transcrição ainda.";
const FEEDBACK_MS = 1800;

export function createLastTranscription({ card, text, meta, copyButton, originalButton }) {
  let record = null;
  let note = "";
  let timer;

  function showMeta() {
    window.clearTimeout(timer);
    meta.textContent = record
      ? [
          record.at && `${dayLabel(record.at)}, ${timeLabel(record.at)}`,
          plural(countWords(text.textContent), "palavra", "palavras"),
          note,
        ].filter(Boolean).join(" · ")
      : EMPTY;
    // The line is cut on a narrow window.
    meta.title = meta.textContent;
  }

  function flash(message) {
    window.clearTimeout(timer);
    meta.textContent = message;
    timer = window.setTimeout(showMeta, FEEDBACK_MS);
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
    // `news` says what happened to the text of a dictation that just ended.
    show(next, news = "") {
      record = next?.text ? next : null;
      note = news;
      card.classList.toggle("is-empty", !record);
      text.textContent = record ? record.correctedText || record.text : "";
      text.scrollTop = 0;
      copyButton.disabled = !record;
      originalButton.hidden = !record?.originalText || record.originalText === record.text;
      showMeta();
    },
    // "Hoje" becomes "Ontem" while the app stays open.
    refreshDay: showMeta,
  };
}
