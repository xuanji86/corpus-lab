import * as THREE from 'three';
import { applyRows } from './subdiv.js';
import { clothStencil } from './cup-surface.js';
import { accumulateNormals, packedFaces } from './human.js';
import { projectFingerPads } from './soft.js';
import { applyStrainShader, measureStrain, patchShader } from './strain.js';
import { fabricShader, fabricDefines } from './fabric-detail.js';

// Draws the simulated garment: its own modelled mesh, smoothed by one round of
// Catmull-Clark, with the asset's normal map (seams, stitching, hems). The faces that
// tie it behind the body are kept last in the index so they can vanish when it comes undone.
const loader = new THREE.TextureLoader();
const garmentMaps = new WeakMap();
// Garment profiles whose surface is not the default satin-like knit (both outer fabrics apply these):
// cotton jersey is matte, with almost no specular highlight and only a faint sheen.
export const FINISH = { cotton: { roughness:.95, specularIntensity:.3, sheen:.14, sheenRoughness:.9 } };
let knit, neutralStitches, flatNormal;
// One interlocking knit repeat. RGB slopes and yarn height share a filtered fetch.
function knitTile() {
  const size = 64, data = new Uint8Array(size * size * 4);
  const tau = Math.PI * 2;
  const height = (x, y) => {
    const u = x / size, v = y / size, curve = .29 * Math.cos(tau * v);
    const yarn = center => {
      const du = u - center - Math.round(u - center);
      return Math.exp(-42 * du * du);
    };
    return Math.max(yarn(.5 + curve), .88 * yarn(.5 - curve)) * (.96 + .04 * Math.cos(tau * (5 * v + u)));
  };
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const i = (y * size + x) * 4;
    data[i] = 128 + 200 * (height(x - 1, y) - height(x + 1, y));
    data[i + 1] = 128 + 150 * (height(x, y - 1) - height(x, y + 1));
    data[i + 2] = 255 * height(x, y);
    data[i + 3] = 255;
  }
  const tile = new THREE.DataTexture(data, size, size);
  tile.wrapS = tile.wrapT = THREE.RepeatWrapping;
  tile.minFilter = THREE.LinearMipmapLinearFilter; tile.magFilter = THREE.LinearFilter;
  tile.generateMipmaps = true; tile.anisotropy = 8; tile.needsUpdate = true;
  return tile;
}
// The knit repeat, and a flat normal map: an unmapped fine mesh still leans the procedural knit
// normal, on the tangent frame a normal map gives it (the lower wear knits with the same tile).
export function textile() {
  knit ??= knitTile();
  if (!flatNormal) {
    flatNormal = new THREE.DataTexture(new Uint8Array([128,128,255,255]),1,1);
    flatNormal.needsUpdate = true;
  }
  return { knit, flatNormal };
}
function textures(garment) {
  if (garmentMaps.has(garment)) return garmentMaps.get(garment);
  const files = garment.maps, { knit, flatNormal } = textile();
  const normal = files.normal ? loader.load(files.normal) : flatNormal, print = loader.load(files.diffuse);
  print.colorSpace = THREE.SRGBColorSpace;
  const roughness = files.roughness ? loader.load(files.roughness) : null;
  if (!neutralStitches) {
    neutralStitches = new THREE.DataTexture(new Uint8Array([128,128,128,255]), 1, 1);
    neutralStitches.needsUpdate = true;
  }
  const stitches = garment.id === 'triangle' || !garment.id ? loader.load('./public/garments/bikinibra2_stitches.png') : neutralStitches;
  for (const t of [normal, print, roughness, stitches]) if (t) t.anisotropy = 8;
  const maps = { normal, print, roughness, stitches, knit };
  garmentMaps.set(garment, maps);
  return maps;
}

// Use coverage in the multisampled colour buffer, or an opaque depth-tested alpha
// hash on hardware without MSAA. Both avoid ordering artifacts in overlapping folds.
function openwork(material, view) {
  material.alphaToCoverage = view.samples > 1;
  material.alphaHash = !material.alphaToCoverage;
  material.map = textures(view.bra.G).print;
  const compile = material.onBeforeCompile;
  fabricDefines(material, { lace: true });
  material.onBeforeCompile = function(shader, renderer) {
    compile.call(this,shader,renderer); // the map_fragment chunk is already expanded (fabricShader)
    shader.uniforms.uFabricDye = view.dye;
    shader.fragmentShader = patchShader(shader.fragmentShader, [['diffuseColor *= sampledDiffuseColor;', `
        float value = dot(sampledDiffuseColor.rgb, vec3(.2126,.7152,.0722));
        sampledDiffuseColor.rgb = mix(sampledDiffuseColor.rgb, vec3(.66+.40*sqrt(value)), uFabricDye);
        diffuseColor *= sampledDiffuseColor;`], ['#include <common>', '#include <common>\nuniform float uFabricDye;']], 'openwork');
  };
}

// The solver follows the middle of the textile. The lining is a separate
// surface, joined to the face around each real hem by a rounded binding.
class SewnShell {
  constructor(view) {
    const { A, bra, geometry }=view;
    this.thickness=applyRows(A,Float32Array.from({length:bra.n},(_,i)=>bra.thicknessAt(i)),new Float32Array(A.n),1);
    // A normal offset larger than the local bend radius turns the lining
    // inside-out at tight tie knots. Paper-thin folds compress locally.
    const fit=applyRows(A,bra.pattern,new Float32Array(3*A.n)), fitNormal=new Float32Array(fit.length);
    accumulateNormals(A.faces,null,fit,fitNormal,view.allVerts);
    for(const f of A.faces)for(let k=0;k<f.length;k++) {
      const a=f[k],b=f[(k+1)%f.length],i=3*a,j=3*b;
      const dn=Math.hypot(fitNormal[j]-fitNormal[i],fitNormal[j+1]-fitNormal[i+1],fitNormal[j+2]-fitNormal[i+2]);
      if(dn<.01)continue;
      const radius=Math.hypot(fit[j]-fit[i],fit[j+1]-fit[i+1],fit[j+2]-fit[i+2])/dn;
      this.thickness[a]=Math.min(this.thickness[a],Math.max(.00035,.65*radius));this.thickness[b]=Math.min(this.thickness[b],Math.max(.00035,.65*radius));
    }
    this.inner=new Float32Array(view.mid.length);
    const innerGeo=new THREE.BufferGeometry();
    this.liningP=new Float32Array(view.P.length);this.liningN=new Float32Array(view.N.length);
    innerGeo.setAttribute('position',new THREE.BufferAttribute(this.liningP,3).setUsage(THREE.DynamicDrawUsage));
    innerGeo.setAttribute('normal',new THREE.BufferAttribute(this.liningN,3).setUsage(THREE.DynamicDrawUsage));
    innerGeo.setAttribute('uv',geometry.attributes.uv);
    innerGeo.setAttribute('aLiningStrain',geometry.attributes.aStrain);
    const reversed=geometry.index.array.slice();
    for(let i=0;i<reversed.length;i+=3){const v=reversed[i+1];reversed[i+1]=reversed[i+2];reversed[i+2]=v;}
    innerGeo.setIndex(new THREE.BufferAttribute(reversed,1));
    this.lining=new THREE.Mesh(innerGeo,new THREE.MeshPhysicalMaterial({
      roughness:.84, sheen:.16, sheenRoughness:.76, specularIntensity:.45, side:THREE.FrontSide,
      normalMap:view.material.normalMap, normalScale:new THREE.Vector2(.22,.22),
    }));
    this.lining.name='Garment lining';
    this.lining.material.onBeforeCompile=shader=>{
      shader.uniforms.liningKnit = { value:textures(view.bra.G).knit };
      shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\nuniform sampler2D liningKnit;')
        .replace('#include <color_fragment>', '#include <color_fragment>\nfloat cotton = texture2D(liningKnit, vNormalMapUv * vec2(290.0, 260.0)).b; diffuseColor.rgb *= .91 + .15*cotton;');
      applyStrainShader(shader,view.material.userData.uShowStrain);
      shader.vertexShader=shader.vertexShader.replaceAll('aStrain','aLiningStrain');
      fabricShader(shader);
    };
    fabricDefines(this.lining.material);

    const edges=new Map();
    A.faces.forEach((f,fi)=>f.forEach((a,k)=>{
      const b=f[(k+1)%f.length], key=Math.min(a,b)*A.n+Math.max(a,b);
      const e=edges.get(key), seam=fi>=A.firstSeamFace;
      if(!e)edges.set(key,{a,b,seam});
      else if(e.seam===seam)edges.delete(key);
      else if(!seam)edges.set(key,{a,b,cut:true});
      else e.cut=true;
    }));
    const common=[],tied=[],open=[];
    for(const e of edges.values()) (e.cut?open:e.seam?tied:common).push(e);
    this.edges=[...tied,...common,...open];
    this.closedEnd=tied.length+common.length;this.openStart=tied.length;
    const ids=new Map(), src=[],indices=[];
    const id=v=>{if(!ids.has(v)){ids.set(v,src.length);src.push(v);}return ids.get(v);};
    for(const e of this.edges) {
      e.i=id(e.a);e.j=id(e.b);
      for(let r=0;r<2;r++){const a=3*e.i+r,b=3*e.j+r;indices.push(b,a,a+1,b,a+1,b+1);}
    }
    this.rimSrc=Uint32Array.from(src);this.outward=new Float32Array(3*src.length);
    this.rimP=new Float32Array(9*src.length);this.rimN=new Float32Array(this.rimP.length);
    const rimGeo=new THREE.BufferGeometry();
    rimGeo.setAttribute('position',new THREE.BufferAttribute(this.rimP,3).setUsage(THREE.DynamicDrawUsage));
    rimGeo.setAttribute('normal',new THREE.BufferAttribute(this.rimN,3).setUsage(THREE.DynamicDrawUsage));
    // Stitch spacing is laid out on the fitted hem, so the thread travels
    // with the fabric when the garment is lifted or removed.
    const distance=new Float32Array(src.length).fill(-1);
    const next=new Map();
    for(const e of [...common,...tied,...open]) {if(!next.has(e.i))next.set(e.i,e);}
    for(const e of this.edges) {
      let k=e;
      while(k && distance[k.j]<0) {
        if(distance[k.i]<0)distance[k.i]=0;
        const a=3*k.a,b=3*k.b;
        distance[k.j]=distance[k.i]+Math.hypot(fit[a]-fit[b],fit[a+1]-fit[b+1],fit[a+2]-fit[b+2]);
        k=next.get(k.j);
      }
    }
    const uv=new Float32Array(6*src.length);
    for(let i=0;i<src.length;i++)for(let k=0;k<3;k++) {uv[6*i+2*k]=distance[i]/.003;uv[6*i+2*k+1]=k*.5;}
    rimGeo.setAttribute('uv',new THREE.BufferAttribute(uv,2));
    rimGeo.setAttribute('aHemStrain',new THREE.BufferAttribute(new Float32Array(3*src.length),1).setUsage(THREE.DynamicDrawUsage));
    rimGeo.setIndex(indices);
    this.binding=new THREE.Mesh(rimGeo,new THREE.MeshPhysicalMaterial({roughness:.61,sheen:.37,sheenRoughness:.61}));
    this.binding.material.onBeforeCompile=shader=>{
      shader.vertexShader=shader.vertexShader.replace('#include <common>','#include <common>\nvarying vec2 vStitch;')
        .replace('#include <begin_vertex>','#include <begin_vertex>\nvStitch=uv;');
      shader.fragmentShader=shader.fragmentShader.replace('#include <common>','#include <common>\nvarying vec2 vStitch;')
        .replace('#include <color_fragment>',`#include <color_fragment>
          float stitch=(1.0-smoothstep(.17,.40,abs(fract(vStitch.x)-.5))) *
              (1.0-smoothstep(.12,.40,abs(vStitch.y-.54))) * (1.0-smoothstep(.2,.55,fwidth(vStitch.x)));
          diffuseColor.rgb+=stitch*(.025+.18*diffuseColor.rgb);`);
      applyStrainShader(shader,view.material.userData.uShowStrain);
      shader.vertexShader=shader.vertexShader.replaceAll('aStrain','aHemStrain');
    };
    this.binding.name='Folded edge binding';
    for(const mesh of [this.lining,this.binding]) {
      mesh.frustumCulled=false;mesh.castShadow=true;mesh.receiveShadow=true;view.group.add(mesh);
    }
  }
  updateStrain(strain) {
    const attr=this.binding.geometry.attributes.aHemStrain;
    for(let i=0;i<this.rimSrc.length;i++)attr.array.fill(strain[this.rimSrc[i]],3*i,3*i+3);
    attr.needsUpdate=true;
  }
  tint(dye,profile) {
    const backing = {soft:'#dbd2be', band:'#95a9be', sport:'#dbdfdf', molded:'#e4dfd7', lace:'#e4e4e4', sheer:'#161417', cotton:'#b9c9e6'}[profile] || '#dbd2be';
    const c = new THREE.Color(dye==='print' ? backing : dye);
    if (this.lining.material.map) this.lining.material.color.set(dye === 'print' ? '#ffffff' : dye);
    else this.lining.material.color.copy(c).lerp(new THREE.Color(backing), .16);
    this.binding.material.color.copy(c).multiplyScalar(.78);
  }
  update(view, grip) {
    const {mid,fn,src,bra}=view, inner=this.inner,t=this.thickness;
    for(let i=0;i<t.length;i++){
      const o=3*i;
      inner[o]=mid[o]-t[i]*fn[o];inner[o+1]=mid[o+1]-t[i]*fn[o+1];inner[o+2]=mid[o+2]-t[i]*fn[o+2];
    }
    if(grip) {
      projectFingerPads(inner,grip.contacts);
      if(grip.surfaceContact?.project(inner,null,null,.00135)) projectFingerPads(inner,grip.contacts);
    }
    const ground=bra.floorY;
    if(bra.state!=='on')for(let v=0;v<t.length;v++){
      const y=3*v+1, raise=ground-Math.min(mid[y],inner[y]);
      if(raise>0){mid[y]+=raise;inner[y]+=raise;}
    }
    // The parallel lining shares the outer tangent plane, with inward normals.
    for(let r=0;r<src.length;r++){
      const i=3*src[r],o=3*r;
      this.liningN[o]=-fn[i];this.liningN[o+1]=-fn[i+1];this.liningN[o+2]=-fn[i+2];
      this.liningP[o]=inner[i];this.liningP[o+1]=inner[i+1];this.liningP[o+2]=inner[i+2];
    }
    const start=bra.seamOpen?this.openStart:0, end=bra.seamOpen?this.edges.length:this.closedEnd;
    const out=this.outward;out.fill(0);
    for(let k=start;k<end;k++){
      const e=this.edges[k], a=3*e.a,b=3*e.b;
      const x=mid[b]-mid[a],y=mid[b+1]-mid[a+1],z=mid[b+2]-mid[a+2];
      const nx=fn[a]+fn[b],ny=fn[a+1]+fn[b+1],nz=fn[a+2]+fn[b+2];
      const sx=y*nz-z*ny,sy=z*nx-x*nz,sz=x*ny-y*nx, inv=1/(Math.hypot(sx,sy,sz)||1);
      const i=3*e.i,j=3*e.j,ox=sx*inv,oy=sy*inv,oz=sz*inv;
      out[i]+=ox;out[i+1]+=oy;out[i+2]+=oz;out[j]+=ox;out[j+1]+=oy;out[j+2]+=oz;
    }
    for(let i=0;i<this.rimSrc.length;i++) {
      const v=this.rimSrc[i],o=3*v,j=3*i,r=9*i;
      const inv=1/(Math.hypot(out[j],out[j+1],out[j+2])||1);
      for(let k=0;k<3;k++){
        const n=fn[o+k], side=out[j+k]*inv;
        this.rimP[r+k]=mid[o+k];
        this.rimP[r+3+k]=.5*(mid[o+k]+inner[o+k])+.45*t[v]*side;
        this.rimP[r+6+k]=inner[o+k];
        this.rimN[r+k]=.7071*(n+side);this.rimN[r+3+k]=side;this.rimN[r+6+k]=.7071*(side-n);
      }
      if(bra.state!=='on')this.rimP[r+4]=Math.max(ground,this.rimP[r+4]);
    }
    const rim=this.binding.geometry;
    rim.attributes.position.needsUpdate=true;rim.attributes.normal.needsUpdate=true;
    rim.setDrawRange(12*start,12*(end-start));
    this.lining.geometry.attributes.position.needsUpdate=this.lining.geometry.attributes.normal.needsUpdate=true;
    this.lining.geometry.setDrawRange(0,bra.seamOpen?view.count-view.tied:view.count);
  }
  dispose() {
    for(const mesh of [this.lining,this.binding]) {mesh.geometry.dispose();mesh.material.dispose();}
  }
}

export class BraView {
  constructor(bra, color, samples = 0) {
    this.bra = bra; this.samples = samples; this.dye = { value:0 };
    const A = clothStencil(bra); this.A = A; this.faces = A.faces; this.openFaces = A.faces.slice(0,A.firstSeamFace);
    this.mid = new Float32Array(3 * A.n); this.fn = new Float32Array(3 * A.n); this.allVerts = Uint32Array.from({ length: A.n }, (_, i) => i);
    // Garment bindings name original body vertices. Those keep their indices
    // through subdivision, so each cloth sample can track its own skin patch.
    this.skinVertex = new Int32Array(A.n).fill(-1);
    this.ribContact = new Uint8Array(A.n);
    for (let i = 0; i < A.n; i++) {
      let weight = 0;
      for (let q = A.rowStart[i]; q < A.rowStart[i+1]; q++) {
        const b = 9* A.col[q];
        for (let k = 0; k < 3; k++) {
          const w = A.w[q] * bra.G.bind[b+3+k], v = bra.G.bind[b+k];
          if (w > weight && (bra.H.wide3.mask[v] || bra.bandShift)) {
            weight=w;this.skinVertex[i]=v;this.ribContact[i]=bra.H.mob1[v]<.12;
          }
        }
      }
    }
    this.toBody = new THREE.Matrix4();
    this.nearSkin = new Uint8Array(A.n);
    this.fitted = false;
    this.contactBounds = new THREE.Box3();
    this.clothPoint = new THREE.Vector3();
    // split vertices along UV seams
    const key = new Map(), src = [], uv = [], index = [];
    A.faces.forEach((f, fi) => {
      const c = f.map((v, k) => { const q = A.uvs[fi][k], id = v + '|' + q[0].toFixed(4) + '|' + q[1].toFixed(4); let r = key.get(id); if (r === undefined) { r = src.length; key.set(id, r); src.push(v); uv.push(q[0], q[1]); } return r; });
      for (let k = 1; k < c.length-1; k++) index.push(c[0], c[k], c[k+1]);
    });
    this.src = Uint32Array.from(src); this.count = index.length;
    this.tied = A.faces.slice(A.firstSeamFace).reduce((sum, f) => sum + 3*(f.length-2), 0);
    const g = new THREE.BufferGeometry();
    this.P = new Float32Array(3 * src.length); this.N = new Float32Array(3 * src.length);
    g.setAttribute('position', new THREE.BufferAttribute(this.P, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('normal', new THREE.BufferAttribute(this.N, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('uv', new THREE.BufferAttribute(Float32Array.from(uv), 2));
    g.setAttribute('aStrain', new THREE.BufferAttribute(new Float32Array(src.length), 1).setUsage(THREE.DynamicDrawUsage));
    g.setIndex(index);
    this.geometry = g;
    const { normal, knit, stitches, roughness } = textures(bra.G);
    this.material = new THREE.MeshPhysicalMaterial({ roughness:roughness ? .92 : .68, roughnessMap:roughness, sheen:.48, sheenRoughness:.68, side:THREE.FrontSide, normalMap:normal, normalScale:new THREE.Vector2(.84, .84), polygonOffset:true, polygonOffsetFactor:-2, polygonOffsetUnits:-2, ...FINISH[bra.G.profile] });
    this.material.userData.uShowStrain = { value: 0 };
    this.material.onBeforeCompile = s => {
      s.uniforms.uKnit = { value: knit }; s.uniforms.uStitches = { value: stitches };
      s.fragmentShader = s.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform sampler2D uKnit, uStitches;')
        .replace('#include <color_fragment>', `#include <color_fragment>
          vec3 yarn = texture2D(uKnit, vNormalMapUv * vec2(320.0, 250.0)).rgb;
          #ifdef FABRIC_LACE
            // lace: a finer, fainter cloth stitch (its threads get their own yarn in fabric-detail.js)
            yarn = mix(mix(vec3(0.502, 0.502, 0.44), texture2D(uKnit, vNormalMapUv * vec2(736.0, 575.0)).rgb, 0.6), yarn, fabricSolid);
          #endif
          vec3 seam = texture2D(uStitches, vNormalMapUv).rgb;
          float thread = seam.b - 0.502;
          diffuseColor.rgb *= (0.83 + 0.28 * yarn.b + 0.8 * thread) * (gl_FrontFacing ? 1.0 : 0.86);
          diffuseColor.rgb += 0.045 * max(thread, 0.0);`)
        .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor += (0.5 - yarn.b) * 0.12 - thread * 0.18;')
        .replace('#include <normal_fragment_maps>', THREE.ShaderChunk.normal_fragment_maps.replace(
          'mapN.xy *= normalScale;', 'mapN.xy += (yarn.rg - 0.502) * 1.8 + (seam.rg - 0.502) * 1.65;\nmapN.xy *= normalScale;'));
      applyStrainShader(s, this.material.userData.uShowStrain);
      fabricShader(s);
    };
    fabricDefines(this.material);
    this.material.side = THREE.FrontSide;
    this.mesh = new THREE.Mesh(g, this.material); this.mesh.castShadow = this.mesh.receiveShadow = true; this.mesh.frustumCulled = false;
    this.mesh.name='Garment outer fabric';
    this.group = new THREE.Group(); this.group.add(this.mesh);
    this.shell=new SewnShell(this);
    if (bra.G.alphaMode) {
      openwork(this.material,this);
      openwork(this.shell.lining.material,this);
      this.material.customProgramCacheKey = () => 'openwork outside';
      this.shell.lining.material.customProgramCacheKey = () => 'openwork inside';
      // The lining and outer face describe the same textile. Cast its pattern
      // once; the physical edge binding independently casts a solid shadow.
      this.mesh.customDepthMaterial = new THREE.MeshDepthMaterial({ depthPacking:THREE.RGBADepthPacking, alphaHash:true });
      this.material.shadowSide = THREE.DoubleSide;
      this.shell.lining.castShadow = false;
    }
    this.setColor(color);
    this.update();
  }
  // 'print' shows the asset's own printed fabric; any other value is a solid dye
  colorLining(c) {this.shell.tint(c,this.bra.G.profile);}
  setColor(c) {
    const m = this.material;
    const original = c === 'print';
    m.map = original || this.bra.G.alphaMode ? textures(this.bra.G).print : null;
    m.color.set(original ? '#ffffff' : c);
    this.dye.value = Number(!original);
    m.sheenColor.copy(m.color).lerp(new THREE.Color('#d5d4d1'), .34);
    m.needsUpdate = true; this.colorLining(c);
  }
  setStrainVisible(on) {
    this.material.userData.uShowStrain.value = on ? 1 : 0;
    if (on) this.updateStrain();
  }
  updateStrain() {
    const { bra, geometry, src } = this;
    this.strainBase ??= new Float32Array(bra.n);
    this.strainMid ??= new Float32Array(this.A.n);
    this.strainPeak = measureStrain(this.strainBase, bra.pos, bra.ea, bra.eb, bra.el, bra.broken, bra.es);
    applyRows(this.A, this.strainBase, this.strainMid, 1);
    const attr = geometry.attributes.aStrain;
    for (let r = 0; r < src.length; r++) attr.array[r] = this.strainMid[src[r]];
    this.shell.updateStrain(this.strainMid);
    attr.needsUpdate = true;
  }
  fitToSkin(fingers, bodyMatrix, skin, normals, contact = null) {
    const { bra, A, mid, skinVertex, clothPoint } = this, { faces3, vf3 } = bra.H;
    const box = this.contactBounds;
    if (bra.state === 'off') { box.makeEmpty(); return; }
    const inverse = this.toBody.copy(bodyMatrix).invert();
    if (fingers) {
      box.makeEmpty();
      for (const pad of fingers) box.expandByPoint(clothPoint.copy(pad).applyMatrix4(inverse));
      box.expandByScalar(.065); // upper cup and strap near the gathering hand
      // The glove's tissue ceiling reshapes skin wherever it presses, which can
      // reach past that margin. The fabric there must be refitted to it too.
      contact?.pressedBounds(box, inverse);
    }
    let penetrating = false;
    const firstFit = !this.fitted, slack = bra.bandFit==='loose' || bra.bandFit==='open';
    // An empty box holds no finite point. With an affine inverse, a finite
    // sample stays finite, so distant samples can be skipped before transforming.
    const ie = inverse.elements, skipFar = !firstFit && !slack && box.isEmpty() &&
      ie[3] === 0 && ie[7] === 0 && ie[11] === 0 && ie[15] === 1 && ie.every(Number.isFinite);
    const flat = packedFaces(faces3);
    for (let i = 0; i < A.n; i++) {
      let v = skinVertex[i]; if (v < 0) continue;
      const o = 3*i;
      if (skipFar && !this.nearSkin[i] && Number.isFinite(mid[o]) && Number.isFinite(mid[o+1]) && Number.isFinite(mid[o+2])) continue;
      clothPoint.fromArray(mid,o).applyMatrix4(inverse);
      if (!firstFit && !slack && !this.nearSkin[i] && !box.containsPoint(clothPoint)) continue;
      let attached=true;
      if (bra.state !== 'on') {
        for (let q = A.rowStart[i]; q < A.rowStart[i+1]; q++) if (!bra.attached[A.col[q]]) { attached = false; break; }
        if (!attached && !slack) continue;
      }
      const { x,y,z } = clothPoint;
      let best = (x-skin[3*v])**2 + (y-skin[3*v+1])**2 + (z-skin[3*v+2])**2;
      // Walk the live surface from the last closest point. Staying on connected
      // faces prevents a cup edge from snapping onto the opposite breast or arm.
      if (flat) for (;;) {
        const old = v;
        for (let q = vf3.start[old]; q < vf3.start[old+1]; q++) {
          const f = 4*vf3.list[q];
          for (let c = 0; c < 4; c++) {
            const k = flat[f+c]; if (k < 0) break;
            const j = 3*k, d = (x-skin[j])**2 + (y-skin[j+1])**2 + (z-skin[j+2])**2;
            if (d < best) { best = d; v = k; }
          }
        }
        if (v === old) break;
      }
      else for (;;) {
        const old = v;
        for (let q = vf3.start[old]; q < vf3.start[old+1]; q++) {
          const face = faces3[vf3.list[q]];
          for (const k of face) {
            const j = 3*k, d = (x-skin[j])**2 + (y-skin[j+1])**2 + (z-skin[j+2])**2;
            if (d < best) { best = d; v = k; }
          }
        }
        if (v === old) break;
      }
      skinVertex[i] = v;
      // A slack panel can rest on skin after leaving its original anchor.
      // Correct close contact only, so a freely hanging panel keeps its drape.
      if(!attached && best>.025**2)continue;
      const j = 3*v, nx = normals[j], ny = normals[j+1], nz = normals[j+2];
      const gap = (x-skin[j])*nx + (y-skin[j+1])*ny + (z-skin[j+2])*nz;
      if (firstFit && gap < .006) this.nearSkin[i] = 1;
      const tip = 3 * bra.H.tip[skin[j] >= 0 ? 1 : -1];
      const tipDistance = (skin[j]-skin[tip])**2 + (skin[j+1]-skin[tip+1])**2 + (skin[j+2]-skin[tip+2])**2;
      const clearance = fingers ? .00065 : .00085 + .0013 * Math.exp(-tipDistance/.00020);
      if (gap < clearance) {
        if (gap < 0 && box.containsPoint(clothPoint)) penetrating = true;
        const side=skin[j]>=0?0:1;
        const lift=attached && bra.coverage[side]<.995 && !this.ribContact[i] ? Math.min(.001,clearance-gap) : clearance-gap;
        clothPoint.set(x+lift*nx,y+lift*ny,z+lift*nz).applyMatrix4(bodyMatrix).toArray(mid,o);
      }
    }
    this.fitted = true;
    // Tissue continues to move after release. Stop tracking the patch once
    // its fitted cloth no longer penetrates the relaxing surface.
    if (!fingers && !penetrating) box.makeEmpty();
  }
  // Some sports tops span a highly curved area with a single face. Vertex-only
  // clearance misses a skin apex lying between its corners. Fit the face itself.
  fitCupFront(bodyMatrix, skin) {
    const inv = this.toBody.copy(bodyMatrix).invert(), mid = this.mid, point = this.clothPoint;
    this.frontCups ??= new Map();
    for (const side of [-1, 1]) {
      if (this.bra.coverage[side>0?0:1]<.995) continue;
      const t = 3*this.bra.H.tip[side], cx=skin[t], cy=skin[t+1], cz=skin[t+2];
      let patch = this.frontCups.get(side);
      if (!patch) {
        const near = new Uint8Array(this.A.n);
        for (let v=0; v<near.length; v++) {
          point.fromArray(mid,3*v).applyMatrix4(inv);
          if (Math.hypot(point.x-cx,point.y-cy) < .075 && Math.abs(point.z-cz) < .06) near[v]=1;
        }
        const verts=[];
        for (let v=0; v<near.length; v++) if (near[v]) verts.push(v);
        patch = { faces:this.faces.filter(f=>f.every(v=>near[v])), verts:Uint32Array.from(verts), relative:new Float64Array(3*near.length) };
        this.frontCups.set(side,patch);
      }
      // Cloth positions relative to the apex, in body space, indexed by cloth vertex.
      const R=patch.relative;
      for (const v of patch.verts) {
        point.fromArray(mid,3*v).applyMatrix4(inv); R[3*v]=point.x-cx; R[3*v+1]=point.y-cy; R[3*v+2]=point.z-cz;
      }
      let top=-Infinity, influence=0;
      const weight=v=>Math.exp(-(R[3*v]*R[3*v]+R[3*v+1]*R[3*v+1])/.0008);
      for (const f of patch.faces) {
        const a=3*f[0], ax=R[a], ay=R[a+1], az=R[a+2];
        for(let k=1;k+1<f.length;k++){
          const b=3*f[k], c=3*f[k+1];
          const dx=R[b]-ax, dy=R[b+1]-ay, ex=R[c]-ax, ey=R[c+1]-ay, det=dx*ey-dy*ex;
          if(det<=1e-12)continue;
          const u=(ay*ex-ax*ey)/det, v=(ax*dy-ay*dx)/det, w=1-u-v;
          if(Math.min(u,v,w)<-1e-6)continue;
          const z=az*w+R[b+2]*u+R[c+2]*v;
          if(z>top){top=z;influence=weight(f[0])*w+weight(f[k])*u+weight(f[k+1])*v;}
        }
      }
      if(top>=.0015 || top<-.04 || influence<.05)continue;
      const lift=(.0015-top)/influence, e=bodyMatrix.elements;
      for(const v of patch.verts) {
        const d=lift*weight(v), o=3*v;
        mid[o]+=e[8]*d;mid[o+1]+=e[9]*d;mid[o+2]+=e[10]*d;
      }
    }
  }
  // Keep the relaxed tissue underneath the actual folded cloth, including
  // between its simulation particles. The chart follows the grip, not the camera.
  fitSkinLayer(grip, bodyMatrix, skin, verts) {
    if (!grip || this.bra.state === 'off' || this.contactBounds.isEmpty()) return false;
    // The contact bounds enclose pad centres and their surrounding tissue.
    // The cloth also spans the actual pad radii beyond those centres.
    const padRadius=Math.max(...grip.contacts.map(pad=>pad.r));
    this.layerBounds??=new THREE.Box3();
    const box=this.layerBounds.copy(this.contactBounds).expandByScalar(padRadius);
    const inv=this.toBody.copy(bodyMatrix).invert(), p=this.clothPoint;
    const axes=[grip.tangent,grip.bitangent,grip.normal].map(a=>new THREE.Vector3().copy(a).transformDirection(inv));
    const [u,v,n]=axes, scale=900;
    let u0=Infinity,v0=Infinity,u1=-Infinity,v1=-Infinity;
    for(const pad of grip.contacts) {
      p.copy(pad).applyMatrix4(inv); const x=p.dot(u),y=p.dot(v);
      u0=Math.min(u0,x);u1=Math.max(u1,x);v0=Math.min(v0,y);v1=Math.max(v1,y);
    }
    const margin=.066+padRadius;
    u0-=margin;v0-=margin;u1+=margin;v1+=margin;
    const w=Math.ceil((u1-u0)*scale)+1,h=Math.ceil((v1-v0)*scale)+1;
    const chart=this.projected ??= new Float32Array(this.mid.length);
    if(!this.cupDepth || this.cupDepth.length<w*h) {
      this.cupDepth=new Float32Array(w*h);this.outerDepth=new Float32Array(w*h);
    }
    const inner=this.cupDepth,outer=this.outerDepth;inner.fill(Infinity,0,w*h);outer.fill(-Infinity,0,w*h);
    for(let i=0;i<this.A.n;i++) {
      const o=3*i;p.fromArray(this.shell.inner,o).applyMatrix4(inv);
      chart[o]=(p.dot(u)-u0)*scale;chart[o+1]=(p.dot(v)-v0)*scale;
      let worn=box.containsPoint(p);
      if(worn && this.bra.state==='loose'){
        // A single released tie marks the entire garment loose. Keep the
        // constraint on material still seated here and free the peeled panel.
        let attached=0;
        for(let j=this.A.rowStart[i];j<this.A.rowStart[i+1];j++)attached+=this.A.w[j]*this.bra.attached[this.A.col[j]];
        worn=attached>=.5;
      }
      chart[o+2]=worn ? p.dot(n) : NaN;
    }
    function triangle(a,b,c) {
      const i=3*a,j=3*b,k=3*c, x=chart[i],y=chart[i+1],z=chart[i+2];
      if(!Number.isFinite(z+chart[j+2]+chart[k+2]))return;
      const ux=chart[j]-x,uy=chart[j+1]-y,vx=chart[k]-x,vy=chart[k+1]-y,det=ux*vy-uy*vx;
      if(Math.abs(det)<.0001)return;
      const left=Math.max(0,Math.ceil(x+Math.min(0,ux,vx))),right=Math.min(w-1,Math.floor(x+Math.max(0,ux,vx)));
      const low=Math.max(0,Math.ceil(y+Math.min(0,uy,vy))),high=Math.min(h-1,Math.floor(y+Math.max(0,uy,vy)));
      for(let yy=low;yy<=high;yy++)for(let xx=left;xx<=right;xx++){
        const s=((xx-x)*vy-(yy-y)*vx)/det,t=((yy-y)*ux-(xx-x)*uy)/det;
        if(s<0||t<0||s+t>1)continue;
        const id=yy*w+xx,d=z+s*(chart[j+2]-z)+t*(chart[k+2]-z);
        inner[id]=Math.min(inner[id],d);outer[id]=Math.max(outer[id],d);
      }
    }
    for(const f of this.faces) {
      if(this.skinVertex[f[0]]<0)continue;
      triangle(f[0],f[1],f[2]);if(f.length===4)triangle(f[0],f[2],f[3]);
    }
    let changed=false;
    for(const k of verts) {
      const o=3*k;p.fromArray(skin,o);if(!box.containsPoint(p))continue;
      const x=Math.round((p.dot(u)-u0)*scale),y=Math.round((p.dot(v)-v0)*scale),d=p.dot(n);
      let top=Infinity;
      // Smallest adjacent sample accounts for the skin triangle which can span
      // a narrow fold. Ignore a far, unrelated piece of fabric across the chest.
      for(let j=Math.max(0,y-2);j<=Math.min(h-1,y+2);j++)for(let i=Math.max(0,x-2);i<=Math.min(w-1,x+2);i++){
        const q=j*w+i,val=d-inner[q]>.045 ? outer[q] : inner[q];
        if(d-val<=.045)top=Math.min(top,val);
      }
      const push=d-top+.001;
      if(push>0) {skin[o]-=n.x*push;skin[o+1]-=n.y*push;skin[o+2]-=n.z*push;changed=true;}
    }
    return changed;
  }
  // A stretched triangle can cross a knuckle even when its three corners
  // are clear. Carry the centroid correction back to the same triangle.
  fitClothFaces(contact, fingers) {
    if (!this.contactTriangles) {
      this.contactTriangles = Uint32Array.from(this.geometry.index.array, r=>this.src[r]);
      this.faceCenters = new Float32Array(this.contactTriangles.length);
      this.centerFaces = new Uint32Array(this.contactTriangles.length/3);
      this.cornerCorrection = new Float32Array(this.A.n);
    }
    const index=this.contactTriangles, centers=this.faceCenters, which=this.centerFaces;
    const mid=this.mid, correction=this.cornerCorrection, n=contact.n, p=this.clothPoint, box=this.contactBounds;
    let count=0;
    for(let i=0;i<index.length;i+=3) {
      if(this.skinVertex[index[i]]<0)continue;
      const a=3*index[i],b=3*index[i+1],c=3*index[i+2];
      p.set((mid[a]+mid[b]+mid[c])/3,(mid[a+1]+mid[b+1]+mid[c+1])/3,(mid[a+2]+mid[b+2]+mid[c+2])/3);
      if(box.containsPoint(p.applyMatrix4(this.toBody)))which[count++]=i;
    }
    const probes=centers.subarray(0,3*count);
    for (let step=0;step<6;step++) {
      for(let j=0;j<count;j++) {
        const i=which[j],a=3*index[i],b=3*index[i+1],c=3*index[i+2],q=3*j;
        for(let axis=0;axis<3;axis++)centers[q+axis]=(mid[a+axis]+mid[b+axis]+mid[c+axis])/3;
      }
      // Neighbouring triangles of a worn sheet must leave the same side of a finger.
      // Independent shortest exits make a shared edge alternate across the glove.
      if(!contact.project(probes,null,null,.00135,null,true))break;
      correction.fill(0);let hits=0;
      for(let j=0;j<count;j++){
        const i=which[j], a=3*index[i], b=3*index[i+1], c=3*index[i+2], q=3*j;
        const d=(centers[q]-(mid[a]+mid[b]+mid[c])/3)*n.x +
          (centers[q+1]-(mid[a+1]+mid[b+1]+mid[c+1])/3)*n.y +
          (centers[q+2]-(mid[a+2]+mid[b+2]+mid[c+2])/3)*n.z;
        if(Math.abs(d)<.00004)continue;
        hits++;
        const centreZ=centers[q]*n.x+centers[q+1]*n.y+centers[q+2]*n.z-d;
        for(let k=0;k<3;k++) {
          const v=index[i+k],o=3*v,move=contact.sheetCorner(mid[o],mid[o+1],mid[o+2],centreZ,d,.00135);
          if(Math.abs(move)>Math.abs(correction[v]))correction[v]=move;
        }
      }
      if(!hits)break;
      for(let i=0;i<correction.length;i++)if(correction[i]){
        const d=correction[i],o=3*i;mid[o]+=n.x*d;mid[o+1]+=n.y*d;mid[o+2]+=n.z*d;
      }
      projectFingerPads(mid,fingers);contact.project(mid,null,null,.00135,null,true);
    }
  }
  update(grip, bodyMatrix, skin, normals) {
    const { bra, P, N, fn, mid, src } = this;
    const fingers = grip?.contacts;
    applyRows(this.A, bra.pos, mid);
    // Fit is specified on the cloth midplane; place its outer face half a
    // textile thickness above it, before resolving any contact.
    accumulateNormals(bra.seamOpen?this.openFaces:this.faces, null, mid, fn, this.allVerts);
    for(let v=0;v<this.A.n;v++) {
      const o=3*v,t=.5*this.shell.thickness[v];
      mid[o]+=t*fn[o];mid[o+1]+=t*fn[o+1];mid[o+2]+=t*fn[o+2];
    }
    if (bodyMatrix && bra.state !== 'off') this.fitToSkin(fingers, bodyMatrix, skin, normals, grip?.surfaceContact);
    if (bodyMatrix && bra.state === 'on' && !fingers) this.fitCupFront(bodyMatrix, skin);
    if (fingers) projectFingerPads(mid, fingers);
    if (grip?.surfaceContact) {
      grip.surfaceContact.project(mid, null, null, .00135);
      if (bra.state !== 'off') this.fitClothFaces(grip.surfaceContact, fingers);
      // The facet pass moves shared corners. Clear the pads again before deriving the lining.
      projectFingerPads(mid, fingers);
    }
    accumulateNormals(bra.seamOpen?this.openFaces:this.faces, null, mid, fn, this.allVerts);
    this.shell.update(this,grip);
    for (let r = 0; r < src.length; r++) { const o = 3 * src[r], i = 3 * r; P[i] = mid[o]; P[i + 1] = mid[o + 1]; P[i + 2] = mid[o + 2]; N[i] = fn[o]; N[i + 1] = fn[o + 1]; N[i + 2] = fn[o + 2]; }
    this.geometry.attributes.position.needsUpdate = this.geometry.attributes.normal.needsUpdate = true;
    this.geometry.setDrawRange(0, bra.seamOpen ? this.count - this.tied : this.count);
    if (this.material.userData.uShowStrain.value) this.updateStrain();
  }
  dispose() {this.shell.dispose();this.mesh.customDepthMaterial?.dispose();this.geometry.dispose();this.material.dispose();}
}
