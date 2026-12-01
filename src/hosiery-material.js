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
//
// Patterned hose (fishnet, lace) is knitted as a tube: a fixed number of wales
// around the leg and courses running down it. measureTube recovers those tube
// coordinates from the worn mesh, so the pattern wraps without a seam, its cells
// widen with the leg (large at the thigh, small at the ankle) and follow the
// stocking round the heel to the toe. The shader measures the cells against the
// rendered surface, so the body's stretch and a live pull open the mesh further.
import * as THREE from 'three';
import { applyStrainShader, patchShader } from './strain.js';
import { fabricShader } from './fabric-detail.js';
import { accumulateNormals, fitGarment, footFrame, footToes, toeRoot, restOf } from './human.js';
import { applyRows } from './subdiv.js';

const WALE = .00065, COURSE = .00048; // metres per loop, slightly enlarged so close views resolve them

// cells: repeats around a 36 cm calf (kept on every figure: a fuller leg stretches the same knit);
// yarn: half-width in metres; ply: twists per cell side. Lace: hexagonal tulle cells, motif every 25 cells.
export const HOSE_PATTERNS = {
  none: null,
  small: { net: 1, cells: 72, yarn: .00027, ply: 4 },
  medium: { net: 1, cells: 40, yarn: .00037, ply: 7 },
  large: { net: 1, cells: 22, yarn: .0005, ply: 11 },
  lace: { net: 2, cells: 200, yarn: .00006, ply: 0 },
};
const CALF = .36, DENSITY = .30 + 2.75 * .65 * .65; // circumference of a square cell; the density the yarn widths are given at
// The pattern starts below the welt each asset's texture draws (lace top, waistband): the texture v
// where it turns plain, and a second v for the u range of a panel whose band was laid out lower
// (the pantyhose's centre panel).
const WELT = { 'sheer-stockings': [.8275, 0, 0, 0], 'pantyhose-01': [.8625, .532, .663, .845] };
// The reinforced toe and heel: knitted denser (the toe slider, 0 a sheer toe, 1 a dense one). The toe covers the
// toes to their root (human.js toeRoot): over the top a few millimetres behind the clefts (ROOT), underneath at
// the crease, slanting with the line of the clefts; the heel is a patch HEEL metres along the sole and up the back,
// its corner rounded (footKnit: per refined vertex, metres from the toe's edge (inside negative), along the foot
// from the heel and above the floor).
const ROOT = .004, HEEL = [.062, .056], ROUND = .022;
const FOOT_FRAGMENT = `
  vec2 heelQ = vFoot.yz - vec2( ${(HEEL[0] - ROUND).toFixed(4)}, ${(HEEL[1] - ROUND).toFixed(4)} );
  float footD = min( vFoot.x, length( max( heelQ, 0.0 ) ) + min( max( heelQ.x, heelQ.y ), 0.0 ) - ${ROUND.toFixed(4)} );
  float footIn = 1.0 - smoothstep( - 0.0015, 0.0015, footD );
  // its last course: a denser row along the edge
  float footEdge = exp( - footD * footD / 4e-7 );
  float footKnit = uToe * ( footIn + 0.5 * footEdge );`;

const NET_COMMON = `
uniform float uNetCells, uNetYarn, uNetPly; uniform vec4 uNetWelt; varying vec3 vNet0, vNet1; varying float vNetSide;`;
// In: diffuseColor with the sheer knit's alpha. Out: diffuseColor, and for later chunks netTilt (a
// tangent lean of the normal), netYarnDir (the surface gradient across the top yarn, for its
// anisotropic glint) and netGaps (how much of the sheer knit's between-fibre glint remains).
const NET_FRAGMENT = `
  vec3 netTilt = vec3( 0.0 ), netYarnDir = vec3( 0.0 );
  float netGaps = 1.0;
  if ( uShowStrain < 0.5 ) {
    vec3 vNet = vNetSide < 0.0 ? vNet1 : vNet0;
    vec3 n = normalize( vNormal ), px = dFdx( - vViewPosition ), py = dFdy( - vViewPosition );
    vec3 r1 = cross( py, n ), r2 = cross( n, px );
    float det = dot( px, r1 );
    det = abs( det ) < 1e-14 ? 1e-14 : det;
    // Wales: the angle about the tube's axis, differentiated analytically so its wrap leaves no seam.
    float rr = max( dot( vNet.xy, vNet.xy ), 1e-12 );
    vec2 c = uNetCells * vec2( atan( vNet.y, vNet.x ) * 0.15915494, vNet.z );
    vec2 cx = uNetCells * vec2( ( vNet.x * dFdx( vNet.y ) - vNet.y * dFdx( vNet.x ) ) / rr * 0.15915494, dFdx( vNet.z ) );
    vec2 cy = uNetCells * vec2( ( vNet.x * dFdy( vNet.y ) - vNet.y * dFdy( vNet.x ) ) / rr * 0.15915494, dFdy( vNet.z ) );
    vec3 gu = ( r1 * cx.x + r2 * cy.x ) / det, gv = ( r1 * cx.y + r2 * cy.y ) / det; // cells per metre of the drawn surface
    float pxM = max( length( px ), length( py ) );
    // Yarn half-width: the density slider thickens it, stretch (the body's and a live pull) thins it,
    // and a round cord seen obliquely covers more of the surface behind it.
    float yarnW = uNetYarn * sqrt( uDensity / ${DENSITY.toFixed(6)} ) * inversesqrt( max( vStretch, 0.25 ) * ( 1.0 + clamp( vStrain, 0.0, 1.0 ) ) )
      * inversesqrt( max( abs( dot( n, normalize( vViewPosition ) ) ), 0.2 ) );
    float welt = vMapUv.x > uNetWelt.y && vMapUv.x < uNetWelt.z ? uNetWelt.w : uNetWelt.x;
    float mask = 1.0 - smoothstep( welt - fwidth( vMapUv.y ), welt, vMapUv.y );
    #ifdef HOSE_FOOT
      // a net gives way to the plain reinforced knit once the toe is knitted dense at all
      mask *= 1.0 - smoothstep( 0.1, 0.35, uToe ) * max( footIn, footEdge );
    #endif
    float cover, shade = 1.0, res;
    #if HOSE_NET == 1
      // Fishnet: two families of diagonal yarns, a = u + v and b = u - v, knotted where they cross.
      float a = c.x + c.y, b = c.x - c.y;
      vec3 ga = gu + gv, gb = gu - gv;
      float la = max( length( ga ), 1e-6 ), lb = max( length( gb ), 1e-6 );
      float fa = max( abs( cx.x + cx.y ) + abs( cy.x + cy.y ), 1e-6 ), fb = max( abs( cx.x - cx.y ) + abs( cy.x - cy.y ), 1e-6 );
      float wa = yarnW * la, wb = yarnW * lb, sa = fract( a + 0.5 ) - 0.5, sb = fract( b + 0.5 ) - 0.5;
      res = 1.0 - smoothstep( 0.3, 0.6, max( fa, fb ) );
      float ca = 1.0 - smoothstep( wa - 0.5 * fa, wa + 0.5 * fa, abs( sa ) );
      float cb = 1.0 - smoothstep( wb - 0.5 * fb, wb + 0.5 * fb, abs( sb ) );
      vec3 ta = ga / la, tb = gb / lb;
      float cosab = clamp( dot( ta, tb ), -0.95, 0.95 );
      float na = sa / la, nb = sb / lb;
      vec3 toNode = ( ( na - cosab * nb ) * ta + ( nb - cosab * na ) * tb ) / ( 1.0 - cosab * cosab );
      float knotR = 1.75 * yarnW, knotD = length( toNode );
      float ck = 1.0 - smoothstep( knotR - pxM, knotR + pxM, knotD );
      // Below a pixel per cell the net is its mean coverage: no moire, no shimmer.
      float mean = 1.0 - ( 1.0 - min( 2.0 * wa, 1.0 ) ) * ( 1.0 - min( 2.0 * wb, 1.0 ) );
      cover = 0.97 * mix( mean, max( 1.0 - ( 1.0 - ca ) * ( 1.0 - cb ), ck ), res );
      // Round, plied cords: the normal leans across the yarn on top and domes over the knot.
      float ha = clamp( sa / max( wa, 1e-5 ), -1.0, 1.0 ), hb = clamp( sb / max( wb, 1e-5 ), -1.0, 1.0 );
      bool aTop = abs( ha ) < abs( hb );
      float h = aTop ? ha : hb;
      vec3 across = ( aTop ? ta : tb ) * h, along = aTop ? tb - ta * cosab : ta - tb * cosab;
      float twist = sin( 6.2831853 * uNetPly * ( aTop ? b : a ) ) * ( 1.0 - h * h );
      float knot = smoothstep( 1.1 * knotR, 0.55 * knotR, knotD );
      netTilt = res * mix( 0.8 * across + 0.2 * twist * normalize( along ), 0.8 * toNode / knotR, knot );
      netYarnDir = res * ( 1.0 - knot ) * ( aTop ? ta : tb );
      shade = mix( 1.0, mix( 0.55 + 0.45 * sqrt( 1.0 - h * h ), 1.0, knot ) * ( 1.0 + 0.06 * twist ), res );
    #else
      // Lace: hexagonal tulle of fine threads, with corded flowers, buds and a vine worked into it.
      vec2 hs = vec2( 1.0, 1.7320508 );
      vec4 hc = floor( vec4( c, c - vec2( 0.5, 1.0 ) ) / hs.xyxy ) + 0.5;
      vec4 hq = vec4( c - hc.xy * hs, c - ( hc.zw + 0.5 ) * hs );
      vec2 q = abs( dot( hq.xy, hq.xy ) < dot( hq.zw, hq.zw ) ? hq.xy : hq.zw );
      float toThread = 0.5 - max( dot( q, hs * 0.5 ), q.x );
      float f = max( abs( cx.x ) + abs( cy.x ), abs( cx.y ) + abs( cy.y ) ) + 1e-6; // cells per pixel
      float tw = yarnW * length( gu );
      res = 1.0 - smoothstep( 0.25, 0.6, f );
      float tulle = mix( 1.0 - pow( max( 1.0 - 2.0 * tw, 0.0 ), 2.0 ), 1.0 - smoothstep( tw - 0.5 * f, tw + 0.5 * f, toThread ), res );
      // Motifs on a brick repeat (25 cells, so 8 round the leg), each flower turned and sized by its own hash.
      const float K = 25.0, KV = 22.0;
      float row = floor( c.y / KV ), shift = mod( row, 2.0 ) * 0.5 * K;
      float hash = fract( sin( mod( floor( ( c.x - shift ) / K ), 8.0 ) * 12.9898 + row * 78.233 ) * 43758.5453 );
      vec2 m = vec2( mod( c.x - shift, K ) - 0.5 * K, c.y - ( row + 0.5 ) * KV );
      float ang = atan( m.y, m.x ) + 1.2566 * hash, rad = length( m ), R = 5.6 + 1.4 * hash;
      float dFlower = rad - R * ( 0.42 + 0.58 * sqrt( abs( cos( 2.5 * ang ) ) ) ), dHeart = rad - 0.26 * R;
      vec2 bm = vec2( abs( m.x ) - 0.5 * K, m.y );
      float dBud = length( bm ) - 2.6 * ( 0.55 + 0.45 * pow( abs( cos( 1.5 * atan( bm.y, bm.x ) + 1.5708 ) ), 0.7 ) );
      float wave = 6.2831853 / K, amp = 3.8;
      float dVine = abs( m.y - amp * sin( wave * m.x ) ) * inversesqrt( 1.0 + pow( amp * wave * cos( wave * m.x ), 2.0 ) );
      vec2 lq = vec2( abs( m.x ) - 0.25 * K - 0.6, m.y * sign( m.x ) - amp - 1.6 );
      lq = mat2( 0.83, 0.56, -0.56, 0.83 ) * lq;
      float dLeaf = ( length( lq / vec2( 0.95, 2.3 ) ) - 1.0 ) * 0.95;
      float aa = 0.5 * f, cord = 5.0 * tw;
      float inFlower = 1.0 - smoothstep( -aa, aa, dFlower ), inBud = 1.0 - smoothstep( -aa, aa, dBud );
      float inLeaf = 1.0 - smoothstep( -aa, aa, dLeaf ), inHeart = 1.0 - smoothstep( -aa, aa, dHeart );
      // Cloth-stitch fill: a fine grid, denser than the tulle; each petal and leaf keeps an open vein.
      float fs = 3.0 * f, grid = min( abs( fract( 3.0 * c.x ) - 0.5 ), abs( fract( 3.0 * c.y ) - 0.5 ) );
      float cloth = mix( 0.59, 1.0 - smoothstep( 0.18 - 0.5 * fs, 0.18 + 0.5 * fs, grid ), 1.0 - smoothstep( 0.25, 0.6, fs ) );
      float vein = ( 1.0 - smoothstep( 0.18 - aa, 0.18 + aa, rad * abs( sin( 2.5 * ang ) ) / 2.5 ) ) * step( 0.36 * R, rad ) * step( rad, 0.8 * R );
      vein = max( vein * inFlower, inLeaf * ( 1.0 - smoothstep( 0.15 - aa, 0.15 + aa, abs( lq.x ) ) ) * step( abs( lq.y ), 1.7 ) );
      float fill = max( max( inFlower, inBud ), inLeaf ) * ( 0.55 + 0.35 * cloth ) * ( 1.0 - 0.6 * vein );
      float outside = 1.0 - max( max( inFlower, inBud ), inLeaf );
      float cords = max( max( 1.0 - smoothstep( cord - aa, cord + aa, abs( dFlower ) ), 1.0 - smoothstep( cord - aa, cord + aa, abs( dHeart ) ) ),
        max( max( 1.0 - smoothstep( 0.8 * cord - aa, 0.8 * cord + aa, abs( dBud ) ), 1.0 - smoothstep( 0.7 * cord - aa, 0.7 * cord + aa, abs( dLeaf ) ) ),
          ( 1.0 - smoothstep( 0.8 * cord - aa, 0.8 * cord + aa, dVine ) ) * outside ) );
      cover = max( max( tulle, fill ), max( cords, 0.95 * inHeart ) );
      // The cords stand proud of the tulle.
      float relief = cords * 1.6 * cord / max( length( gu ), 1e-6 ) * smoothstep( 1.0, 3.0, cord / f );
      netTilt = - ( r1 * dFdx( relief ) + r2 * dFdy( relief ) ) / det;
      netTilt *= min( 1.0, 0.8 * inversesqrt( max( dot( netTilt, netTilt ), 1e-8 ) ) );
      shade = 1.0 - 0.1 * fill * ( 1.0 - cords );
    #endif
    // Pantyhose: the two leg tubes are sewn up the centre.
    float seam = 1.0 - smoothstep( 0.0011 - pxM, 0.0011 + pxM, abs( vNetSide ) );
    diffuseColor.a = max( mix( diffuseColor.a, cover, mask ), 0.95 * seam );
    diffuseColor.rgb *= mix( 1.0, shade, mask );
    netTilt *= mask * ( 1.0 - seam ); netYarnDir *= mask * ( 1.0 - seam );
    netGaps = 1.0 - mask * res;
  }`;

// layer: the Legwear under construction (refined pattern, fitted rest, density and strain uniforms, runs).
export function makeHosieryMaterial(layer, geometry, { map, normalMap }) {
  const stretch = measureStretch(layer, layer.fineRest), { perU, perV } = knitScale(layer);
  const m = new THREE.MeshPhysicalMaterial({
    map, normalMap, normalScale: new THREE.Vector2(.68, .68), color: '#22252a',
    roughness: .36, anisotropy: .7, specularIntensity: .5, sheen: .3, sheenColor: '#6e7584', sheenRoughness: .5,
    side: THREE.FrontSide, transparent: true, depthWrite: false, alphaTest: .015,
  });
  const uniforms = { uDensity: layer.density, uKnit: { value: new THREE.Vector2(perU / WALE, perV / COURSE) } };
  const net = { uNetCells: { value: 1 }, uNetYarn: { value: 0 }, uNetPly: { value: 0 }, uNetWelt: { value: new THREE.Vector4(...WELT[layer.asset.id] ?? [2, 0, 0, 0]) } };
  m.userData.hosiery = { layer, net, welt: null };
  const laceTop = layer.legCuffs ? WELT[layer.asset.id]?.[0] : null; // the stockings' lace welt
  m.onBeforeCompile = shader => {
    const kind = m.defines.HOSE_NET ?? 0, foot = m.defines.HOSE_FOOT !== undefined;
    applyStrainShader(shader, layer.strainUniform);
    // every program gets every uniform: three keeps the uniforms of the program it compiled last for the material,
    // also when it later switches back to another cached program of it (the regions toggle defines per frame)
    Object.assign(shader.uniforms, uniforms, net, feet);
    shader.vertexShader = patchShader(shader.vertexShader, [
      ['#include <common>', '#include <common>\nattribute float aStretch; varying float vStretch;' + (kind ? '\nattribute vec3 aNet0, aNet1; attribute float aNetSide; varying vec3 vNet0, vNet1; varying float vNetSide;' : '')
        + (foot ? '\nattribute vec3 aFoot; varying vec3 vFoot;' : '')],
      ['#include <begin_vertex>', '#include <begin_vertex>\nvStretch = aStretch;' + (kind ? '\nvNet0 = aNet0; vNet1 = aNet1; vNetSide = aNetSide;' : '') + (foot ? '\nvFoot = aFoot;' : '')],
    ], 'hosiery');
    shader.fragmentShader = patchShader(shader.fragmentShader, [
      ['#include <common>', `#include <common>
uniform float uDensity; uniform vec2 uKnit; varying float vStretch;
float knitHash( float n ) { return fract( sin( n * 91.3458 ) * 47453.5453 ); }` + (kind ? NET_COMMON : '') + (foot ? '\nuniform float uToe; varying vec3 vFoot;' : '')],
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
  depth *= loops / ( max( vStretch, 0.25 ) * pow( 1.0 + clamp( vStrain, 0.0, 1.0 ), 1.5 ) );` + (foot ? FOOT_FRAGMENT + `
  depth *= 1.0 + 3.2 * footKnit;
  diffuseColor.rgb *= 1.0 - 0.08 * footKnit;` : '') + `
  diffuseColor.a = uShowStrain > 0.5 ? 0.96 : 1.0 - exp( - depth );` + (kind ? NET_FRAGMENT : '')],
      ['#include <lights_physical_fragment>', `#include <lights_physical_fragment>` + (foot ? `
  material.roughness = min( 1.0, material.roughness + 0.12 * footKnit ); // the denser knit is more matte` : '') + `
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
    outgoingLight += totalSpecular * ( inversesqrt( max( diffuseColor.a, 0.02 ) ) - 1.0 )${kind ? ' * netGaps' : ''};
  }
  #include <opaque_fragment>`],
      ...kind ? [
        ['#include <normal_fragment_maps>', `#include <normal_fragment_maps>
  normal = normalize( normal * sqrt( max( 1.0 - dot( netTilt, netTilt ), 0.0 ) ) + netTilt );`],
        ['#include <lights_fragment_begin>', `
  // The yarn on top glints along its own length.
  if ( dot( netYarnDir, netYarnDir ) > 1e-8 ) {
    vec3 t = cross( normal, netYarnDir );
    if ( dot( t, t ) > 1e-8 ) { material.anisotropyT = normalize( t ); material.anisotropyB = cross( normal, material.anisotropyT ); }
  }
  #include <lights_fragment_begin>`],
      ] : [],
    ], 'hosiery');
    layer.runs?.shader(shader);
    if (m.defines.FABRIC_WELT !== undefined) fabricShader(shader, 'vMapUv.y > ' + laceTop.toFixed(4)); // the plain knit below keeps its filtered sample
  };
  m.customProgramCacheKey = () => 'hosiery-sheer' + (m.defines.HOSE_NET ? '-net' + m.defines.HOSE_NET : '');
  geometry.setAttribute('aStretch', new THREE.BufferAttribute(stretch, 1));
  const feet = { uToe: { value: .5 } };
  m.userData.hosiery.feet = feet;
  const regions = [];
  if (laceTop) regions.push(laceWelt(layer, geometry, m, laceTop, Math.min(perU, perV)));
  regions.push(footKnit(layer, geometry, feet));
  // A region's code enters the stocking's program only while it is wanted (each region's own test). Every other
  // frame draws with the plain knit's own program, so the plain knit renders bit for bit as before (a GPU
  // compiler may round the plain path differently inside the larger program).
  m.onBeforeRender = (renderer, scene, camera, geometry, object) => {
    let changed = false;
    for (const { define, wanted } of regions) {
      const on = wanted(renderer, camera, object);
      if (on === (m.defines[define] !== undefined)) continue;
      if (on) m.defines[define] = ''; else delete m.defines[define];
      changed = true;
    }
    if (changed) m.needsUpdate = true;
  };
  return m;
}

// The reinforced toe and heel (FOOT_FRAGMENT): per refined vertex, metres from the toe's edge (negative inside it;
// a foot without five toes found has no reinforced toe, human.js footToes), along its foot from the heel and above
// the floor, measured on the body the stocking was fitted to: the zones are knitted in, and stay with the fabric
// when it is fitted to another body. Drawn while a foot is in view and the toe slider is above zero.
function footKnit(layer, geometry, feet) {
  // in the natural stance (human.js: restOf), where both feet stand on the floor: each fabric vertex moved by
  // as much as the skin under it moves between the stances
  const H = restOf(layer.H), S = layer.H.base3, seeds = layer.fineSeed, P = layer.fineRest.slice(), L = H.landmarks, ankle = Math.max(L.leftAnkle.position[1], L.rightAnkle.position[1]);
  if (H !== layer.H) for (let i = 0; i < seeds.length; i++) for (let c = 0; c < 3; c++) P[3 * i + c] += H.base3[3 * seeds[i] + c] - S[3 * seeds[i] + c];
  const frames = [1, -1].map(s => footFrame(H.base3, H.floorY, ankle, s)), toes = frames.map((f, i) => footToes(H.base3, H.floorY, f, i ? -1 : 1));
  const foot = new Float32Array(3 * layer.src.length), boxes = [new THREE.Box3(), new THREE.Box3()], zones = [[], []], p = new THREE.Vector3(); // the toes, the heels
  const N = new Float32Array(P.length); accumulateNormals(layer.fine.faces, null, P, N, layer.all);
  layer.src.forEach((v, i) => {
    const x = P[3 * v], y = P[3 * v + 1], z = P[3 * v + 2], side = x >= 0 ? 0 : 1, { origin: [ox, oz], axis: [ax, az] } = frames[side];
    const dx = x - ox, dz = z - oz, along = dx * ax + dz * az, lat = (side ? -1 : 1) * (dx * az - dz * ax), up = y - H.floorY;
    // under the toes the edge is at the crease, over them just behind the clefts (also where the knit spans a cleft),
    // between the two down the sides
    const t = toes[side], over = THREE.MathUtils.smoothstep(N[3 * v + 1], -.5, .2);
    // (only on the forefoot: the line is no limit up the leg)
    const edge = t && up < .06 && along > .6 * frames[side].length ? toeRoot(t, lat, true) + over * (.02 - ROOT) - along : 1;
    foot.set([edge, along, up], 3 * i);
    // the boxes hold the zone as fitted now (layer.fineRest; below, again in the other stance)
    const zone = edge < .004 ? 0 : along < HEEL[0] + .004 && up < HEEL[1] + .004 ? 1 : -1, D = layer.fineRest;
    if (zone >= 0) { boxes[zone].expandByPoint(p.set(D[3 * v], D[3 * v + 1], D[3 * v + 2])); zones[zone].push(v); }
  });
  geometry.setAttribute('aFoot', new THREE.BufferAttribute(foot, 3));
  // lazy: the zones as worn; a toe pulled into view while the zone itself is out of it draws plain until the zone is seen
  const world = new THREE.Box3(), frustum = new THREE.Frustum(), view = new THREE.Matrix4(), toward = new THREE.Vector3(), ahead = new THREE.Vector3();
  const stanceOf = H => H.stance ?? 'natural';
  let fitted = stanceOf(layer.H);
  return { define: 'HOSE_FOOT', wanted: (renderer, camera, object) => {
    if (feet.uToe.value <= 0) return false;
    if (stanceOf(layer.H) !== fitted) { // fitted in the other stance (one lifts a heel): the zones as worn there
      fitted = stanceOf(layer.H); const W = layer.fineWorn;
      zones.forEach((list, k) => { boxes[k].makeEmpty(); for (const v of list) boxes[k].expandByPoint(p.set(W[3 * v], W[3 * v + 1], W[3 * v + 2])); });
    }
    frustum.setFromProjectionMatrix(view.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    if (frustum.intersectsBox(world.copy(boxes[0]).applyMatrix4(object.matrixWorld))) return true;
    if (!frustum.intersectsBox(world.copy(boxes[1]).applyMatrix4(object.matrixWorld))) return false;
    // the heels face back, down and to the sides: seen from within 25 degrees of straight ahead they are hidden
    toward.subVectors(camera.position, world.getCenter(toward)).normalize();
    return toward.dot(ahead.set(0, 0, 1).transformDirection(object.matrixWorld)) < .9;
  } };
}

// The stockings' lace welt, up close: the texture filter of fabric-detail.js (its pattern is knitted in
// flat, so no corded relief; the jersey loops above give its yarn). The filter enters the stocking's
// program only while the welt is in view and near enough for its texels to cover more than a pixel.
// metresPerUv: the finer of the pattern's metres per unit u and v (knitScale).
function laceWelt(layer, geometry, m, top, metresPerUv) {
  const box = new THREE.Box3(), p = new THREE.Vector3(), uv = geometry.attributes.uv;
  const measure = m.userData.hosiery.welt = P => {
    box.makeEmpty();
    layer.src.forEach((v, i) => { if (uv.getY(i) > top) box.expandByPoint(p.fromArray(P, 3 * v)); });
    box.expandByScalar(.04); // a lowered or pulled welt
  };
  measure(layer.fineRest);
  const world = new THREE.Box3(), frustum = new THREE.Frustum(), view = new THREE.Matrix4(), size = new THREE.Vector2();
  return { define: 'FABRIC_WELT', wanted: (renderer, camera, object) => {
    world.copy(box).applyMatrix4(object.matrixWorld);
    frustum.setFromProjectionMatrix(view.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    const texel = metresPerUv / (m.map?.image?.height || 1024), height = renderer.getDrawingBufferSize(size).y;
    const pixel = 2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * world.distanceToPoint(camera.position) / height;
    return frustum.intersectsBox(world) && pixel < 1.5 * texel;
  } };
}

// Pattern ('none', 'small', 'medium', 'large', 'lace'), gloss (0 matte, .5 as modelled, 1 glossy) and the
// reinforced toe and heel (0 sheer, 1 dense).
export function setHosieryLook(layer, { pattern = 'none', gloss = .5, toe = .5 }) {
  const m = layer.mesh.material, { net, feet } = m.userData.hosiery, p = HOSE_PATTERNS[pattern] ?? null;
  feet.uToe.value = toe;
  if (p && !layer.mesh.geometry.attributes.aNet0) measureTube(layer);
  const kind = p?.net ?? 0;
  if ((m.defines.HOSE_NET ?? 0) !== kind) {
    if (kind) m.defines.HOSE_NET = kind; else delete m.defines.HOSE_NET;
    m.needsUpdate = true;
  }
  if (p) { net.uNetCells.value = p.cells; net.uNetYarn.value = p.yarn; net.uNetPly.value = p.ply; }
  // Below .5 toward a matte microfibre, above toward a wet-look glossy nylon; .5 is exactly the modelled knit.
  const toward = (matte, modelled, glossy) => gloss < .5 ? matte + (modelled - matte) * gloss / .5 : modelled + (glossy - modelled) * (gloss - .5) / .5;
  m.roughness = toward(.62, .36, .18);
  m.specularIntensity = toward(.22, .5, 1);
  m.sheen = toward(.45, .3, .22);
  m.sheenRoughness = toward(.75, .5, .32);
  m.anisotropy = toward(.45, .7, .8);
}

// Tube coordinates of the knit, per render vertex (computed once, the first time a pattern is chosen).
// Courses are the geodesic depth below the top edge; the centroid of each course traces the tube's
// axis (down the leg, round the heel, along the foot) and carries a frame without twist. Wales are
// the angle about that axis, so a whole number of cells closes round the leg without a seam.
// aNet0 / aNet1: (x, y) about the axis in that frame and the course position (square cells on a 36 cm
// calf, slightly taller than wide below it), for the tube on +x and on -x. Pantyhose are two leg tubes
// sewn up the centre, so each fragment takes the tube on its own side of x = 0.
// aNetSide: the rest x.
function measureTube(layer) {
  const F = layer.fine, P = layer.fineWorn, n = F.n, src = layer.src, BIN = .004;
  const next = Array.from({ length: n }, () => []), uses = new Map();
  const link = (a, b) => { const l = Math.hypot(P[3 * a] - P[3 * b], P[3 * a + 1] - P[3 * b + 1], P[3 * a + 2] - P[3 * b + 2]); next[a].push(b, l); next[b].push(a, l); };
  for (const f of F.faces) {
    for (let k = 0; k < f.length; k++) {
      const a = f[k], b = f[(k + 1) % f.length], key = Math.min(a, b) * n + Math.max(a, b);
      if (!uses.has(key)) link(a, b);
      uses.set(key, (uses.get(key) ?? 0) + 1);
    }
    if (f.length === 4) { link(f[0], f[2]); link(f[1], f[3]); } // diagonals: graph distance then strays less from the true geodesic
  }
  // Dijkstra from the open top edge (the only boundary of a stocking or pantyhose).
  const depth = new Float64Array(n).fill(Infinity), heap = [];
  const push = (d, v) => { heap.push([d, v]); for (let i = heap.length - 1; i > 0;) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
  const pop = () => {
    const top = heap[0], last = heap.pop();
    if (heap.length) { heap[0] = last; for (let i = 0; ;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } }
    return top;
  };
  for (const [key, count] of uses) if (count === 1) for (const v of [Math.floor(key / n), key % n]) if (depth[v]) { depth[v] = 0; push(0, v); }
  while (heap.length) {
    const [d, v] = pop(); if (d > depth[v]) continue;
    const list = next[v];
    for (let k = 0; k < list.length; k += 2) { const e = d + list[k + 1], u = list[k]; if (e < depth[u]) { depth[u] = e; push(e, u); } }
  }
  // Graph paths still zigzag over irregular patches (the instep): relax the courses toward their neighbours' mean.
  for (let pass = 0, tmp = new Float64Array(n); pass < 40; pass++) {
    for (let v = 0; v < n; v++) {
      const list = next[v]; if (!depth[v] || !Number.isFinite(depth[v])) { tmp[v] = depth[v]; continue; }
      let s = 0, w = 0; for (let k = 0; k < list.length; k += 2) { const u = list[k]; if (Number.isFinite(depth[u])) { s += depth[u]; w++; } }
      tmp[v] = w ? .5 * depth[v] + .5 * s / w : depth[v];
    }
    depth.set(tmp);
  }
  const bins = Math.ceil(Math.max(...depth.filter(Number.isFinite)) / BIN) + 2;
  const tubes = [0, 1].map(side => {
    const sum = new Float64Array(4 * bins), on = v => (P[3 * v] < 0) === Boolean(side);
    for (let v = 0; v < n; v++) if (on(v) && Number.isFinite(depth[v])) {
      const i = Math.round(depth[v] / BIN) * 4;
      sum[i] += P[3 * v]; sum[i + 1] += P[3 * v + 1]; sum[i + 2] += P[3 * v + 2]; sum[i + 3]++;
    }
    // Course centroids, gaps filled from the nearest course, then smoothed over ~3.6 cm.
    let centre = Array.from({ length: bins }, (_, i) => sum[4 * i + 3] ? new THREE.Vector3(sum[4 * i], sum[4 * i + 1], sum[4 * i + 2]).divideScalar(sum[4 * i + 3]) : null);
    for (let i = 0; i < bins; i++) if (!centre[i]) centre[i] = (centre.slice(0, i).reverse().find(Boolean) ?? centre.slice(i).find(Boolean)).clone();
    const smooth = list => list.map((_, i) => { const s = new THREE.Vector3(); let w = 0; for (let k = -4; k <= 4; k++) { const j = i + k; if (j >= 0 && j < bins) { s.add(list[j]); w++; } } return s.divideScalar(w); });
    centre = smooth(smooth(centre));
    const axis = smooth(centre.map((c, i) => new THREE.Vector3().subVectors(centre[Math.min(i + 1, bins - 1)], centre[Math.max(i - 1, 0)]))).map(a => a.normalize());
    // A frame carried down the axis without twist, starting from the front.
    const ref = [], other = [];
    for (let i = 0; i < bins; i++) {
      const r = (i ? ref[i - 1].clone() : new THREE.Vector3(0, 0, 1)), a = axis[i];
      ref.push(r.addScaledVector(a, -a.dot(r)).normalize());
      other.push(new THREE.Vector3().crossVectors(a, ref[i]).multiplyScalar(side ? -1 : 1));
    }
    // Course girth sets the course spacing: taller cells where the knit is narrower, like a worn net.
    const girth = new Float64Array(bins), seen = new Float64Array(bins), d = new THREE.Vector3();
    for (let v = 0; v < n; v++) if (on(v) && Number.isFinite(depth[v])) {
      const i = Math.round(depth[v] / BIN); d.fromArray(P, 3 * v).sub(centre[i]);
      girth[i] += Math.hypot(d.dot(ref[i]), d.dot(other[i])); seen[i]++;
    }
    const course = new Float64Array(bins);
    for (let i = 0, last = CALF; i + 1 < bins; i++) {
      if (seen[i]) last = 2 * Math.PI * girth[i] / seen[i];
      course[i + 1] = course[i] + BIN / Math.sqrt(Math.max(last, .05) / CALF) / CALF;
    }
    return { centre, ref, other, course };
  });
  const nets = [new Float32Array(3 * src.length), new Float32Array(3 * src.length)], side = new Float32Array(src.length);
  const p = new THREE.Vector3(), c = new THREE.Vector3(), r = new THREE.Vector3(), o = new THREE.Vector3();
  src.forEach((v, i) => {
    const d = Number.isFinite(depth[v]) ? depth[v] : 0, t = Math.min(d / BIN, bins - 1.001), k = Math.floor(t), f = t - k;
    p.fromArray(P, 3 * v);
    tubes.forEach((tube, side) => {
      c.lerpVectors(tube.centre[k], tube.centre[k + 1], f); r.lerpVectors(tube.ref[k], tube.ref[k + 1], f); o.lerpVectors(tube.other[k], tube.other[k + 1], f);
      c.subVectors(p, c);
      nets[side].set([c.dot(r), c.dot(o), tube.course[k] + (tube.course[k + 1] - tube.course[k]) * f], 3 * i);
    });
    side[i] = P[3 * v];
  });
  const g = layer.mesh.geometry;
  g.setAttribute('aNet0', new THREE.BufferAttribute(nets[0], 3));
  g.setAttribute('aNet1', new THREE.BufferAttribute(nets[1], 3));
  g.setAttribute('aNetSide', new THREE.BufferAttribute(side, 1));
}

// The metres per unit of u and of v of a Legwear's pattern, worn (the median over its refined triangles).
export function knitScale(layer) {
  const F = layer.fine, worn = layer.fineRest, du = [], dv = [];
  const a = new THREE.Vector3(), e1 = new THREE.Vector3(), e2 = new THREE.Vector3();
  F.faces.forEach((face, fi) => {
    for (let t = 1; t + 1 < face.length; t++) {
      const i = face[0], j = face[t], k = face[t + 1];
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
  return { perU: median(du), perV: median(dv) };
}

// The same stocking refitted to a reshaped body (Legwear.refit; worn: its refined pattern there, before the
// skin fit, as at construction): the knit's stretch and the welt's bounds are measured again. Its loops per
// unit of pattern (knitScale) are the garment's own and stay.
export function restretch(layer, worn) {
  const a = layer.mesh.geometry.attributes.aStretch;
  a.array.set(measureStretch(layer, worn)); a.needsUpdate = true;
  layer.mesh.material.userData.hosiery.welt?.(worn);
}

// Per render vertex area stretch of the refined pattern worn as `worn` against the standard figure.
function measureStretch(layer, worn) {
  const F = layer.fine, src = layer.src;
  const donor = applyRows(F, applyRows(layer.mid, fitGarment(layer.asset, layer.H.standard.base0), new Float32Array(3 * layer.mid.n)), new Float32Array(3 * F.n));
  const wornArea = new Float32Array(F.n), donorArea = new Float32Array(F.n);
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), e1 = new THREE.Vector3(), e2 = new THREE.Vector3();
  const area = (P, i, j, k) => e1.subVectors(b.fromArray(P, 3 * j), a.fromArray(P, 3 * i)).cross(e2.subVectors(c.fromArray(P, 3 * k), a)).length() / 2;
  F.faces.forEach(face => {
    for (let t = 1; t + 1 < face.length; t++) {
      const i = face[0], j = face[t], k = face[t + 1];
      for (const [P, out] of [[worn, wornArea], [donor, donorArea]]) {
        const s = area(P, i, j, k) / 3; out[i] += s; out[j] += s; out[k] += s;
      }
    }
  });
  return Float32Array.from(src, v => donorArea[v] > 1e-12 ? THREE.MathUtils.clamp(wornArea[v] / donorArea[v], .5, 3) : 1);
}
