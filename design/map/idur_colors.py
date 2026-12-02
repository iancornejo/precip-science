"""S20's color tables for the map viewer (intensity-duration and 48-h precipitation).

colormaps.py merges these into src/scripts/map/colormaps.json. They need nothing but the standard
library, so they can also be added on their own (no EccoPy):  python design/map/idur_colors.py

Codes (pipeline/live/intensity_duration.py):
  idur_*   0 no precip period; 1 + 4 x duration column + rate row (1-16); 254 missing; 255 no coverage
  qpe48_*  the QPE code scale shared with PrecipRate (mm = 0.1 x 10^((code - 1) / 60))
Limits (D60, decided Dec 1): duration columns 0-6, 6-12, 12-24, 24-48 hr; rate rows 2.5, 7.5, 12.5 mm/hr
(snow 0.5, 1, 2.5 mm/hr liquid equivalent).
"""
from __future__ import annotations

import json
from pathlib import Path

OUT = Path(__file__).resolve().parents[2] / "src/scripts/map/colormaps.json"
NO_COVERAGE = (46, 36, 29, 18)
MISSING = (46, 36, 29, 46)
CLEAR = (0, 0, 0, 0)

DURATION_EDGES_H = [0, 6, 12, 24, 48]
RATE_EDGES = {"rain": [0, 2.5, 7.5, 12.5], "snow": [0, 0.5, 1, 2.5], "all": [0, 2.5, 7.5, 12.5]}

# Ian's notebook colors (Nov 30): hue by duration column, light to dark by rate row
MATRIX_RGB = [
    [(0.801, 0.863, 0.945), (0.547, 0.68, 0.855), (0.176, 0.543, 0.754), (0.039, 0.486, 0.688)],   # blues
    [(0.984, 0.922, 0.82), (0.957, 0.773, 0.555), (0.922, 0.582, 0.281), (0.871, 0.355, 0.023)],   # oranges
    [(0.879, 0.953, 0.836), (0.703, 0.855, 0.594), (0.508, 0.781, 0.344), (0.195, 0.73, 0.137)],   # greens
    [(0.93, 0.82, 0.883), (0.852, 0.555, 0.703), (0.766, 0.262, 0.523), (0.613, 0, 0.355)],        # magentas
]

# Ian's QPE colors (Nov 30), from 0.25 mm; the first bin a touch darker than his #F0F0F0 so it shows on
# the paper basemap (as in bench/s20_plot.py). Above 300 mm keeps the last color.
QPE_EDGES = [0.25, 1, 2, 6, 10, 15, 20, 30, 40, 50, 70, 90, 110, 130, 150, 200, 300]
QPE_COLORS = ["#D9D9D9", "#CCE6FF", "#99CCFF", "#66B2FF", "#3399FF", "#1F78B4", "#FFFF99", "#FFCC66",
              "#FF9933", "#FF6600", "#E31A1C", "#B10026", "#800026", "#6A3D9A", "#9E6DB5", "#D4B9DA"]

# Snow's 48-hr totals, liquid equivalent (Ian, Dec 2): on the rain scale a light snow (1-5 mm) took about a
# bin and a half and a heavy one (25-50 mm) landed in colors that read as moderate rain. Greens to 10 mm (so
# the Snow view doesn't look like the Rain view), then violets, magentas and red over 100 mm. Nudged in
# CAM02-UCS until every pair of bins, not just neighbors, stays at least 6.6 apart under deutan, protan and
# tritan simulations (design/map/snow_qpe_check.py); the rain scale's closest pair is 1.4 (protan).
SNOW_QPE_EDGES = [0.25, 0.5, 1, 2, 3, 5, 7.5, 10, 15, 20, 25, 30, 40, 50, 75, 100, 150]
SNOW_QPE_COLORS = ["#d9d9d9", "#a0ecb0", "#71db95", "#29bf78", "#009d65", "#007750", "#00543b", "#c2b5e0",
                   "#a889d6", "#8761bd", "#7326bf", "#ef96c7", "#ca69b6", "#ac379a", "#7e1270", "#cc1426"]
SNOW_QPE_LABELS = [0.25, 1, 3, 7.5, 15, 25, 40, 75, 150]


def _hex(rgb) -> str:
    return "#" + "".join(f"{int(round(c * 255)):02x}" for c in rgb)


def _lut_hex(lut) -> str:
    return "".join(f"{r:02x}{g:02x}{b:02x}{a:02x}" for r, g, b, a in lut)


def _base():
    lut = [CLEAR] * 256
    lut[254], lut[255] = MISSING, NO_COVERAGE
    return lut


def _rgb(h: str):
    return tuple(int(h[i:i + 2], 16) for i in (1, 3, 5))


# The color-blind-safe matrix (design/map/idur_cvd.py, Dec 2), the default for all three views since
# Ian chose it that day; his own colors stay on the legend's switch as "Legacy".
CVD_HEX = json.loads((Path(__file__).resolve().parent / "idur_cvd.json").read_text())["rain"]["colors"]


def matrix_palette(view: str, which: str = "cvd") -> dict:
    lut, colors = _base(), []
    for code in range(1, 17):
        col, row = divmod(code - 1, 4)
        h = CVD_HEX[col][row] if which == "cvd" else _hex(MATRIX_RGB[col][row])
        colors.append(h)
        lut[code] = (*_rgb(h), 255)
    return {"label": "CVD" if which == "cvd" else "Legacy", "lut": _lut_hex(lut),
            "legend": {"kind": "matrix", "cols": DURATION_EDGES_H, "rows": RATE_EDGES[view], "colors": colors,
                       # hours as "hr" on the site; snow's rates are liquid equivalent, said on the product page
                       # rather than on the axis (Ian, Dec 2)
                       "colUnits": "hr", "rowUnits": "mm/hr", "rowNote": ""}}


def qpe_palette(view: str = "all") -> dict:
    """The 48-hr total: Ian's rain scale for Rain and All, the snow scale for Snow (liquid equivalent)."""
    snow = view == "snow"
    edges, colors = (SNOW_QPE_EDGES, SNOW_QPE_COLORS) if snow else (QPE_EDGES, QPE_COLORS)
    lut = _base()
    for code in range(1, 251):
        mm = 0.1 * 10 ** ((code - 1) / 60.0)
        if mm < edges[0] - 1e-9:
            continue                      # below 0.25 mm: clear, as the ID maps' rain hour
        i = max(k for k, e in enumerate(edges[:-1]) if mm >= e - 1e-9)
        lut[code] = (*_rgb(colors[i]), 255)
    return {"label": "Snow" if snow else "Ian's", "lut": _lut_hex(lut),
            "legend": {"kind": "binned", "units": "mm", "edges": edges, "colors": colors,
                       "labels": SNOW_QPE_LABELS if snow else [0.25, 2, 10, 20, 40, 70, 110, 150, 300]}}


def layers() -> dict:
    out = {}
    for v in ("all", "rain", "snow"):
        out[f"idur_{v}"] = {"default": "cvd", "palettes": {"cvd": matrix_palette(v, "cvd"), "legacy": matrix_palette(v, "legacy")}}
        out[f"qpe48_{v}"] = ({"default": "snow", "palettes": {"snow": qpe_palette("snow")}} if v == "snow"
                             else {"default": "ian", "palettes": {"ian": qpe_palette(v)}})
    return out


if __name__ == "__main__":
    doc = json.loads(OUT.read_text())
    doc["layers"].update(layers())
    OUT.write_text(json.dumps(doc, separators=(",", ":")) + "\n")
    print(f"added {len(layers())} S20 layers to {OUT} ({OUT.stat().st_size / 1024:.1f} KB)")
