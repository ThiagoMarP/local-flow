import assert from "node:assert/strict";
import test from "node:test";
import { buildNoiseTable, createView, moodFor, paintField } from "../src/renderer/flow-field.js";

// The panel at its default size, in cells of 5 px.
const COLS = 176;
const ROWS = 144;
const CARDS = 94;
const FADE = { edge: CARDS, reach: 18, amount: 0.8 };
const view = createView({
  cols: COLS,
  rows: ROWS,
  focus: { x: 107, y: 45, rx: 38, ry: 34 },
  fade: FADE,
});

function paint({ state = "idle", scene = 1, ...motion } = {}) {
  const pixels = new Uint32Array(COLS * ROWS);
  const mood = moodFor(state);
  paintField(pixels, view, scene, {
    flow: 60, drift: 21, pull: mood.pull, gain: mood.gain, veins: mood.veins, level: 0, ring: 0, red: false, ...motion,
  });
  return pixels;
}
const channels = (pixel) => [pixel & 255, pixel >> 8 & 255, pixel >> 16 & 255];
const light = (pixel) => {
  const [red, green, blue] = channels(pixel);
  return red * 0.2126 + green * 0.7152 + blue * 0.0722;
};
function average(pixels, accept) {
  let sum = 0;
  let count = 0;
  pixels.forEach((pixel, index) => {
    if (!accept(index % COLS, Math.floor(index / COLS), index)) return;
    sum += light(pixel);
    count += 1;
  });
  return sum / count;
}

test("a mesma entrada dá sempre a mesma imagem, sem buracos", () => {
  const first = paint();
  assert.deepEqual(first, paint());
  assert.ok(first.every((pixel) => pixel >>> 24 === 255));
  assert.notDeepEqual(first, paint({ flow: 61 }));
});

test("o texto do Início fica sobre o escuro em todos os estados", () => {
  for (const state of ["idle", "recording", "processing", "revising", "success", "error"]) {
    const pixels = paint({ state, level: state === "recording" ? 1 : 0 });
    const clearing = average(pixels, (x, y, index) => view.distance[index] < 0.7);
    const around = average(pixels, (x, y, index) => view.distance[index] > 1.6 && y < 70);
    assert.ok(clearing < 9, `${state}: clareira com luz ${clearing.toFixed(1)}`);
    assert.ok(around > clearing, `${state}: o campo existe em volta`);
  }
});

test("o campo se apaga atrás dos cartões", () => {
  const pixels = paint();
  const above = average(pixels, (x, y) => y < 40 && x < 60);
  const behind = average(pixels, (x, y) => y > 115);
  assert.ok(behind < above / 2, `${behind.toFixed(1)} atrás, ${above.toFixed(1)} em cima`);
});

// As linhas claras são da tela: não passam por trás da barra lateral, dos
// cartões, dos botões da janela nem das outras páginas.
test("os filamentos ficam só no Início, fora do que se lê ou aperta", () => {
  const SIDEBAR = 40;
  const BUTTONS = { left: 148, bottom: 8 };
  const beside = createView({
    cols: COLS, rows: ROWS,
    focus: { x: 107, y: 45, rx: 38, ry: 34 }, fade: FADE, aside: SIDEBAR, buttons: BUTTONS,
  });
  const lines = (scene, { veins = 0, ring = 0 }) => {
    const pixels = new Uint32Array(COLS * ROWS);
    const mood = moodFor("processing");
    paintField(pixels, beside, scene, {
      flow: 60, drift: 21, pull: mood.pull, gain: mood.gain, veins, level: 0, ring, red: false,
    });
    return pixels;
  };
  // O que muda entre com e sem filamentos (ou anel) são eles.
  const changed = (scene, light) => {
    const [with_, without] = [lines(scene, light), lines(scene, {})];
    const places = [];
    with_.forEach((pixel, index) => {
      if (pixel !== without[index]) places.push([index % COLS, Math.floor(index / COLS)]);
    });
    return places;
  };
  for (const light of [{ veins: moodFor("processing").veins }, { ring: 0.7 }]) {
    const home = changed(1, light);
    assert.ok(home.length > 100, `${home.length} células acesas`);
    assert.deepEqual(home.filter(([x]) => x < SIDEBAR), []);
    assert.deepEqual(home.filter(([, y]) => y >= CARDS), []);
    assert.deepEqual(home.filter(([x, y]) => x >= BUTTONS.left && y <= BUTTONS.bottom), []);
    assert.deepEqual(changed(0, light), []);
  }
});

test("nas outras telas a luz fica só no canto de cima", () => {
  const pixels = paint({ scene: 0 });
  assert.ok(average(pixels, (x, y) => x > COLS - 30 && y < 14) > 12, "o canto tem luz");
  // Below it, where the lists and forms are, there is only the base colour.
  const dark = pixels[COLS * (ROWS - 1)];
  pixels.forEach((pixel, index) => {
    if (index >= COLS * 70) assert.equal(pixel, dark, `luz na linha ${Math.floor(index / COLS)}`);
  });
  assert.ok(average(pixels, (x) => x < 40) < 7, "a barra lateral fica escura");
});

test("a voz deixa o campo mais claro", () => {
  const everywhere = () => true;
  const quiet = average(paint({ state: "recording" }), everywhere);
  assert.ok(average(paint({ state: "recording", level: 1 }), everywhere) > quiet * 1.1);
});

test("no erro nenhum filamento continua azul", () => {
  for (const pixel of paint({ state: "error", red: true, veins: 0.8 })) {
    const [red, , blue] = channels(pixel);
    if (light(pixel) > 70) assert.ok(red > blue, `filamento ${channels(pixel)}`);
  }
});

test("a tabela de ruído emenda nas bordas e fica entre 0 e 1", () => {
  const size = 256;
  const table = buildNoiseTable(5);
  let steepest = 0;
  for (let y = 0; y < size; y++) {
    for (let x = 1; x < size; x++) {
      steepest = Math.max(steepest, Math.abs(table[y * size + x] - table[y * size + x - 1]));
    }
  }
  for (let y = 0; y < size; y++) {
    assert.ok(Math.abs(table[y * size] - table[y * size + size - 1]) <= steepest * 1.01);
  }
  assert.ok(table.every((value) => value >= 0 && value <= 1));
});
