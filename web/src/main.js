// Desk-area test viewer (2026-11-14).
// Colour = each object's OWN textures (tiling photo materials, model textures), exactly as glTF brings them.
// Diffuse light = baked per vertex (_GI irradiance/pi + _GD dominant direction, so normal maps shade under it)
//               + the sun's direct light drawn live with a shadow map (blind stripes stay sharp up close).
// Reflections = room panorama, box projected, dimmed where the baked light is dark.
// Finish = half-res bloom + Blender-like vignette + Blender's own AgX as a 3D LUT (same as the walking web version).
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';

const params = new URLSearchParams(location.search);
const CAPTURE = params.has('capture');
if (CAPTURE) document.body.classList.add('capture');
const DATA = './data/';
// phones and tablets get the light data (tools/mobile.mjs) on the same link: a touch screen without a mouse,
// short side under 1100 px. ?mobile / ?pc force one or the other
const MOBILE = params.has('mobile') || (!params.has('pc') && matchMedia('(pointer: coarse)').matches && !matchMedia('(any-pointer: fine)').matches && Math.min(screen.width, screen.height) < 1100);
const GLB = params.get('glb') || (MOBILE ? 'mobile.glb' : 'desk.glb');

// Artifact hosting cannot serve .glb / .hdr: there they come as grey PNGs in parts (tools/build_artifact.mjs);
// IDAT -> inflate -> drop each row's filter byte -> join the parts -> blob URL for the normal loaders
let PACKED = null;
const T_START = performance.now();
const NET = { got: 0, want: 0, last: 0, tick() {
  const now = performance.now(); if (now - this.last < 200) return; this.last = now;
  const el = document.getElementById('load'); if (!el || this.stop) return;
  el.textContent = '読み込み中… ' + (this.want ? Math.min(99, Math.round(this.got / this.want * 100)) + '%  ' : '') + ((now - T_START) / 1000).toFixed(0) + '秒';
} };
setInterval(() => NET.tick(), 500);
async function unpng(url) {
  // read as a stream to show progress on the loading screen (NET.got bytes so far)
  const res = await fetch(url); const reader = res.body.getReader(); const chunks = []; let size = 0;
  for (;;) { const { done, value } = await reader.read(); if (done) break; chunks.push(value); size += value.length; NET.got += value.length; NET.tick(); }
  const png = new Uint8Array(size); { let q = 0; for (const c of chunks) { png.set(c, q); q += c.length; } }
  const idat = []; let p = 8, rowLen = 0, rows = 0;
  while (p < png.length) {
    const len = (png[p] << 24 | png[p + 1] << 16 | png[p + 2] << 8 | png[p + 3]) >>> 0, type = String.fromCharCode(png[p + 4], png[p + 5], png[p + 6], png[p + 7]);
    if (type === 'IHDR') { rowLen = (png[p + 8] << 24 | png[p + 9] << 16 | png[p + 10] << 8 | png[p + 11]) >>> 0; rows = (png[p + 12] << 24 | png[p + 13] << 16 | png[p + 14] << 8 | png[p + 15]) >>> 0; }
    if (type === 'IDAT') idat.push(png.subarray(p + 8, p + 8 + len));
    p += 12 + len;
  }
  const raw = new Uint8Array(await new Response(new Blob(idat).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer());
  const out = new Uint8Array(rows * rowLen);
  for (let y = 0; y < rows; y++) out.set(raw.subarray(y * (rowLen + 1) + 1, (y + 1) * (rowLen + 1)), y * rowLen);
  return out;
}
async function urlFor(name) {
  if (PACKED === null) { try { const r = await fetch(DATA + 'packed.json'); PACKED = r.ok ? await r.json() : {}; } catch { PACKED = {}; } }
  const k = PACKED[name]; if (!k) return DATA + name;
  const parts = await Promise.all(Array.from({ length: k.parts }, (_, i) => unpng(DATA + name + '.' + i + '.png')));
  const out = new Uint8Array(k.size); let o = 0;
  for (const p of parts) { const n = Math.min(p.length, k.size - o, k.part); out.set(p.subarray(0, n), o); o += n; }
  return URL.createObjectURL(new Blob([out]));
}

// fabrics with sheen in Blender (the chair's back, from the walking version's list)
const SHEEN = { 'tripo_material_8773a1d9-8b92-45dd-95df-ca0fec4f6269.001': 0.8 };
// paper lying on / stuck to something: lifted along the normal (same plane as the desk mat / wall)
const DECAL = /^(office_notepads|M_life2_note|M_life2_contact|M_life2_storyboard|M_paper_white|postcard_set|M_sd_label)/;
const decalOffset = (n) => n === 'office_notepads.002' ? -0.0006 : (DECAL.test(n) ? 0.0006 : 0);

// the room's inside in three.js coordinates (x = Blender x, y = Blender z, z = -Blender y) and the panorama's point
const ROOM_MIN = '0.0, 0.0, -3.10', ROOM_MAX = '2.30, 2.40, 0.0', PROBE = '1.12, 1.35, -1.55';

const canvas = document.getElementById('c');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, preserveDrawingBuffer: CAPTURE, powerPreference: 'high-performance', logarithmicDepthBuffer: params.has('logdepth') });
renderer.setPixelRatio(1);
renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
renderer.toneMapping = THREE.NoToneMapping;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
// nothing in the room moves and the sun only moves when the time of day changes: draw the shadow map only then
// (redrawing it every frame was a whole second pass over 7 M triangles: 8.6 -> 12.5 fps on an Intel UHD 770)
renderer.shadowMap.autoUpdate = false;
renderer.info.autoReset = false;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(55, 16 / 9, 0.02, 250)   // far 250 m: the buildings behind the window reach 78 m (60 m cut them off);

const U = {
  lo: { value: params.has('lo') ? 1 : 0 },   // 1 = colours replaced by light grey (light only)
  giK: { value: 1.6 },                         // how strongly the light direction shades normal maps
  sunOn: { value: 1 },
  giMix: { value: 0 },                         // 0 = light of state A (gi), 1 = state B (gi2)
  enc3: { value: 0 },
  uTaps: { value: +(params.get('taps') || (MOBILE ? 12 : 40)) },                          // 1 = the light is stored as cube roots
  // soft sun: the shadow's blur grows with the distance back to the blinds (sun disc 0.6 deg). PCF radius in shadow-map texels per metre
  uPen: { value: 0 }, uSunTz: { value: 0.53 }, uWinZ: { value: -3.155 }, uDepthTexel: { value: 0 },
};

// three's PCF (5 taps, one radius) replaced for the sun: 16 taps, radius from the distance to the blinds
const SUN_CALL = 'getShadow( directionalShadowMap[ i ], directionalLightShadow.shadowMapSize, directionalLightShadow.shadowIntensity, directionalLightShadow.shadowBias, directionalLightShadow.shadowRadius, vDirectionalShadowCoord[ i ] )';
const SOFT_FN = `
#define SUN_TAPS_MAX 40
uniform int uTaps;   // 40 on a fast GPU; the frame-time watcher lowers it to 24 / 12 on slow ones
#if defined( USE_SHADOWMAP ) && defined( SHADOWMAP_TYPE_PCF ) && NUM_DIR_LIGHT_SHADOWS > 0
float softSun( sampler2DShadow sm, vec2 size, float bias, vec4 sc, float nl ) {
  sc.xyz /= sc.w; sc.z += bias;
  if ( sc.x < 0.0 || sc.x > 1.0 || sc.y < 0.0 || sc.y > 1.0 || sc.z > 1.0 ) return 1.0;
  // metres back along the sun ray to the window, capped: far from the window the nearest blocker is a wall or the
  // door frame, not the blinds (uncapped, the blur and its bias let light leak along the door edges and the floor)
  float back = min( 2.2, max( 0.0, ( vRoomW.z - uWinZ ) / max( uSunTz, 0.05 ) ) );
  float rt = max( 1.0, back * uPen );
  vec2 r = vec2( rt ) / size;
  // the wider the blur, the farther the taps land on the surface itself: push the test back by the slope x blur
  // (without this, curved sunlit things such as keycaps shadowed themselves in a fine grain)
  float tanT = clamp( sqrt( max( 0.0, 1.0 - nl * nl ) ) / max( nl, 0.05 ), 0.0, 2.5 );
  sc.z -= uDepthTexel * min( rt, 8.0 ) * ( 0.5 + tanT );   // capped: a huge push let light leak along the door edges
  float phi = interleavedGradientNoise( gl_FragCoord.xy ) * PI2, s = 0.0;
  for ( int k = 0; k < SUN_TAPS_MAX; k ++ ) {
    if ( k >= uTaps ) break;
    s += texture( sm, vec3( sc.xy + vogelDiskSample( k, uTaps, phi ) * r, sc.z ) );
  }
  return s / float( uTaps );
}
#endif
`;
const SOFT_SUN = THREE.ShaderChunk.lights_fragment_begin.replace(SUN_CALL, 'softSun( directionalShadowMap[ i ], directionalLightShadow.shadowMapSize, directionalLightShadow.shadowBias, vDirectionalShadowCoord[ i ], dot( geometryNormal, directLight.direction ) )');
if (!THREE.ShaderChunk.lights_fragment_begin.includes(SUN_CALL)) console.warn('soft sun: shadow call not found (three.js changed)');

function patch(m, decal, noSun) {
  const name = m.name;
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uGiMix = U.giMix; sh.uniforms.uEnc3 = U.enc3; sh.uniforms.uTaps = U.uTaps;
    sh.uniforms.uLO = U.lo; sh.uniforms.giK = U.giK; sh.uniforms.uPen = U.uPen; sh.uniforms.uSunTz = U.uSunTz; sh.uniforms.uWinZ = U.uWinZ; sh.uniforms.uDepthTexel = U.uDepthTexel;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>
attribute vec3 gi; attribute vec3 gi2; attribute vec3 gd; uniform float uGiMix; uniform float uEnc3;
varying vec3 vGi; varying vec3 vGd; varying vec3 vRoomW;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
  ${decal ? `transformed += normalize(objectNormal) * ${decal.toFixed(4)};` : ''}`)
      .replace('#include <project_vertex>', `#include <project_vertex>
  // light stored as cube roots (darks keep their steps through Draco), cross-faded between two states
  vec3 g1 = mix(gi, gi * gi * gi, uEnc3), g2 = mix(gi2, gi2 * gi2 * gi2, uEnc3);
  vGi = mix(g1, g2, uGiMix); vGd = (viewMatrix * vec4(gd, 0.0)).xyz;   // gd is already world space (the packed file adds a node scale for quantization)
  vRoomW = (modelMatrix * vec4(transformed, 1.0)).xyz;`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
uniform float uLO; uniform float giK; uniform float uPen; uniform float uSunTz; uniform float uWinZ; uniform float uDepthTexel;
varying vec3 vGi; varying vec3 vGd; varying vec3 vRoomW;`)
      .replace('#include <shadowmap_pars_fragment>', '#include <shadowmap_pars_fragment>\n' + SOFT_FN)   // functions must sit outside main()
      .replace('#include <lights_fragment_begin>', SOFT_SUN)
      .replace('#include <map_fragment>', `#include <map_fragment>
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.55), uLO);`)
      .replace('#include <lights_fragment_maps>', `
  vec3 gF = vGi;
  {   // baked light, turned toward the bumped normal with its dominant direction (idea: "6:51 a room at dawn")
    vec3 d = vGd; float dl = dot(d, d);
    if (dl > 1e-6) {
      d *= inversesqrt(dl);
      // the direction must point out of the surface (the axis bakes behind a wall can see its outside)
      d = normalize(d + max(0.0, 0.25 - dot(d, nonPerturbedNormal)) * nonPerturbedNormal);
      float ga = dot(normal, d), gb = dot(nonPerturbedNormal, d);
      gF *= clamp((1.0 + giK * ga) / max(0.3, 1.0 + giK * gb), 0.0, 2.5);
    }
  }
  irradiance += gF * PI;
${noSun ? '  reflectedLight.directDiffuse = vec3(0.0); reflectedLight.directSpecular = vec3(0.0);   // outside: the sun is in its bake' : ''}
#if defined( USE_ENVMAP ) && defined( RE_IndirectSpecular ) && defined( ENVMAP_TYPE_CUBE_UV )
  {
    const vec3 LW = vec3(0.2126, 0.7152, 0.0722);
    float e = dot(getIBLIrradiance(geometryNormal), LW) / max(envMapIntensity, 1e-3);
    float so = clamp(sqrt(dot(gF * PI, LW) / max(e, 1e-5)), 0.0, 1.0);   // no reflections inside dark corners
    so = mix(so, 1.0, metalnessFactor * 0.75);   // metals live on reflections: dimming them left the window sash and the monitor stand black
    vec3 rv = inverseTransformDirection(reflect(-geometryViewDir, normal), viewMatrix);
    vec3 nW = inverseTransformDirection(normal, viewMatrix);
    vec3 t1 = (vec3(${ROOM_MAX}) - vRoomW) / rv, t0 = (vec3(${ROOM_MIN}) - vRoomW) / rv;
    vec3 tf = max(t1, t0);
    float dd = max(min(min(tf.x, tf.y), tf.z), 0.0);
    rv = normalize(vRoomW + rv * dd - vec3(${PROBE}));
    float rr = material.roughness;
    rv = normalize(mix(rv, nW, rr * rr));
    radiance += textureCubeUV(envMap, envMapRotation * rv, rr).rgb * envMapIntensity * so;
  }
#endif`);
  };
  m.customProgramCacheKey = () => 'desk_gi' + (decal ? '_d' + decal : '') + (noSun ? '_ns' : '');
}

// 65^3 LUT of Blender's AgX (copied from the walking version; blender/make_lut.py there)
async function makeLutShader() {
  const N = 65;
  const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = DATA + 'agx_lut.png'; });
  const cv = document.createElement('canvas'); cv.width = img.width; cv.height = img.height;
  const cx = cv.getContext('2d', { willReadFrequently: true }); cx.drawImage(img, 0, 0);
  const src = cx.getImageData(0, 0, img.width, img.height).data;
  const data = new Uint8Array(N * N * N * 4);
  for (let b = 0; b < N; b++) for (let g = 0; g < N; g++) for (let r = 0; r < N; r++) {
    const s = ((N - 1 - g) * img.width + b * N + r) * 4, d = ((b * N + g) * N + r) * 4;
    data[d] = src[s]; data[d + 1] = src[s + 1]; data[d + 2] = src[s + 2]; data[d + 3] = 255;
  }
  const lut = new THREE.Data3DTexture(data, N, N, N);
  lut.minFilter = lut.magFilter = THREE.LinearFilter; lut.unpackAlignment = 1; lut.needsUpdate = true;
  return {
    uniforms: { tDiffuse: { value: null }, lut: { value: lut }, exposure: { value: 1 }, vignette: { value: 0.26 } },
    vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: `precision highp sampler3D; uniform sampler2D tDiffuse; uniform sampler3D lut; uniform float exposure; uniform float vignette; varying vec2 vUv;
      void main(){
        vec3 c = max(texture2D(tDiffuse, vUv).rgb * exposure, vec3(0.0));
        float r = length(vUv - 0.5) / 0.7071;                               // Blender finish: corners a few % darker
        c *= 1.0 - vignette + vignette * (1.0 - 0.3 * smoothstep(0.3, 1.0, r));
        vec3 x = clamp((log2(max(c, vec3(1e-12))) + 14.0) / 20.0, 0.0, 1.0);
        gl_FragColor = vec4(texture(lut, x * (${N - 1}.0 / ${N}.0) + 0.5 / ${N}.0).rgb, 1.0);
      }`,
  };
}

const VIEWS = {
  desk: { pos: [0.9, 1.5, -1.0], target: [2.0, 0.9, -2.3], fov: 55 },
  deskclose: { pos: [1.45, 1.35, -2.2], target: [2.2, 0.75, -2.65], fov: 45 },
  macro: { pos: [1.5, 1.02, -2.1], target: [1.98, 0.74, -2.5], fov: 40 },
  shelf: { pos: [1.5, 1.45, -1.6], target: [0.0, 1.0, -1.4], fov: 55 },
  door: { pos: [1.1, 1.5, -2.2], target: [1.1, 1.0, 0.0], fov: 60 },
  printer: { pos: [0.85, 1.1, -2.25], target: [0.18, 0.66, -2.84], fov: 40 },
  close: { pos: [1.68, 1.02, -2.28], target: [2.05, 0.74, -2.52], fov: 45 },
  window: { pos: [1.15, 1.4, -2.0], target: [1.15, 1.45, -3.2], fov: 60 },
  wall: { pos: [1.6, 1.3, -1.7], target: [2.3, 1.25, -1.65], fov: 50 },
};

async function main() {
  const meta = await fetch(DATA + 'meta.json').then(r => r.json());
  // time-of-day states baked by export_bake.py (older single-state data: one state built from the top-level fields)
  const STATES = meta.states && meta.states.length ? meta.states : [{ name: 'lowsun', sun: meta.sun, ev: meta.ev, bgStrength: 0.077, emit: {} }];
  const ENC3 = meta.giEncoding === 'cbrt';
  const pmrem = new THREE.PMREMGenerator(renderer);
  const hdr = new HDRLoader();
  const ENV = {};
  // first load: only what the first frame needs, all at the same time (the desk, the first state's reflections, the
  // sky behind the window). The other states' reflections and baked light come after the first frame (loadState)
  const envRaw = (name) => urlFor('env_' + name + '.hdr').then((u) => hdr.loadAsync(u));
  const toEnv = (name, e) => { e.mapping = THREE.EquirectangularReflectionMapping; ENV[name] = pmrem.fromEquirectangular(e).texture; e.dispose(); };
  const loader = new GLTFLoader(); loader.setMeshoptDecoder(MeshoptDecoder);
  loader.setDRACOLoader(new DRACOLoader().setDecoderPath('./draco/').preload());   // decoder fetched while the data downloads
  const lutP = makeLutShader();   // the colour look-up image too, instead of after the room is built
  // textures as KTX2 (Basis UASTC): the GPU keeps them compressed, about a quarter of the memory (tools/ktx2.mjs)
  loader.setKTX2Loader(new KTX2Loader().setTranscoderPath('./basis/').detectSupport(renderer));
  const t0 = performance.now();
  await urlFor('-');   // reads packed.json
  // (packed.json also gives the first frame's bytes for the progress shown while loading)
  NET.want = ['GLB', 'env_' + STATES[0].name + '.hdr', 'rooftop_day_2k.hdr'].map((n) => PACKED[n === 'GLB' ? GLB : n]?.size || 0).reduce((a, b) => a + b, 0);
  // the blob URL of the unpacked file is let go once parsed (60+ MB less held on a phone)
  const [gltf, env0, bg] = await Promise.all([urlFor(GLB).then(async (u) => { const g = await loader.loadAsync(u); if (u.startsWith('blob:')) URL.revokeObjectURL(u); return g; }), envRaw(STATES[0].name), urlFor('rooftop_day_2k.hdr').then((u) => hdr.loadAsync(u))]);
  toEnv(STATES[0].name, env0);
  const env = ENV[STATES[0].name];
  // what the camera sees beyond the window: Blender's own HDRI (rooftop_day_2k, Poly Haven CC0) as the world shows it
  // to camera rays: mapping rotated 3.491 rad about Blender Z, strength per state (world node 背景.001)
  bg.colorSpace = THREE.LinearSRGBColorSpace;
  bg.minFilter = THREE.LinearFilter; bg.generateMipmaps = false;
  const skyU = { t: { value: bg }, k: { value: STATES[0].bgStrength ?? 0.077 }, su: { value: 1 }, sv: { value: 1 }, rot: { value: 3.491 } };   // orientation checked against a Cycles still without the buildings
  window.__skyU = skyU;
  const sky = new THREE.Mesh(new THREE.SphereGeometry(200, 48, 24), new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, uniforms: skyU,
    vertexShader: `varying vec3 vDir; void main(){ vDir = normalize(position); vec4 p = projectionMatrix * mat4(mat3(modelViewMatrix)) * vec4(position,1.0); gl_Position = p.xyww; }`,
    fragmentShader: `uniform sampler2D t; uniform float k; uniform float su; uniform float sv; uniform float rot; varying vec3 vDir;
      void main(){
        vec3 d = normalize(vDir), b = vec3(d.x, -d.z, d.y);                 // three -> Blender axes
        float ca = cos(rot), sa = sin(rot);
        vec3 r = vec3(ca * b.x - sa * b.y, sa * b.x + ca * b.y, b.z);         // Mapping node: rotate about Z
        vec2 uv = vec2(su * -atan(r.y, r.x) * 0.15915494 + 0.5, sv * atan(r.z, length(r.xy)) * 0.31830989 + 0.5);   // Cycles equirectangular
        gl_FragColor = vec4(texture2D(t, uv).rgb * k, 1.0);
      }`,
  }));
  sky.frustumCulled = false; sky.renderOrder = -1; scene.add(sky);

  // --- the desk area
  const mats = new Map(); let verts = 0; const giGeoms = [];
  const EXT = new Set(meta.ext_materials || []);
  gltf.scene.traverse((o) => {
    if (!o.isMesh) return;
    const g = o.geometry;
    // baked light per state: kept as plain arrays (only the two being cross-faded live on the GPU as gi / gi2)
    const n3 = g.attributes.position.count * 3;
    const arr = (a) => { if (!a) return new Float32Array(n3); const out = new Float32Array(n3); for (let i = 0; i < a.count; i++) { out[i * 3] = a.getX(i); out[i * 3 + 1] = a.getY(i); out[i * 3 + 2] = a.getZ(i); } return out; };
    g.userData.giState = {};
    // states missing from the file (tools/split_states.mjs keeps only the first) are filled later from gi_<state>.bin
    STATES.forEach((st, i) => { const key = i === 0 ? '_gi' : '_gi_' + st.name; if (i === 0 || g.attributes[key]) g.userData.giState[st.name] = arr(g.attributes[key]); if (g.attributes[key]) g.deleteAttribute(key); });
    if (g.attributes._gd) { g.setAttribute('gd', g.attributes._gd); g.deleteAttribute('_gd'); } else g.setAttribute('gd', new THREE.BufferAttribute(new Float32Array(n3), 3));
    g.setAttribute('gi', new THREE.BufferAttribute(g.userData.giState[STATES[0].name].slice(), 3));
    g.setAttribute('gi2', new THREE.BufferAttribute(g.userData.giState[STATES[0].name].slice(), 3));
    giGeoms.push(g);
    verts += g.attributes.position.count;
    // phone: the shape never changes, so once on the GPU the JS copies go (about 150 MB less). Only gi / gi2 are rewritten
    // when the time of day changes. The walking map below reads positions before the first frame uploads them
    if (MOBILE && !CAPTURE) { const drop = function () { this.array = null; }; for (const k of ['position', 'normal', 'uv', '_ext', 'gd']) if (g.attributes[k]) g.attributes[k].onUpload(drop); if (g.index) g.index.onUpload(drop); }
    const src = o.material, nm = src.name.replace(/^X:/, '');
    const info = Object.assign({}, meta.materials[nm] || {});
    info.glass = nm === 'M_glass';   // only the window panes are see-through; the phone / watch glass is drawn as dark gloss
    let m = mats.get(src.uuid);
    if (!m) {
      if (info.glass) {
        // glass: reflections only. A white glass is lit by the panorama's diffuse light and washed the framed pictures out
        m = new THREE.MeshStandardMaterial({ color: 0x000000, roughness: 0.03, metalness: 0, transparent: true, opacity: 0.12, depthWrite: false, envMap: env });
      } else {
        m = src;
        if (SHEEN[nm]) {
          const p = new THREE.MeshPhysicalMaterial(); THREE.MeshStandardMaterial.prototype.copy.call(p, src);
          p.sheen = SHEEN[nm]; p.sheenRoughness = 0.35; p.sheenColor = new THREE.Color(0.75, 0.75, 0.78); m = p;
        }
        m.name = nm;
        // generated (Tripo) models: their normal maps are noisy up close (canvas-like grain on the keycaps): soften
        if (/^tripo_material/.test(nm) && m.normalMap) m.normalScale.multiplyScalar(0.35);
        // metals reflect the room panorama only; with the baked light that left the sash, the blind rails and the monitor
        // stand black (the walking version found the same). Mostly dielectric keeps them lit like the Cycles stills
        if (m.metalness > 0.4) m.metalness = 0.4;
        if (m.transmission > 0) { m.transmission = 0; m.color.setRGB(0.02, 0.02, 0.025); m.roughness = 0.05; }
        if (info.tint) m.color.setRGB(info.tint[0], info.tint[1], info.tint[2]);   // the constant multiplied onto the photo in Blender
        if (nm === 'leaf.001') m.color.setRGB(1.25, 1.0, 0.5);   // pothos: Blender shifts the leaf photo toward yellow-olive (Hue/Saturation nodes)
        m.envMap = env; m.envMapIntensity = 1;
        for (const k of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap']) if (m[k]) { m[k].anisotropy = 16; }
        patch(m, decalOffset(nm), EXT.has(nm));
      }
      mats.set(src.uuid, m);
    }
    o.material = m;
    o.castShadow = !info.glass && !EXT.has(nm); o.receiveShadow = !info.glass && !EXT.has(nm);
  });
  scene.add(gltf.scene);

  // --- obstacle map for walking (from an earlier walking version): every surface 0.12-1.75 m above the
  // floor drawn into a 3 cm grid seen from above, grown by the body radius 0.2 m. The room is x 0..2.3, z -3.1..0
  const CELL = 0.03, BODY = 0.2, X0 = -0.1, Z0 = -3.2, NX = Math.ceil(2.5 / CELL), NZ = Math.ceil(3.4 / CELL);
  const occ = new Uint8Array(NX * NZ);
  {
    const A = new THREE.Vector3(), B = new THREE.Vector3(), C = new THREE.Vector3();
    gltf.scene.updateMatrixWorld(true);
    gltf.scene.traverse((o) => {
      if (!o.isMesh || o.material.transparent || EXT.has(o.material.name)) return;
      const pos = o.geometry.attributes.position, idx = o.geometry.index, mw = o.matrixWorld, n = idx ? idx.count : pos.count;
      for (let t = 0; t < n; t += 3) {
        A.fromBufferAttribute(pos, idx ? idx.getX(t) : t).applyMatrix4(mw); B.fromBufferAttribute(pos, idx ? idx.getX(t + 1) : t + 1).applyMatrix4(mw); C.fromBufferAttribute(pos, idx ? idx.getX(t + 2) : t + 2).applyMatrix4(mw);
        if (Math.max(A.y, B.y, C.y) < 0.12 || Math.min(A.y, B.y, C.y) > 1.75) continue;
        const k = Math.max(1, Math.ceil(Math.max(A.distanceTo(B), A.distanceTo(C), B.distanceTo(C)) / (CELL * 0.5)));
        for (let i = 0; i <= k; i++) for (let j = 0; j <= k - i; j++) {
          const u = i / k, w = j / k, py = A.y + (B.y - A.y) * u + (C.y - A.y) * w;
          if (py < 0.12 || py > 1.75) continue;
          const cx = Math.floor((A.x + (B.x - A.x) * u + (C.x - A.x) * w - X0) / CELL), cz = Math.floor((A.z + (B.z - A.z) * u + (C.z - A.z) * w - Z0) / CELL);
          if (cx >= 0 && cz >= 0 && cx < NX && cz < NZ) occ[cz * NX + cx] = 1;
        }
      }
    });
  }
  const block = new Uint8Array(NX * NZ), rr = Math.ceil(BODY / CELL);
  for (let z = 0; z < NZ; z++) for (let x = 0; x < NX; x++) if (occ[z * NX + x])
    for (let dz = -rr; dz <= rr; dz++) for (let dx = -rr; dx <= rr; dx++) {
      if (dx * dx + dz * dz > rr * rr) continue; const xx = x + dx, zz = z + dz;
      if (xx >= 0 && zz >= 0 && xx < NX && zz < NZ) block[zz * NX + xx] = 1;
    }
  const walkFree = (x, z) => { const cx = Math.floor((x - X0) / CELL), cz = Math.floor((z - Z0) / CELL); return cx >= 0 && cz >= 0 && cx < NX && cz < NZ && !block[cz * NX + cx]; };
  window.__walkFree = walkFree;
  window.__loadMs = performance.now() - t0;

  // --- the sun, live (its direct light is NOT in the bake)
  const sun = new THREE.DirectionalLight(0xffffff, 1);
  const aim = new THREE.Vector3(1.5, 1.0, -2.0);
  scene.add(sun, sun.target);
  sun.castShadow = true;
  sun.shadow.mapSize.set(MOBILE ? 2048 : 4096, MOBILE ? 2048 : 4096);   // phone: a quarter of the memory
  sun.shadow.bias = -0.00015; sun.shadow.normalBias = 0.0015; sun.shadow.radius = 2.5;
  // point the sun (direction of travel, three axes) and fit the shadow camera to the room box seen from it
  let sunKey = '';
  function aimSun(s) {
    const key = s.dir.join(); if (key === sunKey) return; sunKey = key;
    renderer.shadowMap.needsUpdate = true;
    const dir = new THREE.Vector3(...s.dir).normalize();
    sun.position.copy(aim).addScaledVector(dir, -6); sun.target.position.copy(aim);
    const cam = sun.shadow.camera; sun.updateMatrixWorld(); sun.target.updateMatrixWorld();
    const m = new THREE.Matrix4().lookAt(sun.position, sun.target.position, new THREE.Vector3(0, 1, 0));
    const inv = m.clone().invert(); const box = new THREE.Box3();
    for (const x of [-0.1, 2.4]) for (const y of [-0.1, 2.5]) for (const z of [-3.6, 0.1]) box.expandByPoint(new THREE.Vector3(x, y, z).sub(sun.position).applyMatrix4(inv));
    cam.left = box.min.x; cam.right = box.max.x; cam.bottom = box.min.y; cam.top = box.max.y;
    cam.near = Math.max(0.1, -box.max.z); cam.far = -box.min.z + 0.5; cam.updateProjectionMatrix();
    const texel = (cam.right - cam.left) / sun.shadow.mapSize.x;
    U.uPen.value = 1.6 * (s.angle_deg * Math.PI / 180) * 0.5 / texel;   // x1.6: matched to the Cycles stills (the wall stripes blur out more there)
    U.uSunTz.value = Math.max(0.05, dir.z); U.uDepthTexel.value = texel / (cam.far - cam.near);
    sun.shadow.needsUpdate = true;
  }
  window.__sun = sun;

  // --- post
  const W = innerWidth, H = innerHeight;
  const composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(W, H, { type: THREE.HalfFloatType, samples: MOBILE ? 0 : 4 }));
  composer.addPass(new RenderPass(scene, camera));
  // bloom off by default: the Cycles reference stills have no compositor glare (sunlit blinds hazed the whole corner)
  const bloom = new UnrealBloomPass(new THREE.Vector2(W, H), params.has('bloom') ? 0.1 : 0.0, 0.35, 1.2);
  bloom.enabled = params.has('bloom');
  { const bs = bloom.setSize.bind(bloom); bloom.setSize = (w, h) => bs(Math.max(1, w >> 1), Math.max(1, h >> 1)); }
  composer.addPass(bloom);
  const out = new ShaderPass(await lutP);
  out.uniforms.exposure.value = Math.pow(2, meta.ev);
  composer.addPass(out);

  // --- time of day: baked light cross-faded over 1.5 s (smoothstep, like the movie's keys); sun, exposure, the HDRI
  // behind the window and the lamps' glow follow; reflections switch at the halfway point
  const byName = Object.fromEntries(STATES.map((st) => [st.name, st]));
  const matList = [...mats.values()];
  const emitBase = new Map(matList.map((m) => [m, { map: !!m.emissiveMap, color: m.emissive ? m.emissive.clone() : null }]));
  U.enc3.value = ENC3 ? 1 : 0;
  let cur = STATES[0].name, fade = null;
  function setGi(attrName, state) {
    for (const g of giGeoms) {
      const a = g.attributes[attrName], st = g.userData.giState[state];
      if (st.q) { const d = a.array, q = st.q, lo = st.lo, sc = st.sc; for (let i = 0; i < q.length; i++) d[i] = lo + q[i] * sc; }   // compact (Uint16) state
      else a.array.set(st);
      a.needsUpdate = true;
    }
  }
  function lightOf(st) {
    const s = st.sun || { strength: 0, color: [1, 1, 1], dir: [0.77, -0.35, 0.53], angle_deg: 0.6 };
    return { sun: s, ev: st.ev, bg: st.bgStrength ?? 0.077 };
  }
  function applyMix(a, b, t) {
    const A = lightOf(byName[a]), B = lightOf(byName[b]);
    out.uniforms.exposure.value = Math.pow(2, A.ev + (B.ev - A.ev) * t);
    skyU.k.value = A.bg + (B.bg - A.bg) * t;
    // sun: fade the old one out and the new one in (the direction jumps at the halfway point, when it is dimmest)
    const sa = A.sun.strength * (1 - t), sb = B.sun.strength * t;
    const useB = t >= 0.5; aimSun(useB ? B.sun : A.sun);
    sun.intensity = useB ? sb + (A.sun.dir.join() === B.sun.dir.join() ? sa : 0) : sa + (A.sun.dir.join() === B.sun.dir.join() ? sb : 0);
    sun.color.setRGB(...(useB ? B.sun.color : A.sun.color));
    sun.visible = sun.intensity > 1e-4;
    const env = ENV[useB ? b : a];
    for (const m of matList) if (m.envMap !== env) m.envMap = env;
    // emission: strength per material and state (the lamps at night)
    const ea = byName[a].emit || {}, eb = byName[b].emit || {};
    for (const m of matList) {
      const x = ea[m.name], y = eb[m.name]; if (!x && !y) continue;
      const sA = x ? x[0] : 0, sB = y ? y[0] : 0, c = (y || x);
      if (!emitBase.get(m).map) m.emissive.setRGB(c[1], c[2], c[3]); else m.emissive.setRGB(1, 1, 1);
      m.emissiveIntensity = sA + (sB - sA) * t;
    }
    U.giMix.value = t;
  }
  function setState(name, instant) {
    if (!byName[name]) return;
    if (instant) { cur = name; setGi('gi', name); setGi('gi2', name); fade = null; applyMix(name, name, 0); refreshStates(); return; }
    if (fade) { setGi('gi', fade.b); cur = fade.b; }
    if (name === cur) return;
    setGi('gi', cur); setGi('gi2', name);
    fade = { a: cur, b: name, t0: performance.now() };
    refreshStates(name);
  }
  function stepFade(now) {
    if (!fade) return;
    const k = Math.min(1, (now - fade.t0) / 1500), t = k * k * (3 - 2 * k);
    applyMix(fade.a, fade.b, t);
    if (k >= 1) { cur = fade.b; setGi('gi', cur); U.giMix.value = 0; applyMix(cur, cur, 0); fade = null; }
  }
  // the other states arrive after the first frame: reflections (env_<state>.hdr) and, when the file only holds the first
  // state, the baked light from gi_<state>.bin (tools/split_states.mjs: zlib, zigzag deltas per primitive and channel)
  async function readGiBin(name) {
    // desk.glb -> gi_<state>.bin; another file (?glb=desk_x.glb, local tests) -> desk_x_gi_<state>.bin
    const r = await fetch(await urlFor((GLB === 'desk.glb' ? '' : GLB.replace(/\.glb$/, '') + '_') + 'gi_' + name + '.bin'));
    if (!r.ok) throw new Error('gi_' + name + '.bin ' + r.status);
    const buf = new Uint8Array(await new Response(r.body.pipeThrough(new DecompressionStream('deflate'))).arrayBuffer());
    const hl = (buf[0] | buf[1] << 8 | buf[2] << 16 | buf[3] << 24) >>> 0;
    const h = JSON.parse(new TextDecoder().decode(buf.subarray(4, 4 + hl)));
    const body = buf.subarray(4 + hl), N = body.length >> 1, loB = body.subarray(0, N), hiB = body.subarray(N);
    if (h.counts.length !== giGeoms.length) throw new Error('gi_' + name + ': ' + h.counts.length + ' parts, page has ' + giGeoms.length);
    const sc = (h.hi - h.lo) / ((1 << h.bits) - 1); let w = 0;
    h.counts.forEach((m, k) => {
      const g = giGeoms[k]; if (g.attributes.position.count !== m) throw new Error('gi_' + name + ': part ' + k + ' has ' + m + ' vertices, page ' + g.attributes.position.count);
      // kept as the 12-bit numbers (Uint16, half the memory of Float32); setGi turns them into light when used
      const o = new Uint16Array(m * 3);
      for (let c = 0; c < 3; c++) { let q = 0; for (let j = 0; j < m; j++) { const z = loB[w] | hiB[w] << 8; w++; q += (z & 1) ? -((z + 1) >> 1) : (z >> 1); o[j * 3 + c] = q; } }
      g.userData.giState[name] = { q: o, lo: h.lo, sc };
    });
  }
  const loading = {};
  const stateReady = (name) => !!ENV[name] && !!giGeoms[0].userData.giState[name];
  // phone: keep the baked light of the shown state (and the first one, which only the .glb holds); others are fetched
  // again when asked (the browser keeps the files, so it is quick)
  function dropStates() { for (const st of STATES) if (st.name !== cur && st.name !== STATES[0].name) { for (const g of giGeoms) delete g.userData.giState[st.name]; delete loading[st.name]; } }
  function loadState(name) {
    if (stateReady(name)) return Promise.resolve();
    return loading[name] || (loading[name] = Promise.all([
      ENV[name] ? null : envRaw(name).then((e) => toEnv(name, e)),
      giGeoms[0].userData.giState[name] ? null : readGiBin(name),
    ]).catch((e) => { delete loading[name]; throw e; }));
  }
  window.__state = async (name) => { await loadState(name); setState(name, true); render(); return true; };

  const MAXPX = MOBILE ? 1.2e6 : 4.2e6, MINPX = MOBILE ? 0.35e6 : 0.9e6, TAPMIN = MOBILE ? 6 : 12, TAPMAX = MOBILE ? 12 : 40;   // phone: down to 0.35 MP and 6 shadow samples when slow   // phone: about 1.6 MP at most (a 2.5x screen would be 3+ MP)
  // a portrait phone keeps about the same width of view as a landscape screen (vertical angle up to 85 degrees)
  let baseFov = 55;
  function fitFov() {
    const a = camera.aspect, t = Math.tan(THREE.MathUtils.degToRad(baseFov) / 2);
    camera.fov = a < 1 ? Math.min(85, THREE.MathUtils.radToDeg(2 * Math.atan(t * 1.4 / a))) : baseFov;
    camera.updateProjectionMatrix();
  }
  let budget = MOBILE ? 0.7e6 : 4.2e6;   // pixels; lowered on slow GPUs by the frame-time watcher in the loop
  function resize() {
    const dpr = Math.min(devicePixelRatio || 1, 2);
    let w = innerWidth * dpr, h = innerHeight * dpr; const k = Math.min(1, Math.sqrt(budget / (w * h)));
    w = Math.round(w * k); h = Math.round(h * k);
    renderer.setSize(w, h, false); composer.setSize(w, h);
    camera.aspect = w / h; fitFov();
  }
  resize(); addEventListener('resize', resize);

  // --- views (for the capture tools) and walking (drag to look, WASD, C to crouch)
  const look = { yaw: 0, pitch: 0 };
  function setView(name) {
    const v = VIEWS[name]; camera.position.fromArray(v.pos); baseFov = v.fov; fitFov();
    const d = new THREE.Vector3().fromArray(v.target).sub(camera.position);
    look.yaw = Math.atan2(-d.x, -d.z); look.pitch = Math.atan2(d.y, Math.hypot(d.x, d.z));
    applyLook(); refresh(name);
  }
  function applyLook() { camera.rotation.set(look.pitch, look.yaw, 0, 'YXZ'); camera.updateMatrixWorld(true); }
  const render = () => { renderer.info.reset(); composer.render(); };
  window.__view = (name) => { setView(name); render(); return true; };
  window.__set = (k, v) => { U[k].value = v; render(); };
  window.__info = () => ({ calls: renderer.info.render.calls, tris: renderer.info.render.triangles, textures: renderer.info.memory.textures, geometries: renderer.info.memory.geometries, verts, mats: mats.size, loadMs: window.__loadMs });
  window.__THREE = THREE; window.__scene = scene; window.__camera = camera; window.__renderer = renderer; window.__U = U;

  const ui = document.getElementById('ui'), hud = document.getElementById('hud'), busy = document.getElementById('busy');
  hud.hidden = !(params.has('hud') || location.hash === '#hud');   // numbers only on request (?hud, or #hud on the Artifact link)
  // time-of-day buttons only, no view buttons
  const LABEL = { lowsun: '西日', morning: '朝', day: '昼', evening: '夕方', night: '夜' };
  if (STATES.length > 1) for (const st of STATES) { const b = document.createElement('button'); b.type = 'button'; b.dataset.state = st.name; b.textContent = LABEL[st.name] || st.name; ui.appendChild(b); }
  else ui.hidden = true;
  function refreshStates(sel) {
    for (const b of ui.querySelectorAll('[data-state]')) b.setAttribute('aria-pressed', b.dataset.state === (sel || cur));
  }
  function refresh() {}
  let wanted = null;
  async function pickState(name) {
    wanted = name; refreshStates(name);
    if (!stateReady(name)) { busy.hidden = false; try { await loadState(name); } catch (e) { console.error(e); } }
    busy.hidden = stateReady(wanted);
    if (wanted === name && stateReady(name)) setState(name);
  }
  ui.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.state) pickState(b.dataset.state);
    b.blur();
  });
  const first = params.get('state') || STATES[0].name;
  if (!stateReady(first)) await loadState(first);
  setState(first, true);
  setView(params.get('view') || 'desk');
  document.getElementById('load').remove();
  window.__ready = true; window.__readyAt = performance.now();   // ms from page start to the first usable frame
  // the other states in the background, one after another (reflections + baked light), so a click later is instant
  // all states in the background after the first frame (phones too: their light is kept compact), so a button switches
  // at once (fetching a state only when its button was pressed looked like nothing happened on slow phone networks)
  (async () => { for (const st of STATES) { try { await loadState(st.name); } catch (e) { console.error(e); } } window.__allStatesAt = performance.now(); })();
  if (CAPTURE) { render(); return; }

  // --- looking: only while the mouse button is held and dragged (no pointer lock, no Esc needed)
  const keys = new Set();
  let drag = null;   // one finger / the mouse: [pointerId, x, y]
  const turn = MOBILE ? 0.006 : 0.004;
  canvas.addEventListener('pointerdown', (e) => { if (drag) return; drag = [e.pointerId, e.clientX, e.clientY, e.pointerType === 'touch' ? -1 : 1]; canvas.setPointerCapture(e.pointerId); canvas.classList.add('drag'); });
  const endDrag = (e) => { if (drag && e.pointerId === drag[0]) { drag = null; canvas.classList.remove('drag'); } };
  canvas.addEventListener('pointerup', endDrag); canvas.addEventListener('pointercancel', endDrag); canvas.addEventListener('lostpointercapture', endDrag);
  canvas.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag[0]) return;
    // finger: swipe left -> the view turns right (against the finger); mouse: as before
    const sgn = drag[3];
    look.yaw -= sgn * (e.clientX - drag[1]) * turn; look.pitch = Math.max(-1.45, Math.min(1.45, look.pitch - sgn * (e.clientY - drag[2]) * turn)); drag[1] = e.clientX; drag[2] = e.clientY;
  });
  // phone: a stick at the bottom left to walk (how far it is pushed = how fast), a button to crouch (tap on / off)
  const stickEl = document.getElementById('stick'), knob = document.getElementById('knob'), crouchBtn = document.getElementById('crouch');
  const stick = { id: null, x: 0, y: 0 }; let touchCrouch = false;
  const touchUI = MOBILE || matchMedia('(pointer: coarse)').matches;
  if (touchUI) {
    stickEl.hidden = false; crouchBtn.hidden = false;
    document.getElementById('hint').textContent = 'ドラッグで見回す · 左下で歩く · しゃがむボタン';
    const R = 46;
    const setStick = (e) => { const r = stickEl.getBoundingClientRect(); let x = e.clientX - (r.left + r.width / 2), y = e.clientY - (r.top + r.height / 2); const l = Math.hypot(x, y); if (l > R) { x *= R / l; y *= R / l; } stick.x = x / R; stick.y = y / R; knob.style.transform = `translate(${x}px, ${y}px)`; };
    stickEl.addEventListener('pointerdown', (e) => { stick.id = e.pointerId; stickEl.setPointerCapture(e.pointerId); setStick(e); e.preventDefault(); });
    stickEl.addEventListener('pointermove', (e) => { if (e.pointerId === stick.id) setStick(e); });
    const endStick = (e) => { if (e.pointerId !== stick.id) return; stick.id = null; stick.x = stick.y = 0; knob.style.transform = ''; };
    stickEl.addEventListener('pointerup', endStick); stickEl.addEventListener('pointercancel', endStick); stickEl.addEventListener('lostpointercapture', endStick);
    crouchBtn.addEventListener('click', () => { touchCrouch = !touchCrouch; crouchBtn.setAttribute('aria-pressed', touchCrouch); crouchBtn.blur(); });
  }
  window.__touch = { stick, setCrouch: (v) => { touchCrouch = v; } };
  const MOVE_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyC', 'ShiftLeft', 'ShiftRight', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);
  addEventListener('keydown', (e) => { if (e.ctrlKey || e.metaKey || e.altKey) return; keys.add(e.code); if (MOVE_KEYS.has(e.code)) e.preventDefault(); });
  addEventListener('keyup', (e) => keys.delete(e.code)); addEventListener('blur', () => keys.clear());
  // --- walking like a person: eye height 1.5 m standing / 0.95 m crouching (C, held), speed eases in and out,
  // a small head bob while walking (paces of about 0.7 m). Height is fixed: no flying (Q/E removed)
  const EYE = 1.5, CROUCH = 0.95;
  const walk = { vel: new THREE.Vector3(), eye: EYE, phase: 0, bob: 0 };
  camera.position.y = EYE;
  let prev = performance.now(), frames = 0, last = prev;
  const adapt = { sum: 0, n: 0, last: prev };
  window.__quality = () => ({ taps: U.uTaps.value, budget, canvas: [renderer.domElement.width, renderer.domElement.height] });
  function loop(now) {
    requestAnimationFrame(loop);
    const dt = Math.min(0.05, (now - prev) / 1000); prev = now;
    const f = new THREE.Vector3(-Math.sin(look.yaw), 0, -Math.cos(look.yaw)), r = new THREE.Vector3(Math.cos(look.yaw), 0, -Math.sin(look.yaw));
    const v = new THREE.Vector3();
    if (keys.has('KeyW') || keys.has('ArrowUp')) v.add(f); if (keys.has('KeyS') || keys.has('ArrowDown')) v.sub(f);
    if (keys.has('KeyD') || keys.has('ArrowRight')) v.add(r); if (keys.has('KeyA') || keys.has('ArrowLeft')) v.sub(r);
    const crouch = keys.has('KeyC') || touchCrouch;
    const slow = keys.has('ShiftLeft') || keys.has('ShiftRight');
    const speed = (crouch ? 0.55 : 1.25) * (slow ? 0.45 : 1);   // m/s: an ordinary indoor walk, slower when crouching
    if (v.lengthSq()) v.normalize().multiplyScalar(speed);
    else if (stick.x || stick.y) { const m = Math.min(1, Math.hypot(stick.x, stick.y)); if (m > 0.12) v.copy(f).multiplyScalar(-stick.y).addScaledVector(r, stick.x).normalize().multiplyScalar(speed * m); }
    // ease toward the wanted velocity (about 0.15 s to start and to stop)
    walk.vel.lerp(v, 1 - Math.exp(-dt * 12));
    if (walk.vel.lengthSq() < 1e-6) walk.vel.set(0, 0, 0);
    const p = camera.position;
    {
      const dx = walk.vel.x * dt, dz = walk.vel.z * dt;
      // slide along walls and furniture: each axis on its own against the obstacle map (from the walking version)
      if (walkFree(p.x + dx, p.z)) p.x += dx; else walk.vel.x = 0;
      if (walkFree(p.x, p.z + dz)) p.z += dz; else walk.vel.z = 0;
    }
    // eye height (crouch eases down / up in about 0.25 s) and a gentle bob that fades out when standing still
    walk.eye += ((crouch ? CROUCH : EYE) - walk.eye) * (1 - Math.exp(-dt * 10));
    const sp = Math.hypot(walk.vel.x, walk.vel.z);
    walk.phase += dt * sp / 0.7 * Math.PI;                       // one step = half a cycle
    walk.bob += ((sp > 0.05 ? 1 : 0) - walk.bob) * (1 - Math.exp(-dt * 6));
    const amp = 0.012 * Math.min(1, sp / 1.25) * walk.bob;
    if (sp > 0.01 || walk.bob > 0.01 || Math.abs(p.y - walk.eye) > 1e-4) p.y = walk.eye + Math.abs(Math.sin(walk.phase)) * amp * 2 - amp;
    stepFade(now);
    applyLook(); render(); frames++;
    // slow GPU? (Intel UHD 770: 9-11 fps with the sun) -> fewer shadow taps first, then fewer pixels; back up when there
    // is room again. Averaged over about a second, only while the page is visible
    if (document.visibilityState === 'visible' && dt < 0.25) {
      adapt.sum += (now - adapt.last) / 1000; adapt.n++;
      if (adapt.sum > 1.2) {
        const avg = adapt.sum / adapt.n; adapt.sum = 0; adapt.n = 0;
        if (avg > 0.028) {
          if (U.uTaps.value > TAPMIN) U.uTaps.value = U.uTaps.value > 24 ? 24 : U.uTaps.value > 12 ? 12 : TAPMIN;
          else if (budget > MINPX) { budget = Math.max(MINPX, budget * 0.75); resize(); }
        } else if (avg < 0.012) {
          if (budget < MAXPX) { budget = Math.min(MAXPX, budget * 1.25); resize(); }
          else if (U.uTaps.value < TAPMAX) U.uTaps.value = Math.min(TAPMAX, U.uTaps.value < 12 ? 12 : U.uTaps.value < 24 ? 24 : 40);
        }
      }
    }
    adapt.last = now;
    if (now - last > 500) { const i = window.__info(); hud.textContent = `${(frames * 1000 / (now - last)).toFixed(0)} fps · ${i.calls} draw calls · ${(i.tris / 1e3).toFixed(0)}k tris · 影 ${U.uTaps.value}点 · ${renderer.domElement.width}×${renderer.domElement.height} · 表示まで ${(window.__readyAt / 1000).toFixed(1)}秒 · 全時間帯 ${window.__allStatesAt ? (window.__allStatesAt / 1000).toFixed(1) + '秒' : '読み込み中'}`; frames = 0; last = now; }
  }
  requestAnimationFrame(loop);
}
main().catch((e) => { document.getElementById('load').textContent = 'エラー: ' + e.message; console.error(e); window.__error = String(e && e.stack || e); });
