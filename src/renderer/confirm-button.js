import { pressOnce } from "./dom.js";

const ARMED_MS = 4000;

// A button that destroys something asks once, on itself, before doing it, and a
// double click is not an answer. The question goes away alone. `question` is a
// text or a function that returns it.
export function wireConfirm(button, question, onConfirm) {
  const label = button.querySelector(".button-label");
  const idle = { label: label.textContent, title: button.title, name: button.getAttribute("aria-label") };
  let armed = false;
  let running = false;
  let timer;

  function show(text, title = "") {
    label.textContent = text;
    button.title = title;
    if (idle.name) button.setAttribute("aria-label", text);
    button.classList.add("is-armed");
    window.clearTimeout(timer);
    timer = window.setTimeout(disarm, ARMED_MS);
  }

  function disarm() {
    window.clearTimeout(timer);
    armed = false;
    label.textContent = idle.label;
    button.title = idle.title;
    if (idle.name) button.setAttribute("aria-label", idle.name);
    button.classList.remove("is-armed");
  }

  pressOnce(button);
  button.addEventListener("click", async (event) => {
    event.stopPropagation();
    if (running) return;
    if (!armed) {
      armed = true;
      show(typeof question === "function" ? question() : question);
      return;
    }
    disarm();
    running = true;
    try {
      await onConfirm();
    } catch {
      show("Não foi possível", "Tente de novo daqui a pouco");
    } finally {
      running = false;
    }
  });
}
