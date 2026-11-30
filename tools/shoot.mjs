// Fixed-view screenshots for before/after comparison. With the preview running:
//   node tools/shoot.mjs [http://localhost:5178/] [outDir=.shots/views] [pose]
// Requires Node 22+ and a local Chrome (CHROME_PATH overrides the binary).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';

const [url = 'http://localhost:5178/', out = '.shots/views'] = process.argv.slice(2);
const desktop = { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false }, phone = { width: 390, height: 844, deviceScaleFactor: 2, mobile: true };
const tablet = { width: 900, height: 800, deviceScaleFactor: 2, mobile: false };
const panelEnd = 'document.querySelector("#panel .scroll").scrollTop=1e5', panelTop = 'document.querySelector("#panel .scroll").scrollTop=0';
// [file, viewport, page script run before the capture]
const VIEWS = [
  ['ui-desktop', desktop, ''],
  ['ui-desktop-end', desktop, panelEnd],
  ['ui-desktop-build', desktop, panelTop + '; click("[data-tab=build]")'],
  ['ui-desktop-top', desktop, 'click("[data-tab=topWear]")'],
  ['ui-desktop-lower', desktop, 'click("[data-tab=lowerWear]")'],
  ['ui-desktop-strain', desktop, 'click("[data-tab=form]"); strainMode.click()'],
  ['ui-tablet', tablet, 'surfaceMode.click()'],
  ['full-front', desktop, 'closePanel.click(); click("[data-frame=full]"); click("[data-view=front]")'],
  ['full-back', desktop, 'click("[data-view=back]")'],
  ['upper-front', desktop, 'click("[data-frame=upper]"); click("[data-view=front]")'],
  ['upper-side', desktop, 'click("[data-view=side]")'],
  ['detail', desktop, 'click("[data-view=detail]")'],
  ['detail-sidelight', desktop, 'sideLight.click()'],
  ['lower-front', desktop, 'sideLight.click(); click("[data-frame=lower]"); click("[data-view=front]")'],
  ['ui-phone', phone, 'click("[data-frame=full]"); click("[data-view=front]"); panelToggle.click()'],
  ['ui-phone-top', phone, 'click("[data-tab=topWear]")'],
  ['ui-phone-closed', phone, 'closePanel.click()'],
  ['ui-phone-lower', phone, 'click("[data-tab=lowerWear]")'],
  // The garment is dropped last: the remaining views show bare skin.
  ['bare-detail', desktop, 'closePanel.click(); click("[data-view=detail]"); __lab.bra.release(); __lab.tick(600, 1/120)'],
  ['bare-detail-sidelight', desktop, 'sideLight.click()'],
  ['bare-upper-side', desktop, 'sideLight.click(); click("[data-frame=upper]"); click("[data-view=side]")'],
  ['ui-phone-bare', phone, 'click("[data-frame=full]"); click("[data-view=front]")'],
];

// The standing pose of every body style: full figure, joints, hands and feet up close,
// both hosiery types and bare skin. Cameras aim at the body's landmarks, so a new
// stance keeps them on target.   node tools/shoot.mjs <url> <outDir> pose
const aim = (target, yaw, pitch, dist) => `(()=>{const L=__lab.humanData.landmarks,c=__lab.camera,t=${target},y=${yaw}*Math.PI/180,p=${pitch}*Math.PI/180;
  c.position.set(t[0]+${dist}*Math.sin(y)*Math.cos(p),t[1]+${dist}*Math.sin(p),t[2]+${dist}*Math.cos(y)*Math.cos(p));c.lookAt(...t);c.updateMatrixWorld();})()`;
const middle = (a, b) => `L.${a}.position.map((v,i)=>(v+L.${b}.position[i])/2)`;
const knees = middle('leftKnee', 'rightKnee'), ankles = middle('leftAnkle', 'rightAnkle'), thighs = '[0,(L.leftHip.position[1]+L.leftKnee.position[1])/2,.03]';
const hand = 'L.leftWrist.position.map((v,i)=>v+(i===1?-.07:0))', pick = (group, id) => `click('#${group} [data-v="${id}"]')`;
const POSE = [];
for (const s of ['standard', 'full', 'mature']) POSE.push(
  [s + '-full-front', desktop, `${pick('bodyStyles', s)}; closePanel.click(); click("[data-frame=full]"); click("[data-view=front]")`, 2500],
  [s + '-full-side', desktop, 'click("[data-view=side]")'], [s + '-full-back', desktop, 'click("[data-view=back]")'],
  [s + '-legs-front', desktop, aim(knees, 0, 3, 1.25)], [s + '-legs-back', desktop, aim(knees, 180, 3, 1.25)],
  [s + '-crotch', desktop, aim(thighs, 0, -12, .75)], [s + '-knees-side', desktop, aim(knees, 90, 0, .8)],
  [s + '-feet', desktop, aim(ankles, 20, 25, .7)], [s + '-feet-top', desktop, aim(ankles, 0, 80, .8)],
  [s + '-hand-side', desktop, aim(hand, 90, 0, .45)], [s + '-hand-front', desktop, aim(hand, 0, 0, .5)], [s + '-hand-back', desktop, aim(hand, 180, 0, .5)],
  [s + '-armpit', desktop, aim('[.12,.28,0]', 60, -5, .7)]);
POSE.push(
  ['pantyhose-front', desktop, `${pick('bodyStyles', 'standard')}; ${pick('hoseChoices', 'pantyhose-01')}; click("[data-view=front]")`, 2500],
  ['pantyhose-crotch', desktop, aim(thighs, 0, -12, .75)], ['pantyhose-back', desktop, aim(knees, 180, 3, 1.25)],
  ['stockings-belt', desktop, `${pick('hoseChoices', 'sheer-stockings')}; ${pick('beltChoices', 'suspender-belt')}; ` + aim(thighs, 35, 0, 1.1)],
  ['stockings-belt-back', desktop, aim(thighs, 180, 0, 1.1)],
  ['full-pantyhose', desktop, `${pick('bodyStyles', 'full')}; ${pick('beltChoices', 'none')}; ${pick('hoseChoices', 'pantyhose-01')}`, 2500],
  ['full-pantyhose-crotch', desktop, aim(thighs, 0, -12, .75)],
  ['bare-front', desktop, `${pick('bodyStyles', 'standard')}`, 2500],
  ['bare-front', desktop, '__lab.bra.release(); __lab.tick(600, 1/120); click("[data-view=front]")'],
  ['bare-armpit', desktop, aim('[.13,.26,0]', 55, -5, .7)]);
const shots = process.argv[4] === 'pose' ? POSE : VIEWS;

const profile = await mkdtemp(path.join(tmpdir(), 'corpus-shoot-'));
const exe = process.env.CHROME_PATH ?? (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'google-chrome');
const browser = spawn(exe, ['--headless', '--no-first-run', '--hide-scrollbars', '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'], { stdio: 'ignore' });
const exited = once(browser, 'close');
try {
  let port;
  for (let attempt = 0; attempt < 100 && !port; attempt++) {
    try { port = (await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]; } catch { await pause(50); }
  }
  assert.ok(port, 'Chrome did not open its debugging socket');
  const pages = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
  const socket = new WebSocket(pages.find(p => p.type === 'page').webSocketDebuggerUrl);
  await once(socket, 'open');
  const pending = new Map(); let seq = 0;
  socket.addEventListener('message', ({ data }) => { const reply = JSON.parse(data), resolve = pending.get(reply.id); if (resolve) { pending.delete(reply.id); resolve(reply); } });
  async function call(method, params = {}) {
    const id = ++seq, result = new Promise(resolve => pending.set(id, resolve));
    socket.send(JSON.stringify({ id, method, params })); const reply = await result;
    if (reply.error) throw Error(method + ': ' + reply.error.message); return reply.result;
  }
  async function evaluate(expression) {
    const result = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  }
  await call('Page.enable'); await call('Runtime.enable');
  await call('Emulation.setDeviceMetricsOverride', desktop);
  await call('Page.navigate', { url });
  for (const deadline = Date.now() + 45000; !await evaluate('Boolean(window.__lab) && document.getElementById("loading").hidden');) {
    assert.ok(Date.now() < deadline, 'Model failed to load from ' + url); await pause(100);
  }
  await evaluate('window.click = selector => document.querySelector(selector).click(); 0');
  await mkdir(out, { recursive: true });
  for (const [name, viewport, script, settle = 400] of shots) {
    await call('Emulation.setDeviceMetricsOverride', viewport); await pause(250); // the breakpoint listener reopens or closes the panel
    await evaluate(script + '; 0'); await pause(settle); // layout, ResizeObserver, texture decodes and body-style loads
    await evaluate('__lab.tick(240, 1/120); 0'); await pause(150); await evaluate('__lab.tick(2, 1/120); 0');
    const { data } = await call('Page.captureScreenshot', { format: 'png' });
    await writeFile(path.join(out, name + '.png'), Buffer.from(data, 'base64'));
    console.log(path.join(out, name + '.png'));
  }
} finally {
  browser.kill(); await exited; await rm(profile, { recursive: true, force: true, maxRetries: 3 });
}
