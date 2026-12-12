// Reaching with one arm: the arm's angles (src/pose.js: ARM_KEYS) that bring its wrist, or its elbow, toward a point,
// inside JOINT_LIMITS, stopping short of the body. No DOM: the page drags an arm with it (src/app/figure.js), the checks
// run it (tools/check-arm-drag.mjs). Points are in the drawn body's frame (the frame of the chest; src/human.js: withArms
// lays the posed arm there, a longer leg's uniform drop below the posing body).
//   const reach = new Reach(rig, style, drawn, side, start)   // a drag's start: the arm at angles `start`
//   reach.toWrist(point) / reach.toElbow(point)              // the angles of this step (reach.state), as near the point
//                                                             // as the limits and the body allow
import { JOINT_LIMITS, ARM_KEYS, FINGER_KEYS, armEntries, poseArm, armBody, limitArm, withinLimits } from './pose.js';
export { withinLimits };
import { surfaceGrid, nearestOn } from './surface.js';
import { restOf, styleOf, armAnglesOf } from './human.js';

const deg = Math.PI / 180, OUT = 1e4, smooth =t => { t = Math.min(1, Math.max(0, t)); return t * t * (3 - 2 * t); };
// lazy: the forearm, the hand, the elbow and the lower two thirds of the upper arm keep GAP off the body's level-0 cage (the
// trunk, the legs and the other arm, as they stand when the drag starts; the breasts at rest: an arm does not push them)
// where they start further off, and never come nearer where they start nearer. Held back there, the wrist slides along
// the body if moving off it gets it nearer the pointer, else stops. Every second such vertex plus every fingertip is tried.
export const GAP = .007;
// lazy: a joint moves at most STEP in one step (a pointer step of a frame); a faster pointer is followed over a few steps
export const STEP = .02;
// The wrist relaxes as the arm rises: pronate and curl go from the hanging hand's (0, 0, at off 11) to a raised arm's (the
// preset given as `raised`, at its off), smoothly, and back toward the hanging hand's as the elbow bends (none of it at
// 90°: a bent arm holds its hand in line with the forearm, which a raised arm's turned and bent wrist would let droop);
// as changes from where the drag started (a hand posed otherwise keeps its difference).
export const relaxed = (a, raised) => smooth((a.off - 11) / (raised.off - 11)) * (1 - smooth(a.bend / 90));
// A nearest point (src/surface.js: nearestOn's out) the point is inside of: behind the surface, mostly along its normal (not
// beside the edge of a surface left open, where the shoulders' own skin is cut out of it).
export const inside = hit => hit[1] < -.5 * hit[0];
const NEAR = .015, FINE = .002, TIGHT = 2e-5, AROUND = .03, all = () => true;

export class Reach {
  // rig: H.armRig(); style: the body the arms are posed on (its base0); drawn: the body as drawn (H) and `drop` (y) from the
  // posing body to it; side: 'L' or 'R'; start: the arm's angles as drawn now; raised: a raised arm's angles (the wrist
  // relaxes toward its pronate and curl: the vee preset).
  constructor(rig, style, drawn, drop, side, start, raised) {
    const s = side === 'L' ? 1 : -1, B = armBody(rig, style.base0), R = B.R;
    Object.assign(this, { rig, style, side, s, R, drop, raised, state: { ...start }, start: { ...start }, Q: R.slice(), frame: new Float64Array(9), entries: armEntries(side, start) });
    const carry = b => rig.carry(b + '.' + side), up = carry('upperarm01'), fore = carry('lowerarm01');
    const joints = new Set(); for (const [name, pts] of rig.joints) if (name.endsWith('.' + side + '____head') || name.endsWith('.' + side + '____tail')) for (const p of pts) if (p >= rig.n0) joints.add(p);
    this.jointList = Uint32Array.from(joints);
    this.J = { shoulder: 'upperarm01.' + side + '____head', elbow: 'lowerarm01.' + side + '____head', wrist: 'wrist.' + side + '____head' };
    const S = this.joint(R, 'shoulder'), E = this.joint(R, 'elbow'), axis = sub(E, S), la = norm(axis);
    // the probes: vertices wholly on this arm, below the upper third of the upper arm
    const probes = [], tips = FINGER_KEYS.map(key => rig[side][key]?.[0].w).filter(Boolean);
    for (let i = 0, k = 0; i < rig.n0; i++) {
      if (!(up[i] >= .9) || s * R[3 * i] <= 0) continue;
      const along = ((R[3 * i] - S[0]) * axis[0] + (R[3 * i + 1] - S[1]) * axis[1] + (R[3 * i + 2] - S[2]) * axis[2]) / (la * la);
      if (fore[i] < .5 && along < 1 / 3) continue;
      if (k++ % 2 && !tips.some(w => w[i] > .6)) continue;
      probes.push(i);
    }
    this.probes = Uint32Array.from(probes); this.probeList = Uint32Array.from([...joints, ...probes]);
    // the body round it, as drawn: the trunk, the legs and the other arm, without the shoulders' smoothed skin (it moves
    // with the arm; under the arm it folds into the armpit, where a probe reads as inside the trunk)
    const X = drawn.base0, arm0 = drawn.arm0, own = new Uint8Array(rig.n0); for (const v of rig.shoulders.region) own[v] = 1;
    this.grid = surfaceGrid(X, rig.faces, v => !own[v] && (arm0[v] < .05 || s * X[3 * v] < 0), .03);
    this.hit = new Float64Array(5);
    // the elbow's bend against the shoulder-to-wrist distance (the bend alone: the rest of the arm turns about the shoulder)
    const B_ = JOINT_LIMITS.lowerarm01.bend, table = [];
    for (let b = B_[0]; b <= B_[1] + 1e-9; b += 2) {
      this.pose({ ...start, off: 11, fwd: 0, roll: 0, bend: b }, this.jointList);
      const w = this.joint(this.Q, 'wrist'), e = this.joint(this.Q, 'elbow'), sh = this.joint(this.Q, 'shoulder');
      table.push([b, norm(sub(w, sh)), norm(sub(w, e))]);
    }
    this.table = table; this.upperLength = la;
    this.normals = new Float64Array(3 * probes.length);
    this.pose(start, this.probeList); this.gap0 = this.distances(new Float64Array(probes.length)); this.gap = new Float64Array(probes.length);
    this.readJoints(); this.swivel = null;
  }
  // a joint's position in P, in this side's frame (the right arm's mirrored onto the left)
  joint(P, which) { const p = this.rig.point(P, this.J[which] ?? which, new Float64Array(3)); p[0] *= this.s; return p; }
  // Q: the arm at angles a, over the points in list
  pose(a, list) {
    const { Q, R, rig } = this;
    for (let k = 0; k < list.length; k++) { const o = 3 * list[k]; Q[o] = R[o]; Q[o + 1] = R[o + 1]; Q[o + 2] = R[o + 2]; }
    poseArm(Q, list, rig, this.side, armEntries(this.side, a, this.entries), this.frame);
  }
  // each probe's distance off the body (negative: inside it; Infinity: over 3 cm off), as drawn, into out; the body's
  // normal there into this.normals
  distances(out) {
    const { Q, probes, grid, hit, drop, normals } = this;
    for (let k = 0; k < probes.length; k++) {
      const o = 3 * probes[k];
      if (nearestOn(grid, Q[o], Q[o + 1] - drop, Q[o + 2], .03, hit, true)) { out[k] = inside(hit) ? -hit[0] : hit[0]; normals[3 * k] = hit[2]; normals[3 * k + 1] = hit[3]; normals[3 * k + 2] = hit[4]; }
      else out[k] = Infinity;
    }
    return out;
  }
  // May the arm be at angles a? (the limits, then contact: no probe nearer than GAP, or than it started.) Held back by
  // contact, this.push is how far, and which way, the most crowded probe would have to go to clear (this side's frame).
  allowed(a) {
    this.push = null;
    if (!withinLimits(a)) return false;
    this.pose(a, this.probeList);
    const g = this.distances(this.gap), g0 = this.gap0, N = this.normals; let worst = 0, k0 = -1;
    for (let k = 0; k < g.length; k++) { const v = Math.min(GAP, g0[k]) - 1e-5 - g[k]; if (v > worst) { worst = v; k0 = k; } }
    if (k0 < 0) return true;
    const d = worst + .002; this.push = [this.s * N[3 * k0] * d, N[3 * k0 + 1] * d, N[3 * k0 + 2] * d];
    return false;
  }
  // From the current angles toward a: no joint further than STEP (a hand that was held back catches up with the pointer
  // over a few steps), and as far along as allowed (to 1/64 of the way); else the current angles kept. this.capped: whether
  // STEP cut it short; this.held: whether the body held it back (this.push then says how).
  advance(a) {
    const at = t => Object.fromEntries(ARM_KEYS.map(k => [k, this.state[k] + t * (a[k] - this.state[k])]));
    const move = b => {
      this.pose(b, this.jointList);
      // Even with a fixed wrist, rotation sweeps a fingertip through a sizeable arc.
      let bend = 0;
      for (const key of FINGER_KEYS) bend = Math.max(bend, Math.abs((b[key] ?? 0) - (this.state[key] ?? 0)));
      return Math.max(.12 * deg * bend, dist(this.joint(this.Q, 'elbow'), this.elbowAt), dist(this.joint(this.Q, 'wrist'), this.wristAt),
        .16 * deg * Math.abs(b.curl - this.state.curl), .08 * deg * Math.abs(b.pronate - this.state.pronate));
    };
    let m = move(a);
    this.capped = m > STEP;
    // the joints do not move in proportion to the angles (an arm that swings round at a limit of its roll passes further
    // out than where it ends up): shrink the step until they move no further than STEP
    for (let t = 1, it = 0; m > STEP && it < 16; it++) { t *= it ? Math.min(.7, STEP / m) : STEP / m; m = move(at(t)); if (m <= STEP) a = at(t); }
    if (m > STEP) { this.held = false; this.push = null; return this.state; }
    this.held = !this.allowed(a);
    if (!this.held) return this.settle(a);
    const push = this.push;
    let lo = 0, hi = 1;
    for (let it = 0; it < 6; it++) { const m = (lo + hi) / 2; if (this.allowed(at(m))) lo = m; else hi = m; }
    this.push = push;
    return lo > 0 ? this.settle(at(lo)) : this.state;
  }
  // The arm swung out from the shoulder (off) as little as clears a part of the body that came to it: the level-0 faces
  // `faces` of points P (the drawn frame). From the start angles each time, whatever was asked before: the answer depends
  // on nothing but where the part is (to FINE°, TIGHT m). The start's own object when the arm is clear as it is.
  // near: the off found last time, for a part that has not moved far since: looked for from there first (the same answer,
  // in fewer tries). keep: the clearance every probe keeps off the part (m), whatever it started with; null: what a drag
  // keeps (slack).
  clear(P, faces, near = null, keep = null) {
    const body = this.grid, at = off => this.swung(off);
    let a = this.start;
    const grid = this.around(P, faces, a, 0, keep);
    if (!grid) return a;
    this.keep = keep;
    this.grid = grid;
    if (withinLimits(a) && this.slack(a, true) < 0) {
      let found = null;
      if (near !== null && near > a.off) {
        // from `near`: the clearance of the probe nearest brought to nothing, by how fast it grows as the arm swings out
        this.grid = this.around(P, faces, at(near), AROUND);
        for (let th = near, it = 0; it < 8 && th > a.off && Math.abs(th - near) < 2; it++) {
          const b = at(th), s = this.slack(b), k = this.worst;
          if (s === Infinity) break;
          if (Math.abs(s) < TIGHT) { found = b; break; }
          const rate = (this.slack(at(th + .05), false, k) - s) / .05;
          if (!(rate > 1e-5)) break;
          th -= Math.max(-1, Math.min(1, s / rate));
        }
      }
      if (!found) {
        // lazy: looked for every 3° up to 90° further out; an arm that is not clear by then stays swung out that far
        this.grid = surfaceGrid(P, faces, all, NEAR);
        let lo = a.off, hi = lo;
        for (let n = 0; n < 30; n++) { hi += 3; if (this.slack(at(hi), true) >= 0) break; lo = hi; }
        while (hi - lo > FINE) { const m = (lo + hi) / 2; if (this.slack(at(m), true) >= 0) hi = m; else lo = m; }
        found = at(hi);
      }
      a = found;
    }
    if (a === this.start && this.parked) {
      const previous = this.clearParts.get(faces);
      previous.keep = keep;
      previous.points.set(P);
    }
    this.grid = body; this.keep = null;
    return a;
  }
  // the start angles, swung out from the shoulder to `off`
  swung(off) { return limitArm({ ...this.start, off }, 'off'); }
  // During a leg drag the requested arm posture stays the same. Keep those probes apart from the
  // trial poses so testing the thigh and flank doesn't have to pose each arm four times per step.
  probesAt(a) {
    if (a === this.start && this.parked) return this.parked;
    this.pose(a, this.probeList);
    return this.Q;
  }
  // the grid of those of `faces` within NEAR + more of where the probes are at angles a
  around(P, faces, a, more, keep) {
    const Q = this.probesAt(a), { probes, drop } = this, r = NEAR + more, lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let k = 0; k < probes.length; k++) for (let o = 3 * probes[k], c = 0; c < 3; c++) { const x = Q[o + c] - (c === 1 ? drop : 0); if (x < lo[c]) lo[c] = x; if (x > hi[c]) hi[c] = x; }
    const by = f => { for (let c = 0; c < 3; c++) { let l = Infinity, h = -Infinity; for (let q = 0; q < f.length; q++) { const x = P[3 * f[q] + c]; if (x < l) l = x; if (x > h) h = x; } if (l > hi[c] + r || h < lo[c] - r) return false; } return true; };
    const near = faces.filter(by);
    // The same thigh can bend at the knee without moving the patch nearest
    // the resting hand. Reuse a clear result only for those exact faces and
    // positions. A new entering face invalidates it even on an in-place drag.
    if (a === this.start && this.parked) {
      const cache = this.clearParts ??= new WeakMap();
      let prior = cache.get(faces);
      if (!prior) cache.set(faces, prior = {points: new P.constructor(P.length)});
      if (prior.keep === keep && prior.near?.length === near.length && near.every((face,i) =>
        face === prior.near[i] && face.every(v => {
          const j=3*v, p=prior.points;
          return p[j]===P[j] && p[j+1]===P[j+1] && p[j+2]===P[j+2];
        }))) return null;
      prior.near = near;
      prior.keep = undefined;
    }
    return surfaceGrid(P, near, all, NEAR);
  }
  // The least clearance left at angles a (m): over the probes within NEAR of the grid, a probe's distance off it (negative
  // inside) less what it must keep (allowed's contact test; NEAR is more than the probes lie apart, so an arm that passes
  // through the surface has one that reads it). Infinity when none is near. this.worst: that probe. first: stop at the
  // first probe with none left; only: that probe alone.
  slack(a, first = false, only = -1) {
    const { probes, grid, hit, drop, gap0 } = this;
    if (!grid.tris.length) return Infinity;
    const Q = only < 0 ? this.probesAt(a) : this.Q;
    if (only >= 0) { const one = this.one ??= Uint32Array.from([...this.jointList, 0]); one[one.length - 1] = probes[only]; this.pose(a, one); }
    let least = Infinity; this.worst = -1;
    for (let k = only < 0 ? 0 : only, n = only < 0 ? probes.length : only + 1; k < n; k++) {
      const o = 3 * probes[k];
      if (!nearestOn(grid, Q[o], Q[o + 1] - drop, Q[o + 2], NEAR, hit, true)) continue;
      const left = (inside(hit) ? -hit[0] : hit[0]) - ((this.keep ?? Math.min(GAP, gap0[k])) - 1e-5);
      if (left < least) { least = left; this.worst = k; if (first && left < 0) break; }
    }
    return least;
  }
  // Raising the arm carries the shoulder with the collarbone. Solve from its accepted position, never
  // from the last trial pose (a rejected wrist solution also overwrites Q).
  readJoints() {
    this.shoulderAt = this.joint(this.Q, 'shoulder');
    this.elbowAt = this.joint(this.Q, 'elbow'); this.wristAt = this.joint(this.Q, 'wrist');
  }
  settle(a) { this.state = a; this.pose(a, this.jointList); this.readJoints(); return a; }
  // the wrist relaxed for the upper arm at a.off and the elbow at a.bend, from the start (inside the limits: the curl gives
  // way to the wrist's spread, which only the user sets)
  relax(a) {
    const { raised, start } = this, k = relaxed(a, raised) - relaxed(start, raised);
    a.pronate = start.pronate + raised.pronate * k; a.curl = start.curl + raised.curl * k;
    const o = limitArm(a, 'spread'); a.pronate = o.pronate; a.curl = o.curl;
    return a;
  }
  // the upper arm along unit u (this side's frame)
  static aim(a, u) { a.off = Math.acos(Math.max(-1, Math.min(1, -u[1]))) / deg; a.fwd = Math.atan2(u[2], u[0]) / deg; return a; }
  // The wrist toward point t (drawn frame): the elbow bends to the distance, swings as little as it can about the
  // shoulder-to-wrist line, the upper arm turns about its own line to put the wrist there.
  // Held back by the body, the wrist slides along it instead: toward the point moved off the body as far as kept it back,
  // whichever comes nearer the point.
  toWrist(point) {
    const S = this.shoulderAt, t = [this.s * point[0], point[1] + this.drop, point[2]], from = this.state;
    const best = this.wristAngles(S, t); if (!best) return this.state;
    const first = this.advance(best), push = this.held && this.push;
    if (!push) return first;
    const near = () => dist(this.wristAt, t), d1 = near();
    this.settle(from);
    const slid = this.wristAngles(S, add(t, push)), second = slid && this.advance(slid);
    if (second && near() < d1) return second;
    return this.settle(first);
  }
  wristAngles(S, t) {
    const { table } = this, toT = sub(t, S), D0 = norm(toT), n = scale(toT, 1 / (D0 || 1));
    const dmax = table[0][1], dmin = table[table.length - 1][1], D = Math.min(dmax, Math.max(dmin, D0));
    // the bend whose shoulder-to-wrist distance is D (the table falls as the elbow bends)
    let k = 0; while (k + 1 < table.length - 1 && table[k + 1][1] > D) k++;
    const [b0, d0, c0] = table[k], [b1, d1, c1] = table[k + 1], f = d0 === d1 ? 0 : (d0 - D) / (d0 - d1), bend = b0 + f * (b1 - b0), c = c0 + f * (c1 - c0);
    const a = this.upperLength, x = (a * a - c * c + D * D) / (2 * D), r = Math.sqrt(Math.max(0, a * a - x * x)), C = add(S, scale(n, x));
    // the swivel: toward where the elbow is, else where it last swung
    let w = sub(this.elbowAt, C); w = sub(w, scale(n, dot(w, n)));
    if (norm(w) < 1e-6 && this.swivel) { w = sub(this.swivel, scale(n, dot(this.swivel, n))); }
    if (norm(w) < 1e-9) w = cross(n, [0, 0, 1]);
    w = scale(w, 1 / norm(w)); const v = cross(n, w);
    const target = add(S, scale(n, D)), base = { ...this.state, bend };
    // The swivel round the shoulder-to-wrist line: inside the limits, the one that moves the elbow and turns the upper arm
    // least (a centimetre of the elbow weighs as 10° of roll: an arm near straight keeps its roll, a bent one its elbow);
    // every 6° within 48° of where the elbow is (the whole turn when none there is inside the limits), then to a tenth of a
    // degree about the best.
    const at = th => {
      const E = add(C, add(scale(w, r * Math.cos(th)), scale(v, r * Math.sin(th)))), u = sub(E, S), ax = scale(u, 1 / norm(u));
      const aa = this.relax(Reach.aim({ ...base }, ax)); aa.roll = 0; this.pose(aa, this.jointList);
      const W0 = this.joint(this.Q, 'wrist'), E0 = this.joint(this.Q, 'elbow');
      const p = sub(W0, E0), q = sub(target, E0), pp = sub(p, scale(ax, dot(p, ax))), qq = sub(q, scale(ax, dot(q, ax)));
      // a positive roll turns the left arm's lower part by -roll about the shoulder-to-elbow line (src/pose.js: poseEntry)
      let roll = -Math.atan2(dot(ax, cross(pp, qq)), dot(pp, qq)) / deg;
      while (roll - this.state.roll > 180) roll -= 360; while (roll - this.state.roll < -180) roll += 360;
      aa.roll = roll;
      // outside the limits: the nearest arm inside them, after every swivel that needs none brought in (OUT ahead)
      const lim = limitArm(aa, null, this.style), over = ARM_KEYS.reduce((t, k) => t + Math.abs(lim[k] - aa[k]), 0);
      return { aa: lim, E, cost: (over > 1e-9 ? OUT + over : 0) + dist(E, this.elbowAt) / .01 + Math.abs(roll - this.state.roll) / 10 };
    };
    let best = null;
    const scan = (from, to) => { for (let j = from; j <= to; j++) { const c = at(j * 6 * deg); if (!best || c.cost < best.cost) best = { ...c, th: j * 6 * deg }; } };
    scan(-8, 8); if (best.cost >= OUT) scan(9, 51);
    let lo = best.th - 6 * deg, hi = best.th + 6 * deg;
    for (let it = 0; it < 14; it++) { const m1 = hi - .618 * (hi - lo), m2 = lo + .618 * (hi - lo); if (at(m1).cost < at(m2).cost) hi = m2; else lo = m1; }
    const fine = at((lo + hi) / 2), pick = fine.cost <= best.cost ? fine : best;
    this.swivel = sub(pick.E, C);
    return pick.aa;
  }
  // The elbow toward point t: the upper arm turns to it about the shoulder; the bend and the roll are kept.
  toElbow(point) {
    const S = this.shoulderAt, t = [this.s * point[0], point[1] + this.drop, point[2]], u = sub(t, S), l = norm(u);
    if (l < 1e-6) return this.state;
    // (the upper arm turns about its own line as far as the limits make it at the new height: a shoulder turns out as it rises)
    return this.advance(limitArm(this.relax(Reach.aim({ ...this.state }, scale(u, 1 / l))), null, this.style));
  }
  // the joints as drawn now (drawn frame): {shoulder, elbow, wrist}
  joints() {
    this.pose(this.state, this.jointList);
    const out = {}; for (const k of ['shoulder', 'elbow', 'wrist']) { const p = this.joint(this.Q, k); out[k] = [this.s * p[0], p[1] - this.drop, p[2]]; }
    return out;
  }
}
// ---- an arm in a leg's or a flank's way ----
// A posed leg that comes to where an arm is (a thigh swung out under a hanging hand) leads that arm aside: swung out from
// the shoulder as little as clears the leg of its own side (Reach.clear), from the arm pose asked for (`arms`, as
// src/human.js withArms takes it). So does a flank grown to where the forearm hangs (the waist's sliders, src/human.js
// WAIST_KEYS; in the S-shaped stance the hip swings toward that hand as well): the arm keeps GAP off the trunk's
// skin between FLANK[0] over the hip joints and the line the chest keeps (FLANK[1] under the underbust), which every
// body without those sliders does as it hangs; a body that stands symmetric hangs both arms alike, as far out as the one
// that has to go further (the two arms' probes are not mirror images). stood: the body with its legs as the stance has them, the arms hanging;
// base0: its level 0 with the legs where they are now (a leg drag's, or the leg pose's: withLegPose). Returns each arm's
// angles ({L, R}) and `aside`: whether any was led aside; null for a body without the rigs.
// lazy: only the leg and the flank of the arm's own side, and only by swinging out; an arm does not hold a leg back
// (src/legs.js).
const FLANK = [.04, .07];
const asides = new WeakMap(); // stood → { key: the arms asked for, L, R: { reach, list, faces: the leg's level-0 vertices and faces, flank: the flank's faces, box: the arm's bounds as asked for, off, flankOff: the off each last led it to } }
export function armsAside(stood, base0, arms) {
  const X = restOf(stood), style = styleOf(X), rig = style.armRig?.(), legs = stood.legRig?.(), key = JSON.stringify(arms);
  if (!rig || !legs) return null;
  let Y = asides.get(stood);
  if (Y?.key !== key) {
    Y = { key };
    const L = X.landmarks, from = .5 * (L.leftHip.position[1] + L.rightHip.position[1]) + FLANK[0], to = L.leftUnderbust.position[1] - FLANK[1];
    for (const S of ['L', 'R']) {
      const list = legs[S].list, mask = new Uint8Array(stood.n0), beside = new Uint8Array(stood.n0), s = S === 'L' ? 1 : -1; for (const v of list) mask[v] = 1;
      for (let v = 0; v < stood.n0; v++) { const y = X.base0[3 * v + 1]; if (X.arm0[v] < .05 && s * X.base0[3 * v] > 0 && y > from && y < to) beside[v] = 1; }
      const reach = new Reach(rig, style, stood, X.legDrop ?? 0, S, limitArm(armAnglesOf(stood, arms, S)), stood.armPoses.vee.L), box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
      for (const v of reach.probes) for (let c = 0; c < 3; c++) { const x = reach.Q[3 * v + c] - (c === 1 ? reach.drop : 0); box[c] = Math.min(box[c], x - NEAR); box[c + 3] = Math.max(box[c + 3], x + NEAR); }
      reach.parked = reach.Q.slice();
      Y[S] = { reach, list, faces: rig.faces.filter(f => f.every(v => mask[v])), flank: rig.faces.filter(f => f.every(v => beside[v])), box, off: null, flankOff: null };
    }
    asides.set(stood, Y);
  }
  const out = { aside: false };
  for (const S of ['L', 'R']) {
    const y = Y[S], { reach, list, box } = y;
    // the leg's bounds: apart from the arm's as asked for, the arm is clear of it
    const leg = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (let k = 0; k < list.length; k++) for (let o = 3 * list[k], c = 0; c < 3; c++) { const x = base0[o + c]; if (x < leg[c]) leg[c] = x; if (x > leg[c + 3]) leg[c + 3] = x; }
    const far = [0, 1, 2].some(c => leg[c] > box[c + 3] || leg[c + 3] < box[c]);
    out[S] = far ? reach.start : reach.clear(base0, y.faces, y.off);
    y.off = out[S] === reach.start ? null : out[S].off;
    const round = reach.clear(base0, y.flank, y.flankOff, GAP);
    y.flankOff = round === reach.start ? null : round.off;
    if (round !== reach.start && !(out[S].off >= round.off)) out[S] = round;
    if (out[S] !== reach.start) out.aside = true;
  }
  if (base0 === stood.base0 && !stood.stance && (arms == null || arms === 'down') && out.L.off !== out.R.off) {
    const S = out.L.off < out.R.off ? 'L' : 'R'; out[S] = Y[S].reach.swung(Math.max(out.L.off, out.R.off));
  }
  return out;
}
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a, k) => [a[0] * k, a[1] * k, a[2] * k], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = a => Math.hypot(a[0], a[1], a[2]), dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]), cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
