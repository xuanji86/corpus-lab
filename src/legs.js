// The legs, posed on the page: one leg's joints turned from the stance the body stands in, a foot or a knee led toward a
// point, the other leg kept under the body. No DOM: the page drags a leg with it (src/app/figure.js), the body with a
// leg pose is built with it (src/human.js: withLegPose), the checks run it (tools/check-leg-pose.mjs).
// A leg's angles (degrees), for either leg as for the left one (the right one is its mirror image), in the frame of the
// chest, each from the natural stance (all zero there):
//   flex, abduct   the thigh (hip to knee) forward and out to the side (the thigh first out, then forward about the
//                  body's left-right axis)
//   turn           the thigh turned outward about its own line
//   knee           the knee's flexion (a hinge)
//   pitch, out, tilt   the foot at the ankle: toes down, toes turned out, the outer edge of the sole lifted
//   toes           the toes bent up at the ball of the foot
// A leg is posed from the body as it stands (a stance of the build, src/human.js: withStance): each segment's turn there
// is read off its skin (legFrames), and a pose turns each joint by what it lacks, with the build's own weighted turns
// (src/pose.js: turn). The stance's own angles pose nothing.
import { turn } from './pose.js';
import { surfaceGrid, nearestOn } from './surface.js';

const deg = Math.PI / 180, clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const smooth = t => { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); };
export const LEG_KEYS = ['flex', 'abduct', 'turn', 'knee', 'pitch', 'out', 'tilt', 'toes'];
// How far each angle may go. Anatomy's, the nearer of it and where the skin still holds (tools/check-leg-pose.mjs measures
// the skin at each end): the thigh comes further forward the more the knee is bent (flexLimit), and no further back.
// lazy: each angle alone but for flex; the thigh's turn does not narrow as it rises, nor its spread as it turns.
export const LEG_LIMITS = { flex: [-20, 110], abduct: [-25, 45], turn: [-35, 40], knee: [0, 130], pitch: [-20, 50], out: [-20, 30], tilt: [-20, 20], toes: [-20, 50] };
// the thigh's reach forward with the knee bent by `knee`: 80 with a straight leg, all of it from a right angle on
export const flexLimit = knee => 80 + (LEG_LIMITS.flex[1] - 80) * smooth(knee / 90);
// Angles a inside the limits; `from`: a pose that may stay where it is (a stance stands as built: an angle beyond a
// limit there may come back, not go further).
export function clampLeg(a, from = null) {
  const out = {};
  for (const k of LEG_KEYS) {
    let [lo, hi] = LEG_LIMITS[k];
    if (k === 'flex') hi = flexLimit(a.knee);
    if (from) { lo = Math.min(lo, from[k]); hi = Math.max(hi, from[k]); }
    out[k] = clamp(a[k], lo, hi);
  }
  return out;
}
export const legAllowed = (a, from = null) => { const c = clampLeg(a, from); return LEG_KEYS.every(k => Math.abs(c[k] - a[k]) < 1e-9); };

// ---- 3 × 3 turns (row-major) --------------------------------------------------------------------------------------------
const mul = (a, b, o = new Float64Array(9)) => {
  const r = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) r[3 * i + j] = a[3 * i] * b[j] + a[3 * i + 1] * b[3 + j] + a[3 * i + 2] * b[6 + j];
  for (let i = 0; i < 9; i++) o[i] = r[i]; return o;
};
const tr = (a, o = new Float64Array(9)) => { const r = [a[0], a[3], a[6], a[1], a[4], a[7], a[2], a[5], a[8]]; for (let i = 0; i < 9; i++) o[i] = r[i]; return o; };
const apply = (m, v, o = [0, 0, 0]) => { const x = v[0], y = v[1], z = v[2]; o[0] = m[0] * x + m[1] * y + m[2] * z; o[1] = m[3] * x + m[4] * y + m[5] * z; o[2] = m[6] * x + m[7] * y + m[8] * z; return o; };
const ID = () => Float64Array.of(1, 0, 0, 0, 1, 0, 0, 0, 1);
// the turn by `ang` (radians) about unit axis n
function about(n, ang, o = new Float64Array(9)) {
  const c = Math.cos(ang), s = Math.sin(ang), t = 1 - c, x = n[0], y = n[1], z = n[2];
  o[0] = t * x * x + c; o[1] = t * x * y - s * z; o[2] = t * x * z + s * y; o[3] = t * x * y + s * z; o[4] = t * y * y + c; o[5] = t * y * z - s * x; o[6] = t * x * z - s * y; o[7] = t * y * z + s * x; o[8] = t * z * z + c;
  return o;
}
const X = [1, 0, 0], Y = [0, 1, 0], Z = [0, 0, 1];
// a turn's axis (unit, into `axis`) and angle (radians, 0..π)
function axisAngle(m, axis) {
  const x = m[7] - m[5], y = m[2] - m[6], z = m[3] - m[1], s = Math.hypot(x, y, z), ang = Math.atan2(s, m[0] + m[4] + m[8] - 1);
  if (s < 1e-14) { axis[0] = 1; axis[1] = 0; axis[2] = 0; return 0; }
  axis[0] = x / s; axis[1] = y / s; axis[2] = z / s; return ang;
}
// how far a turn turns about unit axis n (radians, -π..π): the twist of its swing-twist split
function twistAbout(m, n) {
  const t = m[0] + m[4] + m[8]; let w, x, y, z;
  if (t > 0) { const s = 2 * Math.sqrt(t + 1); w = s / 4; x = (m[7] - m[5]) / s; y = (m[2] - m[6]) / s; z = (m[3] - m[1]) / s; }
  else if (m[0] > m[4] && m[0] > m[8]) { const s = 2 * Math.sqrt(1 + m[0] - m[4] - m[8]); w = (m[7] - m[5]) / s; x = s / 4; y = (m[1] + m[3]) / s; z = (m[2] + m[6]) / s; }
  else if (m[4] > m[8]) { const s = 2 * Math.sqrt(1 + m[4] - m[0] - m[8]); w = (m[2] - m[6]) / s; x = (m[1] + m[3]) / s; y = s / 4; z = (m[5] + m[7]) / s; }
  else { const s = 2 * Math.sqrt(1 + m[8] - m[0] - m[4]); w = (m[3] - m[1]) / s; x = (m[2] + m[6]) / s; y = (m[5] + m[7]) / s; z = s / 4; }
  let a = 2 * Math.atan2(x * n[0] + y * n[1] + z * n[2], w);
  if (a > Math.PI) a -= 2 * Math.PI; else if (a <= -Math.PI) a += 2 * Math.PI;
  return a;
}
// The turn that lays points X's `list` on Y's (the same vertices, both about their centres): the polar part of their
// cross-covariance (Higham's iteration).
function fit(A, B, list) {
  const ca = [0, 0, 0], cb = [0, 0, 0], n = list.length, M = new Float64Array(9);
  for (const v of list) for (let c = 0; c < 3; c++) { ca[c] += A[3 * v + c] / n; cb[c] += B[3 * v + c] / n; }
  for (const v of list) for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) M[3 * r + c] += (B[3 * v + r] - cb[r]) * (A[3 * v + c] - ca[c]);
  let s = 0; for (let i = 0; i < 9; i++) s += M[i] * M[i]; s = Math.sqrt(s / 3) || 1; for (let i = 0; i < 9; i++) M[i] /= s;
  for (let it = 0; it < 60; it++) {
    const [a, b, c, d, e, f, g, h, i] = M, det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
    const T = [(e * i - f * h) / det, (f * g - d * i) / det, (d * h - e * g) / det, (c * h - b * i) / det, (a * i - c * g) / det, (b * g - a * h) / det, (b * f - c * e) / det, (c * d - a * f) / det, (a * e - b * d) / det];
    let move = 0; for (let k = 0; k < 9; k++) { const v = .5 * (M[k] + T[k]); move = Math.max(move, Math.abs(v - M[k])); M[k] = v; }
    if (move < 1e-14) break;
  }
  return M;
}

// ---- the rig ----------------------------------------------------------------------------------------------------------
const PARTS = ['thigh', 'shin', 'foot', 'toes'];
// body.json's legRig over n0 level-0 vertices (`faces`: body.json's): per side each part's share of every vertex (the
// part and everything below it), the vertices a leg moves, and those only one part moves (its core).
export function legRig(asset, n0, faces) {
  const side = S => {
    const out = { S, s: S === 'L' ? 1 : -1 };
    for (const k of PARTS) { const w = out[k] = new Float32Array(n0); let v = 0; asset[S][k].idx.forEach((g, j) => { v += g; w[v] = asset[S][k].w[j] / 1000; }); }
    // aside: the share of the thigh's way across the body (swing), the thigh's own and what the rig adds to it
    out.aside = out.thigh.slice(); if (asset[S].aside) { let v = 0; asset[S].aside.idx.forEach((g, j) => { v += g; out.aside[v] += asset[S].aside.w[j] / 1000; }); }
    const pick = f => { const l = []; for (let v = 0; v < n0; v++) if (f(v)) l.push(v); return Uint32Array.from(l); };
    out.list = pick(v => out.thigh[v] > 0 || out.aside[v] > 0);
    out.cores = { thigh: pick(v => out.thigh[v] === 1 && !out.shin[v]), shin: pick(v => out.shin[v] === 1 && !out.foot[v]), foot: pick(v => out.foot[v] === 1 && !out.toes[v]), toes: pick(v => out.toes[v] === 1) };
    out.ball = pick(v => out.toes[v] > .25 && out.toes[v] < .75);
    out.sole = pick(v => out.foot[v] >= .5);
    return out;
  };
  return { n0, faces, L: side('L'), R: side('R'), rests: new WeakMap(), frames: new WeakMap() };
}
const MARKS = { L: ['leftHip', 'leftKnee', 'leftAnkle', 'leftSole'], R: ['rightHip', 'rightKnee', 'rightAnkle', 'rightSole'] };
const restOf = H => H.natural ?? H;
// A leg of a body in its natural stance: the joints, the thigh's line, the ball of the foot (where the toes bend), the
// knee's hinge (as the build bends it: across the plane of the knee, the ankle and the ball of the foot).
function restLeg(W, N) {
  const L = N.landmarks, [h, k, a] = MARKS[W.S], hip = L[h].position.slice(), knee = L[k].position.slice(), ankle = L[a].position.slice(), P = N.base0;
  const toe = [0, 0, 0]; for (const v of W.ball) for (let c = 0; c < 3; c++) toe[c] += P[3 * v + c] / W.ball.length;
  const u = unit(sub(knee, hip)), hinge = unit(cross(sub(ankle, knee), sub(toe, knee))); if (hinge[0] < 0) for (let c = 0; c < 3; c++) hinge[c] = -hinge[c];
  return { hip, knee, ankle, toe, u, hinge, rho: Math.hypot(u[0], u[1]), beta: Math.atan2(u[0], -u[1]) };
}
// The thigh's turn at angles a (from the natural stance): out, forward, then about its own line.
function thighTurn(R, s, a, out) {
  const th = s * a.abduct * deg, phi = -a.flex * deg, S = mul(about(X, phi, M1), about(Z, th, M2), M3);
  return mul(about(apply(S, R.u, V1), -s * a.turn * deg, M1), S, out);
}
// ... and the angles of a turn of the thigh, into a
function thighAngles(R, s, T, a) {
  const u = apply(T, R.u, V1), th = Math.asin(clamp(u[0] / R.rho, -1, 1)) - R.beta, v = apply(about(Z, th, M1), R.u, V2);
  let phi = Math.atan2(u[2], u[1]) - Math.atan2(v[2], v[1]); if (phi > Math.PI) phi -= 2 * Math.PI; else if (phi <= -Math.PI) phi += 2 * Math.PI;
  const S = mul(about(X, phi, M1), about(Z, th, M2), M3);
  a.abduct = s * th / deg; a.flex = -phi / deg; a.turn = -s * twistAbout(mul(T, tr(S, M1), M2), u) / deg;
  return a;
}
// the foot's turn from the shin's at pitch, out and tilt (the body's axes: left-right, up, front-back)
const footTurn = (s, a, out) => mul(mul(about(Y, s * a.out * deg, M1), about(X, a.pitch * deg, M2), M3), about(Z, s * a.tilt * deg, M1), out);
function footAngles(s, E, a) {
  a.pitch = Math.asin(clamp(-E[5], -1, 1)) / deg; a.out = s * Math.atan2(E[2], E[8]) / deg; a.tilt = s * Math.atan2(E[3], E[4]) / deg;
  return a;
}
const M1 = new Float64Array(9), M2 = new Float64Array(9), M3 = new Float64Array(9), M4 = new Float64Array(9), V1 = [0, 0, 0], V2 = [0, 0, 0], AX = [0, 0, 0];

// The legs of a body as it stands (H: a stance of the build, the arms as they are): per side its joints there, each
// part's turn from the body's natural stance (Rt, Rs, Rf, Ro: thigh, shin, foot, toes) and the angles they make (a).
export function legFrames(rig, H) {
  let F = rig.frames.get(H); if (F) return F;
  const N = restOf(H); F = {};
  // the pelvis' own turn in the stance: that of the skin round the hips that goes with neither thigh
  if (!rig.girdle) { const n = N.base0, l = N.landmarks, y = (l.leftHip.position[1] + l.rightHip.position[1]) / 2, list = []; for (let v = 0; v < rig.n0; v++) if (!rig.L.aside[v] && !rig.R.aside[v] && Math.abs(n[3 * v]) < .15 && Math.abs(n[3 * v + 1] - y) < .12) list.push(v); rig.girdle = Uint32Array.from(list); }
  const Rp = N !== H ? fit(N.base0, H.base0, rig.girdle) : ID();
  for (const S of ['L', 'R']) {
    const W = rig[S], s = W.s;
    let R = rig.rests.get(N)?.[S]; if (!R) { const both = rig.rests.get(N) ?? {}; both[S] = R = restLeg(W, N); rig.rests.set(N, both); }
    const L = H.landmarks, [h, k, a] = MARKS[S], posed = N !== H, turnOf = part => posed ? fit(N.base0, H.base0, W.cores[part]) : ID();
    const f = { W, R, s, across: unit(sub(L.leftHip.position, L.rightHip.position)), seat: apply(Rp, [s * SEAT[0], SEAT[1], SEAT[2]]), hip: L[h].position.slice(), knee: L[k].position.slice(), ankle: L[a].position.slice(), Rt: turnOf('thigh'), Rs: turnOf('shin'), Rf: turnOf('foot'), Ro: turnOf('toes'), a: {} };
    f.toe = add(f.ankle, apply(f.Rf, sub(R.toe, R.ankle)));
    thighAngles(R, s, f.Rt, f.a);
    f.a.knee = twistAbout(mul(tr(f.Rt, M1), f.Rs, M2), R.hinge) / deg;
    footAngles(s, mul(tr(f.Rs, M1), f.Rf, M2), f.a);
    f.a.toes = -twistAbout(mul(tr(f.Rf, M1), f.Ro, M2), X) / deg;
    // the stance's own turns, as the angles make them: a pose at these angles turns nothing
    f.Rt0 = thighTurn(R, s, f.a, new Float64Array(9)); f.E0 = footTurn(s, f.a, new Float64Array(9));
    // from the hip, where each vertex that turns with the thigh alone would stand had it turned with it wholly, the
    // stance's own turn included (swing): the natural stance's vertex, turned as the stance turns the thigh
    const n = N.base0, whole = f.whole = new Float32Array(n.length), T = f.Rt;
    for (const v of W.list) {
      if (W.shin[v]) continue;
      const o = 3 * v, x = n[o] - R.hip[0], y = n[o + 1] - R.hip[1], z = n[o + 2] - R.hip[2];
      whole[o] = T[0] * x + T[1] * y + T[2] * z; whole[o + 1] = T[3] * x + T[4] * y + T[5] * z; whole[o + 2] = T[6] * x + T[7] * y + T[8] * z;
    }
    F[S] = f;
  }
  rig.frames.set(H, F);
  return F;
}
const turnPoint = (p, c, m) => { const v = apply(m, sub(p, c)); return add(c, v); };
// One leg (frame f) from the stance to angles a: P (flat level-0 points, the stance's) turned in place over `list` (the
// leg's vertices; an empty list poses the joints only). Returns { knee, ankle, toe, Rs, Rf } as posed and D, the thigh's
// turn from the stance.
export function poseLeg(P, f, a, list = f.W.list) {
  const { W, R, s, hip } = f;
  // the thigh: what its turn lacks
  const D = mul(thighTurn(R, s, a, M4), tr(f.Rt0, M1), new Float64Array(9));
  const total = axisAngle(mul(D, f.Rt, M1), AX), turned = { ang: total, at: apply(f.Rt, AX) }; let ang = axisAngle(D, AX); swing(P, list, hip, AX, ang, W.thigh, turned, f.whole, W.shin, W.aside, f.across, f.seat);
  let knee = turnPoint(f.knee, hip, D), ankle = turnPoint(f.ankle, hip, D), toe = turnPoint(f.toe, hip, D);
  // the knee, about its hinge as the thigh carries it
  const h = unit(apply(mul(D, f.Rt, M1), R.hinge)), dk = (a.knee - f.a.knee) * deg, K = about(h, dk, new Float64Array(9));
  turn(P, list, knee, h, dk, W.shin); ankle = turnPoint(ankle, knee, K); toe = turnPoint(toe, knee, K);
  // the foot: its turn from the shin, less the stance's
  const Rs = mul(K, mul(D, f.Rs, M1), new Float64Array(9));
  const Df = mul(mul(Rs, mul(footTurn(s, a, M1), tr(f.E0, M2), M3), M1), tr(Rs, M2), new Float64Array(9));
  ang = axisAngle(Df, AX); turn(P, list, ankle, AX, ang, W.foot); toe = turnPoint(toe, ankle, Df);
  // the toes, about the foot's left-right line through the ball
  const Rf = mul(Df, mul(K, mul(D, f.Rf, M1), M2), new Float64Array(9)), t = unit(apply(Rf, X));
  turn(P, list, toe, t, -(a.toes - f.a.toes) * deg, W.toes);
  return { knee, ankle, toe, Rs, Rf, D };
}
// The turn from one of a thigh's turns to another (poseLeg's D): { axis, ang (radians) }.
export function turnBetween(from, to) { const axis = [0, 0, 0], ang = axisAngle(mul(to, tr(from, M1), M2), axis); return { axis, ang }; }
// The thigh's turn about the hip: every point in `list` that turns with the thigh wholly (w 1) turned by ang about `axis`
// through `pivot`. Skin that turns only in part spans from the pelvis to the thigh: it is moved by its share of the way
// the point that turns wholly goes (whole: that point from the hip, as the stance has it, 3 a vertex), a straight
// line, as taut skin lies. The build's stances bend the hip the same way (the rig's blend of the pelvis' and the
// thigh's places), so a leg the stance already holds forward ends where one raised from straight does.
// A straight line cuts the corner round the joint: the buttock of a thigh raised level, 11 cm behind the hip, would
// lie 4 cm nearer it, its underside above the crotch. The flesh round the joint is in the way; stretched over a longer
// way round, it lies thinner, not gone. The skin comes no nearer the hip than keeps the flesh under it its volume: what
// lies beyond BONE (m) from the hip keeps its area (the square of the distance) over the way round it is stretched
// to, 1 + turn * 4w(1 - w) / SPAN times as long (turn: the thigh's whole turn from the natural stance, radians): nothing
// where the skin does not turn or turns wholly, the most halfway, where the shares change. Where the straight line of
// that whole turn brings the skin nearer than that, by the part it is too near (of the natural stance's distance: a
// stance's trunk is bent, and its skin is nearer a hip or further for it) the skin is put out again from the hip.
// (Turned by its share of the angle instead, the skin keeps its distance: the buttock hangs as a ball under the thigh,
// and the skin between the thigh and the crotch, which lies a hand's width beside the hip, swings forward as a curtain.)
// Across the body (`across`: from the right hip to the left, as the stance has them) the skin goes by a share of its
// own (aside, never less than w): the thighs draw the buttocks apart from the mid line out, where the skin goes
// hardly any of their way forward (tools/build-body.mjs: legRigAsset).
// turned: the thigh's whole turn, { ang, at: its axis as the stance's thigh has it }.
// below: each vertex's share of the shin's turn. What has one is turned by its share: it lies past the knee, and the
// rounding of the shares leaves a few vertices of the foot a thousandth short of the whole thigh's.
// lazy: SPAN: the way round the hip the shares change over (a quarter turn: the buttock's), one figure for every vertex.
// The seat bone (the ischial tuberosity, `seat`: from the hip, as the stance's pelvis has it) is in the way as well: the
// buttock's underside, drawn up and forward with a raised thigh, would lie level with the top of the cleft, the cleft a
// groove in a flat plate. No skin of the thigh or the buttock comes nearer the seat bone than PAD (m: the bone and the
// flesh left under it), or than it is in the stance: under each seat bone a pad stays, the cleft, the perineum and the
// vulva lie between the two. The pad's edge is a round one: from ROUND (m) in, the skin is put out by a part that
// grows from nothing (pushed out only once it is nearer than PAD, the pad's rim was a crease).
// lazy: SEAT: one place and one size for every build of the body (m from the hip: toward the mid plane, up, forward);
// measure the pelvis per body style if the pads sit wrong on one.
const BONE = .05, SPAN = Math.PI / 2, SEAT = [-.039, -.055, -.03], PAD = .04, ROUND = .058;
function swing(P, list, pivot, axis, ang, w, turned, whole, below, aside, across, seat) {
  if (Math.abs(ang) < 1e-12) return;
  const [x0, x1, x2] = axis, [p0, p1, p2] = pivot, C = Math.cos(ang), S = Math.sin(ang), B = BONE * BONE, G = 4 * Math.abs(turned.ang) / SPAN, [b0, b1, b2] = turned.at, far = 1 - Math.cos(turned.ang), [l0, l1, l2] = across, [c0, c1, c2] = seat;
  for (let k = 0; k < list.length; k++) {
    const i = list[k], u = w[i], more = aside[i] - u; if (!u && !more) continue;
    const o = 3 * i, v0 = P[o] - p0, v1 = P[o + 1] - p1, v2 = P[o + 2] - p2; let q0, q1, q2;
    if (u === 1 || below[i]) {
      const a = ang * u, c = Math.cos(a), s = Math.sin(a), d = (x0 * v0 + x1 * v1 + x2 * v2) * (1 - c);
      q0 = v0 * c + (x1 * v2 - x2 * v1) * s + x0 * d; q1 = v1 * c + (x2 * v0 - x0 * v2) * s + x1 * d; q2 = v2 * c + (x0 * v1 - x1 * v0) * s + x2 * d;
    } else {
      const y0 = whole[o], y1 = whole[o + 1], y2 = whole[o + 2], e = (x0 * y0 + x1 * y1 + x2 * y2) * (1 - C);
      const d0 = y0 * (C - 1) + (x1 * y2 - x2 * y1) * S + x0 * e, d1 = y1 * (C - 1) + (x2 * y0 - x0 * y2) * S + x1 * e, d2 = y2 * (C - 1) + (x0 * y1 - x1 * y0) * S + x2 * e;
      q0 = v0 + u * d0; q1 = v1 + u * d1; q2 = v2 + u * d2;
      // the straight line's distance from the hip, of the natural one (squared): 1 less what the turn takes across its axis
      const rr = y0 * y0 + y1 * y1 + y2 * y2, along = b0 * y0 + b1 * y1 + b2 * y2, line = 1 - 2 * u * (1 - u) * far * (1 - along * along / rr), least = rr > B ? (B + (rr - B) / (1 + G * u * (1 - u))) / rr : 1;
      if (line < least) { const f = Math.sqrt(least / line); q0 *= f; q1 *= f; q2 *= f; }
      if (more) { const t = more * (d0 * l0 + d1 * l1 + d2 * l2); q0 += t * l0; q1 += t * l1; q2 += t * l2; }
    }
    if (!below[i]) {
      const r0 = q0 - c0, r1 = q1 - c1, r2 = q2 - c2, r = Math.sqrt(r0 * r0 + r1 * r1 + r2 * r2);
      if (r < ROUND && r > 1e-6) {
        const was = Math.hypot(v0 - c0, v1 - c1, v2 - c2), least = Math.min(PAD + (ROUND - PAD) * Math.pow(r / ROUND, ROUND / (ROUND - PAD)), Math.max(was, r));
        if (r < least) { const f = least / r; q0 = c0 + r0 * f; q1 = c1 + r1 * f; q2 = c2 + r2 * f; }
      }
    }
    P[o] = p0 + q0; P[o + 1] = p1 + q1; P[o + 2] = p2 + q2;
  }
}
const NONE = new Uint32Array(0);
// the joints alone
export const legJoints = (f, a) => poseLeg(null, f, a, NONE);

// ---- balance ----------------------------------------------------------------------------------------------------------
// The centre of the volume a closed surface holds (level 0: P flat, faces of any size), into out.
export function centre(P, faces, out = [0, 0, 0]) {
  let V = 0, x = 0, y = 0, z = 0;
  for (const f of faces) for (let k = 1; k + 1 < f.length; k++) {
    const a = 3 * f[0], b = 3 * f[k], c = 3 * f[k + 1];
    const v = P[a] * (P[b + 1] * P[c + 2] - P[b + 2] * P[c + 1]) + P[a + 1] * (P[b + 2] * P[c] - P[b] * P[c + 2]) + P[a + 2] * (P[b] * P[c + 1] - P[b + 1] * P[c]);
    V += v; x += v * (P[a] + P[b] + P[c]); y += v * (P[a + 1] + P[b + 1] + P[c + 1]); z += v * (P[a + 2] + P[b + 2] + P[c + 2]);
  }
  out[0] = x / (4 * V); out[1] = y / (4 * V); out[2] = z / (4 * V); return out;
}
// lazy: a moving leg keeps GAP off the trunk and the other leg (level 0; the trunk as it stood when the drag began) where it
// starts further off, and comes no nearer where it starts nearer; a joint moves at most STEP a step.
// The arms do not hold a leg back (a hand hanging beside the thigh lies 7 mm off it: a leg that stopped there would not
// move at all): the arm a leg comes to makes way for it (src/reach.js: armsAside).
export const GAP = .003, STEP = .02;
// lazy: the weight goes onto the standing leg as the other foot leaves the floor, all of it by LIFT; the centre of the body
// is then kept within ZONE (x, z) of the middle of the standing sole, a step of at most EASE of the way and SLIDE (m).
const LIFT = .03, ZONE = [.02, .06], EASE = .5, SLIDE = .01;
// a standing leg whose knee the stance bends this far (degrees) is idle there: it does not bear the weight
const IDLE = 10;
// a foot is on the floor, not under it, within this (a foot put back where it stood comes back within the reach's own
// hundredth of a millimetre)
const SINK = 5e-5;
// and down on it, bearing its share again, within this (a foot led into the floor stops a tenth of a millimetre or so
// short of it, by the reach's last step): the leg that stood for it is then exactly as it was put
const DOWN = 5e-4;
const inside = hit => hit[1] < -.5 * hit[0], ALL = () => true;

// Both legs of a body while one is led by the pointer or by its angles, the other standing under the body.
//   const legs = new Legs(rig, H, pose, drawn)   // H: the body as it stands without a leg pose (its stance); pose: the leg pose
//                                         // it wears now, or null
//   legs.take(side)                       // that leg is led: the other one stands, if its foot is on the floor
//   legs.toAnkle(point) / legs.toKnee(point) / legs.set(angles)   // the led leg, as far as the limits, the body and the
//                                         // floor allow; points in the body's frame
//   legs.settle(base0)                    // both legs laid into base0 (the body's level-0 points) and the weight brought
//                                         // over the standing foot; false once nothing more moves
//   legs.pose()                           // the leg pose now: { L, R, shift: [x, z], stand } (L, R: each leg's angles as it
//                                         // was put, null: as the stance has it; shift: the figure's, which keeps the
//                                         // standing foot where it stood; stand: null or { side, a }, the angles the
//                                         // standing leg bears the weight with while the other foot is off the floor:
//                                         // that foot put down again, it stands as it was put; lift: only where a leg
//                                         // was led with the other foot in the air too, the height the figure hangs at
//                                         // (the figure's own lift; otherwise its lowest sole is on the floor)
export class Legs {
  // drawn: the body's level-0 points as drawn now
  constructor(rig, H, pose = null, drawn = H.base0) {
    const F = legFrames(rig, H), roll = H.roll ?? 0;
    const put = { L: { ...(pose?.L ?? F.L.a) }, R: { ...(pose?.R ?? F.R.a) } }, stand = pose?.stand ?? null, now = S => stand?.side === S ? { ...stand.a } : { ...put[S] };
    Object.assign(this, { rig, H, F, put, stand, a: { L: now('L'), R: now('R') }, shift: [...(pose?.shift ?? [0, 0])], hang: pose?.lift ?? null, side: null, sin: Math.sin(roll), cos: Math.cos(roll), floorY: H.floorY });
    this.Q = Float32Array.from(drawn); this.hit = new Float64Array(5); this.J = { L: legJoints(F.L, this.a.L), R: legJoints(F.R, this.a.R) };
  }
  // a point's height as the figure is drawn (turned by the stance's roll about the floor), before its lift
  height(x, y) { return this.sin * x + this.cos * (y - this.floorY) + this.floorY; }
  // the lowest point of a foot in P, and the middle of what stands within 12 mm of it (into mid: x, y, z; the middle of
  // its extent, not of its vertices: the toes have most of them)
  low(P, S, mid = null) {
    const sole = this.rig[S].sole; let low = Infinity;
    for (let k = 0; k < sole.length; k++) { const o = 3 * sole[k]; low = Math.min(low, this.height(P[o], P[o + 1])); }
    if (mid) {
      const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
      for (let k = 0; k < sole.length; k++) { const o = 3 * sole[k]; if (this.height(P[o], P[o + 1]) < low + .012) for (let c = 0; c < 3; c++) { lo[c] = Math.min(lo[c], P[o + c]); hi[c] = Math.max(hi[c], P[o + c]); } }
      for (let c = 0; c < 3; c++) mid[c] = (lo[c] + hi[c]) / 2;
    }
    return low;
  }
  // both legs at their angles, into P (the body's level-0 points) over the legs' vertices
  lay(P) {
    const B = this.H.base0;
    for (const S of ['L', 'R']) {
      const list = this.rig[S].list; for (let k = 0; k < list.length; k++) { const o = 3 * list[k]; P[o] = B[o]; P[o + 1] = B[o + 1]; P[o + 2] = B[o + 2]; }
    }
    for (const S of ['L', 'R']) this.J[S] = poseLeg(P, this.F[S], this.a[S]);
    return P;
  }
  // Side S is led from now on, from where it is. The other leg stands under the body if its foot is on the floor. With
  // that foot in the air too nothing stands (this.free): the figure hangs where it is, at the height it has, the other
  // leg stays as it is, and the led foot comes down no further than the floor.
  take(S) {
    const O = S === 'L' ? 'R' : 'L', { rig, H, Q } = this;
    this.side = S; this.other = O; this.start = { ...this.a[S] }; this.put[S] = this.start; this.from = this.F[S].a;
    this.lay(Q);
    // the floor in the body's frame: under the lowest sole, or, the figure hanging (a pose's `lift`), where it hangs over
    this.lift = this.hang ?? this.floorY - Math.min(this.low(Q, 'L'), this.low(Q, 'R'));
    const ground = this.floorY - this.lift;
    this.free = this.low(Q, O) > ground + .005; this.still = false;
    if (this.free) { this.put[O] = { ...this.a[O] }; this.base = { ...this.a[O] }; this.floor0 = this.floor = ground; }
    else {
      // The standing leg as it was put (base: both feet on the floor at floor0), its ankle slid from `plant` by `slide` as
      // the weight comes over it. One that is idle as put (its knee bent, the foot on its toes) takes the weight as the led
      // leg bore it in the stance: the knee straight under the hip, the foot flat and turned as the led one's mirror image.
      const fo = this.F[O], down = [-this.sin, -this.cos, 0], base = this.base = { ...this.put[O] }, Jb = legJoints(fo, base);
      this.idle = base.knee >= IDLE; this.floor0 = this.soleLow(O, base); this.lay(Q);
      if (this.idle) {
        const m = this.F[S].Rf, foot = Float64Array.of(m[0], -m[1], -m[2], -m[3], m[4], m[5], -m[6], m[7], m[8]), n = apply(foot, Y), up = [this.sin, this.cos, 0];
        const axis = cross(n, up), l = norm(axis), level = l < 1e-9 ? ID() : about(scale(axis, 1 / l), Math.atan2(l, dot(n, up)));
        this.foot = mul(level, foot, new Float64Array(9)); this.seed = { ...base, turn: this.F[S].a.turn, toes: this.F[S].a.toes };
        this.plant = add(fo.hip, scale(down, Math.max(...this.table(O).map(r => r[1]))));
      } else { this.foot = Jb.Rf.slice(); this.seed = null; this.plant = Jb.ankle.slice(); }
      // the floor the led foot comes down to: the standing sole's level, no lower than as the standing leg was put
      this.floor = Math.max(this.floor0, this.low(Q, O));
      // where the standing leg already bears the weight (a leg let go in the air and taken again), its slide goes on from there
      // (lazy: an idle leg let go part of the way up starts over: a step of a few millimetres)
      const borne = LEG_KEYS.some(k => this.a[O][k] !== base[k]) && (!this.idle || this.low(Q, S) - this.floor >= LIFT), at = this.J[O].ankle;
      this.slide = borne ? [at[0] - this.plant[0], at[2] - this.plant[2]] : [0, 0];
      // solved: the slide (and, for an idle leg, the lift) the standing leg's angles were last read from (settle)
      this.solved = borne ? [this.slide[0], this.slide[1], 1] : null;
      // the ball of the standing foot, where it stands: the figure's shift keeps it there
      this.stood = this.J[O].toe.slice(); this.shift0 = this.shift.slice();
    }
    // the probes: every second vertex wholly on this leg below the upper third of the thigh; the body round it: all that
    // this leg does not move, but for the arms: the trunk as it stands, and the standing leg as it is now (standGrid, laid
    // again whenever that leg moves: settle)
    const W = rig[S], f = this.F[S], axis = sub(f.knee, f.hip), l2 = dot(axis, axis), B = H.base0, probes = [];
    for (let v = 0, k = 0; v < rig.n0; v++) {
      if (W.thigh[v] < .9) continue;
      if (W.shin[v] < .5 && ((B[3 * v] - f.hip[0]) * axis[0] + (B[3 * v + 1] - f.hip[1]) * axis[1] + (B[3 * v + 2] - f.hip[2]) * axis[2]) / l2 < 1 / 3) continue;
      if (k++ % 2 === 0) probes.push(v);
    }
    this.probes = Uint32Array.from(probes); this.pitch = this.start.pitch;
    const WO = rig[O], own = v => W.thigh[v] >= .05 || H.arm0[v] >= .05;
    this.standFaces = rig.faces.filter(f => !f.some(own) && f.some(v => WO.thigh[v] > 0));
    this.grid = surfaceGrid(Q, rig.faces, v => !own(v) && !(WO.thigh[v] > 0), .03); this.standGrid = surfaceGrid(Q, this.standFaces, ALL, .03);
    this.gap0 = this.distances(new Float64Array(probes.length)); this.gap = new Float64Array(probes.length); this.normals = new Float64Array(3 * probes.length);
    return this.joints();
  }
  // a leg's hip-to-ankle distance against its knee's bend
  table(S) {
    const f = this.F[S], tables = this.tables ??= {};
    if (!tables[S]) { const t = tables[S] = []; for (let b = LEG_LIMITS.knee[0]; b <= LEG_LIMITS.knee[1] + 1e-9; b += 2) t.push([b, dist(legJoints(f, { ...f.a, knee: b }).ankle, f.hip)]); }
    return tables[S];
  }
  // the led leg at angles a over the probes, into Q
  probe(a) {
    const { Q, probes } = this, B = this.H.base0;
    for (let k = 0; k < probes.length; k++) { const o = 3 * probes[k]; Q[o] = B[o]; Q[o + 1] = B[o + 1]; Q[o + 2] = B[o + 2]; }
    return poseLeg(Q, this.F[this.side], a, probes);
  }
  // each probe's distance off the body round the led leg (negative: inside it; Infinity: over 3 cm off), into out; the
  // body's normal there into this.normals
  distances(out) {
    const { Q, probes, grid, standGrid, hit, normals } = this;
    for (let k = 0; k < probes.length; k++) {
      const o = 3 * probes[k]; out[k] = Infinity;
      for (let g = 0; g < 2; g++) {
        if (!nearestOn(g ? standGrid : grid, Q[o], Q[o + 1], Q[o + 2], .03, hit, true)) continue;
        const d = inside(hit) ? -hit[0] : hit[0]; if (d >= out[k]) continue;
        out[k] = d; if (normals) { normals[3 * k] = hit[2]; normals[3 * k + 1] = hit[3]; normals[3 * k + 2] = hit[4]; }
      }
    }
    return out;
  }
  // is the led leg, at angles a, off the body round it? (No probe nearer than GAP, or than it started.) If not, this.push
  // is how far, and which way, the most crowded probe would have to go to clear.
  apart(a) {
    this.probe(a);
    const g = this.distances(this.gap), g0 = this.gap0, N = this.normals; let worst = 0, k0 = -1;
    for (let k = 0; k < g.length; k++) { const v = Math.min(GAP, g0[k]) - 1e-5 - g[k]; if (v > worst) { worst = v; k0 = k; } }
    if (k0 < 0) return true;
    const d = worst + .002; this.push = [N[3 * k0] * d, N[3 * k0 + 1] * d, N[3 * k0 + 2] * d];
    return false;
  }
  // the lowest point of leg S's sole (every vertex of it) at angles a (into Q)
  soleLow(S, a) {
    const { Q } = this, list = this.rig[S].sole, B = this.H.base0; let low = Infinity;
    for (let k = 0; k < list.length; k++) { const o = 3 * list[k]; Q[o] = B[o]; Q[o + 1] = B[o + 1]; Q[o + 2] = B[o + 2]; }
    poseLeg(Q, this.F[S], a, list);
    for (let k = 0; k < list.length; k++) { const o = 3 * list[k]; low = Math.min(low, this.height(Q[o], Q[o + 1])); }
    return low;
  }
  // how far the led foot at angles a is under the floor
  under(a) { return this.floor - this.soleLow(this.side, a); }
  // Angles a with the foot pitched as the drag found it (this.pitch), or, where that puts it through the floor, pitched
  // the least that clears it (looked for every 2 degrees, inside the limits): a foot leaves the floor and comes back to
  // it flat.
  clear(a) {
    a = { ...a, pitch: this.pitch };
    if (this.under(a) <= SINK) return a;
    const lo = Math.min(LEG_LIMITS.pitch[0], this.from.pitch), hi = Math.max(LEG_LIMITS.pitch[1], this.from.pitch);
    for (let d = 2; d <= 70; d += 2) for (const p of [a.pitch - d, a.pitch + d]) if (p >= lo && p <= hi && this.under({ ...a, pitch: p }) <= SINK) {
      // ... then no further than clears it (to 1/64 of that step: the foot rests on the floor, not over it)
      let out = a.pitch, ok = p; for (let it = 0; it < 6; it++) { const m = (out + ok) / 2; if (this.under({ ...a, pitch: m }) <= SINK) ok = m; else out = m; }
      return { ...a, pitch: ok };
    }
    return a;
  }
  // May the led leg be at angles a? The limits, the floor (no lower than the standing sole), then the body. Held back by
  // the floor or the body, this.push is how far, and which way, it would have to go to clear.
  allowed(a) {
    this.push = null;
    if (!legAllowed(a, this.from)) return false;
    const under = this.under(a);
    if (under > SINK) { this.push = [this.sin * (under + .001), this.cos * (under + .001), 0]; return false; }
    return this.apart(a);
  }
  // From the led leg's angles toward a: no joint further than STEP, and as far along as allowed (to 1/64 of the way).
  advance(a) {
    const S = this.side, now = this.a[S], at = t => Object.fromEntries(LEG_KEYS.map(k => [k, now[k] + t * (a[k] - now[k])]));
    const J = legJoints(this.F[S], a), J0 = this.J[S], move = Math.max(dist(J.knee, J0.knee), dist(J.ankle, J0.ankle), dist(J.toe, J0.toe));
    this.capped = move > STEP; if (this.capped) a = at(STEP / move);
    let b = this.clear(a);
    this.held = !this.allowed(b);
    if (!this.held) return this.keep(b);
    const push = this.push; let lo = 0, hi = 1, best = null;
    for (let it = 0; it < 6; it++) { const m = (lo + hi) / 2; b = this.clear(at(m)); if (this.allowed(b)) { lo = m; best = b; } else hi = m; }
    this.push = push;
    return best ? this.keep(best) : now;
  }
  keep(a) { const S = this.side; this.a[S] = a; this.J[S] = legJoints(this.F[S], a); this.still = false; return a; }
  // The ankle toward point t: the knee bends to the distance, the thigh swings to put the ankle there (its own turn and
  // the foot kept). Held back by the floor or the body, the ankle slides along it if that brings it nearer.
  toAnkle(point) {
    const S = this.side, from = this.a[S], best = this.ankleAngles(S, point);
    const first = this.advance(best), push = this.held && this.push;
    if (!push) return first;
    const near = () => dist(this.J[S].ankle, point), d1 = near();
    this.keep(from);
    const second = this.advance(this.ankleAngles(S, add(point, push)));
    if (near() < d1) return second;
    return this.keep(first);
  }
  // leg S's angles with its ankle at t, or as near as the leg reaches (the rest as in `seed`)
  ankleAngles(S, t, seed = this.a[S]) {
    const f = this.F[S], table = this.table(S), toT = sub(t, f.hip), D0 = norm(toT);
    // the bend whose hip-to-ankle distance is D0 (the table falls as the knee bends, from its longest)
    let top = 0; for (let k = 1; k < table.length; k++) if (table[k][1] > table[top][1]) top = k;
    const D = clamp(D0, table[table.length - 1][1], table[top][1]);
    let k = top; while (k + 1 < table.length - 1 && table[k + 1][1] > D) k++;
    const [b0, d0] = table[k], [b1, d1] = table[k + 1], knee = b0 + (d0 === d1 ? 0 : (d0 - D) / (d0 - d1)) * (b1 - b0);
    const goal = add(f.hip, scale(toT, D / (D0 || 1))), a = { ...seed, knee };
    // the thigh's two angles that put the ankle there (Gauss-Newton on the ankle's miss, a step of at most 30 degrees)
    const miss = b => sub(legJoints(f, b).ankle, goal);
    for (let it = 0; it < 12; it++) {
      const r = miss(a); if (norm(r) < 1e-6) break;
      const jf = scale(sub(miss({ ...a, flex: a.flex + .5 }), r), 2), ja = scale(sub(miss({ ...a, abduct: a.abduct + .5 }), r), 2);
      const A = dot(jf, jf), B = dot(jf, ja), C = dot(ja, ja), u = -dot(jf, r), w = -dot(ja, r), det = A * C - B * B; if (Math.abs(det) < 1e-18) break;
      a.flex += clamp((u * C - B * w) / det, -30, 30); a.abduct += clamp((A * w - B * u) / det, -30, 30);
    }
    return clampLeg(a, f.a);
  }
  // The knee toward point t: the thigh turns to it about the hip; the rest is kept.
  toKnee(point) {
    const S = this.side, f = this.F[S], u = sub(point, f.hip), l = norm(u); if (l < 1e-6) return this.a[S];
    // the turn that lays the thigh's line along u: its two angles are those of the turn's swing
    const a = { ...this.a[S] }, R = f.R, s = f.s, d = scale(u, 1 / l);
    const th = Math.asin(clamp(d[0] / R.rho, -1, 1)) - R.beta, v = apply(about(Z, th, M1), R.u, V2);
    let phi = Math.atan2(d[2], d[1]) - Math.atan2(v[2], v[1]); if (phi > Math.PI) phi -= 2 * Math.PI; else if (phi <= -Math.PI) phi += 2 * Math.PI;
    a.abduct = s * th / deg; a.flex = -phi / deg;
    return this.advance(clampLeg(a, this.from));
  }
  // The led leg toward angles a (a slider's): inside the limits, and as far as the floor and the body allow.
  set(a) { if (a.pitch !== undefined) this.pitch = clamp(a.pitch, Math.min(LEG_LIMITS.pitch[0], this.from.pitch), Math.max(LEG_LIMITS.pitch[1], this.from.pitch)); return this.advance(clampLeg({ ...this.a[this.side], ...a }, this.from)); }
  // Both legs laid into P and the weight brought over the standing foot: as the led foot leaves the floor the standing
  // ankle moves (level, its sole as it lay) toward under the centre of the body, and an idle leg straightens to stand;
  // as the led foot comes back to the floor the standing leg goes back to how it stood. Returns whether it moved.
  settle(P) {
    this.lay(P);
    const S = this.side, O = this.other; if (!S) return false;
    // nothing stands: no weight to bring over a foot
    if (this.free) { this.still = true; return false; }
    const mid = [0, 0, 0], floor = Math.max(this.floor0, this.low(P, O, mid)), lift = smooth((this.low(P, S) - floor - DOWN) / LIFT), c = centre(P, this.rig.faces);
    const ex = c[0] - mid[0], ez = c[2] - mid[2], mx = lift * EASE * (ex - clamp(ex, -ZONE[0], ZONE[0])), mz = lift * EASE * (ez - clamp(ez, -ZONE[1], ZONE[1]));
    // the slide: on toward under the centre by how far the led foot is off the floor, back by what is left of that (a
    // foot held just off the floor leaves the standing leg part of the way; neither winds up)
    const { slide, base, idle } = this, was = this.a[O], back = (1 - lift) * EASE;
    let sx = mx - back * slide[0], sz = mz - back * slide[1]; const step = Math.hypot(sx, sz);
    if (step > SLIDE) { sx *= SLIDE / step; sz *= SLIDE / step; }
    slide[0] += sx; slide[1] += sz; if (Math.hypot(slide[0], slide[1]) < 1e-6) slide[0] = slide[1] = 0;
    let next = base; const solved = this.solved;
    if (idle ? lift > 0 : slide[0] || slide[1]) {
      // The angles are read from the ankle's place to hundredths of a degree: where it has not moved since they were
      // (a leg let go in the air and taken again, its weight already settled), they stay, or every such take would
      // turn the standing leg that much further.
      if (solved && Math.hypot(slide[0] - solved[0], slide[1] - solved[1]) < 1e-6 && (!idle || lift === solved[2])) next = was;
      else {
        next = this.standing(add(this.plant, [slide[0], 0, slide[1]]));
        if (idle) for (const key of LEG_KEYS) next[key] = base[key] + lift * (next[key] - base[key]);
        this.solved = [slide[0], slide[1], lift];
      }
    } else this.solved = null;
    let moved = LEG_KEYS.some(key => Math.abs(next[key] - was[key]) > 1e-6);
    if (moved) {
      const grid = this.standGrid, push = this.push;
      this.a[O] = next; this.lay(P); this.standGrid = surfaceGrid(P, this.standFaces, ALL, .03);
      // the standing leg does not come into the led one: it stays where it was
      if (!this.apart(this.a[S])) { this.a[O] = was; this.lay(P); this.standGrid = grid; slide[0] -= sx; slide[1] -= sz; this.solved = solved; moved = false; }
      this.push = push;
    }
    const stands = this.low(P, O); this.floor = Math.max(this.floor0, stands); this.lift = this.floorY - Math.min(stands, this.low(P, S));
    const at = this.J[O].toe, dx = at[0] - this.stood[0], dy = at[1] - this.stood[1];
    this.shift[0] = this.shift0[0] - (this.cos * dx - this.sin * dy); this.shift[1] = this.shift0[1] - (at[2] - this.stood[2]);
    this.still = !moved;
    return moved;
  }
  // the standing leg with its ankle at t and its foot turned as it was put (an idle leg's: flat)
  standing(t) {
    const O = this.other, f = this.F[O], a = this.ankleAngles(O, t, this.seed ?? this.a[O]);
    // the foot as it stood: its turn from the shin as posed now
    const J = legJoints(f, a); footAngles(f.s, mul(tr(J.Rs, M1), this.foot, M2), a);
    return clampLeg(a, f.a);
  }
  // the led leg's joints as they are now (the body's frame)
  joints() { const S = this.side, J = this.J[S]; return { hip: this.F[S].hip.slice(), knee: J.knee.slice(), ankle: J.ankle.slice(), toe: J.toe.slice() }; }
  pose() {
    const S = this.side, O = this.other, out = { L: { ...this.put.L }, R: { ...this.put.R }, shift: this.shift.slice(), stand: this.stand };
    if (S) { out[S] = { ...this.a[S] }; out.stand = LEG_KEYS.some(k => this.a[O][k] !== this.base[k]) ? { side: O, a: { ...this.a[O] } } : null; }
    if (S ? this.free : this.hang !== null) out.lift = S ? this.lift : this.hang;
    return out;
  }
}
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a, k) => [a[0] * k, a[1] * k, a[2] * k], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = a => Math.hypot(a[0], a[1], a[2]), dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]), unit = a => scale(a, 1 / (norm(a) || 1));
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
