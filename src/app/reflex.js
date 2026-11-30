// The standing body's reflex to being pulled: pull → excitation → damped spring state.
// Pure state, no scene access. figure.js reports what the hand pulls on every fixed step and consumes the
// output (today the whole-body sway added to its body motion; later also the weights of a posture blend).
//
// Body-local axes: +x is the figure's left, +y up, +z forward (out of the chest).
//
// Input, each step something is held (pull(); a step without one relaxes):
//   at        grip point (m), body-local
//   dir       unit pull direction, body-local
//   tension   0..1, how hard the held material pulls back (0 slack, 1 about to tear)
// State:
//   left / right   one per side of the body, chosen by the sign of at.x:
//     excite  0..1   muscle tone answering the pull on that side. Rises over ~0.12 s; collapses in ~0.05 s
//                    when the pull goes (let go, torn, unhooked), which is what makes the body spring back.
//     dir     unit   smoothed pull direction on that side (body-local); kept while excite decays.
//     at      m      smoothed grip point on that side (body-local).
//     load    spring excite passed through the body spring: ≈ 0..1, overshoots ~20 % on a sudden release.
//                    Unused for now: the blend weight for a local posture reaction (knee, hip, trunk).
//   sway      springs {x, z}: how far the hips are carried toward the pull (m), body-local; |target| ≤ REACH.
//             figure.js turns it into a lean about the feet (≈ 0.8° at REACH), so nothing slides on the floor.
//   twist     spring: extra yaw (rad) from the pull's moment about the vertical axis; |target| ≤ TWIST.
//   A spring is { v: value, w: velocity } with v'' = K (target − v) − C v': 1.4 Hz, damping ratio 0.45.
// enabled = false relaxes everything to rest (the checks that must measure a still body use it).
export const REACH = .012, TWIST = .035;
const K = 77, C = 7.9, RISE = .12, FALL = .05, AIM = .05, ARM = .15;

const spring = () => ({ v: 0, w: 0 });
const vec = () => ({ x: 0, y: 0, z: 0 });
const side = () => ({ excite: 0, dir: vec(), at: vec(), load: spring(), held: null });

export class Reflex {
  constructor() { this.enabled = true; this.reset(); }
  reset() {
    this.left = side(); this.right = side();
    this.sway = { x: spring(), z: spring() }; this.twist = spring();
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
  }
  // Whether the reflex is still moving the body (the tissue and garment must stay awake for it).
  get moving() { return Math.abs(this.sway.x.w) + Math.abs(this.sway.z.w) + ARM * Math.abs(this.twist.w) > 1e-3; }
}
// One semi-implicit Euler step of a spring toward target.
function move(s, target, dt) { s.w += (K * (target - s.v) - C * s.w) * dt; s.v += s.w * dt; }
