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
  const tip=neutral.base1[3*H.tip[1]+1];
  // Unique edges in order of first appearance, found through a chain per lower vertex.
  const head=new Int32Array(n).fill(-1),next=[],lo=[],hi=[];
  const add=(a,b)=>{
    const x=Math.min(a,b),y=Math.max(a,b);
    for(let e=head[x];e>=0;e=next[e])if(hi[e]===y)return;
    next.push(head[x]);head[x]=lo.length;lo.push(x);hi.push(y);
  };
  for(const f of faces){
    let armed=false,below=true,above=true;
    for(const v of f){if(arm[v]>.45)armed=true;if(!(P[3*v+1]<tip-.22))below=false;if(!(P[3*v+1]>tip+.11))above=false;}
    if(armed || below || above)continue;
    for(let k=1;k+1<f.length;k++){add(f[0],f[k]);add(f[k],f[k+1]);add(f[k+1],f[0]);}
  }
  const tape={a:Uint32Array.from(lo,x=>3*x),b:Uint32Array.from(hi,y=>3*y)};
  levels[detail]=tape;return tape;
}

// The perimeter of the convex hull of an actual horizontal section is the
// length of a taut tape. It bridges the cleavage and spinal hollow, excluding arms.
let sectionRun=new Uint32Array(1024),sectionX=new Float64Array(1024),sectionZ=new Float64Array(1024),sectionKey=new Float64Array(1024),sectionOrder=new Uint32Array(1024),sectionHull=new Uint32Array(2048);
function sectionPoints(tape,P,y,edges) {
  const X=sectionX,Z=sectionZ;let n=0;
  const visit=i=>{
    const a=tape.a[i],b=tape.b[i],ay=P[a+1],by=P[b+1];if((ay<y)===(by<y))return;
    const t=(y-ay)/(by-ay);X[n]=P[a]+t*(P[b]-P[a]);Z[n++]=P[a+2]+t*(P[b+2]-P[a+2]);
  };
  if(edges)for(let q=edges[0];q<edges[1];q++)visit(tape.bin[q]);
  else for(let i=0;i<tape.a.length;i++)visit(i);
  return n;
}
export function section(tape,P,y) {
  if(sectionX.length<tape.a.length){
    sectionX=new Float64Array(tape.a.length);sectionZ=new Float64Array(tape.a.length);sectionKey=new Float64Array(tape.a.length);
    sectionOrder=new Uint32Array(tape.a.length);sectionHull=new Uint32Array(2*tape.a.length+2);
  }
  const X=sectionX,Z=sectionZ;
  // A binned slab lists, per height band, every edge that can cross it.
  const k=tape.bin && y>=tape.y0 && y<=tape.y1 ? Math.min(tape.bins-1,Math.floor((y-tape.y0)/tape.dy)) : -1;
  let n=sectionPoints(tape,P,y,k>=0?[tape.binStart[k],tape.binStart[k+1]]:null);
  const order=sectionOrder.subarray(0,n);
  // Order by x, then z among equal x (+0 and -0 compare equal). Points equal in
  // both are identical, so their order is immaterial. Finite samples sort x natively.
  let finite=true;for(let i=0;i<n;i++)if(!Number.isFinite(X[i])||!Number.isFinite(Z[i])){finite=false;break;}
  if(finite){
    const keys=sectionKey.subarray(0,n),run=sectionRun.length>=n?sectionRun.subarray(0,n):(sectionRun=new Uint32Array(sectionX.length)).subarray(0,n);
    keys.set(X.subarray(0,n));keys.sort();run.fill(0);
    for(let i=0;i<n;i++){
      let lo=0,hi=n-1;const x=X[i];
      while(lo<hi){const mid=(lo+hi)>>1;if(keys[mid]<x)lo=mid+1;else hi=mid;}
      order[lo+run[lo]++]=i;
    }
    for(let g=0;g<n;g++)if(run[g]>1){
      for(let i=g+1;i<g+run[g];i++){const p=order[i];let j=i;while(j>g&&Z[order[j-1]]-Z[p]>0){order[j]=order[j-1];j--;}order[j]=p;}
    }
  }else{
    // Non-finite samples make the comparison inconsistent: keep the original edge order.
    if(k>=0)n=sectionPoints(tape,P,y,null);
    const all=sectionOrder.subarray(0,n);
    for(let i=0;i<n;i++)all[i]=i;
    all.sort((a,b)=>X[a]-X[b]||Z[a]-Z[b]);
  }
  const h=sectionHull;let m=0;
  const cross=(a,b,c)=>(X[b]-X[a])*(Z[c]-Z[a])-(Z[b]-Z[a])*(X[c]-X[a]);
  for(let i=0;i<n;i++){const p=sectionOrder[i];while(m>=2&&cross(h[m-2],h[m-1],p)<=0)m--;h[m++]=p;}
  const lower=m;
  for(let i=n-2;i>=0;i--){const p=sectionOrder[i];while(m>lower&&cross(h[m-2],h[m-1],p)<=0)m--;h[m++]=p;}
  let length=0;for(let i=1;i<m;i++)length+=Math.hypot(X[h[i]]-X[h[i-1]],Z[h[i]]-Z[h[i-1]]);
  return 100*length;
}

// File the tape edges that can cross a height in [y0,y1] by height band. An edge
// crossing y has min < y <= max, so its band range covers the band of y; section()
// still applies its own test. Without numeric bounds it scans the whole tape.
let slabEdge=new Uint32Array(1024),slabLo=new Int32Array(1024),slabHi=new Int32Array(1024);
function tapeBands(tape,P,y0,y1) {
  if(!(y1>y0))return tape;
  if(slabEdge.length<tape.a.length){slabEdge=new Uint32Array(tape.a.length);slabLo=new Int32Array(tape.a.length);slabHi=new Int32Array(tape.a.length);}
  const bins=64,dy=(y1-y0)/bins,binStart=new Uint32Array(bins+1);
  let n=0;
  for(let i=0;i<tape.a.length;i++){
    const ay=P[tape.a[i]+1],by=P[tape.b[i]+1];
    if((ay<y0&&by<y0) || (!(ay<y1)&&!(by<y1)))continue;
    if(Number.isNaN(ay)||Number.isNaN(by))return tape;
    const lo=Math.max(0,Math.min(bins-1,Math.floor(((ay<by?ay:by)-y0)/dy))),hi=Math.max(0,Math.min(bins-1,Math.floor(((ay<by?by:ay)-y0)/dy)));
    slabEdge[n]=i;slabLo[n]=lo;slabHi[n++]=hi;
    for(let k=lo;k<=hi;k++)binStart[k+1]++;
  }
  for(let k=0;k<bins;k++)binStart[k+1]+=binStart[k];
  const bin=new Uint32Array(binStart[bins]),fill=binStart.slice(0,bins);
  for(let q=0;q<n;q++)for(let k=slabLo[q];k<=slabHi[q];k++)bin[fill[k]++]=slabEdge[q];
  return {a:tape.a,b:tape.b,bins,y0,y1,dy,binStart,bin};
}
function fullest(t,P,lo,hi) {
  const step=Math.max(.001,(hi-lo)/10);let bust=-Infinity,y=lo;
  let top=hi;for(let i=0;i<=10;i++)top=Math.max(top,lo+i*step);
  t=tapeBands(t,P,Math.min(lo,hi),top);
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
