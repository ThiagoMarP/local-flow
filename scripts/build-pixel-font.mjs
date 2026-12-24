// Builds src/renderer/fonts/local-flow-pixel.ttf: the digits of the timer and of
// the week's total, drawn in the same square cells as the panel's backdrop.
// Written by hand (no dependency, nothing downloaded) because the panel needs
// seventeen glyphs of 5 by 7 cells. Run `npm run font` after changing one.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const OUTPUT = fileURLToPath(new URL("../src/renderer/fonts/local-flow-pixel.ttf", import.meta.url));
const FAMILY = "Local Flow Pixel";

// 100 units per cell and 8 cells per em: at 40 px a cell measures 5 px. Seven
// cells stand on the baseline and one hangs below it, for the comma.
const CELL = 100;
const EM = 8 * CELL;
const ASCENT = 7;
const DESCENT = 1;

// Rows from the top. Digits share one width, so the timer does not wobble.
export const GLYPHS = {
  " ": ["...", "...", "...", "...", "...", "...", "..."],
  0: [".###.", "#...#", "#...#", "#...#", "#...#", "#...#", ".###."],
  1: ["..#..", ".##..", "..#..", "..#..", "..#..", "..#..", ".###."],
  2: [".###.", "#...#", "....#", "..##.", ".#...", "#....", "#####"],
  3: [".###.", "#...#", "....#", "..##.", "....#", "#...#", ".###."],
  4: ["...#.", "..##.", ".#.#.", "#..#.", "#####", "...#.", "...#."],
  5: ["#####", "#....", "####.", "....#", "....#", "#...#", ".###."],
  6: [".###.", "#....", "#....", "####.", "#...#", "#...#", ".###."],
  7: ["#####", "....#", "...#.", "..#..", "..#..", "..#..", "..#.."],
  8: [".###.", "#...#", "#...#", ".###.", "#...#", "#...#", ".###."],
  9: [".###.", "#...#", "#...#", ".####", "....#", "....#", ".###."],
  ":": [".", ".", "#", ".", "#", ".", "."],
  ".": [".", ".", ".", ".", ".", ".", "#"],
  ",": ["..", "..", "..", "..", "..", "..", ".#", "#."],
  "%": ["##..#", "##.#.", "...#.", "..#..", ".#...", ".#.##", "#..##"],
  "+": ["...", "...", ".#.", "###", ".#.", "...", "..."],
  "-": ["...", "...", "...", "###", "...", "...", "..."],
};
// Shown for any other character: a visible hole instead of an empty space.
const MISSING = ["#####", "#...#", "#...#", "#...#", "#...#", "#...#", "#####"];

// Outlines of the filled area, clockwise, one contour per edge loop. Drawing
// each cell as its own square would leave hairlines between them when the text
// is antialiased.
export function traceOutlines(rows) {
  const filled = (x, y) => rows[ASCENT - 1 - y]?.[x] === "#";
  const edges = new Map();
  const add = (x1, y1, x2, y2) => {
    const from = `${x1},${y1}`;
    edges.set(from, [...(edges.get(from) || []), [x2, y2]]);
  };
  for (let y = -DESCENT; y < ASCENT; y++) {
    for (let x = 0; x < rows[0].length; x++) {
      if (!filled(x, y)) continue;
      if (!filled(x - 1, y)) add(x, y, x, y + 1);
      if (!filled(x, y + 1)) add(x, y + 1, x + 1, y + 1);
      if (!filled(x + 1, y)) add(x + 1, y + 1, x + 1, y);
      if (!filled(x, y - 1)) add(x + 1, y, x, y);
    }
  }

  const contours = [];
  while (edges.size) {
    const start = edges.keys().next().value;
    const contour = [];
    let at = start.split(",").map(Number);
    let heading = [0, 0];
    do {
      const key = at.join();
      const exits = edges.get(key);
      // Where two cells touch only by a corner, turning right keeps each one in
      // its own contour.
      const right = exits.findIndex(([x, y]) => x - at[0] === heading[1] && y - at[1] === -heading[0]);
      const [next] = exits.splice(Math.max(0, right), 1);
      if (!exits.length) edges.delete(key);
      const turn = [next[0] - at[0], next[1] - at[1]];
      if (turn.join() !== heading.join()) contour.push(at);
      heading = turn;
      at = next;
    } while (at.join() !== start);
    contours.push(contour);
  }
  return contours;
}

const u8 = (...values) => Buffer.from(values);
const u16 = (...values) => {
  const buffer = Buffer.alloc(values.length * 2);
  values.forEach((value, index) => buffer.writeUInt16BE(value & 0xffff, index * 2));
  return buffer;
};
const u32 = (...values) => {
  const buffer = Buffer.alloc(values.length * 4);
  values.forEach((value, index) => buffer.writeUInt32BE(value >>> 0, index * 4));
  return buffer;
};
const padded = (buffer) => Buffer.concat([buffer, Buffer.alloc(-buffer.length & 3)]);

function glyphRecord(rows) {
  const contours = traceOutlines(rows);
  const points = contours.flat();
  const width = rows[0].length;
  const box = points.length
    ? [Math.min, Math.min, Math.max, Math.max].map((pick, index) =>
      pick(...points.map((point) => point[index % 2])) * CELL)
    : [0, 0, 0, 0];
  // One empty cell to the right of every glyph.
  const metrics = { advance: (width + 1) * CELL, box, points: points.length, contours: contours.length };
  if (!points.length) return { ...metrics, data: Buffer.alloc(0) };
  const deltas = (axis) => points.map((point, index) => (point[axis] - (points[index - 1]?.[axis] || 0)) * CELL);
  let last = -1;
  const ends = contours.map((contour) => (last += contour.length));
  return {
    ...metrics,
    data: padded(Buffer.concat([
      u16(contours.length, ...box, ...ends, 0),
      u8(...points.map(() => 1)),
      u16(...deltas(0), ...deltas(1)),
    ])),
  };
}

function characterMap(codes) {
  // One segment per run of consecutive codes, then the mandatory last one.
  const segments = [];
  codes.forEach((code, index) => {
    const open = segments.at(-1);
    if (open?.end === code - 1) open.end = code;
    else segments.push({ start: code, end: code, delta: index + 1 - code });
  });
  segments.push({ start: 0xffff, end: 0xffff, delta: 1 });
  const half = 2 ** Math.floor(Math.log2(segments.length));
  const body = Buffer.concat([
    u16(segments.length * 2, half * 2, Math.log2(half), (segments.length - half) * 2),
    u16(...segments.map(({ end }) => end), 0),
    u16(...segments.map(({ start }) => start)),
    u16(...segments.map(({ delta }) => delta)),
    u16(...segments.map(() => 0)),
  ]);
  return Buffer.concat([u16(0, 1, 3, 1), u32(12), u16(4, body.length + 6, 0), body]);
}

function names(entries) {
  let offset = 0;
  const records = [];
  const texts = [];
  for (const [id, text] of entries) {
    const bytes = Buffer.from(text, "utf16le").swap16();
    records.push(u16(3, 1, 0x409, id, bytes.length, offset));
    texts.push(bytes);
    offset += bytes.length;
  }
  return Buffer.concat([u16(0, records.length, 6 + records.length * 12), ...records, ...texts]);
}

const checksum = (buffer) => {
  let sum = 0;
  for (let at = 0; at < buffer.length; at += 4) sum = sum + buffer.readUInt32BE(at) >>> 0;
  return sum;
};

export function buildFont() {
  const characters = Object.keys(GLYPHS).sort((a, b) => a.codePointAt(0) - b.codePointAt(0));
  const codes = characters.map((character) => character.codePointAt(0));
  const glyphs = [MISSING, ...characters.map((character) => GLYPHS[character])].map(glyphRecord);
  const drawn = glyphs.filter((glyph) => glyph.points);
  const most = (pick) => Math.max(...glyphs.map(pick));
  const box = [
    Math.min(...drawn.map((glyph) => glyph.box[0])),
    Math.min(...drawn.map((glyph) => glyph.box[1])),
    Math.max(...drawn.map((glyph) => glyph.box[2])),
    Math.max(...drawn.map((glyph) => glyph.box[3])),
  ];
  const ascent = ASCENT * CELL;
  const descent = DESCENT * CELL;
  let end = 0;
  const offsets = [0, ...glyphs.map((glyph) => (end += glyph.data.length))];

  const tables = {
    "OS/2": Buffer.concat([
      u16(4, Math.round(glyphs.reduce((sum, glyph) => sum + glyph.advance, 0) / glyphs.length), 400, 5, 0),
      u16(500, 500, 0, 100, 500, 500, 0, 300, 100, 300, 0),
      u8(2, 0, 5, 9, 0, 0, 0, 0, 0, 0),
      u32(1, 0, 0, 0),
      Buffer.from("LFLW", "latin1"),
      u16(0x00c0, codes[0], codes.at(-1), ascent, -descent, 0, ascent, descent),
      u32(1, 0),
      u16(500, ascent, 0, 32, 1),
    ]),
    cmap: characterMap(codes),
    glyf: Buffer.concat(glyphs.map((glyph) => glyph.data)),
    // A fixed date, so the same drawing always gives the same file.
    head: Buffer.concat([
      u32(0x00010000, 0x00010000, 0, 0x5f0f3cf5),
      u16(0x000b, EM),
      u32(0, 0xe5000000, 0, 0xe5000000),
      u16(...box, 0, 8, 2, 1, 0),
    ]),
    hhea: Buffer.concat([
      u32(0x00010000),
      u16(ascent, -descent, 0, most((glyph) => glyph.advance), box[0]),
      u16(Math.min(...drawn.map((glyph) => glyph.advance - glyph.box[2])), box[2]),
      u16(1, 0, 0, 0, 0, 0, 0, 0, glyphs.length),
    ]),
    hmtx: u16(...glyphs.flatMap((glyph) => [glyph.advance, glyph.box[0]])),
    loca: u32(...offsets),
    maxp: Buffer.concat([
      u32(0x00010000),
      u16(glyphs.length, most((glyph) => glyph.points), most((glyph) => glyph.contours)),
      u16(0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0),
    ]),
    name: names([
      [1, FAMILY], [2, "Regular"], [3, `${FAMILY} 1.0`], [4, FAMILY], [5, "Version 1.0"],
      [6, FAMILY.replaceAll(" ", "")],
    ]),
    post: Buffer.concat([u32(0x00030000, 0), u16(-CELL, CELL), u32(0, 0, 0, 0, 0)]),
  };

  const tags = Object.keys(tables).sort((a, b) => (a < b ? -1 : 1));
  const half = 2 ** Math.floor(Math.log2(tags.length));
  let offset = 12 + tags.length * 16;
  const directory = [
    u32(0x00010000),
    u16(tags.length, half * 16, Math.log2(half), (tags.length - half) * 16),
  ];
  const bodies = [];
  let headAt = 0;
  for (const tag of tags) {
    const body = padded(tables[tag]);
    if (tag === "head") headAt = offset;
    directory.push(Buffer.from(tag, "latin1"), u32(checksum(body), offset, tables[tag].length));
    bodies.push(body);
    offset += body.length;
  }
  const font = Buffer.concat([...directory, ...bodies]);
  font.writeUInt32BE(0xb1b0afba - checksum(font) >>> 0, headAt + 8);
  return font;
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  const font = buildFont();
  mkdirSync(dirname(OUTPUT), { recursive: true });
  writeFileSync(OUTPUT, font);
  console.log(`${OUTPUT} (${font.length} bytes)`);
}
