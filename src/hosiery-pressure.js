import {topCourses} from './hosiery-cuts.js';
import {Vector2} from '../public/vendor/three-r170/three.module.min.js';
import {applyRows} from './subdiv.js';
import {fitGarment,closestSkinVertex,restOf} from './human.js';

const TAU=2*Math.PI;
const smooth=t=>{t=Math.max(0,Math.min(1,t));return t*t*(3-2*t);};
const legWeights=new WeakMap();
function weights(H) {
  if(!legWeights.has(H.S3)){
    const mid=applyRows(H.S2,H.leg1,new Float32Array(H.n2),1);
    const armMid=applyRows(H.S2,H.arm1,new Float32Array(H.n2),1);
    const legs=applyRows(H.S3,mid,new Float32Array(H.n3),1);
    const arms=applyRows(H.S3,armMid,new Float32Array(H.n3),1);
    legWeights.set(H.S3,{legs,legMask:legs.map(w=>smooth((Math.abs(w)-.08)/.32)),waistMask:arms.map(w=>1-smooth(w/.16)),rings:new Map()});
  }
  return legWeights.get(H.S3);
}

// Pressure belongs to the top hems. The foot cut can add separate toe and heel openings.
const cuffs=new WeakMap();
function cuffCourses(asset,X,waistband) {
  const halves=[];
  const steps=waistband?1:asset.courses??4;
  if(!cuffs.has(asset))cuffs.set(asset,topCourses(asset,steps));
  for(const {rows,topFaces} of cuffs.get(asset)){
    const part=waistband?0:rows[0].reduce((s,i)=>s+X[i],0)>0?0:1;
    if(halves[part])throw Error('Unexpected extra hosiery opening. Check the donor hem topology.');
    halves[part]={rows:steps<3?rows:[rows[0],rows[2],rows[steps]],topFaces};
  }
  if(!halves[0]||!waistband&&!halves[1])throw Error('The paired stockings need a distinct left and right cuff.');
  return halves;
}
function sliceProfile(ring,P,chart) {
  const curves=chart.bins,c=new Vector2(),knots=ring.map(i=>{
    const o=3*i,y=P[o+1];chart.center(y,c);
    return {angle:((Math.atan2(P[o+2]-c.y,P[o]-c.x)/TAU+1)%1)*curves,y};
  }).sort((a,b)=>a.angle-b.angle);
  knots.unshift({angle:knots.at(-1).angle-curves,y:knots.at(-1).y});knots.push({angle:knots[1].angle+curves,y:knots[1].y});
  const height=new Float32Array(curves);let k=0;
  for(let i=0;i<curves;i++){
    while(k+2<knots.length&&knots[k+1].angle<i)k++;
    const a=knots[k],b=knots[k+1],t=(i-a.angle)/Math.max(1e-8,b.angle-a.angle);height[i]=a.y+(b.y-a.y)*t;
  }
  return height;
}
function perimeter(P,ring) {
  let length=0;
  for(let k=0;k<ring.length;k++){const a=3*ring[k],b=3*ring[(k+1)%ring.length];
    length+=Math.hypot(P[a]-P[b],P[a+1]-P[b+1],P[a+2]-P[b+2]);}
  return length;
}
function legPerimeter(profile,chart) {
  const curves=profile.length,c=new Vector2(),points=[];
  for(let k=0;k<curves;k++){
    chart.center(profile[k],c);const r=chart.sample(profile[k],k,0),a=TAU*k/curves;
    points.push([c.x+r*Math.cos(a),profile[k],c.y+r*Math.sin(a)]);
  }
  let length=0;for(let k=0;k<curves;k++){const a=points[k],b=points[(k+1)%curves];length+=Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2]);}
  return length;
}
function bin(chart,x,y,z,c) {
  chart.center(y,c);return ((Math.atan2(z-c.y,x-c.x)/TAU+1)%1)*chart.bins;
}
const between=(a,k,f)=>a[k]+(a[(k+1)%a.length]-a[k])*f;
function distanceFromRest(side,y,k,f) {
  const top=between(side.top,k,f),bottom=between(side.bottom,k,f),w=Math.max(.013,top-bottom);
  const t=(top-y)/w;
  if(t<-.90||t>1.90)return 0;
  const kDepth=side.depths.length-1,u=Math.max(0,Math.min(1,t))*kDepth,idx=Math.min(kDepth-1,Math.floor(u));
  const depth=side.depths[idx]+(side.depths[idx+1]-side.depths[idx])*smooth(u-idx);
  return press(t,depth);
}
// Across an elastic band (t: 0 and 1 at its edges): pressed in under it, with the soft tissue rolled
// up a little on either side (more on the t < 0 side). Outward offset along the skin normal.
function press(t,depth) {
  const band=smooth((t+.06)/.33)*smooth((1.06-t)/.33);
  const rim=t<0 ? .30*Math.sin(Math.PI*smooth(-t/.90))**2 : t>1 ? .22*Math.sin(Math.PI*smooth((t-1)/.90))**2 : 0;
  return depth*(rim-band);
}

// Several garments can press the same skin (a stocking cuff beside a brief's leg opening): each keeps its
// own offset along the skin normal (own[i]) and the skin takes their sum. releasePressure drops a disposed garment's share.
const pressing=new WeakMap();
function pressSkin(self,P,base,i,d) {
  let list=pressing.get(P);if(!list)pressing.set(P,list=new Set());list.add(self);self.skin=P;
  self.own[i]=d;const o=3*i;let x=base[o],y=base[o+1],z=base[o+2];
  for(const p of list){const e=p.own[i],N=p.healthyNormals;if(e){x+=N[o]*e;y+=N[o+1]*e;z+=N[o+2]*e;}}
  P[o]=x;P[o+1]=y;P[o+2]=z;
}
// The normals N of the skin P as they were before anything pressed it, into out: each pressed vertex's from the
// garment that pressed it first (the others kept theirs with that one's groove in them).
export function unpressedNormals(P,N,out,grooves) {
  out.set(N);
  grooves.fill(0);
  for(const p of [...pressing.get(P)??[]].reverse()){
    const H=p.healthyNormals;
    for(const v of p.affected){const o=3*v;grooves[v]=1;out[o]=H[o];out[o+1]=H[o+1];out[o+2]=H[o+2];}
  }
  return out;
}
export function releasePressure(pressure) { if(pressure?.skin)pressing.get(pressure.skin)?.delete(pressure); }
// A partial torso rewrite replaces the skin under a high waistband even if
// the garment did not move. Restore only the rows just overwritten, once per layer.
export function restorePressure(P,wide,live) {
  const layers=pressing.get(P);
  if(!layers)return;
  for(const {affected,healthyNormals:N,own} of layers) {
    for(let k=0;k<affected.length;k++) {
      const i=affected[k];
      if (!wide[i] || live && !live[i]) continue;
      const j=3*i, d=own[i];
      P[j]+=N[j]*d; P[j+1]+=N[j+1]*d; P[j+2]+=N[j+2]*d;
    }
  }
}
export class HosieryPressure {
  constructor(layer,base,charts) {
    this.layer=layer;this.base=base;this.healthyNormals=layer.skinNormals.slice();
    const donor=fitGarment(layer.asset,layer.H.standard.base0),sides=this.sides=cuffCourses(layer.asset,layer.wornX,layer.pantyhose);
    this.coarseOffset=new Float32Array(layer.rest.length);this.coarseRest=layer.rest.slice();this.fineRest=layer.fineRest.slice();
    this.own=new Float32Array(base.length/3);this.sideSignature=[];this.affected=[];this.center=new Vector2();
    const {legMask,waistMask}=weights(layer.H);
    this.mask=layer.pantyhose?waistMask:legMask;
    for(let part=0;part<sides.length;part++){
      const s=sides[part];
      s.chart=charts[part];s.relaxed=s.rows.map(r=>perimeter(donor,r));s.affected=[];
    }
  }
  clearGarment(restoreCage=false) {
    if(restoreCage){
      const l=this.layer;
      for(let i=0;i<this.coarseOffset.length;i++) {
        const d=this.coarseOffset[i];l.pos[i]-=d;l.prev[i]-=d;if(l.grabStart)l.grabStart[i]-=d;
      }
      l.finePos.set(l.fineRest);l.dirty=true;
    }
    this.coarseOffset.fill(0);this.coarseRest.set(this.layer.rest);this.fineRest.set(this.layer.fineRest);
    this.applied=false;this.revision=null;
  }
  apply(P,base) {
    const l=this.layer,enabled=l.mesh.visible&&l.state!=='detached',revision=l.cuffRevision||0;
    if(this.base===base&&this.revision===revision&&this.enabled===enabled)return null;
    const baseChanged=this.base!==base;this.base=base;this.revision=revision;this.enabled=enabled;
    const changed=new Set(),rest=l.asStood(l.rest,l.restSeed,base,this.healthyNormals);
    for(let part=0;part<this.sides.length;part++){
      const side=this.sides[part],intact=enabled && ![...side.topFaces].some(fi=>l.damageFaces.has(fi))
        && !side.rows[0].some(i=>l.runs.gone[i]||l.runs.broken[i]);
      const levels=intact?side.rows.map(r=>sliceProfile(r,rest,side.chart)):null;
      const signature=levels?[l.welt,...levels.flatMap(a=>Array.from(a))]:[];const old=this.sideSignature[part];
      if(!baseChanged&&old&&old.length===signature.length&&old.every((v,k)=>k===0?v===signature[k]:Math.abs(v-signature[k])<.000005))continue;
      this.sideSignature[part]=signature;
      for(const i of side.affected){pressSkin(this,P,base,i,0);changed.add(i);}
      const live=[];
      if(intact){
        side.chart.measureBand(levels);
        side.top=levels[0];side.bottom=levels.at(-1);side.girth=levels.map(row=>legPerimeter(row,side.chart));
        // The radius mismatch is shared by the elastic fabric and soft tissue. An
        // unloaded or slack course exerts no inward displacement.
        // A compliant knit takes most of the excess length. Saturate the soft-
        // tissue response smoothly so extra stretch cannot carve a sharp ledge.
        // Negative ease: the reinforcing yarn and silicone grip shorten the relaxed circumference.
        const cut=l.asset.cut, fit=l.legCuffs ? l.welt : cut;
        const ease=({grip:.060,plain:.024,narrow:.035,shape:.075,thermal:.036,seamless:.012})[fit] ?? (cut?.026:0);
        const width=({grip:.032,plain:.016,narrow:.025,shape:.078,seamless:.012})[fit];
        if(width)side.bottom=side.top.map(y=>y-width);
        side.depths=side.girth.map((g,k)=>.0024*Math.tanh(.34*Math.max(0,g-side.relaxed[k]*(1-ease))/(TAU*.0024)));
        // Outside the band and its two rolls the pressure is exactly zero.
        // Linear interpolation cannot exceed either adjacent sample's bounds.
        const chart=side.chart,at=l.stood?.skin??base,{legs}=weights(l.H),sign=part?-1:1;
        side.lo=Infinity;side.hi=-Infinity;
        for(let j=0;j<side.top.length;j++){
          const y=side.top[j],w=Math.max(.013,y-side.bottom[j]);
          side.lo=Math.min(side.lo,y-1.9*w);side.hi=Math.max(side.hi,y+.9*w);
        }
        side.lo=Math.max(side.lo,chart.top-chart.maxDrop-.22);side.hi=Math.min(side.hi,chart.top+.10);
        for(let i=0;i<legs.length;i++){
          const o=3*i,y=at[o+1];
          if(y<side.lo||y>side.hi||!this.mask[i]||!l.pantyhose&&legs[i]*sign<=0)continue;
          const u=bin(chart,at[o],y,at[o+2],this.center),k=Math.floor(u);
          const d=distanceFromRest(side,y,k,u-k)*this.mask[i];if(Math.abs(d)<.000006)continue;
          pressSkin(this,P,base,i,d);
          changed.add(i);live.push(i);
        }
      }else{side.depths=side.rows.map(()=>0);}
      side.engaged=side.depths.some(v=>v>0);
      side.affected=live;
    }
    // figure.turnPressed and unpressedNormals both visit skin vertex numbers, as for BriefPressure.
    this.affected=this.sides.length===1?this.sides[0].affected:this.sides[0].affected.concat(this.sides[1].affected);
    if(enabled){
      this.fitCloth(l.rest,this.coarseRest,l.restSeed,true);
      this.fitCloth(l.fineRest,this.fineRest,l.fineSeed,false);
      this.applied=true;l.finePos.set(this.fineRest);l.dirty=true;
    }else if(this.applied){this.clearGarment(l.state!=='detached');this.enabled=false;this.revision=revision;}
    return changed.size?Uint32Array.from(changed):null;
  }
  fitCloth(input,out,seeds,coarse) {
    const l=this.layer,N=this.healthyNormals,c=this.center,deltas=this.coarseOffset,X=restOf(l.H).base3; // sides in the natural stance
    const at=l.asStood(input,seeds,this.base,N); // the fabric where the charts read it
    out.set(input);
    for(let i=0;i<seeds.length;i++){
      const o=3*i,s=this.sides[this.layer.legCuffs&&X[3*seeds[i]]<0?1:0],y=at[o+1],j=3*seeds[i];
      let d=0;
      if(!l.runs.gone[i]&&s.engaged&&y<=s.hi&&y>=s.lo){
        const u=bin(s.chart,at[o],y,at[o+2],c),k=Math.floor(u);
        d=distanceFromRest(s,y,k,u-k)*this.mask[seeds[i]];
      }
      if(!d&&(!coarse||!(deltas[o]||deltas[o+1]||deltas[o+2])))continue;
      for(let a=0;a<3;a++){
        const k=o+a,next=d*N[j+a];out[k]+=next;
        if(coarse){
          const change=next-deltas[k];l.pos[k]+=change;l.prev[k]+=change;
          if(l.grabStart)l.grabStart[k]+=change;
          deltas[k]=next;
        }
      }
    }
  }
}

// The leg openings of briefs press a narrow groove into the buttocks and thighs under their elastic,
// with the bare tissue rolled up a little below it (press, as at a stocking cuff; under the fabric the
// tissue has no room to roll); the fabric sinks with the skin under it. The elastic is the free hem
// (not a torn-open side seam) running on one side over leg tissue, the longest such run per side; a
// thong's openings meet the string at the back and stay unpressed. Its depth follows how far the worn
// hem is stretched beyond the same hem on the standard body, cut ELASTIC shorter: fuller hips,
// buttocks and thighs press deeper. Same interface as HosieryPressure for Legwear.
const ELASTIC=.06, HEM=.009, GROOVE=.0026, CLEAR=.0021; // CLEAR: as Legwear.correctSkin for briefs
export const legOpenings={press:true}; // false: no groove (for before/after views)
export class BriefPressure {
  constructor(layer,base) {
    this.layer=layer;this.base=base;this.healthyNormals=layer.skinNormals.slice();
    this.coarseOffset=new Float32Array(layer.rest.length);this.coarseRest=layer.rest.slice();this.fineRest=layer.fineRest.slice();
    // with a leg pose the elastic and the skin are read on the body as it stood (Legwear.asStood), as a stocking's welt
    // is: the groove stays on the skin it pressed and as deep, wherever the leg is put
    const G=layer.asset,n=G.n,N=this.healthyNormals,P=layer.asStood(layer.worn,layer.wornSeed,base,N),at=layer.stood?.skin??base,donor=fitGarment(G,layer.H.standard.base0),{legs}=weights(layer.H);
    this.mask=weights(layer.H).legMask;
    const joined=new Set(),uses=new Map(),key=(a,b)=>Math.min(a,b)*n+Math.max(a,b),inward=new Map();
    for(const [a,b] of layer.seams.flatMap(s=>s.pairs)){joined.add(a);joined.add(b);}
    G.faces.forEach(f=>f.forEach((a,j)=>{const k=key(a,f[(j+1)%f.length]);uses.set(k,(uses.get(k)??0)+1);}));
    const next=new Map();
    G.faces.forEach(f=>f.forEach((a,j)=>{
      const b=f[(j+1)%f.length];if(uses.get(key(a,b))!==1)return;
      next.set(a,b);const c=[0,1,2].map(k=>f.reduce((s,v)=>s+P[3*v+k],0)/f.length);inward.set(a,c); // toward the face it bounds
    }));
    const hem=(a,b)=>!(joined.has(a)&&joined.has(b))&&Math.min(Math.abs(legs[layer.wornSeed[a]]),Math.abs(legs[layer.wornSeed[b]]))>.15;
    const best={1:[],[-1]:[]};
    while(next.size){
      const start=next.keys().next().value,loop=[];let v=start;
      do{loop.push(v);const b=next.get(v);next.delete(v);v=b;}while(v!==undefined&&v!==start&&next.has(v));
      // runs of hem edges along this loop, walked from just after a non-hem edge
      const L=loop.length,isHem=loop.map((a,j)=>hem(a,loop[(j+1)%L])),c=isHem.indexOf(false);
      let run=[];
      // a leg opening lies on one side, over leg tissue, along at least 8 edges
      const close=()=>{
        if(run.length>8){
          const X=layer.wornX,side=run.reduce((s,v)=>s+X[v],0)>0?1:-1,leg=run.reduce((s,v)=>s+Math.abs(legs[layer.wornSeed[v]]),0)/run.length;
          if(leg>.3&&run.every(v=>side*X[v]>-.01)&&run.length>best[side].length)best[side]=run;
        }
        run=[];
      };
      for(let s=1;s<=L;s++){
        const j=c<0?s-1:(c+s)%L;
        if(isHem[j]){if(!run.length)run.push(loop[j]);run.push(loop[(j+1)%L]);}else close();
      }
      close();
    }
    // segments of each side's elastic: ends, the direction into the fabric, stretch
    this.segments=[];this.depth={};
    for(const side of [1,-1]){
      const run=best[side];let now=0,cut=0;
      for(let j=0;j+1<run.length;j++){
        const a=run[j],b=run[j+1],A=P.subarray(3*a,3*a+3),B=P.subarray(3*b,3*b+3),e=[0,1,2].map(k=>B[k]-A[k]),c=inward.get(a);
        const len=Math.hypot(...e),m=[0,1,2].map(k=>c[k]-(A[k]+B[k])/2),t=(m[0]*e[0]+m[1]*e[1]+m[2]*e[2])/(len*len),v=m.map((x,k)=>x-t*e[k]),vl=Math.hypot(...v)||1;
        now+=len;cut+=Math.hypot(donor[3*b]-donor[3*a],donor[3*b+1]-donor[3*a+1],donor[3*b+2]-donor[3*a+2]);
        this.segments.push({side,A,e,len,v:v.map(x=>x/vl)});
      }
      this.depth[side]=cut?GROOVE*Math.tanh(6*Math.max(0,now/(cut*(1-ELASTIC))-1)):0;
    }
    // skin within reach of the elastic: the signed distance across it (t: 0 at the free edge, 1 a hem's
    // width inside); fabric within reach (it keeps its clearance there)
    const lo=[Infinity,Infinity,Infinity],hi=[-Infinity,-Infinity,-Infinity],reach=2*HEM;
    for(const s of this.segments)for(const p of [s.A,s.A.map((x,k)=>x+s.e[k])])for(let k=0;k<3;k++){lo[k]=Math.min(lo[k],p[k]-reach);hi[k]=Math.max(hi[k],p[k]+reach);}
    const across=(x,y,z)=>{
      if(x<lo[0]||x>hi[0]||y<lo[1]||y>hi[1]||z<lo[2]||z>hi[2])return null;
      let near=Infinity,u=0,side=0;
      for(const s of this.segments){
        const dx=x-s.A[0],dy=y-s.A[1],dz=z-s.A[2],t=Math.min(1,Math.max(0,(dx*s.e[0]+dy*s.e[1]+dz*s.e[2])/(s.len*s.len)));
        const rx=dx-t*s.e[0],ry=dy-t*s.e[1],rz=dz-t*s.e[2],d=rx*rx+ry*ry+rz*rz;
        if(d<near){near=d;u=rx*s.v[0]+ry*s.v[1]+rz*s.v[2];side=s.side;}
      }
      return near<reach*reach?{t:u/HEM,side}:null;
    };
    this.points=[];
    for(let i=0;i<this.mask.length;i++){const q=this.mask[i]&&across(at[3*i],at[3*i+1],at[3*i+2]);if(q)this.points.push({i,...q});}
    // a cell of fabric spans more than one skin vertex across the groove's steep walls: near the elastic
    // the fabric sinks only as far as the least pressed skin within two rings of the vertex it lies on
    // The two-ring neighbourhood depends only on topology, shared by all shapes and poses.
    const {faces3,vf3}=layer.H,{rings}=weights(layer.H);
    const ring=v=>{
      if(rings.has(v))return rings.get(v);
      const out=new Set([v]);
      for(let k=0;k<2;k++)for(const u of [...out])for(let q=vf3.start[u];q<vf3.start[u+1];q++)for(const w of faces3[vf3.list[q]])out.add(w);
      const row=Uint32Array.from(out);rings.set(v,row);return row;
    };
    const cloth=(P,seeds)=>Array.from(seeds,(s,i)=>across(P[3*i],P[3*i+1],P[3*i+2])?ring(s):null);
    this.coarse=cloth(P,layer.restSeed);this.fine=cloth(layer.asStood(layer.fineWorn,layer.fineWornSeed,base,N),layer.fineWornSeed);
    this.affected=new Uint32Array(0);this.own=new Float32Array(base.length/3);
  }
  apply(P,base) {
    const l=this.layer,enabled=l.mesh.visible&&l.state!=='detached',open={1:l.openSeams.has(1),[-1]:l.openSeams.has(-1)};
    // cuffRevision: the waistband slid down (Legwear.slideCuff), the fabric's rest moved
    const revision=enabled+'/'+open[1]+'/'+open[-1]+'/'+legOpenings.press+'/'+(l.cuffRevision||0);
    if(this.base===base&&this.revision===revision)return null;
    this.base=base;this.revision=revision;
    const changed=new Set(this.affected),live=[];
    for(const i of this.affected)pressSkin(this,P,base,i,0);
    // a torn side seam lets that leg opening go slack
    if(enabled&&legOpenings.press)for(const q of this.points){
      if(open[q.side]||q.t<-.90||q.t>1)continue;
      const d=press(q.t,this.depth[q.side])*this.mask[q.i];if(Math.abs(d)<.000006)continue;
      pressSkin(this,P,base,q.i,d);
      changed.add(q.i);live.push(q.i);
    }
    this.affected=Uint32Array.from(live);
    if(enabled){
      this.fitCloth(l.rest,this.coarseRest,l.restSeed,this.coarse,true,P);this.fitCloth(l.fineRest,this.fineRest,l.fineSeed,this.fine,false,P);
      this.applied=true;l.finePos.set(this.fineRest);l.dirty=true;
    }else if(this.applied){this.clearGarment(l.state!=='detached');this.revision=revision;}
    return changed.size?Uint32Array.from(changed):null;
  }
  // the fabric moves with the skin it lies on (its seed), and keeps its clearance off the pressed skin P
  fitCloth(input,out,seeds,near,coarse,P) {
    const l=this.layer,N=this.healthyNormals,deltas=this.coarseOffset;
    out.set(input);
    for(let i=0;i<seeds.length;i++){
      const o=3*i,j=3*seeds[i];let d=this.own[seeds[i]];
      if(near[i])for(const v of near[i])d=Math.max(d,this.own[v]);
      let x=out[o]+d*N[j],y=out[o+1]+d*N[j+1],z=out[o+2]+d*N[j+2];
      if(near[i]&&legOpenings.press){
        const v=closestSkinVertex(l.H,P,x,y,z,seeds[i]),m=3*v,gap=(x-P[m])*N[m]+(y-P[m+1])*N[m+1]+(z-P[m+2])*N[m+2];
        if(gap<CLEAR){x+=(CLEAR-gap)*N[m];y+=(CLEAR-gap)*N[m+1];z+=(CLEAR-gap)*N[m+2];}
      }
      for(let a=0;a<3;a++){
        const k=o+a,next=[x,y,z][a]-out[k];out[k]+=next;
        if(coarse){const change=next-deltas[k];l.pos[k]+=change;l.prev[k]+=change;if(l.grabStart)l.grabStart[k]+=change;deltas[k]=next;}
      }
    }
  }
}
BriefPressure.prototype.clearGarment=HosieryPressure.prototype.clearGarment;
