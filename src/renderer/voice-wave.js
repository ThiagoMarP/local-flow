// The voice while it is being recorded, as columns of cells: the newest on the
// right, sliding left and coming apart into dots as it gets old. It runs from
// the logo's cyan (now) to its violet (a few seconds ago).
import { bayerAt, createSurface, ramp } from "./pixels.js";

const COLUMNS = 56;
const ARM = 4;
const ROWS = ARM * 2 + 1;
const CELL = 4;
// One column holds the loudest moment of this long.
const COLUMN_MS = 80;
// Quieter than this is the room, not somebody speaking.
const ROOM = 0.08;
// How much of the loudest moment is still remembered a column later: half of it
// after about four seconds.
const MEMORY = 0.985;

const HUES = [
  ramp("#2f1d73", "#5a37c4", "#8457f5", "#ab8bff"),
  ramp("#173a92", "#1c55cf", "#2f7ff2", "#63adff"),
  ramp("#0f4a7d", "#1583c6", "#22b4f0", "#6fdcff"),
];
const NEWEST = ramp("#6fdcff", "#a9e6ff", "#e2f8ff", "#ffffff");

export function paintWave(pixels, columns, levels) {
  const rows = pixels.length / columns;
  const middle = (rows - 1) / 2;
  pixels.fill(0);
  for (let x = 0; x < columns; x += 1) {
    const age = (columns - 1 - x) / columns;
    const reach = Math.round(levels[x] * middle);
    for (let y = middle - reach; y <= middle + reach; y += 1) {
      const dither = bayerAt(x, y);
      const edge = Math.abs(y - middle) / (middle + 1);
      const light = (1 - age * 0.85) * (1 - edge * 0.45);
      // Silence stays as a dotted line; the old columns lose cells.
      if (light < dither * (reach ? 0.62 : 1.1)) continue;
      const hue = Math.min(2, Math.floor((1 - age) * 3 + (dither - 0.5) * 0.9));
      const colors = x === columns - 1 && reach ? NEWEST : HUES[Math.max(0, hue)];
      pixels[y * columns + x] = colors[Math.min(3, Math.floor(light * 4 + (dither - 0.5) * 0.8))];
    }
  }
}

// How loud is loud depends on the microphone, so the voice is measured against
// the loudest it was lately: a syllable shows as a syllable on any of them.
export function createVoiceScale() {
  let loudest = 0;
  return (peak) => {
    loudest = Math.max(ROOM, loudest * MEMORY, peak);
    return (peak / loudest) ** 1.25;
  };
}

export function createVoiceWave(canvas) {
  const surface = createSurface(canvas);
  const levels = new Float32Array(COLUMNS);
  let scale = createVoiceScale();
  let loudest = 0;
  let columnAt = 0;
  surface.resize(COLUMNS, ROWS, CELL);

  function draw() {
    paintWave(surface.pixels, COLUMNS, levels);
    surface.show();
  }

  return {
    // `peak` is the loudest sample of a moment, from 0 to 1.
    feed(peak, now = performance.now()) {
      loudest = Math.max(loudest, peak);
      if (now - columnAt < COLUMN_MS) return;
      columnAt = now;
      levels.copyWithin(0, 1);
      levels[COLUMNS - 1] = scale(loudest);
      loudest = 0;
      draw();
    },
    clear() {
      levels.fill(0);
      scale = createVoiceScale();
      loudest = 0;
      columnAt = 0;
      draw();
    },
  };
}
