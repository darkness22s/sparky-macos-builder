#!/usr/bin/env python3
"""Generate Sparky brand icons - fixed ICO multi-frame support."""

from PIL import Image, ImageDraw
import io
import struct

def create_sparky_logo(size):
    """Create Sparky logo at the given size."""
    s = size / 128
    img = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    
    # Rounded rectangle
    rx = int(24 * s)
    draw.rounded_rectangle([0, 0, size-1, size-1], radius=rx, fill='#F5B301')
    
    # Lightning bolt path (SVG: M72 12 29 69h29l-6 47 48-63H71l1-41Z)
    path_points = [
        (72, 12), (29, 69), (58, 69), (52, 116), (100, 53), (71, 53), (72, 12),
    ]
    scaled = [(int(x * s), int(y * s)) for x, y in path_points]
    draw.polygon(scaled, fill='#171717')
    return img

def save_multi_ico(path, sizes):
    """Save a proper multi-frame ICO file with multiple sizes."""
    images = []
    for s in sizes:
        images.append(create_sparky_logo(s))
    
    # Use Pillow's ICO saving properly
    # First image is the base, rest are appended
    images[0].save(
        path,
        format='ICO',
        sizes=[(s, s) for s in sizes],
        append_images=images[1:],
    )

repo = r'C:\Users\Lenovo\Downloads\Sparkyxxxx\t3code-main\t3code-main'
prod_dir = repo + r'\assets\prod'
resources_dir = repo + r'\apps\desktop\resources'
assets_dir = repo + r'\apps\desktop\assets'

# Generate 1024x1024 base logo
logo_1024 = create_sparky_logo(1024)
logo_1024.save(prod_dir + r'\logo-1024.png', 'PNG')
print('Saved logo-1024.png')

# Save production PNGs
for name, size in [('sparky-macos-1024.png', 1024), ('sparky-universal-1024.png', 1024),
                    ('sparky-ios-1024.png', 1024)]:
    logo_1024.save(prod_dir + '\\' + name, 'PNG')
    print(f'Saved {name}')

# Web favicons
for name, size in [('sparky-web-favicon-16x16.png', 16), ('sparky-web-favicon-32x32.png', 32)]:
    img = create_sparky_logo(size)
    img.save(prod_dir + '\\' + name, 'PNG')
    print(f'Saved {name}')

# Apple touch icon 180x180
img180 = create_sparky_logo(180)
img180.save(prod_dir + r'\sparky-web-apple-touch-180.png', 'PNG')
print('Saved sparky-web-apple-touch-180.png')

# Windows ICO - multi-size
ico_sizes = [16, 24, 32, 48, 64, 128, 256]
print("Saving sparky-windows.ico...")
save_multi_ico(prod_dir + r'\sparky-windows.ico', ico_sizes)

# Web favicon ICO
fav_sizes = [16, 32, 48]
print("Saving sparky-web-favicon.ico...")
save_multi_ico(prod_dir + r'\sparky-web-favicon.ico', fav_sizes)

# Desktop resources
logo_1024.save(resources_dir + r'\icon.png', 'PNG')
print('Saved resources/icon.png')

save_multi_ico(resources_dir + r'\icon.ico', ico_sizes)
print('Saved resources/icon.ico')

# Desktop assets
logo_1024.save(assets_dir + r'\icon.png', 'PNG')
logo_1024.save(assets_dir + r'\Icon.png', 'PNG')
print('Saved assets/icon.png and Icon.png')

save_multi_ico(assets_dir + r'\icon.ico', ico_sizes)
print('Saved assets/icon.ico')

print('\nDone!')
