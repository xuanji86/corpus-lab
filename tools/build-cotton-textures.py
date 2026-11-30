"""Rebuild the cotton set's textures from the official MakeHuman Underwear 01 pack (CC0):
  https://files.makehumancommunity.org/asset_packs/underwear01/underwear01_cc0.zip
  sha256 8c3b51cf18d26ea096cb92b79a7a379d1a00273ef029b5779715486180fd47d5
Unzip it, then:   python3 tools/build-cotton-textures.py <unzipped>/clothes
Needs Pillow with WebP. The 4096 px originals become 2048 px WebP under their own names: the
print as is, the bump (height) map as the tangent-space normal map the garment shaders read."""
import sys
from pathlib import Path
from PIL import Image, ImageFilter

OUT = Path(__file__).resolve().parents[1] / "public/garments"
SIZE = 2048
# Normal tilt per unit of height change (0..1) across one 2048 px texel.
STRENGTH = .5
SETS = {"cotton-top": ("wolgade_female_top_01", "f_top_01"),
        "cotton-briefs": ("wolgade_female_panties_01", "f_panties_01")}


def normal_map(height):
    # Sobel slopes (sum of weights 8, heights 0..255) -> 128 -/+ 127*STRENGTH*slope. The image's y runs
    # down the texture's v, so green takes the downward slope and red the negated rightward one
    # (Pillow flips a kernel vertically before applying it).
    scale = 8 * 255 / (127 * STRENGTH)
    red = height.filter(ImageFilter.Kernel((3, 3), [1, 0, -1, 2, 0, -2, 1, 0, -1], scale, 128))
    green = height.filter(ImageFilter.Kernel((3, 3), [1, 2, 1, 0, 0, 0, -1, -2, -1], scale, 128))
    return Image.merge("RGB", (red, green, Image.new("L", height.size, 255)))


def main(source):
    # Height rising to the right tilts the normal left; rising down the image (v falling) tilts it up.
    right, down = Image.new("L", (8, 8)), Image.new("L", (8, 8))
    right.putdata([20 * (i % 8) for i in range(64)]); down.putdata([20 * (i // 8) for i in range(64)])
    assert normal_map(right).getpixel((4, 4))[0] < 124 and normal_map(down).getpixel((4, 4))[1] > 132
    for out, (folder, name) in SETS.items():
        src, dst = Path(source) / folder, OUT / out
        dst.mkdir(parents=True, exist_ok=True)
        print_ = Image.open(src / f"{name}_diffuse.png").convert("RGB").resize((SIZE, SIZE), Image.LANCZOS)
        print_.save(dst / f"{name}_diffuse.webp", quality=88, method=6)
        height = Image.open(src / f"{name}_bump.png").convert("L").resize((SIZE, SIZE), Image.BOX)
        normal_map(height).save(dst / f"{name}_bump.webp", lossless=True, method=6)
        for f in sorted(dst.iterdir()):
            print(f, f.stat().st_size)


if __name__ == "__main__":
    main(sys.argv[1])
