const part = (id) => document.querySelector(`#${id}`);
const prompt = part("prompt");

const TEXTS = {
  start: { question: (app) => `Chamada no ${app}. Gravar a reunião?`, yes: "Gravar", no: "Agora não" },
  end: { question: () => "A chamada terminou. Parar a gravação?", yes: "Parar", no: "Continuar" },
};

window.callPrompt.onQuestion(({ kind, label }) => {
  const texts = TEXTS[kind];
  prompt.dataset.kind = kind;
  part("question").textContent = texts.question(label);
  part("yesLabel").textContent = texts.yes;
  part("no").textContent = texts.no;
});

// The window lets every click through to the app below, except over the pill.
prompt.addEventListener("mouseenter", () => window.callPrompt.hover(true));
prompt.addEventListener("mouseleave", () => window.callPrompt.hover(false));
part("yes").addEventListener("click", () => window.callPrompt.answer(true));
part("no").addEventListener("click", () => window.callPrompt.answer(false));
