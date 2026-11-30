// Maximum absolute engineering strain on incident edges, independent of rigid motion.
export function measureStrain(out, positions, ea, eb, rest, broken, stiffness) {
  out.fill(0);
  let peak = 0;
  for (let i = 0; i < ea.length; i++) {
    if (broken?.[i] || stiffness && stiffness[i] !== 1 || rest[i] < 1e-6) continue;
    const a = ea[i], b = eb[i], u = 3 * a, v = 3 * b;
    const length = Math.hypot(positions[u] - positions[v], positions[u + 1] - positions[v + 1], positions[u + 2] - positions[v + 2]);
    const strain = Math.abs(length / rest[i] - 1);
    out[a] = Math.max(out[a], strain);
    out[b] = Math.max(out[b], strain);
    peak = Math.max(peak, strain);
  }
  return peak;
}

export function applyStrainShader(shader, uniform) {
  shader.uniforms.uShowStrain = uniform;
  shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nattribute float aStrain; varying float vStrain;')
    .replace('#include <begin_vertex>', '#include <begin_vertex>\nvStrain = aStrain;');
  shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\nuniform float uShowStrain; varying float vStrain;')
    .replace('#include <opaque_fragment>', `
      if (uShowStrain > 0.5) {
        float e = clamp(vStrain * 4.0, 0.0, 1.0);
        vec3 cold = vec3(.027, .16, .31), mid = vec3(.035, .58, .49), hot = vec3(.99, .30, .055);
        vec3 heat = mix(mix(cold, mid, smoothstep(0.0, .45, e)), hot, smoothstep(.45, 1.0, e));
        outgoingLight = heat * (.5 + .65 * max(dot(normal, normalize(vec3(-.45, .65, .65))), 0.0));
      }
      #include <opaque_fragment>`);
}

// String/RegExp replacements into a three shader that must all apply: a renamed
// three chunk fails loudly instead of silently rendering the plain material.
export function patchShader(source, edits, owner) {
  for (const [from, to] of edits) {
    const next = source.replace(from, to);
    if (next === source) throw Error(owner + ' shader: three chunk changed, cannot find ' + from);
    source = next;
  }
  return source;
}
