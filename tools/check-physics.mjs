// Physics check: node tools/check-physics.mjs [--table]
// Drives the real simulation (src/soft.js on the real body) through a jump for every
// shape and cup, and asserts the orderings real tissue shows.
import fs from 'node:fs'; import path from 'node:path'; import url from 'node:url';
import { prepareHuman, buildBody, lowerBody, accumulateNormals, SHAPES, CUPS } from '../src/human.js';
import { Soft } from '../src/soft.js';

const root = path.dirname(path.dirname(url.fileURLToPath(import.meta.url)));
const H = prepareHuman(JSON.parse(fs.readFileSync(path.join(root, 'public/body.json'), 'utf8')));
const mat = (x, y) => ({ elements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, 0, 1] });

// the same jump the page gives: an upward kick on a damped body spring
export function jump(p, { soft = .55, seconds = 3, kick = .55, axis = 'y', sup = 0 } = {}) {
  const body = buildBody(H, { areola: .45, ...p }), s = new Soft(body.sim, soft); s.setSupport(sup, sup, true); s.place(mat(0, 0));
  const tip = 3 * H.tip[1], dt = 1 / 120, tr = []; let y = 0, v = kick, bad = false;
  const K = axis === 'y' ? [160, 9] : [120, 10];
  for (let t = 0; t < seconds; t += dt) {
    v += (-y * K[0] - v * K[1]) * dt; y += v * dt; s.wake();
    s.step(dt, axis === 'y' ? mat(0, y) : mat(y, 0));
    const c = axis === 'y' ? 1 : 0; tr.push(s.disp[tip + c]);
    if (!isFinite(s.disp[tip + c])) bad = true;
  }
  let lo = 0, hi = 0; for (const d of tr) { lo = Math.min(lo, d); hi = Math.max(hi, d); }
  // zero crossings after the kick -> period; settle = last time |d| > 10% of the peak
  const peak = Math.max(-lo, hi), cross = []; let settle = 0;
  for (let i = 1; i < tr.length; i++) { if (tr[i - 1] < 0 !== tr[i] < 0) cross.push(i * dt); if (Math.abs(tr[i]) > .1 * peak) settle = i * dt; }
  const hz = cross.length > 2 ? (cross.length - 1) / 2 / (cross[cross.length - 1] - cross[0]) : 0;
  let vol = 0; for (const sd of [1, -1]) vol += Math.abs(s.volume(sd, s.restL, s.origin[sd]) - s.volume(sd, body.sim.base, s.origin[sd]));
  return { down: -lo * 100, up: hi * 100, hz, settle, bad, ml: vol / 2 * 1e6, soft: s };
}

// free ring-down after a sudden stop: natural frequency and how much each swing loses
export function ring(p, { soft = .55, seconds = 4, v0 = .3, axis = 1, sup = 0 } = {}) {
  const body = buildBody(H, { areola: .45, ...p }), s = new Soft(body.sim, soft); s.setSupport(sup, sup, true); s.place(mat(0, 0));
  const tip = 3 * H.tip[1] + axis, dt = 1 / 120, tr = [];
  for (const i of s.active) s.prev[3 * i + axis] += v0 * dt;
  for (let t = 0; t < seconds; t += dt) { s.wake(); s.step(dt, mat(0, 0)); tr.push(s.disp[tip]); }
  const pk = []; for (let i = 1; i < tr.length - 1; i++) if (Math.abs(tr[i]) > 2e-5 && (tr[i] - tr[i - 1]) * (tr[i + 1] - tr[i]) <= 0 && tr[i] !== tr[i - 1]) pk.push([i * dt, tr[i]]);
  const hz = pk.length > 2 ? .5 / (pk[2][0] - pk[1][0]) : pk.length > 1 ? .5 / (pk[1][0] - pk[0][0]) : 0;
  const loss = pk.length > 1 ? Math.abs(pk[1][1] / pk[0][1]) : 0; // size of the first rebound against the first swing
  return { hz, loss, peak: pk.length ? Math.abs(pk[0][1]) * 100 : 0, swings: pk.filter(q => Math.abs(q[1]) > .1 * Math.abs(pk[0][1])).length, rest: Math.abs(tr[tr.length - 1]) * 100 };
}

// a hand takes the tip and draws it straight forward: what the fingers do not hold should hang under the line of pull
export function pull(p, { soft = .55, far = .06 } = {}) {
  const body = buildBody(H, { areola: .45, ...p }), s = new Soft(body.sim, soft), M = mat(0, 0); s.setSupport(0, 0, true); s.place(M);
  const tv = H.tip[1], t = 3 * tv, P = s.pos, g = body.sim;
  s.take(P[t], P[t + 1], P[t + 2], tv); s.draw(0, 0, far); const pins = s.pins; // the page's own grab, by the nipple
  for (let k = 0; k < 240; k++) { s.wake(); s.step(1 / 120, M); }
  let dy = 0, n = 0, bad = false; for (const q of pins) { if (q.w > .15 || g.mob[q.i] < 1) continue; dy += s.disp[3 * q.i + 1]; n++; if (!isFinite(s.disp[3 * q.i + 1])) bad = true; }
  // the lowest-hanging tissue and the thin skin high on the chest: how much of the tip's move each makes
  let low = tv, high = -1; for (const i of s.active) { if (g.side[i] !== 1 || g.mob[i] < 1) continue; if (g.restN[3 * i + 1] < g.restN[3 * low + 1]) low = i; if (s.depth[i] < .15 * s.depth[tv] && (high < 0 || g.restN[3 * i + 1] > g.restN[3 * high + 1])) high = i; }
  const went = s.disp[t + 2], follow = { low: s.disp[3 * low + 2] / went, high: high < 0 ? 0 : s.disp[3 * high + 2] / went };
  s.pins = null; for (let k = 0; k < 600; k++) { s.wake(); s.step(1 / 120, M); }
  let left = 0; for (const i of s.active) left = Math.max(left, Math.hypot(s.disp[3 * i], s.disp[3 * i + 1], s.disp[3 * i + 2]));
  return { hang: -dy / n * 100, left: left * 100, bad, went: went * 100, follow };
}

// Press a rounded fingertip 25 mm into the actual surface, hold it, then release it.
// Rotate the body so a contact solver that accidentally assumes world Z also fails.
function press(p, side) {
  const body = buildBody(H, { areola: .45, ...p }), s = new Soft(body.sim, .55);
  const sin = Math.sin(.46 * side), cos = Math.cos(.46 * side);
  const M = { elements: [cos, 0, -sin, 0, 0, 1, 0, 0, sin, 0, cos, 0, 0, 0, 0, 1] };
  s.setSupport(0, 0, true); s.place(M);
  const tip = H.tip[side], t = 3 * tip, [x, y, z] = s.pos.slice(t, t + 3);
  const r = .026, origin = s.origin[side], rest = s.volume(side, s.restL, origin);
  const tissue = Math.abs(rest - s.volume(side, s.g.base, origin));
  let peakVolumeError = 0, penetration = 0;
  for (let frame = 1; frame <= 120; frame++) {
    const depth = .025 * Math.min(1, frame / 30), offset = r - depth;
    const finger = { x: x + sin * offset, y, z: z + cos * offset, r, ax: -sin, ay: 0, az: -cos, back: .045 };
    s.pusher = finger; s.step(1 / 120, M);
    peakVolumeError = Math.max(peakVolumeError, Math.abs(s.volume(side, s.local, origin) - rest) / tissue);
    for (const v of s.lists[side]) {
      const o = 3 * v, dx = s.pos[o] - finger.x, dy = s.pos[o + 1] - finger.y, dz = s.pos[o + 2] - finger.z;
      penetration = Math.max(penetration, r - Math.hypot(dx, dy, dz));
    }
  }
  const depth = -s.disp[t + 2];
  s.pusher = null;
  for (let frame = 0; frame < 600; frame++) s.step(1 / 120, M);
  let residual = 0;
  for (const v of s.active) residual = Math.max(residual, Math.hypot(s.disp[3 * v], s.disp[3 * v + 1], s.disp[3 * v + 2]));
  return { peakVolumeError, penetration, depth, residual };
}

// Replay observed contact sites by physical location so retaining more of the body
// cannot turn an old vertex number into an unrelated knee or arm.
function nearestTissue(s,side,point) {
  let best=Infinity, vertex;
  for (const i of s.lists[side]) {
    const o=3*i, d=(s.restL[o]-point[0])**2+(s.restL[o+1]-point[1])**2+(s.restL[o+2]-point[2])**2;
    if (d<best) { best=d; vertex=i; }
  }
  return vertex;
}

function squeeze(p, side, support, yaw, hit, wholeHand = false) {
  const g = buildBody(H, { ...p, areola: .45 }).sim, s = new Soft(g, .55);
  const c = Math.cos(yaw), a = Math.sin(yaw);
  const M = { elements: [c,0,-a,0, 0,1,0,0, a,0,c,0, .12,.03,-.07,1] };
  s.setSupport(support, support, true); s.place(M);
  // A recorded page hit is kept relative to the supported nipple it was taken beside,
  // so it stays on the same patch of tissue when the shape presets move the breast.
  const at = hit && (hit.point ?? hit.nipple.map((d,k) => s.restL[3*H.tip[side]+k]+d));
  const tip = hit ? nearestTissue(s,side,at) : H.tip[side], o = 3*tip, P = s.pos, start = P.slice(), N = new Float32Array(P.length);
  accumulateNormals(H.faces1, null, s.restL, N, Uint32Array.from({length:g.n}, (_,i) => i));
  const rotate = ([x,y,z]) => ({x:c*x+a*z,y,z:-a*x+c*z});
  const point = { x:P[o], y:P[o+1], z:P[o+2] };
  if (at) {
    const q = rotate(at);
    point.x = q.x + M.elements[12]; point.y = q.y + M.elements[13]; point.z = q.z + M.elements[14];
  }
  const normal = rotate(hit?.normal ?? N.subarray(o,o+3)), tangent = rotate(hit?.tangent ?? [wholeHand ? side : 1,0,0]);
  if (!wholeHand && s.beginSqueeze(point, normal, normal, tip)) throw new Error('A squeeze requires a valid tangent on the surface');
  if (!s.beginSqueeze(point, normal, tangent, tip, wholeHand)) throw new Error('Could not land opposing fingertips on ' + JSON.stringify(p));
  const grasp = s.squeeze, pads = grasp.contacts;
  const projected = (i, axis) => P[3*i]*axis.x + P[3*i+1]*axis.y + P[3*i+2]*axis.z;
  let coverage = 0;
  if (wholeHand) {
    const expected = ['thumb','index','middle','ring','pinky','palm'];
    if (!grasp.wholeHand || pads.map(p=>p.role).join() !== expected.join() || new Set(pads.map(p=>p.vertex)).size !== 6) {
      throw new Error('Whole-hand contact requires five separate finger anchors and one palm anchor');
    }
    const lanes = pads.slice(1,5).map(pad=>projected(pad.vertex,grasp.bitangent));
    if (!lanes.slice(1).every((y,i) => lanes[i]-y > .004)) throw new Error('Four opposed fingers must land in ordered, separate surface lanes');
    const width = projected(pads[2].vertex,grasp.tangent)-projected(pads[0].vertex,grasp.tangent);
    coverage = width * (lanes[0]-lanes[3]);
    for (const p of pads.slice(0,5)) {
      const palm=pads[5];
      if (Math.hypot(p.x-palm.x,p.y-palm.y,p.z-palm.z) > p.reachFromPalm) throw new Error(p.role+' beyond anatomical reach');
    }
  }
  if (pads.some(pad => g.side[pad.vertex] !== side)) throw new Error('Finger landed on opposite side of torso');
  const separation = () => {
    const l = 3*pads[0].vertex, r = 3*pads[1].vertex;
    return Math.hypot(P[r]-P[l], P[r+1]-P[l+1], P[r+2]-P[l+2]);
  };
  const initial = separation(), rest = s.restVolume[side], tissue = Math.abs(rest-s.volume(side, g.base, g.origin[side]));
  let volumeError = 0, penetration = 0, padOverlap = 0;
  function tick(lift, strength) {
    s.squeezeTo(0, lift, 0, strength); s.step(1/120, M);
    volumeError = Math.max(volumeError, Math.abs(s.volume(side, s.local, g.origin[side])-rest)/tissue);
    for (let j=1; j<pads.length; j++) for (let k=0; k<j; k++) {
      const a=pads[k], b=pads[j];
      padOverlap = Math.max(padOverlap, a.r+b.r - Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z));
    }
    for (const pad of pads) for (const i of s.lists[side]) {
      const k = 3*i;
      penetration = Math.max(penetration, pad.r-Math.hypot(P[k]-pad.x, P[k+1]-pad.y, P[k+2]-pad.z));
    }
  }
  for (let f = 1; f <= 120; f++) tick(0, Math.min(1,f/30));
  const closure = initial - separation();
  // The squeezed tissue comes up at and beside the fingertips (within 3 cm of either). Several of these
  // squeezes straddle the nipple, and the firm nipple and areola there no longer balloon between the
  // fingers (soft.js: nac), so the click point itself is not where to look.
  let bulge = 0;
  for (const i of s.lists[side]) {
    const k = 3*i;
    if (Math.min(...pads.map(p => Math.hypot(start[k]-p.x0, start[k+1]-p.y0, start[k+2]-p.z0))) > .03) continue;
    const rise = (P[k]-start[k])*normal.x + (P[k+1]-start[k+1])*normal.y + (P[k+2]-start[k+2])*normal.z;
    bulge = Math.max(bulge,rise);
  }
  const minMotion = Math.min(...pads.map(p => {
    const k=3*p.vertex;
    return Math.hypot(P[k]-start[k],P[k+1]-start[k+1],P[k+2]-start[k+2]);
  }));
  let palmLift=0;
  if (wholeHand) {
    const palm=pads[5], k=3*palm.vertex, up=grasp.bitangent;
    palmLift=(P[k]-start[k])*up.x+(P[k+1]-start[k+1])*up.y+(P[k+2]-start[k+2])*up.z;
  }
  const heldY = P[o+1];
  for (let f = 1; f <= 60; f++) tick(.025*Math.min(1,f/30),1);
  const lift = P[o+1]-heldY;
  s.endSqueeze();
  if (s.squeeze || s.pins) throw new Error('Release must clear both fingertip constraints');
  for (let f = 0; f < 600; f++) s.step(1/120, M);
  let residual = 0;
  for (const i of s.active) residual = Math.max(residual, Math.hypot(s.disp[3*i], s.disp[3*i+1], s.disp[3*i+2]));
  return { closure, bulge, lift, volumeError, penetration, residual, coverage, minMotion, palmLift, padOverlap };
}

// where the right breast points and how far out it reaches: degrees the nipple faces outward, outer edge of the tissue (cm from the midline)
export function facing(p) {
  const g = buildBody(H, p).sim, N = new Float32Array(3 * H.n1), t = 3 * H.tip[1]; accumulateNormals(H.faces1, null, g.restN, N, Uint32Array.from({ length: H.n1 }, (_, i) => i));
  let edge = -9; for (let i = 0; i < g.n; i++) if (g.side[i] > 0 && g.mob[i] > 0 && Math.hypot(g.restN[3 * i] - g.base[3 * i], g.restN[3 * i + 1] - g.base[3 * i + 1], g.restN[3 * i + 2] - g.base[3 * i + 2]) > .01) edge = Math.max(edge, g.restN[3 * i]);
  return { out: Math.atan2(N[t], N[t + 2]) * 180 / Math.PI, edge: edge * 100 };
}

if (process.argv[1] === url.fileURLToPath(import.meta.url)) {
  const rows = [], R = {}, testedCups=['A','C','DD','G','H','I'];
  for (const sh of Object.keys(SHAPES)) for (const cup of testedCups) {
    const r = jump({ ...SHAPES[sh], size: CUPS[cup] }); R[sh + cup] = r;
    const q = ring({ ...SHAPES[sh], size: CUPS[cup] }), x = ring({ ...SHAPES[sh], size: CUPS[cup] }, { axis: 0 }); Object.assign(r, { hz: q.hz, loss: q.loss, swings: q.swings, hzX: x.hz, drift: q.rest, freePeak:q.peak });
    rows.push({ shape: sh, cup, ml: r.ml.toFixed(0), 'travel cm': (r.down + r.up).toFixed(2), 'settle s': r.settle.toFixed(2), hz: q.hz.toFixed(2), 'hz side': x.hz.toFixed(2), rebound: q.loss.toFixed(2), swings: q.swings, 'drift cm': q.rest.toFixed(3) });
  }
  console.table(rows);
  const fail = []; const ok = (c, m) => { if (!c) fail.push(m); };
  // The moving cage can stay at one revision while the soft layer sweeps
  // into different cells. Compare actual hits with the unclipped grid.
  {
    const s=new Soft(lowerBody(H),.5), M=mat(0,0), cage=H.base0.slice();
    s.body=H;s.setSupport(0,0,true);s.place(M);s.liveRevision=1;
    let count=0;
    for(const [dx,dy,dz] of [[-.2,.12,.03],[.2,.04,.04],[.18,.06,0],[0,.11,.01],[0,.11,-.01],[0,-.2,0]]){
      for(const i of s.active){
        const o=3*i;
        s.pos[o]=s.restW[o]+dx;
        s.pos[o+1]=s.restW[o+1]+dy;
        s.pos[o+2]=s.restW[o+2]+dz;
      }
      s.liveCage=null;s.bodyContacts(M.elements);
      const expected=s.contactsBody.slice();
      s.liveCage=cage;s.bodyContacts(M.elements);
      count+=expected.length/5;
      ok(expected.length===s.contactsBody.length && expected.every((v,i)=>s.contactsBody[i]===v),
        'Swept contact mismatch. Refresh the live grid when paths leave the cached columns.');
    }
    ok(count>0,'Collision sweeps must cross the rigid mesh');
    console.log('Moving grid and full surface agree at',count,'contacts');
  }
  // A local dent with a fixed central contact should recover volume in the
  // nearby tissue without displacing the pinned surface or the far side.
  {
    const s=new Soft(lowerBody(H),.5), M=mat(0,0);
    s.setSupport(0,0,true); s.place(M);
    const i=s.lists[1].reduce((a,b)=>s.depth[a]>s.depth[b]?a:b),k=3*i,P=s.pos,R=s.restW,N=s.g.baseN,free=s.g.mob.slice();
    const range=o=>Math.hypot(R[o]-R[k],R[o+1]-R[k+1],R[o+2]-R[k+2]);
    for(const v of s.lists[1]){
     const o=3*v, d=range(o),indent=.4*s.depth[v]*Math.max(0,1-d/.05);
     for(let c=0;c<3;c++)P[o+c]-=indent*N[o+c];
     if(d<.009)free[v]=0;
    }
    const start=P.slice(),before=s.volume(1,P,s.origin[1]);s.localPressure(M.elements,free);
    let fixed=0,far=0,peak=0;
    for(const v of s.active){
     const o=3*v,d=Math.hypot(P[o]-start[o],P[o+1]-start[o+1],P[o+2]-start[o+2]);
     if(!free[v])fixed=Math.max(fixed,d);else if(range(o)>.12)far=Math.max(far,d);else peak=Math.max(peak,d);
    }
    const after=s.volume(1,P,s.origin[1]);
    ok(!fixed && !far && peak>.0001 && peak<.002, 'Local pressure must only displace the free ring around a contact');
    ok(before<after && after<s.restVolume[1], 'Compressed cells must restore part of their volume before global pressure');
    console.log('Local pressure recovered', (1e6*(after-before)).toFixed(3),'ml, peak', (peak*1000).toFixed(3),'mm');
  }
  const tv = k => R[k].down + R[k].up; // peak-to-peak travel of the tip in the jump
  for (const k in R) { ok(!R[k].bad, k + ': NaN'); ok(R[k].drift < .02, k + ': rest pose is not an equilibrium (drifts ' + R[k].drift.toFixed(2) + ' cm)'); ok(R[k].loss < .85, k + ': barely damped'); }
  for (const sh of Object.keys(SHAPES)) {
    ok(testedCups.slice(1).every((cup,i)=>tv(sh+testedCups[i])<tv(sh+cup)), sh + ': bigger must travel further');
    ok(R[sh + 'A'].hz > R[sh + 'G'].hz, sh + ': bigger must swing slower');
  }
  for (const cup of testedCups.slice(1)) {
    // A driven jump can resonate with a particular shape. Compare compliance
    // after identical sudden stops, when the torso no longer supplies energy.
    const peaks=['round','teardrop','bell','relaxed'].map(shape=>R[shape+cup].freePeak);
    ok(peaks.slice(1).every((peak,i)=>peak>peaks[i]),cup + ': round < teardrop < bell < relaxed free displacement');
    ok(R['round' + cup].hz > R['teardrop' + cup].hz && R['teardrop' + cup].hz > R['relaxed' + cup].hz, cup + ': round > teardrop > relaxed frequency');
    ok(R['round' + cup].settle < R['relaxed' + cup].settle, cup + ': a firm round breast settles sooner than a relaxed one');
  }
  { const p = { ...SHAPES.teardrop, size: CUPS.DD }, tr = o => { const r = jump(p, o); return r.down + r.up; };
    ok(tr({ sup: 1 }) < .85 * tr({ sup: 0 }), 'a bikini top must take some of the bounce');
    ok(tr({ soft: .1 }) < tr({ soft: .55 }) && tr({ soft: .55 }) < tr({ soft: 1 }), 'softer must travel further'); }
  { const lax = pull({ ...SHAPES.relaxed, size: CUPS.DD }), firm = pull({ ...SHAPES.round, size: CUPS.DD });
    console.log('drawn forward 6 cm, loose tissue hangs below by: relaxed DD', lax.hang.toFixed(2), 'cm, round DD', firm.hang.toFixed(2), 'cm; 5 s after letting go:', lax.left.toFixed(2), firm.left.toFixed(2), 'cm from rest');
    ok(!lax.bad && !firm.bad, 'pull: NaN'); ok(lax.hang > .5, 'a lax breast drawn forward must hang under the pull'); ok(lax.hang > 2 * firm.hang, 'a firm breast drawn forward must hang far less than a lax one');
    ok(lax.left < .3 && firm.left < .3, 'let go, it must come back to rest');
    console.log('relaxed DD by the nipple: tip moved', lax.went.toFixed(1), 'cm; the lowest-hanging tissue made', (lax.follow.low * 100).toFixed(0) + '% of that, thin skin high on the chest', (lax.follow.high * 100).toFixed(0) + '%');
    ok(lax.follow.low > .6, 'what hangs below the handful must come with it, not stay behind on the belly'); ok(lax.follow.high < .3, 'thin skin lying on the chest must not be lifted off it like a tent'); }
  { const s = R.teardropC.soft, tip = s.span[H.tip[1]]; let lost = 0; for (const i of s.active) if (!(s.span[i] > 0 && s.span[i] < 1)) lost++;
    ok(lost === 0 && tip > .04 && tip < .2, 'span: every simulated point needs a finite length of skin to the chest (tip of a C cup: ' + (tip * 100).toFixed(1) + ' cm, ' + lost + ' points without)'); }
  for (const [shape, cup, side] of [['round', 'C', 1], ['teardrop', 'C', 1], ['relaxed', 'DD', -1]]) {
    const q = press({ ...SHAPES[shape], size: CUPS[cup] }, side);
    console.log(shape, cup, '25 mm press: peak volume error', (100 * q.peakVolumeError).toFixed(3) + '%, fingertip penetration', (1000 * q.penetration).toFixed(3), 'mm, residual after 5 s', (1000 * q.residual).toFixed(2), 'mm');
    ok(q.depth > .012, 'press must indent the moving surface');
    ok(q.penetration < .0001, 'press: shape matching or the chest wall pushed the surface back inside the fingertip');
    ok(q.peakVolumeError < .01, 'press: redistribute the displaced tissue across the free surface');
    ok(q.residual < .0005, 'press: tissue must recover after the finger is lifted');
  }
  { // The default page's covered hit at (412,264) on a 1024 × 650 viewport lies on a steep flank,
    // 4 mm below the supported nipple; it was recorded at body point (.096028,.254313,.170099).
    const coveredHit = { nipple:[.001391,-.004034,.003248], normal:[-.01237,-.34149,.93980], tangent:[.97582,.20102,.08588] };
    const cases = [['teardrop','C',1,0,0], ['teardrop','C',1,0,1.25], ['teardrop','C',1,1,1.25],
      ['round','A',-1,1,1.6], ['relaxed','DD',-1,0,-1.8], ['relaxed','G',1,1,-.8], ['teardrop','C',1,1,0,coveredHit]];
    const results = cases.map(([sh, cup, sd, sup, yaw, hit]) => {
      const r = squeeze({...SHAPES[sh], size:CUPS[cup]}, sd, sup, yaw, hit), which = sh+' '+cup+' support '+sup+' yaw '+yaw;
      console.log(which + ': squeeze closed', (1000*r.closure).toFixed(1), 'mm, inter-pad bulge', (1000*r.bulge).toFixed(1), 'mm, volume error', (100*r.volumeError).toFixed(2)+'%');
      ok(r.closure > .007 && r.bulge > .001, which + ': a sustained squeeze must gather the skin and displace tissue between the pads');
      ok(r.lift > .005 && r.penetration < .0001, which + ': a held patch must follow the hand and remain outside both fingertips');
      ok(r.volumeError < .01 && r.residual < .0007, which + ': preserve tissue volume during squeezing and recover after release');
      return r;
    });
    ok(Math.abs(results[0].closure-results[1].closure) < .0003 && Math.abs(results[0].bulge-results[1].bulge) < .0003,
      'Opposed contact must rotate with the touched surface');
    ok(results[2].closure < results[1].closure, 'Support should reduce the material a squeeze can gather');
    const grips = cases.map(([shape, cup, side, support, yaw, hit]) => {
      const r = squeeze({...SHAPES[shape], size:CUPS[cup]}, side, support, yaw, hit, true);
      console.log(shape, cup, 'whole-hand coverage', (10000*r.coverage).toFixed(1), 'cm² bounding span, least anchor motion',
        (1000*r.minMotion).toFixed(1), 'mm, palm lift', (1000*r.palmLift).toFixed(1), 'mm, volume error', (100*r.volumeError).toFixed(3)+'%');
      ok(r.coverage > .0014 && r.minMotion > .003 && r.palmLift > .002,
        'Whole-hand grip must move all five finger patches and lift the underside with the palm');
      ok(r.closure > .008 && r.lift > .005, 'Wrapped tissue must gather and follow an upward drag');
      ok(r.penetration < .0001 && r.padOverlap < .0002, 'Six pads must stay outside both the body and each other');
      ok(r.volumeError < .01 && r.residual < .0007, 'Preserve volume and restore the shape after whole-hand release');
      return r;
    });
    ok(grips[3].coverage < grips[4].coverage && grips[5].coverage < .009, 'Scale grasp coverage with tissue size, within finger reach');
    ok(Math.abs(grips[0].coverage-grips[1].coverage) < .0001 && Math.abs(grips[0].closure-grips[1].closure) < .0005,
      'Whole-hand grip must rotate with the model');
    ok(grips[2].closure < grips[1].closure, 'A supported breast must yield less to the same closing grip');
  }
  { // Where the tissue tapers onto the ribs, a horizontal closing axis puts one pad on fixed
    // ribs. Find every such point on the mobile rim of the right breast (off the midline,
    // where both breasts meet) and require a wrist roll of at most 30 degrees to seat both pads.
    const s = R.teardropC.soft, N = new Float32Array(s.pos.length);
    s.place(mat(0,0)); accumulateNormals(H.faces1,null,s.restL,N,Uint32Array.from({length:H.n1},(_,i)=>i));
    let rim = 0;
    for (const v of s.lists[1]) {
      const o = 3*v, m = s.g.mob[v];
      if (m < .3 || m > .95 || s.g.base[o] < .001) continue;
      const n = {x:N[o], y:N[o+1], z:N[o+2]}, point = {x:s.pos[o], y:s.pos[o+1], z:s.pos[o+2]};
      const landed = s.beginSqueeze(point,n,{x:1,y:0,z:0},v);
      const alignment = landed ? s.squeeze.tangent.x / Math.sqrt(1-n.x*n.x) : 0;
      s.endSqueeze();
      if (alignment > .999) continue; // the horizontal axis already seats both pads here
      rim++;
      ok(landed, 'A wrist roll should seat both pads on the mobile rim (vertex ' + v + ')');
      ok(!landed || alignment > .86, 'The rim contact must roll within 30 degrees of the original tangent (vertex ' + v + ')');
    }
    ok(rim > 0, 'teardrop C must have a tapering rim where the horizontal axis cannot close');
  }
  { const s = R.teardropC.soft, t = 3 * H.tip[1], M = mat(0, 0);
    s.place(M); s.take(s.pos[t], s.pos[t + 1], s.pos[t + 2], H.tip[1]); s.draw(.03, .02, 0); s.draw(0, 0, 0);
    ok(s.pins.every(p => p.x === p.x0 && p.y === p.y0 && p.z === p.z0), 'grab: returning the pointer to its origin must also return the grasp targets'); }
  // Compare the turned-out preset with the same breast, at the same spacing, facing forward.
  for (const cup of ['A', 'C', 'DD', 'G']) { const ew = facing({ ...SHAPES.eastwest, size: CUPS[cup] }), td = facing({ ...SHAPES.eastwest, turn: 0, size: CUPS[cup] });
    console.log('east-west', cup + ': nipple faces', ew.out.toFixed(0) + '° outward (unturned', td.out.toFixed(0) + '°), tissue reaches', ew.edge.toFixed(1), 'cm from the midline (unturned', td.edge.toFixed(1) + ')');
    ok(ew.out > td.out + 15, cup + ': east-west must face outward, not just sit further apart'); ok(ew.edge < td.edge + 1, cup + ': east-west must stay on the ribs, not slide off toward the arm'); }
  if (fail.length) { console.error('FAIL\n ' + fail.join('\n ')); process.exit(1); }
  console.log('ok');
}
