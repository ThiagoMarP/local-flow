import test from "node:test";
import assert from "node:assert/strict";
import { createVoiceScale, paintWave } from "../src/renderer/voice-wave.js";

const COLUMNS = 56;
const ROWS = 9;
function paint(levels) {
  const pixels = new Uint32Array(COLUMNS * ROWS);
  paintWave(pixels, COLUMNS, Float32Array.from(levels));
  return pixels;
}
const lit = (pixels, column) =>
  Array.from({ length: ROWS }, (_, y) => pixels[y * COLUMNS + column]).filter(Boolean).length;

test("silêncio é só a linha pontilhada do meio", () => {
  const pixels = paint(new Array(COLUMNS).fill(0));
  let middle = 0;
  pixels.forEach((color, index) => {
    if (!color) return;
    assert.equal(Math.floor(index / COLUMNS), 4);
    middle += 1;
  });
  assert.ok(middle > 10 && middle < COLUMNS, `pontos acesos: ${middle}`);
});

test("a coluna mais nova cresce com a voz, igual para cima e para baixo", () => {
  const quiet = paint([...new Array(COLUMNS - 1).fill(0), 0.25]);
  const loud = paint([...new Array(COLUMNS - 1).fill(0), 1]);
  assert.equal(lit(quiet, COLUMNS - 1), 3);
  assert.equal(lit(loud, COLUMNS - 1), 9);
});

test("microfone baixo e microfone alto desenham a mesma onda", () => {
  const syllables = [0.2, 0.9, 0.4, 0.05, 0.7, 1, 0.3];
  const wave = (gain) => {
    const scale = createVoiceScale();
    return syllables.map((peak) => Math.round(scale(peak * gain) * 4));
  };
  assert.deepEqual(wave(0.4), wave(1));
  assert.ok(new Set(wave(1)).size > 2, "sílabas fortes e fracas têm alturas diferentes");
});

test("o barulho da sala não vira onda, e a voz baixa volta a aparecer depois de um grito", () => {
  const scale = createVoiceScale();
  assert.equal(Math.round(scale(0.01) * 4), 0);
  scale(1);
  assert.equal(Math.round(scale(0.2) * 4), 1);
  for (let column = 0; column < 100; column += 1) scale(0.2);
  assert.ok(scale(0.2) > 0.8);
});

test("a fala antiga se desfaz em pontos", () => {
  const pixels = paint(new Array(COLUMNS).fill(1));
  const recent = lit(pixels, COLUMNS - 1) + lit(pixels, COLUMNS - 2) + lit(pixels, COLUMNS - 3) + lit(pixels, COLUMNS - 4);
  const old = lit(pixels, 0) + lit(pixels, 1) + lit(pixels, 2) + lit(pixels, 3);
  assert.ok(old < recent * 0.6, `antiga ${old}, recente ${recent}`);
});
