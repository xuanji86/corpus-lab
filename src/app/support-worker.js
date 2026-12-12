// Build the pose-independent skin weights used to rotate clothing pressure on
// a moving leg. The render thread keeps the live contact and solver state.
import { applyRows } from '../subdiv.js';
import { lowerRest } from '../human.js';
export function pressureWeights(levels, thighs) {
  return thighs.map(w => levels.reduce((a,s) => applyRows(s,a,new Float32Array(s.n),1),w));
}
if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  let levels,faces1,stance;
  self.onmessage=({data})=>{
    if (data.levels) {
      levels=data.levels;
      const corners=data.corners;
      faces1=Array.from({length:corners.length/4},(_,i)=>Array.from(corners.subarray(4*i,4*i+4)));
      const weights=pressureWeights(levels,data.thighs);
      self.postMessage({weights},weights.map(a=>a.buffer));
      return;
    }
    // Keep the stencils here. A completed drag needs both the new surface
    // and the offsets that take garments back to the standing cut.
    const {base0,D0}=data;
    const refine=(s,p)=>applyRows(s,p,new Float32Array(3*s.n));
    const base1=data.base1??refine(levels[0],base0);
    const transfer=[base1], result={};
    if (!data.shape) {
      const base2=refine(levels[1],base1), base3=refine(levels[2],base2);
      const D3=levels.reduce((p,s)=>refine(s,p),D0);
      Object.assign(result,{base0,base1,base2,base3,D0,D3});
      transfer.push(base0,base2,base3,D0,D3);
    }
    if (data.stance) stance=data.stance;
    const inputs=data.shape??(data.tissue && stance);
    if (inputs) {
      const tissue=result.tissue=lowerRest({...inputs,faces1,S1:levels[0],base0,base1},inputs.fields,inputs.near.slice());
      tissue.edges=Float64Array.from(tissue.edges);
      for (const s of [1,-1]) {
        tissue.tris[s]=Uint32Array.from(tissue.tris[s]);
        transfer.push(tissue.tris[s],tissue.span[s].tris,tissue.span[s].verts);
      }
      transfer.push(tissue.base,tissue.baseN,tissue.mob,tissue.side,tissue.muscle,tissue.across,tissue.edges);
    }
    self.postMessage(result,transfer.map(a=>a.buffer));
  };
}
