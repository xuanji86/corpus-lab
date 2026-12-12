// The moving picture's quality on a slow device (app/loop.js: pace), in the running preview: node tools/check-pace.mjs [URL]
//   - with a mouse it is off: the drawing buffer keeps its size while the view moves;
//   - with ?adapt=1 (every frame counts as slow) the moving quality steps down to the last step while the view moves:
//     fewer pixels, then no ambient occlusion; a moment after it stops the whole picture is drawn again; the next
//     movement starts at the step it had reached.
// Requires Node 22+ and a local Chrome.
import assert from 'node:assert/strict';
import { checkStudio } from './studio-check.mjs';
import { AWAKE } from './chrome.mjs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';

const url = process.argv.slice(2).find(x=>!x.startsWith('--')) ?? 'http://localhost:5178/';
const profile = await mkdtemp(path.join(tmpdir(), 'corpus-pace-'));
const exe = process.env.CHROME_PATH ?? (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'google-chrome');
const browser = spawn(exe, ['--headless', ...AWAKE, ...(process.env.CI ? ['--use-angle=swiftshader'] : []), '--no-first-run', '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'], { stdio: 'ignore' });
const exited = once(browser, 'close');
// the headless Chrome goes with this process however it ends (an interrupt, a kill, a hang on the way out)
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => { browser.kill('SIGKILL'); process.exit(1); });
process.on('exit', () => { if (browser.exitCode === null && browser.signalCode === null) browser.kill('SIGKILL'); });
setTimeout(() => { console.error('check-pace: timed out'); process.exit(1); }, process.env.CI ? 360000 : 120000).unref();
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
  const open = async extra => {
    await call('Page.navigate', { url: extra ? url + (url.includes('?') ? '&' : '?') + extra : url });
    for (const end = Date.now() + 45000; !await evaluate('Boolean(window.__lab)');) { assert.ok(Date.now() < end, 'Model failed to load. ' + errors.join('; ')); await pause(100); }
    await evaluate('document.querySelector("#closePanel").click(); 0');
    // loaded and settled: nothing drawn for a while
    for (let frames = -1, end = Date.now() + 30000; ;) {
      const now = await evaluate('__lab.renderer.info.render.frame');
      if (now === frames) break;
      assert.ok(Date.now() < end, 'the picture never came to rest'); frames = now; await pause(400);
    }
  };
  // zoom in and out with the wheel, a notch every frame (the camera alone moves: nothing for the page to compute),
  // and read the state in that last frame
  const state = '(() => { const l = __lab; return { ...l.pace, triangles:l.body.children[0].geometry.index.count/3, width: l.renderer.domElement.width, ao: l.gtao.enabled }; })()';
  const move = frames => evaluate(`new Promise(done => { let i = 0; (function frame() {
    if (i === ${frames}) return done(${state});
    document.getElementById('scene').dispatchEvent(new WheelEvent('wheel', { clientX: 60, clientY: 400, deltaY: i++ % 40 < 20 ? -30 : 30, bubbles: true, cancelable: true }));
    requestAnimationFrame(frame);
  })(); })`);

  await open();
  if (!process.argv.includes('--studio')) {
    const plain = await evaluate(state), turned = await move(40);
    assert.equal(plain.on, false, 'with a mouse the picture keeps its quality');
    assert.deepEqual([turned.width, turned.ao, turned.moving], [plain.width, plain.ao, 0], 'the drawing buffer must not change while the view moves');
  }
  console.log('studio',await evaluate('('+checkStudio.toString()+')()'));
  await open(); // fresh page, same isolated Chrome profile and localStorage
  console.log('studio reload',await evaluate('('+checkStudio.toString()+')(true)'));
  // Download the actual file, then restore one missing record into the
  // isolated profile. The damaged record must not poison the whole backup.
  await call('Page.setDownloadBehavior',{behavior:'allow',downloadPath:profile});
  await evaluate('document.querySelector("#exportTakes").click()');
  let backup;
  for(const end=Date.now()+10000;!backup && Date.now()<end;){
    backup=(await readdir(profile)).find(name=>/^corpus-.*\.json$/.test(name));
    if(!backup)await pause(50);
  }
  assert.ok(backup,'No studio backup downloaded. Check export validation and download URL.');
  const file=path.join(profile,backup);
  const {format,takes}=JSON.parse(await readFile(file,'utf8'));
  assert.equal(takes.length,8,'Export all intact records, skipping only the damaged pose');
  assert.deepEqual([...new Set(takes.map(t=>t.kind))].sort(),['model','motion','pose']);
  const {root}=await call('DOM.getDocument');
  const {nodeId}=await call('DOM.querySelector',{nodeId:root.nodeId,selector:'#takeFile'});
  await evaluate(`{const del=document.querySelector('#takes [aria-label="删除model"]');del.click();del.click()}`);
  assert.equal(await evaluate('document.querySelector("#takeCount").value'),'8');
  const upload=async path=>{
    await call('DOM.setFileInputFiles',{nodeId,files:[path]});
    await evaluate(`(async()=>{while(document.querySelector('#importTakes').disabled)await new Promise(requestAnimationFrame)})()`);
  };
  const malformed=path.join(profile,'partly-invalid.json');
  await writeFile(malformed,JSON.stringify({format,takes:[...takes,{...takes[0],data:null}]}));
  await upload(malformed);
  assert.equal(await evaluate('document.querySelector("#takeCount").value'),'8','Validate the entire backup before adding any records');
  assert.ok(await evaluate('document.querySelector("#backupStatus").textContent.includes("未导入")'));
  await upload(file);
  assert.equal(await evaluate('document.querySelector("#takeCount").value'),'9','Import must restore missing records once, preserving unrelated records');
  assert.ok(await evaluate('!!document.querySelector(\'#takes [aria-label="载入model"]\')'));
  console.log('backup',await evaluate('document.querySelector("#backupStatus").textContent'));
  if (!process.argv.includes('--studio')) {
    await open('adapt=1');
    const whole = await evaluate(state);
    assert.deepEqual([whole.on, whole.now, whole.moving, whole.ao], [true, 0, 0, true], 'it starts with the whole picture');
    const low = await move(120);
    console.log('moving', JSON.stringify(low));
    assert.equal(low.now, 3, 'slow frames must step the moving quality down to the last step');
    assert.ok(Math.abs(low.width / whole.width - .57) < .01 && low.ao === false, 'the last step draws .57 of the pixels a side, without ambient occlusion');
    await pause(700);
    const rest = await evaluate(state);
    assert.deepEqual([rest.now, rest.moving, rest.width, rest.ao], [0, 3, whole.width, true], 'at rest the whole picture is drawn again');
    assert.ok(low.triangles < .25 * whole.triangles && rest.triangles===whole.triangles, 'moving LOD must reduce triangles and restore the full mesh at rest');
    const again = await move(20);
    assert.deepEqual([again.now, again.width < whole.width], [3, true], 'the next movement starts at the step it had reached');
    await evaluate('__lab.pace.slow=100;0');
    const recovered=await move(260);
    console.log('recovered',JSON.stringify(recovered));
    assert.ok(recovered.moving===0 && recovered.ao && recovered.triangles===whole.triangles, 'four fast windows per step should restore motion quality');
  }
  assert.deepEqual(errors, [], 'page errors');
  console.log('ok');
} finally {
  socket?.close(); browser.kill(); await Promise.race([exited, pause(3000).then(() => browser.kill('SIGKILL'))]); await rm(profile, { recursive: true, force: true, maxRetries: 3 });
}
