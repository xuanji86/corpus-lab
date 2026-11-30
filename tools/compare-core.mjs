// Equivalence check for performance work on the core modules.
//   git archive --format=tar <ref> src | tar -x -C <dir> && ln -s "$PWD/public" <dir>/public
//   node tools/compare-core.mjs <dir>
// Runs the same body, sizing, cloth and short simulation scenarios through the
// modules in <dir>/src and in this checkout, and reports the largest element-wise
// difference per output. Fails when anything differs by more than 1e-6.
import fs from 'node:fs'; import path from 'node:path'; import url from 'node:url';

const here = path.dirname(path.dirname(url.fileURLToPath(import.meta.url)));
const other = path.resolve(process.argv[2] ?? '');
if (!process.argv[2] || !fs.existsSync(path.join(other, 'src/human.js'))) {
  console.error('usage: node tools/compare-core.mjs <root of the reference checkout>'); process.exit(2);
}
const TOL = 1e-6;
const json = JSON.parse(fs.readFileSync(path.join(here, 'public/body.json'), 'utf8'));
const styles = Object.fromEntries(['full', 'mature'].map(id => [id, JSON.parse(fs.readFileSync(path.join(here, 'public/bodies', id + '.json'), 'utf8'))]));

async function load(root) {
  const imp = f => import(url.pathToFileURL(path.join(root, 'src', f)).href);
  return { ...await imp('human.js'), ...await imp('soft.js'), ...await imp('bra.js'), ...await imp('cup-pressure.js'), ...await imp('cup-surface.js'), ...await imp('subdiv.js'), ...await imp('cup-size.js') };
}

// Results keyed by output name: { max, count, bad (structural mismatch) }.
const report = new Map();
const note = (name, d, bad = '') => {
  const r = report.get(name) ?? { max: 0, count: 0, bad: '' }; report.set(name, r);
  r.count++; if (d > r.max || Number.isNaN(d)) r.max = Number.isNaN(d) ? Infinity : d; if (bad && !r.bad) r.bad = bad;
};
// legAsset: the lower-body slider ends (src/human.js: withLegs), absent from references older than them.
const SKIP = new Set(['H', 'G', 'standard', 'bandSource', 'styleCache', 'sizingSim', 'legs', 'assetRoot', 'adj', 'legAsset']);
function diff(name, a, b, at = '', seen = new Set(), depth = 0) {
  if (typeof a === 'function' || typeof b === 'function') return;
  if (typeof a === 'number' && typeof b === 'number') {
    if (Object.is(a, b) || (a === b)) return note(name, 0);
    if (!Number.isFinite(a) || !Number.isFinite(b)) return note(name, Infinity, at + ': ' + a + ' vs ' + b);
    return note(name, Math.abs(a - b));
  }
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
    if (a !== b) note(name, Infinity, at + ': ' + String(a) + ' vs ' + String(b)); else note(name, 0);
    return;
  }
  if (seen.has(a) || depth > 8) return; seen.add(a);
  if (a instanceof WeakMap || a instanceof WeakRef) return;
  if (ArrayBuffer.isView(a)) {
    if (!ArrayBuffer.isView(b) || a.length !== b.length || a.constructor !== b.constructor) return note(name, Infinity, at + ': typed array ' + a.constructor.name + '[' + a.length + '] vs ' + b?.constructor?.name + '[' + b?.length + ']');
    let m = 0;
    for (let i = 0; i < a.length; i++) { const x = a[i], y = b[i]; if (x !== y) { const d = Math.abs(x - y); if (!(d <= m)) { if (Number.isNaN(x) && Number.isNaN(y)) continue; m = Number.isNaN(d) ? Infinity : d; } } }
    return note(name, m, m === Infinity ? at + ': non-finite mismatch' : '');
  }
  if (a instanceof Map || a instanceof Set) {
    if (a.constructor !== b.constructor || a.size !== b.size) return note(name, Infinity, at + ': size ' + a.size + ' vs ' + b.size);
    const ea = [...a], eb = [...b];
    for (let i = 0; i < ea.length; i++) diff(name, ea[i], eb[i], at + '{' + i + '}', seen, depth + 1);
    return;
  }
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return note(name, Infinity, at + ': array length ' + a.length + ' vs ' + b?.length);
    for (let i = 0; i < a.length; i++) diff(name, a[i], b[i], at + '[' + i + ']', seen, depth + 1);
    return;
  }
  const ka = Object.keys(a).filter(k => !SKIP.has(k)).sort(), kb = Object.keys(b).filter(k => !SKIP.has(k)).sort();
  if (ka.join() !== kb.join()) return note(name, Infinity, at + ': keys ' + ka + ' vs ' + kb);
  for (const k of ka) diff(name, a[k], b[k], at + '.' + k, seen, depth + 1);
}

const mat = (x, y, yaw = 0) => ({ elements: [Math.cos(yaw), 0, -Math.sin(yaw), 0, 0, 1, 0, 0, Math.sin(yaw), 0, Math.cos(yaw), 0, x, y, 0, 1] });
// Every scenario returns named outputs; both module sets run the same list.
function* scenarios(L) {
  const raw = L.prepareHuman(structuredClone(json));
  yield ['prepareHuman', raw];
  const view = { standard: raw };
  for (const id of ['full', 'mature']) { view[id] = L.applyBodyStyle(raw, id, structuredClone(styles[id])); yield ['applyBodyStyle ' + id, { base0: view[id].base0, base1: view[id].base1, base2: view[id].base2, base3: view[id].base3, bounds: view[id].bounds, landmarks: view[id].landmarks }]; }
  const banded = (style, band) => L.withBand(view[style], band);
  for (const style of ['standard', 'full', 'mature']) for (const band of [32, 36]) {
    const H = banded(style, band);
    yield ['withBand ' + style + ' ' + band, { base0: H.base0, base1: H.base1, base2: H.base2, base3: H.base3, bounds: H.bounds, landmarks: H.landmarks }];
  }
  for (const [id, G] of Object.entries(raw.garments)) {
    const fake = { n: G.n, quads: G.faces, quadUVs: G.uvs, nSeam: 0, kind: Uint8Array.from({ length: G.n }, (_, i) => i % 3 ? 1 : 5) };
    yield ['clothStencil ' + id, L.clothStencil(fake)];
  }
  const cases = [
    ['standard', 36, 'teardrop', 'D', 'triangle', 'D', 'round', 'C'],
    ['standard', 32, 'round', 'A', 'bandeau', 'B', 'relaxed', 'A'],
    ['standard', 36, 'relaxed', 'H', 'classic', 'H', 'teardrop', 'G'],
    ['full', 36, 'eastwest', 'D', 'french', 'C', 'bell', 'D'],
    ['mature', 32, 'bell', 'H', 'sport', 'D', 'conical', 'H'],
    ['mature', 36, 'conical', 'A', 'transparent', 'A', 'eastwest', 'B'],
    ['full', 32, 'teardrop', 'H', 'triangle', 'D', 'relaxed', 'H'],
    ['standard', 36, 'teardrop', 'D', 'classic', 'D', 'teardrop', 'D', 34],
  ];
  for (const [style, band, shape, cup, garment, braCup, shape2, cup2, braBand] of cases) {
    const tag = [style, band, shape, cup, garment, braCup].join(' ');
    const H = banded(style, band), p = { ...L.SHAPES[shape], size: L.CUPS[cup], band, soft: .55, areola: .45 };
    const body = L.buildBody(H, p); body.freeSupport = body.sup;
    yield ['buildBody ' + tag, { sim: body.sim, nat: body.nat, sup: body.sup, flat: body.flat, measurements: body.measurements }];
    const tapes = L.cupReference(H); yield ['tapes ' + tag, { t: tapes.t, high: tapes.high, underbustCm: tapes.underbustCm, wall0: tapes.wall0 }];
    for (const y of [-.02, .05, .08, .12]) yield ['section ' + tag, [L.section(tapes.high, body.nat.p3, tapes.underbustY + y), L.section(tapes.t, body.sup.p1, tapes.underbustY + y)]];
    const soft = new L.Soft(body.sim, p.soft);
    yield ['Soft ' + tag, { mass: soft.mass, k: soft.k, span: soft.span, active: soft.active, lists: soft.lists, knot: soft.knot, ea: soft.ea }];
    const patternH = braBand ? L.withBand(view[style], braBand, { pattern: true }) : H;
    const bra = new L.Bra(H, body, H.garments[garment], L.CUPS[braCup], patternH);
    yield ['new Bra ' + tag, bra];
    const sup = L.fitCupPressure(H, body, bra, soft); body.sup = sup; body.sim.restS = sup.p1;
    yield ['fitCupPressure ' + tag, { p1: sup.p1, p3: sup.p3 }];
    if (bra.bandFit !== 'cannot-pull-over') {
      const tips = { 1: sup.p3.subarray(3 * H.tip[1], 3 * H.tip[1] + 3), [-1]: sup.p3.subarray(3 * H.tip[-1], 3 * H.tip[-1] + 3) };
      const lining = L.apexLining(bra, tips), q = [];
      for (const sd of [1, -1]) for (let i = -40; i <= 40; i++) for (let j = -40; j <= 40; j++) q.push(lining[sd](tips[sd][0] + i * .0011, tips[sd][1] + j * .0011));
      yield ['apexLining ' + tag, q];
    }
    // A second shape on the same garment: the slider path.
    const p2 = { ...p, ...L.SHAPES[shape2], size: L.CUPS[cup2] };
    const body2 = L.buildBody(H, p2); body2.freeSupport = body2.sup;
    yield ['buildBody2 ' + tag, { sim: body2.sim, nat: body2.nat, sup: body2.sup, measurements: body2.measurements }];
    const soft2 = new L.Soft(body2.sim, p.soft);
    bra.fitToBody(body2);
    yield ['fitToBody ' + tag, { fitS: bra.fitS, fitN: bra.fitN, coverage: bra.coverage, foldLoad: bra.foldLoad }];
    const sup2 = L.fitCupPressure(H, body2, bra, soft2); body2.sup = sup2; body2.sim.restS = sup2.p1;
    yield ['fitCupPressure2 ' + tag, { p1: sup2.p1, p3: sup2.p3 }];
    // A short bounce and turn: cloth and tissue steps.
    const s = new L.Soft(body2.sim, p.soft); s.setSupport(1, 1, true); s.place(mat(0, 0));
    bra.dress(mat(0, 0), s);
    const rmap = new L.RadiusMap(); rmap.build(s.local, H.n1);
    let y = 0, v = .55, yaw = 0, w = 1.5;
    for (let f = 0; f < 90; f++) {
      v += (-y * 160 - v * 9) / 120; y += v / 120; w += (-yaw * 70 - w * 10) / 120; yaw += w / 120;
      const M = mat(0, y, yaw); s.wake(1); bra.wake(.5); s.step(1 / 120, M); bra.step(1 / 120, M, s, rmap);
    }
    yield ['step ' + tag, { soft: s.pos, disp: s.disp, bra: bra.pos, support: bra.support, state: bra.state }];
    // Hands on the bare breast: a fingertip press, a whole hand and a two-finger pinch beside the nipple.
    const hands = {};
    for (const kind of ['press', 'hand', 'pinch']) {
      const t = new L.Soft(body2.sim, p.soft); t.setSupport(0, 0, true); t.place(mat(0, 0));
      const tip = H.tip[1], o = 3 * tip, side = body2.sim.baseN, n = { x: side[o], y: side[o + 1], z: side[o + 2] }, at = { x: t.pos[o], y: t.pos[o + 1], z: t.pos[o + 2] };
      if (kind !== 'press') hands[kind + ' held'] = t.beginSqueeze(at, n, { x: kind === 'hand' ? 1 : 0, y: kind === 'hand' ? 0 : 1, z: 0 }, tip, kind === 'hand');
      for (let f = 0; f < 40; f++) {
        if (kind === 'press') { const d = .02 * Math.min(1, f / 20); t.pusher = { x: at.x - n.x * (d - .02), y: at.y - n.y * (d - .02), z: at.z - n.z * (d - .02), r: .02, ax: -n.x, ay: -n.y, az: -n.z, back: d + .02 }; }
        else if (t.squeeze) t.squeezeTo(0, .004 * f / 40, 0, Math.min(1, f / 25));
        t.wake(); t.step(1 / 120, mat(0, 0));
      }
      hands[kind] = { pos: t.pos, disp: t.disp, pressure: t.squeeze?.pressure ?? null };
    }
    yield ['hands ' + tag, hands];
  }
}

const [mine, ref] = [await load(here), await load(other)];
const A = scenarios(mine), B = scenarios(ref);
for (;;) {
  const a = A.next(), b = B.next();
  if (a.done || b.done) { if (a.done !== b.done) note('scenario count', Infinity, 'different number of scenarios'); break; }
  diff(a.value[0], a.value[1], b.value[1]);
}
let failed = 0;
for (const [name, r] of report) {
  const fail = r.bad || r.max > TOL;
  if (fail) failed++;
  console.log((fail ? 'FAIL ' : 'ok   ') + name.padEnd(48) + ' max ' + r.max.toExponential(2) + ' (' + r.count + ' checks)' + (r.bad ? '  ' + r.bad : ''));
}
const worst = Math.max(...[...report.values()].map(r => r.max));
console.log(failed ? failed + ' outputs differ' : 'all ' + report.size + ' outputs match; largest difference ' + worst.toExponential(2));
process.exit(failed ? 1 : 0);
