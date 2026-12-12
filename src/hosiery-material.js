// Sheer knit hosiery: a thin layer of nylon loops over the skin.
//
// Optical depth. The texture alpha a0 is one layer's coverage seen face-on, so
// its optical depth is -ln(1 - a0); the yarn's thickness (denier) scales it. A line of
// sight through the layer at angle θ to the normal crosses 1/cosθ as much yarn,
// so the coverage seen is 1 - exp(-τ / cosθ): sheer where the leg faces the
// camera, dense toward the silhouette. The 1/cosθ path averages π/2 across a
// cylinder in view; face-on depth is scaled by 0.8 so the slider's coverage
// across a leg stays close to what it was before the path term.
//
// Measured stretch thins the knit: the yarn per unit area falls with the area
// stretch of the worn surface. aStretch holds the smooth fitted ratio at each vertex.
// During a drag the shader also compares the actual drawn patch to its own patch on
// the standard figure (aHoseRest), so the knit thins before the next refit.
//
// Nylon gloss is an anisotropic specular whose broad axis follows the wales
// (the yarn running from one course to the next), so highlights stretch into the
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
import { fitGarment, footFrame, footToes } from './human.js';
import { applyRows } from './subdiv.js';
import { topCourses } from './hosiery-cuts.js';

const WALE = .00065, COURSE = .00048; // metres per loop, slightly enlarged so close views resolve them

// cells: repeats around a 36 cm calf (kept on every figure: a fuller leg stretches the same knit);
// yarn: half-width in metres; ply: twists per cell side. Lace: hexagonal tulle cells, motif every 25 cells.
export const HOSE_PATTERNS = {
  none: null,
  small: { net: 1, cells: 72, yarn: .00027, ply: 4 },
  medium: { net: 1, cells: 40, yarn: .00037, ply: 7 },
  large: { net: 1, cells: 22, yarn: .0005, ply: 11 },
  lace: { net: 2, cells: 200, yarn: .00006, ply: 0 },
  // Embroidered motifs share a shader and keep the sheer ground between the threads.
  dots: { net: 3, cells: 20, motif: 1 },
  diamond: { net: 3, cells: 10, motif: 2 },
  stripe: { net: 3, cells: 22, motif: 3 },
  seam: { net: 3, cells: 1, motif: 4 },
  floral: { net: 3, cells: 9, motif: 5 },
};
// Denier per unit of density (uDensity): the plain knit's texture is a 13.7 D layer.
export const DENIER = 20 / (.30 + 2.75 * .65 * .65);
const CALF = .36, DENSITY = 20 / DENIER; // circumference of a square cell; the density (20 D) the yarn widths are given at
const LACE_TOP = .8275; // the original lace starts at this v on the long stockings
const NET_COMMON = `
uniform float uNetCells, uNetYarn, uNetPly, uMotif; varying vec3 vNet0, vNet1;`;
// In: diffuseColor with the sheer knit's alpha. Out: diffuseColor, and for later chunks netTilt (a
// tangent lean of the normal), netYarnDir (the surface gradient across the top yarn, for its
// anisotropic glint) and netGaps (how much of the sheer knit's between-fibre glint remains).
const NET_FRAGMENT = `
  vec3 netTilt = vec3( 0.0 ), netYarnDir = vec3( 0.0 );
  float netGaps = 1.0;
  if ( uShowStrain < 0.5 ) {
    vec3 vNet = vHoseRest.x < 0.0 ? vNet1 : vNet0;
    // Wales: the angle about the tube's axis, differentiated analytically so its wrap leaves no seam.
    float rr = max( dot( vNet.xy, vNet.xy ), 1e-12 );
    vec2 c = uNetCells * vec2( atan( vNet.y, vNet.x ) * 0.15915494, vNet.z );
    vec2 cx = uNetCells * vec2( ( vNet.x * dFdx( vNet.y ) - vNet.y * dFdx( vNet.x ) ) / rr * 0.15915494, dFdx( vNet.z ) );
    vec2 cy = uNetCells * vec2( ( vNet.x * dFdy( vNet.y ) - vNet.y * dFdy( vNet.x ) ) / rr * 0.15915494, dFdy( vNet.z ) );
    vec3 gu = ( r1 * cx.x + r2 * cy.x ) / det, gv = ( r1 * cx.y + r2 * cy.y ) / det; // cells per metre of the drawn surface
    // Yarn half-width: the density slider thickens it, stretch (the body's and a live pull) thins it,
    // and a round cord seen obliquely covers more of the surface behind it.
    float yarnW = uNetYarn * sqrt( uDensity / ${DENSITY.toFixed(6)} ) * inversesqrt( stretch )
      * inversesqrt( max( abs( dot( n, normalize( vViewPosition ) ) ), 0.2 ) );
    float mask = ( 1.0 - welt ) * ( 1.0 - footTrim );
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
      float knot = 1.0 - smoothstep( 0.55 * knotR, 1.1 * knotR, knotD );
      netTilt = res * mix( 0.8 * across + 0.2 * twist * normalize( along ), 0.8 * toNode / knotR, knot );
      netYarnDir = res * ( 1.0 - knot ) * ( aTop ? ta : tb );
      shade = mix( 1.0, mix( 0.55 + 0.45 * sqrt( 1.0 - h * h ), 1.0, knot ) * ( 1.0 + 0.06 * twist ), res );
    #elif HOSE_NET == 2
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
    #else
      // Dense stitches on the sheer knit. Signed distances in repeats, antialiased
      // in the *drawn* footprint. Only the rear seam is specified in metres.
      vec2 fw = max( abs( cx ) + abs( cy ), vec2( 0.00001 ) );
      vec2 q = fract( c + vec2( 0.5 * mod( floor( c.y ), 2.0 ), 0.0 ) ) - 0.5;
      float aa = 0.5 * max( fw.x, fw.y ), d, mean, weight = 1.0;
      if ( uMotif < 1.5 ) {
        d = length( q ) - 0.125; mean = 0.049;
      } else if ( uMotif < 2.5 ) {
        vec2 diamond = abs( fract( c.x + vec2( 0.72, -0.72 ) * c.y + 0.5 ) - 0.5 );
        d = min( diamond.x, diamond.y ) - 0.017;
        aa = 0.5 * ( fw.x + 0.72 * fw.y ); mean = 0.067;
      } else if ( uMotif < 3.5 ) {
        float x = abs( fract( c.x ) - 0.5 );
        d = x - 0.082;
        aa = 0.5 * fw.x; mean = 0.164;
      } else if ( uMotif < 4.5 ) {
        float back = ( 0.5 - abs( c.x ) ) * sqrt( rr ) * 6.2831853;
        float heel = 1.0 - smoothstep( 0.0, 0.095, vHoseRest.y - uJoints.y );
        d = ( back - mix( 0.0012, 0.0045, heel ) ) * 40.0;
        aa = pxM * 20.0; mean = 0.0;
        weight = smoothstep( -0.02, 0.01, vHoseRest.y - uJoints.y );
      } else {
        float a = atan( q.y, q.x ) + 0.7 * sin( floor( c.y ) * 7.1 ), r = length( q );
        float petal = r - ( 0.19 + 0.071 * cos( 5.0 * a ) );
        float vein = abs( sin( 2.5 * a ) ) * r;
        d = min( min( abs( petal ) - 0.021, r - 0.06 ), max( petal + 0.04, vein - 0.024 ) );
        mean = 0.128;
      }
      float ink = mix( 1.0 - smoothstep( -aa, aa, d ), mean, smoothstep( 0.17, 0.38, aa ) ) * weight;
      cover = mix( diffuseColor.a, 0.997, 0.94 * ink );
      shade = 1.0 - 0.28 * ink; res = 0.0;
      float relief = ink * 0.00018;
      netTilt = -( r1 * dFdx( relief ) + r2 * dFdy( relief ) ) / det;
      netTilt *= min( 1.0, 0.45 * inversesqrt( max( dot( netTilt, netTilt ), 1e-8 ) ) );
    #endif
    // Two independently knitted legs have a joining seam only above the crotch.
    float seam = uTrim.w > 0.0 && uTrim.w != 2.0 ? smoothstep( uJoints.z - 0.11, uJoints.z - 0.06, vHoseRest.y )
      * ( 1.0 - smoothstep( 0.0011 - pxM, 0.0011 + pxM, abs( vHoseRest.x ) ) ) : 0.0;
    diffuseColor.a = max( mix( diffuseColor.a, cover, mask ), 0.95 * seam );
    diffuseColor.rgb *= mix( 1.0, shade, mask );
    netTilt *= mask * ( 1.0 - seam ); netYarnDir *= mask * ( 1.0 - seam );
    netGaps = 1.0 - mask * res;
  }`;

// layer: the Legwear under construction (refined pattern, fitted rest, density and strain uniforms, runs).
export function makeHosieryMaterial(layer, geometry, { map, normalMap }) {
  const { cut } = layer.asset, H = layer.H.standard, L = H.landmarks;
  const coarse = fitGarment(layer.asset, H.base0);
  const donor = layer.knitRest = applyRows(layer.fine, applyRows(layer.mid, coarse, new Float32Array(3 * layer.mid.n)), new Float32Array(3 * layer.fine.n));
  const { perU, perV } = knitScale(layer);
  const areas = vertexAreas(layer.fine, donor);
  measureTrim(layer, geometry, coarse, donor);
  const m = new THREE.MeshPhysicalMaterial({
    map, normalMap, normalScale: new THREE.Vector2(.68, .68), color: '#22252a',
    roughness: .36, anisotropy: .7, specularIntensity: .5, sheen: .3, sheenColor: '#6e7584', sheenRoughness: .5,
    side: THREE.FrontSide, transparent: true, depthWrite: false, alphaTest: .015,
  });
  // uTrim: band width (metres, -1 for the original lace), finish, toe, type of pantyhose.
  const type = layer.pantyhose ? ({ seamless: 2, shape: 3, thermal: 4 }[cut] ?? 1) : 0;
  const trim = new THREE.Vector4(-1, 0, 0, type);
  const uniforms = { uDensity: layer.density, uKnit: { value: new THREE.Vector2(perU / WALE, perV / COURSE) },
    uTrim: { value: trim }, uJoints: { value: new THREE.Vector3(L.leftKnee.position[1], L.leftAnkle.position[1], L.leftHip.position[1]) } };
  const net = { uNetCells: { value: 1 }, uNetYarn: { value: 0 }, uNetPly: { value: 0 }, uMotif: { value: 0 } };
  m.userData.hosiery = { net, trim, areas, welt: null };
  const laceTop = layer.legCuffs && !cut ? LACE_TOP : null;
  m.onBeforeCompile = shader => {
    const kind = m.defines.HOSE_NET ?? 0;
    applyStrainShader(shader, layer.strainUniform);
    // every program gets every uniform: three keeps the uniforms of the program it compiled last for the material,
    // also when it later switches back to another cached program of it (plain and net, the lace welt's filter)
    Object.assign(shader.uniforms, uniforms, net);
    shader.vertexShader = patchShader(shader.vertexShader, [
      ['#include <common>', `#include <common>
attribute float aStretch, aWear; varying float vStretch, vWear;
attribute vec4 aHoseRest; varying vec4 vHoseRest;
attribute vec3 aHoseFoot; varying vec3 vHoseFoot;` + (kind ? '\nattribute vec3 aNet0, aNet1; varying vec3 vNet0, vNet1;' : '')],
      ['#include <begin_vertex>', '#include <begin_vertex>\nvStretch = aStretch; vWear = aWear; vHoseRest = aHoseRest; vHoseFoot = aHoseFoot;' + (kind ? '\nvNet0 = aNet0; vNet1 = aNet1;' : '')],
    ], 'hosiery');
    shader.fragmentShader = patchShader(shader.fragmentShader, [
      ['#include <common>', `#include <common>
uniform float uDensity; uniform vec2 uKnit; varying float vStretch, vWear;
uniform vec3 uJoints; uniform vec4 uTrim; varying vec4 vHoseRest; varying vec3 vHoseFoot;
float knitHash( float n ) { return fract( sin( n * 91.3458 ) * 47453.5453 ); }` + (kind ? NET_COMMON : '')],
      ['#include <map_fragment>', `#include <map_fragment>
  vec3 n = normalize( vNormal ), px = dFdx( - vViewPosition ), py = dFdy( - vViewPosition );
  vec3 r1 = cross( py, n ), r2 = cross( n, px );
  float det = dot( px, r1 ); det = abs( det ) < 1e-14 ? 1e-14 : det;
  float pxM = max( length( px ), length( py ) );
  vec3 rx = dFdx( vHoseRest.xyz ), ry = dFdy( vHoseRest.xyz );
  // Same small patch, worn and at rest. Retain the smoothed vertex fit near
  // equilibrium to avoid printing individual triangles into the weave.
  float area = length( cross( px, py ) ) / max( length( cross( rx, ry ) ), 1e-12 );
  float stretch = mix( vStretch, clamp( area, 0.45, 3.0 ), 0.7 * smoothstep( 0.04, 0.24, abs( area - vStretch ) ) );
  // Project the course field through the current deformation; turn round the heel.
  float y = vHoseRest.y, toFoot = 1.0 - smoothstep( -0.037, 0.018, y - uJoints.y );
  vec3 axis = vec3( 0.0, 1.0 - toFoot, -toFoot );
  vec3 wale = ( r1 * dot( axis, rx ) + r2 * dot( axis, ry ) ) / det;
  // A course gradient shrinks as its wale lengthens. Compare the same
  // tangent projection at rest; an oblique calf alone carries no extra load.
  vec3 cutN = cross( rx, ry );
  cutN *= inversesqrt( max( dot( cutN, cutN ), 1e-24 ) );
  vec3 cutAxis = axis - cutN * dot( cutN, axis );
  float waleLength = sqrt( ( dot( cutAxis, cutAxis ) + 0.02 ) / ( dot( wale, wale ) + 0.02 ) );
  float alongLoad = smoothstep( 1.04, 1.62, waleLength );
  float acrossLoad = smoothstep( 1.04, 1.62, stretch / max( waleLength, 0.45 ) );
  wale *= inversesqrt( max( dot( wale, wale ), 0.0001 ) );
  // Fine transverse folds gather at a compressed knee or ankle. Phase is
  // measured in the garment so they move with the fabric under a pull.
  float joint = min( abs( y - uJoints.x ), 1.45 * abs( y - uJoints.y - 0.017 ) );
  float fold = ( 1.0 - smoothstep( 0.014, 0.079, joint ) ) * ( 1.0 - smoothstep( 0.62, 0.98, mix( stretch, waleLength, 0.75 ) ) )
    * ( 1.0 - smoothstep( 0.0012, 0.0035, pxM ) );
  float phase = 635.0 * y + 2.4 * sin( vHoseRest.x * 55.0 + y * 34.0 ) + 1.6 * sin( vHoseRest.z * 82.0 );
  float foldSlope = fold * ( 0.35 * sin( phase ) + 0.15 * sin( 1.86 * phase ) );
  // The cut edge carries its own trim. A shortened stocking has no donor
  // lace at its top; a plain or narrow band must cover the old lace below it.
  float band = vHoseRest.w, edgePx = max( fwidth( band ), 0.00035 );
  float welt = 1.0 - smoothstep( uTrim.x - edgePx, uTrim.x + edgePx, band );
  float silicone = 0.0;
  if ( uTrim.w == 0.0 ) {
    float original = smoothstep( ${LACE_TOP} - fwidth( vMapUv.y ), ${LACE_TOP}, vMapUv.y );
    if ( uTrim.x < 0.0 ) welt = original;
    else {
      vec4 plain = vec4( diffuse, opacity ) * texture2D( map, vec2( 0.72, 0.5 ) );
      diffuseColor = mix( diffuseColor, plain, original );
      float t = band / uTrim.x;
      if ( uTrim.y == 1.0 ) {
        // Re-knit the authored lace inside the new cuff. Its central strip
        // is entirely inside the UV island, even at the small sizes.
        vec2 laceUv = vec2( 0.67 + 0.164 * sin( ( vMapUv.x - 0.67 ) * 7.8 ), mix( 0.98, 0.83, t ) );
        diffuseColor = mix( diffuseColor, vec4( diffuse, opacity ) * texture2D( map, laceUv ), welt );
      } else {
        float rib = 0.5 + 0.5 * cos( 6.2831853 * band / 0.0015 ) * ( 1.0 - smoothstep( 0.0003, 0.0008, edgePx ) );
        if ( uTrim.y == 2.0 ) silicone = 1.0 - smoothstep( 0.08, 0.12, abs( abs( t - 0.5 ) - 0.24 ) );
        diffuseColor.a = mix( diffuseColor.a, 0.68 + 0.1 * rib + 0.2 * silicone, welt );
      }
    }
  } else {
    if ( uTrim.w == 2.0 ) diffuseColor = vec4( diffuse, opacity ) * texture2D( map, vec2( 0.25, 0.5 ) );
    diffuseColor.a = mix( diffuseColor.a, max( diffuseColor.a, 0.73 ), welt );
  }
  // Jersey loops: two yarn legs per stitch lean into a V; courses stagger slightly.
  vec2 knit = vMapUv * uKnit;
  vec2 cell = fract( knit ) - 0.5;
  float row = floor( knit.y );
  float lean = .16 * ( 1.0 - .5 * alongLoad );
  float flank = abs( cell.x ) - ( .22 - lean * cell.y );
  float leg = abs( flank );
  float footprint = max( fwidth( knit.x ), fwidth( knit.y ) );
  // Yarn diameter follows the square root of linear density. Keep its
  // mean coverage independent of magnification as stitches resolve.
  float yarnSize = clamp( sqrt( uDensity / ${DENSITY.toFixed(6)} ), .48, 1.65 );
  float width = .09 * yarnSize * ( 1.0 - .35 * acrossLoad - .22 * vWear );
  float yarn = 1.0 - smoothstep( width - footprint, width + footprint, leg );
  float resolved = 1.0 - smoothstep( 0.35, 0.7, footprint );
  float loops = mix( 1.0, ( .45 + 1.4 * yarn ) / (.45 + 5.6 * width), resolved ) * ( 1.0 + .10 * resolved * ( knitHash( row ) - .5 ) );
  // Across-course stretch opens gaps. At close range each leg of the
  // stitch turns the glint in its own direction; blend to a smooth wale.
  float tension = max( alongLoad, acrossLoad ) * smoothstep( 1.04, 1.5, stretch ) * ( 1.0 - welt );
  float glint = resolved * yarn * (1.0 - welt) * (1.0 - vWear) * sign( cell.x );
  vec3 acrossCourse = cross( n, wale );
  diffuseColor.rgb *= mix( 1.0, 0.9 + 0.2 * yarn, resolved );
  float depth = - log( max( 1.0 - diffuseColor.a, 1e-4 ) ) * uDensity * 0.8;
  float fuzz = mix( 0.5, knitHash( floor( knit.x ) + 113.0 * floor( row / 5.0 ) ), resolved );
  depth *= loops * ( 1.0 + 0.25 * fold * cos( phase ) ) * ( 1.0 - vWear * ( 0.24 + 0.38 * fuzz ) ) / stretch;
  depth *= 1.0 - .17 * tension;
  diffuseColor.rgb *= 1.0 + .10 * tension;
  diffuseColor.rgb *= 1.0 - 0.18 * fold * ( 1.0 - cos( phase ) ) + 0.34 * vWear * fuzz;
  if ( uTrim.w == 3.0 ) depth *= 1.0 + 0.68 * smoothstep( -0.17, -0.12, y - uJoints.z );
  if ( uTrim.w == 4.0 ) depth *= 1.35;
  // A denser heel and toe cap share a rolled seam. On a cut foot, finish
  // only the real open edges. The standard foot remains a plain knit.
  float footTrim = 0.0;
  if ( uTrim.z != 0.0 ) {
    float d = uTrim.z == 2.0 ? 0.003 - vHoseFoot.z : uTrim.z < 0.0 ? vHoseFoot.x : max( vHoseFoot.x, vHoseFoot.y );
    float aa = max( 0.00025, pxM * 0.7 );
    footTrim = smoothstep( -aa, aa, d );
    if ( uTrim.z < 0.0 ) depth *= 1.0 - 0.62 * footTrim;
    else {
      float stitch = 1.0 - smoothstep( 0.00065 - aa, 0.00065 + aa, abs( d ) );
      depth = depth * ( 1.0 + 2.5 * footTrim ) + 0.85 * stitch;
      diffuseColor.rgb *= 1.0 - 0.14 * footTrim;
    }
  }
  diffuseColor.a = uShowStrain > 0.5 ? 0.96 : 1.0 - exp( - depth );` + (kind ? NET_FRAGMENT : '')],
      ['#include <normal_fragment_maps>', `#include <normal_fragment_maps>
  normal = normalize( normal + foldSlope * wale + acrossCourse * (.22 * glint * clamp( flank / width, -1.0, 1.0 )) );`],
      ['#include <lights_physical_fragment>', `#include <lights_physical_fragment>
  #ifdef USE_SHEEN
    material.sheenColor *= 0.4 + 0.6 * diffuseColor.rgb; // dyed fibre: a black knit glints grey, not silver
  #endif
  material.roughness = mix( clamp( material.roughness + .23 * vWear - .05 * alongLoad - .05 * tension + .06 * (yarnSize - 1.0), .14, 1.0 ), .21, silicone );
  {
    vec3 along = wale - acrossCourse * (lean * glint);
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
  geometry.setAttribute('aStretch', new THREE.BufferAttribute(measureStretch(layer, layer.fineRest, areas), 1));
  if (laceTop) laceWelt(layer, geometry, m, laceTop, Math.min(perU, perV));
  return m;
}

// The stockings' lace welt, up close: the texture filter of fabric-detail.js (its pattern is knitted in
// flat, so no corded relief; the jersey loops above give its yarn). The filter enters the stocking's
// program only while the welt is in view and near enough for its texels to cover more than a pixel. Every
// other frame draws with the plain knit's own program.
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
  m.onBeforeRender = (renderer, scene, camera, geometry, object) => {
    world.copy(box).applyMatrix4(object.matrixWorld);
    frustum.setFromProjectionMatrix(view.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    const texel = metresPerUv / (m.map?.image?.height || 1024), height = renderer.getDrawingBufferSize(size).y;
    const pixel = 2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * world.distanceToPoint(camera.position) / height;
    const near = m.userData.hosiery.trim.x < 0 && frustum.intersectsBox(world) && pixel < 1.5 * texel;
    if (near === (m.defines.FABRIC_WELT !== undefined)) return;
    if (near) m.defines.FABRIC_WELT = ''; else delete m.defines.FABRIC_WELT;
    m.needsUpdate = true;
  };
}

// Change the knit without redressing the figure or resetting damage.
export function setHosieryLook(layer, { pattern = 'none', gloss = .5, welt = 'wide', toe = 'standard' }) {
  const m = layer.mesh.material, { net, trim } = m.userData.hosiery, p = HOSE_PATTERNS[pattern] ?? null;
  if (layer.pantyhose) trim.x = layer.asset.cut === 'seamless' ? .012 : .028;
  else if (welt === 'wide') trim.x = !layer.asset.cut ? -1 : layer.asset.cut === 'ankle' ? .042 : .068;
  else trim.x = welt === 'narrow' ? .025 : welt === 'grip' ? .032 : .016;
  trim.y = welt === 'grip' ? 2 : welt === 'plain' ? 0 : 1;
  trim.z = toe === 'sheer' ? -1 : toe === 'reinforced' ? 1 : toe === 'open' || toe === 'stirrup' ? 2 : 0;
  if (p && !layer.mesh.geometry.attributes.aNet0) measureTube(layer);
  const kind = p?.net ?? 0;
  if ((m.defines.HOSE_NET ?? 0) !== kind) {
    if (kind) m.defines.HOSE_NET = kind; else delete m.defines.HOSE_NET;
    m.needsUpdate = true;
  }
  if (p) { net.uNetCells.value = p.cells; net.uNetYarn.value = p.yarn ?? 0; net.uNetPly.value = p.ply ?? 0; net.uMotif.value = p.motif ?? 0; }
  // Below .5 toward a matte microfibre, above toward a wet-look glossy nylon; .5 is exactly the modelled knit.
  const toward = (matte, modelled, glossy) => gloss < .5 ? matte + (modelled - matte) * gloss / .5 : modelled + (glossy - modelled) * (gloss - .5) / .5;
  m.roughness = toward(.62, .36, .18);
  m.specularIntensity = toward(.22, .5, 1);
  m.sheen = toward(.45, .3, .22);
  m.sheenRoughness = toward(.75, .5, .32);
  m.anisotropy = toward(.45, .7, .8);
}

// Band and foot coordinates belong to the original cut, so changing pose, sliding
// a band or pulling at the toes never changes which loops form a seam.
function measureTrim(layer, geometry, coarse, donor) {
  const { asset, mid, fine, src } = layer, H = layer.H.standard;
  const top = asset.topRing ?? topCourses(asset, 0).flatMap(loop => loop.rows[0]);
  const bottom = asset.foot === 'open' || asset.foot === 'stirrup'
    ? topCourses({ ...asset, topRing: null }, 0).flatMap(loop => top.includes(loop.rows[0][0]) ? [] : loop.rows[0]) : [];
  const distance = ring => {
    const d = new Float32Array(asset.n);
    for (let i = 0; i < asset.n; i++) {
      let best = .1 * .1;
      for (const v of ring) {
        const a = 3 * i, b = 3 * v;
        best = Math.min(best, (coarse[a] - coarse[b]) ** 2 + (coarse[a+1] - coarse[b+1]) ** 2 + (coarse[a+2] - coarse[b+2]) ** 2);
      }
      d[i] = Math.sqrt(best);
    }
    if(ring===top) layer.bandDepth={coarse:d};
    return applyRows(fine, applyRows(mid, d, new Float32Array(mid.n), 1), new Float32Array(fine.n), 1);
  };
  const band = distance(top), edge = bottom.length ? distance(bottom) : null;
  layer.bandDepth.fine=band;
  const feet = [1, -1].map(s => {
    const f = footFrame(H.base3, H.floorY, H.landmarks.leftAnkle.position[1], s);
    return { ...f, clefts: footToes(H.base3, H.floorY, f, s)?.clefts };
  });
  const rest = new THREE.BufferAttribute(new Float32Array(4 * src.length), 4);
  const foot = new THREE.BufferAttribute(new Float32Array(3 * src.length), 3);
  src.forEach((v, i) => {
    const x = donor[3 * v], y = donor[3 * v + 1], z = donor[3 * v + 2], h = y - H.floorY;
    rest.setXYZW(i, x, y, z, band[v]);
    const { axis: [ax, az], origin: [ox, oz], length, clefts: c } = feet[+(x < 0)];
    const along = (x - ox) * ax + (z - oz) * az, lat = Math.sign(x) * ((x - ox) * az - (z - oz) * ax);
    let root = .82 * length;
    if (c) {
      const k = lat < c[1].lat ? 0 : lat < c[2].lat ? 1 : 2, a = c[k], b = c[k+1];
      root = THREE.MathUtils.lerp(a.along, b.along, THREE.MathUtils.clamp((lat - a.lat) / (b.lat - a.lat), 0, 1));
    }
    foot.setXYZ(i, Math.min(.064 - h, along - root + .005), .053 - along - .82 * h, edge?.[v] ?? .1);
  });
  geometry.setAttribute('aHoseRest', rest);
  geometry.setAttribute('aHoseFoot', foot);
}

// Tube coordinates of the knit, per render vertex (computed once, the first time a pattern is chosen).
// Courses are the geodesic depth below the top edge; the centroid of each course traces the tube's
// axis (down the leg, round the heel, along the foot) and carries a frame without twist. Wales are
// the angle about that axis, so a whole number of cells closes round the leg without a seam.
// aNet0 / aNet1: (x, y) about the axis in that frame and the course position (square cells on a 36 cm
// calf, slightly taller than wide below it), for the tube on +x and on -x. Pantyhose are two leg tubes
// sewn up the centre, so each fragment takes the tube on its own side of x = 0.
function measureTube(layer) {
  const F = layer.fine, P = layer.knitRest, n = F.n, src = layer.src, BIN = .004;
  const next = Array.from({ length: n }, () => []), uses = new Set();
  const link = (a, b) => { const x = P[3*a] - P[3*b], y = P[3*a+1] - P[3*b+1], z = P[3*a+2] - P[3*b+2], l = Math.sqrt(x*x+y*y+z*z); next[a].push(b, l); next[b].push(a, l); };
  for (const f of F.faces) {
    for (let k = 0; k < f.length; k++) {
      const a = f[k], b = f[(k + 1) % f.length], key = Math.min(a, b) * n + Math.max(a, b);
      if (!uses.has(key)) { link(a, b); uses.add(key); }
    }
    if (f.length === 4) { link(f[0], f[2]); link(f[1], f[3]); } // diagonals: graph distance then strays less from the true geodesic
  }
  // Dijkstra from the top edge. Open toe and heel boundaries must not seed courses.
  const depth = new Float64Array(n).fill(Infinity), heap = [];
  const push = (d, v) => { heap.push([d, v]); for (let i = heap.length - 1; i > 0;) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
  const pop = () => {
    const top = heap[0], last = heap.pop();
    if (heap.length) { heap[0] = last; for (let i = 0; ;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } }
    return top;
  };
  const band = layer.mesh.geometry.attributes.aHoseRest;
  src.forEach((v, i) => { if (depth[v] && band.getW(i) === 0) { depth[v] = 0; push(0, v); } });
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
  const nets = [new Float32Array(3 * src.length), new Float32Array(3 * src.length)];
  const p = new THREE.Vector3(), c = new THREE.Vector3(), r = new THREE.Vector3(), o = new THREE.Vector3();
  const { leftHip, leftKnee, leftAnkle } = layer.H.standard.landmarks;
  const hip = leftHip.position, knee = leftKnee.position, ankle = leftAnkle.position;
  src.forEach((v, i) => {
    const d = Number.isFinite(depth[v]) ? depth[v] : 0, t = Math.min(d / BIN, bins - 1.001), k = Math.floor(t), f = t - k;
    p.fromArray(P, 3 * v);
    // In the long straight sections the wales follow the leg axis. Course
    // centroids alone can wobble by several mm at the knee and split a pinstripe.
    const end = p.y > knee[1] ? hip : ankle;
    const turn = THREE.MathUtils.smoothstep(p.y, ankle[1] - .025, ankle[1] + .08)
      * (1 - THREE.MathUtils.smoothstep(p.y, hip[1] - .11, hip[1] + .005));
    const along = THREE.MathUtils.clamp((p.y - knee[1]) / (end[1] - knee[1]), 0, 1);
    const x = THREE.MathUtils.lerp(knee[0], end[0], along), z = THREE.MathUtils.lerp(knee[2], end[2], along);
    tubes.forEach((tube, side) => {
      c.lerpVectors(tube.centre[k], tube.centre[k + 1], f); r.lerpVectors(tube.ref[k], tube.ref[k + 1], f); o.lerpVectors(tube.other[k], tube.other[k + 1], f);
      c.subVectors(p, c);
      nets[side].set([THREE.MathUtils.lerp(c.dot(r), p.z - z, turn), THREE.MathUtils.lerp(c.dot(o), x - (side ? -p.x : p.x), turn),
        tube.course[k] + (tube.course[k + 1] - tube.course[k]) * f], 3 * i);
    });
  });
  const g = layer.mesh.geometry;
  g.setAttribute('aNet0', new THREE.BufferAttribute(nets[0], 3));
  g.setAttribute('aNet1', new THREE.BufferAttribute(nets[1], 3));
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
  const { areas, welt } = layer.mesh.material.userData.hosiery;
  measureStretch(layer, worn, areas, a.array); a.needsUpdate = true;
  welt?.(worn);
}

function vertexAreas(F, P) {
  const out = new Float32Array(F.n);
  for (const face of F.faces) {
    const i=face[0],a=3*i,x=P[a],y=P[a+1],z=P[a+2];
    for (let t = 1; t + 1 < face.length; t++) {
      const j=face[t],k=face[t+1],b=3*j,c=3*k;
      const u=P[b]-x,v=P[b+1]-y,w=P[b+2]-z,p=P[c]-x,q=P[c+1]-y,r=P[c+2]-z;
      const s=Math.sqrt((v*r-w*q)**2+(w*p-u*r)**2+(u*q-v*p)**2)/6;
      out[i]+=s;out[j]+=s;out[k]+=s;
    }
  }
  return out;
}

// The standard cut's areas stay the same on every refit.
function measureStretch(layer, worn, donorArea, out = new Float32Array(layer.src.length)) {
  const wornArea = vertexAreas(layer.fine, worn);
  for (let i = 0; i < out.length; i++) {
    const v = layer.src[i];
    out[i] = donorArea[v] > 1e-12 ? THREE.MathUtils.clamp(wornArea[v] / donorArea[v], .5, 3) : 1;
  }
  return out;
}
