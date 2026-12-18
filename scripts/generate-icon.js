// Vygeneruje build/icon.png (512×512) jen s pomocí Node.js, bez závislostí.
//
// Motiv: „orbitální jádro“ — zářící jádro uprostřed a tři barevné
// orbity s uzly kolem něj, jako několik AI kroužících kolem jednoho
// okna. Kresleno přes vzdálenostní funkce (SDF) s 2× supersamplingem,
// takže hrany jsou hladké i v malé velikosti v docku/taskbaru.
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const SIZE = 512;
const SS = 2; // supersampling
const W = SIZE * SS;
const hi = new Float32Array(W * W * 4); // RGBA 0..255, alfa 0..1

const clamp01 = (v) => Math.min(1, Math.max(0, v));
const lerp = (a, b, t) => a + (b - a) * t;
const mix = (c1, c2, t) => c1.map((v, i) => lerp(v, c2[i], t));
// Hladký přechod: 1 uvnitř, 0 venku, měkká hrana o šířce `soft`.
const falloff = (dist, soft) => clamp01(0.5 - dist / soft);

function blend(x, y, color, alpha) {
  if (alpha <= 0) return;
  const i = (y * W + x) * 4;
  const a = clamp01(alpha);
  hi[i] = lerp(hi[i], color[0], a);
  hi[i + 1] = lerp(hi[i + 1], color[1], a);
  hi[i + 2] = lerp(hi[i + 2], color[2], a);
  hi[i + 3] = Math.max(hi[i + 3], a);
}

// Vzdálenost od zaobleného čtverce (záporná uvnitř).
function roundedRectDist(x, y, inset, radius) {
  const cx = W / 2, cy = W / 2;
  const hx = W / 2 - inset - radius, hy = W / 2 - inset - radius;
  const qx = Math.abs(x - cx) - hx, qy = Math.abs(y - cy) - hy;
  const ax = Math.max(qx, 0), ay = Math.max(qy, 0);
  return Math.hypot(ax, ay) + Math.min(Math.max(qx, qy), 0) - radius;
}

// Orbity: úhel natočení, poloosy, barva, poloha uzlu (parametr t).
const ORBITS = [
  { angle: -0.42, a: 0.40, b: 0.155, color: [34, 211, 238], nodeT: 0.35, nodeR: 0.040 }, // azurová
  { angle: 0.62, a: 0.40, b: 0.155, color: [167, 139, 250], nodeT: 2.55, nodeR: 0.034 }, // fialová
  { angle: 1.62, a: 0.40, b: 0.155, color: [244, 114, 182], nodeT: 4.45, nodeR: 0.030 }, // růžová
];

// Deterministické „hvězdy“ v pozadí.
const STARS = Array.from({ length: 90 }, (_, i) => {
  const rnd = (seed) => {
    const v = Math.sin(seed * 127.1 + i * 311.7) * 43758.5453;
    return v - Math.floor(v);
  };
  return { x: rnd(1), y: rnd(2), r: 0.0016 + rnd(3) * 0.0028, a: 0.25 + rnd(4) * 0.55 };
});

const BG_A = [10, 14, 38];    // hluboká námořnická
const BG_B = [38, 16, 78];    // indigo
const CORE_A = [255, 255, 255];
const CORE_B = [56, 189, 248];

for (let y = 0; y < W; y++) {
  for (let x = 0; x < W; x++) {
    const u = x / W, v = y / W;             // 0..1
    const px = u - 0.5, py = v - 0.5;       // střed 0,0
    const distC = Math.hypot(px, py);

    // Pozadí: zaoblený čtverec s diagonálním gradientem a záři uprostřed.
    const bgDist = roundedRectDist(x, y, 0.035 * W, 0.225 * W);
    const bgAlpha = falloff(bgDist, 2.5);
    if (bgAlpha <= 0) continue;
    let bg = mix(BG_A, BG_B, clamp01((u + v) / 2));
    const glow = Math.exp(-(distC * distC) / 0.055);
    bg = mix(bg, [30, 64, 140], glow * 0.55);
    blend(x, y, bg, bgAlpha);

    // Jemný světlý okraj čtverce.
    const rim = falloff(Math.abs(bgDist + 1.6 * SS), 2.2 * SS) * 0.5;
    blend(x, y, [129, 140, 248], rim * bgAlpha);

    // Hvězdy.
    for (const star of STARS) {
      const d = Math.hypot(u - star.x, v - star.y);
      if (d < star.r * 3) {
        blend(x, y, [226, 232, 255], falloff(d - star.r, star.r * 2) * star.a * bgAlpha);
      }
    }

    // Orbity: záře + ostrá čára.
    for (const orbit of ORBITS) {
      const cos = Math.cos(-orbit.angle), sin = Math.sin(-orbit.angle);
      const rx = px * cos - py * sin, ry = px * sin + py * cos;
      const q = Math.hypot(rx / orbit.a, ry / orbit.b);
      const ringDist = Math.abs(q - 1) * orbit.b * W; // přibližně v pixelech
      blend(x, y, orbit.color, Math.exp(-(ringDist * ringDist) / (2 * (7 * SS) ** 2)) * 0.35 * bgAlpha);
      blend(x, y, orbit.color, falloff(ringDist - 4.6 * SS, 2.4 * SS) * 0.95 * bgAlpha);
    }

    // Uzly na orbitách: barevný disk s bílým středem.
    for (const orbit of ORBITS) {
      const cos = Math.cos(orbit.angle), sin = Math.sin(orbit.angle);
      const ex = orbit.a * Math.cos(orbit.nodeT), ey = orbit.b * Math.sin(orbit.nodeT);
      const nx = ex * cos - ey * sin, ny = ex * sin + ey * cos;
      const d = Math.hypot(px - nx, py - ny) * W;
      blend(x, y, orbit.color, Math.exp(-(d * d) / (2 * (16 * SS) ** 2)) * 0.5 * bgAlpha);
      blend(x, y, orbit.color, falloff(d - orbit.nodeR * W, 2.4 * SS) * bgAlpha);
      blend(x, y, [255, 255, 255], falloff(d - orbit.nodeR * 0.42 * W, 2 * SS) * bgAlpha);
    }

    // Jádro: gradientní koule s čtyřcípou jiskrou.
    const coreR = 0.108 * W;
    const coreDist = distC * W;
    blend(x, y, [56, 189, 248], Math.exp(-(coreDist * coreDist) / (2 * (52 * SS) ** 2)) * 0.55 * bgAlpha);
    const coreT = clamp01(distC / 0.108);
    const coreColor = mix(CORE_A, CORE_B, Math.pow(coreT, 1.4));
    blend(x, y, coreColor, falloff(coreDist - coreR, 2.4 * SS) * bgAlpha);
    // Jiskra: |x|^p + |y|^p tvar.
    const spark = Math.pow(Math.abs(px) / 0.034, 1.6) + Math.pow(Math.abs(py) / 0.034, 1.6);
    blend(x, y, [30, 58, 138], falloff((spark - 1) * 0.05 * W, 2 * SS) * 0.85 * bgAlpha);
  }
}

// Downscale supersamplingu na cílovou velikost.
const pixels = Buffer.alloc(SIZE * SIZE * 4);
for (let y = 0; y < SIZE; y++) {
  for (let x = 0; x < SIZE; x++) {
    let r = 0, g = 0, b = 0, a = 0;
    for (let dy = 0; dy < SS; dy++) {
      for (let dx = 0; dx < SS; dx++) {
        const i = ((y * SS + dy) * W + x * SS + dx) * 4;
        r += hi[i]; g += hi[i + 1]; b += hi[i + 2]; a += hi[i + 3];
      }
    }
    const n = SS * SS, o = (y * SIZE + x) * 4;
    pixels[o] = Math.round(r / n);
    pixels[o + 1] = Math.round(g / n);
    pixels[o + 2] = Math.round(b / n);
    pixels[o + 3] = Math.round((a / n) * 255);
  }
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
