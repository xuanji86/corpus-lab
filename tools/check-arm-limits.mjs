// How far the shoulder and the elbow may turn (src/pose.js: JOINT_LIMITS, BEHIND, ROTATION; armRange, limitArm), measured
// and held, without a browser:
//   - the clinical rotation (src/pose.js: axial) is the elbow's crease as the rig turns it: against the crease measured on
//     the posed rig (the way the forearm goes as the elbow bends), within AXIAL degrees over the reach of the arm, every
//     style; it runs on without a jump over the whole reach (the roll's range moves smoothly as the arm rises);
//   - poses a person cannot take are refused (withinLimits) and brought to the nearest that is (limitArm: inside, and only
//     the angles that were out changed); poses a person takes are let through unchanged; so are the table's arm poses
//     and the hanging arms of every stance (with and without the lower-body sliders);
//   - at the limits (the corners of the shoulder's range, each with the rotation at both ends, and the elbow's), on every
//     body style: the forearm and hand skin stays inside SKIN (tools/pose-metrics.mjs; the edges and measure of
//     tools/check-arms.mjs) and the forearm and hand do not pass into the upper arm (the elbow folding onto itself) by
//     more than SELF.
// It prints, for the standard body, each angle swept wider than its limits: those two, how short the shoulder's skin
// (where the arm's weight blends into the trunk) gets against the hanging arm's, and how deep the upper arm passes into the
// trunk (the drag stops that by contact: src/reach.js; the armpit's own fold reads as some 2.7 cm at rest); and the roll's
// range (and the clinical rotation's) across the arm's reach.
//   node tools/check-arm-limits.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { prepareHuman, applyBodyStyle, layArms, withStance, withLegs, withBand, armAngles0 } from '../src/human.js';
import { applyRows } from '../src/subdiv.js';
import { HANGING, JOINT_LIMITS, armRange, limitArm, withinLimits, axial, armBody, poseArm, armEntries, ARM_KEYS, HUNG_IN, hangingTurn } from '../src/pose.js';
import { intrusion, forearmEdges, stretch, SKIN } from './pose-metrics.mjs';

const read = name => JSON.parse(readFileSync(new URL('../public/' + name, import.meta.url)));
const H0 = prepareHuman(read('body.json')), rig = H0.armRig();
const styles = { standard: H0, full: applyBodyStyle(H0, 'full', read('bodies/full.json')), mature: applyBodyStyle(H0, 'mature', read('bodies/mature.json')) };
// lazy: the elbow may fold onto itself by .5 mm (MakeHuman's linear skinning thins the inside of the elbow as it folds)
const SELF = 5e-4;
// A moving shoulder is checked against the elbow crease measured on the same style.
const AXIAL = 6;
const { share1 } = H0.reaction.forearm, arm1 = H0.arm1, X1 = H0.base1;
const left = v => X1[3 * v] > 0;
const fore = v => left(v) && share1[v] > .9, upper = v => left(v) && arm1[v] > .95 && share1[v] < .02, trunk = v => arm1[v] < .05;
const edges = forearmEdges(H0.faces1, share1, X1)[1], shoulder = [];
{ const seen = new Set(); for (const f of H0.faces1) for (let k = 0; k < f.length; k++) { const a = f[k], b = f[(k + 1) % f.length], key = a < b ? a + '/' + b : b + '/' + a;
  if (!seen.has(key) && left(a) && left(b) && arm1[a] > .05 && arm1[a] < .95 && arm1[b] > .05 && arm1[b] < .95) { seen.add(key); shoulder.push(a, b); } } }
// (posed as given, as layArms lays an arm: withArms would bring the angles inside the limits first)
const measure = (S, angles) => {
  const base0 = S.base0.slice(); layArms(S, { L: { ...HANGING, ...angles }, R: null }, base0);
  const P = applyRows(S.S1, base0, new Float32Array(3 * S.n1)), R = S.base1, skin = stretch(P, R, edges), sh = stretch(P, R, shoulder);
  return { skin, self: intrusion(P, H0.faces1, fore, upper, .03).depth, trunk: intrusion(P, H0.faces1, upper, trunk, .03).depth, shoulder: sh.lo };
};
const ok = m => m.skin.lo >= SKIN[0] && m.skin.hi <= SKIN[1] && m.self <= SELF;
const mm = v => +(1000 * v).toFixed(1), r1 = v => +v.toFixed(1);
const row = (key, x, m) => ({ [key + '°']: x, 'skin ×': `${m.skin.lo.toFixed(2)}–${m.skin.hi.toFixed(2)}`, 'elbow into itself mm': mm(m.self), 'shoulder ×': +m.shoulder.toFixed(2), 'upper arm into trunk mm': mm(m.trunk), ok: ok(m) ? 'ok' : 'OUT' });
const L = JOINT_LIMITS, range = (a, b, d) => { const o = []; for (let x = a; x <= b + 1e-9; x += d) o.push(x); return o; };
// the roll that gives the arm at off, fwd the clinical rotation g
const turned = (off, fwd, g) => ({ off, fwd, roll: g - axial({ off, fwd, roll: 0 }) });

// ---- the clinical rotation is the crease the rig turns -----------------------------------------------------------
// the crease measured: the forearm's way, square to the upper arm, with the elbow bent 90 degrees further
const sub = (a, b) => a.map((x, i) => x - b[i]), dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], unit = a => { const l = Math.hypot(...a); return a.map(x => x / l); };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
function crease(S, a) {
  const at = bend => { const B = armBody(rig, S.base0), Q = B.R.slice(); poseArm(Q, rig.lists.L, rig, 'L', armEntries('L', { ...HANGING, ...a, bend }), new Float64Array(9)); const p = n => Array.from(rig.point(Q, n + '____head', new Float64Array(3))); return [p('upperarm01.L'), p('lowerarm01.L'), p('wrist.L')]; };
  const [S0, E0] = at(0), [, E1, W1] = at(90), u = unit(sub(E0, S0)), f = unit(sub(W1, E1));
  return { u, f: unit(sub(f, u.map(x => x * dot(f, u)))) };
}
// the clinical rotation of a measured crease: against the neutral crease swung from hanging straight down
function clinical({ u, f }) {
  const from = [0, -1, 0], ax = cross(from, u), l = Math.hypot(...ax), c = dot(from, u), k = ax.map(x => x / l), z = [0, 0, 1], kz = cross(k, z), n = z.map((x, i) => x * c + kz[i] * l + k[i] * dot(k, z) * (1 - c));
  return -Math.atan2(dot(cross(n, f), u), dot(n, f)) * 180 / Math.PI;
}
const turnIn = {}; let axialWorst = 0, axialAt = '';
for (const [id, S] of Object.entries(styles)) {
  turnIn[id] = r1(-clinical(crease(S, {})));
  assert.equal(r1(hangingTurn(S)),turnIn[id],id+' rotation must use the style’s elbow crease');
  const [lo,hi] = armRange(HANGING, 'roll', S);
  assert.ok(lo-hangingTurn(S)>=-90-1e-6 && hi-hangingTurn(S)<=80+1e-6,
    id+' resting roll exceeds the calibrated limits');
  for (const off of [11, 45, 90, 125, 150]) for (const fwd of [-30, 0, 45, 90, 135]) for (const g of [-60, 0, 60]) {
    const a = turned(off, fwd, g); if (!withinLimits(limitArm(a))) continue;
    let d = clinical(crease(S, a)) - g - (HUNG_IN - turnIn[id]); d -= 360 * Math.round(d / 360);
    if (Math.abs(d) > axialWorst) { axialWorst = Math.abs(d); axialAt = `${id} ${JSON.stringify(a, (k, x) => typeof x === 'number' ? r1(x) : x)}`; }
  }
}
console.log(`the hanging arm turned in ${JSON.stringify(turnIn)}° (src/pose.js: HUNG_IN ${HUNG_IN}); src/pose.js: axial is the rig's crease within ${axialWorst.toFixed(2)}° (each style against its own hanging arm; worst at ${axialAt})`);
assert.ok(Math.abs(turnIn.standard - HUNG_IN) < 1, `the standard body's hanging arm is turned in ${turnIn.standard}°, not HUNG_IN ${HUNG_IN}° (src/pose.js)`);
assert.ok(axialWorst <= AXIAL, `src/pose.js: axial is ${axialWorst.toFixed(1)}° off the crease the rig turns (${axialAt})`);
{ // no jump: the roll's range across the reach, every 2 degrees
  let jump = 0;
  for (let off = 0; off <= 150; off += 2) for (let fwd = -90; fwd <= 135; fwd += 2) {
    const g = axial({ off, fwd, roll: 0 }), n = [axial({ off, fwd: fwd + 2, roll: 0 }), axial({ off: off + 2, fwd, roll: 0 })];
    for (const x of n) jump = Math.max(jump, Math.abs(x - g));
  }
  assert.ok(jump < 6, `the clinical rotation at roll 0 jumps ${jump.toFixed(1)}° between neighbouring arms 2° apart`);
}
console.log('\nthe roll\'s range (and the clinical rotation\'s: turned in < 0 < turned out) at each height and plane');
console.table([0, 30, 60, 90, 120, 150].map(off => Object.fromEntries([['off°', off], ...[-30, 0, 45, 90, 135].map(fwd => {
  const a = limitArm({ ...HANGING, off, fwd }), [lo, hi] = armRange(a, 'roll'), z = axial({ ...a, roll: 0 });
  return [`fwd ${fwd}`, a.fwd !== fwd ? `(fwd ≥ ${r1(a.fwd)})` : `${Math.round(lo)}…${Math.round(hi)} (${Math.round(lo + z)}…${Math.round(hi + z)})`];
})])));

// ---- what a person can and cannot do -------------------------------------------------------------------------------
const NO = {
  'raised overhead to the side, turned out past where the rise takes it: the crease faces back (the reported picture)': turned(150, 20, 135),
  'raised overhead to the side, turned in: the crease faces forward and out': turned(150, 20, -60),
  'raised overhead, turned in a little': turned(140, 30, 0),
  'raised overhead in front, turned out so the crease faces forward': turned(150, 90, 120),
  'raised overhead, leaning back': { off: 150, fwd: -45, roll: 110 },
  'raised level, swung back 60° behind the shoulders': { off: 90, fwd: -60, roll: 0 },
  'swung straight back from hanging 70°': { off: 70, fwd: -90, roll: 0 },
  'raised level to the side, turned in 100°': turned(90, 0, -100),
  'hanging, turned out 110°': turned(11, 0, 110),
  'hanging, turned in 120°': turned(11, 0, -120),
  'raised past 150°': { off: 165, fwd: 20, roll: 110 },
  'elbow bent backward': { bend: -10 },
  'elbow bent past 120°': { bend: 140 },
  'forearm turned past 90° either way': { pronate: 120 },
  'wrist bent and turned to the little finger, both at their ends': { curl: 70, spread: 28 },
  'wrist bent back past 70°': { curl: -85 },
  'wrist turned toward the thumb past 20°': { spread: -35 },
};
const YES = {
  'raised level to the side, turned out 90° (a throw)': turned(90, 0, 90),
  'raised level to the side, turned in 60°': turned(90, 0, -60),
  'hand behind the back (swung back, turned in)': turned(30, -60, -80),
  'reaching straight ahead, crease up': turned(90, 90, 0),
  'across the chest': turned(90, 120, -40),
  'overhead to the side, crease toward the head': turned(150, 10, 85),
  'overhead in front, crease back (a triceps stretch)': turned(145, 70, 10),
  'hanging, turned out 70°': turned(11, 0, 70),
  'hanging, turned in 80°': turned(11, 0, -80),
  'swung back 45° from hanging': { off: 45, fwd: -90, roll: 0 },
  'wrist bent 70°': { curl: 70 }, 'wrist bent back 65°': { curl: -65 }, 'wrist toward the little finger 28°': { spread: 28 }, 'wrist toward the thumb 18°': { spread: -18 },
  'wrist bent 45° and toward the little finger 15°': { curl: 45, spread: 15 },
};
const full = a => ({ ...HANGING, ...a }), shown = a => JSON.stringify(Object.fromEntries(ARM_KEYS.filter(k => a[k] !== HANGING[k]).map(k => [k, r1(a[k])])));
const verdicts = [];
for (const [name, a0] of Object.entries(NO)) {
  const a = full(a0), b = limitArm(a), changed = ARM_KEYS.filter(k => b[k] !== a[k]);
  assert.ok(!withinLimits(a), `a person cannot do this, yet it is let through: ${name} ${shown(a)}`);
  assert.ok(withinLimits(b), `${name}: brought to ${shown(b)}, still outside the limits`);
  verdicts.push({ pose: name, angles: shown(a), 'clinical rotation°': r1(axial(a)), verdict: 'refused', 'brought to': changed.map(k => `${k} ${r1(b[k])}`).join(', ') });
}
for (const [name, a0] of Object.entries(YES)) {
  const a = full(a0);
  assert.ok(withinLimits(a), `a person can do this, yet it is refused: ${name} ${shown(a)} (brought to ${shown(limitArm(a))})`);
  verdicts.push({ pose: name, angles: shown(a), 'clinical rotation°': r1(axial(a)), verdict: 'let through', 'brought to': '' });
}
console.table(verdicts);
// the crease of the reported picture faces back, and so does a triceps stretch's: the plane the arm rose in tells them apart
// the creases: the refused overhead arm's faces back, as does a triceps stretch's (raised in front: the plane the arm rose
// in tells them apart), the one turned in faces forward
{ const z = a => crease(H0, full(a)).f[2];
  assert.ok(z(NO['raised overhead to the side, turned out past where the rise takes it: the crease faces back (the reported picture)']) < -.7, 'the refused picture\'s crease should face back');
  assert.ok(z(NO['raised overhead to the side, turned in: the crease faces forward and out']) > .7, 'the arm turned in should face its crease forward');
  assert.ok(z(YES['overhead in front, crease back (a triceps stretch)']) < -.5, 'a triceps stretch\'s crease should face back'); }
// the table's arm poses and every stance's hanging arms, as they are
let legal = 0;
for (const [id, S] of Object.entries(styles)) {
  for (const [name, def] of Object.entries(S.armPoses)) for (const side of ['L', 'R']) if (def[side]) { assert.ok(withinLimits(def[side]), `${id} ${name} ${side}: the preset is outside the limits ${shown(def[side])}`); assert.deepEqual(limitArm(def[side]), def[side]); legal++; }
  for (const stance of ['natural', ...Object.keys(S.stances)]) for (const legs of [{}, { hips: 1, buttocks: 1, thigh: 1, calf: 1, length: 1 }, { hips: -1, buttocks: -1, thigh: -1, calf: -1, length: -1 }]) {
    const N = withStance(withLegs(withBand(S, 32), legs), stance);
    for (const side of ['L', 'R']) { const a = armAngles0(N, side); assert.ok(withinLimits(a), `${id} ${stance} ${JSON.stringify(legs)}: the hanging ${side} arm is outside the limits ${shown(a)}`); legal++; }
  }
}
console.log(`${Object.keys(NO).length} poses refused and brought inside, ${Object.keys(YES).length} let through; ${legal} preset and hanging arms inside the limits`);

// ---- the tables (standard body) ------------------------------------------------------------------------------
const TABLES = [
  ['off, out to the side', 'off', range(0, 180, 15), {}],
  ['off, straight ahead', 'off', range(0, 180, 15), { fwd: 90 }],
  ['fwd at off 45 (behind <0, across the front >90)', 'fwd', range(-90, 180, 15), { off: 45 }],
  ['fwd at off 90', 'fwd', range(-90, 180, 15), { off: 90 }],
  ['roll, hanging', 'roll', range(-120, 150, 15), {}],
  ['roll, the arm raised out to the side (off 90)', 'roll', range(-120, 150, 15), { off: 90 }],
  ['bend, hanging', 'bend', range(0, 160, 10), {}],
  ['bend, the arm straight ahead (off 90, fwd 90)', 'bend', range(0, 160, 10), { off: 90, fwd: 90 }],
];
for (const [title, key, xs, base] of TABLES) {
  console.log('\n' + title);
  console.table(xs.map(x => { const a = { ...HANGING, ...base, [key]: x }; return { ...row(key, x, measure(H0, a)), limits: withinLimits(a) ? 'inside' : '' }; }));
}

// ---- the limits hold on every style -----------------------------------------------------------------------------
const U = L.upperarm01, E = L.lowerarm01, fails = [], corners = [];
for (const off of [U.off[0], 90, U.off[1]]) for (const fwd of [U.fwd[0], 0, 90, U.fwd[1]]) {
  const a = limitArm({ ...HANGING, off, fwd });
  for (const roll of armRange(a, 'roll')) corners.push({ off: a.off, fwd: a.fwd, roll });
}
for (const bend of E.bend) corners.push({ bend }, { off: 90, fwd: 90, bend });
for (const [id, S] of Object.entries(styles)) for (const c of corners) {
  assert.ok(withinLimits(full(c)), `corner ${shown(full(c))} is not inside the limits`);
  const m = measure(S, c);
  if (!ok(m)) fails.push(`${id} ${shown(full(c))}: skin ×${m.skin.lo.toFixed(2)}–${m.skin.hi.toFixed(2)}, elbow into itself ${mm(m.self)} mm, shoulder ×${m.shoulder.toFixed(2)}`);
}
assert.ok(!fails.length, `Outside the criteria at the limits (narrow the limit in src/pose.js; never widen the criteria):\n  ${fails.join('\n  ')}`);
console.log(`\narm limits ok: ${corners.length} corners × ${Object.keys(styles).length} styles; ${JSON.stringify({ upperarm01: U, lowerarm01: E })}`);
