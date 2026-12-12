// Pointer and keyboard interaction: picking, tools, drags on skin / garment / lower wear, the whole-hand
// and two-finger grips (posing the glove), and the canvas feedback that goes with them
// (cursor class, contact marker, tool hint).
import * as THREE from 'three';
import { smooth, restOf } from '../human.js';
import { applyRows } from '../subdiv.js';
import { nippleParams } from '../paint.js';
import { HandContact } from '../hand-contact.js';
import { canvas, camera, scene, surfaces, body, handView, invalidate, onChange } from './stage.js';
import * as figure from './figure.js';
import * as view from './view.js';
import * as rings from './rings.js';

const handContact = new HandContact();
const plane = new THREE.Plane(), tmp = new THREE.Vector3(), armAt = new THREE.Vector3();
const handHints = { hold:'按住一侧，整手包握', squeeze:'按住衣物或皮肤，两指捏合' };
const toolHints = { ...handHints, pinch:'拖动杯缘、带子或皮肤', pose:'点选关节，拖动圆环' }; // handHints also marks which tools pose the hand
let tool = 'hold', drag = null;
const { ray } = view;

// ---- picking -------------------------------------------------------------------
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
// What the current ray (view.ray) hits first: { kind: 'legwear' | 'bra' | 'skin', hit, layer?, covered? } or null.
// through: a hand (every tool but the pull) reaches the soft tissue under the bra and under the lower wear;
// the fabric there goes with the skin. Taking hold of the fabric is left to the pull (pointerdown).
export function pick(through = false) {
  const { legwear, braMesh, proxy } = figure;
  const hits = [];
  for (const layer of legwear.values()) if (layer.mesh.visible) {
    const hit = ray.intersectObject(layer.mesh,false).find(h=>!layer.runs?.containsHole(h) && hitsLace(layer,h));
    if (hit) hits.push({ kind:'legwear', layer, hit });
  }
  if (braMesh) { braMesh.geometry.computeBoundingSphere(); const h = ray.intersectObject(braMesh, false)[0]; if (h) hits.push({ kind: 'bra', hit: h }); }
  proxy.visible = true; const h = ray.intersectObject(proxy, false)[0]; proxy.visible = false;
  if (h) hits.push({ kind: 'skin', hit: h });
  hits.sort((a, b) => a.hit.distance - b.hit.distance);
  if (through && hits[0]?.kind === 'legwear') {
    const skin = hits.findIndex(p => p.kind !== 'legwear');
    if (skin > 0 && hits[skin].kind === 'skin' && hits[skin].hit.distance - hits[0].hit.distance < .025) {
      if (tissueOf(hits[skin].hit) === figure.low) return { ...hits[skin], covered:true };
      return { ...hits[0], under: hits[skin].hit }; // no tissue under the fabric: the leg itself (legOf)
    }
  }
  if (hits[0]?.kind==='skin' && hits[1]?.kind==='legwear' && hits[1].hit.distance-hits[0].hit.distance<.002 &&
      !(through && tissueOf(hits[0].hit) === figure.low)) return hits[1];
  if (through && hits[0]?.kind === 'bra' && hits[1]?.kind === 'skin' && hits[1].hit.distance - hits[0].hit.distance < .025 && tissueOf(hits[1].hit) === figure.soft) return {...hits[1],covered:true};
  return hits[0] || null;
}
// The soft tissue a skin hit lands on: the breasts (figure.soft), the buttocks and thighs (figure.low) or
// nothing to hold (null). The hands hang beside the thighs: they are never tissue.
function tissueOf(hit) {
  const { a, b, c } = hit.face, H = figure.H;
  if (H.arm1[a] + H.arm1[b] + H.arm1[c] >= 1.5) return null;
  for (const soft of [figure.soft, figure.low]) { const m = soft?.g.mob; if (m && m[a] + m[b] + m[c] > 0) return soft; }
  return null;
}

// An arm a skin hit lands on, in any tool: {side, which} (the hand and forearm take the wrist, the upper arm and the
// elbow take the elbow; src/reach.js), or null.
function armOf(hit) {
  const { a, b, c } = hit.face, H = figure.H, share = H.reaction?.forearm.share1;
  if (!H.armRig || !share || H.arm1[a] + H.arm1[b] + H.arm1[c] < 2.7) return null;
  const P = H.base1;
  return { side: P[3 * a] + P[3 * b] + P[3 * c] > 0 ? 'L' : 'R', which: share[a] + share[b] + share[c] > 1.5 ? 'wrist' : 'elbow' };
}
// A leg a skin hit lands on where there is no tissue to hold: {side, which} (the shin and the foot take the ankle, the
// knee and the thigh round it take the knee; src/legs.js), or null.
const legShares = new WeakMap();
function legOf(hit) {
  const H = figure.H, rig = H.legRig?.(); if (!rig) return null;
  let w = legShares.get(H.S1);
  if (!w) legShares.set(H.S1, w = Object.fromEntries(['L', 'R'].map(S => [S, { thigh: applyRows(H.S1, rig[S].thigh, new Float32Array(H.n1), 1), shin: applyRows(H.S1, rig[S].shin, new Float32Array(H.n1), 1) }])));
  const { a, b, c } = hit.face, on = x => x[a] + x[b] + x[c];
  for (const side of ['L', 'R']) if (on(w[side].thigh) >= 2.7) return { side, which: on(w[side].shin) > 1.5 ? 'ankle' : 'knee' };
  return null;
}
// The side of the labia a skin hit lies on (figure.lipAt), or -1.
function lipOf(hit) { const q = bodyPoint(hit.point, tmp); return figure.lipAt(q.x, q.y, q.z); }
const LIP_PULL = .012; // metres the hand draws a lip sideways to open it fully
const toBody = new THREE.Matrix4();
// a world point into the body's frame
const bodyPoint = (p, out) => out.copy(p).applyMatrix4(toBody.copy(body.matrixWorld).invert());

// ---- feedback --------------------------------------------------------------------
const pointers = new Map(), contact = document.getElementById('contact'), handHint = document.getElementById('handHint');
let gesture = null;
function midpoint() {
  const [a, b] = pointers.values();
  return { clientX: (a.clientX + b.clientX) / 2, clientY: (a.clientY + b.clientY) / 2, gap: Math.max(1, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)) };
}
export function updateToolHint() {
  const framing = view.getFraming();
  // every other tool goes through the lower wear to the tissue: only the pull takes hold of it
  const legs=framing==='lower' || framing==='feet';
  let text=legs && tool==='pinch' ? '向下拉袜口或腰边，向外扯可撕开' : toolHints[tool];
  if(legs && [...figure.legwear.values()].some(g=>g.mesh.visible && g.tears))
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
function hideContact() { contact.hidden = true; }
function markContact(e) {
  const r = canvas.getBoundingClientRect();
  contact.hidden = false; contact.style.transform = `translate(${e.clientX-r.left}px,${e.clientY-r.top}px)`;
}
// Per frame after the surfaces moved: keep the contact marker on the gripped point.
export function trackGrip() {
  if (!drag?.surface || drag.kind === 'skin' && tool === 'push') return;
  const { object, face, barycoord } = drag.surface;
  if(drag.kind==='legwear' && drag.layer.grabVertex>=0) drag.layer.drawnPoint(drag.layer.grabVertex,tmp);
  else THREE.Triangle.getInterpolatedAttribute(object.geometry.attributes.position, face.a, face.b, face.c, barycoord, tmp);
  object.localToWorld(tmp).project(camera);
  contact.style.transform = `translate(${(tmp.x + 1)*canvas.clientWidth/2}px,${(1 - tmp.y)*canvas.clientHeight/2}px)`;
}
// A lower-wear layer changed state during the fixed steps.
export function layerStateChanged(layer) { if(drag?.layer===layer) updateToolHint(); }

// ---- grips -------------------------------------------------------------------------
function beginSqueeze(hit, covered=false, soft=figure.soft) {
  const normal = hit.face.normal.clone().transformDirection(hit.object.matrixWorld);
  if (normal.dot(ray.ray.direction) > 0) normal.negate();
  const { a, b, c } = hit.face;
  let at = a, bestWeight = -1;
  for (const [k, v] of [a, b, c].entries()) {
    const weight = hit.barycoord.getComponent(k);
    if (soft.g.mob[v] > 0 && weight > bestWeight) { at = v; bestWeight = weight; }
  }
  const wholeHand = tool === 'hold';
  // On each breast the thumb faces the sternum and the four fingers wrap the outer curve. On the buttocks
  // and thighs the hand lies along the leg, the fingers reaching down over the curve and the thumb above:
  // sideways it would meet the hanging hand or the other leg.
  const tangent = wholeHand
    ? new THREE.Vector3(soft.g.tip ? soft.g.side[at] : 0, soft.g.tip ? 0 : -1, 0).transformDirection(body.matrixWorld)
    : new THREE.Vector3(1, .32, 0).applyQuaternion(camera.quaternion);
  tangent.projectOnPlane(normal);
  if (!wholeHand) {
    // On a surface seen edge-on the screen-right tangent runs along the line of sight and stacks one finger
    // behind the other. Remove that part in proportion to how edge-on the surface is.
    const sight = camera.getWorldDirection(tmp).projectOnPlane(normal);
    tangent.addScaledVector(sight, -tangent.dot(sight));
  }
  if (tangent.lengthSq() < .02) tangent.copy(camera.up).projectOnPlane(normal);
  // only a nipple can be lifted between two fingertips
  const tip=soft.g.tip?.[soft.g.side[at]], radius=nippleParams(figure.params).Rn;
  const tipPoint=tip===undefined ? null : new THREE.Vector3().fromArray(soft.pos,3*tip);
  const onTip=Boolean(tipPoint) && !wholeHand && !covered && hit.point.distanceTo(tipPoint)<Math.max(.010,1.8*radius);
  const seat = turn => soft.beginSqueeze(onTip?tipPoint:hit.point, normal, turn ? tmp.copy(tangent).applyAxisAngle(normal, turn) : tangent, onTip?tip:at, wholeHand, onTip?radius:0);
  tangent.normalize();
  if (wholeHand && soft === figure.low) {
    // Lying along the leg the wrist leaves up and to one side, which side a hair of the tangent decides. Keep
    // the first seat whose closed glove clears the hanging hands and the other leg, else the one that sinks
    // into them least.
    // lazy: the plain seat and its mirrors, turned further when those still meet something (the free thigh of the
    // S-shaped stance comes in toward the other one); score against the drawn skin if a crowded seat is still seen.
    let best = null, last = null;
    for (const turn of [0, .15, -.15, .35, -.35, .6, -.6]) {
      if (!seat(turn)) { last = null; continue; } // (a seat that fails leaves no grip)
      last = turn;
      const [crowd, arm] = crowding(soft, Boolean(soft.g.across?.[at]));
      if (!best || crowd < best.crowd) best = { turn, crowd, arm };
      if (!crowd) break;
    }
    // (on the waist a hand that would still lie in the hanging arm, open or closed, is not seated: the arm hangs
    // against the flank, there is no room between them; ROOM: the glove's summed depth in the arm, m)
    if (!best || soft.g.across?.[at] && best.arm > ROOM) { soft.endSqueeze(); return false; }
    if (best.turn !== last && !seat(best.turn)) return false;
  } else if (!seat(0)) return false;
  plane.setFromNormalAndCoplanarPoint(camera.getWorldDirection(tmp), hit.point);
  drag = { kind:'squeeze', soft, origin:hit.point.clone(), ray:ray.ray.clone(), closure:0, pressure:1,
    command:new THREE.Vector4(NaN,0,0,0) };
  poseGrip(0, 0, 0, 0);
  handHint.hidden = true;
  canvas.className = 'grabbing';
  invalidate();
  return true;
}
// How near the closed glove (handView) of a grip on the buttocks or a thigh comes to the hanging forearms and
// hands and to the other leg: over every 6th glove vertex, how far it is inside 5 mm off the nearest such
// vertex of the rest skin (lowerTissue.P3, N3) within 1.5 cm, summed; with the part of that sum owed to the arms.
// open: a grip on the waist. Its tissue is one piece across the mirror plane and the hand lies over both halves, so
// the other half of the belly and the back is not kept clear of; both sums count the arms under the open glove as
// well (the open hand's fingers reach the forearm that the closed ones clear), and the first the trunk beside the
// waist's tissue inside the open glove (the wrist of a hand on the upper slope of a full flank would lie in the ribs).
const REACH = .015, MARGIN = .005, ROOM = .003, keepClear = new WeakMap(), gloveBox = new THREE.Box3(), inverse = new THREE.Matrix4();
function crowding(soft, open = false) {
  const { side } = soft.squeeze, H = figure.H, { P3, N3, across3: own } = figure.lowerTissue;
  let clear = keepClear.get(H);
  if (!clear) {
    const arm = H.reaction.forearm, lists = { [1]: [], [-1]: [] };
    for (const v of arm.list3) if (arm.share3[v] > .5) { lists[1].push(v); lists[-1].push(v); }
    const X = restOf(H).base3; // sides in the natural stance
    for (let v = 0; v < P3.length / 3; v++) { const x = X[3 * v]; if (Math.abs(x) > .01 && !(arm.share3[v] > .5)) lists[x > 0 ? -1 : 1].push(v); }
    const soft3 = new Uint8Array(P3.length / 3), trunk = []; for (const v of figure.lowerTissue.dyn3) soft3[v] = 1;
    for (let v = 0; v < soft3.length; v++) if (!soft3[v] && !(arm.share3[v] > .5)) trunk.push(v);
    keepClear.set(H, clear = { [1]: Uint32Array.from(lists[1]), [-1]: Uint32Array.from(lists[-1]), trunk: Uint32Array.from(trunk), scratch: new Float32Array(P3.length) });
  }
  const sunk = () => {
    const mesh = handView.activeMesh, count = mesh.geometry.attributes.position.count;
    mesh.updateWorldMatrix(true, false); inverse.copy(body.matrixWorld).invert().multiply(mesh.matrixWorld);
    const glove = new Float32Array(3 * Math.ceil(count / 6)); gloveBox.makeEmpty();
    for (let v = 0, k = 0; v < count; v += 6, k += 3) { mesh.getVertexPosition(v, tmp).applyMatrix4(inverse).toArray(glove, k); gloveBox.expandByPoint(tmp); }
    gloveBox.expandByScalar(REACH);
    const near = [];
    for (const v of clear[side]) if (!(open && own[v]) && gloveBox.containsPoint(tmp.fromArray(P3, 3 * v))) near.push(3 * v);
    let depth = 0, arms = 0; const share = H.reaction.forearm.share3;
    for (let k = 0; k < glove.length && near.length; k += 3) {
      let best = REACH * REACH, o = -1;
      for (const q of near) { const d2 = (glove[k] - P3[q]) ** 2 + (glove[k + 1] - P3[q + 1]) ** 2 + (glove[k + 2] - P3[q + 2]) ** 2; if (d2 < best) { best = d2; o = q; } }
      if (o < 0) continue;
      const d = Math.max(0, MARGIN - ((glove[k] - P3[o]) * N3[o] + (glove[k + 1] - P3[o + 1]) * N3[o + 1] + (glove[k + 2] - P3[o + 2]) * N3[o + 2]));
      depth += d; if (share[o / 3] > .5) arms += d;
    }
    return [depth, arms];
  };
  // The trunk beside the waist's tissue does not give: how deep its skin lies inside the open glove, summed (m).
  const trunk = () => {
    const near = [], S = clear.scratch;
    for (const v of clear.trunk) if (gloveBox.containsPoint(tmp.fromArray(P3, 3 * v))) { near.push(v); S[3 * v] = P3[3 * v]; S[3 * v + 1] = P3[3 * v + 1]; S[3 * v + 2] = P3[3 * v + 2]; }
    handContact.project(S, near, body.matrixWorld, 0, null, false, true);
    let depth = 0;
    for (const v of near) { const d = Math.hypot(S[3 * v] - P3[3 * v], S[3 * v + 1] - P3[3 * v + 1], S[3 * v + 2] - P3[3 * v + 2]); if (d > 5e-4) depth += d; }
    return depth;
  };
  // (on the waist the glove as it is shown, backed off its thin tissue: only so does it clear the hanging arm. On the
  // buttocks and thighs the glove where its pads put it: a seat that is crowded before it backs off is one that
  // ends up hovering over the leg, though the backed-off glove clears everything)
  // lazy: two measures; score the backing off itself if a third region is ever seated.
  const place = open ? () => placeGlove(soft) : () => handView.update(soft.squeeze, false, soft);
  place(); // seats the wrist, at the open hand as poseGrip does
  const lying = open ? sunk()[1] : 0, inside = open ? trunk() : 0;
  soft.squeezeTo(0, 0, 0, 1); place();
  const [depth, arms] = sunk();
  soft.squeezeTo(0, 0, 0, 0);
  return [depth + lying + inside, arms + lying];
}
export function cancelDrag() {
  const { bra } = figure, soft = drag?.soft ?? figure.soft;
  if (drag?.kind === 'legwear') drag.layer.release();
  if (drag?.kind === 'squeeze') {
    soft.endSqueeze();
    handView.update(null);
    invalidate();
  }
  if (drag?.kind === 'skin') { soft.pins = null; soft.pusher = null; soft.wake(); }
  if (drag?.kind === 'bra') bra.ungrab();
  if (drag?.kind === 'arm') figure.endArmDrag();
  if (drag?.kind === 'leg') figure.endLegDrag();
  if (drag?.kind === 'lip') figure.releaseLips();
  drag = null; canvas.className = ''; hideContact(); updateToolHint();
}
// The figure is about to replace what a drag may be holding.
onChange(what => {
  if (what === 'rebuild') { if (drag) cancelDrag(); }
  else if (what === 'release') cancelDrag();
  else if (what === 'framing' || what === 'lower') updateToolHint();
});
export function setTool(name) { cancelDrag(); tool = name; updateToolHint(); }
// For the checks (debug.js): what the pointer holds now ('legwear', 'bra', 'skin', 'squeeze', 'arm', 'leg', 'view', 'pan') or null.
export const dragKind = () => drag?.kind ?? null;
let replay=false;
export function replayCamera(on) { replay=on; if (on) { cancelDrag(); rings.clear(); } }

// The skin, the garment and the displayed glove consume the same fixed-step pose.
function poseGrip(dx, dy, dz, amount, moving = false) {
  const soft = drag.soft, showStrain = figure.showStrain;
  const last = drag.command;
  if (!moving && last.x === dx && last.y === dy && last.z === dz && last.w === amount && drag.inspection === showStrain) return;
  last.set(dx,dy,dz,amount); drag.inspection = showStrain;
  soft.squeezeTo(dx, dy, dz, amount);
  const { bra } = figure;
  placeGlove(soft, showStrain, soft === figure.soft && bra.state !== 'off' ? bra.pos : null);
  soft.setHandPose(handView.solvedPads, handContact);
}
// The glove of the grip as it is shown (also what crowding() scores on the waist).
function placeGlove(soft, showStrain = false, cloth = null) {
  const grip = soft.squeeze;
  handView.update(grip, showStrain, soft, cloth);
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
}

// Strain inspection: colours on the figure; the glove turns translucent, so depth and AO belong to the tissue under it.
export function setStrainView(on) {
  figure.setStrainVisible(on);
  (on ? scene : surfaces).add(handView.group);
  if (drag?.kind === 'squeeze') {
    const p = drag.command;
    poseGrip(p.x, p.y, p.z, p.w);
  }
  figure.refreshStrain();
  invalidate();
}

// Apply the held pointer to the figure for one fixed step.
export function updateDrag(dt, moving) {
  if (!drag?.ray) return;
  const { bra } = figure, soft = drag.soft ?? figure.soft;
  const hit = drag.ray.intersectPlane(plane, tmp); if (!hit) return;
  if (drag.kind === 'lip') {
    // by how far the hand has gone to that side of the body (its left is +x), away from the mid plane
    const p = bodyPoint(hit, armAt);
    figure.pullLips(drag.side, (drag.side ? -1 : 1) * (p.x - drag.grip.x) / LIP_PULL); return;
  }
  if (drag.kind === 'arm') {
    // the held joint keeps its offset from the grip
    const p = bodyPoint(hit, armAt).sub(drag.grip).add(drag.joint);
    figure.moveArmDrag([p.x, p.y, p.z]); return;
  }
  // (a leg is led only once the pointer has moved: leading it to where it already is would read its angles again
  // from the joint's place, some hundredths of a degree off)
  if (drag.kind === 'leg') { if (drag.moved) { const p = bodyPoint(hit, armAt).sub(drag.grip).add(drag.joint); figure.moveLegDrag([p.x, p.y, p.z]); } return; }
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
    for (const p of soft.pins) if (p.f > .25) figure.touchSkin(p.i, dt * .5 * taut * p.f);
  } else if (tool === 'push') {
    // the same press sinks as far as the tissue gives, never through to the ribs
    const deep = Math.max(.004, Math.min(.04, .9 * soft.give[drag.at], .8 * soft.depth[drag.at]));
    drag.depth = Math.min(deep, drag.depth + dt * deep / .28);
    const r = .02 + .3 * drag.depth, c = drag.ray.at(drag.dist + drag.depth - r, tmp); // fingertip from the camera side; the dimple widens as it deepens
    const d = drag.ray.direction; soft.pusher = { x: c.x, y: c.y, z: c.z, r, ax: d.x, ay: d.y, az: d.z, back: drag.depth + .02 };
    for (const i of soft.active) { const o = 3 * i, d2 = (soft.pos[o] - c.x) ** 2 + (soft.pos[o + 1] - c.y) ** 2 + (soft.pos[o + 2] - c.z) ** 2; if (d2 < (r * 1.5) ** 2) figure.touchSkin(i, dt * .35); }
  }
  soft.wake();
}

function tap(pt, soft) {
  const mob = soft.g.mob;
  const P = soft.pos, dir = ray.ray.direction;
  for (const i of soft.active) { const o = 3 * i, d2 = (P[o] - pt.x) ** 2 + (P[o + 1] - pt.y) ** 2 + (P[o + 2] - pt.z) ** 2; if (d2 < .06 ** 2) { const w = (.002 + .1 * soft.give[i]) * Math.exp(-d2 / .03 ** 2) * mob[i]; figure.touchSkin(i, .22 * Math.exp(-d2 / .02 ** 2)); P[o] += dir.x * w; P[o + 1] += dir.y * w; P[o + 2] += dir.z * w; } }
  soft.wake();
}

// ---- pointer -------------------------------------------------------------------
canvas.addEventListener('contextmenu', e => e.preventDefault());
canvas.addEventListener('pointerdown', e => {
  if (e.button > 2) return;
  if (drag?.keyboard) cancelDrag();
  canvas.focus({ preventScroll:true });
  try { canvas.setPointerCapture(e.pointerId); } catch { /* detached pointer */ }
  pointers.set(e.pointerId, {clientX:e.clientX,clientY:e.clientY});
  if (pointers.size >= 2) { cancelDrag(); gesture = midpoint(); return; }
  view.setRay(e);
  const p = !replay && e.button === 0 && !e.shiftKey && !e.altKey ? pick(tool !== 'pinch') : null;
  const start = { x: e.clientX, y: e.clientY, t: performance.now() };
  if (tool === 'pose' || replay) {
    // the joint of the limb pressed shows its rings (rings.js); a drag from here turns the view
    const hit = p?.kind === 'skin' ? p.hit : p?.under, arm = hit && armOf(hit), leg = hit && !arm ? legOf(hit) : null;
    if (hit) rings.select(arm ? 'arm' + arm.side : leg ? 'leg' + leg.side : null, bodyPoint(hit.point, new THREE.Vector3()));
    drag = { kind:e.button === 1 || e.altKey ? 'pan' : 'view', start, ...view.orbitStart() };
    return;
  }
  const { bra } = figure, soft = p?.kind === 'skin' ? tissueOf(p.hit) : null, arm = p?.kind === 'skin' ? armOf(p.hit) : null;
  // the pull, on bare skin at the labia: it draws that side open (figure.pullLips), and lets go on release
  const lip = tool === 'pinch' && p?.kind === 'skin' && !soft && !arm ? lipOf(p.hit) : -1;
  if (lip >= 0) {
    drag = { kind:'lip', side:lip, origin:p.hit.point.clone(), start, grip:bodyPoint(p.hit.point, new THREE.Vector3()) };
    plane.setFromNormalAndCoplanarPoint(camera.getWorldDirection(tmp), drag.origin);
    drag.ray = ray.ray.clone(); drag.surface = p.hit; markContact(e); canvas.className = 'grabbing';
    return;
  }
  const joint = arm && figure.beginArmDrag(arm.side, arm.which);
  // a leg, where the hand finds no tissue to hold: by its shin or foot (the ankle follows) or its knee, whatever the tool
  // (the pull takes the legwear over it first)
  const legHit = joint || soft ? null : p?.kind === 'skin' ? p.hit : p?.under, leg = legHit ? legOf(legHit) : null, legJoint = leg && figure.beginLegDrag(leg.side, leg.which);
  if (legJoint) {
    drag = { kind:'leg', origin:legHit.point.clone(), start, grip:bodyPoint(legHit.point, new THREE.Vector3()), joint:new THREE.Vector3(...legJoint) };
  } else if (joint) {
    // an arm: taken by its hand or forearm (the wrist follows) or its upper arm (the elbow follows), whatever the tool
    drag = { kind:'arm', origin:p.hit.point.clone(), start, grip:bodyPoint(p.hit.point, new THREE.Vector3()), joint:new THREE.Vector3(...joint) };
  } else if (p?.kind === 'legwear' && tool === 'pinch' && p.layer.grab(p.hit.point,p.hit)) {
    drag = { kind:'legwear', origin:p.hit.point.clone(), layer:p.layer, start }; updateToolHint();
  } else if (handHints[tool]) {
    if (soft) {
      if (beginSqueeze(p.hit,p.covered,soft)) {
        if (e.pointerType === 'pen') drag.pressure = e.pressure;
      } else if (soft === figure.soft) {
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
  } else if (soft) {
    const pt = p.hit.point, face = p.hit.face, at = [face.a, face.b, face.c].reduce((a,b) => soft.depth[a] > soft.depth[b] ? a : b);
    soft.wake();
    if (tool === 'pinch') soft.take(pt.x, pt.y, pt.z, at);
    drag = { kind:'skin', soft, origin:pt.clone(), start, dist:p.hit.distance, depth:0, at };
  }
  if (!drag) drag = { kind:e.button === 1 || e.altKey ? 'pan' : 'view', start, ...view.orbitStart() };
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
    const next = midpoint(); view.zoomAt(gesture, next, gesture.gap / next.gap, null); gesture = next; return;
  }
  if (!drag) return;
  if (drag.kind === 'pan') { view.zoomAt(previous, e, 1, null); return; }
  if (drag.kind === 'view') { view.dragOrbit(drag, e); return; }
  view.setRay(e); drag.ray.copy(ray.ray); drag.moved = true;
  if (drag.kind === 'squeeze' && e.pointerType === 'pen') drag.pressure = e.pressure;
  if (drag.kind === 'skin' && tool === 'push') markContact(e);
});
function endDrag(e) {
  if (!pointers.delete(e.pointerId)) return;
  if (pointers.size < 2) gesture = null;
  if (drag?.kind === 'skin' && tool === 'pinch' && e.type === 'pointerup' && performance.now()-drag.start.t < 250 && Math.hypot(e.clientX-drag.start.x,e.clientY-drag.start.y) < 5) tap(drag.origin, drag.soft);
  cancelDrag();
}
canvas.addEventListener('pointerup', endDrag); canvas.addEventListener('pointercancel', endDrag); canvas.addEventListener('lostpointercapture', endDrag);
function releaseInput() { pointers.clear(); gesture = null; cancelDrag(); }
addEventListener('blur', releaseInput);
document.addEventListener('visibilitychange', () => { if (document.hidden) releaseInput(); });
canvas.addEventListener('wheel', e => {
  e.preventDefault();
  if (!drag) {
    const ratio = Math.exp(THREE.MathUtils.clamp(e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? canvas.clientHeight : 1) * .0012, -1, 1));
    view.setRay(e); const focus = pick();
    view.zoomAt(e, e, ratio, focus ? focus.hit.point : null);
  }
}, { passive:false });
canvas.addEventListener('dblclick', () => view.preset('home'));

let hoverQueued = false, lastHover = null;
// Once per frame: update the cursor for the last pointer position.
export function hover() {
  if (!hoverQueued || drag) return; hoverQueued = false;
  view.setRay(lastHover); const p = pick(tool !== 'pinch');
  const interactive = p && (p.kind==='legwear' ? tool==='pinch' : p.kind === 'bra' ? !handHints[tool] : Boolean(tissueOf(p.hit) || armOf(p.hit) || tool === 'pinch' && lipOf(p.hit) >= 0));
  canvas.className = interactive ? 'grab' : '';
}

// ---- keyboard ------------------------------------------------------------------
function onKeys(e) {
  if (e.target !== canvas && e.target !== document.body) return;
  if (replay && (e.code==='Space' || e.code==='KeyG')) return;
  if (e.code === 'KeyZ' && (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey) { if (figure.canUndoTear()) { e.preventDefault(); figure.undoTear(); } return; }
  if (e.code === 'KeyG' && e.target === canvas && handHints[tool] && !e.metaKey && !e.ctrlKey && !e.altKey) {
    e.preventDefault();
    if (e.repeat || drag || pointers.size) return;
    for (const side of [1, -1]) {
      const aim = tmp.fromArray(figure.soft.pos, 3 * figure.H.tip[side]).project(camera);
      if (Math.abs(aim.x) > 1 || Math.abs(aim.y) > 1) continue;
      view.aimRay(aim.x, aim.y);
      const p = pick(true);
      if (p?.kind === 'skin' && tissueOf(p.hit) === figure.soft && beginSqueeze(p.hit,p.covered)) { drag.keyboard = true; break; }
    }
    return;
  }
  const angle = .12;
  switch (e.key) {
    case ' ': if (!e.repeat) figure.bounce(); break;
    case 'Escape': releaseInput(); break;
    case 'ArrowLeft': case 'ArrowRight': view.turnStep(e.key === 'ArrowLeft' ? -angle : angle, drag?.kind === 'squeeze'); break;
    case 'ArrowUp': view.tiltStep(true); break;
    case 'ArrowDown': view.tiltStep(false); break;
    case '+': case '=': view.zoomStep(true); break;
    case '-': view.zoomStep(false); break;
    case '0': view.preset('home'); break;
    default: return;
  }
  e.preventDefault(); view.repositionCamera();
}
addEventListener('keydown', onKeys);
addEventListener('keyup', e => { if (e.code === 'KeyG' && drag?.keyboard) cancelDrag(); });
canvas.addEventListener('blur', () => { if (drag?.keyboard) cancelDrag(); });
