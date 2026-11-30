// Weld the changed pelvic faces of the hm08 proxy onto the existing body. Keep
// the original (now internal) binding points for underwear authored on hm08.
import fs from 'node:fs';
import path from 'node:path';

export function graftPelvis(dir, neutral, remap, points, faces, uvs, rest=neutral) {
  const stem='adult_female_genitalia_remapped';
  const data=fs.readFileSync(path.join(dir,stem+'.proxy'),'utf8');
  if (!/^basemesh hm08$/m.test(data)) throw Error('Pelvic proxy requires the hm08 binding table');
  const axes=['x','y','z'].map(axis=>data.match(new RegExp('^'+axis+'_scale (.+)$','m'))[1].trim().split(/\s+/).map(Number));
  const rows=data.split(/^verts 0\s*$/m)[1].trim().split(/\r?\n/).filter(l=>/^\s*\d/.test(l)).map(l=>l.trim().split(/\s+/).map(Number));
  const vertices=[],tex=[],patch=[],added=[],proxyToPacked=new Map();
  const key=f=>f.slice().sort((a,b)=>a-b).join(',');
  const matched=new Set(), old=new Map();
  // The donor also replaces topology inside the mouth. Only select the pelvis.
  const pelvic=p=>Math.abs(p[0])<1 && p[1]>-1.6 && p[1]<.65;
  const baseToPacked=new Set(remap.values());
  faces.forEach((f,i)=>{if(f.every(v=>baseToPacked.has(v)&&pelvic(points[v])))old.set(key(f),i);});
  const packedIndex=v=>{
    if(rows[v].length===1) return remap.get(rows[v][0]);
    if (!proxyToPacked.has(v)) {
      const row=rows[v];
      if(row.length!==9 || row.some(x=>!Number.isFinite(x)) || row.slice(0,3).some(i=>!Number.isInteger(i)||!neutral[i]) || Math.abs(row[3]+row[4]+row[5]-1)>.0001)
        throw Error('Invalid pelvic binding for vertex '+v);
      proxyToPacked.set(v,points.length+added.length); added.push(row);
    }
    return proxyToPacked.get(v);
  };
  for(const line of fs.readFileSync(path.join(dir,stem+'.obj'),'utf8').split(/\r?\n/)){
    const [op,...items]=line.trim().split(/\s+/);
    if(op==='v') vertices.push(items.map(Number));
    if(op==='vt') tex.push(items.map(Number));
    if(op!=='f')continue;
    const corners=items.map(s=>s.split('/').map(n=>Number(n)-1));
    const src=corners.map(([v])=>v);
    if(src.every(v=>rows[v].length===1)) {
      const f=src.map(v=>remap.get(rows[v][0]));
      if(f.includes(undefined))continue;
      const i=old.get(key(f));
      if(i!==undefined) {
        matched.add(i);
        const uv=corners.map(([,t])=>tex[t]);
        uvs[i]=faces[i].map(v=>uv[f.indexOf(v)]);
      }
    } else if(src.every(v=>pelvic(vertices[v]))) {
      const f=src.map(packedIndex), uv=corners.map(([,t])=>tex[t]);
      if(f.includes(undefined) || !uv.every(t=>t?.every(Number.isFinite)))throw Error('Pelvis contains an unbound face or UV');
      patch.push({f,uv});
    }
  }
  const removed=new Set([...old.values()].filter(i=>!matched.has(i)));
  if(patch.length!==310 || removed.size!==46 || added.length!==294 || rows.length!==vertices.length)
    throw Error('Unexpected pelvic topology: verify the source mesh, binding table and weld boundary');
  const removedPoints=new Set([...removed].flatMap(i=>faces[i]));
  const keptFaces=faces.filter((_,i)=>!removed.has(i)), keptUV=uvs.filter((_,i)=>!removed.has(i));
  const start=points.length;
  // The source already has a closed posterior dimple. Split its four central
  // quads into a continuous external rim; the centre stays sealed in every pose.
  const centre=proxyToPacked.get(4372);
  const posterior={center:centre,front:proxyToPacked.get(4367),back:proxyToPacked.get(4296),
    left:proxyToPacked.get(4197),right:proxyToPacked.get(4365),rim:[],inner:[]};
  const star=patch.filter(p=>p.f.includes(centre)), edges=new Map(), coords=new Map();
  if (star.length!==4 || star.some(p=>p.f.length!==4)) throw Error('The donor posterior centre changed: check the four incident quads');
  for(const {f,uv} of star) for(let k=0;k<4;k++) {
    const a=f[k],b=f[(k+1)%4];coords.set(a,uv[k]);
    if(!edges.delete(b+'>'+a))edges.set(a+'>'+b,[a,b]);
  }
  if(edges.size!==8)throw Error('The closed external rim needs an eight-edge weld');
  const boundary=new Map(edges.values()), loop=[];
  let v=boundary.keys().next().value;
  for(let k=0;k<8;k++){loop.push(v);v=boundary.get(v);}
  if(v!==loop[0] || new Set(loop).size!==8)throw Error('Unclosed posterior rim boundary');
  const rings=[.76,.36],uvAt=(v,r)=>coords.get(v).map((x,k)=>r*x+(1-r)*coords.get(centre)[k]);
  const ringIndices=rings.map((_,k)=>loop.map((v,i)=>start+added.length+8*k+i));
  [posterior.rim,posterior.inner]=ringIndices;
  const replacement=patch.filter(p=>!p.f.includes(centre));
  for(let k=0;k<rings.length;k++)for(let i=0;i<8;i++) {
    const j=(i+1)%8,outer=k?ringIndices[k-1]:loop,inner=ringIndices[k],at=k?rings[k-1]:1;
    replacement.push({f:[outer[i],outer[j],inner[j],inner[i]],uv:[uvAt(loop[i],at),uvAt(loop[j],at),uvAt(loop[j],rings[k]),uvAt(loop[i],rings[k])]});
  }
  for(const {f} of star) replacement.push({f:f.map(v=>v===centre?v:posterior.inner[loop.indexOf(v)]),
    uv:f.map(v=>v===centre?coords.get(v):uvAt(v,rings[1]))});
  // source: the posed donor points; rest: the same body unposed, which sets the offset scale
  function pose(pos,source,rest=source) {
    const scale=axes.map(([a,b,ref],k)=>Math.abs(rest[a][k]-rest[b][k])/ref);
    added.forEach(([a,b,c,wa,wb,wc,...off],i)=>{
      pos[start+i]=off.map((d,k)=>wa*source[a][k]+wb*source[b][k]+wc*source[c][k]+d*scale[k]);
    });
    const origin=pos[centre], A=pos[posterior.front], B=pos[posterior.back],
      L=pos[posterior.left],R=pos[posterior.right], x=L.map((a,i)=>a-R[i]), t=A.map((a,i)=>a-B[i]);
    const n=[x[1]*t[2]-x[2]*t[1],x[2]*t[0]-x[0]*t[2],x[0]*t[1]-x[1]*t[0]],length=Math.hypot(...n);
    const span=Math.hypot(...x);
    for(let i=start;i<start+added.length;i++) {
      if(i===centre)continue;
      const v=pos[i],offset=v.map((a,k)=>a-origin[k]), lateral=offset.reduce((v,d,k)=>v+d*x[k]/span,0);
      const radius2=offset.reduce((n,d)=>n+d*d,0), broaden=.40*lateral*Math.exp(-radius2/.017);
      for(let k=0;k<3;k++)v[k]+=broaden*x[k]/span;
    }
    for(let i=0;i<8;i++) {
      const delta=pos[loop[i]].map((a,k)=>a-origin[k]),height=delta.reduce((v,d,k)=>v+d*n[k]/length,0);
      for (let ring=0;ring<rings.length;ring++) {
        const ridge=(ring ? .003 : .016)*(1+.11*Math.cos(i*2.4));
        pos[ringIndices[ring][i]]=delta.map((d,k)=>origin[k]+rings[ring]*(d-height*n[k]/length)+ridge*n[k]/length);
      }
    }
  }
  pose(points,neutral,rest);
  const region=[...new Set(replacement.flatMap(p=>p.f))];
  for(const f of keptFaces)for(const v of f)removedPoints.delete(v);
  // Bindings keep the old point for fitting. Contact walks must start on a
  // connected face of the replacement surface.
  const seeds=[...removedPoints].map(i=>{
    const dist=v=>points[i].reduce((s,x,k)=>s+(x-points[v][k])**2,0);
    return [i,region.reduce((best,v)=>dist(v)<dist(best)?v:best)];
  });
  return {faces:keptFaces.concat(replacement.map(p=>p.f)), uvs:keptUV.concat(replacement.map(p=>p.uv)), pose,start,seeds,posterior};
}
