// Geometric checks of a posed body surface (any subdivision level, metres).
//   mirrorError(P, count)               worst distance between one of the first `count` vertices and its mirror partner
//   intrusion(P, faces, isA, isB)       deepest point of surface A behind surface B, and their closest approach
//   forearmEdges(faces, share, X)       the edges of the forearms and hands, per side
//   stretch(P, R, edges)                how far a pose stretches and squeezes those edges against the rest R
import { nearestOnSurface } from '../src/surface.js';
export { nearestOnSurface };
// Intrusion uses the true closest point on B's triangles (src/surface.js) and the sign of that face's normal,
// so it measures how far skin passes through skin (e.g. thigh into thigh, arm into chest).

// How far a pose may stretch or squeeze the skin of a forearm and hand (an edge's length against the hanging arm's).
// A forearm's rotation spread along it stays well inside; one taken at the wrist, a wrist bent beyond a few tens of
// degrees, or a hand bent to reach the body balloons the wrist and collapses it on the other side (seen at 1.3 to 4.3
// and .09 to .4). src/pose.js: JOINT_LIMITS keeps the forearm and the wrist inside it.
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

export function intrusion(P, faces, isA, isB, reach=.03) {
  let depth=0,deepest=-1,gap=Infinity,nearest=-1;
  nearestOnSurface(P,faces,isA,isB,reach,(i,dist,sign)=>{
    if(sign<0 && dist>depth){depth=dist;deepest=i;}
    if(sign>=0 && dist<gap){gap=dist;nearest=i;}
  });
  return {depth,deepest,gap,nearest};
}

