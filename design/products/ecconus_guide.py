"""The EcConus product page's visual guide: an invented storm's reflectivity, the 7 km circle ECCO
measures texture in, the texture-to-convectivity line, and the echo types that come out.

Texture is computed here the way EccoPy 2D does it (eccopy.core.texture: a 7 km circle, a plane
fit removed, then the fourth root of the variance of the squared reflectivity), with EccoPy's
defaults: convectivity = texture / 30, stratiform below 0.4, convective from 0.5. The echo-type
panel thresholds convectivity directly; EccoPy also groups and tidies the classes, which this
small example leaves out. The field is invented, not real data.

Writes the SVG inline into src/data/products/ecconus.md, between the guide markers.
Run:  python design/products/ecconus_guide.py
"""
from __future__ import annotations

import base64
import io
import json
import re
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
PAGE = ROOT / "src/data/products/ecconus.md"
COLORMAPS = ROOT / "src/scripts/map/colormaps.json"
UMBER, MUTED, LINE, PAPER = "#2e241d", "#7a6f66", "#b8ab9c", "#f3ecde"

NX, NY = 64, 44                 # km shown, at 1 km pixels like MRMS
PAD = 8                         # km computed around it, so the circles near the edges stay whole
RADIUS_KM = 7.0
TEX_HIGH, STRAT_MAX, CONV_MIN = 30.0, 0.4, 0.5
MIN_FRAC_TEX, MIN_FRAC_FIT = 0.25, 0.67


def field() -> np.ndarray:
    """A stratiform shield (smooth, 25-33 dBZ, sloping gently) with a line of convective cells."""
    rng = np.random.default_rng(7)
    y, x = np.mgrid[-PAD:NY + PAD, -PAD:NX + PAD].astype(float)
    z = 25 + 0.12 * x + 1.2 * np.sin(y / 9)                       # broad, gently tilted shield
    noise = rng.normal(0, 1, x.shape)
    k = np.exp(-((np.arange(-4, 5)) ** 2) / 6.0); k /= k.sum()
    noise = np.apply_along_axis(lambda r: np.convolve(r, k, "same"), 0, noise)
    noise = np.apply_along_axis(lambda r: np.convolve(r, k, "same"), 1, noise)
    z += 2.5 * noise
    for cx, cy, peak, w in [(45, 6, 22, 2.0), (50, 21, 28, 2.4), (44, 37, 24, 2.1)]:
        z += peak * np.exp(-((x - cx) ** 2 + (y - cy) ** 2) / (2 * w ** 2))
    z = np.where(x < 4 + 2 * np.sin(y / 5), np.nan, z)
    return z                                                       # (NY + 2 PAD, NX + 2 PAD)


def texture(z: np.ndarray) -> np.ndarray:
    """EccoPy 2D's texture (eccopy.core.texture._compute_texture_one_level_core), uniform 1 km grid."""
    r = int(np.floor(RADIUS_KM + 0.5))
    offs = [(dx, dy) for dy in range(-r, r + 1) for dx in range(-r, r + 1) if np.hypot(dx, dy) <= RADIUS_KM]
    n = len(offs)
    min_tex, min_fit = int(MIN_FRAC_TEX * n + 0.5), int(MIN_FRAC_FIT * n + 0.5)
    tex = np.full(z.shape, np.nan)
    ny, nx = z.shape
    for iy in range(r, ny - r):
        for ix in range(r, nx - r):
            if np.isnan(z[iy, ix]):
                continue
            pts = [(z[iy + dy, ix + dx], dx, dy) for dx, dy in offs if not np.isnan(z[iy + dy, ix + dx])]
            if len(pts) < min_tex:
                continue
            v = np.array([p[0] for p in pts]); xx = np.array([p[1] for p in pts], float); yy = np.array([p[2] for p in pts], float)
            mean = max(v.mean(), 1.0)
            if len(pts) >= min_fit:
                A = np.c_[xx, yy, np.ones_like(xx)]
                a, b, _ = np.linalg.lstsq(A, v, rcond=None)[0]
                v = v - (a * xx + b * yy)                        # the tilt goes, the level stays
            sq = np.maximum(v, 1.0) ** 2
            miss = n - len(pts)
            s1 = sq.sum() + miss * mean ** 2
            s2 = (sq ** 2).sum() + miss * mean ** 4
            var = max(s2 / n - (s1 / n) ** 2, 0.0)
            tex[iy, ix] = var ** 0.25
    return tex


def palettes():
    L = json.loads(COLORMAPS.read_text())["layers"]
    stops = L["composite"]["palettes"]["chase"]["legend"]["stops"]
    sv = np.array([s["v"] for s in stops]); sc = np.array([[int(s["color"][i:i + 2], 16) for i in (1, 3, 5)] for s in stops])
    et = {it["label"]: it["color"] for it in L["echo_type"]["palettes"]["eccopy"]["legend"]["items"]}
    return sv, sc, et


def png(rgb: np.ndarray, alpha: np.ndarray, scale: int = 4) -> str:
    a = np.dstack([rgb.astype(np.uint8), (alpha * 255).astype(np.uint8)])
    im = Image.fromarray(a, "RGBA").resize((NX * scale, NY * scale), Image.NEAREST)
    buf = io.BytesIO(); im.save(buf, "PNG", optimize=True)
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode()


def hex_rgb(h):
    return [int(h[i:i + 2], 16) for i in (1, 3, 5)]


def svg() -> str:
    zp = field()
    crop = (slice(PAD, PAD + NY), slice(PAD, PAD + NX))
    z, tex = zp[crop], texture(zp)[crop]
    conv = np.clip(tex / TEX_HIGH, 0, 1)
    sv, sc, et = palettes()
    ok = ~np.isnan(z)
    zc = np.nan_to_num(z, nan=-10)
    rgb_z = np.stack([np.interp(zc, sv, sc[:, i]) for i in range(3)], -1)
    cls = np.where(conv >= CONV_MIN, 3, np.where(conv >= STRAT_MAX, 2, 1))
    cols = {1: hex_rgb(et["Stratiform"]), 2: hex_rgb(et["Mixed"]), 3: hex_rgb(et["Convective"])}
    rgb_c = np.zeros((NY, NX, 3))
    for k, c in cols.items():
        rgb_c[cls == k] = c
    okc = ~np.isnan(tex)

    # the two circles: one in the shield, one on a cell
    A, B = (22, 24), (50, 21)
    tA, tB = tex[A[1], A[0]], tex[B[1], B[0]]
    cA, cB = min(tA / TEX_HIGH, 1), min(tB / TEX_HIGH, 1)

    W, H = 720, 262
    sc_ = 3.3                                   # px per km in the drawing
    mw, mh = NX * sc_, NY * sc_
    m1x, m3x, my = 8, W - 8 - mw, 52
    s = [f'<svg class="ecco-guide" viewBox="0 0 {W} {H}" role="img" aria-labelledby="ecco-guide-t ecco-guide-d" '
         f'style="width:100%;height:auto;font-family:inherit" xmlns="http://www.w3.org/2000/svg">',
         '<title id="ecco-guide-t">How ECCO turns reflectivity texture into echo types</title>',
         f'<desc id="ecco-guide-d">An invented storm: a smooth stratiform shield of about 25 to 33 dBZ with a line of '
         f'convective cells reaching about 55 dBZ on its east side. ECCO looks within 7 km of each pixel. In the '
         f'shield (circle A) the reflectivity barely varies once its gentle slope is removed: texture {tA:.0f}, '
         f'convectivity {cA:.2f}, stratiform. On a cell (circle B) it varies a lot: texture {tB:.0f}, convectivity '
         f'{cB:.2f}, convective. Convectivity is texture divided by 30, capped at 1; below 0.4 is stratiform, 0.4 to 0.5 '
         f'mixed, and 0.5 or more convective. The result maps the cells as convective, edged by mixed, in a stratiform shield.</desc>']

    def heading(x, n, txt):
        s.append(f'<text x="{x}" y="22" font-size="12.5" font-weight="600" fill="{UMBER}">'
                 f'<tspan fill="#b5432f">{n}</tspan>  {txt}</text>')

    # 1. reflectivity and the circles
    heading(m1x, "1", "Reflectivity, and the 7 km circle")
    s.append(f'<rect x="{m1x}" y="{my}" width="{mw:.1f}" height="{mh:.1f}" fill="{PAPER}" stroke="{LINE}"/>')
    s.append(f'<image x="{m1x}" y="{my}" width="{mw:.1f}" height="{mh:.1f}" preserveAspectRatio="none" '
             f'style="image-rendering:pixelated" href="{png(rgb_z, ok)}"/>')
    for (px, py), lab in ((A, "A"), (B, "B")):
        cx, cy = m1x + (px + 0.5) * sc_, my + (py + 0.5) * sc_
        s.append(f'<circle cx="{cx:.1f}" cy="{cy:.1f}" r="{RADIUS_KM * sc_:.1f}" fill="none" stroke="#fff" stroke-width="3"/>')
        s.append(f'<circle cx="{cx:.1f}" cy="{cy:.1f}" r="{RADIUS_KM * sc_:.1f}" fill="none" stroke="{UMBER}" stroke-width="1.5"/>')
        s.append(f'<circle cx="{cx:.1f}" cy="{cy:.1f}" r="1.8" fill="{UMBER}"/>')
        s.append(f'<text x="{cx:.1f}" y="{cy - RADIUS_KM * sc_ - 5:.1f}" text-anchor="middle" font-size="12" '
                 f'font-weight="600" fill="{UMBER}" paint-order="stroke" stroke="#fff" stroke-width="3">{lab}</text>')
    # a small dBZ bar under the map
    bx, by, bw = m1x, my + mh + 10, mw
    for i in range(60):
        v = 10 + i * 50 / 60
        c = [int(np.interp(v, sv, sc[:, k])) for k in range(3)]
        s.append(f'<rect x="{bx + i * bw / 60:.1f}" y="{by}" width="{bw / 60 + 0.4:.1f}" height="7" fill="rgb({c[0]},{c[1]},{c[2]})"/>')
    for v in (10, 20, 30, 40, 50, 60):
        s.append(f'<text x="{bx + (v - 10) / 50 * bw:.1f}" y="{by + 19}" text-anchor="middle" font-size="10.5" fill="{MUTED}">{v}</text>')
    s.append(f'<text x="{bx + bw / 2:.1f}" y="{by + 33}" text-anchor="middle" font-size="10.5" fill="{MUTED}">dBZ</text>')
    s.append(f'<text x="{m1x}" y="{my - 8}" font-size="10.5" fill="{MUTED}">{NX} × {NY} km, invented</text>')

    # 2. texture to convectivity
    gx0, gx1, gy0, gy1 = 290, 455, 62, 202          # plot box
    heading(258, "2", "Texture to convectivity")
    tmax = 40
    X = lambda t: gx0 + t / tmax * (gx1 - gx0)
    Y = lambda c: gy1 - c * (gy1 - gy0)
    for lo, hi, lab in ((0, STRAT_MAX, "Stratiform"), (STRAT_MAX, CONV_MIN, "Mixed"), (CONV_MIN, 1, "Convective")):
        s.append(f'<rect x="{gx0}" y="{Y(hi):.1f}" width="{gx1 - gx0}" height="{Y(lo) - Y(hi):.1f}" fill="{et[lab]}" opacity="0.18"/>')
        s.append(f'<text x="{gx1 - 4}" y="{(Y(lo) + Y(hi)) / 2 + 3.5:.1f}" text-anchor="end" font-size="10" fill="{UMBER}">{lab.lower()}</text>')
    s.append(f'<polyline points="{X(0):.1f},{Y(0):.1f} {X(TEX_HIGH):.1f},{Y(1):.1f} {X(tmax):.1f},{Y(1):.1f}" '
             f'fill="none" stroke="{UMBER}" stroke-width="2"/>')
    s.append(f'<line x1="{gx0}" x2="{gx1}" y1="{gy1}" y2="{gy1}" stroke="{UMBER}"/>')
    s.append(f'<line x1="{gx0}" x2="{gx0}" y1="{gy0}" y2="{gy1}" stroke="{UMBER}"/>')
    for t in (0, 10, 20, 30, 40):
        s.append(f'<text x="{X(t):.1f}" y="{gy1 + 14}" text-anchor="middle" font-size="10.5" fill="{MUTED}">{t}</text>')
    for c in (0, 0.4, 0.5, 1):
        s.append(f'<text x="{gx0 - 5}" y="{Y(c) + 3.5:.1f}" text-anchor="end" font-size="10.5" fill="{MUTED}">{c:g}</text>')
    s.append(f'<text x="{(gx0 + gx1) / 2}" y="{gy1 + 29}" text-anchor="middle" font-size="11" fill="{MUTED}">texture (dBZ)</text>')
    s.append(f'<text x="{gx0 - 30}" y="{(gy0 + gy1) / 2}" font-size="11" fill="{MUTED}" transform="rotate(-90 {gx0 - 30} {(gy0 + gy1) / 2})" '
             f'text-anchor="middle">convectivity</text>')
    for t, c, lab in ((tA, cA, "A"), (tB, cB, "B")):
        s.append(f'<line x1="{X(t):.1f}" x2="{X(t):.1f}" y1="{gy1}" y2="{Y(c):.1f}" stroke="{MUTED}" stroke-dasharray="2 2"/>')
        s.append(f'<circle cx="{X(t):.1f}" cy="{Y(c):.1f}" r="4.5" fill="#fff" stroke="{UMBER}" stroke-width="1.6"/>')
        s.append(f'<text x="{X(t) + (-8 if lab == "B" else 9):.1f}" y="{Y(c) + (-7 if lab == "B" else 18):.1f}" text-anchor="{"end" if lab == "B" else "start"}" '
                 f'font-size="12" font-weight="600" fill="{UMBER}">{lab} <tspan font-weight="400" font-size="10.5">{t:.0f} → {c:.2f}</tspan></text>')
    s.append(f'<text x="{(gx0 + gx1) / 2}" y="{gy1 + 50}" text-anchor="middle" font-size="10.5" fill="{MUTED}">'
             f'convectivity = texture ÷ 30, at most 1</text>')

    # 3. echo type
    heading(m3x, "3", "Echo type")
    s.append(f'<rect x="{m3x:.1f}" y="{my}" width="{mw:.1f}" height="{mh:.1f}" fill="{PAPER}" stroke="{LINE}"/>')
    s.append(f'<image x="{m3x:.1f}" y="{my}" width="{mw:.1f}" height="{mh:.1f}" preserveAspectRatio="none" '
             f'style="image-rendering:pixelated" href="{png(rgb_c, okc)}"/>')
    for (px, py), lab in ((A, "A"), (B, "B")):
        cx, cy = m3x + (px + 0.5) * sc_, my + (py + 0.5) * sc_
        s.append(f'<circle cx="{cx:.1f}" cy="{cy:.1f}" r="2.2" fill="#fff" stroke="{UMBER}"/>')
        s.append(f'<text x="{cx + 5:.1f}" y="{cy - 4:.1f}" font-size="12" font-weight="600" fill="{UMBER}" '
                 f'paint-order="stroke" stroke="#fff" stroke-width="3">{lab}</text>')
    ly = my + mh + 16
    lx = m3x
    for lab in ("Stratiform", "Mixed", "Convective"):
        s.append(f'<rect x="{lx:.1f}" y="{ly - 9}" width="10" height="10" fill="{et[lab]}"/>')
        s.append(f'<text x="{lx + 14:.1f}" y="{ly}" font-size="10.5" fill="{UMBER}">{lab}</text>')
        lx += 14 + len(lab) * 5.6 + 12

    # arrows between panels
    for x0, x1 in ((m1x + mw + 6, 248), (gx1 + 18, m3x - 6)):
        s.append(f'<path d="M{x0:.1f},{my + mh / 2:.1f} L{x1:.1f},{my + mh / 2:.1f}" stroke="{MUTED}" stroke-width="1.3" '
                 f'marker-end="url(#ecco-guide-arrow)"/>')
    s.insert(3, f'<defs><marker id="ecco-guide-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" '
                f'orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="{MUTED}"/></marker></defs>')
    s.append("</svg>")
    return "".join(s)


def main():
    md = PAGE.read_text()
    block = ("<!-- guide:start (design/products/ecconus_guide.py) -->\n<figure class=\"ecco-guide-fig\">" + svg() + "\n"
             "<figcaption>An invented storm. Texture measures how much reflectivity varies within 7 km of a pixel once "
             "any steady slope is removed: little in a stratiform shield (A), a lot across a convective cell (B). "
             "Convectivity scales texture onto 0 to 1, and its thresholds give the echo type.</figcaption>"
             "</figure>\n<!-- guide:end -->")
    if "<!-- guide:start" in md:
        md, n = re.subn(r"<!-- guide:start.*?<!-- guide:end -->", lambda m: block, md, flags=re.S)
    else:
        anchor = "## How it works\n\n"
        if anchor not in md:
            raise SystemExit("no '## How it works' heading to put the guide under")
        md = md.replace(anchor, anchor + block + "\n\n", 1)
    PAGE.write_text(md)
    print(f"guide written into {PAGE}")


if __name__ == "__main__":
    main()
