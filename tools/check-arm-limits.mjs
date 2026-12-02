// How far the shoulder and the elbow may turn (src/pose.js: JOINT_LIMITS), measured and held, without a browser. Each
// angle alone from the hanging arm (the others as hanging, the left arm, the natural stance), on every body style:
//   - the forearm and hand skin stays inside SKIN (tools/pose-metrics.mjs; the edges and measure of tools/check-arms.mjs);
//   - the forearm and hand do not pass into the upper arm (the elbow folding onto itself), by more than SELF.
// It prints, for the standard body, each angle swept wider than its limits: those two, how short the shoulder's skin
// (where the arm's weight blends into the trunk) gets against the hanging arm's, and how deep the upper arm passes into the
// trunk (the drag stops that by contact: src/reach.js; the armpit's own fold reads as some 2.7 cm at rest).
//   node tools/check-arm-limits.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { prepareHuman, applyBodyStyle, withArms } from '../src/human.js';
import { HANGING, JOINT_LIMITS } from '../src/pose.js';
import { intrusion, forearmEdges, stretch, SKIN } from './pose-metrics.mjs';

const read = name => JSON.parse(readFileSync(new URL('../public/' + name, import.meta.url)));
const H0 = prepareHuman(read('body.json'));
const styles = { standard: H0, full: applyBodyStyle(H0, 'full', read('bodies/full.json')), mature: applyBodyStyle(H0, 'mature', read('bodies/mature.json')) };
// lazy: the elbow may fold onto itself by .5 mm (MakeHuman's linear skinning thins the inside of the elbow as it folds)
const SELF = 5e-4;
const { share1 } = H0.reaction.forearm, arm1 = H0.arm1, X1 = H0.base1;
const left = v => X1[3 * v] > 0;
const fore = v => left(v) && share1[v] > .9, upper = v => left(v) && arm1[v] > .95 && share1[v] < .02, trunk = v => arm1[v] < .05;
const edges = forearmEdges(H0.faces1, share1, X1)[1], shoulder = [];
{ const seen = new Set(); for (const f of H0.faces1) for (let k = 0; k < f.length; k++) { const a = f[k], b = f[(k + 1) % f.length], key = a < b ? a + '/' + b : b + '/' + a;
  if (!seen.has(key) && left(a) && left(b) && arm1[a] > .05 && arm1[a] < .95 && arm1[b] > .05 && arm1[b] < .95) { seen.add(key); shoulder.push(a, b); } } }
const measure = (S, angles) => {
  const V = withArms(S, { L: { ...HANGING, ...angles }, R: null }), P = V.base1, R = S.base1, skin = stretch(P, R, edges), sh = stretch(P, R, shoulder);
  return { skin, self: intrusion(P, H0.faces1, fore, upper, .03).depth, trunk: intrusion(P, H0.faces1, upper, trunk, .03).depth, shoulder: sh.lo };
};
const ok = m => m.skin.lo >= SKIN[0] && m.skin.hi <= SKIN[1] && m.self <= SELF;
const mm = v => +(1000 * v).toFixed(1);
const row = (key, x, m) => ({ [key + '°']: x, 'skin ×': `${m.skin.lo.toFixed(2)}–${m.skin.hi.toFixed(2)}`, 'elbow into itself mm': mm(m.self), 'shoulder ×': +m.shoulder.toFixed(2), 'upper arm into trunk mm': mm(m.trunk), ok: ok(m) ? 'ok' : 'OUT' });
const L = JOINT_LIMITS, range = (a, b, d) => { const o = []; for (let x = a; x <= b + 1e-9; x += d) o.push(x); return o; };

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
  console.table(xs.map(x => row(key, x, measure(H0, { ...base, [key]: x }))));
}

// ---- the limits hold on every style -----------------------------------------------------------------------------
const U = L.upperarm01, E = L.lowerarm01, fails = [], corners = [];
for (const off of [U.off[0], U.off[1]]) for (const fwd of [U.fwd[0], 0, 90, U.fwd[1]]) corners.push({ off, fwd });
for (const roll of U.roll) corners.push({ roll }, { off: 90, roll });
for (const bend of E.bend) corners.push({ bend }, { off: 90, fwd: 90, bend });
for (const [id, S] of Object.entries(styles)) for (const c of corners) {
  const m = measure(S, c);
  if (!ok(m)) fails.push(`${id} ${JSON.stringify(c)}: skin ×${m.skin.lo.toFixed(2)}–${m.skin.hi.toFixed(2)}, elbow into itself ${mm(m.self)} mm, shoulder ×${m.shoulder.toFixed(2)}`);
}
assert.ok(!fails.length, `Outside the criteria at JOINT_LIMITS (narrow the limit in src/pose.js; never widen the criteria):\n  ${fails.join('\n  ')}`);
console.log(`\narm limits ok: ${corners.length} corners × ${Object.keys(styles).length} styles; ${JSON.stringify({ upperarm01: U, lowerarm01: E })}`);
