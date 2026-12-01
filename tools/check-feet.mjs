// The feet against the running preview: node tools/check-feet.mjs [preview URL]
// The feet framing and its views (front, side, heel, toes, sole) and the backs of the knees (lower framing):
// on every body style and at both ends of the leg length slider, each view keeps its part of the body in the
// frame and in sight (the first surface on the line of sight is that part), and the framings and angles come
// back as they were. The sole view looks up from under the floor at drawn skin (not the floor, not backdrop).
// In the sole view the pull tears the sole of the stockings and of the pantyhose (skin shows in the hole) and a
// light pull does not; the other tools turn the view there. The toe slider: from sheer to dense, the toes show
// less and less skin, and the calf view does not change at all.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';

// --no-lengths: without the leg length slider's ends (see package.json: the S-shaped stance is run so)
const url = process.argv[2] || 'http://localhost:5178/';
const profile = await mkdtemp(path.join(tmpdir(), 'corpus-feet-'));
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
  const mouse = (type, p) => call('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
  await call('Runtime.enable');
  await call('Emulation.setDeviceMetricsOverride', { width: 1100, height: 800, deviceScaleFactor: 1, mobile: false });
  await call('Page.navigate', { url });
  for (const end = Date.now() + 45000; !await evaluate('Boolean(window.__lab) && document.getElementById("loading").hidden');) { assert.ok(Date.now() < end, 'Model failed to load'); await pause(100); }

  await evaluate(`window.feet = (() => {
    const l = __lab, T = l.THREE, canvas = document.querySelector('#scene'), click = s => document.querySelector(s).click();
    const gl = l.renderer.getContext();
    const pixel = w => { const v = new T.Vector3(...w).project(l.camera), r = canvas.getBoundingClientRect(); return { x: Math.round(r.x + (1 + v.x) * r.width / 2), y: Math.round(r.y + (1 - v.y) * r.height / 2), ndc: [v.x, v.y] }; };
    // body points (rest, level 0) in the world
    const world = p => l.body.localToWorld(new T.Vector3(...p)).toArray();
    const H = () => l.humanData, P = () => H().base0;
    // chosen on the natural stance (the same skin in either stance), placed as drawn
    const N = () => H().natural ?? H();
    const extreme = (test, score, natural = false) => { let best = null, s = -Infinity; const p = N().base0, q = natural ? p : P(); for (let i = 0; i < p.length; i += 3) if (test(p[i], p[i + 1], p[i + 2]) && score(p[i], p[i + 1], p[i + 2]) > s) { s = score(p[i], p[i + 1], p[i + 2]); best = [q[i], q[i + 1], q[i + 2]]; } return best; };
    // the body parts each view must show: points on the skin (rest, body frame)
    const parts = view => {
      const L = N().landmarks, f = H().floorY, ankle = L.leftAnkle.position[1], knee = L.leftKnee.position[1], drawn = H().landmarks;
      const toe = (s, natural) => extreme((x, y) => s * x > 0 && y < f + .03, (x, y, z) => z, natural), heel = s => extreme((x, y) => s * x > 0 && y < ankle, (x, y, z) => -z);
      const instep = s => extreme((x, y) => s * x > 0 && Math.abs(y - ankle) < .01, (x, y, z) => z), under = s => extreme((x, y, z) => s * x > 0 && y < ankle && z < L.leftAnkle.position[2], (x, y) => -y);
      const hollow = s => extreme((x, y) => s * x > .03 && Math.abs(y - knee) < .01, (x, y, z) => -z);
      // (in the S-shaped stance the free foot stands on its toes: the outermost point of the toes, not of the ball)
      return { feet: [instep(1), instep(-1), toe(1), toe(-1)], 'feet-side': [toe(1), heel(1)], heel: [heel(1), heel(-1)],
        toes: [toe(1), extreme((x, y, z) => x > 0 && y < f + .03 && (!H().natural || z > toe(1, true)[2] - .045), x => x)], sole: [drawn.leftSole.position, drawn.rightSole.position, toe(1), toe(-1), under(1), under(-1)], knee: [hollow(1), hollow(-1)] }[view];
    };
    // in the frame, and the first surface on its line of sight within 2.5 cm of it
    const seen = view => parts(view).map(p => {
      const w = world(p), q = pixel(w), hit = l.pickAt(q.x, q.y), d = l.camera.position.distanceTo(new T.Vector3(...w));
      return { inFrame: Math.abs(q.ndc[0]) < .97 && Math.abs(q.ndc[1]) < .97, sight: hit ? +(hit.d - d).toFixed(4) : null, x: q.x, y: q.y };
    });
    const grab = () => { l.tick(120, 1 / 120); const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight, p = new Uint8Array(4 * w * h); gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, p); return { p, w, h }; };
    const at = (img, x, y) => { const r = canvas.getBoundingClientRect(), px = Math.round((x - r.x) * img.w / r.width), py = img.h - 1 - Math.round((y - r.y) * img.h / r.height), i = 4 * (py * img.w + px); return [img.p[i], img.p[i + 1], img.p[i + 2]]; };
    const pick = (group, v) => click('#' + group + ' [data-v="' + v + '"]');
    const layer = () => [...l.legwear.values()].find(g => g.hose && g.mesh.visible);
    const tears = () => [...l.legwear.values()].reduce((n, g) => n + g.tears, 0);
    const toe = v => { hoseToe.value = v; hoseToe.oninput(); };
    // The reinforced toe against the toes of the body it is worn on now (hosiery-material.js, human.js toeRoot):
    // along its edge where the edge faces the camera (on the top of the toes, or under them), how far behind the
    // root of the toes it reaches (metres; negative: in front of it, onto the toes), and whether each toe tip is
    // inside it.
    const toeLine = async (under) => {
      const { footFrame, footToes, toeRoot, restOf } = await import(new URL('src/human.js', location.href)), drawn = H(), h = restOf(drawn), L = h.landmarks, g = layer();
      const G = g.mesh.geometry, F = G.attributes.aFoot, D = G.attributes.position, N = G.attributes.normal, n = new T.Vector3(), q = new T.Vector3();
      // the toes are found in the natural stance (both feet on the floor); each drawn fabric vertex is carried there
      // by as much as the skin under it moves between the stances (zero in the natural stance)
      const near = i => { const s = 3 * g.fineSeed[g.src[i]]; return [0, 1, 2].map(c => h.base3[s + c] - drawn.base3[s + c]); };
      const P = { getX: i => D.getX(i) + near(i)[0], getY: i => D.getY(i) + near(i)[1], getZ: i => D.getZ(i) + near(i)[2] };
      const ankle = Math.max(L.leftAnkle.position[1], L.rightAnkle.position[1]), out = { behind: -1, ahead: 1, edge: 0, tips: [] };
      [1, -1].forEach((side, fi) => {
        const f = footFrame(h.base3, h.floorY, ankle, side), toes = footToes(h.base3, h.floorY, f, side), [ox, oz] = f.origin, [ax, az] = f.axis;
        if (!toes) { out.tips.push(null); return; }
        const frame = (x, z) => [(x - ox) * ax + (z - oz) * az, side * ((x - ox) * az - (z - oz) * ax)];
        for (let i = 0; i < F.count; i++) {
          if (side * P.getX(i) <= 0 || Math.abs(F.getX(i)) > .0012) continue;
          // the top of the toes or the underside (the knit's own normal, as hosiery-material.js tells them apart)
          if (under ? N.getY(i) > -.5 : N.getY(i) < .5) continue;
          q.fromBufferAttribute(D, i); g.mesh.localToWorld(q); n.fromBufferAttribute(N, i).transformDirection(g.mesh.matrixWorld);
          if (n.dot(l.camera.position.clone().sub(q)) <= 0) continue;
          const [along, lat] = frame(P.getX(i), P.getZ(i)), d = toeRoot(toes, lat, under) - along;
          out.behind = Math.max(out.behind, d); out.ahead = Math.min(out.ahead, d); out.edge++;
        }
        for (const tip of toes.tips) {
          let best = Infinity, at = -1;
          for (let i = 0; i < F.count; i++) { if (side * P.getX(i) <= 0 || P.getY(i) > h.floorY + .05) continue; const [a, b] = frame(P.getX(i), P.getZ(i)), d = (a - tip.along) ** 2 + (b - tip.lat) ** 2; if (d < best) { best = d; at = i; } }
          out.tips.push(at >= 0 && F.getX(at) < 0);
        }
      });
      out.behind = +(out.behind * 1000).toFixed(1); out.ahead = +(out.ahead * 1000).toFixed(1); // millimetres
      return out;
    };
    return { l, T, click, pixel, world, parts, seen, grab, at, pick, layer, tears, toe, extreme, H, toeLine };
  })(); 0`);
  const views = [['feet', 'front'], ['feet', 'side'], ['feet', 'heel'], ['feet', 'toes'], ['feet', 'sole'], ['lower', 'knee']];
  const AIM = { front: 'feet', side: 'feet-side', heel: 'heel', toes: 'toes', sole: 'sole', knee: 'knee' };
  const framing = async () => {
    const out = {};
    for (const [frame, view] of views) {
      await evaluate(`feet.click('[data-frame=${frame}]'); feet.click('[data-view=${view}]'); __lab.tick(20, 1 / 120); 0`);
      out[view] = await evaluate(`(async () => ({ seen: feet.seen('${AIM[view]}'), camera: __lab.camera.position.toArray(), up: __lab.camera.getWorldDirection(new feet.T.Vector3()).y, floor: feet.H().floorY,
        toeLine: ${view === 'front' || view === 'sole' ? `await feet.toeLine(${view === 'sole'})` : 'null'} }))()`);
    }
    return out;
  };
  const report = { views: {} };
  await evaluate(`document.querySelector('#closePanel').click(); 0`);
  const styleLoaded = async id => { for (const end = Date.now() + 30000; await evaluate(`document.getElementById('styleStatus').hidden === false || __lab.humanData.styleId !== '${id}'`);) { assert.ok(Date.now() < end, 'Body style did not load'); await pause(100); } };
  for (const style of ['standard', 'full', 'mature']) {
    await evaluate(`feet.pick('bodyStyles', '${style}'); 0`); await styleLoaded(style);
    for (const length of style === 'standard' && !process.argv.includes('--no-lengths') ? [0, -1, 1] : [0]) {
      await evaluate(`__lab.setLegs({ length: ${length} }); __lab.tick(4, 1 / 120); 0`);
      report.views[style + (length ? (length > 0 ? '-long' : '-short') : '')] = await framing();
    }
    await evaluate(`__lab.setLegs({ length: 0 }); 0`);
  }
  // The sole view: drawn skin under the soles (stockings off), then back to the body's own framings.
  report.sole = await evaluate(`(() => {
    feet.pick('hoseChoices', 'none'); feet.click('[data-frame=feet]'); feet.click('[data-view=sole]');
    const img = feet.grab(), pts = feet.seen('sole').slice(0, 2).map(q => feet.at(img, q.x, q.y));
    feet.pick('hoseChoices', 'sheer-stockings');
    const angles = document.querySelector('#angles').textContent;
    feet.click('[data-view=front]'); __lab.tick(4, 1 / 120); const front = __lab.camera.position.y > feet.H().floorY;
    feet.click('[data-frame=full]'); feet.click('[data-view=front]'); __lab.tick(4, 1 / 120);
    const c = __lab.camera, back = { above: c.position.y > feet.H().floorY + .3, level: Math.abs(c.getWorldDirection(new feet.T.Vector3()).y) < .2, angles: document.querySelector('#angles').textContent };
    return { soleRGB: pts, angles, front, back };
  })()`);
  // Pulls on the soles.
  report.pulls = {};
  for (const hose of ['sheer-stockings', 'pantyhose-01']) {
    await evaluate(`feet.pick('hoseChoices', '${hose}'); feet.click('#toolPinch'); feet.click('[data-frame=feet]'); feet.click('[data-view=sole]'); __lab.tick(30, 1 / 120); 0`);
    // the ball of the left foot
    const p = await evaluate(`(() => { const f = feet.H().floorY, tip = feet.extreme((x, y) => x > 0 && y < f + .03, (x, y, z) => z, true)[2];
      const ball = feet.extreme((x, y, z) => x > 0 && y < f + .02 && z > tip - .075 && z < tip - .045, (x, y) => -y), q = feet.pixel(feet.world(ball)); return { ...q, hit: __lab.pickAt(q.x, q.y) }; })()`);
    const r = { picked: p.hit?.kind === "legwear" && p.hit.layer === hose, at: p };
    await mouse('mousePressed', p); await evaluate('__lab.tick(4, 1 / 120); 0');
    for (let i = 1; i <= 10; i++) { await mouse('mouseMoved', { x: p.x - 4 * i, y: p.y + i }); await evaluate('__lab.tick(4, 1 / 120); 0'); }
    r.held = await evaluate('__lab.dragKind');
    await evaluate('__lab.tick(30, 1 / 120); 0'); r.light = await evaluate('feet.tears()');
    await mouse('mouseReleased', { x: p.x - 40, y: p.y + 10 }); await evaluate('__lab.tick(240, 1 / 120); 0');
    await mouse('mousePressed', p); await evaluate('__lab.tick(4, 1 / 120); 0');
    for (let i = 1; i <= 36; i++) { await mouse('mouseMoved', { x: p.x - 16 * i, y: p.y + 3 * i }); await evaluate('__lab.tick(4, 1 / 120); 0'); }
    await evaluate('__lab.tick(60, 1 / 120); 0'); r.hard = await evaluate('feet.tears()');
    await mouse('mouseReleased', { x: p.x - 576, y: p.y + 108 }); await evaluate('__lab.tick(300, 1 / 120); 0');
    // skin through the hole: the first thing on the line of sight at the run's centre (the run is placed in the
    // knit's own rest coordinates, aKnitRest: its centre is drawn where the vertex nearest it in them is drawn)
    r.hole = await evaluate(`(() => { const g = feet.layer(), run = g.runs.items[0]; if (!run) return null; const G = g.mesh.geometry, K = G.attributes.aKnitRest, v = new feet.T.Vector3();
      let best = Infinity, at = 0; for (let i = 0; i < K.count; i++) { const d = v.fromBufferAttribute(K, i).distanceToSquared(run.c); if (d < best) { best = d; at = i; } }
      const w = g.mesh.localToWorld(v.fromBufferAttribute(G.attributes.position, at)), q = feet.pixel(w.toArray()); return __lab.pickAt(q.x, q.y)?.kind; })()`);
    r.wale = await evaluate(`(() => { const run = feet.layer().runs.items[0]; return run ? +Math.abs(run.s.z).toFixed(3) : null; })()`);
    // the hand tools turn the view on the sole
    r.tools = {};
    for (const tool of ['Hold', 'Squeeze', 'Push']) {
      await evaluate(`feet.click('#tool${tool}'); 0`);
      const q = { x: p.x + 30, y: p.y + 20 };
      await mouse('mousePressed', q); await mouse('mouseMoved', { x: q.x + 10, y: q.y }); r.tools[tool] = await evaluate('__lab.dragKind'); await mouse('mouseReleased', { x: q.x + 10, y: q.y });
    }
    await evaluate(`feet.pick('hoseChoices', '${hose}'); 0`); // dressed again
    report.pulls[hose] = r;
  }
  // The toe slider: the toes (bare skin under them) from the toes view; the calves untouched.
  report.toe = await evaluate(`(() => {
    feet.pick('hoseChoices', 'sheer-stockings'); feet.pick('hosePattern', 'none'); feet.click('[data-frame=feet]'); feet.click('[data-view=toes]');
    feet.pick('hoseChoices', 'none'); const bare = feet.grab(); feet.pick('hoseChoices', 'sheer-stockings');
    const out = {};
    for (const v of [0, .5, 1]) {
      feet.toe(v); const img = feet.grab(); let sum = 0, n = 0;
      // how much of the bare skin's light comes through
      const luma = (p, i) => .2126 * p[i] + .7152 * p[i + 1] + .0722 * p[i + 2];
      for (let i = 0; i < bare.p.length; i += 4) if (bare.p[i] > bare.p[i + 2] + 18) { n++; sum += Math.min(1, luma(img.p, i) / Math.max(luma(bare.p, i), 1)); }
      out[v] = +(sum / n).toFixed(4); out.pixels = n;
    }
    // the calves, from the front at 0.75 m (tools/check-hosiery.mjs)
    feet.click('[data-frame=lower]'); feet.click('[data-view=front]');
    const L = feet.H().landmarks, c = __lab.camera, t = [0, L.leftKnee.position[1] - .2, .03]; c.position.set(t[0], t[1], t[2] + .75); c.lookAt(...t); c.updateMatrixWorld();
    feet.toe(0); const a = feet.grab(); feet.toe(1); const b = feet.grab(); feet.toe(.5); const m = feet.grab();
    let d1 = 0, d2 = 0; for (let i = 0; i < a.p.length; i++) { if (a.p[i] !== b.p[i]) d1++; if (a.p[i] !== m.p[i]) d2++; }
    out.calfDiffer = d1 + d2;
    return out;
  })()`);
  report.bench = await evaluate(`(() => { feet.click('[data-frame=full]'); feet.click('[data-view=front]'); __lab.tick(4, 1 / 120); __lab.bench(5); const home = +__lab.bench(30).toFixed(2);
    feet.click('[data-frame=feet]'); feet.click('[data-view=sole]'); __lab.tick(4, 1 / 120); __lab.bench(5); const sole = +__lab.bench(30).toFixed(2); return { home, sole }; })()`);
  console.log(JSON.stringify(report));

  for (const [name, list] of Object.entries(report.views)) for (const [view, r] of Object.entries(list)) {
    for (const [k, q] of r.seen.entries()) {
      assert.ok(q.inFrame, `${name} / ${view}: point ${k} of the part must be in the frame. ` + JSON.stringify(r));
      assert.ok(q.sight !== null && Math.abs(q.sight) < .025, `${name} / ${view}: point ${k} must be the first surface on its line of sight. ` + JSON.stringify(r));
    }
    if (view === 'sole') assert.ok(r.camera[1] < r.floor && r.up > .7, `${name}: the sole view looks up from under the floor. ` + JSON.stringify(r));
    // the reinforced toe covers the toes and ends at their root: over them a few millimetres behind the clefts, under them at the crease
    if (r.toeLine) {
      const t = r.toeLine;
      assert.ok(t.edge > 20, `${name} / ${view}: the edge of the reinforced toe must be in sight. ` + JSON.stringify(t));
      assert.ok(t.behind <= 12, `${name} / ${view}: the reinforced toe reaches ${t.behind} mm past the root of the toes (at most 12). ` + JSON.stringify(t));
      assert.ok(t.ahead >= -5, `${name} / ${view}: the reinforced toe stops ${-t.ahead} mm short of the root of the toes, on the toes (at most 5). ` + JSON.stringify(t));
      assert.ok(t.tips.length === 10 && t.tips.every(Boolean), `${name} / ${view}: all ten toes must be inside the reinforced toe. ` + JSON.stringify(t));
    }
  }
  for (const rgb of report.sole.soleRGB) assert.ok(rgb[0] > rgb[2] + 15, 'The sole view must show skin at the soles (not the floor or the backdrop): ' + JSON.stringify(report.sole));
  assert.equal(report.sole.angles, '正面侧面后跟脚趾脚底', 'The feet framing has its own angles');
  assert.ok(report.sole.front, 'Front in the feet framing looks at the feet from above the floor');
  assert.ok(report.sole.back.above && report.sole.back.level && report.sole.back.angles === '正面侧面背面近景', 'The full framing and its angles come back: ' + JSON.stringify(report.sole.back));
  for (const [hose, r] of Object.entries(report.pulls)) {
    assert.ok(r.picked && r.held === 'legwear', `${hose}: the pull takes hold of the sole from below. ` + JSON.stringify(r));
    assert.equal(r.light, 0, `${hose}: a light pull on the sole must not tear it`);
    assert.ok(r.hard >= 1, `${hose}: a hard pull must tear the sole. ` + JSON.stringify(r));
    assert.equal(r.hole, 'skin', `${hose}: skin must show in the hole`);
    assert.ok(r.wale > .9, `${hose}: the run follows the wale along the foot. ` + JSON.stringify(r));
    for (const [tool, kind] of Object.entries(r.tools)) assert.equal(kind, 'view', `${hose}: ${tool} on the sole turns the view`);
  }
  const t = report.toe;
  assert.ok(t.pixels > 20000 && t[0] > t[.5] + .03 && t[.5] > t[1] + .03, 'The toe slider must show less skin from sheer to dense: ' + JSON.stringify(t));
  assert.equal(t.calfDiffer, 0, 'The toe slider must not change the calf view');
  assert.deepEqual(consoleErrors, [], 'Console errors (shader compile failures report here)');
  console.log('ok');
} finally {
  browser.kill(); await exited; await rm(profile, { recursive: true, force: true, maxRetries: 3 });
}
