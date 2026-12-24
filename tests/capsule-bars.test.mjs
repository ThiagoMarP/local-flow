import assert from "node:assert/strict";
import test from "node:test";
import { createCapsuleBars, followVoice, spokenHeight, waitingHeight } from "../src/renderer/capsule-bars.js";

const BARS = [0, 1, 2, 3, 4];
const DOT = 3;
const average = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;
// Dez segundos de uma voz sempre no mesmo nível.
const spoken = (bar, level) => Array.from({ length: 600 }, (_, frame) => spokenHeight(bar, level, frame * 16));

test("em silêncio são cinco pontos; com a voz crescem, a do meio mais", () => {
  assert.ok(BARS.every((bar) => spoken(bar, 0).every((height) => height === DOT)));
  const tall = BARS.map((bar) => average(spoken(bar, 0.7)));
  assert.ok(tall[0] < tall[1] && tall[1] < tall[2] && tall[2] > tall[3] && tall[3] > tall[4], tall.join(" "));
  assert.ok(average(spoken(2, 1)) > average(spoken(2, 0.3)) + 4, "voz alta e voz baixa se distinguem");
  // A tela delas tem 20 px de altura.
  assert.ok(Math.max(...BARS.flatMap((bar) => spoken(bar, 1))) <= 16);
});

test("sobem rápido, descem devagar, e o monitor não muda o ritmo", () => {
  assert.ok(followVoice(0, 1, 50) > 0.7);
  assert.ok(followVoice(1, 0, 50) > 0.6);
  const after = (total, step) => {
    let level = 0;
    for (let passed = 0; passed < total; passed += step) level = followVoice(level, 1, step);
    return level;
  };
  assert.ok(Math.abs(after(96, 16) - after(96, 6)) < 1e-9);
});

test("transcrevendo os pontos pulam para a direita; revisando voltam, mais devagar", () => {
  const firstJump = (bar, state) => {
    for (let age = 1; age < 1000; age += 1) {
      const height = waitingHeight(bar, age, state);
      if (height > DOT + 1 && height > waitingHeight(bar, age + 1, state)) return age;
    }
    return null;
  };
  const right = BARS.map((bar) => firstJump(bar, "processing"));
  const left = BARS.map((bar) => firstJump(bar, "revising"));
  const sorted = (values) => values.toSorted((a, b) => a - b);
  assert.deepEqual(right, sorted(right));
  assert.deepEqual(left, sorted(left).toReversed());
  assert.ok(left[0] - left[4] > right[4] - right[0]);
});

// Uma tela de mentira e um relógio que só anda quando mandam.
function stage({ ratio = 2 } = {}) {
  const queue = new Map();
  let clock = 1000;
  let nextId = 0;
  let picture = null;
  const context = {
    clearRect() {},
    beginPath() {},
    roundRect: (x, y, width, height) => picture.bars.push({ x, y, width, height }),
    fill() {},
    moveTo() {},
    lineTo: (x, y) => picture.check.push([x, y]),
    stroke() {},
  };
  const canvas = { width: 0, height: 0, getContext: () => context };
  globalThis.window = {
    devicePixelRatio: ratio,
    performance: { now: () => clock },
    requestAnimationFrame: (draw) => { queue.set(nextId += 1, draw); return nextId; },
    cancelAnimationFrame: (id) => queue.delete(id),
  };
  const bars = createCapsuleBars(canvas);
  return {
    bars,
    canvas,
    pending: () => queue.size,
    // O último quadro desenhado depois de tanto tempo.
    after(milliseconds) {
      for (let left = milliseconds; left > 0; left -= 8) {
        clock += 8;
        for (const [id, draw] of [...queue]) {
          queue.delete(id);
          picture = { bars: [], check: [] };
          draw(clock);
        }
      }
      return picture;
    },
  };
}
const heights = (picture, ratio = 2) => picture.bars.map(({ height }) => height / ratio);

test("a cápsula escondida ou com um aviso não gasta nada", () => {
  const { bars, pending, after } = stage();
  bars.update({ state: "idle" });
  assert.equal(pending(), 0);
  for (const state of ["recording", "processing", "revising"]) {
    bars.update({ state, level: 0.5 });
    // O nível chega várias vezes por segundo e não abre outra animação.
    bars.update({ state, level: 0.6 });
    after(5000);
    assert.equal(pending(), 1, state);
  }
  bars.update({ state: "idle" });
  assert.equal(pending(), 0);
});

test("a voz aparece no meio e chega às pontas logo depois", () => {
  const { bars, after } = stage();
  bars.update({ state: "recording", level: 0 });
  assert.deepEqual(heights(after(400)), [DOT, DOT, DOT, DOT, DOT]);
  bars.update({ state: "recording", level: 1 });
  const soon = heights(after(32));
  assert.ok(soon[2] > DOT + 3, `meio: ${soon[2]}`);
  assert.deepEqual([soon[0], soon[4]], [DOT, DOT]);
  assert.ok(heights(after(240)).every((height) => height > DOT + 1));
  bars.update({ state: "recording", level: 0 });
  assert.ok(heights(after(1500)).every((height) => height < DOT + 0.01));
});

test("ao colar as barras fecham num visto e a animação acaba", () => {
  const { bars, pending, after } = stage();
  bars.update({ state: "processing" });
  after(500);
  bars.update({ state: "success" });
  const halfway = after(64);
  assert.equal(halfway.bars.length, 5);
  assert.ok(halfway.bars[4].x - halfway.bars[0].x < 28, "as barras andam para o meio");
  const done = after(400);
  assert.equal(done.bars.length, 0);
  assert.equal(done.check.length, 2);
  assert.equal(pending(), 0);
});

test("de um estado para outro as barras partem de onde estavam", () => {
  const { bars, after } = stage();
  bars.update({ state: "recording", level: 1 });
  const speaking = heights(after(600));
  bars.update({ state: "processing" });
  const next = heights(after(8));
  assert.ok(next.every((height, bar) => Math.abs(height - speaking[bar]) < 2), `${speaking} | ${next}`);
});

test("os lados das barras caem em pixels inteiros em qualquer escala do Windows", () => {
  for (const ratio of [1, 1.25, 1.5, 1.75, 2, 2.5, 3]) {
    const { bars, canvas, after } = stage({ ratio });
    bars.update({ state: "recording", level: 0.8 });
    const { bars: drawn } = after(300);
    assert.deepEqual([canvas.width, canvas.height], [36 * ratio, 20 * ratio], `escala ${ratio}`);
    for (const { x, width } of drawn) assert.ok(Number.isInteger(x) && Number.isInteger(width), `escala ${ratio}`);
    assert.ok(drawn[0].x >= 0 && drawn[4].x + drawn[4].width <= canvas.width, `escala ${ratio}`);
  }
});

test("a tela acompanha a cápsula até um monitor de outra escala", () => {
  const { bars, canvas, after } = stage({ ratio: 2 });
  bars.update({ state: "recording", level: 0.5 });
  after(100);
  assert.equal(canvas.width, 72);
  window.devicePixelRatio = 1;
  after(16);
  assert.equal(canvas.width, 36);
});
