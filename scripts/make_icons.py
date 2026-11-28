# Regenerates the app icons in web/. Needs Pillow and the DejaVu Sans Bold font.
from PIL import Image, ImageDraw, ImageFont
import os
OUT = os.path.join(os.path.dirname(__file__), '..', 'web')
WAL = (74, 47, 27); INL = (228, 217, 195); BLUE = (37, 99, 201); WHITE = (255, 255, 255); GOLD = (255, 213, 74); DARK = (27, 27, 27)
FONT = '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf'

def icon(size, maskable=False):
    S = 1024
    im = Image.new('RGB', (S, S), WAL); d = ImageDraw.Draw(im)
    if not maskable:  # inlay band; maskable icons keep the art inside the safe zone
        for k in range(-S, S * 2, 56):
            d.polygon([(k, 0), (k + 28, 0), (k + 28 - S, S), (k - S, S)], fill=INL)
        d.rectangle([70, 70, S - 70, S - 70], fill=WAL)
    cw, ch = 440, 610
    card = Image.new('RGBA', (cw, ch), (0, 0, 0, 0)); cd = ImageDraw.Draw(card)
    cd.rounded_rectangle([0, 0, cw - 1, ch - 1], radius=48, fill=WHITE)
    cd.rounded_rectangle([12, 12, cw - 13, ch - 13], radius=38, fill=BLUE)
    cd.text((cw // 2, ch // 2 - 10), '12', font=ImageFont.truetype(FONT, 250), fill=WHITE, anchor='mm')
    cd.text((44, 30), '12', font=ImageFont.truetype(FONT, 80), fill=WHITE)
    cd.rounded_rectangle([cw // 2 - 95, ch - 140, cw // 2 + 95, ch - 70], radius=35, fill=DARK)
    cd.text((cw // 2, ch - 105), '\u2605 13', font=ImageFont.truetype(FONT, 50), fill=GOLD, anchor='mm')
    card = card.rotate(-8, expand=True, resample=Image.BICUBIC)
    im.paste(card, (S // 2 - card.width // 2, S // 2 - card.height // 2), card)
    return im.resize((size, size), Image.LANCZOS)

icon(512).save(os.path.join(OUT, 'icon-512.png'))
icon(192).save(os.path.join(OUT, 'icon-192.png'))
icon(180).save(os.path.join(OUT, 'apple-touch-icon.png'))
icon(512, True).save(os.path.join(OUT, 'icon-maskable-512.png'))
