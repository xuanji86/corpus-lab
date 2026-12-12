// Pose presets. Compute the half-angle joint pose once and give WebGL two morph
// targets. Physics and picking keep the committed mesh. A new gesture ends the blend.
import { Matrix4, Quaternion, Vector3, MathUtils } from 'three';
import { restOf, withLegPose } from '../human.js';
import { LEG_KEYS, legFrames } from '../legs.js';
import { body, camera, invalidate, renderer, render } from './stage.js';
import * as figure from './figure.js';

let blend;
const reduced=matchMedia('(prefers-reduced-motion: reduce)');
const snapshot=o=>({position:o.position.clone(),quaternion:o.quaternion.clone()});
function stop() {
  if (!blend) return;
  for (const part of blend.parts) part.geometry?.dispose();
  blend=null; renderer.shadowMap.needsUpdate=true; invalidate();
}
for (const event of ['pointerdown','keydown','wheel','resize']) window.addEventListener(event,stop,{capture:true,passive:true});

function angles(H,S) {
  return H.legPose?.stand?.side===S ? H.legPose.stand.a : H.legPose?.[S] ?? legFrames(H.legRig(),H.legBase??H.armsDown??H)[S].a;
}
export function changePosture(select,value) {
  stop();
  const old=figure.H;
  if (reduced.matches || !figure.dressed() || figure.showStrain || !old.legRig) { select(value); return; }
  const parts=[];
  function keep(mesh,layer) {
    const {position,normal}=mesh.geometry.attributes;
    parts.push({mesh,layer,position:position.clone(),normal:normal.clone()});
  }
  keep(body.children[0]);
  for (const layer of figure.legwear.values()) if(layer.mesh.visible && layer.state==='worn') keep(layer.mesh,layer);
  const start=snapshot(body), eye=snapshot(camera);
  select(value);
  if (!figure.rebuildIfQueued() || !figure.dressed()) return;
  const H=figure.H, joint={};
  for (const side of ['L','R']) {
    const a=angles(old,side), b=angles(H,side);
    joint[side]=Object.fromEntries(LEG_KEYS.map(k=>[k,((a[k]??0)+(b[k]??0))*.5]));
  }
  const rest=restOf(H), mid=withLegPose(rest,joint).base3;
  const arc=new Float32Array(mid.length);
  for(let i=0;i<mid.length;i+=3) {
    const w=1-MathUtils.smoothstep(rest.base3[i+1],rest.pelvisY-.1,rest.pelvisY+.03);
    for(let j=i;j<i+3;j++) arc[j]=w*(mid[j]-(old.base3[j]+H.base3[j])*.5);
  }
  eye.offset=eye.position.sub(start.position).applyQuaternion(eye.quaternion.clone().invert());
  blend={start,eye,parts,H,arc};
}

// Render only: keep a separate geometry so changing a target never invalidates a
// contact cache or the solver's pending partial buffer uploads.
function makeTargets(part) {
  const {mesh,layer,position,normal}=part, g=part.geometry=mesh.geometry.clone();
  const src=layer?.src??figure.H.render.src, half=position.clone();
  const p=half.array, end=g.attributes.position.array;
  for(let i=0;i<src.length;i++) {
    const a=3*(layer?layer.fineSeed[src[i]]:src[i]);
    for(let j=0;j<3;j++) p[3*i+j]=.5*(p[3*i+j]+end[3*i+j])+2*blend.arc[a+j];
  }
  const n=normal.clone(), dest=g.attributes.normal.array;
  for(let i=0;i<dest.length;i++) n.array[i]=.5*(normal.array[i]+dest[i]);
  g.morphAttributes={position:[position,half],normal:[normal,n]};
}

export const transitioning=()=>!!blend;
export function drawPosture(now) {
  if (!blend) return false;
  const {H,parts,start,eye}=blend;
  blend.began??=now;
  const t=MathUtils.smoothstep(now-blend.began,0,460);
  if (t===1 || H!==figure.H || !figure.dressed() || figure.showStrain || figure.preview) { stop(); return false; }
  const turned=new Quaternion().slerpQuaternions(start.quaternion,body.quaternion,t);
  const shift=new Vector3().lerpVectors(start.position,body.position,t);
  const world=new Matrix4().compose(shift,turned,body.scale), garment=figure.braView.group;
  const groups=new Set([body,garment]);
  for(const part of parts) {
    if(!part.geometry) makeTargets(part);
    const mesh=part.mesh;
    groups.add(mesh.parent);
    part.live=mesh.geometry; mesh.geometry=part.geometry;
    mesh.morphTargetInfluences=[(1-t)**2,2*t*(1-t)];
  }
  // The lowest point can switch from heel to toe to knee during the turn.
  // Find it on the same quadratic arc as the GPU before placing the whole rig.
  const first=parts[0], a=first.position.array, b=first.geometry.morphAttributes.position[1].array;
  const c=first.geometry.attributes.position.array, m=world.elements, u=(1-t)**2, v=2*t*(1-t), w=t*t;
  let low=Infinity;
  for(let i=0;i<c.length;i+=3) {
    const y=m[1]*(u*a[i]+v*b[i]+w*c[i])+m[5]*(u*a[i+1]+v*b[i+1]+w*c[i+1])+m[9]*(u*a[i+2]+v*b[i+2]+w*c[i+2]);
    if(y<low) low=y;
  }
  shift.y=m[13]=Math.max(shift.y,H.floorY-low);
  const relative=world.clone().multiply(body.matrixWorld.clone().invert());
  const saved=Array.from(groups,g=>[g,g.matrix.clone(),g.matrixAutoUpdate]);
  const to=snapshot(camera);
  try {
    for(const g of groups) {
      g.matrixAutoUpdate=false;
      g.matrix.copy(g===garment?relative:world);
      g.matrixWorldNeedsUpdate=true;
    }
    camera.quaternion.slerpQuaternions(eye.quaternion,to.quaternion,t);
    const offset=to.position.clone().sub(body.position).applyQuaternion(to.quaternion.clone().invert());
    camera.position.lerpVectors(eye.offset,offset,t);
    camera.position.z*=1+.24*v;
    camera.position.applyQuaternion(camera.quaternion).add(shift);
    renderer.shadowMap.needsUpdate=true;
    render();
  } finally {
    camera.position.copy(to.position); camera.quaternion.copy(to.quaternion); camera.updateMatrixWorld();
    for (const [g,m,auto] of saved) {
      g.matrixAutoUpdate=auto; g.matrix.copy(m); g.updateMatrixWorld(true);
    }
    for (const p of parts) { p.mesh.geometry=p.live; p.mesh.morphTargetInfluences=undefined; }
  }
  return true;
}
