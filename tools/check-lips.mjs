// The labia majora (src/lips.js): closed as the body stands, in every body style and stance; opened by a spread
// thigh (closed up to 10 degrees of abduction, as modelled from 40), each side by its own thigh.
//   node tools/check-lips.mjs
// What is measured is the drawn surface (level 3) in the frame of the pelvic detail: where each side's skin lies
// against the mid plane along the cleft, and how far out the outer lips hang past the inner ones. A change that
// only recolours the skin, or moves the whole detail, leaves these numbers where they were: the same measure on the
// surface as modelled (not closed) must fail, and does (the negative control below).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { prepareHuman, applyBodyStyle, withBand, withStance, withLegPose } from '../src/human.js';
import { lipFrame, closeLips, LIP_ANGLES } from '../src/lips.js';

const read = name => JSON.parse(readFileSync(new URL('../public/' + name, import.meta.url)));
const mm = x => (1000 * x).toFixed(2), standard = prepareHuman(read('body.json'));
const TOUCH = .0002;          // a vertex this near the mid plane lies against the other side (the lips leave .3 mm)
const FROM = .020, TO = .070, STEP = .005; // the stretch of the cleft that must be shut, from its aft end; per step
const COVER = .001;           // the outer lips hang at least this far past the inner ones
const zero = { flex: 0, abduct: 0, turn: 0, knee: 0, pitch: 0, out: 0, tilt: 0, toes: 0 };

// Per step along the cleft: the nearest each side's outer lip comes to the mid plane, and how far out the inner and the
// outer lips reach. P: positions (level 3) of the body H.
function measure(H, P = H.base3) {
  const rest = H.lipRest, { o, x, n } = lipFrame(P, rest.A), steps = Math.round((TO - FROM) / STEP);
  const near = [new Float64Array(steps).fill(Infinity), new Float64Array(steps).fill(Infinity)], inner = new Float64Array(steps).fill(-Infinity), outer = new Float64Array(steps).fill(-Infinity);
  let crossed = 0;
  for (let i = 0; i < rest.list.length; i++) {
    const p = 3 * rest.list[i], q = [P[p] - o[0], P[p + 1] - o[1], P[p + 2] - o[2]], side = rest.side[i]; if (!side) continue;
    const u = side * (q[0] * x[0] + q[1] * x[1] + q[2] * x[2]), h = q[0] * n[0] + q[1] * n[1] + q[2] * n[2], b = Math.floor((rest.open[3 * i + 2] - FROM) / STEP);
    crossed = Math.max(crossed, -u);
    if (b < 0 || b >= steps) continue;
    // (the outer lips are the skin modelled further than 3.6 mm from the mid plane: the slot and the inner lips lie
    // near it in any case)
    if (Math.abs(rest.open[3 * i]) < .0036) inner[b] = Math.max(inner[b], h); else { const k = side > 0 ? 0 : 1; near[k][b] = Math.min(near[k][b], u); outer[b] = Math.max(outer[b], h); }
  }
  const gap = k => Math.max(...near[k]);
  return { gap: [gap(0), gap(1)], cover: Math.min(...outer.map((h, b) => h - inner[b])), crossed };
}
const shut = (m, k) => m.gap[k] <= TOUCH;
// the lips as modelled, posed as H is: what the body would draw without src/lips.js
const modelled = H => { const P = H.base3.slice(); H.lipRest.list.forEach((v, i) => { P[3 * v] = H.lipOpen3[3 * i]; P[3 * v + 1] = H.lipOpen3[3 * i + 1]; P[3 * v + 2] = H.lipOpen3[3 * i + 2]; }); return P; };

const rows = [];
for (const style of ['standard', 'full', 'mature']) {
  const S = style === 'standard' ? standard : applyBodyStyle(standard, style, read('bodies/' + style + '.json')), N = withBand(S, 32), rest = N.lipRest;
  assert.ok(rest?.list.length > 1000, `${style}: no labia to close (src/lips.js: lipRest)`);
  // every vertex of them is drawn by the pull reaction's writer (src/app/figure.js: drawLips)
  for (const v of [...rest.list, rest.A.fore, rest.A.aft, rest.A.left, rest.A.right]) assert.ok(N.reaction.mask3[v], `${style}: vertex ${v} of the labia lies outside the skin a leg pose redraws`);
  let widest = 0, least = Infinity;
  for (const stance of ['natural', ...Object.keys(N.stances)]) {
    const H = stance === 'natural' ? N : withStance(N, stance), m = measure(H);
    assert.ok(shut(m, 0) && shut(m, 1), `${style}, ${stance}: standing, the labia are ${mm(Math.max(...m.gap))} mm off the mid plane somewhere along the cleft: they do not lie closed (src/lips.js: closeLips; src/human.js: refineBase)`);
    assert.ok(m.cover >= COVER, `${style}, ${stance}: standing, the outer lips hang ${mm(m.cover)} mm past the inner ones: the inner lips show between them (src/lips.js: DROP, TUCK)`);
    assert.ok(m.crossed <= 1e-7, `${style}, ${stance}: a lip lies ${mm(m.crossed)} mm across the mid plane, inside the other`);
    widest = Math.max(widest, ...m.gap); least = Math.min(least, m.cover);
    // negative control: the same measure on the surface as modelled must say open
    const open = measure(H, modelled(H));
    assert.ok(!shut(open, 0) && !shut(open, 1), `${style}, ${stance}: the measure calls the vulva as modelled closed: it cannot tell the closed lips from the open ones`);
  }
  // spread thighs: closed up to the first angle, opening between, as modelled from the second
  const pose = (l, r) => withLegPose(N, { L: { ...zero, abduct: l }, R: { ...zero, abduct: r }, shift: [0, 0] });
  const [A, B] = LIP_ANGLES, at = a => measure(pose(a, a));
  const still = at(A); assert.ok(shut(still, 0) && shut(still, 1), `${style}: with both thighs ${A} degrees out the labia are ${mm(Math.max(...still.gap))} mm apart: they part before the thighs do (src/lips.js: hold)`);
  let last = 0; for (const a of [A + 5, A + 15, A + 25]) { const m = at(a), g = Math.min(...m.gap); assert.ok(g > last + 1e-5, `${style}: at ${a} degrees the labia stand ${mm(g)} mm off the mid plane, no further than at the angle before (${mm(last)})`); last = g; assert.ok(m.crossed <= 1e-7); }
  const wide = pose(B, B); let off = 0; wide.lipRest.list.forEach((v, i) => { for (let c = 0; c < 3; c++) off = Math.max(off, Math.abs(wide.base3[3 * v + c] - wide.lipOpen3[3 * i + c])); });
  assert.equal(off, 0, `${style}: with both thighs ${B} degrees out the labia lie ${mm(off)} mm from where they are modelled`);
  // one thigh: its side opens, the other stays shut
  const one = measure(pose(B, 0)), other = measure(pose(0, B));
  assert.ok(!shut(one, 0) && shut(one, 1) && shut(other, 0) && !shut(other, 1), `${style}: one thigh ${B} degrees out: left ${mm(one.gap[0])} / right ${mm(one.gap[1])} mm, mirrored ${mm(other.gap[0])} / ${mm(other.gap[1])}: each side goes with its own thigh`);
  // a thigh raised without spreading leaves them shut
  const raised = measure(withLegPose(N, { L: { ...zero, flex: 85, knee: 90 }, R: { ...zero }, shift: [0, 0] }));
  assert.ok(shut(raised, 0) && shut(raised, 1) && raised.crossed <= 1e-7, `${style}: with a knee raised the labia are ${mm(Math.max(...raised.gap))} mm apart`);
  // closing twice is closing once (the frame is read from vertices the closing moves)
  const P = modelled(N); closeLips(rest, P, [0, 0]); let twice = 0; for (const v of rest.list) for (let c = 0; c < 3; c++) twice = Math.max(twice, Math.abs(P[3 * v + c] - N.base3[3 * v + c]));
  assert.ok(twice < 1e-9, `${style}: closing the modelled lips again gives another shape (${mm(twice)} mm off)`);
  rows.push(`${style}: ${rest.list.length} vertices; standing in ${1 + Object.keys(N.stances).length} stances the sides lie within ${mm(widest)} mm of the mid plane (${mm(TOUCH)}) and the outer lips hang ${mm(least)} mm past the inner (${mm(COVER)}); at ${A + 5} / ${A + 15} / ${A + 25} degrees they open in turn (to ${mm(last)} mm); as modelled at ${B}`);
}
console.log(rows.join('\n'));
