# Map assets (S08)

The live map at `/map/` (page `src/pages/map.astro`, code `src/scripts/map/`, settings
`src/data/map.yaml`) needs three kinds of built files. None changes often; rebuild one only
when its source changes.

## Color tables: `src/scripts/map/colormaps.json`

```sh
pip install eccopy cmweather matplotlib colorspacious
python design/map/colormaps.py
```

Frames store 8-bit codes (the pipeline's `live/encode.py`), and the map colors them in the
browser with these 256-entry tables. The script prints a color-vision check (CAM02-UCS
distances under full-severity deutan, protan and tritan simulations) for the class palettes.

| Layer | Colors | Source |
| --- | --- | --- |
| Echo type, convectivity | EccoPy's defaults (D09), or the S02 Art glass draft from the legend's switch (or `?palette=artglass`) | `eccopy.core.colormaps` |
| Composite reflectivity | ChaseSpectral, −10 to 70 dBZ (D10) | cmweather |
| Precipitation rate | HomeyerRainbow, 0.1–100 mm/h, log; viridis reversed on the legend's switch. Ian's QPE bins (0.1–200, 16 bins) stay in the script for a QPE layer | cmweather, matplotlib |
| Precipitation type | seven MRMS PrecipFlag classes, every pair ≥ 17 apart under all three simulations | this script |

Choosing the rain-rate map (Nov 25): candidates were scored over the paper at the map's 0.9 opacity
(CAM02-UCS path length, step uniformity, lightness, distance to the paper, the water and the umber lines,
and the three CVD simulations), then drawn on two storm views. HomeyerRainbow had the longest path of
the maps that keep drizzle visible (about 150, against about 110 for viridis; its faintest step is still
23 from the paper). cmocean dense lost light rain over water (7 from the water color, against 24 for HomeyerRainbow), batlow drew drizzle in pink, and the
rainbow maps that start dark (RRate11, CET-R4, plasmidis) gave drizzle the most weight.

The legend's switch remembers the choice per layer in the browser (`localStorage`). Codes 0 (no echo) are clear, 254 (missing) and 255 (no coverage) get a light umber wash.

## Map labels in Geom (D32): `public/map/glyphs/`

MapLibre draws labels from pre-rendered glyph files. Built from the static TTFs in
`design/matplotlib/fonts/` (SIL OFL, `public/map/glyphs/OFL.txt`):

```sh
npx @sakitam-gis/font-maker-cli convert Geom-Regular.ttf Geom-Medium.ttf Geom-SemiBold.ttf Geom-Italic.ttf -o out
```

then each `out/Geom <Weight>/` folder, keeping only the ranges over 200 bytes (Latin, Latin
Extended, Greek, Cyrillic, punctuation), becomes `public/map/glyphs/geom-<weight>/`. The map's
styles name the fonts `geom-regular`, `geom-medium`, `geom-semibold` and `geom-italic`.

## The stand-in basemap: `public/map/basemap/standin-v2.json`

Used if the Protomaps extract (D30; the pipeline's RUNBOOK section 16) fails to load, and with
`?basemap=standin`. Natural Earth (public domain), clipped to 140–48° W, 14–62° N with
mapshaper:

- `ne_50m_land` (simplified to 40 %), `ne_50m_lakes`, `ne_50m_admin_0_boundary_lines_land`
- `ne_50m_admin_1_states_provinces_lines` (U.S., Canada, Mexico)
- `ne_10m_populated_places_simple` with `min_zoom` ≤ 7 (name and `mz`, Natural Earth's own zoom rank)

merged into one GeoJSON with a property `l` (land, lake, country, state, place); that was
`standin-v1.json` (in git history). `standin_coast.py` then adds `coast`: the land and lake
outlines as lines, without the edges of the clipping box, so the map can draw coastlines over
the radar. About 680 KB, or about 165 KB gzipped.

## Coastlines

Drawn over the radar like the borders, in a slate ink of their own (`COAST` in
`src/scripts/map/basemap.ts`). On the Protomaps map the coast is the outline of the `earth`
polygons, so it matches the land and water fill exactly. Lake shores come from the same extract
read no deeper than zoom 5, where the water layer holds only Natural Earth's major lakes; from
zoom 6 it holds every OpenStreetMap pond. Up close the lake shores are therefore a little
generalized beside the water fill. A sharper set would need its own file, for example the big
lakes cut from the zoom-9 extract on the server.

## Saving images and loops

**Save** in the time bar makes a PNG of the frame on screen, or the loop as a video or a GIF, at
the current view, all in the reader's browser. The map's own canvas is read inside MapLibre's
`render` event (no `preserveDrawingBuffer`), and the loop is stepped frame by frame with no
fade, each frame fully loaded first, while the rest of the page is held still (`inert`).

- `src/scripts/map/save.ts` lays out the corners (Ian, Nov 27): the time top left, the color
  bar bottom left, the drop mark and "precip.science" bottom right with the lines a copy must
  carry (unofficial, not a forecast, NOAA MRMS not endorsed by NOAA, © OpenStreetMap), and,
  if asked, the pinned point's values and history (top right, or under the time when narrow).
  On narrow images (phones), where the logo card won't fit beside the color bar, the logo
  joins the time card and those lines go to the foot of the color bar's card, which also puts
  "No radar coverage" on its title row when there's room: two cards, the most map between.
- `video.ts`: [Mediabunny](https://mediabunny.dev) (MPL-2.0) on WebCodecs, H.264 in MP4 where
  the browser can make it, else VP9 or VP8 in WebM; a steady 10 frames a second. `gif.ts`:
  gifenc (MIT). Both load only when a loop is saved; without WebCodecs the loop becomes a GIF.
- Sizes on the long side: PNG up to 2560 px, video 1920, GIF 960. Overlays scale with the
  output but never below their size on screen.

## Place search: `public/map/geo/`

The magnifier under the zoom buttons pins a place by name (Ian, Nov 30): a town and state, a
ZIP code, or a latitude and longitude in most of the usual ways of writing one. The matching is
`src/scripts/map/find.ts` (no imports, so `node find.ts` can test it); the box is `findbox.ts`.
Two files hold the data, loaded only when someone opens the search, and nothing typed leaves the
browser:

- `places-v1.json` (about 270 KB gzipped): 21,400 U.S. places of 500 or more people inside the
  MRMS grid, from GeoNames' cities500 (CC BY 4.0, credited in About), most populous first, so the
  search ranks by order alone. "St." and "Saint", "Ft." and "Fort", "Mt." and "Mount" match either way.
- `zips-v1.json` (about 250 KB gzipped): 33,300 ZIP Code Tabulation Areas from the Census
  Bureau's 2022 Gazetteer (public domain), at their internal points. ZCTAs leave out P.O.-box and
  single-building ZIP codes; the search says so.

```sh
pip install geonamescache==3.0.2
npm pack us-zips@2022.9.1        # in a scratch folder
python design/map/places.py path/to/us-zips-2022.9.1.tgz
```

Bump `-v1` (here and in `findbox.ts`) when the content changes, so browsers don't keep an old copy.

## Tucking the cards away

Each card (the layer menu, the color bar, the time bar) has a three-bar tab (Ian, Nov 30;
`src/scripts/map/drawers.ts`). It slides the card to its edge of the map, leaving a sliver and the
tab; `H` does all three. Which are tucked is remembered per browser, applied by an inline script
in `map.astro` before the first paint. The site header starts tucked to a sliver on every visit,
with its own tab at the top right, above the zoom buttons. The map's corner controls (the scale,
the credits) ride above whatever still shows along the bottom (`updateBottomInsets` in `main.ts`).

## Testing locally

`astro dev` (or `astro build && astro preview`), then open
`http://localhost:4321/map/?data=http://localhost:8787/` with a copy of the bucket's `live/`
folder served on port 8787 by any static server that supports HTTP Range requests and CORS.
The `?data=` switch only works on localhost. `?basemap=standin` skips the Protomaps extract.
