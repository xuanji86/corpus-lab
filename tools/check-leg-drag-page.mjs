// Dragging a leg in the running preview, with real pointer events: node tools/check-leg-drag-page.mjs [URL]
// In the natural stance, the stockings on:
//   - with the hand tools, pressing the shin starts a leg drag by the ankle, pressing the knee one by the knee; dragged up
//     and out, the ankle follows the pointer (within FOLLOW pixels once the weight has settled), the knee bends and the
//     figure moves over the standing foot, which stays where it stood on the stage (within PLANT);
//   - let go: the leg pose is the dragged one (no stance chip pressed), the skin and the legwear drawn where they were
//     dragged (within RELEASE and FABRIC, on the stage); a press let go without a move changes nothing; the 自然 chip gives
//     back the body as it was, bit for bit;
//   - the arm the thigh comes to is led aside (src/reach.js: armsAside), drawn so while the leg is led; 垂手 stays pressed;
//   - the leg dragged shows its sliders (左腿/右腿), following it; a slider held moves its leg as a drag draws it (no
//     rebuild), another slider's range following (the knee bent, the thigh reaches further forward); let go, the body is
//     rebuilt with the slider's angles;
//   - 摆姿势: a joint pressed shows a ring for each of its directions (every ring joint of the four limbs); a ring led
//     along itself turns its angle as a slider does; another tool takes the rings away;
//   - the thigh raised level, the stocking's welt presses the skin as it pressed the standing leg (within WELT) and
//     no stocking fabric comes nearer its skin than standing (within NEAR);
//   - the thigh is still the hand's (the soft tissue), 牵拉 on the shin still takes the stocking, and a drag on the
//     background still turns the view.
// In the S-shaped stance: the weight-bearing leg lifted, the idle one straightens to stand (the pose's `stand`); let go
// and taken again, nothing jumps; put down where it stood, the stance is back. The lifted leg let go in the air and the
// other one taken by its shin: nothing jumps, that one is led too (its ankle following the pointer within FOLLOW), the
// first leg stays as it was put and the figure hangs where it was (within PLANT); let go, both legs are in the air.
// No error on the console. Prints the drawn frame's time while the leg moves, at the page's speed and four times slower.
import assert from 'node:assert/strict';
import { AWAKE } from './chrome.mjs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';

//   - tights over both thighs raised and parted (the S-shaped stance, a leg put up and the other led up by its sliders):
//     the skin does not show through them, drawn so while the leg is led and once it is let go (BARE: pixels of the
//     tights the skin covers, seen from the front below and from under the crotch, the tights drawn in one flat colour
//     with the skin shown and hidden; the gusset left between the thighs lay under the vulva's folds, and the fabric
//     on the groin went into its fold: 450 to 4500 pixels. src/legwear.js: span)
// lazy: PRESSED, FABRIC: a let-go leg is fitted with its lower wear again. The fabric is fitted as the body stood and
// carried to the pose as it was drawn (Legwear.fitPattern), and a stocking's welt presses as the leg stood (Legwear.asStood),
// but a brief's leg opening is measured again on the posed leg (hosiery-pressure.js: BriefPressure), so its groove can
// settle a little, and the fabric with it. To have none, keep the worn garment on the body as it stood and only draw
// it carried.
// WELT, NEAR (m): the welt's offset of each skin vertex along its normal, and the stockings' least clearance over
// their skin, raised against standing.
const base = (process.argv[2] ?? 'http://localhost:5178/').replace(/\?.*$/, ''), FOLLOW = 4, RELEASE = 1e-4, PRESSED = .004, FABRIC = .003, PLANT = .001, WELT = 2e-5, NEAR = 1e-4, BARE = 250;
const exe = process.env.CHROME_PATH ?? (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'google-chrome');
async function session(stance, rate) {
  const profile = await mkdtemp(path.join(tmpdir(), 'corpus-leg-drag-'));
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
    // the pixel of a body point; a body point on the stage; the drawn skin and legwear on the stage (every fifth vertex)
    await evaluate(`window.px = p => { const l = __lab, c = document.querySelector('#scene'), r = c.getBoundingClientRect(), v = new l.THREE.Vector3(...p).applyMatrix4(l.body.matrixWorld).project(l.camera); return { x: r.x + (1 + v.x) * r.width / 2, y: r.y + (1 - v.y) * r.height / 2 }; };
      window.staged = p => new __lab.THREE.Vector3(...p).applyMatrix4(__lab.body.matrixWorld).toArray();
      // getVertexPosition includes the live GPU morph weight during a preview.
      window.drawn = () => { const l = __lab, v = new l.THREE.Vector3(), of = mesh => { const out = []; for (let i = 0; i < mesh.geometry.attributes.position.count; i += 5) out.push(...mesh.getVertexPosition(i,v).applyMatrix4(l.body.matrixWorld).toArray()); return out; };
        // pressed: the drawn skin vertices (as skin) that a garment's elastic presses in or rolls up (hosiery-pressure.js)
        const H = l.humanData, { start, list } = H.v3r, n = l.body.children[0].geometry.attributes.position.count, pressed = new Uint8Array(Math.ceil(n / 5));
        for (const g of l.legwear.values()) { const own = g.cuffPressure?.own; if (own) for (let v = 0; v < H.n3; v++) if (own[v]) for (let q = start[v]; q < start[v + 1]; q++) if (list[q] % 5 === 0) pressed[list[q] / 5] = 1; }
        return { skin: of(l.body.children[0]), pressed: Array.from(pressed), fabric: [...l.legwear.values()].filter(g => g.mesh.visible).flatMap(g => of(g.mesh)) }; };
      // how far a and b are apart at most, over the points where (i) is true
      window.apartWhere = (a, b, where) => { let w = 0; for (let i = 0; i < a.length; i += 3) if (where(i / 3)) { const d = Math.hypot(a[i] - b[i], a[i + 1] - b[i + 1], a[i + 2] - b[i + 2]); if (d > w) { w = d; window.farthest = [a[i], a[i + 1], a[i + 2]].map(v => +v.toFixed(3)); } } return w; };
      window.apart = (a, b) => { let w = 0; for (let i = 0; i < a.length; i += 3) w = Math.max(w, Math.hypot(a[i] - b[i], a[i + 1] - b[i + 1], a[i + 2] - b[i + 2])); return w; }; 0`);
    const mark = (name, d = [0, 0, 0]) => evaluate(`px(__lab.humanData.landmarks.${name}.position.map((v, i) => v + ${JSON.stringify(d)}[i]))`);
    const press = async (p, n = 2) => { await mouse('mouseMoved', p); await mouse('mousePressed', p); await frames(n); };
    const round = v => JSON.stringify(v, (k, x) => typeof x === 'number' ? +x.toFixed(1) : x);
    const median = t => t.slice().sort((a, b) => a - b)[t.length >> 1];
    // the hip and thigh tissue swings as the figure shifts and keeps a set of some tenths of a millimetre until it falls
    // asleep (src/app/figure.js: updateLow): what is drawn is compared once it has
    const rested = async () => { for (let k = 0; k < 40 && await evaluate('__lab.lowerTissue.on'); k++) await frames(30); assert.ok(!await evaluate('__lab.lowerTissue.on'), 'the hip and thigh tissue does not come to rest under a held leg'); };
    // letting go settles the weight a last time: the pose it leaves is the one dragged, within SAME (degrees, metres)
    const SAME = 1e-3, same = (a, b) => typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) <= SAME
      : a && b && typeof a === 'object' && typeof b === 'object' ? Object.keys({ ...a, ...b }).every(k => same(a[k], b[k])) : a === b;
    if (rate > 1) await call('Emulation.setCPUThrottlingRate', { rate });

    if (stance === 'natural') {
      const base0 = await evaluate('Array.from(__lab.humanData.base0)'), idle = median(await frames(30));
      // the stockings' welts: what they press each skin vertex by, and the least the stockings keep over their skin
      await evaluate(`window.welt = () => { const g = [...__lab.legwear.values()].find(g => g.hose && g.mesh.visible), P = g.drawn, S = g.skin, N = g.skinNormals, seed = g.fineSeed; let least = Infinity;
        for (let i = 0; i < seed.length; i++) { const o = 3 * i, j = 3 * seed[i]; least = Math.min(least, (P[o] - S[j]) * N[j] + (P[o + 1] - S[j + 1]) * N[j + 1] + (P[o + 2] - S[j + 2]) * N[j + 2]); }
        return { own: Array.from(g.cuffPressure.own), least }; }; 0`);
      const welt0 = await evaluate('welt()');
      // ---- the shin, up and out ------------------------------------------------------------------------------------
      const grip = await mark('leftAnkle', [0, .14, .02]);
      await press(grip);
      assert.equal(await evaluate('__lab.dragKind'), 'leg', 'pressing the shin must take the leg');
      assert.deepEqual(await evaluate('[__lab.legDrag.side, __lab.legDrag.which]'), ['L', 'ankle'], 'the shin leads the left ankle');
      const ankle0 = await evaluate('px(__lab.legDrag.joints().ankle)'), stood = await evaluate('staged(__lab.humanData.landmarks.rightSole.position)'), times = [];
      let to = grip;
      for (let k = 1; k <= 24; k++) { to = { x: grip.x + 3 * k, y: grip.y - 5 * k }; await mouse('mouseMoved', to); times.push(...await frames(1)); }
      const all = median(times), p95 = times.slice().sort((a, b) => a - b)[Math.floor(.95 * (times.length - 1))];
      console.log(`CPU ×${rate}: while the leg moves, a frame takes ${all.toFixed(1)} ms (median), ${p95.toFixed(1)} ms (95th percentile); ${idle.toFixed(1)} ms with nothing held`);
      if (rate > 1) { await call('Emulation.setCPUThrottlingRate', { rate: 1 }); return; }
      await frames(90); await rested();
      const ankle = await evaluate('px(__lab.legDrag.joints().ankle)'), off = Math.hypot(ankle.x - (ankle0.x + to.x - grip.x), ankle.y - (ankle0.y + to.y - grip.y));
      const held = await evaluate('({ state: __lab.legDrag.state, pose: __lab.legDrag.pose, held: __lab.legDrag.held })');
      console.log(`the shin dragged up and out: the ankle within ${off.toFixed(1)} px of where the pointer leads it; the leg ${round(held.state)}, the figure moved ${(100 * held.pose.shift[0]).toFixed(1)} cm`);
      assert.ok(off <= FOLLOW, `the ankle strays ${off.toFixed(1)} px from where the pointer leads it`);
      assert.ok(held.state.knee > 20 && held.state.abduct > 5 && !held.held, 'the knee bends and the thigh swings out, short of every limit');
      assert.ok(held.pose.shift[0] < -.03, 'the figure moves over the standing foot');
      const shown = await evaluate(`({ limb: document.querySelector('#limbs [aria-pressed=true]')?.dataset.v, sliders: Object.fromEntries([...document.querySelectorAll('#limbSliders [data-limb=legL] input')].map(i => [i.dataset.angle, +i.value])) })`);
      assert.equal(shown.limb, 'legL', 'a leg dragged must show its own sliders');
      for (const [k, v] of Object.entries(shown.sliders)) assert.equal(v, Math.round(held.state[k]) || 0, `the ${k} slider must follow the leg dragged`);
      const before = await evaluate('drawn()');
      await mouse('mouseReleased', to); await frames(3);
      const after = await evaluate(`(()=>{ const d = drawn(), b = ${JSON.stringify(before)}; const under = i => d.pressed[i] || b.pressed[i]; return { skin: apartWhere(d.skin, b.skin, i => !under(i)), pressed: apartWhere(d.skin, b.skin, under), fabric: d.fabric.length === b.fabric.length ? apart(d.fabric, b.fabric) : -1, n: d.fabric.length / 3, pose: __lab.legPose, stanceCount: document.querySelectorAll('#stances [aria-pressed=true]').length, sole: staged(__lab.humanData.landmarks.rightSole.position) }; })()`);
      console.log(`let go: the drawn skin moves ${(1000 * after.skin).toFixed(3)} mm, ${(1000 * after.pressed).toFixed(2)} mm where an elastic presses it, the legwear ${(1000 * after.fabric).toFixed(2)} mm (${after.n} vertices looked at)`);
      assert.ok(same(after.pose, held.pose), `letting go must make the dragged angles the leg pose: ${round(after.pose)} for ${round(held.pose)}`);
      assert.ok(before.pressed.some(Boolean), 'Release comparison needs skin under a fitted elastic. Check the cuff pressure mask.');
      assert.equal(after.stanceCount, 0, 'no stance chip is pressed for a dragged pose');
      assert.ok(after.skin <= RELEASE, `the drawn skin jumps ${(1000 * after.skin).toFixed(2)} mm when the leg is let go`);
      assert.ok(after.pressed <= PRESSED, `the skin an elastic presses jumps ${(1000 * after.pressed).toFixed(2)} mm when the leg is let go`);
      assert.ok(after.n > 100 && after.fabric >= 0 && after.fabric <= FABRIC, `the legwear jumps ${(1000 * after.fabric).toFixed(2)} mm when the leg is let go`);
      // the arm the thigh came to is led aside (drawn so while the leg was led: the skin above did not jump); the arm pose asked for stays
      const arms = await evaluate(`({ asked: __lab.params.arms, drawn: __lab.humanData.arms, chip: document.querySelector('#arms [aria-pressed=true]')?.dataset.v })`);
      assert.ok(arms.asked === 'down' && arms.chip === 'down' && arms.drawn?.L?.off > arms.drawn?.R?.off + 3, `the left arm must be led aside by the thigh, the arms still asked to hang: ${JSON.stringify(arms)}`);
      console.log(`the left arm led aside by the thigh: off ${arms.drawn.L.off.toFixed(1)} (the right ${arms.drawn.R.off.toFixed(1)})`);
      const slip = Math.hypot(after.sole[0] - stood[0], after.sole[2] - stood[2]);
      assert.ok(slip <= PLANT, `the standing foot is ${(1000 * slip).toFixed(1)} mm from where it stood`);
      // ---- the knee; a press without a move --------------------------------------------------------------------------
      const pose = JSON.stringify(after.pose), knee = await evaluate('px(__lab.humanData.landmarks.leftKnee.position)');
      await press(knee);
      assert.deepEqual(await evaluate('[__lab.dragKind, __lab.legDrag?.which]'), ['leg', 'knee'], 'pressing the knee must lead the knee');
      await mouse('mouseReleased', knee); await frames(3);
      assert.equal(JSON.stringify(await evaluate('__lab.legPose')), pose, 'a press let go without a move changes nothing');
      // 自然: the body as it was
      await evaluate(`document.body.classList.contains("panel-closed") && panelToggle.click(); click("[data-tab=build]"); click('#stances [data-v="natural"]'); 0`); await frames(3);
      const first = await evaluate(`(()=>{ const B = __lab.humanData.base0, A = ${JSON.stringify(base0)}; for (let i = 0; i < B.length; i++) if (B[i] !== Math.fround(A[i])) return i; return -1; })()`);
      assert.equal(first, -1, '自然 must give back the body as it was, bit for bit');
      assert.equal(await evaluate(`document.querySelector('#stances [aria-pressed=true]')?.dataset.v`), 'natural', 'the 自然 chip must be pressed again');
      // A body slider previews both the skin and the stocking without rebuilding their solvers.
      const legBox = await evaluate(`(()=>{
        const i=document.querySelector('[data-leg=thigh]'); i.scrollIntoView({block:'center'});
        const r=i.getBoundingClientRect(); window.prior=__lab.humanData; window.priorDraw=drawn();
        return {x:r.x+.5*r.width,y:r.y+.5*r.height,w:r.width};
      })()`);
      await press(legBox);
      const wider = {x:legBox.x+.24*legBox.w,y:legBox.y};
      await mouse('mouseMoved',wider); await frames(2);
      const preview = await evaluate(`(()=>{const d=drawn(); return {same:__lab.humanData===prior, skin:apart(d.skin,priorDraw.skin), cloth:apart(d.fabric,priorDraw.fabric)};})()`);
      assert.ok(preview.same && preview.skin>.002 && preview.cloth>.002, 'Slider should move both surfaces on the old fit until release. Check pointer capture. '+JSON.stringify(preview));
      await mouse('mouseReleased',wider); await frames(2);
      assert.ok(await evaluate('__lab.humanData!==prior && __lab.humanData.legs.thigh>0'), 'Releasing a body slider must commit the new shape and fit.');
      await evaluate('__lab.setLegs({thigh:0});click("#strainMode");click("#bounce");0');
      const strain = await evaluate(`(()=>{
        const l=__lab, a=l.body.children[0].geometry.attributes.aStrain.array,{start,list}=l.humanData.v3r;
        function peak(){let m=0;for(const v of l.lowerTissue.dyn3)for(let i=start[v];i<start[v+1];i++)m=Math.max(m,a[list[i]]);return m;}
        let motion=0;for(let i=0;i<25;i++){stepScreen();motion=Math.max(motion,peak());}
        l.tick(240);click('#surfaceMode');return {motion,rest:peak()};
      })()`);
      assert.ok(strain.motion>.001 && strain.rest<.001, 'Lower skin strain must respond to motion and clear on rest. Check the lower tissue rows. '+JSON.stringify(strain));
      console.log('thigh slider preview and lower skin strain',preview,strain);
      // ---- a slider: the leg follows it as a drag draws it, let go it is rebuilt -------------------------------------
      const slider = key => `document.querySelector('#limbSliders [data-limb=legL] [data-angle=${key}]')`;
      const box = await evaluate(`(()=>{ const i = ${slider('knee')}; i.scrollIntoView({ block: 'center' }); const r = i.getBoundingClientRect(); return { x: r.x, y: r.y + r.height / 2, w: r.width, min: +i.min, max: +i.max, value: +i.value, flex: +${slider('flex')}.max }; })()`);
      await evaluate('window.H0 = __lab.humanData; 0');
      const start = { x: box.x + box.w * (box.value - box.min) / (box.max - box.min), y: box.y }, end = { x: box.x + box.w + 10, y: box.y };
      await mouse('mouseMoved', start); await mouse('mousePressed', start); await frames(1);
      for (let k = 1; k <= 12; k++) {
        await mouse('mouseMoved', { x: start.x + k * (end.x - start.x) / 12, y: box.y }); await frames(2);
        assert.deepEqual(await evaluate(`[__lab.humanData === H0, __lab.legDrag?.which]`), [true, null], 'a slider held draws the leg as a drag that holds no joint, the body not rebuilt');
      }
      await frames(60);
      const bent = await evaluate(`({ state: __lab.legDrag.state, flex: +${slider('flex')}.max })`);
      assert.ok(Math.abs(bent.state.knee - box.max) < .01, `the knee bends as far as its slider goes: ${bent.state.knee} of ${box.max}`);
      assert.ok(bent.flex > box.flex, `the knee bent, the thigh's slider reaches further forward: ${box.flex} then ${bent.flex}`);
      await mouse('mouseReleased', end); await frames(3);
      const let1 = await evaluate(`({ rebuilt: __lab.humanData !== H0, drag: __lab.legDrag, L: __lab.legPose?.L, knee: +${slider('knee')}.value, chips: document.querySelectorAll('#stances [aria-pressed=true]').length })`);
      assert.ok(let1.rebuilt && !let1.drag && Math.abs(let1.L?.knee - box.max) < .01 && let1.knee === box.max && !let1.chips, `a slider let go makes its angles the leg pose: ${JSON.stringify(let1)}`);
      console.log(`slider: the knee bent to ${let1.L.knee.toFixed(1)}, the thigh's slider then reaches ${bent.flex} (${box.flex} with the leg straight); the body rebuilt only when let go`);
      await evaluate(`click('#stances [data-v="natural"]'); 0`); await frames(3);
      await evaluate('click("#closePanel"); 0'); await frames(30);
      // ---- the rotation rings (src/app/rings.js) -------------------------------------------------------------------------
      await evaluate('click("#toolPose"); 0'); await frames(2);
      const tap = async at => { await mouse('mouseMoved', at); await mouse('mousePressed', at); await frames(1); await mouse('mouseReleased', at); await frames(3); };
      let ringed = 0;
      for (const limb of ['legL', 'legR', 'armL', 'armR']) {
        const joints = await evaluate(`__lab.ringJoints('${limb}').map(j => ({ name: j.name, at: px(j.centre), keys: Object.keys(j.axes), axes: Object.values(j.axes).map(a => a && Math.hypot(...a)) }))`);
        for (const j of joints) {
          assert.ok(j.axes.every(l => Math.abs(l - 1) < 1e-6), `${limb} ${j.name}: every direction must have an axis`);
          await tap(j.at);
          const got = await evaluate(`({ ...__lab.rings, drawn: [...document.querySelectorAll('#rings .hit')].map(h => h.dataset.key + (h.getAttribute('d').length > 100 ? '' : ' (not drawn)')) })`);
          assert.deepEqual(got, { limb, joint: j.name, keys: j.keys, drawn: j.keys }, `${limb}: pressed at its ${j.name}, that joint must show a ring for each of its directions`);
          ringed += j.keys.length;
        }
      }
      // the left knee's ring taken and led along itself: the knee turns the way the ring goes round, drawn as a slider draws it
      await tap(await evaluate(`px(__lab.ringJoints('legL')[1].centre)`));
      const ring = await evaluate(`(()=>{ const h = document.querySelector('#rings .hit[data-key=knee]'), r = document.querySelector('#scene').getBoundingClientRect(), n = h.getTotalLength(), a = h.getPointAtLength(.3 * n), b = h.getPointAtLength(.3 * n + 30); window.H0 = __lab.humanData; return { a: { x: r.x + a.x, y: r.y + a.y }, b: { x: r.x + b.x, y: r.y + b.y } }; })()`);
      await mouse('mouseMoved', ring.a); await mouse('mousePressed', ring.a); await frames(1);
      for (let k = 1; k <= 6; k++) { await mouse('mouseMoved', { x: ring.a.x + k * (ring.b.x - ring.a.x) / 6, y: ring.a.y + k * (ring.b.y - ring.a.y) / 6 }); await frames(2); }
      await frames(40);
      const turned = await evaluate(`({ same: __lab.humanData === H0, which: __lab.legDrag?.which, knee: __lab.legDrag?.state.knee, held: document.querySelectorAll('#rings path.held').length })`);
      assert.ok(turned.same && turned.which === null && turned.knee > 5 && turned.held === 1, `the knee's ring led 30 px along itself must bend the knee, the body not rebuilt: ${JSON.stringify(turned)}`);
      await mouse('mouseReleased', ring.b); await frames(3);
      const let2 = await evaluate(`({ rebuilt: __lab.humanData !== H0, drag: __lab.legDrag, knee: __lab.legPose?.L?.knee, rings: __lab.rings?.joint })`);
      assert.ok(let2.rebuilt && !let2.drag && Math.abs(let2.knee - turned.knee) < .01 && let2.rings === '膝', `the ring let go makes its angle the leg pose, the rings still shown: ${JSON.stringify(let2)}`);
      console.log(`rings: ${ringed} rings over the 14 joints of the four limbs, each shown where its joint is pressed; the knee's led 30 px bends it ${turned.knee.toFixed(1)}°`);
      // ---- the thigh raised level: the welt presses as the leg stood ------------------------------------------------
      await evaluate(`__lab.setLegAngle('L', 'flex', 85); 0`); await frames(40); await evaluate(`__lab.setLegAngle('L', 'knee', 95); 0`); await frames(40); await evaluate('__lab.endLegAngle(); 0'); await frames(30);
      const welt1 = await evaluate('welt()'), raisedTo = await evaluate('__lab.legPose?.L?.flex');
      let weltOff = 0, welted = 0; welt0.own.forEach((d, i) => { weltOff = Math.max(weltOff, Math.abs(d - welt1.own[i])); if (d) welted++; });
      assert.ok(raisedTo > 80 && welted > 500, `the thigh must be raised (${raisedTo}) under a welt that presses (${welted} skin vertices) ` + JSON.stringify(await evaluate('__lab.legPose')));
      assert.ok(weltOff <= WELT, `the welt presses a raised thigh ${(1000 * weltOff).toFixed(3)} mm off what it pressed standing`);
      assert.ok(welt1.least >= welt0.least - NEAR, `raised, the stockings come within ${(1000 * welt1.least).toFixed(2)} mm of their skin (${(1000 * welt0.least).toFixed(2)} standing)`);
      console.log(`the thigh raised to ${raisedTo.toFixed(0)}°: the welt presses ${welted} skin vertices within ${(1000 * weltOff).toFixed(4)} mm of standing (${1000 * WELT}); the stockings keep ${(1000 * welt1.least).toFixed(2)} mm over their skin (${(1000 * welt0.least).toFixed(2)} standing)`);
      // another tool: no rings
      await evaluate(`click("#toolHold"); document.body.classList.contains("panel-closed") && panelToggle.click(); click("[data-tab=build]"); click('#stances [data-v="natural"]'); 0`); await frames(3);
      assert.equal(await evaluate(`document.querySelector('#rings').childElementCount`), 0, 'the rings go with the tool');
      await evaluate('click("#closePanel"); 0'); await frames(30);
      // ---- the thigh, 牵拉, the background ---------------------------------------------------------------------------
      const thigh = await evaluate(`(()=>{ const L = __lab.humanData.landmarks, h = L.leftHip.position, k = L.leftKnee.position; return px(h.map((v, i) => v + .45 * (k[i] - v))); })()`);
      await press(thigh, 3); const onThigh = await evaluate('__lab.dragKind'); await mouse('mouseReleased', thigh); await frames(10);
      assert.equal(onThigh, 'squeeze', `the hand on the thigh must take the thigh (${onThigh})`);
      const shin = await mark('leftAnkle', [0, .14, .02]);
      await evaluate('click("#toolPinch"); 0'); await frames(2);
      await press(shin, 3); const pulled = await evaluate('__lab.dragKind'); await mouse('mouseReleased', shin); await frames(10);
      assert.equal(pulled, 'legwear', `牵拉 on the stockinged shin must take the stocking (${pulled})`);
      assert.equal(await evaluate('__lab.legPose'), null, '牵拉 on the stocking must not pose the leg');
      await evaluate('click("#toolHold"); 0');
      const bg = { x: 120, y: 450 }; await press(bg, 1);
      assert.equal(await evaluate('__lab.dragKind'), 'view', 'a drag on the background must turn the view');
      await mouse('mouseMoved', { x: 200, y: 450 }); await frames(2); await mouse('mouseReleased', { x: 200, y: 450 }); await frames(2);
      // Read the uniforms of the programs actually drawn, including the garment.
      const hip = await evaluate(`(()=>{
        const l=__lab, gl=l.renderer.getContext(), skin=l.body.children[0], briefs=l.legwear.get('sport-briefs').mesh;
        const read=(mesh,name)=>{
          const p=l.renderer.properties.get(mesh.material).currentProgram.program;
          return gl.getUniform(p,gl.getUniformLocation(p,name));
        };
        const load=mesh=>read(mesh,'uHip[0]')[3];
        click('#strainMode');l.tick(1);const rest=load(skin);
        l.setLegAngle('L','abduct',35); l.tick(2);const early=load(skin);
        l.tick(55);const held=load(skin),cloth=load(briefs);
        l.endLegAngle();l.tick(2);const released=load(skin);
        l.setLegAngle('R','abduct',5);l.tick(9);
        l.setLegAngle('R','abduct',35);l.tick(45);l.endLegAngle();l.tick(2);
        const both=load(skin), left=l.legPose.L.abduct, right=l.legPose.R.abduct;
        click('#surfaceMode');l.tick(1);const off=read(skin,'uShowStrain');
        l.setLegPose(null);click('#strainMode');l.tick(1);
        return {rest,early,held,cloth,released,both,left,right,off,back:load(skin),error:gl.getError()};
      })()`);
      assert.ok(hip.rest===0 && hip.early>0 && hip.early<hip.held && hip.held===hip.cloth && Math.abs(hip.released-hip.held)<.0001 &&
        hip.left===35 && hip.right===35 && hip.both>hip.held && hip.off===0 && hip.back===0 && !hip.error,
        'Hip strain must follow the drawn joints and fitted cloth, settle without a pop and clear on reset. '+JSON.stringify(hip));
      console.log('hip strain diagram',JSON.stringify(hip));
    } else {
      // ---- the S-shaped stance: the weight-bearing leg lifted, the idle one stands -----------------------------------
      const [bearing, idleSide] = await evaluate(`(()=>{ const L = __lab.humanData.landmarks; return L.leftKnee.position[2] > L.rightKnee.position[2] ? ['right', 'L'] : ['left', 'R']; })()`);
      const grip = await mark(bearing + 'Ankle', [0, .14, .02]), out = bearing === 'right' ? -1 : 1;
      await press(grip);
      assert.equal(await evaluate('__lab.dragKind'), 'leg', 'pressing the shin must take the leg');
      let to = grip; for (let k = 1; k <= 20; k++) { to = { x: grip.x + out * 4 * k, y: grip.y - 5 * k }; await mouse('mouseMoved', to); await frames(1); }
      await frames(120); await rested();
      const held = await evaluate('__lab.legDrag.pose'), before = await evaluate('drawn()');
      console.log(`the S-shaped stance, the ${bearing} leg lifted: the other leg stands ${round(held.stand?.a)}, the figure moved ${(100 * held.shift[0]).toFixed(1)} / ${(100 * held.shift[1]).toFixed(1)} cm`);
      assert.equal(held.stand?.side, idleSide, 'the idle leg takes the weight');
      assert.ok(held.stand.a.knee < 1, `the leg that takes the weight stands with its knee bent ${held.stand.a.knee.toFixed(1)}°`);
      await mouse('mouseReleased', to); await frames(3);
      const after = await evaluate(`(()=>{ const d = drawn(), b = ${JSON.stringify(before)}; const under = i => d.pressed[i] || b.pressed[i]; return { pressed: apartWhere(d.skin, b.skin, under), skin: apartWhere(d.skin, b.skin, i => !under(i)), at: window.farthest, pose: __lab.legPose }; })()`);
      assert.ok(same(after.pose, held), `letting go must make the dragged angles the leg pose: ${round(after.pose)} for ${round(held)}`);
      assert.ok(after.skin <= RELEASE, `the drawn skin jumps ${(1000 * after.skin).toFixed(2)} mm when the leg is let go (most at ${after.at}, on the stage)`);
      assert.ok(after.pressed <= PRESSED, `the skin an elastic presses jumps ${(1000 * after.pressed).toFixed(2)} mm when the leg is let go`);
      // taken again where it is: nothing jumps; put down where it stood: the stance is back
      const again = await evaluate(`px(__lab.humanData.landmarks.${bearing}Ankle.position.map((v, i) => v + [0, .14, .02][i]))`);
      const released = await evaluate('drawn()');
      await press(again, 3);
      const taken = await evaluate(`(()=>{ const d = drawn(), b = ${JSON.stringify(released)}; return { kind: __lab.dragKind, skin: apart(d.skin, b.skin) }; })()`);
      assert.equal(taken.kind, 'leg', 'the lifted leg is taken again');
      assert.ok(taken.skin <= RELEASE, `the drawn skin jumps ${(1000 * taken.skin).toFixed(2)} mm when the lifted leg is taken again`);
      // (back by as far as it was lifted, and a little into the floor)
      const down = { x: again.x - (to.x - grip.x), y: again.y - (to.y - grip.y) + 40 };
      for (let k = 1; k <= 20; k++) { await mouse('mouseMoved', { x: again.x + (down.x - again.x) * k / 20, y: again.y + (down.y - again.y) * k / 20 }); await frames(1); }
      await frames(120);
      const back = await evaluate('__lab.legDrag.pose');
      await mouse('mouseReleased', down); await frames(3);
      const off = back.stand ? Math.max(...Object.keys(back.stand.a).map(k => Math.abs(back.stand.a[k] - back[idleSide][k]))) : 0;
      console.log(`put down again: the other leg ${back.stand ? `still stands ${round(back.stand.a)}, ${off.toExponential(1)}° from how the stance has it` : 'is as the stance has it'}`);
      assert.equal(back.stand, null, 'the foot put down again, the idle leg is back as the stance has it');
      // ---- lifted again and let go in the air; the other leg taken ------------------------------------------------------
      const g1 = await mark(bearing + 'Ankle', [0, .14, .02]); await press(g1);
      let up = g1; for (let k = 1; k <= 20; k++) { up = { x: g1.x + out * 4 * k, y: g1.y - 5 * k }; await mouse('mouseMoved', up); await frames(1); }
      await frames(120); await mouse('mouseReleased', up); await frames(3);
      assert.equal(await evaluate('__lab.legPose?.stand?.side'), idleSide, 'the lifted leg let go in the air, the idle leg bears the weight');
      const B = bearing === 'right' ? 'R' : 'L', lifted = await evaluate('__lab.legPose'), trunk = 'staged(__lab.humanData.landmarks.pelvis.position)', at0 = await evaluate(trunk), shown = await evaluate('drawn().skin');
      const g2 = await mark((idleSide === 'L' ? 'left' : 'right') + 'Ankle', [0, .14, .02]); await press(g2, 3);
      assert.deepEqual(await evaluate('[__lab.dragKind, __lab.legDrag?.side]'), ['leg', idleSide], 'the leg that bears the weight is taken by its shin');
      const took = await evaluate(`apart(drawn().skin, ${JSON.stringify(shown)})`);
      assert.ok(took <= RELEASE, `the drawn skin jumps ${(1000 * took).toFixed(2)} mm when the other leg is taken`);
      const from = await evaluate('px(__lab.legDrag.joints().ankle)');
      let to2 = g2; for (let k = 1; k <= 20; k++) { to2 = { x: g2.x - out * 3 * k, y: g2.y - 4 * k }; await mouse('mouseMoved', to2); await frames(1); }
      await frames(120); await rested();
      const other = await evaluate(`({ held: __lab.legDrag.held, state: __lab.legDrag.state, pose: __lab.legDrag.pose, ankle: px(__lab.legDrag.joints().ankle), at: ${trunk} })`);
      const stray = Math.hypot(other.ankle.x - (from.x + to2.x - g2.x), other.ankle.y - (from.y + to2.y - g2.y)), moved = Math.hypot(...other.at.map((v, c) => v - at0[c]));
      console.log(`the other leg taken while one is in the air: led ${round(other.state)}, its ankle within ${stray.toFixed(1)} px of where the pointer leads it; the figure hangs ${(1000 * moved).toFixed(2)} mm from where it was`);
      assert.ok(!other.held, 'the other leg taken while one is in the air must not be held back');
      assert.ok(stray <= FOLLOW, `the other leg's ankle strays ${stray.toFixed(1)} px from where the pointer leads it`);
      assert.ok(same(other.pose[B], lifted[B]) && other.pose.stand === null, `the leg lifted first must stay as it was put, no leg standing: ${round(other.pose)}`);
      assert.ok(moved <= PLANT, `the figure moves ${(1000 * moved).toFixed(2)} mm with both feet off the floor`);
      const before2 = await evaluate('drawn()');
      await mouse('mouseReleased', to2); await frames(3);
      const hung = await evaluate(`(()=>{ const d = drawn(), b = ${JSON.stringify(before2)}; const under = i => d.pressed[i] || b.pressed[i]; return { skin: apartWhere(d.skin, b.skin, i => !under(i)), raised: __lab.humanData.raised, pose: __lab.legPose }; })()`);
      assert.ok(same(hung.pose, other.pose) && hung.raised === 'both', `let go, both legs are in the air as dragged (raised: ${hung.raised})`);
      assert.ok(hung.skin <= RELEASE, `the drawn skin jumps ${(1000 * hung.skin).toFixed(2)} mm when the second leg is let go`);
    }
    if (stance === 'sway' && rate === 1) {
      await evaluate(`window.bare = () => { const l = __lab, T = l.THREE, g = l.legwear.get('pantyhose-01'), cv = l.renderer.domElement, flat = new T.MeshBasicMaterial({ color: 0xff00ff, side: T.DoubleSide, toneMapped: false }), keep = g.mesh.material; let skin; l.camera.parent.traverseVisible(o => { if (o.geometry?.hasAttribute('aMask')) skin = o; });
        const at = new T.Vector3(0, -.13, .03).applyMatrix4(l.body.matrixWorld), was = [l.camera.position.clone(), l.camera.quaternion.clone()], out = [], is = (p, i) => p[i] > 200 && p[i + 1] < 60 && p[i + 2] > 180;
        const grab = () => { const c = document.createElement('canvas'); c.width = cv.width; c.height = cv.height; const x = c.getContext('2d', { willReadFrequently: true }); l.tick(1); x.drawImage(cv, 0, 0); return x.getImageData(0, 0, c.width, c.height).data; };
        g.mesh.material = flat;
        for (const pitch of [-.6, -1.3]) { l.camera.position.set(0, Math.sin(pitch), Math.cos(pitch)).multiplyScalar(.7).add(at); l.camera.lookAt(at); l.camera.updateMatrixWorld(); skin.visible = false; const a = grab(); skin.visible = true; const b = grab(); let fabric = 0, through = 0; for (let i = 0; i < a.length; i += 4) if (is(a, i)) { fabric++; if (!is(b, i)) through++; } out.push({ fabric, through }); }
        g.mesh.material = keep; flat.dispose(); l.camera.position.copy(was[0]); l.camera.quaternion.copy(was[1]); l.camera.updateMatrixWorld(); return out; };
        __lab.setLegPose(null); __lab.setArms('up'); click('#briefChoices [data-v=none]'); click('#hoseChoices [data-v="pantyhose-01"]'); 0`);
      await frames(60);
      const up = { flex: 95, abduct: 40, turn: 10, knee: 100 };
      await evaluate(`__lab.setLegPose({ L: ${JSON.stringify({ ...up, pitch: 0, out: 0, tilt: 0, toes: 0 })}, R: null, shift: [0, 0], stand: null, lift: .35 }); 0`); await frames(10);
      for (const [k, v] of Object.entries(up)) { await evaluate(`__lab.setLegAngle('R', '${k}', ${v}); 0`); await frames(30); }
      await frames(30);
      const led = await evaluate('bare()');
      await evaluate('__lab.endLegAngle(); 0'); await frames(5);
      const let_ = await evaluate('bare()'), worst = l => Math.max(...l.map(v => v.through));
      console.log(`tights over both thighs raised: the skin covers ${led.map(v => v.through).join(' / ')} of their pixels while the leg is led, ${let_.map(v => v.through).join(' / ')} let go (${BARE}; of ${let_.map(v => v.fabric).join(' / ')})`);
      assert.ok([...led, ...let_].every(v => v.fabric > 20000), `the tights must be in view: ${JSON.stringify([led, let_])}`);
      assert.ok(worst(led) <= BARE, `the skin shows through the tights while the second leg is led up: ${worst(led)} pixels (src/legwear.js: span)`);
      assert.ok(worst(let_) <= BARE, `the skin shows through the tights once both legs are up and let go: ${worst(let_)} pixels (src/legwear.js: span)`);
    }
    assert.deepEqual(errors, [], 'console errors');
    console.log(`leg drag in the page ok (${stance})`);
  } finally { browser.kill(); await Promise.race([exited, pause(3000).then(() => browser.kill('SIGKILL'))]); await rm(profile, { recursive: true, force: true, maxRetries: 3 }); }
}
await session('natural', 1);
await session('natural', 4);
await session('sway', 1);
