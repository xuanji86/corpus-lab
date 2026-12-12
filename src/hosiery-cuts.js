// Cut on the standard donor, once per garment. Bindings and face order then stay fixed across bodies and poses.
import { Triangle, Vector3 } from '../public/vendor/three-r170/three.module.min.js';
import { fitGarment, footFrame } from './human.js';

// skip: complete knitted courses removed from the top. rise: added height in metres.
export const HOSE_CUTS = {
  'hose-ankle':    { label:'短丝袜', skip:22, courses:1 },
  'hose-crew':     { label:'中筒袜', skip:18, courses:1 },
  'hose-knee':     { label:'及膝袜', skip:14, courses:2 },
  'hose-overknee': { label:'过膝袜', skip:7, courses:3 },
  'sheer-stockings': { label:'长筒袜' },
  'hose-extra':    { label:'超长筒袜', rise:.048 },
  'pantyhose-01':  { label:'透肤连裤袜', tights:true },
  'hose-low':      { label:'低腰连裤袜', tights:true, skip:3 },
  'hose-high':     { label:'高腰连裤袜', tights:true, rise:.058 },
  'hose-seamless': { label:'无缝连裤袜', tights:true, skip:1 },
  'hose-shape':    { label:'塑形连裤袜', tights:true, rise:.032 },
  'hose-thermal':  { label:'加厚连裤袜', tights:true, rise:.015 }
};

// Follow complete rings of quads from each top edge, for cutting a shorter garment and measuring its pressure.
export function topCourses(asset,steps) {
  const n=asset.n,edges=new Map(),key=(a,b)=>Math.min(a,b)*n+Math.max(a,b);
  asset.faces.forEach((face,f)=>face.forEach((a,j)=>{
    const b=face[(j+1)%face.length],k=key(a,b);if(!edges.has(k))edges.set(k,[]);edges.get(k).push([a,b,f]);
  }));
  const next=new Map([...edges.values()].filter(uses=>uses.length===1).map(([[a,b]])=>[a,b])),loops=[];
  while(next.size){
    const first=next.keys().next().value,ring=[];let v=first;
    do{ring.push(v);const b=next.get(v);if(b===undefined)throw Error('Open stocking hem: restore the donor cuff loop.');next.delete(v);v=b;}while(v!==first);
    if(asset.topRing && !asset.topRing.includes(first))continue;
    const used=new Set(),rows=[ring],topFaces=new Set();let row=ring;
    for(let step=0;step<steps;step++){
      const inward=[];
      for(let k=0;k<row.length;k++){
        const a=row[k],b=row[(k+1)%row.length],use=edges.get(key(a,b))?.find(([, ,f])=>!used.has(f));
        if(!use)throw Error('Missing stocking cuff course: check the donor lace boundary.');
        const f=asset.faces[use[2]],at=f.indexOf(a);if(f.length!==4)throw Error('Stocking cuff needs quad courses.');
        inward.push(f[(at+(f[(at+1)%4]===b?3:1))%4]);used.add(use[2]);if(step===0)topFaces.add(use[2]);
      }
      rows.push(inward);row=inward;
    }
    loops.push({rows,topFaces,used});
  }
  return loops;
}

// Higher hems must be bound to the skin at the new height. A constant translation would slide off a raised thigh.
function raisedBinding(H, p) {
  const tri = new Triangle(), q = new Vector3(), weights = new Vector3(), normal = new Vector3();
  let best = Infinity, binding;
  for (const face of H.legRig().faces) {
    const i = face[0];
    if (H.arm0[i] > .1 || Math.abs(H.base0[3*i+1] - p.y) > .10) continue;
    tri.a.fromArray(H.base0, 3*i);
    for (let t=1; t+1<face.length; t++) {
      const j = face[t], k = face[t+1];
      tri.b.fromArray(H.base0,3*j); tri.c.fromArray(H.base0,3*k);
      tri.closestPointToPoint(p,q);
      const d = q.distanceToSquared(p);
      if (d >= best || !tri.getBarycoord(q,weights)) continue;
      best = d;
      tri.getNormal(normal).multiplyScalar(.0015);
      binding = [i,j,k,...weights,...normal];
    }
  }
  if (!binding) throw Error('Cannot bind the raised hem to the torso or thigh. Check the standard rig.');
  return binding;
}

export function footCut(toe) {
  return toe === 'open' || toe === 'stirrup' ? toe : 'closed';
}

export function cutHosiery(H, id, toe) {
  const {label, tights, skip=0, rise=0, courses} = HOSE_CUTS[id];
  const baseId = tights ? 'pantyhose-01' : 'sheer-stockings', G = H.lowerGarments[baseId], foot = footCut(toe);
  if (id === baseId && foot === 'closed') return G;

  const P = fitGarment(G,H.base0), omitted = new Set(), top = [], raised = new Map();
  for (const {rows,used} of topCourses(G,rise ? 5 : skip)) {
    if (rise) {
      // The first two rows on the stockings are the two edges of a narrow folded hem.
      rows.forEach((ring,k) => {
        const height = rise * (1 - (tights ? k/5 : Math.max(0,k-1)/4));
        if (height) for (const v of ring) raised.set(v,raisedBinding(H,new Vector3(P[3*v],P[3*v+1]+height,P[3*v+2])));
      });
    } else for (const f of used) omitted.add(f);
    top.push(...rows[skip]);
  }
  // Signed distance to each opening. Intersect the actual edges, sharing the intersection
  // across adjacent cells while keeping separate UVs on the two sides of a texture seam.
  const clips=[];
  if (foot !== 'closed') {
    const frames = ['left','right'].map((side,i)=>footFrame(H.base3,H.floorY,H.landmarks[side+'Ankle'].position[1],i ? -1 : 1));
    const front=new Float32Array(G.n), heel=new Float32Array(G.n);
    for(let i=0;i<G.n;i++){
      const x=P[3*i], h=P[3*i+1]-H.floorY, z=P[3*i+2];
      const {axis,origin,length}=frames[+(x<0)], u=(x-origin[0])*axis[0]+(z-origin[1])*axis[1];
      front[i]=Math.max(h-.11,(foot==='open'?.70:.58)*length-u);
      heel[i]=u+1.32*h-.38*length;
    }
    clips.push(front);
    if (foot==='stirrup') clips.push(heel);
  }

  // Remove the vertices too. Drawing, picking, cloth springs and tear masks use this same cut.
  const bind=[], faces=[], uvs=[], ids=new Map();
  const vertex=(v,binding)=>{
    if (!ids.has(v)) {
      ids.set(v,ids.size);
      bind.push(...(binding ?? raised.get(v) ?? G.bind.subarray(9*v,9*v+9)));
    }
    return ids.get(v);
  };
  G.faces.forEach((face,i)=>{
    if (omitted.has(i)) return;
    const uv=G.uvs[i], clip=clips.find(d=>face.some(v=>d[v]<0));
    if (!clip) {faces.push(face.map(v=>vertex(v)));uvs.push(uv);return;}
    const f=[], tex=[];
    face.forEach((a,j)=>{
      const k=(j+1)%face.length,b=face[k];
      if (clip[a]>=0) { f.push(vertex(a)); tex.push(uv[j]); }
      if ((clip[a]<0)===(clip[b]<0)) return;
      const t=clip[a]/(clip[a]-clip[b]), key=G.n+Math.min(a,b)*G.n+Math.max(a,b);
      const point=new Vector3().fromArray(P,3*a).lerp(new Vector3().fromArray(P,3*b),t);
      // Preserve the exact cut in the standard pose and carry it with the nearer endpoint.
      const near=t<.5?a:b, binding=G.bind.slice(9*near,9*near+9);
      for(let c=0;c<3;c++) binding[6+c]+=point.getComponent(c)-P[3*near+c];
      f.push(vertex(key,binding));
      tex.push(uv[j].map((u,c)=>u+(uv[k][c]-u)*t));
    });
    if(f.length>=3){faces.push(f);uvs.push(tex);}
  });
  return {...G,id,label,baseId,cut:id===baseId ? null : id.slice(5),foot,courses,topRing:top.map(v=>ids.get(v)),
    bind:Float32Array.from(bind),n:ids.size,faces,uvs};
}
