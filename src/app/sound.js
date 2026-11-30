// Sound synthesized from the simulation: fabric drawn taut under the hand, tearing, the snap of released
// elastic, cloth landing on the floor. No samples: noise, filters and envelopes in Web Audio.
// Three layers, kept apart:
//   1. voices: pure functions from physical quantities to synthesis parameters (no Web Audio; checked directly)
//   2. Synth: the node graph on any BaseAudioContext (live, or an OfflineAudioContext for renders)
//   3. listen / setSound / soundFrame: read the figure once a frame and drive the live Synth.
// Off by default. The AudioContext exists only between the user switching sound on and off; while it
// is off soundFrame returns at once. A hidden or unfocused page is muted.
import * as figure from './figure.js';
import { FLOOR_Y } from '../human.js';

// ---- 1. voices: physics → parameters -------------------------------------------------
const clamp01 = v => Math.min(1, Math.max(0, v));
// How fast the hand drags material along the body, m/s → 0..1.
export const slide = speed => 1 - Math.exp(-Math.max(0, speed) / .18);
// Fabric character. f0/octaves: the noise band and how far it climbs as the fabric goes taut;
// rate: crackle grains per second, slack → taut; bed/grit: steady hiss against grain crackle.
export const FABRICS = {
  nylon:  { level: .42, f0: 2600, octaves: 1.3, q0: 1.2, q1: 2.6, rate: [120, 340], bed: .8, grit: .45 },  // fine, even, a dry hiss
  cotton: { level: .62, f0: 620,  octaves: 1.6, q0: .7,  q1: 1.4, rate: [16, 70],   bed: .35, grit: 1.2 }, // soft, rough rustle
  lace:   { level: .52, f0: 1050, octaves: 1.5, q0: .9,  q1: 1.8, rate: [26, 120],  bed: .22, grit: 1.6 }, // open mesh: sparse, crisp ticks
};
// Material under the hand: louder the faster it slides and the harder it is stretched; the band climbs with tension.
export function stretchVoice(material, tension, speed) {
  const m = FABRICS[material], t = clamp01(tension), v = slide(speed);
  return { gain: m.level * v * (.3 + .7 * t), freq: m.f0 * 2 ** (m.octaves * t), q: m.q0 + m.q1 * t,
    rate: m.rate[0] + (m.rate[1] - m.rate[0]) * t, bed: m.bed, grit: m.grit };
}
// A tear. speed: how fast the hand was moving as it gave (m/s); size: how much gave (1 = a seam, or one step of a run).
// Faster: shorter, denser, brighter and louder. Larger: longer and louder.
const TEARS = {
  nylon:  { f0: 3200, duration: .30, grains: 900, grain: .0006, bed: .25 }, // a run zips through the knit
  cotton: { f0: 1300, duration: .42, grains: 420, grain: .0018, bed: .55 }, // stitches popping along a seam
  lace:   { f0: 1900, duration: .36, grains: 520, grain: .0011, bed: .35 },
  peel:   { f0: 900,  duration: .22, grains: 160, grain: .0025, bed: .45 }, // fabric unsticking from skin
};
export function tearVoice(material, speed, size = 1) {
  const m = TEARS[material], s = 1 - Math.exp(-Math.max(0, speed) / .35), k = 1 - Math.exp(-Math.max(0, size));
  return { duration: m.duration * (1.3 - .75 * s) * (.55 + .45 * k), density: m.grains * (.35 + 1.4 * s), freq: m.f0 * 2 ** (1.1 * s),
    q: .8 + .9 * s, gain: (.2 + .8 * s) * (.35 + .65 * k), grain: m.grain, bed: m.bed };
}
// Released elastic slapping back. energy: the tension it was let go at (0..1).
const SNAPS = {
  nylon:  { level: .45, f0: 1800, decay: .030, thump: 0,   body: 0 },
  cotton: { level: .75, f0: 1100, decay: .045, thump: 150, body: .55 }, // a waistband or strap landing on skin
  lace:   { level: .6,  f0: 1500, decay: .035, thump: 170, body: .4 },
  skin:   { level: .35, f0: 420,  decay: .050, thump: 95,  body: .8 },  // pinched skin falling back
  clasp:  { level: .45, f0: 3600, decay: .008, thump: 0,   body: 0, click: true }, // hook or tie letting go
};
export function snapVoice(material, energy) {
  const m = SNAPS[material], e = clamp01(energy);
  return { gain: m.level * Math.sqrt(e), freq: m.f0 * 2 ** (1.4 * e), decay: m.decay * (1.3 - .5 * e), thump: m.thump,
    thumpGain: m.body * e, click: Boolean(m.click) };
}
// Cloth landing. impact: summed landing speed per vertex of the garment (m/s, ~0..1 for a dropped garment).
export function landVoice(impact) {
  const e = 1 - Math.exp(-Math.max(0, impact) / .25);
  return { gain: .55 * e, freq: 240 + 560 * e, decay: .07 + .09 * e };
}
// Nothing worth playing.
export const AUDIBLE = .004;
export function isSilent(signals) {
  return !signals.events.length && Object.entries(signals.stretch).every(([m, s]) => !s || stretchVoice(m, s.tension, s.speed).gain < AUDIBLE);
}

// ---- 2. synthesis --------------------------------------------------------------------
function random(seed) { // mulberry32: renders are reproducible
  return () => { seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
}
const CRACKLE = 40; // grains per second in the crackle loop at playback rate 1

export class Synth {
  constructor(ctx, seed = 1) {
    this.ctx = ctx; this.rand = random(seed); this.played = { tear: 0, snap: 0, land: 0 }; this.live = new Set();
    const rate = ctx.sampleRate, noise = ctx.createBuffer(1, 2 * rate, rate), crackle = ctx.createBuffer(1, 2 * rate, rate);
    const n = noise.getChannelData(0), c = crackle.getChannelData(0);
    for (let i = 0; i < n.length; i++) n[i] = 2 * this.rand() - 1;
    // sparse positive grains: the amplitude modulator that turns a hiss into a rustle
    for (let t = 0; t < 2; t += -Math.log(1 - this.rand()) / CRACKLE) {
      const at = Math.floor(t * rate), a = .4 + 1.2 * this.rand(), len = Math.floor(.004 * rate);
      for (let j = 0; j < len && at + j < c.length; j++) c[at + j] += a * Math.exp(-j / (.0012 * rate));
    }
    this.noise = noise; this.crackle = crackle;
    this.out = ctx.createGain();
    const limit = ctx.createDynamicsCompressor();
    limit.threshold.value = -16; limit.knee.value = 10; limit.ratio.value = 5; limit.attack.value = .002; limit.release.value = .12;
    this.out.connect(limit).connect(ctx.destination);
    this.fixed = [this.out, limit];
    this.voices = Object.fromEntries(Object.keys(FABRICS).map(m => [m, this.stretchNode(m)]));
  }
  loop(buffer, rate = 1) {
    const s = this.ctx.createBufferSource(); s.buffer = buffer; s.loop = true; s.playbackRate.value = rate;
    s.start(0, this.rand() * buffer.duration); this.fixed.push(s); return s;
  }
  stretchNode(material) {
    const ctx = this.ctx, f = FABRICS[material];
    const band = ctx.createBiquadFilter(); band.type = 'bandpass'; band.frequency.value = f.f0; band.Q.value = f.q0;
    // a bandpass alone leaves white noise's upper octaves loud; roll them off above the band
    const soften = ctx.createBiquadFilter(); soften.type = 'lowpass'; soften.frequency.value = 2.5 * f.f0; soften.Q.value = .5;
    const grit = ctx.createGain(); grit.gain.value = f.bed;        // bed + grit · crackle
    const depth = ctx.createGain(); depth.gain.value = f.grit;
    const level = ctx.createGain(); level.gain.value = 0;
    const grains = this.loop(this.crackle, f.rate[0] / CRACKLE);
    this.loop(this.noise).connect(band).connect(soften).connect(grit).connect(level).connect(this.out);
    grains.connect(depth).connect(grit.gain);
    this.fixed.push(band, soften, grit, depth, level);
    return { level, band, soften, grains, last: { gain: 0 } };
  }
  // Apply one frame of signals at context time t.
  frame(signals, t) {
    for (const [material, v] of Object.entries(this.voices)) {
      const s = signals.stretch[material], p = s ? stretchVoice(material, s.tension, s.speed) : null, gain = p && p.gain >= AUDIBLE ? p.gain : 0;
      if (gain === 0 && v.last.gain === 0) continue;
      v.level.gain.setTargetAtTime(gain, t, gain > v.last.gain ? .025 : .06);
      if (gain) {
        v.band.frequency.setTargetAtTime(p.freq, t, .04); v.band.Q.setTargetAtTime(p.q, t, .04); v.soften.frequency.setTargetAtTime(2.5 * p.freq, t, .04);
        v.grains.playbackRate.setTargetAtTime(p.rate / CRACKLE, t, .04);
      }
      v.last.gain = gain;
    }
    for (const e of signals.events) {
      if (e.type === 'tear') this.tear(tearVoice(e.material, e.speed, e.size), t);
      else if (e.type === 'snap') this.snap(snapVoice(e.material, e.energy), t);
      else if (e.type === 'land') this.land(landVoice(e.impact), t);
    }
  }
  // A one-shot: buffer → filters → gain → out, cleaned up when it ends.
  shot(buffer, filters, gain, t) {
    const ctx = this.ctx, src = ctx.createBufferSource(), level = ctx.createGain();
    src.buffer = buffer; level.gain.value = gain;
    let node = src; for (const f of filters) node = node.connect(f);
    node.connect(level).connect(this.out);
    const parts = [src, ...filters, level]; this.live.add(parts);
    src.onended = () => { for (const p of parts) p.disconnect(); this.live.delete(parts); };
    src.start(t);
  }
  filter(type, frequency, Q = .7) { const f = this.ctx.createBiquadFilter(); f.type = type; f.frequency.value = frequency; f.Q.value = Q; return f; }
  tear(p, t) {
    if (p.gain < AUDIBLE) return;
    this.played.tear++;
    const rate = this.ctx.sampleRate, len = Math.ceil((p.duration + .03) * rate), buf = this.ctx.createBuffer(1, len, rate), d = buf.getChannelData(0);
    const env = x => x < 0 ? 0 : x > 1 ? 0 : Math.min(1, x / .07) * (1 - x) ** .6;
    // the rip: a background of torn fibre plus a Poisson train of popping threads, denser mid-tear
    for (let i = 0; i < len; i++) d[i] = p.bed * .35 * env(i / rate / p.duration) * (2 * this.rand() - 1);
    for (let x = 0; x < p.duration;) {
      x += -Math.log(1 - this.rand()) / (p.density * (.25 + env(x / p.duration)));
      const at = Math.floor(x * rate), a = (.35 + .65 * this.rand()) * env(x / p.duration), g = p.grain * (.5 + this.rand());
      for (let j = 0, m = Math.ceil(4 * g * rate); j < m && at + j < len; j++) d[at + j] += a * Math.exp(-j / (g * rate)) * (2 * this.rand() - 1);
    }
    normalize(d, .9);
    this.shot(buf, [this.filter('bandpass', p.freq, p.q), this.filter('lowpass', 2.5 * p.freq, .5), this.filter('highpass', 300)], p.gain, t);
  }
  snap(p, t) {
    if (p.gain < AUDIBLE) return;
    this.played.snap++;
    const rate = this.ctx.sampleRate, len = Math.ceil(6 * p.decay * rate), buf = this.ctx.createBuffer(1, len, rate), d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.min(1, i / (.0004 * rate)) * Math.exp(-i / (p.decay * rate)) * (2 * this.rand() - 1);
    this.shot(buf, [this.filter(p.click ? 'highpass' : 'lowpass', p.freq, p.click ? 1.4 : .9)], p.gain, t);
    if (p.thumpGain > 0) { // the slap's low body: a damped thud through the skin
      const tl = Math.ceil(.12 * rate), thud = this.ctx.createBuffer(1, tl, rate), q = thud.getChannelData(0);
      for (let i = 0; i < tl; i++) q[i] = Math.sin(2 * Math.PI * p.thump * i / rate * (1 - .25 * i / tl)) * Math.min(1, i / (.001 * rate)) * Math.exp(-i / (.028 * rate));
      this.shot(thud, [], .5 * p.thumpGain * p.gain, t);
    }
  }
  land(p, t) {
    if (p.gain < AUDIBLE) return;
    this.played.land++;
    const rate = this.ctx.sampleRate, len = Math.ceil(4 * p.decay * rate), buf = this.ctx.createBuffer(1, len, rate), d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.min(1, i / (.004 * rate)) * Math.exp(-i / (p.decay * rate)) * (2 * this.rand() - 1);
    this.shot(buf, [this.filter('lowpass', p.freq)], p.gain, t);
    this.shot(buf, [this.filter('bandpass', 1700, 1.2)], .12 * p.gain, t + .012); // the fabric folding over itself
  }
  mute(muted, t) { this.out.gain.setTargetAtTime(muted ? 0 : 1, t, .02); }
  dispose() {
    for (const parts of this.live) for (const p of parts) { try { p.stop?.(); } catch { /* not started */ } p.disconnect(); }
    for (const n of this.fixed) { try { n.stop?.(); } catch { /* not a source */ } n.disconnect(); }
    this.live.clear();
  }
}
function normalize(d, peak) { let m = 0; for (const v of d) m = Math.max(m, Math.abs(v)); if (m > 0) for (let i = 0; i < d.length; i++) d[i] *= peak / m; }

// ---- 3. listening to the figure ----------------------------------------------------
// listen(dt): one frame's signals from the figure, diffed against the previous call.
//   { stretch: { nylon|cotton|lace: { tension, speed } | null }, events: [{ type:'tear'|'snap'|'land', ... }] }
// Sources: figure.held (what the hand pulls and how hard), the garments' own tear counters and states,
// and landing impacts of loose garments. Reading only.
let memo = new WeakMap(), clock = 0, last = null, slideSpeed = 0, handSpeed = 0;
export function resetListening() { memo = new WeakMap(); clock = 0; last = null; slideSpeed = handSpeed = 0; }
const materialOf = layer => layer.hose ? 'nylon' : layer.lace ? 'lace' : 'cotton';
export function listen(dt) {
  clock += dt;
  const out = { stretch: { nylon: null, cotton: null, lace: null }, events: [] }, h = figure.held;
  // relative to the body: how fast the held material slides (friction) and how fast the hand moves (a yank)
  if (h && last?.kind === h.kind && dt > 0) {
    const k = 1 - Math.exp(-dt / .04);
    slideSpeed += (h.at.distanceTo(last.at) / dt - slideSpeed) * k; handSpeed += (h.hand.distanceTo(last.hand) / dt - handSpeed) * k;
  } else slideSpeed = handSpeed = 0;
  if (h) { last ??= { at: h.at.clone(), hand: h.hand.clone() }; last.kind = h.kind; last.at.copy(h.at); last.hand.copy(h.hand); } else last = null;
  if (h && h.material in out.stretch) out.stretch[h.material] = { tension: h.tension, speed: slideSpeed };

  const H = figure.H, ground = y => y - H.floorY < .012 || !H.fullBody && Math.abs(y - FLOOR_Y) < .012;
  for (const layer of figure.legwear.values()) {
    let m = memo.get(layer);
    const faces = layer.damageFaces.size;
    if (!m) memo.set(layer, m = { tears: layer.tears, faces, gripped: layer.gripped, tension: 0 });
    if (layer.mesh.visible) {
      const material = materialOf(layer), tears = layer.tears - m.tears, opened = faces - m.faces;
      if (tears > 0 || opened > 0) out.events.push({ type: 'tear', material, speed: handSpeed, size: layer.hose ? Math.max(tears, opened / 2) : tears });
      if (m.gripped && !layer.gripped && layer.state !== 'detached') out.events.push({ type: 'snap', material, energy: m.tension });
      if (layer.state === 'detached' && (layer.freeAwake || layer.gripped)) landing(m, layer.pos, layer.mesh.matrixWorld.elements, ground, dt, out.events);
      else m.heights = null;
    }
    m.tears = layer.tears; m.faces = faces; m.gripped = layer.gripped;
    m.tension = layer.gripped && h?.kind === 'legwear' ? h.tension : 0;
  }
  const bra = figure.bra;
  if (bra) {
    let m = memo.get(bra);
    if (!m) memo.set(bra, m = { state: bra.state, seam: bra.seamOpen, pins: Boolean(bra.pins), attached: -1, tension: 0 });
    let attached = m.attached;
    if (bra.pins || m.pins || bra.state !== m.state) { attached = 0; for (let k = 0; k < bra.n; k++) attached += bra.attached[k]; }
    if (bra.pins && m.attached > attached) out.events.push({ type: 'tear', material: 'peel', speed: handSpeed, size: 14 * (m.attached - attached) / bra.n });
    if (bra.seamOpen && !m.seam) out.events.push({ type: 'snap', material: 'clasp', energy: .7 });
    const fabric = bra.G.alphaMode === 'lace' ? 'lace' : 'cotton';
    if (m.pins && !bra.pins && bra.state !== 'off') out.events.push({ type: 'snap', material: fabric, energy: m.tension }); // a strap let go
    if (m.pins && bra.state === 'off' && m.state !== 'off') out.events.push({ type: 'snap', material: fabric, energy: Math.max(.4, m.tension) }); // the band springs loose
    if (bra.state === 'off' && bra.awake > 0) landing(m, bra.pos, null, ground, dt, out.events); else m.heights = null;
    Object.assign(m, { state: bra.state, seam: bra.seamOpen, pins: Boolean(bra.pins), attached, tension: h?.kind === 'bra' ? h.tension : 0 });
  }
  for (const soft of [figure.soft, figure.low]) if (soft) {
    let m = memo.get(soft);
    const pinched = Boolean(soft.pins && !soft.squeeze);
    if (!m) memo.set(soft, m = { pinched, tension: 0 });
    if (m.pinched && !pinched) out.events.push({ type: 'snap', material: 'skin', energy: m.tension });
    m.pinched = pinched; m.tension = h?.kind === 'skin' ? h.tension : 0;
  }
  return out;
}
// Vertices of a falling garment that stop dead at the ground this frame, summed into one soft landing
// at most every 70 ms. positions are local to matrix (world when matrix is null).
function landing(m, P, e, ground, dt, events) {
  const n = P.length / 3;
  if (!m.heights || m.heights.length !== 2 * n) { m.heights = new Float32Array(2 * n).fill(NaN); m.impact = 0; m.landed = -1; }
  if (!(dt > 0)) return;
  const Y = m.heights;
  for (let i = 0; i < n; i++) {
    const o = 3 * i, y = e ? e[1] * P[o] + e[5] * P[o + 1] + e[9] * P[o + 2] + e[13] : P[o + 1];
    const v = (y - Y[2 * i]) / dt, before = Y[2 * i + 1];
    if (before < -.25 && v > .3 * before && ground(y)) m.impact -= before / n; // was falling, has stopped, on the ground
    Y[2 * i] = y; Y[2 * i + 1] = Number.isFinite(v) ? v : 0;
  }
  if (m.impact > .004 && clock - m.landed > .07) { events.push({ type: 'land', impact: m.impact }); m.impact = 0; m.landed = clock; }
}

// ---- the switch ------------------------------------------------------------------------
let ctx = null, synth = null, muted = false;
export const isOn = () => Boolean(synth);
export const context = () => ctx;
export const liveSynth = () => synth;
// Switch sound on (must run inside a user gesture) or off. Returns whether it is on.
export function setSound(on) {
  if (on && !synth) {
    const Context = globalThis.AudioContext ?? globalThis.webkitAudioContext;
    if (!Context) return false;
    try { ctx = new Context({ latencyHint: 'interactive' }); synth = new Synth(ctx, Date.now() | 0); }
    catch (error) { console.warn('Sound unavailable', error); ctx?.close?.().catch(() => {}); ctx = synth = null; return false; }
    resetListening(); muted = false; ctx.resume?.().catch(() => {});
  } else if (!on && synth) {
    synth.dispose(); ctx.close().catch(() => {}); ctx = synth = null;
  }
  return isOn();
}
// Once a frame from the loop, after the fixed steps. Costs nothing while sound is off.
export function soundFrame(dt) {
  if (!synth) return;
  const signals = listen(dt);
  if (!muted) synth.frame(signals, ctx.currentTime);
}
function setMuted(next) {
  if (!synth || next === muted) return;
  muted = next; synth.mute(muted, ctx.currentTime);
  (muted ? ctx.suspend() : ctx.resume()).catch(() => {});
}
document.addEventListener('visibilitychange', () => setMuted(document.hidden));
addEventListener('blur', () => setMuted(true));
addEventListener('focus', () => setMuted(document.hidden));
