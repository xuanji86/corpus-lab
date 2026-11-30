// Validate the packed adult macro meshes, garment bindings, independent cup controls,
// and real leg/foot collisions. Runs without a dev server.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {prepareHuman,applyBodyStyle,loadBodyStyle,buildBody,fitGarment,fitWornGarment,SHAPES,CUPS} from '../src/human.js';
import {Bra,RadiusMap} from '../src/bra.js';
import {Soft} from '../src/soft.js';
import {mirrorError,intrusion} from './pose-metrics.mjs';
const read = name => JSON.parse(readFileSync(new URL('../public/'+name,import.meta.url)));
const packed=read('body.json'), H=prepareHuman(packed), I={elements:[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]};
assert.ok(H.fullBody && H.floorY<-.8 && H.leg1[H.landmarks.leftKnee.vertex]>.5 && H.leg1[H.landmarks.rightKnee.vertex]<-.5);

function section(h, y, leg=false) {
  let minX=Infinity,maxX=-Infinity,minZ=Infinity,maxZ=-Infinity;
  for(let i=0;i<h.n1;i++) {
    const o=3*i;
    if (Math.abs(h.base1[o+1]-y)>.008 || h.arm1[i]>.2 || (leg && h.leg1[i]<.4)) continue;
    minX=Math.min(minX,h.base1[o]);maxX=Math.max(maxX,h.base1[o]);minZ=Math.min(minZ,h.base1[o+2]);maxZ=Math.max(maxZ,h.base1[o+2]);
  }
  assert.ok(minX<maxX && minZ<maxZ,'Missing anatomical cross section');
  return {minX,maxX,minZ,maxZ,width:maxX-minX,depth:maxZ-minZ};
}

const first=packed.pelvis.firstVertex, patch=packed.faces.filter(f=>f.some(v=>v>=first));
const {rim,inner}=packed.pelvis.posterior, added=new Set([...rim,...inner]).size;
assert.equal(added,16,'Two welded eight-point rings define the closed posterior margin.');
assert.equal(patch.length,310+added,'Each inserted ring adds eight quads to the donor patch.');
assert.equal(H.n0-first,294+added);
for(const [anchor,skin] of H.skinSeeds) {
  assert.equal(H.vf1.start[anchor],H.vf1.start[anchor+1]);
  assert.ok(H.vf1.start[skin]<H.vf1.start[skin+1],'Original underwear anchors need an attached collision surface.');
}
for(const id of ['french-briefs','sheer-stockings','suspender-belt','french-thong']) {
  const g=H.lowerGarments[id];assert.ok(g?.maps.diffuse&&g.alphaMode,'Load the original lace/hosiery material for '+id);
}
const metrics={}, map=new RadiusMap();
let previous=H;
for(const id of Object.keys(H.bodyStyles)) {
  const h=id==='standard'?H:applyBodyStyle(previous,id,read('bodies/'+id+'.json'));
  assert.equal(h.styleId,id); assert.equal(h.S1,H.S1);assert.equal(h.S3,H.S3);assert.equal(h.render,H.render);
  assert.equal(h.faces3,H.faces3);assert.equal(h.garments,H.garments);assert.equal(h.lowerGarments,H.lowerGarments);
  assert.equal(h.floorY,H.floorY);assert.ok(Math.abs(h.bounds.min[1]-H.floorY)<.00002);
  for(const side of ['left','right']) {
    const sole=h.landmarks[side+'Sole'];
    assert.ok(Math.abs(sole.position[1]-H.floorY)<.0001 && Math.abs(h.base0[3*sole.vertex+1]-H.floorY)<.0001);
  }
  for(const f of patch) {
    const p=f.map(i=>h.base0.subarray(3*i,3*i+3));
    const a=p[0],b=p[1],c=p[2],ab=b.map((x,k)=>x-a[k]),ac=c.map((x,k)=>x-a[k]);
    assert.ok(Math.hypot(ab[1]*ac[2]-ab[2]*ac[1],ab[2]*ac[0]-ab[0]*ac[2],ab[0]*ac[1]-ab[1]*ac[0])>1e-9,id+' has a collapsed pelvic face');
  }
  const shapes=['C','G'].map(cup=>buildBody(h,{...SHAPES.teardrop,size:CUPS[cup],areola:.45}));
  const soft=new Soft(shapes[0].sim,.55);soft.setSupport(0,0,true);soft.place(I);
  const volume=shapes.map(body=>Math.abs(soft.volume(1,body.sim.restN,body.sim.origin[1])-soft.volume(1,body.sim.base,body.sim.origin[1]))*1e6);
  assert.ok(volume[0]>50 && volume[1]>2*volume[0],id+' cup controls must work on this macro body');
  const tip=3*h.tip[1]+1;
  for(const i of soft.active)soft.prev[3*i+1]+=.25/120;
  let bounce=0;for(let i=0;i<45;i++){soft.step(1/120,I);bounce=Math.max(bounce,Math.abs(soft.disp[tip]));}
  assert.ok(bounce>.001 && Number.isFinite(bounce),id+' tissue must move under inertia');
  const upper=fitWornGarment(h,h.garment,shapes[0].sup);
  assert.ok(upper.every(Number.isFinite) && upper.length===h.garment.n*3);
  for(const g of Object.values(h.lowerGarments)) assert.ok(fitGarment(g,shapes[0].nat.p0).every(Number.isFinite));

  const cloth=new Bra(h,shapes[0]), y=h.floorY+.245, ring=section(h,y,true);
  const cx=(ring.maxX+ring.minX)/2, cz=(ring.maxZ+ring.minZ)/2;
  function collide(x,y,z) {
    cloth.pos.set([x,y,z],0);cloth.prev.set([x,y,z],0);
    cloth.collide(0,I.elements,I.elements,map);return [...cloth.pos.slice(0,3)];
  }
  const atLeg=collide(cx+.22*ring.width,y,cz);
  assert.ok(atLeg[0]>cx+.45*ring.width && atLeg[0]<ring.maxX+.015,id+' calf collision must follow its actual surface');
  const between=collide(0,y,cz);
  assert.ok(Math.abs(between[0])<.00001 && Math.abs(between[1]-y)<.00001 && Math.abs(between[2]-cz)<.00001,'Keep space between the legs open');
  const onFloor=collide(.65,h.floorY-.05,.2);
  assert.ok(Math.abs(onFloor[1]-(h.floorY+.5*cloth.thicknessAt(0)))<.00001,'The lower garment face must meet the real floor');
  const waist=section(h,.05), thigh=section(h,-.255,true), chest=section(h,.28);
  let legMotion=0,samples=0;
  for (let i=0;i<h.n0;i++) if(Math.abs(h.leg0[i])>.5) {
    const o=3*i;for(let c=0;c<3;c++)legMotion+=(h.base0[o+c]-H.base0[o+c])**2;samples++;
  }
  metrics[id]={waist:waist.width,thigh:thigh.width,thighDepth:thigh.depth,chest:chest.depth,legRms:Math.sqrt(legMotion/samples)};
  // The static stance: mirror symmetric, and closed limbs that rest near, never in, the body.
  const mirror=mirrorError(h.base0,packed.pelvis.firstVertex); // the grafted pelvic detail is not authored symmetric
  assert.ok(mirror.worst<.0001,id+' stance is not left/right symmetric: vertex '+mirror.at+' misses its mirror by '+(1000*mirror.worst).toFixed(2)+' mm');
  const P=h.base1,L=h.landmarks,armpit=L.leftShoulder.position[1]-.12,wrist=L.leftWrist.position[1];
  const legL=i=>h.leg1[i]>.6,legR=i=>h.leg1[i]< -.6,legs=i=>Math.abs(h.leg1[i])>.3&&h.arm1[i]<.05;
  // Below the armpit crease. The surface tested against extends a little higher, so a
  // point near the cut-off still meets the neighbouring faces around it.
  const arm=(i,top=armpit)=>h.arm1[i]>.9&&P[3*i+1]<top,trunk=(i,top=armpit)=>h.arm1[i]<.05&&Math.abs(h.leg1[i])<.3&&P[3*i+1]<top;
  const hand=i=>h.arm1[i]>.9&&P[3*i+1]<wrist+.01, contact={};
  for(const [name,a,b] of [['thigh',legL,legR],['arm',i=>arm(i),i=>trunk(i,armpit+.03)],['chest',i=>trunk(i),i=>arm(i,armpit+.03)],['hand',hand,legs],['hip',legs,hand]]) {
    const r=intrusion(P,h.faces1,a,b);contact[name]=r;
    assert.ok(r.depth===0,id+' '+name+' surface passes through its neighbour by '+(1000*r.depth).toFixed(1)+' mm');
  }
  // Two hosiery layers (1.5 mm each) and their cuffs need room between the thighs.
  assert.ok(contact.thigh.gap>.006,id+' thighs leave only '+(1000*contact.thigh.gap).toFixed(1)+' mm for hosiery between them');
  for(const [name,low,high] of [['arm',0,.02],['hand',.003,.03]])
    assert.ok(contact[name].gap>low && contact[name].gap<high,id+' '+name+' rests '+(1000*contact[name].gap).toFixed(1)+' mm from the body; expected '+1000*low+'-'+1000*high+' mm');
  console.log(id,'stance: mirror error',(1000*mirror.worst).toFixed(2),'mm; closest thigh / arm / hand gaps',['thigh','arm','hand'].map(k=>(1000*contact[k].gap).toFixed(1)).join(' / '),'mm');
  console.log(id,'waist width',Math.round(1000*waist.width),'mm, thigh width',Math.round(1000*thigh.width),'mm, C/G equivalent tissue volumes',volume.map(Math.round).join('/'),'ml');
  previous=h;
}
assert.deepEqual(Object.keys(H.bodyStyles),['standard','full','mature']);
assert.ok(metrics.full.thigh>metrics.standard.thigh+.008 && metrics.full.waist>metrics.standard.waist+.015);
assert.ok(metrics.mature.legRms>.002 && Math.abs(metrics.mature.chest-metrics.standard.chest)>.008,'Mature morphology must change the trunk independently of sag');
assert.equal(await loadBodyStyle(previous,'standard'),H);
assert.throws(()=>applyBodyStyle(H,'mature',{id:'mature',vertexCount:0}),/incompatible/);
// The build's posing entry point reproduces the shipped stance and adds a reaction on top of it.
{
  const build=await import('./build-body.mjs');
  const stance=build.bodyPositions('standard');
  let drift=0;for(let i=0;i<stance.length;i++)drift=Math.max(drift,Math.abs(stance[i]-packed.pos[i]));
  assert.ok(drift<1e-5,'bodyPositions(standard) differs from public/body.json by '+drift+' m; rebuild with node tools/build-body.mjs');
  const bent=build.bodyPositions('standard',[{bone:'lowerleg01.L',bend:30}]),at=(P,v)=>[0,1,2].map(k=>P[3*v+k]-stance[3*v+k]);
  const L=packed.landmarks, left=at(bent,L.leftAnkle.vertex), right=at(bent,L.rightAnkle.vertex), chest=at(bent,L.leftUnderbust.vertex);
  assert.ok(left[2]<-.1 && left[1]>.03,'A positive knee bend must swing the left foot back and up: '+left);
  assert.ok(Math.hypot(...right)+Math.hypot(...chest)<1e-9,'A left knee bend must leave the right leg and the trunk in place.');
}
console.log('Shared topology, independent cup motion, upper/lower bindings, matching soles and split-leg collisions: ok');
