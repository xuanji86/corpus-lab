// The trim, physics and picker must agree on the actual garment boundary.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { prepareHuman, fitGarment, withLegs, applyBodyStyle } from '../src/human.js';
import { cutHosiery, HOSE_CUTS, topCourses } from '../src/hosiery-cuts.js';

const read = name => JSON.parse(readFileSync(new URL('../public/'+name, import.meta.url)));
const H = prepareHuman(read('body.json'));
const bodies = [H, ...['full','mature'].map(id=>applyBodyStyle(H,id,read('bodies/'+id+'.json'))),
  withLegs(H,{length:1,thigh:-1,calf:1}),withLegs(H,{length:-1,thigh:1,calf:-1})];
for (const B of bodies) {
  const heights = {};
  for (const [id,cut] of Object.entries(HOSE_CUTS)) {
    let count = Infinity;
    for (const [name,extra] of [['standard',0],['open',2],['stirrup',4]]) {
      const g=cutHosiery(H,id,name), P=fitGarment(g,B.base0), tag=[B.styleId,id,name].join(' ');
      assert.ok(P.every(Number.isFinite) && g.n<count,tag+': the cut must remove real vertices and keep valid bindings');
      count=g.n;
      const cuffs=topCourses(g,cut.tights?1:g.courses??4);
      assert.equal(cuffs.length,cut.tights?1:2,tag+': only the waistband or leg tops may exert cuff pressure');
      assert.equal(topCourses({...g,topRing:null},0).length,cuffs.length+extra,tag+': check foot openings and shared cut edges');
      assert.equal(new Set(g.faces.flat()).size,g.n,tag+': the cut left orphaned cloth vertices');
      const y=cuffs[0].rows[0].reduce((s,v)=>s+P[3*v+1],0)/cuffs[0].rows[0].length;
      if (!extra) heights[id]=y;
      else assert.equal(y,heights[id],tag+': foot style moved the upper hem');
    }
  }
  for (const group of [['hose-ankle','hose-crew','hose-knee','hose-overknee','sheer-stockings','hose-extra'],
    ['hose-low','hose-seamless','pantyhose-01','hose-thermal','hose-shape','hose-high']]) {
    for (let k=1;k<group.length;k++) assert.ok(heights[group[k]]>heights[group[k-1]]+.007,group[k]+': upper hems lost their height order on '+B.styleId);
  }
}
console.log('Hosiery cuts: '+Object.keys(HOSE_CUTS).length+' cuts × 3 foot shapes × '+bodies.length+' builds. Correct hems, open edges and bindings.');
