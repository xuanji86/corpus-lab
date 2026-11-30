// Compare the actual visible hand to the geometry and animation shipped by its author.
export function visibleGloveMesh(group) {
  let mesh;
  group?.traverseVisible(o => {
    if (o.isMesh && o.material.colorWrite && (!mesh || o.geometry.attributes.position.count > mesh.geometry.attributes.position.count)) mesh=o;
  });
  return mesh;
}

export async function pinchPoseSample(findMesh) {
  const lab=window.__lab,T=lab.THREE,grip=lab.soft.squeeze, group=lab.camera.parent.getObjectByName('Examination glove');
  if (!grip || grip.wholeHand || !group?.visible) throw new Error('Visible two-finger grip is required.');
  const mesh=findMesh(group);
  if(!mesh) throw new Error('No visible colour-writing glove surface.');
  const V=()=>new T.Vector3(), geometry=mesh.geometry;
  let donor=window.pinchAuditDonor;
  if(!donor || donor.geometry!==geometry) {
    const source=(await import(new URL('public/garments/mrtk-pinch-hand.js',document.baseURI))).default;
    const roles=['thumb','index','middle','ring','pinky'], a=geometry.attributes;
    if (!mesh.isSkinnedMesh || a.position.count*3!==source.positions.length)
      throw new Error('The displayed precision grip must use the original MRTK HandRig_R surface.');
    const bones=roles.map(role=>{
      const names=mesh.userData.fingerBones?.[role]??[];
      const chain=names.map(name=>mesh.skeleton.bones.findIndex(b=>b.name===name));
      if(chain.length!==3||chain.some(i=>i<0))throw new Error('Missing authored '+role+' phalanx chain.');
      return chain;
    });
    const phalanges=new Map(), rest=[],domains=[],segments=[],groups=Array.from({length:16},()=>[]);
    bones.forEach((chain,f)=>chain.forEach((b,k)=>phalanges.set(b,1+3*f+k)));
    for (let i=0;i<a.position.count;i++) {
      rest.push(V().fromArray(source.positions,3*i).multiplyScalar(.00001));
      let best=0;for(let k=1;k<4;k++)if(a.skinWeight.getComponent(i,k)>a.skinWeight.getComponent(i,best))best=k;
      const b=phalanges.get(a.skinIndex.getComponent(i,best))??0;
      domains[i]=b?Math.floor((b-1)/3):-1;segments[i]=b?(b-1)%3:-1;
      if(a.skinWeight.getComponent(i,best)>.65)groups[b].push(i);
    }
    const padBind=source.rings.map(vertices=>{
      const center=V();for(const i of vertices)center.add(rest[i]);return center.divideScalar(vertices.length);
    });
    const joints=bones.map((chain,f)=>{
      const points=chain.map(i=>V().setFromMatrixPosition(mesh.skeleton.boneInverses[i].clone().invert()));
      points.push(padBind[f]);return points;
    });
    donor={geometry,rest,domains,segments,groups,joints,padBind,source};
    window.pinchAuditDonor=donor;
  }
  const {rest,domains,segments,groups,joints}=donor, idx=geometry.index.array;
  const posed=rest.map((_,i)=>mesh.getVertexPosition(i,V()).applyMatrix4(mesh.matrixWorld));
  // Least-squares affine tracking of each bone's strongly bound surface patch.
  // Estimate joint motion independently of the rig by tracking actual surface vertices.
  const fits=groups.map((vertices,b)=>{
    if(b===0)return null;
    if(vertices.length<4)throw new Error('Insufficient donor vertices for phalanx '+b);
    const r0=V(),p0=V();for(const i of vertices){r0.add(rest[i]);p0.add(posed[i]);}
    r0.divideScalar(vertices.length);p0.divideScalar(vertices.length);
    const rr=new Float64Array(9),pr=new Float64Array(9),r=V(),p=V();
    for(const i of vertices){
      r.subVectors(rest[i],r0);p.subVectors(posed[i],p0);
      for(let c=0;c<3;c++)for(let k=0;k<3;k++){rr[3*k+c]+=r.getComponent(k)*r.getComponent(c);pr[3*k+c]+=p.getComponent(k)*r.getComponent(c);}
    }
    const f=new T.Matrix3().set(...pr).multiply(new T.Matrix3().set(...rr).invert());
    return q=>q.clone().sub(r0).applyMatrix3(f).add(p0);
  });
  const roles=['thumb','index','middle','ring','pinky'], jointsOut={}, pads=[], lengths=[];
  for(let f=0;f<5;f++){
    const chain=joints[f], dirs=[], base=1+3*f;
    for(let k=0;k<3;k++){
      const a=fits[base+k](chain[k]),b=fits[base+k](chain[k+1]),d=b.sub(a);
      lengths.push(d.length()/chain[k].distanceTo(chain[k+1]));dirs.push(d.normalize());
    }
    const plane=V().crossVectors(dirs[0],dirs[1]);
    jointsOut[roles[f]]={pip:dirs[0].angleTo(dirs[1])*180/Math.PI, dip:dirs[1].angleTo(dirs[2])*180/Math.PI,
      lateral:Math.asin(Math.min(1,Math.abs(plane.normalize().dot(dirs[2]))))*180/Math.PI};
    if(f<2) {
      const end=donor.padBind[f];
      pads.push(fits[base+2](end));
    }
  }
  const v=V(), w=V(), tris=[], grid=new Map(), size=.008, bounds=new T.Box3(), ratios=[];
  // Surface intersections between separate finger sheets. Finger roots shared
  // with the palm never enter this test. A mere shared edge/touch is ignored.
  const ray=new T.Ray(),hit=V(),hits=[],offset=V();
  function crossings(a,b) {
    hits.length=0;
    for(const [first,other] of [[a,b],[b,a]])for(let k=0;k<3;k++){
      const o=first[k],d=offset.subVectors(first[(k+1)%3],o),len=d.length();if(len<1e-6)continue;
      ray.set(o,d.divideScalar(len));
      if(ray.intersectTriangle(other[0],other[1],other[2],false,hit)){
        const t=hit.distanceTo(o);if(t>.00004 && t<len-.00004)hits.push(hit.clone());
      }
    }
    if(hits.length<2)return 0;
    let length=0;for(let i=0;i<hits.length;i++)for(let j=0;j<i;j++)length=Math.max(length,hits[i].distanceTo(hits[j]));
    return length;
  }
  const contacts={},seen=new Int32Array(idx.length/3).fill(-1);
  const key=(x,y,z)=>(x+128)*512*512+(y+128)*512+z+128;
  const restNormal=V(),normal=V(),smooth=V();
  let flipped=0;
  const normals=[];
  // Include morphed normals. For a skeleton, use its actual weighted normal
  // transforms, matching the geometry and handedness of the rendered hand.
  const influence=mesh.morphTargetInfluences, mn=geometry.morphAttributes.normal;
  const skinNormals=mesh.isSkinnedMesh;
  if(skinNormals)mesh.skeleton.update();
  const boneMats=skinNormals ? mesh.skeleton.bones.map((_,i)=>new T.Matrix4().copy(mesh.bindMatrixInverse).multiply(new T.Matrix4().fromArray(mesh.skeleton.boneMatrices,16*i)).multiply(mesh.bindMatrix)) : [];
  const nm=new T.Matrix3().getNormalMatrix(mesh.matrixWorld),wind=Math.sign(mesh.matrixWorld.determinant());
  for(let i=0;i<rest.length;i++) {
    const n=V().fromBufferAttribute(geometry.attributes.normal,i);restNormal.copy(n);
    if(mn)for(let k=0;k<mn.length;k++)n.addScaledVector(v.fromBufferAttribute(mn[k],i).sub(geometry.morphTargetsRelative ? w.set(0,0,0):restNormal),influence[k]);
    if(skinNormals){restNormal.copy(n);n.set(0,0,0);for(let k=0;k<4;k++)n.addScaledVector(v.copy(restNormal).transformDirection(boneMats[geometry.attributes.skinIndex.getComponent(i,k)]),geometry.attributes.skinWeight.getComponent(i,k));}
    normals.push(n.applyNormalMatrix(nm).multiplyScalar(wind));
  }
  for(let i=0;i<idx.length;i+=3){
    const a=idx[i],b=idx[i+1],c=idx[i+2],f=domains[a];
    normal.crossVectors(v.subVectors(posed[b],posed[a]),w.subVectors(posed[c],posed[a]));
    if(f>=0 && normal.lengthSq()>1e-20 && normal.normalize().dot(smooth.copy(normals[a]).add(normals[b]).add(normals[c]).normalize())<-.1)flipped++;
    if(f!==domains[b] || f!==domains[c])continue;
    const len=rest[a].distanceTo(rest[b]);if(f>=0 && len>.0005)ratios.push(posed[a].distanceTo(posed[b])/len);
    const tri=[posed[a],posed[b],posed[c]],box=new T.Box3().setFromPoints(tri),id=tris.length;
    const segment=Math.min(segments[a],segments[b],segments[c]);
    tris.push({tri,box,f,segment});bounds.copy(box);
    const min=bounds.min,max=bounds.max;
    for(let x=Math.floor(min.x/size);x<=Math.floor(max.x/size);x++)
    for(let y=Math.floor(min.y/size);y<=Math.floor(max.y/size);y++)
    for(let z=Math.floor(min.z/size);z<=Math.floor(max.z/size);z++){
      const code=key(x,y,z),bucket=grid.get(code)??[];
      for(const j of bucket) {
        if(seen[j]===id)continue;seen[j]=id;
        const other=tris[j];if(f===other.f || f<0 && other.segment<1 || other.f<0 && segment<1 || !box.intersectsBox(other.box))continue;
        const dist=crossings(tri,other.tri);
        if(dist>.00065) {
          const pair=[roles[f]??'palm',roles[other.f]??'palm'].sort().join('/');
          const entry=contacts[pair]??={count:0,max:0};
          entry.count++;entry.max=Math.max(entry.max,1000*dist);
        }
      }
      bucket.push(id);grid.set(code,bucket);
    }
  }
  ratios.sort((a,b)=>a-b);
  const span=1000*pads[0].distanceTo(pads[1]), target=1000*V().subVectors(grip.contacts[0],grip.contacts[1]).length();
  const padError=Math.max(...pads.map((p,k)=>1000*p.distanceTo(grip.contacts[k])));
  let authored=null;
  if(Number.isFinite(mesh.userData.sourceFrame) && mesh.userData.sourceClip?.includes('Move_R')){
    const clip=donor.source;
    const frame=(mesh.userData.sourceFrame-clip.sourceFrames[0])*clip.samplesPerFrame;
    if(frame<-.001 || frame>clip.frames.length-1+.001)throw new Error('Displayed pose is outside the authored closing interval.');
    const lo=Math.max(0,Math.min(clip.frames.length-1,Math.floor(frame))),hi=Math.min(clip.frames.length-1,lo+1);
    const wide=mesh.userData.wideBlend||0;
    const a=clip.frames[lo],b=wide ? clip.wide.pose : clip.frames[hi],mix=wide || frame-lo, matrices=[],transforms=[];
    let rotationError=0,translationError=0,scaleError=0,vertexError=0,referenceFlips=0;
    function transform(i){
      if(matrices[i])return matrices[i];
      const r=clip.bones[i],o=i*10,interpolate=(c)=>(a[o+c]+(b[o+c]-a[o+c])*mix)*1e-6;
      const q=new T.Quaternion().fromArray(a,o+3).normalize().slerp(new T.Quaternion().fromArray(b,o+3).normalize(),mix);
      const position=V().set(interpolate(0),interpolate(1),interpolate(2)),scale=V().set(interpolate(7),interpolate(8),interpolate(9));
      const bone=mesh.skeleton.getBoneByName(r.name);
      if(!bone)throw new Error('Missing authored animation channel '+r.name);
      rotationError=Math.max(rotationError,q.angleTo(bone.quaternion)*180/Math.PI);
      translationError=Math.max(translationError,1000*position.distanceTo(bone.position));
      scaleError=Math.max(scaleError,scale.distanceTo(bone.scale));
      const local=new T.Matrix4().compose(position,q,scale);
      if(r.parent>=0)local.premultiply(transform(r.parent));
      matrices[i]=local;transforms[i]=local.clone().multiply(new T.Matrix4().fromArray(r.inverse));return local;
    }
    clip.bones.forEach((_,i)=>transform(i));
    const expected=[],referenceNormals=[],p=V(),n=V();
    for(let i=0;i<posed.length;i++){
      const center=V(),direction=V();p.fromArray(clip.positions,3*i).multiplyScalar(.00001);
      n.fromArray(clip.normals,3*i).divideScalar(127);
      for(let k=0;k<4;k++){
        const q=4*i+k,weight=clip.skinWeight[q]/65535;if(!weight)continue;
        const bone=transforms[clip.skinIndex[q]];
        center.addScaledVector(v.copy(p).applyMatrix4(bone),weight);
        direction.addScaledVector(v.copy(n).transformDirection(bone),weight);
      }
      center.applyMatrix4(mesh.matrixWorld);expected.push(center);
      referenceNormals.push(direction.applyNormalMatrix(nm).multiplyScalar(wind));
      vertexError=Math.max(vertexError,1000*center.distanceTo(posed[i]));
    }
    for(let i=0;i<clip.indices.length;i+=3){
      const a=clip.indices[i],b=clip.indices[i+1],c=clip.indices[i+2];if(domains[a]<0)continue;
      normal.crossVectors(v.subVectors(expected[b],expected[a]),w.subVectors(expected[c],expected[a]));
      if(normal.lengthSq()>1e-20 && normal.normalize().dot(smooth.copy(referenceNormals[a]).add(referenceNormals[b]).add(referenceNormals[c]).normalize())<-.1)referenceFlips++;
    }
    const realPads=clip.rings.slice(0,2).map(ring=>{const p=V();for(const i of ring)p.add(posed[i]);return p.divideScalar(ring.length);});
    const offset=Math.max(...realPads.map((p,i)=>1000*p.distanceTo(grip.contacts[i])));
    const axes=V();mesh.matrixWorld.decompose(V(),new T.Quaternion(),axes);
    authored={clip:clip.clip,sourceWideBlend:wide,frame:mesh.userData.sourceFrame,rotationError,translationError,scaleError,vertexError,referenceFlips,padError:offset,
      placementScale:Math.max(Math.abs(Math.abs(axes.x)-1),Math.abs(Math.abs(axes.y)-1),Math.abs(Math.abs(axes.z)-1))};
  }
  const middle=V().addVectors(pads[0],pads[1]).multiplyScalar(.5),windowRay=new T.Raycaster();
  windowRay.setFromCamera(middle.clone().project(lab.camera),lab.camera);
  const first=windowRay.intersectObject(mesh,false)[0];
  const occlusion=first ? 1000*(middle.distanceTo(windowRay.ray.origin)-first.distance) : 0;
  return {authored,occlusion,tipRadius:1000*Math.min(...grip.contacts.map(p=>p.r)),joints:jointsOut,flipped,crossings:contacts,p01:ratios[Math.floor(.01*ratios.length)],p99:ratios[Math.floor(.99*ratios.length)],
    boneMin:Math.min(...lengths),boneMax:Math.max(...lengths),span,target,padError,closure:grip.amount,skinned:Boolean(skinNormals)};
}
