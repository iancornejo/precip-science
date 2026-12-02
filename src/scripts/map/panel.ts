// The point panel: what every layer says under the pointer (or a tapped point), and for a
// pinned point, the convectivity and precipitation-rate history over the loop.
// Values come from full-resolution (z7, about 1 km) tiles of the nearest frame of each layer.
import type { Frame, FrameStore } from "./frames";
import type { Palette } from "./colors";
import { cssColor } from "./colors";
import { codeAt } from "./sample";
import { describe, LAYERS, BASE_LAYERS, NUM_WIDTH, convectivity, rainRate, convectivityClass, formatRate, NO_COVERAGE, MISSING, family, isHourly, viewOf, type LayerId } from "./layers";
import { stamp, utcClock } from "./timefmt";

export interface PanelContext {
  store: FrameStore;
  t: number;                                  // the time on screen
  when?: string;                              // its words, when not a moment (S20's 48-hr windows)
  loop: (layer: LayerId) => Frame[];          // frames of the current loop
  palette: (layer: LayerId) => Palette;
  windowLabel: string;
  withDate?: boolean;                         // the loop reaches back past midnight UTC: date every time
  layer?: LayerId;                            // the layer on screen (S20's rows show with theirs)
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

export function latlon(lon: number, lat: number): string {
  const ns = lat >= 0 ? "N" : "S";
  const ew = lon >= 0 ? "E" : "W";
  return `${Math.abs(lat).toFixed(2)}° ${ns}, ${Math.abs(lon).toFixed(2)}° ${ew}`;
}

export type Series = { t: number; v: number | null }[];

/** One layer's value at a point, for the panel and for saved images. */
export interface PointRow {
  layer: LayerId;
  text: string;
  pre?: string;                 // a number's parts (layers.ts Reading), for its fixed-width slot
  num?: string;
  unit?: string;
  code?: number;
  muted: boolean;               // "No frame", "Not loaded"
  swatch: string | null;        // a class color (echo type, precip type)
  note: string | null;          // convectivity's class
  at: number | null;            // the frame's time, when it isn't the time on screen
}

/** What every layer says at (lon, lat) at the time on screen (the nearest frame within 5 min). */
/** The panel's layers: the 2-min ones, plus S20's two in the view on screen when one of them is. */
function panelLayers(onScreen?: LayerId): LayerId[] {
  const v = onScreen ? viewOf(onScreen) : null;
  return v ? [`idur_${v}` as LayerId, `qpe48_${v}` as LayerId, ...BASE_LAYERS] : BASE_LAYERS;
}

export function readPoint(ctx: PanelContext, lon: number, lat: number): Promise<PointRow[]> {
  return Promise.all(panelLayers(ctx.layer).map(async (layer): Promise<PointRow> => {
    const blank = { layer, muted: true, swatch: null, note: null, at: null };
    const f = isHourly(layer) ? ctx.store.atOrBefore(layer, ctx.t, 150) : ctx.store.nearest(layer, ctx.t, 5);
    if (!f) return { ...blank, text: "No frame" };
    let code: number;
    try { code = await codeAt(f.url, lon, lat); } catch { return { ...blank, text: "Not loaded" }; }
    const r = describe(layer, code);
    const classed = (layer === "echo_type" || layer === "precip_flag") && code !== 0 && code !== NO_COVERAGE && code !== MISSING;
    return {
      layer, code, text: r.text, pre: r.pre, num: r.num, unit: r.unit, muted: false,
      swatch: classed ? cssColor(ctx.palette(layer), code) : null,
      note: layer === "convectivity" && r.value !== null ? convectivityClass(r.value) : null,
      at: isHourly(layer) ? null : Math.abs(f.t - ctx.t) >= 90e3 ? f.t : null,
    };
  }));
}

function sparkline(series: Series, kind: "convectivity" | "rate", tNow: number, t0: number, t1: number, pal: Palette, label: string): string {
  const W = 260, H = 56, P = 2;
  const x = (t: number) => P + ((t - t0) / Math.max(1, t1 - t0)) * (W - 2 * P);
  const lo = kind === "rate" ? Math.log10(0.1) : 0, hi = kind === "rate" ? Math.log10(100) : 1;
  const y = (v: number) => {
    const f = kind === "rate" ? (Math.log10(Math.max(0.1, Math.min(100, v))) - lo) / (hi - lo) : v;
    return H - P - f * (H - 2 * P);
  };
  let bg = "";
  if (kind === "convectivity") {
    const band = (a: number, b: number, code: number) =>
      `<rect x="0" width="${W}" y="${y(b).toFixed(1)}" height="${(y(a) - y(b)).toFixed(1)}" fill="${cssColor(pal, code)}" opacity="0.18"/>`;
    bg = band(0, 0.4, 51) + band(0.4, 0.5, 113) + band(0.5, 1, 200);
  } else {
    bg = [1, 10].map((v) => `<line x1="0" x2="${W}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}" class="spark-grid"/>`).join("");
  }
  const segs: string[][] = [];
  let cur: string[] = [];
  for (const p of series) {
    if (p.v === null) { if (cur.length) segs.push(cur); cur = []; continue; }
    cur.push(`${x(p.t).toFixed(1)},${y(kind === "rate" && p.v === 0 ? 0.1 : p.v).toFixed(1)}`);
  }
  if (cur.length) segs.push(cur);
  const lines = segs.map((s) => (s.length > 1
    ? `<polyline points="${s.join(" ")}" class="spark-line"/>`
    : `<circle cx="${s[0].split(",")[0]}" cy="${s[0].split(",")[1]}" r="1.8" class="spark-dot"/>`)).join("");
  const nowX = x(tNow).toFixed(1);
  return `<svg class="spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" width="100%" height="${H}" role="img" aria-label="${esc(label)}">
    ${bg}${lines}<line x1="${nowX}" x2="${nowX}" y1="0" y2="${H}" class="spark-now"/></svg>`;
}

function describeSeries(name: string, series: Series, fmt: (v: number) => string, windowLabel: string): string {
  const vals = series.filter((p) => p.v !== null) as { t: number; v: number }[];
  if (!vals.length) return `${name}: no data over the last ${windowLabel}.`;
  const max = vals.reduce((a, b) => (b.v > a.v ? b : a));
  return `${name} over the last ${windowLabel}: ${fmt(vals[0].v)} at ${utcClock(vals[0].t)} UTC, ${fmt(vals[vals.length - 1].v)} at ${utcClock(vals[vals.length - 1].t)} UTC, highest ${fmt(max.v)} at ${utcClock(max.t)} UTC.`;
}

/** A number left-aligned in a fixed-width slot, so it and its units each keep their place as it changes (Ian, Nov 30). */
export function numHtml(layer: LayerId, num: string): string {
  const w = NUM_WIDTH[layer];
  const cells = num.replace(/[0-9−.]/g, (c) => (c === "." ? `<span class="p">.</span>` : `<span>${c}</span>`));
  return `<span class="map-num"${w ? ` style="width:${w}em"` : ""}>${cells}</span>`;
}

const FOLD_KEY = "precip-map-panel";
const CHEVRON = `<svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><path d="M4.5 6.75 9 11.25l4.5-4.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

export class PointPanel {
  lon = 0;
  lat = 0;
  pinned = false;
  place: string | null = null;    // the search's name for a pinned point ("Fort Collins, CO")
  private token = 0;
  private seriesKey = "";
  private seriesData: { conv: Series; rate: Series } | null = null;

  /** Folded to its first lines, so the map shows (Ian, Dec 2: on phones the values covered the legend). */
  private folded = false;

  constructor(private el: HTMLElement, private onClose: () => void) {
    try { this.folded = localStorage.getItem(FOLD_KEY) === "folded"; } catch { /* none */ }
  }

  private setFolded(folded: boolean) {
    this.folded = folded;
    this.el.dataset.folded = String(folded);
    const b = this.el.querySelector<HTMLButtonElement>(".map-panel-fold");
    if (b) {
      const label = folded ? "Show the values" : "Hide the values";
      b.setAttribute("aria-expanded", String(!folded));
      b.setAttribute("aria-label", label);
      b.title = label;
    }
    try { localStorage.setItem(FOLD_KEY, folded ? "folded" : "open"); } catch { /* none */ }
  }

  get visible() { return !this.el.hidden; }

  /** The pinned point's history over the loop, once loaded. */
  get history(): { conv: Series; rate: Series; t0: number; t1: number } | null {
    if (!this.pinned || !this.seriesData) return null;
    const { conv, rate } = this.seriesData;
    const all = [...conv, ...rate];
    if (!all.length) return null;
    return { conv, rate, t0: Math.min(...all.map((p) => p.t)), t1: Math.max(...all.map((p) => p.t)) };
  }

  hide() {
    this.pinned = false;
    this.place = null;
    this.token++;
    this.el.hidden = true;
    this.el.dataset.tab = "now";
  }

  /** Values at (lon, lat) for the time on screen; with `pinned`, the loop's history too. */
  async show(ctx: PanelContext, lon: number, lat: number, pinned: boolean, place: string | null = null) {
    const token = ++this.token;
    this.lon = lon; this.lat = lat; this.pinned = pinned;
    this.place = pinned ? place : null;
    const read = await readPoint(ctx, lon, lat);
    if (token === this.token) {           // S20: outline this point's cell in the legend's matrix
      const id = read.find((r) => family(r.layer) === "idur" && !r.muted);
      document.dispatchEvent(new CustomEvent("map:cell", { detail: id?.code ?? null }));
    }
    const rows = read.map((r) => {
      let html = r.muted ? `<span class="muted">${esc(r.text)}</span>`
        : r.num !== undefined ? `${esc(r.pre ?? "")}${numHtml(r.layer, r.num)}${r.unit ? ` ${esc(r.unit)}` : ""}`
        : esc(r.text);
      if (r.swatch) html = `<span class="swatch" style="background:${r.swatch}"></span>${html}`;
      if (r.note) html += ` <span class="muted">${r.note}</span>`;
      return { layer: r.layer, html, at: r.at };
    });
    if (token !== this.token) return;
    const key = `${lon.toFixed(4)},${lat.toFixed(4)},${ctx.windowLabel},${ctx.loop("convectivity").length}`;
    const keepSeries = pinned && key === this.seriesKey && this.seriesData;
    const tab = this.el.dataset.tab === "history" ? "history" : "now";
    this.el.innerHTML = `
      <div class="map-panel-head">
        <h2 id="map-panel-h">${pinned ? "Pinned point" : "Under the pointer"}</h2>
        <span class="map-panel-btns">
          <button type="button" class="map-btn map-panel-fold" aria-expanded="${!this.folded}" aria-label="${this.folded ? "Show" : "Hide"} the values" title="${this.folded ? "Show" : "Hide"} the values">${CHEVRON}</button>
          <button type="button" class="map-btn map-panel-close" aria-label="Close the point panel">×</button>
        </span>
      </div>
      <p class="map-panel-where">${this.place ? `<span class="map-panel-place">${esc(this.place)}</span>` : ""}<span>${latlon(lon, lat)}</span> <span class="muted">${ctx.when ?? stamp(ctx.t, Date.now(), ctx.withDate).html}</span></p>
      ${pinned ? `<div class="map-panel-tabs" role="tablist" aria-label="Point details">
        <button type="button" role="tab" data-tab="now" aria-selected="${tab === "now"}">Now</button>
        <button type="button" role="tab" data-tab="history" aria-selected="${tab === "history"}">Last ${esc(ctx.windowLabel)}</button>
      </div>` : ""}
      <div class="map-panel-now" role="tabpanel">
        <dl class="map-values">${rows.map((r) => `<div><dt><span class="map-short">${LAYERS[r.layer].short}</span>${LAYERS[r.layer].label}</dt><dd>${r.html}${r.at ? ` <span class="muted">(${utcClock(r.at)})</span>` : ""}</dd></div>`).join("")}</dl>
      </div>
      <div class="map-series" role="tabpanel">${pinned
        ? (keepSeries ? this.seriesHtml(ctx) : `<p class="muted">Loading the last ${esc(ctx.windowLabel)}…</p>`)
        : `<p class="muted">Click or tap the map to pin a point and see its last ${esc(ctx.windowLabel)}.</p>`}</div>`;
    this.el.dataset.pinned = String(pinned);
    this.el.dataset.tab = tab;
    this.el.dataset.folded = String(this.folded);
    this.el.querySelector(".map-panel-fold")?.addEventListener("click", () => this.setFolded(!this.folded));
    this.el.querySelectorAll<HTMLButtonElement>(".map-panel-tabs [role=tab]").forEach((b) =>
      b.addEventListener("click", () => {
        this.el.dataset.tab = b.dataset.tab!;
        this.el.querySelectorAll(".map-panel-tabs [role=tab]").forEach((x) => x.setAttribute("aria-selected", String(x === b)));
      }));
    this.el.hidden = false;
    this.el.querySelector(".map-panel-close")?.addEventListener("click", () => { this.hide(); this.onClose(); });
    if (pinned && !keepSeries) {
      this.seriesKey = key;
      this.seriesData = null;
      await this.loadSeries(ctx, token);
    }
  }

  private async loadSeries(ctx: PanelContext, token: number) {
    const get = (layer: LayerId) => Promise.all(ctx.loop(layer).map(async (f) => {
      try {
        const c = await codeAt(f.url, this.lon, this.lat);
        if (c === NO_COVERAGE || c === MISSING) return { t: f.t, v: null };
        if (layer === "convectivity") return { t: f.t, v: c === 0 ? null : convectivity(c) };
        return { t: f.t, v: c === 0 ? 0 : rainRate(c) };
      } catch { return { t: f.t, v: null }; }
    }));
    const [conv, rate] = await Promise.all([get("convectivity"), get("precip_rate")]);
    if (token !== this.token) return;
    this.seriesData = { conv, rate };
    const box = this.el.querySelector(".map-series");
    if (box) box.innerHTML = this.seriesHtml(ctx);
  }

  private seriesHtml(ctx: PanelContext): string {
    if (!this.seriesData) return "";
    const { conv, rate } = this.seriesData;
    const all = [...conv, ...rate];
    if (!all.length) return `<p class="muted">No frames in this loop.</p>`;
    const t0 = Math.min(...all.map((p) => p.t)), t1 = Math.max(...all.map((p) => p.t));
    const convLabel = describeSeries("Convectivity", conv, (v) => v.toFixed(2), ctx.windowLabel);
    const rateLabel = describeSeries("Precipitation rate", rate, (v) => `${formatRate(v)} mm/hr`, ctx.windowLabel);
    return `
      <p class="map-series-title">Last ${esc(ctx.windowLabel)} <span class="muted">· ${utcClock(t0)}–${utcClock(t1)} UTC</span></p>
      <figure><figcaption>Convectivity <span class="muted">· stratiform, mixed, convective bands</span></figcaption>
        ${sparkline(conv, "convectivity", ctx.t, t0, t1, ctx.palette("convectivity"), convLabel)}</figure>
      <figure><figcaption>Precipitation rate <span class="muted">· 0.1–100 mm/hr, log</span></figcaption>
        ${sparkline(rate, "rate", ctx.t, t0, t1, ctx.palette("precip_rate"), rateLabel)}</figure>`;
  }
}
