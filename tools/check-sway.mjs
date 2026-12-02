// The S-shaped stance in the running preview: node tools/check-sway.mjs [URL]
//   - the page opens in it (the 妩媚 chip pressed); the two chips switch, and a switch costs one rebuild;
//   - natural → sway → natural → sway gives back, bit for bit, the drawn skin, the rest body and every worn garment's
//     fit, and the bra and its cup support as they were (nothing accumulates);
//   - from under the breasts up it is the same body: each upper garment fits it with the same band, support and
//     measured size in both stances;
//   - each lower garment lies on the stance's skin: no fine vertex more than 1 mm under it, and as close to it as in
//     the natural stance (median within 2× or 1 mm, p95 within 3 mm);
//   - the skin's rest-space detail is the natural stance's;
//   - every stance of the page: the default outfit, pantyhose and the suspender belt refit to it as closely as to the
//     natural stance; switching changes nothing worn; through all and back gives back the same figure; ?stance=<id>;
//   - every arm pose (#arms): the arms hang by default; through all and back gives back the same figure, nothing worn
//     changes; each upper garment fits the chest as with the arms hanging (band, support, size), no cloth deeper under the
//     skin than 1.5 mm or than with the arms hanging, the straps as near the shoulders (p95 within 3 mm); each pose over
//     the natural, S-shaped and crossed stances keeps the default outfit on the skin; ?arms=<id> with ?stance=.
// Prints the switch and slider timings. Requires Node 22+ and a local Chrome.
import assert from 'node:assert/strict';
import { AWAKE } from './chrome.mjs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';

const url = process.argv[2] ?? 'http://localhost:5178/';
const profile = await mkdtemp(path.join(tmpdir(), 'corpus-sway-'));
const exe = process.env.CHROME_PATH ?? (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'google-chrome');
const browser = spawn(exe, ['--headless', ...AWAKE, '--no-first-run', '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'], { stdio: 'ignore' });
const exited = once(browser, 'close');
// the headless Chrome goes with this process however it ends (an interrupt, a kill, a hang on the way out)
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => { browser.kill('SIGKILL'); process.exit(128 + (signal === 'SIGINT' ? 2 : signal === 'SIGTERM' ? 15 : 1)); });
process.on('exit', () => { if (browser.exitCode === null && browser.signalCode === null) browser.kill('SIGKILL'); });
let socket;
try {
  let port;
  for (let i = 0; i < 100 && !port; i++) { try { port = (await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]; } catch { await pause(50); } }
  assert.ok(port, 'Chrome did not open its debugging socket');
  socket = new WebSocket((await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(p => p.type === 'page').webSocketDebuggerUrl);
  await once(socket, 'open');
  const pending = new Map(), errors = []; let seq = 0;
  socket.addEventListener('message', ({ data }) => {
    const r = JSON.parse(data);
    if (r.method === 'Runtime.exceptionThrown') errors.push(r.params.exceptionDetails.exception?.description ?? r.params.exceptionDetails.text);
    pending.get(r.id)?.(r); pending.delete(r.id);
  });
  const call = async (method, params = {}) => { const id = ++seq, p = new Promise(r => pending.set(id, r)); socket.send(JSON.stringify({ id, method, params })); const r = await p; if (r.error) throw Error(r.error.message); return r.result; };
  const evaluate = async expression => { const r = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text); return r.result.value; };
  await call('Page.enable'); await call('Runtime.enable');
  await call('Emulation.setDeviceMetricsOverride', { width: 1100, height: 800, deviceScaleFactor: 1, mobile: false });
  await call('Page.addScriptToEvaluateOnNewDocument', { source: 'let clock=0;const queue=[];window.requestAnimationFrame=fn=>queue.push(fn);window.stepScreen=()=>{clock+=1000/60;queue.splice(0).forEach(fn=>fn(clock));};' });
  await call('Page.navigate', { url });
  for (const end = Date.now() + 45000; !await evaluate('Boolean(window.__lab)');) { assert.ok(Date.now() < end, 'Model failed to load. ' + errors.join('; ')); await pause(100); }
  await evaluate('stepScreen(); window.click = s => document.querySelector(s).click(); click("#closePanel"); stepScreen(); 0');
  await evaluate(`window.sway = (() => {
    const l = __lab, skin = l.body.children[0], pos = skin.geometry.attributes.position;
    let closestSkinVertex; const ready = import('/src/human.js').then(m => { closestSkinVertex = m.closestSkinVertex; });
    const same = (a, b) => a.length === b.length && a.every((x, i) => Object.is(x, b[i]));
    const most = (a, b) => a.reduce((m, x, i) => Math.max(m, Math.abs(x - b[i])), 0);
    return { ready,
      stance: s => { const t = performance.now(); l.setStance(s); const ms = performance.now() - t; l.tick(2, 1 / 120); return ms; },
      chip: () => document.querySelector('#stances [aria-pressed=true]')?.dataset.v ?? null,
      settle: () => { l.tick(900, 1 / 120); return l.soft.awake <= 0 && (l.low ? l.low.awake <= 0 : true); },
      snap: () => ({ skin: Array.from(pos.array), base0: Array.from(l.humanData.base0), bra: Array.from(l.bra.pos), support: Array.from(l.bra.support), state: l.bra.state,
        lower: Object.fromEntries([...l.legwear].filter(([, g]) => g.mesh.visible).map(([id, g]) => [id, { worn: Array.from(g.worn), fineWorn: Array.from(g.fineWorn), seeds: Array.from(g.fineWornSeed), state: g.state }])) }),
      compare: (a, b) => ({ skin: same(a.skin, b.skin), base0: same(a.base0, b.base0), bra: most(a.bra, b.bra), support: same(a.support, b.support), state: a.state === b.state,
        lower: Object.fromEntries(Object.keys(a.lower).map(id => [id, b.lower[id] && same(a.lower[id].worn, b.lower[id].worn) && same(a.lower[id].fineWorn, b.lower[id].fineWorn) && same(a.lower[id].seeds, b.lower[id].seeds) && a.lower[id].state === b.lower[id].state])) }),
      // the fabric on the skin it is worn on (the rest skin pressed by the cuffs), as tools/check-keep-undressed.mjs
      fit(id) {
        const g = l.legwear.get(id), P = g.finePos, seeds = g.fineSeed, S = l.lowerTissue.P3, N = l.lowerTissue.N3, H = l.humanData, gaps = [];
        let under = 0;
        for (let i = 0; i < seeds.length; i++) {
          const o = 3 * i, v = closestSkinVertex(H, S, P[o], P[o + 1], P[o + 2], seeds[i]), j = 3 * v;
          const gap = (P[o] - S[j]) * N[j] + (P[o + 1] - S[j + 1]) * N[j + 1] + (P[o + 2] - S[j + 2]) * N[j + 2];
          if (gap < -.001) { under++; (this.where ??= []).push([P[o], P[o + 1], P[o + 2], gap].map(v => +v.toFixed(4))); } gaps.push(gap);
        }
        gaps.sort((a, b) => a - b); const where = this.where; this.where = null;
        return { ...(where ? { where } : {}), under, median: +(1000 * gaps[gaps.length >> 1]).toFixed(2), p95: +(1000 * gaps[Math.floor(.95 * gaps.length)]).toFixed(2) };
      },
      bra: () => { const m = l.humanData; return { state: l.bra.state, band: l.bra.bandFit ?? null, support: Array.from(l.bra.support).map(v => +v.toFixed(6)), size: l.params.braBand + l.params.braCup }; },
      // the upper garment's cloth on the drawn skin (the cloth is simulated in the world): how many of its vertices lie
      // more than 1 mm under the skin, the deepest (mm), and how far the straps (the shoulder cloth) stand off it (median, p95, mm)
      braOnSkin() {
        const b = l.bra, H = l.humanData, S = l.lowerTissue.P3, N = l.lowerTissue.N3, B = b.G.bind, inv = new l.THREE.Matrix4().copy(l.body.matrixWorld).invert(), p = new l.THREE.Vector3(), straps = [];
        let under = 0, deepest = 0;
        for (let k = 0; k < b.n; k++) {
          p.fromArray(b.pos, 3 * k).applyMatrix4(inv);
          const v = closestSkinVertex(H, S, p.x, p.y, p.z, B[9 * k]), j = 3 * v, gap = (p.x - S[j]) * N[j] + (p.y - S[j + 1]) * N[j + 1] + (p.z - S[j + 2]) * N[j + 2];
          if (gap < -.001) under++; deepest = Math.min(deepest, gap);
          if (b.shoulder[k]) straps.push(gap);
        }
        straps.sort((x, y) => x - y);
        return { under, deepest: +(1000 * deepest).toFixed(2), strapMedian: straps.length ? +(1000 * straps[straps.length >> 1]).toFixed(2) : 0, strapP95: straps.length ? +(1000 * straps[Math.floor(.95 * straps.length)]).toFixed(2) : 0 };
      },
    };
  })(); 0`);
  await evaluate('sway.ready');
  const pick = (group, id) => evaluate(`click('#${group} [data-v="${id}"]'); stepScreen(); stepScreen(); __lab.tick(2, 1/120); 0`);
  const outfit = async (briefs, hose, belt) => { await pick('briefChoices', briefs); await pick('hoseChoices', hose); await pick('beltChoices', belt); await evaluate('__lab.tick(240, 1/120); 0'); };

  // ---- opens in the S-shaped stance --------------------------------------------------------------------------
  assert.equal(await evaluate('__lab.params.stance'), 'sway', 'the page must open in the S-shaped stance');
  assert.equal(await evaluate('sway.chip()'), 'sway', 'the stance chip must show the S-shaped stance');
  assert.ok(await evaluate('Boolean(__lab.humanData.natural && __lab.humanData.roll)'), 'the drawn body must be in the stance');
  await pick('stances', 'natural'); assert.equal(await evaluate('__lab.params.stance + sway.chip()'), 'naturalnatural', 'the 自然 chip must switch');
  assert.ok(await evaluate('!__lab.humanData.natural'), 'the natural stance must draw the natural body');
  await pick('stances', 'sway'); assert.equal(await evaluate('__lab.params.stance + sway.chip()'), 'swaysway', 'the 妩媚 chip must switch back');

  // ---- round trips give back the same figure, bit for bit ---------------------------------------------------
  await outfit('sport-briefs', 'sheer-stockings', 'none');
  assert.ok(await evaluate('sway.settle()'), 'the figure must fall asleep');
  const first = await evaluate('JSON.stringify(sway.snap())');
  const times = [];
  for (let k = 0; k < 3; k++) {
    times.push(await evaluate('sway.stance("natural")')); await evaluate('sway.settle()');
    times.push(await evaluate('sway.stance("sway")')); await evaluate('sway.settle()');
  }
  const back = await evaluate(`sway.compare(JSON.parse(${JSON.stringify(first)}), sway.snap())`);
  console.log('three round trips natural ↔ sway:', JSON.stringify(back));
  assert.ok(back.skin && back.base0 && back.support && back.state && back.bra < 1e-5 && Object.values(back.lower).every(Boolean), 'switching back and forth must give back the same figure. ' + JSON.stringify(back));
  const legs = [];
  for (const stance of ['natural', 'sway']) {
    await evaluate(`sway.stance(${JSON.stringify(stance)}); 0`);
    for (const v of [.3, .6, .9, 0]) legs.push([stance, await evaluate(`(() => { const t = performance.now(); __lab.setLegs({ thigh: ${v} }); return performance.now() - t; })()`)]);
  }
  // a still figure: what a frame of the loop costs once everything is asleep (fixed steps, no rendering)
  const idle = {};
  for (const stance of ['natural', 'sway']) {
    await evaluate(`sway.stance(${JSON.stringify(stance)}); sway.settle(); 0`);
    idle[stance] = await evaluate('(() => { const t = performance.now(); __lab.tick(600, 1 / 120); return (performance.now() - t) / 600; })()');
  }
  console.log('a still figure, per fixed step (ms): natural', idle.natural.toFixed(4), '· sway', idle.sway.toFixed(4));
  const ms = a => a.map(v => v.toFixed(0)).join(' / ');
  console.log('stance switch (ms, rebuild incl. refitting the worn wear):', ms(times), '· thigh slider step natural:', ms(legs.filter(r => r[0] === 'natural').map(r => r[1])), 'sway:', ms(legs.filter(r => r[0] === 'sway').map(r => r[1])));

  // ---- the upper body is the same body ----------------------------------------------------------------------
  for (const id of ['triangle', 'bandeau', 'sport', 'classic', 'french', 'transparent', 'cotton-top']) {
    const rows = [];
    for (const stance of ['natural', 'sway']) {
      await evaluate(`sway.stance(${JSON.stringify(stance)}); click('#garments [data-v="${id}"]'); __lab.tick(400, 1/120); 0`);
      rows.push(await evaluate('sway.bra()'));
    }
    console.log(id.padEnd(12), JSON.stringify(rows[1]));
    assert.deepEqual(rows[1], rows[0], id + ': the upper garment must fit the same chest in both stances');
  }
  const sizes = await evaluate(`(() => { const out = []; for (const s of ['natural', 'sway']) { sway.stance(s); out.push(document.getElementById('sizeValue').value + ' ' + document.getElementById('bustMeasures').textContent); } return out; })()`);
  assert.equal(sizes[1], sizes[0], 'the measured size must not depend on the stance');
  console.log('measured size, both stances:', sizes[1]);

  // ---- each lower garment on the stance's skin --------------------------------------------------------------
  for (const [id, briefs, hose, belt] of [['sport-briefs', 'sport-briefs', 'none', 'none'], ['french-briefs', 'french-briefs', 'none', 'none'], ['french-thong', 'french-thong', 'none', 'none'],
    ['cotton-briefs', 'cotton-briefs', 'none', 'none'], ['string-2', 'string-2', 'none', 'none'], ['string-4', 'string-4', 'none', 'none'],
    ['suspender-belt', 'french-briefs', 'sheer-stockings', 'suspender-belt'], ['sheer-stockings', 'sport-briefs', 'sheer-stockings', 'none'], ['pantyhose-01', 'none', 'pantyhose-01', 'none']]) {
    const fits = {};
    for (const stance of ['natural', 'sway']) {
      await evaluate(`sway.stance(${JSON.stringify(stance)}); 0`); await outfit(briefs, hose, belt);
      fits[stance] = await evaluate(`sway.fit(${JSON.stringify(id)})`);
    }
    const n = fits.natural, s = fits.sway;
    console.log(id.padEnd(16), 'natural', JSON.stringify(n), 'sway', JSON.stringify(s));
    assert.equal(s.under, 0, id + ': fabric under the skin in the S-shaped stance');
    assert.ok(s.median <= Math.max(2 * n.median, n.median + 1) && s.p95 <= n.p95 + 3, id + ': the S-shaped stance must fit it as closely as the natural one');
  }
  assert.ok(await evaluate(`(() => { const a = __lab.body.children[0].geometry.attributes.aRest?.array; return !a || a.every(Number.isFinite); })()`), 'the skin detail must hang on a rest position');

  // ---- every stance of the page: the default outfit refits to it, and switching changes nothing worn ----------
  const ids = await evaluate(`[...document.querySelectorAll('#stances [data-v]')].map(b => b.dataset.v)`);
  assert.equal(ids[0] + ids[1], 'naturalsway', 'the stance chips must start with 自然 and 妩媚');
  await evaluate(`sway.stance('sway'); 0`); await outfit('sport-briefs', 'sheer-stockings', 'none');
  // what is worn: the bra's state and each shown lower layer's state (hidden layers are not worn)
  const worn = () => evaluate(`JSON.stringify({ bra: __lab.bra.state, lower: [...__lab.legwear].filter(([, g]) => g.mesh.visible).map(([id, g]) => [id, g.state]).sort() })`);
  // each garment lies on every stance's skin: no fine vertex more than 1 mm under it, and as close to it as in the
  // natural stance (median within 2x or 1 mm, p95 within 3 mm), as the S-shaped stance above
  const near = (f, n) => f.under === 0 && f.median <= Math.max(2 * n.median, n.median + 1) && f.p95 <= n.p95 + 3;
  const before = await worn(), home = await evaluate('sway.settle(), JSON.stringify(sway.snap())');
  // through every stance and back, the outfit as it is: the same figure, bit for bit
  for (const id of ids) { await evaluate(`sway.stance(${JSON.stringify(id)}); sway.settle(); 0`); assert.equal(await worn(), before, id + ': switching the stance must leave what is worn as it was'); }
  await evaluate(`sway.stance('sway'); 0`); await evaluate('sway.settle()');
  const again = await evaluate(`sway.compare(JSON.parse(${JSON.stringify(home)}), sway.snap())`);
  console.log('through every stance and back:', JSON.stringify(again));
  assert.ok(again.skin && again.base0 && again.support && again.state && again.bra < 1e-5 && Object.values(again.lower).every(Boolean), 'every stance and back must give back the same figure. ' + JSON.stringify(again));
  for (const [g, briefs, hose, belt] of [['sport-briefs', 'sport-briefs', 'sheer-stockings', 'none'], ['sheer-stockings', 'sport-briefs', 'sheer-stockings', 'none'],
    ['pantyhose-01', 'none', 'pantyhose-01', 'none'], ['suspender-belt', 'french-briefs', 'sheer-stockings', 'suspender-belt']]) {
    await outfit(briefs, hose, belt);
    const outfitWorn = await worn(); let natural = null;
    for (const id of ids) {
      await pick('stances', id); await evaluate('__lab.tick(120, 1/120); 0');
      assert.equal(await evaluate('__lab.params.stance + "/" + sway.chip()'), id + '/' + id, id + ': the chip must switch to it');
      assert.equal(await worn(), outfitWorn, id + ': switching the stance must leave what is worn as it was');
      // as drawn, the figure stands on the floor: its lowest skin within 1.5 mm of it (a stance sunk into the floor
      // hides the hosiery of the forefoot behind the floor; one above it floats over its shadow)
      const stand = await evaluate(`(() => { const b = __lab.body.children[0], p = b.geometry.attributes.position, v = new __lab.THREE.Vector3(); b.updateWorldMatrix(true, false); let low = Infinity; for (let i = 0; i < p.count; i++) low = Math.min(low, v.fromBufferAttribute(p, i).applyMatrix4(b.matrixWorld).y); return 1000 * (low - __lab.humanData.floorY); })()`);
      assert.ok(Math.abs(stand) < 1.5, `${id}: the drawn figure's lowest skin is ${stand.toFixed(1)} mm from the floor. figure.js (poseBody, stanceMatrix) must apply the stance's shift and lift in every stance, also one that does not roll the figure`);
      const f = await evaluate(`sway.fit(${JSON.stringify(g)})`); natural ??= f;
      console.log(g.padEnd(16), id.padEnd(8), JSON.stringify(f));
      assert.ok(near(f, natural), `${id}: ${g} passes under the skin or stands off it (${JSON.stringify(f)}, natural ${JSON.stringify(natural)})`);
    }
  }
  // ---- the arm poses, a layer over every stance ---------------------------------------------------------------
  const arms = await evaluate(`[...document.querySelectorAll('#arms [data-v]')].map(b => b.dataset.v)`);
  assert.equal(arms[0], 'down', 'the arm chips must start with 垂手');
  assert.equal(await evaluate('__lab.params.arms + "/" + document.querySelector("#arms [aria-pressed=true]")?.dataset.v'), 'down/down', 'the arms must hang by default');
  // through every pose and back, the outfit as it is: the same figure, bit for bit; nothing worn changes. A new arm pose
  // puts the worn bra on again: the figure is compared with one that came back from a pose before (the bra dressed at
  // page load, before the tissue settled, lies within 5 µm of it)
  await evaluate(`sway.stance('sway'); __lab.setArms('down'); 0`); await outfit('sport-briefs', 'sheer-stockings', 'none');
  await evaluate(`__lab.setArms(${JSON.stringify(arms[1])}); sway.settle(); __lab.setArms('down'); 0`);
  const armsHome = await evaluate('sway.settle(), JSON.stringify(sway.snap())'), armsWorn = await worn();
  for (const id of arms) {
    await pick('arms', id); await evaluate('sway.settle(); 0');
    assert.equal(await evaluate('__lab.params.arms + "/" + document.querySelector("#arms [aria-pressed=true]")?.dataset.v'), id + '/' + id, id + ': the arm chip must switch to it');
    assert.equal(await worn(), armsWorn, id + ': switching the arms must leave what is worn as it was');
  }
  await pick('arms', 'down'); await evaluate('sway.settle(); 0');
  const armsBack = await evaluate(`sway.compare(JSON.parse(${JSON.stringify(armsHome)}), sway.snap())`);
  console.log('through every arm pose and back:', JSON.stringify(armsBack));
  assert.ok(armsBack.skin && armsBack.base0 && armsBack.support && armsBack.state && armsBack.bra < 1e-5 && Object.values(armsBack.lower).every(Boolean), 'every arm pose and back must give back the same figure. ' + JSON.stringify(armsBack));
  // every upper garment on every pose: fitted to the same chest (band, support, size) as with the arms hanging, no cloth
  // deeper under the skin than 1.5 mm (or than with the arms hanging: the sport top's band has one vertex 2.6 mm in either
  // way), the straps on the shoulders (as near them as with the arms hanging, 3 mm to spare)
  for (const g of ['triangle', 'bandeau', 'sport', 'classic', 'french', 'transparent', 'cotton-top']) {
    let hanging = null, fit0 = null;
    for (const id of arms) {
      await evaluate(`__lab.setArms(${JSON.stringify(id)}); click('#garments [data-v="${g}"]'); __lab.tick(400, 1/120); 0`);
      const fit = await evaluate('sway.braOnSkin()'), bra = await evaluate('sway.bra()');
      hanging ??= bra; fit0 ??= fit;
      console.log(g.padEnd(12), id.padEnd(7), JSON.stringify(fit), JSON.stringify(bra.support));
      assert.deepEqual(bra, hanging, `${g} ${id}: the upper garment must fit the chest as with the arms hanging`);
      assert.ok(fit.deepest >= Math.min(fit0.deepest, -1.5), `${g} ${id}: cloth under the skin (${JSON.stringify(fit)}, hanging ${JSON.stringify(fit0)})`);
      assert.ok(fit.strapP95 <= fit0.strapP95 + 3, `${g} ${id}: the straps stand off the shoulders (${JSON.stringify(fit)}, hanging ${JSON.stringify(fit0)})`);
    }
  }
  // each pose over three stances: the default outfit on the skin (as near it as with the arms hanging), the bra on it
  await evaluate(`__lab.setArms('down'); click('#garments [data-v="triangle"]'); 0`); await outfit('sport-briefs', 'sheer-stockings', 'none');
  for (const stance of ['natural', 'sway', 'cross']) {
    await evaluate(`sway.stance(${JSON.stringify(stance)}); __lab.setArms('down'); __lab.tick(200, 1/120); 0`);
    const hanging = {}; for (const g of ['sport-briefs', 'sheer-stockings']) hanging[g] = await evaluate(`sway.fit(${JSON.stringify(g)})`);
    for (const id of arms.slice(1)) {
      await evaluate(`__lab.setArms(${JSON.stringify(id)}); __lab.tick(200, 1/120); 0`);
      const fits = {}; for (const g of ['sport-briefs', 'sheer-stockings']) fits[g] = await evaluate(`sway.fit(${JSON.stringify(g)})`);
      const top = await evaluate('sway.braOnSkin()');
      console.log(stance.padEnd(8), id.padEnd(7), JSON.stringify(fits), 'bra', JSON.stringify(top));
      for (const [g, f] of Object.entries(fits)) assert.ok(near(f, hanging[g]), `${stance} ${id}: ${g} passes under the skin or stands off it`);
      assert.ok(top.deepest >= -1.5, `${stance} ${id}: bra cloth under the skin (${JSON.stringify(top)})`);
    }
  }
  await evaluate(`__lab.setArms('down'); 0`);
  // ?arms=<id> opens in it, with ?stance= too
  for (const id of arms) {
    await call('Page.navigate', { url: url + (url.includes('?') ? '&' : '?') + 'arms=' + id + '&stance=cross' });
    for (const end = Date.now() + 45000; !await evaluate('Boolean(window.__lab)');) { assert.ok(Date.now() < end, id + ': the page did not load'); await pause(100); }
    await evaluate('stepScreen(); 0');
    assert.equal(await evaluate(`__lab.params.arms + "/" + (__lab.humanData.arms ?? "down") + "/" + document.querySelector('#arms [aria-pressed=true]')?.dataset.v + "/" + __lab.params.stance`), `${id}/${id}/${id}/cross`, '?arms=' + id + '&stance=cross must open in them');
  }
  // ?stance=<id> opens in each
  for (const id of ids) {
    await call('Page.navigate', { url: url + (url.includes('?') ? '&' : '?') + 'stance=' + id });
    for (const end = Date.now() + 45000; !await evaluate('Boolean(window.__lab)');) { assert.ok(Date.now() < end, id + ': the page did not load'); await pause(100); }
    await evaluate('stepScreen(); 0');
    assert.equal(await evaluate(`__lab.params.stance + "/" + (__lab.humanData.stance ?? "natural") + "/" + document.querySelector('#stances [aria-pressed=true]')?.dataset.v`), `${id}/${id}/${id}`, '?stance=' + id + ' must open in it');
  }
  assert.deepEqual(errors, [], 'page errors');
  console.log('ok');
} finally {
  socket?.close(); browser.kill(); await Promise.race([exited, pause(3000).then(() => browser.kill('SIGKILL'))]); await rm(profile, { recursive: true, force: true, maxRetries: 3 });
}
