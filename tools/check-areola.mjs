// The nipple and areola under the hand (src/soft.js: nac), without a browser: two-finger pinches beside the
// nipple, on the rim of the areola and 1-3 cm outside it, pulled out, in, up, down and forward; B, D and G
// cups; three body styles; the nipple lifted between the fingertips; a whole hand. Each grip is posed as the
// page poses it (app/input.js: beginSqueeze, poseGrip, with the real glove and its contact), held 2.5 s,
// then measured on the drawn (refined) surface within one areola radius of the nipple:
//   - the largest and smallest principal stretch of its triangles and their total area against rest;
//   - no triangle turned over;
//   - the nipple still stands: its axis keeps its angle to the areola's mean normal, its height its height;
//   - the breast still came with the hand (the most-held skin moved), so no one passes by making it stiff;
//   - held still, nothing hops from step to step, and the tissue keeps its volume.
//   node tools/check-areola.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as T from '../public/vendor/three-r170/three.module.min.js';
import { prepareHuman, applyBodyStyle, withBand, buildBody, SHAPES, CUPS, accumulateNormals } from '../src/human.js';
import { Soft } from '../src/soft.js';
import { applyRows } from '../src/subdiv.js';
import { HandView } from '../src/hand-view.js';
import { HandContact } from '../src/hand-contact.js';
import { nippleParams } from '../src/paint.js';

// The bounds: a firm areola may be carried, turned and pressed, but stays within these of its rest shape.
const LIMIT = { stretch: 1.8, squash: .4, area: [.9, 1.15], tilt: 8, height: [.8, 1.3], moved: .008, still: .0005, volume: .01 };

const read = f => JSON.parse(readFileSync(new URL('../public/' + f, import.meta.url)));
const H0 = prepareHuman(read('body.json')), styles = { standard: H0 };
for (const id of ['full', 'mature']) styles[id] = applyBodyStyle(H0, id, read('bodies/' + id + '.json'));
const I = new T.Matrix4(), smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

// offset: where the hand lands, from the nipple in the frontal plane (m); pull: where it is drawn (m, world)
function grip({ style = 'standard', band = 32, cup = 'D', side = -1, offset = [-.018, 0], pull = [-.07, -.0105, 0], tip = false, whole = false }) {
  const H = withBand(styles[style], band), p = { ...SHAPES.teardrop, size: CUPS[cup], band, soft: .55, areola: .45, nipple: 'protrude', nippleSize: .5 };
  const body = buildBody(H, p), s = new Soft(body.sim, p.soft); s.setSupport(0, 0, true); s.place(I);
  const T0 = new T.Vector3().fromArray(s.pos, 3 * H.tip[side]);
  const camera = new T.PerspectiveCamera(30, 1, .01, 10); camera.position.set(T0.x + .1 * side, T0.y + .02, T0.z + .42); camera.lookAt(T0); camera.updateMatrixWorld();
  const N = new Float32Array(s.pos.length); accumulateNormals(H.faces1, null, s.pos, N, Uint32Array.from({ length: H.n1 }, (_, i) => i));
  let at = -1, best = Infinity;
  for (const i of s.lists[side]) { const o = 3 * i; if (N[o + 2] < .2) continue; const d = (s.pos[o] - T0.x - offset[0]) ** 2 + (s.pos[o + 1] - T0.y - offset[1]) ** 2; if (d < best) { best = d; at = i; } }
  const point = new T.Vector3().fromArray(s.pos, 3 * at), normal = new T.Vector3().fromArray(N, 3 * at).normalize();
  const tangent = whole ? new T.Vector3(side, 0, 0).projectOnPlane(normal) : new T.Vector3(1, .32, 0).applyQuaternion(camera.quaternion).projectOnPlane(normal);
  if (!whole) { const sight = camera.getWorldDirection(new T.Vector3()).projectOnPlane(normal); tangent.addScaledVector(sight, -tangent.dot(sight)); }
  tangent.normalize();
  // as the page decides: within a nipple's reach of the tip the fingertips take the nipple itself
  const np = nippleParams(p), onTip = tip || !whole && point.distanceTo(T0) < Math.max(.010, 1.8 * np.Rn);
  assert.ok(s.beginSqueeze(onTip ? T0 : point, normal, tangent, onTip ? H.tip[side] : at, whole, onTip ? np.Rn : 0), 'no grip');
  const view = new HandView(camera), contact = new HandContact();
  const pose = (dx, dy, dz, amount) => {
    s.squeezeTo(dx, dy, dz, amount); view.update(s.squeeze, false, s); contact.update(view.activeMesh, s.squeeze);
    const back = contact.prepareTissue(s, I);
    if (back > 0) { view.group.position.addScaledVector(s.squeeze.normal, back + .0005); for (const q of view.solvedPads) q.addScaledVector(s.squeeze.normal, back + .0005); contact.update(view.activeMesh, s.squeeze); contact.prepareTissue(s, I); }
    s.setHandPose(view.solvedPads, contact);
  };
  const held = [...(s.squeeze.carry ?? s.squeeze.pins)].sort((a, b) => b.f - a.f)[0].i, g0 = s.pos.slice(3 * held, 3 * held + 3);
  let closure = 0, ms = 0, still = 0; const dt = 1 / 120, frames = 300, before = new Float32Array(s.pos.length);
  for (let f = 0; f < frames; f++) {
    before.set(s.pos);
    closure = Math.min(1, closure + (whole ? 1.8 : 2.4) * dt); const k = Math.min(1, Math.max(0, (f * dt - .5) / 1));
    pose(pull[0] * k, pull[1] * k, pull[2] * k, smooth(0, 1, closure));
    const a = performance.now(); s.wake(); s.step(dt, I); ms += performance.now() - a;
    // held still for the last half second: nothing may keep hopping from step to step
    if (f >= frames - 60) for (const v of s.active) { const i = 3 * v; still = Math.max(still, Math.hypot(s.pos[i] - before[i], s.pos[i + 1] - before[i + 1], s.pos[i + 2] - before[i + 2])); }
  }
  // the tissue's volume, against the volume it has over the chest wall (as tools/hand-surface.mjs counts it)
  const O = s.origin[side], V0 = s.restVolume[side], volume = Math.abs(s.volume(side, s.local, O) - V0) / Math.abs(V0 - s.volume(side, s.g.base, O));
  return { ...areola(H, body, s, side, np), volume, moved: Math.hypot(s.pos[3 * held] - g0[0], s.pos[3 * held + 1] - g0[1], s.pos[3 * held + 2] - g0[2]), still, ms: ms / frames, onTip };
}

// The refined surface within one areola radius of the nipple, against rest.
function areola(H, body, s, side, np) {
  const d3 = applyRows(H.S3, applyRows(H.S2, s.disp, new Float32Array(3 * H.n2), 3), new Float32Array(3 * H.n3), 3);
  const R = body.nat.p3, P = R.map((v, k) => v + d3[k]), t = 3 * H.tip[side];
  const away = v => Math.hypot(R[3 * v] - R[t], R[3 * v + 1] - R[t + 1], R[3 * v + 2] - R[t + 2]);
  const sub = (X, a, b) => [X[3 * b] - X[3 * a], X[3 * b + 1] - X[3 * a + 1], X[3 * b + 2] - X[3 * a + 2]], dot = (u, v) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  const cross = (u, v) => [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  let stretch = 0, squash = Infinity, a0 = 0, a1 = 0; const mean = [0, 0, 0], mean0 = [0, 0, 0], normals = [];
  for (const f of H.faces3) {
    if (f.some(v => away(v) > np.Ra)) continue;
    for (let k = 1; k + 1 < f.length; k++) {
      const [a, b, c] = [f[0], f[k], f[k + 1]], u0 = sub(R, a, b), v0 = sub(R, a, c), u = sub(P, a, b), v = sub(P, a, c);
      const M0 = [dot(u0, u0), dot(u0, v0), dot(v0, v0)], M = [dot(u, u), dot(u, v), dot(v, v)], det0 = M0[0] * M0[2] - M0[1] ** 2;
      if (det0 < 1e-20) continue;
      // principal stretches: square roots of the eigenvalues of M0^-1 M (the two metrics of the triangle)
      const i0 = [M0[2] / det0, -M0[1] / det0, M0[0] / det0], A = [i0[0] * M[0] + i0[1] * M[1], i0[0] * M[1] + i0[1] * M[2], i0[1] * M[0] + i0[2] * M[1], i0[1] * M[1] + i0[2] * M[2]];
      const tr = A[0] + A[3], disc = Math.sqrt(Math.max(0, tr * tr / 4 - (A[0] * A[3] - A[1] * A[2])));
      stretch = Math.max(stretch, Math.sqrt(tr / 2 + disc)); squash = Math.min(squash, Math.sqrt(Math.max(0, tr / 2 - disc)));
      const n = cross(u, v), n0 = cross(u0, v0); a1 += Math.hypot(...n) / 2; a0 += Math.hypot(...n0) / 2;
      for (let q = 0; q < 3; q++) { mean[q] += n[q]; mean0[q] += n0[q]; } normals.push(n);
    }
  }
  const unit = x => { const l = Math.hypot(...x); return x.map(c => c / l); }, n1 = unit(mean), n0 = unit(mean0);
  const flipped = normals.filter(n => dot(n, n1) < 0).length;
  // the nipple's axis: its tip against the ring 1.6-2.4 nipple radii out
  const ring = X => { const c = [0, 0, 0]; let w = 0; for (let v = 0; v < H.n3; v++) { const d = away(v); if (d > 1.6 * np.Rn && d < 2.4 * np.Rn && R[3 * v + 2] > R[t + 2] - .03) { for (let q = 0; q < 3; q++) c[q] += X[3 * v + q]; w++; } } return c.map(x => x / w); };
  const c1 = ring(P), c0 = ring(R), ax1 = [0, 1, 2].map(q => P[t + q] - c1[q]), ax0 = [0, 1, 2].map(q => R[t + q] - c0[q]);
  const angle = (ax, n) => Math.acos(Math.max(-1, Math.min(1, dot(ax, n) / Math.hypot(...ax)))) * 180 / Math.PI;
  return { stretch, squash, area: a1 / a0, flipped, triangles: normals.length, tilt: angle(ax1, n1) - angle(ax0, n0), height: dot(ax1, n1) / dot(ax0, n0) };
}

const CASES = [
  ['on the areola rim, 18 mm beside the nipple, pulled out (the report)', {}],
  ['12 mm beside the nipple, pulled out', { offset: [-.012, 0] }],
  ['15 mm below, pulled down', { offset: [0, -.015], pull: [0, -.07, 0] }],
  ['15 mm above, pulled up', { offset: [0, .015], pull: [0, .06, 0] }],
  ['18 mm toward the breastbone, pulled in', { offset: [.018, 0], pull: [.05, 0, 0] }],
  ['18 mm beside, pulled forward', { pull: [0, 0, .06] }],
  ['3 cm beside, pulled out', { offset: [-.031, 0] }],
  ['3 cm toward the breastbone, pulled in', { offset: [.031, 0], pull: [.05, 0, 0] }],
  ['B cup, the report', { cup: 'B' }], ['G cup, the report', { cup: 'G' }],
  ['full style, the report', { style: 'full' }], ['mature style, the report', { style: 'mature' }],
  ['the nipple lifted between the fingertips', { tip: true, offset: [0, 0], pull: [0, .03, .02] }],
  ['a whole hand, drawn out', { whole: true, offset: [0, -.01], pull: [-.05, .01, 0] }],
];
const fail = [];
console.log('grip'.padEnd(70) + 'stretch  squash  area  flipped  tilt   height  carried  still mm  volume  ms/step');
for (const [name, o] of CASES) {
  const r = grip(o), bad = [];
  if (r.stretch > LIMIT.stretch) bad.push('stretch ' + r.stretch.toFixed(2) + ' > ' + LIMIT.stretch);
  if (r.squash < LIMIT.squash) bad.push('squash ' + r.squash.toFixed(2) + ' < ' + LIMIT.squash);
  if (r.area < LIMIT.area[0] || r.area > LIMIT.area[1]) bad.push('area ' + r.area.toFixed(2) + ' outside ' + LIMIT.area.join('-'));
  if (r.flipped) bad.push(r.flipped + ' triangles turned over');
  if (Math.abs(r.tilt) > LIMIT.tilt) bad.push('nipple tilted ' + r.tilt.toFixed(1) + '° off the areola');
  if (r.height < LIMIT.height[0] || r.height > LIMIT.height[1]) bad.push('nipple height ' + r.height.toFixed(2) + ' of rest');
  if (r.moved < LIMIT.moved) bad.push('the breast came only ' + (1000 * r.moved).toFixed(1) + ' mm with the hand');
  if (r.still > LIMIT.still) bad.push('held still, the tissue still moves ' + (1000 * r.still).toFixed(2) + ' mm per step');
  if (!(r.volume < LIMIT.volume)) bad.push('the tissue lost ' + (100 * r.volume).toFixed(2) + '% of its volume');
  if (bad.length) fail.push(name + ': ' + bad.join(', '));
  console.log(name.padEnd(70) + r.stretch.toFixed(2).padStart(7) + r.squash.toFixed(2).padStart(8) + r.area.toFixed(2).padStart(6) + String(r.flipped).padStart(9) +
    (r.tilt.toFixed(1) + '°').padStart(7) + r.height.toFixed(2).padStart(8) + ((1000 * r.moved).toFixed(0) + ' mm').padStart(9) + (1000 * r.still).toFixed(3).padStart(10) + ((100 * r.volume).toFixed(2) + '%').padStart(8) + r.ms.toFixed(2).padStart(9));
}
assert.deepEqual(fail, [], 'The areola under the hand:\n  ' + fail.join('\n  '));
console.log('ok: ' + CASES.length + ' grips; the areola stays within stretch ' + LIMIT.stretch + ', squash ' + LIMIT.squash + ', area ' + LIMIT.area.join('-') + ', no triangle turned over, the nipple within ' + LIMIT.tilt + '° and height ' + LIMIT.height.join('-') + ', the breast carried at least ' + LIMIT.moved * 1000 + ' mm, still under ' + LIMIT.still * 1000 + ' mm per step, volume within ' + LIMIT.volume * 100 + '%');
