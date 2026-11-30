// Index breast triangles by viewing direction from the chest wall. A garment
// sample queries only triangles on its own lobe, including the underside.
import { Vector3, Ray, Triangle } from '../public/vendor/three-r170/three.module.min.js';
import { catmullClark, applyRows } from './subdiv.js';
// Refine before contact so that large triangles cannot cut straight across a bent knuckle.
// Compose the two fixed stencils once; positions, strain and garment bindings then use the same vertices.
let clothTopology;
export function clothStencil(bra) {
  if (clothTopology && clothTopology.seams === bra.nSeam && clothTopology.faces.length === bra.quads.length &&
      bra.quads.every((f, i) => f === clothTopology.faces[i])) return clothTopology.stencil;
  const base = catmullClark(bra.n, bra.quads, bra.quadUVs);
  const cup = new Uint8Array(base.n);
  for (let i = 0; i < base.n; i++) {
    for (let k = base.rowStart[i]; k < base.rowStart[i+1]; k++) {
      if (bra.kind[base.col[k]] <= 2) { cup[i] = 1; break; }
    }
  }
  const offsets = new Uint32Array(base.faces.length + 1);
  const fine = catmullClark(base.n, base.faces, base.uvs, cup, offsets);
  const seam = bra.quads.slice(bra.quads.length - bra.nSeam).reduce((sum, f) => sum + f.length, 0);
  const firstSeamFace = offsets[base.faces.length - seam];
  const entries = new Map(), col = [], w = [], rowStart = new Uint32Array(fine.n + 1);
  for (let i = 0; i < fine.n; i++) {
    for (let q = fine.rowStart[i]; q < fine.rowStart[i+1]; q++) {
      const v = fine.col[q], weight = fine.w[q];
      for (let k = base.rowStart[v]; k < base.rowStart[v+1]; k++) {
        const source = base.col[k];
        entries.set(source, (entries.get(source) || 0) + weight * base.w[k]);
      }
    }
    for (const [source, weight] of entries) { col.push(source); w.push(weight); }
    entries.clear(); rowStart[i+1] = col.length;
  }
  const stencil = { ...fine, rowStart, col:Uint32Array.from(col), w:Float32Array.from(w), firstSeamFace };
  clothTopology = { faces:bra.quads, seams:bra.nSeam, stencil };
  return stencil;
}

const surfaces=new WeakMap();
function breastRays(P,tris,origins) {
  if(surfaces.has(P))return surfaces.get(P);
  const maps={};
  for(const sd of [1,-1]){
    const origin=new Vector3().fromArray(origins[sd]),ray=new Ray(origin),target=new Vector3(),cells=new Map(),list=tris[sd];
    const lon=v=>Math.floor((Math.atan2(v.x-origin.x,v.z-origin.z)+Math.PI)*16);
    const lat=v=>Math.floor((Math.atan2(v.y-origin.y,Math.hypot(v.x-origin.x,v.z-origin.z))+Math.PI/2)*16);
    for(let i=0;i<list.length;i+=3){
      const [a,b,c]=[list[i],list[i+1],list[i+2]].map(j=>new Vector3().fromArray(P,3*j));
      const tri=new Triangle(a,b,c),x=[lon(a),lon(b),lon(c)],y=[lat(a),lat(b),lat(c)];
      if(Math.max(...x)-Math.min(...x)>50)continue;
      for(let u=Math.min(...x)-1;u<=Math.max(...x)+1;u++)for(let v=Math.min(...y)-1;v<=Math.max(...y)+1;v++){
        const id=u*96+v;if(!cells.has(id))cells.set(id,[]);cells.get(id).push(tri);
      }
    }
    maps[sd]={origin,at(point){
      const items=cells.get(lon(point)*96+lat(point));if(!items)return 0;
      ray.direction.subVectors(point,origin).normalize();let r=0;
      for(const tri of items)if(ray.intersectTriangle(tri.a,tri.b,tri.c,false,target))r=Math.max(r,target.distanceToSquared(origin));
      return Math.sqrt(r);
    }};
  }
  surfaces.set(P,maps);return maps;
}
export function drapeCup(bra,shape,out) {
  if(Math.min(...bra.coverage)>.998)return;
  const {tris,origin}=bra.sizingSim;
  const ref=breastRays(bra.reference.shape.p1,tris,bra.reference.origin),body=breastRays(shape.p1,tris,origin);
  const pt=new Vector3(),p=new Vector3(),d=new Vector3(),R=bra.pattern,correction=new Float32Array(out.length);
  for(let i=0;i<bra.n;i++){
    const k=3*i,side=bra.sideIdx[i]?-1:1,old=ref[side],now=body[side];
    pt.fromArray(R,k); const skin=old.at(pt);if(!skin)continue;
    const offset=pt.distanceTo(old.origin)-skin;
    if(offset<-.007 || offset>.025)continue;
    p.fromArray(out,k);const hit=now.at(p);if(!hit)continue;
    const desired=hit+offset-.0025*(1-bra.coverage[bra.sideIdx[i]]), radius=p.distanceTo(now.origin);
    const load=Math.max(0,desired-radius);
    d.subVectors(p,now.origin).multiplyScalar(load/(radius||1));d.toArray(correction,k);
  }
  // Thick hems and decorative knots comprise many closely spaced vertices.
  // Average the load over the nearby physical cloth before seating either layer.
  const cells=new Map(),step=.012,key=(x,y,z)=>(x+64)*128*128+(y+64)*128+z+64;
  for(let i=0;i<bra.n;i++){
    const k=3*i,id=key(Math.floor(R[k]/step),Math.floor(R[k+1]/step),Math.floor(R[k+2]/step));
    if(!cells.has(id))cells.set(id,{x:0,y:0,z:0,w:0});
    const c=cells.get(id),w=bra.area[i];c.w+=w;c.x+=w*correction[k];c.y+=w*correction[k+1];c.z+=w*correction[k+2];
  }
  for(let i=0;i<bra.n;i++){
    const k=3*i,u=R[k]/step,v=R[k+1]/step,t=R[k+2]/step;
    let sum=0;d.set(0,0,0);
    for(let x=Math.floor(u)-2;x<=Math.floor(u)+2;x++)for(let y=Math.floor(v)-2;y<=Math.floor(v)+2;y++)for(let z=Math.floor(t)-2;z<=Math.floor(t)+2;z++){
      const c=cells.get(key(x,y,z));if(!c)continue;
      const w=Math.exp(-((x+.5-u)**2+(y+.5-v)**2+(z+.5-t)**2)*.8);sum+=c.w*w;d.x+=c.x*w;d.y+=c.y*w;d.z+=c.z*w;
    }
    if(sum>0){out[k]+=d.x/sum;out[k+1]+=d.y/sum;out[k+2]+=d.z/sum;}
  }
}

// Anterior intersections of the seated, subdivided textile around the apex.
// Leave uncovered points free, including the skin beyond the edge of a small cup.
export function apexLining(bra,tip) {
  const A=clothStencil(bra),P=applyRows(A,bra.fitS,new Float32Array(3*A.n));
  const thickness=applyRows(A,Float32Array.from({length:bra.n},(_,i)=>bra.thicknessAt(i)),new Float32Array(A.n),1);
  const cell=.012, maps={};
  for(const sd of [1,-1]){
    const [cx,cy,cz]=tip[sd],bins=new Map(),id=(x,y)=>x*32+y;
    for(const f of A.faces)for(let j=1;j+1<f.length;j++){
      const aa=f[0],bb=f[j],cc=f[j+1],a=3*aa,b=3*bb,c=3*cc;
      const x=P[a]-cx,y=P[a+1]-cy,z=P[a+2],ux=P[b]-P[a],uy=P[b+1]-P[a+1],uz=P[b+2]-z;
      const vx=P[c]-P[a],vy=P[c+1]-P[a+1],vz=P[c+2]-z,det=ux*vy-uy*vx;
      if(det<1e-11 || Math.max(z,P[b+2],P[c+2])<cz-.075)continue;
      const xmin=Math.min(x,x+ux,x+vx),xmax=Math.max(x,x+ux,x+vx),ymin=Math.min(y,y+uy,y+vy),ymax=Math.max(y,y+uy,y+vy);
      if(xmin>.09||xmax<-.09||ymin>.09||ymax<-.09)continue;
      const nz=det/Math.hypot(uy*vz-uz*vy,uz*vx-ux*vz,det);
      const clearance=(.00045+(thickness[aa]+thickness[bb]+thickness[cc])/6)/Math.max(.28,nz);
      const face={x,y,z,ux,uy,uz,vx,vy,vz,det,clearance};
      for(let i=Math.floor(xmin/cell);i<=Math.floor(xmax/cell);i++)for(let k=Math.floor(ymin/cell);k<=Math.floor(ymax/cell);k++){
        const key=id(i,k);if(!bins.has(key))bins.set(key,[]);bins.get(key).push(face);
      }
    }
    maps[sd]=(x,y)=>{
      const dx=x-cx,dy=y-cy,candidates=bins.get(id(Math.floor(dx/cell),Math.floor(dy/cell)));
      let top=-Infinity;
      if(candidates)for(const f of candidates){
        const xx=dx-f.x,yy=dy-f.y,s=(xx*f.vy-yy*f.vx)/f.det,t=(f.ux*yy-f.uy*xx)/f.det;
        if(s>=0 && t>=0 && s+t<=1)top=Math.max(top,f.z+s*f.uz+t*f.vz-f.clearance);
      }
      return top;
    };
  }
  return maps;
}
// Index both the reference pattern used for skin correspondence and the final
// seated textile used to measure unobstructed, three-dimensional tissue travel.
export function cupCells(P,faces,cell,accept) {
  const bins=new Map(),grid=x=>Math.floor(x/cell),key=(x,y,z)=>(x+64)*128*128+(y+64)*128+z+64;
  for(const f of faces)for(let j=1;j+1<f.length;j++){
    const v=[f[0],f[j],f[j+1]];
    if(!accept(v))continue;
    const [a,b,c]=v.map(i=>new Vector3().fromArray(P,3*i)),entry={v,tri:new Triangle(a,b,c)};
    for(let x=grid(Math.min(a.x,b.x,c.x));x<=grid(Math.max(a.x,b.x,c.x));x++)
      for(let y=grid(Math.min(a.y,b.y,c.y));y<=grid(Math.max(a.y,b.y,c.y));y++)
        for(let z=grid(Math.min(a.z,b.z,c.z));z<=grid(Math.max(a.z,b.z,c.z));z++){
          const k=key(x,y,z);if(!bins.has(k))bins.set(k,[]);bins.get(k).push(entry);
        }
  }
  return {bins,grid,key};
}

// Stop recovery at the first sewn surface along the proposed direction,
// including the side and underside of a cup.
export function cupTravel(bra) {
  const A=clothStencil(bra),P=applyRows(A,bra.fitS,new Float32Array(3*A.n));
  const {bins,grid,key}=cupCells(P,A.faces,.02,ids=>ids.some(i=>P[3*i+2]>.035));
  const ray=new Ray(),p=new Vector3(),hit=new Vector3(),end=new Vector3();
  return (P,o,dx,dy,dz,max)=>{
    const len=Math.hypot(dx,dy,dz);if(len<1e-6||max<=0)return 0;
    p.fromArray(P,o);ray.origin.copy(p);ray.direction.set(dx/len,dy/len,dz/len);end.copy(p).addScaledVector(ray.direction,max);
    let result=max;
    for(let x=grid(Math.min(p.x,end.x));x<=grid(Math.max(p.x,end.x));x++)for(let y=grid(Math.min(p.y,end.y));y<=grid(Math.max(p.y,end.y));y++)for(let z=grid(Math.min(p.z,end.z));z<=grid(Math.max(p.z,end.z));z++){
      const list=bins.get(key(x,y,z));if(!list)continue;
      for(const {tri:t} of list)if(ray.intersectTriangle(t.a,t.b,t.c,false,hit)){const d=p.distanceTo(hit)-.002;result=Math.min(result,Math.max(0,d));}
    }
    return result;
  };
}
