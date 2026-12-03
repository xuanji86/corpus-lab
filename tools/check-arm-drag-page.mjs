// Dragging an arm in the running preview, with real pointer events: node tools/check-arm-drag-page.mjs [URL]
//   - pressing the hand starts an arm drag (whatever the tool); dragged up, the wrist follows the pointer (within FOLLOW
//     pixels of where the pointer leads it while it can reach);
//   - let go: the arms are the dragged angles (no arm chip pressed), the drawn skin as it was dragged (within RELEASE);
//     the 垂手 chip gives back the body as it was, bit for bit;
//   - an arm dragged shows its sliders (左臂/右臂), following it; a slider held moves its arm as a drag draws it (no
//     rebuild), the other angles kept inside the limits (the arm raised turns out: its roll slider follows); let go, the
//     body is rebuilt with the slider's angles;
//   - on the breasts each tool still takes the breast (hold, squeeze: the hand's grip; pinch, push: the skin), and a drag on
//     the background still turns the view;
//   - no error on the console.
// Prints the drawn frame's time while the arm moves, at the page's own speed and with the CPU slowed four times, and what
// it is spent on (figure.js: armDragNow().cost; the renderer's own calls; the rest of the frame), each part's median.
import assert from 'node:assert/strict';
import { AWAKE } from './chrome.mjs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';

const url = process.argv[2] ?? 'http://localhost:5178/', FOLLOW = 4, RELEASE = 1e-4;
const exe = process.env.CHROME_PATH ?? (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'google-chrome');
async function session(rate) {
  const profile = await mkdtemp(path.join(tmpdir(), 'corpus-arm-drag-'));
  const browser = spawn(exe, ['--headless', ...AWAKE, '--no-first-run', '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'], { stdio: 'ignore' });
  const exited = once(browser, 'close');
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => { browser.kill('SIGKILL'); process.exit(1); });
  process.on('exit', () => { if (browser.exitCode === null && browser.signalCode === null) browser.kill('SIGKILL'); });
  try {
    let port; for (let i = 0; i < 100 && !port; i++) { try { port = (await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]; } catch { await pause(50); } }
    assert.ok(port, 'Chrome did not open its debugging socket');
    const socket = new WebSocket((await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(p => p.type === 'page').webSocketDebuggerUrl);
    await once(socket, 'open');
    const pending = new Map(), errors = []; let seq = 0;
    socket.addEventListener('message', ({ data }) => {
      const r = JSON.parse(data);
      if (r.method === 'Runtime.exceptionThrown') errors.push(r.params.exceptionDetails.exception?.description ?? r.params.exceptionDetails.text);
      if (r.method === 'Runtime.consoleAPICalled' && r.params.type === 'error') errors.push(r.params.args.map(a => a.value ?? a.description).join(' '));
      const f = pending.get(r.id); if (f) { pending.delete(r.id); f(r); }
    });
    const call = async (method, params = {}) => { const id = ++seq, p = new Promise(r => pending.set(id, r)); socket.send(JSON.stringify({ id, method, params })); const r = await p; if (r.error) throw Error(method + ': ' + r.error.message); return r.result; };
    const evaluate = async expression => { const r = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text); return r.result.value; };
    const mouse = (type, p) => call('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
    await call('Page.enable'); await call('Runtime.enable'); await call('Emulation.setDeviceMetricsOverride', { width: 1200, height: 900, deviceScaleFactor: 1, mobile: false });
    // the frames are stepped by the check
    await call('Page.addScriptToEvaluateOnNewDocument', { source: 'let clock=0;const queue=[];window.requestAnimationFrame=fn=>queue.push(fn);window.stepScreen=()=>{clock+=1000/60;queue.splice(0).forEach(fn=>fn(clock));};' });
    await call('Page.navigate', { url: url + (url.includes('?') ? '&' : '?') + 'stance=natural' });
    for (const end = Date.now() + 45000; !await evaluate('Boolean(window.__lab) && (stepScreen(), document.getElementById("loading").hidden)');) { assert.ok(Date.now() < end, 'the page did not load'); await pause(100); }
    await evaluate('(()=>{ const r = __lab.renderer, draw = r.render.bind(r); window.rt = { ms: 0 }; r.render = (...a) => { const t = performance.now(); draw(...a); rt.ms += performance.now() - t; }; })(); 0');
    // each frame's time, and while an arm is dragged its parts' (ms): reach, pose, refine, pick, bra, render
    const frames = n => evaluate(`(()=>{const t=[];for(let i=0;i<${n};i++){const c=__lab.armDrag?.cost,r=rt.ms,s=performance.now();stepScreen();const o={all:performance.now()-s,render:rt.ms-r},d=__lab.armDrag?.cost;if(c&&d)for(const k in d)o[k]=d[k]-c[k];t.push(o);}return t;})()`);
    await evaluate('window.click = s => document.querySelector(s).click(); click("#closePanel"); click("[data-frame=full]"); 0'); await frames(60);
    // the pixel of a body point
    await evaluate(`window.px = p => { const l = __lab, c = document.querySelector('#scene'), r = c.getBoundingClientRect(), v = new l.THREE.Vector3(...p).applyMatrix4(l.body.matrixWorld).project(l.camera); return { x: r.x + (1 + v.x) * r.width / 2, y: r.y + (1 - v.y) * r.height / 2 }; }; 0`);
    const base0 = await evaluate('Array.from(__lab.humanData.base0)');
    if (rate > 1) await call('Emulation.setCPUThrottlingRate', { rate });
    // ---- drag the left hand up ------------------------------------------------------------------------------------
    const median = (rows, k) => { const v = rows.map(r => r[k] ?? 0).sort((a, b) => a - b); return v[v.length >> 1]; };
    const idle = median(await frames(30), 'all');
    const grip = await evaluate(`(()=>{ const w = __lab.humanData.landmarks.leftWrist.position; return px([w[0] + .005, w[1] - .06, w[2] + .02]); })()`);
    // (the right arm's sliders shown: the left one dragged shows its own)
    await evaluate(`click('#limbs [data-v="armR"]'); 0`);
    await mouse('mouseMoved', grip); await mouse('mousePressed', grip); await frames(2);
    assert.equal(await evaluate('__lab.dragKind'), 'arm', 'pressing the hand must take the arm');
    const wrist0 = await evaluate('px(__lab.armDrag.joints().wrist)'), times = [];
    let off = 0;
    for (let k = 1; k <= 24; k++) {
      const p = { x: grip.x + 8 * k, y: grip.y - 8 * k };
      await mouse('mouseMoved', p); times.push(...await frames(1));
      const w = await evaluate('px(__lab.armDrag.joints().wrist)');
      off = Math.max(off, Math.hypot(w.x - (wrist0.x + p.x - grip.x), w.y - (wrist0.y + p.y - grip.y)));
    }
    const state = await evaluate('__lab.armDrag.state');
    const shown = await evaluate(`({ limb: document.querySelector('#limbs [aria-pressed=true]')?.dataset.v, sliders: Object.fromEntries([...document.querySelectorAll('#limbSliders [data-limb=armL] input')].map(i => [i.dataset.angle, +i.value])) })`);
    if (rate === 1) {
      assert.equal(shown.limb, 'armL', 'an arm dragged must show its own sliders');
      for (const [k, v] of Object.entries(shown.sliders)) assert.equal(v, Math.round(state[k]), `the ${k} slider must follow the arm dragged`);
    }
    const sorted = times.map(t => t.all).sort((a, b) => a - b), p95 = sorted[Math.floor(.95 * (sorted.length - 1))], all = median(times, 'all');
    const parts = Object.fromEntries(['reach', 'pose', 'refine', 'pick', 'bra', 'render'].map(k => [k, median(times, k)]));
    parts.rest = all - Object.values(parts).reduce((a, b) => a + b, 0);
    console.log(`CPU ×${rate}: while the arm moves, a frame takes ${all.toFixed(1)} ms (median), ${p95.toFixed(1)} ms (95th percentile); ${idle.toFixed(1)} ms with nothing held, ${(all - idle).toFixed(1)} ms more; the wrist within ${off.toFixed(1)} px of where the pointer leads it`);
    console.log('  ' + Object.entries(parts).map(([k, v]) => `${k} ${v.toFixed(1)}`).join(' · ') + ' ms');
    if (rate > 1) { await call('Emulation.setCPUThrottlingRate', { rate: 1 }); return; }
    assert.ok(off <= FOLLOW, `the wrist strays ${off.toFixed(1)} px from where the pointer leads it`);
    // ---- let go ---------------------------------------------------------------------------------------------------
    await evaluate('window.skin0 = Float32Array.from(__lab.body.children[0].geometry.attributes.position.array); 0');
    await mouse('mouseReleased', { x: grip.x + 192, y: grip.y - 192 }); await frames(3);
    const after = await evaluate(`(()=>{ const P = __lab.body.children[0].geometry.attributes.position.array; let w = 0; for (let i = 0; i < P.length; i++) w = Math.max(w, Math.abs(P[i] - skin0[i])); return { moved: w, arms: __lab.params.arms, pressed: [...document.querySelectorAll('#arms [aria-pressed=true]')].length }; })()`);
    console.log(`let go: the drawn skin moves ${(1000 * after.moved).toFixed(3)} mm; the arms ${JSON.stringify(after.arms.L, (k, x) => typeof x === 'number' ? +x.toFixed(1) : x)}`);
    assert.ok(typeof after.arms === 'object' && after.arms.L && after.arms.R === null, 'letting go must make the dragged angles the arm pose');
    for (const k of Object.keys(state)) assert.ok(Math.abs(after.arms.L[k] - state[k]) < 1e-9, 'the arm pose must be the angles dragged');
    assert.equal(after.pressed, 0, 'no arm chip is pressed for a dragged pose');
    assert.ok(after.moved <= RELEASE, `the drawn skin jumps ${(1000 * after.moved).toFixed(2)} mm when the arm is let go`);
    // 垂手: the body as it was
    await evaluate(`document.body.classList.contains("panel-closed") && panelToggle.click(); click("[data-tab=build]"); click('#arms [data-v="down"]'); 0`); await frames(3);
    const same = await evaluate(`(()=>{ const B = __lab.humanData.base0, A = ${JSON.stringify(base0)}; for (let i = 0; i < B.length; i++) if (B[i] !== Math.fround(A[i])) return i; return -1; })()`);
    assert.equal(same, -1, '垂手 must give back the body as it was, bit for bit');
    assert.equal(await evaluate(`document.querySelector('#arms [aria-pressed=true]')?.dataset.v`), 'down', 'the 垂手 chip must be pressed again');
    // ---- a slider: the arm follows it as a drag draws it, let go it is rebuilt -----------------------------------------
    const slider = key => `document.querySelector('#limbSliders [data-limb=armL] [data-angle=${key}]')`;
    const box = await evaluate(`(()=>{ const i = ${slider('off')}; i.scrollIntoView({ block: 'center' }); const r = i.getBoundingClientRect(); return { x: r.x, y: r.y + r.height / 2, w: r.width, min: +i.min, max: +i.max, value: +i.value }; })()`);
    await evaluate('window.H0 = __lab.humanData; 0');
    const from = { x: box.x + box.w * (box.value - box.min) / (box.max - box.min), y: box.y };
    await mouse('mouseMoved', from); await mouse('mousePressed', from); await frames(1);
    for (let k = 1; k <= 12; k++) {
      await mouse('mouseMoved', { x: from.x + k * (box.x + box.w + 10 - from.x) / 12, y: box.y }); await frames(2);
      const s = await evaluate(`({ same: __lab.humanData === H0, which: __lab.armDrag?.which })`);
      assert.ok(s.same, 'the body must not be rebuilt while a slider moves');
      assert.equal(s.which, null, 'a slider held draws the arm as a drag that holds no joint');
    }
    await frames(40);
    const raised = await evaluate(`({ state: __lab.armDrag.state, sliders: Object.fromEntries([...document.querySelectorAll('#limbSliders [data-limb=armL] input')].map(i => [i.dataset.angle, [+i.value, +i.min, +i.max]])) })`);
    assert.equal(raised.state.off, box.max, 'the arm raised as far as its slider goes');
    const [roll, rlo, rhi] = raised.sliders.roll;
    assert.ok(roll === Math.round(raised.state.roll) && roll >= rlo && roll <= rhi && rlo > 0, `the raised arm turned out, its roll slider following: ${JSON.stringify(raised.sliders.roll)}, roll ${raised.state.roll}`);
    await mouse('mouseReleased', { x: box.x + box.w + 10, y: box.y }); await frames(3);
    const let1 = await evaluate(`({ rebuilt: __lab.humanData !== H0, drag: __lab.armDrag, L: __lab.params.arms.L, off: +${slider('off')}.value })`);
    assert.ok(let1.rebuilt && !let1.drag && let1.L?.off === box.max && let1.off === box.max, `a slider let go makes its angles the arm pose: ${JSON.stringify(let1)}`);
    console.log(`slider: raised to off ${let1.L.off}, roll brought to ${let1.L.roll.toFixed(1)} (its slider ${rlo}..${rhi}); the body rebuilt only when let go`);
    await evaluate(`click('#arms [data-v="down"]'); 0`); await frames(3);
    await evaluate('click("#closePanel"); 0'); await frames(30);
    // ---- the breasts and the background ----------------------------------------------------------------------------
    for (const [tool, kind] of [['toolHold', 'squeeze'], ['toolSqueeze', 'squeeze'], ['toolPinch', 'bra'], ['toolPush', 'skin']]) {
      await evaluate(`click("#${tool}"); 0`); await frames(2);
      const tip = await evaluate(`px(Array.from(__lab.soft.pos.subarray(3 * __lab.humanData.tip[1], 3 * __lab.humanData.tip[1] + 3)).map((v, i) => v + [-.015, .02, 0][i]))`);
      await mouse('mouseMoved', tip); await mouse('mousePressed', tip); await frames(3);
      const held = await evaluate('__lab.dragKind'); await mouse('mouseReleased', tip); await frames(10);
      assert.equal(held, kind, `${tool} on the breast must take the breast (${held})`);
    }
    await evaluate('click("#toolHold"); 0');
    const bg = { x: 120, y: 450 }; await mouse('mouseMoved', bg); await mouse('mousePressed', bg); await frames(1);
    assert.equal(await evaluate('__lab.dragKind'), 'view', 'a drag on the background must turn the view');
    await mouse('mouseMoved', { x: 200, y: 450 }); await frames(2); await mouse('mouseReleased', { x: 200, y: 450 }); await frames(2);
    assert.deepEqual(errors, [], 'console errors');
    console.log('arm drag in the page ok');
  } finally { browser.kill(); await Promise.race([exited, pause(3000).then(() => browser.kill('SIGKILL'))]); await rm(profile, { recursive: true, force: true, maxRetries: 3 }); }
}
await session(1);
await session(4);
