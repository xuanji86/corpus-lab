// The forearm's rotation and the wrist's bend within JOINT_LIMITS (tools/body-pose.mjs), without a browser:
//   - pronate on the forearm, curl and spread on the wrist, each alone from the hanging arm, every 5 degrees across
//     its limits and at both ends, on every body style: the skin of the forearm and hand stays inside SKIN
//     (tools/pose-metrics.mjs; the same edges and measure as tools/check-arms.mjs);
//   - both arms posed alike are mirror images (the right forearm pronates the mirrored way);
//   - a twist written on the forearm or the wrist is refused.
// For the standard body it prints each one over a wider span, with where the worst edge lies along the forearm
// (0 the elbow, 1 the wrist: elbow under .3, middle under .7, wrist under 1.15, then the hand), and where the
// skin first leaves SKIN either way.
//   node tools/check-wrist.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { prepareHuman } from '../src/human.js';
import { applyRows } from '../src/subdiv.js';
import { JOINT_LIMITS, symmetric } from './body-pose.mjs';
import { forearmEdges, stretch, SKIN } from './pose-metrics.mjs';
import { bodyPositions, bodyStyleIds, bodyAsset } from './build-body.mjs';

const H0 = prepareHuman(JSON.parse(readFileSync(new URL('../public/body.json', import.meta.url))));
const level1 = P0 => applyRows(H0.S1, Float32Array.from(P0), new Float32Array(3 * H0.n1));
const rest = Object.fromEntries(bodyStyleIds.map(id => [id, level1(bodyPositions(id))]));
const edges = forearmEdges(H0.faces1, H0.reaction.forearm.share1, rest.standard);
// the three movements, as the entries a pose writes
const MOVES = {
  pronate: x => [{ bone: 'lowerarm01.L', pronate: x }],
  curl: x => [{ bone: 'wrist.L', curl: x }],
  spread: x => [{ bone: 'wrist.L', spread: x }],
};
const limit = { pronate: JOINT_LIMITS.lowerarm01.pronate, curl: JOINT_LIMITS.wrist.curl, spread: JOINT_LIMITS.wrist.spread };
const skin = (id, entries, side = 1) => stretch(level1(bodyPositions(id, entries)), rest[id], edges[side]);
const inside = r => r.lo >= SKIN[0] && r.hi <= SKIN[1];
const steps = ([lo, hi], d) => { const out = [lo]; for (let x = Math.ceil(lo / d + 1e-9) * d; x < hi; x += d) out.push(x); out.push(hi); return [...new Set(out)]; };

// ---- refused ----------------------------------------------------------------------------------------
for (const e of [{ bone: 'wrist.L', twist: 10 }, { bone: 'wrist.R', twist: -10 }, { bone: 'lowerarm01.L', twist: 10 }, { bone: 'lowerarm02.R', twist: 10 }])
  assert.throws(() => bodyPositions('standard', [e]), /forearm's rotation is written on the forearm/, `${e.bone} twist must be refused`);
assert.throws(() => bodyPositions('standard', [{ bone: 'wrist.L', pronate: 10 }]), /write it on lowerarm01\.L/);

// ---- every style inside SKIN across the limits ------------------------------------------------------
const fails = [], worst = {};
for (const [key, move] of Object.entries(MOVES)) for (const id of bodyStyleIds) for (const x of steps(limit[key], 5)) {
  const r = skin(id, move(x)); worst[key] = [Math.min(worst[key]?.[0] ?? 1, r.lo), Math.max(worst[key]?.[1] ?? 1, r.hi)];
  if (!inside(r)) fails.push(`${key} ${x}° on ${id}: the skin of the forearm and hand ×${r.lo.toFixed(3)}–${r.hi.toFixed(3)} of the hanging arm's, not inside ×${SKIN[0]}–${SKIN[1]}`);
}
assert.ok(!fails.length, `Outside SKIN within JOINT_LIMITS (narrow the limit in tools/body-pose.mjs, or deform the wrist better; never widen SKIN):\n  ${fails.join('\n  ')}`);

// ---- mirror images ----------------------------------------------------------------------------------
{
  const R = bodyPositions('standard'), n = R.length / 3, moved = new Set();
  for (const move of Object.values(MOVES)) { const P = bodyPositions('standard', move(30)); for (let i = 0; i < n; i++) if (Math.abs(P[3 * i] - R[3 * i]) + Math.abs(P[3 * i + 1] - R[3 * i + 1]) + Math.abs(P[3 * i + 2] - R[3 * i + 2]) > 1e-6) moved.add(i); }
  const right = []; for (let i = 0; i < n; i++) if (R[3 * i] < 0) right.push(i);
  const partner = [...moved].map(i => { let b = -1, d = Infinity; for (const j of right) { const e = (R[3 * j] + R[3 * i]) ** 2 + (R[3 * j + 1] - R[3 * i + 1]) ** 2 + (R[3 * j + 2] - R[3 * i + 2]) ** 2; if (e < d) { d = e; b = j; } } return [i, b]; });
  for (const [key, move] of Object.entries(MOVES)) for (const x of limit[key]) {
    const P = bodyPositions('standard', symmetric(move(x)));
    let off = 0; for (const [i, j] of partner) off = Math.max(off, Math.abs((P[3 * i] - R[3 * i]) + (P[3 * j] - R[3 * j])), Math.abs((P[3 * i + 1] - R[3 * i + 1]) - (P[3 * j + 1] - R[3 * j + 1])), Math.abs((P[3 * i + 2] - R[3 * i + 2]) - (P[3 * j + 2] - R[3 * j + 2])));
    assert.ok(off < 1e-4, `${key} ${x}° on both arms: the right arm is not the left one's mirror image (${(1000 * off).toFixed(2)} mm apart)`);
    const l = skin('standard', symmetric(move(x)), 1), r = skin('standard', symmetric(move(x)), -1);
    assert.ok(Math.abs(l.lo - r.lo) < .01 && Math.abs(l.hi - r.hi) < .01, `${key} ${x}°: the right arm's skin ×${r.lo.toFixed(3)}–${r.hi.toFixed(3)} differs from the left one's ×${l.lo.toFixed(3)}–${l.hi.toFixed(3)}`);
  }
}

// ---- the standard body over wider spans ---------------------------------------------------------------
const L = bodyAsset.landmarks, el = L.leftElbow.position, axis = L.leftWrist.position.map((v, k) => v - el[k]), len2 = axis.reduce((s, v) => s + v * v, 0);
const along = i => [0, 1, 2].reduce((s, k) => s + (rest.standard[3 * i + k] - el[k]) * axis[k], 0) / len2;
const E = edges[1], where = k => { if (k < 0) return '—'; const s = (along(E[k]) + along(E[k + 1])) / 2; return `${s < .3 ? 'elbow' : s < .7 ? 'middle' : s < 1.15 ? 'wrist' : 'hand'} ${s.toFixed(2)}`; };
const SPANS = { pronate: [-90, 90, 15], curl: [-70, 80, 10], spread: [-30, 30, 10] };
for (const [key, [a, b, d]] of Object.entries(SPANS)) {
  console.table(steps([a, b], d).map(x => { const r = skin('standard', MOVES[key](x)); return { [key + '°']: x, 'shortest ×': +r.lo.toFixed(3), at: where(r.loAt), 'longest ×': +r.hi.toFixed(3), 'at ': where(r.hiAt), skin: inside(r) ? 'ok' : 'OUT', limits: x >= limit[key][0] && x <= limit[key][1] ? 'inside' : '' }; }));
  // where the skin first leaves SKIN either way (pronation: every 5 degrees up to 200)
  const [d1, far] = key === 'pronate' ? [5, 200] : [1, 90], edge = [];
  for (const s of [-1, 1]) { let x = s * d1; while (Math.abs(x) <= far && inside(skin('standard', MOVES[key](x)))) x += s * d1; edge.push(Math.abs(x) > far ? `none within ${s * far}°` : `${x}°`); }
  console.log(`${key}: the skin first leaves SKIN at ${edge.join(' and ')}; JOINT_LIMITS ${limit[key].join(' to ')}°`);
}
for (const [key, [lo, hi]] of Object.entries(worst)) console.log(`${key} ok within ${limit[key].join(' to ')}° on ${bodyStyleIds.join(', ')}: forearm and hand skin ×${lo.toFixed(3)}–${hi.toFixed(3)} of the hanging arm's (SKIN ×${SKIN.join('–')})`);
