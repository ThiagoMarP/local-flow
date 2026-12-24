import assert from "node:assert/strict";
import test from "node:test";
import { deferred, installFakeDom, settle } from "./fake-dom.mjs";
import { createHistoryController, versionsOf } from "../src/renderer/history-controller.js";

// 22/12/2026, a Tuesday, in the time zone of whoever runs the test.
const NOW = new Date(2026, 11, 22, 15).getTime();
const DAY_MS = 86_400_000;
const ITEMS = [
  { id: "c", text: "Manda para a Vercel hoje.", originalText: "manda pra versel hoje", at: NOW - 60_000 },
  { id: "b", text: "Reunião às três.", at: NOW - 120_000 },
  { id: "a", text: "Café com a Júlia", at: NOW - DAY_MS },
];

async function open(t, items = ITEMS) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: NOW });
  const dom = installFakeDom();
  const { document } = dom;
  const make = (tag, className = "") => {
    const node = document.createElement(tag);
    node.className = className;
    document.body.append(node);
    return node;
  };
  const [list, count, search] = [make("div"), make("span"), make("input")];
  const clearButton = make("button");
  const label = document.createElement("span");
  label.className = "button-label";
  label.textContent = "Limpar histórico";
  clearButton.append(label);

  const state = { items: structuredClone(items), copied: [], rules: [], removed: [], corrected: [], said: [], ruleError: "" };
  const refuse = (error) => { throw new Error(`Error invoking remote method 'x': Error: ${error}`); };
  window.localFlow = {
    getTranscriptionHistory: async () => structuredClone(state.items),
    async saveTranscriptionCorrection(id, text) {
      if (!text.trim()) refuse("A correção não pode ficar vazia.");
      const item = state.items.find((entry) => entry.id === id);
      item.correctedText = text.trim();
      return structuredClone(item);
    },
    async removeTranscription(id) {
      state.items = state.items.filter((entry) => entry.id !== id);
      return structuredClone(state.items);
    },
    async clearTranscriptionHistory() { state.items = []; },
    async copyText(text) { state.copied.push(text); },
  };
  const controller = createHistoryController({
    list, count, search, clearButton,
    async addReplacementRule(from, to) {
      if (state.ruleError) throw new Error(state.ruleError);
      state.rules.push([from, to]);
    },
    onCorrected: (item) => state.corrected.push(item.correctedText),
    onRemoved: (left) => state.removed.push(left.length),
    onAnnounce: (text) => state.said.push(text),
  });
  await controller.load();
  const rows = () => list.querySelectorAll(".history-row");
  return {
    ...dom, list, count, search, clearButton, controller, state, rows,
    texts: () => rows().map((row) => row.querySelector(".history-text").textContent),
    days: () => list.querySelectorAll("h2").map((title) => title.textContent),
    async click(node) { node.click(); await settle(); },
    async look(text) {
      search.value = text;
      search.dispatchEvent(new dom.Event("input"));
      t.mock.timers.tick(120);
      await settle();
    },
    async edit(row, text) {
      row.querySelector('[title="Editar"]').click();
      const input = row.querySelector(".history-editor-text");
      if (text !== undefined) input.value = text;
      return input;
    },
  };
}

test("os ditados ficam em dias, com o total de cada um", async (t) => {
  const { days, texts, count, list } = await open(t);
  assert.deepEqual(days(), ["Hoje", "Ontem"]);
  assert.deepEqual(texts(), ["Manda para a Vercel hoje.", "Reunião às três.", "Café com a Júlia"]);
  assert.equal(count.textContent, "3");
  assert.deepEqual(list.querySelectorAll("header p").map((node) => node.textContent), [
    "2 ditados · 8 palavras", "1 ditado · 4 palavras",
  ]);
});

test("a busca ignora acento, acha no texto original e diz quantos sobraram", async (t) => {
  const { look, texts, count, list, clearButton } = await open(t);
  await look("reuniao");
  assert.deepEqual(texts(), ["Reunião às três."]);
  assert.equal(count.textContent, "1 de 3");
  await look("VERSEL");
  assert.deepEqual(texts(), ["Manda para a Vercel hoje."]);
  await look("nada disso");
  assert.match(list.textContent, /Nenhuma transcrição com esse texto/);
  // O botão apaga tudo, não só o que a busca mostra.
  assert.equal(clearButton.disabled, false);
});

test("quem ouve a tela sabe quantos a busca achou e de qual ditado é cada botão", async (t) => {
  const { look, state, rows } = await open(t);
  for (const text of ["a", "reuniao", "nada disso", ""]) {
    await look(text);
    t.mock.timers.tick(1_000);
  }
  assert.deepEqual(state.said, [
    "3 transcrições encontradas", "1 transcrição encontrada", "Nenhuma transcrição com esse texto",
  ]);
  assert.deepEqual(rows()[0].querySelector(".history-actions").children.map((node) => node.getAttribute("aria-label")), [
    "Ver as versões do ditado de 14:59", "Copiar o ditado de 14:59", "Editar o ditado de 14:59", "Excluir o ditado de 14:59",
  ]);
});

test("sem ditados, a tela diz como fazer o primeiro", async (t) => {
  const { list, clearButton } = await open(t, []);
  assert.match(list.textContent, /Nenhuma transcrição ainda/);
  assert.match(list.textContent, /só neste computador/);
  assert.equal(clearButton.disabled, true);
});

test("um ditado novo não fecha o editor nem perde o que foi digitado", async (t) => {
  const { controller, state, rows, edit, document } = await open(t);
  const row = rows()[1];
  const input = await edit(row, "Reunião às quatro, na sala");
  state.items.unshift({ id: "d", text: "Chegou agora", at: NOW });
  await controller.load();
  assert.equal(rows().length, 4);
  assert.equal(rows()[2], row);
  assert.equal(row.querySelector(".history-editor-text"), input);
  assert.equal(input.value, "Reunião às quatro, na sala");
  assert.equal(document.activeElement, input);
});

test("salvar mantém o foco no botão, e apertar outro enquanto isso não salva de novo", async (t) => {
  const { rows, edit, click, state, document } = await open(t);
  const [row] = rows();
  const answer = deferred();
  const asked = [];
  window.localFlow.saveTranscriptionCorrection = (id, text) => {
    asked.push(text);
    return answer.promise;
  };
  await edit(row, "Manda amanhã.");
  const [save, saveAndCopy] = row.querySelector(".history-editor-actions").children;
  save.focus();
  await click(save);
  await click(saveAndCopy);
  assert.deepEqual(asked, ["Manda amanhã."]);
  assert.equal(save.getAttribute("aria-disabled"), "true");
  assert.equal(document.activeElement, save);
  answer.resolve({ ...ITEMS[0], correctedText: "Manda amanhã." });
  await settle();
  assert.equal(save.getAttribute("aria-disabled"), null);
  assert.equal(document.activeElement, save);
  assert.deepEqual(state.copied, []);
});

test("corrigir muda o texto da linha e guarda as versões", async (t) => {
  const { rows, edit, click, state } = await open(t);
  const row = rows()[0];
  await edit(row, "Manda para a Vercel amanhã.");
  await click(row.querySelector(".history-editor-actions .primary"));
  assert.equal(row.querySelector(".history-text").textContent, "Manda para a Vercel amanhã.");
  assert.deepEqual(state.corrected, ["Manda para a Vercel amanhã."]);
  assert.match(row.querySelector(".history-editor-feedback").textContent, /Correção salva/);

  await click(row.querySelector('[title="Ver as versões"]'));
  const chips = row.querySelector(".history-versions").children;
  assert.deepEqual(chips.map((chip) => chip.textContent), ["Final", "Inicial", "Original"]);
  await click(chips[2]);
  assert.equal(row.querySelector(".history-text").textContent, "manda pra versel hoje");
  assert.deepEqual(chips.map((chip) => chip.getAttribute("aria-pressed")), ["false", "false", "true"]);
  // Fechar as versões volta ao texto que vale.
  await click(row.querySelector('[title="Ver as versões"]'));
  assert.equal(row.querySelector(".history-text").textContent, "Manda para a Vercel amanhã.");
});

test("ler a lista de novo não tira o foco da versão escolhida", async (t) => {
  const { controller, rows, click, document } = await open(t);
  const [row] = rows();
  await click(row.querySelector('[title="Ver as versões"]'));
  const original = row.querySelector(".history-versions").children[1];
  original.focus();
  await click(original);
  await controller.load();
  assert.equal(document.activeElement, original);
  assert.equal(original.getAttribute("aria-pressed"), "true");
  assert.equal(row.querySelector(".history-text").textContent, "manda pra versel hoje");
});

test("correção recusada diz o motivo e mantém o que foi digitado", async (t) => {
  const { rows, edit, click, state } = await open(t);
  const input = await edit(rows()[0], "  ");
  await click(rows()[0].querySelector(".history-editor-actions .primary"));
  const feedback = rows()[0].querySelector(".history-editor-feedback");
  assert.equal(feedback.textContent, "A correção não pode ficar vazia.");
  assert.equal(feedback.classList.contains("error"), true);
  assert.equal(input.value, "  ");
  assert.deepEqual(state.corrected, []);
});

test("salvar e copiar leva o texto corrigido", async (t) => {
  const { rows, edit, click, state } = await open(t);
  await edit(rows()[1], "Reunião às quatro.");
  await click(rows()[1].querySelector(".history-editor-actions").children[1]);
  assert.deepEqual(state.copied, ["Reunião às quatro."]);
});

test("corrigir um nome sugere a regra para os próximos ditados", async (t) => {
  const { rows, edit, click, state, document } = await open(t, [{ id: "x", text: "Abre o super base agora", at: NOW }]);
  const [row] = rows();
  await edit(row, "Abre o Supabase agora");
  await click(row.querySelector(".history-editor-actions .primary"));
  const rule = row.querySelector("details.history-rule");
  assert.equal(rule.open, true);
  // Num ditado perto do fim da tela, os campos e os botões vêm para dentro dela.
  assert.equal(rule.scrolled, true);
  assert.equal(row.querySelector(".history-editor").scrolled, true);
  const [wrong, right] = rule.querySelectorAll("input");
  assert.deepEqual([wrong.value, right.value], ["super base", "Supabase"]);

  state.ruleError = "Já existe uma regra para esse trecho.";
  await click(rule.querySelector("button"));
  assert.equal(row.querySelector(".history-editor-feedback").textContent, state.ruleError);
  assert.equal(rule.open, true);
  state.ruleError = "";
  rule.querySelector("button").focus();
  await click(rule.querySelector("button"));
  assert.deepEqual(state.rules, [["super base", "Supabase"]]);
  assert.equal(rule.open, false);
  // O botão se fechou junto: o foco fica no título, que continua na tela.
  assert.equal(document.activeElement, rule.querySelector("summary"));
});

test("Esc fecha o editor só quando não há nada a perder", async (t) => {
  const { rows, edit, press, document } = await open(t);
  const [row] = rows();
  const input = await edit(row, "Texto pela metade");
  press(input, "Escape");
  assert.ok(row.querySelector(".history-editor"));
  input.value = "Manda para a Vercel hoje.";
  assert.equal(press(input, "Escape").propagationStopped, true);
  assert.equal(row.querySelector(".history-editor"), null);
  assert.equal(document.activeElement, row.querySelector('[title="Editar"]'));
});

test("excluir pergunta antes, apaga só aquele e leva o foco ao vizinho", async (t) => {
  const { rows, click, texts, state, document, search } = await open(t);
  const remove = () => rows()[1].querySelector('.danger');
  await click(remove());
  assert.equal(remove().textContent, "Excluir?");
  assert.equal(state.items.length, 3);
  await click(remove());
  assert.deepEqual(texts(), ["Manda para a Vercel hoje.", "Café com a Júlia"]);
  assert.deepEqual(state.removed, [2]);
  assert.equal(document.activeElement, rows()[1].querySelector(".danger"));

  for (let left = 2; left > 0; left -= 1) {
    await click(rows()[0].querySelector(".danger"));
    await click(rows()[0].querySelector(".danger"));
  }
  assert.equal(document.activeElement, search);
});

test("limpar conta tudo o que vai sumir, mesmo com a busca aberta", async (t) => {
  const { clearButton, click, look, state, list } = await open(t);
  await look("júlia");
  await click(clearButton);
  assert.equal(clearButton.textContent, "Apagar as 3 transcrições?");
  await click(clearButton);
  assert.deepEqual(state.items, []);
  assert.deepEqual(state.removed, [0]);
  assert.match(list.textContent, /Nenhuma transcrição ainda/);
});

test("uma leitura antiga que chega depois não desfaz a exclusão", async (t) => {
  const { controller, rows, click } = await open(t);
  const slow = deferred();
  const read = window.localFlow.getTranscriptionHistory;
  const before = await read();
  window.localFlow.getTranscriptionHistory = () => slow.promise;
  const loading = controller.load();
  await click(rows()[0].querySelector(".danger"));
  await click(rows()[0].querySelector(".danger"));
  slow.resolve(before);
  await loading;
  assert.equal(rows().length, 2);
});

test("clicar no texto copia, e selecionar um pedaço não", async (t) => {
  const { rows, click, state } = await open(t);
  const text = rows()[2].querySelector(".history-text");
  await click(text);
  assert.deepEqual(state.copied, ["Café com a Júlia"]);
  window.getSelection = () => ({ isCollapsed: false, anchorNode: text, focusNode: text, toString: () => "Café" });
  await click(text);
  assert.equal(state.copied.length, 1);
});

test("ir para um dia abandona a busca e leva o foco ao título dele", async (t) => {
  const { controller, look, search, document, texts } = await open(t);
  await look("vercel");
  assert.equal(controller.reveal("2026-12-21"), true);
  assert.equal(search.value, "");
  assert.equal(texts().length, 3);
  assert.equal(document.activeElement.textContent, "Ontem");
  assert.equal(controller.reveal("2026-12-01"), false);
});

test("as versões só aparecem quando existe diferença", () => {
  const ids = (item) => versionsOf(item).map((version) => version.id);
  assert.deepEqual(ids({ text: "a", originalText: "a" }), ["final"]);
  assert.deepEqual(ids({ text: "a", originalText: "b" }), ["final", "raw"]);
  assert.deepEqual(ids({ text: "a", correctedText: "c" }), ["final", "initial"]);
});
