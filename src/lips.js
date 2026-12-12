// The labia majora, closed as the body stands and parted by a spread thigh or a pulling hand.
// The asset models the vulva open: a slot between two small lips, the outer lips 5 to 10 mm off the mid plane.
// Standing, the outer lips lie against each other over the inner ones. That shape is not in the asset: it is a
// displacement of the drawn (level-3) surface, in the frame of the pelvic detail, taken away again as a side opens.
//   lipRest(N)                 what a natural stance needs: the vertices, their place as modelled, the closing offsets
//   closeLips(rest, P, open)   P holds the vertices as posed and modelled (open); they are moved to open[side] of the way
// rest.inner: the vertices the closed lips hide between them (the slot, the inner lips, the faces in contact and the
//             turn of the shoulder above them)
// rest.shade: how deep in the closed cleft each vertex lies (0..1), for the skin's shading (src/skin.js: aShut)
import { smooth } from './human.js';

// (the pelvic detail's topology is fixed: tools/build-pelvis.mjs refuses any other) the fore and aft ends of the cleft
// on the mid plane, and a vertex of the inner lip: from the first vertex of the detail
const FORE = 146, AFT = 122, SIDE = 5;
const EPS = .00015;          // half the gap two lips in contact leave
const INNER = .0036;         // within this of the mid plane: the inner lips and the slot, pressed shut
const DROP = .0055;          // how far the closed lips hang below where they are modelled
const TUCK = .7;             // of DROP: the inner lips are drawn in as far
const HOLD = .55;            // from this share of the way to the thigh, the lip gives way to a thigh that turns
export const LIP_ANGLES = [10, 40]; // degrees of abduction: closed up to the first, as modelled from the second
export const lipOpen = a => a ? smooth(LIP_ANGLES[0], LIP_ANGLES[1], a.abduct) : 0;

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = a => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const at = (P, v) => [P[3 * v], P[3 * v + 1], P[3 * v + 2]];
// The detail's frame in P: origin at the aft end, x across (the mannequin's left), n out of the body, f along the cleft.
export function lipFrame(P, A) {
  const o = at(P, A.aft), f = unit(sub(at(P, A.fore), o)), d = sub(at(P, A.left), at(P, A.right)), k = dot(d, f);
  const x = unit([d[0] - k * f[0], d[1] - k * f[1], d[2] - k * f[2]]);
  return { o, x, f, n: [x[1] * f[2] - x[2] * f[1], x[2] * f[0] - x[0] * f[2], x[0] * f[1] - x[1] * f[0]] };
}
// how far the closed lip hangs out, by its place between the inner lip (0) and the thigh (1)
const hang = t => t >= .55 ? .5 * (1 + Math.cos(Math.PI * (Math.min(1, t) - .55) / .45)) : -TUCK + (TUCK + 1) * smooth(-.05, .25, t);
// where across the closed lip a point of the modelled one lies, both as shares of the way to the thigh: the inner
// face (up to MEET of the way) lies against the other lip's on the mid plane, the rest rolls away from it over the
// width that is left (WIDE: the power of the map), a rounded shoulder at the mouth of the cleft
const WIDE = 1.4, MEET = .25;
// within this of the mid plane the closed lips' skin faces the other lip more than outward: hidden from fabric, which
// would be pushed sideways off it (rest.inner)
const SHOULDER = .0012;
// how wide a lip may be along the cleft (metres from the aft end): it narrows to the front, where the cleft ends
const CAP = [[0, .012], [.055, .012], [.062, .013], [.072, .011], [.080, .007], [.090, .005]];
const lerp = (table, s) => { let i = 1; while (i < table.length - 1 && table[i][0] < s) i++; const [a, u] = table[i - 1], [b, v] = table[i]; return u + (v - u) * Math.min(1, Math.max(0, (s - a) / (b - a))); };

// N: a natural stance whose base3 is as modelled. Null without the pelvic detail.
export function lipRest(N) {
  const first = N.pelvisStart; if (!(first >= 0) || !(N.lipMirror >= 0)) return null;
  const P = N.base3, A = { fore: first + FORE, aft: first + AFT, left: first + SIDE, right: N.lipMirror }, F = lipFrame(P, A);
  // the skin about the cleft, in the frame: [vertex, across, out, along]
  const near = [], STEP = .004, BINS = 24, mouth = new Float32Array(BINS).fill(-Infinity), wall = Array.from({ length: BINS }, () => new Float32Array(20).fill(-Infinity));
  for (let v = 0; v < N.n3; v++) {
    const q = [P[3 * v] - F.o[0], P[3 * v + 1] - F.o[1], P[3 * v + 2] - F.o[2]], s = dot(q, F.f); if (s < 0 || s >= BINS * STEP) continue;
    const x = dot(q, F.x), u = Math.abs(x); if (u >= .02) continue;
    const h = dot(q, F.n); if (h < -.03 || h > .06) continue;
    near.push([v, x, h, s]);
    const b = Math.floor(s / STEP); if (u < INNER + .0008 && h < .02) mouth[b] = Math.max(mouth[b], h);
    wall[b][Math.floor(u * 1000)] = Math.max(wall[b][Math.floor(u * 1000)], h);
  }
  // per step along the cleft: how far out the inner lips reach, and where the thigh's wall begins
  const reach = [], edge = [];
  for (let b = 0; b < BINS; b++) {
    if (mouth[b] === -Infinity) mouth[b] = b ? mouth[b - 1] : 0;
    let u = 4; while (u < 20 && !(wall[b][u] > mouth[b] + .007)) u++;
    reach.push([(b + .5) * STEP, mouth[b]]); edge.push([(b + .5) * STEP, Math.max(INNER + .0015, Math.min(lerp(CAP, (b + .5) * STEP), u / 1000 - .0005))]);
  }
  const list = [], open = [], shut = [], hold = [], side = [], shade = [], inner = [];
  for (const [v, x, h, s] of near) {
    // (only skin the pull reaction's writer draws, where there is one: src/app/figure.js: drawLips)
    const u = Math.abs(x), u1 = lerp(edge, s); if (u >= u1 || N.reaction && !N.reaction.normalMask[v]) continue;
    const k = smooth(.002, .012, s) * (1 - smooth(.072, .086, s)) * (1 - smooth(.004, .009, h - lerp(reach, s))); if (k <= 0) continue;
    const t = (u - INNER) / (u1 - INNER), to = Math.max(Math.min(u, EPS), u + k * (u1 * Math.max(0, (t - MEET) / (1 - MEET)) ** WIDE - u));
    // (side 0: on the mid plane itself, where the two sides meet; it goes in and out with both)
    list.push(v); side.push(u < 2e-5 ? 0 : Math.sign(x)); open.push(x, h, s);
    // (the inner lips are drawn in at their rims only: the slot behind them keeps its depth)
    const out = hang(t), rim = out < 0 ? smooth(-.008, -.002, h - lerp(reach, s)) : 1;
    // (where the thighs leave the outer lips little width they hang out less; the inner ones are drawn in all the same)
    shut.push(Math.sign(x) * (u < 2e-5 ? 0 : to - u), k * DROP * (1 - .6 * smooth(.05, .078, s)) * (out < 0 ? 1 : smooth(.0015, .006, u1 - INNER)) * out * rim);
    hold.push(k * (1 - smooth(HOLD, 1, t))); inner.push(k > .5 && (u < INNER || to <= SHOULDER) ? 1 : 0); shade.push(k * Math.min(1, Math.max(0, 1 - (t - .15) / .85)));
  }
  return { A, list: Uint32Array.from(list), side: Int8Array.from(side), open: Float32Array.from(open), shut: Float32Array.from(shut), hold: Float32Array.from(hold), shade: Float32Array.from(shade), inner: Uint8Array.from(inner) };
}

// P: positions (level 3) with the vertices of rest.list as posed and as modelled. open: [left, right], 0 closed .. 1 as
// modelled. A closed lip keeps its place on the pelvis whatever the thigh beside it does (hold); it never crosses the
// mid plane.
export function closeLips(rest, P, open) {
  if (!rest || open[0] >= 1 && open[1] >= 1) return;
  const { o, x, f, n } = lipFrame(P, rest.A), { list, side, shut, hold } = rest, R = rest.open;
  for (let i = 0; i < list.length; i++) {
    const k = 1 - (side[i] ? open[side[i] > 0 ? 0 : 1] : (open[0] + open[1]) / 2); if (k <= 0) continue;
    const p = 3 * list[i], qx = P[p] - o[0], qy = P[p + 1] - o[1], qz = P[p + 2] - o[2];
    const u = qx * x[0] + qy * x[1] + qz * x[2], h = qx * n[0] + qy * n[1] + qz * n[2], s = qx * f[0] + qy * f[1] + qz * f[2], w = k * hold[i];
    let du = k * shut[2 * i] + w * (R[3 * i] - u); const dh = k * shut[2 * i + 1] + w * (R[3 * i + 1] - h), ds = w * (R[3 * i + 2] - s);
    if (side[i] && side[i] * (u + du) < EPS) du = side[i] * EPS - u;
    P[p] += du * x[0] + dh * n[0] + ds * f[0]; P[p + 1] += du * x[1] + dh * n[1] + ds * f[1]; P[p + 2] += du * x[2] + dh * n[2] + ds * f[2];
  }
}
