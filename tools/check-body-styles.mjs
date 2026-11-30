// Validate the packed adult macro meshes, garment bindings, independent cup controls,
// and real leg/foot collisions. Runs without a dev server.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {prepareHuman,applyBodyStyle,loadBodyStyle,buildBody,fitGarment,fitWornGarment,SHAPES,CUPS} from '../src/human.js';
import {Bra,RadiusMap} from '../src/bra.js';
import {Soft} from '../src/soft.js';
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
  console.log(id,'waist width',Math.round(1000*waist.width),'mm, thigh width',Math.round(1000*thigh.width),'mm, C/G equivalent tissue volumes',volume.map(Math.round).join('/'),'ml');
  previous=h;
}
assert.deepEqual(Object.keys(H.bodyStyles),['standard','full','mature']);
assert.ok(metrics.full.thigh>metrics.standard.thigh+.008 && metrics.full.waist>metrics.standard.waist+.015);
assert.ok(metrics.mature.legRms>.002 && Math.abs(metrics.mature.chest-metrics.standard.chest)>.008,'Mature morphology must change the trunk independently of sag');
assert.equal(await loadBodyStyle(previous,'standard'),H);
assert.throws(()=>applyBodyStyle(H,'mature',{id:'mature',vertexCount:0}),/incompatible/);
console.log('Shared topology, independent cup motion, upper/lower bindings, matching soles and split-leg collisions: ok');
