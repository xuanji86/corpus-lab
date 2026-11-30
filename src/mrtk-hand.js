// Microsoft's Hand Coach supplies the shared examination mesh and the original
// Move_R precision grip. Local mesh-space quantities are in metres.
import * as THREE from '../public/vendor/three-r170/three.module.min.js';
import source from '../public/garments/mrtk-pinch-hand.js';

const vec=()=>new THREE.Vector3();
const fingerBones={
  thumb:['ThumbR_JNT1','ThumbR_JNT2','ThumbR_JNT3'],
  index:['PointR_JNT1','PointR_JNT2','PointR_JNT3'],
  middle:['MiddleR_JNT1','MiddelR_JNT2','MiddleR_JNT3'],
  ring:['RingR_JNT1','RingR_JNT2','RingR_JNT3'],
  pinky:['PinkyR_JNT1','PinkyR_JNT2','PinkyR_JNT3']
};

// Linear skinning can compress the inside of a knuckle past its opposite face in
// a deep power grasp. Solve unilateral constraints on the posed donor triangles.
// Write the small correction in bind space so the renderer, depth pass, raycaster
// and cloth collision all see exactly the same surface on the same SkinnedMesh.
class GraspSurface {
  constructor(geometry) {
    this.geometry=geometry;
    const pos=geometry.attributes.position;
    pos.setUsage(THREE.DynamicDrawUsage);
    this.original=pos.array.slice();
    this.rest=Array.from({length:pos.count},(_,i)=>vec().fromArray(this.original,3*i));
    this.raw=this.rest.map(vec); this.posed=this.rest.map(vec); this.normals=this.rest.map(vec);
    this.linear=this.rest.map(()=>new THREE.Matrix3());
    this.ab=vec();this.ac=vec();this.cross=vec();this.gradA=vec();this.gradB=vec();this.gradC=vec();
    const indices=geometry.index.array, unique=new Map();
    this.faces=[];
    for(let i=0;i<indices.length;i+=3) {
      const [a,b,c]=indices.subarray(i,i+3);
      this.ab.subVectors(this.rest[b],this.rest[a]);this.ac.subVectors(this.rest[c],this.rest[a]);
      this.faces.push({a,b,c,area:this.cross.crossVectors(this.ab,this.ac).length(),normal:vec()});
      for (const [u,v] of [[a,b],[b,c],[c,a]]) {
        const key=Math.min(u,v)*pos.count+Math.max(u,v);
        if(!unique.has(key))unique.set(key,{a:u,b:v,length:this.rest[u].distanceTo(this.rest[v])});
      }
    }
    this.edges=[...unique.values()];
  }
  restore() {
    if(!this.corrected)return;
    const p=this.geometry.attributes.position;p.array.set(this.original);p.needsUpdate=true;this.corrected=false;
  }
  update(skin) {
    const {position,normal,skinIndex,skinWeight}=this.geometry.attributes;
    const {ab,ac,cross,gradA,gradB,gradC,posed,raw}=this;
    for(let i=0;i<this.rest.length;i++){
      const m=this.linear[i], array=m.elements;array.fill(0);ab.set(0,0,0);
      for(let j=4*i;j<4*i+4;j++){
        const w=skinWeight.array[j];if(!w)continue;
        const e=skin[skinIndex.array[j]].elements;
        for(let col=0;col<3;col++)for(let row=0;row<3;row++)array[col*3+row]+=w*e[col*4+row];
        ab.x+=w*e[12];ab.y+=w*e[13];ab.z+=w*e[14];
      }
      raw[i].copy(this.rest[i]).applyMatrix3(m).add(ab);posed[i].copy(raw[i]);
      this.normals[i].fromBufferAttribute(normal,i).applyMatrix3(m).normalize();
    }
    for(const f of this.faces)f.normal.copy(this.normals[f.a]).add(this.normals[f.b]).add(this.normals[f.c]).normalize();
    for(let pass=0;pass<8;pass++){
      let changed=false;
      for(const e of this.edges) {
        const a=posed[e.a],b=posed[e.b],d2=ab.subVectors(b,a).lengthSq();
        if(d2>=.65**2*e.length**2 && d2<=1.35**2*e.length**2 || d2<1e-16)continue;
        const d=Math.sqrt(d2),limit=THREE.MathUtils.clamp(d,.65*e.length,1.35*e.length),shift=.4*(d-limit)/d;
        a.addScaledVector(ab,shift);b.addScaledVector(ab,-shift);changed=true;
      }
      for(const f of this.faces){
        const a=posed[f.a],b=posed[f.b],c=posed[f.c],n=f.normal;
        ab.subVectors(b,a);ac.subVectors(c,a);
        const shortfall=.23*f.area-cross.crossVectors(ab,ac).dot(n);
        if(shortfall<=1e-12)continue;
        gradB.crossVectors(ac,n);gradC.crossVectors(n,ab);gradA.copy(gradB).add(gradC).negate();
        const shift=shortfall/Math.max(1e-12,gradA.lengthSq()+gradB.lengthSq()+gradC.lengthSq());
        a.addScaledVector(gradA,shift);b.addScaledVector(gradB,shift);c.addScaledVector(gradC,shift);changed=true;
      }
      if(!changed)break;
    }
    for(let i=0;i<posed.length;i++) {
      ab.subVectors(posed[i],raw[i]).applyMatrix3(this.linear[i].invert()).add(this.rest[i]).toArray(position.array,3*i);
    }
    position.needsUpdate=true;this.corrected=true;
  }
}

export class MrtkHand {
  constructor(material,depthMaterial) {
    const g=new THREE.BufferGeometry();
    g.setIndex(source.indices);
    g.setAttribute('position',new THREE.BufferAttribute(Float32Array.from(source.positions,v=>v/100000),3));
    g.setAttribute('normal',new THREE.BufferAttribute(Float32Array.from(source.normals,v=>v/127),3));
    g.setAttribute('skinIndex',new THREE.Uint16BufferAttribute(source.skinIndex,4));
    g.setAttribute('skinWeight',new THREE.Float32BufferAttribute(source.skinWeight.map(v=>v/65535),4));
    const mesh=this.mesh=new THREE.SkinnedMesh(g,material);
    mesh.name='MRTK pinch hand';mesh.frustumCulled=false;mesh.renderOrder=2;
    mesh.userData.fingerBones=fingerBones;mesh.userData.sourceAsset='Microsoft MRTK / HandRig_R';
    const bones=this.bones=source.bones.map(j=>{
      const b=new THREE.Bone();b.name=j.name;b.position.fromArray(j.p);b.quaternion.fromArray(j.q);b.scale.fromArray(j.s);return b;
    });
    this.indices=new Map(bones.map((b,i)=>[b.name,i]));
    source.bones.forEach((b,i)=>(b.parent<0?mesh:bones[b.parent]).add(bones[i]));
    const inverses=source.bones.map(j=>new THREE.Matrix4().fromArray(j.inverse));
    mesh.bind(new THREE.Skeleton(bones,inverses),new THREE.Matrix4());
    this.depth=new THREE.SkinnedMesh(g,depthMaterial);this.depth.bind(mesh.skeleton,new THREE.Matrix4());
    this.depth.frustumCulled=false;this.depth.renderOrder=1;this.depth.visible=false;mesh.add(this.depth);
    this.roles=Object.keys(fingerBones);
    this.padRings=[...source.rings,source.palmRing];
    this.padBones=[...this.roles.map(role=>this.indices.get(fingerBones[role][2])),this.indices.get('WristR_JNT')];
    this.markers=this.padBones.map((i,k)=>{
      const marker=new THREE.Object3D();marker.name=(this.roles[k]??'palm')+' pad';bones[i].add(marker);return marker;
    });
    this.order=[];mesh.traverse(o=>{if(o.isBone)this.order.push(this.indices.get(o.name));});
    this.local=bones.map(()=>new THREE.Matrix4()); this.skin=bones.map(()=>new THREE.Matrix4());
    this.pads=this.padRings.map(vec); this.distal=this.padRings.map(vec); this.wrist=vec();this.forearm=vec();
    this.v=vec();this.point=vec();this.inverse=new THREE.Matrix4();this.q2=new THREE.Quaternion();
    this.bindMatrices=inverses.map(m=>m.clone().invert());
    const joint=name=>vec().setFromMatrixPosition(this.bindMatrices[this.indices.get(name)]);
    const restPad=ids=>{const c=vec();for(const i of ids)c.add(this.v.fromBufferAttribute(g.attributes.position,i));return c.divideScalar(ids.length);};
    const wrist=joint('WristR_JNT'),middle=joint('MiddleR_JNT1');
    const forward=middle.sub(wrist).normalize();
    const across=joint('PointR_JNT1').sub(joint('PinkyR_JNT1')).projectOnPlane(forward).normalize();
    this.toNative=new THREE.Matrix4().makeBasis(across,forward,vec().crossVectors(across,forward)).setPosition(restPad(source.palmRing));
    this.fromNative=this.toNative.clone().invert();
    const sleeveAxis=joint('MainR_JNT').sub(wrist).normalize();
    const pos=g.attributes.position, sleeve=new Float32Array(pos.count);
    for(let i=0;i<sleeve.length;i++)sleeve[i]=this.v.fromBufferAttribute(pos,i).sub(wrist).dot(sleeveAxis);
    g.setAttribute('aSleeve',new THREE.BufferAttribute(sleeve,1));
    // Solve a full grasp in a palm coordinate system derived from this very FBX.
    // Controls describe deformation relative to each original bone's bind frame.
    this.controls=new Map();
    const control=name=>{
      const i=this.indices.get(name),bind=this.fromNative.clone().multiply(this.bindMatrices[i]);
      const c=new THREE.Object3D();c.position.setFromMatrixPosition(bind);
      const offset=new THREE.Matrix4().makeTranslation(-c.position.x,-c.position.y,-c.position.z).multiply(bind);
      this.controls.set(i,{object:c,offset});return c;
    };
    this.chains=this.roles.map((role,k)=>{
      const names=fingerBones[role], links=names.map(control);
      return {links,meta:k ? control(names[0].replace(/1$/,'')) : null,
        end:restPad(source.rings[k]).applyMatrix4(this.fromNative)};
    });
    const creases=new Float32Array(pos.count*2);
    const joints=this.chains.flatMap(({links,end})=>links.map((link,k)=>({
      p:link.position,axis:(links[k+1]?.position??end).clone().sub(link.position).normalize()
    })));
    for(let i=0;i<pos.count;i++){
      const p=this.v.fromBufferAttribute(pos,i).applyMatrix4(this.fromNative);
      let closest=.015**2;
      for(const joint of joints){
        const d=this.point.subVectors(p,joint.p),distance=d.lengthSq();if(distance>=closest)continue;
        closest=distance;const along=d.dot(joint.axis);
        creases[2*i]=along+.0006*Math.sin(290*p.x+107*p.z);
        creases[2*i+1]=Math.exp(-((along/.007)**2))*(1-THREE.MathUtils.smoothstep(distance,.010**2,.015**2));
      }
    }
    g.setAttribute('aCrease',new THREE.BufferAttribute(creases,2));
    const fingerIndices=new Set(this.roles.flatMap(role=>fingerBones[role].map(name=>this.indices.get(name))));
    this.palmHull=[];
    for(let i=0;i<pos.count;i+=4) {
      let digitWeight=0;
      for(let j=0;j<4;j++)if(fingerIndices.has(g.attributes.skinIndex.getComponent(i,j)))
        digitWeight+=g.attributes.skinWeight.getComponent(i,j);
      if(digitWeight<.12)this.palmHull.push(vec().fromBufferAttribute(pos,i).applyMatrix4(this.fromNative));
    }
    this.relative=new THREE.Matrix4();
    this.surface=new GraspSurface(g);
  }
  readPads(count) {
    this.wrist.setFromMatrixPosition(this.local[this.indices.get('WristR_JNT')]);
    this.forearm.setFromMatrixPosition(this.local[this.indices.get('MainR_JNT')]);
    for(let f=0;f<count;f++){
      const pad=this.pads[f].set(0,0,0),ring=this.padRings[f];
      for(const i of ring)pad.add(this.skinPoint(i,this.distal[f]));
      pad.multiplyScalar(1/ring.length);
      const matrix=this.local[this.padBones[f]];
      this.distal[f].setFromMatrixPosition(matrix);
      this.markers[f].position.copy(pad).applyMatrix4(this.inverse.copy(matrix).invert());
    }
  }
  applyGrasp() {
    for(const i of this.order) {
      const ctrl=this.controls.get(i),matrix=this.local[i],bone=this.bones[i],parent=source.bones[i].parent;
      if(ctrl) {
        ctrl.object.updateMatrix();
        matrix.multiplyMatrices(this.toNative,ctrl.object.matrix).multiply(ctrl.offset);
      } else matrix.copy(this.bindMatrices[i]);
      this.relative.copy(matrix);
      if(parent>=0)this.relative.premultiply(this.inverse.copy(this.local[parent]).invert());
      this.relative.decompose(bone.position,bone.quaternion,bone.scale);
      this.skin[i].multiplyMatrices(matrix,this.mesh.skeleton.boneInverses[i]);
    }
    this.surface.update(this.skin); this.mesh.boundingSphere=null;
    this.readPads(6);
    this.mesh.userData.poseMode='whole';this.mesh.userData.sourceClip=null;
    this.mesh.userData.sourceFrame=null;this.mesh.userData.wideBlend=0;
  }
  skinPoint(i,out) {
    const g=this.mesh.geometry.attributes; this.v.fromBufferAttribute(g.position,i);out.set(0,0,0);
    for(let k=0;k<4;k++) {
      const w=g.skinWeight.array[4*i+k];if(!w)continue;
      this.point.copy(this.v).applyMatrix4(this.skin[g.skinIndex.array[4*i+k]]);out.addScaledVector(this.point,w);
    }
    return out;
  }
  setPose(first,last,alpha,wide=false) {
    const a=source.frames[first],b=wide?source.wide.pose:source.frames[last],lerp=THREE.MathUtils.lerp;
    for(const i of this.order) {
      const bone=this.bones[i],k=10*i;
      bone.position.set(lerp(a[k],b[k],alpha),lerp(a[k+1],b[k+1],alpha),lerp(a[k+2],b[k+2],alpha)).multiplyScalar(1e-6);
      bone.quaternion.set(a[k+3],a[k+4],a[k+5],a[k+6]).normalize()
        .slerp(this.q2.set(b[k+3],b[k+4],b[k+5],b[k+6]).normalize(),alpha);
      bone.scale.set(lerp(a[k+7],b[k+7],alpha),lerp(a[k+8],b[k+8],alpha),lerp(a[k+9],b[k+9],alpha)).multiplyScalar(1e-6);
      const matrix=this.local[i].compose(bone.position,bone.quaternion,bone.scale),parent=source.bones[i].parent;
      if(parent>=0)matrix.premultiply(this.local[parent]);
      this.skin[i].multiplyMatrices(matrix,this.mesh.skeleton.boneInverses[i]);
    }
    this.readPads(2);this.mesh.userData.poseMode='pinch';this.mesh.userData.sourceClip='Microsoft MRTK Hand Coach / Move_R';
    this.mesh.userData.sourceFrame=source.sourceFrames[0]+(first+(last-first)*alpha)/source.samplesPerFrame;
    this.mesh.userData.wideBlend=wide ? alpha : 0;
  }
  poseGap(gap) {
    this.surface.restore();this.mesh.boundingSphere=null;
    if(gap>source.gaps[0]) {
      const gaps=source.wide.gaps,last=gaps.length-1,desired=THREE.MathUtils.clamp(gap,gaps[0],gaps[last]);
      let lo=0,hi=last;
      while(hi-lo>1){const k=(lo+hi)>>1;if(gaps[k]<desired)lo=k;else hi=k;}
      const span=gaps[hi]-gaps[lo],mix=(lo+(desired-gaps[lo])/span)/last;
      this.setPose(0,0,mix,true);
      const error=this.pads[0].distanceTo(this.pads[1])-desired;
      if(Math.abs(error)>.000015)this.setPose(0,0,THREE.MathUtils.clamp(mix-error/(span*last),0,1),true);
      return;
    }
    const gaps=source.gaps,last=gaps.length-1,desired=THREE.MathUtils.clamp(gap,gaps[last],gaps[0]);
    let lo=0,hi=last;
    while(hi-lo>1){const k=(lo+hi)>>1;if(gaps[k]>=desired)lo=k;else hi=k;}
    const span=gaps[lo]-gaps[hi],alpha=(gaps[lo]-desired)/span;
    this.setPose(lo,hi,alpha);
    const error=this.pads[0].distanceTo(this.pads[1])-desired;
    if(Math.abs(error)>.000015)this.setPose(lo,hi,THREE.MathUtils.clamp(alpha+error/span,0,1));
  }
}
