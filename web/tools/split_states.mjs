// node tools/split_states.mjs in_fixed.glb out_dir [bits=12]
// Faster first load: the page shows the room as soon as ONE time of day has arrived; the other states' baked light
// follows in the background (same picture, shorter first load).
//  1. desk.glb       = geometry + textures + the first state's light (_GI) only, Draco (generic attributes 12 bit)
//  2. gi_<state>.bin = the other states' light, in the vertex order the Draco decoder gives back. Draco reorders
//     vertices, so the order is found by decoding desk.glb here (same bitstream -> same order in the browser) and
//     matching every decoded vertex to its source vertex (position, normal, uv and the first state's light).
//     Format: zlib( header json length u32 + json + for each primitive, each channel: zigzag deltas of 12-bit values,
//     low bytes then high bytes ). The page inflates it with DecompressionStream('deflate').
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, prune, draco } from '@gltf-transform/functions';
import draco3d from 'draco3dgltf';
import fs from 'node:fs'; import path from 'node:path'; import zlib from 'node:zlib';
const [src, outDir, bitsArg] = process.argv.slice(2);
const BITS = +(bitsArg || 12), QMAX = (1 << BITS) - 1;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'draco3d.encoder': await draco3d.createEncoderModule(), 'draco3d.decoder': await draco3d.createDecoderModule() });

// primitives in the order three.js meets them (scene nodes depth first, then each mesh's primitives)
function prims(doc) {
  const out = [];
  const walk = (n) => { const m = n.getMesh(); if (m) for (const p of m.listPrimitives()) out.push(p); for (const c of n.listChildren()) walk(c); };
  for (const s of doc.getRoot().listScenes()) for (const n of s.listChildren()) walk(n);
  return out;
}
const t0 = Date.now();
const raw = await io.read(src);
const rawPrims = prims(raw);
const extraNames = [...new Set(rawPrims.flatMap((p) => p.listSemantics().filter((s) => /^_GI_/.test(s))))];
console.log('primitives', rawPrims.length, 'extra states', extraNames.join(' '));
// keep copies of what matching needs before the attributes are dropped
const keep = rawPrims.map((p) => ({
  pos: p.getAttribute('POSITION').getArray().slice(), nrm: p.getAttribute('NORMAL')?.getArray().slice(), uv: p.getAttribute('TEXCOORD_0')?.getArray().slice(),
  gi: p.getAttribute('_GI')?.getArray().slice(), extra: Object.fromEntries(extraNames.map((s) => [s, p.getAttribute(s)?.getArray().slice()])),
}));
for (const p of rawPrims) for (const s of extraNames) p.setAttribute(s, null);
await raw.transform(dedup({ propertyTypes: ['Accessor', 'Mesh', 'Texture'] }), prune(),
  draco({ method: 'edgebreaker', quantizePosition: +(process.env.QPOS || 16), quantizeNormal: +(process.env.QNRM || 12), quantizeTexcoord: 18, quantizeColor: 10, quantizeGeneric: BITS }));
fs.mkdirSync(outDir, { recursive: true });
const glbOut = path.join(outDir, 'desk.glb');
await io.write(glbOut, raw);
console.log('desk.glb', (fs.statSync(glbOut).size / 1e6).toFixed(1), 'MB', ((Date.now() - t0) / 1000).toFixed(0), 's');

// decode it again and match
const dec = await io.read(glbOut);
const decPrims = prims(dec);
if (decPrims.length !== keep.length) throw new Error('primitive count changed ' + decPrims.length + ' vs ' + keep.length);
const header = { bits: BITS, states: extraNames.map((s) => s.slice(4).toLowerCase()), counts: [], ranges: {} };
const outArrays = Object.fromEntries(extraNames.map((s) => [s, []]));
let worstPos = 0, giBad = 0, total = 0;
for (let k = 0; k < decPrims.length; k++) {
  const K = keep[k], D = decPrims[k];
  const dp = D.getAttribute('POSITION').getArray(), dn = D.getAttribute('NORMAL')?.getArray(), du = D.getAttribute('TEXCOORD_0')?.getArray(), dg = D.getAttribute('_GI')?.getArray();
  const n = K.pos.length / 3, m = dp.length / 3; header.counts.push(m);
  // grid over the source positions; cell from this primitive's size (Draco steps are size / 65535)
  let mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) { mn[c] = Math.min(mn[c], K.pos[i * 3 + c]); mx[c] = Math.max(mx[c], K.pos[i * 3 + c]); }
  const ext = Math.max(mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2], 1e-6), cell = Math.max(ext / 65535 * 4, 1e-6);
  const key = (x, y, z) => Math.floor((x - mn[0]) / cell) + ',' + Math.floor((y - mn[1]) / cell) + ',' + Math.floor((z - mn[2]) / cell);
  const grid = new Map();
  for (let i = 0; i < n; i++) { const kk = key(K.pos[i * 3], K.pos[i * 3 + 1], K.pos[i * 3 + 2]); let a = grid.get(kk); if (!a) grid.set(kk, a = []); a.push(i); }
  const map = new Int32Array(m);
  for (let j = 0; j < m; j++) {
    const x = dp[j * 3], y = dp[j * 3 + 1], z = dp[j * 3 + 2];
    const cx = Math.floor((x - mn[0]) / cell), cy = Math.floor((y - mn[1]) / cell), cz = Math.floor((z - mn[2]) / cell);
    let best = -1, bd = Infinity;
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++) {
      const list = grid.get((cx + a) + ',' + (cy + b) + ',' + (cz + c)); if (!list) continue;
      for (const i of list) {
        let d = ((K.pos[i * 3] - x) ** 2 + (K.pos[i * 3 + 1] - y) ** 2 + (K.pos[i * 3 + 2] - z) ** 2) / (cell * cell);
        if (dn && K.nrm) d += ((K.nrm[i * 3] - dn[j * 3]) ** 2 + (K.nrm[i * 3 + 1] - dn[j * 3 + 1]) ** 2 + (K.nrm[i * 3 + 2] - dn[j * 3 + 2]) ** 2) * 100;
        if (du && K.uv) d += ((K.uv[i * 2] - du[j * 2]) ** 2 + (K.uv[i * 2 + 1] - du[j * 2 + 1]) ** 2) * 1e4;
        if (dg && K.gi) d += ((K.gi[i * 3] - dg[j * 3]) ** 2 + (K.gi[i * 3 + 1] - dg[j * 3 + 1]) ** 2 + (K.gi[i * 3 + 2] - dg[j * 3 + 2]) ** 2) * 1e4;
        if (d < bd) { bd = d; best = i; }
      }
    }
    if (best < 0) {   // fallback: brute force (should not happen)
      for (let i = 0; i < n; i++) { const d = (K.pos[i * 3] - x) ** 2 + (K.pos[i * 3 + 1] - y) ** 2 + (K.pos[i * 3 + 2] - z) ** 2; if (d < bd) { bd = d; best = i; } }
    }
    map[j] = best;
    worstPos = Math.max(worstPos, Math.hypot(K.pos[best * 3] - x, K.pos[best * 3 + 1] - y, K.pos[best * 3 + 2] - z));
    if (dg && K.gi) { const e = Math.max(Math.abs(K.gi[best * 3] - dg[j * 3]), Math.abs(K.gi[best * 3 + 1] - dg[j * 3 + 1]), Math.abs(K.gi[best * 3 + 2] - dg[j * 3 + 2])); if (e > 0.01) giBad++; }
    total++;
  }
  for (const s of extraNames) { const a = K.extra[s], o = new Float32Array(m * 3); if (a) for (let j = 0; j < m; j++) { o[j * 3] = a[map[j] * 3]; o[j * 3 + 1] = a[map[j] * 3 + 1]; o[j * 3 + 2] = a[map[j] * 3 + 2]; } outArrays[s].push(o); }
}
console.log('matched', total, 'vertices; worst position error', (worstPos * 1000).toFixed(2), 'mm; first-state light off by >0.01:', giBad);

// write one file per extra state
for (const s of extraNames) {
  const st = s.slice(4).toLowerCase();
  let lo = Infinity, hi = -Infinity; for (const a of outArrays[s]) for (const v of a) { if (v < lo) lo = v; if (v > hi) hi = v; }
  if (!(hi > lo)) hi = lo + 1;
  const all = Buffer.alloc(total * 3 * 2); let o = 0;
  // channel-planar per primitive, zigzag deltas, then low bytes / high bytes planes
  const vals = new Uint16Array(total * 3); let w = 0;
  for (const a of outArrays[s]) { const m = a.length / 3; for (let c = 0; c < 3; c++) { let prev = 0; for (let j = 0; j < m; j++) { const q = Math.round((a[j * 3 + c] - lo) / (hi - lo) * QMAX); const d = q - prev; prev = q; vals[w++] = d >= 0 ? d * 2 : -d * 2 - 1; } } }
  for (let i = 0; i < vals.length; i++) all[o++] = vals[i] & 255;
  for (let i = 0; i < vals.length; i++) all[o++] = vals[i] >> 8;
  const h = Buffer.from(JSON.stringify({ bits: BITS, lo, hi, counts: header.counts }));
  const len = Buffer.alloc(4); len.writeUInt32LE(h.length);
  const file = zlib.deflateSync(Buffer.concat([len, h, all]), { level: 9 });
  fs.writeFileSync(path.join(outDir, 'gi_' + st + '.bin'), file);
  console.log('gi_' + st + '.bin', (file.length / 1e6).toFixed(1), 'MB');
}
console.log('done', ((Date.now() - t0) / 1000).toFixed(0), 's');
