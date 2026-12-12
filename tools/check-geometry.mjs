// Run against the shipped body and UVs: node tools/check-geometry.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { accumulateNormals, prepareHuman, shape0 } from '../src/human.js';
import { applyRows, catmullClark, levelIndex } from '../src/subdiv.js';

const original = readFileSync(new URL('../public/body.json', import.meta.url));
const packed = readFileSync(new URL('../public/body.bin', import.meta.url));
assert.ok(gunzipSync(packed).equals(original), 'Browser body differs from the source data. Run node tools/build-body.mjs to regenerate both assets.');
console.log('Body download:', packed.length, 'bytes; decoded:', original.length);
const H = prepareHuman(JSON.parse(original));
const { render, S2, S3 } = H, full = catmullClark(S2.n, S2.faces, S2.uvs);
const count = S3.n, index = render.index, directed = new Set();
for (let k = 0; k < index.length; k += 3) {
  for (let c = 0; c < 3; c++) {
    const a = render.src[index[k + c]], b = render.src[index[k + (c + 1) % 3]], key = a * count + b;
    assert.ok(a !== b && !directed.has(key), 'Duplicate/degenerate draw edge. Check transition triangle winding.');
    directed.add(key);
  }
}
for (const key of directed) {
  const a = Math.floor(key / count), b = key % count;
  assert.ok(directed.has(b * count + a), 'Open edge in the rendered body. Share edge points across refinement levels.');
}
let corner = 0;
for (let fi = 0; fi < S3.faces.length; fi++) {
  const f = S3.faces[fi], order = f.length === 4 ? [0, 1, 2, 0, 2, 3] : [0, 1, 2];
  for (const c of order) {
    const r = index[corner++], uv = S3.uvs[fi][c];
    assert.equal(render.src[r], f[c]);
    assert.ok(Math.abs(render.uv[2 * r] - uv[0]) < 2e-7 && Math.abs(render.uv[2 * r + 1] - uv[1]) < 2e-7, 'Texture seam lost its per-corner UV.');
  }
}
assert.equal(corner, index.length);
for(const level of [H.S1,H.S2]){
  const lod=levelIndex(level,H);
  assert.ok(lod.length < index.length);
  for(let i=0;i<lod.length;i++){
    const f=Math.floor(i/6), c=[0,1,2,0,2,3][i%6], r=lod[i];
    assert.equal(render.src[r],level.faces[f][c]);
    for(let j=0;j<2;j++)assert.ok(Math.abs(render.uv[2*r+j]-level.uvs[f][c][j])<2e-7,'Reduced mesh UV seam changed');
  }
  console.log('Moving detail:',lod.length/3,'triangles');
}
assert.ok(index.length / 3 < full.faces.length, 'Keep third-level samples local to the deformable area.');

const bySource = new Int32Array(S3.n).fill(-1);
for (let i = 0; i < S2.n; i++) bySource[i] = i;
const reference = applyRows(full, H.base2, new Float32Array(3 * full.n));
let localFace = 0, worstOutline = 0;
function edgeError(i, a, b) {
  const x = reference[3 * b] - reference[3 * a], y = reference[3 * b + 1] - reference[3 * a + 1], z = reference[3 * b + 2] - reference[3 * a + 2];
  const dx = reference[3 * i] - reference[3 * a], dy = reference[3 * i + 1] - reference[3 * a + 1], dz = reference[3 * i + 2] - reference[3 * a + 2];
  const t = Math.min(1, Math.max(0, (dx * x + dy * y + dz * z) / (x * x + y * y + z * z || 1)));
  return Math.hypot(dx - t * x, dy - t * y, dz - t * z);
}
for (let fi = 0; fi < S2.faces.length; fi++) {
  const f = S2.faces[fi], first = S3.faces[localFace], fine = first.length === 4 && first[1] >= S2.n;
  if (fine) {
    for (let k = 0; k < 4; k++, localFace++) {
      const gold = full.faces[4 * fi + k], reduced = S3.faces[localFace];
      for (let j = 0; j < 4; j++) {
        const old = bySource[reduced[j]]; assert.ok(old < 0 || old === gold[j]); bySource[reduced[j]] = gold[j];
        assert.deepEqual(S3.uvs[localFace][j], full.uvs[4 * fi + k][j]);
      }
    }
  } else if (first.length === 4) {
    assert.deepEqual(first, f);
    for (let k = 0; k < 4; k++) worstOutline = Math.max(worstOutline, edgeError(full.faces[4 * fi + k][1], f[k], f[(k + 1) % 4]));
    localFace++;
  } else {
    const center = first[2]; while (localFace < S3.faces.length && S3.faces[localFace].length === 3 && S3.faces[localFace][2] === center) localFace++;
  }
}
assert.equal(localFace, S3.faces.length);
assert.ok(worstOutline < .001, `Dropped edge sample deviates by ${(worstOutline*1000).toFixed(2)} mm from the original silhouette.`);
// Check every actual morph independently; subdivision is linear in these displacements.
for (const name of Object.keys(H.targets)) {
  const p0 = shape0(H, { [name]: 1 });
  const p1 = applyRows(H.S1, p0, new Float32Array(3 * H.n1));
  const p2 = applyRows(S2, p1, new Float32Array(3 * S2.n));
  const p3 = applyRows(S3, p2, new Float32Array(3 * S3.n));
  const gold = applyRows(full, p2, new Float32Array(3 * full.n));
  for (const i of H.wide3.list) {
    const ref = bySource[i]; assert.ok(ref >= 0, 'Missing fine vertex in deformable region.');
    for (let k = 0; k < 3; k++) assert.equal(p3[3 * i + k], gold[3 * ref + k], 'Morph ' + name + ' differs from full resolution.');
  }
}
const all = Array.from({ length: S3.n }, (_, i) => i), normals = new Float32Array(3 * S3.n);
accumulateNormals(S3.faces, null, H.base3, normals, all);
const partial = normals.slice(), vertex = H.tip[1], only = [vertex];
const incident = H.vf3.list.subarray(H.vf3.start[vertex], H.vf3.start[vertex + 1]);
const moved = H.base3.slice(), nextToTip = S3.faces[incident[0]].find(v => v !== vertex);
moved[3 * nextToTip + 1] += .002;
const fresh = new Float32Array(normals.length);
accumulateNormals(S3.faces, null, moved, fresh, all);
assert.notDeepEqual(fresh.subarray(3 * vertex, 3 * vertex + 3), normals.subarray(3 * vertex, 3 * vertex + 3));
const expected = normals.slice(); expected.set(fresh.subarray(3 * vertex, 3 * vertex + 3), 3 * vertex);
for (const selection of [incident, null]) {
  for (let i = 0; i < 3; i++) accumulateNormals(S3.faces, selection, moved, partial, only);
  assert.deepEqual(partial, expected, 'Local normal updates changed neighbouring normals or diverged from a full update.');
}
console.log(`PASS: closed oriented draw mesh, ${index.length / 3} triangles, ${render.src.length} render vertices; ${Object.keys(H.targets).length} morphs × ${H.wide3.list.length} fine vertices match uniform subdivision, UV islands and partial normals preserved, maximum skipped edge deviation ${(worstOutline * 1000).toFixed(3)} mm.`);
