// Start the preview, then run node tools/check-sound.mjs [URL]. Requires Node 22+ and a local Chrome.
// Checks the synthesized sound (src/app/sound.js) in the real page:
//   - with sound off no AudioContext is ever created, through pulls, a tear and a bounce;
//   - the physics → synthesis mappings are monotonic (tension, slide speed, tear speed and size, snap energy, impact);
//   - an idle Synth renders silence;
//   - real tears, releases and landings in the simulation reach the matching Synth calls;
//   - the switch creates one context on click, survives a headless page without an audio device, mutes on blur,
//     and closes the context when switched off.
// Writes offline renders of recorded simulation traces to .shots/sound/*.wav (SOUND_DIR overrides) for listening.
import assert from 'node:assert/strict';
import { AWAKE } from './chrome.mjs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const url = process.argv.slice(2).find(a => !a.startsWith('--')) ?? 'http://localhost:5178/';
const outDir = process.env.SOUND_DIR ?? path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), '.shots', 'sound');
const profile = await mkdtemp(path.join(tmpdir(), 'corpus-sound-'));
const exe = process.env.CHROME_PATH ?? (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'google-chrome');
const browser = spawn(exe, ['--headless', ...AWAKE, '--no-first-run', '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'], { stdio: 'ignore' });
const exited = once(browser, 'close');
let socket;
try {
  let port;
  for (let attempt = 0; attempt < 100 && !port; attempt++) {
    try { port = (await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]; } catch { await pause(50); }
  }
  assert.ok(port, 'Chrome did not open its debugging socket');
  const pages = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
  socket = new WebSocket(pages.find(p => p.type === 'page').webSocketDebuggerUrl);
  await once(socket, 'open');
  const pending = new Map(), errors = []; let seq = 0;
  socket.addEventListener('message', ({ data }) => {
    const reply = JSON.parse(data);
    if (reply.method === 'Runtime.exceptionThrown') errors.push(reply.params.exceptionDetails.exception?.description ?? reply.params.exceptionDetails.text);
    const resolve = pending.get(reply.id);
    if (resolve) { pending.delete(reply.id); resolve(reply); }
  });
  async function call(method, params = {}) {
    const id = ++seq, result = new Promise(resolve => pending.set(id, resolve));
    socket.send(JSON.stringify({ id, method, params })); const reply = await result;
    if (reply.error) throw Error(reply.error.message); return reply.result;
  }
  async function evaluate(expression) {
    const result = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true });
    if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  }
  await call('Page.enable'); await call('Runtime.enable');
  await call('Emulation.setDeviceMetricsOverride', { width: 1120, height: 800, deviceScaleFactor: 1, mobile: false });
  // Count every AudioContext the page constructs; drive frames by hand.
  await call('Page.addScriptToEvaluateOnNewDocument', { source: `
    window.__audioContexts = 0;
    if (window.AudioContext) { const Base = window.AudioContext; window.AudioContext = class extends Base { constructor(...a) { super(...a); window.__audioContexts++; } }; }
    window.webkitAudioContext = undefined;
    let clock = 0; const queue = []; window.requestAnimationFrame = fn => queue.push(fn); window.stepScreen = () => { clock += 1000 / 60; queue.splice(0).forEach(fn => fn(clock)); };` });
  await call('Page.navigate', { url }); const deadline = Date.now() + 45000;
  while (!await evaluate('Boolean(window.__lab)')) { if (Date.now() > deadline) throw Error('Model failed to load. ' + errors.join('; ')); await pause(100); }
  await evaluate('window.stepScreen(); document.querySelector("#closePanel").click(); window.stepScreen()');
  await evaluate('(' + setupSoundProbe.toString() + ')()');
  const mouse = (type, point) => call('Input.dispatchMouseEvent', { type: { down: 'mousePressed', move: 'mouseMoved', up: 'mouseReleased' }[type], ...point, button: 'left', buttons: type === 'up' ? 0 : 1, clickCount: 1 });

  // ---- pure mappings ----
  const mapping = await evaluate('soundProbe.mappings()');
  for (const [name, ok] of Object.entries(mapping)) assert.ok(ok, 'mapping: ' + name);
  console.log('mappings monotonic:', Object.keys(mapping).length, 'properties');
  const idle = await evaluate('soundProbe.renderIdle()');
  assert.equal(idle.peak, 0, 'An idle Synth must render exact silence. ' + JSON.stringify(idle));
  console.log('idle synth renders silence:', JSON.stringify(idle));

  // ---- recorded simulation traces (sound switched off throughout) ----
  // pull(id, depth below the top, metres sideways, metres up, moves, fixed steps per move, steps to hold after)
  async function pull(name, id, drop, metres, rise, moves, ticks, hold = 6, after = 90) {
    await evaluate(`soundProbe.wear(${JSON.stringify(id)})`);
    const pt = await evaluate(`soundProbe.target(${JSON.stringify(id)},${drop})`);
    await evaluate('soundProbe.begin()');
    await mouse('down', pt); await evaluate('soundProbe.advance(2)');
    let end = pt;
    for (let i = 1; i <= moves; i++) {
      end = { x: pt.x + metres * pt.px * i / moves, y: pt.y - rise * pt.px * i / moves };
      await mouse('move', end); await evaluate(`soundProbe.advance(${ticks})`);
    }
    await evaluate(`soundProbe.advance(${hold})`);
    await mouse('up', end);
    await evaluate(`soundProbe.advance(${after})`);
    return evaluate(`soundProbe.end(${JSON.stringify(name)},${JSON.stringify(id)})`);
  }
  await evaluate('document.querySelector("#toolPinch").click(); document.querySelector("[data-frame=lower]").click(); __lab.tick(3,1/120)');
  const runs = {};
  runs.slow = await pull('stocking-slow-pull', 'sheer-stockings', .28, .10, .015, 30, 8, 30, 120);
  runs.fast = await pull('stocking-fast-tear', 'sheer-stockings', .28, .26, .02, 6, 2, 20, 120);
  runs.snap = await pull('waistband-snap', 'sport-briefs', .059, .11, .012, 12, 4, 20, 120);
  runs.seam = await pull('briefs-seam-tear', 'sport-briefs', .059, .22, .022, 10, 3, 24, 100);
  runs.drop = await pull('briefs-tear-and-drop', 'french-briefs', .059, .40, .035, 14, 3, 10, 260);
  runs.belt = await pull('garter-strap-snap', 'suspender-belt', .059, .26, .012, 12, 3, 20, 120);
  for (const [k, r] of Object.entries(runs)) console.log(k, JSON.stringify(r.summary));
  assert.equal(await evaluate('window.__audioContexts'), 0, 'Sound is off: no AudioContext may exist');
  assert.equal(await evaluate('__lab.sound.isOn()'), false);

  // Each physical event reached its synthesis call, and only then.
  const s = Object.fromEntries(Object.entries(runs).map(([k, r]) => [k, r.summary]));
  assert.ok(s.slow.tears === 0 && s.slow.played.tear === 0, 'A gentle stocking pull must neither tear nor sound a tear. ' + JSON.stringify(s.slow));
  assert.ok(s.slow.stretchPeak > .01 && s.slow.played.snap === 1, 'A gentle pull must sound the stretched nylon and its release. ' + JSON.stringify(s.slow));
  assert.ok(s.fast.tears > 0 && s.fast.played.tear >= 1 && s.fast.tearEvents === s.fast.played.tear, 'Each stocking tear must play a tear. ' + JSON.stringify(s.fast));
  assert.ok(s.fast.tearSpeed > s.slow.handSpeedPeak, 'A yank must tear faster than a slow pull moves. ' + JSON.stringify([s.fast, s.slow]));
  assert.ok(s.snap.tears === 0 && s.snap.played.snap === 1 && s.snap.played.tear === 0, 'Letting go of a stretched waistband is one snap. ' + JSON.stringify(s.snap));
  assert.ok(s.seam.openSeams === 1 && s.seam.played.tear === 1, 'Opening one side seam is one tear. ' + JSON.stringify(s.seam));
  assert.ok(s.drop.state === 'detached' && s.drop.played.tear >= 2 && s.drop.played.land >= 1, 'Torn off and dropped briefs must tear and land. ' + JSON.stringify(s.drop));
  assert.ok(s.belt.played.snap === 1, 'Released garter strap must snap. ' + JSON.stringify(s.belt));
  for (const r of Object.values(runs)) assert.ok(r.summary.finite, 'Rendered samples must be finite');

  // The renders for listening.
  await mkdir(outDir, { recursive: true });
  for (const r of Object.values(runs)) {
    const file = path.join(outDir, r.name + '.wav');
    await writeFile(file, Buffer.from(r.wav, 'base64'));
    console.log('wrote', file, (r.summary.seconds).toFixed(2) + ' s, peak ' + r.summary.peakDb.toFixed(1) + ' dBFS');
  }

  // ---- the switch ----
  const toggled = await evaluate(`(async () => {
    const button = document.querySelector('#sound');
    const before = button.getAttribute('aria-pressed');
    button.click();
    const ctx = __lab.sound.context(), made = window.__audioContexts, pressed = button.getAttribute('aria-pressed');
    for (let i = 0; i < 20; i++) { __lab.tick(2, 1/120); }
    await new Promise(r => setTimeout(r, 100)); const running = ctx.state;
    dispatchEvent(new Event('blur')); await new Promise(r => setTimeout(r, 300));
    const blurred = ctx.state;
    dispatchEvent(new Event('focus')); await new Promise(r => setTimeout(r, 50));
    button.click(); await new Promise(r => setTimeout(r, 300));
    return { before, made, pressed, on: Boolean(ctx), running, blurred, after: button.getAttribute('aria-pressed'), closed: ctx.state, contexts: window.__audioContexts, live: __lab.sound.isOn() };
  })()`);
  assert.ok(toggled.before === 'false' && toggled.made === 1 && toggled.pressed === 'true' && toggled.on, 'The button must create exactly one AudioContext. ' + JSON.stringify(toggled));
  assert.equal(toggled.blurred, 'suspended', 'An unfocused page must suspend its sound');
  assert.ok(toggled.after === 'false' && toggled.closed === 'closed' && !toggled.live && toggled.contexts === 1, 'Switching off must close the context. ' + JSON.stringify(toggled));
  console.log('switch:', JSON.stringify(toggled));
  assert.deepEqual(errors, []);
  console.log('ok');
} finally {
  socket?.close(); browser.kill(); await exited; await rm(profile, { recursive: true, force: true, maxRetries: 3 });
}

function setupSoundProbe() {
  const l = window.__lab, T = l.THREE, S = l.sound, canvas = document.querySelector('#scene');
  let trace = [], synth = null, time = 0;
  const DT = 1 / 120;
  function monotonic(f, xs, strict = true) { const ys = xs.map(f); return ys.every((y, i) => !i || (strict ? y > ys[i - 1] : y >= ys[i - 1])); }
  const grid = [0, .2, .4, .6, .8, 1], speeds = [0, .05, .2, .5, 1.5];
  window.soundProbe = {
    mappings() {
      const r = {};
      for (const m of Object.keys(S.FABRICS)) {
        r[m + ' louder with tension'] = monotonic(t => S.stretchVoice(m, t, .3).gain, grid);
        r[m + ' higher with tension'] = monotonic(t => S.stretchVoice(m, t, .3).freq, grid);
        r[m + ' denser crackle with tension'] = monotonic(t => S.stretchVoice(m, t, .3).rate, grid);
        r[m + ' louder with slide speed'] = monotonic(v => S.stretchVoice(m, .5, v).gain, speeds);
        r[m + ' silent when still'] = S.stretchVoice(m, 1, 0).gain === 0;
      }
      r['nylon brighter and finer than cotton'] = S.stretchVoice('nylon', .5, .3).freq > 2 * S.stretchVoice('cotton', .5, .3).freq && S.stretchVoice('nylon', .5, .3).rate > 2 * S.stretchVoice('cotton', .5, .3).rate;
      for (const m of ['nylon', 'cotton', 'lace', 'peel']) {
        r[m + ' tear brighter when faster'] = monotonic(v => S.tearVoice(m, v, 1).freq, speeds);
        r[m + ' tear louder when faster'] = monotonic(v => S.tearVoice(m, v, 1).gain, speeds);
        r[m + ' tear denser when faster'] = monotonic(v => S.tearVoice(m, v, 1).density, speeds);
        r[m + ' tear shorter when faster'] = monotonic(v => -S.tearVoice(m, v, 1).duration, speeds);
        r[m + ' tear louder and longer when larger'] = monotonic(n => S.tearVoice(m, .5, n).gain, [.2, .5, 1, 2]) && monotonic(n => S.tearVoice(m, .5, n).duration, [.2, .5, 1, 2]);
      }
      for (const m of ['nylon', 'cotton', 'lace', 'skin', 'clasp']) {
        r[m + ' snap louder with energy'] = monotonic(e => S.snapVoice(m, e).gain, [.01, .2, .5, 1]);
        r[m + ' snap brighter with energy'] = monotonic(e => S.snapVoice(m, e).freq, [.01, .2, .5, 1]);
        r[m + ' snap silent at zero'] = S.snapVoice(m, 0).gain === 0;
      }
      r['landing louder with impact'] = monotonic(e => S.landVoice(e).gain, [.01, .1, .3, 1]);
      r['nothing to play is silent'] = S.isSilent({ stretch: { nylon: null, cotton: { tension: 1, speed: 0 }, lace: null }, events: [] });
      r['an event is not silent'] = !S.isSilent({ stretch: { nylon: null, cotton: null, lace: null }, events: [{ type: 'snap', material: 'cotton', energy: .5 }] });
      return r;
    },
    async renderIdle() {
      const ctx = new OfflineAudioContext(1, 48000, 48000), synth = new S.Synth(ctx, 3);
      for (let t = 0; t < 1; t += 1 / 60) synth.frame({ stretch: { nylon: null, cotton: null, lace: { tension: .8, speed: 0 } }, events: [] }, t);
      const d = (await ctx.startRendering()).getChannelData(0);
      let peak = 0; for (const v of d) peak = Math.max(peak, Math.abs(v));
      return { peak, played: synth.played };
    },
    wear(id) {
      // put back loose briefs from an earlier run (choosing the worn item restores it), then dress this one
      for (const [other, g] of l.legwear) if (g.state === 'detached' && g.mesh.visible) document.querySelector(':is(#hoseChoices,#briefChoices,#beltChoices) button[data-v=' + other + ']').click();
      document.querySelector(':is(#hoseChoices,#briefChoices,#beltChoices) button[data-v=' + id + ']').click(); l.tick(2, DT);
    },
    target(id, drop) {
      const g = l.legwear.get(id), P = g.pos, r = canvas.getBoundingClientRect(), v = new T.Vector3(), pt = new T.Vector3();
      const height = g.tops[0] - drop;
      const c = Array.from({ length: g.asset.n }, (_, i) => i).filter(i => P[3 * i] > .02);
      c.sort((a, b) => Math.abs(P[3 * a + 1] - height) - .30 * P[3 * a + 2] - Math.abs(P[3 * b + 1] - height) + .30 * P[3 * b + 2]);
      for (const i of c) {
        pt.fromArray(P, 3 * i); g.mesh.localToWorld(pt); v.copy(pt).project(l.camera);
        const x = Math.round(r.x + (1 + v.x) * r.width / 2), y = Math.round(r.y + (1 - v.y) * r.height / 2), hit = l.pickAt(x, y);
        if (document.elementFromPoint(x, y) !== canvas || hit?.kind !== 'legwear' || hit.layer !== id) continue;
        return { x, y, px: r.height / (2 * hit.d * Math.tan(l.camera.fov * Math.PI / 360)) };
      }
      throw Error('No exposed ' + id + ' at the intended height');
    },
    begin() { trace = []; time = 0; S.resetListening(); S.listen(0); },
    // n fixed steps, one listen per two steps (a 60 Hz frame)
    advance(n) {
      for (let i = 0; i < n; i += 2) { const k = Math.min(2, n - i); l.tick(k, DT); time += k * DT; trace.push({ t: time, signals: S.listen(k * DT) }); }
    },
    async end(name, id) {
      const g = l.legwear.get(id), seconds = time + .6, rate = 48000;
      const ctx = new OfflineAudioContext(1, Math.ceil(seconds * rate), rate), synth = new S.Synth(ctx, 7);
      let tearEvents = 0, tearSpeed = 0, stretchPeak = 0, handSpeedPeak = 0;
      for (const { t, signals } of trace) {
        for (const e of signals.events) if (e.type === 'tear') { tearEvents++; tearSpeed = Math.max(tearSpeed, e.speed); }
        for (const [m, st] of Object.entries(signals.stretch)) if (st) { stretchPeak = Math.max(stretchPeak, S.stretchVoice(m, st.tension, st.speed).gain); handSpeedPeak = Math.max(handSpeedPeak, st.speed); }
        synth.frame(signals, .05 + t);
      }
      const d = (await ctx.startRendering()).getChannelData(0);
      let peak = 0, finite = true; for (const v of d) { peak = Math.max(peak, Math.abs(v)); finite &&= Number.isFinite(v); }
      // 16-bit PCM WAV
      const bytes = new DataView(new ArrayBuffer(44 + 2 * d.length)), text = (o, s) => [...s].forEach((c, i) => bytes.setUint8(o + i, c.charCodeAt(0)));
      text(0, 'RIFF'); bytes.setUint32(4, 36 + 2 * d.length, true); text(8, 'WAVEfmt '); bytes.setUint32(16, 16, true); bytes.setUint16(20, 1, true); bytes.setUint16(22, 1, true);
      bytes.setUint32(24, rate, true); bytes.setUint32(28, 2 * rate, true); bytes.setUint16(32, 2, true); bytes.setUint16(34, 16, true); text(36, 'data'); bytes.setUint32(40, 2 * d.length, true);
      for (let i = 0; i < d.length; i++) bytes.setInt16(44 + 2 * i, Math.max(-1, Math.min(1, d[i])) * 32767, true);
      let bin = ''; const u8 = new Uint8Array(bytes.buffer); for (let i = 0; i < u8.length; i += 32768) bin += String.fromCharCode(...u8.subarray(i, i + 32768));
      return { name, wav: btoa(bin), summary: { seconds, peakDb: 20 * Math.log10(peak || 1e-9), finite, played: synth.played, tears: g.tears, openSeams: g.openSeams.size, state: g.state,
        tearEvents, tearSpeed, stretchPeak, handSpeedPeak } };
    },
  };
}
