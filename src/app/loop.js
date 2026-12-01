// The fixed-step update and the animation frame: queued rebuilds, physics steps, drawn-buffer updates, render.
import { Vector2 } from 'three';
import { renderer, isDirty, render, notify } from './stage.js';
import * as figure from './figure.js';
import * as view from './view.js';
import * as input from './input.js';
import { soundFrame } from './sound.js';

// Smoothed milliseconds: the physics steps, the drawn buffers' update, the draw calls (the GPU's own time is not in
// it), and the time from one drawn frame to the next. ?perf shows them on the page.
export const perf = { sim: 0, fine: 0, draw: 0, frame: 0 };
const STEP = 1 / 120;
let last = 0, accumulator = 0, drawn = false, shown = 0;
const readout = new URLSearchParams(location.search).has('perf') ? document.body.appendChild(Object.assign(document.createElement('output'), { size: new Vector2() })) : null;
if (readout) readout.style.cssText = 'position:fixed;left:12px;bottom:52px;z-index:5;font:11px ui-monospace,monospace;color:#fff;background:#0008;padding:3px 6px;border-radius:4px;pointer-events:none';
export function frame(now) {
  figure.rebuildIfQueued();
  const since = now - last, changed = update(last ? since / 1000 : STEP);
  last = now;
  if (changed || isDirty()) {
    const t = performance.now();
    render(); figure.markUploaded();
    perf.draw += .1 * (performance.now() - t - perf.draw);
    if (drawn) perf.frame += .1 * (since - perf.frame);
    drawn = true;
    notify('rendered');
    if (readout && now - shown > 250) {
      shown = now; const size = renderer.getDrawingBufferSize(readout.size);
      readout.textContent = `帧 ${perf.frame.toFixed(1)} ms · 物理 ${perf.sim.toFixed(1)} · 网格 ${perf.fine.toFixed(1)} · 绘制 ${perf.draw.toFixed(1)} · ${size.x}×${size.y}`;
    }
  } else drawn = false;
  requestAnimationFrame(frame);
}
// Advance by dt seconds. Returns whether anything drawn changed.
export function update(dt) {
  input.hover();
  // Regular steps preserve Verlet velocities at 30, 60, 90 and 144 Hz. Discard long background pauses.
  const elapsed = Math.max(0, Math.min(dt, 8 * STEP));
  accumulator += elapsed;
  const tA = performance.now();
  const changes = figure.changes;
  figure.beginFrame();
  while (accumulator + 1e-10 >= STEP) {
    accumulator -= STEP;
    const moving = figure.stepBody(STEP);
    input.updateDrag(STEP, moving);
    figure.stepCloth(STEP, moving, input.layerStateChanged);
  }
  const tB = performance.now();
  const wasFlushing = figure.finishFrame(elapsed);
  soundFrame(elapsed);
  if (changes.cloth) { notify('cloth'); view.trackCloth(); }
  view.autoFrame(elapsed);
  perf.sim = perf.sim * .9 + (tB-tA) * .1; perf.fine = perf.fine * .9 + (performance.now()-tB) * .1;
  if (changes.skin || changes.cloth || changes.lower) { renderer.shadowMap.needsUpdate = true; input.trackGrip(); }
  return changes.skin || changes.cloth || changes.lower || wasFlushing;
}
