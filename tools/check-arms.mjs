// Every arm pose of the table (tools/body-pose.mjs: ARMS; src/human.js: withArms; built by tools/build-body.mjs:
// armField), without a browser:
//   - body.json carries the table's arm poses, in its order, on every style;
//   - the breasts' skin is the hanging arms' skin, vertex for vertex, and the tapes read the same: bust and
//     underbust, the measured size and the cup's scale, on every style and band;
//   - over every stance, style, slider end, preset and corner of the lower-body slider box (all of them under the natural
//     and S-shaped stances, the two extremes under the others): no forearm or hand passes into the trunk, the hips or the
//     legs, and the two hands do not pass into each other;
//   - a raised arm: the elbow soft (bent within ELBOW degrees) and the upper arm in front of the coronal plane by FWD
//     degrees (its angle to that plane, seen from the shoulder);
//   - the skin of a posed forearm and hand is not stretched or squeezed beyond SKIN (no ballooned or collapsed wrist);
//   - the breasts: a jump keeps their volume (1 %) and they fall asleep.
//   node tools/check-arms.mjs [arm pose...]
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { prepareHuman, applyBodyStyle, withBand, withLegs, withStance, withArms, restOf, buildBody, LEG_KEYS, LEG_PRESETS, SHAPES, CUPS, bodyBands } from '../src/human.js';
import { bandInches, cupIndexFromInches, US_CUPS } from '../src/cup-size.js';
import { ARMS, STANCES, armOf } from './body-pose.mjs';
import { intrusion } from './pose-metrics.mjs';
import { Soft } from '../src/soft.js';

const read = name => JSON.parse(readFileSync(new URL('../public/' + name, import.meta.url)));
const packed = read('body.json'), H0 = prepareHuman(packed);
const styles = { standard: H0 };
for (const id of ['full', 'mature']) styles[id] = applyBodyStyle(H0, id, read('bodies/' + id + '.json'));
assert.deepEqual(Object.keys(packed.arms), Object.keys(ARMS), 'body.json must carry the table\'s arm poses in its order (node tools/build-body.mjs)');
for (const [id, raw] of Object.entries(styles)) assert.deepEqual(Object.keys(raw.armPoses), Object.keys(ARMS), id + ' carries every arm pose');
const poses = process.argv.length > 2 ? process.argv.slice(2) : Object.keys(ARMS);
for (const a of poses) assert.ok(ARMS[a], 'unknown arm pose ' + a);
assert.equal(withArms(H0, 'down'), H0);
const zero = Object.fromEntries(LEG_KEYS.map(k => [k, 0]));
const corners = Array.from({ length: 32 }, (_, c) => Object.fromEntries(LEG_KEYS.map((k, i) => [k, c >> i & 1 ? 1 : -1])));
const ends = LEG_KEYS.flatMap(k => [-1, 1].map(s => ({ ...zero, [k]: s })));
const shapes = [zero, ...ends, ...corners, ...Object.values(LEG_PRESETS).slice(1)];
const stances = ['natural', ...Object.keys(STANCES)];
const mm = v => (1000 * v).toFixed(1);

// ---- the breasts and the tapes are the hanging arms' ---------------------------------------------------
const params = { ...SHAPES.teardrop, size: CUPS.D, soft: .55, areola: .45 };
const size = m => bandInches(m.underbustCm) + US_CUPS[cupIndexFromInches(m.bustCm / 2.54 - bandInches(m.underbustCm))];
const mob = [...H0.mob1.keys()].filter(v => H0.mob1[v] > 0);
for (const [id, raw] of Object.entries(styles)) for (const band of bodyBands()) for (const legs of [zero, LEG_PRESETS.pear]) for (const stance of ['natural', 'sway']) {
  const N = withStance(withLegs(withBand(raw, band), legs), stance), a = buildBody(N, params);
  for (const arms of poses) {
    const V = withArms(N, arms), name = `${arms} ${id} ${band} ${stance}`;
    assert.equal(withArms(N, arms), V, 'cached'); assert.equal(V.armsDown, N); assert.equal(restOf(V), restOf(N)); assert.equal(V.arms, arms);
    for (const v of mob) for (let c = 0; c < 3; c++) assert.equal(V.base1[3 * v + c], N.base1[3 * v + c], name + ': breast skin moved');
    const b = buildBody(V, params);
    for (const k of ['bustCm', 'underbustCm']) assert.equal(b.measurements[k], a.measurements[k], `${name}: ${k} differs from the hanging arms`);
    assert.equal(b.scale, a.scale, name + ': cup scale'); assert.equal(size(b.measurements), size(a.measurements));
    for (const v of mob) for (let c = 0; c < 3; c++) assert.equal(b.nat.p1[3 * v + c], a.nat.p1[3 * v + c], name + ': the cup shape differs');
  }
}

// ---- forearms and hands against the body --------------------------------------------------------------
const { forearm } = H0.reaction, a1 = H0.arm1, X1 = H0.base1;
const ELBOW = [15, 25], FWD = [10, 15];
// how far a pose may stretch or squeeze the skin of a forearm and hand (an edge's length against the hanging arm's):
// a bent wrist and curled fingers stay well inside; a forearm's twist taken at the wrist alone, or a hand bent to
// reach the body, balloons the wrist and collapses it on the other side (seen at 1.3 to 4.3 and .14 to .4)
const SKIN = [.6, 1.25];
const armEdges = { 1: [], [-1]: [] };
{ const seen = new Set();
  for (const f of H0.faces1) for (let k = 0; k < f.length; k++) {
    const a = f[k], b = f[(k + 1) % f.length], key = a < b ? a + '/' + b : b + '/' + a, side = X1[3 * a] > 0 ? 1 : -1;
    if (forearm.share1[a] > .9 && forearm.share1[b] > .9 && !seen.has(key)) { seen.add(key); armEdges[side].push(a, b); }
  } }
const edge = (P, a, b) => Math.hypot(P[3 * a] - P[3 * b], P[3 * a + 1] - P[3 * b + 1], P[3 * a + 2] - P[3 * b + 2]);
const sub = (a, b) => a.map((v, i) => v - b[i]);
const angle = (a, b) => Math.acos(Math.max(-1, Math.min(1, (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / Math.hypot(...a) / Math.hypot(...b)))) * 180 / Math.PI;
const range = ([lo, hi], v, what) => v >= lo && v <= hi ? null : `${what} ${v.toFixed(1)}°, not ${lo}–${hi}° (${v < lo ? 'under' : 'over'} by ${(v < lo ? lo - v : v - hi).toFixed(1)}°)`;
const rows = [], worst = Object.fromEntries(poses.map(a => [a, { into: 0, bodies: 0 }]));
const keep = (w, k, [lo, hi]) => { w[k] = w[k] ? [Math.min(w[k][0], lo), Math.max(w[k][1], hi)] : [lo, hi]; };
// lazy: every corner of the slider box under the natural and the S-shaped stances, the ends, presets and the two
// extreme corners under the others; run them all if a stance changes
const extremes = [zero, ...ends, corners[0], corners[31], ...Object.values(LEG_PRESETS).slice(1)];
const t0 = performance.now();
for (const [id, raw] of Object.entries(styles)) for (const stance of stances) for (const legs of ['natural', 'sway'].includes(stance) ? shapes : extremes) {
  const N = withStance(withLegs(raw, legs), stance);
  for (const arms of poses) {
    const def = ARMS[arms], w = worst[arms], V = withArms(N, arms), P1 = V.base1, L = V.landmarks, name = `${arms} ${stance} ${id} ${LEG_KEYS.map(k => legs[k]).join('/')}`;
    const lower = (side, v) => forearm.share1[v] > .9 && side * X1[3 * v] > 0, row = { arms, stance };
    w.bodies++;
    for (const [S, side, hand] of [['L', 1, 'left'], ['R', -1, 'right']]) {
      const arm = armOf(def, S); if (!arm) continue;
      const fail = [], into = intrusion(P1, V.faces1, v => lower(side, v), v => a1[v] < .05, .06);
      if (into.depth > 0) fail.push(`passes ${mm(into.depth)} mm into the body`);
      w.into = Math.max(w.into, into.depth);
      const sh = L[hand + 'Shoulder'].position, el = L[hand + 'Elbow'].position, wr = L[hand + 'Wrist'].position, elbow = 180 - angle(sub(sh, el), sub(wr, el));
      const fwd = Math.asin((el[2] - sh[2]) / Math.hypot(...sub(el, sh))) * 180 / Math.PI;
      fail.push(range(ELBOW, elbow, 'the elbow is bent'), range(FWD, fwd, 'the upper arm is in front of the coronal plane by'));
      keep(w, 'elbow', [elbow, elbow]); keep(w, 'fwd', [fwd, fwd]);
      row[hand + ' elbow°'] = elbow.toFixed(1); row[hand + ' fwd°'] = fwd.toFixed(1);
      const E = armEdges[side], R = restOf(V).base1; let lo = 1, hi = 1;
      for (let k = 0; k < E.length; k += 2) { const l = edge(R, E[k], E[k + 1]); if (l > 1e-4) { const r = edge(P1, E[k], E[k + 1]) / l; lo = Math.min(lo, r); hi = Math.max(hi, r); } }
      if (lo < SKIN[0] || hi > SKIN[1]) fail.push(`the skin of the forearm and hand is squeezed to ×${lo.toFixed(2)} and stretched to ×${hi.toFixed(2)} of the hanging arm's (allowed ×${SKIN[0]}–${SKIN[1]}): the wrist or a finger is deformed; spread a twist along the forearm instead of turning the hand at the wrist (tools/body-pose.mjs)`);
      keep(w, 'skin', [lo, hi]);
      const why = fail.filter(Boolean);
      assert.ok(!why.length, `${name}, the ${hand} arm: ${why.join('; ')}`);
    }
    const hands = intrusion(P1, V.faces1, v => lower(1, v), v => lower(-1, v), .06);
    assert.ok(hands.depth === 0, `${name}: the hands pass ${mm(hands.depth)} mm into each other`);
    if (legs === zero && id === 'standard') rows.push(row);
  }
}
console.table(rows);
console.log('contacts checked in', ((performance.now() - t0) / 1000).toFixed(0), 's');

// ---- the breasts under each pose: a jump keeps their volume and they fall asleep ---------------------------
for (const arms of poses) {
  const S = withArms(withBand(H0, 36), arms), body = buildBody(S, params), soft = new Soft(body.sim, .55);
  const M = y => ({ elements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, y, 0, 1] });
  const err = () => Math.max(...[1, -1].map(sd => Math.abs(soft.volume(sd, soft.local, soft.origin[sd]) / soft.restVolume[sd] - 1)));
  soft.setSupport(0, 0, true); soft.place(M(0));
  for (let k = 0; k < 600; k++) { soft.wake(); soft.step(1 / 120, M(0)); }
  let y = 0, v = .55, worstVolume = err(), frames = 0;
  for (; frames < 1200; frames++) { v += (-y * 160 - v * 9) / 120; y += v / 120; if (Math.abs(v) > 1e-3) soft.wake(1); if (!soft.step(1 / 120, M(y))) break; worstVolume = Math.max(worstVolume, err()); }
  console.log(arms, 'breasts: jump volume error', (100 * worstVolume).toFixed(3), '%, asleep after', (frames / 120).toFixed(1), 's');
  assert.ok(worstVolume < .01, arms + ': a jump must keep the breasts\' volume');
  assert.ok(frames < 1200, arms + ': the breasts must fall asleep after a jump');
}
const span = r => `${r[0].toFixed(1)}–${r[1].toFixed(1)}°`;
for (const [arms, w] of Object.entries(worst)) console.log(`${arms} ok: ${w.bodies} bodies (${Object.keys(styles).length} styles, ${stances.length} stances, lower-body shapes); deepest forearm or hand in the body ${mm(w.into)} mm; elbows bent ${span(w.elbow)}, upper arms ${span(w.fwd)} in front of the coronal plane; forearm and hand skin ×${w.skin[0].toFixed(2)}–${w.skin[1].toFixed(2)} of the hanging arm's`);
