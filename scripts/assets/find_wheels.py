"""Find wheel circles on side-view car sprites (transparent background, car facing right).

Tyres are the lowest parts of a side-view car, so the bottom contour of the opaque silhouette
shows one round bump per wheel. For each bump we take the chord at a fixed height above its
lowest point and solve for the circle: r = (w^2 + T^2) / (2T), where w is the half-chord and T
the chord's height above the bump's lowest pixel.

Usage: python3 find_wheels.py <out.json> <debug_dir> <sprite> [<sprite> ...]
Writes {"/tier_1.webp": [{"cx":..,"cy":..,"r":..}, ...]} with values as fractions of the
sprite width/height (so CSS can position them in %), and a debug PNG per sprite.
"""
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw


def bottom_profile(alpha: np.ndarray, rgb: np.ndarray, dark_only: bool, strict: bool = False) -> np.ndarray:
    h, w = alpha.shape
    opaque = alpha > (235 if strict else 160)
    if dark_only:
        lum = rgb[:, :, 0] * 0.299 + rgb[:, :, 1] * 0.587 + rgb[:, :, 2] * 0.114
        opaque &= lum < 95
    if strict:
        mx = rgb.max(axis=2)
        mn = rgb.min(axis=2)
        sat = np.where(mx > 0, (mx - mn) / np.maximum(mx, 1), 0)
        opaque &= sat < 0.4
    bottom = np.full(w, -1, dtype=int)
    for x in range(w):
        ys = np.nonzero(opaque[:, x])[0]
        if ys.size:
            bottom[x] = ys.max()
    return bottom


def find_wheels(path: Path, dark_only: bool = True, max_wheels: int = 2, strict: bool = False):
    img = Image.open(path).convert('RGBA')
    arr = np.array(img).astype(float)
    alpha = arr[:, :, 3]
    h, w = alpha.shape
    bottom = bottom_profile(alpha, arr[:, :, :3], dark_only, strict)
    ground = bottom.max()
    T = max(8, int(h * 0.05))
    mask = bottom >= ground - T
    segments = []
    x = 0
    while x < w:
        if mask[x]:
            start = x
            while x < w and mask[x]:
                x += 1
            segments.append((start, x - 1))
        else:
            x += 1
    # merge segments separated by tiny gaps (tread notches)
    merged = []
    for seg in segments:
        if merged and seg[0] - merged[-1][1] <= 6:
            merged[-1] = (merged[-1][0], seg[1])
        else:
            merged.append(seg)
    wheels = []
    for a, b in merged:
        half = (b - a + 1) / 2
        if half < w * 0.02:
            continue
        local_ground = bottom[a : b + 1].max()
        t = local_ground - (ground - T)
        t = max(t, 4)
        r = (half * half + t * t) / (2 * t)
        cx = (a + b) / 2
        cy = local_ground - r
        if not (h * 0.06 < r < h * 0.3):
            continue
        wheels.append({'cx': cx, 'cy': cy, 'r': r, 'width': b - a + 1})
    if len(wheels) > max_wheels:
        # pick the set of wheels with the most similar radii and a plausible wheelbase
        import itertools
        best = None
        for combo in itertools.combinations(wheels, max_wheels):
            rs = [c['r'] for c in combo]
            xs = sorted(c['cx'] for c in combo)
            spread = (xs[-1] - xs[0]) / w
            if spread < 0.35:
                continue
            score = (max(rs) - min(rs)) / max(rs) + abs(spread - 0.58)
            if best is None or score < best[0]:
                best = (score, combo)
        wheels = list(best[1]) if best else wheels[:max_wheels]
    # debug render
    dbg = img.copy()
    d = ImageDraw.Draw(dbg)
    for wh in wheels:
        d.ellipse(
            [wh['cx'] - wh['r'], wh['cy'] - wh['r'], wh['cx'] + wh['r'], wh['cy'] + wh['r']],
            outline=(255, 0, 0, 255),
            width=3,
        )
    d.line([0, ground - T, w, ground - T], fill=(0, 200, 255, 255), width=1)
    return (
        [
            {'cx': round(wh['cx'] / w, 4), 'cy': round(wh['cy'] / h, 4), 'r': round(wh['r'] / w, 4)}
            for wh in sorted(wheels, key=lambda wh: wh['cx'])
        ],
        dbg,
    )


def main():
    out = Path(sys.argv[1])
    debug_dir = Path(sys.argv[2])
    debug_dir.mkdir(parents=True, exist_ok=True)
    result = {}
    for p in sys.argv[3:]:
        path = Path(p)
        is_truck = 'boss' in path.name
        wheels, dbg = find_wheels(path, dark_only=True, max_wheels=3 if is_truck else 2)
        need = 3 if is_truck else 2
        if len(wheels) < need:
            wheels, dbg = find_wheels(path, dark_only=True, max_wheels=need, strict=True)
        if len(wheels) < need:
            wheels, dbg = find_wheels(path, dark_only=False, max_wheels=need)
        result['/' + path.name] = wheels
        bg = Image.new('RGBA', dbg.size, (40, 40, 48, 255))
        bg.alpha_composite(dbg)
        bg.convert('RGB').save(debug_dir / (path.stem + '.png'))
        print(path.name, len(wheels), wheels)
    out.write_text(json.dumps(result, indent=2))


if __name__ == '__main__':
    main()
