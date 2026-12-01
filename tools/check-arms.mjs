// Every arm pose of the table (tools/body-pose.mjs: ARMS; src/human.js: withArms; built by tools/build-body.mjs:
// armField), without a browser:
//   - body.json carries the table's arm poses, in its order, on every style;
//   - the breasts' skin is the hanging arms' skin, vertex for vertex, and the tapes read the same: bust and
//     underbust, the measured size and the cup's scale, on every style and band;
//   - over every stance, style, slider end, preset and corner of the lower-body slider box (all of them under the natural
//     and S-shaped stances, the two extremes under the others): no forearm or hand
//     passes into the trunk, the hips or the legs, and the two hands do not pass into each other; a raised arm's elbow
//     is soft (bent within ELBOW); a hand that rests on something (the body, or the other hand) lies on it: its palm
//     within PALM mm and facing it, and as many fingertips as the pose names within TIP mm; a wrist bends no more than
//     the pose allows;
//   - the breasts: a jump keeps their volume (1 %) and they fall asleep.
//   node tools/check-arms.mjs [arm pose...]
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { prepareHuman, applyBodyStyle, withBand, withLegs, withStance, withArms, restOf, buildBody, accumulateNormals, LEG_KEYS, LEG_PRESETS, SHAPES, CUPS, bodyBands } from '../src/human.js';
import { bandInches, cupIndexFromInches, US_CUPS } from '../src/cup-size.js';
import { ARMS, STANCES, armOf } from './body-pose.mjs';
import { intrusion, nearestOnSurface } from './pose-metrics.mjs';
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
const mm = v => (1000 * v).toFixed(2);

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
const { forearm } = H0.reaction, a1 = H0.arm1, X1 = H0.base1, marks = packed.handMarks;
const PALM = .015, TIP = .010, ELBOW = [15, 25], FACING = -.5;
const all1 = Uint32Array.from({ length: H0.n1 }, (_, i) => i), sub = (a, b) => a.map((v, i) => v - b[i]);
const angle = (a, b) => Math.acos(Math.max(-1, Math.min(1, (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / Math.hypot(...a) / Math.hypot(...b)))) * 180 / Math.PI;
const rows = [], worst = Object.fromEntries(poses.map(a => [a, { into: 0, bodies: 0, palm: [Infinity, -Infinity], tips: Infinity, elbow: [Infinity, -Infinity], wrist: 0, facing: -Infinity }]));
// lazy: every corner of the slider box under the natural and the S-shaped stances, the ends, presets and the two
// extreme corners under the others (each seated hand costs a fifth of a second); run them all if a stance changes
const extremes = [zero, ...ends, corners[0], corners[31], ...Object.values(LEG_PRESETS).slice(1)];
const t0 = performance.now();
for (const [id, raw] of Object.entries(styles)) for (const stance of stances) for (const legs of ['natural', 'sway'].includes(stance) ? shapes : extremes) {
  const N = withStance(withLegs(raw, legs), stance);
  for (const arms of poses) {
    const def = ARMS[arms], w = worst[arms], V = withArms(N, arms), P1 = V.base1, L = V.landmarks, name = `${arms} ${stance} ${id} ${LEG_KEYS.map(k => legs[k]).join('/')}`;
    const lower = (side, v) => forearm.share1[v] > .9 && side * X1[3 * v] > 0, row = { arms, stance };
    let N1 = null;
    w.bodies++;
    for (const [S, side, hand] of [['L', 1, 'left'], ['R', -1, 'right']]) {
      const arm = armOf(def, S); if (!arm) continue;
      const into = intrusion(P1, V.faces1, v => lower(side, v), v => a1[v] < .05, .06);
      assert.ok(into.depth === 0, `${name}: the ${hand} forearm or hand passes ${mm(into.depth)} mm into the body`);
      w.into = Math.max(w.into, into.depth);
      const sh = L[hand + 'Shoulder'].position, el = L[hand + 'Elbow'].position, wr = L[hand + 'Wrist'].position, elbow = 180 - angle(sub(sh, el), sub(wr, el));
      if (arm.raise) {
        assert.ok(elbow >= ELBOW[0] && elbow <= ELBOW[1], `${name}: the ${hand} elbow is bent ${elbow.toFixed(1)}°, not ${ELBOW.join('–')}° (${elbow < ELBOW[0] ? 'too straight' : 'too bent'} by ${(elbow < ELBOW[0] ? ELBOW[0] - elbow : elbow - ELBOW[1]).toFixed(1)}°)`);
        w.elbow = [Math.min(w.elbow[0], elbow), Math.max(w.elbow[1], elbow)]; row[hand + ' elbow°'] = elbow.toFixed(1);
        continue;
      }
      const m = marks[hand], onto = arm.rest === 'body' ? v => a1[v] < .05 : v => lower(-side, v), gaps = new Map();
      nearestOnSurface(P1, V.faces1, v => v === m.palm || m.tips.includes(v), onto, .06, (v, d, sgn, n) => gaps.set(v, { d: sgn < 0 ? -d : d, n }));
      N1 ??= (() => { const n = new Float32Array(3 * V.n1); accumulateNormals(V.faces1, null, P1, n, all1); return n; })();
      const palm = gaps.get(m.palm), tips = m.tips.map(t => gaps.get(t)?.d ?? Infinity), on = tips.filter(d => d <= TIP).length;
      const o = 3 * m.palm, nl = Math.hypot(N1[o], N1[o + 1], N1[o + 2]), facing = palm ? (N1[o] * palm.n[0] + N1[o + 1] * palm.n[1] + N1[o + 2] * palm.n[2]) / nl : 1;
      const what = arm.rest === 'body' ? 'the body' : 'the other hand';
      assert.ok(palm && palm.d <= PALM, `${name}: the ${hand} palm is ${palm ? mm(palm.d) + ' mm' : 'more than 60 mm'} off ${what} (at most ${mm(PALM)} mm)`);
      assert.ok(facing <= FACING, `${name}: the ${hand} palm does not face ${what} (its normal against the surface's: ${facing.toFixed(2)}, at most ${FACING})`);
      assert.ok(on >= arm.tips, `${name}: only ${on} of the ${hand} fingertips lie within ${mm(TIP)} mm of ${what} (${tips.map(d => d === Infinity ? '—' : mm(d)).join(' / ')} mm, thumb first; ${arm.tips} wanted)`);
      if (arm.wristMax) {
        const k = 3 * m.knuckle, bend = angle(sub(wr, el), [P1[k] - wr[0], P1[k + 1] - wr[1], P1[k + 2] - wr[2]]);
        assert.ok(bend <= arm.wristMax, `${name}: the ${hand} wrist bends ${bend.toFixed(1)}°, more than ${arm.wristMax}° by ${(bend - arm.wristMax).toFixed(1)}°`);
        w.wrist = Math.max(w.wrist, bend); row[hand + ' wrist°'] = bend.toFixed(1);
      }
      w.palm = [Math.min(w.palm[0], palm.d), Math.max(w.palm[1], palm.d)]; w.facing = Math.max(w.facing, facing);
      w.tips = Math.min(w.tips, on);
      row[hand + ' palm mm'] = mm(palm.d); row[hand + ' tips mm'] = tips.map(d => d === Infinity ? '—' : (1000 * d).toFixed(0)).join('/'); row[hand + ' elbow°'] = elbow.toFixed(0);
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
for (const [arms, w] of Object.entries(worst)) console.log(`${arms} ok: ${w.bodies} bodies (${Object.keys(styles).length} styles, ${stances.length} stances, lower-body shapes); deepest forearm or hand in the body ${mm(w.into)} mm` +
  (w.elbow[0] < Infinity ? `, raised elbows bent ${w.elbow[0].toFixed(1)}–${w.elbow[1].toFixed(1)}°` : '') +
  (w.palm[0] < Infinity ? `, resting palms ${mm(w.palm[0])}–${mm(w.palm[1])} mm off (facing ≤ ${w.facing.toFixed(2)}), at least ${w.tips} fingertips on` : '') + (w.wrist ? `, wrists bent at most ${w.wrist.toFixed(1)}°` : ''));
