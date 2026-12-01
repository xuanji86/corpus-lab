import * as THREE from '../public/vendor/three-r170/three.module.min.js';
import { MrtkHand } from './mrtk-hand.js';

const DEG = Math.PI/180;
const clamp = THREE.MathUtils.clamp;
const vec = () => new THREE.Vector3();
const thumbAzimuths=[47,72,96,118], thumbOppositions=[8,32,58], flatOpposition=[0];
const graspYaw=[0,4,-1,2,6], palmArch=[0,0,1,5,9];
// How far (m) a two-finger hand may lie inside the chest contour around the pinch (both breasts and the garment
// on them), beyond the least any pose does, and still be posed there; deeper, the contact it resolves shoves
// that tissue and cloth aside. HOLDING: the part of the hand within this of a working fingertip, which rests
// on the cloth by design.
// lazy: a coarse contour (9 mm cells, every 13th glove vertex) that reads about a third of the depth of the
// posed glove; test the posed glove against the cloth itself (HandContact) per pose if one still shoves a cup.
const SUNK = .005, HOLDING = .025;
function readCommand(target,pad) {
  return target.set(pad.commandX??pad.x,pad.commandY??pad.y,pad.commandZ??pad.z);
}

// A flexion frame fixes the roll of a phalanx as well as its direction. This keeps
// the nail and pad on opposite sides throughout the bend.
function boneFrame(direction, hinge, rotation, tmpX, tmpZ, basis) {
  tmpX.copy(hinge).projectOnPlane(direction).normalize();
  tmpZ.crossVectors(tmpX,direction);
  return rotation.setFromRotationMatrix(basis.makeBasis(tmpX,direction,tmpZ));
}

// Precompute the planar three-link chain from the donor's measured lengths. PIP
// and DIP curl together. The separate thumb table describes its MCP and IP.
function bendTable(lengths, thumb) {
  const [a,b,c] = lengths, table=[];
  for(let i=0;i<=40;i++) {
    const p=(thumb ? 5+50*i/40 : 8+70*i/40)*DEG;
    const d=(thumb ? 4*DEG+.86*p : 2*DEG+.53*p);
    const forward=a+b*Math.cos(p)+c*Math.cos(p+d), down=b*Math.sin(p)+c*Math.sin(p+d);
    table.push({p,d,forward,down,angle:Math.atan2(down,forward)});
  }
  return table;
}

class WholeGrasp {
  constructor(hand) {
    this.mesh=hand.mesh; this.depth=hand.depth;
    this.fingers=hand.chains.map(({links,meta,end},f)=>{
      const j=[...links.map(b=>b.position.clone()),end];
      const dirs=links.map((_,k)=>j[k+1].clone().sub(j[k]));
      const lengths=dirs.map(d=>d.length());dirs.forEach(d=>d.normalize());
      const restYaw=Math.atan2(dirs[0].x,dirs[0].y);
      const neutralHinge = f ? new THREE.Vector3(Math.cos(restYaw),-Math.sin(restYaw),0)
        : new THREE.Vector3().crossVectors(dirs[0],dirs[2]).normalize();
      const thumbHinge = new THREE.Vector3(-.34,-.81,.48);
      if (!f && neutralHinge.dot(thumbHinge)<0) neutralHinge.negate();
      const bindFrames = dirs.map(axis=>boneFrame(axis,neutralHinge,new THREE.Quaternion(),vec(),vec(),new THREE.Matrix4()).invert());
      return { root:j[0], links, dirs, lengths, meta, restYaw, bindFrames, bends:bendTable(lengths,!f),
        knuckle:j[0].clone(), forward:vec(), down:vec(), hinge:vec(), trialEnd:vec(), trialDistal:vec(),
        angles:new Float64Array(4) };
    });
    this.target=vec(); this.head=vec(); this.dir=vec(); this.x=vec(); this.z=vec(); this.temp=vec();
    this.rotation=new THREE.Quaternion(); this.basis=new THREE.Matrix4(); this.inward=vec();
    this.localPads=Array.from({length:6},vec); this.localNormals=this.localPads.map(vec);
    this.solvedPads=this.localPads.map(vec);
    // Sample the actual palm and wrist surface when choosing the approach. The long
    // sleeve is included so a wrist that points through the other side is disfavoured.
    this.palmHull=hand.palmHull;
    this.wristAngles=[];
    for(const yaw of [-.95,-.67,-.4,-.1,.22,-1.2]) for(const tilt of [-.25,.02,.28,.48,-.48])
      for(const bank of [0,.32,-.32,.58,-.58]) {
        const q=new THREE.Quaternion().setFromEuler(new THREE.Euler(tilt,bank,yaw,'ZXY'));
        this.wristAngles.push({matrix:new THREE.Matrix4().makeRotationFromQuaternion(q),inverse:q.invert(),
          preference:.000035*(Math.abs(yaw+.72)+Math.abs(tilt)+Math.abs(bank))});
      }
  }
  // Find the closest point in the reachable grasp envelope. Bone length, hinge
  // direction and sign of flexion stay fixed even when the command lies outside it.
  fit(f, local, inward, amount, apply=false) {
    const digit=this.fingers[f], {root,knuckle,meta,restYaw,bends,forward,down,hinge,angles}=digit;
    const thumb=f===0, target=this.target.copy(local).sub(root);
    let normal=inward;
    if (apply && meta) {
      // The mobile ulnar metacarpals cup the palm. The radial pair stays stable.
      const arch=palmArch[f]*DEG*amount;
      meta.rotation.set(.28*arch,arch,0);
      knuckle.copy(root).sub(meta.position).applyQuaternion(meta.quaternion).add(meta.position);
      this.rotation.copy(meta.quaternion).invert();
      target.copy(local).sub(knuckle).applyQuaternion(this.rotation);
      normal=this.z.copy(inward).applyQuaternion(this.rotation);
    }
    const spread=(16-5*amount)*DEG;
    // The ulnar digits converge toward the scaphoid during a power grasp.
    const neutralYaw=THREE.MathUtils.lerp(restYaw, graspYaw[f]*DEG, .22+.31*amount);
    const lateral=target.x*Math.cos(neutralYaw)-target.y*Math.sin(neutralYaw);
    const along=target.x*Math.sin(neutralYaw)+target.y*Math.cos(neutralYaw);
    const rawYaw=neutralYaw+clamp(Math.atan2(lateral,Math.max(.010,along)),-spread,spread);
    // Thumb abduction and opposition are independent saddle-joint movements.
    // The other four digits have only a small MCP spread and one flexion plane.
    const yawChoices=thumb ? thumbAzimuths : [rawYaw/DEG];
    const oppositions=thumb ? thumbOppositions : flatOpposition;
    let best=Infinity, picked=bends[0], m=0, yaw=rawYaw, opposition=0;
    let mass=0,sumM=0,sumP=0,sumD=0,sumYaw=0,sumOpp=0;
    for (const azimuth of yawChoices) for (const oblique of oppositions) {
      const ay=azimuth*DEG, ao=oblique*DEG, sn=Math.sin(ay), cs=Math.cos(ay);
      forward.set(sn,cs,0); down.set(-cs*Math.sin(ao),sn*Math.sin(ao),Math.cos(ao));
      hinge.crossVectors(forward,down);
      const u=target.dot(forward),v=target.dot(down),off=target.dot(hinge),phi=Math.atan2(v,u);
      const nf=normal.dot(forward), nd=normal.dot(down);
      for(const shape of bends) {
        const minBase=thumb ? (13+4*amount)*DEG : Math.max((5+8*amount)*DEG,.42*shape.p);
        const base=clamp(phi-shape.angle,minBase,(thumb ? 74 : 72)*DEG);
        const cm=Math.cos(base),sm=Math.sin(base),tip=base+shape.p+shape.d;
        const du=shape.forward*cm-shape.down*sm-u,dv=shape.forward*sm+shape.down*cm-v;
        const padAlignment=nd*Math.cos(tip)-nf*Math.sin(tip);
        const score=du*du+dv*dv+off*off+.00038*Math.max(0,.92-padAlignment)**2
          +.00006*(base-.78*shape.p)**2;
        if (apply) {
          // Blend nearby solutions in angle space. A hard choice between two
          // nearly equal thumb poses can teleport its collider during closure.
          const width=thumb ? .00009 : .000014;
          if (score<best) {
            const scale=Math.exp((score-best)/width);
            mass*=scale; sumM*=scale; sumP*=scale; sumD*=scale; sumYaw*=scale; sumOpp*=scale;
          }
          const weight=Math.exp(Math.min(0,(best-score)/width));
          mass+=weight; sumM+=weight*base; sumP+=weight*shape.p; sumD+=weight*shape.d;
          sumYaw+=weight*ay; sumOpp+=weight*ao;
        }
        if(score<best){best=score;picked=shape;m=base;yaw=ay;opposition=ao;}
      }
    }
    if (apply) { m=sumM/mass; yaw=sumYaw/mass; opposition=sumOpp/mass; }
    const sn=Math.sin(yaw),cs=Math.cos(yaw);
    forward.set(sn,cs,0);down.set(-cs*Math.sin(opposition),sn*Math.sin(opposition),Math.cos(opposition));
    hinge.crossVectors(forward,down);
    if(!apply) {
      const cm=Math.cos(m),sm=Math.sin(m), distal=m+picked.p+picked.d;
      digit.trialEnd.copy(root).addScaledVector(forward,picked.forward*cm-picked.down*sm)
        .addScaledVector(down,picked.forward*sm+picked.down*cm);
      digit.trialDistal.copy(forward).multiplyScalar(Math.cos(distal)).addScaledVector(down,Math.sin(distal));
      return best;
    }
    angles[0]=m;angles[1]=sumP/mass;angles[2]=sumD/mass;angles[3]=yaw;
    this.articulate(digit, m, angles[1], angles[2]);
    return best;
  }

  articulate(digit, m, pip, dip) {
    const {knuckle,forward,down,hinge,meta}=digit;
    this.head.copy(knuckle);
    let flex=m;
    for(let k=0;k<3;k++) {
      if(k)flex+=k===1 ? pip : dip;
      this.dir.copy(forward).multiplyScalar(Math.cos(flex)).addScaledVector(down,Math.sin(flex));
      const bone=digit.links[k];
      bone.position.copy(this.head);
      boneFrame(this.dir,hinge,this.rotation,this.x,this.z,this.basis);
      bone.quaternion.copy(this.rotation).multiply(digit.bindFrames[k]);
      if (meta) { bone.quaternion.premultiply(meta.quaternion); this.dir.applyQuaternion(meta.quaternion); }
      this.head.addScaledVector(this.dir,digit.lengths[k]);
    }
  }

  // Choose a wrist seat at first contact, then hold it for the entire gesture.
  // Re-solving each frame in a discrete wrist library can flip a moving hand.
  wrist(squeeze,center,x,y,z,camera) {
    if(this.grip===squeeze) return this.wristPose.matrix;
    this.grip=squeeze;
    for(let f=0;f<6;f++) {
      const p=squeeze.contacts[f];readCommand(this.temp,p).sub(center);
      this.localPads[f].set(this.temp.dot(x),this.temp.dot(y),this.temp.dot(z));
      this.temp.set(p.ax,p.ay,p.az);
      this.localNormals[f].set(this.temp.dot(x),this.temp.dot(y),this.temp.dot(z));
    }
    const cameraLocal=vec().set(0,0,-1);
    if(camera) {
      this.temp.subVectors(camera.position,center).normalize();
      cameraLocal.set(this.temp.dot(x),this.temp.dot(y),this.temp.dot(z));
    }
    let best=Infinity;
    const sight=vec();
    for(const pose of this.wristAngles) {
      let cost=pose.preference;
      sight.copy(cameraLocal).applyQuaternion(pose.inverse);
      for(let f=0;f<5;f++) {
        this.temp.copy(this.localPads[f]).applyQuaternion(pose.inverse);
        this.inward.copy(this.localNormals[f]).applyQuaternion(pose.inverse);
        const error=this.fit(f,this.temp,this.inward,0);
        cost+=error*(f ? 1 : 1.3);
        const digit=this.fingers[f], reach=this.temp.subVectors(digit.trialEnd,digit.root);
        const visibleSpan=Math.sqrt(Math.max(0,reach.lengthSq()-reach.dot(sight)**2));
        cost+=1.4*Math.max(0,(f ? .036 : .030)-visibleSpan)**2;
        cost+=.0015*Math.max(0,Math.abs(digit.trialDistal.dot(sight))-.80)**2;
        if (f>1) {
          const gap=this.temp.subVectors(digit.trialEnd,this.fingers[f-1].trialEnd).projectOnPlane(sight).length();
          cost+=2*Math.max(0,.014-gap)**2;
        }
      }
      for(const sample of this.palmHull) {
        const p=this.temp.copy(sample).applyMatrix4(pose.matrix);
        let inside=Infinity;
        for(let f=0;f<6&&inside>0;f++) {
          const c=this.localPads[f],n=this.localNormals[f];
          inside=Math.min(inside,(p.x-c.x)*n.x+(p.y-c.y)*n.y+(p.z-c.z)*n.z-squeeze.contacts[f].r);
        }
        cost+=Math.max(0,inside)**2;
      }
      // In the contact frame X points along the four-finger row, toward the index.
      // Enter from below the grip, with the wrist visible rather than foreshortened.
      const w=this.temp.set(0,-.090,-.008).applyMatrix4(pose.matrix);
      const screenLength2=Math.max(0,w.lengthSq()-w.dot(cameraLocal)**2);
      cost+=1.7*Math.max(0,w.x+.025)**2 + 3*Math.max(0,.060-Math.sqrt(screenLength2))**2;
      if(cost<best){best=cost;this.wristPose=pose;}
    }
    return this.wristPose.matrix;
  }
  pose(f, commanded, center, x,y,z,amount) {
    readCommand(this.temp,commanded).sub(center);
    const local=this.localPads[f].set(this.temp.dot(x),this.temp.dot(y),this.temp.dot(z));
    this.temp.set(commanded.ax,commanded.ay,commanded.az);
    this.inward.set(this.temp.dot(x),this.temp.dot(y),this.temp.dot(z));
    this.fit(f,local,this.inward,amount,true);
  }
}

export class HandView {
  constructor(camera) {
    this.camera = camera;
    this.solvedPads = null; this.activeMesh=null;
    this.group = new THREE.Group();
    this.group.name = 'Examination glove'; this.group.visible = false;
    const material = new THREE.MeshPhysicalMaterial({
      roughness: .5, ior: 1.46, specularIntensity: .86,
    });
    // Fine folds are attached to the donor knuckles; their normals follow the
    // deforming surface and fade below a pixel instead of sparkling at a distance.
    material.onBeforeCompile = s=>{
      s.uniforms.gloveDye={value:new THREE.Color('#7299af')}; s.uniforms.sleeveDye={value:new THREE.Color('#acbfba')};
      s.vertexShader=s.vertexShader.replace('#include <common>','#include <common>\nattribute vec2 aCrease; attribute float aSleeve; varying vec2 vCrease; varying float vSleeve;')
        .replace('#include <begin_vertex>','#include <begin_vertex>\nvCrease=aCrease; vSleeve=aSleeve;');
      s.fragmentShader=s.fragmentShader.replace('#include <common>','#include <common>\nvarying vec2 vCrease; varying float vSleeve; uniform vec3 gloveDye,sleeveDye;')
        .replace('#include <color_fragment>',`#include <color_fragment>
          float textile=smoothstep(.072,.073,vSleeve);
          float hem=(vSleeve-.0745)/.0012, edge=exp(-hem*hem);
          diffuseColor.rgb *= mix(gloveDye,sleeveDye,textile)*(1.0-.12*edge);`)
        .replace('#include <roughnessmap_fragment>','#include <roughnessmap_fragment>\nroughnessFactor=mix(roughnessFactor,.78,textile);')
        .replace('#include <normal_fragment_maps>',`#include <normal_fragment_maps>
          float wave=sin(vCrease.x*1040.0);
          float h=-0.00012*vCrease.y*exp(-5.0*wave*wave)*(1.0-smoothstep(.00065,.0017,fwidth(vCrease.x))) + .0007*edge;
          vec3 Sx=dFdx(-vViewPosition), Sy=dFdy(-vViewPosition), R1=cross(Sy,normal), R2=cross(normal,Sx);
          float det=dot(Sx,R1);
          normal=normalize(max(abs(det),1e-14)*normal-sign(det)*(dFdx(h)*R1+dFdy(h)*R2));`);
    };
    const depthMaterial=new THREE.MeshBasicMaterial({transparent:true,colorWrite:false});
    this.rig=new MrtkHand(material,depthMaterial);
    this.full=new WholeGrasp(this.rig);
    this.hand=this.rig.mesh; this.depth=this.rig.depth;
    this.group.add(this.hand);
    this.localFrame=new THREE.Matrix4(); this.frame=new THREE.Matrix4();
    this.rollY=vec(); this.rollZ=vec(); this.pinchPads=[vec(),vec()];
    this.pinchCenter=vec(); this.localX=vec(); this.localY=vec(); this.localZ=vec();
    this.x = new THREE.Vector3(); this.y = new THREE.Vector3(); this.z = new THREE.Vector3();
    this.basis = new THREE.Matrix4(); this.view = new THREE.Vector3(); this.center = new THREE.Vector3();
  }
  // cover: world positions of a garment worn over the tissue (the glove contact pushes it too), or null.
  update(squeeze, inspection = false, tissue, cover = null) {
    this.group.visible = Boolean(squeeze);
    if (!squeeze) { this.grip = null; this.solvedPads = null; this.activeMesh=null; return; }
    const material = this.hand.material;
    if (material.transparent !== inspection) {
      material.transparent = inspection;
      material.opacity = inspection ? .27 : 1;
      material.depthWrite = !inspection;
      material.depthFunc = inspection ? THREE.EqualDepth : THREE.LessEqualDepth;
      material.needsUpdate = true;
    }
    if (squeeze.wholeHand) {
      this.hand.name='Whole-hand glove';
      this.activeMesh=this.hand;this.depth.visible=inspection; this.grip=null;
      const palm = squeeze.contacts[5], center=readCommand(this.center,palm);
      this.z.set(palm.ax,palm.ay,palm.az).lerp(this.view.copy(squeeze.normal).negate(),.55).normalize();
      this.y.copy(squeeze.tangent).projectOnPlane(this.z).normalize();
      this.x.crossVectors(this.y,this.z).normalize();
      const mirror = this.x.dot(squeeze.bitangent)<0 ? -1 : 1;
      if (mirror < 0) this.x.negate();
      this.basis.makeBasis(this.x,this.y,this.z).multiply(this.full.wrist(squeeze,center,this.x,this.y,this.z,this.camera));
      this.x.setFromMatrixColumn(this.basis,0); this.y.setFromMatrixColumn(this.basis,1); this.z.setFromMatrixColumn(this.basis,2);
      this.frame.copy(this.basis).setPosition(center).multiply(this.rig.fromNative);
      for (let f=0; f<5; f++) this.full.pose(f,squeeze.contacts[f],center,this.x,this.y,this.z,squeeze.amount || 0);
      this.rig.applyGrasp();
      // Seat the actual palm surface ring, including its changing metacarpal weights.
      this.view.copy(this.rig.pads[5]).applyMatrix4(this.frame).negate().add(center);
      this.frame.elements[12]+=this.view.x;this.frame.elements[13]+=this.view.y;this.frame.elements[14]+=this.view.z;
      this.frame.decompose(this.group.position,this.group.quaternion,this.group.scale);
      for(let f=0;f<6;f++)this.full.solvedPads[f].copy(this.rig.pads[f]).applyMatrix4(this.frame);
      this.solvedPads=this.full.solvedPads;
      this.group.parent?.updateWorldMatrix(true,false);
      this.group.updateMatrixWorld(true); this.full.mesh.skeleton.update();
      return;
    }
    this.hand.name='MRTK pinch hand';this.depth.visible=inspection;
    this.activeMesh=this.hand;
    this.posePinch(squeeze,tissue,cover);
    this.group.parent?.updateWorldMatrix(true,false);this.group.updateMatrixWorld(true);
    this.hand.skeleton.update();
  }

  posePinch(squeeze,tissue,cover) {
    const [thumb,index]=squeeze.contacts;
    readCommand(this.center,thumb);readCommand(this.view,index);
    const gap=this.x.subVectors(this.view,this.center).length();
    if(gap<1e-6){this.group.visible=false;return;}
    this.x.multiplyScalar(1/gap);
    this.center.add(this.view).multiplyScalar(.5);
    this.y.crossVectors(squeeze.normal,this.x).normalize();
    this.z.crossVectors(this.x,this.y);
    const rig=this.rig; rig.poseGap(gap);
    const [a,b]=rig.pads;
    this.pinchCenter.addVectors(a,b).multiplyScalar(.5);
    this.localX.subVectors(b,a).normalize();
    this.localZ.copy(rig.forearm).sub(this.pinchCenter).projectOnPlane(this.localX).normalize();
    this.localY.crossVectors(this.localZ,this.localX);
    this.localFrame.makeBasis(this.localX,this.localY,this.localZ).transpose();
    if(this.grip!==squeeze) {
      this.grip=squeeze;
      this.choosePinchApproach(squeeze,tissue,gap,cover);
    }
    this.pinchFrame(this.pinchRoll,this.pinchSide);
    this.view.copy(this.pinchCenter).applyMatrix4(this.frame).negate().add(this.center);
    this.frame.setPosition(this.view).decompose(this.group.position,this.group.quaternion,this.group.scale);
    this.pinchPads[0].copy(a).applyMatrix4(this.frame); this.pinchPads[1].copy(b).applyMatrix4(this.frame);
    this.solvedPads=this.pinchPads;
  }

  pinchFrame(angle,side) {
    const c=Math.cos(angle),s=Math.sin(angle);
    const y=this.rollY,z=this.rollZ;
    y.copy(this.y).multiplyScalar(c).addScaledVector(this.z,-s).multiplyScalar(side);
    z.copy(this.z).multiplyScalar(c).addScaledVector(this.y,s);
    this.frame.makeBasis(this.x,y,z).multiply(this.localFrame);
  }

  // Inspect the original animation at the requested closure. Project the camera
  // ray into the pad-to-pad frame so every wrist roll uses the same posed triangles.
  pinchWindow(squeeze, amount) {
    const [a,b]=squeeze.contacts.map(p=>vec().set(p.x0,p.y0,p.z0)
      .addScaledVector(squeeze.tangent,-p.sign*squeeze.travel*amount)
      .addScaledVector(vec().set(p.ax,p.ay,p.az),squeeze.indent*amount));
    const x=vec().subVectors(b,a).normalize(),y=vec().crossVectors(squeeze.normal,x).normalize(),z=vec().crossVectors(x,y);
    const centre=vec().addVectors(a,b).multiplyScalar(.5),sight=vec().subVectors(this.camera.position,centre).normalize();
    const rig=this.rig;rig.poseGap(a.distanceTo(b));
    const [thumb,index]=rig.pads,mid=vec().addVectors(thumb,index).multiplyScalar(.5);
    const u=vec().subVectors(index,thumb).normalize(),w=vec().subVectors(rig.forearm,mid).projectOnPlane(u).normalize();
    const basis=new THREE.Matrix4().makeBasis(u,vec().crossVectors(w,u),w).transpose();
    const points=Array.from({length:rig.mesh.geometry.attributes.position.count},(_,i)=>rig.skinPoint(i,vec()).sub(mid).applyMatrix4(basis));
    return {points,view:vec().set(sight.dot(x),sight.dot(y),sight.dot(z))};
  }

  choosePinchApproach(squeeze,tissue,gap,cover) {
    const cameraDir=vec().subVectors(this.camera?.position??this.center,this.center).normalize();
    // Choose a roll once. The unused digits and the wrist must clear the local
    // chest contour as well as leave the working pads visible from the camera.
    // Near the cleavage that contour includes the other breast: a hand posed
    // into it would shove that breast aside when contact is resolved.
    const rig=this.rig, samples=[];
    const count=rig.mesh.geometry.attributes.position.count;
    // [point, clearance, away from the working fingertips (the rest of the hand, which holds nothing)]
    for(let i=0;i<count;i+=13){const p=rig.skinPoint(i,vec());samples.push([p,.0015,Math.min(p.distanceTo(rig.pads[0]),p.distanceTo(rig.pads[1]))>HOLDING]);}
    // heights: the tissue's outer surface along the grip normal per cell; worn: the same with the garment on it
    // (the cups and the gore between them stand off the skin), which the glove contact pushes as well.
    const cell=.009, heights=new Map(), worn=new Map(), local=vec();
    const raise=(map,P,o)=>{
      local.fromArray(P,o).sub(this.center);
      const ix=Math.floor(local.dot(this.x)/cell), iy=Math.floor(local.dot(this.y)/cell), k=ix+256*iy;
      map.set(k,Math.max(map.get(k)??-Infinity,local.dot(this.z)));
    };
    if(tissue) for(const side of [1,-1]) for(const i of tissue.lists[side]) { raise(heights,tissue.pos,3*i); raise(worn,tissue.pos,3*i); }
    if(cover) for(let o=0;o<cover.length;o+=3) raise(worn,cover,o);
    const v=vec(),wrist=vec(),screen=vec(),axis=vec();
    const candidates=[];
    for(const side of [-1,1])for(const roll of [-1.4,-1.2,-1,-.76,-.5,-.2,.2,.5,.76,1,1.2,1.4]){
      this.pinchFrame(roll,side);
      let cost=0,sunk=0;
      for(const [point,r,away] of samples) {
        v.copy(point).sub(this.pinchCenter).applyMatrix4(this.frame);
        const depth=v.dot(cameraDir), off=screen.copy(v).addScaledVector(cameraDir,-depth).length();
        if(depth>.016)cost+=Math.max(0,.023-off)**2*4;
        const ix=Math.floor(v.dot(this.x)/cell),iy=Math.floor(v.dot(this.y)/cell);
        const k=ix+256*iy, inside=(heights.get(k)??-Infinity)-v.dot(this.z)+r;
        cost+=25*Math.max(0,inside)**2;
        // the working fingertips rest on the cloth by design; any other part of the hand only shoves it
        sunk=Math.max(sunk,inside,away?(worn.get(k)??-Infinity)-v.dot(this.z)+r:0);
      }
      for(let f=0;f<2;f++) {
        axis.subVectors(rig.pads[f],rig.distal[f]).transformDirection(this.frame);
        cost+=.002*Math.max(0,Math.abs(axis.dot(cameraDir))-.6)**2;
      }
      wrist.copy(rig.forearm).sub(this.pinchCenter).applyMatrix4(this.frame);
      cost+=.17*Math.max(0,wrist.y+.035)**2;
      candidates.push({cost,roll,side,sunk});
    }
    candidates.sort((a,b)=>a.cost-b.cost);
    // A clear view of the pads must not be bought with a hand sunk into the chest: on a narrow chest every
    // pose that shows a pinch at the cleavage lies in the other breast or the cups, and resolving that contact
    // shoves them aside (the cup peels off). Only the poses that stay out (or sink least) compete for the view.
    const shallowest=Math.min(...candidates.map(c=>c.sunk)), eligible=candidates.filter(c=>c.sunk<=shallowest+SUNK);
    let winner=eligible[0];
    if(this.camera) {
      const windows=[0,.5,.8,1].map(amount=>this.pinchWindow(squeeze,amount));
      rig.poseGap(gap);
      const index=rig.mesh.geometry.index.array,ray=new THREE.Ray(),hit=vec();
      const graze=.35*Math.min(squeeze.contacts[0].r,squeeze.contacts[1].r);
      let least=Infinity;
      for(const candidate of eligible){
        const {roll,side}=candidate,c=Math.cos(roll),s=Math.sin(roll);
        let obstruction=0;
        for(const {points,view} of windows) {
          ray.direction.set(view.x,side*(view.y*c-view.z*s),view.z*c+view.y*s);
          for(let k=0;k<index.length;k+=3){
            if(ray.intersectTriangle(points[index[k]],points[index[k+1]],points[index[k+2]],false,hit))
              obstruction=Math.max(obstruction,hit.dot(ray.direction));
          }
          if(obstruction>=least)break;
        }
        if(obstruction<least){winner=candidate;least=obstruction;}
        if(least<=graze)break;
      }
    }
    this.pinchRoll=winner.roll;this.pinchSide=winner.side;
  }
}
