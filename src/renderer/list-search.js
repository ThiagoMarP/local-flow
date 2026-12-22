import { fold } from "./format.js";

const TYPING_PAUSE_MS = 120;
// A screen reader is still saying the letters: the result waits for its turn.
const NEWS_PAUSE_MS = 600;

// A search box over a list: waits for a pause in the typing, ignores capitals
// and accents and marks what it found without touching the text. `onFound` is
// the moment to say out loud how many are left.
export function createListSearch(input, onChange, onFound) {
  const name = `search-${input.id}`;
  let timer;
  let newsTimer;
  const query = () => fold(input.value).trim();
  input.addEventListener("input", () => {
    window.clearTimeout(timer);
    window.clearTimeout(newsTimer);
    timer = window.setTimeout(onChange, TYPING_PAUSE_MS);
    newsTimer = window.setTimeout(() => {
      if (query()) onFound?.();
    }, NEWS_PAUSE_MS);
  });

  return {
    get active() {
      return query() !== "";
    },
    matches(texts) {
      const wanted = query();
      return !wanted || texts.some((text) => text && fold(text).includes(wanted));
    },
    // `nodes` hold plain text. Chromium paints the ranges; the DOM stays as is.
    // One letter can be found tens of thousands of times, so the ranges are the
    // static kind (a live one is worked out again on every change of the page)
    // and go in one by one (that many arguments overflow the stack).
    mark(nodes) {
      const { CSS, Highlight, StaticRange } = globalThis;
      if (!CSS?.highlights) return;
      const wanted = query();
      const highlight = new Highlight();
      for (const { firstChild: text } of wanted ? nodes : []) {
        if (!text?.data) continue;
        const folded = fold(text.data);
        if (folded.length !== text.data.length) continue;
        for (let at = folded.indexOf(wanted); at >= 0; at = folded.indexOf(wanted, at + wanted.length)) {
          highlight.add(new StaticRange({
            startContainer: text, startOffset: at, endContainer: text, endOffset: at + wanted.length,
          }));
        }
      }
      CSS.highlights.set(name, highlight);
    },
  };
}
