import { drapeCup } from './cup-surface.js';
import { bandInches } from './cup-size.js';
import { extractRotation, invertRigid, projectFingerPads } from './soft.js';
import { buildBody, fitGarment, fitWornGarment, CUPS, SHAPES, FLOOR_Y, smooth, restOf } from './human.js';

// Radial support map around the torso axis, in body space. Stores the inner (chest)
// and outer (breast) surface radius per angle/height bin.
export class RadiusMap {
  constructor(na = 96, ny = 96, y0 = -.14, y1 = .64) {
    Object.assign(this, { na, ny, y0, y1 });
    this.rmax = new Float32Array(na * ny); this.rmin = new Float32Array(na * ny); this.tmp = new Float32Array(na * ny);
  }
  build(L, n, arm) {
    const { na, ny, y0, y1, rmax, rmin } = this;
    rmax.fill(-1); rmin.fill(9);
    for (let i = 0; i < n; i++) {
      if(arm && arm[i]>.15)continue;
      const x = L[3 * i], y = L[3 * i + 1], z = L[3 * i + 2];
      const b = Math.floor((y - y0) / (y1 - y0) * ny); if (b < 0 || b >= ny) continue;
      const a = Math.floor((Math.atan2(x, z) / (2 * Math.PI) + .5) * na) % na, k = b * na + a, r = Math.hypot(x, z);
      if (r > rmax[k]) rmax[k] = r; if (r < rmin[k]) rmin[k] = r;
    }
    for (let pass = 0; pass < 4; pass++) { dilate(rmax, this.tmp, na, ny, true); dilate(rmin, this.tmp, na, ny, false); }
  }
  sample(arr, x, y, z, reuse) {
    const { na, ny, y0, y1 } = this;
    const fb = (y - y0) / (y1 - y0) * ny - .5; if (fb < 0 || fb > ny - 1) return -1;
    const fa = reuse ? this.lastFa : (this.lastFa = (Math.atan2(x, z) / (2 * Math.PI) + .5) * na - .5);
    const a0 = Math.floor(fa), b0 = Math.floor(fb), u = fa - a0, v = fb - b0;
    const A = (a0 % na + na) % na, A1 = (A + 1) % na, B1 = Math.min(ny - 1, b0 + 1);
    const g = (a, b) => arr[b * na + a];
    const r = (g(A, b0) * (1 - u) + g(A1, b0) * u) * (1 - v) + (g(A, B1) * (1 - u) + g(A1, B1) * u) * v;
    return r < 0 || r > 8 ? -1 : r;
  }
}

function dilate(arr, t, na, ny, isMax) {
  t.set(arr);
  for (let b = 0; b < ny; b++) for (let a = 0; a < na; a++) {
    const k = b * na + a, v = arr[k];
    if (isMax ? v >= 0 : v < 8) continue;
    let best = isMax ? -1 : 9;
    const cand = [arr[b * na + (a + 1) % na], arr[b * na + (a - 1 + na) % na], b > 0 ? arr[k - na] : (isMax ? -1 : 9), b < ny - 1 ? arr[k + na] : (isMax ? -1 : 9)];
    for (const c of cand) if (isMax ? c > best : c < best) best = c;
    t[k] = best;
  }
  arr.set(t);
}

// Lower-body collisions use two independent horizontal cross-sections of the actual
// leg meshes. A single torso radius here would put an invisible column between the legs.
const lowerColliders = new WeakMap();
class LegSections {
  constructor(H,top) {
    // which leg a face belongs to is read in the natural stance (human.js: restOf)
    const P=H.base1, X=restOf(H).base1, step=.012, angles=48, rows=Math.ceil((top-H.floorY)/step);
    Object.assign(this,{step,angles,rows,floor:H.floorY,stance:Boolean(H.natural)});
    const rings=Array.from({length:2*rows},()=>[]);
    for (const face of H.faces1) {
      let lo=Infinity,hi=-Infinity,weight=0,cx=0;
      for (const i of face) {
        const y=P[3*i+1]; lo=Math.min(lo,y);hi=Math.max(hi,y);cx+=X[3*i];weight+=Math.abs(H.leg1[i]);
      }
      if (lo>=top || weight<.12*face.length) continue;
      const side=cx<0?0:rows;
      const first=Math.max(0,Math.ceil((lo-H.floorY)/step-.5)),last=Math.min(rows-1,Math.floor((hi-H.floorY)/step-.5));
      for(let j=first;j<=last;j++) {
        const height=H.floorY+(j+.5)*step,ring=rings[side+j];
        for(let k=0;k<face.length;k++) {
          const a=3*face[k],b=3*face[(k+1)%face.length];
          if ((P[a+1]>height)===(P[b+1]>height)) continue;
          const t=(height-P[a+1])/(P[b+1]-P[a+1]);
          ring.push(P[a]+t*(P[b]-P[a]),P[a+2]+t*(P[b+2]-P[a+2]));
        }
      }
    }
    this.centers=new Float32Array(4*rows); this.radius=new Float32Array(2*rows*angles);
    for (let row=0;row<rings.length;row++) {
      const ring=rings[row]; if (!ring.length) continue;
      let x0=Infinity,x1=-Infinity,z0=Infinity,z1=-Infinity;
      for(let i=0;i<ring.length;i+=2){x0=Math.min(x0,ring[i]);x1=Math.max(x1,ring[i]);z0=Math.min(z0,ring[i+1]);z1=Math.max(z1,ring[i+1]);}
      const cx=this.centers[2*row]=(x0+x1)/2,cz=this.centers[2*row+1]=(z0+z1)/2;
      for(let k=0;k<angles;k++){
        const angle=k*2*Math.PI/angles,dx=Math.sin(angle),dz=Math.cos(angle);
        let far=0;
        for(let i=0;i+3<ring.length;i+=4) {
          const x=ring[i]-cx,z=ring[i+1]-cz,ex=ring[i+2]-ring[i],ez=ring[i+3]-ring[i+1],den=dx*ez-dz*ex;
          if (Math.abs(den)<1e-10)continue;
          const t=(x*dz-z*dx)/den;
          if(t>=0 && t<=1)far=Math.max(far,(x*ez-z*ex)/den);
        }
        this.radius[row*angles+k]=far;
      }
    }
  }
  // The legs can be drawn displaced by a pull reaction (figure.js: level-0 offsets D0 of H's vertices).
  // Each cross-section then moves by the mean offset of the skin around it; null puts them back.
  // lazy: sections translate only (a ~20° knee bend shears them); rebuild the rings from the drawn
  // level-1 skin if loose cloth must wrap much stronger bends.
  follow(D0,H) {
    if(!D0){this.shift=null;return;}
    if(!this.members){
      const lists=Array.from({length:2*this.rows},()=>[]),P=H.base0,X=restOf(H).base0;
      for(let i=0;i<H.n0;i++){
        if(Math.abs(H.leg0[i])<.5)continue;
        const row=Math.round((P[3*i+1]-this.floor)/this.step-.5);
        if(row>=0 && row<this.rows)lists[(X[3*i]<0?0:this.rows)+row].push(i);
      }
      this.members=lists.map(l=>Uint32Array.from(l));
    }
    const shift=this.shift??=new Float32Array(6*this.rows);
    this.members.forEach((list,row)=>{
      let x=0,y=0,z=0;for(const i of list){x+=D0[3*i];y+=D0[3*i+1];z+=D0[3*i+2];}
      const n=list.length||1;shift[3*row]=x/n;shift[3*row+1]=y/n;shift[3*row+2]=z/n;
    });
  }
  collide(P,Q,o,x,y,z,e,pad) {
    const {rows,angles,centers,radius,shift}=this, r0=Math.min(rows-1,Math.max(0,Math.round((y-this.floor)/this.step-.5)));
    // in the S-shaped stance the left thigh reaches past x = 0: the leg whose section centre is nearer
    const side=!this.stance?(x<0?0:rows):(x-centers[2*r0])**2+(z-centers[2*r0+1])**2<(x-centers[2*(rows+r0)])**2+(z-centers[2*(rows+r0)+1])**2?0:rows;
    let sx=0,sy=0,sz=0;
    if(shift){ // query the rest-frame section this point lies at
      const at=3*(side+Math.min(rows-1,Math.max(0,Math.round((y-this.floor)/this.step-.5))));
      sx=shift[at];sy=shift[at+1];sz=shift[at+2];x-=sx;y-=sy;z-=sz;
    }
    const v=Math.min(rows-1,Math.max(0,(y-this.floor)/this.step-.5));
    const first=side+Math.floor(v), next=Math.min(side+rows-1,first+1), mix=v%1;
    const cx=centers[2*first]*(1-mix)+centers[2*next]*mix,cz=centers[2*first+1]*(1-mix)+centers[2*next+1]*mix;
    const dx=x-cx,dz=z-cz,r=Math.hypot(dx,dz);
    const u=(Math.atan2(dx,dz)/(2*Math.PI)+1)*angles, k=Math.floor(u)%angles,k1=(k+1)%angles,t=u%1;
    const ra=radius[first*angles+k]*(1-t)+radius[first*angles+k1]*t, rb=radius[next*angles+k]*(1-t)+radius[next*angles+k1]*t;
    const surface=ra*(1-mix)+rb*mix;
    if (surface<=0 || r>=surface+pad) return;
    const scale=(surface+pad)/Math.max(1e-8,r),lx=cx+(r?dx*scale:surface+pad)+sx,lz=cz+dz*scale+sz;
    y+=sy;
    P[o]=e[0]*lx+e[4]*y+e[8]*lz+e[12];P[o+1]=e[1]*lx+e[5]*y+e[9]*lz+e[13];P[o+2]=e[2]*lx+e[6]*y+e[10]*lz+e[14];
    friction(P,Q,o,.35);
  }
}

// Both loose upper and lower garments collide with this body's actual legs.
export function getLegCollider(H) {
  if (!lowerColliders.has(H)) lowerColliders.set(H,new LegSections(H,H.pelvisY+.026));
  return lowerColliders.get(H);
}
// The drawn legs of H moved (level-0 offsets) or returned to rest (null). A collider not built yet starts
// at rest and follows from the next call.
export function followLegs(H,D0) { lowerColliders.get(H)?.follow(D0,H); }

// Radius and height of the shared turned-plinth surface, from base to top.
export const PLINTH_PROFILE = [[.001,-.5],[.163,-.5],[.168,-.495],[.168,-.482],[.16,-.477],[.147,FLOOR_Y-.014],[.15,FLOOR_Y-.01],[.15,FLOOR_Y-.003],[.146,FLOOR_Y],[.001,FLOOR_Y]];
const LEGACY_GROUND = -.5;
const BREAK = { 1: .03, 2: .03, 3: .035, 4: .045, 5: .035 };

// Full fabric thickness, local bending, and the spring that restores a shaped cup after unloading.
const FABRICS = {
  soft:   { cup:.0018, band:.0015, cupBend:.16, bandBend:.075, memory:.047, extension:.16 },
  molded: { cup:.0048, band:.0018, cupBend:.36, bandBend:.10,  memory:.105, extension:.12 },
  band:   { cup:.0025, band:.0021, cupBend:.13, bandBend:.08,  memory:.021, extension:.24 },
  sport:  { cup:.0030, band:.0024, cupBend:.22, bandBend:.14,  memory:.048, extension:.20 },
  lace:   { cup:.0013, band:.0017, cupBend:.14, bandBend:.10,  memory:.037, extension:.12 },
  sheer:  { cup:.0008, band:.0014, cupBend:.08, bandBend:.075, memory:.022, extension:.18 },
  cotton: { cup:.0022, band:.0020, cupBend:.15, bandBend:.09,  memory:.030, extension:.20 },
};

// Each garment size is cut once on its own reference body. Changing the breast
// sliders can load the material and move its anchors, but cannot change the pattern.
const patternBodies=new WeakMap();
function cupSurfaceAreas(sim) {
  const P=sim.restN;
  return [1,-1].map(side=>{
    const faces=sim.tris[side];let area=0;
    for(let k=0;k<faces.length;k+=3) {
      const a=faces[k],b=faces[k+1],c=faces[k+2],i=3*a,j=3*b,l=3*c;
      const ux=P[j]-P[i],uy=P[j+1]-P[i+1],uz=P[j+2]-P[i+2],vx=P[l]-P[i],vy=P[l+1]-P[i+1],vz=P[l+2]-P[i+2];
      area+=Math.hypot(uy*vz-uz*vy,uz*vx-ux*vz,ux*vy-uy*vx)*(sim.mob[a]+sim.mob[b]+sim.mob[c])/6;
    }
    return area;
  });
}
function fixedPattern(H,G,size) {
  if (!patternBodies.has(H)) patternBodies.set(H,new Map());
  const sizes=patternBodies.get(H);
  let reference=sizes.get(size);
  if(!reference) {
    const body=buildBody(H,{...SHAPES.teardrop,size,areola:.45});
    const folds=[1,-1].map(side=>{
      const P=body.sup.p1,B=body.sim.base,points=[];
      for(let i=0;i<body.sim.n;i++){
        const o=3*i;
        if(body.sim.side[i]===side && body.sim.mob[i]>.75 &&
          Math.hypot(P[o]-B[o],P[o+1]-B[o+1],P[o+2]-B[o+2])>.01)points.push(i);
      }
      points.sort((a,b)=>P[3*a+1]-P[3*b+1]);
      return Uint32Array.from(points.slice(0,Math.max(1,Math.ceil(.12*points.length))));
    });
    reference={shape:body.sup,origin:body.sim.origin,folds,underbustCm:body.measurements.underbustCm,capacity:cupSurfaceAreas(body.sim),garments:new WeakMap()};sizes.set(size,reference);
  }
  let pattern=reference.garments.get(G);
  if(!pattern) {
    pattern={shape:reference.shape,origin:reference.origin,folds:reference.folds,underbustCm:reference.underbustCm,positions:fitWornGarment(H,G,reference.shape), donor:fitGarment(G,reference.shape.p0),
      tips:[1,-1].map(side=>reference.shape.p1.slice(3*H.tip[side],3*H.tip[side]+3)),capacity:reference.capacity};
    reference.garments.set(G,pattern);
  }
  return pattern;
}

// Compare the lower edge of the real panel to the downward-facing mobile
// skin at the same lateral stations. The horizontal band tape crosses the
// ribs and cannot locate a breast's curved inframammary fold.
// Faces with any vertex mobile enough to be a fold; the rest never qualify.
const foldFaces=new WeakMap();
function mobileFaces(faces,mob) {
  let cached=foldFaces.get(faces);
  if(!cached || cached.mob!==mob)foldFaces.set(faces,cached={mob,faces:faces.filter(f=>f.some(i=>mob[i]>=.22))});
  return cached.faces;
}
function foldClearance(bra,shape,cloth) {
  const {H,sizingSim:sim}=bra,P=shape.p1,folds=[],hems=[],stations=[];
  for(const sd of [1,-1]){
    const cx=P[3*H.tip[sd]];
    for(let i=0;i<7;i++){stations.push(cx*(.54+i*.11));folds.push(Infinity);hems.push(Infinity);}
  }
  // Only skin that stands out from the chest wall belongs to the breast. Tissue
  // the shape targets merely slide along the wall, below the mound, is no fold.
  const {mob,base,baseN}=sim, settled=i=>(P[3*i]-base[3*i])*baseN[3*i]+(P[3*i+1]-base[3*i+1])*baseN[3*i+1]+(P[3*i+2]-base[3*i+2])*baseN[3*i+2]<.012;
  const trace=(z,faces,body)=>{
    const low=body?folds:hems;
    for(const f of faces)for(let j=1;j+1<f.length;j++){
      const i0=f[0],i1=f[j],i2=f[j+1],a=3*i0,b=3*i1,c=3*i2;
      if(Math.max(z[a+2],z[b+2],z[c+2])<.055)continue;
      const sd=z[a]>0?1:-1;
      if(Math.min(z[a+1],z[b+1],z[c+1])>P[3*H.tip[sd]+1]-.01)continue;
      if(body){
        if(mob[i0]<.22 && mob[i1]<.22 && mob[i2]<.22)continue;
        if(settled(i0) && settled(i1) && settled(i2))continue;
        const ux=z[b]-z[a],uy=z[b+1]-z[a+1],uz=z[b+2]-z[a+2],vx=z[c]-z[a],vy=z[c+1]-z[a+1],vz=z[c+2]-z[a+2];
        const nx=uy*vz-uz*vy,ny=uz*vx-ux*vz,nz=ux*vy-uy*vx;
        if(ny>=-.45*Math.hypot(nx,ny,nz))continue;
      }
      for(let e=0;e<3;e++){const a=e===0?3*i0:e===1?3*i1:3*i2,b=e===0?3*i1:e===1?3*i2:3*i0,ax=z[a],dx=z[b]-ax;if(!dx)continue;
        for(let s=sd===1?0:7;s<(sd===1?7:14);s++){const t=(stations[s]-ax)/dx;if(t<0||t>1)continue;
          if(z[a+2]+t*(z[b+2]-z[a+2])<.055)continue;
          low[s]=Math.min(low[s],z[a+1]+t*(z[b+1]-z[a+1]));
        }
      }
    }
  };
  trace(P,mobileFaces(H.faces1,mob),true);trace(cloth,bra.G.faces,false);
  const misses=folds.map((f,i)=>hems[i]-f).filter(x=>Number.isFinite(x)).sort((a,b)=>a-b);
  return misses[Math.floor(.9*misses.length)]??0;
}

export class Bra {
  // H: the body; body: buildBody() result. The cloth is the garment's own mesh (H.garment),
  // one particle per garment vertex, anchored where the garment's fit puts it on the skin.
  constructor(H, body, G = H.garment, patternSize=CUPS.C, patternH=H) {
    const n = G.n, B = G.bind, mob = H.mob1; this.H = H; this.G = G; this.n = n; this.floorY=H.floorY ?? LEGACY_GROUND;
    this.patternSize=patternSize;
    this.reference=fixedPattern(patternH,G,patternSize);
    this.patternBand=patternH.band??bandInches(this.reference.underbustCm);
    this.bandRatio=body.measurements.underbustCm/this.reference.underbustCm;
    if(patternH!==H) {
      const donor=fitGarment(G,patternH.base0);
      this.bandShift=fitGarment(G,H.base0).map((v,k)=>v-donor[k]);
    }
    const P=this.pattern=this.reference.positions;
    this.fitS=P.slice(); this.fitN=P.slice();
    this.fabric = FABRICS[G.profile] ?? FABRICS.soft;
    this.pullOver = G.closure === 'pullover' || G.closure === 'none' || G.profile === 'sport';
    this.bandFit=this.bandRatio>1+this.fabric.extension ? (this.pullOver?'cannot-pull-over':'open')
      : this.bandRatio<1-this.fabric.extension ? 'loose':'fits';
    // cups: bound to mobile tissue. Everything else (ties, band) is kind 5.
    this.kind = new Uint8Array(n); this.sideIdx = new Uint8Array(n);
    for (let k = 0; k < n; k++) {
      const q = 9 * k, m = B[q + 3] * mob[B[q]] + B[q + 4] * mob[B[q + 1]] + B[q + 5] * mob[B[q + 2]];
      this.sideIdx[k] = P[3 * k] >= 0 ? 0 : 1; this.kind[k] = m > .25 ? (P[3 * k] >= 0 ? 1 : 2) : 5;
    }
    // faces that cross the centre line behind the body are where it is tied: they let go as one
    const seam = f => { if (this.pullOver || G.seamPairs?.length) return false; let lo = 9, hi = -9; for (const v of f) { if (P[3 * v + 2] > 0) return false; lo = Math.min(lo, P[3 * v]); hi = Math.max(hi, P[3 * v]); } return lo < -1e-4 && hi > 1e-4; };
    const order = G.faces.map((f, i) => i).sort((a, b) => seam(G.faces[a]) - seam(G.faces[b]) || a - b);
    this.quads = order.map(i => G.faces[i]); this.quadUVs = order.map(i => G.uvs[i]); this.nSeam = this.quads.filter(seam).length; this.seamOpen = false;
    const idx = [], ea = [], eb = [], es = [], incident=[], seen = new Map(), clasp = new Set();
    const link = (a, b, st, tied) => { if (a === b) return; const key = a < b ? a * n + b : b * n + a; let e = seen.get(key); if (e === undefined) { e = ea.length; seen.set(key, e); ea.push(a); eb.push(b); es.push(st); } if (tied) clasp.add(e); return e; };
    this.quads.forEach((q, fi) => {
      const tied = fi >= this.quads.length - this.nSeam, L = q.length;
      for (let k = 1; k < L - 1; k++) idx.push(q[0], q[k], q[k + 1]);
      for (let k = 0; k < L; k++) {
        const e=link(q[k], q[(k+1)%L], 1, tied);
        if (e!==undefined) incident[e]=(incident[e]||0)+1;
      }
      if (L === 4) { link(q[0], q[2], .6, tied); link(q[1], q[3], .6, tied); }
    });
    for (const [a,b] of G.seamPairs ?? []) link(a,b,1,true);
    for (const [a,b] of G.stitchPairs ?? []) link(a,b,1,false);
    // Decorative ties and straps can be separate OBJ islands. Sew genuinely close
    // islands together at their fitted contact, keeping the specified fastening breakable.
    const roots=Uint32Array.from({length:n},(_,i)=>i);
    const root=i=>{while(roots[i]!==i){roots[i]=roots[roots[i]];i=roots[i];}return i;};
    for(let i=0;i<ea.length;i++) roots[root(ea[i])]=root(eb[i]);
    const islands=new Map();
    for(let i=0;i<n;i++){const key=root(i);if(!islands.has(key))islands.set(key,[]);islands.get(key).push(i);}
    const pieces=[...islands.values()];
    for(let i=0;i<pieces.length;i++)for(let j=0;j<i;j++){
      let best=.006**2, first=-1, second=-1;
      for(const a of pieces[i])for(const b of pieces[j]){
        const x=P[3*a]-P[3*b],y=P[3*a+1]-P[3*b+1],z=P[3*a+2]-P[3*b+2],d=x*x+y*y+z*z;
        if(d<best){best=d;first=a;second=b;}
      }
      if(first>=0)link(first,second,1,!this.pullOver && P[3*first+2]<0 && P[3*first]*P[3*second]<0);
    }
    // Across a shared fold, the two vertices on each side of an edge end form
    // a soft bending spring. The rest chord follows the original curved cup.
    this.bendStart = ea.length;
    this.fabricEdges=Uint32Array.from(incident.keys()).filter(e=>incident[e]>0);
    this.hems=this.fabricEdges.filter(e=>incident[e]===1 || clasp.has(e));
    const hinges = new Map();
    this.quads.forEach((face, fi) => {
      const tied = fi >= this.quads.length - this.nSeam;
      face.forEach((a, k) => {
        const L = face.length, b = face[(k + 1) % L], before = face[(k + L - 1) % L], after = face[(k + 2) % L];
        const key = Math.min(a, b) * n + Math.max(a, b), other = hinges.get(key);
        if (other) {
          const bending = this.kind[a] <= 2 && this.kind[b] <= 2 ? this.fabric.cupBend : this.fabric.bandBend;
          link(before, a === other.a ? other.before : other.after, bending, tied || other.tied);
          link(after, b === other.a ? other.before : other.after, bending, tied || other.tied);
        } else hinges.set(key, { a, before, after, tied });
      });
    });
    this.claspEdges = Uint32Array.from(clasp);
    this.claspVertices = new Set([...clasp].flatMap(i=>[ea[i],eb[i]]));
    if(this.bandFit==='open') {
      this.seamSide=Int8Array.from(this.sideIdx,i=>i?-1:1);
      for(const i of this.claspVertices)if(Math.abs(P[3*i])<.001) {
        let x=0;
        for(let e=0;e<this.bendStart;e++)if(!clasp.has(e)){
          if(ea[e]===i)x+=P[3*eb[e]];else if(eb[e]===i)x+=P[3*ea[e]];
        }
        if(x)this.seamSide[i]=Math.sign(x);
      }
    }
    this.index = Uint32Array.from(idx);
    this.ea = Uint32Array.from(ea); this.eb = Uint32Array.from(eb); this.es = Float32Array.from(es);
    this.seamIndexCount = this.nSeam ? this.quads.slice(-this.nSeam).reduce((s,f) => s+3*(f.length-2),0) : 0;
    this.el = new Float32Array(ea.length); this.broken = new Uint8Array(ea.length);
    this.pos = new Float32Array(3 * n); this.prev = new Float32Array(3 * n); this.anchor = new Float32Array(3 * n);
    this.attached = new Uint8Array(n);
    // Use the fitted area served by each particle: the densely stitched hem
    // otherwise contributes far more support than the centre of the cup.
    this.area = new Float32Array(n); this.cupTotal = [0, 0, 0];
    for (let i = 0; i < idx.length; i += 3) {
      const a = idx[i], b = idx[i+1], c = idx[i+2], x = 3*a, y = 3*b, z = 3*c;
      const ux = P[y]-P[x], uy = P[y+1]-P[x+1], uz = P[y+2]-P[x+2], vx = P[z]-P[x], vy = P[z+1]-P[x+1], vz = P[z+2]-P[x+2];
      const share = Math.hypot(uy*vz-uz*vy, uz*vx-ux*vz, ux*vy-uy*vx) / 6;
      this.area[a] += share; this.area[b] += share; this.area[c] += share;
    }
    for (let k = 0; k < n; k++) if (this.kind[k] <= 2) this.cupTotal[this.kind[k]] += this.area[k];
    this.totalArea = this.area.reduce((sum,x) => sum+x,0);
    const average=this.totalArea/n;
    this.inverseMass=this.area.map(a=>Math.min(4, average/Math.max(average*.25,a)));
    let cupTop = -Infinity;
    for (let i=0;i<n;i++) if (this.kind[i]<=2) cupTop=Math.max(cupTop,P[3*i+1]);
    this.shoulder = Uint8Array.from(this.kind,(kind,i)=> kind===5 && G.profile!=='band' && P[3*i+1]>cupTop+.008);
    this.bandArea = this.totalArea-this.cupTotal[1]-this.cupTotal[2];
    this.cups = [1,2].map(kind=>Uint32Array.from(this.kind.keys()).filter(i=>this.kind[i]===kind));
    this.frames = this.cups.map(()=>[0,0,0,1]);
    this.excluded = Array.from({length:n},()=>new Set());
    for (let e=0;e<ea.length;e++) { this.excluded[ea[e]].add(eb[e]); this.excluded[eb[e]].add(ea[e]); }
    const slots=2**Math.ceil(Math.log2(n*4));
    this.buckets=new Int32Array(slots); this.next=new Int32Array(n); this.cells=new Int32Array(3*n);
    this.selfPush=new Float32Array(3*n); this.contactCount=new Uint16Array(n);
    this.edgeNext=new Int32Array(this.bendStart); this.edgeSeen=new Int32Array(this.bendStart);
    this.support = [1, 1]; this.pins = null; this.state = 'on'; this.inv = new Float64Array(16); this.follow = null;
    for(let e=0;e<this.el.length;e++) {
      const a=3*this.ea[e],b=3*this.eb[e];
      this.el[e]=Math.hypot(P[a]-P[b],P[a+1]-P[b+1],P[a+2]-P[b+2]);
    }
    this.cupWeights=this.cups.map((vertices,side)=>{
      const center=[0,0,0], mass=this.cupTotal[side+1];
      if (mass<=0) return new Float32Array(n);
      for(const i of vertices) for(let k=0;k<3;k++)center[k]+=this.area[i]*P[3*i+k]/mass;
      const distances=Float32Array.from({length:n},(_,i)=>(P[3*i]-center[0])**2+(P[3*i+1]-center[1])**2+(P[3*i+2]-center[2])**2);
      let variance=0;
      for(const i of vertices) variance+=this.area[i]*distances[i]/mass;
      return distances.map(d=>Math.exp(-d/Math.max(.0025,5.5*variance)));
    });
    this.fitToBody(body);
  }
  // The same upper body standing on reshaped legs (figure.js: fitLegs): fall onto those.
  useBody(H) { this.H=H; this.legs=null; }
  fitToBody(body) {
    this.sizingSim=body.sim;
    const current=cupSurfaceAreas(body.sim);
    this.coverage=current.map((area,i)=>Math.min(1,this.reference.capacity[i]/Math.max(area,1e-9)));
    this.seatPattern(body.sup,this.fitS);
    this.seatPattern(body.nat,this.fitN);
  }
  seatPattern(shape,out) {
    const raw=fitGarment(this.G,shape.p0,out), R=this.pattern, donor=this.reference.donor;
    // Fit one load per cup, averaged over material area. Every nearby seam, bow
    // and hem follows the same continuous displacement, even across UV/mesh islands.
    const shifts=this.cups.map((vertices,side)=>{
      const d=[0,0,0], mass=this.cupTotal[side+1];
      for(const i of vertices) for(let k=0;k<3;k++) d[k]+=(raw[3*i+k]-donor[3*i+k])*this.area[i]/mass;
      const tip=3*this.H.tip[side===0?1:-1], refTip=this.reference.tips[side];
      for(let k=0;k<3;k++) d[k]=.10*d[k]+.90*(shape.p1[tip+k]-refTip[k]);
      const fold=this.reference.folds[side], base=this.reference.shape.p1;
      if(fold.length) {
        let drop=0;
        for(const i of fold)drop+=shape.p1[3*i+1]-base[3*i+1];
        d[1]=.80*drop/fold.length+.20*d[1];
      }
      return d;
    });
    for(let i=0;i<this.n;i++) {
      const a=this.cupWeights[0][i],b=this.cupWeights[1][i], norm=1/Math.max(1,a+b);
      const o=3*i, x=R[o], y=R[o+1], z=R[o+2];
      // The underband can slide lower on the ribs; the shoulder and back collar
      // stay seated. Spread forward tension around the circumference, rather than
      // concentrating all of the permitted stretch near the cup center.
      const left=smooth(-.04,.04,x), torso=.5+.5*z/Math.max(.001,Math.hypot(x,z));
      const tipY=this.reference.tips[this.sideIdx[i]][1];
      const strap=this.kind[i]===5 ? smooth(tipY+.030,tipY+.085,y) : 0;
      const ribX=raw[o]-donor[o],ribY=raw[o+1]-donor[o+1],ribZ=raw[o+2]-donor[o+2];
      const band=1-smooth(.20,.48,y), front=torso*band;
      out[o]=norm*(a*shifts[0][0]+b*shifts[1][0]);
      out[o+1]=band*(left*shifts[0][1]+(1-left)*shifts[1][1]);
      out[o+2]=front*(left*shifts[0][2]+(1-left)*shifts[1][2]);
      // The textile is seated on the wearer, while its yarn lengths still
      // belong to the independently selected pattern body.
      if(this.bandShift){
        const free=1-Math.min(1,a+b);
        for(let c=0;c<3;c++)out[o+c]+=free*(this.bandShift[o+c]-out[o+c]);
      }
      out[o]+=strap*(ribX-out[o]);out[o+1]+=strap*(ribY-out[o+1]);out[o+2]+=strap*(ribZ-out[o+2]);
    }
    for(let k=0;k<out.length;k++)out[k]+=R[k];
    drapeCup(this,shape,out);
    if(this.bandShift || shifts.some(d=>Math.hypot(...d)>.00005))fitWornGarment(this.H,this.G,shape,out,{strapsOnly:true});
    const undercut=this.bandFit==='fits' && Math.min(...this.coverage)<.998?Math.max(0,foldClearance(this,shape,out)):0;
    const foldLoad=smooth(.003,.014,undercut);
    if(out===this.fitS)this.foldLoad=foldLoad;
    if(foldLoad){
      const cupHeight=.5*(this.reference.tips[0][1]+this.reference.tips[1][1])-.032;
      for(let i=0;i<this.n;i++)out[3*i+1]-=foldLoad*undercut*(1-smooth(cupHeight,cupHeight+.30,R[3*i+1]));
    }
    // Find upper and lower displacement envelopes along the material threads.
    // Both have a bounded slope on every sewn edge. Their average smooths a
    // tight seam without scaling the whole garment down around that one edge.
    const n=this.n,range=[0,0,0],lo=new Float64Array(n),hi=new Float64Array(n);
    for(let c=0;c<3;c++){
      let min=Infinity,max=-Infinity;
      for(let i=0;i<n;i++){const d=out[3*i+c]-R[3*i+c];min=Math.min(min,d);max=Math.max(max,d);}
      range[c]=max-min;
    }
    const total=Math.hypot(...range);
    if(total<1e-7)return;
    for(let c=0;c<3;c++){
      const slope=this.fabric.extension*range[c]/total;
      for(let i=0;i<n;i++)lo[i]=hi[i]=out[3*i+c]-R[3*i+c];
      let changed=true;
      while(changed){
        changed=false;
        for(let e=0;e<this.bendStart;e++){
          const a=this.ea[e],b=this.eb[e],limit=slope*this.el[e];
          if(lo[a]>lo[b]+limit+1e-8){lo[a]=lo[b]+limit;changed=true;}
          if(lo[b]>lo[a]+limit+1e-8){lo[b]=lo[a]+limit;changed=true;}
          if(hi[a]<hi[b]-limit-1e-8){hi[a]=hi[b]-limit;changed=true;}
          if(hi[b]<hi[a]-limit-1e-8){hi[b]=hi[a]-limit;changed=true;}
        }
      }
      // When the wire sits high, settle it toward the fold and allow the
      // loaded cup to seat forward within the same per-thread bounds.
      const lowBias=.5+(c===1?.5:c===2?-.48:0)*foldLoad;
      for(let i=0;i<n;i++)out[3*i+c]=R[3*i+c]+lowBias*lo[i]+(1-lowBias)*hi[i];
    }
    if(this.bandFit==='open'){
      const ribs=new RadiusMap();ribs.build(shape.p1,this.H.n1,this.H.arm1);
      const gap=Math.PI*(1-(1+this.fabric.extension)/this.bandRatio);
      for(let i=0;i<n;i++){
        const o=3*i,a=Math.abs(Math.atan2(R[o],R[o+2])),back=smooth(.44*Math.PI,.86*Math.PI,a);
        if(!back)continue;
        const angle=this.seamSide[i]*(a-gap*back),x=Math.sin(angle),z=Math.cos(angle);
        const radius=ribs.sample(ribs.rmax,x,out[o+1],z);
        if(radius>0){out[o]+=back*((radius+.0015)*x-out[o]);out[o+2]+=back*((radius+.0015)*z-out[o+2]);}
      }
    }
  }
  thicknessAt(i) { return this.kind[i]<=2 ? this.fabric.cup : this.fabric.band; }

  // Corotational memory preserves the depth and handedness of each cup only.
  // The two cups, straps and band can still rotate or fold relative to each other.
  shapeCups() {
    const P=this.pos, R=this.pattern, w=this.area;
    for (let side=0;side<2;side++) {
      const vertices=this.cups[side], mass=this.cupTotal[side+1];
      if (mass <= 1e-9) continue;
      let x=0,y=0,z=0,rx=0,ry=0,rz=0;
      for (const v of vertices) {
        const o=3*v, a=w[v]/mass;
        x+=a*P[o]; y+=a*P[o+1]; z+=a*P[o+2]; rx+=a*R[o]; ry+=a*R[o+1]; rz+=a*R[o+2];
      }
      const A=new Float64Array(9);
      for (const v of vertices) {
        const o=3*v, u=R[o]-rx, t=R[o+1]-ry, s=R[o+2]-rz;
        for (let j=0;j<3;j++) {
          const a=w[v]*(P[o+j]-(j===0?x:j===1?y:z));
          A[3*j]+=a*u; A[3*j+1]+=a*t; A[3*j+2]+=a*s;
        }
      }
      const m=extractRotation(A,this.frames[side]), k=this.fabric.memory;
      for (const v of vertices) {
        if (this.attached[v]) continue;
        const o=3*v,a=R[o]-rx,b=R[o+1]-ry,c=R[o+2]-rz;
        P[o]+=k*(x+m[0]*a+m[1]*b+m[2]*c-P[o]);
        P[o+1]+=k*(y+m[3]*a+m[4]*b+m[5]*c-P[o+1]);
        P[o+2]+=k*(z+m[6]*a+m[7]*b+m[8]*c-P[o+2]);
      }
    }
  }

  // Proximity + swept vertex/triangle contacts. A particle crossing a non-neighbor
  // triangle is returned to its entry side; barycentric reactions move the other layer too.
  separateLayers() {
    const P=this.pos,Q=this.prev,cell=.012,heads=this.buckets,next=this.next,cells=this.cells;
    const mask=heads.length-1, hash=(x,y,z)=>(Math.imul(x,73856093)^Math.imul(y,19349663)^Math.imul(z,83492791))&mask;
    const push=this.selfPush,count=this.contactCount;
    heads.fill(-1); push.fill(0); count.fill(0);
    for (let i=0;i<this.n;i++) {
      const o=3*i,x=cells[o]=Math.floor(P[o]/cell),y=cells[o+1]=Math.floor(P[o+1]/cell),z=cells[o+2]=Math.floor(P[o+2]/cell);
      const h=hash(x,y,z);next[i]=heads[h];heads[h]=i;
    }
    const end=this.index.length-(this.seamOpen?this.seamIndexCount:0), T=this.index;
    const margin=Math.max(this.fabric.cup,this.fabric.band)+.003;
    for (let f=0;f<end;f+=3) {
      const a=T[f],b=T[f+1],c=T[f+2],i=3*a,j=3*b,k=3*c,ax=P[i],ay=P[i+1],az=P[i+2];
      const ux=P[j]-ax,uy=P[j+1]-ay,uz=P[j+2]-az,vx=P[k]-ax,vy=P[k+1]-ay,vz=P[k+2]-az;
      let nx=uy*vz-uz*vy,ny=uz*vx-ux*vz,nz=ux*vy-uy*vx;
      const nn=nx*nx+ny*ny+nz*nz; if(nn<1e-16)continue;
      const inv=1/Math.sqrt(nn); nx*=inv;ny*=inv;nz*=inv;
      const uu=ux*ux+uy*uy+uz*uz,uv=ux*vx+uy*vy+uz*vz,vv=vx*vx+vy*vy+vz*vz;
      const x0=Math.floor((Math.min(ax,P[j],P[k])-margin)/cell), x1=Math.floor((Math.max(ax,P[j],P[k])+margin)/cell);
      const y0=Math.floor((Math.min(ay,P[j+1],P[k+1])-margin)/cell), y1=Math.floor((Math.max(ay,P[j+1],P[k+1])+margin)/cell);
      const z0=Math.floor((Math.min(az,P[j+2],P[k+2])-margin)/cell), z1=Math.floor((Math.max(az,P[j+2],P[k+2])+margin)/cell);
      const fabric=(this.thicknessAt(a)+this.thicknessAt(b)+this.thicknessAt(c))/3;
      const fa=1-this.attached[a],fb=1-this.attached[b],fc=1-this.attached[c];
      for(let x=x0;x<=x1;x++)for(let y=y0;y<=y1;y++)for(let z=z0;z<=z1;z++){
        for(let v=heads[hash(x,y,z)];v>=0;v=next[v]){
          const o=3*v;
          if(cells[o]!==x||cells[o+1]!==y||cells[o+2]!==z||v===a||v===b||v===c)continue;
          if(this.attached[v]&&!fa&&!fb&&!fc)continue;
          const dx=P[o]-ax,dy=P[o+1]-ay,dz=P[o+2]-az,dist=dx*nx+dy*ny+dz*nz;
          if(Math.abs(dist)>margin)continue;
          const thick=(this.thicknessAt(v)+fabric)*.5;
          const u=dx*ux+dy*uy+dz*uz,w=dx*vx+dy*vy+dz*vz;
          const wb=(vv*u-uv*w)/nn,wc=(uu*w-uv*u)/nn,wa=1-wb-wc;
          if(wa<0||wb<0||wc<0)continue;
          const ring=this.excluded[v];if(ring.has(a)||ring.has(b)||ring.has(c))continue;
          // Narrow hems are already doubled and sewn in the source mesh.
          const R=this.pattern,rx=R[o]-(wa*R[i]+wb*R[j]+wc*R[k]),ry=R[o+1]-(wa*R[i+1]+wb*R[j+1]+wc*R[k+1]),rz=R[o+2]-(wa*R[i+2]+wb*R[j+2]+wc*R[k+2]);
          if(rx*rx+ry*ry+rz*rz < (1.25*thick)**2)continue;
          const old=(Q[o]-(wa*Q[i]+wb*Q[j]+wc*Q[k]))*nx+(Q[o+1]-(wa*Q[i+1]+wb*Q[j+1]+wc*Q[k+1]))*ny+(Q[o+2]-(wa*Q[i+2]+wb*Q[j+2]+wc*Q[k+2]))*nz;
          const sign=Math.abs(old)>.18*thick?Math.sign(old):(Math.sign(dist)||1),gap=sign*dist;
          if(gap>=thick)continue;
          const fv=1-this.attached[v],den=fv+wa*wa*fa+wb*wb*fb+wc*wc*fc; if(den<.0001)continue;
          const correction=sign*Math.min(.004,thick-gap)/Math.max(.45,den);
          const dv=correction*fv,da=correction*wa*fa,db=correction*wb*fb,dc=correction*wc*fc;
          push[o]+=dv*nx;push[o+1]+=dv*ny;push[o+2]+=dv*nz;
          push[i]-=da*nx;push[i+1]-=da*ny;push[i+2]-=da*nz;
          push[j]-=db*nx;push[j+1]-=db*ny;push[j+2]-=db*nz;
          push[k]-=dc*nx;push[k+1]-=dc*ny;push[k+2]-=dc*nz;
          count[v]++;count[a]++;count[b]++;count[c]++;
        }
      }
    }
    this.separateHems();
    // One area can meet several layers in a dense knot. Simultaneous contacts
    // share its displacement instead of injecting one full impulse per triangle.
    for(let i=0;i<this.n;i++) if(count[i]) {
      const o=3*i;
      for(let c=0;c<3;c++) {
        const change=push[o+c]/count[i];
        P[o+c]+=change; Q[o+c]+=.65*change;
      }
    }
  }

  // A narrow strap can cross another edge without placing a vertex on the opposite
  // triangle. Test the open rims against material edges at their closest interior points.
  separateHems() {
    const P=this.pos,Q=this.prev,heads=this.buckets,next=this.edgeNext,seen=this.edgeSeen,cell=.016;
    const hash=(x,y,z)=>(Math.imul(x,73856093)^Math.imul(y,19349663)^Math.imul(z,83492791))&(heads.length-1);
    heads.fill(-1);seen.fill(-1);
    let radius=0;
    for(const e of this.fabricEdges){
      if(this.broken[e])continue;
      const i=3*this.ea[e],j=3*this.eb[e], x=(P[i]+P[j])*.5,y=(P[i+1]+P[j+1])*.5,z=(P[i+2]+P[j+2])*.5;
      const h=hash(Math.floor(x/cell),Math.floor(y/cell),Math.floor(z/cell));next[e]=heads[h];heads[h]=e;
      radius=Math.max(radius,Math.hypot(P[i]-x,P[i+1]-y,P[i+2]-z));
    }
    const margin=radius+Math.max(this.fabric.cup,this.fabric.band)+.002, push=this.selfPush, contacts=this.contactCount;
    for(const e of this.hems){
      if(this.broken[e])continue;
      const a=this.ea[e],b=this.eb[e],i=3*a,j=3*b,ux=P[j]-P[i],uy=P[j+1]-P[i+1],uz=P[j+2]-P[i+2],uu=ux*ux+uy*uy+uz*uz;
      const x0=Math.floor((Math.min(P[i],P[j])-margin)/cell),x1=Math.floor((Math.max(P[i],P[j])+margin)/cell);
      const y0=Math.floor((Math.min(P[i+1],P[j+1])-margin)/cell),y1=Math.floor((Math.max(P[i+1],P[j+1])+margin)/cell);
      const z0=Math.floor((Math.min(P[i+2],P[j+2])-margin)/cell),z1=Math.floor((Math.max(P[i+2],P[j+2])+margin)/cell);
      for(let x=x0;x<=x1;x++)for(let y=y0;y<=y1;y++)for(let z=z0;z<=z1;z++)for(let f=heads[hash(x,y,z)];f>=0;f=next[f]){
        if(seen[f]===e||f===e)continue;seen[f]=e;
        const c=this.ea[f],d=this.eb[f],k=3*c,l=3*d;
        if(a===c||a===d||b===c||b===d||(this.attached[a]&&this.attached[b]&&this.attached[c]&&this.attached[d]))continue;
        const vx=P[l]-P[k],vy=P[l+1]-P[k+1],vz=P[l+2]-P[k+2],rx=P[i]-P[k],ry=P[i+1]-P[k+1],rz=P[i+2]-P[k+2];
        const vv=vx*vx+vy*vy+vz*vz,uv=ux*vx+uy*vy+uz*vz,ur=ux*rx+uy*ry+uz*rz,vr=vx*rx+vy*ry+vz*rz,det=uu*vv-uv*uv;
        if(det<1e-16)continue;
        const s=(uv*vr-vv*ur)/det,t=(uu*vr-uv*ur)/det;
        if(s<=.03||s>=.97||t<=.03||t>=.97)continue;
        const nx=(uy*vz-uz*vy)/Math.sqrt(det),ny=(uz*vx-ux*vz)/Math.sqrt(det),nz=(ux*vy-uy*vx)/Math.sqrt(det);
        const dist=rx*nx+ry*ny+rz*nz,thick=(this.thicknessAt(a)+this.thicknessAt(b)+this.thicknessAt(c)+this.thicknessAt(d))*.25;
        if(Math.abs(dist)>thick+.002)continue;
        if(this.excluded[a].has(c)||this.excluded[a].has(d)||this.excluded[b].has(c)||this.excluded[b].has(d))continue;
        const wa=1-s,wb=s,wc=1-t,wd=t,R=this.pattern;
        let rest2=0,old=0;
        for(let m=0;m<3;m++){
          const rest=wa*R[i+m]+wb*R[j+m]-wc*R[k+m]-wd*R[l+m];rest2+=rest*rest;
          old+=(wa*Q[i+m]+wb*Q[j+m]-wc*Q[k+m]-wd*Q[l+m])*(m===0?nx:m===1?ny:nz);
        }
        if(rest2 < (1.25*thick)**2)continue;
        const sign=Math.abs(old)>.18*thick?Math.sign(old):(Math.sign(dist)||1), gap=sign*dist;
        if(gap>=thick)continue;
        const fa=1-this.attached[a],fb=1-this.attached[b],fc=1-this.attached[c],fd=1-this.attached[d];
        const den=wa*wa*fa+wb*wb*fb+wc*wc*fc+wd*wd*fd, scale=sign*Math.min(.004,thick-gap)/Math.max(.45,den);
        const pa=wa*fa*scale,pb=wb*fb*scale,pc=wc*fc*scale,pd=wd*fd*scale;
        push[i]+=pa*nx;push[i+1]+=pa*ny;push[i+2]+=pa*nz;push[j]+=pb*nx;push[j+1]+=pb*ny;push[j+2]+=pb*nz;
        push[k]-=pc*nx;push[k+1]-=pc*ny;push[k+2]-=pc*nz;push[l]-=pd*nx;push[l+1]-=pd*ny;push[l+2]-=pd*nz;
        contacts[a]++;contacts[b]++;contacts[c]++;contacts[d]++;
      }
    }
  }

  // anchor = the garment's fit on the current rest shape, carried along by the simulated skin under it
  // follow: level-1 offsets of the skin the cloth is bound to, beyond the simulated tissue's (an arm being dragged moves the
  // shoulders under the straps: src/app/figure.js), or null
  computeAnchors(M, soft) {
    const e = M.elements, A = this.anchor, B = this.G.bind, S = this.fitS, N = this.fitN, D = soft.disp, sup = soft.sup, F = this.follow;
    for (let k = 0; k < this.n; k++) {
      const q = 9 * k, a = 3 * B[q], b = 3 * B[q + 1], c = 3 * B[q + 2], wa = B[q + 3], wb = B[q + 4], wc = B[q + 5], t = 1 - sup[this.sideIdx[k]], o = 3 * k;
      let x = S[o] + (N[o] - S[o]) * t + wa * D[a] + wb * D[b] + wc * D[c], y = S[o + 1] + (N[o + 1] - S[o + 1]) * t + wa * D[a + 1] + wb * D[b + 1] + wc * D[c + 1], z = S[o + 2] + (N[o + 2] - S[o + 2]) * t + wa * D[a + 2] + wb * D[b + 2] + wc * D[c + 2];
      if (F) { x += wa * F[a] + wb * F[b] + wc * F[c]; y += wa * F[a + 1] + wb * F[b + 1] + wc * F[c + 1]; z += wa * F[a + 2] + wb * F[b + 2] + wc * F[c + 2]; }
      A[o] = e[0] * x + e[4] * y + e[8] * z + e[12]; A[o + 1] = e[1] * x + e[5] * y + e[9] * z + e[13]; A[o + 2] = e[2] * x + e[6] * y + e[10] * z + e[14];
    }
  }
  dress(M, soft) {
    this.computeAnchors(M, soft);
    for (const frame of this.frames) { frame[0]=frame[2]=0; const yaw=.5*Math.atan2(M.elements[8],M.elements[0]); frame[1]=Math.sin(yaw); frame[3]=Math.cos(yaw); }
    this.pos.set(this.anchor); this.prev.set(this.anchor); this.attached.fill(1); this.broken.fill(0); this.seamOpen = false; this.adj = null; this.settle = 0;
    this.support = [1, 1]; this.state = 'on'; this.pins = null; this.tether = null; this.awake = 1;
    if(this.bandFit==='cannot-pull-over'){
      // An intact loop which cannot pass over the ribs stays off the body.
      let left=Infinity;for(let k=0;k<this.n;k++)left=Math.min(left,this.fitS[3*k]);
      const dx=this.H.bounds.max[0]+.025-left,m=M.elements;
      for(let k=0;k<this.n;k++)for(let c=0;c<3;c++)this.pos[3*k+c]+=dx*m[c];
      this.prev.set(this.pos);this.release(false);
    } else if(this.bandFit==='open' || this.bandFit==='loose'){
      if(this.bandFit==='open')this.untie();
      if(!this.shoulder.some(Boolean)){this.release(false);return;}
      // With no tension around the ribs only the straps and upper cup
      // remain anchored. Lower cup panels and the open ends can fall.
      this.state='loose';this.support.fill(0);
      for(let i=0;i<this.n;i++){
        const kind=this.kind[i],side=this.sideIdx[i];
        const held=kind<=2 && this.pattern[3*i+1]>=this.reference.tips[side][1];
        this.attached[i]=held || this.shoulder[i];
        if(held)this.support[side]+=this.area[i]/this.cupTotal[kind];
      }
    }
  }
  wake(t = 1.5) { this.awake = Math.max(this.awake || 0, t); }
  step(dt, M, soft, rmap) {
    if (!(this.awake > 0) && !this.pins) return;
    this.awake -= dt;
    const P = this.pos, Q = this.prev, A = this.anchor, att = this.attached, n = this.n;
    this.computeAnchors(M, soft);
    const fingers = soft.squeeze?.contacts;
    if (fingers && this.state !== 'off') this.settle = .18;
    if (this.state === 'on' && !this.pins && this.settle <= 0) {
      Q.set(P); P.set(A); return;
    }
    this.settle -= dt;
    const damp = Math.exp(-dt * (this.pins ? .9 : 2.2)), gy = -9.8 * dt * dt;
    for (let k = 0; k < n; k++) {
      const o = 3 * k;
      for (let c = 0; c < 3; c++) { const x = P[o + c], v = (x - Q[o + c]) * damp; Q[o + c] = x; P[o + c] = x + v + (c === 1 ? gy : 0); }
    }
    const inv = invertRigid(M.elements, this.inv), e = M.elements;
    const anyLoose = this.state !== 'on';
    const { ea, eb, es, el, broken } = this;
    for (let it = 0; it < 5; it++) {
      for (let q = 0; q < ea.length; q++) {
        if (broken[q] || (q >= this.bendStart && it !== 2)) continue;
        const a = 3 * ea[q], b = 3 * eb[q], dx = P[b] - P[a], dy = P[b + 1] - P[a + 1], dz = P[b + 2] - P[a + 2];
        const len = Math.sqrt(dx * dx + dy * dy + dz * dz); if (len < 1e-9) continue;
        let stiffness=es[q];
        if (q < this.bendStart && stiffness===1 && this.kind[ea[q]]===5 && this.kind[eb[q]]===5 && len>el[q] && el[q]>.0001) {
          const extension=this.shoulder[ea[q]] && this.shoulder[eb[q]] ? .12 : this.fabric.extension;
          stiffness=.70+.30*Math.min(1,(len/el[q]-1)/extension);
        }
        const wa=anyLoose?this.inverseMass[ea[q]]:1, wb=anyLoose?this.inverseMass[eb[q]]:1;
        const correction=(len-el[q])/len*stiffness/(wa+wb), ca=wa*correction, cb=wb*correction;
        P[a] += ca*dx; P[a+1] += ca*dy; P[a+2] += ca*dz; P[b] -= cb*dx; P[b+1] -= cb*dy; P[b+2] -= cb*dz;
      }
      for (let k = 0; k < n; k++) {
        const o = 3 * k, dx = A[o]-P[o], dy = A[o+1]-P[o+1], dz = A[o+2]-P[o+2];
        // Tension in an intact band gently reseats a displaced nearby patch.
        const recover = !att[k] && this.state!=='off' && !this.pins && !this.seamOpen && this.bandFit!=='loose' && dx*dx+dy*dy+dz*dz < .06**2;
        if (!att[k] && !recover) continue;
        const pull = att[k] ? (this.pins ? .55 : .16) : .045;
        P[o] += dx*pull; P[o+1] += dy*pull; P[o+2] += dz*pull;
        if (recover && dx*dx+dy*dy+dz*dz < .005**2) att[k] = 1;
      }
      if (this.pins) for (const p of this.pins) { const o = 3 * p.k; P[o] += (p.x - P[o]) * p.w; P[o + 1] += (p.y - P[o + 1]) * p.w; P[o + 2] += (p.z - P[o + 2]) * p.w; }
      if (this.tether && this.state !== 'on') {
        let cx = 0, cy = 0, cz = 0, m = 0; for (const p of this.pins) if (p.f > .5) { cx += p.x; cy += p.y; cz += p.z; m++; }
        if (m) { cx /= m; cy /= m; cz /= m;
          for (let k = 0; k < n; k++) { if (att[k]) continue; const o = 3 * k, lim = this.tether[k] * (1+this.fabric.extension) + .006; if (!isFinite(lim)) continue;
            const dx = P[o] - cx, dy = P[o + 1] - cy, dz = P[o + 2] - cz, d = Math.hypot(dx, dy, dz);
            if (d > lim) { const f = lim / d; P[o] = cx + dx * f; P[o + 1] = cy + dy * f; P[o + 2] = cz + dz * f; } } }
      }
      if (anyLoose && it === 2) this.shapeCups();
      if (anyLoose && it === 4) {
        this.separateLayers();
        // The yarn locks in tension, while matched distances in compression can fold.
        for(let q=this.bendStart-1;q>=0;q--) {
          if (broken[q] || es[q]!==1) continue;
          const a=ea[q],b=eb[q],i=3*a,j=3*b,dx=P[j]-P[i],dy=P[j+1]-P[i+1],dz=P[j+2]-P[i+2];
          const limit=el[q]*(1+(this.shoulder[a] && this.shoulder[b] ? .12 : this.fabric.extension));
          const len=Math.sqrt(dx*dx+dy*dy+dz*dz);
          if (len<=limit || len<1e-8) continue;
          const wa=att[a]?0:this.inverseMass[a],wb=att[b]?0:this.inverseMass[b];
          if (!wa&&!wb)continue;
          const scale=(len-limit)/(len*(wa+wb)),sa=wa*scale,sb=wb*scale;
          P[i]+=sa*dx;P[i+1]+=sa*dy;P[i+2]+=sa*dz;
          P[j]-=sb*dx;P[j+1]-=sb*dy;P[j+2]-=sb*dz;
        }
      }
      if (anyLoose && it >= 3) for (let k = 0; k < n; k++) if (!att[k]) this.collide(3 * k, inv, e, rmap);
      if (fingers && it >= 3) projectFingerPads(P, fingers);
      if (it >= 3) soft.squeeze?.surfaceContact?.project(P);
    }
    // fabric that is being pulled drags the tissue it still holds (the body pulls back through the anchors)
    if (this.pins) {
      const B = this.G.bind, mob = soft.g.mob, SP = soft.pos, DRAG = .35;
      for (let k = 0; k < n; k++) {
        if (!att[k] || this.kind[k] > 2) continue;
        const o = 3 * k, dx = (P[o] - A[o]) * DRAG, dy = (P[o + 1] - A[o + 1]) * DRAG, dz = (P[o + 2] - A[o + 2]) * DRAG, q = 9 * k;
        for (let c = 0; c < 3; c++) { const v = B[q + c], w = B[q + 3 + c] * mob[v]; if (w > 0) { SP[3 * v] += dx * w; SP[3 * v + 1] += dy * w; SP[3 * v + 2] += dz * w; } }
      }
      soft.wake(.5);
    }
    // peel and break
    let live = 0, gripX=0,gripY=0,gripZ=0,gripWeight=0;
    if (this.pins) for (const p of this.pins) if (p.f>.5) { gripX+=p.x*p.f;gripY+=p.y*p.f;gripZ+=p.z*p.f;gripWeight+=p.f; }
    if (gripWeight) { gripX/=gripWeight;gripY/=gripWeight;gripZ/=gripWeight; }
    for (let k = 0; k < n; k++) {
      if (!att[k]) continue;
      const o = 3 * k, d = Math.hypot(P[o] - A[o], P[o + 1] - A[o + 1], P[o + 2] - A[o + 2]);
      // A held patch cannot stretch a strap beyond its available length along the cloth.
      const slack=.033, beyondReach=gripWeight && Math.hypot(gripX-A[o],gripY-A[o+1],gripZ-A[o+2]) > this.tether[k]*(1+this.fabric.extension)+slack;
      if (d > BREAK[this.kind[k]] || beyondReach) { att[k] = 0; this.state = 'loose'; continue; }
      live++;
    }
    // tension peel: a stretched link between loose and held cloth lifts the held side
    if (this.state === 'loose' && this.pins) {
      for (let q = 0; q < ea.length; q++) {
        if (broken[q] || es[q] !== 1) continue;
        const a = ea[q], b = eb[q]; if (att[a] === att[b]) continue;
        const i = 3 * a, j = 3 * b, len = Math.hypot(P[j] - P[i], P[j + 1] - P[i + 1], P[j + 2] - P[i + 2]);
        if (len > el[q] * 1.2 + .004) { att[att[a] ? a : b] = 0; live--; }
      }
    }
    // the tie: once any of it gives, all of it is undone
    let claspOpen = this.seamOpen;
    if (!claspOpen) for (const q of this.claspEdges) {
      const a = 3 * ea[q], b = 3 * eb[q], len = Math.hypot(P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]);
      if (len > el[q] * 1.6 + .006) { claspOpen = true; break; }
    }
    if (this.pins && this.claspGrip && !this.seamOpen) {
      // Local load directly on a fastener opens the tie/clasp without dragging a whole cup.
      const lifted=this.pins.some(p=>p.f>.4 && this.claspVertices.has(p.k) &&
        Math.hypot(P[3*p.k]-A[3*p.k],P[3*p.k+1]-A[3*p.k+1],P[3*p.k+2]-A[3*p.k+2])>.024);
      if (lifted) { this.release(); live=0; }
    }
    if (this.state === 'loose') {
      const held=[0,0,0]; // supported surface area of right cup, left cup, and band
      for (let i=0;i<n;i++) if (att[i]) held[this.kind[i]<=2 ? this.kind[i]-1 : 2]+=this.area[i];
      const cup=Math.min(held[0]/(this.cupTotal[1]||1),held[1]/(this.cupTotal[2]||1));
      const band=held[2]/(this.bandArea||1);
      // Once one cup has peeled almost clear, the remaining load reaches the fastening.
      const bandRelease = this.G.closure === 'tie' || this.G.profile === 'soft' || !this.G.profile ? .965 : .90;
      const slip = this.G.profile==='band' && cup<.14 && held[0]+held[1]<.42*(this.cupTotal[1]+this.cupTotal[2]);
      const unlocked = this.pullOver ? band<.46 && cup<.16 : claspOpen || (cup<.20 && band<bandRelease);
      if (this.pins && (unlocked || slip)) {
        this.release(unlocked); // the intact pullover still has to slide on the torso collision surface
        live=0;
      } else if (!this.pullOver && claspOpen && !this.seamOpen) this.untie();
    }
    let vmax = 0; for (let k = 0; k < 3 * n; k++) { const v = Math.abs(P[k] - Q[k]); if (v > vmax) vmax = v; }
    if (vmax / dt > .05 || this.pins) this.awake = Math.max(this.awake, .3);
    if (live === n && !this.pins && !this.seamOpen) this.state = 'on';
    this.support.fill(0);
    if (this.state !== 'off') for (let k = 0; k < n; k++) {
      const kind = this.kind[k]; if (kind > 2 || !att[k]) continue;
      const o = 3 * k, gap = Math.hypot(P[o]-A[o], P[o+1]-A[o+1], P[o+2]-A[o+2]);
      this.support[kind-1] += this.area[k] * (1 - smooth(.001, BREAK[kind], gap)) / this.cupTotal[kind];
    }
    for (let side = 0; side < 2; side++) this.support[side] = Math.min(1, this.support[side]);
    if (this.state === 'on' && !this.pins && this.settle <= 0) this.support.fill(1);
  }
  // Long-range attachments (Kim et al. 2012): measure every particle's distance across
  // the cloth from the grabbed patch, then never let it hang further than that.
  grab(pins) {
    this.pins = pins;
    this.claspGrip=!this.pullOver && pins.some(p=>p.f>.4 && this.claspVertices.has(p.k));
    const n = this.n, dist = new Float64Array(n).fill(Infinity), adj = this.adj || (this.adj = this.buildAdj());
    const heap = [];
    for (const p of pins) if (p.f > .5) { dist[p.k] = 0; heap.push([0, p.k]); }
    while (heap.length) { // small graph: a sorted array is enough
      heap.sort((a, b) => b[0] - a[0]); const [d, u] = heap.pop(); if (d > dist[u]) continue;
      for (const [v, w] of adj[u]) if (d + w < dist[v]) { dist[v] = d + w; heap.push([d + w, v]); }
    }
    this.tether = dist;
  }
  buildAdj() {
    const adj = Array.from({ length: this.n }, () => []);
    for (let q = 0; q < this.ea.length; q++) if (this.es[q] === 1 && !this.broken[q]) { const a = this.ea[q], b = this.eb[q]; adj[a].push([b, this.el[q]]); adj[b].push([a, this.el[q]]); }
    return adj;
  }
  ungrab() { if (this.pins) { this.settle = .18; this.wake(); } this.pins = null; this.tether = null; }
  untie() {
    if (this.seamOpen || this.pullOver) return;
    for (const q of this.claspEdges) this.broken[q] = 1;
    this.seamOpen = true; this.adj = null;
    if (this.pins) this.grab(this.pins);
  }
  release(open = true) { this.awake = 3; this.attached.fill(0); if(open)this.untie(); this.state = 'off'; this.support = [0, 0]; }
  collide(o, inv, e, rmap) {
    const P = this.pos, Q = this.prev;
    // world floor + pedestal top
    const wr = Math.hypot(P[o], P[o + 2]);
    const clearance=.5*this.thicknessAt(o/3), top=FLOOR_Y+clearance;
    if (!this.H.fullBody && P[o + 1] < top && wr < .169) {
      if (Q[o+1] >= FLOOR_Y && wr <= .147) { P[o+1] = top; friction(P, Q, o); }
      else {
        for (let k = 2; k < PLINTH_PROFILE.length - 1; k++) {
          const [r0,y0] = PLINTH_PROFILE[k-1], [r1,y1] = PLINTH_PROFILE[k], y = Math.max(LEGACY_GROUND, P[o+1]);
          if (y < y0 || y > y1) continue;
          const radius = r0 + (r1-r0)*(y-y0)/(y1-y0) + clearance;
          if (wr < radius) {
            if (FLOOR_Y - y < radius - wr && y > FLOOR_Y - .01) { P[o+1] = top; friction(P,Q,o); }
            else { P[o] = (wr ? P[o]/wr : 1)*radius; P[o+2] = (wr ? P[o+2]/wr : 0)*radius; }
          }
          break;
        }
      }
    }
    if (P[o + 1] < this.floorY+clearance) { P[o + 1] = this.floorY+clearance; friction(P, Q, o); }
    const x = P[o], y = P[o + 1], z = P[o + 2];
    const lx = inv[0] * x + inv[4] * y + inv[8] * z + inv[12], ly = inv[1] * x + inv[5] * y + inv[9] * z + inv[13], lz = inv[2] * x + inv[6] * y + inv[10] * z + inv[14];
    if (this.H.fullBody && this.H.leg1 && ly<rmap.y0+.006) {
      if (ly<this.H.floorY-clearance) return;
      this.legs ??= getLegCollider(this.H);
      this.legs.collide(P,Q,o,lx,ly,lz,e,clearance+.0007);
      return;
    }
    const r = Math.hypot(lx, lz); if (r < 1e-6) return;
    const pad = .004, rin = rmap.sample(rmap.rmin, lx, ly, lz), rout = rin < 0 ? -1 : rmap.sample(rmap.rmax, lx, ly, lz, true);
    if (rin < 0) return;
    let target = -1;
    if (r < rin + pad) target = rin + pad;
    else if (r < rout + pad && rout + pad - r < .028) target = rout + pad;
    if (target < 0) return;
    const s = target / r, nx = lx * s, nz = lz * s;
    P[o] = e[0] * nx + e[4] * ly + e[8] * nz + e[12]; P[o + 1] = e[1] * nx + e[5] * ly + e[9] * nz + e[13]; P[o + 2] = e[2] * nx + e[6] * ly + e[10] * nz + e[14];
    friction(P, Q, o, .5);
  }
}

function friction(P, Q, o, f = .7) {
  Q[o] += (P[o] - Q[o]) * f; Q[o + 2] += (P[o + 2] - Q[o + 2]) * f;
}
