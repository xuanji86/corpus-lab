// Hosiery optics against the running preview: node tools/check-hosiery.mjs [preview URL]
// The knit's thinning must come from measured stretch (not a constant), and the
// sheer layer must read denser toward the silhouette than where it faces the camera.
// Patterns and gloss: every pattern compiles on both hosiery types, the plain
// knit keeps the historical coverage (on the calves and on the feet), the nets open the leg in order of
// mesh size, gloss raises the highlight, cells widen with the leg, a run still tears through
// a pattern, a patterned stocking still renders only on demand, a patch of knit cut off by openings comes away
// (and comes back when the opening is taken back), and the yarn's thickness sets how the knit tears.
import assert from 'node:assert/strict';
import { AWAKE } from './chrome.mjs';
import { setupPantyhoseProbe } from './pantyhose-check.mjs';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as pause } from 'node:timers/promises';

const url = process.argv[2] || 'http://localhost:5178/';
// The commit before patterns: keep the 20 D plain foot and calf close in colour
// despite the new pose-dependent gloss, area measurement and knee folds.
const PLAIN_REFERENCE = '3eda4a8';
const PRINTS = ['dots', 'diamond', 'stripe', 'floral', 'seam'];
const PATTERNS = ['small', 'medium', 'large', 'lace', ...PRINTS];
const profile = await mkdtemp(path.join(tmpdir(), 'corpus-hosiery-'));
const exe = process.env.CHROME_PATH ?? (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'google-chrome');
const browser = spawn(exe, ['--headless', ...AWAKE, '--no-first-run', '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'], { stdio: 'ignore' });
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
    const deviation = (a, b, at) => at.reduce((sum,i) => sum + Math.abs(a[i] - b[i]) + Math.abs(a[i+1] - b[i+1]) + Math.abs(a[i+2] - b[i+2]), 0) / (3 * at.length);
    // The thighs and knees seen from 0.75 m: the bare skin that the plain knit veils.
    const aim = (t, yaw, d) => { const c = l.camera; c.position.set(t[0] + d * Math.sin(yaw), t[1], t[2] + d * Math.cos(yaw)); c.lookAt(...t); c.updateMatrixWorld(); };
    const thighs = () => { const L = l.humanData.landmarks; aim([0, (L.leftHip.position[1] + 2 * L.leftKnee.position[1]) / 3, .03], 0, .75); };
    // The calves from the same distance: plain knit only, well below the stockings' lace welt.
    const calves = () => { const L = l.humanData.landmarks; aim([0, L.leftKnee.position[1] - .2, .03], 0, .75); };
    const region = (bare, plain) => { const out = []; for (let i = 0; i < bare.length; i += 4) if (bare[i] > bare[i + 2] + 18 && Math.abs(plain[i] - bare[i]) + Math.abs(plain[i + 1] - bare[i + 1]) > 6) out.push(i); return out; };
    // Skin shows through a pixel when it renders as the bare leg does (an open mesh hole).
    const exposed = (img, bare, at) => at.filter(i => Math.max(Math.abs(img[i] - bare[i]), Math.abs(img[i + 1] - bare[i + 1]), Math.abs(img[i + 2] - bare[i + 2])) <= 2).length / at.length;
    const gloss = v => { hoseGloss.value = v; hoseGloss.oninput(); };
    return { gl, grab, pick, layer, program, differ, deviation, region, exposed, gloss, aim, thighs, calves };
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
      out.stockings[p] = { exposed: P.exposed(img, bare, at), changed: P.differ(img, plain), program: prog.cacheKey.includes('hosiery-sheer-net'), runnable: prog.diagnostics?.runnable !== false, error: P.gl.getError() };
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
    // Both revisions call their plain program 'hosiery-sheer'. Reusing the cached live
    // shader for the older material would make every historical comparison report zero.
    before.customProgramCacheKey = () => 'hosiery-reference-${PLAIN_REFERENCE}';
    softboxShadow(key, before); before.color.copy(live.color);
    // Both measurements were taken on the garment as first fitted: keep them, not a re-measure of the settled one.
    layer.mesh.geometry.setAttribute('aStretch', stretch);
    const uniforms = m => __lab.renderer.properties.get(m).uniforms;
    layer.mesh.material = before; P.grab(); uniforms(before).uKnit.value.copy(uniforms(live).uKnit.value);
    out.independent = P.program() !== __lab.renderer.properties.get(live).currentProgram;
    const then = P.grab();
    // and the feet, to the tips of the toes: the foot is knitted plain all the way (no reinforced toe or heel)
    const L = __lab.humanData.landmarks, feetAt = () => P.aim([0, __lab.humanData.floorY + .05, L.leftAnkle.position[2] + .06], 0, .6);
    feetAt(); const feetThen = P.grab(); layer.mesh.material = live; before.dispose(); const feetNow = P.grab();
    P.pick('hoseChoices', 'none'); const feetBare = P.grab(); P.pick('hoseChoices', 'sheer-stockings'); P.grab();
    out.referenceError = P.deviation(plainBelow, then, P.region(bareBelow, then));
    const foot = P.region(feetBare, feetThen);
    out.feetPixels = foot.length; out.feetReferenceError = P.deviation(feetNow, feetThen, foot);
    const veil = img => P.deviation(img, feetBare, foot);
    out.standard = veil(feetNow);
    for (const toe of ['reinforced', 'sheer', 'standard']) {
      P.pick('hoseToe', toe); const img = P.grab();
      if (toe === 'standard') out.footBack = P.differ(feetNow, img); else out[toe] = veil(img);
    }
    P.aim([0, L.leftKnee.position[1] - .13, .03], Math.PI, .85);
    const back = P.grab(); P.pick('hosePattern','seam'); out.stockings.seam.changed = P.differ(back,P.grab()); P.pick('hosePattern','none');
    P.thighs();
    return out;
  })()`);

  // Keep the camera, lighting and dye fixed while changing the actual panel controls.
  const finishes = await evaluate(`(() => {
    const P = hoseProbe, L = __lab.humanData.landmarks;
    P.calves();
    const plain = P.grab(); P.pick('hoseChoices', 'none');
    const bare = P.grab(), leg = P.region(bare, plain);
    P.pick('hoseChoices', 'sheer-stockings');
    const coverage = [3, 20, 150].map(d => {
      hoseDenier.value = d; hoseDenier.oninput();
      return { d: P.layer().denier, loss: P.deviation(P.grab(), bare, leg) };
    });
    hoseDenier.value = 20; hoseDenier.oninput();
    P.pick('hoseChoices', 'hose-knee');
    P.aim([0, L.leftKnee.position[1] - .09, .04], 0, .52);
    const images = ['plain', 'narrow', 'wide', 'grip'].map(k => { P.pick('hoseWelt', k); return P.grab(); });
    const bands = images.flatMap((a,i) => images.slice(i+1).map(b => P.differ(a,b)));
    P.pick('hoseWelt', 'wide'); P.pick('hosePattern', 'dots');
    P.aim([0, __lab.humanData.floorY + .065, L.leftAnkle.position[2] + .06], .82, .7);
    P.pick('hoseChoices', 'none'); const bareFoot = P.grab(); P.pick('hoseChoices', 'hose-ankle');
    const sock = P.grab(), foot = P.region(bareFoot, sock);
    const openings = ['open', 'stirrup'].map(toe => {
      P.pick('hoseToe', toe);
      const image = P.grab(), a = P.layer().mesh.geometry.attributes;
      return { exposed: P.exposed(image, bareFoot, foot), finite: [a.aNet0, a.aNet1, a.aHoseFoot].every(attr => attr.array.every(Number.isFinite)) };
    });
    P.pick('hoseToe', 'standard'); P.pick('hoseChoices', 'sheer-stockings'); P.pick('hosePattern', 'none');
    return { coverage, bands, pixels: foot.length, openings, error: P.gl.getError() };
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
      out[p].released = g.edges.filter(e=>e.retained<.8).length;
      g.undoTear(); P.grab();
      out[p].retensioned = g.edges.every(e=>e.retained===1) && !g.runs.released.some(Boolean);
      P.pick('hoseChoices', 'sheer-stockings'); // put the stocking back on
    }
    return out;
  })()`);

  // Repeated loading at the same site abrades this stocking only. A colour
  // change preserves the damage; explicitly selecting the garment resets it.
  const wear=await evaluate(`(()=>{
    const P=hoseProbe,g=P.layer(),l=__lab,T=l.THREE,levels=[];
    P.pick('hosePattern','none');l.reflex.enabled=false;
    let i=0,best=Infinity;
    for(let j=0;j<g.asset.n;j++) if(g.wornX[j]>.02){
      const d=Math.abs(g.below[j]-.223)+.4*Math.abs(g.worn[3*j]-.09)-.1*g.worn[3*j+2];
      if(d<best){i=j;best=d;}
    }
    const initial=P.grab();
    for(let k=0;k<3;k++){
      const pt=g.mesh.localToWorld(new T.Vector3().fromArray(g.pos,3*i));
      if(!g.grab(pt))throw Error('Missing stocking contact');
      g.drag(new T.Vector3(.082,-.01,.062));l.tick(40,1/120);g.release();l.tick(120,1/120);
      levels.push(Math.max(...g.wear));
    }
    const drawn=P.differ(initial,P.grab()),bends=g.localBends.length;
    const remote=g.wear.some((v,i)=>g.wornX[i]<0 && v!==0),tears=g.tears;
    const colour=g.mesh.material.color.clone();g.setColor('#463324');g.mesh.material.color.copy(colour);
    const kept=Math.max(...g.wear);
    P.pick('hoseChoices','sheer-stockings');P.grab();l.reflex.enabled=true;
    return {levels,bends,remote,tears,drawn,kept,clean:!g.wear.some(Boolean)&&!g.mesh.geometry.attributes.aWear.array.some(Boolean)};
  })()`);
  console.log('wear',wear);
  assert.ok(wear.bends>0 && !wear.remote && !wear.tears && wear.drawn>100 && wear.clean && wear.kept===wear.levels[2]
    && wear.levels[0]>0 && wear.levels[2]>wear.levels[0], 'Wear must accumulate under local tensile load, survive dye and reset only when redressed.');

  const recovery=await evaluate(`(()=>{
    const P=hoseProbe,l=__lab,g=P.layer();
    P.pick('hoseWelt','grip');
    const {affected,own}=g.cuffPressure, {start,list}=l.humanData.v3r;
    const a=l.body.children[0].geometry.attributes.aFlush.array;
    const peak=()=>affected.reduce((m,v)=>Math.max(m,a[list[start[v]]]||0),0);
    const detail=l.body.children[0].geometry.attributes.aStudio;
    const depth=()=>affected.reduce((m,v)=>Math.max(m,4*detail.getZ(list[start[v]])||0),0);
    const compressed=affected.filter(v=>own[v]<-.0001).length;
    P.pick('hoseChoices','none');
    l.tick(1);const first=peak(),initialMm=depth();
    l.tick(36);const later=peak(),laterMm=depth();
    l.tick(180);const rest=peak(),restMm=depth();
    P.pick('hoseChoices','sheer-stockings');P.pick('hoseWelt','wide');
    return {compressed,first,later,rest,initialMm,laterMm,restMm};
  })()`);
  console.log('welt recovery',recovery);
  assert.ok(recovery.initialMm>recovery.laterMm && recovery.laterMm>0 && recovery.restMm===0
    && recovery.laterMm/recovery.initialMm<recovery.later/recovery.first,
    'The drawn cuff groove must recover before the reddish tint, then clear.');
  assert.ok(recovery.compressed>0 && recovery.first>.01 && recovery.first>recovery.later &&
    recovery.later>0 && recovery.rest===0, 'The released welt must fade only at the pressed skin and clear fully.');

  // The first cuff slide completes the section table. Its standing cross
  // sections must match the ones used before the welt indented the skin.
  const charts=await evaluate(`(() => {
    const g=hoseProbe.layer();
    return g.cuffPressure.sides.map(({chart})=>{
      const before=chart.radius.slice(), first=chart.firstRow;
      chart.prepareSlide(g);
      return {first, now:chart.firstRow, points:chart.fine.length,
        changed:before.some((r,i)=>Number.isFinite(r)&&r!==chart.radius[i])};
    });
  })()`);
  assert.ok(charts.length===2 && charts.some(c=>c.first>0) && charts.every(c=>!c.now&&c.points&&!c.changed),
    'Measure just the welt at fit time, then complete both sliding charts from the same unpressed surface. '+JSON.stringify(charts));

  // Pieces the openings cut off (StockingRuns.detach), and the yarn's thickness. Eight openings round a patch on the
  // front of a thigh free it with the last one, and it is gone; that opening taken back brings it back, to the texel.
  // Openings all the way round the leg leave both parts on: each still goes round the leg. A heavier knit opens
  // smaller, runs less far and takes a longer pull to break.
  const cut = await evaluate(`(async () => {
    const {nearestOn} = await import('./src/surface.js');
    const P = hoseProbe; P.pick('hoseChoices', 'sheer-stockings'); P.pick('hosePattern', 'none');
    const g = P.layer(), R = g.runs, A = R.rest, S = R.sides(g), T = __lab.THREE, count = a => a.reduce((s, v) => s + v, 0), up = new T.Vector3(0, 1, 0);
    let top = -Infinity, topAt = 0, lowAt = 0; for (let i = 0; i < A.count; i++) if (S[i] < 0) { if (A.getY(i) > top) { top = A.getY(i); topAt = i; } if (A.getY(i) < A.getY(lowAt) || S[lowAt] >= 0) lowAt = i; }
    // the leg's axis at height y and the knit's vertex furthest from it toward (x, z)
    const ring = y => { let x = 0, z = 0, n = 0; const at = []; for (let i = 0; i < A.count; i++) if (S[i] < 0 && Math.abs(A.getY(i) - y) < .008) { x += A.getX(i); z += A.getZ(i); n++; at.push(i); }
      x /= n; z /= n; return { x, z, toward: (dx, dz) => at.reduce((b, i) => (A.getX(i) - x) * dx + (A.getZ(i) - z) * dz > (A.getX(b) - x) * dx + (A.getZ(b) - z) * dz ? i : b) }; };
    const open = (p, axis, times) => { g.dir = new T.Vector3(p.x - axis.x, 0, p.z - axis.z).normalize(); R.aim.copy(p); R.current = null; const steps = []; for (let k = 0; k < times; k++) steps.push(R.open(g)); return steps; };
    const out = { lost: [] }, y = top - .14, thigh = ring(y), c = thigh.toward(0, 1), centre = new T.Vector3().fromBufferAttribute(A, c);
    const across = new T.Vector3().crossVectors(up, new T.Vector3(centre.x - thigh.x, 0, centre.z - thigh.z).normalize());
    let last, mask;
    for (let k = 0; k < 8; k++) {
      if (k === 7) mask = R.mask.value.image.data.slice();
      const a = k * Math.PI / 4; last = open(centre.clone().addScaledVector(across, .027 * Math.cos(a)).addScaledVector(up, .038 * Math.sin(a)), thigh, 2);
      out.lost.push(count(R.gone));
    }
    out.vertices = R.gone.length; out.centreGone = R.gone[g.src[c]]; out.endsGone = R.gone[g.src[topAt]] + R.gone[g.src[lowAt]];
    const whole = g.mesh.geometry.drawRange.count; g.drawRemainingFaces(); out.dropped = whole - g.mesh.geometry.drawRange.count;
    out.lostControls = count(R.gone.subarray(0, g.asset.n));
    out.stillHeld = g.edges.some((e,i) => !g.broken[i] && (R.gone[e.a] || R.gone[e.b])) || g.slack.pairs.some(v => R.gone[v]);
    const piece = [...R.pieces][0], height = piece.mesh.position.y;
    const initial = piece.pos.map(p=>p.clone());
    out.minFloor=Infinity;out.flex=0;
    for(let j=0; j<120; j++){
      g.step(1/120);
      for(const p of piece.pos) out.minFloor=Math.min(out.minFloor,p.y-g.H.floorY);
      for(const e of piece.constraints)if(e.stiff<.5)out.flex=Math.max(out.flex,Math.abs(piece.pos[e.a].distanceTo(piece.pos[e.b])-e.length));
    }
    out.fell = piece?.down && piece.mesh.position.y < height - .1;
    // Recontact: put the same freed cloth just inside the thigh and let the
    // actual solver resolve it against the wearer's local triangles.
    const n = g.dir.clone().transformDirection(g.mesh.matrixWorld);
    piece.mesh.position.set(0,0,0);
    piece.pos.forEach((p,i)=>{p.copy(initial[i]).addScaledVector(n,-.004);piece.prev[i].copy(p);piece.mesh.position.add(p);});
    piece.mesh.position.divideScalar(initial.length);
    piece.down=false;piece.quiet=0;g.step(1/120);
    const inside=list=>{
      const p=new T.Vector3(),hit=new Float64Array(5);let bad=0;
      for(const v of list){
        p.copy(v).applyMatrix4(piece.inverse);
        if(nearestOn(piece.grid,p.x,p.y,p.z,.009,hit,true)&&hit[1]<0)bad++;
      }
      return bad;
    };
    out.inside=[inside(initial.map(p=>p.clone().addScaledVector(n,-.004))),inside(piece.pos)];
    // Bring an unrelated vertex into one face, without changing any links.
    const [u,v,w]=piece.vertices, points=piece.pos, face=new T.Triangle(points[u],points[v],points[w]);
    const i=points.findIndex((_,i)=>![u,v,w].some(a=>piece.links[i].has(a)));
    face.getMidpoint(points[i]);piece.prev[i].copy(points[i]).addScaledVector(face.getNormal(new T.Vector3()),.001);
    piece.separate();
    out.selfGap=face.closestPointToPoint(points[i],new T.Vector3()).distanceTo(points[i]);
    for (const s of last.reverse()) R.restore(s);
    g.drawRemainingFaces();
    out.restored = !R.pieces.size && !piece?.mesh.parent && !g.broken.some(Boolean);
    out.back = count(R.gone); const data = R.mask.value.image.data; out.maskBack = 0; for (let i = 0; i < data.length; i++) if (data[i] !== mask[i]) out.maskBack++;
    // all the way round, lower on the thigh
    R.reset(); const low = ring(y - .10); out.round = { cut: 0 };
    for (let k = 0; k < 20; k++) { const a = k * Math.PI / 10; open(new T.Vector3().fromBufferAttribute(A, low.toward(Math.cos(a), Math.sin(a))), low, 3); }
    for (let k = 0; k < 90; k++) { const a = k * Math.PI / 45, v = g.src[low.toward(Math.cos(a), Math.sin(a))]; if (R.broken[v] || R.gone[v]) out.round.cut++; }
    out.round.lost = count(R.gone); out.round.endsGone = R.gone[g.src[topAt]] + R.gone[g.src[lowAt]];
    // thickness
    R.reset(); const denier = g.denier, at = new T.Vector3().fromBufferAttribute(A, c);
    g.setDenier(5); const fine = { ...open(at, thigh, 1)[0].run, reach: g.tearReach(), density: g.density.value }; R.reset();
    g.setDenier(80); const heavy = { ...open(at, thigh, 1)[0].run, reach: g.tearReach(), density: g.density.value }; R.reset();
    g.setDenier(denier); g.drawRemainingFaces();
    out.fine = { rx: fine.rx, top: fine.top, reach: fine.reach, density: fine.density }; out.heavy = { rx: heavy.rx, top: heavy.top, reach: heavy.reach, density: heavy.density };
    P.pick('hoseChoices', 'sheer-stockings');
    return out;
  })()`);

  // The garment must still follow the body in a seated bend and in a deep
  // knee bend. Compare live draw layers in depth, including the inner briefs.
  await evaluate("hoseProbe.pick('hoseChoices','pantyhose-01'); __lab.setArms('up'); __lab.tick(20); 0");
  await evaluate('('+setupPantyhoseProbe.toString()+')()');
  const bends = await evaluate(`(() => {
    const rows = [];
    for(const [flex,knee] of [[90,90],[20,125],[95,95]]) {
      const a = { flex, knee, abduct:5, turn:0, pitch:0, out:0, tilt:0, toes:0 };
      __lab.setLegPose({L:a,R:a,shift:[0,0],lift:0}); __lab.tick(10);
      const g = hoseProbe.layer(), gaps = [], skin = g.mesh.geometry.attributes.position.array;
      for(const [yaw,pitch] of [[0,0],[Math.PI,0],[Math.PI+.3,-.8]]) for(const under of ['skin','sport-briefs'])
        gaps.push(pantyhoseProbe.mask('pantyhose-01',under,yaw,pitch));
      let fold = 0;
      for(const {i} of g.folds) {
        const j=3*i, P=g.warp?g.bent:g.drawn;
        fold = Math.max(fold, Math.hypot(g.folded[j]-P[j],g.folded[j+1]-P[j+1],g.folded[j+2]-P[j+2]));
      }
      // The front and back can both be clear while a folded triangle reveals
      // the inner fabric from the side. Read the small visible overlap itself.
      const oblique=flex===95?pantyhoseProbe.mask('pantyhose-01','sport-briefs',.5,.1):null;
      rows.push({flex,knee,fold,finite:skin.every(Number.isFinite),largest:Math.max(...gaps.map(g=>g.largest)),overlap:Math.min(...gaps.map(g=>g.overlap)),oblique});
    }
    const sheet=hoseProbe.layer(), start=sheet.denier;
    const depth=d=>{
      sheet.setDenier(d);__lab.tick(2);
      return sheet.layerDepth.reduce((peak,h)=>Math.max(peak,h),0);
    };
    const thin=depth(3),thick=depth(120);
    if(!(Number.isFinite(thin)&&thick>thin))throw Error('Layer spacing did not respond to a denier change on the posed mesh. Check fitOver invalidation.');
    sheet.setDenier(start);__lab.tick(2);
    __lab.setLegPose(null);__lab.setArms('down');hoseProbe.pick('hoseChoices','sheer-stockings');hoseProbe.grab();
    return rows;
  })()`);
  console.log('posed cloth',bends,'cut controls',cut.lostControls,'settled',cut.fell,'min floor',cut.minFloor,'bend',cut.flex,'body',cut.inside,'self gap',cut.selfGap);
  for (const r of bends) {
    assert.ok(r.fold > .0001 && r.fold <= .00251 && r.finite, 'A compressed knee needs a bounded fold in the mesh. Check the longitudinal edge lengths.');
    assert.ok(r.overlap > 1000 && r.largest < 16, 'A bent garment crosses the inner layer. Project the suspended cloth over the drawn inner surface. '+JSON.stringify(r));
    if(r.oblique) assert.ok(r.oblique.overlap>500 && r.oblique.count===0, 'At 95° the side view reveals the inner layer. Spread opposing offsets before enforcing clearance. '+JSON.stringify(r.oblique));
  }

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
  console.log(JSON.stringify({ standard, full, optics, patterns, finishes, gloss, cells, runs, idle, bench, carried }));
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
  assert.ok(patterns.independent, 'The old and current knit shared one GPU program. Give the historical material a separate customProgramCacheKey.');
  assert.ok(patterns.belowPixels > 50000, 'Too little stocking over bare leg in the calf view');
  for(const id of PRINTS) assert.ok(patterns.stockings[id].changed > 500, `${id} must be visible on the knit. Check the motif and its tube coordinates.`);
  assert.ok(patterns.referenceError < 3, `Plain calf RGB differs from ${PLAIN_REFERENCE} by ${patterns.referenceError} / 255 per channel. Check the 20 D area and lighting calibration.`);
  assert.ok(patterns.feetPixels > 20000, 'Too little stocking over bare feet in the feet view');
  assert.ok(patterns.feetReferenceError < 3, `Plain foot RGB differs from ${PLAIN_REFERENCE} by ${patterns.feetReferenceError} / 255 per channel. Check the foot trim and lighting calibration.`);
  assert.ok(patterns.sheer < patterns.standard && patterns.standard < patterns.reinforced, 'The toe must darken progressively from sheer to standard to reinforced. Check the cap against the toe clefts.');
  assert.equal(patterns.footBack, 0, 'Changing toe finish must be reversible down to the pixel');
  assert.equal(finishes.error, 0, 'WebGL error during the new cut and finish comparisons');
  assert.deepEqual(finishes.coverage.map(q => q.d), [3, 20, 150], 'Pass the whole denier range from the slider into the knit');
  const [thin, regular, thick] = finishes.coverage.map(q => q.loss);
  assert.ok(thin < regular && regular < thick, '3 D, 20 D and 150 D must cover progressively more of the same calf');
  assert.ok(finishes.bands.every(n => n > 1000), 'Two cuff finishes look identical. Locate the welt from the cut edge, including on shortened stockings.');
  const [open, stirrup] = finishes.openings;
  assert.ok(open.finite && stirrup.finite && finishes.pixels > 20000, 'Check the ankle stocking tube coordinates after cutting an open toe and heel');
  assert.ok(open.exposed > .05 && stirrup.exposed > open.exposed + .05, 'The toe cut must reveal the toes and the stirrup must expose more of the foot. Check the drawn mesh.');
  const e = name => patterns.stockings[name].exposed;
  assert.ok(patterns.regionPixels > 50000, 'Too little stocking over bare leg in the thigh view');
  assert.ok(e('none') < .02, 'The plain knit veils the whole leg');
  assert.ok(e('small') > e('none') + .05 && e('medium') > e('small') + .05 && e('large') > e('medium') + .03,
    'Larger nets must show more bare skin through their holes: ' + JSON.stringify(patterns.stockings));
  for (const [p, r] of Object.entries(gloss)) assert.ok(r.pixels > 2000 && r.glossy > r.matte + 6, `${p}: more gloss must raise the highlight peak. ` + JSON.stringify(r));
  assert.ok(cells.thigh > 1.5 * cells.ankle, 'A net knitted as a tube has wider cells round the thigh than round the ankle. ' + JSON.stringify(cells));
  for (const [p, r] of Object.entries(runs)) assert.ok(r.opened && r.faces > 0 && r.drawn && r.changed > 50 && r.runnable && r.error === 0, `${p}: a run must open real triangles through the pattern. ` + JSON.stringify(r));
  for (const [p,r] of Object.entries(runs)) assert.ok(r.released>0 && r.retensioned, p+': unload the released wales, then restore yarn tension on undo.');
  for (const [p, r] of Object.entries(idle)) assert.ok(r.still === 0 && r.poked > 0, `${p}: an idle patterned stocking must not redraw every frame (and a change must redraw). ` + JSON.stringify(r));
  assert.ok(carried.net === 1 && carried.tube, 'A rebuilt figure must keep the chosen pattern');
  assert.ok(cut.lost.slice(0, 7).every(n => n === 0) && cut.lost[7] > 20 && cut.centreGone === 1, 'A patch of knit ringed by openings must come away with the opening that closes the ring, not before. ' + JSON.stringify(cut.lost));
  assert.ok(cut.lost[7] < .05 * cut.vertices && cut.endsGone === 0 && cut.dropped > 0, 'Only the patch comes away (its triangles are no longer drawn); the welt and the foot stay on. ' + JSON.stringify(cut));
  assert.ok(cut.back === 0 && cut.maskBack === 0, 'Taking back the opening that freed a patch brings the patch back, to the texel. ' + JSON.stringify({ back: cut.back, maskBack: cut.maskBack }));
  assert.ok(cut.lostControls>0 && !cut.stillHeld && cut.fell && cut.restored, 'A loose patch must leave the cloth constraints, fall, then disappear and restore its springs on undo. '+JSON.stringify(cut));
  assert.ok(cut.minFloor>=0 && cut.flex>.0002, 'The fallen piece should flex without crossing the floor.');
  assert.ok(cut.inside[0]>10 && cut.inside[1]===0, 'Freed knit must leave the leg on recontact. Check the moving collision patch and its normals.');
  assert.ok(cut.selfGap>.0005, 'Separated folds intersect. Project non-neighbour particles out of the opposing face.');
  assert.ok(cut.round.cut === 90 && cut.round.endsGone === 0 && cut.round.lost < .05 * cut.vertices, 'Openings all the way round a leg leave both parts on: each still goes round the leg. ' + JSON.stringify(cut.round));
  assert.ok(cut.heavy.rx < cut.fine.rx && cut.heavy.top < .5 * cut.fine.top && cut.heavy.reach > 1.3 * cut.fine.reach && cut.heavy.density > 10 * cut.fine.density,
    'An 80 D knit must open smaller, run less far, take a longer pull and read denser than a 5 D one. ' + JSON.stringify({ fine: cut.fine, heavy: cut.heavy }));
  // The high waistband overlaps skin rewritten by the upper-body pass.
  // Compare the two *drawn* buffers after settling, including the abdominal warp.
  const waists = await evaluate(`(async()=>{
    const f=await import('./src/app/figure.js'), l=__lab, P=hoseProbe;
    f.useStyle(await f.loadStyle('mature'));
    P.pick('hoseChoices','hose-high'); P.pick('hosePattern','diamond'); P.pick('hoseWeights','60');
    return ['sit','kneel','lie'].map(pose=>{
      f.setSupport(pose); f.rebuildIfQueued(); l.tick(36);
      const H=f.H, g=P.layer(), A=g.mesh.geometry.attributes, B=l.body.children.find(m=>m.geometry?.attributes.aMask).geometry.attributes;
      const cloth=A.position.array, skin=B.position.array, N=B.normal.array;
      let count=0, min=Infinity;
      for(let r=0;r<g.src.length;r++){
        const v=g.fineSeed[g.src[r]];
        if(A.aHoseRest.getW(r)>.035 || A.aHoseRest.getZ(r)<.06 || !H.wide3.mask[v] || !g.cuffPressure.own[v])continue;
        const j=3*H.v3r.list[H.v3r.start[v]], o=3*r;
        const gap=(cloth[o]-skin[j])*N[j]+(cloth[o+1]-skin[j+1])*N[j+1]+(cloth[o+2]-skin[j+2])*N[j+2];
        min=Math.min(min,1000*gap); count++;
      }
      return {pose:H.support,count,minMm:min};
    });
  })()`);
  console.log('mature high waistband',waists);
  assert.deepEqual(waists.map(w=>w.pose), ['sit','kneel','lie']);
  for(const w of waists) assert.ok(w.count>20 && w.minMm>0, 'High waistband crosses the abdomen. Preserve elastic pressure when writeSkin refreshes overlapping vertices. '+JSON.stringify(w));
  assert.deepEqual(consoleErrors, [], 'Console errors (shader compile failures report here)');
  console.log('ok');
} finally {
  browser.kill(); await exited; await rm(profile, { recursive: true, force: true, maxRetries: 3 });
}
