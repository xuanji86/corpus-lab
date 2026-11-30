import{BackSide as mt,BoxGeometry as vt,Mesh as F,MeshBasicMaterial as gt,MeshStandardMaterial as Ye,PointLight as xt,Scene as Mt}from"three";var ze=class extends Mt{constructor(){super();let e=new vt;e.deleteAttribute("uv");let t=new Ye({side:mt}),o=new Ye,i=new xt(16777215,900,28,2);i.position.set(.418,16.199,.3),this.add(i);let s=new F(e,t);s.position.set(-.757,13.219,.717),s.scale.set(31.713,28.305,28.591),this.add(s);let a=new F(e,o);a.position.set(-10.906,2.009,1.846),a.rotation.set(0,-.195,0),a.scale.set(2.328,7.905,4.651),this.add(a);let r=new F(e,o);r.position.set(-5.607,-.754,-.758),r.rotation.set(0,.994,0),r.scale.set(1.97,1.534,3.955),this.add(r);let M=new F(e,o);M.position.set(6.167,.857,7.803),M.rotation.set(0,.561,0),M.scale.set(3.927,6.285,3.687),this.add(M);let u=new F(e,o);u.position.set(-2.017,.018,6.124),u.rotation.set(0,.333,0),u.scale.set(2.002,4.566,2.064),this.add(u);let C=new F(e,o);C.position.set(2.291,-.756,-2.621),C.rotation.set(0,-.286,0),C.scale.set(1.546,1.552,1.496),this.add(C);let N=new F(e,o);N.position.set(-2.193,-.369,-5.547),N.rotation.set(0,.516,0),N.scale.set(3.875,3.487,2.986),this.add(N);let L=new F(e,X(50));L.position.set(-16.116,14.37,8.208),L.scale.set(.1,2.428,2.739),this.add(L);let S=new F(e,X(50));S.position.set(-16.109,18.021,-8.207),S.scale.set(.1,2.425,2.751),this.add(S);let P=new F(e,X(17));P.position.set(14.904,12.198,-1.832),P.scale.set(.15,4.265,6.331),this.add(P);let R=new F(e,X(43));R.position.set(-.462,8.89,14.52),R.scale.set(4.38,5.441,.088),this.add(R);let y=new F(e,X(20));y.position.set(3.235,11.486,-12.541),y.scale.set(2.5,2,.1),this.add(y);let E=new F(e,X(100));E.position.set(0,20,0),E.scale.set(1,.1,1),this.add(E)}dispose(){let e=new Set;this.traverse(t=>{t.isMesh&&(e.add(t.geometry),e.add(t.material))});for(let t of e)t.dispose()}};function X(p){let e=new gt;return e.color.setScalar(p),e}import{DataTextureLoader as St,DataUtils as pe,FloatType as Ge,HalfFloatType as me,LinearFilter as $e,LinearSRGBColorSpace as _t}from"three";var Be=class extends St{constructor(e){super(e),this.type=me}parse(e){let a=function(n,l){switch(n){case 1:throw new Error("THREE.RGBELoader: Read Error: "+(l||""));case 2:throw new Error("THREE.RGBELoader: Write Error: "+(l||""));case 3:throw new Error("THREE.RGBELoader: Bad File Format: "+(l||""));default:case 4:throw new Error("THREE.RGBELoader: Memory Error: "+(l||""))}},N=function(n,l,c){l=l||1024;let f=n.pos,m=-1,d=0,g="",v=String.fromCharCode.apply(null,new Uint16Array(n.subarray(f,f+128)));for(;0>(m=v.indexOf(`
`))&&d<l&&f<n.byteLength;)g+=v,d+=v.length,f+=128,v+=String.fromCharCode.apply(null,new Uint16Array(n.subarray(f,f+128)));return-1<m?(c!==!1&&(n.pos+=d+m+1),g+v.slice(0,m)):!1},L=function(n){let l=/^#\?(\S+)/,c=/^\s*GAMMA\s*=\s*(\d+(\.\d+)?)\s*$/,h=/^\s*EXPOSURE\s*=\s*(\d+(\.\d+)?)\s*$/,f=/^\s*FORMAT=(\S+)\s*$/,m=/^\s*\-Y\s+(\d+)\s+\+X\s+(\d+)\s*$/,d={valid:0,string:"",comments:"",programtype:"RGBE",format:"",gamma:1,exposure:1,width:0,height:0},g,v;for((n.pos>=n.byteLength||!(g=N(n)))&&a(1,"no header found"),(v=g.match(l))||a(3,"bad initial token"),d.valid|=1,d.programtype=v[1],d.string+=g+`
`;g=N(n),g!==!1;){if(d.string+=g+`
`,g.charAt(0)==="#"){d.comments+=g+`
`;continue}if((v=g.match(c))&&(d.gamma=parseFloat(v[1])),(v=g.match(h))&&(d.exposure=parseFloat(v[1])),(v=g.match(f))&&(d.valid|=2,d.format=v[1]),(v=g.match(m))&&(d.valid|=4,d.height=parseInt(v[1],10),d.width=parseInt(v[2],10)),d.valid&2&&d.valid&4)break}return d.valid&2||a(3,"missing format specifier"),d.valid&4||a(3,"missing image size specifier"),d},S=function(n,l,c){let h=l;if(h<8||h>32767||n[0]!==2||n[1]!==2||n[2]&128)return new Uint8Array(n);h!==(n[2]<<8|n[3])&&a(3,"wrong scanline width");let f=new Uint8Array(4*l*c);f.length||a(4,"unable to allocate buffer space");let m=0,d=0,g=4*h,v=new Uint8Array(4),z=new Uint8Array(g),B=c;for(;B>0&&d<n.byteLength;){d+4>n.byteLength&&a(1),v[0]=n[d++],v[1]=n[d++],v[2]=n[d++],v[3]=n[d++],(v[0]!=2||v[1]!=2||(v[2]<<8|v[3])!=h)&&a(3,"bad rgbe scanline format");let _=0,U;for(;_<g&&d<n.byteLength;){U=n[d++];let I=U>128;if(I&&(U-=128),(U===0||_+U>g)&&a(3,"bad scanline data"),I){let O=n[d++];for(let q=0;q<U;q++)z[_++]=O}else z.set(n.subarray(d,d+U),_),_+=U,d+=U}let G=h;for(let I=0;I<G;I++){let O=0;f[m]=z[I+O],O+=h,f[m+1]=z[I+O],O+=h,f[m+2]=z[I+O],O+=h,f[m+3]=z[I+O],m+=4}B--}return f},P=function(n,l,c,h){let f=n[l+3],m=Math.pow(2,f-128)/255;c[h+0]=n[l+0]*m,c[h+1]=n[l+1]*m,c[h+2]=n[l+2]*m,c[h+3]=1},R=function(n,l,c,h){let f=n[l+3],m=Math.pow(2,f-128)/255;c[h+0]=pe.toHalfFloat(Math.min(n[l+0]*m,65504)),c[h+1]=pe.toHalfFloat(Math.min(n[l+1]*m,65504)),c[h+2]=pe.toHalfFloat(Math.min(n[l+2]*m,65504)),c[h+3]=pe.toHalfFloat(1)},y=new Uint8Array(e);y.pos=0;let E=L(y),w=E.width,D=E.height,x=S(y.subarray(y.pos),w,D),A,b,T;switch(this.type){case Ge:T=x.length/4;let n=new Float32Array(T*4);for(let c=0;c<T;c++)P(x,c*4,n,c*4);A=n,b=Ge;break;case me:T=x.length/4;let l=new Uint16Array(T*4);for(let c=0;c<T;c++)R(x,c*4,l,c*4);A=l,b=me;break;default:throw new Error("THREE.RGBELoader: Unsupported type: "+this.type)}return{width:w,height:D,data:A,header:E.string,gamma:E.gamma,exposure:E.exposure,type:b}}setDataType(e){return this.type=e,this}load(e,t,o,i){function s(a,r){switch(a.type){case Ge:case me:a.colorSpace=_t,a.minFilter=$e,a.magFilter=$e,a.generateMipmaps=!1,a.flipY=!0;break}t&&t(a,r)}return super.load(e,s,o,i)}};import{Clock as Rt,HalfFloatType as yt,NoBlending as Nt,Vector2 as et,WebGLRenderTarget as At}from"three";var Y={name:"CopyShader",uniforms:{tDiffuse:{value:null},opacity:{value:1}},vertexShader:`

		varying vec2 vUv;

		void main() {

			vUv = uv;
			gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );

		}`,fragmentShader:`

		uniform float opacity;

		uniform sampler2D tDiffuse;

		varying vec2 vUv;

		void main() {

			vec4 texel = texture2D( tDiffuse, vUv );
			gl_FragColor = opacity * texel;


		}`};import{ShaderMaterial as Je,UniformsUtils as Ct}from"three";import{BufferGeometry as Tt,Float32BufferAttribute as Ke,OrthographicCamera as Pt,Mesh as Et}from"three";var V=class{constructor(){this.isPass=!0,this.enabled=!0,this.needsSwap=!0,this.clear=!1,this.renderToScreen=!1}setSize(){}render(){console.error("THREE.Pass: .render() must be implemented in derived pass.")}dispose(){}},wt=new Pt(-1,1,1,-1,0,1),ke=class extends Tt{constructor(){super(),this.setAttribute("position",new Ke([-1,3,0,-1,-1,0,3,-1,0],3)),this.setAttribute("uv",new Ke([0,2,0,0,2,0],2))}},Dt=new ke,Z=class{constructor(e){this._mesh=new Et(Dt,e)}dispose(){this._mesh.geometry.dispose()}render(e){e.render(this._mesh,wt)}get material(){return this._mesh.material}set material(e){this._mesh.material=e}};var ve=class extends V{constructor(e,t){super(),this.textureID=t!==void 0?t:"tDiffuse",e instanceof Je?(this.uniforms=e.uniforms,this.material=e):e&&(this.uniforms=Ct.clone(e.uniforms),this.material=new Je({name:e.name!==void 0?e.name:"unspecified",defines:Object.assign({},e.defines),uniforms:this.uniforms,vertexShader:e.vertexShader,fragmentShader:e.fragmentShader})),this.fsQuad=new Z(this.material)}render(e,t,o){this.uniforms[this.textureID]&&(this.uniforms[this.textureID].value=o.texture),this.fsQuad.material=this.material,this.renderToScreen?(e.setRenderTarget(null),this.fsQuad.render(e)):(e.setRenderTarget(t),this.clear&&e.clear(e.autoClearColor,e.autoClearDepth,e.autoClearStencil),this.fsQuad.render(e))}dispose(){this.material.dispose(),this.fsQuad.dispose()}};var re=class extends V{constructor(e,t){super(),this.scene=e,this.camera=t,this.clear=!0,this.needsSwap=!1,this.inverse=!1}render(e,t,o){let i=e.getContext(),s=e.state;s.buffers.color.setMask(!1),s.buffers.depth.setMask(!1),s.buffers.color.setLocked(!0),s.buffers.depth.setLocked(!0);let a,r;this.inverse?(a=0,r=1):(a=1,r=0),s.buffers.stencil.setTest(!0),s.buffers.stencil.setOp(i.REPLACE,i.REPLACE,i.REPLACE),s.buffers.stencil.setFunc(i.ALWAYS,a,4294967295),s.buffers.stencil.setClear(r),s.buffers.stencil.setLocked(!0),e.setRenderTarget(o),this.clear&&e.clear(),e.render(this.scene,this.camera),e.setRenderTarget(t),this.clear&&e.clear(),e.render(this.scene,this.camera),s.buffers.color.setLocked(!1),s.buffers.depth.setLocked(!1),s.buffers.color.setMask(!0),s.buffers.depth.setMask(!0),s.buffers.stencil.setLocked(!1),s.buffers.stencil.setFunc(i.EQUAL,1,4294967295),s.buffers.stencil.setOp(i.KEEP,i.KEEP,i.KEEP),s.buffers.stencil.setLocked(!0)}},ge=class extends V{constructor(){super(),this.needsSwap=!1}render(e){e.state.buffers.stencil.setLocked(!1),e.state.buffers.stencil.setTest(!1)}};var je=class{constructor(e,t){if(this.renderer=e,this._pixelRatio=e.getPixelRatio(),t===void 0){let o=e.getSize(new et);this._width=o.width,this._height=o.height,t=new At(this._width*this._pixelRatio,this._height*this._pixelRatio,{type:yt}),t.texture.name="EffectComposer.rt1"}else this._width=t.width,this._height=t.height;this.renderTarget1=t,this.renderTarget2=t.clone(),this.renderTarget2.texture.name="EffectComposer.rt2",this.writeBuffer=this.renderTarget1,this.readBuffer=this.renderTarget2,this.renderToScreen=!0,this.passes=[],this.copyPass=new ve(Y),this.copyPass.material.blending=Nt,this.clock=new Rt}swapBuffers(){let e=this.readBuffer;this.readBuffer=this.writeBuffer,this.writeBuffer=e}addPass(e){this.passes.push(e),e.setSize(this._width*this._pixelRatio,this._height*this._pixelRatio)}insertPass(e,t){this.passes.splice(t,0,e),e.setSize(this._width*this._pixelRatio,this._height*this._pixelRatio)}removePass(e){let t=this.passes.indexOf(e);t!==-1&&this.passes.splice(t,1)}isLastEnabledPass(e){for(let t=e+1;t<this.passes.length;t++)if(this.passes[t].enabled)return!1;return!0}render(e){e===void 0&&(e=this.clock.getDelta());let t=this.renderer.getRenderTarget(),o=!1;for(let i=0,s=this.passes.length;i<s;i++){let a=this.passes[i];if(a.enabled!==!1){if(a.renderToScreen=this.renderToScreen&&this.isLastEnabledPass(i),a.render(this.renderer,this.writeBuffer,this.readBuffer,e,o),a.needsSwap){if(o){let r=this.renderer.getContext(),M=this.renderer.state.buffers.stencil;M.setFunc(r.NOTEQUAL,1,4294967295),this.copyPass.render(this.renderer,this.writeBuffer,this.readBuffer,e),M.setFunc(r.EQUAL,1,4294967295)}this.swapBuffers()}re!==void 0&&(a instanceof re?o=!0:a instanceof ge&&(o=!1))}}this.renderer.setRenderTarget(t)}reset(e){if(e===void 0){let t=this.renderer.getSize(new et);this._pixelRatio=this.renderer.getPixelRatio(),this._width=t.width,this._height=t.height,e=this.renderTarget1.clone(),e.setSize(this._width*this._pixelRatio,this._height*this._pixelRatio)}this.renderTarget1.dispose(),this.renderTarget2.dispose(),this.renderTarget1=e,this.renderTarget2=e.clone(),this.writeBuffer=this.renderTarget1,this.readBuffer=this.renderTarget2}setSize(e,t){this._width=e,this._height=t;let o=this._width*this._pixelRatio,i=this._height*this._pixelRatio;this.renderTarget1.setSize(o,i),this.renderTarget2.setSize(o,i);for(let s=0;s<this.passes.length;s++)this.passes[s].setSize(o,i)}setPixelRatio(e){this._pixelRatio=e,this.setSize(this._width,this._height)}dispose(){this.renderTarget1.dispose(),this.renderTarget2.dispose(),this.copyPass.dispose()}};import{Color as bt}from"three";var He=class extends V{constructor(e,t,o=null,i=null,s=null){super(),this.scene=e,this.camera=t,this.overrideMaterial=o,this.clearColor=i,this.clearAlpha=s,this.clear=!0,this.clearDepth=!1,this.needsSwap=!1,this._oldClearColor=new bt}render(e,t,o){let i=e.autoClear;e.autoClear=!1;let s,a;this.overrideMaterial!==null&&(a=this.scene.overrideMaterial,this.scene.overrideMaterial=this.overrideMaterial),this.clearColor!==null&&(e.getClearColor(this._oldClearColor),e.setClearColor(this.clearColor,e.getClearAlpha())),this.clearAlpha!==null&&(s=e.getClearAlpha(),e.setClearAlpha(this.clearAlpha)),this.clearDepth==!0&&e.clearDepth(),e.setRenderTarget(this.renderToScreen?null:o),this.clear===!0&&e.clear(e.autoClearColor,e.autoClearDepth,e.autoClearStencil),e.render(this.scene,this.camera),this.clearColor!==null&&e.setClearColor(this._oldClearColor),this.clearAlpha!==null&&e.setClearAlpha(s),this.overrideMaterial!==null&&(this.scene.overrideMaterial=a),e.autoClear=i}};import{AddEquation as Se,Color as Gt,CustomBlending as Bt,DataTexture as kt,DepthTexture as jt,DepthStencilFormat as Ht,DstAlphaFactor as st,DstColorFactor as at,HalfFloatType as ot,MeshNormalMaterial as Wt,NearestFilter as rt,NoBlending as Q,RepeatWrapping as nt,RGBAFormat as Zt,ShaderMaterial as he,UniformsUtils as fe,UnsignedByteType as Qt,UnsignedInt248Type as qt,WebGLRenderTarget as lt,ZeroFactor as _e}from"three";import{DataTexture as Ut,Matrix4 as We,RepeatWrapping as tt,Vector2 as It,Vector3 as Ze}from"three";var ne={name:"GTAOShader",defines:{PERSPECTIVE_CAMERA:1,SAMPLES:16,NORMAL_VECTOR_TYPE:1,DEPTH_SWIZZLING:"x",SCREEN_SPACE_RADIUS:0,SCREEN_SPACE_RADIUS_SCALE:100,SCENE_CLIP_BOX:0},uniforms:{tNormal:{value:null},tDepth:{value:null},tNoise:{value:null},resolution:{value:new It},cameraNear:{value:null},cameraFar:{value:null},cameraProjectionMatrix:{value:new We},cameraProjectionMatrixInverse:{value:new We},cameraWorldMatrix:{value:new We},radius:{value:.25},distanceExponent:{value:1},thickness:{value:1},distanceFallOff:{value:1},scale:{value:1},sceneBoxMin:{value:new Ze(-1,-1,-1)},sceneBoxMax:{value:new Ze(1,1,1)}},vertexShader:`

		varying vec2 vUv;

		void main() {
			vUv = uv;
			gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
		}`,fragmentShader:`
		varying vec2 vUv;
		uniform highp sampler2D tNormal;
		uniform highp sampler2D tDepth;
		uniform sampler2D tNoise;
		uniform vec2 resolution;
		uniform float cameraNear;
		uniform float cameraFar;
		uniform mat4 cameraProjectionMatrix;
		uniform mat4 cameraProjectionMatrixInverse;		
		uniform mat4 cameraWorldMatrix;
		uniform float radius;
		uniform float distanceExponent;
		uniform float thickness;
		uniform float distanceFallOff;
		uniform float scale;
		#if SCENE_CLIP_BOX == 1
			uniform vec3 sceneBoxMin;
			uniform vec3 sceneBoxMax;
		#endif
		
		#include <common>
		#include <packing>

		#ifndef FRAGMENT_OUTPUT
		#define FRAGMENT_OUTPUT vec4(vec3(ao), 1.)
		#endif

		vec3 getViewPosition(const in vec2 screenPosition, const in float depth) {
			vec4 clipSpacePosition = vec4(vec3(screenPosition, depth) * 2.0 - 1.0, 1.0);
			vec4 viewSpacePosition = cameraProjectionMatrixInverse * clipSpacePosition;
			return viewSpacePosition.xyz / viewSpacePosition.w;
		}

		float getDepth(const vec2 uv) {  
			return textureLod(tDepth, uv.xy, 0.0).DEPTH_SWIZZLING;
		}

		float fetchDepth(const ivec2 uv) {   
			return texelFetch(tDepth, uv.xy, 0).DEPTH_SWIZZLING;
		}

		float getViewZ(const in float depth) {
			#if PERSPECTIVE_CAMERA == 1
				return perspectiveDepthToViewZ(depth, cameraNear, cameraFar);
			#else
				return orthographicDepthToViewZ(depth, cameraNear, cameraFar);
			#endif
		}

		vec3 computeNormalFromDepth(const vec2 uv) {
			vec2 size = vec2(textureSize(tDepth, 0));
			ivec2 p = ivec2(uv * size);
			float c0 = fetchDepth(p);
			float l2 = fetchDepth(p - ivec2(2, 0));
			float l1 = fetchDepth(p - ivec2(1, 0));
			float r1 = fetchDepth(p + ivec2(1, 0));
			float r2 = fetchDepth(p + ivec2(2, 0));
			float b2 = fetchDepth(p - ivec2(0, 2));
			float b1 = fetchDepth(p - ivec2(0, 1));
			float t1 = fetchDepth(p + ivec2(0, 1));
			float t2 = fetchDepth(p + ivec2(0, 2));
			float dl = abs((2.0 * l1 - l2) - c0);
			float dr = abs((2.0 * r1 - r2) - c0);
			float db = abs((2.0 * b1 - b2) - c0);
			float dt = abs((2.0 * t1 - t2) - c0);
			vec3 ce = getViewPosition(uv, c0).xyz;
			vec3 dpdx = (dl < dr) ? ce - getViewPosition((uv - vec2(1.0 / size.x, 0.0)), l1).xyz : -ce + getViewPosition((uv + vec2(1.0 / size.x, 0.0)), r1).xyz;
			vec3 dpdy = (db < dt) ? ce - getViewPosition((uv - vec2(0.0, 1.0 / size.y)), b1).xyz : -ce + getViewPosition((uv + vec2(0.0, 1.0 / size.y)), t1).xyz;
			return normalize(cross(dpdx, dpdy));
		}

		vec3 getViewNormal(const vec2 uv) {
			#if NORMAL_VECTOR_TYPE == 2
				return normalize(textureLod(tNormal, uv, 0.).rgb);
			#elif NORMAL_VECTOR_TYPE == 1
				return unpackRGBToNormal(textureLod(tNormal, uv, 0.).rgb);
			#else
				return computeNormalFromDepth(uv);
			#endif
		}

		vec3 getSceneUvAndDepth(vec3 sampleViewPos) {
			vec4 sampleClipPos = cameraProjectionMatrix * vec4(sampleViewPos, 1.);
			vec2 sampleUv = sampleClipPos.xy / sampleClipPos.w * 0.5 + 0.5;
			float sampleSceneDepth = getDepth(sampleUv);
			return vec3(sampleUv, sampleSceneDepth);
		}
		
		void main() {
			float depth = getDepth(vUv.xy);
			if (depth >= 1.0) {
				discard;
				return;
			}
			vec3 viewPos = getViewPosition(vUv, depth);
			vec3 viewNormal = getViewNormal(vUv);

			float radiusToUse = radius;
			float distanceFalloffToUse = thickness;
			#if SCREEN_SPACE_RADIUS == 1
				float radiusScale = getViewPosition(vec2(0.5 + float(SCREEN_SPACE_RADIUS_SCALE) / resolution.x, 0.0), depth).x;
				radiusToUse *= radiusScale;
				distanceFalloffToUse *= radiusScale;
			#endif

			#if SCENE_CLIP_BOX == 1
				vec3 worldPos = (cameraWorldMatrix * vec4(viewPos, 1.0)).xyz;
				float boxDistance = length(max(vec3(0.0), max(sceneBoxMin - worldPos, worldPos - sceneBoxMax)));
				if (boxDistance > radiusToUse) {
					discard;
					return;
				}
			#endif
			
			vec2 noiseResolution = vec2(textureSize(tNoise, 0));
			vec2 noiseUv = vUv * resolution / noiseResolution;
			vec4 noiseTexel = textureLod(tNoise, noiseUv, 0.0);
			vec3 randomVec = noiseTexel.xyz * 2.0 - 1.0;
			vec3 tangent = normalize(vec3(randomVec.xy, 0.));
			vec3 bitangent = vec3(-tangent.y, tangent.x, 0.);
			mat3 kernelMatrix = mat3(tangent, bitangent, vec3(0., 0., 1.));

			const int DIRECTIONS = SAMPLES < 30 ? 3 : 5;
			const int STEPS = (SAMPLES + DIRECTIONS - 1) / DIRECTIONS;
			float ao = 0.0;
			for (int i = 0; i < DIRECTIONS; ++i) {
				
				float angle = float(i) / float(DIRECTIONS) * PI;
				vec4 sampleDir = vec4(cos(angle), sin(angle), 0., 0.5 + 0.5 * noiseTexel.w); 
				sampleDir.xyz = normalize(kernelMatrix * sampleDir.xyz);

				vec3 viewDir = normalize(-viewPos.xyz);
				vec3 sliceBitangent = normalize(cross(sampleDir.xyz, viewDir));
				vec3 sliceTangent = cross(sliceBitangent, viewDir);
				vec3 normalInSlice = normalize(viewNormal - sliceBitangent * dot(viewNormal, sliceBitangent));
				
				vec3 tangentToNormalInSlice = cross(normalInSlice, sliceBitangent);
				vec2 cosHorizons = vec2(dot(viewDir, tangentToNormalInSlice), dot(viewDir, -tangentToNormalInSlice));
				
				for (int j = 0; j < STEPS; ++j) {
					vec3 sampleViewOffset = sampleDir.xyz * radiusToUse * sampleDir.w * pow(float(j + 1) / float(STEPS), distanceExponent);	

					vec3 sampleSceneUvDepth = getSceneUvAndDepth(viewPos + sampleViewOffset);
					vec3 sampleSceneViewPos = getViewPosition(sampleSceneUvDepth.xy, sampleSceneUvDepth.z);
					vec3 viewDelta = sampleSceneViewPos - viewPos;
					if (abs(viewDelta.z) < thickness) {
						float sampleCosHorizon = dot(viewDir, normalize(viewDelta));
						cosHorizons.x += max(0., (sampleCosHorizon - cosHorizons.x) * mix(1., 2. / float(j + 2), distanceFallOff));
					}		

					sampleSceneUvDepth = getSceneUvAndDepth(viewPos - sampleViewOffset);
					sampleSceneViewPos = getViewPosition(sampleSceneUvDepth.xy, sampleSceneUvDepth.z);
					viewDelta = sampleSceneViewPos - viewPos;
					if (abs(viewDelta.z) < thickness) {
						float sampleCosHorizon = dot(viewDir, normalize(viewDelta));
						cosHorizons.y += max(0., (sampleCosHorizon - cosHorizons.y) * mix(1., 2. / float(j + 2), distanceFallOff));
					}
				}

				vec2 sinHorizons = sqrt(1. - cosHorizons * cosHorizons);
				float nx = dot(normalInSlice, sliceTangent);
				float ny = dot(normalInSlice, viewDir);
				float nxb = 1. / 2. * (acos(cosHorizons.y) - acos(cosHorizons.x) + sinHorizons.x * cosHorizons.x - sinHorizons.y * cosHorizons.y);
				float nyb = 1. / 2. * (2. - cosHorizons.x * cosHorizons.x - cosHorizons.y * cosHorizons.y);
				float occlusion = nx * nxb + ny * nyb;
				ao += occlusion;
			}

			ao = clamp(ao / float(DIRECTIONS), 0., 1.);		
		#if SCENE_CLIP_BOX == 1
			ao = mix(ao, 1., smoothstep(0., radiusToUse, boxDistance));
		#endif
			ao = pow(ao, scale);

			gl_FragColor = FRAGMENT_OUTPUT;
		}`},le={name:"GTAODepthShader",defines:{PERSPECTIVE_CAMERA:1},uniforms:{tDepth:{value:null},cameraNear:{value:null},cameraFar:{value:null}},vertexShader:`
		varying vec2 vUv;

		void main() {
			vUv = uv;
			gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
		}`,fragmentShader:`
		uniform sampler2D tDepth;
		uniform float cameraNear;
		uniform float cameraFar;
		varying vec2 vUv;

		#include <packing>

		float getLinearDepth( const in vec2 screenPosition ) {
			#if PERSPECTIVE_CAMERA == 1
				float fragCoordZ = texture2D( tDepth, screenPosition ).x;
				float viewZ = perspectiveDepthToViewZ( fragCoordZ, cameraNear, cameraFar );
				return viewZToOrthographicDepth( viewZ, cameraNear, cameraFar );
			#else
				return texture2D( tDepth, screenPosition ).x;
			#endif
		}

		void main() {
			float depth = getLinearDepth( vUv );
			gl_FragColor = vec4( vec3( 1.0 - depth ), 1.0 );

		}`},xe={name:"GTAOBlendShader",uniforms:{tDiffuse:{value:null},intensity:{value:1}},vertexShader:`
		varying vec2 vUv;

		void main() {
			vUv = uv;
			gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
		}`,fragmentShader:`
		uniform float intensity;
		uniform sampler2D tDiffuse;
		varying vec2 vUv;

		void main() {
			vec4 texel = texture2D( tDiffuse, vUv );
			gl_FragColor = vec4(mix(vec3(1.), texel.rgb, intensity), texel.a);
		}`};function it(p=5){let e=Math.floor(p)%2===0?Math.floor(p)+1:Math.floor(p),t=Lt(e),o=t.length,i=new Uint8Array(o*4);for(let a=0;a<o;++a){let r=t[a],M=2*Math.PI*r/o,u=new Ze(Math.cos(M),Math.sin(M),0).normalize();i[a*4]=(u.x*.5+.5)*255,i[a*4+1]=(u.y*.5+.5)*255,i[a*4+2]=127,i[a*4+3]=255}let s=new Ut(i,e,e);return s.wrapS=tt,s.wrapT=tt,s.needsUpdate=!0,s}function Lt(p){let e=Math.floor(p)%2===0?Math.floor(p)+1:Math.floor(p),t=e*e,o=Array(t).fill(0),i=Math.floor(e/2),s=e-1;for(let a=1;a<=t;){if(i===-1&&s===e?(s=e-2,i=0):(s===e&&(s=0),i<0&&(i=e-1)),o[i*e+s]!==0){s-=2,i++;continue}else o[i*e+s]=a++;s++,i--}return o}import{Matrix4 as Ot,Vector2 as Ft,Vector3 as Vt}from"three";var ce={name:"PoissonDenoiseShader",defines:{SAMPLES:16,SAMPLE_VECTORS:Qe(16,2,1),NORMAL_VECTOR_TYPE:1,DEPTH_VALUE_SOURCE:0},uniforms:{tDiffuse:{value:null},tNormal:{value:null},tDepth:{value:null},tNoise:{value:null},resolution:{value:new Ft},cameraProjectionMatrixInverse:{value:new Ot},lumaPhi:{value:5},depthPhi:{value:5},normalPhi:{value:5},radius:{value:4},index:{value:0}},vertexShader:`

		varying vec2 vUv;

		void main() {
			vUv = uv;
			gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
		}`,fragmentShader:`

		varying vec2 vUv;

		uniform sampler2D tDiffuse;
		uniform sampler2D tNormal;
		uniform sampler2D tDepth;
		uniform sampler2D tNoise;
		uniform vec2 resolution;
		uniform mat4 cameraProjectionMatrixInverse;
		uniform float lumaPhi;
		uniform float depthPhi;
		uniform float normalPhi;
		uniform float radius;
		uniform int index;
		
		#include <common>
		#include <packing>

		#ifndef SAMPLE_LUMINANCE
		#define SAMPLE_LUMINANCE dot(vec3(0.2125, 0.7154, 0.0721), a)
		#endif

		#ifndef FRAGMENT_OUTPUT
		#define FRAGMENT_OUTPUT vec4(denoised, 1.)
		#endif

		float getLuminance(const in vec3 a) {
			return SAMPLE_LUMINANCE;
		}

		const vec3 poissonDisk[SAMPLES] = SAMPLE_VECTORS;

		vec3 getViewPosition(const in vec2 screenPosition, const in float depth) {
			vec4 clipSpacePosition = vec4(vec3(screenPosition, depth) * 2.0 - 1.0, 1.0);
			vec4 viewSpacePosition = cameraProjectionMatrixInverse * clipSpacePosition;
			return viewSpacePosition.xyz / viewSpacePosition.w;
		}
		
		float getDepth(const vec2 uv) {
		#if DEPTH_VALUE_SOURCE == 1    
			return textureLod(tDepth, uv.xy, 0.0).a;
		#else
			return textureLod(tDepth, uv.xy, 0.0).r;
		#endif
		}

		float fetchDepth(const ivec2 uv) {
			#if DEPTH_VALUE_SOURCE == 1    
				return texelFetch(tDepth, uv.xy, 0).a;
			#else
				return texelFetch(tDepth, uv.xy, 0).r;
			#endif
		}

		vec3 computeNormalFromDepth(const vec2 uv) {
			vec2 size = vec2(textureSize(tDepth, 0));
			ivec2 p = ivec2(uv * size);
			float c0 = fetchDepth(p);
			float l2 = fetchDepth(p - ivec2(2, 0));
			float l1 = fetchDepth(p - ivec2(1, 0));
			float r1 = fetchDepth(p + ivec2(1, 0));
			float r2 = fetchDepth(p + ivec2(2, 0));
			float b2 = fetchDepth(p - ivec2(0, 2));
			float b1 = fetchDepth(p - ivec2(0, 1));
			float t1 = fetchDepth(p + ivec2(0, 1));
			float t2 = fetchDepth(p + ivec2(0, 2));
			float dl = abs((2.0 * l1 - l2) - c0);
			float dr = abs((2.0 * r1 - r2) - c0);
			float db = abs((2.0 * b1 - b2) - c0);
			float dt = abs((2.0 * t1 - t2) - c0);
			vec3 ce = getViewPosition(uv, c0).xyz;
			vec3 dpdx = (dl < dr) ?  ce - getViewPosition((uv - vec2(1.0 / size.x, 0.0)), l1).xyz
									: -ce + getViewPosition((uv + vec2(1.0 / size.x, 0.0)), r1).xyz;
			vec3 dpdy = (db < dt) ?  ce - getViewPosition((uv - vec2(0.0, 1.0 / size.y)), b1).xyz
									: -ce + getViewPosition((uv + vec2(0.0, 1.0 / size.y)), t1).xyz;
			return normalize(cross(dpdx, dpdy));
		}

		vec3 getViewNormal(const vec2 uv) {
		#if NORMAL_VECTOR_TYPE == 2
			return normalize(textureLod(tNormal, uv, 0.).rgb);
		#elif NORMAL_VECTOR_TYPE == 1
			return unpackRGBToNormal(textureLod(tNormal, uv, 0.).rgb);
		#else
			return computeNormalFromDepth(uv);
		#endif
		}

		void denoiseSample(in vec3 center, in vec3 viewNormal, in vec3 viewPos, in vec2 sampleUv, inout vec3 denoised, inout float totalWeight) {
			vec4 sampleTexel = textureLod(tDiffuse, sampleUv, 0.0);
			float sampleDepth = getDepth(sampleUv);
			vec3 sampleNormal = getViewNormal(sampleUv);
			vec3 neighborColor = sampleTexel.rgb;
			vec3 viewPosSample = getViewPosition(sampleUv, sampleDepth);
			
			float normalDiff = dot(viewNormal, sampleNormal);
			float normalSimilarity = pow(max(normalDiff, 0.), normalPhi);
			float lumaDiff = abs(getLuminance(neighborColor) - getLuminance(center));
			float lumaSimilarity = max(1.0 - lumaDiff / lumaPhi, 0.0);
			float depthDiff = abs(dot(viewPos - viewPosSample, viewNormal));
			float depthSimilarity = max(1. - depthDiff / depthPhi, 0.);
			float w = lumaSimilarity * depthSimilarity * normalSimilarity;
		
			denoised += w * neighborColor;
			totalWeight += w;
		}
		
		void main() {
			float depth = getDepth(vUv.xy);	
			vec3 viewNormal = getViewNormal(vUv);	
			if (depth == 1. || dot(viewNormal, viewNormal) == 0.) {
				discard;
				return;
			}
			vec4 texel = textureLod(tDiffuse, vUv, 0.0);
			vec3 center = texel.rgb;
			vec3 viewPos = getViewPosition(vUv, depth);

			vec2 noiseResolution = vec2(textureSize(tNoise, 0));
			vec2 noiseUv = vUv * resolution / noiseResolution;
			vec4 noiseTexel = textureLod(tNoise, noiseUv, 0.0);
      		vec2 noiseVec = vec2(sin(noiseTexel[index % 4] * 2. * PI), cos(noiseTexel[index % 4] * 2. * PI));
    		mat2 rotationMatrix = mat2(noiseVec.x, -noiseVec.y, noiseVec.x, noiseVec.y);
		
			float totalWeight = 1.0;
			vec3 denoised = texel.rgb;
			for (int i = 0; i < SAMPLES; i++) {
				vec3 sampleDir = poissonDisk[i];
				vec2 offset = rotationMatrix * (sampleDir.xy * (1. + sampleDir.z * (radius - 1.)) / resolution);
				vec2 sampleUv = vUv + offset;
				denoiseSample(center, viewNormal, viewPos, sampleUv, denoised, totalWeight);
			}
		
			if (totalWeight > 0.) { 
				denoised /= totalWeight;
			}
			gl_FragColor = FRAGMENT_OUTPUT;
		}`};function Qe(p,e,t){let o=zt(p,e,t),i="vec3[SAMPLES](";for(let s=0;s<p;s++){let a=o[s];i+=`vec3(${a.x}, ${a.y}, ${a.z})${s<p-1?",":")"}`}return i}function zt(p,e,t){let o=[];for(let i=0;i<p;i++){let s=2*Math.PI*e*i/p,a=Math.pow(i/(p-1),t);o.push(new Vt(Math.cos(s),Math.sin(s),a))}return o}var Me=class{constructor(e=Math){this.grad3=[[1,1,0],[-1,1,0],[1,-1,0],[-1,-1,0],[1,0,1],[-1,0,1],[1,0,-1],[-1,0,-1],[0,1,1],[0,-1,1],[0,1,-1],[0,-1,-1]],this.grad4=[[0,1,1,1],[0,1,1,-1],[0,1,-1,1],[0,1,-1,-1],[0,-1,1,1],[0,-1,1,-1],[0,-1,-1,1],[0,-1,-1,-1],[1,0,1,1],[1,0,1,-1],[1,0,-1,1],[1,0,-1,-1],[-1,0,1,1],[-1,0,1,-1],[-1,0,-1,1],[-1,0,-1,-1],[1,1,0,1],[1,1,0,-1],[1,-1,0,1],[1,-1,0,-1],[-1,1,0,1],[-1,1,0,-1],[-1,-1,0,1],[-1,-1,0,-1],[1,1,1,0],[1,1,-1,0],[1,-1,1,0],[1,-1,-1,0],[-1,1,1,0],[-1,1,-1,0],[-1,-1,1,0],[-1,-1,-1,0]],this.p=[];for(let t=0;t<256;t++)this.p[t]=Math.floor(e.random()*256);this.perm=[];for(let t=0;t<512;t++)this.perm[t]=this.p[t&255];this.simplex=[[0,1,2,3],[0,1,3,2],[0,0,0,0],[0,2,3,1],[0,0,0,0],[0,0,0,0],[0,0,0,0],[1,2,3,0],[0,2,1,3],[0,0,0,0],[0,3,1,2],[0,3,2,1],[0,0,0,0],[0,0,0,0],[0,0,0,0],[1,3,2,0],[0,0,0,0],[0,0,0,0],[0,0,0,0],[0,0,0,0],[0,0,0,0],[0,0,0,0],[0,0,0,0],[0,0,0,0],[1,2,0,3],[0,0,0,0],[1,3,0,2],[0,0,0,0],[0,0,0,0],[0,0,0,0],[2,3,0,1],[2,3,1,0],[1,0,2,3],[1,0,3,2],[0,0,0,0],[0,0,0,0],[0,0,0,0],[2,0,3,1],[0,0,0,0],[2,1,3,0],[0,0,0,0],[0,0,0,0],[0,0,0,0],[0,0,0,0],[0,0,0,0],[0,0,0,0],[0,0,0,0],[0,0,0,0],[2,0,1,3],[0,0,0,0],[0,0,0,0],[0,0,0,0],[3,0,1,2],[3,0,2,1],[0,0,0,0],[3,1,2,0],[2,1,0,3],[0,0,0,0],[0,0,0,0],[0,0,0,0],[3,1,0,2],[0,0,0,0],[3,2,0,1],[3,2,1,0]]}dot(e,t,o){return e[0]*t+e[1]*o}dot3(e,t,o,i){return e[0]*t+e[1]*o+e[2]*i}dot4(e,t,o,i,s){return e[0]*t+e[1]*o+e[2]*i+e[3]*s}noise(e,t){let o,i,s,a=.5*(Math.sqrt(3)-1),r=(e+t)*a,M=Math.floor(e+r),u=Math.floor(t+r),C=(3-Math.sqrt(3))/6,N=(M+u)*C,L=M-N,S=u-N,P=e-L,R=t-S,y,E;P>R?(y=1,E=0):(y=0,E=1);let w=P-y+C,D=R-E+C,x=P-1+2*C,A=R-1+2*C,b=M&255,T=u&255,n=this.perm[b+this.perm[T]]%12,l=this.perm[b+y+this.perm[T+E]]%12,c=this.perm[b+1+this.perm[T+1]]%12,h=.5-P*P-R*R;h<0?o=0:(h*=h,o=h*h*this.dot(this.grad3[n],P,R));let f=.5-w*w-D*D;f<0?i=0:(f*=f,i=f*f*this.dot(this.grad3[l],w,D));let m=.5-x*x-A*A;return m<0?s=0:(m*=m,s=m*m*this.dot(this.grad3[c],x,A)),70*(o+i+s)}noise3d(e,t,o){let i,s,a,r,u=(e+t+o)*.3333333333333333,C=Math.floor(e+u),N=Math.floor(t+u),L=Math.floor(o+u),S=1/6,P=(C+N+L)*S,R=C-P,y=N-P,E=L-P,w=e-R,D=t-y,x=o-E,A,b,T,n,l,c;w>=D?D>=x?(A=1,b=0,T=0,n=1,l=1,c=0):w>=x?(A=1,b=0,T=0,n=1,l=0,c=1):(A=0,b=0,T=1,n=1,l=0,c=1):D<x?(A=0,b=0,T=1,n=0,l=1,c=1):w<x?(A=0,b=1,T=0,n=0,l=1,c=1):(A=0,b=1,T=0,n=1,l=1,c=0);let h=w-A+S,f=D-b+S,m=x-T+S,d=w-n+2*S,g=D-l+2*S,v=x-c+2*S,z=w-1+3*S,B=D-1+3*S,_=x-1+3*S,U=C&255,G=N&255,I=L&255,O=this.perm[U+this.perm[G+this.perm[I]]]%12,q=this.perm[U+A+this.perm[G+b+this.perm[I+T]]]%12,de=this.perm[U+n+this.perm[G+l+this.perm[I+c]]]%12,ue=this.perm[U+1+this.perm[G+1+this.perm[I+1]]]%12,k=.6-w*w-D*D-x*x;k<0?i=0:(k*=k,i=k*k*this.dot3(this.grad3[O],w,D,x));let j=.6-h*h-f*f-m*m;j<0?s=0:(j*=j,s=j*j*this.dot3(this.grad3[q],h,f,m));let H=.6-d*d-g*g-v*v;H<0?a=0:(H*=H,a=H*H*this.dot3(this.grad3[de],d,g,v));let W=.6-z*z-B*B-_*_;return W<0?r=0:(W*=W,r=W*W*this.dot3(this.grad3[ue],z,B,_)),32*(i+s+a+r)}noise4d(e,t,o,i){let s=this.grad4,a=this.simplex,r=this.perm,M=(Math.sqrt(5)-1)/4,u=(5-Math.sqrt(5))/20,C,N,L,S,P,R=(e+t+o+i)*M,y=Math.floor(e+R),E=Math.floor(t+R),w=Math.floor(o+R),D=Math.floor(i+R),x=(y+E+w+D)*u,A=y-x,b=E-x,T=w-x,n=D-x,l=e-A,c=t-b,h=o-T,f=i-n,m=l>c?32:0,d=l>h?16:0,g=c>h?8:0,v=l>f?4:0,z=c>f?2:0,B=h>f?1:0,_=m+d+g+v+z+B,U=a[_][0]>=3?1:0,G=a[_][1]>=3?1:0,I=a[_][2]>=3?1:0,O=a[_][3]>=3?1:0,q=a[_][0]>=2?1:0,de=a[_][1]>=2?1:0,ue=a[_][2]>=2?1:0,k=a[_][3]>=2?1:0,j=a[_][0]>=1?1:0,H=a[_][1]>=1?1:0,W=a[_][2]>=1?1:0,Xe=a[_][3]>=1?1:0,Pe=l-U+u,Ee=c-G+u,we=h-I+u,De=f-O+u,Ce=l-q+2*u,Re=c-de+2*u,ye=h-ue+2*u,Ne=f-k+2*u,Ae=l-j+3*u,be=c-H+3*u,Ue=h-W+3*u,Ie=f-Xe+3*u,Le=l-1+4*u,Oe=c-1+4*u,Fe=h-1+4*u,Ve=f-1+4*u,$=y&255,K=E&255,J=w&255,ee=D&255,ht=r[$+r[K+r[J+r[ee]]]]%32,ft=r[$+U+r[K+G+r[J+I+r[ee+O]]]]%32,dt=r[$+q+r[K+de+r[J+ue+r[ee+k]]]]%32,ut=r[$+j+r[K+H+r[J+W+r[ee+Xe]]]]%32,pt=r[$+1+r[K+1+r[J+1+r[ee+1]]]]%32,te=.6-l*l-c*c-h*h-f*f;te<0?C=0:(te*=te,C=te*te*this.dot4(s[ht],l,c,h,f));let ie=.6-Pe*Pe-Ee*Ee-we*we-De*De;ie<0?N=0:(ie*=ie,N=ie*ie*this.dot4(s[ft],Pe,Ee,we,De));let se=.6-Ce*Ce-Re*Re-ye*ye-Ne*Ne;se<0?L=0:(se*=se,L=se*se*this.dot4(s[dt],Ce,Re,ye,Ne));let ae=.6-Ae*Ae-be*be-Ue*Ue-Ie*Ie;ae<0?S=0:(ae*=ae,S=ae*ae*this.dot4(s[ut],Ae,be,Ue,Ie));let oe=.6-Le*Le-Oe*Oe-Fe*Fe-Ve*Ve;return oe<0?P=0:(oe*=oe,P=oe*oe*this.dot4(s[pt],Le,Oe,Fe,Ve)),27*(C+N+L+S+P)}};var Te=class p extends V{constructor(e,t,o,i,s,a,r){super(),this.width=o!==void 0?o:512,this.height=i!==void 0?i:512,this.clear=!0,this.camera=t,this.scene=e,this.output=0,this._renderGBuffer=!0,this._visibilityCache=new Map,this.blendIntensity=1,this.pdRings=2,this.pdRadiusExponent=2,this.pdSamples=16,this.gtaoNoiseTexture=it(),this.pdNoiseTexture=this.generateNoise(),this.gtaoRenderTarget=new lt(this.width,this.height,{type:ot}),this.pdRenderTarget=this.gtaoRenderTarget.clone(),this.gtaoMaterial=new he({defines:Object.assign({},ne.defines),uniforms:fe.clone(ne.uniforms),vertexShader:ne.vertexShader,fragmentShader:ne.fragmentShader,blending:Q,depthTest:!1,depthWrite:!1}),this.gtaoMaterial.defines.PERSPECTIVE_CAMERA=this.camera.isPerspectiveCamera?1:0,this.gtaoMaterial.uniforms.tNoise.value=this.gtaoNoiseTexture,this.gtaoMaterial.uniforms.resolution.value.set(this.width,this.height),this.gtaoMaterial.uniforms.cameraNear.value=this.camera.near,this.gtaoMaterial.uniforms.cameraFar.value=this.camera.far,this.normalMaterial=new Wt,this.normalMaterial.blending=Q,this.pdMaterial=new he({defines:Object.assign({},ce.defines),uniforms:fe.clone(ce.uniforms),vertexShader:ce.vertexShader,fragmentShader:ce.fragmentShader,depthTest:!1,depthWrite:!1}),this.pdMaterial.uniforms.tDiffuse.value=this.gtaoRenderTarget.texture,this.pdMaterial.uniforms.tNoise.value=this.pdNoiseTexture,this.pdMaterial.uniforms.resolution.value.set(this.width,this.height),this.pdMaterial.uniforms.lumaPhi.value=10,this.pdMaterial.uniforms.depthPhi.value=2,this.pdMaterial.uniforms.normalPhi.value=3,this.pdMaterial.uniforms.radius.value=8,this.depthRenderMaterial=new he({defines:Object.assign({},le.defines),uniforms:fe.clone(le.uniforms),vertexShader:le.vertexShader,fragmentShader:le.fragmentShader,blending:Q}),this.depthRenderMaterial.uniforms.cameraNear.value=this.camera.near,this.depthRenderMaterial.uniforms.cameraFar.value=this.camera.far,this.copyMaterial=new he({uniforms:fe.clone(Y.uniforms),vertexShader:Y.vertexShader,fragmentShader:Y.fragmentShader,transparent:!0,depthTest:!1,depthWrite:!1,blendSrc:at,blendDst:_e,blendEquation:Se,blendSrcAlpha:st,blendDstAlpha:_e,blendEquationAlpha:Se}),this.blendMaterial=new he({uniforms:fe.clone(xe.uniforms),vertexShader:xe.vertexShader,fragmentShader:xe.fragmentShader,transparent:!0,depthTest:!1,depthWrite:!1,blending:Bt,blendSrc:at,blendDst:_e,blendEquation:Se,blendSrcAlpha:st,blendDstAlpha:_e,blendEquationAlpha:Se}),this.fsQuad=new Z(null),this.originalClearColor=new Gt,this.setGBuffer(s?s.depthTexture:void 0,s?s.normalTexture:void 0),a!==void 0&&this.updateGtaoMaterial(a),r!==void 0&&this.updatePdMaterial(r)}dispose(){this.gtaoNoiseTexture.dispose(),this.pdNoiseTexture.dispose(),this.normalRenderTarget.dispose(),this.gtaoRenderTarget.dispose(),this.pdRenderTarget.dispose(),this.normalMaterial.dispose(),this.pdMaterial.dispose(),this.copyMaterial.dispose(),this.depthRenderMaterial.dispose(),this.fsQuad.dispose()}get gtaoMap(){return this.pdRenderTarget.texture}setGBuffer(e,t){e!==void 0?(this.depthTexture=e,this.normalTexture=t,this._renderGBuffer=!1):(this.depthTexture=new jt,this.depthTexture.format=Ht,this.depthTexture.type=qt,this.normalRenderTarget=new lt(this.width,this.height,{minFilter:rt,magFilter:rt,type:ot,depthTexture:this.depthTexture}),this.normalTexture=this.normalRenderTarget.texture,this._renderGBuffer=!0);let o=this.normalTexture?1:0,i=this.depthTexture===this.normalTexture?"w":"x";this.gtaoMaterial.defines.NORMAL_VECTOR_TYPE=o,this.gtaoMaterial.defines.DEPTH_SWIZZLING=i,this.gtaoMaterial.uniforms.tNormal.value=this.normalTexture,this.gtaoMaterial.uniforms.tDepth.value=this.depthTexture,this.pdMaterial.defines.NORMAL_VECTOR_TYPE=o,this.pdMaterial.defines.DEPTH_SWIZZLING=i,this.pdMaterial.uniforms.tNormal.value=this.normalTexture,this.pdMaterial.uniforms.tDepth.value=this.depthTexture,this.depthRenderMaterial.uniforms.tDepth.value=this.normalRenderTarget.depthTexture}setSceneClipBox(e){e?(this.gtaoMaterial.needsUpdate=this.gtaoMaterial.defines.SCENE_CLIP_BOX!==1,this.gtaoMaterial.defines.SCENE_CLIP_BOX=1,this.gtaoMaterial.uniforms.sceneBoxMin.value.copy(e.min),this.gtaoMaterial.uniforms.sceneBoxMax.value.copy(e.max)):(this.gtaoMaterial.needsUpdate=this.gtaoMaterial.defines.SCENE_CLIP_BOX===0,this.gtaoMaterial.defines.SCENE_CLIP_BOX=0)}updateGtaoMaterial(e){e.radius!==void 0&&(this.gtaoMaterial.uniforms.radius.value=e.radius),e.distanceExponent!==void 0&&(this.gtaoMaterial.uniforms.distanceExponent.value=e.distanceExponent),e.thickness!==void 0&&(this.gtaoMaterial.uniforms.thickness.value=e.thickness),e.distanceFallOff!==void 0&&(this.gtaoMaterial.uniforms.distanceFallOff.value=e.distanceFallOff,this.gtaoMaterial.needsUpdate=!0),e.scale!==void 0&&(this.gtaoMaterial.uniforms.scale.value=e.scale),e.samples!==void 0&&e.samples!==this.gtaoMaterial.defines.SAMPLES&&(this.gtaoMaterial.defines.SAMPLES=e.samples,this.gtaoMaterial.needsUpdate=!0),e.screenSpaceRadius!==void 0&&(e.screenSpaceRadius?1:0)!==this.gtaoMaterial.defines.SCREEN_SPACE_RADIUS&&(this.gtaoMaterial.defines.SCREEN_SPACE_RADIUS=e.screenSpaceRadius?1:0,this.gtaoMaterial.needsUpdate=!0)}updatePdMaterial(e){let t=!1;e.lumaPhi!==void 0&&(this.pdMaterial.uniforms.lumaPhi.value=e.lumaPhi),e.depthPhi!==void 0&&(this.pdMaterial.uniforms.depthPhi.value=e.depthPhi),e.normalPhi!==void 0&&(this.pdMaterial.uniforms.normalPhi.value=e.normalPhi),e.radius!==void 0&&e.radius!==this.radius&&(this.pdMaterial.uniforms.radius.value=e.radius),e.radiusExponent!==void 0&&e.radiusExponent!==this.pdRadiusExponent&&(this.pdRadiusExponent=e.radiusExponent,t=!0),e.rings!==void 0&&e.rings!==this.pdRings&&(this.pdRings=e.rings,t=!0),e.samples!==void 0&&e.samples!==this.pdSamples&&(this.pdSamples=e.samples,t=!0),t&&(this.pdMaterial.defines.SAMPLES=this.pdSamples,this.pdMaterial.defines.SAMPLE_VECTORS=Qe(this.pdSamples,this.pdRings,this.pdRadiusExponent),this.pdMaterial.needsUpdate=!0)}render(e,t,o){switch(this._renderGBuffer&&(this.overrideVisibility(),this.renderOverride(e,this.normalMaterial,this.normalRenderTarget,7829503,1),this.restoreVisibility()),this.gtaoMaterial.uniforms.cameraNear.value=this.camera.near,this.gtaoMaterial.uniforms.cameraFar.value=this.camera.far,this.gtaoMaterial.uniforms.cameraProjectionMatrix.value.copy(this.camera.projectionMatrix),this.gtaoMaterial.uniforms.cameraProjectionMatrixInverse.value.copy(this.camera.projectionMatrixInverse),this.gtaoMaterial.uniforms.cameraWorldMatrix.value.copy(this.camera.matrixWorld),this.renderPass(e,this.gtaoMaterial,this.gtaoRenderTarget,16777215,1),this.pdMaterial.uniforms.cameraProjectionMatrixInverse.value.copy(this.camera.projectionMatrixInverse),this.renderPass(e,this.pdMaterial,this.pdRenderTarget,16777215,1),this.output){case p.OUTPUT.Off:break;case p.OUTPUT.Diffuse:this.copyMaterial.uniforms.tDiffuse.value=o.texture,this.copyMaterial.blending=Q,this.renderPass(e,this.copyMaterial,this.renderToScreen?null:t);break;case p.OUTPUT.AO:this.copyMaterial.uniforms.tDiffuse.value=this.gtaoRenderTarget.texture,this.copyMaterial.blending=Q,this.renderPass(e,this.copyMaterial,this.renderToScreen?null:t);break;case p.OUTPUT.Denoise:this.copyMaterial.uniforms.tDiffuse.value=this.pdRenderTarget.texture,this.copyMaterial.blending=Q,this.renderPass(e,this.copyMaterial,this.renderToScreen?null:t);break;case p.OUTPUT.Depth:this.depthRenderMaterial.uniforms.cameraNear.value=this.camera.near,this.depthRenderMaterial.uniforms.cameraFar.value=this.camera.far,this.renderPass(e,this.depthRenderMaterial,this.renderToScreen?null:t);break;case p.OUTPUT.Normal:this.copyMaterial.uniforms.tDiffuse.value=this.normalRenderTarget.texture,this.copyMaterial.blending=Q,this.renderPass(e,this.copyMaterial,this.renderToScreen?null:t);break;case p.OUTPUT.Default:this.copyMaterial.uniforms.tDiffuse.value=o.texture,this.copyMaterial.blending=Q,this.renderPass(e,this.copyMaterial,this.renderToScreen?null:t),this.blendMaterial.uniforms.intensity.value=this.blendIntensity,this.blendMaterial.uniforms.tDiffuse.value=this.pdRenderTarget.texture,this.renderPass(e,this.blendMaterial,this.renderToScreen?null:t);break;default:console.warn("THREE.GTAOPass: Unknown output type.")}}renderPass(e,t,o,i,s){e.getClearColor(this.originalClearColor);let a=e.getClearAlpha(),r=e.autoClear;e.setRenderTarget(o),e.autoClear=!1,i!=null&&(e.setClearColor(i),e.setClearAlpha(s||0),e.clear()),this.fsQuad.material=t,this.fsQuad.render(e),e.autoClear=r,e.setClearColor(this.originalClearColor),e.setClearAlpha(a)}renderOverride(e,t,o,i,s){e.getClearColor(this.originalClearColor);let a=e.getClearAlpha(),r=e.autoClear;e.setRenderTarget(o),e.autoClear=!1,i=t.clearColor||i,s=t.clearAlpha||s,i!=null&&(e.setClearColor(i),e.setClearAlpha(s||0),e.clear()),this.scene.overrideMaterial=t,e.render(this.scene,this.camera),this.scene.overrideMaterial=null,e.autoClear=r,e.setClearColor(this.originalClearColor),e.setClearAlpha(a)}setSize(e,t){this.width=e,this.height=t,this.gtaoRenderTarget.setSize(e,t),this.normalRenderTarget.setSize(e,t),this.pdRenderTarget.setSize(e,t),this.gtaoMaterial.uniforms.resolution.value.set(e,t),this.gtaoMaterial.uniforms.cameraProjectionMatrix.value.copy(this.camera.projectionMatrix),this.gtaoMaterial.uniforms.cameraProjectionMatrixInverse.value.copy(this.camera.projectionMatrixInverse),this.pdMaterial.uniforms.resolution.value.set(e,t),this.pdMaterial.uniforms.cameraProjectionMatrixInverse.value.copy(this.camera.projectionMatrixInverse)}overrideVisibility(){let e=this.scene,t=this._visibilityCache;e.traverse(function(o){t.set(o,o.visible),(o.isPoints||o.isLine)&&(o.visible=!1)})}restoreVisibility(){let e=this.scene,t=this._visibilityCache;e.traverse(function(o){let i=t.get(o);o.visible=i}),t.clear()}generateNoise(e=64){let t=new Me,o=e*e*4,i=new Uint8Array(o);for(let a=0;a<e;a++)for(let r=0;r<e;r++){let M=a,u=r;i[(a*e+r)*4]=(t.noise(M,u)*.5+.5)*255,i[(a*e+r)*4+1]=(t.noise(M+e,u)*.5+.5)*255,i[(a*e+r)*4+2]=(t.noise(M,u+e)*.5+.5)*255,i[(a*e+r)*4+3]=(t.noise(M+e,u+e)*.5+.5)*255}let s=new kt(i,e,e,Zt,Qt);return s.wrapS=nt,s.wrapT=nt,s.needsUpdate=!0,s}};Te.OUTPUT={Off:-1,Default:0,Diffuse:1,Depth:2,Normal:3,AO:4,Denoise:5};import{ColorManagement as Xt,RawShaderMaterial as Yt,UniformsUtils as $t,LinearToneMapping as Kt,ReinhardToneMapping as Jt,CineonToneMapping as ei,AgXToneMapping as ti,ACESFilmicToneMapping as ii,NeutralToneMapping as si,SRGBTransfer as ai}from"three";var ct={name:"OutputShader",uniforms:{tDiffuse:{value:null},toneMappingExposure:{value:1}},vertexShader:`
		precision highp float;

		uniform mat4 modelViewMatrix;
		uniform mat4 projectionMatrix;

		attribute vec3 position;
		attribute vec2 uv;

		varying vec2 vUv;

		void main() {

			vUv = uv;
			gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );

		}`,fragmentShader:`
	
		precision highp float;

		uniform sampler2D tDiffuse;

		#include <tonemapping_pars_fragment>
		#include <colorspace_pars_fragment>

		varying vec2 vUv;

		void main() {

			gl_FragColor = texture2D( tDiffuse, vUv );

			// tone mapping

			#ifdef LINEAR_TONE_MAPPING

				gl_FragColor.rgb = LinearToneMapping( gl_FragColor.rgb );

			#elif defined( REINHARD_TONE_MAPPING )

				gl_FragColor.rgb = ReinhardToneMapping( gl_FragColor.rgb );

			#elif defined( CINEON_TONE_MAPPING )

				gl_FragColor.rgb = CineonToneMapping( gl_FragColor.rgb );

			#elif defined( ACES_FILMIC_TONE_MAPPING )

				gl_FragColor.rgb = ACESFilmicToneMapping( gl_FragColor.rgb );

			#elif defined( AGX_TONE_MAPPING )

				gl_FragColor.rgb = AgXToneMapping( gl_FragColor.rgb );

			#elif defined( NEUTRAL_TONE_MAPPING )

				gl_FragColor.rgb = NeutralToneMapping( gl_FragColor.rgb );

			#endif

			// color space

			#ifdef SRGB_TRANSFER

				gl_FragColor = sRGBTransferOETF( gl_FragColor );

			#endif

		}`};var qe=class extends V{constructor(){super();let e=ct;this.uniforms=$t.clone(e.uniforms),this.material=new Yt({name:e.name,uniforms:this.uniforms,vertexShader:e.vertexShader,fragmentShader:e.fragmentShader}),this.fsQuad=new Z(this.material),this._outputColorSpace=null,this._toneMapping=null}render(e,t,o){this.uniforms.tDiffuse.value=o.texture,this.uniforms.toneMappingExposure.value=e.toneMappingExposure,(this._outputColorSpace!==e.outputColorSpace||this._toneMapping!==e.toneMapping)&&(this._outputColorSpace=e.outputColorSpace,this._toneMapping=e.toneMapping,this.material.defines={},Xt.getTransfer(this._outputColorSpace)===ai&&(this.material.defines.SRGB_TRANSFER=""),this._toneMapping===Kt?this.material.defines.LINEAR_TONE_MAPPING="":this._toneMapping===Jt?this.material.defines.REINHARD_TONE_MAPPING="":this._toneMapping===ei?this.material.defines.CINEON_TONE_MAPPING="":this._toneMapping===ii?this.material.defines.ACES_FILMIC_TONE_MAPPING="":this._toneMapping===ti?this.material.defines.AGX_TONE_MAPPING="":this._toneMapping===si&&(this.material.defines.NEUTRAL_TONE_MAPPING=""),this.material.needsUpdate=!0),this.renderToScreen===!0?(e.setRenderTarget(null),this.fsQuad.render(e)):(e.setRenderTarget(t),this.clear&&e.clear(e.autoClearColor,e.autoClearDepth,e.autoClearStencil),this.fsQuad.render(e))}dispose(){this.material.dispose(),this.fsQuad.dispose()}};export{je as EffectComposer,Te as GTAOPass,qe as OutputPass,Be as RGBELoader,He as RenderPass,ze as RoomEnvironment};
