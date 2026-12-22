import assert from "node:assert/strict";
import test from "node:test";
import { installFakeDom, settle } from "./fake-dom.mjs";
import { button } from "../src/renderer/dom.js";
import { createLastTranscription } from "../src/renderer/last-transcription.js";

const NOW = new Date(2026, 11, 22, 15, 4).getTime();

function open(t) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: NOW });
  const dom = installFakeDom();
  const { document } = dom;
  const card = document.createElement("section");
  const [text, meta] = [document.createElement("p"), document.createElement("p")];
  const copyButton = button({ label: "Copiar", iconName: "copy" });
  const originalButton = button({ label: "Copiar original", iconName: "copy" });
  card.append(meta, originalButton, copyButton, text);
  document.body.append(card);
  const state = { copied: [], busy: false };
  window.localFlow = {
    async copyText(value) {
      if (state.busy) throw new Error("ocupada");
      state.copied.push(value);
    },
  };
  const last = createLastTranscription({ card, text, meta, copyButton, originalButton });
  return { ...dom, card, text, meta, copyButton, originalButton, state, last, async click(node) { node.click(); await settle(); } };
}
const RECORD = { id: "a", text: "Abre o Supabase agora", at: NOW };

test("mostra o texto, quando foi dito, o tamanho e o que aconteceu com ele", (t) => {
  const { last, text, meta, card, copyButton, originalButton } = open(t);
  last.show(null);
  assert.equal(meta.textContent, "Nenhuma transcrição ainda.");
  assert.equal(card.classList.contains("is-empty"), true);
  assert.equal(copyButton.disabled, true);
  last.show(RECORD, "colado");
  assert.equal(text.textContent, "Abre o Supabase agora");
  assert.equal(meta.textContent, "Hoje, 15:04 · 4 palavras · colado");
  assert.equal(last.id, "a");
  assert.equal(copyButton.disabled, false);
  assert.equal(originalButton.hidden, true);
});

test("no dia seguinte, hoje vira ontem e o resto da linha fica", (t) => {
  const { last, meta } = open(t);
  last.show(RECORD, "colado");
  t.mock.timers.setTime(NOW + 86_400_000);
  last.refreshDay();
  assert.equal(meta.textContent, "Ontem, 15:04 · 4 palavras · colado");
  assert.equal(meta.title, meta.textContent);
});

test("clicar no cartão copia, avisa por um instante e volta ao que dizia", async (t) => {
  const { last, card, meta, state, click } = open(t);
  last.show(RECORD);
  const resting = meta.textContent;
  await click(card);
  assert.deepEqual(state.copied, ["Abre o Supabase agora"]);
  assert.equal(meta.textContent, "Copiado. É só dar Ctrl + V.");
  t.mock.timers.tick(1_800);
  assert.equal(meta.textContent, resting);
});

test("selecionar um pedaço do texto não copia tudo por cima", async (t) => {
  const { last, card, text, state, click } = open(t);
  last.show(RECORD);
  window.getSelection = () => ({ isCollapsed: false, anchorNode: text, focusNode: text, toString: () => "Supabase" });
  await click(card);
  assert.deepEqual(state.copied, []);
});

test("área de transferência ocupada é dita, no botão e na linha", async (t) => {
  const { last, copyButton, meta, state, click } = open(t);
  last.show(RECORD);
  state.busy = true;
  await click(copyButton);
  assert.equal(copyButton.textContent, "Não copiou");
  assert.match(meta.textContent, /ocupada\. Tente de novo/);
});

test("o original só é oferecido quando a revisão mudou o texto", async (t) => {
  const { last, originalButton, state, click } = open(t);
  last.show({ ...RECORD, originalText: "abre o super base agora" });
  assert.equal(originalButton.hidden, false);
  await click(originalButton);
  assert.deepEqual(state.copied, ["abre o super base agora"]);
  last.show({ ...RECORD, originalText: RECORD.text });
  assert.equal(originalButton.hidden, true);
});

test("um ditado que chega durante o aviso de copiado aparece na hora", async (t) => {
  const { last, card, meta, click } = open(t);
  last.show(RECORD);
  await click(card);
  last.show({ id: "b", text: "Outro", at: NOW }, "colado");
  assert.equal(meta.textContent, "Hoje, 15:04 · 1 palavra · colado");
  t.mock.timers.tick(5_000);
  assert.equal(meta.textContent, "Hoje, 15:04 · 1 palavra · colado");
});

test("a correção feita no histórico é o texto que vale", (t) => {
  const { last, text } = open(t);
  last.show({ ...RECORD, correctedText: "Abra o Supabase agora" });
  assert.equal(text.textContent, "Abra o Supabase agora");
});
