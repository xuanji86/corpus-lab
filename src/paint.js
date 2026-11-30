// Nipple / areola relief and skin colouring helpers (procedural, independent of the mesh).
import { smooth, areolaRadius } from './human.js';
const TAU = Math.PI * 2;

export const NIPPLES = {
  protrude: { h: .0058, puff: .0008 },
  flat:     { h: .0016, puff: .0004 },
  puffy:    { h: .0038, puff: .0042 },
  inverted: { h: -.0026, puff: .0006 },
  long:     { h: .0105, puff: .0007, r: .85 },
};

export function rng(seed) { return () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
function hash3(x, y, z) { const s = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453; return s - Math.floor(s); }
export function vnoise(x, y, z) { // cheap smooth value noise
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z), xf = x - xi, yf = y - yi, zf = z - zi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf), w = zf * zf * (3 - 2 * zf);
  const L = (a, b, t) => a + (b - a) * t;
  const c = (i, j, k) => hash3(xi + i, yi + j, zi + k);
  return L(L(L(c(0, 0, 0), c(1, 0, 0), u), L(c(0, 1, 0), c(1, 1, 0), u), v), L(L(c(0, 0, 1), c(1, 0, 1), u), L(c(0, 1, 1), c(1, 1, 1), u), v), w);
}

export function hexRGB(hex) { const n = parseInt(hex.slice(1), 16); return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255].map(c => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4); }

export function nippleParams(p) {
  const N = NIPPLES[p.nipple] || NIPPLES.protrude;
  return { Ra: areolaRadius(p), Rn: (.0034 + .0034 * p.nippleSize) * (N.r || 1), h: N.h * (.75 + .5 * p.nippleSize), puff: N.puff * (.7 + .6 * p.areola), inverted: N.h < 0 };
}

export function nippleHeight(ndx, ndy, np, bumps) {
  const dn = Math.hypot(ndx, ndy), { Ra, Rn, h, puff } = np;
  if (dn > Ra * 1.3) return 0;
  let z = puff * (1 - smooth(Ra * .35, Ra * 1.08, dn));
  if (!np.inverted) {
    z += h * (1 - smooth(Rn * .72, Rn * 1.22, dn));
    z += .3 * Rn * Math.max(0, 1 - (dn / Rn) ** 2) * smooth(.001, .004, h);
    z += .0006 * Math.exp(-(((dn - Rn * 1.35) / (Rn * .35)) ** 2)); // soft base fold
  } else {
    z += h * (1 - smooth(0, Rn * 1.1, dn));
    z += .0009 * Math.exp(-(((dn - Rn * 1.25) / (Rn * .4)) ** 2));
  }
  for (const b of bumps) { const e = ((ndx - b[0]) ** 2 + (ndy - b[1]) ** 2) / (b[2] * b[2]); if (e < 9) z += b[3] * Math.exp(-e); }
  return z;
}

