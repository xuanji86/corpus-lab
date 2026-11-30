// Catmull-Clark stencils can refine positions, morphs and simulated displacements.
// Original vertices keep their indices. With a refinement mask, neighbouring faces
// share edge samples across resolutions and every retained vertex uses the full stencil.
export function catmullClark(nIn, faces, uvs, refineVerts, faceOffsets) {
  const edgeId = new Map(), edges = [];
  const key = (a, b) => a < b ? a * nIn + b : b * nIn + a;
  const vFaces = Array.from({ length: nIn }, () => []), vEdges = Array.from({ length: nIn }, () => []);
  const fine = refineVerts && faces.map(f => f.some(v => refineVerts[v]));
  const faceEdges = faces.map((f, fi) => f.map((a, k) => {
    vFaces[a].push(fi);
    const b = f[(k + 1) % f.length], kk = key(a, b); let e = edgeId.get(kk);
    if (e === undefined) { e = edges.length; edgeId.set(kk, e); edges.push({ a, b, f: [] }); vEdges[a].push(e); vEdges[b].push(e); }
    edges[e].f.push(fi); return e;
  }));
  const split = edges.map(e => !fine || e.f.some(fi => fine[fi]));
  let n = nIn;
  const center = Int32Array.from(faceEdges, face => !fine || face.some(e => split[e]) ? n++ : -1);
  const middle = Int32Array.from(split, yes => yes ? n++ : -1);
  const rowStart = new Uint32Array(n + 1), cols = [], weights = [], row = new Map();
  const add = (v, w) => row.set(v, (row.get(v) || 0) + w);
  const addFace = (fi, w) => { const f = faces[fi]; w /= f.length; for (const v of f) add(v, w); };
  function finish(vertex) {
    for (const [v, w] of row) { cols.push(v); weights.push(w); }
    rowStart[vertex + 1] = cols.length; row.clear();
  }
  for (let v = 0; v < nIn; v++) {
    const k = vFaces[v].length, ve = vEdges[v], boundary = ve.filter(e => edges[e].f.length === 1);
    if (!k) add(v, 1);
    else if (boundary.length) {
      add(v, 1 - .125 * boundary.length);
      for (const e of boundary) add(edges[e].a === v ? edges[e].b : edges[e].a, .125);
    } else {
      add(v, (k - 2) / k);
      for (const fi of vFaces[v]) addFace(fi, 1 / (k * k));
      for (const e of ve) add(edges[e].a === v ? edges[e].b : edges[e].a, 1 / (k * k));
    }
    finish(v);
  }
  for (let fi = 0; fi < faces.length; fi++) if (center[fi] >= 0) { addFace(fi, 1); finish(center[fi]); }
  for (let e = 0; e < edges.length; e++) if (middle[e] >= 0) {
    const { a, b, f } = edges[e];
    if (f.length === 2) { add(a, .25); add(b, .25); addFace(f[0], .25); addFace(f[1], .25); }
    else { add(a, .5); add(b, .5); }
    finish(middle[e]);
  }
  const outF = [], outUV = uvs ? [] : null;
  faces.forEach((f, fi) => {
    if (faceOffsets) faceOffsets[fi] = outF.length;
    const ci = center[fi], uv = uvs && uvs[fi], L = f.length;
    if (ci < 0) { outF.push(f); if (uv) outUV.push(uv); return; }
    const mid = faceEdges[fi].map(e => middle[e]);
    const avg = uv && [uv.reduce((s, q) => s + q[0], 0) / L, uv.reduce((s, q) => s + q[1], 0) / L];
    const midUV = uv && uv.map((q, k) => { const next = uv[(k + 1) % L]; return [(q[0] + next[0]) / 2, (q[1] + next[1]) / 2]; });
    for (let k = 0; k < L; k++) {
      const prev = (k + L - 1) % L, next = (k + 1) % L;
      if (!fine || fine[fi]) {
        outF.push([f[k], mid[k], ci, mid[prev]]);
        if (uv) outUV.push([uv[k], midUV[k], avg, midUV[prev]]);
      } else if (mid[k] >= 0) {
        outF.push([f[k], mid[k], ci], [mid[k], f[next], ci]);
        if (uv) outUV.push([uv[k], midUV[k], avg], [midUV[k], uv[next], avg]);
      } else {
        outF.push([f[k], f[next], ci]);
        if (uv) outUV.push([uv[k], uv[next], avg]);
      }
    }
  });
  if (faceOffsets) faceOffsets[faces.length] = outF.length;
  return { n, faces: outF, uvs: outUV, rowStart, col: Uint32Array.from(cols), w: Float32Array.from(weights) };
}

// out (stride s) = S * inp. Keep intermediate sums in registers, rounding once per sample.
export function applyRows(S, inp, out, s = 3, list) {
  const { rowStart, col, w } = S, total = list ? list.length : S.n;
  for (let q = 0; q < total; q++) {
    const i = list ? list[q] : q, from = rowStart[i], to = rowStart[i + 1];
    if (s === 3) {
      let x = 0, y = 0, z = 0;
      for (let k = from; k < to; k++) { const j = 3 * col[k], t = w[k]; x += inp[j] * t; y += inp[j + 1] * t; z += inp[j + 2] * t; }
      out[3 * i] = x; out[3 * i + 1] = y; out[3 * i + 2] = z;
    } else for (let c = 0; c < s; c++) {
      let sum = 0; for (let k = from; k < to; k++) sum += inp[s * col[k] + c] * w[k];
      out[s * i + c] = sum;
    }
  }
  return out;
}
