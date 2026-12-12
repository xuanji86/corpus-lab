// Optional head of the dressed form. Its neck follows the same 44 points as the torso's cap.
// Keeping this outside body.json leaves the body, fit, picking and simulation meshes unchanged.
import * as THREE from 'three';
import { catmullClark, applyRows } from './subdiv.js';
import { accumulateNormals, smooth } from './human.js';

const vec = (a, i=0) => new THREE.Vector3().fromArray(a,3*i);
const metres = x => x * .00001;
const TAU = Math.PI*2;
function part(parent, name, geometry, material) {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = name;
  mesh.castShadow = mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

// A UV split is only for drawing. Normals are summed on the unsplit face mesh.
function faceMesh(data, parent, skin) {
  const coarse = new Float32Array(data.styles.standard.xyz.length);
  const fine = catmullClark(coarse.length/3, data.faces, data.uv.map(f=>f.map(q=>q.map(metres))));
  const table = new Map(), src=[], uv=[], index=[];
  fine.faces.forEach(([a,b,c,d],k) => {
    const quad = [a,b,c,d].map((v,j) => {
      const t=fine.uvs[k][j], key=v+'/'+t;
      if (!table.has(key)) { table.set(key,src.length); src.push(v); uv.push(...t); }
      return table.get(key);
    });
    index.push(quad[0],quad[1],quad[2],quad[0],quad[2],quad[3]);
  });
  const g = new THREE.BufferGeometry();
  g.setIndex(index);
  g.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));
  for (const [name,stride] of Object.entries({position:3,normal:3,aRest:3,aZone:4,aSole:2,aMask:2,aFlush:1,aStrain:1,aStudio:3,aCollar:3}))
    g.setAttribute(name,new THREE.BufferAttribute(new Float32Array(stride*src.length),stride));
  const eyelid=new THREE.BufferAttribute(new Float32Array(3*src.length),3), travel=eyelid.clone();
  g.morphTargetsRelative=true; g.morphAttributes.position=[eyelid,travel];
  const mat = new THREE.MeshPhysicalMaterial({map:skin.map,normalMap:skin.normalMap,normalScale:skin.normalScale,
    ior:skin.ior,roughness:skin.roughness,specularIntensity:skin.specularIntensity,shadowSide:skin.shadowSide});
  mat.defines.HEAD_FORM=1;
  const closed = {value:0}, smile = {value:0}, lift = {value:0};
  mat.onBeforeCompile = function(shader,renderer){
    skin.onBeforeCompile.call(this,shader,renderer);
    shader.uniforms.uClosed=closed;shader.uniforms.uSmile=smile;shader.uniforms.uLid=lift;
    shader.vertexShader='attribute vec3 aCollar; varying vec3 vCollar;\n'+shader.vertexShader.replace('#include <skinning_vertex>', 'vCollar=aCollar; vRest.y=transformed.y;\n#include <skinning_vertex>');
    shader.fragmentShader='uniform float uClosed, uSmile, uLid; varying vec3 vCollar;\n'+shader.fragmentShader.replace('#include <map_fragment>',`#include <map_fragment>
      #ifdef USE_MAP
        float border=1.-smoothstep(.008,.025,length(fwidth(vCollar.xy)));
        if(vCollar.z > 0. && border>0.) diffuseColor.rgb=mix(diffuseColor.rgb,textureLod(map,vCollar.xy,1.).rgb,vCollar.z*border);
      #endif`).replace('#include <roughnessmap_fragment>',`
      // The two brows taper outward. The lash line follows the upper lid down when it closes.
      float faceOil=0.;
      float x=abs(vRest.x), y=vRest.y, front=smoothstep(.060,.084,vRest.z);
      if ( front>0. && y>.086 && y<.14 ) {
        float t=clamp((x-.010)/.043,0.,1.);
        float arc=.118+.0059*sin(3.32*t-.32)-.001*t+.0006*sign(vRest.x)*sin(3.14*t)+uSmile*.0012*t;
        float yy=y-arc, w=.0028*(1.-.7*t)+.0006;
        float strand=.5+.32*cos(x*10900.-yy*(2800.+13500.*t)+12.*skinN3.g);
        float brow=(1.-smoothstep(w*.1,w+.0013,abs(yy+.0005*(skinN3.g-.5))))*smoothstep(0.,.15,t)*(1.-smoothstep(.64,1.,t));
        float u=(x-.0295)/.014, corners=1.-smoothstep(.80,1.12,abs(u));
        float line=mix(.1074-.0039*u*u+.00065*u,.1005+.002*u*u,uClosed)+uLid*corners;
        float lid=(1.-smoothstep(.00024,.00148,abs(y-line)))*corners;
        float lash=(1.-smoothstep(.0004,.003,abs(y-line-.0008)))*smoothstep(.12,.74,u)*(1.-smoothstep(.94,1.2,u));
        float crease=(1.-smoothstep(.00025,.0012,abs(y-line-.0036)))*corners*(1.-uClosed);
        diffuseColor.rgb*=1.-front*max(brow*(.79+.10*skinNear*(strand-.5)),max(.84*lid+.12*crease,.75*lash*strand));
        float tear=(1.-smoothstep(.00024,.00091,abs(y-.099-.0036*u*u-.22*uLid)))*corners*(1.-uClosed);
        faceOil+=.17*tear;
      }
      if (front>0.) {
        vec2 cheek=(vec2(x,y)-vec2(.038,.077))/vec2(.026,.021);
        float blush=front*exp(-dot(cheek,cheek));
        diffuseColor.rgb*=1.+blush*vec3(.065,-.079,-.046)*(.85+.6*uSmile);
        float lip=(1.-smoothstep(.019,.026,x))*(1.-smoothstep(.004,.009,abs(y-.044-.003*uSmile*x/.026)));
        float lipTexture=.5+.5*cos(x*7900.+4.*skinN3.r);
        diffuseColor.rgb*=1.+front*lip*vec3(.067,-.043,-.016);
        faceOil+=front*(lip*(.084+.026*skinNear*lipTexture)+.045*exp(-x*x/.0001));
      }
      #include <roughnessmap_fragment>`).replace('#include <lights_physical_fragment>','roughnessFactor-=faceOil;\n#include <lights_physical_fragment>');
  };
  // The neck ring remains pinned. From the jaw up the face, hair and eyes turn
  // together. Only the two bone transforms change when the view moves.
  const neck=new THREE.Bone(), skull=new THREE.Bone();
  const face=new THREE.SkinnedMesh(g,mat);
  face.name='Head'; face.castShadow=face.receiveShadow=true; face.frustumCulled=false;
  parent.add(face); face.add(neck); neck.add(skull);
  face.bind(new THREE.Skeleton([neck,skull]));
  g.setAttribute('skinIndex',new THREE.Uint16BufferAttribute(new Uint16Array(src.length*4),4));
  g.setAttribute('skinWeight',new THREE.Float32BufferAttribute(new Float32Array(src.length*4),4));
  face.onBeforeRender=()=>{if(mat.map!==skin.map){mat.map=skin.map;mat.needsUpdate=true;}};
  const P=new Float32Array(3*fine.n), N=new Float32Array(P.length), all=Uint32Array.from({length:fine.n},(_,i)=>i);
  const dst=g.attributes, socket=new THREE.Vector3(), rim=new Float32Array(P.length);
  const tangent=new THREE.Vector3(), ns=new Float32Array(P.length);
  function draw(collar) {
    applyRows(fine,coarse,P);
    rim.fill(0);
    // The cap bevel curls inward. Fit the neck to the vertical skin below it, extend
    // that tangent across the join and blend both the shading frame and texture island.
    for(let i=0;i<P.length;i+=3) {
      const x=P[i],y=P[i+1],z=P[i+2],h=y+.25*z;
      if(h>.025 || z>.055)continue;
      const angle=64*Math.atan2(x,z)/TAU+64, base=Math.floor(angle), f=angle-base;
      const a=collar[base%64], b=collar[(base+1)%64];
      if(!a.count)continue;
      // Interpolate along the circumference. Blending positions across the bevel itself
      // leaves a crease; blending UVs through a cut drags another part of the atlas in.
      const n=tangent.lerpVectors(a.normal,b.normal,b.count?f:0).normalize();
      n.toArray(ns,i);
      const w=1-smooth(-.004,.023,h);
      const gap=x*n.x+y*n.y+z*n.z-socket.lerpVectors(a.point,b.point,b.count?f:0).dot(n);
      const sink=.00115*(2*smooth(-.015,-.006,h)-1);
      const delta=w*(sink-gap)/Math.max(.02,n.x*x+n.z*z);
      P[i]+=x*delta;P[i+2]+=z*delta;
      const blend=b.count&&a.uv.distanceToSquared(b.uv)<.001?f:0;
      rim[i]=a.uv.x+(b.uv.x-a.uv.x)*blend;rim[i+1]=a.uv.y+(b.uv.y-a.uv.y)*blend;rim[i+2]=w;
    }
    accumulateNormals(fine.faces,null,P,N,all);
    for (let i=0;i<src.length;i++) {
      const o=3*src[i];
      dst.position.setXYZ(i,P[o],P[o+1],P[o+2]);
      const normal=socket.fromArray(N,o);
      if(rim[o+2])normal.lerp(tangent.fromArray(ns,o),rim[o+2]).normalize();
      dst.normal.setXYZ(i,normal.x,normal.y,normal.z);
      dst.aZone.setY(i,rim[o+2]*smooth(-.2,.5,normal.z));
      dst.aCollar.setXYZ(i,rim[o],rim[o+1],rim[o+2]);
      const w=smooth(.004,.052,P[o+1]+.25*P[o+2]);
      dst.skinIndex.setXYZW(i,0,1,0,0);
      dst.skinWeight.setXYZW(i,1-w,w,0,0);
    }
    dst.aZone.needsUpdate=dst.aCollar.needsUpdate=dst.position.needsUpdate=dst.normal.needsUpdate=dst.skinIndex.needsUpdate=dst.skinWeight.needsUpdate=true;
    g.computeBoundingSphere();
  }
  function shape(style,expression) {
    const {xyz,lip,eye}=style;
    smile.value=Number(expression==='smile');
    for(let i=0;i<coarse.length;i++) coarse[i]=metres(xyz[i]);
    for(let i=0;i<coarse.length;i+=3) {
      const x=coarse[i], y=coarse[i+1], z=coarse[i+2];
      if (expression==='smile') {
        const dx=Math.abs(x)-metres(lip[0]), dy=y-metres(lip[1]), dz=z-metres(lip[2]);
        const corner=Math.exp(-(dx*dx/.00048+dy*dy/.00043+dz*dz/.0011));
        const cheek=Math.exp(-((dx-.011)**2/.00046+(dy-.033)**2/.00034+(dz+.006)**2/.00053));
        coarse[i]+=.0031*Math.sign(x)*corner;
        coarse[i+1]+=(x>0?.0054:.0051)*corner+.0024*cheek;
        coarse[i+2]+=.0012*cheek-.001*corner;
      }
      // The relaxed lid overlaps the iris. The cheek presses up against the lower lid in a smile.
      const dy=y-metres(eye[1]), u=(Math.abs(x)-metres(eye[0])-.001)/.015;
      const eyeBand=(1-smooth(.5,1,Math.abs(u)))*(1-smooth(.005,.013,Math.abs(dy)))*smooth(.004,.011,z-metres(eye[2]));
      coarse[i+1]-=eyeBand*(dy>0?.00065:-(expression==='smile'?.0008:.00012))*smooth(0,.003,Math.abs(dy));
    }
  }
  function lids(amount,pitch) {
    closed.value=face.morphTargetInfluences[0]=amount;
    lift.value=face.morphTargetInfluences[1]=-(1-amount)*.006*Math.sin(pitch);
  }
  function rest(eye) {
    dst.aRest.array.set(dst.position.array); dst.aRest.needsUpdate=true;
    for(let i=0;i<src.length;i++) {
      const o=3*src[i], u=(Math.abs(P[o])-metres(eye[0])-.002)/.016, dy=P[o+1]-metres(eye[1])+.003;
      const lid=(1-smooth(.75,1.2,Math.abs(u)))*(1-smooth(.01,.023,Math.abs(dy)))*smooth(.001,.009,P[o+2]-metres(eye[2]));
      eyelid.setY(i,-lid*(dy-.002*u*u));
      // Follow the moving cornea around the globe. Lower lids travel less.
      const amount=lid*(.22+.78*smooth(-.001,.005,dy));
      travel.setXYZ(i,0,amount,-amount*(dy-.003)/.0157);
    }
    eyelid.needsUpdate=travel.needsUpdate=true;
  }
  return { skull, coarse, shape, draw, rest, lids, closed, lift };
}

// An iris wraps around the front (+z) of each globe. Tiny radial fibres stay in the mipmapped texture.
function eyes({skull:parent,closed,lift}) {
  const canvas=document.createElement('canvas');canvas.width=1024;canvas.height=512;
  const ctx=canvas.getContext('2d'), cx=256, cy=256;
  ctx.fillStyle='#d5cfc6';ctx.fillRect(0,0,1024,512);
  const iris=ctx.createRadialGradient(cx,cy,18,cx,cy,66);
  for (const [u,c] of [[0,'#25180e'],[.27,'#765231'],[.67,'#573c27'],[.84,'#302117'],[.92,'#1b1715'],[1,'#beb6a9']])iris.addColorStop(u,c);
  function disc(x,y,r,c){ctx.fillStyle=c;ctx.beginPath();ctx.arc(x,y,r,0,TAU);ctx.fill();}
  disc(cx,cy,66,iris);
  for(let i=0;i<310;i++) {
    const a=i*2.4,c=Math.cos(a),s=Math.sin(a);
    ctx.strokeStyle=i%2?'#150d075a':'#c69b622e';
    const length=47+9*Math.sin(i*1.47);
    ctx.beginPath();ctx.moveTo(cx+17*c,cy+17*s);ctx.quadraticCurveTo(cx+35*c+2*s,cy+35*s-2*c,cx+length*c,cy+length*s);ctx.stroke();
  }
  disc(cx,cy,23,'#100d0b');
  const map=new THREE.CanvasTexture(canvas);map.colorSpace=THREE.SRGBColorSpace;
  const globe=new THREE.SphereGeometry(.0157,64,36);
  return [-1,1].map(()=>{
    const mat=new THREE.MeshPhysicalMaterial({map,roughness:.18,clearcoat:.68,clearcoatRoughness:.095});
    const eye=part(parent,'Eye',globe,mat);
    // One texel of the studio shadow map would mark a conspicuous square in the sclera.
    eye.receiveShadow=false;
    // Contact shadow from the upper lid stays with the socket while the globe turns.
    mat.onBeforeCompile=shader=>{
      shader.uniforms.uEyeFrame={value:eye.matrix};
      shader.uniforms.uClosed=closed;shader.uniforms.uLid=lift;
      shader.vertexShader='uniform mat4 uEyeFrame; varying vec3 vSocket;\n'+shader.vertexShader.replace('#include <begin_vertex>','#include <begin_vertex>\nvSocket = mat3(uEyeFrame)*position;');
      shader.fragmentShader='varying vec3 vSocket; uniform float uClosed,uLid;\n'+shader.fragmentShader.replace('#include <map_fragment>',`#include <map_fragment>
        float corner=abs(vSocket.x)/.014;
        float top=smoothstep(-.002,.005,vSocket.y+.0032*corner*corner-uLid+.0069*uClosed);
        float bottom=1.-smoothstep(-.005,-.003,vSocket.y-.003*corner*corner-.22*uLid);
        diffuseColor.rgb*=1.-.56*top-.22*bottom;
        diffuseColor.rgb*=mix(vec3(1.), vec3(.78,.52,.50),smoothstep(.52,1.,corner));
      `);
    };
    return eye;
  });
}

// The lower locks follow the moving shoulder surface, including the part of
// an arm drag before release. Level 1 corners retain their indices in the
// drawn mesh. Bin their triangles in the horizontal plane once per movement.
function shoulderSurface(H,skin) {
  const {start,list}=H.v3r, cap=H.armRig().caps[0].ci, P=H.standard.base1;
  const triangles=[], cells=new Map(), ray=new THREE.Ray(), point=new THREE.Vector3();
  const a=new THREE.Vector3(),b=a.clone(),c=a.clone();
  ray.direction.set(0,-1,0);
  for(const face of H.faces1) {
    if(!face.some(i=>P[3*i+1]>P[3*cap+1]-.14 && Math.abs(P[3*i])<.16))continue;
    for(let i=2;i<face.length;i++)triangles.push(list[start[face[0]]],list[start[face[i-1]]],list[start[face[i]]]);
  }
  const cell=x=>Math.floor(64*x);
  // The torso buffer also changes when a leg moves. Reuse the grid and
  // let the hair sleep whenever the shoulder vertices themselves are still.
  const sample=Uint32Array.from(new Set(triangles)), last=new Float32Array(sample.length*3);
  function update(){
    const p=skin.array;
    let changed=false;
    for(let i=0;i<sample.length;i++) {
      const j=3*sample[i], k=3*i;
      if(p[j]===last[k] && p[j+1]===last[k+1] && p[j+2]===last[k+2])continue;
      last[k]=p[j]; last[k+1]=p[j+1]; last[k+2]=p[j+2];changed=true;
    }
    if(!changed)return false;
    for(const ids of cells.values())ids.length=0;
    for(let i=0;i<triangles.length;i+=3) {
      a.fromBufferAttribute(skin,triangles[i]);b.fromBufferAttribute(skin,triangles[i+1]);c.fromBufferAttribute(skin,triangles[i+2]);
      const maxX=cell(Math.max(a.x,b.x,c.x)), maxZ=cell(Math.max(a.z,b.z,c.z));
      for(let x=cell(Math.min(a.x,b.x,c.x));x<=maxX;x++)for(let z=cell(Math.min(a.z,b.z,c.z));z<=maxZ;z++){
        const id=128*x+z;
        let ids=cells.get(id);if(!ids)cells.set(id,ids=[]);
        ids.push(i);
      }
    }
    return true;
  }
  function height(x,z) {
    ray.origin.set(x,skin.getY(list[start[cap]])+.12,z);
    let y=-Infinity;
    const ids=cells.get(128*cell(x)+cell(z));
    if(ids)for(const i of ids) {
      a.fromBufferAttribute(skin,triangles[i]);b.fromBufferAttribute(skin,triangles[i+1]);c.fromBufferAttribute(skin,triangles[i+2]);
      if(ray.intersectTriangle(a,b,c,false,point))y=Math.max(y,point.y);
    }
    return y;
  }
  return {update,height};
}

// Hair is drawn in overlapping, tapered locks. A separate thin ribbon at the edge of
// each lock breaks up the hairline. The lower rows follow one sprung tip per lock.
function hairstyle(type,H,skin) {
  const group=new THREE.Group();
  if(type==='none')return {group,step:()=>false};
  const bob=type==='bob', bun=type==='bun', n=132, rows=23;
  const shoulder=bob && shoulderSurface(H,skin);
  const points=[], colors=[], indices=[], uv=[], locks=[], sway=[];
  const noise=i=>.5+.5*Math.sin(239.17*i+4.7*Math.sin(i*12.23));
  for(let k=0;k<n;k++){
    const a=TAU*(k+.14*noise(k))/n, back=.5-.5*Math.cos(a);
    const temple=smooth(.105,.31,back), curtain=bob?temple:0;
    const lockStart=points.length/3;
    let tip;
    const ends=[];
    for(let strand=0;strand<3;strand++){
      const first=points.length/3, cols=strand===0?4:1;
      const tone=(.58+.85*noise(6*k+53*strand))*(bun?.9:1);
      // Evaluate the fringe along each column of the ribbon. A single
      // length for an entire lock leaves steps where it meets the temple.
      const profile=Array.from({length:cols+1},(_,i)=>{
        const phi=a+(strand?.028*Math.sin(k+strand):.042*(2*i/cols-1));
        const b=.5-.5*Math.cos(phi), side=smooth(.105,.31,b);
        const ear=Math.exp(-((b-.52)**2)/.020);
        const end=(bun?.99:1.15)+.064*Math.cos(4*phi+.6)+.08*Math.sin(phi+.3)+side*(.43+.74*b)-(bob?0:.51*ear);
        const length=(bob?.132:.006)*side+(.004+.016*side)*(noise(k+61)-.35);
        return {end:bob?Math.min(end,1.56):end,length};
      });
      for(let j=0;j<=rows;j++){
        const u=j/rows, t=smooth(.65,1,u), w=smooth(bob?.44:.60,1,u);
        const wave=.068*Math.sin(5*u+3*a)+.022*Math.sin(8*u+13*a)+.058*Math.sin(9*a+u*4)*t;
        const lock=a+.71*(1-u)*Math.cos(a-.38)+wave-(1-temple)*(bun?.085:.14)*smooth(.38,1,u);
        const loose=strand?.001+.001*noise(k*2+strand):0;
        for(let i=0;i<=cols;i++){
          const q=2*i/cols-1;
          const taper=1-.45*smooth(.87+.06*noise(k),1,u);
          const lat=strand ? (.048*q+(strand===1?-.47:.59)*Math.sin(u*4+k)) : q*taper;
          const flow=lock+(.069+.014*noise(k))*lat;
          const {end,length}=profile[i], angle=end*u;
          const ridge=(strand?.0008-.004*(1-t):.0007*(1-q*q))+.0023*noise(k)+loose*Math.sin(u*Math.PI);
          const extra=(bun?.005:.008)+ridge-.009*t*(1-temple);
          const swing=curtain*smooth(.57,1,u);
          const tuck=bob?0:t*.008*temple;
          const x=(.074+extra+.005*swing-tuck)*Math.sin(angle)*Math.sin(flow)+.009*(1-u)**2;
          const z=.010+(.097+extra-1.7*tuck)*Math.sin(angle)*Math.cos(flow)-swing*.012+.017*Math.cos(a)*(1-u)**3;
          const y=.114+(.096+extra)*Math.cos(angle)-length*t
            -(strand?.006*noise(k+strand)*t:0)-.0055*Math.cos(4*a)*swing;
          points.push(x,y,z);
          const value=tone*(strand?1.34:1-.21*q*q);
          colors.push(.076*value,.032*value,.019*value);
          uv.push(((k%8)+.5+(strand?.025:.488)*q)/8,u-.68*u*(1-u));
          sway.push(w*w);
          if(bob && j===rows && y<.055)ends.push(points.length-3);
          if(j<rows&&i<cols) {
            const p=first+j*(cols+1)+i,r=p+cols+1;
            indices.push(p,r,p+1,p+1,r,r+1);
          }
          if(!strand && i===2 && j===rows)tip=new THREE.Vector3(x,y,z);
        }
      }
    }
    const free=(bun?.06:.14)+.24*temple+.62*curtain;
    locks.push({first:lockStart,end:points.length/3,tip,ends,free,spring:460+190*noise(k)+800*(1-free),
      drift:new THREE.Vector3(),
      velocity:new THREE.Vector3(),position:new THREE.Vector3(),offset:new THREE.Vector3()});
  }
  // The underlayer sits below the locks. Sharing the same vertices here causes depth
  // aliasing when looking across the crown in the rim light.
  const base=points.length/3;
  for(let k=0;k<n;k++){
    for(let j=0;j<rows-2;j++) {
      const p=3*(locks[k].first+5*j+2);
      points.push(.975*points[p],.114+.975*(points[p+1]-.114),.01+.975*(points[p+2]-.01));
      colors.push(.037,.016,.01); uv.push(k/n,.2+.35*j/rows);
      if(j<rows-3) {
        const a=base+k*(rows-2)+j, b=base+(k+1)%n*(rows-2)+j;
        indices.push(a,a+1,b,b,a+1,b+1);
      }
    }
  }
  const geo=new THREE.BufferGeometry();geo.setAttribute('position',new THREE.Float32BufferAttribute(points,3));
  geo.setAttribute('color',new THREE.Float32BufferAttribute(colors,3));geo.setIndex(indices);geo.computeVertexNormals();
  geo.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));
  // Eight different swatches of combed fibres. The root remains opaque; the
  // alpha-to-coverage edge lets each fibre taper off along its own curve.
  const canvas=document.createElement('canvas');canvas.width=1024;canvas.height=512;
  const ctx=canvas.getContext('2d');
  for(let k=0;k<8;k++){
    const x=k*128;
    const base=ctx.createLinearGradient(x,12,x,108);
    base.addColorStop(0,'#724f3300');base.addColorStop(1,'#90796a');
    ctx.fillStyle=base;ctx.fillRect(x,0,128,512);
    for(let i=0;i<169;i++){
      const r=i+k*169,s=x+1+126*noise(r),light=Math.round(83+170*noise(2*r+11));
      const tip=6+48*noise(r+33)+.78*Math.abs(s-x-64);
      ctx.strokeStyle='rgb('+light+','+light+','+light+')';ctx.lineWidth=.62+.8*noise(r+80);
      ctx.beginPath();ctx.moveTo(s,512);ctx.bezierCurveTo(s-6,310,s+10,95,s+3*Math.sin(r),tip);ctx.stroke();
    }
  }
  // Fade subpixel ends before the mipmaps are built, so a strand that
  // covers a fraction of a pixel cannot end in an isolated opaque dot.
  const fade=ctx.createLinearGradient(0,0,0,82);
  fade.addColorStop(0,'#ffffff00');fade.addColorStop(1,'#fff');
  ctx.globalCompositeOperation='destination-in';
  ctx.fillStyle=fade;ctx.fillRect(0,0,canvas.width,canvas.height);
  const map=new THREE.CanvasTexture(canvas);map.wrapS=THREE.RepeatWrapping;map.anisotropy=8;
  const mat=new THREE.MeshPhysicalMaterial({map,vertexColors:true,side:THREE.DoubleSide,roughness:.64,sheen:.22,sheenColor:'#ad8062',alphaTest:.30,alphaToCoverage:true});
  const mesh=part(group,'Hair',geo,mat);
  mesh.frustumCulled=false; mesh.receiveShadow=false;
  if(bun){
    const knot=new THREE.SphereGeometry(.041,72,32),p=knot.attributes.position;
    for (let i=0;i<p.count;i++) {
      const v=vec(p.array,i), a=Math.atan2(v.z,v.x);
      v.multiplyScalar(1+.063*Math.sin(17*a+78*v.y)).toArray(p.array,3*i);
    }
    knot.computeVertexNormals();
    const tie=part(group,'Bun',knot,new THREE.MeshStandardMaterial({map,color:'#543024',roughness:.58}));
    tie.scale.set(1.18,.93,1.05);tie.position.set(0,.196,-.044);
  }
  const inverse=new THREE.Matrix4(), prev=new THREE.Matrix4(), toTorso=new THREE.Matrix4(), localToHead=new THREE.Matrix4();
  const target=new THREE.Vector3(), delta=new THREE.Vector3(), local=new THREE.Vector3();
  const positions=geo.attributes.position, rest=positions.array.slice();
  let back=Infinity;
  for(let k=2;k<rest.length;k+=3)back=Math.min(back,rest[k]);
  let awake=false, skinVersion=-1;
  function step(dt,body,H,reset,reduced) {
    const world=group.matrixWorld;
    const moved=shoulder && skinVersion!==skin.version && shoulder.update();
    skinVersion=skin.version;
    if(!reset&&!awake&&!moved&&world.equals(prev))return false;
    inverse.copy(world).invert();
    toTorso.copy(body.matrixWorld).invert().multiply(world);
    localToHead.copy(toTorso).invert();
    const steps=Math.max(1,Math.ceil(dt*120)), sub=dt/steps;
    // Lying down, the back of the resting hairstyle sets the top of the headrest.
    // A lying head never turns, so the local z axis is straight up in this pose.
    const support=H.support==='lie'?Math.max(back,H.floorY+.009-world.elements[13]):-Infinity;
    let dirty=false;awake=false;
    for(const l of locks){
      const {position,velocity,tip,spring,free}=l;
      target.copy(tip).applyMatrix4(world);
      target.y-=9.81/spring;
      if(reset||reduced||position.distanceToSquared(target)>.015) {position.copy(target);velocity.set(0,0,0);}
      const drag=Math.exp(-1.07*Math.sqrt(spring)*sub);
      for(let j=0;j<steps;j++) {
        velocity.multiplyScalar(drag).addScaledVector(delta.subVectors(target,position),spring*sub);
        position.addScaledVector(velocity,sub);
      }
      if(velocity.lengthSq()<.000001 && position.distanceToSquared(target)<1e-8) {
        velocity.set(0,0,0);position.copy(target);
      } else awake=true;
      l.drift.copy(position).applyMatrix4(inverse).sub(tip).clampLength(0,.024).multiplyScalar(free);
    }
    // Preserve the order of neighbouring locks around the head. Constrain
    // their centres in the horizontal plane before resolving shoulder lift.
    if(bob)for(let j=0;j<2*n;j++){
      const i=j<n?j:2*n-j-1, a=locks[i],b=locks[(i+1)%n];
      if(!a.ends.length||!b.ends.length)continue;
      delta.subVectors(b.tip,a.tip);delta.y=0;
      const d2=delta.lengthSq();
      if(d2<1e-10)continue;
      const closing=local.subVectors(a.drift,b.drift).dot(delta)-.55*d2;
      if(closing>0){
        delta.multiplyScalar(.5*closing/d2);
        a.drift.sub(delta);b.drift.add(delta);
      }
    }
    for(const l of locks){
      const {drift:local,offset}=l;
      if(l.ends.length) {
        // Lift the lock together to keep the wisps attached to the ribbon.
        let lift=0;
        for(const k of l.ends) {
          delta.fromArray(rest,k).add(local).applyMatrix4(toTorso);
          lift=Math.max(lift,shoulder.height(delta.x,delta.z)+.001-delta.y);
        }
        if(lift>0)local.addScaledVector(delta.setFromMatrixColumn(localToHead,1),lift);
      }
      if(local.distanceToSquared(offset)<1e-11 && !reset)continue;
      offset.copy(local);dirty=true;
      for(let i=l.first;i<l.end;i++) {
        const k=3*i, w=sway[i];
        positions.setXYZ(i,rest[k]+w*offset.x,rest[k+1]+w*offset.y,Math.max(support,rest[k+2]+w*offset.z));
      }
    }
    prev.copy(world);
    if(dirty) {positions.needsUpdate=true;geo.computeVertexNormals();}
    return dirty;
  }
  return {group,step};
}

const sector=(x,z)=>Math.round(64*Math.atan2(x,z)/TAU+64)%64;
export async function createHead(H,body,skinMat) {
  const response=await fetch(new URL('public/head.json',H.assetRoot));
  if (!response.ok) throw Error('Head mesh could not be loaded ('+response.status+')');
  const data=await response.json(), cap=H.armRig().caps[0];
  if (data.rim.length!==cap.loop.length || data.rim.some(([,v])=>!cap.loop.includes(v))) throw Error('Neck binding has changed. Rebuild with node tools/build-head.mjs');
  const group=new THREE.Group(), face=faceMesh(data,group,skinMat), pair=eyes(face);
  group.name='Dress form head';
  const styles=new Map(), collar=Array.from({length:64},()=>({point:new THREE.Vector3(),normal:new THREE.Vector3(),uv:new THREE.Vector2(),count:0}));
  const torso=body.children.find(o=>o.material===skinMat).geometry.attributes;
  const rim=[];
  const origin=vec(H.base3,cap.ci);
  for(let i=0;i<H.n3;i++) {
    const x=H.base3[3*i]-origin.x,y=H.base3[3*i+1]-origin.y,z=H.base3[3*i+2]-origin.z;
    if (y+.25*z > -.018 && y+.25*z < -.009 && x*x+z*z<.0036) rim.push(H.v3r.list[H.v3r.start[i]]);
  }
  let style=null, hair, expression='neutral', current=H, last=null;
  let resetHair=true, drawnVersion=-1;
  function update(h,drawn) {
    if(h!==current) resetHair=true;
    current=h;
    const next=data.styles[h.styleId]??data.styles.standard;
    const changed=style!==next || expression!==last;
    if (changed) {
      style=next;last=expression;
      face.shape(style,expression);
      pair.forEach((eye,i)=>{
        eye.position.fromArray(style.eye.map(metres));eye.position.x=(eye.position.x+.0004)*(i?1:-1); eye.position.z-=.00055;
      });
    }
    const point=i=>drawn?3*h.v3r.list[h.v3r.start[i]]:3*i, P=drawn??h.base3;
    group.position.fromArray(P,point(cap.ci));
    let moved=changed;
    for(const [i,v] of data.rim){
      const o=point(v);
      for(let c=0;c<3;c++){
        const origin=group.position.getComponent(c);
        const x=Math.fround(P[o+c]-origin-(c===1?.015:0));
        if(face.coarse[3*i+c]!==x){moved=true;face.coarse[3*i+c]=x;}
      }
    }
    if(moved){
      for(const a of collar){a.normal.set(0,0,0);a.point.set(0,0,0);a.uv.set(0,0);a.count=0;}
      const v=new THREE.Vector3(), tex=new THREE.Vector2();
      for(const i of rim){
        v.fromBufferAttribute(torso.position,i).sub(group.position);
        const a=collar[sector(v.x,v.z)];
        a.point.add(v);a.normal.add(v.fromBufferAttribute(torso.normal,i));
        // Do not interpolate UVs across an atlas cut.
        const u=torso.uv.getX(i), t=torso.uv.getY(i);
        if(a.count===0||Math.abs(a.uv.x-u)+Math.abs(a.uv.y-t)<.04)a.uv.lerp(tex.set(u,t),1/(a.count+1));
        a.count++;
      }
      for(const a of collar)if(a.count){a.normal.normalize();a.point.divideScalar(a.count);}
      face.draw(collar);if(changed)face.rest(style.eye);
    }
  }
  function setLook(look) {
    if(look.hair!==undefined && look.hair!==hair){
      if(hair)face.skull.remove(styles.get(hair).group);
      hair=look.hair;
      if(!styles.has(hair))styles.set(hair,hairstyle(hair,current,torso.position));
      face.skull.add(styles.get(hair).group);resetHair=true;
    }
    if(look.expression!==undefined && look.expression!==expression){
      expression=look.expression;update(current);
    }
  }

  const line=new THREE.Vector3(), reduced=matchMedia('(prefers-reduced-motion: reduce)');
  let following=false, idle=0, cycle=0, elapsed=0, closing=0, desiredX=0, desiredY=0, glance=0;
  function gaze(camera,follow) {
    group.worldToLocal(line.copy(camera.position));
    line.sub(pair[0].position); line.x+=pair[0].position.x;
    const distance=line.length();
    line.normalize();
    const front=follow?smooth(.12,.75,line.z):0;
    const yaw=front*line.x, pitch=-front*line.y;
    const turn=current.support==='lie'?0:.18;
    face.skull.rotation.set(pitch*turn*.5,yaw*turn,0,'YXZ');
    desiredX=pitch*.35;desiredY=yaw*.54;
    const changed=follow!==following;
    following=follow;
    for(const eye of pair) {
      eye.userData.focus=desiredY-front*Math.atan2(eye.position.x,Math.max(.45,distance));
      if(!follow || changed || reduced.matches)eye.rotation.set(desiredX,eye.userData.focus,0,'YXZ');
    }
  }
  function step(dt) {
    if(!group.visible || dt<=0)return false;
    if(torso.position.version!==drawnVersion) {
      drawnVersion=torso.position.version;
      update(current,torso.position.array);
    }
    face.skull.updateWorldMatrix(true,true);
    const moving=styles.get(hair).step(dt,body,current,resetHair,reduced.matches);
    resetHair=false;
    // A blink uses the actual lid morph. Between brief glances the picture sleeps.
    const auto=following && expression!=='blink' && !reduced.matches;
    if(auto) {
      idle+=dt;
      if(idle>2.9+.9*Math.sin(cycle*2.39)){
        idle=0; elapsed=.001; cycle++; glance=.027*Math.sin(cycle*2.71);
      }
    }else {idle=elapsed=glance=0;}
    if(elapsed) {
      elapsed+=dt;
      if(elapsed>.56){elapsed=0;glance=0;}
    }
    const shut=expression==='blink';
    closing=reduced.matches?Number(shut):shut?Math.min(1,closing+dt/.079):Math.max(0,closing-dt/.12);
    const amount=Math.max(smooth(0,1,closing),smooth(0,.079,elapsed)*(1-smooth(.096,.237,elapsed)));
    let changed=face.closed.value!==amount;
    for(const eye of pair) {
      eye.visible=amount<.94;
      const x=desiredX-.31*glance, y=eye.userData.focus+glance;
      if(Math.abs(eye.rotation.x-x)+Math.abs(eye.rotation.y-y)<.0001)continue;
      const t=1-Math.exp(-dt*(glance?36:23));
      eye.rotation.set(THREE.MathUtils.lerp(eye.rotation.x,x,t),THREE.MathUtils.lerp(eye.rotation.y,y,t),0,'YXZ');
      changed=true;
    }
    face.lids(amount,pair[0].rotation.x);
    return moving||changed;
  }
  update(H);setLook({hair:'short'});body.add(group);
  return {group,update,setLook,gaze,step};
}
