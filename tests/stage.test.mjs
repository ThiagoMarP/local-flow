import assert from "node:assert/strict";
import test from "node:test";
import { installFakeDom } from "./fake-dom.mjs";
import { bayerAt, createSurface, ditherFade, packed } from "../src/renderer/pixels.js";
import { stageLayout } from "../src/renderer/stage.js";

test("o fundo sabe onde ficam os botões da janela, quando eles estão sobre a página", () => {
  const at = (titlebar) => stageLayout({
    hero: { left: 200, top: 40, width: 680, height: 460 }, cards: { top: 520 }, aside: 200, atom: 176, titlebar,
  }).buttons;
  assert.deepEqual(at({ width: 742, right: 742, bottom: 40 }), { left: 742, bottom: 40 });
  assert.equal(at({ width: 0, right: 0, bottom: 0 }), null);
  assert.equal(at(undefined), null);
});

test("a clareira do fundo acompanha o texto e o campo se apaga antes dos cartões", () => {
  const at = (hero, cards) => stageLayout({ hero, cards: { top: cards }, aside: 200, atom: 176 });
  const wide = at({ left: 200, top: 40, width: 680, height: 460 }, 520);
  assert.deepEqual({ x: wide.focus.x, y: wide.focus.y }, { x: 540, y: 270 });
  assert.deepEqual(wide.fade, { edge: 520, reach: 60, amount: 0.82 });
  assert.equal(wide.aside, 200);
  // Numa janela enorme ela não cresce até engolir o campo, e na menor ainda
  // cobre o texto.
  const huge = at({ left: 200, top: 40, width: 2_000, height: 1_200 }, 1_300);
  const small = at({ left: 60, top: 40, width: 400, height: 300 }, 380);
  assert.deepEqual([huge.focus.rx, huge.focus.ry], [270, 210]);
  assert.deepEqual([small.focus.rx, small.focus.ry], [220, 168]);
});

test("a textura da página aberta vai de vazia a cheia e emenda ao repetir", () => {
  const { document } = installFakeDom();
  const cells = [];
  const create = document.createElement;
  document.createElement = (tag) => {
    const node = create(tag);
    if (tag === "canvas") {
      node.getContext = () => ({ fillRect: (x, y, width, height) => cells.push([x, y, width, height]) });
    }
    return node;
  };
  ditherFade({ cols: 16, rows: 8, color: "#4d9fff", cell: 2 });
  const column = (x) => cells.filter(([left]) => left === x * 2).length;
  assert.equal(column(0), 0);
  assert.equal(column(15), 8);
  // Cada quatro colunas, a largura da matriz, têm mais células que as anteriores.
  const four = (from) => column(from) + column(from + 1) + column(from + 2) + column(from + 3);
  assert.ok(four(0) < four(4) && four(4) < four(8) && four(8) < four(12));
  assert.ok(cells.every(([, , width, height]) => width === 2 && height === 2));
  // A altura é múltipla da matriz: a primeira linha continua a última.
  for (let x = 0; x < 16; x += 1) assert.equal(bayerAt(x, 0), bayerAt(x, 8));
});

test("a cor vira um inteiro na ordem do canvas", () => {
  const bytes = new Uint8Array(Uint32Array.of(packed("#4d9fff")).buffer);
  assert.deepEqual([...bytes], [0x4d, 0x9f, 0xff, 0xff]);
});

test("a tela só é refeita quando a grade muda", () => {
  installFakeDom();
  const canvas = document.createElement("canvas");
  const surface = createSurface(canvas);
  assert.equal(surface.resize(40, 20, 5), true);
  assert.equal(surface.pixels.length, 800);
  assert.equal(canvas.style.width, "200px");
  const { pixels } = surface;
  assert.equal(surface.resize(40, 20, 5), false);
  assert.equal(surface.pixels, pixels);
  assert.equal(surface.resize(41, 20, 5), true);
});
