#!/usr/bin/env node
// Renders the Helm mark (a dark ship's wheel with handles on a mint tile) to PNGs, and to docs/assets/helm.svg.
// No dependencies: signed-distance shapes, 4×4 supersampling, a tiny PNG encoder.
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const out = fileURLToPath(new URL("../packages/extension/public/icons/", import.meta.url));

function crc32(buf) {
  let c,
    crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size, rgba) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const sdRoundRect = (x, y, half, r) => {
  const qx = Math.abs(x) - half + r,
    qy = Math.abs(y) - half + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
};
const sdSegment = (px, py, ax, ay, bx, by) => {
  const pax = px - ax,
    pay = py - ay,
    bax = bx - ax,
    bay = by - ay;
  const h = Math.max(0, Math.min(1, (pax * bax + pay * bay) / (bax * bax + bay * bay)));
  return Math.hypot(pax - bax * h, pay - bay * h);
};

/**
 * The glyph per size: a ship's wheel with handles. Small sizes get fewer, thicker parts so they
 * stay a wheel at 16 px instead of turning into a grey blot.
 */
const SPEC = {
  16: { spokes: 8, ring: 0.235, ringW: 0.085, hub: 0.07, hole: 0, spokeW: 0.07, knobR: 0.068, knobAt: 0.405, rot: 0 },
  32: { spokes: 8, ring: 0.225, ringW: 0.08, hub: 0.085, hole: 0, spokeW: 0.058, knobR: 0.058, knobAt: 0.38, rot: 0 },
  48: { spokes: 8, ring: 0.215, ringW: 0.075, hub: 0.09, hole: 0.035, spokeW: 0.05, knobR: 0.052, knobAt: 0.37, rot: 0 },
  128: { spokes: 8, ring: 0.215, ringW: 0.068, hub: 0.088, hole: 0.036, spokeW: 0.044, knobR: 0.047, knobAt: 0.372, rot: 0 },
};

/** Signed distance to the wheel (negative inside). */
function sdWheel(x, y, g) {
  const r = Math.hypot(x, y);
  let d = Math.abs(r - g.ring) - g.ringW / 2;
  d = Math.min(d, r - g.hub);
  for (let i = 0; i < g.spokes; i++) {
    const a = (i / g.spokes) * Math.PI * 2 + g.rot - Math.PI / 2;
    const c = Math.cos(a),
      s = Math.sin(a);
    d = Math.min(d, sdSegment(x, y, 0, 0, c * g.knobAt, s * g.knobAt) - g.spokeW / 2);
    d = Math.min(d, Math.hypot(x - c * g.knobAt, y - s * g.knobAt) - g.knobR);
  }
  if (g.hole) d = Math.max(d, -(r - g.hole));
  return d;
}

const INK_GLYPH = [8, 20, 24];
const TOP = [134, 244, 222];
const BOTTOM = [34, 200, 228];

function render(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const S = 6;
  const g = SPEC[size];
  // the tile fills the whole icon at 16 px, where every pixel counts; larger sizes keep a margin like other toolbar icons
  const half = size <= 16 ? 0.5 : 0.47;
  const corner = size <= 16 ? 0.2 : 0.22;
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let tileA = 0,
        glyphA = 0;
      for (let sy = 0; sy < S; sy++)
        for (let sx = 0; sx < S; sx++) {
          const x = (px + (sx + 0.5) / S) / size - 0.5;
          const y = (py + (sy + 0.5) / S) / size - 0.5;
          if (sdRoundRect(x, y, half, corner) > 0) continue;
          tileA++;
          if (sdWheel(x, y, g) <= 0) glyphA++;
        }
      const o = (py * size + px) * 4;
      if (!tileA) continue;
      const t = Math.max(0, Math.min(1, (py + 0.5) / size + (px + 0.5) / size / 4 - 0.1));
      // a soft light from the top edge gives the tile some depth without a visible gradient band
      const shine = Math.max(0, 1 - ((py + 0.5) / size) * 3) * 0.08;
      const tile = TOP.map((c, i) => Math.min(255, c + (BOTTOM[i] - c) * t + 255 * shine));
      const k = glyphA / tileA;
      const col = tile.map((c, i) => c * (1 - k) + INK_GLYPH[i] * k);
      rgba[o] = Math.round(col[0]);
      rgba[o + 1] = Math.round(col[1]);
      rgba[o + 2] = Math.round(col[2]);
      rgba[o + 3] = Math.round((tileA / (S * S)) * 255);
    }
  }
  return png(size, rgba);
}

/** The same mark as SVG, for the README and anywhere a vector is better. */
function svg() {
  const g = SPEC[128];
  const u = (v) => +(v * 128 + 64).toFixed(2);
  const L = (v) => +(v * 128).toFixed(2);
  const parts = [];
  for (let i = 0; i < g.spokes; i++) {
    const a = (i / g.spokes) * Math.PI * 2 - Math.PI / 2;
    const ex = Math.cos(a) * g.knobAt,
      ey = Math.sin(a) * g.knobAt;
    parts.push(`<line x1="64" y1="64" x2="${u(ex)}" y2="${u(ey)}" stroke-width="${L(g.spokeW)}"/>`);
    parts.push(`<circle cx="${u(ex)}" cy="${u(ey)}" r="${L(g.knobR)}" fill="#081418" stroke="none"/>`);
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128" role="img" aria-label="Helm">
  <defs><linearGradient id="t" x1="0" y1="0" x2="0.35" y2="1"><stop offset="0" stop-color="#86F4DE"/><stop offset="1" stop-color="#22C8E4"/></linearGradient>
  <mask id="m"><rect width="128" height="128" fill="#fff"/><circle cx="64" cy="64" r="${L(g.hole)}" fill="#000"/></mask></defs>
  <rect x="${L(0.03)}" y="${L(0.03)}" width="${L(0.94)}" height="${L(0.94)}" rx="${L(0.22)}" fill="url(#t)"/>
  <g stroke="#081418" stroke-linecap="round" fill="none" mask="url(#m)">
    <circle cx="64" cy="64" r="${L(g.ring)}" stroke-width="${L(g.ringW)}"/>
    ${parts.join("\n    ")}
    <circle cx="64" cy="64" r="${L(g.hub)}" fill="#081418" stroke="none"/>
  </g>
</svg>
`;
}

mkdirSync(out, { recursive: true });
for (const s of [16, 32, 48, 128]) writeFileSync(`${out}icon-${s}.png`, render(s));
const docs = fileURLToPath(new URL("../docs/assets/", import.meta.url));
mkdirSync(docs, { recursive: true });
writeFileSync(`${docs}helm.svg`, svg());
console.error(`icons → ${out}`);
