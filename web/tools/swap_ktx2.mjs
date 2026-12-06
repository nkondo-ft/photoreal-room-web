// node tools/swap_ktx2.mjs webp_split.glb ktx2_full.glb out.glb
// KTX2 version of the split file without touching the geometry: the WebP split file's bytes are kept as they are
// (Draco streams, vertex order -> its gi_<state>.bin work unchanged) and only the images are swapped for the KTX2
// file's images (same order, checked by name). Re-encoding a decoded Draco file shifted texture coordinates by part
// of a step and showed at the book spines' edges (2026-11-14), so no gltf-transform round trip here.
import fs from 'node:fs';
const [aF, kF, out] = process.argv.slice(2);
const rd = (f) => { const b = fs.readFileSync(f); const jl = b.readUInt32LE(12); const j = JSON.parse(b.subarray(20, 20 + jl).toString()); const bin = b.subarray(20 + jl + 8, 20 + jl + 8 + b.readUInt32LE(20 + jl)); return { j, bin }; };
const A = rd(aF), K = rd(kF);
if (A.j.images.length !== K.j.images.length || A.j.images.some((im, i) => im.name !== K.j.images[i].name)) throw new Error('images differ');
const imgView = new Map(A.j.images.map((im, i) => [im.bufferView, i]));
// BC7 / ASTC need sizes in multiples of 4: images like 1024x573 were dropped by the GPU and drawn black (the
// buildings behind the window, the photos on the wall; 2026-11-14). Those are re-encoded here from the WebP file's
// image, resized to the nearest multiple of 4 (under 1 % stretch), with the settings of tools/ktx2.mjs
const { encodeToKTX2 } = await import('ktx2-encoder');
const sharp = (await import('sharp')).default;
const slotsOf = new Map();   // image -> set of slot names
const texImg = (ti) => { const t = A.j.textures[ti]; return t.source ?? t.extensions?.EXT_texture_webp?.source ?? t.extensions?.KHR_texture_basisu?.source; };
const walk = (o) => { if (!o || typeof o !== 'object') return; for (const [k, v] of Object.entries(o)) { if (v && typeof v === 'object' && /Texture$/.test(k) && v.index !== undefined) { const im = texImg(v.index); if (!slotsOf.has(im)) slotsOf.set(im, new Set()); slotsOf.get(im).add(k); } else walk(v); } };
for (const m of A.j.materials) walk(m);
const COLOR = /^(baseColorTexture|emissiveTexture)$/;
const isColor = (i) => [...(slotsOf.get(i) || [])].some((k) => COLOR.test(k));
const hasData = (i) => [...(slotsOf.get(i) || [])].some((k) => !COLOR.test(k));
const hasNormal = (i) => (slotsOf.get(i) || new Set()).has('normalTexture');
const imageDecoder = async (buffer) => { const { data, info } = await sharp(Buffer.from(buffer)).ensureAlpha().raw().toBuffer({ resolveWithObject: true }); return { data: new Uint8Array(data), width: info.width, height: info.height }; };
const common = { isUASTC: true, generateMipmap: true, needSupercompression: true, enableRDO: true, rdoQualityLevel: 1.0, uastcLDRQualityLevel: 1, imageDecoder };
// colour: sRGB. Normal maps: basisu's normal preset, LINEAR transfer (the plain path marks the file sRGB and three.js
// then bends the normals: walls too bumpy and dark, 2026-11-14). Other data maps: linear
const OPT = { color: { ...common, isPerceptual: true, isSetKTX2SRGBTransferFunc: true }, normal: { ...common, isPerceptual: false, isNormalMap: true, isSetKTX2SRGBTransferFunc: false }, data: { ...common, isPerceptual: false, isSetKTX2SRGBTransferFunc: false } };
const srcOf = (i) => { const av = A.j.bufferViews[A.j.images[i].bufferView]; return A.bin.subarray(av.byteOffset || 0, (av.byteOffset || 0) + av.byteLength); };
const ktxOf = (i) => { const kv = K.j.bufferViews[K.j.images[i].bufferView]; return K.bin.subarray(kv.byteOffset || 0, (kv.byteOffset || 0) + kv.byteLength); };
async function encode(i, kind) {
  const kb = ktxOf(i), w = kb.readUInt32LE(20), h = kb.readUInt32LE(24);
  const W = Math.max(4, Math.round(w / 4) * 4), H = Math.max(4, Math.round(h / 4) * 4);
  // opaque materials: drop alpha BEFORE resizing, in its own sharp run (inside one pipeline sharp resizes first, and
  // premultiplied: fully transparent texels came out black, the slippers' white cloth)
  const texIds = A.j.textures.map((t, ti) => [ti, texImg(ti)]).filter(([, s]) => s === i).map(([ti]) => ti);
  const opaque = !A.j.materials.some((m) => (m.alphaMode === 'BLEND' || m.alphaMode === 'MASK') && texIds.some((ti) => new RegExp('"index":' + ti + '[,}]').test(JSON.stringify(m))));
  const base = opaque ? await sharp(Buffer.from(srcOf(i))).removeAlpha().png().toBuffer() : Buffer.from(srcOf(i));
  const png = await sharp(base).resize(W, H, { fit: 'fill', kernel: 'lanczos3' }).png().toBuffer();
  console.log('  encoded', A.j.images[i].name, `${w}x${h} -> ${W}x${H}`, kind, opaque ? '' : '(keeps alpha)');
  return Buffer.from(await encodeToKTX2(new Uint8Array(png), OPT[kind]));
}
const kindOf = (i) => isColor(i) ? 'color' : hasNormal(i) ? 'normal' : 'data';
// 1. sizes not in multiples of 4 (BC7 / ASTC): re-encoded at the nearest multiple of 4 (under 1 % stretch)
const fixed = new Map();
for (let i = 0; i < K.j.images.length; i++) { const kb = ktxOf(i); if (kb.readUInt32LE(20) % 4 || kb.readUInt32LE(24) % 4) fixed.set(i, await encode(i, kindOf(i))); }
// 2. one image used both as colour and as data (the terracotta pot: its colour photo is also its normal map, from the
// Blender export). A KTX2 texture is either sRGB or linear on the GPU, so the data use gets its own linear copy
const extra = [];   // [image index, bytes]
for (let i = 0; i < K.j.images.length; i++) if (isColor(i) && hasData(i)) extra.push([i, await encode(i, hasNormal(i) ? 'normal' : 'data')]);
const parts = []; let off = 0;
const views = A.j.bufferViews.map((v, vi) => {
  let bytes;
  if (imgView.has(vi) && fixed.has(imgView.get(vi))) bytes = fixed.get(imgView.get(vi));
  else if (imgView.has(vi)) { const kv = K.j.bufferViews[K.j.images[imgView.get(vi)].bufferView]; bytes = K.bin.subarray(kv.byteOffset || 0, (kv.byteOffset || 0) + kv.byteLength); }
  else bytes = A.bin.subarray(v.byteOffset || 0, (v.byteOffset || 0) + v.byteLength);
  const pad = (4 - (off % 4)) % 4; if (pad) { parts.push(Buffer.alloc(pad)); off += pad; }
  const nv = { ...v, byteOffset: off, byteLength: bytes.length }; parts.push(bytes); off += bytes.length; return nv;
});
const j = A.j; j.bufferViews = views; j.buffers = [{ byteLength: off }];
j.images = A.j.images.map((im, i) => ({ ...im, mimeType: K.j.images[i].mimeType }));
j.textures = K.j.textures;
// the linear copies: new bufferView + image + texture, and the data slots (normal / roughness / occlusion) point there
for (const [i, bytes] of extra) {
  const pad = (4 - (off % 4)) % 4; if (pad) { parts.push(Buffer.alloc(pad)); off += pad; }
  j.bufferViews.push({ buffer: 0, byteOffset: off, byteLength: bytes.length }); parts.push(bytes); off += bytes.length;
  j.images.push({ name: A.j.images[i].name + '_linear', mimeType: 'image/ktx2', bufferView: j.bufferViews.length - 1 });
  const oldTex = j.textures.findIndex((t) => (t.source ?? t.extensions?.KHR_texture_basisu?.source) === i);
  j.textures.push({ sampler: j.textures[oldTex].sampler, extensions: { KHR_texture_basisu: { source: j.images.length - 1 } } });
  const newTex = j.textures.length - 1; let n = 0;
  const fix = (o) => { if (!o || typeof o !== 'object') return; for (const [k, v] of Object.entries(o)) { if (v && typeof v === 'object' && /Texture$/.test(k) && !COLOR.test(k) && v.index !== undefined && texImg(v.index) === i) { v.index = newTex; n++; } else fix(v); } };
  for (const m of j.materials) fix(m);
  console.log('  linear copy for', A.j.images[i].name, n, 'slot(s)');
}
j.buffers = [{ byteLength: off }];
j.extensionsUsed = [...new Set([...(j.extensionsUsed || []), ...(K.j.extensionsUsed || [])])];
j.extensionsRequired = [...new Set([...(j.extensionsRequired || []), ...(K.j.extensionsRequired || [])])];
let bin = Buffer.concat(parts); const bp = (4 - (bin.length % 4)) % 4; if (bp) bin = Buffer.concat([bin, Buffer.alloc(bp)]);
let js = Buffer.from(JSON.stringify(j)); const jp = (4 - (js.length % 4)) % 4; js = Buffer.concat([js, Buffer.alloc(jp, 0x20)]);
const h = Buffer.alloc(12); h.writeUInt32LE(0x46546c67, 0); h.writeUInt32LE(2, 4); h.writeUInt32LE(12 + 8 + js.length + 8 + bin.length, 8);
const ch = (len, type) => { const c = Buffer.alloc(8); c.writeUInt32LE(len, 0); c.writeUInt32LE(type, 4); return c; };
fs.writeFileSync(out, Buffer.concat([h, ch(js.length, 0x4e4f534a), js, ch(bin.length, 0x004e4942), bin]));
console.log(out, (fs.statSync(out).size / 1e6).toFixed(1), 'MB');
