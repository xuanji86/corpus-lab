// Every check, side by side: node tools/check.mjs [--browser] [--jobs N] [--list] [word...]
//   npm run check                    the checks that need no browser
//   npm run check:browser            the ones that drive the running preview (LAB_URL, default http://localhost:5178/)
//   npm run check -- stance legs     only the checks whose name contains one of the words (--list prints the names)
// While working on a change, run the checks it touches by name; the whole set is for the finished change.
// Each check is a process of its own (a browser check starts its own Chrome), so they do not share state. The ones
// that measure time (solo) run one at a time after the rest. A check that fails, or outlasts LIMIT, is reported with
// its output and the others go on; the run exits 1. Stopping the run stops every check and its Chrome.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';
import { STANCES, ARMS } from './body-pose.mjs';

const U = process.env.LAB_URL ?? 'http://localhost:5178/', N = U + '?stance=natural';
// name → what runs; the name is what a word on the command line is matched against. Long ones first.
const each = (flags, url, tag) => flags.map(f => [`interaction --${f} ${tag}`, `check-interaction.mjs ${url} --${f}`]);
const SETS = {
  node: [
    // a stance and an arm pose each: together they take longer than all the rest
    ...Object.keys(STANCES).map(s => [`stance ${s}`, `check-stance.mjs ${s}`]), ...Object.keys(ARMS).map(a => [`arms ${a}`, `check-arms.mjs ${a}`]),
    ['legs', 'check-legs.mjs'], ['body-styles', 'check-body-styles.mjs'],
    ['lower-tissue', 'check-lower-tissue.mjs'], ['cup-sizes', 'check-cup-sizes.mjs'], ['cup-contact', 'check-cup-contact.mjs'],
    ['physics', 'check-physics.mjs'], ['cloth', 'check-cloth.mjs'], ['areola', 'check-areola.mjs'],
    ['geometry', 'check-geometry.mjs'], ['hosiery-cuts', 'check-hosiery-cuts.mjs'], ['wrist', 'check-wrist.mjs'], ['arm-rig', 'check-arm-rig.mjs'], ['arm-limits', 'check-arm-limits.mjs'], ['arm-drag', 'check-arm-drag.mjs'], ['leg-pose', 'check-leg-pose.mjs'], ['lips', 'check-lips.mjs'], ['shared-hand', 'check-shared-hand.mjs'], ['hand-contact', 'check-hand-contact.mjs'],
    ['pelvis', 'check-pelvis.py'], ['webkit-step', 'check-webkit-step.mjs', 'solo'],
  ],
  browser: [
    ['keep-undressed natural', `check-keep-undressed.mjs ${N}`], ['keep-undressed sway', `check-keep-undressed.mjs ${U}`],
    ['interaction natural', `check-interaction.mjs ${N}`], ['interaction sway', `check-interaction.mjs ${U}`],
    ['wardrobe-damage natural', `check-wardrobe-damage.mjs ${N}`], ['reaction --legs natural', `check-reaction.mjs ${N} --legs`],
    ['sway', `check-sway.mjs ${U}`], ...each(['hand-surface', 'pinch-surface'], N, 'natural'),
    ['soft-lower natural', `check-soft-lower.mjs ${N}`], ['soft-lower --no-pull sway', `check-soft-lower.mjs ${U} --no-pull`],
    ['reaction natural', `check-reaction.mjs ${N}`], ['reaction sway', `check-reaction.mjs ${U}`],
    ['feet natural', `check-feet.mjs ${N}`], ['feet sway', `check-feet.mjs ${U}`],
    ...each(['garment-shell', 'legwear', 'tip-lift', 'pantyhose', 'pinch-pose', 'sizing-fit'], N, 'natural'),
    ...each(['garment-shell', 'legwear', 'pantyhose', 'sizing-fit'], U, 'sway'),
    ['sound natural', `check-sound.mjs ${N}`], ['hosiery natural', `check-hosiery.mjs ${N}`], ['shadows natural', `check-shadows.mjs ${N}`],
    ['arm-drag', `check-arm-drag-page.mjs ${U}`], ['lips', `check-lips-page.mjs ${U}`], ['leg-drag', `check-leg-drag-page.mjs ${U}`],
    ['pace', `check-pace.mjs ${U}`, 'solo'],
  ],
};
const LIMIT = 20 * 60e3; // lazy: one limit for every check; give a check its own when one legitimately needs longer

const args = process.argv.slice(2), flag = f => { const i = args.indexOf(f); return i < 0 ? null : args.splice(i, 1 + (f === '--jobs'))[1] ?? true; };
const browser = flag('--browser'), list = flag('--list'), cores = availableParallelism();
const jobs = +(flag('--jobs') ?? Math.max(2, Math.floor(cores / 2)));
const set = SETS[browser ? 'browser' : 'node'], picked = args.length ? set.filter(([name]) => args.some(w => name.includes(w))) : set;
if (list) { for (const [name, cmd] of set) console.log(name.padEnd(34) + cmd); process.exit(0); }
if (!picked.length) { console.error(`No check is named like ${args.join(', ')}. Names: ${set.map(c => c[0]).join(', ')}`); process.exit(2); }

const tools = fileURLToPath(new URL('.', import.meta.url)), running = new Set(), failed = [], times = [];
// a Chrome started without AWAKE stops when the display sleeps (chrome.mjs): the check hangs, or its gestures do nothing
const asleep = browser ? [...new Set(set.map(c => c[1].split(' ')[0]))].filter(file => !readFileSync(tools + file, 'utf8').includes('...AWAKE')) : [];
if (asleep.length) { console.error(`${asleep.join(', ')}: Chrome is started without ...AWAKE (tools/chrome.mjs) and stops when the display sleeps. Import AWAKE and put ...AWAKE among the arguments Chrome is started with.`); process.exit(2); }
const stop = () => { for (const child of running) try { process.kill(-child.pid, 'SIGKILL'); } catch {} };
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => { stop(); process.exit(1); });
process.on('exit', stop);

const run = ([name, cmd]) => new Promise(done => {
  const [file, ...rest] = cmd.split(' '), t = performance.now();
  // a process group of its own: stopping the check takes its Chrome along
  const child = spawn(file.endsWith('.py') ? 'python3' : process.execPath, [tools + file, ...rest], { cwd: tools + '..', detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '', late = false;
  child.stdout.on('data', d => out += d); child.stderr.on('data', d => out += d);
  running.add(child);
  const limit = setTimeout(() => { late = true; try { process.kill(-child.pid, 'SIGKILL'); } catch {} }, LIMIT);
  child.on('close', code => {
    clearTimeout(limit); running.delete(child);
    const s = (performance.now() - t) / 1e3, ok = code === 0 && !late;
    times.push([s, name]); if (!ok) failed.push(name);
    console.log(`── ${name}  ${s.toFixed(0)} s  ${ok ? 'ok' : late ? `FAILED: still running after ${LIMIT / 60e3} minutes, stopped` : 'FAILED'}\n${out.trimEnd()}\n`);
    done();
  });
});
const pool = async (checks, n) => { const queue = [...checks]; await Promise.all(Array.from({ length: n }, async () => { while (queue.length) await run(queue.shift()); })); };

const start = performance.now();
await pool(picked.filter(c => c[2] !== 'solo'), jobs);
await pool(picked.filter(c => c[2] === 'solo'), 1);
const wall = (performance.now() - start) / 1e3, sum = times.reduce((a, [s]) => a + s, 0);
console.log(`${picked.length} checks in ${(wall / 60).toFixed(1)} min (${(sum / 60).toFixed(1)} min one after another, ${jobs} at a time); slowest: ${times.sort((a, b) => b[0] - a[0]).slice(0, 3).map(([s, n]) => `${n} ${s.toFixed(0)} s`).join(', ')}`);
if (failed.length) { console.error(`FAILED: ${failed.join(', ')}\nRun one again alone: node tools/check.mjs${browser ? ' --browser' : ''} "<name>"`); process.exitCode = 1; }
