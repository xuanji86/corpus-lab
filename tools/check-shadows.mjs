// Start the preview with node serve.mjs, then run node tools/check-shadows.mjs [preview URL].
import assert from 'node:assert/strict';
import { AWAKE } from './chrome.mjs';
import { execFile } from 'node:child_process';
import http from 'node:http';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

// Runs in a 960 × 720 iframe containing the actual application, using its own renderer and geometry.
async function measure() {
  const view = document.querySelector('iframe').contentWindow;
  while (!view.__lab) await new Promise(resolve => setTimeout(resolve, 50));
  const lab = view.__lab, gl = lab.renderer.getContext(), ao = lab.gtao;
  view.document.querySelector('#closePanel').click();
  while (gl.drawingBufferWidth !== 960) await new Promise(resolve => setTimeout(resolve, 30));
  if (!ao.enabled) throw new Error('Ambient occlusion must be enabled when the scene loads');
  view.document.querySelector('[data-frame="upper"]')?.click();
  const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
  function capture() {
    lab.tick(0);
    const rgba = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
    return rgba;
  }
  function compareAO() {
    ao.enabled = false; const plain = capture();
    ao.enabled = true; return [plain, capture()];
  }
  const luma = (p, i) => (54 * p[i] + 183 * p[i + 1] + 19 * p[i + 2]) / 256;
  const skin = (p, i) => p[i] > p[i + 1] + 15 && p[i + 1] > p[i + 2] + 5;

  // Positive control: skin next to the teal fabric in the worn, close-up view.
  view.document.querySelector('[data-view="detail"]').click();
  const [front, frontAO] = compareAO();
  let contactPixels = 0, contactDarkened = 0;
  for (let y = 120; y < 645; y++) for (let x = 190; x < 680; x++) {
    const i = (y * w + x) * 4;
    if (!skin(front, i)) continue;
    const nearFabric = [i-24, i+24, i-24*w, i+24*w].some(j => front[j + 1] > front[j] + 5 && front[j + 2] > front[j] + 5);
    if (!nearFabric) continue;
    contactPixels++;
    if (luma(front, i) - luma(frontAO, i) > 4) contactDarkened++;
  }

  view.document.querySelector('#scene').dispatchEvent(new view.KeyboardEvent('keydown', { key: '0', bubbles: true }));
  lab.motion.yaw = lab.motion.yawT = 2.6;
  lab.camera.fov = 25; lab.camera.updateProjectionMatrix();
  lab.bra.release(); lab.tick(70, 1 / 30);
  const [plain, shaded] = compareAO();
  ao.output = ao.constructor.OUTPUT.Depth; const depth = capture();
  const loss = i => luma(plain, i) - luma(shaded, i);
  let pixels = 0, dark = 0, discontinuities = 0;
  for (let y = Math.round(.14 * h); y < Math.round(.9 * h); y++) {
    for (let x = Math.round(.26 * w); x < Math.round(.83 * w); x++) {
      const i = (y * w + x) * 4;
      if (!skin(plain, i)) continue;
      pixels++;
      const delta = loss(i);
      if (delta > 24) dark++;
      if ([i + 4, i + w * 4].some(j => skin(plain, j) && Math.abs(luma(plain, j) - luma(plain, i)) < 6 && Math.abs(loss(j) - delta) > 16)) discontinuities++;
    }
  }
  // In this view these four rays pass through empty sky well above the floor.
  const skyDepth = [.1, .25, .75, .9].map(x => depth[4 * (Math.floor(.86 * h) * w + Math.floor(x * w))]);
  return { width: w, height: h, pixels, dark, discontinuities, contactPixels, contactDarkened, skyDepth, webglError: gl.getError() };
}

const preview = new URL(process.argv[2] || 'http://localhost:5178/');
assert.equal(preview.protocol, 'http:', 'Pass the local HTTP preview URL');
const chrome = process.env.CHROME_PATH || (process.platform === 'darwin'
  ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'google-chrome');
// A same-origin iframe can test a running preview or an archived baseline without changing either.
const server = http.createServer((req, res) => {
  if (req.url === '/__shadow-test') {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end('<!doctype html><style>*{margin:0}iframe{width:960px;height:720px;border:0}</style><iframe src="' +
      encodeURI(preview.pathname) + '"></iframe><output id="result"></output><script>(' + measure.toString() +
      ')().then(r=>result.textContent=JSON.stringify(r),e=>result.textContent=JSON.stringify({error:String(e)}))</script>');
  } else {
    http.get({ hostname: preview.hostname, port: preview.port, path: req.url }, upstream => {
      res.writeHead(upstream.statusCode, upstream.headers); upstream.pipe(res);
    })
      .on('error', e => { res.writeHead(502); res.end(e.message); });
  }
});
server.listen(0, '127.0.0.1'); await once(server, 'listening');
const profile = await mkdtemp(path.join(tmpdir(), 'corpus-shadow-'));
try {
  const { stdout } = await promisify(execFile)(chrome, ['--headless', ...AWAKE, '--no-first-run', '--force-device-scale-factor=1',
    '--dump-dom', '--virtual-time-budget=15000', '--user-data-dir=' + profile,
    'http://127.0.0.1:' + server.address().port + '/__shadow-test'], { timeout: 60000 });
  const text = stdout.match(/<output id="result">([^<]*)<\/output>/)?.[1];
  assert.ok(text, 'Chrome did not finish the GPU probe: check the preview URL and WebGL support');
  const r = JSON.parse(text);
  assert.ok(!r.error, r.error);
  console.log(JSON.stringify(r));
  assert.equal(r.webglError, 0, 'WebGL error during framebuffer readback');
  assert.ok(r.contactPixels > 5000 && r.contactDarkened > 100, 'Expected ambient occlusion on skin beside the fitted garment');
  assert.ok(r.pixels > 100000, 'The rear view does not contain enough visible skin');
  assert.ok(r.skyDepth.every(v => v <= 2), 'Empty sky should have far-plane depth: keep the photographic backdrop out of the AO geometry pass');
  assert.ok(r.dark < r.pixels * .01, 'A broad dark patch appeared on the back with AO enabled');
  assert.ok(r.discontinuities < r.pixels * .0005, 'AO introduced sharp pixel steps on otherwise smooth skin');
  console.log('ok');
} finally {
  server.closeAllConnections(); server.close(); await rm(profile, { recursive: true, force: true, maxRetries: 3 });
}
