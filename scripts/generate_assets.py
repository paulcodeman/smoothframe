"""Regenerate the original SmoothFrame raster mascot and animation fixtures."""
from pathlib import Path
import math
from PIL import Image, ImageDraw, ImageFilter

out = Path(__file__).resolve().parents[1] / "apps/playground/public/assets"
out.mkdir(parents=True, exist_ok=True)
S = 2
W = 256

def box(coords):
    return tuple(round(v*S) for v in coords)

def mascot(gx=0, gy=0, expression="neutral"):
    im = Image.new("RGBA", (W*S, W*S))
    shadow = Image.new("RGBA", im.size)
    ImageDraw.Draw(shadow).ellipse(box((50, 215, 205, 239)), fill=(5, 15, 8, 95))
    im.alpha_composite(shadow.filter(ImageFilter.GaussianBlur(7*S)))
    x, y = 128+gx*19, 132+gy*15
    d = ImageDraw.Draw(im)
    d.rounded_rectangle(box((x-8, y-101,x+8,y-69)), radius=7*S, fill="#7bad6d")
    d.ellipse(box((x-13,y-110,x+13,y-84)),fill="#e1fc99",outline="#d7ff8f",width=S*2)
    d.ellipse(box((x-7,y-106,x+2,y-97)),fill="#f7ffd1")
    for direction in (-1, 1):
        cx=x+direction*79
        d.rounded_rectangle(box((cx-13,y-25,cx+13,y+32)),radius=12*S,fill="#85ba70",outline="#c4e78e",width=S*2)
        d.rounded_rectangle(box((cx-7,y-11,cx+7,y+16)),radius=7*S,fill="#487b52")
    mask=Image.new("L", im.size)
    ImageDraw.Draw(mask).rounded_rectangle(box((x-81,y-74,x+81,y+74)),radius=51*S,fill=255)
    shell=Image.new("RGBA",im.size)
    pix=shell.load()
    for j in range(max(0,round((y-75)*S)),min(W*S,round((y+75)*S))):
        for i in range(max(0,round((x-83)*S)),min(W*S,round((x+83)*S))):
            intensity=max(0,min(1,1-(j/S-y+70)/178-(i/S-x+40)/760))
            light=18*math.exp(-((i/S-x+42)**2+(j/S-y+45)**2)/1500)
            pix[i,j]=(int(92+105*intensity+light),int(142+88*intensity+light),int(92+36*intensity+light),255)
    shell.putalpha(mask)
    im.alpha_composite(shell)
    d=ImageDraw.Draw(im)
    d.rounded_rectangle(box((x-80,y-73,x+80,y+73)),radius=50*S,outline="#bee68e",width=2*S)
    d.arc(box((x-76,y-69,x+75,y+67)),190,275,fill="#f1ffbd",width=S*2)
    face=(x-65+gx*5,y-49+gy*4,x+65+gx*5,y+46+gy*4)
    d.rounded_rectangle(box(face),radius=36*S,fill="#162d23",outline="#689761",width=3*S)
    d.rounded_rectangle(box((face[0]+5,face[1]+5,face[2]-5,face[3]-5)),radius=31*S,fill="#203b2e",outline="#28493a",width=S)
    for direction in (-1,1):
        ex=x+direction*29+gx*5
        ey=y-10+gy*5
        if expression=="happy":
            d.arc(box((ex-12,ey-7,ex+12,ey+15)),180,360,fill="#ddff9f",width=5*S)
        else:
            tall=20 if expression=="surprised" else 15
            glow=Image.new("RGBA",im.size)
            ImageDraw.Draw(glow).rounded_rectangle(box((ex-9,ey-tall,ex+9,ey+tall)),radius=8*S,fill="#b1ff6788")
            im.alpha_composite(glow.filter(ImageFilter.GaussianBlur(5*S)))
            d.rounded_rectangle(box((ex-7,ey-tall,ex+7,ey+tall)),radius=7*S,fill="#e1ffaa")
            if expression=="angry":
                d.line([(round((ex-12)*S),round((ey-15-direction*6)*S)),(round((ex+12)*S),round((ey-15+direction*6)*S))],fill="#203b2e",width=5*S)
        d.rounded_rectangle(box((ex-9,y+19+gy*5,ex+9,y+24+gy*5)),radius=2*S,fill="#5d9662")
    mx=x+gx*5; my=y+14+gy*5
    if expression=="surprised":
        d.ellipse(box((mx-6,my-4,mx+6,my+11)),fill="#c9f693")
    elif expression=="sad":
        d.arc(box((mx-9,my+1,mx+9,my+14)),180,355,fill="#c9f693",width=S*3)
    else:
        d.arc(box((mx-10,my-7,mx+10,my+8)),15,165,fill="#c9f693",width=S*3)
    d.rounded_rectangle(box((x-13,y+57,x+13,y+60)),radius=1*S,fill="#a9d686")
    return im.resize((W,W),Image.Resampling.LANCZOS)

for row, y in enumerate((-1,0,1)):
    for col, x in enumerate((-1,0,1)):
        mascot(x,y).save(out/f"look-{row*3+col}.png", optimize=True)
for expression in ("happy","sad","angry","surprised"):
    mascot(0,0,expression).save(out/f"{expression}.png",optimize=True)

frames=[mascot(math.cos(i*math.tau/8)*0.8,math.sin(i*math.tau/8)*0.85).resize((160,160),Image.Resampling.LANCZOS) for i in range(8)]
sheet=Image.new("RGBA",(160*8,160))
for i, frame in enumerate(frames):
    sheet.paste(frame,(160*i,0))
sheet.save(out/"mascot-sheet.png", optimize=True)

# GIF supports binary transparency. Keep one palette index reserved in every
# frame so transparent pixels never take the index of opaque black.
palette = sheet.convert("RGB").quantize(colors=255)
gif_frames = []
for frame in frames:
    indexed = frame.convert("RGB").quantize(palette=palette, dither=Image.Dither.NONE)
    indexed.putpalette(palette.getpalette() + [0, 0, 0])
    transparent = frame.getchannel("A").point(lambda alpha: 255 if alpha < 128 else 0)
    indexed.paste(255, mask=transparent)
    gif_frames.append(indexed)

gif_frames[0].save(
    out / "mascot.gif",
    save_all=True,
    append_images=gif_frames[1:],
    duration=[140, 110, 110, 140, 170, 110, 110, 170],
    loop=0,
    disposal=2,
    transparency=255,
    background=255,
    optimize=False,
)
