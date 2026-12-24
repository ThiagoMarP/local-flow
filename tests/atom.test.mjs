import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import zlib from "node:zlib";
import { ICON_SIZES, iconPixels } from "../scripts/make-icon.mjs";
import { RESTING_ANGLE, paintAtom, paintSmallAtom } from "../src/renderer/atom.js";

const draw = (size, options, paint = paintAtom) => {
  const pixels = new Uint32Array(size * size);
  paint(pixels, size, options);
  return pixels;
};
const rgb = (pixel) => [pixel & 255, pixel >> 8 & 255, pixel >> 16 & 255];
const average = (pixels, size, accept) => {
  const found = [];
  pixels.forEach((pixel, index) => {
    if (pixel && accept(index % size / size, Math.floor(index / size) / size)) found.push(rgb(pixel));
  });
  return [0, 1, 2].map((channel) => found.reduce((sum, color) => sum + color[channel], 0) / found.length);
};

test("a logo mantém as cores e as partes da arte original", () => {
  const size = 56;
  const pixels = draw(size);
  const violet = average(pixels, size, (x, y) => x < 0.25 && y > 0.6);
  const cyan = average(pixels, size, (x, y) => x > 0.75 && y < 0.35);
  assert.ok(violet[0] > 90 && violet[0] > violet[1], "violeta embaixo à esquerda");
  assert.ok(cyan[1] > 130 && cyan[0] < 90, "ciano em cima à direita");
  // The nucleus fills the centre, and there is nothing in the corners.
  assert.ok(pixels[(size / 2) * size + size / 2]);
  for (const corner of [0, size - 1, size * (size - 1), size * size - 1]) assert.equal(pixels[corner], 0);
  // At rest the electron sits at the lower right.
  const without = draw(size, { electrons: 0 });
  const moved = [...pixels.keys()].filter((index) => pixels[index] && !without[index]);
  assert.ok(moved.length > 0);
  for (const index of moved) {
    assert.ok(index % size > size * 0.55 && index / size > size * 0.75);
  }
});

test("a luz muda enquanto os elétrons giram, mas o traço das órbitas não treme", () => {
  const size = 56;
  const outline = (angle) => [...draw(size, { angle, electrons: 0 })].map(Boolean).join();
  assert.equal(outline(RESTING_ANGLE), outline(3));
  const first = draw(size, { angle: 1, electrons: 2, light: 0.3, trail: 2.8 });
  const second = draw(size, { angle: 1.4, electrons: 2, light: 0.3, trail: 2.8 });
  assert.notDeepEqual(first, second);
});

test("erro pinta a logo inteira de vermelho", () => {
  for (const pixel of draw(56, { red: true, electrons: 2 })) {
    if (!pixel) continue;
    const [red, green, blue] = rgb(pixel);
    assert.ok(red > green && red > blue);
  }
});

test("nos tamanhos pequenos a borda é suave e a logo continua inteira", () => {
  for (const size of [16, 20, 24, 32, 40]) {
    const pixels = draw(size, {}, paintSmallAtom);
    const alphas = [...pixels].map((pixel) => pixel >>> 24);
    assert.ok(alphas.some((alpha) => alpha > 0 && alpha < 255), `${size} px sem suavização`);
    assert.equal(alphas[Math.floor(size / 2) * size + Math.floor(size / 2)], 255);
  }
});

// The .ico is generated: whoever changes the drawing has to run npm run icon.
test("assets/icon.ico é a mesma logo do painel, em todos os tamanhos", async () => {
  const file = await readFile(new URL("../assets/icon.ico", import.meta.url));
  assert.equal(file.readUInt16LE(4), ICON_SIZES.length);
  ICON_SIZES.forEach((size, index) => {
    const entry = 6 + index * 16;
    assert.equal(file.readUInt8(entry) || 256, size);
    const start = file.readUInt32LE(entry + 12);
    const png = file.subarray(start, start + file.readUInt32LE(entry + 8));
    assert.deepEqual(decodePng(png, size), iconPixels(size), `${size} px desatualizado`);
  });
});

function decodePng(png, size) {
  const data = [];
  for (let at = 8; at < png.length; at += 12 + png.readUInt32BE(at)) {
    if (png.toString("latin1", at + 4, at + 8) === "IDAT") {
      data.push(png.subarray(at + 8, at + 8 + png.readUInt32BE(at)));
    }
  }
  const raw = zlib.inflateSync(Buffer.concat(data));
  const pixels = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    assert.equal(raw[y * (size * 4 + 1)], 0);
    raw.copy(pixels, y * size * 4, y * (size * 4 + 1) + 1, (y + 1) * (size * 4 + 1));
  }
  return new Uint32Array(pixels.buffer, pixels.byteOffset, size * size);
}
