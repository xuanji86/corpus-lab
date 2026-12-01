// The S-shaped stance (src/human.js: withStance; built by tools/build-body.mjs: swayField), without a browser:
//   - from under the breasts up it is the natural body, vertex for vertex: the same tape measures, cup fit
//     and bra size on every style and band;
//   - the standing sole lies flat on the floor (heel and ball), the free forefoot touches it, its heel is up;
//   - the thighs do not pass into each other, nor the hands into the hips and thighs;
//   - the hip line and the shoulder line lean the opposite ways by the stance's angles; the centre of mass
//     stands over the standing foot;
//   - on every style, at every slider end and corner of the lower-body slider box, and at the presets;
//   - the breasts on the turned chest: they hang toward the lower shoulder, the two a little differently; a jump
//     keeps their volume (1 %) and they fall asleep.
//   node tools/check-stance.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { prepareHuman, applyBodyStyle, withBand, withLegs, withStance, restOf, buildBody, LEG_KEYS, LEG_PRESETS, SHAPES, CUPS, bodyBands } from '../src/human.js';
import { bandInches, cupIndexFromInches, US_CUPS } from '../src/cup-size.js';
import { intrusion } from './pose-metrics.mjs';
import { Soft } from '../src/soft.js';
import { applyRows } from '../src/subdiv.js';

const read = name => JSON.parse(readFileSync(new URL('../public/' + name, import.meta.url)));
const packed = read('body.json'), H0 = prepareHuman(packed);
const styles = { standard: H0 };
for (const id of ['full', 'mature']) styles[id] = applyBodyStyle(H0, id, read('bodies/' + id + '.json'));
const zero = Object.fromEntries(LEG_KEYS.map(k => [k, 0]));
const corners = Array.from({ length: 32 }, (_, c) => Object.fromEntries(LEG_KEYS.map((k, i) => [k, c >> i & 1 ? 1 : -1])));
const ends = LEG_KEYS.flatMap(k => [-1, 1].map(s => ({ ...zero, [k]: s })));
const shapes = [zero, ...ends, ...corners, ...Object.values(LEG_PRESETS).slice(1)];
const mm = v => (1000 * v).toFixed(2), deg = Math.PI / 180;

// ---- only the lower body moves; the upper body measures the same ---------------------------------------
const params = { ...SHAPES.teardrop, size: CUPS.D, soft: .55, areola: .45 };
const size = m => bandInches(m.underbustCm) + US_CUPS[cupIndexFromInches(m.bustCm / 2.54 - bandInches(m.underbustCm))];
for (const [id, raw] of Object.entries(styles)) {
  assert.ok(raw.sway, id + ' carries the S-shaped stance');
  for (const band of bodyBands()) for (const legs of [zero, LEG_PRESETS.pear, LEG_PRESETS.slim]) {
    const N = withLegs(withBand(raw, band), legs), S = withStance(N, 'sway');
    assert.equal(withStance(N, 'natural'), N); assert.equal(withStance(N, 'sway'), S, 'cached'); assert.equal(restOf(S), N);
    for (const v of S.wide1.list) if (H0.mob1[v] > 0) for (let c = 0; c < 3; c++) assert.equal(S.base1[3 * v + c], N.base1[3 * v + c], id + ' breast skin moved');
    const a = buildBody(N, params).measurements, b = buildBody(S, params).measurements;
    for (const k of ['bustCm', 'underbustCm']) assert.equal(b[k], a[k], `${id} ${band}: ${k} differs between stances`);
    assert.equal(size(b), size(a));
  }
}

// ---- floor, contacts, angles ---------------------------------------------------------------------------
const graft = packed.pelvis.firstVertex, X0 = H0.base0, n0 = H0.n0;
const footOf = side => Array.from({ length: n0 }, (_, i) => i).filter(i => side * X0[3 * i] > 0 && X0[3 * i + 1] < H0.floorY + .09);
const freeFoot = footOf(1), standing = footOf(-1), heelOf = H0.landmarks.leftAnkle.position[2] - .01;
const l1 = H0.leg1, a1 = H0.arm1, wristY = H0.landmarks.leftWrist.position[1];
const { posterior } = packed.pelvis, patch = packed.faces.filter(f => f.some(v => v >= graft));
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const crossV = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], unit = a => a.map(x => x / Math.hypot(...a));
function pelvisRelief(P) { // as tools/check-legs.mjs (tools/check-pelvis.py, on any body)
  const at = i => [P[3 * i], P[3 * i + 1], P[3 * i + 2]], out = unit(crossV(unit(sub(at(posterior.left), at(posterior.right))), unit(sub(at(posterior.front), at(posterior.back))))), c = at(posterior.center);
  const height = posterior.rim.map(v => 1000 * dot(sub(at(v), c), out)), core = posterior.inner.map(v => 1000 * dot(sub(at(v), c), out));
  let flipped = 0, collapsed = 0;
  for (const f of patch) {
    const p = f.map(at); for (let k = 1; k + 1 < f.length; k++) { const n = crossV(sub(p[k], p[0]), sub(p[k + 1], p[0])); if (Math.hypot(...n) < 1e-9) collapsed++; }
    if (f.some(v => posterior.rim.includes(v) || posterior.inner.includes(v) || v === posterior.center)) for (let k = 1; k + 1 < f.length; k++) if (dot(crossV(sub(p[k], p[0]), sub(p[k + 1], p[0])), out) <= 1e-9) flipped++;
  }
  return { ok: Math.min(...height) > 1 && Math.max(...height) < 2.3 && Math.max(...core) < Math.min(...height) - .5 && !flipped && !collapsed, height, flipped, collapsed };
}
const rows = [];
let worst = { toe: 0, sole: 0, thigh: Infinity, hand: Infinity };
for (const [id, raw] of Object.entries(styles)) for (const legs of shapes) {
  const N = withLegs(raw, legs), S = withStance(N, 'sway'), P = S.base0, F = S.floorY;
  const c = Math.cos(S.roll), s = Math.sin(S.roll), wy = o => s * P[o] + c * (P[o + 1] - F) + F + S.poseLift, wx = o => c * P[o] - s * (P[o + 1] - F) + S.poseShift;
  const low = list => Math.min(...list.map(i => wy(3 * i)));
  const name = id + ' ' + LEG_KEYS.map(k => legs[k]).join('/');
  // the standing sole: on the floor, flat (contact from the heel to the ball)
  const stand = low(standing), contact = standing.filter(i => wy(3 * i) < stand + .003), span = Math.max(...contact.map(i => P[3 * i + 2])) - Math.min(...contact.map(i => P[3 * i + 2]));
  assert.ok(Math.abs(Math.min(stand, low(freeFoot)) - F) < 1e-6, name + ': the figure does not stand on the floor');
  assert.ok(stand - F < .0015, name + ': the standing sole is ' + mm(stand - F) + ' mm off the floor');
  assert.ok(span > .15, name + ': the standing sole is not flat on the floor (contact ' + mm(span) + ' mm long)');
  // the free foot: forefoot on the floor, heel up
  const toe = low(freeFoot) - F, heel = Math.min(...freeFoot.filter(i => X0[3 * i + 2] < heelOf).map(i => wy(3 * i))) - F;
  assert.ok(toe > -.0015 && toe < .0015, name + ': the free forefoot is ' + mm(toe) + ' mm off the floor');
  assert.ok(heel > .03, name + ': the free heel is only ' + mm(heel) + ' mm up');
  // contacts on the simulated surface, as tools/check-legs.mjs judges the natural stance: the thighs keep more
  // than 6 mm (hosiery), each hand stays 3 to 30 mm off the legs and passes into nothing
  const P1 = S.base1, X1 = restOf(S).base1;
  const thigh = intrusion(P1, S.faces1, i => l1[i] > .6, i => l1[i] < -.6);
  assert.ok(thigh.depth === 0 && thigh.gap > .006, name + ': the thighs keep no room for hosiery (overlap ' + mm(thigh.depth) + ' mm, gap ' + mm(thigh.gap) + ' mm)');
  const wrist = S.landmarks.leftWrist.position[1] + .01;
  for (const side of [1, -1]) {
    const hand = i => a1[i] > .9 && side * X1[3 * i] > 0 && P1[3 * i + 1] < Math.max(S.landmarks.leftWrist.position[1], S.landmarks.rightWrist.position[1]) + .01;
    const nearLegs = intrusion(P1, S.faces1, hand, i => Math.abs(l1[i]) > .3 && a1[i] < .05, .06), intoBody = intrusion(P1, S.faces1, hand, i => a1[i] < .05 && P1[3 * i + 1] < wrist + .08);
    assert.ok(nearLegs.depth === 0 && intoBody.depth === 0 && nearLegs.gap > .003 && nearLegs.gap < .03, name + ': a hand meets the body or drifts off (' + mm(Math.max(nearLegs.depth, intoBody.depth)) + ' mm in, gap ' + mm(nearLegs.gap) + ' mm)');
    worst.hand = Math.min(worst.hand, nearLegs.gap); worst.handFar = Math.max(worst.handFar ?? 0, nearLegs.gap);
  }
  const pelvis = pelvisRelief(P); assert.ok(pelvis.ok, name + ': the grafted pelvis ' + JSON.stringify(pelvis));
  assert.ok(S.bounds.min[1] > F - .1, name + ': bounds');
  worst.toe = Math.max(worst.toe, Math.abs(toe)); worst.sole = Math.max(worst.sole, stand - F); worst.thigh = Math.min(worst.thigh, thigh.gap);
  if (legs === zero) {
    const L = S.landmarks, at = p => [c * p[0] - s * (p[1] - F), s * p[0] + c * (p[1] - F)];
    const hl = at(L.leftHip.position), hr = at(L.rightHip.position), sl = at(L.leftShoulder.position), sr = at(L.rightShoulder.position);
    const pelvis = Math.atan2(hr[1] - hl[1], hl[0] - hr[0]) / deg, shoulders = Math.atan2(sl[1] - sr[1], sl[0] - sr[0]) / deg;
    assert.ok(pelvis > 4 && pelvis < 8, id + ': hip line leans ' + pelvis.toFixed(2) + '°');
    assert.ok(shoulders > 2 && shoulders < 4, id + ': shoulder line leans ' + shoulders.toFixed(2) + '°');
    // centre of mass (volume centroid of the closed level-0 surface) over the standing foot's contact
    let v = 0, cx = 0, cz = 0;
    for (const f of packed.faces) for (let k = 1; k + 1 < f.length; k++) {
      const A = 3 * f[0], B = 3 * f[k], D = 3 * f[k + 1], p = [A, B, D].map(o => [wx(o), wy(o), P[o + 2]]);
      const vol = (p[0][0] * (p[1][1] * p[2][2] - p[1][2] * p[2][1]) - p[0][1] * (p[1][0] * p[2][2] - p[1][2] * p[2][0]) + p[0][2] * (p[1][0] * p[2][1] - p[1][1] * p[2][0])) / 6;
      v += vol; cx += vol * (p[0][0] + p[1][0] + p[2][0]) / 4; cz += vol * (p[0][2] + p[1][2] + p[2][2]) / 4;
    }
    cx /= v; cz /= v;
    const xs = contact.map(i => wx(3 * i)), zs = contact.map(i => P[3 * i + 2]);
    const inside = cx > Math.min(...xs) - .012 && cx < Math.max(...xs) + .012 && cz > Math.min(...zs) && cz < Math.max(...zs);
    assert.ok(inside, id + ': the centre of mass is not over the standing foot');
    rows.push({ style: id, 'hip line°': pelvis.toFixed(2), 'shoulder line°': shoulders.toFixed(2), 'free heel mm': mm(heel), 'thigh gap mm': mm(thigh.gap),
      'COM − sole centre x mm': mm(cx - (Math.min(...xs) + Math.max(...xs)) / 2), 'COM along sole': ((cz - Math.min(...zs)) / (Math.max(...zs) - Math.min(...zs))).toFixed(2) });
  }
}
console.table(rows);

// ---- the breasts under the figure's turn (figure.js turns the drawn body by roll; the tissue is simulated in
// the world, so gravity leans in the body's frame) --------------------------------------------------------------
{
  const S = withStance(withBand(H0, 36), 'sway'), body = buildBody(S, params), soft = new Soft(body.sim, .55);
  soft.setLean(S.roll);
  const M = y => { const c = Math.cos(S.roll), s = Math.sin(S.roll); return { elements: [c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, y, 0, 1] }; };
  const err = () => Math.max(...[1, -1].map(sd => Math.abs(soft.volume(sd, soft.local, soft.origin[sd]) / soft.restVolume[sd] - 1)));
  soft.setSupport(0, 0, true); soft.place(M(0));
  for (let k = 0; k < 600; k++) { soft.wake(); soft.step(1 / 120, M(0)); }
  const lean = [1, -1].map(sd => soft.disp[3 * H0.tip[sd]]);
  let y = 0, v = .55, worstVolume = err(), frames = 0;
  for (; frames < 1200; frames++) { v += (-y * 160 - v * 9) / 120; y += v / 120; if (Math.abs(v) > 1e-3) soft.wake(1); if (!soft.step(1 / 120, M(y))) break; worstVolume = Math.max(worstVolume, err()); }
  console.log('breasts on the turned chest: nipples move sideways', lean.map(mm).join(' / '), 'mm (left / right); jump volume error', (100 * worstVolume).toFixed(3), '%, asleep after', (frames / 120).toFixed(1), 's');
  assert.ok(lean.every(d => d < -.0005) && Math.abs(lean[0] - lean[1]) > 1e-5, 'the breasts must hang toward the lower (right) shoulder, the two a little differently');
  assert.ok(worstVolume < .01, 'a jump must keep the breasts\' volume');
  assert.ok(frames < 1200, 'the breasts must fall asleep after a jump');
}
console.log(`stance ok: ${Object.keys(styles).length} styles × ${shapes.length} lower-body shapes; worst free forefoot ${mm(worst.toe)} mm and standing sole ${mm(worst.sole)} mm off the floor, closest thighs ${mm(worst.thigh)} mm, hands ${mm(worst.hand)} to ${mm(worst.handFar)} mm off the legs`);
