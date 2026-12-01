// Exercise the selectable garment and compare its actual draw layers on the GPU.
import assert from 'node:assert/strict';
import {setTimeout as pause} from 'node:timers/promises';

export function setupPantyhoseProbe() {
  const l=window.__lab,T=l.THREE,g=l.legwear.get('pantyhose-01'),calc=new T.Vector3();
  const canvas=l.renderer.domElement;
  let skin;l.camera.parent.traverseVisible(o=>{if(o.geometry?.hasAttribute('aMask'))skin=o;});
  let start,side;
  // heights and sides on the natural stance (Legwear.below, wornX): in the S-shaped one the waist slopes with the pelvis
  const sway=Boolean(l.humanData.natural),nY=i=>sway?g.restTops[0]-g.below[i]:g.worn[3*i+1],nX=i=>sway?g.wornX[i]:g.pos[3*i],top=()=>sway?g.restTops[0]:g.tops[0];
  function begin(){
    // The waist edge dips about 4 cm at the front; a grab slides the waist only within
    // 3.4 cm of its highest point (Legwear.grab). Choose among those points.
    const r=canvas.getBoundingClientRect(),ids=g.cuffPressure.sides[0].rows[0].filter(i=>top()-nY(i)<.030);
    ids.sort((a,b)=>(g.pos[3*b+2]+.30*g.pos[3*b])-(g.pos[3*a+2]+.30*g.pos[3*a]));
    const eye=l.camera.getWorldPosition(new T.Vector3());
    for(const i of ids){
      calc.fromArray(g.pos,3*i);g.mesh.localToWorld(calc);const depth=calc.distanceTo(eye);calc.project(l.camera);
      const x=Math.round(r.left+(1+calc.x)*r.width/2),y=Math.round(r.top+(1-calc.y)*r.height/2),hit=l.pickAt(x,y);
      // The pointer must land on this waistband point itself, not on hosiery that
      // covers it along the same ray (the front of the hip, a few cm lower).
      if(hit?.layer!==g.asset.id || Math.abs(hit.d-depth)>.006 || document.elementFromPoint(x,y)!==canvas)continue;
      start=g.pos.slice();side=Math.sign(nX(i));return {x,y,px:r.height/(2*hit.d*Math.tan(l.camera.fov*Math.PI/360))};
    }
    throw Error('No pickable pantyhose waistband on the posed mesh.');
  }
  function movement(){
    let down=0,opposite=0,atFoot=0;
    for(let i=0;i<g.pos.length;i+=3){
      const dy=1000*(start[i+1]-g.pos[i+1]),y=sway?nY(i/3):start[i+1],x=sway?nX(i/3):start[i];if(y>top()-.04){down=Math.max(down,dy);if(side*x<-.02)opposite=Math.max(opposite,dy);}
      if((sway?(l.humanData.natural.floorY):l.humanData.floorY)+.09>y)atFoot=Math.max(atFoot,1000*Math.hypot(g.pos[i]-start[i],g.pos[i+1]-start[i+1],g.pos[i+2]-start[i+2]));
    }
    return {down,opposite,atFoot,state:g.state,active:g.active.length};
  }
  function mask(upperId,lowerId,angle=0,pitch=0,foot=false){
    const upper=l.legwear.get(upperId).mesh, lower=lowerId==='skin'?skin:l.legwear.get(lowerId).mesh;
    const gl=l.renderer,rt=new T.WebGLRenderTarget(448,448),test=new T.Scene();
    const at=foot?new T.Vector3().fromArray(l.humanData.landmarks.leftSole.position).add(new T.Vector3(0,.035,0)):new T.Vector3(0,l.humanData.pelvisY-.025,.025);
    g.mesh.localToWorld(at);const c=new T.PerspectiveCamera(30,1,.012,3),dist=foot?.55:.82;
    c.position.copy(at).add(new T.Vector3(dist*Math.cos(pitch)*Math.sin(angle),dist*Math.sin(pitch),dist*Math.cos(pitch)*Math.cos(angle)));c.lookAt(at);c.updateMatrixWorld();
    const mat=new T.ShaderMaterial({side:T.FrontSide,vertexShader:'varying float eye;void main(){vec4 v=modelViewMatrix*vec4(position,1.);eye=-v.z;gl_Position=projectionMatrix*v;}',
      fragmentShader:'varying float eye;void main(){float d=floor(65535.*eye/2.);gl_FragColor=vec4(floor(d/256.)/255.,mod(d,256.)/255.,1.,1.);}'});
    const o=new T.Mesh(upper.geometry,mat);o.matrixAutoUpdate=false;test.add(o);
    const old=gl.getRenderTarget(),col=gl.getClearColor(new T.Color()),alpha=gl.getClearAlpha(),buf=[];
    try{
      gl.setRenderTarget(rt);gl.setClearColor(0,1);
      for(const source of [upper,lower]){
        o.geometry=source.geometry;o.matrix.copy(source.matrixWorld);o.matrixWorldNeedsUpdate=true;gl.clear();gl.render(test,c);
        const a=new Uint8Array(448*448*4);gl.readRenderTargetPixels(rt,0,0,448,448,a);buf.push(a);
      }
    }finally{gl.setRenderTarget(old);gl.setClearColor(col,alpha);rt.dispose();mat.dispose();}
    const [a,b]=buf;let overlap=0,worst=0,atPixel;const bad=new Set();
    for(let y=2;y<446;y++)for(let x=2;x<446;x++){
      const q=448*y+x,i=q*4;if(!a[i+2]||!b[i+2])continue;
      if(![q-2,q+2,q-896,q+896].every(j=>a[4*j+2]&&b[4*j+2]))continue;
      const gap=((a[i]-b[i])*256+a[i+1]-b[i+1])*2/65535;
      if(gap<-.030 || gap>.014)continue;overlap++;
      if(gap>.00040){bad.add(q);if(gap>worst){worst=gap;atPixel=[x,y,(256*b[i]+b[i+1])*2/65535];}}
    }
    let largest=0;const count=bad.size;
    while(bad.size){const q=[bad.values().next().value];bad.delete(q[0]);
      for(let n=0;n<q.length;n++)for(const k of [q[n]-1,q[n]+1,q[n]-448,q[n]+448])if(bad.delete(k))q.push(k);
      largest=Math.max(largest,q.length);
    }
    let loc;
    if(atPixel){const [x,y,d]=atPixel,ray=new T.Vector3(2*(x+.5)/448-1,2*(y+.5)/448-1,0).unproject(c).sub(c.position).normalize();
      const p=c.position.clone().addScaledVector(ray,d/ray.dot(c.getWorldDirection(new T.Vector3())));g.mesh.worldToLocal(p);loc=p.toArray();}
    return {overlap,count,largest,worstMM:1000*worst,loc};
  }
  function originalAlpha(){
    // the texels as loaded, or as hosiery-material.js repaints them on the foot (a DataTexture: its own bytes)
    const img=g.mesh.material.map.image,seat=[],leg=[];
    let pixels;
    if(img.data){const c=document.createElement('canvas');c.width=c.height=512;const ctx=c.getContext('2d',{willReadFrequently:true}),out=ctx.createImageData(512,512);
      for(let y=0;y<512;y++)for(let x=0;x<512;x++)out.data.set(img.data.subarray(4*(Math.floor(y*img.height/512)*img.width+Math.floor(x*img.width/512)),4*(Math.floor(y*img.height/512)*img.width+Math.floor(x*img.width/512))+4),4*(y*512+x));
      pixels=out.data;}
    else{const c=document.createElement('canvas');c.width=c.height=512;const ctx=c.getContext('2d',{willReadFrequently:true});ctx.drawImage(img,0,0,512,512);pixels=ctx.getImageData(0,0,512,512).data;}
    g.asset.faces.forEach((f,i)=>{
      const y=f.reduce((s,v)=>s+nY(v),0)/f.length;
      const bucket=y>top()-.17?seat:y<top()-.38&&y>l.humanData.floorY+.10?leg:null;
      if(!bucket)return;
      const uv=g.asset.uvs[i],u=uv.reduce((s,q)=>s+q[0],0)/f.length,v=uv.reduce((s,q)=>s+q[1],0)/f.length;
      bucket.push(pixels[4*(Math.min(511,Math.max(0,Math.floor((1-v)*512)))*512+Math.min(511,Math.max(0,Math.floor(u*512))))+3]);
    });
    const median=a=>a.sort((a,b)=>a-b)[a.length>>1];return [median(seat),median(leg)];
  }
  window.pantyhoseProbe={begin,movement,mask,originalAlpha};
}

export async function pantyhoseTrial(evaluate,call){
  const click=(group,id)=>evaluate('document.querySelector('+JSON.stringify('#'+group+' [data-v="'+id+'"]')+').click();surfaceFrame();__lab.tick(2,1/120)');
  await evaluate("document.querySelector('[data-tab=lowerWear]').click();document.querySelector('#toolPinch').click();document.querySelector('[data-frame=lower]').click();document.querySelector('[data-view=front]').click();document.querySelector('#closePanel').click();surfaceFrame()");
  await click('hoseChoices','pantyhose-01');
  for(const id of ['standard','full','mature']){
    await click('bodyStyles',id);let loaded=false;
    for(let n=0;n<100&&!loaded;n++){loaded=await evaluate('__lab.humanData.styleId==='+JSON.stringify(id)+' && !!__lab.legwear.get("pantyhose-01")?.mesh.material.map?.image?.width');if(!loaded){await pause(80);await evaluate('surfaceFrame()');}}
    assert.ok(loaded,id+' failed to load the pantyhose and its original texture.');
    await evaluate('('+setupPantyhoseProbe.toString()+')()');
    const cuff=await evaluate(`(()=>{const p=__lab.legwear.get('pantyhose-01'),w=p.cuffPressure.sides;return [w.length,w[0].rows[0].length,p.mesh.material.map.image.width,p.mesh.material.color.getHexString(),p.sections.get(0).side];})()`);
    assert.deepEqual(cuff,[1,42,4096,'ffffff',0],'Expected one continuous 42-point waist and the original white RGBA.');
    await click('briefChoices','sport-briefs');const rows=[];
    for(const [angle,pitch] of [[0,0],[Math.PI,0],[Math.PI+.20,-.50]]){
      for(const under of ['skin','sport-briefs'])rows.push(await evaluate('pantyhoseProbe.mask("pantyhose-01",'+JSON.stringify(under)+','+angle+','+pitch+')'));
    }
    for(const yaw of [.55,Math.PI+.30])rows.push(await evaluate('pantyhoseProbe.mask("pantyhose-01","skin",'+yaw+',.18,true)'));
    assert.ok(rows.every(m=>m.overlap>1000 && m.largest<16 && m.count/m.overlap<.001),
      id+' pantyhose interior crosses the skin or underwear; check the hip and gusset layers. '+JSON.stringify(rows));
    console.log('pantyhose',id,'front/back/gusset/feet: largest penetration patch',Math.max(...rows.map(r=>r.largest)));
    const [seatAlpha,legAlpha]=await evaluate('pantyhoseProbe.originalAlpha()');
    assert.ok(seatAlpha>legAlpha+30 && legAlpha>25 && legAlpha<135,'The actual donor UVs must preserve sheer legs and the denser reinforced top.');
    await click('beltChoices','suspender-belt');
    for(const brief of ['french-briefs','french-thong','string-2','string-4','cotton-briefs']) {
      await click('briefChoices',brief);const pair=[];
      for(const yaw of [0,Math.PI,Math.PI-.50]){
        pair.push(await evaluate('pantyhoseProbe.mask("pantyhose-01",'+JSON.stringify(brief)+','+yaw+',0)'));
        pair.push(await evaluate('pantyhoseProbe.mask("suspender-belt","pantyhose-01",'+yaw+',0)'));
      }
      console.log('stack',id,brief,'maximum interior penetration patch',Math.max(...pair.map(m=>m.largest)));
      assert.ok(pair.every(m=>m.overlap>150 && m.largest<25 && m.count/m.overlap<.003),'Layer order must hold for tights between '+brief+' and suspenders. '+JSON.stringify(pair));
    }
    await click('beltChoices','none');await click('briefChoices','sport-briefs');
    if(id==='standard'){
      const start=await evaluate('pantyhoseProbe.begin()'),mouse=(type,x,y)=>call('Input.dispatchMouseEvent',{type,x,y,button:'left',buttons:type==='mouseReleased'?0:1,clickCount:1});
      await mouse('mousePressed',start.x,start.y);await evaluate('__lab.tick(28,1/120)');
      assert.ok(await evaluate('__lab.legwear.get("pantyhose-01").cuff?.side===0'),'The pick must grab the pelvic waistband.');
      for(let n=1;n<=12;n++){await mouse('mouseMoved',start.x+4*n/12,start.y+.13*start.px*n/12);await evaluate('__lab.tick(5,1/120)');}
      await mouse('mouseReleased',start.x+4,start.y+.13*start.px);await evaluate('__lab.tick(350,1/120)');
      const moved=await evaluate('pantyhoseProbe.movement()');console.log('pelvic waist',moved);
      assert.ok(moved.down>32 && moved.opposite>1 && moved.opposite<moved.down && moved.atFoot<.5 && moved.active===0 && moved.state==='worn','Waist should slide on the pelvis and settle without moving either foot.');
      await click('hoseChoices','pantyhose-01');assert.ok((await evaluate('pantyhoseProbe.movement()')).down<.25,'Reselecting the pantyhose should restore its waist.');
    }
  }
  await click('hoseChoices','sheer-stockings');
  assert.ok(await evaluate('__lab.legwear.get("sheer-stockings").cuffPressure.sides.length===2 && !__lab.legwear.get("pantyhose-01").mesh.visible'),'Original stockings must keep two independent leg cuffs.');
}
