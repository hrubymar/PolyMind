// Vygeneruje build/icon.png (512×512) jen s pomocí Node.js, bez závislostí.
// Levá polovina tmavá s písmenem G (Grok), pravá modrá s M (Muse).
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const SIZE = 512;
const pixels = Buffer.alloc(SIZE * SIZE * 4);

const GLYPHS = {
  G: ['01110', '10001', '10000', '10111', '10001', '10001', '01110'],
  M: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
};

function setPixel(x, y, [r, g, b, a]) {
  const i = (y * SIZE + x) * 4;
  pixels[i] = r; pixels[i + 1] = g; pixels[i + 2] = b; pixels[i + 3] = a;
}

function insideRounded(x, y) {
  const r = 96, m = 8;
  const cx = Math.min(Math.max(x, m + r), SIZE - m - r);
  const cy = Math.min(Math.max(y, m + r), SIZE - m - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
}

for (let y = 0; y < SIZE; y++) {
  for (let x = 0; x < SIZE; x++) {
    if (!insideRounded(x, y)) continue;
    setPixel(x, y, x < SIZE / 2 ? [15, 16, 20, 255] : [61, 90, 254, 255]);
    if (Math.abs(x - SIZE / 2) < 2) setPixel(x, y, [255, 255, 255, 90]);
  }
}

const BLOCK = 20;
for (const [letter, centerX] of [['G', SIZE / 4], ['M', (3 * SIZE) / 4]]) {
  const rows = GLYPHS[letter];
  const w = rows[0].length * BLOCK, h = rows.length * BLOCK;
  rows.forEach((row, ry) => {
    [...row].forEach((bit, rx) => {
      if (bit !== '1') return;
      for (let dy = 0; dy < BLOCK; dy++) {
        for (let dx = 0; dx < BLOCK; dx++) {
          setPixel(
            Math.round(centerX - w / 2 + rx * BLOCK + dx),
            Math.round(SIZE / 2 - h / 2 + ry * BLOCK + dy),
            [255, 255, 255, 255],
          );
        }
      }
    });
  });
}

// Minimální PNG enkodér.
const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

const raw = Buffer.alloc(SIZE * (SIZE * 4 + 1));
for (let y = 0; y < SIZE; y++) {
  pixels.copy(raw, y * (SIZE * 4 + 1) + 1, y * SIZE * 4, (y + 1) * SIZE * 4);
}
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(SIZE, 0); ihdr.writeUInt32BE(SIZE, 4);
ihdr[8] = 8; ihdr[9] = 6; // 8 bitů, RGBA

const png = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  chunk('IHDR', ihdr),
  chunk('IDAT', zlib.deflateSync(raw)),
  chunk('IEND', Buffer.alloc(0)),
]);

const out = path.join(__dirname, '..', 'build', 'icon.png');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, png);
console.log(`Ikona zapsána: ${out} (${png.length} B)`);
