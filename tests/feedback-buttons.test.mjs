import assert from "node:assert/strict";
import test from "node:test";
import { deferred, installFakeDom, settle } from "./fake-dom.mjs";
import { wireConfirm } from "../src/renderer/confirm-button.js";
import { wireCopy } from "../src/renderer/copy-button.js";
import { button, createFocusKeeper, element, pressOnce } from "../src/renderer/dom.js";

function open(t, options) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { press, Event } = installFakeDom();
  const node = button(options);
  document.body.append(node);
  const icon = () => node.querySelector("use").getAttribute("href");
  return {
    node, icon,
    hold: (key) => press(node, key, { repeat: true }),
    async click(count = 1) {
      node.dispatchEvent(new Event("click", { bubbles: true, detail: count }));
      await settle();
    },
  };
}

// ----- Apertar -----

test("tecla presa e clique duplo valem por um", async (t) => {
  const { node, click, hold } = open(t, { label: "Baixar" });
  let pressed = 0;
  node.addEventListener("click", () => { pressed += 1; });
  pressOnce(node);
  await click(1);
  await click(2);
  assert.equal(pressed, 1);
  // O navegador clica sozinho enquanto o Enter está preso, se ninguém impede.
  assert.equal(hold("Enter").defaultPrevented, true);
  assert.equal(hold(" ").defaultPrevented, true);
  assert.equal(hold("Tab").defaultPrevented, false);
});

test("o foco espera no abrigo e volta quando há um botão", (t) => {
  open(t, { label: "Outro lugar" });
  const [first, second, shelter] = [button({ label: "Iniciar" }), button({ label: "Parar" }), element("section")];
  document.body.append(shelter, first, second);
  const focus = createFocusKeeper([first, second], shelter);
  const change = (work, next) => { focus.hold(); work(); focus.release(next); };

  first.focus();
  change(() => { second.disabled = true; }, second);
  assert.equal(document.activeElement, first, "o botão dele não saiu");
  change(() => { first.disabled = true; }, second);
  assert.equal(document.activeElement, shelter, "nenhum serve ainda");
  change(() => { second.disabled = false; }, second);
  assert.equal(document.activeElement, second);

  // Sem dizer para onde, volta para o mesmo.
  change(() => { second.disabled = true; });
  change(() => { first.disabled = false; });
  assert.equal(document.activeElement, shelter);
  change(() => { second.disabled = false; });
  assert.equal(document.activeElement, second);

  // Quem foi para outro lugar enquanto isso fica onde está.
  change(() => { second.disabled = true; });
  const elsewhere = document.body.children[0];
  elsewhere.focus();
  change(() => { second.disabled = false; });
  assert.equal(document.activeElement, elsewhere);
});

// ----- Copiar -----

test("copiar diz como foi, no botão, e volta ao que era", async (t) => {
  const { node, icon, click } = open(t, { label: "Copiar resumo", iconName: "copy" });
  const copied = [];
  window.localFlow = { copyText: async (text) => { copied.push(text); } };
  wireCopy(node, () => "resumo");
  await click();
  assert.deepEqual(copied, ["resumo"]);
  assert.equal(node.textContent, "Copiado");
  assert.equal(icon(), "#icon-check");
  t.mock.timers.tick(1_600);
  assert.equal(node.textContent, "Copiar resumo");
  assert.equal(icon(), "#icon-copy");
  assert.equal(node.classList.contains("is-done"), false);
});

test("botão só de ícone conta o resultado pelo nome", async (t) => {
  const { node, icon, click } = open(t, { iconName: "copy", title: "Copiar" });
  window.localFlow = { copyText: async () => { throw new Error("ocupada"); } };
  wireCopy(node, () => "texto");
  await click();
  assert.equal(node.getAttribute("aria-label"), "Não copiou");
  assert.equal(icon(), "#icon-alert");
  t.mock.timers.tick(1_600);
  assert.equal(node.getAttribute("aria-label"), "Copiar");
});

test("sem texto, copiar não faz nada", async (t) => {
  const { node, click } = open(t, { label: "Copiar", iconName: "copy" });
  window.localFlow = { copyText: async () => assert.fail("não havia texto") };
  wireCopy(node, () => "");
  await click();
  assert.equal(node.textContent, "Copiar");
});

// ----- Confirmar -----

test("o que apaga pergunta uma vez, e a pergunta some sozinha", async (t) => {
  const { node, click } = open(t, { label: "Limpar histórico" });
  let done = 0;
  wireConfirm(node, () => "Apagar as 3 transcrições?", async () => { done += 1; });
  await click();
  assert.equal(node.textContent, "Apagar as 3 transcrições?");
  assert.equal(node.classList.contains("is-armed"), true);
  t.mock.timers.tick(4_000);
  assert.equal(node.textContent, "Limpar histórico");
  // Depois que a pergunta some, o próximo clique pergunta de novo.
  await click();
  assert.equal(done, 0);
  await click();
  assert.equal(done, 1);
  assert.equal(node.textContent, "Limpar histórico");
});

test("clique duplo no que apaga só pergunta", async (t) => {
  const { node, click } = open(t, { label: "Excluir" });
  let removed = 0;
  wireConfirm(node, "Excluir?", async () => { removed += 1; });
  await click(1);
  await click(2);
  assert.equal(node.textContent, "Excluir?");
  assert.equal(removed, 0);
  await click(1);
  assert.equal(removed, 1);
});

test("enquanto apaga, outro clique não apaga de novo", async (t) => {
  const { node, click } = open(t, { label: "Excluir" });
  const work = deferred();
  let started = 0;
  wireConfirm(node, "Excluir?", () => { started += 1; return work.promise; });
  await click();
  await click();
  await click();
  await click();
  assert.equal(started, 1);
  work.resolve();
  await settle();
  await click();
  assert.equal(node.textContent, "Excluir?");
});

test("falha ao apagar é dita no botão", async (t) => {
  const { node, click } = open(t, { iconName: "trash", title: "Excluir" });
  node.append(element("span", "button-label"));
  wireConfirm(node, "Excluir?", async () => { throw new Error("arquivo em uso"); });
  await click();
  assert.equal(node.getAttribute("aria-label"), "Excluir?");
  await click();
  assert.equal(node.textContent, "Não foi possível");
  t.mock.timers.tick(4_000);
  assert.equal(node.textContent, "");
  assert.equal(node.getAttribute("aria-label"), "Excluir");
});
