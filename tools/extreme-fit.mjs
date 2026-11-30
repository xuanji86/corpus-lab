// Evaluate the actual worn geometry, including the bridge and bottom seam, from
// the front and both oblique angles. ID and eye depth are read from the GPU.
export async function measureExtremeFit() {
  const lab=window.__lab,T=lab.THREE,H=lab.humanData,b=lab.bra;
  const {fitGarment}=await import(new URL('src/human.js',document.baseURI));
  const reference=fitGarment(b.G,H.base0), P=b.fitS, ratios=[];
  for(let e=0;e<b.bendStart;e++){
    if(b.es[e]!==1)continue;
    const a=3*b.ea[e],v=3*b.eb[e],L=Math.hypot(reference[a]-reference[v],reference[a+1]-reference[v+1],reference[a+2]-reference[v+2]);
    if(L<.001||L>.005)continue;
    ratios.push(Math.hypot(P[a]-P[v],P[a+1]-P[v+1],P[a+2]-P[v+2])/L);
  }
  const scene=lab.camera.parent,gl=lab.renderer, pass=new T.Scene(),w=640,h=462,rt=new T.WebGLRenderTarget(w,h);
  let skin;scene.traverseVisible(mesh=>{if(mesh.geometry?.hasAttribute('aMask'))skin=mesh;});
  const cloth=['Garment outer fabric','Garment lining','Folded edge binding'].map(n=>scene.getObjectByName(n));
  const bodies=[skin,...cloth].map((m,i)=>{
    const material=new T.ShaderMaterial({uniforms:{id:{value:[48,200,144,100][i]/255},textile:{value:i!==0}},side:T.FrontSide,
      vertexShader:'varying vec3 world; varying float eye; void main(){world=(modelMatrix*vec4(position,1.)).xyz; vec4 p=viewMatrix*vec4(world,1.);eye=-p.z;gl_Position=projectionMatrix*p;}',
      fragmentShader:'uniform float id; uniform bool textile; varying vec3 world; varying float eye; void main(){if(textile && (world.z<.065 || world.y<.055 || world.y>.40))discard; float d=floor(65535.*clamp(eye/3.,0.,1.));gl_FragColor=vec4(id,floor(d/256.)/255.,mod(d,256.)/255.,1.);}'});
    const mesh=new T.Mesh(m.geometry,material);mesh.matrixAutoUpdate=false;mesh.matrix.copy(m.matrixWorld);pass.add(mesh);return mesh;
  });
  const camera=new T.PerspectiveCamera(30,w/h,.03,4),result=[];
  const old=gl.getRenderTarget(),color=gl.getClearColor(new T.Color()),alpha=gl.getClearAlpha();
  function render(body,lining) {
    bodies[0].visible=body;bodies[2].visible=lining;
    const buf=new Uint8Array(w*h*4);
    gl.clear();gl.render(pass,camera);gl.readRenderTargetPixels(rt,0,0,w,h,buf);return buf;
  }
  function largest(set) {
    let peak=0;
    while(set.size){const q=[set.values().next().value];set.delete(q[0]);for(let i=0;i<q.length;i++)for(const d of [1,-1,w,-w])if(set.delete(q[i]+d))q.push(q[i]+d);peak=Math.max(peak,q.length);}
    return peak;
  }
  try {
    gl.setRenderTarget(rt);gl.setClearColor(0,1);
    for(const yaw of [0,.45,-.45]){
      camera.position.set(Math.sin(yaw)*.79,.173,.141+Math.cos(yaw)*.79);
      camera.lookAt(0,.203,.141);camera.updateMatrixWorld();
      const outer=render(false,false),cloth=render(false,true),dressed=render(true,true);
      const skinPixels=new Set(),liningPixels=new Set();let fabric=0;
      const delta=(a,b,i)=>((a[i+1]-b[i+1])*256+a[i+2]-b[i+2])*3/65535;
      for(let y=2;y<h-2;y++)for(let x=2;x<w-2;x++){
        const q=y*w+x,i=4*q;if(cloth[i]<90)continue;fabric++;
        if(![i-8,i+8,i-8*w,i+8*w].every(j=>cloth[j]>=90))continue;
        const gap=delta(cloth,dressed,i);if(dressed[i]===48 && gap>=0 && gap<.035)skinPixels.add(q);
        if(cloth[i]===144&&outer[i]===200&&dressed[i]===144&&delta(outer,cloth,i)<.020)liningPixels.add(q);
      }
      result.push({yaw,fabric,skin:skinPixels.size,skinPatch:largest(skinPixels),lining:liningPixels.size,liningPatch:largest(liningPixels)});
    }
  }finally{gl.setRenderTarget(old);gl.setClearColor(color,alpha);rt.dispose();for(const m of bodies)m.material.dispose();}
  ratios.sort((a,b)=>a-b);
  return {style:H.styleId,shape:lab.params.shape,size:lab.params.size,support:b.state,shortEdgeP99:ratios[Math.floor(.99*ratios.length)],shortEdgeMax:ratios.at(-1),views:result};
}
