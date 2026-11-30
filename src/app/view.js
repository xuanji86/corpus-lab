// Camera framing: the orbit around the figure, body framings (full / upper / lower), view presets,
// zoom, following the removed garment, canvas resizing, and the pointer ray through the camera.
// Reads the stage overlay layout (head, foot, hand hint) to frame the body in the unobstructed area
// and writes the 5 cm scale mark.
import * as THREE from 'three';
import { canvas, stageEl, camera, scene, surfaces, floor, shadowCatcher, inspectionFloor, invalidate, notify, onChange, setStageSize } from './stage.js';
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
  const px = .05 * canvas.clientHeight / (2 * orbit.dist * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)));
  document.getElementById('scaleMark').style.width = px.toFixed(1) + 'px';
  invalidate();
}
function frameHome() {
  const H = figure.H;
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
export function minViewPitch() { return followingCloth ? .3 : framing==='lower' ? -.85 : -.32; }
function maxViewPitch() { return followingCloth ? 1.4 : .58; }
function zoomLimit() {
  return Math.max(2.7,(lastHome?.distance??1.42)*1.5,figure.H.bounds.height*3.2);
}
export function refreshBodyFraming() {
  if (followingCloth) { floor.material=shadowCatcher; scene.add(floor); }
  followingCloth=false; autoFrameCloth=false;
  notify('framing');
  lastHome=frameHome(); camera.userData.framing=framing;
  orbit.target.set(0,lastHome.y,0); orbit.dist=lastHome.distance;
  repositionCamera();
}
// After the upper body was rebuilt: keep the current view (only refresh the home distance) or reframe it.
export function reframeAfterRefit(keepView) {
  if(keepView){lastHome=frameHome();repositionCamera();}else refreshBodyFraming();
}
export function setFraming(name) {
  if (!['full','upper','lower'].includes(name)) return;
  framing=figure.H.fullBody ? name : 'upper';
  orbit.pitch=.035;
  refreshBodyFraming();
}
// name: 'home', 'front', 'side', 'back' or 'detail'
export function preset(name) {
  const yaw = figure.holdTurn();
  const lowerDetail=name==='detail' && framing==='lower';
  if(!lowerDetail) {
    orbit.yaw=yaw+(name==='side'?Math.PI/2:name==='back'?Math.PI:name==='front'?0:.24);
    orbit.pitch=.035;
  }
  if(name==='detail' && !lowerDetail) framing='upper';
  refreshBodyFraming();
  if(name==='detail') { orbit.dist=lowerDetail?.73:orbit.dist*.55;orbit.target.y=lowerDetail?figure.H.pelvisY-.06:.28; }
  figure.wakeSoft();
  repositionCamera();
}
// Putting a garment back on ends the garment inspection. A reshaped lower body keeps the view.
onChange(what => { if (what === 'redress' && followingCloth) preset('home'); if (what === 'reshaped') reframeAfterRefit(!followingCloth); });

// ---- orbit, zoom -------------------------------------------------------------
// Values a drag on empty space starts from.
export function orbitStart() { return { yawT:figure.motion.yawT, yaw:orbit.yaw, pitch:orbit.pitch }; }
// Dragging empty space turns the body (or, around a removed garment, the camera) and tilts the camera.
export function dragOrbit(drag, e) {
  const angle = (e.clientX - drag.start.x) * .007;
  if (followingCloth) orbit.yaw = drag.yaw - angle;
  else figure.turnBodyTo(drag.yawT + angle);
  orbit.pitch = THREE.MathUtils.clamp(drag.pitch + (e.clientY - drag.start.y) * .003, minViewPitch(), maxViewPitch());
  figure.wakeSoft(); repositionCamera();
}
// Keyboard steps. The caller repositions the camera afterwards.
export function turnStep(turn, cameraOnly) {
  if (cameraOnly || followingCloth) orbit.yaw -= turn;
  else figure.turnBodyBy(turn);
}
export function tiltStep(up) {
  if (up) orbit.pitch = Math.min(maxViewPitch(), orbit.pitch + .06);
  else orbit.pitch = Math.max(minViewPitch(), orbit.pitch - .06);
}
export function zoomStep(closer) {
  autoFrameCloth = false;
  if (closer) orbit.dist = Math.max(followingCloth ? .34 : .42, orbit.dist / 1.12);
  else orbit.dist = Math.min(zoomLimit(), orbit.dist * 1.12);
}
// Zoom by ratio, keeping the point under `from` (on the focus surface point, or the orbit target's depth) under `to`.
export function zoomAt(from, to, ratio, focus) {
  if (followingCloth && ratio !== 1) autoFrameCloth = false;
  setRay(from);
  cameraPlane.setFromNormalAndCoplanarPoint(camera.getWorldDirection(tmp), focus ? focus : orbit.target);
  if (!ray.ray.intersectPlane(cameraPlane, anchor)) return;
  orbit.dist = THREE.MathUtils.clamp(orbit.dist * ratio, followingCloth ? .34 : .42, zoomLimit());
  repositionCamera(); setRay(to);
  if (ray.ray.intersectPlane(cameraPlane, tmp)) {
    orbit.target.add(anchor.sub(tmp));
    if (!followingCloth) orbit.target.clamp(new THREE.Vector3(-.5,figure.H.floorY-.08,-.38), new THREE.Vector3(.5,figure.H.bounds.max[1]+.09,.38));
    repositionCamera();
  }
}

// ---- following the removed garment ------------------------------------------
export function followCloth() {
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
  setStageSize(w, h);
  lastHome=frameHome(); camera.userData.framing=framing;
  if (!followingCloth) {
    orbit.target.y=lastHome.y+offsetY;
    orbit.dist=THREE.MathUtils.clamp(lastHome.distance*zoom,.42,zoomLimit());
  }
  repositionCamera();
}
new ResizeObserver(resize).observe(stageEl);
