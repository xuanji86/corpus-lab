// The figure: parameters, body, soft tissue, upper garment and lower wear, and everything drawn from them
// (skin buffers, nipple relief, strain and flush colouring). Owns all of that mutable state.
// Other modules read the exported bindings (live, read-only from outside) and change things only through
// the exported operations. Never touches the DOM; panel-visible changes go out through notify().
import * as THREE from 'three';
import { US_CUPS, bandInches, cupIndexFromInches } from '../cup-size.js';
import { lipsOpen, hiddenSkin, loadHuman, loadBodyStyle, withBand, withLegs, withStance, withLegPose, withArms, restOf, styleOf, layArms, armAngles0, SHAPE_KEYS, buildBody, lowerBody, lowerInputs, packedFaces, accumulateNormals, reactionOffsets, SHAPES, CUPS, FLOOR_Y, reach, smooth } from '../human.js';
import { Reach, armsAside } from '../reach.js';
import { Legs, LEG_KEYS as LEG_ANGLES, legFrames, turnBetween, footLoads } from '../legs.js';
import { ARM_KEYS, HANGING, limitArm } from '../pose.js';
import { Legwear } from '../legwear.js';
import { cutHosiery, footCut } from '../hosiery-cuts.js';
import { legOpenings, restorePressure } from '../hosiery-pressure.js';
import { setHosieryLook } from '../hosiery-material.js';
import { fitCupPressure } from '../cup-pressure.js';
import { applyRows, levelIndex } from '../subdiv.js';
import { nippleParams, nippleHeight, rng } from '../paint.js';
import { Soft, projectFingerPads } from '../soft.js';
import { Bra, RadiusMap, followLegs } from '../bra.js';
import { makeSkinMaterial, setSkinBody, setSkinTone, forearmFibres } from '../skin.js';
import { BraView } from '../braView.js';
import { measureStrain, hipStrain } from '../strain.js';
import { closeLips, lipOpen } from '../lips.js';
import { softboxShadow } from '../studio-shadow.js';
import { Reflex } from './reflex.js';
import { pressureWeights } from './support-worker.js';
import { renderer, scene, surfaces, key, body, camera, renderTarget, invalidate, notify, fitStageTo, groundContacts, placeSeat, headRest, diffusion } from './stage.js';

export const params = { ...SHAPES.teardrop, size: CUPS.D, band:32, soft: .55, nipple: 'protrude', areola: .45, nippleSize: .5, areolaColor: '#c07c74', skin: '#e0b293', bra: '#23494d', shape: 'teardrop' };

// ---- geometry -------------------------------------------------------------
// H: the MakeHuman-derived body. Level 1 is simulated (soft.*), level 3 is drawn.
export let rawBody=await loadHuman();
// 'natural' or one of the body's stances (human.js: withStance; the first, 'sway', is the default); ?stance=<id> opens in it
export const stanceIds=['natural',...Object.keys(rawBody.stances)];
{ const asked=new URLSearchParams(location.search).get('stance'); params.stance=stanceIds.includes(asked)?asked:stanceIds[1]??'natural'; }
// 'down' (the arms hang, the default) or one of the body's arm poses (human.js: withArms), over any stance; ?arms=<id> opens in it
export const armIds=['down',...Object.keys(rawBody.armPoses)];
// ?arms= one of armIds, or each arm's angles as JSON ({"L":{"off":150,"bend":20}}: an angle not given is the hanging arm's,
// an arm not given hangs; human.js withArms brings them inside the limits)
{ const asked=new URLSearchParams(location.search).get('arms'), arm=v=>v&&typeof v==='object'?{...HANGING,...Object.fromEntries(ARM_KEYS.filter(k=>Number.isFinite(v[k])).map(k=>[k,v[k]]))}:null;
  let json=null; try { json=JSON.parse(asked); } catch { /* a preset's id, or nothing */ }
  params.arms=armIds.includes(asked)?asked:json?.L||json?.R?{L:arm(json.L),R:arm(json.R)}:'down'; }
export let H=withArms(withStance(withBand(rawBody,params.band),params.stance),params.arms);
fitStageTo(H);
params.garment = H.garment.id;
params.bodyStyle = H.styleId;
params.braCup = 'D';
params.braBand=32;
params.autoBraSize=true;
params.legs = Object.fromEntries(SHAPE_KEYS.map(k => [k, 0])); // lower-body and waist sliders, -1..1 (human.js: withLegs)
export const legwear = new Map();
export const lowerSelection = { briefs:'sport-briefs', hosiery:'sheer-stockings', belt:null };
export const lowerDyes = new Map([['sport-briefs','#23494d'],['sheer-stockings','#22252a']]);
export let hoseDenier=20;
export const hoseLook = { pattern:'none', gloss:.5, welt:'wide', toe:'standard' };
const sheerLayers = new THREE.Group();
sheerLayers.matrixAutoUpdate = false; scene.add(sheerLayers);
export let human, soft, bra;
// low: the soft tissue of the buttocks, hips and upper thighs (human.js: lowerBody), null on a body without
// lower-body sliders. It is drawn like the pull reaction, as offsets on the rest skin (writeReaction).
export let low = null;
const LOW_SOFTNESS = .5; // the breast softness slider is the breasts' own
const rmap = new RadiusMap();
let mapReady = false;
const TAU = Math.PI * 2;

export const skinMat = makeSkinMaterial(); softboxShadow(key, skinMat);
const hipField = new Float32Array(8), noLoad = new Float32Array(8);
skinMat.userData.uShowStrain.hips = { value: hipField };
const skinGeo = new THREE.BufferGeometry(), NR = H.render.src.length;
skinGeo.setIndex(new THREE.BufferAttribute(H.render.index, 1));
const skinIndices=[skinGeo.index];
export function movingDetail(level) {
  const lod=level<2?0:level-1;
  skinIndices[lod] ??= new THREE.BufferAttribute(levelIndex(lod===1?H.S2:H.S1,H),1);
  skinGeo.setIndex(skinIndices[lod]);
  diffusion.value=level<2?.74:0;
  renderer.shadowMap.needsUpdate=true;
}
diffusion.value=.74;
skinGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(3 * NR), 3).setUsage(THREE.DynamicDrawUsage));
skinGeo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(3 * NR), 3).setUsage(THREE.DynamicDrawUsage));
skinGeo.setAttribute('aFlush', new THREE.BufferAttribute(new Float32Array(NR), 1).setUsage(THREE.DynamicDrawUsage));
skinGeo.setAttribute('aShut', new THREE.BufferAttribute(new Float32Array(NR), 1).setUsage(THREE.DynamicDrawUsage));
skinGeo.setAttribute('aStrain', new THREE.BufferAttribute(new Float32Array(NR), 1).setUsage(THREE.DynamicDrawUsage));
skinGeo.setAttribute('uv', new THREE.BufferAttribute(H.render.uv, 2));
skinGeo.setAttribute('aMask', new THREE.BufferAttribute(new Float32Array(2 * NR), 2));
setSkinBody(skinMat, skinGeo, restOf(H)); // the skin's detail hangs on the natural rest, whatever the stance
const skin = new THREE.Mesh(skinGeo, skinMat); skin.castShadow = skin.receiveShadow = true; skin.frustumCulled = false; body.add(skin);
let fibres;
const armCentre=new THREE.Vector3();
scene.onBeforeRender=()=>{
  groundContacts(H,skin);
  const uniforms=skinMat.userData.uniforms;
  let fade=0;
  if (uniforms.uStudio.value && uniforms.uDetail.value && skin.geometry===skinGeo && skinGeo.index===skinIndices[0]) {
    const distance=camera.position.distanceTo(armCentre.set(0,.06,0).applyMatrix4(body.matrixWorld));
    fade=(1-smooth(.72,1.55,distance))*(1-.45*uniforms.uActivity.value);
  }
  if (fade>0 && !fibres) {
    fibres=forearmFibres(skinGeo);
    sheerLayers.add(fibres.mesh);
  }
  fibres?.update(fade);
};
const proxyGeo = new THREE.BufferGeometry();
proxyGeo.setIndex(H.faces1.flatMap(f => [f[0], f[1], f[2], f[0], f[2], f[3]])); // Arms occlude the cloth even though they cannot be grabbed.
proxyGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, .2, 0), .6);
export const proxy = new THREE.Mesh(proxyGeo, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide })); proxy.visible = false; body.add(proxy);

const braMat = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }); // picking only
export let braMesh = null, braView = null; // braMesh: the bare cloth, used for picking; braView: what is drawn

// which refined vertices a simulated displacement can reach (fixed by the mesh)
const dyn1 = Uint8Array.from(H.mob1, v => v > 0 ? 1 : 0), dyn2 = reach(H.S2, dyn1), dyn3 = reach(H.S3, dyn2.mask);
const d2 = new Float32Array(3 * H.n2), d3 = new Float32Array(3 * H.n3), P3 = new Float32Array(3 * H.n3), N3 = new Float32Array(3 * H.n3);
const all3 = Uint32Array.from({ length: H.n3 }, (_, i) => i), side3 = Int8Array.from({ length: H.n3 }, (_, i) => restOf(H).base3[3 * i] >= 0 ? 1 : -1);
const wide = { verts: H.wide3.list, faces: null }; // what a rebuild can change
const flush1 = new Float32Array(H.n1), flush2 = new Float32Array(H.n2), flush3 = new Float32Array(H.n3); let flushing = 0; // redness left by handling
const strain1 = new Float32Array(H.n1), strain2 = new Float32Array(H.n2), strain3 = new Float32Array(H.n3);
let restLengths, strainRestDirty = true;
let live, relief, fullUpload = false; // live: { verts, faces } that change after a rebuild; relief: nipple/areola offsets
const supDisplay = [1, 1]; // the support actually drawn, easing toward bra.support
export let showStrain = false;
// the labia (drawLips below). pull: how far a hand holds each side open (0..1, [left, right]), easing toward goal;
// shown: what is drawn
const lips = { pull: [0, 0], goal: [0, 0], shown: [0, 0], shaded: [-1, -1], shadedOn: null, wasLive: false, flat: 0 };
const lipsLive = () => lips.pull[0] > 0 || lips.pull[1] > 0 || lips.goal[0] > 0 || lips.goal[1] > 0;
export const look={hair:'short',expression:'neutral',head:false,studio:true,follow:true};
let head, loadingHead;
export const headVisible=()=>!!head?.group.visible;
export function gaze() { if (headVisible()) head.gaze(camera,look.follow); }
export function headBounds() {
  head.group.updateMatrixWorld(true);
  return new THREE.Box3().setFromObject(head.group,true);
}
function supportHead() {
  if (headVisible() && H.support==='lie') headRest(H,head.group.position.y,headBounds().min.y-H.floorY);
  else headRest(H);
}
export const dressed=()=>bra?.state==='on' && legwear.get(lowerSelection.briefs)?.state==='worn';
function studioLook() {
  const on=dressed() && !showStrain;
  skinMat.userData.uniforms.uStudio.value=Number(on && look.studio);
  if (head && head.group.visible!==(on && look.head)) {
    head.group.visible=on && look.head;
    if(head.group.visible) { head.update(H); gaze(); }
    supportHead();
    renderer.shadowMap.needsUpdate=true;
    notify('portrait'); invalidate();
  }
}
export async function setLook(key,value) {
  look[key]=value;
  if (look.head && !head) {
    loadingHead??=import('../head.js').then(m=>m.createHead(H,body,skinMat));
    try { head=await loadingHead; head.group.visible=false; }
    catch (error) { loadingHead=null; look.head=false; throw error; }
  }
  if(head && look.head) head.setLook(look);
  studioLook();
  gaze();
  if (key==='hair' && headVisible()) { supportHead(); notify('portrait'); }
  renderer.shadowMap.needsUpdate=true; invalidate();
}

// Topology is shared by every style. Keep first-visit order for normal sums.
const faceMark = new Uint8Array(H.faces3.length), faceRows = new Uint32Array(H.faces3.length);
function facesOf(verts) {
  const {start,list}=H.vf3;
  let n=0;
  for (let i=0;i<verts.length;i++) {
    const v=verts[i];
    for (let q=start[v];q<start[v+1];q++) {
      const f=list[q];
      if (!faceMark[f]) { faceMark[f]=1;faceRows[n++]=f; }
    }
  }
  for (let i=0;i<n;i++) faceMark[faceRows[i]]=0;
  return faceRows.slice(0,n);
}
const cornerMark=new Uint8Array(H.n3), cornerRows=new Uint32Array(H.n3);
function cornersOf(faces,mask,also) {
  const flat=packedFaces(H.faces3);
  let n=0;
  for(let i=0;i<faces.length;i++){
    const j=4*faces[i];
    for(let k=j;k<j+4;k++){
      const v=flat[k];
      if(v<0 || cornerMark[v] || (mask && !mask[v] && !also?.[v]))continue;
      cornerMark[v]=1;cornerRows[n++]=v;
    }
  }
  for(let i=0;i<n;i++)cornerMark[cornerRows[i]]=0;
  return cornerRows.slice(0,n);
}

// The two shapes share the current lower body. Copy the unchanged upper
// surface only when the entire modifier footprint stayed fixed, not just the straps.
function reuseUpper(old, previous) {
  for (const i of H.cupVertices0) for (let j=3*i;j<3*i+3;j++)
    if (H.base0[j]!==old.base0[j]) return null;
  const patch=(level, source, rows)=>{
    const out=level.slice();
    for (let i=0;i<rows.length;i++) {
      const k=3*rows[i];
      out[k]=source[k]; out[k+1]=source[k+1]; out[k+2]=source[k+2];
    }
    return out;
  };
  const carry = shape=>({
    p0:patch(H.base0,shape.p0,H.cupVertices0),
    p1:patch(H.base1,shape.p1,H.wide1.list),
    p3:patch(H.base3,shape.p3,H.wide3.list)
  });
  const nat=carry(previous.nat), sup=carry(previous.freeSupport);
  const flat={p1:patch((H.armsDown??H).base1,previous.flat.p1,H.wide1.list)};
  const sim={...previous.sim,restN:nat.p1,restS:sup.p1,base:flat.p1};
  return {...previous,nat,sup,sim,flat};
}

// newBody: H was replaced (a body style, band or leg change); sameUpper: only its legs changed.
// What is worn changes only by the user's own choice (redress, chooseLower, setGarment, a bra size): a rebuild
// fits whatever is worn to the new body and leaves a loose, removed, torn or detached garment as it is.
export function regenerate(newBody = false, sameUpper=false, fittingFrom=null) {
  const first = newBody || !human;
  notify('rebuild');
  invalidate();
  const previous = fittingFrom ? human : null;
  const reused = previous && reuseUpper(fittingFrom,previous);
  human = reused ?? buildBody(H, params,previous); human.freeSupport=human.sup; mapReady = false; renderer.shadowMap.needsUpdate = true;
  coverLips(first ? 'all' : 'wide');
  const { nat, sup } = human, n3 = H.n3;
  if (!wide.faces) wide.faces = facesOf(wide.verts);
  const oldSup = soft ? soft.sup.slice() : [1, 1];
  if (reused) { soft.g=human.sim; soft.obstacle=null; }
  else soft = new Soft(human.sim, params.soft);
  soft.setLean(H.roll ?? 0);
  restLengths = new Float32Array(soft.ea.length); strainRestDirty = true;
  soft.setSupport(oldSup[0], oldSup[1], true);
  // a new body stands where it will be drawn before the tissue is placed on it: a stance that lifts or shifts the
  // figure must not jolt the tissue from where the last one stood
  if (first) { reflex.hipY = (H.landmarks.leftHip.position[1] + H.landmarks.rightHip.position[1]) / 2; standBody(); } else body.updateMatrixWorld();
  soft.place(body.matrixWorld);
  if (first) placeLow();
  proxyGeo.setAttribute('position', new THREE.BufferAttribute(soft.local, 3));
  if (first) proxyGeo.computeBoundingSphere();

  if (!reused) rebuildDetail(nat,sup,n3);
  d3.fill(0);
  const matched=matchBraToBody();
  if(first) bra?.useBody(H);
  if(!bra || bra.state==='on' && (first && !sameUpper || matched)) dressBra();
  else if(bra.state==='off') {
    supDisplay.fill(0);soft.setSupport(0,0,true);soft.place(body.matrixWorld);
  } else {
    if (previous && !matched && bra.state==='on') {
      reusePressure(previous);
    } else {
      bra.fitToBody(human);
      applyGarmentSupport();
    }
    soft.setSupport(oldSup[0],oldSup[1],true); soft.place(body.matrixWorld);
    if(bra.state==='on') { bra.dress(body.matrixWorld,soft); braView.fitted=false; }
  }
  finishRebuild(first);
}

function rebuildDetail(nat,sup,n3) {
  // Relief height, masks and colour around each tip, measured on the natural shape.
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
  live = { verts: Uint32Array.from(lv),mask:lm }; live.faces = facesOf(live.verts);
}

function reusePressure(previous) {
  // Copy only the pressure displacement. A waist change can share the lower
  // edge of the support buffers, so keep the new body's unpressed surface.
  bra.sizingSim=human.sim;
  if (previous.sup !== previous.freeSupport) {
    human.sup={...human.freeSupport};
    for (const [key,list] of [['p1',H.wide1.list],['p3',H.wide3.list]]) {
      const a=previous.freeSupport[key], b=previous.sup[key], out=human.sup[key]=human.freeSupport[key].slice();
      for (const v of list) for (let k=3*v;k<3*v+3;k++) if (b[k]!==a[k]) out[k]+=b[k]-a[k];
    }
    human.sim.restS=human.sup.p1;
  }
}

function finishRebuild(first) {
  writeSkin(first ? 'all' : 'wide');
  if (first) react.rest = null;
  react.wide = null; // (the reshapable skin was just written whole)
  react.stale = true; // the soft tissue (and with it the picking proxy) and possibly the body were replaced
  notify('sizing');
  if (first) {
    // The chosen lower wear is refitted as it is (Legwear.refit), in the order a first build dresses it; the
    // pressure of each comes off the old skin before any presses the new one. What is not chosen is dropped.
    const chosen = Object.values(lowerSelection).filter(id => id && (id===lowerSelection.hosiery || H.lowerGarments[id]));
    for (const [id, layer] of legwear) if (!chosen.includes(id)) { layer.mesh.removeFromParent(); layer.dispose(); legwear.delete(id); }
    for (const layer of legwear.values()) layer.unpress();
    let standing, patch;
    for (const id of chosen) {
      const layer = legwear.get(id);
      if (!layer) { fitLower(id); standing=null; continue; }
      standing=stoodBody(standing,patch);
      layer.refit(H,human.sup,standing);
      patch=syncHosePressure(layer); layer.update();
    }
    if (headVisible()) { head.update(H); gaze(); supportHead(); }
  }
  studioLook();
  lips.shown = lipsStill(); shadeLips(lips.shown);
}

// Parameter changes are collected and rebuilt once, at the start of the next frame.
let rebuildQueued = false, legsQueued = false;
// A lower slider moves the drawn surfaces on their existing bindings. The solver stays
// on its last complete fit until the pointer is released, even for torn clothing.
export let preview = null;
let sliderEnds, warmRequest;
// Compile the position + normal material variants without cloning or drawing a
// second body. Use the same linear render target as the scene pass.
export function warmPreview() {
  if (preview || !dressed()) return;
  const variants=new THREE.Group(), target=renderer.getRenderTarget();
  for (const mesh of [skin,...Array.from(legwear.values(),layer=>layer.mesh)]) {
    if (!mesh.visible) continue;
    const geometry=new THREE.BufferGeometry();
    geometry.attributes=mesh.geometry.attributes;
    geometry.morphTargetsRelative=true;
    geometry.morphAttributes.position=[geometry.attributes.position];
    geometry.morphAttributes.normal=[geometry.attributes.normal];
    variants.add(new THREE.Mesh(geometry,mesh.material));
  }
  try {
    renderer.setRenderTarget(renderTarget);
    renderer.compile(variants,camera,scene);
  } finally {
    renderer.setRenderTarget(target);
  }
}
function sliderCache(key) {
  const {bodyStyle,band,arms,stance,support,legPose,legs}=params;
  const tag=JSON.stringify([key,bodyStyle,band,arms,stance,support,legPose,{...legs,[key]:0}]);
  if (sliderEnds?.tag!==tag) sliderEnds={key,tag,ends:{}};
  return sliderEnds;
}
const surfaceNormals=new WeakMap();
function normalsAt(P) {
  let n=surfaceNormals.get(P);
  if (!n) {
    n=new Float32Array(P.length);
    accumulateNormals(H.faces3,null,P,n,all3);
    surfaceNormals.set(P,n);
  }
  return n;
}
function sliderEnd({key,ends},x) {
  if (!ends[x]) {
    const {base3,legDrop}=x===params.legs[key] && !preview ? H : bodyNow({...params.legs,[key]:x});
    ends[x]={base3,legDrop};
  }
  return ends[x];
}
// Only prepare the focused slider. A change to a different control cancels
// the remaining work. Each idle turn prepares at most one anchor.
export function prepareSlider(key) {
  if (!window.requestIdleCallback || legsQueued || rebuildQueued || preview || !dressed()) return;
  const cache=sliderCache(key);
  if (warmRequest===cache) return;
  warmRequest=cache;
  const first=params.legs[key]<0?-1:1, order=[0,first,-first], base=H;
  function next() {
    if (warmRequest!==cache) return;
    if (sliderEnds!==cache || base!==H || legsQueued || rebuildQueued || legDrag || armDrag || !dressed()) {
      warmRequest=null;return;
    }
    const x=order.shift();
    normalsAt(sliderEnd(cache,x).base3);
    if (order.length) requestIdleCallback(next);
    else warmRequest=null;
  }
  requestIdleCallback(next);
}
export function previewLegs(key,value) {
  if (preview && preview.key!==key) finishPreview();
  if (!preview) {
    rebuildIfQueued();
    notify('release');
    const buffers = [];
    function keep(mesh, source, seeds) {
      buffers.push({mesh,source,seeds,live:mesh.geometry});
    }
    keep(skin,H.render.src);
    for (const g of legwear.values()) if (g.mesh.visible && g.state!=='detached') keep(g.mesh,g.src,g.fineSeed);
    // Only the last edited slider's three anchor surfaces are retained.
    // Garment bindings are always taken from the current, possibly damaged mesh.
    const initial=params.legs[key], {ends}=sliderCache(key);
    if (initial===0 || Math.abs(initial)===1) ends[initial]={base3:H.base3,legDrop:H.legDrop};
    preview={key,buffers,ends,initial};
  }
  params.legs[key]=value;
  preview.dirty=true;
}
export function finishPreview() {
  if (!preview) return;
  legsQueued ||= params.legs[preview.key]!==preview.initial;
  for (const {mesh,live} of preview.buffers) {
    if (mesh.geometry!==live) mesh.geometry.dispose();
    mesh.geometry=live; mesh.morphTargetInfluences=undefined;
  }
  preview=null;
  braView.group.position.set(0,0,0);
  if (headVisible()) head.update(H);
  renderer.shadowMap.needsUpdate=true; invalidate();
}
function drawPreview() {
  // A shape slider has two linear spans. Sample only their endpoints on the
  // current stance and leave the nonlinear contacts to the exact release fit.
  const {key}=preview, value=params.legs[key], t=Math.abs(value), base=H.base3;
  if (value===preview.initial && !preview.sign) { preview.dirty=false; return; }
  const sign=Math.sign(value) || preview.sign || 1, a=sliderEnd(preview,0), b=sliderEnd(preview,sign);
  // One relative morph per span. The solver's own position buffer is never
  // overwritten. Subsequent samples, shadow maps and AO use the GPU weight.
  for (const {mesh,source,seeds,live} of preview.buffers) {
    if (preview.sign!==sign) {
      if (mesh.geometry!==live) mesh.geometry.dispose();
      const geo=mesh.geometry=live.clone(), start=geo.attributes.position.array;
      const delta=new Float32Array(start.length), A=a.base3, B=b.base3;
      // Carry the change of surface orientation across UV seams and garment
      // bindings while retaining the live cuff, seams and pressure normals.
      const normal=geo.attributes.normal.array, turn=new Float32Array(start.length);
      const N=normalsAt(base), NA=normalsAt(A), NB=normalsAt(B);
      for (let i=0;i<source.length;i++) {
        const s=3*(seeds ? seeds[source[i]] : source[i]), o=3*i;
        for(let k=0;k<3;k++){
          start[o+k]+=A[s+k]-base[s+k];
          delta[o+k]=B[s+k]-A[s+k];
          normal[o+k]+=NA[s+k]-N[s+k];
          turn[o+k]=NB[s+k]-NA[s+k];
        }
      }
      geo.morphTargetsRelative=true;
      geo.morphAttributes.position=[new THREE.BufferAttribute(delta,3)];
      geo.morphAttributes.normal=[new THREE.BufferAttribute(turn,3)];
      mesh.morphTargetInfluences=[0];
    }
    mesh.morphTargetInfluences[0]=t;
  }
  preview.sign=sign;
  const drop=THREE.MathUtils.lerp(a.legDrop??0,b.legDrop??0,t);
  if (bra.state==='on') braView.group.position.set(0,(H.legDrop??0)-drop,0).applyQuaternion(body.quaternion);
  if (headVisible()) {
    const v=H.armRig().caps[0].ci;
    skin.getVertexPosition(H.v3r.list[H.v3r.start[v]],head.group.position);
  }
  preview.dirty=false;
  renderer.shadowMap.needsUpdate=true; invalidate();
}
// Pre-fit only after the slider stops. withLegs and withStance cache by all
// controls, and a late worker result belongs only to its original mesh.
function anticipateShape() {
  if (!worker || pendingFit || warmRequest || preview.preparing || params.legPose ||
      params.arms!=='down' || params.legs.flank>0 || !window.requestIdleCallback) return;
  const edit=preview, value=params.legs[edit.key];
  edit.preparing=true;
  requestIdleCallback(()=>{
    if (!worker || pendingFit || preview!==edit || edit.dirty || value!==params.legs[edit.key] || legsQueued || rebuildQueued) return;
    const exact=bodyNow({...params.legs});
    if (exact===H || preparedTissue.has(exact.base1)) return;
    const shape=lowerInputs(exact);
    if (!exact.natural) shape.natural=null;
    try {
      worker.postMessage({shape,base0:exact.base0,base1:exact.base1});
      pendingFit={shape:exact.base1};
    } catch { disableWorker(); }
  });
}
export function rebuildIfQueued() {
  if (preview) {
    if (legsQueued || rebuildQueued) finishPreview();
    else {
      if (preview.dirty) { preview.preparing=false; drawPreview(); }
      else anticipateShape();
      return false;
    }
  }
  if (legsQueued) { const upperChanged=rebuildQueued; legsQueued = rebuildQueued = false; fitLegs(upperChanged); }
  else if (rebuildQueued) { rebuildQueued = false; regenerate(); }
  else return false;
  return true;
}

// The body as it stood before its leg pose, for fitting lower wear (Legwear.fitPattern): the shape and the skin as
// they are now, less the offsets of the pose itself. null without a leg pose.
const stoodOffsets = new WeakMap(); // H → the pose's offsets { D0, D3 }
function stoodBody(previous,patch) {
  if (!H.legPose) return null;
  let D = stoodOffsets.get(H) ?? (H.armsDown && stoodOffsets.get(H.armsDown));
  if (previous) {
    if (!patch) return previous;
    // Only elastic pressure changes the standing surface between layers.
    // Restore the contact patch and sum its normals in full-mesh order.
    const skin=previous.skin.slice(), normals=previous.normals.slice();
    for(const v of patch.verts) for(let j=3*v;j<3*v+3;j++) skin[j]=P3[j]-D.D3[j];
    accumulateNormals(H.faces3,patch.faces.slice().sort(),skin,normals,patch.normalVerts);
    if (hiddenSkin.has(previous.skin)) hiddenSkin.set(skin, hiddenSkin.get(previous.skin)); // (src/lips.js)
    return {...previous,skin,normals};
  }
  if (!D) {
    const from = H.legBase.base0, to = H.base0, rig = H.legRig(), D0 = new Float32Array(3 * H.n0);
    for (const list of [rig.L.list, rig.R.list]) for (let k = 0; k < list.length; k++) { const o = 3 * list[k]; D0[o] = to[o] - from[o]; D0[o + 1] = to[o + 1] - from[o + 1]; D0[o + 2] = to[o + 2] - from[o + 2]; }
    // Only the rows reached by the legs can be nonzero. Level 3 splits
    // those rows between the leg mesh and the shared lower belly.
    const [, l1, l2, l3] = H.reaction.lists;
    const D1 = applyRows(H.S1, D0, new Float32Array(3 * H.n1), 3, l1);
    const D2 = applyRows(H.S2, D1, new Float32Array(3 * H.n2), 3, l2);
    const D3 = applyRows(H.S3, D2, new Float32Array(3 * H.n3), 3, l3);
    applyRows(H.S3, D2, D3, 3, legWide().list);
    stoodOffsets.set(H, D = { D0, D3 });
  }
  const less = (P, d) => { const out = new Float32Array(P.length); for (let i = 0; i < P.length; i++) out[i] = P[i] - d[i]; return out; };
  const skin = less(P3, D.D3), normals = new Float32Array(skin.length), shape = { ...human.sup, p0: less(human.sup.p0, D.D0), p3: less(human.sup.p3, D.D3) };
  // (bare, the labia stood as the standing body has them closed, not as the pose's offsets leave them: src/lips.js. Under
  // briefs they are as modelled in both, and the pose's offsets are all that lies between: coverLips)
  if (H.lipRest && !lips.flat) {
    const B0 = H.legBase.base3, B1 = H.base3;
    for (const v of H.lipRest.list) for (let c = 0; c < 3; c++) { const o = 3 * v + c, d = B1[o] - B0[o]; skin[o] = P3[o] - d; shape.p3[o] = human.sup.p3[o] - d; }
    hiddenSkin.set(skin, H.legBase.lipHidden);
  }
  accumulateNormals(H.faces3, null, skin, normals, all3);
  return { shape, skin, normals, H: H.legBase };
}
function fitLower(id) {
  let layer = legwear.get(id);
  if (layer?.hose && (layer.asset.foot ?? 'closed') !== footCut(hoseLook.toe)) {
    layer.mesh.removeFromParent(); layer.dispose(); legwear.delete(id); layer=null;
  }
  if (!layer) {
    const asset = id===lowerSelection.hosiery ? cutHosiery(H.standard,id,hoseLook.toe) : H.lowerGarments[id];
    layer = new Legwear(asset, human.sup, H, P3, N3, stoodBody()); layer.skinOffset = skinOffset;
    layer.strainUniform.hips = { get value() { return layer.state === 'detached' ? noLoad : hipField; } };
    legwear.set(id, layer);
    (asset.alphaMode ? sheerLayers : body).add(layer.mesh);
    softboxShadow(key, layer.mesh.material);
  }
  layer.setColor(lowerDyes.get(id) ?? 'print'); layer.setStrainVisible(showStrain);
  if (layer.hose) { layer.setDenier(hoseDenier); layer.welt=hoseLook.welt; setHosieryLook(layer, hoseLook); }
  layer.setVisible(true);
  if(layer.hose || layer.briefs){syncHosePressure(layer);layer.update();}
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
// The calf/thigh is normally static. Only upload the bit of skin whose sock cuff or brief leg opening moved.
function syncHosePressure(layer) {
  if(!layer?.hose && !layer?.briefs)return;
  const verts=layer.applyCuffPressure(P3,human.nat.p3);
  if(!verts?.length)return;
  const patch=cornersOf(facesOf(verts)), faces=facesOf(patch);
  accumulateNormals(H.faces3,faces,P3,N3,patch);
  const dst=skinGeo.attributes, mapping=H.v3r;
  let min=Infinity,max=0;
  for(const v of patch)for(let j=mapping.start[v];j<mapping.start[v+1];j++){
    const r=mapping.list[j],k=3*v;
    dst.position.setXYZ(r,P3[k],P3[k+1],P3[k+2]);dst.normal.setXYZ(r,N3[k],N3[k+1],N3[k+2]);
    min=Math.min(min,r);max=Math.max(max,r);
  }
  if(min<=max)for(const a of [dst.position,dst.normal])markSkinRange(a,3*min,3*(max-min+1));
  renderer.shadowMap.needsUpdate=true;invalidate();
  return {verts,normalVerts:patch,faces};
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
function fitUpperBody() {
  notify('release');H=bodyNow(); params.bodyStyle=rawBody.styleId;
  flush1.fill(0); skinGeo.attributes.aFlush.array.fill(0); skinGeo.attributes.aFlush.needsUpdate=true; flushing=0;
  regenerate(true);
}
// The lower body changed shape: the skin, its pull reaction and the lower wear are refitted to it. The
// upper body is the same (or lifted with longer legs): the upper garment refits as for a breast slider. A new arm
// pose moves the shoulders under the straps: a worn upper garment is put on again, as on a new body style.
// The view hears 'reshaped' once the new body is drawn ('reposed' after an arm was let go where it was dragged: the view
// stays where it is).
function bodyNow(legs=params.legs) {
  const stood=withStance(withLegs(withBand(rawBody,params.band),legs),params.stance);
  const prepared=anticipated?.stood===stood ? anticipated.data : null;
  const B = withLegPose(stood,params.legPose,prepared);
  if (legs===params.legs) anticipated=null;
  if (prepared && B.base3===prepared.base3) {
    stoodOffsets.set(B,{D0:prepared.D0,D3:prepared.D3});
    if (prepared.tissue) preparedTissue.set(B.base1,prepared.tissue);
  }
  const led = B.legPose || legs.flank > 0 ? armsAside(B.legBase ?? B, B.base0, params.arms) : null;
  if (legs===params.legs) aside = !!led?.aside;
  const posed=withArms(B, led?.aside ? { L: led.L, R: led.R } : params.arms);
  if (!params.support) return posed;
  // Editing one joint must leave the seat, the torso and the other leg in
  // the frame in which the drag took place, even when both feet are raised.
  if (H.support===params.support && restOf(H)===restOf(posed)) {
    const {support,lift,seatZ,seatY,centreZ}=H;
    return {...posed,support,lift,seatZ,seatY,centreZ};
  }
  // A saved or replayed pose may already have both feet in the air. Locate
  // the support on this body's original grounded pose, just as on pickup.
  const initial=supportLegs(stood,params.support);
  const grounded=['L','R'].every(s=>LEG_ANGLES.every(k=>B.legPose?.[s]?.[k]===initial[s][k]))
    ? B : withLegPose(stood,initial);
  const P=grounded.base3, lie=params.support==='lie', seatZ=.26;
  let low=Infinity, seat=Infinity;
  for(let i=0;i<P.length;i+=3) {
    low=Math.min(low,P[i+(lie?2:1)]);
    // A hanging fingertip at the edge of the cushion does not set seat height.
    if (P[i+2]<seatZ && Math.abs(P[i])<.175 && !grounded.reaction.armMask[i/3]) seat=Math.min(seat,P[i+1]);
  }
  const lift=posed.floorY-low+.001;
  return {...posed, support:params.support, lift, seatZ, seatY:seat+lift+.001,
    centreZ:lie?(grounded.bounds.max[1]+grounded.bounds.min[1])/2:0};
}
// `aside`: whether the body drawn (H) has an arm led aside by a posed leg or by a fuller flank (src/reach.js: armsAside;
// params.arms stays as asked: with the leg or the flank back, so is the arm)
let aside = false;
const sameArms = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);
let reposed = false;
function sameAnchors(prev,next) {
  if (prev.stance!==next.stance || prev.legDrop!==next.legDrop || prev.support!==next.support || bra.state!=='on') return false;
  const B=bra.G.bind;
  for(let i=0;i<B.length;i+=9) for(let k=0;k<3;k++) {
    const j=3*B[i+k];
    for(let c=j;c<j+3;c++) if(prev.base0[c]!==next.base0[c]) return false;
  }
  return true;
}
function fitLegs(upperChanged) {
  notify('release');const old=H;H=bodyNow();
  const same=sameArms(H.arms,old.arms), changed=old.support!==H.support;
  regenerate(true,same,!upperChanged && same && sameAnchors(old,H) ? old : null);
  notify(changed ? 'posture' : reposed ? 'reposed' : 'reshaped'); reposed = false;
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
  // (the vertex lists are read by index: Safari's engine runs for-of over a typed array slowly)
  const worn = sup.p3, bare = nat.p3;
  for (let j = 0; j < verts.length; j++) {
    const v = verts[j], o = 3 * v, k = 1 - (side3[v] > 0 ? sR : sL);
    P3[o] = worn[o] + (bare[o] - worn[o]) * k + d3[o]; P3[o + 1] = worn[o + 1] + (bare[o + 1] - worn[o + 1]) * k + d3[o + 1]; P3[o + 2] = worn[o + 2] + (bare[o + 2] - worn[o + 2]) * k + d3[o + 2];
  }
  if (!all) restorePressure(P3,H.wide3.mask,set.mask);
  accumulateNormals(H.faces3, relief.faces, P3, N3, relief.verts);
  for (const v of relief.verts) { const o = 3 * v, h = relief.h[v] * (1 - .85 * (side3[v] > 0 ? sR : sL)); P3[o] += N3[o] * h; P3[o + 1] += N3[o + 1] * h; P3[o + 2] += N3[o + 2] * h; }
  let localPads;
  if (soft.squeeze) {
    localPads = localPadsOf(soft.squeeze);
    projectFingerPads(P3, localPads, verts);
    // Leave room for the fitted fabric between the skin and the posed glove.
    gloveOnSkin(soft.squeeze, verts, .0014);
  }
  accumulateNormals(H.faces3, all ? null : set.faces, P3, N3, verts);
  // Resolve the actual two tessellated surfaces in order before uploading either result.
  // Under the fitted cup the nipple is not seen and the cloth may lie loose over it: there the glove presses
  // the skin vertex by vertex again, so nothing of it rides out through the fabric.
  let covered = false;
  if (fitLayers) {
    braView.update(soft.squeeze, body.matrixWorld, P3, N3);
    if (braView.fitSkinLayer(soft.squeeze, body.matrixWorld, P3, verts)) { covered = true; gloveOnSkin(soft.squeeze, verts, .0014, true); }
  }
  if(localPads) {
    soft.squeeze.surfaceContact?.projectSkinFacets(P3,(covered ? null : pieceOf(soft.squeeze)?.outside(verts)) ?? verts,H.faces3,all?null:set.faces,body.matrixWorld,.0014);
    projectFingerPads(P3,localPads,verts);
    accumulateNormals(H.faces3,all?null:set.faces,P3,N3,verts);
  }

  const pA = skinGeo.attributes.position, nA = skinGeo.attributes.normal, { start, list } = H.v3r, drawnP = pA.array, drawnN = nA.array;
  for (let j = 0; j < verts.length; j++) { const v = verts[j], o = 3 * v; for (let q = start[v]; q < start[v + 1]; q++) { const r = 3 * list[q]; drawnP[r] = P3[o]; drawnP[r + 1] = P3[o + 1]; drawnP[r + 2] = P3[o + 2]; drawnN[r] = N3[o]; drawnN[r + 1] = N3[o + 1]; drawnN[r + 2] = N3[o + 2]; } }
  // the reshapable vertices are a prefix of the buffers: upload only that, unless everything was rewritten
  if (all) fullUpload = true;
  if (showStrain) {
    if (all) updateHipStrain();
    updateSkinStrain();
  }
  for(const at of [pA,nA])markSkinRange(at,0,H.render.wide*3);
}

// The firm nipple and areola under a hand (soft.js: squeeze.nac) on the drawn skin: the glove presses that
// piece in as one instead of flattening the nipple and its relief vertex by vertex; its rim blends into the
// skin around. pieceOf: its drawn vertices and weights, and the
// rest of a vertex list (outside, for the facet pass, which moves vertices one by one).
const pieces = new WeakMap(), pieceNormal = new THREE.Vector3();
function pieceOf(squeeze) {
  if (!squeeze?.nac || squeeze.wholeHand) return null; // lazy: two fingers only; a palm over the nipple still presses it vertex by vertex (its pads must keep 0.1 mm clear, check-interaction)
  let piece = pieces.get(squeeze);
  if (piece) return piece;
  const { core, rim } = squeeze.nac, R = human.nat.p3, t = 3 * H.tip[squeeze.side], list = [], w = [], whole = new Uint8Array(H.n3);
  for (const v of wide.verts) {
    if (side3[v] !== squeeze.side) continue;
    const d = Math.hypot(R[3 * v] - R[t], R[3 * v + 1] - R[t + 1], R[3 * v + 2] - R[t + 2]);
    if (d < rim) { list.push(v); w.push(1 - smooth(core, rim, d)); if (d <= core) whole[v] = 1; }
  }
  const lists = new WeakMap();
  piece = { verts: Uint32Array.from(list), w: Float32Array.from(w), saved: new Float32Array(3 * list.length),
    outside: verts => { let l = lists.get(verts); if (!l) lists.set(verts, l = verts.filter(v => !whole[v])); return l; } };
  pieces.set(squeeze, piece);
  return piece;
}
function gloveOnSkin(squeeze, verts, clearance, covered = false) {
  const contact = squeeze.surfaceContact, piece = covered ? null : pieceOf(squeeze);
  if (!contact) return;
  if (!piece) { contact.project(P3, verts, body.matrixWorld, clearance); return; }
  const { verts: list, w, saved: S } = piece;
  for (let j = 0; j < list.length; j++) { const o = 3 * list[j]; S[3 * j] = P3[o]; S[3 * j + 1] = P3[o + 1]; S[3 * j + 2] = P3[o + 2]; }
  contact.project(P3, verts, body.matrixWorld, clearance);
  const n = pieceNormal.set(squeeze.normal.x, squeeze.normal.y, squeeze.normal.z).transformDirection(toBody.copy(body.matrixWorld).invert());
  // by how far the glove presses most of it in: a fingertip on its edge or the tip of the nipple alone does
  // not sink the whole piece (the pads still keep their room, projectFingerPads)
  const pushes = piece.pushes ??= [];
  pushes.length = 0;
  for (let j = 0; j < list.length; j++) if (w[j] === 1) { const o = 3 * list[j]; pushes.push((P3[o] - S[3 * j]) * n.x + (P3[o + 1] - S[3 * j + 1]) * n.y + (P3[o + 2] - S[3 * j + 2]) * n.z); }
  pushes.sort((a, b) => a - b);
  const press = Math.min(0, pushes[pushes.length >> 1] ?? 0);
  for (let j = 0; j < list.length; j++) {
    const o = 3 * list[j], k = w[j], q = 1 - k;
    for (let c = 0; c < 3; c++) P3[o + c] = S[3 * j + c] + k * press * n.getComponent(c) + q * (P3[o + c] - S[3 * j + c]);
  }
}

// The pads of a hand (soft.squeeze) in body-local coordinates.
function localPadsOf(squeeze) {
  const inverse = body.matrixWorld.clone().invert();
  return squeeze.contacts.map(pad => {
    const center = new THREE.Vector3(pad.x, pad.y, pad.z).applyMatrix4(inverse);
    const axis = new THREE.Vector3(pad.ax, pad.ay, pad.az).transformDirection(inverse);
    return { x:center.x, y:center.y, z:center.z, ax:axis.x, ay:axis.y, az:axis.z, r:pad.r };
  });
}
// The posed hand on drawn body-local skin P (the lower tissue, writeReaction): its pads and the glove
// surface, over verts and their faces, as writeSkin does for the breasts. handOnLegs: the same hand for the
// fabric lying on that skin (Legwear.bend).
const handOnLegs = () => lowState.on && low.squeeze?.surfaceContact ? { contact: low.squeeze.surfaceContact, body: body.matrixWorld } : null;
function pressDrawn(squeeze, P, verts, faces) {
  const pads = localPadsOf(squeeze);
  projectFingerPads(P, pads, verts);
  squeeze.surfaceContact?.project(P, verts, body.matrixWorld, .0014);
  squeeze.surfaceContact?.projectSkinFacets(P, verts, H.faces3, faces, body.matrixWorld, .0014);
  projectFingerPads(P, pads, verts);
}

function edgeLengths({ ea, eb, restL }, lengths) {
  for (let i = 0; i < ea.length; i++) {
    const a = 3 * ea[i], b = 3 * eb[i], x = restL[a] - restL[b], y = restL[a+1] - restL[b+1], z = restL[a+2] - restL[b+2];
    lengths[i] = Math.sqrt(x*x + y*y + z*z);
  }
  return lengths;
}
function updateHipStrain() {
  const rig = H.legRig?.();
  if (!rig) return;
  const frames = legDrag?.legs.F ?? legFrames(rig, H.legBase ?? H.armsDown ?? H);
  hipStrain(hipField, frames, legDrawn('L'), legDrawn('R'));
}
function updateSkinStrain() {
  const { ea, eb, local } = soft;
  if (strainRestDirty) {
    edgeLengths(soft, restLengths);
    strainRestDirty = false;
  }
  measureStrain(strain1, local, ea, eb, restLengths);
  applyRows(H.S2, strain1, strain2, 1, dyn2.list); applyRows(H.S3, strain2, strain3, 1, dyn3.list);
  const a = skinGeo.attributes.aStrain;
  for (let r = 0; r < H.render.wide; r++) a.array[r] = strain3[H.render.src[r]];
  a.clearUpdateRanges(); a.addUpdateRange(0, H.render.wide); a.needsUpdate = true;
  if (low) updateLowStrain();
}
// The tissue's reference moves during a pose. Compare in its own frame before refining.
function updateLowStrain() {
  const lengths = lowState.lengths ??= new Float32Array(low.ea.length);
  measureStrain(strain1, low.local, low.ea, low.eb, edgeLengths(low, lengths));
  applyRows(H.S2, strain1, strain2, 1, lowState.dyn2); applyRows(H.S3, strain2, strain3, 1, lowState.dyn3);
  const a = skinGeo.attributes.aStrain, { start, list } = H.v3r;
  for (const v of lowState.dyn3) for (let i = start[v]; i < start[v+1]; i++) a.array[list[i]] = strain3[v];
  for (const span of [lowState.rows, lowState.wideRows]) if (span) markSkinRange(a,span.start,span.count);
}

// Handled skin flushes and fades over a few seconds. Kept on the simulated vertices, refined like a displacement.
// The lower tissue's flush is drawn in the reaction's rows of the buffers (lowFlush: it has some).
let lowFlush = 0, cuffTrace=null;
// A released welt leaves a short-lived indentation. The silhouette
// recovers faster than the colour. Never feed the residual into the next fit.
function updateCuffTrace(dt) {
  if (!cuffTrace) return;
  const t=cuffTrace, fade=t.body===H && dressed() && !showStrain && !lowerSelection.hosiery
    ? Math.exp(-(t.age+=dt)/.8) : 0;
  const {aFlush:a,aStudio:detail}=skinGeo.attributes, {start,list}=H.v3r;
  let min=Infinity,max=-1;
  for(let j=0;j<t.verts.length;j++){
    const v=t.verts[j], depth=t.depth[j];
    const value=Math.max(flushing ? flush3[v] : 0, fade>.015 ? .32*fade*depth/.0024 : 0);
    const groove=Math.min(1,depth/.004)*fade*fade;
    for(let q=start[v];q<start[v+1];q++){
      const r=list[q];a.array[r]=value;detail.setZ(r,groove);min=Math.min(min,r);max=Math.max(max,r);
    }
  }
  if(max>=min){
    markSkinRange(a,min,max-min+1);
    markSkinRange(detail,3*min,3*(max-min+1));
  }
  if(fade<=.015)cuffTrace=null;
}
export function touchSkin(i, amount) { flush1[i] = Math.min(1, flush1[i] + amount); flushing = 1; if (low?.g.mob[i] > 0) lowFlush = 1; }
function updateFlush(dt) {
  if (!flushing) return;
  const k = Math.exp(-dt / 4.5); let mx = 0;
  for (const i of soft.active) { flush1[i] *= k; if (flush1[i] > mx) mx = flush1[i]; }
  applyRows(H.S2, flush1, flush2, 1, dyn2.list); applyRows(H.S3, flush2, flush3, 1, dyn3.list);
  const fA = skinGeo.attributes.aFlush, { start, list } = H.v3r;
  for (const v of dyn3.list) for (let q = start[v]; q < start[v + 1]; q++) fA.array[list[q]] = flush3[v];
  fA.clearUpdateRanges(); fA.addUpdateRange(0, H.render.wide); fA.needsUpdate = true;
  if (lowFlush && low) {
    for (const i of low.active) { flush1[i] *= k; if (flush1[i] > mx) mx = flush1[i]; }
    applyRows(H.S2, flush1, flush2, 1, lowState.dyn2); applyRows(H.S3, flush2, flush3, 1, lowState.dyn3);
    for (const v of lowState.dyn3) for (let q = start[v]; q < start[v + 1]; q++) fA.array[list[q]] = flush3[v];
    fA.addUpdateRange(H.reaction.rows.start, H.reaction.rows.count);
  }
  if (mx < .004) { flushing = 0; lowFlush = 0; flush1.fill(0); }
}

// ---- body motion (drives inertia) ----------------------------------------
// motion: the turn, bounce and sideways jolt. reflex: the lean of a standing body pulled by the hand
// (fed from `held` below; reflex.enabled = false holds the body still under a pull).
const support = { L: { load: 0, heel: 0, ball: 0 }, R: { load: 0, heel: 0, ball: 0 }, centre: [0,0,0] };
let supportAt = null;
export const motion = { yaw: 0, yawV: 0, yawT: 0, y: 0, yV: 0, x: 0, xV: 0, breathing: false, support };
let legDrag = null; // a leg being dragged (beginLegDrag, below)
export const reflex = new Reflex();
const leanPivot = new THREE.Vector3();
// The planted legs bend before take-off and absorb the landing. The two cubic contact
// arcs match the vertical velocity of the free flight, and end at rest without a rebound.
const DROP = .018, PUSH = .15, LAND = .18, SPEED = .66, FLIGHT = 2 * SPEED / 9.8;
let jump = -1, dip = 0, breathTime = 0, breathWeight = 0, inhale = 0;
function stepJump(dt) {
  jump += dt;
  const t = jump - PUSH;
  if (t >= 0 && t < FLIGHT) {
    dip = 0; motion.yV = SPEED - 9.8 * t; motion.y = t * (SPEED - 4.9 * t);
  } else {
    motion.y = motion.yV = 0;
    if (t >= FLIGHT + LAND) { jump = -1; dip = 0; return; }
    const duration = t < 0 ? PUSH : LAND, u = t < 0 ? -t / PUSH : (t - FLIGHT) / LAND;
    dip = SPEED * duration * u * (1 - u) ** 2 / DROP;
  }
}
function updateBody(dt) {
  const k = 70, c = 2 * Math.sqrt(k) * .62;
  motion.yawV += ((motion.yawT - motion.yaw) * k - motion.yawV * c) * dt; motion.yaw += motion.yawV * dt;
  if (jump >= 0) stepJump(dt);
  if (motion.breathing || breathWeight) {
    breathWeight = THREE.MathUtils.clamp(breathWeight + (motion.breathing ? dt : -dt) * 2, 0, 1);
    breathTime = breathWeight ? breathTime + dt : 0;
    inhale = breathWeight * (.5 - .5 * Math.cos(TAU * breathTime / 4.2));
  }
  motion.xV += (-motion.x * 120 - motion.xV * 10) * dt; motion.x += motion.xV * dt;
  if (held?.tension > 0) reflex.pull(held.at, held.dir, held.tension);
  reflex.step(dt);
  const stepping = stepLegDrag();
  standBody();
  sheerLayers.matrix.copy(body.matrixWorld); sheerLayers.matrixWorldNeedsUpdate = true;
  const moving = jump >= 0 || breathWeight > 0 || Math.abs(motion.yawV) + Math.abs(motion.xV) > 1e-3 || reflex.moving;
  // A supported torso does not accelerate when just the foot moves.
  // Keep solving the moving limb, but let the upper solver go to sleep
  // while the two contact regions are disjoint in body coordinates.
  if (stepping && H.support && !moving && !armDrag && bra.state==='on') {
    low?.wake(1);
    const limit=legDrag.highest+.03;
    for (let j=0;j<soft.active.length;j++) {
      const o=3*soft.active[j]+1;
      if (soft.local[o]<limit || soft.restL[o]<limit) return true;
    }
    return false;
  }
  return moving || stepping;
}
// The body's transform now: where H stands (its stance on the floor) under the turn, the bounce and the reflex.
function standBody() {
  if (H.support) {
    react.pose=null;
    body.rotation.set(H.support==='lie'?-Math.PI/2:0,motion.yaw,0,'YXZ');
    body.position.set(Math.sin(motion.yaw)*H.centreZ,H.lift,Math.cos(motion.yaw)*H.centreZ);
  } else if (H.reaction && H.fullBody && (!reflex.idle || dip || breathWeight)) poseBody(reflex.posture);
  else {
    react.pose = null;
    // Without a reaction asset the sway (body-local, at hip height) leans the whole body about where it
    // stands: roll and pitch about the floor (a torso: the plinth top), under the turn (Euler order YXZ).
    const pivot = H.fullBody ? H.floorY : FLOOR_Y, lever = Math.max(.3, H.pelvisY - pivot);
    body.rotation.set(reflex.sway.z.v / lever, motion.yaw + reflex.twist.v, -reflex.sway.x.v / lever, 'YXZ');
    leanPivot.set(0, pivot, 0).applyEuler(body.rotation);
    body.position.set(motion.x, motion.y + pivot - leanPivot.y, -leanPivot.z); body.position.x -= leanPivot.x;
    if (H.placed || legDrag) { body.scale.setScalar(1); body.updateMatrix(); body.matrix.multiply(stanceMatrix()).decompose(body.position, body.quaternion, body.scale); }
  }
  body.updateMatrixWorld();
  placeSeat(H,motion.yaw);
  gaze();
}

// ---- the pull reaction (reflex.posture → the drawn body) -----------------------------
// Two parts. The lean, shift and turn move the whole body about its hips through the body transform,
// like any other motion (the tissue and the upper garment ride it). The pelvis and legs carry the rest as
// level-0 offsets (H.reaction, built by tools/build-body.mjs): each side's pull pose by its weight, and
// both legs turned back under the lean and shift, so the feet stay where they stood; a last vertical shift
// keeps the lowest sole on the floor.
// The offsets are a draw-time deformation. The simulated surfaces stay in the rest frame (P3/N3, the
// tissue, the cloth, the cuffs and their pressure): writeReaction() adds the refined offsets to the drawn
// skin, Legwear bends its fabric with the skin it lies on (Legwear.warp), the picking proxy and the
// loose-garment leg collider (followLegs) move with them, and a grip on moving legwear holds its place.
// The soft tissue of the buttocks and thighs (low) is drawn through the same offsets: its rest follows the
// posture (followPosture), and its lag behind it joins the refined offsets.
// zero: the last full write had no posture (only the lower tissue moved the legs)
const react = { pose: null, warp: null, version: 0, written: false, zero: false, armsOut: false, stale: false, rest: null, wide: null, last: new Float64Array(13) };
const reactPose = { left: 0, right: 0, turns: { left: { leg: [0, 0, 0], foot: [0, 0, 0], arm: [0, 0, 0] }, right: { leg: [0, 0, 0], foot: [0, 0, 0], arm: [0, 0, 0] } } };
const leanEuler = new THREE.Euler(), leanMatrix = new THREE.Matrix4(), leanAt = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
// The stance's own turn of the drawn figure (human.js: withStance): by roll about the floor point under the
// origin, then shift and lift. Applied in every stance but the natural one, and under a leg pose (H.placed): a stance that does not
// roll the figure still shifts and lifts it onto the floor.
const stanceM = new THREE.Matrix4(), stanceT = new THREE.Matrix4();
function stanceMatrix() {
  // (a leg being dragged moves the figure as it goes: stepLegDrag)
  const F = H.floorY, d = legDrag;
  stanceM.makeTranslation(d ? d.shiftX : H.poseShift, (d ? d.lift : H.poseLift) + F, d ? d.shiftZ : H.poseShiftZ ?? 0).multiply(stanceT.makeRotationZ(H.roll ?? 0)).multiply(stanceT.makeTranslation(0, -F, 0));
  return stanceM;
}
// Both feet keep their orientation. Shorten the standing hip-to-ankle line by DROP,
// solve the knee by the two bone lengths and skin the small bend once per stance.
// lazy: linear blend of the bend; use a second sample for a deeper squat.
let bendBase, bendOffsets;
function kneeBend() {
  if (bendBase === H.base0) return bendOffsets;
  const rig = H.legRig(), L = H.landmarks, up = new THREE.Vector3(Math.sin(H.roll || 0), Math.cos(H.roll || 0), 0).multiplyScalar(DROP);
  const point = name => new THREE.Vector3(...L[name].position);
  const out = new Float32Array(H.base0.length), v = new THREE.Vector3(), move = v.clone(), tmp = v.clone();
  for (const [s, w] of [['left', rig.L], ['right', rig.R]]) {
    if (H.raised === s) continue;
    const hip = point(s+'Hip'), knee = point(s+'Knee'), ankle = point(s+'Ankle'), end = ankle.clone().add(up);
    const axis = end.clone().sub(hip), d = axis.length(), a2 = knee.distanceToSquared(hip), b2 = knee.distanceToSquared(ankle);
    const along = (a2 - b2 + d*d) / (2*d);
    axis.normalize();
    const pole = knee.clone().sub(hip).addScaledVector(axis, -along);
    if (pole.z < .015) pole.set(0, 0, 1);
    pole.addScaledVector(axis, -pole.dot(axis)).normalize();
    const bent = hip.clone().addScaledVector(axis, along).addScaledVector(pole, Math.sqrt(Math.max(0, a2 - along*along)));
    const rotation = (from, to) => new THREE.Quaternion().setFromUnitVectors(from.normalize(), to.normalize());
    const thigh = rotation(knee.clone().sub(hip), bent.clone().sub(hip)), shin = rotation(knee.clone().sub(ankle), bent.clone().sub(end));
    for (const i of w.list) {
      v.fromArray(H.base0, 3*i);
      move.copy(v).sub(hip).applyQuaternion(thigh).add(hip).sub(v).multiplyScalar(w.thigh[i] - w.shin[i]);
      tmp.copy(v).sub(ankle).applyQuaternion(shin).add(end).sub(v);
      move.addScaledVector(tmp, w.shin[i] - w.foot[i]).addScaledVector(up, w.foot[i]);
      for (let k = 0; k < 3; k++) out[3*i+k] += move.getComponent(k);
    }
  }
  bendBase = H.base0; return bendOffsets = out;
}
// The very same offsets for the planted soles, tissue, grip, contact probes and rendered skin.
function postureOffsets(pose, out, entries) {
  reactionOffsets(legDrag?.frame ?? H, pose, out, entries);
  if (!pose.bend) return;
  const D = kneeBend(), idx = H.reaction.idx;
  for (let j = 0; j < entries.length; j++) {
    const o = 3 * idx[entries[j]];
    out[o] += pose.bend * D[o]; out[o+1] += pose.bend * D[o+1]; out[o+2] += pose.bend * D[o+2];
  }
}
function poseBody(p) {
  if (breathWeight) {
    const lateral = H.raised === 'both' || legDrag ? 0 : .0035 * breathWeight * Math.sin(TAU * breathTime / 6.8);
    p = { ...p, pitch: p.pitch - .009 * inhale, shift: { x: p.shift.x + lateral, z: p.shift.z } };
  }
  // The stance under a held leg changes every step. Its new support foot may
  // have been on tiptoe and is no longer represented by the old sole samples.
  const d = legDrag?.drawn && legDrag, R = H.reaction;
  if (d) {
    d.frame ??= { reaction: R, base0: d.lay, landmarks: { ...H.landmarks, leftAnkle: {}, rightAnkle: {} } };
    d.frame.landmarks.leftAnkle.position = d.legs.J.L.ankle;
    d.frame.landmarks.rightAnkle.position = d.legs.J.R.ankle;
  }
  const L = d ? d.frame.landmarks : H.landmarks, cy = reflex.hipY, O = [p.pitch, p.twist, p.roll], shift = [p.shift.x, p.shift.z], pivot = [0, cy];
  // Natural stance has a full authored pull. In a posed stance the supporting knee(s) yield in place.
  const placed = H.placed || legDrag;
  reactPose.left = placed ? 0 : p.left; reactPose.right = placed ? 0 : p.right;
  reactPose.bend = !H.legRig || legDrag || H.support || H.raised === 'both' ? 0 : Math.min(1, dip + (placed ? .18 * Math.max(p.left, p.right) : 0));
  // The lean turns the figure as drawn, the stance's own turn under it: in the body's frame its axis, the hips'
  // shift and the pivot at hip height are turned back by the stance's roll.
  if (placed) {
    const c = Math.cos(H.roll ?? 0), s = Math.sin(H.roll ?? 0), x = O[0], y = O[1], q = leanAt.set(0, cy, 0).applyMatrix4(stanceT.copy(stanceMatrix()).invert());
    O[0] = c * x + s * y; O[1] = -s * x + c * y; shift[0] *= c; pivot[0] = q.x; pivot[1] = q.y;
  }
  const legs = [['left', L.leftHip.position, L.leftAnkle.position], ['right', L.rightHip.position, L.rightAnkle.position]];
  // Where the lean and shift carry each hip; the leg turns back by the lean and on by the hip's slide,
  // the foot back by that slide: the ankle and the sole keep their place and their angle. A leg that is
  // not quite vertical then also lifts or lowers its ankle a little (the leg cannot change length):
  // a slight roll of the pelvis evens that out between the feet. The roll the reflex asks for is kept.
  const lift = () => legs.map(([, hip, ankle]) => {
    const rx = hip[0] - pivot[0], ry = hip[1] - pivot[1], rz = hip[2], dx = ankle[0] - hip[0], dy = ankle[1] - hip[1], dz = ankle[2] - hip[2];
    const hx = O[1] * rz - O[2] * ry + shift[0], hz = O[0] * ry - O[1] * rx + shift[1];
    return (O[2] - p.roll) * rx - O[0] * rz + (hx * dx + hz * dz) / dy;
  });
  // A leg off the floor (a leg pose's, or the one being dragged) rides with the body: it is not turned back, and the
  // pelvis does not roll to even the feet.
  const raised = legDrag ? legDrag.raised : H.raised;
  if (!raised) { const [ll, lr] = lift(); O[2] += (lr - ll) / (legs[0][1][0] - legs[1][1][0]); }
  for (const [s, hip, ankle] of legs) {
    const t = reactPose.turns[s];
    if (s === raised || raised === 'both') { t.leg.fill(0); t.foot.fill(0); continue; }
    const rx = hip[0] - pivot[0], ry = hip[1] - pivot[1], rz = hip[2], dy = ankle[1] - hip[1];
    const hx = O[1] * rz - O[2] * ry + shift[0], hz = O[0] * ry - O[1] * rx + shift[1];
    const bz = hx / dy, bx = -hz / dy;
    t.leg[0] = bx - O[0]; t.leg[1] = -O[1]; t.leg[2] = bz - O[2]; t.foot[0] = -bx; t.foot[1] = 0; t.foot[2] = -bz;
  }
  const roll = O[2], soles = d ? d.soles : R.soles;
  reactPose.spine=O;
  // the lowest sole stays on the floor
  const D0 = reactArrays().D0, P = d ? d.lay : H.base0, S = placed ? stanceMatrix() : null;
  postureOffsets(reactPose, D0, soles);
  leanMatrix.makeRotationFromEuler(leanEuler.set(p.pitch, p.twist, roll, 'YXZ'));
  let low = Infinity;
  for (const k of soles) {
    const o = 3 * R.idx[k];
    leanAt.set(P[o] + D0[o], P[o + 1] + D0[o + 1], P[o + 2] + D0[o + 2]); if (S) leanAt.applyMatrix4(S);
    leanAt.y -= cy; leanAt.applyMatrix4(leanMatrix);
    low = Math.min(low, leanAt.y + cy);
  }
  if (!d && (!react.rest || react.rest.H !== H)) {
    let y = Infinity; for (const k of R.soles) { const o = 3 * R.idx[k]; leanAt.set(P[o], P[o + 1], P[o + 2]); if (S) leanAt.applyMatrix4(S); y = Math.min(y, leanAt.y); }
    react.rest = { H, y };
  }
  // body = motion · yaw · translate(shift, lift) · (turn about the hip height) · stance
  body.rotation.set(p.pitch, motion.yaw + p.twist, roll, 'YXZ');
  leanAt.set(0, cy, 0).applyMatrix4(leanMatrix);
  const liftToFloor = raised === 'both' ? Math.max(0, H.floorY - low) : (d ? H.floorY : react.rest.y) - low;
  leanAt.set(p.shift.x - leanAt.x, liftToFloor + cy - leanAt.y, p.shift.z - leanAt.z).applyAxisAngle(up, motion.yaw);
  body.position.set(motion.x + leanAt.x, motion.y + leanAt.y, leanAt.z);
  if (S) { body.scale.setScalar(1); body.updateMatrix(); body.matrix.multiply(S).decompose(body.position, body.quaternion, body.scale); }
  react.pose = reactPose;
}
// For the checks (debug.js): the posture drawn now, and the offsets it drew with (null at rest).
export const reaction = {
  get pose() { return react.pose; }, get drawn() { return react.written; },
  get offsets() { return react.written ? reactWork : null; },
};
// The reaction's offset of one drawn skin vertex for the posture of this fixed step (zero at rest), into out:
// its refinement stencil down to level 0, applied to those level-0 offsets alone.
const stencils = new Map(), stencilD0 = { D: null };
function skinOffset(v, out) {
  const R = H.reaction, pose = react.pose;
  if (!pose || !R?.mask3[v]) return out.set(0, 0, 0);
  let st = stencils.get(v);
  if (!st) {
    let row = new Map([[v, 1]]);
    for (const S of [H.S3, H.S2, H.S1]) {
      const next = new Map();
      for (const [i, w] of row) for (let k = S.rowStart[i]; k < S.rowStart[i + 1]; k++) next.set(S.col[k], (next.get(S.col[k]) ?? 0) + w * S.w[k]);
      row = next;
    }
    const kept = [...row].filter(([i]) => R.at[i] >= 0);
    stencils.set(v, st = { entries: Uint32Array.from(kept, ([i]) => R.at[i]), verts: Uint32Array.from(kept, ([i]) => i), w: Float64Array.from(kept, ([, w]) => w) });
  }
  const D = stencilD0.D ??= new Float32Array(3 * H.n0);
  postureOffsets(pose, D, st.entries);
  let x = 0, y = 0, z = 0;
  for (let j = 0; j < st.verts.length; j++) { const o = 3 * st.verts[j], w = st.w[j]; x += w * D[o]; y += w * D[o + 1]; z += w * D[o + 2]; }
  return out.set(x, y, z);
}
// lazy: the hand only keeps its distance from the thigh beside it (3 cm probe radius); a pose that
// brings the thigh against the forearm or the hand onto the hip needs contact, not just clearance.
// Per side: the thigh skin within 3 cm of the hanging hand (support entries), the horizontal direction
// from each to the nearest point of the hand, and the hand's depth below the elbow.
let probeCache = null;
function handProbes() {
  if (probeCache?.H === H) return probeCache;
  const R = H.reaction, L = H.landmarks, P = H.base0, at = k => 3 * R.idx[k];
  probeCache = { H };
  for (const [s, side, wrist, elbow] of [['left', 1, L.leftWrist.position, L.leftElbow.position], ['right', -1, L.rightWrist.position, L.rightElbow.position]]) {
    const share = (w, k) => side > 0 ? w[k] : w[R.mirror[k]], X = restOf(H).base0, all = [...R.idx.keys()].filter(k => side * X[at(k)] > 0);
    const hand = all.filter(k => share(R.arm, k) > .95 && P[at(k) + 1] < wrist[1] + .01);
    const near = [];
    for (const k of all) {
      if (share(R.leg, k) < .9 || P[at(k) + 1] < wrist[1] - .22) continue;
      let best = .03 ** 2, h = -1;
      for (const q of hand) { const d = (P[at(q)] - P[at(k)]) ** 2 + (P[at(q) + 1] - P[at(k) + 1]) ** 2 + (P[at(q) + 2] - P[at(k) + 2]) ** 2; if (d < best) { best = d; h = q; } }
      if (h >= 0) { const dx = P[at(h)] - P[at(k)], dz = P[at(h) + 2] - P[at(k) + 2], l = Math.hypot(dx, dz) || 1; near.push([k, dx / l, dz / l]); }
    }
    probeCache[s] = { entries: Uint32Array.from(near, n => n[0]), toward: Float32Array.from(near.flatMap(n => [n[1], n[2]])), reach: elbow[1] - wrist[1] + .08 };
  }
  return probeCache;
}
// Work arrays, shared by every body style (same topology).
let reactWork = null;
function reactArrays() {
  return reactWork ??= { D0: new Float32Array(3 * H.n0), D1: new Float32Array(3 * H.n1), D2: new Float32Array(3 * H.n2), D3: new Float32Array(3 * H.n3),
    R3: new Float32Array(3 * H.n3), NR3: new Float32Array(3 * H.n3), proxy: new Float32Array(3 * H.n1) };
}
// ---- the lower body's soft tissue ----------------------------------------------------------
// Simulated like the breasts (soft.js), in the rest frame of the body, but drawn the way the pull reaction
// is: its level-1 displacement joins the reaction's offsets (writeReaction), so the leg skin, the fabric
// lying on it (Legwear.warp) and the picking proxy follow it. Asleep and back at rest it costs nothing.
// on: drawn this frame; dyn2, dyn3: the refined vertices it can move; faces: theirs; normalVerts, normalFaces,
// rows: the drawn vertices whose normals it changes, the faces those normals sum, their rows in the buffers.
// The belly's tissue lies under skin the breasts' writer draws (H.wide3). wide: that skin as the reaction draws it
// (legWide), null on a body whose tissue stays off it; rest3: its vertices among the corners of normalFaces that
// the tissue does not move (the breasts' writer may have); wideRows: the rows of its corners (the reshapable skin
// is the head of the buffers, the legs come far behind).
const lowState = { on: false, dyn2: null, dyn3: null, faces: null, normalVerts: null, normalFaces: null, rows: null, wide: null, rest3: null, wideRows: null, across3: null };
const LOW_SHOWN = 1e-4; // under 0.1 mm the tissue is drawn at rest (redrawing every leg and its fabric for nothing)
const ZERO_POSE = { left: 0, right: 0, turns: { left: { leg: [0, 0, 0], foot: [0, 0, 0], arm: [0, 0, 0] }, right: { leg: [0, 0, 0], foot: [0, 0, 0], arm: [0, 0, 0] } } };
function placeLow() {
  supportAt = null;
  lowState.lengths = null;
  skinGeo.attributes.aStrain.array.fill(0);
  const prior=low;
  const previous = reposed && lowState.led && lowState.on ? low : null;
  lowState.led = false; lowState.anchorFaces = null;
  const g = lowerBody(H,preparedTissue.get(H.base1));
  low = g ? new Soft(g, LOW_SOFTNESS) : null; lowState.on = false; lowFlush = 0;
  if (!low) return;
  low.setSupport(0, 0, true); low.place(body.matrixWorld); low.awake = H.support ? 1 : 0;
  // Committing a dragged leg bakes its last pose into H. Preserve the still-moving
  // tissue relative to that pose, including Verlet velocity and the slow viscous set.
  if (previous) {
    const delta = new THREE.Vector3();
    for (const i of low.active) {
      if (!previous.g.mob[i]) continue;
      const o = 3 * i;
      delta.fromArray(previous.disp, o).applyQuaternion(body.quaternion);
      for (let k = 0; k < 3; k++) {
        const j = o + k;
        low.local[j] += low.disp[j] = previous.disp[j];
        low.pos[j] += delta.getComponent(k);
        low.prev[j] = low.pos[j] - (previous.pos[j] - previous.prev[j]);
        low.creep[j] = previous.creep[j];
        low.deep[j] = previous.deep[j];
      }
    }
    low.wake(1);
  }
  lowState.posed=false;
  // A change of joint angle normally keeps the same tissue patch. Check
  // membership (the hands can change it) before reusing subdivision rows.
  if (!prior || lowState.topology!==H.reaction.lists || !sameIndices(prior.active,low.active)
    || !sameIndices(prior.statics,low.statics) || !sameIndices(prior.g.across,g.across)) {
    indexLow(g,prior);
    lowState.topology=H.reaction.lists;
  }
  lowState.belly = new Float32Array(H.n1);
  for (const i of low.active) if (g.across[i]) lowState.belly[i] = .003 * g.mob[i] * Math.max(0, g.baseN[3*i+2]);
}
function sameIndices(a,b) {
  if (a.length!==b.length) return false;
  for (let i=0;i<a.length;i++) if (a[i]!==b[i]) return false;
  return true;
}
function indexLow(g,prior) {
  const m1 = new Uint8Array(H.n1); for (const i of low.active) m1[i] = 1;
  const R = H.reaction, d2 = reach(H.S2, m1), all3 = reach(H.S3, d2.mask).list, wide3 = H.wide3.mask; // inside the reaction's reach by construction (lowerBody)
  const wide = lowState.wide = all3.some(v => wide3[v]) ? legWide() : null, mask = wide ? wide.mask3 : R.mask3;
  lowState.dyn2 = d2.list; lowState.dyn3 = all3.filter(v => mask[v]);
  lowState.faces = facesOf(lowState.dyn3);
  const turned = new Uint8Array(H.n3), moved = new Uint8Array(H.n3); if (wide) for (const v of wide.normalVerts) turned[v] = 1;
  for (const v of lowState.dyn3) moved[v] = 1;
  const corners = lowState.normalVerts = cornersOf(lowState.faces,R.normalMask,turned);
  lowState.normalFaces = facesOf(corners);
  lowState.rest3 = wide ? cornersOf(lowState.normalFaces,wide3).filter(v=>!moved[v]) : new Uint32Array(0);
  // every drawn vertex writeLow moves or turns: what the fabric over it has to follow (Legwear.drawSurface)
  const extra=corners.filter(v=>!moved[v]);
  lowState.changed=new Uint32Array(lowState.dyn3.length+extra.length);
  lowState.changed.set(lowState.dyn3);lowState.changed.set(extra,lowState.dyn3.length);
  const span = on => { let first = Infinity, last = -1;
    for (const v of corners) if (Boolean(wide3[v]) === on) for (let q = H.v3r.start[v]; q < H.v3r.start[v + 1]; q++) { first = Math.min(first, H.v3r.list[q]); last = Math.max(last, H.v3r.list[q]); }
    return last < 0 ? null : { start: first, count: last - first + 1 }; };
  lowState.rows = span(false); lowState.wideRows = span(true);
  // the drawn skin over the waist's tissue (one piece across the mirror plane: lowerBody)
  if (!prior || lowState.topology!==R.lists || !sameIndices(prior.g.across,g.across))
    lowState.across3 = reach(H.S3, reach(H.S2, g.across).mask).mask;
  // the reaction entries under the tissue (followPosture)
  const sites = lowState.sites = new Uint32Array(low.active.length + low.statics.length);
  sites.set(low.active); sites.set(low.statics, low.active.length);
  const under = new Set(); for (const i of sites) for (let k = H.S1.rowStart[i]; k < H.S1.rowStart[i + 1]; k++) if (R.at[H.S1.col[k]] >= 0) under.add(R.at[H.S1.col[k]]);
  lowState.entries = Uint32Array.from(under); lowState.D0 = new Float32Array(3 * H.n0);
}
// Move the whole reference patch, including its fixed boundary. Its new rest volume is
// the pose's own: the constraints restore local dents without undoing the hip bend.
function followPosture() {
  const led = legDrag?.drawn, pose = react.pose, R0 = low.g.restN, L = low.restL;
  if (!pose && !led && !lowState.posed) return;
  if (!pose && led && !legDrag.repose && lowState.led) return;
  const { D0: D, entries, sites, belly } = lowState, S = H.S1, m = body.matrixWorld.elements;
  postureOffsets(pose ?? ZERO_POSE, D, entries); addLegDrag(D, entries);
  for (let j = 0; j < sites.length; j++) {
    const i = sites[j];
    let x = 0, y = 0, z = 0;
    for (let k = S.rowStart[i]; k < S.rowStart[i + 1]; k++) { const c = 3 * S.col[k], w = S.w[k]; x += w * D[c]; y += w * D[c + 1]; z += w * D[c + 2]; }
    const o = 3*i;
    x += R0[o]; y += R0[o+1]; z += R0[o+2] + inhale * belly[i];
    if (j >= low.active.length) {
      low.local[o] = x; low.local[o+1] = y; low.local[o+2] = z;
    } else if (led) {
      // Thin tissue tracks the bone almost rigidly. A deeper layer lags under
      // acceleration. Carry both Verlet positions so this adds no spurious kick.
      const follow = 1 - Math.min(.6, 12 * low.depth[i]), dx = x - L[o], dy = y - L[o+1], dz = z - L[o+2];
      for (let c = 0; c < 3; c++) {
        const e = follow * (m[c] * dx + m[c+4] * dy + m[c+8] * dz);
        low.pos[o+c] += e; low.prev[o+c] += e;
      }
    }
    L[o] = x; L[o+1] = y; L[o+2] = z;
  }
  if (led) legDrag.repose = false;
  lowState.led = led; lowState.posed = Boolean(led || pose);
  for (const s of [1,-1]) low.restVolume[s] = low.volume(s, L, low.origin[s]);
  // The tissue's inner contact plane follows the new surface normal at its
  // original depth. Keep the cached body's base and normals untouched.
  if (!lowState.anchorFaces) {
    const faces = new Set(), vf = H.vf1;
    for (const i of low.active) for (let j = vf.start[i]; j < vf.start[i+1]; j++) faces.add(vf.list[j]);
    lowState.anchorFaces = Uint32Array.from(faces);
    low.g = Object.assign(Object.create(low.g), { base: low.g.base.slice(), baseN: low.g.baseN.slice() });
  }
  const { base, baseN } = low.g;
  accumulateNormals(H.faces1, lowState.anchorFaces, L, baseN, low.active);
  for (let j = 0; j < low.active.length; j++) {
    const i = low.active[j], o = 3*i;
    for (let c = 0; c < 3; c++) base[o+c] = L[o+c] - low.depth[i] * baseN[o+c];
  }
}
// Keep the sparse rows in their original order, including the UV duplicates.
// WebKit spends a substantial part of a drag in typed-array iterators.
function moveSkin(verts, P, D) {
  for (let j=0;j<verts.length;j++) {
    const o=3*verts[j];
    P[o]=P3[o]+D[o]; P[o+1]=P3[o+1]+D[o+1]; P[o+2]=P3[o+2]+D[o+2];
  }
}
function restSkin(verts, P) {
  for (let j=0;j<verts.length;j++) {
    const o=3*verts[j];
    P[o]=P3[o]; P[o+1]=P3[o+1]; P[o+2]=P3[o+2];
  }
}
function copySkin(verts, P, N) {
  const {start,list}=H.v3r, p=skinGeo.attributes.position.array, n=skinGeo.attributes.normal.array;
  for (let j=0;j<verts.length;j++) {
    const v=verts[j], o=3*v;
    for (let q=start[v];q<start[v+1];q++) {
      const r=3*list[q];
      p[r]=P[o]; p[r+1]=P[o+1]; p[r+2]=P[o+2];
      n[r]=N[o]; n[r+1]=N[o+1]; n[r+2]=N[o+2];
    }
  }
}
// The lower tissue alone moved, over legs otherwise at rest (react.zero): only its own skin is rewritten.
function writeLow(W) {
  const { D1, D2, D3, R3, NR3 } = W, L = low.disp, pA = skinGeo.attributes.position, nA = skinGeo.attributes.normal;
  for (let j=0;j<low.active.length;j++) { const i=low.active[j], o=3*i; D1[o] = L[o]; D1[o + 1] = L[o + 1]; D1[o + 2] = L[o + 2]; }
  applyRows(H.S2, D1, D2, 3, lowState.dyn2); applyRows(H.S3, D2, D3, 3, lowState.dyn3);
  moveSkin(lowState.dyn3,R3,D3);
  restSkin(lowState.rest3,R3);
  if (low.squeeze) pressDrawn(low.squeeze, R3, lowState.dyn3, lowState.faces);
  accumulateNormals(H.faces3, lowState.normalFaces, R3, NR3, lowState.normalVerts);
  copySkin(lowState.normalVerts,R3,NR3);
  for (const a of [pA, nA]) for (const rows of [lowState.rows, lowState.wideRows]) if (rows) markSkinRange(a, 3 * rows.start, 3 * rows.count);
}
// After the fixed steps. Returns whether the drawn lower body must be rewritten.
function updateLow(stepped) {
  if (!low || !stepped) return false;
  const held = Boolean(low.squeeze || low.pins || low.pusher), D = low.disp;
  let most = 0;
  if (!held) for (const i of low.active) { const o = 3 * i; most = Math.max(most, Math.abs(D[o]), Math.abs(D[o + 1]), Math.abs(D[o + 2])); }
  // falling asleep (still, its set recovered to under 0.3 mm): put back exactly at rest
  if (!held && low.awake <= 0 && most > 0 && !H.support) { low.place(body.matrixWorld); most = 0; }
  const on = held || inhale > 0 || most > LOW_SHOWN;
  const changed = on || lowState.on;
  lowState.on = on;
  return changed;
}
// For the checks (debug.js): drawn off its rest or not, the drawn vertices it moves, the rest skin under them.
// across3: the drawn skin over the waist's tissue, which is one piece across the mirror plane (a mask).
export const lowerTissue = { get on() { return lowState.on; }, get dyn3() { return lowState.dyn3; }, get across3() { return lowState.across3; }, P3, N3 };

// Per frame, after the skin and the cuff pressure were written. lower: P3 under the legs may have changed
// (cuff pressure); tissue: the simulated tissue moved (the picking proxy copies it); legs: the lower
// tissue moved (updateLow). Returns whether the drawn body changed.
// The leg rig reaches a little into the reshapable skin (the lower belly: a few percent of the thigh's turn), which the
// reaction leaves to the tissue's writer (writeSkin): its own offsets are under 0.1 mm there. A led leg's are
// millimetres, so while a leg is led they are drawn there as well, after that writer (finishFrame), and put back
// when the leg is let go. The belly's tissue is drawn there the same way while it is off its rest (lowState.wide). list: that skin; normalVerts, faces: the normals that change with it; still: the corners of
// those faces nothing moves; mask3: the reaction's skin and this (the fabric on it is carried along); rows: its rows.
const legWides = new WeakMap();
function legWide() {
  // The hierarchy and its render seams are shared across poses and builds.
  let w = legWides.get(H.reaction.lists); if (w) return w;
  const R = H.reaction, wide3 = H.wide3.mask, { faces3, vf3 } = H, m2 = new Uint8Array(H.n2); for (const v of R.lists[2]) m2[v] = 1;
  const list = reach(H.S3, m2).list.filter(v => wide3[v]), mask3 = R.mask3.slice(), normalMask = new Uint8Array(H.n3), faceMark = new Uint8Array(faces3.length), normalVerts = [], faces = [], still = [], seen = new Uint8Array(H.n3);
  for (const v of list) mask3[v] = 1;
  for (const v of list) for (let q = vf3.start[v]; q < vf3.start[v + 1]; q++) for (const c of faces3[vf3.list[q]]) if (wide3[c] && !normalMask[c]) { normalMask[c] = 1; normalVerts.push(c); }
  for (const v of normalVerts) for (let q = vf3.start[v]; q < vf3.start[v + 1]; q++) { const f = vf3.list[q]; if (faceMark[f]) continue; faceMark[f] = 1; faces.push(f); for (const c of faces3[f]) if (!mask3[c] && !seen[c]) { seen[c] = 1; still.push(c); } }
  let first = Infinity, last = -1; const { start, list: rows } = H.v3r;
  for (const v of normalVerts) for (let q = start[v]; q < start[v + 1]; q++) { first = Math.min(first, rows[q]); last = Math.max(last, rows[q]); }
  legWides.set(R.lists, w = { list, mask3, normalVerts: Uint32Array.from(normalVerts), faces: Uint32Array.from(faces), still: Uint32Array.from(still), rows: { start: first, count: last - first + 1 } });
  return w;
}
function restoreWide() {
  const w = react.wide; if (!w) return;
  const pA = skinGeo.attributes.position, nA = skinGeo.attributes.normal;
  copySkin(w.normalVerts,P3,N3);
  for (const a of [pA, nA]) markSkinRange(a, 3 * w.rows.start, 3 * w.rows.count);
  react.wide = null;
}
// The grooves the elastics press into the skin (hosiery-pressure.js) lie along the skin's normals as the body was
// built. While a leg is led the skin is drawn by its offsets from that body, which carry a groove along without turning
// it: under a welt on a thigh turned 50 degrees its 2.6 mm would point 2 mm off, and jump there when the leg is let
// go. Each pressed vertex's groove is turned as its skin turns: by its share of each thigh's turn since the drag began.
// The rig's weights and subdivision rows are shared by all poses and builds.
let shares3, worker, pendingFit, anticipated, workerStance;
const preparedTissue=new WeakMap();
function pressureInputs() {
  const {L,R}=rawBody.legRig();
  return { levels:[H.S1,H.S2,H.S3].map(({n,col,w,rowStart})=>({n,col,w,rowStart})), thighs:[L.thigh,R.thigh] };
}
function disableWorker() { worker?.terminate(); worker=null; pendingFit=null; workerStance=null; }
export function warmPressure() {
  if (!rawBody.legRig || worker || typeof Worker!=='function') return;
  try {
    worker=new Worker(new URL('./support-worker.js',import.meta.url),{type:'module'});
    worker.onmessage=({data})=>{
      if (data.weights) { shares3 ??= data.weights; return; }
      if (pendingFit?.shape) preparedTissue.set(pendingFit.shape,data.tissue);
      else if (legDrag && pendingFit===legDrag) legDrag.prepared=data;
      pendingFit=null;
    };
    worker.onerror=worker.onmessageerror=disableWorker;
    worker.postMessage({...pressureInputs(),corners:packedFaces(H.faces1)});
  } catch { disableWorker(); }
}
function anticipateRelease(d) {
  if (!worker || pendingFit || !d.still || !d.legs.still || !d.drawn || d.sent) return;
  // Some vertices occur in both leg lists. Both visits must subtract the
  // immutable standing position, never the posed value written by the first.
  const rest=d.stood.base0, base0=rest.slice(), D0=new Float32Array(rest.length);
  for (const list of d.lists) for (const v of list) for (let k=3*v;k<3*v+3;k++) {
    D0[k]=d.lay[k]-rest[k]; base0[k]=d.lay[k];
  }
  try {
    // An arm moved aside by a high knee changes the hand clearance. Only
    // predict the tissue for a hanging-arm pose and consume it by surface identity.
    const tissue=params.arms==='down' && !armDrag && !aside;
    const stance=tissue && workerStance?.deref()!==d.stood ? lowerInputs(d.stood) : null;
    worker.postMessage({base0,D0,tissue,stance},[base0.buffer,D0.buffer]);
    if (stance) workerStance=new WeakRef(d.stood);
    d.sent=true; pendingFit=d;
  } catch { disableWorker(); }
}
function legShares3() {
  if (!shares3) {
    const {levels,thighs}=pressureInputs();
    shares3=pressureWeights(levels,thighs);
  }
  return shares3;
}
function turnPressed(R3, mask3) {
  const d = legDrag; if (!d?.drawn) return;
  const turns = ['L', 'R'].map(S => turnBetween(d.turn0[S], d.legs.J[S].D)); if (!turns.some(t => Math.abs(t.ang) > 1e-9)) return;
  const shares = legShares3();
  for (const layer of legwear.values()) {
    const pr = layer.cuffPressure; if (!pr?.affected?.length) continue;
    const N = pr.healthyNormals, own = pr.own;
    for (const v of pr.affected) {
      const e = own[v]; if (!e || !mask3[v]) continue;
      const o = 3 * v, x0 = N[o] * e, y0 = N[o + 1] * e, z0 = N[o + 2] * e; let x = x0, y = y0, z = z0;
      for (let k = 0; k < 2; k++) {
        const a = turns[k].ang * shares[k][v]; if (!a) continue;
        const [n0, n1, n2] = turns[k].axis, c = Math.cos(a), sn = Math.sin(a), dot = (n0 * x + n1 * y + n2 * z) * (1 - c);
        const rx = x * c + (n1 * z - n2 * y) * sn + n0 * dot, ry = y * c + (n2 * x - n0 * z) * sn + n1 * dot, rz = z * c + (n0 * y - n1 * x) * sn + n2 * dot; x = rx; y = ry; z = rz;
      }
      R3[o] += x - x0; R3[o + 1] += y - y0; R3[o + 2] += z - z0;
    }
  }
}
function writeReaction(lower, tissue, legs = false) {
  { const live = lipsLive(); if (live || lips.wasLive) react.stale = true; lips.wasLive = live; } // (a lip pulled, or just let go)
  const R = H.reaction, pose = react.pose ?? (lowState.on || legDrag || lipsLive() ? ZERO_POSE : null), pA = skinGeo.attributes.position, nA = skinGeo.attributes.normal, { start, list } = H.v3r;
  if (!pose || !R) {
    if (!react.written) return false;
    restoreWide();
    // back to the rest frame, exactly: the rest positions and normals, the shared proxy
    copySkin(react.normalVerts,P3,N3);
    const { forearm } = H.reaction ?? {};
    if (forearm && react.armsOut) copySkin(forearm.list3,P3,N3);
    for (const a of [pA, nA]) { markSkinRange(a, 3 * react.rows.start, 3 * react.rows.count); if (react.armsOut) markSkinRange(a, 3 * react.armRows.start, 3 * react.armRows.count); }
    react.armsOut = false;
    proxyGeo.setAttribute('position', new THREE.BufferAttribute(soft.local, 3));
    followLegs(H, null);
    react.written = false; react.zero = false; react.warp = null; react.version++;
    for (const layer of legwear.values()) layer.warp = null;
    lips.shown = lipsStill(); shadeLips(lips.shown);
    return true;
  }
  const last = react.last, now = [pose.left, pose.right, ...pose.turns.left.leg, ...pose.turns.right.leg, pose.turns.left.foot[0], pose.bend || 0, ...pose.spine??[0,0,0]];
  const W = reactArrays(), { D0, D1, D2, D3, R3, NR3 } = W, [, l1, l2, l3] = R.lists;
  // (a led leg's offsets and the belly's tissue lie over the skin the tissue's writer just wrote: they are written again)
  const lowWide = lowState.on ? lowState.wide : null;
  if (!lower && !legs && !react.stale && !(tissue && (legDrag || lowWide)) && react.written && now.every((v, i) => v === last[i])) {
    if (tissue) { proxyLegs(W, l1); return true; }
    return false;
  }
  if (pose === ZERO_POSE && react.zero && react.written && !lower && !react.stale) {
    writeLow(W); proxyLegs(W, l1);
    react.version++; react.warp = { D3, R3, NR3, mask: lowWide ? lowWide.mask3 : R.mask3, version: react.version, hand: handOnLegs(), changed: lowState.changed };
    for (const layer of legwear.values()) layer.warp = react.warp;
    return true;
  }
  last.set(now); react.stale = false; react.zero = pose === ZERO_POSE && !legDrag;
  // A hand hangs beside its thigh: where the thigh moves toward it, the forearm swings away as far.
  const probes = handProbes();
  for (const [s, side] of [['left', 1], ['right', -1]]) {
    const { entries, toward, reach } = probes[s]; let fx = 0, fz = 0, most = 0;
    postureOffsets(pose, D0, entries);
    entries.forEach((k, j) => {
      // the first millimetre of approach is left to the gap (the hands hang 6-8 mm off the thighs)
      const o = 3 * R.idx[k], ux = toward[2 * j], uz = toward[2 * j + 1], push = D0[o] * ux + D0[o + 2] * uz - .001;
      if (push > most) { most = push; fx = ux * push; fz = uz * push; }
    });
    const arm = pose.turns[s].arm;
    arm[0] = -fz / reach; arm[1] = 0; arm[2] = fx / reach;
  }
  postureOffsets(pose, D0, R.legEntries); addLegDrag(D0, R.legEntries);
  applyRows(H.S1, D0, D1, 3, l1);
  if (lowState.on) { const L = low.disp; for (let j=0;j<low.active.length;j++) { const i=low.active[j], o=3*i; D1[o] += L[o]; D1[o + 1] += L[o + 1]; D1[o + 2] += L[o + 2] + inhale * lowState.belly[i]; } }
  applyRows(H.S2, D1, D2, 3, l2); applyRows(H.S3, D2, D3, 3, l3);
  moveSkin(l3,R3,D3);
  restSkin(R.still,R3);
  const wide = legDrag ? legWide() : lowWide;
  if (wide) {
    applyRows(H.S3, D2, D3, 3, wide.list);
    restSkin(wide.still,R3);
    moveSkin(wide.list,R3,D3);
  } else restoreWide();
  drawLips(R3, D3);
  turnPressed(R3, wide ? wide.mask3 : R.mask3);
  if (lowState.on && low.squeeze) pressDrawn(low.squeeze, R3, lowState.dyn3, lowState.faces);
  accumulateNormals(H.faces3, R.faces, R3, NR3, R.normalVerts);
  copySkin(R.normalVerts,R3,NR3);
  if (wide) {
    accumulateNormals(H.faces3, wide.faces, R3, NR3, wide.normalVerts);
    copySkin(wide.normalVerts,R3,NR3);
    for (const a of [pA, nA]) markSkinRange(a, 3 * wide.rows.start, 3 * wide.rows.count);
    react.wide = wide;
  }
  // the forearms turn rigidly at the elbow, by their refined share: positions and normals turn together
  // (only while a hand has to make room, or once more to put them back)
  const { forearm } = R, L = H.landmarks, turning = pose.turns.left.arm.some(Boolean) || pose.turns.right.arm.some(Boolean);
  if (turning || react.armsOut) for (const v of forearm.list3) {
    if (!turning) { for (let q = start[v]; q < start[v + 1]; q++) { const r = 3 * list[q], o = 3 * v; pA.array[r] = P3[o]; pA.array[r + 1] = P3[o + 1]; pA.array[r + 2] = P3[o + 2]; nA.array[r] = N3[o]; nA.array[r + 1] = N3[o + 1]; nA.array[r + 2] = N3[o + 2]; } continue; }
    const o = 3 * v, side = P3[o] > 0 ? 0 : 1, w = forearm.share3[v], t = (side ? pose.turns.right : pose.turns.left).arm, c = (side ? L.rightElbow : L.leftElbow).position;
    const x = P3[o] - c[0], y = P3[o + 1] - c[1], z = P3[o + 2] - c[2], nx = N3[o], ny = N3[o + 1], nz = N3[o + 2];
    R3[o] = P3[o] + w * (t[1] * z - t[2] * y); R3[o + 1] = P3[o + 1] + w * (t[2] * x - t[0] * z); R3[o + 2] = P3[o + 2] + w * (t[0] * y - t[1] * x);
    let mx = nx + w * (t[1] * nz - t[2] * ny), my = ny + w * (t[2] * nx - t[0] * nz), mz = nz + w * (t[0] * ny - t[1] * nx); const l = Math.hypot(mx, my, mz) || 1;
    NR3[o] = mx / l; NR3[o + 1] = my / l; NR3[o + 2] = mz / l;
    for (let q = start[v]; q < start[v + 1]; q++) { const r = 3 * list[q]; pA.array[r] = R3[o]; pA.array[r + 1] = R3[o + 1]; pA.array[r + 2] = R3[o + 2]; nA.array[r] = NR3[o]; nA.array[r + 1] = NR3[o + 1]; nA.array[r + 2] = NR3[o + 2]; }
  }
  for (const a of [pA, nA]) { markSkinRange(a, 3 * R.rows.start, 3 * R.rows.count); if (turning || react.armsOut) markSkinRange(a, 3 * R.armRows.start, 3 * R.armRows.count); }
  react.armsOut = turning;
  proxyLegs(W, l1);
  followLegs(H, D0);
  react.normalVerts = R.normalVerts; react.rows = R.rows; react.armRows = R.armRows; react.written = true; react.version++;
  react.warp = { D3, R3, NR3, mask: wide ? wide.mask3 : R.mask3, version: react.version, hand: handOnLegs(), taut: Boolean(legDrag) };
  for (const layer of legwear.values()) layer.warp = react.warp;
  return true;
}
// ---- the labia (src/lips.js): closed as the body stands, opened by a spread thigh or a pull ---------------------------
// how far open each side is drawn: as the standing body has it (lipsStill), or as a led leg and a pulling hand leave it
const lipsStill = () => lips.flat ? [1, 1] : lipsOpen(params.legPose);
const lipsNow = () => { if (lips.flat) return [1, 1]; const o = legDrag ? [lipOpen(legDrawn('L')), lipOpen(legDrawn('R'))] : lipsOpen(params.legPose); return [Math.max(o[0], lips.pull[0]), Math.max(o[1], lips.pull[1])]; };
function stepLips(STEP) {
  for (let s = 0; s < 2; s++) {
    const g = lips.goal[s], d = g - lips.pull[s]; if (!d) continue;
    // (let go, a lip closes in a fifth of a second)
    lips.pull[s] = Math.abs(d) < .004 ? g : lips.pull[s] + d * (1 - Math.exp(-STEP * (d > 0 ? 45 : 16)));
  }
}
// The lips in the posture being drawn: as modelled plus the posture's offsets, closed as far as the thighs and the hand
// leave them; whatever else has moved the standing skin there (an elastic's groove: P3 less the stood body's lips) goes
// with them.
function drawLips(R3, D3) {
  const rest = H.lipRest; if (!rest) return;
  const O = H.lipOpen3, B = H.base3, { list } = rest, now = lips.shown = lipsNow(), f = lips.flat;
  for (let i = 0; i < list.length; i++) { const o = 3 * list[i], k = 3 * i; R3[o] = O[k] + D3[o]; R3[o + 1] = O[k + 1] + D3[o + 1]; R3[o + 2] = O[k + 2] + D3[o + 2]; }
  closeLips(rest, R3, now);
  for (let i = 0; i < list.length; i++) for (let c = 0; c < 3; c++) { const o = 3 * list[i] + c; R3[o] += P3[o] - (f ? O[3 * i + c] : B[o]); D3[o] = R3[o] - P3[o]; }
  shadeLips(now);
}
// Under briefs the lips are left as they are modelled: the garments are authored on that shape, and fitted over the
// closed lips their fabric (its vertices further apart than a lip is wide) lets them through. lips.flat: 1 under briefs.
// The skin the garments are fitted on (the shapes buildBody made, and the drawn skin) is moved between the two; closed,
// no fabric looks for its skin on what the lips hide (hiddenSkin). built: 'all' or 'wide' right after buildBody (what
// writeSkin will then write); else the worn garments have changed.
function coverLips(built = null) {
  const rest = H.lipRest; if (!rest) return;
  const briefs = H.lowerGarments[lowerSelection.briefs], flat = briefs && legwear.get(lowerSelection.briefs)?.state !== 'detached' ? 1 : 0; lips.flat = flat;
  for (const P of [P3, human.nat.p3]) if (flat) hiddenSkin.delete(P); else hiddenSkin.set(P, H.lipHidden);
  const O = H.lipOpen3, B = H.base3, { list } = rest;
  // Which of the two a shape has is read off it, where they differ most (the bra's fit swaps the supported shape for
  // ones made of it: human.sup), and it is laid off the one onto the other, not moved by their difference: there and back
  // must leave the skin bit for bit, or fabric as near one side as the other is fitted to another side than before
  // (tools/check-keep-undressed.mjs).
  let far = 0, at = 0; list.forEach((v, i) => { const d = Math.hypot(O[3 * i] - B[3 * v], O[3 * i + 1] - B[3 * v + 1], O[3 * i + 2] - B[3 * v + 2]); if (d > far) { far = d; at = i; } });
  const off = (P, k) => { const o = 3 * list[at], q = 3 * at; return Math.hypot(P[o] - (k ? O[q] : B[o]), P[o + 1] - (k ? O[q + 1] : B[o + 1]), P[o + 2] - (k ? O[q + 2] : B[o + 2])); };
  const lay = P => { const has = off(P, 1) < off(P, 0) ? 1 : 0; if (has === flat) return false;
    list.forEach((v, i) => { for (let c = 0; c < 3; c++) { const o = 3 * v + c, k = 3 * i + c; P[o] = (flat ? O[k] : B[o]) + (P[o] - (flat ? B[o] : O[k])); } }); return true; };
  for (const P of new Set([human.nat.p3, human.sup.p3, human.freeSupport.p3])) lay(P);
  if (built === 'all' || (off(P3, 1) < off(P3, 0) ? 1 : 0) === flat) return;
  // the drawn skin there, as writeSkin has it of the two shapes
  { const [sR, sL] = supDisplay, worn = human.sup.p3, bare = human.nat.p3; for (const v of list) { const k = 1 - (side3[v] > 0 ? sR : sL); for (let c = 0; c < 3; c++) { const o = 3 * v + c; P3[o] = worn[o] + (bare[o] - worn[o]) * k + d3[o]; } } }
  // (the normals of the skin about them turn with them: every vertex of a face that has one of theirs)
  const about = Uint32Array.from(new Set([...facesOf(list)].flatMap(f => [...H.faces3[f]])));
  accumulateNormals(H.faces3, facesOf(about).sort(), P3, N3, about); // (in the order a whole write adds them up: the same to the last bit)
  const pA = skinGeo.attributes.position, nA = skinGeo.attributes.normal, { start, list: rows } = H.v3r;
  for (const v of about) for (let q = start[v]; q < start[v + 1]; q++) { const r = 3 * rows[q], o = 3 * v; pA.array[r] = P3[o]; pA.array[r + 1] = P3[o + 1]; pA.array[r + 2] = P3[o + 2]; nA.array[r] = N3[o]; nA.array[r + 1] = N3[o + 1]; nA.array[r + 2] = N3[o + 2]; }
  for (const a of [pA, nA]) { a.clearUpdateRanges(); a.needsUpdate = true; }
  lips.shown = lipsStill(); shadeLips(lips.shown);
  react.stale = true; renderer.shadowMap.needsUpdate = true; invalidate();
}
// the closed cleft lies in its own shadow (src/skin.js: aShut)
function shadeLips(open) {
  const rest = H.lipRest; if (!rest || open[0] === lips.shaded[0] && open[1] === lips.shaded[1] && lips.shadedOn === rest) return;
  const A = skinGeo.attributes.aShut, { start, list } = H.v3r; if (lips.shadedOn !== rest) A.array.fill(0);
  for (let i = 0; i < rest.list.length; i++) { const v = rest.list[i], s = rest.side[i], x = rest.shade[i] * (1 - (s ? open[s > 0 ? 0 : 1] : (open[0] + open[1]) / 2)); for (let q = start[v]; q < start[v + 1]; q++) A.array[list[q]] = x; }
  A.clearUpdateRanges(); A.needsUpdate = true; lips.shaded = open.slice(); lips.shadedOn = rest;
}
// The side of the labia a point of the body's frame lies on (0 left, 1 right), within 5 mm of them as drawn; else -1.
export function lipAt(x, y, z) {
  const rest = H.lipRest; if (!rest) return -1;
  const P = react.written ? reactWork.R3 : P3; let best = 25e-6, side = -1;
  for (let i = 0; i < rest.list.length; i++) { const o = 3 * rest.list[i], d = (P[o] - x) ** 2 + (P[o + 1] - y) ** 2 + (P[o + 2] - z) ** 2; if (rest.side[i] && d < best) { best = d; side = rest.side[i] > 0 ? 0 : 1; } }
  return side;
}
// A hand draws one side open by `amount` (0..1); the other follows a third of the way. releaseLips lets go.
export function pullLips(side, amount) { lips.goal[side] = Math.min(1, Math.max(0, amount)); lips.goal[1 - side] = lips.goal[side] / 3; invalidate(); }
export function releaseLips() { lips.goal[0] = lips.goal[1] = 0; invalidate(); }
export const lipsDrawn = () => lips.shown.slice();
// Picking sees the moved legs and forearms: the simulated level-1 surface plus the refined offsets.
function proxyLegs(W, l1) {
  const { proxy, D1 } = W, { forearm } = H.reaction, L = H.landmarks, pose = react.pose;
  proxy.set(soft.local);
  for (const v of l1) { const o = 3 * v; proxy[o] += D1[o]; proxy[o + 1] += D1[o + 1]; proxy[o + 2] += D1[o + 2]; }
  if (react.armsOut) for (const v of forearm.list1) {
    const o = 3 * v, side = proxy[o] > 0 ? 0 : 1, w = forearm.share1[v], t = (side ? pose.turns.right : pose.turns.left).arm, c = (side ? L.rightElbow : L.leftElbow).position;
    const x = proxy[o] - c[0], y = proxy[o + 1] - c[1], z = proxy[o + 2] - c[2];
    proxy[o] += w * (t[1] * z - t[2] * y); proxy[o + 1] += w * (t[2] * x - t[0] * z); proxy[o + 2] += w * (t[0] * y - t[1] * x);
  }
  if (proxyGeo.attributes.position.array !== proxy) proxyGeo.setAttribute('position', new THREE.BufferAttribute(proxy, 3));
  else proxyGeo.attributes.position.needsUpdate = true;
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
  const tissue = low?.pins && !low.squeeze ? low : soft;
  const pins = bra.pins ?? (tissue.pins && !tissue.squeeze ? tissue.pins : null);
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
  else { h.kind = 'skin'; h.material = 'skin'; h.tension = tissue.hand?.taut ?? 0; }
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
export function bounce() { if (!H.support && jump < 0) { jump = 0; notify('bounce'); } soft.wake(); }
export function setBreathing(on) {
  if (motion.breathing!==Boolean(on)) { motion.breathing=Boolean(on); notify('breathing'); invalidate(); }
  return motion.breathing;
}
export function wakeSoft() { if (soft) soft.wake(); }

// ---- fixed-step simulation (sequenced by loop.js) ------------------------
// What the fixed steps of the current frame changed. Written here only; read by loop.js.
// legs: the lower tissue stepped.
export const changes = { skin: false, cloth: false, lower: false, legs: false };
let liveRevision=0;
export function beginFrame() { changes.skin = changes.cloth = changes.lower = changes.legs = false; }
// Body motion and the eased garment support. Returns whether the body is moving.
export function stepBody(STEP) {
  const moving = updateBody(STEP);
  if (moving) { soft.wake(1); low?.wake(1); }
  soft.body = H.legRig ? H : null;
  soft.dragging = Boolean(legDrag || armDrag);
  soft.liveCage = legDrag?.drawn ? legDrag.lay : armDrag?.lay ?? null;
  soft.liveRevision=liveRevision;
  soft.setGravity(body.matrixWorld);
  if (low) { low.body = soft.body; low.dragging = soft.dragging; low.liveCage=soft.liveCage; low.liveRevision=liveRevision; low.setGravity(body.matrixWorld, H.support ? 0 : H.roll ?? 0); }
  if (H.legRig && (moving || supportAt !== H || legDrag || react.pose)) {
    const d = legDrag?.drawn ? legDrag : null;
    footLoads(H, body.matrixWorld, support, d, react.pose ? reactArrays().D0 : null);
    if (motion.y > 0) support.L.load = support.R.load = 0;
    if (low) {
      low.load[0] = support.L.load * (.8 + .2*support.L.ball);
      low.load[1] = support.R.load * (.8 + .2*support.R.ball);
    }
    supportAt = moving || legDrag || react.pose ? null : H;
  }
  if (armDrag?.goal) followGoal(1);
  stepLips(STEP);
  if (low) followPosture();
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
      if(layer.state==='detached') { (layer.asset.alphaMode ? scene : surfaces).attach(layer.mesh); coverLips(); }
      onLayerState(layer);
    }
  }
  if (moving || soft.awake > 0 || bra.pins) bra.wake(.5);
  const stepped = soft.step(STEP, body.matrixWorld);
  if (stepped) { changes.skin = true; mapReady = false; }
  if (low?.step(STEP, body.matrixWorld)) changes.legs = true;
  if (bra.awake > 0 || bra.pins) {
    if (bra.state !== 'on' && !mapReady) { rmap.build(soft.local, H.n1); mapReady = true; }
    const t = armDrag && performance.now();
    bra.step(STEP, body.matrixWorld, soft, rmap); changes.cloth = true;
    if (armDrag) armDrag.cost.bra += performance.now() - t;
  }
  measureHeld();
}
// Write what the steps changed into the drawn buffers. Returns whether the flush was fading this frame.
export function finishFrame(elapsed) {
  if (legDrag) anticipateRelease(legDrag);
  studioLook();
  if (skinMat.userData.touch?.(elapsed,body,soft,low)) invalidate();
  const activity=skinMat.userData.uniforms.uActivity;
  const effort=Math.min(1,(jump>=0 || legDrag || armDrag || held?.tension>0 ? 1:0)+.2*Math.abs(motion.yawV));
  activity.value=THREE.MathUtils.damp(activity.value,effort,effort>activity.value?3:.6,elapsed);
  const fitLayers = changes.skin && changes.cloth && soft.squeeze && bra.state !== 'off';
  if (changes.skin) { writeSkin('live', fitLayers); proxyGeo.attributes.position.needsUpdate = true; }
  const legs = updateLow(changes.legs);
  if (showStrain && !changes.skin && legs) updateLowStrain();
  if (!react.pose && !react.written && !lowState.on && !legDrag && !lipsLive()) { if(changes.lower) for(const layer of legwear.values()){syncHosePressure(layer);layer.update();} }
  else {
    // the cuffs press the rest skin first; the posture and the lower tissue then move skin and fabric together
    if (changes.lower) for (const layer of legwear.values()) syncHosePressure(layer);
    if (writeReaction(changes.lower, changes.skin, legs)) changes.skin = true;
    if (changes.lower) for (const layer of legwear.values()) layer.update();
  }
  const hosiery=legwear.get(lowerSelection.hosiery);
  if(hosiery?.pantyhose && hosiery.fitOver(legwear.get(lowerSelection.briefs)??null,legwear.get(lowerSelection.belt)??null))changes.lower=true;
  // fabric still drawn over an earlier posture of the legs
  const warp = react.warp ? react.warp.version : -1;
  for (const layer of legwear.values()) if (layer.mesh.visible && layer.state !== 'detached' && layer.drawnWarp !== warp) { layer.warp = react.warp; layer.redraw(); changes.lower = true; }
  if (armDrag && (armDrag.dirty || changes.skin)) { const moved = armDrag.dirty && !armDrag.led; writeArm(changes.skin); if (moved) notify('arm'); }
  if (headVisible() && head.step?.(elapsed)) { renderer.shadowMap.needsUpdate=true; invalidate(); }
  if (legDrag && legDrag.told === false) {
    if (showStrain) updateHipStrain();
    legDrag.told = true; notify('leg');
  }
  const wasFlushing = flushing || !!cuffTrace;
  if (flushing) updateFlush(elapsed);
  if (cuffTrace) updateCuffTrace(elapsed);
  if (changes.cloth) {
    braMesh.geometry.attributes.position.needsUpdate = true;
    braMesh.geometry.setDrawRange(0, bra.seamOpen ? bra.index.length - bra.seamIndexCount : bra.index.length);
    const t = armDrag && performance.now();
    // while an arm is dragged the garment fits to the skin as drawn (the arm where it is now)
    if (!fitLayers) braView.update(soft.squeeze, body.matrixWorld, armDrag ? armWork.A3 : P3, armDrag ? armWork.AN3 : N3);
    if (armDrag) armDrag.cost.bra += performance.now() - t;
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
export function setBand(band) { params.band = band; fitUpperBody(); }
// Lower-body and waist sliders (human.js: SHAPE_KEYS, -1..1): rebuilt at the next frame.
export function setLegs(values) { Object.assign(params.legs, values); legsQueued = true; }
// The stance (one of stanceIds): rebuilt at the next frame like a lower-body change; what is worn stays
// as it is and is fitted again.
export function setStance(stance) { if (!params.support && params.stance === stance && !params.legPose) return; params.support=null; params.stance = stance; params.legPose = null; legsQueued = true; }
function supportLegs(base,kind) {
  const F=legFrames(base.legRig(),base);
  const a=S=>({...F[S].a,abduct:3,flex:kind==='sit'?90:0,
    knee:kind==='sit'?90:kind==='kneel'?91.2:0,pitch:kind==='kneel'?50:0});
  return {L:a('L'),R:a('R')};
}
export function setSupport(kind) {
  if (!['sit','kneel','lie'].includes(kind) || !H.legRig) return;
  jump=-1; dip=motion.y=motion.yV=0;
  params.stance='natural'; params.support=kind;
  setLegPose(supportLegs(restOf(H),kind));
}
// The leg pose (human.js: withLegPose; null: the legs as the stance has them): rebuilt like a stance change. Choosing a
// stance drops it.
export function setLegPose(pose) { params.legPose = pose; legsQueued = true; }
// The arm pose (one of armIds, or each arm's angles: human.js withArms): rebuilt like a stance change.
export function setArms(arms) { if (params.arms === arms) return; params.arms = arms; legsQueued = true; }

// Load one validated studio edit in a single fit. Wardrobe state stays live.
export function applyEdit(pose,model,style) {
  notify('release');
  finishPreview();
  legDrag=armDrag=null; bra.follow=null;
  if (pose) {
    jump=-1; dip=motion.y=motion.yV=0;
    Object.assign(params,{stance:pose.stance,support:pose.support,legPose:pose.legPose,arms:pose.arms});
    setBreathing(pose.breathing);
  }
  if (model) {
    const {look:appearance,...shape}=model;
    Object.assign(params,shape); Object.assign(look,appearance);
    rawBody=style;
    legsQueued=rebuildQueued=false;
    fitUpperBody();
  } else {
    legsQueued=true;
    rebuildIfQueued();
  }
}

// Replay targets go through the live joint and collision limits. Unlike a
// complete pose, an intermediate joint sample does not rebuild the outfit.
export function driveJoint(kind,side,angles) {
  if (kind==='arm') {
    if(!armDrag) beginArmDrag(side,null);
    if(armDrag?.side===side) armDrag.goal=limitArm(angles);
  } else {
    if(!legDrag) beginLegDrag(side,null);
    if(legDrag?.side===side) { legDrag.goal=angles; legDrag.still=false; }
  }
  invalidate();
}

// ---- dragging an arm -----------------------------------------------------------------------------------------
// One arm follows the pointer (src/reach.js): its wrist (taken by the hand or forearm) or its elbow (by the upper arm). While
// it moves only what it moves is redrawn, the way the pull reaction draws the legs: the arms laid as withArms lays them
// (human.js: layArms), their level-0 offsets from the body drawn when the drag began refined to the drawn skin, its normals,
// the picking proxy, and the worn upper garment's anchors (Bra.follow). Letting go makes the angles the arm pose and
// rebuilds the body (setArms): the same skin, now with every garment fitted again.
let armDrag = null, armWork = null;
// lazy: a pointer that moves the held joint's target by less than SAME (m) leaves an arm at rest where it is
const SAME = 1e-4;
// side 'L' or 'R'; which 'wrist' or 'elbow'. Returns where that joint is drawn (body frame).
export function beginArmDrag(side, which) {
  const rig = H.armRig?.(); if (!rig) return null;
  const down = H.armsDown ?? H, X = restOf(down), a = H.arms, style = styleOf(X);
  const def = a == null || a === 'down' ? null : typeof a === 'string' ? H.armPoses[a] : a;
  const arms = { L: def?.L ?? null, R: def?.R ?? null }, start = armAngles0(H, side); arms[side] = start;
  const reachArm = new Reach(rig, style, H, X.legDrop ?? 0, side, start, H.armPoses.vee.L);
  armDrag = { ...drawnArms(rig, [side], arms, down), side, which, reach: reachArm };
  const j = reachArm.joints();
  // the picking proxy's bounds, once: as they are, and wherever the arm can reach from its shoulder
  proxyGeo.computeBoundingSphere();
  const sphere = proxyGeo.boundingSphere, shoulder = new THREE.Vector3(...j.shoulder), arm = reachArm.upperLength + reachArm.table[0][2] + .25;
  sphere.radius = Math.max(sphere.radius, sphere.center.distanceTo(shoulder) + arm);
  return j[which];
}
// What draws arms where they are led (writeArm), for the arms of `sides` at angles `arms` over `down` (H with its arms
// hanging): the lists refined, the work arrays, the upper garment following.
function drawnArms(rig, sides, arms, down) {
  // what may move: these arms' points, the smoothed shoulders and the neck's cap, refined
  const m0 = new Uint8Array(H.n0); for (const side of sides) for (const v of rig.lists[side]) if (v < H.n0) m0[v] = 1;
  for (const v of rig.shoulders.region) m0[v] = 1; for (const { loop, ring, ci } of rig.caps) { for (const v of loop) m0[v] = 1; for (const v of ring) m0[v] = 1; m0[ci] = 1; }
  const l0 = []; for (let v = 0; v < H.n0; v++) if (m0[v]) l0.push(v);
  const l1 = reach(H.S1, m0), l2 = reach(H.S2, l1.mask), l3 = reach(H.S3, l2.mask);
  // the normals that change: at the corners of the faces that move, each summed over all its faces
  const corner = new Uint8Array(H.n3); for (const f of facesOf(l3.list)) for (const v of H.faces3[f]) corner[v] = 1;
  const normalVerts = []; for (let v = 0; v < H.n3; v++) if (corner[v]) normalVerts.push(v);
  const faces = facesOf(normalVerts);
  let first = Infinity, last = -1;
  for (const v of normalVerts) for (let q = H.v3r.start[v]; q < H.v3r.start[v + 1]; q++) { first = Math.min(first, H.v3r.list[q]); last = Math.max(last, H.v3r.list[q]); }
  // the offsets start at zero everywhere (a list refined reads its neighbours'); A3, AN3: the skin as drawn
  if (armWork?.n3 !== H.n3) armWork = { n3: H.n3, D0: new Float32Array(3 * H.n0), D1: new Float32Array(3 * H.n1), D2: new Float32Array(3 * H.n2), D3: new Float32Array(3 * H.n3), A3: new Float32Array(3 * H.n3), AN3: new Float32Array(3 * H.n3) };
  else for (const k of ['D0', 'D1', 'D2', 'D3']) armWork[k].fill(0);
  armWork.A3.set(P3); armWork.AN3.set(N3);
  bra.follow = armWork.D1;
  return { arms, down, lay: down.base0.slice(), l0: Uint32Array.from(l0), l1: l1.list, l2: l2.list, l3: l3.list, faces,
    normalVerts: Uint32Array.from(normalVerts), rows: { start: first, count: last - first + 1 }, dirty: true, H, last: null, still: false,
    cost: { reach: 0, pose: 0, refine: 0, pick: 0, bra: 0 } };
}
// The held joint toward a point (body frame); the arm moves as far as it may (src/reach.js).
export function moveArmDrag(point) {
  if (!armDrag) return;
  const d = armDrag, { reach: r, which, side } = d, before = r.state, last = d.last;
  // the same point again (the physics steps of one frame; the figure's own sway moves it by less than SAME): nothing to do
  // once the arm has got there, or as far as the body lets it (a step cut short by STEP goes on toward it)
  if (d.still && Math.hypot(last[0] - point[0], last[1] - point[1], last[2] - point[2]) < SAME) return;
  const t = performance.now(), a = which === 'wrist' ? r.toWrist(point) : r.toElbow(point);
  d.cost.reach += performance.now() - t;
  const moved = a !== before && ARM_KEYS.some(k => a[k] !== before[k]);
  d.last = point.slice(); d.still = !moved || !r.held && !r.capped;
  if (moved) { d.arms[side] = a; d.dirty = true; bra.wake(.5); invalidate(); }
}
// Letting go: the angles become the arm pose (both arms as they are drawn).
export function endArmDrag() {
  if (!armDrag || armDrag.led) return;
  if (armDrag.goal) followGoal(FOLLOW);
  const { arms } = armDrag; armDrag = null; bra.follow = null;
  reposed = true; setArms({ L: arms.L, R: arms.R });
}
// For the checks (debug.js): the drag in progress ({side, which, state, joints(), cost}) or null; cost: the ms its frames
// spent so far following the pointer (reach), posing the arm (pose), refining it into the drawn skin and its normals
// (refine), on the picking proxy (pick) and on the upper garment (bra).
export const armDragNow = () => armDrag && !armDrag.led && { side: armDrag.side, which: armDrag.which, state: { ...armDrag.reach.state }, joints: () => armDrag.reach.joints(), cost: { ...armDrag.cost } };
// ---- one angle of an arm, from the panel ----
// A slider held: the arm is drawn as a drag draws it (a drag that holds no joint, which === null), moving toward the
// angles asked for (`goal`, inside the limits: src/pose.js limitArm, the angle just set kept and the others fitted round
// it) one step of the physics at a time (src/reach.js: advance, so as far as the body lets it, and no joint further than
// STEP a step). Let go (endArmDrag), the rest of the way is gone at once and the arm pose rebuilt.
export function setArmAngle(side, key, value) {
  if (armDrag && (armDrag.side !== side || armDrag.which !== null)) return;
  if (!armDrag) { rebuildIfQueued(); beginArmDrag(side, null); if (!armDrag) return; }
  armDrag.goal = limitArm({ ...armDrag.goal ?? armDrag.reach.state, [key]: value }, key, rawBody);
}
// Each arm's angles as the panel shows them: the goal while a slider moves it, else as drawn.
export const armNow = side => armDrag?.side === side ? { ...armDrag.goal ?? armDrag.reach.state } : armAngles0(H, side);
// Each arm's angles as it is drawn now (a slider's arm on its way, an arm a led leg leads aside)
export const armDrawn = side => armDrag ? { ...(armDrag.reach && armDrag.side === side ? armDrag.reach.state : armDrag.arms[side] ?? armAngles0(H, side)) } : armAngles0(H, side);
// lazy: a slider let go goes the rest of the way in at most FOLLOW steps (1.5 m of the wrist), then stops where it got
const FOLLOW = 80;
function followGoal(steps) {
  const d = armDrag, r = d.reach;
  for (let n = 0; n < steps && d.goal; n++) {
    const before = r.state, a = r.advance(d.goal);
    if (a !== before) { d.arms[d.side] = a; d.dirty = true; }
    // there, or held back by the body: the slider shows where the arm stopped
    if (a === before || !r.capped) d.goal = null;
  }
  if (d.dirty) { bra.wake(.5); invalidate(); }
}
// The arm as it is now, into the drawn skin, its normals and the picking proxy.
// skin: the simulated skin was written this frame (writeSkin: P3 and N3 where it is live).
function writeArm(skin) {
  const d = armDrag, W = armWork, { D0, D1, D2, D3, A3, AN3 } = W, base = d.H.base0, lay = d.lay, c = d.cost;
  // (the vertex lists are read by index: Safari's engine runs for-of over a typed array slowly)
  if (skin) for (let j = 0, L = live.verts; j < L.length; j++) { const o = 3 * L[j]; for (let k = o; k < o + 3; k++) { A3[k] = P3[k]; AN3[k] = N3[k]; } }
  let t = performance.now();
  layArms(d.down, d.arms, lay);
  if (d.dirty && !legDrag?.drawn) liveRevision++;
  c.pose += performance.now() - t; t = performance.now();
  for (let j = 0, L = d.l0; j < L.length; j++) { const o = 3 * L[j]; D0[o] = lay[o] - base[o]; D0[o + 1] = lay[o + 1] - base[o + 1]; D0[o + 2] = lay[o + 2] - base[o + 2]; }
  applyRows(H.S1, D0, D1, 3, d.l1); applyRows(H.S2, D1, D2, 3, d.l2); applyRows(H.S3, D2, D3, 3, d.l3);
  for (let j = 0, L = d.l3; j < L.length; j++) { const o = 3 * L[j]; A3[o] = P3[o] + D3[o]; A3[o + 1] = P3[o + 1] + D3[o + 1]; A3[o + 2] = P3[o + 2] + D3[o + 2]; }
  accumulateNormals(H.faces3, d.faces, A3, AN3, d.normalVerts);
  const pA = skinGeo.attributes.position, nA = skinGeo.attributes.normal, { start, list } = H.v3r, dp = pA.array, dn = nA.array;
  for (let j = 0, L = d.normalVerts; j < L.length; j++) { const v = L[j], o = 3 * v; for (let q = start[v]; q < start[v + 1]; q++) { const r = 3 * list[q]; dp[r] = A3[o]; dp[r + 1] = A3[o + 1]; dp[r + 2] = A3[o + 2]; dn[r] = AN3[o]; dn[r + 1] = AN3[o + 1]; dn[r + 2] = AN3[o + 2]; } }
  for (const at of [pA, nA]) markSkinRange(at, 3 * d.rows.start, 3 * d.rows.count);
  c.refine += performance.now() - t; t = performance.now();
  const pr = reactArrays().proxy;
  if (proxyGeo.attributes.position.array !== pr) { pr.set(proxyGeo.attributes.position.array); proxyGeo.setAttribute('position', new THREE.BufferAttribute(pr, 3)); }
  const at = soft.local; for (let j = 0, L = d.l1; j < L.length; j++) { const o = 3 * L[j]; pr[o] = at[o] + D1[o]; pr[o + 1] = at[o + 1] + D1[o + 1]; pr[o + 2] = at[o + 2] + D1[o + 2]; }
  proxyGeo.attributes.position.needsUpdate = true;
  c.pick += performance.now() - t;
  renderer.shadowMap.needsUpdate = true; d.dirty = false;
}

// ---- dragging a leg ------------------------------------------------------------------------------------------
// One leg follows the pointer (src/legs.js): its ankle (taken by the shin or the foot) or its knee. The other leg stands:
// as the led foot leaves the floor it comes in under the body, and the figure moves so that its sole stays where it
// stood. (A leg taken while the other foot is in the air: nothing stands, the figure hangs where it is.) While it moves the legs are drawn the way the pull reaction draws them: their level-0 offsets from the body
// drawn when the drag began join the reaction's (addLegDrag), so the skin, the lower tissue, the legwear over it, the
// picking proxy and the loose garments' collider all follow. Letting go makes the angles the leg pose and rebuilds the
// body (setLegPose).
// side 'L' or 'R'; which 'ankle' or 'knee'. Returns where that joint is drawn (body frame).
const legAt = new THREE.Vector3();
export function beginLegDrag(side, which) {
  const rig = H.legRig?.(); if (!rig || !H.reaction || !H.fullBody) return null;
  // (the weight is taken with the arms as asked for: one led aside by a leg would move it, and so the leg that led it)
  const stood = H.legBase ?? H.armsDown ?? H, asked = aside ? withArms(H.armsDown, params.arms).base0 : H.base0, legs = new Legs(rig, stood, params.legPose ?? null, asked, H.support ? H : null);
  const joint = legs.take(side)[which], lay = asked.slice();
  legDrag = { side, which, legs, lay, stood, turn0: { L: legs.J.L.D.slice(), R: legs.J.R.D.slice() }, off: new Float32Array(3 * H.n0), lists: [rig.L.list, rig.R.list], from: JSON.stringify(legs.pose()), world: null, last: null, still: false, raised: H.raised ?? null,
    soles: Uint32Array.from([...rig.L.sole, ...rig.R.sole], v => H.reaction.at[v]),
    shift0: stood.poseShift ?? 0, shiftX: H.poseShift ?? 0, shiftZ: H.poseShiftZ ?? 0, lift: H.poseLift ?? 0 };
  proxyGeo.computeBoundingSphere();
  const sphere = proxyGeo.boundingSphere, f = legs.F[side], hip = new THREE.Vector3(...f.hip);
  sphere.radius = Math.max(sphere.radius, sphere.center.distanceTo(hip) + Math.hypot(...f.knee.map((x, c) => x - f.hip[c])) + Math.hypot(...f.ankle.map((x, c) => x - f.knee[c])) + .35);
  return joint;
}
// The held joint toward a point (body frame, as the figure stands now): the leg goes there in the frames that follow
// (stepLegDrag). The point is kept where it is on the stage: the figure moves under it as the weight shifts.
export function moveLegDrag(point) { if (legDrag) { (legDrag.world ??= new THREE.Vector3()).set(...point).applyMatrix4(body.matrixWorld); invalidate(); } }
// A led leg's angles set (src/legs.js: LEG_KEYS; a slider's), as far as they may go.
export function setLegDrag(angles) { if (legDrag) { legDrag.legs.set(angles); legDrag.still = false; invalidate(); } }
// Once a frame: the led leg a step toward the pointer, the standing leg under the body, both into the drawn offsets and
// the figure's place. Returns whether anything is still moving.
function stepLegDrag() {
  const d = legDrag; if (!d) return false;
  const { legs, last } = d, at = d.world && legAt.copy(d.world).applyMatrix4(toBody.copy(body.matrixWorld).invert()), point = at && [at.x, at.y, at.z];
  let moved = false;
  if (d.goal) {
    // a slider's angles: a step toward them; there, or held back by the limits, the floor or the body, they are done
    const before = legs.a[d.side], a = legs.set(d.goal, d.key);
    moved = a !== before && LEG_ANGLES.some(k => a[k] !== before[k]);
    if (!moved || !legs.held && !legs.capped) d.goal = null;
    d.still = !d.goal;
  } else if (point && !(d.still && last && Math.hypot(last[0] - point[0], last[1] - point[1], last[2] - point[2]) < SAME)) {
    const before = legs.a[d.side], a = d.which === 'ankle' ? legs.toAnkle(point) : legs.toKnee(point);
    moved = a !== before && LEG_ANGLES.some(k => a[k] !== before[k]);
    d.last = point.slice(); d.still = !moved || !legs.held && !legs.capped;
  }
  if (!moved && legs.still && d.drawn) return false;
  const settling = legs.settle(d.lay), base = H.base0, { off, lay } = d;
  liveRevision++;
  d.sent=false;
  let highest=-Infinity;
  for (const list of d.lists) for (let k = 0; k < list.length; k++) {
    const o = 3 * list[k];
    off[o] = lay[o] - base[o]; off[o + 1] = lay[o + 1] - base[o + 1]; off[o + 2] = lay[o + 2] - base[o + 2];
    if(H.support)highest=Math.max(highest,lay[o+1]);
  }
  d.highest=highest;
  d.shiftX = d.shift0 + legs.shift[0]; d.shiftZ = legs.shift[1]; d.lift = legs.lift; d.drawn = true;
  d.raised = legs.free ? 'both' : legs.low(lay, d.side) > legs.floor + .005 ? (d.side === 'L' ? 'left' : 'right') : null;
  leadArms(d);
  react.stale = true; renderer.shadowMap.needsUpdate = true; invalidate(); d.told = false; d.repose = true;
  return moved || settling || !d.still;
}
// The arms a led leg comes to, led aside as the leg pose let go will have them (armsAside), drawn the way an arm drag
// draws its arm, led by nothing (armDrag.led; side and which null; sides: the arms drawn so).
function leadArms(d) {
  const led = armsAside(d.stood, d.lay, params.arms);
  if (!led || !armDrag && !led.aside && !aside || armDrag && !armDrag.led) return;
  const now = armDrag?.arms ?? { L: armAngles0(H, 'L'), R: armAngles0(H, 'R') }, moved = S => ARM_KEYS.some(k => now[S][k] !== led[S][k]);
  // an arm is drawn from the first frame it is not as the body has it
  const sides = ['L', 'R'].filter(S => armDrag?.sides.includes(S) || moved(S));
  if (!sides.some(moved)) return;
  if (sides.length > (armDrag?.sides.length ?? 0)) armDrag = { ...drawnArms(H.armRig(), sides, now, H.armsDown ?? H), sides, side: null, which: null, reach: null, led: true };
  armDrag.arms = { L: led.L, R: led.R }; armDrag.dirty = true; bra.wake(.5);
}
// the led legs' level-0 offsets added to a reaction's (out: 3 * n0), over its entries
function addLegDrag(out, entries) {
  if (!legDrag?.drawn) return;
  const { off } = legDrag, idx = H.reaction.idx;
  for (let e = 0; e < entries.length; e++) { const o = 3 * idx[entries[e]]; out[o] += off[o]; out[o + 1] += off[o + 1]; out[o + 2] += off[o + 2]; }
}
// Letting go: the weight settles over the standing foot, and the angles become the leg pose.
export function endLegDrag() {
  const d = legDrag; if (!d) return;
  // lazy: a slider let go goes the rest of its way in at most 120 steps (2.4 m of a joint), then stops where it got
  for (let n = 0; n < 120 && d.goal; n++) stepLegDrag();
  // Don't move an already planted foot an extra solver step on pointer-up.
  for (let it = 0; it < 40 && !d.legs.still && d.legs.settle(d.lay); it++);
  const pose = d.legs.pose(); legDrag = null; react.stale = true;
  if (armDrag?.led) { armDrag = null; bra.follow = null; }
  if (JSON.stringify(pose) === d.from) { invalidate(); return; }
  anticipated=d.prepared ? {stood:d.stood,data:d.prepared} : null;
  reposed = true; setLegPose(pose);
}
// ---- one angle of a leg, from the panel ----
// A slider held: the leg is led as a drag leads it, by no joint (which === null), toward the angles asked for (`goal`) a
// step a frame (src/legs.js: set, so as far as the limits, the floor and the body let it). Let go: endLegDrag.
export function setLegAngle(side, key, value) {
  if (legDrag && (legDrag.side !== side || legDrag.which !== null)) return;
  if (!legDrag) { rebuildIfQueued(); beginLegDrag(side, null); if (!legDrag) return; }
  // Retain the requested angles during a sweep. A temporary knee bend must
  // not become the target of the next input event from this slider.
  if (legDrag.key !== key) {
    legDrag.key = key;
    legDrag.initial = legDrag.goal ?? legDrag.legs.a[side];
  }
  legDrag.goal = { ...legDrag.initial, [key]: value }; legDrag.still = false; invalidate();
}
// Each leg's angles as the panel shows them (src/legs.js: LEG_KEYS, from the natural stance): where a slider leads it,
// else as it was put (a leg that only bears the weight meanwhile shows as it was put).
export const legNow = side => legDrag?.side === side ? { ...legDrag.goal ?? legDrag.legs.a[side] }
  : { ...(params.legPose?.[side] ?? legFrames(H.legRig(), H.legBase ?? H.armsDown ?? H)[side].a) };
// Each leg's angles as it is drawn now (a led leg on its way; the weight-bearing leg's own while the other foot is up)
export const legDrawn = side => legDrag ? { ...legDrag.legs.a[side] } : params.legPose?.stand?.side === side ? { ...params.legPose.stand.a } : legNow(side);
// For the checks (debug.js): the leg drag in progress ({side, which, state, pose, joints(), held: kept back by the limits,
// the floor or the body, target: where the held joint is led, body frame}) or null.
export const legDragNow = () => legDrag && { side: legDrag.side, which: legDrag.which, state: { ...legDrag.legs.a[legDrag.side] }, pose: legDrag.legs.pose(), joints: () => legDrag.legs.joints(), held: !!legDrag.legs.held, target: legDrag.last?.slice() ?? null };
export const loadStyle = id => loadBodyStyle(rawBody, id);
export function useStyle(next) { rawBody = next; fitUpperBody(); }

export function setGarment(id) {
  if (params.garment === id && bra.state === 'on') return;
  notify('release'); params.garment = id; params.bra = 'print';
  dressBra(); writeSkin('wide');
}
// A size for the upper garment (chosen, or measured again when automatic sizing is switched on): worn, it is
// put on again in that size; loose or off it stays as it is and the size waits for redress.
function wearSize(changed) {
  if(changed && bra.state==='on'){notify('release');dressBra();writeSkin('wide');}
  notify('sizing');
}
export function setBraBand(band) {
  params.autoBraSize=false;
  const changed=band!==params.braBand;params.braBand=band;wearSize(changed);
}
export function setBraCup(cup) {
  params.autoBraSize=false;
  const changed=cup!==params.braCup;params.braCup=cup;wearSize(changed);
}
export function setAutoBraSize(on) {
  params.autoBraSize=on;
  wearSize(matchBraToBody());
}
// Put the upper garment back on: the only control that does (besides choosing a garment, setGarment).
export function redress() { notify('release'); dressBra(); writeSkin('wide'); }

// Choose a lower-wear item for one category (id 'none' takes it off). Choosing the worn item restores it.
export function chooseLower(kind, id) {
  notify('release');
  const old=legwear.get(lowerSelection[kind]);
  if(kind==='hosiery' && cuffTrace)updateCuffTrace(Infinity);
  if(id==='none' && old?.legCuffs && old.cuffPressure?.applied && dressed() && !showStrain){
    const {affected,own}=old.cuffPressure;
    const verts=Uint32Array.from(affected).filter(v=>own[v]<-.0001);
    if(verts.length)cuffTrace={body:H,verts,age:0,depth:Float32Array.from(verts,v=>-own[v])};
  }
  if(old) {
    redressLower(old);
    if(id===lowerSelection[kind]) { syncHosePressure(old); old.update(); notify('lower'); invalidate(); return; }
    old.mesh.visible=false; syncHosePressure(old);
    if (old.hose && old.asset.baseId) {
      old.mesh.removeFromParent(); old.dispose(); legwear.delete(old.asset.id);
    }
  }
  lowerSelection[kind]=id==='none' ? null : id;
  coverLips();
  if (lowerSelection[kind]) fitLower(id);
  notify('lower'); invalidate();
}
// The stocking's last tearing pull, taken back (Legwear.undoTear); canUndoTear: whether there is one.
const tornHose=()=>{const layer=legwear.get(lowerSelection.hosiery);return layer?.pulls?.length?layer:null;};
export const canUndoTear=()=>Boolean(tornHose());
export function undoTear() {
  const layer=tornHose();if(!layer)return;
  notify('release');layer.undoTear();
  syncHosePressure(layer);layer.update();renderer.shadowMap.needsUpdate=true;notify('lower');invalidate();
}
// The groove under brief leg openings on (default) or off, for before/after views (debug.js).
export function setLegOpeningMarks(on) {
  legOpenings.press=on;
  for(const layer of legwear.values())if(layer.briefs){syncHosePressure(layer);layer.update();}
  invalidate();
}
// The hosiery's yarn, in denier (Legwear.setDenier).
export function setHoseDenier(value) {
  hoseDenier=value;
  for (const layer of legwear.values()) if (layer.hose) layer.setDenier(hoseDenier);
  invalidate();
}
// A change to an opening cuts a new pattern. Dye, gloss, knit and elastic leave damage intact.
export function setHoseLook(key, value) {
  const recut = key==='toe' && footCut(hoseLook.toe)!==footCut(value);
  hoseLook[key]=value;
  const id=lowerSelection.hosiery, layer=legwear.get(id);
  if (!layer) return;
  if (recut) {
    chooseLower('hosiery','none');
    chooseLower('hosiery',id);
    return;
  }
  setHosieryLook(layer,hoseLook);
  if (key==='welt' && layer.legCuffs) {
    layer.welt=value; layer.cuffRevision=(layer.cuffRevision??0)+1;
    syncHosePressure(layer); layer.update();
  }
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
  studioLook();
  skinMat.userData.uShowStrain.value = Number(showStrain); braView.setStrainVisible(showStrain);
  for (const layer of legwear.values()) layer.setStrainVisible(showStrain);
}
export function refreshStrain() { if (showStrain) { updateHipStrain(); updateSkinStrain(); } }
