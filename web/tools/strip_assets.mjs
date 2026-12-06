// node tools/strip_assets.mjs in.glb out.glb "<material regex>" [gi_in_prefix gi_out_prefix]
// Removes every primitive whose material matches the regex, then drops what nothing uses any more (materials,
// textures, images, accessors, bufferViews) and rebuilds the binary chunk. Draco streams are copied byte for byte, so
// the other primitives decode exactly as before. The matching gi_<state>.bin files (tools/split_states.mjs) lose the
// same primitives' segments, so they keep lining up with the page's primitives.
// Used for the public GitHub copy: the BlenderKit assets (pothos, slippers) may not be redistributed as files.
import fs from 'node:fs'; import zlib from 'node:zlib'; import path from 'node:path';
const [src, dst, reArg, giIn, giOut] = process.argv.slice(2);
const RE = new RegExp(reArg);
const b = fs.readFileSync(src); const jl = b.readUInt32LE(12); const j = JSON.parse(b.subarray(20, 20 + jl).toString());
const bin = b.subarray(20 + jl + 8, 20 + jl + 8 + b.readUInt32LE(20 + jl));
// primitives in the order three.js meets them (scene nodes depth first, then each mesh's primitives)
const order = [];
const walk = (ni) => { const n = j.nodes[ni]; if (n.mesh !== undefined) j.meshes[n.mesh].primitives.forEach((p, k) => order.push([n.mesh, k])); for (const c of n.children || []) walk(c); };
for (const ni of j.scenes[j.scene || 0].nodes) walk(ni);
const drop = new Set(); const dropOrder = [];
order.forEach(([m, k], oi) => { const p = j.meshes[m].primitives[k]; if (p.material !== undefined && RE.test(j.materials[p.material].name)) { drop.add(m + ':' + k); dropOrder.push(oi); } });
console.log('dropping', dropOrder.length, 'of', order.length, 'primitives:', [...new Set(dropOrder.map((oi) => j.materials[j.meshes[order[oi][0]].primitives[order[oi][1]].material].name))].join(', '));
for (const [mi, m] of j.meshes.entries()) m.primitives = m.primitives.filter((_, k) => !drop.has(mi + ':' + k));
for (const n of j.nodes) if (n.mesh !== undefined && !j.meshes[n.mesh].primitives.length) delete n.mesh;
// what is still used
const usedAcc = new Set(), usedMat = new Set(), usedBV = new Set();
for (const m of j.meshes) for (const p of m.primitives) {
  for (const a of Object.values(p.attributes)) usedAcc.add(a); if (p.indices !== undefined) usedAcc.add(p.indices);
  if (p.material !== undefined) usedMat.add(p.material);
  const d = p.extensions?.KHR_draco_mesh_compression; if (d) usedBV.add(d.bufferView);
}
const usedTex = new Set();
const texRefs = (o) => { if (!o || typeof o !== 'object') return; for (const [k, v] of Object.entries(o)) { if (v && typeof v === 'object' && /Texture$/.test(k) && v.index !== undefined) usedTex.add(v.index); else texRefs(v); } };
for (const mi of usedMat) texRefs(j.materials[mi]);
const srcOf = (t) => t.source ?? t.extensions?.EXT_texture_webp?.source ?? t.extensions?.KHR_texture_basisu?.source;
const usedImg = new Set([...usedTex].map((t) => srcOf(j.textures[t])));
for (const ai of usedAcc) if (j.accessors[ai].bufferView !== undefined) usedBV.add(j.accessors[ai].bufferView);
for (const ii of usedImg) usedBV.add(j.images[ii].bufferView);
// remap tables
const remap = (n, used) => { const m = new Map(); let k = 0; for (let i = 0; i < n; i++) if (used.has(i)) m.set(i, k++); return m; };
const rA = remap(j.accessors.length, usedAcc), rM = remap(j.materials.length, usedMat), rT = remap(j.textures.length, usedTex), rI = remap(j.images.length, usedImg), rB = remap(j.bufferViews.length, usedBV);
// new binary: used bufferViews in order, 8-byte aligned
const parts = []; let off = 0; const views = [];
for (let i = 0; i < j.bufferViews.length; i++) if (usedBV.has(i)) {
  const v = j.bufferViews[i], s = v.byteOffset || 0, bytes = bin.subarray(s, s + v.byteLength);
  const pad = (8 - (off % 8)) % 8; if (pad) { parts.push(Buffer.alloc(pad)); off += pad; }
  views.push({ ...v, buffer: 0, byteOffset: off }); parts.push(bytes); off += bytes.length;
}
j.bufferViews = views; j.buffers = [{ byteLength: off }];
j.accessors = j.accessors.filter((_, i) => usedAcc.has(i)).map((a) => (a.bufferView !== undefined ? { ...a, bufferView: rB.get(a.bufferView) } : a));
j.images = j.images.filter((_, i) => usedImg.has(i)).map((im) => ({ ...im, bufferView: rB.get(im.bufferView) }));
j.textures = j.textures.filter((_, i) => usedTex.has(i)).map((t) => { const c = JSON.parse(JSON.stringify(t)); if (c.source !== undefined) c.source = rI.get(c.source); for (const e of ['EXT_texture_webp', 'KHR_texture_basisu']) if (c.extensions?.[e]) c.extensions[e].source = rI.get(c.extensions[e].source); return c; });
const fixTex = (o) => { if (!o || typeof o !== 'object') return; for (const [k, v] of Object.entries(o)) { if (v && typeof v === 'object' && /Texture$/.test(k) && v.index !== undefined) v.index = rT.get(v.index); else fixTex(v); } };
j.materials = j.materials.filter((_, i) => usedMat.has(i)); for (const m of j.materials) fixTex(m);
for (const m of j.meshes) for (const p of m.primitives) {
  for (const k of Object.keys(p.attributes)) p.attributes[k] = rA.get(p.attributes[k]);
  if (p.indices !== undefined) p.indices = rA.get(p.indices);
  if (p.material !== undefined) p.material = rM.get(p.material);
  const d = p.extensions?.KHR_draco_mesh_compression; if (d) d.bufferView = rB.get(d.bufferView);
}
let outBin = Buffer.concat(parts); const bp = (4 - (outBin.length % 4)) % 4; if (bp) outBin = Buffer.concat([outBin, Buffer.alloc(bp)]);
let js = Buffer.from(JSON.stringify(j)); const jp = (4 - (js.length % 4)) % 4; js = Buffer.concat([js, Buffer.alloc(jp, 0x20)]);
const h = Buffer.alloc(12); h.writeUInt32LE(0x46546c67, 0); h.writeUInt32LE(2, 4); h.writeUInt32LE(12 + 8 + js.length + 8 + outBin.length, 8);
const ch = (len, type) => { const c = Buffer.alloc(8); c.writeUInt32LE(len, 0); c.writeUInt32LE(type, 4); return c; };
fs.writeFileSync(dst, Buffer.concat([h, ch(js.length, 0x4e4f534a), js, ch(outBin.length, 0x004e4942), outBin]));
console.log(dst, (fs.statSync(dst).size / 1e6).toFixed(1), 'MB;', j.materials.length, 'materials,', j.images.length, 'images left');
// gi_<state>.bin: drop the same primitives' segments
if (giIn) {
  const dropSet = new Set(dropOrder);
  for (const st of ['morning', 'day', 'evening', 'night']) {
    const f = giIn + 'gi_' + st + '.bin'; if (!fs.existsSync(f)) continue;
    const raw = zlib.inflateSync(fs.readFileSync(f)); const hl = raw.readUInt32LE(0); const hd = JSON.parse(raw.subarray(4, 4 + hl).toString());
    const body = raw.subarray(4 + hl), N = body.length >> 1, lo = body.subarray(0, N), hi = body.subarray(N);
    if (hd.counts.length !== order.length) throw new Error(f + ': ' + hd.counts.length + ' parts, file has ' + order.length);
    const keepLo = [], keepHi = [], counts = []; let w = 0;
    hd.counts.forEach((m, oi) => { const len = m * 3; if (!dropSet.has(oi)) { keepLo.push(lo.subarray(w, w + len)); keepHi.push(hi.subarray(w, w + len)); counts.push(m); } w += len; });
    const nh = Buffer.from(JSON.stringify({ ...hd, counts })); const len = Buffer.alloc(4); len.writeUInt32LE(nh.length);
    const outF = giOut + 'gi_' + st + '.bin'; fs.mkdirSync(path.dirname(outF), { recursive: true });
    fs.writeFileSync(outF, zlib.deflateSync(Buffer.concat([len, nh, ...keepLo, ...keepHi]), { level: 9 }));
    console.log(' ', outF, counts.length, 'parts');
  }
}
