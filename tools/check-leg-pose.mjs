// Posing and dragging a leg (src/legs.js, as the page drags it: src/app/figure.js, and builds it: src/human.js
// withLegPose), without a browser. In every stance, both legs:
//   - the rig: a leg's vertices are no arm's, and those between the legs turn with both by no more than their whole;
//     the right leg's shares are the left one's mirrored;
//   - a pose at the stance's own angles moves no vertex, and the angles read off a posed body are the pose's (within
//     READ); each angle alone moves the joints its own way, the right leg as the left one's mirror image;
//   - scripted drags of the ankle (lifted to the side, forward, back, across the other leg, into the floor, out of reach,
//     seeded random ones) and of the knee, walked in steps of 1.5 cm. At every step the angles are inside LEG_LIMITS (or
//     no further out than the stance has them), no joint jumps further than JUMP, the led foot is not under the floor,
//     the ball of the standing foot stays where it stood on the stage (within PLANT) and the lowest sole is on the floor;
//     every fourth step the led leg is no deeper than INTO in the trunk and the other leg as they are then; settled with
//     the led foot off the floor, the centre of the body is over the standing sole (within OVER);
//   - a leg the stance leaves idle (the S-shaped stance's, the crossed one) stands straight on a flat foot once the other
//     foot is lifted; the standing leg is back as the stance has it once that foot is put down where it stood;
//   - the other leg taken while one is in the air: nothing stands; the first leg and the figure stay as they were, the
//     figure hanging at its height (the pose's `lift`, raised: 'both'), and a foot led down again stops on the floor;
//   - the thigh raised with the knee bent: the buttock does not hang lower than HANG under the hip, and the thigh is
//     no thinner at its root than further on; the hip alone turned, the skin from the knee down keeps its edges;
//   - both thighs raised and spread: what the pelvis holds (the skin on the mid plane, the pelvic detail beside it) turns
//     with no thigh and stays where it was, the buttocks keep their flesh (no skin of theirs nearer the hip than KEPT)
//     and a pad under each seat bone (the cleft's floor lies at least RECESS above them), the vulva is drawn open by at
//     most DRAWN to a side, no edge of the mesh round the hips is folded shut that was not (FOLD), and skin
//     that hardly goes with a thigh (the trunk) moves by no more than its share of the thigh's way;
//   - the leg let go is withLegPose's own body, bit for bit (level 0), with the figure's shift and lift.
//   node tools/check-leg-pose.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { prepareHuman, applyBodyStyle, withLegs, withStance, withLegPose, withArms, lowerBody } from '../src/human.js';
import { Legs, LEG_KEYS, LEG_LIMITS, flexLimit, legFrames, legJoints, poseLeg, centre, STEP, legRange, clampLeg, seatHeight } from '../src/legs.js';
import { Soft } from '../src/soft.js';
import { surfaceGrid, nearestOn, firstContact } from '../src/surface.js';
import { hipStrain } from '../src/strain.js';
import { intrusion } from './pose-metrics.mjs';
import { inside, armsAside } from '../src/reach.js';

// lazy: READ: degrees, a posed leg's angles read back off its skin; JUMP: a joint's move in one step (src/legs.js: STEP,
// and the foot's own turn where it clears the floor); INTO: the led leg stops GAP (3 mm, level 0) off the trunk and the
// standing leg, and where it starts nearer comes no nearer; PLANT: the standing foot's ball on the stage; OVER: the centre
// of the body from the middle of the standing sole (src/legs.js: ZONE, and half a centimetre); HANG: the raised leg's
// lowest skin under the hip (turned about the hip by its share, the buttock, 11 cm behind the hip, comes down 10.2 to
// 11 cm under it; spanning from the pelvis to the thigh and kept off the hip by the flesh under it, at most 9.4 cm in
// every stance); CARRIED: an edge's length from the knee down, the hip alone turned (the rounding of
// the shares leaves a few vertices of the foot two thousandths short of the whole turn: 2.6 mm at the toes); KEPT: the
// buttock's skin from the hip with both thighs raised (10 to 11 cm behind the hip as it stands; moved by its share of
// the thigh's way alone it came within 6.1 cm, the buttocks' undersides above the crotch); RECESS: the cleft's floor above the
// lowest skin under the seat bones (without the seat bones in the way: half a centimetre, a groove in a flat plate);
// DRAWN: m to a side (the rig's own shares draw the vulva 21 to 35 mm open); FOLD: edges (the rig's
// own shares: 51 to 83 in a stance)
const READ = .05, JUMP = STEP + .005, INTO = .001, PLANT = .0005, OVER = [.025, .065], FLOOR = 1e-4, HANG = .1, CARRIED = 4e-3, KEPT = .075, RECESS = .015, DRAWN = .015, FOLD = 12;
const read = name => JSON.parse(readFileSync(new URL('../public/' + name, import.meta.url)));
const H0 = prepareHuman(read('body.json')), rig = H0.legRig(), arm = H0.armRig();
const STANCES = ['natural', 'sway', 'wide', 'tiptoe', 'cross', 'stride'];
const mm = v => (1000 * v).toFixed(2), dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const add = (a, b) => a.map((x, c) => x + b[c]), lerp = (a, b, f) => a.map((x, c) => x + f * (b[c] - x));
const random = seed => () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
const zero = Object.fromEntries(LEG_KEYS.map(k => [k, 0]));
const rows = [];

// Raw poses include previous saves. They must stay finite even beyond the
// interactive turn limits, especially with the mature style's wider hips.
{
  const old = { ...zero, flex:90, abduct:45, turn:40, knee:95 };
  assert.deepEqual(legRange({...old,abduct:0}, 'turn'), LEG_LIMITS.turn);
  assert.deepEqual(legRange({...old,flex:0}, 'turn'), LEG_LIMITS.turn);
  assert.ok(clampLeg(old).turn < old.turn, 'The most stretched hip still accepts a full axial turn');
  for (const style of ['standard','full','mature']) {
    const base = style==='standard' ? H0 : applyBodyStyle(H0,style,read('bodies/'+style+'.json'));
    for (const st of STANCES) {
      const H=withStance(base,st), F=legFrames(rig,H);
      for (const S of ['L','R']) {
        const f=F[S], P=H.base0.slice();
        assert.equal(clampLeg(f.a,f.a).turn, f.a.turn);
        for (const flex of [75,90,110]) for (const abduct of [0,25,45]) for (const turn of [-35,25,35,40]) {
          P.set(H.base0);
          poseLeg(P,f,{...old,flex,abduct,turn});
          assert.ok(P.every(Number.isFinite), style+' '+st+' '+S+' '+[flex,abduct,turn]+': non-finite hip. Keep the projection origin inside its pad.');
        }
      }
    }
  }
  const saved={L:old}, view=withLegPose(H0,saved), held=new Legs(rig,H0,saved,view.base0);
  held.take('L');
  assert.equal(held.set({knee:96},'knee').turn,old.turn,'Picking up a saved knee changed the original hip turn');

  const start={L:{...old,flex:110,knee:110,abduct:0}}, P=withLegPose(H0,start).base0.slice();
  const sweep=new Legs(rig,H0,start,P);
  sweep.take('L');
  for(let i=0;i<60;i++) {
    sweep.set({...start.L,abduct:45},'abduct');
    sweep.settle(P);
  }
  assert.equal(sweep.a.L.abduct,45,'Apply the hip turn limit at each sweep step to avoid blocking abduction');
  assert.equal(sweep.a.L.turn,legRange(sweep.a.L,'turn')[1]);
}

// Loading a foot spreads the pad laterally without sliding its lowest point.
// Check the released pose as well as the moving leg.
for (const side of ['L','R']) {
  const f=legFrames(rig,H0)[side], P=H0.base0.slice(), {sole}=f.W;
  const width=()=>{
    let lo=Infinity,hi=-Infinity;
    for (const i of sole) if (P[3*i+1]<H0.floorY+.025) {
      lo=Math.min(lo,P[3*i]);hi=Math.max(hi,P[3*i]);
    }
    return hi-lo;
  };
  const start=width();
  poseLeg(P,f,f.a,f.W.list,1);
  const spread=width()-start;
  assert.ok(spread>.001 && spread<.004,side+' pad should widen smoothly under load');
  const heel=sole.reduce((a,b)=>H0.base0[3*a+1]<H0.base0[3*b+1]?a:b);
  assert.deepEqual(P.slice(3*heel,3*heel+3),H0.base0.slice(3*heel,3*heel+3));
  let calf=0;
  for (const i of f.W.cores.shin) calf=Math.max(calf,H0.base0[3*i+2]-P[3*i+2]);
  assert.ok(calf>.001 && calf<.003,side+' calf must contract under load');
  let arch=0,toes=0;
  for (const i of sole) {
    const o=3*i;
    if (f.W.toes[i]===1) toes=Math.max(toes,Math.abs(P[o]-H0.base0[o]));
    else arch=Math.max(arch,H0.base0[o+1]-P[o+1]);
  }
  assert.ok(arch>.001 && arch<.003 && toes>.0003 && toes<.003,side+' arch and toe pads should yield under load');
  const extended=H0.base0.slice(), bent=H0.base0.slice(), pointed=H0.base0.slice();
  poseLeg(extended,f,{...f.a,flex:70});
  poseLeg(bent,f,{...f.a,flex:70,knee:90});
  poseLeg(pointed,f,{...f.a,pitch:45});
  let quad=0,ankle=0;
  for (const i of f.W.cores.thigh) quad=Math.max(quad,f.s*(extended[3*i]-bent[3*i]));
  for (const i of f.W.cores.shin) ankle=Math.max(ankle,H0.base0[3*i+2]-pointed[3*i+2]);
  assert.ok(quad>.0005 && quad<.002 && ankle>.0005 && ankle<.002,side+' knee extension and toe point should engage the thigh and calf without shifting their pivots');
  console.log(side+' loaded sole spread '+mm(spread)+' mm, calf '+mm(calf)+' mm, arch '+mm(arch)+' mm, toes '+mm(toes)+' mm, active thigh '+mm(quad)+' mm, calf '+mm(ankle)+' mm');
}

// A fast diagonal pass crosses both skins of a thin obstacle in one step.
// Use the entry face, even when no face is within one grid cell of the end.
{
  const P = [0,0,0, .1,0,0, 0,.1,0, 0,0,-.005, .1,0,-.005, 0,.1,-.005];
  const grid = surfaceGrid(P, [[3,5,4],[0,1,2]], null, .024), hit = new Float64Array(5);
  assert.ok(firstContact(grid, .01,.01,.04, .05,.02,-.04,hit) && hit[0] === .5 && hit[4] === 1);
  assert.ok(!firstContact(grid, .09,.09,.04, .1,.09,-.04,hit), 'Missing a triangle must not create a contact');
}

// The support stays fixed while either ankle is moved. In a supine pose
// the ground normal is local +z. In a kneel the shin can touch before the foot.
for (const kind of ['sit','kneel','lie']) {
  const F=legFrames(rig,H0), axis=kind==='lie' ? 2 : 1;
  const angles=S=>({...F[S].a,abduct:3,flex:kind==='sit'?90:0,knee:kind==='sit'?90:kind==='kneel'?91.2:0,pitch:kind==='kneel'?50:0});
  const pose={L:angles('L'),R:angles('R')}, view=withLegPose(H0,pose);
  let low=Infinity, seat=Infinity;
  const B=view.base3;
  for (let i=0;i<B.length;i+=3) {
    low=Math.min(low,B[i+axis]);
    // As in bodyNow, hanging fingertips must not set the stool height.
    if (B[i+2]<.26 && Math.abs(B[i])<.175 && !view.reaction.armMask[i/3]) seat=Math.min(seat,B[i+1]);
  }
  const lift=view.floorY-low+.001, support={...view,support:kind,lift,seatY:seat+lift+.001,seatZ:.26};
  if (kind==='sit') {
    const soft=new Soft(lowerBody(support),.5), matrix={elements:[1,0,0,0,0,1,0,0,0,0,1,0,0,lift,0,1]};
    soft.body=support; soft.setSupport(0,0,true); soft.place(matrix);
    const contact=P=>{
      let count=0;
      for (const i of soft.active) {
        const o=3*i;
        if(P[o+1]-seatHeight(support,P[o],P[o+2])<.0001)count++;
      }
      return count;
    };
    const before=contact(soft.pos);
    for(let i=0;i<120;i++)soft.step(1/120,matrix);
    const after=contact(soft.pos);
    assert.ok(after>before,'The seated contact patch did not broaden under load');
    assert.equal(seatHeight(support,.2,0),support.floorY,'Outside the elliptical seat the floor must remain available');
    assert.ok(soft.active.every(i=>soft.pos[3*i+1]>=seatHeight(support,soft.restL[3*i],soft.restL[3*i+2])-1e-6),'Seated tissue penetrates its support');
    console.log('seat contacts',before,'→',after);
  }
  for (const S of ['L','R']) {
    const P=view.base0.slice(), kneeLegs=new Legs(rig,H0,pose,P,support);
    const knee=kneeLegs.take(S).knee, goal=add(knee,[S==='L' ? .12 : -.12,.08,.1]);
    for (let q=0;q<20;q++) {
      kneeLegs.toKnee(goal); kneeLegs.settle(P);
      if (kneeLegs.held || !kneeLegs.capped) break;
    }
    assert.ok(dist(kneeLegs.joints().knee,knee)>.05,kind+' '+S+' knee stuck at support');
    const legs=new Legs(rig,H0,pose,view.base0,support);
    const start=legs.take(S).ankle, other=legs.J[legs.other].ankle.slice();
    const up=add(start,[S==='L' ? .12 : -.12,.08,.1]), down=start.slice(); down[axis]-=.2;
    for (const point of [up,down]) {
      for (let q=0;q<24;q++) {
        legs.toAnkle(point); legs.settle(P);
        if (legs.held || !legs.capped) break;
      }
      assert.equal(legs.lift,lift);
      assert.deepEqual(legs.J[legs.other].ankle,other);
      assert.ok(!('lift' in legs.pose()),'A support must not turn into a hanging stance');
      if (point===up) assert.ok(dist(legs.joints().ankle,up)<.005,kind+' '+S+' ankle stuck');
      for (const i of rig[S].list) if (rig[S].thigh[i] >= .5) {
        const o=3*i+axis;
        assert.ok(P[o]>=Math.min(view.floorY-lift,view.base0[o])-FLOOR,kind+' '+S+' through floor');
      }
    }
  }
}
console.log('Diagonal crossing and supported knee and ankle drags OK (sit, kneel, lie, both sides)');

// ---- the rig ----------------------------------------------------------------------------------------------------------
{
  const armOwn = new Uint8Array(rig.n0); for (const S of ['L', 'R']) for (const v of arm.lists[S]) if (v < rig.n0) armOwn[v] = 1;
  for (const S of ['L', 'R']) for (const v of rig[S].list) { assert.ok(!armOwn[v], `leg ${S} vertex ${v} is an arm's too`); assert.ok(rig.L.thigh[v] + rig.R.thigh[v] <= 1 + 1e-6, `vertex ${v} turns with both legs by more than its whole`); }
  for (const part of ['thigh', 'shin', 'foot', 'toes']) { let l = 0, r = 0; for (let v = 0; v < rig.n0; v++) { l += rig.L[part][v]; r += rig.R[part][v]; } assert.ok(Math.abs(l - r) < 1e-3 * l, `${part}: the right leg's shares are not the left one's (${l} / ${r})`); }
  // the page draws a led leg through the pull reaction's leg entries (src/app/figure.js: writeReaction, addLegDrag)
  const R = H0.reaction, entry = new Uint8Array(rig.n0); for (const k of R.legEntries) entry[R.idx[k]] = 1;
  for (const S of ['L', 'R']) for (const part of ['thigh', 'aside', 'shin', 'foot', 'toes']) for (let v = 0; v < rig.n0; v++) assert.ok(!rig[S][part][v] || entry[v], `leg ${S}: vertex ${v} turns with the ${part} but the page does not draw it while the leg is led: leave it out of the rig (tools/build-body.mjs: legRigAsset)`);
  rows.push(`rig: ${rig.L.list.length} vertices a leg, none an arm's, each drawn while the leg is led`);
}

// ---- a pose: nothing at the stance's own angles, the angles read back, each angle's direction --------------------------
for (const st of STANCES) {
  const H = withStance(H0, st), F = legFrames(rig, H);
  const same = withLegPose(H, { L: { ...F.L.a }, R: { ...F.R.a }, shift: [0, 0] });
  let worst = 0; for (let i = 0; i < H.base0.length; i++) worst = Math.max(worst, Math.abs(same.base0[i] - H.base0[i]));
  assert.ok(worst < 1e-6, `${st}: a pose at the stance's own angles moves a vertex ${mm(worst)} mm`);
  const r = random(11 + st.length); let off = 0;
  for (let k = 0; k < 6; k++) {
    const pose = {}; for (const S of ['L', 'R']) { const a = {}; for (const key of LEG_KEYS) { const [lo, hi] = LEG_LIMITS[key]; a[key] = lo + r() * ((key === 'flex' ? 80 : hi) - lo); } pose[S] = a; }
    const back = legFrames(rig, withLegPose(H, { ...pose, shift: [0, 0] }));
    for (const S of ['L', 'R']) for (const key of LEG_KEYS) off = Math.max(off, Math.abs(back[S].a[key] - pose[S][key]));
  }
  assert.ok(off < READ, `${st}: a posed leg's angles read back ${off.toFixed(3)} degrees off`);
  rows.push(`${st}: its own angles move ${worst.toExponential(1)} m; random poses read back within ${off.toFixed(4)}°`);
}
{
  const H = withStance(H0, 'natural'), F = legFrames(rig, H), at = (S, a) => legJoints(F[S], { ...zero, ...a }), J0 = { L: at('L', {}), R: at('R', {}) };
  // [angle, joint, axis, sign for the left leg, mirrored on the right for x]: what a positive angle does
  const ways = [['flex', 'knee', 2, 1], ['abduct', 'knee', 0, 1], ['knee', 'ankle', 2, -1], ['pitch', 'toe', 1, -1], ['out', 'toe', 0, 1]];
  for (const [key, joint, axis, sign] of ways) for (const S of ['L', 'R']) {
    const d = at(S, { [key]: 20 })[joint][axis] - J0[S][joint][axis], want = sign * (axis === 0 && S === 'R' ? -1 : 1);
    assert.ok(d * want > .005, `${key} +20° moves the ${S} ${joint} ${mm(d)} mm along axis ${axis}`);
  }
  // the thigh's turn outward: the toes go out; the toes up: the foot's turn changes about the foot's left-right line only
  for (const S of ['L', 'R']) { const d = at(S, { turn: 20 }).toe[0] - J0[S].toe[0]; assert.ok(d * (S === 'L' ? 1 : -1) > .005, `turn +20° moves the ${S} toes ${mm(d)} mm`); }
  let mirror = 0;
  for (const a of [{ flex: 40, abduct: 20, turn: 10, knee: 60, pitch: 15, out: 10, tilt: 5 }, { flex: -15, abduct: -10, turn: -20, knee: 20 }]) {
    const l = at('L', a), r = at('R', a); for (const j of ['knee', 'ankle', 'toe']) mirror = Math.max(mirror, dist(l[j], [-r[j][0], r[j][1], r[j][2]]) - dist(J0.L[j], [-J0.R[j][0], J0.R[j][1], J0.R[j][2]]));
  }
  assert.ok(mirror < .001, `the right leg is not the left one's mirror image (${mm(mirror)} mm)`);
  rows.push(`directions: each angle moves its joint its own way; right against left within ${mm(mirror)} mm`);
}

// Hip diagram: only relative abduction produces traction. Mirroring a pose
// reverses the bias, and a pure lift or common sideways swing leaves no load.
{
  const field = new Float32Array(8);
  for (const st of STANCES) {
    const F = legFrames(rig, withStance(H0, st));
    const set = (l,r) => hipStrain(field,F,{...zero,abduct:l},{...zero,abduct:r});
    let last = -Infinity;
    for (let a=-20; a<=45; a++) {
      set(a,a);
      assert.ok(field.every(Number.isFinite) && field[3]>last && field[7]===0, st+': symmetric spread must increase smoothly without a lateral bias');
      last=field[3];
    }
    set(30,0); const bias=field[7]; set(0,30);
    assert.ok(bias>0 && field[7]===-bias, st+': unilateral hip load must follow the moving side');
    set(15,-15); assert.equal(field[3],0);
    hipStrain(field,F,{...zero,flex:85,turn:25},zero);
    assert.equal(field[3],0, st+': flexion or rotation alone cannot spread the hips');
  }
}

// Closing after a lift can touch above the old knee probes. Measure both
// actual thigh surfaces independently of which vertices the solver sampled.
{
  const H=withStance(H0,'wide');
  let peak=0;
  for (const S of ['L','R']) {
    const O=S==='L'?'R':'L', legs=new Legs(rig,H), P=H.base0.slice();
    legs.take(S);
    for (const goal of [{flex:30,knee:45,abduct:28},{abduct:-20},{turn:24},{turn:-30},{flex:8,abduct:-20},{flex:65,knee:80,abduct:-20}]) {
      for (let k=0;k<55;k++) {
        const was=legs.a[S]; legs.set(goal);
        if (!legs.settle(P) && legs.a[S]===was) break;
      }
      const d=intrusion(P,rig.faces,v=>rig[S].thigh[v]>.6 && !rig[S].shin[v],v=>rig[O].thigh[v]>.6);
      peak=Math.max(peak,d.depth);
      assert.ok(d.depth<=INTO, S+': upper thigh enters the other leg by '+mm(d.depth)+' mm. Include the medial hip in the opposite-leg probes.');
    }
  }
  rows.push('hip adduction and rotation: maximum thigh overlap '+mm(peak)+' mm');
}

// Dragging the two abduction sliders in succession must not pin the last
// support foot to the ground. Its temporary bend clears the floor throughout.
{
  let sink=0, step=0;
  for (const st of STANCES) {
    const H=withStance(H0,st), P=H.base0.slice();
    let pose=null;
    for (const S of ['L','R']) {
      const legs=new Legs(rig,H,pose,P);
      legs.take(S);
      for(let n=0;n<80;n++){
        const before=legs.joints();
        legs.set({...legs.start,abduct:25},'abduct');
        legs.settle(P);
        const after=legs.joints();
        step=Math.max(step,dist(before.ankle,after.ankle),dist(before.knee,after.knee));
        sink=Math.max(sink,H.floorY-legs.lift-legs.low(P,S));
        if (!legs.capped && legs.still) break;
      }
      assert.equal(legs.a[S].abduct,25,st+' '+S+': the outward sweep is blocked. Check the knee and foot clearance during the transition through vertical.');
      if (pose) {
        assert.deepEqual(legs.a.L,pose.L,st+': the first leg moved');
        assert.equal(legs.lift,withLegPose(H,pose).poseLift,st+': a free sweep changed body height');
      }
      pose=legs.pose();
    }
  }
  assert.ok(sink<=FLOOR && step<=JUMP,'The abduction sweep sank through the floor or jumped over a joint step');
  rows.push('two outward sweeps in every stance: maximum sole penetration '+mm(sink)+' mm, joint step '+mm(step)+' mm');
}

// Side silhouette of the raised thigh. Sample the refined surface in the
// hip-to-knee frame so a change of body size or stance does not tilt the result.
{
  let smallest=Infinity, largest=0, trough=0;
  for (const style of ['standard','full','mature']) {
    const base=style==='standard'?H0:applyBodyStyle(H0,style,read('bodies/'+style+'.json'));
    for (const thigh of [-1,0,1]) for (const stance of ['natural','sway']) for (const S of ['L','R']) {
      const N=withLegs(base,{thigh}), H=withStance(N,stance), F=legFrames(H.legRig(),H);
      const B=withLegPose(H,{[S]:{...F[S].a,flex:90,knee:95,abduct:7}});
      const side=S==='L'?'left':'right', hip=B.landmarks[side+'Hip'].position, root=N.landmarks[side+'Hip'].position;
      const knee=B.landmarks[side+'Knee'].position, y=knee[1]-hip[1], z=knee[2]-hip[2], span=Math.hypot(y,z);
      const P=B.base3, X=N.base3, top=new Float64Array(9);
      for(let i=0;i<P.length;i+=3) {
        if(Math.abs(X[i]-root[0])>.059 || X[i+1]>root[1]-.065)continue;
        const a=P[i+1]-hip[1], b=P[i+2]-hip[2], t=(y*a+z*b)/(span*span);
        const j=Math.round((t-.30)/.04);
        if(j>=0 && j<=8 && Math.abs(t-(.30+.04*j))<=.007) top[j]=Math.max(top[j],(z*a-y*b)/span);
      }
      const arc=top.map((v,j)=>v-top[0]-(top[8]-top[0])*j/8), peak=Math.max(...arc), low=Math.min(...arc);
      assert.ok(top.every(v=>v>0) && peak>.001 && peak<.006 && low>-.001,
        style+' '+stance+' thigh '+thigh+' '+S+': raised thigh crest '+mm(peak)+' mm, trough '+mm(low)+' mm. Check the hip-to-thigh blend in poseLeg, before fitting any cuff.');
      smallest=Math.min(smallest,peak); largest=Math.max(largest,peak); trough=Math.min(trough,low);
    }
  }
  rows.push('raised thigh front: crest '+mm(smallest)+'–'+mm(largest)+' mm, worst trough '+mm(trough)+' mm');
}

// ---- the thigh raised: the buttock stretches, it does not hang ---------------------------------------------------------
// With the knee raised (the hip bent 85 and 110 degrees, the knee 95), the leg's lowest skin under the hip (from 4 cm
// behind it to 6 cm before it) against the thigh's underside further on (18 to 28 cm before the hip).
{
  let deep = 0, thin = Infinity;
  for (const st of STANCES) for (const flex of [85, 110]) for (const S of ['L', 'R']) {
    const H = withStance(H0, st), F = legFrames(rig, H), W = rig[S];
    const P = withLegPose(H, { L: { ...F.L.a }, R: { ...F.R.a }, [S]: { ...F[S].a, flex, knee: 95 }, shift: [0, 0] }).base0;
    // the hip as posed: skin that turns with neither thigh tells how the whole body was moved
    let ref = 0; while (rig.L.thigh[ref] || rig.R.thigh[ref]) ref++;
    const hip = F[S].hip.map((x, c) => x + P[3 * ref + c] - H.base0[3 * ref + c]);
    let seat = -Infinity, under = -Infinity;
    for (const v of W.list) {
      if (!W.thigh[v] || W.shin[v]) continue;
      const z = P[3 * v + 2] - hip[2], y = hip[1] - P[3 * v + 1];
      if (z > -.04 && z < .06) seat = Math.max(seat, y); if (z > .18 && z < .28) under = Math.max(under, y);
    }
    assert.ok(seat < HANG, `${st}: with the ${S} thigh raised ${flex}°, the buttock hangs ${mm(seat)} mm under the hip: skin that turns with the thigh only in part swung down about the hip instead of stretching (src/legs.js: swing)`);
    assert.ok(seat > under, `${st}: with the ${S} thigh raised ${flex}°, the thigh is ${mm(under - seat)} mm thinner at its root than further on: the stretched skin was drawn in too far (src/legs.js: swing)`);
    deep = Math.max(deep, seat); thin = Math.min(thin, seat - under);
  }
  // the hip alone turned: what turns with the shin is carried as it is, no edge of it longer or shorter
  let bent = 0;
  for (const st of STANCES) for (const S of ['L', 'R']) {
    const H = withStance(H0, st), F = legFrames(rig, H), W = rig[S], len = (Q, a, b) => dist([Q[3 * a], Q[3 * a + 1], Q[3 * a + 2]], [Q[3 * b], Q[3 * b + 1], Q[3 * b + 2]]);
    const P = withLegPose(H, { L: { ...F.L.a }, R: { ...F.R.a }, [S]: { ...F[S].a, flex: 100 }, shift: [0, 0] }).base0;
    for (const f of rig.faces) for (let e = 0; e < f.length; e++) { const a = f[e], b = f[(e + 1) % f.length]; if (W.shin[a] && W.shin[b]) bent = Math.max(bent, Math.abs(len(P, a, b) - len(H.base0, a, b))); }
  }
  assert.ok(bent < CARRIED, `with the hip alone turned, an edge of the skin from the knee down changes by ${mm(bent)} mm: that skin turns with the thigh wholly and is not to be stretched (src/legs.js: swing)`);
  rows.push(`raised thigh: the buttock at most ${mm(deep)} mm under the hip, the root at least ${mm(thin)} mm below the thigh's underside; from the knee down no edge changes by more than ${mm(bent)} mm`);
}

// ---- both thighs raised: the crotch stays with the pelvis, the buttocks keep their flesh and part --------------------------
// The hips bent 95 degrees and spread 40, the knees bent 100, in every stance.
{
  const J = read('body.json'), first = J.pelvis.firstVertex, faces = J.faces, N0 = H0.base0, held = [];
  for (let v = 0; v < rig.n0; v++) if (Math.abs(N0[3 * v]) < (v >= first ? .004 : 1e-3)) held.push(v);
  for (const v of held) assert.ok(!rig.L.aside[v] && !rig.R.aside[v], `vertex ${v} (${v >= first ? 'the pelvic detail' : 'skin'} on the mid plane) goes with a thigh by ${rig.L.aside[v]} / ${rig.R.aside[v]}: the pelvis holds it (tools/build-body.mjs: legRigAsset)`);
  for (const S of ['L', 'R']) for (let v = 0; v < rig.n0; v++) assert.ok(rig[S].aside[v] >= rig[S].thigh[v], `leg ${S}: vertex ${v} goes less of the thigh's way across the body than of its way in all`);
  const normal = (X, f) => { const a = 3 * f[0], b = 3 * f[1], c = 3 * f[2], u0 = X[b] - X[a], u1 = X[b + 1] - X[a + 1], u2 = X[b + 2] - X[a + 2], v0 = X[c] - X[a], v1 = X[c + 1] - X[a + 1], v2 = X[c + 2] - X[a + 2], n = [u1 * v2 - u2 * v1, u2 * v0 - u0 * v2, u0 * v1 - u1 * v0], l = Math.hypot(...n) || 1; return n.map(x => x / l); };
  const shut = (X, f, g) => { const a = normal(X, f), b = normal(X, g); return a[0] * b[0] + a[1] * b[1] + a[2] * b[2] < -.5; };
  const edges = new Map(); faces.forEach((f, k) => f.forEach((a, i) => { const b = f[(i + 1) % f.length], key = a < b ? a * rig.n0 + b : b * rig.n0 + a; if (!edges.has(key)) edges.set(key, []); edges.get(key).push(k); }));
  let near = Infinity, moved = 0, slight = 0, parted = Infinity, drawn = 0, folded = 0;
  for (const st of STANCES) {
    const H = withStance(H0, st), F = legFrames(rig, H), N = H.natural ?? H, up = { flex: 95, abduct: 40, turn: 10, knee: 100 };
    const P = withLegPose(H, { L: { ...F.L.a, ...up }, R: { ...F.R.a, ...up }, shift: [0, 0] }).base0;
    let ref = 0; while (rig.L.aside[ref] || rig.R.aside[ref]) ref++;
    const d = [0, 1, 2].map(c => P[3 * ref + c] - H.base0[3 * ref + c]);
    for (const v of held) for (let c = 0; c < 3; c++) moved = Math.max(moved, Math.abs(P[3 * v + c] - H.base0[3 * v + c] - d[c]));
    // skin that hardly goes with a thigh (the trunk, up to the ribs) goes no further than its share of the thigh's way:
    // under twice its distance from the hip
    for (let v = 0; v < rig.n0; v++) {
      const u = rig.L.aside[v] + rig.R.aside[v]; if (!u || u > .05) continue;
      const o = 3 * v, at = [H.base0[o], H.base0[o + 1], H.base0[o + 2]], went = dist([P[o] - d[0], P[o + 1] - d[1], P[o + 2] - d[2]], at), most = 2 * u * Math.max(dist(at, F.L.hip), dist(at, F.R.hip)) + 1e-6;
      assert.ok(went <= most, `${st}: with both thighs raised, vertex ${v} (${(1000 * u).toFixed(0)} thousandths of a thigh's way) moves ${mm(went)} mm, more than its share of the thigh's way (${mm(most)} mm): skin was set by what the stance is not (src/legs.js: swing)`);
      slight = Math.max(slight, went);
    }
    // sideways from the mid plane (as the natural stance has the skin): beside it behind the vulva, under the hip (the
    // buttocks' inner faces at the anus' height), and the pelvic detail from the vulva forward
    // (the cleft's floor: what the pelvis holds 2.5 to 6 cm behind the hips, under them; the pads: the legs' skin 2 to 9 cm
    // off the mid plane that lies 1 to 6 cm behind the hips as posed)
    const hip0 = N.landmarks.leftHip.position, ac = F.L.across; let floor = Infinity, pad = Infinity, most = 0;
    for (let v = 0; v < rig.n0; v++) {
      const o = 3 * v, x = N.base0[o], y = N.base0[o + 1] - hip0[1], z = N.base0[o + 2] - hip0[2], side = Math.sign(x) * ((P[o] - H.base0[o] - d[0]) * ac[0] + (P[o + 1] - H.base0[o + 1] - d[1]) * ac[1] + (P[o + 2] - H.base0[o + 2] - d[2]) * ac[2]);
      if (Math.abs(x) < (v >= first ? .004 : 1e-3) && y < 0 && z < -.025 && z > -.06) floor = Math.min(floor, P[o + 1] - d[1] - F.L.hip[1]);
      if (Math.abs(x) > .02 && Math.abs(x) < .09 && (rig.L.aside[v] || rig.R.aside[v]) && !rig.L.shin[v] && !rig.R.shin[v]) { const back = P[o + 2] - d[2] - F.L.hip[2]; if (back < -.01 && back > -.06) pad = Math.min(pad, P[o + 1] - d[1] - F.L.hip[1]); }
      if (v >= first && z > -.005) most = Math.max(most, side);
    }
    const open = floor - pad;
    assert.ok(open >= RECESS, `${st}: with both thighs raised and spread, the cleft's floor lies ${mm(open)} mm above the pads under the seat bones: the buttocks' undersides are drawn up level with it, a flat plate with a groove (src/legs.js: swing, SEAT, PAD)`);
    assert.ok(most <= DRAWN, `${st}: with both thighs raised and spread, the vulva is drawn ${mm(most)} mm open to a side (tools/build-body.mjs: legRigAsset, FRONT, REACH)`);
    parted = Math.min(parted, open); drawn = Math.max(drawn, most);
    // edges of the mesh round the hips (not the legs from the knee down) folded shut: their faces more than 120 degrees
    // apart, that were not as the stance has them
    const round = f => f.some(v => Math.abs(N.base0[3 * v]) < .12 && Math.abs(N.base0[3 * v + 1] - hip0[1]) < .14) && f.every(v => !rig.L.shin[v] && !rig.R.shin[v]); let folds = 0;
    for (const [, pair] of edges) { if (pair.length !== 2) continue; const f = faces[pair[0]], g = faces[pair[1]]; if (round(f) && round(g) && shut(P, f, g) && !shut(H.base0, f, g)) folds++; }
    assert.ok(folds <= FOLD, `${st}: with both thighs raised, ${folds} edges round the hips are folded shut: the skin between the pelvis and a thigh lies over itself (tools/build-body.mjs: legRigAsset; src/legs.js: swing)`);
    folded = Math.max(folded, folds);
    for (const S of ['L', 'R']) {
      const W = rig[S], hip0 = N.landmarks[S === 'L' ? 'leftHip' : 'rightHip'].position, hip = F[S].hip.map((x, c) => x + d[c]);
      for (const v of W.list) {
        if (W.thigh[v] === 1 || W.shin[v]) continue;
        const o = 3 * v, r0 = dist([N.base0[o], N.base0[o + 1], N.base0[o + 2]], hip0); if (r0 < .1 || N.base0[o + 2] > hip0[2] - .02) continue;
        const r = dist([P[o], P[o + 1], P[o + 2]], hip);
        assert.ok(r > KEPT, `${st}: with both thighs raised, skin of the ${S} buttock (vertex ${v}, ${mm(r0)} mm from the hip as it stands) lies ${mm(r)} mm from the hip: the flesh round the joint was cut through (src/legs.js: swing)`);
        near = Math.min(near, r);
      }
    }
  }
  assert.ok(moved < 1e-6, `with both thighs raised, skin the pelvis holds moves ${mm(moved)} mm`);
  rows.push(`both thighs raised: ${held.length} vertices the pelvis holds stay (${moved.toExponential(1)} m); the buttocks' skin no nearer the hip than ${mm(near)} mm (${mm(KEPT)}), the cleft's floor at least ${mm(parted)} mm above the pads (${mm(RECESS)}), the vulva drawn at most ${mm(drawn)} mm (${mm(DRAWN)}), at most ${folded} edges folded shut (${FOLD}); skin with under a twentieth of a thigh's way moves at most ${mm(slight)} mm`);
}

// ---- drags ------------------------------------------------------------------------------------------------------------
function drags(legs, S) {
  const s = S === 'L' ? 1 : -1, J = legs.joints(), A = J.ankle, K = J.knee, m = ([x, y, z]) => [s * x, y, z];
  const out = {
    'lifted out to the side': [A, add(A, m([.12, .1, 0])), add(A, m([.35, .3, 0]))],
    'forward and up': [A, add(A, [0, .08, .15]), add(A, [0, .45, .4])],
    'back': [A, add(A, [0, .06, -.15]), add(A, [0, .3, -.4])],
    'across the other leg': [A, add(A, m([-.05, .05, .12])), add(A, m([-.3, .08, .15]))],
    'into the floor': [A, add(A, m([.1, .1, .1])), add(A, m([.15, -.3, .1]))],
    'out of reach': [A, add(A, m([.9, .2, .5]))],
    'lifted and put back': [A, add(A, m([.02, .12, .02])), A],
    'the knee, forward then out': ['knee', add(K, [0, .2, .3]), add(K, m([.3, .15, .1]))],
  };
  for (let k = 0; k < 3; k++) { const r = random(31 + k), pts = [A]; for (let j = 0; j < 4; j++) pts.push(add(A, m([(r() - .3) * .5, r() * .5, (r() - .4) * .7]))); out['random ' + (k + 1)] = pts; }
  return out;
}
const steps = pts => { const out = []; for (let k = 1; k < pts.length; k++) { const n = Math.max(1, Math.ceil(dist(pts[k], pts[k - 1]) / .015)); for (let j = 1; j <= n; j++) out.push(lerp(pts[k - 1], pts[k], j / n)); } return out; };
const hit = new Float64Array(5);
let deepest = 0, jumpest = 0, planted = 0, count = 0, over = [0, 0], poses = 0, others = 0;
for (const st of STANCES) for (const S of ['L', 'R']) {
  const H = withStance(H0, st), O = S === 'L' ? 'R' : 'L', W = rig[S];
  for (const name of (() => { const l = new Legs(rig, H); l.take(S); return Object.keys(drags(l, S)); })()) {
    // the full set in the natural and the S-shaped stances, three drags in the others
    if (st !== 'natural' && st !== 'sway' && !['lifted out to the side', 'lifted and put back', 'random 1'].includes(name)) continue;
    const legs = new Legs(rig, H), start = legs.take(S), lay = H.base0.slice(), id = `${st} ${S}, ${name}`;
    let pts = drags(legs, S)[name]; const knee = pts[0] === 'knee'; if (knee) pts = [start.knee, ...pts.slice(1)];
    legs.settle(lay);
    const from = legs.F[S].a, base = { ...legs.a[O] }, world = () => { const t = legs.J[O].toe; return [legs.cos * t[0] - legs.sin * t[1] + legs.shift[0], t[2] + legs.shift[1]]; }, w0 = world();
    let last = legs.joints(), n = 0;
    const each = () => {
      const a = legs.a[S], J = legs.joints(); count++;
      for (const key of LEG_KEYS) {
        let [lo, hi] = LEG_LIMITS[key]; if (key === 'flex') hi = flexLimit(a.knee);
        assert.ok(a[key] >= Math.min(lo, from[key]) - 1e-6 && a[key] <= Math.max(hi, from[key]) + 1e-6, `${id}: ${key} ${a[key].toFixed(2)} outside its limits at step ${n}`);
      }
      const jump = Math.max(dist(J.knee, last.knee), dist(J.ankle, last.ankle)); jumpest = Math.max(jumpest, jump); last = J;
      assert.ok(jump <= JUMP, `${id}: a joint jumps ${mm(jump)} mm at step ${n}`);
      const floor = legs.low(lay, O), led = legs.low(lay, S);
      assert.ok(led >= floor - FLOOR, `${id}: the led foot is ${mm(floor - led)} mm under the floor at step ${n}`);
      assert.ok(Math.abs(legs.floorY - Math.min(floor, led) - legs.lift) < 1e-9, `${id}: the lowest sole is not on the floor at step ${n}`);
      const w = world(), slip = Math.hypot(w[0] - w0[0], w[1] - w0[1]); planted = Math.max(planted, slip);
      assert.ok(slip <= PLANT, `${id}: the standing foot slips ${mm(slip)} mm on the stage at step ${n}`);
      if (n % 4 === 0) {
        // the body round the led leg as it is now: the trunk and the other leg
        const grid = surfaceGrid(lay, rig.faces, v => W.thigh[v] < .05 && H.arm0[v] < .05, .03);
        for (const v of legs.probes) if (nearestOn(grid, lay[3 * v], lay[3 * v + 1], lay[3 * v + 2], .03, hit, true) && inside(hit)) {
          deepest = Math.max(deepest, hit[0]);
          assert.ok(hit[0] <= INTO, `${id}: the led leg is ${mm(hit[0])} mm inside the body at step ${n} (vertex ${v})`);
        }
      }
    };
    const lead = p => { const was = legs.a[S], now = knee ? legs.toKnee(p) : legs.toAnkle(p); return LEG_KEYS.some(key => now[key] !== was[key]); };
    for (const p of steps(pts)) { n++; lead(p); legs.settle(lay); each(); }
    // the pointer rests (the page leads the leg on while anything moves: src/app/figure.js stepLegDrag), then lets go: the
    // weight settles, and the pose is withLegPose's own body
    for (let it = 0, p = pts[pts.length - 1]; it < 120; it++) { const led = lead(p), stood = legs.settle(lay); n++; each(); if (!led && !stood) break; }
    for (let it = 0; it < 80 && legs.settle(lay); it++) { n++; each(); }
    const lifted = legs.low(lay, S) - legs.low(lay, O);
    if (lifted > .035) {
      const mid = [0, 0, 0]; legs.low(lay, O, mid); const c = centre(lay, rig.faces), ex = Math.abs(c[0] - mid[0]), ez = Math.abs(c[2] - mid[2]);
      over = [Math.max(over[0], ex), Math.max(over[1], ez)];
      assert.ok(ex <= OVER[0] && ez <= OVER[1], `${id}: let go, the centre of the body is ${mm(ex)} / ${mm(ez)} mm off the standing sole`);
      if (base.knee >= 10) {
        const a = legs.a[O], up = legs.J[O].Rf, tilt = Math.acos(Math.min(1, legs.sin * up[1] + legs.cos * up[4])) * 180 / Math.PI;
        assert.ok(a.knee < 1, `${id}: the idle leg stands with its knee bent ${a.knee.toFixed(1)}°`);
        assert.ok(tilt < 1, `${id}: the idle leg stands on a foot tilted ${tilt.toFixed(2)}°`);
      }
    }
    if (name === 'lifted and put back') {
      for (const key of LEG_KEYS) assert.ok(Math.abs(legs.a[O][key] - base[key]) < .05, `${id}: put back, the standing leg's ${key} is ${legs.a[O][key].toFixed(2)}, not ${base[key].toFixed(2)}`);
      assert.ok(dist(legs.joints().ankle, start.ankle) < .002, `${id}: put back, the ankle is ${mm(dist(legs.joints().ankle, start.ankle))} mm from where it stood`);
    }
    const pose = legs.pose(), view = withLegPose(H, pose); poses++;
    let off = 0; for (let i = 0; i < lay.length; i++) off = Math.max(off, Math.abs(view.base0[i] - lay[i]));
    assert.equal(off, 0, `${id}: let go, withLegPose's body is ${mm(off)} mm from the dragged one`);
    assert.ok(Math.abs(view.poseLift - legs.lift) < 1e-6 && Math.abs(view.poseShift - (H.poseShift ?? 0) - legs.shift[0]) < 1e-12 && Math.abs(view.poseShiftZ - legs.shift[1]) < 1e-12, `${id}: let go, the figure stands elsewhere (lift ${mm(view.poseLift - legs.lift)} mm)`);
    assert.equal(view.raised, lifted > .005 ? (S === 'L' ? 'left' : 'right') : lifted < -.005 ? (O === 'L' ? 'left' : 'right') : null, `${id}: the raised leg`);
    for (const [mark, j] of [[S === 'L' ? 'leftKnee' : 'rightKnee', 'knee'], [S === 'L' ? 'leftAnkle' : 'rightAnkle', 'ankle']]) assert.ok(dist(view.landmarks[mark].position, legs.joints()[j]) < 1e-9, `${id}: let go, the ${j}'s landmark is off`);
    // The other leg taken while this one is in the air: nothing stands. Taking it moves nothing; led forward and up it
    // goes there, the first leg and the figure's place and height as they were, no foot under the floor; let go, the body
    // is withLegPose's own, hanging at that height with both legs riding (raised: 'both'); led down again it stops on the
    // floor, and only the first leg is in the air.
    // (where the leg could be lifted: the crossed stance's rear leg is held by the one crossed in front of it)
    if (name === 'lifted out to the side' && lifted > .035) {
      const next = new Legs(rig, H, pose, view.base0), was = { L: { ...next.a.L }, R: { ...next.a.R } }, lay2 = view.base0.slice(), id2 = `${id}, then the other leg`;
      const kept = what => { for (const key of LEG_KEYS) assert.equal(next.a[S][key], was[S][key], `${id2} ${what}: the first leg's ${key} moves`); assert.deepEqual([next.shift, next.lift], [pose.shift, view.poseLift], `${id2} ${what}: the figure moves`); };
      const over = side => next.low(lay2, side) + next.lift - next.floorY;
      const A = next.take(O).ankle; others++;
      assert.ok(next.free, `${id2}: with the first foot ${mm(lifted)} mm up nothing stands`);
      for (const key of LEG_KEYS) assert.equal(next.a[O][key], was[O][key], `${id2}: taking it moves its ${key}`);
      const up = add(A, [0, .15, .1]);
      for (const p of [...steps([A, up]), ...Array(40).fill(up)]) { next.toAnkle(p); assert.equal(next.settle(lay2), false, `${id2}: the weight moves with no foot on the floor`); kept('led up'); assert.ok(over(O) >= -FLOOR, `${id2}: its foot is ${mm(-over(O))} mm under the floor`); }
      assert.ok(dist(next.joints().ankle, up) < .002, `${id2}: led forward and up 18 cm, its ankle stops ${mm(dist(next.joints().ankle, up))} mm short`);
      const both = next.pose(), hung = withLegPose(H, both);
      let off2 = 0; for (let i = 0; i < lay2.length; i++) off2 = Math.max(off2, Math.abs(hung.base0[i] - lay2[i]));
      assert.equal(off2, 0, `${id2}: let go, withLegPose's body is ${mm(off2)} mm from the dragged one`);
      assert.ok(over(O) > .035 && over(S) > .035 && hung.raised === 'both' && hung.poseLift === view.poseLift && both.stand === null, `${id2}: let go, the figure must hang as it was with both feet up (${mm(over(S))} / ${mm(over(O))} mm over the floor, raised ${hung.raised})`);
      const again = new Legs(rig, H, both, hung.base0); again.take(S); assert.ok(again.free, `${id2}: the first leg taken again, nothing stands`);
      // down again, 10 cm into the floor
      const down = add(A, [0, -.1, 0]);
      for (const p of [...steps([up, down]), ...Array(40).fill(down)]) { next.toAnkle(p); next.settle(lay2); kept('led down'); assert.ok(over(O) >= -FLOOR, `${id2}: led down, its foot is ${mm(-over(O))} mm under the floor`); }
      assert.ok(over(O) < .002, `${id2}: led down, its foot stops ${mm(over(O))} mm over the floor`);
      assert.equal(withLegPose(H, next.pose()).raised, S === 'L' ? 'left' : 'right', `${id2}: put down, only the first leg is in the air`);
    }
  }
}
assert.ok(others >= 8, `the other leg was taken only ${others} times`);
rows.push(`the other leg taken while one is in the air: ${others} times; nothing stands, the figure hangs where it was, the foot led down stops on the floor`);
rows.push(`drags: ${count} steps, ${poses} let go; a joint moves at most ${mm(jumpest)} mm a step (${mm(JUMP)}); the led leg at most ${mm(deepest)} mm inside the body (${mm(INTO)}); the standing foot slips ${mm(planted)} mm (${mm(PLANT)}); let go, the centre of the body within ${mm(over[0])} / ${mm(over[1])} mm of the standing sole (${mm(OVER[0])} / ${mm(OVER[1])})`);
// ---- an arm in the leg's way (src/reach.js: armsAside) ------------------------------------------------------------------
// A leg swung out under the hanging hand leads that arm aside: no deeper than ARM inside the leg then (it is, by over a
// centimetre, left hanging); the angles a drag draws (from the legs as it lays them) are the ones the pose let go has
// (within SAME_ARM°: the page draws the one, then builds the other); with the legs as the stance has them no arm is led.
{
  const ARM = .001, SAME_ARM = .02, hitA = new Float64Array(5); let n = 0, most = 0, deepest = 0, apart = 0;
  for (const st of ['natural', 'sway']) for (const S of ['L', 'R']) {
    const X = withStance(H0, st), s = S === 'L' ? 1 : -1, mask = new Uint8Array(rig.n0); for (const v of rig[S].list) mask[v] = 1;
    assert.equal(armsAside(X, X.base0, 'down').aside, false, `${st}: an arm is led aside with the legs as the stance has them`);
    const own = []; for (const v of arm.lists[S]) if (v < rig.n0 && X.arm0[v] >= .9) own.push(v);
    const deep = (P, legs0) => { const grid = surfaceGrid(legs0, arm.faces, v => mask[v], .03); let d = 0; for (const v of own) if (nearestOn(grid, P[3 * v], P[3 * v + 1], P[3 * v + 2], .03, hitA, true) && inside(hitA)) d = Math.max(d, hitA[0]); return d; };
    for (const [name, to, must] of [['swung out', { abduct: 45 }, true], ['out and forward', { abduct: 30, flex: 40, knee: 60 }, false], ['the knee raised', { flex: 80, knee: 90 }, false], ['out, the knee bent back', { abduct: 40, knee: 100, turn: 20 }, true]]) {
      const legs = new Legs(rig, X), lay = X.base0.slice(), id = `${st} ${S}, ${name}`; legs.take(S);
      for (let k = 0, moved = true; k < 400 && moved; k++) { const before = legs.a[S], a = legs.set(to); moved = LEG_KEYS.some(key => a[key] !== before[key]); legs.settle(lay); }
      for (let k = 0; k < 60 && legs.settle(lay); k++);
      const B = withLegPose(X, legs.pose()), led = armsAside(X, B.base0, 'down'), drawn = armsAside(X, lay, 'down');
      for (const A of ['L', 'R']) for (const key of Object.keys(led[A])) { const d = Math.abs(led[A][key] - drawn[A][key]); apart = Math.max(apart, d); assert.ok(d <= SAME_ARM, `${id}: the ${A} arm's ${key} is ${drawn[A][key]} while the leg is led, ${led[A][key]} let go`); }
      const O = S === 'L' ? 'R' : 'L', hung = deep(B.base0, B.base0), after = deep(withArms(B, led.aside ? { L: led.L, R: led.R } : 'down').base0, B.base0);
      // (the S-shaped stance hangs the hands clear of its hips: there a thigh swung out may pass under the hand)
      if (must && st === 'natural') assert.ok(led.aside && hung > .01 && led[S].off > led[O].off + 3, `${id}: the hand hangs ${mm(hung)} mm inside the thigh and must be led aside (off ${led[S].off})`);
      assert.ok(after <= ARM, `${id}: the arm is ${mm(after)} mm inside the leg (off ${led[S].off}, ${mm(hung)} mm left hanging)`);
      n++; most = Math.max(most, led[S].off - led[O].off); deepest = Math.max(deepest, after);
    }
  }
  rows.push(`arms: ${n} leg poses; an arm in the leg's way swung out by up to ${most.toFixed(1)}°, at most ${mm(deepest)} mm inside the leg then (${mm(ARM)}); led and let go within ${apart.toFixed(4)}° (${SAME_ARM})`);
}
console.log(rows.join('\n'));
console.log('ok');
