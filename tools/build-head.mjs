// Optional dress-form head, from the same MakeHuman hm08 donor and UVs as body.json.
// node tools/build-head.mjs. This asset does not modify the torso or its simulation topology.
import { writeFileSync, renameSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { adult, profiles, rig, headSource } from './build-body.mjs';

const { faces, uvs, remap, cap } = headSource;
const ids = new Map(), mesh = { faces:[], uv:[], rim:[], styles:{} };
const quant = x => Math.round(x * 100000);
const vertex = i => { if (!ids.has(i)) ids.set(i,ids.size); return ids.get(i); };
faces.forEach((f,k) => {
  if (f.every(v=>remap.has(v))) return;
  mesh.faces.push(f.map(vertex));
  mesh.uv.push(uvs[k].map(t=>t.map(quant)));
});
const boundary = new Set();
for (const f of mesh.faces) f.forEach((i,k)=>{
  const j=f[(k+1)%f.length];
  if (!boundary.delete(j+':'+i)) boundary.add(i+':'+j);
});
for (const [i,j] of ids) if (remap.has(i)) mesh.rim.push([j,remap.get(i)]);
if (boundary.size!==cap.loop.length || mesh.rim.length!==cap.loop.length || mesh.rim.some(([,v])=>!cap.loop.includes(v)))
  throw Error('Head boundary does not match the neck. Rebuild it from the same hm08 crop as body.json.');
for (const [name,profile] of Object.entries(profiles)) {
  const p=adult(profile), neck=[0,1,2].map(c=>[...ids.keys()].reduce((s,i)=>s+(remap.has(i)?p[i][c]:0),0)/mesh.rim.length);
  const local = point=>point.map((x,c)=>quant(.1*(x-neck[c])));
  const xyz=[...ids.keys()].flatMap(i=>local(p[i]));
  const mark=bone=>local(rig.joint(p,bone+'____head'));
  mesh.styles[name]={xyz,eye:mark('eye.L'),lip:mark('levator05.L')};
  console.log(name,'height above neck (mm)',Math.max(...xyz.filter((_,i)=>i%3===1))*.01,mesh.styles[name].eye,mesh.styles[name].lip);
}
const dest=fileURLToPath(new URL('../public/head.json',import.meta.url)), tmp=dest+'.tmp-'+process.pid;
try { const json=JSON.stringify(mesh); writeFileSync(tmp,json); renameSync(tmp,dest);
  console.log(mesh.faces.length,'faces',ids.size,'vertices',mesh.rim.length,'neck anchors',json.length,'bytes'); }
finally { rmSync(tmp,{force:true}); }
