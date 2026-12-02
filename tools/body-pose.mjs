// Poses the MakeHuman donor mesh with its own default rig (CC0).
//   const rig = loadRig(dir, vertexCount);
//   poseVertices(points, rig, restPose(style));  // points: donor-space [x,y,z] rows, edited in place
//   poseVertices(points, rig, reaction);         // a second pass composes on top of the stance
// tools/build-body.mjs wraps this per body style: bodyPositions(styleId, reaction).
// A pose is an ordered list of joint rotations, the entries and their math in src/pose.js (shared with the page).
// '.L' bones are on +x. mirror() / symmetric() derive the '.R' entries from them.
import fs from 'node:fs'; import path from 'node:path';
import { nearestOnSurface } from './pose-metrics.mjs';
import { poseEntry, armEntries, IDENTITY } from '../src/pose.js';
const deg=Math.PI/180;

export function loadRig(MH, vertexCount) {
  const skel=JSON.parse(fs.readFileSync(path.join(MH,'rigs','default.mhskel'),'utf8'));
  const W=JSON.parse(fs.readFileSync(path.join(MH,'rigs','default_weights.mhw'),'utf8')).weights;
  // The authored weights are not normalised (per-vertex sums run from about .3 to 1.7).
  const total=new Float32Array(vertexCount);
  for(const list of Object.values(W))for(const [i,w] of list)total[i]+=w;
  const children={};
  for(const [name,bone] of Object.entries(skel.bones))(children[bone.parent]??=[]).push(name);
  const chain=root=>{const out=[root];for(let i=0;i<out.length;i++)out.push(...(children[out[i]]??[]));return out;};
  const carried=new Map();
  // fraction of each vertex that moves with this bone and everything below it
  const carry=bone=>{
    if(!carried.has(bone)){
      const w=new Float32Array(vertexCount);
      for(const b of chain(bone))for(const [i,x] of W[b]??[])w[i]+=x/total[i];
      for(let i=0;i<vertexCount;i++)w[i]=Math.min(1,w[i]);
      carried.set(bone,w);
    }
    return carried.get(bone);
  };
  const joint=(points,name)=>{const ids=skel.joints[name],c=[0,0,0];for(const i of ids)for(let k=0;k<3;k++)c[k]+=points[i][k]/ids.length;return c;};
  // the same on flat points (src/pose.js)
  const point=(P,name,out)=>{const ids=skel.joints[name];out[0]=out[1]=out[2]=0;for(const i of ids)for(let k=0;k<3;k++)out[k]+=P[3*i+k]/ids.length;return out;};
  return {skel,bones:skel.bones,planes:skel.planes,W,total,children,chain,carry,joint,point,vertexCount};
}

// The same entry for the other side of the body (.L <-> .R; unsided bones turn the mirrored way).
const SIDE=/\.([LR])$/, swap=(_,s)=>s==='L'?'.R':'.L';
export function mirror(entry) {
  const bone=entry.bone.replace(SIDE,swap), out={...entry,bone};
  if(entry.axis)out.axis=[entry.axis[0],-entry.axis[1],-entry.axis[2]]; // an axial vector under x -> -x
  if(entry.aim)out.aim=[-entry.aim[0],entry.aim[1],entry.aim[2]];
  if(entry.twist)out.twist=-entry.twist;
  if(entry.curl)out.curl=-entry.curl; // palm normal x bone: a polar vector, like the twist axis
  // bend and spread turn about a plane normal, which mirrors as an axial vector already
  if(entry.to)out.to=entry.to.replace(SIDE,swap);
  if(entry.about)out.about=entry.about.replace(SIDE,swap);
  if(entry.extra)out.extra=Object.fromEntries(Object.entries(entry.extra).map(([b,s])=>[b.replace(SIDE,swap),s]));
  return out;
}
export function symmetric(entries){return entries.flatMap(e=>e.bone.endsWith('.L')?[e,mirror(e)]:[e]);}

// The static stance (degrees). The legs close from MakeHuman's A-stance to feet
// slightly inside the hips, knees a little in; the arms hang with a soft elbow, the
// palm turned toward the thigh and the fingers loosely curled. Per body style:
//   forearmOut  forearm off vertical, so the hand rests beside, not in, the thigh
//   toeOut      each foot turned out about the vertical at the ankle
//   legOut      each leg turned out at the hip (less adduction), the foot rolled back flat
// The upper arm keeps the 11 degrees off vertical it had before the legs were posed:
// the US band grading (withBand) avoids widening the ribs where the elbow sits, so
// moving the elbow would change every graded torso and cup fit.
export function restPose({forearmOut=4,toeOut=4,legOut=0}={}) {
  const H=11*deg, O=forearmOut*deg, F=10*deg;
  return symmetric([
    {bone:'upperarm01.L', to:'lowerarm01.L', aim:[Math.sin(H),-Math.cos(H),0], extra:{'shoulder01.L':.3}},
    {bone:'lowerarm01.L', to:'wrist.L', aim:[Math.sin(O)*Math.cos(F),-Math.cos(O)*Math.cos(F),Math.sin(F)]},
    {bone:'lowerarm01.L', pronate:20},
    {bone:'wrist.L', curl:-6},
    // adduction split between the hip and mid-thigh keeps the groin from folding;
    // the knee turns the shin back out so the feet stay under the hips
    {bone:'upperleg01.L', axis:[0,0,-1], angle:4},
    {bone:'upperleg02.L', axis:[0,0,-1], angle:6},
    {bone:'lowerleg01.L', axis:[0,0,1], angle:5},
    {bone:'foot.L', axis:[0,1,0], angle:toeOut},
    ...(legOut?[{bone:'upperleg01.L', axis:[0,0,1], angle:legOut},{bone:'foot.L', axis:[0,0,-1], angle:legOut}]:[]),
    ...[2,3,4,5].flatMap(f=>[
      {bone:`finger${f}-1.L`, curl:6},{bone:`finger${f}-2.L`, curl:12},{bone:`finger${f}-3.L`, curl:6},
      {bone:`finger${f}-1.L`, spread:4*[0,1,.3,-.4,-1][f-1]}]),
    {bone:'finger1-1.L', spread:35},{bone:'finger1-1.L', curl:-28}, // thumb in beside the index finger
    {bone:'finger1-2.L', curl:10},{bone:'finger1-3.L', curl:10},
  ]);
}

// The S-shaped stance (contrapposto), a second pass over restPose: the weight on the right leg, in the frame
// of the chest (tools/build-body.mjs: stanceField turns the whole figure by `shoulders` about the floor at run
// time, so the chest leans that way and the pelvis the other way by `pelvis`). Degrees:
//   pelvis, shoulders   tilt of the hip line (left hip down) and of the shoulder line (right shoulder down)
//   flex, abduct, twist the free (left) thigh forward, out, and turned in (the knee comes in)
//   psi                 the free foot's forward pitch: heel up, the ball and the toes on the floor
// Solved per style: stand (the standing leg in under the body), knee and plantar (the free forefoot
// on the floor), armR / armL (each forearm swung out at the elbow, clear of the hip beside it).
export const SWAY={pelvis:6,shoulders:3,flex:28,abduct:4,twist:12,psi:18,lean:.012};
const toes=(side,angle)=>[1,2,3,4,5].map(t=>({bone:`toe${t}-1.${side}`,axis:[1,0,0],angle}));
// each forearm turned sideways at the elbow (armR > 0 swings the right hand out, armL < 0 the left one)
const forearms=({armR,armL})=>[{bone:'lowerarm01.R',axis:[0,0,1],angle:-armR},{bone:'lowerarm01.L',axis:[0,0,1],angle:-armL}];
export function swayPose({pelvis,shoulders,flex,abduct,twist,psi,stand,knee,plantar,armR,armL}) {
  const bend=pelvis+shoulders;
  return [
    // the pelvis and legs turn about the waist; everything from spine03 up turns back
    {bone:'root',axis:[0,0,1],angle:-bend,about:'spine03'},{bone:'spine03',axis:[0,0,1],angle:bend},
    {bone:'upperleg01.R',axis:[0,0,1],angle:pelvis+stand},{bone:'foot.R',axis:[0,0,1],angle:-stand},
    {bone:'upperleg01.L',axis:[0,0,1],angle:pelvis+abduct},{bone:'upperleg01.L',axis:[1,0,0],angle:-flex},
    {bone:'upperleg01.L',twist},{bone:'lowerleg01.L',bend:knee},{bone:'foot.L',axis:[1,0,0],angle:plantar},
    ...toes('L',-psi),
    ...forearms({armR,armL}),
  ];
}
// Feet apart: each leg out at the hip by `spread`, each foot rolled back flat and turned out by `toeOut` more.
export function widePose({spread,toeOut,armR,armL}) {
  return [...symmetric([
    {bone:'upperleg01.L',axis:[0,0,1],angle:spread},
    {bone:'foot.L',axis:[0,0,1],angle:-spread},{bone:'foot.L',axis:[0,1,0],angle:toeOut},
  ]),...forearms({armR,armL})];
}
// On tiptoe: both feet pitched forward by psi (heels up, the toes back flat on the floor), both legs turned
// back at the hip by `back` so the weight comes over the balls of the feet.
export function tiptoePose({psi,plantar,back,armR,armL}) {
  return [...symmetric([
    {bone:'upperleg01.L',axis:[1,0,0],angle:back},{bone:'foot.L',axis:[1,0,0],angle:plantar},...toes('L',-psi),
  ]),...forearms({armR,armL})];
}
// Legs crossed: the weight on the right leg (in under the body by `stand`, its foot flat); the left thigh
// across in front of it (in by `cross`, forward by `flex`, turned by `twist`), the knee bent until the left
// forefoot meets the floor beyond the right foot, pitched by psi.
export function crossPose({stand,cross,flex,twist,psi,knee,plantar,armR,armL}) {
  return [
    {bone:'upperleg01.R',axis:[0,0,1],angle:stand},{bone:'foot.R',axis:[0,0,1],angle:-stand},
    {bone:'upperleg01.L',axis:[0,0,1],angle:-cross},{bone:'upperleg01.L',axis:[1,0,0],angle:-flex},
    {bone:'upperleg01.L',twist},{bone:'lowerleg01.L',bend:knee},
    {bone:'foot.L',axis:[0,0,1],angle:cross},{bone:'foot.L',axis:[1,0,0],angle:plantar},...toes('L',-psi),
    ...forearms({armR,armL}),
  ];
}
// One foot before the other on a line (a model's step): the left leg forward by `reach`, the right one back by
// `back`, both in toward the middle by `line`; each foot turned back flat on the floor (the inverse of its
// thigh's turns, in reverse order).
export function stridePose({reach,back,line,armR,armL}) {
  const leg=flex=>[{bone:'upperleg01.L',axis:[0,0,1],angle:-line},{bone:'upperleg01.L',axis:[1,0,0],angle:-flex},
    {bone:'foot.L',axis:[1,0,0],angle:flex},{bone:'foot.L',axis:[0,0,1],angle:line}];
  return [...leg(reach),...leg(-back).map(mirror),...forearms({armR,armL})];
}

// The stances besides the natural one, in the order the page offers them (the first is the default). The
// build solves each per body style (tools/build-body.mjs: stanceField); the runtime reads `feet` and `give`
// from the asset, the checks (tools/check-stance.mjs) read this table. Each entry:
//   label     the name on the page
//   roll      the drawn figure's turn about the floor (degrees; the right shoulder down)
//   pelvis    the hip line's tilt, as drawn (degrees; the left hip down)
//   feet      {L, R}: 'flat' (the whole sole on the floor) or 'ball' (the forefoot on the floor, the heel up)
//   give      the leg whose inner flesh gives way where the legs come nearer than their room standing naturally
//   start     the pose parameters (degrees; the solved ones at a first guess) for pose(p)
//   pitch     the foot whose pitch p.plantar sets to p.psi (the other ball foot, if any, mirrors it)
//   level     {key, side, range(p)}: p[key] brings that foot's lowest point level with the other foot's
//   balance   {key, axis, range, over, offset}: p[key] sets the centre of mass over the contact of the feet
//             `over` (axis 0: x, 2: z; offset in metres)
//   arms      {armR, armL: [from, to]}: each forearm swung from `from` toward `to` as little as keeps its hand
//             as far off the hip and thigh as standing naturally
export const STANCES={
  sway:{label:'妩媚',roll:SWAY.shoulders,pelvis:SWAY.pelvis,feet:{L:'ball',R:'flat'},give:'L',
    start:{...SWAY,press:0,stand:6,knee:35,plantar:0,armR:0,armL:0},pose:swayPose,
    pitch:'L',level:{key:'knee',side:'L',range:p=>[p.flex,70]}, // from the shin upright back: the forefoot behind the knee
    balance:{key:'stand',axis:0,range:[-2,16],over:['R'],offset:SWAY.lean},
    // the right one from 2 degrees in, the left one from upright: the turn of the figure leans it out
    arms:{armR:[-2,14],armL:[SWAY.shoulders,SWAY.shoulders-12]}},
  wide:{label:'分腿',roll:0,pelvis:0,feet:{L:'flat',R:'flat'},give:null,
    start:{spread:9,toeOut:6,armR:0,armL:0},pose:widePose,arms:{armR:[-6,16],armL:[6,-16]}},
  tiptoe:{label:'踮脚',roll:0,pelvis:0,feet:{L:'ball',R:'ball'},give:null,
    start:{psi:26,plantar:18,back:8,armR:0,armL:0},pose:tiptoePose,pitch:'L',
    balance:{key:'back',axis:2,range:[-4,14],over:['L','R'],offset:0},arms:{armR:[-6,16],armL:[6,-16]}},
  cross:{label:'交叉腿',roll:0,pelvis:0,feet:{L:'ball',R:'flat'},give:'L',
    start:{stand:6,cross:11,flex:24,twist:-8,psi:45,knee:30,plantar:0,armR:0,armL:0},pose:crossPose,
    pitch:'L',level:{key:'knee',side:'L',range:p=>[p.flex,70]},
    balance:{key:'stand',axis:0,range:[-2,16],over:['R'],offset:-.01},arms:{armR:[-6,16],armL:[6,-16]}},
  stride:{label:'模特步',roll:0,pelvis:0,feet:{L:'flat',R:'flat'},give:'L',
    start:{reach:12,back:12,line:5,armR:0,armL:0},pose:stridePose,
    level:{key:'back',side:'R',range:p=>[p.reach-5,p.reach+5]},arms:{armR:[-6,16],armL:[6,-16]}},
};

// Soft contact after posing: where skin that moves with a limb would pass into the body,
// press it back out to `clear` off the body surface (the tissue flattens against it).
// movable(i) in [0,1] scales the push; points are donor rows, edited in place.
export function pressOut(points, faces, movable, surface, {clear, reach, adjacency}) {
  const P=Float64Array.from(points.flat()), push=new Float64Array(P.length), pushed=new Uint8Array(points.length);
  nearestOnSurface(P,faces,i=>movable(i)>0,surface,reach,(i,distance,side,n)=>{
    const out=(side<0?-distance:distance);if(out>=clear)return;
    for(let k=0;k<3;k++)push[3*i+k]=(clear-out)*n[k]*movable(i);
    pushed[i]=1;
  });
  // Fade the push into the surrounding skin of the limb so no step forms at its edge.
  let field=push;
  for(let pass=0;pass<4;pass++){
    const next=field.slice();
    for(let i=0;i<points.length;i++){
      if(pushed[i]||!(movable(i)>0))continue;
      const around=adjacency[i];if(!around.length)continue;
      for(let k=0;k<3;k++){let s=0;for(const j of around)s+=field[3*j+k];next[3*i+k]=.8*s/around.length*movable(i);}
    }
    field=next;
  }
  for(let i=0;i<points.length;i++)for(let k=0;k<3;k++)points[i][k]+=field[3*i+k];
}

// Turns `points` in place. Returns the head position of every posed bone.
// Sibling branches (left/right leg, arms, fingers) are posed from the same input and
// their displacements summed, so the result does not depend on list order across
// branches and a symmetric pose of a symmetric body stays exactly symmetric.
export function poseVertices(points, rig, pose) {
  const {skel,children}=rig, byBone=new Map();
  for(const e of pose){
    if(!skel.bones[e.bone])throw Error('Unknown bone in pose: '+e.bone);
    if(!byBone.has(e.bone))byBone.set(e.bone,[]);
    byBone.get(e.bone).push(e);
  }
  const live=new Map(); // does this subtree contain a posed bone?
  const hasPose=b=>{if(!live.has(b))live.set(b,byBone.has(b)||(children[b]??[]).some(hasPose));return live.get(b);};
  const heads={};
  const visit=(P,bone,frame)=>{
    const head=rig.point(P,skel.bones[bone].head,new Float64Array(3));heads[bone]=Array.from(head);
    for(const e of byBone.get(bone)??[])poseEntry(P,null,rig,bone,e,head,frame);
    const next=(children[bone]??[]).filter(hasPose);
    if(next.length===1)return visit(P,next[0],frame);
    if(next.length<2)return;
    const base=P.slice(), sum=new Float64Array(P.length);
    for(const child of next){
      const Q=base.slice();visit(Q,child,frame.slice());
      for(let o=0;o<P.length;o++)sum[o]+=Q[o]-base[o];
    }
    for(let o=0;o<P.length;o++)P[o]=base[o]+sum[o];
  };
  if(hasPose('root')){
    const P=Float64Array.from(points.flat());
    visit(P,'root',IDENTITY());
    points.forEach((p,i)=>{p[0]=P[3*i];p[1]=P[3*i+1];p[2]=P[3*i+2];});
  }
  return heads;
}

// The arm poses besides the hanging arms (the runtime's 'down'), in the order the page offers them: a layer of
// their own over any stance (src/human.js: withArms), posed in the frame of the chest. body.json carries this table;
// the page poses each on the body as it is (src/pose.js: posedArm) and holds the breasts' skin still, so the tapes,
// the cup fit and the sizes stay those of the hanging arms. Each entry has a label (the name on the page) and, per arm
// it moves (L, R; an arm it leaves hangs as the stance has it), that arm's angles (src/pose.js: ARM_KEYS; here the
// elbow soft, the wrist dropped). The right arm's angles are those of a left arm, mirrored. Or `from`: a pose of both
// arms whose arms `sides` this one takes.
// lazy: the upper arm stays within about 150 degrees of hanging (MakeHuman's skinning crushes the shoulder beyond
// 125 degrees: the page smooths the shoulder, src/pose.js: mush); overhead needs corrective shapes.
const VEE={off:125,fwd:14.5,bend:16,bfwd:14,pronate:-30,curl:16,spread:0}, UP={off:150,fwd:22.4,bend:20,bfwd:14,pronate:-30,curl:16,spread:0};
export const ARMS={
  vee:{label:'斜上举',L:VEE,R:VEE},
  up:{label:'上举',L:UP,R:UP},
  raise:{label:'单臂举',from:'vee',sides:['R']},
};
// How far the forearm and the hand may turn from the hanging arm, in degrees, per pose entry ({bone:'lowerarm01.L',
// pronate}, {bone:'wrist.L', curl}, {bone:'wrist.L', spread}; an arm's angles of the same names, src/pose.js: ARM_KEYS,
// write them): each alone keeps the skin of the forearm and hand
// inside SKIN (tools/pose-metrics.mjs) on every body style, two to four degrees short of where it first leaves it;
// tools/check-wrist.mjs sweeps them and prints where that is.
// The forearm's rotation keeps its skin far beyond a real forearm's (past 200 degrees): its limit is anatomy's.
// lazy: the wrist bends where MakeHuman's weights hand the skin from the forearm to the hand, within a few millimetres,
// so the skin there folds at once and the wrist bends little; spread the bend over the wrist (as pronate spreads the
// forearm's rotation) or add corrective shapes to open these up.
export const JOINT_LIMITS={lowerarm01:{pronate:[-90,90]},wrist:{curl:[-12,20],spread:[-10,18]}};
// one arm of a pose (its own angles, or those of the pose it takes `from`), null if it hangs
export const armOf=(def,side)=>def.from?(def.sides.includes(side)?ARMS[def.from][side]:null):def[side]??null;
// the entries that pose a pose's arms (the build's own posing: tools/check-arm-rig.mjs holds the page's to it)
export const armPose=def=>['L','R'].flatMap(side=>{const arm=armOf(def,side);return arm?armEntries(side,arm):[];});
