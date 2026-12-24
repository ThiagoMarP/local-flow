// What everything drawn in cells shares: the ordered dither, colours as 32-bit
// writes and the canvas they go to.

// Ordered dithering, the same matrix the capsule uses.
export const BAYER = Float32Array.from(
  [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5],
  (value) => (value + 0.5) / 16,
);
export const bayerAt = (x, y) => BAYER[((y & 3) << 2) + (x & 3)];

// Little-endian RGBA, so a whole cell is one 32-bit write.
export function packed(hex) {
  const value = parseInt(hex.slice(1), 16);
  return (255 << 24 | (value & 255) << 16 | (value & 0xff00) | value >> 16) >>> 0;
}
export const ramp = (...colors) => Uint32Array.from(colors, packed);

// A canvas with one pixel per cell; CSS scales it up without smoothing.
export function createSurface(canvas) {
  const context = canvas.getContext("2d");
  let image = null;
  return {
    pixels: null,
    // `cell` is the side of a cell in CSS pixels. Returns false when the grid
    // did not change, and the picture on it is still good.
    resize(cols, rows, cell) {
      canvas.style.width = `${cols * cell}px`;
      canvas.style.height = `${rows * cell}px`;
      if (image && canvas.width === cols && canvas.height === rows) return false;
      canvas.width = cols;
      canvas.height = rows;
      image = context.createImageData(cols, rows);
      this.pixels = new Uint32Array(image.data.buffer);
      return true;
    },
    show() {
      context.putImageData(image, 0, 0);
    },
  };
}

// A fade made of cells instead of transparency, as a picture for CSS: empty on
// the left, `strength` of the cells lit on the right.
export function ditherFade({ cols, rows, color, cell = 2, strength = 1 }) {
  const canvas = document.createElement("canvas");
  canvas.width = cols * cell;
  canvas.height = rows * cell;
  const context = canvas.getContext("2d");
  context.fillStyle = color;
  for (let y = 0; y < rows; y += 1) {
    for (let x = 0; x < cols; x += 1) {
      const light = ((x + 1) / cols) ** 1.6 * strength;
      if (light > bayerAt(x, y)) context.fillRect(x * cell, y * cell, cell, cell);
    }
  }
  return canvas.toDataURL();
}
