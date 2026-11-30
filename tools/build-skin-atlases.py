"""Rebuild the hm08 skin atlases after build-body.mjs. Match the posterior UV
seams in physical surface coordinates, using each skin's own adjacent albedo."""
import json
import math
from collections import defaultdict
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parents[1]
DONOR = ROOT / "tools/makehuman"
PATCH = DONOR / "adult_female_genitalia_remapped"
SIZE = 2048


def smooth(a, b, x):
    t = min(1, max(0, (x-a)/(b-a)))
    return t*t*(3-2*t)


def unit(v):
    length = math.sqrt(sum(x*x for x in v))
    return [x/length for x in v]


def xyz_pixels(body):
    p = list(zip(*[iter(body["pos"])]*3))
    marks = body["pelvis"]["posterior"]
    origin = p[marks["center"]]
    lateral = unit([a-b for a,b in zip(p[marks["left"]],p[marks["right"]])])
    tangent = unit([a-b for a,b in zip(p[marks["front"]],p[marks["back"]])])
    coords, samples = {}, {}
    used = Image.new("1", (SIZE,SIZE)); draw = ImageDraw.Draw(used)
    for face, uv in zip(body["faces"],body["uvs"]):
        tex = [(SIZE*u,SIZE*(1-v)) for u,v in uv]
        verts = [p[i] for i in face]
        if (min(v[0] for v in verts)>.055 or max(v[0] for v in verts)<-.055 or
            min(v[2] for v in verts)>.018 or min(v[1] for v in verts)>.105 or max(v[1] for v in verts)<-.12):
            draw.polygon(tex,fill=1)
            continue
        for k in range(1,len(face)-1):
            a,b,c = tex[0],tex[k],tex[k+1]
            va,vb,vc = verts[0],verts[k],verts[k+1]
            ux,uy=b[0]-a[0],b[1]-a[1]; vx,vy=c[0]-a[0],c[1]-a[1]
            det=ux*vy-uy*vx
            if abs(det)<1e-8: continue
            for y in range(max(0,math.ceil(min(a[1],b[1],c[1])-.5)),min(SIZE-1,math.floor(max(a[1],b[1],c[1])-.5))+1):
                for x in range(max(0,math.ceil(min(a[0],b[0],c[0])-.5)),min(SIZE-1,math.floor(max(a[0],b[0],c[0])-.5))+1):
                    dx,dy=x+.5-a[0],y+.5-a[1]; u=(dx*vy-dy*vx)/det; v=(ux*dy-uy*dx)/det
                    if min(u,v,1-u-v)<-1e-6:continue
                    X,Y,Z = tuple(va[j]+u*(vb[j]-va[j])+v*(vc[j]-va[j]) for j in range(3))
                    if abs(X)>.052 or Z>.014 or Y<-.115 or Y>.095:continue
                    if .020<abs(X)<.050:
                        # Do not let the denser UV island bias the surrounding skin sample.
                        samples.setdefault((round(X/.003),round(Y/.003),round(Z/.003)),(x,y,Y,Z))
                    weight=(1-smooth(.003,.033,abs(X)))*(1-smooth(.048,.094,Y))*(1-smooth(origin[2]+.012,origin[2]+.033,Z))
                    if weight<=0:continue
                    q=(X-origin[0],Y-origin[1],Z-origin[2])
                    cross=sum(q[j]*lateral[j] for j in range(3))
                    along=sum(q[j]*tangent[j] for j in range(3))
                    coords[x,y]=(X,Y,Z,weight,math.hypot(cross/.0048,along/.0072))
    return coords,list(samples.values()),used


def harmonize(atlas, coords, samples, used):
    source=atlas.load(); blur=atlas.filter(ImageFilter.GaussianBlur(2.3)).load()
    # Pool local, camera-independent surface samples by height and fore/aft position.
    guides=defaultdict(list)
    for sx,sy,Y,Z in samples:
        guides[round(Y/.008),round(Z/.008)].append(source[sx,sy])
    guides={k:tuple(sum(p[c] for p in vs)/len(vs) for c in range(3)) for k,vs in guides.items()}
    cache={}
    def guide(Y,Z):
        key=(round(Y/.0025),round(Z/.0025))
        if key not in cache:
            y,z=key[0]*.0025,key[1]*.0025
            refs=[(math.exp(-((gy*.008-y)/.019)**2-((gz*.008-z)/.028)**2),rgb) for (gy,gz),rgb in guides.items()]
            w=sum(k for k,_ in refs)
            cache[key]=tuple(sum(k*rgb[c] for k,rgb in refs)/w for c in range(3))
        return cache[key]
    out=atlas.copy(); pixels=out.load()
    for (x,y),(X,Y,Z,weight,radius) in coords.items():
        base=guide(Y,Z); crease=math.exp(-(X/.0058)**2); rim=math.exp(-.97*radius**2)
        # Leave a gently pigmented closed margin. Most of the fold's shading comes
        # from its real normals, so the same dark stripe is not baked in twice.
        density=(.070*crease+.070*rim,.084*crease+.145*rim,.088*crease+.130*rim)
        rgb=source[x,y]; low=blur[x,y]
        pixels[x,y]=tuple(max(0,min(255,round((1-weight)*rgb[c]+weight*(base[c]*(1-density[c])+(.13+.33*smooth(.001,.009,abs(X)))*(rgb[c]-low[c]))))) for c in range(3))
    # Pad only unused atlas gutter. Bilinear filtering and mipmaps can otherwise
    # pull the old, dark edge back into the repaired UV seam.
    occupied=used.load(); visited=set(coords); frontier=list(coords)
    for _ in range(6):
        next_edge=[]
        for x,y in frontier:
            for X,Y in ((x-1,y),(x+1,y),(x,y-1),(x,y+1)):
                if 0<=X<SIZE and 0<=Y<SIZE and (X,Y) not in visited and not occupied[X,Y]:
                    pixels[X,Y]=pixels[x,y];visited.add((X,Y));next_edge.append((X,Y))
        frontier=next_edge
    return out


body=json.loads((ROOT/"public/body.json").read_text())
coords,samples,used=xyz_pixels(body)
if len(samples)<100 or len(coords)<3000: raise ValueError("Posterior UV/body correspondence is missing")
for tone,name in [("asian","lightskinned_female_diffuse3"),("caucasian","lightskinned_female_diffuse"),("african","darkskinned_female_diffuse")]:
    base=Image.open(DONOR/"skins"/f"young_{name}.png").convert("RGB")
    patch=Image.open(PATCH/f"{tone}-atlas-region.png")
    if base.size!=(SIZE,SIZE) or patch.size!=(272,544): raise ValueError("Recheck source atlas and pelvic UVs")
    base.paste(patch,(0,1152))
    harmonize(base,coords,samples,used).save(ROOT/"public/skins"/f"{tone}.jpg",quality=95,optimize=True)
print(f"Matched {len(coords)} posterior texels from {len(samples)} adjacent surface samples in each of three skin tones")
