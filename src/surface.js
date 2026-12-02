// The nearest point of a surface (triangles of any mesh level, metres), for contact: the checks measure how far skin
// passes through skin with it (tools/pose-metrics.mjs: intrusion), the page stops a moving arm short of the body with it
// (src/reach.js). A surface grid is built once over the faces of B and asked for many points.
//   surfaceGrid(P, faces, isB, cell)    B's faces (those whose every corner isB) in a grid of `cell` metres
//   nearestOn(grid, x, y, z, reach, out, edges)  out = [distance, side, nx, ny, nz] for B's nearest point within reach (side < 0:
//                                        behind B's face, inside it; n: that face's normal); false beyond reach
function closestOnTriangle(p0, p1, p2, T, t, out) { // Ericson, Real-Time Collision Detection 5.1.5; triangle t of T (12 floats)
  const a0 = T[t], a1 = T[t + 1], a2 = T[t + 2], ab0 = T[t + 3] - a0, ab1 = T[t + 4] - a1, ab2 = T[t + 5] - a2, ac0 = T[t + 6] - a0, ac1 = T[t + 7] - a1, ac2 = T[t + 8] - a2;
  const set = (s, u) => { out[0] = a0 + s * ab0 + u * ac0; out[1] = a1 + s * ab1 + u * ac1; out[2] = a2 + s * ab2 + u * ac2; };
  const ap0 = p0 - a0, ap1 = p1 - a1, ap2 = p2 - a2, d1 = ab0 * ap0 + ab1 * ap1 + ab2 * ap2, d2 = ac0 * ap0 + ac1 * ap1 + ac2 * ap2;
  if (d1 <= 0 && d2 <= 0) return set(0, 0);
  const bp0 = p0 - T[t + 3], bp1 = p1 - T[t + 4], bp2 = p2 - T[t + 5], d3 = ab0 * bp0 + ab1 * bp1 + ab2 * bp2, d4 = ac0 * bp0 + ac1 * bp1 + ac2 * bp2;
  if (d3 >= 0 && d4 <= d3) return set(1, 0);
  const vc = d1 * d4 - d3 * d2; if (vc <= 0 && d1 >= 0 && d3 <= 0) return set(d1 / (d1 - d3), 0);
  const cp0 = p0 - T[t + 6], cp1 = p1 - T[t + 7], cp2 = p2 - T[t + 8], d5 = ab0 * cp0 + ab1 * cp1 + ab2 * cp2, d6 = ac0 * cp0 + ac1 * cp1 + ac2 * cp2;
  if (d6 >= 0 && d5 <= d6) return set(0, 1);
  const vb = d5 * d2 - d1 * d6; if (vb <= 0 && d2 >= 0 && d6 <= 0) return set(0, d2 / (d2 - d6));
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { const w = (d4 - d3) / ((d4 - d3) + (d5 - d6)); out[0] = T[t + 3] + w * (T[t + 6] - T[t + 3]); out[1] = T[t + 4] + w * (T[t + 7] - T[t + 4]); out[2] = T[t + 5] + w * (T[t + 8] - T[t + 5]); return; }
  const den = 1 / (va + vb + vc); return set(vb * den, vc * den);
}
const key = (x, y, z) => ((x + 512) * 1024 + (y + 512)) * 1024 + (z + 512);
export function surfaceGrid(P, faces, isB, cell) {
  const tris = [], map = new Map();
  for (const f of faces) {
    if (!f.every(isB)) continue;
    for (let k = 1; k + 1 < f.length; k++) {
      const a = 3 * f[0], b = 3 * f[k], c = 3 * f[k + 1];
      const u0 = P[b] - P[a], u1 = P[b + 1] - P[a + 1], u2 = P[b + 2] - P[a + 2], v0 = P[c] - P[a], v1 = P[c + 1] - P[a + 1], v2 = P[c + 2] - P[a + 2];
      const n0 = u1 * v2 - u2 * v1, n1 = u2 * v0 - u0 * v2, n2 = u0 * v1 - u1 * v0, l = Math.hypot(n0, n1, n2); if (l < 1e-14) continue;
      const id = tris.length / 12; tris.push(P[a], P[a + 1], P[a + 2], P[b], P[b + 1], P[b + 2], P[c], P[c + 1], P[c + 2], n0 / l, n1 / l, n2 / l);
      const lo = [0, 1, 2].map(j => Math.floor(Math.min(P[a + j], P[b + j], P[c + j]) / cell)), hi = [0, 1, 2].map(j => Math.floor(Math.max(P[a + j], P[b + j], P[c + j]) / cell));
      for (let x = lo[0]; x <= hi[0]; x++) for (let y = lo[1]; y <= hi[1]; y++) for (let z = lo[2]; z <= hi[2]; z++) { const k = key(x, y, z); let l2 = map.get(k); if (!l2) map.set(k, l2 = []); l2.push(id); }
    }
  }
  return { cell, tris: Float64Array.from(tris), map, seen: new Uint32Array(tris.length / 12), stamp: 0 };
}
const Q = new Float64Array(3), NEAR = [];
// edges: where the nearest point is an edge or a corner shared by several faces, the side is read against their summed
// normals (a point outside a concave crease is behind one of its faces' planes); else against the one face's.
export function nearestOn(grid, x, y, z, reach, out, edges = false) {
  const { cell, tris, map, seen } = grid, cx = Math.floor(x / cell), cy = Math.floor(y / cell), cz = Math.floor(z / cell), stamp = ++grid.stamp;
  let best = Infinity, t0 = -1, side = 0, q0 = 0, q1 = 0, q2 = 0;
  NEAR.length = 0;
  for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let d = -1; d <= 1; d++) {
    const list = map.get(key(cx + a, cy + b, cz + d)); if (!list) continue;
    for (const id of list) {
      if (seen[id] === stamp) continue; seen[id] = stamp;
      const t = 12 * id; closestOnTriangle(x, y, z, tris, t, Q);
      const dd = (x - Q[0]) ** 2 + (y - Q[1]) ** 2 + (z - Q[2]) ** 2;
      if (edges) NEAR.push(dd, t);
      if (dd < best) { best = dd; t0 = t; q0 = Q[0]; q1 = Q[1]; q2 = Q[2]; side = (x - Q[0]) * tris[t + 9] + (y - Q[1]) * tris[t + 10] + (z - Q[2]) * tris[t + 11]; }
    }
  }
  if (!(best <= reach * reach)) return false;
  let n0 = tris[t0 + 9], n1 = tris[t0 + 10], n2 = tris[t0 + 11];
  if (edges) {
    n0 = n1 = n2 = 0;
    for (let k = 0; k < NEAR.length; k += 2) if (NEAR[k] <= best * (1 + 1e-6) + 1e-14) { const t = NEAR[k + 1]; n0 += tris[t + 9]; n1 += tris[t + 10]; n2 += tris[t + 11]; }
    const l = Math.hypot(n0, n1, n2) || 1; n0 /= l; n1 /= l; n2 /= l; side = (x - q0) * n0 + (y - q1) * n1 + (z - q2) * n2;
  }
  out[0] = Math.sqrt(best); out[1] = side; out[2] = n0; out[3] = n1; out[4] = n2;
  return true;
}
// For every vertex of A within `reach` of surface B: visit(i, distance, side, normal) (side < 0: inside B).
export function nearestOnSurface(P, faces, isA, isB, reach, visit) {
  const grid = surfaceGrid(P, faces, isB, reach), out = new Float64Array(5);
  for (let i = 0; i < P.length / 3; i++) {
    if (!isA(i) || !nearestOn(grid, P[3 * i], P[3 * i + 1], P[3 * i + 2], reach, out)) continue;
    visit(i, out[0], out[1], [out[2], out[3], out[4]]);
  }
}
