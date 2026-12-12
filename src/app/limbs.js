// The limbs whose joints are set one angle at a time: limb → joint → direction. The panel's sliders (ui.js) and the
// stage's rotation rings (rings.js) are both laid out from this table.
// Each limb: its chip's label, how its angles are read (state: as asked for; drawn: as the limb is on the stage now), bounded (range: [lo, hi] for a key, given the others) and
// set while a slider or a ring moves (set) and let go (end); its joints, each a name, its directions {key, name}, and
// where its rings are drawn: `at` (none: no rings) and their radius r (m). rings(a): each such joint's centre and, per
// direction, the axis the angle turns about (body frame, as the limb is drawn at angles a).
import { restOf, styleOf } from '../human.js';
import { armRange, armBody, armEntries, poseArm, FINGER_KEYS } from '../pose.js';
import { legRange, legFrames, legJoints, TOE_KEYS, FLAT_TOES } from '../legs.js';
import * as figure from './figure.js';

const STEP = 2; // degrees: an axis is read from the turn this much more of its angle makes
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = a => { const l = Math.hypot(a[0], a[1], a[2]); return l > 1e-9 ? [a[0] / l, a[1] / l, a[2] / l] : null; };
// the axis of the turn from A to B (3 × 3, row-major: B · Aᵀ), null when there is none
const axisOf = (A, B) => { const R = (r, c) => B[3 * r] * A[3 * c] + B[3 * r + 1] * A[3 * c + 1] + B[3 * r + 2] * A[3 * c + 2]; return unit([R(2, 1) - R(1, 2), R(0, 2) - R(2, 0), R(1, 0) - R(0, 1)]); };

// ---- arms ----
// The arm rig posed over a few points (src/reach.js poses its probes the same way): the joints, and three skin points
// that turn wholly with the forearm and three with the hand, whose frames give each angle's axis.
const armPosers = new WeakMap(); // the style's body → { L, R }
function armPoser(side) {
  const H = figure.H, down = H.armsDown ?? H, X = restOf(down), style = styleOf(X), rig = style.armRig();
  let both = armPosers.get(style); if (!both) armPosers.set(style, both = {});
  if (!both[side]) {
    const R = armBody(rig, style.base0).R, s = side === 'L' ? 1 : -1, fore = rig.carry('lowerarm01.' + side), hand = rig.carry('wrist.' + side);
    // three points of a part, far apart: one, the farthest from it, the farthest from their line
    const three = on => {
      const of = []; for (let v = 0; v < rig.n0; v++) if (s * R[3 * v] > 0 && on(v)) of.push(v);
      const at = v => [R[3 * v], R[3 * v + 1], R[3 * v + 2]], far = f => of.reduce((b, v) => f(v) > f(b) ? v : b, of[0]);
      const i = of[0], j = far(v => Math.hypot(...sub(at(v), at(i)))), d = unit(sub(at(j), at(i)));
      return [i, j, far(v => Math.hypot(...cross(sub(at(v), at(i)), d)))];
    };
    const parts = { fore: three(v => fore[v] >= .999 && hand[v] <= .001), hand: three(v => hand[v] >= .999) };
    // (each point once: a point listed twice would be turned twice)
    const joints = new Set(); for (const [name, pts] of rig.joints) if (name.includes('.' + side + '____')) for (const p of pts) if (p >= rig.n0) joints.add(p);
    both[side] = { rig, R, Q: R.slice(), parts, list: Uint32Array.from([...joints, ...parts.fore, ...parts.hand]), frame: new Float64Array(9), entries: armEntries(side, figure.armNow(side)), out: new Float64Array(3) };
  }
  return { ...both[side], drop: X.legDrop ?? 0 };
}
function armRings(side, a, joints) {
  const p = armPoser(side), { rig, R, Q, list, parts, drop } = p;
  const pose = b => { for (const v of list) for (let c = 0; c < 3; c++) Q[3 * v + c] = R[3 * v + c]; poseArm(Q, list, rig, side, armEntries(side, b, p.entries), p.frame); };
  // a part's frame as posed (row-major: its rows are the frame's lines, which axisOf takes as it takes a turn)
  const frameOf = ([i, j, k]) => { const at = v => [Q[3 * v], Q[3 * v + 1], Q[3 * v + 2]], e1 = unit(sub(at(j), at(i))), e3 = unit(cross(e1, sub(at(k), at(i)))), e2 = cross(e3, e1); return [e1[0], e2[0], e3[0], e1[1], e2[1], e3[1], e1[2], e2[2], e3[2]]; };
  const point = name => { const o = rig.point(Q, name + '.' + side + '____head', p.out); return [o[0], o[1] - drop, o[2]]; };
  pose(a);
  const elbow = point('lowerarm01'), wrist = point('wrist'), at = { shoulder: point('upperarm01'), elbow, forearm: elbow.map((x, c) => (x + wrist[c]) / 2), wrist };
  const now = { fore: frameOf(parts.fore), hand: frameOf(parts.hand) }, out = [];
  for (const j of joints) {
    if (!j.at) continue;
    const axes = {};
    for (const d of j.dirs) { const part = ['pronate', 'curl', 'spread'].includes(d.key) ? 'hand' : 'fore'; pose({ ...a, [d.key]: a[d.key] + STEP }); axes[d.key] = axisOf(now[part], frameOf(parts[part])); }
    out.push({ joint: j, centre: at[j.at], axes });
  }
  return out;
}

// ---- legs ----
// (src/legs.js: the joints at angles a, with the turns of the shin and the foot)
function legRings(side, a, joints) {
  const H = figure.H, f = legFrames(H.legRig(), H.legBase ?? H.armsDown ?? H)[side], J = legJoints(f, a), at = { hip: f.hip, knee: J.knee, ankle: J.ankle }, out = [];
  for (const j of joints) {
    if (!j.at) continue;
    const axes = {};
    for (const d of j.dirs) { const part = j.at === 'ankle' ? 'Rf' : 'Rs'; axes[d.key] = axisOf(J[part], legJoints(f, { ...a, [d.key]: a[d.key] + STEP })[part]); }
    out.push({ joint: j, centre: at[j.at], axes });
  }
  return out;
}

const armLimb = side => ({
  label: side === 'L' ? '左臂' : '右臂', side,
  state: () => figure.armNow(side), drawn: () => figure.armDrawn(side), set: (key, v) => figure.setArmAngle(side, key, v), end: () => figure.endArmDrag(),
  range(a, key) {
    const [lo, hi] = armRange(a, key, figure.rawBody);
    return [Math.min(lo, a[key] ?? 0), Math.max(hi, a[key] ?? 0)];
  },
  joints: [{ name: '肩', at: 'shoulder', r: .1, dirs: [{ key: 'off', name: '抬起' }, { key: 'fwd', name: '前后' }, { key: 'roll', name: '旋转' }] },
    { name: '肘', at: 'elbow', r: .08, dirs: [{ key: 'bend', name: '弯曲' }] }, { name: '前臂', at: 'forearm', r: .07, dirs: [{ key: 'pronate', name: '旋转' }] },
    { name: '腕', at: 'wrist', r: .06, dirs: [{ key: 'curl', name: '屈伸' }, { key: 'spread', name: '侧偏' }] },
    { name: '手指', dirs: FINGER_KEYS.map((key,i)=>({key,name:['拇指','食指','中指','无名指','小指'][i]})) }],
  rings(a) { return armRings(side, a, this.joints); },
});
// a leg's angle between its limits (src/legs.js), and no nearer than where the leg is: a stance may stand beyond one
const legSpan = (a, key) => { const [lo, hi] = legRange(a, key); return [Math.min(lo, a[key] ?? 0), Math.max(hi, a[key] ?? 0)]; };
const legLimb = side => ({
  label: side === 'L' ? '左腿' : '右腿', side,
  state: () => ({ ...FLAT_TOES, ...figure.legNow(side) }), drawn: () => figure.legDrawn(side), range: legSpan, set: (key, v) => figure.setLegAngle(side, key, v), end: () => figure.endLegDrag(),
  joints: [{ name: '髋', at: 'hip', r: .13, dirs: [{ key: 'flex', name: '前后' }, { key: 'abduct', name: '外展' }, { key: 'turn', name: '旋转' }] },
    { name: '膝', at: 'knee', r: .1, dirs: [{ key: 'knee', name: '弯曲' }] },
    { name: '踝', at: 'ankle', r: .08, dirs: [{ key: 'pitch', name: '屈伸' }, { key: 'out', name: '转向' }, { key: 'tilt', name: '内外翻' }] },
    { name: '脚趾', dirs: [{ key: 'toes', name: '整体' }, ...TOE_KEYS.map((key,i)=>({key,name:['大趾','二趾','三趾','四趾','小趾'][i]}))] }],
  rings(a) { return legRings(side, a, this.joints); },
});
// ids: the limb's kind and side, as a drag names them ('arm' | 'leg', 'L' | 'R')
export const LIMBS = { armL: armLimb('L'), armR: armLimb('R'), legL: legLimb('L'), legR: legLimb('R') };
