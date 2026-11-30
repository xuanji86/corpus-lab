// Runs inside the renderer so getVertexPosition includes the actual skin weights and pose.
export async function handSurfaceSample() {
  const lab = window.__lab, T = lab.THREE, scene = lab.camera.parent;
  let hand;
  scene.getObjectByName('Examination glove')?.traverseVisible(o => {
    if(o.isSkinnedMesh && o.material.colorWrite && (!hand || o.geometry.attributes.position.count>hand.geometry.attributes.position.count)) hand=o;
  });
  const grip=lab.soft.squeeze;
  if (!hand?.visible || !grip) throw new Error('The posed hand is not seated.');
  const meshes = {cloth:scene.getObjectByName('Garment outer fabric')};
  scene.traverseVisible(mesh => {
    if (mesh.geometry?.hasAttribute('aMask')) meshes.skin = mesh;
  });
  if (!meshes.cloth?.visible || !meshes.skin) throw new Error('The drawn upper garment and body are required.');
  const V = () => new T.Vector3(), posed = [], labels = [], geom = hand.geometry;
  const attr = geom.attributes, donor=(await import(new URL('public/garments/mrtk-pinch-hand.js',document.baseURI))).default;
  if(donor.positions.length!==3*attr.position.count)throw new Error('Hand audit requires the source MRTK bind topology.');
  const names = ['thumb','index','middle','ring','pinky'];
  const authoredBones=new Map();
  for (const [role,bones] of Object.entries(hand.userData.fingerBones)) {
    for (const name of bones) authoredBones.set(name,role);
  }
  hand.skeleton.update();
  const blendedNormals=[], originalNormal=V(), direction=V();
  const normalMatrix=new T.Matrix3().getNormalMatrix(hand.matrixWorld), winding=Math.sign(hand.matrixWorld.determinant());
  const boneMatrices=hand.skeleton.bones.map((_,i)=>new T.Matrix4().copy(hand.bindMatrixInverse)
    .multiply(new T.Matrix4().fromArray(hand.skeleton.boneMatrices,16*i)).multiply(hand.bindMatrix));
  for (let i = 0; i < attr.position.count; i++) {
    posed.push(hand.getVertexPosition(i,V()).applyMatrix4(hand.matrixWorld));
    const blended=V();originalNormal.fromBufferAttribute(attr.normal,i);
    for (let j=0;j<4;j++) blended.addScaledVector(direction.copy(originalNormal).transformDirection(boneMatrices[attr.skinIndex.getComponent(i,j)]),attr.skinWeight.getComponent(i,j));
    blendedNormals.push(blended.normalize().applyNormalMatrix(normalMatrix).multiplyScalar(winding));
    let bone = 0, weight = -1;
    for (let j = 0; j < 4; j++) if (attr.skinWeight.getComponent(i,j) > weight) {
      bone = attr.skinIndex.getComponent(i,j); weight = attr.skinWeight.getComponent(i,j);
    }
    const role=authoredBones.get(hand.skeleton.bones[bone].name);
    labels.push(role ?? 'palm');
  }

  const hinges={};
  if (grip.wholeHand) for (let f=0;f<names.length;f++) {
    const chain=hand.userData.fingerBones[names[f]].map(name=>hand.skeleton.getBoneByName(name).getWorldPosition(V()));
    chain.push(hand.getObjectByName(names[f]+' pad').getWorldPosition(V()));
    const links=chain.slice(1).map((p,i)=>p.clone().sub(chain[i]).normalize());
    const plane=V().crossVectors(links[0],links[1]);
    hinges[names[f]] = { pip:links[0].angleTo(links[1])*180/Math.PI, dip:links[1].angleTo(links[2])*180/Math.PI,
      lateral:Math.asin(Math.min(1,Math.abs(plane.normalize().dot(links[2]))))*180/Math.PI };
  }
  const handBox = new T.Box3().setFromPoints(posed);
  function tree(mesh, pointsOverride) {
    const g = mesh.geometry, indices = g.index.array, points = pointsOverride || [], normals = [];
    const nm = new T.Matrix3().getNormalMatrix(mesh.matrixWorld);
    if (!pointsOverride) for (let i = 0; i < g.attributes.position.count; i++) {
      points.push(V().fromBufferAttribute(g.attributes.position,i).applyMatrix4(mesh.matrixWorld));
      normals.push(V().fromBufferAttribute(g.attributes.normal,i).applyNormalMatrix(nm));
    }
    const faces = [], border = new Map();
    function addFace(a,b,c,label) {
      const bounds=new T.Box3().setFromPoints([points[a],points[b],points[c]]);
      faces.push({tri:new T.Triangle(points[a],points[b],points[c]), a:normals[a],b:normals[b],c:normals[c],bounds,center:bounds.getCenter(V()),label});
    }
    const {start,count}=g.drawRange;
    for (let i = start; i < Math.min(indices.length,start+count); i += 3) {
      const a=indices[i], b=indices[i+1], c=indices[i+2];
      addFace(a,b,c,pointsOverride ? labels[a] : null);
      if (pointsOverride) for (const [u,v] of [[a,b],[b,c],[c,a]]) {
        const key=Math.min(u,v)*g.attributes.position.count+Math.max(u,v);
        if (!border.delete(key)) border.set(key,[u,v]);
      }
    }
    // A cuff may be open. Close only its existing boundary loop for the inside
    // test, never sample the synthetic cap as a finger or a penetration depth.
    if (border.size) {
      const next=new Map(border.values());
      while (next.size) {
        const first=next.keys().next().value, loop=[];let a=first;
        do {loop.push(a);const b=next.get(a);if(b===undefined)throw new Error('Non-manifold glove boundary');next.delete(a);a=b;} while(a!==first);
        const center=V();for (const v of loop) center.add(points[v]);
        const ci=points.length;points.push(center.divideScalar(loop.length));
        for (let k=0;k<loop.length;k++) addFace(loop[(k+1)%loop.length],loop[k],ci,'cuff');
      }
    }
    function split(list) {
      const bounds = new T.Box3(); for (const f of list) bounds.union(f.bounds);
      if (list.length < 12) return { bounds, list };
      const s = bounds.getSize(V()), axis = s.x>s.y && s.x>s.z ? 'x' : s.y>s.z ? 'y' : 'z';
      list.sort((a,b) => a.center[axis]-b.center[axis]);
      const mid = list.length >> 1;
      return { bounds, left:split(list.slice(0,mid)),right:split(list.slice(mid)) };
    }
    return split(faces);
  }
  const skin = tree(meshes.skin), glove = tree(hand,posed.slice()), closest = V(), candidate = V(), bary = V(), normal = V();
  const delta = V();
  function nearest(root,p) {
    let d2 = Infinity, face;
    function visit(node) {
      if (node.bounds.distanceToPoint(p)**2 > d2) return;
      if (node.list) {
        for (const f of node.list) {
          f.tri.closestPointToPoint(p,candidate);
          const dd = p.distanceToSquared(candidate);
          if (dd < d2) { d2=dd; face=f; closest.copy(candidate); }
        }
      } else {
        const near = node.left.bounds.distanceToPoint(p) < node.right.bounds.distanceToPoint(p);
        visit(near ? node.left : node.right); visit(near ? node.right : node.left);
      }
    }
    visit(root);
    return { d2, face };
  }
  const directions = [[.31,.24,.92],[-.53,.70,.47],[.83,-.42,.36]].map(x => V().fromArray(x).normalize());
  const testRay = new T.Ray(), intersection = V(), distances = [];
  function inside(root,p,direction) {
    distances.length = 0; testRay.set(p,direction);
    function collect(node) {
      if (!testRay.intersectsBox(node.bounds)) return;
      if (node.list) {
        for (const {tri} of node.list) if (testRay.intersectTriangle(tri.a,tri.b,tri.c,false,intersection)) distances.push(intersection.distanceTo(p));
      } else { collect(node.left);collect(node.right); }
    }
    collect(root); distances.sort((a,b)=>a-b);
    let n=0;
    for (let k=0;k<distances.length;k++) if (!k || distances[k]-distances[k-1]>.000002) n++;
    return n%2;
  }
  function signedSkin(p) {
    const { d2,face } = nearest(skin,p);
    face.tri.getBarycoord(closest,bary);
    normal.copy(face.a).multiplyScalar(bary.x).addScaledVector(face.b,bary.y).addScaledVector(face.c,bary.z).normalize();
    const parity = inside(skin,p,directions[0]);
    const local = delta.subVectors(p,closest).dot(normal)<0;
    const interior = !parity && !local ? false : parity + inside(skin,p,directions[1]) + inside(skin,p,directions[2]) >= 2;
    return (interior ? -1 : 1)*Math.sqrt(d2);
  }
  const parts = {}, deepPoints = {}, stretches = [], world = V(), rest = V(), other = V();
  function sample(p, label) {
    const ds=signedSkin(p);
    const group = parts[label] ??= {skin:0,cloth:0,skinGap:Infinity,clothGap:Infinity,over3:0,n:0};
    group.skinGap=Math.min(group.skinGap,Math.abs(ds)*1000);
    if (-1000*ds > group.skin) { deepPoints[label] = p.clone(); group.skinPoint = p.toArray(); }
    group.skin = Math.max(group.skin,-1000*ds);
    if (-ds>.003) group.over3++; group.n++;
  }
  for (let i = 0; i < posed.length; i++) sample(posed[i],labels[i]);
  let invertedFaces=0;
  const edge1=V(),edge2=V(),faceNormal=V(),vertexNormal=V();
  const idx=geom.index.array;
  for (let i=0; i<idx.length; i+=3) {
    const a=idx[i], b=idx[i+1], c=idx[i+2];
    sample(world.copy(posed[a]).add(posed[b]).add(posed[c]).multiplyScalar(1/3),labels[a]);
    faceNormal.crossVectors(edge1.subVectors(posed[b],posed[a]),edge2.subVectors(posed[c],posed[a]));
    vertexNormal.copy(blendedNormals[a]).add(blendedNormals[b]).add(blendedNormals[c]).normalize();
    if (faceNormal.lengthSq()>1e-20 && faceNormal.normalize().dot(vertexNormal)<-.1) invertedFaces++;
    if (labels[a] !== 'palm' && labels[b] === labels[a]) {
      const length = rest.fromArray(donor.positions,3*a).distanceTo(other.fromArray(donor.positions,3*b))*.00001;
      if (length>.0005) stretches.push(posed[a].distanceTo(posed[b])/length);
    }
  }
  // Fabric has open hems. Instead of guessing its "inside" from a viewing
  // ray, measure the final cloth surface inside the closed, posed glove.
  const nearby=handBox.clone().expandByScalar(.025);
  function clothSample(p, index, triangle, mesh) {
    if (!nearby.containsPoint(p)) return;
    const {face,d2}=nearest(glove,p);
    if (face.label==='cuff') return;
    parts[face.label].clothGap=Math.min(parts[face.label].clothGap,Math.sqrt(d2)*1000);
    if (!handBox.containsPoint(p)) return;
    const votes=inside(glove,p,directions[0])+inside(glove,p,directions[1])+inside(glove,p,directions[2]);
    if (votes<2) return;
    const mm=1000*Math.sqrt(d2);
    if (face.label!=='cuff' && mm>parts[face.label].cloth) {
      parts[face.label].cloth=mm; parts[face.label].clothPoint=p.toArray(); parts[face.label].clothFeature={mesh,index,triangle};
    }
  }
  const textiles=[meshes.cloth,scene.getObjectByName('Garment lining'),scene.getObjectByName('Folded edge binding')].filter(Boolean);
  for (const mesh of textiles) {
    const cf=mesh.geometry, vertices=[];
    for (let i=0;i<cf.attributes.position.count;i++) vertices.push(V().fromBufferAttribute(cf.attributes.position,i).applyMatrix4(mesh.matrixWorld));
    const start=cf.drawRange.start,end=Math.min(cf.index.count,start+cf.drawRange.count),used=new Set();
    for (let i=start;i<end;i+=3) {
      for (let j=0;j<3;j++){ const v=cf.index.array[i+j];if(!used.has(v)){used.add(v);clothSample(vertices[v],v,false,mesh.name)} }
      const a=vertices[cf.index.array[i]], b=vertices[cf.index.array[i+1]], c=vertices[cf.index.array[i+2]];
      clothSample(world.copy(a).add(b).add(c).multiplyScalar(1/3),i/3,true,mesh.name);
    }
  }
  // Check that the signed-distance convention sees outside and inside on opposite
  // sides of the same deformed patch, independent of camera, arm or rear torso.
  const calibrationPads=grip.wholeHand ? [grip.contacts[5]] : grip.contacts;
  const calibrated=calibrationPads.some(pad=>{
    signedSkin(world.copy(pad));
    const center=closest.clone(), n=normal.clone();
    const outside=signedSkin(world.copy(center).addScaledVector(n,.001)), inward=signedSkin(world.copy(center).addScaledVector(n,-.001));
    return outside>.00045 && inward<-.00045;
  });
  if (!calibrated) throw new Error('Skin normal sign calibration failed at the contacted patch.');
  // Independent parity through the complete closed torso, including arms.
  // Double-sided ray hits are deduplicated at shared edges before counting.
  const testMesh = new T.Mesh(meshes.skin.geometry,new T.MeshBasicMaterial({side:T.DoubleSide}));
  testMesh.matrixWorld.copy(meshes.skin.matrixWorld);
  const rc = new T.Raycaster();
  for (const [label,p] of Object.entries(deepPoints)) {
    if (parts[label].skin < .35) continue;
    let insideVotes = 0;
    for (const xyz of [[.31,.24,.92],[-.53,.70,.47],[.83,-.42,.36]]) {
      rc.set(p,V().fromArray(xyz).normalize());
      let n = 0, last = -1;
      for (const h of rc.intersectObject(testMesh,false)) {
        if (h.distance > last+.000002) n++;
        last = h.distance;
      }
      insideVotes += n % 2;
    }
    if (insideVotes < 2) throw new Error(label + ': closest-face sign disagrees with closed-skin parity.');
  }
  testMesh.material.dispose();
  // Identify visible skin through a front-facing cup near the grip. Render an ID
  // mask with/without skin, preserving the final glove silhouette in both.
  const gl=lab.renderer, camera=lab.camera, size=gl.getDrawingBufferSize(new T.Vector2());
  const ids=new T.Scene(), target=new T.WebGLRenderTarget(size.x,size.y,{depthBuffer:true});
  const idMat=id=>new T.ShaderMaterial({uniforms:{id:{value:id}},side:T.DoubleSide,
    vertexShader:'varying float z; void main(){vec4 v=modelViewMatrix*vec4(position,1.);z=-v.z;gl_Position=projectionMatrix*v;}',
    fragmentShader:'uniform float id; varying float z; void main(){float d=floor(65535.*clamp(z/4.,0.,1.));gl_FragColor=vec4(id,floor(d/256.)/255.,mod(d,256.)/255.,1.);}'});
  const skinID=new T.Mesh(meshes.skin.geometry,idMat(.4)), clothID=new T.Mesh(meshes.cloth.geometry,idMat(.8));
  for (const [id,mesh] of [[skinID,meshes.skin],[clothID,meshes.cloth]]) {
    id.matrixAutoUpdate=false;id.matrix.copy(mesh.matrixWorld);ids.add(id);
  }
  const gloveGeo=new T.BufferGeometry();
  gloveGeo.setAttribute('position',new T.Float32BufferAttribute(posed.flatMap(p=>[p.x,p.y,p.z]),3));gloveGeo.setIndex(hand.geometry.index);
  const handID=new T.Mesh(gloveGeo,idMat(0));ids.add(handID);
  const originalTarget=gl.getRenderTarget(), bg=gl.getClearColor(new T.Color()), alpha=gl.getClearAlpha();
  const buffers=[];
  try {
    gl.setClearColor(0,1);gl.setRenderTarget(target);
    for (const showSkin of [false,true]) {
      skinID.visible=showSkin;gl.clear();gl.render(ids,camera);
      const buffer=new Uint8Array(4*size.x*size.y);gl.readRenderTargetPixels(target,0,0,size.x,size.y,buffer);buffers.push(buffer);
    }
  } finally {
    gl.setRenderTarget(originalTarget);gl.setClearColor(bg,alpha);target.dispose();gloveGeo.dispose();
    for(const o of ids.children)o.material.dispose();
  }
  const [fabric,actual]=buffers, screen=V(), region=new T.Box2();
  for (const p of lab.soft.squeeze.contacts) {
    screen.copy(p).project(camera);region.expandByPoint(new T.Vector2((1+screen.x)*size.x/2,(1+screen.y)*size.y/2));
  }
  region.expandByScalar(.08*size.y);
  let exposedPixels=0, edgeOcclusions=0, largestHole=0, holePixel=null; const hole = new Set();
  const hem=scene.getObjectByName('Folded edge binding'),projection=camera.projectionMatrix.elements;
  const textileWidth=Math.max(lab.bra.fabric.band,lab.bra.fabric.cup),depthUnit=4/65535;
  const clothPoint=V(),skinPoint=V();
  let hemTree,clothTree;
  function depthPoint(buffer,i,x,y,p) {
    const depth=(buffer[i+1]*256+buffer[i+2]+.5)*depthUnit;
    return p.set(((x+.5)*2/size.x-1+projection[8])/projection[0],
      ((y+.5)*2/size.y-1+projection[9])/projection[5],-1).multiplyScalar(depth).applyMatrix4(camera.matrixWorld);
  }
  for(let y=Math.max(2,Math.ceil(region.min.y));y<=Math.min(size.y-3,region.max.y);y++) for(let x=Math.max(2,Math.ceil(region.min.x));x<=Math.min(size.x-3,region.max.x);x++) {
    const i=4*(y*size.x+x);
    if (fabric[i] !== 204 || actual[i] !== 102) continue;
    // A rear tie or the far side of the torso can correctly disappear behind
    // skin. Keep the local layer (0–12 mm of eye depth at this close view).
    const gap=((fabric[i+1]-actual[i+1])*256+fabric[i+2]-actual[i+2])*4/65535;
    if (gap < 0 || gap > .012) continue;
    if (![i-8,i+8,i-8*size.x,i+8*size.x].every(j=>fabric[j]===204)) continue;
    // An oblique view can put skin in front of a perfectly clear, rolled
    // hem. Confirm clearance in both directions on the actual world meshes.
    // A buried hem, a contact within depth uncertainty, or an interior cloth
    // face still counts towards the unmodified hole threshold.
    if(hem?.visible){
      hemTree??=tree(hem);
      depthPoint(fabric,i,x,y,clothPoint);
      if(nearest(hemTree,clothPoint).d2<(2*textileWidth)**2 && signedSkin(clothPoint)>4*depthUnit){
        clothTree??=tree(meshes.cloth);
        if(nearest(clothTree,depthPoint(actual,i,x,y,skinPoint)).d2>(4*depthUnit)**2){
          edgeOcclusions++;continue;
        }
      }
    }
    exposedPixels++;hole.add(y*size.x+x);
  }
  while (hole.size) {
    const work=[hole.values().next().value];hole.delete(work[0]);
    for (let k=0;k<work.length;k++) for (const d of [1,-1,size.x,-size.x]) if (hole.delete(work[k]+d)) work.push(work[k]+d);
    if(work.length>largestHole){largestHole=work.length;holePixel=[work.reduce((v,i)=>v+i%size.x,0)/work.length,size.y-work.reduce((v,i)=>v+Math.floor(i/size.x),0)/work.length];}
  }
  stretches.sort((a,b)=>a-b);
  const soft=lab.soft,sd=grip.side,origin=soft.origin[sd],restVolume=soft.restVolume[sd];
  const tissueVolume=Math.abs(restVolume-soft.volume(sd,soft.g.base,origin));
  const volumeError=Math.abs(soft.volume(sd,soft.local,origin)-restVolume)/tissueVolume;
  if(!(volumeError<.01))throw new Error('Stable surface contact lost '+(100*volumeError).toFixed(2)+'% of the mobile tissue volume.');
  return { parts, hinges, volumeError, invertedFaces, exposedPixels, edgeOcclusions, largestHole, holePixel, p99Stretch:stretches[Math.floor(.99*stretches.length)], poseSamples:posed.length+idx.length/3 };
}
