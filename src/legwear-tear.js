// Open the donor's two real side seams from waistband to leg opening. Cut in
// the cage (not just in its draw buffer) so that no shear spring spans a slit.
// src: the donor vertex of each vertex of the cut pattern (a seam's twins repeat theirs).
export function splitBriefSeams(G,fit) {
  const n=G.n, edges=new Map(), incident=Array.from({length:n},()=>[]);
  const adjacent=Array.from({length:n},()=>[]);
  const key=(a,b)=>Math.min(a,b)*n+Math.max(a,b);
  G.faces.forEach((f,fi)=>f.forEach((a,j)=>{
    const b=f[(j+1)%f.length],id=key(a,b);incident[a].push(fi);
    if(!edges.has(id)){
      const length=Math.hypot(fit[3*a]-fit[3*b],fit[3*a+1]-fit[3*b+1],fit[3*a+2]-fit[3*b+2]);
      edges.set(id,[]);adjacent[a].push([b,length]);adjacent[b].push([a,length]);
    }
    edges.get(id).push([a,b,fi]);
  }));
  const border=new Map([...edges.values()].filter(e=>e.length===1).map(e=>[e[0][0],e[0][1]])),rings=[];
  while(border.size){
    const start=border.keys().next().value,loop=[];let i=start;
    do{loop.push(i);const next=border.get(i);border.delete(i);if(next===undefined)throw new Error('Briefs require continuous donor hem loops.');i=next;}while(i!==start);
    rings.push(loop);
  }
  if(rings.length!==3)return splitPanelSeams(G,fit,edges,incident,adjacent);
  const mean=(loop,axis)=>loop.reduce((s,i)=>s+fit[3*i+axis],0)/loop.length;
  rings.sort((a,b)=>mean(b,1)-mean(a,1));
  const hemVertices=new Set(rings.flat());
  const waist=rings.shift(), faces=G.faces.map(f=>f.slice()), src=Array.from({length:n},(_,i)=>i), bind=Array.from(G.bind), seams=[];
  for(const side of [-1,1]){
    const leg=rings.find(r=>Math.sign(mean(r,0))===side);
    const outer=loop=>loop.reduce((a,b)=>side*fit[3*a]>side*fit[3*b]?a:b);
    const first=outer(waist),last=outer(leg),z=.5*(fit[3*first+2]+fit[3*last+2]);
    const distance=new Float64Array(n).fill(Infinity),prior=new Int32Array(n).fill(-1),todo=[[first,0]];
    distance[first]=0;
    while(todo.length){
      todo.sort((a,b)=>b[1]-a[1]);const [v,d]=todo.pop();if(d>distance[v])continue;if(v===last)break;
      for(const [u,len] of adjacent[v]){
        // A cut may meet a finished hem only at its two endpoints. Following a
        // waistband edge first leaves one uncut fan instead of two free panels.
        if((u!==last && hemVertices.has(u)) || edges.get(key(u,v)).length!==2)continue;
        const next=d+len*(1+35*Math.abs(fit[3*u+2]-z));
        if(next<distance[u]){distance[u]=next;prior[u]=v;todo.push([u,next]);}
      }
    }
    if(prior[last]<0)throw new Error('Cannot trace side seam between the two finished hems.');
    const path=[];for(let v=last;v!==-1;v=prior[v])path.unshift(v);
    const cuts=new Set(path.slice(1).map((v,i)=>key(path[i],v))),pairs=[];
    for(const v of path){
      const remaining=new Set(incident[v]),fans=[];
      while(remaining.size){
        const fan=[remaining.values().next().value];remaining.delete(fan[0]);
        for(let i=0;i<fan.length;i++) {
          const f=G.faces[fan[i]],j=f.indexOf(v);
          for(const u of [f[(j+1)%f.length],f[(j+f.length-1)%f.length]]){
            if(cuts.has(key(u,v)))continue;
            for(const [,,other] of edges.get(key(u,v)))if(remaining.delete(other))fan.push(other);
          }
        }
        fans.push(fan);
      }
      if(fans.length!==2)throw new Error('A side seam must separate its incident panels into two fans.');
      const front=fan=>fan.reduce((s,fi)=>s+mean(G.faces[fi],2),0)/fan.length;
      const back=front(fans[0])<front(fans[1])?fans[0]:fans[1],twin=src.length;
      src.push(v);bind.push(...G.bind.subarray(9*v,9*v+9));
      for(const fi of back)faces[fi][faces[fi].indexOf(v)]=twin;
      pairs.push([v,twin]);
    }
    seams.push({side,pairs,segments:pairs.slice(1).map((_,i)=>[i,i+1])});
  }
  const asset={...G,n:src.length,bind:Float32Array.from(bind),faces};
  const rest=new Float32Array(3*src.length);
  src.forEach((v,i)=>rest.set(fit.subarray(3*v,3*v+3),3*i));
  return {asset,rest,seams,src:Uint32Array.from(src)};
}

// Layered lace has several separately modelled bands, front/back leaves and
// bows. The side plane crosses every relevant layer at the hip; the stitch
// graph joins touching accessories to their own sheet, including after a cut.
function splitPanelSeams(G,fit,edges,incident,adjacent) {
  const n=G.n,faces=G.faces.map(f=>f.slice()),src=Array.from({length:n},(_,i)=>i),bind=Array.from(G.bind);
  const comp=new Int32Array(n).fill(-1);let count=0;
  for(let v=0;v<n;v++)if(comp[v]<0){
    const q=[v];comp[v]=count;for(let j=0;j<q.length;j++)for(const [k] of adjacent[q[j]])if(comp[k]<0){comp[k]=count;q.push(k);}count++;
  }
  const sewn=new Map();
  for(let a=0;a<n;a++)for(let b=a+1;b<n;b++)if(comp[a]!==comp[b]){
    const dx=fit[3*a]-fit[3*b],dy=fit[3*a+1]-fit[3*b+1],dz=fit[3*a+2]-fit[3*b+2],d=dx*dx+dy*dy+dz*dz;
    if(d>.008**2)continue;
    for(const [u,v] of [[a,b],[b,a]]){const key=u*count+comp[v],prev=sewn.get(key);if(!prev||prev.d>d)sewn.set(key,{u,v,d});}
  }
  const seams=[],split=new Map();
  for(const side of [-1,1]){
    const outer=Math.max(...src.slice(0,n).map(i=>side*fit[3*i]));
    const far=src.slice(0,n).filter(i=>side*fit[3*i]>outer-.007);
    const plane=far.reduce((s,i)=>s+fit[3*i+2],0)/far.length;
    const front=G.faces.map(f=>f.reduce((s,v)=>s+fit[3*v+2],0)/f.length>=plane);
    const px=new Map(),pairs=[];
    for(let v=0;v<n;v++)if(side*fit[3*v]>outer*.52 && incident[v].some(i=>front[i]) && incident[v].some(i=>!front[i])){
      const twin=src.length;src.push(v);bind.push(...G.bind.subarray(9*v,9*v+9));
      for(const i of incident[v])if(!front[i])faces[i][faces[i].indexOf(v)]=twin;
      px.set(v,pairs.length);pairs.push([v,twin]);split.set(v,{twin,plane});
    }
    const segments=[];
    for(const e of edges.values())if(e.length===2 && front[e[0][2]]!==front[e[1][2]]){
      const [a,b]=e[0];if(px.has(a)&&px.has(b))segments.push([px.get(a),px.get(b)]);
    }
    if(!segments.length)throw new Error('No physical side seam on '+G.id);
    seams.push({side,pairs,segments});
  }
  const stitches=[],seen=new Set();
  const add=(a,b)=>{const key=Math.min(a,b)*src.length+Math.max(a,b);if(!seen.has(key)&&a!==b){seen.add(key);stitches.push([a,b]);}};
  for(const [a,b] of [...(G.stitchPairs??[]),...Array.from(sewn.values(),p=>[p.u,p.v])]){
    const aa=split.get(a),bb=split.get(b);
    if(aa&&bb){add(a,b);add(aa.twin,bb.twin);}else add(aa&&fit[3*b+2]<aa.plane?aa.twin:a,bb&&fit[3*a+2]<bb.plane?bb.twin:b);
  }
  const rest=new Float32Array(3*src.length);src.forEach((v,i)=>rest.set(fit.subarray(3*v,3*v+3),3*i));
  return {asset:{...G,n:src.length,faces,bind:Float32Array.from(bind),stitchPairs:stitches},rest,seams,src:Uint32Array.from(src)};
}

// Refined boundary samples have a counterpart along the other panel while it
// is stitched. Match the full seam, including its smoothed endpoints.
export function refinedSeams(seams,faces,S,n) {
  const edgePoints=new Map();let child=0;
  for(const f of faces)for(let i=0;i<f.length;i++){
    const a=f[i],b=f[(i+1)%f.length],key=Math.min(a,b)*n+Math.max(a,b);
    edgePoints.set(key,S.faces[child++][1]);
  }
  const middle=(a,b)=>edgePoints.get(Math.min(a,b)*n+Math.max(a,b));
  return seams.map(({side,pairs,segments})=>{
    const out=pairs.slice(),children=[];
    for(const [i,j] of segments){
      const v=out.length;out.push([middle(pairs[i][0],pairs[j][0]),middle(pairs[i][1],pairs[j][1])]);children.push([i,v],[v,j]);
    }
    return {side,pairs:out,segments:children};
  });
}
