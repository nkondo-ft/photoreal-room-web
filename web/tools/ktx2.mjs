// node tools/ktx2.mjs in.glb out.glb
// Textures -> KTX2 (Basis UASTC + RDO + Zstandard), so the GPU keeps them compressed (BC7 / ASTC / ETC2):
// about a quarter of the memory of plain RGBA. Colour maps are perceptual (sRGB), normal maps use the normal preset.
// Geometry stays Draco. Encoder: ktx2-encoder (Basis Universal in WebAssembly) with sharp decoding the images.
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { ktx2 } from 'ktx2-encoder/gltf-transform';
import draco3d from 'draco3dgltf';
import sharp from 'sharp';
import fs from 'node:fs';

const [src, dst] = process.argv.slice(2);
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'draco3d.encoder': await draco3d.createEncoderModule(), 'draco3d.decoder': await draco3d.createDecoderModule() });
const doc = await io.read(src);
const imageDecoder = async (buffer) => {
  const { data, info } = await sharp(Buffer.from(buffer)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data: new Uint8Array(data), width: info.width, height: info.height };
};
const common = { isUASTC: true, generateMipmap: true, needSupercompression: true, enableRDO: true, rdoQualityLevel: +(process.env.RDO || 1.0), uastcLDRQualityLevel: 1, imageDecoder };
const t0 = Date.now();
await doc.transform(
  ktx2({ ...common, slots: /^(baseColorTexture|emissiveTexture)$/, isPerceptual: true, isSetKTX2SRGBTransferFunc: true }),
  ktx2({ ...common, slots: /^normalTexture$/, isPerceptual: false, isNormalMap: true }),
  ktx2({ ...common, slots: /^(metallicRoughnessTexture|occlusionTexture)$/, isPerceptual: false }),
);
await io.write(dst, doc);
let gpu = 0, n = 0;
for (const t of doc.getRoot().listTextures()) { const s = t.getSize(); if (s) { gpu += s[0] * s[1] * (t.getMimeType() === 'image/ktx2' ? 1 : 4) * 1.333; n++; } }
console.log(`${src} ${(fs.statSync(src).size / 1e6).toFixed(1)} MB -> ${dst} ${(fs.statSync(dst).size / 1e6).toFixed(1)} MB in ${((Date.now() - t0) / 1000).toFixed(0)} s; ${n} textures, ~${(gpu / 1e6).toFixed(0)} MB GPU memory (KTX2 = 1 byte per texel as BC7/ASTC)`);
