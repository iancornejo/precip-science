"""Color-blind-safe drafts of the intensity-duration matrix (D61), beside Ian's original.

Hue stands for the duration column and lightness for the rate row, as in Ian's matrix. The script
builds each color in CAM02-UCS (J' lightness per row, M' chroma, hue h per column), clips the chroma
to the sRGB gamut, and searches the four column hues that keep the 16 colors furthest apart under
normal vision and full-severity deutan, protan and tritan simulations (the worst pair is the score).

  rain draft  any four hues
  snow draft  cool hues only (cyan to violet), lighter rows: Ian's "cool-tone Snow matrix"

Writes design/map/idur_cvd.json (the drafts' hex colors) and idur_cvd.png (all three matrices under
the four simulations, with each one's worst-pair distance).   Run: python design/map/idur_cvd.py
"""
from __future__ import annotations

import itertools
import json
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
from colorspacious import cspace_convert

HERE = Path(__file__).resolve().parent
SIMS = [("normal", None), ("deutan", "deuteranomaly"), ("protan", "protanomaly"), ("tritan", "tritanomaly")]
PAPER = np.array([0xF3, 0xEC, 0xDE]) / 255
# the basemap under the matrix colors (src/scripts/map/basemap.ts): land, deeper land, water, roads
BASEMAP = np.array([[0xF3, 0xEC, 0xDE], [0xED, 0xE3, 0xD1], [0xCB, 0xD3, 0xDE], [0xCB, 0xBB, 0xA6]]) / 255

ORIGINAL = [   # Ian's notebook colors: columns (durations) by rows (rates, light to dark)
    [(0.801, 0.863, 0.945), (0.547, 0.68, 0.855), (0.176, 0.543, 0.754), (0.039, 0.486, 0.688)],
    [(0.984, 0.922, 0.82), (0.957, 0.773, 0.555), (0.922, 0.582, 0.281), (0.871, 0.355, 0.023)],
    [(0.879, 0.953, 0.836), (0.703, 0.855, 0.594), (0.508, 0.781, 0.344), (0.195, 0.73, 0.137)],
    [(0.93, 0.82, 0.883), (0.852, 0.555, 0.703), (0.766, 0.262, 0.523), (0.613, 0, 0.355)],
]


def jmh_to_rgb(J, M, h):
    """CAM02-UCS (J', M', h) -> sRGB in 0-1, with M' lowered until it fits the gamut."""
    for m in np.linspace(M, 0, 41):
        jab = [J, m * np.cos(np.radians(h)), m * np.sin(np.radians(h))]
        rgb = cspace_convert(jab, "CAM02-UCS", "sRGB1")
        if np.all(rgb >= -1e-4) and np.all(rgb <= 1 + 1e-4):
            return np.clip(rgb, 0, 1)
    return np.clip(rgb, 0, 1)


def sim_lab(rgb, cvd):
    rgb = np.asarray(rgb, float)
    if cvd:
        rgb = np.clip(cspace_convert(rgb, {"name": "sRGB1+CVD", "cvd_type": cvd, "severity": 100}, "sRGB1"), 0, 1)
    return cspace_convert(rgb, "sRGB1", "CAM02-UCS")


def worst(colors, sims=None, against_base=False) -> tuple[float, str]:
    """The smallest distance between any two of the 16 colors (or, with against_base, between any
    color and the basemap's), over the simulations."""
    flat = np.array([c for col in colors for c in col])
    best = (1e9, "")
    for name, cvd in sims or SIMS:
        lab = sim_lab(flat, cvd)
        if against_base:
            d = np.linalg.norm(lab[:, None] - sim_lab(BASEMAP, cvd)[None], axis=-1)
        else:
            d = np.linalg.norm(lab[:, None] - lab[None], axis=-1)
            d[np.diag_indices(16)] = 1e9
        if d.min() < best[0]:
            best = (float(d.min()), name)
    return best


def search(hues, rows_J, rows_M, min_paper=8.0, sims=None):
    """The four hues (from `hues`) that maximize the worst pair under the simulations."""
    sims = sims or SIMS
    H = len(hues)
    rgb = np.array([[jmh_to_rgb(J, M, h) for J, M in zip(rows_J, rows_M)] for h in hues])     # H x 4 x 3
    labs = np.stack([sim_lab(rgb.reshape(-1, 3), cvd).reshape(H, 4, 3) for _, cvd in sims])   # S x H x 4 x 3
    base = np.stack([sim_lab(BASEMAP, cvd) for _, cvd in sims])                               # S x 4 x 3
    # each hue's closest approach to the basemap, over its rows and the simulations (Ian, Dec 2)
    to_base = np.linalg.norm(labs[:, :, :, None] - base[:, None, None], axis=-1).min(axis=(0, 2, 3))   # H
    paper = sim_lab(PAPER, None)
    light_ok = np.linalg.norm(sim_lab(rgb[:, 0], None) - paper, axis=-1) >= min_paper
    best, pick = -1.0, None
    for combo in itertools.combinations(range(H), 4):
        if not light_ok[list(combo)].all():
            continue
        L = labs[:, list(combo)].reshape(len(sims), 16, 3)
        d = np.linalg.norm(L[:, :, None] - L[:, None], axis=-1)
        d[:, np.arange(16), np.arange(16)] = 1e9
        m = min(d.min(), to_base[list(combo)].min())
        if m > best:
            best, pick = m, combo
    cols = [rgb[i] for i in pick]
    # order the columns: shortest duration the lightest-feeling hue first, as a gentle progression
    order = np.argsort([-sim_lab(c[2], None)[0] for c in cols])
    return [[tuple(map(float, c[r])) for r in range(4)] for c in (cols[i] for i in order)], [hues[i] for i in np.array(pick)[order]]


def hexes(colors):
    return [["#" + "".join(f"{int(round(v * 255)):02x}" for v in c) for c in col] for col in colors]


def draw(matrices, out: Path):
    fig, axes = plt.subplots(len(matrices), 4, figsize=(10, 2.9 * len(matrices)))
    for r, (title, colors) in enumerate(matrices):
        score, where = worst(colors)
        for c, (name, cvd) in enumerate(SIMS):
            ax = axes[r, c]
            img = np.zeros((4, 4, 3))
            for col in range(4):
                for row in range(4):
                    rgb = np.array(colors[col][row])
                    if cvd:
                        rgb = np.clip(cspace_convert(rgb, {"name": "sRGB1+CVD", "cvd_type": cvd, "severity": 100}, "sRGB1"), 0, 1)
                    img[3 - row, col] = rgb
            ax.imshow(img, extent=(0, 4, 0, 4))
            ax.set_xticks(range(5), ["0", "6", "12", "24", "48"], fontsize=8)
            ax.set_yticks([1, 2, 3], ["2.5", "7.5", "12.5"], fontsize=8)
            ax.set_facecolor(PAPER)
            for s in ax.spines.values():
                s.set_visible(False)
            ax.set_title(name, fontsize=9)
            if c == 0:
                ax.set_ylabel(f"{title}\nworst pair {score:.1f} ({where})", fontsize=9)
    fig.patch.set_facecolor(PAPER)
    fig.tight_layout()
    fig.savefig(out, dpi=130, facecolor=PAPER)


def main():
    rain, rain_h = search(list(range(0, 360, 10)), [82, 69, 55, 41], [24, 31, 35, 35])
    # snow: cool hues only. The best four still collapse under protan and tritan (Dec 2): kept as a
    # draft to show why a cool-only snow matrix can't be color-blind-safe
    snow, snow_h = search(list(range(170, 330, 6)), [92, 79, 65, 50], [12, 20, 27, 30])
    out = {"note": "Drafts for D61 (Dec 2): columns are durations 0-6, 6-12, 12-24, 24-48 h; rows rates light to dark.",
           "rain": {"hues_cam02": rain_h, "colors": hexes(rain), "worst_pair": worst(rain),
                    "closest_to_basemap": worst(rain, against_base=True)},
           "snow": {"hues_cam02": snow_h, "colors": hexes(snow), "worst_pair": worst(snow),
                    "worst_pair_without_tritan": worst(snow, SIMS[:3])},
           "original": {"colors": hexes(ORIGINAL), "worst_pair": worst(ORIGINAL),
                        "closest_to_basemap": worst(ORIGINAL, against_base=True)}}
    (HERE / "idur_cvd.json").write_text(json.dumps(out, indent=1) + "\n")
    draw([("Ian's original", ORIGINAL), ("Color-blind-safe draft", rain), ("Cool-tone snow draft", snow)], HERE / "idur_cvd.png")
    for k in ("original", "rain", "snow"):
        print(k, out[k]["worst_pair"], out[k].get("hues_cam02", ""))


if __name__ == "__main__":
    main()
