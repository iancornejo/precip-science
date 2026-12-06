// The storm layer (S12): TITAN 2D's storms over the composite reflectivity.
//
// The pipeline (pipeline repo: live/titan.py, live/titan_job.py) publishes, every 2-min scan:
// - live/titan2d/<version>/storms/<time>.geojson, one a scan (a frame of the "storms" layer): each
//   storm's outline now ("storm", with its numbers), its last hour of track ("track", dt_s) and its
//   +30 and +60 min forecast outlines ("forecast");
// - trails.json: the whole track behind every storm in the newest scan (D44);
// - tracks.json: every track seen in the last 48 hr, up to 7 days of each, with its numbers.
// Both are written as running sums of t, x and y (pipeline: titan.RUNS_NOTE).
//
// Which tracks a frame gets: at the newest scan, trails.json; scrolled back and still, tracks.json
// (loaded once, on demand), with what each storm did over the next hour; while a loop plays, the
// hour of track in each storm file, so playing stays light. Families first seen under 10 min ago
// (G3's churn of small storms) are drawn faintly, without forecasts.
import * as maplibregl from "maplibre-gl";
import type { Feature, FeatureCollection, Geometry, Position } from "geojson";

import type { Frame } from "./frames";
import { AHEAD_MIN, CASING, OPACITY_STOPS, OUTLINE, SELECTED, TIME_STOPS, YOUNG_MIN } from "./stormstyle";

export type StormMode = "play" | "latest" | "still";

export interface StormProps {
  kind: "storm";
  id: string;
  family: string;
  time: string;
  lat: number;
  lon: number;
  speed_kmh?: number;
  direction_deg?: number;
  age_min?: number;
  family_age_min?: number;
  area_km2?: number;
  core_area_km2?: number;
  max_zh_dbz?: number;
  mean_cv?: number;
  max_cv?: number;
  mean_pr_mmh?: number;
  max_pr_mmh?: number;
  max_top18_km?: number;
  frac_convective?: number;
  frac_mixed?: number;
  frac_stratiform?: number;
}

interface TrackEntry { f?: string; p?: string[]; c?: string[]; pts: number[][] }
interface TrackDoc { type: string; format: number; time: string; fields: string[]; tracks: Record<string, TrackEntry> }
type Pt = [number, number, number];       // lon, lat, time (ms)

const SRC_SHAPES = "storm-shapes", SRC_LINES = "storm-lines", SRC_DOTS = "storm-dots";
export const STORM_FILL = "storm-fill";
const LAYER_IDS = ["storm-fill", "storm-fc-outline", "storm-line-casing", "storm-line", "storm-line-fc",
  "storm-outline-casing", "storm-outline", "storm-dot"];
const MAX_CACHE = 160;
const TRACKS_EVERY_MS = 10 * 60e3;        // tracks.json, read at most this often

const empty = (): FeatureCollection => ({ type: "FeatureCollection", features: [] });
const lineFeature = (a: Position, b: Position, props: Record<string, unknown>): Feature =>
  ({ type: "Feature", geometry: { type: "LineString", coordinates: [a, b] }, properties: props });

/** A polygon ring's area-weighted centroid (a forecast outline's center). */
function centroid(ring: Position[]): Position {
  let a = 0, x = 0, y = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    const [x0, y0] = ring[i], [x1, y1] = ring[i + 1];
    const c = x0 * y1 - x1 * y0;
    a += c; x += (x0 + x1) * c; y += (y0 + y1) * c;
  }
  if (Math.abs(a) < 1e-12) return ring[0];
  return [x / (3 * a), y / (3 * a)];
}

/** Interpolated MapLibre expressions from the shared stops. */
const colorByTime = ["interpolate", ["linear"], ["get", "dt"], ...TIME_STOPS.flat()] as unknown as maplibregl.ExpressionSpecification;
const fadeByTime = ["interpolate", ["linear"], ["abs", ["get", "dt"]], ...OPACITY_STOPS.flat()] as unknown as maplibregl.ExpressionSpecification;

export class StormLayer {
  private added = false;
  private visible = false;
  private files = new Map<string, Promise<FeatureCollection | null>>();
  private trails: TrackDoc | null = null;
  private trailsAt = 0;
  private trailsLoading: Promise<void> | null = null;
  private tracks: TrackDoc | null = null;
  private tracksAt = 0;
  private tracksLoading: Promise<void> | null = null;
  private decoded = new WeakMap<TrackDoc, Map<string, Pt[]>>();
  private gen = 0;
  /** What's drawn: the frame, how its tracks were made, its storms. */
  shown: { f: Frame; mode: StormMode; source: "trails" | "tracks" | "hour"; storms: StormProps[] } | null = null;
  selected: string | null = null;           // a family
  private popup: maplibregl.Popup | null = null;

  constructor(
    private map: maplibregl.Map,
    private urls: { trails: () => string | null; tracks: () => string | null },
    private onLoading: (text: string | null) => void = () => {},
  ) {}

  // -------------------------------------------------------------- map layers
  private ensureLayers() {
    if (this.added) return;
    const m = this.map;
    for (const s of [SRC_SHAPES, SRC_LINES, SRC_DOTS]) m.addSource(s, { type: "geojson", data: empty() });
    // over the radar and the borders, under the place names
    const before = m.getStyle().layers.find((l) => l.type === "symbol")?.id;
    const add = (spec: maplibregl.LayerSpecification) => m.addLayer({ ...spec, layout: { ...(spec.layout ?? {}), visibility: "none" } } as maplibregl.LayerSpecification, before);
    const young = ["==", ["get", "young"], true] as maplibregl.ExpressionSpecification;
    // tappable storms (nothing drawn: a fill the eye can't see still answers a tap)
    add({ id: "storm-fill", type: "fill", source: SRC_SHAPES, filter: ["==", ["get", "kind"], "storm"],
      paint: { "fill-color": OUTLINE, "fill-opacity": 0.001 } });
    add({ id: "storm-fc-outline", type: "line", source: SRC_SHAPES, filter: ["==", ["get", "kind"], "fc"],
      paint: { "line-color": ["match", ["get", "lead"], 30, TIME_STOPS[4][1], TIME_STOPS[5][1]], "line-width": 1.3,
        "line-dasharray": [2.2, 1.6], "line-opacity": ["match", ["get", "lead"], 30, 0.8, 0.6] } });
    add({ id: "storm-line-casing", type: "line", source: SRC_LINES, layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": CASING, "line-width": 4.4, "line-opacity": ["*", fadeByTime, ["case", young, 0.35, 0.75]] } });
    add({ id: "storm-line", type: "line", source: SRC_LINES, filter: ["!=", ["get", "fc"], true],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": colorByTime, "line-width": 2.2, "line-opacity": ["*", fadeByTime, ["case", young, 0.4, 1]] } });
    add({ id: "storm-line-fc", type: "line", source: SRC_LINES, filter: ["==", ["get", "fc"], true],
      paint: { "line-color": colorByTime, "line-width": 2.2, "line-dasharray": [1.6, 1.4], "line-opacity": fadeByTime } });
    add({ id: "storm-outline-casing", type: "line", source: SRC_SHAPES, filter: ["==", ["get", "kind"], "storm"],
      paint: { "line-color": CASING, "line-width": ["case", young, 2.6, 3.6], "line-opacity": ["case", young, 0.45, 0.85] } });
    add({ id: "storm-outline", type: "line", source: SRC_SHAPES, filter: ["==", ["get", "kind"], "storm"],
      paint: { "line-color": OUTLINE, "line-width": ["case", young, 1, 1.6], "line-opacity": ["case", young, 0.45, 1] } });
    add({ id: "storm-dot", type: "circle", source: SRC_DOTS,
      paint: { "circle-radius": ["case", young, 2.2, 3.2], "circle-color": TIME_STOPS[3][1], "circle-stroke-color": CASING,
        "circle-stroke-width": 1.2, "circle-opacity": ["case", young, 0.45, 1], "circle-stroke-opacity": ["case", young, 0.45, 1] } });
    const canvas = m.getCanvas();
    m.on("mouseenter", STORM_FILL, () => { canvas.style.cursor = "pointer"; });
    m.on("mouseleave", STORM_FILL, () => { canvas.style.cursor = ""; });
    this.added = true;
    this.paintSelection();
  }

  setVisible(on: boolean) {
    this.visible = on;
    if (on) this.ensureLayers();
    if (!this.added) return;
    for (const id of LAYER_IDS) this.map.setLayoutProperty(id, "visibility", on ? "visible" : "none");
    if (!on) this.select(null);
  }

  // -------------------------------------------------------------- data
  file(f: Frame): Promise<FeatureCollection | null> {
    let p = this.files.get(f.url);
    if (!p) {
      p = fetch(f.url).then((r) => (r.ok ? r.json() : null)).catch(() => null);
      this.files.set(f.url, p);
      p.then((gj) => { if (!gj) this.files.delete(f.url); });
      if (this.files.size > MAX_CACHE) this.files.delete(this.files.keys().next().value!);
    }
    return p;
  }

  prefetch(frames: Frame[]) {
    for (const f of frames) this.file(f);
  }

  private loadTrails(need: number): Promise<void> {
    const url = this.urls.trails();
    if (!url) return Promise.resolve();
    if (this.trails && Date.parse(this.trails.time) >= need - 30e3) return Promise.resolve();
    if (this.trailsLoading) return this.trailsLoading;
    if (Date.now() - this.trailsAt < 20e3) return Promise.resolve();   // asked lately: the next scan will
    this.trailsAt = Date.now();
    this.trailsLoading = fetch(url, { cache: "no-cache" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (d?.tracks) this.trails = d; })
      .catch((e) => console.warn("trails.json", e))
      .finally(() => { this.trailsLoading = null; });
    return this.trailsLoading;
  }

  private loadTracks(force = false): Promise<void> {
    const url = this.urls.tracks();
    if (!url || (this.tracks && !force && Date.now() - this.tracksAt < TRACKS_EVERY_MS)) return Promise.resolve();
    if (force && Date.now() - this.tracksAt < 20e3 && !this.tracksLoading) return Promise.resolve();
    if (this.tracksLoading) return this.tracksLoading;
    this.onLoading("Loading whole tracks…");
    this.tracksLoading = fetch(url, { cache: "no-cache" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (d?.tracks) { this.tracks = d; this.tracksAt = Date.now(); } })
      .catch((e) => console.warn("tracks.json", e))
      .finally(() => { this.tracksLoading = null; this.onLoading(null); });
    return this.tracksLoading;
  }

  /** A file's track as [lon, lat, time]: t, x and y are running sums. */
  private pts(doc: TrackDoc, gid: string): Pt[] {
    let cache = this.decoded.get(doc);
    if (!cache) this.decoded.set(doc, (cache = new Map()));
    let out = cache.get(gid);
    if (!out) {
      const T0 = Date.parse(doc.time);
      let t = 0, x = 0, y = 0;
      out = (doc.tracks[gid]?.pts ?? []).map((r) => {
        t += r[0]; x += r[1]; y += r[2];
        return [x / 1000, y / 1000, T0 + t * 1000] as Pt;
      });
      cache.set(gid, out);
    }
    return out;
  }

  // -------------------------------------------------------------- drawing a frame
  /** Draw the storms of frame `f`. Resolves once its data is on the map. */
  async show(f: Frame, mode: StormMode): Promise<void> {
    const gen = ++this.gen;
    const gj = await this.file(f);
    if (gen !== this.gen) return;
    if (!gj) {
      this.setData(empty(), empty(), empty());
      this.shown = { f, mode, source: "hour", storms: [] };
      return;
    }
    let doc: TrackDoc | null = null;
    let source: "trails" | "tracks" | "hour" = "hour";
    const covers = (d: TrackDoc | null) => !!d && Date.parse(d.time) >= f.t - 30e3;
    if (mode === "latest") {
      await this.loadTrails(f.t);
      if (gen !== this.gen) return;
      if (this.trails && Math.abs(Date.parse(this.trails.time) - f.t) < 30e3) { doc = this.trails; source = "trails"; }
      else if (covers(this.tracks)) { doc = this.tracks; source = "tracks"; }    // already here: use it
    } else if (mode === "still") {
      // an older scan: whole tracks from tracks.json, loaded once (the hour of track meanwhile)
      if (!covers(this.tracks) && this.urls.tracks()) {
        this.draw(gj, f, mode, null, "hour");
        await this.loadTracks(true);
        if (gen !== this.gen) return;
      } else this.loadTracks();          // a refresh, at most every 10 min, in the background
      if (covers(this.tracks)) { doc = this.tracks; source = "tracks"; }
    }
    this.draw(gj, f, mode, doc, source);
  }

  private draw(gj: FeatureCollection, f: Frame, mode: StormMode, doc: TrackDoc | null, source: "trails" | "tracks" | "hour") {
    const T = f.t;
    const storms: StormProps[] = [];
    const shapes: Feature[] = [], lines: Feature[] = [], dots: Feature[] = [];
    const forecasts = new Map<string, Map<number, Position[]>>();
    for (const ft of gj.features) {
      const p = ft.properties as Record<string, unknown>;
      if (p.kind === "forecast" && ft.geometry.type === "Polygon") {
        const id = String(p.id);
        if (!forecasts.has(id)) forecasts.set(id, new Map());
        forecasts.get(id)!.set(Number(p.lead_min), (ft.geometry as { coordinates: Position[][] }).coordinates[0]);
      }
    }
    const youngFam = new Set<string>();
    for (const ft of gj.features) {
      const p = ft.properties as unknown as StormProps;
      if (p.kind !== "storm") continue;
      storms.push(p);
      const young = (p.family_age_min ?? 0) < YOUNG_MIN;
      if (young) youngFam.add(p.family);
      shapes.push({ type: "Feature", geometry: ft.geometry as Geometry, properties: { kind: "storm", id: p.id, fam: p.family, young } });
      dots.push({ type: "Feature", geometry: { type: "Point", coordinates: [p.lon, p.lat] }, properties: { fam: p.family, young } });
      // ahead: the forecast (D40, D41), for families seen 10 min or more (G3)
      const fc = forecasts.get(p.id);
      if (!young && fc) {
        let prev: Position = [p.lon, p.lat], prevLead = 0;
        for (const lead of [...fc.keys()].sort((a, b) => a - b)) {
          if (lead > AHEAD_MIN) break;
          const ring = fc.get(lead)!;
          shapes.push({ type: "Feature", geometry: { type: "Polygon", coordinates: [ring] }, properties: { kind: "fc", id: p.id, fam: p.family, lead } });
          const c = centroid(ring);
          lines.push(lineFeature(prev, c, { dt: (prevLead + lead) / 2, fam: p.family, young: false, fc: true }));
          prev = c; prevLead = lead;
        }
      }
    }
    const famOf = (gid: string, e?: TrackEntry) => e?.f ?? gid;
    if (doc) {
      const entries = doc.tracks;
      // behind: each storm's track and its ancestors', through every merger and split
      const seen = new Set<string>();
      const todo = storms.map((s) => s.id);
      while (todo.length) {
        const g = todo.pop()!;
        if (seen.has(g) || !entries[g]) continue;
        seen.add(g);
        for (const q of entries[g].p ?? []) todo.push(q);
      }
      const segs = (pts: Pt[], fam: string) => {
        for (let i = 1; i < pts.length; i++) {
          const dt = ((pts[i - 1][2] + pts[i][2]) / 2 - T) / 60e3;
          lines.push(lineFeature([pts[i - 1][0], pts[i - 1][1]], [pts[i][0], pts[i][1]], { dt, fam, young: youngFam.has(fam), fc: false }));
        }
      };
      for (const g of seen) {
        const fam = famOf(g, entries[g]);
        const own = this.pts(doc, g).filter((q) => q[2] <= T + 1e3);
        segs(own, fam);
        if (own.length) {                   // joined to the parents' last points (a merger or split)
          for (const q of entries[g].p ?? []) {
            const pp = this.pts(doc, q).filter((r) => r[2] <= own[0][2]);
            if (pp.length) segs([pp[pp.length - 1], own[0]], fam);
          }
        }
      }
      // ahead, scrolled back in time: what each storm did over the next hour (solid)
      if (source === "tracks") {
        const next = new Set<string>();
        const todo2 = storms.map((s) => s.id);
        while (todo2.length) {
          const g = todo2.pop()!;
          if (next.has(g) || !entries[g]) continue;
          next.add(g);
          for (const c of entries[g].c ?? []) todo2.push(c);
        }
        for (const g of next) {
          const fam = famOf(g, entries[g]);
          const all = this.pts(doc, g);
          const after = all.filter((q) => q[2] > T + 1e3 && q[2] <= T + AHEAD_MIN * 60e3 + 1e3);
          if (!after.length) continue;
          const before = all.filter((q) => q[2] <= T + 1e3);
          const start = before.length ? [before[before.length - 1]] : [];
          if (!before.length) {             // a child: from its parent's last point
            for (const q of entries[g].p ?? []) {
              const pp = this.pts(doc, q).filter((r) => r[2] <= after[0][2] - 1e3);
              if (pp.length && pp[pp.length - 1][2] >= T - 1e3) start.push(pp[pp.length - 1]);
            }
          }
          segs(after, fam);
          for (const s0 of start) segs([s0, after[0]], fam);
        }
      }
    } else {
      // the hour of track in the storm file
      for (const ft of gj.features) {
        const p = ft.properties as Record<string, unknown>;
        if (p.kind !== "track" || ft.geometry.type !== "LineString") continue;
        const cs = (ft.geometry as { coordinates: Position[] }).coordinates;
        const dts = (p.dt_s as number[]) ?? [];
        const fam = String(p.family);
        for (let i = 1; i < cs.length; i++) {
          const dt = ((dts[i - 1] ?? 0) + (dts[i] ?? 0)) / 2 / 60;
          lines.push(lineFeature(cs[i - 1], cs[i], { dt, fam, young: youngFam.has(fam), fc: false }));
        }
      }
    }
    // older first, so the newest parts draw on top
    lines.sort((a, b) => Math.abs((b.properties as { dt: number }).dt) - Math.abs((a.properties as { dt: number }).dt));
    this.setData({ type: "FeatureCollection", features: shapes }, { type: "FeatureCollection", features: lines },
      { type: "FeatureCollection", features: dots });
    this.shown = { f, mode, source, storms };
    if (this.selected) this.refreshPopup();
  }

  private setData(shapes: FeatureCollection, lines: FeatureCollection, dots: FeatureCollection) {
    this.ensureLayers();
    (this.map.getSource(SRC_SHAPES) as maplibregl.GeoJSONSource).setData(shapes);
    (this.map.getSource(SRC_LINES) as maplibregl.GeoJSONSource).setData(lines);
    (this.map.getSource(SRC_DOTS) as maplibregl.GeoJSONSource).setData(dots);
  }

  // -------------------------------------------------------------- tapping a storm
  /** The storm under a tap or click, if any (its family becomes the selection). */
  hit(point: maplibregl.PointLike): StormProps | null {
    if (!this.visible || !this.added) return null;
    const box: [maplibregl.PointLike, maplibregl.PointLike] = [
      [(point as maplibregl.Point).x - 6, (point as maplibregl.Point).y - 6],
      [(point as maplibregl.Point).x + 6, (point as maplibregl.Point).y + 6]];
    const f = this.map.queryRenderedFeatures(box, { layers: [STORM_FILL] })[0];
    if (!f) return null;
    const id = String(f.properties?.id);
    return this.shown?.storms.find((s) => s.id === id) ?? null;
  }

  select(fam: string | null, storm?: StormProps) {
    this.selected = fam;
    if (this.added) this.paintSelection();
    if (!fam) { this.closePopup(); return; }
    this.refreshPopup(storm);
  }

  private closePopup() {
    const p = this.popup;
    this.popup = null;
    p?.remove();
  }

  private paintSelection() {
    const m = this.map, fam = this.selected;
    const isSel = ["==", ["get", "fam"], fam ?? ""] as maplibregl.ExpressionSpecification;
    const young = ["==", ["get", "young"], true] as maplibregl.ExpressionSpecification;
    m.setPaintProperty("storm-outline", "line-color", fam ? ["case", isSel, SELECTED, OUTLINE] : OUTLINE);
    m.setPaintProperty("storm-outline", "line-width", fam ? ["case", isSel, 2.6, young, 1, 1.6] : ["case", young, 1, 1.6]);
    m.setPaintProperty("storm-line", "line-width", fam ? ["case", isSel, 3.2, 1.8] : 2.2);
    m.setPaintProperty("storm-line", "line-opacity",
      ["*", fadeByTime, fam ? ["case", isSel, 1, young, 0.25, 0.55] : ["case", young, 0.4, 1]]);
  }

  /** The tapped storm's numbers (D42); its time series and family drawing come with the storm panel. */
  private refreshPopup(storm?: StormProps) {
    const fam = this.selected;
    const all = this.shown?.storms.filter((s) => s.family === fam) ?? [];
    const s = storm ?? all.find((x) => x.id === this.popupId) ?? all.sort((a, b) => (b.area_km2 ?? 0) - (a.area_km2 ?? 0))[0];
    if (!s) { this.closePopup(); return; }           // not in this scan: the selection waits for it
    this.popupId = s.id;
    const html = stormHtml(s, all.length);
    if (!this.popup) {
      this.popup = new maplibregl.Popup({ closeButton: true, closeOnClick: false, className: "map-storm-pop", offset: 12,
        maxWidth: "280px", focusAfterOpen: false });
      this.popup.on("close", () => { if (this.popup) { this.popup = null; this.select(null); } });   // its ×
      this.popup.setLngLat([s.lon, s.lat]).setHTML(html).addTo(this.map);
    } else this.popup.setLngLat([s.lon, s.lat]).setHTML(html);
  }
  private popupId: string | null = null;

  // -------------------------------------------------------------- words
  /** For the screen-reader summary: the storms in view. */
  summary(b: maplibregl.LngLatBounds): string {
    const s = (this.shown?.storms ?? []).filter((x) => b.contains([x.lon, x.lat]));
    if (!s.length) return "No storms in view.";
    const grown = s.filter((x) => (x.family_age_min ?? 0) >= YOUNG_MIN).length;
    const top = s.reduce((a, x) => ((x.max_zh_dbz ?? -99) > (a.max_zh_dbz ?? -99) ? x : a), s[0]);
    const tallest = Math.max(...s.map((x) => x.max_top18_km ?? 0));
    return `${s.length} storm${s.length === 1 ? "" : "s"} in view, ${grown} of them seen 10 min or more.`
      + (top.max_zh_dbz !== undefined ? ` Strongest reflectivity ${fmt(top.max_zh_dbz, 1)} dBZ.` : "")
      + (tallest > 0 ? ` Highest 18 dBZ echo top ${fmt(tallest, 1)} km.` : "");
  }
}

// ---------------------------------------------------------------- the tapped storm's card
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const fmt = (v: number, d: number) => { const s = Math.abs(v).toFixed(d); return v < 0 && Number(s) !== 0 ? `−${s}` : s; };
const COMPASS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
const compass = (deg: number) => COMPASS[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16];
export function duration(min: number): string {
  if (min < 60) return `${Math.round(min)} min`;
  const h = Math.floor(min / 60), m = Math.round(min - 60 * h);
  return m ? `${h} hr ${m} min` : `${h} hr`;
}

function stormHtml(s: StormProps, inFamily: number): string {
  const row = (label: string, value: string | null) => (value ? `<dt>${label}</dt><dd>${value}</dd>` : "");
  const has = (v: number | undefined): v is number => typeof v === "number" && Number.isFinite(v);
  const types = [["convective", s.frac_convective], ["mixed", s.frac_mixed], ["stratiform", s.frac_stratiform]]
    .filter(([, v]) => has(v as number) && (v as number) >= 0.005)
    .map(([k, v]) => `${Math.round(100 * (v as number))} % ${k}`).join(", ");
  const young = (s.family_age_min ?? 0) < YOUNG_MIN;
  const sameFam = s.family === s.id;
  return [
    `<p class="map-storm-name">Storm <span class="map-storm-id">${esc(s.family)}</span></p>`,
    `<p class="muted">${sameFam ? "" : `Now track <span class="map-storm-id">${esc(s.id)}</span> · `}`
      + `seen ${duration(s.family_age_min ?? 0)}${inFamily > 1 ? ` · ${inFamily} storms in its family now` : ""}</p>`,
    `<dl class="map-storm-values">`,
    row("Moving", has(s.speed_kmh) && s.speed_kmh >= 1 ? `${compass(s.direction_deg ?? 0)} at ${Math.round(s.speed_kmh)} km/hr` : has(s.speed_kmh) ? "Nearly still" : null),
    row("Area", has(s.area_km2) ? `${Math.round(s.area_km2).toLocaleString("en-US")} km²` : null),
    row("Max Z<sub>h</sub>", has(s.max_zh_dbz) ? `${fmt(s.max_zh_dbz, 1)} dBZ` : null),
    row("Echo top", has(s.max_top18_km) ? `${fmt(s.max_top18_km, 1)} km <span class="muted">(18 dBZ)</span>` : null),
    row("C<sub>v</sub>", has(s.mean_cv) ? `${s.mean_cv.toFixed(2)} mean${has(s.max_cv) ? `, ${s.max_cv.toFixed(2)} max` : ""}` : null),
    row("Rain rate", has(s.mean_pr_mmh) ? `${fmt(s.mean_pr_mmh, 1)} mm/hr mean${has(s.max_pr_mmh) ? `, ${fmt(s.max_pr_mmh, 0)} max` : ""}` : null),
    row("Echo types", types || null),
    `</dl>`,
    young ? `<p class="muted">First seen under ${YOUNG_MIN} min ago, so no forecast yet.</p>` : "",
  ].join("");
}
