// Gera os ícones PNG do PWA sem dependências externas.
import { deflateSync } from "node:zlib";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(__dirname, "..", "public", "icons");

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

function png(width, height, pixels) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;  // bits por canal
  ihdr[9] = 6;  // RGBA
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0;
    pixels.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  return Buffer.concat([
    signature,
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function render(size, { maskable = false } = {}) {
  const pixels = Buffer.alloc(size * size * 4);
  const radius = maskable ? size * 0.5 : size * 0.24;
  const center = size / 2;
  const ringRadius = size * (maskable ? 0.29 : 0.33);
  const ringWidth = size * 0.075;
  const dotRadius = size * 0.075;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      const dx = x + 0.5 - center;
      const dy = y + 0.5 - center;

      // fundo escuro com cantos arredondados
      const qx = Math.max(Math.abs(dx) - (size / 2 - radius), 0);
      const qy = Math.max(Math.abs(dy) - (size / 2 - radius), 0);
      const outside = maskable ? 0 : Math.hypot(qx, qy) - radius;
      let alpha = outside > 0 ? 0 : 255;
      if (outside > 0 && outside > 0.8) alpha = 0;

      // gradiente diagonal
      const t = (x / size) * 0.55 + (y / size) * 0.45;
      let r = Math.round(9 + t * 8);
      let g = Math.round(14 + t * 16);
      let b = Math.round(18 + t * 20);

      const dist = Math.hypot(dx, dy);

      // halo verde suave
      const halo = Math.max(0, 1 - Math.abs(dist - ringRadius) / (ringWidth * 1.9));
      if (halo > 0) {
        r += halo * 10;
        g += halo * 44;
        b += halo * 28;
      }

      // anel verde
      if (Math.abs(dist - ringRadius) <= ringWidth / 2) {
        const edge = Math.min(1, (ringWidth / 2 - Math.abs(dist - ringRadius)) / 1.4);
        r = r * (1 - edge) + 46 * edge;
        g = g * (1 - edge) + 230 * edge;
        b = b * (1 - edge) + 168 * edge;
      }

      // miolo
      if (dist <= dotRadius) {
        const edge = Math.min(1, (dotRadius - dist) / 1.2);
        r = r * (1 - edge) + 46 * edge;
        g = g * (1 - edge) + 230 * edge;
        b = b * (1 - edge) + 168 * edge;
      }

      pixels[i] = Math.min(255, Math.round(r));
      pixels[i + 1] = Math.min(255, Math.round(g));
      pixels[i + 2] = Math.min(255, Math.round(b));
      pixels[i + 3] = alpha;
    }
  }

  return png(size, size, pixels);
}

await mkdir(OUT, { recursive: true });
await writeFile(path.join(OUT, "icon-192.png"), render(192));
await writeFile(path.join(OUT, "icon-512.png"), render(512));
await writeFile(path.join(OUT, "maskable-512.png"), render(512, { maskable: true }));
console.log("ícones gerados em public/icons");
