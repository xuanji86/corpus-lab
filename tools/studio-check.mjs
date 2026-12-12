// Runs inside the loaded Three.js page. Reuse the pace check's Chrome and full-resolution view.
// node tools/check-pace.mjs http://127.0.0.1:5178/ --studio
export async function checkStudio(reloaded=false) {
  const l=window.__lab, f=await import('./src/app/figure.js'), stage=await import('./src/app/stage.js');
  const v=await import('./src/app/view.js'), t=await import('./src/app/transition.js');
  const {applyRows}=await import('./src/subdiv.js');
  const gl=l.renderer.getContext(), find=s=>document.querySelector(s), button=s=>find(s).click();
  const require=(ok,why)=>{if(!ok) throw Error(why);};
  require(!f.headVisible() && f.dressed(),'Default must be a clothed, headless form');
  const frame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
  const until=async(test,why,duration=0)=>{
    const end=performance.now()+duration+15000;
    while(!test()){
      require(performance.now()<end,why+' / '+find('#takeStatus').textContent);
      await frame();
    }
  };
  const edit=async selector=>{
    button(selector);
    await until(()=>!find('#panel[aria-busy=true]'),'Studio edit stalled');
    require(f.dressed(),'Edit removed the outfit: '+selector);
  };
  const angles=(a,k)=>Math.abs(f.armDrawn('L').off-a)<.01 && Math.abs(f.legDrawn('L').knee-k)<.01;
  const history=async(redo,a,k)=>{
    await edit(redo?'#forwardEdit':'#backEdit');
    require(angles(a,k),'A slider sweep should be one undoable action: '+[a,k]);
  };
  if(reloaded){
    // Software WebGL can take longer than the watchdog just to record
    // the gesture. Time the replay against its own saved duration.
    const clips=Object.keys(localStorage).filter(k=>k.startsWith('corpus.take.1.'))
      .map(k=>JSON.parse(localStorage[k])).filter(t=>t.kind==='motion');
    const duration=title=>clips.find(t=>t.title===title).data.at(-1).t;
    const load=name=>edit('#takes [aria-label="载入'+name+'"]');
    button('#braColors [data-v="#26406a"]');button('#briefColors [data-v="#642e49"]');
    const dressed=()=>f.dressed() && f.params.bra==='#26406a' && f.lowerDyes.get(f.lowerSelection.briefs)==='#642e49';
    const count=+find('#takeCount').value;
    require(count===9,'Missing local takes after reload: '+count);
    await load('model');
    require(f.headVisible() && f.look.hair==='bun' && f.look.expression==='blink' && f.params.skin==='#c99572' && dressed(),
      'Reloaded model lost appearance or overwrote wardrobe');
    await edit('#backEdit');require(!f.headVisible(),'Undo did not restore previous model');
    await edit('#forwardEdit');require(f.headVisible() && dressed(),'Redo did not restore model');
    for(const id of ['sit','kneel','lie']){
      await load(id);
      require(f.H.support===id && dressed(),'Pose load lost support or outfit: '+id);
    }
    await load('initial');require(!f.H.support && angles(11,0),'Initial pose lost after reload');
    await load('final');require(angles(65,60),'Joint targets lost after reload');
    const state=()=>JSON.stringify([f.params,f.look,f.motion.breathing]);
    const before=state();
    await load('broken');
    require(find('#takeStatus').textContent.includes('未加载') && before===state(),'Damaged pose must fail without changing the model');
    const play=()=>{
      button('#takes [aria-label="播放gesture"]');
      require(!find('#stopMotion').hidden && angles(11,0),'Playback did not restore the starting pose');
    };
    play();
    let arm=false,knee=false;
    await until(()=>{
      const a=f.armDrawn('L').off,k=f.legDrawn('L').knee;
      arm ||= !!l.armDrag && a>11 && a<65;
      knee ||= !!l.legDrag && k>0 && k<60;
      return find('#stopMotion').hidden;
    },'Replay did not finish',duration('gesture'));
    require(arm && knee && angles(65,60) && dressed(),'Replay skipped joint motion or lost its final pose');
    play();
    await until(()=>l.armDrag,'No active arm drag during replay');
    button('#stopMotion');
    require(!l.armDrag && !l.legDrag && find('#stopMotion').hidden,'Stop left a joint active');
    await history(false,65,60);
    button('#takes [aria-label="播放cycle"]');
    const sequence=[];
    await until(()=>{
      const pose=f.H.support||f.params.stance;
      if(sequence.at(-1)!==pose)sequence.push(pose);
      return find('#stopMotion').hidden;
    },'Posture replay did not finish',duration('cycle'));
    require(sequence.join()==='natural,sit,kneel,lie,natural','Replayed postures out of order: '+sequence);
    require(dressed() && gl.getError()===0,'Replay changed clothes or caused a GL error');
    return {count,arm,knee,sequence};
  }
  const save=(name,action='#savePose')=>{find('#takeName').value=name;button(action);};
  const lights=f.skinMat.userData.uniforms;
  require(lights.uStudio.value===1,'Dressed form lost skin detail');
  // Holding a range key must behave like one drag across zero. Repeated
  // samples within one span change only the weight, never the fit or buffers.
  const range=find('[data-leg=thigh]'), prior=f.H;
  const press=value=>{
    range.value=value;range.dispatchEvent(new Event('input',{bubbles:true}));
    range.dispatchEvent(new Event('change',{bubbles:true}));
  };
  range.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}));
  press(-.2);await frame();press(.4);await frame();
  require(f.H===prior && f.preview?.sign===1 && l.perf.previewPeak>0,
    'Repeated range keys rebuilt the body or lost the preview cost. Hold the fit until keyup.');
  const mesh=l.legwear.get(f.lowerSelection.hosiery).mesh, preview=mesh.geometry;
  for(const g of [preview,l.body.children[0].geometry]){
    require(g.morphAttributes.normal?.[0].array.some(n=>Math.abs(n)>.01),
      'Slider changes positions without turning the surface normals. Update both morph targets.');
  }
  const start=performance.now();
  for(let i=0;i<64;i++){f.previewLegs('thigh',.4+i*.005);f.rebuildIfQueued();}
  const perSample=(performance.now()-start)/64;
  require(perSample<1 && mesh.geometry===preview && f.H===prior,
    'Cached thigh preview cost '+perSample+' ms/sample. Reuse the current geometry and morph weights.');
  press(.4);range.dispatchEvent(new KeyboardEvent('keyup',{key:'ArrowRight',bubbles:true}));
  await frame();
  require(!f.preview && f.H.legs.thigh===.4 && mesh.geometry!==preview,'Keyup failed to commit the exact fit');
  await edit('#backEdit');
  require(f.params.legs.thigh===0,'One held range key must be undone in one edit');
  const before=f.params.legs.hips;
  l.setLegs({hips:.45});
  const fitted=f.human.sup.p3.slice(), cloth=f.bra.pos.slice();
  f.regenerate(true,true,false);
  require(fitted.every((x,i)=>x===f.human.sup.p3[i]) && cloth.every((x,i)=>x===f.bra.pos[i]),
    'Cached pressure disagrees with a fresh fit. Check the upper garment anchors');
  l.setLegs({hips:before}); l.tick(5);
  // The fast blanch and slower return must decay independently. Use the
  // live material with the model dressed, without changing the solver.
  const pad=new l.THREE.Vector3().fromArray(f.low.pos,3*f.low.active[0]);
  const contact={pusher:{x:pad.x,y:pad.y,z:pad.z,r:.025}};
  const touch=f.skinMat.userData.touch;
  touch(.35,l.body,f.soft,contact);
  require(lights.uPressure.value>.95 && lights.uRecovery.value>0,
    'Sustained pressure did not prime the colour recovery.');
  touch(.5,l.body,f.soft,f.low);
  require(lights.uRecovery.value>lights.uPressure.value && lights.uPressure.value>0,
    'Blood colour must return after the quicker pressure response.');
  touch(5,l.body,f.soft,f.low);
  require(!lights.uPressure.value && !lights.uRecovery.value,'Released contact left a permanent colour trace.');
  v.setFraming('upper');
  const pixels=()=>{
    stage.render();
    const w=gl.drawingBufferWidth,h=gl.drawingBufferHeight,p=new Uint8Array(4*w*h);
    gl.readPixels(0,0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,p);
    return p;
  };
  const changed=(a,b)=>{let n=0;for(let i=0;i<a.length;i+=4) if(a[i]!==b[i]||a[i+1]!==b[i+1]||a[i+2]!==b[i+2])n++; return n;};
  const plain=pixels(), amount=stage.diffusion.value;
  const fibres=stage.scene.getObjectByName('Forearm fibres');
  require(fibres?.visible && fibres.geometry.attributes.position.count>100 &&
    fibres.geometry.attributes.position.array.every(Number.isFinite),'Forearm fibre roots missing from the close view');
  stage.diffusion.value=0; const scatter=changed(plain,pixels()); stage.diffusion.value=amount;
  lights.uActivity.value=1; const sweat=changed(plain,pixels());lights.uActivity.value=0;
  require(scatter>500 && sweat>100,'Skin diffusion or motion response disappeared from the rendered image');
  const exposure=l.renderer.toneMappingExposure;
  button('#lighting [data-v=window]');
  const daylight=pixels(), relit=changed(plain,daylight);
  find('#exposure').value='.5';find('#exposure').dispatchEvent(new Event('input',{bubbles:true}));
  require(stage.lighting==='window' && relit>500 && changed(daylight,pixels())>500 && l.renderer.toneMappingExposure>exposure,
    'Lighting preset or exposure failed to change the rendered picture');
  button('#resetLight');
  require(stage.lighting==='studio' && l.renderer.toneMappingExposure===exposure,'Studio light reset failed');
  button('#showHead');
  while(document.querySelector('#showHead').disabled)await new Promise(resolve=>requestAnimationFrame(resolve));
  require(f.headVisible(),'Head did not load on demand. Check head.json and neck binding');
  button('#portrait');
  const face=l.body.getObjectByName('Head'), skull=face.skeleton.bones[1];
  require(face.isSkinnedMesh && Math.abs(skull.rotation.y)>0,'Head is not following the portrait camera');
  button('#gaze'); require(skull.rotation.y===0,'Head did not return to centre'); button('#gaze');
  const eye=l.body.getObjectByName('Eye'), eyeLevel=l.camera.position.y;
  l.camera.position.y=eyeLevel+.26;l.tick(8);
  const up=face.morphTargetInfluences[1], pitch=eye.rotation.x;
  l.camera.position.y=eyeLevel-.26;l.tick(12);
  require(up>face.morphTargetInfluences[1]+.0005 && pitch<eye.rotation.x,
    'The upper lid must follow the eye when the gaze moves down.');
  l.camera.position.y=eyeLevel;l.tick(12);
  button('#expression [data-v=blink]');l.tick(2);
  if(!matchMedia('(prefers-reduced-motion: reduce)').matches)
    require(face.morphTargetInfluences[0]>0 && face.morphTargetInfluences[0]<1 && eye.visible,
      'Closing the eyes must move the lids before hiding the globes.');
  l.tick(6);
  require(!eye.visible && !face.morphTargetInfluences[1],'Closed eyes retained a gaze offset.');
  button('#expression [data-v=neutral]');l.tick(9);
  require(eye.visible && !face.morphTargetInfluences[0],'The eyes did not reopen.');
  const neutral=pixels();
  button('#expression [data-v=smile]');
  require(changed(neutral,pixels())>100,'Smile did not move the face');
  // Compare the bob against the full-resolution shoulder, independently
  // of the coarser contact triangles used during motion.
  button('#gaze');button('#hair [data-v=bob]');l.setStance('natural');l.tick(8);
  const {surfaceGrid,nearestOn}=await import('./src/surface.js');
  const hair=l.body.getObjectByName('Hair'), ends=hair.geometry.attributes.position;
  const toBody=l.body.matrixWorld.clone().invert().multiply(hair.matrixWorld);
  const tip=new l.THREE.Vector3(),hit=new Float64Array(5), neck=face.parent.position;
  const shoulders=surfaceGrid(f.H.base3,f.H.faces3,i=>f.H.base3[3*i+1]>neck.y-.14,.012);
  let near=0, depth=0;
  for(let i=0;i<ends.count;i++){
    if(ends.getY(i)>.005)continue;
    tip.fromBufferAttribute(ends,i).applyMatrix4(toBody);
    if(!nearestOn(shoulders,tip.x,tip.y,tip.z,.012,hit,true))continue;
    near++;if(hit[1]<0)depth=Math.max(depth,hit[0]);
  }
  require(near>0 && depth<.0005,'Bob tips intersect or float above shoulders. Check the live shoulder contact surface: '+[near,depth]);
  l.setArmAngle('L','off',148);l.tick(58);
  const cap=f.H.armRig().caps[0].ci;
  tip.fromBufferAttribute(l.body.children[0].geometry.attributes.position,f.H.v3r.list[f.H.v3r.start[cap]]);
  require(tip.distanceTo(neck)<1e-6,'Neck detached during arm drag. Update its ring after drawing the arm.');
  l.endArmAngle();l.setArms('down');button('#gaze');
  button('#hair [data-v=bun]'); button('#expression [data-v=blink]');
  button('#strainMode');
  pixels();
  require(!fibres.visible,'Forearm strands must be hidden in strain mode');
  require(!f.headVisible() && lights.uStudio.value===0,'Diagnostic colours must bypass the studio shading');
  button('#surfaceMode'); require(f.headVisible(),'Head should return with the dressed view');
  v.setFraming('full');
  const contacts={};
  for(const id of ['sit','kneel','lie']) {
    button('#supports [data-v='+id+']'); f.rebuildIfQueued(); l.tick(6);
    const h=f.H;
    require(h.support===id && f.dressed(),id+' lost posture or outfit during refit');
    save(id);
    // Compare the actual garment input with a full subdivision, including
    // the waist vertices shared by the leg rig and the upper-body renderer.
    const rig=h.legRig(), standing=l.legwear.get(f.lowerSelection.briefs).stood?.shape;
    let delta=new Float32Array(h.base0.length);
    for(const side of [rig.L,rig.R]) for(const i of side.list)
      for(let k=3*i;k<3*i+3;k++) delta[k]=h.base0[k]-h.legBase.base0[k];
    for(const S of [h.S1,h.S2,h.S3]) delta=applyRows(S,delta,new Float32Array(3*S.n));
    require(standing && standing.p3.every((x,k)=>Object.is(x,Math.fround(f.human.sup.p3[k]-delta[k]))),
      id+' standing cloth fit differs from full subdivision. Include all leg rows and legWide().list in stoodBody().');
    if(t.transitioning()){
      const skin=l.body.children[0], live=skin.geometry;
      t.drawPosture(0); t.drawPosture(230);
      require(skin.geometry===live && !t.drawPosture(500),'GPU transition leaked into the live solver buffers');
    }
    const p=l.body.children[0].geometry.attributes.position.array, e=l.body.matrixWorld.elements;
    let low=Infinity;
    for(let i=0;i<p.length;i+=3) low=Math.min(low,e[1]*p[i]+e[5]*p[i+1]+e[9]*p[i+2]+e[13]);
    contacts[id]=1000*(low-h.floorY);
    require(Math.abs(contacts[id])<5,id+' floor gap or penetration above 5 mm');
    require(l.motion.support.L.load+l.motion.support.R.load===0,'Standing balance still on in '+id);
    require(id!=='sit'||h.seatY>h.floorY+.2,'Seat height lost after bending the knees');
    require(id!=='lie'||f.headBounds().min.y>=h.floorY,'Head passes below the floor');
    const start=f.beginLegDrag('L','ankle');
    require(start,id+' ankle cannot be selected');
    f.moveLegDrag(start.map((x,i)=>x+[.12,.08,.1][i]));l.tick(20);
    const end=l.legDrag.joints().ankle;
    require(Math.hypot(...end.map((x,i)=>x-start[i]))>.1,id+' reachable ankle target was blocked by the standing floor');
    f.endLegDrag(); f.rebuildIfQueued(); l.tick(3);
    require(f.H.lift===h.lift && f.H.seatY===h.seatY && f.H.centreZ===h.centreZ,
      id+' changed support coordinates on release. Keep the original contact plane.');
    let base=f.H.base0;
    for(const S of [h.S1,h.S2,h.S3]) base=applyRows(S,base,new Float32Array(3*S.n));
    // (the labia are laid closed over the surface as modelled: there the modelled vertices are compared, src/lips.js)
    const lip=new Map(f.H.lipRest ? Array.from(f.H.lipRest.list,(v,i)=>[v,i]) : []);
    require(base.every((x,i)=>{const k=lip.get((i/3)|0); return Object.is(x,k===undefined ? f.H.base3[i] : f.H.lipOpen3[3*k+i%3]);}),id+' sparse subdivision differs from the full posed surface');
    // Recalling a pose with both feet raised must not lower the seat or move
    // the torso to make a foot touch the ground again.
    const other=f.beginLegDrag('R','ankle');
    f.moveLegDrag(other.map((x,i)=>x+[-.12,.08,.10][i]));l.tick(20);
    f.endLegDrag(); f.rebuildIfQueued();
    const edit=structuredClone({support:id,stance:f.params.stance,legPose:f.params.legPose,arms:f.params.arms,breathing:false});
    l.setStance('natural'); f.applyEdit(edit);
    for(const key of ['lift','seatY','centreZ']) require(f.H[key]===h[key],
      id+' '+key+' shifted when recalling edited legs. Locate the support on the grounded preset.');
    for(const frame of ['upper','lower','feet','full']){
      v.setFraming(frame);
      require(l.camera.matrixWorld.elements.every(Number.isFinite),'Invalid camera in '+id+' / '+frame);
    }
  }
  button('#stances [data-v=natural]'); f.rebuildIfQueued();l.tick(5);
  require(!f.H.support && !f.params.legPose && !document.getElementById('bounce').disabled,'Standing controls did not return');
  require(gl.getError()===0,'WebGL error in head, posture or shader checks');
  button('#skins [data-v="#c99572"]');save('model','#saveModel');
  require(angles(11,0),'Expected the natural pose before recording');
  save('initial');save('gesture','#recordMotion');
  for(const [limb,key,values] of [['armL','off',[32,48,65]],['legL','knee',[20,40,60]]]){
    button('#limbs [data-v='+limb+']');
    const slider=find('[data-limb='+limb+'] [data-angle='+key+']');
    slider.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));
    for(const value of values){
      slider.value=value;slider.dispatchEvent(new Event('input',{bubbles:true}));
      await until(()=>key==='off'?angles(value,0):angles(65,value),'Slider did not reach '+key+' '+value);
      // Hold a few real frames so the recording includes a visible intermediate pose.
      for(let i=0;i<5;i++)await frame();
    }
    slider.dispatchEvent(new Event('change',{bubbles:true}));
    slider.dispatchEvent(new PointerEvent('pointerup',{bubbles:true}));
    await frame();
  }
  button('#stopMotion');save('final');
  await history(false,65,0);await history(false,11,0);
  await history(true,65,0);await history(true,65,60);
  await edit('#takes [aria-label="载入initial"]');
  save('cycle','#recordMotion');
  for(const id of ['sit','kneel','lie','natural']){
    button((id==='natural'?'#stances':'#supports')+' [data-v='+id+']');
    await frame();
    await until(()=>!t.transitioning(),'Stalled transition to '+id);
  }
  button('#stopMotion');
  const key=Object.keys(localStorage).find(k=>k.startsWith('corpus.take.1.') && JSON.parse(localStorage[k]).title==='final');
  const broken=JSON.parse(localStorage[key]);
  broken.title='broken';broken.data.legPose.L.knee=999;
  localStorage.setItem(key+'-bad',JSON.stringify(broken));
  return {scatter,sweat,contacts,relit};
}
