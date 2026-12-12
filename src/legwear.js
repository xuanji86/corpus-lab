import {StockingRuns} from './stocking-runs.js';
import * as THREE from 'three';
import {catmullClark,applyRows} from './subdiv.js';
import {packedFaces,accumulateNormals,closestSkinVertex,fitWornGarment,hiddenSkin,reach,restOf} from './human.js';
import {applyStrainShader,measureStrain,patchShader} from './strain.js';
import {getLegCollider} from './bra.js';
import {FINISH,textile} from './braView.js';
import {splitBriefSeams,refinedSeams} from './legwear-tear.js';
import {HosieryPressure,BriefPressure,releasePressure,unpressedNormals} from './hosiery-pressure.js';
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
  const result=new Uint32Array(S.n);
  for(let i=0;i<S.n;i++){
    let best=S.rowStart[i];
    for(let j=best+1;j<S.rowStart[i+1];j++)if(S.w[j]>S.w[best])best=j;
    result[i]=parent[S.col[best]];
  }
  return result;
}

// Start the fitted pattern from the skin vertex that is actually nearest. A greedy
// walk from the binding vertex can stop on the far side of a fold (the vulva, the
// groin crease) and leave fabric under the skin there. Later walks start from these.
// Of skin vertices as near as makes no difference (within TIE, m), the lowest: fabric on the mirror plane is as near
// to one side's skin as to the other's, and fitted again to the body as it stood (fitPattern: the same body, to a few
// micrometres) it must keep its side. A leg posed, the two sides lie centimetres apart there, and fabric that
// changed sides would jump that far when a led leg is let go (tools/check-leg-drag-page.mjs).
const TIE=5e-5,seedWork={};
function nearestSeeds(H,skin,P,seeds) {
  // Pack each cell in ascending vertex order, reusing the temporary buffers.
  const cell=.01,work=seedWork;
  let x0=Infinity,y0=Infinity,z0=Infinity,x1=-Infinity,y1=-Infinity,z1=-Infinity;
  for(let i=0;i<P.length;i+=3){
    x0=Math.min(x0,P[i]);y0=Math.min(y0,P[i+1]);z0=Math.min(z0,P[i+2]);
    x1=Math.max(x1,P[i]);y1=Math.max(y1,P[i+1]);z1=Math.max(z1,P[i+2]);
  }
  const mx=Math.floor(x0/cell)-1,my=Math.floor(y0/cell)-1,mz=Math.floor(z0/cell)-1;
  const nx=Math.floor(x1/cell)+2-mx,ny=Math.floor(y1/cell)+2-my,nz=Math.floor(z1/cell)+2-mz;
  x0-=cell;y0-=cell;z0-=cell;x1+=cell;y1+=cell;z1+=cell;
  const n=skin.length/3,bins=nx*ny*nz,{start}=H.vf3,hid=hiddenSkin.get(skin);
  if(!work.slots||work.slots.length<n||work.xyz.constructor!==skin.constructor){
    work.slots=new Uint32Array(n);work.ids=new Uint32Array(n);
    work.xyz=new skin.constructor(3*n);
  }
  if(!work.offsets||work.offsets.length<=bins)work.offsets=new Uint32Array(bins+1);
  const {slots,ids,xyz,offsets}=work;
  slots.fill(0,0,n);offsets.fill(0,0,bins+1);
  for(let v=0;v<n;v++){
    const y=skin[3*v+1];if(y<y0||y>y1)continue;
    const x=skin[3*v],z=skin[3*v+2];
    if(x<x0||x>x1||z<z0||z>z1||start[v]===start[v+1]||hid&&hid[v])continue;
    const k=((Math.floor(x/cell)-mx)*ny+Math.floor(y/cell)-my)*nz+Math.floor(z/cell)-mz;
    slots[v]=k+1;offsets[k]++;
  }
  for(let k=1;k<=bins;k++)offsets[k]+=offsets[k-1];
  for(let v=n-1;v>=0;v--)if(slots[v]){
    const q=--offsets[slots[v]-1];ids[q]=v;
    xyz[3*q]=skin[3*v];xyz[3*q+1]=skin[3*v+1];xyz[3*q+2]=skin[3*v+2];
  }
  let retry=false;
  queries:for(let i=0;i<seeds.length;){
    const x=P[3*i],y=P[3*i+1],z=P[3*i+2],cx=Math.floor(x/cell),cy=Math.floor(y/cell),cz=Math.floor(z/cell);
    const k=((cx-mx)*ny+cy-my)*nz+cz-mz,rx=x-cx*cell,ry=y-cy*cell,rz=z-cz*cell;
    let best=Infinity,nearest=-1,limit=Infinity;
    // A subdivided point inherits a nearby parent. If that point lies in
    // our search cube, its distance bounds every row, even an empty cell.
    // Keep canonical visit order for mirror-plane ties.
    if(!retry){
      const j=3*seeds[i],dx=x-skin[j],dy=y-skin[j+1],dz=z-skin[j+2],bound=dx*dx+dy*dy+dz*dz;
      if(slots[seeds[i]] && bound<cell*cell)limit=bound;
      if(limit>cell*cell*.25){
        for(let q=offsets[k],end=offsets[k+1];q<end;q++){
          const dx=x-xyz[3*q],dy=y-xyz[3*q+1],dz=z-xyz[3*q+2];
          limit=Math.min(limit,dx*dx+dy*dy+dz*dz);
        }
      }
      limit=(Math.sqrt(limit)+2*TIE)**2;
    }
    // Consecutive z cells share one candidate span. Visit in the same order,
    // preserving the 50 µm distance tie even at a cell wall.
    for(let a=-1;a<=1;a++){
      const ax=a<0?rx:a>0?cell-rx:0,xx=ax*ax;
      if(xx>limit+1e-13)continue;
      for(let b=-1;b<=1;b++){
        const by=b<0?ry:b>0?cell-ry:0,xy=xx+by*by;
        if(xy>limit+1e-13)continue;
        const row=k+(a*ny+b)*nz;
        const first=xy+rz*rz>limit+1e-13?row:row-1,last=xy+(cell-rz)**2>limit+1e-13?row+1:row+2;
        for(let q=offsets[first],end=offsets[last];q<end;q++){
          const dx=x-xyz[3*q],dy=y-xyz[3*q+1],dz=z-xyz[3*q+2],d2=dx*dx+dy*dy+dz*dz;
          if(d2>limit)continue;
          const v=ids[q],d=Math.sqrt(d2);
          // The first hit must supersede even a skipped candidate just
          // beyond the radius. On a boundary tie repeat without pruning.
          if(nearest<0&&(d+TIE)**2>=limit){retry=true;continue queries;}
          if(d<best-TIE||d<=best+TIE&&v<nearest){best=Math.min(best,d);nearest=v;limit=(best+TIE)**2;}
        }
      }
    }
    if(nearest>=0)seeds[i]=nearest;
    retry=false;i++;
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
  constructor(layer,side,top,measureBand=false) {
    this.side=side;this.top=top;this.leg=Boolean(side);
    const mark=layer.H.landmarks, limb=side>0?'left':'right';
    this.hip=mark[limb+'Hip'].position;this.knee=mark[limb+'Knee'].position;this.ankle=mark[limb+'Ankle'].position;
    // The named pelvis marker is on the sacrum. The two hip joint centres
    // bracket an interior origin for waist contours, including the back.
    this.pelvis=mark.leftHip.position.map((v,i)=>(v+mark.rightHip.position[i])*.5);
    this.maxDrop=this.leg?Math.min(.30,(top-this.knee[1])+.067):layer.pantyhose?.095:.055;
    if (this.leg && layer.asset.cut) {
      // A short cuff can move down the calf but must stop above the ankle.
      this.maxDrop=Math.min(.30,Math.max(.008,(top-this.ankle[1]-.025)*.72));
    }
    this.low=top-(this.leg?.13+2*this.maxDrop:.065+1.9*this.maxDrop);
    this.rows=Math.ceil((top+.015-this.low)/.004)+1;this.step=(top+.015-this.low)/(this.rows-1);
    this.bins=96;this.radius=new Float32Array(this.bins*this.rows);
    this.slip=new Float32Array(this.bins);
    // The welt uses only a few cross sections. Keep the immutable standing
    // surface for a later slide, which can reach the ankle.
    this.surface=layer;
    this.firstRow=this.rows;
    if(!measureBand)this.measure(0);
  }
  measureBand(levels) {
    if(this.firstRow!==this.rows)return;
    let low=this.top;
    for(const row of levels)for(const y of row)low=Math.min(low,y);
    this.measure(Math.max(0,Math.floor((low-this.low)/this.step)-2));
  }
  measure(firstRow) {
    this.radius.fill(Infinity);
    const {surface:layer,side,top}=this;
    this.firstRow=firstRow;
    if(!firstRow)this.surface=null;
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
    const ceiling=top+.015,floor=this.low+this.step*firstRow-1e-10;
    const faces=packedFaces(layer.H.faces3);
    for(let q=0;q<faces.length;q+=4){
      const a=3*faces[q],tri=faces[q+3]<0;
      const by=P[3*faces[q+1]+1],cy=P[3*faces[q+2]+1],dy=tri?cy:P[3*faces[q+3]+1];
      if(Math.min(P[a+1],by,cy,dy)>ceiling||Math.max(P[a+1],by,cy,dy)<floor)continue;
      for(let k=1;k<=(tri?1:2);k++){
        const b=3*faces[q+k],c=3*faces[q+k+1];
        if(side && side*(X[a]+X[b]+X[c])<0)continue;
        const lo=Math.max(firstRow,Math.ceil((Math.min(P[a+1],P[b+1],P[c+1])-this.low)/this.step));
        const hi=Math.min(this.rows-1,Math.floor((Math.max(P[a+1],P[b+1],P[c+1])-this.low)/this.step));
        for(let row=lo;row<=hi;row++){
          const y=this.low+this.step*row;this.center(y,center);let xx,zz;
          for(let edge=0;edge<3;edge++) {
            const i=edge===0?a:edge===1?b:c,j=edge===0?b:edge===1?c:a;
            if((P[i+1]<=y)===(P[j+1]<=y))continue;
            const t=(y-P[i+1])/(P[j+1]-P[i+1]),x=P[i]+t*(P[j]-P[i])-center.x,z=P[i+2]+t*(P[j+2]-P[i+2])-center.y;
            if(xx===undefined){xx=x;zz=z;}else {add(row,xx,zz,x,z);break;}
          }
        }
      }
    }
    // Exact slices through coincident vertices can omit a ray at the seam.
    const copy=this.radius.slice();
    for(let k=firstRow*this.bins;k<this.radius.length;k++)if(!Number.isFinite(copy[k])){
      const row=Math.floor(k/this.bins),col=k%this.bins;
      for(let d=1;d<=this.bins;d++){
        if(firstRow&&row-d<firstRow)break;
        const near=[copy[row*this.bins+(col+d)%this.bins],copy[row*this.bins+(col-d+this.bins)%this.bins],
          copy[Math.min(this.rows-1,row+d)*this.bins+col],copy[Math.max(0,row-d)*this.bins+col]].find(Number.isFinite);
        if(near!==undefined){this.radius[k]=near;break;}
      }
    }
  }
  // A refit needs the cross sections to press the skin. Only an actual
  // slide needs coordinates for every cloth vertex in their reach.
  prepareSlide(layer) {
    if(this.firstRow)this.measure(0);
    this.coarse??=this.coordinates(layer.worn,layer.wornX,layer.below,layer.bandDepth?.coarse);
    this.fine??=this.coordinates(layer.fineWorn,layer.fineWornX,layer.fineBelow,layer.bandDepth?.fine);
  }
  center(y,out) {
    if(!this.side)return out.set(this.pelvis[0],this.pelvis[2]);
    const a=y>=this.knee[1]?this.knee:this.ankle,b=y>=this.knee[1]?this.hip:this.knee;
    const t=(y-a[1])/(b[1]-a[1]);return out.set(a[0]+t*(b[0]-a[0]),a[2]+t*(b[2]-a[2]));
  }
  sample(y,k,frac) {
    const row=THREE.MathUtils.clamp((y-this.low)/this.step,0,this.rows-1.0001),i=Math.floor(row)*this.bins+k,n=(k+1)%this.bins-k,t=row-Math.floor(row);
    // A missing seam ray may need a row below the measured band.
    if(this.firstRow && (row<this.firstRow || !Number.isFinite(this.radius[i]+this.radius[i+n]+this.radius[i+this.bins]+this.radius[i+this.bins+n])))this.measure(0);
    return (1-t)*(this.radius[i]*(1-frac)+this.radius[i+n]*frac)+t*(this.radius[i+this.bins]*(1-frac)+this.radius[i+this.bins+n]*frac);
  }
  coordinates(P,X,B,depth) {
    const info=[],center=new THREE.Vector2(),tau=2*Math.PI;
    for(let i=0;i<P.length;i+=3){
      const y=P[i+1];if(y<this.low || this.side*X[i/3]<0 || this.leg && y<this.ankle[1])continue;
      this.center(y,center);const x=P[i]-center.x,z=P[i+2]-center.y,r=Math.hypot(x,z);if(r<.005)continue;
      const u=((Math.atan2(z,x)/tau+1)%1)*this.bins,k=Math.floor(u),f=u-k;
      const surface=this.sample(y,k,f);if(!Number.isFinite(surface))continue;
      info.push({o:i,y,r,x:x/r,z:z/r,k,f,surface,below:B[i/3],rim:depth?.[i/3]});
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
      // Lost length in the slide profile collects in folds. The cuff's own
      // edge is slanted: use distance from its hem for the outward roll.
      let ridge;
      if(this.leg){
        const packed=drop*6*t*(1-t)/zone,phase=2*Math.PI*dist/.043+1.5*q.z+.8*q.x;
        const ripple=.5+.5*Math.cos(phase+.46*Math.sin(phase*.45+q.z*3));
        const roll=.0037*THREE.MathUtils.smoothstep(drop,.004,.060)*Math.exp(-((q.rim/.009)**2));
        const gather=1-THREE.MathUtils.smoothstep(dist,.045,.16+.56*drop);
        ridge=roll+.0055*Math.sqrt(packed)*gather*ripple;
      }else{
        const fold=Math.min(1,drop/.06)*Math.exp(-(((dist-.022)/(.042+.12*drop))**2));
        ridge=.0038*fold*(.6+.4*Math.cos(2*Math.PI*dist/.012+q.z));
      }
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
  const loft=outer.loft+inner.loft;
  out.set(outer.finePos);
  const support=outer.layerDepth??=new Float32Array(H.n3);support.fill(0);
  const queue=[],bottom=Math.min(...outer.tops)-.49;
  for(let i=0;i<inner.fineSeed.length;i++){
    if(inner.runs?.gone[i])continue;
    const k=3*i;if(innerPos[k+1]<bottom)continue;
    const v=inner.fineSeed[i],j=3*v,x=innerPos[k]-skin[j],y=innerPos[k+1]-skin[j+1],z=innerPos[k+2]-skin[j+2];
    const d=x*N[j]+y*N[j+1]+z*N[j+2];
    if(d<-.001 || d>.032 || x*x+y*y+z*z>.037**2)continue;
    const height=d+.0021+loft;
    if(height>support[v]){if(support[v]===0)queue.push(v);support[v]=height;}
  }
  const {start,list}=H.vf3;
  for(let i=0;i<queue.length;i++){
    const v=queue[i],j=3*v,height=support[v];
    for(let q=start[v];q<start[v+1];q++)for(const u of H.faces3[list[q]]){
      if(u===v||support[u]>=height)continue;
      const k=3*u,dx=skin[j]-skin[k],dy=skin[j+1]-skin[k+1],dz=skin[j+2]-skin[k+2],adjacent=height-.31*Math.sqrt(dx*dx+dy*dy+dz*dz);
      if(adjacent>support[u]+.00004){support[u]=adjacent;queue.push(u);}
    }
  }
  for(let i=0;i<outer.fineSeed.length;i++){
    const v=outer.fineSeed[i],depth=support[v];if(!depth)continue;
    const k=3*i,j=3*v,x=out[k]-skin[j],y=out[k+1]-skin[j+1],z=out[k+2]-skin[j+2];
    const lift=depth-(x*N[j]+y*N[j+1]+z*N[j+2]);if(lift<=0)continue;
    out[k]+=lift*N[j];out[k+1]+=lift*N[j+1];out[k+2]+=lift*N[j+2];
  }
  // A suspended panel can cross another garment on a different patch of
  // skin. Include the inner fabric itself in the final contact projection.
  if(outer.pantyhose&&outer.stood){
    // At a sharp bend, adjacent samples can receive opposing offsets from
    // the two sides of a fold. Spread only the inner garment's displacement
    // across its two bank rings before enforcing the final clearance.
    even(out,outer.finePos,outer.slack,RINGS);
    tent(out,outer.slack,null,innerPos,inner.fineNormals,null,LAYER_GAP+loft,true);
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
function carry(P,seed,S,N,R,NR,mask,out,E,only=null,tick=++E.tick){
  const {a:ea,b:eb,cos,sin,at}=E;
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
      const h=q1x*bx+q1y*by+q1z*bz;let e1x=q1x-h*bx,e1y=q1y-h*by,e1z=q1z-h*bz;const l=Math.sqrt(e1x*e1x+e1y*e1y+e1z*e1z);
      if(l>1e-9){
        e1x/=l;e1y/=l;e1z/=l;
        const e2x=by*e1z-bz*e1y,e2y=bz*e1x-bx*e1z,e2z=bx*e1y-by*e1x;
        const D1x=R[u]-R[j],D1y=R[u+1]-R[j+1],D1z=R[u+2]-R[j+2],D2x=R[v]-R[j],D2y=R[v+1]-R[j+1],D2z=R[v+2]-R[j+2];
        const m11=l,m12=q2x*e1x+q2y*e1y+q2z*e1z,m22=q2x*e2x+q2y*e2y+q2z*e2z; // m21 = 0
        const g11=D1x*e1x+D1y*e1y+D1z*e1z,g21=D1x*e2x+D1y*e2y+D1z*e2z,g12=D2x*e1x+D2y*e1y+D2z*e1z,g22=D2x*e2x+D2y*e2y+D2z*e2z;
        // F = g m^-1 (times det m > 0); its rotation: atan2(F21 - F12, F11 + F22)
        const co=g11*m22+g22*m11-g21*m12,si=g21*m22+g11*m12-g12*m11,r=Math.sqrt(co*co+si*si);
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
// more below the skin. And fabric that lay on skin a raised thigh folds shut (the groin's) goes into the fold with it,
// each vertex off its own skin vertex's normal, to one side and the other: a band of it lies crumpled, and the skin
// beside the fold shows through its long faces. Such fabric spans instead (span): it goes with the fabric round it
// (even), and lies over whatever skin is under it there (tent).
// slackOf: the fabric as fitted: which vertices stand off their skin (fixed: more than SLACK over it), each vertex's
// neighbours (start, near) and faces (faceStart, round), and room for what spans as posed (mark).
const SLACK=.004,BANK=[.5,-.1],RINGS=2,FALL=1;
function slackOf(P,seed,S,N,pairs,faces,previous){
  const n=seed.length,fixed=previous?.fixed??new Uint8Array(n);
  for(let i=0,o=0;i<n;i++,o+=3){const j=3*seed[i];fixed[i]=Number((P[o]-S[j])*N[j]+(P[o+1]-S[j+1])*N[j+1]+(P[o+2]-S[j+2])*N[j+2]>SLACK);}
  if(previous)return previous;
  const start=new Uint32Array(n+1),faceStart=new Uint32Array(n+1);
  for(let e=0;e<pairs.length;e++)start[pairs[e]+1]++;
  for(const f of faces)for(const v of f)faceStart[v+1]++;
  for(let i=0;i<n;i++){start[i+1]+=start[i];faceStart[i+1]+=faceStart[i];}
  const near=new Uint32Array(start[n]),at=start.slice(0,n),round=new Uint32Array(faceStart[n]),fat=faceStart.slice(0,n);
  faces.forEach((f,k)=>{for(const v of f)round[fat[v]++]=k;});
  for(let e=0;e<pairs.length;e+=2){const a=pairs[e],b=pairs[e+1];near[at[a]++]=b;near[at[b]++]=a;}
  return {fixed,pairs,start,near,faces,faceStart,round,how:new Float32Array(n),was:new Float32Array(n),list:new Uint32Array(n),count:0,carried:new Float32Array(3*n),left:new Float32Array(n)};
}
// mark: how far each vertex spans with the skin as posed (N: its normals), into slack.how, and those that do at all
// into slack.list: wholly what stood off as fitted and what lies over skin folded shut (neighbours on the fabric whose
// skin vertices face opposite ways: in part from where they face BANK[0] alike, wholly at BANK[1]), and round those
// RINGS rings of fabric (the fold's banks), each FALL of the one before.
// In part, not at a line, and less what an elastic's groove does to it: a led leg is drawn with the grooves pressed
// into the skin, the body built again when it is let go is fitted before anything presses it, and what spans must not
// turn on the difference. N0, clean: the skin's normals as the fabric was fitted over it, as given and with nothing
// pressed into it; what the grooves took off how alike two vertices faced there is given back.
function mark(slack,seed,N,N0,clean){
  const {fixed,pairs,how,was,list,start,near}=slack,n=fixed.length;how.set(fixed);
  for(let e=0;e<pairs.length;e+=2){
    const a=pairs[e],b=pairs[e+1],i=3*seed[a],j=3*seed[b];
    const groove=N0===clean||!WHOLE.grooves[seed[a]]&&!WHOLE.grooves[seed[b]]?0:N0[i]*N0[j]+N0[i+1]*N0[j+1]+N0[i+2]*N0[j+2]-clean[i]*clean[j]-clean[i+1]*clean[j+1]-clean[i+2]*clean[j+2];
    const fold=BANK[0]+groove-(N[i]*N[j]+N[i+1]*N[j+1]+N[i+2]*N[j+2]);
    if(fold<=0)continue;
    const t=Math.min(1,fold/(BANK[0]-BANK[1]));
    const w=t*t*(3-2*t);if(w>how[a])how[a]=w;if(w>how[b])how[b]=w;
  }
  // Propagate from the few vertices on a fold, not across every pair.
  for(let ring=0;ring<RINGS;ring++){
    was.set(how);
    for(let i=0;i<n;i++)if(was[i]){
      const w=FALL*was[i];
      for(let q=start[i];q<start[i+1];q++)if(w>how[near[q]])how[near[q]]=w;
    }
  }
  let count=0;for(let i=0;i<n;i++)if(how[i]>.01)list[count++]=i;
  slack.count=count;
}
// even: such fabric goes with the fabric round it, not with the skin under it: its way from `from` (as fitted) to P
// (as carried) is evened out over its neighbours, EVEN passes (the rim, fabric on the skin, goes as carried).
const EVEN=24;
function even(P,from,slack,passes=EVEN){
  const {list,count,start,near}=slack;
  for(let pass=0;pass<passes;pass++)for(let q=0;q<count;q++){
    const i=list[q],o=3*i,a=start[i],b=start[i+1];if(a===b)continue;
    let mx=0,my=0,mz=0;for(let k=a;k<b;k++){const m=3*near[k];mx+=P[m]-from[m];my+=P[m+1]-from[m+1];mz+=P[m+2]-from[m+2];}
    const c=b-a;P[o]=from[o]+mx/c;P[o+1]=from[o+1]+my/c;P[o+2]=from[o+2]+mz/c;
  }
}
// tent: where such fabric has left its own skin (gone with the fabric round it further than SLIP[0], wholly from
// SLIP[1]) it lies over all the skin under it, not over its own skin vertex alone: the gusset is drawn over the vulva
// from thighs that have left it, and its vertices, a few millimetres apart, lie between the folds there. Each comes
// out until no skin within REACH of that line stands nearer than `clear` under it (RISE a pass at most; TENT passes:
// skin a lift brings within reach is seen by the next): out the way the fabric's own faces face, or, where the skin
// round the vertex does not face much the same way (ALIKE: the cosine), the way that skin does (crumpled fabric, its
// faces to all sides, was thrown out as shards along its own normals). sheet: hosiery, one sheet over the crotch;
// briefs end in the folds, and the fabric at their leg openings goes by the skin alone.
// What stayed by its own skin vertex lies no nearer it than `clear`, by the part it stayed: further off, that vertex's
// plane says nothing of the skin under the fabric.
// seed, skin, normals: each vertex's skin vertex and the skin as posed; used: H.vf3.start (a
// skin vertex with no face is no surface).
const SLIP=[.002,.005],TENT=3,ALIKE=.3,EDGE=.5,LAYER_GAP=.003;
function tent(P,slack,seed,skin,normals,used,clear,sheet){
  // A second fabric patch has wider cells and an accumulated stand-off.
  const REACH=seed?.007:.0105,RISE=seed?.008:.016,CELL=seed?.01:.017;
  const {list,count,carried,left,faces,faceStart,round}=slack,lo=[Infinity,Infinity,Infinity],hi=[-Infinity,-Infinity,-Infinity];let any=false;
  for(let q=0;q<count;q++){
    const o=3*list[q],dx=P[o]-carried[3*q],dy=P[o+1]-carried[3*q+1],dz=P[o+2]-carried[3*q+2];
    const t=seed?Math.min(1,Math.max(0,(Math.sqrt(dx*dx+dy*dy+dz*dz)-SLIP[0])/(SLIP[1]-SLIP[0]))):slack.how[list[q]];
    if(left[q]=t*t*(3-2*t)){any=true;for(let c=0;c<3;c++){lo[c]=Math.min(lo[c],P[o+c]);hi[c]=Math.max(hi[c],P[o+c]);}}
    if(seed&&left[q]<1){const j=3*seed[list[q]],nx=normals[j],ny=normals[j+1],nz=normals[j+2],gap=(P[o]-skin[j])*nx+(P[o+1]-skin[j+1])*ny+(P[o+2]-skin[j+2])*nz;if(gap<clear){const lift=(clear-gap)*(1-left[q]);P[o]+=lift*nx;P[o+1]+=lift*ny;P[o+2]+=lift*nz;}}
  }
  if(!any)return;
  // the skin in the fabric's box, by cell
  const m=RISE+2*CELL,nx=Math.ceil((hi[0]-lo[0]+2*m)/CELL),ny=Math.ceil((hi[1]-lo[1]+2*m)/CELL),nz=Math.ceil((hi[2]-lo[2]+2*m)/CELL),x0=lo[0]-m,y0=lo[1]-m,z0=lo[2]-m;
  const bins=nx*ny*nz,total=skin.length/3;
  if(!slack.next||slack.next.length<total)slack.next=new Int32Array(total);
  const next=slack.next;
  if(!slack.head||slack.head.length<bins)slack.head=new Int32Array(bins);
  const head=slack.head;head.fill(-1,0,bins);
  for(let v=total-1;v>=0;v--){
    const b=Math.floor((skin[3*v+1]-y0)/CELL);if(b<0||b>=ny)continue;
    const a=Math.floor((skin[3*v]-x0)/CELL),c=Math.floor((skin[3*v+2]-z0)/CELL);
    if(a<0||c<0||a>=nx||c>=nz||used&&used[v]===used[v+1])continue;
    const k=(a*ny+b)*nz+c;next[v]=head[k];head[k]=v;
  }
  // Both passes query the same 27 cells. Retain only points close enough
  // to lift the fabric, in the original order, while summing the normals.
  const candidates=[], reach2=REACH*REACH+Math.max(RISE,clear)**2;
  for(let pass=0;pass<TENT;pass++)for(let q=0;q<count;q++){
    if(!left[q])continue;
    let n=0;
    const o=3*list[q],x=P[o],y=P[o+1],z=P[o+2],ca=Math.floor((x-x0)/CELL),cb=Math.floor((y-y0)/CELL),cc=Math.floor((z-z0)/CELL);let ax=0,ay=0,az=0,high=-clear;
    // out: the way the skin round the vertex faces, all of it within CELL (a fold's two banks: out of the fold)
    for(let a=ca-1;a<=ca+1;a++)for(let b=cb-1;b<=cb+1;b++)for(let c=cc-1;c<=cc+1;c++){
      if(a<0||b<0||c<0||a>=nx||b>=ny||c>=nz)continue;
      const k=(a*ny+b)*nz+c;
      for(let r=head[k];r>=0;r=next[r]){
        const j=3*r,dx=skin[j]-x,dy=skin[j+1]-y,dz=skin[j+2]-z,d2=dx*dx+dy*dy+dz*dz;
        if(d2<=reach2)candidates[n++]=j;
        const w=1-d2/(CELL*CELL);
        if(w>0){ax+=w*normals[j];ay+=w*normals[j+1];az+=w*normals[j+2];}
      }
    }
    if(!n)continue;
    // ... or the way the fabric's own faces face there, where that is much the same way: over a fold's bank the
    // skin round the vertex faces along the fabric, and what stands through it is not lifted clear
    let fx=0,fy=0,fz=0;
    if(sheet)for(let r=faceStart[list[q]];r<faceStart[list[q]+1];r++){
      // (a face's normal: its diagonals' cross; a triangle's last corner is its third)
      const f=faces[round[r]],a=3*f[0],b=3*f[1],c=3*f[2],d=3*f[f.length-1],ux=P[c]-P[a],uy=P[c+1]-P[a+1],uz=P[c+2]-P[a+2],vx=P[d]-P[b],vy=P[d+1]-P[b+1],vz=P[d+2]-P[b+2];
      fx+=uy*vz-uz*vy;fy+=uz*vx-ux*vz;fz+=ux*vy-uy*vx;
    }
    const l=Math.sqrt(ax*ax+ay*ay+az*az),fl=Math.sqrt(fx*fx+fy*fy+fz*fz);
    if(fl>1e-12&&(l<1e-6||fx*ax+fy*ay+fz*az>ALIKE*fl*l)){ax=fx/fl;ay=fy/fl;az=fz/fl;}else if(l<1e-6)continue;else{ax/=l;ay/=l;az/=l;}
    for(let r=0;r<n;r++){
        const j=candidates[r],dx=skin[j]-x,dy=skin[j+1]-y,dz=skin[j+2]-z,h=dx*ax+dy*ay+dz*az;if(h<=high||h>=RISE)continue;
        // (in part toward the rim of its reach and toward RISE: what is drawn must not turn on a skin vertex just in or out)
        const side=Math.min(1,(1-(dx*dx+dy*dy+dz*dz-h*h)/(REACH*REACH))/EDGE),up=Math.min(1,(RISE-h)/(EDGE*RISE));if(side<=0)continue;
        const seen=(h+clear)*side*side*(3-2*side)*up*up*(3-2*up)-clear;if(seen>high)high=seen;
    }
    if(high>-clear){const lift=(high+clear)*left[q];P[o]+=lift*ax;P[o+1]+=lift*ay;P[o+2]+=lift*az;}
  }
}
const WHOLE={};
// such fabric of P (as carried from `from`, where it was fitted) drawn to span the skin as posed (S, N; mask: the skin
// vertices posed, the others as S0, N0 have them: a led leg's draw gives only the skin that moved, in arrays it
// writes again each draw)
function span(P,from,slack,seed,S,N,clear,used,sheet,mask=null,S0=null,N0=null,draw=0){
  if(mask){
    // (once a draw, `draw` its number, for every garment on the body)
    if(WHOLE.of!==S||WHOLE.over!==S0||WHOLE.draw!==draw){
      if(WHOLE.skin?.length!==S0.length){WHOLE.skin=new Float32Array(S0.length);WHOLE.normals=new Float32Array(S0.length);}
      const all=WHOLE.skin,normals=WHOLE.normals;all.set(S0);normals.set(N0);
      for(let v=0,o=0;v<mask.length;v++,o+=3)if(mask[v]){all[o]=S[o];all[o+1]=S[o+1];all[o+2]=S[o+2];normals[o]=N[o];normals[o+1]=N[o+1];normals[o+2]=N[o+2];}
      if(WHOLE.clean?.length!==N0.length){
        WHOLE.clean=new Float32Array(N0.length);WHOLE.grooves=new Uint8Array(N0.length/3);
      }
      unpressedNormals(S0,N0,WHOLE.clean,WHOLE.grooves);
      WHOLE.of=S;WHOLE.over=S0;WHOLE.draw=draw;
    }
    S=WHOLE.skin;N=WHOLE.normals;
  }
  mark(slack,seed,N,N0,mask?WHOLE.clean:N0);
  const __in=globalThis.__spans?P.slice():null;
  const {list,count,carried}=slack;
  for(let q=0;q<count;q++){const o=3*list[q];carried[3*q]=P[o];carried[3*q+1]=P[o+1];carried[3*q+2]=P[o+2];}
  even(P,from,slack);
  for(let q=0;q<count;q++){const o=3*list[q],w=slack.how[list[q]];if(w<1){P[o]=carried[3*q]+w*(P[o]-carried[3*q]);P[o+1]=carried[3*q+1]+w*(P[o+1]-carried[3*q+1]);P[o+2]=carried[3*q+2]+w*(P[o+2]-carried[3*q+2]);}}
  const __mid=globalThis.__spans?P.slice():null;
  tent(P,slack,seed,S,N,used,clear,sheet);
  if(globalThis.__spans)globalThis.__spans.set(slack,{...(globalThis.__spans.get(slack)??{}),[mask?'led':'let']:{in:__in,mid:__mid,out:P.slice(),how:slack.how.slice(),count:slack.count,list:slack.list.slice(0,slack.count),left:slack.left.slice(0,slack.count),S:S.slice(),N:N.slice()}});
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
    asset.faces.forEach((f,fi)=>{
      for(let k=0;k<f.length;k++)link(f[k],f[(k+1)%f.length],.70,fi);
      if(f.length===4){link(f[0],f[2],.32,fi);link(f[1],f[3],.32,fi);}
    });
    for(const [a,b] of asset.stitchPairs??[])link(a,b,.95);
    for(const seam of this.seams)for(const [a,b] of seam.pairs)link(a,b,1,-1,seam.side);
    this.edges=Array.from(pairs.values());
    // Course loops open more easily than the yarn running down a wale.
    // Use the panel UVs even around the foot, where the leg axis turns.
    if(this.hose)for(const e of this.edges)if(e.stiff===.70){
      const face=e.faces[0],f=asset.faces[face],uv=asset.uvs[face];
      const a=uv[f.indexOf(e.a)],b=uv[f.indexOf(e.b)],u=a[0]-b[0],v=a[1]-b[1];
      e.knit=.82+.32*v*v/(u*u+v*v+1e-12);
    }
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
    if(this.hose){
      this.runs=new StockingRuns(this);this.pulls=[];this.pull=null;
      this.wear=new Float32Array(n);
      this.wear1=new Float32Array(this.mid.n);this.wear2=new Float32Array(F.n);
      g.setAttribute('aWear',new THREE.BufferAttribute(new Float32Array(src.length),1).setUsage(THREE.DynamicDrawUsage));
      // Larger folds move the actual knit and its pick surface. Keep the fine
      // yarn relief in the shader. The phase is fixed in the cut, in metres.
      const P=this.knitRest,L=H.standard.landmarks;
      this.folds=[];
      for(let i=0;i<F.n;i++){
        const x=P[3*i],y=P[3*i+1],z=P[3*i+2];
        const knee=y-L.leftKnee.position[1], ankle=y-L.leftAnkle.position[1]-.02;
        const distance=Math.min(Math.abs(knee),1.5*Math.abs(ankle));
        if(distance>=.070)continue;
        // Shorter folds stack around an ankle. Bind phase to the cut so a
        // wrinkle cannot swim through the yarn as the joint moves.
        const winding=distance===Math.abs(knee)?knee/.029:ankle/.021;
        const phase=2*Math.PI*winding+1.45*Math.sin(36*x+13*y)+.48*Math.sin(54*z);
        const peak=.0025*(1-THREE.MathUtils.smoothstep(distance,.016,.070));
        this.folds.push({i,peak,phase});
      }
    }
    this.restSeed=this.seed.slice();this.wornSeed=this.seed.slice();this.fineWornSeed=this.fineSeed.slice();this.sections=new Map();
    this.tops=this.legCuffs?[-Infinity,-Infinity]:[-Infinity];this.measureTops();
    this.rawDrag=new THREE.Vector3();this.surfaceRevision=0;this.dirty=true;this.update();
  }
  // The source garment's fit (fitWornGarment) on the cut pattern. Its rest
  // and the skin seeds under it, then its refinement (draft) fitted the same way (fineRest, fineSeed), every
  // seam closed. this.skin is the skin of this.H.
  // A leg pose turns the legs too far for a fit bound to the coarse skin (fitGarment keeps each vertex's offset from
  // it as the pattern was cut, unturned: on a thigh raised level the fabric lies centimetres along it and off it).
  // The garment is then fitted to the body as it stood (stood.skin, the same skin vertices before the pose) and
  // carried to the pose with the skin it lies on: where it is drawn while the leg is led (bend), so letting go of
  // the leg moves no fabric (tools/check-leg-drag-page.mjs).
  fitStanding(fitted) {
    const G=this.asset,n=G.n,b=G.bind,src=this.source.src,rest=new Float32Array(3*n);
    for(let i=0;i<n;i++){const v=3*(src?src[i]:i);rest[3*i]=fitted[v];rest[3*i+1]=fitted[v+1];rest[3*i+2]=fitted[v+2];}
    const parent=this.bindingSeed??=Uint32Array.from({length:n},(_,i)=>{
      const j=9*i;let best=0;
      for(let k=1;k<3;k++)if(b[j+3+k]>b[j+3+best])best=k;
      return b[j+best];
    });
    const seed=parent.slice(),control=this.all.subarray(0,n);
    nearestSeeds(this.H,this.skin,rest,seed);
    this.correctSkin(rest,seed,control);
    // Subdivision weights never change. Resolve each fine sample's parent
    // in the control cage once, then reuse it across shapes and poses.
    this.parents??=strongestParents(this.fine,strongestParents(this.mid,control));
    const fineSeed=new Uint32Array(this.parents.length);
    for(let i=0;i<fineSeed.length;i++)fineSeed[i]=seed[this.parents[i]];
    const draft=applyRows(this.fine,applyRows(this.mid,rest,new Float32Array(3*this.mid.n)),new Float32Array(3*this.fine.n)),fineRest=draft.slice();
    // twice: in a deep crease (the groin of a leg turned in under the pelvis) the first push out from one side can
    // leave the vertex nearer the other side, under its skin; the second pass sees that side
    nearestSeeds(this.H,this.skin,fineRest,fineSeed);
    const pushed=[];
    this.correctSkin(fineRest,fineSeed,this.all,null,this.clear(),0,pushed);
    this.correctSkin(fineRest,fineSeed,pushed);this.joinSeams(fineRest,CLOSED);
    return {rest,seed,draft,fineRest,fineSeed};
  }
  fitPattern(fitted,stood=null,shape=null) {
    const posed=this.skin,posedNormals=this.skinNormals;this.stood=stood;
    if(stood){this.skin=stood.skin;this.skinNormals=stood.normals;}
    // Pose-only refits keep the garment's standing cut. Underwear can change the
    // skin beneath the same pattern, so also check its contact sites before reuse.
    const base=stood?.H??this.H.armsDown??this.H;
    let fit=this.standing;
    if(fit?.base!==base || !this.sameContacts(fit)){
      fit=this.fitStanding(fitted??fitWornGarment(this.H,this.source.asset,stood?.shape??shape));
      this.slack=slackOf(fit.fineRest,fit.fineSeed,this.skin,this.skinNormals,this.edgesOfFine(),this.fine.faces,this.slack);
      const contacts=new Float32Array(fit.fineRest.length);
      for(let i=0;i<fit.fineSeed.length;i++){
        const j=3*fit.fineSeed[i];for(let c=0;c<3;c++)contacts[3*i+c]=this.skin[j+c];
      }
      // Only the constructor takes ownership of the fit. A refit copies its result
      // into the garment, leaving the standing cut immutable even on a torn layer.
      this.standing=this.worn?{base,contacts,...fit}:{base,contacts,rest:fit.rest.slice(),seed:fit.seed.slice(),draft:fit.draft,
        fineRest:fit.fineRest.slice(),fineSeed:fit.fineSeed.slice()};
    }
    if(!stood)return fit;
    this.skin=posed;this.skinNormals=posedNormals;
    // The coarse, refined and resolved layers share the same local rotations.
    const {seed,fineSeed}=fit,E=edgePair(this.H),tick=++E.tick;
    const pose=(P,bindings)=>carry(P,bindings,stood.skin,stood.normals,posed,posedNormals,null,new Float32Array(P.length),E,null,tick);
    const rest=pose(fit.rest,seed),draft=pose(fit.draft,fineSeed),fineRest=pose(fit.fineRest,fineSeed);
    span(fineRest,fit.fineRest,this.slack,fineSeed,posed,posedNormals,this.clear(),this.H.vf3.start,this.hose,null,null,stood.normals);
    this.joinSeams(fineRest,CLOSED);
    return {rest,seed,draft,fineRest,fineSeed};
  }
  sameContacts({contacts,fineSeed}) {
    // Subtracting the pose recovers the standing coordinates to a few float ulps.
    for(let i=0;i<fineSeed.length;i++){
      const j=3*fineSeed[i];for(let c=0;c<3;c++)if(Math.abs(contacts[3*i+c]-this.skin[j+c])>1e-6)return false;
    }
    return true;
  }
  // The same garment on a reshaped body H (figure.js: a body style, band or leg change; this.skin now H's
  // skin, shape its buildBody shape). Its fit is measured again; what was done to it stays: a torn garment keeps
  // its open seams, missing faces, runs and the shift they gave its pattern, a lowered edge stays as far down
  // on the new body's charts, a detached garment stays where it lies (only colliding with the new legs). Only
  // redress() puts it back as fitted. Its pressure on the skin comes off; the next applyCuffPressure presses anew.
  refit(H,shape,stood=null) {
    this.unpress();this.H=H;this.warp=null;
    const fit=this.fitPattern(null,stood,shape),n=this.asset.n;
    this.worn.set(fit.rest);this.wornSeed.set(fit.seed);this.fineWorn.set(fit.fineRest);this.fineWornSeed.set(fit.fineSeed);
    if(this.hose)restretch(this,fit.draft);
    this.measureTops();
    const slips=[...this.sections].map(([part,s])=>[part,s.slip]);this.sections.clear();
    if(this.state==='detached'){this.legSurface=getLegCollider(H);this.freeAwake=true;this.quiet=0;return;}
    this.rest.set(this.worn);this.fineRest.set(this.fineWorn);this.restSeed.set(this.wornSeed);this.fineSeed.set(this.fineWornSeed);
    for(const [part,slip] of slips){
      if(!slip.some(Boolean))continue;
      const s=new BodySections(this,this.legCuffs?(part?-1:1):0,this.tops[part]);this.sections.set(part,s);
      s.prepareSlide(this);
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
    // figure.regenerate applies pressure before updating this layer, so avoid
    // an intermediate redraw of the same garment without its elastic.
    this.cuff=null;this.changedSection=null;this.reset(false);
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
    this.below=Y;this.fineBelow=FY;
    for(let i=0;i<Y.length;i++)Y[i]=top[part(this.wornX[i])]-Y[i];
    for(let i=0;i<FY.length;i++)FY[i]=top[part(this.fineWornX[i])]-FY[i];
    this.restTops=top;
  }
  joinSeams(P,open=this.openSeams) {
    for(const seam of this.fineSeams)if(!open.has(seam.side))for(const [a,b] of seam.pairs)for(let k=0;k<3;k++){
      const i=3*a+k,j=3*b+k;P[i]=P[j]=(P[i]+P[j])*.5;
    }
  }
  relink() {
    for(const list of this.adj)list.length=0;
    this.aliveVertex.fill(0);this.rim.fill(0);
    // Catmull-Clark keeps every control vertex at its index in the fine
    // knit. No spring or grab may keep a patch that came off the leg.
    const lost=this.runs?.gone;
    this.edges.forEach((e,i)=>{
      const alive=e.faces.filter(f=>!this.damageFaces.has(f)).length;
      this.broken[i]=Number(Boolean(lost?.[e.a]||lost?.[e.b]||e.seam && this.openSeams.has(e.seam) || e.faces.length && !alive));
      if(this.broken[i])return;
      this.adj[e.a].push([e.b,e.length]);this.adj[e.b].push([e.a,e.length]);this.aliveVertex[e.a]=this.aliveVertex[e.b]=1;
      if(alive<e.faces.length)this.rim[e.a]=this.rim[e.b]=1;
    });
  }
  drawRemainingFaces() {
    if(this.hose)this.cuffRevision=(this.cuffRevision??0)+1;
    if(!this.runs)return;
    this.runs.reindex(this);this.relink();
    const pairs=this.edgesOfFine(),{gone,broken}=this.runs;
    if(!this.runs.items.length&&this.slack.pairs===pairs)return;
    const kept=[];
    for(let k=0;k<pairs.length;k+=2){
      const a=pairs[k],b=pairs[k+1];
      if(!gone[a]&&!gone[b]&&!broken[a]&&!broken[b])kept.push(a,b);
    }
    const fixed=this.slack.fixed;
    this.slack=slackOf(this.fineRest,this.fineSeed,this.skin,this.skinNormals,
      kept.length===pairs.length?pairs:Uint32Array.from(kept),this.fine.faces);
    this.slack.fixed=fixed;
  }
  // how far over its skin the fabric lies at least
  clear() {return this.asset.cut==='thermal'?.0024:this.hose?.0015:this.briefs?.0021:.004;}
  edgesOfFine() {
    if(this.fineEdges?.faces!==this.fine.faces)this.fineEdges={faces:this.fine.faces,pairs:fineEdges(this.fine.faces)};
    return this.fineEdges.pairs;
  }
  correctSkin(P,seeds,vertices,followers,clear=this.clear(),friction=0,pushed=null) {
    const reference=this.cuffPressure&&(P===this.rest||P===this.fineRest);
    const skin=reference?this.cuffPressure.base:this.skin,N=reference?this.cuffPressure.healthyNormals:this.skinNormals,H=this.H;
    for(const i of vertices){
      const o=3*i,x=P[o],y=P[o+1],z=P[o+2],v=seeds[i]=closestSkinVertex(H,skin,x,y,z,seeds[i]),j=3*v;
      const nx=N[j],ny=N[j+1],nz=N[j+2],gap=(x-skin[j])*nx+(y-skin[j+1])*ny+(z-skin[j+2])*nz;
      if(gap<clear){
        if(pushed)pushed.push(i);
        const d=clear-gap,dx=nx*d,dy=ny*d,dz=nz*d;P[o]+=dx;P[o+1]+=dy;P[o+2]+=dz;
        if(followers)for(const a of followers){a[o]+=dx;a[o+1]+=dy;a[o+2]+=dz;}
        if(friction){
          // Coulomb limit in Verlet displacements. A small tangential step
          // sticks; beyond it the material travels, losing only mu * d.
          const Q=this.prev,vx=x-Q[o],vy=y-Q[o+1],vz=z-Q[o+2],vn=nx*vx+ny*vy+nz*vz;
          const tx=vx-vn*nx,ty=vy-vn*ny,tz=vz-vn*nz;
          const grip=this.legCuffs&&this.welt==='grip'&&this.below[i]<.032?2:1;
          const loss=Math.min(1,grip*friction*d/Math.max(1e-9,Math.sqrt(tx*tx+ty*ty+tz*tz)));
          Q[o]+=tx*loss;Q[o+1]+=ty*loss;Q[o+2]+=tz*loss;
        }
      }
    }
  }
  setColor(color) {this.mesh.material.color.set(color==='print'?'#ffffff':color);}
  // The yarn's thickness, in denier: how dense the knit reads, how far a pull must go to break it (tearReach) and how
  // far a break opens and runs (StockingRuns.open).
  setDenier(value) {
    const prior=this.denier;
    this.denier=THREE.MathUtils.clamp(value,3,150);
    this.density.value=this.denier/DENIER;
    this.stiffness=1+.32*(this.denier-20)/130+(this.asset.cut==='shape'?.18:0);
    // Dimensionless knit drag, referenced to the original 20 D stocking.
    const yarn=this.hose ? Math.sqrt(this.denier/20)-1 : 0;
    this.dragRatio=1+.14*yarn;
    // Additional spacing between garments, relative to the 20 D fit.
    this.loft=.00020*yarn;
    if(prior!==this.denier && this.hose && this.drawn){
      if(this.pantyhose)this.surfaceRevision++;
      if(this.stood||this.warp?.taut||this.active.length)this.drawSurface(this.drawn);
    }
  }
  // how much further than a 20 D knit a pull goes before this one breaks
  tearReach() {return .8+.01*Math.min(80,this.denier)+.005*Math.max(0,this.denier-80);}
  setStrainVisible(on) {this.strainUniform.value=on?1:0;}
  setVisible(on) {if(!on)this.redress();this.mesh.visible=on;}
  applyCuffPressure(skin,healthy) {
    if(!this.hose && !this.briefs || !this.cuffPressure && !this.mesh.visible)return null;
    if(!this.cuffPressure && this.briefs)this.cuffPressure=new BriefPressure(this,healthy);
    if(!this.cuffPressure) {
      // Charts measure the standing skin. Reuse them only with that exact
      // contact fit, and never transfer an earlier slide from its mutable bins.
      const charts=this.standing.charts??=this.stoodSections(healthy);
      if(!this.stood)charts.forEach((s,part)=>{
        if(!this.sections.has(part)){s.slip.fill(0);this.sections.set(part,s);}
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
    let tops=this.tops;
    if(this.stood){
      const worn=this.asStood(this.worn,this.wornSeed,healthy,this.skinNormals);
      tops=tops.map(()=>-Infinity);
      for(let i=0;i<worn.length/3;i++){const p=this.legCuffs&&this.wornX[i]<0?1:0;tops[p]=Math.max(tops[p],worn[3*i+1]);}
    }
    // A posed fit already has an immutable standing surface. Otherwise
    // snapshot it once for both legs before their pressure moves the skin.
    const skin=this.stood?.skin??(this.legCuffs?this.skin.slice():this.skin);
    const source={H:this.stood?.H??this.H,skin,asset:this.asset,pantyhose:this.pantyhose};
    return tops.map((top,part)=>new BodySections(source,this.legCuffs?(part?-1:1):0,top,this.legCuffs));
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
    if(this.wear){this.wear.fill(0);this.wearDirty=true;this.wearStart=null;}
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
    if(this.gripped&&this.localBends)for(const e of this.localBends){
      const a=3*e.a,b=3*e.b;
      e.length=Math.hypot(p[a]-p[b],p[a+1]-p[b+1],p[a+2]-p[b+2]);
    }
  }
  reset(draw=true) {
    this.gripped=false;this.active=new Uint32Array(0);
    const pressure=this.cuffPressure?.applied?this.cuffPressure:null;
    this.pos.set(pressure?.coarseRest??this.rest);this.prev.set(this.pos);
    this.mob.fill(0);this.accumulator=0;this.offset.fill(0);this.disp1.fill(0);this.disp2.fill(0);this.strain1.fill(0);
    this.finePos.set(pressure?.fineRest??this.fineRest);this.strain2.fill(0);this.strainPeak=0;this.elapsed=0;this.dirty=true;
    if(draw)this.update();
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
    const high=this.below[center] < (this.legCuffs?(this.asset.cut==='ankle'?.033:.078):.034);
    this.cuff=high && (this.hose||this.briefs) && this.state!=='detached'?{part,center,top:this.tops[part],side:this.legCuffs?(part?-1:1):0}:null;
    this.rawDrag.set(0,0,0);this.holdAge=0;this.gripped=true;this.elapsed=0;return true;
  }
  pickPatch(center) {
    this.grabVertex=center;this.grabStart=this.pos.slice();
    if(this.hose&&!this.gripped)this.wearStart=this.wear.slice();
    const radius=this.hose?.115:.135, pinWidth=this.hose?.019:.026;
    const dist=new Float32Array(this.asset.n).fill(Infinity),queue=[[center,0]];dist[center]=0;
    // lazy: a 13.5 cm neighbourhood, replace the sorted frontier with a heap for substantially denser control meshes.
    while(queue.length){
      queue.sort((a,b)=>b[1]-a[1]);const [v,d]=queue.pop();if(d>dist[v]+1e-7)continue;
      for(const [other,length] of this.adj[v]){const next=d+length;if(next<=radius && next<dist[other]-1e-7){dist[other]=next;queue.push([other,next]);}}
    }
    const old=this.active;this.falloff.fill(0);const selected=[];
    for(let i=0;i<dist.length;i++)if(dist[i]<radius){const f=1-dist[i]/radius;this.mob[i]=f*f*(3-2*f);this.falloff[i]=Math.exp(-((dist[i]/pinWidth)**2));selected.push(i);}
    for(const i of old)if(dist[i]>=radius){
      if(this.runs?.gone[i])this.mob[i]=0;
      else selected.push(i);
    }
    this.active=Uint32Array.from(selected);this.localEdges=this.edges.filter((e,i)=>!this.broken[i]&&(this.mob[e.a]||this.mob[e.b]));
    if(this.hose){
      this.localBends=this.bendLinks(.035);
      this.localEdges.push(...this.localBends);
    }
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
    const friction=this.dragRatio*(this.legCuffs && this.welt==='grip' ? 1.65 : this.asset.cut==='shape' ? 1.35 : 1);
    if(!c || this.holdAge<.18 || down<(this.legCuffs?.052:.041)*friction || down<1.30*Math.abs(this.rawDrag.x))return;
    if(!c.section) {
      const chart=this.sections.get(c.part)??new BodySections(this,c.side,c.top);
      chart.prepareSlide(this);
      this.sections.set(c.part,chart);c.section=chart;c.start=chart.slip.slice();
      const v=chart.center(this.worn[3*c.center+1],new THREE.Vector2());
      c.bin=Math.round(((Math.atan2(this.worn[3*c.center+2]-v.y,this.worn[3*c.center]-v.x)/(Math.PI*2)+1)%1)*chart.bins)%chart.bins;
    }
    const s=c.section, pull=down/friction-(this.legCuffs?.029:.022),relax=1-Math.exp(-17*dt);let moved=false;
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
    this.tears++;this.state='torn';this.drawRemainingFaces();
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
    if(!this.pull){this.pull=[];this.pull.wear=this.wearStart;this.pulls.push(this.pull);}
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
    if(pull.wear){this.wear.set(pull.wear);this.wearDirty=true;}
    for(const step of pull.reverse()){
      for(const f of step.faces)this.damageFaces.delete(f);
      this.runs.restore(step.run);
      this.shiftPattern(step.shift.map(v=>-v));
      this.state=step.state;this.tears=step.tears;
    }
    this.drawRemainingFaces();this.cuff=null;this.reset();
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
    this.freeBends=this.bendLinks(.12);
  }
  // Chords across two nearly aligned links resist sharp folds. Torn edges
  // and released wales must not be reconnected by these longer constraints.
  bendLinks(stiff) {
    const out=[],n=this.asset.n,seen=new Set(),r=this.rest;
    for(const v of this.active)for(let i=0;i<this.adj[v].length;i++)for(let j=i+1;j<this.adj[v].length;j++){
      const [a,la]=this.adj[v][i],[b,lb]=this.adj[v][j];if(la<.004||lb<.004)continue;
      if(this.hose&&(!(this.mob[a]||this.mob[b])||this.runs.released[v]||this.runs.released[a]||this.runs.released[b]))continue;
      const x=r[3*a]-r[3*b],y=r[3*a+1]-r[3*b+1],z=r[3*a+2]-r[3*b+2],length=Math.hypot(x,y,z);
      const key=Math.min(a,b)*n+Math.max(a,b);
      if(length>.955*(la+lb) && !seen.has(key)){seen.add(key);out.push({a,b,length,stiff});}
    }
    return out;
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
    if(!this.mesh.visible || dt<=0)return false;
    const falling=this.runs?.fall(this,dt)??false;
    if(!this.active.length)return falling;
    if(this.state==='detached' && !this.freeAwake){
      if(!this.gripped && this.lastWearerMatrix.equals(this.wearer.matrixWorld))return false;
      this.freeAwake=true;this.quiet=0;
    }
    this.accumulator+=Math.min(dt,1/15);
    let changed=false;
    while(this.active.length && this.accumulator+1e-10>=1/120){this.accumulator-=1/120;this.advance(1/120);changed=true;}
    if(changed)this.dirty=true;return changed||falling;
  }
  advance(dt) {
    if(this.gripped && this.state!=='detached'){this.slideCuff(dt);this.checkTension();}
    if(this.state==='detached'){this.advanceFree(dt);return;}
    const p=this.pos,q=this.prev,r=this.cuffPressure?.applied?this.cuffPressure.coarseRest:this.rest, damping=Math.exp(-(this.gripped?9:13)*this.dragRatio*dt);
    if(!this.gripped && this.elapsed>.28) {
      // With the hand gone and the elastic rebound spent, neighbouring panels
      // settle onto their fitted coordinates instead of balancing seam forces.
      const decay=Math.exp(-21*dt/this.dragRatio);let error=0;
      for(const i of this.active)for(let c=0;c<3;c++){const k=3*i+c;q[k]=p[k];p[k]=r[k]+(p[k]-r[k])*decay;}
      this.correctSkin(p,this.seed,this.active);
      for(const i of this.active){const o=3*i;error=Math.max(error,(p[o]-r[o])**2+(p[o+1]-r[o+1])**2+(p[o+2]-r[o+2])**2);}
      if(error<.00030**2)this.reset();
      return;
    }
    const rate=this.hose?135*this.stiffness:175;
    for(const i of this.active){
      const o=3*i,free=Math.min(1,Math.hypot(p[o]-r[o],p[o+1]-r[o+1],p[o+2]-r[o+2])/.035);
      for(let c=0;c<3;c++){const k=o+c,x=p[k],vel=(x-q[k])*damping;q[k]=x;p[k]=x+vel+(r[k]-x)*rate*dt*dt;}
      const e=this.mesh.matrixWorld.elements,fall=3.6*free*this.mob[i]*dt*dt;
      p[o]-=e[1]*fall;p[o+1]-=e[5]*fall;p[o+2]-=e[9]*fall;
    }
    for(let k=0;k<4;k++){
      for(const edge of this.localEdges){
        const {a,b,length,stiff}=edge,ia=3*a,ib=3*b,wa=this.mob[a],wb=this.mob[b];
        const x=p[ib]-p[ia],y=p[ib+1]-p[ia+1],z=p[ib+2]-p[ia+2],s=Math.sqrt(x*x+y*y+z*z);
        if(s<1e-8)continue;
        // Knit loops tighten continuously as they straighten. Switching abruptly
        // at 1.6× lets the same edge flip stiffness every step under a still hand.
        const k0=Math.min(.95,stiff*this.stiffness*(edge.knit??1)*(edge.retained??1));
        const taut=stiff<.1?0:this.hose?THREE.MathUtils.smoothstep(s,length,1.6*length):Number(s>1.6*length);
        const f=(k0+(.95-k0)*taut)*(s-length)/(s*(wa+wb)),pa=f*wa,pb=f*wb;
        p[ia]+=x*pa;p[ia+1]+=y*pa;p[ia+2]+=z*pa;p[ib]-=x*pb;p[ib+1]-=y*pb;p[ib+2]-=z*pb;
      }
      if(this.gripped)for(const i of this.active){
        const f=this.falloff[i];if(f<.17)continue;
        const o=3*i,w=.45*f;
        p[o]+=(this.grabStart[o]+this.hand.x-p[o])*w;p[o+1]+=(this.grabStart[o+1]+this.hand.y-p[o+1])*w;p[o+2]+=(this.grabStart[o+2]+this.hand.z-p[o+2])*w;
      }
      this.correctSkin(p,this.seed,this.active,null,this.clear(),this.hose&&k===3?.34*this.dragRatio:0);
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
    }else if(this.hose&&!this.cuff){
      // Count the peak extension of a pull once. Holding a still hand for
      // longer or drawing more frames must not abrade the knit indefinitely.
      for(const e of this.localEdges){
        if(!e.knit||e.length<.004)continue;
        const a=3*e.a,b=3*e.b,x=p[a]-p[b],y=p[a+1]-p[b+1],z=p[a+2]-p[b+2];
        const stretch=Math.sqrt(x*x+y*y+z*z)/e.length;
        if(stretch<=1.15)continue;
        const dose=.28*THREE.MathUtils.smoothstep(stretch,1.15,1.80)/this.tearReach();
        for(const i of [e.a,e.b]){
          const mark=Math.min(1,this.wearStart[i]+dose);
          if(mark>this.wear[i]+.0001){this.wear[i]=mark;this.wearDirty=true;}
        }
      }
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
    if(this.wearDirty){
      applyRows(this.mid,this.wear,this.wear1,1);applyRows(this.fine,this.wear1,this.wear2,1);
      const attr=this.mesh.geometry.attributes.aWear;
      for(let r=0;r<this.src.length;r++)attr.array[r]=this.wear2[this.src[r]];
      attr.needsUpdate=true;this.wearDirty=false;
    }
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
  // Compression along a wale releases yarn into a ridge. Use undeformed
  // lengths and the live cloth, so a rigidly turned leg never wrinkles.
  foldSurface(P,warp){
    // A local pull must not activate the resting pose's compression on the
    // other leg. Only a change of pose carries the entire knit along.
    const local=!this.stood&&!warp?.taut&&this.state!=='detached';
    const out=this.folded??=new Float32Array(P.length),{start,near}=this.slack;
    const rest=local?(this.cuffPressure?.applied?this.cuffPressure.fineRest:this.fineRest):this.knitRest;
    out.set(P);
    for(const {i,peak,phase} of this.folds){
      if(this.runs.gone[i] || (local&&!this.dyn2.mask[i]))continue;
      const o=3*i;let length=0,now=0;
      for(let k=start[i];k<start[i+1];k++){
        const v=near[k],j=3*v;
        if(this.runs.gone[v])continue;
        const x=rest[o]-rest[j],y=rest[o+1]-rest[j+1],z=rest[o+2]-rest[j+2];
        if(y*y<.5*(x*x+z*z))continue;
        const dx=P[o]-P[j],dy=P[o+1]-P[j+1],dz=P[o+2]-P[j+2];
        length+=x*x+y*y+z*z;now+=dx*dx+dy*dy+dz*dz;
      }
      if(length<1e-12||now>=length*.90)continue;
      const compression=THREE.MathUtils.smoothstep(1-Math.sqrt(now/length),.05,.31);
      // Compress adjacent courses into a main ridge and a smaller return
      // fold. Heavier yarn produces a wider crest rather than a sharper tip.
      const angle=phase+.56*compression*Math.sin(.47*phase);
      const wave=.5+.5*Math.cos(angle);
      const ridge=wave*wave+(this.dragRatio-1)*wave*(1-wave);
      const returnFold=.5-.5*Math.cos(2*angle+.76);
      const lift=peak*compression*(ridge+.32*compression*(1-ridge)*returnFold*returnFold);
      const s=this.fineSeed[i],j=3*s,N=warp?.mask[s]?warp.NR3:this.skinNormals;
      out[o]+=N[j]*lift;out[o+1]+=N[j+1]*lift;out[o+2]+=N[j+2]*lift;
    }
    return out;
  }
  // P: the refined fabric in the rest frame. While the legs react to a pull (warp, set by figure.js) the
  // fabric that lies on them is drawn where its skin is drawn; a loose garment is not on the body.
  // again: the fabric P as it was last drawn (redraw). When only the skin vertices warp.changed moved since
  // that draw (figure.js: the lower tissue swinging under legs otherwise at rest), only the fabric on them is bent
  // again, and only its normals, its neighbours' and their buffer rows are rewritten: the sums run in the order of
  // the whole pass, so the result is the same to the bit (tools/check-soft-lower.mjs).
  drawSurface(P,again=false){
    const warp=this.state==='detached'?null:this.warp??null,hand=Boolean(warp?.hand);
    const part=again&&!this.dirty&&warp?.changed&&!hand&&!this.drawnHand&&this.drawnWarp===warp.version-1?this.partOf(warp):null;
    this.drawn=P;this.drawnWarp=warp?warp.version:-1;this.drawnHand=hand;this.drawnPart=part?part.rows.length:0; // rows rewritten, 0: all
    if(part&&!part.bend.length)return;
    if(warp)P=this.bend(P,warp,part?.bend);
    if(this.hose&&(this.stood||warp?.taut||this.active.length))P=this.foldSurface(P,warp);
    if(!part)this.tent(P,hand?warp:null);
    const g=this.mesh.geometry,a=g.attributes,N=this.fineNormals,src=this.src,pa=a.position.array,na=a.normal.array;
    if(part){
      accumulateNormals(this.fine.faces,part.faces,P,N,part.verts);
      const sphere=g.boundingSphere,c=sphere.center;let r2=sphere.radius*sphere.radius;
      for(let q=0;q<part.rows.length;q++){const i=part.rows[q],s=3*src[i],o=3*i;
        pa[o]=P[s];pa[o+1]=P[s+1];pa[o+2]=P[s+2];na[o]=N[s];na[o+1]=N[s+1];na[o+2]=N[s+2];
        const x=P[s]-c.x,y=P[s+1]-c.y,z=P[s+2]-c.z;
        r2=Math.max(r2,x*x+y*y+z*z);
      }
      sphere.radius=Math.sqrt(r2);
      // Preserve a pending full update if several changes precede a render.
      for(const attr of [a.position,a.normal])for(const r of part.ranges)
        if(!attr.updateRanges.some(s=>s.start<=r.start&&s.start+s.count>=r.start+r.count))attr.addUpdateRange(r.start,r.count);
    }else{
      accumulateNormals(this.fine.faces,null,P,N,this.all);
      let x0=Infinity,y0=Infinity,z0=Infinity,x1=-Infinity,y1=-Infinity,z1=-Infinity;
      for(let i=0;i<src.length;i++){const v=src[i],s=3*v,o=3*i;
        const x=P[s],y=P[s+1],z=P[s+2];
        pa[o]=x;pa[o+1]=y;pa[o+2]=z;na[o]=N[s];na[o+1]=N[s+1];na[o+2]=N[s+2];
        x0=Math.min(x0,x);y0=Math.min(y0,y);z0=Math.min(z0,z);
        x1=Math.max(x1,x);y1=Math.max(y1,y);z1=Math.max(z1,z);
        if(!again)a.aStrain.array[i]=this.strain2[v];
      }
      if(!again)a.aStrain.needsUpdate=true;
      for(const attr of [a.position,a.normal]){attr.clearUpdateRanges();attr.addUpdateRange(0,attr.array.length);}
      // Conservative pick bound from the upload pass. Ray hits still use triangles.
      const sphere=g.boundingSphere??=new THREE.Sphere();
      sphere.center.set((x0+x1)*.5,(y0+y1)*.5,(z0+z1)*.5);
      sphere.radius=.5*Math.hypot(x1-x0,y1-y0,z1-z0);
    }
    a.position.needsUpdate=a.normal.needsUpdate=true;
  }
  // A quad is drawn as two triangles along its first diagonal. Where a hand holds the tissue (bend: over) the skin
  // under a quad is gathered and turned until one corner stands over a ridge between the other three: along the
  // lower diagonal the quad would pass under that ridge (each corner clear of its own skin vertex, the skin showing
  // in the middle of the face). There it is drawn along the diagonal that stands further out, and again along the
  // first when the hand lets go. warp: the held tissue's, null without a hand.
  // lazy: a ridge of skin sharper than a face is wide (a pinch fold under 4 mm across a 5 mm face) still shows by a
  // fraction of a millimetre between the face's corners; refine the fabric under the hand if that is seen.
  tent(P,warp){
    const F=this.fine.faces,was=this.tented??=[],now=[],over=this.over,seed=this.fineSeed,slot=this.drawSlot??this.slot;
    const {faceStart,round}=this.slack;
    if(warp&&this.held)for(const i of this.contactPatch)for(let k=faceStart[i];k<faceStart[i+1];k++){
      const f=round[k],q=F[f];
      if(q.length!==4||slot[f]<0||q.find(v=>over[v])!==i)continue;
      const a=3*q[0],b=3*q[1],c=3*q[2],d=3*q[3],N=warp.NR3;let nx=0,ny=0,nz=0;
      for(const v of q){const j=3*seed[v];nx+=N[j];ny+=N[j+1];nz+=N[j+2];}
      // On a skewed patch the diagonals cross away from their midpoints.
      // Measure their separation on their common perpendicular, oriented
      // outwards by the four skin normals. Switch for a ridge over 0.1 mm.
      const ux=P[c]-P[a],uy=P[c+1]-P[a+1],uz=P[c+2]-P[a+2],vx=P[d]-P[b],vy=P[d+1]-P[b+1],vz=P[d+2]-P[b+2];
      const x=uy*vz-uz*vy,y=uz*vx-ux*vz,z=ux*vy-uy*vx;
      const h=(P[b]-P[a])*x+(P[b+1]-P[a+1])*y+(P[b+2]-P[a+2])*z;
      if(h*Math.sign(x*nx+y*ny+z*nz)>.0001*Math.sqrt(x*x+y*y+z*z))now.push(f);
    }
    if(now.length===was.length&&now.every((f,k)=>f===was[k]))return;
    const index=this.mesh.geometry.index,I=index.array;
    let lo=I.length,hi=0;
    for(const f of was){const o=slot[f],b=I[o],c=I[o+1],d=I[o+2],a=I[o+5];I[o]=a;I[o+1]=b;I[o+2]=c;I[o+3]=a;I[o+4]=c;I[o+5]=d;lo=Math.min(lo,o);hi=Math.max(hi,o+6);}
    for(const f of now){const o=slot[f],a=I[o],b=I[o+1],c=I[o+2],d=I[o+5];I[o]=b;I[o+1]=c;I[o+2]=d;I[o+3]=b;I[o+4]=d;I[o+5]=a;lo=Math.min(lo,o);hi=Math.max(hi,o+6);}
    index.addUpdateRange(lo,hi-lo);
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
    if(this.hose&&this.stood)for(const {i} of this.folds){
      const {start,near}=this.slack;
      for(let k=start[i];k<start[i+1];k++)if(on[seed[near[k]]]){moved[i]=1;break;}
    }
    for(const f of faces)if(f.some(v=>moved[v]))for(const v of f)near[v]=1;
    for(let i=0;i<n;i++)if(near[i])verts.push(i);
    for(let k=0;k<faces.length;k++)if(faces[k].some(v=>near[v]))list.push(k);
    for(let r=0;r<this.src.length;r++)if(near[this.src[r]])rows.push(r);
    // Merge short gaps so an island boundary does not turn one patch into many bufferSubData calls.
    const ranges=[];
    for(const r of rows){
      const prev=ranges.at(-1);
      if(prev && 3*r<=prev.start+prev.count+192)prev.count=3*r+3-prev.start;
      else ranges.push({start:3*r,count:3});
    }
    return this.part={changed,mask,all:faces,revision:this.surfaceRevision,bend:Uint32Array.from(bend),verts:Uint32Array.from(verts),faces:Uint32Array.from(list),rows:Uint32Array.from(rows),ranges};
  }
  redraw() {if(this.drawn)this.drawSurface(this.drawn,true);}
  // Each fine vertex carried with the skin vertex it lies on, to where that skin is drawn (carry).
  bend(P,{D3,R3,NR3,mask,hand,taut,version},only=null) {
    if(this.bent?.length!==P.length)this.bent=new Float32Array(P.length);
    const out=this.bent,seed=this.fineSeed;
    // only: the fine vertices to bend again (drawSurface), the others kept from the last draw
    carry(P,seed,this.skin,this.skinNormals,R3,NR3,mask,out,edgePair(this.H),only);
    // a leg led (figure.js): the fabric that stood clear of the skin is drawn taut over it as it is drawn, as fitPattern
    // leaves it once the leg is let go
    if(taut&&P.length===3*seed.length){
      span(out,P,this.slack,seed,R3,NR3,this.clear(),this.H.vf3.start,this.hose,mask,this.skin,this.skinNormals,version);
      const under=this.layering?.under;
      if(under?.drawnWarp===version)tent(out,this.slack,null,under.bent,under.fineNormals,null,LAYER_GAP+this.loft+under.loft,true);
      this.joinSeams(out);
    }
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
        const over=this.over??=new Float32Array(seed.length);
        for(let i=0,o=0;i<seed.length;i++,o+=3){
          const s=seed[i];
          over[i]=mask[s]&&(probe[o]!==out[o]||probe[o+1]!==out[o+1]||probe[o+2]!==out[o+2])?1:0;if(over[i])own.push(i);
        }
        // Traverse the contacted rings only. The fourth ring can receive
        // normal displacement but has no sideways correction of its own.
        const {start,near}=this.slack,patch=this.contactPatch=own.slice();
        for(let ring=1,at=0;ring<4;ring++){
          const end=patch.length;
          for(;at<end;at++){
            const v=patch[at];
            for(let k=start[v];k<start[v+1];k++){
              const i=near[k];if(over[i])continue;
              over[i]=1-ring*.25;patch.push(i);
            }
          }
        }
        for(let i=0,o=0;i<seed.length;i++,o+=3){
          const s=seed[i],j=3*s,nx=NR3[j],ny=NR3[j+1],nz=NR3[j+2];
          let x=out[o]-R3[j],y=out[o+1]-R3[j+1],z=out[o+2]-R3[j+2];const h=x*nx+y*ny+z*nz,w=mask[s]?over[i]:0;
          if(w>0){x-=w*(x-h*nx);y-=w*(y-h*ny);z-=w*(z-h*nz);out[o]=R3[j]+x;out[o+1]=R3[j+1]+y;out[o+2]=R3[j+2]+z;}
          room[i]=mask[s]?Math.max(0,h-HELD):0;drop[i]=over[i]===1?room[i]:0;
        }
        for(let ring=0;ring<4;ring++){
          next.set(drop);
          for(const i of patch)if(drop[i]){
            const spread=.6*drop[i];
            for(let k=start[i];k<start[i+1];k++){const j=near[k];if(next[j]<spread)next[j]=spread;}
          }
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
          // A glancing projection can slide a corner past the skin ridge it
          // covered. When clearance runs out, pin to the contact normal
          // instead of retaining the tangential offset across the crease.
          if(d<.0001)for(let k=0;k<3;k++)out[o+k]=R3[j+k]+.0001*NR3[j+k];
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
