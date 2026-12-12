// Camera framing: the orbit around the figure, body framings (full / upper / lower), view presets,
// zoom, following the removed garment, canvas resizing, and the pointer ray through the camera.
// Reads the stage overlay layout (head, foot, hand hint) to frame the body in the unobstructed area
// and writes the 5 cm scale mark.
import * as THREE from 'three';
import { restOf } from '../human.js';
import { renderer, canvas, stageEl, camera, scene, surfaces, floor, shadowCatcher, inspectionFloor, invalidate, notify, onChange, setStageSize, setUnderLight } from './stage.js';
import * as figure from './figure.js';

let framing = figure.H.fullBody ? 'full' : 'upper', lastHome = null;
const orbit = { yaw: .24, pitch: .035, dist: 1.42, target: new THREE.Vector3(0, .188, 0) };
const clothBounds = new THREE.Box3(), trackedCenter = new THREE.Vector3();
let followingCloth = false, autoFrameCloth = false;
const tmp = new THREE.Vector3(), cameraPlane = new THREE.Plane(), anchor = new THREE.Vector3();

export const getFraming = () => framing;
export const isFollowingCloth = () => followingCloth;

// ---- pointer ray -------------------------------------------------------------
export const ray = new THREE.Raycaster();
const ndc = new THREE.Vector2();
export function setRay(e) {
  const r = canvas.getBoundingClientRect();
  ndc.set((e.clientX - r.left) / r.width * 2 - 1, -(e.clientY - r.top) / r.height * 2 + 1);
  ray.setFromCamera(ndc, camera);
}
// Aim the ray through normalized device coordinates.
export function aimRay(x, y) { ray.setFromCamera(ndc.set(x, y), camera); }

// ---- framing -----------------------------------------------------------------
export function repositionCamera() {
  const cp = Math.cos(orbit.pitch);
  camera.position.set(Math.sin(orbit.yaw) * cp, Math.sin(orbit.pitch), Math.cos(orbit.yaw) * cp).multiplyScalar(orbit.dist).add(orbit.target);
  camera.lookAt(orbit.target); camera.updateMatrixWorld();
  if (figure.headVisible()) { figure.gaze(); renderer.shadowMap.needsUpdate=true; }
  // the fill follows the camera under the floor (stage.js): fully turned 0.4 orbit distances under it, so it turns as
  // gradually as the drag tilts the camera whether the orbit is close (the feet) or wide (the whole body)
  setUnderLight(THREE.MathUtils.smoothstep((figure.H.floorY - camera.position.y) / orbit.dist, 0, .4));
  const px = .05 * canvas.clientHeight / (2 * orbit.dist * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)));
  document.getElementById('scaleMark').style.width = px.toFixed(1) + 'px';
  invalidate();
}
function frameHome() {
  const H = figure.H;
  if (H.support || figure.headVisible() && framing!=='lower') return aimHome(orbit.yaw);
  const tan = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  if (framing==='upper' || !H.fullBody) {
    return { y:camera.aspect<.7 ? .155 : .188, distance:Math.max(1.42,Math.max(.49,H.bounds.max[0]-H.bounds.min[0])/(2*tan*camera.aspect)) };
  }
  const box=stageEl.getBoundingClientRect(), h=Math.max(1,box.height);
  const head=stageEl.querySelector('.stage-head').getBoundingClientRect();
  const foot=stageEl.querySelector('.stage-foot').getBoundingClientRect();
  const hint=stageEl.querySelector('#handHint'), hintTop=hint?.offsetParent ? hint.getBoundingClientRect().top : foot.top;
  const top=Math.min(.23*h, Math.max(15,head.bottom-box.top+8));
  const bottom=Math.min(.35*h,Math.max(30,box.bottom-Math.min(foot.top,hintTop)+16));
  // Align the body's midpoint with the unobstructed region above the toolbar.
  const low=H.floorY-.012, high=framing==='lower' ? H.pelvisY+.14 : H.bounds.max[1]+.015;
  const width=H.bounds.max[0]-H.bounds.min[0], depth=H.bounds.max[2]-H.bounds.min[2];
  const distance=.13+Math.max((high-low)*h/(2*tan*(h-top-bottom)), Math.hypot(width,depth)/(1.84*tan*camera.aspect));
  return {y:(low+high)/2+(top-bottom)*distance*tan/h, distance};
}
// Aimed views of a part of the body: the rest points to frame (level 0, body frame: pick(H) gives a test of
// x, y, z), the camera's turn from the body's front and its pitch. The feet
// framing has its own: the feet (front), from the side, the heels and Achilles from low behind, the toes, and the
// soles from under the floor, toes up. The lower framing adds the backs of the knees.
const marks = H => { const L = H.landmarks; return { ankle: Math.max(L.leftAnkle.position[1], L.rightAnkle.position[1]), heel: L.leftAnkle.position[2], knee: L.leftKnee.position }; };
// The floor's height in the body's frame at x: the S-shaped stance turns the drawn figure (human.js: withStance).
const floorAt = (H, x) => H.placed ? H.floorY - (Math.sin(H.roll) * x + H.poseLift) / Math.cos(H.roll) : H.floorY;
const feetOf = H => { const m = marks(H); return (x, y) => y < m.ankle + .03; };
const AIMS = {
  portrait: {pick:()=>()=>false, yaw:.15,pitch:.04},
  feet: { pick: feetOf, yaw: .5, pitch: .4 },
  'feet-side': { pick: feetOf, yaw: Math.PI / 2, pitch: .2 },
  heel: { pick: H => { const m = marks(H); return (x, y, z) => y < m.ankle + .1 && z < m.heel + .02; }, yaw: Math.PI, pitch: .05 },
  // the toes of the left foot, close
  toes: { pick: H => { let front = -Infinity; for (let i = 1; i < H.base0.length; i += 3) if (H.base0[i - 1] > 0 && H.base0[i] < floorAt(H, H.base0[i - 1]) + .04) front = Math.max(front, H.base0[i + 1]); return (x, y, z) => x > 0 && y < floorAt(H, x) + .045 && z > front - .055; }, yaw: .15, pitch: .55 },
  sole: { pick: H => { const m = marks(H); return (x, y) => y < m.ankle + .01; }, yaw: 0, pitch: -1.36 },
  knee: { pick: H => { const m = marks(H); return (x, y, z) => Math.abs(y - m.knee[1]) < .11 && z < m.knee[2] + .01; }, yaw: Math.PI, pitch: .03 },
};
// The buttons of the angle group (ui.js) by framing, and the aimed view each opens.
export const ANGLES = { lower: { knee: 'knee' }, feet: { front: 'feet', home: 'feet', side: 'feet-side', back: 'heel', heel: 'heel', detail: 'toes', toes: 'toes', sole: 'sole' } };
let aimed = null, aimYaw = 0;
// The orbit target and distance that fit the aim's points into the area the overlays leave, at camera turn yaw.
function aimHome(yaw) {
  const H = figure.H, P = H.base0, rest=H.support?restOf(H):H, R=rest.base0;
  const inside = aimed ? AIMS[aimed].pick(rest) : (x,y)=>framing==='full'||(framing==='upper'?y>rest.pelvisY:y<rest.pelvisY+.12);
  const tan = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  // the camera frame in the body's own frame (the camera turns with the body)
  const turn = yaw - figure.motion.yaw, cp = Math.cos(orbit.pitch);
  const o = new THREE.Vector3(Math.sin(turn) * cp, Math.sin(orbit.pitch), Math.cos(turn) * cp), x = new THREE.Vector3().crossVectors(camera.up, o).normalize(), y = new THREE.Vector3().crossVectors(o, x);
  const box = stageEl.getBoundingClientRect(), h = Math.max(1, box.height);
  const head = stageEl.querySelector('.stage-head').getBoundingClientRect(), foot = stageEl.querySelector('.stage-foot').getBoundingClientRect();
  // clear of the view buttons too: a row under the head, or two columns down the sides of a phone
  const nav = stageEl.querySelector('.camera').getBoundingClientRect();
  const betweenColumns=nav.height>100 && (!aimed && framing!=='lower' || aimed==='portrait');
  const navBottom = betweenColumns ? head.bottom : nav.bottom;
  const high = 1 - 2 * Math.min(.4 * h, Math.max(head.bottom,navBottom)-box.top+8) / h, low = -1 + 2 * Math.min(.35 * h, Math.max(30, box.bottom - foot.top + 16)) / h;
  const half = (high - low) / 2, width = (betweenColumns && aimed==='portrait'?.68:.9) * camera.aspect;
  const lo = [Infinity, Infinity], hi = [-Infinity, -Infinity], p = new THREE.Vector3(), picked = [];
  let depth = 0;
  // as drawn: the S-shaped stance turns the figure by roll about the floor point under the origin and moves it
  const c = Math.cos(H.roll ?? 0), s = Math.sin(H.roll ?? 0), F = H.floorY, drawn = i => H.placed ? p.set(c * P[i] - s * (P[i + 1] - F) + H.poseShift, s * P[i] + c * (P[i + 1] - F) + F + H.poseLift, P[i + 2] + (H.poseShiftZ ?? 0)) : p.fromArray(P, i);
  const skinPoint = !H.support ? drawn : H.support==='lie' ?
    i=>p.set(P[i],H.lift+P[i+2],H.centreZ-P[i+1]) : i=>p.set(P[i],H.lift+P[i+1],P[i+2]);
  const corners=[];
  if (figure.headVisible() && (aimed==='portrait'||!aimed && framing!=='lower')) {
    const {min,max}=figure.headBounds();
    for(const a of [min.x,max.x]) for(const b of [min.y,max.y]) for(const c of [min.z,max.z])
      corners.push(new THREE.Vector3(a,b,c).applyAxisAngle(camera.up,-figure.motion.yaw));
  }
  const point=i=>i<0?p.copy(corners[-1-i]):skinPoint(i);
  for(let k=0;k<corners.length;k++) picked.push(-1-k);
  for (let i = 0; i < P.length; i += 3) if (inside(R[i], R[i + 1], R[i + 2])) picked.push(i);
  for (const i of picked) {
    point(i); const a = p.dot(x), b = p.dot(y);
    lo[0] = Math.min(lo[0], a); hi[0] = Math.max(hi[0], a); lo[1] = Math.min(lo[1], b); hi[1] = Math.max(hi[1], b); depth += p.dot(o);
  }
  const centre = x.clone().multiplyScalar((lo[0] + hi[0]) / 2).addScaledVector(y, (lo[1] + hi[1]) / 2).addScaledVector(o, depth / picked.length);
  let distance = 0;
  for (const i of picked) {
    point(i).sub(centre); const near = p.dot(o);
    distance = Math.max(distance, near + Math.abs(p.dot(x)) / (tan * width), near + Math.abs(p.dot(y)) / (tan * half));
  }
  distance *= 1.04;
  const target = centre.addScaledVector(y, -(high + low) / 2 * distance * tan).applyAxisAngle(camera.up, figure.motion.yaw);
  return { target, distance, y:target.y };
}
function aimAt(name) {
  if (followingCloth) { floor.material=shadowCatcher; scene.add(floor); followingCloth=false; autoFrameCloth=false; }
  const yaw = figure.holdTurn();
  aimed = name;
  aimYaw = orbit.yaw = yaw + AIMS[name].yaw; orbit.pitch = AIMS[name].pitch;
  if (figure.H.support==='lie' && name==='portrait') orbit.pitch=1.38;
  notify('framing'); camera.userData.framing = framing;
  reaim(false); figure.wakeSoft();
}
// The aimed view after the body or the stage changed: framed anew, keeping the zoom when asked.
function reaim(keepZoom) {
  const zoom = keepZoom && lastHome ? orbit.dist / lastHome.distance : 1;
  lastHome = aimHome(orbit.yaw); orbit.target.copy(lastHome.target);
  orbit.dist = THREE.MathUtils.clamp(lastHome.distance * zoom, minDistance(), zoomLimit());
  repositionCamera();
}
function leaveAim() { aimed = null; }
// A drag tilts the camera from above down past the floor (it is one-sided: a shadow catcher seen from above only)
// to under the body, nearly straight up: the orbit's frame stays upright all the way (no flip at the floor, and
// short of the pole, where the turn would spin the view). Above, the near side of the body follows a sideways drag;
// it still does from below.
const UNDER = -1.5;
export function minViewPitch() { return followingCloth ? .3 : UNDER; }
function maxViewPitch() { return followingCloth ? 1.4 : figure.H.support==='lie' ? 1.5 : aimed ? 1.2 : .58; }
function minDistance() { return followingCloth ? .34 : aimed ? .12 : .42; }
function zoomLimit() {
  return Math.max(2.7,(lastHome?.distance??1.42)*1.5,figure.H.bounds.height*3.2);
}
export function refreshBodyFraming() {
  if (framing==='feet' && !followingCloth) { aimAt('feet'); return; }
  leaveAim();
  if (followingCloth) { floor.material=shadowCatcher; scene.add(floor); }
  followingCloth=false; autoFrameCloth=false;
  notify('framing');
  lastHome=frameHome(); camera.userData.framing=framing;
  if (lastHome.target) orbit.target.copy(lastHome.target);
  else orbit.target.set(0,lastHome.y,0);
  orbit.dist=lastHome.distance;
  repositionCamera();
}
// After the upper body was rebuilt: keep the current view (only refresh the home distance) or reframe it.
export function reframeAfterRefit(keepView) {
  if(aimed) reaim(keepView);
  else if(keepView){lastHome=frameHome();repositionCamera();}else refreshBodyFraming();
}
const homePitch=()=>figure.H.support==='lie' ? (camera.aspect<.75 ? 1.33 : .86) : figure.H.support ? .18 : .035;
export function setFraming(name) {
  if (!['full','upper','lower','feet'].includes(name)) return;
  framing=figure.H.fullBody ? name : 'upper';
  orbit.pitch=homePitch();
  if (framing==='feet') leaveAim();
  refreshBodyFraming();
}
// name: 'home', 'front', 'side', 'back', 'detail', or one of the framing's own (ANGLES: 'knee'; on the feet
// 'heel', 'toes', 'sole', and front, side, back and detail turned into the feet's)
export function preset(name) {
  if (name==='portrait' && figure.headVisible()) { framing='upper'; aimAt(name); return; }
  const own = ANGLES[framing]?.[name];
  if (own) { aimAt(own); return; }
  leaveAim();
  const yaw = figure.holdTurn();
  const lowerDetail=name==='detail' && framing==='lower';
  if(!lowerDetail) {
    orbit.yaw=yaw+(name==='side'?Math.PI/2:name==='back'?Math.PI:name==='front'?0:.24);
    if (name==='home' && figure.H.support) orbit.yaw=yaw+(figure.H.support==='lie' ? (camera.aspect<.75 ? .29 : 1.18) : .72);
    orbit.pitch=homePitch();
  }
  if(name==='detail' && !lowerDetail) framing='upper';
  refreshBodyFraming();
  if(name==='detail' && !figure.H.support && !figure.headVisible()) { orbit.dist=lowerDetail?.73:orbit.dist*.55;orbit.target.y=lowerDetail?figure.H.pelvisY-.06:.28; }
  figure.wakeSoft();
  repositionCamera();
}
// Putting a garment back on ends the garment inspection. A reshaped lower body keeps the view.
onChange(what => {
  if (what==='portrait' && !followingCloth) {
    if (aimed==='portrait' && figure.headVisible()) reaim(false);
    else if (!aimed || aimed==='portrait') refreshBodyFraming();
  }
  if (what === 'posture') { framing='full'; preset('home'); }
  if (what === 'redress' && followingCloth) preset('home');
  if (what === 'reshaped') reframeAfterRefit(!followingCloth);
});

// ---- orbit, zoom -------------------------------------------------------------
// Values a drag on empty space starts from.
export function orbitStart() { return { yawT:figure.motion.yawT, yaw:orbit.yaw, pitch:orbit.pitch }; }
// Dragging empty space turns the body (or, around a removed garment, the camera) and tilts the camera.
export function dragOrbit(drag, e) {
  const angle = (e.clientX - drag.start.x) * .007;
  if (followingCloth) orbit.yaw = drag.yaw - angle;
  else if (aimed) orbit.yaw = THREE.MathUtils.clamp(drag.yaw - angle, aimYaw - .7, aimYaw + .7); // around the part in view, a little
  else figure.turnBodyTo(drag.yawT + angle);
  orbit.pitch = THREE.MathUtils.clamp(drag.pitch + (e.clientY - drag.start.y) * .003, minViewPitch(), maxViewPitch());
  figure.wakeSoft(); repositionCamera();
}
// Keyboard steps. The caller repositions the camera afterwards.
export function turnStep(turn, cameraOnly) {
  if (aimed) orbit.yaw = THREE.MathUtils.clamp(orbit.yaw - turn, aimYaw - .7, aimYaw + .7);
  else if (cameraOnly || followingCloth) orbit.yaw -= turn;
  else figure.turnBodyBy(turn);
}
export function tiltStep(up) {
  if (up) orbit.pitch = Math.min(maxViewPitch(), orbit.pitch + .06);
  else orbit.pitch = Math.max(minViewPitch(), orbit.pitch - .06);
}
export function zoomStep(closer) {
  autoFrameCloth = false;
  if (closer) orbit.dist = Math.max(minDistance(), orbit.dist / 1.12);
  else orbit.dist = Math.min(zoomLimit(), orbit.dist * 1.12);
}
// Zoom by ratio, keeping the point under `from` (on the focus surface point, or the orbit target's depth) under `to`.
export function zoomAt(from, to, ratio, focus) {
  if (followingCloth && ratio !== 1) autoFrameCloth = false;
  setRay(from);
  cameraPlane.setFromNormalAndCoplanarPoint(camera.getWorldDirection(tmp), focus ? focus : orbit.target);
  if (!ray.ray.intersectPlane(cameraPlane, anchor)) return;
  orbit.dist = THREE.MathUtils.clamp(orbit.dist * ratio, minDistance(), zoomLimit());
  repositionCamera(); setRay(to);
  if (ray.ray.intersectPlane(cameraPlane, tmp)) {
    orbit.target.add(anchor.sub(tmp));
    if (!followingCloth) orbit.target.clamp(new THREE.Vector3(-.5,figure.H.floorY-.08,-.38), new THREE.Vector3(.5,figure.H.bounds.max[1]+.09,.38));
    repositionCamera();
  }
}

// ---- following the removed garment ------------------------------------------
export function followCloth() {
  leaveAim();
  followingCloth = autoFrameCloth = true;
  floor.material = inspectionFloor; surfaces.add(floor);
  clothBounds.setFromBufferAttribute(figure.braMesh.geometry.attributes.position).getCenter(trackedCenter);
  orbit.target.copy(trackedCenter);
  if (Math.hypot(trackedCenter.x, trackedCenter.z) > .08) orbit.yaw = Math.atan2(trackedCenter.x, trackedCenter.z);
  orbit.pitch = .72;
  orbit.dist = clothDistance();
  notify('cloth-view');
  repositionCamera();
}
function clothDistance() {
  const radius = clothBounds.getSize(tmp).length() / 2;
  const halfFov = Math.atan(Math.tan(THREE.MathUtils.degToRad(camera.fov/2)) * Math.min(1, camera.aspect));
  return THREE.MathUtils.clamp(1.08 * radius / Math.sin(halfFov), .34, 2.7);
}
// Per frame, after the garment moved: keep it centred.
export function trackCloth() {
  if (followingCloth) {
    const center = clothBounds.setFromBufferAttribute(figure.braMesh.geometry.attributes.position).getCenter(tmp);
    orbit.target.sub(trackedCenter).add(center); trackedCenter.copy(center);
    repositionCamera();
  }
}
// Per frame: ease the distance toward one that fits the garment, until the user zooms.
export function autoFrame(elapsed) {
  if (followingCloth && autoFrameCloth) {
    const distance = clothDistance();
    if (Math.abs(orbit.dist-distance) > .00025) {
      orbit.dist += (distance-orbit.dist) * (1-Math.exp(-5*elapsed));
      repositionCamera();
    }
  }
}

// ---- canvas size -------------------------------------------------------------
export function resize() {
  const w=stageEl.clientWidth, h=stageEl.clientHeight;
  if (!w || !h) return;
  const zoom=lastHome ? orbit.dist/lastHome.distance : 1, offsetY=lastHome ? orbit.target.y-lastHome.y : 0;
  const oldTarget=lastHome?.target;
  setStageSize(w, h);
  if (aimed) { reaim(true); return; }
  lastHome=frameHome(); camera.userData.framing=framing;
  if (!followingCloth) {
    if (oldTarget && lastHome.target) orbit.target.sub(oldTarget).add(lastHome.target);
    else orbit.target.y=lastHome.y+offsetY;
    orbit.dist=THREE.MathUtils.clamp(lastHome.distance*zoom,minDistance(),zoomLimit());
  }
  repositionCamera();
}
new ResizeObserver(resize).observe(stageEl);
