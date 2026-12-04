// The soft tissue of the buttocks, hips, upper thighs, belly and flanks (src/human.js: lowerBody, simulated by
// src/soft.js), without a browser, on every body style × lower-body slider corner and preset, waist slider end ×
// wearable band:
//   - the region is mirror-symmetric (mobility and tissue depth), lies inside the pull reaction's reach, keeps clear
//     of the hands, the knees and the feet, and of the mirror plane everywhere but on the front of the belly;
//   - under skin the breasts' writer draws (the belly) it stays within what the reaction's offsets reach there (so
//     figure.js can draw it), and never moves a drawn vertex the breasts' tissue moves;
//   - fuller buttocks, thighs, belly and flanks carry deeper (softer, heavier) tissue, leaner ones shallower;
//   - a press on the belly's midline sinks in on both sides alike; a whole hand finds a hold on the belly and on a flank;
//   - a press and a whole-hand grip keep the tissue volume (1 %); a bounce swings it by millimetres, and it
//     decays and falls asleep; neither the cleft nor the inner thighs cross the mirror plane, nor do the thighs
//     pass into each other more than at rest;
//   - in both stances (src/human.js: withStance): in the S-shaped one the region, its sides and the mirror plane
//     are those of the natural stance (where the tissue is measured from), the contacts those of the stance.
//   node tools/check-lower-tissue.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { prepareHuman, applyBodyStyle, withBand, withLegs, withStance, restOf, lowerBody, LEG_KEYS, LEG_PRESETS } from '../src/human.js';
import { Soft } from '../src/soft.js';
import { reach } from '../src/human.js';
import { intrusion } from './pose-metrics.mjs';

const read = name => JSON.parse(readFileSync(new URL('../public/' + name, import.meta.url)));
const H0 = prepareHuman(read('body.json')), styles = { standard: H0 };
for (const id of ['full', 'mature']) styles[id] = applyBodyStyle(H0, id, read('bodies/' + id + '.json'));
const corner = s => Object.fromEntries(LEG_KEYS.map(k => [k, s]));
const waist = s => ({ belly: s, flank: s });
const SHAPES = { zero: {}, 'all -1': corner(-1), 'all +1': corner(1), 'buttocks +1 thigh -1': { buttocks: 1, thigh: -1 }, ...LEG_PRESETS,
  'waist -1': waist(-1), 'waist +1': waist(1), 'belly +1 flank -1': { belly: 1, flank: -1 }, 'all and waist +1': { ...corner(1), ...waist(1) },
  'perk +1': { perk: 1 }, 'perk -1': { perk: -1 }, 'all and perk +1': { ...corner(1), perk: 1 }, 'buttocks +1 perk -1': { buttocks: 1, perk: -1 } };
delete SHAPES.standard;
const mat = (y = 0) => ({ elements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, y, 0, 1] });
const mm = v => (1000 * v).toFixed(1);

// mirror partner at level 1: the vertex at (-x, y, z) within 3 mm
function mirrorOf(P) {
  const cell = .004, grid = new Map(), key = (x, y, z) => Math.round(x / cell) + ',' + Math.round(y / cell) + ',' + Math.round(z / cell);
  for (let i = 0; i < P.length / 3; i++) { const k = key(P[3 * i], P[3 * i + 1], P[3 * i + 2]); if (!grid.has(k)) grid.set(k, []); grid.get(k).push(i); }
  return i => {
    const x = -P[3 * i], y = P[3 * i + 1], z = P[3 * i + 2], cx = Math.round(x / cell), cy = Math.round(y / cell), cz = Math.round(z / cell);
    let best = .003 ** 2, j = -1;
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++) for (const q of grid.get((cx + a) + ',' + (cy + b) + ',' + (cz + c)) ?? []) {
      const d = (P[3 * q] - x) ** 2 + (P[3 * q + 1] - y) ** 2 + (P[3 * q + 2] - z) ** 2; if (d < best) { best = d; j = q; }
    }
    return j;
  };
}
// the drawn vertices the reaction's offsets reach (figure.js: legWide), and those the breasts' tissue moves
const reaches = new WeakMap(), breastSkin = new WeakMap();
function reachOf(V) { const k = V.reaction; if (!reaches.has(k)) { const m2 = new Uint8Array(V.n2); for (const v of k.lists[2]) m2[v] = 1; reaches.set(k, reach(V.S3, m2).mask); } return reaches.get(k); }
function breastsOf(V) { const k = V.mob1; if (!breastSkin.has(k)) breastSkin.set(k, reach(V.S3, reach(V.S2, Uint8Array.from(k, m => m > 0 ? 1 : 0)).mask).mask); return breastSkin.get(k); }
// the direction down the body (0, -1, 0) in the plane of normal n, turned about n by `turn` radians
function turned(n, turn) {
  const d = -n.y, l = Math.hypot(d * n.x, 1 + d * n.y, d * n.z) || 1, t = [-d * n.x / l, (-1 - d * n.y) / l, -d * n.z / l], c = Math.cos(turn), s = Math.sin(turn);
  return { x: t[0] * c + (n.y * t[2] - n.z * t[1]) * s, y: t[1] * c + (n.z * t[0] - n.x * t[2]) * s, z: t[2] * c + (n.x * t[1] - n.y * t[0]) * s };
}
const volumeError = s => Math.max(...[1, -1].map(sd => Math.abs(s.volume(sd, s.local, s.origin[sd]) / s.restVolume[sd] - 1)));
// a fresh tissue of body V at rest in the world frame M0
function tissue(V) { const s = new Soft(lowerBody(V), .5); s.setSupport(0, 0, true); s.place(mat()); return s; }
// the deepest tissue facing backward on the left (the crown of the buttock)
const crown = (V, s) => [...s.lists[1]].filter(i => s.g.baseN[3 * i + 2] < -.6).sort((a, b) => s.depth[b] - s.depth[a])[0];
// how far a pass crosses the mirror plane, and how deep the thighs pass into each other (level 1, body frame;
// the inner thighs within 6 cm of the mirror plane)
// (sides and the mirror plane in the natural stance: X, the natural rest at level 1)
const inner = (V, X, sign) => i => sign * V.leg1[i] > .6 && Math.abs(X[3 * i]) < .06;
const innerFaces = new WeakMap();
function crossings(V, s) {
  let cross = 0; const L = s.local, R = s.restL, X = restOf(V).base1;
  for (const i of s.active) if (s.g.side[i] * X[3 * i] > .008) cross = Math.max(cross, -s.g.side[i] * (L[3 * i] - R[3 * i] + X[3 * i]));
  if (!innerFaces.has(s)) innerFaces.set(s, V.faces1.filter(f => f.every(v => Math.abs(V.leg1[v]) > .6 && Math.abs(X[3 * v]) < .06)));
  return { cross, thighs: intrusion(L, innerFaces.get(s), inner(V, X, 1), inner(V, X, -1)).depth };
}

const rows = [];
for (const stance of ['natural', 'sway']) for (const [style, S] of Object.entries(styles)) for (const band of [32, 36]) for (const [shape, legs] of Object.entries(SHAPES)) {
  const V = withStance(withLegs(withBand(S, band), legs), stance), g = lowerBody(V), tag = `${stance} ${style} ${band} ${shape}`, X = restOf(V).base1;
  assert.ok(g, tag + ': no lower-body tissue');
  assert.equal(lowerBody(V), g, tag + ': built once per body');
  const s = tissue(V), L = V.landmarks, P = V.base1;
  // ---- where it lies ------------------------------------------------------------------------------
  const R = V.reaction, inside = new Uint8Array(V.n1); for (const v of R.lists[1]) inside[v] = 1;
  const m1 = new Uint8Array(V.n1); for (const i of s.active) { assert.ok(inside[i], tag + ': tissue outside the pull reaction\'s reach'); m1[i] = 1; }
  const d3 = reach(V.S3, reach(V.S2, m1).mask);
  // under skin the breasts' writer draws: within the reach of the reaction's offsets there, and off the breasts' tissue
  const far = reachOf(V), breasts = breastsOf(V);
  let wide = 0, beyond = 0, shared = 0, low = Infinity;
  for (const v of d3.list) { if (V.wide3.mask[v]) { wide++; if (!far[v]) beyond++; } if (breasts[v]) shared++; low = Math.min(low, V.base3[3 * v + 1]); }
  assert.equal(beyond, 0, tag + ': the tissue reaches skin the breasts draw beyond what the reaction can draw there');
  assert.equal(shared, 0, tag + ': the lower tissue moves a drawn vertex the breasts\' tissue moves');
  assert.ok(wide > 0, tag + ': no tissue on the belly');
  const knee = Math.max(L.leftKnee.position[1], L.rightKnee.position[1]);
  assert.ok(low > knee, tag + ': the lower tissue reaches below the knees (' + mm(low - knee) + ' mm), toward the feet and the floor');
  let hand = Infinity; const wrist = Math.max(L.leftWrist.position[1], L.rightWrist.position[1]) + .01;
  for (let k = 0; k < V.n1; k++) if (V.arm1[k] > .9 && P[3 * k + 1] < wrist) for (const i of s.active) hand = Math.min(hand, Math.hypot(P[3 * k] - P[3 * i], P[3 * k + 1] - P[3 * i + 1], P[3 * k + 2] - P[3 * i + 2]));
  assert.ok(hand > .03, tag + ': moving tissue within ' + mm(hand) + ' mm of a hand');
  // (on the mirror plane only the front of the belly, from the pubic bone up: the cleft and the crotch stay put)
  const hipY = .5 * (restOf(V).landmarks.leftHip.position[1] + restOf(V).landmarks.rightHip.position[1]);
  for (const i of s.active) assert.ok(Math.abs(X[3 * i]) > .006 || X[3 * i + 1] > hipY - .01 && g.baseN[3 * i + 2] > .5, tag + ': tissue on the mirror plane off the front of the belly');
  // ---- symmetry -------------------------------------------------------------------------------------
  const mirror = mirrorOf(X); let unpaired = 0, dm = 0, dd = 0;
  for (const i of s.active) { const j = mirror(i); if (j < 0) { unpaired++; continue; } dm = Math.max(dm, Math.abs(g.mob[i] - g.mob[j])); dd = Math.max(dd, Math.abs(s.depth[i] - s.depth[j])); }
  const count = [1, -1].map(sd => s.lists[sd].length);
  assert.ok(unpaired <= .01 * s.active.length && dm < .05 && dd < .0005 && Math.abs(count[0] - count[1]) <= .01 * s.active.length,
    tag + ': the two sides differ: ' + JSON.stringify({ unpaired, mobility: dm, depthMm: mm(dd), count }));
  // ---- a press on the crown of the left buttock -----------------------------------------------------------
  const at = crown(V, s), o = 3 * at, n = [g.baseN[o], g.baseN[o + 1], g.baseN[o + 2]], deep = Math.min(.04, .9 * s.give[at], .8 * s.depth[at]);
  const rest0 = crossings(V, s);
  // a fingertip sinking along the inward normal over 0.28 s, as the press tool does (app/input.js)
  let press = 0, peakVolume = 0; const p = s.pos.slice(o, o + 3);
  for (let f = 0, d = 0; f < 60; f++) {
    d = Math.min(deep, d + deep / (.28 * 120)); const r = .02 + .3 * d;
    s.pusher = { x: p[0] - n[0] * (d - r), y: p[1] - n[1] * (d - r), z: p[2] - n[2] * (d - r), r, ax: -n[0], ay: -n[1], az: -n[2], back: d + .02 };
    s.wake(); s.step(1 / 120, mat()); peakVolume = Math.max(peakVolume, volumeError(s));
    press = Math.max(press, -(s.disp[o] * n[0] + s.disp[o + 1] * n[1] + s.disp[o + 2] * n[2]));
  }
  const pressed = crossings(V, s);
  s.pusher = null;
  s.place(mat()); // the browser check (check-soft-lower.mjs) follows the release back to rest
  // ---- a whole hand on it -------------------------------------------------------------------------------------
  const point = { x: s.pos[o], y: s.pos[o + 1], z: s.pos[o + 2] }, normal = { x: n[0], y: n[1], z: n[2] };
  assert.ok(s.beginSqueeze(point, normal, { x: 0, y: -1, z: 0 }, at, true), tag + ': a whole hand finds no hold on the buttock');
  for (let f = 0; f < 60; f++) { s.squeezeTo(0, 0, 0, Math.min(1, f / 40)); s.step(1 / 120, mat()); peakVolume = Math.max(peakVolume, volumeError(s)); }
  const gripped = crossings(V, s);
  s.endSqueeze();
  // ---- the belly and the flanks -----------------------------------------------------------------------------------
  // a fingertip on the belly's midline, where the tissue is deepest: both halves give way alike
  s.place(mat());
  const navel = [...s.active].filter(i => Math.abs(X[3 * i]) < .006 && g.baseN[3 * i + 2] > .5).sort((a, b) => s.depth[b] - s.depth[a])[0];
  assert.ok(navel !== undefined, tag + ': no tissue on the belly\'s midline');
  const bo = 3 * navel, bn = [g.baseN[bo], g.baseN[bo + 1], g.baseN[bo + 2]], bellyDeep = Math.min(.04, .9 * s.give[navel], .8 * s.depth[navel]), bp = s.pos.slice(bo, bo + 3);
  for (let f = 0, d = 0; f < 60; f++) {
    d = Math.min(bellyDeep, d + bellyDeep / (.28 * 120)); const r = .02 + .3 * d;
    s.pusher = { x: bp[0] - bn[0] * (d - r), y: bp[1] - bn[1] * (d - r), z: bp[2] - bn[2] * (d - r), r, ax: -bn[0], ay: -bn[1], az: -bn[2], back: d + .02 };
    s.wake(); s.step(1 / 120, mat()); peakVolume = Math.max(peakVolume, volumeError(s));
  }
  const sunk = sd => { let m = 0; for (const i of s.lists[sd]) if (Math.abs(X[3 * i]) > .006) m = Math.max(m, -(s.disp[3 * i] * bn[0] + s.disp[3 * i + 1] * bn[1] + s.disp[3 * i + 2] * bn[2])); return m; };
  const bellyPress = -(s.disp[bo] * bn[0] + s.disp[bo + 1] * bn[1] + s.disp[bo + 2] * bn[2]), halves = [sunk(1), sunk(-1)], bellyPressed = crossings(V, s);
  s.pusher = null; s.place(mat());
  assert.ok(bellyPress > .003, tag + ': a press must sink into the belly (' + mm(bellyPress) + ' mm)');
  assert.ok(Math.abs(halves[0] - halves[1]) < .1 * Math.max(...halves) + .0003, tag + ': a press on the belly\'s midline sinks ' + mm(halves[0]) + ' mm on the left, ' + mm(halves[1]) + ' mm on the right');
  // a whole hand on the belly, and on the crest of the left flank
  const crest = [...s.lists[1]].filter(i => X[3 * i + 1] > hipY + .11 && g.baseN[3 * i] > .7).sort((a, b) => s.depth[b] - s.depth[a])[0];
  assert.ok(crest !== undefined, tag + ': no tissue on the flank');
  for (const [what, i] of [['belly', navel], ['flank', crest]]) {
    const q = 3 * i;
    // (seated as the app seats it: lying down the body, turned about the skin's normal until it finds its hold; app/input.js)
    const n = { x: g.baseN[q], y: g.baseN[q + 1], z: g.baseN[q + 2] }, point = { x: s.pos[q], y: s.pos[q + 1], z: s.pos[q + 2] };
    assert.ok([0, .15, -.15, .35, -.35, .6, -.6].some(turn => s.beginSqueeze(point, n, turned(n, turn), i, true)), tag + ': a whole hand finds no hold on the ' + what);
    for (let f = 0; f < 60; f++) { s.squeezeTo(0, 0, 0, Math.min(1, f / 40)); s.step(1 / 120, mat()); peakVolume = Math.max(peakVolume, volumeError(s)); }
    const c = crossings(V, s); bellyPressed.cross = Math.max(bellyPressed.cross, c.cross); bellyPressed.thighs = Math.max(bellyPressed.thighs, c.thighs);
    s.endSqueeze(); s.place(mat());
  }
  // ---- a bounce (as figure.js moves the body), then until asleep --------------------------------------------
  s.place(mat()); s.awake = 0;
  let y = 0, v = .55, swing = 0, after = 0, frames = 0, bounced = { cross: 0, thighs: 0 };
  for (; frames < 1200; frames++) {
    v += (-y * 160 - v * 9) / 120; y += v / 120; if (y < 0) { y = 0; v = 0; }
    if (Math.abs(v) > 1e-3) s.wake(1);
    if (!s.step(1 / 120, mat(y))) break;
    let m = 0; for (const i of s.active) m = Math.max(m, Math.hypot(s.disp[3 * i], s.disp[3 * i + 1], s.disp[3 * i + 2]));
    swing = Math.max(swing, m); if (frames > 240) after = Math.max(after, m);
    if (frames % 4 === 0) peakVolume = Math.max(peakVolume, volumeError(s));
    if (frames % 8 === 0) { const c = crossings(V, s); bounced = { cross: Math.max(bounced.cross, c.cross), thighs: Math.max(bounced.thighs, c.thighs) }; }
  }
  assert.ok(press > .005, tag + ': a press must sink into the buttock (' + mm(press) + ' mm)');
  assert.ok(peakVolume < .01, tag + ': the tissue lost ' + (100 * peakVolume).toFixed(2) + ' % of its volume');
  assert.ok(swing > .003 && swing < .03, tag + ': a bounce must swing the tissue by millimetres, not centimetres (' + mm(swing) + ' mm)');
  assert.ok(frames < 600 && after < .0015, tag + ': the swing must decay and fall asleep (asleep after ' + (frames / 120).toFixed(1) + ' s, ' + mm(after) + ' mm left after 2 s)');
  for (const [what, c] of [['press', pressed], ['grip', gripped], ['belly', bellyPressed], ['bounce', bounced]]) {
    assert.ok(c.cross <= 0, tag + ' ' + what + ': tissue crossed the mirror plane by ' + mm(c.cross) + ' mm');
    assert.ok(c.thighs <= rest0.thighs + .0001, tag + ' ' + what + ': the thighs pass into each other by ' + mm(c.thighs) + ' mm (at rest ' + mm(rest0.thighs) + ')');
  }
  let buttock = 0, thigh = 0, nb = 0, nt = 0;
  const Ln = restOf(V).landmarks;
  for (const i of s.active) { if (X[3 * i + 2] < -.04 && X[3 * i + 1] > Ln.leftHip.position[1] - .12) { buttock += s.depth[i]; nb++; } else if (X[3 * i + 1] < Ln.leftHip.position[1] - .12) { thigh += s.depth[i]; nt++; } }
  // (the belly: the front within 8 cm of the mirror plane; the flanks: from 11 cm over the hip joints, where no other tissue is)
  let belly = 0, flank = 0, nw = 0, nf = 0;
  for (const i of s.active) { if (X[3 * i + 1] > hipY + .02 && Math.abs(X[3 * i]) < .08 && g.baseN[3 * i + 2] > .5) { belly += s.depth[i]; nw++; } else if (X[3 * i + 1] > hipY + .11 && Math.abs(X[3 * i]) > .09) { flank += s.depth[i]; nf++; } }
  rows.push({ stance, style, band, shape, legs, active: s.active.length, buttock: buttock / nb, thigh: thigh / nt, belly: belly / nw, flank: flank / nf, bellyPress, press, swing, sleep: frames / 120, volume: peakVolume, hand });
}
// ---- fuller is deeper ------------------------------------------------------------------------------------------
for (const stance of ['natural', 'sway']) for (const style of Object.keys(styles)) for (const band of [32, 36]) {
  const at = shape => rows.find(r => r.stance === stance && r.style === style && r.band === band && r.shape === shape);
  assert.ok(at('all -1').buttock < at('zero').buttock && at('zero').buttock < at('all +1').buttock, style + ' ' + band + ': fuller buttocks must carry deeper tissue');
  assert.ok(at('all -1').thigh < at('zero').thigh && at('zero').thigh < at('all +1').thigh, style + ' ' + band + ': fuller thighs must carry deeper tissue');
  assert.ok(at('buttocks +1 thigh -1').buttock > at('zero').buttock && at('buttocks +1 thigh -1').thigh < at('zero').thigh, style + ' ' + band + ': the buttock and thigh sliders act on their own tissue');
  for (const part of ['belly', 'flank']) assert.ok(at('waist -1')[part] < at('zero')[part] && at('zero')[part] < at('waist +1')[part], style + ' ' + band + ': a fuller ' + part + ' must carry deeper tissue');
  assert.ok(at('belly +1 flank -1').belly > at('zero').belly && at('belly +1 flank -1').flank < at('zero').flank, style + ' ' + band + ': the belly and flank sliders act on their own tissue');
  assert.ok(at('waist +1').bellyPress > at('zero').bellyPress && at('zero').bellyPress > at('waist -1').bellyPress, style + ' ' + band + ': a fuller belly must give further under a fingertip');
}
console.log('stance   style    band shape                  active  depth buttock/thigh  belly/flank       press  on belly   swing  asleep  volume');
for (const r of rows) console.log(r.stance.padEnd(9) + r.style.padEnd(9) + String(r.band).padEnd(5) + r.shape.padEnd(23) + String(r.active).padStart(6) + ('  ' + mm(r.buttock) + ' / ' + mm(r.thigh) + ' mm').padEnd(19) + (mm(r.belly) + ' / ' + mm(r.flank) + ' mm').padEnd(17) + (mm(r.press) + ' mm').padStart(9) + (mm(r.bellyPress) + ' mm').padStart(9) + (mm(r.swing) + ' mm').padStart(9) + (r.sleep.toFixed(1) + ' s').padStart(8) + ((100 * r.volume).toFixed(3) + ' %').padStart(9));
console.log('ok: ' + rows.length + ' bodies (2 stances × 3 styles × 2 bands × ' + Object.keys(SHAPES).length + ' lower-body shapes)');
