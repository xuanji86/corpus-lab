// Renderer, scene graph, camera, lights, floor, environment and post-processing.
// Also the redraw flag (invalidate) and the one change-notification list the other app modules share.
import * as THREE from 'three';
import { RoomEnvironment, EffectComposer, RenderPass, GTAOPass, OutputPass, RGBELoader } from '../../public/vendor/three-r170/addons.js';
import { PLINTH_PROFILE } from '../bra.js';
import { HandView } from '../hand-view.js';
import { softboxShadow } from '../studio-shadow.js';

// ---- change notification ----------------------------------------------------
// Listeners run synchronously, in registration order (module evaluation order: view, input, ui).
// Reasons:
//   figure: 'rebuild' (the simulated body is about to be replaced), 'release' (drop whatever the hand holds),
//           'redress' (a garment is about to be put on), 'dressed', 'sizing', 'lower' (lower-wear choice changed)
//   view:   'framing' (body framing reset), 'cloth-view' (camera started following the removed garment)
//   loop:   'cloth' (the upper garment moved; its state may have changed), 'rendered'
const listeners = [];
export function onChange(fn) { listeners.push(fn); }
export function notify(what) { for (const fn of listeners) fn(what); }

// ---- the studio's tone --------------------------------------------------------
// The whole picture is set here: exposure, the balance of key, rim, fill and ambient light,
// and the backdrop (a radial glow on the 1024 × 768 sweep, colour stops from its centre outward).
// The backdrop is tone mapped with the figure: at this exposure the stops show as #667e88 in the glow
// down to #253a45 in the far corner, the colours studio.css repeats for the moment before the first frame.
const TONE = {
  exposure: .82,
  environment: .30, sky: .22, // image-based and hemisphere ambient: how far the shadow side lifts
  key: 1.85, rim: 1.6, fill: .30,
  side: { rim: 1.8, fill: .18 }, // with the side light on (setSideLight)
  under: .45, // the fill turned to come from below, with the camera under the floor (setUnderLight)
  glow: [260, 610, 10, 330, 520, 860],
  backdrop: [[0, '#6e848d'], [.3, '#586f76'], [.55, '#4d6069'], [.72, '#475a64'], [.88, '#3a4d56'], [1, '#34454e']],
};

// ---- renderer / scene ----------------------------------------------------
export const canvas = document.getElementById('scene');
export const stageEl = document.getElementById('stage');
export const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
// The whole picture: the pixel ratio's cap, multisampling, ambient occlusion. For finding what a slow device is slow
// at (with ?perf, app/loop.js, or ?bench): ?ratio=1.25 caps the pixel ratio lower, ?msaa=0 draws without multisampling,
// ?ao=0 without ambient occlusion.
export const trial = new URLSearchParams(location.search);
const WHOLE = { ratio: +trial.get('ratio') || 1.75, msaa: trial.get('msaa') !== '0', ao: trial.get('ao') !== '0' };
// What a slow device draws while the picture moves (app/loop.js steps down this list): a part of the pixels, and at
// the last step no ambient occlusion, which costs a second pass over every triangle.
export const QUALITY = [{}, { part: .75 }, { part: .57 }, { part: .57, ao: false }];
renderer.setPixelRatio(Math.min(devicePixelRatio, WHOLE.ratio));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = TONE.exposure;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.BasicShadowMap;
renderer.shadowMap.autoUpdate = false;
let dirty = true;
export const invalidate = () => { dirty = true; };
export const isDirty = () => dirty;
THREE.DefaultLoadingManager.onLoad = invalidate;
export const scene = new THREE.Scene();
// Only physical surfaces contribute normals and depth to ambient occlusion.
// Three r170 also draws the photographic backdrop as a quad during a material override.
export const surfaces = new THREE.Scene();
scene.add(surfaces);
const sweep = document.createElement('canvas');
sweep.width = 1024; sweep.height = 768;
const ctx = sweep.getContext('2d');
const wash = ctx.createRadialGradient(...TONE.glow);
for (const [at, color] of TONE.backdrop) wash.addColorStop(at, color);
ctx.fillStyle = wash; ctx.fillRect(0, 0, sweep.width, sweep.height);
scene.background = new THREE.CanvasTexture(sweep); scene.background.colorSpace = THREE.SRGBColorSpace;
const pmrem = new THREE.PMREMGenerator(renderer), room = new RoomEnvironment();
const fallback = pmrem.fromScene(room, .04);
room.dispose();
scene.environment = fallback.texture; scene.environmentIntensity = TONE.environment;
new RGBELoader().load('./public/env/studio_small_09_1k.hdr', hdr => {
  hdr.mapping = THREE.EquirectangularReflectionMapping;
  scene.environment = pmrem.fromEquirectangular(hdr).texture;
  scene.environmentRotation.y = 2.4;
  hdr.dispose(); fallback.dispose(); pmrem.dispose(); invalidate();
}, undefined, () => pmrem.dispose());

export const camera = new THREE.PerspectiveCamera(29, 1, .05, 15);
scene.add(camera);
scene.add(new THREE.HemisphereLight('#e9f3ef', '#586566', TONE.sky));
export const key = new THREE.DirectionalLight('#ffefd9', TONE.key);
key.position.set(-.85, 1.25, .95); key.target.position.set(0, .18, 0); key.castShadow = true;
key.shadow.mapSize.set(1024, 1024);
Object.assign(key.shadow.camera, { left: -.58, right: .58, top: .58, bottom: -.58, near: .25, far: 3.4 });
key.shadow.bias = -.00024; key.shadow.normalBias = .0012;
scene.add(key, key.target);
const rim = new THREE.DirectionalLight('#daecff', TONE.rim); rim.position.set(.72, .86, -.95); scene.add(rim);
export const fill = new THREE.DirectionalLight('#e7ece8', TONE.fill); fill.position.set(.85, .34, .85); scene.add(fill);

// The legged mesh stands directly on the shadow-catching floor.
export const floor = new THREE.Mesh(new THREE.PlaneGeometry(20,20), new THREE.ShadowMaterial({ opacity:.18 }));
softboxShadow(key, floor.material, { gap: .0008 });
export const shadowCatcher = floor.material;
export const inspectionFloor = new THREE.MeshStandardMaterial({ color:'#536766', roughness:.91, envMapIntensity:.22 });
softboxShadow(key, inspectionFloor, { gap: .0008 });
floor.rotation.x = -Math.PI / 2; floor.position.y = -.501; floor.receiveShadow = true; scene.add(floor);

// The figure's own transform (moved by figure.js) and the glove (posed by input.js).
// Created here, in this order, so object and material ids keep their original sort order.
export const body = new THREE.Group(); surfaces.add(body);
export const handView = new HandView(camera);
surfaces.add(handView.group);

const gl = renderer.getContext();
const samples = gl.getInternalformatParameter(gl.RENDERBUFFER, gl.RGBA16F, gl.SAMPLES);
export const renderTarget = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: WHOLE.msaa ? Array.from(samples).find(n => n <= 4) ?? 0 : 0 });
export const composer = new EffectComposer(renderer, renderTarget);
composer.addPass(new RenderPass(scene, camera));
export const gtao = new GTAOPass(surfaces, camera, innerWidth, innerHeight);
gtao.updateGtaoMaterial({ radius: .026, distanceExponent: 2, thickness: .008, scale: .9, samples: 12 });
gtao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 5, rings: 2, samples: 12 });
gtao.blendIntensity = .52;
composer.addPass(gtao); gtao.enabled = WHOLE.ao;
composer.addPass(new OutputPass());

export function render() { composer.render(); dirty = false; }
// Draw at another quality from the next frame on: the whole picture by default, a QUALITY step, or ?bench's own.
export function setQuality({ ratio = WHOLE.ratio, msaa = WHOLE.msaa, ao = WHOLE.ao, part = 1 } = {}) {
  const pixels = Math.min(devicePixelRatio, ratio) * part, n = msaa ? Array.from(samples).find(n => n <= 4) ?? 0 : 0;
  for (const target of [composer.renderTarget1, composer.renderTarget2]) if (target.samples !== n) { target.samples = n; target.dispose(); }
  if (pixels !== renderer.getPixelRatio()) { renderer.setPixelRatio(pixels); composer.setPixelRatio(pixels); sizeOcclusion(); }
  gtao.enabled = ao; dirty = true;
}

// Floor height and key light for the loaded body: a full figure stands on the floor, a torso on a plinth.
export function fitStageTo(H) {
  floor.position.y=H.floorY-.0005;
  if (H.fullBody) {
    const lightCenter=(H.bounds.max[1]+H.floorY)*.5;
    key.position.y+=lightCenter-key.target.position.y;key.target.position.y=lightCenter;
    key.shadow.mapSize.set(1024,1536);
    Object.assign(key.shadow.camera,{left:-.70,right:.70,top:.91,bottom:-.91,near:.16,far:3.96});
    key.shadow.camera.updateProjectionMatrix();
  } else {
    const pedestal = new THREE.Mesh(new THREE.LatheGeometry(PLINTH_PROFILE.map(([r,y]) => new THREE.Vector2(r,y)),96),new THREE.MeshStandardMaterial({color:'#465d60',roughness:.42,metalness:.45}));
    softboxShadow(key,pedestal.material); pedestal.castShadow=pedestal.receiveShadow=true; surfaces.add(pedestal);
  }
}

let sideLit = false, under = 0;
export function setSideLight(side) {
  sideLit = side;
  key.position.set(side ? -1.42 : -.85, key.target.position.y+(side ? .37 : 1.07), side ? .20 : .95);
  rim.intensity = (side ? TONE.side : TONE).rim; placeFill(); renderer.shadowMap.needsUpdate = true; invalidate();
}
// The soles face the floor, away from every light: as the camera goes under the floor (view.js) the fill turns,
// smoothly, to come softly from below. amount: 0 above the floor to 1 well under it.
const fillAbove = new THREE.Vector3(.85, .34, .85), fillBelow = new THREE.Vector3(.45, -1, .55);
export function setUnderLight(amount) { if (amount !== under) { under = amount; placeFill(); invalidate(); } }
function placeFill() {
  fill.position.lerpVectors(fillAbove, fillBelow, under);
  fill.intensity = THREE.MathUtils.lerp((sideLit ? TONE.side : TONE).fill, TONE.under, under);
}

const stageSize = new THREE.Vector2(1, 1);
export function setStageSize(w, h) {
  renderer.setSize(w,h,false); composer.setSize(w,h);
  stageSize.set(w, h); sizeOcclusion();
  camera.aspect = w/h; camera.updateProjectionMatrix();
}
// Occlusion is a low-frequency contact cue. Keep material and silhouette samples at full resolution.
function sizeOcclusion() {
  const aoRatio = renderer.getPixelRatio() * .65;
  gtao.setSize(Math.max(1,Math.round(stageSize.x*aoRatio)), Math.max(1,Math.round(stageSize.y*aoRatio)));
}
