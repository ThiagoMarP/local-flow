import { setIcon } from "./dom.js";

const FEEDBACK_MS = 1600;

// Makes a button copy whatever `getText` returns and say how it went on the
// button itself. Returns the same action, for a card that copies when clicked.
export function wireCopy(button, getText, { onResult } = {}) {
  const label = button.querySelector(".button-label");
  const idle = {
    icon: button.querySelector("use").getAttribute("href").replace("#icon-", ""),
    label: label?.textContent,
    title: button.title,
    name: button.getAttribute("aria-label"),
  };
  let timer;

  function show(copied, text) {
    setIcon(button, copied === null ? idle.icon : copied ? "check" : "alert");
    button.classList.toggle("is-done", copied === true);
    button.classList.toggle("is-failed", copied === false);
    if (label) label.textContent = text || idle.label;
    if (idle.name) button.setAttribute("aria-label", text || idle.name);
    button.title = text || idle.title;
  }

  async function copy() {
    const text = getText();
    if (!text) return false;
    let copied = true;
    try {
      await window.localFlow.copyText(text);
    } catch {
      copied = false;
    }
    show(copied, copied ? "Copiado" : "Não copiou");
    onResult?.(copied);
    window.clearTimeout(timer);
    timer = window.setTimeout(() => show(null), FEEDBACK_MS);
    return copied;
  }

  button.addEventListener("click", (event) => {
    event.stopPropagation();
    copy();
  });
  return copy;
}
