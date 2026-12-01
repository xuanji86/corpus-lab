// ?bench: times a still frame and a moving frame under each drawing setting and shows the table, to find what a
// slow device is slow at. Each frame is finished on the GPU (readPixels) before the clock is read, so a frame's time
// is its computing (physics and drawn buffers), its draw calls and the GPU's own work, one after the other.
import { Vector2 } from 'three';
import { renderer, composer, setQuality } from './stage.js';
import * as figure from './figure.js';
import { update, perf, pace } from './loop.js';

const SETTINGS = [
  ['默认', {}], ['像素比 1.25', { ratio: 1.25 }], ['像素比 1', { ratio: 1 }], ['无抗锯齿', { msaa: false }], ['无遮蔽', { ao: false }],
  ['三项全降', { ratio: 1.25, msaa: false, ao: false }],
];
const STILL = 10, MOVING = 36;
const gl = renderer.getContext(), pixel = new Uint8Array(4);
const finish = () => gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
const pause = ms => new Promise(done => setTimeout(done, ms));
const out = document.body.appendChild(document.createElement('pre'));
out.style.cssText = 'position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);z-index:9;margin:0;font:12px/1.5 ui-monospace,monospace;color:#fff;background:#000c;padding:10px 12px;border-radius:6px';
out.textContent = '测量中…';

// loaded: no new request for a second and a half
for (let seen = -1, quiet = 0; quiet < 3; await pause(500)) {
  const n = performance.getEntriesByType('resource').length;
  quiet = n === seen && document.readyState === 'complete' ? quiet + 1 : 0; seen = n;
}
// the display's own rate (30 Hz in a phone's low power mode)
const ticks = [], tick = () => { ticks.push(performance.now()); if (ticks.length < 40) requestAnimationFrame(tick); };
requestAnimationFrame(tick); await pause(1000);
const hz = ticks.length > 2 ? 1000 * (ticks.length - 1) / (ticks.at(-1) - ticks[0]) : 0;

const rows = [];
pace.hold = true;
for (const [name, setting] of SETTINGS) {
  setQuality(setting);
  for (let i = 0; i < 3; i++) { composer.render(); finish(); }
  let t = performance.now();
  for (let i = 0; i < STILL; i++) { composer.render(); finish(); }
  const still = (performance.now() - t) / STILL;
  let compute = 0, draw = 0, gpu = 0;
  perf.sim = perf.fine = 0;
  for (let i = 0; i < MOVING; i++) {
    if (i % 18 === 0) figure.bounce();
    t = performance.now(); update(1 / 60);
    const a = performance.now(); composer.render(); figure.markUploaded();
    const b = performance.now(); finish();
    compute += a - t; draw += b - a; gpu += performance.now() - b;
  }
  // perf's two parts are running averages started from zero
  const whole = 1 - .9 ** MOVING;
  rows.push({ name, still, compute: compute / MOVING, physics: perf.sim / whole, mesh: perf.fine / whole, draw: draw / MOVING, gpu: gpu / MOVING });
  await pause(50);
}
setQuality(); pace.hold = false;
const size = renderer.getDrawingBufferSize(new Vector2());
const n = (v, w = 6) => v.toFixed(1).padStart(w);
out.textContent = [`${size.x}×${size.y} · 屏幕 ${hz.toFixed(0)} Hz · 毫秒/帧`, '静止   运动 = 物理 + 网格 + 绘制 + GPU',
  ...rows.map(r => `${n(r.still, 5)} ${n(r.compute + r.draw + r.gpu)}   ${n(r.physics, 4)}   ${n(r.mesh, 4)}   ${n(r.draw, 4)}  ${n(r.gpu, 4)}  ${r.name}`)].join('\n');
window.__bench = { size: [size.x, size.y], hz, rows };
if (location.hostname === 'localhost') fetch('/__bench', { method: 'POST', body: JSON.stringify(window.__bench) }).catch(() => {});
