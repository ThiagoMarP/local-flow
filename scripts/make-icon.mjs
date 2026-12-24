// Draws assets/icon.ico (window, taskbar, tray and installer) and
// assets/icon.png (MSIX) from src/renderer/atom.js, the same atom the panel
// shows. app-icon.png is the original artwork the atom was measured on.
// Usage: npm run icon
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import { paintAtom, paintSmallAtom } from "../src/renderer/atom.js";

// 24, 32, 40 and 48 are the taskbar at 100, 125 or 150 and 200% scale; 16 and
// 20 are the tray.
export const ICON_SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256];
const GRID = 64;

// size * size RGBA pixels, one 32-bit little-endian value each.
export function iconPixels(size) {
  const pixels = new Uint32Array(size * size);
  if (size < 48) {
    paintSmallAtom(pixels, size);
    return pixels;
  }
  if (size <= GRID) {
    paintAtom(pixels, size);
    return pixels;
  }
  // From here on each cell is a square of whole pixels.
  const cells = new Uint32Array(GRID * GRID);
  paintAtom(cells, GRID);
  const scale = size / GRID;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      pixels[y * size + x] = cells[Math.floor(y / scale) * GRID + Math.floor(x / scale)];
    }
  }
  return pixels;
}

function encodePng(pixels, size) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const length = Buffer.alloc(4);
    const checksum = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    checksum.writeUInt32BE(zlib.crc32(body));
    return Buffer.concat([length, body, checksum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 6, 0, 0, 0], 8); // 8 bits per channel, RGBA
  const line = size * 4;
  const raw = Buffer.alloc((line + 1) * size); // each line starts with filter 0
  const bytes = Buffer.from(pixels.buffer, pixels.byteOffset, pixels.byteLength);
  for (let y = 0; y < size; y++) bytes.copy(raw, y * (line + 1) + 1, y * line, (y + 1) * line);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// An .ico with PNG entries, which Windows reads since Vista.
function encodeIco(images) {
  const header = Buffer.alloc(6 + 16 * images.length);
  header.writeUInt16LE(1, 2); // icon
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach(({ size, png }, index) => {
    const entry = 6 + index * 16;
    header.writeUInt8(size % 256, entry); // 0 stands for 256
    header.writeUInt8(size % 256, entry + 1);
    header.writeUInt16LE(1, entry + 4); // planes
    header.writeUInt16LE(32, entry + 6); // bits per pixel
    header.writeUInt32LE(png.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += png.length;
  });
  return Buffer.concat([header, ...images.map(({ png }) => png)]);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const assets = path.resolve(import.meta.dirname, "..", "assets");
  const images = ICON_SIZES.map((size) => ({ size, png: encodePng(iconPixels(size), size) }));
  await mkdir(assets, { recursive: true });
  await writeFile(path.join(assets, "icon.ico"), encodeIco(images));
  await writeFile(path.join(assets, "icon.png"), images.at(-1).png);
  console.log(`assets/icon.ico (${ICON_SIZES.join(", ")}) and assets/icon.png`);
}
