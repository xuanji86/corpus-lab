// Called by check-interaction.mjs --legwear. Read the visible skin attribute rather
// than the cuff's settings: a darker texture alone must not pass these checks.
// These measure the compression the cuff presses into the thigh against the skin drawn at rest, so the
// legs' own pull reaction is switched off for them (__lab.reflex.enabled = false; the drawn legs then
// stay exactly at rest). tools/check-reaction.mjs covers the stockings on the reacting legs.
import assert from 'node:assert/strict';
import {setupLegwearProbe} from './legwear-check.mjs';

function recordLegs() {
  const l=window.__lab;let skin;
  l.camera.parent.traverseVisible(o=>{if(o.geometry?.attributes.aMask)skin=o;});
  const attr=skin.geometry.attributes,healthy=attr.position.array.slice(),normals=attr.normal.array.slice();
  // which leg a drawn vertex is on, in the natural stance (in the S-shaped one the free thigh reaches past x = 0)
  const H=l.humanData,X=(H.natural??H).base3,src=H.render.src,legOf=o=>X[3*src[o/3]]<0?1:0;
  const vertices=[],edges=[],neighbors=new Map(),chains=[],index=skin.geometry.index.array,signedDepth=new Float32Array(healthy.length/3);
  for(let i=0;i<healthy.length;i+=3)if(healthy[i+1]<-.05&&healthy[i+1]>-.78)vertices.push(i);
  for(let i=0;i<index.length;i+=3)for(let j=0;j<3;j++){
    const a=index[i+j],b=index[i+(j+1)%3],u=3*a,v=3*b;
    if(a>=b||healthy[u+1]>=-.05||healthy[u+1]<=-.78||healthy[v+1]>=-.05||healthy[v+1]<=-.78)continue;
    const mm=1000*Math.hypot(healthy[u]-healthy[v],healthy[u+1]-healthy[v+1],healthy[u+2]-healthy[v+2]);
    if(mm<1)continue;
    edges.push([a,b,mm]);
    if(!neighbors.has(a))neighbors.set(a,[]);if(!neighbors.has(b))neighbors.set(b,[]);
    neighbors.get(a).push([b,mm]);neighbors.get(b).push([a,mm]);
  }
  for(const [b,adj]of neighbors)for(let i=0;i<adj.length;i++)for(let j=i+1;j<adj.length;j++){
    const [a,ab]=adj[i],[c,cb]=adj[j];let dot=0;
    for(let k=0;k<3;k++)dot+=(healthy[3*a+k]-healthy[3*b+k])*(healthy[3*c+k]-healthy[3*b+k]);
    if(dot*1e6<-.97*ab*cb)chains.push([a,b,c,ab,cb]);
  }
  let worn;
  window.cuffProbe={
    remember(){worn=attr.position.array.slice();},
    read(){
      const cur=attr.position.array,legs=[0,1].map(()=>({inward:0,bulge:0,slope:0,slopeJump:0,recovery:0,change:0,healed:0,moment:0,weight:0}));
      for(const i of vertices){
        const leg=legs[legOf(i)],dx=cur[i]-healthy[i],dy=cur[i+1]-healthy[i+1],dz=cur[i+2]-healthy[i+2];
        const signed=1000*(dx*normals[i]+dy*normals[i+1]+dz*normals[i+2]);
        signedDepth[i/3]=signed;
        leg.inward=Math.max(leg.inward,-signed);leg.bulge=Math.max(leg.bulge,signed);
        const distance=1000*Math.hypot(dx,dy,dz);leg.recovery=Math.max(leg.recovery,distance);
        if(signed<-.01){const weight=signed*signed;leg.moment+=1000*healthy[i+1]*weight;leg.weight+=weight;}
        if(worn){
          const moved=1000*Math.hypot(cur[i]-worn[i],cur[i+1]-worn[i+1],cur[i+2]-worn[i+2]);
          leg.change=Math.max(leg.change,moved);
          if(distance<.015&&moved>.2)leg.healed++;
        }
      }
      for(const [a,b,mm] of edges){
        const leg=legs[legOf(3*a)];leg.slope=Math.max(leg.slope,Math.abs(signedDepth[a]-signedDepth[b])/mm);
      }
      for(const [a,b,c,ab,bc]of chains){
        const jump=Math.abs((signedDepth[b]-signedDepth[a])/ab-(signedDepth[c]-signedDepth[b])/bc);
        const leg=legs[legOf(3*b)];leg.slopeJump=Math.max(leg.slopeJump,jump);
      }
      return legs.map(v=>({...v,height:v.weight?v.moment/v.weight:0}));
    }
  };
}
export async function cuffPressureTrial(evaluate,call) {
  const choose=(group,id)=>evaluate('document.querySelector('+JSON.stringify('#'+group+' [data-v="'+id+'"]')+').click(); surfaceFrame(); __lab.tick(3,1/120)');
  const read=()=>evaluate('cuffProbe.read()');
  await evaluate("document.querySelector('[data-tab=lowerWear]').click();document.querySelector('[data-frame=lower]').click();document.querySelector('#toolPinch').click();surfaceFrame()");
  const measured={};
  await evaluate('__lab.reflex.enabled=false');
  for(const style of ['standard','mature','full']){
    await choose('hoseChoices','none');await choose('bodyStyles',style);
    await evaluate('(async()=>{const limit=performance.now()+12000;while(__lab.humanData.styleId!=='+JSON.stringify(style)+'){if(performance.now()>limit)throw Error("Body style did not load");await new Promise(r=>setTimeout(r,15));surfaceFrame();}surfaceFrame();})()');
    await evaluate('('+recordLegs.toString()+')()');await choose('hoseChoices','sheer-stockings');
    measured[style]=await read();
    const [a,b]=measured[style];
    assert.ok(Math.abs(a.inward-b.inward)<.3,style+': fresh mirrored cuffs should seat evenly on the two thighs.');
    assert.ok(measured[style].every(v=>v.inward<=2.5 && v.bulge<=.9 && v.slope<.18 && v.slopeJump<.15),
      style+': the real thigh has a step or excessive bulge. Spread the edge transition and cap tissue compression. '+JSON.stringify(measured[style]));
    await evaluate('cuffProbe.remember();__lab.tick(16,1/120)');
    assert.ok((await read()).every(v=>v.change<.012),style+': unchanged pressure accumulates between frames.');
    if(style==='full'){
      await evaluate("document.querySelector('#closePanel').click();surfaceFrame();__lab.tick(2,1/120)");
      await evaluate('('+setupLegwearProbe.toString()+')()');
      const intact=await evaluate("wearProbe.mask('hosiery','cuff',.22)");
      assert.ok(intact.largest<20&&intact.count/intact.total<.001,'Intact lace must cover the compressed thigh without rectangular skin patches.');
      const pt=await evaluate("wearProbe.cuffTarget('hosiery')");
      const mouse=(type,y)=>call('Input.dispatchMouseEvent',{type,x:pt.x,y,button:'left',buttons:type==='mouseReleased'?0:1,clickCount:1});
      await mouse('mousePressed',pt.y);await evaluate('__lab.tick(30,1/120)');
      for(let i=1;i<=14;i++){await mouse('mouseMoved',pt.y+65*i/14);await evaluate('__lab.tick(4,1/120)');}
      await mouse('mouseReleased',pt.y+65);await evaluate('__lab.tick(75,1/120)');
      const [moved,remote]=await read(),far=await evaluate("wearProbe.slipRead('hosiery')");
      assert.ok(far.down>25 && moved.healed>40 && moved.inward>.15 && a.height-moved.height>8,
        'Pulling the stocking down must move real compression and restore skin at its former cuff. '+JSON.stringify({far,moved,oldHeight:a.height}));
      assert.ok(remote.change<.05 && far.foot<.4,'The untouched thigh and foot must stay fitted during a single-cuff pull. '+JSON.stringify({remote:remote.change,foot:far.foot}));
      const mask=await evaluate("wearProbe.mask('hosiery','cuff',.22)");
      assert.ok(mask.largest<20 && mask.count/mask.total<.001,'The compressed skin must remain beneath the visible lace cuff: '+JSON.stringify(mask));
      console.log('Full cuff moved',far.down.toFixed(1),'mm; skin pressure center moved',(a.height-moved.height).toFixed(1),'mm; opposite leg',remote.change.toFixed(3),'mm.');
    }
    await choose('hoseChoices','none');
    assert.ok((await read()).every(v=>v.recovery<.012),style+': removing the stockings must restore the original visible thigh vertices.');
  }
  await evaluate('__lab.reflex.enabled=true');
  const depth=id=>measured[id][0].inward;
  assert.ok(depth('full')>depth('standard')+1 && depth('mature')>depth('standard') && depth('full')>depth('mature'),
    'Fixed elastic cuffs must indent larger legs more than slimmer ones: '+JSON.stringify(Object.fromEntries(Object.keys(measured).map(id=>[id,depth(id)]))));
  assert.ok(measured.full.every(v=>v.inward>=1.5 && v.bulge>=.4),'The full thigh needs a gentle visible indentation and a small adjacent rise.');
  console.log('Restored all five bodies. Measured thigh [indent mm, rise mm, maximum slope, slope change]',Object.fromEntries(
    Object.entries(measured).map(([id,[v]])=>[id,[+v.inward.toFixed(2),+v.bulge.toFixed(2),+v.slope.toFixed(3),+v.slopeJump.toFixed(3)]])));
}
