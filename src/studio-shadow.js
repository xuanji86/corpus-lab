import { ShaderChunk } from 'three';

// The key uses an orthographic shadow camera. Its depth interval divided by its
// width converts blocker/receiver depth separation into a softbox footprint in UV.
export function softboxShadow(light, material) {
  const cam = light.shadow.camera;
  const penumbra = (cam.far - cam.near) / (cam.right - cam.left) * .26;
  const chunk = ShaderChunk.shadowmap_pars_fragment.replace(
    'float getShadow( sampler2D',
    `vec2 discTap(int i, float count) {
       float f = float(i) + 0.5, theta = f * 2.399963;
       return sqrt(f / count) * vec2(cos(theta), sin(theta));
     }
     float getShadow( sampler2D`)
    .replace('#if defined( SHADOWMAP_TYPE_PCF )', `#if defined( SHADOWMAP_TYPE_BASIC )
       vec2 uv = shadowCoord.xy;
       float z = shadowCoord.z;
       // Predict the receiver's depth at each tap to avoid self-shadowing on a slope.
       vec2 dx = dFdx(uv), dy = dFdy(uv);
       float det = dx.x * dy.y - dx.y * dy.x;
       vec2 slope = abs(det) > 1e-12 ? vec2(dy.y*dFdx(z)-dx.y*dFdy(z), dx.x*dFdy(z)-dy.x*dFdx(z))/det : vec2(0.0);
       slope = clamp(slope, vec2(-1.5), vec2(1.5));
       float count = 0.0, gap = 0.0;
       for (int i = 0; i < 12; i++) {
         vec2 off = discTap(i, 12.0) * .023;
         float depth = unpackRGBAToDepth(texture2D(shadowMap, uv + off));
         float sep = z + dot(slope, off) - depth;
         if (sep > .0005) { gap += sep; count += 1.0; }
       }
       float radius = clamp(${penumbra.toFixed(5)} * gap / max(count, 1.0), 1.0 / shadowMapSize.x, .038);
       shadow = 0.0;
       for (int i = 0; i < 24; i++) {
         vec2 off = discTap(i, 24.0) * radius;
         float depth = unpackRGBAToDepth(texture2D(shadowMap, uv + off));
         shadow += smoothstep(-.0004, .0004, depth - (z + dot(slope, off)));
       }
       shadow /= 24.0;
     #elif defined( SHADOWMAP_TYPE_PCF )`);
  const compile = material.onBeforeCompile;
  material.onBeforeCompile = function(shader, renderer) {
    compile.call(this, shader, renderer);
    shader.fragmentShader = shader.fragmentShader.replace('#include <shadowmap_pars_fragment>', chunk);
  };
}
