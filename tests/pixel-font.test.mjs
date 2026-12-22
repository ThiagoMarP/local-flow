import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { GLYPHS, buildFont, traceOutlines } from "../scripts/build-pixel-font.mjs";

// The .ttf is generated: whoever changes a glyph has to run npm run font.
test("a fonte do painel corresponde aos desenhos do script", async () => {
  const file = await readFile(new URL("../src/renderer/fonts/local-flow-pixel.ttf", import.meta.url));
  assert.ok(file.equals(buildFont()), "rode npm run font");
});

test("os algarismos têm a mesma largura e os desenhos cabem na grade", () => {
  for (const [character, rows] of Object.entries(GLYPHS)) {
    assert.ok(rows.length === 7 || rows.length === 8, character);
    assert.ok(rows.every((row) => row.length === rows[0].length && /^[.#]+$/.test(row)), character);
    if (/\d/.test(character)) assert.equal(rows[0].length, 5);
  }
});

test("o contorno cobre exatamente as células desenhadas", () => {
  // Shoelace over every contour: holes run the other way and subtract.
  const area = (rows) => traceOutlines(rows).reduce((sum, contour) =>
    sum + contour.reduce((part, [x, y], index) => {
      const [nextX, nextY] = contour[(index + 1) % contour.length];
      return part + (nextX * y - x * nextY) / 2;
    }, 0), 0);
  for (const [character, rows] of Object.entries(GLYPHS)) {
    assert.equal(area(rows), rows.join("").split("#").length - 1, character);
  }
  assert.equal(traceOutlines(GLYPHS[8]).length, 7, "contorno, dois furos e os cantos que só se tocam");
});
