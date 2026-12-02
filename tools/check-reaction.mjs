// Start the preview, then run node tools/check-reaction.mjs [URL]. Requires Node 22+ and a local Chrome.
// The pull reaction (src/app/reflex.js posture → src/app/figure.js, offsets built by tools/build-body.mjs)
// in the real page, with real pointer drags and frames stepped by hand:
//   - reflex.enabled = false: a full stocking pull leaves the drawn legs bit-identical to rest and the body
//     transform untouched;
//   - a left thigh stocking pull on every body style, held at its strongest: the planted sole keeps its floor
//     contact (sub-millimetre), the lowest sole never sinks or lifts, the thighs and the hands stay apart,
//     no fabric is drawn under the skin it lies on (vertex test and rendered coverage), the held point
//     stays under the pointer as with the reaction off, the pointer picks the stocking where the moved knee
//     is drawn, and holding still settles without oscillation;
//   - letting go springs back past rest and then returns exactly: posture idle, offsets gone, skin rows
//     and the body transform bit-identical to rest;
//   - a pull on the right cuff moves the right side; a pull on the bra leans the trunk, bends no knee
//     and keeps both feet planted. The bra pull is laid out on a 36 body band (set through the panel): the trunk
//     lean answers only the forward share of the pull, which the grip on a 32 cup is drawn along less (the same
//     drag leans a 32D by 0.25°, a 36D by 0.42°, with equal tension, hip shift and twist).
// The leg pulls do not depend on the body band: it grades the rib cage only (check-interaction --sizing-fit).
// --legs: only the left thigh pull, on every body style at corners of the lower-body sliders (human.js: withLegs).
import assert from 'node:assert/strict';
import { AWAKE } from './chrome.mjs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { setupLegwearProbe } from './legwear-check.mjs';

const url = process.argv.slice(2).find(a => !a.startsWith('--')) ?? 'http://localhost:5178/';
const legsMode = process.argv.includes('--legs');
const LEG_CORNERS = [{ hips: 1, buttocks: 1, thigh: 1, calf: 1, length: 1 }, { hips: -1, buttocks: -1, thigh: -1, calf: -1, length: -1 }, { hips: 1, buttocks: -1, thigh: 1, calf: -1, length: -1 }];
const profile = await mkdtemp(path.join(tmpdir(), 'corpus-reaction-'));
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
  await call('Emulation.setDeviceMetricsOverride', { width: 1000, height: 900, deviceScaleFactor: 1, mobile: false });
  await call('Page.addScriptToEvaluateOnNewDocument', { source:
    'let clock=0;const queue=[];window.requestAnimationFrame=fn=>queue.push(fn);window.stepScreen=()=>{clock+=1000/60;queue.splice(0).forEach(fn=>fn(clock));};' });
  await call('Page.navigate', { url }); const deadline = Date.now() + 45000;
  while (!await evaluate('Boolean(window.__lab)')) { if (Date.now() > deadline) throw Error('Model failed to load. ' + errors.join('; ')); await pause(100); }
  await evaluate('stepScreen(); window.click = s => document.querySelector(s).click(); click("#closePanel"); click("[data-frame=full]"); click("[data-view=front]"); click("#toolPinch"); __lab.tick(4, 1/120); 0');
  await evaluate('(' + setupReactionProbe.toString() + ')()');
  await evaluate('new Promise(done => { const wait = () => window.rpMetrics ? done(0) : setTimeout(wait, 20); wait(); })');
  const mouse = (type, p) => call('Input.dispatchMouseEvent', { type: { down: 'mousePressed', move: 'mouseMoved', up: 'mouseReleased' }[type], x: p.x, y: p.y, button: 'left', buttons: type === 'up' ? 0 : 1, clickCount: 1 });
  const tick = n => evaluate(`__lab.tick(${n}, 1/120); 0`);

  // Drag `id` from a grip (metres below its top, side) by a body-local offset; run `during(step)` after each move,
  // then hold. Returns { grip, end } (pixels) with the button still down.
  async function pull(id, drop, side, offset, during = async () => {}) {
    const grip = await evaluate(`rp.target(${JSON.stringify(id)}, ${drop}, ${side})`);
    await mouse('down', grip); await tick(4);
    let end = grip;
    for (let i = 1; i <= 24; i++) {
      end = await evaluate(`rp.pixel(${JSON.stringify(grip.world)}, ${JSON.stringify(offset)}, ${i / 24})`);
      await mouse('move', end); await tick(4); await during(i);
    }
    return { grip, end };
  }
  async function dress(style, extra = '') {
    await evaluate(`click('#bodyStyles [data-v="${style}"]'); 0`);
    for (let n = 0; n < 200 && !await evaluate(`__lab.humanData.styleId === ${JSON.stringify(style)}`); n++) { await pause(50); await evaluate('stepScreen(); 0'); }
    await evaluate(`click('#briefChoices [data-v="sport-briefs"]'); click('#hoseChoices [data-v="sheer-stockings"]'); click('#beltChoices [data-v="none"]'); ${extra};
      __lab.bra.state !== 'on' && click('#dress'); __lab.tick(400, 1/120); rp.remember(); 0`);
    await evaluate('(' + setupLegwearProbe.toString() + ')()');
  }
  const thigh = [.12, .015, .05];

  // ---- off: nothing moves -------------------------------------------------------------------------
  let offGrip = 0;
  await dress('standard', legsMode ? `__lab.setLegs(${JSON.stringify(LEG_CORNERS[0])})` : '');
  await evaluate('__lab.reflex.enabled = false; 0');
  const offDrag = await pull('sheer-stockings', .13, 1, thigh, async i => {
    if (i % 6) return;
    const s = await evaluate('rp.still()');
    assert.ok(s.legs && s.body && !s.drawn, 'With the reflex off the drawn legs and the body must stay exactly at rest. ' + JSON.stringify(s));
  });
  await tick(60);
  offGrip = (await evaluate(`rp.grip(${JSON.stringify(offDrag.end)})`)).error;
  assert.ok(await evaluate('__lab.held?.tension > .5'), 'The pull must load the stocking');
  await mouse('up', offDrag.end); await tick(400);
  await evaluate('__lab.reflex.enabled = true; 0');
  console.log('reflex off: drawn legs and body transform bit-identical through a full stocking pull; grip error', (offGrip * 1000).toFixed(1), 'mm');

  // ---- left thigh pull on every body style ------------------------------------------------------------
  for (const style of ['standard', 'full', 'mature']) for (const legs of legsMode ? LEG_CORNERS : [null]) {
    await dress(style, legs ? `__lab.setLegs(${JSON.stringify(legs)})` : '');
    const tag = legs ? style + ' ' + JSON.stringify(legs) : style;
    const worst = { stance: 0, slide: 0, lowest: 0, thigh: 0, hand: Infinity, under: 0, peak: 0 };
    const sample = async () => {
      const m = await evaluate('rp.measure(-1)');
      worst.stance = Math.max(worst.stance, m.stance); worst.slide = Math.max(worst.slide, m.slide); worst.lowest = Math.max(worst.lowest, Math.abs(m.lowest));
      worst.thigh = Math.max(worst.thigh, m.thigh); worst.hand = Math.min(worst.hand, m.hand); worst.under = Math.max(worst.under, m.under); worst.peak = Math.max(worst.peak, m.left);
      return m;
    };
    const { end } = await pull('sheer-stockings', .13, 1, thigh, async i => { if (i % 4 === 0) await sample(); });
    await tick(60); const checked = (await sample()).checked;
    assert.ok(checked > 20000, tag + ': too few fabric vertices on the moving skin were checked (' + checked + ')');
    // hold still: the reflex and the tension it changes must settle, not ring
    const held = [];
    for (let k = 0; k < 60; k++) { await tick(2); if (k >= 30) held.push(await evaluate('__lab.reflex.posture.left')); }
    const ring = Math.max(...held) - Math.min(...held);
    const grip = await evaluate(`rp.grip(${JSON.stringify(end)})`), m = await sample(), knee = await evaluate('rp.pickKnee()');
    assert.ok(knee.layer === 'sheer-stockings' && knee.error < .006 && knee.moved > .003, tag + ': the moved stocking must be picked where it is drawn. ' + JSON.stringify(knee));
    const cover = [];
    for (const [part, az] of [['knee', 0], ['knee', Math.PI], ['foot', .7], ['foot', Math.PI]]) cover.push(await evaluate(`wearProbe.mask('hosiery', ${JSON.stringify(part)}, ${az})`));
    assert.ok(worst.peak > .5 && m.left > .5 && m.right === 0, tag + ': a strong left thigh pull must bend the left side only. ' + JSON.stringify(m));
    assert.ok(worst.stance < .0005 && worst.slide < .001, tag + ': the planted foot must keep its contact (gap / slide in mm) ' + [worst.stance, worst.slide].map(v => (v * 1000).toFixed(2)));
    assert.ok(worst.lowest < .0003, tag + ': the lowest sole left the floor level by ' + (worst.lowest * 1000).toFixed(2) + ' mm');
    assert.ok(worst.thigh < .0001 && worst.hand > .0015, tag + ': legs and hands must stay apart (thigh overlap ' + (worst.thigh * 1000).toFixed(2) + ' mm, closest hand ' + (worst.hand * 1000).toFixed(2) + ' mm)');
    assert.ok(worst.under < .0003, tag + ': worn fabric drawn ' + (worst.under * 1000).toFixed(2) + ' mm under its skin');
    assert.ok(cover.every(c => c.total > 1000 && c.largest < 20 && c.count / c.total < .001), tag + ': the reacting leg breaks through the stocking. ' + JSON.stringify(cover));
    assert.ok(ring < .01, tag + ': holding still must settle, the pull weight rings by ' + ring.toFixed(4));
    assert.ok(grip.error < offGrip + .003, tag + ': the held point drifts from the pointer (' + (grip.error * 1000).toFixed(1) + ' mm, reflex off ' + (offGrip * 1000).toFixed(1) + ' mm)');
    // let go: back past rest, then exactly at rest
    await mouse('up', end);
    let low = Infinity;
    for (let k = 0; k < 60; k++) { await tick(2); low = Math.min(low, await evaluate('__lab.reflex.posture.shift.x')); if (k % 6 === 0) await sample(); }
    await tick(480);
    const rest = await evaluate('rp.still()');
    assert.ok(low < -.0003, tag + ': letting go must spring the hips back past rest (' + (low * 1000).toFixed(2) + ' mm)');
    assert.ok(worst.stance < .0005 && worst.slide < .001 && worst.lowest < .0003, tag + ': the feet must stay planted through the rebound too. ' + JSON.stringify(worst));
    assert.ok(rest.idle && !rest.drawn && rest.legs && rest.normals && rest.body && rest.fabric < .00035, tag + ': after letting go everything must return to rest. ' + JSON.stringify(rest));
    console.log(tag, 'thigh pull: weight', worst.peak.toFixed(2), '· planted sole gap / slide', (worst.stance * 1000).toFixed(2), '/', (worst.slide * 1000).toFixed(2),
      'mm · lowest sole off the floor', (worst.lowest * 1000).toFixed(2), 'mm · thigh overlap', (worst.thigh * 1000).toFixed(2), 'mm · closest hand', (worst.hand * 1000).toFixed(1),
      'mm · fabric under skin', (worst.under * 1000).toFixed(2), 'mm · hold ring', ring.toFixed(4), '· grip', (grip.error * 1000).toFixed(1), 'mm (off', (offGrip * 1000).toFixed(1), 'mm) · hips spring back past rest by', (-low * 1000).toFixed(1), 'mm · back at rest');
  }

  // ---- the right cuff and the bra ---------------------------------------------------------------------
  if (!legsMode) await dress('standard');
  if (!legsMode) {
    let peak = { left: 0, right: 0 };
    const { end } = await pull('sheer-stockings', .015, -1, [-.07, -.10, .06], async i => {
      if (i % 4) return; const m = await evaluate('rp.measure(1)'); peak.left = Math.max(peak.left, m.left); peak.right = Math.max(peak.right, m.right);
      assert.ok(m.stance < .0005 && m.thigh < .0001, 'A cuff pull must keep the left foot planted and the legs apart. ' + JSON.stringify(m));
    });
    await mouse('up', end); await tick(480);
    assert.ok(peak.right > .1 && peak.left === 0, 'A right cuff pull must move the right side only. ' + JSON.stringify(peak));
    // the lowered cuff now presses the thigh lower down (a real change of the rest skin): only the reaction must be gone
    const after = await evaluate('rp.still()');
    assert.ok(after.idle && !after.drawn && after.body, 'The right cuff pull must return to rest. ' + JSON.stringify(after));
    console.log('right cuff pull: weights', JSON.stringify(peak));
  }
  if (!legsMode) {
    await dress('standard', `click('#bands [data-v="36"]')`);
    assert.equal(await evaluate("__lab.params.band + '/' + __lab.params.braBand + ' ' + __lab.bra.state"), '36/36 on', 'The bra pull is laid out on a worn 36 garment');
    let lean = 0, knees = 0;
    const { end } = await pull('bra', 0, 1, [.07, .02, .08], async i => {
      if (i % 4) return; const m = await evaluate('rp.measure(2)'); lean = Math.max(lean, Math.hypot(m.roll, m.pitch)); knees = Math.max(knees, Math.abs(m.left) + Math.abs(m.right));
      assert.ok(m.lowest < .0003 && m.stance < .0005 && m.slide < .001 && m.thigh < .0001, 'A bra pull must keep both feet planted and the legs apart. ' + JSON.stringify(m));
    });
    await mouse('up', end); await tick(480);
    assert.ok(lean > .005 && knees === 0, 'A bra pull must lean the trunk and bend no knee. ' + JSON.stringify({ lean, knees }));
    assert.ok((await evaluate('rp.still()')).body, 'The bra pull must return to rest');
    console.log('bra pull: trunk lean', (lean * 180 / Math.PI).toFixed(2), 'deg, knee weights', knees);
  }
  assert.deepEqual(errors, []);
  console.log('ok');
} finally {
  socket?.close(); browser.kill(); await exited; await rm(profile, { recursive: true, force: true, maxRetries: 3 });
}

function setupReactionProbe() {
  const l = window.__lab, T = l.THREE, canvas = document.querySelector('#scene');
  let skin; l.camera.parent.traverse(o => { if (o.geometry?.hasAttribute('aMask')) skin = o; });
  const pos = skin.geometry.attributes.position, nrm = skin.geometry.attributes.normal, v = new T.Vector3(), w = new T.Vector3();
  const pixel = world => { v.copy(world).project(l.camera); const r = canvas.getBoundingClientRect(); return { x: Math.round(r.x + (1 + v.x) * r.width / 2), y: Math.round(r.y + (1 - v.y) * r.height / 2) }; };
  let rest = null;
  window.rp = {
    // the rest state to compare against: drawn skin rows, normals, body transform, feet, worn fabric
    remember() {
      const H = l.humanData, R = H.reaction, { start, count } = R.rows, src = H.render.src, e = skin.matrixWorld.elements;
      const feet = [[], []]; let floor = Infinity;
      for (let r = start; r < start + count; r++) { const y = e[1] * pos.array[3 * r] + e[5] * pos.array[3 * r + 1] + e[9] * pos.array[3 * r + 2] + e[13]; floor = Math.min(floor, y); }
      for (let r = start; r < start + count; r++) {
        v.fromArray(pos.array, 3 * r).applyMatrix4(skin.matrixWorld);
        if (v.y < floor + .004) feet[H.base3[3 * src[r]] > 0 ? 0 : 1].push([r, v.x, v.y, v.z]);
      }
      rest = { start, count, pos: pos.array.slice(3 * start, 3 * (start + count)), nrm: nrm.array.slice(3 * start, 3 * (start + count)), matrix: skin.matrixWorld.clone(), feet, floor,
        fabric: new Map(Array.from(l.legwear, ([id, g]) => [id, g.mesh.geometry.attributes.position.array.slice()])) };
      return rest.feet.map(f => f.length);
    },
    target(id, drop, side) {
      if (id === 'bra') {
        const bra = l.bra, tip = new T.Vector3().fromArray(l.soft.pos, 3 * l.humanData.tip[side]);
        const order = Array.from({ length: bra.n }, (_, k) => k).sort((a, b) => v.fromArray(bra.pos, 3 * a).distanceTo(tip) - w.fromArray(bra.pos, 3 * b).distanceTo(tip));
        for (const k of order.slice(0, 400)) { const p = new T.Vector3().fromArray(bra.pos, 3 * k), q = pixel(p); if (l.pickAt(q.x, q.y)?.kind === 'bra' && document.elementFromPoint(q.x, q.y) === canvas) return { ...q, world: p.toArray() }; }
        throw Error('No visible bra cloth');
      }
      const g = l.legwear.get(id), P = g.pos, height = g.tops[side > 0 || !g.legCuffs ? 0 : 1] - drop;
      const ids = Array.from({ length: g.asset.n }, (_, i) => i).filter(i => side * P[3 * i] > .02);
      ids.sort((a, b) => Math.abs(P[3 * a + 1] - height) - .3 * P[3 * a + 2] - Math.abs(P[3 * b + 1] - height) + .3 * P[3 * b + 2]);
      for (const i of ids) {
        const p = g.mesh.localToWorld(g.drawnPoint(i, new T.Vector3())), q = pixel(p), hit = l.pickAt(q.x, q.y);
        if (hit?.kind === 'legwear' && hit.layer === id && document.elementFromPoint(q.x, q.y) === canvas) return { ...q, world: p.toArray() };
      }
      throw Error('No visible ' + id);
    },
    // the pointer for the grip moved by a fraction of a body-local offset
    pixel(world, offset, f) { return pixel(w.set(...offset).applyMatrix3(new T.Matrix3().setFromMatrix4(skin.matrixWorld)).multiplyScalar(f).add(v.set(...world)).clone()); },
    // where the held fabric is drawn against where the pointer is, on the drag plane through the grip
    grip(at) {
      const g = Array.from(l.legwear.values()).find(g => g.gripped), r = canvas.getBoundingClientRect();
      const drawn = g.mesh.localToWorld(g.drawnPoint(g.grabVertex, new T.Vector3()));
      const ray = new T.Raycaster(); ray.setFromCamera(new T.Vector2((at.x - r.x) / r.width * 2 - 1, -((at.y - r.y) / r.height * 2 - 1)), l.camera);
      const plane = new T.Plane().setFromNormalAndCoplanarPoint(l.camera.getWorldDirection(new T.Vector3()), g.mesh.localToWorld(new T.Vector3().copy(g.localStart)));
      const pointer = ray.ray.intersectPlane(plane, new T.Vector3());
      return { error: drawn.distanceTo(pointer) };
    },
    // the pointer finds the stocking where it is drawn on the moved left knee (the picking proxy moves too)
    pickKnee() {
      const g = l.legwear.get('sheer-stockings'), P = g.pos, knee = l.humanData.landmarks.leftKnee.position[1];
      let best = -1; for (let i = 0; i < g.asset.n; i++) if (P[3 * i] > .02 && Math.abs(P[3 * i + 1] - knee) < .02 && (best < 0 || P[3 * i + 2] > P[3 * best + 2])) best = i;
      const p = g.mesh.localToWorld(g.drawnPoint(best, new T.Vector3())), q = pixel(p), hit = l.pickAt(q.x, q.y);
      return { kind: hit?.kind, layer: hit?.layer, error: hit ? Math.abs(hit.d - p.distanceTo(l.camera.position)) : Infinity, moved: g.warpAt(best, new T.Vector3()).length() };
    },
    // planted: the foot of that side (+1 left, -1 right, 2 both) must keep its rest contact
    measure(planted) {
      const H = l.humanData, R = H.reaction, p = l.reflex.posture, out = { left: p.left, right: p.right, roll: p.roll, pitch: p.pitch, stance: 0, slide: 0 };
      let lowest = Infinity;
      for (const [s, foot] of rest.feet.entries()) for (const [r, x, y, z] of foot) {
        v.fromArray(pos.array, 3 * r).applyMatrix4(skin.matrixWorld); lowest = Math.min(lowest, v.y);
        if ((s ? -1 : 1) === planted || planted === 2) { out.stance = Math.max(out.stance, Math.abs(v.y - y)); out.slide = Math.max(out.slide, Math.hypot(v.x - x, v.z - z)); }
      }
      out.lowest = lowest - rest.floor;
      // the legs and hands on the drawn level-1 surface (the picking proxy follows the drawn skin)
      const P = l.reaction.offsets?.proxy ?? l.soft.local, wy = H.landmarks.leftWrist.position[1] + .01;
      const legL = i => H.leg1[i] > .6, legR = i => H.leg1[i] < -.6, legs = i => Math.abs(H.leg1[i]) > .3 && H.arm1[i] < .05, hand = i => H.arm1[i] > .9 && P[3 * i + 1] < wy;
      const intrusion = window.rpMetrics.intrusion;
      out.thigh = Math.max(intrusion(P, H.faces1, legL, legR).depth, intrusion(P, H.faces1, legR, legL).depth);
      const h = intrusion(P, H.faces1, hand, legs); out.hand = h.depth ? -h.depth : h.gap;
      // worn fabric against the drawn skin it lies on
      const o = l.reaction.offsets; out.under = 0; out.checked = 0;
      if (o) for (const g of l.legwear.values()) {
        if (!g.mesh.visible || g.state === 'detached') continue;
        const a = g.mesh.geometry.attributes.position.array;
        for (let i = 0; i < g.src.length; i++) {
          const s = g.fineSeed[g.src[i]], j = 3 * s; if (!o.D3 || !g.warp?.mask[s]) continue;
          const d = (a[3 * i] - o.R3[j]) * o.NR3[j] + (a[3 * i + 1] - o.R3[j + 1]) * o.NR3[j + 1] + (a[3 * i + 2] - o.R3[j + 2]) * o.NR3[j + 2];
          out.under = Math.max(out.under, -d); out.checked++;
        }
      }
      return out;
    },
    // nothing of the reaction left: skin rows and normals bit-identical, the body transform equal, fabric back on its rest
    still() {
      const a = pos.array.subarray(3 * rest.start, 3 * (rest.start + rest.count)), b = nrm.array.subarray(3 * rest.start, 3 * (rest.start + rest.count));
      let legs = true, normals = true; for (let k = 0; k < a.length; k++) { if (a[k] !== rest.pos[k]) legs = false; if (b[k] !== rest.nrm[k]) normals = false; }
      let fabric = 0;
      for (const [id, g] of l.legwear) { const was = rest.fabric.get(id), now = g.mesh.geometry.attributes.position.array; if (g.mesh.visible && was?.length === now.length) for (let k = 0; k < now.length; k += 3) fabric = Math.max(fabric, Math.hypot(now[k] - was[k], now[k + 1] - was[k + 1], now[k + 2] - was[k + 2])); }
      return { legs, normals, body: skin.matrixWorld.equals(rest.matrix), drawn: l.reaction.drawn, idle: l.reflex.idle, fabric };
    },
  };
  import('/tools/pose-metrics.mjs').then(m => { window.rpMetrics = m; });
}
