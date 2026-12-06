# /// script
# dependencies = ["pillow"]
# ///
# App icon + splash for the Android shell: white spade on the lobby's mint circle, Figgie purple splash.
# Run:  uv run android/make_icons.py      (from packages/client)
import os
import sys
from PIL import Image, ImageDraw, ImageFont

RES = os.path.join(os.path.dirname(os.path.abspath(__file__)), "app", "src", "main", "res")
MINT = (95, 195, 165, 255)        # --accent of the Figgie skin
PURPLE = (75, 42, 122, 255)       # Figgie page background
FONT = r"C:\Windows\Fonts\seguisym.ttf"  # Segoe UI Symbol has a clean ♠


def spade(size: int, scale: float) -> Image.Image:
    """white spade centred on a transparent square, glyph height = scale * size"""
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    font = ImageFont.truetype(FONT, int(size * scale))
    l, t, r, b = d.textbbox((0, 0), "♠", font=font)
    d.text(((size - (r - l)) / 2 - l, (size - (b - t)) / 2 - t), "♠", font=font, fill=(255, 255, 255, 255))
    return img


def legacy(size: int, round_: bool) -> Image.Image:
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    if round_:
        d.ellipse((0, 0, size - 1, size - 1), fill=MINT)
    else:
        d.rounded_rectangle((0, 0, size - 1, size - 1), radius=size // 5, fill=MINT)
    return Image.alpha_composite(img, spade(size, 0.62))


def main() -> None:
    dens = {"mdpi": 1, "hdpi": 1.5, "xhdpi": 2, "xxhdpi": 3, "xxxhdpi": 4}
    for name, k in dens.items():
        d = os.path.join(RES, f"mipmap-{name}")
        legacy(round(48 * k), False).save(os.path.join(d, "ic_launcher.png"))
        legacy(round(48 * k), True).save(os.path.join(d, "ic_launcher_round.png"))
        # adaptive foreground: 108dp canvas, the visible safe zone is the central 66dp
        spade(round(108 * k), 0.40).save(os.path.join(d, "ic_launcher_foreground.png"))
    with open(os.path.join(RES, "values", "ic_launcher_background.xml"), "w", encoding="utf-8") as f:
        f.write('<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">#5FC3A5</color>\n</resources>\n')
    # splash screens: keep each file's size, purple with the icon in the middle
    n = 0
    for folder in os.listdir(RES):
        p = os.path.join(RES, folder, "splash.png")
        if not (folder.startswith("drawable") and os.path.exists(p)):
            continue
        w, h = Image.open(p).size
        s = Image.new("RGBA", (w, h), PURPLE)
        icon = legacy(int(min(w, h) * 0.28), True)
        s.alpha_composite(icon, ((w - icon.width) // 2, (h - icon.height) // 2))
        s.convert("RGB").save(p)
        n += 1
    print(f"icons for {len(dens)} densities, {n} splash screens")


if __name__ == "__main__":
    sys.exit(main())
