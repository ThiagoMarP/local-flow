// The Local Flow atom drawn in cells: the crossed orbits, nucleus and electron
// of app-icon.png, with the same proportions and the same cyan, blue and
// violet, now made of the dithered pixels of the panel's backdrop. One function
// covers the living logo on Início (electrons run and light the orbit behind
// them), the mark in the title bar and the app icon, which
// scripts/make-icon.mjs renders size by size.
const TAU = Math.PI * 2;

const BAYER = Float32Array.from(
  [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5],
  (value) => (value + 0.5) / 16,
);

// Little-endian RGBA, one 32-bit write per cell.
function packed(hex) {
  const value = parseInt(hex.slice(1), 16);
  return (255 << 24 | (value & 255) << 16 | (value & 0xff00) | value >> 16) >>> 0;
}
const ramp = (...colors) => Uint32Array.from(colors, packed);

// Dark to bright, per hue. A cell takes its hue from where it sits on the mark
// (violet on the left, blue in between, cyan at the top right) and its step
// from how much light reaches it.
const ORBIT = [
  ramp("#2f1d73", "#5a37c4", "#8457f5", "#ab8bff", "#ece2ff"),
  ramp("#122c74", "#1c55cf", "#2f7ff2", "#63adff", "#d6efff"),
  ramp("#0f4a7d", "#1583c6", "#22b4f0", "#6fdcff", "#e2f8ff"),
];
const NUCLEUS = ramp("#0b2a80", "#1550d6", "#2f7ff2", "#5aa8ff", "#a9d8ff", "#f4fbff");
const RED = ramp("#5a1220", "#a3243a", "#d8344c", "#ff7d8c", "#ffd9dd");

// Measured on app-icon.png, in fractions of the width of the mark and from the
// centre of the nucleus. The first orbit falls to the right, the second rises.
const ORBITS = [
  { x: 0.003, y: 0.006, major: 0.581, minor: 0.247, tilt: 0.688, direction: 1 },
  { x: -0.003, y: -0.028, major: 0.594, minor: 0.258, tilt: -0.761, direction: -1 },
];
// The mark leaves room for an electron to go around the outermost point.
const MARK = 0.9;
const NUCLEUS_DROP = 0.013;
const NUCLEUS_RADIUS = 0.135;
const ELECTRON_RADIUS = 0.074;
const LINE = 0.058;

// Where the electron of the original artwork sits, at the lower right.
export const RESTING_ANGLE = 0.72;

const clamp = (value) => Math.max(0, Math.min(1, value));
const pick = (colors, amount) =>
  colors[Math.max(0, Math.min(colors.length - 1, Math.floor(amount)))];
const bayerAt = (x, y) => BAYER[((y & 3) << 2) + (x & 3)];

function frameOf(size) {
  const mark = size * MARK;
  const centerX = (size - 1) / 2;
  const centerY = (size - 1) / 2 + NUCLEUS_DROP * mark;
  return {
    mark,
    centerX,
    centerY,
    hueAt: (x, y) => 1.24 + (x - centerX) / mark * 1.6 + (centerY - y) / mark * 0.76,
    pointAt({ x, y, major, minor, tilt }, theta) {
      const ex = Math.cos(theta) * major;
      const ey = Math.sin(theta) * minor;
      return [
        centerX + (x + ex * Math.cos(tilt) - ey * Math.sin(tilt)) * mark,
        centerY + (y + ex * Math.sin(tilt) + ey * Math.cos(tilt)) * mark,
      ];
    },
  };
}

// Which cells the orbits cover never changes, only how they are lit: each cell
// keeps its orbit, the angle it stands at and how much it faces the light.
function buildOrbits(size, line) {
  const { mark, centerX, centerY, pointAt } = frameOf(size);
  const radius = line / 2;
  const gap = size >= 40 ? 1 : 0;
  const samples = Math.ceil(mark * 0.594 * TAU * 3);
  const reach = Math.ceil(radius + gap);
  const traces = ORBITS.map((orbit) => {
    const distance = new Float32Array(size * size).fill(Infinity);
    const theta = new Float32Array(size * size);
    const facing = new Float32Array(size * size);
    for (let step = 0; step < samples; step++) {
      const angle = step / samples * TAU;
      const [px, py] = pointAt(orbit, angle);
      for (let y = Math.max(0, Math.round(py) - reach); y <= Math.min(size - 1, Math.round(py) + reach); y++) {
        for (let x = Math.max(0, Math.round(px) - reach); x <= Math.min(size - 1, Math.round(px) + reach); x++) {
          const away = Math.hypot(x - px, y - py);
          const cell = y * size + x;
          if (away >= distance[cell]) continue;
          distance[cell] = away;
          theta[cell] = angle;
          facing[cell] = ((px - x) * 0.6 + (py - y) * 0.8) / radius;
        }
      }
    }
    return { distance, theta, facing };
  });
  // As in the original, the falling orbit passes in front at the top crossing
  // and behind at the other three.
  const inFront = (index, cell) => {
    const [px, py] = pointAt(ORBITS[index], traces[index].theta[cell]);
    return (centerY - py > Math.abs(px - centerX)) === (index === 0);
  };

  const cells = [];
  for (let cell = 0; cell < size * size; cell++) {
    const owner = [0, 1].find((index) => {
      if (traces[index].distance[cell] > radius) return false;
      // Behind the other orbit, or in the hairline that separates the two.
      return inFront(index, cell) || traces[1 - index].distance[cell] > radius + gap;
    });
    if (owner === undefined) continue;
    const { theta, facing } = traces[owner];
    cells.push({ cell, orbit: owner, theta: theta[cell], facing: facing[cell] });
  }
  return cells;
}

const orbitCache = new Map();
function orbitCells(size, line) {
  const key = `${size}/${line}`;
  if (!orbitCache.has(key)) orbitCache.set(key, buildOrbits(size, line));
  return orbitCache.get(key);
}

// `pixels` is size * size cells; cells outside the mark stay transparent.
// - angle: where the electrons are; the two orbits run in opposite directions
// - light: 0..1, how lit an orbit is away from its electron
// - trail: how far behind an electron its light reaches, in radians
// - pulse: 0..1, swells the nucleus with the voice
// - electrons: 1 (the logo at rest) or 2 (at work)
// - line: thickness of an orbit, in cells
export function paintAtom(pixels, size, {
  angle = RESTING_ANGLE,
  light = 0.66,
  trail = 1.3,
  pulse = 0,
  electrons = 1,
  red = false,
  line = Math.max(1.2, Math.round(size * MARK * LINE)),
} = {}) {
  pixels.fill(0);
  const { mark, centerX, centerY, hueAt, pointAt } = frameOf(size);
  const headOf = (index) => (index ? 2.4 - angle : angle);

  for (const { cell, orbit, theta, facing } of orbitCells(size, line)) {
    const x = cell % size;
    const y = (cell - x) / size;
    const { direction } = ORBITS[orbit];
    const behind = ((headOf(orbit) - theta) * direction % TAU + TAU) % TAU;
    const glow = orbit < electrons && trail > 0 ? clamp(1 - behind / trail) : 0;
    const level = clamp(
      light * (0.84 + Math.sin(theta) * direction * 0.2)
      + facing * 0.14
      + glow * (0.96 - light),
    );
    const bayer = bayerAt(x, y);
    const colors = red ? RED : pick(ORBIT, hueAt(x, y) + (bayer - 0.5) * 0.9);
    pixels[cell] = pick(colors, level * (colors.length - 1) + bayer * 0.9);
  }

  // Lit from the upper left, with a faint rim on the far side.
  const ball = (cx, cy, radius, colors, boost = 0) => {
    const reach = Math.ceil(radius) + 1;
    for (let y = Math.max(0, Math.round(cy) - reach); y <= Math.min(size - 1, Math.round(cy) + reach); y++) {
      for (let x = Math.max(0, Math.round(cx) - reach); x <= Math.min(size - 1, Math.round(cx) + reach); x++) {
        const dx = (x - cx) / radius;
        const dy = (y - cy) / radius;
        const away = Math.hypot(dx, dy);
        if (away > 1) continue;
        const rim = away > 0.82 && dx + dy > 0.7 ? 0.16 : 0;
        const lit = clamp(1.02 - Math.hypot(dx + 0.38, dy + 0.42) * 0.74 + rim + boost);
        pixels[y * size + x] = pick(colors, lit * (colors.length - 1) + bayerAt(x, y) * 0.9);
      }
    }
  };
  // Balls sit on whole or half cells, or their outline would come out lopsided
  // and flicker as they move.
  const snap = (value, radius) =>
    (Math.round(radius * 2) % 2 ? Math.round(value) : Math.floor(value) + 0.5);
  const nucleus = mark * NUCLEUS_RADIUS;
  ball(
    snap(centerX, nucleus), snap(centerY, nucleus), nucleus + pulse * mark * 0.036,
    red ? RED : NUCLEUS, pulse * 0.18,
  );

  for (let index = 0; index < Math.min(electrons, 2); index++) {
    const [px, py] = pointAt(ORBITS[index], headOf(index));
    const radius = Math.max(1.1, mark * ELECTRON_RADIUS);
    ball(snap(px, radius), snap(py, radius), radius, red ? RED : pick(ORBIT, hueAt(px, py)), 0.22);
  }
}

const SMOOTHING = 4;
let enlarged = new Uint32Array(0);

// Below 48 pixels a grid of whole cells turns into noise, so the title bar and
// the small icons are drawn four times larger and averaged down. The orbits
// also get relatively thicker as the size drops, to stay legible in the tray.
export function paintSmallAtom(pixels, size, options = {}) {
  const wide = size * SMOOTHING;
  if (enlarged.length !== wide * wide) enlarged = new Uint32Array(wide * wide);
  paintAtom(enlarged, wide, { ...options, line: (0.55 + size * 0.0415) * SMOOTHING });
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let red = 0;
      let green = 0;
      let blue = 0;
      let covered = 0;
      for (let dy = 0; dy < SMOOTHING; dy++) {
        for (let dx = 0; dx < SMOOTHING; dx++) {
          const cell = enlarged[(y * SMOOTHING + dy) * wide + x * SMOOTHING + dx];
          if (!cell) continue;
          red += cell & 255;
          green += cell >> 8 & 255;
          blue += cell >> 16 & 255;
          covered++;
        }
      }
      const alpha = Math.min(255, covered / SMOOTHING ** 2 * 293);
      pixels[y * size + x] = covered
        ? (Math.round(alpha) << 24 | Math.round(blue / covered) << 16
          | Math.round(green / covered) << 8 | Math.round(red / covered)) >>> 0
        : 0;
    }
  }
}
