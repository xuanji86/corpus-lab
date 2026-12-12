// Catmull-Clark stencils can refine positions, morphs and simulated displacements.
// Original vertices keep their indices. With a refinement mask, neighbouring faces
// share edge samples across resolutions and every retained vertex uses the full stencil.
export function catmullClark(nIn, faces, uvs, refineVerts, faceOffsets) {
  const nF = faces.length;
  // Corners in face order; edges numbered by first appearance, found through a
  // per-vertex chain keyed on the lower endpoint.
  let corners = 0; for (let fi = 0; fi < nF; fi++) corners += faces[fi].length;
  const faceStart = new Uint32Array(nF + 1), cornerEdge = new Int32Array(corners), cornerVert = new Int32Array(corners);
  const head = new Int32Array(nIn).fill(-1), chain = new Int32Array(corners), ea = new Int32Array(corners), eb = new Int32Array(corners), lo = new Int32Array(corners), hi = new Int32Array(corners);
  const edgeFaces = new Uint32Array(corners), vFaceCount = new Uint32Array(nIn + 1);
  let nE = 0, c = 0;
  for (let fi = 0; fi < nF; fi++) {
    const f = faces[fi], L = f.length; faceStart[fi] = c;
    for (let k = 0; k < L; k++, c++) {
      const a = f[k], b = f[(k + 1) % L], x = a < b ? a : b, y = a < b ? b : a;
      vFaceCount[a + 1]++; cornerVert[c] = a;
      let e = head[x]; while (e >= 0 && hi[e] !== y) e = chain[e];
      if (e < 0) { e = nE++; ea[e] = a; eb[e] = b; lo[e] = x; hi[e] = y; chain[e] = head[x]; head[x] = e; }
      edgeFaces[e]++; cornerEdge[c] = e;
    }
  }
  faceStart[nF] = c;
  // edge -> incident faces, vertex -> incident faces, vertex -> edges (all in creation order)
  const efStart = new Uint32Array(nE + 1); for (let e = 0; e < nE; e++) efStart[e + 1] = efStart[e] + edgeFaces[e];
  const efList = new Uint32Array(efStart[nE]), efFill = efStart.slice(0, nE);
  for (let i = 0; i < nIn; i++) vFaceCount[i + 1] += vFaceCount[i];
  const vfStart = vFaceCount, vfList = new Uint32Array(vfStart[nIn]), vfFill = vfStart.slice(0, nIn);
  for (let fi = 0; fi < nF; fi++) {
    const f = faces[fi];
    for (let k = 0, q = faceStart[fi]; k < f.length; k++, q++) { efList[efFill[cornerEdge[q]]++] = fi; vfList[vfFill[f[k]]++] = fi; }
  }
  const veStart = new Uint32Array(nIn + 1);
  for (let e = 0; e < nE; e++) { veStart[ea[e] + 1]++; veStart[eb[e] + 1]++; }
  for (let i = 0; i < nIn; i++) veStart[i + 1] += veStart[i];
  const veList = new Uint32Array(veStart[nIn]), veFill = veStart.slice(0, nIn);
  for (let e = 0; e < nE; e++) { veList[veFill[ea[e]]++] = e; veList[veFill[eb[e]]++] = e; }

  let fine = null;
  if (refineVerts) { fine = new Uint8Array(nF); for (let fi = 0; fi < nF; fi++) fine[fi] = faces[fi].some(v => refineVerts[v]) ? 1 : 0; }
  const split = new Uint8Array(nE);
  for (let e = 0; e < nE; e++) {
    if (!fine) { split[e] = 1; continue; }
    for (let q = efStart[e]; q < efStart[e + 1]; q++) if (fine[efList[q]]) { split[e] = 1; break; }
  }
  let n = nIn;
  const center = new Int32Array(nF), middle = new Int32Array(nE);
  for (let fi = 0; fi < nF; fi++) {
    let yes = !fine;
    for (let q = faceStart[fi]; !yes && q < faceStart[fi + 1]; q++) yes = split[cornerEdge[q]] === 1;
    center[fi] = yes ? n++ : -1;
  }
  for (let e = 0; e < nE; e++) middle[e] = split[e] ? n++ : -1;

  // Rows accumulate in insertion order, summed in double precision and rounded once.
  const rowStart = new Uint32Array(n + 1), acc = new Float64Array(nIn), stamp = new Int32Array(nIn).fill(-1), touched = new Int32Array(nIn);
  let cap = 16 * n + 16, cols = new Uint32Array(cap), weights = new Float64Array(cap), used = 0, count = 0, row = 0;
  const add = (v, w) => { if (stamp[v] !== row) { stamp[v] = row; acc[v] = 0; touched[count++] = v; } acc[v] += w; };
  const addFace = (fi, w) => { const q0 = faceStart[fi], q1 = faceStart[fi + 1]; w /= q1 - q0; for (let q = q0; q < q1; q++) add(cornerVert[q], w); };
  const finish = vertex => {
    if (used + count > cap) {
      cap = 2 * (used + count);
      const c2 = new Uint32Array(cap), w2 = new Float64Array(cap); c2.set(cols.subarray(0, used)); w2.set(weights.subarray(0, used)); cols = c2; weights = w2;
    }
    for (let k = 0; k < count; k++) { const v = touched[k]; cols[used] = v; weights[used++] = acc[v]; }
    rowStart[vertex + 1] = used; count = 0; row++;
  };
  for (let v = 0; v < nIn; v++) {
    const k = vfStart[v + 1] - vfStart[v], e0 = veStart[v], e1 = veStart[v + 1];
    let boundary = 0;
    for (let q = e0; q < e1; q++) { const e = veList[q]; if (efStart[e + 1] - efStart[e] === 1) boundary++; }
    if (!k) add(v, 1);
    else if (boundary) {
      add(v, 1 - .125 * boundary);
      for (let q = e0; q < e1; q++) { const e = veList[q]; if (efStart[e + 1] - efStart[e] === 1) add(ea[e] === v ? eb[e] : ea[e], .125); }
    } else {
      add(v, (k - 2) / k);
      for (let q = vfStart[v]; q < vfStart[v + 1]; q++) addFace(vfList[q], 1 / (k * k));
      for (let q = e0; q < e1; q++) { const e = veList[q]; add(ea[e] === v ? eb[e] : ea[e], 1 / (k * k)); }
    }
    finish(v);
  }
  for (let fi = 0; fi < nF; fi++) if (center[fi] >= 0) { addFace(fi, 1); finish(center[fi]); }
  for (let e = 0; e < nE; e++) if (middle[e] >= 0) {
    const a = ea[e], b = eb[e], f0 = efStart[e];
    if (efStart[e + 1] - f0 === 2) { add(a, .25); add(b, .25); addFace(efList[f0], .25); addFace(efList[f0 + 1], .25); }
    else { add(a, .5); add(b, .5); }
    finish(middle[e]);
  }
  const outF = [], outUV = uvs ? [] : null;
  for (let fi = 0; fi < nF; fi++) {
    const f = faces[fi];
    if (faceOffsets) faceOffsets[fi] = outF.length;
    const ci = center[fi], uv = uvs && uvs[fi], L = f.length;
    if (ci < 0) { outF.push(f); if (uv) outUV.push(uv); continue; }
    const mid = new Array(L); for (let k = 0; k < L; k++) mid[k] = middle[cornerEdge[faceStart[fi] + k]];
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
  }
  if (faceOffsets) faceOffsets[nF] = outF.length;
  return { n, faces: outF, uvs: outUV, rowStart, col: cols.slice(0, used), w: new Float32Array(weights.subarray(0, used)) };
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

// Lower levels retain vertex numbers. Select the matching corner at each UV seam
// to keep the same live positions, normals and texture coordinates.
export function levelIndex({faces,uvs},{v3r:{start,list},render:{uv}}) {
  const index=new Uint32Array(6*faces.length);
  for(let i=0;i<faces.length;i++){
    const f=faces[i], o=6*i;
    for(let k=0;k<4;k++){
      const v=f[k], point=uvs[i][k];
      let j=start[v];
      while(j<start[v+1] && (Math.abs(uv[2*list[j]]-point[0])>2e-7 || Math.abs(uv[2*list[j]+1]-point[1])>2e-7)) j++;
      if(j===start[v+1]) throw Error('Missing UV corner on lower detail mesh. Check the subdivision mapping.');
      index[o+(k===3?5:k)]=list[j];
    }
    index[o+3]=index[o]; index[o+4]=index[o+2];
  }
  return index;
}
