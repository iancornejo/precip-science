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
// Trails (Ian, Dec 6: a menu, starting on the last hour): off; each storm's last hour (from its
// storm file); or the whole track: at the newest scan from trails.json, scrolled back and held still
// from tracks.json (loaded once), with what each storm did over the next hour. While a loop plays,
// whole tracks fall back to the hour in each file, so playing stays light. Families first seen under
// 10 min ago (G3's churn of small storms) are drawn faintly, without forecasts.
//
// A tapped storm (Ian, Dec 6): only its TITAN family stays (every storm joined to it by a merger or
// split), with its whole tracks from tracks.json and its outline every hour back through its life
// (one storm file an hour, up to the 48 hr they're kept); ahead, the +60 min forecast, or, scrolled
// back, its outline an hour later. Its numbers go in a panel in the corner, not over the storm.
import * as maplibregl from "maplibre-gl";
import type { Feature, FeatureCollection, Geometry, Position } from "geojson";

import type { Frame } from "./frames";
import { AHEAD_MIN, CASING, HOURS_BACK_MAX, OPACITY_STOPS, OUTLINE, SELECTED, TIME_STOPS, TRAILS_DEFAULT, YOUNG_MIN,
  type TrailMode } from "./stormstyle";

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
type Source = "trails" | "tracks" | "hour" | "none";

export interface StormOpts {
  urls: { trails: () => string | null; tracks: () => string | null };
  /** The storm frame nearest a time, within a few minutes. */
  frameAt: (t: number) => Frame | undefined;
  /** Frames older than the index's 2 hr (the catalog). */
  ensureHistory: () => Promise<void>;
  /** The corner panel a tapped storm's numbers go in. */
  panel: HTMLElement;
  onLoading?: (text: string | null) => void;
}

const SRC_SHAPES = "storm-shapes", SRC_LINES = "storm-lines", SRC_DOTS = "storm-dots", SRC_HOURS = "storm-hours";
export const STORM_FILL = "storm-fill";
const LAYER_IDS = ["storm-fill", "storm-hour-casing", "storm-hour", "storm-fc-outline", "storm-line-casing", "storm-line",
  "storm-line-fc", "storm-outline-casing", "storm-outline", "storm-dot"];
const MAX_CACHE = 200;
// tracks.json is about 2 MB gzipped on a busy day, so it's read when a frame needs it and not much more:
const TRACKS_TAP_MS = 10 * 60e3;         // a tap reads it again if the copy is this far behind the frame
const TRACKS_KEEP_MS = 45 * 60e3;        // after that, a copy this far behind still serves: each storm file's
                                         // hour of track fills in the minutes since (draw)
const HOURS_HOLD_MS = 10 * 60e3;         // following the newest scan, the hourly outlines move every 10 min

const empty = (): FeatureCollection => ({ type: "FeatureCollection", features: [] });
const fc = (features: Feature[]): FeatureCollection => ({ type: "FeatureCollection", features });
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

const colorByTime = ["interpolate", ["linear"], ["get", "dt"], ...TIME_STOPS.flat()] as unknown as maplibregl.ExpressionSpecification;
const fadeByTime = ["interpolate", ["linear"], ["abs", ["get", "dt"]], ...OPACITY_STOPS.flat()] as unknown as maplibregl.ExpressionSpecification;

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
  private decoded = new WeakMap<TrackDoc, Map<string, Pt[]>>();
  private gen = 0;
  private folded = false;
  private hourFeats: Feature[] = [];      // the tapped family's hourly outlines, each with its time (props.t, ms)
  private hourTimer: ReturnType<typeof setTimeout> | null = null;
  private hourBase: number | null = null; // the time they're counted back from
  private tapped = false;                 // a storm was just tapped (its family's tracks read fresh)
  trails: TrailMode = TRAILS_DEFAULT;
  /**
   * What's drawn: the frame, how, and its storms (only the tapped family's, when one is tapped, with
   * `focus` the one whose numbers are in the panel: the tapped track, or the family's biggest storm).
   */
  shown: { f: Frame; mode: StormMode; source: Source; storms: StormProps[]; members: Set<string> | null;
    focus: StormProps | null } | null = null;
  /** The tapped storm: its family, and its track, which finds the family again once families merge. */
  selected: { fam: string; id: string } | null = null;
  hours = { want: 0, have: 0 };

  constructor(private map: maplibregl.Map, private opts: StormOpts) {}

  // -------------------------------------------------------------- map layers
  private ensureLayers() {
    if (this.added) return;
    const m = this.map;
    for (const s of [SRC_SHAPES, SRC_LINES, SRC_DOTS, SRC_HOURS]) m.addSource(s, { type: "geojson", data: empty() });
    // over the radar and the borders, under the place names
    const before = m.getStyle().layers.find((l) => l.type === "symbol")?.id;
    const add = (spec: maplibregl.LayerSpecification) =>
      m.addLayer({ ...spec, layout: { ...(spec.layout ?? {}), visibility: "none" } } as maplibregl.LayerSpecification, before);
    const young = ["==", ["get", "young"], true] as maplibregl.ExpressionSpecification;
    // tappable storms (nothing drawn: a fill the eye can't see still answers a tap)
    add({ id: "storm-fill", type: "fill", source: SRC_SHAPES, filter: ["==", ["get", "kind"], "storm"],
      paint: { "fill-color": OUTLINE, "fill-opacity": 0.001 } });
    // a tapped storm's outline every hour, colored like the tracks by its time
    add({ id: "storm-hour-casing", type: "line", source: SRC_HOURS,
      paint: { "line-color": CASING, "line-width": 3, "line-opacity": ["*", fadeByTime, 0.7] } });
    add({ id: "storm-hour", type: "line", source: SRC_HOURS,
      paint: { "line-color": colorByTime, "line-width": 1.3, "line-opacity": fadeByTime } });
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
      paint: { "line-color": ["case", ["==", ["get", "sel"], true], SELECTED, OUTLINE],
        "line-width": ["case", ["==", ["get", "sel"], true], 2.6, young, 1, 1.6], "line-opacity": ["case", young, 0.45, 1] } });
    add({ id: "storm-dot", type: "circle", source: SRC_DOTS,
      paint: { "circle-radius": ["case", young, 2.2, 3.2], "circle-color": TIME_STOPS[3][1], "circle-stroke-color": CASING,
        "circle-stroke-width": 1.2, "circle-opacity": ["case", young, 0.45, 1], "circle-stroke-opacity": ["case", young, 0.45, 1] } });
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
    if (!on) this.select(null, false);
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

  /** tracks.json (2 MB or so gzipped on a busy day): read when needed, then at most every 10 min. */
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

  // -------------------------------------------------------------- drawing a frame
  private covers = (d: TrackDoc | null, t: number) => !!d && Date.parse(d.time) >= t - 30e3;
  /** A copy a few scans behind still serves: each storm file's hour of track fills in the minutes since. */
  private recent = (d: TrackDoc | null, t: number, behind: number) => !!d && Date.parse(d.time) >= t - behind;

  /** Draw the storms of frame `f`. Resolves once its data is on the map. */
  async show(f: Frame, mode: StormMode): Promise<void> {
    const gen = ++this.gen;
    if (this.hourTimer) { clearTimeout(this.hourTimer); this.hourTimer = null; }
    const gj = await this.file(f);
    if (gen !== this.gen) return;
    if (!gj) {
      this.setData(empty(), empty(), empty());
      this.setHours([]);
      this.shown = { f, mode, source: "none", storms: [], members: null, focus: null };
      this.renderPanel();
      return;
    }
    if (this.selected) {
      // the tapped family: its whole tracks from tracks.json, read again on a tap if this copy is over
      // 10 min behind the frame; following the newest scan, a copy up to 45 min behind serves; an older
      // scan needs one that covers what came next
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
      this.setHours(null);                           // the outlines on hand, timed from this frame
      if (mode !== "play") {                         // then this frame's, once the time stops moving
        this.hourTimer = setTimeout(() => { this.hourTimer = null; if (gen === this.gen) this.loadHours(f, mode, gen); }, 300);
      }
      return;
    }
    this.setHours([]);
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
    const T = f.t;
    const all: StormProps[] = gj.features.map((ft) => ft.properties as unknown as StormProps).filter((p) => p.kind === "storm");
    const members = this.selected ? this.members(doc, all) : null;
    const storms = members ? all.filter((s) => members.has(s.id)) : all;
    const focus = members
      ? storms.find((s) => s.id === this.selected!.id) ?? [...storms].sort((a, b) => (b.area_km2 ?? 0) - (a.area_km2 ?? 0))[0] ?? null
      : null;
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
    const shown = new Set(storms.map((s) => s.id));
    for (const ft of gj.features) {
      const p = ft.properties as unknown as StormProps;
      if (p.kind !== "storm" || !shown.has(p.id)) continue;
      const young = (p.family_age_min ?? 0) < YOUNG_MIN;
      if (young) youngFam.add(p.family);
      const sel = focus?.id === p.id;
      shapes.push({ type: "Feature", geometry: ft.geometry as Geometry, properties: { kind: "storm", id: p.id, fam: p.family, young, sel } });
      dots.push({ type: "Feature", geometry: { type: "Point", coordinates: [p.lon, p.lat] }, properties: { fam: p.family, young } });
      // ahead: the forecast (D40, D41), for families seen 10 min or more (G3)
      const fcs = forecasts.get(p.id);
      if (!young && fcs) {
        let prev: Position = [p.lon, p.lat], prevLead = 0;
        for (const lead of [...fcs.keys()].sort((a, b) => a - b)) {
          if (lead > AHEAD_MIN) break;
          const ring = fcs.get(lead)!;
          shapes.push({ type: "Feature", geometry: { type: "Polygon", coordinates: [ring] }, properties: { kind: "fc", id: p.id, fam: p.family, lead } });
          const c = centroid(ring);
          lines.push(lineFeature(prev, c, { dt: (prevLead + lead) / 2, fam: p.family, young: false, fc: true }));
          prev = c; prevLead = lead;
        }
      }
    }
    const segs = (pts: Pt[], fam: string) => {
      for (let i = 1; i < pts.length; i++) {
        const dt = ((pts[i - 1][2] + pts[i][2]) / 2 - T) / 60e3;
        lines.push(lineFeature([pts[i - 1][0], pts[i - 1][1]], [pts[i][0], pts[i][1]], { dt, fam, young: youngFam.has(fam), fc: false }));
      }
    };
    if (doc && source !== "none") {
      const entries = doc.tracks;
      const famOf = (g: string) => entries[g]?.f ?? g;
      // behind: the tapped family's every track, or each storm's and its ancestors' (mergers and splits)
      let tracks: Set<string>;
      if (members) tracks = new Set([...members].filter((g) => entries[g]));
      else {
        tracks = new Set<string>();
        const todo = storms.map((s) => s.id);
        while (todo.length) {
          const g = todo.pop()!;
          if (tracks.has(g) || !entries[g]) continue;
          tracks.add(g);
          for (const q of entries[g].p ?? []) todo.push(q);
        }
      }
      for (const g of tracks) {
        const own = this.pts(doc, g).filter((q) => q[2] <= T + 1e3);
        segs(own, famOf(g));
        if (own.length) {                   // joined to the parents' last points (a merger or split)
          for (const q of entries[g].p ?? []) {
            const pp = this.pts(doc, q).filter((r) => r[2] <= own[0][2]);
            if (pp.length) segs([pp[pp.length - 1], own[0]], famOf(g));
          }
        }
      }
      // a copy a few scans behind the frame: the minutes since, from each storm's hour of track
      const docT = Date.parse(doc.time);
      if (docT < T - 30e3) {
        for (const ft of gj.features) {
          const p = ft.properties as Record<string, unknown>;
          const id = String(p.id);
          if (p.kind !== "track" || ft.geometry.type !== "LineString" || !shown.has(id)) continue;
          const cs = (ft.geometry as { coordinates: Position[] }).coordinates;
          const dts = (p.dt_s as number[]) ?? [];
          const tail = cs.map((c, i) => [c[0], c[1], T + (dts[i] ?? 0) * 1000] as Pt).filter((q) => q[2] > docT + 1e3);
          if (!tail.length) continue;
          const own = entries[id] ? this.pts(doc, id) : [];
          segs(own.length ? [own[own.length - 1], ...tail] : tail, String(p.family));
        }
      }
      // ahead, scrolled back in time: what came next over the hour (solid)
      if (mode !== "latest") {
        const next = new Set<string>();
        const todo = members ? [...tracks] : storms.map((s) => s.id);
        while (todo.length) {
          const g = todo.pop()!;
          if (next.has(g) || !entries[g]) continue;
          next.add(g);
          for (const c of entries[g].c ?? []) todo.push(c);
        }
        for (const g of next) {
          const all2 = this.pts(doc, g);
          const after = all2.filter((q) => q[2] > T + 1e3 && q[2] <= T + AHEAD_MIN * 60e3 + 1e3);
          if (!after.length) continue;
          const before = all2.filter((q) => q[2] <= T + 1e3);
          segs(before.length ? [before[before.length - 1], ...after] : after, famOf(g));
          if (!before.length) {             // a child born after T: from its parent's last point
            for (const q of entries[g].p ?? []) {
              const pp = this.pts(doc, q).filter((r) => r[2] < after[0][2]);
              if (pp.length && pp[pp.length - 1][2] >= T - 1e3) segs([pp[pp.length - 1], after[0]], famOf(g));
            }
          }
        }
      }
    } else if (source !== "none") {
      // the hour of track in the storm file
      for (const ft of gj.features) {
        const p = ft.properties as Record<string, unknown>;
        if (p.kind !== "track" || ft.geometry.type !== "LineString" || !shown.has(String(p.id))) continue;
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
    this.setData(fc(shapes), fc(lines), fc(dots));
    this.shown = { f, mode, source, storms, members, focus };
    this.renderPanel();
  }

  private setData(shapes: FeatureCollection, lines: FeatureCollection, dots: FeatureCollection) {
    this.ensureLayers();
    (this.map.getSource(SRC_SHAPES) as maplibregl.GeoJSONSource).setData(shapes);
    (this.map.getSource(SRC_LINES) as maplibregl.GeoJSONSource).setData(lines);
    (this.map.getSource(SRC_DOTS) as maplibregl.GeoJSONSource).setData(dots);
  }

  /** The hourly outlines (new ones, or null for those on hand), timed from the frame on screen. */
  private setHours(features: Feature[] | null) {
    if (features) this.hourFeats = features;
    if (!this.added) return;
    const T = this.shown?.f.t ?? 0;
    const out = this.hourFeats.map((ft) => ({ ...ft, properties: { dt: ((ft.properties as { t: number }).t - T) / 60e3 } }));
    out.sort((a, b) => Math.abs(b.properties.dt) - Math.abs(a.properties.dt));     // older first, the nearest on top
    (this.map.getSource(SRC_HOURS) as maplibregl.GeoJSONSource).setData(fc(out));
  }

  /**
   * The tapped family's outline every hour back through its life (Ian, Dec 6), one storm file an
   * hour, nearest hours first; and, scrolled back in time, its outline an hour later (at the newest
   * scan the +60 min forecast stands for it).
   */
  private async loadHours(f: Frame, mode: StormMode, gen: number) {
    const members = this.shown?.members;
    if (!members || !this.selected) return;
    // following the newest scan, they're counted from a time that holds for 10 min (not a file an hour
    // back for every scan); held still, from the frame
    const held = this.hourBase;
    const T = mode === "latest" && held !== null && f.t >= held && f.t - held < HOURS_HOLD_MS ? held : f.t;
    this.hourBase = T;
    let first = T;
    if (this.tracks) for (const g of members) { const p = this.pts(this.tracks, g); if (p.length) first = Math.min(first, p[0][2]); }
    for (const s of this.shown?.storms ?? []) first = Math.min(first, f.t - (s.family_age_min ?? 0) * 60e3);
    const back = Math.min(HOURS_BACK_MAX, Math.floor((T - first + 60e3) / 3600e3));
    const want: number[] = [];
    if (mode === "still") want.push(T + 3600e3);
    for (let k = 1; k <= back; k++) want.push(T - k * 3600e3);
    this.hours = { want: want.length, have: 0 };
    if (!want.length) { this.setHours([]); this.renderPanel(); return; }
    this.renderPanel();
    if (back > 1) await this.opts.ensureHistory();      // frames past the index's 2 hr
    if (gen !== this.gen) return;
    const out: Feature[] = [];
    for (let i = 0; i < want.length; i += 4) {          // four files at a time, the nearest hours first
      const batch = await Promise.all(want.slice(i, i + 4).map(async (t) => {
        const fr = this.opts.frameAt(t);
        return { fr, gj: fr ? await this.file(fr) : null };
      }));
      if (gen !== this.gen) return;
      for (const { fr, gj } of batch) {
        this.hours.have++;
        if (!gj || !fr) continue;
        for (const ft of gj.features) {
          const p = ft.properties as unknown as StormProps;
          if (p.kind === "storm" && members.has(p.id) && ft.geometry.type === "Polygon")
            out.push({ type: "Feature", geometry: ft.geometry, properties: { t: fr.t } });
        }
      }
      // the outlines on hand, while the rest load: the old ones beyond what's loaded so far
      const reach = Math.abs(want[Math.min(i + 3, want.length - 1)] - T);
      this.setHours([...out, ...this.hourFeats.filter((ft) => Math.abs((ft.properties as { t: number }).t - T) > reach + 3 * 60e3)]);
      this.renderPanel();
    }
    this.setHours(out);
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

  /** Tap a storm (its family alone stays on the map), or none (all storms come back). */
  select(s: StormProps | null, redraw = true) {
    const was = this.selected;
    if (was?.fam === s?.family && was?.id === s?.id) return;
    const sameFamily = !!s && !!this.shown?.members?.has(s.id);
    this.selected = s ? { fam: s.family, id: s.id } : null;
    this.tapped = !!s && !sameFamily;
    if (!sameFamily) { this.hourFeats = []; this.setHours([]); this.hours = { want: 0, have: 0 }; this.hourBase = null; }
    if (!s) {
      this.opts.panel.hidden = true;
      this.opts.panel.innerHTML = "";
    }
    if (redraw && this.shown) this.show(this.shown.f, this.shown.mode).then(() => { if (s) this.keepClear(s); });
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

  /** The tapped storm's numbers (D42), in the corner panel. Its time series come with the storm panel's charts. */
  private renderPanel() {
    const panel = this.opts.panel;
    if (!this.selected || !this.shown) { panel.hidden = true; return; }
    const sel = this.selected, s = this.shown.focus, n = this.shown.storms.length;
    const still = this.shown.mode === "still";
    const back = this.hours.want - (still ? 1 : 0);
    const hours = this.hours.want
      ? `<p class="muted map-storm-hours">Outlined each hour${back > 0 ? `, ${duration(60 * back)} back` : ""}${still ? `${back > 0 ? " and" : ","} 1 hr ahead` : ""}`
        + `${this.hours.have < this.hours.want ? ` <span class="map-storm-loading">(loading ${this.hours.have} of ${this.hours.want})</span>` : ""}.</p>`
      : "";
    panel.innerHTML = `<div class="map-panel-head"><h2 id="map-storm-h">Selected storm</h2><span class="map-panel-btns">`
      + `<button type="button" class="map-btn map-panel-fold" aria-expanded="${!this.folded}" aria-label="${this.folded ? "Show the numbers" : "Fold to one line"}"><svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M3 6l5 5 5-5" fill="none" stroke="currentColor" stroke-width="1.8"/></svg></button>`
      + `<button type="button" class="map-btn map-panel-close" aria-label="Close: show all storms" title="Show all storms">×</button></span></div>`
      + (s ? stormHtml(s, n) + hours
        : `<p class="map-panel-where"><span class="map-storm-name">Storm <span class="map-storm-id">${esc(sel.fam)}</span></span>`
          + `<span class="muted">Not in this scan: its family's tracks are drawn.</span></p>${hours}`);
    panel.dataset.folded = String(this.folded);
    panel.hidden = false;
    panel.querySelector(".map-panel-close")?.addEventListener("click", () => this.select(null));
    panel.querySelector(".map-panel-fold")?.addEventListener("click", () => { this.folded = !this.folded; this.renderPanel(); });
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

// ---------------------------------------------------------------- the tapped storm's numbers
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
  return [
    `<p class="map-panel-where"><span class="map-storm-name">Storm <span class="map-storm-id">${esc(s.family)}</span></span>`
      + `<span class="muted">${s.family === s.id ? "" : `Now track <span class="map-storm-id">${esc(s.id)}</span> · `}`
      + `seen ${duration(s.family_age_min ?? 0)}${inFamily > 1 ? ` · ${inFamily} storms in its family now` : ""}</span></p>`,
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
