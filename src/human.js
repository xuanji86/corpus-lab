// The body: MakeHuman base mesh (CC0), cropped and packed by tools/build-body.mjs.
// Level 0 carries the morph targets; level 1 is simulated; level 3 is drawn.
import { catmullClark, applyRows } from './subdiv.js';
import { CUPS,bandCenterCm,bandInches,cupReference,solveCup,applyCupScale,cupMeasurements,targetBustCm,section } from './cup-size.js';
import { Triangle, Vector3 } from '../public/vendor/three-r170/three.module.min.js';

export const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
export const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const SHIFT_Y = -.09; // Preserve the original torso's world-space composition.
export const FLOOR_Y = -.125;

// spacing .5 is MakeHuman's authored cup, whose nipple sits ~2.8 cm outside the
// centre of its base. The presets sit closer, so at 36D each axis opens ~9-13°
// outward; east-west keeps its wider set.
export const SHAPES = {
  round:    { spacing: .3, turn: 0, sag: .1, upper: .85, point: .35 },
  teardrop: { spacing: .17, turn: 0, sag: .45, upper: .35, point: .5 },
  bell:     { spacing: .27, turn: 0, sag: .7, upper: .05, point: .45 },
  conical:  { spacing: .05, turn: 0, sag: .25, upper: .4, point: 1 },
  eastwest: { spacing: .55, turn: .55, sag: .4, upper: .45, point: .6 }, // set a little apart and turned out: the base stays on the ribs
  relaxed:  { spacing: .45, turn: 0, sag: 1, upper: 0, point: .4 },
};
const TURN = .7; // radians the breasts face outward at turn = 1
export const areolaRadius = p => .013 + .019 * p.areola; // metres
export { CUPS };

const fineScale = size => clamp(Math.min(1, (size - .32) * 1.5) * .5 + .5, .15, 1.1);
// slider values -> MakeHuman target weights. mode: 'natural' | 'supported' (in a bra) | 'flat' (chest wall)
export function weights(p, mode) {
  const w = {};
  if (mode === 'flat') { w['mincup-averagefirmness'] = 1; return w; }
  const sup = mode === 'supported';
  // Beyond the authored max-cup shape, increase girth with the chest-wall
  // envelope. Extrapolating the droop morph would pull the nipple onto the abdomen.
  const c = Math.min(1,(p.size - .32) * 1.5), sag = sup ? p.sag * .15 : p.sag, f = 1 - 2 * sag;
  const cup = { maxcup: Math.max(0, c), mincup: Math.max(0, -c), averagecup: 1 - Math.min(1, Math.abs(c)) };
  const firm = { maxfirmness: Math.max(0, f), minfirmness: Math.max(0, -f), averagefirmness: 1 - Math.abs(f) };
  for (const [ck, cw] of Object.entries(cup)) for (const [fk, fw] of Object.entries(firm)) if (cw * fw > 0 && !(ck === 'averagecup' && fk === 'averagefirmness')) w[ck + '-' + fk] = cw * fw;
  const big = fineScale(p.size); // the fine controls scale with the amount of tissue there is to move
  const pair = (name, v, up, down) => { if (v > 0) w[name + '-' + up] = v * big; else if (v < 0) w[name + '-' + down] = -v * big; };
  // Drawing the breasts together is bounded by the sternum rather than by the
  // tissue: beyond a D cup the inward part of the spacing stops growing.
  const spread = p.spacing * 2 - 1, inward = Math.min(big, fineScale(CUPS.D)) / big, set = spread < 0 ? spread * inward : spread;
  // A bra gathers both breasts toward its centre gore. Breasts already set
  // closer than that are held where they are, not pushed further together.
  pair('dist', sup ? (set > 0 ? set - .45 : Math.min(set, -.45)) : set, 'incr', 'decr');
  pair('point', p.point * 2 - 1, 'incr', 'decr');
  pair('volume-vert', (sup ? Math.min(1, p.upper + .35) : p.upper * (1 - .4 * sag)) * 2 - 1, 'up', 'down');
  pair('trans', sup ? .55 : -.5 * sag, 'up', 'down');
  return w;
}

function faceCSR(n, faces) { // vertex -> incident faces
  const start = new Uint32Array(n + 1); for (const f of faces) for (const v of f) start[v + 1]++;
  for (let i = 0; i < n; i++) start[i + 1] += start[i];
  const fill = start.slice(0, n), list = new Uint32Array(start[n]);
  faces.forEach((f, fi) => { for (const v of f) list[fill[v]++] = fi; });
  return { start, list };
}

// Incident faces extend outside a partial update. Cache which corners it owns so
// repeated updates never add to the already-normalised normals of the neighbours.
const normalCorners = new WeakMap();
// Corner indices of a triangle/quad mesh, four per face (-1 marks a triangle).
// Face lists are never edited after they are built; other polygons keep the generic loop.
const packed = new WeakMap();
export function packedFaces(faces) {
  let flat = packed.get(faces);
  if (flat !== undefined && (flat === null || flat.length === 4 * faces.length)) return flat;
  flat = new Int32Array(4 * faces.length);
  for (let i = 0; i < faces.length; i++) {
    const f = faces[i];
    if (f.length !== 3 && f.length !== 4) { flat = null; break; }
    flat[4 * i] = f[0]; flat[4 * i + 1] = f[1]; flat[4 * i + 2] = f[2]; flat[4 * i + 3] = f.length === 4 ? f[3] : -1;
  }
  packed.set(faces, flat);
  return flat;
}
export function accumulateNormals(faces, faceList, P, N, verts) {
  let corners;
  if (faceList || verts.length !== N.length / 3) {
    const key = faceList || verts, cached = normalCorners.get(key);
    if (cached?.verts === verts && cached.faces === faces) corners = cached.corners;
    else {
      const selected = new Set(verts);
      corners = new Uint8Array(faceList ? faceList.length : faces.length);
      for (let i = 0; i < corners.length; i++) {
        const face = faces[faceList ? faceList[i] : i];
        for (let k = 0; k < face.length; k++) if (selected.has(face[k])) corners[i] |= 1 << k;
      }
      normalCorners.set(key, { verts, faces, corners });
    }
  }
  const flat = packedFaces(faces);
  if (flat && (ArrayBuffer.isView(verts) || Array.isArray(verts))) return packedNormals(flat, faceList, P, N, verts, corners);
  for (const v of verts) { const o = 3 * v; N[o] = N[o + 1] = N[o + 2] = 0; }
  const count = faceList ? faceList.length : faces.length;
  for (let i = 0; i < count; i++) {
    const f = faces[faceList ? faceList[i] : i], a = 3 * f[0], b = 3 * f[1], c = 3 * f[2];
    const u = f.length === 4 ? c : b, v = f.length === 4 ? 3 * f[3] : c, originV = f.length === 4 ? b : a;
    const ux = P[u] - P[a], uy = P[u + 1] - P[a + 1], uz = P[u + 2] - P[a + 2];
    const vx = P[v] - P[originV], vy = P[v + 1] - P[originV + 1], vz = P[v + 2] - P[originV + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, bits = corners ? corners[i] : 15;
    for (let k = 0; k < f.length; k++) if (bits & (1 << k)) { const o = 3 * f[k]; N[o] += nx; N[o + 1] += ny; N[o + 2] += nz; }
  }
  for (const v of verts) {
    const o = 3 * v, x = N[o], y = N[o + 1], z = N[o + 2], length = Math.sqrt(x * x + y * y + z * z) || 1;
    N[o] = x / length; N[o + 1] = y / length; N[o + 2] = z / length;
  }
}

// The same sums as the generic loop, corner by corner in face order.
function packedNormals(flat, faceList, P, N, verts, corners) {
  for (let j = 0; j < verts.length; j++) { const o = 3 * verts[j]; N[o] = N[o + 1] = N[o + 2] = 0; }
  const count = faceList ? faceList.length : flat.length / 4;
  for (let i = 0; i < count; i++) {
    const q = 4 * (faceList ? faceList[i] : i), d = flat[q + 3], a = 3 * flat[q], b = 3 * flat[q + 1], c = 3 * flat[q + 2];
    let u, v, origin;
    if (d >= 0) { u = c; v = 3 * d; origin = b; } else { u = b; v = c; origin = a; }
    const ux = P[u] - P[a], uy = P[u + 1] - P[a + 1], uz = P[u + 2] - P[a + 2];
    const vx = P[v] - P[origin], vy = P[v + 1] - P[origin + 1], vz = P[v + 2] - P[origin + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, bits = corners ? corners[i] : 15;
    if (bits & 1) { N[a] += nx; N[a + 1] += ny; N[a + 2] += nz; }
    if (bits & 2) { N[b] += nx; N[b + 1] += ny; N[b + 2] += nz; }
    if (bits & 4) { N[c] += nx; N[c + 1] += ny; N[c + 2] += nz; }
    if (d >= 0 && bits & 8) { const o = 3 * d; N[o] += nx; N[o + 1] += ny; N[o + 2] += nz; }
  }
  for (let j = 0; j < verts.length; j++) {
    const o = 3 * verts[j], x = N[o], y = N[o + 1], z = N[o + 2], length = Math.sqrt(x * x + y * y + z * z) || 1;
    N[o] = x / length; N[o + 1] = y / length; N[o + 2] = z / length;
  }
}

// rows of S whose inputs include a marked vertex
export function reach(S, srcMask) { const mask = new Uint8Array(S.n), l = []; for (let i = 0; i < S.n; i++) for (let k = S.rowStart[i]; k < S.rowStart[i + 1]; k++) if (srcMask[S.col[k]]) { mask[i] = 1; l.push(i); break; } return { mask, list: Uint32Array.from(l) }; }

export async function loadHuman(url = './public/body.json') {
  const response = await fetch(url);
  if (!response.ok) throw new Error('Could not load the body mesh (' + response.status + ')');
  const H = prepareHuman(await response.json());
  H.assetRoot = new URL('../', response.url);
  return H;
}
export function prepareHuman(j) {
  const n0 = j.pos.length / 3, base0 = Float32Array.from(j.pos);
  for (let i = 0; i < n0; i++) base0[3 * i + 1] += SHIFT_Y;
  const S1 = catmullClark(n0, j.faces, j.uvs), S2 = catmullClark(S1.n, S1.faces, S1.uvs);
  const targets = {}, touched = new Uint8Array(n0);
  for (const [k, t] of Object.entries(j.targets)) {
    targets[k] = { idx: Uint32Array.from(t.idx), d: Float32Array.from(t.d) };
    for (const i of t.idx) touched[i] = 1;
  }
  // Keep every fine sample that a morph can reach. Other regions retain the same
  // smoothed corner positions, using one quad per level-2 face away from the seam.
  const wide1 = reach(S1, touched), wide2 = reach(S2, wide1.mask);
  // The model's neck and hip closures use long triangle fans. Keep their rings fine
  // too: otherwise the change in resolution can flatten the bevel at the cut.
  const detail0 = touched.slice();
  for (const f of j.faces) if (f.length === 3) for (const v of f) detail0[v] = 1;
  const detail2 = reach(S2, reach(S1, detail0).mask);
  const S3 = catmullClark(S2.n, S2.faces, S2.uvs, detail2.mask);
  const H = { n0, n1: S1.n, n2: S2.n, n3: S3.n, base0, targets, S1, S2, S3, faces1: S1.faces, faces3: S3.faces, vf1: faceCSR(S1.n, S1.faces), vf3: faceCSR(S3.n, S3.faces), wide1, wide2, wide3: reach(S3, wide2.mask) };

  // Subdivision preserves the original cage indices at the start of each level.
  H.cupVertices0=H.wide1.list.filter(v=>v<n0);
  refineBase(H);
  H.skinSeeds = new Map(j.pelvis?.skinSeeds);
  H.styleId = 'standard';
  H.bodyStyles = j.bodyStyles ?? { standard: { label:'标准' } };
  H.fullBody = Number.isFinite(j.feetY);
  H.floorY = H.fullBody ? j.feetY + SHIFT_Y : -.5;
  H.standard = H;
  H.styleCache = new Map();
  setBodyMeasurements(H, j, SHIFT_Y);
  H.ribTargets=j.ribTargets;
  H.arm0 = Float32Array.from(j.arm);
  H.arm1 = applyRows(S1,H.arm0,new Float32Array(S1.n),1);
  if (j.leg) {
    H.leg0 = Float32Array.from(j.leg);
    H.leg1 = applyRows(S1,H.leg0,new Float32Array(S1.n),1);
  }
  const defaultGarment = j.garment.id || 'triangle';
  H.garments = {};
  for (const [id, asset] of Object.entries({ [defaultGarment]: j.garment, ...j.garments })) {
    H.garments[id] = { ...asset, id, n: asset.bind.length / 9, bind: Float32Array.from(asset.bind) };
  }
  H.garment = H.garments[defaultGarment];
  H.lowerGarments = {};
  for (const [id,asset] of Object.entries(j.lowerGarments ?? {})) H.lowerGarments[id]={...asset,id,n:asset.bind.length/9,bind:Float32Array.from(asset.bind)};

  // UV islands share positions and normals, but need separate render vertices. Search
  // only the UVs at this source vertex; most have one, even on a high-detail mesh.
  let cornerCount = 0; for (const face of S3.faces) cornerCount += face.length;
  const first = new Int32Array(S3.n).fill(-1), next = new Int32Array(cornerCount), src = new Uint32Array(cornerCount), uv = new Float64Array(2 * cornerCount);
  const corners = new Uint32Array(6 * S3.faces.length), c = [0, 0, 0, 0];
  let count = 0, nc = 0;
  for (let fi = 0; fi < S3.faces.length; fi++) {
    const face = S3.faces[fi], faceUV = S3.uvs[fi];
    for (let k = 0; k < face.length; k++) {
      const v = face[k], u = faceUV[k][0], t = faceUV[k][1];
      let r = first[v];
      while (r >= 0 && (Math.abs(uv[2 * r] - u) > 1e-7 || Math.abs(uv[2 * r + 1] - t) > 1e-7)) r = next[r];
      if (r < 0) { r = count++; next[r] = first[v]; first[v] = r; src[r] = v; uv[2 * r] = u; uv[2 * r + 1] = t; }
      c[k] = r;
    }
    corners[nc++] = c[0]; corners[nc++] = c[1]; corners[nc++] = c[2];
    if (face.length === 4) { corners[nc++] = c[0]; corners[nc++] = c[2]; corners[nc++] = c[3]; }
  }
  // Render order: the reshapable (wide) vertices first, then the skin a pull reaction moves (legs, then
  // forearms), then the rest; each upload stays one contiguous range.
  H.reaction = j.reaction && H.n0 === j.pos.length / 3 && Number.isFinite(j.feetY) ? prepareReaction(H, j.reaction) : null;
  H.legAsset = j.legShapes && H.reaction ? j.legShapes.ends : null; // decoded on first use: legShapes(H)
  const moved = H.reaction?.normalMask, turned = H.reaction?.armMask, groups = [0, 0, 0, 0];
  const group = v => H.wide3.mask[v] ? 0 : moved?.[v] ? 1 : turned?.[v] ? 2 : 3;
  for (let old = 0; old < count; old++) groups[group(src[old])]++;
  const slot = [0, groups[0], groups[0] + groups[1], groups[0] + groups[1] + groups[2]], wide = groups[0];
  if (H.reaction) { H.reaction.rows = { start: wide, count: groups[1] }; H.reaction.armRows = { start: wide + groups[1], count: groups[2] }; }
  const rank = new Uint32Array(count), renderSrc = new Uint32Array(count), renderUV = new Float32Array(2 * count);
  for (let old = 0; old < count; old++) {
    const v = src[old], r = slot[group(v)]++;
    rank[old] = r; renderSrc[r] = v; renderUV[2 * r] = uv[2 * old]; renderUV[2 * r + 1] = uv[2 * old + 1];
  }
  const index = new Uint32Array(nc); for (let i = 0; i < nc; i++) index[i] = rank[corners[i]];
  H.render = { src: renderSrc, uv: renderUV, index, wide };
  // level-3 vertex -> render vertices
  { const rs = H.render.src, start = new Uint32Array(S3.n + 1); for (const v of rs) start[v + 1]++; for (let i = 0; i < S3.n; i++) start[i + 1] += start[i];
    const fill = start.slice(0, S3.n), list = new Uint32Array(rs.length); rs.forEach((v, r) => { list[fill[v]++] = r; }); H.v3r = { start, list }; }

  // nipple tips: the most forward vertex of each breast (level-0 index = index at every level)
  H.tip = {};
  { let zR = -9, zL = -9; for (const i of targets['point-incr'].idx) { const x = base0[3 * i], z = base0[3 * i + 2]; if (x > 0 && z > zR) { zR = z; H.tip[1] = i; } if (x < 0 && z > zL) { zL = z; H.tip[-1] = i; } } }

  // mobility: where the cup modifiers move tissue, smoothed by subdivision (level 1)
  { const f0 = new Float32Array(n0), a = shape0(H, { 'maxcup-minfirmness': 1 }), b = shape0(H, { 'mincup-averagefirmness': 1 }); let mx = 0;
    for (let i = 0; i < n0; i++) { f0[i] = Math.hypot(a[3 * i] - b[3 * i], a[3 * i + 1] - b[3 * i + 1], a[3 * i + 2] - b[3 * i + 2]); mx = Math.max(mx, f0[i]); }
    const f1 = applyRows(S1, f0, new Float32Array(S1.n), 1);
    H.mob1 = f1.map(v => smooth(.06, .34, v / mx)); }
  return H;
}

// ---- pull reaction (tools/build-body.mjs: pullPose) -------------------------------------
// Sparse level-0 offsets of the pelvis, legs and arms, for the vertices `idx` (with their mirror
// partners). Per entry k: pull[3k..] the left pull at full load, leg[k] / foot[k] / arm[k] the share
// that turns with the left leg / left foot / left arm; the right side reads its mirror partner
// (where own[k]: the grafted pelvic detail, not authored symmetric, has its right pull in right[3k..]).
// Structure only here (the same for every style and band); the offsets of a style replace
// `pull` and `right` (applyBodyStyle). Which refined vertices it can reach: lists[1..3]; the drawn
// vertices whose normals it changes: normalVerts (normalMask), from the faces `faces`.
function prepareReaction(H, asset) {
  const m = asset.idx.length, idx = new Uint32Array(m);
  for (let k = 0, v = 0; k < m; k++) idx[k] = v += asset.idx[k];
  const gaps = list => { const out = new Uint32Array(list.length); for (let j = 0, k = 0; j < out.length; j++) out[j] = k += list[j]; return out; };
  const pullAt = gaps(asset.pullAt), rightAt = gaps(asset.rightAt);
  if (asset.leg.length !== m || asset.foot.length !== m || asset.arm.length !== m || asset.pull.length !== 3 * pullAt.length ||
      idx[m - 1] >= H.n0 || pullAt[pullAt.length - 1] >= m || asset.pullRight.length !== 3 * rightAt.length || rightAt[rightAt.length - 1] >= m) throw new Error('Invalid pull reaction in body.json');
  const P = H.base0, at = new Int32Array(H.n0).fill(-1); idx.forEach((v, k) => { at[v] = k; });
  // mirror partner: the support vertex at the reflection (the build made the support closed); the grafted
  // pelvic detail is not authored symmetric and takes the nearest one within 4 mm
  const cellOf = (x, y, z, c) => (Math.round(x / c) * 4096 + Math.round(y / c)) * 4096 + Math.round(z / c);
  const exact = new Map(), grid = new Map(), mirror = new Int32Array(m).fill(-1), cell = .004;
  for (let k = 0; k < m; k++) {
    const o = 3 * idx[k], e = cellOf(P[o], P[o + 1], P[o + 2], 1e-4); exact.set(e, exact.has(e) ? -1 : k); // -1: coincident vertices
    const g = cellOf(P[o], P[o + 1], P[o + 2], cell); let list = grid.get(g); if (!list) grid.set(g, list = []); list.push(k);
  }
  for (let k = 0; k < m; k++) {
    const o = 3 * idx[k], x = -P[o], y = P[o + 1], z = P[o + 2], q = exact.get(cellOf(x, y, z, 1e-4));
    if (q >= 0 && Math.abs(P[3 * idx[q]] - x) + Math.abs(P[3 * idx[q] + 1] - y) + Math.abs(P[3 * idx[q] + 2] - z) < 3e-5) { mirror[k] = q; continue; }
    const cx = Math.round(x / cell), cy = Math.round(y / cell), cz = Math.round(z / cell); let best = cell * cell;
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++) for (const r of grid.get(((cx + a) * 4096 + cy + b) * 4096 + cz + c) ?? []) {
      const e = (P[3 * idx[r]] - x) ** 2 + (P[3 * idx[r] + 1] - y) ** 2 + (P[3 * idx[r] + 2] - z) ** 2; if (e < best) { best = e; mirror[k] = r; }
    }
    if (mirror[k] < 0) throw new Error('Pull reaction vertex ' + idx[k] + ' has no mirror partner');
  }
  // The pelvis and legs (refined from level 0 every frame) and the forearms (they only turn a little at
  // the elbow: their refined share turns the drawn skin directly; the two sides never meet, so one field
  // carries both shares and each refined vertex reads its own side).
  const own = new Uint8Array(m); for (const k of rightAt) own[k] = 1;
  const legEntries = [], mask0 = new Uint8Array(H.n0), arm0 = new Float32Array(H.n0), pulled = new Uint8Array(m);
  for (const k of pullAt) pulled[k] = 1;
  for (let k = 0; k < m; k++) {
    const mk = mirror[k];
    if (pulled[k] || pulled[mk] || asset.leg[k] || asset.foot[k] || asset.leg[mk] || asset.foot[mk]) { legEntries.push(k); mask0[idx[k]] = 1; }
    arm0[idx[k]] = (P[3 * idx[k]] > 0 ? asset.arm[k] : asset.arm[mk]) / 1000;
  }
  const share1 = applyRows(H.S1, arm0, new Float32Array(H.n1), 1), share3 = applyRows(H.S3, applyRows(H.S2, share1, new Float32Array(H.n2), 1), new Float32Array(H.n3), 1);
  const nonzero = (f) => { const out = []; for (let v = 0; v < f.length; v++) if (f[v]) out.push(v); return Uint32Array.from(out); };
  const forearm = { share1, share3, list1: nonzero(share1), list3: nonzero(share3) };
  const armMask = new Uint8Array(H.n3), wide3 = H.wide3.mask;
  for (const v of forearm.list3) { if (wide3[v]) throw new Error('A forearm turn reaches the reshapable skin'); armMask[v] = 1; }
  const l1 = reach(H.S1, mask0), l2 = reach(H.S2, l1.mask), l3 = reach(H.S3, l2.mask), { faces3, vf3 } = H;
  // The reshapable skin (H.wide3) belongs to the tissue and the cup fit: the offsets taper out below
  // it (under 0.1 mm at its edge) and are not applied there, so the two writers never share a vertex.
  const list3 = []; for (const v of l3.list) { if (wide3[v]) l3.mask[v] = 0; else list3.push(v); }
  l3.list = Uint32Array.from(list3);
  // normals change on every vertex of a face that moves; their own faces complete those normals
  const flat = packedFaces(faces3), faceMark = new Uint8Array(faces3.length);
  const touch = (verts, visit) => { for (const v of verts) for (let q = vf3.start[v]; q < vf3.start[v + 1]; q++) { const f = vf3.list[q]; if (faceMark[f] !== 1) { faceMark[f] = 1; visit(f); } } };
  const normalMask = new Uint8Array(H.n3), normalVerts = [];
  touch(l3.list, f => { for (let c = 0; c < 4; c++) { const v = flat[4 * f + c]; if (v >= 0 && !normalMask[v] && !wide3[v]) { normalMask[v] = 1; normalVerts.push(v); } } });
  faceMark.fill(0); const faceList = [], fixed = new Uint8Array(H.n3), still = []; // still: corners of those faces that the offsets never reach
  touch(normalVerts, f => { faceList.push(f); for (let c = 0; c < 4; c++) { const v = flat[4 * f + c]; if (v >= 0 && !l3.mask[v] && !fixed[v]) { fixed[v] = 1; still.push(v); } } });
  const faces = Uint32Array.from(faceList);
  // the soles (both feet), for keeping the planted foot on the floor
  let floor = Infinity; for (const v of idx) floor = Math.min(floor, P[3 * v + 1]);
  const soles = Uint32Array.from([...idx.keys()].filter(k => P[3 * idx[k] + 1] < floor + .012));
  return { idx, at, mirror, leg: Float32Array.from(asset.leg, w => w / 1000), foot: Float32Array.from(asset.foot, w => w / 1000),
    arm: Float32Array.from(asset.arm, w => w / 1000), pullAt, pull: spreadPull(m, pullAt, asset.pull), pull0: asset.pull,
    own, rightAt, right: spreadPull(m, rightAt, asset.pullRight), right0: asset.pullRight, lists: [null, l1.list, l2.list, l3.list], mask3: l3.mask,
    normalVerts: Uint32Array.from(normalVerts), normalMask, faces, still: Uint32Array.from(still), soles, legEntries: Uint32Array.from(legEntries), forearm, armMask };
}

// The pull offsets (integers, 10 µm) of the entries pullAt, over the whole support (metres). plus: a style's differences.
function spreadPull(m, pullAt, ints, plus = null) {
  const out = new Float32Array(3 * m);
  for (let j = 0; j < pullAt.length; j++) for (let c = 0; c < 3; c++) out[3 * pullAt[j] + c] = (ints[3 * j + c] + (plus ? plus[3 * j + c] : 0)) * 1e-5;
  return out;
}
// Level-0 offsets of the reaction over its support, into out (3 * n0; entries outside stay as they are):
//   pose.left, pose.right   weights of the left / right pull (load, ~0..1.2)
//   pose.turns              { left, right }: { leg, foot, arm } small turns (rad, axis * angle) of each leg
//                           about its hip, each foot about its ankle and each forearm about its elbow
// entries: a subset of support positions (default: all). Linear in every input.
export function reactionOffsets(H, pose, out, entries = null) {
  const R = H.reaction, P = H.base0, L = H.landmarks, { left, right, turns } = pose, count = entries ? entries.length : R.idx.length;
  const hl = L.leftHip.position, al = L.leftAnkle.position, hr = L.rightHip.position, ar = L.rightAnkle.position;
  const sl = L.leftElbow.position, sr = L.rightElbow.position;
  const tl = turns.left, tr = turns.right, d = [0, 0, 0];
  const turn = (w, t, c, x, y, z) => {
    if (!w) return;
    const rx = x - c[0], ry = y - c[1], rz = z - c[2];
    d[0] += w * (t[1] * rz - t[2] * ry); d[1] += w * (t[2] * rx - t[0] * rz); d[2] += w * (t[0] * ry - t[1] * rx);
  };
  for (let e = 0; e < count; e++) {
    const k = entries ? entries[e] : e, mk = R.mirror[k], o = 3 * R.idx[k], x = P[o], y = P[o + 1], z = P[o + 2], a = 3 * k, b = 3 * mk;
    d[0] = left * R.pull[a]; d[1] = left * R.pull[a + 1]; d[2] = left * R.pull[a + 2];
    if (R.own[k]) { d[0] += right * R.right[a]; d[1] += right * R.right[a + 1]; d[2] += right * R.right[a + 2]; }
    else { d[0] -= right * R.pull[b]; d[1] += right * R.pull[b + 1]; d[2] += right * R.pull[b + 2]; }
    turn(R.leg[k], tl.leg, hl, x, y, z); turn(R.foot[k], tl.foot, al, x, y, z);
    turn(R.leg[mk], tr.leg, hr, x, y, z); turn(R.foot[mk], tr.foot, ar, x, y, z);
    turn(R.arm[k], tl.arm, sl, x, y, z); turn(R.arm[mk], tr.arm, sr, x, y, z);
    out[o] = d[0]; out[o + 1] = d[1]; out[o + 2] = d[2];
  }
  return out;
}

function refineBase(H) {
  H.base1 = applyRows(H.S1,H.base0,new Float32Array(3*H.n1));
  H.base2 = applyRows(H.S2,H.base1,new Float32Array(3*H.n2));
  H.base3 = applyRows(H.S3,H.base2,new Float32Array(3*H.n3));
}

function setBodyMeasurements(H, asset, dy) {
  const move = ([x,y,z]) => [x,y+dy,z];
  if (asset.bounds) H.bounds = { min:move(asset.bounds.min), max:move(asset.bounds.max), height:asset.bounds.height };
  else {
    const min=[Infinity,Infinity,Infinity], max=[-Infinity,-Infinity,-Infinity];
    for (let i=0;i<H.base0.length;i++) { const k=i%3; min[k]=Math.min(min[k],H.base0[i]); max[k]=Math.max(max[k],H.base0[i]); }
    H.bounds={min,max,height:max[1]-min[1]};
  }
  H.landmarks = Object.fromEntries(Object.entries(asset.landmarks ?? {}).map(([name,marker]) =>
    [name,{vertex:marker.vertex,position:move(marker.position)}]));
  H.pelvisY=H.landmarks.pelvis?.position[1] ?? FLOOR_Y;
}

// All presets are offsets from the same neutral skin, before any cup or contour targets.
// Shared UVs, subdivision stencils, garment bindings and breast mobility keep their indices.
export function applyBodyStyle(H, id, asset) {
  const standard=H.standard;
  if (id==='standard') return standard;
  if (!Object.hasOwn(standard.bodyStyles,id) || asset?.id!==id || asset.vertexCount!==standard.n0 ||
      !Array.isArray(asset.idx) || !Array.isArray(asset.d) || asset.d.length!==3*asset.idx.length ||
      !Number.isFinite(asset.feetY) || !asset.bounds || !asset.landmarks) {
    throw new Error('Body style is incompatible with this mesh: '+id);
  }
  const base0=standard.base0.slice(), vertical=standard.floorY-(asset.feetY+SHIFT_Y);
  for (let i=1;i<base0.length;i+=3) base0[i]+=vertical;
  for (let k=0;k<asset.idx.length;k++) {
    const v=asset.idx[k], o=3*k;
    if (!Number.isInteger(v) || v<0 || v>=standard.n0 ||
        !Number.isFinite(asset.d[o]) || !Number.isFinite(asset.d[o+1]) || !Number.isFinite(asset.d[o+2])) {
      throw new Error('Invalid vertex offset in body style '+id+' at entry '+k);
    }
    for (let c=0;c<3;c++) base0[3*v+c]+=asset.d[o+c];
  }
  const view={...standard,base0,styleId:id};
  // This style's own pull offsets over the shared support; without them the style stands still.
  const own=asset.reaction?.pull;
  view.reaction=standard.reaction && Array.isArray(own) && own.length===standard.reaction.pull0.length && own.every(Number.isFinite) &&
    asset.reaction.pullRight?.length===standard.reaction.right0.length ?
    {...standard.reaction,pull:spreadPull(standard.reaction.idx.length,standard.reaction.pullAt,standard.reaction.pull0,own),
      right:spreadPull(standard.reaction.idx.length,standard.reaction.rightAt,standard.reaction.right0,asset.reaction.pullRight)} : null;
  view.legAsset=view.reaction && standard.legAsset && asset.legShapes ? asset.legShapes.ends : null;
  refineBase(view);
  setBodyMeasurements(view,asset,SHIFT_Y+vertical);
  return view;
}

// ---- lower-body sliders (tools/build-body.mjs: LEG_SHAPES, legEnds) --------------------------------
// Each slider runs -1..1 between two ends built against the posed body: level-0 offsets, how far the
// soles move (leg length), the moved joint markers and the change of the full-load pull reaction.
export const LEG_KEYS = ['hips', 'buttocks', 'thigh', 'calf', 'length'];
export const LEG_PRESETS = {
  standard:  { hips: 0, buttocks: 0, thigh: 0, calf: 0, length: 0 },
  hourglass: { hips: .6, buttocks: .5, thigh: .2, calf: 0, length: .2 },
  pear:      { hips: .9, buttocks: .4, thigh: .8, calf: .3, length: -.3 },
  athletic:  { hips: -.2, buttocks: .7, thigh: .3, calf: .6, length: .3 },
  slim:      { hips: -.6, buttocks: -.5, thigh: -.8, calf: -.6, length: .4 },
};
// The ends of body.json or of a style file (integers, 10 µm; a style's are differences from `base`), dense.
function legEnds(H, ends, base = null) {
  const m = H.reaction.idx.length, moved = new Uint8Array(H.n0), out = {};
  const add = (gaps, ints, into, n) => {
    for (let j = 0, k = 0; j < gaps.length; j++) {
      k += gaps[j]; if (!(k < n) || !Number.isFinite(ints[3 * j] + ints[3 * j + 1] + ints[3 * j + 2])) throw new Error('Invalid lower-body shape entry ' + k);
      for (let c = 0; c < 3; c++) into[3 * k + c] += ints[3 * j + c] * 1e-5;
    }
    return into;
  };
  for (const key of LEG_KEYS) out[key] = ends[key].map((e, s) => {
    const b = base?.[key][s], d = add(e.idx, e.d, b ? b.d.slice() : new Float32Array(3 * H.n0), H.n0), landmarks = { ...b?.landmarks };
    for (const [name, v] of Object.entries(e.landmarks)) landmarks[name] = v.map((x, c) => x * 1e-5 + (landmarks[name]?.[c] ?? 0));
    for (let i = 0; i < H.n0; i++) if (d[3 * i] || d[3 * i + 1] || d[3 * i + 2]) moved[i] = 1;
    return { d, landmarks, feet: e.feet * 1e-5 + (b?.feet ?? 0), pull: add(e.pull.at, e.pull.d, b ? b.pull.slice() : new Float32Array(3 * m), m),
      right: add(e.pullRight.at, e.pullRight.d, b ? b.right.slice() : new Float32Array(3 * m), m) };
  });
  out.moved = Uint32Array.from(moved.keys()).filter(i => moved[i]);
  return out;
}
// Per side: the vertices that turn with the forearm at the elbow and their share (the pull reaction's),
// and the hip and thigh vertices within 4 cm of the hand: [vertex, horizontal direction to the nearest
// hand point, that point's distance from the elbow].
const clearances = new WeakMap();
function handClearance(H) {
  if (clearances.has(H)) return clearances.get(H);
  const R = H.reaction, P = H.base0, L = H.landmarks, out = [];
  for (const [side, wrist, elbow] of [[1, 'leftWrist', 'leftElbow'], [-1, 'rightWrist', 'rightElbow']]) {
    const c = L[elbow].position, top = L[wrist].position[1], arm = [], share = [], hand = [], near = [];
    for (let k = 0; k < R.idx.length; k++) {
      const v = R.idx[k], w = side * P[3 * v] > 0 ? R.arm[side > 0 ? k : R.mirror[k]] : 0; if (!w) continue;
      arm.push(v); share.push(w); if (w > .95 && P[3 * v + 1] < top + .01) hand.push(v);
    }
    for (let v = 0; v < H.n0; v++) {
      const o = 3 * v, y = P[o + 1]; if (H.arm0[v] >= .05 || side * P[o] <= 0 || y < top - .25 || y > top + .08) continue;
      let best = .04 ** 2, q = -1;
      for (const h of hand) { const d = (P[3 * h] - P[o]) ** 2 + (P[3 * h + 1] - y) ** 2 + (P[3 * h + 2] - P[o + 2]) ** 2; if (d < best) { best = d; q = h; } }
      if (q < 0) continue;
      const dx = P[3 * q] - P[o], dz = P[3 * q + 2] - P[o + 2], l = Math.hypot(dx, dz) || 1;
      near.push([v, dx / l, dz / l, Math.hypot(P[3 * q] - c[0], P[3 * q + 1] - c[1], P[3 * q + 2] - c[2])]);
    }
    out.push({ arm: Uint32Array.from(arm), share: Float32Array.from(share), near, elbow: c, wrist });
  }
  clearances.set(H, out);
  return out;
}
// The decoded slider ends of a body (any view of a style; null without them).
const decodedEnds = new WeakMap();
export function legShapes(H) {
  const ends = H.legAsset, standard = H.standard;
  if (!ends) return null;
  if (!decodedEnds.has(ends)) decodedEnds.set(ends, legEnds(standard, ends, ends === standard.legAsset ? null : legShapes(standard)));
  return decodedEnds.get(ends);
}
// The body with lower-body slider values (legs: { hips, buttocks, thigh, calf, length }, each -1..1; zero
// or missing keeps the shape): each end's offsets by the slider's share, opposing skin kept from crossing
// the mirror plane (the buttock cleft), and the whole body set back on the floor after a change of leg length.
// All zero returns the body itself. Shares the topology, bindings and caches keyed on them, like a body style.
const legViews = new WeakMap();
export function withLegs(H, legs) {
  const src = H.legSource ?? H, shapes = legShapes(src);
  if (!shapes || !LEG_KEYS.some(k => legs?.[k])) return src;
  const tag = LEG_KEYS.map(k => legs[k] || 0).join('/'), last = legViews.get(src);
  if (last?.tag === tag) return last.view;
  const base0 = src.base0.slice(), R = src.reaction, pull = R.pull.slice(), right = R.right.slice(), marks = {};
  let feet = 0;
  for (const key of LEG_KEYS) {
    const s = clamp(legs[key] || 0, -1, 1); if (!s) continue;
    const e = shapes[key][s > 0 ? 1 : 0], w = Math.abs(s);
    for (let o = 0; o < base0.length; o++) base0[o] += w * e.d[o];
    for (let o = 0; o < pull.length; o++) { pull[o] += w * e.pull[o]; right[o] += w * e.right[o]; }
    for (const [name, v] of Object.entries(e.landmarks)) marks[name] = v.map((x, c) => w * x + (marks[name]?.[c] ?? 0));
    feet += w * e.feet;
  }
  // As between the breasts (buildBody): the last few millimetres toward the mirror plane compress smoothly.
  for (const v of shapes.moved) {
    const o = 3 * v, x0 = src.base0[o], side = Math.sign(x0); if (!side) continue;
    const gap = Math.min(.006, .35 * Math.abs(x0)), d = side * base0[o];
    if (d < gap) base0[o] = side * gap * Math.exp(d / gap - 1);
  }
  // A hand hangs beside its hip and thigh: as far as any point of them comes nearer, the forearm swings
  // away at the elbow (as under the pull reaction, figure.js), so the hand keeps its clearance.
  for (const side of handClearance(src)) {
    let turn = 0, ux = 0, uz = 0;
    for (const [p, dx, dz, r] of side.near) {
      const o = 3 * p, t = ((base0[o] - src.base0[o]) * dx + (base0[o + 2] - src.base0[o + 2]) * dz) / r;
      if (t > turn) { turn = t; ux = dx; uz = dz; }
    }
    if (!turn) continue;
    // toward the hand (ux, uz): about the horizontal axis (-uz, 0, ux) through the elbow
    const c = side.elbow, ax = -uz, az = ux, swing = (P, o, w) => {
      const a = w * turn, cs = Math.cos(a), sn = Math.sin(a), x = P[o] - c[0], y = P[o + 1] - c[1], z = P[o + 2] - c[2], d = (ax * x + az * z) * (1 - cs);
      P[o] = c[0] + x * cs - az * y * sn + ax * d; P[o + 1] = c[1] + y * cs + (az * x - ax * z) * sn; P[o + 2] = c[2] + z * cs + ax * y * sn + az * d;
    };
    for (let j = 0; j < side.arm.length; j++) swing(base0, 3 * side.arm[j], side.share[j]);
    const at = src.landmarks[side.wrist].position, wrist = marks[side.wrist] ??= [0, 0, 0], q = at.map((x, k) => x + wrist[k]);
    swing(q, 0, 1); for (let k = 0; k < 3; k++) wrist[k] = q[k] - at[k];
  }
  for (let o = 1; o < base0.length; o += 3) base0[o] -= feet;
  const view = { ...src, base0, legs: Object.fromEntries(LEG_KEYS.map(k => [k, legs[k] || 0])), legSource: src, reaction: { ...R, pull, right } };
  refineBase(view);
  view.landmarks = Object.fromEntries(Object.entries(src.landmarks).map(([name, { vertex, position }]) =>
    [name, { vertex, position: position.map((x, c) => x + (marks[name]?.[c] ?? 0) - (c === 1 ? feet : 0)) }]));
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < base0.length; i++) { const k = i % 3; min[k] = Math.min(min[k], base0[i]); max[k] = Math.max(max[k], base0[i]); }
  view.bounds = { min, max, height: max[1] - min[1] };
  view.pelvisY = view.landmarks.pelvis?.position[1] ?? src.pelvisY;
  legViews.set(src, { tag, view });
  return view;
}

export async function loadBodyStyle(H, id) {
  const standard=H.standard;
  if (id==='standard') return standard;
  const info=standard.bodyStyles[id];
  if (!Object.hasOwn(standard.bodyStyles,id) || !info.url) throw new Error('Unknown body style: '+id);
  const cache=standard.styleCache;
  if (!cache.has(id)) {
    const url=standard.assetRoot ? new URL(info.url,standard.assetRoot) : info.url;
    cache.set(id,fetch(url).then(response=>{
      if (!response.ok) throw new Error('Could not load body style '+id+' ('+response.status+')');
      return response.json();
    }).then(data=>applyBodyStyle(standard,id,data)).catch(error=>{ cache.delete(id); throw error; }));
  }
  return cache.get(id);
}

const bandViews=new WeakMap();
const ribReference=H=>cupReference(H,()=>shape0(H,{'mincup-averagefirmness':1}),refine);

// Grade the costal arch beneath the gland, between the original waist and
// shoulder girdle. The authored gland morphs and limb lengths stay in metres.
const wearableBands=Object.freeze([32,34,36]);
export function bodyBands() { return wearableBands; }

export function withBand(H,band,{pattern=false}={}) {
  H=H.bandSource??H;
  if (band==='auto' || band==null) return H;
  band=Number(band);
  if (band===0) return H;
  const centre=bandCenterCm(band);
  if (centre===null || band<32) throw new RangeError('Unsupported US band: '+band);
  const source=H,allowed=bodyBands(),patternOnly=!allowed.includes(band);
  if(patternOnly&&!pattern)throw new RangeError(source.styleId+' torso supports US body bands '+allowed.join(', ')+'.');
  let cache=bandViews.get(H);
  if (!cache) bandViews.set(H,cache=new Map());
  const saved=cache.get(band)?.deref();
  if (saved) return saved;

  const nativeReference=ribReference(source);
  // Larger garment patterns retain their original grading reference even
  // when that band is unavailable as a selectable torso.
  const patternBase=source.styleId==='mature'?36:38, extendPattern=band>patternBase;
  if(extendPattern)H=withBand(source,patternBase,{pattern:true});
  const ref=ribReference(H),yBand=ref.underbustY;
  let offset=.70*(nativeReference.underbustCm-ribReference(H.standard).underbustCm);
  while (bandInches(centre+1.08*offset)!==band) offset*=.9;
  let goal=centre+offset;
  const ribs=shape0(H,{'mincup-averagefirmness':1}), base0=H.base0.slice();
  const y0=H.pelvisY+.055,grade0=new Float32Array(base0.length);
  if(extendPattern){
    // A drafting form can span a different shoulder width from this wearer.
    // Grade its transverse sections for the paper pattern only.
    const expansion=goal/ref.underbustCm-1;
    for(let i=0;i<H.n0;i++){
      const o=3*i,scale=expansion*(1-.50*smooth(yBand+.003,yBand+.080,ribs[o+1]));
      grade0[o]=scale*ribs[o];grade0[o+2]=scale*(ribs[o+2]-.045);
    }
  }else{
    let armX=Infinity,armBack=Infinity,armFront=-Infinity;
    for(let i=0;i<H.n0;i++){
      const o=3*i;
      if(H.arm0[i]<.96 || Math.abs(ribs[o+1]-yBand)>.015)continue;
      armX=Math.min(armX,Math.abs(ribs[o]));armBack=Math.min(armBack,ribs[o+2]);armFront=Math.max(armFront,ribs[o+2]);
    }
    for(const [name,weight] of [['underbust',1],['bust',band>=38?.78:.44],['waist',band>=38?1:.62]]){
      const shape=H.ribTargets[name];
      for(let k=0;k<shape.idx.length;k++){
        const i=shape.idx[k],o=3*i, x=ribs[o],y=ribs[o+1],z=ribs[o+2];
        const girdle=Math.max(smooth(.055,.110,Math.abs(x)),smooth(.054,.120,z));
        const lock=(1-smooth(.018,.30,H.arm0[i]))*smooth(y0,y0+.072,y)*(1-girdle*smooth(yBand+.063,yBand+.154,y));
        const atArm=smooth(armX-.062,armX-.026,Math.abs(x))*(1-smooth(.5*(armFront-armBack)+.003,.5*(armFront-armBack)+.042,Math.abs(z-.5*(armBack+armFront))));
        grade0[o]+=weight*lock*(1-atArm)*shape.d[3*k];
        grade0[o+2]+=weight*lock*shape.d[3*k+2];
      }
    }
    // A larger rib cage can carry the front wall forward, but the interval
    // below the costal arch must keep the waist/upper-abdomen profile of the
    // same body. Use the authored displacement at its upper waist as the anchor.
    let waistOffset=0, weight=0;
    for(let i=0;i<H.n0;i++){
      const o=3*i,x=ribs[o],y=ribs[o+1],z=ribs[o+2];
      if(y<yBand-.148 || y>yBand-.093 || z<.090 || Math.abs(x)>.085 || H.arm0[i]>.02)continue;
      const w=Math.exp(-(((y-yBand+.12)/.027)**2))*Math.max(0,1-Math.abs(x)/.11);
      weight+=w; waistOffset+=w*grade0[o+2];
    }
    const waistTravel=weight?waistOffset/weight:0;
    for(let i=0;i<H.n0;i++){
      const o=3*i,x=ribs[o],y=ribs[o+1],z=ribs[o+2]-.045;
      const face=smooth(.20,.65,z/(Math.hypot(x,z)||1));
      const zone=smooth(y0,yBand-.150,y)*(1-smooth(yBand+.003,yBand+.093,y));
      const w=zone*face*(1-smooth(.015,.20,H.arm0[i]))*(1-smooth(.05,.4,Math.abs(H.leg0?.[i]??0)));
      // The broad width change also shifts adjacent skin into the sagittal
      // section. Restore the small native hollow just above the navel.
      const waistBias=Math.exp(-(((y-yBand+.108)/.041)**2));
      grade0[o+2]+=w*(waistTravel*(1-.17*waistBias)-grade0[o+2]);
    }
  }
  for(let o=0;o<base0.length;o++)base0[o]+=grade0[o];
  const view={...H,base0,band,bandSource:source,patternOnly};
  refineBase(view);
  const native=refine(H,ribs).p3, graded=native.slice(),delta=graded.map((v,k)=>view.base3[k]-H.base3[k]);
  let scale=1,previousScale=0,previousCm=ref.underbustCm;
  for(let pass=0;pass<6;pass++){
    for(let o=0;o<graded.length;o++)graded[o]=native[o]+scale*delta[o];
    const measured=section(ref.high,graded,yBand);
    // The narrow fixed shoulder cannot support arbitrary increases in girth.
    // Keep adult body grades inside the authored blend, even near a chart edge.
    if(pass===0 && !extendPattern && band>=38) goal=Math.min(goal,measured);
    if(Math.abs(goal-measured)<.01 || pass===5)break;
    const next=scale+(goal-measured)*(scale-previousScale)/(measured-previousCm);
    previousScale=scale;previousCm=measured;scale=next;
  }
  for(let o=0;o<base0.length;o++)base0[o]=H.base0[o]+scale*grade0[o];
  refineBase(view);

  const min=[Infinity,Infinity,Infinity],max=[-Infinity,-Infinity,-Infinity];
  for(let i=0;i<view.base0.length;i++){const k=i%3,v=view.base0[i];min[k]=Math.min(min[k],v);max[k]=Math.max(max[k],v);}
  const landmarks={...H.landmarks};
  for(const key of ['leftUnderbust','rightUnderbust']) {
    const {vertex}=landmarks[key];landmarks[key]={vertex,position:Array.from(view.base0.subarray(3*vertex,3*vertex+3))};
  }
  view.landmarks=landmarks;view.bounds={min,max,height:max[1]-min[1]};
  cache.set(band,new WeakRef(view));
  return view;
}

export function shape0(H, w) {
  const P = H.base0.slice();
  for (const [name, x] of Object.entries(w)) { const t = H.targets[name]; if (!t) throw new Error('unknown target ' + name); for (let k = 0; k < t.idx.length; k++) { const o = 3 * t.idx[k]; P[o] += x * t.d[3 * k]; P[o + 1] += x * t.d[3 * k + 1]; P[o + 2] += x * t.d[3 * k + 2]; } }
  return P;
}
// Turn the breasts outward: each swings about a vertical axis standing on the chest wall under its middle.
// How far a point swings grows with how far out from the wall (F) it stands, so the base keeps its footprint
// on the ribs while the mound leans aside: nipples face outward, the inner slope lengthens, the outer side
// tucks back toward the arm. MakeHuman's own spacing target only slides the whole breast sideways.
function turnOut(P, F, turn) {
  if (!turn) return;
  const n = P.length / 3, d = new Float32Array(n), ax = { 1: [0, 0, 0, 0], [-1]: [0, 0, 0, 0] }; // per side: sum d, sum d*x, sum d*z, max d
  for (let i = 0, o = 0; i < n; i++, o += 3) { const w = d[i] = Math.hypot(P[o] - F[o], P[o + 1] - F[o + 1], P[o + 2] - F[o + 2]); if (w < 1e-6) continue;
    const a = ax[F[o] >= 0 ? 1 : -1]; a[0] += w; a[1] += w * F[o]; a[2] += w * F[o + 2]; if (w > a[3]) a[3] = w; }
  for (let i = 0, o = 0; i < n; i++, o += 3) {
    if (d[i] < 1e-6) continue;
    const sd = F[o] >= 0 ? 1 : -1, a = ax[sd], cx = a[1] / a[0], cz = a[2] / a[0];
    const ang = turn * TURN * smooth(.05, .7, d[i] / a[3]) * smooth(.004, .035, Math.abs(F[o])), c = Math.cos(ang), sn = Math.sin(ang); // nothing turns on the breastbone
    const rx = P[o] - cx, rz = P[o + 2] - cz; P[o] = cx + rx * c + sd * rz * sn; P[o + 2] = cz - sd * rx * sn + rz * c;
  }
}
// level 0 -> { p1, p3 }: start from the refined base, redo only what the modifiers reach
export function refine(H, p0, deep = true) {
  const p1 = applyRows(H.S1, p0, H.base1.slice(), 3, H.wide1.list); if (!deep) return { p1 };
  const p2 = applyRows(H.S2, p1, H.base2.slice(), 3, H.wide2.list), p3 = applyRows(H.S3, p2, H.base3.slice(), 3, H.wide3.list);
  return { p1, p3 };
}

// Keep a full upper pole tied to the donor's rib attachments as the band is
// graded. A tape measurement alone can also be satisfied by a broad flat cap.
const rootFrames=new WeakMap();
function glandRoots(H) {
  const source=H.bandSource;
  if(!source || H.patternOnly)return null;
  if(rootFrames.has(H))return rootFrames.get(H);
  const original=ribReference(source).wall0,frames={};
  for(const side of [1,-1]){
    const t=3*H.tip[side],shift=[0,0,0];let weight=0, medial=0, medialX=0;
    for(const i of H.wide1.list){
      const k=3*i,m=H.mob1[i],x=source.base1[k],y=source.base1[k+1],z=source.base1[k+2];
      if(side*x<=0 || z<.055 || H.arm1[i]>.04 || m<.03 || m>.62)continue;
      const w=m*(.65-m)*Math.exp(-(((y-source.base1[t+1])/.068)**2+((x-source.base1[t])/.10)**2));
      weight+=w;
      const inner=w*(1-smooth(.44,.84,x/source.base1[t]));
      medial+=inner;medialX+=inner*(H.base1[k]-source.base1[k]);
      for(let c=0;c<3;c++)shift[c]+=w*(H.base1[k+c]-source.base1[k+c]);
    }
    for(let c=0;c<3;c++)shift[c]/=weight||1;
    if(medial)shift[0]=medialX/medial; // the medial attachment sets separation
    frames[side]={origin:original.subarray(t,t+3),shift};
  }
  rootFrames.set(H,frames);return frames;
}

// Everything the simulation and the renderer need for one set of slider values.
export function buildBody(H, p) {
  const ref=cupReference(H,()=>shape0(H,weights(p,'flat')),refine);
  const rawN=shape0(H,weights(p,'natural')),rawS=shape0(H,weights(p,'supported'));
  const active0=H.cupVertices0;
  const roundness=smooth(.40,.80,p.upper)*(1-smooth(.15,.50,p.sag));
  const frames=roundness?glandRoots(H):null;
  const bake=(raw,scale,turn)=>{
    const P=raw.slice();applyCupScale(P,ref.wall0,scale,active0);
    if(frames){
      const strength=roundness*smooth(.22,.55,scale)*(1-smooth(1.65,2.4,scale));
      for(const i of active0){
        const k=3*i,side=Math.sign(ref.wall0[k]),m=H.mob1[i];
        if(!side || !m)continue;
        const frame=frames[side],w=strength*m*smooth(.001,.023,Math.abs(ref.wall0[k]));
        for(let c=0;c<3;c++){
          const authored=raw[k+c]-(H.base0[k+c]-H.bandSource.base0[k+c]);
          const target=frame.origin[c]+frame.shift[c]+scale*(authored-frame.origin[c]);
          P[k+c]+=w*(target-P[k+c]);
        }
      }
    }
    // Orient the resulting gland, so choosing a smaller cup does not erase
    // its selected outward direction.
    turnOut(P,ref.wall0,turn);
    for(const v of active0){
      const o=3*v,baseX=ref.wall0[o],side=Math.sign(baseX);
      // Opposing surfaces may meet in the cleavage. Compress the last few
      // millimetres smoothly so the inner slopes keep their curvature.
      const gap=Math.min(.006,.35*Math.abs(baseX)),distance=side*P[o];
      if(gap && distance<gap)P[o]=side*gap*Math.exp(distance/gap-1);
    }
    return P;
  };
  const key=[p.size,p.spacing,p.turn,p.sag,p.upper,p.point].join('/');
  let fit=ref.known.get(key),nat;
  if(!fit){
    const solve=solveCup(H,ref,p.size,scale=>refine(H,bake(rawN,scale,p.turn),false).p1);
    let scale=solve.scale,slope=solve.slope,lastScale,lastDiff,measurements;
    // Solve cheaply on the simulation surface, then measure the drawn mesh
    // itself. A secant correction removes any remaining subdivision bias.
    for(let pass=0;pass<4;pass++){
      const n0=bake(rawN,scale,p.turn);nat=refine(H,n0);nat.p0=n0;
      measurements=cupMeasurements(H,nat,ref,solve.ids);
      const current=measurements.bustCm,error=targetBustCm(p.size,ref.underbustCm)-current;
      if(Math.abs(error)<.02 || pass===3)break;
      if(lastScale!==undefined && Math.abs(scale-lastScale)>.000001){
        const secant=(current-lastDiff)/(scale-lastScale);if(secant>.3)slope=secant;
      }
      lastScale=scale;lastDiff=current;scale=Math.max(.0001,scale+clamp(error/slope,-.18,.18));
    }
    fit={scale,measurements};if(ref.known.size>=96)ref.known.delete(ref.known.keys().next().value);ref.known.set(key,fit);
  }else{const n0=bake(rawN,fit.scale,p.turn);nat=refine(H,n0);nat.p0=n0;}
  const s0=bake(rawS,fit.scale,.4*p.turn),sup=refine(H,s0);sup.p0=s0;
  const measurements={...fit.measurements};
  const flat=ref.wall, n1 = H.n1, mob = H.mob1;
  const { baseN, side, edges, tris, origin } = chestFrame(H, flat);
  // lax: how loose the envelope is. Tissue that has dropped and emptied its upper pole hangs from stretched skin.
  const lax = clamp(.75 * p.sag + .25 * (1 - p.upper), 0, 1);
  const sim = { n: n1, restN: nat.p1, restS: sup.p1, base: flat.p1, baseN, mob, side, lax, edges, tris, origin, tip: H.tip, areola: p.areola === undefined ? 0 : areolaRadius(p) };
  return { sim, nat, sup, flat, measurements };
}

// The chest wall, its normals and the simulation topology are shared by every
// shape of one body. Callers treat these arrays as read-only.
const chestFrames = new WeakMap();
function chestFrame(H, flat) {
  const cached = chestFrames.get(flat);
  if (cached && cached.faces === H.faces1 && cached.mob === H.mob1 && cached.tip === H.tip) return cached;
  const n1 = H.n1, all1 = Uint32Array.from({ length: n1 }, (_, i) => i);
  const baseN = new Float32Array(3 * n1); accumulateNormals(H.faces1, null, flat.p1, baseN, all1);
  const side = new Int8Array(n1); for (let i = 0; i < n1; i++) side[i] = flat.p1[3 * i] >= 0 ? 1 : -1;
  const mob = H.mob1, { edges, tris } = simTopology(H, flat.p1, mob);
  const origin = {};
  for (const s of [1, -1]) { const o = 3 * H.tip[s]; origin[s] = [flat.p1[o] - baseN[o] * .03, flat.p1[o + 1] - baseN[o + 1] * .03, flat.p1[o + 2] - baseN[o + 2] * .03]; }
  const frame = { faces: H.faces1, mob, tip: H.tip, baseN, side, edges, tris, origin };
  chestFrames.set(flat, frame);
  return frame;
}
// Edges of the level-1 quads (+ diagonals) around mobile vertices, triangles per side (by the face centre
// on P1) for the volume constraint. Shared by the breasts and the lower body.
function simTopology(H, P1, mob) {
  const n1 = H.n1, edges = [], seen = new Set(), tris = { 1: [], [-1]: [] };
  const add = (a, b, s) => { if (!(mob[a] > 0 || mob[b] > 0)) return; const k = a < b ? a * n1 + b : b * n1 + a; if (seen.has(k)) return; seen.add(k); edges.push(a, b, s); };
  for (const f of H.faces1) {
    for (let k = 0; k < 4; k++) add(f[k], f[(k + 1) % 4], .25);
    add(f[0], f[2], .12); add(f[1], f[3], .12);
    if (mob[f[0]] + mob[f[1]] + mob[f[2]] + mob[f[3]] > 0) { const cx = P1[3 * f[0]] + P1[3 * f[1]] + P1[3 * f[2]] + P1[3 * f[3]]; tris[cx >= 0 ? 1 : -1].push(f[0], f[1], f[2], f[0], f[2], f[3]); }
  }
  return { edges, tris };
}

// ---- the lower body's soft tissue (buttocks, hips and upper thighs) --------------------------------
// The same simulation as the breasts (soft.js), on its own vertices: where the lean ends of the lower-body
// sliders (buttocks, thigh, hips at -1) take tissue away there is tissue to move. Its depth over the
// muscle sets how soft and how heavy it is, so a fuller buttock or thigh is softer and swings more.
// The region keeps clear of the mirror plane (the cleft and the crotch stay put), of the hands and of
// the knees, and lies inside the reach of the pull reaction (figure.js draws both through the same
// offsets). Null for a body without lower-body sliders. Built once per body (H); callers treat it as read-only.
// lazy: per-style depth and laxity are a hand-set table; derive them from the macro targets' fat
// thickness at build time (tools/build-body.mjs) if more styles come.
export const LOWER_STYLE = { standard: { depth: 1, lax: .3 }, full: { depth: 1.3, lax: .45 }, mature: { depth: 1.1, lax: .6 } };
const lowerFrames = new WeakMap();
export function lowerBody(H) {
  if (lowerFrames.has(H)) return lowerFrames.get(H);
  const shapes = H.reaction ? legShapes(H) : null;
  if (!shapes) { lowerFrames.set(H, null); return null; }
  const n0 = H.n0, n1 = H.n1, P1 = H.base1, L = H.landmarks, legs = H.legs ?? {};
  // how much each lean end takes away, 0..1 (level 0), refined to the simulated level
  const share = key => {
    const d = shapes[key][0].d, f = new Float32Array(n0); let most = 0;
    for (let i = 0; i < n0; i++) { f[i] = Math.hypot(d[3 * i], d[3 * i + 1], d[3 * i + 2]); most = Math.max(most, f[i]); }
    for (let i = 0; i < n0; i++) f[i] /= most || 1;
    return applyRows(H.S1, f, new Float32Array(n1), 1);
  };
  const b = share('buttocks'), t = share('thigh'), h = share('hips'), support = H.reaction.lists[1], inside = new Uint8Array(n1);
  for (const v of support) inside[v] = 1;
  // nor may it reach the skin the breasts and the cup fit draw (H.wide3), down to the lower belly
  const breast2 = new Uint8Array(H.n2);
  for (const v of H.wide3.list) for (let k = H.S3.rowStart[v]; k < H.S3.rowStart[v + 1]; k++) breast2[H.S3.col[k]] = 1;
  for (let v = 0; v < H.n2; v++) if (breast2[v]) for (let k = H.S2.rowStart[v]; k < H.S2.rowStart[v + 1]; k++) inside[H.S2.col[k]] = 0;
  const knee = Math.max(L.leftKnee.position[1], L.rightKnee.position[1]), hip = .5 * (L.leftHip.position[1] + L.rightHip.position[1]);
  const style = LOWER_STYLE[H.styleId] ?? LOWER_STYLE.standard, mob = new Float32Array(n1), depth = new Float32Array(n1);
  const full = (key, w) => w * (1 + .35 * clamp(legs[key] || 0, -1, 1));
  // the hands hang 6-8 mm off the thighs: the skin within 4 cm of them (handClearance), and a little around
  // it, stays put
  const near0 = new Float32Array(n0); for (const side of handClearance(H.legSource ?? H)) for (const [v] of side.near) near0[v] = 1;
  const near = applyRows(H.S1, near0, new Float32Array(n1), 1);
  for (let i = 0; i < n1; i++) {
    const o = 3 * i, x = P1[o], y = P1[o + 1];
    if (!inside[i] || H.arm1[i] > .02) continue;
    const f = Math.max(b[i], t[i], .8 * h[i]);
    const m = smooth(.1, .45, f) * smooth(.006, .035, Math.abs(x)) * smooth(knee + .05, knee + .15, y) * (1 - smooth(hip + .03, hip + .11, y)) * (1 - smooth(0, .25, near[i]));
    if (m < .02) continue;
    mob[i] = m;
    depth[i] = m * style.depth * (.010 + full('buttocks', .022 * b[i]) + full('thigh', .016 * t[i]) + full('hips', .010 * h[i]));
  }
  // the muscle under it lies one tissue depth in along the rest normal
  const all1 = Uint32Array.from({ length: n1 }, (_, i) => i), baseN = new Float32Array(3 * n1);
  accumulateNormals(H.faces1, null, P1, baseN, all1);
  const base = P1.slice(), side = new Int8Array(n1);
  for (let i = 0; i < n1; i++) { const o = 3 * i; side[i] = P1[o] >= 0 ? 1 : -1; for (let c = 0; c < 3; c++) base[o + c] -= depth[i] * baseN[o + c]; }
  const { edges, tris } = simTopology(H, P1, mob);
  const origin = { 1: L.leftHip.position.slice(), [-1]: L.rightHip.position.slice() };
  // bulge: what a hand presses in comes up within about 6 cm of it (soft.js), not over the whole region;
  // match: a weak whole-region shape match, so a press stays local
  const sim = { n: n1, restN: P1, restS: P1, base, baseN, mob, side, lax: style.lax, edges, tris, origin, areola: 0, bulge: .06, match: [.1, 0] };
  lowerFrames.set(H, sim);
  return sim;
}

// A MakeHuman garment follows the body: every vertex is a weighted point of three level-0 body vertices plus an offset.
export function fitGarment(G, p0, out = new Float32Array(3 * G.n)) {
  const B = G.bind;
  for (let k = 0; k < G.n; k++) {
    const q = 9 * k, a = 3 * B[q], b = 3 * B[q + 1], c = 3 * B[q + 2], wa = B[q + 3], wb = B[q + 4], wc = B[q + 5];
    for (let i = 0; i < 3; i++) out[3 * k + i] = wa * p0[a + i] + wb * p0[b + i] + wc * p0[c + i] + B[q + 6 + i];
  }
  return out;
}

const garmentCages = new WeakMap();
const innerCharts = new WeakMap();
// Extrapolated cup shapes can fold past the sternum. In that small overlap the
// nearest donor patch may be buried under the opposite breast. Index the true
// front intersections there so a bridge can clear both lobes without sliding sideways.
function innerChart(H,shape) {
  if (innerCharts.has(shape)) return innerCharts.get(shape);
  let past=0, bottom=Infinity, top=-Infinity;
  for(const v of H.wide1.list) {
    const o=3*v, rest=H.base1[o], x=shape.p1[o];
    if(Math.abs(rest)<.001 || x*rest>=0)continue;
    past=Math.max(past,Math.abs(x)); bottom=Math.min(bottom,shape.p1[o+1]); top=Math.max(top,shape.p1[o+1]);
  }
  if (!past) { innerCharts.set(shape,null); return null; }
  const radius=.08+2*past, cell=.005, y0=bottom-.09, y1=top+.09;
  const width=Math.ceil(2*radius/cell), height=Math.ceil((y1-y0)/cell);
  const bins=Array.from({length:width*height},()=>[]), P=shape.p3;
  for(const f of H.faces3) {
    const a=3*f[0], ax=P[a], ay=P[a+1], az=P[a+2];
    for(let i=1;i+1<f.length;i++) {
      const b=3*f[i], c=3*f[i+1], bx=P[b], by=P[b+1], cx=P[c], cy=P[c+1];
      const left=Math.min(ax,bx,cx), right=Math.max(ax,bx,cx), low=Math.min(ay,by,cy), high=Math.max(ay,by,cy);
      if (right< -radius || left>radius || high<y0 || low>y1 || Math.max(az,P[b+2],P[c+2])<=0) continue;
      const ux=bx-ax,uy=by-ay,vx=cx-ax,vy=cy-ay,det=ux*vy-uy*vx;
      if(Math.abs(det)<1e-12)continue;
      const tri=[ax,ay,az,ux,uy,P[b+2]-az,vx,vy,P[c+2]-az,1/det];
      const x0=Math.max(0,Math.floor((left+radius)/cell)), x1=Math.min(width-1,Math.floor((right+radius)/cell));
      for(let y=Math.max(0,Math.floor((low-y0)/cell));y<=Math.min(height-1,Math.floor((high-y0)/cell));y++)
        for(let x=x0;x<=x1;x++)bins[y*width+x].push(tri);
    }
  }
  const chart=p=>{
    if(Math.abs(p.x)>=radius || p.y<y0 || p.y>=y1 || p.z<=0)return 0;
    const bin=bins[Math.floor((p.y-y0)/cell)*width+Math.floor((p.x+radius)/cell)];
    let winding=0, front=-Infinity;
    for(const t of bin) {
      const dx=p.x-t[0],dy=p.y-t[1],u=(dx*t[7]-dy*t[6])*t[9],v=(t[3]*dy-t[4]*dx)*t[9];
      if(u<0 || v<0 || u+v>1) continue;
      const z=t[2]+u*t[5]+v*t[8];
      if(z>p.z){ winding+=Math.sign(t[9]); front=Math.max(front,z); }
    }
    return winding>0 ? front+.0013-p.z : 0;
  };
  innerCharts.set(shape,chart); return chart;
}
// Follow a connected patch rather than jumping to an adjacent finger, leg or
// breast across a narrow gap. Coarse donor indices persist in the fine mesh.
export function closestSkinVertex(H, P, x, y, z, seed) {
  const {faces3,vf3}=H;
  let v=H.skinSeeds.get(seed)??seed,o=3*v,best=(x-P[o])**2+(y-P[o+1])**2+(z-P[o+2])**2;
  const flat=packedFaces(faces3);
  if(flat)for(;;){
    const previous=v;
    for(let j=vf3.start[previous];j<vf3.start[previous+1];j++){
      const f=4*vf3.list[j];
      for(let c=0;c<4;c++){
        const k=flat[f+c];if(k<0)break;
        o=3*k;const d=(x-P[o])**2+(y-P[o+1])**2+(z-P[o+2])**2;
        if(d<best){best=d;v=k;}
      }
    }
    if(previous===v)return v;
  }
  for(;;){
    const previous=v;
    for(let j=vf3.start[previous];j<vf3.start[previous+1];j++)for(const k of faces3[vf3.list[j]]){
      o=3*k;const d=(x-P[o])**2+(y-P[o+1])**2+(z-P[o+2])**2;
      if(d<best){best=d;v=k;}
    }
    if(previous===v)return v;
  }
}

function unstrappedRows(cage,mob) {
  if(cage.unstrappedMob!==mob){cage.unstrapped=Uint8Array.from(cage.seeds,v=>1-smooth(.12,.5,mob[v])===0);cage.unstrappedMob=mob;}
  return cage.unstrapped;
}
// The cloth solver carries the control cage, while the visible fabric is subdivided.
// Correct the cage only where samples of that smoothed cloth cut into this body shape.
export function fitWornGarment(H, G, shape, out = new Float32Array(3 * G.n), {strapsOnly=false}={}) {
  if(!strapsOnly)fitGarment(G,shape.p0,out);
  let cage=garmentCages.get(G);
  if (!cage) {
    const stencil=catmullClark(G.n,G.faces), seeds=new Uint32Array(stencil.n);
    const invNorm=new Float32Array(stencil.n);
    for(let i=0;i<stencil.n;i++) {
      let strongest=-Infinity, norm=0;
      for(let j=stencil.rowStart[i];j<stencil.rowStart[i+1];j++) {
        const w=stencil.w[j], offset=9*stencil.col[j]; norm+=w*w;
        for(let k=0;k<3;k++) {
          const weight=w*G.bind[offset+3+k];
          if (weight>strongest) { strongest=weight; seeds[i]=G.bind[offset+k]; }
        }
      }
      invNorm[i]=1/norm;
    }
    cage={stencil,seeds,invNorm}; garmentCages.set(G,cage);
  }
  const {stencil:S,seeds,invNorm}=cage, hint=seeds.slice();
  const P=shape.p3, {faces3,vf3}=H;
  const bridge=strapsOnly?null:innerChart(H,shape);
  const p=new Vector3(), tri=new Triangle(), closest=new Vector3(), normal=new Vector3(), hit=new Vector3();
  const topRight=shape.p1[3*H.tip[1]+1], topLeft=shape.p1[3*H.tip[-1]+1], band=G.profile==='band';
  // A strap weight is a finite height ramp times this mobility factor. Where the
  // factor is zero, a finite height alone settles that the sample is no strap.
  const unstrapped=strapsOnly && !band && Number.isFinite(topRight) && Number.isFinite(topLeft) ? unstrappedRows(cage,H.mob1) : null;
  for(let pass=0;pass<3;pass++) {
    let largest=0;
    for(let i=0;i<S.n;i++) {
      const start=S.rowStart[i], end=S.rowStart[i+1];
      let x=0,y=0,z=0;
      if(unstrapped && unstrapped[i]) {
        for(let j=start;j<end;j++)y+=S.w[j]*out[3*S.col[j]+1];
        if(Number.isFinite(y))continue;
        y=0;
      }
      for(let j=start;j<end;j++) {
        const o=3*S.col[j], w=S.w[j]; x+=w*out[o]; y+=w*out[o+1]; z+=w*out[o+2];
      }
      p.set(x,y,z);
      const top=p.x>=0?topRight:topLeft;
      const strap=band?0:smooth(top+.025,top+.065,p.y)*(1-smooth(.12,.5,H.mob1[seeds[i]]));
      if(strapsOnly && strap<=0)continue;
      // Walk only the connected donor patch. This keeps an underarm seam on the torso
      // and keeps a cup on its own breast when opposite surfaces come close.
      const v=hint[i]=closestSkinVertex(H,P,p.x,p.y,p.z,hint[i]);
      let best=Infinity;
      for(let j=vf3.start[v];j<vf3.start[v+1];j++) {
        const face=faces3[vf3.list[j]]; tri.a.fromArray(P,3*face[0]);
        for(let k=1;k+1<face.length;k++) {
          tri.b.fromArray(P,3*face[k]); tri.c.fromArray(P,3*face[k+1]);
          tri.closestPointToPoint(p,closest);
          const distance=p.distanceToSquared(closest);
          if (distance<best) { best=distance; hit.copy(closest); tri.getNormal(normal); }
        }
      }
      const gap=(p.x-hit.x)*normal.x+(p.y-hit.y)*normal.y+(p.z-hit.z)*normal.z;
      let lift=Math.max(0,.0013-gap);
      if(!lift && gap>.0025 && gap<.025 && G.profile!=='band'){
        // A narrow shoulder strap settles onto the upper ribs. It can
        // bridge small hollows between its chest and shoulder contacts.
        lift=-.65*strap*(gap-.0025);
      }
      const forward=bridge && pass>0 ? bridge(p) : 0;
      if(forward>0) { lift=forward; normal.set(0,0,1); }
      if(Math.abs(lift)<=.000015 || !Number.isFinite(best))continue;
      largest=Math.max(largest,Math.abs(lift));
      for(let j=start;j<end;j++) {
        const o=3*S.col[j], delta=.9*lift*S.w[j]*invNorm[i];
        out[o]+=normal.x*delta; out[o+1]+=normal.y*delta; out[o+2]+=normal.z*delta;
      }
    }
    if(largest<.00007)break;
  }
  return out;
}

// A foot standing on the floor (side 1: the left foot, on +x), from rest vertices P (flat xyz): its long axis
// in the floor plane, toward the toes (the principal axis of the skin within 6 mm of the floor), the back of
// the heel on that axis (origin, x and z) and the length to the tip of the longest toe.
export function footFrame(P, floorY, ankleY, side) {
  let mx = 0, mz = 0, n = 0, xx = 0, xz = 0, zz = 0;
  for (let i = 0; i < P.length; i += 3) if (side * P[i] > 0 && P[i + 1] < floorY + .006) { mx += P[i]; mz += P[i + 2]; n++; }
  mx /= n; mz /= n;
  for (let i = 0; i < P.length; i += 3) if (side * P[i] > 0 && P[i + 1] < floorY + .006) { const x = P[i] - mx, z = P[i + 2] - mz; xx += x * x; xz += x * z; zz += z * z; }
  const a = .5 * Math.atan2(2 * xz, xx - zz); let ax = Math.cos(a), az = Math.sin(a);
  if (Math.abs(az) < Math.abs(ax)) [ax, az] = [-az, ax];
  if (az < 0) { ax = -ax; az = -az; }
  let t0 = Infinity, t1 = -Infinity;
  for (let i = 0; i < P.length; i += 3) if (side * P[i] > 0 && P[i + 1] < ankleY) { const t = (P[i] - mx) * ax + (P[i + 2] - mz) * az; t0 = Math.min(t0, t); t1 = Math.max(t1, t); }
  return { origin: [mx + ax * t0, mz + az * t0], axis: [ax, az], length: t1 - t0 };
}

// The toes of a foot standing on the floor, from rest vertices P (flat xyz; frame: footFrame, side as there), found
// on the outline of the forefoot: the farthest reach toward the toes in each millimetre across. The toes are told
// apart at dips in that outline, or steps down toward the little toe (which tucks in behind its neighbour); a tip
// is the farthest reach between two of them. In the foot's frame (along from the heel, lat outward; metres), medial
// to lateral: tips [{ along, lat, half }] (half: half the toe's width, its part of the outline within 12 mm of its
// tip), clefts [{ along, lat }] (where two toes part: the lowest outline between their tips, over the web, and at
// least 12 mm behind the shorter tip: a toe tucked in behind its neighbour hides its web from the outline), and
// points: the forefoot's skin [along, lat, y].
// null when the outline does not show five toes.
// lazy: five toes or none; a foot whose outline shows another count gets no toe detail (skin.js) and no reinforced
// toe (hosiery-material.js)
export function footToes(P, floorY, frame, side) {
  const [ox, oz] = frame.origin, [ax, az] = frame.axis, BIN = .001, LO = -.07, NB = 140, points = [];
  for (let i = 0; i < P.length; i += 3) if (side * P[i] > 0 && P[i + 1] < floorY + .045) {
    const dx = P[i] - ox, dz = P[i + 2] - oz, t = dx * ax + dz * az;
    if (t > .6 * frame.length) points.push([t, side * (dx * az - dz * ax), P[i + 1]]);
  }
  const front = new Float32Array(NB).fill(-1);
  for (const [t, l] of points) { const b = Math.floor((l - LO) / BIN); if (b >= 0 && b < NB) front[b] = Math.max(front[b], t); }
  const valid = b => front[b] >= 0, reach = (b, dir) => { let m = -1; for (let k = 1; k <= 6; k++) if (valid(b + dir * k)) m = Math.max(m, front[b + dir * k]); return m; };
  const clefts = [];
  for (let b = 1; b < NB - 1; b++) {
    if (!valid(b) || !valid(b - 1) || !valid(b + 1)) continue;
    const dip = front[b] <= front[b - 1] && front[b] <= front[b + 1] && reach(b, -1) - front[b] > .002 && reach(b, 1) - front[b] > .002;
    const step = front[b - 1] - front[b] > .004;
    if ((dip || step) && !(clefts.length && b - clefts.at(-1) < 4)) clefts.push(b);
  }
  if (clefts.length !== 4) return null;
  const tips = [0, 1, 2, 3, 4].map(k => {
    let best = -1;
    for (let b = k ? clefts[k - 1] + 1 : 0; b < (k < 4 ? clefts[k] : NB); b++) if (valid(b) && (best < 0 || front[b] > front[best])) best = b;
    return best;
  });
  if (tips.some(b => b < 0)) return null;
  const lat = b => LO + (b + .5) * BIN;
  return {
    tips: tips.map((b, k) => {
      let width = 0; for (let j = k ? clefts[k - 1] : 0; j < (k < 4 ? clefts[k] : NB); j++) if (front[j] > front[b] - .012) width++;
      return { along: front[b], lat: lat(b), half: .5 * BIN * width };
    }),
    clefts: tips.slice(1).map((b, k) => {
      let low = tips[k]; for (let j = tips[k]; j <= b; j++) if (valid(j) && front[j] < front[low]) low = j;
      return { along: Math.min(front[low], Math.min(front[tips[k]], front[b]) - .012), lat: lat(low) };
    }), points,
  };
}
// Where the toes leave the foot, at lat across it (a foot's footToes): the line through the clefts, straight
// between them and level past the outer two; on the top of the toes, or under them (plantar: the crease at the
// root of the toes lies 2 cm behind the clefts, which are measured over the web).
export function toeRoot(toes, lat, plantar) {
  const c = toes.clefts, at = clamp(lat, c[0].lat, c[3].lat), k = at < c[1].lat ? 0 : at < c[2].lat ? 1 : 2, a = c[k], b = c[k + 1];
  return a.along + (b.along - a.along) * (at - a.lat) / (b.lat - a.lat) - (plantar ? .02 : 0);
}
