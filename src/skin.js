import * as THREE from 'three';
import { applyStrainShader, patchShader } from './strain.js';

const patch = (source, edits) => patchShader(source, edits, 'skin');

// Tileable height field -> tangent-space normal map. Pores, fine cross-hatched
// skin lines and soft undulation; the areola samples it at a smaller scale.
function periodicNoise(S, cells, seed) {
  const g = new Float32Array(cells * cells);
  let s = seed; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < g.length; i++) g[i] = rnd();
  const out = new Float32Array(S * S);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const fx = x / S * cells, fy = y / S * cells, x0 = Math.floor(fx), y0 = Math.floor(fy), u = fx - x0, v = fy - y0;
    const su = u * u * (3 - 2 * u), sv = v * v * (3 - 2 * v);
    const G = (a, b) => g[((b % cells + cells) % cells) * cells + ((a % cells + cells) % cells)];
    out[y * S + x] = (G(x0, y0) * (1 - su) + G(x0 + 1, y0) * su) * (1 - sv) + (G(x0, y0 + 1) * (1 - su) + G(x0 + 1, y0 + 1) * su) * sv;
  }
  return out;
}

export function makeSkinNormal(S = 512) {
  const h = new Float32Array(S * S);
  const layers = [[4, .5, 3], [11, .3, 5], [29, .16, 7], [70, .08, 11]];
  for (const [c, a, seed] of layers) { const n = periodicNoise(S, c, seed); for (let i = 0; i < h.length; i++) h[i] += n[i] * a; }
  // fine lines: two families of thin grooves following warped stripes
  const warp = periodicNoise(S, 6, 19);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const i = y * S + x, w = warp[i] * 6;
    const l1 = Math.abs(Math.sin((34 * x + 12 * y) / S * Math.PI + w)), l2 = Math.abs(Math.sin((10 * x - 26 * y) / S * Math.PI + w * .7));
    h[i] -= (.09 + .15 * warp[i]) * (Math.max(0, .1 - l1) * 10) ** 2 + .12 * (Math.max(0, .08 - l2) * 12.5) ** 2;
  }
  // pores
  let s = 4242; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  for (let k = 0; k < 900; k++) {
    const px = rnd() * S, py = rnd() * S, r = 1.1 + rnd() * 1.4, d = .35 + rnd() * .3;
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
      const e = (dx * dx + dy * dy) / (r * r); if (e > 4) continue;
      const xx = (Math.floor(px) + dx + S) % S, yy = (Math.floor(py) + dy + S) % S;
      h[yy * S + xx] -= d * Math.exp(-e);
    }
  }
  const data = new Uint8Array(S * S * 4), k = 2.2;
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const H = (a, b) => h[((b + S) % S) * S + ((a + S) % S)];
    const nx = -(H(x + 1, y) - H(x - 1, y)) * k, ny = -(H(x, y + 1) - H(x, y - 1)) * k, l = Math.hypot(nx, ny, 1);
    const o = (y * S + x) * 4;
    data[o] = (nx / l * .5 + .5) * 255; data[o + 1] = (ny / l * .5 + .5) * 255; data[o + 2] = (1 / l * .5 + .5) * 255;
    data[o + 3] = Math.round(255 * THREE.MathUtils.clamp(.28 + h[y * S + x] * .55, 0, 1));
  }
  const t = new THREE.DataTexture(data, S, S, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter;
  t.repeat.set(64, 64); // MakeHuman's UV atlas spans the whole body: tile the detail down to a few centimetres
  t.anisotropy = 8; t.needsUpdate = true;
  return t;
}

// Tileable pigment field for the skin shader (channels mean ≈ .5):
// R haemoglobin blotches (centimetres), G melanin mottling, A surface oil.
export function makeSkinTone(S = 256) {
  const octaves = (a, b, ca, cb, seed) => { const x = periodicNoise(S, ca, seed), y = periodicNoise(S, cb, seed + 1); return x.map((v, i) => a * v + b * y[i]); };
  const r = octaves(.65, .35, 6, 13, 31), g = octaves(.6, .4, 16, 37, 47), a = octaves(.7, .3, 9, 23, 61);
  const data = new Uint8Array(S * S * 4);
  for (let i = 0; i < S * S; i++) { data[4 * i] = 255 * r[i]; data[4 * i + 1] = 255 * g[i]; data[4 * i + 3] = 255 * a[i]; }
  const t = new THREE.DataTexture(data, S, S, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter;
  t.needsUpdate = true;
  return t;
}

// Physical skin over a photographed diffuse map (MakeHuman, CC0), tinted to the chosen tone.
//
// The atlas is ~1 texel/mm, so close views add procedural detail on top of it:
// a finer octave of the relief normal, pigment variation and micro-cavities that
// darken the albedo slightly and occlude specular. Lighting:
// - diffuse: red light scatters under the skin past the micro relief and around
//   the terminator; blue stays near the surface (per-channel normal blend and wrap);
// - the key light's penumbra keeps red longest (light scattered in from the lit side);
// - specular: a broad lobe plus a tight oily one, roughness varying with the oil field.
export function makeSkinMaterial() {
  const m = new THREE.MeshPhysicalMaterial({
    roughness: .55, ior: 1.4, specularIntensity: .9, normalMap: makeSkinNormal(), normalScale: new THREE.Vector2(.45, .45),
  });
  const U = m.userData.uniforms = { uTint: { value: new THREE.Color(1, 1, 1) }, uAreola: { value: new THREE.Color('#b9776e') }, uAreolaDepth: { value: 1 }, uSkinTone: { value: makeSkinTone() } };
  m.userData.uShowStrain = { value: 0 };
  m.onBeforeCompile = s => {
    Object.assign(s.uniforms, U);
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec2 aMask; attribute float aFlush;\nvarying vec2 vMask; varying float vFlush;')
      .replace('#include <uv_vertex>', '#include <uv_vertex>\nvMask = aMask; vFlush = aFlush;');
    const lights = patch(THREE.ShaderChunk.lights_physical_pars_fragment, [
      ['reflectedLight.directDiffuse += irradiance * BRDF_Lambert( material.diffuseColor );',
        `vec3 nl = mix( vec3( dot( skinSmoothNormal, directLight.direction ) ), vec3( dot( geometryNormal, directLight.direction ) ), vec3( 0.40, 0.70, 0.85 ) );
  vec3 wrap = vec3( 0.50, 0.20, 0.09 );
  vec3 spread = pow( max( nl + wrap, 0.0 ) / ( 1.0 + wrap ), vec3( 1.5 ) );
  reflectedLight.directDiffuse += mix( vec3( dotNL ), spread, 0.6 ) * directLight.color * BRDF_Lambert( material.diffuseColor );`],
      ['reflectedLight.directSpecular += irradiance * BRDF_GGX( directLight.direction, geometryViewDir, geometryNormal, material );',
        `PhysicalMaterial oily = material;
  oily.roughness = max( material.roughness * 0.6, 0.14 );
  reflectedLight.directSpecular += irradiance * mix( BRDF_GGX( directLight.direction, geometryViewDir, geometryNormal, material ),
    BRDF_GGX( directLight.direction, geometryViewDir, geometryNormal, oily ), 0.1 );`],
    ]);
    const shadowed = patch(THREE.ShaderChunk.lights_fragment_begin, [[
      /directLight\.color \*= \( directLight\.visible && receiveShadow \) \? (getShadow\( directionalShadowMap\[ i \][^;]*\)) : 1\.0;/,
      'directLight.color *= ( directLight.visible && receiveShadow ) ? skinPenumbra( $1 ) : vec3( 1.0 );']]);
    const nmap = patch(THREE.ShaderChunk.normal_fragment_maps, [[
      'vec3 mapN = texture2D( normalMap, vNormalMapUv ).xyz * 2.0 - 1.0;',
      `skinSmoothNormal = normal;
  vec3 mapN = skinDetail.rgb * 2.0 - 1.0;
  mapN.xy += ( skinMicro.rg * 2.0 - 1.0 ) * 0.45;
  mapN.xy += ( skinRelief.rg * 2.0 - 1.0 ) * ( 0.18 + 0.50 * vMask.x );`]]);
    s.fragmentShader = patch(s.fragmentShader, [
      ['#include <common>', `#include <common>
uniform vec3 uTint; uniform vec3 uAreola; uniform float uAreolaDepth; uniform sampler2D uSkinTone;
varying vec2 vMask; varying float vFlush;
vec3 skinSmoothNormal;
float skinCavity;
vec3 skinPenumbra( float s ) { return pow( vec3( s ), vec3( 0.6, 0.95, 1.1 ) ); }`],
      ['#include <map_fragment>', `#include <map_fragment>
	diffuseColor.rgb *= uTint;
	vec4 skinDetail = texture2D( normalMap, vNormalMapUv );
	vec4 skinRelief = texture2D( normalMap, vNormalMapUv * 0.293 + 0.31 );
	vec4 skinMicro = texture2D( normalMap, vNormalMapUv * 2.71 + vec2( 0.13, 0.57 ) );
	vec4 tone = texture2D( uSkinTone, vNormalMapUv * 0.109 );
	float grain = skinDetail.a;
	skinCavity = smoothstep( 0.12, 0.5, mix( grain, skinMicro.a, 0.35 ) );
	diffuseColor.rgb *= 1.0 + ( tone.r - 0.5 ) * vec3( 0.12, -0.04, -0.05 ) + ( tone.g - 0.5 ) * vec3( -0.06, -0.08, -0.11 );
	diffuseColor.rgb *= mix( vec3( 0.93, 0.9, 0.9 ), vec3( 1.0 ), skinCavity );
	vec3 areola = uAreola * uAreolaDepth; // deepens with the skin tone
	diffuseColor.rgb = mix( diffuseColor.rgb, areola * (0.85 + 0.30 * grain), vMask.x * 0.82 );
	diffuseColor.rgb = mix( diffuseColor.rgb, areola * vec3( 0.86, 0.74, 0.74 ), vMask.y * 0.55 );
	diffuseColor.rgb = mix( diffuseColor.rgb, diffuseColor.rgb * vec3( 1.24, 0.60, 0.58 ), vFlush * 0.9 );`],
      ['#include <lights_physical_pars_fragment>', lights],
      ['#include <lights_fragment_begin>', shadowed],
      ['#include <normal_fragment_maps>', nmap],
      ['#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
  roughnessFactor = mix( roughnessFactor, 0.60, vMask.x ) - 0.05 * vMask.y
    + 0.32 * ( 0.5 - grain ) + 0.20 * ( 0.5 - skinRelief.a ) + 0.16 * ( 0.5 - tone.a );`],
      ['#include <lights_physical_fragment>', `#include <lights_physical_fragment>
  material.specularColor *= mix( 0.35, 1.0, skinCavity );`],
    ]);
    applyStrainShader(s, m.userData.uShowStrain);
  };
  return m;
}

// The three photographed skins; the chosen tone picks the nearest one and tints it the rest of the way.
const SKINS = [['asian', .6], ['caucasian', .42], ['african', 0]]; // [name, minimum luminance of the tone it serves]
const cache = {}, loader = new THREE.TextureLoader();
const lin = c => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4;
function loadSkin(name) {
  return cache[name] || (cache[name] = new Promise((res, reject) => loader.load(`./public/skins/${name}.jpg`, tex => {
    tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8;
    // mean torso colour of the photograph (the chest/belly island of MakeHuman's atlas), linear
    const c = document.createElement('canvas'); c.width = c.height = 32; const x = c.getContext('2d', { willReadFrequently: true });
    const w = tex.image.width, h = tex.image.height; x.drawImage(tex.image, w * .25, h * .22, w * .3, h * .3, 0, 0, 32, 32);
    const d = x.getImageData(0, 0, 32, 32).data, mean = [0, 0, 0]; for (let i = 0; i < d.length; i += 4) for (let k = 0; k < 3; k++) mean[k] += lin(d[i + k] / 255) / 1024;
    res({ tex, mean });
  }, undefined, reject)).catch(error => {
    delete cache[name];
    throw error;
  }));
}
export async function setSkinTone(material, hex) {
  const n = parseInt(hex.slice(1), 16), rgb = [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255], lum = .2126 * rgb[0] + .7152 * rgb[1] + .0722 * rgb[2];
  const state = material.userData, uniforms = state.uniforms;
  state.requestedTone = hex;
  if (!material.map) uniforms.uTint.value.set(hex);
  uniforms.uAreolaDepth.value = Math.min(1.1, Math.max(.3, (lin(lum) / .5) ** .75));
  try {
    const { tex, mean } = await loadSkin(SKINS.find(([, min]) => lum >= min)[0]);
    if (state.requestedTone !== hex) return;
    if (!material.map) material.needsUpdate = true;
    material.map = tex;
    uniforms.uTint.value.setRGB(...rgb.map((c, k) => Math.min(1.7, Math.max(.35, lin(c) / mean[k]))));
  } catch (error) {
    if (state.requestedTone !== hex) return;
    material.map = null; material.needsUpdate = true; uniforms.uTint.value.set(hex);
    console.warn('皮肤照片加载失败，已使用选定的肤色。', error);
  }
}
