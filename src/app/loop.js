// The fixed-step update and the animation frame: queued rebuilds, physics steps, drawn-buffer updates, render.
import { Vector2 } from 'three';
import { renderer, isDirty, render, notify, setQuality, QUALITY, trial } from './stage.js';
import * as figure from './figure.js';
import * as view from './view.js';
import * as input from './input.js';
import { drawPosture, transitioning } from './transition.js';
import { soundFrame } from './sound.js';

// Smoothed milliseconds: the physics steps, the drawn buffers' update, the draw calls (the GPU's own time is not in
// it), and the time from one drawn frame to the next. ?perf shows them on the page.
export const perf = { sim: 0, fine: 0, draw: 0, frame: 0, rebuild: 0, preview: 0, previewPeak: 0 };
const STEP = 1 / 120;
let last = 0, accumulator = 0, drawn = false, shown = 0;
// A phone or a tablet that cannot keep up draws the moving picture at a lower quality (stage.js: QUALITY) and the
// picture at rest whole. While its frames come slower than `slow` ms and the page's own work is not most of that
// time (then fewer pixels would not help), the moving quality steps down. Frames count once the picture has come to
// rest a first time: loading has slow frames of its own. ?adapt turns this on elsewhere, ?adapt=<ms> with another
// threshold.
export const pace = { on: matchMedia('(any-pointer: coarse)').matches || trial.has('adapt'), slow: +trial.get('adapt') || 22, hold: false, moving: 0, now: 0, steps: 8 };
const REST = 250, WINDOW = 15;
let streak = 0, rested = 0, settled = false, counted = 0, interval = 0, work = 0, fast = 0;
function setPace(level) { setQuality(QUALITY[pace.now = level]); figure.movingDetail(level); counted = -3; interval = work = fast = 0; }
const readout = trial.has('perf') ? document.body.appendChild(Object.assign(document.createElement('output'), { size: new Vector2() })) : null;
if (readout) readout.style.cssText = 'position:fixed;left:12px;bottom:52px;z-index:5;font:11px ui-monospace,monospace;color:#fff;background:#0008;padding:3px 6px;border-radius:4px;pointer-events:none';
export function frame(now) {
  notify('frame');
  const began = performance.now();
  const slider=figure.preview?.dirty && figure.preview;
  if (figure.rebuildIfQueued()) perf.rebuild = performance.now() - began;
  else if (slider) {
    perf.preview=performance.now()-began;
    perf.previewPeak=slider.peak=Math.max(slider.peak??0,perf.preview);
  }
  const paced = pace.on && !pace.hold;
  const since = now - last, changed = !figure.preview && update(last ? since / 1000 : STEP, paced);
  last = now;
  if (changed || isDirty() || transitioning()) {
    if (paced && ++streak === 2 && pace.now !== pace.moving) setPace(pace.moving);
    const t = performance.now();
    if (!drawPosture(now)) { render(); figure.markUploaded(); }
    perf.draw += .1 * (performance.now() - t - perf.draw);
    if (drawn) perf.frame += .1 * (since - perf.frame);
    if (paced && settled && drawn && pace.now === pace.moving) {
      // a long gap is the page coming back from the background, not a slow frame
      if (since > 150) counted = interval = work = fast = 0;
      else if (++counted > 0) {
        interval += since; work += performance.now() - began;
        if (counted === WINDOW) {
          // Four fast windows before moving back up, one slow window before dropping.
          fast = interval < .84 * pace.slow * WINDOW && work < .65 * interval ? fast+1 : 0;
          if (pace.moving && fast>=4) setPace(--pace.moving);
          else if (pace.moving < QUALITY.length-1 && interval > pace.slow * WINDOW && work < .75 * interval) setPace(++pace.moving);
          counted = interval = work = 0;
        }
      }
    }
    drawn = true; rested = now;
    notify('rendered');
    if (readout && now - shown > 250) {
      shown = now; const size = renderer.getDrawingBufferSize(readout.size);
      readout.textContent = `帧 ${perf.frame.toFixed(1)} ms · 预览 ${perf.preview.toFixed(1)} (峰值 ${perf.previewPeak.toFixed(1)}) · 上次重建 ${perf.rebuild.toFixed(1)} · 物理 ${perf.sim.toFixed(1)} · 网格 ${perf.fine.toFixed(1)} · 绘制 ${perf.draw.toFixed(1)} · ${size.x}×${size.y}${pace.moving ? ' · 降 ' + pace.moving : ''}`;
    }
  } else {
    drawn = false; streak = 0; settled = true;
    if (pace.now && !pace.hold && now - rested > REST) { setPace(0); render(); }
  }
  requestAnimationFrame(frame);
}
// Advance by dt seconds. Returns whether anything drawn changed.
export function update(dt, paced = false) {
  input.hover();
  // Regular steps preserve Verlet velocities at 30, 60, 90 and 144 Hz. Discard long background pauses.
  const elapsed = Math.max(0, Math.min(dt, (paced ? pace.steps : 8) * STEP));
  accumulator += elapsed;
  const tA = performance.now();
  const changes = figure.changes;
  figure.beginFrame();
  let steps=0;
  while (accumulator + 1e-10 >= STEP) {
    accumulator -= STEP;
    steps++;
    const moving = figure.stepBody(STEP);
    input.updateDrag(STEP, moving);
    figure.stepCloth(STEP, moving, input.layerStateChanged);
  }
  const tB = performance.now();
  // A slow frame must not force eight more costly steps on the next frame.
  // Preserve the fixed solver step and discard excess backlog on overloaded
  // touch devices. Replays and desktop measurements retain the full window.
  if (paced && steps) {
    const affordable=Math.max(2,Math.floor(14*steps/Math.max(1,tB-tA)));
    if (affordable<pace.steps) pace.steps=affordable;
    else if (affordable>pace.steps+1 && pace.steps<8) pace.steps++;
  }
  const wasFlushing = figure.finishFrame(elapsed);
  soundFrame(elapsed);
  if (changes.cloth) { notify('cloth'); view.trackCloth(); }
  view.autoFrame(elapsed);
  perf.sim = perf.sim * .9 + (tB-tA) * .1; perf.fine = perf.fine * .9 + (performance.now()-tB) * .1;
  if (changes.skin || changes.cloth || changes.lower) { renderer.shadowMap.needsUpdate = true; input.trackGrip(); }
  return changes.skin || changes.cloth || changes.lower || wasFlushing;
}
