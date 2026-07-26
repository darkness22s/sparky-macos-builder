"""Generate all production icon files from the rendered sphere PNG."""
from PIL import Image
import struct
import os

repo = r'C:\Users\Lenovo\Downloads\Sparkyxxxx\t3code-main\t3code-main'
prod_dir = repo + r'\assets\prod'
resources_dir = repo + r'\apps\desktop\resources'
assets_dir = repo + r'\apps\desktop\assets'

# Load the rendered sphere
sphere = Image.open(prod_dir + r'\sphere-1024.png')
print(f'Source: {sphere.size}')

def save_png(path, img):
    img.save(path, 'PNG')
    print(f'  Saved {os.path.basename(path)}')

def save_ico(path, sizes):
    """Build a proper multi-frame ICO file."""
    png_datas = []
    for s in sizes:
        resized = sphere.resize((s, s), Image.LANCZOS)
        buf = __import__('io').BytesIO()
        resized.save(buf, format='PNG')
        png_datas.append(buf.getvalue())
    
    num = len(sizes)
    hdr_size = 6 + num * 16
    with open(path, 'wb') as f:
        f.write(struct.pack('<HHH', 0, 1, num))
        cur_off = hdr_size
        for s, png in zip(sizes, png_datas):
            w = s if s < 256 else 0
            h = s if s < 256 else 0
            f.write(struct.pack('<BBBBHHII', w, h, 0, 0, 1, 32, len(png), cur_off))
            cur_off += len(png)
        for png in png_datas:
            f.write(png)
    sz = os.path.getsize(path)
    print(f'  Saved {os.path.basename(path)}: {num} entries, {sz} bytes')

# === PRODUCTION ASSETS ===
print('\n--- Production PNGs ---')
for name in ['sparky-macos-1024.png', 'sparky-universal-1024.png', 'sparky-ios-1024.png']:
    save_png(prod_dir + '\\' + name, sphere)

# Web favicon PNGs
for name, size in [('sparky-web-favicon-16x16.png', 16), ('sparky-web-favicon-32x32.png', 32)]:
    save_png(prod_dir + '\\' + name, sphere.resize((size, size), Image.LANCZOS))

# Apple touch icon
save_png(prod_dir + r'\sparky-web-apple-touch-180.png', sphere.resize((180, 180), Image.LANCZOS))

# ICO files
ico_sizes = [16, 24, 32, 48, 64, 128, 256]
fav_sizes = [16, 32, 48]

print('\n--- Production ICOs ---')
save_ico(prod_dir + r'\sparky-windows.ico', ico_sizes)
save_ico(prod_dir + r'\sparky-web-favicon.ico', fav_sizes)

# === DESKTOP RESOURCES ===
print('\n--- Desktop Resources ---')
save_png(resources_dir + r'\icon.png', sphere)
save_ico(resources_dir + r'\icon.ico', ico_sizes)

# === DESKTOP ASSETS ===
print('\n--- Desktop Assets ---')
save_png(assets_dir + r'\icon.png', sphere)
save_png(assets_dir + r'\Icon.png', sphere)
save_ico(assets_dir + r'\icon.ico', ico_sizes)

print('\nDone!')
