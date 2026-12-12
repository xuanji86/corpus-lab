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

// Strain diagram only. Common rotation of both legs must not act like opening
// them. Flexion and axial rotation modulate a load, never create one on their own.
// Pack the centre and the transverse axis (in inverse radii) with the symmetric
// and asymmetric parts of the load. Positive x is the mannequin's left.
export function hipStrain(field, frame, left, right) {
  const { hip: l, across, up } = frame.L, r = frame.R.hip;
  const half = Math.hypot(l[0]-r[0], l[1]-r[1], l[2]-r[2]) * .5;
  const angle = left.abduct + right.abduct;
  const spread = Math.abs(angle) < 1e-6 ? 0 : Math.tanh(angle / 52);
  const load = spread * (spread > 0 ? .32 : .10);
  const gain = a => 1 + .12 * Math.sin(a.flex * Math.PI / 180) + .10 * Math.sin(a.turn * Math.PI / 180);
  const a = gain(left), b = gain(right);
  for (let i=0; i<3; i++) {
    field[i] = (l[i]+r[i]) * .5 - .6 * half * up[i];
    field[i+4] = across[i] / half;
  }
  field[3] = load * (a+b) * .5;
  field[7] = load * (.55 * Math.tanh((left.abduct-right.abduct)/30) + (a-b) * .5);
}

// One continuous map for skin and fitted fabric. Both the displacement and
// its slope vanish at the rim. Multiplication by x keeps the mid-plane fixed.
// The colour measures the derivative of the lateral displacement along that axis.
const hipDiagram = `
  if (uShowStrain > 0.5 && uHip[0].w != 0.0) {
    vec3 q = transformed - uHip[0].xyz, axis = uHip[1].xyz;
    float rr = dot(axis, axis), x = dot(q, axis);
    float w = max(0.0, 1.0 - dot(q, q) * rr);
    float pull = uHip[0].w + x * uHip[1].w;
    transformed += axis * (x * pull * w * w / rr);
    float lateral = (pull + x * uHip[1].w) * w * w - 4.0 * x * x * w * pull;
    vStrain = max(vStrain, abs(lateral));
  }`;

export function applyStrainShader(shader, uniform) {
  shader.uniforms.uShowStrain = uniform;
  if (uniform.hips) shader.uniforms.uHip = uniform.hips;
  shader.vertexShader = patchShader(shader.vertexShader, [
    ['#include <common>', '#include <common>\nattribute float aStrain; varying float vStrain;' +
      (uniform.hips ? '\nuniform float uShowStrain; uniform vec4 uHip[2];' : '')],
    ['#include <begin_vertex>', '#include <begin_vertex>\nvStrain = aStrain;' + (uniform.hips ? hipDiagram : '')],
  ], 'strain');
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
