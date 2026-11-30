// Garment textures seen up close, and the yarn of lace (shared by braView, legwear and hosiery).
//
// Magnification. Close to the body a texel of a 1024 or 2048 garment texture spans several pixels.
// Bilinear filtering then draws each print boundary or lace cut-out as a soft ramp across that texel,
// stepped in diamonds along the texel grid. fabricMap reconstructs the texture from its 4 x 4 nearest
// texels with the Mitchell-Netravali cubic (no grid steps, crisper than bilinear), clamped to the four
// texels around the sample (no ringing). An edge that changes strongly across one texel is steepened to
// about a pixel along the smooth contour of the cubic B-spline: a print's colour boundary between the two
// most different of those four colours, a cut-out (thread against hole) at its alpha threshold. Both stay
// within the four texels, so a sheer panel keeps its partial alpha; detail at the texture's own resolution
// limit (the painted knit of a print, a two-texel tulle) has little B-spline slope and is left soft. Where
// a texel covers a pixel or less, the sample is the mipmapped texture exactly as before, so distant views
// neither change nor shimmer; the two blend while a texel grows from one to two pixels.
//
// Lace (FABRIC_LACE). The threads are round cords: the alpha of the cut-out is their height, so their
// flanks lean the normal away from the thread (about 0.12 mm proud), each thread's width wanders a little
// (the cut-out threshold drifts by low-frequency noise), and the plied yarn shows as fine twisted ridges
// along each thread, faded out before they would fall below a few pixels. Knitted areas of the same
// texture (elastic bands, binding, sheer panels) are told apart by their alpha over two mip levels
// (fabricSolid): they keep the knit of braView.js.
//
// FABRIC_CUT: the alpha threshold of a cut-out (the material's alphaTest when it has one, so the drawn
// lace and the pointer's lace hit test agree; without it no cut-out is steepened); FABRIC_LACE: lace yarn.
import * as THREE from 'three';
import { patchShader } from './strain.js';

const COMMON = `
float fabricRes = 0.0, fabricSolid = 1.0;
vec2 fabricSlope = vec2( 0.0 ), fabricSx = vec2( 0.0 ), fabricSy = vec2( 0.0 ), fabricSt = vec2( 0.0 );
float fabricHash( vec2 p ) { return fract( sin( dot( p, vec2( 127.1, 311.7 ) ) ) * 43758.5453 ); }
float fabricNoise( vec2 p ) {
  vec2 i = floor( p ), f = fract( p ); f *= f * ( 3.0 - 2.0 * f );
  return mix( mix( fabricHash( i ), fabricHash( i + vec2( 1.0, 0.0 ) ), f.x ), mix( fabricHash( i + vec2( 0.0, 1.0 ) ), fabricHash( i + 1.0 ), f.x ), f.y );
}
// tex: the garment texture; on: false keeps the plain filtered sample (and every global at rest).
vec4 fabricMap( sampler2D tex, vec2 uv, bool on ) {
  vec4 filtered = texture2D( tex, uv );
  vec2 size = vec2( textureSize( tex, 0 ) ), st = uv * size - 0.5;
  fabricSx = dFdx( st ); fabricSy = dFdy( st ); fabricSt = st;
  #ifdef FABRIC_LACE
    // Knitted cloth: opaque all around, or a sheer panel's even alpha (it barely changes from a
    // 3-texel to an 11-texel average); lace changes between the two.
    float wide = texture2D( tex, uv, 3.5 ).a;
    fabricSolid = max( smoothstep( 0.92, 0.99, wide ), 1.0 - smoothstep( 0.04, 0.12, abs( texture2D( tex, uv, 1.5 ).a - wide ) ) );
  #endif
  float rho = max( length( fabricSx ), length( fabricSy ) ); // texels per pixel, along the coarser axis
  fabricRes = on ? 1.0 - smoothstep( 0.5, 1.0, rho ) : 0.0;
  if ( fabricRes == 0.0 ) return filtered;
  ivec2 first = ivec2( floor( st ) ) - 1, last = ivec2( size ) - 1;
  vec2 f = fract( st ), f2 = f * f, f3 = f2 * f, g = 1.0 - f;
  // Catmull-Rom weights, cubic B-spline weights and their derivative, for the taps at -1, 0, 1, 2.
  vec4 cx = vec4( -0.5 * f3.x + f2.x - 0.5 * f.x, 1.5 * f3.x - 2.5 * f2.x + 1.0, -1.5 * f3.x + 2.0 * f2.x + 0.5 * f.x, 0.5 * f3.x - 0.5 * f2.x );
  vec4 cy = vec4( -0.5 * f3.y + f2.y - 0.5 * f.y, 1.5 * f3.y - 2.5 * f2.y + 1.0, -1.5 * f3.y + 2.0 * f2.y + 0.5 * f.y, 0.5 * f3.y - 0.5 * f2.y );
  vec4 bx = vec4( g.x * g.x * g.x, 3.0 * f3.x - 6.0 * f2.x + 4.0, -3.0 * f3.x + 3.0 * f2.x + 3.0 * f.x + 1.0, f3.x ) / 6.0;
  vec4 by = vec4( g.y * g.y * g.y, 3.0 * f3.y - 6.0 * f2.y + 4.0, -3.0 * f3.y + 3.0 * f2.y + 3.0 * f.y + 1.0, f3.y ) / 6.0;
  vec4 dx = vec4( -0.5 * g.x * g.x, 1.5 * f2.x - 2.0 * f.x, -1.5 * f2.x + f.x + 0.5, 0.5 * f2.x );
  vec4 dy = vec4( -0.5 * g.y * g.y, 1.5 * f2.y - 2.0 * f.y, -1.5 * f2.y + f.y + 0.5, 0.5 * f2.y );
  vec4 C = vec4( 0.0 ), B = vec4( 0.0 ), Bs = vec4( 0.0 ), Bt = vec4( 0.0 ), held = vec4( 0.0 ), lo = vec4( 1.0 ), hi = vec4( 0.0 ), q[ 4 ];
  for ( int j = 0; j < 4; j ++ ) for ( int i = 0; i < 4; i ++ ) {
    vec4 t = texelFetch( tex, clamp( first + ivec2( i, j ), ivec2( 0 ), last ), 0 );
    float w = bx[ i ] * by[ j ];
    C += cx[ i ] * cy[ j ] * t; B += w * t; Bs += dx[ i ] * by[ j ] * t; Bt += bx[ i ] * dy[ j ] * t;
    held += w * t.a * vec4( t.rgb, 1.0 );
    if ( i == 1 || i == 2 ) if ( j == 1 || j == 2 ) { lo = min( lo, t ); hi = max( hi, t ); q[ 2 * j + i - 3 ] = t; }
  }
  // Edges are measured on the B-spline: a step keeps most of its slope there, while texture detail
  // at the limit of the texture's resolution (a tulle two texels across) is smoothed away and stays soft.
  // A print's colour boundary, among opaque texels: the B-spline's position between the two most
  // different of the four nearest colours, steepened to a pixel (its smooth contour does not show the
  // source's texel steps).
  float edge = sqrt( dot( Bs.rgb, Bs.rgb ) + dot( Bt.rgb, Bt.rgb ) ), opaque = smoothstep( 0.8, 0.95, lo.a );
  vec3 one = q[ 0 ].rgb, two = q[ 1 ].rgb, e = two - one;
  float spread = dot( e, e );
  #define FABRIC_PAIR( a, b ) e = q[ b ].rgb - q[ a ].rgb; if ( dot( e, e ) > spread ) { spread = dot( e, e ); one = q[ a ].rgb; two = q[ b ].rgb; }
  FABRIC_PAIR( 0, 2 ) FABRIC_PAIR( 0, 3 ) FABRIC_PAIR( 1, 2 ) FABRIC_PAIR( 1, 3 ) FABRIC_PAIR( 2, 3 )
  float along = dot( B.rgb - one, two - one ) / max( spread, 1e-6 );
  vec3 steepened = B.rgb + ( clamp( ( along - 0.5 ) * 0.8 / rho + 0.5, 0.0, 1.0 ) - along ) * ( two - one );
  // Elsewhere the Mitchell-Netravali cubic (a third B-spline, two thirds Catmull-Rom); next to transparent
  // texels the colour of the opaque ones only, so a sharpened cut-out does not take on the colour stored
  // under its holes as a dark or light rim.
  vec3 cloth = mix( clamp( mix( C.rgb, B.rgb, 1.0 / 3.0 ), lo.rgb, hi.rgb ), steepened, smoothstep( 0.3, 0.6, edge ) );
  vec4 sharp = vec4( mix( held.rgb / max( held.a, 1e-4 ), cloth, opaque ), 0.0 );
  fabricSlope = vec2( Bs.a, Bt.a );
  sharp.a = mix( C.a, B.a, 1.0 / 3.0 );
  #ifdef FABRIC_CUT
    // A cut-out (an edge onto a hole, alpha near zero): its threshold, on the B-spline, drawn a pixel wide.
    // An edge between two partial alphas (a sheer panel against its band) keeps the cubic: a step to the
    // highest of the four texels would make the panel's border opaque.
    float cut = FABRIC_CUT;
    #ifdef FABRIC_LACE
      cut += 0.12 * ( fabricNoise( st * 0.31 ) - 0.5 );
    #endif
    float perPixel = max( abs( dot( fabricSlope, fabricSx ) ) + abs( dot( fabricSlope, fabricSy ) ), 1e-4 );
    float steep = clamp( ( B.a - cut ) / perPixel + 0.5, 0.0, 1.0 );
    sharp.a = mix( sharp.a, steep, smoothstep( 0.3, 0.6, length( fabricSlope ) ) * ( 1.0 - smoothstep( 0.04, 0.12, lo.a ) ) );
  #endif
  sharp.a = clamp( sharp.a, lo.a, hi.a );
  return mix( filtered, sharp, fabricRes );
}`;

// After the normal map: the lace cords' relief and their plied yarn, as a tangent lean of the normal.
const LACE = `
  #if defined( USE_MAP ) && defined( FABRIC_LACE )
  vec3 fabricPx = dFdx( - vViewPosition ), fabricPy = dFdy( - vViewPosition );
  if ( fabricRes > 0.0 ) {
    vec3 r1 = cross( fabricPy, normal ), r2 = cross( normal, fabricPx );
    float det = dot( fabricPx, r1 );
    det = abs( det ) < 1e-14 ? 1e-14 : det;
    vec3 gs = ( r1 * fabricSx.x + r2 * fabricSy.x ) / det, gt = ( r1 * fabricSx.y + r2 * fabricSy.y ) / det; // texels per metre
    float lace = fabricRes * ( 1.0 - fabricSolid ), across = length( fabricSlope );
    vec3 tilt = - 0.00012 * ( fabricSlope.x * gs + fabricSlope.y * gt );
    // Two plies twisted at 60 degrees to the thread, ~0.3 mm apart; a cosine, so the pattern does not
    // flip where the across-thread direction reverses at a thread's centre line.
    vec2 o = fabricSlope / max( across, 1e-5 ), d = 0.5 * o + 0.8660254 * vec2( - o.y, o.x );
    float perTexel = 1.0 / ( 0.0003 * max( 0.5 * ( length( gs ) + length( gt ) ), 1.0 ) );
    float rho = max( length( fabricSx ), length( fabricSy ) );
    float ply = smoothstep( 0.15, 0.5, across ) * ( 1.0 - smoothstep( 0.12, 0.25, perTexel * rho ) );
    float phase = 6.2831853 * perTexel * dot( fabricSt, d );
    vec3 ridge = d.x * gs + d.y * gt;
    tilt -= ply * 0.4 * sin( phase ) * ridge * inversesqrt( max( dot( ridge, ridge ), 1e-12 ) );
    diffuseColor.rgb *= 1.0 + lace * 0.07 * ply * cos( phase );
    tilt *= lace;
    tilt *= min( 1.0, 0.7 * inversesqrt( max( dot( tilt, tilt ), 1e-8 ) ) );
    normal = normalize( normal * sqrt( max( 1.0 - dot( tilt, tilt ), 0.0 ) ) + tilt );
  }
  #endif
  #include <clearcoat_normal_fragment_begin>`;

// Patch a MeshPhysicalMaterial's fragment shader: the map is sampled through fabricMap (on: a GLSL bool,
// where it applies) and lace detail follows the normal map. Call after any patch that appends to
// '#include <map_fragment>': this expands that chunk.
export function fabricShader(shader, on = 'true') {
  shader.fragmentShader = patchShader(shader.fragmentShader.replace('#include <map_fragment>', THREE.ShaderChunk.map_fragment), [
    ['#include <common>', '#include <common>\n' + COMMON],
    ['texture2D( map, vMapUv )', `fabricMap( map, vMapUv, ${on} )`],
    ['#include <clearcoat_normal_fragment_begin>', LACE],
  ], 'fabric');
}

// The defines of a garment material: the alpha threshold of its cut-outs and whether its texture is lace.
export function fabricDefines(material, { cut = .5, lace = false } = {}) {
  material.defines = { ...material.defines, FABRIC_CUT: cut.toFixed(4) };
  if (lace) material.defines.FABRIC_LACE = '';
}
