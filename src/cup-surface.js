// Index breast triangles by viewing direction from the chest wall. A garment
// sample queries only triangles on its own lobe, including the underside.
import { Vector3, Triangle } from '../public/vendor/three-r170/three.module.min.js';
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

// Farthest crossing of the surface along the ray from a lobe's origin through
// a point. Triangles are filed by longitude/latitude cell (1/16 rad) in a
// row-compressed grid; the query tests the triangles of the point's own cell.
const surfaces=new WeakMap(),LON=104,LAT=54;
function breastRays(P,tris,origins) {
  if(surfaces.has(P))return surfaces.get(P);
  const maps={};
  for(const sd of [1,-1]){
    const origin=new Vector3().fromArray(origins[sd]),ox=origin.x,oy=origin.y,oz=origin.z,list=tris[sd],count=list.length/3;
    const lon=(x,z)=>Math.floor((Math.atan2(x-ox,z-oz)+Math.PI)*16);
    const lat=(x,y,z)=>Math.floor((Math.atan2(y-oy,Math.hypot(x-ox,z-oz))+Math.PI/2)*16);
    const T=new Float64Array(9*count),range=new Int32Array(4*count),start=new Uint32Array(LON*LAT+1);
    let m=0;
    for(let i=0;i<list.length;i+=3){
      const a=3*list[i],b=3*list[i+1],c=3*list[i+2];
      const xa=lon(P[a],P[a+2]),xb=lon(P[b],P[b+2]),xc=lon(P[c],P[c+2]),x0=Math.min(xa,xb,xc),x1=Math.max(xa,xb,xc);
      if(x1-x0>50)continue;
      const ya=lat(P[a],P[a+1],P[a+2]),yb=lat(P[b],P[b+1],P[b+2]),yc=lat(P[c],P[c+1],P[c+2]);
      const q=9*m;
      for(let k=0;k<3;k++){T[q+k]=P[a+k];T[q+3+k]=P[b+k]-P[a+k];T[q+6+k]=P[c+k]-P[a+k];}
      range[4*m]=x0;range[4*m+1]=x1;range[4*m+2]=Math.min(ya,yb,yc);range[4*m+3]=Math.max(ya,yb,yc);
      m++;
    }
    const each=(t,visit)=>{for(let u=range[4*t]-1;u<=range[4*t+1]+1;u++)for(let v=range[4*t+2]-1;v<=range[4*t+3]+1;v++)visit((u+1)*LAT+v+1);};
    for(let t=0;t<m;t++)each(t,id=>start[id+1]++);
    for(let id=0;id<LON*LAT;id++)start[id+1]+=start[id];
    const items=new Uint32Array(start[LON*LAT]),fill=start.slice(0,LON*LAT);
    for(let t=0;t<m;t++)each(t,id=>{items[fill[id]++]=t;});
    maps[sd]={origin,at(point){
      const x=point.x,y=point.y,z=point.z,id=(lon(x,z)+1)*LAT+lat(x,y,z)+1;
      const len=Math.hypot(x-ox,y-oy,z-oz);if(!len)return 0;
      const dx=(x-ox)/len,dy=(y-oy)/len,dz=(z-oz)/len;let r=0;
      // Möller–Trumbore, both faces; a crossing behind the origin does not count.
      for(let s=start[id],e=start[id+1];s<e;s++){
        const q=9*items[s],e1x=T[q+3],e1y=T[q+4],e1z=T[q+5],e2x=T[q+6],e2y=T[q+7],e2z=T[q+8];
        const hx=dy*e2z-dz*e2y,hy=dz*e2x-dx*e2z,hz=dx*e2y-dy*e2x,det=e1x*hx+e1y*hy+e1z*hz;
        if(det===0)continue;
        const f=1/det,sx=ox-T[q],sy=oy-T[q+1],sz=oz-T[q+2],u=f*(sx*hx+sy*hy+sz*hz);
        if(u<0||u>1)continue;
        const qx=sy*e1z-sz*e1y,qy=sz*e1x-sx*e1z,qz=sx*e1y-sy*e1x,v=f*(dx*qx+dy*qy+dz*qz);
        if(v<0||u+v>1)continue;
        const t=f*(e2x*qx+e2y*qy+e2z*qz);
        if(t>=0&&t>r)r=t;
      }
      return r;
    }};
  }
  surfaces.set(P,maps);return maps;
}
// Everything in drapeCup that depends only on the garment pattern and its
// reference body: the seated offset of each sample, and the averaging stencil.
const drapes=new WeakMap();
function drapeStencil(bra,ref) {
  const cached=drapes.get(bra);
  if(cached && cached.ref===ref && cached.R===bra.pattern)return cached;
  const R=bra.pattern,pt=new Vector3(),offsets=new Float64Array(bra.n),seated=new Uint8Array(bra.n);
  for(let i=0;i<bra.n;i++){
    const k=3*i,old=ref[bra.sideIdx[i]?-1:1];
    pt.fromArray(R,k); const skin=old.at(pt);if(!skin)continue;
    const offset=pt.distanceTo(old.origin)-skin;
    if(offset<-.007 || offset>.025)continue;
    offsets[i]=offset;seated[i]=1;
  }
  const ids=new Map(),cellOf=new Uint32Array(bra.n),step=.012,key=(x,y,z)=>(x+64)*128*128+(y+64)*128+z+64;
  for(let i=0;i<bra.n;i++){
    const k=3*i,id=key(Math.floor(R[k]/step),Math.floor(R[k+1]/step),Math.floor(R[k+2]/step));
    if(!ids.has(id))ids.set(id,ids.size);
    cellOf[i]=ids.get(id);
  }
  const start=new Uint32Array(bra.n+1),cell=[],weight=[];
  for(let i=0;i<bra.n;i++){
    const k=3*i,u=R[k]/step,v=R[k+1]/step,t=R[k+2]/step;
    for(let x=Math.floor(u)-2;x<=Math.floor(u)+2;x++)for(let y=Math.floor(v)-2;y<=Math.floor(v)+2;y++)for(let z=Math.floor(t)-2;z<=Math.floor(t)+2;z++){
      const c=ids.get(key(x,y,z));if(c===undefined)continue;
      cell.push(c);weight.push(Math.exp(-((x+.5-u)**2+(y+.5-v)**2+(z+.5-t)**2)*.8));
    }
    start[i+1]=cell.length;
  }
  const stencil={ref,R,offsets,seated,cells:ids.size,cellOf,start,cell:Uint32Array.from(cell),weight:Float64Array.from(weight)};
  drapes.set(bra,stencil);return stencil;
}
export function drapeCup(bra,shape,out) {
  if(Math.min(...bra.coverage)>.998)return;
  const {tris,origin}=bra.sizingSim;
  const ref=breastRays(bra.reference.shape.p1,tris,bra.reference.origin),body=breastRays(shape.p1,tris,origin);
  const S=drapeStencil(bra,ref);
  const p=new Vector3(),d=new Vector3(),correction=new Float32Array(out.length);
  for(let i=0;i<bra.n;i++){
    if(!S.seated[i])continue;
    const offset=S.offsets[i];
    const k=3*i,now=body[bra.sideIdx[i]?-1:1];
    p.fromArray(out,k);const hit=now.at(p);if(!hit)continue;
    const desired=hit+offset-.0025*(1-bra.coverage[bra.sideIdx[i]]), radius=p.distanceTo(now.origin);
    const load=Math.max(0,desired-radius);
    d.subVectors(p,now.origin).multiplyScalar(load/(radius||1));d.toArray(correction,k);
  }
  // Thick hems and decorative knots comprise many closely spaced vertices.
  // Average the load over the nearby physical cloth before seating either layer.
  const C=new Float64Array(4*S.cells);
  for(let i=0;i<bra.n;i++){
    const k=3*i,c=4*S.cellOf[i],w=bra.area[i];C[c+3]+=w;C[c]+=w*correction[k];C[c+1]+=w*correction[k+1];C[c+2]+=w*correction[k+2];
  }
  for(let i=0;i<bra.n;i++){
    const k=3*i;let sum=0,x=0,y=0,z=0;
    for(let q=S.start[i];q<S.start[i+1];q++){
      const c=4*S.cell[q],w=S.weight[q];sum+=C[c+3]*w;x+=C[c]*w;y+=C[c+1]*w;z+=C[c+2]*w;
    }
    if(sum>0){out[k]+=x/sum;out[k+1]+=y/sum;out[k+2]+=z/sum;}
  }
}

// Anterior intersections of the seated, subdivided textile around the apex.
// Leave uncovered points free, including the skin beyond the edge of a small cup.
const textileThickness=new WeakMap();
// The query is the highest covering face, less its clearance. Faces are filed in
// coarse bins keyed x*32+y; neighbouring keys can alias. A finer grid only finds
// candidates: a face counts only if the coarse bin of the query holds it too.
export function apexLining(bra,tip,P=clothSurface(bra)) {
  const A=clothStencil(bra);
  let thickness=textileThickness.get(bra);
  if(!thickness||thickness.length!==A.n){
    thickness=applyRows(A,Float32Array.from({length:bra.n},(_,i)=>bra.thicknessAt(i)),new Float32Array(A.n),1);
    textileThickness.set(bra,thickness);
  }
  const cell=.012, fine=.0015, slack=1e-6, maps={};
  let triangles=0;for(const f of A.faces)triangles+=f.length-2;
  for(const sd of [1,-1]){
    const [cx,cy,cz]=tip[sd],F=new Float64Array(11*triangles),box=new Int32Array(4*triangles),near=new Float64Array(4*triangles);
    let m=0,gx0=Infinity,gx1=-Infinity,gy0=Infinity,gy1=-Infinity;
    for(const f of A.faces)for(let j=1;j+1<f.length;j++){
      const aa=f[0],bb=f[j],cc=f[j+1],a=3*aa,b=3*bb,c=3*cc;
      const x=P[a]-cx,y=P[a+1]-cy,z=P[a+2],ux=P[b]-P[a],uy=P[b+1]-P[a+1],uz=P[b+2]-z;
      const vx=P[c]-P[a],vy=P[c+1]-P[a+1],vz=P[c+2]-z,det=ux*vy-uy*vx;
      if(det<1e-11 || Math.max(z,P[b+2],P[c+2])<cz-.075)continue;
      const xmin=Math.min(x,x+ux,x+vx),xmax=Math.max(x,x+ux,x+vx),ymin=Math.min(y,y+uy,y+vy),ymax=Math.max(y,y+uy,y+vy);
      if(xmin>.09||xmax<-.09||ymin>.09||ymax<-.09)continue;
      // A bound that is not a number files the face in no coarse bin either.
      if(Number.isNaN(xmin+xmax+ymin+ymax))continue;
      const nz=det/Math.hypot(uy*vz-uz*vy,uz*vx-ux*vz,det);
      const clearance=(.00045+(thickness[aa]+thickness[bb]+thickness[cc])/6)/Math.max(.28,nz);
      const o=11*m;F[o]=x;F[o+1]=y;F[o+2]=z;F[o+3]=ux;F[o+4]=uy;F[o+5]=uz;F[o+6]=vx;F[o+7]=vy;F[o+8]=vz;F[o+9]=det;F[o+10]=clearance;
      box[4*m]=Math.floor(xmin/cell);box[4*m+1]=Math.floor(xmax/cell);box[4*m+2]=Math.floor(ymin/cell);box[4*m+3]=Math.floor(ymax/cell);
      near[4*m]=xmin;near[4*m+1]=xmax;near[4*m+2]=ymin;near[4*m+3]=ymax;
      gx0=Math.min(gx0,xmin);gx1=Math.max(gx1,xmax);gy0=Math.min(gy0,ymin);gy1=Math.max(gy1,ymax);
      m++;
    }
    // Candidate grid. Bounds grow by far more than the rounding of a passing
    // barycentric test (det >= 1e-11 over a few centimetres), so none is missed.
    const i0=m?Math.floor((gx0-slack)/fine):0, j0=m?Math.floor((gy0-slack)/fine):0;
    const w=m?Math.floor((gx1+slack)/fine)+1-i0:0, h=m?Math.floor((gy1+slack)/fine)+1-j0:0;
    const start=new Uint32Array(w*h+1);
    const range=new Int32Array(4*m);
    for(let f=0;f<m;f++){
      const x0=range[4*f]=Math.floor((near[4*f]-slack)/fine)-i0,x1=range[4*f+1]=Math.floor((near[4*f+1]+slack)/fine)-i0;
      const y0=range[4*f+2]=Math.floor((near[4*f+2]-slack)/fine)-j0,y1=range[4*f+3]=Math.floor((near[4*f+3]+slack)/fine)-j0;
      for(let y=y0;y<=y1;y++)for(let x=x0;x<=x1;x++)start[y*w+x+1]++;
    }
    for(let q=0;q<w*h;q++)start[q+1]+=start[q];
    const list=new Uint32Array(start[w*h]),fill=start.slice(0,w*h);
    for(let f=0;f<m;f++)for(let y=range[4*f+2];y<=range[4*f+3];y++)for(let x=range[4*f];x<=range[4*f+1];x++)list[fill[y*w+x]++]=f;
    maps[sd]=(x,y)=>{
      const dx=x-cx,dy=y-cy,gi=Math.floor(dx/fine)-i0,gj=Math.floor(dy/fine)-j0;
      let top=-Infinity;
      if(gi<0||gj<0||gi>=w||gj>=h)return top;
      const key=Math.floor(dx/cell)*32+Math.floor(dy/cell),q=gj*w+gi;
      for(let r=start[q];r<start[q+1];r++){
        const f=list[r],o=11*f,xx=dx-F[o],yy=dy-F[o+1],s=(xx*F[o+7]-yy*F[o+6])/F[o+9],t=(F[o+3]*yy-F[o+4]*xx)/F[o+9];
        if(!(s>=0 && t>=0 && s+t<=1))continue;
        let filed=false;
        for(let i=box[4*f];i<=box[4*f+1]&&!filed;i++){const k=key-32*i;filed=k>=box[4*f+2]&&k<=box[4*f+3];}
        if(filed)top=Math.max(top,F[o+2]+s*F[o+5]+t*F[o+8]-F[o+10]);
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

// The seated textile at the subdivided display resolution. Callers that need it
// more than once for the same fitted cloth pass it on instead of recomputing it.
export function clothSurface(bra) {
  const A=clothStencil(bra);
  return applyRows(A,bra.fitS,new Float32Array(3*A.n));
}

// Stop recovery at the first sewn surface along the proposed direction,
// including the side and underside of a cup. Returns the free distance less
// a 2 mm clearance, at most max. The query walks only the grid cells that the
// segment crosses and tests each filed triangle once.
// Each fit builds one query and uses it before the next fit of the same
// garment, so the grid storage is kept per garment and reused.
const travelStore=new WeakMap();
const grown=(store,key,Type,length)=>store[key]?.length>=length ? store[key] : (store[key]=new Type(Math.ceil(1.25*length)));
// within, when given, is [minX,minY,minZ,maxX,maxY,maxZ]: every queried segment
// lies inside it, so cloth outside it is never filed.
export function cupTravel(bra,P=clothSurface(bra),within=null) {
  const A=clothStencil(bra),cell=.005,inv=1/cell;
  let count=0;for(const f of A.faces)count+=f.length-2;
  let store=travelStore.get(bra);if(!store)travelStore.set(bra,store={});
  // Triangles in front of the ribs: origin and two edges, plus their cell range.
  const T=grown(store,'T',Float64Array,9*count),box=grown(store,'box',Int32Array,6*count),lo=[Infinity,Infinity,Infinity],hi=[-Infinity,-Infinity,-Infinity];
  let m=0,list,fill;
  for(const f of A.faces)for(let j=1;j+1<f.length;j++){
    const a=3*f[0],b=3*f[j],c=3*f[j+1];
    if(!(P[a+2]>.035 || P[b+2]>.035 || P[c+2]>.035))continue;
    if(within && (Math.max(P[a],P[b],P[c])<within[0] || Math.min(P[a],P[b],P[c])>within[3] ||
      Math.max(P[a+1],P[b+1],P[c+1])<within[1] || Math.min(P[a+1],P[b+1],P[c+1])>within[4] ||
      Math.max(P[a+2],P[b+2],P[c+2])<within[2] || Math.min(P[a+2],P[b+2],P[c+2])>within[5]))continue;
    const q=9*m;
    for(let k=0;k<3;k++){
      T[q+k]=P[a+k];T[q+3+k]=P[b+k]-P[a+k];T[q+6+k]=P[c+k]-P[a+k];
      const l=Math.floor(Math.min(P[a+k],P[b+k],P[c+k])*inv),h=Math.floor(Math.max(P[a+k],P[b+k],P[c+k])*inv);
      box[6*m+2*k]=l;box[6*m+2*k+1]=h;if(l<lo[k])lo[k]=l;if(h>hi[k])hi[k]=h;
    }
    m++;
  }
  // File the triangles in a dense grid over their bounds, stored row-compressed.
  const nx=m?hi[0]-lo[0]+1:0,ny=m?hi[1]-lo[1]+1:0,nz=m?hi[2]-lo[2]+1:0,cells=nx*ny*nz,start=grown(store,'start',Uint32Array,cells+1).fill(0,0,cells+1);
  for(let pass=0;pass<2;pass++){
    for(let t=0;t<m;t++){
      const q=6*t;
      for(let x=box[q]-lo[0];x<=box[q+1]-lo[0];x++)for(let y=box[q+2]-lo[1];y<=box[q+3]-lo[1];y++)for(let z=box[q+4]-lo[2];z<=box[q+5]-lo[2];z++){
        const c=(x*ny+y)*nz+z;
        if(pass)list[fill[c]++]=t;else start[c+1]++;
      }
    }
    if(!pass){for(let c=0;c<cells;c++)start[c+1]+=start[c];list=grown(store,'list',Uint32Array,start[cells]);fill=grown(store,'fill',Uint32Array,cells);fill.set(start.subarray(0,cells));}
  }
  const seen=grown(store,'seen',Uint32Array,m);store.query??=0;
  return (Q,o,dx,dy,dz,max)=>{
    const len=Math.hypot(dx,dy,dz);if(len<1e-6||max<=0)return 0;
    const ux=dx/len,uy=dy/len,uz=dz/len,px=Q[o],py=Q[o+1],pz=Q[o+2],end=max+.002;
    let result=max;const query=++store.query;
    // Amanatides–Woo traversal of the cells along [0, end].
    let x=Math.floor(px*inv),y=Math.floor(py*inv),z=Math.floor(pz*inv);
    const sx=ux>0?1:-1,sy=uy>0?1:-1,sz=uz>0?1:-1;
    const ex=ux?Math.abs(cell/ux):Infinity,ey=uy?Math.abs(cell/uy):Infinity,ez=uz?Math.abs(cell/uz):Infinity;
    let tx=ux?((x+(ux>0))*cell-px)/ux:Infinity,ty=uy?((y+(uy>0))*cell-py)/uy:Infinity,tz=uz?((z+(uz>0))*cell-pz)/uz:Infinity;
    for(;;){
      const gx=x-lo[0],gy=y-lo[1],gz=z-lo[2];
      if(gx>=0&&gy>=0&&gz>=0&&gx<nx&&gy<ny&&gz<nz)for(let r=start[(gx*ny+gy)*nz+gz],e=start[(gx*ny+gy)*nz+gz+1];r<e;r++){
        const t=list[r];
        if(seen[t]===query)continue;seen[t]=query;
        // Möller–Trumbore, both faces; a hit behind the origin does not count.
        const q=9*t,e1x=T[q+3],e1y=T[q+4],e1z=T[q+5],e2x=T[q+6],e2y=T[q+7],e2z=T[q+8];
        const hx=uy*e2z-uz*e2y,hy=uz*e2x-ux*e2z,hz=ux*e2y-uy*e2x,det=e1x*hx+e1y*hy+e1z*hz;
        if(det===0)continue;
        const f=1/det,ox=px-T[q],oy=py-T[q+1],oz=pz-T[q+2],u=f*(ox*hx+oy*hy+oz*hz);
        if(u<0||u>1)continue;
        const qx=oy*e1z-oz*e1y,qy=oz*e1x-ox*e1z,qz=ox*e1y-oy*e1x,v=f*(ux*qx+uy*qy+uz*qz);
        if(v<0||u+v>1)continue;
        const s=f*(e2x*qx+e2y*qy+e2z*qz);
        if(s>=0)result=Math.min(result,Math.max(0,s-.002));
      }
      const next=Math.min(tx,ty,tz);
      // Nothing beyond the next boundary can lower the result any further.
      if(next>end || next>result+.002)return result;
      if(next===tx){x+=sx;tx+=ex;}else if(next===ty){y+=sy;ty+=ey;}else{z+=sz;tz+=ez;}
    }
  };
}
