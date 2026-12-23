"""Draws the version on the app icon: a pill at the bottom of the rounded square, «0.34.1».
Writes build-icons/icon.png (1024, Windows) and build-icons/icon.icns (macOS) from launcher/icon-1024.png."""
import json, os, subprocess, sys, tempfile
from PIL import Image, ImageDraw, ImageFont

here = os.path.dirname(os.path.abspath(__file__))
root = os.path.dirname(here)
pkg = json.load(open(os.path.join(root, 'package.json')))
version = pkg['version'].split('-')[0]  # a trial's «-test.1» would not fit
# Programs built from other branches carry a name tag on top (CHECK, NEXT) in their own colour.
label, label_rgb = pkg.get('iconLabel'), tuple(pkg.get('iconLabelColor', [62, 242, 200]))
out = os.path.join(root, 'build-icons')
os.makedirs(out, exist_ok=True)

img = Image.open(os.path.join(here, 'icon-1024.png')).convert('RGBA')
d = ImageDraw.Draw(img)
font = None
for f in ('/System/Library/Fonts/SFNSMono.ttf', '/System/Library/Fonts/Menlo.ttc', '/System/Library/Fonts/Helvetica.ttc'):
    try:
        font = ImageFont.truetype(f, 104); break
    except OSError:
        pass
font = font or ImageFont.load_default()
try:
    font.set_variation_by_name('Bold')
except Exception:
    pass
box = d.textbbox((0, 0), version, font=font)
tw, th = box[2] - box[0], box[3] - box[1]
pw, ph = tw + 90, th + 56
x0, y0 = 512 - pw // 2, 905 - ph  # inside the rounded square (100..924)
d.rounded_rectangle((x0, y0, x0 + pw, y0 + ph), radius=ph // 2, fill=(255, 210, 122, 255), outline=(6, 10, 14, 255), width=8)
d.text((512 - tw // 2 - box[0], y0 + (ph - th) // 2 - box[1]), version, font=font, fill=(6, 10, 14, 255))
if label:
    box = d.textbbox((0, 0), label, font=font)
    tw, th = box[2] - box[0], box[3] - box[1]
    pw, ph = tw + 90, th + 56
    x0, y0 = 512 - pw // 2, 125
    d.rounded_rectangle((x0, y0, x0 + pw, y0 + ph), radius=ph // 2, fill=(*label_rgb, 255), outline=(6, 10, 14, 255), width=8)
    d.text((512 - tw // 2 - box[0], y0 + (ph - th) // 2 - box[1]), label, font=font, fill=(6, 10, 14, 255))
png = os.path.join(out, 'icon.png')
img.save(png)

iconset = tempfile.mkdtemp(suffix='.iconset')
for s in (16, 32, 128, 256, 512):
    img.resize((s, s), Image.LANCZOS).save(os.path.join(iconset, f'icon_{s}x{s}.png'))
    img.resize((s * 2, s * 2), Image.LANCZOS).save(os.path.join(iconset, f'icon_{s}x{s}@2x.png'))
subprocess.run(['iconutil', '-c', 'icns', iconset, '-o', os.path.join(out, 'icon.icns')], check=True)
print(f'icon with version {version}: {out}')
