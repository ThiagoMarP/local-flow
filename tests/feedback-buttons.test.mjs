import assert from "node:assert/strict";
import test from "node:test";
import { deferred, installFakeDom, settle } from "./fake-dom.mjs";
import { wireConfirm } from "../src/renderer/confirm-button.js";
import { wireCopy } from "../src/renderer/copy-button.js";
import { button, element } from "../src/renderer/dom.js";

function open(t, options) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  installFakeDom();
  const node = button(options);
  document.body.append(node);
  const icon = () => node.querySelector("use").getAttribute("href");
  return { node, icon, async click() { node.click(); await settle(); } };
}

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
