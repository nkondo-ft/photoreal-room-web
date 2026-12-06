// node tools/fixglb.mjs in.glb out.glb : drop texture references whose image did not export (Blender left a texture
// with no source when an image file was missing: the facade's night-window emission). gltf-transform refuses such files.
import fs from 'node:fs';
const [src, dst] = process.argv.slice(2);
const b = fs.readFileSync(src); const jl = b.readUInt32LE(12); const j = JSON.parse(b.subarray(20, 20 + jl).toString());
const srcOf = (t) => t.source !== undefined ? t.source : t.extensions?.EXT_texture_webp?.source;
const bad = new Set(j.textures.map((t, i) => [i, srcOf(t)]).filter(([, s]) => s === undefined || s >= j.images.length).map(([i]) => i));
let dropped = 0;
const walk = (o) => { if (!o || typeof o !== 'object') return; for (const k of Object.keys(o)) { const v = o[k]; if (v && typeof v === 'object' && /Texture$/.test(k) && bad.has(v.index)) { delete o[k]; dropped++; } else walk(v); } };
for (const m of j.materials) walk(m);
for (const i of bad) j.textures[i] = { source: 0, sampler: j.textures[i].sampler };   // unused now; keeps indices valid
let js = Buffer.from(JSON.stringify(j)); const pad = (4 - (js.length % 4)) % 4; js = Buffer.concat([js, Buffer.alloc(pad, 0x20)]);
const rest = b.subarray(20 + jl);
const head = Buffer.alloc(20); head.writeUInt32LE(0x46546c67, 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(20 + js.length + rest.length, 8); head.writeUInt32LE(js.length, 12); head.writeUInt32LE(0x4e4f534a, 16);
fs.writeFileSync(dst, Buffer.concat([head, js, rest]));
console.log('bad textures', [...bad], 'references dropped', dropped);
