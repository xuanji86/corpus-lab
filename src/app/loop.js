// The fixed-step update and the animation frame: queued rebuilds, physics steps, drawn-buffer updates, render.
import { Vector2 } from 'three';
import { renderer, isDirty, render, notify, setQuality, QUALITY, trial } from './stage.js';
import * as figure from './figure.js';
import * as view from './view.js';
import * as input from './input.js';
import { soundFrame } from './sound.js';

// Smoothed milliseconds: the physics steps, the drawn buffers' update, the draw calls (the GPU's own time is not in
// it), and the time from one drawn frame to the next. ?perf shows them on the page.
export const perf = { sim: 0, fine: 0, draw: 0, frame: 0 };
const STEP = 1 / 120;
let last = 0, accumulator = 0, drawn = false, shown = 0;
// A phone or a tablet that cannot keep up draws the moving picture at a lower quality (stage.js: QUALITY) and the
// picture at rest whole. While its frames come slower than `slow` ms and the page's own work is not most of that
// time (then fewer pixels would not help), the moving quality steps down. Frames count once the picture has come to
// rest a first time: loading has slow frames of its own. ?adapt turns this on elsewhere, ?adapt=<ms> with another
// threshold.
// # lazy: the moving quality never steps back up; reload to measure again.
export const pace = { on: matchMedia('(any-pointer: coarse)').matches || trial.has('adapt'), slow: +trial.get('adapt') || 22, hold: false, moving: 0, now: 0 };
const REST = 250, WINDOW = 15;
let streak = 0, rested = 0, settled = false, counted = 0, interval = 0, work = 0;
function setPace(level) { setQuality(QUALITY[pace.now = level]); counted = -3; interval = work = 0; }
const readout = trial.has('perf') ? document.body.appendChild(Object.assign(document.createElement('output'), { size: new Vector2() })) : null;
if (readout) readout.style.cssText = 'position:fixed;left:12px;bottom:52px;z-index:5;font:11px ui-monospace,monospace;color:#fff;background:#0008;padding:3px 6px;border-radius:4px;pointer-events:none';
export function frame(now) {
  const began = performance.now();
  figure.rebuildIfQueued();
  const since = now - last, changed = update(last ? since / 1000 : STEP);
  last = now;
  if (changed || isDirty()) {
    const paced = pace.on && !pace.hold;
    if (paced && ++streak === 2 && pace.now !== pace.moving) setPace(pace.moving);
    const t = performance.now();
    render(); figure.markUploaded();
    perf.draw += .1 * (performance.now() - t - perf.draw);
    if (drawn) perf.frame += .1 * (since - perf.frame);
    if (paced && settled && drawn && pace.now === pace.moving && pace.moving < QUALITY.length - 1) {
      // a long gap is the page coming back from the background, not a slow frame
      if (since > 150) counted = interval = work = 0;
      else if (++counted > 0) {
        interval += since; work += performance.now() - began;
        if (counted === WINDOW) {
          if (interval > pace.slow * WINDOW && work < .75 * interval) setPace(++pace.moving);
          counted = interval = work = 0;
        }
      }
    }
    drawn = true; rested = now;
    notify('rendered');
    if (readout && now - shown > 250) {
      shown = now; const size = renderer.getDrawingBufferSize(readout.size);
      readout.textContent = `帧 ${perf.frame.toFixed(1)} ms · 物理 ${perf.sim.toFixed(1)} · 网格 ${perf.fine.toFixed(1)} · 绘制 ${perf.draw.toFixed(1)} · ${size.x}×${size.y}${pace.moving ? ' · 降 ' + pace.moving : ''}`;
    }
  } else {
    drawn = false; streak = 0; settled = true;
    if (pace.now && !pace.hold && now - rested > REST) { setPace(0); render(); }
  }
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
