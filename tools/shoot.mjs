// Fixed-view screenshots for before/after comparison. With the preview running:
//   node tools/shoot.mjs [http://localhost:5178/] [outDir=.shots/views] [pose]
// Requires Node 22+ and a local Chrome (CHROME_PATH overrides the binary).
import assert from 'node:assert/strict';
import { AWAKE } from './chrome.mjs';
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
// The lower-body sliders:   node tools/shoot.mjs <url> <outDir> legs
// Each slider end on the standard body, each preset on every style (front, back, side), two outfits on
// four shapes, and the groove under the brief leg openings on and off up close.
const square = { width: 1000, height: 1000, deviceScaleFactor: 1, mobile: false };
const LEG_PRESET_VALUES = { standard: [0, 0, 0, 0, 0], hourglass: [.6, .5, .2, 0, .2], pear: [.9, .4, .8, .3, -.3], athletic: [-.2, .7, .3, .6, .3], slim: [-.6, -.5, -.8, -.6, .4] };
const legs = v => `__lab.setLegs(${JSON.stringify(Object.fromEntries(['hips', 'buttocks', 'thigh', 'calf', 'length'].map((k, i) => [k, v[i] ?? 0])))})`;
// one fixed camera for every shape, so changes of girth and length read directly
const views = (name, setup, settle) => [['front', 0], ['back', 180], ['side', 90]].map(([v, yaw], i) => [name + '-' + v, square, (i ? '' : setup + '; ') + aim('[0,-.21,0]', yaw, 2, 3.4), i ? 400 : settle]);
// the left leg opening of the briefs up close: its rearmost, outermost and foremost point
const hem = (pick, yaw, dist) => aim(`(()=>{const S=__lab.legwear.get('sport-briefs').cuffPressure.segments.filter(s=>s.side>0);return Array.from(S.reduce((a,s)=>${pick}?s:a).A).map((v,i)=>v+(i===1?-.01:0));})()`, yaw, -4, dist);
const LEGS = [['ui-build', square, `${pick('bodyStyles', 'standard')}; panelToggle.click(); click("[data-tab=build]")`, 2500],
  ['ui-phone-build', phone, `click("[data-tab=build]"); document.body.classList.contains("panel-closed") && panelToggle.click(); click('#legPresets [data-v="pear"]')`, 1200],
  ['ui-phone-build-end', phone, 'document.querySelector("#panel .scroll").scrollTop=380'],
  ['slider-panel-closed', square, 'closePanel.click()', 800], // the canvas resize would reframe the next shot
  ...views('slider-standard-0', `${pick('hoseChoices', 'none')}; ${legs([])}`, 800)];
['hips', 'buttocks', 'thigh', 'calf', 'length'].forEach((k, i) => { for (const s of [-1, 1]) LEGS.push(...views(`slider-${k}-${s > 0 ? 'max' : 'min'}`, legs(Object.assign([0, 0, 0, 0, 0], { [i]: s })), 800)); });
for (const style of ['standard', 'full', 'mature']) {
  LEGS.push([`preset-${style}-loaded`, square, pick('bodyStyles', style), 2500]); // the new style reframes the view once loaded
  for (const [preset, v] of Object.entries(LEG_PRESET_VALUES)) LEGS.push(...views(`preset-${style}-${preset}`, legs(v), 800));
}
LEGS.push(['outfit-standard-loaded', square, pick('bodyStyles', 'standard'), 2500]);
for (const [outfit, hose] of [['stockings', 'sheer-stockings'], ['pantyhose', 'pantyhose-01']]) for (const [shape, v] of [['default', []], ['pear', LEG_PRESET_VALUES.pear], ['all-max', [1, 1, 1, 1, 1]], ['all-min', [-1, -1, -1, -1, -1]]])
  LEGS.push([`outfit-${outfit}-${shape}-front`, square, `${pick('briefChoices', 'sport-briefs')}; ${pick('hoseChoices', hose)}; ${legs(v)}; ` + aim('[0,-.21,0]', 0, 2, 3.4), 1500],
    [`outfit-${outfit}-${shape}-back`, square, aim('[0,-.21,0]', 180, 2, 3.4)], [`outfit-${outfit}-${shape}-thighs`, square, aim(thighs, 25, -8, .8)]);
for (const [shape, v] of [['default', []], ['full-hips', [1, 1, 1, 0, 0]]]) for (const on of [true, false])
  LEGS.push([`groove-${shape}-${on ? 'on' : 'off'}-back`, square, `${pick('hoseChoices', 'none')}; ${legs(v)}; __lab.setLegOpeningMarks(${on}); ${hem('s.A[2]<a.A[2]', 175, .34)}`, 1200],
    [`groove-${shape}-${on ? 'on' : 'off'}-side`, square, hem('s.A[0]>a.A[0]', 95, .34)], [`groove-${shape}-${on ? 'on' : 'off'}-front`, square, hem('s.A[2]>a.A[2]', 15, .34)]);
// Every garment's fabric:   node tools/shoot.mjs <url> <outDir> fabric [prefix...]
// <garment>-mid and -close (on a lace or print edge), each under the front and the side light.
const lit = on => `(sideLight.getAttribute('aria-pressed')==='true')!==${on}&&sideLight.click()`;
const tip = '[0,.045,0].map((d,i)=>__lab.soft.pos[3*__lab.humanData.tip[1]+i]+d)';
// the most forward point of a lower-wear layer at x, drop metres below its top edge in front (world)
const front = (id, drop, x) => `(()=>{const g=__lab.legwear.get('${id}'),P=g.finePos;let o=0,z=-1/0,y=-1/0;
  for(let i=0;i<P.length;i+=3)if(Math.abs(P[i]-${x})<.015&&P[i+2]>0)y=Math.max(y,P[i+1]-${drop});
  for(let i=0;i<P.length;i+=3)if(Math.abs(P[i]-${x})<.015&&Math.abs(P[i+1]-y)<.01&&P[i+2]>z){z=P[i+2];o=i;}
  return g.mesh.localToWorld(new __lab.THREE.Vector3(P[o],P[o+1],P[o+2])).toArray();})()`;
const FABRIC = [], outfit = (briefs, hose, belt) => [pick('briefChoices', briefs), pick('hoseChoices', hose), pick('beltChoices', belt)].join('; ');
// (the first view aims once the newly chosen garment has been fitted)
const fabric = (name, setup, mid, close) => FABRIC.push([name + '-mid-front', desktop, `${setup}; ${lit(false)}; setTimeout(()=>${mid}, 800)`, 1500],
  [name + '-close-front', desktop, close], [name + '-close-side', desktop, lit(true)], [name + '-mid-side', desktop, mid]);
for (const id of ['triangle', 'bandeau', 'sport', 'classic', 'french', 'transparent', 'cotton-top'])
  fabric(id, `closePanel.click(); ${outfit('sport-briefs', 'sheer-stockings', 'none')}; ${pick('garments', id)}; ${pick('braColors', 'print')}`, aim(tip, 15, 4, .62), aim(tip, 28, 6, .17));
for (const [id, briefs, hose, belt, drop, x] of [['sport-briefs', 'sport-briefs', 'none', 'none', .03, .05], ['french-briefs', 'french-briefs', 'none', 'none', .03, .05],
  ['french-thong', 'french-thong', 'none', 'none', .02, .05], ['cotton-briefs', 'cotton-briefs', 'none', 'none', .03, .05], ['string-2', 'string-2', 'none', 'none', .03, .02],
  ['string-4', 'string-4', 'none', 'none', .03, .05], ['suspender-belt', 'french-briefs', 'sheer-stockings', 'suspender-belt', .1, .08],
  ['sheer-stockings', 'sport-briefs', 'sheer-stockings', 'none', .03, .09], ['pantyhose-01', 'sport-briefs', 'pantyhose-01', 'none', .03, .05]])
  fabric(id, `closePanel.click(); ${pick('garments', 'triangle')}; ${outfit(briefs, hose, belt)}`, aim(front(id, drop, x), 15, 2, .7), aim(front(id, drop, x), 22, 4, .17));
// Bare skin up close:   node tools/shoot.mjs <url> <outDir> skin
// The dressed and bare full figure, then six close views (key and side light) on a light, medium and dark tone.
// surf(x, y, dir): the rest surface point nearest (x, y) facing +z (dir 1) or -z (dir -1).
const surf = `window.surf=(x,y,dir)=>{const P=__lab.humanData.base0;let b=0,z=-1e9;for(let i=0;i<P.length;i+=3)if(Math.abs(P[i]-x)<.012&&Math.abs(P[i+1]-y)<.012&&dir*P[i+2]>z){z=dir*P[i+2];b=i;}return [P[b],P[b+1],P[b+2]];};
  window.light=on=>{if(sideLight.getAttribute('aria-pressed')!==String(on))sideLight.click();}`;
const CLOSE = [
  ['breast', aim('Array.from(__lab.soft.pos.subarray(3*__lab.humanData.tip[1],3*__lab.humanData.tip[1]+3))', 22, 4, .3)],
  ['abdomen', aim('surf(.02,(L.leftUnderbust.position[1]+L.pelvis.position[1])/2,1)', 0, 2, .3)],
  ['inner-thigh', aim('surf(.06,(L.leftHip.position[1]+L.leftKnee.position[1])/2+.04,1).map((v,i)=>i===0?.01:v)', 0, -6, .42)],
  ['back', aim('surf(0,L.leftUnderbust.position[1]-.04,-1)', 180, 4, .4)],
  ['knee', aim('surf(L.leftKnee.position[0],L.leftKnee.position[1],1)', 18, 4, .28)],
  ['hand-back', aim(hand, 90, 0, .28)],
  ['armpit', aim('[.13,.26,0]', 55, -5, .45)],
];
const SKIN = [['dressed-full-front', desktop, `${surf}; closePanel.click(); click("[data-frame=full]"); click("[data-view=front]")`, 1500],
  ['dressed-full-back', desktop, 'click("[data-view=back]")']];
for (const [tone, hex] of [['light', '#f4dccb'], ['medium', '#e0b293'], ['dark', '#5c3b27']]) {
  SKIN.push([`${tone}-full-front`, desktop, `light(false); click('#skins [data-v="${hex}"]'); ${pick('hoseChoices', 'none')}; __lab.bra.state!=="off" && __lab.bra.release(); click("[data-frame=full]"); click("[data-view=front]")`, 1500],
    [`${tone}-full-back`, desktop, 'click("[data-view=back]")']);
  for (const [name, view] of CLOSE) SKIN.push([`${tone}-${name}-key`, desktop, 'light(false); ' + view], [`${tone}-${name}-side`, desktop, 'light(true)']);
}
// The feet:   node tools/shoot.mjs <url> <outDir> sole
// The feet framing's views (front, side, heel, toes, sole) and the backs of the knees, bare and in both hosiery
// types; the soles in every pattern, tone and body style; a torn sole; the ball and toe pads and the toenails up
// close; the camera buttons on a desktop and a phone.
const view = (frame, v) => `click("[data-frame=${frame}]"); click("[data-view=${v}]")`, hose = id => pick('hoseChoices', id);
// a run torn at the ball of the left foot, grown twice (legwear.js tearHose, as a hard pull does)
const tearSole = `(()=>{const g=[...__lab.legwear.values()].find(g=>g.hose&&g.mesh.visible),W=g.worn,f=__lab.humanData.floorY;let tip=-1/0;
  for(let i=0;i<g.asset.n;i++)if(W[3*i]>0&&W[3*i+1]<f+.02)tip=Math.max(tip,W[3*i+2]);
  let c=-1,best=1/0;for(let i=0;i<g.asset.n;i++)if(W[3*i]>0&&Math.abs(W[3*i+2]-(tip-.075))<.01&&W[3*i+1]<best){best=W[3*i+1];c=i;}
  g.pickPatch(c);g.startedAtRim=false;g.lastTear=0;g.runs.current=null;g.runs.aim.fromArray(W,3*c);g.hand.set(-.04,-.05,0);g.tearHose();g.tearHose();g.tearHose();g.release();})()`;
const SOLE = [['ui-desktop-feet', desktop, `closePanel.click(); ${view('feet', 'front')}`, 1200], ['ui-desktop-full', desktop, view('full', 'front')],
  ['ui-phone-feet', phone, `${view('feet', 'sole')}; document.body.classList.contains('panel-closed') || closePanel.click()`, 1200], ['ui-phone-full', phone, view('full', 'front')]];
for (const [outfit, setup] of [['bare', hose('none')], ['stockings', hose('sheer-stockings')], ['pantyhose', hose('pantyhose-01')]]) {
  SOLE.push([`${outfit}-feet-front`, desktop, `closePanel.click(); ${setup}; ${view('feet', 'front')}`, 1200]);
  for (const v of ['side', 'heel', 'toes', 'sole']) SOLE.push([`${outfit}-feet-${v}`, desktop, `click("[data-view=${v}]")`]);
  SOLE.push([`${outfit}-knee`, desktop, view('lower', 'knee')]);
}
for (const p of ['small', 'medium', 'large', 'lace']) SOLE.push([`stockings-${p}-sole`, desktop, `${hose('sheer-stockings')}; ${pick('hosePattern', p)}; ${view('feet', 'sole')}`, 800]);
SOLE.push(['pantyhose-small-sole', desktop, `${hose('pantyhose-01')}; ${pick('hosePattern', 'small')}`, 800]);
SOLE.push(['torn-sole', desktop, `${hose('sheer-stockings')}; ${view('feet', 'sole')}; ${tearSole}`, 800],
  ['torn-sole-close', desktop, aim('(()=>{const g=[...__lab.legwear.values()].find(g=>g.hose&&g.mesh.visible);return g.mesh.localToWorld(g.runs.items[0].c.clone()).toArray();})()', 0, -80, .22)]);
const ball = `(()=>{const P=__lab.humanData.base0,f=__lab.humanData.floorY;let t=-1/0;for(let i=0;i<P.length;i+=3)if(P[i]>0&&P[i+1]<f+.02)t=Math.max(t,P[i+2]);return [.085,f,t-.06];})()`;
for (const [tone, hex] of [['light', '#f4dccb'], ['medium', '#e0b293'], ['dark', '#5c3b27']])
  SOLE.push([`${tone}-sole`, desktop, `${hose('none')}; click('#skins [data-v="${hex}"]'); ${view('feet', 'sole')}`, 1500], [`${tone}-toes`, desktop, 'click("[data-view=toes]")'],
    [`${tone}-ball-close`, desktop, aim(ball, 10, -72, .16)], [`${tone}-toes-stockings`, desktop, `${hose('sheer-stockings')}; ${view('feet', 'toes')}`, 800]);
for (const s of ['standard', 'full', 'mature']) SOLE.push([`${s}-bare-sole`, desktop, `${pick('bodyStyles', s)}; ${hose('none')}; ${view('feet', 'sole')}`, 2500]);
for (const [name, v] of [['short', -1], ['long', 1]]) SOLE.push([`legs-${name}-sole`, desktop, `${pick('bodyStyles', 'standard')}; __lab.setLegs({length:${v}}); ${view('feet', 'sole')}`, 2500]);
// The navel:   node tools/shoot.mjs <url> <outDir> navel
// A 20 cm frame (key and side light) on three tones, the three body styles, both ends of the body band,
// the torso from the neck to the top of the thighs, and the same with briefs and pantyhose.
const navel = `(()=>{const H=__lab.humanData,{uv,src}=H.render;let b=0,d=1e9;for(let r=0;r<src.length;r++){const e=(uv[2*r]-.3809)**2+(uv[2*r+1]-.5679)**2;if(e<d){d=e;b=src[r];}}return Array.from(H.base3.subarray(3*b,3*b+3));})()`;
const bare = `${pick('hoseChoices', 'none')}; ${pick('briefChoices', 'none')}; __lab.bra.state!=="off" && __lab.bra.release()`;
const torso = aim('[0,(L.leftShoulder.position[1]+.13+L.leftHip.position[1]-.1)/2,0]', 0, 0, 1.75);
const NAVEL = [['setup', desktop, `${surf}; closePanel.click(); light(false); ${pick('bodyStyles', 'standard')}; click('#bands [data-v="32"]'); ${bare}`, 2500]];
for (const [tone, hex] of [['light', '#f4dccb'], ['medium', '#e0b293'], ['dark', '#5c3b27']])
  NAVEL.push([`${tone}-key`, desktop, `light(false); click('#skins [data-v="${hex}"]'); ` + aim(navel, 0, 4, .39), 1500], [`${tone}-side`, desktop, 'light(true)']);
NAVEL.push(['user-view', desktop, `light(false); click('#skins [data-v="#f4dccb"]'); ` + torso, 1500]);
for (const s of ['standard', 'full', 'mature']) NAVEL.push([`style-${s}`, desktop, `${pick('bodyStyles', s)}; click('#skins [data-v="#e0b293"]')`, 3000], [`style-${s}-close`, desktop, `${bare}; ` + aim(navel, 0, 4, .39)]);
for (const band of ['32', '36']) NAVEL.push([`band-${band}`, desktop, `${pick('bodyStyles', 'standard')}`, 3000], [`band-${band}-close`, desktop, `click('#bands [data-v="${band}"]'); ${bare}; ` + aim(navel, 0, 4, .39), 2500]);
NAVEL.push(['dressed-briefs-pantyhose', desktop, `${pick('briefChoices', 'sport-briefs')}; ${pick('hoseChoices', 'pantyhose-01')}; ` + aim(navel, 0, 4, .39), 2500], ['dressed-user-view', desktop, torso]);
// The overall look (exposure, lights, backdrop):   node tools/shoot.mjs <url> <outDir> look
// Both interfaces, the default outfit, the side light and strain, three skin tones, the darkest hosiery plain and netted.
const tone = hex => `click('#skins [data-v="${hex}"]')`;
const LOOK = [['ui-desktop', desktop, '', 1500], ['ui-phone', phone, 'click("[data-frame=full]"); click("[data-view=front]"); panelToggle.click()'],
  ['full-front', desktop, 'closePanel.click(); click("[data-frame=full]"); click("[data-view=front]")'], ['lower-front', desktop, 'click("[data-frame=lower]")'],
  ['detail', desktop, 'click("[data-frame=upper]"); click("[data-view=detail]")'], ['detail-sidelight', desktop, 'sideLight.click()'],
  ['full-sidelight', desktop, 'click("[data-frame=full]"); click("[data-view=front]")'],
  ['strain', desktop, 'sideLight.click(); click("[data-frame=upper]"); strainMode.click()'], ['upper-front', desktop, 'surfaceMode.click()']];
for (const [name, hex] of [['light', '#f4dccb'], ['dark', '#5c3b27']])
  LOOK.push([`${name}-full-front`, desktop, `${tone(hex)}; click("[data-frame=full]")`, 1500], [`${name}-detail`, desktop, 'click("[data-view=detail]")'], [`${name}-lower-front`, desktop, 'click("[data-frame=lower]"); click("[data-view=front]")']);
LOOK.push(['black-hose-lower-front', desktop, `${tone('#e0b293')}; ${pick('hoseColors', '#22252a')}`, 1500],
  ['black-fishnet-lower-front', desktop, pick('hosePattern', 'medium')], ['black-fishnet-thighs', desktop, aim(thighs, 0, -6, .75)]);
// The feet knitted plain to the tips:   node tools/shoot.mjs <url> <outDir> no-reinforce
// The soles, the feet from the side, the toes, the heels and the front, in both hosiery types; a net and lace under
// the feet; the lower-wear panel.
const NO_REINFORCE = [];
for (const [outfit, id] of [['stockings', 'sheer-stockings'], ['pantyhose', 'pantyhose-01']]) {
  NO_REINFORCE.push([`${outfit}-sole`, desktop, `closePanel.click(); ${pick('bodyStyles', 'standard')}; ${hose(id)}; ${pick('hosePattern', 'none')}; ${view('feet', 'sole')}`, 1500]);
  for (const v of ['side', 'toes', 'heel', 'front']) NO_REINFORCE.push([`${outfit}-${v}`, desktop, `click("[data-view=${v}]")`]);
}
for (const p of ['medium', 'lace']) NO_REINFORCE.push([`${p}-sole`, desktop, `${hose('sheer-stockings')}; ${pick('hosePattern', p)}; ${view('feet', 'sole')}`, 1200]);
NO_REINFORCE.push(['panel-lower-wear', desktop, `${pick('hosePattern', 'none')}; panelToggle.click(); click("[data-tab=lowerWear]")`, 800]);
// The S-shaped stance:   node tools/shoot.mjs <url> <outDir> stance [prefix...]
// Every style from four sides; bare; each upper and lower garment; two lower-body presets; the bent knee, the
// raised foot, the standing foot, hip and hand up close; the four gestures; the natural stance beside it (its
// own files, natural-* and sway-*: tools/shoot.mjs does not compose them); the panel on a desktop and a phone.
// Targets are body points and yaw is from the body's front (the stance turns the figure, the view buttons turn
// the body: aimAt carries both to the world).
const aimAt = (target, yaw, pitch, dist) => `(()=>{const L=__lab.humanData.landmarks,c=__lab.camera,t=new __lab.THREE.Vector3(...${target}).applyMatrix4(__lab.body.matrixWorld).toArray(),y=${yaw}*Math.PI/180+__lab.motion.yaw,p=${pitch}*Math.PI/180;
  c.position.set(t[0]+${dist}*Math.sin(y)*Math.cos(p),t[1]+${dist}*Math.sin(p),t[2]+${dist}*Math.cos(y)*Math.cos(p));c.lookAt(...t);c.updateMatrixWorld();})()`;
const stanceOf = s => `click('#stances [data-v="${s}"]'); __lab.tick(2, 1/120)`;
// after a change that rebuilds the body the view reframes itself on a later frame: aim once that is done
const later = (script, ms) => `setTimeout(() => { ${script} }, ${ms})`;
const centre = '[0,(L.leftShoulder.position[1]+__lab.humanData.floorY)/2+.02,0]', lowerCentre = '[0,(L.leftHip.position[1]+__lab.humanData.floorY)/2+.05,0]';
const outfit0 = `${pick('briefChoices', 'sport-briefs')}; ${pick('hoseChoices', 'sheer-stockings')}; ${pick('beltChoices', 'none')}; ${pick('garments', 'triangle')}; __lab.bra.state!=="on" && click("#dress")`;
const freeKnee = 'L.leftKnee.position', freeFoot = 'L.leftAnkle.position.map((v,i)=>v+[0,-.03,.06][i])', standFoot = 'L.rightAnkle.position.map((v,i)=>v+[0,-.03,.05][i])';
const rightHand = 'L.rightWrist.position.map((v,i)=>v+(i===1?-.06:0))';
// a pointer gesture in the page: down at a body point (pixel of its world position), moved by dx, dy pixels
const gesture = `window.gesture=(tool,point,dx,dy,frames)=>{const l=__lab,c=document.querySelector('#scene'),r=c.getBoundingClientRect(),v=new l.THREE.Vector3(...point).applyMatrix4(l.body.matrixWorld).project(l.camera);
  const x=r.x+(1+v.x)*r.width/2,y=r.y+(1-v.y)*r.height/2,ev=(t,X,Y)=>c.dispatchEvent(new PointerEvent(t,{clientX:X,clientY:Y,pointerId:7,button:0,buttons:t==='pointerup'?0:1,bubbles:true}));
  document.querySelector(tool).click();ev('pointerdown',x,y);for(let i=1;i<=frames;i++){ev('pointermove',x+dx*i/frames,y+dy*i/frames);l.tick(2,1/120);}window.endGesture=()=>ev('pointerup',x+dx,y+dy);}`;
const tipPoint = side => `Array.from(__lab.humanData.base0.subarray(3*__lab.humanData.tip[${side}],3*__lab.humanData.tip[${side}]+3)).map((v,i)=>v+[${-side * .012},-.012,0][i])`;
const crown = '(()=>{const P=__lab.humanData.base0,L=__lab.humanData.landmarks;let b=0,z=1;for(let i=0;i<P.length;i+=3)if(P[i]>.04&&P[i]<.1&&Math.abs(P[i+1]-L.pelvis.position[1]+.08)<.02&&P[i+2]<z){z=P[i+2];b=i;}return [P[b],P[b+1],P[b+2]];})()';
const cuffTop = `(()=>{const g=__lab.legwear.get('sheer-stockings'),W=g.worn;let b=0,y=-1;for(let i=0;i<g.asset.n;i++)if(W[3*i]>.03&&W[3*i+2]>0&&W[3*i+1]>y-.002&&W[3*i+2]>W[3*b+2]-.01){if(W[3*i+1]>y){y=W[3*i+1];b=i;}}return [W[3*b],W[3*b+1]-.012,W[3*b+2]];})()`;
const STANCE = [['ui-desktop-build', desktop, `${gesture}; ${pick('bodyStyles', 'standard')}; ${outfit0}; click("[data-tab=build]"); document.body.classList.contains("panel-closed") && panelToggle.click()`, 2500],
  ['ui-phone-build', phone, 'click("[data-frame=full]"); click("[data-view=front]"); click("[data-tab=build]"); document.body.classList.contains("panel-closed") && panelToggle.click()', 1200]];
for (const s of ['standard', 'full', 'mature']) STANCE.push(
  [`${s}-front`, desktop, `${pick('bodyStyles', s)}; ${outfit0}; closePanel.click(); click("[data-frame=full]"); ` + later(aimAt(centre, 0, 2, 3.9), 2000), 2500],
  [`${s}-three-quarter`, desktop, aimAt(centre, 35, 4, 3.9)], [`${s}-side`, desktop, aimAt(centre, 90, 2, 3.9)], [`${s}-back`, desktop, aimAt(centre, 180, 2, 3.9)]);
STANCE.push(['bare-front', desktop, `${pick('bodyStyles', 'standard')}; ${pick('hoseChoices', 'none')}; ${pick('briefChoices', 'none')}; __lab.bra.state!=="off" && __lab.bra.release(); __lab.tick(600, 1/120); ` + later(aimAt(centre, 0, 2, 3.9), 2000), 2500],
  ['bare-three-quarter', desktop, aimAt(centre, 35, 4, 3.9)], ['bare-back', desktop, aimAt(centre, 180, 2, 3.9)], ['bare-side', desktop, aimAt(centre, 90, 2, 3.9)]);
for (const id of ['triangle', 'bandeau', 'sport', 'classic', 'french', 'transparent', 'cotton-top'])
  STANCE.push([`bra-${id}`, desktop, `${pick('garments', id)}; ${pick('braColors', 'print')}; __lab.tick(200, 1/120); ` + aimAt('[0,L.leftUnderbust.position[1]+.03,0]', 20, 3, 1.1), 800]);
for (const [id, briefs, hose, belt] of [['sport-briefs', 'sport-briefs', 'none', 'none'], ['french-briefs', 'french-briefs', 'none', 'none'], ['french-thong', 'french-thong', 'none', 'none'],
  ['cotton-briefs', 'cotton-briefs', 'none', 'none'], ['string-2', 'string-2', 'none', 'none'], ['string-4', 'string-4', 'none', 'none'], ['suspender-belt', 'french-briefs', 'sheer-stockings', 'suspender-belt'],
  ['sheer-stockings', 'sport-briefs', 'sheer-stockings', 'none'], ['pantyhose-01', 'sport-briefs', 'pantyhose-01', 'none']])
  STANCE.push([`lower-${id}`, desktop, `${pick('briefChoices', briefs)}; ${pick('hoseChoices', hose)}; ${pick('beltChoices', belt)}; ` + aimAt(lowerCentre, 25, 2, 2.3), 1200],
    [`lower-${id}-back`, desktop, aimAt(lowerCentre, 200, 2, 2.3)]);
for (const preset of ['pear', 'slim']) STANCE.push([`preset-${preset}-front`, desktop, `${pick('briefChoices', 'sport-briefs')}; ${pick('hoseChoices', 'sheer-stockings')}; ${pick('beltChoices', 'none')}; click('#legPresets [data-v="${preset}"]'); ` + later(aimAt(centre, 0, 2, 3.9), 1000), 1500],
  [`preset-${preset}-three-quarter`, desktop, aimAt(centre, 35, 4, 3.9)], [`preset-${preset}-back`, desktop, aimAt(centre, 180, 2, 3.9)]);
STANCE.push(['knee-free-side', desktop, `click('#legPresets [data-v="standard"]'); ` + later(aimAt(freeKnee, 90, 0, .7), 1000), 1500], ['knee-free-front', desktop, aimAt(freeKnee, 10, 0, .7)], ['knee-back', desktop, aimAt(freeKnee, 180, 0, .8)],
  ['foot-free-side', desktop, aimAt(freeFoot, 80, 5, .5)], ['foot-free-three-quarter', desktop, aimAt(freeFoot, 35, 15, .5)], ['foot-standing', desktop, aimAt(standFoot, -40, 15, .5)],
  ['feet-bare-side', desktop, `${pick('hoseChoices', 'none')}; ` + aimAt('L.leftAnkle.position.map((v,i)=>(v+L.rightAnkle.position[i])/2)', 90, 3, .7), 800],
  ['view-feet', desktop, `${pick('hoseChoices', 'sheer-stockings')}; click("[data-frame=feet]"); click("[data-view=front]")`, 1200], ['view-feet-side', desktop, 'click("[data-view=side]")'],
  ['view-heel', desktop, 'click("[data-view=heel]")'], ['view-toes', desktop, 'click("[data-view=toes]")'], ['view-sole', desktop, 'click("[data-view=sole]")'],
  ['view-knee', desktop, 'click("[data-frame=lower]"); click("[data-view=knee]")', 800],
  ['hip-hand-right', desktop, `click("[data-frame=full]"); ` + aimAt(rightHand, -60, 0, .55), 800], ['hip-hand-right-front', desktop, aimAt(rightHand, -10, 0, .55)], ['hip-hand-left', desktop, aimAt('L.leftWrist.position.map((v,i)=>v+(i===1?-.06:0))', 70, 0, .55)]);
// the four gestures (the pull last: it can tear)
STANCE.push(['gesture-hold', desktop, `${pick('hoseChoices', 'sheer-stockings')}; ` + aimAt(tipPoint(1), 20, 4, .55) + `; gesture('#toolHold',${tipPoint(1)},0,0,40)`, 600],
  ['gesture-hold-end', desktop, 'endGesture(); __lab.tick(200, 1/120)'],
  ['gesture-squeeze', desktop, aimAt(tipPoint(-1), -15, 4, .45) + `; gesture('#toolSqueeze',${tipPoint(-1)},0,0,40)`, 600], ['gesture-squeeze-end', desktop, 'endGesture(); __lab.tick(200, 1/120)'],
  ['gesture-push', desktop, aimAt(crown, 200, 0, .7) + `; gesture('#toolPush',${crown},0,0,40)`, 600], ['gesture-push-end', desktop, 'endGesture(); __lab.tick(200, 1/120)'],
  ['gesture-pull', desktop, aimAt(cuffTop, 20, 0, .7) + `; gesture('#toolPinch',${cuffTop},0,70,40)`, 600], ['gesture-pull-end', desktop, 'endGesture(); __lab.tick(400, 1/120)']);
// the two stances side by side, same cameras
for (const s of ['natural', 'sway']) STANCE.push([`${s}-front`, desktop, `${stanceOf(s)}; ${outfit0}; click("[data-frame=full]"); ` + later(aimAt(centre, 0, 2, 3.9), 1500), 2000],
  [`${s}-three-quarter`, desktop, aimAt(centre, 35, 4, 3.9)], [`${s}-side`, desktop, aimAt(centre, 90, 2, 3.9)], [`${s}-back`, desktop, aimAt(centre, 180, 2, 3.9)]);
STANCE.push(['ui-phone-sway', phone, `${stanceOf('sway')}; click("[data-frame=full]"); click("[data-view=front]"); document.body.classList.contains("panel-closed") || closePanel.click()`, 1500]);
// Every stance of the table:   node tools/shoot.mjs <url> <outDir> stances [prefix...]
// Each in the default outfit (bra, briefs, stockings) from four sides and the lower body up close, then at the
// fullest corner of the lower-body slider box from the front and the lower body up close.
const STANCES = [];
const fullest = '{hips:1,buttocks:1,thigh:1,calf:1,length:1}', plain = '{hips:0,buttocks:0,thigh:0,calf:0,length:0}';
for (const s of ['natural', 'sway', 'wide', 'tiptoe', 'cross', 'stride']) STANCES.push(
  [`${s}-front`, desktop, `${pick('bodyStyles', 'standard')}; __lab.setLegs(${plain}); ${stanceOf(s)}; ${outfit0}; document.body.classList.contains("panel-closed") || closePanel.click(); click("[data-frame=full]"); ` + later(aimAt(centre, 0, 2, 3.9), 1500), 2000],
  [`${s}-side`, desktop, aimAt(centre, 90, 2, 3.9)], [`${s}-back`, desktop, aimAt(centre, 180, 2, 3.9)], [`${s}-three-quarter`, desktop, aimAt(centre, 35, 4, 3.9)],
  [`${s}-lower`, desktop, aimAt(lowerCentre, 25, 2, 2.3)], [`${s}-lower-back`, desktop, aimAt(lowerCentre, 200, 2, 2.3)],
  [`${s}-fullest-front`, desktop, `__lab.setLegs(${fullest}); ` + later(aimAt(centre, 0, 2, 3.9), 1000), 1500], [`${s}-fullest-lower`, desktop, aimAt(lowerCentre, 25, 2, 2.3)]);
STANCES.push(['ui-phone-stances', phone, `__lab.setLegs(${plain}); document.body.classList.contains("panel-closed") && panelToggle.click(); click("[data-tab=build]"); document.getElementById("stances").scrollIntoView()`, 1500]);
// Every arm pose:   node tools/shoot.mjs <url> <outDir> arms [prefix...]
// Each in the default outfit and the S-shaped stance from four sides, the upper body and the hand it moves up close (from
// two sides), then over the natural stance and the crossed legs (front and three-quarter); the panel on a phone.
const ARM_SHOTS = [];
const upperCentre = '[0,L.leftShoulder.position[1]-.12,0]';
// the hand each pose moves: [wrist, metres up to the hand's middle, the two yaws of its close-ups]
const HANDS = { down: ['leftWrist', -.07, [0, 90]], vee: ['leftWrist', .06, [0, 90]], up: ['leftWrist', .06, [0, 90]], raise: ['rightWrist', .06, [0, -90]] };
const handAt = a => `L.${HANDS[a][0]}.position.map((v,i)=>v+(i===1?${HANDS[a][1]}:0))`;
// the whole figure, the raised hands too
const figure = '[0,(Math.max(L.leftWrist.position[1],L.rightWrist.position[1],L.leftShoulder.position[1])+.1+__lab.humanData.floorY)/2,0]';
const whole = (yaw, pitch) => aimAt(figure, yaw, pitch, 4.6);
for (const a of Object.keys(HANDS)) ARM_SHOTS.push(
  [`${a}-front`, desktop, `${pick('bodyStyles', 'standard')}; __lab.setLegs(${plain}); ${stanceOf('sway')}; click('#arms [data-v="${a}"]'); __lab.tick(2, 1/120); ${outfit0}; document.body.classList.contains("panel-closed") || closePanel.click(); click("[data-frame=full]"); ` + later(whole(0, 2), 1500), 2000],
  [`${a}-side`, desktop, whole(90, 2)], [`${a}-back`, desktop, whole(180, 2)], [`${a}-three-quarter`, desktop, whole(35, 4)],
  [`${a}-upper`, desktop, aimAt(upperCentre, 30, 4, 1.5)],
  ...HANDS[a][2].map((yaw, k) => [`${a}-hand-${k + 1}`, desktop, aimAt(handAt(a), yaw, 5, .45)]),
  ...['natural', 'cross'].flatMap(s => [[`${a}-${s}-front`, desktop, `${stanceOf(s)}; ` + later(whole(0, 2), 1000), 1500], [`${a}-${s}-three-quarter`, desktop, whole(35, 4)]]));
ARM_SHOTS.push(['ui-phone-arms', phone, `document.body.classList.contains("panel-closed") && panelToggle.click(); click("[data-tab=build]"); document.getElementById("arms").scrollIntoView({block:"center"})`, 1500]);
// [mode] [prefix...]: only the shots whose name starts with one of the prefixes (each keeps its own setup)
// The labia (src/lips.js):   node tools/shoot.mjs <url>?stance=natural <outDir> lips
// Bare, standing: the full figure, then the pelvis from the front, from below and from behind; the thighs spread 25 and
// 40 degrees; one side pulled open; the other body styles; under briefs and under pantyhose. The camera aims at the
// middle of the cleft as the body stands on the stage (on a build without src/lips.js, for a before and after: by the
// pelvic detail's vertices on the standard topology; the pulled views then show nothing).
const cleft = `(()=>{const H=__lab.humanData,A=H.lipRest?.A??{fore:9432,aft:9408},P=H.base3;return new __lab.THREE.Vector3(...[0,1,2].map(c=>(P[3*A.fore+c]+P[3*A.aft+c])/2)).applyMatrix4(__lab.body.matrixWorld).toArray();})()`;
const spread = a => `__lab.setLegPose(${a ? JSON.stringify({ L: { flex: 0, abduct: a, turn: 0, knee: 0, pitch: 0, out: 0, tilt: 0, toes: 0 }, R: { flex: 0, abduct: a, turn: 0, knee: 0, pitch: 0, out: 0, tilt: 0, toes: 0 }, shift: [0, 0] }) : null})`;
const after = view => `setTimeout(()=>${view}, 900)`, under = aim(cleft, 0, -40, .24);
const LIPS = [['standing-full-front', square, `${pick('briefChoices', 'none')}; ${pick('hoseChoices', 'none')}; closePanel.click(); click("[data-frame=full]"); click("[data-view=front]")`, 2500],
  ['standing-pelvis-front', square, aim(cleft, 0, 0, .5)], ['standing-under-front', square, under], ['standing-under', square, aim(cleft, 0, -80, .26)],
  ['standing-three-quarter', square, aim(cleft, 35, -25, .3)], ['standing-under-back', square, aim(cleft, 180, -55, .3)],
  ['spread-25-under-front', square, `${spread(25)}; ${after(under)}`, 1800], ['spread-25-front', square, aim(cleft, 0, -10, .45)],
  ['spread-40-under-front', square, `${spread(40)}; ${after(under)}`, 1800], ['spread-40-front', square, aim(cleft, 0, -10, .45)],
  ['pulled-left-under-front', square, `${spread(0)}; setTimeout(()=>{__lab.pullLips?.(0,1); ${under}}, 900)`, 2200],
  ['pulled-half-under-front', square, `__lab.pullLips?.(0,.5); ${under}`, 900], ['let-go-under-front', square, `__lab.releaseLips?.(); ${under}`, 1200]];
for (const style of ['full', 'mature']) LIPS.push([style + '-pelvis-front', square, `${pick('bodyStyles', style)}; ${after(aim(cleft, 0, 0, .5))}`, 3000], [style + '-under-front', square, under]);
LIPS.push(['briefs-pelvis-front', square, `${pick('bodyStyles', 'standard')}; ${pick('briefChoices', 'sport-briefs')}; ${after(aim(cleft, 0, 0, .5))}`, 3000], ['briefs-under-front', square, under],
  ['pantyhose-under-front', square, `${pick('briefChoices', 'none')}; ${pick('hoseChoices', 'pantyhose-01')}; ${after(under)}`, 2500], ['pantyhose-pelvis-front', square, aim(cleft, 0, 0, .5)]);
const picked = process.argv.slice(5), all = { pose: POSE, stance: STANCE, stances: STANCES, arms: ARM_SHOTS, legs: LEGS, lips: LIPS, skin: SKIN, fabric: FABRIC, navel: NAVEL, look: LOOK, sole: SOLE, 'no-reinforce': NO_REINFORCE }[process.argv[4]] ?? VIEWS;
const shots = picked.length && process.argv[4] !== 'reaction' ? all.filter(([name]) => picked.some(p => name.startsWith(p))) : all;

// The pull reaction:   node tools/shoot.mjs <url> <outDir> reaction [case...]
// Real pointer drags on each garment (frames driven by hand), from the front and three-quarter view:
// <case>-<view>-0-rest, 1-half, 2-max (held), 3-rebound (0.15 s after letting go), 3b-overshoot (0.4 s), 4-settled.
// [name, body style, outfit (lower-wear choices), layer or 'bra', grip (metres below the garment top, side: +1 left,
//  -1 right), pull at its maximum (metres in the view plane: screen right, up)]
const REACTION = [
  ['thigh-standard', 'standard', {}, 'sheer-stockings', [.13, 1], [.12, .015, .05]],
  ['thigh-full', 'full', {}, 'sheer-stockings', [.13, 1], [.12, .015, .05]],
  ['thigh-mature', 'mature', {}, 'sheer-stockings', [.13, 1], [.12, .015, .05]],
  ['cuff-right', 'standard', {}, 'sheer-stockings', [.015, -1], [-.07, -.10, .06]],
  ['waistband', 'standard', {}, 'sport-briefs', [.012, 1], [.10, -.06, .10]],
  ['garter', 'standard', { beltChoices: 'suspender-belt' }, 'suspender-belt', [.15, 1], [.10, .06, .12]],
  ['bra', 'standard', {}, 'bra', [0, 1], [.09, .02]],
];
const REACTION_VIEWS = [['front', 0], ['three-quarter', 40]];
function reactionProbe() {
  const l = window.__lab, T = l.THREE, canvas = document.querySelector('#scene'), v = new T.Vector3();
  const H = () => l.humanData, box = () => canvas.getBoundingClientRect();
  const pixel = world => { v.copy(world).project(l.camera); const r = box(); return { x: Math.round(r.x + (1 + v.x) * r.width / 2), y: Math.round(r.y + (1 - v.y) * r.height / 2) }; };
  window.rx = {
    camera(yaw) {
      const b = H().bounds, y = (b.min[1] + b.max[1]) / 2 - .03, a = yaw * Math.PI / 180, d = 4.1, c = l.camera;
      c.position.set(d * Math.sin(a), y + .25, d * Math.cos(a)); c.lookAt(0, y, 0); c.updateMatrixWorld();
    },
    // the visible point of the garment to hold: world position and pixel
    target(id, drop, side) {
      if (id === 'bra') {
        const bra = l.bra, s = l.soft, tip = new T.Vector3().fromArray(s.pos, 3 * H().tip[side]);
        const order = Array.from({ length: bra.n }, (_, k) => k).sort((a, b) =>
          v.fromArray(bra.pos, 3 * a).distanceTo(tip) - new T.Vector3().fromArray(bra.pos, 3 * b).distanceTo(tip));
        for (const k of order.slice(0, 400)) {
          const w = new T.Vector3().fromArray(bra.pos, 3 * k), p = pixel(w), hit = l.pickAt(p.x, p.y);
          if (hit?.kind === 'bra' && document.elementFromPoint(p.x, p.y) === canvas) return { ...p, world: w.toArray() };
        }
        throw Error('no visible bra cloth');
      }
      const g = l.legwear.get(id), P = g.pos, height = g.tops[side > 0 || !g.legCuffs ? 0 : 1] - drop;
      const ids = Array.from({ length: g.asset.n }, (_, i) => i).filter(i => side * P[3 * i] > .02);
      ids.sort((a, b) => Math.abs(P[3 * a + 1] - height) - .3 * P[3 * a + 2] - Math.abs(P[3 * b + 1] - height) + .3 * P[3 * b + 2]);
      for (const i of ids) {
        const w = g.drawnPoint(i, new T.Vector3()); g.mesh.localToWorld(w);
        const p = pixel(w), hit = l.pickAt(p.x, p.y);
        if (hit?.kind === 'legwear' && hit.layer === id && document.elementFromPoint(p.x, p.y) === canvas) return { ...p, world: w.toArray() };
      }
      throw Error('no visible ' + id);
    },
    // the pixel of the grip moved by a body-local offset
    at(world, offset, f) {
      // in the view plane: offset[0] along the screen's right, offset[1] up (the same pull in every view)
      const right = new T.Vector3().setFromMatrixColumn(l.camera.matrixWorld, 0), upward = new T.Vector3().setFromMatrixColumn(l.camera.matrixWorld, 1);
      const d = right.multiplyScalar(offset[0]).addScaledVector(upward, offset[1]);
      return pixel(new T.Vector3(...world).addScaledVector(d, f));
    },
    state() {
      const p = l.reflex.posture, h = l.held;
      return { left: +p.left.toFixed(3), right: +p.right.toFixed(3), roll: +(p.roll * 180 / Math.PI).toFixed(2), pitch: +(p.pitch * 180 / Math.PI).toFixed(2),
        shift: [+(p.shift.x * 1000).toFixed(1), +(p.shift.z * 1000).toFixed(1)], tension: h ? +h.tension.toFixed(2) : 0, tears: Array.from(l.legwear.values()).reduce((n, g) => n + g.tears, 0) };
    },
  };
}
async function reactionShots(evaluate, call, cases) {
  const mouse = (type, p) => call('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
  const capture = async name => { const { data } = await call('Page.captureScreenshot', { format: 'png' }); await writeFile(path.join(out, name + '.png'), Buffer.from(data, 'base64')); };
  await evaluate('(' + reactionProbe + ')(); click("#closePanel"); click("[data-frame=full]"); click("#toolPinch"); 0');
  for (const [name, style, outfit, id, [drop, side], pull] of REACTION) {
    if (cases.length && !cases.includes(name)) continue;
    await evaluate(`${pick('bodyStyles', style)}; 0`);
    for (let n = 0; n < 200 && !await evaluate(`__lab.humanData.styleId===${JSON.stringify(style)}`); n++) { await pause(50); await evaluate('stepScreen(); 0'); }
    const choices = { briefChoices: 'sport-briefs', hoseChoices: 'sheer-stockings', beltChoices: 'none', ...outfit };
    await evaluate(Object.entries(choices).map(([group, v]) => pick(group, v)).join(';') + '; __lab.bra.state!=="on" && click("#dress"); __lab.tick(400, 1/120); 0');
    for (const [view, yaw] of REACTION_VIEWS) {
      await evaluate(`rx.camera(${yaw}); __lab.tick(2, 1/120); 0`);
      const grip = await evaluate(`rx.target(${JSON.stringify(id)}, ${drop}, ${side})`), log = [];
      const at = f => evaluate(`rx.at(${JSON.stringify(grip.world)}, ${JSON.stringify(pull)}, ${f})`);
      await evaluate("__lab.tick(30, 1/120); 0"); await capture(`${name}-${view}-0-rest`);
      await mouse('mousePressed', grip); await evaluate('__lab.tick(4, 1/120); 0');
      const steps = 24;
      for (let i = 1; i <= steps; i++) {
        await mouse('mouseMoved', await at(i / steps)); await evaluate('__lab.tick(4, 1/120); 0');
        if (i === steps / 2) { log.push(['half', await evaluate('rx.state()')]); await capture(`${name}-${view}-1-half`); }
      }
      await evaluate('__lab.tick(60, 1/120); 0'); log.push(['max', await evaluate('rx.state()')]); await capture(`${name}-${view}-2-max`);
      await mouse('mouseReleased', await at(1)); await evaluate('__lab.tick(18, 1/120); 0');
      log.push(['rebound', await evaluate('rx.state()')]); await capture(`${name}-${view}-3-rebound`);
      await evaluate('__lab.tick(30, 1/120); 0'); log.push(['overshoot', await evaluate('rx.state()')]); await capture(`${name}-${view}-3b-overshoot`);
      await evaluate('__lab.tick(360, 1/120); 0'); log.push(['settled', await evaluate('rx.state()')]); await capture(`${name}-${view}-4-settled`);
      console.log(name, view, log.map(([k, s]) => k + ' ' + JSON.stringify(s)).join(' | '));
      await evaluate(Object.entries(choices).map(([group, v]) => pick(group, v)).join(';') + '; __lab.bra.state!=="on" && click("#dress"); __lab.tick(200, 1/120); 0');
    }
  }
}

const profile = await mkdtemp(path.join(tmpdir(), 'corpus-shoot-'));
const exe = process.env.CHROME_PATH ?? (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'google-chrome');
const browser = spawn(exe, ['--headless', ...AWAKE, '--no-first-run', '--hide-scrollbars', '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'], { stdio: 'ignore' });
const exited = once(browser, 'close');
// the headless Chrome goes with this process however it ends (an interrupt, a kill, a hang on the way out)
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => { browser.kill('SIGKILL'); process.exit(128 + (signal === 'SIGINT' ? 2 : signal === 'SIGTERM' ? 15 : 1)); });
process.on('exit', () => { if (browser.exitCode === null && browser.signalCode === null) browser.kill('SIGKILL'); });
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
  // the reaction sequences step the frames themselves
  if (process.argv[4] === 'reaction') await call('Page.addScriptToEvaluateOnNewDocument', { source:
    'let clock=0;const queue=[];window.requestAnimationFrame=fn=>queue.push(fn);window.stepScreen=()=>{clock+=1000/60;queue.splice(0).forEach(fn=>fn(clock));};' });
  await call('Page.navigate', { url });
  for (const deadline = Date.now() + 45000; !await evaluate('Boolean(window.__lab) && (window.stepScreen?.(), document.getElementById("loading").hidden)');) {
    assert.ok(Date.now() < deadline, 'Model failed to load from ' + url); await pause(100);
  }
  await evaluate('window.click = selector => document.querySelector(selector).click(); 0');
  await mkdir(out, { recursive: true });
  if (process.argv[4] === 'reaction') { await evaluate('stepScreen(); 0'); await reactionShots(evaluate, call, process.argv.slice(5)); }
  else for (const [name, viewport, script, settle = 400] of shots) {
    await call('Emulation.setDeviceMetricsOverride', viewport); await pause(250); // the breakpoint listener reopens or closes the panel
    await evaluate(script + '; 0'); await pause(settle); // layout, ResizeObserver, texture decodes and body-style loads
    await evaluate('__lab.tick(240, 1/120); 0'); await pause(150); await evaluate('__lab.tick(2, 1/120); 0');
    const { data } = await call('Page.captureScreenshot', { format: 'png' });
    await writeFile(path.join(out, name + '.png'), Buffer.from(data, 'base64'));
    console.log(path.join(out, name + '.png'));
  }
} finally {
  browser.kill(); await Promise.race([exited, pause(3000).then(() => browser.kill('SIGKILL'))]); await rm(profile, { recursive: true, force: true, maxRetries: 3 });
}
