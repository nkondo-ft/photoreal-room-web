// node tools/compress.mjs in.glb out.glb   (run tools/fixglb.mjs first if Blender left a texture without an image)
// Geometry packed with Draco (quantized but precise enough: same picture as the raw file, 0.2 % of pixels differ at edges).
// meshopt was tried first and scrambled the tiled textures (even level 'low'): don't use it for this file.
// Data-only dedup: materials are never merged (glass, outside and sheen materials are found by name).
// Texture sizes are decided in Blender (export_bake.py sized()).
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, prune, draco } from '@gltf-transform/functions';
import draco3d from 'draco3dgltf';
import fs from 'node:fs';
const [src, dst] = process.argv.slice(2);
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'draco3d.encoder': await draco3d.createEncoderModule(), 'draco3d.decoder': await draco3d.createDecoderModule() });
const doc = await io.read(src);
await doc.transform(dedup({ propertyTypes: ['Accessor', 'Mesh', 'Texture'] }), prune(),
  draco({ method: 'edgebreaker', quantizePosition: 16, quantizeNormal: 12, quantizeTexcoord: 18, quantizeColor: 10, quantizeGeneric: 16 }));
await io.write(dst, doc);
let gpu = 0, n = 0;
for (const t of doc.getRoot().listTextures()) { const s = t.getSize(); if (s) { gpu += s[0] * s[1] * 4 * 1.333; n++; } }
console.log(`${src} ${(fs.statSync(src).size / 1e6).toFixed(1)} MB -> ${dst} ${(fs.statSync(dst).size / 1e6).toFixed(1)} MB; ${n} textures, ~${(gpu / 1e6).toFixed(0)} MB GPU memory for textures (RGBA + mips)`);
