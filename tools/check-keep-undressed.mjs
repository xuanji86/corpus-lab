// What is worn changes only by the user's own choice. Start the preview, then
//   node tools/check-keep-undressed.mjs [URL]
// EVIDENCE_DIR saves a full, a lower front and a lower back frame of each outfit before the body changes,
// after the pear legs and after the full body style. Requires Node 22+ and a local Chrome.
//
// Three outfits are taken apart with the real pointer (the pull tool), as tools/check-wardrobe-damage.mjs and
// tools/check-interaction.mjs do; the bra is taken off with bra.release() as the other checks do, and left
// loose by choosing a band too small for the body (an open clasp: the straps hold, the cups hang).
//   A: bra off, briefs torn open at one side seam, a stocking run;
//   B: bra loose (in automatic sizing, so a cup change picks another size), briefs and suspender belt lying on
//      the floor, a stocking cuff pulled down (intact). B is laid out on a 36 body band (set through the panel
//      first): the 32 garment band, the smallest there is, is too small only for a larger rib cage;
//   C: bra on, pantyhose with a run.
// Then every body control in turn: a leg slider, a leg preset, each body style, the body band, the body cup
// (with the automatic size following it), a breast shape preset, a shape slider, and the stance to the other one and
// back (the page's own stance: ?stance=natural opens in the natural one). After each, nothing may be
// put back on or mended: the bra keeps its state (and, unless worn, the same garment), every lower garment its
// state, tears, open seams, missing faces, runs and cuff drop; what lies on the floor stays there; and what is
// still on the body sits on the new body: no fabric under the skin, and as close to it as when intact.
// Each control logs, per garment: [state, fine vertices under the skin, clearance median and p95 (mm), cuff
// drop (mm)] on the body, [state, lowest and highest point (m)] on the floor.
// Last, the explicit controls still dress: 重新穿上 puts the bra on, choosing the worn item restores it.
// And a garment refitted to a body lies exactly as one first dressed on it.
import assert from 'node:assert/strict';
import { AWAKE } from './chrome.mjs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { setupLegwearProbe } from './legwear-check.mjs';

const url = process.argv.slice(2).find(a => !a.startsWith('--')) ?? 'http://localhost:5178/';
const profile = await mkdtemp(path.join(tmpdir(), 'corpus-undressed-'));
const exe = process.env.CHROME_PATH ?? (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'google-chrome');
const browser = spawn(exe, ['--headless', ...AWAKE, '--no-first-run', '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'], { stdio: 'ignore' });
const exited = once(browser, 'close');
// lazy: ANSWER (ms), what one call may take; the longest step of a loaded suite takes well under a minute. A call Chrome
// never answers (or a Chrome that does not stop) fails here, naming it, instead of waiting out the suite's 20 minutes.
const ANSWER = 180e3;
let socket;
const failures = [];
try {
  let port;
  for (let attempt = 0; attempt < 100 && !port; attempt++) {
    try { port = (await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]; } catch { await pause(50); }
  }
  assert.ok(port, 'Chrome did not open its debugging socket');
  const pages = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
  socket = new WebSocket(pages.find(p => p.type === 'page').webSocketDebuggerUrl);
  await once(socket, 'open', { signal: AbortSignal.timeout(ANSWER) });
  const pending = new Map(), errors = []; let seq = 0;
  socket.addEventListener('message', ({ data }) => {
    const reply = JSON.parse(data);
    if (reply.method === 'Runtime.exceptionThrown') errors.push(reply.params.exceptionDetails.exception?.description ?? reply.params.exceptionDetails.text);
    const resolve = pending.get(reply.id);
    if (resolve) { pending.delete(reply.id); resolve(reply); }
  });
  async function call(method, params = {}) {
    const id = ++seq, result = new Promise((resolve, reject) => {
      pending.set(id, resolve);
      setTimeout(() => { if (pending.delete(id)) reject(Error(`Chrome did not answer ${method} ${JSON.stringify(params).slice(0, 300)} in ${ANSWER / 1000} s`)); }, ANSWER).unref();
    });
    socket.send(JSON.stringify({ id, method, params })); const reply = await result;
    if (reply.error) throw Error(reply.error.message); return reply.result;
  }
  async function evaluate(expression) {
    const result = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  }
  const advance = n => evaluate(`__lab.tick(${n}, 1/120); 0`);
  async function action(type, point, touch = false) {
    if (touch) await call('Input.dispatchTouchEvent', { type: { down: 'touchStart', move: 'touchMove', up: 'touchEnd' }[type], touchPoints: type === 'up' ? [] : [{ x: point.x, y: point.y, id: 1, force: .65 }] });
    else await call('Input.dispatchMouseEvent', { type: { down: 'mousePressed', move: 'mouseMoved', up: 'mouseReleased' }[type], ...point, button: 'left', buttons: type === 'up' ? 0 : 1, clickCount: 1 });
  }
  await call('Page.enable'); await call('Runtime.enable');
  await call('Emulation.setDeviceMetricsOverride', { width: 1120, height: 800, deviceScaleFactor: 1, mobile: false });
  await call('Page.addScriptToEvaluateOnNewDocument', { source: `let clock=0;const queue=[];window.requestAnimationFrame=fn=>queue.push(fn);window.stepScreen=()=>{clock+=1000/60;queue.splice(0).forEach(fn=>fn(clock));};` });

  async function open() {
    await call('Page.navigate', { url }); const deadline = Date.now() + 45000;
    while (!await evaluate('Boolean(window.__lab)')) { if (Date.now() > deadline) throw Error('Model failed to load. ' + errors.join('; ')); await pause(100); }
    await evaluate('stepScreen(); window.click = s => document.querySelector(s).click(); click("#closePanel"); stepScreen(); 0');
    await evaluate('(' + setupLegwearProbe.toString() + ')()');
    await evaluate('(' + setupKeepProbe.toString() + ')()');
    await evaluate('keepProbe.ready');
  }
  // The pull tool on the lower body, as the wardrobe checks hold the cloth.
  const lowerView = () => evaluate('click("#toolPinch"); click("[data-frame=lower]"); click("[data-view=front]"); for (let i = 0; i < 40; i++) stepScreen(); __lab.tick(3, 1/120); 0');
  async function choose(group, id) {
    await evaluate(`click('#${group} [data-v="${id}"]'); __lab.tick(2, 1/120); 0`);
    // a pick on lace reads the texture's alpha: wait for it (tools/check-wardrobe-damage.mjs)
    const loaded = `[...__lab.legwear.values()].every(g => !g.mesh.visible || g.asset.alphaMode !== 'lace' || Boolean(g.mesh.material.map?.image?.width))`;
    for (const deadline = Date.now() + 15000; !await evaluate(loaded); await pause(50)) assert.ok(Date.now() < deadline, 'a lace texture failed to load');
  }
  // Pull `id` from a visible patch: metres sideways, rise, as tools/check-wardrobe-damage.mjs pulls.
  async function pull(id, metres, rise, touch, steps = 16) {
    await call('Emulation.setTouchEmulationEnabled', { enabled: touch, maxTouchPoints: 2 });
    const start = await evaluate(`keepProbe.target(${JSON.stringify(id)})`);
    await action('down', start, touch); await advance(2);
    assert.ok(await evaluate(`__lab.legwear.get(${JSON.stringify(id)}).gripped`), id + ': the pointer missed the cloth');
    let end = start;
    for (let i = 1; i <= steps; i++) { end = { x: start.x + metres * start.px * i / steps, y: start.y - rise * start.px * i / steps }; await action('move', end, touch); await advance(4); }
    await advance(35); await action('up', end, touch); await advance(300);
    await call('Emulation.setTouchEmulationEnabled', { enabled: false });
  }
  // Pull the stocking's top edge down, as tools/check-interaction.mjs does.
  async function lowerCuff(id) {
    const target = await evaluate(`wearProbe.cuffTarget(${JSON.stringify(id)})`);
    await action('down', target); await advance(24);
    for (let k = 1; k <= 14; k++) { await action('move', { x: target.x + 4 * k / 14, y: target.y + 110 * k / 14 }); await advance(4); }
    await advance(65); await action('up', { x: target.x + 4, y: target.y + 110 }); await advance(360);
  }
  async function shot(name) {
    if (!process.env.EVIDENCE_DIR) return;
    await mkdir(process.env.EVIDENCE_DIR, { recursive: true });
    for (const [frame, view] of [['full', 'front'], ['lower', 'front'], ['lower', 'back']]) {
      await evaluate(`click("[data-frame=${frame}]"); click("[data-view=${view}]"); for (let i = 0; i < 60; i++) stepScreen(); __lab.tick(1, 1/120); 0`);
      const { data } = await call('Page.captureScreenshot', { format: 'png' });
      await writeFile(path.join(process.env.EVIDENCE_DIR, `${name}-${frame}-${view}.png`), Buffer.from(data, 'base64'));
    }
    await lowerView();
  }
  async function useStyle(id) {
    await evaluate(`click('#bodyStyles [data-v="${id}"]'); 0`);
    for (const deadline = Date.now() + 30000; await evaluate(`document.getElementById('styleStatus').hidden === false || __lab.humanData.styleId !== ${JSON.stringify(id)}`); await pause(50)) {
      assert.ok(Date.now() < deadline, 'body style did not load: ' + id); await evaluate('stepScreen(); 0');
    }
  }
  const slider = (selector, value) => `(i => { i.value = '${value}'; i.dispatchEvent(new Event('input', { bubbles: true })); })(document.querySelector('#panel ${selector}'))`;
  // Each body control, then the queued rebuild (the next frame) and two seconds for the cloth to settle.
  const OPS = [
    ['臀腿滑杆「大腿」', () => evaluate(slider('input[data-leg=thigh]', .6))],
    ['臀腿预设「梨形」', () => evaluate(`click('#legPresets [data-v=pear]')`)],
    ['体型切换到「丰满」', () => useStyle('full')],
    ['体型切换到「成熟」', () => useStyle('mature')],
    ['体型切换回「标准」', () => useStyle('standard')],
    ['下胸围 34', () => evaluate(`click('#bands [data-v="34"]')`)],
    ['罩杯 DD(自动配码换码)', () => evaluate(`click('#cups [data-v=DD]')`)],
    ['胸型预设「圆润」', () => evaluate(`click('#shapes [data-v=round]')`)],
    ['胸型细调「下垂」', () => evaluate(slider('input[data-k=sag]', .8))],
    // the garment's own size (上衣 tab) and the automatic sizing switch: a size is not a redress either
    ['文胸尺码:罩杯 C', () => evaluate(`click('#braCups [data-v=C]')`)],
    ['文胸尺码:下围 34', () => evaluate(`click('#braBands [data-v="34"]')`)],
    ['自动配码开关', () => evaluate(`autoBraSize.click()`)],
    ['姿势切换', () => evaluate(`click('#stances [aria-pressed=false]')`)],
    ['姿势切换回来', () => evaluate(`click('#stances [aria-pressed=false]')`)],
  ];
  const DESCRIBE = { state: '状态', tears: '撕裂数', openSeams: '开了的缝', damageFaces: '去掉的面数', runs: '抽丝处', draw: '绘制的三角形', shifted: '破损带来的图案偏移' };

  async function scenario(name, dress) {
    await open(); await lowerView();
    const baseline = await dress();
    await evaluate('__lab.tick(240, 1/120); 0');
    const before = await evaluate('keepProbe.snap()');
    console.log(name, 'prepared:', JSON.stringify(summary(before)));
    await shot(name + '-0-before');
    let sizeChanged = false, last = before;
    for (const [op, run] of OPS) {
      const size = await evaluate('__lab.params.braBand + __lab.params.braCup');
      await run(); await evaluate('for (let i = 0; i < 3; i++) stepScreen(); __lab.tick(240, 1/120); 0');
      if (await evaluate('__lab.params.braBand + __lab.params.braCup') !== size && op.startsWith('罩杯')) sizeChanged = true;
      const after = await evaluate('keepProbe.snap()');
      for (const problem of compare(op, last, after, baseline)) failures.push(name + ': ' + problem);
      last = after;
      console.log(' ', op, JSON.stringify(Object.fromEntries([['bra', after.bra.state], ...Object.entries(after.lower).map(([id, g]) => [id, g.fit ? [g.state, g.fit.under, g.fit.median, g.fit.p95, +(1000 * g.slip).toFixed(1)] : [g.state, +g.lowY.toFixed(3), +g.highY.toFixed(3)]])])));
      if (op.startsWith('臀腿预设')) await shot(name + '-1-pear');
      if (op.includes('丰满')) await shot(name + '-2-full');
    }
    assert.ok(sizeChanged, name + ': the cup change must make the automatic sizing pick another bra size, or it tests nothing');
    // the explicit controls still dress
    await evaluate(`click('#dress'); __lab.tick(120, 1/120); 0`);
    const dressed = await evaluate('keepProbe.snap()');
    if (dressed.bra.state !== 'on') failures.push(name + ': 「重新穿上」没有把文胸穿回 (' + dressed.bra.state + ')');
    for (const [id, g] of Object.entries(before.lower)) {
      if (g.state === 'worn' && !g.slip) continue;
      await evaluate(`click(':is(#hoseChoices,#briefChoices,#beltChoices) button[data-v="${id}"]'); __lab.tick(240, 1/120); 0`);
      const r = (await evaluate('keepProbe.snap()')).lower[id];
      if (r?.state !== 'worn' || r.tears || r.openSeams !== '-' || r.damageFaces || r.slip > .0005)
        failures.push(name + ': 点已选中的' + id + '没有把它复原: ' + JSON.stringify(r && { state: r.state, tears: r.tears, openSeams: r.openSeams, damageFaces: r.damageFaces, slip: r.slip }));
    }
    const own = failures.filter(f => f.startsWith(name + ': '));
    if (own.length) console.error(own.join('\n'));
    console.log(name, 'body controls and explicit redress checked:', own.length ? own.length + ' failures' : 'ok');
  }
  function summary(s) {
    return { bra: s.bra.state, ...Object.fromEntries(Object.entries(s.lower).map(([id, g]) => [id, { state: g.state, tears: g.tears, openSeams: g.openSeams, damageFaces: g.damageFaces, slipMm: +(1000 * g.slip).toFixed(1), fit: g.fit }])) };
  }
  // Problems after op (before: just before it): what was put back on, mended, moved off the floor, or left
  // off the new body.
  function compare(op, before, after, baseline) {
    const out = [], b = before.bra, a = after.bra;
    if (b.state !== 'on') {
      if (a.state !== b.state) out.push(`${op}把文胸的状态从 ${b.state} 恢复成了 ${a.state}`);
      if (a.serial !== b.serial) out.push(`${op}把${b.state}的文胸换成了一件重新穿好的 (${a.state})`);
      if (a.attached > b.attached) out.push(`${op}把文胸重新挂回了身上 (贴附顶点 ${b.attached} → ${a.attached})`);
      if (b.state === 'off' && a.highY > before.floorY + .25) out.push(`${op}之后脱下的文胸不在地上 (最高点高出地面 ${(a.highY - before.floorY).toFixed(3)} m)`);
    } else if (a.state !== 'on') out.push(`${op}把穿着的文胸弄成了 ${a.state}`);
    for (const [id, g] of Object.entries(before.lower)) {
      const n = after.lower[id];
      if (!n) { out.push(`${op}之后${id}不见了`); continue; }
      for (const k of Object.keys(DESCRIBE)) if (k === 'shifted' ? Math.abs(n[k] - g[k]) > 1e-6 : n[k] !== g[k]) out.push(`${op}把${id}的${DESCRIBE[k]}从 ${g[k]} 恢复成了 ${n[k]}`);
      if (g.slip && !(n.slip > g.slip - .002 && n.slip < g.slip + .002)) out.push(`${op}把${id}拉低的袜口从 ${(1000 * g.slip).toFixed(1)} mm 恢复成了 ${(1000 * n.slip).toFixed(1)} mm`);
      if (g.state === 'detached') {
        if (n.highY > after.floorY + .12 || n.lowY < after.floorY - .005) out.push(`${op}之后掉在地上的${id}不在地面高度 (${n.lowY.toFixed(3)}..${n.highY.toFixed(3)} m, 地面 ${after.floorY.toFixed(3)} m)`);
        continue;
      }
      const f = n.fit, base = baseline[id];
      if (f.under) out.push(`${op}之后${id}有 ${f.under} 个顶点在皮肤下`);
      if (f.median > Math.max(2 * base.median, base.median + 1) || f.p95 > base.p95 + 3) out.push(`${op}之后${id}没贴合新身体: 离肤中位 ${f.median} mm / p95 ${f.p95} mm (完好时 ${base.median} / ${base.p95})`);
    }
    return out;
  }
  // Dress an outfit intact and measure how close each garment lies to the skin.
  async function intact(outfit) {
    for (const [group, id] of outfit) await choose(group, id);
    await evaluate('__lab.tick(240, 1/120); 0');
    const s = await evaluate('keepProbe.snap()');
    return Object.fromEntries(Object.entries(s.lower).map(([id, g]) => [id, g.fit]));
  }

  await scenario('A', async () => {
    const base = await intact([['briefChoices', 'sport-briefs'], ['hoseChoices', 'sheer-stockings'], ['beltChoices', 'none']]);
    await evaluate('__lab.bra.release(); __lab.tick(6, 1/120); 0');
    await pull('sport-briefs', .22, .022, false);
    await pull('sheer-stockings', .24, .022, true);
    const s = await evaluate('keepProbe.snap()');
    assert.ok(s.bra.state === 'off' && s.lower['sport-briefs'].state === 'torn' && s.lower['sport-briefs'].openSeams && s.lower['sheer-stockings'].state === 'torn' && s.lower['sheer-stockings'].damageFaces, 'A: the outfit did not come apart as intended. ' + JSON.stringify(summary(s)));
    return base;
  });
  await scenario('B', async () => {
    await evaluate(`click('#bands [data-v="36"]'); __lab.tick(2, 1/120); 0`); await lowerView();
    assert.equal(await evaluate('__lab.params.band'), 36, 'B: the body band must be 36 for a 32 garment to be too small');
    const base = await intact([['briefChoices', 'sport-briefs'], ['hoseChoices', 'sheer-stockings'], ['beltChoices', 'none']]);
    await lowerCuff('sheer-stockings');
    const slip = (await evaluate('keepProbe.snap()')).lower['sheer-stockings'].slip;
    await pull('sport-briefs', .38, .035, false, 24);
    await choose('beltChoices', 'suspender-belt'); await evaluate('__lab.tick(120, 1/120); 0');
    base['suspender-belt'] = (await intact([]))['suspender-belt'];
    await pull('suspender-belt', .38, .035, false, 24);
    const s = await evaluate('keepProbe.snap()');
    assert.ok(Math.abs(s.lower['sheer-stockings'].slip - slip) < .001, 'B: taking the suspender belt off moved the stocking cuff. ' + JSON.stringify(summary(s)));
    // the bra: a band too small for the body leaves its clasp open, then automatic sizing on (as the switch shows
    // it, without the switch's own redress) so that a body cup change picks another size
    await evaluate(`click('#garments [data-v=classic]'); click('#braBands [data-v="32"]'); __lab.params.autoBraSize = true; __lab.tick(240, 1/120); 0`);
    const t = await evaluate('keepProbe.snap()');
    assert.ok(t.bra.state === 'loose' && t.lower['sport-briefs'].state === 'detached' && t.lower['suspender-belt'].state === 'detached' && t.lower['sheer-stockings'].state === 'worn' && t.lower['sheer-stockings'].slip > .02,
      'B: the outfit did not come apart as intended. ' + JSON.stringify(summary(t)));
    return base;
  });
  await scenario('C', async () => {
    const base = await intact([['briefChoices', 'none'], ['hoseChoices', 'pantyhose-01'], ['beltChoices', 'none']]);
    await pull('pantyhose-01', .24, .022, true);
    const s = await evaluate('keepProbe.snap()');
    assert.ok(s.bra.state === 'on' && s.lower['pantyhose-01'].state === 'torn' && s.lower['pantyhose-01'].damageFaces, 'C: the outfit did not come apart as intended. ' + JSON.stringify(summary(s)));
    return base;
  });
  // A garment refitted to a body (Legwear.refit) lies exactly as one first dressed on it: dress each alone on the
  // pear legs (built there), then refit it there from the standard legs.
  await open();
  for (const [group, id] of [['hoseChoices', 'sheer-stockings'], ['hoseChoices', 'pantyhose-01'], ['briefChoices', 'sport-briefs'], ['beltChoices', 'suspender-belt']]) {
    const PEAR = `{hips:.9,buttocks:.4,thigh:.8,calf:.3,length:-.3}`, ZERO = `{hips:0,buttocks:0,thigh:0,calf:0,length:0}`;
    await evaluate(`for (const g of ['briefChoices', 'hoseChoices', 'beltChoices']) click('#' + g + ' [data-v=none]'); __lab.setLegs(${PEAR}); __lab.setLegs(${ZERO}); __lab.setLegs(${PEAR}); __lab.tick(2, 1/120); 0`);
    await evaluate(`click('#${group} [data-v="${id}"]'); keepProbe.remember(${JSON.stringify(id)}); __lab.setLegs(${ZERO}); __lab.setLegs(${PEAR}); 0`);
    const d = await evaluate(`keepProbe.sameAsRemembered(${JSON.stringify(id)})`);
    console.log(id, 'refitted to the pear legs vs dressed there:', JSON.stringify(d));
    if (!d.built) failures.push(id + ': the garment was not first dressed on the pear legs');
    if (!(d.worn <= 1e-6 && d.fineWorn <= 1e-6 && d.seeds === 0 && d.stretch <= 1e-6)) failures.push(id + ': refitted to a body it does not lie as when dressed there ' + JSON.stringify(d));
  }
  assert.deepEqual(errors, [], 'page errors');
  if (failures.length) { console.error(failures.length + ' failures'); process.exitCode = 1; }
  else console.log('ok');
} finally {
  socket?.close(); browser.kill(); await Promise.race([exited, pause(10000, null, { ref: false }).then(() => browser.kill('SIGKILL'))]); await exited; await rm(profile, { recursive: true, force: true, maxRetries: 3 });
}

function setupKeepProbe() {
  const l = window.__lab, T = l.THREE, canvas = document.querySelector('#scene'), serials = new WeakMap(); let serial = 0;
  const V = () => new T.Vector3();
  let closestSkinVertex;
  window.keepProbe = {
    ready: import('/src/human.js').then(m => { closestSkinVertex = m.closestSkinVertex; }),
    // a pickable patch of `id` a little below its top, as tools/check-wardrobe-damage.mjs aims; px: pixels per metre there
    target(id) {
      const g = l.legwear.get(id), P = g.pos, r = canvas.getBoundingClientRect(), v = V(), pt = V(), height = g.tops[0] - (g.hose ? .28 : .059);
      const candidates = Array.from({ length: g.asset.n }, (_, i) => i).filter(i => P[3 * i] > .02);
      candidates.sort((a, b) => Math.abs(P[3 * a + 1] - height) - .30 * P[3 * a + 2] - Math.abs(P[3 * b + 1] - height) + .30 * P[3 * b + 2]);
      for (const i of candidates) {
        pt.fromArray(P, 3 * i); g.mesh.localToWorld(pt); v.copy(pt).project(l.camera);
        const x = Math.round(r.x + (1 + v.x) * r.width / 2), y = Math.round(r.y + (1 - v.y) * r.height / 2), hit = l.pickAt(x, y);
        if (document.elementFromPoint(x, y) !== canvas || hit?.kind !== 'legwear' || hit.layer !== id) continue;
        return { x, y, px: r.height / (2 * hit.d * Math.tan(l.camera.fov * Math.PI / 360)) };
      }
      throw Error('No exposed ' + id + ' patch at the intended height');
    },
    // How the fabric lies on the skin it is worn on (the rest skin of the figure, pressed by the cuffs): fine
    // vertices more than 1 mm under it, and the median and 95th percentile of the clearance, in mm.
    fit(g) {
      const P = g.finePos, seeds = g.fineSeed, S = l.lowerTissue.P3, N = l.lowerTissue.N3, H = l.humanData, gaps = [];
      let under = 0;
      for (let i = 0; i < seeds.length; i++) {
        const o = 3 * i, v = closestSkinVertex(H, S, P[o], P[o + 1], P[o + 2], seeds[i]), j = 3 * v;
        const gap = (P[o] - S[j]) * N[j] + (P[o + 1] - S[j + 1]) * N[j + 1] + (P[o + 2] - S[j + 2]) * N[j + 2];
        if (gap < -.001) under++; gaps.push(gap);
      }
      gaps.sort((a, b) => a - b);
      return { under, median: +(1000 * gaps[gaps.length >> 1]).toFixed(2), p95: +(1000 * gaps[Math.floor(.95 * gaps.length)]).toFixed(2) };
    },
    remember(id) { const g = l.legwear.get(id); this.kept = { g, worn: g.worn.slice(), fineWorn: g.fineWorn.slice(), seeds: g.fineWornSeed.slice(), stretch: g.mesh.geometry.attributes.aStretch?.array.slice() }; },
    sameAsRemembered(id) {
      const g = l.legwear.get(id), k = this.kept, most = (a, b) => a.length !== b.length ? Infinity : a.reduce((m, x, i) => Math.max(m, Math.abs(x - b[i])), 0);
      return { built: k.g === g, worn: most(g.worn, k.worn), fineWorn: most(g.fineWorn, k.fineWorn), seeds: g.fineWornSeed.reduce((n, s, i) => n + (s !== k.seeds[i]), 0),
        stretch: k.stretch ? most(g.mesh.geometry.attributes.aStretch.array, k.stretch) : 0 };
    },
    snap() {
      const b = l.bra; if (!serials.has(b)) serials.set(b, ++serial);
      let highY = -Infinity; for (let i = 1; i < b.pos.length; i += 3) highY = Math.max(highY, b.pos[i]);
      const out = { floorY: l.humanData.floorY, bra: { state: b.state, serial: serials.get(b), attached: b.attached.reduce((s, x) => s + x, 0), highY }, lower: {} };
      for (const [id, g] of l.legwear) {
        if (!g.mesh.visible) continue;
        let lowY = Infinity, high = -Infinity, slip = 0, shifted = 0;
        const p = V(), m = g.mesh.matrixWorld;
        for (let i = 0; i < g.pos.length; i += 3) { p.fromArray(g.pos, i).applyMatrix4(m); lowY = Math.min(lowY, p.y); high = Math.max(high, p.y); }
        for (const s of g.sections.values()) for (const d of s.slip) slip = Math.max(slip, d);
        for (const d of g.shifted ?? []) shifted += Math.abs(d);
        const geo = g.mesh.geometry;
        out.lower[id] = { state: g.state, tears: g.tears, openSeams: [...g.openSeams].sort().join(',') || '-', damageFaces: g.damageFaces.size, runs: g.runs?.items.length ?? 0,
          draw: Math.min(geo.drawRange.count, geo.index.count - geo.drawRange.start), shifted, slip, lowY, highY: high, fit: g.state === 'detached' ? null : this.fit(g) };
      }
      return out;
    },
  };
}
