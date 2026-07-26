#!/usr/bin/env python3
"""Generate Sparky brand icons - with proper multi-frame ICO construction."""

from PIL import Image, ImageDraw
import io
import struct
import os

def create_sparky_logo(size):
    """Create Sparky logo at the given size."""
    s = size / 128
    img = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    rx = int(24 * s)
    draw.rounded_rectangle([0, 0, size-1, size-1], radius=rx, fill='#F5B301')
    path_points = [
        (72, 12), (29, 69), (58, 69), (52, 116), (100, 53), (71, 53), (72, 12),
    ]
    scaled = [(int(x * s), int(y * s)) for x, y in path_points]
    draw.polygon(scaled, fill='#171717')
    return img

def png_bytes_from_image(img):
    """Get PNG bytes from a PIL Image."""
    buf = io.BytesIO()
    img.save(buf, format='PNG')
    return buf.getvalue()

def save_ico(path, sizes):
    """Build a proper multi-frame ICO file manually."""
    # Generate PNG data for each size
    png_datas = []
    for s in sizes:
        img = create_sparky_logo(s)
        png_datas.append(png_bytes_from_image(img))
    
    num_entries = len(sizes)
    header_size = 6 + num_entries * 16
    
    with open(path, 'wb') as f:
        # ICO header
        f.write(struct.pack('<HHH', 0, 1, num_entries))
        
        # Directory entries (write placeholder offsets first)
        offsets = []
        current_offset = header_size
        for i, (s, png_data) in enumerate(zip(sizes, png_datas)):
            w = s if s < 256 else 0
            h = s if s < 256 else 0
            f.write(struct.pack('<BBBBHHII', w, h, 0, 0, 1, 32, len(png_data), current_offset))
            offsets.append(current_offset)
            current_offset += len(png_data)
        
        # Write PNG data
        for png_data in png_datas:
            f.write(png_data)
    
    # Verify
    file_size = os.path.getsize(path)
    print(f'  Wrote {path}: {num_entries} entries, {file_size} bytes')

repo = r'C:\Users\Lenovo\Downloads\Sparkyxxxx\t3code-main\t3code-main'
prod_dir = repo + r'\assets\prod'
resources_dir = repo + r'\apps\desktop\resources'
assets_dir = repo + r'\apps\desktop\assets'

# Generate 1024x1024 base logo
logo_1024 = create_sparky_logo(1024)
logo_1024.save(prod_dir + r'\logo-1024.png', 'PNG')
print('Saved logo-1024.png')

# Save production PNGs
for name in ['sparky-macos-1024.png', 'sparky-universal-1024.png', 'sparky-ios-1024.png']:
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

# Windows ICO - multi-size (proper)
ico_sizes = [16, 24, 32, 48, 64, 128, 256]
save_ico(prod_dir + r'\sparky-windows.ico', ico_sizes)

# Web favicon ICO
fav_sizes = [16, 32, 48]
save_ico(prod_dir + r'\sparky-web-favicon.ico', fav_sizes)

# Desktop resources
logo_1024.save(resources_dir + r'\icon.png', 'PNG')
print('Saved resources/icon.png')
save_ico(resources_dir + r'\icon.ico', ico_sizes)

# Desktop assets
logo_1024.save(assets_dir + r'\icon.png', 'PNG')
logo_1024.save(assets_dir + r'\Icon.png', 'PNG')
print('Saved assets/icon.png and Icon.png')
save_ico(assets_dir + r'\icon.ico', ico_sizes)

print('\nDone!')
