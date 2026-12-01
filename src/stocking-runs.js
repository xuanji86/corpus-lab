// A broken loop releases a run along its wale. The opening removes real triangles;
// the still connected wales and occasional transverse strands shade at yarn scale.
// Each run has its own frame at the break: t across the wales, s along them (the run), and the depth k = t x s.
// On the leg the run is vertical and t horizontal; where the knit lies flat (the sole, the top of the foot) the
// wale is the pattern's own v direction.
import {BufferAttribute,DataTexture,FloatType,RGBAFormat,Vector3,Triangle} from '../public/vendor/three-r170/three.module.min.js';

const phaseX=(r,y)=>r.rx*Math.exp(-.45*Math.abs(y/r.ry))*(.085*Math.sin(2.3*y/r.ry+r.seed)+.045*Math.sin(5.7*y/r.ry));
function radius(r,x,y) {
  const a=Math.atan2(y/r.ry,x/r.rx);
  return Math.hypot(x/r.rx,y/r.ry)/(1+.048*Math.sin(3*a+r.seed)+.036*Math.sin(7*a-1.3*r.seed)+.018*Math.sin(13*a+r.seed));
}
const offset=new Vector3();
function coords(r,p) {
  const d=offset.subVectors(p,r.c),y=d.dot(r.s);
  if(p.x*r.c.x<=0 || Math.abs(d.dot(r.k))>.047)return null;
  return [d.dot(r.t)-phaseX(r,y),y];
}
const UP=new Vector3(0,1,0);
// The run's frame at point c of the knit at rest, n the skin normal there.
function runFrame(layer,c,n) {
  let s=UP.clone();
  if(Math.abs(n.y)>.7) {
    // the wale: the pattern's v direction on the nearest triangle, along the surface
    const I=layer.wholeIndex,P=layer.mesh.geometry.attributes.aKnitRest,uv=layer.mesh.geometry.attributes.uv,a=new Vector3(),b=new Vector3(),e=new Vector3();
    let best=Infinity,face=0;
    for(let k=0;k<I.length;k+=3){a.fromBufferAttribute(P,I[k]).add(b.fromBufferAttribute(P,I[k+1])).add(e.fromBufferAttribute(P,I[k+2])).multiplyScalar(1/3);const d=a.distanceToSquared(c);if(d<best){best=d;face=k;}}
    const [i,j,k]=[I[face],I[face+1],I[face+2]],p0=new Vector3().fromBufferAttribute(P,i),e1=a.fromBufferAttribute(P,j).sub(p0),e2=b.fromBufferAttribute(P,k).sub(p0);
    const du1=uv.getX(j)-uv.getX(i),dv1=uv.getY(j)-uv.getY(i),du2=uv.getX(k)-uv.getX(i),dv2=uv.getY(k)-uv.getY(i),det=du1*dv2-du2*dv1;
    if(Math.abs(det)>1e-12) {
      const wale=e2.clone().multiplyScalar(du1).addScaledVector(e1,-du2).divideScalar(det);
      wale.addScaledVector(n,-wale.dot(n));
      if(wale.lengthSq()>1e-12) s=wale.normalize().multiplyScalar(Math.abs(wale.y)>.3?Math.sign(wale.y):Math.sign(wale.z)||1);
    }
  }
  const t=new Vector3().crossVectors(s,n);if(t.lengthSq()<1e-12)t.set(1,0,0);t.normalize();
  return {t,s,k:new Vector3().crossVectors(t,s)};
}

export class StockingRuns {
  constructor(layer) {
    this.items=[];this.current=null;this.count={value:0};this.data={value:null};this.aim=new Vector3();
    // The knit's own frame: the stocking as first fitted. Runs stay put in it when the stocking is refitted to
    // another body (Legwear.refit), so their holes and ladders keep their faces and yarn.
    this.rest=new BufferAttribute(new Float32Array(3*layer.src.length),3);this.worn=layer.worn.slice();
    layer.src.forEach((v,i)=>{const k=3*v;this.rest.setXYZ(i,...layer.fineWorn.subarray(k,k+3));});
    layer.mesh.geometry.setAttribute('aKnitRest',this.rest);
    this.sync();
  }
  sync() {
    const n=this.items.length,tex=this.data.value;
    if(!tex || tex.image.height<Math.max(1,n)) {
      tex?.dispose();const rows=2**Math.ceil(Math.log2(Math.max(1,n)));
      this.data.value=new DataTexture(new Float32Array(16*rows),4,rows,RGBAFormat,FloatType);
    }
    const image=this.data.value;
    this.items.forEach((r,i)=>image.image.data.set([r.c.x,r.c.y,r.c.z,r.seed,r.t.x,r.t.y,r.t.z,r.rx,r.s.x,r.s.y,r.s.z,r.ry,r.top,r.bottom,0,0],16*i));
    image.needsUpdate=true;this.count.value=n;
  }
  hitPoint(hit,out) {
    const f=hit.face;
    return Triangle.getInterpolatedAttribute(this.rest,f.a,f.b,f.c,hit.barycoord,out);
  }
  grab(layer,center,hit) {
    if(hit)this.hitPoint(hit,this.aim);else this.aim.fromArray(this.worn,3*center);
    let best=.011;this.current=null;
    for(const r of this.items) {
      const xy=coords(r,this.aim);if(!xy)continue;
      const distance=Math.abs(radius(r,...xy)-1)*r.rx;
      if(distance<best){this.current=r;best=distance;}
    }
    return Boolean(this.current);
  }
  // The direction a new run at the aim will take (the current run's, when it grows).
  wale(layer) {return this.current?this.current.s:runFrame(layer,this.aim,layer.dir).s;}
  open(layer) {
    let r=this.current;
    if(!r) {
      r={c:this.aim.clone(),...runFrame(layer,this.aim,layer.dir),rx:.012,ry:.020,top:.067,bottom:.076,seed:(this.items.length+1)*2.39996};
      this.items.push(r);this.current=r;
    }else{
      r.rx=Math.min(.033,r.rx+.0038);r.ry=Math.min(.058,r.ry+.007);
      r.top=Math.min(.22,r.top+.025);r.bottom=Math.min(.24,r.bottom+.029);
    }
    this.sync();
  }
  reset(){this.items.length=0;this.current=null;this.sync();}
  dispose(){this.data.value.dispose();}
  containsHole(hit) {
    if(!this.items.length)return false;
    const p=this.hitPoint(hit,new Vector3());
    return this.items.some(r=>{
      const xy=coords(r,p);if(!xy||radius(r,...xy)>=.97)return false;
      const [x,y]=xy,lo=r.ry*(-.59+.065*Math.sin(x/r.rx+r.seed)),hi=r.ry*(.51+.054*Math.cos(1.6*x/r.rx-r.seed));
      return Math.min(Math.abs(y-lo),Math.abs(y-hi))>.00030;
    });
  }
  reindex(layer) {
    const g=layer.mesh.geometry,original=layer.wholeIndex,index=g.index.array,rim=g.attributes.aRun;
    rim.array.fill(0);
    if(!this.items.length){index.set(original);g.setDrawRange(0,original.length);}
    else {
      // Remove triangles wholly in the opening. Leave narrow strips at the
      // two surviving cross-yarns; the fragment silhouette resolves partial triangles.
      const removed=new Uint8Array(original.length/3),p=new Vector3(),n=this.rest.count;
      for(const r of this.items){
        const inside=new Uint8Array(n),yNorm=new Float32Array(n);
        for(let i=0;i<n;i++){
          p.fromBufferAttribute(this.rest,i);const xy=coords(r,p);
          if(!xy || Math.abs(xy[1])>r.ry*1.4 || Math.abs(xy[0])>r.rx*1.4)continue;
          const dist=radius(r,...xy);inside[i]=Number(dist<.985);
          if(Math.abs(dist-1)<.29)rim.array[i]=1;
          yNorm[i]=xy[1]/r.ry;
        }
        for(let k=0;k<original.length;k+=3){
          const a=original[k],b=original[k+1],c=original[k+2];
          if(!inside[a]||!inside[b]||!inside[c])continue;
          const low=Math.min(yNorm[a],yNorm[b],yNorm[c]),high=Math.max(yNorm[a],yNorm[b],yNorm[c]);
          if(high<-.71 || low>-.47 && high<.39 || low>.62)removed[k/3]=1;
        }
      }
      let dst=0;
      for(let k=0;k<original.length;k+=3)if(!removed[k/3]){
        index[dst++]=original[k];index[dst++]=original[k+1];index[dst++]=original[k+2];
      }
      g.setDrawRange(0,dst);
    }
    g.index.needsUpdate=rim.needsUpdate=true;
  }
  shader(shader) {
    shader.uniforms.uRunTable=this.data;shader.uniforms.uRunCount=this.count;
    shader.vertexShader=shader.vertexShader.replace('#include <common>','#include <common>\nattribute vec3 aKnitRest; varying vec3 vKnitRest;')
      .replace('#include <begin_vertex>','#include <begin_vertex>\nvKnitRest=aKnitRest;');
    shader.fragmentShader=shader.fragmentShader.replace('#include <common>',`#include <common>
      uniform highp sampler2D uRunTable; uniform int uRunCount; varying vec3 vKnitRest;
      float yarnLine(float phase, float width) {
        float aa=max(.012,.5*fwidth(phase));
        float dist=abs(fract(phase+.5)-.5);
        return mix(1.-smoothstep(width-aa,width+aa,dist),2.*width,smoothstep(.2,.6,aa));
      }`).replace('#include <alphatest_fragment>',`
      for(int i=0;i<uRunCount;i++){
        vec4 a=texelFetch(uRunTable,ivec2(0,i),0),b=texelFetch(uRunTable,ivec2(1,i),0),s=texelFetch(uRunTable,ivec2(2,i),0),tails=texelFetch(uRunTable,ivec2(3,i),0);
        vec3 d=vKnitRest-a.xyz;float y=dot(d,s.xyz),rx=b.w,ry=s.w,seed=a.w;
        if(vKnitRest.x*a.x<=0. || abs(dot(d,cross(b.xyz,s.xyz)))>.047 || y>tails.x+ry || y< -tails.y-ry)continue;
        float yy=y/ry, x=dot(d,b.xyz)-rx*exp(-.45*abs(yy))*(.085*sin(2.3*yy+seed)+.045*sin(5.7*yy));
        if(abs(x)>rx*1.4)continue;
        float angle=atan(yy,x/rx), bound=1.+.048*sin(3.*angle+seed)+.036*sin(7.*angle-1.3*seed)+.018*sin(13.*angle+seed);
        float sd=(length(vec2(x/rx,yy))-bound)*rx, aa=clamp(fwidth(sd),.00010,.0025);
        float opening=1.-smoothstep(-aa,aa,sd);
        float tail=clamp((abs(y)-.66*ry)/(y>0.?tails.x:tails.y),0.,1.);
        float width=rx*mix(.89,.018,pow(tail,.77));
        float run=(1.-smoothstep(width-.001,width+.001,abs(x)))*(1.-smoothstep(.82,1.,tail));
        #ifdef HOSE_FOOT
          run*=1.-footIn*smoothstep(0.,.2,uToe); // a run stops at the reinforced toe and heel (hosiery-material.js)
        #endif
        float warp=yarnLine(x/.00132+.11*sin(y*135.+seed),.09);
        float weft=yarnLine(y/.0034+.06*sin(x*310.+seed),.055);
        float yarn=max(warp,.28*weft);
        diffuseColor.a*=mix(1.,.12+.88*yarn,run);
        float stripe1=abs(y-ry*(-.59+.065*sin(x/rx+seed)));
        float stripe2=abs(y-ry*(.51+.054*cos(x/rx*1.6-seed)));
        float crossYarn=1.-smoothstep(.00016,.00038+aa*.26,min(stripe1,stripe2));
        float selvage=(1.-smoothstep(.00022,.00115+aa,abs(sd)))*(.62+.38*yarnLine(y/.0015,.2));
        diffuseColor.a=mix(diffuseColor.a,.39*crossYarn,opening);
        diffuseColor.a=max(diffuseColor.a,.46*selvage);
        diffuseColor.rgb*=1.+.28*run*yarn+.20*selvage;
        diffuseColor.rgb+=vec3(.022)*selvage;
      }
      #include <alphatest_fragment>`);
  }
}
