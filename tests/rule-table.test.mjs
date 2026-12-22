import assert from "node:assert/strict";
import test from "node:test";
import { installFakeDom } from "./fake-dom.mjs";
import { createRuleTable, ruleRowIssues, rowsToRules } from "../src/renderer/rule-table.js";

const keys = { sourceKey: "from", targetKey: "to" };

test("linhas viram regras; origem vazia é rascunho e fica de fora", () => {
  assert.deepEqual(
    rowsToRules([
      { source: "  zap ", target: " WhatsApp " },
      { source: "", target: "sobra" },
      { source: "tipo", target: "" },
    ], keys),
    [{ from: "zap", to: "WhatsApp" }, { from: "tipo", to: "" }],
  );
});

// Snippets guardam quebras de linha de verdade: sem a sintaxe \n.
test("snippet mantém as quebras de linha internas", () => {
  assert.deepEqual(
    rowsToRules([{ source: "assinatura", target: "Abraço,\r\nThiago\n" }], {
      sourceKey: "trigger",
      targetKey: "expansion",
    }),
    [{ trigger: "assinatura", expansion: "Abraço,\nThiago" }],
  );
});

// Hoje o normalizador descarta essas linhas em silêncio; a tabela explica.
test("aponta as linhas que seriam ignoradas", () => {
  assert.deepEqual(
    ruleRowIssues([
      { source: "zap", target: "WhatsApp" },
      { source: "ZAP", target: "Zap" },
      { source: "igual", target: "igual" },
      { source: "", target: "" },
      { source: "vazio", target: "  " },
    ], { allowEmptyTarget: false }),
    [null, "duplicate", "same", null, "empty-target"],
  );
  assert.equal(
    ruleRowIssues([{ source: "tipo", target: "" }], { allowEmptyTarget: true })[0],
    null,
  );
});

function table({ maxRows = 5, rules = [] } = {}) {
  const dom = installFakeDom();
  const container = dom.document.createElement("div");
  dom.document.body.append(container);
  let saves = 0;
  const rulesTable = createRuleTable({
    container,
    ...keys,
    sourceLabel: "Trecho dito",
    targetLabel: "Como escrever",
    addLabel: "Adicionar substituição",
    allowEmptyTarget: true,
    maxRows,
    onChange: () => { saves += 1; },
  });
  rulesTable.set(rules);
  const all = (selector) => container.querySelectorAll(selector);
  const type = (input, value) => {
    input.value = value;
    input.dispatchEvent(new dom.Event("input", { bubbles: true }));
  };
  return { ...dom, rulesTable, all, type, saves: () => saves };
}

const THREE = [{ from: "zap", to: "WhatsApp" }, { from: "tipo", to: "" }, { from: "vc", to: "você" }];

test("regra só com destino é apontada, e a linha vazia não", () => {
  assert.deepEqual(
    ruleRowIssues([{ source: "", target: "sobra" }, { source: " ", target: "" }], { allowEmptyTarget: true }),
    ["missing-source", null],
  );
  const { all, type } = table({ rules: [{ from: "zap", to: "WhatsApp" }] });
  const note = all(".rule-issue")[0];
  assert.equal(note.hidden, true);
  type(all(".rule-source")[0], "");
  assert.equal(note.hidden, false);
  assert.equal(note.dataset.tone, "warning");
  assert.match(note.textContent, /Falta "Trecho dito"/);
  assert.equal(all(".rule-source")[0].getAttribute("aria-invalid"), "true");
  assert.equal(all(".rule-source")[0].getAttribute("aria-describedby"), note.id);
  assert.equal(all(".rule-target")[0].getAttribute("aria-invalid"), "false");
});

test("o botão de remover diz qual regra remove, mesmo depois de editada", () => {
  const { all, type } = table({ rules: THREE });
  const button = all(".rule-remove")[0];
  assert.equal(button.getAttribute("aria-label"), "Remover regra zap");
  type(all(".rule-source")[0], "zapzap");
  assert.equal(button.getAttribute("aria-label"), "Remover regra zapzap");
  type(all(".rule-source")[0], "");
  assert.equal(button.getAttribute("aria-label"), "Remover regra vazia");
});

test("remover leva o foco ao vizinho e, sem vizinho, ao botão de adicionar", () => {
  const { all, document } = table({ rules: THREE });
  all(".rule-remove")[1].click();
  assert.equal(document.activeElement.getAttribute("aria-label"), "Remover regra vc");
  document.activeElement.click();
  assert.equal(document.activeElement.getAttribute("aria-label"), "Remover regra zap");
  document.activeElement.click();
  assert.equal(document.activeElement, all(".rule-add")[0]);
});

test("desfazer devolve a regra ao lugar e salva", () => {
  const { all, rulesTable, document, saves } = table({ rules: THREE });
  all(".rule-remove")[1].click();
  assert.equal(rulesTable.get().length, 2);
  assert.match(all(".rule-undo")[0].textContent, /Regra "tipo" removida\./);
  all(".rule-undo")[0].querySelector("button").click();
  assert.deepEqual(rulesTable.get(), THREE);
  assert.equal(document.activeElement.value, "tipo");
  assert.equal(saves(), 2);
  assert.equal(all(".rule-undo")[0].children.length, 0);
});

test("o desfazer some sozinho, mas não enquanto está com o foco", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { all, document } = table({ rules: THREE });
  all(".rule-remove")[0].click();
  const area = all(".rule-undo")[0];
  area.querySelector("button").focus();
  t.mock.timers.tick(8000);
  assert.equal(area.children.length, 1);
  document.moveFocus(null);
  t.mock.timers.tick(8000);
  assert.equal(area.children.length, 0);
});

test("tabela cheia de novo não deixa um desfazer sem lugar", () => {
  const { all } = table({ rules: THREE, maxRows: 3 });
  assert.equal(all(".rule-add")[0].disabled, true);
  all(".rule-remove")[0].click();
  assert.equal(all(".rule-undo")[0].children.length, 1);
  all(".rule-add")[0].click();
  assert.equal(all(".rule-undo")[0].children.length, 0);
});

test("add inclui uma regra sem mexer nas linhas pela metade, e volta atrás", () => {
  const { all, rulesTable, type, saves } = table({ rules: [{ from: "zap", to: "WhatsApp" }], maxRows: 2 });
  type(all(".rule-source")[0], "");
  const undo = rulesTable.add({ from: "vc", to: "você" });
  assert.equal(all(".rule-target")[0].value, "WhatsApp");
  assert.deepEqual(rulesTable.get(), [{ from: "vc", to: "você" }]);
  assert.equal(saves(), 1);
  assert.equal(rulesTable.add({ from: "a", to: "b" }), null);
  undo();
  assert.deepEqual(rulesTable.get(), []);
  assert.equal(all(".rule-target")[0].value, "WhatsApp");
});
