import assert from "node:assert/strict";
import test from "node:test";
import { installFakeDom } from "./fake-dom.mjs";
import { createListSearch } from "../src/renderer/list-search.js";

function open(t) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { Event } = installFakeDom();
  const input = document.createElement("input");
  input.id = "historySearch";
  let changes = 0;
  let news = 0;
  const search = createListSearch(input, () => { changes += 1; }, () => { news += 1; });
  return {
    search,
    changes: () => changes,
    news: () => news,
    type(text) {
      input.value = text;
      input.dispatchEvent(new Event("input"));
    },
  };
}

test("a lista só é refeita quando a digitação dá uma pausa", (t) => {
  const { type, changes } = open(t);
  for (const text of ["r", "re", "reu"]) {
    type(text);
    t.mock.timers.tick(100);
  }
  assert.equal(changes(), 0);
  t.mock.timers.tick(20);
  assert.equal(changes(), 1);
});

test("o resultado é dito uma vez, depois que a digitação termina", (t) => {
  const { type, news } = open(t);
  type("re");
  t.mock.timers.tick(500);
  type("reu");
  t.mock.timers.tick(599);
  assert.equal(news(), 0);
  t.mock.timers.tick(1);
  assert.equal(news(), 1);
  // Sem busca, não há resultado a dizer.
  type("");
  t.mock.timers.tick(1_000);
  assert.equal(news(), 1);
});

test("procura em qualquer um dos textos, sem acento e sem maiúscula", (t) => {
  const { search, type } = open(t);
  assert.equal(search.active, false);
  assert.equal(search.matches([]), true);
  type("  ");
  assert.equal(search.active, false);
  type("Orçamento ");
  assert.equal(search.active, true);
  assert.equal(search.matches([null, "o ORCAMENTO saiu"]), true);
  assert.equal(search.matches(["outro assunto", undefined]), false);
});

// O realce usa a API do Chromium: o texto da página não é tocado.
test("marca cada trecho encontrado, na posição do texto original", (t) => {
  const { search, type } = open(t);
  const painted = new Map();
  const ranges = class {
    setStart(node, at) { this.start = at; this.node = node; }
    setEnd(_node, at) { this.end = at; }
  };
  Object.assign(globalThis, {
    CSS: { highlights: painted }, Range: ranges, Highlight: class { constructor(...items) { this.items = items; } },
  });
  t.after(() => { for (const name of ["CSS", "Range", "Highlight"]) delete globalThis[name]; });
  const node = document.createElement("p");
  node.textContent = "Reunião de reunião";
  type("reuniao");
  search.mark([node]);
  const found = painted.get("search-historySearch").items;
  assert.deepEqual(found.map(({ start, end }) => [start, end]), [[0, 7], [11, 18]]);
  type("");
  search.mark([node]);
  assert.equal(painted.get("search-historySearch").items.length, 0);
});
