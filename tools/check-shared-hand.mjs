// node tools/check-shared-hand.mjs — no browser/device or third-party runtime needed.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as T from '../public/vendor/three-r170/three.module.min.js';
import {HandView} from '../src/hand-view.js';
import source from '../public/garments/mrtk-pinch-hand.js';
import {prepareHuman,buildBody,SHAPES,CUPS,accumulateNormals} from '../src/human.js';
import {Soft} from '../src/soft.js';

const human=prepareHuman(JSON.parse(fs.readFileSync(new URL('../public/body.json',import.meta.url))));
const camera=new T.PerspectiveCamera();camera.position.set(.12,.25,1);
const view=new HandView(camera),mesh=view.full.mesh,geometry=mesh.geometry,material=mesh.material,skeleton=mesh.skeleton;
const bind=geometry.attributes.position.array.slice();
const rings=[...source.rings,source.palmRing],roles=['thumb','index','middle','ring','pinky','palm'];
const direction=new T.Vector3(),point=new T.Vector3(),average=new T.Vector3(),identity=new T.Matrix4();
let poses=0,largestDrift=0;
function checkSurface(count) {
  assert.equal(view.activeMesh,mesh,'Switching grip must reuse the same visible hand');
  assert.equal(view.activeMesh.geometry,geometry);assert.equal(view.activeMesh.material,material);
  assert.equal(view.activeMesh.skeleton,skeleton);assert.equal(skeleton.bones.length,21);
  assert.equal(view.solvedPads.length,count);
  for(let f=0;f<count;f++){
    average.set(0,0,0);
    for(const i of rings[f])average.add(mesh.localToWorld(mesh.getVertexPosition(i,point)));
    average.divideScalar(rings[f].length);
    assert.ok(average.distanceTo(view.solvedPads[f])<1e-6,'Contact '+roles[f]+' must follow real rendered surface vertices');
    assert.ok(mesh.getObjectByName(roles[f]+' pad').getWorldPosition(point).distanceTo(average)<1e-6);
  }
  poses++;
}
for(const cup of ['A','C','G']) {
  const body=buildBody(human,{...SHAPES.teardrop,size:CUPS[cup],areola:.45});
  const soft=new Soft(body.sim,.55);soft.setSupport(1,1,true);soft.place(identity);
  const normals=new Float32Array(soft.pos.length);
  accumulateNormals(human.faces1,null,soft.pos,normals,Uint32Array.from({length:human.n1},(_,i)=>i));
  for(const side of [-1,1]) for(const whole of [false,true,false]){
    const at=human.tip[side],p=new T.Vector3().fromArray(soft.pos,3*at);
    const n=new T.Vector3().fromArray(normals,3*at),t=new T.Vector3(whole?side:1,whole?0:.32,0).projectOnPlane(n).normalize();
    assert.ok(soft.beginSqueeze(p,n,t,at,whole),cup+' contact footprint failed');
    for(const amount of [0,.5,1]) {
      soft.squeezeTo(.014*side*amount,.012*amount,0,amount);
      view.update(soft.squeeze,amount===.5,soft);checkSurface(whole?6:2);
      if(whole){
        for(const [role,names] of Object.entries(mesh.userData.fingerBones)) {
          const joints=names.map(name=>mesh.getObjectByName(name).getWorldPosition(new T.Vector3()));
          joints.push(mesh.getObjectByName(role+' pad').getWorldPosition(new T.Vector3()));
          const d=joints.slice(1).map((v,k)=>v.clone().sub(joints[k]).normalize());
          assert.ok(d[0].angleTo(d[1])*180/Math.PI <(role==='thumb'?56:79));
          assert.ok(d[1].angleTo(d[2])*180/Math.PI <(role==='thumb'?54:46));
        }
      } else {
        assert.deepEqual(geometry.attributes.position.array,bind,'The two-finger clip must restore the original FBX surface');
        assert.ok(mesh.userData.sourceFrame>=22 && mesh.userData.sourceFrame<=36);
      }
      const snapshot=view.solvedPads.map(p=>p.clone());view.update(soft.squeeze,amount===.5,soft);
      for(let f=0;f<snapshot.length;f++)largestDrift=Math.max(largestDrift,direction.subVectors(snapshot[f],view.solvedPads[f]).length());
    }
    soft.endSqueeze();view.update(null);assert.equal(view.activeMesh,null);assert.equal(view.group.visible,false);
  }
}
assert.ok(largestDrift<1e-8,'An identical command must not accumulate skin or wrist offsets');
console.log('Shared MRTK mesh, skeleton, material, rendered contact rings and release pass for',poses,'poses. Maximum repeat drift',largestDrift*1000,'mm.');
