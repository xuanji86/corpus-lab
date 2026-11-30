// Convert the unmodified Microsoft Hand Coach FBX and Move_R Unity clip. The app
// only reads the resulting indexed mesh, original binding and sampled clip.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
const here=path.dirname(fileURLToPath(import.meta.url)), source=path.join(here,'mrtk-hand');
const temp=process.env.THREE_BUILD_PACKAGE ? null : fs.mkdtempSync(path.join(os.tmpdir(),'mrtk-fbx-'));
try {
  if(temp) execFileSync('npm',['install','--prefix',temp,'--no-save','--ignore-scripts','--no-audit','--no-fund','three@0.170.0'],{stdio:'inherit'});
  const pkg=process.env.THREE_BUILD_PACKAGE || path.join(temp,'node_modules','three');
  const {FBXLoader}=await import(pathToFileURL(path.join(pkg,'examples/jsm/loaders/FBXLoader.js')));
  const {Vector3,Matrix4}=await import(pathToFileURL(path.join(pkg,'build/three.module.js')));
  const data=fs.readFileSync(path.join(source,'HandRig_R.fbx'));
  const scene=new FBXLoader().parse(data.buffer.slice(data.byteOffset,data.byteOffset+data.byteLength),'');
  scene.updateMatrixWorld(true);
  let mesh;
  scene.traverse(o=>{if(o.isSkinnedMesh)mesh=o;});
  if(!mesh || mesh.skeleton.bones.length!==21 || !mesh.matrixWorld.equals(new Matrix4()))
    throw Error('Unexpected HandRig_R binding: inspect the new FBX before rebuilding');
  mesh.normalizeSkinWeights();
  const bones=mesh.skeleton.bones, g=mesh.geometry, p=g.attributes.position, n=g.attributes.normal, si=g.attributes.skinIndex, sw=g.attributes.skinWeight;
  const positions=[], normals=[], skinIndex=[], skinWeight=[], indices=[], unique=new Map(), donor=[];
  for(let i=0;i<p.count;i++) {
    const point=[p.getX(i),p.getY(i),p.getZ(i)].map(v=>Math.round(v*1000)); // cm -> units of 10 micrometres
    const normal=[n.getX(i),n.getY(i),n.getZ(i)].map(v=>Math.round(v*127));
    const ids=Array.from(si.array.slice(4*i,4*i+4)), weights=Array.from(sw.array.slice(4*i,4*i+4),w=>Math.round(w*65535));
    weights[weights.indexOf(Math.max(...weights))]+=65535-weights.reduce((a,b)=>a+b,0);
    const key=[...point,...normal,...ids,...weights].join(',');
    if(!unique.has(key)) {
      unique.set(key,donor.length);donor.push(i);
      positions.push(...point);normals.push(...normal);skinIndex.push(...ids);skinWeight.push(...weights);
    }
    indices.push(unique.get(key));
  }
  const round=(x,precision=1e7)=>Math.round(x*precision)/precision;
  const asMeters=m=>m.toArray().map((v,i)=>round(i>=12 && i<=14?v*.01:v));
  const binding=bones.map((b,i)=>({
    name:b.name,parent:bones.indexOf(b.parent),p:b.position.toArray().map(v=>round(.01*v)),q:b.quaternion.toArray().map(v=>round(v)),
    s:b.scale.toArray().map(v=>round(v)), inverse:asMeters(mesh.skeleton.boneInverses[i])
  }));
  // Sample the actual pad cross-sections, including mixed skin weights. Preserve
  // source points rather than inventing a "tip bone" missing from this rig.
  const tips=['ThumbR_JNT3','PointR_JNT3','MiddleR_JNT3','RingR_JNT3','PinkyR_JNT3'];
  const rings=tips.map((name,f)=>{
    const b=bones.find(j=>j.name===name),id=bones.indexOf(b), origin=b.getWorldPosition(new Vector3());
    const axis=new Vector3(0,1,0).applyQuaternion(b.getWorldQuaternion(b.quaternion.clone()));
    const distinct=new Map();
    for(let i=0;i<donor.length;i++) {
      const v=donor[i];let w=0;
      for(let k=0;k<4;k++)if(si.array[v*4+k]===id)w=sw.array[v*4+k];
      if(w>.6){const q=new Vector3().fromBufferAttribute(p,v);distinct.set(q.toArray().join(','),[i,q.sub(origin).dot(axis)]);}
    }
    const far=Math.max(...[...distinct.values()].map(t=>t[1])), center=far-[.72,.62,.65,.6,.52][f];
    const ring=[...distinct.values()].filter(([,d])=>Math.abs(d-center)<.35).map(([i])=>i);
    if(ring.length<6)throw Error('Not enough source geometry around '+name);
    return ring;
  });
  const joint=name=>bones.find(b=>b.name===name).getWorldPosition(new Vector3());
  const wrist=joint('WristR_JNT'),middle=joint('MiddleR_JNT1'),forward=middle.clone().sub(wrist).normalize();
  const across=joint('PointR_JNT1').sub(joint('PinkyR_JNT1')).projectOnPlane(forward).normalize();
  const palmar=across.clone().cross(forward);
  const seat=wrist.clone().lerp(middle,.76).addScaledVector(across,.8);
  const sides=[[],[]];
  for (let i=0;i<donor.length;i++) {
    const raw=donor[i],d=new Vector3().fromBufferAttribute(p,raw).sub(seat);
    if(bones[si.array[raw*4]].name.match(/JNT[123]$/))continue;
    const distance=d.dot(across)**2+d.dot(forward)**2;
    sides[d.dot(palmar)>0 ? 1 : 0].push([distance,i]);
  }
  const palmRing=sides.flatMap(side=>side.sort((a,b)=>a[0]-b[0]).slice(0,9).map(pair=>pair[1]));
  if (palmRing.length!==18) throw Error('Missing dorsal or palmar surface at the donor palm seat');
  function readClip(name) {
    const input=fs.readFileSync(path.join(source,name+'.anim'),'utf8'),channels={};
  const nums=s=>[...s.matchAll(/[xyzw]: ([-+.\deE]+)/g)].map(v=>Number(v[1]));
  for(const [prop,begin,end] of [['q','m_RotationCurves','m_CompressedRotationCurves'],['p','m_PositionCurves','m_ScaleCurves'],['s','m_ScaleCurves','m_FloatCurves']]) {
    const section=input.slice(input.indexOf('  '+begin+':'),input.indexOf('  '+end+':'));
    for(const curve of section.split('\n  - curve:').slice(1)) {
      const name=/\n    path: ([^\n]+)/.exec(curve)?.[1].trim().split('/').at(-1);
      if(!name)continue;
      const keys=[...curve.matchAll(/\s+time: ([^\n]+)\s+value: (\{[^}]+\})\s+inSlope: (\{[^}]+\})\s+outSlope: (\{[^}]+\})/g)]
        .map(g=>({t:Number(g[1]),value:nums(g[2]),enter:nums(g[3]),leave:nums(g[4])}));
      if(!keys.length || keys.some(k=>k.value.length!==(prop==='q'?4:3)))throw Error('Invalid Unity curve: '+name+'/'+prop);
      (channels[name]??={})[prop]=keys;
    }
  }
    return channels;
  }
  function evaluate(keys,time) {
    let i=0;while(i+1<keys.length && keys[i+1].t<=time)i++;
    const a=keys[i],b=keys[i+1];if(!b || time<=a.t)return a.value;
    const dt=b.t-a.t,u=(time-a.t)/dt,u2=u*u,u3=u2*u;
    return a.value.map((v,k)=>(2*u3-3*u2+1)*v+(u3-2*u2+u)*dt*a.leave[k]+(-2*u3+3*u2)*b.value[k]+(u3-u2)*dt*b.enter[k]);
  }
  const frames=[],gaps=[],range=[22,36],fps=24,samplesPerFrame=4;
  const point=new Vector3();
  function authoredPose(channels,t) {
    const row=[];
    for(let i=0;i<bones.length;i++) {
      const bone=bones[i],ch=channels[bone.name]??{},bind=binding[i];
      // Unity's local X reflection is undone to match the native FBX bind matrices.
      if(ch.p) { const [x,y,z]=evaluate(ch.p,t);bone.position.set(-100*x,100*y,100*z); }
      else bone.position.fromArray(bind.p).multiplyScalar(100);
      if(ch.q) { const [x,y,z,w]=evaluate(ch.q,t);bone.quaternion.set(x,-y,-z,w).normalize(); }
      else bone.quaternion.fromArray(bind.q);
      bone.scale.fromArray(ch.s?evaluate(ch.s,t):bind.s);
      row.push(...bone.position.toArray().map(v=>Math.round(10000*v)),...bone.quaternion.toArray().map(v=>Math.round(1000000*v)),...bone.scale.toArray().map(v=>Math.round(1000000*v)));
    }
    return row;
  }
  function measure() {
    scene.updateMatrixWorld(true);mesh.skeleton.update();
    const pad=rings.map(ids=>{const center=new Vector3();for(const id of ids)center.add(mesh.getVertexPosition(donor[id],point));return center.multiplyScalar(.01/ids.length);});
    return round(pad[0].distanceTo(pad[1]));
  }
  const closeClip=readClip('Move_R');
  for(let sample=0;sample<=(range[1]-range[0])*samplesPerFrame;sample++) {
    frames.push(authoredPose(closeClip,(range[0]+sample/samplesPerFrame)/fps));
    const gap=measure();
    if(gaps.length && gap>=gaps.at(-1))throw Error('Move_R must close monotonically: '+sample);
    gaps.push(gap);
  }
  // A second authored hand shape covers unusually wide initial contact pairs.
  // Crossfade original transforms; never enlarge the palm or lengthen the bones.
  const wide={clip:'PalmUp_R',sourceFrame:26,pose:authoredPose(readClip('PalmUp_R'),26/fps),gaps:[]};
  const qa=bones[0].quaternion.clone(),qb=qa.clone();
  for(let step=0;step<=24;step++) {
    const u=step/24,a=frames[0],b=wide.pose,lerp=(i)=>(1-u)*a[i]+u*b[i];
    for(let i=0;i<bones.length;i++) {
      const k=i*10,j=bones[i];
      j.position.set(lerp(k),lerp(k+1),lerp(k+2)).multiplyScalar(.0001);
      qa.set(a[k+3],a[k+4],a[k+5],a[k+6]).normalize();qb.set(b[k+3],b[k+4],b[k+5],b[k+6]).normalize();
      j.quaternion.copy(qa).slerp(qb,u);j.scale.set(lerp(k+7),lerp(k+8),lerp(k+9)).multiplyScalar(.000001);
    }
    const gap=measure();
    if(step && gap<=wide.gaps.at(-1))throw Error('Wider authored grasp must open monotonically: '+step);
    wide.gaps.push(gap);
  }
  if(gaps.at(-1)>.021 || wide.gaps.at(-1)<.104)throw Error('Donor clips do not span the supported contact targets');
  const asset={clip:'Move_R',sourceFrames:range,sourceFPS:fps,samplesPerFrame,bones:binding,rings,palmRing,positions,normals,skinIndex,skinWeight,indices,gaps,frames,wide};
  const output=path.join(here,'..','public','garments','mrtk-pinch-hand.js');
  fs.writeFileSync(output,'// Generated from Microsoft MRTK Hand Coach, MIT License. See tools/mrtk-hand/LICENSE.txt.\nexport default '+JSON.stringify(asset)+';\n');
  console.log('MRTK pinch:',donor.length,'render vertices,',indices.length/3,'triangles,',frames.length,'samples,',gaps[0]*1000,'→',gaps.at(-1)*1000,'mm; authored wide pose',wide.gaps.at(-1)*1000,'mm');
} finally {if(temp)fs.rmSync(temp,{recursive:true,force:true});}
