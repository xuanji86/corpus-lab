// Real skinned triangles, independently raycast to verify the palm, bent finger and free gap.
import assert from 'node:assert/strict';
import * as THREE from '../public/vendor/three-r170/three.module.min.js';
import { HandContact } from '../src/hand-contact.js';

const positions=[], indices=[], weights=[];
function block(x,y,z,width,height,depth,bone) {
  const box=new THREE.BoxGeometry(width,height,depth).translate(x,y,z).toNonIndexed().attributes.position;
  for (let i=0;i<box.count;i++) {
    positions.push(box.getX(i),box.getY(i),box.getZ(i));
    indices.push(bone,0,0,0); weights.push(1,0,0,0);
  }
}
block(0,0,.012,.10,.04,.024,0);
block(-.032,.066,.065,.016,.027,.012,0); // a second segment across the first in this projection                     // palm, underside on z=0
block(-.032,.054,.016,.018,.076,.018,0);              // straight finger
block(.032,.036,.012,.018,.04,.018,0);               // other proximal phalanx
block(.032,.071,.012,.018,.036,.018,1);              // bent distal phalanx
const g=new THREE.BufferGeometry();
g.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
g.setAttribute('skinIndex',new THREE.Uint16BufferAttribute(indices,4));
g.setAttribute('skinWeight',new THREE.Float32BufferAttribute(weights,4));
const mesh=new THREE.SkinnedMesh(g,new THREE.MeshBasicMaterial({side:THREE.DoubleSide}));
const palm=new THREE.Bone(), finger=new THREE.Bone(); finger.position.set(.032,.053,.012);
mesh.add(palm); palm.add(finger); mesh.bind(new THREE.Skeleton([palm,finger]));
const hand=new HandContact(), pose={normal:new THREE.Vector3(0,0,1), tangent:new THREE.Vector3(1,0,0)};
const ray=new THREE.Raycaster(), vertex=new THREE.Vector3();
function againstMesh() {
  const data=new Float32Array([0,0,.006, -.032,.065,.012, .032,.068,.012, 0,.065,.02,
    -.032,.065,.042, -.032,.065,.086]);
  const original=data.slice();
  const free=new Float32Array(6).fill(1);
  assert.ok(hand.project(data,null,mesh.matrixWorld,.0007,free));
  for (let i=0;i<6;i++) {
    vertex.fromArray(data,3*i).applyMatrix4(mesh.matrixWorld);
    ray.ray.origin.copy(vertex).addScaledVector(pose.normal,-.2);
    ray.ray.direction.copy(pose.normal);
    const crossings=ray.intersectObject(mesh,false).map(h=>h.point.sub(vertex).dot(pose.normal))
      .filter((d,j,list)=>!j || d-list[j-1]>.00001);
    if (i>=3) {
      assert.ok(free[i]===1 && data[3*i+2]===original[3*i+2], 'Air between, ahead of, and behind different fingers must stay free');
    } else {
      assert.ok(free[i]===0 && crossings.filter(d=>d<0).length%2===0, 'The skin must leave the real occupied interval');
      const clearance=Math.min(...crossings.map(Math.abs));
      assert.ok(clearance>.00065 && clearance<.004, 'Projection must end beside the real triangle, clearance '+clearance);
    }
  }
}
finger.rotation.x=-.28;
assert.equal(hand.update(mesh,pose),true); againstMesh();
// A worn sheet spanning a finger must take its adjacent samples to one side.
// The open space behind the overlapping second segment remains available.
const sheet=new Float32Array([-.032,.065,.010, -.032,.065,.023, -.032,.065,.042]);
hand.project(sheet,null,null,.0007,null,true);
assert.ok(Math.abs(sheet[2]-sheet[5])<1e-6 && sheet[5]<.007 && Math.abs(sheet[8]-.042)<1e-6,
  'Adjacent cloth samples selected opposite exits from one finger, or closed the real air gap between two fingers.');
mesh.position.set(.14,-.039,.061);
assert.equal(hand.update(mesh,pose),false, 'A translated pose must reuse its raster'); againstMesh();
finger.rotation.x=.13;
assert.equal(hand.update(mesh,pose),true, 'Moving a finger bone must update contacts'); againstMesh();
mesh.rotation.y=1.17;
pose.normal.set(0,0,1).applyQuaternion(mesh.quaternion);
pose.tangent.set(1,0,0).applyQuaternion(mesh.quaternion);
assert.equal(hand.update(mesh,pose),true); againstMesh();
// The same point lies in an air gap of the glove, but can still be the front of a
// volume of tissue containing the deeper finger. The ribs bound how much can move.
mesh.position.set(0,0,0); mesh.rotation.set(0,0,0); pose.normal.set(0,0,1); pose.tangent.set(1,0,0);
hand.update(mesh,pose);
function tissue(bottom,top) {
  const square = z => new Float32Array([-.08,-.1,z, .08,-.1,z, .08,.12,z, -.08,.12,z]);
  return { squeeze:{side:1}, vset:{1:[0,1,2,3]}, tris:{1:[0,1,2,0,2,3]}, restVolume:{1:.0002},
    g:{n:4,base:square(bottom),baseN:new Float32Array([0,0,1,0,0,1,0,0,1,0,0,1])},restL:square(top) };
}
const I=new THREE.Matrix4(), full=tissue(-.01,.042), thin=tissue(.032,.042);
hand.prepareTissue(full,I);
const inFrontOfBuriedFinger=new Float32Array([-.032,.065,.042]);
hand.project(inFrontOfBuriedFinger);
assert.ok(inFrontOfBuriedFinger[2]<.0071, 'A whole finger inside the tissue still needs contact');
const shift=hand.prepareTissue(thin,I);
assert.ok(shift>.025 && shift<.045, 'A real finger beyond a rigid rib surface needs hand retreat');
const shallowSkin=new Float32Array([-.032,.065,.042]);
assert.equal(hand.project(shallowSkin),false,'A separate glove layer behind the ribs cannot collapse the foreground skin');
mesh.position.z=shift+.0005;hand.update(mesh,pose);
assert.ok(hand.prepareTissue(thin,I)<1e-5,'One rigid normal retreat must clear the wall, without moving skin through bone');
console.log('Real skinned palm, both phalanges, raised knuckle, empty gap, world rotation and translated pose cache: ok');
