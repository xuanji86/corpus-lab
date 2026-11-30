// Panel, toolbar, tabs and stage buttons: builds the choice chips and swatches and wires every control
// to the figure / view / input / stage operations. Reflects state back through syncUI and the change notifications.
import { US_CUPS } from '../cup-size.js';
import { bodyBands, CUPS } from '../human.js';
import { setSideLight, onChange } from './stage.js';
import * as figure from './figure.js';
import * as view from './view.js';
import * as input from './input.js';

const { params, lowerSelection, lowerDyes } = figure;
const $ = id => document.getElementById(id);
const SHAPE_NAMES = { round: '圆润', teardrop: '水滴', bell: '钟形', conical: '锥形', eastwest: '外扩', relaxed: '自然下垂' };
const NIPPLE_NAMES = { protrude: '凸起', flat: '扁平', puffy: '乳晕隆起', inverted: '内陷', long: '长' };
const AREOLA = ['#e2b2a8', '#d4958c', '#c07c74', '#a7655a', '#8a5444', '#6a3f31', '#4a2c22'];
const SKINS = ['#f4dccb', '#ecc7ad', '#e0b293', '#c99572', '#a87452', '#83563a', '#5c3b27'];
const BRAS = ['#23494d', 'print', '#1c1a1f', '#f1ece4', '#9b1b2c', '#e7a9b6', '#26406a', '#4b2c5c']; // 'print': the garment's own printed fabric
const clothCamera = $('clothCamera');

// ---- reflecting state --------------------------------------------------------
const fitMessage={loose:'下围偏松，后围自然垂落。',open:'后扣或系带未合拢。','cannot-pull-over':'这件上衣的下围无法套过当前胸廓。'};
onChange(what => {
  switch (what) {
    case 'redress': clothCamera.hidden = true; break;
    case 'dressed': {
      const fitStatus=$('braFitStatus');
      fitStatus.textContent=fitMessage[figure.bra.bandFit]??'';fitStatus.hidden=!fitStatus.textContent;
      $('dress').hidden = figure.bra.state==='on';
      break;
    }
    case 'cloth':
      $('dress').hidden = figure.bra.state === 'on';
      clothCamera.hidden = figure.bra.state !== 'off';
      break;
    case 'sizing': updateSizing(); break;
    case 'framing':
      clothCamera.textContent='查看衣物'; clothCamera.setAttribute('aria-pressed',false);
      for (const button of document.querySelectorAll('[data-frame]')) button.setAttribute('aria-pressed',button.dataset.frame===view.getFraming());
      break;
    case 'cloth-view': clothCamera.textContent = '返回模型'; clothCamera.setAttribute('aria-pressed', true); break;
    case 'rendered': $('loading').hidden = true; break;
  }
});

function updateSizing() {
  const m=figure.human?.measurements;if(!m)return;
  const {band,cup}=figure.measuredBraSize();
  const top=m.bustCm.toFixed(1)+' cm / '+(m.bustCm/2.54).toFixed(1)+' in';
  const under=m.underbustCm.toFixed(1)+' cm / '+(m.underbustCm/2.54).toFixed(1)+' in';
  const bodySize=band && cup ? 'US '+band+cup : '超出尺码表';
  $('sizeValue').value=bodySize;
  $('bustMeasures').value='上胸围 '+top+'　下胸围 '+under;
  $('size').setAttribute('aria-valuetext',bodySize+'，上胸围 '+top+'，下胸围 '+under);
  const fittedSize='US '+params.braBand+params.braCup;
  $('garmentSize').value=fittedSize;
  $('pairedBra').value='胸罩 '+fittedSize;
  $('autoBraSize').checked=params.autoBraSize;
  for(const [group,value] of [['braBands',String(params.braBand)],['braCups',params.braCup]])
    for(const b of document.querySelectorAll('#'+group+' .chip'))b.setAttribute('aria-pressed',b.dataset.v===value);
}
export function syncUI(sliders = true) {
  updateSizing();
  for (const [group,value] of [['bodyStyles',figure.H.styleId],['bands',String(params.band)],['briefChoices',lowerSelection.briefs||'none'],['hoseChoices',lowerSelection.hosiery||'none'],['beltChoices',lowerSelection.belt||'none'],['briefColors',lowerDyes.get(lowerSelection.briefs)??'print'],['hoseColors',lowerDyes.get(lowerSelection.hosiery)??'print']]) {
    for (const b of document.querySelectorAll('#'+group+' [data-v]')) b.setAttribute('aria-pressed',b.dataset.v===value);
  }
  for (const b of document.querySelectorAll('#garments .chip')) b.setAttribute('aria-pressed', b.dataset.v === params.garment);
  for (const b of document.querySelectorAll('#shapes .chip')) b.setAttribute('aria-pressed', b.dataset.v === params.shape);
  for (const b of document.querySelectorAll('#cups .chip')) b.setAttribute('aria-pressed', Math.abs(CUPS[b.dataset.v] - params.size) < .02);
  for (const b of document.querySelectorAll('#nipples .chip')) b.setAttribute('aria-pressed', b.dataset.v === params.nipple);
  for (const [id, key] of [['areolaColors', 'areolaColor'], ['skins', 'skin'], ['braColors', 'bra']])
    for (const b of document.querySelectorAll(`#${id} .sw[data-v]`)) b.setAttribute('aria-pressed', b.dataset.v === params[key]);

  for (const input of document.querySelectorAll('#panel input[type=range][data-k]')) {
    if (sliders) input.value = params[input.dataset.k];
    input.style.setProperty('--fill', (100 * (+input.value - +input.min) / (+input.max - +input.min)) + '%');
    const out = input.nextElementSibling;
    if (input.id!=='size' && out?.tagName === 'OUTPUT') out.value = (+input.value).toFixed(2);
  }
  for (const [id, key] of [['areolaColors','areolaColor'], ['skins','skin']]) {
    document.querySelector('#' + id + ' input').value = params[key];
  }
}

// ---- builders ------------------------------------------------------------------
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
    else b.style.background = c;
    b.setAttribute('aria-label', c === 'print' ? '原配面料' : c);
    b.onclick = () => { setColor(key, c); }; el.append(b);
  }
  if (custom) {
    const w = document.createElement('label'); w.className = 'sw custom'; w.title = '自定义';
    const i = document.createElement('input'); i.type = 'color'; i.setAttribute('aria-label', key === 'skin' ? '自定义肤色' : '自定义乳晕颜色'); i.value = params[key]; i.oninput = () => setColor(key, i.value);
    w.append(i); el.append(w);
  }
}
function setColor(key, c) { figure.setColor(key, c); syncUI(); }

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
const bands=[32,34,36,38,40,42,44,46];
const bodyBandGroup=$('bands'),allowed=bodyBands();
bodyBandGroup.style.setProperty('--band-count',allowed.length);
$('bandRange').textContent='身体下围可选 US '+allowed[0]+'–'+allowed.at(-1)+'。胸罩下围可独立选择 32–46。';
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
for (const [kind, group] of [['briefs','briefChoices'],['hosiery','hoseChoices'],['belt','beltChoices']]) {
  const choices = { none:'无' };
  for (const a of Object.values(figure.H.lowerGarments)) if (a.category===kind) choices[a.id]=a.label;
  chips($(group),choices,id=>figure.chooseLower(kind,id));
}
swatches($('briefColors'),['print','#23494d','#192432','#642e49','#d3b49c'],'briefs',false);
swatches($('hoseColors'),['print','#22252a','#463324','#6e4a45','#304259','#cfb595'],'hosiery',false);
const density=$('hoseDensity');
density.oninput=()=>{
  figure.setHoseDensity(+density.value);
  density.nextElementSibling.value=Math.round(100*+density.value)+'%';
  density.style.setProperty('--fill',density.nextElementSibling.value);
};
density.oninput();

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
const toolBtns = { hold: $('toolHold'), squeeze: $('toolSqueeze'), pinch: $('toolPinch'), push: $('toolPush') };
for (const [k, b] of Object.entries(toolBtns)) b.onclick = () => {
  input.setTool(k);
  for (const [key, button] of Object.entries(toolBtns)) button.setAttribute('aria-pressed', key === k);
};
$('bounce').onclick = figure.bounce;
$('dress').onclick = figure.redress;
clothCamera.onclick = () => { if (view.isFollowingCloth()) view.preset('home'); else view.followCloth(); };
for (const b of document.querySelectorAll('[data-tab]')) b.onclick = () => {
  $('braPairing').hidden=b.dataset.tab==='lowerWear';
  for (const item of document.querySelectorAll('[data-tab]')) {
    const active = item === b;
    item.setAttribute('aria-pressed', active); $(item.dataset.tab).hidden = !active;
  }
};
const smallScreen = matchMedia('(max-width:720px)'), panel = $('panel'), panelToggle = $('panelToggle'), closePanel = $('closePanel');
function togglePanel(open) {
  panel.hidden = !open; document.body.classList.toggle('panel-closed', !open); panelToggle.setAttribute('aria-expanded', open);
}
togglePanel(!smallScreen.matches);
smallScreen.addEventListener('change', () => togglePanel(!smallScreen.matches));
panelToggle.onclick = () => { togglePanel(true); closePanel.focus(); };
closePanel.onclick = () => { togglePanel(false); panelToggle.focus(); };
panel.addEventListener('keydown', e => { if (e.key === 'Escape') closePanel.click(); });
for (const b of document.querySelectorAll('[data-view]')) b.onclick = () => view.preset(b.dataset.view);
const sideLight = $('sideLight');
sideLight.onclick = () => {
  const side = sideLight.getAttribute('aria-pressed') === 'false'; sideLight.setAttribute('aria-pressed', side);
  setSideLight(side);
};
for (const id of ['surfaceMode','strainMode']) $(id).onclick = () => {
  const on = id === 'strainMode';
  $('surfaceMode').setAttribute('aria-pressed', !on);
  $('strainMode').setAttribute('aria-pressed', on);
  $('legend').hidden = !on;
  input.setStrainView(on);
};
