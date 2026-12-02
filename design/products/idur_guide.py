"""The intensity-duration product page's visual guide: one grid point's 48 hours, its precipitation periods,
and where the wettest lands on the matrix. An illustrative series, not real data.

Writes the SVG inline into src/data/products/intensity-duration.md, between the guide markers, so it
takes the page's font and colors.   Run:  python design/products/idur_guide.py
"""
from __future__ import annotations

import re
from pathlib import Path

PAGE = Path(__file__).resolve().parents[2] / "src/data/products/intensity-duration.md"
MATRIX = [["#f8b560", "#dc8b0c", "#ac6b05", "#804e01"], ["#93da8b", "#4fbb50", "#139629", "#026f19"], ["#b0c6fe", "#7da1fd", "#4b78f9", "#2751de"], ["#fea5e0", "#eb6cc8", "#cc32ab", "#9d0d83"]]   # the map's default, color-blind-safe matrix (Dec 2)
DUR = [0, 6, 12, 24, 48]
RATE = [0, 2.5, 7.5, 12.5]
UMBER, MUTED, LINE = "#2e241d", "#7a6f66", "#b8ab9c"

# mm in each hour, 1-48 (hour 1 the oldest)
SERIES = [0] * 48
for h, v in {5: 0.6, 6: 1.2, 7: 0.9, 8: 0.8, 9: 0.5,                                        # A: 5 h
             16: 2.1, 17: 3.4, 18: 4.8, 19: 6.2, 20: 5.5, 21: 4.0, 22: 3.1, 23: 2.6,           # B ...
             24: 0.1,                                                                          # one dry hour
             25: 3.3, 26: 5.9, 27: 7.4, 28: 4.6, 29: 2.4,                                     # ... joined
             38: 6.5, 39: 13.8, 40: 11.2, 41: 6.1,                                             # C: short, heavy
             44: 0.15}.items():                                                                # below 0.25 mm
    SERIES[h - 1] = v


def periods(series, floor=0.25, gap=1):
    """The same rule as the live code: rain hours >= floor, joined across one dry hour."""
    out, start, last = [], None, None
    for i, v in enumerate(series):
        if v >= floor:
            if start is None:
                start = i
            elif i - last > gap + 1:
                out.append((start, last))
                start = i
            last = i
    if start is not None:
        out.append((start, last))
    return out


def svg() -> str:
    W, H = 720, 300
    x0, x1, yb, yt = 40, 470, 210, 40            # the bars' box
    bw = (x1 - x0) / 48
    vmax = 15
    y = lambda v: yb - (min(v, vmax) / vmax) * (yb - yt)
    ps = periods(SERIES)
    tot = [sum(SERIES[a:b + 1]) for a, b in ps]
    k = max(range(len(ps)), key=lambda i: tot[i])
    a, b = ps[k]
    dur, rate = b - a + 1, tot[k] / (b - a + 1)
    col = next(i for i in range(4) if dur <= DUR[i + 1])
    row = max(i for i in range(4) if rate > RATE[i] or i == 0)
    cell = MATRIX[col][row]
    s = [f'<svg class="idur-guide" viewBox="0 0 {W} {H}" role="img" aria-labelledby="idur-guide-t idur-guide-d" '
         f'style="width:100%;height:auto;font-family:inherit" xmlns="http://www.w3.org/2000/svg">',
         '<title id="idur-guide-t">How a grid point\'s 48 hours become one cell of the matrix</title>',
         f'<desc id="idur-guide-d">Hourly rainfall over 48 hours at one grid point (an illustrative example). '
         f'Hours with at least 0.25 mm form precipitation periods, and one dry hour inside a period is bridged. There are '
         f'three periods: 5 hr and {tot[0]:.0f} mm; {dur} hr and {tot[k]:.0f} mm, bridged across one dry hour; and 4 hr '
         f'and {tot[2]:.0f} mm. The wettest, {dur} hr at {rate:.1f} mm/hr on average, goes in the matrix cell for 12 to '
         f'24 hr and 2.5 to 7.5 mm/hr.</desc>']
    # periods' shading, behind the bars
    for i, (pa, pb) in enumerate(ps):
        fill = cell if i == k else "#e9e1d4"
        s.append(f'<rect x="{x0 + pa * bw:.1f}" y="{yt - 6}" width="{(pb - pa + 1) * bw:.1f}" height="{yb - yt + 6}" '
                 f'fill="{fill}" opacity="{0.55 if i == k else 0.7}"/>')
    # axes and the 0.25 mm line
    s.append(f'<line x1="{x0}" x2="{x1}" y1="{yb}" y2="{yb}" stroke="{UMBER}" stroke-width="1"/>')
    for t in (0, 5, 10, 15):
        s.append(f'<text x="{x0 - 6}" y="{y(t) + 4:.1f}" text-anchor="end" font-size="11" fill="{MUTED}">{t}</text>')
    s.append(f'<text x="12" y="{(yt + yb) / 2:.0f}" font-size="11" fill="{MUTED}" transform="rotate(-90 12 {(yt + yb) / 2:.0f})" '
             f'text-anchor="middle">mm in the hour</text>')
    for t in (0, 12, 24, 36, 48):
        s.append(f'<text x="{x0 + t * bw:.1f}" y="{yb + 15}" text-anchor="middle" font-size="11" fill="{MUTED}">{f"−{48 - t}" if t < 48 else "0"}</text>')
    s.append(f'<text x="{(x0 + x1) / 2:.0f}" y="{yb + 30}" text-anchor="middle" font-size="11" fill="{MUTED}">hours before the map\'s time</text>')
    # bars
    for i, v in enumerate(SERIES):
        if v <= 0:
            continue
        rain = v >= 0.25
        h = max(yb - y(v), 1.5)
        s.append(f'<rect x="{x0 + i * bw + 1:.1f}" y="{yb - h:.1f}" width="{bw - 2:.1f}" height="{h:.1f}" '
                 f'fill="{UMBER if rain else LINE}"/>')
    yl = y(0.25)
    s.append(f'<line x1="{x0}" x2="{x1}" y1="{yl - 3:.1f}" y2="{yl - 3:.1f}" stroke="{MUTED}" stroke-dasharray="3 3"/>')
    s.append(f'<text x="{x1 + 4}" y="{yl:.1f}" font-size="10.5" fill="{MUTED}">0.25 mm</text>')
    # labels over each period
    for i, (pa, pb) in enumerate(ps):
        cx = x0 + (pa + pb + 1) / 2 * bw
        d = pb - pa + 1
        lbl = f"{d} hr · {tot[i]:.0f} mm"
        s.append(f'<text x="{cx:.1f}" y="{yt - 12}" text-anchor="middle" font-size="11.5" '
                 f'font-weight="{600 if i == k else 400}" fill="{UMBER}">{lbl}</text>')
    gx = x0 + 23.5 * bw
    s.append(f'<text x="{gx:.1f}" y="{yt + 8}" text-anchor="middle" font-size="10" fill="{MUTED}">one dry hour, bridged</text>')
    s.append(f'<line x1="{gx:.1f}" x2="{gx:.1f}" y1="{yt + 13}" y2="{y(0.4):.1f}" stroke="{MUTED}" stroke-dasharray="2 2"/>')
    s.append(f'<text x="{x0 + 43.5 * bw:.1f}" y="{y(0.25) - 17:.1f}" text-anchor="middle" font-size="10" fill="{MUTED}">too little</text>')
    # the matrix
    mx, my, cw, ch = 560, 60, 34, 26
    for c in range(4):
        for r in range(4):
            s.append(f'<rect x="{mx + c * cw}" y="{my + (3 - r) * ch}" width="{cw - 1}" height="{ch - 1}" fill="{MATRIX[c][r]}"/>')
    hx, hy = mx + col * cw, my + (3 - row) * ch
    s.append(f'<rect x="{hx - 1.5}" y="{hy - 1.5}" width="{cw + 2}" height="{ch + 2}" fill="none" stroke="{UMBER}" stroke-width="2.5"/>')
    for r in (1, 2, 3):
        s.append(f'<text x="{mx - 5}" y="{my + (4 - r) * ch + 4}" text-anchor="end" font-size="11" fill="{MUTED}">{RATE[r]:g}</text>')
    for c, d in list(enumerate(DUR))[1:]:                # no 0 hr tick (Ian, Dec 2)
        s.append(f'<text x="{mx + c * cw}" y="{my + 4 * ch + 15}" text-anchor="middle" font-size="11" fill="{MUTED}">{d}</text>')
    s.append(f'<text x="{mx + 2 * cw}" y="{my + 4 * ch + 30}" text-anchor="middle" font-size="11" fill="{MUTED}">Duration (hr)</text>')
    s.append(f'<text x="{mx - 30}" y="{my + 2 * ch}" font-size="11" fill="{MUTED}" transform="rotate(-90 {mx - 30} {my + 2 * ch})" '
             f'text-anchor="middle">average rate (mm/hr)</text>')
    s.append(f'<text x="{mx + 2 * cw}" y="{my - 14}" text-anchor="middle" font-size="11.5" font-weight="600" fill="{UMBER}">'
             f'{tot[k]:.0f} mm ÷ {dur} hr = {rate:.1f} mm/hr</text>')
    # the arrow from the wettest period to its cell
    ax = x0 + (a + b + 1) / 2 * bw
    s.append(f'<path d="M{ax:.1f},{yb + 38} C{ax:.1f},{H - 12} {hx + cw / 2 - 40:.1f},{H - 12} {hx + cw / 2:.1f},{my + 4 * ch + 36}" '
             f'fill="none" stroke="{UMBER}" stroke-width="1.4" marker-end="url(#idur-guide-arrow)"/>')
    s.append(f'<text x="{(ax + hx) / 2 + 20:.1f}" y="{H - 16}" text-anchor="middle" font-size="11" fill="{UMBER}">the wettest period</text>')
    s.insert(3, f'<defs><marker id="idur-guide-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" '
                f'orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="{UMBER}"/></marker></defs>')
    s.append("</svg>")
    return "".join(s)


def main():
    md = PAGE.read_text()
    block = f"<!-- guide:start (design/products/idur_guide.py) -->\n<figure class=\"idur-guide-fig\">{svg()}\n" \
            "<figcaption>One grid point's 48 hours (an illustrative example). Hours with at least 0.25 mm make precipitation " \
            "periods, bridging a single dry hour; the wettest period's duration and average rate pick its cell.</figcaption>" \
            "</figure>\n<!-- guide:end -->"
    md, n = re.subn(r"<!-- guide:start.*?<!-- guide:end -->", block, md, flags=re.S)
    if n != 1:
        raise SystemExit("guide markers not found in the page")
    PAGE.write_text(md)
    print(f"guide written into {PAGE}")


if __name__ == "__main__":
    main()
