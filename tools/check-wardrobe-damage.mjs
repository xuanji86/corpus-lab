// Start the preview, then run node tools/check-wardrobe-damage.mjs [URL] [--cloth|--hand].
// EVIDENCE_DIR saves the checked browser frames. Requires Node 22+ and a local Chrome.
import assert from 'node:assert/strict';
import { AWAKE } from './chrome.mjs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp,mkdir,readFile,rm,writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { setupLegwearProbe } from './legwear-check.mjs';

const argv=process.argv.slice(2), url=argv.find(a=>!a.startsWith('--'))??'http://localhost:5178/';
const profile=await mkdtemp(path.join(tmpdir(),'corpus-damage-'));
const exe=process.env.CHROME_PATH??(process.platform==='darwin'?'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome':'google-chrome');
const browser=spawn(exe,['--headless',...AWAKE,'--no-first-run','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{stdio:'ignore'});
const exited=once(browser,'close');
// lazy: ANSWER (ms), what one call may take; the longest step of a loaded suite takes well under a minute. A call Chrome
// never answers (or a Chrome that does not stop) fails here, naming it, instead of waiting out the suite's 20 minutes.
const ANSWER = 180e3;
let socket;
try {
  let port;
  for (let attempt=0;attempt<100&&!port;attempt++) {
    try { port=(await readFile(path.join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0]; } catch { await pause(50); }
  }
  assert.ok(port,'Chrome did not open its debugging socket');
  const pages=await (await fetch('http://127.0.0.1:'+port+'/json/list')).json();
  socket=new WebSocket(pages.find(p=>p.type==='page').webSocketDebuggerUrl);
  await once(socket,'open',{signal:AbortSignal.timeout(ANSWER)});
  const pending=new Map(),errors=[];let seq=0;
  socket.addEventListener('message',({data})=>{
    const reply=JSON.parse(data);
    if(reply.method==='Runtime.exceptionThrown') errors.push(reply.params.exceptionDetails.exception?.description??reply.params.exceptionDetails.text);
    const resolve=pending.get(reply.id);
    if(resolve){pending.delete(reply.id);resolve(reply);}
  });
  async function call(method,params={}) {
    const id=++seq,result=new Promise((resolve,reject)=>{
      pending.set(id,resolve);
      setTimeout(()=>{if(pending.delete(id))reject(Error(`Chrome did not answer ${method} ${JSON.stringify(params).slice(0,300)} in ${ANSWER/1000} s`));},ANSWER).unref();
    });
    socket.send(JSON.stringify({id,method,params}));const reply=await result;
    if(reply.error)throw Error(reply.error.message);return reply.result;
  }
  async function evaluate(expression){
    const result=await call('Runtime.evaluate',{expression,returnByValue:true});
    if(result.exceptionDetails)throw Error(result.exceptionDetails.exception?.description??result.exceptionDetails.text);
    return result.result.value;
  }
  async function advance(n){await evaluate('__lab.tick('+n+',1/120)');}
  async function shot(name){
    if(!process.env.EVIDENCE_DIR)return;
    await mkdir(process.env.EVIDENCE_DIR,{recursive:true});
    const {data}=await call('Page.captureScreenshot',{format:'png'});
    await writeFile(path.join(process.env.EVIDENCE_DIR,name+'.png'),Buffer.from(data,'base64'));
  }
  await call('Page.enable');await call('Runtime.enable');
  await call('Emulation.setDeviceMetricsOverride',{width:1120,height:800,deviceScaleFactor:1,mobile:false});
  await call('Page.addScriptToEvaluateOnNewDocument',{source:`let clock=0;const queue=[];window.requestAnimationFrame=fn=>queue.push(fn);window.stepScreen=()=>{clock+=1000/60;queue.splice(0).forEach(fn=>fn(clock));};`});
  await call('Page.navigate',{url});const deadline=Date.now()+45000;
  while(!await evaluate('Boolean(window.__lab)')){if(Date.now()>deadline)throw Error('Model failed to load. '+errors.join('; '));await pause(100);}
  await evaluate('window.stepScreen(); document.querySelector("#closePanel").click();window.stepScreen()');
  await evaluate('('+setupLegwearProbe.toString()+')()');
  await evaluate('('+setupDamageProbe.toString()+')()');
  async function action(type,point,touch=false) {
    if(touch) {
      const event={down:'touchStart',move:'touchMove',up:'touchEnd'}[type];
      await call('Input.dispatchTouchEvent',{type:event,touchPoints:type==='up'?[]:[{x:point.x,y:point.y,id:1,force:.65}]});
    } else {
      const event={down:'mousePressed',move:'mouseMoved',up:'mouseReleased'}[type];
      await call('Input.dispatchMouseEvent',{type:event,...point,button:'left',buttons:type==='up'?0:1,clickCount:1});
    }
  }
  // Ramp the true pointer offset in world metres using the depth of the selected panel.
  async function pull(start,metres,rise,touch,steps=16){
    let end=start;
    for(let i=1;i<=steps;i++){
      end={x:start.x+metres*start.px*i/steps,y:start.y-rise*start.px*i/steps};
      await action('move',end,touch);await advance(4);
    }
    return end;
  }
  async function startPull(id,touch,rim=false){
    const pt=await evaluate('damageProbe.target('+JSON.stringify(id)+','+rim+')');
    await action('down',{x:pt.x,y:pt.y},touch);await advance(2);
    assert.ok(await evaluate('damageProbe.read('+JSON.stringify(id)+').gripped'),id+': real pointer missed material');
    return pt;
  }
  const read=id=>evaluate('damageProbe.read('+JSON.stringify(id)+')');
  async function redress(id) {
    await evaluate('document.querySelector(":is(#hoseChoices,#briefChoices,#beltChoices) button[data-v='+id+']").click(); __lab.tick(2,1/120)');
    // A pick on lace reads the texture's alpha and takes every point while it is still loading: wait for
    // it, or the target is chosen blind and the pointer can land in a hole once the texture has arrived.
    const loaded='(g=>g.asset.alphaMode!=="lace"||Boolean(g.mesh.material.map?.image?.width))(__lab.legwear.get('+JSON.stringify(id)+'))';
    for(const deadline=Date.now()+15000;!await evaluate(loaded);await pause(50))assert.ok(Date.now()<deadline,id+': the lace texture failed to load');
  }

  if(!argv.includes('--hand')) {
    // only the pull takes hold of the lower wear (app/input.js); the other tools reach the tissue under it
    await evaluate('document.querySelector("#toolPinch").click(); document.querySelector("[data-frame=lower]").click(); __lab.tick(3,1/120)');
    for(const id of ['sheer-stockings','sport-briefs','french-briefs','french-thong','cotton-briefs','string-2','string-4','pantyhose-01','suspender-belt']) {
      const touch=id==='sheer-stockings'||id==='pantyhose-01';
      await redress(id);
      await call('Emulation.setTouchEmulationEnabled',{enabled:touch,maxTouchPoints:2});
      const intact=await read(id);assert.equal(intact.state,'worn',id+' must start intact');
      let pt=await startPull(id,touch),end=await pull(pt,.034,.009,touch,8);
      const gentle=await read(id);
      assert.ok(gentle.peak>2&&gentle.tears===0&&gentle.state==='worn',id+': gentle drag should stretch intact fabric. '+JSON.stringify(gentle));
      await action('up',end,touch);await advance(280);
      assert.ok((await read(id)).residual<.5,id+': intact cloth failed to recover within 0.5mm');
      await evaluate('damageProbe.remember('+JSON.stringify(id)+')');
      await evaluate('damageProbe.inspect('+JSON.stringify(id)+',true)');await shot(id+'-intact');await evaluate('damageProbe.inspect('+JSON.stringify(id)+',false)');
      pt=await startPull(id,touch);end=await pull(pt,touch?.24:.22,.022,touch);
      await advance(35);
      const tornHeld=await read(id);assert.equal(tornHeld.state,'torn',id+': a strong pull should tear before removal. '+JSON.stringify(tornHeld));
      assert.ok(tornHeld.tears>0,id+': no structural damage recorded after strong pull');
      await action('up',end,touch);await advance(290);
      const torn=await read(id);
      assert.equal(torn.state,'torn');assert.equal(torn.tears,tornHeld.tears);assert.ok(!torn.gripped);
      if(touch){
        assert.ok(torn.damageFaces>0&&torn.draw<intact.draw,'A run must remove actual stocking triangles');
        assert.equal(torn.remoteTrianglesMissing,0,'Tearing one stocking also removed triangles from the other leg');
        const yarn=await evaluate('damageProbe.yarn('+JSON.stringify(id)+')');
        assert.ok(yarn.open>225 && yarn.floatRange>45 && yarn.thread+35<yarn.open && yarn.near>yarn.far*1.45 && yarn.far>0 && yarn.edgeRough>.12,
          'A run needs an open centre with a torn (uneven) edge, surviving cross-yarns and a narrowing ladder of floats. '+JSON.stringify(yarn));
        console.log(id,'run',JSON.stringify(yarn));
      }else assert.ok(torn.openSeams>0,id+' must open a real side seam');
      const difference=await evaluate('damageProbe.changed('+JSON.stringify(id)+')');
      assert.ok(difference.holePixels>=8,id+': rendered material did not leave a persistent visible opening. '+JSON.stringify(difference));
      await evaluate('damageProbe.inspect('+JSON.stringify(id)+',true)');await shot(id+'-torn-settled');await evaluate('damageProbe.inspect('+JSON.stringify(id)+',false)');
      if(touch){
        pt=await startPull(id,true,true);end=await pull(pt,.19,.015,true,14);await action('up',end,true);await advance(260);
        const extended=await read(id);
        assert.ok(extended.state==='torn' && extended.sites===1 && extended.damageFaces>torn.damageFaces && extended.draw<torn.draw && !extended.remoteTrianglesMissing,
          'Touch must grab a retained yarn edge and enlarge the same stocking opening. '+JSON.stringify(extended));
        await shot(id+'-extended');
        // 撤销: one click takes back the last pull, the next the one before it
        await evaluate('document.querySelector("#undo").click()');await advance(30);
        const back=await read(id);
        assert.ok(back.state==='torn' && back.tears===torn.tears && back.damageFaces===torn.damageFaces && back.draw===torn.draw && back.sites===1,
          'Undo must take back the last pull and nothing else. '+JSON.stringify(back));
        await evaluate('document.querySelector("#undo").click()');await advance(30);
        const whole=await read(id);
        assert.ok(whole.state==='worn' && whole.tears===0 && whole.damageFaces===0 && whole.draw===intact.draw && await evaluate('document.querySelector("#undo").hidden'),
          'Undoing every pull must leave the stocking whole. '+JSON.stringify(whole));
        assert.ok((await evaluate('damageProbe.changed('+JSON.stringify(id)+')')).holePixels<5,id+': undo did not close the hole');
        pt=await startPull(id,true);end=await pull(pt,.24,.022,true);await action('up',end,true);await advance(290);
        assert.equal((await read(id)).state,'torn',id+': it must tear again after an undo');
      } else {
        assert.ok(torn.gaps.some(s=>s>5) && torn.gaps.some(s=>s<.2),id+': a real seam must part independently of the other hip.');
      }
      await redress(id);const repaired=await read(id);
      assert.ok(repaired.tears===0&&repaired.state==='worn'&&repaired.draw===intact.draw);
      assert.ok((await evaluate('damageProbe.changed('+JSON.stringify(id)+')')).holePixels<5,id+': redress did not close the original hole');
      if(!touch){
        pt=await startPull(id,false);end=await pull(pt,.38,.035,false,24);await action('up',end);await advance(360);
        const dropped=await read(id);
        assert.ok(dropped.state==='detached'&&dropped.lowY<__groundThreshold(intact.floorY), 'Hard pull must free '+id+' and let it reach the floor. '+JSON.stringify(dropped));
        assert.ok(dropped.lowY>=intact.floorY-.003,'Detached briefs passed through the floor');
        assert.ok(dropped.detachedWorld,id+': a loose garment must be free of the body transform.');
        await shot(id+'-detached');await redress(id);assert.equal((await read(id)).state,'worn');await advance(4);await shot(id+'-redressed');
      }
      console.log(id,JSON.stringify({gentleTravelMm:gentle.peak,tears:torn.tears,removedFaces:torn.damageFaces,openSeams:torn.openSeams,exposedPixels:difference.holePixels,redressed:repaired.state}));
    }
  }
  if(!argv.includes('--cloth')) {
    await call('Emulation.setTouchEmulationEnabled',{enabled:false});
    await evaluate('document.querySelector("[data-frame=upper]").click();document.querySelector("[data-view=detail]").click();__lab.tick(30,1/120)');
    let common;
    for(const [tool,parts] of [['toolSqueeze',2],['toolHold',6]]) {
      await evaluate('document.querySelector("#'+tool+'").click()');
      const pt=await evaluate('damageProbe.handTarget()');await action('down',pt);await advance(72);
      const held=await evaluate('damageProbe.hand()');assert.ok(held&&held.amount>.95&&held.contacts.length===parts,'Hand tool must finish closing around the actual surface');
      const identity={mesh:held.mesh,geometry:held.geometry,skeleton:held.skeleton};
      if(common)assert.deepEqual(identity,common,'Both gestures must use the same visible skinned hand, its geometry and bones');else common=identity;
      assert.equal(held.vertices,2331,'Expected the common MRTK source mesh');
      assert.deepEqual(held.contacts.map(c=>c.role),['thumb','index','middle','ring','pinky','palm'].slice(0,parts));
      assert.ok(held.contacts.every(c=>c.error<2&&c.travel>.45),'Every actual marker must follow its skin contact. '+JSON.stringify(held.contacts));
      await shot(tool+'-held');
      await action('move',{x:pt.x+17,y:pt.y-12});await advance(50);
      const drag=await evaluate('damageProbe.hand()');assert.equal(drag.mesh,identity.mesh);
      assert.ok(drag.contacts.every(c=>c.error<2),'Dragging must preserve pad alignment');
      await action('up',{x:pt.x+17,y:pt.y-12});await advance(240);assert.equal(await evaluate('damageProbe.hand()'),null);
      console.log(tool,JSON.stringify({vertices:held.vertices,geometry:identity.geometry,contacts:held.contacts}));
    }
  }
  assert.deepEqual(errors,[]);console.log('ok');
} finally {
  socket?.close();browser.kill();await Promise.race([exited,pause(10000, null, { ref: false }).then(()=>browser.kill('SIGKILL'))]);await exited;await rm(profile,{recursive:true,force:true,maxRetries:3});
}

function __groundThreshold(floor) { return floor+.045; }

function setupDamageProbe(){
  const l=window.__lab,T=l.THREE,view=l.camera,canvas=document.querySelector('#scene'), saved={};
  const layer=id=>l.legwear.get(id);
  const V=()=>new T.Vector3();let handRest;
  function count(g){const geom=g.mesh.geometry,draw=geom.drawRange;return Math.min(draw.count,geom.index.count-draw.start);}
  // Measure skin revealed inside an originally intact garment, using the actual index buffer.
  function mask(g,camera=view) {
    const renderer=l.renderer, size=renderer.getDrawingBufferSize(new T.Vector2()),rt=new T.WebGLRenderTarget(size.x,size.y);
    const check=new T.Scene();let skin;l.camera.parent.traverseVisible(o=>{if(o.geometry?.hasAttribute('aMask'))skin=o;});
    const idMaterial=value=>new T.ShaderMaterial({uniforms:{id:{value}},side:T.FrontSide,
      vertexShader:'void main(){gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}',
      fragmentShader:'uniform vec3 id;void main(){gl_FragColor=vec4(id,1.0);}'});
    const add=(object,r,g,b)=>{const mesh=new T.Mesh(object.geometry,idMaterial(new T.Vector3(r,g,b)));mesh.matrixAutoUpdate=false;mesh.matrix.copy(object.matrixWorld);check.add(mesh);};
    add(skin,0,0,1);add(g.mesh,1,0,0);
    const out=new Uint8Array(size.x*size.y*4), old=renderer.getRenderTarget(),clear=renderer.getClearColor(new T.Color()),alpha=renderer.getClearAlpha();
    try{renderer.setClearColor(0,1);renderer.setRenderTarget(rt);renderer.clear();renderer.render(check,camera);renderer.readRenderTargetPixels(rt,0,0,size.x,size.y,out);}
    finally{renderer.setRenderTarget(old);renderer.setClearColor(clear,alpha);for(const o of check.children)o.material.dispose();rt.dispose();}
    return {out,w:size.x,h:size.y};
  }
  window.damageProbe={
    yarn(id){
      // Inspect the production damage shader on the stocking's own pattern, laid flat in the run's frame (t across
      // the wales, s along them: stocking-runs.js), independently of leg lighting, skin colour and the test camera.
      // Fabric draws dark, an opening white.
      const g=layer(id),runs=g.runs,r=runs.current??runs.items[0],gl=l.renderer,source=g.mesh.geometry;
      const w=.084,h=2.45*(r.ry+Math.max(r.top,r.bottom)),px=Math.max(.00012,h/4096),W=Math.ceil(w/px),H=Math.ceil(h/px);
      const geometry=new T.BufferGeometry();for(const name of ['position','uv','aKnitRest','aKnitSide'])geometry.setAttribute(name,source.attributes[name]);
      geometry.setIndex(new T.BufferAttribute(g.wholeIndex,1));
      const white=new T.DataTexture(new Uint8Array([255,255,255,255]),1,1);white.needsUpdate=true;
      const material=new T.MeshBasicMaterial({color:0,map:white,transparent:true,opacity:.8,alphaTest:.01,toneMapped:false,side:T.DoubleSide});
      material.onBeforeCompile=shader=>{
        runs.shader(shader);Object.assign(shader.uniforms,{uRunC:{value:r.c},uRunT:{value:r.t},uRunS:{value:r.s},uRunSide:{value:r.side}});
        shader.vertexShader=shader.vertexShader.replace('#include <common>','#include <common>\nattribute vec3 aKnitRest;uniform vec3 uRunC,uRunT,uRunS;uniform float uRunSide;')
          .replace('#include <project_vertex>',`vec3 rel=aKnitRest-uRunC;float deep=dot(rel,cross(uRunT,uRunS));
            transformed=vec3(dot(rel,uRunT),dot(rel,uRunS),aKnitSide*uRunSide<=0.||abs(deep)>.047?-5.:deep);\n#include <project_vertex>`);
      };
      const mesh=new T.Mesh(geometry,material);mesh.frustumCulled=false;
      const scene=new T.Scene();scene.add(mesh);
      const camera=new T.OrthographicCamera(-w/2,w/2,h/2,-h/2,.01,2);camera.position.z=1;
      const rt=new T.WebGLRenderTarget(W,H),bytes=new Uint8Array(4*W*H),old=gl.getRenderTarget(),color=gl.getClearColor(new T.Color()),alpha=gl.getClearAlpha();
      try{gl.setRenderTarget(rt);gl.setClearColor(0xffffff,1);gl.clear();gl.render(scene,camera);gl.readRenderTargetPixels(rt,0,0,W,H,bytes);}
      finally{gl.setRenderTarget(old);gl.setClearColor(color,alpha);rt.dispose();material.dispose();white.dispose();geometry.dispose();}
      const read=(x,y)=>bytes[4*(Math.min(H-1,Math.max(0,Math.floor((y/h+.5)*H)))*W+Math.min(W-1,Math.max(0,Math.floor((x/w+.5)*W))))];
      // a ladder at height y: its open pixels in the row that shows most of them (a row can lie along a float), and their
      // middle. Short of the sides, where the leg turns away from the frame and the picture is empty.
      const across=y=>{let best={n:0,x:0};for(let dy=-.0006;dy<=.0006;dy+=px){let n=0,sum=0;for(let x=-w*.36;x<w*.36;x+=px)if(read(x,y+dy)>115){n++;sum+=x;}if(n>best.n)best={n,x:sum/n};}return best;};
      const tail=.66*r.ry+.20*r.top,near=across(tail),far=across(.66*r.ry+.74*r.top);
      const along=[];for(let y=tail-.0015;y<=tail+.0015;y+=px)along.push(read(near.x,y));
      // the yarn left across the opening, where it passes the run's own axis
      const crossing=r.ry*(-.59+.065*Math.sin(r.seed));let thread=255;for(let y=crossing-.0006;y<=crossing+.0006;y+=px)thread=Math.min(thread,read(0,y));
      // the torn edge, on both sides of the opening: how far it strays (mm, rms) from itself smoothed over 13 degrees
      const edge=[];
      for(const side of [0,Math.PI]){
        const radii=[];
        for(let deg=-36;deg<=36;deg++){const a=side+deg*Math.PI/180;let d=.002;while(d<.05&&read(d*Math.cos(a),d*Math.sin(a))>115)d+=px;radii.push(1000*d);}
        for(let i=6;i<radii.length-6;i++){let mean=0;for(let k=-6;k<=6;k++)mean+=radii[i+k]/13;edge.push(radii[i]-mean);}
      }
      return {open:read(0,0),thread,near:near.n,far:far.n,floatRange:Math.max(...along)-Math.min(...along),edgeRough:+Math.sqrt(edge.reduce((a,v)=>a+v*v,0)/edge.length).toFixed(3)};
    },
    target(id,rim=false){
      const g=layer(id),P=g.pos,r=canvas.getBoundingClientRect(),v=V(),pt=V(),height=g.tops[0]-(g.hose?.28:.059);
      if(rim){
        const geo=g.mesh.geometry,ix=geo.index.array,attr=geo.attributes.position,edge=geo.attributes.aRun;
        const end=Math.min(ix.length,geo.drawRange.start+geo.drawRange.count),probe=V();
        for(let i=geo.drawRange.start;i<end;i+=3){
          if(![ix[i],ix[i+1],ix[i+2]].some(j=>edge.getX(j)>.5))continue;
          v.set(0,0,0);for(let j=0;j<3;j++)v.add(probe.fromBufferAttribute(attr,ix[i+j]));v.multiplyScalar(1/3);
          g.mesh.localToWorld(v).project(view);
          const x=Math.round(r.x+(1+v.x)*r.width/2),y=Math.round(r.y+(1-v.y)*r.height/2),hit=l.pickAt(x,y);
          if(document.elementFromPoint(x,y)===canvas && hit?.layer===id)return {x,y,px:r.height/(2*hit.d*Math.tan(view.fov*Math.PI/360))};
        }
        throw Error('No directly pickable rendered boundary on '+id);
      }
      const candidates=Array.from({length:g.asset.n},(_,i)=>i).filter(i=>P[3*i]>.02);
      candidates.sort((a,b)=>Math.abs(P[3*a+1]-height)-.30*P[3*a+2]-Math.abs(P[3*b+1]-height)+.30*P[3*b+2]);
      for(const i of candidates){
        pt.fromArray(P,3*i);g.mesh.localToWorld(pt);v.copy(pt).project(view);
        const x=Math.round(r.x+(1+v.x)*r.width/2),y=Math.round(r.y+(1-v.y)*r.height/2),hit=l.pickAt(x,y);
        if(document.elementFromPoint(x,y)!==canvas||hit?.kind!=='legwear'||hit.layer!==id)continue;
        saved[id]??={};saved[id].side=Math.sign(P[3*i]);saved[id].base=P.slice();
        return {x,y,px:r.height/(2*hit.d*Math.tan(view.fov*Math.PI/360))};
      }
      throw Error('No exposed '+id+' patch at the intended height');
    },
    remember(id){
      const g=layer(id),record=saved[id],camera=view.clone();camera.matrixAutoUpdate=true;
      if(g.fineSeams.length){ // briefs and the suspender belt open a side seam
        const seam=g.fineSeams.find(s=>s.side===record.side),c=V(),v=V();
        for(const [a,b] of seam.pairs)c.add(v.fromArray(g.finePos,3*a)).add(v.fromArray(g.finePos,3*b));
        c.divideScalar(2*seam.pairs.length);g.mesh.localToWorld(c);
        // View the tear across the outside of the hip: the upper arm obscures
        // much of the actual side seam from the fixed frontal interaction view.
        // A low-cut brief's seam sits lower, behind the hanging hand: turn further
        // behind until the seam's centre is the garment itself.
        for(const yaw of [1.84,2.1,2.35,2.6]){
          camera.position.copy(c).add(V().set(record.side*.38*Math.sin(yaw),.04,.38*Math.cos(yaw)));
          camera.lookAt(c);camera.updateMatrixWorld();
          const seen=mask(g,camera);if(seen.out[4*((seen.h>>1)*seen.w+(seen.w>>1))]===255)break;
        }
      }
      record.camera=camera;record.mask=mask(g,camera);
    },
    inspect(id,on){
      const r=saved[id];
      if(on){r.oldPosition=view.position.clone();r.oldRotation=view.quaternion.clone();view.position.copy(r.camera.position);view.quaternion.copy(r.camera.quaternion);}
      else{view.position.copy(r.oldPosition);view.quaternion.copy(r.oldRotation);}
      view.updateMatrixWorld();l.tick(0);
    },
    changed(id){
      const a=saved[id].mask,b=mask(layer(id),saved[id].camera);let holePixels=0;
      for(let i=0;i<a.w*a.h;i++){
        const q=4*i;if(a.out[q]!==255||b.out[q+2]!==255)continue;
        if([q-8,q+8,q-8*a.w,q+8*a.w].every(j=>a.out[j]===255))holePixels++;
      }
      return {holePixels};
    },
    read(id){
      // the cloth's rest: its fit, pressed into the skin by its own cuff or leg-opening elastic (hosiery-pressure.js)
      const g=layer(id),savedP=saved[id]?.base??g.worn,rest=g.cuffPressure?.applied?g.cuffPressure.coarseRest:g.worn;let peak=0,residual=0,lowY=Infinity;
      for(let i=0;i<g.pos.length;i+=3){peak=Math.max(peak,Math.hypot(g.pos[i]-savedP[i],g.pos[i+1]-savedP[i+1],g.pos[i+2]-savedP[i+2]));residual=Math.max(residual,Math.hypot(g.pos[i]-rest[i],g.pos[i+1]-rest[i+1],g.pos[i+2]-rest[i+2]));lowY=Math.min(lowY,g.pos[i+1]);}
      let remoteTrianglesMissing=0;
      for(const f of g.damageFaces??[])if(g.asset.faces[f].every(i=>Math.sign(g.worn[3*i])!==saved[id]?.side))remoteTrianglesMissing++;
      const pos=g.mesh.geometry.attributes.position, sample=new Map();g.src.forEach((v,r)=>sample.set(v,r));
      const gaps=(g.fineSeams??[]).map(seam=>{
        const d=seam.pairs.map(([a,b])=>1000*V().fromBufferAttribute(pos,sample.get(a)).distanceTo(V().fromBufferAttribute(pos,sample.get(b)))).sort((a,b)=>a-b);
        return d[d.length>>1];
      });
      return {gaps,sites:g.runs?.items.length??0,detachedWorld:g.state==='detached'&&g.mesh.parent!==g.wearer,state:g.state??'worn',tears:g.tears??0,damageFaces:g.damageFaces?.size??0,openSeams:g.openSeams?.size??0,
        gripped:g.gripped,draw:count(g),peak:1000*peak,residual:1000*residual,lowY,floorY:l.humanData.floorY,remoteTrianglesMissing};
    },
    handTarget(){const s=l.soft,r=canvas.getBoundingClientRect(), v=V();handRest=s.pos.slice();
      for(const i of [...s.lists[1]].sort((a,b)=>s.depth[b]-s.depth[a])){v.fromArray(s.pos,3*i).project(view);const x=Math.round(r.x+(1+v.x)*r.width/2),y=Math.round(r.y+(1-v.y)*r.height/2);if(document.elementFromPoint(x,y)===canvas&&l.pickAt(x,y)?.kind==='bra')return {x,y};}
      throw Error('No reachable cup');
    },
    hand(){const s=l.soft,grip=s.squeeze;if(!grip)return null;let mesh;
      l.camera.parent.getObjectByName('Examination glove').traverseVisible(o=>{if(o.isSkinnedMesh&&o.material.colorWrite)mesh=o;});
      if(!mesh)throw Error('Missing visible skinned hand');
      return {mesh:mesh.uuid,skeleton:mesh.skeleton.uuid,geometry:mesh.geometry.uuid,vertices:mesh.geometry.attributes.position.count,amount:grip.amount,contacts:grip.contacts.map(c=>{
        const m=mesh.getObjectByName(c.role+' pad'),k=3*c.vertex;
        return {role:c.role,error:m?1000*m.getWorldPosition(V()).distanceTo(c):Infinity,travel:1000*Math.hypot(s.pos[k]-handRest[k],s.pos[k+1]-handRest[k+1],s.pos[k+2]-handRest[k+2])};
      })};
    }
  };
}
