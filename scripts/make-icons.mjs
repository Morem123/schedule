// Рисует PNG-иконки без внешних зависимостей (чистый Node + zlib)
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT_DIR = path.join(ROOT, "icons");

const BG = [27, 29, 32, 255];
const GREEN = [95, 220, 124, 255];
const SS = 4; // суперсэмплинг

function crc32(buf) {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function encodePNG(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0;
    rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  return Buffer.concat([
    sig,
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function insideRoundRect(x, y, left, top, w, h, r) {
  if (x < left || x > left + w || y < top || y > top + h) return false;
  const cx = Math.min(Math.max(x, left + r), left + w - r);
  const cy = Math.min(Math.max(y, top + r), top + h - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
}

function makeIcon(size) {
  const W = size * SS;
  const H = size * SS;
  const px = Buffer.alloc(W * H * 4);

  const pad = W * 0.04;
  const bgR = W * 0.22;
  const cx = W / 2;
  const cy = H / 2;
  const circleR = W * 0.3;

  const barW = W * 0.3;
  const barH = H * 0.045;
  const barR = barH / 2;
  const barX = cx - barW / 2;
  const bars = [0.43, 0.5, 0.57].map((p) => H * p - barH / 2);

  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let color = [0, 0, 0, 0];

      if (insideRoundRect(x, y, pad, pad, W - pad * 2, H - pad * 2, bgR)) {
        color = BG;
      }
      const inCircle = (x - cx) ** 2 + (y - cy) ** 2 <= circleR * circleR;
      if (inCircle) {
        color = GREEN;
        for (const by of bars) {
          if (insideRoundRect(x, y, barX, by, barW, barH, barR)) color = BG;
        }
      }

      const i = (y * W + x) * 4;
      px[i] = color[0];
      px[i + 1] = color[1];
      px[i + 2] = color[2];
      px[i + 3] = color[3];
    }
  }

  // даунсэмплинг
  const out = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const i = ((y * SS + sy) * W + (x * SS + sx)) * 4;
          r += px[i];
          g += px[i + 1];
          b += px[i + 2];
          a += px[i + 3];
        }
      }
      const n = SS * SS;
      const o = (y * size + x) * 4;
      out[o] = Math.round(r / n);
      out[o + 1] = Math.round(g / n);
      out[o + 2] = Math.round(b / n);
      out[o + 3] = Math.round(a / n);
    }
  }

  return encodePNG(size, size, out);
}

fs.mkdirSync(OUT_DIR, { recursive: true });
for (const size of [192, 512]) {
  const file = path.join(OUT_DIR, `icon-${size}.png`);
  fs.writeFileSync(file, makeIcon(size));
  console.log("готово:", path.relative(ROOT, file));
}

const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <rect x="20" y="20" width="472" height="472" rx="112" fill="#1b1d20"/>
  <circle cx="256" cy="256" r="154" fill="#5fdc7c"/>
  <g fill="#1b1d20">
    <rect x="180" y="220" width="152" height="23" rx="11.5"/>
    <rect x="180" y="256" width="152" height="23" rx="11.5"/>
    <rect x="180" y="292" width="152" height="23" rx="11.5"/>
  </g>
</svg>
`;
fs.writeFileSync(path.join(OUT_DIR, "icon.svg"), svg, "utf8");
console.log("готово: icons/icon.svg");
