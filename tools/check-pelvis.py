"""Check the actual generated posterior geometry and the three shipped JPEGs."""
from collections import Counter
from pathlib import Path
import json
import math
from PIL import Image

ROOT=Path(__file__).resolve().parents[1]
body=json.loads((ROOT/'public/body.json').read_text())
points=list(zip(*[iter(body['pos'])]*3))
markers=body['pelvis']['posterior']
centre=markers['center']; ring=markers['rim']; inner=markers['inner']
assert len(set(ring+inner+[centre]))==17
near=set(ring+inner+[centre])
triangles=[f for f in body['faces'] if near.intersection(f)]


def sub(a,b):return [x-y for x,y in zip(a,b)]
def dot(a,b):return sum(x*y for x,y in zip(a,b))
def unit(a):return [v/math.hypot(*a) for v in a]
def cross(a,b):return [a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]]
# Topological closure, not a dark hole cut through the mesh.
edges=Counter(tuple(sorted((v,f[(i+1)%len(f)]))) for f in body['faces'] for i,v in enumerate(f))
assert all(edges[e]==2 for e in edges if near.intersection(e)), 'Posterior mesh boundary is not welded'
for style,meta in body['bodyStyles'].items():
    p=points.copy()
    if style!='standard':
        morph=json.loads((ROOT/meta['url']).read_text())
        for i,d in zip(morph['idx'],zip(*[iter(morph['d'])]*3)):p[i]=tuple(x+y for x,y in zip(p[i],d))
    side=unit(sub(p[markers['left']],p[markers['right']]))
    along=unit(sub(p[markers['front']],p[markers['back']]))
    outward=unit(cross(side,along)); c=p[centre]
    height=[1000*dot(sub(p[v],c),outward) for v in ring]
    core=[1000*dot(sub(p[v],c),outward) for v in inner]
    assert min(height)>1.0 and max(height)<2.3 and max(core)<min(height)-.5, (style,height,core)
    for f in triangles:
        for k in range(1,len(f)-1):
            a,b=sub(p[f[k]],p[f[0]]),sub(p[f[k+1]],p[f[0]])
            assert dot(cross(a,b),outward)>1e-9,(style,'inverted posterior ring',f)
    print(style,'closed margin relief',round(min(height),2),'to',round(max(height),2),'mm')

# Match both UV coordinates on the SAME physical posterior edge, using subpixel bilinear
# filtering and measurements on the final compressed image as well as the source atlas.
def uvpx(t):return [2048*t[0]-.5,2048*(1-t[1])-.5]
seams,seen=[],{}
for f,uv in zip(body['faces'],body['uvs']):
    for i,a in enumerate(f):
        b=f[(i+1)%len(f)]
        if max(abs(points[a][0]),abs(points[b][0]))>.025 or max(points[a][2],points[b][2])>.006:continue
        if min(points[a][1],points[b][1])<-.10 or max(points[a][1],points[b][1])>.075:continue
        lo,hi=uvpx(uv[i]),uvpx(uv[(i+1)%len(f)])
        if a>b:a,b=b,a;lo,hi=hi,lo
        if (a,b) in seen:
            l,r=seen[a,b]
            if math.dist(l,lo)>4 or math.dist(r,hi)>4:
                for t in (.1,.25,.4,.5,.6,.75,.9):
                    seams.append(([x+(y-x)*t for x,y in zip(l,r)],[x+(y-x)*t for x,y in zip(lo,hi)]))
        else:seen[a,b]=(lo,hi)
assert len(seams)>50

def sample(im,p):
    x,y=int(p[0]),int(p[1]);u,v=p[0]-x,p[1]-y
    return [sum(w*im.getpixel((xx,yy))[k] for xx,yy,w in
                ((x,y,(1-u)*(1-v)),(x+1,y,u*(1-v)),(x,y+1,(1-u)*v),(x+1,y+1,u*v))) for k in range(3)]

for tone,name in [('asian','lightskinned_female_diffuse3'),('caucasian','lightskinned_female_diffuse'),('african','darkskinned_female_diffuse')]:
    base=Image.open(ROOT/'tools/makehuman/skins'/('young_'+name+'.png')).convert('RGB')
    base.paste(Image.open(ROOT/'tools/makehuman/adult_female_genitalia_remapped'/(tone+'-atlas-region.png')),(0,1152))
    final=Image.open(ROOT/'public/skins'/(tone+'.jpg')).convert('RGB')
    def p95(im):
        vals=sorted(math.dist(sample(im,a),sample(im,b))/math.sqrt(3) for a,b in seams)
        return vals[int(.95*(len(vals)-1))]
    before,after=p95(base),p95(final)
    print(tone,'posterior seam P95 RGB error',round(before,1),'→',round(after,1),'levels (0–255)')
    assert after<7 and after<.72*before,(tone,before,after)
print('ok')
