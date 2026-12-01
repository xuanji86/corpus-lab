// Poses the MakeHuman donor mesh with its own default rig (CC0).
//   const rig = loadRig(dir, vertexCount);
//   poseVertices(points, rig, restPose(style));  // points: donor-space [x,y,z] rows, edited in place
//   poseVertices(points, rig, reaction);         // a second pass composes on top of the stance
// tools/build-body.mjs wraps this per body style: bodyPositions(styleId, reaction).
// A pose is an ordered list of joint rotations. Each entry names one bone and turns
// everything that bone carries (its weighted subtree) about the bone's head:
//   {bone, axis:[x,y,z], angle}  degrees about an axis given in the parent's frame
//                                (the bind frame, carried along by every ancestor rotation)
//   {bone, aim:[x,y,z]}          shortest turn that points head->tail along a world direction
//                                (with to:'otherBone', head->that bone's head instead)
//   {bone, twist}                degrees about the bone's own head->tail axis (right hand;
//                                on the left forearm a positive twist pronates)
//   {bone, bend}                 degrees of flexion in the bone's MakeHuman rotation plane
//                                (knee, elbow: positive flexes; e.g. {bone:'lowerleg01.L',bend:25})
//   {bone, curl} / {bone, spread} finger flexion toward the palm / abduction in the palm plane
//   {bone, ..., extra:{bone:s}}  also move the weights of other bones, scaled by s
//   {bone, ..., about:'otherBone'} turn about that bone's head instead of this one's (e.g. tilt the
//                                root about spine05 and turn spine05 back: only the pelvis moves)
// Entries for one bone apply in list order.
// '.L' bones are on +x. mirror() / symmetric() derive the '.R' entries from them.
import fs from 'node:fs'; import path from 'node:path';
import { nearestOnSurface } from './pose-metrics.mjs';

const sub=(a,b)=>[a[0]-b[0],a[1]-b[1],a[2]-b[2]];
const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
const unit=a=>{const l=Math.hypot(...a)||1;return a.map(x=>x/l);};
const deg=Math.PI/180;
// rotation matrix (row major) about a unit axis
function axisMatrix(k,ang) {
  const c=Math.cos(ang),s=Math.sin(ang),t=1-c,[x,y,z]=k;
  return [t*x*x+c,t*x*y-s*z,t*x*z+s*y, t*x*y+s*z,t*y*y+c,t*y*z-s*x, t*x*z-s*y,t*y*z+s*x,t*z*z+c];
}
const mulVec=(m,v)=>[m[0]*v[0]+m[1]*v[1]+m[2]*v[2],m[3]*v[0]+m[4]*v[1]+m[5]*v[2],m[6]*v[0]+m[7]*v[1]+m[8]*v[2]];
const mulMat=(a,b)=>{const o=new Array(9);for(let r=0;r<3;r++)for(let c=0;c<3;c++)o[3*r+c]=a[3*r]*b[c]+a[3*r+1]*b[3+c]+a[3*r+2]*b[6+c];return o;};
const IDENTITY=[1,0,0,0,1,0,0,0,1];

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
  return {skel,W,total,children,chain,carry,joint,vertexCount};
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
    {bone:'lowerarm01.L', twist:10}, {bone:'lowerarm02.L', twist:10}, // 20 deg pronation, spread along the forearm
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
  const {skel,children,carry,joint}=rig, byBone=new Map();
  for(const e of pose){
    if(!skel.bones[e.bone])throw Error('Unknown bone in pose: '+e.bone);
    if(!byBone.has(e.bone))byBone.set(e.bone,[]);
    byBone.get(e.bone).push(e);
  }
  const live=new Map(); // does this subtree contain a posed bone?
  const hasPose=b=>{if(!live.has(b))live.set(b,byBone.has(b)||(children[b]??[]).some(hasPose));return live.get(b);};
  const heads={};
  const turnAll=(P,bone,pivot,axis,ang,extra)=>{
    if(Math.abs(ang)<1e-12)return;
    let w=carry(bone);
    if(extra){w=w.slice();for(const [b,s] of Object.entries(extra)){const x=rig.W[b]??[];for(const [i,v] of x)w[i]=Math.min(1,w[i]+s*v/rig.total[i]);}}
    for(let i=0;i<P.length;i++){
      const a=ang*w[i];if(!a)continue;
      const p=P[i],v=sub(p,pivot),c=Math.cos(a),s=Math.sin(a),kv=cross(axis,v),kd=dot(axis,v)*(1-c);
      for(let k=0;k<3;k++)p[k]=pivot[k]+v[k]*c+kv[k]*s+axis[k]*kd;
    }
  };
  const visit=(P,bone,frame)=>{
    const head=joint(P,skel.bones[bone].head);heads[bone]=head;
    for(const e of byBone.get(bone)??[]){
      let axis,ang;
      const along=()=>unit(sub(joint(P,e.to?skel.bones[e.to].head:skel.bones[bone].tail),joint(P,skel.bones[bone].head)));
      if(e.aim){
        const from=along(),to=unit(e.aim),k=cross(from,to),l=Math.hypot(...k);
        axis=l>1e-9?k.map(x=>x/l):[0,0,1];ang=Math.atan2(l,dot(from,to));
      }else if(e.twist!==undefined){axis=along();ang=e.twist*deg;}
      else if(e.bend!==undefined){
        const [a,b,c]=skel.planes[skel.bones[bone].rotation_plane].map(j=>joint(P,j));
        axis=unit(cross(sub(b,a),sub(c,a)));ang=-e.bend*deg; // MakeHuman's plane normals make flexion negative
      }else if(e.curl!==undefined || e.spread!==undefined){
        let wrist=bone;while(!wrist.startsWith('wrist.'))wrist=skel.bones[wrist].parent;
        const [a,b,c]=skel.planes[skel.bones[wrist].rotation_plane].map(j=>joint(P,j)), palm=unit(cross(sub(b,a),sub(c,a)));
        if(e.spread!==undefined){axis=palm;ang=e.spread*deg;}
        else {axis=unit(cross(palm,along()));ang=e.curl*deg;}
      }
      else {axis=unit(mulVec(frame,e.axis));ang=e.angle*deg;}
      turnAll(P,bone,e.about?joint(P,skel.bones[e.about].head):head,axis,ang,e.extra);
      frame=mulMat(axisMatrix(axis,ang),frame);
    }
    const next=(children[bone]??[]).filter(hasPose);
    if(next.length===1)return visit(P,next[0],frame);
    if(next.length<2)return;
    const base=P.map(p=>p.slice()), sum=P.map(()=>[0,0,0]);
    for(const child of next){
      const Q=base.map(p=>p.slice());visit(Q,child,frame);
      for(let i=0;i<P.length;i++)for(let k=0;k<3;k++)sum[i][k]+=Q[i][k]-base[i][k];
    }
    for(let i=0;i<P.length;i++)for(let k=0;k<3;k++)P[i][k]=base[i][k]+sum[i][k];
  };
  if(hasPose('root'))visit(points,'root',IDENTITY);
  return heads;
}

// The arm poses besides the hanging arms (the runtime's 'down'), in the order the page offers them: a layer of
// their own over any stance (src/human.js: withArms), posed in the frame of the chest. The build bakes each per
// body style (tools/build-body.mjs: armField); the runtime holds the breasts' skin still, so the tapes, the cup fit
// and the sizes stay those of the hanging arms. Each entry has a label (the name on the page) and, per arm it moves
// (L, R; an arm it leaves hangs as the stance has it), one of:
//   raise     {off, fwd, bend, bfwd, tw, droop}: the arm raised (raisedArm), the elbow soft, the wrist dropped
//   hand      the joint angles of an arm whose hand rests on something (handArm), with
//     rest      'body': the runtime seats the hand on the skin under it; 'hand': on the other hand (seated first)
//     tips      how many fingertips (besides the palm) lie on what it rests on (tools/check-arms.mjs)
//     wristMax  the wrist's largest bend (degrees; tools/check-arms.mjs)
// The right arm's angles are those of a left arm, mirrored. Or `from`: a pose of both arms whose arms `sides` this one
// takes (its offsets are shared).
// lazy: the upper arm stays within about 150 degrees of hanging (MakeHuman's skinning crushes the shoulder beyond
// 125 degrees: the build smooths the shoulder, tools/build-body.mjs: mushShoulders); overhead needs corrective shapes.
const DEG=Math.PI/180;
// a direction `around` degrees from straight ahead toward the body's middle, `down` degrees below horizontal (left arm)
const toward=(around,down)=>[-Math.sin(around*DEG)*Math.cos(down*DEG),-Math.sin(down*DEG),Math.cos(around*DEG)*Math.cos(down*DEG)];
// the upper arm `off` degrees from hanging, the elbow `back` degrees behind the coronal plane (out to the side)
const upperArm=(off,back)=>[Math.sin(off*DEG)*Math.cos(back*DEG),-Math.cos(off*DEG),-Math.sin(off*DEG)*Math.sin(back*DEG)];
// fingers 2-5 flexed c1 at the knuckles and c2 (c2/2) at the middle (outer) joints, beyond the hanging hand's curl
const fingerCurl=(c1,c2)=>[2,3,4,5].flatMap(f=>[{bone:`finger${f}-1.L`,curl:c1},{bone:`finger${f}-2.L`,curl:c2},{bone:`finger${f}-3.L`,curl:c2/2}]);
// ua, ub: the upper arm (upperArm); fa, fe: the forearm (toward); tw: its twist; ha, he: the hand (toward); wt: its roll;
// c1, c2: the fingers' curl; sp: how far the fingers close up (1 undoes the hanging hand's spread); ts, tc: the thumb
const handArm=p=>[
  {bone:'upperarm01.L',to:'lowerarm01.L',aim:upperArm(p.ua,p.ub)},{bone:'lowerarm01.L',to:'wrist.L',aim:toward(p.fa,p.fe)},
  {bone:'lowerarm01.L',twist:p.tw/2},{bone:'lowerarm02.L',twist:p.tw/2},
  {bone:'wrist.L',to:'finger3-1.L',aim:toward(p.ha,p.he)},{bone:'wrist.L',twist:p.wt},
  ...fingerCurl(p.c1,p.c2),...[2,3,4,5].map(f=>({bone:`finger${f}-1.L`,spread:-p.sp*4*[0,1,.3,-.4,-1][f-1]})),
  {bone:'finger1-1.L',spread:p.ts},{bone:'finger1-1.L',curl:p.tc}];
// off, fwd: the upper arm from hanging and in front of the coronal plane; bend, bfwd: the forearm turned that much further
// up and forward (the elbow soft); tw: the forearm's twist; droop: the wrist's flexion; the fingers curled a little more
const raisedArm=p=>[
  {bone:'upperarm01.L',to:'lowerarm01.L',aim:upperArm(p.off,-p.fwd)},{bone:'lowerarm01.L',to:'wrist.L',aim:upperArm(p.off+p.bend,-p.fwd-p.bfwd)},
  {bone:'lowerarm01.L',twist:p.tw/2},{bone:'lowerarm02.L',twist:p.tw/2},{bone:'wrist.L',curl:p.droop},...fingerCurl(6,10)];
const VEE={off:125,fwd:12,bend:16,bfwd:14,tw:-30,droop:16}, UP={off:150,fwd:12,bend:20,bfwd:14,tw:-30,droop:16};
// the hand on the side of the waist, fingers forward over the hip, thumb behind, the elbow out and a little back
const AKIMBO={ua:41.5,ub:24,fa:50.2,fe:42.5,tw:32.6,ha:16.8,he:40.1,wt:2.6,c1:7,c2:13.4,sp:.69,ts:62.3,tc:11.4};
// the hand flat on the front of the thigh, toward its outside, the fingers along it, the elbow a little bent
const THIGH={ua:13.1,ub:-70.7,fa:42.9,fe:68.9,tw:50.4,ha:-6.5,he:69.7,wt:-7,c1:4,c2:-8.9,sp:.87,ts:36.1,tc:-.7};
// the hands crossed at the small of the back: the right palm on it, fingers toward the middle; the left hand over the
// back of the right one, its fingers round it
const BACK_R={ua:11.6,ub:68,fa:113,fe:46.9,tw:-66.9,ha:115,he:19,wt:-39.4,c1:-5,c2:11,sp:1,ts:0,tc:0};
const BACK_L={ua:5.25,ub:48,fa:123,fe:44,tw:-45,ha:127.8,he:21.5,wt:-43.1,c1:11,c2:26.1,sp:1,ts:0,tc:0};
export const ARMS={
  vee:{label:'斜上举',L:{raise:VEE},R:{raise:VEE}},
  up:{label:'上举',L:{raise:UP},R:{raise:UP}},
  raise:{label:'单臂举',from:'vee',sides:['R']},
  akimbo:{label:'叉腰',L:{hand:AKIMBO,rest:'body',tips:3,wristMax:30},R:{hand:AKIMBO,rest:'body',tips:3,wristMax:30}},
  hip:{label:'单叉腰',from:'akimbo',sides:['L']},
  thigh:{label:'搭腿',R:{hand:THIGH,rest:'body',tips:3}},
  back:{label:'背手',R:{hand:BACK_R,rest:'body',tips:3},L:{hand:BACK_L,rest:'hand',tips:0}},
};
// one arm of a pose (its own, or the one it takes `from`), null if it hangs
export const armOf=(def,side)=>def.from?(def.sides.includes(side)?ARMS[def.from][side]:null):def[side]??null;
const armEntries=arm=>arm.raise?raisedArm(arm.raise):handArm(arm.hand);
export const armPose=def=>['L','R'].flatMap(side=>{const arm=armOf(def,side);return !arm?[]:side==='L'?armEntries(arm):armEntries(arm).map(mirror);});
