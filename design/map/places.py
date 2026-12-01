"""Data for the map's place search (Ian, Nov 30): city and state, or a ZIP code, to a point.

Writes two small JSON files to public/map/geo/. The map loads them only when someone opens the
search, and the search runs in the browser, so no query leaves it.

- places-v1.json: U.S. places of 500 or more people inside the MRMS grid (the lower 48 and DC),
  from GeoNames' cities500 (CC BY 4.0, https://www.geonames.org/), read from the geonamescache
  package (MIT). Rows are [name, state, lat, lon], most populous first, so the search ranks by
  order alone; `big` counts the rows of 2,500 or more people (the "near ..." label for a ZIP or a
  coordinate prefers those).
- zips-v1.json: ZIP Code Tabulation Areas from the U.S. Census Bureau's 2022 Gazetteer (public
  domain), each at its internal point, read from the us-zips npm package (MIT). Rows are
  [zip, lat, lon]. ZCTAs leave out some ZIP codes with few or no homes (P.O. boxes, single
  buildings).

    pip install geonamescache==3.0.2
    npm pack us-zips@2022.9.1            # in a scratch folder
    python design/map/places.py path/to/us-zips-2022.9.1.tgz

Bump the -v1 in the file names (and in src/scripts/map/find.ts) when the content changes, so
browsers don't keep an old copy.
"""
from __future__ import annotations

import json
import re
import sys
import tarfile
from pathlib import Path

from importlib.metadata import version

import geonamescache

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "public" / "map" / "geo"
# The MRMS CONUS grid (pipeline: live/mrms.py), a little inside its edges.
WEST, EAST, SOUTH, NORTH = -129.99, -60.01, 20.01, 54.99
STATES = {  # the lower 48 and DC
    "AL", "AZ", "AR", "CA", "CO", "CT", "DE", "DC", "FL", "GA", "ID", "IL", "IN", "IA", "KS", "KY",
    "LA", "ME", "MD", "MA", "MI", "MN", "MS", "MO", "MT", "NE", "NV", "NH", "NJ", "NM", "NY", "NC",
    "ND", "OH", "OK", "OR", "PA", "RI", "SC", "SD", "TN", "TX", "UT", "VT", "VA", "WA", "WV", "WI", "WY",
}


def inside(lat: float, lon: float) -> bool:
    return SOUTH <= lat <= NORTH and WEST <= lon <= EAST


def places() -> tuple[list, int]:
    path = Path(geonamescache.__file__).parent / "data" / "cities500.json"
    data = json.loads(path.read_text())
    rows = []
    for c in data.values():
        if c["countrycode"] != "US" or c["admin1code"] not in STATES:
            continue
        lat, lon = float(c["latitude"]), float(c["longitude"])
        if not inside(lat, lon):
            continue
        rows.append((int(c["population"]), c["name"], c["admin1code"], round(lat, 3), round(lon, 3)))
    rows.sort(key=lambda r: (-r[0], r[1], r[2]))
    big = sum(1 for r in rows if r[0] >= 2500)
    return [[n, s, la, lo] for _, n, s, la, lo in rows], big


def zips(tgz: Path) -> list:
    with tarfile.open(tgz) as t:
        text = t.extractfile("package/key-value.js").read().decode()
    rows = []
    for z, la, lo in re.findall(r'\["(\d{5})",\s*\{latitude:\s*([-\d.]+),\s*longitude:\s*([-\d.]+)\}\]', text):
        lat, lon = float(la), float(lo)
        if inside(lat, lon):
            rows.append([z, round(lat, 3), round(lon, 3)])
    rows.sort()
    return rows


def main() -> None:
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    OUT.mkdir(parents=True, exist_ok=True)
    p, big = places()
    z = zips(Path(sys.argv[1]))
    docs = {
        "places-v1.json": {
            "v": 1,
            "source": f"GeoNames cities500 (CC BY 4.0, geonames.org) via geonamescache {version('geonamescache')}: "
                      "U.S. places of 500+ people in the MRMS grid, most populous first",
            "big": big,
            "rows": p,
        },
        "zips-v1.json": {
            "v": 1,
            "source": "U.S. Census Bureau 2022 Gazetteer, ZIP Code Tabulation Areas (public domain), "
                      "internal points, via us-zips 2022.9.1",
            "rows": z,
        },
    }
    for name, doc in docs.items():
        path = OUT / name
        path.write_text(json.dumps(doc, ensure_ascii=False, separators=(",", ":")) + "\n")
        print(f"{name}: {len(doc['rows'])} rows, {path.stat().st_size / 1e3:.0f} KB")


if __name__ == "__main__":
    main()
