// Layered solid contact from the actual posed glove, measured along the grasp normal.
// Coordinates are relative to the glove origin, so translating an unchanged pose reuses it.
// Allow the contact gradient to decay beyond the last glove triangle. An
// 8 mm rim left a sharp jump from the compressed skin to the unpressed tissue.
const CELL=.002, BORDER=32;
const direction = (p, q) => p.x*q.x + p.y*q.y + p.z*q.z;

// Continuous depth on a projected tissue boundary. A partly covered cell
// contributes through its finite corners rather than switching at the cell edge.
function depthAt(field,cell,k,w,tx,ty) {
  if(k<0)return field[cell];
  const a=field[k],b=field[k+1],c=field[k+w],d=field[k+w+1];
  if(Number.isFinite(a+b+c+d))return (a+(b-a)*tx)*(1-ty)+(c+(d-c)*tx)*ty;
  let sum=0,weight=0;
  if(Number.isFinite(a)){const f=(1-tx)*(1-ty);sum+=a*f;weight+=f;}
  if(Number.isFinite(b)){const f=tx*(1-ty);sum+=b*f;weight+=f;}
  if(Number.isFinite(c)){const f=(1-tx)*ty;sum+=c*f;weight+=f;}
  if(Number.isFinite(d)){const f=tx*ty;sum+=d*f;weight+=f;}
  return weight>1e-7 ? sum/weight : -Infinity;
}

export class HandContact {
  update(mesh, grasp) {
    mesh.parent?.updateWorldMatrix(true,false);
    mesh.updateMatrixWorld(true);
    const m = mesh.matrixWorld.elements, bones = mesh.skeleton?.bones ?? [];
    this.ox=m[12]; this.oy=m[13]; this.oz=m[14];
    const tangent=grasp.tangent, normal=grasp.normal;
    let changed = mesh !== this.mesh || grasp !== this.grasp;
    if (changed) {
      this.mesh = mesh; this.grasp = grasp;
      this.pose = new Float64Array(9 + 6 + 16*bones.length + (mesh.morphTargetInfluences?.length ?? 0));
      this.nextPose = new Float64Array(this.pose.length);
      this.xyz = new Float32Array(mesh.geometry.attributes.position.count*3);
      this.vector = mesh.position.clone();
    }
    let i=0;
    const compare = value => { if (Math.abs(this.pose[i]-value)>1e-6) changed=true; this.nextPose[i++]=value; };
    for (let c=0;c<3;c++) for (let r=0;r<3;r++) compare(m[4*c+r]);
    for (const v of [tangent,normal]) { compare(v.x); compare(v.y); compare(v.z); }
    for (const bone of bones) for (const v of bone.matrix.elements) compare(v);
    for (const v of mesh.morphTargetInfluences ?? []) compare(v);
    if (!changed) return false;
    [this.pose,this.nextPose]=[this.nextPose,this.pose];
    this.tissueKey=null; this.roofReady=false;
    this.t = {...tangent}; this.n = {...normal};
    this.b = {x:normal.y*tangent.z-normal.z*tangent.y, y:normal.z*tangent.x-normal.x*tangent.z, z:normal.x*tangent.y-normal.y*tangent.x};
    const P=this.xyz, v=this.vector;
    let minX=Infinity, maxX=-Infinity, minY=Infinity, maxY=-Infinity;
    for (let i=0;i<P.length/3;i++) {
      mesh.getVertexPosition(i,v).applyMatrix4(mesh.matrixWorld);
      v.x-=this.ox; v.y-=this.oy; v.z-=this.oz;
      const x=direction(v,this.t)/CELL, y=direction(v,this.b)/CELL, o=3*i;
      P[o]=x; P[o+1]=y; P[o+2]=direction(v,this.n);
      minX=Math.min(minX,x); maxX=Math.max(maxX,x); minY=Math.min(minY,y); maxY=Math.max(maxY,y);
    }
    this.left=Math.floor(minX)-BORDER; this.bottom=Math.floor(minY)-BORDER;
    this.w=Math.ceil(maxX)-this.left+BORDER+1; this.h=Math.ceil(maxY)-this.bottom+BORDER+1;
    const length=this.w*this.h;
    if (!this.head || this.head.length<length) { this.head=new Int32Array(length); this.low=new Float32Array(length); }
    this.low.fill(Infinity,0,length); this.head.fill(-1,0,length); this.links=0;
    for (let i=0;i<P.length;i+=3) { P[i]-=this.left; P[i+1]-=this.bottom; }
    const index=mesh.geometry.index?.array, count=index?.length ?? P.length/3;
    if (!this.tris || this.tris.length<count*3) this.tris=new Float64Array(count*3);
    if (!this.next) { this.next=new Int32Array(5*count); this.face=new Int32Array(5*count); }
    this.hits ??= []; this.slopes ??= [];
    for (let i=0;i<count;i+=3) this.triangle(i*3,3*(index?.[i]??i),3*(index?.[i+1]??i+1),3*(index?.[i+2]??i+2));
    return true;
  }

  // Bin the actual triangles. Opposite surfaces of a curled finger or folded palm
  // remain separate: a point in the air between them must never be pushed through both.
  triangle(id,a,b,c) {
    const p=this.xyz, ax=p[a], ay=p[a+1], az=p[a+2], bx=p[b], by=p[b+1], bz=p[b+2], cx=p[c], cy=p[c+1], cz=p[c+2];
    const ux=bx-ax, uy=by-ay, vx=cx-ax, vy=cy-ay, det=ux*vy-uy*vx;
    if (Math.abs(det)<1e-10) return;
    const dux=vy/det, duy=-vx/det, dvx=-uy/det, dvy=ux/det;
    const dzdx=dux*(bz-az)+dvx*(cz-az), dzdy=duy*(bz-az)+dvy*(cz-az);
    const tri=this.tris;
    tri[id]=ax; tri[id+1]=ay; tri[id+2]=az;
    tri[id+3]=dux; tri[id+4]=duy; tri[id+5]=dvx; tri[id+6]=dvy; tri[id+7]=dzdx; tri[id+8]=dzdy;
    const minX=Math.floor(Math.min(ax,bx,cx)), maxX=Math.floor(Math.max(ax,bx,cx));
    const minY=Math.floor(Math.min(ay,by,cy)), maxY=Math.floor(Math.max(ay,by,cy));
    for (let y=minY;y<=maxY;y++) for (let x=minX;x<=maxX;x++) {
      const k=y*this.w+x, l=this.links++; this.low[k]=Math.min(this.low[k],az,bz,cz);
      if (l===this.next.length) {
        const next=new Int32Array(l*2), face=new Int32Array(l*2);
        next.set(this.next); face.set(this.face); this.next=next; this.face=face;
      }
      this.next[l]=this.head[k]; this.face[l]=id; this.head[k]=l;
    }
  }

  // The soft layer ends at the ribcage. A separate glove layer behind that wall
  // must not displace foreground tissue; one embedded between skin and ribs must.
  prepareTissue(soft, matrix) {
    const e=matrix.elements??matrix, side=soft.squeeze.side;
    const key=[this.ox,this.oy,this.oz,soft.restVolume[side],...e];
    if (soft===this.soft && this.tissueKey && key.every((x,i)=>Math.abs(x-this.tissueKey[i])<1e-7)) return this.backoff;
    this.soft=soft; this.tissueKey=key;
    const count=this.w*this.h, size=soft.g.n*3;
    if (!this.wall || this.wall.length<count) { this.wall=new Float32Array(count); this.front=new Float32Array(count); }
    if (!this.bodyXYZ || this.bodyXYZ.length<size) {
      this.bodyXYZ=new Float32Array(size);this.materialFloor=new Float32Array(size);
    }
    const {t,b,n,wall,front,bodyXYZ:P}=this, {base,baseN}=soft.g, R=soft.restL;
    // span: tissue of the other side that is one piece with this side's (soft.g.span: the belly across the mirror
    // plane), the same material under the hand
    const span=soft.g.span?.[side], lists=span?[soft.vset[side],span.verts]:[soft.vset[side]];
    if (this.spanned?.length!==soft.g.n) this.spanned=new Uint8Array(soft.g.n);
    this.spanned.fill(0); if (span) for (const i of span.verts) this.spanned[i]=1;
    for (const surface of [wall,front]) {
      surface.fill(-Infinity,0,count);
      for (const list of lists) for (const i of list) {
        const o=3*i, normalDepth=(R[o]-base[o])*baseN[o]+(R[o+1]-base[o+1])*baseN[o+1]+(R[o+2]-base[o+2])*baseN[o+2];
        const minimum=Math.min(normalDepth,.15*normalDepth);
        const x=surface===front?R[o]:base[o]+minimum*baseN[o], y=surface===front?R[o+1]:base[o+1]+minimum*baseN[o+1], z=surface===front?R[o+2]:base[o+2]+minimum*baseN[o+2];
        const X=e[0]*x+e[4]*y+e[8]*z+e[12]-this.ox, Y=e[1]*x+e[5]*y+e[9]*z+e[13]-this.oy, Z=e[2]*x+e[6]*y+e[10]*z+e[14]-this.oz;
        P[o]=(t.x*X+t.y*Y+t.z*Z)/CELL-this.left; P[o+1]=(b.x*X+b.y*Y+b.z*Z)/CELL-this.bottom; P[o+2]=n.x*X+n.y*Y+n.z*Z;
        if(surface===wall){
          // Preserve this particle's own rib plane even when it slides onto
          // a neighbouring chart cell belonging to a different tissue fold.
          const x=baseN[o],y=baseN[o+1],z=baseN[o+2];
          const mx=e[0]*x+e[4]*y+e[8]*z,my=e[1]*x+e[5]*y+e[9]*z,mz=e[2]*x+e[6]*y+e[10]*z;
          const incidence=n.x*mx+n.y*my+n.z*mz,F=this.materialFloor;
          F[o+1]=incidence>.15 ? -CELL*(t.x*mx+t.y*my+t.z*mz)/incidence : 0;
          F[o+2]=incidence>.15 ? -CELL*(b.x*mx+b.y*my+b.z*mz)/incidence : 0;
          F[o]=incidence>.15 ? P[o+2]-F[o+1]*P[o]-F[o+2]*P[o+1] : -Infinity;
        }
      }
      for (const faces of span?[soft.tris[side],span.tris]:[soft.tris[side]])
        for (let i=0;i<faces.length;i+=3) this.rasterBody(surface,3*faces[i],3*faces[i+1],3*faces[i+2]);
    }
    // cover: the outer skin of that side, where the tissue gives it (soft.g.skin: tissue with patches that stay put,
    // and other tissue behind them along this normal). The ceiling starts over it, not over what shows through.
    const skin=soft.g.skin?.[side];
    if(skin){
      if (!this.cover || this.cover.length<count) this.cover=new Float32Array(count);
      this.cover.fill(-Infinity,0,count);
      for (const i of skin.verts) {
        const o=3*i, x=R[o], y=R[o+1], z=R[o+2];
        const X=e[0]*x+e[4]*y+e[8]*z+e[12]-this.ox, Y=e[1]*x+e[5]*y+e[9]*z+e[13]-this.oy, Z=e[2]*x+e[6]*y+e[10]*z+e[14]-this.oz;
        P[o]=(t.x*X+t.y*Y+t.z*Z)/CELL-this.left; P[o+1]=(b.x*X+b.y*Y+b.z*Z)/CELL-this.bottom; P[o+2]=n.x*X+n.y*Y+n.z*Z;
      }
      for (let i=0;i<skin.tris.length;i+=3) this.rasterBody(this.cover,3*skin.tris[i],3*skin.tris[i+1],3*skin.tris[i+2]);
    }
    this.covered=Boolean(skin);
    this.buildTissueRoof();
    let hard=0;
    for (let o=0;o<this.xyz.length;o+=3) {
      const x=this.xyz[o]|0,y=this.xyz[o+1]|0,k=y*this.w+x;
      if (front[k]>=wall[k]) hard=Math.max(hard,wall[k]-this.xyz[o+2]);
    }
    return this.backoff=hard;
  }

  // Form a continuous support surface for the mobile tissue only. A deep crease
  // sheds its load into nearby skin over a proportional distance. An abrupt jump
  // from the back of a knuckle to air would launch a particle whenever it crossed an edge.
  buildTissueRoof() {
    const {w,h,wall,front}=this, count=w*h, cover=this.covered?this.cover:null;
    if (!this.roof || this.roof.length<count) this.roof=new Float32Array(count);
    const roof=this.roof;
    this.roofReady=false; roof.fill(Infinity,0,count);
    for (let y=0;y<h;y++) for (let x=0;x<w;x++) {
      const k=y*w+x;
      if (!Number.isFinite(front[k])) continue;
      // (where other tissue lies behind the skin along this normal (cover), only the glove makes a ceiling: a cell it
      // leaves free takes its ceiling from the cells around it. Started over its own skin instead, a cell that sees
      // only a layer far behind the skin beside it would carry that start sideways under the nearer skin)
      const z=(cover?Math.max(front[k],cover[k]):front[k])+.08, push=this.head[k]<0 ? 0 : this.correction(x+.5,y+.5,z,.00045);
      if(push>0||!cover)roof[k]=z-push;
    }
    const rise=CELL*1.25, diagonal=1.41421356*rise;
    for (const step of [1,-1]) {
      for(let y=step>0?0:h-1;y>=0&&y<h;y+=step)for(let x=step>0?0:w-1;x>=0&&x<w;x+=step){
        const i=y*w+x,prevX=x-step,prevY=y-step;
        let depth=roof[i];
        if(prevX>=0&&prevX<w)depth=Math.min(depth,roof[i-step]+rise);
        if(prevY>=0&&prevY<h){
          const row=prevY*w;depth=Math.min(depth,roof[row+x]+rise);
          if(x>0)depth=Math.min(depth,roof[row+x-1]+diagonal);
          if(x+1<w)depth=Math.min(depth,roof[row+x+1]+diagonal);
        }
        roof[i]=Math.max(wall[i],depth);
      }
    }
    this.roofReady=true;
  }

  // Grow a body-space box (THREE.Box3 and the world-to-body matrix) by the skin
  // that the tissue ceiling actually presses down, sampled every other cell.
  pressedBounds(box, toBody) {
    if (!this.roofReady || !this.tissueKey) return;
    const {w,h,roof,front,t,b,n}=this, e=toBody.elements;
    for (let y=0;y<h;y+=2) for (let x=0;x<w;x+=2) {
      const k=y*w+x;
      if (!(roof[k] < front[k]-.0002)) continue;
      const u=(x+.5+this.left)*CELL, v=(y+.5+this.bottom)*CELL, z=roof[k];
      const X=this.ox+u*t.x+v*b.x+z*n.x, Y=this.oy+u*t.y+v*b.y+z*n.y, Z=this.oz+u*t.z+v*b.z+z*n.z;
      const px=e[0]*X+e[4]*Y+e[8]*Z+e[12], py=e[1]*X+e[5]*Y+e[9]*Z+e[13], pz=e[2]*X+e[6]*Y+e[10]*Z+e[14];
      box.min.x=Math.min(box.min.x,px); box.min.y=Math.min(box.min.y,py); box.min.z=Math.min(box.min.z,pz);
      box.max.x=Math.max(box.max.x,px); box.max.y=Math.max(box.max.y,py); box.max.z=Math.max(box.max.z,pz);
    }
  }

  rasterBody(surface,a,b,c) {
    const p=this.bodyXYZ, ax=p[a],ay=p[a+1],az=p[a+2], bx=p[b],by=p[b+1],bz=p[b+2], cx=p[c],cy=p[c+1],cz=p[c+2];
    const ux=bx-ax,uy=by-ay,vx=cx-ax,vy=cy-ay,det=ux*vy-uy*vx;
    if (det<=1e-9) return;
    const x0=Math.max(0,Math.ceil(Math.min(ax,bx,cx)-.5)), x1=Math.min(this.w-1,Math.floor(Math.max(ax,bx,cx)-.5));
    const y0=Math.max(0,Math.ceil(Math.min(ay,by,cy)-.5)), y1=Math.min(this.h-1,Math.floor(Math.max(ay,by,cy)-.5));
    for (let y=y0;y<=y1;y++) for (let x=x0;x<=x1;x++) {
      const dx=x+.5-ax,dy=y+.5-ay,u=(dx*vy-dy*vx)/det,v=(ux*dy-uy*dx)/det;
      if (u<0||v<0||u+v>1) continue;
      const k=y*this.w+x; surface[k]=Math.max(surface[k],az+u*(bz-az)+v*(cz-az));
    }
  }

  // Paired ray crossings give the true occupied intervals, including the empty
  // spaces between overlapping digits. Never classify all space beyond the first hit as solid.
  correction(u,v,z,clearance,materialSide=null,ownFloor=-Infinity,towardBody=false) {
    const {w,h,head,tris:t,hits,slopes}=this;
    if (u<0 || v<0 || u>=w || v>=h) return 0;
    const cell=Math.floor(v)*w+Math.floor(u),x0=Math.floor(u-.5),y0=Math.floor(v-.5);
    const k=x0>=0&&y0>=0&&x0+1<w&&y0+1<h ? y0*w+x0 : -1;
    const tx=u-.5-x0,ty=v-.5-y0;
    const front=this.tissueKey?depthAt(this.front,cell,k,w,tx,ty):-Infinity;
    const wall=this.tissueKey?depthAt(this.wall,cell,k,w,tx,ty):-Infinity;
    const floor=Math.max(ownFloor,Number.isFinite(wall)?wall:front-.17);
    // A simulated particle knows which tissue it belongs to. Its pressure
    // response must not jump to the air-gap branch as its position crosses
    // a depth-map seam. Cloth and other surfaces still use geometric occupancy.
    const tissue=materialSide??(Number.isFinite(floor) && z>=floor-.0005 && z<=front+.09);
    let support=0; this.gap=Infinity;
    if(this.roofReady && tissue && k>=0){
      const bound=depthAt(this.roof,cell,k,w,tx,ty);
      if(Number.isFinite(bound)){
        this.gap=Math.max(floor,bound-clearance)-z;support=Math.max(0,-this.gap);
        if(!clearance)return support;
      }
    }
    if (z < this.low[cell]-5*clearance) return support;
    let count=0;
    for (let k=head[Math.floor(v)*w+Math.floor(u)];k>=0;k=this.next[k]) {
      const i=this.face[k], dx=u-t[i], dy=v-t[i+1], a=dx*t[i+3]+dy*t[i+4], b=dx*t[i+5]+dy*t[i+6];
      if (a < -1e-8 || b < -1e-8 || a+b>1+1e-8) continue;
      const height=t[i+2]+dx*t[i+7]+dy*t[i+8]; let j=count;
      while (j && hits[j-1]>height) j--;
      if ((j && height-hits[j-1]<1e-7) || (j<count && hits[j]-height<1e-7)) continue;
      for (let r=count;r>j;r--) { hits[r]=hits[r-1]; slopes[r]=slopes[r-1]; }
      hits[j]=height;
      slopes[j]=clearance ? Math.min(5,Math.sqrt(1+(t[i+7]**2+t[i+8]**2)/(CELL*CELL))) : 1;
      count++;
    }
    for (let j=0;j<count;j+=2) {
      const lo=hits[j]-clearance*slopes[j], last=Math.min(j+1,count-1);
      let hi=hits[last]+clearance*slopes[last];
      if (z<lo) return support;
      // With a clearance margin two very close layers can touch; solve their union.
      while (j+2<count && hi>=hits[j+2]-clearance*slopes[j+2]) {
        j+=2; const q=Math.min(j+1,count-1); hi=hits[q]+clearance*slopes[q];
      }
      if (tissue && hi>floor+.00015) return Math.max(support,z-Math.max(lo,floor));
      if (z<=hi) return support || (towardBody || z-lo <= hi-z ? z-lo : z-hi);
    }
    return support;
  }

  // When a stretched triangle straddles an entire finger, its far corner
  // can already be in air. Trace the same occupied layer as its embedded
  // centre so that the three connected corners emerge on one side.
  sheetCorner(x,y,z,centreZ,shift,clearance) {
    const dx=x-this.ox,dy=y-this.oy,dz=z-this.oz,t=this.t,b=this.b,n=this.n;
    const vertexZ=n.x*x+n.y*y+n.z*z, offset=vertexZ-centreZ;
    if(shift*offset>=0 || Math.abs(offset)<.004)return shift;
    const u=(t.x*dx+t.y*dy+t.z*dz)/CELL-this.left,v=(b.x*dx+b.y*dy+b.z*dz)/CELL-this.bottom;
    const seed=n.x*dx+n.y*dy+n.z*dz-offset;
    const atCentre=-this.correction(u,v,seed,clearance,null,-Infinity,shift<0);
    if(shift*atCentre<=0)return shift;
    return shift<0 ? Math.min(shift,atCentre-offset) : Math.max(shift,atCentre-offset);
  }

  // A refined skin triangle can bridge across a crease between its already
  // clear vertices. Check its edge midpoints and centre against the same posed
  // hand, and distribute only the unserved inward correction to those corners.
  projectSkinFacets(P, movable, faces, faceList, matrix, clearance) {
    if (!this.roofReady || !faceList) return false;
    if (this.facetList!==faceList) {
      const canonical=[], all=new Set();
      for(const fi of faceList) {
        const f=faces[fi];for(const v of f)all.add(v);
        canonical.push(f[0],f[1],f[2]);if(f.length===4)canonical.push(f[0],f[2],f[3]);
      }
      this.facetList=faceList;this.facetIndex=Uint32Array.from(canonical);this.facetVerts=Uint32Array.from(all);
      this.facetXYZ=new Float32Array(P.length);this.facetPush=new Float32Array(P.length/3);
    }
    const e=matrix.elements,dx=e[12]-this.ox,dy=e[13]-this.oy,dz=e[14]-this.oz;
    const axes=[this.t,this.b,this.n].map(a=>[a.x*e[0]+a.y*e[1]+a.z*e[2],a.x*e[4]+a.y*e[5]+a.z*e[6],a.x*e[8]+a.y*e[9]+a.z*e[10],a.x*dx+a.y*dy+a.z*dz]);
    const [t,b,n]=axes,uvz=this.facetXYZ,shift=this.facetPush,idx=this.facetIndex;
    for(const i of this.facetVerts){
      const o=3*i,x=P[o],y=P[o+1],z=P[o+2];
      uvz[o]=(t[0]*x+t[1]*y+t[2]*z+t[3])/CELL-this.left;
      uvz[o+1]=(b[0]*x+b[1]*y+b[2]*z+b[3])/CELL-this.bottom;
      uvz[o+2]=n[0]*x+n[1]*y+n[2]*z+n[3];
    }
    const sample=(u,v,z)=>{
      if(u<0||v<0||u>=this.w||v>=this.h)return 0;
      const cell=(v|0)*this.w+(u|0);
      if(this.head[cell]<0 || z<this.low[cell]-.006)return 0;
      // Vertex contacts already use the exact triangle pairs. The continuous
      // tissue ceiling supplies the missing constraint over their interiors.
      return this.correction(u,v,z+clearance,0);
    };
    let changed=false;
    for(let pass=0;pass<2;pass++){
      shift.fill(0);let count=0;
      for(let k=0;k<idx.length;k+=3){
        const va=idx[k],vb=idx[k+1],vc=idx[k+2],a=3*va,b=3*vb,c=3*vc;
        const ax=uvz[a],ay=uvz[a+1],az=uvz[a+2],bx=uvz[b],by=uvz[b+1],bz=uvz[b+2],cx=uvz[c],cy=uvz[c+1],cz=uvz[c+2];
        if(Math.max(ax,bx,cx)<0||Math.min(ax,bx,cx)>=this.w||Math.max(ay,by,cy)<0||Math.min(ay,by,cy)>=this.h)continue;
        const ab=sample((ax+bx)*.5,(ay+by)*.5,(az+bz)*.5), ac=sample((ax+cx)*.5,(ay+cy)*.5,(az+cz)*.5);
        const bc=sample((bx+cx)*.5,(by+cy)*.5,(bz+cz)*.5),center=sample((ax+bx+cx)/3,(ay+by+cy)/3,(az+bz+cz)/3);
        shift[va]=Math.max(shift[va],ab,ac,center);shift[vb]=Math.max(shift[vb],ab,bc,center);shift[vc]=Math.max(shift[vc],ac,bc,center);
      }
      for(const i of movable){
        let push=shift[i];if(push<.00004)continue;
        const o=3*i,u=uvz[o],v=uvz[o+1];
        if(u>=0 && v>=0 && u<this.w && v<this.h)push=Math.min(push,uvz[o+2]-this.wall[(v|0)*this.w+(u|0)]);
        if(push<=0)continue;
        P[o]-=n[0]*push;P[o+1]-=n[1]*push;P[o+2]-=n[2]*push;uvz[o+2]-=push;count++;
      }
      if(!count)break;changed=true;
    }
    return changed;
  }

  // Apply to world-space physical particles/cloth or to rigid body-local rendered skin.
  // During volume projection, reserve the constrained particles so free tissue takes the load.
  // solid: out of the glove itself only, not from under the roof it spans over the tissue between its fingers.
  project(P, vertices=null, toWorld=null, clearance=0, free=null, towardBody=false, solid=false) {
    if (!this.mesh) return false;
    const {t,b,n,w,h}=this, e=toWorld?.elements ?? toWorld;
    const dx=(e?.[12]??0)-this.ox, dy=(e?.[13]??0)-this.oy, dz=(e?.[14]??0)-this.oz;
    const tx=e?t.x*e[0]+t.y*e[1]+t.z*e[2]:t.x, ty=e?t.x*e[4]+t.y*e[5]+t.z*e[6]:t.y, tz=e?t.x*e[8]+t.y*e[9]+t.z*e[10]:t.z;
    const bx=e?b.x*e[0]+b.y*e[1]+b.z*e[2]:b.x, by=e?b.x*e[4]+b.y*e[5]+b.z*e[6]:b.y, bz=e?b.x*e[8]+b.y*e[9]+b.z*e[10]:b.z;
    const nx=e?n.x*e[0]+n.y*e[1]+n.z*e[2]:n.x, ny=e?n.x*e[4]+n.y*e[5]+n.z*e[6]:n.y, nz=e?n.x*e[8]+n.y*e[9]+n.z*e[10]:n.z;
    const u0=(t.x*dx+t.y*dy+t.z*dz)/CELL-this.left, v0=(b.x*dx+b.y*dy+b.z*dz)/CELL-this.bottom, z0=n.x*dx+n.y*dy+n.z*dz;
    let changed=false;
    const count=vertices?.length??P.length/3;
    for (let j=0;j<count;j++) {
      const i=vertices?vertices[j]:j, o=3*i, x=P[o], y=P[o+1], z=P[o+2];
      const u=(tx*x+ty*y+tz*z)/CELL+u0, v=(bx*x+by*y+bz*z)/CELL+v0;
      if (u<0 || v<0 || u>=w || v>=h) continue;
      // The glove itself channels displaced volume between the fingers. The
      // larger pressure boost used with pad-only contact would double-count it.
      if(free && !this.grasp.wholeHand && this.soft)free[i]=Math.min(free[i],2*this.soft.g.mob[i]);
      const particleZ=nx*x+ny*y+nz*z+z0;
      const materialSide=solid ? false : free&&this.soft ? this.soft.g.side[i]===this.grasp.side || this.spanned[i]===1 : null;
      const F=this.materialFloor,lower=materialSide ? F[o]+u*F[o+1]+v*F[o+2] : -Infinity;
      const push=this.correction(u,v,particleZ,clearance,materialSide,lower,towardBody);
      if (free && this.gap < .004) {
        // The whole patch cannot take a pressure step as soon as a vertex leaves
        // contact by a micron. Ramp its normal compliance across the transition.
        free[i]*=Math.max(0,this.gap/.004);
      }
      if (!push) continue;
      if (free) free[i]=0;
      P[o]-=nx*push; P[o+1]-=ny*push; P[o+2]-=nz*push; changed=true;
    }
    return changed;
  }
}
