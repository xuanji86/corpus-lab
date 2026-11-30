// CPU timings of the core modules, without a browser:
//   npm run bench            (this checkout)
//   node tools/bench.mjs <root> [rounds]   (another checkout, e.g. a git archive of an older commit)
// Startup runs prepareHuman + withBand(36) several times on fresh data. The slider
// loop changes one shape value per step, as dragging does, on the same garment.
import fs from 'node:fs'; import path from 'node:path'; import url from 'node:url';

const root = path.resolve(process.argv[2] ?? path.dirname(path.dirname(url.fileURLToPath(import.meta.url))));
const rounds = +(process.argv[3] ?? 40);
const imp = f => import(url.pathToFileURL(path.join(root, 'src', f)).href);
const { prepareHuman, withBand, withLegs, buildBody, lowerBody, SHAPES, CUPS } = await imp('human.js');
const { Soft } = await imp('soft.js'); const { Bra } = await imp('bra.js');
const { fitCupPressure } = await imp('cup-pressure.js');
const text = fs.readFileSync(path.join(root, 'public/body.json'), 'utf8');

const T = {};
const time = (key, f) => { const t = performance.now(), r = f(); (T[key] ??= []).push(performance.now() - t); return r; };
let H;
for (let i = 0; i < 5; i++) {
  const raw = time('prepareHuman', () => prepareHuman(JSON.parse(text)));
  H = time('withBand(36)', () => withBand(raw, 36));
}
// Shapes that exercise the fold seating and the plain path. Every step is a new value,
// so the per-body cup solution cache never answers.
const sequences = { teardrop: p => ({ sag: .40 + .15 * p }), mixed: p => ({ sag: .3 + .4 * p, upper: .2 + .5 * ((p * 7.3) % 1) }) };
for (const [name, step] of Object.entries(sequences)) {
  const params = { ...SHAPES.teardrop, size: CUPS.D, band: 36, soft: .55, areola: .45 };
  let bra;
  for (let i = 0; i < rounds; i++) {
    Object.assign(params, step(i / rounds));
    const t0 = performance.now();
    const body = time('buildBody', () => buildBody(H, params)); body.freeSupport = body.sup;
    const soft = time('new Soft', () => new Soft(body.sim, params.soft));
    if (!bra) bra = time('new Bra', () => new Bra(H, body, H.garment, CUPS.D, H));
    else time('bra.fitToBody', () => bra.fitToBody(body));
    body.sup = time('fitCupPressure', () => fitCupPressure(H, body, bra, soft));
    if (i) (T['rebuild ' + name] ??= []).push(performance.now() - t0);
  }
}
// A lower-body slider drag (when the checkout has one): the body, its tissue and the upper garment refit.
// The lower wear is rebuilt on top of this in the page (legwear.js needs a browser).
if (withLegs) {
  const params = { ...SHAPES.teardrop, size: CUPS.D, band: 36, soft: .55, areola: .45 };
  const body = buildBody(H, params); body.freeSupport = body.sup;
  const bra = new Bra(H, body, H.garment, CUPS.D, H);
  for (let i = 0; i < rounds; i++) {
    const t0 = performance.now();
    const V = time('withLegs', () => withLegs(H, { hips: -1 + 2 * i / rounds, thigh: .3 }));
    const b = time('buildBody (legs)', () => buildBody(V, params)); b.freeSupport = b.sup;
    const soft = new Soft(b.sim, params.soft); bra.useBody(V); bra.fitToBody(b); b.sup = fitCupPressure(V, b, bra, soft);
    // the buttocks' and thighs' own tissue (when the checkout has it), rebuilt with every new lower body
    if (lowerBody) time('lower tissue', () => { const t = new Soft(lowerBody(V), .5); t.setSupport(0, 0, true); });
    if (i) (T['rebuild legs'] ??= []).push(performance.now() - t0);
  }
}
const median = a => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };
console.log('root ' + root);
console.log('stage'.padEnd(22) + 'first'.padStart(9) + 'median'.padStart(9) + '   n');
for (const [k, v] of Object.entries(T)) console.log(k.padEnd(22) + v[0].toFixed(1).padStart(9) + median(v).toFixed(1).padStart(9) + '   ' + v.length);
