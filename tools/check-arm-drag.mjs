// Dragging an arm (src/reach.js, as the page drags it: src/app/figure.js), without a browser. Scripted drags of the wrist
// (and the elbow) from the hanging arm: raised out to the side and overhead, straight ahead, across the body, behind the
// back, into the trunk, out of reach, along the hip and thigh, and seeded random ones; on every body style, in the natural
// and the S-shaped stances, the left arm (and the right one mirrored on the standard body). At every step:
//   - the angles are inside the limits (src/pose.js: limitArm; the elbow's bend never negative);
//   - the pose follows on from the last one: no joint jumps further than JUMP in one step;
//   - every other step, on the posed body (level 1): the forearm and hand skin inside SKIN, the arm (forearm, hand, elbow,
//     the lower two thirds of the upper arm) no deeper than INTO in the trunk, the legs or the other arm, and the breasts'
//     skin as the hanging arms leave it, bit for bit;
//   - the right arm's drag is the left one's mirror image (its joints within MIRROR) until either arm is first held back
//     by the body.
// Then: a drag starts where the arm is drawn (from the hanging arm in every stance, with and without the lower-body
// sliders, within START; from a preset, exactly), and the arm let go is withArms' own body, bit for bit (level 0; the
// drawn skin refined from the drag's offsets within DRAWN); a wrist set by hand is kept under the drag's relaxing.
//   node tools/check-arm-drag.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { prepareHuman, applyBodyStyle, withBand, withLegs, withStance, withArms, layArms, armAngles0, restOf, styleOf, reach as reachOf } from '../src/human.js';
import { applyRows } from '../src/subdiv.js';
import { Reach, withinLimits, inside, relaxed } from '../src/reach.js';
import { surfaceGrid, nearestOn } from '../src/surface.js';
import { forearmEdges, stretch, SKIN } from './pose-metrics.mjs';

// lazy: INTO from the level-0 contact the drag stops at (src/reach.js: GAP) to the refined skin; JUMP: a joint's move in one
// step of at most 1.5 cm of the pointer (the swivel may swing faster where the wrist passes near the shoulder)
const INTO = .001, JUMP = .03, START = .0005, DRAWN = 1e-5, MIRROR = .005;
const read = name => JSON.parse(readFileSync(new URL('../public/' + name, import.meta.url)));
const H0 = prepareHuman(read('body.json')), rig = H0.armRig();
const styles = { standard: H0, full: applyBodyStyle(H0, 'full', read('bodies/full.json')), mature: applyBodyStyle(H0, 'mature', read('bodies/mature.json')) };
const { share1 } = H0.reaction.forearm, edges = forearmEdges(H0.faces1, share1, H0.base1), mob = [...H0.mob1.keys()].filter(v => H0.mob1[v] > 0);
const mm = v => (1000 * v).toFixed(2);
// seeded random (mulberry32)
const random = seed => () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
const lerp = (a, b, f) => a.map((x, c) => x + f * (b[c] - x)), add = (a, b) => a.map((x, c) => x + b[c]);
// the drags: waypoints (body frame, left arm) from where the wrist hangs, walked in steps of at most 1.5 cm
function drags(N) {
  const L = N.landmarks, S = L.leftShoulder.position, W = L.leftWrist.position, hip = L.leftHip.position, arm = Math.hypot(...W.map((x, c) => x - S[c]));
  const out = {
    'raised out, then overhead': [W, add(S, [.95 * arm, -.05, .05]), add(S, [.25, .9 * arm, .05])],
    'straight ahead, then up': [W, add(S, [.05, -.05, .95 * arm]), add(S, [.05, .6 * arm, .7 * arm])],
    'across the body': [W, add(W, [.03, .02, .16]), [.05, hip[1] + .14, .22], [-S[0], S[1] - .06, .22]],
    'behind the back': [W, add(S, [.02, -.3, -.3]), [.0, hip[1] + .12, -.15]],
    'into the trunk': [W, [.03, (S[1] + hip[1]) / 2, .02]],
    'out of reach': [W, add(S, [1.2, .4, .6])],
    'along the hip and thigh': [W, add(W, [-.01, .12, 0]), add(W, [-.03, .16, .04]), add(W, [-.02, -.12, .06]), add(W, [-.02, -.1, -.04])],
    'the elbow, out and back': ['elbow', add(L.leftElbow.position, [.15, .1, .05]), add(L.leftElbow.position, [.05, .1, -.2])],
  };
  for (let k = 0; k < 4; k++) { const r = random(7 + k), pts = [W]; for (let j = 0; j < 4; j++) pts.push([S[0] + (r() - .3) * .9, S[1] + (r() - .7) * .9, (r() - .4) * .7]); out['random ' + (k + 1)] = pts; }
  return out;
}
const steps = pts => { const out = []; for (let k = 1; k < pts.length; k++) { const n = Math.max(1, Math.ceil(Math.hypot(...pts[k].map((x, c) => x - pts[k - 1][c])) / .015)); for (let j = 1; j <= n; j++) out.push(lerp(pts[k - 1], pts[k], j / n)); } return out; };

// the body a pose draws, level 0 and 1 (no deeper: the checks need no more)
function posed(N, arms, base0) { layArms(N, arms, base0); return applyRows(N.S1, base0, new Float32Array(3 * N.n1)); }
const rows = [];
let deepest = 0, jumpest = 0, skinLo = 1, skinHi = 1, count = 0, mirrorWorst = 0, closest = Infinity;
function run(N, id, stance, side, mirrorOf = null) {
  const s = side === 'L' ? 1 : -1, X = restOf(N), down = N, base0 = N.base0.slice(), states = {};
  // the body round the arm, level 1, as drawn: trunk, legs, the other arm
  // (the shoulders' smoothed skin is the arm's own: src/reach.js)
  const own = new Uint8Array(N.n0); for (const v of rig.shoulders.region) own[v] = 1;
  const own1 = reachOf(N.S1, own).mask;
  const P1 = N.base1, obstacle = surfaceGrid(P1, N.faces1, v => !own1[v] && (N.arm1[v] < .05 || s * P1[3 * v] < 0), .03), hit = new Float64Array(5);
  const S = N.landmarks.leftShoulder.position, E = N.landmarks.leftElbow.position, axis = E.map((x, c) => x - S[c]), la2 = axis.reduce((t, x) => t + x * x, 0);
  const probe = [];
  for (let v = 0; v < N.n1; v++) if (N.arm1[v] > .95 && s * P1[3 * v] > 0) {
    const along = ((s * P1[3 * v] - S[0]) * axis[0] + (P1[3 * v + 1] - S[1]) * axis[1] + (P1[3 * v + 2] - S[2]) * axis[2]) / la2;
    if (share1[v] > .5 || along >= 1 / 3) probe.push(v);
  }
  const far = probe.map(v => !(nearestOn(obstacle, P1[3 * v], P1[3 * v + 1], P1[3 * v + 2], .006, hit, true)));
  for (const [name, path] of Object.entries(drags(N))) {
    const elbow = path[0] === 'elbow', pts = elbow ? path.slice(1) : path, start = armAngles0(N, side);
    const r = new Reach(rig, styleOf(X), N, X.legDrop ?? 0, side, start, N.armPoses.vee.L), arms = { L: null, R: null };
    let last = r.joints(), worst = { into: 0, jump: 0 }, k = 0;
    const list = steps(elbow ? [last.elbow, ...pts] : pts), seq = [];
    for (const p0 of list) {
      const p = [s * p0[0], p0[1], p0[2]], a = elbow ? r.toElbow(p) : r.toWrist(p);
      assert.ok(withinLimits(a) && a.bend >= 0, `${id} ${stance} ${side} ${name}, step ${k}: angles outside JOINT_LIMITS ${JSON.stringify(a)}`);
      const j = r.joints(), jump = Math.max(...['elbow', 'wrist'].map(n => Math.hypot(...j[n].map((x, c) => x - last[n][c]))));
      seq.push({ ...a, joints: j, free: Math.hypot(...(elbow ? j.elbow : j.wrist).map((x, c) => x - p[c])) < 1e-4 });
      worst.jump = Math.max(worst.jump, jump); last = j;
      assert.ok(jump <= JUMP, `${id} ${stance} ${side} ${name}, step ${k}: a joint jumps ${mm(jump)} mm in one step`);
      if (k++ % 2 === 0 || k === list.length) {
        arms[side] = a; const Q1 = posed(N, arms, base0); count++;
        const sk = stretch(Q1, restOf(N).base1, edges[s]); skinLo = Math.min(skinLo, sk.lo); skinHi = Math.max(skinHi, sk.hi);
        assert.ok(sk.lo >= SKIN[0] && sk.hi <= SKIN[1], `${id} ${stance} ${side} ${name}, step ${k}: forearm and hand skin ×${sk.lo.toFixed(2)}–${sk.hi.toFixed(2)}`);
        for (const v of probe) if (nearestOn(obstacle, Q1[3 * v], Q1[3 * v + 1], Q1[3 * v + 2], .03, hit, true) && inside(hit) && hit[0] > worst.into) {
          // a probe inside at the start is the armpit's own fold (src/reach.js keeps it from getting worse)
          if (!(nearestOn(obstacle, P1[3 * v], P1[3 * v + 1], P1[3 * v + 2], .03, hit, true) && inside(hit))) { nearestOn(obstacle, Q1[3 * v], Q1[3 * v + 1], Q1[3 * v + 2], .03, hit, true); worst.into = hit[0]; worst.at = `vertex ${v} (forearm share ${share1[v].toFixed(2)}) at step ${k}, ${JSON.stringify(a, (key, x) => typeof x === 'number' ? +x.toFixed(1) : x)}`; }
        }
        for (const v of mob) for (let c = 0; c < 3; c++) if (Q1[3 * v + c] !== P1[3 * v + c]) assert.fail(`${id} ${stance} ${side} ${name}: the breasts' skin moved`);
        // the room the hand and forearm keep off the body (every 4th probe that hangs 6 mm or more off it)
        for (let q = 0; q < probe.length; q += 4) { const v = probe[q]; if (share1[v] > .5 && far[q] && nearestOn(obstacle, Q1[3 * v], Q1[3 * v + 1], Q1[3 * v + 2], .03, hit, true) && !inside(hit)) closest = Math.min(closest, hit[0]); }
      }
    }
    assert.ok(worst.into <= INTO, `${id} ${stance} ${side} ${name}: the arm passes ${mm(worst.into)} mm into the body, ${worst.at}`);
    deepest = Math.max(deepest, worst.into); jumpest = Math.max(jumpest, worst.jump);
    const end = r.joints(), aim = elbow ? end.elbow : end.wrist, goal = list[list.length - 1].map((x, c) => c ? x : s * x);
    rows.push({ style: id, stance, side, drag: name, steps: list.length, 'into mm': +mm(worst.into), 'jump mm': +mm(worst.jump), 'end off target mm': +mm(Math.hypot(...aim.map((x, c) => x - goal[c]))), end: `off ${r.state.off.toFixed(0)} fwd ${r.state.fwd.toFixed(0)} roll ${r.state.roll.toFixed(0)} bend ${r.state.bend.toFixed(0)}` });
    states[name] = seq;
    // the mirror image, to within MIRROR at the joints, while neither arm is held back (the body is not quite symmetric:
    // where an arm stops against it, the two stop a few millimetres apart, and go on from there)
    let apart = false;
    if (mirrorOf) mirrorOf[name].forEach((j, k) => { apart ||= !j.free || !seq[k].free; if (apart) return; for (const n of ['elbow', 'wrist']) { const a = j.joints[n], b = seq[k].joints[n], d = Math.hypot(a[0] + b[0], a[1] - b[1], a[2] - b[2]);
      mirrorWorst = Math.max(mirrorWorst, d); assert.ok(d <= MIRROR, `${name}, step ${k}: the right ${n} is ${mm(d)} mm off the left one's mirror image`); } });
  }
  return states;
}
const t0 = performance.now();
for (const [id, S] of Object.entries(styles)) for (const stance of ['natural', 'sway']) {
  const N = withStance(withBand(S, 32), stance), left = run(N, id, stance, 'L');
  if (id === 'standard') run(N, id, stance, 'R', left);
}
console.table(rows);

// ---- a drag starts where the arm is drawn, and ends as withArms' own body ------------------------------------------------
const starts = [];
// the lower-body sliders: none, all up, all down, and mixed
const LEGS = [{}, { hips: 1, buttocks: 1, thigh: 1, calf: 1, length: 1 }, { hips: -1, buttocks: -1, thigh: -1, calf: -1, length: -1 }, { hips: 1, buttocks: -1, thigh: 1, calf: -1, length: -1 }];
for (const [id, S] of Object.entries(styles)) for (const legs of LEGS) for (const stance of ['natural', ...Object.keys(S.stances)]) {
  const N = withStance(withLegs(withBand(S, 32), legs), stance), tag = `${id} ${stance} ${JSON.stringify(legs)}`;
  // both arms as they hang, and one (the other left to hang: null), as figure.js starts a drag
  let w = 0;
  for (const arms of [{ L: armAngles0(N, 'L'), R: armAngles0(N, 'R') }, { L: armAngles0(N, 'L'), R: null }, { L: null, R: armAngles0(N, 'R') }]) {
    const V = withArms(N, arms); for (let o = 0; o < V.base0.length; o++) w = Math.max(w, Math.abs(V.base0[o] - N.base0[o]));
  }
  starts.push(w); assert.ok(w <= START, `${tag}: a drag from the hanging arms starts ${mm(w)} mm off the drawn body`);
  for (const preset of Object.keys(S.armPoses)) {
    const P = withArms(N, preset), angles = { L: armAngles0(P, 'L'), R: armAngles0(P, 'R') }, Q = withArms(N, { L: S.armPoses[preset].L && angles.L, R: S.armPoses[preset].R && angles.R });
    assert.deepEqual(Q.base0, P.base0, `${id} ${stance} ${preset}: a drag from the preset does not start where it is drawn`);
  }
}
for (const legs of [{}, LEGS[1]]) { // let go: the drag's own offsets (as figure.js draws them) against withArms
  const N = withStance(withLegs(withBand(H0, 32), legs), 'sway'), X = restOf(N), r = new Reach(rig, styleOf(X), N, X.legDrop ?? 0, 'L', armAngles0(N, 'L'), N.armPoses.vee.L);
  for (const p of steps([N.landmarks.leftWrist.position, [.35, .25, .2]])) r.toWrist(p);
  const arms = { L: r.state, R: null }, V = withArms(N, arms), lay = N.base0.slice(); layArms(N, arms, lay);
  assert.deepEqual(lay, V.base0, 'the arm let go is not the arm dragged (level 0)');
  const D0 = new Float32Array(lay.length); for (let o = 0; o < lay.length; o++) D0[o] = lay[o] - N.base0[o];
  const D1 = applyRows(N.S1, D0, new Float32Array(3 * N.n1)), D2 = applyRows(N.S2, D1, new Float32Array(3 * N.n2)), D3 = applyRows(N.S3, D2, new Float32Array(3 * N.n3));
  let w = 0; for (let o = 0; o < D3.length; o++) w = Math.max(w, Math.abs(N.base3[o] + D3[o] - V.base3[o]));
  console.log(`let go: level 0 bit for bit; the drawn skin, refined from the drag's offsets, within ${mm(w)} mm of withArms' own`);
  assert.ok(w <= DRAWN, `the drawn skin moves ${mm(w)} mm when the arm is let go`);
}
// ---- a wrist set by hand (the panel's sliders) is kept: the drag's relaxing adds to it as the arm rises, and gives it back
// as the arm comes down; the spread is never touched
{
  const N = withStance(withBand(H0, 32), 'natural'), X = restOf(N), hand = { ...armAngles0(N, 'L'), pronate: -40, curl: -30, spread: 15 }; // (the hand clear of the thigh)
  const r = new Reach(rig, styleOf(X), N, X.legDrop ?? 0, 'L', hand, N.armPoses.vee.L), W = N.landmarks.leftWrist.position, S = N.landmarks.leftShoulder.position;
  const out = steps([W, [S[0] + .35, S[1] + .25, .15]]), top = [];
  for (const p of out) { const a = r.toWrist(p); assert.equal(a.spread, 15, 'a drag must not touch the wrist\'s spread'); }
  for (let k = 0; k < 40; k++) r.toWrist(out[out.length - 1]); // caught up with the pointer
  top.push({ ...r.state });
  for (const p of steps([out[out.length - 1], W])) r.toWrist(p);
  for (let k = 0; k < 40; k++) r.toWrist(W);
  const back = r.state, k = relaxed(top[0], N.armPoses.vee.L) - relaxed(hand, N.armPoses.vee.L);
  assert.ok(top[0].curl > hand.curl + 10 && top[0].pronate > hand.pronate + 40, `raised, the wrist relaxes from the one set by hand: ${JSON.stringify(top[0])}`);
  assert.ok(Math.abs(top[0].pronate - (hand.pronate + N.armPoses.vee.L.pronate * k)) < 1e-6, `relaxing adds to the wrist set by hand: pronate ${top[0].pronate.toFixed(2)} for ${(hand.pronate + N.armPoses.vee.L.pronate * k).toFixed(2)}`);
  for (const key of ['pronate', 'curl']) assert.ok(Math.abs(back[key] - hand[key]) < 1, `back down, the wrist set by hand comes back: ${key} ${back[key].toFixed(2)} for ${hand[key]}`);
  console.log(`a wrist set by hand (pronate ${hand.pronate}, curl ${hand.curl}, spread ${hand.spread}): raised to off ${top[0].off.toFixed(0)} it relaxes to pronate ${top[0].pronate.toFixed(1)}, curl ${top[0].curl.toFixed(1)}; back down, pronate ${back.pronate.toFixed(2)}, curl ${back.curl.toFixed(2)}`);
}
console.log(`arm drag ok: ${rows.length} drags, ${count} posed bodies checked in ${((performance.now() - t0) / 1000).toFixed(0)} s; deepest into the body ${mm(deepest)} mm (allowed ${mm(INTO)}), ` +
  `the hand and forearm (where they hang 6 mm or more off it) come within ${mm(closest)} mm of the body, ` +
  `largest joint step ${mm(jumpest)} mm, the right arm's joints ${mm(mirrorWorst)} mm off the left's mirror image, forearm and hand skin ×${skinLo.toFixed(2)}–${skinHi.toFixed(2)}; starts from the hanging arms within ${mm(Math.max(...starts))} mm (${starts.length} bodies: every stance, with and without the lower-body sliders)`);
