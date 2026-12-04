// The lower-body and waist sliders (src/human.js: withLegs; ends built by tools/build-body.mjs: legEnds), without a browser:
//   - all sliders at zero give back the very same body, on every style;
//   - each slider moves its own tape measure monotonically from end to end (centimetres printed);
//   - both soles stay on the floor; thighs, hands, forearms, the buttock cleft and the grafted pelvis stay clear,
//     symmetric and closed at every corner of the lower-body slider box, every preset and every end, and with the
//     waist's sliders at their ends, at the corners of their own box and on the fullest and leanest lower bodies;
//   - the breasts, the upper garment and the soft tissue are untouched (leg length only lifts them);
//   - the lower wear still lies on the skin; the pull reaction keeps the planted foot, the pulled forefoot
//     and the thighs right; the runtime blend matches the build's own posing.
//   node tools/check-legs.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { prepareHuman, applyBodyStyle, withBand, withLegs, withStance, withArms, legShapes, buildBody, reactionOffsets, fitWornGarment, closestSkinVertex, accumulateNormals, LEG_KEYS, WAIST_KEYS, SHAPE_KEYS, LEG_PRESETS, SHAPES, CUPS } from '../src/human.js';
import { Soft } from '../src/soft.js';
import { armsAside } from '../src/reach.js';
import { Bra } from '../src/bra.js';
import { fitCupPressure } from '../src/cup-pressure.js';
import { intrusion, mirrorError } from './pose-metrics.mjs';
import { applyRows } from '../src/subdiv.js';

const read = name => JSON.parse(readFileSync(new URL('../public/' + name, import.meta.url)));
const packed = read('body.json'), H0 = prepareHuman(packed), graft = packed.pelvis.firstVertex;
const styles = { standard: H0 };
for (const id of ['full', 'mature']) styles[id] = applyBodyStyle(H0, id, read('bodies/' + id + '.json'));
const zero = Object.fromEntries(LEG_KEYS.map(k => [k, 0])), cm = v => (100 * v).toFixed(1);
const corners = Array.from({ length: 32 }, (_, c) => Object.fromEntries(LEG_KEYS.map((k, i) => [k, c >> i & 1 ? 1 : -1])));
const ends = LEG_KEYS.flatMap(k => [-1, 1].map(s => ({ ...zero, [k]: s })));
const waistEnds = WAIST_KEYS.flatMap(k => [-1, 1].map(s => ({ [k]: s }))), perkEnds = [-1, 1].map(perk => ({ perk })), everyEnd = [...ends, ...waistEnds, ...perkEnds];
const waistShapes = [...waistEnds, ...[[1, 1], [-1, -1], [1, -1], [-1, 1]].map(([belly, flank]) => ({ belly, flank })),
  { ...corners[31], belly: 1, flank: 1 }, { ...corners[0], belly: -1, flank: -1 }, { ...corners[0], belly: 1, flank: 1 }, { ...LEG_PRESETS.pear, belly: 1, flank: 1 }, { ...LEG_PRESETS.slim, belly: 1, flank: 1 }];
// the buttocks' height (perk) with the sliders that shape the same skin, and with every slider at an end
const perkShapes = [...perkEnds, ...[[1, 1], [1, -1], [-1, 1], [-1, -1]].map(([buttocks, perk]) => ({ buttocks, perk })),
  { ...corners[31], perk: 1 }, { ...corners[31], perk: -1 }, { ...corners[0], perk: 1 }, { ...corners[0], perk: -1 }, { ...LEG_PRESETS.pear, perk: 1 }, { ...corners[31], belly: 1, flank: 1, perk: -1 }];
const shapes = [...ends, ...corners, ...Object.values(LEG_PRESETS).slice(1), ...waistShapes, ...perkShapes];

// ---- zero is the body itself ----------------------------------------------------------------------
for (const [id, h] of Object.entries(styles)) {
  assert.ok(legShapes(h), id + ' carries its slider ends');
  assert.equal(withLegs(h, {}), h); assert.equal(withLegs(h, zero), h); assert.equal(withLegs(withLegs(h, { hips: .3 }), zero), h);
  for (const key of SHAPE_KEYS) for (const e of legShapes(h)[key]) if (key !== 'length') assert.equal(e.feet, 0, id + ' ' + key + ': a girth end must not move the soles');
}
assert.ok(Object.values(LEG_PRESETS.standard).every(v => v === 0));

// ---- tape measures ---------------------------------------------------------------------------------
// The convex perimeter of a horizontal section of the level-1 surface through the kept vertices.
function girth(V, y, keep) {
  const P = V.base1, pts = [];
  for (const f of V.faces1) for (let k = 0; k < f.length; k++) {
    const a = f[k], b = f[(k + 1) % f.length]; if (!keep(a) || !keep(b)) continue;
    const ya = P[3 * a + 1], yb = P[3 * b + 1]; if ((ya > y) === (yb > y)) continue;
    const t = (y - ya) / (yb - ya); pts.push([P[3 * a] + t * (P[3 * b] - P[3 * a]), P[3 * a + 2] + t * (P[3 * b + 2] - P[3 * a + 2])]);
  }
  if (pts.length < 3) return 0;
  pts.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]), lo = [], hi = [];
  for (const p of pts) { while (lo.length > 1 && cross(lo.at(-2), lo.at(-1), p) <= 0) lo.pop(); lo.push(p); }
  for (const p of pts.reverse()) { while (hi.length > 1 && cross(hi.at(-2), hi.at(-1), p) <= 0) hi.pop(); hi.push(p); }
  const ring = lo.slice(0, -1).concat(hi.slice(0, -1)); let s = 0;
  ring.forEach((p, i) => { const q = ring[(i + 1) % ring.length]; s += Math.hypot(p[0] - q[0], p[1] - q[1]); });
  return s;
}
const most = (from, to, f) => { let m = 0; for (let y = from; y < to; y += .004) m = Math.max(m, f(y)); return m; };
function tapes(V, crotchBelowPelvis) {
  const L = V.landmarks, pelvis = L.pelvis.position[1], crotch = pelvis - crotchBelowPelvis, a = V.arm1, l = V.leg1, P = V.base1;
  let back = Infinity; for (let i = 0; i < V.n1; i++) if (a[i] < .05 && P[3 * i + 1] > crotch && P[3 * i + 1] < pelvis + .05) back = Math.min(back, P[3 * i + 2]);
  return { hips: most(crotch + .02, pelvis + .10, y => girth(V, y, i => a[i] < .05)), buttocks: -back,
    thigh: most(crotch - .20, crotch - .03, y => girth(V, y, i => l[i] > .5)),
    calf: most(L.leftAnkle.position[1] + .10, L.leftKnee.position[1] - .05, y => girth(V, y, i => l[i] > .5)),
    length: L.leftHip.position[1] - V.floorY, ...waistTapes(V), perk: perkTape(V, crotch, back) };
}
// How high the buttocks sit: the mean height over the hip joints of the skin within 2.5 cm of their rearmost point.
function perkTape(V, crotch, back) {
  const L = V.landmarks, P = V.base1, a = V.arm1, top = L.pelvis.position[1] + .10; let sum = 0, n = 0;
  for (let i = 0; i < V.n1; i++) { const y = P[3 * i + 1]; if (a[i] < .05 && y > crotch - .06 && y < top && P[3 * i + 2] < back + .025) { sum += y; n++; } }
  return sum / n - L.leftHip.position[1];
}
// The waist, under the line the chest keeps (7 cm under the underbust): how far forward the belly's skin comes 5 to
// 14 cm over the pelvis marker, and the trunk's greatest width from 9 cm over the hip joints up.
function waistTapes(V) {
  const L = V.landmarks, P = V.base1, a = V.arm1, top = L.leftUnderbust.position[1] - .07, hip = L.leftHip.position[1] + .09, pelvis = L.pelvis.position[1]; let belly = -Infinity, flank = 0;
  for (let i = 0; i < V.n1; i++) {
    const y = P[3 * i + 1]; if (a[i] >= .05 || y > top) continue;
    if (y > pelvis + .05 && y < pelvis + .14) belly = Math.max(belly, P[3 * i + 2]); if (y > hip) flank = Math.max(flank, 2 * Math.abs(P[3 * i]));
  }
  return { belly, flank };
}
const table = [];
for (const [id, h] of Object.entries(styles)) {
  let crotch = Infinity; const P = h.base0;
  for (let i = 0; i < graft; i++) if (Math.abs(P[3 * i]) < .004 && h.arm0[i] < .05 && P[3 * i + 1] < h.pelvisY && P[3 * i + 1] > h.pelvisY - .3) crotch = Math.min(crotch, P[3 * i + 1]);
  const below = h.pelvisY - crotch, rest = tapes(h, below);
  for (const key of SHAPE_KEYS) {
    const values = [-1, -.5, 0, .5, 1].map(s => s ? tapes(withLegs(h, { [key]: s }), below)[key] : rest[key]);
    for (let k = 1; k < values.length; k++) assert.ok(values[k] > values[k - 1] + .001, id + ' ' + key + ' must grow along its slider: ' + values.map(cm));
    table.push({ style: id, slider: key, '-1': cm(values[0]), '-0.5': cm(values[1]), '0': cm(values[2]), '+0.5': cm(values[3]), '+1': cm(values[4]) });
  }
}
console.log('tape measures (cm): hips = hip girth, buttocks = rearmost point behind the origin, thigh / calf = largest girth, length = hip joint above the floor, belly = frontmost skin under the waist before the origin, flank = the trunk\'s width over the hips, perk = mean height of the buttocks\' rearmost skin over the hip joints');
console.table(table);

// ---- floor, contacts, symmetry, pelvis ------------------------------------------------------------
const { posterior } = packed.pelvis, patch = packed.faces.filter(f => f.some(v => v >= graft));
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const crossV = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], unit = a => a.map(x => x / Math.hypot(...a));
function pelvisRelief(P) { // as tools/check-pelvis.py, on any body
  const at = i => [P[3 * i], P[3 * i + 1], P[3 * i + 2]], out = unit(crossV(unit(sub(at(posterior.left), at(posterior.right))), unit(sub(at(posterior.front), at(posterior.back))))), c = at(posterior.center);
  const height = posterior.rim.map(v => 1000 * dot(sub(at(v), c), out)), core = posterior.inner.map(v => 1000 * dot(sub(at(v), c), out));
  let flipped = 0, collapsed = 0;
  for (const f of patch) {
    const p = f.map(at); for (let k = 1; k + 1 < f.length; k++) { const n = crossV(sub(p[k], p[0]), sub(p[k + 1], p[0])); if (Math.hypot(...n) < 1e-9) collapsed++; }
    if (f.some(v => posterior.rim.includes(v) || posterior.inner.includes(v) || v === posterior.center)) for (let k = 1; k + 1 < f.length; k++) if (dot(crossV(sub(p[k], p[0]), sub(p[k + 1], p[0])), out) <= 1e-9) flipped++;
  }
  return { ok: Math.min(...height) > 1 && Math.max(...height) < 2.3 && Math.max(...core) < Math.min(...height) - .5 && !flipped && !collapsed, height, flipped, collapsed };
}
// The forearms hang beside the flanks (between 5 cm over the wrist and the elbow), led aside from the shoulder by a flank
// grown to them (src/reach.js: armsAside, as the page leads them: src/app/figure.js bodyNow) and by nothing else: how near
// the trunk they hang, and how far out of the hanging arm's own angle the further one is led (degrees). The arm from the
// wrist up is measured: that band of the trunk is an open strip, and a hand hanging 8 cm under its lower edge beside a hip
// that widens downward lies behind the strip's outermost face without being in the body (the hands have their own
// measure below, against the whole body beside them).
function beside(V, legs, tag) {
  const led = armsAside(V, V.base0, 'down'), A = led.aside ? withArms(V, { L: led.L, R: led.R }) : V, P1 = A.base1, a = A.arm1, out = { depth: 0, gap: Infinity, off: 0 };
  assert.ok(legs.flank > 0 || !led.aside, 'An arm is led aside with no flank grown to it: ' + tag);
  for (const [S, name, sign] of [['L', 'left', 1], ['R', 'right', -1]]) {
    const wrist = A.landmarks[name + 'Wrist'].position[1] + .05, elbow = A.landmarks[name + 'Elbow'].position[1] - .01;
    const r = intrusion(P1, A.faces1, i => a[i] > .9 && sign * P1[3 * i] > 0 && P1[3 * i + 1] > wrist - .05, i => a[i] < .05 && P1[3 * i + 1] > wrist && P1[3 * i + 1] < elbow, .08);
    out.depth = Math.max(out.depth, r.depth); out.gap = Math.min(out.gap, r.gap); out.off = Math.max(out.off, led[S].off - (V.hanging?.[S].off ?? 11));
  }
  return out;
}
const worst = {};
const note = (id, k, v, at) => { const w = worst[id] ??= {}; if (!(k in w) || (k.startsWith('min') ? v < w[k][0] : v > w[k][0])) w[k] = [v, at]; };
for (const [id, h] of Object.entries(styles)) {
  const rest0 = h.base0;
  for (const legs of shapes) {
    const V = withLegs(h, legs), P = V.base0, tag = JSON.stringify(legs), a = V.arm1, l = V.leg1, P1 = V.base1;
    // soles: each foot on the floor
    for (const side of [1, -1]) { let y = Infinity; for (let i = 0; i < graft; i++) if (side * P[3 * i] > 0 && l[i] * side > .5) y = Math.min(y, P[3 * i + 1]); note(id, 'max sole off floor', Math.abs(y - V.floorY), tag); }
    const wrist = V.landmarks.leftWrist.position[1] + .01, hand = i => a[i] > .9 && P1[3 * i + 1] < wrist;
    const thigh = intrusion(P1, V.faces1, i => l[i] > .6, i => l[i] < -.6), nearLegs = intrusion(P1, V.faces1, hand, i => Math.abs(l[i]) > .3 && a[i] < .05, .06);
    const intoBody = intrusion(P1, V.faces1, hand, i => a[i] < .05 && P1[3 * i + 1] < wrist + .08);
    note(id, 'max thigh overlap', thigh.depth, tag); note(id, 'min thigh gap', thigh.depth ? 0 : thigh.gap, tag);
    note(id, 'max hand overlap', Math.max(nearLegs.depth, intoBody.depth), tag); note(id, 'min hand gap', nearLegs.gap, tag); note(id, 'max hand gap', nearLegs.gap, tag);
    const forearm = beside(V, legs, tag); note(id, 'max forearm overlap', forearm.depth, tag); note(id, 'min forearm gap', forearm.depth ? 0 : forearm.gap, tag); note(id, 'max arm led aside', forearm.off, tag);
    let cross = Infinity; for (const v of legShapes(h).moved) if (v < graft && Math.abs(rest0[3 * v]) > .0005) cross = Math.min(cross, Math.sign(rest0[3 * v]) * P[3 * v]);
    note(id, 'min distance off the mirror plane', cross, tag);
    note(id, 'max mirror error', mirrorError(P, graft).worst, tag);
    const pelvis = pelvisRelief(P); note(id, 'pelvis failures', pelvis.ok ? 0 : 1, tag + JSON.stringify(pelvis));
    note(id, 'max bounds below floor', V.floorY - V.bounds.min[1], tag);
  }
  const w = worst[id], mm = k => (1000 * w[k][0]).toFixed(2) + ' mm';
  console.log(id, shapes.length, 'shapes: sole off the floor', mm('max sole off floor'), '· thighs overlap', mm('max thigh overlap'), 'closest', mm('min thigh gap'),
    '· hand overlap', mm('max hand overlap'), 'gap', mm('min hand gap'), '-', mm('max hand gap'), '· forearm off the flank ≥', mm('min forearm gap'), 'led aside ≤', w['max arm led aside'][0].toFixed(2) + '°', '· cleft skin off the mirror plane ≥', mm('min distance off the mirror plane'),
    '· mirror error', mm('max mirror error'), '· pelvis', w['pelvis failures'][0] ? 'FAILED' : 'closed');
  assert.ok(w['max sole off floor'][0] < .0001 && w['max bounds below floor'][0] < .0001, id + ': a sole leaves the floor at ' + w['max sole off floor'][1]);
  assert.ok(w['max thigh overlap'][0] === 0 && w['min thigh gap'][0] > .006, id + ': the thighs keep no room for hosiery at ' + w['min thigh gap'][1]);
  assert.ok(w['max hand overlap'][0] === 0 && w['min hand gap'][0] > .003 && w['max hand gap'][0] < .03, id + ': a hand meets the body or drifts off at ' + w['min hand gap'][1] + ' / ' + w['max hand gap'][1]);
  assert.ok(w['max forearm overlap'][0] === 0 && w['min forearm gap'][0] > .003 && w['max arm led aside'][0] < 5, id + ': a forearm meets the flank at ' + w['min forearm gap'][1] + ' or is led far aside at ' + w['max arm led aside'][1]);
  // in every stance, the fuller flanks
  for (const stance of Object.keys(h.stances)) for (const legs of waistShapes) if (legs.flank > 0) {
    const tag = stance + ' ' + JSON.stringify(legs), r = beside(withStance(withLegs(h, legs), stance), legs, tag);
    note(id, 'stances: max forearm overlap', r.depth, tag); note(id, 'stances: min forearm gap', r.depth ? 0 : r.gap, tag); note(id, 'stances: max arm led aside', r.off, tag);
  }
  console.log(id, 'fuller flanks in the stances', Object.keys(h.stances).join(', ') + ': forearm off the flank ≥', mm('stances: min forearm gap'), 'led aside ≤', w['stances: max arm led aside'][0].toFixed(2) + '°');
  assert.ok(w['stances: max forearm overlap'][0] === 0 && w['stances: min forearm gap'][0] > .003 && w['stances: max arm led aside'][0] < 5, id + ': in a stance a forearm meets the flank at ' + w['stances: min forearm gap'][1] + ' or is led far aside at ' + w['stances: max arm led aside'][1]);
  assert.ok(w['min distance off the mirror plane'][0] > 0, id + ': skin crosses the mirror plane at ' + w['min distance off the mirror plane'][1]);
  assert.ok(w['max mirror error'][0] < .0001, id + ': the stance is no longer symmetric at ' + w['max mirror error'][1]);
  assert.equal(w['pelvis failures'][0], 0, id + ': the grafted pelvis seam ' + w['pelvis failures'][1]);
}

// ---- the upper body does not change -----------------------------------------------------------------
{
  const H = withBand(H0, 36), p = { ...SHAPES.teardrop, size: CUPS.D, band: 36, soft: .55, areola: .45 }, I = { elements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] };
  const run = V => {
    const body = buildBody(V, p); body.freeSupport = body.sup;
    const soft = new Soft(body.sim, p.soft), bra = new Bra(V, body, V.garment, CUPS.D, V), sup = fitCupPressure(V, body, bra, soft);
    const s = new Soft(body.sim, p.soft); s.setSupport(1, 1, true); s.place(I); for (const i of s.active) s.prev[3 * i + 1] += .2 / 120;
    for (let f = 0; f < 40; f++) { s.wake(1); s.step(1 / 120, I); }
    return { body, bra, sup, soft: s };
  };
  // the trunk from 4 cm under the underbust up, the band's reach (the buttock target's falloff fades out
  // across the lower back about 8 cm under it); the arms are not part of it (a hand swings clear of a hip)
  let tissue = 0, lift = 0;
  const arm3 = applyRows(H.S3, applyRows(H.S2, H.arm1, new Float32Array(H.n2), 1), new Float32Array(H.n3), 1);
  const base = run(H), upper = []; for (let v = 0; v < H.n3; v++) if (H.base3[3 * v + 1] > base.body.measurements.underbustY - .04 && arm3[v] < .05) upper.push(v);
  for (const legs of everyEnd) {
    const V = withLegs(H, legs), r = run(V), dy = V.landmarks.leftUnderbust.position[1] - H.landmarks.leftUnderbust.position[1];
    if (!legs.length) assert.equal(dy, 0, 'Only leg length may lift the upper body');
    const diff = (a, b, list, stride = 3) => { let m = 0; for (const v of list) for (let c = 0; c < stride; c++) m = Math.max(m, Math.abs(a[stride * v + c] - b[stride * v + c] - (c === 1 && stride === 3 ? dy : 0))); return m; };
    const all = n => Array.from({ length: n }, (_, i) => i), mob = Array.from(base.soft.active).filter(i => H.base1[3 * i + 1] > base.body.measurements.underbustY - .04);
    const parts = { breasts: Math.max(diff(r.body.nat.p3, base.body.nat.p3, upper), diff(r.body.sup.p3, base.body.sup.p3, upper)), cupFit: diff(r.sup.p3, base.sup.p3, upper),
      bra: diff(r.bra.fitS, base.bra.fitS, all(base.bra.n)), tissue: diff(r.soft.pos, base.soft.pos, mob),
      tapes: Math.max(Math.abs(r.body.measurements.bustCm - base.body.measurements.bustCm), Math.abs(r.body.measurements.underbustCm - base.body.measurements.underbustCm)) };
    const d = Math.max(...Object.values(parts));
    // the simulated tissue reaches down into the waist with a vanishing mobility (~1e-7): the waist's
    // new rest shape there moves the breast by far under a micrometre through the shared volume
    if (!legs.length) assert.ok(parts.breasts === 0 && parts.cupFit === 0 && parts.bra === 0 && parts.tapes === 0 && parts.tissue < 1e-7, 'The ' + JSON.stringify(legs) + ' end changes the upper body: ' + JSON.stringify(parts));
    tissue = Math.max(tissue, !legs.length ? parts.tissue : 0);
    // lifted: the same shapes, moved; the upper garment's fit samples a fixed spatial grid (bra.js: RadiusMap)
    lift = Math.max(lift, parts.bra); assert.ok(Math.max(parts.breasts, parts.cupFit, parts.tissue) < 1e-6 && parts.tapes < 1e-4 && parts.bra < 5e-5, JSON.stringify(legs) + ': the breasts, the upper garment or the tissue change: ' + JSON.stringify(parts));
  }
  console.log('upper body: breasts, cup fit, bra and tapes bit-identical under every girth and waist end (tissue motion within', tissue.toExponential(1), 'm); leg length lifts them rigidly (bra fit within', lift.toExponential(1), 'm, the rest within 1e-6 m)');
}

// ---- lower wear on the skin ---------------------------------------------------------------------------
{
  const p = { ...SHAPES.teardrop, size: CUPS.D, areola: .45 }, h = styles.standard;
  const lie = (V, G) => {
    const body = buildBody(V, p), S = body.nat.p3, N = new Float32Array(S.length), all = Uint32Array.from({ length: V.n3 }, (_, i) => i);
    accumulateNormals(V.faces3, null, S, N, all);
    const out = fitWornGarment(V, G, body.nat), gaps = [];
    for (let i = 0; i < G.n; i++) {
      const b = G.bind, j = 9 * i, seed = b[j + 3] >= b[j + 4] && b[j + 3] >= b[j + 5] ? b[j] : b[j + 4] >= b[j + 5] ? b[j + 1] : b[j + 2];
      const v = closestSkinVertex(V, S, out[3 * i], out[3 * i + 1], out[3 * i + 2], seed), o = 3 * v;
      gaps.push((out[3 * i] - S[o]) * N[o] + (out[3 * i + 1] - S[o + 1]) * N[o + 1] + (out[3 * i + 2] - S[o + 2]) * N[o + 2]);
    }
    gaps.sort((x, y) => x - y);
    return { under: -gaps[0], p95: gaps[Math.floor(.95 * gaps.length)], loose: gaps.filter(g => g > .008).length / gaps.length };
  };
  const rows = [];
  for (const [id, G] of Object.entries(h.lowerGarments)) {
    const rest = lie(h, G);
    for (const [name, legs] of [['all -1', corners[0]], ['all +1', corners[31]], ...Object.entries(LEG_PRESETS).slice(1), ['waist +1', { belly: 1, flank: 1 }], ['waist -1', { belly: -1, flank: -1 }], ['all and waist +1', { ...corners[31], belly: 1, flank: 1 }]]) {
      const r = lie(withLegs(h, legs), G);
      rows.push({ garment: id, shape: name, 'under skin mm (before the push-out)': (1000 * r.under).toFixed(1), 'p95 gap mm': (1000 * r.p95).toFixed(1) + ' (' + (1000 * rest.p95).toFixed(1) + ')', 'loose >8 mm': (100 * r.loose).toFixed(1) + '% (' + (100 * rest.loose).toFixed(1) + '%)' });
      assert.ok(r.p95 < rest.p95 + .0015 && r.loose < rest.loose + .02, id + ' ' + name + ': the garment stands off the skin (p95 ' + r.p95 + ', loose ' + r.loose + ')');
    }
  }
  console.table(rows);
}

// ---- the pull reaction on reshaped legs ------------------------------------------------------------------
{
  const z = { leg: [0, 0, 0], foot: [0, 0, 0], arm: [0, 0, 0] }, pull = V => reactionOffsets(V, { left: 1, right: 0, turns: { left: z, right: z } }, new Float64Array(3 * V.n0));
  for (const [id, h] of Object.entries(styles)) {
    let slide = 0, toe = 0, overlap = 0;
    for (const legs of [...everyEnd, corners[0], corners[31], ...Object.values(LEG_PRESETS).slice(1), { ...corners[31], belly: 1, flank: 1 }]) {
      const V = withLegs(h, legs), D = pull(V), R = V.reaction, P = V.base0, ankle = V.landmarks.rightAnkle.vertex;
      slide = Math.max(slide, Math.hypot(D[3 * ankle], D[3 * ankle + 2]));
      let left = Infinity, right = Infinity;
      for (const k of R.soles) { const o = 3 * R.idx[k], y = P[o + 1] + D[o + 1]; if (P[o] > 0) left = Math.min(left, y); else right = Math.min(right, y); }
      toe = Math.max(toe, Math.abs(left - right));
      const Q = Float32Array.from(P, (v, i) => v + D[i]), Q1 = applyRows(V.S1, Q, new Float32Array(3 * V.n1));
      overlap = Math.max(overlap, intrusion(Q1, V.faces1, i => V.leg1[i] > .6, i => V.leg1[i] < -.6).depth);
    }
    console.log(id, 'full left pull on reshaped legs: planted foot slides', (1000 * slide).toFixed(2), 'mm · pulled forefoot vs planted sole', (1000 * toe).toFixed(2), 'mm · thigh overlap', (1000 * overlap).toFixed(2), 'mm');
    assert.ok(slide < .0002 && toe < .001 && overlap === 0, id + ': the pull reaction on reshaped legs slides, lifts or crosses');
  }
  // against the build's own posing (standard body): slider ends and blends of the shape and of the pull
  const build = await import('./build-body.mjs'); build.seedLegFits('standard', packed.legShapes.ends);
  const h = styles.standard, smooth = x => x * x * (3 - 2 * x), rest = build.bodyPositions('standard'), D0 = pull(h);
  let shapeErr = 0, blendErr = 0, pullErr = 0;
  for (const legs of [...everyEnd, { hips: .5, thigh: .5, length: .5 }, { buttocks: -.5, calf: .5 }, { belly: .5, flank: .5, hips: .5 }]) {
    const V = withLegs(h, legs), posed = build.bodyPositions('standard', [], legs), single = Object.values(legs).filter(Boolean).length === 1 && Object.values(legs).some(v => Math.abs(v) === 1);
    let low = Infinity, low0 = Infinity; for (let i = 0; i < graft; i++) { low = Math.min(low, posed[3 * i + 1]); low0 = Math.min(low0, rest[3 * i + 1]); }
    // (skin pressed against the mirror plane is compressed on purpose, the arms swing clear at run time:
    // both left out)
    let e = 0; for (let i = 0; i < graft; i++) if ((Math.abs(V.base0[3 * i]) > .006 || Math.abs(h.base0[3 * i]) < 1e-9) && h.arm0[i] < .05) for (let c = 0; c < 3; c++) e = Math.max(e, Math.abs(V.base0[3 * i + c] - h.base0[3 * i + c] - (posed[3 * i + c] - rest[3 * i + c]) + (c === 1 ? low - low0 : 0)));
    if (single) shapeErr = Math.max(shapeErr, e); else blendErr = Math.max(blendErr, e);
    if (!single) continue;
    const key = SHAPE_KEYS.find(k => legs[k]), end = packed.legShapes.ends[key][legs[key] > 0 ? 1 : 0];
    const field = build.bodyPositions('standard', build.pullPose('standard', end.plantar, build.PULL, legs), legs), D = pull(V);
    for (let i = 0; i < h.n0; i++) if (V.reaction.at[i] >= 0) {
      const t = 1 - smooth(Math.min(1, Math.max(0, (posed[3 * i + 1] - build.TAPER[0]) / (build.TAPER[1] - build.TAPER[0]))));
      for (let c = 0; c < 3; c++) pullErr = Math.max(pullErr, Math.abs(D[3 * i + c] - t * (field[3 * i + c] - posed[3 * i + c])));
    }
  }
  console.log('runtime vs build posing: slider ends', (1000 * shapeErr).toFixed(3), 'mm, blends of several sliders', (1000 * blendErr).toFixed(3), 'mm, full-load pull at the ends', (1000 * pullErr).toFixed(3), 'mm');
  assert.ok(shapeErr < .00003 && blendErr < .0005 && pullErr < .0001, 'The runtime lower-body blend drifts from the build posing');
}
console.log('ok');
