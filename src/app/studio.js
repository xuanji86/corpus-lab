// Local, versioned takes. Store joint targets and body controls, never meshes,
// rendered frames or wardrobe damage. Loading a take retains the current clothes.
import * as figure from './figure.js';
import * as view from './view.js';
import {replayCamera} from './input.js';
import {onChange, lighting, setLighting, setExposure} from './stage.js';
import {bodyBands, SHAPE_KEYS, SHAPES} from '../human.js';
import {ARM_KEYS, HANGING} from '../pose.js';
import {LEG_KEYS} from '../legs.js';

const $=id=>document.getElementById(id), prefix='corpus.take.1.';
const names={model:'人物',pose:'姿势',motion:'动作'};
const pair=['L','R'], same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const ranges=Array.from(document.querySelectorAll('#form [data-k]'),el=>[el.dataset.k,+el.min,+el.max]);
const pose=()=>{
  const {stance,arms,support=null,legPose=null}=figure.params;
  return structuredClone({stance,arms,support,legPose,breathing:figure.motion.breathing});
};
function model(){
  const p=figure.params;
  const keys=['bodyStyle','band','shape','skin','nipple','areolaColor','legs',...ranges.map(([k])=>k)];
  return structuredClone({...Object.fromEntries(keys.map(k=>[k,p[k]])),look:figure.look});
}
const snapshot=()=>({model:model(),pose:pose()});

// Local storage can also contain edits from another tab or an older build.
function check(ok){if(!ok)throw Error('存档数据不完整或不兼容，未加载。');}
function number(x,min,max){check(Number.isFinite(x) && x>=min && x<=max);return x;}
function angles(a,kind){
  const arm=kind==='arm';
  check(a && typeof a==='object' && !Array.isArray(a));
  return Object.fromEntries((arm?ARM_KEYS:LEG_KEYS).map(k=>[k,number(a[k]??(arm?HANGING[k]:0),-360,360)]));
}
function readPose(p){
  check(figure.stanceIds.includes(p.stance) && [null,'sit','kneel','lie'].includes(p.support) && typeof p.breathing==='boolean');
  check(typeof p.arms==='string' || (p.arms && typeof p.arms==='object' && pair.some(s=>Object.hasOwn(p.arms,s))));
  const arms=typeof p.arms==='string'?p.arms:Object.fromEntries(pair.map(s=>[s,p.arms[s]?angles(p.arms[s],'arm'):null]));
  if(typeof arms==='string')check(figure.armIds.includes(arms));
  const l=p.legPose;
  check(!p.support || (l?.L && l?.R && p.stance==='natural'));
  let legPose=null;
  if(l){
    check(l.L || l.R);
    legPose={L:l.L?angles(l.L,'leg'):null,R:l.R?angles(l.R,'leg'):null};
    if(l.shift)legPose.shift=[number(l.shift[0],-2,2),number(l.shift[1],-2,2)];
    if(l.lift!=null)legPose.lift=number(l.lift,-2,2);
    if(l.stand){
      check(pair.includes(l.stand.side));
      legPose.stand={side:l.stand.side,a:angles(l.stand.a,'leg'),load:number(l.stand.load??0,0,1)};
    }else if(l.stand===null)legPose.stand=null;
  }
  return {stance:p.stance,arms,support:p.support,legPose,breathing:p.breathing};
}
function readModel(m){
  const {bodyStyle,band,shape,skin,nipple,areolaColor,look:l}=m;
  check(typeof bodyStyle==='string' && Object.hasOwn(figure.H.bodyStyles,bodyStyle) && bodyBands().includes(band));
  check(shape===null || (typeof shape==='string' && Object.hasOwn(SHAPES,shape)));
  check(['protrude','flat','puffy','inverted','long'].includes(nipple) && [skin,areolaColor].every(c=>typeof c==='string' && /^#[a-f0-9]{6}$/i.test(c)));
  const {hair,expression,head,studio,follow}=l;
  check(['short','bob','bun','none'].includes(hair) && ['neutral','smile','blink'].includes(expression));
  check([head,studio,follow].every(b=>typeof b==='boolean'));
  const legs=Object.fromEntries(SHAPE_KEYS.map(k=>[k,number(m.legs[k],-1,1)]));
  return {bodyStyle,band,shape,skin,nipple,areolaColor,legs,...Object.fromEntries(ranges.map(([k,a,b])=>[k,number(m[k],a,b)])),look:{hair,expression,head,studio,follow}};
}
function readClip(clip){
  let last=0;
  check(Array.isArray(clip) && clip.length && clip[0].type==='pose');
  return clip.map(({t,type,value,side})=>{
    last=number(t,last,Number.MAX_SAFE_INTEGER);
    if(type==='pose')return {t,type,value:readPose(value)};
    if(type==='bounce')return {t,type};
    check((type==='leg'||type==='arm') && pair.includes(side));
    return {t,type,side,value:angles(value,type)};
  });
}

// Rebuild plain records at the file boundary. Never accept storage keys
// or extra model parameters from another browser.
function readTake({kind,title,date,data}){
  check(typeof kind==='string' && Object.hasOwn(names,kind) && typeof title==='string' && title.trim() && Number.isSafeInteger(date));
  return {kind,title,date,data:kind==='model'?readModel(data):kind==='pose'?readPose(data):readClip(data)};
}
function backupRecords(){
  const takes=[];
  let skipped=0;
  for(const k of Object.keys(localStorage))if(k.startsWith(prefix)){
    const raw=localStorage.getItem(k);
    try{takes.push(readTake(JSON.parse(raw)));}
    catch{skipped++;}
  }
  return {takes,skipped};
}
const newKey=()=>prefix+crypto.getRandomValues(new Uint32Array(4)).join('-');

export function installStudio(sync,chips,showFill){
  const range=$('exposure'), stop=$('stopMotion'), status=$('takeStatus');
  const message=text=>{status.hidden=!text;status.textContent=text;};
  const lights={studio:'柔光棚',side:'侧光',window:'窗边日光',rim:'暖调轮廓光'};
  const syncLights=()=>{
    for(const b of $('lighting').children)b.setAttribute('aria-pressed',b.dataset.v===lighting);
    $('sideLight').setAttribute('aria-pressed',lighting==='side');
  };
  chips($('lighting'),lights,setLighting);syncLights();
  range.oninput=()=>{
    const ev=+range.value, label=(ev>0?'+':'')+ev.toFixed(2)+' EV';
    setExposure(ev);showFill(range);range.setAttribute('aria-valuetext',label);$('exposureValue').value=label;
  };
  $('resetLight').onclick=()=>{setLighting('studio');range.value=0;range.oninput();};
  range.oninput();

  let current=snapshot(), busy=false, recording=null, playing=null, latest=null, dragging=false;
  const past=[],future=[];
  function controls(){
    const disabled=busy || !!recording || !!playing;
    $('backEdit').disabled=disabled||!past.length;
    $('forwardEdit').disabled=disabled||!future.length;
    $('playMotion').disabled=disabled||!latest;
    $('recordMotion').disabled=busy||!!playing;
    $('recordMotion').textContent=recording?'停止并保存':'开始录制';
    stop.hidden=!recording&&!playing;
    $('exportTakes').disabled=disabled || !$('takes').childElementCount;
    for(const b of document.querySelectorAll('#saveModel,#savePose,#importTakes,#takes button'))b.disabled=disabled;
  }
  function commit(){
    if(busy || dragging || playing) return;
    const next=snapshot();
    if(same(next,current))return;
    past.push(current);if(past.length>80)past.shift();
    future.length=0;current=next;controls();
  }
  // A slider sweep is one edit, regardless of the input event rate.
  const panel=$('panel');
  panel.addEventListener('pointerdown',e=>{if(e.target.matches('input[type=range],input[type=color]'))dragging=true;},true);
  const end=()=>{if(dragging){dragging=false;commit();}};
  for(const type of ['pointerup','pointercancel','blur'])window.addEventListener(type,end);
  panel.addEventListener('change',e=>{if(!e.target.matches('[data-leg]') || !figure.preview)commit();});
  panel.addEventListener('click',e=>{if(e.target.closest('#build,#form'))commit();});
  async function apply(edit,from,to){
    if(busy||playing||recording)return;
    const before=snapshot();
    busy=true;controls();panel.setAttribute('aria-busy','true');
    try {
      const m=edit.model && !same(edit.model,before.model)?structuredClone(edit.model):null;
      const p=edit.pose && !same(edit.pose,before.pose)?structuredClone(edit.pose):null;
      const style=m?await figure.loadStyle(m.bodyStyle):null;
      if(!same(before,snapshot())){message('参数已变化，保留当前操作。');return;}
      if(m||p) {
        if(m?.look.head && !figure.look.head)await figure.setLook('head',true);
        figure.applyEdit(p,m,style);
        if(m){await figure.setLook('head',m.look.head);await figure.prepareSkin();view.reframeAfterRefit(false);}
        sync();
      }
      if(from){to.push(current);from.pop();current=snapshot();}
      message(from?(from===past?'已撤销调整。':'已重做调整。'):'已加载。');
    } catch(error) { console.error(error);message('加载失败，请检查模型资源。'); }
    finally{busy=false;panel.removeAttribute('aria-busy');commit();controls();}
  }
  function history(redo){
    const [a,b]=redo?[future,past]:[past,future];
    if(a.length)apply(a.at(-1),a,b);
  }
  $('backEdit').onclick=()=>history(false);$('forwardEdit').onclick=()=>history(true);
  window.addEventListener('keydown',e=>{
    if(e.key==='Escape' && !stop.hidden){e.preventDefault();finish();return;}
    if(e.defaultPrevented||e.repeat||e.altKey||!(e.metaKey||e.ctrlKey)||e.code!=='KeyZ'||e.target.matches('textarea,input[type=text],[contenteditable]'))return;
    e.preventDefault();history(e.shiftKey);
  });

  function save(kind,data){
    const title=$('takeName').value.trim()||names[kind]+' '+new Date().toLocaleString('zh-CN',{hour12:false});
    try{
      localStorage.setItem(newKey(),JSON.stringify({kind,title,date:Date.now(),data}));
      $('takeName').value='';list();message('已保存「'+title+'」。');
    }catch{message('浏览器存储不可用或空间不足，未保存。');}
  }
  function list(){
    const target=$('takes');target.replaceChildren();
    let items;
    try{
      items=Object.keys(localStorage).filter(k=>k.startsWith(prefix)).map(key=>{
        try {
          const item=JSON.parse(localStorage.getItem(key));
          check(Object.hasOwn(names,item.kind)&&typeof item.title==='string'&&Number.isFinite(item.date));
          return {...item,key};
        }catch{return {key,title:'损坏的存档',date:0};}
      }).sort((a,b)=>b.date-a.date);
    }catch{message('浏览器存储不可用，仍可使用本次会话的撤销与回放。');return;}
    $('takeCount').value=items.length;
    for(const {key,kind,title,data} of items){
      const row=document.createElement('div'), label=document.createElement('span'), type=document.createElement('small');
      row.className='studio-row'; label.textContent=title; type.textContent=names[kind]??'无法读取'; label.append(type);
      const load=document.createElement('button'),del=document.createElement('button');
      load.textContent=kind==='motion'?'播放':'载入';load.className='chip';del.className='text-button';del.textContent='删除';
      load.setAttribute('aria-label',load.textContent+title);del.setAttribute('aria-label','删除'+title);
      load.onclick=()=>{
        try{
          if(kind==='motion')play(readClip(data));
          else if(kind==='model')apply({model:readModel(data)});
          else apply({pose:readPose(data)});
        }catch{message('存档数据不完整或不兼容，未加载。');}
      };
      del.onblur=()=>{del.textContent='删除';};
      del.onclick=()=>{
        if(del.textContent==='删除'){del.textContent='确认删除';return;}
        try{localStorage.removeItem(key);list();message('已删除「'+title+'」。');}
        catch{message('删除失败，原存档仍保留。');}
      };
      row.append(label,load,del);target.append(row);
    }
    controls();
  }
  addEventListener('storage',e=>{if(!e.key||e.key.startsWith(prefix))list();});
  $('savePose').onclick=()=>save('pose',pose());
  $('saveModel').onclick=()=>save('model',model());

  const backup=text=>{const el=$('backupStatus');el.textContent=text;el.hidden=false;};
  $('exportTakes').onclick=()=>{
    try{
      const {takes,skipped}=backupRecords();
      if(!takes.length)return backup('没有可导出的有效存档。');
      const file=new Blob([JSON.stringify({format:'corpus.take.1',takes})],{type:'application/json'});
      const a=document.createElement('a');
      a.href=URL.createObjectURL(file);a.download='corpus-'+new Date().toISOString().slice(0,10)+'.json';
      a.click();requestAnimationFrame(()=>URL.revokeObjectURL(a.href));
      backup('已生成 '+takes.length+' 条存档的备份。'+(skipped?'已跳过 '+skipped+' 条损坏记录。':''));
    }catch{backup('无法导出，请检查浏览器的存储和下载权限。');}
  };
  const picker=$('takeFile');
  $('importTakes').onclick=()=>picker.click();
  picker.onchange=async()=>{
    const [file]=picker.files;picker.value='';
    if(!file || busy || recording || playing)return;
    if(file.size>16*1024*1024)return backup('备份超过 16 MB，请选用工作室导出的 JSON 文件。');
    busy=true;controls();
    const added=[];
    try{
      const data=JSON.parse(await file.text());
      check(data.format==='corpus.take.1' && Array.isArray(data.takes) && data.takes.length);
      const records=data.takes.map(readTake);
      const seen=new Set(backupRecords().takes.map(v=>JSON.stringify(v)));
      for(const record of records){
        const raw=JSON.stringify(record);
        if(seen.has(raw))continue;
        const key=newKey();
        localStorage.setItem(key,raw);added.push(key);seen.add(raw);
      }
      backup('已导入 '+added.length+' 条，跳过 '+(records.length-added.length)+' 条重复存档。');
    }catch(error){
      try{
        for(const key of added)localStorage.removeItem(key);
        backup(error.name==='QuotaExceededError' || error.name==='SecurityError'
          ?'浏览器存储不可用或空间不足，未导入。':'文件损坏或版本不兼容，未导入。');
      }catch{backup('导入中断，部分新记录可能已保存。请核对本机存档。');}
    }finally{busy=false;list();controls();commit();}
  };

  const stamp=()=>Math.round(performance.now()-recording.started);
  function capture(type,value,side){
    if(!recording)return;
    const last=recording.clip.at(-1);
    if(type!=='bounce' && last.type===type && last.side===side && same(last.value,value))return;
    recording.clip.push({t:stamp(),type,value,side});
  }
  function finish(){
    if(recording){
      const clip=recording.clip;
      capture('pose',pose());recording=null;
      if(clip.length>1){latest=clip;save('motion',clip);}
      else message('没有记录到关节动作或姿势变化。');
    }else if(playing){
      playing=null;replayCamera(false);
      figure.endArmDrag();figure.endLegDrag();figure.rebuildIfQueued();
      sync();commit();message('回放已停止。');
    }
    controls();
  }
  function play(clip){
    if(!figure.dressed()||figure.showStrain){message('请在穿好上下装的表面模式回放。');return;}
    latest=clip;
    replayCamera(true);
    playing={clip,index:1,started:0};
    figure.applyEdit(structuredClone(clip[0].value));sync();
    playing.started=performance.now();message('正在回放，可转动镜头。');controls();
  }
  $('recordMotion').onclick=()=>{
    if(recording)return finish();
    if(!figure.dressed()||figure.showStrain){message('请在穿好上下装的表面模式录制。');return;}
    recording={started:performance.now(),clip:[{t:0,type:'pose',value:pose()}]};
    controls();message('正在记录动作，切换到身体面板或直接拖动关节。');
  };
  $('playMotion').onclick=()=>play(latest);
  stop.onclick=finish;
  panel.addEventListener('pointerdown',e=>{if(playing&&e.target.closest('section:not(#studio)'))finish();},true);

  function advance(){
    if(!playing&&!recording)return;
    if(!figure.dressed()||figure.showStrain){finish();return;}
    const now=performance.now(), s=playing??recording;
    const time=Math.round(now-s.started);
    const label=(playing?'停止回放':'停止录制')+' · '+Math.floor(time/1000)+' 秒';
    if(stop.textContent!==label)stop.textContent=label;
    if(!playing)return;
    while(s.index<s.clip.length && s.clip[s.index].t<=time){
      const event=s.clip[s.index++];
      if(event.type==='pose'){figure.applyEdit(structuredClone(event.value));sync();}
      else if(event.type==='bounce')figure.bounce();
      else figure.driveJoint(event.type,event.side,event.value);
    }
    if(s.index===s.clip.length)finish();
  }
  onChange(what=>{
    if(what==='lighting')syncLights();
    if(what==='frame')advance();
    if(what==='bounce')capture('bounce');
    if(recording && (what==='arm'||what==='leg')){
      const d=what==='arm'?figure.armDragNow():figure.legDragNow();
      if(d?.side)capture(what,d.state,d.side);
    }
    if(['reposed','posture','reshaped','breathing'].includes(what)){
      capture('pose',pose());commit();
    }else if(what==='sizing')commit();
  });
  list();controls();
}
