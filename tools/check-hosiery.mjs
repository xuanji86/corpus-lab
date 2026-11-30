// Hosiery optics against the running preview: node tools/check-hosiery.mjs [preview URL]
// The knit's thinning must come from measured stretch (not a constant), and the
// sheer layer must read denser toward the silhouette than where it faces the camera.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';

const url = process.argv[2] || 'http://localhost:5178/';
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
  const pending = new Map(); let seq = 0;
  socket.addEventListener('message', ({ data }) => { const r = JSON.parse(data); pending.get(r.id)?.(r); pending.delete(r.id); });
  const call = async (method, params = {}) => { const id = ++seq, p = new Promise(r => pending.set(id, r)); socket.send(JSON.stringify({ id, method, params })); const r = await p; if (r.error) throw Error(r.error.message); return r.result; };
  const evaluate = async expression => { const r = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text); return r.result.value; };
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
  await evaluate(`document.querySelector('#bodyStyles [data-v="full"]').click(); 0`);
  for (const end = Date.now() + 30000; await evaluate(`document.getElementById('styleStatus').hidden === false || __lab.humanData.styleId !== 'full'`);) { assert.ok(Date.now() < end, 'Body style did not load'); await pause(100); }
  await evaluate('__lab.tick(4, 1 / 120); 0');
  const full = await evaluate(stretch);
  console.log(JSON.stringify({ standard, full, optics }));
  assert.ok(standard.finite && full.finite, 'Area stretch must be finite on every vertex');
  assert.ok(Math.abs(standard.median - 1) < .06, 'On the figure the garment was modelled for, the knit sits near its modelled stretch');
  assert.ok(full.median > standard.median + .01, 'A fuller figure must stretch (and thin) the knit: the stretch is measured, not constant');
  assert.equal(optics.error, 0, 'WebGL error during readback');
  assert.ok(optics.leg >= 20, 'No bare leg found on the sampled row');
  assert.ok(optics.centre > .03, 'The stocking must still veil the leg where it faces the camera');
  assert.ok(optics.edge > optics.centre + .08, 'A sheer knit must darken toward the silhouette, where the line of sight crosses more yarn');
  console.log('ok');
} finally {
  browser.kill(); await exited; await rm(profile, { recursive: true, force: true, maxRetries: 3 });
}
