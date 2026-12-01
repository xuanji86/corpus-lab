// Every stance of the table (tools/body-pose.mjs: STANCES; src/human.js: withStance; built by
// tools/build-body.mjs: stanceField), without a browser:
//   - body.json carries the table's stances, in its order, on every style;
//   - from under the breasts up it is the natural body, vertex for vertex: the same tape measures, cup fit
//     and bra size on every style and band;
//   - each foot as the stance names it: a 'flat' sole lies on the floor from the heel to the ball, a 'ball'
//     forefoot touches the floor with its heel up;
//   - the legs (thighs, calves and feet) do not pass into each other and keep room for hosiery, nor the hands
//     into the hips, thighs and groin;
//   - the hip line and the shoulder line lean by the stance's angles; the centre of mass stands inside the
//     support (the convex hull of the feet's contact with the floor);
//   - on every style, at every slider end and corner of the lower-body slider box, and at the presets;
//   - the breasts on the chest as drawn: under a turned figure they hang toward the lower shoulder, the two a
//     little differently; a jump keeps their volume (1 %) and they fall asleep.
//   node tools/check-stance.mjs [stance...]
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { prepareHuman, applyBodyStyle, withBand, withLegs, withStance, restOf, buildBody, LEG_KEYS, LEG_PRESETS, SHAPES, CUPS, bodyBands } from '../src/human.js';
import { bandInches, cupIndexFromInches, US_CUPS } from '../src/cup-size.js';
import { STANCES } from './body-pose.mjs';
import { intrusion } from './pose-metrics.mjs';
import { Soft } from '../src/soft.js';

const read = name => JSON.parse(readFileSync(new URL('../public/' + name, import.meta.url)));
const packed = read('body.json'), H0 = prepareHuman(packed);
const styles = { standard: H0 };
for (const id of ['full', 'mature']) styles[id] = applyBodyStyle(H0, id, read('bodies/' + id + '.json'));
assert.deepEqual(Object.keys(packed.stances), Object.keys(STANCES), 'body.json must carry the table\'s stances in its order (node tools/build-body.mjs)');
for (const [id, raw] of Object.entries(styles)) assert.deepEqual(Object.keys(raw.stances), Object.keys(STANCES), id + ' carries every stance');
const stances = process.argv.length > 2 ? process.argv.slice(2) : Object.keys(STANCES); // node tools/check-stance.mjs [stance...]
for (const s of stances) assert.ok(STANCES[s], 'unknown stance ' + s);
const zero = Object.fromEntries(LEG_KEYS.map(k => [k, 0]));
const corners = Array.from({ length: 32 }, (_, c) => Object.fromEntries(LEG_KEYS.map((k, i) => [k, c >> i & 1 ? 1 : -1])));
const ends = LEG_KEYS.flatMap(k => [-1, 1].map(s => ({ ...zero, [k]: s })));
const shapes = [zero, ...ends, ...corners, ...Object.values(LEG_PRESETS).slice(1)];
const mm = v => (1000 * v).toFixed(2), deg = Math.PI / 180;

// ---- only the lower body moves; the upper body measures the same ---------------------------------------
const params = { ...SHAPES.teardrop, size: CUPS.D, soft: .55, areola: .45 };
const size = m => bandInches(m.underbustCm) + US_CUPS[cupIndexFromInches(m.bustCm / 2.54 - bandInches(m.underbustCm))];
for (const [id, raw] of Object.entries(styles)) for (const band of bodyBands()) for (const legs of [zero, LEG_PRESETS.pear, LEG_PRESETS.slim]) {
  const N = withLegs(withBand(raw, band), legs), a = buildBody(N, params).measurements;
  assert.equal(withStance(N, 'natural'), N);
  for (const stance of stances) {
    const S = withStance(N, stance);
    assert.equal(withStance(N, stance), S, 'cached'); assert.equal(restOf(S), N); assert.equal(S.stance, stance);
    for (const v of S.wide1.list) if (H0.mob1[v] > 0) for (let c = 0; c < 3; c++) assert.equal(S.base1[3 * v + c], N.base1[3 * v + c], `${stance} ${id}: breast skin moved`);
    const b = buildBody(S, params).measurements;
    for (const k of ['bustCm', 'underbustCm']) assert.equal(b[k], a[k], `${stance} ${id} ${band}: ${k} differs between stances`);
    assert.equal(size(b), size(a));
  }
}

// ---- floor, contacts, angles ---------------------------------------------------------------------------
const graft = packed.pelvis.firstVertex, X0 = H0.base0, n0 = H0.n0;
const footOf = side => Array.from({ length: n0 }, (_, i) => i).filter(i => side * X0[3 * i] > 0 && X0[3 * i + 1] < H0.floorY + .09);
const soles = { L: footOf(1), R: footOf(-1) }, heelOf = { L: H0.landmarks.leftAnkle.position[2] - .01, R: H0.landmarks.rightAnkle.position[2] - .01 };
const l1 = H0.leg1, a1 = H0.arm1;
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
// the convex hull of points [x, z] (monotone chain, counter-clockwise), and whether p lies in it
function hull(points) {
  const p = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]), turn = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = list => { const h = []; for (const q of list) { while (h.length > 1 && turn(h[h.length - 2], h[h.length - 1], q) <= 0) h.pop(); h.push(q); } h.pop(); return h; };
  return [...half(p), ...half(p.reverse())];
}
// the distance (m) from p to the hull's nearest edge, negative outside
const inside = (h, p) => Math.min(...h.map((a, k) => { const b = h[(k + 1) % h.length], l = Math.hypot(b[0] - a[0], b[1] - a[1]); return ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])) / l; }));
const rows = [], worst = {};
for (const stance of stances) {
  const def = STANCES[stance], w = worst[stance] = { toe: 0, sole: 0, thigh: Infinity, hand: Infinity, handFar: 0, heel: Infinity };
  for (const [id, raw] of Object.entries(styles)) for (const legs of shapes) {
    const N = withLegs(raw, legs), S = withStance(N, stance), P = S.base0, F = S.floorY;
    const c = Math.cos(S.roll), s = Math.sin(S.roll), wy = o => s * P[o] + c * (P[o + 1] - F) + F + S.poseLift, wx = o => c * P[o] - s * (P[o + 1] - F) + S.poseShift;
    const low = list => Math.min(...list.map(i => wy(3 * i)));
    const name = stance + ' ' + id + ' ' + LEG_KEYS.map(k => legs[k]).join('/');
    const lows = { L: low(soles.L), R: low(soles.R) }, heels = {};
    assert.ok(Math.abs(Math.min(lows.L, lows.R) - F) < 1e-6, name + ': the figure does not stand on the floor');
    for (const side of ['L', 'R']) {
      const foot = soles[side], at = lows[side] - F;
      if (def.feet[side] === 'flat') { // on the floor, flat: contact from the heel to the ball
        const contact = foot.filter(i => wy(3 * i) < lows[side] + .003), span = Math.max(...contact.map(i => P[3 * i + 2])) - Math.min(...contact.map(i => P[3 * i + 2]));
        assert.ok(at < .0015, `${name}: the ${side} sole is ${mm(at)} mm off the floor`);
        assert.ok(span > .15, `${name}: the ${side} sole is not flat on the floor (contact ${mm(span)} mm long)`);
        w.sole = Math.max(w.sole, at);
      } else { // the forefoot on the floor, the heel up
        const heel = Math.min(...foot.filter(i => X0[3 * i + 2] < heelOf[side]).map(i => wy(3 * i))) - F;
        assert.ok(at > -.0015 && at < .0015, `${name}: the ${side} forefoot is ${mm(at)} mm off the floor`);
        assert.ok(heel > .03, `${name}: the ${side} heel is only ${mm(heel)} mm up`);
        w.toe = Math.max(w.toe, Math.abs(at)); w.heel = Math.min(w.heel, heel); heels[side] = heel;
      }
    }
    // contacts on the simulated surface, as tools/check-legs.mjs judges the natural stance: the legs keep more
    // than 6 mm (hosiery), each hand stays 3 to 30 mm off the legs and passes into nothing
    const P1 = S.base1, X1 = restOf(S).base1;
    const thigh = intrusion(P1, S.faces1, i => l1[i] > .6, i => l1[i] < -.6);
    assert.ok(thigh.depth === 0 && thigh.gap > .006, name + ': the legs keep no room for hosiery (overlap ' + mm(thigh.depth) + ' mm, gap ' + mm(thigh.gap) + ' mm)');
    const wrist = S.landmarks.leftWrist.position[1] + .01;
    for (const side of [1, -1]) {
      const hand = i => a1[i] > .9 && side * X1[3 * i] > 0 && P1[3 * i + 1] < Math.max(S.landmarks.leftWrist.position[1], S.landmarks.rightWrist.position[1]) + .01;
      const nearLegs = intrusion(P1, S.faces1, hand, i => Math.abs(l1[i]) > .3 && a1[i] < .05, .06), intoBody = intrusion(P1, S.faces1, hand, i => a1[i] < .05 && P1[3 * i + 1] < wrist + .08);
      assert.ok(nearLegs.depth === 0 && intoBody.depth === 0 && nearLegs.gap > .003 && nearLegs.gap < .03, name + ': a hand meets the body or drifts off (' + mm(Math.max(nearLegs.depth, intoBody.depth)) + ' mm in, gap ' + mm(nearLegs.gap) + ' mm)');
      w.hand = Math.min(w.hand, nearLegs.gap); w.handFar = Math.max(w.handFar, nearLegs.gap);
    }
    const pelvis = pelvisRelief(P); assert.ok(pelvis.ok, name + ': the grafted pelvis ' + JSON.stringify(pelvis));
    assert.ok(S.bounds.min[1] > F - .1, name + ': bounds');
    w.thigh = Math.min(w.thigh, thigh.gap);
    if (legs === zero) {
      const L = S.landmarks, at = p => [c * p[0] - s * (p[1] - F), s * p[0] + c * (p[1] - F)];
      const hl = at(L.leftHip.position), hr = at(L.rightHip.position), sl = at(L.leftShoulder.position), sr = at(L.rightShoulder.position);
      const hips = Math.atan2(hr[1] - hl[1], hl[0] - hr[0]) / deg, shoulders = Math.atan2(sl[1] - sr[1], sl[0] - sr[0]) / deg;
      assert.ok(Math.abs(hips - def.pelvis) < 2, `${stance} ${id}: hip line leans ${hips.toFixed(2)}°, not about ${def.pelvis}°`);
      assert.ok(Math.abs(shoulders - def.roll) < 1, `${stance} ${id}: shoulder line leans ${shoulders.toFixed(2)}°, not about ${def.roll}°`);
      // centre of mass (volume centroid of the closed level-0 surface) inside the support
      let v = 0, cx = 0, cz = 0;
      for (const f of packed.faces) for (let k = 1; k + 1 < f.length; k++) {
        const A = 3 * f[0], B = 3 * f[k], D = 3 * f[k + 1], p = [A, B, D].map(o => [wx(o), wy(o), P[o + 2]]);
        const vol = (p[0][0] * (p[1][1] * p[2][2] - p[1][2] * p[2][1]) - p[0][1] * (p[1][0] * p[2][2] - p[1][2] * p[2][0]) + p[0][2] * (p[1][0] * p[2][1] - p[1][1] * p[2][0])) / 6;
        v += vol; cx += vol * (p[0][0] + p[1][0] + p[2][0]) / 4; cz += vol * (p[0][2] + p[1][2] + p[2][2]) / 4;
      }
      cx /= v; cz /= v;
      const support = hull([...soles.L, ...soles.R].filter(i => wy(3 * i) < F + .003).map(i => [wx(3 * i), P[3 * i + 2]])), margin = inside(support, [cx, cz]);
      assert.ok(margin > 0, `${stance} ${id}: the centre of mass is ${mm(-margin)} mm outside the support`);
      rows.push({ stance, style: id, 'hip line°': hips.toFixed(2), 'shoulder line°': shoulders.toFixed(2), 'heels mm': Object.entries(heels).map(([k, h]) => k + ' ' + mm(h)).join(', ') || '—',
        'leg gap mm': mm(thigh.gap), 'COM inside support by mm': mm(margin) });
    }
  }
}
console.table(rows);

// ---- the breasts on the chest as drawn (figure.js turns the drawn body by roll; the tissue is simulated in
// the world, so gravity leans in the body's frame) --------------------------------------------------------------
for (const stance of stances) {
  const S = withStance(withBand(H0, 36), stance), body = buildBody(S, params), soft = new Soft(body.sim, .55);
  soft.setLean(S.roll);
  const M = y => { const c = Math.cos(S.roll), s = Math.sin(S.roll); return { elements: [c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, y, 0, 1] }; };
  const err = () => Math.max(...[1, -1].map(sd => Math.abs(soft.volume(sd, soft.local, soft.origin[sd]) / soft.restVolume[sd] - 1)));
  soft.setSupport(0, 0, true); soft.place(M(0));
  for (let k = 0; k < 600; k++) { soft.wake(); soft.step(1 / 120, M(0)); }
  const lean = [1, -1].map(sd => soft.disp[3 * H0.tip[sd]]);
  let y = 0, v = .55, worstVolume = err(), frames = 0;
  for (; frames < 1200; frames++) { v += (-y * 160 - v * 9) / 120; y += v / 120; if (Math.abs(v) > 1e-3) soft.wake(1); if (!soft.step(1 / 120, M(y))) break; worstVolume = Math.max(worstVolume, err()); }
  console.log(stance, 'breasts: nipples move sideways', lean.map(mm).join(' / '), 'mm (left / right); jump volume error', (100 * worstVolume).toFixed(3), '%, asleep after', (frames / 120).toFixed(1), 's');
  if (S.roll > 0) assert.ok(lean.every(d => d < -.0005) && Math.abs(lean[0] - lean[1]) > 1e-5, stance + ': the breasts must hang toward the lower (right) shoulder, the two a little differently');
  assert.ok(worstVolume < .01, stance + ': a jump must keep the breasts\' volume');
  assert.ok(frames < 1200, stance + ': the breasts must fall asleep after a jump');
}
for (const [stance, w] of Object.entries(worst)) console.log(`${stance} ok: ${Object.keys(styles).length} styles × ${shapes.length} lower-body shapes; worst forefoot ${mm(w.toe)} mm and flat sole ${mm(w.sole)} mm off the floor, lowest heel ${w.heel === Infinity ? '—' : mm(w.heel) + ' mm'}, closest legs ${mm(w.thigh)} mm, hands ${mm(w.hand)} to ${mm(w.handFar)} mm off the legs`);
