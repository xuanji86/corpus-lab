import {Vector2} from '../public/vendor/three-r170/three.module.min.js';
import {applyRows} from './subdiv.js';
import {fitGarment} from './human.js';

const TAU=2*Math.PI;
const smooth=t=>{t=Math.max(0,Math.min(1,t));return t*t*(3-2*t);};
const legWeights=new WeakMap();
function weights(H) {
  if(!legWeights.has(H.S3)){
    const mid=applyRows(H.S2,H.leg1,new Float32Array(H.n2),1);
    const armMid=applyRows(H.S2,H.arm1,new Float32Array(H.n2),1);
    legWeights.set(H.S3,{
      legs:applyRows(H.S3,mid,new Float32Array(H.n3),1),
      arms:applyRows(H.S3,armMid,new Float32Array(H.n3),1)
    });
  }
  return legWeights.get(H.S3);
}

// In the donor UV atlas the lace cuff occupies four actual quad courses.
// The first is the folded welt, the last meets the plain stocking yarn.
function cuffCourses(asset,P,waistband) {
  const n=asset.n,edges=new Map(),key=(a,b)=>Math.min(a,b)*n+Math.max(a,b);
  asset.faces.forEach((face,f)=>face.forEach((a,j)=>{
    const b=face[(j+1)%face.length],k=key(a,b);if(!edges.has(k))edges.set(k,[]);edges.get(k).push([a,b,f]);
  }));
  const next=new Map([...edges.values()].filter(uses=>uses.length===1).map(([[a,b]])=>[a,b])),halves=[];
  while(next.size){
    const first=next.keys().next().value,ring=[];let v=first;
    do{ring.push(v);const b=next.get(v);if(b===undefined)throw Error('Open stocking hem: restore the donor cuff loop.');next.delete(v);v=b;}while(v!==first);
    const part=waistband?0:ring.reduce((s,i)=>s+P[3*i],0)>0?0:1;
    const used=new Set(),rows=[ring],topFaces=new Set();let row=ring;
    for(let step=0;step<(waistband?1:4);step++){
      const inward=[];
      for(let k=0;k<row.length;k++){
        const a=row[k],b=row[(k+1)%row.length],use=edges.get(key(a,b))?.find(([, ,f])=>!used.has(f));
        if(!use)throw Error('Missing stocking cuff course: check the donor lace boundary.');
        const f=asset.faces[use[2]],at=f.indexOf(a);if(f.length!==4)throw Error('Stocking cuff needs quad courses.');
        inward.push(f[(at+(f[(at+1)%4]===b?3:1))%4]);used.add(use[2]);if(step===0)topFaces.add(use[2]);
      }
      rows.push(inward);row=inward;
    }
    if(halves[part])throw Error('Unexpected extra hosiery opening. Check the donor hem topology.');
    halves[part]={rows:waistband?rows:[rows[0],rows[2],rows[4]],topFaces};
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
  const band=smooth((t+.06)/.33)*smooth((1.06-t)/.33);
  const rim=t<0 ? .30*Math.sin(Math.PI*smooth(-t/.90))**2 : t>1 ? .22*Math.sin(Math.PI*smooth((t-1)/.90))**2 : 0;
  return depth*(rim-band);
}

export class HosieryPressure {
  constructor(layer,base,charts) {
    this.layer=layer;this.base=base;this.healthyNormals=layer.skinNormals.slice();
    const donor=fitGarment(layer.asset,layer.H.standard.base0),sides=this.sides=cuffCourses(layer.asset,layer.worn,layer.pantyhose);
    this.coarseOffset=new Float32Array(layer.rest.length);this.coarseRest=layer.rest.slice();this.fineRest=layer.fineRest.slice();
    this.sideSignature=[];this.affected=sides.map(()=>new Uint32Array(0));this.center=new Vector2();
    const {legs,arms}=weights(layer.H),c=this.center;
    this.mask=layer.pantyhose?arms.map(w=>1-smooth(w/.16)):legs.map(w=>smooth((Math.abs(w)-.08)/.32));
    for(let part=0;part<sides.length;part++){
      const s=sides[part],chart=charts[part],sign=part?-1:1;
      s.chart=chart;s.relaxed=s.rows.map(r=>perimeter(donor,r));s.points=[];
      for(let i=0;i<legs.length;i++){
        const o=3*i,y=base[o+1];if(!this.mask[i] || !layer.pantyhose && legs[i]*sign<=0 || y>chart.top+.10||y<chart.top-chart.maxDrop-.22)continue;
        const u=bin(chart,base[o],y,base[o+2],c),k=Math.floor(u);
        s.points.push({i,k,f:u-k,y});
      }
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
    const changed=new Set();
    for(let part=0;part<this.sides.length;part++){
      const side=this.sides[part],intact=enabled && ![...side.topFaces].some(fi=>l.damageFaces.has(fi));
      const levels=intact?side.rows.map(r=>sliceProfile(r,l.rest,side.chart)):null;
      const signature=levels?levels.flatMap(a=>Array.from(a)):[];const old=this.sideSignature[part];
      if(!baseChanged&&old&&old.length===signature.length&&old.every((v,k)=>Math.abs(v-signature[k])<.000005))continue;
      this.sideSignature[part]=signature;
      for(const i of this.affected[part]){const o=3*i;P[o]=base[o];P[o+1]=base[o+1];P[o+2]=base[o+2];changed.add(i);}
      const live=[];
      if(intact){
        side.top=levels[0];side.bottom=levels.at(-1);side.girth=levels.map(row=>legPerimeter(row,side.chart));
        // The radius mismatch is shared by the elastic fabric and soft tissue. An
        // unloaded or slack course exerts no inward displacement.
        // A compliant knit takes most of the excess length. Saturate the soft-
        // tissue response smoothly so extra stretch cannot carve a sharp ledge.
        side.depths=side.girth.map((g,k)=>.0024*Math.tanh(.34*Math.max(0,g-side.relaxed[k])/(TAU*.0024)));
        for(const q of side.points){
          const d=distanceFromRest(side,q.y,q.k,q.f)*this.mask[q.i];if(Math.abs(d)<.000006)continue;
          const o=3*q.i,N=this.healthyNormals;
          P[o]=base[o]+N[o]*d;P[o+1]=base[o+1]+N[o+1]*d;P[o+2]=base[o+2]+N[o+2]*d;
          changed.add(q.i);live.push(q.i);
        }
      }else{side.depths=side.rows.map(()=>0);}
      side.engaged=side.depths.some(v=>v>0);
      this.affected[part]=Uint32Array.from(live);
    }
    if(enabled){
      this.fitCloth(l.rest,this.coarseRest,l.restSeed,true);
      this.fitCloth(l.fineRest,this.fineRest,l.fineSeed,false);
      this.applied=true;l.finePos.set(this.fineRest);l.dirty=true;
    }else if(this.applied){this.clearGarment(l.state!=='detached');this.enabled=false;this.revision=revision;}
    return changed.size?Uint32Array.from(changed):null;
  }
  fitCloth(input,out,seeds,coarse) {
    const l=this.layer,N=this.healthyNormals,c=this.center,deltas=this.coarseOffset;
    out.set(input);
    for(let i=0;i<seeds.length;i++){
      const o=3*i,s=this.sides[this.layer.legCuffs&&input[o]<0?1:0],y=input[o+1],j=3*seeds[i];
      let d=0;
      if(s.engaged&&y<s.chart.top+.10&&y>s.chart.top-s.chart.maxDrop-.22){
        const u=bin(s.chart,input[o],y,input[o+2],c),k=Math.floor(u);
        d=distanceFromRest(s,y,k,u-k)*this.mask[seeds[i]];
      }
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
