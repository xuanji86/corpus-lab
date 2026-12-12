// The page's arm posing (src/pose.js: posedArms, on body.json's armRig) against the build's own (tools/build-body.mjs:
// armReference: the MakeHuman donor posed with the same entries, packed, its shoulders smoothed), without a browser:
//   - every arm pose of the table on every body style: every level-0 vertex and the shoulder, elbow and wrist markers
//     move as the build moves them, to within TOLERANCE;
//   - a pose given as angles ({L, R}) is the same body, bit for bit, as the pose given by name;
//   - one arm posed after another leaves the first as it was (besides the smoothed shoulders and the neck's cap).
// It prints how long posing the arms takes.
//   node tools/check-arm-rig.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { prepareHuman, applyBodyStyle, withArms, withStance } from '../src/human.js';
import { posedArms, HANGING, FINGER_KEYS, armRange } from '../src/pose.js';
import { Reach } from '../src/reach.js';
import { ARMS } from './body-pose.mjs';
import { armReference, bodyStyleIds } from './build-body.mjs';

// the shipped skin is rounded to 10 µm and the joints are read back from it (tools/build-body.mjs: armRigAsset)
const TOLERANCE = 5e-5;
const read = name => JSON.parse(readFileSync(new URL('../public/' + name, import.meta.url)));
const H0 = prepareHuman(read('body.json')), rig = H0.armRig();
const styles = Object.fromEntries(bodyStyleIds.map(id => [id, id === 'standard' ? H0 : applyBodyStyle(H0, id, read('bodies/' + id + '.json'))]));
const MARKS = { leftShoulder: 'upperarm01.L', leftElbow: 'lowerarm01.L', leftWrist: 'wrist.L', rightShoulder: 'upperarm01.R', rightElbow: 'lowerarm01.R', rightWrist: 'wrist.R' };
const mm = v => (1000 * v).toFixed(4);
const rows = [], rests = {}, j = new Float64Array(3), r = new Float64Array(3);
for (const [arms, def] of Object.entries(ARMS)) for (const [id, S] of Object.entries(styles)) {
  const ref = armReference(id, def), { R, Q } = posedArms(rig, S.base0, S.armPoses[arms]);
  let worst = 0, at = -1;
  for (let i = 0; i < rig.n0; i++) for (let c = 0; c < 3; c++) {
    const e = Math.abs((Q[3 * i + c] - R[3 * i + c]) - (ref.pos[3 * i + c] - ref.rest[3 * i + c])); if (e > worst) { worst = e; at = i; }
  }
  let marks = 0;
  const rest = rests[id] ??= armReference(id, { L: null, R: null });
  for (const [name, bone] of Object.entries(MARKS)) {
    rig.point(Q, bone + '____head', j); rig.point(R, bone + '____head', r);
    for (let c = 0; c < 3; c++) marks = Math.max(marks, Math.abs((j[c] - r[c]) - (ref.landmarks[name][c] - rest.landmarks[name][c])));
  }
  rows.push({ pose: arms, style: id, 'level 0 mm': mm(worst), 'at vertex': at, 'markers mm': mm(marks) });
  assert.ok(worst < TOLERANCE, `${arms} on ${id}: vertex ${at} is posed ${mm(worst)} mm from where the build poses it (src/pose.js and tools/build-body.mjs: armRigAsset must agree)`);
  assert.ok(marks < TOLERANCE, `${arms} on ${id}: a joint marker is ${mm(marks)} mm from the build's`);
}
console.table(rows);

// Measure the drawn hand, independent of the donor's joint maths. Rigidly rotating a fixed hand would
// leave all fingertip separations unchanged. The nail beds must follow the new gesture without growing.
for (const [id, S] of Object.entries(styles)) for (const [side, label] of [['L','left'], ['R','right']]) {
  const U = withArms(S, 'up'), nails = rig.nails[side], tag = id + ' ' + side;
  assert.equal(nails?.length, 5, tag + ': rebuild body.json with nail-bed landmarks');
  const length = (H, i, j) => Math.hypot(...[0,1,2].map(c => H.base3[3*i+c] - H.base3[3*j+c]));
  for (const [root, tip] of nails) {
    const rest = length(S, root, tip);
    assert.ok(rest > .006 && rest < .018 && Math.abs(length(U, root, tip) - rest) < .0003, tag + ': check the nail landmarks and finger weights');
  }
  const gap = (H, i) => length(H, nails[i][1], nails[i+1][1]);
  const curled=withArms(S,{[side]:{...S.armPoses.up[side],curl:36,...Object.fromEntries(FINGER_KEYS.map(k=>[k,12]))}});
  for(const [root,tip] of nails){
    assert.ok(Math.abs(length(curled,root,tip)-length(U,root,tip))<.0003,
      tag+': curling a raised hand stretched a nail. Check the moving finger pivots.');
  }
  assert.ok(gap(U, 0) > gap(S, 0) + .002 && gap(U, 3) > gap(S, 3) + .001, tag + ': thumb and little finger must open with the arm');
  const lift = U.landmarks[label+'Shoulder'].position[1] - S.landmarks[label+'Shoulder'].position[1];
  assert.ok(lift > .005 && lift < .015, tag + ': the collarbone must carry the raised shoulder');
  for (const [index,key] of FINGER_KEYS.entries()) {
    const hand = withArms(S, { [side]: { ...HANGING, [key]: armRange(HANGING,key)[1] } });
    for (const [j,[,tip]] of nails.entries()) {
      const motion = Math.hypot(...[0,1,2].map(c=>hand.base3[3*tip+c]-S.base3[3*tip+c]));
      assert.ok(j===index ? motion>.005 : motion<.0001, tag+' '+key+': check the weights at fingertip '+(j+1)+' and rebuild body.json');
    }
  }
  for (const [joint, move] of [['wrist','toWrist'], ['elbow','toElbow']]) {
    const r = new Reach(rig, S, U, 0, side, S.armPoses.up[side], S.armPoses.vee[side]), start = r.joints()[joint];
    r[move](start);
    assert.ok(Math.hypot(...r.joints()[joint].map((x,c) => x - start[c])) < .0001, tag + ': solve the ' + joint + ' from the lifted shoulder');
  }
}

// angles and names give the same body; posing one arm leaves the other as it hung
for (const [id, S] of Object.entries(styles)) for (const stance of ['natural', 'sway']) {
  const N = withStance(S, stance);
  for (const [arms, def] of Object.entries(S.armPoses)) {
    const byName = withArms(N, arms), byAngles = withArms(N, { L: def.L, R: def.R });
    assert.deepEqual(byAngles.base0, byName.base0, `${arms} on ${id} ${stance}: angles and name give different bodies`);
    assert.deepEqual(byAngles.landmarks, byName.landmarks, `${arms} on ${id} ${stance}: angles and name give different markers`);
  }
}
{
  const both = Float64Array.from(posedArms(rig, H0.base0, H0.armPoses.vee).Q), left = Float64Array.from(posedArms(rig, H0.base0, { L: H0.armPoses.vee.L, R: null }).Q);
  // (the smoothed shoulders and the neck's cap feel both arms: they meet at the neck)
  const shared = new Set([...rig.lists.R, ...rig.shoulders.region, ...rig.caps.flatMap(c => [...c.loop, ...c.ring, c.ci])]);
  for (const i of rig.lists.L) for (let c = 0; c < 3; c++) if (!shared.has(i)) assert.equal(both[3 * i + c], left[3 * i + c], 'posing the right arm moved the left one');
}

// time: one arm, and both, each call from the rest
const time = (arms, n = 200) => { posedArms(rig, H0.base0, arms); const t = performance.now(); for (let k = 0; k < n; k++) posedArms(rig, H0.base0, arms); return (performance.now() - t) / n; };
console.log(`posing (level 0, the shoulders smoothed): one arm ${time({ L: H0.armPoses.vee.L, R: null }).toFixed(3)} ms, both ${time(H0.armPoses.vee).toFixed(3)} ms; ` +
  `${rig.lists.L.length} points an arm, ${rig.shoulders.region.length} smoothed, ${rig.ghosts.length} ghosts`);
console.log(`arm rig ok: ${Object.keys(ARMS).length} poses × ${bodyStyleIds.length} styles within ${mm(TOLERANCE)} mm of the build's`);
