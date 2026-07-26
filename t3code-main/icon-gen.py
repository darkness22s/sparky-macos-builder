#!/usr/bin/env python3
"""Generate Sparky brand icons from the yellow lightning bolt logo."""

from PIL import Image, ImageDraw
import io
import os

SIZE = 1024
s = SIZE / 128

# Create base 1024x1024 image with transparency
img = Image.new('RGBA', (SIZE, SIZE), (0, 0, 0, 0))
draw = ImageDraw.Draw(img)

# Rounded rectangle background (#F5B301)
rx = 24 * s
draw.rounded_rectangle([0, 0, SIZE-1, SIZE-1], radius=rx, fill='#F5B301')

# Lightning bolt path (scaled by 8x from 128x128 viewBox)
# SVG path: M72 12 29 69h29l-6 47 48-63H71l1-41Z
# Already verified correct in the SVG spec
path_points = [
    (72, 12),    # M start
    (29, 69),    # L (implicit after M)
    (58, 69),    # h29 relative
    (52, 116),   # l-6 47 relative
    (100, 53),   # l48-63 relative  
    (71, 53),    # H71 absolute
    (72, 12),    # l1-41 relative → back to start
]
scaled = [(int(x * s), int(y * s)) for x, y in path_points]
draw.polygon(scaled, fill='#171717')

# Save base 1024x1024 PNG
repo = r'C:\Users\Lenovo\Downloads\Sparkyxxxx\t3code-main\t3code-main'
base_png = os.path.join(repo, 'assets', 'prod', 'logo-1024.png')
img.save(base_png, 'PNG')
print(f'Saved {base_png}')

# Generate all required sizes
sizes = {
    # Size: (filename)
    'macos': {1024: 'sparky-macos-1024.png'},
    'universal': {1024: 'sparky-universal-1024.png'},
    'ios': {1024: 'sparky-ios-1024.png'},
    'favicon-16': {16: 'sparky-web-favicon-16x16.png'},
    'favicon-32': {32: 'sparky-web-favicon-32x32.png'},
    'apple-touch': {180: 'sparky-web-apple-touch-180.png'},
    'favicon-ico': {16: 'sparky-web-favicon.ico'},
    'windows-ico': {256: 'sparky-windows.ico'},
}

ico_dir = os.path.join(repo, 'assets', 'prod')

# Resize to different sizes and save
for size_name, size_map in sizes.items():
    for px in size_map.values():
        target_size = list(size_map.keys())[0]
        resized = img.resize((target_size, target_size), Image.LANCZOS)
        if px.endswith('.ico'):
            # ICO needs special handling for multi-size
            ico_sizes = [16, 24, 32, 48, 64, 128, 256]
            ico_images = []
            for ico_s in ico_sizes:
                ico_img = img.resize((ico_s, ico_s), Image.LANCZOS)
                ico_images.append(ico_img)
            
            # Save as multi-frame ICO
            ico_path = os.path.join(ico_dir, px)
            ico_images[0].save(
                ico_path,
                format='ICO',
                sizes=[(s, s) for s in ico_sizes],
                append_images=ico_images[1:],
            )
            print(f'Saved multi-frame ICO: {ico_path} ({len(ico_sizes)} sizes)')
        else:
            png_path = os.path.join(ico_dir, px)
            resized.save(png_path, 'PNG')
            print(f'Saved {png_path}')

# Also save the favicon.ico
fav_ico_path = os.path.join(ico_dir, 'sparky-web-favicon.ico')
fav_sizes = [16, 32, 48]
fav_images = []
for fs in fav_sizes:
    fav_img = img.resize((fs, fs), Image.LANCZOS)
    fav_images.append(fav_img)
fav_images[0].save(
    fav_ico_path,
    format='ICO',
    sizes=[(s, s) for s in fav_sizes],
    append_images=fav_images[1:],
)
print(f'Saved favicon ICO: {fav_ico_path}')

# Now generate desktop resources
resources_dir = os.path.join(repo, 'apps', 'desktop', 'resources')
os.makedirs(resources_dir, exist_ok=True)

# icon.png for desktop (1024x1024 is fine)
icon_png = os.path.join(resources_dir, 'icon.png')
img.save(icon_png, 'PNG')
print(f'Saved {icon_png}')

# icon.ico for desktop (multi-size)
desktop_ico_path = os.path.join(resources_dir, 'icon.ico')
ico_sizes = [16, 24, 32, 48, 64, 128, 256]
ico_images = []
for ico_s in ico_sizes:
    ico_img = img.resize((ico_s, ico_s), Image.LANCZOS)
    ico_images.append(ico_img)
ico_images[0].save(
    desktop_ico_path,
    format='ICO',
    sizes=[(s, s) for s in ico_sizes],
    append_images=ico_images[1:],
)
print(f'Saved {desktop_ico_path} ({len(ico_sizes)} sizes)')

# Also update apps/desktop/assets/ (used by electron-builder config)
assets_dir = os.path.join(repo, 'apps', 'desktop', 'assets')
os.makedirs(assets_dir, exist_ok=True)
icon_asset = os.path.join(assets_dir, 'icon.png')
img.save(icon_asset, 'PNG')
print(f'Saved {icon_asset}')

# icon.ico for assets
ico_asset = os.path.join(assets_dir, 'icon.ico')
ico_images[0].save(
    ico_asset,
    format='ICO',
    sizes=[(s, s) for s in ico_sizes],
    append_images=ico_images[1:],
)
print(f'Saved {ico_asset} ({len(ico_sizes)} sizes)')

# Icon.png (capitalized)
icon_cap = os.path.join(assets_dir, 'Icon.png')
img.save(icon_cap, 'PNG')
print(f'Saved {icon_cap}')

print('\nDone! All icons generated successfully.')
