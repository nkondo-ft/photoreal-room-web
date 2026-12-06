// node tools/mobile.mjs in_fixed.glb out.glb [ratio=0.25] [maxTex=1024]
// Phone data (same link as the PC: the page picks the file):
//  - fewer vertices: weld + meshoptimizer simplify (the baked light is per vertex and is kept on the kept vertices)
//  - textures at most maxTex px, sides in multiples of 4 (BC7 / ASTC), then KTX2 UASTC so the phone's GPU keeps them
//    compressed. Lessons from the PC KTX2 file (2026-11-14): alpha dropped in its own sharp run for opaque materials
//    (else transparent texels turn black), one image used both as colour and as data gets a linear copy, data maps
//    linear transfer, normal maps with basisu's normal preset.
// Output geometry is uncompressed; run tools/split_states.mjs on it afterwards (Draco + first state only + gi_*.bin).
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import draco3d from 'draco3dgltf';
import fs from 'node:fs';
// STAGE=tex | simp | ktx, run one after another (three processes): @gltf-transform/functions pulls in a second copy of
// sharp (through ndarray-pixels) and the two native libraries break each other in one process ("colourspace:
// parameter space not set"), so sharp and functions are never loaded together
const STAGE = process.env.STAGE;
const sharp = STAGE === 'tex' || STAGE === 'ktx' ? (await import('sharp')).default : null;
const [src, dst, ratioArg, texArg, errArg] = process.argv.slice(2);
const RATIO = +(ratioArg || 0.25), MAXT = +(texArg || 1024), ERR = +(errArg || 0.002);
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'draco3d.encoder': await draco3d.createEncoderModule(), 'draco3d.decoder': await draco3d.createDecoderModule() });
const t0 = Date.now();
const doc = await io.read(src);
const root = doc.getRoot();
const COLOR = new Set(['baseColorTexture', 'emissiveTexture']);
if (STAGE === 'tex') {
// 1. a texture used as colour AND as data (the terracotta pot, the soil): the data slots get their own copy
for (const tex of root.listTextures()) {
  const uses = doc.getGraph().listParentEdges(tex).filter((e) => e.getParent().propertyType === 'Material').map((e) => [e.getParent(), e.getName()]);
  const color = uses.some(([, n]) => COLOR.has(n)), data = uses.filter(([, n]) => !COLOR.has(n));
  if (!color || !data.length) continue;
  const copy = doc.createTexture(tex.getName() + '_linear').setImage(tex.getImage().slice()).setMimeType(tex.getMimeType()).setURI('');
  for (const [mat, slot] of data) {
    if (slot === 'normalTexture') mat.setNormalTexture(copy);
    else if (slot === 'metallicRoughnessTexture') mat.setMetallicRoughnessTexture(copy);
    else if (slot === 'occlusionTexture') mat.setOcclusionTexture(copy);
  }
  console.log('linear copy', tex.getName(), data.map(([, n]) => n).join(','));
}
// 2. smaller textures, sides multiple of 4, PNG (alpha kept only where a material blends / masks with it)
let nTex = 0, before = 0, after = 0;
for (const tex of root.listTextures()) {
  const img = tex.getImage(); if (!img || !img.length) continue;
  let meta; try { meta = await sharp(Buffer.from(img)).metadata(); await sharp(Buffer.from(img)).raw().toBuffer(); } catch (e) { console.log('  sharp cannot read', tex.getName(), tex.getMimeType(), img.length, e.message); continue; }
  const usesAlpha = doc.getGraph().listParentEdges(tex).some((e) => e.getParent().propertyType === 'Material' && e.getParent().getAlphaMode() !== 'OPAQUE');
  const k = Math.min(1, MAXT / Math.max(meta.width, meta.height));
  const W = Math.max(4, Math.round(meta.width * k / 4) * 4), H = Math.max(4, Math.round(meta.height * k / 4) * 4);
  const base = meta.hasAlpha && !usesAlpha ? await sharp(Buffer.from(img)).removeAlpha().png().toBuffer() : Buffer.from(img);
  let png; try { png = await sharp(base).resize(W, H, { fit: 'fill', kernel: 'lanczos3' }).png().toBuffer(); } catch (e) { console.log('  resize failed', tex.getName(), meta.space, meta.channels, meta.depth, e.message); continue; }
  tex.setImage(new Uint8Array(png)).setMimeType('image/png'); if (tex.getURI()) tex.setURI(tex.getURI().replace(/\.\w+$/, '.png'));
  before += meta.width * meta.height; after += W * H; nTex++;
}
console.log('textures', nTex, 'pixels', (before / 1e6).toFixed(1), '->', (after / 1e6).toFixed(1), 'M');
}
if (STAGE === 'simp') {
const { weld, simplify, prune } = await import('@gltf-transform/functions'); const { MeshoptSimplifier } = await import('meshoptimizer');
// 3. fewer vertices
let v0 = 0; for (const m of root.listMeshes()) for (const p of m.listPrimitives()) v0 += p.getAttribute('POSITION').getCount();
await MeshoptSimplifier.ready;
await doc.transform(weld(), simplify({ simplifier: MeshoptSimplifier, ratio: RATIO, error: ERR, lockBorder: process.env.LOCK !== "0" }), prune({ propertyTypes: ['Accessor'] }));
let v1 = 0; for (const m of root.listMeshes()) for (const p of m.listPrimitives()) v1 += p.getAttribute('POSITION').getCount();
console.log('vertices', v0, '->', v1, ((Date.now() - t0) / 1000).toFixed(0) + 's');
}
if (STAGE === 'simp2') {
// fewer vertices WITHOUT smearing the light: meshoptimizer weighs the baked light of all five states (and the normal)
// with the shape, so vertices go where the light is even and stay along shadow edges. Plain simplify left dark streaks
// across the walls (2026-11-14). Error in metres (ErrorAbsolute), each primitive on its own, then unused vertices dropped
const { weld, prune } = await import('@gltf-transform/functions'); const { MeshoptSimplifier: S } = await import('meshoptimizer');
await S.ready;
await doc.transform(weld());
const GIS = ['_GI', '_GI_MORNING', '_GI_DAY', '_GI_EVENING', '_GI_NIGHT'];
const WGI = +(process.env.WGI || 0.08), WN = +(process.env.WN || 0.01);
let v0 = 0, v1 = 0;
for (const mesh of root.listMeshes()) for (const p of mesh.listPrimitives()) {
  const pos = p.getAttribute('POSITION'), idxA = p.getIndices(); if (!idxA) continue;
  const n = pos.getCount(); v0 += n;
  // only clean surfaces (walls, ceiling, the ground and buildings outside): meshes made of many separate pieces / UV islands
  // (books, keyboard, scanned models) cracked at their seams when simplified, and locking the seams left them as they were
  { const I0 = idxA.getArray(), E = new Map(); for (let i = 0; i < I0.length; i += 3) for (const [a, b] of [[I0[i], I0[i + 1]], [I0[i + 1], I0[i + 2]], [I0[i + 2], I0[i]]]) { const k = a < b ? a * 4294967296 + b : b * 4294967296 + a; E.set(k, (E.get(k) || 0) + 1); }
    let bd = 0; for (const c of E.values()) if (c === 1) bd++; if (bd / E.size > +(process.env.BORDERMAX || 0.06)) { v1 += n; continue; } }
  const P = new Float32Array(pos.getArray());
  const gis = GIS.map((s) => p.getAttribute(s)).filter(Boolean), nrm = p.getAttribute('NORMAL');
  const stride = gis.length * 3 + (nrm ? 3 : 0);
  const A = new Float32Array(n * stride), W = [];
  gis.forEach((a, k) => { const arr = a.getArray(); for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) A[i * stride + k * 3 + c] = arr[i * 3 + c]; W.push(WGI, WGI, WGI); });
  if (nrm) { const arr = nrm.getArray(), o = gis.length * 3; for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) A[i * stride + o + c] = arr[i * 3 + c]; W.push(WN, WN, WN); }
  const I = new Uint32Array(idxA.getArray());
  const [out] = S.simplifyWithAttributes(I, P, 3, A, stride, W, null, Math.floor(I.length * RATIO / 3) * 3, ERR, process.env.LOCKB === '0' ? ['ErrorAbsolute'] : ['ErrorAbsolute', 'LockBorder']);
  // compact: keep only the vertices still used, in first-use order
  const remap = new Int32Array(n).fill(-1); let m = 0; const newI = new Uint32Array(out.length);
  for (let i = 0; i < out.length; i++) { const v = out[i]; if (remap[v] < 0) remap[v] = m++; newI[i] = remap[v]; }
  for (const sem of p.listSemantics()) {
    const acc = p.getAttribute(sem), arr = acc.getArray(), es = acc.getElementSize(), na = new arr.constructor(m * es);
    for (let v = 0; v < n; v++) if (remap[v] >= 0) for (let c = 0; c < es; c++) na[remap[v] * es + c] = arr[v * es + c];
    p.setAttribute(sem, doc.createAccessor().setType(acc.getType()).setArray(na).setNormalized(acc.getNormalized()).setBuffer(acc.getBuffer()));
  }
  p.setIndices(doc.createAccessor().setType('SCALAR').setArray(m > 65535 ? newI : new Uint16Array(newI)).setBuffer(idxA.getBuffer()));
  v1 += m;
}
await doc.transform(prune({ propertyTypes: ['Accessor'] }));
console.log('vertices', v0, '->', v1, 'weights gi', WGI, 'normal', WN, 'error', ERR, 'm');
}
if (STAGE === 'ktx') {
const { ktx2 } = await import('ktx2-encoder/gltf-transform');
// 4. KTX2
const imageDecoder = async (buffer) => { const { data, info } = await sharp(Buffer.from(buffer)).ensureAlpha().raw().toBuffer({ resolveWithObject: true }); return { data: new Uint8Array(data), width: info.width, height: info.height }; };
const common = { isUASTC: true, generateMipmap: true, needSupercompression: true, enableRDO: true, rdoQualityLevel: +(process.env.RDO || 1.0), uastcLDRQualityLevel: 1, imageDecoder };
await doc.transform(
  // ETC1S=1: colour maps in Basis ETC1S, about a quarter of UASTC's size (phone download), a little blockier up close
  process.env.ETC1S ? ktx2({ isUASTC: false, qualityLevel: +(process.env.ETC1S_Q || 220), compressionLevel: 2, generateMipmap: true, imageDecoder, slots: /^(baseColorTexture|emissiveTexture)$/, isPerceptual: true, isSetKTX2SRGBTransferFunc: true })
    : ktx2({ ...common, slots: /^(baseColorTexture|emissiveTexture)$/, isPerceptual: true, isSetKTX2SRGBTransferFunc: true }),
  ktx2({ ...common, slots: /^normalTexture$/, isPerceptual: false, isNormalMap: true, isSetKTX2SRGBTransferFunc: false }),
  ktx2({ ...common, slots: /^(metallicRoughnessTexture|occlusionTexture)$/, isPerceptual: false, isSetKTX2SRGBTransferFunc: false }),
);
}
await io.write(dst, doc);
console.log(dst, (fs.statSync(dst).size / 1e6).toFixed(1), 'MB', ((Date.now() - t0) / 1000).toFixed(0) + 's');
