// Surface soft body on the coarse grid: Verlet + shape memory + PBD edges + volume.
// Simulated in world space so body motion produces inertia; rest shape lives in body space.
import { surfaceGrid, firstContact } from './surface.js';
import { seatHeight } from './legs.js';

const VERTICAL = new Float64Array(3);

export class Soft {
  constructor(g, softness) {
    // g: { n, restN, restS, base, baseN, mob, side, size, edges [a, b, stiffness, ...], tris {1, -1}, origin {1, -1} }
    this.g = g; const { n, mob } = g;
    this.restL = new Float32Array(3 * n); this.restW = new Float32Array(3 * n);
    this.pos = new Float32Array(3 * n); this.prev = new Float32Array(3 * n);
    this.local = new Float32Array(3 * n); this.disp = new Float32Array(3 * n);
    this.grad = new Float32Array(3 * n);
    this.creep = new Float32Array(3 * n); this.restT = new Float32Array(3 * n); // slow viscous set (body space) and the target it shifts
    // soft neighbour coupling: smooths local dents, leaves the whole-breast swing to shape matching
    const part = new Uint8Array(n), ne = g.edges.length / 3;
    this.ea = new Uint32Array(ne); this.eb = new Uint32Array(ne); this.es = new Float32Array(ne); this.ka = new Float64Array(ne); this.kb = new Float64Array(ne);
    for (let e = 0; e < ne; e++) { const a = g.edges[3 * e], b = g.edges[3 * e + 1]; this.ea[e] = a; this.eb[e] = b; this.es[e] = g.edges[3 * e + 2]; part[a] = part[b] = 1; }
    this.tris = { 1: Uint32Array.from(g.tris[1]), [-1]: Uint32Array.from(g.tris[-1]) };
    this.vset = { 1: Uint32Array.from(new Set(g.tris[1])), [-1]: Uint32Array.from(new Set(g.tris[-1])) };
    for (const s of [1, -1]) for (const v of this.vset[s]) part[v] = 1;
    const act = [], sta = [];
    for (let i = 0; i < n; i++) if (part[i]) (mob[i] > 0 ? act : sta).push(i);
    this.active = Uint32Array.from(act); this.statics = Uint32Array.from(sta);
    this.k = new Float32Array(n); this.rate = new Float32Array(n); this.give = new Float32Array(n); this.depth = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const o = 3*i, x = g.restN[o] - g.base[o], y = g.restN[o+1] - g.base[o+1], z = g.restN[o+2] - g.base[o+2];
      this.depth[i] = Math.sqrt(x*x + y*y + z*z);
    }
    this.planes = new Float64Array(4 * act.length);
    this.contactsBody = []; this.hit = new Float64Array(5);
    // Between the elastic skin and its muscle anchors, a shear layer follows
    // the surface with a short lag. It is distinct from the much slower set.
    this.deep = new Float32Array(3*n); this.shear = new Float32Array(n);
    // Keep the same solver fields when switching support or body regions.
    // Allocate seat heights only on first contact with a stool.
    this.transfer = g.muscle ? new Float32Array(n) : null;
    this.seat = null;
    this.load = [0,0];
    this.damping = new Float64Array(n);
    this.hang = new Float64Array(n);
    for (const i of act) this.shear[i] = .09 * mob[i] * this.depth[i] / (.014 + this.depth[i]);
    // A vertex carries its share of surface area times the depth of tissue below it.
    const area = new Float32Array(n), P = g.restN;
    for (const faces of Object.values(this.tris)) {
      for (let q = 0; q < faces.length; q += 3) {
        const a = faces[q], b = faces[q + 1], c = faces[q + 2];
        const ux = P[3 * b] - P[3 * a], uy = P[3 * b + 1] - P[3 * a + 1], uz = P[3 * b + 2] - P[3 * a + 2];
        const vx = P[3 * c] - P[3 * a], vy = P[3 * c + 1] - P[3 * a + 1], vz = P[3 * c + 2] - P[3 * a + 2];
        const share = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 6;
        area[a] += share; area[b] += share; area[c] += share;
      }
    }
    this.mass = new Float32Array(n);
    for (const i of act) this.mass[i] = mob[i] * (this.depth[i] + .002) * area[i];
    // the areola and nipple are denser than the fat around them: they go where the breast goes but keep their shape
    this.lists = { 1: this.active.filter(i => g.side[i] === 1), [-1]: this.active.filter(i => g.side[i] === -1) }; this.knot = null;
    if (g.areola) { this.knot = {}; for (const sd of [1, -1]) { const t = 3 * g.tip[sd], R = g.restN;
      this.knot[sd] = this.lists[sd].filter(i => Math.hypot(R[3 * i] - R[t], R[3 * i + 1] - R[t + 1], R[3 * i + 2] - R[t + 2]) < g.areola); } }
    // Under a hand the nipple and areola stay one firm piece: carried and tilted, barely stretched (step).
    // nac[side]: the areola and a rim around it, weight 1 within NAC_CORE radii fading out by NAC_RIM.
    this.nac = null; this.nacW = null; // nacW: the same weight per vertex
    if (g.areola) { this.nac = {}; this.nacW = new Float32Array(n); for (const sd of [1, -1]) { const t = 3 * g.tip[sd], R = g.restN, list = [], w = [];
      for (const i of this.lists[sd]) { const d = Math.hypot(R[3 * i] - R[t], R[3 * i + 1] - R[t + 1], R[3 * i + 2] - R[t + 2]); if (d < NAC_RIM * g.areola) { list.push(i); w.push(this.nacW[i] = 1 - smoothstep(NAC_CORE * g.areola, NAC_RIM * g.areola, d)); } }
      this.nac[sd] = { list: Uint32Array.from(list), w: Float32Array.from(w) }; } }
    this.grip = new Float32Array(n);
    this.pressureMobility = new Float32Array(n);
    // skin between each point and where it is fixed to the chest (shortest way over the surface): what there is to stretch
    this.span = new Float32Array(n).fill(1e9); for (const i of this.statics) this.span[i] = 0;
    { const R = g.restN, len = Float32Array.from(this.ea, (a, e) => { const b = this.eb[e]; return Math.hypot(R[3 * a] - R[3 * b], R[3 * a + 1] - R[3 * b + 1], R[3 * a + 2] - R[3 * b + 2]); }), S = this.span;
      // A stored sum can round up, so the test may keep rewriting equal values. A pass
      // that changes no stored value repeats forever: stop there, with the same result.
      for (let pass = 0, changed = true; changed && pass < 200; pass++) { changed = false; for (let e = 0; e < ne; e++) { const a = this.ea[e], b = this.eb[e], l = len[e]; if (S[a] + l < S[b]) { const old = S[b]; S[b] = S[a] + l; if (S[b] !== old) changed = true; } else if (S[b] + l < S[a]) { const old = S[a]; S[a] = S[b] + l; if (S[a] !== old) changed = true; } } } }
    this.kS = [1, 1];
    this.origin = g.origin;
    this.pins = null; this.pusher = null; this.squeeze = null; this.awake = 2; this.speed = 0;
    this.sup = [-1, -1];
    this.setSoftness(softness);
    this.setSupport(1, 1, true);
  }
  // Static-deflection law. Tissue that gravity deflects by `give` rings at w^2 = g / give, so one number per
  // vertex sets how far it travels, how slowly it swings and how far a hand can move it. give grows with the
  // depth of tissue over the chest wall (thin tissue is held by the ribs), with softness, and with how lax
  // the envelope is (g.lax: a hanging, empty-topped breast is a loose sack; a full round one is taut).
  setSoftness(s) {
    this.softness = s;
    this.dampingStep = 0;
    const { n, mob, side } = this.g, lax = this.g.lax ?? .5, per = GIVE[0] + GIVE[1] * s + GIVE[2] * lax;
    const zeta = (.34 - .14 * s) * (1 - .5 * lax); // taut and firm: one overshoot; lax and soft: keeps swinging
    for (let i = 0; i < n; i++) {
      const m = mob[i], give = Math.max(1e-4, this.depth[i] * per), kA = Math.min(KMAX, 9.8 / give * (side[i] > 0 ? 1.04 : .96)); // no two are quite alike
      this.give[i] = give; this.k[i] = kA + (KMAX - kA) * (1 - m) ** 2; this.rate[i] = 2 * zeta * Math.sqrt(this.k[i]);
    }
    // neighbours shear past each other as easily as the tissue under them moves
    for (let e = 0; e < this.ea.length; e++) {
      const a = this.ea[e], b = this.eb[e], w = mob[a] + mob[b];
      const shear = Math.fround(Math.max(.3, Math.min(1, (this.k[a] + this.k[b]) / (2 * KSHEAR))));
      const k = w ? this.es[e] * shear / w : 0;
      this.ka[e] = k*mob[a]; this.kb[e] = k*mob[b];
    }
    this.lax = lax; this.matchA = .6 - .25 * lax; this.matchB = .15 + .2 * lax; // a lax breast moves less as one piece
    // g.match [alpha, beta]: broad tissue on a bone (the buttocks and thighs) barely moves as one piece:
    // a stronger match would carry a press into a shift of the whole region
    if (this.g.match) [this.matchA, this.matchB] = this.g.match;
  }
  // how far skin at vertex i can be drawn from rest before it is taut
  reach(i) { return Math.min(.09, .012 + .6 * this.give[i]); }
  // A hand closes on the skin at world point (x, y, z), nearest vertex `at`, taking as much as there is to
  // take: a pinch of skin on a small breast, a handful of a full one.
  take(x, y, z, at) {
    this.endSqueeze();
    const P = this.pos, side = this.g.side, q = Math.min(1.3, Math.max(.6, (.015 + .6 * this.depth[at]) / .036)), pins = []; let fs = 0, rs = 0;
    for (const i of this.active) { const o = 3 * i, d2 = (P[o] - x) ** 2 + (P[o + 1] - y) ** 2 + (P[o + 2] - z) ** 2; if (d2 >= .17 ** 2 || side[i] !== side[at]) continue;
      const f = Math.exp(-d2 / (.032 * q) ** 2); fs += f; rs += f * this.reach(i);
      pins.push({ i, x0: P[o], y0: P[o + 1], z0: P[o + 2], x: P[o], y: P[o + 1], z: P[o + 2], d2, f, w: 0, out: Math.min(1, this.depth[i] / Math.max(1e-6, this.depth[at])) }); }
    this.pins = pins; this.hand = { q, reach: fs > 0 ? rs / fs : this.reach(at), far: (.03 * q + 1.5 * this.depth[at]) ** 2 };
  }
  // ...and has moved (dx, dy, dz) since. Returns how near to taut the skin is, 0..1.
  draw(dx, dy, dz, pins=this.pins, alreadyLimited=false) {
    const { q, reach, far } = this.hand, L = Math.hypot(dx, dy, dz);
    // skin runs out of slack: a lax breast lifts a long way before it is taut and gives little more when drawn down
    const lim = reach * (1 + .5 * this.lax * dy / (L || 1)), s = L && !alreadyLimited ? lim * Math.tanh(L / lim) / L : 1, Lc = L * s;
    // What comes with the hand is set by how far out from the ribs tissue lies (out), not by how near the
    // fingers it is: everything hanging out as far as the handful follows it, skin lying on the chest stays,
    // and what is between shears in proportion. Kept wider than the pull, so skin never folds over its neighbour.
    // No point goes further than the skin between it and the chest can stretch (STRETCH of its span).
    const sf = far + (.9 * Lc) ** 2, sw = (.022 * q) ** 2 + (.45 * Lc) ** 2, cap = STRETCH / Math.max(1e-6, Lc), span = this.span;
    for (const p of pins) { const f = Math.min(p.out * Math.exp(-p.d2 / sf), cap * span[p.i]); p.w = .5 * Math.exp(-p.d2 / sw) + .1 * f; p.x = p.x0 + dx * s * f; p.y = p.y0 + dy * s * f; p.z = p.z0 + dz * s * f; }
    return this.hand.taut = Math.min(1, L / (.6 * lim)); // also kept for readers (body reflex, sound)
  }
  // Find the hand contacts on the live, same-side surface in world coordinates.
  beginSqueeze(point, normal, tangent, at, wholeHand = false, tipRadius = 0) {
    this.endSqueeze();
    const side = this.g.side[at], P = this.pos, faces = this.tris[side];
    let n = unit(normal.x, normal.y, normal.z);
    if (!n || !faces) return false;
    const hand = wholeHand ? handSurface(this, side, point, n) : null;
    if (hand) { point = hand.center; n = hand.normal; }
    const dot = tangent.x*n.x + tangent.y*n.y + tangent.z*n.z;
    const hint = unit(tangent.x-dot*n.x, tangent.y-dot*n.y, tangent.z-dot*n.z);
    if (!hint) return false;
    const span = tipRadius || (hand?.span ?? Math.min(.040, .020 + .30 * this.depth[at]));
    const fit = t => {
      if (tipRadius) {
        const pads=[-1,1].map((sign,j)=>{
          const r=j?.008:.009, flank=sign*tipRadius;
          let vertex=at,best=Infinity;
          for(const v of this.lists[side]) {
            const o=3*v,d=(P[o]-point.x-flank*t.x)**2+(P[o+1]-point.y-flank*t.y)**2+(P[o+2]-point.z-flank*t.z)**2;
            if(d<best){vertex=v;best=d;}
          }
          const opening=sign*(tipRadius+r+.007);
          return {role:j?'index':'thumb',vertex,r,sign,back:r,ax:-sign*t.x,ay:-sign*t.y,az:-sign*t.z,
            x0:point.x+opening*t.x+.004*n.x,y0:point.y+opening*t.y+.004*n.y,z0:point.z+opening*t.z+.004*n.z};
        });
        return {pads,gap:2*(tipRadius+.007),t};
      }
      if (hand) return fitHand(hand, t);
      const pads = [null, null], best = [Infinity, Infinity];
      for (let q = 0; q < faces.length; q += 3) {
        const a = 3*faces[q], b = 3*faces[q+1], c = 3*faces[q+2];
        const ux = P[b]-P[a], uy = P[b+1]-P[a+1], uz = P[b+2]-P[a+2];
        const vx = P[c]-P[a], vy = P[c+1]-P[a+1], vz = P[c+2]-P[a+2];
        const face = unit(uy*vz-uz*vy, uz*vx-ux*vz, ux*vy-uy*vx);
        if (!face) continue;
        const facing = face.x*n.x + face.y*n.y + face.z*n.z;
        const lateral = face.x*t.x + face.y*t.y + face.z*t.z;
        for (let k = q; k < q+3; k++) {
          const v = faces[k], o = 3*v;
          if (this.g.side[v] !== side || this.g.mob[v] < .08) continue;
          const x = P[o]-point.x, y = P[o+1]-point.y, z = P[o+2]-point.z;
          const along = x*t.x + y*t.y + z*t.z, sign = Math.sign(along), j = sign > 0 ? 1 : 0;
          // A pad approaches a curved flank from the side. A steep flank can be one
          // fingertip away along the skin while projecting only a few millimetres on the tangent.
          if (Math.abs(along) < .2*span || facing < -.25 || .76*facing + sign*.65*lateral < .12) continue;
          const depth = x*n.x + y*n.y + z*n.z;
          const across2 = Math.max(0, x*x+y*y+z*z - along*along - depth*depth);
          let score = (Math.hypot(along,depth)-span)**2 + 2*across2 + .16*depth*depth;
          if (score > (.9*span)**2) continue;
          // A fingertip takes the skin beside the firm nipple and areola rather than pressing onto them.
          if (this.nacW) score += (.9*span*Math.max(0, 2*this.nacW[v]-1))**2;
          if (score >= best[j]) continue;
          const r = j ? .010 : .012;
          best[j] = score;
          pads[j] = { role: j ? 'index' : 'thumb', vertex: v, r, x0: P[o]+r*face.x, y0: P[o+1]+r*face.y, z0: P[o+2]+r*face.z,
            ax: -face.x, ay: -face.y, az: -face.z, back: r, sign };
        }
      }
      if (!pads[0] || !pads[1]) return null;
      const [left, right] = pads;
      const gap = (right.x0-left.x0)*t.x + (right.y0-left.y0)*t.y + (right.z0-left.z0)*t.z - left.r - right.r;
      return gap >= .006 ? {pads, gap, t} : null;
    };
    let grasp = fit(hint);
    if (!grasp) {
      // Near the rim the original jaw axis may run into the fixed chest. Roll the
      // hand up to 30 degrees to find two exposed contact patches on the mobile tissue.
      const bx = n.y*hint.z-n.z*hint.y, by = n.z*hint.x-n.x*hint.z, bz = n.x*hint.y-n.y*hint.x;
      for (const sine of [.5, -.5]) {
        const cosine = Math.sqrt(1-sine*sine);
        grasp = fit({x:cosine*hint.x+sine*bx, y:cosine*hint.y+sine*by, z:cosine*hint.z+sine*bz});
        if (grasp) break;
      }
    }
    if (!grasp) return false;
    const {pads, gap, t} = grasp;

    const pins = [], pressure = Float32Array.from(this.g.mob);
    for (const i of this.lists[side]) {
      const o = 3*i, x = P[o]-point.x, y = P[o+1]-point.y, z = P[o+2]-point.z;
      // Tissue displaced here expands most easily in the free space between the pads.
      pressure[i] *= this.g.bulge ? nearby(x*x + y*y + z*z, this.g.bulge) : 1 + (hand ? 2 : 12) * Math.exp(-(x*x + y*y + z*z)/(.8*span)**2);
      let nearest;
      for (const pad of pads) {
        const a = 3*pad.vertex, d2 = (P[o]-P[a])**2 + (P[o+1]-P[a+1])**2 + (P[o+2]-P[a+2])**2;
        if (d2 > (2.0*pad.r)**2) continue;
        const f = Math.exp(-d2/(1.1*pad.r)**2);
        const pin = { i, f, x0: P[o], y0: P[o+1], z0: P[o+2], pad, w: 0 };
        if (!hand) pins.push(pin);
        else if (!nearest || f > nearest.f) nearest = pin;
      }
      if (nearest) pins.push(nearest);
    }
    const support = Math.sqrt(this.kS[side > 0 ? 0 : 1]);
    const anchor = hand?.anchor ?? at;
    const reach = (tipRadius ? Math.min(STRETCH*this.span[anchor],.03+this.depth[anchor]*(1+this.lax)) : this.reach(anchor))/support;
    let carry;
    if(tipRadius) {
      this.take(point.x,point.y,point.z,at);
      carry=this.pins;
    }
    // The firm nipple and areola under this grip (step): no further out than the nearest fingertip, so skin is
    // left between them to gather. gloved: what the glove surface pushes vertex by vertex (not that piece).
    let nac = null, gloved = this.active;
    if (this.nac) {
      const { list } = this.nac[side], k = 3 * this.g.tip[side], R = P;
      let near = Infinity, across = 1; for (const pad of pads) { const o = 3 * pad.vertex; near = Math.min(near, Math.hypot(R[o] - R[k], R[o + 1] - R[k + 1], R[o + 2] - R[k + 2])); across *= (R[o] - R[k]) * t.x + (R[o + 1] - R[k + 1]) * t.y + (R[o + 2] - R[k + 2]) * t.z; }
      // two fingertips closing across the nipple leave the skin between them and it free to gather
      const rim = !tipRadius && !hand && across < 0 ? Math.min(NAC_RIM * this.g.areola, near) : NAC_RIM * this.g.areola, core = Math.min(NAC_CORE * this.g.areola, .8 * rim);
      const w = Float32Array.from(list, i => 1 - smoothstep(core, rim, Math.hypot(R[3 * i] - R[k], R[3 * i + 1] - R[k + 1], R[3 * i + 2] - R[k + 2])));
      nac = { list, w, core, rim };
      const whole = new Set(list.filter((i, j) => w[j] === 1)); gloved = this.active.filter(i => !whole.has(i));
    }
    this.squeeze = { nac, gloved, contacts: pads, normal: n, tangent: t, bitangent: grasp.up ?? {x:n.y*t.z-n.z*t.y, y:n.z*t.x-n.x*t.z, z:n.x*t.y-n.y*t.x}, center: point, wholeHand, pressure, side, pins, carry,
      travel: tipRadius ? .007 : hand ? Math.min(.018, .24*gap, .55*reach) : Math.min(.40*gap, .50*this.reach(at))/support,
      indent: tipRadius ? 0 : Math.min(.008, .22*this.depth[anchor])/support, reach };
    this.pusher = null;
    this.pins = carry ? [...carry,...pins] : pins;
    this.squeezeTo(0, 0, 0, 0);
    return true;
  }
  squeezeTo(dx, dy, dz, amount) {
    const s = this.squeeze;
    if (!s) return;
    const strength = Math.max(0, Math.min(1, amount)), d = Math.hypot(dx,dy,dz);
    const drag = d ? s.reach*Math.tanh(d/s.reach)/d : 1;
    s.amount = strength;
    if(s.carry){dx*=strength;dy*=strength;dz*=strength;}
    for (const p of s.contacts) {
      const inward = -p.sign*s.travel*strength, depth = s.indent*strength;
      p.x = p.x0 + dx*drag + inward*s.tangent.x + depth*p.ax;
      p.y = p.y0 + dy*drag + inward*s.tangent.y + depth*p.ay;
      p.z = p.z0 + dz*drag + inward*s.tangent.z + depth*p.az;
      if (p.role === 'palm') {
        const lift = Math.min(.014, .34*s.reach)*strength;
        p.x += lift*s.bitangent.x; p.y += lift*s.bitangent.y; p.z += lift*s.bitangent.z;
      }
    }
    if (s.wholeHand) {
      // As neighboring fingers curl, their soft pads meet rather than passing through each other.
      for (let j = 1; j < s.contacts.length; j++) for (let k = 0; k < j; k++) {
        const a = s.contacts[k], b = s.contacts[j], x=b.x-a.x, y=b.y-a.y, z=b.z-a.z;
        const d = Math.hypot(x,y,z), overlap = a.r+b.r+.0003-d;
        if (overlap <= 0) continue;
        const f = overlap/d, wb = b.role === 'palm' ? 0 : .5, wa = 1-wb;
        a.x -= wa*f*x; a.y -= wa*f*y; a.z -= wa*f*z;
        b.x += wb*f*x; b.y += wb*f*y; b.z += wb*f*z;
      }
    }
    for (const p of s.contacts) { p.commandX=p.x; p.commandY=p.y; p.commandZ=p.z; }
    // Static friction in each pad's footprint carries the same piece of skin during a drag.
    for (const p of s.pins) {
      p.x = p.x0 + p.pad.x-p.pad.x0; p.y = p.y0 + p.pad.y-p.pad.y0; p.z = p.z0 + p.pad.z-p.pad.z0;
      p.w = .58 * strength * p.f;
    }
    if(s.carry) this.carryFromPads(s);
    this.wake(.5);
  }
  carryFromPads(s) {
    const [a,b]=s.contacts,strength=s.amount*Math.min(a.friction??1,b.friction??1);
    this.draw((a.x-a.x0+b.x-b.x0)*.5,(a.y-a.y0+b.y-b.y0)*.5,(a.z-a.z0+b.z-b.z0)*.5,s.carry,true);
    for(const pin of s.carry) pin.w*=strength;
  }
  setHandPose(solvedPads, contact) {
    const s=this.squeeze;
    if (!s) return;
    s.surfaceContact=contact;
    if (!solvedPads) return;
    for (let i=0;i<s.contacts.length;i++) {
      const pad=s.contacts[i], actual=solvedPads[i];
      // Off-target tangential motion or lifting away loses traction. A pad
      // pressing farther into deformable tissue still carries the contact patch.
      const dx=actual.x-pad.commandX,dy=actual.y-pad.commandY,dz=actual.z-pad.commandZ;
      const inward=Math.max(0,dx*pad.ax+dy*pad.ay+dz*pad.az);
      const miss2=Math.max(0,dx*dx+dy*dy+dz*dz-inward*inward);
      pad.friction=Math.max(0,1-miss2/(2*pad.r)**2);
      pad.x=actual.x; pad.y=actual.y; pad.z=actual.z;
    }
    for (const p of s.pins) {
      p.x=p.x0+(p.pad.x-p.pad.x0); p.y=p.y0+(p.pad.y-p.pad.y0); p.z=p.z0+(p.pad.z-p.pad.z0);
      p.w=.58*s.amount*p.f*p.pad.friction;
    }
    if(s.carry) this.carryFromPads(s);
  }
  endSqueeze() {
    if (!this.squeeze) return;
    this.pins = null;
    this.squeeze = null; this.wake();
  }
  // support per side: 1 = in the bra, 0 = natural
  setSupport(sR, sL, init) {
    if (!init && Math.abs(sR - this.sup[0]) < 1e-4 && Math.abs(sL - this.sup[1]) < 1e-4) return false;
    this.dampingStep = 0;
    this.sup[0] = sR; this.sup[1] = sL; const hold = HOLD[0] + HOLD[1] * (this.g.lax ?? .5); this.kS[0] = 1 + hold * sR; this.kS[1] = 1 + hold * sL; // cups carry part of the load, most of it for a lax breast
    const { restN, restS, side, n } = this.g, R = this.restL;
    for (let i = 0; i < n; i++) {
      const s = side[i] > 0 ? sR : sL, o = 3 * i;
      R[o] = restS[o] + (restN[o] - restS[o]) * (1 - s);
      R[o + 1] = restS[o + 1] + (restN[o + 1] - restS[o + 1]) * (1 - s);
      R[o + 2] = restS[o + 2] + (restN[o + 2] - restS[o + 2]) * (1 - s);
    }
    this.restVolume = { 1: this.volume(1, R, this.origin[1]), [-1]: this.volume(-1, R, this.origin[-1]) };
    // everything that is not simulated simply follows the rest shape
    const L = this.local, D = this.disp;
    for (let i = 0; i < n; i++) if (!(this.g.mob[i] > 0)) { const o = 3 * i; L[o] = R[o]; L[o + 1] = R[o + 1]; L[o + 2] = R[o + 2]; D[o] = D[o + 1] = D[o + 2] = 0; }
    if (init) {
      this.local.set(R); this.disp.fill(0);
    }
    this.awake = Math.max(this.awake, 1.5);
    return true;
  }
  place(M) { // teleport to rest
    this.endSqueeze();
    this.toWorld(M); this.pos.set(this.restW); this.prev.set(this.restW);
    this.local.set(this.restL); this.disp.fill(0); this.creep.fill(0); this.deep.fill(0);
  }
  toWorld(M) {
    const e = M.elements, R = this.restL, W = this.restW;
    const run = list => { for (let q = 0; q < list.length; q++) { const o = 3 * list[q], x = R[o], y = R[o + 1], z = R[o + 2];
      W[o] = e[0] * x + e[4] * y + e[8] * z + e[12]; W[o + 1] = e[1] * x + e[5] * y + e[9] * z + e[13]; W[o + 2] = e[2] * x + e[6] * y + e[10] * z + e[14]; } };
    run(this.active); run(this.statics);
  }
  wake(t = 2.5) { this.awake = Math.max(this.awake, t); }
  // The body stands turned by roll (rad, about its z: human.js withStance) from the pose its rest shape hangs in:
  // the part of gravity across it (null: none).
  setLean(roll) { this.lean = roll ? Float64Array.of(-9.8 * Math.sin(roll), 9.8 * (1 - Math.cos(roll)), 0) : null; if (roll) this.wake(); }
  // The authored rest already contains gravity. Express world down in the
  // current body frame and subtract the direction it had in that rest.
  setGravity(M, restRoll = 0) {
    const m = M.elements, x = 9.8 * (Math.sin(restRoll) - m[1]), y = 9.8 * (Math.cos(restRoll) - m[5]), z = -9.8 * m[9];
    if (x*x + y*y + z*z < 1e-12) {
      if (this.lean) { this.lean = null; this.wake(1); }
      return;
    }
    const g = this.lean ??= new Float64Array(3);
    if (Math.abs(x-g[0]) + Math.abs(y-g[1]) + Math.abs(z-g[2]) > 1e-5) this.wake(1);
    g[0] = x; g[1] = y; g[2] = z;
  }
  integrate(dt,M,handPinch) {
    // Viscoelastic tissue: a held deformation partly sets in (creep) and recovers slowly after release.
    // The elastic target is the rest shape shifted by a share of that set.
    const R0 = this.restW, T = this.restT, C = this.creep, m = M.elements, SET = .35;
    const act = this.active, sta = this.statics; // read by index: Safari's engine runs for-of over a typed array slowly
    for (let q = 0; q < sta.length; q++) { const o = 3 * sta[q]; T[o] = R0[o]; T[o + 1] = R0[o + 1]; T[o + 2] = R0[o + 2]; }
    // The rest shape hangs as gravity pulls along the body's -y. A body standing turned (setLean) hangs each vertex
    // further by the rest of gravity, as far as its own spring lets it (lean: body frame, m/s²); a worn cup holds it.
    const G = this.lean ?? VERTICAL, deep = this.deep, D = this.disp, shear = this.shear;
    const kS=this.kS, side=this.g.side, load=this.load, muscle=this.g.muscle, k=this.k;
    // Damping, the muscle response to stance and gravity compliance are
    // shared over all fixed steps until the support or softness changes.
    const damping=this.damping, hangs=this.hang;
    if (dt!==this.dampingStep || load[0]!==this.lastLeft || load[1]!==this.lastRight) {
      for (let q=0;q<act.length;q++) {
        const i=act[q], s=side[i]>0 ? 0 : 1;
        const hold=kS[s]+(muscle ? .6*muscle[i]*load[s] : 0);
        damping[i]=Math.exp(-dt*this.rate[i]*Math.sqrt(hold));
        hangs[i]=Math.max(0,1-this.sup[s])/(k[i]*kS[s]);
        // A thick layer takes longer to follow the surface. Active muscle
        // under load shortens this delay, even when held at a fixed angle.
        if (muscle) this.transfer[i]=1-Math.exp(-dt*Math.sqrt(hold)/(.035+Math.min(.05,this.depth[i])));
      }
      this.dampingStep=dt; this.lastLeft=load[0]; this.lastRight=load[1];
    }
    // The gravity vector is common to the whole patch, including a supine
    // body. Keep the transform out of the per-vertex integration loop.
    const gx=m[0]*G[0]+m[4]*G[1]+m[8]*G[2];
    const gy=m[1]*G[0]+m[5]*G[1]+m[9]*G[2];
    const gz=m[2]*G[0]+m[6]*G[1]+m[10]*G[2];
    for (let q = 0; q < act.length; q++) { const i = act[q], o = 3 * i, s = this.g.side[i] > 0 ? 0 : 1, hold = this.kS[s], hang = hangs[i];
      // Only tissue acquires a viscous set. The cup spring pulls towards the
      // original supported pose; its parallel stiffness divides the equilibrium offset.
      // A supported surface shares more shear with the underlying layer.
      const w = shear[i] * hold * hold;
      const x = SET*C[o] + w*(deep[o]-D[o]), y = SET*C[o+1] + w*(deep[o+1]-D[o+1]), z = SET*C[o+2] + w*(deep[o+2]-D[o+2]);
      T[o] = R0[o] + (m[0] * x + m[4] * y + m[8] * z) / hold;
      T[o + 1] = R0[o + 1] + (m[1] * x + m[5] * y + m[9] * z) / hold;
      T[o + 2] = R0[o + 2] + (m[2] * x + m[6] * y + m[10] * z) / hold;
      T[o] += hang*gx; T[o+1] += hang*gy; T[o+2] += hang*gz;
    }
    if (this.body?.support==='sit') {
      const H=this.body, seat=this.seat??=new Float64Array(this.g.n);
      // Carry the load through the depth of the layer. A flat support stops
      // the surface, while the adjacent flesh settles and redistributes
      // volume. A thigh lifted clear of the cushion carries no seat load.
      for (let q=0;q<act.length;q++) {
        const i=act[q], o=3*i;
        const h=seat[i]=seatHeight(H,this.restL[o],this.restL[o+2]);
        if (!muscle || h===H.floorY) continue;
        const depth=this.depth[i], gap=Math.max(0,R0[o+1]-h);
        if (gap<depth) T[o+1]-=.22*depth*(1-gap/depth)**2;
      }
    }
    const P = this.pos, Q = this.prev, W = T;
    for (let q = 0; q < sta.length; q++) { const o = 3 * sta[q]; P[o] = Q[o] = W[o]; P[o + 1] = Q[o + 1] = W[o + 1]; P[o + 2] = Q[o + 2] = W[o + 2]; }
    const dt2 = dt * dt, give = this.give;
    const heldDamping=handPinch?Math.exp(-52*dt):1;
    let vmax = 0;
    for (let q = 0; q < act.length; q++) {
      const i = act[q], o = 3 * i, s = side[i] > 0 ? 0 : 1;
      const hold = kS[s] + (muscle ? .6 * muscle[i] * this.load[s] : 0);
      const damp = damping[i] * (handPinch && side[i]===this.squeeze.side ? heldDamping : 1);
      // skin is a J-curve: slack at first, then taut. Past its reach the pull back climbs steeply.
      const ex = P[o] - W[o], ey = P[o + 1] - W[o + 1], ez = P[o + 2] - W[o + 2], lim = .012 + .6 * give[i];
      const kk = Math.min(.5, k[i] * hold * dt2 * (1 + (ex * ex + ey * ey + ez * ez) / (lim * lim)));
      for (let c = 0; c < 3; c++) {
        const x = P[o + c], v = (x - Q[o + c]) * damp;
        Q[o + c] = x; P[o + c] = x + v + (W[o + c] - x) * kk;
        const av = Math.abs(v); if (av > vmax) vmax = av;
      }
    }
    this.speed = vmax / dt;
  }
  step(dt, M) {
    if (this.awake <= 0) return false;
    this.awake -= dt;
    this.toWorld(M);
    this.squeeze?.surfaceContact?.prepareTissue(this,M);
    const handPinch=this.squeeze?.surfaceContact && !this.squeeze.wholeHand;
    this.integrate(dt,M,handPinch);
    const P=this.pos, W=this.restT, mob=this.g.mob;
    const origins = {}; const e = M.elements;
    for (const s of [1, -1]) { const [x, y, z] = this.origin[s]; origins[s] = [e[0] * x + e[4] * y + e[8] * z + e[12], e[1] * x + e[5] * y + e[9] * z + e[13], e[2] * x + e[6] * y + e[10] * z + e[14]]; }
    const grip = this.grip; if (this.gripped) { grip.fill(0); this.gripped = false; }
    let tilted = 0, drop = null;
    if (this.pins?.length && (!this.squeeze || this.squeeze.carry)) { // how far the hand has carried its handful off the line it hangs on (drawing it straight down only tightens it)
      let ws = 0, ux = 0, uy = 0, uz = 0, gx = 0, gy = 0, gz = 0;
      for (const p of this.pins) { grip[p.i] = Math.min(1, 2 * p.w); ws += p.w; ux += p.w * (p.x - p.x0); uy += p.w * (p.y - p.y0); uz += p.w * (p.z - p.z0); gx += p.w * p.x0; gy += p.w * p.y0; gz += p.w * p.z0; }
      this.gripped = true; tilted = this.g.side[this.pins[0].i];
      if (ws > 0) { const O = origins[tilted], off = Math.hypot(ux, Math.max(0, uy), uz) / ws, arm = Math.hypot(gx / ws - O[0], gy / ws - O[1], gz / ws - O[2]);
        const ax = (gx + ux) / ws - O[0], ay = (gy + uy) / ws - O[1], az = (gz + uz) / ws - O[2]; // the line of pull: chest to fingers
        drop = { k: SAG * off / Math.hypot(arm, off), O, ax, ay, az, inv: 1 / (ax * ax + ay * ay + az * az + 1e-9) }; }
    }
    const { ea, eb, ka, kb } = this;
    this.contactPlanes(e);
    const blocked = this.bodyContacts(e);
    for (let it = 0; it < 4; it++) {
      for (let q = 0; q < ea.length; q++) {
        const e2 = it & 1 ? ea.length - 1 - q : q, a = ea[e2], b = eb[e2], wa = ka[e2], wb = kb[e2];
        // match the displacement of neighbours (linear, so compression never buckles)
        const i = 3 * a, j = 3 * b;
        const dx = (P[j] - W[j]) - (P[i] - W[i]), dy = (P[j + 1] - W[j + 1]) - (P[i + 1] - W[i + 1]), dz = (P[j + 2] - W[j + 2]) - (P[i + 2] - W[i + 2]);
        P[i] += wa * dx; P[i + 1] += wa * dy; P[i + 2] += wa * dz;
        P[j] -= wb * dx; P[j + 1] -= wb * dy; P[j + 2] -= wb * dz;
      }
      if (it === 3) {
        for (const sd of [1, -1]) {
          this.shapeMatch(this.lists[sd], sd, this.matchA, this.matchB, sd === tilted ? drop : null);
          if (this.knot) this.shapeMatch(this.knot[sd], 2 * sd, .7, 0, null);
        }
      }
      const free = this.pusher || this.squeeze || blocked ? this.pressureMobility : mob;
      if (free !== mob) free.set(this.squeeze?.pressure ?? mob);
      if (this.pusher && this.g.bulge) { const { x, y, z } = this.pusher; for (const i of this.active) { const o = 3 * i; free[i] *= nearby((P[o] - x) ** 2 + (P[o + 1] - y) ** 2 + (P[o + 2] - z) ** 2, this.g.bulge); } }
      if (this.pins) for (const p of this.pins) {
        const o = 3 * p.i, w = p.w * mob[p.i];
        P[o] += (p.x - P[o]) * w; P[o + 1] += (p.y - P[o + 1]) * w; P[o + 2] += (p.z - P[o + 2]) * w;
      }
      this.contacts(e, free);
      // The opposing pads already recover volume with a per-finger limit
      // below. Applying their amplified pressure weights to the cells as
      // well can fold the narrow strip between the pads during a drag.
      if (it === 2 && !handPinch && (this.pusher || this.squeeze)) this.localPressure(e,free);
      let error = 0;
      for (const sd of [1, -1]) error = Math.max(error,this.solveVolume(sd, origins[sd], this.restVolume[sd], it === 3 ? 1 : .6, free));
      if (it === 3) {
        this.contacts(e, free);
        // At high acceleration the muscle and floor can clip a large pressure
        // correction. Reproject up to twice, only for a substantial residual.
        if (!this.pusher && !this.pins && !this.squeeze) {
          for (let pass=0; pass<2 && error>2e-6; pass++) {
            error=0;
            for (const sd of [1,-1]) error=Math.max(error,this.solveVolume(sd,origins[sd],this.restVolume[sd],1,free));
            this.contacts(e,free);
          }
        }
        // Under two closed pads a large pressure step can cross a finger and
        // reverse on the next frame. Recover the volume in bounded increments;
        // recalculate free tissue after every contact, including at the rim.
        if(handPinch){
          const side=this.squeeze.side;
          for(let pass=0;pass<12;pass++){
            free.set(this.squeeze.pressure);this.contacts(e,free);
            const remaining=this.solveVolume(side,origins[side],this.restVolume[side],1,free);
            this.contacts(e,free);if(remaining<.0000004)break;
          }
        }
        // Six simultaneous contacts leave less free surface, especially on thin supported tissue.
        if (this.squeeze?.wholeHand) {
          const side = this.squeeze.side;
          this.solveVolume(side, origins[side], this.restVolume[side], 1, free);
          this.contacts(e, free);
        }
      }
    }
    // Held by a hand, the nipple and areola take the shape the pads, pins and pressure left them as one firm
    // piece (moved and turned, not stretched). The glove lying on part of it presses the whole piece in (by
    // the deepest push it would make there); the pads, the chest wall and the midline then keep their room.
    if (this.squeeze?.nac) {
      const { list, w } = this.squeeze.nac, n = this.squeeze.normal, F = this.grad, glove = this.squeeze.surfaceContact; // grad: free scratch here
      this.shapeMatch(list, 4 * this.squeeze.side, NAC_FIRM, 0, null, w);
      const pressGlove = () => {
        if (!glove) return;
        for (const i of list) { const o = 3 * i; F[o] = P[o]; F[o + 1] = P[o + 1]; F[o + 2] = P[o + 2]; }
        glove.project(F, list, null, 0);
        let press = 0;
        for (let j = 0; j < list.length; j++) { const o = 3 * list[j]; if (w[j] === 1) press = Math.min(press, (F[o] - P[o]) * n.x + (F[o + 1] - P[o + 1]) * n.y + (F[o + 2] - P[o + 2]) * n.z); }
        for (let j = 0; j < list.length; j++) { const o = 3 * list[j], k = press * w[j]; P[o] += k * n.x; P[o + 1] += k * n.y; P[o + 2] += k * n.z; }
      };
      pressGlove();
      // The chest wall and the midline move it as one too: by the smallest shift that gives every vertex of it
      // the room they would give it one by one (Dykstra's projections onto those half-spaces). That shift
      // changes smoothly as the tissue does; taking the largest single push instead lets the piece hop between
      // two vertices step after step. The fingertips then keep their room one by one.
      // lazy: 50 sweeps (check-areola reads the same at 200; 20 is short in the medial pulls); a small exact QP if a grip needs more
      for (const i of list) { const o = 3 * i; F[o] = P[o]; F[o + 1] = P[o + 1]; F[o + 2] = P[o + 2]; }
      this.contacts(e, this.pressureMobility, false, false);
      let tx = 0, ty = 0, tz = 0; const Q = new Float64Array(3 * list.length);
      for (let sweep = 0; sweep < 50; sweep++) for (let j = 0; j < list.length; j++) {
        if (w[j] < 1) continue;
        const o = 3 * list[j], x = P[o] - F[o], y = P[o + 1] - F[o + 1], z = P[o + 2] - F[o + 2], l = Math.hypot(x, y, z);
        if (l < 1e-7) continue;
        const q = 3 * j, yx = tx + Q[q], yy = ty + Q[q + 1], yz = tz + Q[q + 2], short = Math.max(0, l - (yx * x + yy * y + yz * z) / l);
        tx = yx + short * x / l; ty = yy + short * y / l; tz = yz + short * z / l; Q[q] = yx - tx; Q[q + 1] = yy - ty; Q[q + 2] = yz - tz;
      }
      if (tx || ty || tz) {
        for (let j = 0; j < list.length; j++) { const o = 3 * list[j], k = w[j]; P[o] = F[o] + k * tx; P[o + 1] = F[o + 1] + k * ty; P[o + 2] = F[o + 2] + k * tz; }
        this.contacts(e, this.pressureMobility, false);
      }
      // what that moved of the tissue's volume comes back over the free surface (a few rounds: under a cup
      // the contacts take part of it back each time); the piece rises on it as one
      // lazy: 4 rounds; a covered D pinch keeps 0.5% short (the hand-surface gate is 1%), more rounds or a
      // volume-aware piece match if that ever matters
      const free = this.pressureMobility, sd = this.squeeze.side;
      for (let pass = 0, rounds = this.squeeze.wholeHand ? 1 : 4; pass < rounds; pass++) {
        if (pass) this.contacts(e, free);
        free.set(this.squeeze.pressure); this.contacts(e, free);
        const remaining = this.solveVolume(sd, origins[sd], this.restVolume[sd], 1, free);
        if (remaining < .0000004) break;
      }
      this.shapeMatch(list, 4 * sd, NAC_FIRM, 0, null, w);
      this.contacts(e, free);
    }
    this.remember(dt,e);
    return true;
  }
  remember(dt,e) {
    const act=this.active, G=this.lean??VERTICAL, P=this.pos, D=this.disp, C=this.creep, deep=this.deep;
    // back to body space for rendering
    const inv = this.inv || (this.inv = new Float64Array(16));
    invertRigid(e, inv);
    const L = this.local, R = this.restL;
    for (let q = 0; q < act.length; q++) {
      const o = 3 * act[q], x = P[o], y = P[o + 1], z = P[o + 2];
      L[o] = inv[0] * x + inv[4] * y + inv[8] * z + inv[12]; L[o + 1] = inv[1] * x + inv[5] * y + inv[9] * z + inv[13]; L[o + 2] = inv[2] * x + inv[6] * y + inv[10] * z + inv[14];
      D[o] = L[o] - R[o]; D[o + 1] = L[o + 1] - R[o + 1]; D[o + 2] = L[o + 2] - R[o + 2];
    }
    const set = 1 - Math.exp(-dt / 1.2), transfer = 1 - Math.exp(-dt / .055); let cmax = 0;
    // (a steady lean is not a held deformation: what it moves each vertex on its own spring sets nothing)
    // (under a lean the set settles at a steady value, not at zero: there it keeps running while the set still moves)
    let moved = 0;
    for (let q = 0; q < act.length; q++) {
      const i=act[q], o=3*i, hang=this.hang[i], follow=this.transfer ? this.transfer[i] : transfer;
      for (let c = 0; c < 3; c++) {
        const j = o + c;
        deep[j] += (D[j] - deep[j]) * follow;
        const step = (D[j] - G[c]*hang - C[j]) * set;
        C[j] += step; const a = Math.abs(C[j]); if (a > cmax) cmax = a; if (Math.abs(step) > moved) moved = Math.abs(step);
      }
    }
    if (this.lean || this.body?.support ? moved > .0003 * set : cmax > .0003) this.awake = Math.max(this.awake, .3); // a steady loaded surface has a nonzero set
    if (this.pins || this.pusher || this.speed > .004) this.awake = Math.max(this.awake, .6);
  }
  // Müller-style shape matching over a set of particles (a whole breast, or its areola): the best rotation
  // (+ beta of affine stretch) of the rest shape pulls every particle, so a local pull moves the whole
  // set instead of folding the surface over itself. key: which remembered rotation to refine.
  // drop: tissue hangs. At rest its weight is already in the shape; once a hand has carried the breast off the
  // line it hangs on, the skin above the line of pull is taut and whatever lies under it, held neither by
  // the ribs nor by the fingers, pools downward by a share (drop.k) of its give.
  // weight (optional, per entry of L): a share of alpha, for a set that fades into the tissue around it.
  shapeMatch(L, key, alpha, beta, drop, weight = null) {
    const P = this.pos, W = this.restT, mob = this.g.mob, mass = this.mass;
    if (L.length < 4) return;
    let m = 0, cx = 0, cy = 0, cz = 0, rx = 0, ry = 0, rz = 0;
    for (let j = 0; j < L.length; j++) { const i = L[j], w = mass[i], o = 3 * i; m += w; cx += w * P[o]; cy += w * P[o + 1]; cz += w * P[o + 2]; rx += w * W[o]; ry += w * W[o + 1]; rz += w * W[o + 2]; }
    if (m === 0) return;
    cx /= m; cy /= m; cz /= m; rx /= m; ry /= m; rz /= m;
    // Typed sums and scalars: Safari's engine gives up optimizing this loop when it fills plain arrays (it then
    // runs some twenty times slower, half of a step).
    const A = MATCH_A.fill(0), Q = MATCH_Q.fill(0);
    for (let j = 0; j < L.length; j++) {
      const i = L[j], w = mass[i], o = 3 * i, px = w * (P[o] - cx), py = w * (P[o + 1] - cy), pz = w * (P[o + 2] - cz);
      const qx = W[o] - rx, qy = W[o + 1] - ry, qz = W[o + 2] - rz, wx = w * qx, wy = w * qy, wz = w * qz;
      A[0] += px * qx; A[1] += px * qy; A[2] += px * qz; A[3] += py * qx; A[4] += py * qy; A[5] += py * qz; A[6] += pz * qx; A[7] += pz * qy; A[8] += pz * qz;
      if (!beta) continue;
      Q[0] += wx * qx; Q[1] += wx * qy; Q[2] += wx * qz; Q[3] += wy * qx; Q[4] += wy * qy; Q[5] += wy * qz; Q[6] += wz * qx; Q[7] += wz * qy; Q[8] += wz * qz;
    }
    const R = extractRotation(A, (this.smQ ??= {})[key] ??= [0, 0, 0, 1]);
    const Lin = beta > 0 ? mat3mul(A, mat3inv(Q)) : R; // affine share keeps some squash and stretch
    const G = R.map((v, k) => v * (1 - beta) + Lin[k] * beta);
    const give = this.give, grip = this.grip;
    for (let j = 0; j < L.length; j++) {
      const i = L[j], o = 3 * i, q0 = W[o] - rx, q1 = W[o + 1] - ry, q2 = W[o + 2] - rz, k = alpha * mob[i] * (weight ? weight[j] : 1);
      P[o] += (cx + G[0] * q0 + G[1] * q1 + G[2] * q2 - P[o]) * k;
      let gy = cy + G[3] * q0 + G[4] * q1 + G[5] * q2;
      if (drop) { const O = drop.O, t = Math.min(1, Math.max(0, ((P[o] - O[0]) * drop.ax + (P[o + 1] - O[1]) * drop.ay + (P[o + 2] - O[2]) * drop.az) * drop.inv));
        const under = Math.min(1, Math.max(0, .5 + (O[1] + t * drop.ay - P[o + 1]) / .04)); gy -= drop.k * under * give[i] * mob[i] * (1 - grip[i]); }
      P[o + 1] += (gy - P[o + 1]) * k;
      P[o + 2] += (cz + G[6] * q0 + G[7] * q1 + G[8] * q2 - P[o + 2]) * k;
    }
  }
  // Transform the muscle planes once per fixed step, shared by all projections.
  // A loaded patch must retain at least 15% of the tissue over its base.
  contactPlanes(e) {
    const { base: B, baseN: N } = this.g, A = this.planes, W = this.restW, act = this.active;
    for (let q = 0; q < act.length; q++) {
      const o = 3*act[q], r = 4*q, bx = B[o], by = B[o+1], bz = B[o+2], nx = N[o], ny = N[o+1], nz = N[o+2];
      const wx = e[0]*bx + e[4]*by + e[8]*bz + e[12], wy = e[1]*bx + e[5]*by + e[9]*bz + e[13], wz = e[2]*bx + e[6]*by + e[10]*bz + e[14];
      const mx = A[r] = e[0]*nx + e[4]*ny + e[8]*nz, my = A[r+1] = e[1]*nx + e[5]*ny + e[9]*nz, mz = A[r+2] = e[2]*nx + e[6]*ny + e[10]*nz;
      const rest = (W[o] - wx)*mx + (W[o+1] - wy)*my + (W[o+2] - wz)*mz;
      A[r+3] = wx*mx + wy*my + wz*mz + (rest > 0 ? .15*rest : rest);
    }
  }
  // Project the swept segments into columns. An empty gap between thigh and
  // trunk should not bring an entire torso into the moving collision grid.
  sweptFaces(P, faces, R, path, n, b, reuse) {
    const cell=.024, [x0,y0,z0,x1,y1,z1]=b;
    const nx=Math.ceil((x1-x0)/cell), ny=Math.ceil((y1-y0)/cell);
    if (!this.columns || this.columns.length<2*nx*ny) this.columns=new Float64Array(2*nx*ny);
    const bounds=this.columns, count=nx*ny;
    if (!reuse) { bounds.fill(Infinity,0,count); bounds.fill(-Infinity,count,2*count); }
    for(let k=0;k<n;k+=4) {
      const o=path[k],x=R[o],y=R[o+1],z=R[o+2],u=path[k+1],v=path[k+2],w=path[k+3];
      const i0=Math.floor((Math.min(x,u)-x0-1e-7)/cell), i1=Math.floor((Math.max(x,u)-x0+1e-7)/cell);
      const j0=Math.floor((Math.min(y,v)-y0-1e-7)/cell), j1=Math.floor((Math.max(y,v)-y0+1e-7)/cell);
      for(let i=i0;i<=i1;i++)for(let j=j0;j<=j1;j++){
        const q=i*ny+j;
        if (reuse) {
          if (Math.min(z,w)<bounds[q] || Math.max(z,w)>bounds[q+count]) return this.sweptFaces(P,faces,R,path,n,b,false);
        } else {
          bounds[q]=Math.min(bounds[q],Math.min(z,w)-.004);
          bounds[q+count]=Math.max(bounds[q+count],Math.max(z,w)+.004);
        }
      }
    }
    if (reuse) return null;
    const kept=this.candidateFaces??=[];kept.length=0;
    outer: for(let q=0;q<faces.length;q++){
      const f=faces[q];
      if (f.length>4) { kept.push(f); continue; }
      const a=3*f[0],b=3*f[1],c=3*f[2],d=3*f[f.length-1];
      const ly=Math.min(P[a+1],P[b+1],P[c+1],P[d+1]),hy=Math.max(P[a+1],P[b+1],P[c+1],P[d+1]);
      if(ly>y1||hy<y0)continue;
      const lx=Math.min(P[a],P[b],P[c],P[d]),hx=Math.max(P[a],P[b],P[c],P[d]);
      if(lx>x1||hx<x0)continue;
      const lz=Math.min(P[a+2],P[b+2],P[c+2],P[d+2]),hz=Math.max(P[a+2],P[b+2],P[c+2],P[d+2]);
      if(lz>z1||hz<z0)continue;
      const i0=Math.max(0,Math.floor((lx-x0)/cell)), i1=Math.min(nx-1,Math.floor((hx-x0)/cell));
      const j0=Math.max(0,Math.floor((ly-y0)/cell)), j1=Math.min(ny-1,Math.floor((hy-y0)/cell));
      for(let i=i0;i<=i1;i++)for(let j=j0;j<=j1;j++){
        const t=i*ny+j;if (lz<=bounds[t+count]+1e-7 && hz>=bounds[t]-1e-7){kept.push(f);continue outer}
      }
    }
    return kept;
  }
  // Once per substep find contacts against the rest of the posed body. Exclude
  // this patch and require a crossing from its own outside: a point can be
  // behind the far bank of a fold even in the original skin.
  // The live leg or arm cage is updated in place. Rebuild only cells in
  // the swept bounds, and only when the tissue actually travels far enough.
  bodyContacts(e) {
    const H = this.body, out = this.contactsBody;
    out.length = 0;
    if (!H) return false;
    const P = this.pos, R = this.restL, W = this.restW, hit = this.hit, active = this.active;
    const live = this.liveCage, path = this.path ??= new Float64Array(4*active.length);
    let n=0, x0=Infinity,y0=Infinity,z0=Infinity,x1=-Infinity,y1=-Infinity,z1=-Infinity;
    for (let j = 0; j < active.length; j++) {
      const o = 3*active[j], x = P[o]-W[o], y = P[o+1]-W[o+1], z = P[o+2]-W[o+2];
      if (x*x+y*y+z*z < .006**2) continue;
      const u=R[o]+e[0]*x+e[1]*y+e[2]*z, v=R[o+1]+e[4]*x+e[5]*y+e[6]*z, w=R[o+2]+e[8]*x+e[9]*y+e[10]*z;
      path[n++]=o; path[n++]=u; path[n++]=v; path[n++]=w;
      if (live) {
        x0=Math.min(x0,u,R[o]); y0=Math.min(y0,v,R[o+1]); z0=Math.min(z0,w,R[o+2]);
        x1=Math.max(x1,u,R[o]); y1=Math.max(y1,v,R[o+1]); z1=Math.max(z1,w,R[o+2]);
      }
    }
    if (!n) return H.support;
    const faces = this.rigidFaces ??= H.legRig().faces.filter(f => f.every(i => !this.g.mob[i]));
    let grid;
    if (live) {
      // A held target often needs several fixed solver steps per draw.
      // Retain a one-cell margin as the predicted paths change between them.
      const b=this.liveBounds;
      const reuse = live===this.cage && this.liveRevision!=null && this.revision===this.liveRevision &&
          x0>b[0]+1e-7 && y0>b[1]+1e-7 && z0>b[2]+1e-7 && x1<b[3]-1e-7 && y1<b[4]-1e-7 && z1<b[5]-1e-7;
      if (!reuse) {
        this.cage=live; this.revision=this.liveRevision;
        this.liveBounds=[x0-.024,y0-.024,z0-.024,x1+.024,y1+.024,z1+.024];
      }
      const near=this.sweptFaces(live,faces,R,path,n,this.liveBounds,reuse);
      if (near) this.liveGrid=surfaceGrid(live,near,null,.024,this.liveBounds);
      grid=this.liveGrid;
    } else grid=this.obstacle ??= surfaceGrid(H.base0,faces,null,.024);
    for (let j=0;j<n;j+=4) {
      const o=path[j];
      if (!firstContact(grid,R[o],R[o+1],R[o+2],path[j+1],path[j+2],path[j+3],hit)) continue;
      const a = hit[2], b = hit[3], c = hit[4];
      const nx = e[0]*a + e[4]*b + e[8]*c, ny = e[1]*a + e[5]*b + e[9]*c, nz = e[2]*a + e[6]*b + e[10]*c;
      out.push(o,nx,ny,nz,nx*P[o]+ny*P[o+1]+nz*P[o+2]-hit[1]+.0005);
    }
    return out.length || H.support;
  }
  // the muscle planes and the midline
  // glove: false leaves the glove surface out; fingers: false the fingertip pads.
  contacts(e, free, glove = true, fingers = true) {
    const P = this.pos, A = this.planes, side = this.g.side;
    const H=this.body, floor=H?.support ? H.floorY : -Infinity, seat=H?.support==='sit';
    const surfaceContact=this.squeeze?.surfaceContact;
    if (surfaceContact && glove) surfaceContact.project(P,this.squeeze.gloved,null,0,free);
    const pads = fingers ? this.squeeze?.contacts : null, count = this.pusher ? 1 : pads?.length ?? 0;
    const xX = e[0], xY = e[1], xZ = e[2], ox = e[12], oy = e[13], oz = e[14], act = this.active;
    for (let q = 0; q < act.length; q++) {
      const i = act[q], o = 3*i, r = 4*q, mx = A[r], my = A[r+1], mz = A[r+2];
      const d = P[o]*mx + P[o+1]*my + P[o+2]*mz - A[r+3];
      if (d < 0) { P[o] -= d * mx; P[o + 1] -= d * my; P[o + 2] -= d * mz; }
      for (let j = 0; j < count; j++) {
        if (pads && side[i] !== this.squeeze.side) break;
        const { x, y, z, r, ax, ay, az, back } = this.pusher ?? pads[j];
        const dx = P[o] - x, dy = P[o + 1] - y, dz = P[o + 2] - z;
        const t = dx * ax + dy * ay + dz * az, dist2 = dx * dx + dy * dy + dz * dz;
        if (pads && dist2 > r*r) {
          // A vertex just outside the pad cannot accept an entire pressure
          // correction. Fade its compliance across the edge of the pad.
          const band=.16*r;
          if (dist2 < (r+band)**2) free[i]*=(Math.sqrt(dist2)-r)/band;
          continue;
        }
        const radial2 = dist2 - t * t;
        if (radial2 < r * r && t > -back) {
          const along = Math.sqrt(r * r - radial2) - t;
          if (along >= -.00001) free[i] = 0; // pressure must expand the free surface
          if (along > 0) {
            // Slide around the rounded tip. Recover the approach side for a fast pointer.
            const radial = t > 0 || (pads && dist2 > 1e-14);
            const scale = radial ? r / Math.sqrt(dist2) - 1 : 0;
            let sx = radial ? dx * scale : along * ax;
            let sy = radial ? dy * scale : along * ay;
            let sz = radial ? dz * scale : along * az;
            const clearance = Math.max(0, d);
            if (clearance + sx * mx + sy * my + sz * mz < 0) {
              // At both contacts the point slides to the circle where fingertip meets chest wall.
              const dot = dx * mx + dy * my + dz * mz, plane = dot - clearance;
              const tx = dx - dot * mx, ty = dy - dot * my, tz = dz - dot * mz;
              const tangent2 = tx * tx + ty * ty + tz * tz;
              const slide = Math.sqrt(Math.max(0, r * r - plane * plane) / Math.max(1e-16, tangent2)) - 1;
              sx = slide * tx - clearance * mx; sy = slide * ty - clearance * my; sz = slide * tz - clearance * mz;
            }
            P[o] += sx; P[o + 1] += sy; P[o + 2] += sz;
          }
        }
      }
      const m = side[i] * ((P[o] - ox) * xX + (P[o + 1] - oy) * xY + (P[o + 2] - oz) * xZ) - .003;
      if (m < 0 && side[i] * this.restL[o] > .008) { const f = -m * side[i]; P[o] += f * xX; P[o + 1] += f * xY; P[o + 2] += f * xZ; }
      const plane=seat ? this.seat[i] : floor;
      if (P[o+1] < plane) { P[o+1] = plane; free[i] = 0; }
    }
    const walls = this.contactsBody;
    for (let j = 0; j < walls.length; j += 5) {
      const o = walls[j], x = walls[j+1], y = walls[j+2], z = walls[j+3], d = walls[j+4] - x*P[o] - y*P[o+1] - z*P[o+2];
      if (d > 0) { P[o] += x*d; P[o+1] += y*d; P[o+2] += z*d; free[o/3] = 0; }
    }
  }
  // A surface triangle and a point in the deeper layer form a tetrahedron.
  // Recover part of its lost volume along the three volume gradients. Only
  // unblocked corners move, so a local dent can expand sideways under a pad.
  localPressure(e,free) {
    const P=this.pos, R=this.restW, N=this.g.baseN, D=this.deep, depth=this.depth;
    for (const side of [1,-1]) {
      if (this.squeeze && this.squeeze.side!==side) continue;
      const faces=this.tris[side];
      for (let t=0;t<faces.length;t+=3) {
        const i=faces[t], j=faces[t+1], k=faces[t+2], d=depth[i];
        if (d<.005 || !depth[j] || !depth[k]) continue;
        const wa=free[i], wb=free[j], wc=free[k];
        if (!(wa+wb+wc)) continue;
        const a=3*i, b=3*j, c=3*k;
        const ux=N[a], uy=N[a+1], uz=N[a+2];
        const nx=e[0]*ux+e[4]*uy+e[8]*uz, ny=e[1]*ux+e[5]*uy+e[9]*uz, nz=e[2]*ux+e[6]*uy+e[10]*uz;
        const dx=P[a]-R[a], dy=P[a+1]-R[a+1], dz=P[a+2]-R[a+2];
        const compression=-(dx*nx+dy*ny+dz*nz);
        if (compression<.05*d) continue;
        const x=R[b]-R[a], y=R[b+1]-R[a+1], z=R[b+2]-R[a+2];
        const u=R[c]-R[a], v=R[c+1]-R[a+1], w=R[c+2]-R[a+2];
        const rest=d*(nx*(y*w-z*v)+ny*(z*u-x*w)+nz*(x*v-y*u));
        if (rest<=1e-12) continue;
        // The inner point travels with a fraction of the deep layer's
        // normal displacement. Stop at the muscle anchor.
        const inset=d-.25*Math.max(0,Math.min(d,ux*D[a]+uy*D[a+1]+uz*D[a+2]));
        const ax=dx+nx*inset, ay=dy+ny*inset, az=dz+nz*inset;
        const bx=P[b]-R[a]+nx*inset, by=P[b+1]-R[a+1]+ny*inset, bz=P[b+2]-R[a+2]+nz*inset;
        const cx=P[c]-R[a]+nx*inset, cy=P[c+1]-R[a+1]+ny*inset, cz=P[c+2]-R[a+2]+nz*inset;
        const gx=by*cz-bz*cy, gy=bz*cx-bx*cz, gz=bx*cy-by*cx;
        const loss=.92*rest-(ax*gx+ay*gy+az*gz);
        if (loss<=0) continue;
        const hx=cy*az-cz*ay, hy=cz*ax-cx*az, hz=cx*ay-cy*ax;
        const ix=ay*bz-az*by, iy=az*bx-ax*bz, iz=ax*by-ay*bx;
        const m=wa*(gx*gx+gy*gy+gz*gz)+wb*(hx*hx+hy*hy+hz*hz)+wc*(ix*ix+iy*iy+iz*iz);
        if (m<1e-18) continue;
        const step=Math.min(.14*loss/m,.00035/Math.sqrt(m));
        P[a]+=step*wa*gx; P[a+1]+=step*wa*gy; P[a+2]+=step*wa*gz;
        P[b]+=step*wb*hx; P[b+1]+=step*wb*hy; P[b+2]+=step*wb*hz;
        P[c]+=step*wc*ix; P[c+1]+=step*wc*iy; P[c+2]+=step*wc*iz;
      }
    }
  }
  volume(s, X, O) {
    const t = this.tris[s]; let V = 0;
    for (let q = 0; q < t.length; q += 3) {
      const a = 3 * t[q], b = 3 * t[q + 1], c = 3 * t[q + 2];
      const ax = X[a] - O[0], ay = X[a + 1] - O[1], az = X[a + 2] - O[2];
      const bx = X[b] - O[0], by = X[b + 1] - O[1], bz = X[b + 2] - O[2];
      const cx = X[c] - O[0], cy = X[c + 1] - O[1], cz = X[c + 2] - O[2];
      V += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
    }
    return V / 6;
  }
  solveVolume(s, O, V0, stiff, mob = this.g.mob) {
    const t = this.tris[s], P = this.pos, G = this.grad, vs = this.vset[s];
    for (let q = 0; q < vs.length; q++) { const o = 3 * vs[q]; G[o] = G[o + 1] = G[o + 2] = 0; }
    let V = 0;
    for (let q = 0; q < t.length; q += 3) {
      const a = 3 * t[q], b = 3 * t[q + 1], c = 3 * t[q + 2];
      const ax = P[a] - O[0], ay = P[a + 1] - O[1], az = P[a + 2] - O[2];
      const bx = P[b] - O[0], by = P[b + 1] - O[1], bz = P[b + 2] - O[2];
      const cx = P[c] - O[0], cy = P[c + 1] - O[1], cz = P[c + 2] - O[2];
      const bcx = by * cz - bz * cy, bcy = bz * cx - bx * cz, bcz = bx * cy - by * cx;
      V += ax * bcx + ay * bcy + az * bcz;
      G[a] += bcx; G[a + 1] += bcy; G[a + 2] += bcz;
      G[b] += cy * az - cz * ay; G[b + 1] += cz * ax - cx * az; G[b + 2] += cx * ay - cy * ax;
      G[c] += ay * bz - az * by; G[c + 1] += az * bx - ax * bz; G[c + 2] += ax * by - ay * bx;
    }
    V /= 6;
    let den = 0;
    // Uniform internal pressure gives equal normal motion per unit of mobile surface.
    // The dual area from the volume gradient keeps densely tessellated regions in balance.
    for (let q = 0; q < vs.length; q++) {
      const i = vs[q], o = 3 * i, gx = G[o], gy = G[o + 1], gz = G[o + 2];
      const area6 = Math.sqrt(gx * gx + gy * gy + gz * gz);
      const scale = area6 > 1e-12 ? mob[i] / area6 : 0;
      den += mob[i] * area6 / 6;
      G[o] = gx * scale; G[o + 1] = gy * scale; G[o + 2] = gz * scale;
    }
    const residual=Math.abs(V0-V);if (den < 1e-12) return residual;
    const length = (V0 - V) * stiff / den;
    const grip=this.squeeze;
    const cap=grip?.surfaceContact && !grip.wholeHand && grip.side===s ? .30*Math.min(grip.contacts[0].r,grip.contacts[1].r) : Infinity;
    // Grip pressure can amplify a vertex's mobility above one. Even a
    // small uniform pressure step can then exceed the local pad limit.
    if (cap === Infinity) {
      for (let q = 0; q < vs.length; q++) {
        const o=3*vs[q];
        P[o]+=length*G[o]; P[o+1]+=length*G[o+1]; P[o+2]+=length*G[o+2];
      }
      return residual;
    }
    for (let q = 0; q < vs.length; q++) {
      const i = vs[q], o = 3 * i;
      const limit=cap/Math.max(1e-6,mob[i]),step=Math.max(-limit,Math.min(limit,length));
      P[o]+=step*G[o];P[o+1]+=step*G[o+1];P[o+2]+=step*G[o+2];
    }
    return residual;
  }
}

// Build smooth contact normals over the live surface. The grip follows the selected breast as a
// whole; a click near its rim still cups the lobe rather than gathering a small patch on the ribs.
// Tissue without a tip (the buttocks and thighs) is held where the hand lands.
function handSurface(soft, side, hit, approach) {
  const P = soft.pos, faces = soft.tris[side], tip = soft.g.tip ? 3*soft.g.tip[side] : -1;
  const cx = tip < 0 ? hit.x : .75*P[tip] + .25*hit.x, cy = tip < 0 ? hit.y : .75*P[tip+1] + .25*hit.y, cz = tip < 0 ? hit.z : .75*P[tip+2] + .25*hit.z;
  const volume = Math.abs(soft.restVolume[side] - soft.volume(side, soft.g.base, soft.origin[side]));
  const span = Math.min(.067, Math.max(.038, Math.cbrt(1.5*volume/Math.PI)));
  const N = soft.grad; // shared solver scratch, consumed before the next physics step
  for (const i of soft.vset[side]) { const o = 3*i; N[o] = N[o+1] = N[o+2] = 0; }
  for (let q = 0; q < faces.length; q += 3) {
    const a = 3*faces[q], b = 3*faces[q+1], c = 3*faces[q+2];
    const ux=P[b]-P[a], uy=P[b+1]-P[a+1], uz=P[b+2]-P[a+2];
    const vx=P[c]-P[a], vy=P[c+1]-P[a+1], vz=P[c+2]-P[a+2];
    const nx=uy*vz-uz*vy, ny=uz*vx-ux*vz, nz=ux*vy-uy*vx;
    for (let k=q; k<q+3; k++) { const o=3*faces[k]; N[o]+=nx; N[o+1]+=ny; N[o+2]+=nz; }
  }
  let anchor = soft.g.tip?.[side] ?? soft.lists[side][0], nearest = Infinity, nx = 0, ny = 0, nz = 0;
  const surface = [];
  for (const i of soft.lists[side]) {
    if (soft.g.mob[i] < .05) continue;
    const o = 3*i, x=P[o], y=P[o+1], z=P[o+2], dx=x-cx, dy=y-cy, dz=z-cz;
    const d2=dx*dx+dy*dy+dz*dz;
    if (d2 > (.14)**2) continue;
    if (d2 < nearest) { nearest=d2; anchor=i; }
    const normal=unit(N[o],N[o+1],N[o+2]);
    if (!normal) continue;
    surface.push({ vertex:i, x,y,z, normal });
    const w = Math.exp(-d2/(.72*span)**2);
    nx += w*N[o]; ny += w*N[o+1]; nz += w*N[o+2];
  }
  const smooth = unit(nx,ny,nz) ?? approach, o=3*anchor;
  return { surface, span, anchor, center:{x:P[o],y:P[o+1],z:P[o+2]},
    normal: unit(.73*smooth.x+.27*approach.x,.73*smooth.y+.27*approach.y,.73*smooth.z+.27*approach.z) ?? approach };
}

// Four fingertip lanes follow the outside flank, the thumb opposes them on the other side,
// and the heel of the palm bears against the lower surface. Finger pitch and reach stay hand-sized.
function fitHand({surface, span, center, normal:n}, t) {
  const up = {x:n.y*t.z-n.z*t.y, y:n.z*t.x-n.x*t.z, z:n.x*t.y-n.y*t.x};
  if (up.y < 0) { up.x *= -1; up.y *= -1; up.z *= -1; }
  const pitch = Math.min(.020, Math.max(.015,.38*span));
  const pads = [];
  for (const [role,r,alongGoal,lane,reachFromPalm] of HAND_PADS) {
    let best = Infinity, pad;
    for (const v of surface) {
      const x=v.x-center.x, y=v.y-center.y, z=v.z-center.z, m=v.normal;
      const along=x*t.x+y*t.y+z*t.z, height=x*up.x+y*up.y+z*up.z, depth=x*n.x+y*n.y+z*n.z;
      const facing=m.x*n.x+m.y*n.y+m.z*n.z, flank=m.x*t.x+m.y*t.y+m.z*t.z;
      const palm=role==='palm', sign=palm ? 0 : Math.sign(alongGoal);
      if (palm && height > -.2*pitch) continue;
      if (!palm && pads.length >= 2 && height > pads[pads.length-1].height - .35*pitch) continue;
      if (facing < -.3 || (!palm && (along*sign < .15*span || .64*facing+.77*sign*flank < -.05))) continue;
      const arc = palm ? along : Math.sign(along)*Math.hypot(along, depth);
      const score = (arc - alongGoal*span)**2 + 2.5*(height-lane*pitch)**2 + (palm ? .55 : .10)*depth*depth;
      if (score >= best || score > (.78*span)**2) continue;
      const x0=v.x+r*m.x, y0=v.y+r*m.y, z0=v.z+r*m.z;
      if (pads.some(p => {
        const distance = Math.hypot(x0-p.x0, y0-p.y0, z0-p.z0);
        return p.vertex === v.vertex || distance < r+p.r+.0005 || (palm && distance > p.reachFromPalm);
      })) continue;
      best=score;
      pad={role, r, vertex:v.vertex, x0,y0,z0, height, reachFromPalm, ax:-m.x, ay:-m.y, az:-m.z, back:r, sign};
    }
    if (!pad) return null;
    pads.push(pad);
  }
  const [thumb,,middle] = pads;
  const gap = (middle.x0-thumb.x0)*t.x + (middle.y0-thumb.y0)*t.y + (middle.z0-thumb.z0)*t.z - thumb.r-middle.r;
  return gap > .015 ? {pads, gap, t, up} : null;
}
const HAND_PADS = [
  ['thumb',.0115,-.94,.65,.093], ['index',.009,.84,1.5,.120], ['middle',.009,1.0,.5,.125],
  ['ring',.0085,.94,-.5,.117], ['pinky',.0075,.73,-1.5,.100], ['palm',.022,-.24,-.95]
];

// g.bulge (m): in broad tissue (the buttocks and thighs) what a hand displaces comes up around the
// hand, within about this distance (d2: squared), not over the whole region. A share stays global.
const nearby = (d2, bulge) => .01 + Math.exp(-d2 / (bulge * bulge));

function unit(x, y, z) {
  const length = Math.hypot(x, y, z);
  return length > 1e-10 ? { x: x/length, y: y/length, z: z/length } : null;
}

const smoothstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const MATCH_A = new Float64Array(9), MATCH_Q = new Float64Array(9); // shapeMatch's sums
const NAC_CORE = 1.15, NAC_RIM = 1.8; // the firm nipple-areola piece: whole within NAC_CORE areola radii, fading out by NAC_RIM
const NAC_FIRM = .75; // how fully it takes its rigid best fit each step while held
const KMAX = 2600; // stiffness of skin that lies on the ribs
const GIVE = [.2, .7, .5]; // give per metre of tissue depth: base, + softness, + laxity
const STRETCH = .7; // how far skin stretches before it is taut, as a share of its length
const SAG = .5; // share of its give that tissue carried off its hang line drops by
const KSHEAR = 700; // tissue at least this stiff shears as one sheet with its neighbours
const HOLD = [.5, 1]; // extra stiffness a bikini cup lends: base, + laxity

export function invertRigid(e, o) { // rotation + translation (no scale)
  o[0] = e[0]; o[1] = e[4]; o[2] = e[8]; o[3] = 0;
  o[4] = e[1]; o[5] = e[5]; o[6] = e[9]; o[7] = 0;
  o[8] = e[2]; o[9] = e[6]; o[10] = e[10]; o[11] = 0;
  o[12] = -(o[0] * e[12] + o[4] * e[13] + o[8] * e[14]);
  o[13] = -(o[1] * e[12] + o[5] * e[13] + o[9] * e[14]);
  o[14] = -(o[2] * e[12] + o[6] * e[13] + o[10] * e[14]); o[15] = 1;
  return o;
}

// rotation part of a 3x3 (row-major) by iterative quaternion refinement (Müller et al. 2016)
export function extractRotation(A, q) {
  for (let it = 0; it < 12; it++) {
    const [x, y, z, w] = q;
    const R = [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w), 2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w), 2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)];
    // omega = sum_i r_i x a_i (columns) / (|sum r_i . a_i| + eps)
    let ox = 0, oy = 0, oz = 0, d = 0;
    for (let c = 0; c < 3; c++) {
      const r = [R[c], R[3 + c], R[6 + c]], a = [A[c], A[3 + c], A[6 + c]];
      ox += r[1] * a[2] - r[2] * a[1]; oy += r[2] * a[0] - r[0] * a[2]; oz += r[0] * a[1] - r[1] * a[0]; d += r[0] * a[0] + r[1] * a[1] + r[2] * a[2];
    }
    const inv = 1 / Math.max(Math.abs(d), Number.EPSILON); ox *= inv; oy *= inv; oz *= inv;
    const ang = Math.hypot(ox, oy, oz); if (ang < 1e-9) break;
    const h = ang / 2, s = Math.sin(h) / ang, dq = [ox * s, oy * s, oz * s, Math.cos(h)];
    const n = [dq[3] * x + dq[0] * w + dq[1] * z - dq[2] * y, dq[3] * y - dq[0] * z + dq[1] * w + dq[2] * x, dq[3] * z + dq[0] * y - dq[1] * x + dq[2] * w, dq[3] * w - dq[0] * x - dq[1] * y - dq[2] * z];
    const l = Math.hypot(...n); q[0] = n[0] / l; q[1] = n[1] / l; q[2] = n[2] / l; q[3] = n[3] / l;
  }
  const [x, y, z, w] = q;
  return [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w), 2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w), 2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)];
}
function mat3mul(a, b) { const o = []; for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) o.push(a[3 * r] * b[c] + a[3 * r + 1] * b[3 + c] + a[3 * r + 2] * b[6 + c]); return o; }
function mat3inv(m) {
  const [a, b, c, d, e, f, g, h, i] = m, A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g, det = a * A + b * B + c * C || 1e-12;
  return [A / det, -(b * i - c * h) / det, (b * f - c * e) / det, B / det, (a * i - c * g) / det, -(a * f - c * d) / det, C / det, -(a * h - b * g) / det, (a * e - b * d) / det];
}

// Subdivision chords can pass inside a pad even when its simulated vertices are outside.
export function projectFingerPads(P, fingers, vertices) {
  const count = vertices ? vertices.length : P.length / 3;
  for (const pad of fingers) {
    const r = pad.r, r2 = r * r;
    for (let i = 0; i < count; i++) {
      const o = vertices ? 3 * vertices[i] : 3 * i;
      const dx = P[o] - pad.x, dy = P[o+1] - pad.y, dz = P[o+2] - pad.z;
      const d2 = dx*dx + dy*dy + dz*dz;
      if (d2 >= r2) continue;
      const axial = dx*pad.ax + dy*pad.ay + dz*pad.az;
      if (axial > 0) {
        const move = r / Math.sqrt(d2) - 1;
        P[o] += dx*move; P[o+1] += dy*move; P[o+2] += dz*move;
      } else {
        const move = Math.sqrt(r2 - d2 + axial*axial) - axial;
        P[o] += pad.ax*move; P[o+1] += pad.ay*move; P[o+2] += pad.az*move;
      }
    }
  }
}
