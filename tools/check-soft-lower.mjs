// Start the preview, then run node tools/check-soft-lower.mjs [URL] [--shots DIR]. Requires Node 22+ and a local Chrome.
// The soft tissue of the buttocks, thighs, belly and flanks (human.js: lowerBody, drawn by app/figure.js) in the real
// page, with real pointer gestures and frames stepped by hand:
//   - each outfit (bare, briefs, briefs + stockings, pantyhose): a press (按压), the whole hand (整手握) and
//     two fingers (双指捏), on the buttock (from behind) and on the front of the thigh, through the lower wear
//     where it covers them: the drawn skin dents by millimetres and bulges beside the contact, the tissue
//     keeps its volume (1 %), no worn fabric vertex is drawn under the skin it lies on or (unless the glove leaves no more) within 0.8 mm of it, fabric pressed through
//     goes in with the skin, nothing takes hold of the fabric (the pointer holds the tissue, no layer is
//     gripped), and after letting go the tissue falls asleep exactly at rest (drawn rows bit-identical to
//     before, those of the legs and those of the reshapable skin the belly lies under, positions and normals) with
//     the fabric drawn exactly where it was, untorn;
//   - the same three tools on the belly (at the mirror plane) and on the left flank, bare and under pantyhose, and
//     with the waist sliders full under briefs;
//     with a glove (整手握, 双指捏) no worn fabric is drawn inside it over skin outside it (0.5 mm), and the
//     whole hand meets neither hanging hand nor the other leg (app/input.js: crowding);
//   - the same tools on a stocking over the calf (no soft tissue under it) lead the leg by its shin and take hold
//     of no fabric (let go without a move, nothing has moved);
// Only the pull (牵拉) takes hold of the lower wear (app/input.js: pick, pointerdown).
// --only OUTFIT: one outfit (bare, briefs, stockings, pantyhose) or motion for the posture tests. --no-pull: without the stocking pull.
//   - a bounce: the tissue swings, decays and falls asleep at rest within 4 s; the fabric follows it.
//     while it swings the fabric is redrawn in part (legwear.js: drawSurface); every such frame is the whole
//     redraw's to the bit, positions and normals;
// --shots DIR: also save the frames (gestures held, bounce peak and settled, back and side views, two leg presets).
import assert from 'node:assert/strict';
import { AWAKE } from './chrome.mjs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';

const argv = process.argv.slice(2), shotsAt = argv.indexOf('--shots'), shots = shotsAt >= 0 ? argv[shotsAt + 1] : null;
const url = argv.find((a, i) => !a.startsWith('--') && !['--shots', '--only'].includes(argv[i - 1])) ?? 'http://localhost:5178/';
const profile = await mkdtemp(path.join(tmpdir(), 'corpus-soft-lower-'));
const exe = process.env.CHROME_PATH ?? (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'google-chrome');
const browser = spawn(exe, ['--headless', ...AWAKE, '--no-first-run', '--hide-scrollbars', '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'], { stdio: 'ignore' });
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
    if (reply.error) throw Error(method + ': ' + reply.error.message); return reply.result;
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
  await evaluate('stepScreen(); window.click = s => document.querySelector(s).click(); click("#closePanel"); click("[data-frame=full]"); __lab.tick(4, 1/120); 0');
  await evaluate('(' + setupSoftLowerProbe.toString() + ')()');
  assert.ok(await evaluate('Boolean(__lab.low && __lab.lowerTissue)'), 'The page has no lower-body tissue. ' + await evaluate('JSON.stringify([String(__lab.low), Boolean(__lab.humanData.reaction), Boolean(__lab.humanData.legAsset), Object.keys(__lab).join()])'));
  if (shots) await mkdir(shots, { recursive: true });
  const capture = async name => { if (!shots) return; await evaluate('__lab.tick(1, 1/120); 0'); const { data } = await call('Page.captureScreenshot', { format: 'png' }); await writeFile(path.join(shots, name + '.png'), Buffer.from(data, 'base64')); };
  const mouse = (type, p) => call('Input.dispatchMouseEvent', { type: { down: 'mousePressed', move: 'mouseMoved', up: 'mouseReleased' }[type], x: p.x, y: p.y, button: 'left', buttons: type === 'up' ? 0 : 1, clickCount: 1 });
  const tick = n => evaluate(`__lab.tick(${n}, 1/120); 0`);
  const choose = (group, id) => `click('#${group} [data-v="${id}"]')`;
  const OUTFITS = {
    bare: [['briefChoices', 'none'], ['hoseChoices', 'none'], ['beltChoices', 'none']],
    briefs: [['briefChoices', 'sport-briefs'], ['hoseChoices', 'none'], ['beltChoices', 'none']],
    stockings: [['briefChoices', 'sport-briefs'], ['hoseChoices', 'sheer-stockings'], ['beltChoices', 'none']],
    pantyhose: [['briefChoices', 'none'], ['hoseChoices', 'pantyhose-01'], ['beltChoices', 'none']],
  };
  async function dress(outfit, legs = null) {
    await evaluate(`${OUTFITS[outfit].map(([g, v]) => choose(g, v)).join(';')}; ${legs ? `__lab.setLegs(${JSON.stringify(legs)});` : ''} __lab.tick(300, 1/120); 0`);
  }
  const TOOLS = { push: '#toolPush', hold: '#toolHold', squeeze: '#toolSqueeze' }, VIEWS = { buttock: 180, thigh: 0, belly: 0, flank: 30 }, THIN = ['belly', 'flank'];
  const COVERS = { bare: [], briefs: ['buttock'], stockings: ['buttock', 'thigh'], pantyhose: ['buttock', 'thigh'] }; // the parts each outfit's targets lie under
  // Step until the tissue is asleep and the body back from any pull reaction (at most 10 s); with the time it took.
  async function settle() {
    let t = 0;
    for (; t < 10 && !await evaluate('__lab.low.awake <= 0 && !__lab.reaction.drawn'); t += .5) await tick(60);
    return { ...await evaluate('slp.rest()'), cloth: await evaluate('slp.cloth()'), seconds: t };
  }
  const results = [];
  // One gesture held still, measured, then let go. part: 'buttock' (seen from behind) or 'thigh' (from the front).
  async function gesture(outfit, part, tool, view = VIEWS[part], shot = null, full = false) {
    await evaluate(`click(${JSON.stringify(TOOLS[tool])}); slp.camera(${JSON.stringify(part)}, ${view}); __lab.tick(2, 1/120); slp.remember(); 0`);
    const at = await evaluate(`slp.target(${JSON.stringify(part)})`);
    assert.ok(at, `${outfit} ${part} ${tool}: no visible soft ${part} to reach`);
    const bare = await evaluate(`slp.pokes(${JSON.stringify(at.world)})`); // (skin out of the fabric before the gesture: at a hem)
    await mouse('down', at); await tick(tool === 'push' ? 40 : 80);
    const held = await evaluate(`({ ...slp.read(${JSON.stringify(tool)}, ${JSON.stringify(at.world)}), worn: slp.fabricDent(${JSON.stringify(at.world)}, ${JSON.stringify(tool)}), cloth: slp.cloth(), inGlove: slp.glove(${JSON.stringify(at.world)}), pokes: slp.pokes(${JSON.stringify(at.world)}) })`);
    if (shot) { await capture(shot); await evaluate(`slp.camera(${JSON.stringify(part)}, ${view + 40}, .55); 0`); await capture(shot + '-close'); }
    await mouse('up', at);
    const after = await settle();
    const tag = `${outfit} ${part} ${tool}`;
    assert.ok(held.engaged, tag + ': the gesture did not take hold of the tissue. ' + JSON.stringify(held));
    assert.ok(held.dent > 2, tag + ': the pressed skin must dent by millimetres. ' + JSON.stringify(held));
    // (the thin layer on a flat belly or flank dents as a broad dish, without a rim; with the waist sliders full it bulges
    // beside a whole hand; under a fingertip the dish is still broad, and what it displaces spreads over the whole side)
    if (!THIN.includes(part) || full && tool !== 'push') assert.ok(held.bulge > .2, tag + ': the displaced tissue must bulge beside the contact. ' + JSON.stringify(held) + await evaluate('JSON.stringify(lastHist)'));
    assert.ok(held.volume < .01, tag + ': the tissue lost volume. ' + JSON.stringify(held));
    assert.equal(held.under, 0, tag + ': worn fabric drawn under its skin. ' + JSON.stringify(held));
    // nearer than this the skin shows between the fabric's vertices beside the hand (legwear.js: HELD); only under
    // the glove, where the glove itself is that near the skin, may the fabric be nearer
    if (held.checked) assert.ok(held.glove ? held.inGlove.thin === 0 : held.least > .8, tag + ': worn fabric drawn within 0.8 mm of its skin with room for more, where the skin shows through it. ' + JSON.stringify({ least: held.least, inGlove: held.inGlove }));
    assert.ok(held.pokes <= bare, tag + `: skin vertices stand out of the faces of the worn fabric (${held.pokes}, ${bare} before the gesture)`);
    // (the skin under the fabric: where the contact is covered it dents by millimetres too, and its fabric goes in with it)
    if (at.covered) assert.ok(held.worn.skin > 2 && held.worn.fabric > .6 * held.worn.skin, tag + ': the fabric over the press must go in with the skin. ' + JSON.stringify(held));
    if (held.glove) assert.ok(held.inGlove.fabricMm < .5, tag + ': worn fabric drawn inside the glove. ' + JSON.stringify(held.inGlove));
    if (tool === 'hold') assert.equal(held.inGlove.away, 0, tag + ': a hanging hand or the other leg inside the glove ' + JSON.stringify(held.inGlove.where));
    if (tool === 'hold' && THIN.includes(part)) assert.equal(held.inGlove.trunk, 0, tag + ': the trunk beside the waist\'s tissue inside the glove');
    assert.ok(after.asleep && !after.on && after.rows && after.wide && after.residual === 0, tag + ': after letting go the tissue must come back exactly to rest. ' + JSON.stringify(after));
    assert.ok(held.cloth.drag === (tool === 'push' ? 'skin' : 'squeeze') && !held.cloth.gripped, tag + ': the gesture must hold the tissue, not the fabric. ' + JSON.stringify(held.cloth));
    assert.ok(after.cloth.moved === 0 && after.cloth.tears === 0 && after.cloth.worn, tag + ': the fabric must be drawn exactly where it was, untorn. ' + JSON.stringify(after.cloth));
    results.push({ tag, covered: at.covered, dentMm: +held.dent.toFixed(2), fabricDentMm: +held.worn.fabric.toFixed(2), coveredDentMm: +held.worn.skin.toFixed(2), bulgeMm: +held.bulge.toFixed(2), volumeError: +held.volume.toExponential(1), fabricUnder: held.under, fabricLeastMm: held.checked ? +held.least.toFixed(2) : null, fabricChecked: held.checked, pokes: [bare, held.pokes], glove: held.glove, inGlove: held.inGlove, restSeconds: after.seconds, restored: after.rows });
    console.log(tag, JSON.stringify(results.at(-1)));
  }

  const only = argv.includes('--only') ? argv[argv.indexOf('--only') + 1] : null; // one outfit, for a quick look
  for (const outfit of Object.keys(OUTFITS)) {
    if (only && outfit !== only) continue;
    await dress(outfit);
    for (const part of ['buttock', 'thigh']) {
      const covered = await evaluate(`slp.camera(${JSON.stringify(part)}, ${part === 'buttock' ? 180 : 0}); __lab.tick(2, 1/120); slp.covered(${JSON.stringify(part)})`);
      assert.equal(covered, COVERS[outfit].includes(part), `${outfit} ${part}: expected ${covered ? 'bare skin' : 'lower wear'} over the target`);
      for (const tool of ['push', 'hold', 'squeeze']) await gesture(outfit, part, tool, undefined, `${outfit}-${part}-${tool}`);
    }
    // a bounce, from behind
    await evaluate('slp.camera("buttock", 180); __lab.tick(2, 1/120); slp.remember(); click("#bounce"); 0');
    let peak = 0, peakAt = -1, under = 0, checked = 0, partial = 0, differing = 0;
    for (let k = 0; k < 60; k++) {
      await tick(2); const m = await evaluate('slp.swing()');
      // the fabric as drawn against a whole redraw of the same frame
      const redrawn = await evaluate(`(() => { let partial = 0, differing = 0;
        for (const layer of __lab.legwear.values()) {
          if (!layer.mesh.visible || layer.state === 'detached' || !layer.drawn) continue;
          const a = layer.mesh.geometry.attributes, p = a.position.array.slice(), n = a.normal.array.slice();
          if (layer.drawnPart) partial++;
          layer.drawnWarp = -2; layer.redraw();
          if (layer.drawnPart) throw Error('the forced redraw was not whole');
          for (let i = 0; i < p.length; i++) if (!Object.is(p[i], a.position.array[i]) || !Object.is(n[i], a.normal.array[i])) differing++;
        }
        return { partial, differing }; })()`);
      partial += redrawn.partial; differing += redrawn.differing;
      if (m.disp > peak) { peak = m.disp; peakAt = k; if (shots && k < 20) await capture(`${outfit}-bounce-peak`); }
      under = Math.max(under, m.under); checked = Math.max(checked, m.checked);
    }
    const settled = await settle(); await capture(`${outfit}-bounce-settled`);
    assert.ok(peak > 1.5, outfit + ': a bounce must swing the buttocks and thighs by millimetres (' + peak.toFixed(2) + ' mm)');
    assert.equal(under, 0, outfit + ': fabric drawn under the swinging skin');
    assert.equal(differing, 0, outfit + ': a partial redraw of the fabric must equal the whole redraw to the bit');
    if (COVERS[outfit].length) assert.ok(partial > 20, outfit + ': the swinging tissue must redraw its fabric in part (' + partial + ' frames)');
    assert.ok(settled.asleep && !settled.on && settled.rows && settled.residual === 0 && settled.seconds < 5, outfit + ': the bounce must settle exactly at rest. ' + JSON.stringify(settled));
    console.log(outfit, 'bounce: peak', peak.toFixed(2), 'mm at', (peakAt * 2 / 120).toFixed(2), 's, fabric vertices checked', checked, ', under skin', under, ', partial redraws', partial, ', asleep exactly at rest', (1 + settled.seconds).toFixed(1), 's after the bounce');
  }
  // the belly (at the mirror plane) and the left flank: bare, under pantyhose, and with the waist sliders full under briefs and under pantyhose
  for (const [outfit, legs] of [['bare', null], ['pantyhose', null], ['briefs', { belly: 1, flank: 1 }], ['pantyhose', { belly: 1, flank: 1 }]]) {
    if (only && outfit !== only) continue;
    await dress(outfit, legs ?? { belly: 0, flank: 0 });
    for (const part of ['belly', 'flank']) for (const tool of ['push', 'hold', 'squeeze']) await gesture(legs ? outfit + ' waist +1' : outfit, part, tool, undefined, `${outfit}${legs ? '-waist' : ''}-${part}-${tool}`, Boolean(legs));
    if (legs) await dress(outfit, { belly: 0, flank: 0 });
  }
  if (!only || only === 'stockings') {
    // the hand tools on a stocking over the calf, with no soft tissue under it: the hand leads the leg (app/input.js)
    // and no fabric is taken hold of
    await dress('stockings');
    for (const tool of Object.keys(TOOLS)) {
      await evaluate(`click(${JSON.stringify(TOOLS[tool])}); slp.camera('calf', 0); __lab.tick(2, 1/120); slp.remember(); 0`);
      const at = await evaluate('slp.calf()');
      await mouse('down', at); await tick(40);
      const held = await evaluate('slp.cloth()');
      await mouse('up', at); await tick(40);
      const after = await evaluate('slp.cloth()');
      assert.ok(held.drag === 'leg' && !held.gripped && after.moved === 0 && after.tears === 0 && after.worn, `stocking over the calf, ${tool}: the hand leads the leg and nothing may take hold of the fabric. ` + JSON.stringify({ held, after }));
      console.log('stocking over the calf', tool, 'holds', held.drag, '· fabric moved', after.moved, 'mm');
    }
  }
  // --no-pull: the S-shaped stance has its own pull check in tools/check-reaction.mjs.
  if (!only && !argv.includes('--no-pull')) {
    // a pull on the stocking: the body reacts (app/reflex.js) and the buttocks and thighs follow it
    await dress('stockings');
    await evaluate('click("#toolPinch"); slp.camera("thigh", 0, 1.3); __lab.tick(2, 1/120); slp.remember(); 0');
    const grip = await evaluate('slp.stocking()');
    await mouse('down', grip); await tick(4);
    let swing = 0, posed = 0, under = 0;
    for (let i = 1; i <= 24; i++) {
      await mouse("move", { x: grip.x + 3 * i, y: grip.y - i }); await tick(4);
      const m = await evaluate('({ ...slp.swing(), posed: __lab.reflex.posture.left })'); swing = Math.max(swing, m.disp); posed = Math.max(posed, m.posed); under = Math.max(under, m.under);
      if (i === 24) await capture('stockings-pull-held');
    }
    await tick(60); await mouse("up", { x: grip.x + 72, y: grip.y - 24 });
    for (let k = 0; k < 30; k++) { await tick(2); const m = await evaluate('slp.swing()'); swing = Math.max(swing, m.disp); under = Math.max(under, m.under); }
    if (shots) await capture('stockings-pull-rebound');
    const settled = await settle();
    assert.ok(posed > .3 && swing > .5, 'A strong stocking pull must make the body react and the tissue follow. ' + JSON.stringify({ posed, swing }));
    assert.equal(under, 0, 'Fabric drawn under the reacting, swinging skin');
    assert.ok(settled.asleep && !settled.on && !settled.drawn && settled.rows, 'After the pull everything must come back to rest. ' + JSON.stringify(settled));
    console.log('stocking pull: reaction weight', posed.toFixed(2), '· tissue swing', swing.toFixed(2), 'mm · fabric under skin', under, '· back at rest');
  }
  if (!only || only === 'motion') {
    await dress('stockings');
    const m = await evaluate(`(() => {
      const l = __lab, H = l.humanData, tick = n => l.tick(n, 1/120), pos = l.body.children[0].geometry.attributes.position;
      // A separate copy of the worn figure's tissue, driven through a sharp
      // change of direction on all three axes at the fixed simulation rate.
      const probe=new l.low.constructor(l.low.g,.5), matrix=new l.THREE.Matrix4();
      probe.setSupport(0,0,true); probe.body=H; probe.place(matrix);
      let peakML=0;
      for (let q=1;q<=72;q++) {
        matrix.makeTranslation(.012*Math.sin(q/3),.016*Math.sin(q/4),.008*Math.sin(q/2));
        probe.step(1/120,matrix);
        for (const s of [1,-1]) {
          const origin=probe.origin[s].map((x,i)=>x+matrix.elements[12+i]);
          peakML=Math.max(peakML,1e6*Math.abs(probe.volume(s,probe.pos,origin)-probe.restVolume[s]));
        }
      }
      const where = i => new l.THREE.Vector3().fromBufferAttribute(pos, H.v3r.list[H.v3r.start[i]]).applyMatrix4(l.body.matrixWorld);
      const soles = Array.from(H.reaction.soles, k => H.reaction.idx[k]), feet = soles.map(where), Y = l.body.position.y;
      const knee = Array.from(H.legRig().R.list).filter(v => Math.abs(H.base0[3*v+1] - H.landmarks.rightKnee.position[1]) < .04);
      const forward = () => knee.reduce((sum,v) => sum + where(v).z, 0) / knee.length, Z = forward();
      const contact = () => ({ drop: Y - l.body.position.y, knee: forward() - Z, slip: Math.max(...soles.map((v,i) => where(v).distanceTo(feet[i]))) });
      const loads = l.motion.support, total = () => loads.L.load + loads.R.load;
      const planted = total();
      click('#bounce'); tick(12); const push = contact(); tick(14); const flight = l.body.position.y - Y, airborne = total();
      let shear = 0;
      for (const i of l.low.active) for (let j=3*i;j<3*i+3;j++) shear = Math.max(shear,Math.abs(l.low.deep[j] - l.low.disp[j]));
      tick(15); const land = contact();
      l.tick(90,1/30);
      const initial = l.body.matrixWorld.clone(), shoulder = new l.THREE.Vector3(...H.landmarks.rightShoulder.position);
      click('#breathing'); l.tick(63,1/30);
      const shoulderBack = shoulder.clone().applyMatrix4(initial).z - shoulder.applyMatrix4(l.body.matrixWorld).z;
      let belly = 0;
      for (const i of l.low.active) if (l.low.g.across[i]) belly = Math.max(belly, l.low.local[3*i+2] - H.base1[3*i+2]);
      const sway = Math.abs(l.body.position.x - initial.elements[12]), sole = contact().slip;
      // Swap the support leg while breathing. The new planted foot was originally on tiptoe.
      l.setLegAngle('R','knee',85); l.tick(14,1/30);
      const D = l.reaction.offsets.D0, at = new l.THREE.Vector3(), delta = new l.THREE.Vector3();
      const single = [loads.L.load, loads.R.load, loads.L.heel + loads.L.ball, ...loads.centre];
      let support = Infinity;
      for (const i of H.legRig().L.sole) support = Math.min(support, at.fromArray(H.base0,3*i).add(delta.fromArray(D,3*i)).applyMatrix4(l.body.matrixWorld).y - H.floorY);
      l.endLegAngle(); l.setLegPose(null);
      click('#breathing'); l.tick(125,1/30);
      const rest = initial.equals(l.body.matrixWorld) && !l.reaction.drawn && !l.motion.breathing;
      l.setLegAngle('L','knee',80); l.tick(70,1/30);
      const before = l.low, ref = before.restL.slice(); l.setLegAngle('L','flex',80); tick(14);
      let moved = 0, lag = 0, lost = 0;
      l.endLegAngle();
      for (const i of before.active) for (let j = 3*i; j < 3*i+3; j++) {
        moved = Math.max(moved, Math.abs(before.restL[j] - ref[j]));
        lag = Math.max(lag, Math.abs(before.disp[j]));
        if (l.low.g.mob[i]) lost = Math.max(lost, Math.abs(before.disp[j] - l.low.disp[j]));
      }
      tick(2); const rebound = slp.swing().disp;
      l.tick(135,1/30); const quiet = !l.lowerTissue.on && l.low.awake <= 0;
      l.setLegPose(null);
      return { peakML, push, flight, land, shoulderBack, belly, sway, sole, support, rest, moved, lag, lost, rebound, quiet, planted, airborne, single, shear };
    })()`);
    console.log('posture (m, rebound in mm)', JSON.stringify(m));
    assert.ok(m.peakML < 1, 'Rapid diagonal acceleration lost over 1 mL. Reproject pressure after contacts.');
    assert.ok([m.push,m.land].every(p => p.drop > .01 && p.knee > .02 && p.slip < .0005) && m.flight > .015, 'Before take-off and after landing the knees must bend with feet planted.');
    assert.ok(m.shoulderBack > .002 && m.belly > .001 && m.sway > .001 && m.sole < .0005 && m.rest, 'Inhale: draw the shoulders back and expand the abdomen over planted feet. Return to rest when disabled.');
    assert.ok(Math.abs(m.support) < .0005, 'During a drag, breathing must use the new supporting foot and its current ankle, not the original stance.');
    assert.ok(m.planted === 1 && !m.airborne && m.single[0] === 1 && m.single[1] === 0 && m.single[2] === 1 && m.single.every(Number.isFinite),
      'Distribute weight across grounded soles only. Reset both loads in flight, then transfer to the new support leg.');
    assert.ok(m.shear > .0005 && m.shear < .04, 'The deep layer must follow the moving surface with a bounded lag on take-off.');
    assert.ok(m.moved > .04 && m.lag > .0001 && m.lost < 1e-6 && m.rebound > .1 && m.quiet, 'Move the tissue rest with the thigh and preserve its displacement at release, then settle.');
  }
  if (shots && !only) {
    // side views, and two lower-body presets from behind and the side
    await dress('bare');
    for (const [part, tool] of [['buttock', 'push'], ['buttock', 'hold'], ['thigh', 'hold']]) await gesture('bare', part, tool, 90, `bare-${part}-${tool}-side`);
    for (const [preset, legs] of [['pear', { hips: .9, buttocks: .4, thigh: .8, calf: .3, length: -.3 }], ['slim', { hips: -.6, buttocks: -.5, thigh: -.8, calf: -.6, length: .4 }]]) {
      for (const outfit of ['bare', 'stockings']) {
        await dress(outfit, legs);
        await gesture(outfit + '-' + preset, 'buttock', 'push', 180, `${preset}-${outfit}-buttock-push`);
        if (outfit === 'bare') await gesture(outfit + '-' + preset, 'buttock', 'hold', 150, `${preset}-${outfit}-buttock-hold`);
        await evaluate('slp.camera("buttock", 120); __lab.tick(2, 1/120); click("#bounce"); __lab.tick(14, 1/120); 0'); await capture(`${preset}-${outfit}-bounce-peak-side`);
        await tick(480); await capture(`${preset}-${outfit}-bounce-settled-side`);
      }
    }
  }
  assert.deepEqual(errors, []);
  console.log('ok');
} finally {
  socket?.close(); browser.kill(); await exited; await rm(profile, { recursive: true, force: true, maxRetries: 3 });
}

function setupSoftLowerProbe() {
  const l = window.__lab, T = l.THREE, canvas = document.querySelector('#scene');
  let skin; l.camera.parent.traverse(o => { if (o.geometry?.hasAttribute('aMask')) skin = o; });
  const pos = skin.geometry.attributes.position, v = new T.Vector3();
  const pixel = world => { v.copy(world).project(l.camera); const r = canvas.getBoundingClientRect(); return { x: Math.round(r.x + (1 + v.x) * r.width / 2), y: Math.round(r.y + (1 - v.y) * r.height / 2) }; };
  const H = () => l.humanData, L = () => l.humanData.landmarks, hipY = () => (L().leftHip.position[1] + L().rightHip.position[1]) / 2, kneeY = () => L().leftKnee.position[1];
  let rest = null, restWide = null;
  // fabric vertices drawn under the drawn skin of their own skin vertex (the legs' warp, or the rest skin)
  function under() {
    const o = l.reaction.offsets, thin = []; let count = 0, checked = 0, least = Infinity;
    for (const g of l.legwear.values()) {
      if (!g.mesh.visible || g.state === 'detached') continue;
      const a = g.mesh.geometry.attributes.position.array, S = o && g.warp ? o.R3 : g.skin, N = o && g.warp ? o.NR3 : g.skinNormals;
      for (let i = 0; i < g.src.length; i++) {
        const s = g.fineSeed[g.src[i]], j = 3 * s; if (!l.low.g.mob || !dyn.has(s)) continue;
        const d = (a[3 * i] - S[j]) * N[j] + (a[3 * i + 1] - S[j + 1]) * N[j + 1] + (a[3 * i + 2] - S[j + 2]) * N[j + 2];
        checked++; if (d < 0) count++; if (d < least) least = d;
        if (d < .0008) { const up = .00085 - d; thin.push(new T.Vector3(a[3 * i] + up * N[j], a[3 * i + 1] + up * N[j + 1], a[3 * i + 2] + up * N[j + 2]).applyMatrix4(g.mesh.matrixWorld)); }
      }
    }
    // least: the closest any of them is drawn to its skin (mm); thin: where those within 0.8 mm of it would be at the
    // 0.85 mm the fabric keeps under a hand (legwear.js: HELD), world
    return { count, checked, least: 1000 * least, thin };
  }
  const nearSkin = under; // (glove() has an `under` of its own)
  let dyn = new Set(), fabric = new Map();
  window.slp = {
    camera(part, yaw, d = .95) {
      const y = part === 'buttock' ? hipY() - .05 : part === 'calf' ? kneeY() - .2 : part === 'belly' || part === 'flank' ? hipY() + .09 : (hipY() + kneeY()) / 2 + .03, z = part === 'buttock' ? -.04 : .03, a = yaw * Math.PI / 180, c = l.camera;
      c.position.set(Math.sin(a) * d, y + .04, z + Math.cos(a) * d); c.lookAt(0, y, z); c.updateMatrixWorld();
    },
    // the drawn leg rows, to compare with after letting go
    remember() {
      const R = l.humanData.reaction, { start, count } = R.rows;
      rest = pos.array.slice(3 * start, 3 * (start + count)); dyn = new Set(l.lowerTissue.dyn3);
      const W = 3 * l.humanData.render.wide; restWide = [pos.array.slice(0, W), skin.geometry.attributes.normal.array.slice(0, W)];
      fabric = new Map([...l.legwear].filter(([, g]) => g.mesh.visible).map(([id, g]) => [id, g.mesh.geometry.attributes.position.array.slice()]));
    },
    // how far the worn fabric over the contact went in (mm, the most of any layer), over the reach read() takes the
    // dent from; skin: the deepest dent of the skin under that fabric (a hand on the flank reaches over the waistband:
    // the bare skin above it is not the fabric's to follow)
    fabricDent(at, tool) {
      const { P3, N3 } = l.lowerTissue, R3 = l.reaction.offsets?.R3, c = new T.Vector3(...at).applyMatrix4(new T.Matrix4().copy(skin.matrixWorld).invert()), reach = tool === 'hold' ? .09 : .035; let most = 0, under = 0;
      for (const [id, was] of fabric) {
        const g = l.legwear.get(id), a = g.mesh.geometry.attributes.position.array;
        for (let i = 0; i < g.src.length; i++) {
          const j = 3 * g.fineSeed[g.src[i]]; if (Math.hypot(P3[j] - c.x, P3[j + 1] - c.y, P3[j + 2] - c.z) > reach) continue;
          most = Math.max(most, -((a[3 * i] - was[3 * i]) * N3[j] + (a[3 * i + 1] - was[3 * i + 1]) * N3[j + 1] + (a[3 * i + 2] - was[3 * i + 2]) * N3[j + 2]));
          if (R3) under = Math.max(under, -((R3[j] - P3[j]) * N3[j] + (R3[j + 1] - P3[j + 1]) * N3[j + 1] + (R3[j + 2] - P3[j + 2]) * N3[j + 2]));
        }
      }
      return { fabric: 1000 * most, skin: 1000 * under };
    },
    // a visible point of the left stocking 13 cm below its top, toward the front
    stocking() {
      const g = l.legwear.get('sheer-stockings'), P = g.pos, height = g.tops[0] - .13;
      const ids = Array.from({ length: g.asset.n }, (_, i) => i).filter(i => P[3 * i] > .02).sort((a, b) => Math.abs(P[3 * a + 1] - height) - .3 * P[3 * a + 2] - Math.abs(P[3 * b + 1] - height) + .3 * P[3 * b + 2]);
      for (const i of ids) {
        const w = g.mesh.localToWorld(g.drawnPoint(i, new T.Vector3())), p = pixel(w), hit = l.pickAt(p.x, p.y);
        if (hit?.kind === 'legwear' && hit.layer === 'sheer-stockings' && document.elementFromPoint(p.x, p.y) === canvas) return p;
      }
      throw Error('No visible stocking');
    },
    // whether lower wear lies over the soft part
    covered(part) {
      const t = this.target(part);
      return t ? t.covered : true;
    },
    // Skin vertices within 8 cm of at (world) that stand out of the worn fabric as it is drawn: along the vertex's
    // normal the nearest face of a layer (within 6 mm) lies under it by more than 0.05 mm. A fabric vertex clear of
    // its own skin vertex says nothing of the faces between: a face can pass under the skin its corners stand over.
    pokes(at) {
      const C = new T.Vector3(...at);
      const grab = (mesh, R) => { const a = mesh.geometry.attributes.position, nn = mesh.geometry.attributes.normal, ix = mesh.geometry.index.array, P = new Float32Array(3 * a.count), N = new Float32Array(3 * a.count), keep = new Uint8Array(a.count), v = new T.Vector3(), nm = new T.Matrix3().getNormalMatrix(mesh.matrixWorld);
        for (let i = 0; i < a.count; i++) { v.fromBufferAttribute(a, i).applyMatrix4(mesh.matrixWorld); v.toArray(P, 3 * i); keep[i] = v.distanceTo(C) < R ? 1 : 0; if (keep[i]) v.fromBufferAttribute(nn, i).applyMatrix3(nm).normalize().toArray(N, 3 * i); }
        const tris = []; for (let k = 0; k < ix.length; k += 3) if (keep[ix[k]] || keep[ix[k + 1]] || keep[ix[k + 2]]) tris.push(ix[k], ix[k + 1], ix[k + 2]);
        return { P, N, keep, tris, count: a.count }; };
      const S = grab(skin, .08); let count = 0;
      for (const g of l.legwear.values()) {
        if (!g.mesh.visible || g.state === 'detached') continue;
        const { P, tris } = grab(g.mesh, .10);
        for (let i = 0; i < S.count; i++) { if (!S.keep[i]) continue;
          const o = 3 * i, ox = S.P[o], oy = S.P[o + 1], oz = S.P[o + 2], dx = S.N[o], dy = S.N[o + 1], dz = S.N[o + 2]; let best = null;
          for (let k = 0; k < tris.length; k += 3) { const a = 3 * tris[k], b = 3 * tris[k + 1], c = 3 * tris[k + 2];
            const e1x = P[b] - P[a], e1y = P[b + 1] - P[a + 1], e1z = P[b + 2] - P[a + 2], e2x = P[c] - P[a], e2y = P[c + 1] - P[a + 1], e2z = P[c + 2] - P[a + 2];
            const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x, det = e1x * px + e1y * py + e1z * pz; if (Math.abs(det) < 1e-14) continue;
            const tx = ox - P[a], ty = oy - P[a + 1], tz = oz - P[a + 2], u = (tx * px + ty * py + tz * pz) / det; if (u < 0 || u > 1) continue;
            const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x, w = (dx * qx + dy * qy + dz * qz) / det; if (w < 0 || u + w > 1) continue;
            const t = (e2x * qx + e2y * qy + e2z * qz) / det; if (Math.abs(t) < .006 && (best === null || Math.abs(t) < Math.abs(best))) best = t; }
          if (best !== null && best < -5e-5) count++; }
      }
      return count;
    },
    // what the pointer holds, whether any layer is gripped, and the worn fabric against remember(): the most
    // any drawn vertex moved (mm), tears, all still worn
    cloth() {
      let moved = 0, tears = 0, worn = true, gripped = false;
      for (const [id, was] of fabric) {
        const g = l.legwear.get(id), a = g.mesh.geometry.attributes.position.array;
        for (let k = 0; k < a.length; k++) moved = Math.max(moved, Math.abs(a[k] - was[k]));
        tears += g.tears; worn &&= g.state === 'worn'; gripped ||= g.gripped;
      }
      return { drag: l.dragKind, gripped, moved: 1000 * moved, tears, worn };
    },
    // inside the posed glove (two of three rays agree): the worn fabric over skin outside it, its deepest vertex
    // (mm), and the drawn skin of the hanging forearms and hands and of the other leg than the grip at (world)
    glove(at) {
      let hand; l.camera.parent.getObjectByName('Examination glove')?.traverseVisible(o => { if (o.isSkinnedMesh && o.material.colorWrite && (!hand || o.geometry.attributes.position.count > hand.geometry.attributes.position.count)) hand = o; });
      if (!hand) return null;
      hand.skeleton.update();
      const corner = [], tris = [], idx = hand.geometry.index.array, box = new T.Box3(), hit = new T.Vector3(), c = new T.Vector3(), ray = new T.Ray(), w = new T.Vector3(), grip = new T.Vector3(...at);
      for (let i = 0; i < hand.geometry.attributes.position.count; i++) corner.push(hand.getVertexPosition(i, new T.Vector3()).applyMatrix4(hand.matrixWorld));
      for (let i = 0; i < idx.length; i += 3) tris.push(new T.Triangle(corner[idx[i]], corner[idx[i + 1]], corner[idx[i + 2]]));
      box.setFromPoints(corner);
      const dirs = [[.31, .24, .92], [-.53, .70, .47], [.83, -.42, .36]].map(d => new T.Vector3(...d).normalize());
      const inside = p => {
        if (!box.containsPoint(p)) return false;
        let votes = 0;
        for (const d of dirs) {
          ray.set(p, d); const ds = [];
          for (const t of tris) if (ray.intersectTriangle(t.a, t.b, t.c, false, hit)) ds.push(hit.distanceTo(p));
          ds.sort((a, b) => a - b); let n = 0; for (let k = 0; k < ds.length; k++) if (!k || ds[k] - ds[k - 1] > 2e-6) n++;
          votes += n % 2;
        }
        return votes >= 2;
      };
      const a = skin.geometry.attributes.position, H = l.humanData, arm = H.reaction.forearm.share3, { P3 } = l.lowerTissue, { start, list } = H.v3r, under = new T.Vector3();
      let fabricMm = 0, fabric = 0, away = 0; const where = [];
      for (const g of l.legwear.values()) {
        if (!g.mesh.visible) continue;
        const f = g.mesh.geometry.attributes.position;
        for (let i = 0; i < f.count; i++) {
          if (!inside(w.fromBufferAttribute(f, i).applyMatrix4(g.mesh.matrixWorld))) continue;
          // where the skin it lies on is itself inside the glove (beside the tissue the hand presses), so is it
          if (inside(under.fromBufferAttribute(a, list[start[g.fineSeed[g.src[i]]]]).applyMatrix4(skin.matrixWorld))) continue;
          let d = Infinity; for (const t of tris) d = Math.min(d, t.closestPointToPoint(w, c).distanceTo(w));
          fabric++; fabricMm = Math.max(fabricMm, 1000 * d);
        }
      }
      // which side a vertex is on is read in the natural stance (in the S-shaped one the free thigh reaches past x = 0)
      const X3 = (H.natural ?? H).base3, gripAt = skin.worldToLocal(grip.clone()), seed = l.humanData.natural ? (() => { let b = 0, d = Infinity; for (let v = 0; v < P3.length / 3; v++) { const e = (P3[3 * v] - gripAt.x) ** 2 + (P3[3 * v + 1] - gripAt.y) ** 2 + (P3[3 * v + 2] - gripAt.z) ** 2; if (e < d) { d = e; b = v; } } return b; })() : -1;
      const side = Math.sign(seed < 0 ? gripAt.x : X3[3 * seed]);
      // trunk: the skin of the grip's own side that no tissue moves (the ribs above the waist's) inside the glove
      const gives = new Uint8Array(P3.length / 3); for (const v of l.lowerTissue.dyn3) gives[v] = 1;
      let trunk = 0;
      for (let v = 0; v < P3.length / 3; v++) {
        const other = arm[v] > .5 || side * X3[3 * v] <= -.01;
        if (start[v] === start[v + 1] || !other && gives[v]) continue;
        if (!inside(w.fromBufferAttribute(a, list[start[v]]).applyMatrix4(skin.matrixWorld))) continue;
        if (other) { away++; where.push([arm[v] > .5 ? 'hand' : 'leg', ...[0, 1, 2].map(k => +P3[3 * v + k].toFixed(3))]); } else trunk++;
      }
      // fabric nearer its skin than the hand leaves it elsewhere, though the glove left it room
      const thin = nearSkin().thin.filter(p => !inside(p)).length;
      return { fabric, fabricMm: +fabricMm.toFixed(2), thin, away, trunk, where: where.slice(0, 6) };
    },
    // a visible point of the left stocking over the calf, facing the camera
    calf() {
      const g = l.legwear.get('sheer-stockings'), P = g.pos, ky = kneeY(), floor = H().floorY;
      for (let i = 0; i < g.asset.n; i++) {
        const y = P[3 * i + 1]; if (P[3 * i] < .02 || P[3 * i + 2] < .02 || y > ky - .1 || y < floor + .15) continue;
        const w = g.mesh.localToWorld(g.drawnPoint(i, new T.Vector3())), p = pixel(w), hit = l.pickAt(p.x, p.y);
        if (hit?.kind === 'legwear' && hit.layer === 'sheer-stockings' && document.elementFromPoint(p.x, p.y) === canvas) return p;
      }
      throw Error('No visible stocking over the calf');
    },
    // a visible point of the soft part on the left side, facing the camera: the crown of the buttock, the
    // front of the thigh; of the flank, its front slope as far out as a hand has room beside the hanging arm; of the
    // belly, the point nearest the mirror plane
    target(part) {
      // the same skin in either stance: chosen on the natural one (restOf)
      const s = l.low, H = l.humanData, N = H.natural ?? H, B = N.base1, P = s.pos, M = skin.matrixWorld, cam = l.camera.position;
      const hy = (N.landmarks.leftHip.position[1] + N.landmarks.rightHip.position[1]) / 2, ky = N.landmarks.leftKnee.position[1];
      const ids = [...(part === 'belly' ? s.active : s.lists[1])].filter(i => {
        const x = B[3 * i], y = B[3 * i + 1], z = B[3 * i + 2];
        return s.g.mob[i] > .5 && (part === 'buttock' ? z < -.02 && y > hy - .13 && y < hy + .02 : part === 'belly' ? z > .02 && Math.abs(x) < .05 && y > hy + .05 && y < hy + .11
          : part === 'flank' ? z > 0 && x < .125 && y > hy + .09 && y < hy + .15 : z > .02 && y < hy - .07 && y > ky + .16);
      }).sort((a, b) => part === 'buttock' ? B[3 * a + 2] - B[3 * b + 2] : part === 'belly' ? Math.abs(B[3 * a]) - Math.abs(B[3 * b]) : part === 'flank' ? B[3 * b] - B[3 * a] : B[3 * b + 2] - B[3 * a + 2]);
      const w = new T.Vector3(), n = new T.Vector3();
      for (const i of ids.slice(0, 160)) {
        w.fromArray(P, 3 * i); n.fromArray(s.g.baseN, 3 * i).transformDirection(M);
        if (n.dot(v.copy(cam).sub(w).normalize()) < .55) continue;
        const p = pixel(w); if (document.elementFromPoint(p.x, p.y) !== canvas) continue;
        const hit = l.pickAt(p.x, p.y);
        if (!hit) continue;
        const d = w.distanceTo(cam);
        if (hit.kind === 'skin' && Math.abs(hit.d - d) < .01) return { ...p, world: w.toArray(), covered: false };
        if (hit.kind === 'legwear' && d - hit.d < .012 && d - hit.d > -.002) return { ...p, world: w.toArray(), covered: true };
      }
      return null;
    },
    // a held gesture: dent and bulge of the drawn skin near the contact (mm), volume error, fabric under skin
    read(tool, at) {
      const s = l.low, o = l.reaction.offsets, { P3, N3 } = l.lowerTissue;
      const engaged = Boolean(tool === 'push' ? s.pusher : s.squeeze);
      let dent = 0, bulge = 0; const hist = [];
      if (o) {
        const c = new T.Vector3(...at).applyMatrix4(new T.Matrix4().copy(skin.matrixWorld).invert());
        for (const vtx of l.lowerTissue.dyn3) {
          const j = 3 * vtx, dist = Math.hypot(P3[j] - c.x, P3[j + 1] - c.y, P3[j + 2] - c.z); if (dist > .09) continue;
          const along = (o.R3[j] - P3[j]) * N3[j] + (o.R3[j + 1] - P3[j + 1]) * N3[j + 1] + (o.R3[j + 2] - P3[j + 2]) * N3[j + 2];
          if (dist < (tool === 'hold' ? .09 : .035)) dent = Math.max(dent, -along); // a whole hand spreads over the part
          if (dist > .015) bulge = Math.max(bulge, along);
          const b = Math.floor(dist / .01); hist[b] = Math.max(hist[b] ?? -1, +(1000 * along).toFixed(2));
        }
      }
      { const c = new T.Vector3(...at).applyMatrix4(new T.Matrix4().copy(skin.matrixWorld).invert()), N = s.g.baseN, D = s.disp, R = s.restL, sim = [];
        for (const i of s.active) { const j = 3 * i, dist = Math.hypot(R[j] - c.x, R[j + 1] - c.y, R[j + 2] - c.z); if (dist > .09) continue; const b = Math.floor(dist / .01); sim[b] = Math.max(sim[b] ?? -1, +(1000 * (D[j] * N[j] + D[j + 1] * N[j + 1] + D[j + 2] * N[j + 2])).toFixed(2)); }
        hist.push('sim', ...sim, 'pusher', JSON.stringify(s.pusher)); }
      window.lastHist = hist;
      let volume = 0; for (const sd of [1, -1]) volume = Math.max(volume, Math.abs(s.volume(sd, s.local, s.origin[sd]) / s.restVolume[sd] - 1));
      const u = under();
      let glove = false; l.camera.parent.getObjectByName('Examination glove')?.traverseVisible(m => { if (m.isSkinnedMesh) glove = true; });
      return { engaged, dent: 1000 * dent, bulge: 1000 * bulge, volume, under: u.count, checked: u.checked, least: u.least, glove };
    },
    swing() {
      const s = l.low, D = s.disp; let m = 0;
      for (const i of s.active) m = Math.max(m, Math.hypot(D[3 * i], D[3 * i + 1], D[3 * i + 2]));
      const u = under(); return { disp: 1000 * m, under: u.count, checked: u.checked };
    },
    // back at rest: asleep, not drawn, the drawn leg rows bit-identical to before the gesture; wide: so are the rows
    // of the reshapable skin (the belly's tissue is drawn there), positions and normals
    rest() {
      const R = l.humanData.reaction, { start, count } = R.rows, a = pos.array.subarray(3 * start, 3 * (start + count)), s = l.low;
      let rows = true; for (let k = 0; k < a.length; k++) if (a[k] !== rest[k]) { rows = false; break; }
      let wide = true; for (const [j, now] of [pos.array, skin.geometry.attributes.normal.array].entries()) for (let k = 0; k < restWide[j].length; k++) if (now[k] !== restWide[j][k]) { wide = false; break; }
      let residual = 0; for (const i of s.active) residual = Math.max(residual, Math.abs(s.disp[3 * i]), Math.abs(s.disp[3 * i + 1]), Math.abs(s.disp[3 * i + 2]));
      return { asleep: s.awake <= 0, on: l.lowerTissue.on, rows, wide, residual, drawn: l.reaction.drawn };
    },
  };
}
