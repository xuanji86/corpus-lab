// The figure: parameters, body, soft tissue, upper garment and lower wear, and everything drawn from them
// (skin buffers, nipple relief, strain and flush colouring). Owns all of that mutable state.
// Other modules read the exported bindings (live, read-only from outside) and change things only through
// the exported operations. Never touches the DOM; panel-visible changes go out through notify().
import * as THREE from 'three';
import { US_CUPS, bandInches, cupIndexFromInches } from '../cup-size.js';
import { loadHuman, loadBodyStyle, withBand, buildBody, accumulateNormals, SHAPES, CUPS, FLOOR_Y, reach, smooth } from '../human.js';
import { Legwear } from '../legwear.js';
import { setHosieryLook } from '../hosiery-material.js';
import { fitCupPressure } from '../cup-pressure.js';
import { applyRows } from '../subdiv.js';
import { nippleParams, nippleHeight, rng } from '../paint.js';
import { Soft, projectFingerPads } from '../soft.js';
import { Bra, RadiusMap } from '../bra.js';
import { makeSkinMaterial, setSkinTone } from '../skin.js';
import { BraView } from '../braView.js';
import { measureStrain } from '../strain.js';
import { softboxShadow } from '../studio-shadow.js';
import { Reflex } from './reflex.js';
import { renderer, scene, surfaces, key, body, renderTarget, invalidate, notify, fitStageTo } from './stage.js';

export const params = { ...SHAPES.teardrop, size: CUPS.D, band:36, soft: .55, nipple: 'protrude', areola: .45, nippleSize: .5, areolaColor: '#c07c74', skin: '#e0b293', bra: '#23494d', shape: 'teardrop' };

// ---- geometry -------------------------------------------------------------
// H: the MakeHuman-derived body. Level 1 is simulated (soft.*), level 3 is drawn.
export let rawBody=await loadHuman();
export let H=withBand(rawBody,params.band);
fitStageTo(H);
params.garment = H.garment.id;
params.bodyStyle = H.styleId;
params.braCup = 'D';
params.braBand=36;
params.autoBraSize=true;
export const legwear = new Map();
export const lowerSelection = { briefs:'sport-briefs', hosiery:'sheer-stockings', belt:null };
export const lowerDyes = new Map([['sport-briefs','#23494d'],['sheer-stockings','#22252a']]);
let hoseDensity=.65;
export const hoseLook = { pattern:'none', gloss:.5 };
const sheerLayers = new THREE.Group();
sheerLayers.matrixAutoUpdate = false; scene.add(sheerLayers);
export let human, soft, bra;
const rmap = new RadiusMap();
let mapReady = false;
const TAU = Math.PI * 2;

export const skinMat = makeSkinMaterial(); softboxShadow(key, skinMat);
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
export const proxy = new THREE.Mesh(proxyGeo, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide })); proxy.visible = false; body.add(proxy);

const braMat = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }); // picking only
export let braMesh = null, braView = null; // braMesh: the bare cloth, used for picking; braView: what is drawn

// which refined vertices a simulated displacement can reach (fixed by the mesh)
const dyn1 = Uint8Array.from(H.mob1, v => v > 0 ? 1 : 0), dyn2 = reach(H.S2, dyn1), dyn3 = reach(H.S3, dyn2.mask);
const d2 = new Float32Array(3 * H.n2), d3 = new Float32Array(3 * H.n3), P3 = new Float32Array(3 * H.n3), N3 = new Float32Array(3 * H.n3);
const all3 = Uint32Array.from({ length: H.n3 }, (_, i) => i), side3 = Int8Array.from({ length: H.n3 }, (_, i) => H.base3[3 * i] >= 0 ? 1 : -1);
const wide = { verts: H.wide3.list, faces: null }; // what a rebuild can change
const flush1 = new Float32Array(H.n1), flush2 = new Float32Array(H.n2), flush3 = new Float32Array(H.n3); let flushing = 0; // redness left by handling
const strain1 = new Float32Array(H.n1), strain2 = new Float32Array(H.n2), strain3 = new Float32Array(H.n3);
let restLengths, strainRestDirty = true;
let live, relief, fullUpload = false; // live: { verts, faces } that change after a rebuild; relief: nipple/areola offsets
const supDisplay = [1, 1]; // the support actually drawn, easing toward bra.support
export let showStrain = false;

// Called per frame for the skin under a moving cuff: one shared mark array, cleared by the faces it marked.
let faceMark = new Uint8Array(0);
function facesOf(verts) {
  if (faceMark.length !== H.faces3.length) faceMark = new Uint8Array(H.faces3.length);
  const mark = faceMark, l = [];
  for (const v of verts) for (let q = H.vf3.start[v]; q < H.vf3.start[v + 1]; q++) { const f = H.vf3.list[q]; if (!mark[f]) { mark[f] = 1; l.push(f); } }
  for (const f of l) mark[f] = 0;
  return Uint32Array.from(l);
}

export function regenerate(newBody = false, preserveLower=false) {
  const first = newBody || !human;
  notify('rebuild');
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
  notify('sizing');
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

// Parameter changes are collected and rebuilt once, at the start of the next frame.
let rebuildQueued = false;
export function rebuildIfQueued() { if (rebuildQueued) { rebuildQueued = false; regenerate(); } }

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
  if (layer.hose) setHosieryLook(layer, hoseLook);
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
// After a render has uploaded the skin buffers, later writes upload only their own ranges again.
export function markUploaded() { fullUpload = false; }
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

// Rebuild the upper body after its rib cage (band) or style changed. The caller reframes the camera.
function fitUpperBody(keepLower) {
  notify('release');H=withBand(rawBody,params.band); params.bodyStyle=rawBody.styleId;
  flush1.fill(0); skinGeo.attributes.aFlush.array.fill(0); skinGeo.attributes.aFlush.needsUpdate=true; flushing=0;
  regenerate(true,keepLower);
}

function dressBra() {
  notify('redress');
  human.sup=human.freeSupport;
  bra = new Bra(H,human,H.garments[params.garment],CUPS[params.braCup],params.braBand===params.band?H:withBand(rawBody,params.braBand,{pattern:true})); mapReady = false; renderer.shadowMap.needsUpdate = true;
  applyGarmentSupport();
  soft.setSupport(1, 1, true); supDisplay[0] = supDisplay[1] = 1; soft.place(body.matrixWorld);
  bra.dress(body.matrixWorld, soft);
  if(bra.support[0]!==1 || bra.support[1]!==1) {
    [supDisplay[0],supDisplay[1]]=bra.support;
    soft.setSupport(...bra.support,true);soft.place(body.matrixWorld);
  }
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
  notify('dressed');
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
export function touchSkin(i, amount) { flush1[i] = Math.min(1, flush1[i] + amount); flushing = 1; }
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
// motion: the turn, bounce and sideways jolt. reflex: the lean of a standing body pulled by the hand
// (fed from `held` below; reflex.enabled = false holds the body still under a pull).
export const motion = { yaw: 0, yawV: 0, yawT: 0, y: 0, yV: 0, x: 0, xV: 0 };
export const reflex = new Reflex();
const leanPivot = new THREE.Vector3();
function updateBody(dt) {
  const k = 70, c = 2 * Math.sqrt(k) * .62;
  motion.yawV += ((motion.yawT - motion.yaw) * k - motion.yawV * c) * dt; motion.yaw += motion.yawV * dt;
  motion.yV += (-motion.y * 160 - motion.yV * 9) * dt; motion.y += motion.yV * dt;
  if (H.fullBody && motion.y < 0) { motion.y = 0; motion.yV = 0; }
  motion.xV += (-motion.x * 120 - motion.xV * 10) * dt; motion.x += motion.xV * dt;
  if (held?.tension > 0) reflex.pull(held.at, held.dir, held.tension);
  reflex.step(dt);
  // The sway (body-local, at hip height) leans the body about where it stands, so the feet stay put:
  // roll and pitch about the floor (a torso: the plinth top), under the turn (Euler order YXZ).
  const pivot = H.fullBody ? H.floorY : FLOOR_Y, lever = Math.max(.3, H.pelvisY - pivot);
  body.rotation.set(reflex.sway.z.v / lever, motion.yaw + reflex.twist.v, -reflex.sway.x.v / lever, 'YXZ');
  leanPivot.set(0, pivot, 0).applyEuler(body.rotation);
  body.position.set(motion.x, motion.y + pivot - leanPivot.y, -leanPivot.z); body.position.x -= leanPivot.x;
  body.updateMatrixWorld();
  sheerLayers.matrix.copy(body.matrixWorld); sheerLayers.matrixWorldNeedsUpdate = true;
  return Math.abs(motion.yawV) + Math.abs(motion.yV) + Math.abs(motion.xV) > 1e-3 || reflex.moving;
}

// ---- what the hand pulls on ------------------------------------------------------
// Measured after every fixed step from the held material (never written back): null, or
//   { kind: 'legwear' | 'bra' | 'skin', material: 'nylon' | 'cotton' | 'lace' | 'skin', tension: 0..1, at, dir, hand }
// in body-local coordinates: at, where the held material is led to; dir, the pull direction; hand, where the pointer
// itself is (beyond at once the material stops following). Read by the reflex and by sound.
//   legwear: the pinned patch's lag behind the hand (elastic load), or half its share of the stretch limit,
//            whichever is larger; a detached garment carries no load.
//   bra:     the grip's travel from where it took the cloth, while any of it is still on the body.
//   skin:    how near the pinched skin is to taut (soft.draw).
export let held = null;
const heldState = { kind: '', material: '', tension: 0, at: new THREE.Vector3(), dir: new THREE.Vector3(), hand: new THREE.Vector3() };
const toBody = new THREE.Matrix4(), gripFrom = new THREE.Vector3();
function measureHeld() {
  held = null;
  toBody.copy(body.matrixWorld).invert();
  const h = heldState, at = h.at, dir = h.dir;
  for (const layer of legwear.values()) {
    if (!layer.gripped || !layer.mesh.visible || layer.grabVertex < 0) continue;
    const o = 3 * layer.grabVertex, free = layer.state === 'detached';
    h.kind = 'legwear'; h.material = layer.hose ? 'nylon' : layer.lace ? 'lace' : 'cotton';
    h.hand.fromArray(layer.grabStart, o).add(layer.rawDrag);
    if (free) { at.fromArray(layer.pos, o); dir.set(0, 0, 0); h.tension = 0; }
    else {
      at.fromArray(layer.grabStart, o).add(layer.hand); dir.copy(layer.hand);
      let lag = 0, weight = 0;
      for (const i of layer.active) {
        const f = layer.falloff[i]; if (f < .17) continue;
        const k = 3 * i;
        lag += f * Math.hypot(layer.grabStart[k] + layer.hand.x - layer.pos[k], layer.grabStart[k + 1] + layer.hand.y - layer.pos[k + 1], layer.grabStart[k + 2] + layer.hand.z - layer.pos[k + 2]);
        weight += f;
      }
      h.tension = Math.min(1, Math.max(lag / (weight || 1) / .042, .5 * layer.hand.length() / (layer.hose ? .095 : .125)));
    }
    at.applyMatrix4(layer.mesh.matrixWorld).applyMatrix4(toBody); h.hand.applyMatrix4(layer.mesh.matrixWorld).applyMatrix4(toBody);
    dir.transformDirection(layer.mesh.matrixWorld).transformDirection(toBody);
    held = h; return;
  }
  const pins = bra.pins ?? (soft.pins && !soft.squeeze ? soft.pins : null);
  if (!pins) return;
  // where the firmly held pins are and where they were taken
  let weight = 0; at.set(0, 0, 0); gripFrom.set(0, 0, 0);
  for (const p of pins) {
    const f = pins === bra.pins ? (p.f > .5 ? p.f : 0) : p.f;
    at.x += f * p.x; at.y += f * p.y; at.z += f * p.z; gripFrom.x += f * p.x0; gripFrom.y += f * p.y0; gripFrom.z += f * p.z0; weight += f;
  }
  if (!weight) return;
  at.multiplyScalar(1 / weight); gripFrom.multiplyScalar(1 / weight);
  dir.subVectors(at, gripFrom); const travel = dir.length();
  if (pins === bra.pins) { h.kind = 'bra'; h.material = bra.G.alphaMode === 'lace' ? 'lace' : 'cotton'; h.tension = bra.state === 'off' ? 0 : Math.min(1, travel / .06); }
  else { h.kind = 'skin'; h.material = 'skin'; h.tension = soft.hand?.taut ?? 0; }
  at.applyMatrix4(toBody); h.hand.copy(at); dir.transformDirection(toBody);
  if (!travel) dir.set(0, 0, 0);
  held = h;
}
// Dragging empty space turns the body toward an absolute yaw; the jolt sways it sideways.
export function turnBodyTo(yaw) {
  motion.xV += THREE.MathUtils.clamp(yaw - motion.yawT, -.45,.45) * .25;
  motion.yawT = yaw;
}
export function turnBodyBy(angle) { motion.yawT += angle; soft.wake(); }
// Stop turning where the body is now; returns that yaw.
export function holdTurn() { motion.yawT = motion.yaw; motion.yawV = 0; return motion.yaw; }
export function bounce() { motion.yV += .55; soft.wake(); }
export function wakeSoft() { if (soft) soft.wake(); }

// ---- fixed-step simulation (sequenced by loop.js) ------------------------
// What the fixed steps of the current frame changed. Written here only; read by loop.js.
export const changes = { skin: false, cloth: false, lower: false };
export function beginFrame() { changes.skin = changes.cloth = changes.lower = false; }
// Body motion and the eased garment support. Returns whether the body is moving.
export function stepBody(STEP) {
  const moving = updateBody(STEP);
  if (moving) soft.wake(1);
  const target = bra.support, rate = 11 - 5 * Math.min(1.2, params.size);
  for (let s = 0; s < 2; s++) supDisplay[s] += (target[s] - supDisplay[s]) * (1-Math.exp(-STEP*rate));
  if (soft.setSupport(supDisplay[0], supDisplay[1])) { strainRestDirty = true; changes.skin = true; }
  return moving;
}
// Lower wear, tissue and upper garment, after the hand's forces for this step were applied.
// onLayerState(layer) runs when a lower-wear layer changes state (torn, detached, ...).
export function stepCloth(STEP, moving, onLayerState) {
  for (const layer of legwear.values()) {
    const state=layer.state;
    if(layer.step(STEP)) changes.lower=true;
    if(state!==layer.state) {
      if(layer.state==='detached') (layer.asset.alphaMode ? scene : surfaces).attach(layer.mesh);
      onLayerState(layer);
    }
  }
  if (moving || soft.awake > 0 || bra.pins) bra.wake(.5);
  const stepped = soft.step(STEP, body.matrixWorld);
  if (stepped) { changes.skin = true; mapReady = false; }
  if (bra.awake > 0 || bra.pins) {
    if (bra.state !== 'on' && !mapReady) { rmap.build(soft.local, H.n1); mapReady = true; }
    bra.step(STEP, body.matrixWorld, soft, rmap); changes.cloth = true;
  }
  measureHeld();
}
// Write what the steps changed into the drawn buffers. Returns whether the flush was fading this frame.
export function finishFrame(elapsed) {
  const fitLayers = changes.skin && changes.cloth && soft.squeeze && bra.state !== 'off';
  if (changes.skin) { writeSkin('live', fitLayers); proxyGeo.attributes.position.needsUpdate = true; }
  if(changes.lower) for(const layer of legwear.values()){syncHosePressure(layer);layer.update();}
  const hosiery=legwear.get(lowerSelection.hosiery);
  if(hosiery?.pantyhose && hosiery.fitOver(legwear.get(lowerSelection.briefs)??null,legwear.get(lowerSelection.belt)??null))changes.lower=true;
  const wasFlushing = flushing;
  if (flushing) updateFlush(elapsed);
  if (changes.cloth) {
    braMesh.geometry.attributes.position.needsUpdate = true;
    braMesh.geometry.setDrawRange(0, bra.seamOpen ? bra.index.length - bra.seamIndexCount : bra.index.length);
    if (!fitLayers) braView.update(soft.squeeze, body.matrixWorld, P3, N3);
  }
  return wasFlushing;
}

// ---- sizing ----------------------------------------------------------------
export function measuredBraSize() {
  const m=human.measurements,band=bandInches(m.underbustCm);
  return {band,cup:US_CUPS[cupIndexFromInches(m.bustCm/2.54-band)]};
}
function matchBraToBody() {
  if(!params.autoBraSize)return false;
  const {band,cup}=measuredBraSize();
  if(!band || !cup || (band===params.braBand && cup===params.braCup))return false;
  params.braBand=band;params.braCup=cup;return true;
}

// ---- operations --------------------------------------------------------------
// A shape slider, the cup size or the nipple style. Softness applies at once; the rest rebuild next frame.
export function setParam(k, value) {
  params[k] = value;
  if (Object.hasOwn(SHAPES.teardrop, k)) params.shape = null;
  if (k === 'soft') { soft.setSoftness(params.soft); soft.wake(); }
  else rebuildQueued = true;
}
export function setShape(name) { Object.assign(params, SHAPES[name]); params.shape = name; rebuildQueued = true; }
// Body band (rib cage) and body style rebuild the upper body at once.
export function setBand(band) { params.band = band; fitUpperBody(true); }
export const loadStyle = id => loadBodyStyle(rawBody, id);
export function useStyle(next) { rawBody = next; fitUpperBody(false); }

export function setGarment(id) {
  if (params.garment === id && bra.state === 'on') return;
  notify('release'); params.garment = id; params.bra = 'print';
  dressBra(); writeSkin('wide');
}
export function setBraBand(band) {
  params.autoBraSize=false;
  if(band===params.braBand && bra.state==='on')return;
  notify('release');params.braBand=band;dressBra();writeSkin('wide');notify('sizing');
}
export function setBraCup(cup) {
  params.autoBraSize=false;
  if(params.braCup===cup && bra.state==='on')return;
  notify('release');params.braCup=cup;dressBra();writeSkin('wide');
  notify('sizing');
}
export function setAutoBraSize(on) {
  params.autoBraSize=on;
  if(matchBraToBody() && bra.state!=='off'){notify('release');dressBra();writeSkin('wide');}
}
// Put the upper garment back on.
export function redress() { notify('release'); dressBra(); writeSkin('wide'); }

// Choose a lower-wear item for one category (id 'none' takes it off). Choosing the worn item restores it.
export function chooseLower(kind, id) {
  notify('release');
  const old=legwear.get(lowerSelection[kind]);
  if(old) {
    redressLower(old);
    if(id===lowerSelection[kind]) { syncHosePressure(old); old.update(); notify('lower'); invalidate(); return; }
    old.mesh.visible=false; syncHosePressure(old);
  }
  lowerSelection[kind]=id==='none' ? null : id;
  if (lowerSelection[kind]) fitLower(id);
  notify('lower'); invalidate();
}
export function setHoseDensity(value) {
  hoseDensity=value;
  for (const layer of legwear.values()) if (layer.hose) layer.setOpacity(hoseDensity);
  invalidate();
}
// key: 'pattern' (a HOSE_PATTERNS id) or 'gloss' (0..1).
export function setHoseLook(key, value) {
  hoseLook[key]=value;
  for (const layer of legwear.values()) if (layer.hose) setHosieryLook(layer, hoseLook);
  invalidate();
}
// key: 'skin', 'areolaColor', 'bra', or a lower-wear category ('briefs', 'hosiery', 'belt').
export function setColor(key, c) {
  if (Object.hasOwn(lowerSelection,key)) {
    const id=lowerSelection[key];
    if (id) { lowerDyes.set(id,c); legwear.get(id)?.setColor(c); }
    invalidate(); return;
  }
  params[key] = c;
  if (key === 'bra') braView?.setColor(c);
  else if (key === 'skin') setSkinTone(skinMat, c).then(invalidate);
  else skinMat.userData.uniforms.uAreola.value.set(c);
  invalidate();
}
export async function prepareSkin() { await setSkinTone(skinMat, params.skin); skinMat.userData.uniforms.uAreola.value.set(params.areolaColor); }

// Strain colouring on skin, garment and lower wear. refreshStrain recolours the skin for the current pose.
export function setStrainVisible(on) {
  showStrain = on;
  skinMat.userData.uShowStrain.value = Number(showStrain); braView.setStrainVisible(showStrain);
  for (const layer of legwear.values()) layer.setStrainVisible(showStrain);
}
export function refreshStrain() { if (showStrain) updateSkinStrain(); }
