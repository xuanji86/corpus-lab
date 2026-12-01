// Geometric checks of a posed body surface (any subdivision level, metres).
//   mirrorError(P, count)               worst distance between one of the first `count` vertices and its mirror partner
//   intrusion(P, faces, isA, isB)       deepest point of surface A behind surface B, and their closest approach
//   forearmEdges(faces, share, X)       the edges of the forearms and hands, per side
//   stretch(P, R, edges)                how far a pose stretches and squeezes those edges against the rest R
// Intrusion uses the true closest point on B's triangles and the sign of that face's normal,
// so it measures how far skin passes through skin (e.g. thigh into thigh, arm into chest).

// How far a pose may stretch or squeeze the skin of a forearm and hand (an edge's length against the hanging arm's).
// A forearm's rotation spread along it stays well inside; one taken at the wrist, a wrist bent beyond a few tens of
// degrees, or a hand bent to reach the body balloons the wrist and collapses it on the other side (seen at 1.3 to 4.3
// and .09 to .4). tools/body-pose.mjs: JOINT_LIMITS keeps the forearm and the wrist inside it.
export const SKIN=[.6,1.25];
// Every edge of `faces` whose two ends turn wholly with the forearm (share > .9), as vertex pairs per side
// ({1: left, -1: right}, by the sign of x in the rest positions X).
export function forearmEdges(faces, share, X) {
  const edges={1:[],[-1]:[]}, seen=new Set();
  for(const f of faces)for(let k=0;k<f.length;k++){
    const a=f[k],b=f[(k+1)%f.length],key=a<b?a+'/'+b:b+'/'+a;
    if(share[a]>.9&&share[b]>.9&&!seen.has(key)){seen.add(key);edges[X[3*a]>0?1:-1].push(a,b);}
  }
  return edges;
}
// The shortest and the longest of `edges` (vertex pairs) in P against their length in R: {lo, hi, loAt, hiAt},
// the last two the offset of that edge's pair in `edges`. Edges under .1 mm at rest are left out.
export function stretch(P, R, edges) {
  const len=(X,a,b)=>Math.hypot(X[3*a]-X[3*b],X[3*a+1]-X[3*b+1],X[3*a+2]-X[3*b+2]);
  let lo=1,hi=1,loAt=-1,hiAt=-1;
  for(let k=0;k<edges.length;k+=2){
    const l=len(R,edges[k],edges[k+1]);if(l<=1e-4)continue;
    const r=len(P,edges[k],edges[k+1])/l;
    if(r<lo){lo=r;loAt=k;} if(r>hi){hi=r;hiAt=k;}
  }
  return {lo,hi,loAt,hiAt};
}

export function mirrorError(P, count=P.length/3) {
  const n=P.length/3, cell=.004, grid=new Map(), key=(x,y,z)=>Math.round(x/cell)+','+Math.round(y/cell)+','+Math.round(z/cell);
  for(let i=0;i<n;i++){const k=key(P[3*i],P[3*i+1],P[3*i+2]);if(!grid.has(k))grid.set(k,[]);grid.get(k).push(i);}
  let worst=0,at=-1;
  for(let i=0;i<count;i++){
    const x=-P[3*i],y=P[3*i+1],z=P[3*i+2],cx=Math.round(x/cell),cy=Math.round(y/cell),cz=Math.round(z/cell);
    let best=Infinity;
    for(let a=-1;a<=1;a++)for(let b=-1;b<=1;b++)for(let c=-1;c<=1;c++)for(const j of grid.get((cx+a)+','+(cy+b)+','+(cz+c))??[])
      best=Math.min(best,(P[3*j]-x)**2+(P[3*j+1]-y)**2+(P[3*j+2]-z)**2);
    best=Math.sqrt(best);
    if(best>worst){worst=best;at=i;}
  }
  return {worst,at};
}

function closestOnTriangle(p,a,b,c,out) { // Ericson, Real-Time Collision Detection 5.1.5
  const ab=[b[0]-a[0],b[1]-a[1],b[2]-a[2]],ac=[c[0]-a[0],c[1]-a[1],c[2]-a[2]],ap=[p[0]-a[0],p[1]-a[1],p[2]-a[2]];
  const dot=(u,v)=>u[0]*v[0]+u[1]*v[1]+u[2]*v[2], set=(u,s,v,t)=>{for(let k=0;k<3;k++)out[k]=a[k]+s*u[k]+t*v[k];};
  const d1=dot(ab,ap),d2=dot(ac,ap);if(d1<=0&&d2<=0)return set(ab,0,ac,0);
  const bp=[p[0]-b[0],p[1]-b[1],p[2]-b[2]],d3=dot(ab,bp),d4=dot(ac,bp);if(d3>=0&&d4<=d3)return set(ab,1,ac,0);
  const vc=d1*d4-d3*d2;if(vc<=0&&d1>=0&&d3<=0)return set(ab,d1/(d1-d3),ac,0);
  const cp=[p[0]-c[0],p[1]-c[1],p[2]-c[2]],d5=dot(ab,cp),d6=dot(ac,cp);if(d6>=0&&d5<=d6)return set(ab,0,ac,1);
  const vb=d5*d2-d1*d6;if(vb<=0&&d2>=0&&d6<=0)return set(ab,0,ac,d2/(d2-d6));
  const va=d3*d6-d5*d4;
  if(va<=0&&d4-d3>=0&&d5-d6>=0){const w=(d4-d3)/((d4-d3)+(d5-d6));for(let k=0;k<3;k++)out[k]=b[k]+w*(c[k]-b[k]);return;}
  const den=1/(va+vb+vc);return set(ab,vb*den,ac,vc*den);
}

export function intrusion(P, faces, isA, isB, reach=.03) {
  let depth=0,deepest=-1,gap=Infinity,nearest=-1;
  nearestOnSurface(P,faces,isA,isB,reach,(i,dist,sign)=>{
    if(sign<0 && dist>depth){depth=dist;deepest=i;}
    if(sign>=0 && dist<gap){gap=dist;nearest=i;}
  });
  return {depth,deepest,gap,nearest};
}

// For every vertex of A within `reach` of surface B: visit(i, distance, side, normal), where
// side < 0 means the vertex lies behind B (inside it) and normal is B's face normal there.
// isA(i), isB(i): vertex membership. A face belongs to B when all its corners do.
export function nearestOnSurface(P, faces, isA, isB, reach, visit) {
  const cell=reach, grid=new Map(), tris=[];
  const at=i=>[P[3*i],P[3*i+1],P[3*i+2]];
  for(const f of faces){
    if(!f.every(isB))continue;
    for(let k=1;k+1<f.length;k++){
      const t=[at(f[0]),at(f[k]),at(f[k+1])];
      const u=t[1].map((x,j)=>x-t[0][j]),v=t[2].map((x,j)=>x-t[0][j]);
      const n=[u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0]],l=Math.hypot(...n);if(l<1e-14)continue;
      t.push(n.map(x=>x/l));const id=tris.push(t)-1;
      const lo=[0,1,2].map(j=>Math.floor(Math.min(t[0][j],t[1][j],t[2][j])/cell)),hi=[0,1,2].map(j=>Math.floor(Math.max(t[0][j],t[1][j],t[2][j])/cell));
      for(let x=lo[0];x<=hi[0];x++)for(let y=lo[1];y<=hi[1];y++)for(let z=lo[2];z<=hi[2];z++){const key=x+','+y+','+z;if(!grid.has(key))grid.set(key,[]);grid.get(key).push(id);}
    }
  }
  const q=[0,0,0];
  for(let i=0;i<P.length/3;i++){
    if(!isA(i))continue;
    const p=at(i),c=p.map(x=>Math.floor(x/cell));
    let best=Infinity,sign=0,normal=null;const seen=new Set();
    for(let a=-1;a<=1;a++)for(let b=-1;b<=1;b++)for(let d=-1;d<=1;d++)for(const id of grid.get((c[0]+a)+','+(c[1]+b)+','+(c[2]+d))??[]){
      if(seen.has(id))continue;seen.add(id);
      const t=tris[id];closestOnTriangle(p,t[0],t[1],t[2],q);
      const dd=(p[0]-q[0])**2+(p[1]-q[1])**2+(p[2]-q[2])**2;
      if(dd<best){best=dd;sign=(p[0]-q[0])*t[3][0]+(p[1]-q[1])*t[3][1]+(p[2]-q[2])*t[3][2];normal=t[3];}
    }
    if(best<=reach*reach)visit(i,Math.sqrt(best),sign,normal);
  }
}
