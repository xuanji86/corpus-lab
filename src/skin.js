import * as THREE from 'three';
import { applyStrainShader, patchShader } from './strain.js';
import { accumulateNormals, footFrame, footToes, smooth } from './human.js';
import { applyRows } from './subdiv.js';
import { rng } from './paint.js';

const patch = (source, edits) => patchShader(source, edits, 'skin');

// Tileable height field -> tangent-space normal map. Pores, fine cross-hatched
// skin lines and soft undulation; the areola samples it at a smaller scale.
function periodicNoise(S, cells, seed) {
  const g = new Float32Array(cells * cells);
  let s = seed; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < g.length; i++) g[i] = rnd();
  const out = new Float32Array(S * S);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const fx = x / S * cells, fy = y / S * cells, x0 = Math.floor(fx), y0 = Math.floor(fy), u = fx - x0, v = fy - y0;
    const su = u * u * (3 - 2 * u), sv = v * v * (3 - 2 * v);
    const G = (a, b) => g[((b % cells + cells) % cells) * cells + ((a % cells + cells) % cells)];
    out[y * S + x] = (G(x0, y0) * (1 - su) + G(x0 + 1, y0) * su) * (1 - sv) + (G(x0, y0 + 1) * (1 - su) + G(x0 + 1, y0 + 1) * su) * sv;
  }
  return out;
}

export function makeSkinNormal(S = 512) {
  const h = new Float32Array(S * S);
  const layers = [[4, .5, 3], [11, .3, 5], [29, .16, 7], [70, .08, 11]];
  for (const [c, a, seed] of layers) { const n = periodicNoise(S, c, seed); for (let i = 0; i < h.length; i++) h[i] += n[i] * a; }
  // fine lines: two families of thin grooves following warped stripes
  const warp = periodicNoise(S, 6, 19);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const i = y * S + x, w = warp[i] * 6;
    const l1 = Math.abs(Math.sin((34 * x + 12 * y) / S * Math.PI + w)), l2 = Math.abs(Math.sin((10 * x - 26 * y) / S * Math.PI + w * .7));
    h[i] -= (.09 + .15 * warp[i]) * (Math.max(0, .1 - l1) * 10) ** 2 + .12 * (Math.max(0, .08 - l2) * 12.5) ** 2;
  }
  // pores
  let s = 4242; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  for (let k = 0; k < 900; k++) {
    const px = rnd() * S, py = rnd() * S, r = 1.1 + rnd() * 1.4, d = .35 + rnd() * .3;
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
      const e = (dx * dx + dy * dy) / (r * r); if (e > 4) continue;
      const xx = (Math.floor(px) + dx + S) % S, yy = (Math.floor(py) + dy + S) % S;
      h[yy * S + xx] -= d * Math.exp(-e);
    }
  }
  const data = new Uint8Array(S * S * 4), k = 2.2;
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const H = (a, b) => h[((b + S) % S) * S + ((a + S) % S)];
    const nx = -(H(x + 1, y) - H(x - 1, y)) * k, ny = -(H(x, y + 1) - H(x, y - 1)) * k, l = Math.hypot(nx, ny, 1);
    const o = (y * S + x) * 4;
    data[o] = (nx / l * .5 + .5) * 255; data[o + 1] = (ny / l * .5 + .5) * 255; data[o + 2] = (1 / l * .5 + .5) * 255;
    data[o + 3] = Math.round(255 * THREE.MathUtils.clamp(.28 + h[y * S + x] * .55, 0, 1));
  }
  const t = new THREE.DataTexture(data, S, S, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter;
  t.repeat.set(64, 64); // MakeHuman's UV atlas spans the whole body: tile the detail down to a few centimetres
  t.anisotropy = 8; t.needsUpdate = true;
  return t;
}

// Tileable pigment field for the skin shader (channels mean ≈ .5):
// R haemoglobin blotches (centimetres), G melanin mottling, A surface oil.
export function makeSkinTone(S = 256) {
  const octaves = (a, b, ca, cb, seed) => { const x = periodicNoise(S, ca, seed), y = periodicNoise(S, cb, seed + 1); return x.map((v, i) => a * v + b * y[i]); };
  const r = octaves(.65, .35, 6, 13, 31), g = octaves(.6, .4, 16, 37, 47), a = octaves(.7, .3, 9, 23, 61);
  const data = new Uint8Array(S * S * 4);
  for (let i = 0; i < S * S; i++) { data[4 * i] = 255 * r[i]; data[4 * i + 1] = 255 * g[i]; data[4 * i + 3] = 255 * a[i]; }
  const t = new THREE.DataTexture(data, S, S, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter;
  t.needsUpdate = true;
  return t;
}

// Tileable smooth 3D noise, four independent channels (mean ≈ .5), sampled with the skin's rest position:
// detail anchored to the body itself has no UV seams and no visible tiling on the atlas islands.
export function makeSkinNoise3D(S = 64, cells = 16) {
  const data = new Uint8Array(S * S * S * 4), g = new Float32Array(cells ** 3), m = cells - 1;
  const f = Float32Array.from({ length: S }, (_, i) => { const t = i / S * cells % 1; return t * t * (3 - 2 * t); }), c0 = Int32Array.from({ length: S }, (_, i) => Math.floor(i / S * cells));
  for (let ch = 0; ch < 4; ch++) {
    let s = 7919 * (ch + 1); for (let i = 0; i < g.length; i++) g[i] = (s = (s * 16807) % 2147483647) / 2147483647;
    for (let z = 0; z < S; z++) for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const x0 = c0[x], y0 = c0[y], z0 = c0[z], x1 = (x0 + 1) & m, y1 = (y0 + 1) & m, z1 = (z0 + 1) & m, u = f[x], v = f[y], w = f[z];
      const G = (a, b, c) => g[(c * cells + b) * cells + a], L = (a, b, t) => a + (b - a) * t;
      const n = L(L(L(G(x0, y0, z0), G(x1, y0, z0), u), L(G(x0, y1, z0), G(x1, y1, z0), u), v), L(L(G(x0, y0, z1), G(x1, y0, z1), u), L(G(x0, y1, z1), G(x1, y1, z1), u), v), w);
      data[4 * ((z * S + y) * S + x) + ch] = 255 * n;
    }
  }
  const t = new THREE.Data3DTexture(data, S, S, S);
  t.wrapS = t.wrapT = t.wrapR = THREE.RepeatWrapping; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter;
  t.generateMipmaps = true; t.unpackAlignment = 1; t.needsUpdate = true;
  return t;
}

// The feet and nails, for the skin shader. Per drawn vertex (aSole): the plantar skin (facing the floor, near it) and where
// it bears the weight standing (within millimetres of the floor). Per foot (uFoot): its frame on the floor
// (human.js footFrame), and in that frame (along from the heel, lat outward) the toes (human.js footToes):
// each toe's nail (uNailA: centre along and lat, half length and half width; uNailB: the height
// of the nail's centre, the slope of the toe there, the sag of the nail's sides, the toe's half width) and
// the clefts between the toes (uToeCleft: lat, then along, per foot). The mean atlas UV of the soles is kept
// for setSkinTone.
function setFeetAndNails(material, geometry, H, N) {
  const P = H.base3, n3 = H.n3, L = H.landmarks, floorY = H.floorY, src = H.render.src, NR = src.length;
  const ankleY = Math.max(L.leftAnkle.position[1], L.rightAnkle.position[1]);
  const sole = new Float32Array(2 * n3), aSole = new Float32Array(2 * NR);
  for (let v = 0; v < n3; v++) {
    const h = P[3 * v + 1] - floorY; if (h > .03) continue;
    const m = smooth(.2, .6, -N[3 * v + 1]) * (1 - smooth(.015, .03, h));
    sole[2 * v] = m; sole[2 * v + 1] = m * (1 - smooth(.0005, .0028, h));
  }
  const uv = H.render.uv, soleUV = [];
  for (let r = 0; r < NR; r++) {
    const v = src[r]; aSole[2 * r] = sole[2 * v]; aSole[2 * r + 1] = sole[2 * v + 1];
    if (sole[2 * v] > .7 && r % 7 === 0) soleUV.push(uv[2 * r], uv[2 * r + 1]);
  }
  geometry.setAttribute('aSole', new THREE.BufferAttribute(aSole, 2));
  material.userData.soleUV = Float32Array.from(soleUV);
  const U = material.userData.uniforms, frames = [1, -1].map(s => footFrame(P, floorY, ankleY, s));
  U.uFoot = { value: frames.map(f => new THREE.Vector4(f.origin[0], f.origin[1], f.axis[0], f.axis[1])) };
  U.uFootLen = { value: frames[0].length }; U.uFeetY = { value: floorY + .06 };
  const zero = n => ({ value: Array.from({ length: n }, () => new THREE.Vector4(0, 0, 0, 0)) });
  U.uNailA = zero(10); U.uNailB = zero(10); U.uToeCleft = zero(4);
  // Two points on each fingernail ride the same rest mesh as the skin detail, across UV seams.
  const nails = H.armRig?.().nails;
  U.uFingerBed = zero(10); U.uFingerAxis = zero(10);
  for (const [side, first] of [['L', 0], ['R', 5]]) nails?.[side]?.forEach(([root, tip], k) => {
    const a = new THREE.Vector3().fromArray(P, 3 * root), b = new THREE.Vector3().fromArray(P, 3 * tip);
    const axis = b.clone().sub(a), length = axis.length();
    a.lerp(b, .5); axis.normalize();
    U.uFingerBed.value[first + k].set(a.x, a.y, a.z, [.0053, .0042, .0043, .004, .0033][k]);
    U.uFingerAxis.value[first + k].set(axis.x, axis.y, axis.z, length * .5);
  });
  frames.forEach((f, fi) => {
    const toes = footToes(P, floorY, f, fi ? -1 : 1);
    if (!toes) return;
    toes.clefts.forEach((c, k) => { U.uToeCleft.value[2 * fi].setComponent(k, c.lat); U.uToeCleft.value[2 * fi + 1].setComponent(k, c.along); });
    // the top of the toe near (t, l): the highest skin within 1.5 mm
    const top = (t, l) => { let y = -Infinity; for (const p of toes.points) if (Math.abs(p[0] - t) < .0015 && Math.abs(p[1] - l) < .0015) y = Math.max(y, p[2]); return y; };
    toes.tips.forEach(({ along: tip, lat, half }, k) => {
      const big = k === 0, hw = (big ? .68 : .64) * half, hl = (big ? .92 : .82) * hw, c = tip - hl - .0012;
      const yc = top(c, lat), slope = (top(c + .7 * hl, lat) - top(c - .7 * hl, lat)) / (1.4 * hl);
      if (!Number.isFinite(yc) || !Number.isFinite(slope)) return;
      U.uNailA.value[5 * fi + k].set(c, lat, hl, hw); U.uNailB.value[5 * fi + k].set(yc, slope, .45 * hw, half);
    });
  });
}

const NAVEL_UV = [.3809, .5679]; // the centre of the navel in MakeHuman's skin atlas (public/skins/*.jpg)

// Per drawn vertex: the rest position the 3D detail hangs on, and body regions from the rig weights and
// landmarks (x: knees and elbows, rough with creases; y: breasts and belly, fine; z: hands; w: thin skin
// where veins show). Plus a sparse grid of moles and freckles at seeded surface points. The drawn mesh
// keeps its vertices across body styles and sliders, so this is done once.
export function setSkinBody(material, geometry, H) {
  const n3 = H.n3, P = H.base3, L = H.landmarks, src = H.render.src, NR = src.length;
  const lift = w => applyRows(H.S3, applyRows(H.S2, w, new Float32Array(H.n2), 1), new Float32Array(n3), 1);
  const arm = lift(H.arm1), leg = H.leg1 ? lift(H.leg1) : new Float32Array(n3), N = new Float32Array(3 * n3);
  accumulateNormals(H.faces3, null, P, N, Uint32Array.from({ length: n3 }, (_, i) => i));
  const knee = L.leftKnee.position, elbow = L.leftElbow.position, wrist = L.leftWrist.position, hip = L.leftHip.position;
  const tips = [1, -1].map(s => Array.from(P.subarray(3 * H.tip[s], 3 * H.tip[s] + 3)));
  const near = (c, a, b, x) => 1 - smooth(a, b, Math.abs(x - c));
  const zone = new Float32Array(4 * n3);
  for (let v = 0; v < n3; v++) {
    const x = P[3 * v], y = P[3 * v + 1], z = P[3 * v + 2], s = x >= 0 ? 1 : -1, out = s * N[3 * v], nz = N[3 * v + 2];
    const a = arm[v], l = Math.min(1, Math.abs(leg[v])), t = tips[x >= 0 ? 0 : 1];
    const hand = a * (1 - smooth(wrist[1] - .035, wrist[1] + .005, y));
    const rough = Math.max(l * near(knee[1], .03, .075, y), a * near(elbow[1], .025, .06, y) * (.65 + .35 * smooth(elbow[2] + .01, elbow[2] - .025, z)));
    const fine = (1 - a) * (1 - l) * smooth(-.2, .5, nz) * smooth(hip[1], hip[1] + .08, y);
    const d = Math.hypot(x - t[0], y - t[1], z - t[2]), thigh = (hip[1] - y) / (hip[1] - knee[1]);
    const veins = Math.max((1 - a) * (1 - smooth(.05, .11, d)) * smooth(t[1] - .03, t[1] + .025, y), // the upper breast
      l * near(.35, .25, .45, thigh) * smooth(.1, .6, -out), // the inner thigh
      hand * smooth(.1, .6, out), // the back of the hand
      a * near(wrist[1] + .05, .025, .06, y) * smooth(.1, .6, nz - .5 * out)); // the inner wrist
    zone[4 * v] = rough; zone[4 * v + 1] = fine; zone[4 * v + 2] = hand; zone[4 * v + 3] = veins;
  }
  const rest = new Float32Array(3 * NR), zones = new Float32Array(4 * NR);
  for (let r = 0; r < NR; r++) { const v = src[r]; for (let k = 0; k < 3; k++) rest[3 * r + k] = P[3 * v + k]; for (let k = 0; k < 4; k++) zones[4 * r + k] = zone[4 * v + k]; }
  geometry.setAttribute('aRest', new THREE.BufferAttribute(rest, 3));
  geometry.setAttribute('aZone', new THREE.BufferAttribute(zones, 4));
  setFeetAndNails(material, geometry, H, N);

  // Moles and freckles: one per 2 cm grid cell at most; each cell holds the spot (centre, radius; freckles
  // negative) whose disc reaches into it. Points are face centres picked by area, off the areolae.
  const cell = .02, lo = H.bounds.min.map(c => c - cell), dim = H.bounds.max.map((c, k) => Math.ceil((c + cell - lo[k]) / cell));
  const grid = new Float32Array(4 * dim[0] * dim[1] * dim[2]), F = H.faces3, rnd = rng(20240917);
  const area = f => { const p = k => P.subarray(3 * f[k], 3 * f[k] + 3), A = p(0), B = p(1), C = p(2); const u = [0, 1, 2].map(k => B[k] - A[k]), w = [0, 1, 2].map(k => C[k] - A[k]); return Math.hypot(u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]); };
  const MOLES = 24, FRECKLES = 70; // lazy: a fixed count for every body style, could scale with the surface area
  for (let placed = 0, tries = 0; placed < MOLES + FRECKLES && tries < 20000; tries++) {
    const f = F[Math.floor(rnd() * F.length)]; if (rnd() > area(f) / 4e-5) continue;
    const c = [0, 1, 2].map(k => f.reduce((sum, v) => sum + P[3 * v + k], 0) / f.length);
    if (tips.some(t => Math.hypot(c[0] - t[0], c[1] - t[1], c[2] - t[2]) < .05)) continue;
    const mole = placed < MOLES, r = mole ? .0005 + .001 * rnd() ** 2 : .0006 + .0007 * rnd();
    // freckles gather on the shoulders, upper chest and upper back
    if (!mole && rnd() > smooth(L.leftUnderbust.position[1] - .05, L.leftShoulder.position[1], c[1])) continue;
    const e = 2 * r, cells = []; // the drawn disc: up to 1.45 r of soft edge, stretched by up to 1/0.8 (skin.js shader)
    for (const dx of [-e, e]) for (const dy of [-e, e]) for (const dz of [-e, e]) cells.push([c[0] + dx, c[1] + dy, c[2] + dz].map((q, k) => Math.floor((q - lo[k]) / cell)));
    const ids = [...new Set(cells.map(([i, j, k]) => (k * dim[1] + j) * dim[0] + i))];
    if (ids.some(i => grid[4 * i + 3] !== 0)) continue;
    for (const i of ids) grid.set([...c, mole ? r : -r], 4 * i);
    placed++;
  }
  const spots = new THREE.Data3DTexture(grid, ...dim);
  spots.type = THREE.FloatType; spots.minFilter = spots.magFilter = THREE.NearestFilter; spots.unpackAlignment = 1; spots.needsUpdate = true;
  // The navel is flat in the donor mesh. Displace the broad dimple in the
  // vertex shader and leave the finer upper lip to the normal shader.
  let navel = 0, best = Infinity;
  for (let r = 0; r < NR; r++) { const d = (H.render.uv[2 * r] - NAVEL_UV[0]) ** 2 + (H.render.uv[2 * r + 1] - NAVEL_UV[1]) ** 2; if (d < best) { best = d; navel = src[r]; } }
  // Forearm coverage, dimple and the temporary imprint of a released cuff.
  const studio = new Uint8Array(3*NR);
  for (let r = 0; r < NR; r++) {
    const v = src[r], o = 3*v, y = P[o+1];
    studio[3*r] = Math.round(255 * arm[v] * smooth(wrist[1]-.01,wrist[1]+.045,y) * (1-smooth(elbow[1]-.03,elbow[1]+.045,y)));
    const x = P[o]-P[3*navel], dy = y-P[3*navel+1], z = P[o+2]-P[3*navel+2];
    if (x*x + dy*dy + z*z < .0006) {
      const radius = Math.hypot(x/.005,dy/.009);
      studio[3*r+1] = Math.round(255 * (1 - smooth(0, 2.2, radius)));
    }
  }
  geometry.setAttribute('aStudio', new THREE.BufferAttribute(studio, 3, true));
  Object.assign(material.userData.uniforms, { uSpots: { value: spots }, uSpotOrigin: { value: new THREE.Vector3(...lo) }, uSpotCell: { value: cell },
    uNavel: { value: new THREE.Vector3().fromArray(P, 3 * navel) }, uNavelUv: { value: new THREE.Vector2(...NAVEL_UV) } });
}

// Short forearm fibres. A root is a fixed barycentric point, so it tracks
// the same patch of skin through wrist twists and across UV seams.
export function forearmFibres(skin) {
  const {position,normal,aStudio,aRest}=skin.attributes, I=skin.index.array, rnd=rng(81);
  const strands=[], rgba=[];
  for(let i=0;i<I.length;i+=3) {
    const a=I[i], b=I[i+1], c=I[i+2];
    if(aStudio.getX(a)<.25 || rnd()>aStudio.getX(a)*.68) continue;
    const u=Math.sqrt(rnd()), v=u*rnd(), length=.0006+.0012*rnd();
    const tips=[a,b,c].sort((j,k)=>aRest.getY(j)-aRest.getY(k));
    strands.push({a:3*a,b:3*b,c:3*c,x:1-u,y:u-v,z:v,from:3*tips[2],to:3*tips[0],length});
    rgba.push(.22,.13,.08,.09, .95,.78,.54,.15);
  }
  const geo=new THREE.BufferGeometry(), dst=new THREE.BufferAttribute(new Float32Array(6*strands.length),3);
  geo.setAttribute('position',dst.setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute('color',new THREE.Float32BufferAttribute(rgba,4));
  const mat=new THREE.LineBasicMaterial({vertexColors:true,transparent:true,depthWrite:false});
  const mesh=new THREE.LineSegments(geo,mat);
  mesh.frustumCulled=false; mesh.name='Forearm fibres';
  let version=-1;
  const tangent=new THREE.Vector3(), end=new THREE.Vector3();
  function update(fade) {
    mesh.visible=fade>0;
    if (!mesh.visible) return;
    mat.opacity=fade;
    if(version===position.version) return;
    version=position.version;
    const P=position.array, N=normal.array, out=dst.array;
    let o=0;
    for(const {a,b,c,x,y,z,from,to,length} of strands) {
      tangent.fromArray(P,to).sub(end.fromArray(P,from)).normalize();
      for(let j=0;j<3;j++) {
        const p=x*P[a+j]+y*P[b+j]+z*P[c+j], n=x*N[a+j]+y*N[b+j]+z*N[c+j];
        out[o+j]=p; out[o+j+3]=p+length*(.72*tangent.getComponent(j)+.56*n);
      }
      o+=6;
    }
    dst.needsUpdate=true;
  }
  return {mesh,update};
}

// Physical skin over a photographed diffuse map (MakeHuman, CC0), tinted to the chosen tone.
//
// The atlas is ~1 texel/mm, so close views add procedural detail on top of it:
// a finer octave of the relief normal, pigment variation and micro-cavities that
// darken the albedo slightly and occlude specular. On the rest position (setSkinBody), fading out
// with distance: blood and melanin mottling, veins under thin skin, moles and freckles, pores and
// creases that change with the region (knees, elbows, hands, breasts and belly) and roughness with it. Lighting:
// - diffuse: red light scatters under the skin past the micro relief and around
//   the terminator; blue stays near the surface (per-channel normal blend and wrap);
// - the key light's penumbra keeps red longest (light scattered in from the lit side);
// - specular: a broad lobe plus a tight oily one, roughness varying with the oil field.
export function makeSkinMaterial() {
  const m = new THREE.MeshPhysicalMaterial({
    roughness: .55, ior: 1.4, specularIntensity: .9, normalMap: makeSkinNormal(), normalScale: new THREE.Vector2(.45, .45),
  });
  const U = m.userData.uniforms = { uTint: { value: new THREE.Color(1, 1, 1) }, uAreola: { value: new THREE.Color('#b9776e') }, uAreolaDepth: { value: 1 }, uSkinTone: { value: makeSkinTone() },
    uStudio: { value: 0 }, uActivity: { value: 0 },
    uPressure: { value: 0 }, uRecovery: { value: 0 }, uPads: { value: Array.from({length:6},()=>new THREE.Vector4()) },
    uNoise3: { value: makeSkinNoise3D() }, uPale: { value: 1 }, uDetail: { value: 1 }, // uDetail: 0 drops the rest-space detail (before/after views)
    uFeetY: { value: -Infinity }, uSoleGain: { value: new THREE.Vector3(1, 1, 1) }, uSoleTone: { value: new THREE.Vector3(.75, .45, .3) }, uNailTone: { value: new THREE.Vector3(.8, .55, .5) } }; // the feet and nails: setFeetAndNails, setSkinTone
  m.userData.uShowStrain = { value: 0 };
  // Pressure pushes blood away quickly. After release the pressure field fades before the slower
  // colour response already carried by aFlush. Keep the last contacts in body space during recovery.
  const inverse = new THREE.Matrix4(), point = new THREE.Vector3();
  m.userData.touch = (dt, body, upper, lower) => {
    const P = U.uPressure, recovery=U.uRecovery;
    if (!U.uStudio.value) { P.value=recovery.value=0; return false; }
    const contact = upper.pusher || upper.squeeze ? upper : lower;
    const push = contact?.pusher, grip = contact?.squeeze;
    if (!push && !grip && !P.value && !recovery.value) return false;
    if (push || grip) {
      inverse.copy(body.matrixWorld).invert();
      for (let i=0; i<U.uPads.value.length; i++) {
        const out=U.uPads.value[i], p=push ? i===0 && push : grip.contacts[i];
        if (!p) {out.w=0;continue;}
        point.set(p.x,p.y,p.z).applyMatrix4(inverse);
        if (i===0 && (out.w<=0 || (point.x-out.x)**2+(point.y-out.y)**2+(point.z-out.z)**2>p.r*p.r))
          P.value=recovery.value=0;
        out.set(point.x,point.y,point.z,p.r);
      }
    }
    const goal=push ? smooth(.019,.025,push.r) : grip?.amount ?? 0;
    P.value=THREE.MathUtils.damp(P.value,goal,goal>P.value?23:6.5,dt);
    // Capillary refill follows a sustained contact more slowly than a tap.
    recovery.value=THREE.MathUtils.damp(recovery.value,goal,goal>recovery.value?3.5:1.8,dt);
    if (P.value<.001 && !goal) P.value=0;
    if (recovery.value<.003 && !goal) recovery.value=0;
    return true;
  };
  m.onBeforeCompile = s => {
    Object.assign(s.uniforms, U);
    s.vertexShader = patch(s.vertexShader, [
      ['#include <common>', `#include <common>
attribute vec2 aMask, aSole; attribute float aFlush, aShut; attribute vec3 aRest, aStudio; attribute vec4 aZone;
uniform float uPressure, uRecovery; uniform vec4 uPads[6]; varying float vPale;
varying vec2 vMask, vSole; varying float vFlush, vForearm, vShut; varying vec3 vRest; varying vec4 vZone;
uniform float uStudio, uDetail;`],
      ['#include <uv_vertex>', '#include <uv_vertex>\nvMask = aMask; vFlush = aFlush; vShut = aShut; vRest = aRest; vZone = aZone; vSole = aSole; vForearm = aStudio.x;'],
      ['#include <begin_vertex>', `#include <begin_vertex>
transformed -= objectNormal * ( uStudio * uDetail * dot( aStudio.yz, vec2(.003,.004) ) );
vPale = 0.;
#ifndef HEAD_FORM
  if ( max(uPressure,uRecovery) > .001 && uStudio > .5 ) {
    for ( int j=0; j<6; j++ ) {
      vec4 pad=uPads[j]; if ( pad.w<=0. ) break;
      float distanceToPad=length(position-pad.xyz)-pad.w;
      vPale=max(vPale,1.-smoothstep(.001,.012,distanceToPad));
    }
    vPale *= uPressure - .55 * max(0.,uRecovery-uPressure);
  }
#endif`],
    ]);
    const lights = patch(THREE.ShaderChunk.lights_physical_pars_fragment, [
      ['reflectedLight.directDiffuse += irradiance * BRDF_Lambert( material.diffuseColor );',
        `vec3 nl = mix( vec3( dot( skinSmoothNormal, directLight.direction ) ), vec3( dot( geometryNormal, directLight.direction ) ), vec3( 0.40, 0.70, 0.85 ) );
  vec3 wrap = vec3( 0.50, 0.20, 0.09 );
  wrap += skinThin * vec3(.24,.06,.015);
  vec3 spread = pow( max( nl + wrap, 0.0 ) / ( 1.0 + wrap ), vec3( 1.5 ) );
  // The softer red lobe is strongest on thin skin at grazing incidence.
  float grazing = 1.0 - abs( dot( skinSmoothNormal, directLight.direction ) );
  float scatter = skinThin * grazing * grazing;
  reflectedLight.directDiffuse += mix( vec3( dotNL ), spread, 0.6 + .18*scatter ) * directLight.color * BRDF_Lambert( material.diffuseColor );
  reflectedLight.directDiffuse += skinFuzz * smoothstep( -0.35, 0.65, dot( skinSmoothNormal, directLight.direction ) ) * directLight.color * vec3( 0.055, 0.042, 0.032 );`],
      ['reflectedLight.indirectDiffuse += irradiance * BRDF_Lambert( material.diffuseColor );',
        `// Ambient light has a shorter path into the fine creases.
  float occlusion = uStudio * uDetail * (1.0 - skinCavity) * (1.0 - .35 * skinThin);
  reflectedLight.indirectDiffuse += irradiance * BRDF_Lambert( material.diffuseColor )
    * (1.0 - occlusion * vec3(.055,.083,.098));`],
      ['reflectedLight.directSpecular += irradiance * BRDF_GGX( directLight.direction, geometryViewDir, geometryNormal, material );',
        `PhysicalMaterial oily = material;
  oily.roughness = max( material.roughness * ( 0.6 - 0.1 * skinMoisture ), 0.14 );
  reflectedLight.directSpecular += irradiance * mix( BRDF_GGX( directLight.direction, geometryViewDir, geometryNormal, material ),
    BRDF_GGX( directLight.direction, geometryViewDir, geometryNormal, oily ), 0.1 + 0.28 * skinMoisture );`],
    ]);
    const shadowed = patch(THREE.ShaderChunk.lights_fragment_begin, [[
      /directLight\.color \*= \( directLight\.visible && receiveShadow \) \? (getShadow\( directionalShadowMap\[ i \][^;]*\)) : 1\.0;/,
      'directLight.color *= ( directLight.visible && receiveShadow ) ? skinPenumbra( $1 ) : vec3( 1.0 );']]);
    const nmap = patch(THREE.ShaderChunk.normal_fragment_maps, [[
      'vec3 mapN = texture2D( normalMap, vNormalMapUv ).xyz * 2.0 - 1.0;',
      `skinSmoothNormal = normal;
  vec3 mapN = skinDetail.rgb * 2.0 - 1.0;
  mapN.xy += ( skinMicro.rg * 2.0 - 1.0 ) * .45 * mix(1., .5+.5*skinNear, uStudio);
  mapN.xy += ( skinRelief.rg * 2.0 - 1.0 ) * ( 0.18 + 0.50 * vMask.x );
  mapN.xy *= 1.0 + uDetail * ( 0.55 * vZone.x - 0.1 * vZone.y + 0.2 * vZone.z + 0.28 * skinLoad );
  mapN.xy *= 1.0 - .32 * skinTension;
  mapN.xy *= 1.0 - 0.75 * max( footMask, nailMask );
  // Surface tension rounds the wet highlights. Filter with the pixel footprint
  // so that individual beads merge into a sheen when zoomed out.
  mapN.xy += skinMoisture * skinNear * smoothstep(.54,.84,skinN3.b) * (skinN3.rg-.5) * .30;`],
      ['normal = normalize( tbn * mapN );', `normal = normalize( tbn * mapN );
  // creases as a rest-space height gradient: transverse folds over knees and elbows, a fine crosshatch on the hands
  vec3 skinGrad = vec3( 0.0 );
  if ( vZone.x + vZone.z > 0.01 ) {
    // rows undulate over centimetres and break into pieces of one or two centimetres
    float warp = ( skinN1.a - 0.5 ) * 1.2, warp2 = ( skinN2.a - 0.5 ) * 1.5;
    float folds = vZone.x * ( 1.0 + 0.75 * skinLoad );
    skinGrad.y += folds * 0.5 * smoothstep( 0.4, 0.7, skinN2.b ) * skinFold( vRest.y, 330.0, warp );
    skinGrad += folds * 0.3 * smoothstep( 0.45, 0.7, skinN2.a ) * skinFold( vRest.y + 0.3 * vRest.x, 520.0, warp * 1.3 + 0.3 ) * vec3( 0.29, 0.96, 0.0 );
    skinGrad.y += 0.55 * max( skinLoad, 0.0 ) * skinFold( vRest.y, 165.0, warp * .5 );
    if ( jointFold > .001 ) {
      float slope = 0.16 * ( skinN1.g - 0.5 );
      skinGrad += jointFold * 0.75 * skinFold( vRest.y + slope * abs( vRest.x ), 108.0, warp2 * .40 ) * vec3( slope * sign( vRest.x ), 1.0, 0.0 );
    }
    skinGrad += vZone.z * ( 1.0 - nailMask ) * ( 0.15 + 0.15 * smoothstep( 0.3, 0.6, skinN2.b ) ) * ( skinFold( vRest.y + 0.8 * vRest.z, 720.0, warp2 ) * vec3( 0.0, 0.78, 0.62 )
      + 0.7 * skinFold( vRest.y - 0.8 * vRest.z, 610.0, warp * 2.0 + 0.5 ) * vec3( 0.0, 0.78, -0.62 ) );
  }
  skinGrad += limbGrad;
  if ( dot( navelQ, navelQ ) < 0.0006 ) {
    vec2 e = vec2( 0.0003, 0.0 );
    skinGrad.xy += vec2( navelHeight( navelQ.xy + e ) - navelHeight( navelQ.xy - e ), navelHeight( navelQ.xy + e.yx ) - navelHeight( navelQ.xy - e.yx ) ) / 0.0006;
  }
  // Carry the rest-space relief with the turning limb. Its slopes along a pixel's x/y offsets
  // give the tangent gradient in the drawn triangle, including the change of spacing of a crease.
  vec3 skinGradV = ( dot( skinGrad, restDx ) * cross( liveDy, skinSmoothNormal )
    + dot( skinGrad, restDy ) * cross( skinSmoothNormal, liveDx ) ) * uDetail / max( skinArea, 1e-11 );
  if (uStudio > .5 && uActivity > .003)
    skinGradV += .00022 * ( dFdx(bead)*cross(liveDy,skinSmoothNormal) + dFdy(bead)*cross(skinSmoothNormal,liveDx) ) / max(skinArea,1e-11);
  skinGradV *= inversesqrt( max( 1.0, 4.0 * dot( skinGradV, skinGradV ) ) );
  normal = normalize( normal - ( skinGradV - dot( skinGradV, normal ) * normal ) );`]]);
    s.fragmentShader = patch(s.fragmentShader, [
      ['#include <common>', `#include <common>
uniform vec3 uTint; uniform vec3 uAreola; uniform float uAreolaDepth; uniform sampler2D uSkinTone;
uniform sampler3D uNoise3, uSpots; uniform vec3 uSpotOrigin, uNavel; uniform vec2 uNavelUv; uniform float uSpotCell, uPale, uDetail;
uniform float uStudio, uActivity; varying float vForearm, vPale;
uniform vec4 uFingerBed[ 10 ], uFingerAxis[ 10 ];
varying vec2 vMask; varying float vFlush; varying float vShut; varying vec3 vRest; varying vec4 vZone; varying vec2 vSole;
uniform vec4 uFoot[ 2 ], uNailA[ 10 ], uNailB[ 10 ], uToeCleft[ 4 ]; uniform float uFootLen, uFeetY; uniform vec3 uSoleGain, uSoleTone, uNailTone;
vec3 skinSmoothNormal, limbGrad;
float skinCavity, skinPx, skinNavel, skinNavelGloss, footMask, nailMask;
float skinFuzz, skinMoisture, skinThin, bead;
// slope of one groove across x (metres), w wide
float footCrease( float x, float w ) { float u = x / w; return - 1.4 * u * exp( - u * u ); }
// The navel as a height field (metres) over the rest-space offset from its centre (x across, y up; it faces +z):
// a broad soft dimple around an upright oval hole, and a fold over the upper edge that hides the top of the hole.
float navelHeight( vec2 p ) {
  float r = length( p / vec2( 0.0050, 0.0090 ) );
  vec2 lip = ( p - vec2( 0.0, 0.0058 ) ) / vec2( 0.0042, 0.003 );
  return -0.0030 * ( 1.0 - smoothstep( 0.0, 2.2, r ) ) - 0.0018 * ( 1.0 - smoothstep( 0.2, 0.95, r ) )
    + 0.0010 * exp( -dot( lip, lip ) );
}
const mat3 SKIN_ROT = mat3( 0.00, 0.80, 0.60, -0.80, 0.36, -0.48, -0.60, -0.48, 0.64 );
// slope of a row of thin grooves along x (metres), \`freq\` per metre; fades before the rows alias
float skinFold( float x, float freq, float warp ) {
  float d = fract( x * freq + warp ) - 0.5;
  return 5.0 * d * exp( -70.0 * d * d ) * ( 1.0 - smoothstep( 0.25, 0.5, skinPx * freq ) );
}
vec3 skinPenumbra( float s ) { return pow( vec3( s ), vec3( 0.6, 0.95, 1.1 ) ); }`],
      ['#include <map_fragment>', `#include <map_fragment>
	diffuseColor.rgb *= uTint;
	// the navel (setSkinBody): the atlases paint it as a flat orange-brown blob (a second, fainter one below it in
	// the light atlas, a photographed shadow beside it in the dark one). Fill a disc of the atlas over them from its
	// edge (each point blends the edge points level with it and above and below it, nearer ones more), then shade the
	// pit: darker and warmer inside, deepest under the upper fold.
	vec3 navelQ = vRest - uNavel; skinNavel = 0.0; skinNavelGloss = 1.0;
	if ( dot( navelQ, navelQ ) < 0.0006 ) {
		#ifdef USE_MAP
			const float R = 0.0135; // in UV: 14 mm across, 20 mm up and down
			vec2 c = uNavelUv + vec2( 0.0, -0.0027 ), d = vMapUv - c; // centred 4 mm below the navel
			if ( dot( d, d ) < R * R ) { // the edge at a 4-texel blur (an explicit level, also safe inside the branch)
				float xr = sqrt( R * R - d.y * d.y ), yr = sqrt( R * R - d.x * d.x );
				vec4 w = 1.0 / max( vec4( xr + d.x, xr - d.x, yr + d.y, yr - d.y ), 1e-5 );
				vec3 fill = w.x * textureLod( map, vec2( c.x - xr, vMapUv.y ), 2.0 ).rgb + w.y * textureLod( map, vec2( c.x + xr, vMapUv.y ), 2.0 ).rgb
					+ w.z * textureLod( map, vec2( vMapUv.x, c.y - yr ), 2.0 ).rgb + w.w * textureLod( map, vec2( vMapUv.x, c.y + yr ), 2.0 ).rgb;
				diffuseColor.rgb *= mix( vec3( 1.0 ), fill / dot( w, vec4( 1.0 ) ) / max( sampledDiffuseColor.rgb, vec3( 0.002 ) ), uDetail * ( 1.0 - smoothstep( 0.8 * R, R, length( d ) ) ) );
			}
		#endif
		float navelR = length( navelQ.xy / vec2( 0.0050, 0.0090 ) );
		// the hole: a soft upright slit, darkest at the top where the fold hangs over it; the dimple around it a little darker
		skinNavel = uDetail * ( 1.0 - smoothstep( 0.25, 1.0, length( ( navelQ.xy - vec2( 0.0, 0.0015 ) ) / vec2( 0.0036, 0.0088 ) ) ) );
		skinNavel *= 0.5 + 0.5 * smoothstep( -0.005, 0.0035, navelQ.y );
		skinNavelGloss = 1.0 - 0.8 * uDetail * ( 1.0 - smoothstep( 0.6, 2.0, navelR ) ); // no glints in the hole or on the dimple around it
		diffuseColor.rgb *= mix( vec3( 1.0 ), vec3( 0.48, 0.40, 0.42 ), skinNavel ) * ( 1.0 - 0.20 * uDetail * ( 1.0 - smoothstep( 0.3, 2.0, navelR ) ) );
	}
	vec4 skinDetail = texture2D( normalMap, vNormalMapUv );
	vec4 skinRelief = texture2D( normalMap, vNormalMapUv * 0.293 + 0.31 );
	vec4 skinMicro = texture2D( normalMap, vNormalMapUv * 2.71 + vec2( 0.13, 0.57 ) );
	vec4 tone = texture2D( uSkinTone, vNormalMapUv * 0.109 );
	float grain = skinDetail.a;
	skinCavity = smoothstep( 0.12, 0.5, mix( grain, skinMicro.a, 0.35 ) );
	diffuseColor.rgb *= 1.0 + ( tone.r - 0.5 ) * vec3( 0.12, -0.04, -0.05 ) + ( tone.g - 0.5 ) * vec3( -0.06, -0.08, -0.11 );
	diffuseColor.rgb *= mix( vec3( 0.93, 0.9, 0.9 ), vec3( 1.0 ), skinCavity );
	// colour detail on the rest position (metres): seamless across the atlas islands, untiled, and gone
	// by the time a pixel covers a few millimetres, so the full figure keeps the photographed colour
	vec3 restDx = dFdx( vRest ), restDy = dFdy( vRest ), liveDx = -dFdx( vViewPosition ), liveDy = -dFdy( vViewPosition );
	skinPx = max( length( restDx ), length( restDy ) );
	float skinArea = length( cross( liveDx, liveDy ) );
	// Projected pixel footprint cancels in this ratio. A rigid rotation leaves it at one.
	float areaRatio = skinArea / max( length( cross( restDx, restDy ) ), 1e-11 );
	// Rest-space grain travels with the mesh. Attenuate the pore slopes
	// when it stretches, retaining the authored relief under rigid motion.
	float skinTension = uStudio*uDetail*smoothstep(1.015,1.35,areaRatio);
	float skinLoad = vZone.x * clamp( ( 1.0 - areaRatio ) * 2.2, -1.0, 1.0 );
	float skinNear = uDetail * ( 1.0 - smoothstep( 0.0004, 0.0012, skinPx ) ), skinMid = uDetail * ( 1.0 - smoothstep( 0.0012, 0.004, skinPx ) );
	vec4 skinN1 = texture( uNoise3, vRest * 3.1 ); // 2 cm cells
	vec4 skinN2 = texture( uNoise3, SKIN_ROT * vRest * 8.9 + 0.37 ); // 7 mm
	vec4 skinN3 = texture( uNoise3, SKIN_ROT * SKIN_ROT * vRest * 20.8 + 0.71 ); // 3 mm
	// Compare the lengths of the same transverse line in both triangles.
	// Dividing by area stretch isolates axial compression even during a twist.
	float limb = uStudio * uDetail * max( vForearm, vZone.x ), jointFold = 0.0;
	skinMoisture = 0.0; skinFuzz = 0.0; bead=0.;
	// Thinner skin on the hands, inside of the wrist and around the elbow scatters more
	// light past the terminator. The rest-space mask remains stable through a joint turn.
	skinThin=uStudio*uDetail*clamp(.45*vZone.z+.82*vZone.w+.24*vForearm-.15*vZone.x,0.,1.);
	#ifdef HEAD_FORM
		skinThin=uStudio*uDetail*(.23+.66*smoothstep(.054,.071,abs(vRest.x)))*(1.-vCollar.z);
	#endif
	if ( limb > 0.001 ) {
		float width = length( restDx.y * liveDy - restDy.y * liveDx );
		float reference = length( restDx.y * restDy - restDy.y * restDx );
		float compression = width / max( reference * areaRatio, 1e-11 ) - 1.0;
		jointFold = limb * vZone.x * smoothstep( 0.03, 0.42, compression ) * ( 0.6 + 0.8 * skinN2.b );
		float warmth = ( skinN1.g - 0.5 ) + .45 * ( skinN2.g - 0.5 );
		diffuseColor.rgb *= 1.0 + limb * ( 0.45 + 0.55 * uPale ) * (
			warmth * vec3( .10, -.05, -.08 ) + vZone.x * vec3( .028, -.053, -.063 ) + uActivity * vec3( .055, -.026, -.028 ) );
		diffuseColor.rgb *= 1.0 - .065 * jointFold;
		float film = smoothstep( .30, .73, .52 * skinN1.a + .32 * skinN2.r + .16 * skinN3.g );
		skinMoisture = limb * uActivity * ( .26 + .74 * film );
		skinFuzz = limb * ( .55 + .45 * skinN2.b ) * ( 1.0 - .6 * skinMoisture );
	}
	if ( uStudio > .5 && uActivity > .003 ) {
		float wet=max(limb,.35*vZone.y);
		#ifdef HEAD_FORM
			wet=.64*smoothstep(.06,.12,vRest.y)*smoothstep(.025,.085,vRest.z);
		#endif
		// Drops nucleate on fixed fine relief. Increasing activity both fills the intervening
		// film and enlarges the drops. Their slopes come from the height field on the surface.
		float amount=wet*uActivity*uDetail;
		float grain3=texture(uNoise3,SKIN_ROT*vRest*63.).g;
		bead=amount*skinNear*smoothstep(.86-.18*amount,.985-.08*amount,grain3);
		skinMoisture=max(skinMoisture,.52*amount+.48*bead);
		diffuseColor.rgb*=1.-vec3(.04,.053,.06)*skinMoisture;
	}
	// blood (red) in millimetre and centimetre patches, melanin (yellow-brown) broadly; the blood fades on dark skin
	diffuseColor.rgb *= 1.0 + skinMid * uPale * ( skinN2.g - 0.5 ) * vec3( 0.10, -0.03, -0.04 )
		+ skinNear * uPale * ( skinN3.r - 0.5 ) * vec3( 0.11, -0.02, -0.04 ) + skinMid * ( skinN1.g - 0.5 ) * vec3( 0.03, 0.0, -0.06 );
	// veins under thin skin: pieces of a level set of two octaves (whole level sets close into rings), soft, blue-grey
	float vein = smoothstep( 0.0, 1.0, 1.0 - abs( skinN1.r + 0.45 * skinN2.r - 0.725 ) * 12.0 ) * smoothstep( 0.35, 0.6, skinN1.b );
	diffuseColor.rgb *= 1.0 - vein * max( vZone.w, .34 * vForearm * uStudio ) * skinMid * uPale * vec3( 0.10, 0.075, 0.025 );
	// Nail plates share their colour and narrower specular lobe. Fingernails use the two points on the rest skin.
	limbGrad = vec3( 0.0 ); footMask = 0.0; nailMask = 0.0;
	if ( vZone.z > 0.5 && uDetail > 0.0 ) {
		int first = vRest.x >= 0.0 ? 0 : 5;
		for ( int k = 0; k < 5; k++ ) {
			vec4 bed = uFingerBed[ first + k ], axis = uFingerAxis[ first + k ];
			vec3 d = vRest - bed.xyz;
			if ( bed.w <= 0.0 || dot( d, d ) > .00013 ) continue;
			float t = dot( d, axis.xyz ), u = t / axis.w;
			vec3 across = ( d - axis.xyz * t ) / bed.w;
			float w = length( across ), r = pow( abs( u * u * u ) + w * w * w, 0.333333 );
			float edge = clamp( skinPx / bed.w, 0.05, 0.5 );
			float plate = uDetail * ( 1.0 - smoothstep( 1.0 - edge, 1.0 + edge, r ) );
			float rim = uDetail * exp( -60.0 * ( r - 1.05 ) * ( r - 1.05 ) );
			float white = smoothstep( 0.78 - edge, 0.85 + edge, u + 0.2 * w * w );
			float moon = 1.0 - smoothstep( -0.8 - edge, -0.59 + edge, u + 0.55 * w * w );
			vec3 nail = uNailTone * mix( vec3( 1.10, .91, .9 ), vec3( 1.22, 1.24, 1.25 ), max( white, .6 * moon ) );
			diffuseColor.rgb = mix( diffuseColor.rgb * ( 1.0 - .13 * rim ), nail, .72 * plate );
			limbGrad -= .16 * plate * across;
			nailMask = max( nailMask, plate );
		}
	}
	if ( vRest.y < uFeetY && uDetail > 0.0 ) {
		int fi = vRest.x >= 0.0 ? 0 : 1;
		vec4 fr = uFoot[ fi ];
		vec3 ax = vec3( fr.z, 0.0, fr.w ), lt = ( vRest.x >= 0.0 ? 1.0 : - 1.0 ) * vec3( fr.w, 0.0, - fr.z ), d = vRest - vec3( fr.x, 0.0, fr.y );
		float along = dot( d, ax ), lat = dot( d, lt ), a = along / uFootLen, blood = mix( 0.6, 1.0, uPale );
		footMask = vSole.x * uDetail;
		if ( footMask > 0.001 ) {
			// thick hairless skin, its own tone (much lighter than the body on dark skin), flushed over the pads
			// that carry the weight (heel, the ball, the toes, the outer border) and paler in the arch
			// (the photograph's marks on the sole at half their contrast: drawn for a coarser atlas, they read as smudges up close)
			diffuseColor.rgb = mix( diffuseColor.rgb * mix( vec3( 1.0 ), uSoleGain, footMask ), uSoleTone, ( 0.45 + 0.25 * ( 1.0 - uPale ) ) * footMask );
			float heel = 1.0 - smoothstep( 0.17, 0.3, a ), ball = smoothstep( 0.56, 0.66, a ) * ( 1.0 - smoothstep( 0.76, 0.82, a ) );
			float toe = smoothstep( 0.8, 0.87, a ), band = smoothstep( 0.004, 0.02, lat ) * smoothstep( 0.2, 0.34, a ) * ( 1.0 - smoothstep( 0.55, 0.66, a ) );
			float arch = smoothstep( 0.24, 0.38, a ) * ( 1.0 - smoothstep( 0.54, 0.66, a ) ) * ( 1.0 - smoothstep( - 0.012, 0.01, lat ) );
			float pad = max( max( heel, ball ), max( toe, 0.6 * band ) ), c = vSole.y / max( vSole.x, 1e-3 );
			diffuseColor.rgb *= 1.0 + footMask * ( blood * pad * ( vec3( 0.12, - 0.07, - 0.07 ) + ( skinN2.r - 0.5 ) * vec3( 0.08, - 0.02, - 0.04 ) )
				+ arch * vec3( 0.06, 0.07, 0.05 )
				// standing on it: the centre of the contact blanched, its rim redder
				+ blood * ( c * c * vec3( 0.02, 0.05, 0.05 ) + 4.0 * c * ( 1.0 - c ) * vec3( 0.03, - 0.04, - 0.04 ) ) );
			// creases: across the root of the toes (the line through the clefts, human.js footToes, 2 cm behind them
			// underneath), a few broken folds along the arch
			vec4 cl = uToeCleft[ 2 * fi ], ca = uToeCleft[ 2 * fi + 1 ];
			float rl = clamp( lat, cl.x, cl.w );
			vec2 ra = rl < cl.y ? vec2( cl.x, ca.x ) : rl < cl.z ? vec2( cl.y, ca.y ) : vec2( cl.z, ca.z );
			vec2 rb = rl < cl.y ? vec2( cl.y, ca.y ) : rl < cl.z ? vec2( cl.z, ca.z ) : vec2( cl.w, ca.w );
			float rootLean = ( rb.y - ra.y ) / ( abs( rb.x - ra.x ) > 1e-4 ? rb.x - ra.x : 1e-4 ), root = ra.y + rootLean * ( rl - ra.x );
			rootLean *= step( cl.x, lat ) * step( lat, cl.w );
			vec3 across = ax - rootLean * lt;
			float x = along - root + 0.02;
			// under each toe, not across the clefts
			float toes = 0.0;
			for ( int k = 0; k < 5; k++ ) { vec4 A = uNailA[ 5 * fi + k ], B = uNailB[ 5 * fi + k ]; if ( A.w > 0.0 ) toes = max( toes, 1.0 - smoothstep( 0.55, 1.0, abs( lat - A.y ) / B.w ) ); }
			limbGrad += footMask * toes * ( 0.7 * footCrease( x, 0.0011 ) + 0.35 * footCrease( x - 0.011, 0.0009 ) * smoothstep( 0.8, 0.86, a ) ) * across;
			limbGrad += footMask * arch * 0.35 * smoothstep( 0.45, 0.65, skinN2.a ) * skinFold( lat + 0.35 * along, 190.0, ( skinN1.a - 0.5 ) * 1.4 ) * normalize( lt + 0.35 * ax );
			// papillary ridges (about half a millimetre apart) in arcs across the sole, gone once a pixel spans them
			// in arcs across the sole that bend over centimetres; they break into short lengths
			float ridgeF = 2000.0, ridge = along + 2.6 * lat * lat + 0.004 * ( skinN1.a - 0.5 ) + 0.0012 * ( skinN3.b - 0.5 ) + 0.0006 * ( skinN2.g - 0.5 );
			float rf = ( 1.0 - smoothstep( 0.15, 0.35, skinPx * ridgeF ) ) * ( 0.45 + 0.55 * smoothstep( 0.3, 0.6, skinN3.a ) ), rs = sin( 6.2831853 * ridge * ridgeF );
			limbGrad += footMask * rf * 0.1 * rs * ( ax + 5.2 * lat * lt );
			diffuseColor.rgb *= 1.0 - footMask * rf * 0.025 * ( 0.5 - 0.5 * cos( 6.2831853 * ridge * ridgeF ) );
		}
		for ( int k = 0; k < 5; k++ ) {
			vec4 A = uNailA[ 5 * fi + k ], B = uNailB[ 5 * fi + k ];
			if ( A.w <= 0.0 ) continue;
			float u = ( along - A.x ) / A.z, w = ( lat - A.y ) / A.w, dy = vRest.y - B.x - B.y * ( along - A.x ) + B.z * w * w;
			float top = 1.0 - smoothstep( 0.0025, 0.0045, abs( dy ) );
			// the back of each toe: fine folds over the joint behind the nail (two joints on the small toes)
			float onToe = top * ( 1.0 - smoothstep( 0.7, 1.0, abs( lat - A.y ) / B.w ) );
			float j1 = along - ( A.x - A.z - 0.0045 ), j2 = along - ( A.x - A.z - 0.016 );
			limbGrad += uDetail * onToe * ( exp( - j1 * j1 / 9e-6 ) + ( k > 0 ? 0.8 * exp( - j2 * j2 / 1.2e-5 ) : 0.0 ) ) * 0.6 * skinFold( along, 760.0, ( skinN2.a - 0.5 ) * 1.2 ) * ax;
			// the nail: a rounded plate, its free edge pale, a pale lunula at its root, the fold around it a little red
			float r = pow( pow( abs( u ), 3.0 ) + pow( abs( w ), 3.0 ), 0.333333 ), edge = skinPx / min( A.z, A.w );
			float plate = uDetail * top * ( 1.0 - smoothstep( 1.0 - edge, 1.0 + edge, r ) );
			float fold = uDetail * top * smoothstep( 0.92, 1.04, r ) * ( 1.0 - smoothstep( 1.05, 1.5, r ) ) * ( 1.0 - smoothstep( 0.3, 0.9, u ) );
			diffuseColor.rgb *= 1.0 + blood * fold * vec3( 0.07, - 0.05, - 0.05 );
			vec3 outward = u / A.z * ax + w / A.w * lt;
			limbGrad += fold * footCrease( ( r - 1.0 ) * min( A.z, A.w ), 0.0005 ) * outward * inversesqrt( max( dot( outward, outward ), 1e-6 ) );
			if ( plate > 0.0 ) {
				float lunula = 1.0 - smoothstep( - 0.03, 0.05, u + 1.0 - 0.42 * sqrt( max( 1.0 - 1.3 * w * w, 0.0 ) ) ), free = smoothstep( 0.8, 0.9, u );
				// the bed shows pink through the middle of the plate; its sides and the free edge are paler
				vec3 nail = uNailTone * ( 1.0 + 0.06 * ( skinN3.r - 0.5 ) ) * mix( vec3( 1.04, 0.97, 0.97 ), vec3( 1.06, 1.06, 1.04 ), max( lunula, w * w ) );
				nail = mix( nail, uNailTone * vec3( 1.2, 1.22, 1.2 ) + 0.06, 0.7 * free );
				diffuseColor.rgb = mix( diffuseColor.rgb, nail, 0.8 * plate );
				// the plate curves across the toe a little more than the skin, with faint ridges along it
				limbGrad -= plate * ( 0.25 * w + 0.04 * sin( 30.0 * w + 3.0 * skinN3.g ) ) * lt;
				nailMask = max( nailMask, plate );
			}
		}
		// the clefts between the toes, in shadow
		vec4 cl = uToeCleft[ 2 * fi ], ca = uToeCleft[ 2 * fi + 1 ];
		vec4 gap = ( vec4( lat ) - cl ) / 0.0032, near = exp( - gap * gap ) * smoothstep( ca - 0.004, ca + 0.002, vec4( along ) ) * ( 1.0 - smoothstep( ca + 0.006, ca + 0.022, vec4( along ) ) );
		float cleft = uDetail * max( max( near.x, near.y ), max( near.z, near.w ) ) * step( 0.0001, cl.y - cl.x );
		diffuseColor.rgb *= 1.0 - cleft * vec3( 0.22, 0.26, 0.27 );
	}
	skinCavity = mix( skinCavity, 1.0, max( 0.7 * footMask, nailMask ) );
	// moles and freckles (setSkinBody): the spot whose disc reaches this 2 cm cell
	vec4 spot = texelFetch( uSpots, clamp( ivec3( floor( ( vRest - uSpotOrigin ) / uSpotCell ) ), ivec3( 0 ), textureSize( uSpots, 0 ) - 1 ), 0 );
	if ( spot.w != 0.0 ) {
		float sr = abs( spot.w ), sd = length( vRest - spot.xyz ) * ( 1.0 + 0.4 * ( skinN3.g - 0.5 ) ), aa = max( skinPx, sr * 0.45 );
		float sm = uDetail * ( 1.0 - smoothstep( sr - aa, sr + aa, sd ) ) * ( 1.0 - smoothstep( 0.4, 1.0, skinPx / sr ) ) * ( 1.0 - max( footMask, nailMask ) );
		vec3 ink = spot.w > 0.0 ? mix( vec3( 0.68, 0.56, 0.50 ), vec3( 0.50, 0.38, 0.33 ), smoothstep( 0.0007, 0.0014, sr ) )
			: mix( vec3( 0.97, 0.95, 0.93 ), vec3( 0.86, 0.78, 0.70 ), uPale );
		diffuseColor.rgb *= mix( vec3( 1.0 ), ink, sm );
	}
	vec3 areola = uAreola * uAreolaDepth; // deepens with the skin tone
	diffuseColor.rgb = mix( diffuseColor.rgb, areola * (0.85 + 0.30 * grain), vMask.x * 0.82 );
	diffuseColor.rgb = mix( diffuseColor.rgb, areola * vec3( 0.86, 0.74, 0.74 ), vMask.y * 0.55 );
	diffuseColor.rgb = mix( diffuseColor.rgb, diffuseColor.rgb * vec3( 1.24, 0.60, 0.58 ), vFlush * 0.9 * (1.-max(vPale,0.)) );
	if ( vPale > 0. ) diffuseColor.rgb *= 1.+vPale*(.6+.4*uPale)*vec3(.06,.28,.32);
	if ( vPale < 0. ) diffuseColor.rgb *= 1.-vPale*(.6+.4*uPale)*vec3(.14,-.095,-.12);
	// the closed labia: the cleft between them lies in its own shadow (src/lips.js)
	// (the texture paints wet highlights on the inner faces, which lie along the closed cleft: they go dark with it)
	float shutLum = dot( diffuseColor.rgb, vec3( 0.3, 0.59, 0.11 ) );
	diffuseColor.rgb = mix( diffuseColor.rgb, diffuseColor.rgb * vec3( 1.1, 0.9, 0.86 ) * min( 0.6, 0.09 / max( shutLum, 0.001 ) ), 0.92 * smoothstep( 0.5, 1.0, vShut ) );`],

      ['#include <lights_physical_pars_fragment>', lights],
      ['#include <lights_fragment_begin>', shadowed],
      ['#include <normal_fragment_maps>', nmap],
      ['#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
  roughnessFactor = mix( roughnessFactor, 0.60, vMask.x ) - 0.05 * vMask.y
    + 0.32 * ( 0.5 - grain ) + 0.20 * ( 0.5 - skinRelief.a ) + 0.16 * ( 0.5 - tone.a )
    // drier knees, elbows and hands, smoother breasts and belly, oil varying over centimetres
    + uDetail * ( 0.07 * vZone.x - 0.02 * vZone.y + 0.04 * vZone.z + 0.045 * skinLoad + 0.10 * ( texture( uNoise3, SKIN_ROT * vRest * 1.3 ).b - 0.5 ) );
  roughnessFactor += .025 * jointFold - (.14+.10*skinNear*smoothstep(.54,.84,skinN3.b)) * skinMoisture - .13*bead;
  roughnessFactor += uStudio*uDetail*(.032*vForearm + .026*vZone.z - .023*vZone.w)
    - .042*skinTension - .035*max(vPale,0.);
  // dry, matte soles; glossy nails
  roughnessFactor = mix( roughnessFactor + 0.12 * footMask, 0.24, nailMask );`],
      ['#include <lights_physical_fragment>', `#include <lights_physical_fragment>
  float edge = 1.0 - saturate( dot( skinSmoothNormal, normalize( vViewPosition ) ) );
  skinFuzz *= edge * edge * edge;
    material.specularColor *= mix( 0.35, 1.0, skinCavity ) * skinNavelGloss * ( 1.0 - 0.9 * smoothstep( 0.0, 0.5, vShut ) );
  material.specularF90 *= 1.0 - 0.9 * smoothstep( 0.0, 0.5, vShut ); // (the cleft's walls are seen at a grazing angle)`],

    ]);
    applyStrainShader(s, m.userData.uShowStrain);
    // The studio's final pass reads negative view-space depth from opaque
    // skin only. All other materials and the strain display keep their alpha.
    s.fragmentShader = patch(s.fragmentShader, [['#include <opaque_fragment>', `#include <opaque_fragment>
  if ( uStudio > .5 && uShowStrain < .5 ) gl_FragColor.a = -vViewPosition.z;`]]);
  };
  return m;
}

// The three photographed skins; the chosen tone picks the nearest one and tints it the rest of the way.
const SKINS = [['asian', .6], ['caucasian', .42], ['african', 0]]; // [name, minimum luminance of the tone it serves]
const cache = {}, loader = new THREE.TextureLoader();
const lin = c => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4;
function loadSkin(name) {
  return cache[name] || (cache[name] = new Promise((res, reject) => loader.load(`./public/skins/${name}.jpg`, tex => {
    tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8;
    // mean torso colour of the photograph (the chest/belly island of MakeHuman's atlas), linear
    const c = document.createElement('canvas'); c.width = c.height = 32; const x = c.getContext('2d', { willReadFrequently: true });
    const w = tex.image.width, h = tex.image.height; x.drawImage(tex.image, w * .25, h * .22, w * .3, h * .3, 0, 0, 32, 32);
    const d = x.getImageData(0, 0, 32, 32).data, mean = [0, 0, 0]; for (let i = 0; i < d.length; i += 4) for (let k = 0; k < 3; k++) mean[k] += lin(d[i + k] / 255) / 1024;
    res({ tex, mean });
  }, undefined, reject)).catch(error => {
    delete cache[name];
    throw error;
  }));
}
// The mean linear colour of a photographed skin at the given atlas UVs (the soles, setFeetAndNails).
const atlasMeans = new WeakMap();
function atlasMean(image, uvs) {
  if (!atlasMeans.has(image)) {
    const c = document.createElement('canvas'); c.width = c.height = 256; const x = c.getContext('2d', { willReadFrequently: true });
    x.drawImage(image, 0, 0, 256, 256); const d = x.getImageData(0, 0, 256, 256).data, mean = [0, 0, 0], n = uvs.length / 2;
    for (let i = 0; i < uvs.length; i += 2) {
      const o = 4 * (Math.min(255, Math.floor((1 - uvs[i + 1]) * 256)) * 256 + Math.min(255, Math.floor(uvs[i] * 256)));
      for (let k = 0; k < 3; k++) mean[k] += lin(d[o + k] / 255) / n;
    }
    atlasMeans.set(image, mean);
  }
  return atlasMeans.get(image);
}
// The feet's own tones for a body tone (linear rgb): the soles carry little melanin, so on darker skin they are
// much lighter than the body; the nail plate shows the pink bed through it.
function feetTones(rgb, pale) {
  const k = .22 + .33 * (1 - pale), sole = rgb.map((c, i) => lin(c) * (1 - k) + [.80, .50, .38][i] * k);
  return { sole, nail: sole.map((c, i) => c * [1, .92, .92][i] * (.72 + .28 * pale)) };
}
export async function setSkinTone(material, hex) {
  const n = parseInt(hex.slice(1), 16), rgb = [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255], lum = .2126 * rgb[0] + .7152 * rgb[1] + .0722 * rgb[2];
  const state = material.userData, uniforms = state.uniforms;
  state.requestedTone = hex;
  if (!material.map) uniforms.uTint.value.set(hex);
  uniforms.uAreolaDepth.value = Math.min(1.1, Math.max(.3, (lin(lum) / .5) ** .75));
  uniforms.uPale.value = Math.min(1, Math.max(0, (lin(lum) - .03) / .45)); // how much blood and veins show through
  const feet = feetTones(rgb, uniforms.uPale.value);
  uniforms.uNailTone.value.fromArray(feet.nail); uniforms.uSoleTone.value.fromArray(feet.sole);
  // the sole drawn as the photograph's sole times the tint times this: the feet's sole tone on average
  const soleGain = base => uniforms.uSoleGain.value.fromArray(feet.sole.map((c, k) => Math.min(5, Math.max(.4, c / base[k]))));
  if (!material.map) soleGain(rgb.map(lin));
  try {
    const { tex, mean } = await loadSkin(SKINS.find(([, min]) => lum >= min)[0]);
    if (state.requestedTone !== hex) return;
    if (!material.map) material.needsUpdate = true;
    material.map = tex;
    uniforms.uTint.value.setRGB(...rgb.map((c, k) => Math.min(1.7, Math.max(.35, lin(c) / mean[k]))));
    if (state.soleUV?.length) { const sole = atlasMean(tex.image, state.soleUV); soleGain(sole.map((c, k) => c * uniforms.uTint.value.toArray()[k])); }
  } catch (error) {
    if (state.requestedTone !== hex) return;
    material.map = null; material.needsUpdate = true; uniforms.uTint.value.set(hex); soleGain(rgb.map(lin));
    console.warn('皮肤照片加载失败，已使用选定的肤色。', error);
  }
}
