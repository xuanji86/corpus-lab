// The labia in the running preview, with real pointer events: node tools/check-lips-page.mjs [URL]
// In the natural stance, nothing worn below:
//   - standing, both sides are drawn closed;
//   - 牵拉 pressed on one side and led away from the mid plane draws that side open: fully once the pointer has gone
//     PULL of the way, the other side a third; the lip is then drawn where it is modelled (within DRAWN);
//   - let go, both sides close again and the skin is drawn where it was before, bit for bit;
//   - 整手握 pressed there opens nothing; with briefs on the lips are drawn as modelled (the fabric is fitted on
//     that shape) and 牵拉 there does not reach them; the briefs off, they are closed again where they were;
//   - a thigh led out by its slider opens its side as it goes (closed at 10 degrees, between at 30), and let go the
//     body is rebuilt with the side as far open and the skin where it was drawn (within RELEASE).
// No error on the console.
import assert from 'node:assert/strict';
import { AWAKE } from './chrome.mjs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';

const base = (process.argv[2] ?? 'http://localhost:5178/').replace(/\?.*$/, ''), DRAWN = 2e-4, RELEASE = 1e-4;
const exe = process.env.CHROME_PATH ?? (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'google-chrome');
async function session(stance) {
  const profile = await mkdtemp(path.join(tmpdir(), 'corpus-lips-'));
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
    await call('Page.navigate', { url: base + '?stance=' + stance });
    for (const end = Date.now() + 45000; !await evaluate('Boolean(window.__lab) && (stepScreen(), document.getElementById("loading").hidden)');) { assert.ok(Date.now() < end, 'the page did not load'); await pause(100); }
    const frames = n => evaluate(`(()=>{const t=[];for(let i=0;i<${n};i++){const s=performance.now();stepScreen();t.push(performance.now()-s);}return t;})()`);
    await evaluate('window.click = s => document.querySelector(s).click(); click("#closePanel"); click("[data-frame=full]"); 0'); await frames(60);
    await evaluate(`window.px = p => { const l = __lab, c = document.querySelector('#scene'), r = c.getBoundingClientRect(), v = new l.THREE.Vector3(...p).applyMatrix4(l.body.matrixWorld).project(l.camera); return { x: r.x + (1 + v.x) * r.width / 2, y: r.y + (1 - v.y) * r.height / 2 }; };
      // the camera under the pelvis, looking up at the labia; it is put back before every frame the check steps
      window.aim = () => { const l = __lab, H = l.humanData, A = H.lipRest.A, P = H.base3, t = [0, 1, 2].map(c => (P[3 * A.fore + c] + P[3 * A.aft + c]) / 2), w = new l.THREE.Vector3(...t).applyMatrix4(l.body.matrixWorld);
        l.camera.position.set(w.x, w.y - .16, w.z + .2); l.camera.lookAt(w); l.camera.updateMatrixWorld(); };
      // the lips' vertices as drawn (the first render vertex of each), in the body's frame
      window.lipsDrawn = () => { const l = __lab, H = l.humanData, { start, list } = H.v3r, a = l.body.children[0].geometry.attributes.position.array; return Array.from(H.lipRest.list).flatMap(v => { const r = 3 * list[start[v]]; return [a[r], a[r + 1], a[r + 2]]; }); };
      // a point on a side's outer lip, half way along the cleft: the vertex nearest 45 mm from its aft end and 4 mm out
      window.lipPoint = side => { const H = __lab.humanData, R = H.lipRest, D = lipsDrawn(); let best = Infinity, at = null;
        for (let i = 0; i < R.list.length; i++) { if (R.side[i] !== side) continue; const d = Math.abs(R.open[3 * i + 2] - .045) + Math.abs(Math.abs(R.open[3 * i]) - .007); if (d < best) { best = d; at = D.slice(3 * i, 3 * i + 3); } } return at; };
      window.apart = (a, b) => { let w = 0; for (let i = 0; i < a.length; i++) w = Math.max(w, Math.abs(a[i] - b[i])); return w; }; 0`);
    const step = async n => { for (let i = 0; i < n; i++) { await evaluate('aim(); 0'); await frames(1); } };
    const tool = id => evaluate(`click("#${id}"); 0`);
    await evaluate('click("#briefChoices [data-v=none]"); click("#hoseChoices [data-v=none]"); 0'); await step(30);
    assert.deepEqual(await evaluate('__lab.lips'), [0, 0], 'standing, the labia are not drawn closed');
    const before = await evaluate('lipsDrawn()');

    // ---- the pull: the left side (the body's +x), led outward ------------------------------------------------------
    const lead = async (side, far) => { const p = await evaluate(`lipPoint(${side})`), from = await evaluate(`px(${JSON.stringify(p)})`), to = await evaluate(`px(${JSON.stringify([p[0] + side * far, p[1], p[2]])})`);
      await mouse('mouseMoved', from); await mouse('mousePressed', from); await step(2);
      for (let k = 1; k <= 8; k++) { await mouse('mouseMoved', { x: from.x + (to.x - from.x) * k / 8, y: from.y + (to.y - from.y) * k / 8 }); await step(2); }
      await step(40); return to; };
    await tool('toolPinch');
    let at = await lead(1, .016);
    assert.equal(await evaluate('__lab.dragKind'), 'lip', '牵拉 pressed on a lip does not take it');
    let lips = await evaluate('__lab.lips');
    assert.ok(lips[0] > .99 && Math.abs(lips[1] - 1 / 3) < .02, `the left lip led 16 mm out: the sides are ${lips.map(x => x.toFixed(2))} open, not 1 and a third`);
    // (in the frame of the pelvic detail as drawn: the body may lean under the hand. The frame is read off the ends of
    // the cleft and turned about it until the led lip's own vertex of the frame lies where it is modelled: the other
    // lip's vertex, a third open, is not where the frame expects it)
    const off = await evaluate(`import('/src/lips.js').then(({ lipFrame }) => { const H = __lab.humanData, R = H.lipRest, D = lipsDrawn(), { start, list } = H.v3r, a = __lab.body.children[0].geometry.attributes.position.array;
      const P = []; for (const v of [R.A.fore, R.A.aft, R.A.left, R.A.right]) { const r = 3 * list[start[v]]; P[3 * v] = a[r]; P[3 * v + 1] = a[r + 1]; P[3 * v + 2] = a[r + 2]; }
      const F = lipFrame(P, R.A), { o, f } = F, k = R.list.indexOf(R.A.left), dot = (p, q) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
      const q0 = [0, 1, 2].map(c => D[3 * k + c] - o[c]), turn = Math.atan2(dot(q0, F.n), dot(q0, F.x)) - Math.atan2(R.open[3 * k + 1], R.open[3 * k]), C = Math.cos(turn), S = Math.sin(turn);
      const x = [0, 1, 2].map(c => C * F.x[c] + S * F.n[c]), n = [0, 1, 2].map(c => C * F.n[c] - S * F.x[c]); let w = 0;
      for (let i = 0; i < R.list.length; i++) { if (R.side[i] <= 0) continue; const q = [D[3 * i] - o[0], D[3 * i + 1] - o[1], D[3 * i + 2] - o[2]], l = [x, n, f].map(a => dot(q, a)); for (let c = 0; c < 3; c++) w = Math.max(w, Math.abs(l[c] - R.open[3 * i + c])); }
      return w; })`);
    assert.ok(off <= DRAWN, `the lip pulled open is drawn ${(1000 * off).toFixed(3)} mm from where it is modelled`);
    await mouse('mouseReleased', at); await step(90);
    assert.deepEqual(await evaluate('__lab.lips'), [0, 0], 'let go, the labia stay open');
    assert.equal(await evaluate(`apart(lipsDrawn(), ${JSON.stringify(before)})`), 0, 'let go, the labia are not drawn where they were');
    // half way: the right side, 6 mm
    at = await lead(-1, .006); lips = await evaluate('__lab.lips');
    assert.ok(Math.abs(lips[1] - .5) < .08 && lips[0] < lips[1], `the right lip led 6 mm out: the sides are ${lips.map(x => x.toFixed(2))} open, not about a half on the right`);
    await mouse('mouseReleased', at); await step(90);

    // ---- the hand does not open them; nor does the pull through fabric ----------------------------------------------
    await tool('toolHold'); at = await lead(1, .016);
    assert.deepEqual(await evaluate('__lab.lips'), [0, 0], '整手握 led across a lip opens it');
    await mouse('mouseReleased', at); await step(30);
    const bare = await evaluate('lipsDrawn()');
    await evaluate('click("#briefChoices [data-v=sport-briefs]"); 0'); await step(60);
    // (under briefs the lips are drawn as modelled, where the garment is fitted: nothing more for a pull to open)
    assert.deepEqual(await evaluate('__lab.lips'), [1, 1], 'under briefs the labia are not drawn as modelled');
    await tool('toolPinch'); at = await lead(1, .016);
    assert.notEqual(await evaluate('__lab.dragKind'), 'lip', '牵拉 over the briefs takes the lip under them');
    await mouse('mouseReleased', at); await step(60);
    await evaluate('click("#briefChoices [data-v=none]"); 0'); await step(60);
    assert.deepEqual(await evaluate('__lab.lips'), [0, 0], 'the briefs off, the labia are not closed again');
    { const d = await evaluate(`apart(lipsDrawn(), ${JSON.stringify(bare)})`); assert.ok(d <= 1e-5, `the briefs off, the labia are drawn ${(1000 * d).toFixed(4)} mm from where they were before them`); } // (the pull at the fabric moved the tissue under it: a micrometre of that is left; the garment on and off alone leaves the skin bit for bit, tools/check-keep-undressed.mjs)

    // ---- a thigh led out: its side opens with it, and stays so when the body is rebuilt -----------------------------
    await evaluate('__lab.setLegAngle("L", "abduct", 10); 0'); await step(120);
    assert.ok((await evaluate('__lab.lips'))[0] === 0, 'the left thigh 10 degrees out: its lip has opened');
    await evaluate('__lab.setLegAngle("L", "abduct", 30); 0'); await step(240);
    lips = await evaluate('__lab.lips'); const led = await evaluate('lipsDrawn()');
    assert.ok(lips[0] > .6 && lips[0] < .9 && lips[1] === 0, `the left thigh 30 degrees out: the sides are ${lips.map(x => x.toFixed(2))} open`);
    await evaluate('__lab.endLegAngle(); 0'); await step(60);
    const rebuilt = await evaluate('lipsDrawn()'), gone = await evaluate(`apart(lipsDrawn(), ${JSON.stringify(led)})`);
    assert.ok(gone <= RELEASE, `the thigh let go: the labia are drawn ${(1000 * gone).toFixed(3)} mm from where they were led`);
    assert.deepEqual(errors, [], 'the console shows errors');
    console.log(`labia: pulled open within ${(1000 * off).toFixed(4)} mm of the modelled lip, closed again bit for bit; a thigh led 30 degrees out opens its side ${lips[0].toFixed(2)}, let go ${(1000 * gone).toFixed(3)} mm (${1000 * RELEASE})`);
  } finally { browser.kill(); await Promise.race([exited, pause(3000).then(() => browser.kill('SIGKILL'))]); await rm(profile, { recursive: true, force: true, maxRetries: 3 }); }
}
await session('natural');
