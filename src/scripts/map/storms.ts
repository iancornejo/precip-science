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
// All storms (Ian, Dec 9: less on the map on busy days): each storm's outline, its forecast as a
// dashed line (no forecast outlines), and its trail as the Trails menu says (Dec 6: off, its last
// hour, or its whole track back through its main parent, the largest at each merger). Held still,
// trails are drawn through their positions every 15 min; playing, at every scan. Families first
// seen under 10 min ago (G3's churn) are faint, without forecasts.
//
// A tapped storm (Dec 6 and 9): its TITAN family alone, every track of it from tracks.json: the
// main line (the tapped track, back through its largest parents and on through its largest
// children) bold, side branches thin, a diamond where tracks merge or split. Along the main line,
// a mark at each whole UTC hour with its time above it; at the newest scan, the next whole hour on
// the forecast path, dashed. Marks fade out as the storm comes within 10 min of them. Its forecast
// outlines stay. The numbers, with their time series along the main line, go in a corner panel
// (stormpanel.ts), and the time bar runs over the family's life (main.ts).
//
// The Dec 13 round (map.yaml's next): the numbers follow the tapped storm's own line or add up its
// whole family, and since its second look each view draws what it counts (drawFamily): mergers red,
// splits blue, nothing more than an hour ahead.
import * as maplibregl from "maplibre-gl";
import type { Feature, FeatureCollection, Geometry, Position } from "geojson";

import { FONT } from "./basemap";
import type { Frame } from "./frames";
import { StormPanel, type Series } from "./stormpanel";
import { addUp, fillFrom, propsValues, PT_KEYS, seriesAt, STATS_MODE_KEY, type StatsMode, type Values } from "./stormstats";
import { AHEAD_MIN, CASING, HALO_STOPS, JOIN_KEEP_MIN, MARK_FADE_MIN, MERGE, OPACITY_STOPS, OUTLINE, PAST_MIN, POP_MIN, SELECTED,
  SPLIT, TIME_STOPS, TRACK_STEP_MIN, TRAILS_DEFAULT, YOUNG_MIN, type TrailMode } from "./stormstyle";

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
  /** Dec 13: MRMS PrecipFlag's shares inside the outline (stormstats.PT) */
  pt_warm_strat?: number;
  pt_cold_strat?: number;
  pt_snow?: number;
  pt_conv?: number;
  pt_hail?: number;
  pt_trop_strat?: number;
  pt_trop_conv?: number;
}

/** What a saved image needs of a tapped storm (savenext.ts). */
export interface StormSnapshot {
  fam: string;
  id: string;
  /** the storm the numbers are for (its line's storm now), if any */
  focus: StormProps | null;
  mode: StatsMode;
  /** storms of the family in this scan */
  n: number;
  T: number;
  values: Values | null;
  series: Series | null;
}

interface TrackEntry { f?: string; p?: string[]; c?: string[]; pts: number[][] }
interface TrackDoc { type: string; format: number; time: string; fields: string[]; tracks: Record<string, TrackEntry> }
type Pt = [number, number, number];       // lon, lat, time (ms)
type Source = "trails" | "tracks" | "hour" | "none";
type Role = "main" | "branch" | undefined;

export interface StormOpts {
  urls: { trails: () => string | null; tracks: () => string | null };
  /** The corner panel a tapped storm's numbers go in. */
  panel: HTMLElement;
  onLoading?: (text: string | null) => void;
  /** A storm tapped or let go, once drawn (the legend and the time bar follow; main.ts). */
  onSelect?: (sel: { fam: string; id: string } | null) => void;
  /** The Dec 13 round (map.yaml's next): the line or the whole family, mergers popping up, precipitation type. */
  next?: boolean;
  /** "Include splits" switched (the save form follows). */
  onMode?: (mode: StatsMode) => void;
}

const SRC_SHAPES = "storm-shapes", SRC_LINES = "storm-lines", SRC_DOTS = "storm-dots", SRC_MARKS = "storm-marks";
export const STORM_FILL = "storm-fill";
const LAYER_IDS = ["storm-fill", "storm-fc-outline", "storm-line-casing", "storm-line", "storm-line-fc",
  "storm-outline-casing", "storm-outline", "storm-dot", "storm-join-ring", "storm-join", "storm-mark", "storm-mark-label"];
const MAX_CACHE = 200;
const STEP_MS = TRACK_STEP_MIN * 60e3;
// tracks.json is about 2.5 MB gzipped on a busy day, so it's read when a frame needs it and not much more:
const TRACKS_TAP_MS = 10 * 60e3;         // a tap reads it again if the copy is this far behind the frame
const TRACKS_KEEP_MS = 45 * 60e3;        // after that, a copy this far behind still serves: each storm file's
                                         // hour of track fills in the minutes since (draw)

const empty = (): FeatureCollection => ({ type: "FeatureCollection", features: [] });
const fc = (features: Feature[]): FeatureCollection => ({ type: "FeatureCollection", features });
const lineFeature = (a: Position, b: Position, props: Record<string, unknown>): Feature =>
  ({ type: "Feature", geometry: { type: "LineString", coordinates: [a, b] }, properties: props });
const pointFeature = (p: Position, props: Record<string, unknown>): Feature =>
  ({ type: "Feature", geometry: { type: "Point", coordinates: p }, properties: props });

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

/** A track's positions at every `step` of clock time between its ends (straight lines between), and its ends. */
export function resample(pts: Pt[], step: number): Pt[] {
  if (pts.length < 3) return pts;
  const out: Pt[] = [pts[0]];
  const last = pts[pts.length - 1][2];
  let i = 0;
  for (let t = Math.floor(pts[0][2] / step) * step + step; t < last; t += step) {
    while (i < pts.length - 2 && pts[i + 1][2] < t) i++;
    const a = pts[i], b = pts[i + 1], k = (t - a[2]) / (b[2] - a[2] || 1);
    out.push([a[0] + k * (b[0] - a[0]), a[1] + k * (b[1] - a[1]), t]);
  }
  out.push(pts[pts.length - 1]);
  return out;
}

/** The position at time t along a track (null outside it). */
function along(pts: Pt[], t: number): Pt | null {
  if (!pts.length || t < pts[0][2] || t > pts[pts.length - 1][2]) return null;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    if (t <= b[2]) {
      const k = (t - a[2]) / (b[2] - a[2] || 1);
      return [a[0] + k * (b[0] - a[0]), a[1] + k * (b[1] - a[1]), t];
    }
  }
  return pts[pts.length - 1];
}

/** An hour mark's label: "23 UTC", and at 00 UTC the day too. */
function hourLabel(t: number): string {
  const d = new Date(t), h = d.getUTCHours();
  if (h) return `${String(h).padStart(2, "0")} UTC`;
  return `00 UTC ${d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })}`;
}

const markFade = (t: number, T: number) => {
  const m = Math.abs(t - T) / 60e3, [a, b] = MARK_FADE_MIN;
  return Math.max(0, Math.min(1, (m - a) / (b - a)));
};

/** A box for the hour marks' labels (solid, or dashed on the forecast path) and the merge/split diamond. */
function images(map: maplibregl.Map) {
  const make = (w: number, h: number, draw: (g: CanvasRenderingContext2D) => void) => {
    const c = document.createElement("canvas");
    c.width = w; c.height = h;
    const g = c.getContext("2d")!;
    draw(g);
    return g.getImageData(0, 0, w, h);
  };
  const box = (dashed: boolean) => make(32, 24, (g) => {
    g.fillStyle = "rgba(243,236,222,0.95)";
    g.strokeStyle = OUTLINE;
    g.lineWidth = 2;
    if (dashed) g.setLineDash([4, 3]);
    g.beginPath();
    if (g.roundRect) g.roundRect(1.5, 1.5, 29, 21, 5); else g.rect(1.5, 1.5, 29, 21);
    g.fill();
    g.stroke();
  });
  const opts = { pixelRatio: 2, stretchX: [[8, 24]] as [number, number][], stretchY: [[8, 16]] as [number, number][],
    content: [6, 5, 26, 19] as [number, number, number, number] };
  if (!map.hasImage("storm-box")) map.addImage("storm-box", box(false), opts);
  if (!map.hasImage("storm-box-fc")) map.addImage("storm-box-fc", box(true), opts);
  const diamond = (stroke: string) => make(22, 22, (g) => {
    g.fillStyle = CASING;
    g.strokeStyle = stroke;
    g.lineWidth = 2.5;
    g.beginPath();
    g.moveTo(11, 2); g.lineTo(20, 11); g.lineTo(11, 20); g.lineTo(2, 11); g.closePath();
    g.fill();
    g.stroke();
  });
  if (!map.hasImage("storm-diamond")) map.addImage("storm-diamond", diamond(OUTLINE), { pixelRatio: 2 });
  // Dec 13: a merger red, a split blue, filled, with a paper rim and a hairline of ink around it
  const filled = (fill: string) => make(28, 28, (g) => {
    g.beginPath(); g.moveTo(14, 3.5); g.lineTo(24.5, 14); g.lineTo(14, 24.5); g.lineTo(3.5, 14); g.closePath();
    g.lineJoin = "round";
    g.strokeStyle = "rgba(46,36,29,0.5)";
    g.lineWidth = 6.2;
    g.stroke();
    g.strokeStyle = CASING;
    g.lineWidth = 4.4;
    g.stroke();
    g.fillStyle = fill;
    g.fill();
  });
  if (!map.hasImage("storm-merge")) map.addImage("storm-merge", filled(MERGE), { pixelRatio: 2 });
  if (!map.hasImage("storm-split")) map.addImage("storm-split", filled(SPLIT), { pixelRatio: 2 });
}

const curve = (stops: [number, number | string][], input: unknown) =>
  ["interpolate", ["linear"], input, ...stops.flat()] as unknown as maplibregl.ExpressionSpecification;
const colorByTime = curve(TIME_STOPS, ["get", "dt"]);
const fadeByTime = curve(OPACITY_STOPS, ["abs", ["get", "dt"]]);
const haloByTime = curve(HALO_STOPS, ["abs", ["get", "dt"]]);

export class StormLayer {
  private added = false;
  private visible = false;
  private files = new Map<string, Promise<FeatureCollection | null>>();
  private trailsDoc: TrackDoc | null = null;
  private trailsAt = 0;
  private trailsLoading: Promise<void> | null = null;
  private tracks: TrackDoc | null = null;
  private tracksAt = 0;
  private tracksLoading: Promise<void> | null = null;
  private decoded = new WeakMap<TrackDoc, Map<string, number[][]>>();
  private gen = 0;
  private tapped = false;                 // a storm was just tapped (its family's tracks read fresh)
  private seriesKey = "";
  private baseSeries: Series | null = null;
  private liveBase: Series | null = null;
  private series: Series | null = null;
  private panel: StormPanel;
  trails: TrailMode = TRAILS_DEFAULT;
  /**
   * The Dec 13 round: the numbers follow the tapped storm's own line ("line", the default), or add up
   * its whole family ("family": Include splits), remembered in this browser.
   */
  statsMode: StatsMode = "line";
  private readonly next: boolean;
  /**
   * What's drawn: the frame, how, and its storms (only the tapped family's, when one is tapped, with
   * `focus` the one whose numbers are in the panel: the tapped track, or the family's biggest storm;
   * since Dec 13 the storm on the tapped storm's line, and `values` the panel's numbers).
   */
  shown: { f: Frame; mode: StormMode; source: Source; storms: StormProps[]; members: Set<string> | null;
    focus: StormProps | null; main: string[]; values: Values | null } | null = null;
  /** The tapped storm: its family, and its track, which finds the family again once families merge. */
  selected: { fam: string; id: string } | null = null;

  constructor(private map: maplibregl.Map, private opts: StormOpts) {
    this.next = !!opts.next;
    if (this.next) {
      try { if (localStorage.getItem(STATS_MODE_KEY) === "family") this.statsMode = "family"; } catch { /* private mode */ }
    }
    this.panel = new StormPanel(opts.panel, () => this.select(null), this.next ? (m) => this.setStatsMode(m) : null);
  }

  /** Follow the tapped storm's line, or add up its whole family (Ian, Dec 13: "split stats"). */
  setStatsMode(mode: StatsMode) {
    if (mode === this.statsMode) return;
    this.statsMode = mode;
    try { localStorage.setItem(STATS_MODE_KEY, mode); } catch { /* private mode */ }
    this.seriesKey = "";
    if (this.shown) this.show(this.shown.f, this.shown.mode);
    this.opts.onMode?.(mode);
  }

  // -------------------------------------------------------------- map layers
  private ensureLayers() {
    if (this.added) return;
    const m = this.map;
    for (const s of [SRC_SHAPES, SRC_LINES, SRC_DOTS, SRC_MARKS]) m.addSource(s, { type: "geojson", data: empty() });
    images(m);
    // the storms over the radar and the borders, under the place names; the hour marks on top
    const before = m.getStyle().layers.find((l) => l.type === "symbol")?.id;
    const add = (spec: maplibregl.LayerSpecification, top = false) =>
      m.addLayer({ ...spec, layout: { ...(spec.layout ?? {}), visibility: "none" } } as maplibregl.LayerSpecification,
        top ? undefined : before);
    const young = ["==", ["get", "young"], true] as maplibregl.ExpressionSpecification;
    const role = ["coalesce", ["get", "role"], ""] as maplibregl.ExpressionSpecification;
    const op = ["coalesce", ["get", "op"], 1] as maplibregl.ExpressionSpecification;    // a track on its way out (Dec 13)
    // tappable storms (nothing drawn: a fill the eye can't see still answers a tap)
    add({ id: "storm-fill", type: "fill", source: SRC_SHAPES, filter: ["==", ["get", "kind"], "storm"],
      paint: { "fill-color": OUTLINE, "fill-opacity": 0.001 } });
    add({ id: "storm-fc-outline", type: "line", source: SRC_SHAPES, filter: ["==", ["get", "kind"], "fc"],
      paint: { "line-color": ["match", ["get", "lead"], 30, TIME_STOPS[4][1], TIME_STOPS[5][1]], "line-width": 1.3,
        "line-dasharray": [2.2, 1.6], "line-opacity": ["match", ["get", "lead"], 30, 0.85, 0.7] } });
    add({ id: "storm-line-casing", type: "line", source: SRC_LINES, layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": CASING, "line-width": ["match", role, "main", 5.4, "branch", 3.4, 4.4],
        "line-opacity": ["*", haloByTime, ["case", young, 0.5, 1], op] } });
    add({ id: "storm-line", type: "line", source: SRC_LINES, filter: ["!=", ["get", "fc"], true],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": colorByTime, "line-width": ["match", role, "main", 2.8, "branch", 1.4, 2.2],
        "line-opacity": ["*", fadeByTime, ["case", young, 0.4, ["==", role, "branch"], 0.8, 1], op] } });
    add({ id: "storm-line-fc", type: "line", source: SRC_LINES, filter: ["==", ["get", "fc"], true],
      paint: { "line-color": colorByTime, "line-width": ["match", role, "branch", 1.5, 2.2], "line-dasharray": [1.6, 1.4],
        "line-opacity": ["*", fadeByTime, ["match", role, "branch", 0.6, 1]] } });
    add({ id: "storm-outline-casing", type: "line", source: SRC_SHAPES, filter: ["==", ["get", "kind"], "storm"],
      paint: { "line-color": CASING, "line-width": ["case", young, 2.6, 3.6], "line-opacity": ["case", young, 0.45, 0.85] } });
    add({ id: "storm-outline", type: "line", source: SRC_SHAPES, filter: ["==", ["get", "kind"], "storm"],
      paint: { "line-color": ["case", ["==", ["get", "sel"], true], SELECTED, OUTLINE],
        "line-width": ["case", ["==", ["get", "sel"], true], 2.6, young, 1, 1.6], "line-opacity": ["case", young, 0.45, 1] } });
    add({ id: "storm-dot", type: "circle", source: SRC_DOTS,
      paint: { "circle-radius": ["case", young, 2.2, 3.2], "circle-color": TIME_STOPS[3][1], "circle-stroke-color": CASING,
        "circle-stroke-width": 1.2, "circle-opacity": ["case", young, 0.45, 1], "circle-stroke-opacity": ["case", young, 0.45, 1] } });
    // a merger or split: a diamond. The Dec 13 round: a merger red and a split blue, larger with a ring
    // just after it happens (no name: Ian, on a big family, it hid too much), fading out off the line
    const pop = ["coalesce", ["get", "pop"], 0] as maplibregl.ExpressionSpecification;
    const merge = ["==", ["get", "merge"], true] as maplibregl.ExpressionSpecification;
    const fade = ["coalesce", ["get", "fade"], 1] as maplibregl.ExpressionSpecification;
    add({ id: "storm-join-ring", type: "circle", source: SRC_MARKS, filter: ["all", ["==", ["get", "kind"], "join"], [">", pop, 0]],
      paint: { "circle-radius": ["interpolate", ["linear"], pop, 0, 22, 1, 7], "circle-color": "rgba(0,0,0,0)",
        "circle-stroke-color": ["case", merge, MERGE, SPLIT], "circle-stroke-width": 2, "circle-stroke-opacity": ["*", 0.9, pop] } }, true);
    add({ id: "storm-join", type: "symbol", source: SRC_MARKS, filter: ["==", ["get", "kind"], "join"],
      layout: { "icon-image": ["case", merge, "storm-merge", ["==", ["get", "merge"], false], "storm-split", "storm-diamond"],
        "icon-size": ["interpolate", ["linear"], pop, 0, 1, 1, 1.6], "icon-allow-overlap": true, "icon-ignore-placement": true,
        "symbol-sort-key": ["+", pop, fade] },
      paint: { "icon-opacity": fade } }, true);
    add({ id: "storm-mark", type: "circle", source: SRC_MARKS, filter: ["==", ["get", "kind"], "hour"],
      paint: { "circle-radius": 4, "circle-color": CASING, "circle-stroke-color": colorByTime, "circle-stroke-width": 2.2,
        "circle-opacity": ["get", "fade"], "circle-stroke-opacity": ["get", "fade"] } }, true);
    // a label fading out under the storm gives way to the others (it would still block them)
    add({ id: "storm-mark-label", type: "symbol", source: SRC_MARKS, filter: ["all", ["==", ["get", "kind"], "hour"], [">", ["get", "fade"], 0.35]],
      layout: { "text-field": ["get", "label"], "text-font": ["literal", [FONT.medium]], "text-size": 11,
        "text-anchor": "bottom", "text-offset": [0, -0.85], "symbol-sort-key": ["get", "rank"],
        "icon-image": ["case", ["==", ["get", "fc"], true], "storm-box-fc", "storm-box"],
        "icon-text-fit": "both", "icon-text-fit-padding": [1, 4, 0, 4] },
      paint: { "text-color": OUTLINE, "text-opacity": ["get", "fade"], "icon-opacity": ["get", "fade"] } }, true);
    const canvas = m.getCanvas();
    m.on("mouseenter", STORM_FILL, () => { canvas.style.cursor = "pointer"; });
    m.on("mouseleave", STORM_FILL, () => { canvas.style.cursor = ""; });
    this.added = true;
  }

  setVisible(on: boolean) {
    this.visible = on;
    if (on) this.ensureLayers();
    if (!this.added) return;
    for (const id of LAYER_IDS) this.map.setLayoutProperty(id, "visibility", on ? "visible" : "none");
    if (!on && this.selected) this.select(null, false);
  }

  setTrails(mode: TrailMode) {
    this.trails = mode;
    if (this.shown) this.show(this.shown.f, this.shown.mode);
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
    const url = this.opts.urls.trails();
    if (!url) return Promise.resolve();
    if (this.trailsDoc && Date.parse(this.trailsDoc.time) >= need - 30e3) return Promise.resolve();
    if (this.trailsLoading) return this.trailsLoading;
    if (Date.now() - this.trailsAt < 20e3) return Promise.resolve();   // asked lately: the next scan will
    this.trailsAt = Date.now();
    this.trailsLoading = fetch(url, { cache: "no-cache" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (d?.tracks) this.trailsDoc = d; })
      .catch((e) => console.warn("trails.json", e))
      .finally(() => { this.trailsLoading = null; });
    return this.trailsLoading;
  }

  /** tracks.json: read when needed, then at most every 45 min. */
  private loadTracks(force = false, quiet = false): Promise<void> {
    const url = this.opts.urls.tracks();
    if (!url || (this.tracks && !force && Date.now() - this.tracksAt < TRACKS_KEEP_MS)) return Promise.resolve();
    if (this.tracksLoading) return this.tracksLoading;
    if (force && Date.now() - this.tracksAt < 20e3) return Promise.resolve();
    this.tracksAt = Date.now();
    if (!quiet) this.opts.onLoading?.("Loading whole tracks…");
    this.tracksLoading = fetch(url, { cache: "no-cache" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (d?.tracks) this.tracks = d; })
      .catch((e) => console.warn("tracks.json", e))
      .finally(() => { this.tracksLoading = null; if (!quiet) this.opts.onLoading?.(null); });
    return this.tracksLoading;
  }

  /** A file's track as rows [lon, lat, time (ms), ...its numbers]: t, x and y are running sums. */
  private rows(doc: TrackDoc, gid: string): number[][] {
    let cache = this.decoded.get(doc);
    if (!cache) this.decoded.set(doc, (cache = new Map()));
    let out = cache.get(gid);
    if (!out) {
      const T0 = Date.parse(doc.time);
      let t = 0, x = 0, y = 0;
      out = (doc.tracks[gid]?.pts ?? []).map((r) => {
        t += r[0]; x += r[1]; y += r[2];
        return [x / 1000, y / 1000, T0 + t * 1000, ...r.slice(3)];
      });
      cache.set(gid, out);
    }
    return out;
  }

  private pts(doc: TrackDoc, gid: string): Pt[] {
    return this.rows(doc, gid) as unknown as Pt[];
  }

  /** A number's place in a file's rows ([lon, lat, time, ...]), or -1. */
  private col(doc: TrackDoc, name: string): number {
    const i = doc.fields.indexOf(name);
    return i < 3 ? -1 : i;
  }

  /** At a merger the main parent is the largest at its end; at a split the main child the largest at its start. */
  private mainOf(doc: TrackDoc, ids: string[] | undefined, end: "first" | "last"): string | null {
    const have = (ids ?? []).filter((q) => doc.tracks[q]);
    if (!have.length) return null;
    const A = this.col(doc, "area_km2");
    const size = (q: string) => {
      const r = this.rows(doc, q), row = end === "last" ? r[r.length - 1] : r[0];
      return A >= 0 && row && row[A] != null ? row[A] : r.length;
    };
    return have.reduce((a, b) => (size(b) > size(a) ? b : a));
  }

  /** A track's main line: back through its largest parents, on through its largest children. */
  private mainLine(doc: TrackDoc, gid: string, forward = true): string[] {
    if (!doc.tracks[gid]) return [];
    const seen = new Set([gid]), back: string[] = [], on: string[] = [];
    for (let q = this.mainOf(doc, doc.tracks[gid].p, "last"); q && !seen.has(q); q = this.mainOf(doc, doc.tracks[q].p, "last")) {
      back.unshift(q); seen.add(q);
    }
    if (forward) {
      for (let q = this.mainOf(doc, doc.tracks[gid].c, "first"); q && !seen.has(q); q = this.mainOf(doc, doc.tracks[q].c, "first")) {
        on.push(q); seen.add(q);
      }
    }
    return [...back, gid, ...on];
  }

  /** The tapped family's tracks in a file: by the file's own family of the tapped track (families merge). */
  private members(doc: TrackDoc | null, storms: StormProps[]): Set<string> {
    const sel = this.selected!;
    const fams = new Set([sel.fam]);
    if (doc?.tracks[sel.id]) fams.add(doc.tracks[sel.id].f ?? sel.id);
    const out = new Set<string>();
    if (doc) for (const [g, e] of Object.entries(doc.tracks)) if (fams.has(e.f ?? g)) out.add(g);
    for (const s of storms) if (fams.has(s.family) || s.id === sel.id) out.add(s.id);
    return out;
  }

  /** When the tapped family was first and last seen (the time bar runs over it), and whether it's still going. */
  lifeSpan(): { start: number; end: number; alive: boolean } | null {
    const doc = this.tracks, members = this.shown?.members;
    if (!doc || !members || !this.selected) return null;
    let start = Infinity, end = -Infinity;
    for (const g of members) {
      const r = this.rows(doc, g);
      if (!r.length) continue;
      start = Math.min(start, r[0][2]);
      end = Math.max(end, r[r.length - 1][2]);
    }
    if (!Number.isFinite(start)) return null;
    return { start, end, alive: end >= Date.parse(doc.time) - 3 * 60e3 };
  }

  // -------------------------------------------------------------- drawing a frame
  private covers = (d: TrackDoc | null, t: number) => !!d && Date.parse(d.time) >= t - 30e3;
  /** A copy a few scans behind still serves: each storm file's hour of track fills in the minutes since. */
  private recent = (d: TrackDoc | null, t: number, behind: number) => !!d && Date.parse(d.time) >= t - behind;

  /** Draw the storms of frame `f`. Resolves once its data is on the map. */
  async show(f: Frame, mode: StormMode): Promise<void> {
    const gen = ++this.gen;
    const gj = await this.file(f);
    if (gen !== this.gen) return;
    if (!gj) {
      // a storm file that won't load (gone at 48 hr, or the network): while playing, the scan on screen
      // holds (Ian, Dec 13: hold, don't blank); stopped there, it shows there's nothing
      if (mode === "play" && this.shown) return;
      this.setData(empty(), empty(), empty(), empty());
      this.shown = { f, mode, source: "none", storms: [], members: null, focus: null, main: [], values: null };
      this.renderPanel();
      return;
    }
    if (this.selected) {
      // the tapped family: its tracks from tracks.json, read again on a tap if this copy is over 10 min
      // behind the frame; following the newest scan, a copy up to 45 min behind serves; an older scan
      // needs one that covers it
      const behind = this.tapped ? TRACKS_TAP_MS : mode === "latest" ? TRACKS_KEEP_MS : 30e3;
      this.tapped = false;
      if (!this.recent(this.tracks, f.t, behind) && this.opts.urls.tracks()) {
        const usable = this.recent(this.tracks, f.t, TRACKS_KEEP_MS);    // drawn meanwhile, if there's one
        this.draw(gj, f, mode, usable ? this.tracks : null, usable ? "tracks" : "hour");
        await this.loadTracks(true, usable);
        if (gen !== this.gen) return;
      }
      const doc = this.recent(this.tracks, f.t, TRACKS_KEEP_MS) ? this.tracks : null;
      this.draw(gj, f, mode, doc, doc ? "tracks" : "hour");
      return;
    }
    let doc: TrackDoc | null = null;
    let source: Source = this.trails === "off" ? "none" : "hour";
    if (this.trails === "whole" && mode === "latest") {
      await this.loadTrails(f.t);
      if (gen !== this.gen) return;
      if (this.recent(this.trailsDoc, f.t, 5 * 60e3) && Date.parse(this.trailsDoc!.time) <= f.t + 30e3) { doc = this.trailsDoc; source = "trails"; }
      else if (this.recent(this.tracks, f.t, 5 * 60e3)) { doc = this.tracks; source = "tracks"; }    // already here: use it
    } else if (this.trails === "whole" && mode === "still") {
      // an older scan: whole tracks from tracks.json, read once it's needed (the hour of track meanwhile)
      if (!this.covers(this.tracks, f.t) && this.opts.urls.tracks()) {
        this.draw(gj, f, mode, null, "hour");
        await this.loadTracks(true);
        if (gen !== this.gen) return;
      }
      if (this.covers(this.tracks, f.t)) { doc = this.tracks; source = "tracks"; }
    }
    this.draw(gj, f, mode, doc, source);
  }

  private draw(gj: FeatureCollection, f: Frame, mode: StormMode, doc: TrackDoc | null, source: Source) {
    const T = f.t, still = mode !== "play";
    const all: StormProps[] = gj.features.map((ft) => ft.properties as unknown as StormProps).filter((p) => p.kind === "storm");
    const members = this.selected ? this.members(doc, all) : null;
    const storms = members ? all.filter((s) => members.has(s.id)) : all;
    let focus = members
      ? storms.find((s) => s.id === this.selected!.id) ?? [...storms].sort((a, b) => (b.area_km2 ?? 0) - (a.area_km2 ?? 0))[0] ?? null
      : null;
    // the tapped family's main line: through the tapped track if the file has it, else its biggest storm now
    const anchor = members && doc ? (doc.tracks[this.selected!.id] ? this.selected!.id : focus && doc.tracks[focus.id] ? focus.id : null) : null;
    const main = anchor ? this.mainLine(doc!, anchor) : [];
    const mainSet = new Set(main);
    // Dec 13: the numbers are the tapped storm's own line's (not the family's biggest storm, which jumped
    // between branches): the storm on its main line now, if any
    if (this.next && members) focus = this.lineFocus(doc, main, storms, T);
    const shapes: Feature[] = [], lines: Feature[] = [], dots: Feature[] = [], marks: Feature[] = [];
    const forecasts = new Map<string, Map<number, Position[]>>();
    const hourTracks = new Map<string, Pt[]>();          // each storm's hour of track from its file
    for (const ft of gj.features) {
      const p = ft.properties as Record<string, unknown>;
      if (p.kind === "forecast" && ft.geometry.type === "Polygon") {
        const id = String(p.id);
        if (!forecasts.has(id)) forecasts.set(id, new Map());
        forecasts.get(id)!.set(Number(p.lead_min), (ft.geometry as { coordinates: Position[][] }).coordinates[0]);
      } else if (p.kind === "track" && ft.geometry.type === "LineString") {
        const cs = (ft.geometry as { coordinates: Position[] }).coordinates;
        const dts = (p.dt_s as number[]) ?? [];
        hourTracks.set(String(p.id), cs.map((c, i) => [c[0], c[1], T + (dts[i] ?? 0) * 1000] as Pt));
      }
    }
    const youngFam = new Set<string>();
    const shown = new Set(storms.map((s) => s.id));
    const fcPaths = new Map<string, Pt[]>();             // now, +30 and +60 min centroids
    for (const ft of gj.features) {
      const p = ft.properties as unknown as StormProps;
      if (p.kind !== "storm" || !shown.has(p.id)) continue;
      const young = (p.family_age_min ?? 0) < YOUNG_MIN;
      if (young) youngFam.add(p.family);
      // red: the storm the numbers are for (Dec 13, second look: in the whole family's view too, its
      // other storms plain, since Ian found 20 red outlines too much; they're the only storms drawn)
      const sel = focus?.id === p.id;
      shapes.push({ type: "Feature", geometry: ft.geometry as Geometry,
        properties: { kind: "storm", id: p.id, fam: p.family, young, sel } });
      dots.push(pointFeature([p.lon, p.lat], { fam: p.family, young }));
      // ahead: the forecast (D40, D41), for families seen 10 min or more (G3): a dashed line for every
      // storm, and its outlines only for a tapped family (Ian, Dec 9); since Dec 13's second look, only
      // for the storm its numbers are for
      const fcs = forecasts.get(p.id);
      if (!young && fcs) {
        let prev: Position = [p.lon, p.lat], prevLead = 0;
        const path: Pt[] = [[p.lon, p.lat, T]];
        for (const lead of [...fcs.keys()].sort((a, b) => a - b)) {
          if (lead > AHEAD_MIN) break;
          const ring = fcs.get(lead)!;
          if (members && (!this.next || p.id === focus?.id)) {
            shapes.push({ type: "Feature", geometry: { type: "Polygon", coordinates: [ring] }, properties: { kind: "fc", id: p.id, fam: p.family, lead } });
          }
          const c = centroid(ring);
          // Dec 13, second look: in a tapped family, the other storms' forecasts lighter
          lines.push(lineFeature(prev, c, { dt: (prevLead + lead) / 2, fam: p.family, young: false, fc: true,
            ...(this.next && members && p.id !== focus?.id ? { role: "branch" } : {}) }));
          path.push([c[0], c[1], T + lead * 60e3]);
          prev = c; prevLead = lead;
        }
        fcPaths.set(p.id, path);
      }
    }
    const segs = (pts: Pt[], fam: string, role: Role = undefined, op = 1) => {
      for (let i = 1; i < pts.length; i++) {
        const dt = ((pts[i - 1][2] + pts[i][2]) / 2 - T) / 60e3;
        lines.push(lineFeature([pts[i - 1][0], pts[i - 1][1]], [pts[i][0], pts[i][1]],
          { dt, fam, young: youngFam.has(fam), fc: false, role, ...(op < 1 ? { op } : {}) }));
      }
    };
    const simple = (pts: Pt[]) => (still ? resample(pts, STEP_MS) : pts);
    if (members && doc && this.next) {
      // ---------------------------------------------------------------- a tapped family, the Dec 13 round
      this.drawFamily(doc, members, main, storms, focus, T, mode, hourTracks, fcPaths, segs, simple, marks);
    } else if (members) {
      // ---------------------------------------------------------------- a tapped family, whole
      if (doc) {
        const entries = doc.tracks;
        const famOf = (g: string) => entries[g]?.f ?? g;
        const docT = Date.parse(doc.time);
        for (const g of members) {
          if (!entries[g]) continue;
          let own = this.pts(doc, g);
          // a copy a few scans behind the frame: the minutes since, from the storm's hour of track
          const tail = docT < T - 30e3 ? (hourTracks.get(g) ?? []).filter((q) => q[2] > docT + 1e3) : [];
          if (tail.length) own = [...own, ...tail];
          const role: Role = mainSet.has(g) ? "main" : "branch";
          segs(simple(own), famOf(g), role);
          let joined = false;
          for (const q of entries[g].p ?? []) {      // joined to its parents' last points: a merger or split
            const pp = entries[q] ? this.pts(doc, q) : [];
            if (!pp.length || !own.length) continue;
            const onMain = role === "main" && mainSet.has(q) && main.indexOf(q) === main.indexOf(g) - 1;
            segs([pp[pp.length - 1], own[0]], famOf(g), onMain ? "main" : "branch");
            joined = true;
          }
          if (joined) marks.push(pointFeature([own[0][0], own[0][1]], { kind: "join", dt: (own[0][2] - T) / 60e3 }));
        }
        // tracks new since the copy was written: their hour of track
        for (const s of storms) if (!entries[s.id] && hourTracks.has(s.id)) segs(simple(hourTracks.get(s.id)!), s.family, s.id === focus?.id ? "main" : "branch");
        // the hour marks along the main line, and at the newest scan the next whole hour on the forecast path
        const line: Pt[] = main.flatMap((g) => this.pts(doc, g));
        const focusTail = focus && docT < T - 30e3 ? (hourTracks.get(focus.id) ?? []).filter((q) => q[2] > docT + 1e3) : [];
        if (focusTail.length && main[main.length - 1] === focus?.id) line.push(...focusTail);
        if (line.length > 1) {
          for (let h = Math.ceil(line[0][2] / 3600e3) * 3600e3; h <= line[line.length - 1][2]; h += 3600e3) {
            const q = along(line, h);
            if (q) marks.push(this.mark(q, T, false));
          }
        }
        const path = mode === "latest" && focus ? fcPaths.get(focus.id) : undefined;
        if (path && path.length > 1) {
          for (let h = Math.floor(T / 3600e3) * 3600e3 + 3600e3; h <= path[path.length - 1][2]; h += 3600e3) {
            const q = along(path, h);
            if (q) marks.push(this.mark(q, T, true));
          }
        }
        this.updateSeries(doc, main, members, focus && (!doc.tracks[focus.id] || main[main.length - 1] === focus.id) ? focus : null, T);
      } else {
        // no tracks file yet: each storm's hour of track
        for (const s of storms) if (hourTracks.has(s.id)) segs(simple(hourTracks.get(s.id)!), s.family, s.id === focus?.id ? "main" : "branch");
      }
    } else if (doc && source !== "none") {
      // ---------------------------------------------------------------- every storm, its whole track behind
      const entries = doc.tracks;
      const famOf = (g: string) => entries[g]?.f ?? g;
      const docT = Date.parse(doc.time);
      const drawn = new Set<string>();
      for (const s of storms) {
        const line = this.mainLine(doc, s.id, false);
        const tail = docT < T - 30e3 ? (hourTracks.get(s.id) ?? []).filter((q) => q[2] > docT + 1e3) : [];
        if (!line.length) {                             // new since the copy: its hour of track
          if (hourTracks.has(s.id)) segs(simple(hourTracks.get(s.id)!), s.family);
          continue;
        }
        let prev: Pt[] | null = null;
        for (const g of line) {
          let own = this.pts(doc, g).filter((q) => q[2] <= T + 1e3);
          if (g === s.id && tail.length) own = [...own, ...tail];
          if (!drawn.has(g)) {
            drawn.add(g);
            segs(simple(own), famOf(g));
            if (prev?.length && own.length) segs([prev[prev.length - 1], own[0]], famOf(g));
          }
          prev = own;
        }
      }
      // ahead, scrolled back in time: what each storm did over the next hour (solid), through its largest children
      if (mode !== "latest") {
        for (const s of storms) {
          if (!entries[s.id]) continue;
          const line = this.mainLine(doc, s.id).slice(this.mainLine(doc, s.id, false).length - 1);
          const pts = line.flatMap((g) => this.pts(doc, g)).filter((q) => q[2] >= T - 1e3 && q[2] <= T + AHEAD_MIN * 60e3 + 1e3);
          if (pts.length > 1) segs(simple(pts), s.family);
        }
      }
    } else if (source !== "none") {
      // ---------------------------------------------------------------- every storm, its last hour (its file's)
      for (const s of storms) {
        const pts = hourTracks.get(s.id);
        if (pts && pts.length > 1) segs(simple(pts), s.family);
      }
    }
    // older first, so the newest parts draw on top
    lines.sort((a, b) => Math.abs((b.properties as { dt: number }).dt) - Math.abs((a.properties as { dt: number }).dt));
    this.setData(fc(shapes), fc(lines), fc(dots), fc(marks));
    let values: Values | null = null;
    if (members && this.next) {
      // the storm file's numbers now (a storm, or the family added up), with any it lacks from the
      // series at this scan (storm files from before Dec 13 have no precipitation type; the tracks file
      // may, once backfilled)
      const now = this.statsMode === "family" ? (storms.length ? addUp(storms.map(propsValues)) : null) : focus ? propsValues(focus) : null;
      values = fillFrom(now, seriesAt(this.series, T));
      if (values && this.statsMode === "family") values.n = storms.length;
    } else if (members && focus) values = propsValues(focus);
    this.shown = { f, mode, source, storms, members, focus, main, values };
    this.renderPanel();
  }

  /**
   * A tapped family in the Dec 13 round (map.yaml's next). Ian, on a 13.5 hr family: busier than
   * before, not clearer. So each view draws what its numbers count, and nothing more than an hour
   * ahead (the legend's +1 hr):
   * - its own line: the main line bold, its whole past; and only the tracks that merged into it or
   *   split off it, each one's hour before a merger or after a split, shown for the hour after it
   *   happens and fading over that hour's last 15 min (JOIN_KEEP_MIN);
   * - the whole family (Include splits): the main line the same, and every other track of the family
   *   over the last 3 hr (the legend's −3 hr).
   * Mergers red and splits blue, popping up as they happen. On the line they stay; off it (the whole
   * family) they go after an hour, as those tracks do.
   */
  private drawFamily(doc: TrackDoc, members: Set<string>, main: string[], storms: StormProps[], focus: StormProps | null, T: number,
    mode: StormMode, hourTracks: Map<string, Pt[]>, fcPaths: Map<string, Pt[]>,
    segs: (pts: Pt[], fam: string, role?: Role, op?: number) => void, simple: (pts: Pt[]) => Pt[], marks: Feature[]) {
    const entries = doc.tracks;
    const famOf = (g: string) => entries[g]?.f ?? g;
    const docT = Date.parse(doc.time);
    const family = this.statsMode === "family";
    const ahead = T + AHEAD_MIN * 60e3 + 1e3;
    const since = family ? T - PAST_MIN * 60e3 - 1e3 : -Infinity;
    const keep = JOIN_KEEP_MIN * 60e3;
    /** A track's points; past the tracks file's end, the minutes since from its storm's hour of track. */
    const own = (g: string): Pt[] => {
      const pts = this.pts(doc, g);
      const tail = docT < T - 30e3 ? (hourTracks.get(g) ?? []).filter((q) => q[2] > docT + 1e3) : [];
      return tail.length ? [...pts, ...tail] : pts;
    };
    const within = (pts: Pt[], a: number, b: number) => pts.filter((q) => q[2] >= a && q[2] <= b);
    const inDoc = (ids: string[] | undefined) => (ids ?? []).filter((q) => entries[q] && this.pts(doc, q).length);
    /** What's left of a merger or split off the line (and of its tracks): fading over its hour's last 15 min. */
    const left = (te: number) => Math.max(0, Math.min(1, (te + keep - T) / (15 * 60e3)));

    // the main line: its whole past, and an hour ahead
    for (let i = 0; i < main.length; i++) {
      const pts = own(main[i]);
      if (!pts.length) continue;
      if (i > 0) {
        const pp = this.pts(doc, main[i - 1]);
        if (pp.length && pts[0][2] <= ahead) segs([pp[pp.length - 1], pts[0]], famOf(main[i]), "main");
      }
      segs(simple(within(pts, -Infinity, ahead)), famOf(main[i]), "main");
    }

    // the mergers and splits that have happened: where (a merger where its storms met, a split where its
    // storm divided: its children's marks are one), when, and whether on the line
    interface Ev { at: Pt; te: number; merge: boolean; line: boolean }
    const events = new Map<string, Ev>();
    const event = (g: string, ps: string[], line: boolean) => {
      const pts = own(g);
      if (!pts.length || !ps.length || pts[0][2] > T + 1e3) return;
      const merge = ps.length > 1;
      const pp = this.pts(doc, ps[0]);
      const at = merge ? pts[0] : pp[pp.length - 1];
      const key = `${merge ? "m" : "s"}${Math.round(pts[0][2] / 1000)}|${at[0].toFixed(3)}|${at[1].toFixed(3)}`;
      const e = events.get(key);
      if (e) e.line ||= line;
      else events.set(key, { at, te: pts[0][2], merge, line });
    };

    if (!family) {
      // its own line's mergers and splits, and for an hour the tracks that came in or went off at each
      for (let i = 1; i < main.length; i++) {
        const g = main[i], ps = inDoc(entries[g]?.p), pts = own(g);
        if (!pts.length || !ps.length) continue;
        const te = pts[0][2];
        event(g, ps, true);
        if (te > T + 1e3 || T - te > keep) continue;
        const op = left(te);
        for (const q of ps) {                                   // merged in: its hour before
          if (q === main[i - 1]) continue;
          const qq = this.pts(doc, q);
          segs(simple(within(qq, te - keep, te)), famOf(q), "branch", op);
          segs([qq[qq.length - 1], pts[0]], famOf(g), "branch", op);
        }
        const pp = this.pts(doc, main[i - 1]);
        for (const c of inDoc(entries[main[i - 1]]?.c)) {      // split off: its hour after
          const cc = c === g ? [] : own(c);
          if (!cc.length || !pp.length || cc[0][2] > ahead) continue;
          segs([pp[pp.length - 1], cc[0]], famOf(c), "branch", op);
          segs(simple(within(cc, te - 1e3, Math.min(te + keep, ahead))), famOf(c), "branch", op);
        }
      }
      // past the tracks file's end, the line's storm new since then: its hour of track
      if (focus && !entries[focus.id] && hourTracks.has(focus.id)) segs(simple(hourTracks.get(focus.id)!), focus.family, "main");
    } else {
      // the whole family: every other track over the last 3 hr, and all its mergers and splits
      for (const g of members) {
        if (!entries[g]) continue;
        const pts = own(g), ps = inDoc(entries[g].p), i = main.indexOf(g);
        event(g, ps, i > 0 && ps.includes(main[i - 1]));
        if (!pts.length) continue;
        if (pts[0][2] >= since && pts[0][2] <= ahead) {
          for (const q of ps) {
            if (i > 0 && q === main[i - 1]) continue;           // the line's own, drawn above
            const qq = this.pts(doc, q);
            segs([qq[qq.length - 1], pts[0]], famOf(g), "branch");
          }
        }
        if (i < 0) segs(simple(within(pts, since, ahead)), famOf(g), "branch");
      }
      // tracks new since the tracks file was written: their hour of track
      for (const s of storms) {
        if (!entries[s.id] && hourTracks.has(s.id)) segs(simple(hourTracks.get(s.id)!), s.family, s.id === focus?.id ? "main" : "branch");
      }
    }
    for (const e of events.values()) {
      const age = (T - e.te) / 60e3;
      const fade = e.line ? 1 : left(e.te);
      if (fade <= 0) continue;
      marks.push(pointFeature([e.at[0], e.at[1]], { kind: "join", dt: -age, merge: e.merge, fade,
        pop: age >= -0.1 && age < POP_MIN ? 1 - Math.max(0, age) / POP_MIN : 0 }));
    }

    // the hour marks along the main line to an hour ahead, and at the newest scan the next whole hour on
    // the forecast path
    const line: Pt[] = main.flatMap((g) => this.pts(doc, g));
    const focusTail = focus && docT < T - 30e3 ? (hourTracks.get(focus.id) ?? []).filter((q) => q[2] > docT + 1e3) : [];
    if (focusTail.length && main[main.length - 1] === focus?.id) line.push(...focusTail);
    if (line.length > 1) {
      for (let h = Math.ceil(line[0][2] / 3600e3) * 3600e3; h <= Math.min(line[line.length - 1][2], ahead); h += 3600e3) {
        const q = along(line, h);
        if (q) marks.push(this.mark(q, T, false));
      }
    }
    const path = mode === "latest" && focus ? fcPaths.get(focus.id) : undefined;
    if (path && path.length > 1) {
      for (let h = Math.floor(T / 3600e3) * 3600e3 + 3600e3; h <= path[path.length - 1][2]; h += 3600e3) {
        const q = along(path, h);
        if (q) marks.push(this.mark(q, T, true));
      }
    }
    if (family) this.updateFamilySeries(doc, members, main, storms, T);
    else this.updateSeries(doc, main, members, focus && (!doc.tracks[focus.id] || main[main.length - 1] === focus.id) ? focus : null, T);
  }

  /**
   * The storm on the tapped storm's main line in this scan: the line's own track, or the tapped track;
   * past the tracks file's end (a copy a few scans behind), a storm new since then that carries on from
   * the line's last position (within 25 km). Null when the line has no storm now.
   */
  private lineFocus(doc: TrackDoc | null, main: string[], storms: StormProps[], T: number): StormProps | null {
    const set = new Set(main);
    const on = storms.find((s) => set.has(s.id)) ?? storms.find((s) => s.id === this.selected?.id);
    if (on || !doc || !main.length) return on ?? null;
    const last = this.pts(doc, main[main.length - 1]);
    const end = last[last.length - 1];
    if (!end || T <= end[2] + 30e3 || T - end[2] > 20 * 60e3) return null;
    let best: StormProps | null = null, gap = 25;
    for (const s of storms) {
      if (doc.tracks[s.id]) continue;                  // a branch the file already has isn't the line
      const d = km([s.lon, s.lat], end);
      if (d < gap) { gap = d; best = s; }
    }
    return best;
  }

  /** An hour mark: labels that are fully shown come first where they'd overlap, then the nearest in time. */
  private mark(q: Pt, T: number, forecast: boolean): Feature {
    const fade = markFade(q[2], T);
    return pointFeature([q[0], q[1]], { kind: "hour", dt: (q[2] - T) / 60e3, fade, label: hourLabel(q[2]), fc: forecast,
      rank: Math.round((1 - fade) * 1000 + Math.abs(q[2] - T) / 60e3) });
  }

  private setData(shapes: FeatureCollection, lines: FeatureCollection, dots: FeatureCollection, marks: FeatureCollection) {
    this.ensureLayers();
    (this.map.getSource(SRC_SHAPES) as maplibregl.GeoJSONSource).setData(shapes);
    (this.map.getSource(SRC_LINES) as maplibregl.GeoJSONSource).setData(lines);
    (this.map.getSource(SRC_DOTS) as maplibregl.GeoJSONSource).setData(dots);
    (this.map.getSource(SRC_MARKS) as maplibregl.GeoJSONSource).setData(marks);
  }

  // -------------------------------------------------------------- the time series (stormpanel.ts)
  /**
   * The numbers along the main line, scan by scan: every number the panel shows (Ian, Dec 9), with
   * the speed worked out from the track (over about 10 min, within each track), and the times its
   * family merged or split.
   */
  private updateSeries(doc: TrackDoc, main: string[], members: Set<string>, live: StormProps | null, T: number) {
    const key = `${doc.time}|${main.join(",")}|${this.selected?.fam}|line`;
    if (key !== this.seriesKey) {
      this.seriesKey = key;
      this.baseSeries = this.buildSeries(doc, main, members);
    }
    // a copy behind the frame: the scan on screen ends the main line's series (its storm file's numbers)
    this.extend(live ? propsValues(live) : null, T);
  }

  /** "Include splits" (Dec 13): the whole family added up at every scan, and the scan on screen past the file's end. */
  private updateFamilySeries(doc: TrackDoc, members: Set<string>, main: string[], now: StormProps[], T: number) {
    const key = `${doc.time}|${[...members].sort().join(",")}|${main.join(",")}|${this.selected?.fam}|family`;
    if (key !== this.seriesKey) {
      this.seriesKey = key;
      this.baseSeries = this.buildFamilySeries(doc, members, main);
    }
    this.extend(now.length ? { ...addUp(now.map(propsValues)), n: now.length } : null, T);
  }

  /** The base series, with the scan on screen added at its end when it's newer than the tracks file. */
  private extend(val: Values | null, T: number) {
    const base = this.baseSeries!;
    const last = base.t.length ? base.t[base.t.length - 1] : -Infinity;
    if (!val || T <= last + 30e3) { this.series = base; return; }
    if (this.series && this.series !== base && this.series.t[this.series.t.length - 1] === T && this.liveBase === base) return;
    const v: Record<string, (number | null)[]> = {};
    for (const k of Object.keys(base.v)) v[k] = [...base.v[k], val[k] ?? null];
    this.series = { t: [...base.t, T], v, joins: base.joins, ...(base.events ? { events: base.events } : {}) };
    this.liveBase = base;
  }

  /** The mergers and splits along the main line (Dec 13: red and blue on the charts): when, and which. */
  private lineEvents(doc: TrackDoc, main: string[]): { t: number; merge: boolean }[] {
    const out: { t: number; merge: boolean }[] = [];
    for (let i = 1; i < main.length; i++) {
      const ps = (doc.tracks[main[i]]?.p ?? []).filter((q) => doc.tracks[q]);
      const r = this.rows(doc, main[i]);
      if (ps.length && r.length) out.push({ t: r[0][2], merge: ps.length > 1 });
    }
    return out;
  }

  /** A file's columns by the panel's keys (stormstats.ts), -1 where the file hasn't one. */
  private cols(doc: TrackDoc): Record<string, number> {
    const c = (n: string) => this.col(doc, n);
    const cols: Record<string, number> = { area: c("area_km2"), core: c("core_area_km2"), zh: c("max_zh_dbz"), cv: c("mean_cv"),
      cvx: c("max_cv"), pr: c("mean_pr_mmh"), prx: c("max_pr_mmh"), fc: c("frac_convective"), fm: c("frac_mixed"), top: c("max_top18_km") };
    for (const k of PT_KEYS) cols[k] = c(k);
    return cols;
  }

  /** The speed (km/hr) and heading over about 10 min around row i, within its track (a merger's jump isn't motion). */
  private velocity(r: number[][], i: number): { speed: number | null; dir: number | null } {
    let a = i, b = i;
    while (a > 0 && r[i][2] - r[a - 1][2] <= 5 * 60e3) a--;
    while (b < r.length - 1 && r[b + 1][2] - r[i][2] <= 5 * 60e3) b++;
    const hrs = (r[b][2] - r[a][2]) / 3600e3;
    if (!(b > a && hrs > 0)) return { speed: null, dir: null };
    const rad = Math.PI / 180;
    const east = (r[b][0] - r[a][0]) * Math.cos(((r[a][1] + r[b][1]) / 2) * rad), north = r[b][1] - r[a][1];
    return { speed: km(r[a], r[b]) / hrs, dir: ((Math.atan2(east, north) / rad) + 360) % 360 };
  }

  private buildSeries(doc: TrackDoc, main: string[], members: Set<string>): Series {
    const cols = this.cols(doc);
    const t: number[] = [];
    const v: Record<string, (number | null)[]> = { speed: [], dir: [] };
    for (const k of Object.keys(cols)) v[k] = [];
    for (const g of main) {
      const r = this.rows(doc, g);
      for (let i = 0; i < r.length; i++) {
        t.push(r[i][2]);
        for (const [k, j] of Object.entries(cols)) v[k].push(j >= 0 && r[i][j] != null ? r[i][j] : null);
        const m = this.velocity(r, i);
        v.speed.push(m.speed);
        v.dir.push(m.dir);
      }
    }
    // the ticks: the family's mergers and splits; since Dec 13, those on its line (where its numbers can
    // step), which and when
    if (this.next) {
      const events = this.lineEvents(doc, main);
      return { t, v, joins: [...new Set(events.map((e) => e.t))], events };
    }
    const joins: number[] = [];
    for (const g of members) {
      const e = doc.tracks[g];
      const r = e ? this.rows(doc, g) : [];
      if (e?.p?.some((q) => doc.tracks[q]) && r.length) joins.push(r[0][2]);
    }
    return { t, v, joins: [...new Set(joins)].sort((a, b) => a - b) };
  }

  /**
   * The whole family at every scan, added up (stormstats.addUp). Its marks: the mergers and splits of
   * the tapped storm's line (Dec 13, second look: all of the family's made a barcode of a big one).
   */
  private buildFamilySeries(doc: TrackDoc, members: Set<string>, main: string[]): Series {
    const cols = this.cols(doc);
    const at = new Map<number, Values[]>();
    for (const g of members) {
      const e = doc.tracks[g];
      if (!e) continue;
      const r = this.rows(doc, g);
      for (let i = 0; i < r.length; i++) {
        const val: Values = {};
        for (const [k, j] of Object.entries(cols)) val[k] = j >= 0 && r[i][j] != null ? r[i][j] : null;
        Object.assign(val, this.velocity(r, i));
        const t = Math.round(r[i][2] / 1000) * 1000;
        let list = at.get(t);
        if (!list) at.set(t, (list = []));
        list.push(val);
      }
    }
    const t = [...at.keys()].sort((a, b) => a - b);
    const keys = ["speed", "dir", ...Object.keys(cols), "n"];
    const v: Record<string, (number | null)[]> = Object.fromEntries(keys.map((k) => [k, [] as (number | null)[]]));
    for (const x of t) {
      const sum = addUp(at.get(x)!);
      for (const k of keys) v[k].push(sum[k] ?? null);
    }
    const events = this.lineEvents(doc, main);
    return { t, v, joins: [...new Set(events.map((e) => e.t))], events };
  }

  // -------------------------------------------------------------- tapping a storm
  /** The storm under a tap or click, if any. */
  hit(point: maplibregl.Point): StormProps | null {
    if (!this.visible || !this.added) return null;
    const f = this.map.queryRenderedFeatures([[point.x - 6, point.y - 6], [point.x + 6, point.y + 6]], { layers: [STORM_FILL] })[0];
    if (!f) return null;
    const id = String(f.properties?.id);
    return this.shown?.storms.find((s) => s.id === id) ?? null;
  }

  /** Tap a storm (its family alone stays on the map), or none (all storms come back). Resolves once drawn. */
  async select(s: StormProps | null, redraw = true): Promise<void> {
    const was = this.selected;
    if (was?.fam === s?.family && was?.id === s?.id) return;
    const sameFamily = !!s && !!this.shown?.members?.has(s.id);
    this.selected = s ? { fam: s.family, id: s.id } : null;
    this.tapped = !!s && !sameFamily;
    if (!sameFamily) { this.series = this.baseSeries = this.liveBase = null; this.seriesKey = ""; }
    if (!s) this.panel.hide();
    if (redraw && this.shown) {
      await this.show(this.shown.f, this.shown.mode);
      if (s) this.keepClear(s);
    }
    this.opts.onSelect?.(this.selected);
  }

  /** Pan so the corner panel doesn't cover the tapped storm. */
  private keepClear(s: StormProps) {
    const panel = this.opts.panel;
    if (panel.hidden) return;
    const r = panel.getBoundingClientRect(), c = this.map.getContainer().getBoundingClientRect();
    const q = this.map.project([s.lon, s.lat]);
    const x = q.x + c.left, y = q.y + c.top, pad = 28;
    if (x < r.left - pad || x > r.right + pad || y < r.top - pad || y > r.bottom + pad) return;
    if (r.width > c.width * 0.6) this.map.panBy([0, -(r.bottom + 48 - y)], { duration: 400 });    // phones: below it
    else this.map.panBy([x - (r.left - 48), 0], { duration: 400 });                               // wider: to its left
  }

  private renderPanel() {
    if (!this.selected || !this.shown) { this.panel.hide(); return; }
    this.panel.show({ fam: this.selected.fam, focus: this.shown.focus, n: this.shown.storms.length,
      T: this.shown.f.t, series: this.series, playing: this.shown.mode === "play", values: this.shown.values,
      mode: this.statsMode });
  }

  /** The charts open in the panel (the save form starts from them). */
  openCharts(): string[] {
    return this.panel.openKeys;
  }

  /** The tapped storm as a saved image needs it (savenext.ts), or null when none is tapped. */
  snapshot(): StormSnapshot | null {
    if (!this.selected || !this.shown) return null;
    return { fam: this.selected.fam, id: this.selected.id, focus: this.shown.focus, mode: this.statsMode,
      n: this.shown.storms.length, T: this.shown.f.t, values: this.shown.values, series: this.series };
  }

  // -------------------------------------------------------------- words
  /** For the screen-reader summary: the storms in view. */
  summary(b: maplibregl.LngLatBounds): string {
    const s = (this.shown?.storms ?? []).filter((x) => b.contains([x.lon, x.lat]));
    if (!s.length) return this.selected ? "The tapped storm's family isn't in view." : "No storms in view.";
    const grown = s.filter((x) => (x.family_age_min ?? 0) >= YOUNG_MIN).length;
    const top = s.reduce((a, x) => ((x.max_zh_dbz ?? -99) > (a.max_zh_dbz ?? -99) ? x : a), s[0]);
    const tallest = Math.max(...s.map((x) => x.max_top18_km ?? 0));
    return (this.selected ? "The tapped storm's family: " : "")
      + `${s.length} storm${s.length === 1 ? "" : "s"} in view, ${grown} of them seen 10 min or more.`
      + (top.max_zh_dbz !== undefined ? ` Strongest reflectivity ${fmt(top.max_zh_dbz, 1)} dBZ.` : "")
      + (tallest > 0 ? ` Highest 18 dBZ echo top ${fmt(tallest, 1)} km.` : "");
  }
}

/** The distance between two [lon, lat, ...] rows, in km (an equirectangular step is plenty over 10 min). */
function km(a: number[] | Position, b: number[] | Position): number {
  const R = 6371, rad = Math.PI / 180;
  const x = (b[0] - a[0]) * rad * Math.cos(((a[1] + b[1]) / 2) * rad), y = (b[1] - a[1]) * rad;
  return R * Math.hypot(x, y);
}

const fmt = (v: number, d: number) => { const s = Math.abs(v).toFixed(d); return v < 0 && Number(s) !== 0 ? `−${s}` : s; };
export function duration(min: number): string {
  if (min < 60) return `${Math.round(min)} min`;
  const h = Math.floor(min / 60), m = Math.round(min - 60 * h);
  return m ? `${h} hr ${m} min` : `${h} hr`;
}
