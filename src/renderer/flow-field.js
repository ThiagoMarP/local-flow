// The panel's backdrop: a field of dithered pixels in the logo's blue, cyan and
// violet that behaves like the dictation it reports. It flows slowly at rest,
// lights up with the voice, runs inward while the engine works and lets out one
// ring of light when the text is delivered. The living logo (atom.js) sits in a
// dark clearing. This file only draws; field-controller.js decides when.
//
// One canvas pixel is one cell; CSS scales it up without smoothing. That keeps
// a frame under 2 ms of plain CPU work (no WebGL), because Parakeet and this
// window share the integrated GPU.
import { BAYER, ramp } from "./pixels.js";

const TABLE = 256;
const TABLE_MASK = TABLE - 1;
const WARP_STEP = 4;
const TAU = Math.PI * 2;
// Where the hue noise turns violet: about a quarter of the field, the same
// share the logo has.
const VIOLET_FROM = 0.65;
// How many cells before the window's own buttons a filament starts to break up.
const BUTTONS_REACH = 10;

// Side of a cell, in CSS pixels.
export const CELL = 5;

// Dark to bright, blue first and violet second.
const COLORS = {
  cloud: [
    ramp("#03050f", "#050818", "#080d26", "#0d1538", "#141f4e", "#1b2b67", "#24387f"),
    ramp("#03050f", "#070819", "#0f0d2a", "#19133f", "#251b58", "#322472", "#40308c"),
  ],
  vein: [
    ramp("#2f7ff2", "#7cc4ff", "#d6efff"),
    ramp("#7a4df0", "#b79bff", "#ece2ff"),
  ],
  red: ramp("#d8344c", "#ff7d8c", "#ffd9dd"),
};

// What each state does to the field. `gain` is the light of the clouds and
// `veins` that of the filaments; `speed` and `drift` are how fast it churns and
// slides, per second; `pull` is how far it runs towards the logo (or away from
// it), in cells.
const MOODS = {
  off: { gain: 0.3, veins: 0.12, speed: 0, drift: 0, pull: 0 },
  idle: { gain: 0.86, veins: 0.9, speed: 0.6, drift: 0.4, pull: 0 },
  recording: { gain: 0.92, veins: 0.84, speed: 1.3, drift: 0.7, pull: 0 },
  processing: { gain: 0.9, veins: 0.8, speed: 1.9, drift: 0, pull: 36 },
  revising: { gain: 0.9, veins: 0.78, speed: 1.6, drift: -0.6, pull: -20 },
  success: { gain: 0.95, veins: 0.85, speed: 1, drift: 0.4, pull: 0 },
  error: { gain: 0.5, veins: 0.3, speed: 0.3, drift: 0.1, pull: 0 },
};

export function moodFor(state) {
  return MOODS[state] || MOODS.idle;
}

function mulberry(seed) {
  let value = seed;
  return () => {
    value = value + 0x6d2b79f5 | 0;
    let next = Math.imul(value ^ value >>> 15, 1 | value);
    next = next + Math.imul(next ^ next >>> 7, 61 | next) ^ next;
    return ((next ^ next >>> 14) >>> 0) / 4294967296;
  };
}

// Tileable gradient noise, summed over octaves once at startup. Every frame
// afterwards only reads this table.
export function buildNoiseTable(seed, octaves = [[4, 1], [8, 0.5], [16, 0.25], [32, 0.11]]) {
  const random = mulberry(seed);
  const table = new Float32Array(TABLE * TABLE);
  for (const [frequency, amplitude] of octaves) {
    const angles = Float32Array.from({ length: frequency * frequency }, () => random() * TAU);
    const scale = frequency / TABLE;
    for (let y = 0; y < TABLE; y++) {
      const gy = y * scale;
      const y0 = Math.floor(gy);
      const fy = gy - y0;
      const v = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
      const row0 = (y0 % frequency) * frequency;
      const row1 = ((y0 + 1) % frequency) * frequency;
      for (let x = 0; x < TABLE; x++) {
        const gx = x * scale;
        const x0 = Math.floor(gx);
        const fx = gx - x0;
        const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
        const c0 = x0 % frequency;
        const c1 = (x0 + 1) % frequency;
        const a = angles[row0 + c0];
        const b = angles[row0 + c1];
        const c = angles[row1 + c0];
        const d = angles[row1 + c1];
        const top = (Math.cos(a) * fx + Math.sin(a) * fy) * (1 - u) +
          (Math.cos(b) * (fx - 1) + Math.sin(b) * fy) * u;
        const bottom = (Math.cos(c) * fx + Math.sin(c) * (fy - 1)) * (1 - u) +
          (Math.cos(d) * (fx - 1) + Math.sin(d) * (fy - 1)) * u;
        table[y * TABLE + x] += (top * (1 - v) + bottom * v) * amplitude;
      }
    }
  }
  let low = Infinity;
  let high = -Infinity;
  for (const value of table) {
    if (value < low) low = value;
    if (value > high) high = value;
  }
  const span = high - low || 1;
  for (let index = 0; index < table.length; index++) {
    table[index] = (table[index] - low) / span;
  }
  return table;
}

function sample(table, x, y) {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const c0 = x0 & TABLE_MASK;
  const c1 = x0 + 1 & TABLE_MASK;
  const row0 = (y0 & TABLE_MASK) << 8;
  const row1 = (y0 + 1 & TABLE_MASK) << 8;
  const top = table[row0 + c0] + (table[row0 + c1] - table[row0 + c0]) * fx;
  const bottom = table[row1 + c0] + (table[row1 + c1] - table[row1 + c0]) * fx;
  return top + (bottom - top) * fy;
}

function smooth(low, high, value) {
  const t = Math.max(0, Math.min(1, (value - low) / (high - low)));
  return t * t * (3 - 2 * t);
}

const mix = (from, to, amount) => from + (to - from) * amount;

let tables = null;
function noiseTables() {
  tables ??= [
    buildNoiseTable(7, [[4, 1], [8, 0.56], [16, 0.34], [32, 0.19], [64, 0.07]]),
    buildNoiseTable(23),
    buildNoiseTable(91, [[3, 1], [6, 0.5], [12, 0.22]]),
  ];
  return tables;
}

// Everything about the picture that only changes with the layout: how far each
// cell is from the clearing (where the hero's text sits) and from the light of
// the inner pages, and where the field dissolves around the edge of the cards.
// `aside` is how many columns the sidebar covers; `buttons` is where the
// window's own begin (left) and end (bottom), in the top right corner. All in
// cells.
export function createView({ cols, rows, focus, fade = null, aside = 0, buttons = null }) {
  const count = cols * rows;
  const distance = new Float32Array(count);
  const corner = new Float32Array(count);
  // How much of the clouds is left in each row, and of the filaments in each
  // cell: they never cross what has to be read or pressed.
  const floor = new Float32Array(rows).fill(1);
  const room = new Float32Array(count);
  const diagonal = Math.hypot(cols, rows);
  for (let y = 0; y < rows; y++) {
    let above = 1;
    if (fade) {
      floor[y] = 1 - smooth(fade.edge - fade.reach, fade.edge + fade.reach, y) * fade.amount;
      above = 1 - smooth(fade.edge - fade.reach, fade.edge, y);
    }
    for (let x = 0; x < cols; x++) {
      const index = y * cols + x;
      distance[index] = Math.hypot((x - focus.x) / focus.rx, (y - focus.y) / focus.ry);
      corner[index] = Math.hypot((cols - x) * 0.5, y * 1.7) / diagonal;
      if (x < aside) continue;
      room[index] = above;
      if (buttons) {
        const apart = Math.hypot(Math.max(0, buttons.left - x), Math.max(0, y - buttons.bottom));
        room[index] *= smooth(0, BUTTONS_REACH, apart);
      }
    }
  }
  const warpCols = Math.ceil(cols / WARP_STEP) + 2;
  const warpRows = Math.ceil(rows / WARP_STEP) + 2;
  return {
    cols,
    rows,
    focus,
    distance,
    corner,
    floor,
    room,
    // The ridge values of the row above, to find where a contour crosses.
    above: new Float32Array(cols),
    warpCols,
    warpRows,
    // Slow components, sampled every WARP_STEP cells and interpolated.
    warpX: new Float32Array(warpCols * warpRows),
    warpY: new Float32Array(warpCols * warpRows),
    hue: new Float32Array(warpCols * warpRows),
  };
}

function sampleSlowFields(view, { flow, level }) {
  const broad = noiseTables()[2];
  const strength = 46 + level * 14;
  for (let gy = 0; gy < view.warpRows; gy++) {
    for (let gx = 0; gx < view.warpCols; gx++) {
      const x = gx * WARP_STEP;
      const y = gy * WARP_STEP;
      const index = gy * view.warpCols + gx;
      view.warpX[index] = (sample(broad, x * 1.05 + flow * 1.7, y * 1.05 - flow * 1.1) - 0.5) * strength * 2;
      view.warpY[index] = (sample(broad, x * 1.05 - flow * 1.3 + 97, y * 1.05 + flow * 0.9 + 41) - 0.5) * strength * 2;
      view.hue[index] = sample(broad, x * 0.8 + 150 + flow * 0.5, y * 0.95 + 60);
    }
  }
}

// Draws one frame into `pixels` (cols * rows, one entry per cell). Pure: the
// same input always gives the same picture, which is what the tests and the
// reduced-motion still rely on.
//
// `scene` goes from 0 (a corner of light, inner pages) to 1 (full field,
// Início). `motion`: { flow, drift, pull, gain, veins, level, ring, red }.
export function paintField(pixels, view, scene, motion) {
  const { cols, rows, focus, distance, corner, floor, room, above, warpCols, warpX, warpY, hue } = view;
  const [ridges, clouds] = noiseTables();
  const { flow, drift, pull, level } = motion;
  sampleSlowFields(view, motion);

  const cloudBlue = COLORS.cloud[0];
  const cloudViolet = COLORS.cloud[1];
  const lastCloud = cloudBlue.length - 1;
  const veinBlue = motion.red ? COLORS.red : COLORS.vein[0];
  const veinViolet = motion.red ? COLORS.red : COLORS.vein[1];
  // Lines and rings belong to Início: under the titles and lists of the other
  // pages there is only the glow of the clouds.
  const veins = motion.veins * (1 + level * 0.8) * scene;
  const ring = motion.ring * scene;
  const gain = motion.gain * (1 + level * 0.35);
  const ringAt = 0.9 + (1 - motion.ring) * 3.4;
  const base = cloudBlue[0];
  above.fill(-1);

  for (let y = 0; y < rows; y++) {
    const gridRow = Math.floor(y / WARP_STEP) * warpCols;
    const fy = (y % WARP_STEP) / WARP_STEP;
    const bayerRow = (y & 3) << 2;
    const dy = (y - focus.y) / focus.ry;
    const depth = floor[y];
    let left = -1;
    for (let x = 0; x < cols; x++) {
      const index = y * cols + x;
      const away = distance[index];
      const edge = corner[index];
      // Far from both lights there is nothing to compute.
      if (depth < 0.02 || ((scene < 0.01 || away < 0.42) && (scene > 0.99 || edge > 0.7))) {
        pixels[index] = base;
        left = above[x] = -1;
        continue;
      }
      const cell = gridRow + (x >> 2);
      const fx = (x & 3) / WARP_STEP;
      const below = cell + warpCols;
      const leftX = warpX[cell] + (warpX[below] - warpX[cell]) * fy;
      const rightX = warpX[cell + 1] + (warpX[below + 1] - warpX[cell + 1]) * fy;
      const ox = leftX + (rightX - leftX) * fx;
      const leftY = warpY[cell] + (warpY[below] - warpY[cell]) * fy;
      const rightY = warpY[cell + 1] + (warpY[below + 1] - warpY[cell + 1]) * fy;
      const oy = leftY + (rightY - leftY) * fx;

      const inward = away > 0.05 ? pull / away : 0;
      const px = x + (x - focus.x) / focus.rx * inward + drift;
      const py = y + dy * inward;

      let cloud = sample(clouds, px * 1.3 + ox * 0.8 + 11, py * 1.5 + oy * 0.8 - flow * 0.8);

      // The clearing around the hero has a ragged edge, not a drawn circle.
      const open = scene > 0 ? smooth(0.78, 1.55, away + (cloud - 0.5) * 0.9) : 0;
      // Inner pages keep the light in the top right corner, behind the frame.
      const quiet = scene < 1 ? 1 - smooth(0.06, 0.5, edge + (cloud - 0.5) * 0.2) : 0;
      const mask = (quiet * (1 - scene) + open * scene) * depth;
      if (mask < 0.004) {
        pixels[index] = base;
        left = above[x] = -1;
        continue;
      }

      // However the clouds drift, the corner itself is never left dark.
      if (scene < 1) cloud += (1 - scene) * quiet * 0.24;
      const bayer = BAYER[bayerRow + (x & 3)];
      const hueLeft = hue[cell] + (hue[below] - hue[cell]) * fy;
      const hueRight = hue[cell + 1] + (hue[below + 1] - hue[cell + 1]) * fy;
      const violet = hueLeft + (hueRight - hueLeft) * fx + (bayer - 0.5) * 0.1 > VIOLET_FROM;

      // Filaments are contour lines of the noise: a cell lights where the
      // level is crossed against its left or upper neighbour, so a line stays
      // one cell wide however steep the noise is. Where the clouds thin out it
      // loses cells to the dither and ends as a dotted trail.
      //
      // None of it where there is something to read: the clouds may reach into
      // the clearing and under the cards, the lines stop before the words.
      const free = room[index];
      const lines = free && veins * mask * free * smooth(0.84, 1.06, away + (cloud - 0.5) * 0.12);
      let vein = 0;
      if (lines < 0.01) {
        left = above[x] = -1;
      } else {
        const ridge = sample(ridges, px * 1.5 + ox * 1.25, py * 1.7 + oy * 1.25 + flow * 0.6);
        const top = above[x];
        const density = smooth(0.32, 0.7, cloud);
        if (left >= 0 && top >= 0) {
          if (ridge > 0.5 !== left > 0.5 || ridge > 0.5 !== top > 0.5) {
            vein = (0.2 + density * 1.15) * lines;
          } else if (
            density > 0.45 &&
            (ridge > 0.585 !== left > 0.585 || ridge > 0.585 !== top > 0.585)
          ) {
            vein = (density - 0.25) * 0.95 * lines;
          }
        }
        left = above[x] = ridge;
        // The densest clouds glow through as a checkerboard.
        if (cloud > 0.62 && ridge > 0.5) {
          vein += smooth(0.62, 0.86, cloud) * smooth(0.5, 0.68, ridge) * 0.72 * lines;
        }
      }
      if (ring > 0 && free > 0) {
        const wave = Math.abs(away - ringAt) * 3.2;
        if (wave < 1) vein += (1 - wave) * ring * free * 1.3;
      }

      if (vein > 0.16 + bayer * 0.44) {
        const colors = violet ? veinViolet : veinBlue;
        pixels[index] = vein > 0.74 + bayer * 0.5 ? colors[2] : vein > 0.2 + bayer * 0.3 ? colors[1] : colors[0];
        continue;
      }
      const tone = smooth(0.28, 0.84, cloud) * gain * mask;
      const step = Math.min(lastCloud, Math.floor(tone * lastCloud + bayer));
      pixels[index] = (violet ? cloudViolet : cloudBlue)[step];
    }
  }
}
