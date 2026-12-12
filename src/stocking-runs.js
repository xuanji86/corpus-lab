// Damage to a stocking, kept as a mask in the knit's own pattern (its texture coordinates), so it stays with the
// stocking: on another body, lowered, pulled or lying on the floor it is the same damage in the same loops.
// A broken loop opens a hole and releases a run along its wale. Each run has its own frame at the break: t across
// the wales, s along them (the run), and the depth k = t x s. On the leg the run is vertical and t horizontal;
// where the knit lies flat (the sole, the top of the foot) the wale is the pattern's own v direction.
// The mask holds three fields of the damage, each a distance in metres about an edge at one half:
//   R  the opening: the loops are broken and their yarn is gone. Its edge is torn, not drawn: uneven at every scale
//   G  the ladder: the wales released above and below the opening; the floats between their neighbours remain
//   B  the band between the two yarns left across the opening (they lie on its edges)
// A piece the openings cut off from the rest, lying on one side of the leg, has nothing to hold it and is gone
// (detach): its texels read as opening without yarns, its triangles are not drawn.
// The shader reads the fields and draws what is finer than a texel itself, loop by loop: ragged ends, the floats
// of a ladder, the yarn gathered beside an edge, the shadow of the edge on the skin. The opening also removes real
// triangles.
// The two legs are knitted from one pattern (the same texture coordinates), so the mask is two patterns wide:
// the leg on -x in its left half, the leg on +x in its right half. Which leg a point of the knit is on is read in
// the natural stance (aKnitSide, Legwear.fineWornX): in another stance a thigh can reach across the middle.
import {BufferAttribute,BufferGeometry,DataTexture,DoubleSide,LinearFilter,Matrix4,Mesh,MeshStandardMaterial,RGBAFormat,UnsignedByteType,Vector3,Triangle} from '../public/vendor/three-r170/three.module.min.js';
import {surfaceGrid,nearestOn} from './surface.js';

// metres: across the opening's and the ladder's field, across the band's field
const SPAN=.012,BAND=.006;
// metres outside an opening's edge where the loops no longer hold: a bridge of knit narrower than twice this parts.
// And how one-sided a cut-off piece must lie to come away (|sum of its triangles' normals| / its area: 1 flat, .64 half
// round a leg, 0 all round it).
const FRAY=.0015,LOOSE=.5;
// lazy: 1024 texels a side (about .9 mm on the stockings and the pantyhose); size it from knitScale for a pattern laid out much larger.
const SIZE=1024,WIDE=2*SIZE;

const phaseX=(r,y)=>r.rx*Math.exp(-.45*Math.abs(y/r.ry))*(.085*Math.sin(2.3*y/r.ry+r.seed)+.045*Math.sin(5.7*y/r.ry));
const lattice=(i,j,k)=>{let h=Math.imul(i,374761393)^Math.imul(j,668265263)^Math.imul(k,1274126177);h=Math.imul(h^h>>>13,1274126177);return ((h^h>>>16)>>>0)/4294967296;};
const ease=t=>t*t*(3-2*t);
// value noise in -1..1, one cell per `scale` metres
function noise(p,scale) {
  const x=p.x/scale,y=p.y/scale,z=p.z/scale,i=Math.floor(x),j=Math.floor(y),k=Math.floor(z),u=ease(x-i),v=ease(y-j),w=ease(z-k);
  const row=(dj,dk)=>lattice(i,j+dj,k+dk)*(1-u)+lattice(i+1,j+dj,k+dk)*u;
  return 2*((row(0,0)*(1-v)+row(1,0)*v)*(1-w)+(row(0,1)*(1-v)+row(1,1)*v)*w)-1;
}
const offset=new Vector3();
// The opening of run r at point p of the knit at rest, into out: hole (metres outside its edge, negative inside) and
// band (metres inside the band between the two cross yarns). side: p's leg (the sign of its aKnitSide). False where
// the run does not reach.
function measure(r,p,side,out) {
  const d=offset.subVectors(p,r.c),y=d.dot(r.s);
  if(side*r.side<=0 || Math.abs(d.dot(r.k))>.047 || y>r.top+r.ry+.03 || y< -r.bottom-r.ry-.03)return false;
  const x=d.dot(r.t)-phaseX(r,y);
  if(Math.abs(x)>1.5*r.rx+.03)return false;
  const u=x/r.rx,v=y/r.ry,a=Math.atan2(v,u);
  const rho=Math.hypot(u,v)/(1+.048*Math.sin(3*a+r.seed)+.036*Math.sin(7*a-1.3*r.seed)+.018*Math.sin(13*a+r.seed));
  // along the ray from the break; then the tear's own unevenness, which belongs to the place and stays as the hole
  // grows (only looked up near the edge: further in or out the field is at its end either way)
  const rough=.09*r.rx+.0018+.07*r.rx+.001;
  out.hole=rho>1e-3?Math.hypot(x,y)*(1-1/rho):-Math.min(r.rx,r.ry);
  if(Math.abs(out.hole)<SPAN/2+rough)out.hole+=.09*r.rx*noise(p,.022)+(.0018+.07*r.rx)*noise(p,.009)+.001*noise(p,.0035);
  const lo=r.ry*(-.59+.065*Math.sin(x/r.rx+r.seed)),hi=r.ry*(.51+.054*Math.cos(1.6*x/r.rx-r.seed));
  out.band=Math.min(y-lo,hi-y);
  return true;
}
// The ladder of run r at (u, v) of the pattern: metres outside its edge, negative inside. Released wales follow the
// pattern's v from each end of the opening: as wide as the opening where they leave it, then a few wales to a
// pointed end. Straight in the pattern, so the mask holds a narrow one evenly along its length.
function ladder(r,u,v) {
  const across=Math.abs(u-r.u)*r.perU,along=(v-r.v)*r.perV,start=.66*r.ry,ay=Math.abs(along),length=along>0?r.top:r.bottom;
  const t=Math.min(1,Math.max(0,(ay-start)/length));
  const half=Math.max(r.narrow,r.rx*(.07+.65*Math.exp(-6*t)))*Math.min(1,Math.sqrt(10*(1-t)));
  return Math.max(across-half,start-ay,ay-start-length);
}
const UP=new Vector3(0,1,0);
// The run's frame at point c of the knit at rest, n the skin normal there: s along the wale (the pattern's v
// direction on the nearest triangle; up a leg, toward the toes on a foot), t across it, k their normal. And where c
// lies in the pattern: (u, v) on a mask texel's centre line, the metres there per unit of u and of v (perV signed:
// positive where v runs along s), the half-width of the narrowest ladder the mask holds there, and with S (each
// drawn vertex's aKnitSide) the leg c is on.
function runFrame(layer,c,n,S) {
  const I=layer.wholeIndex,P=layer.mesh.geometry.attributes.aKnitRest,uv=layer.mesh.geometry.attributes.uv,a=new Vector3(),b=new Vector3(),e=new Vector3();
  let best=Infinity,face=0;
  for(let k=0;k<I.length;k+=3){a.fromBufferAttribute(P,I[k]).add(b.fromBufferAttribute(P,I[k+1])).add(e.fromBufferAttribute(P,I[k+2])).multiplyScalar(1/3);const d=a.distanceToSquared(c);if(d<best){best=d;face=k;}}
  const [i,j,k]=[I[face],I[face+1],I[face+2]],p0=new Vector3().fromBufferAttribute(P,i),e1=a.fromBufferAttribute(P,j).sub(p0),e2=b.fromBufferAttribute(P,k).sub(p0);
  const du1=uv.getX(j)-uv.getX(i),dv1=uv.getY(j)-uv.getY(i),du2=uv.getX(k)-uv.getX(i),dv2=uv.getY(k)-uv.getY(i),det=du1*dv2-du2*dv1;
  let s=UP.clone(),u=uv.getX(i),v=uv.getY(i),perU=1,perV=1;
  if(Math.abs(det)>1e-12) {
    const wale=e2.clone().multiplyScalar(du1).addScaledVector(e1,-du2).divideScalar(det),course=e1.clone().multiplyScalar(dv2).addScaledVector(e2,-dv1).divideScalar(det);
    // c in the triangle's own plane (least squares on its two edges), then in the pattern
    const d=e.subVectors(c,p0),a11=e1.dot(e1),a12=e1.dot(e2),a22=e2.dot(e2),b1=d.dot(e1),b2=d.dot(e2),q=a11*a22-a12*a12;
    if(q>1e-18){const f=(b1*a22-b2*a12)/q,g=(a11*b2-a12*b1)/q;u+=f*du1+g*du2;v+=f*dv1+g*dv2;}
    perU=course.length();perV=wale.length();
    wale.addScaledVector(n,-wale.dot(n));
    if(wale.lengthSq()>1e-12){const sign=Math.abs(wale.y)>.3*wale.length()?Math.sign(wale.y):Math.sign(wale.z)||1;s=wale.normalize().multiplyScalar(sign);perV*=sign;}
  }
  const t=new Vector3().crossVectors(s,n);if(t.lengthSq()<1e-12)t.set(1,0,0);t.normalize();
  return {t,s,k:new Vector3().crossVectors(t,s),side:S?Math.sign(S[i]+S[j]+S[k])||1:0,u:(Math.floor(u*SIZE)+.5)/SIZE,v,perU,perV,narrow:Math.max(.0011,1.5*perU/SIZE)};
}
const blank=()=>{const t=new DataTexture(new Uint8Array(4),1,1,RGBAFormat,UnsignedByteType);t.needsUpdate=true;return t;};

// The freed knit keeps its drawn tessellation. A UV seam has several render
// vertices but only one particle. Each edge resists stretch and its opposite
// corners weakly resist folding, as in the larger detached panels.
const GAP=.00065, REACH=.009, CELL=.009;
const cell=(x,y,z)=>(x*4096+y)*4096+z;
class Scrap {
  constructor(mesh,vertices,particles,dir,denier) {
    this.mesh=mesh;this.vertices=vertices;this.pos=particles;
    const edges=new Map(),opposite=new Map(),n=particles.length;
    this.links=particles.map((_,i)=>new Set([i]));
    for(let j=0;j<vertices.length;j+=3)for(let k=0;k<3;k++){
      const a=vertices[j+k],b=vertices[j+(k+1)%3],c=vertices[j+(k+2)%3],key=Math.min(a,b)*n+Math.max(a,b);
      if(edges.has(key)){
        const d=edges.get(key).other;
        opposite.set(key,{a:c,b:d,length:particles[c].distanceTo(particles[d]),stiff:.055+.05*denier/150});
      }else{
        edges.set(key,{a,b,other:c,length:particles[a].distanceTo(particles[b]),stiff:.81});
        this.links[a].add(b);this.links[b].add(a);
      }
    }
    this.constraints=[...edges.values(),...opposite.values()];
    const centre=mesh.position;
    // The torn edge leaves the skin before the far edge.
    this.prev=particles.map(p=>p.clone().addScaledVector(dir,-Math.max(.04,.32+5*(p.y-centre.y))/120));
    this.frame=new Matrix4();this.inverse=new Matrix4();this.quiet=0;this.down=false;
    this.last=particles.map(p=>p.clone());
    this.next=new Int32Array(n);this.bins=new Map();
    this.normal=new Vector3();this.delta=new Vector3();this.point=new Vector3();this.hit=new Float64Array(5);
  }
  // Non-neighbour point/triangle contact. A folded point stays on the side
  // from which it approached, with its correction shared by the three corners.
  separate() {
    const {vertices:I,pos:P,prev:Q,next,bins,links,normal,point,delta}=this;
    bins.clear();
    for(let i=0;i<P.length;i++){
      const p=P[i],k=cell(Math.floor(p.x/CELL),Math.floor(p.y/CELL),Math.floor(p.z/CELL));
      next[i]=bins.get(k)??-1;bins.set(k,i);
    }
    const tri=new Triangle(),pad=2*GAP;
    for(let k=0;k<I.length;k+=3){
      const a=I[k],b=I[k+1],c=I[k+2],A=P[a],B=P[b],C=P[c];
      const x0=Math.floor((Math.min(A.x,B.x,C.x)-pad)/CELL),x1=Math.floor((Math.max(A.x,B.x,C.x)+pad)/CELL);
      const y0=Math.floor((Math.min(A.y,B.y,C.y)-pad)/CELL),y1=Math.floor((Math.max(A.y,B.y,C.y)+pad)/CELL);
      const z0=Math.floor((Math.min(A.z,B.z,C.z)-pad)/CELL),z1=Math.floor((Math.max(A.z,B.z,C.z)+pad)/CELL);
      tri.a=A;tri.b=B;tri.c=C;
      for(let x=x0;x<=x1;x++)for(let y=y0;y<=y1;y++)for(let z=z0;z<=z1;z++)for(let i=bins.get(cell(x,y,z))??-1;i>=0;i=next[i]){
        if(links[i].has(a)||links[i].has(b)||links[i].has(c))continue;
        const p=P[i];tri.closestPointToPoint(p,point);
        if(p.distanceToSquared(point)>=pad*pad||!tri.getBarycoord(point,delta))continue;
        tri.getNormal(normal);
        if(normal.dot(Q[i])<normal.dot(Q[a]))normal.negate();
        const lift=(pad-normal.dot(p)+normal.dot(point))/(1+delta.lengthSq());
        p.addScaledVector(normal,lift);A.addScaledVector(normal,-lift*delta.x);B.addScaledVector(normal,-lift*delta.y);C.addScaledVector(normal,-lift*delta.z);
      }
    }
  }
  // Only bin the body patch that can meet this scrap. The first n1 vertices
  // of the fine skin are its smoothed level-1 vertices, including live leg offsets.
  contactPatch(layer) {
    const {H,skin,warp}=layer,at=this.point.copy(this.mesh.position).applyMatrix4(this.inverse);
    if(this.grid&&this.H===H&&this.warp===warp&&at.distanceToSquared(this.centre)<.025**2&&this.radius>=this.mesh.geometry.boundingSphere.radius)return;
    this.H=H;this.warp=warp;this.centre=at.clone();this.radius=this.mesh.geometry.boundingSphere.radius+.008;
    const R=this.radius+.025+2*REACH,points=this.body??=new Float32Array(3*H.n1);
    points.set(skin.subarray(0,points.length));
    if(warp)for(let i=0;i<H.n1;i++)if(warp.mask[i]){
      const j=3*i;points[j]=warp.R3[j];points[j+1]=warp.R3[j+1];points[j+2]=warp.R3[j+2];
    }
    this.grid=surfaceGrid(points,H.faces1,v=>Math.abs(points[3*v]-at.x)<R&&Math.abs(points[3*v+1]-at.y)<R&&Math.abs(points[3*v+2]-at.z)<R,REACH);
  }
  step(layer,dt) {
    const {mesh,pos:P,prev:Q,last,frame,inverse,hit,point,normal,delta}=this;
    if(this.down&&this.H===layer.H&&this.warp===layer.warp&&frame.equals(layer.mesh.matrixWorld))return false;
    frame.copy(layer.mesh.matrixWorld);inverse.copy(frame).invert();this.contactPatch(layer);
    const floor=layer.H.floorY+GAP,loss=Math.exp(-4*dt);
    for(let i=0;i<P.length;i++){
      last[i].copy(P[i]);delta.subVectors(P[i],Q[i]).multiplyScalar(loss);Q[i].copy(P[i]);
      P[i].add(delta);P[i].y-=9.81*dt*dt;
    }
    let moving=0,touch=false;
    for(let pass=0;pass<5;pass++){
      for(const {a,b,length,stiff} of this.constraints){
        delta.subVectors(P[b],P[a]);const d=delta.length();if(d<1e-9)continue;
        const k=.5*stiff*(d-length)/d;
        P[a].addScaledVector(delta,k);P[b].addScaledVector(delta,-k);
      }
      if(pass===4)this.separate();
      if(pass<3)continue;
      for(let i=0;i<P.length;i++){
        const p=P[i],q=Q[i];
        // Sample long steps through the local skin patch too. A fast-moving
        // particle otherwise crosses the shell between the two end positions.
        const steps=pass===3?Math.max(1,Math.ceil(p.distanceTo(last[i])/REACH)):1;
        for(let k=1;k<=steps;k++){
          point.lerpVectors(last[i],p,k/steps).applyMatrix4(inverse);
          if(!nearestOn(this.grid,point.x,point.y,point.z,REACH,hit,true)||hit[1]>=GAP)continue;
          normal.fromArray(hit,2).transformDirection(frame);
          const remaining=delta.subVectors(p,last[i]).dot(normal)*(1-k/steps);
          p.addScaledVector(normal,Math.max(0,GAP-hit[1]-remaining));
          delta.subVectors(p,q);q.copy(p).addScaledVector(delta,-.85).addScaledVector(normal,.85*delta.dot(normal));touch=true;
          break;
        }
        if(p.y<floor){
          p.y=q.y=floor;q.x=p.x+.28*(q.x-p.x);q.z=p.z+.28*(q.z-p.z);touch=true;
        }
        if(pass===4)moving+=p.distanceToSquared(last[i]);
      }
    }
    // Q contains friction impulses. Sleep on actual RMS motion of the knit.
    this.quiet=touch&&moving<P.length*.00007**2?this.quiet+dt:0;this.down=this.quiet>.08;
    mesh.position.set(0,0,0);for(const p of P)mesh.position.add(p);mesh.position.divideScalar(P.length);
    const g=mesh.geometry,a=g.attributes.position;
    for(let i=0;i<a.count;i++){
      const p=P[this.vertices[i]];a.setXYZ(i,p.x-mesh.position.x,p.y-mesh.position.y,p.z-mesh.position.z);
    }
    a.needsUpdate=true;g.computeVertexNormals();g.computeBoundingSphere();
    return true;
  }
}

export class StockingRuns {
  constructor(layer) {
    this.items=[];this.current=null;this.aim=new Vector3();this.mask={value:blank()};this.knit={value:null};
    this.pieces=new Set();
    // The knit's own frame: the stocking as first fitted. Runs stay put in it when the stocking is refitted to
    // another body (Legwear.refit), so their holes and ladders keep their faces and yarn.
    this.rest=new BufferAttribute(new Float32Array(3*layer.src.length),3);this.worn=layer.worn.slice();
    layer.src.forEach((v,i)=>{const k=3*v;this.rest.setXYZ(i,...layer.fineWorn.subarray(k,k+3));});
    layer.mesh.geometry.setAttribute('aKnitRest',this.rest);
    this.side=new BufferAttribute(new Float32Array(layer.src.length),1);layer.mesh.geometry.setAttribute('aKnitSide',this.side);
    // per vertex of the knit (a drawn vertex's is layer.src): within FRAY of an opening; of a piece that came away
    this.broken=new Uint8Array(layer.finePos.length/3);this.gone=new Uint8Array(this.broken.length);
    this.released=new Float32Array(layer.asset.n);
  }
  // Each drawn vertex's leg, once the layer has measured its sides (after this is constructed).
  sides(layer) {
    if(this.sided)return this.side.array;
    layer.src.forEach((v,i)=>{this.side.array[i]=layer.fineWornX[v];});
    this.side.needsUpdate=this.sided=true;return this.side.array;
  }
  hitPoint(hit,out) {
    const f=hit.face;
    return Triangle.getInterpolatedAttribute(this.rest,f.a,f.b,f.c,hit.barycoord,out);
  }
  grab(layer,center,hit) {
    if(hit)this.hitPoint(hit,this.aim);else this.aim.fromArray(this.worn,3*center);
    let best=.011;this.current=null;const m={},side=layer.wornX[center];
    for(const r of this.items) {
      if(!measure(r,this.aim,side,m))continue;
      const distance=Math.abs(m.hole);
      if(distance<best){this.current=r;best=distance;}
    }
    return Boolean(this.current);
  }
  // The direction a new run at the aim will take (the current run's, when it grows).
  wale(layer) {return this.current?this.current.s:runFrame(layer,this.aim,layer.dir).s;}
  open(layer) {
    let r=this.current;const made=!r,before=r&&{rx:r.rx,ry:r.ry,top:r.top,bottom:r.bottom};
    // The yarn's thickness (20 D: 1 and 1): a finer knit opens a little wider and its wales run much further; a heavy
    // one barely ladders.
    const clamp=(v,lo,hi)=>Math.min(hi,Math.max(lo,v)),wide=clamp(1.08-.004*layer.denier,.76,1.06),far=clamp(1.3-.015*layer.denier,.25,1.25);
    if(!r) {
      r={c:this.aim.clone(),...runFrame(layer,this.aim,layer.dir,this.sides(layer)),rx:.012*wide,ry:.020*wide,top:.067*far,bottom:.076*far,seed:(this.items.length+1)*2.39996};
      this.items.push(r);this.current=r;
    }else{
      r.rx=Math.min(.033*wide,r.rx+.0038*wide);r.ry=Math.min(.058*wide,r.ry+.007*wide);
      r.top=Math.min(.22*far,r.top+.025*far);r.bottom=Math.min(.24*far,r.bottom+.029*far);
    }
    const texels=this.paint(layer,r),fresh=this.stale?this.items:[r];this.stale=false;
    return {run:r,made,before,texels,loose:this.detach(layer,fresh)};
  }
  // The pieces runs `fresh` (opened or grown since the last call) have cut off. The knit's whole loops (FRAY clear of
  // every opening) fall into pieces; one that is only part of what was joined before any damage, and lies on one side
  // of the leg (LOOSE), comes away with the frayed loops round it: its vertices are marked gone, its texels become
  // opening. A piece that still goes round the leg (a band, the foot) stays on. Returns what restore() needs, null
  // when nothing came away.
  detach(layer,fresh) {
    const n=this.rest.count,P=this.rest.array,I=layer.wholeIndex,src=layer.src,S=this.sides(layer),broken=this.broken,gone=this.gone,N=broken.length,p=new Vector3(),m={};
    for(const r of fresh)for(let i=0;i<n;i++)if(!broken[src[i]]&&measure(r,p.fromBufferAttribute(this.rest,i),S[i],m)&&m.hole<FRAY)broken[src[i]]=1;
    const pieces=held=>{
      const root=new Int32Array(N);for(let v=0;v<N;v++)root[v]=v;
      const find=v=>{while(root[v]!==v)v=root[v]=root[root[v]];return v;},join=(a,b)=>{if(held(a)&&held(b))root[find(a)]=find(b);};
      for(let k=0;k<I.length;k+=3){const a=src[I[k]],b=src[I[k+1]],c=src[I[k+2]];join(a,b);join(b,c);join(c,a);}
      for(let v=0;v<N;v++)root[v]=find(v);
      return root;
    };
    this.joined??=pieces(()=>true);
    const whole=v=>!broken[v]&&!gone[v],root=pieces(whole),joined=this.joined;
    // per piece: its triangles' doubled area and the sum of their normals; how many whole vertices it and what it was joined with have
    const area=new Float64Array(N),sum=new Float64Array(3*N),count=new Int32Array(N),total=new Int32Array(N);
    for(let v=0;v<N;v++)if(whole(v)){count[root[v]]++;total[joined[v]]++;}
    for(let k=0;k<I.length;k+=3){
      const i=I[k],j=I[k+1],l=I[k+2],a=src[i],b=src[j],c=src[l];if(!whole(a)||!whole(b)||!whole(c))continue;
      const ux=P[3*j]-P[3*i],uy=P[3*j+1]-P[3*i+1],uz=P[3*j+2]-P[3*i+2],vx=P[3*l]-P[3*i],vy=P[3*l+1]-P[3*i+1],vz=P[3*l+2]-P[3*i+2];
      const x=uy*vz-uz*vy,y=uz*vx-ux*vz,z=ux*vy-uy*vx,o=3*root[a];
      area[root[a]]+=Math.hypot(x,y,z);sum[o]+=x;sum[o+1]+=y;sum[o+2]+=z;
    }
    const lost=new Uint8Array(N);let any=false;
    for(let v=0;v<N;v++){
      if(!whole(v))continue;
      const r=root[v];if(count[r]===total[joined[v]] || area[r]>0&&Math.hypot(sum[3*r],sum[3*r+1],sum[3*r+2])<=LOOSE*area[r])continue;
      lost[v]=1;any=true;
    }
    if(!any)return null;
    // the frayed loops round a lost piece go with it, unless a piece that stays holds them
    const kept=new Uint8Array(N);
    for(let k=0;k<I.length;k+=3){const a=src[I[k]],b=src[I[k+1]],c=src[I[k+2]];if(whole(a)&&!lost[a] || whole(b)&&!lost[b] || whole(c)&&!lost[c])kept[a]=kept[b]=kept[c]=1;}
    for(let grew=true,pass=0;grew&&pass<64;pass++){
      grew=false;
      for(let k=0;k<I.length;k+=3){
        const a=src[I[k]],b=src[I[k+1]],c=src[I[k+2]];if(!lost[a]&&!lost[b]&&!lost[c])continue;
        for(const v of [a,b,c])if(!lost[v]&&!kept[v]&&broken[v]&&!gone[v]){lost[v]=1;grew=true;}
      }
    }
    const before=gone.slice();for(let v=0;v<N;v++)if(lost[v])gone[v]=1;
    // its texels: every one nearest a lost vertex of its triangle
    const data=this.mask.value.image.data,uv=layer.mesh.geometry.attributes.uv.array,at=[],was=[];
    for(let f=0;f<I.length;f+=3) {
      const a=I[f],b=I[f+1],c=I[f+2],la=lost[src[a]],lb=lost[src[b]],lc=lost[src[c]];if(!la&&!lb&&!lc)continue;
      const x0=uv[2*a]*SIZE-.5,y0=uv[2*a+1]*SIZE-.5,x1=uv[2*b]*SIZE-.5,y1=uv[2*b+1]*SIZE-.5,x2=uv[2*c]*SIZE-.5,y2=uv[2*c+1]*SIZE-.5;
      const det=(x1-x0)*(y2-y0)-(x2-x0)*(y1-y0);if(Math.abs(det)<1e-9)continue;
      const reach=.75/Math.abs(det),t0=reach*Math.hypot(x2-x1,y2-y1),t1=reach*Math.hypot(x0-x2,y0-y2),t2=reach*Math.hypot(x1-x0,y1-y0);
      const west=Math.max(0,Math.floor(Math.min(x0,x1,x2)-.75)),east=Math.min(SIZE-1,Math.ceil(Math.max(x0,x1,x2)+.75));
      const south=Math.max(0,Math.floor(Math.min(y0,y1,y2)-.75)),north=Math.min(SIZE-1,Math.ceil(Math.max(y0,y1,y2)+.75));
      for(let y=south;y<=north;y++)for(let x=west;x<=east;x++) {
        const w0=((x1-x)*(y2-y)-(x2-x)*(y1-y))/det,w1=((x2-x)*(y0-y)-(x0-x)*(y2-y))/det,w2=1-w0-w1;
        if(w0< -t0 || w1< -t1 || w2< -t2 || !(w0>=w1&&w0>=w2?la:w1>=w2?lb:lc))continue;
        const o=4*(y*WIDE+(w0*S[a]+w1*S[b]+w2*S[c]>0?SIZE:0)+x);
        if(data[o]===255&&data[o+2]===255)continue;
        at.push(o);was.push(data[o],data[o+2]);data[o]=data[o+2]=255;
      }
    }
    this.mask.value.needsUpdate=true;
    return {gone:before,at,was,piece:this.drop(layer,lost)};
  }
  // Only triangles wholly in the piece come away. They begin at the currently
  // drawn surface and move in world space, independent of subsequent poses.
  drop(layer,lost) {
    const I=layer.wholeIndex,src=layer.src,attr=layer.mesh.geometry.attributes,P=[],uv=[],v=new Vector3();
    const ids=new Map(),particles=[],vertices=[];
    layer.mesh.updateWorldMatrix(true,false);
    for(let k=0;k<I.length;k+=3){
      if(!lost[src[I[k]]]||!lost[src[I[k+1]]]||!lost[src[I[k+2]]])continue;
      for(let q=k;q<k+3;q++){
        const i=I[q];v.fromBufferAttribute(attr.position,i).applyMatrix4(layer.mesh.matrixWorld);
        if(!ids.has(src[i])){ids.set(src[i],particles.length);particles.push(v.clone());}
        vertices.push(ids.get(src[i]));
        P.push(v.x,v.y,v.z);uv.push(attr.uv.getX(i),attr.uv.getY(i));
      }
    }
    if(!P.length)return null;
    const g=new BufferGeometry();
    g.setAttribute('position',new BufferAttribute(new Float32Array(P),3));
    g.setAttribute('uv',new BufferAttribute(new Float32Array(uv),2));
    g.computeVertexNormals();g.computeBoundingSphere();
    const m=layer.mesh.material,mesh=new Mesh(g,new MeshStandardMaterial({
      color:m.color,map:m.map,roughness:m.roughness,transparent:true,side:DoubleSide,depthWrite:false
    }));
    mesh.position.copy(g.boundingSphere.center);g.center();
    let scene=layer.mesh;while(scene.parent)scene=scene.parent;
    scene.add(mesh);
    const piece=new Scrap(mesh,vertices,particles,layer.dir.clone().transformDirection(layer.mesh.matrixWorld),layer.denier);
    this.pieces.add(piece);return piece;
  }
  fall(layer,dt) {
    let moving=false;
    for(const piece of this.pieces)if(piece.step(layer,dt))moving=true;
    return moving;
  }
  removePiece(piece) {
    if(!this.pieces.delete(piece))return;
    piece.mesh.removeFromParent();piece.mesh.geometry.dispose();piece.mesh.material.dispose();
  }
  // Take back what open() returned (the latest one still standing): the run as it was, the mask's texels as they were.
  restore(step) {
    if(step.made)this.items.pop();else Object.assign(step.run,step.before);
    this.current=null;
    const t=step.texels,data=this.mask.value.image.data;
    if(step.loose){const {gone,at,was,piece}=step.loose;this.removePiece(piece);this.gone.set(gone);for(let i=0;i<at.length;i++){data[at[i]]=was[2*i];data[at[i]+2]=was[2*i+1];}}
    for(let y=0;y<t.height;y++)data.set(t.data.subarray(4*y*t.width,4*(y+1)*t.width),4*((t.y+y)*WIDE+t.x));
    this.mask.value.needsUpdate=true;
    // the loops the standing runs fray, again: the run taken back had its share
    this.broken.fill(0);this.stale=true;
  }
  // Run r into the mask: every texel under the pattern's triangles within its reach takes the larger of what it
  // holds and r's fields at its own place in the knit. Damage only grows. Returns the texels it could touch as they
  // were (their rectangle in the mask), for restore().
  paint(layer,r) {
    if(this.mask.value.image.width!==WIDE) {
      this.mask.value.dispose();
      const t=this.mask.value=new DataTexture(new Uint8Array(4*WIDE*SIZE),WIDE,SIZE,RGBAFormat,UnsignedByteType);
      t.magFilter=t.minFilter=LinearFilter;
    }
    const data=this.mask.value.image.data,I=layer.wholeIndex,uv=layer.mesh.geometry.attributes.uv.array,P=this.rest.array,n=this.rest.count;
    const near=new Uint8Array(n),p=new Vector3(),m={},half=r.side>0?SIZE:0,S=this.sides(layer);
    let x0=SIZE,x1=0,y0=SIZE,y1=0;
    for(let i=0;i<n;i++)if(near[i]=Number(measure(r,p.fromBufferAttribute(this.rest,i),S[i],m))){x0=Math.min(x0,uv[2*i]);x1=Math.max(x1,uv[2*i]);y0=Math.min(y0,uv[2*i+1]);y1=Math.max(y1,uv[2*i+1]);}
    // a triangle reaches at most its own size (well under 16 texels) past a near vertex
    const clampTexel=v=>Math.min(SIZE,Math.max(0,v)),left=clampTexel(Math.floor(x0*SIZE)-16),low=clampTexel(Math.floor(y0*SIZE)-16);
    const width=Math.max(0,clampTexel(Math.ceil(x1*SIZE)+16)-left),height=Math.max(0,clampTexel(Math.ceil(y1*SIZE)+16)-low),kept=new Uint8Array(4*width*height);
    for(let y=0;y<height;y++)kept.set(data.subarray(4*((low+y)*WIDE+half+left),4*((low+y)*WIDE+half+left+width)),4*y*width);
    const byte=v=>Math.round(255*Math.min(1,Math.max(0,v)));
    for(let f=0;f<I.length;f+=3) {
      const a=I[f],b=I[f+1],c=I[f+2];if(!near[a]&&!near[b]&&!near[c])continue;
      // the triangle in texels (centres at whole numbers)
      const x0=uv[2*a]*SIZE-.5,y0=uv[2*a+1]*SIZE-.5,x1=uv[2*b]*SIZE-.5,y1=uv[2*b+1]*SIZE-.5,x2=uv[2*c]*SIZE-.5,y2=uv[2*c+1]*SIZE-.5;
      const area=(x1-x0)*(y2-y0)-(x2-x0)*(y1-y0);if(Math.abs(area)<1e-9)continue;
      // three quarters of a texel past each edge: the filter never reaches an unpainted texel at a seam of the pattern
      const reach=.75/Math.abs(area),t0=reach*Math.hypot(x2-x1,y2-y1),t1=reach*Math.hypot(x0-x2,y0-y2),t2=reach*Math.hypot(x1-x0,y1-y0);
      const west=Math.max(left,Math.floor(Math.min(x0,x1,x2)-.75)),east=Math.min(left+width-1,Math.ceil(Math.max(x0,x1,x2)+.75));
      const south=Math.max(low,Math.floor(Math.min(y0,y1,y2)-.75)),north=Math.min(low+height-1,Math.ceil(Math.max(y0,y1,y2)+.75));
      for(let y=south;y<=north;y++)for(let x=west;x<=east;x++) {
        const w0=((x1-x)*(y2-y)-(x2-x)*(y1-y))/area,w1=((x2-x)*(y0-y)-(x0-x)*(y2-y))/area,w2=1-w0-w1;
        if(w0< -t0 || w1< -t1 || w2< -t2)continue;
        p.set(w0*P[3*a]+w1*P[3*b]+w2*P[3*c],w0*P[3*a+1]+w1*P[3*b+1]+w2*P[3*c+1],w0*P[3*a+2]+w1*P[3*b+2]+w2*P[3*c+2]);
        if(!measure(r,p,w0*S[a]+w1*S[b]+w2*S[c],m))continue;
        const o=4*(y*WIDE+half+x);
        data[o]=Math.max(data[o],byte(.5-m.hole/SPAN));data[o+1]=Math.max(data[o+1],byte(.5-ladder(r,(x+.5)/SIZE,(y+.5)/SIZE)/SPAN));
        if(m.hole<SPAN/2)data[o+2]=Math.max(data[o+2],byte(.5+m.band/BAND));
      }
    }
    this.mask.value.needsUpdate=true;
    return {x:half+left,y:low,width,height,data:kept};
  }
  reset(){for(const piece of this.pieces)this.removePiece(piece);this.items.length=0;this.current=null;this.broken.fill(0);this.gone.fill(0);this.stale=false;if(this.mask.value.image.width>1){this.mask.value.dispose();this.mask.value=blank();}}
  dispose(){for(const piece of this.pieces)this.removePiece(piece);this.mask.value.dispose();}
  // Whether the hit lies in an opening, off the yarns left across it.
  containsHole(hit) {
    const image=this.mask.value.image;if(image.width<2 || !hit.uv)return false;
    const clamp=v=>Math.min(SIZE-1,Math.max(0,Math.floor(v*SIZE))),f=hit.face,b=hit.barycoord,S=this.side.array;
    const o=4*(clamp(hit.uv.y)*WIDE+(b.x*S[f.a]+b.y*S[f.b]+b.z*S[f.c]>0?SIZE:0)+clamp(hit.uv.x));
    return image.data[o]>127 && Math.abs(image.data[o+2]-127.5)*BAND/255>.0003;
  }
  reindex(layer) {
    const g=layer.mesh.geometry,original=layer.wholeIndex,index=g.index.array,rim=g.attributes.aRun;
    layer.tented=[];layer.drawSlot=null;
    rim.array.fill(0);this.released.fill(0);
    if(!this.items.length){index.set(original);g.setDrawRange(0,original.length);}
    else {
      // Remove triangles wholly in the opening. Leave narrow strips at the
      // two surviving cross-yarns; the fragment silhouette resolves partial triangles.
      const removed=new Uint8Array(original.length/3),p=new Vector3(),n=this.rest.count,m={},S=this.sides(layer),gone=this.gone,src=layer.src;
      for(let k=0;k<original.length;k+=3)if(gone[src[original[k]]]&&gone[src[original[k+1]]]&&gone[src[original[k+2]]])removed[k/3]=1;
      for(const r of this.items){
        const inside=new Uint8Array(n),band=new Float32Array(n);
        for(let i=0;i<n;i++){
          if(!measure(r,p.fromBufferAttribute(this.rest,i),S[i],m))continue;
          if(m.hole<FRAY)this.broken[src[i]]=1;
          // The holes and ladders already have material-space distances.
          // Feed the loss of yarn back into the control mesh on this same side.
          const v=src[i];
          if(v<this.released.length){
            const uv=g.attributes.uv;
            const d=Math.min(m.hole,ladder(r,uv.getX(i),uv.getY(i)));
            const loss=1-ease(Math.min(1,Math.max(0,d/.009)));
            if(loss>this.released[v])this.released[v]=loss;
          }
          inside[i]=Number(m.hole< -.0032);band[i]=m.band;
          if(Math.abs(m.hole)<.29*r.rx)rim.array[i]=1;
        }
        for(let k=0;k<original.length;k+=3){
          const a=original[k],b=original[k+1],c=original[k+2];
          if(!inside[a]||!inside[b]||!inside[c])continue;
          const low=Math.min(band[a],band[b],band[c]),high=Math.max(band[a],band[b],band[c]);
          if(high< -.004 || low>.004)removed[k/3]=1;
        }
      }
      // A pinched quad may flip its diagonal (Legwear.tent). After holes are
      // removed its first triangle has moved; half quads cannot be flipped.
      const slots=layer.drawSlot=new Int32Array(layer.slot.length).fill(-1);
      let dst=0,face=0;
      for(let k=0;k<original.length;k+=3){
        if(k===layer.slot[face]){
          if(!removed[k/3]&&!removed[k/3+1])slots[face]=dst;
          face++;
        }
        if(removed[k/3])continue;
        index[dst++]=original[k];index[dst++]=original[k+1];index[dst++]=original[k+2];
      }
      g.setDrawRange(0,dst);
    }
    // Floats still carry load across a run. The released lengthwise threads
    // carry much less. Recompute from surviving runs on undo and redress.
    for(const e of layer.edges){
      const loss=Math.max(this.released[e.a],this.released[e.b]);
      e.retained=1-loss*(e.knit ? .25+.5*(e.knit-.82)/.32 : .5);
    }
    this.stale=false;
    g.index.clearUpdateRanges();g.index.addUpdateRange(0,index.length);
    g.index.needsUpdate=rim.needsUpdate=true;
  }
  // Into a material drawn with the pattern's uv (vMapUv). The loops per unit of pattern are the hosiery material's
  // (uKnit); another material compiled with this shader reads the same.
  shader(shader) {
    this.knit=shader.uniforms.uKnit??this.knit;
    shader.uniforms.uDamage=this.mask;shader.uniforms.uDamageKnit=this.knit;
    shader.vertexShader=shader.vertexShader.replace('#include <common>','#include <common>\nattribute float aKnitSide; varying float vKnitSide;')
      .replace('#include <begin_vertex>','#include <begin_vertex>\nvKnitSide=aKnitSide;');
    shader.fragmentShader=shader.fragmentShader.replace('#include <common>',`#include <common>
      uniform sampler2D uDamage; uniform vec2 uDamageKnit; varying float vKnitSide;
      float damageShade; // how much of this fragment is the knit's shadow on the skin, not yarn
      float damageHash(float n) { return fract(sin(n*127.1)*43758.5453); }
      // how much of a pixel px wide, d from its middle, a yarn of half-width w covers
      float damageYarn(float d, float w, float px) { return clamp((min(d+.5*px,w)-max(d-.5*px,-w))/px,0.,1.); }`).replace('#include <alphatest_fragment>',`
      damageShade=0.;
      {
        vec4 damage=texture2D(uDamage,vec2(.5*(clamp(vMapUv.x,0.,1.)+step(0.,vKnitSide)),vMapUv.y));
        if(damage.r+damage.g>.003) {
          vec2 loop=vMapUv*uDamageKnit, id=floor(loop); // wales, courses
          float coursePx=max(fwidth(loop.y),1e-4), seen=1.-smoothstep(.35,.7,max(fwidth(loop.x),coursePx));
          float hole=(.5-damage.r)*${SPAN}, ladder=(.5-damage.g)*${SPAN};
          float holePx=clamp(fwidth(damage.r)*${SPAN},1e-5,.004), ladderPx=clamp(fwidth(damage.g)*${SPAN},1e-5,.004);
          // broken ends draw back unevenly: every course ends at its own place
          float ragged=hole+seen*.0005*(damageHash(id.y+31.)-.5);
          float opening=1.-smoothstep(-.5*holePx,.5*holePx,ragged);
          float run=(1.-smoothstep(-.5*ladderPx,.5*ladderPx,ladder+seen*.0005*(damageHash(id.y+7.)-.5)))*(1.-opening);
          // the yarn the damage released gathers in the knit beside it: a dense lip at the opening, a firm wale
          // each side of a ladder, a slacker knit a little further out
          float lip=1.-smoothstep(0.,.0014,max(ragged,0.)), selvage=1.-smoothstep(0.,.0008,max(ladder,0.));
          float slack=1.-smoothstep(0.,.006,max(min(hole,ladder+.003),0.));
          float gathered=1.+2.4*lip+1.1*selvage*(1.-lip)+.3*slack;
          diffuseColor.a=1.-pow(1.-min(diffuseColor.a,.999),gathered);
          // a ladder: no loops, the floats from one wale to the next, one each course
          float course=abs(fract(loop.y)-.5);
          float floats=mix(1.,damageYarn(course,.16,coursePx)/.32,seen);
          diffuseColor.a=mix(diffuseColor.a,min(.42*diffuseColor.a*floats,.97),run);
          // across the opening: the two yarns left, and loose ends reaching in from the edge along some courses
          float bandPx=clamp(fwidth(damage.b)*${BAND},1e-5,.004);
          float across=damageYarn(abs(damage.b-.5)*${BAND},.00012,bandPx);
          float reach=.0003+.004*pow(damageHash(id.y+3.),14.);
          float ends=seen*damageYarn(course,.13,coursePx)*smoothstep(-reach-.0004,-reach,ragged);
          // the edge stands off the skin: just inside it the knit shades what it has uncovered
          float shade=.36*(1.-smoothstep(0.,.0024,-ragged)), yarn=max(.5*across,.42*ends);
          diffuseColor.a=mix(diffuseColor.a,max(yarn,shade),opening);
          damageShade=opening*(1.-smoothstep(0.,max(shade,1e-4),yarn));
          diffuseColor.rgb*=1.+.22*opening*max(across,ends)+.12*run*floats;
        }
      }
      #include <alphatest_fragment>`).replace('#include <opaque_fragment>','outgoingLight*=1.-damageShade;\n#include <opaque_fragment>');
  }
}
