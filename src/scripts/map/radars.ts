// Radar sites (S09): the radars behind MRMS, with each network's own status.
//
// The pipeline (pipeline repo, live/ops.py) writes live/radars.json to R2 every 10 minutes:
// - the WSR-88Ds from the NWS API: up, late (Level II last received 10 min ago or more, or a
//   latency of 5 min or more), down (no Level II for 30 min, or the radar reports itself
//   inoperable, shut down or disconnected) or unknown (no report);
// - since Nov 30, Canada's radars from Environment and Climate Change Canada's feed of new radar
//   images: up, late (no new image for 20 min) or down (none for 30 min).
// This layer only reads that file; it never calls either source itself. The marks and types are
// in radarmarks.ts, shared with the status page.
import * as maplibregl from "maplibre-gl";
import type { FeatureCollection, Point } from "geojson";

import {
  C, ECCC, esc, markSvg, networkOf, STATUSES, STATUS_TEXT, type RadarDoc, type Site, type SiteStatus,
} from "./radarmarks";
import { ago, localClock } from "./timefmt";

export type { RadarDoc, Site, SiteStatus };

export const SITES_LAYER = "radar-sites";
const IDS_LAYER = "radar-sites-id";
const SOURCE = "radar-sites";
const KEY = "precip-map-radars";
const REFRESH_MS = 5 * 60e3;          // the file changes every 10 min and is cached 5 min
const STALE_MS = 40 * 60e3;           // older than this, the legend says the list is old
const LEGEND_WORD: Record<SiteStatus, string> = { up: "up", late: "late", down: "down", unknown: "no report" };

/** A site's mark as a small canvas (saved images' legend, Dec 13). */
export function iconCanvas(s: SiteStatus, ratio = 2): HTMLCanvasElement {
  const img = icon(s, ratio);
  const cv = document.createElement("canvas");
  cv.width = img.width; cv.height = img.height;
  cv.getContext("2d")!.putImageData(img, 0, 0);
  return cv;
}

/** Map icons, drawn at twice their size for sharp edges, each with a paper casing over echo. */
function icon(s: SiteStatus, ratio = 2): ImageData {
  const css = 16;
  const cv = document.createElement("canvas");
  cv.width = cv.height = css * ratio;
  const g = cv.getContext("2d")!;
  g.scale(ratio, ratio);
  const m = css / 2;
  const ring = (r: number, w: number, color: string) => {
    g.beginPath(); g.arc(m, m, r, 0, 2 * Math.PI); g.lineWidth = w; g.strokeStyle = color; g.stroke();
  };
  if (s === "up") {
    g.beginPath(); g.arc(m, m, 5.4, 0, 2 * Math.PI); g.fillStyle = C.paper; g.fill();
    g.beginPath(); g.arc(m, m, 4.2, 0, 2 * Math.PI); g.fillStyle = C.up; g.fill();
  } else if (s === "late") {
    ring(4.6, 4.6, C.paper);
    ring(4.6, 2.3, C.late);
  } else if (s === "down") {
    g.lineCap = "round";
    const cross = (w: number, color: string) => {
      g.beginPath(); g.moveTo(m - 4, m - 4); g.lineTo(m + 4, m + 4); g.moveTo(m + 4, m - 4); g.lineTo(m - 4, m + 4);
      g.lineWidth = w; g.strokeStyle = color; g.stroke();
    };
    cross(5, C.paper);
    cross(2.6, C.down);
  } else {
    ring(3.2, 3.4, C.paper);
    ring(3.2, 1.5, C.unknown);
  }
  return g.getImageData(0, 0, cv.width, cv.height);
}

const empty = (): FeatureCollection<Point> => ({ type: "FeatureCollection", features: [] });

export class RadarSites {
  on = false;
  doc: RadarDoc | null = null;
  failed = false;
  private added = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  private popup: maplibregl.Popup | null = null;
  private popupPinned = false;
  private hoverId: unknown = null;          // the site whose details are open on hover

  constructor(private map: maplibregl.Map, private url: string, private onChange: () => void) {}

  /** Off unless this browser turned it on before. */
  static stored(): boolean {
    try { return localStorage.getItem(KEY) === "on"; } catch { return false; }
  }

  private ensureLayers() {
    if (this.added) return;
    for (const s of STATUSES) if (!this.map.hasImage(`radar-${s}`)) this.map.addImage(`radar-${s}`, icon(s), { pixelRatio: 2 });
    this.map.addSource(SOURCE, { type: "geojson", data: empty() });
    // On top of everything, labels included: a site is a point to find, not a backdrop.
    this.map.addLayer({
      id: SITES_LAYER, type: "symbol", source: SOURCE,
      layout: {
        "icon-image": ["match", ["get", "status"], "up", "radar-up", "late", "radar-late", "down", "radar-down", "radar-unknown"],
        "icon-allow-overlap": true, "icon-ignore-placement": true,
        // zoomed out, sites sending data recede and the late or down ones keep their size
        "icon-size": ["interpolate", ["linear"], ["zoom"],
          3, ["match", ["get", "status"], "up", 0.7, "unknown", 0.85, 1],
          6, 1],
        "symbol-sort-key": ["match", ["get", "status"], "down", 3, "late", 2, "unknown", 1, 0],   // down drawn on top
        visibility: "none",
      },
    });
    this.map.addLayer({
      id: IDS_LAYER, type: "symbol", source: SOURCE, minzoom: 5.5,
      layout: {
        "text-field": ["get", "id"], "text-font": ["geom-medium"], "text-size": 10.5,
        "text-anchor": "top", "text-offset": [0, 0.85], "text-padding": 1, visibility: "none",
      },
      paint: { "text-color": "#2E241D", "text-halo-color": C.paper, "text-halo-width": 1.4 },
    });
    const canvas = this.map.getCanvas();
    this.map.on("mouseenter", SITES_LAYER, () => { canvas.style.cursor = "pointer"; });
    // mousemove, not just mouseenter: sliding from one site straight onto a neighbour (they touch
    // when zoomed out) changes the details without leaving the layer
    this.map.on("mousemove", SITES_LAYER, (e) => {
      const f = e.features?.[0];
      if (f && !this.popupPinned && f.properties?.id !== this.hoverId) this.showPopup(f.properties as Record<string, unknown>, false);
    });
    this.map.on("mouseleave", SITES_LAYER, () => {
      canvas.style.cursor = "";
      if (!this.popupPinned) this.closePopup();
    });
    this.added = true;
  }

  async set(on: boolean) {
    this.on = on;
    try { localStorage.setItem(KEY, on ? "on" : "off"); } catch { /* private mode */ }
    if (on) {
      this.ensureLayers();
      for (const id of [SITES_LAYER, IDS_LAYER]) this.map.setLayoutProperty(id, "visibility", "visible");
      await this.load();
      if (!this.timer) this.timer = setInterval(() => { if (!document.hidden) this.load(); }, REFRESH_MS);
    } else {
      if (this.added) for (const id of [SITES_LAYER, IDS_LAYER]) this.map.setLayoutProperty(id, "visibility", "none");
      if (this.timer) { clearInterval(this.timer); this.timer = null; }
      this.closePopup();
    }
    this.onChange();
  }

  async load() {
    try {
      const r = await fetch(this.url, { cache: "no-cache" });
      if (!r.ok) throw new Error(`${r.status} for ${this.url}`);
      const doc = (await r.json()) as RadarDoc;
      if (!Array.isArray(doc.sites)) throw new Error("radars.json without sites");
      this.doc = doc;
      this.failed = false;
      const fc: FeatureCollection<Point> = {
        type: "FeatureCollection",
        features: doc.sites.map((s) => ({
          type: "Feature", geometry: { type: "Point", coordinates: [s.lon, s.lat] },
          properties: { ...s, status: STATUSES.includes(s.status) ? s.status : "unknown" },
        })),
      };
      (this.map.getSource(SOURCE) as maplibregl.GeoJSONSource | undefined)?.setData(fc);
    } catch (e) {
      console.warn(e);
      this.failed = true;
    }
    this.onChange();
  }

  /** A click or tap on a site opens its details and reports true, so the map doesn't pin a point there. */
  hit(point: maplibregl.Point): boolean {
    if (!this.on || !this.added) return false;
    const pad = 7;
    const box: [maplibregl.PointLike, maplibregl.PointLike] = [[point.x - pad, point.y - pad], [point.x + pad, point.y + pad]];
    const hits = this.map.queryRenderedFeatures(box, { layers: [SITES_LAYER] });
    let f = hits[0];
    let best = Infinity;
    for (const h of hits) {                   // sites overlap when zoomed out: take the nearest
      const [lon, lat] = (h.geometry as Point).coordinates;
      const q = this.map.project([lon, lat]);
      const d = (q.x - point.x) ** 2 + (q.y - point.y) ** 2;
      if (d < best) { best = d; f = h; }
    }
    if (!f) {
      if (this.popupPinned) this.closePopup();
      return false;
    }
    this.showPopup(f.properties as Record<string, unknown>, true);
    return true;
  }

  private showPopup(p: Record<string, unknown>, pinned: boolean) {
    this.closePopup();
    // the site as the file has it (a rendered feature's nested properties come back as strings)
    const s = this.doc?.sites.find((x) => x.id === p.id) ?? (p as unknown as Site);
    const status = (STATUSES.includes(s.status) ? s.status : "unknown") as SiteStatus;
    const num = (v: unknown) => (typeof v === "number" ? v : v == null || v === "null" ? null : Number(v));
    const latency = num(s.latency_s);
    const last = s.last_utc && s.last_utc !== "null" ? Date.parse(s.last_utc) : NaN;
    const str = (v: unknown) => (v == null || v === "null" || v === "" ? null : String(v));
    const net = networkOf(s);
    const asOf = (n: "NWS" | "ECCC") => Date.parse(this.doc?.networks?.[n]?.updated ?? this.doc?.updated ?? "");
    // each phrase stays on one line; lines break only between phrases
    const ph = (...parts: (string | null | false)[]) =>
      parts.filter(Boolean).map((x) => `<span class="map-radar-ph">${x}</span>`).join("<span class=\"map-radar-sep\"> · </span>");
    const head = `<p class="map-radar-pop-head"><strong>${esc(String(s.id))}</strong>${str(s.name) ? ` ${esc(String(s.name))}` : ""}`
      + `${net === "ECCC" && str(s.province) ? `, ${esc(String(s.province))}` : ""}</p>`;
    let lines: string;
    if (net === "ECCC") {
      const n = s.notice;
      const notice = n && str(n.reason)
        ? ph(`ECCC lists it: ${esc(String(n.reason))}`, str(n.since) && `since ${esc(String(n.since))}`,
          str(n.until) && `expected back: ${esc(String(n.until))}`) : "";
      const t = asOf("ECCC");
      lines = [
        head,
        `<p>${ph(`${markSvg(status)} ${STATUS_TEXT[status]}`)}</p>`,
        `<p>${ph(Number.isFinite(last) ? `Newest image ${ago(last)}` : "No image seen yet")}</p>`,
        notice ? `<p class="muted">${notice}</p>` : "",
        // plain wrapping here: the name is too long for one unbroken phrase
        `<p class="muted">${esc(ECCC.name)} radar feed${Number.isFinite(t) ? `, ${localClock(t)}` : ""}</p>`,
      ].join("");
    } else {
      const rda = [str(s.rda), str(s.operability)?.replace(/^RDA - /, ""), str(s.mode)].filter(Boolean).join(" · ");
      const t = asOf("NWS");
      lines = [
        head,
        `<p>${ph(`${markSvg(status)} ${STATUS_TEXT[status]}`,
          latency !== null && Number.isFinite(latency) && `latency ${Math.round(latency)} s`)}</p>`,
        Number.isFinite(last) || str(s.vcp)
          ? `<p>${ph(Number.isFinite(last) && `Level II ${ago(last)}`, str(s.vcp) && `VCP ${esc(String(s.vcp))}`)}</p>` : "",
        rda ? `<p class="muted">${ph(`RDA: ${esc(rda)}`)}</p>` : "",
        str(s.alarm) && str(s.alarm) !== "No Alarms" ? `<p class="muted">${ph(`Alarms: ${esc(String(s.alarm))}`)}</p>` : "",
        Number.isFinite(t) ? `<p class="muted">${ph(`NWS report, ${localClock(t)}`)}</p>` : "",
      ].join("");
    }
    this.popup = new maplibregl.Popup({
      closeButton: pinned, closeOnClick: false, className: "map-radar-pop", offset: 10, maxWidth: "260px",
      focusAfterOpen: false,
    })
      .setLngLat([Number(s.lon), Number(s.lat)])
      .setHTML(lines)
      .addTo(this.map);
    this.popupPinned = pinned;
    this.hoverId = pinned ? null : s.id;
    if (pinned) this.popup.on("close", () => { this.popupPinned = false; this.popup = null; });
  }

  private closePopup() {
    const p = this.popup;
    this.popup = null;
    this.popupPinned = false;
    this.hoverId = null;
    p?.remove();
  }

  /** A line for the legend while the layer is on. */
  legendHtml(now = Date.now()): string {
    if (!this.on) return "";
    if (!this.doc) {
      return `<p class="map-radar-key"><span class="map-radar-key-title">Radars</span> ${this.failed ? "couldn’t load the site list" : "loading…"}</p>`;
    }
    const counts = STATUSES.map((s) => ({ s, n: this.doc!.counts?.[s] ?? this.doc!.sites.filter((x) => x.status === s).length }))
      .filter(({ s, n }) => n > 0 || s !== "unknown");
    const t = Date.parse(this.doc.updated);
    const old = now - t > STALE_MS;
    const who = this.hasCanada() ? `NWS · <abbr title="${esc(ECCC.name)}">ECCC</abbr>` : "NWS";
    return `<p class="map-radar-key"><span class="map-radar-key-title">Radars</span>${counts
      .map(({ s, n }) => `<span class="map-radar-count">${markSvg(s)}${n} ${LEGEND_WORD[s]}</span>`).join("")}<span class="muted">${who}, ${localClock(t)}${old ? " (old)" : ""}</span></p>`;
  }

  private hasCanada(): boolean {
    return !!this.doc?.sites.some((s) => networkOf(s) === "ECCC");
  }

  /** For saved images (Dec 13): the sites' counts by status while the layer is on, as the legend shows them. */
  saveKey(): { counts: { s: SiteStatus; n: number; word: string }[]; who: string } | null {
    if (!this.on || !this.doc) return null;
    const counts = STATUSES.map((s) => ({ s, n: this.doc!.counts?.[s] ?? this.doc!.sites.filter((x) => x.status === s).length, word: LEGEND_WORD[s] }))
      .filter(({ s, n }) => n > 0 || s !== "unknown");
    return { counts, who: `Status: ${this.hasCanada() ? "NWS and ECCC" : "NWS"}, ${localClock(Date.parse(this.doc.updated))}` };
  }

  /** For saved images: credit phrases while the layer is on. ECCC's licence asks that its data be
   *  credited to Environment and Climate Change Canada, by name. (On the map itself, a Canadian
   *  site's details name ECCC, and the About dialog has the full credit; the credit line under the
   *  map stays short.) */
  credits(): string[] {
    if (!this.on) return [];
    return ["Radar sites: NWS", ...(this.hasCanada() ? [`Canadian radar sites: ${ECCC.name}`] : [])];
  }
}
