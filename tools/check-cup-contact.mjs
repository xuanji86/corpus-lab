// node tools/check-cup-contact.mjs
// Intersect the actual subdivided, sewn fabric with the supported skin. The
// independent rays use Three's triangle routine and the same cloth stencil as the display.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {Ray,Triangle,Vector3} from '../public/vendor/three-r170/three.module.min.js';
import {prepareHuman,applyBodyStyle,bodyBands,buildBody,closestSkinVertex,withBand,SHAPES,CUPS} from '../src/human.js';
import {Bra,RadiusMap} from '../src/bra.js';
import {Soft} from '../src/soft.js';
import {clothStencil,clothSurface,cupTravel} from '../src/cup-surface.js';
import {fitCupPressure} from '../src/cup-pressure.js';
import {applyRows} from '../src/subdiv.js';

const read=name=>JSON.parse(readFileSync(new URL('../public/'+name,import.meta.url)));
const standard=prepareHuman(read('body.json')),M={elements:[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]};
const bodyAt=(H,cup)=>buildBody(H,{...SHAPES.teardrop,size:CUPS[cup],areola:.45});

// An orthographic side profile sampled on the drawn skin, from just above
// the supported nipple to the upper chest. Arms do not enter this section.
function upperProfile(H,P,y0) {
  const step=.002,profile=new Float32Array(42).fill(-Infinity);
  for(const f of H.faces3)for(let j=1;j+1<f.length;j++){
    const edges=[3*f[0],3*f[j],3*f[j+1]];
    if(edges.every(k=>P[k]<.015 || P[k]>.18 || P[k+2]<.05))continue;
    for(let e=0;e<3;e++){
      const a=edges[e],b=edges[(e+1)%3],ay=P[a+1],by=P[b+1];
      if(ay===by)continue;
      const lo=Math.max(0,Math.ceil((Math.min(ay,by)-y0)/step));
      const hi=Math.min(profile.length-1,Math.floor((Math.max(ay,by)-y0)/step));
      for(let i=lo;i<=hi;i++){
        const t=(y0+i*step-ay)/(by-ay),x=P[a]+t*(P[b]-P[a]);
        if(x>.015 && x<.18)profile[i]=Math.max(profile[i],P[a+2]+t*(P[b+2]-P[a+2]));
      }
    }
  }
  return profile;
}
function strapGaps(H,bra,P) {
  const A=clothStencil(bra),R=applyRows(A,bra.fitS,new Float32Array(3*A.n)),gaps=[];
  const p=new Vector3(),closest=new Vector3(),tri=new Triangle(),top=P[3*H.tip[1]+1]+.042;
  for(let i=0;i<A.n;i++){
    p.fromArray(R,3*i);if(p.x<.02 || p.y<top || p.z<.014)continue;
    let strap=0,strongest=0,seed=0;
    for(let q=A.rowStart[i];q<A.rowStart[i+1];q++){
      const v=A.col[q],w=A.w[q],o=9*v;if(bra.kind[v]===5)strap+=w;
      for(let k=0;k<3;k++){const strength=w*bra.G.bind[o+k+3];if(strength>strongest){strongest=strength;seed=bra.G.bind[o+k];}}
    }
    if(strap<.95)continue;
    const v=closestSkinVertex(H,P,p.x,p.y,p.z,seed);let distance=Infinity;
    for(let q=H.vf3.start[v];q<H.vf3.start[v+1];q++){
      const face=H.faces3[H.vf3.list[q]];tri.a.fromArray(P,3*face[0]);
      for(let j=1;j+1<face.length;j++){
        tri.b.fromArray(P,3*face[j]);tri.c.fromArray(P,3*face[j+1]);tri.closestPointToPoint(p,closest);
        distance=Math.min(distance,p.distanceTo(closest));
      }
    }
    gaps.push(distance);
  }
  return gaps.sort((a,b)=>a-b);
}
for(const style of Object.keys(standard.bodyStyles)){
  const H=withBand(style==='standard'?standard:applyBodyStyle(standard,style,read('bodies/'+style+'.json')),36);
  const body=buildBody(H,{...SHAPES.bell,size:CUPS.DD,areola:.45}),soft=new Soft(body.sim,.55);
  const y0=body.sup.p3[3*H.tip[1]+1]+.035,reference=upperProfile(H,body.sup.p3,y0);
  for(const [garment,cup] of [['triangle','D'],['triangle','DD'],['cotton-top','D'],['cotton-top','DD']]){
    const bra=new Bra(H,body,H.garments[garment],CUPS[cup]),shape=fitCupPressure(H,body,bra,soft);
    const fitted=upperProfile(H,shape.p3,y0),upper=Math.max(...fitted.map((v,i)=>v-reference[i]));
    const gaps=strapGaps(H,bra,shape.p3),p90=gaps[Math.floor(.9*gaps.length)];
    const vol=P=>soft.volume(1,P,soft.origin[1])-soft.volume(1,body.sim.base,soft.origin[1]);
    assert.ok(upper<.010,style+' 36DD in '+garment+' '+cup+' creates a '+(1000*upper).toFixed(1)+' mm upper-cup shelf. Use actual available space when recovering tissue volume.');
    assert.ok(gaps.length>100 && p90<.0065,style+' '+garment+' shoulder strap hovers '+(1000*p90).toFixed(1)+' mm above the skin at its 90th percentile.');
    assert.ok(Math.abs(vol(shape.p1)/vol(body.sup.p1)-1)<.05,style+' '+garment+': modest cup pressure lost more than 5% of supported tissue volume.');
    console.log(style,'bell 36DD /',garment,'36'+cup,'upper profile change',(1000*upper).toFixed(1),'mm, strap p90',(1000*p90).toFixed(1),'mm');
  }
}
for(const preset of ['full','mature']){
  const original=applyBodyStyle(standard,preset,read('bodies/'+preset+'.json'));
  for(const band of bodyBands(original)){
    const H=withBand(original,band);
    for(const garment of ['sport','cotton-top'])for(const cup of ['H','I']){
      const body=bodyAt(H,cup),s=new Soft(body.sim,.55),bra=new Bra(H,body,H.garments[garment],CUPS.G);
      const fittedFabric=bra.fitS.slice();
      const pressure=fitCupPressure(H,body,bra,s),A=clothStencil(bra);
      assert.deepEqual(bra.fitS,fittedFabric,'Tissue contact cannot resize or move the sewn pattern.');
      const mid=applyRows(A,bra.fitS,new Float32Array(3*A.n));
      for(const side of [-1,1]){
        const skin=pressure.p3,t=3*H.tip[side],cx=skin[t],cy=skin[t+1],cz=skin[t+2],triangles=[];
        for(const f of A.faces)for(let j=1;j+1<f.length;j++){
          const verts=[f[0],f[j],f[j+1]].map(v=>new Vector3().fromArray(mid,3*v));
          if(verts.every(v=>v.x<cx-.028) || verts.every(v=>v.x>cx+.028) ||
             verts.every(v=>v.y<cy-.028) || verts.every(v=>v.y>cy+.028) || verts.every(v=>v.z<cz-.05))continue;
          triangles.push(verts);
        }
        const hit=new Vector3(),ray=new Ray(new Vector3(),new Vector3(0,0,-1));
        let count=0,deepest=-Infinity;
        for(const v of H.wide3.list){
          const o=3*v,x=skin[o],y=skin[o+1];
          if(Math.hypot(x-cx,y-cy)>.024 || skin[o+2]<cz-.04)continue;
          ray.origin.set(x,y,1);let surface=-Infinity;
          for(const [a,b,c] of triangles)if(ray.intersectTriangle(a,b,c,true,hit))surface=Math.max(surface,hit.z);
          if(!Number.isFinite(surface))continue;
          count++;deepest=Math.max(deepest,skin[o+2]-surface);
        }
        assert.ok(count>35,preset+'/'+band+cup+' '+garment+' must place the apex behind a real fabric panel');
        assert.ok(deepest<-.0005,preset+'/'+band+cup+' '+garment+' G side '+side+' crosses the fabric midplane by '+(1000*deepest).toFixed(2)+' mm; apply contact at the actual sewn surface.');
        if(side===1)console.log(preset,band+cup,'under',garment,'G fabric:',count,'apex samples; minimum clearance',(-1000*deepest).toFixed(2),'mm');
      }
    }
  }
}

const full=applyBodyStyle(standard,'full',read('bodies/full.json'));
// Seating the wire must retain the breast itself: masking the exposed lower
// pole or simply scaling the skin down would also pass a front-view test.
{
  const H=withBand(full,34),body=bodyAt(H,'H'),soft=new Soft(body.sim,.55);
  for(const band of [34,36]){
    const bra=new Bra(H,body,H.garments.triangle,CUPS.D,withBand(full,band,{pattern:true}));
    const fixed=bra.fitS.slice(),seated=fitCupPressure(H,body,bra,soft);
    assert.deepEqual(bra.fitS,fixed,'Pressure recovery must not enlarge the seated panel.');
    const ratios=[1,-1].map(side=>{
      const origin=soft.origin[side],wall=soft.volume(side,body.sim.base,origin);
      const ratio=(soft.volume(side,seated.p1,origin)-wall)/(soft.volume(side,body.sup.p1,origin)-wall);
      assert.ok(Math.abs(1-ratio)<.06,'34H in '+band+'D lost tissue at the lower fold: measure real unused space inside the cup. Ratio '+ratio);
      return ratio;
    });
    // The body is symmetric. A garment cut a few millimetres differently on one
    // side may reshape that breast, but cannot make it lose more tissue.
    assert.ok(Math.abs(ratios[0]-ratios[1])<.01,'34H in '+band+'D keeps '+ratios.map(r=>(100*r).toFixed(1)+'%').join(' / ')+' (right / left): redistribute what one cup displaces on that side.');
    console.log('34H in '+band+'D retains '+ratios.map(r=>(100*r).toFixed(1)+'%').join(' / ')+' (right / left) of supported tissue volume');
  }
}
// A triangle (or the cotton top) in the body's own cup letter has no inframammary fold far below its
// hem to be seated on. Skin the shape targets slide down the chest wall is no fold.
{
  const H=withBand(standard,36);
  for(const shape of Object.keys(SHAPES))for(const cup of ['B','C','D','DD','G']){
    const body=buildBody(H,{...SHAPES[shape],size:CUPS[cup],areola:.45});
    for(const garment of ['triangle','cotton-top']){
      const bra=new Bra(H,body,H.garments[garment],CUPS[cup]);
      assert.ok(bra.foldLoad<.5,shape+' 36'+cup+' '+garment+' in its own size lowers the hem toward a fold (load '+bra.foldLoad.toFixed(2)+'): find the fold on skin that stands out from the chest wall.');
    }
  }
}
// The recovery stops at the first sewn surface along a ray. Compare the gridded
// query with a plain test of every triangle on the same subdivided cloth.
{
  const H=withBand(full,34),body=bodyAt(H,'H'),bra=new Bra(H,body,H.garments.triangle,CUPS.D,withBand(full,36,{pattern:true}));
  const P=clothSurface(bra),A=clothStencil(bra),path=cupTravel(bra,P),tris=[];
  for(const f of A.faces)for(let j=1;j+1<f.length;j++){
    const v=[f[0],f[j],f[j+1]];
    if(v.some(i=>P[3*i+2]>.035))tris.push(v.map(i=>new Vector3().fromArray(P,3*i)));
  }
  const ray=new Ray(),hit=new Vector3(),skin=body.sup.p1;let seed=11,checked=0,blocked=0;
  const random=()=>(seed=seed*16807%2147483647)/2147483647-.5;
  for(const i of H.wide1.list){
    if(body.sim.mob[i]<=0 || i%7)continue;
    const o=3*i,d=[random(),random(),random()+.4],max=.002+.12*(random()+.5);
    ray.origin.fromArray(skin,o);ray.direction.set(...d).normalize();
    let expected=max;
    for(const [a,b,c] of tris)if(ray.intersectTriangle(a,b,c,false,hit))expected=Math.min(expected,Math.max(0,hit.distanceTo(ray.origin)-.002));
    const got=path(skin,o,...d,max);checked++;if(expected<max)blocked++;
    assert.ok(Math.abs(got-expected)<1e-7,'cupTravel must return the first sewn surface along the ray: '+got+' vs '+expected);
  }
  assert.ok(checked>100 && blocked>20,'The travel comparison must cover rays that do and do not meet the cloth.');
  console.log('cupTravel matches a full triangle scan on',checked,'rays,',blocked,'of them blocked by the cloth');
}
const wearer=withBand(full,36),small=withBand(standard,32,{pattern:true}),body=bodyAt(wearer,'D'),soft=new Soft(body.sim,.55);
const shapeBefore=body.nat.p1.slice(),map=new RadiusMap();soft.place(M);map.build(soft.local,wearer.n1);
for(const garment of ['classic','sport','cotton-top']){
  const bra=new Bra(wearer,body,wearer.garments[garment],CUPS.D,small);
  assert.equal(bra.patternBand,32);
  const smallBody=bodyAt(small,'D'),onDonor=new Bra(small,smallBody,small.garments[garment],CUPS.D);
  assert.deepEqual(bra.el,onDonor.el,'The same garment cannot change its yarn lengths when put on a different body.');
  bra.dress(M,soft);
  if(bra.pullOver){
    assert.ok(bra.bandRatio>1 && bra.bandRatio<1+bra.fabric.extension);
    assert.equal(bra.state,'on');assert.equal(bra.seamOpen,false);
    assert.ok(bra.support.every(v=>v===1),garment+': the knit has enough measured extension for this torso.');
  }else{
    assert.equal(bra.state,'loose');assert.ok(bra.seamOpen);
    assert.ok(bra.support.every(v=>v>0 && v<.95),'Open bands may only support the cup portion carried by its straps.');
    const gap=()=>Math.max(...bra.G.seamPairs.map(([a,b])=>Math.hypot(...[0,1,2].map(i=>bra.pos[3*a+i]-bra.pos[3*b+i]))));
    assert.ok(gap()>.015,'An unfastened undersized band must leave an actual gap at its back.');
    for(let k=0;k<36;k++)bra.step(1/120,M,soft,map);
    assert.ok(gap()>.015 && bra.seamOpen,'The rear fastener must remain open around the larger body.');
    console.log('36D full torso in standard 32D clasp pattern: rear opening',Math.round(1000*gap()),'mm');
  }
}
for(const garment of ['sport','cotton-top']){
  const large=new Bra(wearer,body,wearer.garments[garment],CUPS.D,withBand(full,46,{pattern:true}));
  large.dress(M,soft);
  assert.equal(large.patternBand,46);
  assert.equal(large.bandFit,'loose');
  assert.ok(large.attached.includes(0) && large.attached.includes(1),garment+': a 46 band on a 36 torso must drape from its straps.');
}
assert.deepEqual(body.nat.p1,shapeBefore,'Changing garment band must keep the naked torso intact.');
