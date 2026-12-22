import assert from "node:assert/strict";
import test from "node:test";
import { installFakeDom } from "./fake-dom.mjs";
import { barHeights, createWeekActivity } from "../src/renderer/week-activity.js";

// Tuesday, 22/12/2026.
const NOW = new Date(2026, 11, 22, 15).getTime();
const WORDS = [0, 340, 1_200, 80, 3, 610, 900];
const summary = (words = WORDS) => ({
  days: words.map((count, index) => ({
    date: `2026-12-${16 + index}`, words: count, transcriptions: count ? 2 : 0, seconds: 0,
  })),
  week: { words: words.reduce((sum, count) => sum + count, 0), transcriptions: 12 },
  total: { transcriptions: 1_348 },
});

function open(t) {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const dom = installFakeDom();
  const nodes = {};
  for (const name of ["chart", "figure", "unit", "saved", "total"]) {
    nodes[name] = dom.document.createElement(name === "chart" ? "ol" : "span");
    dom.document.body.append(nodes[name]);
  }
  const opened = [];
  const week = createWeekActivity({ ...nodes, onOpenDay: (day) => opened.push(day) });
  week.show(summary());
  const buttons = () => nodes.chart.children.map((item) => item.children[0]);
  return { ...dom, ...nodes, week, opened, buttons };
}

test("a maior barra enche a altura e um dia com pouco ainda aparece", () => {
  assert.deepEqual(barHeights([0, 1, 600, 1_200], 12), [0, 1, 6, 12]);
  assert.deepEqual(barHeights([0, 0], 12), [0, 0]);
});

test("cada dia diz a data, as palavras e os ditados", (t) => {
  const { buttons, figure, unit, total, saved } = open(t);
  const names = buttons().map((button) => button.getAttribute("aria-label"));
  assert.equal(names[6], "Hoje: 900 palavras em 2 ditados. Abrir no histórico");
  assert.equal(names[5], "Ontem: 610 palavras em 2 ditados. Abrir no histórico");
  assert.match(names[0], /^Quarta-feira, 16 de dezembro: 0 palavras em 0 ditados/);
  assert.deepEqual(buttons().map((button) => button.classList.contains("is-today")), [
    false, false, false, false, false, false, true,
  ]);
  assert.equal(figure.textContent, "3.133");
  assert.equal(unit.textContent, "palavras em 7 dias");
  assert.equal(total.textContent, "1.348");
  assert.ok(saved.textContent);
});

test("apontar para um dia mostra o número dele e sair volta ao total", (t) => {
  const { buttons, figure, unit, Event } = open(t);
  buttons()[3].dispatchEvent(new Event("pointerenter"));
  assert.equal(figure.textContent, "80");
  assert.equal(unit.textContent, "palavras · sábado");
  buttons()[3].dispatchEvent(new Event("pointerleave"));
  assert.equal(figure.textContent, "3.133");
});

test("as setas andam pelos dias com uma parada só de Tab", (t) => {
  const { buttons, figure, unit, press, document } = open(t);
  const stops = () => buttons().map((button) => button.tabIndex);
  assert.deepEqual(stops(), [-1, -1, -1, -1, -1, -1, 0]);
  buttons()[6].focus();
  assert.equal(unit.textContent, "palavras · hoje");
  press(document.activeElement, "ArrowLeft");
  assert.equal(document.activeElement, buttons()[5]);
  assert.equal(figure.textContent, "610");
  assert.deepEqual(stops(), [-1, -1, -1, -1, -1, 0, -1]);
  assert.equal(press(document.activeElement, "Home").defaultPrevented, true);
  assert.equal(document.activeElement, buttons()[0]);
  // Na ponta, a seta não faz nada, e a página continua podendo usá-la.
  assert.equal(press(document.activeElement, "ArrowLeft").defaultPrevented, false);
});

test("um ditado novo com o foco num dia não o tira de lá", (t) => {
  const { buttons, week, document, figure } = open(t);
  buttons()[5].focus();
  week.show(summary([0, 340, 1_200, 80, 3, 650, 900]));
  assert.equal(document.activeElement, buttons()[5]);
  assert.equal(figure.textContent, "650");
});

test("escolher um dia abre aquele dia", (t) => {
  const { buttons, opened } = open(t);
  buttons()[2].click();
  assert.deepEqual(opened, ["2026-12-18"]);
});

test("semana sem ditado mostra zero, sem barras", (t) => {
  const { week, buttons, figure } = open(t);
  week.show(summary([0, 0, 0, 0, 0, 0, 0]));
  assert.equal(figure.textContent, "0");
  assert.deepEqual(buttons().map((button) => button.children[0].style["--rows"]), Array(7).fill("0"));
});
