// Assembles the lab and starts it. Dependency order (one way, no cycles):
//   app/stage → app/figure (→ app/reflex) → app/view → app/input → app/sound → app/loop → app/ui → app/debug → main
// Module evaluation order matters: it fixes the creation order of scene objects and the order of change listeners.
import * as figure from './app/figure.js';
import { resize } from './app/view.js';
import './app/input.js';
import { frame } from './app/loop.js';
import { syncUI } from './app/ui.js';
import { installDebug } from './app/debug.js';

await figure.prepareSkin();
resize(); syncUI(); figure.regenerate(); requestAnimationFrame(frame);
installDebug();
const whenIdle=fn=>'requestIdleCallback' in window ? requestIdleCallback(fn) : requestAnimationFrame(fn);
whenIdle(figure.warmPressure);
requestAnimationFrame(()=>whenIdle(figure.warmPreview));
if (new URLSearchParams(location.search).has('bench')) import('./app/bench.js');
