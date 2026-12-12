import { DoubleSide, ShaderChunk } from 'three';

// Softbox shadow for the key light: a blocker search sets a penumbra radius,
// then a disc of percentage-closer taps filters it.
//
// The key uses an orthographic shadow camera. Its depth interval divided by its
// width converts blocker/receiver depth separation into a softbox footprint in UV.
//
// Every tap compares the four texels around it and interpolates the results, so
// neither the blocker estimate nor the visibility jumps when a tap crosses a
// texel. The receiver's depth at each tap is extrapolated along the plane of its
// interpolated normal (not screen derivatives, which change at every triangle edge).
//
// `gap` is the depth separation (metres along the light) below which an occluder
// is treated as the receiver's own surface. Three stores back faces in the map,
// so on a closed body the terminator is the receiver meeting its own far side:
// one texel wide, seen edge-on, and drawn as a texel staircase if compared with a
// tight tolerance. The lighting model already darkens it (Lambert, skin wrap),
// and the ambient occlusion pass supplies contact darkening at that range.
// `slope` scales the normal offset of edge-on receivers for the same reason.
// A plane that cannot shade itself (the floor) keeps a tight tolerance.
export function softboxShadow(light, material, { gap = .0015, slope = 3 } = {}) {
  const cam = light.shadow.camera, range = cam.far - cam.near;
  const penumbra = range / (cam.right - cam.left) * .26;
  const near = (gap * .3 / range).toFixed(6), far = (gap / range).toFixed(6);
  const declare = ['varying vec4 vDirectionalShadowCoord[ NUM_DIR_LIGHT_SHADOWS ];', 'varying vec4 vDirectionalShadowCoord[ NUM_DIR_LIGHT_SHADOWS ];\n    varying vec2 vShadowSlope;'];
  const fragment = ShaderChunk.shadowmap_pars_fragment.replace(...declare).replace(
    'float getShadow( sampler2D',
    `vec2 discTap(int i, float count) {
       float f = float(i) + 0.5, theta = f * 2.399963;
       return sqrt(f / count) * vec2(cos(theta), sin(theta));
     }
     // The four texels around uv and the bilinear weights between them.
     vec4 depth4(sampler2D map, vec2 size, vec2 uv, out vec2 f) {
       vec2 t = uv * size - 0.5, c = (floor(t) + 0.5) / size, e = 1.0 / size;
       f = fract(t);
       return vec4(unpackRGBAToDepth(texture2D(map, c)), unpackRGBAToDepth(texture2D(map, c + vec2(e.x, 0.0))),
                   unpackRGBAToDepth(texture2D(map, c + vec2(0.0, e.y))), unpackRGBAToDepth(texture2D(map, c + e)));
     }
     float bilinear(vec4 v, vec2 f) { return mix(mix(v.x, v.y, f.x), mix(v.z, v.w, f.x), f.y); }
     float getShadow( sampler2D`)
    .replace('#if defined( SHADOWMAP_TYPE_PCF )', `#if defined( SHADOWMAP_TYPE_BASIC )
       vec2 uv = shadowCoord.xy, f;
       float z = shadowCoord.z;
       vec2 slope = clamp(vShadowSlope, vec2(-1.5), vec2(1.5));
       float count = 0.0, sum = 0.0;
       // Both searches must cover the largest penumbra or the shadow ends abruptly mid-filter.
       const float searchRadius = .038;
       for (int i = 0; i < 8; i++) {
         vec2 off = discTap(i, 8.0) * searchRadius;
         count += step(${(gap * .15 / range).toFixed(6)}, z + dot(slope, off) - unpackRGBAToDepth(texture2D(shadowMap, uv + off)));
       }
       if (count > 0.0) { count = 0.0;
       for (int i = 0; i < 8; i++) {
         vec2 off = discTap(i, 8.0) * searchRadius;
         vec4 sep = z + dot(slope, off) - depth4(shadowMap, shadowMapSize, uv + off, f);
         vec4 w = smoothstep(vec4(${near}), vec4(${far}), sep);
         sum += bilinear(w * sep, f); count += bilinear(w, f);
       } }
       shadow = 1.0;
       // No occluder anywhere in the search disc: fully lit, skip the filter.
       if (count > 0.0) {
         float radius = clamp(${penumbra.toFixed(5)} * sum / count, 2.0 / shadowMapSize.x, searchRadius);
         shadow = 0.0;
         for (int i = 0; i < 12; i++) {
           vec2 off = discTap(i, 12.0) * radius;
           vec4 sep = z + dot(slope, off) - depth4(shadowMap, shadowMapSize, uv + off, f);
           shadow += bilinear(1.0 - smoothstep(vec4(${near}), vec4(${far}), sep), f);
         }
         shadow = mix(1.0, shadow / 12.0, min(count, 1.0));
       }
     #elif defined( SHADOWMAP_TYPE_PCF )`);
  // The shadow matrix A maps world space linearly to (u, v, depth); a plane's
  // normal maps by A^-T, which for a scaled rotation is A·n divided by each row's squared length.
  const vertex = ShaderChunk.shadowmap_vertex.replace(
    'shadowWorldPosition = worldPosition + vec4( shadowWorldNormal * directionalLightShadows[ i ].shadowNormalBias, 0 );',
    `mat3 toMap = mat3( directionalShadowMatrix[ i ] );
      vec3 mapRow0 = vec3( toMap[ 0 ][ 0 ], toMap[ 1 ][ 0 ], toMap[ 2 ][ 0 ] ), mapRow1 = vec3( toMap[ 0 ][ 1 ], toMap[ 1 ][ 1 ], toMap[ 2 ][ 1 ] ), mapRow2 = vec3( toMap[ 0 ][ 2 ], toMap[ 1 ][ 2 ], toMap[ 2 ][ 2 ] );
      vec3 mapNormal = toMap * normalize( shadowWorldNormal ) / vec3( dot( mapRow0, mapRow0 ), dot( mapRow1, mapRow1 ), dot( mapRow2, mapRow2 ) );
      vShadowSlope = - mapNormal.xy / ( abs( mapNormal.z ) > 1e-6 ? mapNormal.z : 1e-6 );
      // Slope-scaled normal offset: an edge-on receiver's lookup leaves its own depth ramp.
      float grazing = 1.0 - abs( dot( normalize( shadowWorldNormal ), normalize( mapRow2 ) ) );
      shadowWorldPosition = worldPosition + vec4( shadowWorldNormal * directionalLightShadows[ i ].shadowNormalBias * ( 1.0 + ${slope.toFixed(2)} * grazing ), 0 );`);
  const vertexPars = ShaderChunk.shadowmap_pars_vertex.replace(...declare);
  if (!fragment.includes('vShadowSlope;') || !fragment.includes('depth4(shadowMap') || !vertexPars.includes('vShadowSlope;') || vertex === ShaderChunk.shadowmap_vertex)
    throw Error('three shadow map chunks changed: update the softbox shadow');
  material.shadowSide = DoubleSide;
  const compile = material.onBeforeCompile;
  material.onBeforeCompile = function(shader, renderer) {
    compile.call(this, shader, renderer);
    shader.vertexShader = shader.vertexShader.replace('#include <shadowmap_pars_vertex>', vertexPars).replace('#include <shadowmap_vertex>', vertex);
    shader.fragmentShader = shader.fragmentShader.replace('#include <shadowmap_pars_fragment>', fragment);
  };
}
