// Hosiery optics against the running preview: node tools/check-hosiery.mjs [preview URL]
// The knit's thinning must come from measured stretch (not a constant), and the
// sheer layer must read denser toward the silhouette than where it faces the camera.
// Patterns (fishnet, lace) and gloss: every pattern compiles on both hosiery types, the plain
// knit renders exactly as it did before patterns existed (on the calves and on the feet), the nets open the leg in order of
// mesh size, gloss raises the highlight, cells widen with the leg, a run still tears through
// a pattern, and a patterned stocking still renders only on demand.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as pause } from 'node:timers/promises';

const url = process.argv[2] || 'http://localhost:5178/';
// The commit before patterns: its hosiery material is the reference for the plain knit, pixel for pixel.
const PLAIN_REFERENCE = '3eda4a8';
const PATTERNS = ['small', 'medium', 'large', 'lace'];
const profile = await mkdtemp(path.join(tmpdir(), 'corpus-hosiery-'));
const exe = process.env.CHROME_PATH ?? (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'google-chrome');
const browser = spawn(exe, ['--headless', '--no-first-run', '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'], { stdio: 'ignore' });
const exited = once(browser, 'close');
try {
  let port;
  for (let i = 0; i < 100 && !port; i++) { try { port = (await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]; } catch { await pause(50); } }
  assert.ok(port, 'Chrome did not open its debugging socket');
  const socket = new WebSocket((await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(p => p.type === 'page').webSocketDebuggerUrl);
  await once(socket, 'open');
  const pending = new Map(), consoleErrors = []; let seq = 0;
  socket.addEventListener('message', ({ data }) => {
    const r = JSON.parse(data);
    if (r.method === 'Runtime.consoleAPICalled' && r.params.type === 'error') consoleErrors.push(r.params.args.map(a => a.value ?? a.description).join(' ').slice(0, 400));
    pending.get(r.id)?.(r); pending.delete(r.id);
  });
  const call = async (method, params = {}) => { const id = ++seq, p = new Promise(r => pending.set(id, r)); socket.send(JSON.stringify({ id, method, params })); const r = await p; if (r.error) throw Error(r.error.message); return r.result; };
  const evaluate = async expression => { const r = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text); return r.result.value; };
  await call('Runtime.enable');
  await call('Emulation.setDeviceMetricsOverride', { width: 960, height: 720, deviceScaleFactor: 1, mobile: false });
  await call('Page.navigate', { url });
  for (const end = Date.now() + 45000; !await evaluate('Boolean(window.__lab) && document.getElementById("loading").hidden');) { assert.ok(Date.now() < end, 'Model failed to load'); await pause(100); }

  const stretch = `(() => { const l = [...__lab.legwear.values()].find(g => g.hose && g.mesh.visible), s = Array.from(l.mesh.geometry.attributes.aStretch.array).sort((a, b) => a - b);
    return { median: s[s.length >> 1], low: s[0], high: s.at(-1), finite: s.every(Number.isFinite) }; })()`;
  const standard = await evaluate(stretch);
  // Leg centre against leg edge on one rendered row, stockings on a bare knee height, hosiery vs. no hosiery.
  const coverage = `(async () => {
    document.querySelector('#closePanel').click(); document.querySelector('[data-frame=lower]').click(); document.querySelector('[data-view=front]').click();
    await new Promise(r => setTimeout(r, 300));
    const gl = __lab.renderer.getContext(), w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
    const grab = () => { __lab.tick(240, 1 / 120); const p = new Uint8Array(4 * w * h); gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, p); return p; };
    const worn = grab(); document.querySelector('#hoseChoices [data-v="none"]').click(); const bare = grab();
    document.querySelector('#hoseChoices [data-v="sheer-stockings"]').click(); __lab.tick(2, 1 / 120);
    const luma = (p, i) => .2126 * p[i] + .7152 * p[i + 1] + .0722 * p[i + 2];
    const y = Math.round(h * .55), row = []; // a thigh-height row, read from the bottom-left origin
    for (let x = 0; x < w / 2; x++) { const i = 4 * ((h - 1 - y) * w + x); row.push({ x, bare: luma(bare, i), worn: luma(worn, i), skin: bare[i] > bare[i + 2] + 18 }); }
    const leg = row.filter(p => p.skin); if (leg.length < 20) return { leg: leg.length };
    const span = leg.at(-1).x - leg[0].x, at = f => leg.filter(p => Math.abs(p.x - (leg[0].x + f * span)) < .06 * span);
    const loss = list => list.reduce((s, p) => s + (p.bare - p.worn) / Math.max(p.bare, 1), 0) / list.length;
    return { leg: leg.length, centre: loss(at(.5)), edge: (loss(at(.08)) + loss(at(.92))) / 2, error: gl.getError() };
  })()`;
  const optics = await evaluate(coverage);

  // ---- patterns and gloss, same lower-body front view --------------------------------------------
  await evaluate(`window.hoseProbe = (() => {
    const l = __lab, gl = l.renderer.getContext(), w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
    const grab = () => { l.tick(240, 1 / 120); const p = new Uint8Array(4 * w * h); gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, p); return p; };
    const pick = (group, v) => document.querySelector('#' + group + ' [data-v="' + v + '"]').click();
    const layer = () => [...l.legwear.values()].find(g => g.hose && g.mesh.visible);
    const program = () => l.renderer.properties.get(layer().mesh.material).currentProgram;
    const differ = (a, b) => { let n = 0; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) n++; return n; };
    // The thighs and knees seen from 0.75 m: the bare skin that the plain knit veils.
    const aim = (t, yaw, d) => { const c = l.camera; c.position.set(t[0] + d * Math.sin(yaw), t[1], t[2] + d * Math.cos(yaw)); c.lookAt(...t); c.updateMatrixWorld(); };
    const thighs = () => { const L = l.humanData.landmarks; aim([0, (L.leftHip.position[1] + 2 * L.leftKnee.position[1]) / 3, .03], 0, .75); };
    // The calves from the same distance: plain knit only, well below the stockings' lace welt.
    const calves = () => { const L = l.humanData.landmarks; aim([0, L.leftKnee.position[1] - .2, .03], 0, .75); };
    const region = (bare, plain) => { const out = []; for (let i = 0; i < bare.length; i += 4) if (bare[i] > bare[i + 2] + 18 && Math.abs(plain[i] - bare[i]) + Math.abs(plain[i + 1] - bare[i + 1]) > 6) out.push(i); return out; };
    // Skin shows through a pixel when it renders as the bare leg does (an open mesh hole).
    const exposed = (img, bare, at) => at.filter(i => Math.max(Math.abs(img[i] - bare[i]), Math.abs(img[i + 1] - bare[i + 1]), Math.abs(img[i + 2] - bare[i + 2])) <= 2).length / at.length;
    const gloss = v => { hoseGloss.value = v; hoseGloss.oninput(); };
    return { gl, grab, pick, layer, program, differ, region, exposed, gloss, aim, thighs, calves };
  })(); 0`);
  const reference = execFileSync('git', ['show', PLAIN_REFERENCE + ':src/hosiery-material.js'], { cwd: fileURLToPath(new URL('..', import.meta.url)), encoding: 'utf8' })
    .replace(/from '\.\/([\w-]+\.js)'/g, (_, file) => `from '${new URL('src/' + file, url)}'`).replace(`from 'three'`, `from '${new URL('public/vendor/three-r170/three.module.min.js', url)}'`);
  const patterns = await evaluate(`(async () => {
    const P = hoseProbe, out = { stockings: {}, pantyhose: {} };
    P.thighs(); const plain = P.grab();
    P.pick('hoseChoices', 'none'); const bare = P.grab(), at = P.region(bare, plain); P.pick('hoseChoices', 'sheer-stockings');
    out.regionPixels = at.length; out.stockings.none = { exposed: P.exposed(P.grab(), bare, at) };
    for (const p of ${JSON.stringify(PATTERNS)}) {
      P.pick('hosePattern', p); const img = P.grab(), prog = P.program();
      out.stockings[p] = { exposed: P.exposed(img, bare, at), program: prog.cacheKey.includes('hosiery-sheer-net'), runnable: prog.diagnostics?.runnable !== false, error: P.gl.getError() };
    }
    P.pick('hoseChoices', 'pantyhose-01');
    for (const p of ['none', ...${JSON.stringify(PATTERNS)}]) {
      P.pick('hosePattern', p); P.grab(); const prog = P.program();
      out.pantyhose[p] = { program: prog.cacheKey.includes('hosiery-sheer') && prog.cacheKey.includes('-net') === (p !== 'none'), runnable: prog.diagnostics?.runnable !== false, error: P.gl.getError() };
    }
    P.pick('hoseChoices', 'sheer-stockings'); P.pick('hosePattern', 'none');
    const again = P.grab();
    out.roundTripDiffer = P.differ(plain, again);
    // The lace welt is drawn sharper up close than it was (fabric-detail.js) and the thigh view holds part
    // of it: the plain knit is compared on the calves.
    P.calves(); P.pick('hoseChoices', 'none'); const bareBelow = P.grab(); P.pick('hoseChoices', 'sheer-stockings');
    const plainBelow = P.grab(); out.belowPixels = P.region(bareBelow, plainBelow).length;
    // The material exactly as it was before patterns, swapped in for one frame.
    const old = await import(URL.createObjectURL(new Blob([${JSON.stringify(reference)}], { type: 'text/javascript' })));
    const { key } = await import(new URL('src/app/stage.js', location.href)), { softboxShadow } = await import(new URL('src/studio-shadow.js', location.href));
    const layer = P.layer(), live = layer.mesh.material, stretch = layer.mesh.geometry.attributes.aStretch;
    const before = old.makeHosieryMaterial(layer, layer.mesh.geometry, { map: live.map, normalMap: live.normalMap });
    softboxShadow(key, before); before.color.copy(live.color);
    // Both measurements were taken on the garment as first fitted: keep them, not a re-measure of the settled one.
    layer.mesh.geometry.setAttribute('aStretch', stretch);
    const uniforms = m => __lab.renderer.properties.get(m).uniforms;
    layer.mesh.material = before; P.grab(); uniforms(before).uKnit.value.copy(uniforms(live).uKnit.value);
    const then = P.grab();
    // and the feet, to the tips of the toes: the foot is knitted plain all the way (no reinforced toe or heel)
    const L = __lab.humanData.landmarks, feetAt = () => P.aim([0, __lab.humanData.floorY + .05, L.leftAnkle.position[2] + .06], 0, .6);
    feetAt(); const feetThen = P.grab(); layer.mesh.material = live; before.dispose(); const feetNow = P.grab();
    P.pick('hoseChoices', 'none'); const feetBare = P.grab(); P.pick('hoseChoices', 'sheer-stockings'); P.grab();
    out.referenceDiffer = P.differ(plainBelow, then); out.pixels = plain.length / 4;
    out.feetPixels = P.region(feetBare, feetNow).length; out.feetReferenceDiffer = P.differ(feetNow, feetThen);
    P.thighs();
    return out;
  })()`);

  // Gloss, seen close on the thigh: the plain knit's brightest veil and the net's brightest yarn
  // (pixels the matte net darkens to under 60 % of bare skin) must both brighten.
  const gloss = await evaluate(`(() => {
    const P = hoseProbe, L = __lab.humanData.landmarks;
    P.aim([L.leftHip.position[0], (L.leftHip.position[1] + L.leftKnee.position[1]) / 2, .04], .26, .32);
    const out = {}, lum = (p, i) => .2126 * p[i] + .7152 * p[i + 1] + .0722 * p[i + 2];
    P.pick('hoseChoices', 'none'); const bare = P.grab(); P.pick('hoseChoices', 'sheer-stockings');
    const skin = []; for (let i = 0; i < bare.length; i += 4) if (bare[i] > bare[i + 2] + 18) skin.push(i);
    const top = (img, at) => { const v = at.map(i => lum(img, i)).sort((a, b) => a - b); return v[Math.floor(.995 * (v.length - 1))] ?? 0; };
    for (const p of ['none', 'medium']) {
      P.pick('hosePattern', p);
      P.gloss(.15); const matte = P.grab(); P.gloss(.9); const glossy = P.grab(); P.gloss(.5);
      const at = skin.filter(i => p === 'none' ? matte[i] !== bare[i] : lum(matte, i) < .6 * lum(bare, i));
      out[p] = { pixels: at.length, matte: top(matte, at), glossy: top(glossy, at) };
    }
    document.querySelector('[data-view=front]').click();
    return out;
  })()`);

  // Cells are a fixed count round the tube, so they widen with the leg: thigh against ankle.
  const cells = await evaluate(`(() => {
    hoseProbe.pick('hosePattern', 'medium');
    const g = hoseProbe.layer(), L = __lab.humanData.landmarks, net = g.mesh.geometry.attributes.aNet0.array, P = g.fineWorn;
    const thighY = (L.leftHip.position[1] + L.leftKnee.position[1]) / 2, ankleY = L.leftAnkle.position[1] + .04;
    const radius = y => { let s = 0, n = 0; g.src.forEach((v, i) => { if (P[3 * v] > 0 && Math.abs(P[3 * v + 1] - y) < .01) { s += Math.hypot(net[3 * i], net[3 * i + 1]); n++; } }); return s / n; };
    return { thigh: radius(thighY), ankle: radius(ankleY) };
  })()`);

  // A run tears through each pattern: real triangles leave, the image changes there, nothing errors.
  const runs = await evaluate(`(() => {
    const P = hoseProbe, out = {};
    for (const p of ['medium', 'lace']) {
      P.pick('hoseChoices', 'sheer-stockings'); P.pick('hosePattern', p);
      const before = P.grab(), g = P.layer(), W = g.worn, L = __lab.humanData.landmarks;
      const y = (L.leftHip.position[1] + 2 * L.leftKnee.position[1]) / 3;
      let centre = -1, best = -Infinity;
      for (let i = 0; i < g.asset.n; i++) if (W[3 * i] > 0 && Math.abs(W[3 * i + 1] - y) < .02 && W[3 * i + 2] > best) { best = W[3 * i + 2]; centre = i; }
      g.pickPatch(centre); g.startedAtRim = false; g.lastTear = 0; g.runs.current = null; g.runs.aim.fromArray(W, 3 * centre); g.hand.set(0, 0, .05);
      const draw = g.mesh.geometry.drawRange.count, opened = g.tearHose(); g.release();
      const after = P.grab(), prog = P.program();
      out[p] = { opened, faces: g.damageFaces.size, drawn: g.mesh.geometry.drawRange.count < Math.min(draw, g.wholeIndex.length), changed: P.differ(before, after), runnable: prog.diagnostics?.runnable !== false, error: P.gl.getError() };
      P.pick('hoseChoices', 'sheer-stockings'); // put the stocking back on
    }
    return out;
  })()`);

  // On-demand rendering: idle frames draw nothing, with or without a pattern; a change draws again.
  const idle = await evaluate(`(async () => {
    const info = __lab.renderer.info.render, frames = n => new Promise(r => { const f = () => --n ? requestAnimationFrame(f) : r(); requestAnimationFrame(f); }), out = {};
    for (const p of ['none', 'medium', 'lace']) {
      hoseProbe.pick('hosePattern', p); await frames(40);
      const f0 = info.frame; await frames(60); const still = info.frame - f0;
      hoseProbe.gloss(.52); const f1 = info.frame; await frames(4); const poked = info.frame - f1; hoseProbe.gloss(.5); await frames(4);
      out[p] = { still, poked };
    }
    return out;
  })()`);

  const bench = await evaluate(`(() => { const out = {}; for (const p of ['none', 'small', 'medium', 'large', 'lace']) { hoseProbe.pick('hosePattern', p); __lab.tick(4, 1 / 120); __lab.bench(5); out[p] = +__lab.bench(40).toFixed(2); } hoseProbe.pick('hosePattern', 'medium'); return out; })()`);

  // A body style rebuilds the layers: the chosen pattern must carry over.
  await evaluate(`document.querySelector('#bodyStyles [data-v="full"]').click(); 0`);
  for (const end = Date.now() + 30000; await evaluate(`document.getElementById('styleStatus').hidden === false || __lab.humanData.styleId !== 'full'`);) { assert.ok(Date.now() < end, 'Body style did not load'); await pause(100); }
  await evaluate('__lab.tick(4, 1 / 120); 0');
  const full = await evaluate(stretch);
  const carried = await evaluate(`(() => { const g = hoseProbe.layer(); return { net: g.mesh.material.defines.HOSE_NET, tube: Boolean(g.mesh.geometry.attributes.aNet0) }; })()`);
  console.log(JSON.stringify({ standard, full, optics, patterns, gloss, cells, runs, idle, bench, carried }));
  assert.ok(standard.finite && full.finite, 'Area stretch must be finite on every vertex');
  assert.ok(Math.abs(standard.median - 1) < .06, 'On the figure the garment was modelled for, the knit sits near its modelled stretch');
  assert.ok(full.median > standard.median + .01, 'A fuller figure must stretch (and thin) the knit: the stretch is measured, not constant');
  assert.equal(optics.error, 0, 'WebGL error during readback');
  assert.ok(optics.leg >= 20, 'No bare leg found on the sampled row');
  assert.ok(optics.centre > .03, 'The stocking must still veil the leg where it faces the camera');
  assert.ok(optics.edge > optics.centre + .08, 'A sheer knit must darken toward the silhouette, where the line of sight crosses more yarn');

  for (const [hose, list] of Object.entries({ stockings: patterns.stockings, pantyhose: patterns.pantyhose })) for (const [p, r] of Object.entries(list)) if (r.runnable !== undefined) {
    assert.ok(r.program && r.runnable && r.error === 0, `${hose} / ${p}: the pattern's shader must compile and draw without a WebGL error. ` + JSON.stringify(r));
  }
  assert.equal(patterns.roundTripDiffer, 0, 'Back on the plain knit after every pattern, the frame must match the first plain frame exactly');
  assert.ok(patterns.belowPixels > 50000, 'Too little stocking over bare leg in the calf view');
  assert.equal(patterns.referenceDiffer, 0, `The plain knit must render pixel for pixel as the hosiery material of ${PLAIN_REFERENCE} does`);
  assert.ok(patterns.feetPixels > 20000, 'Too little stocking over bare feet in the feet view');
  assert.equal(patterns.feetReferenceDiffer, 0, `On the feet too, to the tips of the toes, the plain knit must render pixel for pixel as the hosiery material of ${PLAIN_REFERENCE} does`);
  const e = name => patterns.stockings[name].exposed;
  assert.ok(patterns.regionPixels > 50000, 'Too little stocking over bare leg in the thigh view');
  assert.ok(e('none') < .02, 'The plain knit veils the whole leg');
  assert.ok(e('small') > e('none') + .05 && e('medium') > e('small') + .05 && e('large') > e('medium') + .03,
    'Larger nets must show more bare skin through their holes: ' + JSON.stringify(patterns.stockings));
  for (const [p, r] of Object.entries(gloss)) assert.ok(r.pixels > 2000 && r.glossy > r.matte + 6, `${p}: more gloss must raise the highlight peak. ` + JSON.stringify(r));
  assert.ok(cells.thigh > 1.5 * cells.ankle, 'A net knitted as a tube has wider cells round the thigh than round the ankle. ' + JSON.stringify(cells));
  for (const [p, r] of Object.entries(runs)) assert.ok(r.opened && r.faces > 0 && r.drawn && r.changed > 50 && r.runnable && r.error === 0, `${p}: a run must open real triangles through the pattern. ` + JSON.stringify(r));
  for (const [p, r] of Object.entries(idle)) assert.ok(r.still === 0 && r.poked > 0, `${p}: an idle patterned stocking must not redraw every frame (and a change must redraw). ` + JSON.stringify(r));
  assert.ok(carried.net === 1 && carried.tube, 'A rebuilt figure must keep the chosen pattern');
  assert.deepEqual(consoleErrors, [], 'Console errors (shader compile failures report here)');
  console.log('ok');
} finally {
  browser.kill(); await exited; await rm(profile, { recursive: true, force: true, maxRetries: 3 });
}
