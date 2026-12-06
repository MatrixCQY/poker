"""Generate public/figgie-bg.svg: a seamless tile of angular card suits scattered at random.

Each suit is built only from straight edges (rhombi and triangles). Shapes are placed with
dart-throwing on a torus (distance measured with wrap-around), so they never overlap, even across
the tile seams. Any shape that crosses an edge is drawn again on the opposite side, which makes the
tile seamless. The seed is fixed, so the output is reproducible.

    uv run python packages/client/scripts/gen-figgie-bg.py
"""
import math
import random
from pathlib import Path

W = 1400  # tile size in px
SEED = 7

# unit shapes in a [-1, 1] box (y points down); each is a list of polygons
DIAMOND = [[(0, -1), (0.68, 0), (0, 1), (-0.68, 0)]]
HEART = [[(0, -0.42), (0.47, -0.92), (0.96, -0.42), (0, 0.95), (-0.96, -0.42), (-0.47, -0.92)]]
SPADE = [
    [(0, -0.98), (0.92, 0.12), (0.46, 0.56), (0, 0.16), (-0.46, 0.56), (-0.92, 0.12)],
    [(0, 0.12), (0.34, 0.98), (-0.34, 0.98)],
]


def rhombus(cx, cy, r):
    return [(cx, cy - r), (cx + r * 0.82, cy), (cx, cy + r), (cx - r * 0.82, cy)]


CLUB = [rhombus(0, -0.52, 0.46), rhombus(-0.52, 0.1, 0.46), rhombus(0.52, 0.1, 0.46),
        [(0, 0.05), (0.3, 0.98), (-0.3, 0.98)]]
SUITS = [SPADE, HEART, DIAMOND, CLUB]

# (count, min radius, max radius, min opacity, max opacity): a few big, more medium, many small
BANDS = [(7, 115, 165, 0.05, 0.075), (22, 50, 85, 0.06, 0.095), (60, 18, 36, 0.07, 0.12)]


def torus_dist(a, b):
    dx = abs(a[0] - b[0]); dy = abs(a[1] - b[1])
    return math.hypot(min(dx, W - dx), min(dy, W - dy))


def main():
    rng = random.Random(SEED)
    placed = []  # (x, y, r, suit, angle, opacity)
    for count, rmin, rmax, omin, omax in BANDS:
        n = 0
        for _ in range(count * 400):
            if n == count:
                break
            r = rng.uniform(rmin, rmax)
            p = (rng.uniform(0, W), rng.uniform(0, W))
            # gap scales with size so big shapes get room to breathe
            if all(torus_dist(p, (q[0], q[1])) > (r + q[2]) * 1.08 + 12 for q in placed):
                placed.append((p[0], p[1], r, rng.randrange(4), rng.uniform(-28, 28), rng.uniform(omin, omax)))
                n += 1
        assert n == count, f"only placed {n}/{count} shapes of radius {rmin}-{rmax}"

    out = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{W}" viewBox="0 0 {W} {W}">',
           '<g fill="#fff">']
    for x, y, r, suit, ang, op in placed:
        c, s = math.cos(math.radians(ang)), math.sin(math.radians(ang))
        d = []
        for ox in (-W, 0, W):
            for oy in (-W, 0, W):
                cx, cy = x + ox, y + oy
                if cx + r < 0 or cx - r > W or cy + r < 0 or cy - r > W:
                    continue  # this copy is entirely outside the tile
                for poly in SUITS[suit]:
                    pts = [(cx + r * (px * c - py * s), cy + r * (px * s + py * c)) for px, py in poly]
                    d.append("M" + "L".join(f"{a:.1f} {b:.1f}" for a, b in pts) + "Z")
        out.append(f'<path fill-opacity="{op:.3f}" d="{"".join(d)}"/>')
    out.append("</g></svg>")
    dst = Path(__file__).resolve().parent.parent / "public" / "figgie-bg.svg"
    dst.write_text("\n".join(out), encoding="utf-8")
    print(f"{len(placed)} shapes -> {dst} ({dst.stat().st_size // 1024} KB)")


if __name__ == "__main__":
    main()
