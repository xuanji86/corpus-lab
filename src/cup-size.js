import {applyRows} from './subdiv.js';
export const CUPS={A:.12,B:.30,C:.48,D:.66,DD:.84,DDD:1.02,G:1.20,H:1.38,I:1.56};
export const US_CUPS=Object.keys(CUPS);
export const cupOrdinal=size=>1+(size*100-12)/18;

// Underband intervals: https://wacoal-america.com/pages/bra-fit-calculator
// H covers 8–9 inches of bust above the nominal band, I covers 10–11.
const bandLimits=[27,29,31,34,37,40,43,47,51];
export function bandCenterCm(band) {
  const i=(band-30)/2;
  if(!Number.isInteger(i) || i<0 || i>=bandLimits.length)return null;
  return 2.54*((i ? bandLimits[i-1]+1 : 26)+bandLimits[i])/2;
}
export function cupIndexFromInches(difference) {
  const inches=Math.round(difference);
  if(inches>=1 && inches<=7)return inches-1;
  if(inches===8 || inches===9)return 7;
  if(inches===10 || inches===11)return 8;
  return -1;
}
export function bandInches(underbustCm) {
  const i=bandLimits.findIndex(max=>underbustCm<(max+.5)*2.54);
  return underbustCm>=25.5*2.54 && i>=0 ? 30+2*i : null;
}
export function targetBustCm(size,underbustCm) {
  const band=bandInches(underbustCm);
  if(band===null)throw new RangeError('Measured underbust falls outside the supported US band chart.');
  const grade=cupOrdinal(size);
  const inches=grade<=7 ? grade : grade<=8 ? 7+1.5*(grade-7) : 8.5+2*(grade-8);
  return 2.54*(band+inches);
}
const topology=new WeakMap(), bodies=new WeakMap();
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));

function tapeMesh(H,detail) {
  const neutral=H.standard??H;
  let levels=topology.get(neutral);if(!levels)topology.set(neutral,levels={});
  if(levels[detail])return levels[detail];
  const fine=detail===3,n=fine?H.n3:H.n1,P=fine?neutral.base3:neutral.base1,faces=fine?H.faces3:H.faces1;
  const arm=fine ? applyRows(H.S3,applyRows(H.S2,H.arm1,new Float32Array(H.n2),1),new Float32Array(H.n3),1) : H.arm1;
  const tip=neutral.base1[3*H.tip[1]+1],keys=new Set();
  for(const f of faces){
    if(f.some(v=>arm[v]>.45) || f.every(v=>P[3*v+1]<tip-.22) || f.every(v=>P[3*v+1]>tip+.11))continue;
    for(let k=1;k+1<f.length;k++)for(const [a,b] of [[f[0],f[k]],[f[k],f[k+1]],[f[k+1],f[0]]]){
      keys.add(Math.min(a,b)*n+Math.max(a,b));
    }
  }
  const tape={a:Uint32Array.from(keys,k=>3*Math.floor(k/n)),b:Uint32Array.from(keys,k=>3*(k%n))};
  levels[detail]=tape;return tape;
}

// The perimeter of the convex hull of an actual horizontal section is the
// length of a taut tape. It bridges the cleavage and spinal hollow, excluding arms.
export function section(tape,P,y) {
  const points=[];
  for(let i=0;i<tape.a.length;i++){
    const a=tape.a[i],b=tape.b[i],ay=P[a+1],by=P[b+1];if((ay<y)===(by<y))continue;
    const t=(y-ay)/(by-ay);points.push({x:P[a]+t*(P[b]-P[a]),z:P[a+2]+t*(P[b+2]-P[a+2])});
  }
  points.sort((a,b)=>a.x-b.x||a.z-b.z);
  const cross=(a,b,c)=>(b.x-a.x)*(c.z-a.z)-(b.z-a.z)*(c.x-a.x),h=[];
  for(const p of points){while(h.length>=2&&cross(h[h.length-2],h[h.length-1],p)<=0)h.pop();h.push(p);}
  const lower=h.length;
  for(let i=points.length-2;i>=0;i--){const p=points[i];while(h.length>lower&&cross(h[h.length-2],h[h.length-1],p)<=0)h.pop();h.push(p);}
  let length=0;for(let i=1;i<h.length;i++)length+=Math.hypot(h[i].x-h[i-1].x,h[i].z-h[i-1].z);
  return 100*length;
}

function fullest(t,P,lo,hi) {
  const step=Math.max(.001,(hi-lo)/10);let bust=-Infinity,y=lo;
  for(let i=0;i<=10;i++){const h=lo+i*step,v=section(t,P,h);if(v>bust){bust=v;y=h;}}
  for(const fraction of [.4,.14]){
    const old=y;
    for(const sign of [-1,1]){const h=clamp(old+sign*fraction*step,lo,hi),v=section(t,P,h);if(v>bust){bust=v;y=h;}}
  }
  return {bustCm:bust,bustY:y};
}

// The native minimum-cup morph still contains a small breast. Build a chest
// wall below the smallest supported setting, using only the mobile tissue region.
// All cut planes, the wall and the band are shared by one naked body phenotype.
export function cupReference(H,getNativeFlat,refine) {
  let info=bodies.get(H.base0);if(info)return info;
  const nativeFlat=getNativeFlat();
  const t=tapeMesh(H,1),high=tapeMesh(H,3),tipY=H.base1[3*H.tip[1]+1];
  const left=H.landmarks.leftUnderbust?.position,right=H.landmarks.rightUnderbust?.position;
  const underbustY=left&&right ? (left[1]+right[1])/2 : tipY-.073;
  const native=refine(H,nativeFlat);
  // At this anatomical band, hanging tissue can cover the rib cage. Seat the
  // underwire tape against the underlying rib surface, just as when fitting.
  const underbustCm=section(high,native.p3,underbustY);
  const wallLimit=Math.min(underbustCm+7.33,targetBustCm(CUPS.A,underbustCm)-1);
  let wall0,wall;
  for(const depth of [.010,.020,.030,.040,.052,.065]){
    wall0=nativeFlat.slice();
    for(let i=0;i<H.n0;i++){const o=3*i,m=H.mob1[i],x=wall0[o];
      wall0[o]-=Math.sign(x)*depth*m*clamp((Math.abs(x)-.06)/.05,0,1)*.65;wall0[o+2]-=depth*m;
    }
    wall=refine(H,wall0,false);const y=wall.p1[3*H.tip[1]+1];
    // This rib proxy represents the same adult body under every garment size.
    if(fullest(t,wall.p1,y-.012,y+.012).bustCm < wallLimit)break;
  }
  info={wall0,wall,underbustY,underbustCm,t,high,known:new Map()};
  bodies.set(H.base0,info);return info;
}

function prominent(H,P,wall) {
  let maximum=0;const scores=new Float32Array(H.wide1.list.length);
  for(let i=0;i<scores.length;i++){
    const v=H.wide1.list[i],o=3*v;if(H.mob1[v]<.25)continue;
    const d=Math.hypot(P[o]-wall[o],P[o+2]-wall[o+2]);scores[i]=d;maximum=Math.max(maximum,d);
  }
  const ids=[H.tip[1],H.tip[-1]];
  for(let i=0;i<scores.length;i++)if(scores[i]>.79*maximum)ids.push(H.wide1.list[i]);
  return ids;
}
function bounds(H,P,ids,wall){
  const tip=.5*(P[3*H.tip[1]+1]+P[3*H.tip[-1]+1]);
  let lo=tip,hi=tip;for(const v of ids){lo=Math.min(lo,P[3*v+1]);hi=Math.max(hi,P[3*v+1]);}
  const o=3*H.tip[1],depth=Math.hypot(P[o]-wall[o],P[o+2]-wall[o+2]);
  // A shallow gland occupies a smaller vertical measurement zone. Beyond
  // that zone a wide pectoral muscle is upper chest, not the fullest breast.
  const span=clamp(.36*depth,.009,.064);
  return [Math.max(lo-.0035,tip-span),Math.min(hi+.0035,tip+span)];
}

// Keep the supplied nipple direction, upper-pole profile and native cup shape.
// The correction scales the envelope relative to the chest wall; vertical
// motion is limited so an increase in circumference cannot double the droop.
export function applyCupScale(P,wall,scale,ids) {
  const vertical=clamp(scale,.52,1.20);
  for(const v of ids){
    const o=3*v;P[o]=wall[o]+scale*(P[o]-wall[o]);P[o+1]=wall[o+1]+vertical*(P[o+1]-wall[o+1]);P[o+2]=wall[o+2]+scale*(P[o+2]-wall[o+2]);
  }
}

export function solveCup(H,ref,size,shapeAt) {
  const wall=ref.wall.p1,ids=prominent(H,shapeAt(1),wall),target=targetBustCm(size,ref.underbustCm);
  const measure=scale=>{
    const P=shapeAt(scale);
    return fullest(ref.t,P,...bounds(H,P,ids,wall)).bustCm;
  };
  let low=0,high=1,lo=measure(low),hi=measure(high);
  while(hi<target && high<8){low=high;lo=hi;high*=1.6;hi=measure(high);}
  let scale=high;
  for(let i=0;i<10;i++){
    scale=clamp(low+(target-lo)*(high-low)/Math.max(.01,hi-lo),low+.025*(high-low),high-.025*(high-low));
    const current=measure(scale);if(Math.abs(current-target)<.025)break;
    if(current<target){low=scale;lo=current;}else{high=scale;hi=current;}
  }
  return {scale,slope:Math.max(1,(hi-lo)/Math.max(.00001,high-low)),ids};
}

export function cupMeasurements(H,nat,ref,ids) {
  const band=bounds(H,nat.p1,ids??prominent(H,nat.p1,ref.wall.p1),ref.wall.p1);
  const {bustCm,bustY}=fullest(ref.high,nat.p3,...band);
  return {bustCm,bustY,underbustY:ref.underbustY,underbustCm:ref.underbustCm,differenceCm:bustCm-ref.underbustCm};
}
