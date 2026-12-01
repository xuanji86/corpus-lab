// Safari's engine must run a physics step about as fast as node's: node tools/check-webkit-step.mjs
// On macOS the system's JavaScriptCore shell runs this same file and the two times are compared; elsewhere only
// node's time is shown. A loop that engine cannot optimize stays in its slowest tier for good: shape matching once
// took half of a phone's frame that way (plain arrays filled in the loop), and for-of over a typed array costs it a
// call per element. To see where its time goes, from the project folder (the shell misreads a path that is not
// ASCII, so it is given relative ones): jsc --sample -m tools/check-webkit-step.mjs
import { prepareHuman, withBand, buildBody, lowerBody, SHAPES, CUPS } from '../src/human.js';
import { Soft } from '../src/soft.js';
const shell = typeof read === 'function'; // run by jsc
const root = shell ? '' : (await import('node:url')).fileURLToPath(new URL('..', import.meta.url));
const text = shell ? read('public/body.json') : (await import('node:fs')).readFileSync(root + 'public/body.json', 'utf8');
const H = withBand(prepareHuman(JSON.parse(text)), 32);
const mat = y => ({ elements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, y, 0, 1] });
const upper = new Soft(buildBody(H, { ...SHAPES.teardrop, size: CUPS.D, band: 32, soft: .55, areola: .45 }).sim, .55);
const lower = new Soft(lowerBody(H), .5); lower.setSupport(0, 0, true);
upper.place(mat(0)); lower.place(mat(0));
// the page's bounce at its 120 Hz; the best of the later blocks is the time once the engine has optimized the step
const dt = 1 / 120, BLOCK = 120;
let y = 0, v = 0, best = Infinity;
for (let block = 0; block < 6; block++) {
  const t = performance.now();
  for (let i = 0; i < BLOCK; i++) {
    if (i % 36 === 0) v += .55;
    v += (-y * 160 - v * 9) * dt; y += v * dt;
    const M = mat(y); upper.wake(1); lower.wake(1); upper.step(dt, M); lower.step(dt, M);
  }
  if (block > 2) best = Math.min(best, (performance.now() - t) / BLOCK);
}
if (shell) print(best);
else {
  const jsc = '/System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Helpers/jsc';
  const { existsSync } = await import('node:fs'), { execFileSync } = await import('node:child_process');
  if (!existsSync(jsc)) console.log(`webkit step: node ${best.toFixed(2)} ms; no JavaScriptCore shell here, not compared`);
  else {
    const webkit = +execFileSync(jsc, ['-m', 'tools/check-webkit-step.mjs'], { cwd: root, encoding: 'utf8' }).trim().split('\n').pop();
    if (!(webkit < 1.8 * best)) throw new Error(`A physics step takes Safari's engine ${webkit.toFixed(2)} ms against node's ${best.toFixed(2)}: some loop in src/soft.js it cannot optimize. Find it with jsc --sample (see the top of this file); read typed arrays by index and keep sums in scalars or typed arrays.`);
    console.log(`webkit step ok: ${webkit.toFixed(2)} ms in JavaScriptCore, ${best.toFixed(2)} ms in node`);
  }
}
