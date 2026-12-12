import {StockingRuns} from './stocking-runs.js';
import * as THREE from 'three';
import {catmullClark,applyRows} from './subdiv.js';
import {accumulateNormals,closestSkinVertex,fitWornGarment,hiddenSkin,reach,restOf} from './human.js';
import {applyStrainShader,measureStrain,patchShader} from './strain.js';
import {getLegCollider} from './bra.js';
import {FINISH,textile} from './braView.js';
import {splitBriefSeams,refinedSeams} from './legwear-tear.js';
import {HosieryPressure,BriefPressure,releasePressure} from './hosiery-pressure.js';
import {makeHosieryMaterial,knitScale,restretch,DENIER} from './hosiery-material.js';
import {fabricShader,fabricDefines} from './fabric-detail.js';

const LOOP=[.001,.0008]; // metres per wale and per course of the briefs' jersey

const loader=new THREE.TextureLoader(), maps=new Map();
function texture(path,color=false) {
  if(!maps.has(path)){
    const tex=loader.load(path);if(color)tex.colorSpace=THREE.SRGBColorSpace;tex.anisotropy=8;maps.set(path,tex);
  }
  return maps.get(path);
}
function strongestParents(S,parent) {
  return Uint32Array.from({length:S.n},(_,i)=>{
    let best=S.rowStart[i];
    for(let j=best+1;j<S.rowStart[i+1];j++)if(S.w[j]>S.w[best])best=j;
    return parent[S.col[best]];
  });
}

// Start the fitted pattern from the skin vertex that is actually nearest. A greedy
// walk from the binding vertex can stop on the far side of a fold (the vulva, the
// groin crease) and leave fabric under the skin there. Later walks start from these.
// Of skin vertices as near as makes no difference (within TIE, m), the lowest: fabric on the mirror plane is as near
// to one side's skin as to the other's, and fitted again to the body as it stood (fitPattern: the same body, to a few
// micrometres) it must keep its side. A leg posed, the two sides lie centimetres apart there, and fabric that
// changed sides would jump that far when a led leg is let go (tools/check-leg-drag-page.mjs).
const TIE=5e-5;
function nearestSeeds(H,skin,P,seeds) {
  const cell=.01,grid=new Map(),key=(x,y,z)=>(Math.floor(x/cell)*4096+Math.floor(y/cell))*4096+Math.floor(z/cell);
  const lo=[Infinity,Infinity,Infinity],hi=[-Infinity,-Infinity,-Infinity];
  for(let i=0;i<P.length;i++){const k=i%3;lo[k]=Math.min(lo[k],P[i]);hi[k]=Math.max(hi[k],P[i]);}
  const {start}=H.vf3,hid=hiddenSkin.get(skin);
  for(let v=0;v<skin.length/3;v++){
    if(start[v]===start[v+1]||hid&&hid[v])continue; // a retired garment anchor inside the pelvis, not surface; skin hidden between the closed labia
    const x=skin[3*v],y=skin[3*v+1],z=skin[3*v+2];
    if(x<lo[0]-cell||x>hi[0]+cell||y<lo[1]-cell||y>hi[1]+cell||z<lo[2]-cell||z>hi[2]+cell)continue;
    const k=key(x,y,z);let list=grid.get(k);if(!list)grid.set(k,list=[]);list.push(v);
  }
  for(let i=0;i<seeds.length;i++){
    const x=P[3*i],y=P[3*i+1],z=P[3*i+2],cx=Math.floor(x/cell),cy=Math.floor(y/cell),cz=Math.floor(z/cell);
    let best=Infinity,nearest=-1;
    for(let a=-1;a<=1;a++)for(let b=-1;b<=1;b++)for(let c=-1;c<=1;c++)for(const v of grid.get(((cx+a)*4096+cy+b)*4096+cz+c)??[]){
      const d=Math.hypot(x-skin[3*v],y-skin[3*v+1],z-skin[3*v+2]);
      if(d<best-TIE||d<=best+TIE&&v<nearest){best=Math.min(best,d);nearest=v;}
    }
    if(nearest>=0)seeds[i]=nearest;
  }
}

// Which side of the body each fabric vertex lies on, and how far below its top edge, are read in the natural stance
// (human.js: restOf): its x (c 0) or y (c 1) moved by as much as the skin under it (seed, level 3) moves between the
// stances. The coordinate of P itself in the natural stance.
function naturalX(H,P,seeds,c=0) {
  const X=new Float32Array(seeds.length),N=restOf(H).base3,S=H.base3;
  for(let i=0;i<seeds.length;i++){const j=3*seeds[i]+c;X[i]=P[3*i+c]+(N[j]-S[j]);}
  return X;
}

// Cross sections of the actual leg/hips. A sliding cuff follows these measured
// circumferences; a free pull never changes the wearer's fitted coordinates.
class BodySections {
  constructor(layer,side,top) {
    this.side=side;this.top=top;this.leg=Boolean(side);
    const mark=layer.H.landmarks, limb=side>0?'left':'right';
    this.hip=mark[limb+'Hip'].position;this.knee=mark[limb+'Knee'].position;this.ankle=mark[limb+'Ankle'].position;
    // The named pelvis marker is on the sacrum. The two hip joint centres
    // bracket an interior origin for waist contours, including the back.
    this.pelvis=mark.leftHip.position.map((v,i)=>(v+mark.rightHip.position[i])*.5);
    this.maxDrop=this.leg?Math.min(.30,(top-this.knee[1])+.067):layer.pantyhose?.095:.055;
    this.low=top-(this.leg?.13+2*this.maxDrop:.065+1.9*this.maxDrop);
    this.rows=Math.ceil((top+.015-this.low)/.004)+1;this.step=(top+.015-this.low)/(this.rows-1);
    this.bins=96;this.radius=new Float32Array(this.bins*this.rows).fill(Infinity);
    this.slip=new Float32Array(this.bins);
    const P=layer.skin,X=restOf(layer.H).base3,center=new THREE.Vector2(),tau=2*Math.PI;
    const cos=Array.from({length:this.bins},(_,i)=>Math.cos(tau*i/this.bins)),sin=cos.map((_,i)=>Math.sin(tau*i/this.bins));
    const add=(row,ax,az,bx,bz)=>{
      let a=Math.atan2(az,ax),span=Math.atan2(bz,bx)-a;
      if(span>Math.PI)span-=tau;if(span< -Math.PI)span+=tau;
      const first=Math.floor(Math.min(a,a+span)*this.bins/tau)-1,last=Math.ceil(Math.max(a,a+span)*this.bins/tau)+1;
      const sx=bx-ax,sz=bz-az;
      for(let i=first;i<=last;i++){
        const k=(i%this.bins+this.bins)%this.bins,den=cos[k]*sz-sin[k]*sx;
        if(Math.abs(den)<1e-10)continue;
        const t=(ax*sz-az*sx)/den,u=(ax*sin[k]-az*cos[k])/den;
        if(t>.014 && u>=-1e-7 && u<=1+1e-7)this.radius[row*this.bins+k]=Math.min(this.radius[row*this.bins+k],t);
      }
    };
    for(const face of layer.H.faces3){
      const a=3*face[0];
      for(let k=1;k<face.length-1;k++){
        const b=3*face[k],c=3*face[k+1];
        if(side && side*(X[a]+X[b]+X[c])<0)continue;
        const lo=Math.max(0,Math.ceil((Math.min(P[a+1],P[b+1],P[c+1])-this.low)/this.step));
        const hi=Math.min(this.rows-1,Math.floor((Math.max(P[a+1],P[b+1],P[c+1])-this.low)/this.step));
        for(let row=lo;row<=hi;row++){
          const y=this.low+this.step*row;this.center(y,center);let xx,zz;
          for(const [i,j] of [[a,b],[b,c],[c,a]]) {
            if((P[i+1]<=y)===(P[j+1]<=y))continue;
            const t=(y-P[i+1])/(P[j+1]-P[i+1]),x=P[i]+t*(P[j]-P[i])-center.x,z=P[i+2]+t*(P[j+2]-P[i+2])-center.y;
            if(xx===undefined){xx=x;zz=z;}else {add(row,xx,zz,x,z);break;}
          }
        }
      }
    }
    // Exact slices through coincident vertices can omit a ray at the seam.
    const copy=this.radius.slice();
    for(let k=0;k<this.radius.length;k++)if(!Number.isFinite(copy[k])){
      const row=Math.floor(k/this.bins),col=k%this.bins;
      for(let d=1;d<=this.bins;d++){
        const near=[copy[row*this.bins+(col+d)%this.bins],copy[row*this.bins+(col-d+this.bins)%this.bins],
          copy[Math.min(this.rows-1,row+d)*this.bins+col],copy[Math.max(0,row-d)*this.bins+col]].find(Number.isFinite);
        if(near!==undefined){this.radius[k]=near;break;}
      }
    }
    this.coarse=this.coordinates(layer.worn,layer.wornX,layer.below);this.fine=this.coordinates(layer.fineWorn,layer.fineWornX,layer.fineBelow);
  }
  center(y,out) {
    if(!this.side)return out.set(this.pelvis[0],this.pelvis[2]);
    const a=y>=this.knee[1]?this.knee:this.ankle,b=y>=this.knee[1]?this.hip:this.knee;
    const t=(y-a[1])/(b[1]-a[1]);return out.set(a[0]+t*(b[0]-a[0]),a[2]+t*(b[2]-a[2]));
  }
  sample(y,k,frac) {
    const row=THREE.MathUtils.clamp((y-this.low)/this.step,0,this.rows-1.0001),i=Math.floor(row)*this.bins+k,n=(k+1)%this.bins-k,t=row-Math.floor(row);
    return (1-t)*(this.radius[i]*(1-frac)+this.radius[i+n]*frac)+t*(this.radius[i+this.bins]*(1-frac)+this.radius[i+this.bins+n]*frac);
  }
  coordinates(P,X,B) {
    const info=[],center=new THREE.Vector2(),tau=2*Math.PI;
    for(let i=0;i<P.length;i+=3){
      const y=P[i+1];if(y<this.low || this.side*X[i/3]<0)continue;
      this.center(y,center);const x=P[i]-center.x,z=P[i+2]-center.y,r=Math.hypot(x,z);if(r<.005)continue;
      const u=((Math.atan2(z,x)/tau+1)%1)*this.bins,k=Math.floor(u),f=u-k;
      const surface=this.sample(y,k,f);if(!Number.isFinite(surface))continue;
      info.push({o:i,y,r,x:x/r,z:z/r,k,f,surface,below:B[i/3]});
    }
    return info;
  }
  move(data,canonical,out,pos,prev,grabStart) {
    const center=this.tmp ??= new THREE.Vector2();
    for(const q of data){
      const o=q.o, drop=this.slip[q.k]*(1-q.f)+this.slip[(q.k+1)%this.bins]*q.f;
      const dist=q.below,zone=(this.leg?.095:.045)+1.9*drop; // below the top edge (a stance can tilt it)
      const t=THREE.MathUtils.clamp(1-dist/zone,0,1),y=q.y-drop*t*t*(3-2*t);
      if(t===0 && out[o]===canonical[o] && out[o+1]===q.y && out[o+2]===canonical[o+2])continue;
      this.center(y,center);
      const wavelength=this.leg?.018:.012,fold=Math.min(1,drop/.06)*Math.exp(-(((dist-.022)/(.042+.12*drop))**2));
      const ridge=(this.leg?.006:.0038)*fold*(.6+.4*Math.cos(2*Math.PI*dist/wavelength+q.z));
      const dy=Math.abs(q.y-y);
      // The lower pelvis opens into two legs; a ray through the crotch can
      // meet the opposite thigh. Limit changes to the local surface slope,
      // then let the connected body-patch projection supply the exact fit.
      const limit=(this.leg?1.05:.65)*dy;
      const taper=THREE.MathUtils.clamp(this.sample(y,q.k,q.f)-q.surface,-limit,limit);
      const r=q.r+taper+ridge;
      const x=center.x+r*q.x,z=center.y+r*q.z;
      if(pos){const dx=x-out[o],dy=y-out[o+1],dz=z-out[o+2];for(const p of [pos,prev,grabStart])if(p){p[o]+=dx;p[o+1]+=dy;p[o+2]+=dz;}}
      out[o]=x;out[o+1]=y;out[o+2]=z;
    }
  }
}

// Transfer the thickness of still-worn fabric along the connected skin surface.
// The rear cleft and the two inner thighs can share a viewing ray, but are
// distinct surface patches. A depth buffer or a single pelvic radius loses this distinction.
function layOver(outer,inner,innerPos) {
  const H=outer.H,skin=outer.skin,N=outer.skinNormals,out=outer.overPos??=outer.finePos.slice();
  out.set(outer.finePos);
  const support=outer.layerDepth??=new Float32Array(H.n3);support.fill(0);
  const queue=[],bottom=Math.min(...outer.tops)-.49;
  for(let i=0;i<inner.fineSeed.length;i++){
    const k=3*i;if(innerPos[k+1]<bottom)continue;
    const v=inner.fineSeed[i],j=3*v,x=innerPos[k]-skin[j],y=innerPos[k+1]-skin[j+1],z=innerPos[k+2]-skin[j+2];
    const d=x*N[j]+y*N[j+1]+z*N[j+2];
    if(d<-.001 || d>.032 || x*x+y*y+z*z>.037**2)continue;
    const height=d+.0021;
    if(height>support[v]){if(support[v]===0)queue.push(v);support[v]=height;}
  }
  const {start,list}=H.vf3;
  for(let i=0;i<queue.length;i++){
    const v=queue[i],j=3*v,height=support[v];
    for(let q=start[v];q<start[v+1];q++)for(const u of H.faces3[list[q]]){
      if(u===v||support[u]>=height)continue;
      const k=3*u,adjacent=height-.31*Math.hypot(skin[j]-skin[k],skin[j+1]-skin[k+1],skin[j+2]-skin[k+2]);
      if(adjacent>support[u]+.00004){support[u]=adjacent;queue.push(u);}
    }
  }
  for(let i=0;i<outer.fineSeed.length;i++){
    const v=outer.fineSeed[i],depth=support[v];if(!depth)continue;
    const k=3*i,j=3*v,x=out[k]-skin[j],y=out[k+1]-skin[j+1],z=out[k+2]-skin[j+2];
    const lift=depth-(x*N[j]+y*N[j+1]+z*N[j+2]);if(lift<=0)continue;
    out[k]+=lift*N[j];out[k+1]+=lift*N[j+1];out[k+2]+=lift*N[j+2];
  }
  outer.drawSurface(out);return out;
}

// m, what the fabric under a holding hand keeps over its skin (bend), within the 1.4 mm the skin leaves under
// the glove. Nearer the skin, it shows between the fabric's vertices at the flanks of the hand (at 0.7 mm in
// patches); further, the fabric stands in the glove where two fingers pinch (at 1 mm by 0.6 mm).
const HELD=.00085;
const CLOSED=new Set(); // no seam open (joinSeams)
// Each edge of a face list once, as vertex pairs.
// Fabric points P carried with the skin vertices they lie on (seed): from the skin S (normals N) to the skin R
// (normals NR), each at its skin vertex's place there plus its offset from it turned as the skin turned there: as
// its normal turned (so the clearance stays along the normal), then about that normal as the skin's two edges E
// (edgePair) turned in its plane (the rotation of their 2 x 2 stretch). Without that twist the fabric on the side of
// a thigh raised forward, where the normal lies along the hip's axis and does not turn, stays as it hung: a
// stocking's top breaks up there and the skin shows through it. mask: the skin vertices that moved (null: all);
// only: the points to carry (null: all). out may be P.
// lazy: one skin vertex per fabric vertex, turned but not stretched; interpolate over the seed's skin faces if
// fabric is ever carried that stands far from its skin.
function carry(P,seed,S,N,R,NR,mask,out,E,only=null){
  const tick=++E.tick,{a:ea,b:eb,cos,sin,at}=E;
  for(let q=0,count=only?only.length:seed.length;q<count;q++){
    const i=only?only[q]:q,o=3*i,s=seed[i],j=3*s;
    if(mask&&!mask[s]){out[o]=P[o];out[o+1]=P[o+1];out[o+2]=P[o+2];continue;}
    const x=P[o]-S[j],y=P[o+1]-S[j+1],z=P[o+2]-S[j+2],ax=N[j],ay=N[j+1],az=N[j+2],bx=NR[j],by=NR[j+1],bz=NR[j+2];
    const c=ax*bx+ay*by+az*bz,wx=ay*bz-az*by,wy=az*bx-ax*bz,wz=ax*by-ay*bx,k=1/(1+Math.max(c,-.9)),f=(wx*x+wy*y+wz*z)*k;
    let px=c*x+wy*z-wz*y+wx*f,py=c*y+wz*x-wx*z+wy*f,pz=c*z+wx*y-wy*x+wz*f;
    if(at[s]!==tick){
      at[s]=tick;cos[s]=1;sin[s]=0;
      const u=3*ea[s],v=3*eb[s];
      // the two edges as the normal's turn alone carries them (m), and as they are drawn (g), in the drawn skin's plane
      const d1x=S[u]-S[j],d1y=S[u+1]-S[j+1],d1z=S[u+2]-S[j+2],d2x=S[v]-S[j],d2y=S[v+1]-S[j+1],d2z=S[v+2]-S[j+2];
      const f1=(wx*d1x+wy*d1y+wz*d1z)*k,f2=(wx*d2x+wy*d2y+wz*d2z)*k;
      const q1x=c*d1x+wy*d1z-wz*d1y+wx*f1,q1y=c*d1y+wz*d1x-wx*d1z+wy*f1,q1z=c*d1z+wx*d1y-wy*d1x+wz*f1;
      const q2x=c*d2x+wy*d2z-wz*d2y+wx*f2,q2y=c*d2y+wz*d2x-wx*d2z+wy*f2,q2z=c*d2z+wx*d2y-wy*d2x+wz*f2;
      const h=q1x*bx+q1y*by+q1z*bz;let e1x=q1x-h*bx,e1y=q1y-h*by,e1z=q1z-h*bz;const l=Math.hypot(e1x,e1y,e1z);
      if(l>1e-9){
        e1x/=l;e1y/=l;e1z/=l;
        const e2x=by*e1z-bz*e1y,e2y=bz*e1x-bx*e1z,e2z=bx*e1y-by*e1x;
        const D1x=R[u]-R[j],D1y=R[u+1]-R[j+1],D1z=R[u+2]-R[j+2],D2x=R[v]-R[j],D2y=R[v+1]-R[j+1],D2z=R[v+2]-R[j+2];
        const m11=l,m12=q2x*e1x+q2y*e1y+q2z*e1z,m22=q2x*e2x+q2y*e2y+q2z*e2z; // m21 = 0
        const g11=D1x*e1x+D1y*e1y+D1z*e1z,g21=D1x*e2x+D1y*e2y+D1z*e2z,g12=D2x*e1x+D2y*e1y+D2z*e1z,g22=D2x*e2x+D2y*e2y+D2z*e2z;
        // F = g m^-1 (times det m > 0); its rotation: atan2(F21 - F12, F11 + F22)
        const co=g11*m22+g22*m11-g21*m12,si=g21*m22+g11*m12-g12*m11,r=Math.hypot(co,si);
        if(m11*m22>1e-12&&r>1e-12){cos[s]=co/r;sin[s]=si/r;}
      }
    }
    const co=cos[s],si=sin[s];
    if(si!==0||co!==1){
      const t=(bx*px+by*py+bz*pz)*(1-co),tx=by*pz-bz*py,ty=bz*px-bx*pz,tz=bx*py-by*px;
      px=px*co+tx*si+bx*t;py=py*co+ty*si+by*t;pz=pz*co+tz*si+bz*t;
    }
    out[o]=R[j]+px;out[o+1]=R[j+1]+py;out[o+2]=R[j+2]+pz;
  }
  return out;
}
// For carry: the two skin vertices beside each skin vertex in its first face (itself where it has none), and the
// twist read from them, kept per skin vertex through one carry.
const edgePairs=new WeakMap();
function edgePair(H){
  let E=edgePairs.get(H.vf3);
  if(!E){
    const {start,list}=H.vf3,n=start.length-1,a=new Uint32Array(n),b=new Uint32Array(n);
    for(let v=0;v<n;v++){
      a[v]=b[v]=v;if(start[v]===start[v+1])continue;
      const f=H.faces3[list[start[v]]],m=f.length,k=f.indexOf(v);a[v]=f[(k+1)%m];b[v]=f[(k+m-1)%m];
    }
    edgePairs.set(H.vf3,E={a,b,cos:new Float64Array(n),sin:new Float64Array(n),at:new Uint32Array(n),tick:0});
  }
  return E;
}
function fineEdges(faces){
  const seen=new Set(),out=[];
  for(const f of faces)for(let k=0;k<f.length;k++){const a=f[k],b=f[(k+1)%f.length],key=a<b?a*4194304+b:b*4194304+a;if(!seen.has(key)){seen.add(key);out.push(a,b);}}
  return Uint32Array.from(out);
}
// Fabric that stood clear of the skin it was fitted over (the gusset between the thighs, over the cleft) hangs, once
// carried with that skin, where the skin went: under a crotch the thighs have left it sags as a bag, a centimetre and
// more below the skin. Drawn taut: a vertex of such fabric that stands out beyond the mean of its neighbours comes
// in to it along its skin's normal, never nearer its skin than `clear`, over and over until none does (to 0.05 mm,
// TAUT passes at most): the fabric spans from where it lies on the skin to where it lies on it again.
// slackOf: those vertices as fitted (more than SLACK over their skin) with their neighbours.
// lazy: by its own skin vertex alone, as carry; no cloth solve, and a torn garment keeps the neighbours it was fitted with.
const SLACK=.004;
function slackOf(P,seed,S,N,pairs){
  const n=seed.length,on=new Uint8Array(n),count=new Uint32Array(n+1);let any=false;
  for(let i=0,o=0;i<n;i++,o+=3){const j=3*seed[i];if((P[o]-S[j])*N[j]+(P[o+1]-S[j+1])*N[j+1]+(P[o+2]-S[j+2])*N[j+2]>SLACK){on[i]=1;any=true;}}
  if(!any)return null;
  for(let e=0;e<pairs.length;e+=2){if(on[pairs[e]])count[pairs[e]+1]++;if(on[pairs[e+1]])count[pairs[e+1]+1]++;}
  for(let i=0;i<n;i++)count[i+1]+=count[i];
  const near=new Uint32Array(count[n]),at=count.slice(0,n),list=[];
  for(let e=0;e<pairs.length;e+=2){const a=pairs[e],b=pairs[e+1];if(on[a])near[at[a]++]=b;if(on[b])near[at[b]++]=a;}
  for(let i=0;i<n;i++)if(on[i])list.push(i);
  return {list:Uint32Array.from(list),start:count,near};
}
// even: such fabric goes with the fabric round it, not with the skin under it: its way from `from` (as fitted) to P
// (as carried) is evened out over its neighbours, EVEN passes (the rim, fabric on the skin, goes as carried), and it
// lies no nearer its own skin vertex (S, N: as drawn) than `clear`.
const EVEN=24;
function even(P,from,slack,seed,S,N,clear){
  const {list,start,near}=slack;
  for(let pass=0;pass<EVEN;pass++)for(let q=0;q<list.length;q++){
    const i=list[q],o=3*i,a=start[i],b=start[i+1];if(a===b)continue;
    let mx=0,my=0,mz=0;for(let k=a;k<b;k++){const m=3*near[k];mx+=P[m]-from[m];my+=P[m+1]-from[m+1];mz+=P[m+2]-from[m+2];}
    const c=b-a,j=3*seed[i],nx=N[j],ny=N[j+1],nz=N[j+2];let x=from[o]+mx/c,y=from[o+1]+my/c,z=from[o+2]+mz/c;
    const gap=(x-S[j])*nx+(y-S[j+1])*ny+(z-S[j+2])*nz;if(gap<clear){x+=(clear-gap)*nx;y+=(clear-gap)*ny;z+=(clear-gap)*nz;}
    P[o]=x;P[o+1]=y;P[o+2]=z;
  }
}
export class Legwear {
  // stood: the body as it stood before its leg pose (figure.js: {shape, skin, normals, H}; fitPattern), or null
  constructor(asset,shape,H,skin,normals,stood=null) {
    this.H=H;this.skin=skin;this.skinNormals=normals;this.hose=asset.category==='hosiery';this.briefs=asset.category==='briefs';this.belt=asset.category==='belt';this.lace=asset.alphaMode==='lace';
    this.pantyhose=asset.waistband==='pelvis';this.legCuffs=this.hose&&!this.pantyhose;
    const fitted=fitWornGarment(H,asset,stood?.shape??shape);
    // The side seams of briefs and of the suspender belt's waistband are cut on this first fit; a refit to
    // another body keeps the cut (source.src).
    const pattern=this.briefs||this.belt?splitBriefSeams(asset,fitted):{asset,seams:[],src:null};
    this.source={asset,src:pattern.src};
    asset=this.asset=pattern.asset;this.seams=pattern.seams;
    this.state='worn';this.tears=0;this.openSeams=new Set();this.damageFaces=new Set();this.grabVertex=-1;
    this.mid=catmullClark(asset.n,asset.faces,asset.uvs);
    this.fine=catmullClark(this.mid.n,this.mid.faces,this.mid.uvs);
    const F=this.fine,n=asset.n;
    this.fineSeams=!this.seams.length?[]:refinedSeams(refinedSeams(this.seams,asset.faces,this.mid,n),this.mid.faces,F,this.mid.n);
    this.all=Uint32Array.from({length:F.n},(_,i)=>i);
    const fit=this.fitPattern(fitted,stood);
    this.rest=fit.rest;this.seed=fit.seed;this.fineSeed=fit.fineSeed;
    this.pos=this.rest.slice();this.prev=this.rest.slice();this.offset=new Float32Array(3*n);this.shifted=new Float32Array(3*n);
    this.disp1=new Float32Array(3*this.mid.n);this.disp2=new Float32Array(3*F.n);
    this.fineRest=fit.draft; // the material measures the knit on the refinement before its own fit
    this.fineNormals=new Float32Array(3*F.n);this.finePos=this.fineRest.slice();
    this.strain=new Float32Array(n);this.strain1=new Float32Array(this.mid.n);this.strain2=new Float32Array(F.n);
    this.accumulator=0;this.strainPeak=0;this.strainUniform={value:0};this.density={value:1};this.elapsed=0;
    // Structural edges, shear diagonals and donor panel stitches share a rest-length solve.
    const pairs=new Map();this.adj=Array.from({length:n},()=>[]);this.aliveVertex=new Uint8Array(n).fill(1);
    const link=(a,b,stiff,face=-1,seam=0)=>{
      if(a===b)return;
      const key=Math.min(a,b)*n+Math.max(a,b);
      if(pairs.has(key)){if(face>=0)pairs.get(key).faces.push(face);return;}
      const i=3*a,j=3*b,length=Math.hypot(this.rest[i]-this.rest[j],this.rest[i+1]-this.rest[j+1],this.rest[i+2]-this.rest[j+2]);
      const edge={a,b,length,stiff,faces:face<0?[]:[face],seam};pairs.set(key,edge);
    };
    asset.faces.forEach((f,fi)=>{for(let k=0;k<f.length;k++)link(f[k],f[(k+1)%f.length],.70,fi);if(f.length===4){link(f[0],f[2],.32,fi);link(f[1],f[3],.32,fi);}});
    for(const [a,b] of asset.stitchPairs??[])link(a,b,.95);
    for(const seam of this.seams)for(const [a,b] of seam.pairs)link(a,b,1,-1,seam.side);
    this.edges=Array.from(pairs.values());
    this.ea=Uint32Array.from(this.edges,e=>e.a);this.eb=Uint32Array.from(this.edges,e=>e.b);this.lengths=Float32Array.from(this.edges,e=>e.length);
    this.broken=new Uint8Array(this.edges.length);this.rim=new Uint8Array(n);
    this.relink();
    this.mob=new Float32Array(n);this.falloff=new Float32Array(n);this.active=new Uint32Array(0);
    const src=[],uv=[],index=[],key=new Map(),slot=this.slot=new Uint32Array(F.faces.length); // slot: each face's first index
    for(let fi=0;fi<F.faces.length;fi++){
      slot[fi]=index.length;
      const c=F.faces[fi].map((v,k)=>{
        const t=F.uvs[fi][k],id=v+'|'+t[0]+'|'+t[1];let r=key.get(id);
        if(r===undefined){r=src.length;key.set(id,r);src.push(v);uv.push(t[0],t[1]);}return r;
      });
      for(let j=1;j+1<c.length;j++)index.push(c[0],c[j],c[j+1]);
    }
    this.src=Uint32Array.from(src);const g=new THREE.BufferGeometry();
    g.setAttribute('position',new THREE.BufferAttribute(new Float32Array(src.length*3),3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('normal',new THREE.BufferAttribute(new Float32Array(src.length*3),3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('uv',new THREE.BufferAttribute(Float32Array.from(uv),2));
    g.setAttribute('aStrain',new THREE.BufferAttribute(new Float32Array(src.length),1).setUsage(THREE.DynamicDrawUsage));
    g.setIndex(index);
    if(this.hose) {
      this.wholeIndex=g.index.array.slice();
      g.setAttribute('aRun',new THREE.BufferAttribute(new Float32Array(src.length),1).setUsage(THREE.DynamicDrawUsage));
    }
    const blended=this.hose || asset.alphaMode==='sheer',maps={map:texture(asset.maps.diffuse,true),normalMap:asset.maps.normal?texture(asset.maps.normal):null};
    if(!this.hose)maps.normalMap??=textile().flatNormal; // the knit leans the normal on its tangent frame
    const m=this.hose?makeHosieryMaterial(this,g,maps):new THREE.MeshPhysicalMaterial({ ...maps,
      normalScale:new THREE.Vector2(.68,.68), color:'#ffffff',roughness:.79,sheen:.20,
      sheenColor:'#d2d0ce',sheenRoughness:.65,side:THREE.FrontSide,transparent:blended,depthWrite:!blended,alphaTest:blended?.015:this.lace?.34:.11,alphaToCoverage:this.lace,
      ...FINISH[asset.profile] });
    if(!this.hose){
      // The braView knit tile, one repeat per loop of a fine jersey on this pattern's own scale.
      const {perU,perV}=knitScale(this),knit={value:textile().knit},repeat={value:new THREE.Vector2(perU/LOOP[0],perV/LOOP[1])};
      fabricDefines(m,{cut:blended?.5:m.alphaTest,lace:Boolean(asset.alphaMode)});
      m.onBeforeCompile=shader=>{
        applyStrainShader(shader,this.strainUniform);
        Object.assign(shader.uniforms,{uKnit:knit,uKnitRepeat:repeat});
        shader.fragmentShader=patchShader(shader.fragmentShader,[
          ['#include <common>','#include <common>\nuniform sampler2D uKnit; uniform vec2 uKnitRepeat;'],
          ['#include <map_fragment>',`#include <map_fragment>
          vec3 yarn=texture2D(uKnit,vMapUv*uKnitRepeat).rgb;
          #ifdef FABRIC_LACE
            // lace: a finer, fainter cloth stitch (its threads get their own yarn in fabric-detail.js)
            yarn=mix(mix(vec3(.502,.502,.44),texture2D(uKnit,vMapUv*uKnitRepeat*2.3).rgb,.6),yarn,fabricSolid);
          #endif
          diffuseColor.rgb*=1.0+.3*(yarn.b-.44);`],
          ['#include <roughnessmap_fragment>','#include <roughnessmap_fragment>\nroughnessFactor+=(.44-yarn.b)*.12;'],
          ['#include <normal_fragment_maps>',THREE.ShaderChunk.normal_fragment_maps.replace('mapN.xy *= normalScale;','mapN.xy += (yarn.rg-.502)*.6;\nmapN.xy *= normalScale;')],
        ],'briefs');
        fabricShader(shader);
      };
      m.customProgramCacheKey=()=>'briefs-knit';
    }
    this.mesh=new THREE.Mesh(g,m);this.mesh.name=this.pantyhose?'Pantyhose':this.hose?'Hosiery':asset.label;
    if(this.pantyhose)this.mesh.renderOrder=1;
    this.mesh.castShadow=!this.hose;this.mesh.receiveShadow=true;this.mesh.frustumCulled=false;
    this.dir=new THREE.Vector3();this.hand=new THREE.Vector3();this.localStart=new THREE.Vector3();this.worldStart=new THREE.Vector3();this.tmp=new THREE.Vector3();
    this.setDenier(20);this.fineRest=fit.fineRest;this.finePos.set(this.fineRest);
    this.worn=this.rest.slice();this.fineWorn=this.fineRest.slice();
    if(this.hose){this.runs=new StockingRuns(this);this.pulls=[];this.pull=null;} // pulls: each tearing pull's steps, for undoTear
    this.restSeed=this.seed.slice();this.wornSeed=this.seed.slice();this.fineWornSeed=this.fineSeed.slice();this.sections=new Map();
    this.tops=this.legCuffs?[-Infinity,-Infinity]:[-Infinity];this.measureTops();
    this.rawDrag=new THREE.Vector3();this.surfaceRevision=0;this.dirty=true;this.update();
  }
  // The pattern on this.H, fitted: the source garment's fit to it (fitWornGarment), on the cut pattern. Its rest
  // and the skin seeds under it, then its refinement (draft) fitted the same way (fineRest, fineSeed), every
  // seam closed. this.skin is the skin of this.H.
  // A leg pose turns the legs too far for a fit bound to the coarse skin (fitGarment keeps each vertex's offset from
  // it as the pattern was cut, unturned: on a thigh raised level the fabric lies centimetres along it and off it).
  // The garment is then fitted to the body as it stood (stood.skin, the same skin vertices before the pose) and
  // carried to the pose with the skin it lies on: where it is drawn while the leg is led (bend), so letting go of
  // the leg moves no fabric (tools/check-leg-drag-page.mjs).
  fitPattern(fitted,stood=null) {
    const posed=this.skin,posedNormals=this.skinNormals;this.stood=stood;
    if(stood){this.skin=stood.skin;this.skinNormals=stood.normals;}
    const G=this.asset,n=G.n,b=G.bind,src=this.source.src,rest=new Float32Array(3*n);
    for(let i=0;i<n;i++){const v=3*(src?src[i]:i);rest[3*i]=fitted[v];rest[3*i+1]=fitted[v+1];rest[3*i+2]=fitted[v+2];}
    const seed=Uint32Array.from({length:n},(_,i)=>{
      const j=9*i;let best=0;
      for(let k=1;k<3;k++)if(b[j+3+k]>b[j+3+best])best=k;
      return b[j+best];
    });
    nearestSeeds(this.H,this.skin,rest,seed);
    this.correctSkin(rest,seed,Uint32Array.from({length:n},(_,i)=>i));
    const fineSeed=strongestParents(this.fine,strongestParents(this.mid,seed));
    const draft=applyRows(this.fine,applyRows(this.mid,rest,new Float32Array(3*this.mid.n)),new Float32Array(3*this.fine.n)),fineRest=draft.slice();
    // twice: in a deep crease (the groin of a leg turned in under the pelvis) the first push out from one side can
    // leave the vertex nearer the other side, under its skin; the second pass sees that side
    nearestSeeds(this.H,this.skin,fineRest,fineSeed);this.correctSkin(fineRest,fineSeed,this.all);this.correctSkin(fineRest,fineSeed,this.all);this.joinSeams(fineRest,CLOSED);
    this.slack=slackOf(fineRest,fineSeed,this.skin,this.skinNormals,this.edgesOfFine());const hung=stood&&this.slack?fineRest.slice():null;
    if(stood){
      this.skin=posed;this.skinNormals=posedNormals;
      const E=edgePair(this.H);carry(rest,seed,stood.skin,stood.normals,posed,posedNormals,null,rest,E);
      for(const P of [draft,fineRest])carry(P,fineSeed,stood.skin,stood.normals,posed,posedNormals,null,P,E);
      // ... and off the skin it has come to lie over (the nearest now, not the one it was fitted over) by what it stood
      // off its own at least: nearer, the vulva's folds stand through between its vertices
      if(hung){even(fineRest,hung,this.slack,fineSeed,posed,posedNormals,this.clear());const over=fineSeed.slice();for(let pass=0;pass<3;pass++)this.correctSkin(fineRest,over,this.slack.list,null,SLACK);}
    }
    return {rest,seed,draft,fineRest,fineSeed};
  }
  // The same garment on a reshaped body H (figure.js: a body style, band or leg change; this.skin now H's
  // skin, shape its buildBody shape). Its fit is measured again; what was done to it stays: a torn garment keeps
  // its open seams, missing faces, runs and the shift they gave its pattern, a lowered edge stays as far down
  // on the new body's charts, a detached garment stays where it lies (only colliding with the new legs). Only
  // redress() puts it back as fitted. Its pressure on the skin comes off; the next applyCuffPressure presses anew.
  refit(H,shape,stood=null) {
    this.unpress();this.H=H;this.warp=null;
    const fit=this.fitPattern(fitWornGarment(H,this.source.asset,stood?.shape??shape),stood),n=this.asset.n;
    this.worn.set(fit.rest);this.wornSeed.set(fit.seed);this.fineWorn.set(fit.fineRest);this.fineWornSeed.set(fit.fineSeed);
    if(this.hose)restretch(this,fit.draft);
    this.measureTops();
    const slips=[...this.sections].map(([part,s])=>[part,s.slip]);this.sections.clear();
    if(this.state==='detached'){this.legSurface=getLegCollider(H);this.freeAwake=true;this.quiet=0;return;}
    this.rest.set(this.worn);this.fineRest.set(this.fineWorn);this.restSeed.set(this.wornSeed);this.fineSeed.set(this.fineWornSeed);
    for(const [part,slip] of slips){
      if(!slip.some(Boolean))continue;
      const s=new BodySections(this,this.legCuffs?(part?-1:1):0,this.tops[part]);this.sections.set(part,s);
      for(let k=0;k<s.bins;k++)s.slip[k]=Math.min(slip[k],s.maxDrop);
      s.move(s.coarse,this.worn,this.rest);this.correctSkin(this.rest,this.restSeed,s.coarseIndices=Uint32Array.from(s.coarse,q=>q.o/3));
      s.move(s.fine,this.fineWorn,this.fineRest);this.correctSkin(this.fineRest,this.fineSeed,s.fineIndices=Uint32Array.from(s.fine,q=>q.o/3));
    }
    if(this.shifted.some(Boolean)){ // as shiftPattern, all at once
      for(let i=0;i<3*n;i++)this.rest[i]+=this.shifted[i];
      applyRows(this.mid,this.shifted,this.disp1);applyRows(this.fine,this.disp1,this.disp2);
      for(let i=0;i<this.fineRest.length;i++)this.fineRest[i]+=this.disp2[i];
      this.correctSkin(this.fineRest,this.fineSeed,this.all);
    }
    this.seed.set(this.restSeed);this.lengthsAtRest();this.relink();
    this.cuff=null;this.changedSection=null;this.reset();
  }
  unpress() {releasePressure(this.cuffPressure);this.cuffPressure=null;}
  // Each part's top edge as worn (tops: highest point), each vertex's side (wornX, fineWornX) and its depth below
  // its part's top edge (below, fineBelow), these and the tops there (restTops) in the natural stance (naturalX).
  measureTops() {
    const H=this.H,part=x=>this.legCuffs&&x<0?1:0,W=this.worn,F=this.fineWorn;
    this.wornX=naturalX(H,W,this.wornSeed);this.fineWornX=naturalX(H,F,this.fineWornSeed);
    const Y=naturalX(H,W,this.wornSeed,1),FY=naturalX(H,F,this.fineWornSeed,1),top=this.tops.map(()=>-Infinity);
    this.tops.fill(-Infinity);
    for(let i=0;i<W.length/3;i++){const p=part(this.wornX[i]);this.tops[p]=Math.max(this.tops[p],W[3*i+1]);top[p]=Math.max(top[p],Y[i]);}
    this.below=Float32Array.from(Y,(y,i)=>top[part(this.wornX[i])]-y);this.fineBelow=Float32Array.from(FY,(y,i)=>top[part(this.fineWornX[i])]-y);this.restTops=top;
  }
  joinSeams(P,open=this.openSeams) {
    for(const seam of this.fineSeams)if(!open.has(seam.side))for(const [a,b] of seam.pairs)for(let k=0;k<3;k++){
      const i=3*a+k,j=3*b+k;P[i]=P[j]=(P[i]+P[j])*.5;
    }
  }
  relink() {
    for(const list of this.adj)list.length=0;
    this.aliveVertex.fill(0);this.rim.fill(0);
    this.edges.forEach((e,i)=>{
      const alive=e.faces.filter(f=>!this.damageFaces.has(f)).length;
      this.broken[i]=Number(Boolean(e.seam && this.openSeams.has(e.seam) || e.faces.length && !alive));
      if(this.broken[i])return;
      this.adj[e.a].push([e.b,e.length]);this.adj[e.b].push([e.a,e.length]);this.aliveVertex[e.a]=this.aliveVertex[e.b]=1;
      if(alive<e.faces.length)this.rim[e.a]=this.rim[e.b]=1;
    });
  }
  drawRemainingFaces() {
    if(this.hose)this.cuffRevision=(this.cuffRevision??0)+1;
    if(this.runs)this.runs.reindex(this);
  }
  // how far over its skin the fabric lies at least
  clear() {return this.hose?.0015:this.briefs?.0021:.004;}
  edgesOfFine() {
    if(this.fineEdges?.faces!==this.fine.faces)this.fineEdges={faces:this.fine.faces,pairs:fineEdges(this.fine.faces)};
    return this.fineEdges.pairs;
  }
  correctSkin(P,seeds,vertices,followers,clear=this.clear()) {
    const reference=this.cuffPressure&&(P===this.rest||P===this.fineRest);
    const skin=reference?this.cuffPressure.base:this.skin,N=reference?this.cuffPressure.healthyNormals:this.skinNormals,H=this.H;
    for(const i of vertices){
      const o=3*i,x=P[o],y=P[o+1],z=P[o+2],v=seeds[i]=closestSkinVertex(H,skin,x,y,z,seeds[i]),j=3*v;
      const nx=N[j],ny=N[j+1],nz=N[j+2],gap=(x-skin[j])*nx+(y-skin[j+1])*ny+(z-skin[j+2])*nz;
      if(gap<clear){
        const d=clear-gap,dx=nx*d,dy=ny*d,dz=nz*d;P[o]+=dx;P[o+1]+=dy;P[o+2]+=dz;
        if(followers)for(const a of followers){a[o]+=dx;a[o+1]+=dy;a[o+2]+=dz;}
      }
    }
  }
  setColor(color) {this.mesh.material.color.set(color==='print'?'#ffffff':color);}
  // The yarn's thickness, in denier: how dense the knit reads, how far a pull must go to break it (tearReach) and how
  // far a break opens and runs (StockingRuns.open).
  setDenier(value) {this.denier=value;this.density.value=value/DENIER;}
  // how much further than a 20 D knit a pull goes before this one breaks
  tearReach() {return THREE.MathUtils.clamp(.8+.01*this.denier,.85,1.6);}
  setStrainVisible(on) {this.strainUniform.value=on?1:0;}
  setVisible(on) {if(!on)this.redress();this.mesh.visible=on;}
  applyCuffPressure(skin,healthy) {
    if(!this.hose && !this.briefs || !this.cuffPressure && !this.mesh.visible)return null;
    if(!this.cuffPressure && this.briefs)this.cuffPressure=new BriefPressure(this,healthy);
    if(!this.cuffPressure) {
      const charts=this.stood?this.stoodSections(healthy):this.tops.map((top,part)=>{
        if(!this.sections.has(part))this.sections.set(part,new BodySections(this,this.legCuffs?(part?-1:1):0,top));
        return this.sections.get(part);
      });
      this.cuffPressure=new HosieryPressure(this,healthy,charts);
    }
    this.updateSection();
    return this.cuffPressure.apply(skin,healthy);
  }
  // A leg pose turns a thigh up to level, and a stocking's pressure reads its leg level by level (BodySections,
  // HosieryPressure: heights, angles about an upright leg): pressed as the leg is posed, the welt's groove runs
  // along a raised thigh. With a leg pose the pressure is read on the body as it stood (this.stood), where the fabric
  // was fitted, and laid on the posed skin along its normals.
  // asStood: fabric points P on the skin (positions, normals) under them, carried back to the body as it stood (P
  // itself without a leg pose). stoodSections: the charts of the legs as they stood, the fabric on them as worn.
  asStood(P,seeds,skin,normals) {
    const s=this.stood;return s?carry(P,seeds,skin,normals,s.skin,s.normals,null,new Float32Array(P.length),edgePair(this.H)):P;
  }
  stoodSections(healthy) {
    const s=this.stood,worn=this.asStood(this.worn,this.wornSeed,healthy,this.skinNormals),tops=this.tops.map(()=>-Infinity);
    for(let i=0;i<worn.length/3;i++){const p=this.legCuffs&&this.wornX[i]<0?1:0;tops[p]=Math.max(tops[p],worn[3*i+1]);}
    const as=Object.create(this,{H:{value:s.H},skin:{value:s.skin},worn:{value:worn},fineWorn:{value:this.asStood(this.fineWorn,this.fineWornSeed,healthy,this.skinNormals)}});
    return tops.map((top,part)=>new BodySections(as,this.legCuffs?(part?-1:1):0,top));
  }
  fitOver(briefs,belt) {
    const under=briefs?.mesh.visible && briefs.state!=='detached' ? briefs:null;
    const over=belt?.mesh.visible && belt.state!=='detached' ? belt:null;
    const last=this.layering;
    if(last && last.under===under && last.over===over && last.a===under?.surfaceRevision &&
       last.b===over?.surfaceRevision && last.c===this.surfaceRevision)return false;
    if(last?.over && last.over!==over)last.over.drawSurface(last.over.finePos);
    const sheet=under?layOver(this,under,under.finePos):this.finePos;
    if(!under && last?.under)this.drawSurface(sheet);
    if(over)layOver(over,this,sheet);
    this.layering={under,over,a:under?.surfaceRevision,b:over?.surfaceRevision,c:this.surfaceRevision};return true;
  }
  redress() {
    if(this.layering?.over)this.layering.over.drawSurface(this.layering.over.finePos);
    this.layering=null;
    this.state='worn';this.grabVertex=-1;this.tears=0;this.shifted.fill(0);
    this.damageFaces.clear();this.openSeams.clear();this.runs?.reset();this.drawRemainingFaces();if(this.pulls){this.pulls.length=0;this.pull=null;}
    if(this.mesh.material.side!==THREE.FrontSide){this.mesh.material.side=THREE.FrontSide;this.mesh.material.needsUpdate=true;}
    for(const s of this.sections.values())s.slip.fill(0);
    this.rest.set(this.worn);this.fineRest.set(this.fineWorn);this.seed.set(this.wornSeed);this.restSeed.set(this.wornSeed);this.fineSeed.set(this.fineWornSeed);this.lengthsAtRest();this.relink();
    this.cuffPressure?.clearGarment();
    this.cuff=null;this.changedSection=null;this.reset();
  }
  lengthsAtRest() {
    const p=this.rest;
    for(let k=0;k<this.edges.length;k++){const e=this.edges[k],a=3*e.a,b=3*e.b;e.length=this.lengths[k]=Math.hypot(p[a]-p[b],p[a+1]-p[b+1],p[a+2]-p[b+2]);}
  }
  reset() {
    this.gripped=false;this.active=new Uint32Array(0);
    const pressure=this.cuffPressure?.applied?this.cuffPressure:null;
    this.pos.set(pressure?.coarseRest??this.rest);this.prev.set(this.pos);
    this.mob.fill(0);this.accumulator=0;this.offset.fill(0);this.disp1.fill(0);this.disp2.fill(0);this.strain1.fill(0);
    this.finePos.set(pressure?.fineRest??this.fineRest);this.strain2.fill(0);this.strainPeak=0;this.elapsed=0;this.dirty=true;this.update();
  }
  grab(worldPoint, hit) {
    if(!this.mesh.visible)return false;
    this.mesh.updateWorldMatrix(true,false);
    const at=this.mesh.worldToLocal(this.localStart.copy(worldPoint));this.worldStart.copy(worldPoint);
    let center=0, best=Infinity;const shift=this.tmp2??=new THREE.Vector3();
    for(let i=0;i<this.asset.n;i++){if(!this.aliveVertex[i])continue;this.warpAt(i,shift);const o=3*i,d=(this.pos[o]+shift.x-at.x)**2+(this.pos[o+1]+shift.y-at.y)**2+(this.pos[o+2]+shift.z-at.z)**2;if(d<best){best=d;center=i;}}
    if(best>.06**2)return false;
    this.pickPatch(center);this.leadAt(center,this.gripWarp??=new THREE.Vector3());
    this.grabState=this.state;this.startedAtRim=this.runs?this.runs.grab(this,center,hit):Boolean(this.rim[center]);this.lastTear=0;
    if(this.state==='detached')this.wakeFreeGrip();
    const part=this.legCuffs&&this.wornX[center]<0?1:0;
    const high=this.below[center] < (this.legCuffs?.078:.034);
    this.cuff=high && (this.hose||this.briefs) && this.state!=='detached'?{part,center,top:this.tops[part],side:this.legCuffs?(part?-1:1):0}:null;
    this.rawDrag.set(0,0,0);this.holdAge=0;this.gripped=true;this.elapsed=0;return true;
  }
  pickPatch(center) {
    this.grabVertex=center;this.grabStart=this.pos.slice();
    const radius=this.hose?.115:.135, pinWidth=this.hose?.019:.026;
    const dist=new Float32Array(this.asset.n).fill(Infinity),queue=[[center,0]];dist[center]=0;
    // lazy: a 13.5 cm neighbourhood, replace the sorted frontier with a heap for substantially denser control meshes.
    while(queue.length){
      queue.sort((a,b)=>b[1]-a[1]);const [v,d]=queue.pop();if(d>dist[v]+1e-7)continue;
      for(const [other,length] of this.adj[v]){const next=d+length;if(next<=radius && next<dist[other]-1e-7){dist[other]=next;queue.push([other,next]);}}
    }
    const old=this.active;this.falloff.fill(0);const selected=[];
    for(let i=0;i<dist.length;i++)if(dist[i]<radius){const f=1-dist[i]/radius;this.mob[i]=f*f*(3-2*f);this.falloff[i]=Math.exp(-((dist[i]/pinWidth)**2));selected.push(i);}
    for(const i of old)if(dist[i]>=radius)selected.push(i);
    this.active=Uint32Array.from(selected);this.localEdges=this.edges.filter((e,i)=>!this.broken[i]&&(this.mob[e.a]||this.mob[e.b]));
    this.hemEdges=this.localEdges.filter(e=>e.length<.006 && e.stiff>=.7);
    this.dyn1=reach(this.mid,this.mob);this.dyn2=reach(this.fine,this.dyn1.mask);
    this.dir.fromArray(this.skinNormals,3*this.seed[center]).normalize();this.hand.set(0,0,0);
  }
  drag(worldOffset) {
    if(!this.gripped)return;
    const d=this.tmp.copy(this.worldStart).add(worldOffset);
    this.rawDrag.copy(this.mesh.worldToLocal(d)).sub(this.localStart);
    this.updateHand();
  }
  updateHand() {
    this.hand.copy(this.rawDrag);
    if(this.cuff?.section){
      const c=this.cuff;this.hand.y+=c.section.slip[c.bin]-c.start[c.bin];
      this.hand.y=Math.max(-.048,this.hand.y);
    }
    const len=this.hand.length(),limit=this.hose?.095:.125;
    if(len>0)this.hand.multiplyScalar(limit*Math.tanh(len/limit)/len);
    this.hand.addScaledVector(this.dir,.32*this.hand.length());
    // The drag is where the pointer is; the fabric is drawn displaced by the reacting leg under it.
    // Lead the held patch by the change of that displacement since the grip, so it stays where it was led.
    if(this.gripWarp && this.grabVertex>=0)this.hand.add(this.gripWarp).sub(this.leadAt(this.grabVertex,this.tmp));
  }
  release() {this.gripped=false;this.cuff=null;this.elapsed=0;this.seed.set(this.restSeed);this.pull=null;}
  slideCuff(dt) {
    this.holdAge+=dt;
    const c=this.cuff,down=-this.rawDrag.y;
    if(!c || this.holdAge<.18 || down<(this.legCuffs?.052:.041) || down<1.30*Math.abs(this.rawDrag.x))return;
    if(!c.section) {
      const chart=this.sections.get(c.part)??new BodySections(this,c.side,c.top);
      this.sections.set(c.part,chart);c.section=chart;c.start=chart.slip.slice();
      const v=chart.center(this.worn[3*c.center+1],new THREE.Vector2());
      c.bin=Math.round(((Math.atan2(this.worn[3*c.center+2]-v.y,this.worn[3*c.center]-v.x)/(Math.PI*2)+1)%1)*chart.bins)%chart.bins;
    }
    const s=c.section, pull=down-(this.legCuffs?.029:.022),relax=1-Math.exp(-17*dt);let moved=false;
    for(let i=0;i<s.bins;i++){
      const around=.5+.5*Math.cos(2*Math.PI*(i-c.bin)/s.bins),spread=this.legCuffs?.72+.28*around:around**3;
      const target=Math.min(s.maxDrop,c.start[i]+pull*spread);
      const d=(target-s.slip[i])*relax;if(Math.abs(d)>.000014){s.slip[i]+=THREE.MathUtils.clamp(d,-.75*dt,.75*dt);moved=true;}
    }
    if(!moved)return;
    s.move(s.coarse,this.worn,this.rest,this.pos,this.prev,this.grabStart);
    const indices=s.coarseIndices??=Uint32Array.from(s.coarse,q=>q.o/3);
    this.correctSkin(this.rest,this.restSeed,indices,[this.pos,this.prev,this.grabStart]);this.lengthsAtRest();
    if(this.cuffPressure?.applied)for(const i of indices)for(let c=0;c<3;c++){
      const k=3*i+c;this.cuffPressure.coarseRest[k]=this.rest[k]+this.cuffPressure.coarseOffset[k];
    }
    this.changedSection=s;this.cuffRevision=(this.cuffRevision??0)+1;this.updateHand();
  }
  shiftPattern(delta) {
    const r=this.rest,p=this.pos,q=this.prev;
    for(let i=0;i<r.length;i++){r[i]+=delta[i];p[i]+=delta[i];q[i]+=delta[i];this.shifted[i]+=delta[i];if(this.grabStart)this.grabStart[i]+=delta[i];}
    applyRows(this.mid,delta,this.disp1);applyRows(this.fine,this.disp1,this.disp2);
    for(let i=0;i<this.fineRest.length;i++){this.fineRest[i]+=this.disp2[i];this.finePos[i]+=this.disp2[i];}
    this.correctSkin(this.fineRest,this.fineSeed,this.all);this.lengthsAtRest();this.dirty=true;
  }
  openSide(side) {
    if(this.openSeams.has(side))return;
    this.openSeams.add(side);this.tears++;this.relink();
    const seam=this.seams.find(s=>s.side===side),n=this.asset.n;
    const distance=new Float32Array(n).fill(Infinity),sign=new Int8Array(n),queue=[];
    for(const [front,back] of seam.pairs)for(const [v,d] of [[front,1],[back,-1]]){distance[v]=0;sign[v]=d;queue.push(v);}
    // Relax the now independent seam allowances along their own panels.
    for(let j=0;j<queue.length;j++){
      const v=queue[j];for(const [k,w] of this.adj[v])if(distance[v]+w<.045 && distance[v]+w<distance[k]-1e-7){
        distance[k]=distance[v]+w;sign[k]=sign[v];queue.push(k);
      }
    }
    const shift=new Float32Array(3*n);
    for(let i=0;i<n;i++)if(sign[i]){
      const j=3*this.seed[i],o=3*i,nx=this.skinNormals[j],ny=this.skinNormals[j+1],nz=this.skinNormals[j+2];
      const t=sign[i]*.012*(1-distance[i]/.045)**2;
      shift[o]=-nx*nz*t;shift[o+1]=-ny*nz*t;shift[o+2]=(1-nz*nz)*t;
    }
    this.shiftPattern(shift);this.state='torn';this.cuff=null;
    this.localEdges=this.edges.filter((e,i)=>!this.broken[i]&&(this.mob[e.a]||this.mob[e.b]));
    this.hemEdges=this.localEdges.filter(e=>e.length<.006 && e.stiff>=.70);
  }
  tearHose() {
    const G=this.asset,center=this.grabVertex,p=this.worn,o=3*center,side=Math.sign(p[o]);
    const extending=this.startedAtRim || this.lastTear>0;
    let first=-1,nearest=Infinity;
    for(let fi=0;fi<G.faces.length;fi++){
      if(this.damageFaces.has(fi))continue;
      const f=G.faces[fi];if(extending&&!f.some(v=>this.rim[v]))continue;
      let x=0,y=0,z=0;for(const v of f){x+=p[3*v];y+=p[3*v+1];z+=p[3*v+2];}
      x/=f.length;y/=f.length;z/=f.length;if(x*side<=0)continue;
      const d=(x-p[o])**2+(y-p[o+1])**2+(z-p[o+2])**2;
      if(d<nearest){nearest=d;first=fi;}
    }
    if(first<0 || nearest>.068**2)return false;
    const opened=G.faces[first],step={faces:[first],state:this.state,tears:this.tears};this.damageFaces.add(first);
    // A run follows the wale (down the leg, along the foot) into its neighbouring cell. It never jumps to a
    // neighbouring leg or across an unconnected region of the stocking.
    let second=-1,best=-Infinity;
    const wale=this.runs.wale(this),along=f=>f.reduce((a,v)=>a+p[3*v]*wale.x+p[3*v+1]*wale.y+p[3*v+2]*wale.z,0)/f.length,y0=along(opened);
    for(let fi=0;fi<G.faces.length;fi++){
      if(this.damageFaces.has(fi))continue;
      const f=G.faces[fi];if(f.filter(v=>opened.includes(v)).length!==2)continue;
      const advance=y0-along(f);
      if(advance>best){best=advance;second=fi;}
    }
    if(second>=0){this.damageFaces.add(second);step.faces.push(second);}
    step.run=this.runs.open(this);
    this.tears++;this.state='torn';this.relink();this.drawRemainingFaces();
    let next=-1,score=Infinity;const shift=new Float32Array(p.length),hand=this.hand.clone();
    const centerOfRun=new THREE.Vector3();for(const v of opened)centerOfRun.add(this.tmp.fromArray(this.rest,3*v));centerOfRun.multiplyScalar(1/opened.length);
    for(let i=0;i<G.n;i++)if(this.rim[i]){
      const j=3*i,dx=this.rest[j]-centerOfRun.x,dy=this.rest[j+1]-centerOfRun.y,dz=this.rest[j+2]-centerOfRun.z;
      const radius=Math.hypot(dx,dy,dz);if(radius>.065)continue;
      const d=(p[j]-p[o])**2+(p[j+1]-p[o+1])**2+(p[j+2]-p[o+2])**2-.14*(dx*hand.x+dy*hand.y+dz*hand.z);
      if(d<score){score=d;next=i;}
      if(radius>.0001){const gain=.0023/radius;shift[j]=dx*gain;shift[j+1]=dy*gain;shift[j+2]=dz*gain;}
    }
    this.shiftPattern(shift);step.shift=shift;
    if(!this.pull)this.pulls.push(this.pull=[]);
    this.pull.push(step);
    if(next>=0){
      // the held point moves to the run's edge: keep the hand's lead continuous across it
      this.gripWarp?.sub(this.leadAt(center,this.tmp)).add(this.leadAt(next,this.tmp));
      this.pickPatch(next);this.hand.copy(hand);
      for(const i of this.active)if(this.falloff[i]>.17){const k=3*i;this.grabStart[k]-=hand.x;this.grabStart[k+1]-=hand.y;this.grabStart[k+2]-=hand.z;}
    }
    this.cuff=null;return true;
  }
  // Take back the last pull that tore the stocking: its faces, its run (or the growth it gave one) and the shift it
  // gave the pattern. False when there is none.
  undoTear() {
    const pull=this.pulls?.pop();if(!pull)return false;
    this.gripped=false;this.pull=null;
    for(const step of pull.reverse()){
      for(const f of step.faces)this.damageFaces.delete(f);
      this.runs.restore(step.run);
      this.shiftPattern(step.shift.map(v=>-v));
      this.state=step.state;this.tears=step.tears;
    }
    this.relink();this.drawRemainingFaces();this.cuff=null;this.reset();
    return true;
  }
  checkTension() {
    const d=this.rawDrag,len=d.length();
    // Lowering a band along the body relieves tension. A sideways/outward
    // pull must exceed the stretch zone to break it.
    if(this.cuff && -d.y>.046 && -d.y>1.30*Math.abs(d.x))return;
    if(len<.103 || !this.localEdges.some(e=>{
      if(e.stiff<.70 || e.length<.004)return false;
      const a=3*e.a,b=3*e.b,p=this.pos;
      return (p[a]-p[b])**2+(p[a+1]-p[b+1])**2+(p[a+2]-p[b+2])**2>(1.12*e.length)**2;
    }))return;
    if(this.hose){
      const reach=this.tearReach(),limit=(this.startedAtRim?.105:.155)*reach;
      if(len>limit && (!this.lastTear || len>this.lastTear+.065*reach) && this.tearHose())this.lastTear=len;
    }else if(this.seams.length && this.state!=='detached'){
      if(this.state==='worn' && len>.184)this.openSide(Math.sign(this.worn[3*this.grabVertex])||1);
      if(this.state==='torn' && len>(this.grabState==='torn'?.19:.288))this.detach();
    }
  }
  wakeFreeGrip() {
    this.freeHand??=new THREE.Vector3();const o=3*this.grabVertex;
    this.freeHand.set(this.pos[o]-this.grabStart[o],this.pos[o+1]-this.grabStart[o+1],this.pos[o+2]-this.grabStart[o+2]);
    this.freeAwake=true;this.quiet=0;
  }
  // Briefs stay a loop round a leg until both sides are open; the belt is off its waist with one.
  detach() {
    if(this.briefs)for(const seam of this.seams)this.openSide(seam.side);
    this.state='detached';this.cuff=null;this.wearer=this.mesh.parent;this.mesh.material.side=THREE.DoubleSide;this.mesh.material.needsUpdate=true;
    this.mesh.updateWorldMatrix(true,false);this.toWearer=new THREE.Matrix4();this.fromWearer=new THREE.Matrix4();
    this.lastWearerMatrix=this.wearer.matrixWorld.clone();
    this.legSurface=getLegCollider(this.H);this.wakeFreeGrip();
    this.active=Uint32Array.from({length:this.asset.n},(_,i)=>i);this.freeEdges=this.edges.filter((e,i)=>!this.broken[i]);
    // Chords across two nearly aligned structural links give a free panel
    // light bending memory without tying its newly separated sides together.
    this.freeBends=[];const n=this.asset.n,seen=new Set(),r=this.rest;
    for(let v=0;v<n;v++)for(let i=0;i<this.adj[v].length;i++)for(let j=i+1;j<this.adj[v].length;j++){
      const [a,la]=this.adj[v][i],[b,lb]=this.adj[v][j];if(la<.004||lb<.004)continue;
      const x=r[3*a]-r[3*b],y=r[3*a+1]-r[3*b+1],z=r[3*a+2]-r[3*b+2],length=Math.hypot(x,y,z);
      const key=Math.min(a,b)*n+Math.max(a,b);
      if(length>.955*(la+lb) && !seen.has(key)){seen.add(key);this.freeBends.push({a,b,length,stiff:.12});}
    }
  }
  collideFree(o,floor,to,from) {
    const P=this.pos,Q=this.prev,x=P[o],y=P[o+1],z=P[o+2];
    const lx=to[0]*x+to[4]*y+to[8]*z+to[12],ly=to[1]*x+to[5]*y+to[9]*z+to[13],lz=to[2]*x+to[6]*y+to[10]*z+to[14];
    if(Math.abs(lx)<.32 && Math.abs(lz)<.28 && ly>this.H.floorY-.009){
      if(ly<this.H.pelvisY+.005)this.legSurface.collide(P,Q,o,lx,ly,lz,from,.002);
      else if(ly<this.tops[0]+.25){
        const v=this.seed[o/3]=closestSkinVertex(this.H,this.skin,lx,ly,lz,this.seed[o/3]),k=3*v;
        const dx=lx-this.skin[k],dy=ly-this.skin[k+1],dz=lz-this.skin[k+2],nx=this.skinNormals[k],ny=this.skinNormals[k+1],nz=this.skinNormals[k+2];
        const gap=dx*nx+dy*ny+dz*nz;
        if(gap<.0016 && dx*dx+dy*dy+dz*dz<.06**2){
          const f=.0016-gap;P[o]+=f*(from[0]*nx+from[4]*ny+from[8]*nz);P[o+1]+=f*(from[1]*nx+from[5]*ny+from[9]*nz);P[o+2]+=f*(from[2]*nx+from[6]*ny+from[10]*nz);
        }
      }
    }
    // the floor (floor: [world up in this mesh's frame, its height]; the figure's stance can turn that frame)
    const [ux,uy,uz,h0]=floor,h=ux*P[o]+uy*P[o+1]+uz*P[o+2]-h0;
    if(h<0){
      for(let k=0;k<3;k++)P[o+k]-=h*floor[k];
      const dx=P[o]-Q[o],dy=P[o+1]-Q[o+1],dz=P[o+2]-Q[o+2],n=dx*ux+dy*uy+dz*uz; // no normal motion, 35 % of the sliding
      Q[o]=P[o]-.35*(dx-n*ux);Q[o+1]=P[o+1]-.35*(dy-n*uy);Q[o+2]=P[o+2]-.35*(dz-n*uz);
    }
  }
  advanceFree(dt) {
    const P=this.pos,Q=this.prev,loss=Math.exp(-2.6*dt),e=this.mesh.matrixWorld.elements,fall=9.81*dt*dt;
    // world down in this mesh's frame (it keeps the figure's turn from when it came off)
    for(let o=0;o<P.length;o++){const x=P[o],velocity=(x-Q[o])*loss;Q[o]=x;P[o]=x+velocity-fall*e[1+4*(o%3)];}
    this.lastWearerMatrix.copy(this.wearer.matrixWorld);
    this.toWearer.copy(this.wearer.matrixWorld).invert().multiply(this.mesh.matrixWorld);this.fromWearer.copy(this.toWearer).invert();
    const floor=[e[1],e[5],e[9],this.H.floorY-e[13]+.0014];
    if(this.gripped)this.freeHand.lerp(this.rawDrag,1-Math.exp(-19*dt));
    const solve=edges=>{for(const e of edges){
      const i=3*e.a,j=3*e.b,dx=P[j]-P[i],dy=P[j+1]-P[i+1],dz=P[j+2]-P[i+2],length=Math.sqrt(dx*dx+dy*dy+dz*dz);
      if(length<1e-9)continue;const f=.5*e.stiff*(length-e.length)/length;
      P[i]+=dx*f;P[i+1]+=dy*f;P[i+2]+=dz*f;P[j]-=dx*f;P[j+1]-=dy*f;P[j+2]-=dz*f;
    }};
    for(let i=0;i<7;i++){
      solve(this.freeEdges);if(i===1||i===4)solve(this.freeBends);
      if(this.gripped)for(let k=0;k<this.asset.n;k++)if(this.falloff[k]>.17){const o=3*k,w=.85*this.falloff[k];
        P[o]+=(this.grabStart[o]+this.freeHand.x-P[o])*w;P[o+1]+=(this.grabStart[o+1]+this.freeHand.y-P[o+1])*w;P[o+2]+=(this.grabStart[o+2]+this.freeHand.z-P[o+2])*w;}
      if(i>=5)for(let o=0;o<P.length;o+=3)this.collideFree(o,floor,this.toWearer.elements,this.fromWearer.elements);
    }
    let motion=0;for(let o=0;o<P.length;o++)motion=Math.max(motion,Math.abs(P[o]-Q[o]));
    if(!this.gripped && motion<.00014)this.quiet+=dt;else this.quiet=0;
    if(this.quiet>.35)this.freeAwake=false;
  }
  step(dt) {
    if(!this.active.length || !this.mesh.visible || dt<=0)return false;
    if(this.state==='detached' && !this.freeAwake){
      if(!this.gripped && this.lastWearerMatrix.equals(this.wearer.matrixWorld))return false;
      this.freeAwake=true;this.quiet=0;
    }
    this.accumulator+=Math.min(dt,1/15);
    let changed=false;
    while(this.active.length && this.accumulator+1e-10>=1/120){this.accumulator-=1/120;this.advance(1/120);changed=true;}
    if(changed)this.dirty=true;return changed;
  }
  advance(dt) {
    if(this.gripped && this.state!=='detached'){this.slideCuff(dt);this.checkTension();}
    if(this.state==='detached'){this.advanceFree(dt);return;}
    const p=this.pos,q=this.prev,r=this.cuffPressure?.applied?this.cuffPressure.coarseRest:this.rest, damping=Math.exp(-(this.gripped?9:13)*dt);
    if(!this.gripped && this.elapsed>.28) {
      // With the hand gone and the elastic rebound spent, neighbouring panels
      // settle onto their fitted coordinates instead of balancing seam forces.
      const decay=Math.exp(-21*dt);let error=0;
      for(const i of this.active)for(let c=0;c<3;c++){const k=3*i+c;q[k]=p[k];p[k]=r[k]+(p[k]-r[k])*decay;}
      this.correctSkin(p,this.seed,this.active);
      for(const i of this.active){const o=3*i;error=Math.max(error,(p[o]-r[o])**2+(p[o+1]-r[o+1])**2+(p[o+2]-r[o+2])**2);}
      if(error<.00030**2)this.reset();
      return;
    }
    const rate=this.hose?135:175;
    for(const i of this.active){
      const o=3*i,free=Math.min(1,Math.hypot(p[o]-r[o],p[o+1]-r[o+1],p[o+2]-r[o+2])/.035);
      for(let c=0;c<3;c++){const k=o+c,x=p[k],vel=(x-q[k])*damping;q[k]=x;p[k]=x+vel+(r[k]-x)*rate*dt*dt;}
      p[o+1]-=3.6*free*this.mob[i]*dt*dt;
    }
    for(let k=0;k<4;k++){
      for(const edge of this.localEdges){
        const {a,b,length,stiff}=edge,ia=3*a,ib=3*b,wa=this.mob[a],wb=this.mob[b];
        const x=p[ib]-p[ia],y=p[ib+1]-p[ia+1],z=p[ib+2]-p[ia+2],s=Math.sqrt(x*x+y*y+z*z);
        if(s<1e-8)continue;
        const f=(s>length*1.60?.95:stiff)*(s-length)/(s*(wa+wb)),pa=f*wa,pb=f*wb;
        p[ia]+=x*pa;p[ia+1]+=y*pa;p[ia+2]+=z*pa;p[ib]-=x*pb;p[ib+1]-=y*pb;p[ib+2]-=z*pb;
      }
      if(this.gripped)for(const i of this.active){
        const f=this.falloff[i];if(f<.17)continue;
        const o=3*i,w=.45*f;
        p[o]+=(this.grabStart[o]+this.hand.x-p[o])*w;p[o+1]+=(this.grabStart[o+1]+this.hand.y-p[o+1])*w;p[o+2]+=(this.grabStart[o+2]+this.hand.z-p[o+2])*w;
      }
      this.correctSkin(p,this.seed,this.active);
    }
    // The narrow folded edges of the source waistband should travel together.
    // Broad panels can extend much further than the sewn edge is wide.
    for(let pass=0;pass<3 && this.hemEdges.length;pass++) {
      for(const e of this.hemEdges) {
        const i=3*e.a,j=3*e.b,x=p[j]-p[i],y=p[j+1]-p[i+1],z=p[j+2]-p[i+2],len=Math.hypot(x,y,z);
        if(len<=1.35*e.length+.0001)continue;
        const a=this.mob[e.a],b=this.mob[e.b],f=(len-1.28*e.length)/(len*(a+b));
        p[i]+=a*f*x;p[i+1]+=a*f*y;p[i+2]+=a*f*z;p[j]-=b*f*x;p[j+1]-=b*f*y;p[j+2]-=b*f*z;
      }
      this.correctSkin(p,this.seed,this.active);
    }
    if(!this.gripped){
      this.elapsed+=dt;
      let largest=0;
      for(const i of this.active){const o=3*i;largest=Math.max(largest,(p[o]-r[o])**2+(p[o+1]-r[o+1])**2+(p[o+2]-r[o+2])**2);}
      if(this.elapsed>.18 && largest<.00030**2){this.reset();}
    }
  }
  updateSection() {
    if(this.changedSection) {
      const s=this.changedSection;s.move(s.fine,this.fineWorn,this.fineRest);
      this.correctSkin(this.fineRest,this.fineSeed,s.fineIndices??=Uint32Array.from(s.fine,q=>q.o/3));
      this.finePos.set(this.fineRest);this.changedSection=null;
    }
  }
  update() {
    if(!this.dirty)return;this.dirty=false;
    this.updateSection();
    if(this.state==='detached'){
      applyRows(this.mid,this.pos,this.disp1);applyRows(this.fine,this.disp1,this.finePos);
      this.strainPeak=measureStrain(this.strain,this.pos,this.ea,this.eb,this.lengths,this.broken);
      applyRows(this.mid,this.strain,this.strain1,1);applyRows(this.fine,this.strain1,this.strain2,1);
    }else if(this.active.length){
      const pressure=this.cuffPressure?.applied?this.cuffPressure:null,rest=pressure?.coarseRest??this.rest,fine=pressure?.fineRest??this.fineRest;
      for(const i of this.active){const o=3*i;for(let k=0;k<3;k++)this.offset[o+k]=this.pos[o+k]-rest[o+k];}
      applyRows(this.mid,this.offset,this.disp1,3,this.dyn1.list);applyRows(this.fine,this.disp1,this.disp2,3,this.dyn2.list);
      for(const i of this.dyn2.list){const o=3*i;for(let k=0;k<3;k++)this.finePos[o+k]=fine[o+k]+this.disp2[o+k];}
      this.correctSkin(this.finePos,this.fineSeed,this.dyn2.list);
      this.strainPeak=measureStrain(this.strain,this.pos,this.ea,this.eb,this.lengths,this.broken);
      applyRows(this.mid,this.strain,this.strain1,1,this.dyn1.list);applyRows(this.fine,this.strain1,this.strain2,1,this.dyn2.list);
    }
    this.joinSeams(this.finePos);this.surfaceRevision++;
    this.drawSurface(this.finePos);
  }
  // P: the refined fabric in the rest frame. While the legs react to a pull (warp, set by figure.js) the
  // fabric that lies on them is drawn where its skin is drawn; a loose garment is not on the body.
  // again: the fabric P as it was last drawn (redraw). When only the skin vertices warp.changed moved since
  // that draw (figure.js: the lower tissue swinging under legs otherwise at rest), only the fabric on them is bent
  // again, and only its normals, its neighbours' and their buffer rows are rewritten: the sums run in the order of
  // the whole pass, so the result is the same to the bit (tools/check-soft-lower.mjs).
  // lazy: the two buffers are uploaded whole; give them update ranges if the upload shows in a profile.
  drawSurface(P,again=false){
    const warp=this.state==='detached'?null:this.warp??null,hand=Boolean(warp?.hand);
    const part=again&&!this.dirty&&warp?.changed&&!hand&&!this.drawnHand&&this.drawnWarp===warp.version-1?this.partOf(warp):null;
    this.drawn=P;this.drawnWarp=warp?warp.version:-1;this.drawnHand=hand;this.drawnPart=part?part.rows.length:0; // rows rewritten, 0: all
    if(part&&!part.bend.length)return;
    if(warp)P=this.bend(P,warp,part?.bend);
    if(!part)this.tent(P,hand?warp:null);
    const a=this.mesh.geometry.attributes,N=this.fineNormals,src=this.src,pa=a.position.array,na=a.normal.array;
    if(part){
      accumulateNormals(this.fine.faces,part.faces,P,N,part.verts);
      for(let q=0;q<part.rows.length;q++){const i=part.rows[q],s=3*src[i],o=3*i;
        pa[o]=P[s];pa[o+1]=P[s+1];pa[o+2]=P[s+2];na[o]=N[s];na[o+1]=N[s+1];na[o+2]=N[s+2];
      }
    }else{
      accumulateNormals(this.fine.faces,null,P,N,this.all);
      for(let i=0;i<src.length;i++){const v=src[i],s=3*v,o=3*i;
        for(let k=0;k<3;k++){pa[o+k]=P[s+k];na[o+k]=N[s+k];}
        a.aStrain.array[i]=this.strain2[v];
      }
      a.aStrain.needsUpdate=true;
    }
    a.position.needsUpdate=a.normal.needsUpdate=true;
    this.mesh.geometry.computeBoundingSphere();
  }
  // A quad is drawn as two triangles along its first diagonal. Where a hand holds the tissue (bend: over) the skin
  // under a quad is gathered and turned until one corner stands over a ridge between the other three: along the
  // lower diagonal the quad would pass under that ridge (each corner clear of its own skin vertex, the skin showing
  // in the middle of the face). There it is drawn along the diagonal that stands further out, and again along the
  // first when the hand lets go. warp: the held tissue's, null without a hand.
  // lazy: the index is uploaded whole when the set of such quads changes; give it an update range if that shows.
  // lazy: a ridge of skin sharper than a face is wide (a pinch fold under 4 mm across a 5 mm face) still shows by a
  // fraction of a millimetre between the face's corners; refine the fabric under the hand if that is seen.
  tent(P,warp){
    const F=this.fine.faces,was=this.tented??=[],now=[],over=this.over,seed=this.fineSeed;
    if(warp&&this.held)for(let f=0;f<F.length;f++){
      const q=F[f];if(q.length!==4||!(over[q[0]]||over[q[1]]||over[q[2]]||over[q[3]]))continue;
      const a=3*q[0],b=3*q[1],c=3*q[2],d=3*q[3],N=warp.NR3;let nx=0,ny=0,nz=0;
      for(const v of q){const j=3*seed[v];nx+=N[j];ny+=N[j+1];nz+=N[j+2];}
      // (twice how far the first diagonal's middle stands under the second's, along four normals: 0.1 mm)
      if((P[a]+P[c]-P[b]-P[d])*nx+(P[a+1]+P[c+1]-P[b+1]-P[d+1])*ny+(P[a+2]+P[c+2]-P[b+2]-P[d+2])*nz<-8e-4)now.push(f);
    }
    if(now.length===was.length&&now.every((f,k)=>f===was[k]))return;
    const index=this.mesh.geometry.index,I=index.array;
    for(const f of was){const o=this.slot[f],b=I[o],c=I[o+1],d=I[o+2],a=I[o+5];I[o]=a;I[o+1]=b;I[o+2]=c;I[o+3]=a;I[o+4]=c;I[o+5]=d;}
    for(const f of now){const o=this.slot[f],a=I[o],b=I[o+1],c=I[o+2],d=I[o+5];I[o]=b;I[o+1]=c;I[o+2]=d;I[o+3]=b;I[o+4]=d;I[o+5]=a;}
    this.tented=now;index.needsUpdate=true;
  }
  // What a redraw touches when only the skin vertices `changed` moved under the fabric: the fine vertices lying
  // on them (bend), those and their neighbours (verts: the normals that change), the faces those normals sum
  // (ascending, as the whole pass visits them) and their rows in the drawn buffers. The seeds move only in an
  // update(), which counts surfaceRevision.
  partOf({changed,mask}) {
    const c=this.part,faces=this.fine.faces;
    if(c&&c.changed===changed&&c.mask===mask&&c.all===faces&&c.revision===this.surfaceRevision)return c;
    const seed=this.fineSeed,n=seed.length,on=new Uint8Array(mask.length),moved=new Uint8Array(n),near=new Uint8Array(n),bend=[],verts=[],list=[],rows=[];
    for(let i=0;i<changed.length;i++)on[changed[i]]=1;
    for(let i=0;i<n;i++)if(mask[seed[i]]&&on[seed[i]]){moved[i]=1;bend.push(i);}
    for(const f of faces)if(f.some(v=>moved[v]))for(const v of f)near[v]=1;
    for(let i=0;i<n;i++)if(near[i])verts.push(i);
    for(let k=0;k<faces.length;k++)if(faces[k].some(v=>near[v]))list.push(k);
    for(let r=0;r<this.src.length;r++)if(near[this.src[r]])rows.push(r);
    return this.part={changed,mask,all:faces,revision:this.surfaceRevision,bend:Uint32Array.from(bend),verts:Uint32Array.from(verts),faces:Uint32Array.from(list),rows:Uint32Array.from(rows)};
  }
  redraw() {if(this.drawn)this.drawSurface(this.drawn,true);}
  // Each fine vertex carried with the skin vertex it lies on, to where that skin is drawn (carry).
  bend(P,{D3,R3,NR3,mask,hand,taut},only=null) {
    if(this.bent?.length!==P.length)this.bent=new Float32Array(P.length);
    const out=this.bent,seed=this.fineSeed;
    // only: the fine vertices to bend again (drawSurface), the others kept from the last draw
    carry(P,seed,this.skin,this.skinNormals,R3,NR3,mask,out,edgePair(this.H),only);
    // a leg led (figure.js): the fabric that stood clear of the skin is drawn taut over it as it is drawn, as fitPattern
    // leaves it once the leg is let go
    if(taut&&this.slack&&P.length===3*seed.length)even(out,P,this.slack,seed,R3,NR3,this.clear());
    // A hand holding the tissue under the fabric (figure.js): the skin leaves 1.4 mm under the glove. The fabric
    // that stands into the glove comes down its own skin's normal to HELD over that skin, and the fabric around
    // follows by 0.6 a ring, as cloth drapes over a fingertip: nearer its skin, never along it (pushed out of the
    // fingers' way along the hand's axis, it folds beside them and bares the skin). Only what then still stands in
    // the glove itself (over skin the hand does not press, nearer the glove than HELD) leaves it along that axis, by
    // the nearer side (a fingertip in the other leg has that leg's fabric beyond it), and never under its own skin.
    // Before it comes down, the fabric in the glove and the same rings around it (by a quarter less a ring) is stood
    // straight over its skin vertex: carried beside it, at a length the skin under a hand no longer has (gathered to
    // half its width between the fingers, turned sharply at their edges), fabric vertices pass one another, their
    // faces fold and the skin shows between them, though each stands clear of its own skin vertex.
    // lazy: a 4-ring falloff over the mesh, not a cloth solve; drape it with the cloth step if the folds look stiff.
    this.held=false; // (over is this draw's)
    if(hand){
      const probe=this.probe??=new Float32Array(out.length);probe.set(out);
      if(hand.contact.project(probe,null,hand.body,.0007,null,true)){
        this.held=true;
        // room: how far each vertex may come down; drop: how far it does
        let drop=this.drop??=new Float32Array(seed.length),next=this.dropNext??=new Float32Array(seed.length);
        const room=this.room??=new Float32Array(seed.length),own=[];
        let over=this.over??=new Float32Array(seed.length),overNext=this.overNext??=new Float32Array(seed.length);
        for(let i=0,o=0;i<seed.length;i++,o+=3){
          const s=seed[i];
          over[i]=mask[s]&&(probe[o]!==out[o]||probe[o+1]!==out[o+1]||probe[o+2]!==out[o+2])?1:0;if(over[i])own.push(i);
        }
        const E=this.edgesOfFine();
        for(let ring=0;ring<4;ring++){
          overNext.set(over);
          for(let e=0;e<E.length;e+=2){const a=E[e],b=E[e+1];overNext[a]=Math.max(overNext[a],over[b]-.25);overNext[b]=Math.max(overNext[b],over[a]-.25);}
          [over,overNext]=[overNext,over];
        }
        this.over=over;this.overNext=overNext;
        for(let i=0,o=0;i<seed.length;i++,o+=3){
          const s=seed[i],j=3*s,nx=NR3[j],ny=NR3[j+1],nz=NR3[j+2];
          let x=out[o]-R3[j],y=out[o+1]-R3[j+1],z=out[o+2]-R3[j+2];const h=x*nx+y*ny+z*nz,w=mask[s]?over[i]:0;
          if(w>0){x-=w*(x-h*nx);y-=w*(y-h*ny);z-=w*(z-h*nz);out[o]=R3[j]+x;out[o+1]=R3[j+1]+y;out[o+2]=R3[j+2]+z;}
          room[i]=mask[s]?Math.max(0,h-HELD):0;drop[i]=over[i]===1?room[i]:0;
        }
        for(let ring=0;ring<4;ring++){
          next.set(drop);
          for(let e=0;e<E.length;e+=2){const a=E[e],b=E[e+1];next[a]=Math.max(next[a],.6*drop[b]);next[b]=Math.max(next[b],.6*drop[a]);}
          [drop,next]=[next,drop];
        }
        this.drop=drop;this.dropNext=next;
        for(let i=0,o=0;i<seed.length;i++,o+=3){
          const by=Math.min(drop[i],room[i]);if(!by)continue;
          const j=3*seed[i];out[o]-=by*NR3[j];out[o+1]-=by*NR3[j+1];out[o+2]-=by*NR3[j+2];
        }
        probe.set(out);
        if(hand.contact.project(probe,own,hand.body,0,null,false,true))for(const i of own){
          const o=3*i,j=3*seed[i];if(probe[o]===out[o]&&probe[o+1]===out[o+1]&&probe[o+2]===out[o+2])continue;
          out[o]=probe[o];out[o+1]=probe[o+1];out[o+2]=probe[o+2];
          const d=(out[o]-R3[j])*NR3[j]+(out[o+1]-R3[j+1])*NR3[j+1]+(out[o+2]-R3[j+2])*NR3[j+2];
          if(d<.0001){out[o]+=(.0001-d)*NR3[j];out[o+1]+=(.0001-d)*NR3[j+1];out[o+2]+=(.0001-d)*NR3[j+2];}
        }
      }
    }
    return out;
  }
  // The skin offset under coarse vertex i where it is drawn (zero at rest), into out.
  warpAt(i,out) {
    const w=this.state==='detached'?null:this.warp,s=3*this.seed[i];
    return w&&w.mask[this.seed[i]]?out.set(w.D3[s],w.D3[s+1],w.D3[s+2]):out.set(0,0,0);
  }
  // The same offset now, from the posture of the current fixed step (figure.js sets skinOffset(skinVertex,
  // out)): the hand's lead follows the legs step by step, at any frame rate.
  leadAt(i,out) {
    if(this.state==='detached' || !this.skinOffset)return this.warpAt(i,out);
    return this.skinOffset(this.seed[i],out);
  }
  // Where coarse vertex i is drawn (mesh-local), into out: the contact marker of a grip.
  drawnPoint(i,out) {return out.fromArray(this.pos,3*i).add(this.warpAt(i,this.tmp2??=new THREE.Vector3()));}
  dispose() {this.unpress();this.runs?.dispose();this.mesh.geometry.dispose();this.mesh.material.dispose();}
}
