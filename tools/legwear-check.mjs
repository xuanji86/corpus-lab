// Attach measurements to the actual scene. Coverage uses opaque colour/depth
// IDs to distinguish real surface clipping from the stocking's intentional alpha.
export function setupLegwearProbe() {
  const l=window.__lab,T=l.THREE, layers=l.legwear;
  const cuffBaseline=new Map();
  const pick=id=>layers.get(id) ?? Array.from(layers.values()).find(g=>g.asset.category===id && g.mesh.visible) ?? Array.from(layers.values()).find(g=>g.asset.category===id);
  let skin;l.camera.parent.traverseVisible(o=>{if(o.geometry?.hasAttribute('aMask'))skin=o;});
  // The coverage masks compare garments with the skin they are worn on. The hands hang
  // beside the thighs and can sit a few millimetres in front of a cuff: leave the arms out.
  const H=l.humanData,rows=(S,input)=>{const out=new Float32Array(S.n);for(let i=0;i<S.n;i++){let s=0;for(let j=S.rowStart[i];j<S.rowStart[i+1];j++)s+=S.w[j]*input[S.col[j]];out[i]=s;}return out;};
  const arm3=rows(H.S3,rows(H.S2,H.arm1)),src=H.render.src,all=skin.geometry.index.array,kept=[];
  for(let i=0;i<all.length;i+=3)if(arm3[src[all[i]]]<.5&&arm3[src[all[i+1]]]<.5&&arm3[src[all[i+2]]]<.5)kept.push(all[i],all[i+1],all[i+2]);
  const wearer=new T.BufferGeometry();wearer.setAttribute('position',skin.geometry.attributes.position);wearer.setIndex(kept);
  let before,local,xsign,contactY;
  function bounds(layer) {
    const box=new T.Box3().setFromBufferAttribute(layer.mesh.geometry.attributes.position);
    return box;
  }
  window.wearProbe={
    target(id) {
      const g=pick(id),P=g.pos,b=bounds(g),size=b.getSize(new T.Vector3()),at=b.getCenter(new T.Vector3());
      at.x+=size.x*.24;at.y=g.hose?b.min.y+.60*size.y:b.max.y-.012;at.z=b.max.z;
      const v=new T.Vector3(),ids=Array.from({length:g.asset.n},(_,i)=>i).sort((a,b)=>v.fromArray(P,3*a).distanceToSquared(at)-v.fromArray(P,3*b).distanceToSquared(at));
      const r=document.querySelector('#scene').getBoundingClientRect();
      for(const i of ids) {
        v.fromArray(P,3*i);local=v.clone();g.mesh.localToWorld(v).project(l.camera);
        const x=Math.round(r.left+(v.x+1)*r.width/2),y=Math.round(r.top+(1-v.y)*r.height/2);
        if(document.elementFromPoint(x,y)!==document.querySelector('#scene') || l.pickAt(x,y)?.kind!=='legwear')continue;
        before=g.mesh.geometry.attributes.position.array.slice();xsign=Math.sign(local.x);contactY=local.y;
        return {x,y};
      }
      throw new Error('No visible pickable surface on '+id);
    },
    cuffTarget(id) {
      const g=pick(id), V=new T.Vector3(),r=document.querySelector('#scene').getBoundingClientRect();
      // the top edge: in the S-shaped stance the waistband slopes with the pelvis, so it is the top within 2 cm across
      const W=g.worn,top=i=>{if(!l.humanData.natural)return g.tops[0];let y=-Infinity;for(let j=0;j<g.asset.n;j++)if(Math.abs(W[3*j]-W[3*i])<.02&&W[3*j+2]*W[3*i+2]>0)y=Math.max(y,W[3*j+1]);return y;};
      const ids=Array.from({length:g.asset.n},(_,i)=>i).filter(i=>g.pos[3*i]>.015 && top(i)-g.worn[3*i+1]<(g.hose?.036:.025));
      ids.sort((a,b)=>(g.pos[3*b+2]-.5*Math.abs(g.pos[3*b]-.10))-(g.pos[3*a+2]-.5*Math.abs(g.pos[3*a]-.10)));
      for(const i of ids){
        V.fromArray(g.pos,3*i);g.mesh.localToWorld(V).project(l.camera);
        const x=Math.round(r.left+(1+V.x)*r.width/2),y=Math.round(r.top+(1-V.y)*r.height/2);
        if(document.elementFromPoint(x,y)===document.querySelector('#scene')&&l.pickAt(x,y)?.kind==='legwear'){
          cuffBaseline.set(g.asset.id,g.mesh.geometry.attributes.position.array.slice());
          return {x,y};
        }
      }
      throw new Error('Cannot pick the upper edge of '+id);
    },
    slipRead(id) {
      const g=pick(id),p=g.mesh.geometry.attributes.position.array,initial=cuffBaseline.get(g.asset.id);
      if(!initial||initial.length!==p.length)throw Error('Capture the worn cuff before measuring a pull.');
      let remote=0,foot=0,peak=0,down=0;
      // the other leg and the feet: in the S-shaped stance read on the natural one (Legwear.fineWornX, fineBelow)
      const sway=Boolean(l.humanData.natural);
      for(let i=0;i<g.src.length;i++){
        const o=3*i,lateral=initial[o],y=initial[o+1],vertical=y-p[o+1];
        const d=1000*Math.hypot(p[o]-lateral,vertical,p[o+2]-initial[o+2]);peak=Math.max(peak,d);
        if((sway?g.fineWornX[g.src[i]]:lateral)<0)remote=Math.max(remote,d);
        if(sway?g.fineBelow[g.src[i]]>.48:y<g.tops[0]-.48)foot=Math.max(foot,d);
        if((sway?g.fineWornX[g.src[i]]:lateral)>0 && (sway?g.fineBelow[g.src[i]]<.045:y>g.tops[0]-.045))down=Math.max(down,1000*vertical);
      }
      return {peak,remote,foot,down,active:g.active.length};
    },
    read(id) {
      const g=pick(id),P=g.mesh.geometry.attributes.position.array;
      let peak=0,far=0,otherLeg=0;
      for(let i=0;i<P.length;i+=3) {
        const d=Math.hypot(P[i]-before[i],P[i+1]-before[i+1],P[i+2]-before[i+2])*1000;
        peak=Math.max(peak,d);
        if(Math.abs(before[i+1]-contactY)>.18)far=Math.max(far,d);
        if(Math.sign(before[i])!==xsign)otherLeg=Math.max(otherLeg,d);
      }
      return {gripped:g.gripped,active:g.active.length,peak,far,otherLeg,strain:g.strainPeak,visible:g.mesh.visible};
    },
    mask(id,part,az) {
      const g=pick(id),dims=536,gl=l.renderer,b=bounds(g),size=b.getSize(new T.Vector3()),at=b.getCenter(new T.Vector3());
      if(g.hose)at.y=part==='cuff' ? g.tops[0]-(g.sections.get(0)?Math.max(...g.sections.get(0).slip):0)-.025 : b.min.y+size.y*(part==='foot'?.073:.57);
      g.mesh.localToWorld(at);
      const cam=new T.PerspectiveCamera(29,1,.015,5),distance=part==='foot'?.61:id==='briefs'?.91:.79;
      cam.position.set(at.x+Math.sin(az)*distance,at.y+(part==='foot'?.10:.035),at.z+Math.cos(az)*distance);cam.lookAt(at);cam.updateMatrixWorld();
      const s=new T.Scene(),rt=new T.WebGLRenderTarget(dims,dims);
      function mesh(original,id) {
        const m=new T.ShaderMaterial({uniforms:{id:{value:id}},side:T.FrontSide,
          vertexShader:'varying float z;void main(){vec4 v=modelViewMatrix*vec4(position,1.);z=-v.z;gl_Position=projectionMatrix*v;}',
          fragmentShader:'uniform float id;varying float z;void main(){float d=floor(clamp(z/4.,0.,1.)*65535.);gl_FragColor=vec4(id,floor(d/256.)/255.,mod(d,256.)/255.,1.);}'});
        const o=new T.Mesh(original.geometry,m);o.matrixAutoUpdate=false;o.matrix.copy(original.matrixWorld);s.add(o);return o;
      }
      const body=mesh({geometry:wearer,matrixWorld:skin.matrixWorld},.4),fabric=mesh(g.mesh,.8),buf=[],orig=gl.getRenderTarget(),clear=gl.getClearColor(new T.Color()),alpha=gl.getClearAlpha();
      try{
        gl.setClearColor(0,1);gl.setRenderTarget(rt);
        for(const visible of [false,true]){body.visible=visible;gl.clear();gl.render(s,cam);const data=new Uint8Array(4*dims*dims);gl.readRenderTargetPixels(rt,0,0,dims,dims,data);buf.push(data);}
      }finally{gl.setRenderTarget(orig);gl.setClearColor(clear,alpha);rt.dispose();body.material.dispose();fabric.material.dispose();}
      let count=0,total=0; const bad=new Set(); const [G,B]=buf;
      for(let y=2;y<dims-2;y++)for(let x=2;x<dims-2;x++){
        const i=4*(y*dims+x);if(G[i]!==204)continue;total++;
        if(B[i]!==102||![i-8,i+8,i-8*dims,i+8*dims].every(j=>G[j]===204))continue;
        const separation=((G[i+1]-B[i+1])*256+G[i+2]-B[i+2])*4/65535;
        if(separation>0 && separation<.018){count++;bad.add(y*dims+x);}
      }
      let largest=0;
      while(bad.size){const q=[bad.values().next().value];bad.delete(q[0]);for(let i=0;i<q.length;i++)for(const d of [-1,1,-dims,dims])if(bad.delete(q[i]+d))q.push(q[i]+d);largest=Math.max(largest,q.length);}
      return {total,count,largest};
    }
  };
}
