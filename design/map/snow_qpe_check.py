"""How the 48-hr precipitation scales hold up for color vision deficiency: for each scale, the closest pair of
bins (any two, not only neighbors), the smallest step between neighbors and the first bin's distance from
the basemap, in CAM02-UCS, as seen and under deutan, protan and tritan simulations (full severity).
Run:  python design/map/snow_qpe_check.py   (needs colorspacious; see idur_cvd.py)
"""
from __future__ import annotations

import numpy as np

from idur_colors import QPE_COLORS, SNOW_QPE_COLORS
from idur_cvd import BASEMAP, SIMS, sim_lab


def check(name: str, hexes: list[str]) -> None:
    rgb = np.array([[int(h[i:i + 2], 16) for i in (1, 3, 5)] for h in hexes]) / 255
    print(name)
    for sim, cvd in SIMS:
        lab = sim_lab(rgb, cvd)
        d = np.linalg.norm(lab[:, None] - lab[None], axis=-1)
        d[np.diag_indices(len(hexes))] = 1e9
        i, j = np.unravel_index(d.argmin(), d.shape)
        step = np.linalg.norm(np.diff(lab, axis=0), axis=1).min()
        base = np.linalg.norm(lab[0] - sim_lab(BASEMAP, cvd), axis=-1).min()
        print(f"  {sim:7s} closest pair {d.min():4.1f} (bins {min(i, j) + 1} and {max(i, j) + 1}), "
              f"smallest neighbor step {step:4.1f}, first bin vs basemap {base:4.1f}")


if __name__ == "__main__":
    check("rain and all (Ian's scale)", QPE_COLORS)
    check("snow (Dec 2)", SNOW_QPE_COLORS)
