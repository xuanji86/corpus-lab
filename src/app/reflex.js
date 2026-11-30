// The standing body's reflex to being pulled: pull → excitation → damped spring state → posture.
// Pure state, no scene access. figure.js reports what the hand pulls on every fixed step and consumes the
// output: the posture below (a whole-body lean and shift, and the weights of the pull reaction poses).
//
// Body-local axes: +x is the figure's left, +y up, +z forward (out of the chest).
//
// Input, each step something is held (pull(); a step without one relaxes):
//   at        grip point (m), body-local
//   dir       unit pull direction, body-local
//   tension   0..1, how hard the held material pulls back (0 slack, 1 about to tear)
// hipY: the height of the hip joints (m, body-local); grips are judged lower or upper body against it.
// State:
//   left / right   one per side of the body, chosen by the sign of at.x:
//     excite  0..1   muscle tone answering the pull on that side. Rises over ~0.12 s; collapses in ~0.05 s
//                    when the pull goes (let go, torn, unhooked), which is what makes the body spring back.
//     dir     unit   smoothed pull direction on that side (body-local); kept while excite decays.
//     at      m      smoothed grip point on that side (body-local).
//     load    spring excite passed through the body spring: ≈ 0..1, overshoots ~20 % on a sudden release.
//   sway      springs {x, z}: how far the hips are carried toward the pull (m), body-local; |target| ≤ REACH.
//   twist     spring: extra yaw (rad) from the pull's moment about the vertical axis; |target| ≤ TWIST.
//   A spring is { v: value, w: velocity } with v'' = K (target − v) − C v': 1.4 Hz, damping ratio 0.45.
//   Settled at rest, every value is exactly zero again.
// Output, posture (recomputed each step from the state above; all zero when idle):
//   left, right    weight of that side's pull reaction (knee and hip give, pelvis drops on that side):
//                  load × how low the grip is (a thigh or cuff grip fully, the waistband about 0.6,
//                  the bra or the breast not at all); ≥ 0: on the rebound the knee straightens and the
//                  springing back past rest shows in the pitch, shift and twist (the feet stay planted).
//   roll, pitch    lean of the pelvis and trunk about the hips (rad; roll about +z, pitch about +x).
//                  A lower-body pull rolls the trunk away from the pulled side (≥ 0 like the pose
//                  weight: a sideways roll raises one hip, and only the pulled leg is bent to allow it)
//                  and pitches it against the pull; an upper-body pull pitches it toward the pull.
//   twist          yaw (rad), = twist.v
//   shift {x, z}   the hips carried toward the pull (m), = sway
// enabled = false relaxes everything to rest (the checks that must measure a still body use it).
export const REACH = .012, TWIST = .035, COUNTER = .021, TOWARD = .04, BACK = .012;
const K = 77, C = 7.9, RISE = .12, FALL = .05, AIM = .05, ARM = .15;

const spring = () => ({ v: 0, w: 0 });
const vec = () => ({ x: 0, y: 0, z: 0 });
const side = () => ({ excite: 0, dir: vec(), at: vec(), load: spring(), held: null });
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

export class Reflex {
  constructor() { this.enabled = true; this.hipY = 0; this.reset(); }
  reset() {
    this.left = side(); this.right = side();
    this.sway = { x: spring(), z: spring() }; this.twist = spring();
    this.posture = { left: 0, right: 0, roll: 0, pitch: 0, twist: 0, shift: { x: 0, z: 0 } };
  }
  // What the hand holds during the coming step.
  pull(at, dir, tension) {
    const s = at.x >= 0 ? this.left : this.right;
    if (!s.held || tension > s.held.tension) s.held = { at, dir, tension: Math.min(1, Math.max(0, tension)) };
  }
  step(dt) {
    let x = 0, z = 0, yaw = 0;
    const aim = 1 - Math.exp(-dt / AIM);
    for (const s of [this.left, this.right]) {
      const held = this.enabled ? s.held : null, goal = held ? held.tension : 0;
      if (held) for (const c of ['x', 'y', 'z']) { s.dir[c] += (held.dir[c] - s.dir[c]) * aim; s.at[c] += (held.at[c] - s.at[c]) * aim; }
      s.held = null;
      s.excite += (goal - s.excite) * (1 - Math.exp(-dt / (goal > s.excite ? RISE : FALL)));
      if (s.excite < 1e-5) s.excite = 0;
      x += s.excite * s.dir.x; z += s.excite * s.dir.z;
      // moment of a unit pull at the grip about the vertical axis, against a hip-width arm
      yaw += s.excite * (s.at.z * s.dir.x - s.at.x * s.dir.z) / ARM;
      move(s.load, s.excite, dt);
    }
    const cap = Math.min(1, 1 / (Math.hypot(x, z) || 1));
    move(this.sway.x, REACH * x * cap, dt); move(this.sway.z, REACH * z * cap, dt);
    move(this.twist, TWIST * Math.max(-1, Math.min(1, yaw)), dt);
    this.pose();
  }
  pose() {
    const p = this.posture, hip = this.hipY;
    p.roll = p.pitch = 0;
    for (const [s, sign] of [[this.left, 1], [this.right, -1]]) {
      const load = s.load.v, y = s.at.y;
      // 1 at and below the waistband, 0 at the bra; a grip low on the leg bends the knee most
      const low = 1 - smooth(hip + .03, hip + .16, y), knee = low * (.6 + .4 * smooth(hip - .02, hip - .22, y));
      p[sign > 0 ? 'left' : 'right'] = Math.max(0, load * knee);
      p.roll += sign * COUNTER * low * Math.max(0, load);
      p.pitch += load * s.dir.z * (TOWARD * (1 - low) - BACK * low);
    }
    p.twist = this.twist.v; p.shift.x = this.sway.x.v; p.shift.z = this.sway.z.v;
  }
  // Whether the reflex is still moving the body (the tissue and garment must stay awake for it).
  get moving() {
    return Math.abs(this.sway.x.w) + Math.abs(this.sway.z.w) + ARM * Math.abs(this.twist.w) + .1 * (Math.abs(this.left.load.w) + Math.abs(this.right.load.w)) > 1e-3;
  }
  // Exactly at rest: no posture to draw.
  get idle() {
    const p = this.posture;
    return !(p.left || p.right || p.roll || p.pitch || p.twist || p.shift.x || p.shift.z);
  }
}
// One semi-implicit Euler step of a spring toward target. A spring that has settled on a zero target
// stops exactly at zero, so nothing drifts after the body comes to rest.
function move(s, target, dt) {
  s.w += (K * (target - s.v) - C * s.w) * dt; s.v += s.w * dt;
  if (target === 0 && Math.abs(s.v) < 1e-7 && Math.abs(s.w) < 1e-6) s.v = s.w = 0;
}
