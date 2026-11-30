// Sheer knit hosiery: a thin layer of nylon loops over the skin.
//
// Optical depth. The texture alpha a0 is one layer's coverage seen face-on, so
// its optical depth is -ln(1 - a0); the density slider scales it. A line of
// sight through the layer at angle θ to the normal crosses 1/cosθ as much yarn,
// so the coverage seen is 1 - exp(-τ / cosθ): sheer where the leg faces the
// camera, dense toward the silhouette. The 1/cosθ path averages π/2 across a
// cylinder in view; face-on depth is scaled by 0.8 so the slider's coverage
// across a leg stays close to what it was before the path term.
//
// Measured stretch thins the knit: the yarn per unit area falls with the area
// stretch of the worn surface. Two real measurements feed it:
// - aStretch, the area of each refined vertex's faces on this body relative to the
//   same garment fitted to the standard figure (thicker legs stretch the knit);
// - vStrain, the simulation's live edge strain while the hand pulls the fabric.
//
// Nylon gloss is an anisotropic specular whose broad axis runs along the leg
// (world vertical projected onto the surface), so highlights stretch into the
// long soft band typical of stockings. The knit is drawn as jersey loops whose
// contrast fades to its mean once a loop is smaller than a pixel.
import * as THREE from 'three';
import { applyStrainShader, patchShader } from './strain.js';
import { fitGarment } from './human.js';
import { applyRows } from './subdiv.js';

const WALE = .00065, COURSE = .00048; // metres per loop, slightly enlarged so close views resolve them

// layer: the Legwear under construction (refined pattern, fitted rest, density and strain uniforms, runs).
export function makeHosieryMaterial(layer, geometry, { map, normalMap }) {
  const { stretch, perU, perV } = measureKnit(layer);
  const m = new THREE.MeshPhysicalMaterial({
    map, normalMap, normalScale: new THREE.Vector2(.68, .68), color: '#22252a',
    roughness: .36, anisotropy: .7, specularIntensity: .5, sheen: .3, sheenColor: '#6e7584', sheenRoughness: .5,
    side: THREE.FrontSide, transparent: true, depthWrite: false, alphaTest: .015,
  });
  const uniforms = { uDensity: layer.density, uKnit: { value: new THREE.Vector2(perU / WALE, perV / COURSE) } };
  m.onBeforeCompile = shader => {
    applyStrainShader(shader, layer.strainUniform);
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = patchShader(shader.vertexShader, [
      ['#include <common>', '#include <common>\nattribute float aStretch; varying float vStretch;'],
      ['#include <begin_vertex>', '#include <begin_vertex>\nvStretch = aStretch;'],
    ], 'hosiery');
    shader.fragmentShader = patchShader(shader.fragmentShader, [
      ['#include <common>', `#include <common>
uniform float uDensity; uniform vec2 uKnit; varying float vStretch;
float knitHash( float n ) { return fract( sin( n * 91.3458 ) * 47453.5453 ); }`],
      ['#include <map_fragment>', `#include <map_fragment>
  // Jersey loops: two yarn legs per stitch lean into a V; courses stagger slightly.
  vec2 knit = vMapUv * uKnit;
  vec2 cell = fract( knit ) - 0.5;
  float row = floor( knit.y );
  float leg = abs( abs( cell.x ) - ( 0.22 - 0.16 * cell.y ) );
  float footprint = max( fwidth( knit.x ), fwidth( knit.y ) );
  float yarn = 1.0 - smoothstep( 0.09 - footprint, 0.09 + footprint, leg );
  float resolved = 1.0 - smoothstep( 0.35, 0.7, footprint );
  float loops = mix( 1.0, ( 0.45 + 1.4 * yarn ) / 0.95, resolved ) * ( 1.0 + 0.10 * ( knitHash( row ) - 0.5 ) );
  diffuseColor.rgb *= mix( 1.0, 0.9 + 0.2 * yarn, resolved );
  float depth = - log( max( 1.0 - diffuseColor.a, 1e-4 ) ) * uDensity * 0.8;
  depth *= loops / ( max( vStretch, 0.25 ) * pow( 1.0 + clamp( vStrain, 0.0, 1.0 ), 1.5 ) );
  diffuseColor.a = uShowStrain > 0.5 ? 0.96 : 1.0 - exp( - depth );`],
      ['#include <lights_physical_fragment>', `#include <lights_physical_fragment>
  #ifdef USE_SHEEN
    material.sheenColor *= 0.4 + 0.6 * diffuseColor.rgb; // dyed fibre: a black knit glints grey, not silver
  #endif
  {
    vec3 along = ( viewMatrix * vec4( 0.0, 1.0, 0.0, 0.0 ) ).xyz;
    along -= normal * dot( normal, along );
    if ( dot( along, along ) > 1e-4 ) {
      material.anisotropyT = normalize( along );
      material.anisotropyB = cross( normal, material.anisotropyT );
    }
  }`],
      ['#include <opaque_fragment>', `
  if ( uShowStrain < 0.5 ) {
    float facing = max( abs( dot( nonPerturbedNormal, geometryViewDir ) ), 0.15 );
    float faceOn = diffuseColor.a;
    diffuseColor.a = 1.0 - pow( 1.0 - min( faceOn, 0.9999 ), 1.0 / facing );
    // Fibres reflect where they are, but a glancing highlight reads across the gaps too.
    outgoingLight += totalSpecular * ( inversesqrt( max( diffuseColor.a, 0.02 ) ) - 1.0 );
  }
  #include <opaque_fragment>`],
    ], 'hosiery');
    layer.runs?.shader(shader);
  };
  m.customProgramCacheKey = () => 'hosiery-sheer';
  geometry.setAttribute('aStretch', new THREE.BufferAttribute(stretch, 1));
  return m;
}

// Per render vertex area stretch against the standard figure, and the metres
// per unit of u (around the leg) and v (along it) of the pattern.
function measureKnit(layer) {
  const F = layer.fine, src = layer.src, worn = layer.fineRest;
  const donor = applyRows(F, applyRows(layer.mid, fitGarment(layer.asset, layer.H.standard.base0), new Float32Array(3 * layer.mid.n)), new Float32Array(3 * F.n));
  const wornArea = new Float32Array(F.n), donorArea = new Float32Array(F.n), du = [], dv = [];
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), e1 = new THREE.Vector3(), e2 = new THREE.Vector3();
  const area = (P, i, j, k) => e1.subVectors(b.fromArray(P, 3 * j), a.fromArray(P, 3 * i)).cross(e2.subVectors(c.fromArray(P, 3 * k), a)).length() / 2;
  F.faces.forEach((face, fi) => {
    for (let t = 1; t + 1 < face.length; t++) {
      const i = face[0], j = face[t], k = face[t + 1];
      for (const [P, out] of [[worn, wornArea], [donor, donorArea]]) {
        const s = area(P, i, j, k) / 3; out[i] += s; out[j] += s; out[k] += s;
      }
      // Pattern Jacobian of this triangle: metres per unit u and per unit v.
      const [u0, v0] = F.uvs[fi][0], [u1, v1] = F.uvs[fi][t], [u2, v2] = F.uvs[fi][t + 1];
      const det = (u1 - u0) * (v2 - v0) - (u2 - u0) * (v1 - v0);
      if (Math.abs(det) < 1e-12) continue;
      a.fromArray(worn, 3 * i); e1.fromArray(worn, 3 * j).sub(a); e2.fromArray(worn, 3 * k).sub(a);
      const dPdu = e1.clone().multiplyScalar(v2 - v0).addScaledVector(e2, -(v1 - v0)).divideScalar(det);
      const dPdv = e2.clone().multiplyScalar(u1 - u0).addScaledVector(e1, -(u2 - u0)).divideScalar(det);
      du.push(dPdu.length()); dv.push(dPdv.length());
    }
  });
  const median = list => list.sort((x, y) => x - y)[list.length >> 1] || 1;
  const stretch = Float32Array.from(src, v => donorArea[v] > 1e-12 ? THREE.MathUtils.clamp(wornArea[v] / donorArea[v], .5, 3) : 1);
  return { stretch, perU: median(du), perV: median(dv) };
}
