// The fixed-step update and the animation frame: queued rebuilds, physics steps, drawn-buffer updates, render.
import { renderer, isDirty, render, notify } from './stage.js';
import * as figure from './figure.js';
import * as view from './view.js';
import * as input from './input.js';
import { soundFrame } from './sound.js';

export const perf = { sim: 0, fine: 0 };
const STEP = 1 / 120;
let last = 0, accumulator = 0;
export function frame(now) {
  figure.rebuildIfQueued();
  const changed = update(last ? (now - last) / 1000 : STEP);
  last = now;
  if (changed || isDirty()) {
    render(); figure.markUploaded();
    notify('rendered');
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
