"""Render the Sparky halftone sphere SVG to high-res PNG using Pillow.
The SVG path draws rectangles of various widths arranged in a circular pattern."""

import re
from PIL import Image, ImageDraw

# Read the SVG
with open(r'C:\Users\Lenovo\Downloads\Sparkyxxxx\Website\logo.svg', 'r') as f:
    content = f.read()

# Extract path data from <path> element only
path_match = re.search(r'<path[^>]*d="([^"]+)"', content)
raw_path = path_match.group(1)
print(f"Path length: {len(raw_path)} chars")

# Parse all rectangles: pattern M x y h width v height h -width z
rects = re.findall(r'M(\d+)\s+(\d+)h(\d+)v(\d+)h(-?\d+)z', raw_path)
print(f"Found {len(rects)} rectangles")

# Render at 1024x1024 (viewBox is 600x600)
target = 1024
scale = target / 600

img = Image.new('RGBA', (target, target), (0, 0, 0, 0))
draw = ImageDraw.Draw(img)

color = '#00B2FF'
for x_str, y_str, w_str, h_str, _ in rects:
    x = int(x_str)
    y = int(y_str)
    w = int(w_str)
    h = abs(int(h_str))
    x1 = int(x * scale)
    y1 = int(y * scale)
    x2 = int((x + w) * scale)
    y2 = int((y + h) * scale)
    draw.rectangle([x1, y1, x2 - 1, y2 - 1], fill=color)

out = r'C:\Users\Lenovo\Downloads\Sparkyxxxx\t3code-main\t3code-main\assets\prod\sphere-1024.png'
img.save(out, 'PNG')
print(f"\nSaved {out} ({img.size})")

# Verify
pixels = list(img.getdata())
opaque = sum(1 for p in pixels if p[3] > 0)
print(f"Opaque pixels: {opaque}/{len(pixels)} ({100*opaque/len(pixels):.1f}%)")
center = img.getpixel((target//2, target//2))
print(f"Center pixel: RGB{center[:3]}")
