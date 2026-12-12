// Renderer, scene graph, camera, lights, floor, environment and post-processing.
// Also the redraw flag (invalidate) and the one change-notification list the other app modules share.
import * as THREE from 'three';
import { RoomEnvironment, EffectComposer, RenderPass, GTAOPass, OutputPass, RGBELoader } from '../../public/vendor/three-r170/addons.js';
import { PLINTH_PROFILE } from '../bra.js';
import { HandView } from '../hand-view.js';
import { softboxShadow } from '../studio-shadow.js';

// ---- change notification ----------------------------------------------------
// Listeners run synchronously, in registration order (module evaluation order: view, input, ui).
// Reasons:
//   figure: 'rebuild' (the simulated body is about to be replaced), 'release' (drop whatever the hand holds),
//           'redress' (a garment is about to be put on), 'dressed', 'sizing', 'lower' (lower-wear choice changed)
//   view:   'framing' (body framing reset), 'cloth-view' (camera started following the removed garment)
//   loop:   'cloth' (the upper garment moved; its state may have changed), 'rendered'
const listeners = [];
export function onChange(fn) { listeners.push(fn); }
export function notify(what) { for (const fn of listeners) fn(what); }

// ---- the studio's tone --------------------------------------------------------
// The whole picture is set here: exposure, the balance of key, rim, fill and ambient light,
// and the backdrop (a radial glow on the 1024 × 768 sweep, colour stops from its centre outward).
// The backdrop is tone mapped with the figure: at this exposure the stops show as #667e88 in the glow
// down to #253a45 in the far corner, the colours studio.css repeats for the moment before the first frame.
const TONE = {
  exposure: .82,
  environment: .30, sky: .22, // image-based and hemisphere ambient: how far the shadow side lifts
  key: 1.85, rim: 1.6, fill: .30,
  side: { rim: 1.8, fill: .18 }, // with the side light on (setSideLight)
  under: .45, // the fill turned to come from below, with the camera under the floor (setUnderLight)
  glow: [260, 610, 10, 330, 520, 860],
  backdrop: [[0, '#6e848d'], [.3, '#586f76'], [.55, '#4d6069'], [.72, '#475a64'], [.88, '#3a4d56'], [1, '#34454e']],
};

// ---- renderer / scene ----------------------------------------------------
export const canvas = document.getElementById('scene');
export const stageEl = document.getElementById('stage');
export const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
// The whole picture: the pixel ratio's cap, multisampling, ambient occlusion. For finding what a slow device is slow
// at (with ?perf, app/loop.js, or ?bench): ?ratio=1.25 caps the pixel ratio lower, ?msaa=0 draws without multisampling,
// ?ao=0 without ambient occlusion.
export const trial = new URLSearchParams(location.search);
const WHOLE = { ratio: +trial.get('ratio') || 1.75, msaa: trial.get('msaa') !== '0', ao: trial.get('ao') !== '0' };
// What a slow device draws while the picture moves (app/loop.js steps down this list): a part of the pixels, and at
// the last step no ambient occlusion, which costs a second pass over every triangle.
export const QUALITY = [{}, { part: .75 }, { part: .57 }, { part: .57, ao: false }];
renderer.setPixelRatio(Math.min(devicePixelRatio, WHOLE.ratio));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = TONE.exposure;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.BasicShadowMap;
renderer.shadowMap.autoUpdate = false;
let dirty = true;
export const invalidate = () => { dirty = true; };
export const isDirty = () => dirty;
THREE.DefaultLoadingManager.onLoad = invalidate;
export const scene = new THREE.Scene();
// Only physical surfaces contribute normals and depth to ambient occlusion.
// Three r170 also draws the photographic backdrop as a quad during a material override.
export const surfaces = new THREE.Scene();
scene.add(surfaces);
const sweep = document.createElement('canvas');
sweep.width = 1024; sweep.height = 768;
const ctx = sweep.getContext('2d');
const wash = ctx.createRadialGradient(...TONE.glow);
for (const [at, color] of TONE.backdrop) wash.addColorStop(at, color);
ctx.fillStyle = wash; ctx.fillRect(0, 0, sweep.width, sweep.height);
scene.background = new THREE.CanvasTexture(sweep); scene.background.colorSpace = THREE.SRGBColorSpace;
const pmrem = new THREE.PMREMGenerator(renderer), room = new RoomEnvironment();
const fallback = pmrem.fromScene(room, .04);
room.dispose();
scene.environment = fallback.texture; scene.environmentIntensity = TONE.environment;
new RGBELoader().load('./public/env/studio_small_09_1k.hdr', hdr => {
  hdr.mapping = THREE.EquirectangularReflectionMapping;
  scene.environment = pmrem.fromEquirectangular(hdr).texture;
  scene.environmentRotation.y = lights[lighting].rotation;
  hdr.dispose(); fallback.dispose(); pmrem.dispose(); invalidate();
}, undefined, () => pmrem.dispose());

export const camera = new THREE.PerspectiveCamera(29, 1, .05, 15);
scene.add(camera);
const sky=new THREE.HemisphereLight('#e9f3ef', '#586566', TONE.sky);
scene.add(sky);
export const key = new THREE.DirectionalLight('#ffefd9', TONE.key);
key.position.set(-.85, 1.25, .95); key.target.position.set(0, .18, 0); key.castShadow = true;
key.shadow.mapSize.set(1024, 1024);
Object.assign(key.shadow.camera, { left: -.58, right: .58, top: .58, bottom: -.58, near: .25, far: 3.4 });
key.shadow.bias = -.00024; key.shadow.normalBias = .0012;
scene.add(key, key.target);
const rim = new THREE.DirectionalLight('#daecff', TONE.rim); rim.position.set(.72, .86, -.95); scene.add(rim);
export const fill = new THREE.DirectionalLight('#e7ece8', TONE.fill); fill.position.set(.85, .34, .85); scene.add(fill);

// The legged mesh stands directly on the shadow-catching floor.
export const floor = new THREE.Mesh(new THREE.PlaneGeometry(20,20), new THREE.ShadowMaterial({ opacity:.18 }));
softboxShadow(key, floor.material, { gap: .0008 });
export const shadowCatcher = floor.material;
// Tight indirect shadow under the actual contact patches. Unlike the
// directional map, this stays beneath a foot as the key moves across it.
const patches=Array.from({length:8},()=>new THREE.Vector4(0,0,0,0));
const footprints=Array.from({length:6},()=>new THREE.Vector3());
const shadowCompile=shadowCatcher.onBeforeCompile;
shadowCatcher.onBeforeCompile=function(shader,renderer){
  shadowCompile.call(this,shader,renderer);
  shader.uniforms.uPatch={value:patches};
  shader.uniforms.uFootprint={value:footprints};
  shader.vertexShader='varying vec2 vGround;\n'+shader.vertexShader.replace('#include <project_vertex>',
    '#include <project_vertex>\nvGround=(modelMatrix*vec4(transformed,1.)).xz;');
  shader.fragmentShader='uniform vec4 uPatch[8]; uniform vec3 uFootprint[6]; varying vec2 vGround;\n'+shader.fragmentShader.replace('#include <tonemapping_fragment>',`
    #if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0
      vec3 edge=abs(vDirectionalShadowCoord[0].xyz-.5);
      gl_FragColor.a*=1.-smoothstep(.34,.493,max(max(edge.x,edge.y),edge.z));
    #endif
    float contact=0.;
    for(int i=0;i<8;i++){
      vec4 p=uPatch[i];
      vec2 d=vGround-p.xy;
      float distance2=dot(d,d)*p.z;
      if(i<6)distance2=dot(vec3(d.x*d.x,d.x*d.y,d.y*d.y),uFootprint[i]);
      float weight=max(0.,1.-distance2);
      contact+=p.w*weight*weight;
    }
    gl_FragColor.a+=min(.32,contact)*(1.-gl_FragColor.a);
    #include <tonemapping_fragment>`);
};
const groundPoint=new THREE.Vector3();
export function groundContacts(H,mesh) {
  for(const p of patches)p.w=0;
  if(!H.legRig || floor.material!==shadowCatcher)return;
  const rig=H.legRig(), rest=H.natural??H, P=rest.base0;
  const {start,list}=H.v3r;
  for (const [index,side] of [[0,'L'],[3,'R']]) {
    const front=rest.landmarks[side==='L'?'leftAnkle':'rightAnkle'].position[2]+.06;
    const samples=H.support==='kneel'?rig[side].list:rig[side].sole;
    for(let j=0;j<samples.length;j++){
      const i=samples[j];
      if(start[i]===start[i+1])continue;
      const p=mesh.getVertexPosition(list[start[i]],groundPoint).applyMatrix4(body.matrixWorld);
      const h=Math.max(0,p.y-H.floorY);
      if(h>.065)continue;
      const slot=index+(rig[side].foot[i]<.5?2:P[3*i+2]>front?1:0);
      const spot=patches[slot], moments=footprints[slot];
      const weight=(1-h/.065)**3;
      if(!spot.w){spot.set(0,0,0,0);moments.set(0,0,0);}
      moments.x+=p.x*p.x*weight;moments.y+=p.x*p.z*weight;moments.z+=p.z*p.z*weight;
      spot.x+=p.x*weight;spot.y+=p.z*weight;spot.z+=weight;spot.w=Math.max(spot.w,weight);
    }
  }
  for(let i=0;i<6;i++){
    const p=patches[i]; if(!p.w)continue;
    // A pressure-weighted ellipse rotates with the sole. The soft border
    // keeps even a single contact at the toe or knee nonsingular.
    p.x/=p.z;p.y/=p.z;
    const m=footprints[i], border=(i%3===2?.068:.045)**2;
    const xx=border+6*(m.x/p.z-p.x*p.x), xz=6*(m.y/p.z-p.x*p.y), zz=border+6*(m.z/p.z-p.y*p.y);
    m.set(zz,-2*xz,xx).divideScalar(xx*zz-xz*xz);
    p.z=0;p.w*=.20;
  }
  if(H.support==='sit') patches[6].set(stool.position.x,stool.position.z,1/.255**2,.25);
  if(H.support==='lie') {
    for(const [slot,y,r] of [[6,H.pelvisY,.31],[7,H.landmarks.leftShoulder.position[1]-.09,.36]]) {
      const p=groundPoint.set(0,y,0).applyMatrix4(body.matrixWorld);
      patches[slot].set(p.x,p.z,1/(r*r),.17);
    }
  }
}
export const inspectionFloor = new THREE.MeshStandardMaterial({ color:'#536766', roughness:.91, envMapIntensity:.22 });
softboxShadow(key, inspectionFloor, { gap: .0008 });
floor.rotation.x = -Math.PI / 2; floor.position.y = -.501; floor.receiveShadow = true; scene.add(floor);

// The figure's own transform (moved by figure.js) and the glove (posed by input.js).
// Created here, in this order, so object and material ids keep their original sort order.
export const body = new THREE.Group(); surfaces.add(body);
export const handView = new HandView(camera);
surfaces.add(handView.group);

const gl = renderer.getContext();
const samples = gl.getInternalformatParameter(gl.RENDERBUFFER, gl.RGBA16F, gl.SAMPLES);
export const renderTarget = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: WHOLE.msaa ? Array.from(samples).find(n => n <= 4) ?? 0 : 0 });
export const composer = new EffectComposer(renderer, renderTarget);
composer.addPass(new RenderPass(scene, camera));
export const gtao = new GTAOPass(surfaces, camera, innerWidth, innerHeight);
gtao.updateGtaoMaterial({ radius: .026, distanceExponent: 2, thickness: .008, scale: .9, samples: 12 });
gtao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 5, rings: 2, samples: 12 });
gtao.blendIntensity = .52;
composer.addPass(gtao); gtao.enabled = WHOLE.ao;
// Skin stores negative eye depth (metres) in the HDR buffer's otherwise unused
// alpha. Diffuse before tone mapping, rejecting cloth and depth discontinuities.
// Two rings share the same samples across the three colour profiles.
const output=new OutputPass();
export const diffusion={value:0};
output.material.uniforms.uDiffusion=diffusion;
output.material.uniforms.uProjection={value:new THREE.Vector2()};
const sample='gl_FragColor = texture2D( tDiffuse, vUv );';
if (!output.material.fragmentShader.includes(sample)) throw Error('OutputPass changed: update the HDR skin diffusion hook');
output.material.fragmentShader=output.material.fragmentShader
  .replace('uniform sampler2D tDiffuse;', 'uniform sampler2D tDiffuse; uniform vec2 uProjection; uniform float uDiffusion;')
  .replace(sample, `
    ${sample}
    float z=-gl_FragColor.a;
    if(z>0.05 && uDiffusion>0.0) {
      vec3 sum=gl_FragColor.rgb, weight=vec3(1.0);
      for(int i=0;i<4;i++) {
        float a=float(i)*0.78539816;
        bool nearTap=mod(float(i),2.)==0.;
        vec2 d=vec2(cos(a),sin(a))*uProjection*(nearTap?0.00085:0.00235)/z;
        vec4 q=texture2D(tDiffuse,vUv+d), r=texture2D(tDiffuse,vUv-d);
        // Opposite taps cancel depth slope on a tilted surface. Reject
        // the far side independently at the silhouette and at cloth edges.
        vec2 dz=vec2(z+q.a,z+r.a);
        float slope=clamp(.5*(dz.x-dz.y),-.003,.003);
        vec2 gate=(1.-smoothstep(.001,.004,abs(dz-vec2(slope,-slope))))*(1.-smoothstep(.004,.008,abs(dz)));
        vec3 w=nearTap?vec3(.32,.18,.10):vec3(.15,.037,.008);
        sum+=w*(gate.x*q.rgb+gate.y*r.rgb);weight+=w*(gate.x+gate.y);
      }
      gl_FragColor.rgb=mix(gl_FragColor.rgb,sum/weight,uDiffusion);
    }
    gl_FragColor.a=1.0;
  `);
composer.addPass(output);

export function render() { composer.render(); dirty = false; }
// Draw at another quality from the next frame on: the whole picture by default, a QUALITY step, or ?bench's own.
export function setQuality({ ratio = WHOLE.ratio, msaa = WHOLE.msaa, ao = WHOLE.ao, part = 1 } = {}) {
  const pixels = Math.min(devicePixelRatio, ratio) * part, n = msaa ? Array.from(samples).find(n => n <= 4) ?? 0 : 0;
  for (const target of [composer.renderTarget1, composer.renderTarget2]) if (target.samples !== n) { target.samples = n; target.dispose(); }
  if (pixels !== renderer.getPixelRatio()) { renderer.setPixelRatio(pixels); composer.setPixelRatio(pixels); sizeOcclusion(); }
  gtao.enabled = ao; dirty = true;
}

// Floor height and key light for the loaded body: a full figure stands on the floor, a torso on a plinth.
export function fitStageTo(H) {
  floor.position.y=H.floorY-.0005;
  if (H.fullBody) {
    const lightCenter=(H.bounds.max[1]+H.floorY)*.5;
    key.position.y+=lightCenter-key.target.position.y;key.target.position.y=lightCenter;
    key.shadow.mapSize.set(1024,1536);
    Object.assign(key.shadow.camera,{left:-.70,right:.70,top:.91,bottom:-.91,near:.16,far:3.96});
    key.shadow.camera.updateProjectionMatrix();
  } else {
    const pedestal = new THREE.Mesh(new THREE.LatheGeometry(PLINTH_PROFILE.map(([r,y]) => new THREE.Vector2(r,y)),96),new THREE.MeshStandardMaterial({color:'#465d60',roughness:.42,metalness:.45}));
    softboxShadow(key,pedestal.material); pedestal.castShadow=pedestal.receiveShadow=true; surfaces.add(pedestal);
  }
}

let stool, bolster;
export function headRest(H,neckY,gap) {
  if (neckY==null || H.support!=='lie') { if (bolster) bolster.visible=false; return; }
  if (!bolster) {
    const profile=[[0,0],[.85,0],[.98,.15],[1,.48],[.97,.85],[.89,1],[.6,.99],[0,.96]];
    bolster=new THREE.Mesh(new THREE.LatheGeometry(profile.map(p=>new THREE.Vector2(...p)),64),
      new THREE.MeshStandardMaterial({color:'#557074',roughness:.88}));
    bolster.castShadow=bolster.receiveShadow=true;
    softboxShadow(key,bolster.material); surfaces.add(bolster);
  }
  bolster.visible=true;
  bolster.scale.set(.195,Math.max(.008,gap+.002),.131);
  bolster.userData.offset=H.centreZ-neckY-.103;
  placeSeat(H,body.rotation.y);
}
export function placeSeat(H,yaw) {
  if (bolster?.visible && H.support==='lie') {
    const z=bolster.userData.offset;
    bolster.rotation.y=yaw;
    bolster.position.set(Math.sin(yaw)*z,H.floorY,Math.cos(yaw)*z);
  }
  if (H.support!=='sit') { if(stool) stool.visible=false; return; }
  if (!stool) {
    stool=new THREE.Group();
    const part=(profile,color,metalness)=>{
      const mesh=new THREE.Mesh(new THREE.LatheGeometry(profile.map(p=>new THREE.Vector2(...p)),64),
        new THREE.MeshStandardMaterial({color,metalness,roughness:.58}));
      mesh.castShadow=mesh.receiveShadow=true;
      softboxShadow(key,mesh.material); stool.add(mesh);
    };
    part([[0,-.066],[.19,-.066],[.211,-.059],[.218,-.042],[.218,-.02],[.213,-.006],[.199,0],[0,0]],'#486269',.03);
    stool.children[0].scale.x=.86;
    part([[0,0],[.19,0],[.19,.035],[.055,.08],[.031,.14],[.031,.9],[.122,.96],[.122,1],[0,1]],'#647679',.64);
    surfaces.add(stool);
  }
  stool.visible=true;
  const dz=H.seatZ-.218;
  stool.position.set(Math.sin(yaw)*dz,H.seatY,Math.cos(yaw)*dz);
  const stem=stool.children[1], height=Math.max(.01,H.seatY-H.floorY-.06);
  stem.scale.y=height; stem.position.y=-height-.06;
}

const lights = {
  studio: {x:-.85,y:1.07,z:.95, tint:'#ffefd9', sky:'#e9f3ef', key:TONE.key, rim:TONE.rim, fill:TONE.fill, env:TONE.environment, rotation:2.4, ao:.52},
  side: {x:-1.42,y:.37,z:.20, tint:'#ffefd9', sky:'#e9f3ef', key:TONE.key, rim:TONE.side.rim, fill:TONE.side.fill, env:TONE.environment, rotation:2.4, ao:.52},
  window: {x:1.23,y:.72,z:.75, tint:'#fff5e8', sky:'#d6e8ff', key:1.78, rim:.68, fill:.42, env:.43, rotation:.62, ao:.42},
  rim: {x:-.54,y:.52,z:1.24, tint:'#ffdcc1', sky:'#bbd1ef', key:1.02, rim:3.25, fill:.16, env:.19, rotation:3.6, ao:.65}
};
export let lighting='studio';
let under=0;
export function setSideLight(side) {
  setLighting(side?'side':'studio');
}
export function setLighting(id) {
  if (!Object.hasOwn(lights,id)) return;
  lighting=id;
  const p=lights[id];
  key.position.set(p.x,key.target.position.y+p.y,p.z);
  key.color.set(p.tint); key.intensity=p.key;
  sky.color.set(p.sky); rim.intensity=p.rim;
  scene.environmentRotation.y=p.rotation; scene.environmentIntensity=p.env;
  shadowCatcher.opacity=id==='rim'?.26:.18;
  gtao.blendIntensity=p.ao;
  placeFill(); renderer.shadowMap.needsUpdate=true; invalidate(); notify('lighting');
}
export function setExposure(ev) { renderer.toneMappingExposure=TONE.exposure*2**ev; invalidate(); }
// The soles face the floor, away from every light: as the camera goes under the floor (view.js) the fill turns,
// smoothly, to come softly from below. amount: 0 above the floor to 1 well under it.
const fillAbove = new THREE.Vector3(.85, .34, .85), fillBelow = new THREE.Vector3(.45, -1, .55);
export function setUnderLight(amount) { if (amount !== under) { under = amount; placeFill(); invalidate(); } }
function placeFill() {
  fill.position.lerpVectors(fillAbove, fillBelow, under);
  fill.intensity = THREE.MathUtils.lerp(lights[lighting].fill, TONE.under, under);
}

const stageSize = new THREE.Vector2(1, 1);
export function setStageSize(w, h) {
  renderer.setSize(w,h,false); composer.setSize(w,h);
  stageSize.set(w, h); sizeOcclusion();
  camera.aspect = w/h; camera.updateProjectionMatrix();
  const halfFocal=.5*camera.projectionMatrix.elements[5];
  output.material.uniforms.uProjection.value.set(halfFocal/camera.aspect,halfFocal);
}
// Occlusion is a low-frequency contact cue. Keep material and silhouette samples at full resolution.
function sizeOcclusion() {
  const aoRatio = renderer.getPixelRatio() * .65;
  gtao.setSize(Math.max(1,Math.round(stageSize.x*aoRatio)), Math.max(1,Math.round(stageSize.y*aoRatio)));
}
