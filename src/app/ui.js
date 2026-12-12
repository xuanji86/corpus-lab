// Panel, toolbar, tabs and stage buttons: builds the choice chips and swatches and wires every control
// to the figure / view / input / stage operations. Reflects state back through syncUI and the change notifications.
import { US_CUPS } from '../cup-size.js';
import { bodyBands, CUPS, LEG_PRESETS } from '../human.js';
import { HOSE_CUTS } from '../hosiery-cuts.js';
import { LIMBS } from './limbs.js';
import * as rings from './rings.js';
import { setSideLight, onChange } from './stage.js';
import * as figure from './figure.js';
import * as view from './view.js';
import * as input from './input.js';
import { changePosture } from './transition.js';
import { installStudio } from './studio.js';
import { setSound, isOn } from './sound.js';

const { params, lowerSelection, lowerDyes } = figure;
const $ = id => document.getElementById(id);
const SHAPE_NAMES = { round: '圆润', teardrop: '水滴', bell: '钟形', conical: '锥形', eastwest: '外扩', relaxed: '自然下垂' };
const NIPPLE_NAMES = { protrude: '凸起', flat: '扁平', puffy: '乳晕隆起', inverted: '内陷', long: '长' };
const LEG_NAMES = { standard: '标准', hourglass: '沙漏', pear: '梨形', athletic: '运动', slim: '纤细' };
const AREOLA = ['#e2b2a8', '#d4958c', '#c07c74', '#a7655a', '#8a5444', '#6a3f31', '#4a2c22'];
const SKINS = ['#f4dccb', '#ecc7ad', '#e0b293', '#c99572', '#a87452', '#83563a', '#5c3b27'];
const BRAS = ['#23494d', 'print', '#1c1a1f', '#f1ece4', '#9b1b2c', '#e7a9b6', '#26406a', '#4b2c5c']; // 'print': the garment's own printed fabric
const clothCamera = $('clothCamera');

// ---- reflecting state --------------------------------------------------------
const fitMessage={loose:'下围偏松，后围自然垂落。',open:'后扣或系带未合拢。','cannot-pull-over':'这件上衣的下围无法套过当前胸廓。'};
onChange(what => {
  switch (what) {
    case 'posture': case 'reposed': syncUI(false); break; // an arm or a leg let go: no arm or stance chip is its pose
    case 'redress': clothCamera.hidden = true; break;
    case 'dressed': {
      const fitStatus=$('braFitStatus');
      fitStatus.textContent=fitMessage[figure.bra.bandFit]??'';fitStatus.hidden=!fitStatus.textContent;
      $('dress').hidden = figure.bra.state==='on';
      break;
    }
    case 'lower': $('undo').hidden = !figure.canUndoTear(); break;
    case 'cloth':
      $('undo').hidden = !figure.canUndoTear();
      $('dress').hidden = figure.bra.state === 'on';
      clothCamera.hidden = figure.bra.state !== 'off';
      break;
    case 'sizing': updateSizing(); break;
    case 'framing':
      showAngles();
      clothCamera.setAttribute('aria-pressed',false);
      for (const button of document.querySelectorAll('[data-frame]')) button.setAttribute('aria-pressed',button.dataset.frame===view.getFraming());
      break;
    case 'cloth-view': // following the garment takes the place of the body framings in the same group
      clothCamera.setAttribute('aria-pressed', true);
      for (const button of document.querySelectorAll('[data-frame]')) button.setAttribute('aria-pressed', false);
      break;
    case 'portrait': syncHead(); break;
    case 'rendered': $('loading').hidden = true; break;
  }
});

function updateSizing() {
  const m=figure.human?.measurements;if(!m)return;
  const {band,cup}=figure.measuredBraSize();
  const rows=[['上胸围',m.bustCm],['下胸围',m.underbustCm]].map(([name,cm])=>[name,cm.toFixed(1)+' cm',(cm/2.54).toFixed(1)+' in']);
  const bodySize=band && cup ? 'US '+band+cup : '超出尺码表';
  $('sizeValue').value=bodySize;
  // Laid out as a name / cm / in table; the spaces keep the output's value readable as one line.
  $('bustMeasures').replaceChildren(...rows.flat().flatMap(text=>[Object.assign(document.createElement('span'),{textContent:text}),' ']));
  $('size').setAttribute('aria-valuetext',bodySize+'，'+rows.map(r=>r.join(' ')).join('，'));
  $('garmentSize').value='US '+params.braBand+params.braCup;
  $('autoBraSize').checked=params.autoBraSize;
  for(const [group,value] of [['braBands',String(params.braBand)],['braCups',params.braCup]])
    for(const b of document.querySelectorAll('#'+group+' .chip'))b.setAttribute('aria-pressed',b.dataset.v===value);
}
export function syncUI(sliders = true) {
  updateSizing();
  for (const [group,value] of [['bodyStyles',figure.H.styleId],['stances',params.support||params.legPose?null:params.stance],['supports',params.support],['arms',params.arms],['bands',String(params.band)],['briefChoices',lowerSelection.briefs||'none'],['hoseChoices',lowerSelection.hosiery||'none'],['hosePattern',figure.hoseLook.pattern],['hoseToe',figure.hoseLook.toe],['hoseWelt',figure.hoseLook.welt],['beltChoices',lowerSelection.belt||'none'],['briefColors',lowerDyes.get(lowerSelection.briefs)??'print'],['hoseColors',lowerDyes.get(lowerSelection.hosiery)??'print']]) {
    for (const b of document.querySelectorAll('#'+group+' [data-v]')) b.setAttribute('aria-pressed',b.dataset.v===value);
  }
  $('bounce').disabled=!!params.support; $('supportHint').hidden=!params.support;
  $('weltLabel').hidden = $('hoseWelt').hidden = !!HOSE_CUTS[lowerSelection.hosiery]?.tights;
  for (const b of document.querySelectorAll('#garments .chip')) b.setAttribute('aria-pressed', b.dataset.v === params.garment);
  for (const b of document.querySelectorAll('#shapes .chip')) b.setAttribute('aria-pressed', b.dataset.v === params.shape);
  for (const b of document.querySelectorAll('#cups .chip')) b.setAttribute('aria-pressed', Math.abs(CUPS[b.dataset.v] - params.size) < .02);
  for (const b of document.querySelectorAll('#nipples .chip')) b.setAttribute('aria-pressed', b.dataset.v === params.nipple);
  for (const [id, key] of [['areolaColors', 'areolaColor'], ['skins', 'skin'], ['braColors', 'bra']])
    for (const b of document.querySelectorAll(`#${id} .sw[data-v]`)) b.setAttribute('aria-pressed', b.dataset.v === params[key]);

  for (const input of document.querySelectorAll('#panel input[type=range][data-k]')) {
    if (sliders) input.value = params[input.dataset.k];
    const fill = showFill(input);
    if (input.id !== 'size') input.setAttribute('aria-valuetext', fill);
  }
  for (const [id, key] of [['areolaColors','areolaColor'], ['skins','skin']]) {
    document.querySelector('#' + id + ' input').value = params[key];
  }
  for (const input of document.querySelectorAll('#panel input[type=range][data-leg]')) {
    if (sliders) input.value = params.legs[input.dataset.leg];
    input.setAttribute('aria-valuetext', showFill(input));
  }
  for (const b of document.querySelectorAll('#legPresets .chip')) b.setAttribute('aria-pressed', Object.entries(LEG_PRESETS[b.dataset.v]).every(([k, v]) => v === params.legs[k]));
  syncLimb();
}

// ---- builders ------------------------------------------------------------------
// The slider track fills up to the thumb; returns that position as a percentage.
function showFill(input) {
  const fill = Math.round(100 * (+input.value - +input.min) / (+input.max - +input.min)) + '%';
  input.style.setProperty('--fill', fill);
  return fill;
}
function chips(el, names, onPick) {
  for (const [k, label] of Object.entries(names)) {
    const b = document.createElement('button'); b.className = 'chip'; b.textContent = label; b.dataset.v = k;
    b.onclick = () => { onPick(k); syncUI(); }; el.append(b);
  }
}
function swatches(el, colors, key, custom = true) {
  for (const c of colors) {
    const b = document.createElement('button'); b.className = 'sw'; b.dataset.v = c;
    if (c === 'print') { b.classList.add('original-fabric'); b.textContent = '原配'; }
    else b.style.backgroundColor = c; // only the colour: the clip in studio.css keeps a touch margin around the dot
    b.setAttribute('aria-label', c === 'print' ? '原配面料' : c);
    b.onclick = () => { setColor(key, c); }; el.append(b);
  }
  if (custom) {
    const w = document.createElement('label'); w.className = 'sw custom'; w.title = '自定义';
    const i = document.createElement('input'); i.type = 'color'; i.setAttribute('aria-label', key === 'skin' ? '自定义肤色' : key === 'hosiery' ? '自定义丝袜颜色' : '自定义乳晕颜色'); i.value = params[key] ?? '#22252a'; i.oninput = () => setColor(key, i.value);
    w.append(i); el.append(w);
  }
}
function setColor(key, c) { figure.setColor(key, c); syncUI(); }
function syncHead() {
  $('studioSkin').checked=figure.look.studio;
  $('gaze').checked=figure.look.follow;
  $('showHead').checked=figure.look.head;
  $('headOptions').hidden=!figure.headVisible();
  for (const id of ['hair','expression']) for(const b of $(id).children)
    b.setAttribute('aria-pressed',b.dataset.v===figure.look[id]);
  const status=$('headStatus');
  status.hidden=!figure.look.head || figure.headVisible();
  status.textContent='穿好上衣和短裤，切回表面模式即可显示头部。';
}
$('showHead').onchange=async e=>{
  const box=e.target, status=$('headStatus');
  box.disabled=true; status.hidden=false; status.textContent='正在载入头部模型…';
  try { await figure.setLook('head',box.checked); syncHead(); }
  catch(error) { console.error(error); syncHead(); status.hidden=false; status.textContent='头部载入失败，请重新开启再试。'; }
  finally { box.disabled=false; }
};
chips($('hair'),{short:'短发',bob:'齐颈',bun:'盘发',none:'无发'},k=>{figure.setLook('hair',k);syncHead();});
chips($('expression'),{neutral:'自然',smile:'微笑',blink:'闭眼'},k=>{figure.setLook('expression',k);syncHead();});
$('portrait').onclick=()=>view.preset('portrait');
$('gaze').onchange=e=>figure.setLook('follow',e.target.checked);
$('studioSkin').onchange=e=>figure.setLook('studio',e.target.checked);

// ---- body ------------------------------------------------------------------------
let styleRequest = 0;
async function switchBody(id) {
  const request=++styleRequest, status=$('styleStatus');
  if (id===figure.H.styleId) { status.hidden=true; return; }
  status.textContent='正在贴合衣物…'; status.hidden=false;
  try {
    const next=await figure.loadStyle(id);
    if (request!==styleRequest) return;
    figure.useStyle(next);
    view.reframeAfterRefit(false);
    syncUI();
    status.hidden=true;
  } catch (error) {
    if (request!==styleRequest) return;
    status.textContent='体型载入失败，点选该体型可重试。'; console.error(error);
  }
}
chips($('bodyStyles'), Object.fromEntries(Object.entries(figure.H.bodyStyles).map(([id,s])=>[id,s.label])), switchBody);
chips($('stances'), Object.fromEntries(figure.stanceIds.map(id => [id, id === 'natural' ? '自然' : figure.rawBody.stances[id].label])), k => params.support ? changePosture(figure.setStance,k) : figure.setStance(k));
chips($('supports'), {sit:'坐姿',kneel:'跪姿',lie:'仰卧'}, k=>changePosture(figure.setSupport,k));
chips($('arms'), Object.fromEntries(figure.armIds.map(id => [id, id === 'down' ? '垂手' : figure.rawBody.armPoses[id].label])), k => figure.setArms(k));
chips($('legPresets'), LEG_NAMES, k => figure.setLegs(LEG_PRESETS[k]));
for (const input of document.querySelectorAll('#panel input[type=range][data-leg]')) {
  const prepare=()=>figure.prepareSlider(input.dataset.leg);
  input.addEventListener('pointerenter',prepare);
  input.addEventListener('focus',prepare);
  let pointer=null, keyboard=false;
  input.onpointerdown = e => {
    if (e.button!==0 || !e.isPrimary) return;
    pointer=e.pointerId; input.setPointerCapture(pointer);
  };
  input.onkeydown=e=>{
    if (/^(Arrow(Left|Right|Up|Down)|Page(Up|Down)|Home|End)$/.test(e.key)) keyboard=true;
  };
  input.oninput = () => {
    if(pointer===null && !keyboard)figure.setLegs({[input.dataset.leg]:+input.value});
    else figure.previewLegs(input.dataset.leg,+input.value);
    syncUI(false);
  };
  input.onlostpointercapture = input.onpointercancel = input.onblur = input.onkeyup = e => {
    if (e.type==='keyup' && !keyboard) return;
    if (pointer!==null || keyboard) { pointer=null; keyboard=false; figure.finishPreview(); }
  };
}

// ---- a limb's angles: limb → joint → direction (limbs.js) ----
let limb = 'armL', held = null;
const limbSliders = {};
for (const [id, L] of Object.entries(LIMBS)) {
  const box = document.createElement('div'); box.hidden = id !== limb; box.dataset.limb = id;
  limbSliders[id] = [];
  for (const j of L.joints) {
    const row = document.createElement('div'); row.className = 'field';
    const name = document.createElement('span'); name.className = 'label'; name.textContent = j.name;
    const list = document.createElement('div');
    for (const d of j.dirs) {
      const field = document.createElement('label'); field.className = 'field'; field.append(d.name);
      const input = document.createElement('input'); input.type = 'range'; input.step = '1'; input.dataset.angle = d.key;
      input.setAttribute('aria-label', L.label + j.name + d.name);
      input.oninput = () => { held = input; L.set(d.key, +input.value); syncLimb(); };
      input.onchange = () => { held = null; L.end(); syncLimb(); };
      field.append(input); list.append(field); limbSliders[id].push(input);
    }
    row.append(name, list); box.append(row);
  }
  $('limbSliders').append(box);
}
chips($('limbs'), Object.fromEntries(Object.entries(LIMBS).map(([id, L]) => [id, L.label])), id => { limb = id; });
// The shown limb's sliders: each one's range given the others, and its value (but the one held: it is where the hand is)
function syncLimb() {
  const L = LIMBS[limb], a = L.state();
  for (const box of $('limbSliders').children) box.hidden = box.dataset.limb !== limb;
  for (const b of $('limbs').children) b.setAttribute('aria-pressed', b.dataset.v === limb);
  for (const input of limbSliders[limb]) {
    const key = input.dataset.angle, [lo, hi] = L.range(a, key);
    input.min = Math.floor(lo); input.max = Math.ceil(hi);
    if (input !== held) input.value = Math.round(a[key]);
    input.setAttribute('aria-valuetext', Math.round(a[key]) + '°'); showFill(input);
  }
}
// An arm or a leg dragged on the stage: its sliders shown, following it
onChange(what => {
  if (what !== 'arm' && what !== 'leg' && what !== 'reshaped') return;
  const side = (what === 'leg' ? figure.legDragNow() : figure.armDragNow())?.side;
  if (LIMBS[what + side]) limb = what + side;
  syncLimb();
});
const bands=[32,34,36,38,40,42,44,46];
const bodyBandGroup=$('bands'),allowed=bodyBands();
chips(bodyBandGroup,Object.fromEntries(allowed.map(n=>[n,String(n)])),value=>{
  const next=Number(value);
  if(next!==params.band && allowed.includes(next)){
    const keepView=!view.isFollowingCloth();
    figure.setBand(next);
    view.reframeAfterRefit(keepView);
    syncUI();
  }
});
chips($('braBands'),Object.fromEntries(bands.map(n=>[n,String(n)])),value=>figure.setBraBand(Number(value)));

// ---- lower wear ------------------------------------------------------------------
for (const [kind, group] of [['briefs','briefChoices'],['belt','beltChoices']]) {
  const choices = { none:'无' };
  for (const a of Object.values(figure.H.lowerGarments)) if (a.category===kind) choices[a.id]=a.label;
  chips($(group),choices,id=>figure.chooseLower(kind,id));
}
swatches($('briefColors'),['print','#23494d','#192432','#642e49','#d3b49c'],'briefs',false);
const denier=$('hoseDenier'), gloss=$('hoseGloss');
const finishes={matte:0,soft:.5,bright:.78,oil:1};
const pickHose=id=>{
  const old=lowerSelection.hosiery;
  // Each pattern retains its own dye, including the original white pantyhose.
  if (id!=='none' && id!=='pantyhose-01' && !lowerDyes.has(id)) lowerDyes.set(id,'#22252a');
  if (id==='hose-thermal' && old!==id && +denier.value<80) { denier.value=120; denier.oninput(); }
  figure.chooseLower('hosiery',id);
};
chips($('hoseOff'),{none:'不穿'},pickHose);
for(const [id,cut] of Object.entries(HOSE_CUTS)) chips($(cut.tights?'tightsCuts':'stockingCuts'),{[id]:cut.label},pickHose);
const dyes={'#161619':'黑色','#22252a':'墨黑','#555861':'烟灰','#94979c':'银灰','#463324':'咖啡','#6e4a45':'栗棕','#304259':'藏青','#702d40':'酒红','#f5ead7':'象牙白','#ffffff':'白色','#ecd0b6':'浅肤','#cfb595':'自然肤','#af8262':'蜜糖肤','#855740':'深肤'};
swatches($('hoseColors'),['print',...Object.keys(dyes)],'hosiery');
for (const b of $('hoseColors').querySelectorAll('button')) if (dyes[b.dataset.v]) b.title=b.ariaLabel=dyes[b.dataset.v];
chips($('hosePattern'),{none:'素面',dots:'波点',diamond:'菱格',stripe:'竖纹',seam:'后缝',small:'小网',medium:'中网',large:'大网',lace:'蕾丝',floral:'花卉'},k=>figure.setHoseLook('pattern',k));
chips($('hoseWelt'),{plain:'平口',wide:'宽蕾丝',narrow:'窄蕾丝',grip:'防滑'},k=>figure.setHoseLook('welt',k));
chips($('hoseToe'),{standard:'常规',sheer:'透明',reinforced:'加固',open:'露趾',stirrup:'踩脚'},k=>figure.setHoseLook('toe',k));
chips($('hoseWeights'),{3:'3 D',10:'10 D',20:'20 D',60:'60 D',120:'120 D'},k=>{denier.value=k;denier.oninput();});
chips($('hoseFinish'),{matte:'哑光',soft:'柔光',bright:'亮光',oil:'油亮'},k=>{gloss.value=finishes[k];gloss.oninput();});
denier.oninput=()=>{
  figure.setHoseDenier(+denier.value);
  showFill(denier);
  denier.setAttribute('aria-valuetext',$('hoseDenierValue').textContent=denier.value+' D');
  for(const b of $('hoseWeights').children)b.setAttribute('aria-pressed',b.dataset.v===denier.value);
};
denier.oninput();
gloss.oninput=()=>{
  figure.setHoseLook('gloss',+gloss.value);
  gloss.setAttribute('aria-valuetext',showFill(gloss));
  for(const b of $('hoseFinish').children)b.setAttribute('aria-pressed',finishes[b.dataset.v]===+gloss.value);
};
gloss.oninput();
$('breathing').onchange=e=>figure.setBreathing(e.target.checked);

// ---- shape, garment, colours -------------------------------------------------------
for (const b of document.querySelectorAll('[data-frame]')) b.onclick=()=>view.setFraming(b.dataset.frame);
chips($('shapes'), SHAPE_NAMES, k => figure.setShape(k));
$('autoBraSize').onchange=e=>{
  figure.setAutoBraSize(e.target.checked);
  syncUI();
};
const cupLabels=Object.fromEntries(US_CUPS.map(c=>[c,c]));
chips($('cups'), cupLabels, k => figure.setParam('size', CUPS[k]));
chips($('braCups'),cupLabels,cup=>figure.setBraCup(cup));
chips($('nipples'), NIPPLE_NAMES, k => figure.setParam('nipple', k));
chips($('garments'), Object.fromEntries(Object.values(figure.H.garments).map(g => [g.id, g.label || '系带三角'])), id => figure.setGarment(id));
swatches($('areolaColors'), AREOLA, 'areolaColor');
swatches($('skins'), SKINS, 'skin');
swatches($('braColors'), BRAS, 'bra', false);
for (const input of document.querySelectorAll('#panel input[type=range][data-k]')) {
  input.oninput = () => { figure.setParam(input.dataset.k, +input.value); syncUI(false); };
}

// ---- toolbar, stage buttons, tabs, panel ----------------------------------------------
const toolBtns = { hold: $('toolHold'), squeeze: $('toolSqueeze'), pinch: $('toolPinch'), push: $('toolPush'), pose: $('toolPose') };
for (const [k, b] of Object.entries(toolBtns)) b.onclick = () => {
  input.setTool(k); if (k !== 'pose') rings.clear();
  for (const [key, button] of Object.entries(toolBtns)) button.setAttribute('aria-pressed', key === k);
};
$('bounce').onclick = figure.bounce;
$('dress').onclick = figure.redress;
$('undo').onclick = figure.undoTear;
clothCamera.onclick = () => { if (view.isFollowingCloth()) view.preset('home'); else view.followCloth(); };
// The angle group: the body's four angles; the lower framing adds the backs of the knees, the feet framing
// has its own.
const ANGLE_SETS = { body: [['front','正面'],['side','侧面'],['back','背面'],['detail','近景']] };
ANGLE_SETS.lower = [...ANGLE_SETS.body, ['knee','膝窝']];
ANGLE_SETS.feet = [['front','正面'],['side','侧面'],['heel','后跟'],['toes','脚趾'],['sole','脚底']];
let angleSet = null;
function showAngles() {
  const set = ANGLE_SETS[view.getFraming()] ?? ANGLE_SETS.body;
  if (set === angleSet) return;
  angleSet = set;
  $('angles').replaceChildren(...set.map(([v, label]) => {
    const b = document.createElement('button'); b.dataset.view = v; b.textContent = label; b.onclick = () => view.preset(v); return b;
  }));
}
showAngles();

// On a phone the panel is a bottom sheet: collapsed, it keeps its tab row, and picking a tab opens it.
const smallScreen = matchMedia('(max-width:720px)'), panel = $('panel'), panelToggle = $('panelToggle'), closePanel = $('closePanel');
const tabs = [...document.querySelectorAll('[role=tab]')];
const isOpen = () => !document.body.classList.contains('panel-closed');
function selectTab(tab) {
  if (tab.getAttribute('aria-selected') !== 'true') panel.querySelector('.scroll').scrollTop=0;
  for (const item of tabs) {
    const active = item === tab;
    item.setAttribute('aria-selected', active); item.tabIndex = active ? 0 : -1; $(item.dataset.tab).hidden = !active;
  }
}
function togglePanel(open) {
  document.body.classList.toggle('panel-closed', !open);
  panel.hidden = !open && !smallScreen.matches;
  panelToggle.setAttribute('aria-expanded', open);
}
for (const tab of tabs) {
  tab.onclick = () => { selectTab(tab); if (!isOpen() && smallScreen.matches) togglePanel(true); };
  tab.onkeydown = e => {
    const i = tabs.indexOf(tab), to = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: tabs.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    const next = tabs[(to + tabs.length) % tabs.length]; selectTab(next); next.focus();
  };
}
togglePanel(!smallScreen.matches);
smallScreen.addEventListener('change', () => togglePanel(!smallScreen.matches));
panelToggle.onclick = () => { togglePanel(true); closePanel.focus(); };
closePanel.onclick = () => {
  togglePanel(false);
  (smallScreen.matches ? tabs.find(t => t.tabIndex === 0) : panelToggle).focus();
};
panel.addEventListener('keydown', e => { if (e.key === 'Escape' && isOpen()) closePanel.click(); });
const sideLight = $('sideLight');
sideLight.onclick = () => {
  const side = sideLight.getAttribute('aria-pressed') === 'false'; sideLight.setAttribute('aria-pressed', side);
  setSideLight(side);
};
const soundButton = $('sound');
soundButton.onclick = () => soundButton.setAttribute('aria-pressed', setSound(!isOn()));
for (const id of ['surfaceMode','strainMode']) $(id).onclick = () => {
  const on = id === 'strainMode';
  $('surfaceMode').setAttribute('aria-pressed', !on);
  $('strainMode').setAttribute('aria-pressed', on);
  $('legend').hidden = !on;
  input.setStrainView(on);
};

installStudio(()=>{
  ++styleRequest;
  $('styleStatus').hidden=true;
  $('breathing').checked=figure.motion.breathing;
  syncHead(); syncUI();
},chips,showFill);
