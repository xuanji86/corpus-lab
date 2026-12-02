// With the preview running: node tools/check-interaction.mjs [http://localhost:5178/]
// The default replay (bounce, whole hand, two-finger squeezes, press, pull) runs on a 32D, the size the page
// opens at, and on a 36D, each set through the panel.
// Add --hand-surface for the independent full glove / torso mesh intersection suite.
// Add --pinch-surface to check those same drawn skin and garment surfaces against the two-finger glove.
// Add --legwear to test waistband and hosiery pulls and check the knees, hips and feet. The local pull
// measures how far the drawn cloth moves away from the grip and on the other leg: that is the cloth's
// own locality, so the legs' pull reaction is switched off for that pull (__lab.reflex.enabled = false;
// tools/check-reaction.mjs checks the cloth on the reacting legs). The cuff slides and coverage keep it on.
// Add --pinch-pose to inspect both two-finger grips from the front and side at three closure levels.
// Add --garment-shell to audit the outside, lining and rolled hems before and after removal.
// HAND_SCREENSHOTS saves the checked hand poses as PNGs.
// Node 20+ and a system Chrome/Chromium. Set CHROME_PATH to select a different binary.
import assert from 'node:assert/strict';
import { AWAKE } from './chrome.mjs';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { handSurfaceSample } from './hand-surface.mjs';
import { pinchPoseSample,visibleGloveMesh } from './pinch-pose.mjs';
import {pantyhoseTrial} from './pantyhose-check.mjs';
import {setupLegwearProbe} from './legwear-check.mjs';
import {cuffPressureTrial} from './cuff-pressure-check.mjs';
import { measureGarmentShell, measureCoveredCups } from './garment-shell.mjs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';

const url = process.argv.slice(2).find(arg => !arg.startsWith('--')) || 'http://localhost:5178/';
const executable = process.env.CHROME_PATH || (process.platform === 'darwin'
  ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'google-chrome');
const profile = await mkdtemp(path.join(tmpdir(), 'corpus-test-'));
const chrome = spawn(executable, ['--headless', ...AWAKE, '--disable-background-networking', '--no-first-run',
  '--remote-debugging-pipe', '--user-data-dir=' + profile, 'about:blank'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
const pending = new Map();
let next = 0, buffer = '';
const stopped = new Promise(resolve => chrome.on('close', resolve));
// lazy: ANSWER (ms), what one call may take; the longest step of a loaded suite takes well under a minute. A call Chrome
// never answers (or a Chrome that does not stop) fails here, naming it, instead of waiting out the suite's 20 minutes.
const ANSWER = 180e3;
chrome.on('error', error => { for (const task of pending.values()) task.reject(error); });
chrome.on('close', () => { for (const task of pending.values()) task.reject(new Error('Chrome closed before returning a result')); });
chrome.stdio[4].setEncoding('utf8').on('data', chunk => {
  buffer += chunk;
  let end;
  while ((end = buffer.indexOf('\0')) >= 0) {
    const message = JSON.parse(buffer.slice(0, end)); buffer = buffer.slice(end + 1);
    const call = pending.get(message.id);
    if (!call) continue;
    pending.delete(message.id);
    if (message.error) call.reject(new Error(message.error.message));
    else call.resolve(message.result);
  }
});
function send(method, params = {}, sessionId) {
  return new Promise((resolve, reject) => {
    const id = ++next; pending.set(id, { resolve, reject });
    setTimeout(() => { if (pending.delete(id)) reject(new Error(`Chrome did not answer ${method} ${JSON.stringify(params).slice(0, 300)} in ${ANSWER / 1000} s`)); }, ANSWER).unref();
    chrome.stdio[3].write(JSON.stringify({ method, params, id, sessionId }) + '\0');
  });
}

// These observations run in the actual page. Input events travel through Chrome's mouse dispatcher.
function observation(hz,findMesh) {
  const lab = window.__lab, s = lab.soft, cloth = lab.bra;
  const canvas = document.querySelector('#scene'), box = canvas.getBoundingClientRect();
  const glove = lab.camera.parent.getObjectByName('Examination glove');
  const surfaces = {cloth:lab.camera.parent.getObjectByName('Garment outer fabric')};
  lab.camera.parent.traverseVisible(mesh => {
    if (mesh.geometry?.hasAttribute('aMask')) surfaces.skin = mesh;
  });
  function overlap(mesh, contacts) {
    if (!mesh?.visible) throw new Error('Missing the visible subdivided contact surface.');
    const position = mesh.geometry.getAttribute('position'), world = new lab.THREE.Vector3();
    let deepest = 0;
    for (let i = 0; i < position.count; i++) {
      world.fromBufferAttribute(position,i).applyMatrix4(mesh.matrixWorld);
      for (const pad of contacts) {
        const d2 = world.distanceToSquared(pad);
        if (d2 < pad.r*pad.r) deepest = Math.max(deepest,pad.r-Math.sqrt(d2));
      }
    }
    return 1000*deepest;
  }
  lab.tick(1, 1 / 120);
  const candidates = [...s.active].filter(i => s.g.side[i] > 0 && s.g.mob[i] > .7).sort((a, b) => s.depth[b] - s.depth[a]);
  function target(kind) {
    for (const v of candidates) {
      const q = new lab.THREE.Vector3().fromArray(s.pos, 3 * v).project(lab.camera);
      const x = Math.round(box.x + .5 * (1 + q.x) * box.width), y = Math.round(box.y + .5 * (1 - q.y) * box.height);
      if (document.elementFromPoint(x, y) === canvas && lab.pickAt(x, y)?.kind === kind) return { x, y };
    }
    throw new Error('No visible mobile surface for ' + kind);
  }
  function change(a, b, vertices) {
    let peak2 = 0;
    for (const v of vertices) {
      const k = 3 * v;
      peak2 = Math.max(peak2, (a[k] - b[k]) ** 2 + (a[k + 1] - b[k + 1]) ** 2 + (a[k + 2] - b[k + 2]) ** 2);
    }
    return 1000 * Math.sqrt(peak2);
  }
  const clothVertices = Array.from({ length: cloth.n }, (_, i) => i);
  let restCloth, restSkin, restWorld, peakTip = 0, peakVolumeError = 0;
  const chestVolume = { 1:s.volume(1,s.g.base,s.origin[1]), [-1]:s.volume(-1,s.g.base,s.origin[-1]) };
  const offset = 3 * s.g.tip[1], step = s.step.bind(s);
  s.step = (...args) => {
    const changed = step(...args);
    peakTip = Math.max(peakTip, 1000 * Math.hypot(s.disp[offset], s.disp[offset + 1], s.disp[offset + 2]));
    if (s.squeeze) {
      const side=s.squeeze.side, rest=s.restVolume[side];
      peakVolumeError=Math.max(peakVolumeError,Math.abs((s.volume(side,s.local,s.origin[side])-rest)/(rest-chestVolume[side])));
    }
    return changed;
  };
  const events = [];
  for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'gotpointercapture', 'lostpointercapture']) {
    canvas.addEventListener(type, e => events.push({ type, x: e.clientX, y: e.clientY, buttons: e.buttons,
      id: e.pointerId, captured: canvas.hasPointerCapture(e.pointerId), pins: cloth.pins?.length ?? 0 }));
  }
  window.replay = {
    target, events,
    advance(seconds) { lab.tick(Math.round(hz * seconds), 1 / hz); },
    rest() { peakTip = 0; peakVolumeError=0; restSkin = s.local.slice(); restWorld = s.pos.slice(); restCloth = cloth.pos.slice(); },
    hold() {
      const grip = s.squeeze;
      if (!grip?.wholeHand) return null;
      const skinned = findMesh(glove);
      const roles = grip.contacts.map(c => c.role);
      const points = Object.fromEntries(grip.contacts.map(c => [c.role, c.vertex]));
      const travel = Object.fromEntries(grip.contacts.map(c => [c.role, change(s.pos, restWorld, [c.vertex])]));
      function span(pointsArray,a,b) {
        const i = 3*points[a], j = 3*points[b];
        return Math.hypot(pointsArray[i]-pointsArray[j],pointsArray[i+1]-pointsArray[j+1],pointsArray[i+2]-pointsArray[j+2]);
      }
      const fingers = ['index','middle','ring','pinky'];
      const closing = 1000 * fingers.reduce((sum, f) => sum + span(restWorld,'thumb',f) - span(s.pos,'thumb',f), 0) / fingers.length;
      const right = new lab.THREE.Vector3(1,0,0).applyQuaternion(lab.camera.quaternion);
      const palm = new lab.THREE.Vector3().fromArray(s.pos, 3*points.palm);
      const pad = grip.contacts.find(c => c.role === 'palm');
      const visibleHand = skinned?.isSkinnedMesh && skinned.visible;
      const visualError = visibleHand ? Math.max(...grip.contacts.map(c => {
        const marker = skinned.getObjectByName(c.role + ' pad');
        if (!marker) throw new Error('Missing rendered pad on ' + c.role);
        return 1000 * marker.getWorldPosition(new lab.THREE.Vector3()).distanceTo(c);
      })) : null;
      return { roles, unique:new Set(Object.values(points)).size, amount:grip.amount, closing, travel, visualError,
        clothOverlap:overlap(surfaces.cloth,grip.contacts), skinOverlap:overlap(surfaces.skin,grip.contacts),
        palmScreen:1000*palm.dot(right), padScreen:1000*right.dot(pad) };
    },
    squeeze() {
      if (!s.squeeze) return null;
      const { contacts, tangent } = s.squeeze;
      if (contacts.length !== 2) throw new Error('A squeeze must have two fingertips.');
      const axis = tangent.x === undefined ? tangent : [tangent.x, tangent.y, tangent.z];
      const [thumb, finger] = contacts.map(c => 3 * c.vertex);
      function projected(offset, points) {
        return axis[0] * points[offset] + axis[1] * points[offset+1] + axis[2] * points[offset+2];
      }
      // A moving cursor or a pair of converging helper markers cannot satisfy
      // this check: both sampled particles of the simulated surface must move.
      const left = 1000 * (projected(thumb,s.pos) - projected(thumb,restWorld));
      const right = 1000 * (projected(finger,restWorld) - projected(finger,s.pos));
      const hand = findMesh(glove);
      if (!hand) throw new Error('Cannot measure the grip window without a visible glove surface.');
      const mid = new lab.THREE.Vector3().addVectors(contacts[0], contacts[1]).multiplyScalar(.5);
      const ray = new lab.THREE.Raycaster();
      ray.setFromCamera(mid.clone().project(lab.camera), lab.camera);
      // The child depth prepass never contributes colour. Intersect only the
      // posed glove triangles; positive depth means they hide the contact.
      const hit = ray.intersectObject(hand, false)[0];
      const occlusion = hit ? 1000 * (mid.distanceTo(ray.ray.origin) - hit.distance) : null;
      const tipRadius = 1000 * Math.min(contacts[0].r, contacts[1].r);
      return { thumb:left, finger:right, closing:left+right, occlusion, tipRadius };
    },
    read() {
      return { skin: change(s.local, restSkin, s.active), cloth: change(cloth.pos, restCloth, clothVertices), peakVolumeError,
        trunk: lab.motion.y * 1000, peakTip, contact: Boolean(s.pusher), squeezing: Boolean(s.squeeze), glove: glove?.visible === true, attached: cloth.attached.every(Boolean), intact: cloth.state === 'on' };
    }
  };
}

async function surfaceTrial({cup,side,pinchSurface=false,band}, evaluate, call) {
  await evaluate((band ? 'document.querySelector(\'#bands [data-v="' + band + '"]\').click();' : '') +
    'document.querySelector("#closePanel").click(); document.querySelector("[data-view=detail]").click();' +
    'document.querySelector("#cups [data-v=' + cup + ']").click(); window.surfaceFrame()');
  for (let i=0;i<60 && !await evaluate('document.querySelector("#stage").clientWidth===1080');i++) await pause(25);
  await evaluate('window.surfaceFrame(); __lab.tick(32,1/60)');
  if (pinchSurface) await evaluate('document.querySelector("#toolSqueeze").click()');
  const base = await evaluate('(' + ((cup,side) => {
    const l=window.__lab, v=new l.THREE.Vector3().fromArray(l.soft.pos,3*l.soft.g.tip[side]);
    if (cup==='G') v.x += side*.013;
    v.project(l.camera);const r=document.querySelector('#scene').getBoundingClientRect();
    return {x:r.left+(1+v.x)*r.width/2,y:r.top+(1-v.y)*r.height/2};
  }).toString() + ')(' + JSON.stringify(cup) + ',' + side + ')');
  const mouse = (type,point) => call('Input.dispatchMouseEvent',{type,...point,button:'left',buttons:type==='mouseReleased'?0:1,clickCount:1});
  let start;
  for (const [dx,dy] of [[0,0],[-9,-12],[12,-14],[-18,14],[15,16],[28,0],[-21,24],[34,-22],[-29,-14],[30,20]]) {
    const pt={x:base.x+dx,y:base.y+dy};
    await mouse('mousePressed',pt);
    if (await evaluate(pinchSurface ? 'Boolean(__lab.soft.squeeze && !__lab.soft.squeeze.wholeHand)' : 'Boolean(__lab.soft.squeeze?.wholeHand)')) {start=pt;break;}
    await mouse('mouseReleased',pt);
  }
  assert.ok(start,'No '+(pinchSurface?'two-finger':'whole-hand')+' contact on the selected outer cup.');
  await evaluate('__lab.tick(40,1/60)');
  const results=[];
  for (const phase of ['hold','drag']) {
    if (phase==='drag') {
      for(let k=1;k<=5;k++) await mouse('mouseMoved',{x:start.x+side*26*k/5,y:start.y-25*k/5});
      await evaluate('__lab.tick(20,1/60)');
    }
    const m=await evaluate('('+handSurfaceSample.toString()+')()');
    const label=(pinchSurface?'pinch-':'')+(band??'')+cup+'-'+(side>0?'right':'left')+'-'+phase;
    if (process.env.HAND_SCREENSHOTS) {
      await mkdir(process.env.HAND_SCREENSHOTS,{recursive:true});
      const {data}=await call('Page.captureScreenshot',{format:'png'});
      await writeFile(path.join(process.env.HAND_SCREENSHOTS,label+'.png'),Buffer.from(data,'base64'));
    }
    const rnd=v=>Math.round(v*100)/100;
    if(process.env.HAND_GEOMETRY_LOG) console.log(label,JSON.stringify(m));
    console.log(label, Object.fromEntries(Object.entries(m.parts).map(([digit,d])=>[digit,[rnd(d.skin),rnd(d.cloth)]])), 'inverted faces',m.invertedFaces,'p99 edge stretch',rnd(m.p99Stretch),'visible fabric/skin pixels',m.exposedPixels,'largest patch',m.largestHole);
    results.push({label,...m});
  }
  const restingStep=await evaluate('(' + (() => {
    const l=window.__lab,s=l.soft; l.tick(120,1/120);
    let max=0;const before=new Float32Array(s.pos.length), step=s.step;
    s.step=function(...args) {
      before.set(this.pos);
      const changed=step.apply(this,args);
      for(const v of this.active) {
        const i=3*v;
        max=Math.max(max,(this.pos[i]-before[i])**2+(this.pos[i+1]-before[i+1])**2+(this.pos[i+2]-before[i+2])**2);
      }
      return changed;
    };
    try { l.tick(120,1/120); } finally {s.step=step;}
    return 1000*Math.sqrt(max);
  }).toString() + ')()');
  console.log(cup,side,'stationary hold, peak tissue travel per fixed step',restingStep.toFixed(3),'mm');
  assert.ok(restingStep<.5,'Stationary grasp keeps moving at '+restingStep.toFixed(3)+' mm per 120 Hz physics step.');
  return results;
}

async function garmentTrial(garment,evaluate,call) {
  await evaluate('document.querySelector("#garments [data-v='+garment+']").click();surfaceFrame();__lab.tick(10,1/120)');
  const measure=()=>evaluate('('+measureGarmentShell.toString()+')()');
  const worn=await measure();assert.equal(worn.id,garment);
  await evaluate('document.querySelector("#closePanel").click();document.querySelector("[data-view=detail]").click();surfaceFrame()');
  for(let i=0;i<60 && !await evaluate('document.querySelector("#stage").clientWidth===1080');i++) await pause(25);
  for (const cup of ['G','C']) {
    await evaluate('document.querySelector("#cups [data-v='+cup+']").click();surfaceFrame();__lab.tick(16,1/120)');
    const tips=await evaluate('('+measureCoveredCups.toString()+')()');
    assert.ok(tips.every(t=>t.expected>600 && t.exposed<=2),
      garment+' '+cup+': fitted cup faces cross the rendered skin between their corners. '+JSON.stringify(tips));
  }
  const pt=await evaluate('(' + (() => {
    const l=window.__lab,v=new l.THREE.Vector3().fromArray(l.soft.pos,3*l.soft.g.tip[1]).project(l.camera);
    const r=document.querySelector('#scene').getBoundingClientRect();
    return {x:r.left+(1+v.x)*r.width/2,y:r.top+(1-v.y)*r.height/2};
  }).toString()+')()');
  await call('Input.dispatchMouseEvent',{type:'mousePressed',...pt,button:'left',buttons:1,clickCount:1});
  await evaluate('__lab.tick(40,1/60)');
  const held=await evaluate('('+handSurfaceSample.toString()+')()');
  const crossing=Math.max(...Object.values(held.parts).map(p=>p.cloth));
  assert.ok(crossing<1,garment+': the hand penetrated face fabric, lining or hem by '+crossing.toFixed(2)+' mm.');
  await call('Input.dispatchMouseEvent',{type:'mouseReleased',...pt,button:'left',buttons:0,clickCount:1});
  await evaluate('__lab.tick(180,1/120)');
  await evaluate('__lab.bra.release(); __lab.tick(18,1/120)');
  const released=await measure();
  await evaluate('__lab.tick(360,1/120)');const dropped=await measure();
  for(const [pose,r] of Object.entries({worn,released,dropped})) {
    assert.ok(r.front===r.inside && r.hem>0 && r.unclosed===0, garment+' '+pose+': real fabric and lining must meet at each directed hem edge. '+JSON.stringify(r));
    assert.ok(r.min>.25 && r.max>1 && !r.wrongSide,garment+' '+pose+': fabric lost its material thickness or inverted its inside surface. '+JSON.stringify(r));
    if(pose==='worn')assert.ok(r.badNormal===0 && r.outerColor!==r.liningColor,garment+': the lining must carry its own inward normals and finish. '+JSON.stringify(r));
  }
  const floorY=await evaluate('__lab.bra.floorY ?? -.5');
  assert.ok(dropped.floor>=floorY-.00005,garment+': an actual shell layer passed through the floor.');
  assert.equal(dropped.state,'off');
  if(worn.closure==='pullover')assert.equal(released.open,false,'A pullover must keep its continuous band.');
  else assert.equal(released.open,true,'Rear fastener must release.');
  console.log(garment, worn.profile, [worn.min,worn.median,worn.max].map(v=>v.toFixed(2)).join(' / ')+' mm',
    'hem triangles worn / open',worn.hem,'/',released.hem,'unclosed edges',dropped.unclosed,'floor',dropped.floor.toFixed(4));
  return dropped;
}

async function pinchTrial(side, profile, evaluate, call) {
  await evaluate('document.querySelector("#closePanel").click();document.querySelector("[data-view=detail]").click();document.querySelector("#toolSqueeze").click();surfaceFrame()');
  for(let i=0;i<60 && !await evaluate('document.querySelector("#stage").clientWidth===1080');i++) await pause(25);
  // Fix the inspection camera before picking. The full side view uses a
  // raycastable point of its own, not a rotation of a front-only screenshot.
  const points=await evaluate('('+((side,profile)=>{
    const l=window.__lab,T=l.THREE,az=profile?Math.PI/2:.16;
    l.camera.position.set(.85*side*Math.sin(az),.30,.85*Math.cos(az));
    l.camera.lookAt(0,.27,0);l.camera.updateMatrixWorld();l.tick(32,1/60);
    const tip=new T.Vector3().fromArray(l.soft.pos,3*l.soft.g.tip[side]),v=new T.Vector3();
    const candidates=Array.from(l.soft.active).filter(i=>l.soft.g.side[i]===side && l.soft.g.mob[i]>.7)
      .sort((a,b)=>v.fromArray(l.soft.pos,3*a).distanceToSquared(tip)-v.fromArray(l.soft.pos,3*b).distanceToSquared(tip));
    const canvas=document.querySelector('#scene'),r=canvas.getBoundingClientRect(),points=[];
    for(const i of candidates){
      v.fromArray(l.soft.pos,3*i).project(l.camera);
      const x=Math.round(r.left+(1+v.x)*r.width/2),y=Math.round(r.top+(1-v.y)*r.height/2);
      if(document.elementFromPoint(x,y)===canvas && !points.some(p=>Math.hypot(p.x-x,p.y-y)<4))points.push({x,y});
      if(points.length>=40)break;
    }
    return points;
  }).toString()+')('+side+','+profile+')');
  const mouse=(type,pt)=>call('Input.dispatchMouseEvent',{type,...pt,button:'left',buttons:type==='mouseReleased'?0:1,clickCount:1});
  let seat;
  for(const p of points){
    await mouse('mousePressed',p);
    if(await evaluate('Boolean(__lab.soft.squeeze&&!__lab.soft.squeeze.wholeHand)')){seat=p;break;}
    await mouse('mouseReleased',p);
  }
  assert.ok(seat,'No visible two-finger tissue grip for side '+side+' / profile '+profile);
  const results=[];
  for(const [stage,steps] of [['open',0],['half',25],['closed',40]]){
    await evaluate('__lab.tick('+steps+',1/120)');
    const m=await evaluate('('+pinchPoseSample.toString()+')('+visibleGloveMesh.toString()+')');
    const label='pinch-'+(side>0?'right':'left')+'-'+(profile?'side':'front')+'-'+stage;
    if(process.env.HAND_GEOMETRY_LOG)console.log(label,JSON.stringify(m));
    console.log(label,'inverted faces',m.flipped,'crossed surfaces',Object.keys(m.crossings).join(',')||'none',
      'tissue gap',m.target.toFixed(1),'mm, rendered pad error',m.padError.toFixed(2),'mm');
    if(process.env.HAND_SCREENSHOTS){
      await mkdir(process.env.HAND_SCREENSHOTS,{recursive:true});
      const {data}=await call('Page.captureScreenshot',{format:'png'});
      await writeFile(path.join(process.env.HAND_SCREENSHOTS,label+'.png'),Buffer.from(data,'base64'));
    }
    results.push({label,...m});
  }
  await mouse('mouseReleased',seat);await evaluate('__lab.tick(2,1/120)');
  assert.equal(await evaluate('Boolean(__lab.soft.squeeze || __lab.camera.parent.getObjectByName("Examination glove").visible)'),false);
  return results;
}

async function legwearTrial(evaluate,call,hz,style) {
  const measurements=[];
  if(style) {
    await evaluate('document.querySelector("#bodyStyles [data-v='+style+']").click()');
    const deadline=Date.now()+20000;
    while(!await evaluate('__lab.humanData.styleId==='+JSON.stringify(style))) {
      if(Date.now()>deadline)throw new Error('Body style did not load: '+style);
      await pause(50);await evaluate('surfaceFrame()');
    }
  }
  await evaluate('document.querySelector("[data-tab=lowerWear]").click(); document.querySelector("#briefChoices [data-v=sport-briefs]").click(); document.querySelector("#hoseChoices [data-v=sheer-stockings]").click(); document.querySelector("#closePanel").click(); document.querySelector("#toolPinch").click(); document.querySelector("[data-frame=lower]").click();surfaceFrame();__lab.tick(4,1/60)');
  await evaluate('('+setupLegwearProbe.toString()+')()');
  const actualDyes=await evaluate(`(() => {
    const hose=__lab.legwear.get('sheer-stockings'), input=document.querySelector('#hoseDenier');
    input.value='10';input.dispatchEvent(new Event('input',{bubbles:true}));const low=hose.density.value;
    input.value='60';input.dispatchEvent(new Event('input',{bubbles:true}));const high=hose.density.value;
    input.value='20';input.dispatchEvent(new Event('input',{bubbles:true}));
    return {low,high,hasAlpha:hose.mesh.material.transparent};
  })()`);
  assert.ok(actualDyes.hasAlpha && actualDyes.high>actualDyes.low,'The stocking\'s denier must change the actual sheer material.');

  for(const id of ['briefs','hosiery']) {
    const group=id==='briefs'?'briefChoices':'hoseChoices',choice=id==='briefs'?'sport-briefs':'sheer-stockings';
    const read=()=>evaluate('wearProbe.read('+JSON.stringify(id)+')');
    const pt=await evaluate('wearProbe.target('+JSON.stringify(id)+')');
    const mouse=(type,points)=>call('Input.dispatchMouseEvent',{type,...points,button:'left',buttons:type==='mouseReleased'?0:1,clickCount:1});
    await evaluate('__lab.reflex.enabled=false');
    await mouse('mousePressed',pt);assert.ok((await read()).gripped,id+' must capture its own visible cloth.');
    const end={x:pt.x+34,y:pt.y-16};await mouse('mouseMoved',end);await evaluate('__lab.tick('+Math.round(hz*.5)+','+1/hz+')');
    const held=await read();
    assert.ok(held.peak>5&&held.strain>.015&&held.far<.15,id+': local pull failed to stretch actual rendered cloth. '+JSON.stringify(held));
    if(id==='hosiery')assert.ok(held.otherLeg<.1,'Pulling one stocking must leave the other leg at rest.');
    await mouse('mouseReleased',end);await evaluate('__lab.tick('+3*hz+','+1/hz+')');const rest=await read();
    assert.ok(!rest.gripped&&rest.active===0&&rest.peak<.35,id+': cloth did not settle onto its fitted rest surface. '+JSON.stringify(rest));
    await evaluate('__lab.reflex.enabled=true');
    const shots=id==='briefs'?[['waist',0],['waist',Math.PI],['waist',Math.PI/2]]:[['knee',0],['knee',Math.PI],['foot',.7],['foot',Math.PI]];
    for(const [part,az] of (hz===60?shots:[])){
      const m=await evaluate('wearProbe.mask('+[JSON.stringify(id),JSON.stringify(part),az].join(',')+')');
      assert.ok(m.total>1000 && m.largest<20 && m.count/m.total<.001, id+' '+part+': rendered body breaks through the fabric. '+JSON.stringify(m));
    }
    if(hz===60){
      const target=await evaluate('wearProbe.cuffTarget('+JSON.stringify(id)+')');
      await mouse('mousePressed',target);await evaluate('__lab.tick(24,1/120)');
      assert.ok(await evaluate('Boolean(__lab.legwear.get('+JSON.stringify(choice)+').cuff)'),id+': must grip the upper edge for a sustained downward pull.');
      for(let k=1;k<=14;k++){
        await mouse('mouseMoved',{x:target.x+4*k/14,y:target.y+110*k/14});await evaluate('__lab.tick(4,1/120)');
      }
      await evaluate('__lab.tick(65,1/120)');
      await mouse('mouseReleased',{x:target.x+4,y:target.y+110});await evaluate('__lab.tick(360,1/120)');
      const slipped=await evaluate('wearProbe.slipRead('+JSON.stringify(id)+')');
      assert.ok(!slipped.active && slipped.down>(id==='hosiery'?60:25) && slipped.peak<slipped.down*1.45+4,
        id+': lowering must settle to a new fitted position without radial spikes. '+JSON.stringify(slipped));
      if(id==='hosiery')assert.ok(slipped.remote<.1 && slipped.foot<.4,'Sliding one cuff must leave the other stocking and the foot fitted.');
      for(const az of [0,Math.PI]){
        const m=await evaluate('wearProbe.mask('+JSON.stringify(id)+','+JSON.stringify(id==='hosiery'?'cuff':'waist')+','+az+')');
        assert.ok(m.largest<20 && m.count/m.total<.001,'Skin breaks through the lowered '+id+' textile. '+JSON.stringify(m));
      }
      await evaluate('document.querySelector("#'+group+' [data-v='+choice+']").click();__lab.tick(2,1/60)');
      const redress=await evaluate('wearProbe.slipRead('+JSON.stringify(id)+')');
      assert.ok(redress.peak<.05,id+': selecting the worn garment must restore its original placement.');
      console.log(id,'settled cuff/waist drop',slipped.down.toFixed(2),'mm, redress error',redress.peak.toFixed(3),'mm.');
    }
    await evaluate('document.querySelector("#'+group+' [data-v=none]").click()');
    assert.ok(!(await read()).visible,id+' must be removable independently.');
    await evaluate('document.querySelector("#'+group+' [data-v='+choice+']").click()');
    assert.ok((await read()).visible,id+' must be independently dressable.');
    console.log(hz+' Hz',id,'true cloth peak',held.peak.toFixed(2),'mm, settled',rest.peak.toFixed(2),'mm.');
    measurements.push(held.peak);

  }
  if(hz===60) {
    await evaluate("document.querySelector('#beltChoices [data-v=suspender-belt]').click()");
    for(const id of ['french-briefs','french-thong']) {
      await evaluate("document.querySelector('#briefChoices [data-v="+id+"]').click(); __lab.tick(2)");
      assert.ok(await evaluate(JSON.stringify([id,'suspender-belt','sheer-stockings'])+".every(id=>__lab.legwear.get(id)?.mesh.visible)"),'The garter belt and stockings must remain on when changing briefs.');
      for(const az of [0,.8,-.8]) {
        const mask=await evaluate('wearProbe.mask('+JSON.stringify(id)+',"hip",'+az+')');
        assert.ok(mask.total>1000 && mask.largest<20 && mask.count/mask.total<.001,id+' clips through the pelvis. '+JSON.stringify(mask));
      }
    }
  }
  return measurements;
}

async function fixedSizeTrial(evaluate) {
  assert.deepEqual(await evaluate("Array.from(document.querySelectorAll('#bodyStyles button'),b=>b.textContent)"),['标准','丰满','成熟']);
  // The page opens at US 32D: the body, the automatic garment size, the pressed controls and the worn pattern
  // agree, and the readings are those of a 32 band (28.5 in underbust, the centre of its 27.5-29.5 in interval)
  // with a D cup (4 in over the band: a 36 in bust).
  const opened=await evaluate(`({wearer:sizeValue.value,garment:garmentSize.value,measures:bustMeasures.value,
    bands:document.querySelector('#bands [aria-pressed=true]')?.dataset.v,cups:document.querySelector('#cups [aria-pressed=true]')?.dataset.v,
    braBands:document.querySelector('#braBands [aria-pressed=true]')?.dataset.v,braCups:document.querySelector('#braCups [aria-pressed=true]')?.dataset.v,
    worn:__lab.bra.state,patternBand:__lab.bra.patternBand,fitsSize:__lab.bra.patternSize===__lab.params.size})`);
  assert.deepEqual(opened,{wearer:'US 32D',garment:'US 32D',measures:opened.measures,bands:'32',cups:'D',braBands:'32',braCups:'D',worn:'on',patternBand:32,fitsSize:true},
    'Scene must open at US 32D in a worn, automatically fitted 32D. '+JSON.stringify(opened));
  assert.ok(/上胸围 91\.4 cm 36\.0 in 下胸围 72\.4 cm 28\.5 in/.test(opened.measures),'32D must have a real 36-inch bust over a 28.5-inch underbust. '+opened.measures);
  assert.deepEqual(await evaluate("Array.from(document.querySelectorAll('#bands button'),b=>b.textContent)"),['32','34','36']);
  assert.ok(await evaluate("autoBraSize.checked && !!document.querySelector('#braBands [data-v=\"38\"]')"),'Fitting must start in auto mode and still offer a 38 garment band.');
  const choose=(group,value)=>evaluate('document.querySelector('+JSON.stringify('#'+group+' [data-v="'+value+'"]')+').click();surfaceFrame();__lab.tick(2)');
  const toggleAuto=()=>evaluate("autoBraSize.click();surfaceFrame();__lab.tick(2)");
  // The fitting walk below is laid out from 36D (its sizes and the 38 garment band are graded from there).
  await choose('bands','36');
  assert.ok(await evaluate("sizeValue.value==='US 36D' && garmentSize.value==='US 36D' && __lab.bra.patternBand===36 && document.querySelector('#bands [data-v=\"36\"]').getAttribute('aria-pressed')==='true'"),'A 36 body band must fit US 36D.');
  assert.ok(await evaluate("bustMeasures.value.includes('101.6 cm') && bustMeasures.value.includes('40.0 in')"),'36D must have a real 40-inch bust.');
  await choose('bands','34');
  await choose('cups','H');
  assert.ok(await evaluate(`sizeValue.value==='US 34H' && garmentSize.value===sizeValue.value && __lab.bra.patternBand===34 &&
    __lab.bra.patternSize===__lab.params.size && document.querySelector('#braCups [aria-pressed=true]').dataset.v==='H' &&
    document.querySelector('#braBands [aria-pressed=true]').dataset.v==='34'`),'The measured body must select and cut the actual matching 34H pattern and highlight both controls.');
  await evaluate(`window.sameCupBra=__lab.bra;const slider=document.querySelector('#size');slider.value='1.40';
    slider.dispatchEvent(new Event('input',{bubbles:true}));surfaceFrame();__lab.tick(3)`);
  assert.ok(await evaluate("autoBraSize.checked && garmentSize.value==='US 34H' && __lab.bra===sameCupBra"),'Fine adjustments within the same measured cup must keep the original garment.');
  await choose('braCups','H');
  assert.ok(await evaluate("!autoBraSize.checked && __lab.bra===sameCupBra"),'Manually selecting even the current garment size must pin it.');
  await choose('cups','DD');
  assert.ok(await evaluate("sizeValue.value==='US 34DD' && garmentSize.value==='US 34H' && __lab.bra===sameCupBra"),'A manually pinned garment must stay on its original pattern while the body changes.');
  await choose('garments','classic');
  await choose('braColors','#9b1b2c');
  await toggleAuto();
  assert.ok(await evaluate(`autoBraSize.checked && garmentSize.value==='US 34DD' && __lab.bra.patternSize===__lab.params.size &&
    __lab.bra.G.id==='classic' && __lab.camera.parent.getObjectByName('Garment outer fabric').material.color.getHexString()==='9b1b2c'`),'Enabling automatic fitting must apply the measured size and keep the chosen cut and actual fabric colour.');
  await choose('braBands','34');
  assert.ok(await evaluate("!autoBraSize.checked"),'Selecting the current garment band must also pin the fit.');
  await toggleAuto();
  await evaluate("__lab.bra.release();__lab.tick(6,1/120);window.removedBra=__lab.bra;void 0");
  await choose('cups','D');
  await choose('bands','36');
  assert.ok(await evaluate("autoBraSize.checked && garmentSize.value==='US 36D' && __lab.bra===removedBra && __lab.bra.state==='off'"),'Auto fitting must remember the next size without putting a removed garment back on.');
  await choose('garments','triangle');
  await choose('braColors','#23494d');
  assert.ok(await evaluate("autoBraSize.checked && __lab.bra.state==='on' && __lab.bra.patternBand===36 && __lab.bra.patternSize===__lab.params.size"),'Explicit redress must use the pending measured size.');
  console.log('Auto fit: 36D to 34H, continuous same-cup slider, manual pinning, style/colour retention, release and redress: ok');
  await evaluate("window.wearerBones=__lab.humanData.base0;window.skinSolver=__lab.soft;window.firstPattern=__lab.bra.pattern;document.querySelector('#braBands [data-v=\"38\"]').click();surfaceFrame();__lab.tick(2)");
  assert.ok(await evaluate("sizeValue.value==='US 36D' && garmentSize.value==='US 38D' && __lab.bra.patternBand===38 && __lab.humanData.base0===wearerBones && __lab.soft===skinSolver && __lab.bra.pattern!==firstPattern"),'Changing the bra band must replace its pattern while keeping the same wearer and rib cage.');
  await evaluate("document.querySelector('#bands [data-v=\"32\"]').click();document.querySelector('#braBands [data-v=\"32\"]').click();surfaceFrame();__lab.tick(2)");
  const limbs=await evaluate(`(()=>{
    const h=__lab.humanData,ref=wearerBones;let count=0,max=0;
    for(let i=0;i<h.n0;i++)if(h.arm0[i]>.5 || Math.abs(h.leg0[i])>.7){
      count++;for(let c=0;c<3;c++)max=Math.max(max,Math.abs(h.base0[3*i+c]-ref[3*i+c]));
    }
    return {count,max};
  })()`);
  assert.ok(limbs.count>1000 && limbs.max<.00001,'Upper-body band grading moved limbs instead of the rib cage: '+JSON.stringify(limbs));
  await evaluate("document.querySelector('#bodyStyles [data-v=full]').click()");
  for(let n=0;n<100 && !await evaluate("__lab.humanData.styleId==='full'");n++){await pause(50);await evaluate('surfaceFrame()');}
  await evaluate("document.querySelector('#cups [data-v=D]').click();surfaceFrame();__lab.tick(3)");
  assert.equal(await evaluate('sizeValue.value'),'US 32D');
  assert.ok(await evaluate("bustMeasures.value.includes('91.4 cm') && bustMeasures.value.includes('36.0 in')"),'Full-body US 32D must measure 36in overbust.');
  await evaluate("document.querySelector('#cups [data-v=DDD]').click();document.querySelector('#braCups [data-v=H]').click();surfaceFrame();__lab.tick(3)");
  assert.ok(await evaluate("sizeValue.value==='US 32DDD' && garmentSize.value==='US 32H'"),'Use US lettering for both body and garment.');
  await evaluate("document.querySelector('#bodyStyles [data-v=mature]').click()");
  for(let n=0;n<100 && !await evaluate("__lab.humanData.styleId==='mature'");n++){await pause(50);await evaluate('surfaceFrame()');}
  assert.equal(await evaluate('__lab.humanData.styleId'),'mature');
  await evaluate("document.querySelector('#garments [data-v=triangle]').click();document.querySelector('#braCups [data-v=C]').click();document.querySelector('#cups [data-v=C]').click();surfaceFrame();__lab.tick(3);window.fixedBra=__lab.bra;window.sewnEdges=__lab.bra.el.slice()");
  await evaluate("const size=document.querySelector('#size');size.value='1.25';size.dispatchEvent(new Event('input'));surfaceFrame();__lab.tick(10)");
  const result=await evaluate(`(async()=>{
    const b=__lab.bra,P=b.fitS;
    let longest=0;for(const e of b.fabricEdges){
      const i=3*b.ea[e],j=3*b.eb[e];if(b.el[e]>.0001)longest=Math.max(longest,Math.hypot(P[i]-P[j],P[i+1]-P[j+1],P[i+2]-P[j+2])/b.el[e]);
    }
    const {measureExtremeFit}=await import('/tools/extreme-fit.mjs');
    return {retained:b===fixedBra&&b.el.every((x,i)=>x===sewnEdges[i]),longest,elastic:b.fabric.extension,coverage:b.coverage,measured:bustMeasures.value,visual:await measureExtremeFit()};
  })()`);
  assert.ok(result.retained, 'Changing the body must preserve the garment instance and every sewn thread length.');
  assert.ok(result.longest<=1+result.elastic+.002 && result.coverage.every(f=>f<.9),'A small garment must stay within its material limit on the large body.');
  assert.ok(result.visual.views.every(v=>v.skinPatch<30 && v.liningPatch<35),'Cup interiors or their lining pierced the fitted garment. '+JSON.stringify(result.visual));
  const before=await evaluate('__lab.params.size');
  await evaluate("document.querySelector('#braCups [data-v=G]').click();surfaceFrame();__lab.tick(4)");
  assert.ok(await evaluate("__lab.params.braCup==='G' && __lab.bra.patternSize>fixedBra.patternSize && __lab.bra!==fixedBra"));
  assert.equal(await evaluate('__lab.params.size'),before,'Changing the garment size must not resize the body.');
  await evaluate("__lab.bra.release();__lab.tick(3);document.querySelector('#bands [data-v=\"34\"]').click();surfaceFrame();__lab.tick(4)");
  assert.ok(await evaluate("__lab.bra.state==='off' && sizeValue.value.startsWith('US 34')"),'Grading the rib cage must keep the removed garment off the body.');
  console.log('fixed C, mature at the reported 1.25 setting',result.measured,'maximum loaded edge ratio',result.longest.toFixed(3),'coverage',result.coverage[0].toFixed(3),'skin/lining patches',result.visual.views.map(v=>[v.skinPatch,v.liningPatch]));
  await evaluate("document.querySelector('#bodyStyles [data-v=full]').click()");
  for(let n=0;n<100 && !await evaluate("__lab.humanData.styleId==='full'");n++){await pause(50);await evaluate('surfaceFrame()');}
  await evaluate("document.querySelector('#bands [data-v=\"34\"]').click();document.querySelector('#shapes [data-v=teardrop]').click();document.querySelector('#cups [data-v=H]').click();surfaceFrame();__lab.tick(4)");
  for(const [band,cup] of [[34,'H'],[36,'D']]){
    await evaluate("document.querySelector('#braBands [data-v=\""+band+"\"]').click();document.querySelector('#braCups [data-v="+cup+"]').click();__lab.bra.state!=='on' && document.querySelector('#dress').click();surfaceFrame();__lab.tick(12)");
    // a size chosen for a removed garment waits for 重新穿上 (the garment was released above): the redress is explicit
    const lower=await evaluate("(async()=>{const l=__lab,b=l.bra;return {wearer:sizeValue.value,garment:garmentSize.value,state:b.state,gap:await (await import('/tools/garment-shell.mjs')).measureVisibleUnderband()};})()");
    assert.equal(lower.wearer,'US 34H');assert.equal(lower.garment,'US '+band+cup);assert.equal(lower.state,'on');
    const max=Math.max(...lower.gap.flat());
    assert.ok(max<=4,'A worn '+lower.garment+' leaves '+max+' mm of visible lower-pole tissue below its central band on 34H. Seat the lower cup at the inframammary fold. '+JSON.stringify(lower.gap));
    console.log('34H in '+lower.garment+', maximum visible lower-pole strip',max.toFixed(1),'mm');
  }
}

// The lift heights below were laid out on a 36D; the run sets the band through the panel (trial: band) and
// repeats them on the 32D the page opens at.
async function liftTrial(evaluate,call,band) {
  assert.equal(await evaluate("sizeValue.value"),'US '+band+'D','The tip lift runs on a '+band+'D.');
  await evaluate("document.querySelector('[data-view=front]').click(); toolSqueeze.click();surfaceFrame();__lab.tick(40,1/120)");
  const mouse=(type,p)=>call('Input.dispatchMouseEvent',{type,...p,button:'left',buttons:type==='mouseReleased'?0:1,clickCount:1});
  const target=side=>evaluate('('+((side)=>{
    const l=__lab,s=l.soft,i=s.g.tip[side],rect=scene.getBoundingClientRect(),v=new l.THREE.Vector3().fromArray(s.pos,3*i).project(l.camera);
    window.liftStart=s.pos.slice();
    return {x:rect.x+(1+v.x)*rect.width/2,y:rect.y+(1-v.y)*rect.height/2};
  }).toString()+')('+side+')');
  const measure=side=>evaluate('('+((side)=>{
    const s=__lab.soft,i=s.g.tip[side];let up=0,weight=0;
    for(const v of s.lists[side]) {weight+=s.mass[v];up+=s.mass[v]*(s.pos[3*v+1]-liftStart[3*v+1]);}
    return {tip:1000*(s.pos[3*i+1]-liftStart[3*i+1]),bulk:1000*up/weight};
  }).toString()+')('+side+')');
  const covered=await target(1);
  assert.equal(await evaluate('__lab.pickAt('+covered.x+','+covered.y+').kind'),'bra','Fixture must start over the worn cup.');
  await mouse('mousePressed',covered);
  assert.ok(!await evaluate('Boolean(__lab.soft.squeeze?.carry)'),'A covered tip cannot start an exposed-tip lift.');
  await mouse('mouseReleased',covered);
  await evaluate('__lab.bra.release(); __lab.tick(380,1/120)');
  for(const side of [1,-1]){
    const start=await target(side);
    await mouse('mousePressed',start);await evaluate('__lab.tick(70,1/120)');
    assert.ok(await evaluate('Boolean(__lab.soft.squeeze?.carry)'),'Clicking the exposed tip must seat the two fingertips.');
    const end={x:start.x,y:start.y-80};
    for(let k=1;k<=5;k++){await mouse('mouseMoved',{x:end.x,y:start.y-16*k});await evaluate('__lab.tick(7,1/120)');}
    await evaluate('__lab.tick(45,1/120)');
    const held=await measure(side);
    assert.ok(held.tip>26 && held.bulk>8,'A tip pinch must carry the surrounding breast tissue. '+JSON.stringify(held));
    await mouse('mouseReleased',end);await evaluate('__lab.tick(430,1/120)');
    const released=await measure(side);
    assert.ok(!await evaluate('Boolean(__lab.soft.pins)') && Math.abs(released.tip)<.12*held.tip && Math.abs(released.bulk)<.12*held.bulk,'Release must free both pad and distributed tissue constraints');
    console.log(band+'D tip lift',side,'tip / tissue centre rise',held.tip.toFixed(1),held.bulk.toFixed(1),'mm, after release',released.tip.toFixed(1),released.bulk.toFixed(1),'mm');
  }
}

// band: the body band set through the panel before the default replay (the surface cases carry their own).
async function trial(hz, surfaceCase, band) {
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const call = (method, params) => send(method, params, sessionId);
  async function evaluate(expression) {
    const { result, exceptionDetails } = await call('Runtime.evaluate', { expression, awaitPromise:true, returnByValue: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
    return result.value;
  }
  try {
    await call('Page.enable');
    await call('Emulation.setDeviceMetricsOverride', { width: surfaceCase ? 1080 : 1024, height: surfaceCase ? 760 : 650, deviceScaleFactor: 1, mobile: false });
    await call('Page.addScriptToEvaluateOnNewDocument', { source: surfaceCase ?
      'const frameQueue=[]; let time=0; window.requestAnimationFrame=fn=>frameQueue.push(fn); window.surfaceFrame=()=>{time+=1000/60;frameQueue.splice(0).forEach(fn=>fn(time))};'
      : 'window.requestAnimationFrame = function manualClock() { return 0 };' });
    await call('Page.navigate', { url });
    const deadline = Date.now() + 45000;
    while (!await evaluate('Boolean(window.__lab)')) {
      if (Date.now() >= deadline) throw new Error('Model did not load: ' + await evaluate("document.querySelector('#loading')?.textContent"));
      await pause(100);
    }
    await evaluate("document.querySelector('[data-frame=upper]')?.click()");
    if (band) {
      await evaluate("document.querySelector('#bands [data-v=\""+band+"\"]').click()");
      assert.equal(await evaluate('__lab.params.band+__lab.params.braCup+" "+__lab.params.braBand+" "+__lab.bra.state'),band+'D '+band+' on','The replay must start in a worn, fitted '+band+'D.');
    }
    if(surfaceCase?.pantyhose)return await pantyhoseTrial(evaluate,call);
    if(surfaceCase?.fixedSize)return await fixedSizeTrial(evaluate);
    if (surfaceCase?.lift) return await liftTrial(evaluate,call,band);
    if (surfaceCase?.cuffPressure) return await cuffPressureTrial(evaluate,call);
    if (surfaceCase?.lower) return await legwearTrial(evaluate,call,hz,surfaceCase.style);
    if (surfaceCase?.pinch) return await pinchTrial(surfaceCase.side,surfaceCase.profile,evaluate,call);
    if (surfaceCase?.garment) return await garmentTrial(surfaceCase.garment,evaluate,call);
    if (surfaceCase) return await surfaceTrial(surfaceCase,evaluate,call);
    assert.equal(await evaluate('window.requestAnimationFrame.name'), 'manualClock', 'Automatic animation frames must be paused during replay');
    await evaluate('(' + observation.toString() + ')(' + hz + ',' + visibleGloveMesh.toString() + ')');
    await evaluate("replay.rest(); document.querySelector('#bounce').click()");
    const samples = [];
    for (let i = 0; i < 6; i++) samples.push(await evaluate('replay.advance(1/6); replay.read()'));
    assert.ok(samples.some(s => Math.abs(s.trunk) > 1 && s.peakTip > 1), 'Bounce must move both the trunk and the tissue');
    assert.equal(await evaluate("document.querySelector('#toolHold')?.getAttribute('aria-pressed')"), 'true',
      'The default hand tool must be the whole-hand grasp.');
    await evaluate('replay.advance(3)');
    await evaluate('replay.rest()');
    const palmAt = await evaluate("replay.target('bra')"), moveTo = { x:palmAt.x + 18, y:palmAt.y - 4 };
    await call('Input.dispatchMouseEvent', { type:'mousePressed', ...palmAt, button:'left', buttons:1, clickCount:1 });
    const heldPalm = await evaluate('replay.advance(2/3); ({ ...replay.read(), grip:replay.hold() })');
    const grasp = heldPalm.grip;
    assert.ok(grasp && heldPalm.glove && grasp.amount > .90, 'Stationary hold must close a rendered whole hand on the cup.');
    assert.ok(grasp.visualError !== null && grasp.visualError < 2, 'The actual full-hand rig must place every pad within 2 mm of its physics contact. ' + JSON.stringify(grasp));
    assert.deepEqual([...grasp.roles].sort(), ['index','middle','palm','pinky','ring','thumb']);
    assert.equal(grasp.unique, 6, 'Each pad must contact a distinct mesh particle.');
    assert.ok(grasp.travel.thumb > 1 && grasp.travel.palm > 1 &&
      ['index','middle','ring','pinky'].filter(f => grasp.travel[f] > 1).length >= 3 && grasp.closing > 1,
      'The actual palm and several digits must load tissue and wrap it toward the thumb. ' + JSON.stringify(grasp));
    assert.ok(heldPalm.attached && heldPalm.intact && heldPalm.cloth > 1, 'The fitted cup must deform with the whole hand and stay secured.');
    await call('Input.dispatchMouseEvent', { type:'mouseMoved', ...moveTo, button:'left', buttons:1 });
    const movedPalm = await evaluate('replay.advance(1/3); ({ ...replay.read(), grip:replay.hold() })');
    assert.ok(movedPalm.peakVolumeError<.01,'The posed whole hand lost tissue volume during grasp or drag. '+movedPalm.peakVolumeError);
    assert.ok(movedPalm.grip.visualError !== null && movedPalm.grip.visualError < 2,
      'Dragging must keep the displayed hand pads aligned with their tissue contacts.');
    const overlap = Math.max(grasp.clothOverlap,grasp.skinOverlap,movedPalm.grip.clothOverlap,movedPalm.grip.skinOverlap);
    assert.ok(overlap < .1, 'Rendered skin or cloth vertices entered a finger pad by ' + overlap.toFixed(3) +
      ' mm. Resolve contact after subdivision, including the held and dragged poses.');
    const palmFollow = movedPalm.grip.palmScreen - grasp.palmScreen;
    const padFollow = movedPalm.grip.padScreen - grasp.padScreen;
    assert.ok(movedPalm.intact && movedPalm.attached && palmFollow > 1 && padFollow > 1,
      'Dragging right must carry both the palm and underlying tissue without stripping the cup. ' + JSON.stringify({ palmFollow,padFollow }));
    await call('Input.dispatchMouseEvent', { type:'mouseReleased', ...moveTo, button:'left', buttons:0, clickCount:1 });
    assert.ok(!await evaluate('Boolean(__lab.soft.squeeze || __lab.soft.pusher || __lab.soft.pins || __lab.bra.pins)'),
      'Releasing the whole hand must clear every contact.');
    const releasedPalm = await evaluate('replay.advance(3); replay.read()');
    assert.ok(!releasedPalm.glove && releasedPalm.attached && releasedPalm.skin < Math.max(heldPalm.skin,movedPalm.skin)*.12 && releasedPalm.cloth < 1,
      'The whole hand must disappear and let the tissue and cloth recover. ' + JSON.stringify(releasedPalm));
    await evaluate("document.querySelector('#toolSqueeze').click()");
    await call('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 });
    const squeezes = [], squeezeObservations = [];
    for (const [kind, cancel] of [['skin', false], ['bra', false], ['bra', true]]) {
      const pt = await evaluate('replay.target(' + JSON.stringify(kind) + ')');
      await evaluate('replay.rest()');
      if (cancel) await call('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...pt, id: 1 }] });
      else await call('Input.dispatchMouseEvent', { type: 'mousePressed', ...pt, button: 'left', buttons: 1, clickCount: 1 });
      const held = await evaluate('replay.advance(1/3); ({ ...replay.read(), ...replay.squeeze() })');
      if (!held.squeezing || held.contact) {
        const events = await evaluate('replay.events.slice(-5)');
        assert.fail((cancel ? 'touch ' : 'mouse ') + kind + ': stationary squeeze has no two-finger contact. ' + JSON.stringify({ pt, held, events }));
      }
      assert.ok(held.thumb > .2 && held.finger > .2 && held.closing > 2,
        kind + ': the two sides of the actual tissue must converge in millimetres. ' + JSON.stringify(held));
      assert.ok(held.peakVolumeError<.01,kind+': the rendered pinch lost tissue volume. '+held.peakVolumeError);
      assert.ok(held.glove, 'The rendered examination glove must appear at the live contact.');
      assert.ok(held.intact && held.attached, 'Squeezing must not peel the fitted garment.');
      if (kind === 'bra') {
        assert.ok(held.cloth > 1, 'The fitted cup must follow the squeezed tissue.');
        const closed = await evaluate('replay.advance(1/3); ({ ...replay.read(), ...replay.squeeze() })');
        assert.ok(closed.peakVolumeError<.01,'Closing both pads lost tissue volume. '+closed.peakVolumeError);
        for (const grip of [held, closed]) {
          // Allow the edge of a fingertip pad to graze the ray (up to half a
          // pad radius). A palm or knuckle centimetres in front blocks the gap.
          assert.ok(grip.occlusion === null || grip.occlusion <= .5 * grip.tipRadius,
            'Glove obscures the cup between the finger pads by ' + grip.occlusion + ' mm. Roll the wrist away from the contact window.');
        }
      }
      if (cancel) {
        await call('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
        assert.ok(await evaluate("replay.events.some(e => e.type === 'pointercancel' && !document.querySelector('#scene').hasPointerCapture(e.id))"),
          'Touch cancellation must reach the canvas and release its captured pointer.');
      } else {
        await call('Input.dispatchMouseEvent', { type: 'mouseReleased', ...pt, button: 'left', buttons: 0, clickCount: 1 });
      }
      assert.ok(!await evaluate('Boolean(__lab.soft.squeeze || __lab.soft.pusher || __lab.soft.pins || __lab.bra.pins)'),
        kind + ': ending the gesture must immediately remove all active contacts.');
      const released = await evaluate('replay.advance(3); replay.read()');
      assert.ok(released.skin < held.skin * .12 && released.cloth < 1 && released.attached && !released.glove,
        kind + ': tissue and cloth must return toward rest after releasing the squeeze.');
      squeezeObservations.push(held, released); squeezes.push(held.closing);
    }
    await call('Emulation.setTouchEmulationEnabled', { enabled: false });
    await evaluate("document.querySelector('#toolPush').click()");
    for (const kind of ['skin', 'bra']) {
      const pt = await evaluate('replay.target(' + JSON.stringify(kind) + ')');
      await evaluate('replay.rest()');
      await call('Input.dispatchMouseEvent', { type: 'mousePressed', ...pt, button: 'left', buttons: 1, clickCount: 1 });
      const held = await evaluate('replay.advance(1/3); replay.read()');
      assert.ok(held.contact && held.skin > 2, kind + ': pressing without pointermove must deform the tissue');
      if (kind === 'bra') assert.ok(held.intact && held.cloth > 2, 'A press through the cup must visibly displace the attached cloth');
      await call('Input.dispatchMouseEvent', { type: 'mouseReleased', ...pt, button: 'left', buttons: 0, clickCount: 1 });
      const released = await evaluate('replay.advance(3); replay.read()');
      assert.ok(!released.contact && released.skin < held.skin * .1 && released.cloth < 1, kind + ': releasing the mouse must clear contact and return toward rest');
      samples.push(held, released);
    }
    samples.push(...squeezeObservations, { ...heldPalm, closing:grasp.closing, ...grasp.travel },
      { ...movedPalm, palmFollow, padFollow }, releasedPalm);
    const beforeDetach = samples.length;
    await evaluate("document.querySelector('#toolPinch').click(); replay.rest()");
    const start = await evaluate("replay.target('bra')"), end = { x: start.x - 240, y: start.y - 80 };
    await call('Input.dispatchMouseEvent', { type: 'mousePressed', ...start, button: 'left', buttons: 1, clickCount: 1 });
    await call('Input.dispatchMouseEvent', { type: 'mouseMoved', ...end, button: 'left', buttons: 1 });
    await evaluate("document.querySelector('#bounce').click(); replay.advance(1/3)");
    await call('Input.dispatchMouseEvent', { type: 'mouseReleased', ...end, button: 'left', buttons: 0, clickCount: 1 });
    for (let i = 0; i < 6; i++) samples.push(await evaluate('replay.advance(1/6); replay.read()'));
    if (!samples.slice(beforeDetach).every(s => !s.intact && s.cloth > 100)) {
      const events = await evaluate('replay.events.slice(-10)');
      assert.fail(hz + ' Hz: detached cloth must move freely after release. ' +
        JSON.stringify({ start, end, events, released: samples.slice(beforeDetach).map(s => ({ intact: s.intact, clothMm: s.cloth })) }));
    }
    return { samples, squeezes, grasp, palmFollow, overlap, alignment:Math.max(grasp.visualError,movedPalm.grip.visualError) };
  } finally { await send('Target.closeTarget', { targetId }); }
}

try {
  const onlySurface = process.argv.includes('--hand-surface'), pinchSurface=process.argv.includes('--pinch-surface'), onlyShell=process.argv.includes('--garment-shell');
  const onlyPinch=process.argv.includes('--pinch-pose'), onlyLower=process.argv.includes('--legwear');
  const onlyLift=process.argv.includes('--tip-lift');
  const onlyPantyhose=process.argv.includes('--pantyhose');
  if(onlyPantyhose)await trial(60,{pantyhose:true});
  const onlySizing=process.argv.includes('--sizing-fit');
  if(onlySizing) await trial(60,{fixedSize:true});
  if(onlyLift) for(const band of [36,32]) await trial(60,{lift:true},band);
  if(onlyLower) {
    await trial(60,{cuffPressure:true});
    const reference=await trial(60,{lower:true});
    for(const hz of [30,90,144]){
      const peaks=await trial(hz,{lower:true});
      assert.ok(peaks.every((v,i)=>Math.abs(v-reference[i])<.01),hz+' Hz changes the cloth displacement at equal elapsed time.');
    }
    await trial(60,{lower:true,style:'full'});
  }
  if(onlyPinch) {
    const rows=[];
    for(const side of [-1,1])for(const profile of [false,true])rows.push(...await trial(60,{pinch:true,side,profile}));
    for(const row of rows) {
      const original=row.authored;
      assert.ok(row.occlusion<=.5*row.tipRadius,row.label+': the wrist obscures the gap between the working fingertips by '+row.occlusion.toFixed(2)+' mm.');
      assert.ok(row.flipped <= (original?.referenceFlips??0),row.label+': the app introduced inverted hand triangles.');
      assert.deepEqual(row.crossings,{},row.label+': separate finger or palm surfaces cross.');
      if(original){
        assert.ok(original.vertexError<.05 && original.rotationError<.05 && original.translationError<.015 &&
          original.scaleError<.0001 && original.placementScale<.0001,
        row.label+': the posed surface differs from the source animation at frame '+original.frame+'. '+JSON.stringify(original));
        assert.ok(original.padError<1,row.label+': actual fingertip rings miss their tissue contacts.');
      } else {
        const rest=['middle','ring','pinky'].map(k=>row.joints[k]);
        assert.ok(rest.every(h=>h.pip<68 && h.dip<46),row.label+': unused fingers curl into a fist. '+JSON.stringify(rest));
        assert.ok(Object.values(row.joints).every(h=>h.lateral<18), row.label+': distal finger bends sideways out of its flexion plane.');
        assert.ok(row.boneMin>.90 && row.boneMax<1.11,row.label+': a fitted phalanx visibly changes its length.');
      }
      assert.ok(row.padError<3 && Math.abs(row.span-row.target)<3,row.label+': rendered pads fail to reach both tissue contacts.');
      assert.equal(original?.clip,'Move_R',row.label+': the visible pinch must be driven by the original Hand Coach animation.');
    }
    for(let i=0;i<rows.length;i+=3)assert.ok(rows[i].closure<.02 && rows[i+1].closure>.35 && rows[i+1].closure<.65 && rows[i+2].closure>.98 &&
      rows[i].span>rows[i+1].span+1 && rows[i+1].span>rows[i+2].span+1,'The three rendered poses must genuinely close toward the tissue.');
  }
  if(onlyShell)for(const garment of ['triangle','classic','bandeau','sport','cotton-top'])await trial(60,{garment});
  if (onlySurface || pinchSurface) {
    const rows=[];
    for (const pinch of [false,true]) {
      if (pinch ? !pinchSurface : !onlySurface) continue;
      // Include both sides of the default D, and of a 36D: a tissue-chart seam only showed up
      // after the real 36 band and the independent garment size were combined.
      for (const [cup,side,band] of [['C',1],['D',1],['D',-1],['G',1],['G',-1],['D',1,36],['D',-1,36]]) rows.push(...await trial(60,{cup,side,pinchSurface:pinch,band}));
    }
    for (const row of rows) {
      assert.equal(row.invertedFaces,0,row.label + ': actual posed triangles are turned inside-out. Repair the joint rotations or skin weights.');
      for (const [digit,h] of Object.entries(row.hinges)) {
        const thumb=digit==='thumb';
        assert.ok(h.pip < (thumb ? 56 : 79) && h.dip < (thumb ? 52 : 44) && h.lateral < 1.2,
          row.label + ': ' + digit + ' joints bend past the hinge limits or sideways: ' + JSON.stringify(h));
      }
      assert.ok(row.largestHole <= 12, row.label + ': an interior fabric patch reveals ' + row.largestHole + ' contiguous skin pixels. Keep the fitted cup between the glove and deformed skin.');
      assert.ok(row.p99Stretch < 1.55, row.label + ': finger mesh stretches above 155% at the 99th percentile. Check joint axes and skin weights.');
      const worst=Math.max(...Object.values(row.parts).flatMap(p=>[p.skin,p.cloth]));
      assert.ok(worst <= 1, row.label + ': final glove surface penetrates skin or fabric by ' + worst.toFixed(2) + ' mm. Resolve contact against the posed mesh.');
    }
  }
  // The default replay on the 32D the page opens at and on a 36D, each band at four frame rates.
  for (const band of (onlySurface || pinchSurface || onlyShell || onlyPinch || onlyLower || onlyLift || onlySizing || onlyPantyhose ? [] : [32, 36])) {
    let reference;
    for (const hz of [30, 60, 90, 144]) {
      const { samples, squeezes, grasp, palmFollow, overlap, alignment } = await trial(hz, undefined, band);
      let mismatch = 0, largest = null;
      if (reference) for (let i = 0; i < samples.length; i++) {
        for (const field of ['skin', 'cloth', 'trunk', 'peakTip', 'closing', 'thumb', 'finger','index','middle','ring','pinky','palm','palmFollow','padFollow']) {
          if (!(field in samples[i])) continue;
          const delta = Math.abs(samples[i][field] - reference[i][field]);
          if (delta > mismatch) { mismatch = delta; largest = { sample:i, field, current:samples[i][field], baseline:reference[i][field] }; }
        }
      }
      reference ??= samples;
      assert.ok(mismatch < .01, band + 'D ' + hz + ' Hz: equal simulated time diverged by ' + mismatch.toFixed(3) + ' mm. ' + JSON.stringify(largest));
      const peakVolume=100*Math.max(...samples.map(row=>row.peakVolumeError??0));
      console.log(band + 'D ' + hz + ' Hz; bounce peak ' + samples[0].peakTip.toFixed(2) + ' mm; exposed press ' + samples[6].skin.toFixed(2) + ' mm; through cloth ' + samples[8].skin.toFixed(2) +
        ' mm (cloth ' + samples[8].cloth.toFixed(2) + ' mm); whole grasp closure ' + grasp.closing.toFixed(2) + ' mm, palm follow ' + palmFollow.toFixed(2) + ' mm, glove pad error ' + alignment.toFixed(3) + ' mm, mesh overlap ' + overlap.toFixed(3) + ' mm; squeeze closure exposed / covered / touch ' + squeezes.map(v => v.toFixed(2)).join(' / ') + ' mm; peak tissue volume error ' + peakVolume.toFixed(3) + '%; frame-rate difference ' + mismatch.toFixed(4) + ' mm');
    }
  }
  console.log('ok');
} finally {
  chrome.kill(); await Promise.race([stopped, pause(10000, null, { ref: false }).then(() => chrome.kill('SIGKILL'))]); await stopped; await rm(profile, { recursive: true, force: true, maxRetries: 3 });
}
