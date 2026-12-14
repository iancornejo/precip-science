// The precip.science live map (S08): MRMS-based layers from R2, colored in the browser.
//
// Frames are PMTiles of 8-bit codes (D28). A custom "frame://" protocol reads a tile through
// the block cache (blocks.ts), gives it the layer's palette (png.ts) and hands MapLibre a
// colored PNG. Two raster sources take turns: the next frame loads into the hidden one, which
// then fades in on top of the current one, so playback never shows a half-drawn frame.
import * as maplibregl from "maplibre-gl";
import type { RasterTileSource, RequestParameters } from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import "maplibre-gl/dist/maplibre-gl.css";
import { PMTiles, Protocol } from "pmtiles";

import { basemap, TERRAIN_CREDIT_SHORT, TERRAIN_LAYER, type Basemap } from "./basemap";
import { stats, tileBytes, reader } from "./blocks";
import { palette, paletteChoices, washChunks, type Palette } from "./colors";
import { Drawers, siteHeaderTab } from "./drawers";
import type { Hit } from "./find";
import { FindBox } from "./findbox";
import { FrameStore, type Frame } from "./frames";
import { BASE_LAYERS, family, isHourly, isStorms, LAYERS, LAYER_ORDER, menuValue, NO_COVERAGE, rasterOf, setPrecipUnits, viewOf, WINDOW_HOURS, type LayerId, type PrecipUnits, type View } from "./layers";
import { highlightCell, legendHtml, setDots, setIsolated, setShares, stormLegendHtml } from "./legend";
import { pointDots } from "./idurpoint";
import { onePixel, recolor } from "./png";
import { latlon, PointPanel, readPoint, type PanelContext } from "./panel";
import { RadarSites } from "./radars";
import { histogram, type ViewBox } from "./sample";
import { drawOverlays, gifWriter, loadFonts, outputSize, videoWriter, type LoopWriter, type PointInfo, type Scene } from "./save";
import { compose, composePage, extensionFor, PAGE_W, pageHeight, plan, ptPresent, type Extras, type Place, type Plan, type PointSave, type StormSave } from "./savenext";
import { statList } from "./stormstats";
import { duration, StormLayer, type StormMode } from "./storms";
import { vscroll } from "./vscroll";
import { ECHO_ALPHA, ECHO_DEFAULT, ECHO_MODES, TRAILS_DEFAULT, TRAIL_MODES, type EchoMode, type TrailMode } from "./stormstyle";
import { summarize } from "./summary";
import { ago, agoHtml, fileStamp, fixedDigits, localClock, stamp, utcClock, utcDay, utcStamp, windowStamp } from "./timefmt";

interface Config {
  index: string;
  catalog: string;
  radars: string;
  basemap: { pmtiles: string; standin: string };
  defaultLayer: LayerId;
  windows: { hours: number; step: number }[];
  staleMin: number;
  storms: "off" | "preview" | "on";
  next: "off" | "preview" | "on";
}

const cfg: Config = JSON.parse(document.getElementById("map-config")!.textContent!);
const $ = <T extends HTMLElement>(sel: string) => document.querySelector(sel) as T;
const app = $<HTMLElement>(".mapapp");
const params = new URLSearchParams(location.search);

// Local testing: ?data=http://localhost:8787/ points the map at a local copy of the bucket.
const local = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
const dataOverride = local ? params.get("data") : null;
// S12: the storm layer, everyone's at "on" (M3), or only at /map/?storms while it's a preview
const stormsOn = cfg.storms === "on" || (cfg.storms === "preview" && params.has("storms"));
// The Dec 13 round (Ian): saving's overhaul, the storm panel's splits switch, mergers popping up and
// precipitation type. Everyone's at "on", or only at /map/?next while it's a preview.
const nextOn = cfg.next === "on" || (cfg.next === "preview" && params.has("next"));
const store = new FrameStore(
  dataOverride ? new URL("live/index.json", dataOverride).href : cfg.index,
  dataOverride ? new URL("live/catalog.json", dataOverride).href : cfg.catalog,
  dataOverride ?? undefined,
);
const OPACITY = 0.9;
const SPEEDS = [900, 450, 225, 110];     // ms per frame: 0.5x, 1x, 2x, 4x (the last frame stays 3x as long)

// ---------------------------------------------------------------- state
const state = {
  layer: cfg.defaultLayer as LayerId,
  view: "all" as View,        // S20's Rain/Snow/All, kept while switching between its two layers
  isolate: null as number | null,   // the ID matrix cell shown alone on the map (legend click), if any
  precip: "mm" as PrecipUnits,      // P48's units (its legend's switch; mm by default)
  win: 0,
  loop: [] as Frame[],
  idx: -1,
  follow: true,               // stay on the newest frame as new ones arrive
  playing: false,
  speed: 1,
  grid: null as ViewBox | null,
  pal: {} as Partial<Record<LayerId, string>>,   // color choice per layer (the legend's switch)
  terrain: false,
  labels: true,               // the basemap's place, water and road names
  stormTrails: TRAILS_DEFAULT as TrailMode,   // S12: the storm layer's trails and the reflectivity under them (Ian, Dec 6)
  stormEcho: ECHO_DEFAULT as EchoMode,
  // S12: with a storm tapped, the time bar runs over its family's life at every scan (Ian, Dec 9);
  // `follow` while the family is still going, so new scans extend it
  life: null as null | { start: number; end: number; follow: boolean },
};

// Remembered in this browser only; storage can be missing or refuse, which is fine.
try { Object.assign(state.pal, JSON.parse(localStorage.getItem("precip-map-colors") ?? "{}")); } catch { /* none */ }
const LABELS_KEY = "precip-map-labels";
try { state.labels = localStorage.getItem(LABELS_KEY) !== "off"; } catch { /* none */ }
const urlPalette = params.get("palette");               // ?palette=artglass: Art glass ECCO colors
if (urlPalette) for (const l of ["echo_type", "convectivity"] as LayerId[]) state.pal[l] = urlPalette;
try { if (localStorage.getItem("precip-map-units") === "in") state.precip = "in"; } catch { /* none */ }
const STORM_TRAILS_KEY = "precip-map-storm-trails", STORM_ECHO_KEY = "precip-map-storm-echo";
try {
  const t = localStorage.getItem(STORM_TRAILS_KEY) as TrailMode | null;
  if (t && TRAIL_MODES.includes(t)) state.stormTrails = t;
  const e = localStorage.getItem(STORM_ECHO_KEY) as EchoMode | null;
  if (e && ECHO_MODES.includes(e)) state.stormEcho = e;
} catch { /* none */ }
setPrecipUnits(state.precip);
function savePalettes() {
  try { localStorage.setItem("precip-map-colors", JSON.stringify(state.pal)); } catch { /* none */ }
}

function readHash() {
  const h = new URLSearchParams(location.hash.slice(1));
  const l = h.get("layer") as LayerId | null;
  if (l && LAYER_ORDER.includes(l) && (l !== "storms" || stormsOn)) state.layer = l;
  state.view = viewOf(state.layer) ?? state.view;
  const w = Number(h.get("loop"));
  const wi = cfg.windows.findIndex((x) => x.hours === w);
  if (wi >= 0) state.win = wi;
}

function writeHash() {
  const h = new URLSearchParams(location.hash.slice(1));
  h.set("layer", state.layer);
  h.set("loop", String(cfg.windows[state.win].hours));
  setHash(h);
}

function setHash(h: URLSearchParams) {
  history.replaceState(null, "", `${location.pathname}${location.search}#${h.toString().replace(/%2F/g, "/").replace(/%2C/g, ",")}`);
}

/**
 * The pinned point rides in the link (wishlist, Nov 30): #pin=lat,lon, plus &place= when it came from
 * the search, so a shared link opens on the same spot with its panel. Four decimals is about 10 m.
 */
function hashPin(): { lon: number; lat: number; place: string | null } | null {
  const h = new URLSearchParams(location.hash.slice(1));
  const m = /^\s*(-?\d{1,2}(?:\.\d+)?),\s*(-?\d{1,3}(?:\.\d+)?)\s*$/.exec(h.get("pin") ?? "");
  if (!m) return null;
  const lat = Number(m[1]), lon = Number(m[2]);
  if (!(Math.abs(lat) <= 85 && Math.abs(lon) <= 180)) return null;
  const place = (h.get("place") ?? "").trim().slice(0, 80);
  return { lat, lon, place: place || null };
}

function writePin() {
  const h = new URLSearchParams(location.hash.slice(1));
  if (pinned) {
    h.set("pin", `${pinned.lat.toFixed(4)},${pinned.lon.toFixed(4)}`);
    if (pinnedPlace) h.set("place", pinnedPlace);
    else h.delete("place");
  } else {
    h.delete("pin");
    h.delete("place");
  }
  setHash(h);
}

/** A layer's colors (the storm layer's raster is the composite, so its colors are the composite's). */
const pal = (layer: LayerId): Palette => {
  const l = rasterOf(layer);
  return palette(l, family(l) === "idur" && state.isolate !== null ? `iso${state.isolate}` : state.pal[l] ?? null);
};

// ---------------------------------------------------------------- the frame protocol
let noCov: Uint8Array | null = null;
async function frameTile(req: RequestParameters): Promise<{ data: ArrayBuffer }> {
  const m = /^frame:\/\/(.+)\/([a-z0-9_]+)\/([a-z0-9-]+)\/(\d+)\/(\d+)\/(\d+)$/.exec(req.url);
  if (!m) throw new Error(`bad frame url ${req.url}`);
  const layer = m[2] as LayerId;
  const chunks = m[3] === "wash" ? washChunks(layer) : palette(layer, m[3]).chunks;
  const bytes = await tileBytes(decodeURIComponent(m[1]), +m[4], +m[5], +m[6]);
  const png = recolor(bytes ?? (noCov ??= await onePixel(NO_COVERAGE)), chunks);
  return { data: png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength) as ArrayBuffer };
}

const template = (f: Frame, layer: LayerId) =>
  `frame://${encodeURIComponent(f.url)}/${layer}/${pal(layer).id}/{z}/{x}/{y}`;
const washTemplate = (f: Frame, layer: LayerId) =>
  `frame://${encodeURIComponent(f.url)}/${layer}/wash/{z}/{x}/{y}`;

// ---------------------------------------------------------------- map
maplibregl.setWorkerUrl(workerUrl);
const pmtilesProtocol = new Protocol();
maplibregl.addProtocol("pmtiles", pmtilesProtocol.tile);
maplibregl.addProtocol("frame", frameTile);

let map: maplibregl.Map;
let base: Basemap;
let labelLayers: string[] = [];
let radars: RadarSites | null = null;      // the radar sites, US and Canadian (S09), added once the map has loaded
let storms: StormLayer | null = null;      // S12: TITAN's storms, added once the map has loaded

function setLabels(on: boolean) {
  state.labels = on;
  for (const id of labelLayers) map.setLayoutProperty(id, "visibility", on ? "visible" : "none");
  try { localStorage.setItem(LABELS_KEY, on ? "on" : "off"); } catch { /* private mode */ }
}

async function createMap() {
  base = await basemap({
    pmtiles: cfg.basemap.pmtiles,
    standin: cfg.basemap.standin,
    origin: location.origin,
    probe: async () => {
      if (params.get("basemap") === "standin") return false;
      const p = new PMTiles(cfg.basemap.pmtiles);
      const h = await p.getHeader();
      pmtilesProtocol.add(p);
      return h.maxZoom > 0;
    },
  });
  app.dataset.basemap = base.kind;
  // Every symbol layer in the basemap style is a label (the radar layers are rasters, and the radar
  // sites are added later, outside this list), so hidden labels can be set in the style itself and
  // never flash on at load.
  labelLayers = base.style.layers.filter((l) => l.type === "symbol").map((l) => l.id);
  if (!state.labels) {
    for (const l of base.style.layers) if (l.type === "symbol") l.layout = { ...l.layout, visibility: "none" };
  }

  map = new maplibregl.Map({
    container: "map",
    style: base.style,
    bounds: [[-125, 24.5], [-66.5, 49.5]],
    fitBoundsOptions: { padding: { top: 70, bottom: 150, left: 20, right: 20 } },
    minZoom: 2,
    maxZoom: 11,
    renderWorldCopies: false,
    dragRotate: false,
    pitchWithRotate: false,
    touchPitch: false,
    fadeDuration: 0,
    hash: "view",
    attributionControl: false,      // our own small watermark instead (renderCredits), always visible
  });
  // With no view in the link, fit the lower 48 between the cards along the top and bottom.
  if (!/(^|[#&])view=/.test(location.hash)) {
    map.once("load", () => {
      const box = map.getContainer().getBoundingClientRect();
      const shown = (sel: string) => [...document.querySelectorAll<HTMLElement>(sel)].map((e) => e.getBoundingClientRect())
        .filter((r) => Math.min(r.right, box.right) - Math.max(r.left, box.left) > 12 && r.top < box.bottom - 1);
      const top = Math.max(box.top, ...shown(".map-top .map-card").map((r) => r.bottom));
      const bot = Math.min(box.bottom, ...shown(".map-bottom .map-card, .map-bottom .map-tab").map((r) => r.top));
      const pad = {
        top: Math.max(20, top - box.top + 8),
        bottom: Math.max(20, box.bottom - bot + 8),
        left: 16, right: 16,
      };
      if (pad.top + pad.bottom < box.height - 120) map.fitBounds([[-125, 24.5], [-66.5, 49.5]], { padding: pad, animate: false });
    });
  }
  map.getCanvas().setAttribute("aria-label", "Radar map. The time controls below it carry a text summary of the frame.");
  map.touchZoomRotate.disableRotation();
  map.keyboard.disableRotation();
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
  map.addControl(findControl, "top-right");
  map.addControl(new maplibregl.ScaleControl({ unit: "imperial", maxWidth: 90 }), "bottom-left");
  map.addControl(watermark, "bottom-right");
  renderCredits();
  const bottom = document.querySelector(".map-bottom") as HTMLElement;
  const insets = new ResizeObserver(() => updateBottomInsets());
  insets.observe(bottom);
  insets.observe(document.querySelector("#map-legend") as HTMLElement);   // it can grow while the time bar sets the row's height
  map.on("resize", () => updateBottomInsets());
  (window as unknown as Record<string, unknown>).__map = { map, stats };    // for debugging and tests
}

// ---------------------------------------------------------------- UI references
const ui = {
  play: $<HTMLButtonElement>("#map-play"),
  prev: $<HTMLButtonElement>("#map-prev"),
  next: $<HTMLButtonElement>("#map-next"),
  latest: $<HTMLButtonElement>("#map-latest"),
  life: $<HTMLButtonElement>("#map-life"),             // S12: a tapped storm's life on the time bar
  lifeText: $<HTMLElement>("#map-life .map-life-text"),
  speed: $<HTMLSelectElement>("#map-speed"),
  gotoOpen: $<HTMLButtonElement>("#map-goto-open"),
  barToggle: $<HTMLButtonElement>("#map-bar-toggle"),
  gotoForm: $<HTMLFormElement>("#map-goto"),
  gotoTime: $<HTMLInputElement>("#map-goto-time"),
  gotoUtc: $<HTMLElement>("#map-goto-utc"),
  terrain: $<HTMLInputElement>("#map-terrain"),
  labels: $<HTMLInputElement>("#map-labels"),
  radars: $<HTMLInputElement>("#map-radars"),
  saveOpen: $<HTMLButtonElement>("#map-save-open"),
  saveForm: $<HTMLFormElement>("#map-save"),
  savePoint: $<HTMLInputElement>("#map-save-point"),
  savePinHint: $<HTMLElement>("#map-save-pinhint"),
  saveFormat: $<HTMLElement>("#map-save-format"),
  saveKindSeg: $<HTMLElement>("#map-save-kind"),
  timebar: $<HTMLElement>("#map-timebar"),
  saveInfo: $<HTMLElement>("#map-save-info"),
  saveGo: $<HTMLButtonElement>("#map-save-go"),
  saveClose: $<HTMLButtonElement>("#map-save-close"),
  saveStatus: $<HTMLElement>("#map-save-status"),
  saveResult: $<HTMLElement>("#map-save-result"),
  saveDownload: $<HTMLAnchorElement>("#map-save-download"),
  saveShare: $<HTMLButtonElement>("#map-save-share"),
  saveFile: $<HTMLElement>("#map-save-file"),
  // the Dec 13 round: a tapped storm's numbers in the saved image, and a second file (its charts alone)
  saveStorm: $<HTMLElement>("#map-save-storm"),
  saveStormName: $<HTMLElement>("#map-save-storm-name"),
  saveStats: $<HTMLElement>("#map-save-stats"),
  saveCharts: $<HTMLInputElement>("#map-save-charts"),
  saveLegend: $<HTMLInputElement>("#map-save-legend"),
  saveDownload2: $<HTMLAnchorElement>("#map-save-download2"),
  saveFile2: $<HTMLElement>("#map-save-file2"),
  slider: $<HTMLInputElement>("#map-slider"),
  time: $<HTMLElement>("#map-time"),
  age: $<HTMLElement>("#map-age"),
  loading: $<HTMLElement>("#map-loading"),
  legend: $<HTMLElement>("#map-legend"),
  summary: $<HTMLElement>("#map-summary"),
  banner: $<HTMLElement>("#map-banner"),
  layers: $<HTMLFormElement>("#map-layers"),
  windows: $<HTMLFormElement>("#map-windows"),
  about: $<HTMLDialogElement>("#map-about"),
  aboutOpen: $<HTMLButtonElement>("#map-about-open"),
};
const panel = new PointPanel($<HTMLElement>("#map-panel"), () => unpin());
let pinned: { lon: number; lat: number } | null = null;
let pinMarker: maplibregl.Marker | null = null;
let drawers: Drawers | null = null;          // the cards' tabs, set up in start()
siteHeaderTab($<HTMLButtonElement>("#map-site-tab"), document.getElementById("site-header"));

/** The credits as a small watermark in the map's bottom-right corner (Ian, Nov 30: the credit line
 *  in the time bar cluttered the map). It keeps what has to stay on the map itself, the radar's
 *  source and the basemap's (OpenStreetMap's licence asks for its credit on the map), and its
 *  Credits button opens the full list in the About dialog. */
class Watermark implements maplibregl.IControl {
  readonly el = document.createElement("div");
  onAdd() {
    this.el.className = "maplibregl-ctrl map-watermark";
    this.el.addEventListener("click", (e) => {
      if (!(e.target as HTMLElement).closest(".map-watermark-credits")) return;
      ui.about.showModal();
      document.getElementById("map-about-credits")?.scrollIntoView({ block: "start" });
    });
    return this.el;
  }
  onRemove() { this.el.remove(); }
}
const watermark = new Watermark();

function renderCredits() {
  // each phrase stays whole; on narrow screens the line breaks only between phrases
  watermark.el.innerHTML = [
    `Radar: <a href="https://www.nssl.noaa.gov/projects/mrms/">NOAA MRMS</a>`,
    base.attribution.replace(/^Basemap: /, ""),
    ...(state.terrain ? [TERRAIN_CREDIT_SHORT] : []),
    `<button type="button" class="map-linkbtn map-watermark-credits">Credits</button>`,
  ].map((x) => `<span class="map-watermark-ph">${x}</span>`).join(" · ");
}

/** The magnifier under the zoom buttons: opens the place search (findbox.ts). */
const SEARCH_ICON = `<svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><circle cx="7.6" cy="7.6" r="4.9" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="m11.3 11.3 4.2 4.2" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/></svg>`;
class FindControl implements maplibregl.IControl {
  readonly el = document.createElement("div");
  readonly btn = document.createElement("button");
  onAdd() {
    this.el.className = "maplibregl-ctrl maplibregl-ctrl-group";
    this.btn.type = "button";
    this.btn.className = "map-find-btn";
    this.btn.setAttribute("aria-label", "Find a place");
    this.btn.setAttribute("aria-controls", "map-find");
    this.btn.setAttribute("aria-expanded", "false");
    this.btn.title = "Find a place (/)";
    this.btn.innerHTML = SEARCH_ICON;
    this.btn.addEventListener("click", () => (finder.isOpen ? finder.close() : finder.open(this.btn)));
    this.el.append(this.btn);
    return this.el;
  }
  onRemove() { this.el.remove(); }
}
const findControl = new FindControl();
const finder = new FindBox($<HTMLFormElement>("#map-find"), (h) => goToPlace(h));

/** A place from the search: fly there and pin it, named in the panel. */
function goToPlace(h: Hit) {
  const zoom = Math.max(map.getZoom(), h.kind === "coords" ? 7 : 8);
  if (isStorms(state.layer)) {                 // the storm layer pins nothing: just go there (Dec 3)
    map.flyTo({ center: [h.lon, h.lat], zoom, maxDuration: 2000 });
    return;
  }
  const c = map.getCenter();
  const there = Math.abs(c.lng - h.lon) < 1e-5 && Math.abs(c.lat - h.lat) < 1e-5 && Math.abs(map.getZoom() - zoom) < 1e-3;
  if (!there) {
    map.once("moveend", () => settlePin());     // then nudge it out from under a card, if need be
    map.flyTo({ center: [h.lon, h.lat], zoom, maxDuration: 2000 });
  }
  pin(h.lon, h.lat, h.pinLabel, there);
}

/**
 * Lift the map's corner controls (the scale, the credits) above whatever shows along the bottom
 * below each one: the cards, or a tucked card's tab (Ian, Nov 30). A tucked card's sliver is
 * left out; the controls sit just above it.
 */
let layersScroll: (() => void) | null = null;
const phoneLayout = window.matchMedia("(max-width: 720px)");
function updateBottomInsets() {
  if (!map) return;
  const box = map.getContainer().getBoundingClientRect();
  // desktop: the layer card is as tall as the room above the legend card, and scrolls past it (Ian, Dec 9)
  if (phoneLayout.matches) ui.layers.style.maxHeight = "";
  else {
    const top = ui.layers.getBoundingClientRect().top;
    const legend = document.querySelector<HTMLElement>('.map-drawer[data-drawer="legend"]:not([data-tucked="true"]) .map-legend');
    const below = legend ? legend.getBoundingClientRect().top : box.bottom;
    ui.layers.style.maxHeight = `${Math.max(160, Math.round(below - top - 12))}px`;
  }
  layersScroll?.();
  const rects = [...document.querySelectorAll<HTMLElement>(".map-bottom .map-card, .map-bottom .map-tab")]
    .map((e) => e.getBoundingClientRect())
    .filter((r) => Math.min(r.right, box.right) - Math.max(r.left, box.left) > 12 && r.top < box.bottom - 1);
  // the corner panels (a pinned point, a tapped storm) stop above the time bar where it runs under them
  const pl = box.right - 356, pr = box.right - 56;          // .map-panel: right 56px, 300px wide
  const under = Math.min(box.bottom, ...rects.filter((r) => r.right > pl && r.left < pr).map((r) => r.top));
  app.style.setProperty("--map-bottom-panel", `${Math.max(0, Math.round(box.bottom - under))}px`);
  for (const corner of ["left", "right"] as const) {
    const c = map.getContainer().querySelector(`.maplibregl-ctrl-bottom-${corner}`)?.getBoundingClientRect();
    if (!c) continue;
    const top = Math.min(box.bottom, ...rects.filter((r) => r.right > c.left && r.left < c.right).map((r) => r.top));
    app.style.setProperty(`--map-bottom-${corner}`, `${Math.max(0, Math.round(box.bottom - top + (top < box.bottom ? 4 : 0)))}px`);
  }
}

/** A crosshair on the pinned point, so it's clear which spot the panel describes. */
let pinnedPlace: string | null = null;     // the search's name for it, if it came from there
function pin(lon: number, lat: number, place: string | null = null, settle = true) {
  pinned = { lon, lat };
  pinnedPlace = place;
  if (!pinMarker) {
    const el = document.createElement("div");
    el.className = "map-pin";
    el.setAttribute("aria-hidden", "true");
    el.innerHTML = `<svg width="34" height="34" viewBox="0 0 34 34"><g fill="none" stroke-linecap="round">
      <g stroke="#F7F2E8" stroke-width="5"><circle cx="17" cy="17" r="7"/><path d="M17 2v7M17 25v7M2 17h7M25 17h7"/></g>
      <g stroke="#2E241D" stroke-width="2"><circle cx="17" cy="17" r="7"/><path d="M17 2v7M17 25v7M2 17h7M25 17h7"/></g></g></svg>`;
    pinMarker = new maplibregl.Marker({ element: el });
  }
  pinMarker.setLngLat([lon, lat]).addTo(map);
  panel.show(panelContext(), lon, lat, true, place);
  updateDots();
  writePin();
  if (settle) settlePin();
  if (!ui.saveForm.hidden && !saving) updateSaveForm();
}

function unpin() {
  pinned = null;
  pinnedPlace = null;
  pinMarker?.remove();
  panel.hide();
  updateDots();
  writePin();
  if (!ui.saveForm.hidden && !saving) updateSaveForm();
}

/**
 * Pan the map, if need be, so the crosshair isn't hidden under the panel or a card. It acts for a
 * few seconds after a pin or a tab switch (the panel grows as its values and history arrive), and
 * stops as soon as the reader moves the map themselves.
 */
let pinSettleUntil = 0;
function keepPinVisible() {
  if (!pinned || !panel.visible || performance.now() > pinSettleUntil) return;
  const box = map.getContainer().getBoundingClientRect();
  const pt = map.project([pinned.lon, pinned.lat]);
  const x = box.left + pt.x, y = box.top + pt.y, m = 22;
  const under = (r: DOMRect) => r.width > 0 && x > r.left - m && x < r.right + m && y > r.top - m && y < r.bottom + m;
  const cards = [...document.querySelectorAll<HTMLElement>(".map-card")].map((c) => c.getBoundingClientRect());
  if (!cards.some(under)) return;
  const p = $<HTMLElement>("#map-panel").getBoundingClientRect();
  let tx = x, ty = y;
  if (p.width > box.width * 0.6) {
    // Phones: the panel spans the map, so aim for the middle of the gap between it and the cards below.
    const below = $<HTMLElement>(".map-bottom").getBoundingClientRect().top;
    if (below - p.bottom < 3 * m) return;
    ty = (p.bottom + below) / 2;
  } else if (under(p)) {
    tx = p.left - 3 * m;    // wider screens: just left of the panel
  } else return;
  map.panBy([x - tx, y - ty], { duration: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 300 });
}
function settlePin() {
  pinSettleUntil = performance.now() + 4000;
  requestAnimationFrame(() => keepPinVisible());
}
new ResizeObserver(() => keepPinVisible()).observe($<HTMLElement>("#map-panel"));
$<HTMLElement>("#map-panel").addEventListener("click", (e) => {
  if ((e.target as Element).closest("[role=tab]")) settlePin();
});

// ---------------------------------------------------------------- double-buffered frames
let front = "radar-a";
const shown: Record<string, string> = {};
let showGen = 0;

function whenIdle(): Promise<void> {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      map.off("idle", finish);
      resolve();
    };
    const timer = setTimeout(finish, 6000);
    map.once("idle", finish);
    map.triggerRepaint();
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let chain: Promise<unknown> = Promise.resolve();

/** Show a frame. Calls run one after another, and a call that's been overtaken skips. */
function display(f: Frame, layer: LayerId, fadeMs = 0): Promise<boolean> {
  const gen = ++showGen;
  const echo = template(f, layer), wash = washTemplate(f, layer);
  const run = chain.then(() => swap(echo, wash, fadeMs, gen));
  chain = run.catch(() => false);
  return run;
}

const washOf = (id: string) => (id === "radar-a" ? "wash-a" : "wash-b");

/**
 * The echo layers' opacity. Under the storms the reflectivity is faded by default, or full, or off
 * (Ian, Dec 6: to see the tracks and the storms' history better); the wash (no coverage) stays.
 */
const echoTarget = () => OPACITY * (isStorms(state.layer) ? ECHO_ALPHA[state.stormEcho] : 1);
function applyEcho() {
  if (!state.grid) return;
  map.setPaintProperty(front, "raster-opacity", echoTarget());
  map.setPaintProperty(front === "radar-a" ? "radar-b" : "radar-a", "raster-opacity", 0);
}

async function swap(echo: string, wash: string, fadeMs: number, gen: number): Promise<boolean> {
  if (gen !== showGen) return false;
  if (shown[front] === echo && shown[washOf(front)] === wash) {
    map.setPaintProperty(front, "raster-opacity", echoTarget());   // the same frame, maybe now under the storms or not
    return true;
  }
  const back = front === "radar-a" ? "radar-b" : "radar-a";
  for (const [id, tpl] of [[back, echo], [washOf(back), wash]] as const) {
    if (shown[id] !== tpl) {
      (map.getSource(id) as RasterTileSource).setTiles([tpl]);
      shown[id] = tpl;
    }
  }
  await whenIdle();
  if (gen !== showGen) return false;
  map.moveLayer(back, base.radarBefore);                  // the incoming frame goes on top
  map.setPaintProperty(washOf(back), "raster-opacity", OPACITY);   // the wash switches at once
  map.setPaintProperty(washOf(front), "raster-opacity", 0);
  await crossfade(back, front, fadeMs);
  front = back;
  return true;
}

/**
 * Fade the incoming frame in over the outgoing one so their combined opacity stays OPACITY
 * throughout: incoming b goes 0 → OPACITY, outgoing (OPACITY − b) / (1 − b). Where both frames
 * have echo, the colors blend with no darkening; echo that appears or goes away fades in or out.
 * (Fading the incoming frame in over the outgoing one at full strength made every step darken,
 * then snap back.)
 */
function crossfade(back: string, frontId: string, ms: number): Promise<void> {
  const set = (b: number) => {              // b: the incoming frame's share of the target (echoTarget, below OPACITY when faded)
    const top = echoTarget();
    map.setPaintProperty(back, "raster-opacity", b * top);
    map.setPaintProperty(frontId, "raster-opacity", b >= 1 ? 0 : (top - b * top) / (1 - b * top));
  };
  if (ms <= 0) { set(1); return Promise.resolve(); }
  return new Promise((resolve) => {
    let done = false;
    const t0 = performance.now();
    const finish = () => { if (done) return; done = true; set(1); resolve(); };
    const step = (now: number) => {
      if (done) return;
      const k = Math.min(1, (now - t0) / ms);
      if (k >= 1) return finish();
      set(k);
      requestAnimationFrame(step);
    };
    set(0);
    requestAnimationFrame(step);
    setTimeout(finish, ms + 250);                         // a hidden tab doesn't run animation frames
  });
}

/** The two radar sources, added once the first frame's header gives the grid's bounds. */
async function ensureRadar(f: Frame) {
  if (state.grid) return;
  const h = await reader(f.url).getHeader();
  if (state.grid) return;
  state.grid = { west: h.minLon, south: h.minLat, east: h.maxLon, north: h.maxLat };
  addRadar(f, state.grid);
}

function addRadar(first: Frame, grid: ViewBox) {
  // Bottom to top: the two wash layers (missing, no coverage), then the two echo layers.
  for (const id of ["wash-a", "wash-b", "radar-a", "radar-b"]) {
    const tpl = id.startsWith("wash") ? washTemplate(first, rasterOf(state.layer)) : template(first, rasterOf(state.layer));
    map.addSource(id, {
      type: "raster",
      tiles: [tpl],
      tileSize: 256,
      minzoom: 0,
      maxzoom: 7,
      bounds: [grid.west, grid.south, grid.east, grid.north],
    });
    map.addLayer({
      id, type: "raster", source: id,
      paint: {
        "raster-opacity": id === "radar-a" ? echoTarget() : id === "wash-a" ? OPACITY : 0,
        "raster-opacity-transition": { duration: 0, delay: 0 },
        "raster-resampling": "nearest",
        "raster-fade-duration": 0,
      },
    }, base.radarBefore);
    shown[id] = tpl;
  }
}

// ---------------------------------------------------------------- loop and time
const win = () => cfg.windows[state.win];
const windowLabel = () => `${win().hours} hr`;
const current = (): Frame | undefined => state.loop[state.idx];
/**
 * S20's layers (ID and P48) are 48-hr windows, one an hour (Ian, Dec 2): the time bar steps through
 * them and shows each one's period; there's nothing to play, and no loop length, time picker or speed.
 */
const windowMode = (layer: LayerId = state.layer) => isHourly(layer);

/** The loop around `anchor`: centered on it, or ending at it (the time picker). */
function rebuildLoop(anchor: number | "latest", mode: "center" | "end" = "center") {
  const latest = store.latest(state.layer);
  if (!latest) {
    state.loop = [];
    state.idx = -1;
    return;
  }
  if (state.life && isStorms(state.layer)) { // a tapped storm's life, every scan of it
    const { start, end, follow } = state.life;
    state.loop = store.all("storms").filter((f) => f.t >= start - 1e3 && (follow || f.t <= end + 1e3));
    if (!state.loop.length) state.loop = [latest];
    let best = state.loop.length - 1;
    if (anchor !== "latest") state.loop.forEach((f, i) => { if (Math.abs(f.t - anchor) < Math.abs(state.loop[best].t - anchor)) best = i; });
    state.idx = best;
    return;
  }
  if (windowMode()) {                         // every window online; the one ending at or before the anchor
    state.loop = store.all(state.layer);
    let i = state.loop.length - 1;
    if (anchor !== "latest") {
      i = 0;
      state.loop.forEach((f, k) => { if (f.t <= anchor + 3 * 60e3) i = k; });
    }
    state.idx = i;
    return;
  }
  const w = win();
  const end = anchor === "latest" ? latest.t
    : Math.min(latest.t, mode === "end" ? anchor : anchor + (w.hours * 3600e3) / 2);
  state.loop = store.window(state.layer, end, w.hours, w.step);
  if (!state.loop.length) state.loop = [latest];
  if (anchor === "latest") state.idx = state.loop.length - 1;
  else {
    let best = 0;
    state.loop.forEach((f, i) => { if (Math.abs(f.t - anchor) < Math.abs(state.loop[best].t - anchor)) best = i; });
    state.idx = best;
  }
}

function updateTimeUi() {
  const f = current();
  const n = state.loop.length;
  ui.slider.max = String(Math.max(0, n - 1));
  ui.slider.value = String(Math.max(0, state.idx));
  ui.slider.disabled = n < 2;
  if (!f) {
    ui.time.textContent = "No frames online";
    ui.slider.setAttribute("aria-valuetext", "No frames");
    return;
  }
  if (windowMode()) {
    const w = windowStamp(f.t, WINDOW_HOURS);
    ui.time.innerHTML = w.html;
    localLine = w.localHtml;
    windowStart = w.startHtml;
    windowDates = w.datesText;
    ui.slider.setAttribute("aria-valuetext", `${w.text}, window ${state.idx + 1} of ${n}`);
  } else {
    const s = stamp(f.t, Date.now(), loopWithDate());
    ui.time.innerHTML = s.html;
    localLine = s.localHtml;
    ui.slider.setAttribute("aria-valuetext", `${s.text}, frame ${state.idx + 1} of ${n}`);
  }
  const latest = store.latest(state.layer);
  const isLatest = latest && f.t === latest.t;
  ui.latest.disabled = !!isLatest && state.follow;
  ui.latest.setAttribute("aria-pressed", String(!!isLatest && state.follow));
  updateAge();
}

let localLine = "";
let windowStart = "";
let windowDates = "";
function updateAge() {
  const latest = store.latest(state.layer);
  if (!latest) return;
  const f = current();
  const lag = f ? latest.t - f.t : 0;
  if (windowMode()) {                         // the window's start; wider screens add how far it is from the newest
    const back = Math.round(lag / 3600e3);
    const rel = back ? `${back} hr before the newest` : "newest window";
    ui.age.innerHTML = `<span class="map-wide">From ${windowStart} UTC · ${rel}</span><span class="map-narrow">${windowDates}</span>`;
  } else {
    const age = lag > 60e3 ? `${agoHtml(f!.t, Date.now(), true)} · newest ${agoHtml(latest.t)}` : `<span class="map-wide">Newest frame, </span>${agoHtml(latest.t)}`;
    ui.age.innerHTML = `<span class="map-local-2">${localLine} · </span>${age}`;
  }
  // S20's hourly frames come about 90 min after their hour: stale only past 3 h
  const stale = Date.now() - latest.t > (isHourly(state.layer) ? 180 : cfg.staleMin) * 60e3;
  setBanner(stale ? `No new ${LAYERS[state.layer].label.toLowerCase()} frames for ${ago(latest.t).replace(" ago", "")}. The pipeline may be paused or catching up.` : null);
}

function setBanner(text: string | null) {
  ui.banner.hidden = !text;
  ui.banner.textContent = text ?? "";
}

async function showIdx(i: number, announce = true, fadeMs = 0) {
  if (!state.loop.length) return;
  state.idx = Math.max(0, Math.min(state.loop.length - 1, i));
  updateTimeUi();
  const f = current()!;
  await present(f, fadeMs, stormMode());
  if (announce && !state.playing) scheduleSummary();
  if (panel.visible) refreshPanel();
  if (pinned && !state.playing && family(state.layer) === "idur") updateDots();
}

/** How the storm layer draws tracks for what's on screen (storms.ts): playing, the newest scan, or held still. */
function stormMode(): StormMode {
  if (state.playing) return "play";
  const latest = store.latest(state.layer), f = current();
  return latest && f && f.t === latest.t ? "latest" : "still";
}

/**
 * Show a frame of the layer on screen. The storm layer's frames are its storm files: their storms are
 * drawn over the composite at the same time (D27's 2-min frames; older than 6 hr, the nearest one).
 * A frame whose file has gone leaves the image on screen as it is (Ian, Dec 13: hold, don't blank).
 */
async function present(f: Frame, fadeMs: number, mode: StormMode): Promise<boolean> {
  if (!isStorms(state.layer)) {
    if (!(await online(f, state.layer))) return false;
    await ensureRadar(f);
    return display(f, state.layer, fadeMs);
  }
  const drawn = storms!.show(f, mode);
  const r = state.stormEcho === "off" ? store.nearest("composite", f.t, 4) : await underStorms(f.t);
  if (r) await ensureRadar(r).catch(() => {});
  await drawn;
  return r && state.stormEcho !== "off" ? display(r, "composite", fadeMs) : true;   // off: no reflectivity to load
}

/**
 * Whether a frame's file is still online. The pipeline thins frames older than 6 hr to one per 6 min
 * (D29) and removes them at 48 hr, so a list read earlier can name a file that's gone; one that answers
 * 404 is forgotten. Its header is the first thing its tiles need, so this costs nothing extra.
 */
async function online(f: Frame, layer: LayerId): Promise<boolean> {
  try {
    await reader(f.url).getHeader();
    return true;
  } catch (e) {
    if (/^(403|404|410) for /.test(e instanceof Error ? e.message : String(e))) store.forget(layer, f);
    return false;
  }
}

/** The composite under the storms at `t`: the nearest one still online within 4 min, if any. */
async function underStorms(t: number): Promise<Frame | undefined> {
  for (let k = 0; k < 4; k++) {
    const c = store.nearest("composite", t, 4);
    if (!c || (await online(c, "composite"))) return c;
    if (store.nearest("composite", t, 4) === c) return undefined;    // a network error, not gone: hold
  }
  return undefined;
}

// ---------------------------------------------------------------- summary, legend, panel
let summaryTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleSummary() {
  if (summaryTimer) clearTimeout(summaryTimer);
  summaryTimer = setTimeout(async () => {
    const f = current();
    if (!f || !state.grid) return;
    const b = map.getBounds();
    if (isStorms(state.layer)) {                           // S12: the storms in view
      ui.summary.textContent = `${LAYERS.storms.label}, ${stamp(f.t).text}. ${storms!.summary(b)}`;
      return;
    }
    const z = Math.max(0, Math.min(7, Math.round(map.getZoom() + 1)));
    try {
      const hist = await histogram(f.url, { west: b.getWest(), south: b.getSouth(), east: b.getEast(), north: b.getNorth() }, z, state.grid);
      if (f !== current()) return;
      const when = windowMode() ? windowStamp(f.t, WINDOW_HOURS).short : stamp(f.t).text;
      ui.summary.textContent = `${LAYERS[state.layer].label}, ${when}. ${summarize(state.layer, hist)}`.trim();
      if (family(state.layer) === "idur") {                 // each cell's share of the precip area in view
        let n = 0;
        for (let c = 1; c <= 16; c++) n += hist[c];
        lastShares = n ? Array.from({ length: 16 }, (_, i) => hist[i + 1] / n) : null;
        if (!pinned) setShares(ui.legend, lastShares);
      }
    } catch (e) {
      console.warn(e);
    }
  }, 400);
}

function renderLegend() {
  if (isStorms(state.layer)) {                             // S12: a time legend (no reflectivity bar: Ian, Dec 6)
    ui.legend.dataset.kind = "storms";
    ui.legend.innerHTML = stormLegendHtml(LAYERS.storms.title, LAYERS.storms.short, LAYERS.storms.page, !!storms?.selected, nextOn)
      + (radars?.legendHtml() ?? "");
    return;
  }
  ui.legend.dataset.kind = pal(state.layer).legend.kind;     // phones fit the matrix card to its matrix (map.css)
  ui.legend.innerHTML = legendHtml(LAYERS[state.layer].title, pal(state.layer), paletteChoices(state.layer), LAYERS[state.layer].page,
    LAYERS[state.layer].short, viewOf(state.layer) ?? undefined, family(state.layer) === "qpe48" ? state.precip : undefined)
    + (radars?.legendHtml() ?? "");
  if (family(state.layer) === "idur") {
    setIsolated(ui.legend, state.isolate);
    if (!pinned) setShares(ui.legend, lastShares);
    updateDots();
  }
}

/**
 * Phones: a thin scrollbar under the layer chips when they don't all fit, shown on arrival and gone
 * once the chips have been scrolled or the layer tab used (Ian, Dec 2). Drawn here rather than by the
 * browser, since phones hide scrollbars until you scroll.
 */
function chipScrollHint() {
  const bar = document.createElement("div");
  bar.className = "map-chip-scroll is-hinting";
  bar.setAttribute("aria-hidden", "true");
  const thumb = document.createElement("span");
  bar.append(thumb);
  ui.layers.after(bar);
  const place = () => {
    const el = ui.layers;
    const over = el.scrollWidth > el.clientWidth + 2;
    bar.hidden = !over;
    if (!over) return;
    thumb.style.width = `${(100 * el.clientWidth / el.scrollWidth).toFixed(1)}%`;
    thumb.style.left = `${(100 * el.scrollLeft / el.scrollWidth).toFixed(1)}%`;
  };
  const done = () => bar.remove();
  let moved = false;
  ui.layers.addEventListener("scroll", () => {
    place();
    if (!moved) { moved = true; setTimeout(done, 700); }      // let the thumb follow for a moment
  }, { passive: true });
  document.querySelector('.map-drawer[data-drawer="layers"] > .map-tab')?.addEventListener("click", done, { once: true });
  window.addEventListener("resize", place);
  place();
}

// ---------------------------------------------------------------- S20: the matrix legend (Ian, Dec 2)
let lastShares: number[] | null = null;
let dotsToken = 0;
/** With a point pinned on an ID layer, its precip periods go on the matrix; otherwise the shares show. */
function updateDots() {
  const token = ++dotsToken;
  const f = current();
  if (!pinned || family(state.layer) !== "idur" || !f || state.playing) {
    setDots(ui.legend, null);
    if (family(state.layer) === "idur") setShares(ui.legend, lastShares);
    return;
  }
  const at = pinned;
  pointDots(store, at.lon, at.lat, f.t, viewOf(state.layer)!).then((r) => {
    if (token !== dotsToken) return;
    setShares(ui.legend, null);
    setDots(ui.legend, r ? r.dots : [], r ? r.note : "The hourly frames for this point aren't online yet.");
  }).catch((e) => console.warn(e));
}

async function setIsolate(code: number | null) {
  state.isolate = code;
  setIsolated(ui.legend, code);
  const f = current();
  if (f) await present(f, 0, stormMode());
}

async function setPrecip(u: PrecipUnits) {
  state.precip = u;
  setPrecipUnits(u);
  try { localStorage.setItem("precip-map-units", u); } catch { /* none */ }
  syncOpts();
  renderLegend();
  scheduleSummary();
  if (panel.visible) refreshPanel();
}

/** The legend's color switch: the same frame, recolored. */
async function setPalette(id: string) {
  state.pal[state.layer] = id;
  const fam = family(state.layer);                  // S20: one choice for Rain, Snow and All
  if (fam === "idur") for (const v of ["all", "rain", "snow"]) state.pal[`idur_${v}` as LayerId] = id;
  savePalettes();
  renderLegend();
  const f = current();
  if (f) await present(f, 0, stormMode());
  if (panel.visible) refreshPanel();
}

function panelContext(): PanelContext {
  const f = current();
  return {
    store,
    t: f ? f.t : Date.now(),
    when: f && windowMode() ? `${WINDOW_HOURS} hr ending ${stamp(f.t, Date.now(), true).html}` : undefined,
    loop: (layer) => {
      const w = win();
      // a window's point history: the loop length before its end
      const end = windowMode() ? (f ? f.t : Date.now()) : state.loop.length ? state.loop[state.loop.length - 1].t : Date.now();
      return store.window(layer, end + 3 * 60e3, w.hours, w.step).filter((x) => x.t <= end + 3 * 60e3);
    },
    palette: pal,
    layer: state.layer,
    windowLabel: windowLabel(),
    withDate: loopWithDate(),
  };
}

/** A loop that reaches back past midnight UTC shows the date on every frame, so the line keeps its shape. */
function loopWithDate(): boolean {
  return state.loop.length > 0 && utcDay(state.loop[0].t) !== utcDay(Date.now());
}

function refreshPanel() {
  if (pinned) panel.show(panelContext(), pinned.lon, pinned.lat, true, pinnedPlace);
  else if (panel.visible) panel.show(panelContext(), panel.lon, panel.lat, false);
}

// ---------------------------------------------------------------- playback
let playToken = 0;
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

function zoomForTiles(): number {
  return Math.max(0, Math.min(7, Math.round(map.getZoom() + 1)));
}

async function prefetch(frames: Frame[]) {
  if (!state.grid) return;
  const layer = isStorms(state.layer) ? "composite" : state.layer;
  if (isStorms(state.layer)) {                             // the storm files, and the composites under them
    storms!.prefetch(frames);
    frames = state.stormEcho === "off" ? []                // no reflectivity on screen, none to load
      : [...new Set((await Promise.all(frames.map((f) => underStorms(f.t)))).filter((f): f is Frame => !!f))];
  } else {                                                 // the ones still online (gone ones forgotten)
    frames = (await Promise.all(frames.map(async (f) => ((await online(f, layer)) ? f : null)))).filter((f): f is Frame => !!f);
  }
  const z = zoomForTiles();
  const b = map.getBounds();
  const g = state.grid;
  const w = Math.max(b.getWest(), g.west), e = Math.min(b.getEast(), g.east);
  const s = Math.max(b.getSouth(), g.south), n = Math.min(b.getNorth(), g.north);
  if (w >= e || s >= n) return;
  const tile = (lon: number, lat: number) => {
    const N = 2 ** z;
    const x = Math.floor(((lon + 180) / 360) * N);
    const sn = Math.sin((lat * Math.PI) / 180);
    const y = Math.floor((0.5 - Math.log((1 + sn) / (1 - sn)) / (4 * Math.PI)) * N);
    return { x: Math.max(0, Math.min(N - 1, x)), y: Math.max(0, Math.min(N - 1, y)) };
  };
  const a = tile(w, n), c = tile(e, s);
  let done = 0;
  ui.loading.hidden = false;
  const token = playToken;
  await Promise.all(frames.map(async (f) => {
    const jobs: Promise<unknown>[] = [];
    for (let x = a.x; x <= c.x; x++) for (let y = a.y; y <= c.y; y++) jobs.push(tileBytes(f.url, z, x, y).catch(() => null));
    await Promise.all(jobs);
    done++;
    if (token === playToken) ui.loading.innerHTML = `Loading frames <span class="fixed-digits">${fixedDigits(`${done}/${frames.length}`)}</span>`;
  }));
  if (token === playToken) ui.loading.hidden = true;
}

const AHEAD_FRAMES = 60;              // a loop longer than this (a storm's life) prefetches this many frames ahead
async function play() {
  if (windowMode() || state.loop.length < 2) return;
  state.playing = true;
  state.follow = false;
  ui.play.setAttribute("aria-pressed", "true");
  ui.play.setAttribute("aria-label", "Pause");
  app.dataset.playing = "true";
  const token = ++playToken;
  const ahead = (from: number) => state.loop.length <= AHEAD_FRAMES ? state.loop
    : Array.from({ length: AHEAD_FRAMES }, (_, k) => state.loop[(from + k) % state.loop.length]);
  prefetch(ahead(Math.max(0, state.idx)));
  if (state.idx >= state.loop.length - 1) state.idx = -1;
  while (state.playing && token === playToken) {
    const t0 = performance.now();
    const next = (state.idx + 1) % state.loop.length;
    if (state.loop.length > AHEAD_FRAMES && next % (AHEAD_FRAMES / 2) === 0) prefetch(ahead(next));    // a storm's long life
    const ms = SPEEDS[state.speed];
    // a cross-fade over part of each frame's time; none when jumping back to the start
    const fade = next === 0 || reducedMotion.matches ? 0 : Math.round(Math.min(300, ms * 0.5));
    await showIdx(next, false, fade);
    const last = state.idx === state.loop.length - 1;
    await sleep(Math.max(30, ms * (last ? 3 : 1) - (performance.now() - t0)));
  }
}

function pause() {
  const was = state.playing;
  state.playing = false;
  playToken++;
  ui.loading.hidden = true;
  ui.play.setAttribute("aria-pressed", "false");
  ui.play.setAttribute("aria-label", "Play");
  app.dataset.playing = "false";
  // stopped: the storms get their whole tracks again (a loop plays with each file's hour of track)
  if (was && isStorms(state.layer) && current()) storms!.show(current()!, stormMode());
  scheduleSummary();
}

function step(d: number) {
  pause();
  if (!state.loop.length) return;
  const n = state.loop.length;
  const i = windowMode() ? Math.max(0, Math.min(n - 1, state.idx + d)) : (state.idx + d + n) % n;   // windows stop at the ends
  state.follow = false;
  showIdx(i);
  const nxt = state.loop[(i + d + state.loop.length) % state.loop.length];
  if (nxt) prefetch([nxt]);
}

async function goLatest() {
  pause();
  state.follow = true;
  if (state.life && !state.life.follow) leaveLife();
  rebuildLoop("latest");
  await showIdx(state.idx);
}

// ---------------------------------------------------------------- layers and loops
async function setLayer(layer: LayerId) {
  if (layer === state.layer) return;
  const t = current()?.t;
  if (isStorms(layer) !== isStorms(state.layer)) {
    if (state.life) leaveLife();
    storms?.setVisible(isStorms(layer));
    if (isStorms(layer)) unpin();     // in the storm layer a tap picks a storm, not a point (Ian, Dec 3)
  }
  if (family(layer) !== "idur" || viewOf(layer) !== viewOf(state.layer)) state.isolate = null;
  const fromWindows = windowMode(), toWindows = windowMode(layer);
  if (toWindows || (fromWindows && t !== undefined)) await ensureCatalog();
  state.layer = layer;
  app.dataset.storms = String(isStorms(layer));
  if (isStorms(layer)) applyEcho();           // the storm layer fades the reflectivity under it at once
                                              // (leaving it, the next frame shown sets it back: swap)
  setOptsOpen(null);
  syncOpts();
  if (fromWindows && !toWindows && t !== undefined) {
    state.follow = false;                     // a window's end becomes the time on screen (Ian, Dec 2)
    rebuildLoop(t, "end");
  } else rebuildLoop(state.follow || t === undefined ? "latest" : t);
  setTimeMode();
  if (!ui.saveForm.hidden && !saving) updateSaveForm();
  writeHash();
  renderLegend();
  (ui.layers.elements.namedItem("layer") as RadioNodeList).value = menuValue(layer);
  if (panel.visible) refreshPanel();
  const wasPlaying = state.playing;
  if (wasPlaying) pause();
  await showIdx(state.idx);
  if (wasPlaying) play();
}

/** The time bar for the layer on screen: a loop to play, or S20's windows to step through. */
function setTimeMode() {
  const w = windowMode();
  if ((ui.timebar.dataset.mode === "windows") === w) return;
  ui.timebar.dataset.mode = w ? "windows" : "loop";
  if (w) {
    if (state.playing) pause();
    if (!ui.gotoForm.hidden) { ui.gotoForm.hidden = true; ui.gotoOpen.setAttribute("aria-expanded", "false"); }
  }
  ui.prev.setAttribute("aria-label", w ? "Previous window" : "Previous frame");
  ui.next.setAttribute("aria-label", w ? "Next window" : "Next frame");
  ui.slider.setAttribute("aria-label", w ? "48-hr window" : "Frame time");
  if (!ui.saveForm.hidden && !saving) updateSaveForm();
}

/** catalog.json (all 48 hr), read at most every 10 minutes. */
async function ensureCatalog(): Promise<boolean> {
  if (Date.now() - store.catalogLoaded < 10 * 60e3) return true;
  ui.loading.hidden = false;
  ui.loading.textContent = "Loading the frame catalog…";
  try {
    await store.loadCatalog();
    return true;
  } catch (e) {
    console.warn(e);
    setBanner("Couldn't load the full frame catalog; only the last 2 hours are available.");
    return false;
  } finally {
    ui.loading.hidden = true;
  }
}

// ---------------------------------------------------------------- the time picker: a 2 h loop ending at any time online
const pad2 = (n: number) => String(n).padStart(2, "0");
const toLocalInput = (t: number) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
};

/** Collapse the time bar to one row (play, step, time, Latest) or open it again; remembered per browser. */
const BAR_KEY = "precip-map-bar";
const barCollapsed = () => $<HTMLElement>(".map-timebar").dataset.collapsed === "true";
function setBarCollapsed(collapsed: boolean, save = true) {
  $<HTMLElement>(".map-timebar").dataset.collapsed = String(collapsed);
  const label = collapsed ? "Show the time controls" : "Hide the time controls";
  ui.barToggle.setAttribute("aria-expanded", String(!collapsed));
  ui.barToggle.setAttribute("aria-label", label);
  ui.barToggle.title = label;
  if (collapsed && !ui.gotoForm.hidden) {
    ui.gotoForm.hidden = true;
    ui.gotoOpen.setAttribute("aria-expanded", "false");
  }
  if (collapsed && !ui.saveForm.hidden && !saving) {
    ui.saveForm.hidden = true;
    ui.saveOpen.setAttribute("aria-expanded", "false");
    clearSaveResult();
  }
  if (save) try { localStorage.setItem(BAR_KEY, collapsed ? "collapsed" : "open"); } catch { /* private mode */ }
}

async function openGoto() {
  if (windowMode()) return;                   // S20's windows have no time picker
  drawers?.set("time", false);
  if (barCollapsed()) setBarCollapsed(false);
  const open = ui.gotoForm.hidden;
  if (open && !ui.saveForm.hidden) {
    ui.saveForm.hidden = true;
    ui.saveOpen.setAttribute("aria-expanded", "false");
    clearSaveResult();
  }
  ui.gotoForm.hidden = !open;
  ui.gotoOpen.setAttribute("aria-expanded", String(open));
  if (!open) return;
  await ensureCatalog();
  const all = store.all(state.layer);
  if (!all.length) return;
  ui.gotoTime.min = toLocalInput(all[0].t);
  ui.gotoTime.max = toLocalInput(all[all.length - 1].t + 59e3);
  ui.gotoTime.value = toLocalInput(current()?.t ?? all[all.length - 1].t);
  showGotoUtc();
  ui.gotoTime.focus();
}

function showGotoUtc() {
  const t = new Date(ui.gotoTime.value).getTime();
  ui.gotoUtc.textContent = Number.isFinite(t) ? `= ${stamp(t).text.split(" · ")[0]}` : "";
}

async function gotoTime(e: Event) {
  e.preventDefault();
  const t = new Date(ui.gotoTime.value).getTime();
  if (!Number.isFinite(t)) return;
  pause();
  state.follow = false;
  if (state.life) leaveLife();
  const two = cfg.windows.findIndex((w) => w.hours <= 2.01);
  if (two >= 0) {
    state.win = two;
    (ui.windows.elements.namedItem("loop") as RadioNodeList).value = String(two);
    writeHash();
  }
  rebuildLoop(t, "end");
  state.idx = state.loop.length - 1;
  ui.gotoForm.hidden = true;
  ui.gotoOpen.setAttribute("aria-expanded", "false");
  await showIdx(state.idx);
  if (pinned) refreshPanel();
}

async function setWindow(i: number) {
  if (i === state.win && !state.life) return;
  if (state.life) leaveLife();
  const t = current()?.t;
  state.win = i;
  writeHash();
  const wasPlaying = state.playing;
  if (wasPlaying) pause();
  if (win().hours > 2.01) await ensureCatalog();
  rebuildLoop(state.follow || t === undefined ? "latest" : t);
  if (!ui.saveForm.hidden && !saving) updateSaveForm();
  await showIdx(state.idx);
  if (pinned) refreshPanel();
  if (wasPlaying) play();
}

// ---------------------------------------------------------------- saving: an image of the frame, or the loop
// The map's canvas, as drawn, goes into an output canvas; save.ts adds the time, the color bar,
// the logo and its notes. A loop is stepped frame by frame with no fade, each frame fully loaded
// before it's taken, while the rest of the page is held still. All of it runs in this browser.
const PNG_CAP = 2560, VIDEO_CAP = 1920, GIF_CAP = 960;     // px on the long side
const desktopPointer = window.matchMedia("(hover: hover) and (pointer: fine)").matches;
let saving = false;
let saveStop = false;
let saveUrls: string[] = [];
let saveFiles: File[] = [];
class Stopped extends Error {}

const saveKind = () => (ui.saveForm.elements.namedItem("kind") as RadioNodeList).value as "image" | "loop";
const saveFmt = () => (ui.saveForm.elements.namedItem("format") as RadioNodeList).value as "video" | "gif";
const savePlace = () => ((ui.saveForm.elements.namedItem("place") as RadioNodeList | null)?.value || "beside") as Place;
const setSaveStatus = (s: string) => { ui.saveStatus.textContent = s; };
const even = (v: number) => Math.max(2, 2 * Math.round(v / 2));
let measure: CanvasRenderingContext2D | null = null;
const measureCtx = () => (measure ??= document.createElement("canvas").getContext("2d")!);

/**
 * The loop on the time bar, in words. Ian (Dec 13): saving a storm's life, the form called it "the 2 hr
 * loop", the window it had come from.
 */
function loopLabel(): string {
  const n = state.loop.length;
  if (!n) return "no frames";
  const a = state.loop[0].t, b = state.loop[n - 1].t;
  const span = `${utcClock(a)}–${utcClock(b)} UTC`;
  if (state.life && isStorms(state.layer)) return `the storm's life, ${span} (${duration((b - a) / 60e3)}), every scan`;
  return `the ${windowLabel()} loop, ${span}`;
}

const fmtSecs = (s: number) => (s < 60 ? `${Math.round(s)} s` : `${Math.floor(s / 60)} min ${String(Math.round(s % 60)).padStart(2, "0")} s`);

// ---------------------------------------------------------------- the Dec 13 round: a tapped storm's numbers in the image
const SAVE_STATS_KEY = "precip-map-save-stats", SAVE_CHARTS_KEY = "precip-map-save-charts", SAVE_PLACE_KEY = "precip-map-save-place";
const SAVE_DEFAULT = ["area", "zh", "cv", "rain", "ptype"];

/** The numbers picked for saved images: remembered in this browser, else the panel's open charts, else a few. */
function savedStatKeys(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(SAVE_STATS_KEY) ?? "null");
    if (Array.isArray(v)) return v.filter((k) => typeof k === "string");
  } catch { /* none */ }
  const open = storms?.openCharts() ?? [];
  return open.length ? open : SAVE_DEFAULT;
}

/** A pinned point's numbers for saved images (Ian, Dec 13: numbers on every save): the layers its panel lists. */
const POINT_KEYS = (layer: LayerId): LayerId[] => {
  const v = viewOf(layer);
  return v ? [`idur_${v}` as LayerId, `qpe48_${v}` as LayerId, ...BASE_LAYERS] : BASE_LAYERS;
};
const SAVE_POINT_KEY = "precip-map-save-point-values";
function savedPointKeys(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(SAVE_POINT_KEY) ?? "null");
    if (Array.isArray(v)) return v.filter((k) => typeof k === "string");
  } catch { /* none */ }
  return [...BASE_LAYERS, "idur_all", "idur_rain", "idur_snow", "qpe48_all", "qpe48_rain", "qpe48_snow"];
}

/**
 * The save form's numbers: a chip per number (Ian, Dec 13: "pick and choose what stat time series are
 * saved"), a tapped storm's on the storm layer, a pinned point's elsewhere.
 */
function renderSaveStorm() {
  const kind = isStorms(state.layer) ? "storm" : `point:${POINT_KEYS(state.layer).join(",")}`;
  if (ui.saveStats.dataset.built === kind) return;
  ui.saveStats.dataset.built = kind;
  if (kind === "storm") {
    const keys = new Set(savedStatKeys());
    ui.saveStats.innerHTML = statList(true).map((st) =>
      `<label class="map-chip"><input type="checkbox" value="${st.key}"${keys.has(st.key) ? " checked" : ""} /><span>${st.label}</span></label>`).join("");
  } else {
    const keys = new Set(savedPointKeys());
    ui.saveStats.innerHTML = POINT_KEYS(state.layer).map((l) =>
      `<label class="map-chip"><input type="checkbox" value="${l}"${keys.has(l) ? " checked" : ""} /><span>${LAYERS[l].label}</span></label>`).join("");
  }
  try {
    ui.saveCharts.checked = localStorage.getItem(SAVE_CHARTS_KEY) !== "off";
    const pl = localStorage.getItem(SAVE_PLACE_KEY);
    if (pl === "over" || pl === "beside" || pl === "own") (ui.saveForm.elements.namedItem("place") as RadioNodeList).value = pl;
  } catch { /* private mode */ }
}

function rememberSaveStorm() {
  try {
    const keys = [...ui.saveStats.querySelectorAll<HTMLInputElement>("input:checked")].map((i) => i.value);
    if (isStorms(state.layer)) localStorage.setItem(SAVE_STATS_KEY, JSON.stringify(keys));
    else {                                    // the point's picks, kept for layers not on screen now
      const all = new Set(savedPointKeys());
      for (const l of POINT_KEYS(state.layer)) { if (keys.includes(l)) all.add(l); else all.delete(l); }
      localStorage.setItem(SAVE_POINT_KEY, JSON.stringify([...all]));
    }
    localStorage.setItem(SAVE_CHARTS_KEY, ui.saveCharts.checked ? "on" : "off");
    localStorage.setItem(SAVE_PLACE_KEY, savePlace());
  } catch { /* private mode */ }
}

/** What to save of the tapped storm, or null (no storm, nothing picked, or before the round). */
function stormSaveOptions(): { keys: string[]; charts: boolean; place: Place } | null {
  if (!nextOn || !isStorms(state.layer) || !storms?.selected) return null;
  const picked = new Set([...ui.saveStats.querySelectorAll<HTMLInputElement>("input:checked")].map((i) => i.value));
  const keys = statList(true).map((st) => st.key).filter((k) => picked.has(k));
  return keys.length ? { keys, charts: ui.saveCharts.checked, place: savePlace() } : null;
}

/** What to save of a pinned point (not on the storm layer), or null. */
function pointSaveOptions(): PointSave | null {
  if (!nextOn || isStorms(state.layer) || !pinned) return null;
  const picked = new Set([...ui.saveStats.querySelectorAll<HTMLInputElement>("input:checked")].map((i) => i.value));
  const keys = POINT_KEYS(state.layer).filter((k) => picked.has(k));
  return keys.length ? { keys, charts: ui.saveCharts.checked, place: savePlace() } : null;
}

/** The chart page's size (Ian, Dec 13: the charts as a file of their own, for phones). */
function pagePlan(sub: { storm: StormSave } | { point: PointSave }, scene: Scene, cap: number, gif: boolean): { u: number; w: number; h: number } {
  const hOv = pageHeight(measureCtx(), sub, scene) + 16;
  const u = Math.min(gif ? 1.5 : 2, cap / PAGE_W, cap / hOv);
  return { u, w: even(PAGE_W * u), h: even(hOv * u) };
}

function saveExtras(save: StormSave | null, point: PointSave | null = null): Extras {
  return {
    legend: ui.saveLegend.checked,
    point,
    storms: isStorms(state.layer) ? { selected: !!storms?.selected, echo: state.stormEcho, zPal: pal("composite"), mode: storms?.statsMode ?? "line" } : null,
    radars: radars?.saveKey() ?? null,
    isolate: family(state.layer) === "idur" ? state.isolate : null,
    storm: save,
  };
}

function updateSaveForm() {
  const loop = !windowMode() && saveKind() === "loop";       // S20's windows save as an image only
  ui.saveKindSeg.hidden = windowMode();
  ui.saveFormat.hidden = !loop;
  ui.savePoint.disabled = saving || !pinned;
  if (!pinned) ui.savePoint.checked = false;
  ui.savePinHint.hidden = !!pinned;
  const c = map.getCanvas();
  const speed = ui.speed.selectedOptions[0]?.textContent ?? "1×";
  ui.saveGo.textContent = !loop ? "Make PNG" : saveFmt() === "gif" ? "Make GIF" : "Make video";
  if (!nextOn) {
    const o = outputSize(c.width, c.height, !loop ? PNG_CAP : saveFmt() === "gif" ? GIF_CAP : VIDEO_CAP);
    ui.saveInfo.textContent = loop
      ? `${state.loop.length} frames (${loopLabel()}) at ${speed} speed, ${o.w} × ${o.h} px.`
      : `PNG, ${o.w} × ${o.h} px.`;
    return;
  }
  const tapped = isStorms(state.layer) && !!storms?.selected;
  const point = !isStorms(state.layer) && !!pinned;
  ui.saveStorm.hidden = !tapped && !point;
  (ui.saveLegend.closest("label") as HTMLElement).hidden = false;       // the color bar is optional (Ian, Dec 13)
  // the point's values are picked in the numbers part now (Dec 13); its old box stays only as the hint to pin one
  (ui.savePoint.closest("label") as HTMLElement).hidden = isStorms(state.layer) || point;
  ui.savePoint.disabled = true;
  (ui.saveForm.querySelector("#map-save-mode")?.closest(".map-row") as HTMLElement).hidden = !tapped;
  if (tapped || point) renderSaveStorm();
  if (tapped) {
    ui.saveStormName.textContent = `Storm ${storms!.selected!.fam}`;
    (ui.saveForm.elements.namedItem("smode") as RadioNodeList).value = storms!.statsMode;   // the panel's "Include splits"
  } else if (point) ui.saveStormName.textContent = `the pinned point (${pinnedPlace ?? latlon(pinned!.lon, pinned!.lat)})`;
  const so = stormSaveOptions();
  const po = pointSaveOptions();
  const gif = loop && saveFmt() === "gif";
  const cap = !loop ? PNG_CAP : gif ? GIF_CAP : VIDEO_CAP;
  const save: StormSave | null = so ? { ...so, span: [state.loop[0]?.t ?? 0, state.loop[state.loop.length - 1]?.t ?? 0], snap: storms!.snapshot() } : null;
  const css = { w: map.getContainer().clientWidth, h: map.getContainer().clientHeight };
  const place = save?.place ?? po?.place ?? null;
  const ext = place === "beside" ? extensionFor(css) : 0;           // the map widened for the numbers
  const p = plan(c.width / css.w, { w: css.w + ext, h: css.h }, cap, ext);
  // how long it plays: a video holds each frame for whole tenths of a second (10 fps, video.ts), a GIF for the time itself
  const n = state.loop.length, ms = SPEEDS[state.speed];
  const held = (x: number) => (gif ? x : Math.max(100, Math.round(x / 100) * 100));
  let text = loop
    ? `${n} frames: ${loopLabel()}. At ${speed} speed it runs ${fmtSecs(((n - 1) * held(ms) + held(3 * ms)) / 1000)}; ${p.w} × ${p.h} px.`
    : `PNG, ${p.w} × ${p.h} px.`;
  if (place === "beside") text += " The map is widened to make room for its numbers.";
  if (place === "own" && (save || po)) {
    const scene = exportScene(current()?.t ?? Date.now(), null);
    if (po) scene.point = { x: 0, y: 0, where: "", rows: po.keys.map((k) => ({ label: k, text: "", muted: false, swatch: null, note: null, at: null, key: k })),
      history: po.charts && panel.history ? { ...panel.history, windowLabel: windowLabel(), convPal: pal("convectivity") } : null };
    const pg = pagePlan(save ? { storm: save } : { point: po! }, scene, cap, gif);
    text += ` Its numbers go in a second file, ${pg.w} × ${pg.h} px${loop ? ", in step with the map's" : ""}.`;
  }
  if ((tapped || point) && !so && !po) text += " No numbers picked, so just the map.";
  ui.saveInfo.textContent = text;
}

function clearSaveResult() {
  for (const u of saveUrls) URL.revokeObjectURL(u);
  saveUrls = [];
  saveFiles = [];
  ui.saveResult.hidden = true;
}

function openSave() {
  if (saving) return;
  drawers?.set("time", false);
  if (barCollapsed()) setBarCollapsed(false);
  const open = ui.saveForm.hidden;
  if (open && !ui.gotoForm.hidden) {
    ui.gotoForm.hidden = true;
    ui.gotoOpen.setAttribute("aria-expanded", "false");
  }
  ui.saveForm.hidden = !open;
  ui.saveOpen.setAttribute("aria-expanded", String(open));
  if (open) {
    setSaveStatus("");
    updateSaveForm();
    ui.saveGo.focus();
  } else clearSaveResult();
}

/** Hold the page still while a file is made: everything but the save form ignores input. */
function lockUi(on: boolean) {
  saving = on;
  app.dataset.saving = String(on);
  for (const el of document.querySelectorAll<HTMLElement>(".map-top, #map-legend, #map-panel, #map-storm-panel, #map, .map-timebar > .map-row, #map-bar-more, #map-goto, .map-tab")) {
    el.inert = on;
  }
  if (!on) drawers?.syncInert();             // tucked cards stay out of reach
  for (const el of ui.saveForm.querySelectorAll<HTMLInputElement>("input[type=radio], #map-save-storm input, #map-save-legend")) el.disabled = on;
  ui.savePoint.disabled = on || !pinned;
  ui.saveGo.disabled = on;
  ui.saveClose.textContent = on ? "Stop" : "Close";
}

/**
 * "Beside the map" (Ian, Dec 13): widen the map while it's saved, its own view kept where it was on the
 * left, so the storm's numbers go over the new part on the right. Returns how to put it back.
 */
async function widenMap(ext: number): Promise<() => Promise<void>> {
  const el = map.getContainer();
  const center = map.getCenter(), zoom = map.getZoom();
  const w0 = el.clientWidth;                             // before "right: auto", which shrinks it
  el.style.width = `${w0 + ext}px`;
  el.style.right = "auto";
  map.resize();
  map.jumpTo({ center, zoom });
  map.panBy([ext / 2, 0], { animate: false });          // the reader's view stays on the left
  await whenIdle();
  return async () => {
    el.style.right = "";
    el.style.width = "";
    map.resize();
    map.jumpTo({ center, zoom });
    await whenIdle();
  };
}

/** Settle until every tile on screen has loaded (or 20 s pass). */
async function settle(maxMs = 20000) {
  const t0 = performance.now();
  while (!map.loaded() && performance.now() - t0 < maxMs) await whenIdle();
}

/** A hidden tab draws nothing, so wait to be seen again. */
function whenVisible(): Promise<void> {
  if (!document.hidden) return Promise.resolve();
  return new Promise((resolve) => {
    const on = () => { if (!document.hidden) { document.removeEventListener("visibilitychange", on); resolve(); } };
    document.addEventListener("visibilitychange", on);
  });
}

/**
 * Copy the map's next drawn frame into `out` (scaled), into `rect` if given (the Dec 13 round's layouts
 * put the storm's numbers beside it). Read inside the render event, while WebGL still holds it.
 */
function grabInto(out: HTMLCanvasElement, check: boolean, rect?: { x: number; y: number; w: number; h: number }): Promise<void> {
  return new Promise((resolve, reject) => {
    const draw = () => {
      clearTimeout(timer);
      map.off("render", draw);
      const ctx = out.getContext("2d")!;
      ctx.imageSmoothingQuality = "high";
      const r = rect ?? { x: 0, y: 0, w: out.width, h: out.height };
      ctx.drawImage(map.getCanvas(), r.x, r.y, r.w, r.h);
      // the basemap is opaque, so a clear pixel means the browser didn't hand the image over
      if (check && ctx.getImageData(Math.round(r.x + r.w / 2), Math.round(r.y + r.h / 2), 1, 1).data[3] === 0) reject(new Error("the browser returned a blank map"));
      else resolve();
    };
    const timer = setTimeout(() => { map.off("render", draw); reject(new Error("the map didn't redraw")); }, 8000);
    map.on("render", draw);
    map.triggerRepaint();
  });
}

const nbsp = (s: string) => s.replace(/ /g, " ");

function exportScene(t: number, point: PointInfo | null): Scene {
  const basemapNote = base.kind === "protomaps" ? "Map © OpenStreetMap" : "Map: Natural Earth";
  const w = windowMode() ? windowStamp(t, WINDOW_HOURS) : null;      // S20: the window, not a moment
  // Dec 13: the methods behind a layer are credited on its images (ECCO's echo types and convectivity,
  // the intensity-duration method)
  const methods = !nextOn ? [] : state.layer === "echo_type" || state.layer === "convectivity" ? ["ECCO: EccoPy"]
    : family(state.layer) === "idur" ? ["Method: Cornejo et al. 2024"] : [];
  return {
    title: LAYERS[state.layer].title,
    time: w ? `${WINDOW_HOURS} hr ending ${utcStamp(t)}` : utcStamp(t),
    local: w ? `${localClock(t)} · from ${utcDay(w.start)}, ${utcClock(w.start)} UTC` : localClock(t),
    t,
    palette: pal(state.layer),
    // lines break only between phrases (the spaces inside each phrase don't break)
    notes: [
      ["Experimental and unofficial.", "Not a forecast or warning."].map(nbsp).join(" "),
      ["Radar: NOAA MRMS, not endorsed by NOAA", ...methods, ...(isStorms(state.layer) ? ["Storms: TITAN (LROSE)"] : []),
        ...(radars?.credits() ?? []), basemapNote,
        ...(state.terrain ? ["Terrain: Mapzen"] : [])].map(nbsp).join(" · "),
    ],
    point,
  };
}

async function exportPoint(t: number): Promise<PointInfo | null> {
  if (!pinned) return null;
  const rows = await readPoint({ ...panelContext(), t }, pinned.lon, pinned.lat);
  const at = map.project([pinned.lon, pinned.lat]);
  const h = panel.history;
  return {
    x: at.x, y: at.y,
    where: latlon(pinned.lon, pinned.lat),
    place: pinnedPlace,
    rows: rows.map((r) => ({ label: LAYERS[r.layer].label, text: r.text, muted: r.muted, swatch: r.swatch, note: r.note, at: r.at, key: r.layer })),
    history: h ? { ...h, windowLabel: windowLabel(), convPal: pal("convectivity") } : null,
  };
}

const formatBytes = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);

/** The files made: a download link each (the second, if any, is the storm's charts), and Share where it works. */
function showSaveFiles(files: { blob: Blob; name: string }[]) {
  clearSaveResult();
  saveFiles = files.map((f) => new File([f.blob], f.name, { type: f.blob.type }));
  const slots = [[ui.saveDownload, ui.saveFile], [ui.saveDownload2, ui.saveFile2]] as const;
  slots.forEach(([a, label], i) => {
    const f = files[i];
    if (i) (a.parentElement as HTMLElement).hidden = !f;   // the second row: the storm's numbers on their own
    if (!f) return;
    const url = URL.createObjectURL(f.blob);
    saveUrls.push(url);
    a.href = url;
    a.download = f.name;
    label.textContent = `${f.name} · ${formatBytes(f.blob.size)}`;
  });
  ui.saveShare.hidden = !(navigator.canShare?.({ files: saveFiles }));
  ui.saveResult.hidden = false;
  setSaveStatus("");
  if (desktopPointer) {                       // desktop: straight to Downloads; the links stay for another copy
    ui.saveDownload.click();
    if (files[1]) setTimeout(() => ui.saveDownload2.click(), 400);
  }
}

async function runSave(e: Event) {
  e.preventDefault();
  if (saving || !current()) return;
  if (nextOn) return runSaveNext();
  const kind = windowMode() ? "image" : saveKind();
  let fmt = saveFmt();
  const withPoint = ui.savePoint.checked && !!pinned;
  clearSaveResult();
  const wasPlaying = state.playing;
  if (wasPlaying) pause();
  const before = { idx: state.idx, follow: state.follow };
  const frames = kind === "image" ? [current()!] : state.loop.slice();
  saveStop = false;
  lockUi(true);
  let writer: LoopWriter | null = null;
  try {
    setSaveStatus("Getting ready…");
    await loadFonts();
    const src = map.getCanvas();
    const cssW = map.getContainer().clientWidth;
    const make = (cap: number) => {
      const o = outputSize(src.width, src.height, cap);
      const c = document.createElement("canvas");
      c.width = o.w; c.height = o.h;
      c.getContext("2d", { willReadFrequently: kind === "loop" && fmt === "gif" });   // the first call sets this
      return c;
    };
    let out = make(kind === "image" ? PNG_CAP : fmt === "gif" ? GIF_CAP : VIDEO_CAP);
    if (kind === "loop") {
      if (fmt === "video") writer = await videoWriter(out);
      if (!writer) {
        if (fmt === "video") setSaveStatus("This browser can't make video, so a GIF instead…");
        fmt = "gif";
        out = make(GIF_CAP);
        writer = await gifWriter(out);
      }
    }
    for (let i = 0; i < frames.length; i++) {
      if (saveStop) throw new Stopped();
      const f = frames[i];
      if (kind === "loop") {
        state.idx = i;
        updateTimeUi();
        setSaveStatus(`Frame ${i + 1} of ${frames.length}…`);
      }
      await present(f, 0, kind === "image" ? stormMode() : "play");
      await settle();
      await whenVisible();
      await grabInto(out, i === 0);
      drawOverlays(out, cssW, exportScene(f.t, withPoint ? await exportPoint(f.t) : null));
      if (writer) await writer.add(SPEEDS[state.speed] * (i === frames.length - 1 ? 3 : 1));
    }
    if (saveStop) throw new Stopped();
    setSaveStatus("Finishing…");
    const blob = writer
      ? await writer.finish()
      : await new Promise<Blob>((res, rej) => out.toBlob((b) => (b ? res(b) : rej(new Error("the PNG couldn't be made"))), "image/png"));
    const slug = state.layer.replace(/_/g, "-");
    const when = frames.length > 1 ? `${fileStamp(frames[0].t)}_to_${fileStamp(frames[frames.length - 1].t)}` : fileStamp(frames[0].t);
    showSaveFiles([{ blob, name: `precip-science_${slug}_${when}.${writer ? writer.ext : "png"}` }]);
  } catch (err) {
    await writer?.cancel();
    setSaveStatus(err instanceof Stopped ? "Stopped." : `Couldn't save: ${(err as Error).message}.`);
    if (!(err instanceof Stopped)) console.warn(err);
  } finally {
    if (kind === "loop") {
      state.idx = Math.min(before.idx, state.loop.length - 1);
      state.follow = before.follow;
      updateTimeUi();
      await present(current()!, 0, stormMode());
    }
    lockUi(false);
    updateSaveForm();
    if (wasPlaying) play();
  }
}

/**
 * The Dec 13 round's saving (Ian: "an overhaul of the entire saving functionality"): the storm layer's
 * full legend, a tapped storm's numbers and their time series over the map, beside it or as a file of
 * their own, the radar sites' key, and the loop named for what it is.
 */
async function runSaveNext() {
  const kind = windowMode() ? "image" : saveKind();
  let fmt = saveFmt();
  const so = stormSaveOptions();
  const po = pointSaveOptions();                 // a pinned point's numbers (Dec 13: on every save, picked)
  const withPoint = !!po;
  clearSaveResult();
  const wasPlaying = state.playing;
  if (wasPlaying) pause();
  const before = { idx: state.idx, follow: state.follow };
  const frames = kind === "image" ? [current()!] : state.loop.slice();
  saveStop = false;
  lockUi(true);
  let writer: LoopWriter | null = null, writer2: LoopWriter | null = null;
  let unwiden: (() => Promise<void>) | null = null;
  try {
    setSaveStatus("Getting ready…");
    await loadFonts();
    const src = map.getCanvas();
    const css0 = { w: map.getContainer().clientWidth, h: map.getContainer().clientHeight };
    const dpr = src.width / css0.w;
    if ((so ?? po)?.place === "beside") unwiden = await widenMap(extensionFor(css0));
    const css = { w: map.getContainer().clientWidth, h: map.getContainer().clientHeight };
    const ext = Math.max(0, css.w - css0.w);
    const snap0 = so ? storms!.snapshot() : null;
    // the storm's part is the same size on every frame: whether it has charts and which precipitation types
    const base: StormSave | null = so && snap0 ? {
      ...so, charts: so.charts && !!snap0.series && snap0.series.t.length > 1,
      span: [frames[0].t, frames[frames.length - 1].t], snap: snap0,
    } : null;
    if (base) base.classes = ptPresent(base).map((p) => p.k);
    const make = (cap: number, gif: boolean): { p: Plan; c: HTMLCanvasElement } => {
      const p = plan(dpr, css, cap, ext);
      const c = document.createElement("canvas");
      c.width = p.w; c.height = p.h;
      c.getContext("2d", { willReadFrequently: gif });     // the first call sets this
      return { p, c };
    };
    let { p, c: out } = make(kind === "image" ? PNG_CAP : fmt === "gif" ? GIF_CAP : VIDEO_CAP, kind === "loop" && fmt === "gif");
    if (kind === "loop") {
      if (fmt === "video") writer = await videoWriter(out);
      if (!writer) {
        if (fmt === "video") setSaveStatus("This browser can't make video, so a GIF instead…");
        fmt = "gif";
        ({ p, c: out } = make(GIF_CAP, true));
        writer = await gifWriter(out);
      }
    }
    // Ian (Dec 13, for phones): the storm's numbers as a file of their own, in step with the map's
    let page: HTMLCanvasElement | null = null, pageU = 2;
    const pageSub = base?.place === "own" ? { storm: base } : po?.place === "own" ? { point: po } : null;
    if (pageSub) {
      const gif = kind === "loop" && fmt === "gif";
      const scene0 = exportScene(frames[0].t, po ? await exportPoint(frames[0].t) : null);
      const pg = pagePlan(pageSub, scene0, kind === "image" ? PNG_CAP : gif ? GIF_CAP : VIDEO_CAP, gif);
      page = document.createElement("canvas");
      page.width = pg.w; page.height = pg.h;
      pageU = pg.u;
      page.getContext("2d", { willReadFrequently: gif });
      if (kind === "loop") writer2 = (gif ? null : await videoWriter(page)) ?? await gifWriter(page);
    }
    for (let i = 0; i < frames.length; i++) {
      if (saveStop) throw new Stopped();
      const f = frames[i];
      if (kind === "loop") {
        state.idx = i;
        updateTimeUi();
        setSaveStatus(`Frame ${i + 1} of ${frames.length}…`);
      }
      await present(f, 0, kind === "image" ? stormMode() : "play");
      await settle();
      await whenVisible();
      await grabInto(out, i === 0, p.map);
      const scene = exportScene(f.t, withPoint ? await exportPoint(f.t) : null);
      const save = base ? { ...base, snap: storms!.snapshot() } : null;
      compose(out, p, scene, saveExtras(save, po));
      if (page && save) composePage(page, pageU, scene, { storm: save });
      else if (page && po) composePage(page, pageU, scene, { point: po });
      const ms = SPEEDS[state.speed] * (i === frames.length - 1 ? 3 : 1);
      if (writer) await writer.add(ms);
      if (writer2) await writer2.add(ms);
    }
    if (saveStop) throw new Stopped();
    setSaveStatus("Finishing…");
    const png = (c: HTMLCanvasElement) => new Promise<Blob>((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error("the PNG couldn't be made"))), "image/png"));
    const blob = writer ? await writer.finish() : await png(out);
    const blob2 = page ? (writer2 ? await writer2.finish() : await png(page)) : null;
    const slug = state.layer.replace(/_/g, "-");
    const when = frames.length > 1 ? `${fileStamp(frames[0].t)}_to_${fileStamp(frames[frames.length - 1].t)}` : fileStamp(frames[0].t);
    const files = [{ blob, name: `precip-science_${slug}_${when}.${writer ? writer.ext : "png"}` }];
    if (blob2) files.push({ blob: blob2, name: `precip-science_${base ? `storm-${base.snap!.fam}` : "point"}_numbers_${when}.${writer2 ? writer2.ext : "png"}` });
    showSaveFiles(files);
  } catch (err) {
    await writer?.cancel();
    await writer2?.cancel();
    setSaveStatus(err instanceof Stopped ? "Stopped." : `Couldn't save: ${(err as Error).message}.`);
    if (!(err instanceof Stopped)) console.warn(err);
  } finally {
    if (unwiden) await unwiden();
    if (kind === "loop") {
      state.idx = Math.min(before.idx, state.loop.length - 1);
      state.follow = before.follow;
      updateTimeUi();
      await present(current()!, 0, stormMode());
    }
    lockUi(false);
    updateSaveForm();
    if (wasPlaying) play();
  }
}

// ---------------------------------------------------------------- refresh from the pipeline
async function refreshIndex() {
  if (saving) return;                       // the loop holds still while it's saved
  const before = store.latest(state.layer)?.t;
  try {
    await store.refresh();
    if ((win().hours > 2.01 || windowMode()) && Date.now() - store.catalogLoaded > 10 * 60e3) await store.loadCatalog().catch(() => {});
  } catch (e) {
    console.warn(e);
    setBanner("Couldn't reach the frame list at data.precip.science. Trying again every minute.");
    return;
  }
  const after = store.latest(state.layer)?.t;
  if (after !== before && state.follow && !state.playing) {
    rebuildLoop("latest");
    await showIdx(state.idx);
  } else {
    const t = current()?.t;
    if (!state.playing && t !== undefined) rebuildLoop(t);
    updateTimeUi();
  }
}

// ---------------------------------------------------------------- a tapped storm's life on the time bar (S12)
/**
 * Ian (Dec 9): in the 6 and 48 hr windows a loop steps every 6 or 30 min; a tapped storm's whole life
 * plays at every scan instead (storm files are kept every scan for 48 hr, not thinned). The chip in
 * the time bar goes back to the window, at the same time; so do Latest (for a storm that has ended),
 * Pick time, a window button, another layer, and letting go of the storm.
 */
async function stormSelected(sel: { fam: string; id: string } | null) {
  renderLegend();
  if (!ui.saveForm.hidden && !saving) updateSaveForm();
  if (!sel) {
    if (!state.life) return;
    leaveLife();
    const t = current()?.t;
    rebuildLoop(state.follow || t === undefined ? "latest" : t);
    await showIdx(state.idx);
    return;
  }
  const span = storms?.lifeSpan();
  const latest = store.latest("storms");
  if (!span || !latest || !isStorms(state.layer)) return;
  if (span.start < latest.t - 2 * 3600e3) await ensureCatalog();
  const wasPlaying = state.playing;
  if (wasPlaying) pause();
  const t = current()?.t;
  state.life = { start: span.start, end: span.end, follow: span.alive };
  app.dataset.life = "true";
  ui.life.hidden = false;
  ui.lifeText.textContent = `Storm's life · ${duration(Math.max(0, Math.min(span.end, latest.t) - span.start) / 60e3)}`;
  rebuildLoop(state.follow || t === undefined ? "latest" : t);
  await showIdx(state.idx);
  if (wasPlaying) play();
}

/** Back from a storm's life to the window (the caller rebuilds the loop). */
function leaveLife() {
  state.life = null;
  app.dataset.life = "false";
  ui.life.hidden = true;
}

// ---------------------------------------------------------------- each layer's options, in the layer card
let setOptsOpen: (key: string | null) => void = () => {};

/** Which options the layer on screen has (map.astro's OPTS): the storms', or S20's views and units. */
const optsKey = (layer: LayerId) => (isStorms(layer) ? "storms" : family(layer) ?? "");

/** The options of the layer on screen show; every switch shows the state it's in. */
function syncOpts() {
  const k = optsKey(state.layer);
  for (const el of document.querySelectorAll<HTMLElement>(".map-opts, .map-opts-btn")) el.dataset.active = String(el.dataset.for === k);
  const set = (name: string, value: string) => {
    for (const r of document.querySelectorAll<HTMLInputElement>(`input[name="${name}"]`)) r.checked = r.value === value;
  };
  set("st-trails", state.stormTrails);
  set("st-echo", state.stormEcho);
  set("idur-view", state.view);
  set("qpe48-view", state.view);
  set("qpe48-units", state.precip);
}

/**
 * Each layer's own choices, under its entry in the layer card (Ian, Dec 6 for the storms' trails and
 * reflectivity; Dec 9: the color bar card holds only color maps, so S20's All, Rain and Snow and
 * P48's mm or in moved here too). Wider screens list them under the layer while it's on; phones open
 * them from the arrow beside its chip, like the Map chip's menu. The storms' choices are remembered
 * in this browser, like the units.
 */
function layerOptions() {
  for (const box of document.querySelectorAll<HTMLElement>(".map-opts")) {
    box.addEventListener("change", (e) => {
      e.stopPropagation();                    // not a change of layer
      const r = e.target as HTMLInputElement;
      if (r.name === "st-trails") {
        state.stormTrails = r.value as TrailMode;
        try { localStorage.setItem(STORM_TRAILS_KEY, state.stormTrails); } catch { /* private mode */ }
        storms?.setTrails(state.stormTrails);
      } else if (r.name === "st-echo") {
        const was = state.stormEcho;
        state.stormEcho = r.value as EchoMode;
        try { localStorage.setItem(STORM_ECHO_KEY, state.stormEcho); } catch { /* private mode */ }
        if (!isStorms(state.layer)) return;
        const f = current();
        if (was === "off" && f) present(f, 0, stormMode()).then(() => applyEcho());   // not loaded while off
        else applyEcho();
      } else if (r.name === "idur-view" || r.name === "qpe48-view") {
        state.view = r.value as View;
        const f = family(state.layer);
        syncOpts();
        if (f) setLayer(`${f}_${state.view}` as LayerId);
      } else if (r.name === "qpe48-units") setPrecip(r.value as PrecipUnits);
    });
  }
  let open: string | null = null;
  const btns = [...document.querySelectorAll<HTMLButtonElement>(".map-opts-btn")];
  setOptsOpen = (key) => {
    open = key;
    for (const btn of btns) {
      const on = btn.dataset.for === key;
      const box = document.getElementById(`map-opts-${btn.dataset.for}`)!;
      btn.setAttribute("aria-expanded", String(on));
      box.dataset.open = String(on);
      if (!on) continue;
      const r = btn.getBoundingClientRect();
      box.style.top = `${Math.round(r.bottom + 6)}px`;
      box.style.left = "0px";                 // measured with the whole width to fit in, then placed under the arrow
      const vw = document.documentElement.clientWidth;   // not innerWidth: that grows with the chip bar's overflow
      box.style.left = `${Math.round(Math.max(8, Math.min(r.right - box.offsetWidth, vw - 8 - box.offsetWidth)))}px`;
    }
  };
  for (const btn of btns) btn.addEventListener("click", () => setOptsOpen(open === btn.dataset.for ? null : btn.dataset.for!));
  document.addEventListener("pointerdown", (e) => {
    if (!open) return;
    const t = e.target as Node;
    const box = document.getElementById(`map-opts-${open}`), btn = btns.find((b) => b.dataset.for === open);
    if (!box?.contains(t) && !btn?.contains(t)) setOptsOpen(null);
  });
  ui.layers.addEventListener("scroll", () => setOptsOpen(null), { passive: true });
  window.addEventListener("resize", () => setOptsOpen(null));
  ui.layers.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || !open) return;
    const btn = btns.find((b) => b.dataset.for === open);
    setOptsOpen(null);
    btn?.focus();
    e.stopPropagation();                      // Escape closes the menu, and leaves a tapped storm
  });
  syncOpts();
}

// ---------------------------------------------------------------- start
async function start() {
  readHash();
  const indexReady = store.refresh().then(() => true, (err) => { console.warn(err); return false; });
  await createMap();
  await new Promise<void>((resolve) => (map.loaded() ? resolve() : map.once("load", () => resolve())));
  const stormFile = (name: string) => () => {
    const v = store.versions.storms, b = store.base;
    return v && b ? new URL(`live/titan2d/${v}/${name}`, b).href : null;
  };
  storms = new StormLayer(map, {
    urls: { trails: stormFile("trails.json"), tracks: stormFile("tracks.json") },
    panel: $<HTMLElement>("#map-storm-panel"),
    onLoading: (text) => {
      ui.loading.hidden = !text;
      if (text) ui.loading.textContent = text;
    },
    onSelect: (sel) => stormSelected(sel),
    next: nextOn,
    onMode: () => { if (!ui.saveForm.hidden && !saving) updateSaveForm(); },
  });
  storms.trails = state.stormTrails;
  app.dataset.storms = String(isStorms(state.layer));
  if (stormsOn) document.querySelector<HTMLElement>(".map-storms-group")?.removeAttribute("hidden");
  Object.assign((window as unknown as Record<string, object>).__map, { storms, state });   // for debugging and tests
  renderLegend();
  const ok = await indexReady;
  if (!ok) setBanner("Couldn't reach the frame list at data.precip.science. Trying again every minute.");
  if (windowMode()) await ensureCatalog();   // index.json lists 2 hr: an hourly layer may have no frame in it
  setTimeMode();
  rebuildLoop("latest");
  const first = current();
  if (first) {
    if (isStorms(state.layer)) {
      storms.setVisible(true);
      await present(first, 0, stormMode());
    } else await ensureRadar(first);
    updateTimeUi();
    await whenIdle();
    scheduleSummary();
  }
  app.dataset.state = "ready";
  writeHash();
  // a link with a pinned point opens on it, with its panel (a link without a view centres on it)
  const linked = hashPin();
  if (linked) {
    if (!/(^|[#&])view=/.test(location.hash)) map.jumpTo({ center: [linked.lon, linked.lat], zoom: Math.max(map.getZoom(), 7) });
    pin(linked.lon, linked.lat, linked.place);
  }
  (ui.layers.elements.namedItem("layer") as RadioNodeList).value = menuValue(state.layer);
  (ui.windows.elements.namedItem("loop") as RadioNodeList).value = String(state.win);

  // S20's menu entries stand for their family; the legend's switch picks Rain, Snow or All
  const fromMenu = (v: string) => (v.endsWith("_all") && family(v as LayerId) ? `${family(v as LayerId)}_${state.view}` : v) as LayerId;
  ui.layers.addEventListener("change", () => setLayer(fromMenu((ui.layers.elements.namedItem("layer") as RadioNodeList).value)));
  document.addEventListener("map:cell", (e) => highlightCell(ui.legend, (e as CustomEvent<number | null>).detail));
  ui.windows.addEventListener("change", () => setWindow(Number((ui.windows.elements.namedItem("loop") as RadioNodeList).value)));
  ui.play.addEventListener("click", () => (state.playing ? pause() : play()));
  ui.prev.addEventListener("click", () => step(-1));
  ui.next.addEventListener("click", () => step(1));
  ui.latest.addEventListener("click", () => goLatest());
  ui.life.addEventListener("click", async () => {      // back to the window, at the same time
    leaveLife();
    const t = current()?.t;
    if (win().hours > 2.01) await ensureCatalog();
    rebuildLoop(state.follow || t === undefined ? "latest" : t);
    await showIdx(state.idx);
  });
  ui.speed.value = String(state.speed);
  ui.speed.addEventListener("change", () => { state.speed = Number(ui.speed.value); });
  // The cards' tabs (Ian, Nov 30): tucked cards slide to the edge; the corner controls follow.
  drawers = new Drawers(app, (id) => {
    if (id === "layers") { setExtrasOpen(false); setOptsOpen(null); }
    if (id === "time" && !saving) {
      if (!ui.gotoForm.hidden) { ui.gotoForm.hidden = true; ui.gotoOpen.setAttribute("aria-expanded", "false"); }
      if (!ui.saveForm.hidden) { ui.saveForm.hidden = true; ui.saveOpen.setAttribute("aria-expanded", "false"); clearSaveResult(); }
    }
  }, () => updateBottomInsets());
  updateBottomInsets();
  let barPref: string | null = null;
  try { barPref = localStorage.getItem(BAR_KEY); } catch { /* private mode */ }
  setBarCollapsed(barPref === "collapsed", false);
  ui.barToggle.addEventListener("click", () => setBarCollapsed(!barCollapsed()));
  ui.gotoOpen.addEventListener("click", () => openGoto());
  ui.gotoForm.addEventListener("submit", gotoTime);
  ui.gotoTime.addEventListener("input", showGotoUtc);
  ui.gotoForm.querySelector(".map-goto-cancel")?.addEventListener("click", () => {
    ui.gotoForm.hidden = true;
    ui.gotoOpen.setAttribute("aria-expanded", "false");
  });
  ui.terrain.addEventListener("change", () => {
    state.terrain = ui.terrain.checked;
    map.setLayoutProperty(TERRAIN_LAYER, "visibility", state.terrain ? "visible" : "none");
    renderCredits();
  });
  ui.labels.checked = state.labels;
  ui.labels.addEventListener("change", () => setLabels(ui.labels.checked));
  // Phones: Labels, Terrain and Radars sit behind one "Map" chip, a small menu under the chip bar.
  // The menu is position: fixed so the chip bar's horizontal scrolling doesn't clip it.
  const extras = $<HTMLElement>(".map-extras");
  const extrasBtn = $<HTMLButtonElement>("#map-extras-btn");
  const extrasList = $<HTMLElement>("#map-extras-list");
  const setExtrasOpen = (open: boolean) => {
    extras.dataset.open = String(open);
    extrasBtn.setAttribute("aria-expanded", String(open));
    if (!open) return;
    const r = extrasBtn.getBoundingClientRect();
    extrasList.style.top = `${Math.round(r.bottom + 6)}px`;
    const vw = document.documentElement.clientWidth;     // not innerWidth: that grows with the chip bar's overflow
    extrasList.style.left = `${Math.round(Math.max(8, Math.min(r.left, vw - 8 - extrasList.offsetWidth)))}px`;
  };
  extrasBtn.addEventListener("click", () => setExtrasOpen(extras.dataset.open !== "true"));
  document.addEventListener("pointerdown", (e) => {
    if (extras.dataset.open === "true" && !extras.contains(e.target as Node)) setExtrasOpen(false);
  });
  ui.layers.addEventListener("scroll", () => setExtrasOpen(false), { passive: true });
  chipScrollHint();
  layerOptions();
  layersScroll = vscroll(ui.layers, ui.layers.parentElement!);    // desktop: the layer card scrolls when it's taller than the room (Dec 9)
  updateBottomInsets();
  window.addEventListener("resize", () => setExtrasOpen(false));
  extras.addEventListener("keydown", (e) => { if (e.key === "Escape") { setExtrasOpen(false); extrasBtn.focus(); } });
  radars = new RadarSites(map, dataOverride ? new URL("live/radars.json", dataOverride).href : cfg.radars, () => renderLegend());
  ui.radars.checked = RadarSites.stored();
  if (ui.radars.checked) radars.set(true);
  ui.radars.addEventListener("change", () => radars!.set(ui.radars.checked));
  ui.saveOpen.addEventListener("click", () => openSave());
  ui.saveForm.addEventListener("submit", runSave);
  try { ui.saveLegend.checked = localStorage.getItem("precip-map-save-legend") !== "off"; } catch { /* private mode */ }
  ui.saveForm.addEventListener("change", (e) => {
    const t = e.target as HTMLInputElement;
    if (t === ui.saveLegend) try { localStorage.setItem("precip-map-save-legend", t.checked ? "on" : "off"); } catch { /* private mode */ }
    if (t.name === "smode") { storms?.setStatsMode(t.value === "family" ? "family" : "line"); return; }   // as the panel's switch
    if (t.closest("#map-save-storm")) rememberSaveStorm();
    if (t.type === "radio" || t.closest("#map-save-storm")) updateSaveForm();
  });
  // phones: the storm panel steps aside while the save form is open (they'd overlap; the form has its switch)
  new MutationObserver(() => { app.dataset.saveform = String(!ui.saveForm.hidden); })
    .observe(ui.saveForm, { attributes: true, attributeFilter: ["hidden"] });
  ui.saveClose.addEventListener("click", () => {
    if (saving) { saveStop = true; setSaveStatus("Stopping…"); }
    else openSave();
  });
  ui.saveShare.addEventListener("click", async () => {
    if (!saveFiles.length) return;
    try { await navigator.share({ files: saveFiles, title: "precip.science" }); } catch { /* cancelled */ }
  });
  // keep the form's numbers current while it's open
  const saveInfoChanged = () => { if (!ui.saveForm.hidden && !saving) updateSaveForm(); };
  ui.speed.addEventListener("change", saveInfoChanged);
  map.on("resize", saveInfoChanged);
  ui.legend.addEventListener("click", (e) => {
    const cellBtn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-cell]");
    if (cellBtn) {                                          // show only that cell; again for all
      const c = Number(cellBtn.dataset.cell);
      setIsolate(state.isolate === c ? null : c);
      return;
    }
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-pal]");
    if (b && b.getAttribute("aria-checked") !== "true") setPalette(b.dataset.pal!);
  });
  ui.slider.addEventListener("input", () => {
    pause();
    state.follow = false;
    showIdx(Number(ui.slider.value));
  });
  ui.aboutOpen.addEventListener("click", () => ui.about.showModal());
  $<HTMLButtonElement>("#map-about-link").addEventListener("click", () => ui.about.showModal());   // phones: in the notice
  ui.about.querySelector(".map-about-close")?.addEventListener("click", () => ui.about.close());

  map.on("moveend", () => {
    if (!state.playing) scheduleSummary();
    else prefetch(state.loop);
  });

  // The point panel: hover on a mouse, tap or click to pin.
  const finePointer = window.matchMedia("(hover: hover) and (pointer: fine)").matches;
  let hoverTimer: ReturnType<typeof setTimeout> | null = null;
  map.on("mousemove", (e) => {
    if (!finePointer || pinned || isStorms(state.layer)) return;
    if (hoverTimer) clearTimeout(hoverTimer);
    hoverTimer = setTimeout(() => panel.show(panelContext(), e.lngLat.lng, e.lngLat.lat, false), 120);
  });
  map.getCanvas().addEventListener("mouseleave", () => {
    if (hoverTimer) clearTimeout(hoverTimer);
    if (!pinned) panel.hide();
  });
  map.on("click", (e) => {
    if (radars?.hit(e.point)) return;          // a radar site: its details, not a pinned point
    if (isStorms(state.layer)) {               // a storm: its family alone, its numbers in the corner, its life on the time bar (D42; Ian, Dec 6 and 9)
      storms!.select(storms!.hit(e.point));
      return;
    }
    pin(e.lngLat.lng, e.lngLat.lat);
  });
  map.on("movestart", (e) => { if ((e as { originalEvent?: Event }).originalEvent) pinSettleUntil = 0; });

  document.addEventListener("keydown", (e) => {
    const t = e.target as HTMLElement;
    if (e.metaKey || e.ctrlKey || e.altKey || ui.about.open || saving) return;
    // Leave typing and the controls' own keys alone: text fields always, and Space/Enter/arrows
    // on buttons, links, radios and the slider (they activate or move those).
    if (t.closest("textarea, select, [contenteditable], input:not([type=radio]):not([type=range])")) return;
    if ([" ", "Enter", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)
        && t.closest("button, a, input")) return;
    const layerKey = LAYER_ORDER.find((l) => LAYERS[l].key === e.key && (l !== "storms" || stormsOn));
    if (layerKey) { setLayer(fromMenu(layerKey)); e.preventDefault(); return; }
    switch (e.key) {
      case " ": case "k": if (!windowMode()) state.playing ? pause() : play(); e.preventDefault(); break;
      case ",": case "j": step(-1); e.preventDefault(); break;
      case ".": case "l": step(1); e.preventDefault(); break;
      case "n": goLatest(); break;
      case "?": ui.about.showModal(); break;
      case "Escape": unpin(); storms?.select(null); break;
      case "t": openGoto(); e.preventDefault(); break;
      case "s": openSave(); e.preventDefault(); break;
      case "r": ui.radars.checked = !ui.radars.checked; radars?.set(ui.radars.checked); break;
      case "h": drawers?.toggleAll(); break;
      case "/": finder.open(findControl.btn); e.preventDefault(); break;
    }
  });

  setInterval(() => { if (!document.hidden) refreshIndex(); }, 60e3);
  setInterval(updateAge, 30e3);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) pause();
    else refreshIndex();
  });
}

start();
