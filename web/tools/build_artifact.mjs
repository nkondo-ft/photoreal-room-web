// Build for Artifact hosting (PNG wrapper idea from an earlier project):
// vite build -> dist/, then every .glb / .hdr in dist/data is wrapped into grey 8-bit PNGs (the host serves only
// standard web media), split into parts under 14 MB (per-file limit). The viewer unwraps them (src/main.js urlFor).
import { execSync } from 'node:child_process';
import fs from 'node:fs'; import path from 'node:path'; import zlib from 'node:zlib';
// OUT=dist_ktx2 GLB=../tmp/desk_ktx2.glb node tools/build_artifact.mjs  -> the same page with another desk.glb
const OUTDIR = process.env.OUT || 'dist';
execSync('npx vite build --base=./ --outDir ' + OUTDIR + ' --emptyOutDir', { stdio: 'inherit' });
const D = path.resolve(OUTDIR + '/data'), ROW = 4096, PART = 14e6;
if (process.env.GLB) fs.copyFileSync(process.env.GLB, path.join(D, 'desk.glb'));
for (const f of fs.readdirSync(D)) if (/^desk_.+\.(glb|bin)$/.test(f)) fs.rmSync(path.join(D, f));   // desk_raw and test leftovers
// NOMOBILE=1 : leave the phone data out (the KTX2 link would pass the 256 MB limit; its page sends phones elsewhere)
if (process.env.NOMOBILE) for (const f of fs.readdirSync(D)) if (/^mobile/.test(f)) fs.rmSync(path.join(D, f));
// GIDIR=../tmp/split_ktx2 : that file's own gi_<state>.bin (the vertex order belongs to its desk.glb)
if (process.env.GIDIR) for (const f of fs.readdirSync(process.env.GIDIR)) if (/^gi_.+\.bin$/.test(f)) fs.copyFileSync(path.join(process.env.GIDIR, f), path.join(D, f));
const CRC = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
const crc32 = (b) => { let c = -1; for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td)); return Buffer.concat([len, td, crc]); };
function toPNG(bytes) {
  const h = Math.ceil(bytes.length / ROW), raw = Buffer.alloc(h * (ROW + 1));
  for (let y = 0; y < h; y++) bytes.copy(raw, y * (ROW + 1) + 1, y * ROW, Math.min(bytes.length, (y + 1) * ROW));
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(ROW, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}
const packed = {};
for (const f of fs.readdirSync(D)) {
  if (!/\.(glb|hdr|bin)$/.test(f)) continue;
  const b = fs.readFileSync(path.join(D, f)); const parts = Math.ceil(b.length / PART);
  for (let i = 0; i < parts; i++) fs.writeFileSync(path.join(D, `${f}.${i}.png`), toPNG(b.subarray(i * PART, Math.min(b.length, (i + 1) * PART))));
  fs.rmSync(path.join(D, f)); packed[f] = { size: b.length, parts, part: PART };
}
fs.writeFileSync(path.join(D, 'packed.json'), JSON.stringify(packed));
let total = 0, n = 0;
for (const f of fs.readdirSync(D)) { const s = fs.statSync(path.join(D, f)).size; total += s; n++; if (s > 15.5e6) console.warn('TOO BIG', f, s); }
console.log('packed', JSON.stringify(packed), 'data total', (total / 1e6).toFixed(1), 'MB in', n, 'files');
