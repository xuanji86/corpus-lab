import {US_CUPS, bandInches, cupIndexFromInches} from './cup-size.js';
import * as THREE from 'three';
import { RoomEnvironment, EffectComposer, RenderPass, GTAOPass, OutputPass, RGBELoader } from '../public/vendor/three-r170/addons.js';
import { loadHuman, loadBodyStyle, bodyBands, withBand, buildBody, accumulateNormals, SHAPES, CUPS, reach, smooth } from './human.js';
import { Legwear } from './legwear.js';
import { fitCupPressure } from './cup-pressure.js';
import { applyRows } from './subdiv.js';
import { nippleParams, nippleHeight, rng } from './paint.js';
import { Soft, projectFingerPads } from './soft.js';
import { Bra, RadiusMap, PLINTH_PROFILE } from './bra.js';
import { makeSkinMaterial, setSkinTone } from './skin.js';
import { BraView } from './braView.js';
import { HandView } from './hand-view.js';
import { HandContact } from './hand-contact.js';
import { measureStrain } from './strain.js';
import { softboxShadow } from './studio-shadow.js';

const params = { ...SHAPES.teardrop, size: CUPS.D, band:36, soft: .55, nipple: 'protrude', areola: .45, nippleSize: .5, areolaColor: '#c07c74', skin: '#e0b293', bra: '#23494d', shape: 'teardrop' };

// ---- renderer / scene ----------------------------------------------------
const canvas = document.getElementById('scene');
const stage = document.getElementById('stage');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.75));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = .97;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.BasicShadowMap;
renderer.shadowMap.autoUpdate = false;
let dirty = true, showStrain = false;
const invalidate = () => { dirty = true; };
THREE.DefaultLoadingManager.onLoad = invalidate;
const scene = new THREE.Scene();
// Only physical surfaces contribute normals and depth to ambient occlusion.
// Three r170 also draws the photographic backdrop as a quad during a material override.
const surfaces = new THREE.Scene();
scene.add(surfaces);
const sweep = document.createElement('canvas');
sweep.width = 1024; sweep.height = 768;
const ctx = sweep.getContext('2d');
const wash = ctx.createRadialGradient(403, 326, 12, 470, 348, 690);
wash.addColorStop(0, '#849a98'); wash.addColorStop(.44, '#607e80'); wash.addColorStop(.82, '#3b565d'); wash.addColorStop(1, '#293e47');
ctx.fillStyle = wash; ctx.fillRect(0, 0, sweep.width, sweep.height);
scene.background = new THREE.CanvasTexture(sweep); scene.background.colorSpace = THREE.SRGBColorSpace;
const pmrem = new THREE.PMREMGenerator(renderer), room = new RoomEnvironment();
const fallback = pmrem.fromScene(room, .04);
room.dispose();
scene.environment = fallback.texture; scene.environmentIntensity = .38;
new RGBELoader().load('./public/env/studio_small_09_1k.hdr', hdr => {
  hdr.mapping = THREE.EquirectangularReflectionMapping;
  scene.environment = pmrem.fromEquirectangular(hdr).texture;
  scene.environmentRotation.y = 2.4;
  hdr.dispose(); fallback.dispose(); pmrem.dispose(); invalidate();
}, undefined, () => pmrem.dispose());

const camera = new THREE.PerspectiveCamera(29, 1, .05, 15);
let framing = 'full', lastHome = null;
const view = { yaw: .24, pitch: .035, dist: 1.42, target: new THREE.Vector3(0, .188, 0) };
scene.add(camera);
scene.add(new THREE.HemisphereLight('#e9f3ef', '#586566', .34));
const key = new THREE.DirectionalLight('#ffefd9', 2.05);
key.position.set(-.85, 1.25, .95); key.target.position.set(0, .18, 0); key.castShadow = true;
key.shadow.mapSize.set(1024, 1024);
Object.assign(key.shadow.camera, { left: -.58, right: .58, top: .58, bottom: -.58, near: .25, far: 3.4 });
key.shadow.bias = -.00024; key.shadow.normalBias = .0012;
scene.add(key, key.target);
const rim = new THREE.DirectionalLight('#daecff', 1.35); rim.position.set(.72, .86, -.95); scene.add(rim);
const fill = new THREE.DirectionalLight('#e7ece8', .65); fill.position.set(.85, .34, .85); scene.add(fill);

// The legged mesh stands directly on the shadow-catching floor.
const floor = new THREE.Mesh(new THREE.PlaneGeometry(20,20), new THREE.ShadowMaterial({ opacity:.18 }));
softboxShadow(key, floor.material);
const shadowCatcher = floor.material;
const inspectionFloor = new THREE.MeshStandardMaterial({ color:'#536766', roughness:.91, envMapIntensity:.22 });
softboxShadow(key, inspectionFloor);
floor.rotation.x = -Math.PI / 2; floor.position.y = -.501; floor.receiveShadow = true; scene.add(floor);

const body = new THREE.Group(); surfaces.add(body);
const handView = new HandView(camera);
const handContact = new HandContact();
surfaces.add(handView.group);

const gl = renderer.getContext();
const samples = gl.getInternalformatParameter(gl.RENDERBUFFER, gl.RGBA16F, gl.SAMPLES);
const renderTarget = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: Array.from(samples).find(n => n <= 4) ?? 0 });
const composer = new EffectComposer(renderer, renderTarget);
composer.addPass(new RenderPass(scene, camera));
const gtao = new GTAOPass(surfaces, camera, innerWidth, innerHeight);
gtao.updateGtaoMaterial({ radius: .026, distanceExponent: 2, thickness: .008, scale: .9, samples: 12 });
gtao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 5, rings: 2, samples: 12 });
gtao.blendIntensity = .52;
composer.addPass(gtao);
composer.addPass(new OutputPass());

// ---- geometry -------------------------------------------------------------
// H: the MakeHuman-derived body. Level 1 is simulated (soft.*), level 3 is drawn.
let rawBody=await loadHuman();
let H=withBand(rawBody,params.band);
floor.position.y=H.floorY-.0005;
if (H.fullBody) {
  const lightCenter=(H.bounds.max[1]+H.floorY)*.5;
  key.position.y+=lightCenter-key.target.position.y;key.target.position.y=lightCenter;
  key.shadow.mapSize.set(1024,1536);
  Object.assign(key.shadow.camera,{left:-.70,right:.70,top:.91,bottom:-.91,near:.16,far:3.96});
  key.shadow.camera.updateProjectionMatrix();
} else {
  framing='upper';
  const pedestal = new THREE.Mesh(new THREE.LatheGeometry(PLINTH_PROFILE.map(([r,y]) => new THREE.Vector2(r,y)),96),new THREE.MeshStandardMaterial({color:'#465d60',roughness:.42,metalness:.45}));
  softboxShadow(key,pedestal.material); pedestal.castShadow=pedestal.receiveShadow=true; surfaces.add(pedestal);
}
params.garment = H.garment.id;
params.bodyStyle = H.styleId;
params.braCup = 'D';
params.braBand=36;
params.autoBraSize=true;
const legwear = new Map();
const lowerSelection = { briefs:'sport-briefs', hosiery:'sheer-stockings', belt:null };
const lowerDyes = new Map([['sport-briefs','#23494d'],['sheer-stockings','#22252a']]);
let hoseDensity=.65;
const sheerLayers = new THREE.Group();
sheerLayers.matrixAutoUpdate = false; scene.add(sheerLayers);
let human, soft, bra;
const clothCamera = document.getElementById('clothCamera');
const clothBounds = new THREE.Box3(), trackedCenter = new THREE.Vector3();
let followingCloth = false, autoFrameCloth = false;
const rmap = new RadiusMap();
let mapReady = false;
const TAU = Math.PI * 2;

const skinMat = makeSkinMaterial(); softboxShadow(key, skinMat);
const skinGeo = new THREE.BufferGeometry(), NR = H.render.src.length;
skinGeo.setIndex(new THREE.BufferAttribute(H.render.index, 1));
skinGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(3 * NR), 3).setUsage(THREE.DynamicDrawUsage));
skinGeo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(3 * NR), 3).setUsage(THREE.DynamicDrawUsage));
skinGeo.setAttribute('aFlush', new THREE.BufferAttribute(new Float32Array(NR), 1).setUsage(THREE.DynamicDrawUsage));
skinGeo.setAttribute('aStrain', new THREE.BufferAttribute(new Float32Array(NR), 1).setUsage(THREE.DynamicDrawUsage));
skinGeo.setAttribute('uv', new THREE.BufferAttribute(H.render.uv, 2));
skinGeo.setAttribute('aMask', new THREE.BufferAttribute(new Float32Array(2 * NR), 2));
const skin = new THREE.Mesh(skinGeo, skinMat); skin.castShadow = skin.receiveShadow = true; skin.frustumCulled = false; body.add(skin);
const proxyGeo = new THREE.BufferGeometry();
proxyGeo.setIndex(H.faces1.flatMap(f => [f[0], f[1], f[2], f[0], f[2], f[3]])); // Arms occlude the cloth even though they cannot be grabbed.
proxyGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, .2, 0), .6);
const proxy = new THREE.Mesh(proxyGeo, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide })); proxy.visible = false; body.add(proxy);

const braMat = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }); // picking only
let braMesh = null, braView = null; // braMesh: the bare cloth, used for picking; braView: what is drawn

// which refined vertices a simulated displacement can reach (fixed by the mesh)
const dyn1 = Uint8Array.from(H.mob1, v => v > 0 ? 1 : 0), dyn2 = reach(H.S2, dyn1), dyn3 = reach(H.S3, dyn2.mask);
const d2 = new Float32Array(3 * H.n2), d3 = new Float32Array(3 * H.n3), P3 = new Float32Array(3 * H.n3), N3 = new Float32Array(3 * H.n3);
const all3 = Uint32Array.from({ length: H.n3 }, (_, i) => i), side3 = Int8Array.from({ length: H.n3 }, (_, i) => H.base3[3 * i] >= 0 ? 1 : -1);
const wide = { verts: H.wide3.list, faces: null }; // what a rebuild can change
const flush1 = new Float32Array(H.n1), flush2 = new Float32Array(H.n2), flush3 = new Float32Array(H.n3); let flushing = 0; // redness left by handling
const strain1 = new Float32Array(H.n1), strain2 = new Float32Array(H.n2), strain3 = new Float32Array(H.n3);
let restLengths, strainRestDirty = true;
let live, relief, fullUpload = false; // live: { verts, faces } that change after a rebuild; relief: nipple/areola offsets

function facesOf(verts) { const mark = new Uint8Array(H.faces3.length), l = []; for (const v of verts) for (let q = H.vf3.start[v]; q < H.vf3.start[v + 1]; q++) { const f = H.vf3.list[q]; if (!mark[f]) { mark[f] = 1; l.push(f); } } return Uint32Array.from(l); }

function regenerate(newBody = false, preserveLower=false) {
  const first = newBody || !human;
  if (drag) cancelDrag();
  invalidate();
  human = buildBody(H, params); human.freeSupport=human.sup; mapReady = false; renderer.shadowMap.needsUpdate = true;
  const { nat, sup } = human, n3 = H.n3;
  if (!wide.faces) wide.faces = facesOf(wide.verts);
  const oldSup = soft ? soft.sup.slice() : [1, 1];
  soft = new Soft(human.sim, params.soft);
  restLengths = new Float32Array(soft.ea.length); strainRestDirty = true;
  soft.setSupport(oldSup[0], oldSup[1], true);
  body.updateMatrixWorld(); soft.place(body.matrixWorld);
  proxyGeo.setAttribute('position', new THREE.BufferAttribute(soft.local, 3));
  if (first) proxyGeo.computeBoundingSphere();

  // nipple / areola: relief height, masks and colour around each tip, measured on the natural shape
  const np = nippleParams(params); np.h -= .003; // the mesh already models a ~3 mm nipple; the styles are offsets from it
  const hgt = new Float32Array(n3), mask = new Float32Array(2 * n3), rl = [], tipN = new Float32Array(3 * n3);
  for (const sd of [1, -1]) {
    const tv = H.tip[sd], t = 3 * tv; accumulateNormals(H.faces3, facesOf([tv]), nat.p3, tipN, [tv]);
    const T = [nat.p3[t], nat.p3[t + 1], nat.p3[t + 2]], n = [tipN[t], tipN[t + 1], tipN[t + 2]];
    let e1 = [n[2], 0, -n[0]]; const l1 = Math.hypot(...e1) || 1; e1 = e1.map(c => c / l1); // horizontal tangent
    const e2 = [n[1] * e1[2] - n[2] * e1[1], n[2] * e1[0] - n[0] * e1[2], n[0] * e1[1] - n[1] * e1[0]];
    const r = rng(sd > 0 ? 7 : 13), bumps = [], count = 9 + Math.floor(r() * 6);
    for (let k = 0; k < count; k++) { const a = r() * TAU, d = np.Ra * (.6 + .32 * r()); bumps.push([Math.cos(a) * d, Math.sin(a) * d, .0009 + .0007 * r(), .0003 + .0004 * r()]); }
    for (const v of wide.verts) {
      if (side3[v] !== sd) continue;
      const o = 3 * v, px = nat.p3[o] - T[0], py = nat.p3[o + 1] - T[1], pz = nat.p3[o + 2] - T[2]; if (px * px + py * py + pz * pz > (np.Ra * 1.5) ** 2) continue;
      const dx = px * e1[0] + py * e1[1] + pz * e1[2], dy = px * e2[0] + py * e2[1] + pz * e2[2], dn = Math.hypot(dx, dy);
      const h = nippleHeight(dx, dy, np, bumps); if (h !== 0) { hgt[v] = h; rl.push(v); }
      const ang = Math.atan2(dy, dx), edge = np.Ra * (1 + .025 * Math.sin(ang * 3 + 1.3) + .015 * Math.sin(ang * 7 + .4));
      const am = 1 - smooth(edge * .8, edge * 1.02, dn), nm = 1 - smooth(np.Rn * .9, np.Rn * 1.35, dn);
      mask[2 * v] = am; mask[2 * v + 1] = nm;
    }
  }
  const rv = Uint32Array.from(rl); relief = { verts: rv, faces: facesOf(rv), h: hgt };
  const mA = skinGeo.attributes.aMask, src = H.render.src;
  for (let r = 0; r < H.render.wide; r++) { const v = src[r]; mA.array[2 * r] = mask[2 * v]; mA.array[2 * r + 1] = mask[2 * v + 1]; }
  mA.clearUpdateRanges(); mA.addUpdateRange(0, H.render.wide * 2); mA.needsUpdate = true;

  // vertices that change frame to frame: simulated, re-shaped by the bra, or carrying relief
  const lm = dyn3.mask.slice(); for (const v of rv) lm[v] = 1;
  for (const v of wide.verts) if (!lm[v]) { const o = 3 * v; if (Math.abs(nat.p3[o] - sup.p3[o]) + Math.abs(nat.p3[o + 1] - sup.p3[o + 1]) + Math.abs(nat.p3[o + 2] - sup.p3[o + 2]) > 1e-6) lm[v] = 1; }
  const lv = []; for (const v of wide.verts) if (lm[v]) lv.push(v);
  live = { verts: Uint32Array.from(lv) }; live.faces = facesOf(live.verts);
  d3.fill(0);
  const matched=matchBraToBody();
  if(!bra || first && !(preserveLower && bra.state==='off') || matched && bra.state!=='off') dressBra();
  else if(bra.state==='off') {
    supDisplay.fill(0);soft.setSupport(0,0,true);soft.place(body.matrixWorld);
  } else {
    bra.fitToBody(human);
    applyGarmentSupport();
    soft.setSupport(oldSup[0],oldSup[1],true); soft.place(body.matrixWorld);
    if(bra.state==='on') { bra.dress(body.matrixWorld,soft); braView.fitted=false; }
  }
  writeSkin(first ? 'all' : 'wide');
  updateSizing();
  if(first && preserveLower) {
    for(const layer of legwear.values()) {
      layer.H=H;
      if(layer.hose) {layer.cuffRevision=(layer.cuffRevision??0)+1;syncHosePressure(layer);layer.update();}
    }
  } else if (first) {
    for (const layer of legwear.values()) { layer.mesh.removeFromParent(); layer.dispose(); }
    legwear.clear();
    for (const id of Object.values(lowerSelection)) if (id && H.lowerGarments[id]) fitLower(id);
  }
}

function fitLower(id) {
  const asset = H.lowerGarments[id];
  let layer = legwear.get(id);
  if (!layer) {
    layer = new Legwear(asset, human.sup, H, P3, N3);
    legwear.set(id, layer);
    (asset.alphaMode ? sheerLayers : body).add(layer.mesh);
    softboxShadow(key, layer.mesh.material);
  }
  layer.setColor(lowerDyes.get(id) ?? 'print'); layer.setStrainVisible(showStrain);
  if (layer.hose) layer.setOpacity(hoseDensity);
  layer.setVisible(true);
  if(layer.hose){syncHosePressure(layer);layer.update();}
}

// Three clears these ranges after the GPU upload. Multiple physics updates can
// run before that render, so an upper-body write must retain a pending leg update.
function markSkinRange(attribute,start,count) {
  if(fullUpload)attribute.clearUpdateRanges();
  else if(!attribute.updateRanges.some(r=>r.start<=start && r.start+r.count>=start+count))
    attribute.addUpdateRange(start,count);
  attribute.needsUpdate=true;
}
// The calf/thigh is normally static. Only upload the bit of skin whose sock cuff moved.
function syncHosePressure(layer) {
  if(!layer?.hose)return;
  const verts=layer.applyCuffPressure(P3,human.nat.p3);
  if(!verts?.length)return;
  const normalVerts=new Set();
  for(const f of facesOf(verts))for(const v of H.faces3[f])normalVerts.add(v);
  const patch=Uint32Array.from(normalVerts);
  accumulateNormals(H.faces3,facesOf(patch),P3,N3,patch);
  const dst=skinGeo.attributes, mapping=H.v3r;
  let min=Infinity,max=0;
  for(const v of patch)for(let j=mapping.start[v];j<mapping.start[v+1];j++){
    const r=mapping.list[j],k=3*v;
    dst.position.setXYZ(r,P3[k],P3[k+1],P3[k+2]);dst.normal.setXYZ(r,N3[k],N3[k+1],N3[k+2]);
    min=Math.min(min,r);max=Math.max(max,r);
  }
  if(min<=max)for(const a of [dst.position,dst.normal])markSkinRange(a,3*min,3*(max-min+1));
  renderer.shadowMap.needsUpdate=true;invalidate();
}

function redressLower(layer) {
  const parent=layer.asset.alphaMode ? sheerLayers : body;
  if(layer.mesh.parent!==parent) {
    parent.add(layer.mesh);
    layer.mesh.position.set(0,0,0); layer.mesh.quaternion.identity(); layer.mesh.scale.setScalar(1);
    layer.mesh.updateWorldMatrix(true,false);
  }
  layer.redress();
  renderer.shadowMap.needsUpdate=true;
}

function applyGarmentSupport() {
  human.sup=fitCupPressure(H,human,bra,soft);
  human.sim.restS=human.sup.p1;
}

function fitUpperBody(keepLower) {
  const keepView=keepLower && !followingCloth;
  cancelDrag();H=withBand(rawBody,params.band); params.bodyStyle=rawBody.styleId;
  flush1.fill(0); skinGeo.attributes.aFlush.array.fill(0); skinGeo.attributes.aFlush.needsUpdate=true; flushing=0;
  regenerate(true,keepLower);
  if(keepView){lastHome=frameHome();repositionCamera();}else refreshBodyFraming();
  syncUI();
}

function dressBra() {
  if (followingCloth) preset('home');
  clothCamera.hidden = true;
  human.sup=human.freeSupport;
  bra = new Bra(H,human,H.garments[params.garment],CUPS[params.braCup],params.braBand===params.band?H:withBand(rawBody,params.braBand,{pattern:true})); mapReady = false; renderer.shadowMap.needsUpdate = true;
  applyGarmentSupport();
  soft.setSupport(1, 1, true); supDisplay[0] = supDisplay[1] = 1; soft.place(body.matrixWorld);
  bra.dress(body.matrixWorld, soft);
  if(bra.support[0]!==1 || bra.support[1]!==1) {
    [supDisplay[0],supDisplay[1]]=bra.support;
    soft.setSupport(...bra.support,true);soft.place(body.matrixWorld);
  }
  const fitMessage={loose:'下围偏松，后围自然垂落。',open:'后扣或系带未合拢。','cannot-pull-over':'这件上衣的下围无法套过当前胸廓。'};
  const fitStatus=document.getElementById('braFitStatus');
  fitStatus.textContent=fitMessage[bra.bandFit]??'';fitStatus.hidden=!fitStatus.textContent;
  if (braMesh) { braMesh.geometry.dispose(); scene.remove(braMesh); }
  if (braView) { braView.dispose(); braView.group.removeFromParent(); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(bra.pos, 3).setUsage(THREE.DynamicDrawUsage));
  g.setIndex(new THREE.BufferAttribute(bra.index, 1));
  bra.seamIndexCount = bra.nSeam ? bra.quads.slice(-bra.nSeam).reduce((n, f) => n + 3*(f.length-2), 0) : 0;
  braMesh = new THREE.Mesh(g, braMat); braMesh.visible = false; braMesh.frustumCulled = false;
  scene.add(braMesh);
  braView = new BraView(bra, params.bra, renderTarget.samples);
  braView.group.traverse(part => { if (part.isMesh && part.receiveShadow) softboxShadow(key, part.material); });
  (bra.G.alphaMode ? scene : surfaces).add(braView.group);
  if (showStrain) braView.setStrainVisible(true);
  strainRestDirty = true; invalidate();
  document.getElementById('dress').hidden = bra.state==='on';
}

// drawn skin = blended rest shape + refined simulated displacement + nipple relief along the live normal.
// scope: 'all' (first build), 'wide' (after a rebuild), 'live' (every simulated frame)
function writeSkin(scope, fitLayers = false) {
  const { nat, sup } = human, [sR, sL] = supDisplay, all = scope === 'all', set = scope === 'live' ? live : wide, verts = all ? all3 : set.verts;
  applyRows(H.S2, soft.disp, d2, 3, dyn2.list); applyRows(H.S3, d2, d3, 3, dyn3.list);
  for (const v of verts) {
    const o = 3 * v, k = 1 - (side3[v] > 0 ? sR : sL);
    P3[o] = sup.p3[o] + (nat.p3[o] - sup.p3[o]) * k + d3[o]; P3[o + 1] = sup.p3[o + 1] + (nat.p3[o + 1] - sup.p3[o + 1]) * k + d3[o + 1]; P3[o + 2] = sup.p3[o + 2] + (nat.p3[o + 2] - sup.p3[o + 2]) * k + d3[o + 2];
  }
  accumulateNormals(H.faces3, relief.faces, P3, N3, relief.verts);
  for (const v of relief.verts) { const o = 3 * v, h = relief.h[v] * (1 - .85 * (side3[v] > 0 ? sR : sL)); P3[o] += N3[o] * h; P3[o + 1] += N3[o + 1] * h; P3[o + 2] += N3[o + 2] * h; }
  let localPads;
  if (soft.squeeze) {
    const inverse = body.matrixWorld.clone().invert();
    localPads = soft.squeeze.contacts.map(pad => {
      const center = new THREE.Vector3(pad.x, pad.y, pad.z).applyMatrix4(inverse);
      const axis = new THREE.Vector3(pad.ax, pad.ay, pad.az).transformDirection(inverse);
      return { x:center.x, y:center.y, z:center.z, ax:axis.x, ay:axis.y, az:axis.z, r:pad.r };
    });
    projectFingerPads(P3, localPads, verts);
    // Leave room for the fitted fabric between the skin and the posed glove.
    soft.squeeze.surfaceContact?.project(P3, verts, body.matrixWorld, .0014);
  }
  accumulateNormals(H.faces3, all ? null : set.faces, P3, N3, verts);
  // Resolve the actual two tessellated surfaces in order before uploading either result.
  if (fitLayers) {
    braView.update(soft.squeeze, body.matrixWorld, P3, N3);
    if (braView.fitSkinLayer(soft.squeeze, body.matrixWorld, P3, verts)) {
      soft.squeeze.surfaceContact.project(P3, verts, body.matrixWorld, .0014);
    }
  }
  if(localPads) {
    soft.squeeze.surfaceContact?.projectSkinFacets(P3,verts,H.faces3,all?null:set.faces,body.matrixWorld,.0014);
    projectFingerPads(P3,localPads,verts);
    accumulateNormals(H.faces3,all?null:set.faces,P3,N3,verts);
  }

  const pA = skinGeo.attributes.position, nA = skinGeo.attributes.normal, { start, list } = H.v3r;
  for (const v of verts) for (let q = start[v]; q < start[v + 1]; q++) { const r = 3 * list[q], o = 3 * v; pA.array[r] = P3[o]; pA.array[r + 1] = P3[o + 1]; pA.array[r + 2] = P3[o + 2]; nA.array[r] = N3[o]; nA.array[r + 1] = N3[o + 1]; nA.array[r + 2] = N3[o + 2]; }
  // the reshapable vertices are a prefix of the buffers: upload only that, unless everything was rewritten
  if (all) fullUpload = true;
  if (showStrain) updateSkinStrain();
  for(const at of [pA,nA])markSkinRange(at,0,H.render.wide*3);
}

function updateSkinStrain() {
  const { ea, eb, restL, local } = soft;
  if (strainRestDirty) {
    for (let i = 0; i < ea.length; i++) {
      const a = 3 * ea[i], b = 3 * eb[i];
      restLengths[i] = Math.hypot(restL[a] - restL[b], restL[a + 1] - restL[b + 1], restL[a + 2] - restL[b + 2]);
    }
    strainRestDirty = false;
  }
  measureStrain(strain1, local, ea, eb, restLengths);
  applyRows(H.S2, strain1, strain2, 1, dyn2.list); applyRows(H.S3, strain2, strain3, 1, dyn3.list);
  const a = skinGeo.attributes.aStrain;
  for (let r = 0; r < H.render.wide; r++) a.array[r] = strain3[H.render.src[r]];
  a.clearUpdateRanges(); a.addUpdateRange(0, H.render.wide); a.needsUpdate = true;
}

// Handled skin flushes and fades over a few seconds. Kept on the simulated vertices, refined like a displacement.
function touchSkin(i, amount) { flush1[i] = Math.min(1, flush1[i] + amount); flushing = 1; }
function updateFlush(dt) {
  if (!flushing) return;
  const k = Math.exp(-dt / 4.5); let mx = 0;
  for (const i of soft.active) { flush1[i] *= k; if (flush1[i] > mx) mx = flush1[i]; }
  applyRows(H.S2, flush1, flush2, 1, dyn2.list); applyRows(H.S3, flush2, flush3, 1, dyn3.list);
  const fA = skinGeo.attributes.aFlush, { start, list } = H.v3r;
  for (const v of dyn3.list) for (let q = start[v]; q < start[v + 1]; q++) fA.array[list[q]] = flush3[v];
  fA.clearUpdateRanges(); fA.addUpdateRange(0, H.render.wide); fA.needsUpdate = true;
  if (mx < .004) { flushing = 0; flush1.fill(0); }
}

// ---- body motion (drives inertia) ----------------------------------------
const motion = { yaw: 0, yawV: 0, yawT: 0, y: 0, yV: 0, x: 0, xV: 0 };
function updateBody(dt) {
  const k = 70, c = 2 * Math.sqrt(k) * .62;
  motion.yawV += ((motion.yawT - motion.yaw) * k - motion.yawV * c) * dt; motion.yaw += motion.yawV * dt;
  motion.yV += (-motion.y * 160 - motion.yV * 9) * dt; motion.y += motion.yV * dt;
  if (H.fullBody && motion.y < 0) { motion.y = 0; motion.yV = 0; }
  motion.xV += (-motion.x * 120 - motion.xV * 10) * dt; motion.x += motion.xV * dt;
  body.rotation.y = motion.yaw; body.position.set(motion.x, motion.y, 0);
  body.updateMatrixWorld();
  sheerLayers.matrix.copy(body.matrixWorld); sheerLayers.matrixWorldNeedsUpdate = true;
  return Math.abs(motion.yawV) + Math.abs(motion.yV) + Math.abs(motion.xV) > 1e-3;
}

// ---- interaction ----------------------------------------------------------
const ray = new THREE.Raycaster(), ndc = new THREE.Vector2(), plane = new THREE.Plane(), tmp = new THREE.Vector3();
const handHints = { hold:'按住一侧，整手包握', squeeze:'按住罩杯或皮肤，两指捏合' };
let tool = 'hold', drag = null;
function setRay(e) {
  const r = canvas.getBoundingClientRect();
  ndc.set((e.clientX - r.left) / r.width * 2 - 1, -(e.clientY - r.top) / r.height * 2 + 1);
  ray.setFromCamera(ndc, camera);
}
// A cutout in a lace belt must leave the underlying briefs available to the pointer.
const laceMaps=new WeakMap(), pickUV=new THREE.Vector2();
function hitsLace(layer,hit) {
  const {map,alphaTest}=layer.mesh.material, image=map?.image;
  if(layer.asset.alphaMode!=='lace' || !image?.width) return true;
  let ctx=laceMaps.get(image);
  if(!ctx) {
    const pixels=document.createElement('canvas');
    pixels.width=image.width; pixels.height=image.height;
    ctx=pixels.getContext('2d',{willReadFrequently:true}); ctx.drawImage(image,0,0); laceMaps.set(image,ctx);
  }
  const uv=map.transformUv(pickUV.copy(hit.uv));
  const x=THREE.MathUtils.clamp(Math.floor(uv.x*image.width),0,image.width-1);
  const y=THREE.MathUtils.clamp(Math.floor(uv.y*image.height),0,image.height-1);
  return ctx.getImageData(x,y,1,1).data[3]>=255*alphaTest;
}
function pick(pressThrough = false) {
  const hits = [];
  for (const layer of legwear.values()) if (layer.mesh.visible) {
    const hit = ray.intersectObject(layer.mesh,false).find(h=>!layer.runs?.containsHole(h) && hitsLace(layer,h));
    if (hit) hits.push({ kind:'legwear', layer, hit });
  }
  if (braMesh) { braMesh.geometry.computeBoundingSphere(); const h = ray.intersectObject(braMesh, false)[0]; if (h) hits.push({ kind: 'bra', hit: h }); }
  proxy.visible = true; const h = ray.intersectObject(proxy, false)[0]; proxy.visible = false;
  if (h) hits.push({ kind: 'skin', hit: h });
  hits.sort((a, b) => a.hit.distance - b.hit.distance);
  if (hits[0]?.kind==='skin' && hits[1]?.kind==='legwear' && hits[1].hit.distance-hits[0].hit.distance<.002) return hits[1];
  if (pressThrough && hits[0]?.kind === 'bra' && hits[1]?.kind === 'skin' && hits[1].hit.distance - hits[0].hit.distance < .025 && isBreast(hits[1].hit)) return {...hits[1],covered:true};
  return hits[0] || null;
}
function isBreast(hit) { // only near the breasts is there anything to hold
  const { a, b, c } = hit.face, m = human.sim.mob;
  return H.arm1[a] + H.arm1[b] + H.arm1[c] < 1.5 && m[a] + m[b] + m[c] > 0;
}

const pointers = new Map(), contact = document.getElementById('contact'), handHint = document.getElementById('handHint');
const cameraPlane = new THREE.Plane(), anchor = new THREE.Vector3();
let gesture = null;
function midpoint() {
  const [a, b] = pointers.values();
  return { clientX: (a.clientX + b.clientX) / 2, clientY: (a.clientY + b.clientY) / 2, gap: Math.max(1, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)) };
}
function repositionCamera() {
  const cp = Math.cos(view.pitch);
  camera.position.set(Math.sin(view.yaw) * cp, Math.sin(view.pitch), Math.cos(view.yaw) * cp).multiplyScalar(view.dist).add(view.target);
  camera.lookAt(view.target); camera.updateMatrixWorld();
  const px = .05 * canvas.clientHeight / (2 * view.dist * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)));
  document.getElementById('scaleMark').style.width = px.toFixed(1) + 'px';
  invalidate();
}
function frameHome() {
  const tan = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  if (framing==='upper' || !H.fullBody) {
    return { y:camera.aspect<.7 ? .155 : .188, distance:Math.max(1.42,Math.max(.49,H.bounds.max[0]-H.bounds.min[0])/(2*tan*camera.aspect)) };
  }
  const box=stage.getBoundingClientRect(), h=Math.max(1,box.height);
  const head=stage.querySelector('.stage-head').getBoundingClientRect();
  const foot=stage.querySelector('.stage-foot').getBoundingClientRect();
  const hint=stage.querySelector('#handHint'), hintTop=hint?.offsetParent ? hint.getBoundingClientRect().top : foot.top;
  const top=Math.min(.23*h, Math.max(15,head.bottom-box.top+8));
  const bottom=Math.min(.35*h,Math.max(30,box.bottom-Math.min(foot.top,hintTop)+16));
  // Align the body's midpoint with the unobstructed region above the toolbar.
  const low=H.floorY-.012, high=framing==='lower' ? H.pelvisY+.14 : H.bounds.max[1]+.015;
  const width=H.bounds.max[0]-H.bounds.min[0], depth=H.bounds.max[2]-H.bounds.min[2];
  const distance=.13+Math.max((high-low)*h/(2*tan*(h-top-bottom)), Math.hypot(width,depth)/(1.84*tan*camera.aspect));
  return {y:(low+high)/2+(top-bottom)*distance*tan/h, distance};
}
function minViewPitch() { return followingCloth ? .3 : framing==='lower' ? -.85 : -.32; }
function zoomLimit() {
  return Math.max(2.7,(lastHome?.distance??1.42)*1.5,H.bounds.height*3.2);
}
function updateToolHint() {
  let text=framing==='lower' ? '向下拉袜口或腰边，向外扯可撕开' : handHints[tool];
  if(framing==='lower' && [...legwear.values()].some(g=>g.mesh.visible && g.tears))
    text='在「下装」里点已穿的同款可复原';
  if (drag?.kind==='legwear') {
    const layer=drag.layer;
    if(layer.state==='detached') text='松手让衣物落下';
    else if(layer.asset.category==='belt') text='松手让吊带回弹';
    else if(layer.state==='torn') text=layer.hose?'可继续拉破口边缘':'继续向外拉可脱下';
    else text=layer.hose?'轻拉袜面，向外扯可撕开':'向下拉腰边，向外扯可撕开侧缝';
  }
  handHint.hidden=!text || drag?.kind==='squeeze';
  if (text) handHint.textContent=text;
}
function refreshBodyFraming() {
  if (followingCloth) { floor.material=shadowCatcher; scene.add(floor); }
  followingCloth=false; autoFrameCloth=false;
  clothCamera.textContent='查看衣物'; clothCamera.setAttribute('aria-pressed',false);
  updateToolHint();
  lastHome=frameHome(); camera.userData.framing=framing;
  view.target.set(0,lastHome.y,0); view.dist=lastHome.distance;
  for (const button of document.querySelectorAll('[data-frame]')) button.setAttribute('aria-pressed',button.dataset.frame===framing);
  repositionCamera();
}
function setFraming(name) {
  if (!['full','upper','lower'].includes(name)) return;
  framing=H.fullBody ? name : 'upper';
  view.pitch=.035;
  refreshBodyFraming();
}
function zoomAt(from, to, ratio, surface) {
  if (followingCloth && ratio !== 1) autoFrameCloth = false;
  setRay(from);
  const focus = surface && pick();
  cameraPlane.setFromNormalAndCoplanarPoint(camera.getWorldDirection(tmp), focus ? focus.hit.point : view.target);
  if (!ray.ray.intersectPlane(cameraPlane, anchor)) return;
  view.dist = THREE.MathUtils.clamp(view.dist * ratio, followingCloth ? .34 : .42, zoomLimit());
  repositionCamera(); setRay(to);
  if (ray.ray.intersectPlane(cameraPlane, tmp)) {
    view.target.add(anchor.sub(tmp));
    if (!followingCloth) view.target.clamp(new THREE.Vector3(-.5,H.floorY-.08,-.38), new THREE.Vector3(.5,H.bounds.max[1]+.09,.38));
    repositionCamera();
  }
}
function preset(name) {
  motion.yawT = motion.yaw; motion.yawV = 0;
  const lowerDetail=name==='detail' && framing==='lower';
  if(!lowerDetail) {
    view.yaw=motion.yaw+(name==='side'?Math.PI/2:name==='back'?Math.PI:name==='front'?0:.24);
    view.pitch=.035;
  }
  if(name==='detail' && !lowerDetail) framing='upper';
  refreshBodyFraming();
  if(name==='detail') { view.dist=lowerDetail?.73:view.dist*.55;view.target.y=lowerDetail?H.pelvisY-.06:.28; }
  if (soft) soft.wake();
  repositionCamera();
}
clothCamera.onclick = () => {
  if (followingCloth) { preset('home'); return; }
  followingCloth = autoFrameCloth = true;
  floor.material = inspectionFloor; surfaces.add(floor);
  clothBounds.setFromBufferAttribute(braMesh.geometry.attributes.position).getCenter(trackedCenter);
  view.target.copy(trackedCenter);
  if (Math.hypot(trackedCenter.x, trackedCenter.z) > .08) view.yaw = Math.atan2(trackedCenter.x, trackedCenter.z);
  view.pitch = .72;
  view.dist = clothDistance();
  clothCamera.textContent = '返回模型'; clothCamera.setAttribute('aria-pressed', true);
  repositionCamera();
};
function clothDistance() {
  const radius = clothBounds.getSize(tmp).length() / 2;
  const halfFov = Math.atan(Math.tan(THREE.MathUtils.degToRad(camera.fov/2)) * Math.min(1, camera.aspect));
  return THREE.MathUtils.clamp(1.08 * radius / Math.sin(halfFov), .34, 2.7);
}
function hideContact() { contact.hidden = true; }
function markContact(e) {
  const r = canvas.getBoundingClientRect();
  contact.hidden = false; contact.style.transform = `translate(${e.clientX-r.left}px,${e.clientY-r.top}px)`;
}
function trackGrip() {
  if (!drag?.surface || drag.kind === 'skin' && tool === 'push') return;
  const { object, face, barycoord } = drag.surface;
  if(drag.kind==='legwear' && drag.layer.grabVertex>=0) tmp.fromArray(drag.layer.pos,3*drag.layer.grabVertex);
  else THREE.Triangle.getInterpolatedAttribute(object.geometry.attributes.position, face.a, face.b, face.c, barycoord, tmp);
  object.localToWorld(tmp).project(camera);
  contact.style.transform = `translate(${(tmp.x + 1)*canvas.clientWidth/2}px,${(1 - tmp.y)*canvas.clientHeight/2}px)`;
}
function beginSqueeze(hit, covered=false) {
  const normal = hit.face.normal.clone().transformDirection(hit.object.matrixWorld);
  if (normal.dot(ray.ray.direction) > 0) normal.negate();
  const { a, b, c } = hit.face;
  let at = a, bestWeight = -1;
  for (const [k, v] of [a, b, c].entries()) {
    const weight = hit.barycoord.getComponent(k);
    if (soft.g.mob[v] > 0 && weight > bestWeight) { at = v; bestWeight = weight; }
  }
  const wholeHand = tool === 'hold';
  // On each side the thumb faces the sternum and the four fingers wrap the outer curve.
  const tangent = wholeHand
    ? new THREE.Vector3(soft.g.side[at], 0, 0).transformDirection(body.matrixWorld)
    : new THREE.Vector3(1, .32, 0).applyQuaternion(camera.quaternion);
  tangent.projectOnPlane(normal);
  if (tangent.lengthSq() < .02) tangent.copy(camera.up).projectOnPlane(normal);
  const tip=H.tip[soft.g.side[at]], radius=nippleParams(params).Rn;
  const tipPoint=new THREE.Vector3().fromArray(soft.pos,3*tip);
  const onTip=!wholeHand && !covered && hit.point.distanceTo(tipPoint)<Math.max(.010,1.8*radius);
  if (!soft.beginSqueeze(onTip?tipPoint:hit.point, normal, tangent.normalize(), onTip?tip:at, wholeHand, onTip?radius:0)) return false;
  plane.setFromNormalAndCoplanarPoint(camera.getWorldDirection(tmp), hit.point);
  drag = { kind:'squeeze', origin:hit.point.clone(), ray:ray.ray.clone(), closure:0, pressure:1,
    command:new THREE.Vector4(NaN,0,0,0) };
  poseGrip(0, 0, 0, 0);
  handHint.hidden = true;
  canvas.className = 'grabbing';
  invalidate();
  return true;
}
function cancelDrag() {
  if (drag?.kind === 'legwear') drag.layer.release();
  if (drag?.kind === 'squeeze') {
    soft.endSqueeze();
    handView.update(null);
    invalidate();
  }
  if (drag?.kind === 'skin') { soft.pins = null; soft.pusher = null; soft.wake(); }
  if (drag?.kind === 'bra') bra.ungrab();
  drag = null; canvas.className = ''; hideContact(); updateToolHint();
}
canvas.addEventListener('contextmenu', e => e.preventDefault());
canvas.addEventListener('pointerdown', e => {
  if (e.button > 2) return;
  if (drag?.keyboard) cancelDrag();
  canvas.focus({ preventScroll:true });
  try { canvas.setPointerCapture(e.pointerId); } catch { /* detached pointer */ }
  pointers.set(e.pointerId, {clientX:e.clientX,clientY:e.clientY});
  if (pointers.size >= 2) { cancelDrag(); gesture = midpoint(); return; }
  setRay(e);
  const p = e.button === 0 && !e.shiftKey && !e.altKey ? pick(tool !== 'pinch') : null;
  const start = { x: e.clientX, y: e.clientY, t: performance.now() };
  if (p?.kind === 'legwear' && p.layer.grab(p.hit.point,p.hit)) {
    drag = { kind:'legwear', origin:p.hit.point.clone(), layer:p.layer, start }; updateToolHint();
  } else if (handHints[tool]) {
    if (p?.kind === 'skin' && isBreast(p.hit)) {
      if (beginSqueeze(p.hit,p.covered)) {
        if (e.pointerType === 'pen') drag.pressure = e.pressure;
      } else {
        handHint.textContent = '向胸部中央移动一点再试';
        handHint.hidden = false;
      }
      return;
    }
  } else if (p && p.kind === 'bra') {
    const pt = p.hit.point, pins = [], P = bra.pos;
    for (let k = 0; k < bra.n; k++) {
      const d2 = (P[3*k]-pt.x)**2 + (P[3*k+1]-pt.y)**2 + (P[3*k+2]-pt.z)**2;
      if (d2 >= .035 ** 2) continue;
      const f = Math.exp(-d2 / .02 ** 2);
      pins.push({ k, x0:P[3*k], y0:P[3*k+1], z0:P[3*k+2], x:P[3*k], y:P[3*k+1], z:P[3*k+2], f, w:.9*f });
    }
    const lift = p.hit.face.normal.clone().transformDirection(p.hit.object.matrixWorld);
    if (lift.dot(ray.ray.direction) > 0) lift.negate();
    bra.grab(pins); drag = { kind:'bra', origin:pt.clone(), lift, start };
  } else if (p && p.kind === 'skin' && isBreast(p.hit)) {
    const pt = p.hit.point, face = p.hit.face, at = [face.a, face.b, face.c].reduce((a,b) => soft.depth[a] > soft.depth[b] ? a : b);
    soft.wake();
    if (tool === 'pinch') soft.take(pt.x, pt.y, pt.z, at);
    drag = { kind:'skin', origin:pt.clone(), start, dist:p.hit.distance, depth:0, at };
  }
  if (!drag) drag = { kind:e.button === 1 || e.altKey ? 'pan' : 'view', start, yawT:motion.yawT, yaw:view.yaw, pitch:view.pitch };
  if (drag.origin) {
    plane.setFromNormalAndCoplanarPoint(camera.getWorldDirection(tmp), drag.origin);
    drag.ray = ray.ray.clone(); drag.surface = p.hit; markContact(e);
  }
  canvas.className = 'grabbing';
});
canvas.addEventListener('pointermove', e => {
  if (!pointers.has(e.pointerId)) {
    if (!drag && !pointers.size) { hoverQueued = true; lastHover = e; }
    return;
  }
  const previous = pointers.get(e.pointerId);
  pointers.set(e.pointerId, {clientX:e.clientX,clientY:e.clientY});
  if (gesture && pointers.size >= 2) {
    const next = midpoint(); zoomAt(gesture, next, gesture.gap / next.gap, false); gesture = next; return;
  }
  if (!drag) return;
  if (drag.kind === 'pan') { zoomAt(previous, e, 1, false); return; }
  if (drag.kind === 'view') {
    const angle = (e.clientX - drag.start.x) * .007;
    if (followingCloth) view.yaw = drag.yaw - angle;
    else {
      const nyaw = drag.yawT + angle;
      motion.xV += THREE.MathUtils.clamp(nyaw - motion.yawT, -.45,.45) * .25;
      motion.yawT = nyaw;
    }
    view.pitch = THREE.MathUtils.clamp(drag.pitch + (e.clientY - drag.start.y) * .003, minViewPitch(), followingCloth ? 1.4 : .58);
    soft.wake(); repositionCamera(); return;
  }
  setRay(e); drag.ray.copy(ray.ray);
  if (drag.kind === 'squeeze' && e.pointerType === 'pen') drag.pressure = e.pressure;
  if (drag.kind === 'skin' && tool === 'push') markContact(e);
});
function endDrag(e) {
  if (!pointers.delete(e.pointerId)) return;
  if (pointers.size < 2) gesture = null;
  if (drag?.kind === 'skin' && tool === 'pinch' && e.type === 'pointerup' && performance.now()-drag.start.t < 250 && Math.hypot(e.clientX-drag.start.x,e.clientY-drag.start.y) < 5) tap(drag.origin);
  cancelDrag();
}
canvas.addEventListener('pointerup', endDrag); canvas.addEventListener('pointercancel', endDrag); canvas.addEventListener('lostpointercapture', endDrag);
function releaseInput() { pointers.clear(); gesture = null; cancelDrag(); }
addEventListener('blur', releaseInput);
document.addEventListener('visibilitychange', () => { if (document.hidden) releaseInput(); });
canvas.addEventListener('wheel', e => {
  e.preventDefault();
  if (!drag) zoomAt(e, e, Math.exp(THREE.MathUtils.clamp(e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? canvas.clientHeight : 1) * .0012, -1, 1)), true);
}, { passive:false });
canvas.addEventListener('dblclick', () => preset('home'));

function tap(pt) {
  const P = soft.pos, dir = ray.ray.direction;
  for (const i of soft.active) { const o = 3 * i, d2 = (P[o] - pt.x) ** 2 + (P[o + 1] - pt.y) ** 2 + (P[o + 2] - pt.z) ** 2; if (d2 < .06 ** 2) { const w = (.002 + .1 * soft.give[i]) * Math.exp(-d2 / .03 ** 2) * human.sim.mob[i]; touchSkin(i, .22 * Math.exp(-d2 / .02 ** 2)); P[o] += dir.x * w; P[o + 1] += dir.y * w; P[o + 2] += dir.z * w; } }
  soft.wake();
}

let hoverQueued = false, lastHover = null;
function hover() {
  if (!hoverQueued || drag) return; hoverQueued = false;
  setRay(lastHover); const p = pick(tool !== 'pinch');
  const interactive = p && (p.kind==='legwear' || (p.kind === 'bra' ? !handHints[tool] : isBreast(p.hit)));
  canvas.className = interactive ? 'grab' : '';
}

// The skin, the garment and the displayed glove consume the same fixed-step pose.
function poseGrip(dx, dy, dz, amount, moving = false) {
  const last = drag.command;
  if (!moving && last.x === dx && last.y === dy && last.z === dz && last.w === amount && drag.inspection === showStrain) return;
  last.set(dx,dy,dz,amount); drag.inspection = showStrain;
  soft.squeezeTo(dx, dy, dz, amount);
  const grip = soft.squeeze;
  handView.update(grip, showStrain, soft);
  const mesh = handView.activeMesh;
  handContact.update(mesh, grip);
  const retreat = handContact.prepareTissue(soft, body.matrixWorld);
  if (retreat > 0) {
    // A rigid knuckle cannot push tissue through the ribs. Back the real wrist and all its pads out together.
    const distance = retreat + .0005;
    handView.group.position.addScaledVector(grip.normal, distance);
    for (const pad of handView.solvedPads) pad.addScaledVector(grip.normal, distance);
    handContact.update(mesh, grip);
    handContact.prepareTissue(soft, body.matrixWorld);
  }
  soft.setHandPose(handView.solvedPads, handContact);
}

function updateDrag(dt, moving) {
  if (!drag?.ray) return;
  const hit = drag.ray.intersectPlane(plane, tmp); if (!hit) return;
  const dx = hit.x - drag.origin.x, dy = hit.y - drag.origin.y, dz = hit.z - drag.origin.z;
  if (drag.kind === 'legwear') { drag.layer.drag(tmp.set(dx,dy,dz)); return; }
  if (drag.kind === 'squeeze') {
    // Close over about half a second. Pen pressure can also relax the grip while held.
    const closeRate = soft.squeeze.wholeHand ? 1.8 : 2.4;
    drag.closure += THREE.MathUtils.clamp(drag.pressure - drag.closure, -3 * dt, closeRate * dt);
    poseGrip(dx, dy, dz, smooth(0, 1, drag.closure), moving);
    return;
  }
  if (drag.kind === 'bra') {
    const gap = Math.min(.018, .28 * Math.hypot(dx,dy,dz));
    for (const p of bra.pins) {
      p.x = p.x0 + (dx + gap*drag.lift.x) * p.f;
      p.y = p.y0 + (dy + gap*drag.lift.y) * p.f;
      p.z = p.z0 + (dz + gap*drag.lift.z) * p.f;
    }
    soft.wake(); return;
  }
  if (tool === 'pinch' && soft.pins) {
    const taut = soft.draw(dx, dy, dz); // the nearer to taut, the faster it reddens
    for (const p of soft.pins) if (p.f > .25) touchSkin(p.i, dt * .5 * taut * p.f);
  } else if (tool === 'push') {
    // the same press sinks as far as the tissue gives, never through to the ribs
    const deep = Math.max(.004, Math.min(.04, .9 * soft.give[drag.at], .8 * soft.depth[drag.at]));
    drag.depth = Math.min(deep, drag.depth + dt * deep / .28);
    const r = .02 + .3 * drag.depth, c = drag.ray.at(drag.dist + drag.depth - r, tmp); // fingertip from the camera side; the dimple widens as it deepens
    const d = drag.ray.direction; soft.pusher = { x: c.x, y: c.y, z: c.z, r, ax: d.x, ay: d.y, az: d.z, back: drag.depth + .02 };
    for (const i of soft.active) { const o = 3 * i, d2 = (soft.pos[o] - c.x) ** 2 + (soft.pos[o + 1] - c.y) ** 2 + (soft.pos[o + 2] - c.z) ** 2; if (d2 < (r * 1.5) ** 2) touchSkin(i, dt * .35); }
  }
  soft.wake();
}

// ---- loop -----------------------------------------------------------------
const supDisplay = [1, 1], perf = { sim: 0, fine: 0 };
const STEP = 1 / 120;
let last = 0, accumulator = 0;
function frame(now) {
  if (regenQueued) { regenQueued = false; regenerate(); }
  const changed = update(last ? (now - last) / 1000 : STEP);
  last = now;
  if (changed || dirty) {
    composer.render(); fullUpload = dirty = false;
    document.getElementById('loading').hidden = true;
  }
  requestAnimationFrame(frame);
}
function update(dt) {
  hover();
  // Regular steps preserve Verlet velocities at 30, 60, 90 and 144 Hz. Discard long background pauses.
  const elapsed = Math.max(0, Math.min(dt, 8 * STEP));
  accumulator += elapsed;
  const tA = performance.now();
  let skinChanged = false, clothChanged = false, lowerChanged = false;
  while (accumulator + 1e-10 >= STEP) {
    accumulator -= STEP;
    const moving = updateBody(STEP);
    if (moving) soft.wake(1);
    const target = bra.support, rate = 11 - 5 * Math.min(1.2, params.size);
    for (let s = 0; s < 2; s++) supDisplay[s] += (target[s] - supDisplay[s]) * (1-Math.exp(-STEP*rate));
    if (soft.setSupport(supDisplay[0], supDisplay[1])) { strainRestDirty = true; skinChanged = true; }
    updateDrag(STEP, moving);
    for (const layer of legwear.values()) {
      const state=layer.state;
      if(layer.step(STEP)) lowerChanged=true;
      if(state!==layer.state) {
        if(layer.state==='detached') (layer.asset.alphaMode ? scene : surfaces).attach(layer.mesh);
        if(drag?.layer===layer) updateToolHint();
      }
    }
    if (moving || soft.awake > 0 || bra.pins) bra.wake(.5);
    const stepped = soft.step(STEP, body.matrixWorld);
    if (stepped) { skinChanged = true; mapReady = false; }
    if (bra.awake > 0 || bra.pins) {
      if (bra.state !== 'on' && !mapReady) { rmap.build(soft.local, H.n1); mapReady = true; }
      bra.step(STEP, body.matrixWorld, soft, rmap); clothChanged = true;
    }
  }
  const tB = performance.now();
  const fitLayers = skinChanged && clothChanged && soft.squeeze && bra.state !== 'off';
  if (skinChanged) { writeSkin('live', fitLayers); proxyGeo.attributes.position.needsUpdate = true; }
  if(lowerChanged) for(const layer of legwear.values()){syncHosePressure(layer);layer.update();}
  const hosiery=legwear.get(lowerSelection.hosiery);
  if(hosiery?.pantyhose && hosiery.fitOver(legwear.get(lowerSelection.briefs)??null,legwear.get(lowerSelection.belt)??null))lowerChanged=true;
  const wasFlushing = flushing;
  if (flushing) updateFlush(elapsed);
  if (clothChanged) {
    braMesh.geometry.attributes.position.needsUpdate = true;
    braMesh.geometry.setDrawRange(0, bra.seamOpen ? bra.index.length - bra.seamIndexCount : bra.index.length);
    if (!fitLayers) braView.update(soft.squeeze, body.matrixWorld, P3, N3);
    document.getElementById('dress').hidden = bra.state === 'on';
    clothCamera.hidden = bra.state !== 'off';
    if (followingCloth) {
      const center = clothBounds.setFromBufferAttribute(braMesh.geometry.attributes.position).getCenter(tmp);
      view.target.sub(trackedCenter).add(center); trackedCenter.copy(center);
      repositionCamera();
    }
  }
  if (followingCloth && autoFrameCloth) {
    const distance = clothDistance();
    if (Math.abs(view.dist-distance) > .00025) {
      view.dist += (distance-view.dist) * (1-Math.exp(-5*elapsed));
      repositionCamera();
    }
  }
  perf.sim = perf.sim * .9 + (tB-tA) * .1; perf.fine = perf.fine * .9 + (performance.now()-tB) * .1;
  if (skinChanged || clothChanged || lowerChanged) { renderer.shadowMap.needsUpdate = true; trackGrip(); }
  return skinChanged || clothChanged || lowerChanged || wasFlushing;
}
function resize() {
  const w=stage.clientWidth, h=stage.clientHeight;
  if (!w || !h) return;
  const zoom=lastHome ? view.dist/lastHome.distance : 1, offsetY=lastHome ? view.target.y-lastHome.y : 0;
  renderer.setSize(w,h,false); composer.setSize(w,h);
  // Occlusion is a low-frequency contact cue. Keep material and silhouette samples at full resolution.
  const aoRatio = renderer.getPixelRatio() * .65;
  gtao.setSize(Math.max(1,Math.round(w*aoRatio)), Math.max(1,Math.round(h*aoRatio)));
  camera.aspect = w/h; camera.updateProjectionMatrix();
  lastHome=frameHome(); camera.userData.framing=framing;
  if (!followingCloth) {
    view.target.y=lastHome.y+offsetY;
    view.dist=THREE.MathUtils.clamp(lastHome.distance*zoom,.42,zoomLimit());
  }
  repositionCamera();
}
new ResizeObserver(resize).observe(stage);

// ---- UI -------------------------------------------------------------------
const SHAPE_NAMES = { round: '圆润', teardrop: '水滴', bell: '钟形', conical: '锥形', eastwest: '外扩', relaxed: '自然下垂' };
const NIPPLE_NAMES = { protrude: '凸起', flat: '扁平', puffy: '乳晕隆起', inverted: '内陷', long: '长' };
const AREOLA = ['#e2b2a8', '#d4958c', '#c07c74', '#a7655a', '#8a5444', '#6a3f31', '#4a2c22'];
const SKINS = ['#f4dccb', '#ecc7ad', '#e0b293', '#c99572', '#a87452', '#83563a', '#5c3b27'];
const BRAS = ['#23494d', 'print', '#1c1a1f', '#f1ece4', '#9b1b2c', '#e7a9b6', '#26406a', '#4b2c5c']; // 'print': the garment's own printed fabric

let regenQueued = false;
const queueRegen = () => { regenQueued = true; };


function chips(el, names, onPick) {
  for (const [k, label] of Object.entries(names)) {
    const b = document.createElement('button'); b.className = 'chip'; b.textContent = label; b.dataset.v = k;
    b.onclick = () => { onPick(k); syncUI(); }; el.append(b);
  }
}
function swatches(el, colors, key, custom = true) {
  for (const c of colors) {
    const b = document.createElement('button'); b.className = 'sw'; b.dataset.v = c;
    if (c === 'print') { b.classList.add('original-fabric'); b.textContent = '原配'; }
    else b.style.background = c;
    b.setAttribute('aria-label', c === 'print' ? '原配面料' : c);
    b.onclick = () => { setColor(key, c); }; el.append(b);
  }
  if (custom) {
    const w = document.createElement('label'); w.className = 'sw custom'; w.title = '自定义';
    const i = document.createElement('input'); i.type = 'color'; i.setAttribute('aria-label', key === 'skin' ? '自定义肤色' : '自定义乳晕颜色'); i.value = params[key]; i.oninput = () => setColor(key, i.value);
    w.append(i); el.append(w);
  }
}
function setColor(key, c) {
  if (Object.hasOwn(lowerSelection,key)) {
    const id=lowerSelection[key];
    if (id) { lowerDyes.set(id,c); legwear.get(id)?.setColor(c); }
    syncUI(); invalidate(); return;
  }
  params[key] = c;
  if (key === 'bra') braView?.setColor(c);
  else if (key === 'skin') setSkinTone(skinMat, c).then(invalidate);
  else skinMat.userData.uniforms.uAreola.value.set(c);
  invalidate(); syncUI();
}
let styleRequest = 0;
async function switchBody(id) {
  const request=++styleRequest, status=document.getElementById('styleStatus');
  if (id===H.styleId) { status.hidden=true; return; }
  status.textContent='正在贴合衣物…'; status.hidden=false;
  try {
    const next=await loadBodyStyle(rawBody,id);
    if (request!==styleRequest) return;
    rawBody=next;
    fitUpperBody(false);
    status.hidden=true;
  } catch (error) {
    if (request!==styleRequest) return;
    status.textContent='体型载入失败，点选该体型可重试。'; console.error(error);
  }
}
chips(document.getElementById('bodyStyles'), Object.fromEntries(Object.entries(H.bodyStyles).map(([id,s])=>[id,s.label])), switchBody);
const bands=[32,34,36,38,40,42,44,46];
const bodyBandGroup=document.getElementById('bands'),allowed=bodyBands();
bodyBandGroup.style.setProperty('--band-count',allowed.length);
document.getElementById('bandRange').textContent='身体下围可选 US '+allowed[0]+'–'+allowed.at(-1)+'。胸罩下围可独立选择 32–46。';
chips(bodyBandGroup,Object.fromEntries(allowed.map(n=>[n,String(n)])),value=>{
  const next=Number(value);
  if(next!==params.band && allowed.includes(next)){params.band=next;fitUpperBody(true);}
});
chips(document.getElementById('braBands'),Object.fromEntries(bands.map(n=>[n,String(n)])),value=>{
  const next=Number(value);
  params.autoBraSize=false;
  if(next===params.braBand && bra.state==='on')return;
  cancelDrag();params.braBand=next;dressBra();writeSkin('wide');updateSizing();
});
for (const [kind, group] of [['briefs','briefChoices'],['hosiery','hoseChoices'],['belt','beltChoices']]) {
  const choices = { none:'无' };
  for (const a of Object.values(H.lowerGarments)) if (a.category===kind) choices[a.id]=a.label;
  chips(document.getElementById(group),choices,id=>{
    cancelDrag();
    const old=legwear.get(lowerSelection[kind]);
    if(old) {
      redressLower(old);
      if(id===lowerSelection[kind]) { syncHosePressure(old); old.update(); updateToolHint(); invalidate(); return; }
      old.mesh.visible=false; syncHosePressure(old);
    }
    lowerSelection[kind]=id==='none' ? null : id;
    if (lowerSelection[kind]) fitLower(id);
    updateToolHint(); invalidate();
  });
}
swatches(document.getElementById('briefColors'),['print','#23494d','#192432','#642e49','#d3b49c'],'briefs',false);
swatches(document.getElementById('hoseColors'),['print','#22252a','#463324','#6e4a45','#304259','#cfb595'],'hosiery',false);
const density=document.getElementById('hoseDensity');
density.oninput=()=>{
  hoseDensity=+density.value;
  for (const layer of legwear.values()) if (layer.hose) layer.setOpacity(hoseDensity);
  density.nextElementSibling.value=Math.round(100*hoseDensity)+'%';
  density.style.setProperty('--fill',density.nextElementSibling.value); invalidate();
};
density.oninput();
for (const b of document.querySelectorAll('[data-frame]')) b.onclick=()=>setFraming(b.dataset.frame);
chips(document.getElementById('shapes'), SHAPE_NAMES, k => { Object.assign(params, SHAPES[k]); params.shape = k; queueRegen(); });
function measuredBraSize() {
  const m=human.measurements,band=bandInches(m.underbustCm);
  return {band,cup:US_CUPS[cupIndexFromInches(m.bustCm/2.54-band)]};
}
function matchBraToBody() {
  if(!params.autoBraSize)return false;
  const {band,cup}=measuredBraSize();
  if(!band || !cup || (band===params.braBand && cup===params.braCup))return false;
  params.braBand=band;params.braCup=cup;return true;
}
document.getElementById('autoBraSize').onchange=e=>{
  params.autoBraSize=e.target.checked;
  if(matchBraToBody() && bra.state!=='off'){cancelDrag();dressBra();writeSkin('wide');}
  syncUI();
};
function updateSizing() {
  const m=human?.measurements;if(!m)return;
  const {band,cup}=measuredBraSize();
  const top=m.bustCm.toFixed(1)+' cm / '+(m.bustCm/2.54).toFixed(1)+' in';
  const under=m.underbustCm.toFixed(1)+' cm / '+(m.underbustCm/2.54).toFixed(1)+' in';
  const bodySize=band && cup ? 'US '+band+cup : '超出尺码表';
  document.getElementById('sizeValue').value=bodySize;
  document.getElementById('bustMeasures').value='上胸围 '+top+'　下胸围 '+under;
  document.getElementById('size').setAttribute('aria-valuetext',bodySize+'，上胸围 '+top+'，下胸围 '+under);
  const fittedSize='US '+params.braBand+params.braCup;
  document.getElementById('garmentSize').value=fittedSize;
  document.getElementById('pairedBra').value='胸罩 '+fittedSize;
  document.getElementById('autoBraSize').checked=params.autoBraSize;
  for(const [group,value] of [['braBands',String(params.braBand)],['braCups',params.braCup]])
    for(const b of document.querySelectorAll('#'+group+' .chip'))b.setAttribute('aria-pressed',b.dataset.v===value);
}
const cupLabels=Object.fromEntries(US_CUPS.map(c=>[c,c]));
chips(document.getElementById('cups'), cupLabels, k => { params.size = CUPS[k]; queueRegen(); });
chips(document.getElementById('braCups'),cupLabels,cup=>{
  params.autoBraSize=false;
  if(params.braCup===cup && bra.state==='on')return;
  cancelDrag();params.braCup=cup;dressBra();writeSkin('wide');
  updateSizing();
});
chips(document.getElementById('nipples'), NIPPLE_NAMES, k => { params.nipple = k; queueRegen(); });
chips(document.getElementById('garments'), Object.fromEntries(Object.values(H.garments).map(g => [g.id, g.label || '系带三角'])), id => {
  if (params.garment === id && bra.state === 'on') return;
  cancelDrag(); params.garment = id; params.bra = 'print';
  dressBra(); writeSkin('wide');
});
swatches(document.getElementById('areolaColors'), AREOLA, 'areolaColor');
swatches(document.getElementById('skins'), SKINS, 'skin');
swatches(document.getElementById('braColors'), BRAS, 'bra', false);
for (const input of document.querySelectorAll('#panel input[type=range][data-k]')) {
  input.oninput = () => {
    const k = input.dataset.k; params[k] = +input.value;
    if (Object.hasOwn(SHAPES.teardrop, k)) params.shape = null;
    syncUI(false);
    if (k === 'soft') { soft.setSoftness(params.soft); soft.wake(); }
    else queueRegen();
  };
}
function syncUI(sliders = true) {
  updateSizing();
  for (const [group,value] of [['bodyStyles',H.styleId],['bands',String(params.band)],['briefChoices',lowerSelection.briefs||'none'],['hoseChoices',lowerSelection.hosiery||'none'],['beltChoices',lowerSelection.belt||'none'],['briefColors',lowerDyes.get(lowerSelection.briefs)??'print'],['hoseColors',lowerDyes.get(lowerSelection.hosiery)??'print']]) {
    for (const b of document.querySelectorAll('#'+group+' [data-v]')) b.setAttribute('aria-pressed',b.dataset.v===value);
  }
  for (const b of document.querySelectorAll('#garments .chip')) b.setAttribute('aria-pressed', b.dataset.v === params.garment);
  for (const b of document.querySelectorAll('#shapes .chip')) b.setAttribute('aria-pressed', b.dataset.v === params.shape);
  for (const b of document.querySelectorAll('#cups .chip')) b.setAttribute('aria-pressed', Math.abs(CUPS[b.dataset.v] - params.size) < .02);
  for (const b of document.querySelectorAll('#nipples .chip')) b.setAttribute('aria-pressed', b.dataset.v === params.nipple);
  for (const [id, key] of [['areolaColors', 'areolaColor'], ['skins', 'skin'], ['braColors', 'bra']])
    for (const b of document.querySelectorAll(`#${id} .sw[data-v]`)) b.setAttribute('aria-pressed', b.dataset.v === params[key]);

  for (const input of document.querySelectorAll('#panel input[type=range][data-k]')) {
    if (sliders) input.value = params[input.dataset.k];
    input.style.setProperty('--fill', (100 * (+input.value - +input.min) / (+input.max - +input.min)) + '%');
    const out = input.nextElementSibling;
    if (input.id!=='size' && out?.tagName === 'OUTPUT') out.value = (+input.value).toFixed(2);
  }
  for (const [id, key] of [['areolaColors','areolaColor'], ['skins','skin']]) {
    document.querySelector('#' + id + ' input').value = params[key];
  }
}
const toolBtns = { hold: document.getElementById('toolHold'), squeeze: document.getElementById('toolSqueeze'), pinch: document.getElementById('toolPinch'), push: document.getElementById('toolPush') };
for (const [k, b] of Object.entries(toolBtns)) b.onclick = () => {
  cancelDrag();
  tool = k;
  updateToolHint();
  for (const [key, button] of Object.entries(toolBtns)) button.setAttribute('aria-pressed', key === k);
};
const bounce = () => { motion.yV += .55; soft.wake(); };
document.getElementById('bounce').onclick = bounce;
function onKeys(e) {
  if (e.target !== canvas && e.target !== document.body) return;
  if (e.code === 'KeyG' && e.target === canvas && handHints[tool] && !e.metaKey && !e.ctrlKey && !e.altKey) {
    e.preventDefault();
    if (e.repeat || drag || pointers.size) return;
    for (const side of [1, -1]) {
      const aim = tmp.fromArray(soft.pos, 3 * H.tip[side]).project(camera);
      if (Math.abs(aim.x) > 1 || Math.abs(aim.y) > 1) continue;
      ray.setFromCamera(ndc.set(aim.x, aim.y), camera);
      const p = pick(true);
      if (p?.kind === 'skin' && isBreast(p.hit) && beginSqueeze(p.hit,p.covered)) { drag.keyboard = true; break; }
    }
    return;
  }
  const angle = .12;
  switch (e.key) {
    case ' ': if (!e.repeat) bounce(); break;
    case 'Escape': releaseInput(); break;
    case 'ArrowLeft': case 'ArrowRight': {
      const turn = e.key === 'ArrowLeft' ? -angle : angle;
      if (drag?.kind === 'squeeze' || followingCloth) view.yaw -= turn;
      else { motion.yawT += turn; soft.wake(); }
      break;
    }
    case 'ArrowUp': view.pitch = Math.min(followingCloth ? 1.4 : .58, view.pitch + .06); break;
    case 'ArrowDown': view.pitch = Math.max(minViewPitch(), view.pitch - .06); break;
    case '+': case '=': autoFrameCloth = false; view.dist = Math.max(followingCloth ? .34 : .42, view.dist / 1.12); break;
    case '-': autoFrameCloth = false; view.dist = Math.min(zoomLimit(), view.dist * 1.12); break;
    case '0': preset('home'); break;
    default: return;
  }
  e.preventDefault(); repositionCamera();
}
addEventListener('keydown', onKeys);
addEventListener('keyup', e => { if (e.code === 'KeyG' && drag?.keyboard) cancelDrag(); });
canvas.addEventListener('blur', () => { if (drag?.keyboard) cancelDrag(); });
document.getElementById('dress').onclick = () => { cancelDrag(); dressBra(); writeSkin('wide'); };
for (const b of document.querySelectorAll('[data-tab]')) b.onclick = () => {
  document.getElementById('braPairing').hidden=b.dataset.tab==='lowerWear';
  for (const item of document.querySelectorAll('[data-tab]')) {
    const active = item === b;
    item.setAttribute('aria-pressed', active); document.getElementById(item.dataset.tab).hidden = !active;
  }
};
const smallScreen = matchMedia('(max-width:720px)'), panel = document.getElementById('panel'), panelToggle = document.getElementById('panelToggle'), closePanel = document.getElementById('closePanel');
function togglePanel(open) {
  panel.hidden = !open; document.body.classList.toggle('panel-closed', !open); panelToggle.setAttribute('aria-expanded', open);
}
togglePanel(!smallScreen.matches);
smallScreen.addEventListener('change', () => togglePanel(!smallScreen.matches));
panelToggle.onclick = () => { togglePanel(true); closePanel.focus(); };
closePanel.onclick = () => { togglePanel(false); panelToggle.focus(); };
panel.addEventListener('keydown', e => { if (e.key === 'Escape') closePanel.click(); });
for (const b of document.querySelectorAll('[data-view]')) b.onclick = () => preset(b.dataset.view);
const sideLight = document.getElementById('sideLight');
sideLight.onclick = () => {
  const side = sideLight.getAttribute('aria-pressed') === 'false'; sideLight.setAttribute('aria-pressed', side);
  key.position.set(side ? -1.42 : -.85, key.target.position.y+(side ? .37 : 1.07), side ? .20 : .95);
  fill.intensity = side ? .34 : .65; rim.intensity = side ? 1.65 : 1.35; renderer.shadowMap.needsUpdate = true; invalidate();
};
for (const id of ['surfaceMode','strainMode']) document.getElementById(id).onclick = () => {
  showStrain = id === 'strainMode';
  document.getElementById('surfaceMode').setAttribute('aria-pressed', !showStrain);
  document.getElementById('strainMode').setAttribute('aria-pressed', showStrain);
  document.getElementById('legend').hidden = !showStrain;
  skinMat.userData.uShowStrain.value = Number(showStrain); braView.setStrainVisible(showStrain);
  for (const layer of legwear.values()) layer.setStrainVisible(showStrain);
  // In inspection mode the glove is translucent; depth and AO belong to the visible tissue underneath.
  (showStrain ? scene : surfaces).add(handView.group);
  if (drag?.kind === 'squeeze') {
    const p = drag.command;
    poseGrip(p.x, p.y, p.z, p.w);
  }
  if (showStrain) updateSkinStrain();
  invalidate();
};

await setSkinTone(skinMat, params.skin); skinMat.userData.uniforms.uAreola.value.set(params.areolaColor);
resize(); syncUI(); regenerate(); requestAnimationFrame(frame);
window.__lab = { legwear, get humanData() { return H; }, async shot() { composer.render(); const b = await (await fetch(canvas.toDataURL('image/png'))).blob(); await fetch('/__shot', { method: 'POST', body: b }); return b.size; }, tick(n = 30, dt = 1 / 60) { for (let i = 0; i < n; i++) update(dt); renderer.shadowMap.needsUpdate = true; composer.render(); fullUpload = false; }, bench(n = 10) { const gl = renderer.getContext(), px = new Uint8Array(4); const t0 = performance.now(); for (let i = 0; i < n; i++) { composer.render(); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); } return (performance.now() - t0) / n; }, perf, gtao, renderer, get braMesh() { return braMesh; }, camera, ray, THREE, pickAt(x, y) { setRay({ clientX: x, clientY: y }); const p = pick(); return p && { kind: p.kind, layer:p.layer?.asset.id, d: p.hit.distance }; }, all(x, y) { setRay({ clientX: x, clientY: y }); proxy.visible = true; const a = ray.intersectObject(proxy, false).map(h => h.distance); proxy.visible = false; braMesh.geometry.computeBoundingSphere(); return { skin: a.slice(0, 3), bra: ray.intersectObject(braMesh, false).map(h => h.distance).slice(0, 3) }; }, params, get soft() { return soft; }, get bra() { return bra; }, motion };
