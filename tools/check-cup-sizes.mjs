// node tools/check-cup-sizes.mjs
// Independent tape: slice the actual rendered triangle index and integrate the
// widths of its horizontal section in 360 directions (Cauchy's perimeter formula).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {prepareHuman,applyBodyStyle,bodyBands,withBand,buildBody,shape0,weights,refine,CUPS,SHAPES} from '../src/human.js';
import {applyRows} from '../src/subdiv.js';
import {bandCenterCm,bandInches,cupIndexFromInches,cupOrdinal,US_CUPS} from '../src/cup-size.js';
const root=new URL('../',import.meta.url);
const source=JSON.parse(fs.readFileSync(new URL('public/body.json',root)));
const std=prepareHuman(source),arm=applyRows(std.S3,applyRows(std.S2,std.arm1,new Float32Array(std.n2),1),new Float32Array(std.n3),1);
const letters=Object.keys(CUPS),centres=[1,2,3,4,5,6,7,8.5,10.5];
assert.deepEqual(US_CUPS,['A','B','C','D','DD','DDD','G','H','I']);
for(const [i,inches] of [26.5,28.5,30.5,33,36,39,42,45.5,49.5].entries())assert.equal(bandCenterCm(30+2*i),inches*2.54);
assert.deepEqual(letters.map(k=>cupOrdinal(CUPS[k])),[1,2,3,4,5,6,7,8,9]);
for(const [inches,result] of [[25.49,null],[25.5,30],[27.49,30],[27.5,32],[29.5,34],[31.5,36],[34.5,38],[37.5,40],[40.5,42],[43.5,44],[47.5,46],[51.5,null]])assert.equal(bandInches(inches*2.54),result,'US band at '+inches+' inches');
for(const [inches,i] of [[0,-1],[.5,0],[3.49,2],[3.5,3],[7.49,6],[7.5,7],[9.49,7],[9.5,8],[11.49,8],[11.5,-1]])assert.equal(cupIndexFromInches(inches),i);
const directions=Array.from({length:360},(_,i)=>[Math.cos(Math.PI*i/360),Math.sin(Math.PI*i/360)]);
function tape(H,P,y,includeArms=false){
  const {index,src}=H.render, X=[],Z=[];
  for(let i=0;i<index.length;i+=3){
    const a=src[index[i]],b=src[index[i+1]],c=src[index[i+2]];
    if(!includeArms && (arm[a]+arm[b]+arm[c])/3>.40)continue;
    const av=P[3*a+1]<y,bv=P[3*b+1]<y,cv=P[3*c+1]<y;
    if(av===bv && bv===cv)continue;
    for(const [u,v] of [[a,b],[b,c],[c,a]]){
      const j=3*u,k=3*v,dy=P[k+1]-P[j+1];
      if((P[j+1]<y)===(P[k+1]<y) || !dy)continue;
      const h=(y-P[j+1])/dy;X.push(P[j]+h*(P[k]-P[j]));Z.push(P[j+2]+h*(P[k+2]-P[j+2]));
    }
  }
  assert.ok(X.length>32,'Missing torso intersection at measurement height '+y);
  let sum=0;
  for(const [cos,sin] of directions){
    let min=Infinity,max=-Infinity;
    for(let i=0;i<X.length;i++){const v=cos*X[i]+sin*Z[i];min=Math.min(min,v);max=Math.max(max,v);}
    sum+=max-min;
  }
  return 100*Math.PI*sum/directions.length;
}
let worst=0, independentError=0,midlineOverlap=0,count=0;
function checkMidline(body,H,setting){
  let deepest=0;
  const natural=body.nat.p3,supported=body.sup.p3;
  for(const v of H.wide3.list){
    const x=H.base3[3*v];
    if(Math.abs(x)<.0001)continue;
    const sign=Math.sign(x);
    deepest=Math.max(deepest,-sign*natural[3*v],-sign*supported[3*v]);
  }
  midlineOverlap=Math.max(midlineOverlap,deepest);
  assert.ok(deepest<.0002,setting+' breast tissue crosses the midline by '+(deepest*1000).toFixed(2)+' mm; constrain the inner slope before subdivision.');
}
// Cast lateral rays through the two separate surfaces below the armpit.
// Signed gaps catch penetration even when the two control meshes share no vertices.
function ribArmGap(H,P,yBand) {
  const cell=.003,y0=yBand-.045,ny=38,nz=40,z0=-.04;
  const rib=new Float32Array(ny*nz).fill(-Infinity),arm=new Float32Array(ny*nz).fill(Infinity);
  for(const f of H.faces1){
    if(f.some(v=>P[3*v]<=0) || f.every(v=>P[3*v+1]<y0) || f.every(v=>P[3*v+1]>y0+ny*cell))continue;
    const isArm=f.every(v=>H.arm1[v]>.96);
    if(!isArm && f.some(v=>H.arm1[v]>.04))continue;
    const a=3*f[0],ax=P[a],ay=P[a+1],az=P[a+2];
    for(let k=1;k+1<f.length;k++){
      const b=3*f[k],c=3*f[k+1],by=P[b+1]-ay,bz=P[b+2]-az,cy=P[c+1]-ay,cz=P[c+2]-az,det=by*cz-bz*cy;
      if(Math.abs(det)<1e-10)continue;
      const row0=Math.max(0,Math.ceil((ay+Math.min(0,by,cy)-y0)/cell)),row1=Math.min(ny-1,Math.floor((ay+Math.max(0,by,cy)-y0)/cell));
      const col0=Math.max(0,Math.ceil((az+Math.min(0,bz,cz)-z0)/cell)),col1=Math.min(nz-1,Math.floor((az+Math.max(0,bz,cz)-z0)/cell));
      for(let i=row0;i<=row1;i++)for(let j=col0;j<=col1;j++){
        const y=y0+i*cell-ay,z=z0+j*cell-az,u=(y*cz-z*cy)/det,v=(by*z-bz*y)/det;
        if(u<0||v<0||u+v>1)continue;
        const q=i*nz+j,x=ax+u*(P[b]-ax)+v*(P[c]-ax);
        if(isArm)arm[q]=Math.min(arm[q],x);else rib[q]=Math.max(rib[q],x);
      }
    }
  }
  let gap=Infinity;
  for(let i=0;i<rib.length;i++)gap=Math.min(gap,arm[i]-rib[i]);
  assert.ok(Number.isFinite(gap),'No arm/rib facing samples in the axillary section.');
  return gap;
}
// Front and rear intersections of the drawn triangles along three vertical
// lines: sternum, parasternal wall and lateral ribs. Sample every 2 cm.
function contours(H,P){
  const under=H.landmarks.leftUnderbust.position[1];
  return [.004,.045,.085].map(x=>{
    const samples=Array.from({length:16},(_,i)=>({y:under-.16+.02*i,front:-Infinity,back:Infinity}));
    for(const f of H.faces3){
      if(f.every(v=>P[3*v]>x) || f.every(v=>P[3*v]<x) || f.some(v=>arm[v]>.26))continue;
      const a=3*f[0],ax=P[a],ay=P[a+1],az=P[a+2];
      for(let k=1;k+1<f.length;k++){
        const b=3*f[k],c=3*f[k+1],bx=P[b]-ax,by=P[b+1]-ay,cx=P[c]-ax,cy=P[c+1]-ay;
        const det=bx*cy-by*cx;
        if(Math.abs(det)<1e-12)continue;
        for(const sample of samples){
          const dx=x-ax,dy=sample.y-ay,u=(dx*cy-dy*cx)/det,v=(bx*dy-by*dx)/det;
          if(u<0 || v<0 || u+v>1)continue;
          const z=az+u*(P[b+2]-az)+v*(P[c+2]-az);
          sample.front=Math.max(sample.front,z);sample.back=Math.min(sample.back,z);
        }
      }
    }
    return samples;
  });
}

function checkTorsoProfile(source,graded,id){
  let step=0,bend=0,backBow=0,pouch=0;
  for(let j=0;j<source.length;j++)for(const side of ['front','back']){
    // Work in an outward-positive frame on both sides of the torso.
    const sign=side==='back'?-1:1, native=source[j].map(p=>sign*p[side]), target=graded[j].map(p=>sign*p[side]);
    const d=target.map((z,i)=>z-native[i]);
    assert.ok(d.every(Number.isFinite),'Missing longitudinal torso section for '+id);
    for(let i=1;i<d.length-1;i++){
      step=Math.max(step,Math.abs(d[i]-d[i-1]));
      bend=Math.max(bend,Math.abs(d[i]-.5*(d[i-1]+d[i+1])));
    }
    for(let i=3;i<=10;i++){
      if(side==='back')backBow=Math.max(backBow,target[i]-target[0]-i/15*(target[15]-target[0]));
      const peak=q=>Math.max(0,q[i]-Math.max(q[i-3],q[i+3]));
      // Above the underwire plane the anterior sample includes pectoral or
      // residual breast volume. The unwanted costal pouch sits at or below it.
      if(side==='back'||i<=8)pouch=Math.max(pouch,peak(target)-peak(native));
    }
  }
  for(let line=0;line<2;line++){
    const a=source[line].slice(0,9).map(p=>p.front),b=graded[line].slice(0,9).map(p=>p.front);
    const change=b.map((v,i)=>v-a[i]);
    const hollow=profile=>Math.max(...profile.map((z,i)=>profile[0]+i*(profile[8]-profile[0])/8-z));
    assert.ok(Math.max(...change)-Math.min(...change)<.008,
      id+' introduced a straight abdominal ramp from waist to underband; recover the donor anterior waist profile before fitting the tape.');
    assert.ok(hollow(b)>=.55*hollow(a)-.0005,id+' flattened the native hollow above the waist.');
  }
  assert.ok(step<.016 && bend<.008,'Sudden 2 cm rib-wall step or curvature change at '+id+': smooth the source deformation toward the shoulder and waist.');
  assert.ok(backBow<.020 && pouch<.012,'Isolated back hump or front rib pouch at '+id+'; keep body grading within the validated source envelope.');
  return [step,bend,backBow,pouch];
}
// Translation and a single uniform scale can fit the donor round form to a
// different rib cage; compare its drawn surface after factoring out only those.
function checkRoundProfile(H,graded,body,p) {
  const base=refine(H,shape0(H,weights(p,'natural'))).p3,P=body.nat.p3;
  for(const side of [1,-1]){
    const ids=Array.from(H.cupVertices0).filter(i=>H.mob1[i]>.985 && side*base[3*i]>.025);
    assert.ok(ids.length>80,'Missing round-preset surface samples');
    const center=mesh=>[0,1,2].map(c=>ids.reduce((sum,i)=>sum+mesh[3*i+c],0)/ids.length);
    const a=center(base),b=center(P);
    let dot=0,norm=0,error=0;
    for(const i of ids)for(let c=0;c<3;c++){const d=base[3*i+c]-a[c];dot+=d*(P[3*i+c]-b[c]);norm+=d*d;}
    const scale=dot/norm;
    for(const i of ids)for(let c=0;c<3;c++)error+=(P[3*i+c]-b[c]-scale*(base[3*i+c]-a[c]))**2;
    const rms=Math.sqrt(error/ids.length),t=3*graded.tip[side];
    // The same material around the nipple should point in the donor direction.
    const refN=[0,0,0],outN=[0,0,0];
    for(const f of H.faces3)for(let j=1;j+1<f.length;j++){
      const tri=[3*f[0],3*f[j],3*f[j+1]];
      let r2=0;for(let c=0;c<3;c++)r2+=(tri.reduce((sum,k)=>sum+base[k+c],0)/3-base[t+c])**2;
      if(r2<.008**2||r2>.016**2)continue;
      for(const [mesh,n] of [[base,refN],[P,outN]]){
        const [v,b,c]=tri,ux=mesh[b]-mesh[v],uy=mesh[b+1]-mesh[v+1],uz=mesh[b+2]-mesh[v+2];
        const vx=mesh[c]-mesh[v],vy=mesh[c+1]-mesh[v+1],vz=mesh[c+2]-mesh[v+2];
        n[0]+=uy*vz-uz*vy;n[1]+=uz*vx-ux*vz;n[2]+=ux*vy-uy*vx;
      }
    }
    const alignment=refN.reduce((sum,v,c)=>sum+v*outN[c],0)/(Math.hypot(...refN)*Math.hypot(...outN));
    assert.ok(alignment>Math.cos(Math.PI/180),H.styleId+' round 36D changed the authored areolar orientation by more than one degree.');
    assert.ok(rms<.0012 && Math.abs(P[t+1]-base[t+1])<.005 && Math.abs(P[t]-base[t])<.01,
      H.styleId+' 36D flattened or misplaced its round profile. Fit the source shape at the rib attachments. RMS '+(1000*rms).toFixed(2)+' mm');
  }
}

const bandsOnly=process.argv.includes('--bands');
function checkBands(H) {
  const y=.5*(H.landmarks.leftUnderbust.position[1]+H.landmarks.rightUnderbust.position[1]);
  const originalGap=ribArmGap(H,H.base1,y);
  const readouts=[],cache36=withBand(H,36),allowed=bodyBands(H),peaks=[0,0,0,0];
  const nativeWall=refine(H,shape0(H,{'mincup-averagefirmness':1})),sourceProfile=contours(H,nativeWall.p3);
  assert.deepEqual(allowed,[32,34,36]);
  assert.ok(withBand(H,38,{pattern:true}).patternOnly);
  assert.throws(()=>withBand(H,38),/torso supports/);
  assert.throws(()=>withBand(H,46),/torso supports/);
  const draft=withBand(H,46,{pattern:true});assert.ok(draft.patternOnly);
  const draftBody=buildBody(draft,{...SHAPES.teardrop,size:CUPS.D,areola:.45}),draftWall=refine(draft,shape0(draft,{'mincup-averagefirmness':1}));
  assert.equal(bandInches(tape(draft,draftWall.p3,y)),46);
  assert.ok(Math.abs(tape(draft,draftBody.nat.p3,draftBody.measurements.bustY)-127)<.15,'US 46D drafting form misses its own grade.');
  assert.equal(withBand(draft,36),cache36,'Switching bands must reuse the original style, without widening twice.');
  assert.equal(withBand(cache36,'auto'),H);
  assert.throws(()=>withBand(H,30),/Unsupported/);
  let minGap=Infinity;
  for(const band of allowed){
    const h=withBand(H,band),wall=refine(h,shape0(h,{'mincup-averagefirmness':1}));
    const under=tape(h,wall.p3,y);readouts.push(under.toFixed(2));assert.equal(bandInches(under),band);
    if(H.styleId==='standard' && band<=36)assert.ok(Math.abs(under-bandCenterCm(band))<.04,'The neutral rib tape misses the band centre.');
    const profile=checkTorsoProfile(sourceProfile,contours(h,wall.p3),H.styleId+'/'+band);profile.forEach((v,k)=>peaks[k]=Math.max(peaks[k],v));
    for(let i=0;i<H.n0;i++){
      const o=3*i;
      const clavicle=H.base0[o+1]>y+.155&&(Math.abs(H.base0[o])>.110||H.base0[o+2]>.125);
      if(H.arm0[i]<.30 && H.base0[o+1]>H.pelvisY+.055 && !clavicle)continue;
      for(let k=0;k<3;k++)assert.equal(h.base0[o+k],H.base0[o+k],'Changing the band must preserve shoulder, collar, wrist, hand, pelvic and leg coordinates.');
    }
    const gap=ribArmGap(h,h.base1,y);minGap=Math.min(minGap,gap);
    assert.ok(gap>=Math.min(0,originalGap)-.0015,'A graded rib cage intersects the stationary arm: '+H.styleId+'/'+band+' '+(gap*1000).toFixed(2)+' mm. Reduce lateral expansion near the axilla.');
    for(const cup of band===allowed.at(-1)?['A','D','I']:['D']){
      const body=buildBody(h,{...SHAPES.teardrop,size:CUPS[cup],areola:.45}),m=body.measurements;
      const actual=tape(h,body.nat.p3,m.bustY),goal=(band+centres[letters.indexOf(cup)])*2.54;
      assert.ok(Math.abs(actual-goal)<.15 && Math.abs(under-m.underbustCm)<.06,'Independent skin tape misses '+H.styleId+' US '+band+cup);
      checkMidline(body,h,H.styleId+'/'+band+cup);count++;
      worst=Math.max(worst,Math.abs(actual-goal));independentError=Math.max(independentError,Math.abs(actual-m.bustCm));
    }
    for(const [i,cup] of letters.entries()) {
      const params={...SHAPES.round,size:CUPS[cup],areola:.45},body=buildBody(h,params),m=body.measurements;
      const actual=tape(h,body.nat.p3,m.bustY),goal=2.54*(band+centres[i]);
      assert.ok(Math.abs(actual-goal)<.15,'Wrong measured bust for round '+band+cup);
      checkMidline(body,h,H.styleId+'/round/'+band+cup);
      count++;worst=Math.max(worst,Math.abs(actual-goal));independentError=Math.max(independentError,Math.abs(actual-m.bustCm));
      if(band===36 && cup==='D')checkRoundProfile(H,h,body,params);
    }
  }
  console.log(H.styleId,'US',allowed.join('/'),'rib tapes (cm)',readouts.join(' / '),'minimum arm clearance (mm)',(1000*minGap).toFixed(1),'native',(1000*originalGap).toFixed(1),'peak section step / curvature / back bow / added rib peak (mm)',peaks.map(v=>(1000*v).toFixed(1)).join('/'));
}
for(const style of Object.keys(std.bodyStyles)){
  const H=style==='standard'?std:applyBodyStyle(std,style,JSON.parse(fs.readFileSync(new URL(std.bodyStyles[style].url,root))));
  if(bandsOnly){checkBands(H);continue;}
  const wall=refine(H,shape0(H,{'mincup-averagefirmness':1}));
  const band=.5*(H.landmarks.leftUnderbust.position[1]+H.landmarks.rightUnderbust.position[1]);
  const under=tape(H,wall.p3,band);
  // All existing adult assets measure either 26–27 or 28–29 inches at the ribcage.
  const expectedBand=style==='full'?32:30;
  assert.equal(bandInches(under),expectedBand);
  const target=k=>(expectedBand+centres[k])*2.54;
  const readout=[];
  for(const [shape,base] of Object.entries(SHAPES)){
    let previous=-Infinity;
    for(let k=0;k<letters.length;k++){
      const letter=letters[k],body=buildBody(H,{...base,size:CUPS[letter],areola:.45}),m=body.measurements;
      const error=Math.abs(m.bustCm-target(k));worst=Math.max(worst,error);count++;
      assert.ok(error<.20,style+'/'+shape+'/'+US_CUPS[k]+' misses the Wacoal size centre by '+error+' cm');
      assert.ok(m.bustCm>previous+2.2 && Math.abs(m.underbustCm-under)<.10,'Increasing cup must add real bust girth on the same band.');
      assert.ok(Math.abs(m.bustCm-m.underbustCm-m.differenceCm)<1e-6);previous=m.bustCm;
      checkMidline(body,H,style+'/'+shape+'/'+letter);
      if(shape==='teardrop'||k===0||k===letters.length-1){
        const actual=tape(H,body.nat.p3,m.bustY), delta=Math.abs(actual-m.bustCm);
        independentError=Math.max(independentError,delta);
        assert.ok(delta<.12,style+'/'+shape+'/'+letter+': displayed circumference differs from the independent high-resolution tape.');
        if(shape==='teardrop')readout.push(actual.toFixed(1));
        if(shape==='teardrop'&&k===2)assert.ok(tape(H,body.nat.p3,m.bustY,true)>actual+10,'The arms are not excluded from the torso tape.');
      }
    }
  }
  // Between letters and the slider endpoints the geometric target also stays continuous.
  for(let k=0;k<letters.length-1;k++){
    const size=(CUPS[letters[k]]+CUPS[letters[k+1]])/2,desired=(target(k)+target(k+1))/2;
    const b=buildBody(H,{...SHAPES.teardrop,size,areola:.45});const e=Math.abs(b.measurements.bustCm-desired);
    worst=Math.max(worst,e);count++;assert.ok(e<.20,'Interpolated slider target failed for '+style+' size '+size);
  }
  // Pick both ends of every editable shape control, including a low/empty upper pole.
  for(let mask=0;mask<32;mask++){
    const p={};['spacing','turn','sag','upper','point'].forEach((name,j)=>p[name]=(mask>>j)&1);
    for(const k of [0,letters.length-1]){
      const b=buildBody(H,{...p,size:CUPS[letters[k]],areola:.45}),e=Math.abs(b.measurements.bustCm-target(k));
      checkMidline(b,H,style+'/'+mask+'/'+letters[k]);
      worst=Math.max(worst,e);count++;assert.ok(e<.25,style+' shape extremes '+mask+' miss the tape target by '+e);
    }
  }
  console.log(style,'underbust',under.toFixed(1),'cm, band',expectedBand,'US A–I full bust',readout.join(' / '),'cm');
}
console.log(count+' measured settings, maximum target error '+worst.toFixed(3)+' cm, independent rendered-surface error '+independentError.toFixed(3)+' cm, tissue crossing midline '+(1000*midlineOverlap).toFixed(3)+' mm; ok');
