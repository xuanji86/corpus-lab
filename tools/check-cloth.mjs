// Exercise the real fitted garment, body solver and collision map at the app's 120 Hz.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Bra, RadiusMap, PLINTH_PROFILE } from '../src/bra.js';
import { prepareHuman, buildBody, SHAPES, CUPS } from '../src/human.js';
import { Soft } from '../src/soft.js';
import { measureStrain } from '../src/strain.js';

const H = prepareHuman(JSON.parse(readFileSync(new URL('../public/body.json', import.meta.url))));
const M = { elements: [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1] }, dt = 1/120;
let patternLengths;
for (const [shape, cup] of [['teardrop', 'C'], ['relaxed', 'G'], ['round', 'A']]) {
  const body = buildBody(H, { ...SHAPES[shape], size:CUPS[cup], areola:.45 });
  const soft = new Soft(body.sim,.55), cloth = new Bra(H,body), map = new RadiusMap();
  soft.place(M); cloth.dress(M,soft); map.build(soft.local,H.n1);
  const strain = new Float32Array(cloth.n);
  const peakStrain = () => measureStrain(strain, cloth.pos, cloth.ea, cloth.eb, cloth.el, cloth.broken, cloth.es);
  if (cup==='C') assert.ok(peakStrain()<1e-6,'Matching C body and C garment must start without structural strain');
  else assert.ok(peakStrain()<=cloth.fabric.extension+.0001,'Dressing a fixed pattern must respect its material extension');
  if (!patternLengths) patternLengths=cloth.el.slice();
  else assert.deepEqual(cloth.el,patternLengths,'Changing breast shape or cup cannot recut the same garment');
  const P = cloth.pos, A = cloth.anchor, active = Array.from(cloth.kind.keys()).filter(k => cloth.kind[k] === 1);
  const tip = active.reduce((a,b) => P[3*a+2] > P[3*b+2] ? a : b);
  const pins = [];
  for (let k = 0; k < cloth.n; k++) {
    const d = Math.hypot(P[3*k]-P[3*tip],P[3*k+1]-P[3*tip+1],P[3*k+2]-P[3*tip+2]);
    if (d >= .035) continue;
    const f = Math.exp(-((d/.02)**2));
    pins.push({k, f, w:.9*f, x:P[3*k], y:P[3*k+1], z:P[3*k+2], z0:P[3*k+2]});
  }
  cloth.grab(pins);
  const step = () => {
    soft.setSupport(...cloth.support); soft.step(dt,M); cloth.step(dt,M,soft,map);
  };
  for (let i = 0; i < 50; i++) {
    for (const p of pins) p.z = p.z0 + .035 * Math.min(1,i/20) * p.f;
    step();
  }
  const raised = P[3*tip+2]-A[3*tip+2], loaded = [...cloth.support];
  assert.ok(peakStrain() > .01, 'The strain view must respond to actual deformation of the cloth edges.');
  assert.ok(raised > .015 && raised < .040, 'Grabbed cup must move locally with a 35 mm pull.');
  assert.ok(loaded[0] < .995 && loaded[1] > .98, 'Only the lifted cup should lose load.');
  assert.notEqual(cloth.state,'off','An ordinary local pull must leave the garment wearable.');
  cloth.ungrab();
  for (let i = 0; i < 180; i++) step();
  const returnError = Math.max(...P.map((v,i) => Math.abs(v-A[i])));
  assert.equal(cloth.state,'on','An intact cup must settle back after a moderate pull.');
  assert.ok(returnError < .0005 && cloth.support.every(v => v > .999));

  cloth.release(); assert.ok(cloth.seamOpen && cloth.broken.some(x => x)); assert.deepEqual(cloth.support,[0,0]);
  // Carry the released garment clear of the torso, then drop it across the plinth edge.
  for (let k = 0; k < cloth.n; k++) P[3*k] += .18;
  cloth.prev.set(P);
  let worst = 0, floorContacts = 0;
  for (let i = 0; i < 330; i++) {
    cloth.step(dt,M,soft,map);
    for (let k = 0; k < cloth.n; k++) {
      const y = P[3*k+1]; assert.ok(Number.isFinite(y) && y >= H.floorY-.000001, 'Cloth passed through the floor.');
      if (i === 329 && y < H.floorY+.005) floorContacts++;
      if (H.fullBody || y >= PLINTH_PROFILE.at(-1)[1] || y < H.floorY) continue;
      const r = Math.hypot(P[3*k],P[3*k+2]);
      for (let j = 2; j < PLINTH_PROFILE.length-1; j++) {
        const [r0,y0] = PLINTH_PROFILE[j-1], [r1,y1] = PLINTH_PROFILE[j];
        if (y < y0 || y > y1) continue;
        const surface = r0+(r1-r0)*(y-y0)/(y1-y0);
        worst = Math.max(worst, Math.min(PLINTH_PROFILE.at(-1)[1]-y,surface-r)); break;
      }
    }
  }
  assert.ok(worst < .001 && floorContacts > 0, `Released garment penetrated the support by ${worst} m or never reached the ground.`);
  soft.setSupport(1,1,true); soft.place(M); cloth.dress(M,soft);
  assert.deepEqual(P,A); assert.deepEqual(cloth.prev,A); assert.deepEqual(cloth.support,[1,1]);
  assert.ok(!cloth.seamOpen && !cloth.broken.some(x => x) && cloth.attached.every(x => x));
  for (const wholeHand of [false, true]) {
    soft.setSupport(1,1,true); soft.place(M); cloth.dress(M,soft);
    const at = H.tip[1], o = 3*at, point = { x:soft.pos[o], y:soft.pos[o+1], z:soft.pos[o+2] };
    assert.ok(soft.beginSqueeze(point, {x:0,y:0,z:1}, {x:1,y:.3,z:0}, at, wholeHand));
    let padOverlap = 0;
    for (let frame = 1; frame <= 65; frame++) {
      soft.squeezeTo(0, .012 * Math.max(0, (frame-40)/25), 0, Math.min(1, frame/40));
      step();
      for (const pad of soft.squeeze.contacts) for (let i=0; i<P.length; i+=3) {
        padOverlap = Math.max(padOverlap, pad.r - Math.hypot(P[i]-pad.x, P[i+1]-pad.y, P[i+2]-pad.z));
      }
    }
    assert.ok(padOverlap < .0001, `Fitted cloth is inside the finger by ${padOverlap} m. Apply fingertip contact after the cloth constraints.`);
    assert.ok(cloth.state === 'on' && cloth.attached.every(Boolean), 'Squeezing the tissue through a fitted cup must keep the garment attached.');
    soft.endSqueeze();
    console.log(`${shape}/${cup} ${wholeHand ? 'whole hand' : 'two fingers'}: peak cloth penetration ${(padOverlap*1000).toFixed(3)} mm`);
  }
  console.log(`PASS ${shape}/${cup} · held ${(raised*1000).toFixed(1)} mm · cup support ${loaded.map(v => v.toFixed(2)).join(' / ')} · return error ${(returnError*1000).toFixed(3)} mm · ${floorContacts} floor contacts · plinth penetration ${(worst*1000).toFixed(3)} mm · redress`);
}

// Pull the right cup on each delivered asset. Monitor the opposite cup before release,
// then drop the freed garment clear of the plinth to compare its resting folds.
const C = buildBody(H, {...SHAPES.teardrop, size:CUPS.C, areola:.45}), dropped = {};
for (const [name,garment] of Object.entries(H.garments)) {
  const soft=new Soft(C.sim,.55), cloth=new Bra(H,C,garment), map=new RadiusMap();
  soft.place(M); cloth.dress(M,soft); map.build(soft.local,H.n1);
  const P=cloth.pos, rest=P.slice(), cup=cloth.cups[0];
  const tip=cup.reduce((a,b)=>P[3*a+2]>P[3*b+2]?a:b), pins=[];
  for(let i=0;i<cloth.n;i++) {
    const o=3*i,t=3*tip,d=Math.hypot(P[o]-P[t],P[o+1]-P[t+1],P[o+2]-P[t+2]);
    if(d>.035)continue;
    const f=Math.exp(-d*d/.02**2);
    pins.push({k:i,f,w:.9*f,x:P[o],y:P[o+1],z:P[o+2]});
  }
  cloth.grab(pins);
  let first=-1, detached=-1, opposite=0;
  for(let frame=0;frame<110;frame++){
    const drag=.44*Math.min(1,frame/90);
    for(const p of pins){const o=3*p.k;p.x=rest[o]+.6*drag*p.f;p.y=rest[o+1]-.2*drag*p.f;p.z=rest[o+2]+.8*drag*p.f;}
    soft.setSupport(...cloth.support);soft.step(dt,M);cloth.step(dt,M,soft,map);
    if(first<0 && cloth.state==='loose'){first=frame;opposite=cloth.support[1];}
    if(cloth.state==='off'){detached=frame;break;}
  }
  assert.ok(first>0 && detached>first+5 && opposite>.90, name+': one cup must peel before the garment can slide free');
  assert.deepEqual(cloth.support,[0,0]);
  if(garment.closure==='pullover') assert.ok(!cloth.seamOpen && !cloth.broken.some(Boolean), 'A pullover must retain every stitch');
  if(garment.seamPairs?.length) assert.ok(cloth.seamOpen && cloth.claspEdges.every(i=>cloth.broken[i]), 'Classic clasp constraints must release');
  cloth.ungrab();
  for(let v=0;v<cloth.n;v++)P[3*v]+=.65;
  cloth.prev.set(P);
  for(let frame=0;frame<360;frame++)cloth.step(dt,M,soft,map);
  let minimumGap=Infinity;
  for(let v=0;v<cloth.n;v++)minimumGap=Math.min(minimumGap,P[3*v+1]-H.floorY-.5*cloth.thicknessAt(v));
  assert.ok(minimumGap>-.00001 && minimumGap<.0002, name+': the lower fabric surface must rest on the floor');
  const thickness=cloth.cups.map(vertices=>{
    const heights=Array.from(vertices,v=>P[3*v+1]).sort((a,b)=>a-b);
    return heights[Math.floor(.95*heights.length)]-heights[0];
  });
  dropped[name]=Math.min(...thickness);
  const tension=[];
  for(let e=0;e<cloth.bendStart;e++) {
    if(cloth.es[e]!==1||cloth.broken[e]||cloth.el[e]<.001)continue;
    const a=3*cloth.ea[e],b=3*cloth.eb[e];
    tension.push(Math.hypot(P[a]-P[b],P[a+1]-P[b+1],P[a+2]-P[b+2])/cloth.el[e]);
  }
  tension.sort((a,b)=>a-b);
  const p99=tension[Math.floor(.99*tension.length)];
  assert.ok(p99<1.38,name+': yarn overextended under the weight of the released garment ('+p99.toFixed(2)+'×)');
  soft.setSupport(1,1,true);soft.place(M);cloth.dress(M,soft);
  assert.ok(!cloth.seamOpen && cloth.attached.every(Boolean) && !cloth.broken.some(Boolean));
  assert.deepEqual(cloth.pos,cloth.anchor);assert.deepEqual(cloth.prev,cloth.anchor);
  console.log(name+': peeled at step '+first+', detached at '+detached+', resting cup span '+(1000*dropped[name]).toFixed(1)+' mm, P99 yarn length '+p99.toFixed(2)+'×');
}
assert.ok(dropped.classic>.02 && dropped.classic>1.3*dropped.bandeau, 'The molded cups must retain more depth than the soft bandeau');

// Drive a real particle from the other cup continuously across a real face. With this
// patch held taut, a face must push it back to the entry side by the combined half-thickness.
{
  const soft=new Soft(C.sim,.55), b=new Bra(H,C,H.garments.classic);
  soft.place(M);b.dress(M,soft);
  const P=b.pos, tri=Array.from(b.index), far=b.cups[1][0], v=3*far;
  let face,area=0;
  for(let i=0;i<tri.length;i+=3){
    const ids=tri.slice(i,i+3);
    if(!ids.every(k=>b.kind[k]===1))continue;
    const [a,c,d]=ids.map(k=>3*k),u=[0,1,2].map(j=>P[c+j]-P[a+j]),w=[0,1,2].map(j=>P[d+j]-P[a+j]);
    const cross=[u[1]*w[2]-u[2]*w[1],u[2]*w[0]-u[0]*w[2],u[0]*w[1]-u[1]*w[0]], A=Math.hypot(...cross);
    if(A>area){area=A;face={ids,n:cross.map(x=>x/A),p:[0,1,2].map(j=>(P[a+j]+P[c+j]+P[d+j])/3)};}
  }
  const {ids,n,p}=face;
  // Isolate the sampled face: moving just one vertex of the full mesh across both
  // cups would also introduce hundreds of artificial contacts with its stretched neighbors.
  b.index=Uint32Array.from(ids); b.hems=new Uint32Array();
  const thickness=.5*(b.thicknessAt(far)+ids.reduce((sum,k)=>sum+b.thicknessAt(k),0)/3);
  b.attached.fill(1);b.attached[far]=0;
  for(let j=0;j<3;j++){P[v+j]=p[j]-.0004*n[j];b.prev[v+j]=p[j]+1.2*thickness*n[j];}
  for(let k=0;k<6;k++)b.separateLayers();
  const gap=(P[v]-p[0])*n[0]+(P[v+1]-p[1])*n[1]+(P[v+2]-p[2])*n[2];
  assert.ok(gap>thickness*.90,'Non-neighbor fabric faces crossed or lost layer thickness ('+(1000*gap).toFixed(2)+' mm)');
  console.log('Self-contact at a swept, non-neighbor fabric face: '+(1000*gap).toFixed(2)+' mm');
}
