import {applyRows} from '../src/subdiv.js';

// Runs in the drawn scene. Weld coincident render vertices only for this edge
// audit, so UV islands do not appear as physical cuts in the finished textile.
export function measureGarmentShell() {
  const l=window.__lab,S=l.camera.parent,T=l.THREE;
  const [outer,lining,rim]=['Garment outer fabric','Garment lining','Folded edge binding'].map(name=>S.getObjectByName(name));
  if(![outer,lining,rim].every(m=>m?.visible && m.material.side===T.FrontSide)) throw new Error('Face fabric, lining and folded hem must be independent outward-facing geometry.');
  const p=T.Vector3, a=new p(), b=new p(), n=new p();
  const top=outer.geometry.attributes,back=lining.geometry.attributes;
  const distance=[]; let wrongSide=0, badNormal=0;
  const draw=outer.geometry.drawRange;
  const used=new Set(outer.geometry.index.array.subarray(draw.start,draw.start+Math.min(draw.count,outer.geometry.index.count)));
  for(const i of used){
    a.fromBufferAttribute(top.position,i).sub(b.fromBufferAttribute(back.position,i)); n.fromBufferAttribute(top.normal,i);
    distance.push(1000*a.length());
    if(a.dot(n)<-.00002)wrongSide++;
    if(n.dot(b.fromBufferAttribute(back.normal,i))>.05)badNormal++;
  }
  distance.sort((a,b)=>a-b);
  const vertices=new Map(),flux=new Map(), triangles=[];let floor=Infinity;
  for(const mesh of [outer,lining,rim]){
    const g=mesh.geometry, pos=g.attributes.position, ids=[];
    for(let i=0;i<pos.count;i++){
      a.fromBufferAttribute(pos,i).applyMatrix4(mesh.matrixWorld);
      const key=[a.x,a.y,a.z].map(x=>Math.round(x*1e7)).join(',');
      if(!vertices.has(key))vertices.set(key,vertices.size);
      ids.push(vertices.get(key));
    }
    const start=g.drawRange.start,end=Math.min(g.index.count,start+g.drawRange.count);
    triangles.push((end-start)/3);
    for(let i=start;i<end;i+=3)for(let k=0;k<3;k++){
      const r=g.index.array[i+k], u=ids[r], v=ids[g.index.array[i+(k+1)%3]];
      floor=Math.min(floor,pos.getY(r)); if(u===v)continue;
      const key=Math.min(u,v)*1000000+Math.max(u,v), balance=(flux.get(key)||0)+(u<v?1:-1);
      if(balance)flux.set(key,balance);else flux.delete(key);
    }
  }
  return { state:l.bra.state,id:l.bra.G.id,profile:l.bra.G.profile,closure:l.bra.G.closure,open:l.bra.seamOpen,
    front:triangles[0],inside:triangles[1],hem:triangles[2],unclosed:flux.size,floor,
    min:distance[0],median:distance[distance.length>>1],max:distance.at(-1),wrongSide,badNormal,
    outerColor:outer.material.color.getHex(),liningColor:lining.material.color.getHex() };
}

// The apex can cross the interior of a large face even when all cloth vertices clear the body.
export function measureCoveredCups() {
  const l=window.__lab, T=l.THREE, gl=l.renderer.getContext(), w=gl.drawingBufferWidth, h=gl.drawingBufferHeight;
  const scene=l.camera.parent, fabric=['Garment outer fabric','Garment lining','Folded edge binding'].map(n=>scene.getObjectByName(n));
  let skin; scene.traverse(m=>{if(m.material?.userData.uniforms?.uTint)skin=m;});
  const meshes=[skin,...fabric], saved=meshes.map(m=>m.material);
  const red=new T.MeshBasicMaterial({color:0xff0000}), green=new T.MeshBasicMaterial({color:0x00ff00});
  const ao=l.gtao.enabled, visible=skin.visible;
  function frame() {
    l.tick(0);const data=new Uint8Array(w*h*4);
    gl.readPixels(0,0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,data);return data;
  }
  try {
    l.gtao.enabled=false;skin.material=red;for(const m of fabric)m.material=green;
    skin.visible=false;const cloth=frame();skin.visible=true;const combined=frame();
    return [-1,1].map(side=>{
      const p=new T.Vector3().fromArray(l.soft.pos,3*l.soft.g.tip[side]).project(l.camera);
      const cx=Math.round((p.x+1)*w*.5), cy=Math.round((p.y+1)*h*.5);
      let expected=0,exposed=0;
      for(let y=cy-35;y<=cy+35;y++)for(let x=cx-35;x<=cx+35;x++) {
        const i=4*(y*w+x);
        // Exposed: skin wholly covers the pixel. The output pass tone maps these flat colours too: a pixel skin
        // covers in three of its four samples leads by red about 70 (68 at exposure .97, 72 at .82), a whole one by 238.
        if(cloth[i+1]-cloth[i]>70){expected++;if(combined[i]-combined[i+1]>150)exposed++;}
      }
      return {expected,exposed};
    });
  } finally {
    meshes.forEach((m,i)=>{m.material=saved[i]});skin.visible=visible;l.gtao.enabled=ao;red.dispose();green.dispose();
  }
}

// Read the visible lower pole directly below the central underband. Work in
// model-space millimetres so changing the user's viewport cannot hide a leak.
export function measureVisibleUnderband() {
  const lab=window.__lab,T=lab.THREE,H=lab.humanData,scene=lab.camera.parent;
  let skin;scene.traverseVisible(m=>{if(m.geometry?.hasAttribute('aMask'))skin=m;});
  const refine=(P,n)=>applyRows(H.S3,applyRows(H.S2,P,new Float32Array(n*H.n2),n),new Float32Array(n*H.n3),n);
  const wall=refine(lab.soft.g.base,3),mobile=refine(H.mob1,1),pos=skin.geometry.attributes.position;
  const tissue=Float32Array.from(H.render.src,(v,r)=>mobile[v]>.60 && pos.getZ(r)-wall[3*v+2]>.020 ? 1 : 0);
  const g=new T.BufferGeometry();
  g.setAttribute('position',pos.clone());g.setIndex(skin.geometry.index.clone());
  g.setAttribute('mobileTissue',new T.BufferAttribute(tissue,1));
  const material=new T.ShaderMaterial({
    vertexShader:'attribute float mobileTissue;varying float tissue;void main(){tissue=mobileTissue;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
    fragmentShader:'varying float tissue;void main(){gl_FragColor=vec4(tissue>.5?.5:.25,0.,0.,1.);}'});
  const pass=new T.Scene(),body=new T.Mesh(g,material);body.matrixAutoUpdate=false;body.matrix.copy(skin.matrixWorld);pass.add(body);
  const dye=new T.ShaderMaterial({
    vertexShader:'void main(){gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
    fragmentShader:'void main(){gl_FragColor=vec4(1.,0.,0.,1.);}'});
  for(const name of ['Garment outer fabric','Garment lining','Folded edge binding']){
    const original=scene.getObjectByName(name),panel=new T.Mesh(original.geometry,dye);
    panel.matrixAutoUpdate=false;panel.matrix.copy(original.matrixWorld);pass.add(panel);
  }
  const w=920,h=760,pitch=.0005,rt=new T.WebGLRenderTarget(w,h),pixels=new Uint8Array(4*w*h);
  const camera=new T.OrthographicCamera(-w*pitch/2,w*pitch/2,h*pitch/2,-h*pitch/2,.1,4);
  camera.position.set(0,.2,1.4).applyMatrix4(skin.matrixWorld);
  camera.lookAt(new T.Vector3(0,.2,0).applyMatrix4(skin.matrixWorld));camera.updateMatrixWorld();
  const gl=lab.renderer,saved=gl.getRenderTarget(),color=gl.getClearColor(new T.Color()),alpha=gl.getClearAlpha();
  try{
    gl.setRenderTarget(rt);gl.setClearColor(0,1);gl.clear();gl.render(pass,camera);gl.readRenderTargetPixels(rt,0,0,w,h,pixels);
  }finally{gl.setRenderTarget(saved);gl.setClearColor(color,alpha);rt.dispose();g.dispose();material.dispose();dye.dispose();}
  return [-1,1].map(side=>[.065,.075,.085,.095,.105,.115].map(column=>{
    const x=Math.floor(w/2+side*column/pitch),red=y=>pixels[4*(y*w+x)];let hem=0;
    while(hem<h && red(hem)!==255)hem++;
    if(hem===h)throw Error('No rendered front underband at x='+side*column+' m.');
    let count=0,other=0;
    for(let y=hem-1;y>=0 && other<3;y--){
      if(red(y)===128){count=hem-y;other=0;}else other++;
    }
    return 1000*count*pitch;
  }));
}
