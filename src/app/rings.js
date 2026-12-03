// The rotation rings of one joint, on the stage: a ring for each direction the joint turns in (limbs.js), in the plane the
// angle turns in, drawn over the picture (an SVG laid on the canvas: a ring is always in reach, the half behind its joint
// fainter). A ring dragged turns its angle: along the ring where it was taken, by the arc the pointer covers there.
//   select(limbId, point)   the joint of that limb nearest the point (body frame) shows its rings; limbId null: of any limb
//   clear()                 none shown
import * as THREE from 'three';
import { camera, body, canvas, onChange } from './stage.js';
import { LIMBS } from './limbs.js';

// N: points a ring; SMALL: a ring is drawn no smaller than this many px across its radius, however far the joint is
// lazy: MIN_RATE: a ring seen edge-on turns no faster than a radian in this many px
const N = 48, deg = Math.PI / 180, MIN_RATE = 40, SMALL = 36, REACH = .3;
const svg = document.getElementById('rings'), NS = svg.namespaceURI;
let shown = null, drag = null; // shown: { limb, index (of the limb's joints with rings), rings: [{ key, back, front, hit, px }] }
const v = new THREE.Vector3(), c = new THREE.Vector3(), fwd = new THREE.Vector3();

export function clear() { if (drag) end(); shown = null; svg.replaceChildren(); }
export function select(limbId, point) {
  // (pressed where no limb is told apart, the shoulder's cap or the hip: the nearest joint of any, within REACH)
  let all = null, index = -1, least = limbId ? Infinity : REACH;
  for (const id of limbId ? [limbId] : Object.keys(LIMBS)) { const of = LIMBS[id].rings(LIMBS[id].drawn()); of.forEach((r, i) => { const d = point.distanceTo(v.set(...r.centre)); if (d < least) { least = d; limbId = id; all = of; index = i; } }); }
  if (index < 0 || shown?.limb === limbId && shown.index === index) return;
  const L = LIMBS[limbId];
  clear();
  shown = { limb: limbId, index, rings: all[index].joint.dirs.map((d, n) => {
    const path = cls => { const p = document.createElementNS(NS, 'path'); p.setAttribute('class', cls); svg.append(p); return p; };
    const ring = { key: d.key, back: path('back n' + n), front: path('n' + n), hit: path('hit'), px: [] };
    ring.hit.dataset.key = d.key; ring.hit.setAttribute('aria-label', L.label + all[index].joint.name + d.name);
    ring.hit.addEventListener('pointerdown', e => begin(ring, e));
    ring.hit.addEventListener('pointermove', move);
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) ring.hit.addEventListener(type, end);
    return ring;
  }) };
  draw();
}
export const selected = () => shown && { limb: shown.limb, joint: LIMBS[shown.limb].joints.filter(j => j.at)[shown.index].name, keys: shown.rings.map(r => r.key) };

// The rings where their joint is drawn now: each a circle about its axis, projected.
function draw() {
  if (!shown) return;
  const L = LIMBS[shown.limb], { joint, centre, axes } = L.rings(L.drawn())[shown.index], box = canvas.getBoundingClientRect();
  camera.getWorldDirection(fwd);
  const depth0 = c.set(...centre).applyMatrix4(body.matrixWorld).dot(fwd), away = depth0 - camera.getWorldPosition(v).dot(fwd);
  const r = Math.max(joint.r, SMALL * 2 * away * Math.tan(camera.fov * deg / 2) / box.height);
  for (const ring of shown.rings) {
    const a = axes[ring.key]; ring.px.length = 0;
    if (!a) { for (const p of [ring.back, ring.front, ring.hit]) p.setAttribute('d', ''); continue; }
    // two lines across the axis; a point of the ring goes round it the way the angle turns
    const u = new THREE.Vector3(...a).cross(Math.abs(a[1]) < .9 ? v.set(0, 1, 0) : v.set(1, 0, 0)).normalize(), w = new THREE.Vector3(...a).cross(u);
    const far = [];
    for (let i = 0; i < N; i++) {
      const t = 2 * Math.PI * i / N;
      v.set(...centre).addScaledVector(u, r * Math.cos(t)).addScaledVector(w, r * Math.sin(t)).applyMatrix4(body.matrixWorld);
      far.push(v.dot(fwd) > depth0); v.project(camera);
      ring.px.push([(1 + v.x) * box.width / 2, (1 - v.y) * box.height / 2]);
    }
    // the stretches behind the joint, and those before it
    const stretch = behind => { let d = ''; for (let i = 0; i < N; i++) if (far[i] === behind || far[(i + 1) % N] === behind) { const p = ring.px[i], q = ring.px[(i + 1) % N]; d += `M${p[0].toFixed(1)} ${p[1].toFixed(1)}L${q[0].toFixed(1)} ${q[1].toFixed(1)}`; } return d; };
    ring.back.setAttribute('d', stretch(true)); ring.front.setAttribute('d', stretch(false));
    ring.hit.setAttribute('d', 'M' + ring.px.map(p => p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join('L') + 'Z');
  }
}
onChange(what => { if (what === 'rendered') draw(); });

function begin(ring, e) {
  if (e.button !== 0 || drag) return;
  e.preventDefault(); e.stopPropagation();
  try { ring.hit.setPointerCapture(e.pointerId); } catch { /* detached pointer */ }
  const L = LIMBS[shown.limb], a = L.state(), [lo, hi] = L.range(a, ring.key), box = canvas.getBoundingClientRect(), x = e.clientX - box.left, y = e.clientY - box.top;
  // where the ring was taken: its line there on the screen, and how many pixels a radian covers
  let i0 = 0, best = Infinity; ring.px.forEach((p, i) => { const d = Math.hypot(p[0] - x, p[1] - y); if (d < best) { best = d; i0 = i; } });
  const p = ring.px[(i0 + N - 1) % N], q = ring.px[(i0 + 1) % N], length = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
  drag = { ring, L, id: e.pointerId, x: e.clientX, y: e.clientY, from: a[ring.key], lo, hi, tx: (q[0] - p[0]) / length, ty: (q[1] - p[1]) / length, rate: Math.max(MIN_RATE, length / (4 * Math.PI / N)) };
  svg.classList.add('held'); ring.front.classList.add('held');
}
function move(e) {
  if (!drag || e.pointerId !== drag.id) return;
  const turn = ((e.clientX - drag.x) * drag.tx + (e.clientY - drag.y) * drag.ty) / drag.rate / deg;
  drag.L.set(drag.ring.key, Math.min(drag.hi, Math.max(drag.lo, drag.from + turn)));
}
function end(e) {
  if (!drag || e && e.pointerId !== drag.id) return;
  const d = drag; drag = null;
  svg.classList.remove('held'); d.ring.front.classList.remove('held');
  d.L.end();
}
