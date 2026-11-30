"""Bake topstitch relief along the garment's open hems. Run after build-body.mjs."""
import json
import math
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
body = json.loads((ROOT / "public/body.json").read_text())
garment = body["garment"]
positions = body["pos"]
bind = garment["bind"]
fitted = []
for i in range(0, len(bind), 9):
    ids, weights, offset = bind[i:i + 3], bind[i + 3:i + 6], bind[i + 6:i + 9]
    fitted.append([sum(positions[v * 3 + axis] * w for v, w in zip(ids, weights)) + offset[axis]
                   for axis in range(3)])

size = 2048
scale = size * 2
edges = {}
for face, uvs in zip(garment["faces"], garment["uvs"]):
    pixels = [(u * scale, (1 - v) * scale) for u, v in uvs]
    center = [sum(point[k] for point in pixels) / len(face) for k in range(2)]
    for i, a in enumerate(face):
        j = (i + 1) % len(face)
        b = face[j]
        edges.setdefault(tuple(sorted((a, b))), []).append((a, b, pixels[i], pixels[j], center))

boundary = {edge[0]: edge for uses in edges.values() if len(uses) == 1 for edge in uses}
height = Image.new("L", (scale, scale), 128)
draw = ImageDraw.Draw(height)
while boundary:
    start = vertex = next(iter(boundary))
    travelled = 0.0
    while vertex in boundary:
        a, vertex, p, q, center = boundary.pop(vertex)
        length = math.dist(fitted[a], fitted[vertex])
        uv_length = math.dist(p, q)
        if min(length, uv_length) < 1e-8:
            continue
        tx, ty = (q[0] - p[0]) / uv_length, (q[1] - p[1]) / uv_length
        inward = math.copysign(1, -ty * (center[0] - p[0]) + tx * (center[1] - p[1]))
        density = uv_length / length
        x = p[0] - ty * inward * density * .0024
        y = p[1] + tx * inward * density * .0024
        # A 3.0 mm pitch with a recessed needle hole at each end.
        for stitch in range(math.floor(travelled / .003), math.ceil((travelled + length) / .003)):
            begin = max(0, stitch * .003 - travelled) * density
            end = min(length, stitch * .003 + .00225 - travelled) * density
            if end <= begin:
                continue
            line = (x + tx * begin, y + ty * begin, x + tx * end, y + ty * end)
            draw.line(line, fill=72, width=max(1, round(density * .00090)))
            draw.line(line, fill=220, width=max(1, round(density * .00052)))
        travelled += length
    assert vertex == start, "Open hem traversal failed. Check garment face winding."

height = height.resize((size, size), Image.Resampling.LANCZOS)
def slope(x, y):
    return ImageChops.subtract(ImageChops.offset(height, x, y), ImageChops.offset(height, -x, -y),
                               scale=1.25, offset=128)

result = Image.merge("RGB", (slope(1, 0), slope(0, -1), height)).quantize(
    256, method=Image.Quantize.FASTOCTREE, dither=Image.Dither.NONE)
assert result.convert("RGB").getpixel((0, 0)) == (128, 128, 128), "Flat cloth must have zero seam relief."
file = ROOT / "public/garments/bikinibra2_stitches.png"
result.save(file, optimize=True)
print(f"{file.name}: {result.width} px, {file.stat().st_size:,} bytes")
