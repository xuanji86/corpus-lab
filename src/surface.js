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
export function surfaceGrid(P, faces, isB, cell, box = null) {
  const tris = [], map = new Map(), bounds=box ? null : [];
  let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
  for (const f of faces) {
    if (isB && !f.every(isB)) continue;
    for (let k = 1; k + 1 < f.length; k++) {
      const a = 3 * f[0], b = 3 * f[k], c = 3 * f[k + 1];
      const lx = Math.min(P[a],P[b],P[c]), ly = Math.min(P[a+1],P[b+1],P[c+1]), lz = Math.min(P[a+2],P[b+2],P[c+2]);
      const hx = Math.max(P[a],P[b],P[c]), hy = Math.max(P[a+1],P[b+1],P[c+1]), hz = Math.max(P[a+2],P[b+2],P[c+2]);
      if (box && (hx < box[0] || lx > box[3] || hy < box[1] || ly > box[4] || hz < box[2] || lz > box[5])) continue;
      const u0 = P[b] - P[a], u1 = P[b + 1] - P[a + 1], u2 = P[b + 2] - P[a + 2], v0 = P[c] - P[a], v1 = P[c + 1] - P[a + 1], v2 = P[c + 2] - P[a + 2];
      const n0 = u1 * v2 - u2 * v1, n1 = u2 * v0 - u0 * v2, n2 = u0 * v1 - u1 * v0, l = Math.sqrt(n0*n0 + n1*n1 + n2*n2); if (l < 1e-14) continue;
      const id = tris.length / 12; tris.push(P[a], P[a + 1], P[a + 2], P[b], P[b + 1], P[b + 2], P[c], P[c + 1], P[c + 2], n0 / l, n1 / l, n2 / l);
      bounds?.push(lx,ly,lz,hx,hy,hz);
      x0 = Math.min(x0,lx); y0 = Math.min(y0,ly); z0 = Math.min(z0,lz);
      x1 = Math.max(x1,hx); y1 = Math.max(y1,hy); z1 = Math.max(z1,hz);
      for (let x = Math.floor(lx/cell); x <= Math.floor(hx/cell); x++) for (let y = Math.floor(ly/cell); y <= Math.floor(hy/cell); y++) for (let z = Math.floor(lz/cell); z <= Math.floor(hz/cell); z++) { const k = key(x, y, z); let l2 = map.get(k); if (!l2) map.set(k, l2 = []); l2.push(id); }
    }
  }
  return { cell, tris: Float64Array.from(tris), map, bounds:bounds && Float64Array.from(bounds), neighbours: new Map(), seen: new Uint32Array(tris.length / 12), stamp: 0, x0,y0,z0,x1,y1,z1 };
}
const Q = new Float64Array(3), NEAR = [];
// First exterior-to-interior crossing of the whole displacement. A fast point
// may be outside again at the end, or nearest to the back face of a thin fold.
// out: fraction along the segment, end distance to the entry plane, normal.
export function firstContact(grid, x, y, z, u, v, w, out) {
  const { cell, tris:T, map, seen } = grid, stamp = ++grid.stamp;
  const x0 = Math.floor(Math.min(x,u)/cell), x1 = Math.floor(Math.max(x,u)/cell);
  const y0 = Math.floor(Math.min(y,v)/cell), y1 = Math.floor(Math.max(y,v)/cell);
  const z0 = Math.floor(Math.min(z,w)/cell), z1 = Math.floor(Math.max(z,w)/cell);
  let first = 1;
  for (let i=x0;i<=x1;i++) for (let j=y0;j<=y1;j++) for (let k=z0;k<=z1;k++) {
    const ids = map.get(key(i,j,k));
    if (!ids) continue;
    for (const id of ids) {
      if (seen[id] === stamp) continue;
      seen[id] = stamp;
      const t=12*id, a=T[t+9], b=T[t+10], c=T[t+11];
      const from=a*(x-T[t])+b*(y-T[t+1])+c*(z-T[t+2]);
      if (from < .0001) continue; // skip the patch's own seam at rest
      const to=a*(u-T[t])+b*(v-T[t+1])+c*(w-T[t+2]);
      if (to >= 0) continue;
      const f=from/(from-to);
      if (f >= first) continue;
      const px=x+(u-x)*f, py=y+(v-y)*f, pz=z+(w-z)*f;
      closestOnTriangle(px,py,pz,T,t,Q);
      if ((px-Q[0])**2+(py-Q[1])**2+(pz-Q[2])**2 > 1e-14) continue;
      first=out[0]=f; out[1]=to; out[2]=a; out[3]=b; out[4]=c;
    }
  }
  return first < 1;
}
// edges: where the nearest point is an edge or a corner shared by several faces, the side is read against their summed
// normals (a point outside a concave crease is behind one of its faces' planes); else against the one face's.
export function nearestOn(grid, x, y, z, reach, out, edges = false) {
  // Most limb samples are well away from the opposite limb. Reject them before
  // looking up neighbouring cells, preserving the face order for tied contacts.
  if (x < grid.x0 - reach || x > grid.x1 + reach || y < grid.y0 - reach || y > grid.y1 + reach || z < grid.z0 - reach || z > grid.z1 + reach) return false;
  const { cell, tris, map, seen, neighbours, bounds } = grid, cx = Math.floor(x / cell), cy = Math.floor(y / cell), cz = Math.floor(z / cell);
  // Adjacent vertices and successive IK trials visit the same cells. A grid
  // is immutable, so collect each neighbourhood once, in the original order.
  const cellKey=key(cx,cy,cz);
  let ids=neighbours.get(cellKey);
  if (!ids) {
    ids=[];
    const stamp=++grid.stamp;
    for (let a=-1; a<=1; a++) for (let b=-1; b<=1; b++) for (let d=-1; d<=1; d++) {
      const list=map.get(key(cx+a,cy+b,cz+d)); if (!list) continue;
      for (let i=0; i<list.length; i++) {
        const id=list[i]; if (seen[id]===stamp) continue;
        seen[id]=stamp; ids.push(id);
      }
    }
    neighbours.set(cellKey,ids);
  }
  if (!ids.length) return false;
  let best = Infinity, t0 = -1, side = 0, q0 = 0, q1 = 0, q2 = 0;
  NEAR.length = 0;
  for (let i=0; i<ids.length; i++) {
    // Even one hand-sized cell can contain hundreds of finger faces.
    // Keep exact ties at edges. Sweeps using a clipped grid skip this cache.
    if (bounds) {
      const h=6*ids[i], dx=Math.max(0,bounds[h]-x,x-bounds[h+3]);
      const dy=Math.max(0,bounds[h+1]-y,y-bounds[h+4]), dz=Math.max(0,bounds[h+2]-z,z-bounds[h+5]);
      if (dx*dx+dy*dy+dz*dz>Math.min(best,reach*reach)*(1+1e-6)+1e-14) continue;
    }
    const t=12*ids[i]; closestOnTriangle(x, y, z, tris, t, Q);
    const dd = (x - Q[0]) ** 2 + (y - Q[1]) ** 2 + (z - Q[2]) ** 2;
    if (edges && dd <= best*(1+1e-6)+1e-14) NEAR.push(dd, t);
    if (dd < best) { best = dd; t0 = t; q0 = Q[0]; q1 = Q[1]; q2 = Q[2]; side = (x - Q[0]) * tris[t + 9] + (y - Q[1]) * tris[t + 10] + (z - Q[2]) * tris[t + 11]; }
  }
  if (!(best <= reach * reach)) return false;
  let n0 = tris[t0 + 9], n1 = tris[t0 + 10], n2 = tris[t0 + 11];
  if (edges) {
    n0 = n1 = n2 = 0;
    for (let k = 0; k < NEAR.length; k += 2) if (NEAR[k] <= best * (1 + 1e-6) + 1e-14) { const t = NEAR[k + 1]; n0 += tris[t + 9]; n1 += tris[t + 10]; n2 += tris[t + 11]; }
    const l = Math.sqrt(n0*n0+n1*n1+n2*n2) || 1; n0 /= l; n1 /= l; n2 /= l; side = (x - q0) * n0 + (y - q1) * n1 + (z - q2) * n2;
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
