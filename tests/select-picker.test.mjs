import assert from "node:assert/strict";
import test from "node:test";
import { byId, installFakeDom } from "./fake-dom.mjs";
import * as pickerModule from "../src/renderer/select-picker.js";

const { createSelectPickers, menuPlacement } = pickerModule;
const MODELS = [
  ["fast", "Rápido"],
  ["standard", "Padrão"],
  ["accurate", "Preciso", { disabled: true }],
  ["parakeet", "Parakeet"],
  ["agua", "Água"],
];

function setup(options = MODELS) {
  const dom = installFakeDom();
  const select = dom.field("profileSelect", options, "Modelo de voz");
  const changes = [];
  select.addEventListener("change", () => changes.push(select.value));
  const pickers = createSelectPickers([select]);
  const trigger = byId("profileSelectTrigger");
  const menu = byId("profileSelectMenu");
  trigger.focus();
  const activeText = () => {
    const id = trigger.getAttribute("aria-activedescendant");
    return id ? byId(id).children[0].textContent : null;
  };
  return { ...dom, select, changes, pickers, trigger, menu, activeText, key: (name, init) => dom.press(trigger, name, init) };
}

test("abrir e andar pela lista mantém o foco no gatilho", () => {
  const { document, trigger, menu, key, activeText } = setup();
  key("ArrowDown");
  assert.equal(menu.hidden, false);
  assert.equal(trigger.getAttribute("aria-expanded"), "true");
  assert.equal(document.activeElement, trigger);
  assert.equal(activeText(), "Rápido");
  key("ArrowDown");
  assert.equal(activeText(), "Padrão");
  key("ArrowDown");
  assert.equal(activeText(), "Parakeet", "pula a opção indisponível");
  key("End");
  assert.equal(activeText(), "Água");
  key("ArrowDown");
  assert.equal(activeText(), "Rápido", "dá a volta");
  key("ArrowUp");
  assert.equal(activeText(), "Água");
  key("Home");
  assert.equal(activeText(), "Rápido");
  assert.equal(document.activeElement, trigger);
});

test("Enter e Espaço escolhem, e só avisam quando o valor muda", () => {
  const { select, changes, key, menu, trigger } = setup();
  key("Enter");
  key("ArrowDown");
  key("Enter");
  assert.equal(select.value, "standard");
  assert.equal(byId("profileSelectValue").textContent, "Padrão");
  assert.equal(menu.hidden, true);
  assert.equal(trigger.getAttribute("aria-activedescendant"), null);
  key(" ");
  key(" ");
  assert.deepEqual(changes, ["standard"]);
});

test("Esc fecha sem escolher e não vaza; fechado, passa adiante", () => {
  const { key, menu, changes } = setup();
  key("ArrowDown");
  key("ArrowDown");
  const escape = key("Escape");
  assert.equal(menu.hidden, true);
  assert.equal(escape.propagationStopped, true);
  assert.deepEqual(changes, []);
  assert.equal(key("Escape").defaultPrevented, false);
});

test("Tab fecha sem escolher e deixa o foco seguir", () => {
  const { key, menu, changes } = setup();
  key("ArrowDown");
  key("ArrowDown");
  assert.equal(key("Tab").defaultPrevented, false);
  assert.equal(menu.hidden, true);
  assert.deepEqual(changes, []);
});

test("busca por digitação ignora acento, junta letras e pula indisponíveis", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { key, activeText } = setup();
  key("a");
  assert.equal(activeText(), "Água");
  t.mock.timers.tick(600);
  key("p");
  assert.equal(activeText(), "Padrão");
  key("p");
  assert.equal(activeText(), "Parakeet", "a mesma letra vai para a próxima");
  t.mock.timers.tick(600);
  key("p"); key("a"); key("r");
  assert.equal(activeText(), "Parakeet");
});

test("atalhos com Ctrl não são capturados", () => {
  const { key, menu } = setup();
  assert.equal(key("f", { ctrlKey: true }).defaultPrevented, false);
  assert.equal(menu.hidden, true);
});

// Achado 10: plugar um microfone com a lista aberta soltava o foco no <body>.
test("opções trocadas com a lista aberta preservam foco e posição", () => {
  const { document, select, pickers, key, activeText, trigger, menu } = setup();
  key("ArrowDown");
  key("ArrowDown");
  const added = document.createElement("option");
  added.value = "novo";
  added.textContent = "Novo";
  select.insertBefore(added, select.children[0]);
  pickers.sync();
  assert.equal(menu.hidden, false);
  assert.equal(document.activeElement, trigger);
  assert.equal(activeText(), "Padrão");
  key("ArrowDown");
  assert.equal(activeText(), "Parakeet");
});

test("campo travado no meio devolve o foco ao destravar", () => {
  const { document, select, pickers, key, trigger, menu } = setup();
  key("ArrowDown");
  select.disabled = true;
  pickers.sync();
  assert.equal(menu.hidden, true);
  assert.equal(document.activeElement, document.body);
  select.disabled = false;
  pickers.sync();
  assert.equal(document.activeElement, trigger);
});

test("clicar fora ou sair do campo fecha; rolar só fecha se o campo se mover", () => {
  const { document, key, menu, trigger, Event } = setup();
  key("ArrowDown");
  document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  assert.equal(menu.hidden, true);
  key("ArrowDown");
  document.body.dispatchEvent(new Event("scroll"));
  assert.equal(menu.hidden, false);
  trigger.rect.top -= 40;
  document.body.dispatchEvent(new Event("scroll"));
  assert.equal(menu.hidden, true);
  key("ArrowDown");
  document.moveFocus(null);
  assert.equal(menu.hidden, true);
});

test("opção com nota mostra a nota na lista e no campo fechado", () => {
  const { select, pickers } = setup();
  select.options[0].dataset.note = "não baixado";
  pickers.sync();
  assert.equal(byId("profileSelectValue").textContent, "Rápido (não baixado)");
  assert.equal(byId("profileSelectOption0").querySelector(".select-note").textContent, "não baixado");
});

test("opção com detalhe mostra o detalhe só na lista", () => {
  const { select, pickers } = setup();
  select.options[0].dataset.detail = "sem IA";
  pickers.sync();
  assert.equal(byId("profileSelectValue").textContent, "Rápido");
  assert.equal(byId("profileSelectOption0").querySelector(".select-note").textContent, "sem IA");
});

test("a lista é medida na largura final, em que um nome longo ocupa duas linhas", () => {
  const { menu, key } = setup();
  const border = menu.offsetHeight - menu.clientHeight;
  Object.defineProperty(menu, "scrollHeight", { get: () => (menu.style.width === "200px" ? 190 : 170) });
  key("ArrowDown");
  assert.equal(menu.style.maxHeight, `${190 + border}px`);
});

test("a lista abre para cima sem espaço embaixo e nunca passa da janela", () => {
  const viewport = { width: 900, height: 700 };
  const down = menuPlacement({ top: 100, bottom: 130, left: 20, width: 200 }, 200, viewport);
  assert.deepEqual(down, { top: 136, left: 20, width: 200, height: 200 });
  const up = menuPlacement({ top: 600, bottom: 630, left: 20, width: 200 }, 200, viewport);
  assert.equal(up.top + up.height, 594);
  assert.equal(up.height, 200);
  const tight = menuPlacement({ top: 100, bottom: 130, left: 800, width: 200 }, 900, { width: 900, height: 250 });
  assert.ok(tight.top >= 0 && tight.top + tight.height <= 250);
  assert.ok(tight.left + tight.width <= 900);
});
