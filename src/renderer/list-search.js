import { fold } from "./format.js";

const TYPING_PAUSE_MS = 120;

// A search box over a list: waits for a pause in the typing, ignores capitals
// and accents and marks what it found without touching the text.
export function createListSearch(input, onChange) {
  const name = `search-${input.id}`;
  let timer;
  input.addEventListener("input", () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(onChange, TYPING_PAUSE_MS);
  });

  const query = () => fold(input.value).trim();

  return {
    get active() {
      return query() !== "";
    },
    matches(texts) {
      const wanted = query();
      return !wanted || texts.some((text) => text && fold(text).includes(wanted));
    },
    // `nodes` hold plain text. Chromium paints the ranges; the DOM stays as is.
    mark(nodes) {
      const { CSS, Highlight, Range } = globalThis;
      if (!CSS?.highlights) return;
      const wanted = query();
      const ranges = [];
      for (const { firstChild: text } of wanted ? nodes : []) {
        if (!text?.data) continue;
        const folded = fold(text.data);
        if (folded.length !== text.data.length) continue;
        for (let at = folded.indexOf(wanted); at >= 0; at = folded.indexOf(wanted, at + wanted.length)) {
          const range = new Range();
          range.setStart(text, at);
          range.setEnd(text, at + wanted.length);
          ranges.push(range);
        }
      }
      CSS.highlights.set(name, new Highlight(...ranges));
    },
  };
}
