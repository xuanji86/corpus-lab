// Builds public/body.json from the MakeHuman base mesh (CC0, see tools/makehuman/LICENSE.ASSETS.md).
//   node tools/build-body.mjs
// Adult female ("young" = 25 in MakeHuman's age scale), neck to feet, neck opening capped,
// arms and hands kept and lowered to the sides. Breast modifiers are kept as sparse morph targets.
import fs from 'node:fs'; import path from 'node:path'; import url from 'node:url';
import { execFileSync } from 'node:child_process'; import os from 'node:os';
import { gzipSync } from 'node:zlib';
import { graftPelvis } from './build-pelvis.mjs';
import { loadRig, poseVertices, restPose, pressOut, mirror as mirrorEntry, STANCES, ARMS, armPose, armOf } from './body-pose.mjs';
import { intrusion } from './pose-metrics.mjs';
import { catmullClark, applyRows } from '../src/subdiv.js';
import { neighbours, mushRegion, mushSetup, mushRest, mush, ARM_BONES, ghostRest, flattenLoop, closeCap, openHand } from '../src/pose.js';
import { Triangle, Vector3 } from '../public/vendor/three-r170/three.module.min.js';
const here = path.dirname(url.fileURLToPath(import.meta.url)), MH = path.join(here, 'makehuman');
const SCALE = .1; // decimetres -> metres
const UNDERBUST = [10641, 3980]; // donor vertices: the underbust landmarks, left and right

// ---- base mesh ---------------------------------------------------------------
const donor = [], VT = [], F = [], FT = []; let group = '';
for (const l of fs.readFileSync(path.join(MH, 'base.obj'), 'utf8').split('\n')) {
  if (l.startsWith('v ')) { const p = l.split(/\s+/); donor.push([+p[1], +p[2], +p[3]]); }
  else if (l.startsWith('vt ')) { const p = l.split(/\s+/); VT.push([+p[1], +p[2]]); }
  else if (l.startsWith('g ')) group = l.slice(2).trim();
  else if (l.startsWith('f ') && group === 'body') {
    const c = l.trim().split(/\s+/).slice(1).map(s => s.split('/'));
    F.push(c.map(s => +s[0] - 1)); FT.push(c.map(s => VT[+s[1] - 1]));
  }
}
const targetCache=new Map();
function readTarget(name) {
  if(!targetCache.has(name)) {
    if(name.startsWith('buttocks-lift-')){targetCache.set(name,buttockLift(name.endsWith('incr')?1:-1));return targetCache.get(name);}
    const rows=fs.readFileSync(path.join(MH,'targets',name+'.target'),'utf8').split('\n')
      .map(l=>l.trim()).filter(l=>l&&!l.startsWith('#')).map(l=>l.split(/\s+/).map(Number));
    if(rows.some(r=>r.length!==4 || !Number.isInteger(r[0]) || !donor[r[0]] || !r.every(Number.isFinite)))
      throw Error(name+': invalid MakeHuman target vertex or displacement');
    targetCache.set(name,rows);
  }
  return targetCache.get(name);
}
function applyTarget(points,name,weight) {
  if(!weight)return;
  for(const [i,x,y,z] of readTarget(name)) {
    points[i][0]+=x*weight; points[i][1]+=y*weight; points[i][2]+=z*weight;
  }
}
// Standard is the adult donor used by the original project. The alternatives
// interpolate official body macros before posing; breast controls stay independent.
const profiles={
  standard:{label:'标准',pose:{forearmOut:2.5}},
  full:{label:'丰满',macro:'young-averagemuscle-maxweight',blend:.80,pose:{forearmOut:4}},
  mature:{label:'成熟',age:.60,macro:'old-minmuscle-averageweight',blend:.34,pose:{forearmOut:1,toeOut:8}}
};

// ---- pose: MakeHuman's A-pose -> a relaxed symmetric stance, with its own rig (CC0) ----------
const rig=loadRig(MH,donor.length);
const weightOf = (bones, scale = 1, into = new Float32Array(donor.length)) => { for (const b of bones) for (const [i, w] of rig.W[b] || []) into[i] += w * scale; return into; };
const armW = new Float32Array(donor.length); // how much of each vertex belongs to an arm (either side)
for(const sd of ['L','R']) {
  const wa = weightOf(rig.chain('upperarm01.' + sd)); weightOf(['shoulder01.' + sd], .3, wa);
  for(let i=0;i<wa.length;i++) armW[i]=Math.max(armW[i],Math.min(1,wa[i]));
}
const joint=rig.joint;
// Lower-body measures (MakeHuman measure/ and buttocks/ targets, CC0). A slider value s in -1..1
// applies the decr target by -s*range[0] or the incr target by s*range[1]; leg length moves the
// thigh and the shin together. The ends on the standard body (tools/check-legs.mjs prints all styles):
// hip girth 85.5 / 93.0 / 102.1 cm, buttocks 1.4 cm flatter / 1.2 cm fuller, largest thigh girth
// 48.5 / 51.8 / 56.3 cm, calf about -4 / +4.5 cm, hip joint 4.7 cm lower / higher above the floor.
// Like the macros they act on the unposed donor, so the stance (and its moved knee and ankle
// joints) carries them.
export const LEG_SHAPES={hips:['measure-hips-circ'],buttocks:['buttocks-volume'],thigh:['measure-thigh-circ'],
  calf:['measure-calf-circ'],length:['measure-upperleg-height','measure-lowerleg-height'],perk:['buttocks-lift']};
export const LEG_RANGE={hips:[.85,.5],buttocks:[1,.8],thigh:[1,.8],calf:[.45,.45],length:[.35,.25],perk:[1,1]};
// perk: how high the buttocks sit. MakeHuman has no target for it: 'buttocks-lift' moves the mound its own volume
// target shapes (how far that target moves a vertex, over the most it moves any: none of the cleft, the hips' sides or
// the thighs) up the unposed standard body by LIFT (dm; down by its second value at -1), and tilts it about its middle
// height by TILT: the upper half further back and the under side in, so the fold under it rises and shortens (the
// reverse at -1: the weight hangs low over the thigh). The mound's upper edge stays where it is: the lift is whole up
// to LIFT_FADE[0] over the middle height and none from LIFT_FADE[1] over it (the volume target ends within 4 cm there:
// lifted whole, the skin over the mound folds into a ledge along its top).
const LIFT=[.22,.16], TILT=[.09,.05], LIFT_HALF=.55, LIFT_FADE=[.1,1.3]; // dm; LIFT_HALF: the tilt is full this far over and under the middle
// LIFT_STRIP: the skin between the mounds from the middle height up, within LIFT_STRIP of the mirror plane (the volume
// target moves it little or not at all: the mounds lifted beside it, a waistband notches at the cleft), takes the lift of
// the skin around it (the mean of its neighbours' on the mesh, settled).
const LIFT_STRIP=.5;
function buttockLift(sign) {
  const rows=readTarget('buttocks-volume-incr'), far=([,x,y,z])=>Math.hypot(x,y,z), most=Math.max(...rows.map(far));
  let sum=0, middle=0;
  for(const r of rows){const w=far(r)/most;sum+=w;middle+=w*V0[r[0]][1];}
  middle/=sum;
  const k=sign>0?0:1, lift=new Float64Array(donor.length), back=new Map();
  for(const r of rows){
    const w=ramp(.04,.55,far(r)/most), y=V0[r[0]][1], t=2*ramp(middle-LIFT_HALF,middle+LIFT_HALF,y)-1;
    lift[r[0]]=w*(1-ramp(middle+LIFT_FADE[0],middle+LIFT_FADE[1],y)); back.set(r[0],-sign*TILT[k]*w*t);
  }
  const near=donor.map(()=>new Set());
  for(const f of F)f.forEach((v,c)=>{near[v].add(f[(c+1)%f.length]);near[v].add(f[(c+f.length-1)%f.length]);});
  const strip=donor.map((_,i)=>i).filter(i=>{const [x,y,z]=V0[i];return near[i].size&&z<0&&Math.abs(x)<LIFT_STRIP&&y>middle&&y<middle+LIFT_FADE[1];});
  for(let turn=0;turn<400;turn++){
    const next=strip.map(i=>{let m=0;for(const j of near[i])m+=lift[j];return m/near[i].size;});
    strip.forEach((i,n)=>{lift[i]=next[n];});
  }
  const out=[];
  for(let i=0;i<donor.length;i++){const y=sign*LIFT[k]*lift[i], z=back.get(i)??0;if(Math.abs(y)>1e-5||z)out.push([i,0,y,z]);}
  return out;
}
export function morph(profile,legs={}) {
  const points=donor.map(p=>p.slice()), blend=profile.blend??0, age=profile.age??0;
  applyTarget(points,'universal-female-young-averagemuscle-averageweight',1-blend);
  if(blend)applyTarget(points,'universal-female-'+profile.macro,blend);
  for(const ethnicity of ['asian','caucasian','african']) {
    applyTarget(points,ethnicity+'-female-young',(1-age)/3);
    applyTarget(points,ethnicity+'-female-old',age/3);
  }
  for(const [key,s] of Object.entries(legs))if(s)for(const name of LEG_SHAPES[key]??[])
    applyTarget(points,name+(s>0?'-incr':'-decr'),Math.abs(s)*LEG_RANGE[key][s>0?1:0]);
  for(const [key,s] of Object.entries(legs))if(s&&WAIST_SHAPES[key])for(const [name,share] of WAIST_SHAPES[key][s>0?1:0]){
    const keep=waistMasks()[key], w=Math.abs(s)*share;
    for(const [i,x,y,z] of waistTarget(name)){const m=w*keep[i];if(m){points[i][0]+=x*m;points[i][1]+=y*m;points[i][2]+=z*m;}}
  }
  return points;
}
// The waist: the lower belly and the flanks, each slider -1..1 between two ends like the lower-body measures, and
// shipped with them (legEnds). An end is a list of [target, share]:
//   belly   MakeHuman's stomach targets (CC0): a slack abdominal wall at +1, a flat and toned one at -1;
//   flank   MakeHuman has no target for the flanks: the weight macro's own fat (maximum less average weight) where
//           it lies beside the trunk, between the hip joint and the waist ('fat').
// Both fade out below the line the chest keeps (legEnds: nothing from 7 cm under the underbust up moves, so the
// breasts, their tissue and the upper garment stay as they are): that line is the natural waist, so a belly is
// fullest under the navel and the flanks over the iliac crest. The ends on the standard body (tools/check-legs.mjs
// prints all styles): the belly 1.2 cm further back / 2.2 cm further forward, the trunk at the flanks 1.3 cm narrower /
// 4.2 cm wider.
export const WAIST_SHAPES={belly:[[['stomach-pregnant-decr',1],['stomach-tone-incr',1]],[['stomach-tone-decr',.75]]],
  flank:[[['fat',-.5]],[['fat',1.6]]]};
const WAIST_FADE=1.1, FLANK_FOOT=[1.8,1.1], FLANK_SIDE=[.4,.9]; // dm: see waistMasks
function waistTarget(name) {
  if(name!=='fat')return readTarget(name);
  if(!targetCache.has(name)){
    const d=new Map();
    for(const [i,x,y,z] of readTarget('universal-female-young-averagemuscle-maxweight'))d.set(i,[x,y,z]);
    for(const [i,x,y,z] of readTarget('universal-female-young-averagemuscle-averageweight')){const v=d.get(i)??[0,0,0];d.set(i,[v[0]-x,v[1]-y,v[2]-z]);}
    targetCache.set(name,[...d].map(([i,v])=>[i,...v]));
  }
  return targetCache.get(name);
}
// How much of a waist target each donor vertex takes, read on the unposed standard body (V0, dm): none from the
// chest's line up, all of it WAIST_FADE below; the flanks moreover none below FLANK_FOOT[0] under that line (the hips
// are the hip slider's) and all from FLANK_FOOT[1], none within FLANK_SIDE[0] of the mirror plane (the belly's) and all
// from FLANK_SIDE[1], and nothing of the arms.
let waistMask=null;
function waistMasks() {
  if(waistMask)return waistMask;
  const line=V0[UNDERBUST[0]][1]-.7, belly=new Float32Array(donor.length), flank=new Float32Array(donor.length);
  for(let i=0;i<donor.length;i++){
    const [x,y]=V0[i];
    belly[i]=1-ramp(line-WAIST_FADE,line,y);
    flank[i]=armW[i]<.05?belly[i]*ramp(line-FLANK_FOOT[0],line-FLANK_FOOT[1],y)*ramp(FLANK_SIDE[0],FLANK_SIDE[1],Math.abs(x)):0;
  }
  return waistMask={belly,flank};
}
const adjacency=donor.map(()=>[]);
for(const f of F)f.forEach((a,k)=>{const b=f[(k+1)%f.length];if(!adjacency[a].includes(b)){adjacency[a].push(b);adjacency[b].push(a);}});
const upperArm=rig.carry('upperarm01.L').map((w,i)=>w+rig.carry('upperarm01.R')[i]);
const thighs=rig.carry('upperleg01.L').map((w,i)=>w+rig.carry('upperleg01.R')[i]);
const ramp=(a,b,x)=>{const t=Math.min(1,Math.max(0,(x-a)/(b-a)));return t*t*(3-2*t);};
// The style's static stance, then any further joint rotations (see tools/body-pose.mjs).
// `extra` is a second pass: its axes and aims are in the stance's frame, and the
// stance's own aims cannot undo a rotation it adds to a parent bone.
// How the stance makes room for lower-body slider values: each slider end's fit (endFit, below),
// scaled by the slider and summed. Degrees of leg turn-out, decimetres of lift.
const NO_FIT={abduct:0,lift:0};
function legFit(profile,legs) {
  let fit=NO_FIT;
  for(const [key,s] of Object.entries(legs))if(s){
    const end=endFit(profile,key,Math.sign(s));fit={...fit};
    for(const k in fit)fit[k]+=Math.abs(s)*end[k];
  }
  return fit;
}
// legs: lower-body slider values (LEG_RANGE). fit: how the stance makes room for them (legFit).
export function adult(profile,extra=[],legs={},fit=legFit(profile,legs)) {
  const points=morph(profile,legs);
  poseVertices(points,rig,restPose(fit.abduct?{...profile.pose,legOut:fit.abduct}:profile.pose));
  // A fuller chest meets the hanging upper arm below the armpit: flatten the arm's inner
  // skin against it. The armpit crease itself (within 10 cm of the shoulder) is left alone.
  const crease=joint(points,'upperarm01.L____head')[1]-1;
  pressOut(points,F,i=>points[i][1]<crease?ramp(.5,.9,upperArm[i]):0,
    i=>upperArm[i]<.05&&thighs[i]<.3&&points[i][1]<crease+.3,{clear:.025,reach:.2,adjacency});
  if(fit.lift)for(let i=0;i<points.length;i++)points[i][1]-=fit.lift*thighs[i];
  if(extra.length)poseVertices(points,rig,extra);
  return points;
}
const V=adult(profiles.standard);
// MakeHuman measures proxy offset scales on the unposed mesh; posed limbs would rescale them.
const V0=morph(profiles.standard);

// ---- crop --------------------------------------------------------------------
const NECK = 5.62; // dm
// the neck is cut on a slant, low under the chin and high at the nape, so a halter tie has skin to sit on
const cut = (p, i) => armW[i] < .5 && p[1] > NECK + (.75 - p[2]) * .3;
let faces = [], fuv = [];
F.forEach((f, i) => { if (!f.some(v => cut(V[v], v))) { faces.push(f); fuv.push(FT[i]); } });
// keep the largest connected piece only (drops stray islands such as inner mouth parts)
{
  const parent = new Map(); const find = a => { while (parent.get(a) !== a) { parent.set(a, parent.get(parent.get(a))); a = parent.get(a); } return a; };
  for (const f of faces) for (const v of f) if (!parent.has(v)) parent.set(v, v);
  for (const f of faces) for (let k = 1; k < f.length; k++) parent.set(find(f[k]), find(f[0]));
  const size = new Map(); for (const f of faces) size.set(find(f[0]), (size.get(find(f[0])) || 0) + 1);
  const best = [...size].sort((a, b) => b[1] - a[1])[0][0];
  const keep = faces.map(f => find(f[0]) === best); faces = faces.filter((_, i) => keep[i]); fuv = fuv.filter((_, i) => keep[i]);
}
// compact
const remap = new Map(), P = [];
const arm = [];
for (const f of faces) for (const v of f) if (!remap.has(v)) { remap.set(v, P.length); P.push(V[v].slice()); arm.push(+armW[v].toFixed(3)); }
faces = faces.map(f => f.map(v => remap.get(v)));

// ---- caps: fan every boundary loop to its centroid ---------------------------------
const half = new Map(); // directed edge -> exists
for (const f of faces) f.forEach((a, k) => half.set(a + '>' + f[(k + 1) % f.length], true));
const next = new Map();
for (const f of faces) f.forEach((a, k) => { const b = f[(k + 1) % f.length]; if (!half.has(b + '>' + a)) next.set(b, a); }); // walk the hole against the face winding
const seen = new Set(), caps = [];
const mc = [0, 0, 0]; for (const p of P) for (let k = 0; k < 3; k++) mc[k] += p[k] / P.length;
const capRecipes=[];
// the cut's loop flattened as the page flattens it (src/pose.js: flattenLoop), on rows of [x, y, z]
function flattenCut(P,loop) {
  const F=Float64Array.from(loop.flatMap(i=>P[i])), c=new Float64Array(3), nrm=new Float64Array(3);
  flattenLoop(F,loop.map((_,k)=>k),c,nrm);
  loop.forEach((i,k)=>{for(let a=0;a<3;a++)P[i][a]=F[3*k+a];});
  return {c:Array.from(c),nrm:Array.from(nrm)};
}
for (const start of [...next.keys()]) {
  if (seen.has(start)) continue; const loop = []; let v = start;
  while (!seen.has(v)) { seen.add(v); loop.push(v); v = next.get(v); }
  const L=loop.length, {c,nrm}=flattenCut(P,loop);
  const out = (c[0] - mc[0]) * nrm[0] + (c[1] - mc[1]) * nrm[1] + (c[2] - mc[2]) * nrm[2] > 0 ? 1 : -1; // does the loop normal point away from the body?
  const ring = loop.map(i => { P.push(P[i].map((x, k) => c[k] + (x - c[k]) * .86)); return P.length - 1; });
  const ci = P.length; P.push(c.slice()); capRecipes.push({loop,ring,ci});
  const uvq = [[.02, .02], [.03, .02], [.03, .03], [.02, .03]];
  loop.forEach((a, k) => {
    const b = loop[(k + 1) % L], a2 = ring[k], b2 = ring[(k + 1) % L];
    faces.push([a, b, b2, a2]); fuv.push(uvq); faces.push([a2, b2, ci]); fuv.push(uvq.slice(0, 3));
  });
  caps.push({ at: c.map(x => +(x * SCALE).toFixed(3)), n: L, normal: nrm.map(x => +(x * out).toFixed(2)) });
}

// ---- MakeHuman clothes: exact vertex copies or weighted three-vertex bindings ----
const packPage = n => 'https://static.makehumancommunity.org/assets/assetpacks/underwear' + n + '.html';
// Consistent face/UV winding is needed to distinguish a fabric's front and lining.
// Follow each component from the donor mesh and preserve its majority orientation.
function orientCloth(faces, uvs, vertexCount) {
  const edges=new Map(), neighbors=faces.map(()=>[]);
  faces.forEach((face,i)=>face.forEach((a,k)=>{
    const b=face[(k+1)%face.length], key=Math.min(a,b)*vertexCount+Math.max(a,b), prior=edges.get(key);
    if (!prior) { edges.set(key,{a,i}); return; }
    if (prior.paired) throw Error('Non-manifold edge in garment at '+a+'/'+b);
    prior.paired=true;
    neighbors[i].push([prior.i,a===prior.a]); neighbors[prior.i].push([i,a===prior.a]);
  }));
  const flip=new Int8Array(faces.length).fill(-1);
  for(let start=0;start<faces.length;start++) {
    if(flip[start]!==-1)continue;
    const component=[start]; flip[start]=0; let flipped=0;
    for(let k=0;k<component.length;k++) {
      const i=component[k]; flipped+=flip[i];
      for(const [other,same] of neighbors[i]) {
        const expected=flip[i]^Number(same);
        if(flip[other]===-1) { flip[other]=expected; component.push(other); }
        else if(flip[other]!==expected)throw Error('Garment component cannot be consistently oriented');
      }
    }
    const inverse=Number(flipped>component.length/2);
    for(const i of component) if(flip[i]^inverse) { faces[i].reverse(); uvs[i].reverse(); }
  }
}
// A sewn edging can meet both sides of a cup at one donor edge. Separate the
// panels there for shading/subdivision, and retain permanent seams for the solver.
function splitSewnPanels(faces, verts, bind) {
  const links=new Map(), adjacency=faces.map(()=>[]), stride=verts.length;
  faces.forEach((f,i)=>f.forEach((a,k)=>{
    const b=f[(k+1)%f.length], id=Math.min(a,b)*stride+Math.max(a,b);
    if(!links.has(id))links.set(id,[]);
    links.get(id).push(i);
  }));
  if (![...links.values()].some(uses=>uses.length>2)) return [];
  for(const uses of links.values()) if(uses.length===2) {
    adjacency[uses[0]].push(uses[1]); adjacency[uses[1]].push(uses[0]);
  }
  const visited=new Uint8Array(faces.length), assigned=new Set(), stitches=[];
  for(let i=0;i<faces.length;i++) if(!visited[i]) {
    const queue=[i], remapPanel=new Map(); visited[i]=1;
    for(let s=0;s<queue.length;s++) {
      const fi=queue[s], f=faces[fi];
      for(let k=0;k<f.length;k++) {
        const v=f[k];
        if(!remapPanel.has(v)) {
          let copy=v;
          if(assigned.has(v)) {
            copy=verts.length; verts.push(verts[v]); bind.push(...bind.slice(9*v,9*v+9)); stitches.push([v,copy]);
          }
          assigned.add(v); remapPanel.set(v,copy);
        }
        f[k]=remapPanel.get(v);
      }
      for(const other of adjacency[fi])if(!visited[other]) { visited[other]=1; queue.push(other); }
    }
  }
  return stitches;
}
// Some MakeClothes garments (wolgade's) bind to hm08's helper-tights shell instead of the skin. The
// shell has no faces here, so a fit could not walk from it: such a vertex is bound again to three skin
// vertices, in one of two ways (garment(): shell).
//   'bridge' (upper wear, whose cup fit expects a bridge): the shell spans the cleavage and moves
//   forward with the breasts, the sternum under it does not, so the nearest skin triangle misses it
//   by up to 67 mm (p95 48 mm) at the largest cup. Of the 30 nearest skin vertices the three are taken
//   whose weighted motion best reproduces the shell's under the app's shape changes (every breast, rib
//   and leg target, and the full and mature styles), with the rest place in the same fit at REST_WEIGHT
//   so the offset stays short (p95 23 mm off at the largest cup, offsets under 12 mm). Weights sum to
//   one, none below -0.3.
//   'skin' (lower wear, which Legwear keeps on the skin): the nearest skin point, no offset. The shell
//   stands up to 3 cm off the cleft of the buttocks, where a brief's back lies in it.
// The build log prints the misses and offsets.
// lazy: 30 candidates and one fixed rest weight (a 4060-triple search per vertex, ~15 s per garment);
// widen the search or weight the rest place per region if a new garment's log shows larger misses.
const nBody=F.reduce((m,f)=>Math.max(m,...f),0)+1, REST_WEIGHT=3;
let shapeChanges=null, skinVertices=null, skinTriangles=null;
const rebound=[], reboundLog=[]; // per re-bound vertex: its largest miss over the shape changes, and its offset (decimetres)
function onSkin(x) {
  skinTriangles??=F.filter(f=>f.every(v=>remap.has(v))).flatMap(f=>f.length===4?[[f[0],f[1],f[2]],[f[0],f[2],f[3]]]:[f])
    .map(f=>({f,t:new Triangle(...f.map(v=>new Vector3(...V0[v])))}));
  const p=new Vector3(...x), q=new Vector3(), w=new Vector3();
  let best=Infinity, hit=null;
  for (const {f,t} of skinTriangles) {
    const d=t.closestPointToPoint(p,q).distanceToSquared(p);
    if (d<best) { best=d; t.getBarycoord(q,w); hit=[...f,w.x,w.y,w.z]; }
  }
  rebound.push([0,Math.sqrt(best)]);
  return hit;
}
function onBody(r,x) {
  shapeChanges??=[...fs.readdirSync(path.join(MH,'targets')).map(f=>f.replace(/\.target$/,''))
    .filter(n=>!/^(asian|caucasian|african|universal)-/.test(n)).map(n=>{const D=new Map(readTarget(n).map(([i,...d])=>[i,d]));return v=>D.get(v)??[0,0,0];}),
    ...['full','mature'].map(id=>{const M=morph(profiles[id]);return v=>M[v].map((c,k)=>c-V0[v][k]);})];
  skinVertices??=[...remap.keys()].filter(v=>v<nBody);
  const rows=3*shapeChanges.length+3;
  // a vertex's motion under each change, then its rest place (weighted): one flat row per axis
  const motion=v=>Float64Array.from([...shapeChanges.flatMap(d=>d(v)),...V0[v].map(c=>REST_WEIGHT*c)]);
  const shell=[0,1,2].map(k=>motion(r[k])), goal=shell[0].map((_,q)=>r[3]*shell[0][q]+r[4]*shell[1][q]+r[5]*shell[2][q]);
  for (let a=0;a<3;a++) goal[rows-3+a]=REST_WEIGHT*x[a];
  const near=skinVertices.map(v=>[v,(V0[v][0]-x[0])**2+(V0[v][1]-x[1])**2+(V0[v][2]-x[2])**2])
    .sort((a,b)=>a[1]-b[1]).slice(0,30).map(([v])=>[v,motion(v)]);
  let best=Infinity, hit=null;
  for (let i=0;i<near.length;i++) for (let j=i+1;j<near.length;j++) for (let k=j+1;k<near.length;k++) {
    // goal - A ≈ u (B - A) + t (C - A) over every row: 2x2 normal equations
    const A=near[i][1],B=near[j][1],C=near[k][1];
    let bb=0,bc=0,cc=0,gb=0,gc=0;
    for (let q=0;q<rows;q++) { const b=B[q]-A[q],c=C[q]-A[q],g=goal[q]-A[q]; bb+=b*b;bc+=b*c;cc+=c*c;gb+=g*b;gc+=g*c; }
    const det=bb*cc-bc*bc; if (det<1e-12) continue;
    const u=(gb*cc-gc*bc)/det, t=(gc*bb-gb*bc)/det;
    if (u< -.3 || t< -.3 || 1-u-t< -.3) continue;
    let err=0;
    for (let q=0;q<rows;q++) err+=(A[q]+u*(B[q]-A[q])+t*(C[q]-A[q])-goal[q])**2;
    if (err<best) { best=err; hit=[near[i][0],near[j][0],near[k][0],1-u-t,u,t]; }
  }
  if (!hit) throw Error('No skin binding for a helper-bound garment vertex at '+x.map(v=>v.toFixed(2)));
  const fit=[0,1,2].map(k=>motion(hit[k])), miss=s=>Math.hypot(...[0,1,2].map(a=>goal[3*s+a]-hit[3]*fit[0][3*s+a]-hit[4]*fit[1][3*s+a]-hit[5]*fit[2][3*s+a]));
  rebound.push([Math.max(...shapeChanges.map((_,s)=>miss(s))),miss(shapeChanges.length)/REST_WEIGHT]);
  return hit;
}
// Prints whose colours meet in hard edges. Lossy WebP keeps colour at half resolution, which bleeds
// one colour into the other along every edge (the bandeau's blue and brown turn purple); these ship
// near-lossless instead (full-resolution colour, each channel within 2 levels of the source).
const SHARP_PRINTS=new Set(['bandbikinibra.png','bikinibra2.png']);
// The donor hosiery textures paint reinforcements on the foot (the stockings a denser toe edged with a seam, the
// pantyhose a heel patch). The foot is knitted plain to the tip: the texels of the faces within 12 cm of the sole,
// and a margin of one hundredth of the texture round them (the donor paints past the faces, which the mip levels
// would bring back in), are painted with the plain knit's own texel, read on the front of the calf.
const PLAIN_FOOT=new Set(['sheer-stockings','pantyhose-01']);
const PAINT_FOOT=`import sys, json
from PIL import Image, ImageDraw
d = json.load(sys.stdin); im = Image.open(sys.argv[1]).convert('RGBA'); w, h = im.size
at = lambda uv: (uv[0] * w, (1 - uv[1]) * h)
plain = im.getpixel(tuple(min(int(c), n - 1) for c, n in zip(at(d['calf']), (w, h))))
draw = ImageDraw.Draw(im)
for f in d['faces']:
    p = [at(uv) for uv in f]; draw.polygon(p, fill=plain); draw.line(p + p[:1], fill=plain, width=2 * (w // 100) + 1)
im.save(sys.argv[2])`;
function plainFoot(source,verts,gf,guv) {
  const sole=Math.min(...verts.map(v=>v[1])); let calf=null, front=-Infinity; // decimetres
  gf.forEach((f,fi)=>f.forEach((v,k)=>{ const [,y,z]=verts[v]; if (Math.abs(y-sole-2)<.2 && z>front) { front=z; calf=guv[fi][k]; } }));
  const faces=guv.filter((_,fi)=>gf[fi].every(v=>verts[v][1]<sole+1.2));
  if (!calf || !faces.length) throw Error('No foot or calf found for '+source);
  const out=path.join(os.tmpdir(),'plain-foot-'+path.basename(source));
  execFileSync('python3',['-c',PAINT_FOOT,source,out],{input:JSON.stringify({calf,faces})});
  return out;
}
function garment(id, dir, label, profile, closure, author = 'punkduck', shell = 'bridge') {
  const D = path.join(MH, 'clothes', dir);
  const lines = fs.readFileSync(path.join(D, dir + '.mhclo'), 'utf8').split(/\r?\n/).map(l=>l.trim());
  const field = (ls, k) => (ls.find(l=>l.startsWith(k+' ')) || '').split(/\s+/).slice(1);
  if (field(lines,'basemesh')[0] !== 'hm08') throw Error(dir + ': expected hm08 body bindings');
  const scale = ['x_scale','y_scale','z_scale'].map((key,axis)=>{
    const spec=field(lines,key);
    if (!spec.length) return 1;
    const [a,b,ref]=spec.map(Number);
    if (!V[a] || !V[b] || !(ref>0)) throw Error(dir + ': invalid '+key);
    return Math.abs(V0[a][axis]-V0[b][axis])/ref;
  });
  const loose = v => {
    if (!Number.isInteger(v) || !V[v]) throw Error(dir + ': missing body vertex ' + v);
    if (!remap.has(v)) { remap.set(v,P.length); P.push(V[v].slice()); arm.push(+armW[v].toFixed(3)); }
    return remap.get(v);
  };
  const bind = [];
  let reading = false;
  for (const line of lines) {
    if (!line || line.startsWith('#') || line.startsWith('//')) continue;
    if (/^[a-z_]/i.test(line)) { reading = /^verts(?:\s|$)/.test(line); continue; }
    if (!reading) continue;
    const r = line.split(/\s+/).map(Number);
    if ((r.length!==1 && r.length!==6 && r.length!==9) || !r.every(Number.isFinite)) throw Error(dir+': invalid binding '+line);
    if (r.length===1) r.push(r[0],r[0],1,0,0);
    if (r.slice(0,3).some(v=>v>=nBody)) { // bound to MakeHuman's helper shell: see onBody
      const x=[0,1,2].map(k=>r[3]*V0[r[0]][k]+r[4]*V0[r[1]][k]+r[5]*V0[r[2]][k]+(r[k+6]??0)*scale[k]), [a,b,c,...w]=shell==='skin'?onSkin(x):onBody(r,x);
      bind.push(loose(a),loose(b),loose(c),...w.map(t=>+t.toFixed(6)));
      for (let k=0;k<3;k++) bind.push(shell==='skin'?0:+((x[k]-w[0]*V0[a][k]-w[1]*V0[b][k]-w[2]*V0[c][k])*SCALE).toFixed(5));
      continue;
    }
    bind.push(loose(r[0]),loose(r[1]),loose(r[2]),r[3],r[4],r[5]);
    for (let k=0;k<3;k++) bind.push(+((r[k+6]??0)*scale[k]*SCALE).toFixed(5));
  }
  if (rebound.length) {
    const q=(list,f)=>(100*list.map(f).sort((a,b)=>a-b)[Math.floor(.95*(list.length-1))]).toFixed(1)+' / '+(100*Math.max(...list.map(f))).toFixed(1);
    reboundLog.push(shell==='skin'?`${dir}: ${rebound.length} vertices laid on the skin; the shell stood p95/max ${q(rebound,e=>e[1])} mm off it`:
      `${dir}: ${rebound.length} vertices bound to the skin again; shape-change miss p95/max ${q(rebound,e=>e[0])} mm, offset p95/max ${q(rebound,e=>e[1])} mm`);
    rebound.length=0;
  }
  const verts=[], vt=[], gf=[], guv=[];
  for (const l of fs.readFileSync(path.join(D,field(lines,'obj_file')[0]),'utf8').split(/\r?\n/)) {
    const [kind,...values]=l.trim().split(/\s+/);
    if (kind==='v') verts.push(values.slice(0,3).map(Number));
    else if (kind==='vt') vt.push(values.slice(0,2).map(x=>+(+x).toFixed(5)));
    else if (kind==='f') {
      const corners=values.map(v=>v.split('/').map(Number));
      if (corners.length<3 || corners.length>4 || corners.some(([i,uv])=>!verts[i-1] || !vt[uv-1]))
        throw Error(dir+': invalid garment face '+l);
      gf.push(corners.map(([i])=>i-1)); guv.push(corners.map(([,uv])=>vt[uv-1]));
    }
  }
  if (bind.length!==9*verts.length || !gf.length) throw Error(dir+': garment mesh/binding count mismatch');
  const seamPairs=[];
  const seamCount=({classic:11,french:8,transparent:4})[id];
  if (seamCount) {
    // This closed back band has a modeled center column shared by its two sides.
    // Split only the rear midline; when fastened the cloth solver joins each pair.
    const midline=new Map();
    for (const f of gf) {
      if (!f.every(i=>verts[i][2]<0) || !f.some(i=>verts[i][0]<0) || f.some(i=>verts[i][0]>0)) continue;
      if (id==='transparent' && f.some(i=>verts[i][1]>3.2)) continue; // the upper halter is a continuous loop
      for (let i=0;i<f.length;i++) {
        const v=f[i];
        if (verts[v][0]!==0) continue;
        if (!midline.has(v)) {
          const duplicate=bind.length/9;
          midline.set(v,duplicate); seamPairs.push([v,duplicate]); bind.push(...bind.slice(v*9,v*9+9)); verts.push(verts[v]);
        }
        f[i]=midline.get(v);
      }
    }
    if (seamPairs.length!==seamCount) throw Error(dir+': back-band center seam changed; check the donor mesh');
  }
  const stitchPairs=splitSewnPanels(gf,verts,bind);
  orientCloth(gf,guv,verts.length);
  const material=fs.readFileSync(path.join(D,field(lines,'material')[0]),'utf8').split(/\r?\n/).map(l=>l.trim());
  const maps={};
  // A texture is served as WebP under the material's own name. One kept beside the garment's source
  // files is converted here when its WebP is missing (delete the WebP to convert again; needs cwebp):
  // lossy colour with sharp chroma (a normal map's x and y), lossless alpha, colour kept under
  // transparent texels. A bump map ships as the tangent-space normal map derived from it
  // (tools/build-cotton-textures.py).
  for (const [channel,key] of [['diffuse','diffuseTexture'],['normal','normalmapTexture'],['normal','bumpTexture'],['roughness','roughnessmapTexture']]) {
    const filename=field(material,key)[0]; if (!filename) continue;
    if (maps[channel]) throw Error(dir+': two '+channel+' textures');
    const source=path.join(D,filename), served=path.join(here,'..','public/garments',id==='triangle'?'':id,filename.replace(/\.\w+$/,'.webp'));
    if (fs.existsSync(source) && !fs.existsSync(served)) fs.mkdirSync(path.dirname(served),{recursive:true}), execFileSync('cwebp',['-quiet',...(SHARP_PRINTS.has(filename)?['-near_lossless','60','-q','100']:['-q','90','-alpha_q','100','-sharp_yuv']),'-exact','-m','6',PLAIN_FOOT.has(id)&&channel==='diffuse'?plainFoot(source,verts,gf,guv):source,'-o',served]);
    const local=[filename,filename.replace(/\.\w+$/,'.webp')].map(f=>path.posix.join('public/garments',id==='triangle'?'':id,f))
      .find(f=>fs.existsSync(path.join(here,'..',f)));
    if (!local) throw Error(dir+': missing '+channel+' texture '+filename);
    maps[channel]='./'+local;
  }
  const classic=id==='classic', mixed=id==='transparent';
  const license=classic?'CC BY':mixed?'CC BY 3.0 (MHCLO) / AGPL-3.0 (OBJ)':'CC BY 3.0';
  const alphaMode=({french:'lace',transparent:'sheer','sheer-stockings':'sheer','french-briefs':'lace','french-thong':'lace','string-2':'sheer','string-4':'lace','suspender-belt':'lace'})[id];
  const supportsAlpha=field(material,'transparent')[0]==='True' || material.includes('shaderConfig transparency True');
  if(alphaMode && (!supportsAlpha || !maps.diffuse)) throw Error(dir+': expected donor RGBA material');
  return { id,label,profile,closure,name:field(lines,'name').join(' '),author,credit:author+' · MakeHuman Community · '+license,
    sourceUrl:packPage(classic?'03':'02'),license,licenseUrl:classic?'https://static.makehumancommunity.org/assets/assetpacks/faq.html':'https://creativecommons.org/licenses/by/3.0/',
    ...(mixed ? {meshLicense:'AGPL-3.0',meshLicenseUrl:'https://www.gnu.org/licenses/agpl-3.0.html',
      meshSourceUrl:'./tools/makehuman/clothes/punkduck_transparent_bra/transparent_bra.obj'} : {}),
    ...(alphaMode ? { alphaMode, alphaSource:'diffuse' } : {}),
    maps,bind,faces:gf,uvs:guv,...(seamPairs.length?{seamPairs}:{}),...(stitchPairs.length?{stitchPairs}:{}) };
}
while (arm.length < P.length) arm.push(0);
const nSkin=P.length;
// wolgade's cotton set (Underwear 01): the source files and textures are CC0.
const wolgade={sourceUrl:packPage('01'),license:'CC0',licenseUrl:'https://creativecommons.org/publicdomain/zero/1.0/',credit:'wolgade · MakeHuman Community · CC0'};
const bra=garment('triangle','punkduck_bikini02_bra','系带三角','soft','tie');
const garments={
  bandeau:garment('bandeau','punkduck_bandeau_bikini_bra','印花抹胸','band','clasp'),
  sport:garment('sport','punkduck_sport_bra','运动背心','sport','pullover'),
  classic:garment('classic','joepal_plain_bra','经典模杯','molded','clasp','Joel Palmius'),
  french:garment('french','punkduck_french_lingerie_bra','法式文胸','lace','clasp'),
  transparent:garment('transparent','punkduck_transparent_bra','薄纱文胸','sheer','tie'),
  'cotton-top':{...garment('cotton-top','wolgade_female_top_01','棉质背心','cotton','pullover','wolgade'),...wolgade},
};

const lowerGarments={
  'sport-briefs':{...garment('sport-briefs','punkduck_sport_briefs','运动内裤','stretch-knit','elastic'),category:'briefs'},
  'french-briefs':{...garment('french-briefs','punkduck_french_lingerie_mini_briefs','法式迷你内裤','lace','elastic'),category:'briefs'},
  'french-thong':{...garment('french-thong','punkduck_french_lingerie_thong','法式丁字裤','lace','elastic'),category:'briefs'},
  'cotton-briefs':{...garment('cotton-briefs','wolgade_female_panties_01','棉质内裤','cotton','elastic','wolgade','skin'),category:'briefs',...wolgade},
  'string-2':{...garment('string-2','punkduck_string_2','细带丁字裤','sheer-knit','elastic'),category:'briefs',
    license:'CC BY 3.0 (MHCLO) / AGPL-3.0 (OBJ)',credit:'punkduck · MakeHuman Community · CC BY (catalog), CC BY 3.0 (MHCLO), AGPL-3.0 (OBJ)',
    meshLicense:'AGPL-3.0',meshLicenseUrl:'https://www.gnu.org/licenses/agpl-3.0.html',meshSourceUrl:'./tools/makehuman/clothes/punkduck_string_2/string2.obj'},
  'string-4':{...garment('string-4','punkduck_string_4','宽腰蕾丝丁字裤','lace','elastic'),category:'briefs',
    license:'CC BY (catalog) / AGPL-3.0 (OBJ, MHCLO)',licenseUrl:'https://www.gnu.org/licenses/agpl-3.0.html',credit:'punkduck · MakeHuman Community · CC BY (catalog), AGPL-3.0 (OBJ, MHCLO)',
    meshLicense:'AGPL-3.0',meshLicenseUrl:'https://www.gnu.org/licenses/agpl-3.0.html',meshSourceUrl:'./tools/makehuman/clothes/punkduck_string_4/string4.obj'},
  'suspender-belt':{...garment('suspender-belt','punkduck_french_lingerie_suspender_belt','法式吊袜带','lace','elastic'),category:'belt'},
  'pantyhose-01':{...garment('pantyhose-01','kwnet_at_pantyhose01','透肤连裤袜','sheer-knit','elastic','kwnet_at'),
    category:'hosiery',waistband:'pelvis',alphaMode:'sheer',alphaSource:'diffuse',sourceUrl:packPage('01'),
    license:'CC0 (catalog) / AGPL-3.0 (OBJ, MHCLO)',licenseUrl:'https://www.gnu.org/licenses/agpl-3.0.html',
    credit:'kwnet_at · MakeHuman Community · CC0 (catalog), AGPL-3.0 (OBJ, MHCLO)',
    meshLicense:'AGPL-3.0',meshLicenseUrl:'https://www.gnu.org/licenses/agpl-3.0.html',meshSourceUrl:'./tools/makehuman/clothes/kwnet_at_pantyhose01/pantyhose01.obj'},
  'sheer-stockings':{...garment('sheer-stockings','punkduck_french_lingerie_stockings','长筒丝袜','sheer-knit','elastic'),category:'hosiery'},
};

const pelvis=graftPelvis(path.join(MH,'adult_female_genitalia_remapped'),V,remap,P,faces,fuv,V0);
faces=pelvis.faces; fuv=pelvis.uvs;
while(arm.length<P.length)arm.push(0);

// ---- morph targets ---------------------------------------------------------------
const TARGETS = ['cup-maxcup-maxfirmness', 'cup-maxcup-averagefirmness', 'cup-maxcup-minfirmness', 'cup-averagecup-maxfirmness', 'cup-averagecup-minfirmness',
  'cup-mincup-maxfirmness', 'cup-mincup-averagefirmness', 'cup-mincup-minfirmness',
  'breast-dist-decr', 'breast-dist-incr', 'breast-point-decr', 'breast-point-incr', 'breast-trans-down', 'breast-trans-up', 'breast-volume-vert-down', 'breast-volume-vert-up'];
const targets = {};
const ribTargets={};
for (const name of [...TARGETS,...['underbust','bust','waist'].map(key=>'measure-'+key+'-circ-incr')]) {
  const idx = [], d = [];
  for (const [i, x, y, z] of readTarget(name)) if (remap.has(i)) { idx.push(remap.get(i)); d.push(+(x * SCALE).toFixed(5), +(y * SCALE).toFixed(5), +(z * SCALE).toFixed(5)); }
  if(name.startsWith('measure-')) ribTargets[name.split('-')[1]]={idx,d};
  else targets[name.replace(/^cup-|^breast-/, '')] = { idx, d };
}

const meters=v=>+(v*SCALE).toFixed(5);
const LANDMARK_BONES={pelvis:'root',leftHip:'upperleg01.L',rightHip:'upperleg01.R',leftKnee:'lowerleg01.L',rightKnee:'lowerleg01.R',leftAnkle:'foot.L',rightAnkle:'foot.R',
  leftShoulder:'upperarm01.L',rightShoulder:'upperarm01.R',leftElbow:'lowerarm01.L',rightElbow:'lowerarm01.R',leftWrist:'wrist.L',rightWrist:'wrist.R'};
function measurements(pos,posed) {
  const min=[Infinity,Infinity,Infinity],max=[-Infinity,-Infinity,-Infinity];
  let leftSole=-1,rightSole=-1;
  for(let i=0;i<nSkin;i++) {
    const p=pos[i];
    for(let a=0;a<3;a++){min[a]=Math.min(min[a],p[a]);max[a]=Math.max(max[a],p[a]);}
    if(p[0]>=0){if(leftSole<0 || p[1]<pos[leftSole][1])leftSole=i;}
    else if(rightSole<0 || p[1]<pos[rightSole][1])rightSole=i;
  }
  const landmarks={};
  for(const [name,bone]of Object.entries(LANDMARK_BONES)) {
    const p=joint(posed,bone+'____head');
    let vertex=0,distance=Infinity;
    for(let i=0;i<nSkin;i++) {
      const q=pos[i], d=(p[0]-q[0])**2+(p[1]-q[1])**2+(p[2]-q[2])**2;
      if(d<distance){distance=d;vertex=i;}
    }
    landmarks[name]={position:p.map(meters),vertex};
  }
  for(const [name,source] of [['leftUnderbust',UNDERBUST[0]],['rightUnderbust',UNDERBUST[1]]]) {
    const vertex=remap.get(source);
    if(vertex===undefined)throw Error('The MakeHuman underbust tape lost its chest-wall landmark '+source);
    landmarks[name]={vertex,position:pos[vertex].map(meters)};
  }
  landmarks.leftSole={position:pos[leftSole].map(meters),vertex:leftSole};
  landmarks.rightSole={position:pos[rightSole].map(meters),vertex:rightSole};
  return {bounds:{min:min.map(meters),max:max.map(meters),height:meters(max[1]-min[1])},feetY:meters(min[1]),landmarks};
}
const baseline=measurements(P,V);
const leftLeg=weightOf(rig.chain('upperleg01.L')),rightLeg=weightOf(rig.chain('upperleg01.R'));
const leg=new Array(P.length).fill(0);
for(const [source,i] of remap)leg[i]=+Math.max(-1,Math.min(1,leftLeg[source]-rightLeg[source])).toFixed(4);
const stylesDir=path.join(here,'..','public','bodies');fs.mkdirSync(stylesDir,{recursive:true});
const bodyStyles={standard:{label:profiles.standard.label,feetY:baseline.feetY,bounds:baseline.bounds}};
const styleFiles=[];
// Donor-space posed points -> the packed vertex layout of body.json (decimetres).
function pack(posed,rest) {
  const pos=new Array(P.length);
  for(const [source,i]of remap)pos[i]=posed[source].slice();
  pelvis.pose(pos,posed,rest);
  for(const {loop,ring,ci} of capRecipes) { // as the page lays the cap again (src/pose.js: closeCap)
    const ids=[...loop,...ring,ci], L=loop.length, F=new Float64Array(3*ids.length);F.set(loop.flatMap(i=>pos[i]));
    closeCap(F,{loop:loop.map((_,k)=>k),ring:ring.map((_,k)=>L+k),ci:2*L});
    ids.forEach((i,k)=>{pos[i]=[F[3*k],F[3*k+1],F[3*k+2]];});
  }
  return pos;
}
// Positions of every body.json vertex (metres, the file's frame: before the
// runtime's vertical shift) for one body style, in its static stance plus `extra`
// joint rotations applied on top of it:
//   bodyPositions('full',[{bone:'lowerleg01.L',bend:25}])
// Subtract bodyPositions(id) for per-vertex offsets from the static stance.
export function bodyPositions(id='standard',extra=[],legs={}) {
  if(!Object.hasOwn(profiles,id))throw Error('Unknown body style: '+id);
  const pos=pack(adult(profiles[id],extra,legs),morph(profiles[id],legs)), out=new Float64Array(3*pos.length);
  pos.forEach((p,i)=>{for(let k=0;k<3;k++)out[3*i+k]=p[k]*SCALE;});
  return out;
}
export const bodyStyleIds=Object.keys(profiles);

// ---- pull reaction -------------------------------------------------------------
// The standing body's own answer to a pull on its left lower body, at full load.
// src/app/reflex.js sets the load, src/app/figure.js adds the offsets to the drawn skin
// and lower wear; the right side is the mirror image.
//   The pelvis drops on the pulled side under an upright trunk (the root turns about
//   spine05 and spine05 turns back, so nothing above the waist moves); the other leg
//   turns back under the moved hip and stays planted; the pulled leg flexes at the hip
//   and knee, turns in a little and keeps its forefoot on the floor (the ankle angle
//   is solved per style).
// Stored sparse over the vertices it moves, with their mirror partners:
//   pullAt      the support entries the pull moves (gaps between entry numbers)
//   pull        full-load offsets of the left pull there (integers, 10 µm); a style file stores
//               its own as differences from these
//   rightAt, pullRight   the grafted pelvic detail is not authored symmetric: its right pull as posed
//   leg, foot   the share of each vertex that turns with the left leg / the left foot (1/1000).
//               figure.js turns the legs back under the small whole-body lean with these.
//   arm         the share that turns with the left forearm at the elbow (1/1000): figure.js swings a
//               hand out when the thigh beside it moves toward it.
// lazy: one full-load pose, blended linearly (a chord, about 3 mm short of the arc at half load for this
// 20° knee); store the half-load pose as well (quadratic blend) if the reaction must bend much further.
export const PULL={tilt:3.5,flex:10,knee:20,twist:3,adduct:1}; // degrees
const DEG=Math.PI/180; export const TAPER=[.02,.10]; // y (m): above this the waist blends into the still trunk
const posedJoint=(id,bone,legs={})=>joint(adult(profiles[id],[],legs),bone+'____head').map(x=>x*SCALE);
export function pullPose(id,plantar=0,p=PULL,legs={}) {
  // the planted hip swings a little with the pelvis: turn that leg back so its foot stays put
  const c=posedJoint(id,'spine05',legs), hip=posedJoint(id,'upperleg01.R',legs), ankle=posedJoint(id,'foot.R',legs);
  const a=-p.tilt*DEG, dx=hip[0]-c[0], dy=hip[1]-c[1], slide=dx*Math.cos(a)-dy*Math.sin(a)-dx;
  const plant=-slide/Math.hypot(hip[0]-ankle[0],hip[1]-ankle[1])/DEG;
  return [
    {bone:'root',axis:[0,0,1],angle:-p.tilt,about:'spine05'},
    {bone:'spine05',axis:[0,0,1],angle:p.tilt},
    {bone:'upperleg01.R',axis:[0,0,1],angle:p.tilt+plant},
    {bone:'foot.R',axis:[0,0,1],angle:-plant},
    {bone:'upperleg01.L',axis:[0,0,1],angle:p.tilt-p.adduct},
    {bone:'upperleg01.L',axis:[1,0,0],angle:-p.flex},
    {bone:'upperleg01.L',twist:p.twist},
    {bone:'lowerleg01.L',bend:p.knee},
    {bone:'foot.L',axis:[1,0,0],angle:plantar},
  ];
}
// Every packed vertex's mirror partner: the nearest vertex to its reflection (the grafted
// pelvic detail is not authored symmetric; it misses by under 4 mm).
function mirrorMap(rest) {
  const n=rest.length/3, cell=.004, grid=new Map(), key=(x,y,z)=>x+','+y+','+z, out=new Int32Array(n);
  for(let i=0;i<n;i++){const k=key(...[0,1,2].map(a=>Math.round(rest[3*i+a]/cell)));if(!grid.has(k))grid.set(k,[]);grid.get(k).push(i);}
  for(let i=0;i<n;i++){
    const x=-rest[3*i],y=rest[3*i+1],z=rest[3*i+2],c=[x,y,z].map(v=>Math.round(v/cell));let best=Infinity;
    for(let a=-1;a<=1;a++)for(let b=-1;b<=1;b++)for(let d=-1;d<=1;d++)for(const j of grid.get(key(c[0]+a,c[1]+b,c[2]+d))??[]){
      const e=(rest[3*j]-x)**2+(rest[3*j+1]-y)**2+(rest[3*j+2]-z)**2;if(e<best){best=e;out[i]=j;}
    }
    if(!(best<.004**2))throw Error('Vertex '+i+' has no mirror partner within 4 mm');
  }
  return out;
}
const smoothstep=(a,b,x)=>{const t=Math.min(1,Math.max(0,(x-a)/(b-a)));return t*t*(3-2*t);};
// legs: lower-body slider values; near: a known ankle angle to search around (degrees).
function pullField(id,legs={},near=null) {
  const rest=bodyPositions(id,[],legs), n=rest.length/3, feet=Math.min(...Array.from({length:n},(_,i)=>rest[3*i+1]));
  const ankle=posedJoint(id,'foot.L',legs), foot=s=>Array.from({length:n},(_,i)=>i).filter(i=>s*rest[3*i]>0 && rest[3*i+1]<feet+.09);
  const fore=foot(1).filter(i=>rest[3*i+2]>ankle[2]+.03), planted=foot(-1);
  const lowest=(P,list)=>Math.min(...list.map(i=>P[3*i+1]));
  // forefoot on the floor: as low as the planted sole (the toe-down branch falls monotonically)
  let lo=near===null?-20:near-8,hi=near===null?40:near+8,pos;
  for(let k=0;k<(near===null?22:16);k++){const m=(lo+hi)/2;pos=bodyPositions(id,pullPose(id,m,PULL,legs),legs);if(lowest(pos,fore)>lowest(pos,planted))lo=m;else hi=m;}
  const plantar=+((lo+hi)/2).toFixed(3); pos=bodyPositions(id,pullPose(id,plantar,PULL,legs),legs);
  const mirrored=bodyPositions(id,pullPose(id,plantar,PULL,legs).map(mirrorEntry),legs), field=new Float64Array(3*n), right=new Float64Array(3*n);
  for(let i=0;i<n;i++){const t=1-smoothstep(TAPER[0],TAPER[1],rest[3*i+1]);for(let k=0;k<3;k++){field[3*i+k]=t*(pos[3*i+k]-rest[3*i+k]);right[3*i+k]=t*(mirrored[3*i+k]-rest[3*i+k]);}}
  return {plantar,field,right,rest};
}
// The share of each vertex a small turn of `bone` carries, from central differences about
// three axes (exact for skinned vertices; a fit for the grafted pelvic detail).
function carried(bone) {
  const rest=bodyPositions('standard'), n=rest.length/3, head=posedJoint('standard',bone), d=.25;
  const num=new Float64Array(n), den=new Float64Array(n);
  for(const axis of [[1,0,0],[0,1,0],[0,0,1]]){
    const a=bodyPositions('standard',[{bone,axis,angle:d}]), b=bodyPositions('standard',[{bone,axis,angle:-d}]);
    for(let i=0;i<n;i++){
      const r=[0,1,2].map(k=>rest[3*i+k]-head[k]), w=[axis[1]*r[2]-axis[2]*r[1],axis[2]*r[0]-axis[0]*r[2],axis[0]*r[1]-axis[1]*r[0]].map(v=>v*d*DEG);
      for(let k=0;k<3;k++){num[i]+=(a[3*i+k]-b[3*i+k])/2*w[k];den[i]+=w[k]*w[k];}
    }
  }
  return Float64Array.from(num,(v,i)=>den[i]>1e-12?Math.min(1,Math.max(0,v/den[i])):0);
}
const fields=Object.fromEntries(bodyStyleIds.map(id=>[id,pullField(id)]));
const legShare=carried('upperleg01.L'), footShare=carried('foot.L');
// The forearm and hand turn at the elbow (the upper arm beside the chest stays put; the turn fades in
// over the elbow so the skin there bends smoothly).
const armShare=(()=>{
  const w=carried('lowerarm01.L'), rest=fields.standard.rest, s=posedJoint('standard','lowerarm01.L');
  return w.map((v,i)=>v*smoothstep(.02,.07,s[1]-rest[3*i+1]));
})();
const reaction=(()=>{
  const n=P.length, mirror=mirrorMap(fields.standard.rest), q=v=>Math.round(v*1e5), share=v=>Math.round(v*1000);
  const used=new Uint8Array(n);
  for(let i=0;i<n;i++){
    if(share(legShare[i])||share(footShare[i])||share(armShare[i]))used[i]=1;
    for(const id of bodyStyleIds)for(let k=0;k<3;k++)if(q(fields[id].field[3*i+k]))used[i]=1;
  }
  for(let i=0;i<n;i++)if(used[i])used[mirror[i]]=1;
  const idx=[];for(let i=0;i<n;i++)if(used[i])idx.push(i);
  // the pull itself moves only part of the support (the arms only turn): list where, then its offsets.
  // A style stores its offsets as the difference from the standard ones.
  const at=[...idx.keys()].filter(k=>bodyStyleIds.some(id=>[0,1,2].some(c=>q(fields[id].field[3*idx[k]+c]))));
  const offsets=id=>at.flatMap(k=>[0,1,2].map(c=>q(fields[id].field[3*idx[k]+c])));
  const standard=offsets('standard'), pull=id=>id==='standard'?standard:offsets(id).map((d,j)=>d-standard[j]);
  // The grafted pelvic detail has no exact mirror partners: its right pull is stored as posed.
  const own=[...idx.keys()].filter(k=>idx[k]>=pelvis.start&&at.includes(k));
  const rights=id=>own.flatMap(k=>[0,1,2].map(c=>q(fields[id].right[3*idx[k]+c])));
  const right0=rights('standard'), right=id=>id==='standard'?right0:rights(id).map((d,j)=>d-right0[j]);
  return {idx,mirror,pull,right,at,own,q,
    asset:{pose:PULL,plantar:fields.standard.plantar,idx:idx.map((v,k)=>k?v-idx[k-1]:v),
      leg:idx.map(i=>share(legShare[i])),foot:idx.map(i=>share(footShare[i])),arm:idx.map(i=>share(armShare[i])),
      pullAt:at.map((k,j)=>j?k-at[j-1]:k),pull:standard,rightAt:own.map((k,j)=>j?k-own[j-1]:k),pullRight:right0}};
})();
// ---- the stances (body-pose.mjs: STANCES) ----------------------------------------------------
// Posed in the frame of the chest: everything above the waist stays exactly where the natural stance has it
// (the breasts, the cup fit, the tape measures and the upper garment are the same body), the pelvis and legs
// turn below it and the forearms swing at the elbows. Above SWAY_TAPER[0] the offsets fade out and from
// SWAY_TAPER[1] (y, m, file frame, on the standard body: under the skin the breasts move) they are zero; arms
// are not faded. The runtime (src/human.js: withStance) turns the drawn figure by `roll` about the floor point
// under the origin and moves it by `shift` (x) and `lift` (y): the shoulders lean, the soles land on the floor.
// Solved per style, as the stance's entry asks: a foot's pitch, one foot level with the other (the free
// forefoot on the floor), the centre of mass (volume centroid) over the feet's contact; then the legs at least
// the room they have standing naturally (at most 9 mm, as legFit) and each hand at least as far off the hip
// and thigh as standing naturally (at most 7 mm).
const fits=new Map(), fitRest=new Map(); // the stance's leg fits (endFit, below): declared before the stance uses them
let surface1=null;
export const SWAY_TAPER=[.08,.18]; // the lowest cage vertex the mobile breast skin is refined from lies at .1826
let swaySurface=null, packedAdjacency=null;
const packedNeighbours=()=>packedAdjacency??=neighbours(P.length,faces);
const solveRoot=(f,a,b,tol,steps=24)=>{ // Illinois regula falsi on a bracket; returns the last x tried
  let fa=f(a),fb=f(b),side=0,x=a;
  if(fa*fb>0)return Math.abs(fa)<Math.abs(fb)?(f(a),a):(f(b),b);
  for(let k=0;k<steps;k++){
    x=(a*fb-b*fa)/(fb-fa);const fx=f(x);if(Math.abs(fx)<tol)return x;
    if(fx*fb>0){b=x;fb=fx;if(side===-1)fa/=2;side=-1;}else{a=x;fa=fx;if(side===1)fb/=2;side=1;}
  }
  return x;
};
function volumeCentroid(W) {
  let v=0;const c=[0,0,0];
  for(const f of faces)for(let k=1;k+1<f.length;k++){
    const a=3*f[0],b=3*f[k],d=3*f[k+1];
    const vol=(W[a]*(W[b+1]*W[d+2]-W[b+2]*W[d+1])-W[a+1]*(W[b]*W[d+2]-W[b+2]*W[d])+W[a+2]*(W[b]*W[d+1]-W[b+1]*W[d]))/6;
    v+=vol;for(let q=0;q<3;q++)c[q]+=vol*(W[a+q]+W[b+q]+W[d+q])/4;
  }
  return c.map(x=>x/v);
}
// One stance of the table (body-pose.mjs: STANCES) on one body style.
function stanceField(id,def) {
  const profile=profiles[id], N=bodyPositions(id), n=N.length/3, Y=fields.standard.rest, deg=Math.PI/180;
  let feet=Infinity;for(let i=0;i<n;i++)feet=Math.min(feet,N[3*i+1]);
  const fade=Float64Array.from({length:n},(_,i)=>arm[i]>.5?1:1-smoothstep(SWAY_TAPER[0],SWAY_TAPER[1],Y[3*i+1]));
  const rigid=pack(adult(profile,def.pose(def.start).filter(e=>e.bone==='root'||e.bone==='spine03')),morph(profile)); // the pelvis turned, nothing else
  const post=pelvis.posterior.center, cleft=Float64Array.from({length:n},(_,i)=>1-smoothstep(.03,.07,Math.hypot(N[3*i]-N[3*post],N[3*i+1]-N[3*post+1],N[3*i+2]-N[3*post+2])));
  const roll=def.roll*deg,c=Math.cos(roll),s=Math.sin(roll);
  const foot=side=>Array.from({length:n},(_,i)=>i).filter(i=>side*N[3*i]>0&&N[3*i+1]<feet+.09), soles={L:foot(1),R:foot(-1)};
  const other=side=>side==='L'?'R':'L', give=def.give==='L'?1:def.give==='R'?-1:0;
  const p={...def.start};p.press??=0;
  let last=null;
  const evaluate=()=>{
    const pts=adult(profile,def.pose(p)), Q=pack(pts,morph(profile)), L=new Float64Array(3*n), W=new Float64Array(3*n);
    for(let i=0;i<n;i++)for(let k=0;k<3;k++){
      // the gluteal cleft goes with the pelvis alone: a thigh's turn would fold its grafted detail
      const x=Q[i][k]*SCALE+cleft[i]*(rigid[i][k]*SCALE-Q[i][k]*SCALE);
      L[3*i+k]=N[3*i+k]+fade[i]*(x-N[3*i+k]);
    }
    if(p.press){ // the giving thigh's flesh flattens against the other one
      const rows=Array.from({length:n},(_,i)=>[L[3*i],L[3*i+1],L[3*i+2]]);
      pressOut(rows,faces,i=>give*leg[i]>.6?1:0,i=>give*leg[i]< -.6,{clear:p.press,reach:.03,adjacency:packedNeighbours()});
      rows.forEach((r,i)=>{L[3*i]=r[0];L[3*i+1]=r[1];L[3*i+2]=r[2];});
    }
    for(let i=0;i<n;i++){const x=L[3*i],y=L[3*i+1]-feet;W[3*i]=c*x-s*y;W[3*i+1]=s*x+c*y+feet;W[3*i+2]=L[3*i+2];}
    const low=list=>{let y=Infinity;for(const i of list)y=Math.min(y,W[3*i+1]);return y;};
    return last={pts,L,W,low:{L:low(soles.L),R:low(soles.R)}};
  };
  // a foot's pitch (ankle over the third toe's root, in the sagittal plane), against the natural stance
  const pitch=(pts,side)=>{const a=joint(pts,'foot.'+side+'____head'),b=joint(pts,'toe3-1.'+side+'____head');return Math.atan2(a[1]-b[1],b[2]-a[2])/deg;};
  const natural=adult(profile), pitch0=def.pitch&&pitch(natural,def.pitch);
  const aim=()=>{if(def.pitch)for(let r=0;r<2;r++){p.plantar+=p.psi-(pitch(adult(profile,def.pose(p)),def.pitch)-pitch0);}};
  const settle=()=>{ // level: that foot's lowest point as low as the other's; plantar: the pitch
    if(def.level){
      const {key,side}=def.level;
      p[key]=solveRoot(k=>{p[key]=k;aim();const e=evaluate();return e.low[side]-e.low[other(side)];},...def.level.range(p),2e-5);
    }else aim();
    evaluate();
  };
  // the contact of the feet `over` (each within 4 mm of its lowest point): its centre, as drawn
  const contact=(e,over)=>{let x=0,z=0,m=0;for(const side of over)for(const i of soles[side])if(e.W[3*i+1]<e.low[side]+.004){x+=e.W[3*i];z+=e.W[3*i+2];m++;}return [x/m,0,z/m];};
  const balance=()=>{ // the centre of mass over the contact
    const b=def.balance;
    if(b)p[b.key]=solveRoot(g=>{p[b.key]=g;settle();return volumeCentroid(last.W)[b.axis]-contact(last,b.over)[b.axis]-b.offset;},...b.range,.0005,10);
    settle();
  };
  swaySurface??=(()=>{const S=catmullClark(P.length,faces);return {S,l1:applyRows(S,Float32Array.from(leg),new Float32Array(S.n),1),a1:applyRows(S,Float32Array.from(arm),new Float32Array(S.n),1)};})();
  const {S,l1,a1}=swaySurface;
  const refined=X=>applyRows(S,Float32Array.from(X),new Float32Array(3*S.n));
  const signed=r=>r.depth?-r.depth:r.gap;
  const thighs=X=>signed(intrusion(refined(X),S.faces,i=>l1[i]>.6,i=>l1[i]< -.6));
  const wristY=joint(natural,'wrist.L____head')[1]*SCALE;
  const hand=(X,side)=>{const R=refined(X);return signed(intrusion(R,S.faces,i=>a1[i]>.9&&side*R[3*i]>0&&R[3*i+1]<wristY+.03,
    i=>a1[i]<.05&&R[3*i+1]<wristY+.12&&R[3*i+1]>wristY-.35,.04));};
  const room=Math.min(thighs(N),.009), reach=side=>Math.min(hand(N,side),.007);
  balance();
  // where the legs come nearer than their room (the groin of a full figure), the giving thigh's inner flesh
  // gives way: pressed out to the room, measured on the refined surface
  for(let k=0,gap=thighs(last.L);k<4&&gap<room;k++){
    if(!give)throw Error(def.label+' ('+id+'): the legs come within '+(1000*gap).toFixed(1)+' mm and neither gives way');
    p.press=(p.press||room)+room-gap+.0005;evaluate();gap=thighs(last.L);
  }
  // each forearm swung as little as keeps the hand clear
  for(const [key,side] of [['armR',-1],['armL',1]]){
    const [from,to]=def.arms[key], target=reach(side);let lo=from,hi=to;p[key]=from;evaluate();
    if(hand(last.L,side)<target){for(let k=0;k<7;k++){p[key]=(lo+hi)/2;evaluate();if(hand(last.L,side)>=target)hi=p[key];else lo=p[key];}p[key]=hi;}
  }
  const e=evaluate(), C=volumeCentroid(e.W), flat=['L','R'].filter(side=>def.feet[side]==='flat');
  const ground=Math.min(...(flat.length?flat:['L','R']).map(side=>e.low[side])), lift=feet-ground;
  const shift=-C[0], landmarks={};
  for(const [name,bone] of Object.entries(LANDMARK_BONES)){const q=joint(e.pts,bone+'____head').map(meters),r=joint(natural,bone+'____head').map(meters);landmarks[name]=q.map((v,k)=>v-r[k]);}
  const heels={}; // how high each ball foot's heel stands (its skin 1 cm or more behind the ankle)
  for(const side of ['L','R'])if(def.feet[side]==='ball'){
    const ankleZ=joint(natural,'foot.'+side+'____head')[2]*SCALE;let heel=Infinity;
    for(const i of soles[side])if(N[3*i+2]<ankleZ-.01)heel=Math.min(heel,e.W[3*i+1]);
    heels[side]=1000*(heel-ground);
  }
  const under=contact(e,def.balance?.over??['L','R']), along=[Infinity,-Infinity]; // the contact's front-to-back extent, from the centre of mass
  for(const side of ['L','R'])for(const i of soles[side])if(e.W[3*i+1]<e.low[side]+.004){along[0]=Math.min(along[0],e.W[3*i+2]-C[2]);along[1]=Math.max(along[1],e.W[3*i+2]-C[2]);}
  const metrics={pelvisDeg:def.pelvis,shouldersDeg:def.roll,thighGapMm:1000*thighs(e.L),thighRoomMm:1000*room,
    handGapMm:[1000*hand(e.L,1),1000*hand(e.L,-1)],heelMm:heels,comOverSoleMm:[1000*(C[0]-under[0]),1000*(C[2]-under[2])],
    contactMm:along.map(v=>1000*v),
    lowMm:{L:1000*(e.low.L-ground),R:1000*(e.low.R-ground)}};
  return {d:Float64Array.from(e.L,(v,i)=>fade[Math.floor(i/3)]?v-N[i]:0),roll,shift,lift,landmarks,solved:{...p},metrics};
}
// Offsets shipped sparse (integers, 10 µm): the vertices they move on any style (gaps between vertex numbers),
// per style its marker offsets and its offsets (a style's as differences from the standard ones).
// fields: {style id: {d, landmarks}}.
function sparseFields(fields) {
  const q=v=>Math.round(v*1e5), n=P.length, used=[];
  for(let i=0;i<n;i++)if(bodyStyleIds.some(id=>[0,1,2].some(k=>q(fields[id].d[3*i+k]))))used.push(i);
  const ints=id=>used.flatMap(i=>[0,1,2].map(k=>q(fields[id].d[3*i+k])));
  const standard=ints('standard');
  return {idx:used.map((v,k)=>k?v-used[k-1]:v),landmarks:id=>Object.fromEntries(Object.entries(fields[id].landmarks).map(([k,v])=>[k,v.map(x=>q(x))])),
    d:id=>id==='standard'?standard:ints(id).map((v,j)=>v-standard[j])};
}
// A stance, with the feet and the giving leg the runtime needs (src/human.js: withStance). fields: {style id: stanceField}.
function stanceAsset(stance,fields) {
  const def=STANCES[stance], sparse=sparseFields(fields);
  const of=id=>{const s=fields[id];return {roll:+s.roll.toFixed(6),shift:+s.shift.toFixed(5),lift:+s.lift.toFixed(5),
    landmarks:sparse.landmarks(id),solved:s.solved,d:sparse.d(id)};};
  return {idx:sparse.idx,feet:{left:def.feet.L,right:def.feet.R},give:def.give==='L'?1:def.give==='R'?-1:0,of};
}
// The shoulders smoothed as the page smooths them (src/pose.js: mush): R, Q packed rest and posed positions (metres);
// returns Q mushed.
let mushTopology=null;
function mushShoulders(R,Q) {
  const S=mushTopology??=mushSetup(mushRegion(arm,packedNeighbours()),packedNeighbours(),faces);
  const out=Q.slice(), M=mush(S,mushRest(S,R),Q,new Float64Array(3*S.region.length));
  S.region.forEach((v,k)=>{for(let c=0;c<3;c++)out[3*v+c]=M[3*k+c];});
  return out;
}
// Open a resting hand with MakeHuman's fifteen finger joints. One sparse target (as for the other local
// shape controls) rides the hand on every build, so the wrist solver need not pose those joints at every probe.
const fingerTargets={};
function openFingers(side) {
  if(fingerTargets[side])return fingerTargets[side];
  // Thumb to little finger: curl at the three joints, then spread. The thumb root lies in the palm.
  const turns=[[0,-4,-3,-1],[-3,-6,-3,2],[-2,-5,-2,1],[-1,-2,-1,0],[2,4,2,-2]];
  const pose=turns.flatMap(([a,b,c,spread],i)=>[
    ...[a,b,c].map((curl,j)=>({bone:`finger${i+1}-${j+1}.L`,curl})),{bone:`finger${i+1}-1.L`,spread}]);
  const q=V.map(p=>p.slice()), target=new Map();
  poseVertices(q,rig,side==='L'?pose:pose.map(mirrorEntry));
  for(const source of remap.keys()){
    const delta=q[source].map((x,c)=>x-V[source][c]);
    if(delta.some(Boolean))target.set(source,delta);
  }
  return fingerTargets[side]=target;
}
// One arm pose of the table as the build itself poses it (tools/check-arm-rig.mjs holds the page's poses to it): the
// style's donor posed with the pose's entries (body-pose.mjs: armPose), packed, its shoulders smoothed (metres), and the
// joint markers. The donor's neck cut is posed as body.json has it, flattened (as the page poses it): posing the ragged
// cut and flattening it afterwards lays the cap up to .06 mm elsewhere.
export function armReference(id,def) {
  const profile=profiles[id], N=bodyPositions(id), n=N.length/3, pts=adult(profile), rest=pack(pts,morph(profile)), donorOf=new Map();
  for(const [source,i] of remap)donorOf.set(i,source);
  for(const {loop} of capRecipes)for(const v of loop)pts[donorOf.get(v)]=rest[v].slice();
  for(const side of ['L','R']){
    const angles=armOf(def,side);if(!angles)continue;
    const w=openHand(angles);
    for(const [i,d] of openFingers(side))for(let c=0;c<3;c++)pts[i][c]+=w*d[c];
  }
  poseVertices(pts,rig,armPose(def));
  const Q=pack(pts,morph(profile));
  const pos=mushShoulders(N,Float64Array.from({length:3*n},(_,o)=>Q[Math.floor(o/3)][o%3]*SCALE));
  return {pos,rest:N,landmarks:Object.fromEntries(Object.entries(LANDMARK_BONES).map(([name,bone])=>[name,joint(pts,bone+'____head').map(x=>x*SCALE)]))};
}
for(const [id,profile]of Object.entries(profiles)) {
  if(id==='standard')continue;
  const posed=adult(profile), pos=pack(posed,morph(profile));
  const idx=[],d=[];
  for(let i=0;i<P.length;i++) {
    const shift=pos[i].map((v,a)=>+(meters(v)-meters(P[i][a])).toFixed(5));
    if(shift.some(v=>v!==0)){idx.push(i);d.push(...shift);}
  }
  const meta=measurements(pos,posed), data={id,label:profile.label,vertexCount:P.length,idx,d,...meta,
    reaction:{plantar:fields[id].plantar,pull:reaction.pull(id),pullRight:reaction.right(id)}};
  styleFiles.push([path.join(stylesDir,id+'.json'),data]);
  bodyStyles[id]={label:profile.label,url:'./public/bodies/'+id+'.json',feetY:meta.feetY,bounds:meta.bounds};
}

// ---- lower-body measures: room in the stance, and the slider ends shipped per style -----------------
// A fuller thigh closes the gap between the legs: at each slider end the legs turn out at the hip until
// the thighs keep the room they had (at most 9 mm: two hosiery layers and their cuffs, with a margin),
// and a girth end that moved the soles (it moved the knee joints) sets the legs back on the style's
// floor. Leg length keeps the soles where they land: the runtime (src/human.js: withLegs) stands the
// whole body back on the floor, and swings each hand clear of the hip and thigh beside it.
// lazy: fits are solved at single-slider ends and summed for combinations (tools/check-legs.mjs checks
// every corner of the slider box); solve combined ends if a corner ever runs out of room.
function contacts(profile,legs,fit) {
  surface1??=(()=>{const S=catmullClark(P.length,faces);return {S,leg:applyRows(S,Float32Array.from(leg),new Float32Array(S.n),1)};})();
  const {S,leg:l1}=surface1, pos=pack(adult(profile,[],legs,fit),morph(profile,legs));
  const P0=new Float32Array(3*pos.length);pos.forEach((p,i)=>{for(let k=0;k<3;k++)P0[3*i+k]=p[k]*SCALE;});
  const thigh=intrusion(applyRows(S,P0,new Float32Array(3*S.n)),S.faces,i=>l1[i]>.6,i=>l1[i]< -.6);
  let low=Infinity;for(let i=0;i<nSkin;i++)low=Math.min(low,pos[i][1]);
  return {thigh:thigh.depth?-thigh.depth:thigh.gap,low};
}
function endFit(profile,key,sign) {
  const tag=profile.label+key+sign;
  if(fits.has(tag))return fits.get(tag);
  if(!fitRest.has(profile))fitRest.set(profile,contacts(profile,{},NO_FIT));
  const rest=fitRest.get(profile), legs={[key]:sign}, fit={...NO_FIT}, room=Math.min(rest.thigh,.009);
  // the smallest turn-out (degrees, to 1/128 of 6) that leaves the thighs their room; under 0.3 mm none
  if(contacts(profile,legs,fit).thigh<room-.0003){
    let lo=0,hi=6;
    for(let k=0;k<7;k++){fit.abduct=(lo+hi)/2;if(contacts(profile,legs,fit).thigh>=room)hi=fit.abduct;else lo=fit.abduct;}
    fit.abduct=hi;
  }
  if(key!=='length')fit.lift=contacts(profile,legs,fit).low-rest.low;
  fits.set(tag,fit);return fit;
}
// One style's slider ends for the runtime, each against the style's own stance (all integers, 10 µm):
//   idx, d     the vertices the end moves (gaps between vertex numbers) and their offsets
//   feet       how far the lowest sole moves (the runtime stands the body back on the floor)
//   landmarks  offsets of the joint and sole markers that move
//   pull, pullRight   {at: support entry gaps, d}: added to the style's full-load pull (src/human.js: reaction)
//   plantar, fit      the pulled ankle's angle and how the stance made room (for the checks: seedLegFits)
function legEnds(id,meta) {
  const profile=profiles[id], rest=bodyPositions(id), restPosed=adult(profile), n=rest.length/3, {q,idx,at,own}=reaction;
  const low=pos=>{let y=Infinity;for(let i=0;i<nSkin;i++)y=Math.min(y,pos[3*i+1]);return y;};
  // floor: offsets whose components all stay under it (10 µm units) are left out
  const sparse=(list,value,floor=1)=>{const gaps=[],d=[];let last=0;for(const k of list){const v=value(k);if(v.some(x=>Math.abs(x)>=floor)){gaps.push(k-last);last=k;d.push(...v);}}return {at:gaps,d};};
  const pulled=new Uint8Array(n);for(const k of at)pulled[idx[k]]=1;
  const chest=meta.landmarks.leftUnderbust.position[1]-.07;
  const ends={}, log=[];
  for(const key of [...Object.keys(LEG_SHAPES),...Object.keys(WAIST_SHAPES)])ends[key]=[-1,1].map(sign=>{
    const legs={[key]:sign}, posed=adult(profile,[],legs), pos=bodyPositions(id,[],legs);
    // Nothing of the trunk from 7 cm under the underbust up moves (the targets fade out lower; posing
    // leaves a 10 µm rounding there): the chest, its tissue and the upper garment stay exactly as they are.
    const moved=sparse(Array.from({length:n},(_,i)=>i),i=>arm[i]<.05&&rest[3*i+1]>chest?[0,0,0]:[0,1,2].map(k=>q(pos[3*i+k]-rest[3*i+k])));
    const landmarks={};
    for(const [name,marker] of Object.entries(meta.landmarks)) {
      const bone=LANDMARK_BONES[name], d=bone?[0,1,2].map(k=>q((joint(posed,bone+'____head')[k]-joint(restPosed,bone+'____head')[k])*SCALE)):
        [0,1,2].map(k=>q(pos[3*marker.vertex+k]-rest[3*marker.vertex+k]));
      if(d.some(Boolean))landmarks[name]=d;
    }
    const field=pullField(id,legs,fields[id].plantar), base=fields[id];
    let dropped=0;for(let i=0;i<n;i++)if(!pulled[i])for(let k=0;k<3;k++)dropped=Math.max(dropped,Math.abs(field.field[3*i+k]));
    const fit=endFit(profile,key,sign);
    log.push(`${id} ${key}${sign>0?'+':'-'}: ${moved.at.length} vertices, feet ${(1000*(low(pos)-low(rest))).toFixed(1)} mm, plantar ${field.plantar}°, turn-out ${fit.abduct.toFixed(2)}°, lift ${(100*fit.lift).toFixed(2)} mm, pull outside its support ${(1000*dropped).toFixed(3)} mm`);
    return {idx:moved.at,d:moved.d,feet:q(low(pos)-low(rest)),landmarks,plantar:field.plantar,fit,
      pull:sparse(at,k=>[0,1,2].map(c=>q(field.field[3*idx[k]+c])-q(base.field[3*idx[k]+c])),3),
      pullRight:sparse(own,k=>[0,1,2].map(c=>q(field.right[3*idx[k]+c])-q(base.right[3*idx[k]+c])),3)};
  });
  return {ends,log};
}

// Reuse the shipped fits instead of solving them again (tools/check-legs.mjs).
export function seedLegFits(id,ends) {
  for(const [key,pair] of Object.entries(ends))pair.forEach((e,s)=>fits.set(profiles[id].label+key+(s?1:-1),e.fit));
}

// ---- the arms' rig, for the page (src/pose.js: armRig, posedArms) ---------------------------------------
// The page poses the arms on the body's own vertices with the build's own math. It needs, per side, the bones from the
// clavicle to the hand (src/pose.js: ARM_BONES; the hand's and fingers' weights are the wrist's), each bone's share of
// every level-0 vertex (the authored weights over their sum, as rig.carry reads them), the joints and the rotation
// planes. MakeHuman's joints are small helper cubes inside the limbs, not skin: each cube corner is shipped as a ghost
// point (numbered after the vertices, the left arm's first), weighted like the corner and placed at rest as a fixed
// affine combination of the skin round it (src/pose.js: ghostRest), exact on every body style.
//   weights  {bone: {idx: point gaps, w: shares × 1e6}}
//   ghosts   [{idx: vertex gaps, a: coefficients × 1e6 (the first vertex takes what the others leave)}], point n0 + k
//   joints   {joint name: points}; planes {plane name: [joint, joint, joint]}
//   caps     [{loop, ring, ci}]: the neck's cut, laid again on the posed loop (src/pose.js: closeCap)
// lazy: GHOST_RING skin vertices a corner (the fewer, the larger the coefficients: at 96 the shipped skin's 10 µm rounding
// moves a ghost 0.01 mm, at 200 under 0.008 mm); fit a cube's eight corners on one ring to ship fewer vertex numbers.
const GHOST_RING=200;
function armRigAsset() {
  const n0=P.length, styles=bodyStyleIds.map(id=>({rest:bodyPositions(id),donor:adult(profiles[id])})), ghostOf=new Map(), ghosts=[];
  const solve=(M,b)=>{ // Gaussian elimination with partial pivoting, M square (rows), in place
    const n=b.length;
    for(let c=0;c<n;c++){
      let p=c;for(let r=c+1;r<n;r++)if(Math.abs(M[r][c])>Math.abs(M[p][c]))p=r;
      [M[c],M[p]]=[M[p],M[c]];[b[c],b[p]]=[b[p],b[c]];
      for(let r=c+1;r<n;r++){const f=M[r][c]/M[c][c];for(let k=c;k<n;k++)M[r][k]-=f*M[c][k];b[r]-=f*b[c];}
    }
    const x=new Array(n).fill(0);for(let r=n-1;r>=0;r--){let s=b[r];for(let k=r+1;k<n;k++)s-=M[r][k]*x[k];x[r]=s/M[r][r];}
    return x;
  };
  // a ghost at donor vertex h: the GHOST_RING nearest skin vertices on its side, coefficients nearest the inverse-distance
  // weights that reproduce it on every style (and sum to 1)
  const ghost=h=>{
    if(ghostOf.has(h))return ghostOf.get(h);
    const g=styles.map(s=>s.donor[h].map(x=>x*SCALE)), R0=styles[0].rest, side=Math.sign(g[0][0]);
    const near=[];for(let i=0;i<nSkin;i++)if(side*R0[3*i]>0)near.push([Math.hypot(R0[3*i]-g[0][0],R0[3*i+1]-g[0][1],R0[3*i+2]-g[0][2]),i]);
    near.sort((a,b)=>a[0]-b[0]);const ids=near.slice(0,GHOST_RING).map(([,i])=>i), a0=ids.map((_,k)=>1/near[k][0]), s0=a0.reduce((a,b)=>a+b);a0.forEach((_,k)=>a0[k]/=s0);
    // rows: the standard's three coordinates about its ghost, each other style's as its change from the standard's, the sum
    const rows=[],rhs=[];
    styles.forEach((s,j)=>{for(let c=0;c<3;c++){rows.push(ids.map(i=>s.rest[3*i+c]-(j?R0[3*i+c]:g[0][c])));rhs.push(j?g[j][c]-g[0][c]:0);}});
    rows.push(ids.map(()=>1));rhs.push(1);
    const scale=rows.map(r=>Math.hypot(...r)||1), C=rows.map((r,q)=>r.map(x=>x/scale[q])), d=rhs.map((x,q)=>x/scale[q]-C[q].reduce((s,v,k)=>s+v*a0[k],0));
    const lam=solve(C.map(r=>C.map(q=>r.reduce((s,v,k)=>s+v*q[k],0))),d), a=a0.map((x,k)=>x+C.reduce((s,r,q)=>s+r[k]*lam[q],0));
    // shipped: in vertex order, rounded, read back as the page reads it
    const order=ids.map((i,k)=>[i,Math.round(a[k]*1e6)]).sort((x,y)=>x[0]-y[0]), item={idx:order.map(([i],k)=>k?i-order[k-1][0]:i),a:order.map(([,x])=>x)};
    const worst=Math.max(...styles.map((s,j)=>{const at=new Float64Array(3);ghostRest(s.rest,order.map(([i])=>i),item.a,at);return Math.max(...[0,1,2].map(c=>Math.abs(at[c]-g[j][c])));}));
    if(worst>2e-6)throw Error(`ghost of donor vertex ${h}: its skin ring reproduces it only to ${(worst*1e3).toFixed(4)} mm`);
    const k=n0+ghosts.length;ghosts.push(item);ghostOf.set(h,k);return k;
  };
  const point=h=>remap.has(h)?remap.get(h):ghost(h);
  const sides={};
  for(const S of ['L','R']){
    const bones=ARM_BONES.map(b=>b+'.'+S), group=new Map();
    for(const b of rig.chain(bones[0])){let a=b;while(!bones.includes(a))a=rig.skel.bones[a].parent;group.set(b,a);}
    const joints={},planes={};
    for(const b of bones){
      const plane=rig.skel.bones[b].rotation_plane;planes[plane]=rig.skel.planes[plane];
      for(const j of [b+'____head',b+'____tail',...planes[plane]])joints[j]??=rig.skel.joints[j].map(point);
    }
    const shares=Object.fromEntries(bones.map(b=>[b,new Map()]));
    for(const [b,into] of group)for(const [i,x] of rig.W[b]??[]){
      const p=remap.has(i)?remap.get(i):ghostOf.get(i);if(p===undefined)continue; // skin cropped away, or a helper no joint uses
      const m=shares[into];m.set(p,(m.get(p)??0)+x/rig.total[i]);
    }
    const weights={};
    for(const b of bones){
      const list=[...shares[b]].map(([p,w])=>[p,Math.round(w*1e6)]).filter(([,w])=>w).sort((x,y)=>x[0]-y[0]);
      weights[b.slice(0,-2)]={idx:list.map(([p],k)=>k?p-list[k-1][0]:p),w:list.map(([,w])=>w)};
    }
    const fingers={idx:[],d:[]};let previous=0;
    for(const [source,delta] of openFingers(S)){
      const v=remap.get(source),d=delta.map(x=>Math.round(x*SCALE*1e5));
      if(d.some(Boolean)){fingers.idx.push(v-previous);fingers.d.push(...d);previous=v;}
    }
    // hm08 landmarks on the nail beds (root and free edge): the tips are also the hand-pose test probes.
    const nails=(S==='L'?[[9341,9442],[8599,8737],[8791,8790],[8983,9121],[9196,9313]]:
      [[2673,2774],[1931,2069],[2123,2122],[2315,2453],[2528,2645]]).map(pair=>pair.map(i=>remap.get(i)));
    sides[S]={weights,joints,planes,fingers,nails};
    // The same palm axes as poseEntry's curl. Store only skin weights, without the helper cubes
    // that would otherwise have to be carried through every inverse kinematics probe.
    const pt=name=>new Vector3(...joint(V,name)).multiplyScalar(SCALE);
    const [index,little,wrist]=planes['wrist.'+S+'____plane'].map(pt);
    const normal=little.sub(index).cross(wrist.clone().sub(index)).normalize().multiplyScalar(S==='L'?1:-1);
    for(let k=1;k<=5;k++){
      const shares=k===1?[0,.25,.75]:k===3?[.52,.22,.26]:[.29,.45,.26], key='finger'+k;
      sides[S][key]=[3,2,1].filter(j=>shares[j-1]).map(j=>{
        const bone=key+'-'+j+'.'+S, start=pt(bone+'____head'), tangent=pt(bone+'____tail').sub(start);
        const at=start.sub(wrist).toArray(),axis=normal.clone().cross(tangent).normalize().toArray();
        const idx=[], w=[], carried=rig.carry(bone);let last=0;
        for(const [source,i] of remap){
          const weight=Math.round(1000*carried[source]); if(!weight)continue;
          idx.push(i-last);last=i;w.push(weight);
        }
        return {at,axis,share:shares[j-1],idx,w};
      });
    }
  }
  // every ghost a joint uses is numbered by now: the weights above reached them
  return {...sides,ghosts,caps:capRecipes.map(({loop,ring,ci})=>({loop,ring,ci}))};
}
// ---- the legs' rig, for the page (src/legs.js) -----------------------------------------------------------
// The page poses a leg on the body as it stands (any stance): it needs, per side, the share of every level-0 vertex
// that turns with the thigh, the shin, the foot and the toes (each with everything below it; `carried`: the rig's own
// shares). The joints are the hip, knee and ankle landmarks, which every stance carries.
//   {L, R: {thigh, aside, shin, foot, toes: {idx: vertex gaps, w: shares × 1000}}}
// The thigh's share is the rig's, faded out toward what the pelvis holds: the skin on the body's mid plane (and the
// pelvic detail within MID of it) turns with no thigh. (The donor rig gives the mid line a tenth of each thigh and
// the skin beside the vulva most of one: with both thighs raised the crotch went 2 cm forward, the vulva was drawn
// open and stood out of the thighs' roots.) The share fades in over REACH (m) from there where the rig gives little of
// the thigh, over ROOT where it gives all of it: the buttock and the groin span from the pelvis to the thigh, the
// thigh itself is whole a hand's width from the crotch. (Faded over 13 cm, the inner half of each buttock stayed
// behind as a lobe of its own between the legs, and the thigh's inner face lay as a flat sheet from the crotch on.)
// aside: what the skin goes of the thigh's way across the body, beyond that share (src/legs.js: swing). Thighs
// raised and spread draw the buttocks apart: the cleft opens below the tailbone, the perineum and the anus lie
// between them. Forward the skin there hardly goes (it is the pelvis'), sideways it goes PART of the thigh's way
// from WALL (m) off the mid plane on, on its own side, from RISE (m) above the hip down (rising over 5 cm: the cleft
// stays shut over the sacrum), behind the vulva (FRONT of that beside it and before it: the vulva is drawn open only
// slightly).
// Both shares are then evened out over the mesh round the hips (EVEN passes of each vertex toward the mean of its
// neighbours, between BAND (m) of the hip's height, what the pelvis holds kept): the groin's fold is a round one.
const REACH=.08, ROOT=.05, MID=.004, PART=.5, WALL=.008, RISE=.03, FRONT=.1, EVEN=5, BAND=[-.14,.12];
function legRigAsset() {
  const packed=w=>{const idx=[],out=[];let last=0;w.forEach((x,i)=>{const s=Math.round(x*1000);if(s){idx.push(i-last);last=i;out.push(s);}});return {idx,w:out};};
  const rest=fields.standard.rest, n=P.length, hip=baseline.landmarks.leftHip.position, held=[], on=new Uint8Array(n);
  for(let i=0;i<n;i++)if(i>=pelvis.start?Math.abs(rest[3*i])<MID:i<nSkin&&Math.abs(rest[3*i])<1e-3){held.push(i);on[i]=1;}
  const from=i=>{let best=Infinity;for(const a of held)best=Math.min(best,(rest[3*i]-rest[3*a])**2+(rest[3*i+1]-rest[3*a+1])**2+(rest[3*i+2]-rest[3*a+2])**2);return Math.sqrt(best);};
  // (a closed, consistently wound mesh: every neighbour once)
  const ring=Array.from({length:n},()=>[]);for(const f of faces)f.forEach((a,k)=>ring[a].push(f[(k+1)%f.length]));
  const even=w=>{
    for(let pass=0;pass<EVEN;pass++){
      const next=w.slice();
      for(let i=0;i<n;i++){
        const y=rest[3*i+1]-hip[1];if(on[i]||y<=BAND[0]||y>=BAND[1]||!ring[i].length)continue;
        let mean=0;for(const b of ring[i])mean+=w[b];
        next[i]=w[i]+Math.min(1,(y-BAND[0])/.03,(BAND[1]-y)/.03)*(mean/ring[i].length-w[i]);
      }
      w=next;
    }
    return w;
  };
  // The page draws a led leg through the pull reaction's support (src/app/figure.js: writeReaction), whose leg entries
  // are the left leg's and their mirror images: a vertex only this side's bones carry (a few on the right, by a
  // thousandth or two) is left out of the rig, or the leg would be drawn without it until it is let go.
  const drawn=i=>[i,reaction.mirror[i]].some(j=>Math.round(legShare[j]*1000)||Math.round(footShare[j]*1000));
  const kept=w=>Float64Array.from(w,(x,i)=>drawn(i)?x:0);
  const donor={L:kept(carried('upperleg01.L')),R:kept(carried('upperleg01.R'))}, sides={};
  for(const S of ['L','R']){
    const t=weightOf([1,2,3,4,5].flatMap(k=>rig.chain(`toe${k}-1.${S}`))), toes=new Float64Array(n), side=S==='L'?1:-1;
    for(const [source,i] of remap)if(rig.total[source]>0)toes[i]=Math.min(1,t[source]/rig.total[source]);
    const thigh=donor[S].map((x,i)=>x?x*smoothstep(0,REACH+(ROOT-REACH)*x,from(i)):0);
    const aside=thigh.map((u,i)=>{
      const x=side*rest[3*i];if(x<=0||on[i]||!(donor.L[i]+donor.R[i]))return u;
      const low=smoothstep(0,.05,hip[1]+RISE-rest[3*i+1]), back=1-(1-FRONT)*smoothstep(0,.025,rest[3*i+2]-hip[2]+.03);
      return Math.max(u,PART*low*back*smoothstep(0,WALL,x)*Math.min(1,(donor.L[i]+donor.R[i])/.05));
    });
    const turns=kept(even(thigh)), across=kept(even(aside));
    sides[S]={thigh:packed(turns),aside:packed(across.map((x,i)=>x-turns[i])),shin:packed(kept(carried('lowerleg01.'+S))),foot:packed(kept(carried('foot.'+S))),toes:packed(kept(toes))};
    // Interphalangeal joints ride the foot's collective toe bend. The rigid cores on either
    // side of a joint allow measuring the actual turn back off the mesh (legFrames).
    const ankle=joint(V,'foot.'+S+'____head');
    for(let k=1;k<=5;k++){
      // The helper cubes sit near the top of the toes. Centre the hinge between the sole
      // and the nail side, spreading the bend over the length of the middle segment.
      const key='toe'+k, w=new Float64Array(n), carry=rig.carry(key+'-2.'+S), half=k===5?.0035:.007;
      const seam=[];
      for(const [source,i] of remap){
        const weight=smoothstep(.20,.88,carry[source]);
        if(weight>.15 && weight<.85)seam.push(i);
      }
      const y=seam.map(i=>rest[3*i+1]), z=seam.reduce((a,i)=>a+rest[3*i+2],0)/seam.length;
      const at=[joint(V,key+'-2.'+S+'____head')[0]*SCALE,(Math.min(...y)+Math.max(...y))*.5,z].map((x,c)=>x-ankle[c]*SCALE);
      for(const [source,i] of remap)if(carry[source]>.2)w[i]=Math.min(1,Math.max(0,(rest[3*i+2]-z+half)/(2*half)));
      sides[S][key]={...packed(kept(w)),at};
    }
  }
  return sides;
}
const out = {
  source: 'MakeHuman base and targets (CC0); Adult female genitalia remapped, MTKnife/MHteam (CC0 OBJ, AGPL3 binding). See CREDITS.md.',
  pelvis: { firstVertex:pelvis.start, skinSeeds:pelvis.seeds, posterior:pelvis.posterior },
  pos: P.flatMap(p => p.map(x => +(x * SCALE).toFixed(5))),
  arm, leg, ...baseline, ribTargets, bodyStyles, garment: bra, garments, lowerGarments, faces, uvs: fuv.map(f => f.map(q => [+q[0].toFixed(5), +q[1].toFixed(5)])), targets, reaction: reaction.asset,
};
const file = path.join(here, '..', 'public', 'body.json');
{ // every directed edge must be used once and have its opposite: closed, consistently wound
  const h = new Map(); for (const f of faces) f.forEach((a, k) => { const key = a + '>' + f[(k + 1) % f.length]; h.set(key, (h.get(key) || 0) + 1); });
  for (const [k, v] of h) { const [a, b] = k.split('>'); if (v > 1 || !h.has(b + '>' + a)) throw new Error('mesh is not a consistently oriented closed surface at edge ' + k); }
}
export { rig, profiles, out as bodyAsset, styleFiles, pack, reaction as pullReaction, fields as pullFields, stanceField, stanceAsset, armRigAsset, legRigAsset };
// Reuse exactly the cut produced here when building the optional head.
export const headSource = { faces:F, uvs:FT, remap, cap:capRecipes[0] };
// Importing this module (for bodyPositions) builds everything in memory but writes nothing.
if (process.argv[1] && path.resolve(process.argv[1]) === url.fileURLToPath(import.meta.url)) {
  // The stances and the arm poses (body-pose.mjs: STANCES, ARMS, in the page's order): body.json carries each one's support, labels and
  // standard offsets, a style file its own as differences.
  // lazy: every stance ships in body.json and the style files (about 0.26 MB a stance); load the ones not
  // chosen on demand if the list grows.
  const stanceLog=[];
  out.stances={}; for (const [,data] of styleFiles) data.stances={};
  for (const [stance,def] of Object.entries(STANCES)) {
    const fields=Object.fromEntries(bodyStyleIds.map(id=>[id,stanceField(id,def)])), asset=stanceAsset(stance,fields);
    for (const [id,s] of Object.entries(fields)) stanceLog.push(`${stance} ${id} ${JSON.stringify(s.solved,(k,v)=>typeof v==='number'?+v.toFixed(3):v)} ${JSON.stringify(s.metrics,(k,v)=>typeof v==='number'?+v.toFixed(2):v)} roll ${s.roll.toFixed(4)} shift ${s.shift.toFixed(4)} lift ${s.lift.toFixed(4)}`);
    out.stances[stance]={label:def.label,idx:asset.idx,feet:asset.feet,give:asset.give,...asset.of('standard')};
    for (const [,data] of styleFiles) data.stances[stance]=asset.of(data.id);
    stanceLog.push(`${stance} support ${asset.idx.length} vertices, ${(JSON.stringify(out.stances[stance]).length/1024).toFixed(0)} KB + styles ${styleFiles.map(([,data])=>(JSON.stringify(data.stances[stance]).length/1024).toFixed(0)).join(' / ')} KB`);
  }
  // The arm poses (body-pose.mjs: ARMS, in the page's order): each arm's angles, posed by the page on the arms' rig.
  out.armRig=armRigAsset();
  out.legRig=legRigAsset();
  out.arms=Object.fromEntries(Object.entries(ARMS).map(([id,def])=>[id,{label:def.label,L:armOf(def,'L'),R:armOf(def,'R')}]));
  stanceLog.push(`arms: the rig ${(JSON.stringify(out.armRig).length/1024).toFixed(0)} KB, ${out.armRig.ghosts.length} ghosts`);
  stanceLog.push(`legs: the rig ${(JSON.stringify(out.legRig).length/1024).toFixed(0)} KB`);
  // The standard ends ship in body.json; a style file stores its own as differences from them
  // (they differ mainly where the stance makes room differently).
  // lazy: a style's pull differences under 0.25 mm are dropped (the full-load pull is itself a
  // linear blend, ~3 mm off the arc at half load); keep them if the reaction must be exact per style.
  const legLog=[], standardEnds=legEnds('standard',baseline);
  out.legShapes={range:LEG_RANGE,ends:standardEnds.ends};legLog.push(...standardEnds.log);
  const dense=({at,d})=>{const m=new Map();let k=0;at.forEach((g,j)=>{k+=g;m.set(k,d.slice(3*j,3*j+3));});return m;};
  const minus=(a,b,floor=1)=>{
    const A=dense(a),B=dense(b),keys=[...new Set([...A.keys(),...B.keys()])].sort((x,y)=>x-y),at=[],d=[];let last=0;
    for(const k of keys){const v=[0,1,2].map(c=>(A.get(k)?.[c]??0)-(B.get(k)?.[c]??0));if(v.some(x=>Math.abs(x)>=floor)){at.push(k-last);last=k;d.push(...v);}}
    return {at,d};
  };
  for (const [,data] of styleFiles) {
    const {ends,log}=legEnds(data.id,data);legLog.push(...log);
    data.legShapes={ends:Object.fromEntries(Object.entries(ends).map(([key,pair])=>[key,pair.map((e,s)=>{
      const b=standardEnds.ends[key][s], moved=minus({at:e.idx,d:e.d},{at:b.idx,d:b.d}), landmarks={};
      for(const name of new Set([...Object.keys(e.landmarks),...Object.keys(b.landmarks)])){
        const v=[0,1,2].map(c=>(e.landmarks[name]?.[c]??0)-(b.landmarks[name]?.[c]??0));if(v.some(Boolean))landmarks[name]=v;
      }
      return {idx:moved.at,d:moved.d,feet:e.feet-b.feet,landmarks,plantar:e.plantar,fit:e.fit,pull:minus(e.pull,b.pull,25),pullRight:minus(e.pullRight,b.pullRight,25)};
    })]))};
  }
  // Serve the old complete file until its replacement is ready. Publish the index last.
  const bodyText=JSON.stringify(out);
  for (const [dest,data] of [...styleFiles.map(([p,j])=>[p,JSON.stringify(j)]),[file,bodyText],[file.replace(/\.json$/,'.bin'),gzipSync(bodyText,{level:9})]]) {
    const tmp=dest+'.tmp-'+process.pid;
    try { fs.writeFileSync(tmp,data); fs.renameSync(tmp,dest); }
    finally { fs.rmSync(tmp,{force:true}); }
  }
  const bb = [0, 1, 2].map(k => [Math.min(...P.map(p => p[k])) * SCALE, Math.max(...P.map(p => p[k])) * SCALE].map(x => x.toFixed(3)));
  console.log(`pelvic detail vertices ${P.length-pelvis.start}; loose garment anchors ${pelvis.start-nSkin}; verts ${P.length} faces ${faces.length} caps ${JSON.stringify(caps)} bbox ${JSON.stringify(bb)} -> ${(fs.statSync(file).size / 1024).toFixed(0)} KB`);
  for (const [k, t] of Object.entries(targets)) console.log(' ', k.padEnd(24), t.idx.length);
  for (const line of [...reboundLog,...legLog]) console.log(' ', line);
  for (const line of stanceLog) console.log('  stance', line);
  for (const [dest] of styleFiles) console.log(' ', path.basename(dest), (fs.statSync(dest).size / 1024).toFixed(0), 'KB');
}
