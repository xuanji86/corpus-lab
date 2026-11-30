// A cup is sewn to a fixed pattern. Map the skin underneath onto that seated
// pattern, then distribute the load continuously into the uncovered upper/outer breast.
import { Vector3 } from '../public/vendor/three-r170/three.module.min.js';
import { accumulateNormals } from './human.js';
import { applyRows } from './subdiv.js';
import { apexLining, clothSurface, cupCells, cupTravel } from './cup-surface.js';

const patches=new WeakMap();
function cupPatch(H,bra,soft) {
  if(patches.has(bra.reference))return patches.get(bra.reference);
  const R=bra.reference.shape.p1,cell=.025,reach=.083;
  const {bins,grid,key}=cupCells(bra.pattern,bra.G.faces,cell,ids=>ids.some(i=>bra.kind[i]<=2));
  const normals=new Float32Array(R.length);accumulateNormals(H.faces1,null,R,normals,H.wide1.list);
  const point=new Vector3(),near=new Vector3(),bary=new Vector3(),rows=[];
  for(const i of H.wide1.list){
    const k=3*i,sd=soft.g.side[i],tip=3*H.tip[sd];
    if(H.arm1[i]>.12 || R[k+2]<.025 || Math.abs(R[k]-R[tip])>.145 || Math.abs(R[k+1]-R[tip+1])>.165)continue;
    point.fromArray(R,k);const x=grid(point.x),y=grid(point.y),z=grid(point.z);
    let best=reach*reach,face=null,weights;
    for(let ring=0;ring<=4;ring++){
      for(let dx=-ring;dx<=ring;dx++)for(let dy=-ring;dy<=ring;dy++)for(let dz=-ring;dz<=ring;dz++){
        if(Math.max(Math.abs(dx),Math.abs(dy),Math.abs(dz))!==ring)continue;
        const candidates=bins.get(key(x+dx,y+dy,z+dz));if(!candidates)continue;
        for(const t of candidates){
          t.tri.closestPointToPoint(point,near);const d=point.distanceToSquared(near);
          if(d>=best)continue;
          const coord=t.tri.getBarycoord(near,bary);if(!coord)continue;
          best=d;face=t.v;weights=coord.toArray();
        }
      }
      if(best<=(ring*cell)**2)break;
    }
    rows.push({i,face,weights,d:Math.sqrt(best),normal:normals.subarray(k,k+3)});
  }
  patches.set(bra.reference,rows);return rows;
}
const smooth=v=>{const t=Math.max(0,Math.min(1,v));return t*t*(3-2*t);};
const SPILL=2,COVER=.06; // COVER: farthest a cup panel can stand off the skin it covers
function distributeCupLoad(H,body,bra,soft,surface) {
  const source=body.sup;
  if(Math.min(...bra.coverage)>=.998)return source;
  const rows=cupPatch(H,bra,soft),R=bra.reference.shape.p1,P=source.p1;
  const p1=P.slice(),delta=new Float32Array(P.length);
  const normals=new Float32Array(P.length);
  accumulateNormals(H.faces1,null,P,normals,H.wide1.list);
  // Seat the supported tissue on the fitted inner panel. Distance from that
  // panel controls how its load decays across the open perimeter.
  const share=new Float32Array(H.n1),open=new Float32Array(H.n1),beyond=new Float32Array(H.n1),reach=new Float32Array(H.n1),plane=new Float32Array(H.n1);
  for(const {i,face,weights,d,normal} of rows){
    const k=3*i,m=soft.g.mob[i],release=smooth((d-.003)/.045);
    const depth=Math.hypot(P[k]-soft.g.base[k],P[k+1]-soft.g.base[k+1],P[k+2]-soft.g.base[k+2]);
    // The breasts meet on the midline: a vertex there bounds both lobes, so
    // it is loaded without sideways travel and is moved by neither side alone.
    const midline=Math.abs(soft.g.base[k])<1e-5;
    let gap=0;
    if(face){
      gap=.0005;
      for(let j=0;j<3;j++)gap+=.5*weights[j]*bra.thicknessAt(face[j]);
      for(let c=0;c<3;c++){
        let cloth=0;for(let j=0;j<3;j++)cloth+=weights[j]*bra.fitS[3*face[j]+c];
        gap+=(P[k+c]-cloth)*normal[c];
      }
    }
    // A seated lower panel can lift the inferior pole. It cannot pull the
    // tissue down past its wire or carry the sternum forward into the neckline.
    const medial=bra.foldLoad*(1-smooth((Math.abs(P[k])-.003)/.041));
    const load=(1-release)*smooth(m/.16)*(1-medial);
    const tip=3*H.tip[soft.g.side[i]];
    const lower=bra.foldLoad*smooth((P[tip+1]-.02-P[k+1])/.04);
    let press=0;
    if(face)for(let c=midline?1:0;c<3;c++){
      let seat=0;for(let j=0;j<3;j++){
        const a=3*face[j]+c;seat+=weights[j]*(bra.fitS[a]-bra.pattern[a]);
      }
      const mapped=R[k+c]+seat-(.0015+.006*(1-bra.coverage[soft.g.side[i]>0?0:1]))*normal[c]-P[k+c];
      const actual=-Math.max(0,gap)*normal[c];
      let supported=mapped;
      if(c===1)supported=Math.max(0,mapped,actual);
      if(c===2)supported=Math.min(mapped,actual);
      const displacement=load*(mapped+lower*(supported-mapped));
      p1[k+c]+=displacement;press-=displacement*normal[c];
    }
    // Past the hem the panel's surface, continued, still holds the skin it pressed.
    const align=normal[0]*normals[k]+normal[1]*normals[k+1]+normal[2]*normals[k+2];
    plane[i]=face && align>.20 ? Math.max(0,(press-gap)/align):Infinity;
    reach[i]=.28*depth*m;open[i]=release;beyond[i]=smooth((d-.003)/.015);share[i]=midline?0:(1-lower)*(1-medial);
  }
  // Every recovery below stops at the first sewn surface along its direction.
  // Each query starts between a row's seated and supported points and runs at
  // most L: cloth outside that box can never be met, so it is not filed.
  let L=COVER;const within=[Infinity,Infinity,Infinity,-Infinity,-Infinity,-Infinity];
  for(const {i} of rows){
    const k=3*i;L=Math.max(L,(1+SPILL)*reach[i],Math.hypot(P[k]-p1[k],P[k+1]-p1[k+1],P[k+2]-p1[k+2]));
    for(let c=0;c<3;c++){within[c]=Math.min(within[c],p1[k+c],P[k+c]);within[3+c]=Math.max(within[3+c],p1[k+c],P[k+c]);}
  }
  for(let c=0;c<3;c++){within[c]-=L+.003;within[3+c]+=L+.003;}
  const path=cupTravel(bra,surface,within);
  if(bra.foldLoad>0){
    const travel=new Float32Array(H.n1),length=new Float32Array(H.n1);
    for(const {i} of rows){
      const k=3*i, dx=P[k]-p1[k],dy=P[k+1]-p1[k+1],dz=P[k+2]-p1[k+2],l=Math.hypot(dx,dy,dz);
      length[i]=l;travel[i]=bra.foldLoad*path(p1,k,dx,dy,dz,l);
    }
    // Vary the restored clearance continuously in material space instead of
    // creating a step where the ray to the natural shape first misses a hem.
    for(let pass=0;pass<16;pass++){
      let changed=false;
      for(let e=0;e<soft.ea.length;e++){
        const a=soft.ea[e],b=soft.eb[e],u=3*a,v=3*b;
        if(!travel[a]&&!travel[b])continue;
        const d=.42*Math.hypot(P[u]-P[v],P[u+1]-P[v+1],P[u+2]-P[v+2]);
        if(travel[a]>travel[b]+d+.00002){travel[a]=travel[b]+d;changed=true;}
        if(travel[b]>travel[a]+d+.00002){travel[b]=travel[a]+d;changed=true;}
      }
      if(!changed)break;
    }
    for(const {i} of rows){const k=3*i,t=length[i]?travel[i]/length[i]:0;
      for(let c=0;c<3;c++)p1[k+c]+=t*(P[k+c]-p1[k+c]);
    }
  }
  // Displaced tissue fills the unused depth of the cup, up to its actual inner
  // surface, and the open perimeter. Scale this motion by the local depth of
  // mobile tissue over the ribcage. Only when that room is full does tissue past
  // the hem bulge further: incompressible tissue is redistributed, never lost.
  // lazy: uncovered tissue bulges at most 1+SPILL times its free travel; a larger
  // mismatch still loses volume and would need the cup fabric to stretch.
  const room=new Float32Array(H.n1),spill=new Float32Array(H.n1);
  for(const {i} of rows){
    if(!share[i]||!reach[i])continue; // no free travel: no room and no spill
    // Under the fabric the ray measures the real clearance to the cup.
    // Fully open tissue has no panel above it to find; it only needs its own reach.
    const k=3*i,far=open[i]<1 ? Math.max(COVER,(1+SPILL)*reach[i]) : (1+SPILL)*reach[i],clear=path(p1,k,normals[k],normals[k+1],normals[k+2],far);
    // Neither breast may swell across the cleavage gap the body keeps (see buildBody).
    const sd=soft.g.side[i],toward=-sd*normals[k],gap=Math.min(.006,.35*Math.abs(soft.g.base[k]));
    const apart=toward>1e-6 ? Math.max(0,(sd*p1[k]-gap)/toward) : Infinity,limit=Math.min(clear,apart);
    const inner=clear<far ? clear : plane[i],free=Math.min(limit,(1-open[i])*Math.min(reach[i],inner)+open[i]*reach[i]);
    room[i]=share[i]*free;
    spill[i]=share[i]*beyond[i]*Math.max(0,Math.min(limit,(1+SPILL)*reach[i])-free);
  }
  const seated=p1.slice();
  for(const sd of [1,-1]){
    const target=soft.volume(sd,P,soft.origin[sd]),rest=soft.volume(sd,p1,soft.origin[sd]);
    if(target-rest<1e-8)continue;
    // t in [0,1] fills the room; t in [1,2] adds the spill. Volume rises with t.
    const move=t=>{
      const a=Math.min(1,t),b=Math.max(0,t-1);
      for(const {i} of rows)if(soft.g.side[i]===sd){
        const o=3*i,v=a*room[i]+b*spill[i];
        for(let d=0;d<3;d++)p1[o+d]=seated[o+d]+v*normals[o+d];
      }
      return soft.volume(sd,p1,soft.origin[sd]);
    };
    let lo=0,vLo=rest,hi=2,vHi=move(2);
    if(vHi<=rest)move(0);
    if(vHi<=target)continue;
    // Regula falsi (Illinois) on the monotone volume, then leave p1 at the root.
    for(let it=0,side=0;it<24;it++){
      const t=(lo*(vHi-target)-hi*(vLo-target))/(vHi-vLo),v=move(t);
      if(Math.abs(v-target)<1e-9)break;
      if(v<target){lo=t;vLo=v;if(side===-1)vHi=target+.5*(vHi-target);side=-1;}
      else{hi=t;vHi=v;if(side===1)vLo=target+.5*(vLo-target);side=1;}
    }
  }
  for(const {i} of rows)for(let d=0;d<3;d++)delta[3*i+d]=p1[3*i+d]-P[3*i+d];
  const d2=applyRows(H.S2,delta,new Float32Array(3*H.n2),3,H.wide2.list);
  const d3=applyRows(H.S3,d2,new Float32Array(3*H.n3),3,H.wide3.list),p3=source.p3.slice();
  for(const i of H.wide3.list)for(let d=0;d<3;d++)p3[3*i+d]+=d3[3*i+d];
  return {...source,p1,p3};
}

export function fitCupPressure(H,body,bra,soft) {
  if(bra.bandFit==='cannot-pull-over')return body.sup;
  const surface=clothSurface(bra),shape=distributeCupLoad(H,body,bra,soft,surface);
  const tip={};
  for(const sd of [1,-1])tip[sd]=shape.p3.subarray(3*H.tip[sd],3*H.tip[sd]+3);
  const lining=apexLining(bra,tip,surface),loads={1:[],[-1]:[]},width=.016;
  for(const sd of [1,-1]){
    const [x,y]=tip[sd];
    const covered=[[0,0],[-.006,0],[.006,0],[0,-.006],[0,.006]].every(([dx,dy])=>Number.isFinite(lining[sd](x+dx,y+dy)));
    if(!covered)continue;
    const samples=[];
    for(const i of H.wide3.list){
      const k=3*i,P=shape.p3,dx=P[k]-x,dy=P[k+1]-y,r2=dx*dx+dy*dy;
      if(r2>.043**2)continue;
      const z=lining[sd](P[k],P[k+1]);
      if(Number.isFinite(z) && P[k+2]>z)samples.push({x:P[k],y:P[k+1],gap:P[k+2]-z});
    }
    // Spread each measured contact over its immediate neighbours. Multiple
    // contacts can support a sloping cup without over-compressing the apex.
    for(let pass=0;pass<10;pass++){
      let worst=null;
      for(const sample of samples)if(!worst || sample.gap>worst.gap)worst=sample;
      if(!worst || worst.gap<.00012)break;
      const depth=worst.gap;
      loads[sd].push({x:worst.x,y:worst.y,depth});
      for(const q of samples)q.gap-=depth*Math.exp(-((q.x-worst.x)**2+(q.y-worst.y)**2)/(width*width));
    }
  }
  if(!loads[1].length&&!loads[-1].length)return shape;
  const p1=shape.p1.slice(),p3=shape.p3.slice();
  for(const sd of [1,-1]){
    if(!loads[sd].length)continue;
    const [cx,cy,cz]=tip[sd],give=new Float32Array(H.n1);
    const deform=(P,ids,restore,room)=>{
      for(const i of ids){
        const k=3*i,dx=P[k]-cx,dy=P[k+1]-cy,r2=dx*dx+dy*dy;
        if(r2>.09**2 || P[k+2]<cz-.065)continue;
        let depth=0;
        for(const q of loads[sd])depth+=q.depth*Math.exp(-((P[k]-q.x)**2+(P[k+1]-q.y)**2)/(width*width));
        const radius=Math.sqrt(r2),z=lining[sd](P[k],P[k+1]);
        // The broad contact patches distribute the load. Enforce the inner
        // textile itself where a sharp apex remains between those patches.
        if(Number.isFinite(z))depth=Math.max(depth,(P[k+2]-z)*smooth((.043-radius)/.012));
        P[k+2]-=depth*smooth((.055-radius)/.012);
        // Redistribute displaced tissue over a ring with actual clearance.
        const clearance=Number.isFinite(z)?Math.max(0,z-P[k+2]-.0005):.006;
        const space=Math.min(.006,clearance)*smooth((radius-.026)/.012)*smooth((.09-radius)/.025)*smooth((P[k+2]-cz+.065)/.025);
        if(room)room[i]=space;
        P[k+2]+=restore*space;
      }
    };
    const volume=P=>soft.volume(sd,P,soft.origin[sd]);
    const target=volume(p1);deform(p1,H.wide1.list,0,give);const compressed=volume(p1);
    for(const i of H.wide1.list)p1[3*i+2]+=give[i];
    const capacity=volume(p1)-compressed,restore=capacity>1e-9?Math.max(0,Math.min(1,(target-compressed)/capacity)):0;
    for(const i of H.wide1.list)p1[3*i+2]+=(restore-1)*give[i];
    deform(p3,H.wide3.list,restore);
  }
  return {...shape,p1,p3};
}
