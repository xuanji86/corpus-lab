// Joint rotations of a skinned body: the one implementation of every pose entry. The build poses the MakeHuman donor
// with it (tools/body-pose.mjs: poseVertices); the page poses an arm on the body's own level-0 vertices with it
// (posedArm, below), every frame if need be, so the page's path allocates nothing once set up.
// A pose is an ordered list of joint rotations. Each entry names one bone and turns everything that bone carries (its
// weighted subtree) about the bone's head:
//   {bone, axis:[x,y,z], angle}  degrees about an axis given in the parent's frame
//                                (the bind frame, carried along by every ancestor rotation)
//   {bone, aim:[x,y,z]}          shortest turn that points head->tail along a world direction
//                                (with to:'otherBone', head->that bone's head instead)
//   {bone, twist}                degrees about the bone's own head->tail axis (right hand); not on the forearm
//                                or the wrist (it throws there)
//   {bone:'lowerarm01.L', pronate}  the forearm's rotation, degrees (positive pronates, on either side) about the
//                                elbow->wrist line: none of it at the elbow, all of it at the wrist and the hand,
//                                rising evenly along the forearm. The wrist takes no turn about that line.
//   {bone:'upperarm01.L', roll}  the upper arm's rotation about the shoulder->elbow line, degrees (positive turns it
//                                outward, on either side), spread along the upper arm the same way: none of it at the
//                                shoulder, all of it at the elbow and below.
//   {bone, bend}                 degrees of flexion in the bone's MakeHuman rotation plane
//                                (knee, elbow: positive flexes; e.g. {bone:'lowerleg01.L',bend:25}); with
//                                plane:[joint, joint, joint], in that plane (its normal the same way round)
//   {bone, curl} / {bone, spread} finger flexion toward the palm / abduction in the palm plane (on the wrist: the hand
//                                turned on MakeHuman's weights, as the build's stance turns it)
//   {bone:'wrist.L', flex} / {bone:'wrist.L', deviate}  the wrist bent as curl / spread turn the hand, spread along the
//                                wrist (bendAlong): the arm's curl and spread
//   {bone, ..., extra:{bone:s}}  also move the weights of other bones, scaled by s
//   {bone, ..., about:'otherBone'} turn about that bone's head instead of this one's
// Entries for one bone apply in list order. '.L' bones are on +x.
// A rig: {bones: {name: {head, tail, rotation_plane, parent}} (joint names), planes: {name: [joint, joint, joint]},
//   carry(bone): per point, the share (0..1) that turns with the bone and everything below it,
//   point(P, joint, out): out = the joint's position in P, W, total (extra only: the authored weights and their sums)}.
// P: points, flat [x, y, z, ...] (Float64Array), turned in place; list: the points that may move (every point if null).
const deg = Math.PI / 180;
const clamp01 = x => Math.min(1, Math.max(0, x));
// scratch: the page poses every frame
const A = new Float64Array(3), B = new Float64Array(3), C = new Float64Array(3), D = new Float64Array(3), E = new Float64Array(3);
const AXIS = new Float64Array(3), PIVOT = new Float64Array(3), M = new Float64Array(9), F = new Float64Array(9);
let shareBuf = new Float32Array(0);
const setSub = (o, a, b) => { o[0] = a[0] - b[0]; o[1] = a[1] - b[1]; o[2] = a[2] - b[2]; return o; };
const setCross = (o, a, b) => { const x = a[1] * b[2] - a[2] * b[1], y = a[2] * b[0] - a[0] * b[2], z = a[0] * b[1] - a[1] * b[0]; o[0] = x; o[1] = y; o[2] = z; return o; };
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const setUnit = (o, a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; o[0] = a[0] / l; o[1] = a[1] / l; o[2] = a[2] / l; return o; };
export const IDENTITY = () => Float64Array.of(1, 0, 0, 0, 1, 0, 0, 0, 1);

// Every point in `list` (all when null) turned by ang * w[i] radians about `axis` (unit) through `pivot`.
export function turn(P, list, pivot, axis, ang, w) {
  if (Math.abs(ang) < 1e-12) return;
  const n = list ? list.length : P.length / 3, x0 = axis[0], x1 = axis[1], x2 = axis[2], p0 = pivot[0], p1 = pivot[1], p2 = pivot[2];
  const cos = Math.cos(ang), sin = Math.sin(ang);
  for (let k = 0; k < n; k++) {
    const i = list ? list[k] : k, a = ang * w[i]; if (!a) continue;
    const o = 3 * i, v0 = P[o] - p0, v1 = P[o + 1] - p1, v2 = P[o + 2] - p2, c = a === ang ? cos : Math.cos(a), s = a === ang ? sin : Math.sin(a);
    const k0 = x1 * v2 - x2 * v1, k1 = x2 * v0 - x0 * v2, k2 = x0 * v1 - x1 * v0, kd = (x0 * v0 + x1 * v1 + x2 * v2) * (1 - c);
    P[o] = p0 + v0 * c + k0 * s + x0 * kd; P[o + 1] = p1 + v1 * c + k1 * s + x1 * kd; P[o + 2] = p2 + v2 * c + k2 * s + x2 * kd;
  }
}

// The wrist bent `ang` radians about unit axis k (square to unit a, the forearm's line, through the wrist O) evenly over
// WRIST_BEND along a, `before` the wrist to `after` it (fractions of the forearm's length `fore`: the build poses in
// decimetres, the page in metres): a line along a keeps its length and curves to an arc, and the skin past the span turns
// as a whole, as the hand turns by `ang` about k. The line is shifted off the wrist's middle toward the outside of the
// bend by `shift` (WRIST_BEND.flex / deviate: [extension or radial, flexion or ulnar], the same fractions), which moves
// strain between the outside's stretch and the inside's squeeze; tuned for the widest bend each way that keeps the skin
// inside SKIN. Each point of `list` moves by its share w[i] (the forearm's and the hand's: none elsewhere). MakeHuman's weights hand the skin from the forearm to the hand
// within a few millimetres, so a hand turned on them folds the wrist at once (tools/check-wrist.mjs shows both).
// The original forearm fractions are lower bounds. A longer wrist spreads
// the bend farther into the hand, keeping the elbow end of the arc fixed.
export const WRIST_BEND = { before: .2, after: .2, flex: [.04, .01], deviate: [.02, .02] };
const BENT = {}, Q3 = new Float64Array(3), N3 = new Float64Array(3);
function bendAlong(P, list, w, O, a, k, ang, fore, shift, wrist) {
  if (Math.abs(ang) < 1e-9) return;
  const before = WRIST_BEND.before * fore;
  shift *= fore;
  const L = before + Math.max(WRIST_BEND.after * fore, 1.5*wrist), rho = L / ang, sg = Math.sign(ang);
  setCross(N3, k, a); // the way the line bends
  // the arc's centre: rho off the shifted line's start (rho takes the bend's sign)
  for (let c = 0; c < 3; c++) Q3[c] = O[c] - before * a[c] - sg * shift * N3[c] + rho * N3[c];
  const n = list ? list.length : P.length / 3, k0 = k[0], k1 = k[1], k2 = k[2];
  for (let j = 0; j < n; j++) {
    const i = list ? list[j] : j, wi = w[i]; if (!wi) continue;
    const o = 3 * i, s = (P[o] - O[0]) * a[0] + (P[o + 1] - O[1]) * a[1] + (P[o + 2] - O[2]) * a[2] + before;
    if (s <= 0) continue;
    const u = Math.min(L, s), phi = ang * u / L, cs = Math.cos(phi), sn = Math.sin(phi);
    // back along the line by u, then about k through the centre by phi
    const v0 = P[o] - u * a[0] - Q3[0], v1 = P[o + 1] - u * a[1] - Q3[1], v2 = P[o + 2] - u * a[2] - Q3[2];
    const c0 = k1 * v2 - k2 * v1, c1 = k2 * v0 - k0 * v2, c2 = k0 * v1 - k1 * v0, kd = (k0 * v0 + k1 * v1 + k2 * v2) * (1 - cs);
    P[o] += wi * (Q3[0] + v0 * cs + c0 * sn + k0 * kd - P[o]);
    P[o + 1] += wi * (Q3[1] + v1 * cs + c1 * sn + k1 * kd - P[o + 1]);
    P[o + 2] += wi * (Q3[2] + v2 * cs + c2 * sn + k2 * kd - P[o + 2]);
  }
}

const WRIST = { L: 'wrist.L', R: 'wrist.R' };
// head->tail (or head->`to`'s head) of bone b, as it lies now, into `out`
function along(P, rig, b, e, out) { rig.point(P, e.to ? rig.bones[e.to].head : b.tail, E); rig.point(P, b.head, D); return setUnit(out, setSub(out, E, D)); }
// One entry on `bone`, whose head is at `head` (as the bone was reached): P turned, `frame` (row-major 3 × 3, the turn
// of the bind frame so far) turned with it.
export function poseEntry(P, list, rig, bone, e, head, frame) {
  const bones = rig.bones, b = bones[bone];
  let ang, w = null;
  if (e.pronate !== undefined || e.roll !== undefined) {
    const side = bone.endsWith('.R') ? 'R' : 'L', upper = e.roll !== undefined;
    if (upper ? !bone.startsWith('upperarm01.') : !bone.startsWith('lowerarm01.'))
      throw Error(`${bone}: ${upper ? 'roll turns the upper arm; write it on upperarm01' : 'pronate turns the forearm; write it on lowerarm01'}.${side}`);
    // from none at the bone's head to all of it at the next joint (the elbow, the wrist), linearly: the even ramp
    // shears the skin least (a smoothstep ramp shears its middle half as much again)
    rig.point(P, bones[(upper ? LOWER : WRIST)[side]].head, A); setSub(A, A, head);
    const length = Math.hypot(A[0], A[1], A[2]), c = rig.carry(bone), n = P.length / 3, m = list ? list.length : n;
    AXIS[0] = A[0] / length; AXIS[1] = A[1] / length; AXIS[2] = A[2] / length;
    ang = (side === 'L' ? 1 : -1) * (upper ? -e.roll : e.pronate) * deg;
    if (shareBuf.length < n) shareBuf = new Float32Array(n);
    w = shareBuf;
    for (let k = 0; k < m; k++) {
      const i = list ? list[k] : k;
      w[i] = c[i] ? c[i] * clamp01(((P[3 * i] - head[0]) * AXIS[0] + (P[3 * i + 1] - head[1]) * AXIS[1] + (P[3 * i + 2] - head[2]) * AXIS[2]) / length) : 0;
    }
  } else if (e.flex !== undefined || e.deviate !== undefined) {
    if (!bone.startsWith('wrist.')) throw Error(`${bone}: flex and deviate bend the wrist; write them on wrist${bone.slice(-2)}`);
    const [p, q, r] = rig.planes[b.rotation_plane];
    rig.point(P, p, A); rig.point(P, q, B); rig.point(P, r, C);
    setUnit(C, setCross(C, setSub(B, B, A), setSub(C, C, A))); // the palm's normal
    if (e.deviate !== undefined) { AXIS.set(C); ang = e.deviate * deg; }
    else { along(P, rig, b, e, A); setUnit(AXIS, setCross(AXIS, C, A)); ang = e.flex * deg; }
    // about an axis square to the forearm's line (elbow -> wrist), bent over WRIST_BEND along it
    rig.point(P, bones[LOWER[bone.slice(-1)]].head, B); setSub(A, head, B);
    const fore = Math.hypot(A[0], A[1], A[2]); setUnit(A, A);
    const d = dot(AXIS, A); AXIS[0] -= d * A[0]; AXIS[1] -= d * A[1]; AXIS[2] -= d * A[2]; setUnit(AXIS, AXIS);
    // (the anatomical way: a flex's sign is the mirror's on the right, as a curl's)
    const shift = e.flex !== undefined ? WRIST_BEND.flex[(bone.endsWith('.R') ? -ang : ang) < 0 ? 0 : 1] : WRIST_BEND.deviate[ang < 0 ? 0 : 1];
    rig.point(P,b.tail,E);
    const wrist=Math.hypot(E[0]-head[0],E[1]-head[1],E[2]-head[2]);
    bendAlong(P, list, rig.carry(LOWER[bone.slice(-1)]), head, A, AXIS, ang, fore, shift, wrist);
    w = BENT;
  } else if (e.aim) {
    along(P, rig, b, e, A); setUnit(B, e.aim); setCross(C, A, B);
    const l = Math.hypot(C[0], C[1], C[2]);
    if (l > 1e-9) { AXIS[0] = C[0] / l; AXIS[1] = C[1] / l; AXIS[2] = C[2] / l; } else { AXIS[0] = 0; AXIS[1] = 0; AXIS[2] = 1; }
    ang = Math.atan2(l, dot(A, B));
  } else if (e.twist !== undefined) {
    if (/^(lowerarm0[12]|wrist)\./.test(bone)) throw Error(`${bone}: no twist here. The forearm's rotation is written on the forearm, ` +
      `{bone:'lowerarm01${bone.slice(-2)}', pronate}, spread from the elbow to the wrist; the wrist takes no turn about the forearm's axis`);
    along(P, rig, b, e, AXIS); ang = e.twist * deg;
  } else if (e.bend !== undefined) {
    const [p, q, r] = e.plane ?? rig.planes[b.rotation_plane];
    rig.point(P, p, A); rig.point(P, q, B); rig.point(P, r, C);
    setUnit(AXIS, setCross(AXIS, setSub(B, B, A), setSub(C, C, A))); ang = -e.bend * deg; // MakeHuman's plane normals make flexion negative
    if (e.bend > 18 && bone.startsWith('lowerarm01.')) {
      // The flexor belly rises between its attachments, on the side toward the bending forearm.
      const side = bone.slice(-1), upper = UPPER[side], arm = rig.carry(upper);
      rig.point(P, bones[upper].head, A); setSub(B, head, A);
      const length = Math.sqrt(dot(B, B)), gain = (side === 'L' ? .012 : .013) * ease((e.bend - 18) / 86);
      setUnit(B, B); setUnit(C, setCross(C, B, AXIS));
      for (let k = 0, count = list ? list.length : arm.length; k < count; k++) {
        const i = list ? list[k] : k; if (arm[i] < .8) continue;
        const o = 3*i; D[0] = P[o] - A[0]; D[1] = P[o+1] - A[1]; D[2] = P[o+2] - A[2];
        const along = dot(B, D) / length, u = (along - .56) / .32;
        if (Math.abs(u) >= 1) continue;
        const bulge = length * gain * (1-u*u)**2 * ease(dot(C,D) / (.16 * length));
        P[o] += C[0] * bulge; P[o+1] += C[1] * bulge; P[o+2] += C[2] * bulge;
      }
    }
  } else if (e.curl !== undefined || e.spread !== undefined) {
    let wrist = bone; while (!wrist.startsWith('wrist.')) wrist = bones[wrist].parent;
    const [p, q, r] = rig.planes[bones[wrist].rotation_plane];
    rig.point(P, p, A); rig.point(P, q, B); rig.point(P, r, C);
    setUnit(C, setCross(C, setSub(B, B, A), setSub(C, C, A))); // the palm's normal
    if (e.spread !== undefined) { AXIS.set(C); ang = e.spread * deg; }
    else { along(P, rig, b, e, A); setUnit(AXIS, setCross(AXIS, C, A)); ang = e.curl * deg; }
  } else {
    const x = e.axis; AXIS[0] = frame[0] * x[0] + frame[1] * x[1] + frame[2] * x[2]; AXIS[1] = frame[3] * x[0] + frame[4] * x[1] + frame[5] * x[2];
    AXIS[2] = frame[6] * x[0] + frame[7] * x[1] + frame[8] * x[2]; setUnit(AXIS, AXIS); ang = e.angle * deg;
  }
  if (e.about) rig.point(P, bones[e.about].head, PIVOT); else PIVOT.set(head);
  if (!w) {
    w = rig.carry(bone);
    if (e.extra) { w = w.slice(); for (const [x, s] of Object.entries(e.extra)) for (const [i, v] of rig.W[x] ?? []) w[i] = Math.min(1, w[i] + s * v / rig.total[i]); }
  }
  if (w !== BENT) turn(P, list, PIVOT, AXIS, ang, w);
  // frame = rotation(AXIS, ang) · frame
  const c = Math.cos(ang), s = Math.sin(ang), t = 1 - c, x = AXIS[0], y = AXIS[1], z = AXIS[2];
  M[0] = t * x * x + c; M[1] = t * x * y - s * z; M[2] = t * x * z + s * y; M[3] = t * x * y + s * z; M[4] = t * y * y + c;
  M[5] = t * y * z - s * x; M[6] = t * x * z - s * y; M[7] = t * y * z + s * x; M[8] = t * z * z + c;
  for (let r = 0; r < 3; r++) for (let q = 0; q < 3; q++) F[3 * r + q] = M[3 * r] * frame[q] + M[3 * r + 1] * frame[3 + q] + M[3 * r + 2] * frame[6 + q];
  frame.set(F);
}

// ---- the arms -----------------------------------------------------------------------------------------------------
// An arm's angles (degrees), for either arm as for the left one (the right one is its mirror image), in the frame of
// the chest:
//   off, fwd    the upper arm (shoulder to elbow) `off` from straight down and turned forward about the vertical by `fwd`
//               (0: out to the side, 90: straight ahead, past 90: across the front; the hanging arm is off 11, fwd 0)
//   roll        the upper arm turned about its own line, outward (src: poseEntry roll), spread from the shoulder down
//   bend        the elbow's flexion beyond the hanging arm's, in the elbow's own plane (a hinge: it bends no other way)
//   swing       the forearm turned out at the elbow about the chest's front-back axis (a stance's hanging hand, carried
//               with the arm; held as it is while the arm is moved)
//   pronate, curl, spread   the forearm's rotation, the wrist's flexion and its abduction (curl flexes either hand,
//               spread turns it toward the little finger)
// JOINT_LIMITS bounds them. Fingertips open individually as the arm rises.
const FINGERS = { finger1: [-8,16], finger2: [-7,21], finger3: [-3,17], finger4: [-8,16], finger5: [-8,17] };
export const FINGER_KEYS = Object.keys(FINGERS);
export const ARM_KEYS = ['off', 'fwd', 'roll', 'bend', 'swing', 'pronate', 'curl', 'spread', ...FINGER_KEYS];
// the hanging arm's own angles (the build's stance hangs it so: tools/body-pose.mjs restPose)
export const HANGING = Object.freeze({ off: 11, fwd: 0, roll: 0, bend: 0, swing: 0, pronate: 0, curl: 0, spread: 0, ...Object.fromEntries(FINGER_KEYS.map(k=>[k,0])) });
// How far each angle may go (degrees). Each limit is the nearer of anatomy's and of what the skin takes, measured: the
// skin of the forearm and hand inside SKIN (tools/pose-metrics.mjs) on every body style, a few degrees short of where it
// first leaves it, the elbow not folding into itself (tools/check-wrist.mjs, tools/check-arm-limits.mjs sweep them and
// print where the skin gives out). The shoulder's limits are linked, as a shoulder's are (armRange, limitArm below):
//   off      to 150: MakeHuman's skinning crushes the shoulder past it (the page smooths it: mush)
//   fwd      -90 (straight back) to 135 (across the front), and no further behind the coronal plane than BEHIND allows
//            at that height
//   roll     the clinical rotation (axial, below) inside ROTATION at that height and in that plane
//   bend     to where the inside of the elbow starts folding into itself
//   pronate  anatomy's: the skin takes past 200 degrees (the rotation is spread along the forearm)
//   curl, spread  the skin's (the wrist bent along its length: bendAlong; anatomy allows some 80 / 70 and 20 / 30), and
//            together inside the ellipse through the four (a wrist circles, it does not reach a corner)
export const JOINT_LIMITS = { upperarm01: { off: [0, 150], fwd: [-90, 135] }, lowerarm01: { bend: [0, 120], pronate: [-90, 90] }, wrist: { curl: [-70, 72], spread: [-20, 30] } };
// The upper arm's angle behind the coronal plane at most, by its angle off straight down ([off, behind], linear between):
// some 50 hanging (the arm swung back), 35 raised level, none to speak of overhead.
export const BEHIND = [[50, 50], [90, 35], [150, 5]];
// The clinical rotation's limits ([turned in, turned out]) by the upper arm's angle off straight down, from the sagittal
// plane (raised in front) to the coronal one (out to the side; between, by cos² fwd, and as the sagittal behind the back
// and across the front): hanging some 90 in and 80 out; raised level 70 in and 95 out; overhead only a narrow turn about
// where the rise itself takes it, turned out in the coronal plane (a shoulder raised to the side turns out to clear), much
// less in front. [off, [in, out] sagittal, [in, out] coronal], linear between.
export const ROTATION = [[30, [-90, 80], [-90, 80]], [90, [-70, 95], [-70, 95]], [150, [-30, 40], [50, 105]]];
// The hanging arm's clinical rotation, turned in (tools/body-pose.mjs restPose hangs it so; measured on the standard body,
// the full one is turned in 34, the mature one 44: tools/check-arm-limits.mjs).
export const HUNG_IN = 40;
// Read the hinge once per body style. With the upper arm hanging in the
// coronal plane, bending 90° points the wrist along the elbow crease.
export function hangingTurn(style) {
  const rig = style.armRig(), body = armBody(rig, style.base0);
  if (body.turnIn !== undefined) return body.turnIn;
  const Q = body.R.slice();
  poseArm(Q, rig.lists.L, rig, 'L', armEntries('L', { ...HANGING, bend:90 }), new Float64Array(9));
  rig.point(Q, rig.bones[LOWER.L].head, A);
  rig.point(Q, rig.bones[WRIST.L].head, B);
  const angle = HANGING.off*deg;
  return body.turnIn = Math.atan2((A[0]-B[0])*Math.cos(angle)+(A[1]-B[1])*Math.sin(angle), B[2]-A[2])/deg;
}
// the bones of an arm, from the trunk to the hand (the hand and the fingers turn with the wrist)
export const ARM_BONES = ['clavicle', 'shoulder01', 'upperarm01', 'upperarm02', 'lowerarm01', 'lowerarm02', 'wrist'];
const SIDED = { L: ARM_BONES.map(b => b + '.L'), R: ARM_BONES.map(b => b + '.R') }, B_ = n => ({ L: n + '.L', R: n + '.R' });
const UPPER = B_('upperarm01'), LOWER = B_('lowerarm01'), COLLAR = B_('clavicle'), SCAPULA = B_('shoulder01');
const HINGE = Object.fromEntries(['L', 'R'].map(S => [S, [`lowerarm01.${S}____tail`, `lowerarm01.${S}____head`, `upperarm01.${S}____head`]]));
// direction `off` degrees from straight down, `fwd` degrees in front of the coronal plane, left arm
export const upperArm = (out, off, fwd) => { off *= deg; fwd *= deg; out[0] = Math.sin(off) * Math.cos(fwd); out[1] = -Math.cos(off); out[2] = Math.sin(off) * Math.sin(fwd); return out; };
// Leave the low reaches and the hanging hand beside the thigh unchanged. As the arm goes up, the collarbone
// lifts a little and the resting curl gives way, less so with the elbow bent.
const ease = x => { const t = clamp01(x); return t * t * (3 - 2 * t); };
export const openHand = a => ease((a.off - 22) / 103) * (1 - .45 * ease(a.bend / 100));
const collarRise = off => 4 * ease((off - 55) / 95);
// The shoulder blade glides around the ribs and rotates upward as the arm rises.
// Both the rig and its clinical range must start the swing at this same turn.
function bladeTurn(a,axis) {
  // At the overhead limit the collar already carries most of the lift.
  const lift=2.4*ease((a.off-32)/90)*(1-.65*ease((a.off-114)/34));
  const reach=4*ease((a.off-24)/62)*Math.sin(a.fwd*deg)*Math.sin(a.off*deg)*(1-ease((a.off-110)/38));
  axis[0]=0; axis[1]=-reach; axis[2]=lift || (reach ? 0 : 1);
  return Math.hypot(lift,reach);
}
// The entries that pose one arm (side 'L' or 'R') at angles `a`; `out`: entries to fill in place (the page's, reused).
export function armEntries(side, a, out = null) {
  const s = side === 'L' ? 1 : -1;
  out ??= [{ axis: [0, 0, 1] }, { axis: [0, 0, 1] }, { aim: [0, 0, 0] }, {}, {}, { axis: [0, 0, 0] }, {}, {}, {}];
  const [collar, blade, upper, roll, bend, swing, rot, curl, spread] = out;
  collar.bone = COLLAR[side]; collar.angle = s * collarRise(a.off);
  collar.open = openHand(a); collar.angles = a;
  blade.bone = SCAPULA[side]; blade.angle = s*bladeTurn(a,blade.axis);
  upper.bone = UPPER[side]; upper.to = LOWER[side]; upperArm(upper.aim, a.off, a.fwd); upper.aim[0] *= s;
  roll.bone = UPPER[side]; roll.roll = a.roll;
  // the elbow's hinge: the plane of the forearm, the elbow and the shoulder (MakeHuman's own takes a point halfway down the
  // upper arm, which the upper arm's roll turns only half as far); a plane's normal mirrors as it is
  bend.bone = LOWER[side]; bend.bend = a.bend; bend.plane = HINGE[side];
  swing.bone = LOWER[side]; swing.axis[0] = 0; swing.axis[1] = 0; swing.axis[2] = s; swing.angle = a.swing;
  rot.bone = LOWER[side]; rot.pronate = a.pronate;
  curl.bone = WRIST[side]; curl.flex = s * a.curl; // a curl's axis is a polar vector: the mirror turns it round
  spread.bone = WRIST[side]; spread.deviate = a.spread;
  return out;
}
// Poses one arm: the entries in order down the arm's bones (as the build's tree walk takes them: a bone's head where the
// bone was reached, the bind frame carried down).
const ID9 = IDENTITY();
export function poseArm(P, list, rig, side, entries, frame) {
  const open = entries[0].open, fingers = rig.fingers[side];
  if (open && fingers) for (let k = 0; k < list.length; k++) {
    const o = 3 * list[k]; if (o >= fingers.length) continue;
    P[o] += open * fingers[o]; P[o + 1] += open * fingers[o + 1]; P[o + 2] += open * fingers[o + 2];
  }
  // Tip first so each parent carries the bends already made farther out. The authored pivots
  // are offsets from the wrist, before the whole arm and the wrist turn.
  const a = entries[0].angles;
  for (const key of FINGER_KEYS) if (a[key] && rig[side][key]) {
    rig.point(P, rig.bones[WRIST[side]].head, A);
    for (const { at, axis, share, w, opening } of rig[side][key]) {
      for (let c=0; c<3; c++) B[c] = A[c] + at[c] + open*opening[c];
      turn(P, list, B, axis, a[key] * share * deg, w);
    }
  }
  frame.set(ID9);
  for (const bone of SIDED[side]) {
    let head = null;
    for (const e of entries) if (e.bone === bone) { if (!head) head = rig.point(P, rig.bones[bone].head, rig.head); poseEntry(P, list, rig, bone, e, head, frame); }
  }
}

// ---- an arm's limits ---------------------------------------------------------------------------------------------
// The clinical (axial) rotation of an upper arm at angles a (degrees, outward positive): the elbow's crease (the way the
// forearm goes as the elbow bends) against the crease of an arm swung from hanging straight down, crease forward, by the
// shortest turn. So the crease is neutral facing forward at the side raised level, up straight ahead, and turns back past
// overhead in front (the globe's convention: it measures the turn a shoulder takes as it rises the way a shoulder does).
// An arm's roll counts from the hanging arm swung by the shortest turn (armEntries' aim), which the build hangs turned in
// by HUNG_IN: axial = roll + (the twist between the two swings) - HUNG_IN.
const DOWN = Float64Array.of(0, -1, 0), REST = new Float64Array(3), U3 = new Float64Array(3), F3 = new Float64Array(3), Z3 = new Float64Array(3);
// v turned by the shortest turn from unit `from` to unit `to`, in place
function swingTo(v, from, to) {
  setCross(A, from, to); const l = Math.hypot(A[0], A[1], A[2]), c = dot(from, to);
  if (l < 1e-12) return v;
  A[0] /= l; A[1] /= l; A[2] /= l; setCross(B, A, v); const kd = dot(A, v) * (1 - c);
  for (let i = 0; i < 3; i++) v[i] = v[i] * c + B[i] * l + A[i] * kd;
  return v;
}
// v turned by t radians about unit k, in place
function about(v, k, t) { const c = Math.cos(t), s = Math.sin(t); setCross(B, k, v); const kd = dot(k, v) * (1 - c); for (let i = 0; i < 3; i++) v[i] = v[i] * c + B[i] * s + k[i] * kd; return v; }
const BLADE = new Float64Array(3);
export function axial(a) {
  const u = upperArm(U3, a.off, a.fwd), collar=collarRise(a.off), blade=bladeTurn(a,BLADE)*deg;
  upperArm(REST, HANGING.off + collar, 0);
  F3[0] = 0; F3[1] = 0; F3[2] = 1; about(F3, REST, HUNG_IN * deg);
  Z3[0] = 0; Z3[1] = 0; Z3[2] = 1;
  if (blade) {
    about(setUnit(BLADE,BLADE),Z3,collar*deg);
    about(REST,BLADE,blade); about(F3,BLADE,blade);
  }
  swingTo(F3, REST, u); swingTo(Z3, DOWN, u);
  setCross(C, Z3, F3);
  return a.roll - Math.atan2(dot(C, u), dot(Z3, F3)) / deg;
}
const lerp = (x, y, f) => x + f * (y - x), clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
// a table's row pair about x ([x, ...rest] rows, linear between, flat outside)
function rows(table, x) { let k = 0; while (k + 2 < table.length && table[k + 1][0] < x) k++; const r = table[k], q = table[k + 1]; return [r, q, clamp((x - r[0]) / (q[0] - r[0]), 0, 1)]; }
// The legal range [lo, hi] of one angle of an arm, the others as they are in a (src: JOINT_LIMITS, BEHIND, ROTATION).
export function armRange(a, key, style = null) {
  const L = JOINT_LIMITS, U = L.upperarm01;
  if (FINGERS[key]) return FINGERS[key];
  if (key === 'fwd') {
    const [r, q, f] = rows(BEHIND, a.off), most = lerp(r[1], q[1], f), s = Math.sin(a.off * deg);
    return [s > Math.sin(most * deg) ? Math.max(U.fwd[0], -Math.asin(Math.sin(most * deg) / s) / deg) : U.fwd[0], U.fwd[1]];
  }
  if (key === 'roll') {
    const [r, q, f] = rows(ROTATION, a.off), c = Math.max(0, Math.cos(a.fwd * deg)) ** 2, at = k => lerp(lerp(r[1][k], r[2][k], c), lerp(q[1][k], q[2][k], c), f);
    const zero = axial({ off: a.off, fwd: a.fwd, roll: 0 });
    // Intersect the measured range with the original mesh-safe envelope.
    // Explicit saved poses still use that original envelope.
    const shift = style ? hangingTurn(style) - HUNG_IN : 0;
    return [at(0) - zero + Math.max(0,shift), at(1) - zero + Math.min(0,shift)];
  }
  if (key === 'curl' || key === 'spread') {
    // the ellipse through the four limits, in the quadrant the other angle is in
    const other = key === 'curl' ? 'spread' : 'curl', [lo, hi] = L.wrist[key], o = a[other] ?? 0, edge = L.wrist[other][o < 0 ? 0 : 1];
    const k = Math.sqrt(Math.max(0, 1 - (o / edge) ** 2));
    return [lo * k, hi * k];
  }
  return key === 'off' ? U.off : L.lowerarm01[key];
}
// The nearest arm inside the limits to angles a: a new object, every angle already inside kept bit for bit. Each in turn
// is held to its range given the ones before it (off, fwd, roll: the rotation's range moves as the arm rises); the wrist's
// two are brought onto the ellipse together, or, when `keep` names one of them (the one just set), by the other alone.
export function limitArm(a, keep = null, style = null) {
  const o = { ...a }, fit = k => { const [lo, hi] = armRange(o, k, style); if (!(o[k] >= lo)) o[k] = lo; else if (!(o[k] <= hi)) o[k] = hi; };
  for (const k of ['off', 'fwd', 'roll', 'bend', 'pronate']) fit(k);
  for (const k of FINGER_KEYS) { o[k] ??= 0; fit(k); }
  const W = JOINT_LIMITS.wrist;
  for (const k of ['curl', 'spread']) o[k] = clamp(o[k] ?? 0, ...W[k]);
  const e = (o.curl / W.curl[o.curl < 0 ? 0 : 1]) ** 2 + (o.spread / W.spread[o.spread < 0 ? 0 : 1]) ** 2;
  if (e > 1) { if (keep === 'curl') fit('spread'); else if (keep === 'spread') fit('curl'); else { const k = 1 / Math.sqrt(e); o.curl *= k; o.spread *= k; } }
  return o;
}
// Is every angle of a inside the limits?
export function withinLimits(a) { const o = limitArm(a); return ARM_KEYS.every(k => k === 'swing' || Math.abs(o[k] - (a[k] ?? (FINGER_KEYS.includes(k) ? 0 : NaN))) < 1e-9); }

// ---- the neck's cut ----------------------------------------------------------------------------------------------------
// The head is cropped away (tools/build-body.mjs): the ragged loop of the cut is flattened onto its mean plane (Newell
// normal) and closed by an inset ring and a centre. Posing moves the loop (the shoulders reach it), so the cap is laid
// again on the posed loop. P flat; loop: point numbers; c, nrm: out (the centre, the plane's unit normal).
export function flattenLoop(P, loop, c, nrm) {
  const L = loop.length; c[0] = c[1] = c[2] = 0; nrm[0] = nrm[1] = nrm[2] = 0;
  for (const i of loop) for (let k = 0; k < 3; k++) c[k] += P[3 * i + k] / L;
  for (let k = 0; k < L; k++) {
    const p = 3 * loop[k], q = 3 * loop[(k + 1) % L];
    nrm[0] += (P[p + 1] - P[q + 1]) * (P[p + 2] + P[q + 2]); nrm[1] += (P[p + 2] - P[q + 2]) * (P[p] + P[q]); nrm[2] += (P[p] - P[q]) * (P[p + 1] + P[q + 1]);
  }
  const nl = Math.hypot(nrm[0], nrm[1], nrm[2]); nrm[0] /= nl; nrm[1] /= nl; nrm[2] /= nl;
  for (const i of loop) { const o = 3 * i, d = (P[o] - c[0]) * nrm[0] + (P[o + 1] - c[1]) * nrm[1] + (P[o + 2] - c[2]) * nrm[2]; for (let k = 0; k < 3; k++) P[o + k] -= d * nrm[k]; }
}
const CAP_C = new Float64Array(3), CAP_N = new Float64Array(3);
// The cap on its loop: the loop flattened, the ring at .86 of the way from the centre, the centre.
export function closeCap(P, { loop, ring, ci }) {
  flattenLoop(P, loop, CAP_C, CAP_N);
  for (let c = 0; c < 3; c++) P[3 * ci + c] = CAP_C[c];
  for (let k = 0; k < loop.length; k++) for (let a = 0; a < 3; a++) P[3 * ring[k] + a] = CAP_C[a] + .86 * (P[3 * loop[k] + a] - CAP_C[a]);
}

// ---- the arms' rig on the page (tools/build-body.mjs: armRigAsset) ----------------------------------------------------
// A ghost point's rest (a joint cube's corner) from the skin round it: out = R[ids[0]] + Σ a[k] / 1e6 (R[ids[k]] - R[ids[0]]).
export function ghostRest(R, ids, a, out) {
  const i0 = 3 * ids[0];
  for (let c = 0; c < 3; c++) { let s = 0; for (let k = 0; k < ids.length; k++) s += a[k] * (R[3 * ids[k] + c] - R[i0 + c]); out[c] = R[i0 + c] + s / 1e6; }
  return out;
}
const gaps = list => { const out = new Uint32Array(list.length); for (let k = 0, v = 0; k < list.length; k++) out[k] = v += list[k]; return out; };
// The rig of both arms from body.json's armRig, over n0 level-0 vertices (`arm`, `faces`: body.json's, for the mush).
// Points: the vertices, then the ghosts. Shared by every body style (one topology); each body's rest is read from its
// own vertices (posedArms).
export function armRig(asset, n0, arm, faces) {
  const ghosts = asset.ghosts.map(g => ({ idx: gaps(g.idx), a: Float64Array.from(g.a) })), n = n0 + ghosts.length;
  const bones = {}, planes = {}, joints = new Map(), carried = new Map(), lists = {}, fingers = {}, digits = { L:{}, R:{} };
  for (const S of ['L', 'R']) {
    const side = asset[S], names = ARM_BONES.map(b => b + '.' + S);
    if (side.fingers) {
      const d = fingers[S] = new Float32Array(3 * n0);
      gaps(side.fingers.idx).forEach((v, j) => { for (let c = 0; c < 3; c++) d[3 * v + c] = side.fingers.d[3 * j + c] * 1e-5; });
    }
    for (const key of FINGER_KEYS) if (side[key]) digits[S][key] = side[key].map(({ at, axis, share, idx, w }) => {
      // Opening the hand also moves its hinges. Estimate the displacement
      // from the skin shared by the two phalanges, excluding rigid tips.
      const weight = new Float32Array(n0), opening=[0,0,0];
      let total=0;
      gaps(idx).forEach((v,i) => {
        const t=weight[v]=w[i]*.001, blend=t*(1-t);
        if(!blend || !fingers[S])return;
        total+=blend;
        for(let c=0;c<3;c++)opening[c]+=blend*fingers[S][3*v+c];
      });
      if(total)for(let c=0;c<3;c++)opening[c]/=total;
      return { at, axis, share, w:weight, opening };
    });
    names.forEach((name, k) => { bones[name] = { head: name + '____head', tail: name + '____tail', rotation_plane: name + '____plane', parent: k ? names[k - 1] : null }; });
    Object.assign(planes, side.planes);
    for (const [name, pts] of Object.entries(side.joints)) joints.set(name, Uint32Array.from(pts));
    // each bone's share, then what each bone carries: its own and every bone's below it
    const own = names.map(name => { const { idx, w } = side.weights[name.slice(0, -2)], x = new Float32Array(n), at = gaps(idx); at.forEach((p, k) => { x[p] = w[k] / 1e6; }); return x; });
    for (let k = names.length - 1, sum = new Float32Array(n); k >= 0; k--) { for (let i = 0; i < n; i++) sum[i] += own[k][i]; carried.set(names[k], Float32Array.from(sum, x => Math.min(1, x))); }
    const list = []; const top = carried.get(names[0]); for (let i = 0; i < n; i++) if (top[i]) list.push(i);
    lists[S] = Uint32Array.from(list);
  }
  const adj = neighbours(n0, faces), region = mushRegion(arm, adj), shoulders = mushSetup(region, adj, faces);
  const caps = asset.caps.map(({ loop, ring, ci }) => ({ loop: Uint32Array.from(loop), ring: Uint32Array.from(ring), ci }));
  // everything a pose moves: either arm's points, the neck's cap and the smoothed skin
  const moved = new Uint8Array(n); for (const S of ['L', 'R']) for (const i of lists[S]) moved[i] = 1; for (const i of region) moved[i] = 1;
  for (const { loop, ring, ci } of caps) { for (const i of loop) moved[i] = 1; for (const i of ring) moved[i] = 1; moved[ci] = 1; }
  const all = []; for (let i = 0; i < n; i++) if (moved[i]) all.push(i);
  return { n0, n, ghosts, bones, planes, joints, lists, fingers, ...digits, nails: { L: asset.L.nails, R: asset.R.nails }, caps, faces, moved: Uint32Array.from(all), shoulders, bodies: new WeakMap(),
    carry: bone => carried.get(bone), head: new Float64Array(3), frame: new Float64Array(9), entries: { L: armEntries('L', ZERO_ARM), R: armEntries('R', ZERO_ARM) },
    point(P, name, out) { const ids = joints.get(name); out[0] = out[1] = out[2] = 0; for (const i of ids) for (let k = 0; k < 3; k++) out[k] += P[3 * i + k] / ids.length; return out; } };
}
const ZERO_ARM = Object.fromEntries(ARM_KEYS.map(k => [k, 0]));
// A body's arms at rest (cached per base0): R its rest with the ghosts, Q (posedArms' work), the shoulders' relief.
export function armBody(rig, base0) {
  let B = rig.bodies.get(base0);
  if (!B) {
    const R = new Float64Array(3 * rig.n), g = new Float64Array(3);
    for (let o = 0; o < 3 * rig.n0; o++) R[o] = base0[o];
    rig.ghosts.forEach(({ idx, a }, k) => { ghostRest(R, idx, a, g); R.set(g, 3 * (rig.n0 + k)); });
    const shoulders = rig.shoulders;
    B = { R, Q: R.slice(), local: mushRest(shoulders, R), out: new Float64Array(3 * shoulders.region.length) };
    rig.bodies.set(base0, B);
  }
  return B;
}
// The arms of the body whose rest (level 0, metres) is base0 posed at angles {L, R} (either null: it hangs): R its rest
// (with the ghosts), Q posed, the neck's cap laid again and the shoulders mushed (as tools/build-body.mjs packs and
// smooths a posed body), over rig.moved. The returned arrays are the rig's own, reused by the
// next call; nothing is allocated after a body's first call.
export function posedArms(rig, base0, arms) {
  const B = armBody(rig, base0), { R, Q } = B;
  const { moved } = rig; for (let k = 0; k < moved.length; k++) { const o = 3 * moved[k]; Q[o] = R[o]; Q[o + 1] = R[o + 1]; Q[o + 2] = R[o + 2]; }
  for (const S of ['L', 'R']) if (arms[S]) poseArm(Q, rig.lists[S], rig, S, armEntries(S, arms[S], rig.entries[S]), rig.frame);
  for (const cap of rig.caps) closeCap(Q, cap);
  const { region } = rig.shoulders; mush(rig.shoulders, B.local, Q, B.out);
  for (let k = 0; k < region.length; k++) { const o = 3 * region[k]; Q[o] = B.out[3 * k]; Q[o + 1] = B.out[3 * k + 1]; Q[o + 2] = B.out[3 * k + 2]; }
  return B;
}

// ---- the shoulder's skin: delta mush (Mancewicz et al. 2014) ---------------------------------------------------------
// Where an arm's weight blends into the trunk (and three rings round it), the skinned pose is smoothed and the rest's own
// relief laid back on in the smoothed surface's frame: linear blend skinning folds the neck root, the armpit and the
// deltoid as the arm rises; this keeps their volume.
// lazy: uniform Laplacian, MUSH_STEPS halvings toward the ring mean, the frame's tangent from the first neighbour.
const MUSH_STEPS = 12;
// Each vertex's neighbours (level 0) in the order the faces meet them.
export function neighbours(n, faces) {
  const a = Array.from({ length: n }, () => []);
  for (const f of faces) f.forEach((u, k) => { const v = f[(k + 1) % f.length]; if (!a[u].includes(v)) { a[u].push(v); a[v].push(u); } });
  return a;
}
// The vertices smoothed: an arm's share (body.json `arm`) between .02 and .98, three rings further. The two shoulders'
// rings meet at the root of the neck, so both are smoothed together.
export function mushRegion(arm, adj) {
  const n = arm.length, region = Uint8Array.from(arm, w => w > .02 && w < .98 ? 1 : 0);
  for (let r = 0; r < 3; r++) { const grown = region.slice(); for (let i = 0; i < n; i++) if (!region[i] && adj[i].some(j => region[j])) grown[i] = 1; region.set(grown); }
  const out = []; for (let i = 0; i < n; i++) if (region[i]) out.push(i);
  return Uint32Array.from(out);
}
// What the mush needs of the mesh round a region: its rings and the faces round it (positions outside the region are
// read from the points given).
export function mushSetup(region, adj, faces) {
  const m = region.length, at = new Map(); region.forEach((v, k) => at.set(v, k));
  const start = new Uint32Array(m + 1), list = [], inner = [];
  for (let k = 0; k < m; k++) { for (const j of adj[region[k]]) { list.push(j); inner.push(at.get(j) ?? -1); } start[k + 1] = list.length; }
  const tris = []; // fan triangles of the faces round the region, in face order
  for (const f of faces) if (f.some(v => at.has(v))) for (let k = 1; k + 1 < f.length; k++) tris.push(f[0], f[k], f[k + 1]);
  return { region, start, nb: Uint32Array.from(list), nk: Int32Array.from(inner), tris: Uint32Array.from(tris),
    tk: Int32Array.from(tris, v => at.get(v) ?? -1), A: new Float64Array(3 * m), B: new Float64Array(3 * m), N: new Float64Array(3 * m) };
}
// A rest R's relief (flat, metres): each region vertex's offset from the smoothed rest, in the smoothed rest's frame.
export function mushRest(S, R) {
  const { region } = S, local = new Float64Array(3 * region.length);
  smooth(S, R); normals(S, R); const Rs = S.A.slice();
  for (let k = 0; k < region.length; k++) {
    frameAt(S, R, k, Rs); const o = 3 * k, i = 3 * region[k], d0 = R[i] - Rs[o], d1 = R[i + 1] - Rs[o + 1], d2 = R[i + 2] - Rs[o + 2];
    local[o] = FT[0] * d0 + FT[1] * d1 + FT[2] * d2; local[o + 1] = FT[3] * d0 + FT[4] * d1 + FT[5] * d2; local[o + 2] = FT[6] * d0 + FT[7] * d1 + FT[8] * d2;
  }
  return local;
}
// The region of Q (flat, the posed points) mushed against the rest's relief `local`: out[3k..] for region[k].
export function mush(S, local, Q, out) {
  smooth(S, Q); normals(S, Q);
  const { region, A } = S;
  for (let k = 0; k < region.length; k++) {
    frameAt(S, Q, k, A); const o = 3 * k, l0 = local[o], l1 = local[o + 1], l2 = local[o + 2];
    for (let c = 0; c < 3; c++) out[o + c] = A[o + c] + l0 * FT[c] + l1 * FT[3 + c] + l2 * FT[6 + c];
  }
  return out;
}
// S.A: the region of X smoothed (the points round it as they are in X)
function smooth(S, X) {
  const { region, start, nb, nk } = S; let a = S.A, b = S.B;
  for (let k = 0; k < region.length; k++) { const o = 3 * k, i = 3 * region[k]; a[o] = X[i]; a[o + 1] = X[i + 1]; a[o + 2] = X[i + 2]; }
  for (let step = 0; step < MUSH_STEPS; step++) {
    for (let k = 0; k < region.length; k++) {
      const o = 3 * k, n = start[k + 1] - start[k];
      for (let c = 0; c < 3; c++) { let s = 0; for (let q = start[k]; q < start[k + 1]; q++) { const j = nk[q]; s += j < 0 ? X[3 * nb[q] + c] : a[3 * j + c]; } b[o + c] = .5 * a[o + c] + .5 * s / n; }
    }
    const t = a; a = b; b = t;
  }
  if (a !== S.A) { S.B = S.A; S.A = a; }
}
// S.N: the region's vertex normals over the smoothed surface (S.A in the region, X round it)
function normals(S, X) {
  const { tris, tk, A, N } = S; N.fill(0);
  const at = (q, o) => { const k = tk[q]; if (k < 0) { const i = 3 * tris[q]; o[0] = X[i]; o[1] = X[i + 1]; o[2] = X[i + 2]; } else { o[0] = A[3 * k]; o[1] = A[3 * k + 1]; o[2] = A[3 * k + 2]; } return o; };
  for (let q = 0; q < tris.length; q += 3) {
    at(q, A3); at(q + 1, B3); at(q + 2, C3); setSub(B3, B3, A3); setSub(C3, C3, A3); setCross(B3, B3, C3);
    for (let r = 0; r < 3; r++) { const k = tk[q + r]; if (k >= 0) { N[3 * k] += B3[0]; N[3 * k + 1] += B3[1]; N[3 * k + 2] += B3[2]; } }
  }
}
const A3 = new Float64Array(3), B3 = new Float64Array(3), C3 = new Float64Array(3), FT = new Float64Array(9);
// FT: tangent, bitangent, normal (rows) at region[k] of the smoothed surface Xs (region-indexed) over X
function frameAt(S, X, k, Xs) {
  const { N, start, nb, nk } = S, o = 3 * k, l = Math.hypot(N[o], N[o + 1], N[o + 2]) || 1, n0 = N[o] / l, n1 = N[o + 1] / l, n2 = N[o + 2] / l;
  const j = nk[start[k]], q = 3 * nb[start[k]];
  let t0 = (j < 0 ? X[q] : Xs[3 * j]) - Xs[o], t1 = (j < 0 ? X[q + 1] : Xs[3 * j + 1]) - Xs[o + 1], t2 = (j < 0 ? X[q + 2] : Xs[3 * j + 2]) - Xs[o + 2];
  const d = t0 * n0 + t1 * n1 + t2 * n2; t0 -= d * n0; t1 -= d * n1; t2 -= d * n2;
  const lt = Math.hypot(t0, t1, t2) || 1; t0 /= lt; t1 /= lt; t2 /= lt;
  FT[0] = t0; FT[1] = t1; FT[2] = t2; FT[3] = n1 * t2 - n2 * t1; FT[4] = n2 * t0 - n0 * t2; FT[5] = n0 * t1 - n1 * t0; FT[6] = n0; FT[7] = n1; FT[8] = n2;
}
