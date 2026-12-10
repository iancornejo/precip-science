// The selected storm's panel (S12): its numbers in the corner (Ian, Dec 6), each of which opens its
// time series over the storm's life (Dec 9: "simple line plots with markers showing the current
// time", several open at once to compare them). The series follow the storm's main line (the tapped
// track, back through its largest parents and on through its largest children; storms.ts); dashed
// ticks mark when its family merged or split. Charts are Observable Plot (D43), loaded the first
// time one opens, so the map itself stays light. Which charts are open is remembered in this browser.
import type * as PlotNS from "@observablehq/plot";

import { OUTLINE, SELECTED, YOUNG_MIN } from "./stormstyle";
import type { StormProps } from "./storms";
import { vscroll } from "./vscroll";

/** Scan times (ms) along the main line, its numbers at each, and the family's merger and split times. */
export interface Series { t: number[]; v: Record<string, (number | null)[]>; joins: number[] }

interface PanelState { fam: string; focus: StormProps | null; n: number; T: number; series: Series | null; playing: boolean }

type Line = { k: string; label: string; color: string; dash?: string };
interface Stat {
  key: string;
  label: string;
  value: (s: StormProps) => string | null;
  lines?: Line[];
  unit?: string;
  domain?: [number, number];
  /** The y axis spans at least this much, so a steady number reads as steady. */
  span?: number;
  stack?: boolean;
}

const MUTED = "#6E6259";
const TYPES = [                                       // echo types in the site's Art glass colors
  { k: "fc", label: "convective", color: "#A42B22" },
  { k: "fm", label: "mixed", color: "#A6C1B7" },
  { k: "fs", label: "stratiform", color: "#4F6FC5" },
];
const OPEN_KEY = "precip-map-storm-charts";

const has = (v: number | null | undefined): v is number => typeof v === "number" && Number.isFinite(v);
const fmt = (v: number, d: number) => { const s = Math.abs(v).toFixed(d); return v < 0 && Number(s) !== 0 ? `−${s}` : s; };
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const COMPASS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
const compass = (deg: number) => COMPASS[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16];
const hhmm = (t: number) => new Date(t).toISOString().slice(11, 16);
function duration(min: number): string {
  if (min < 60) return `${Math.round(min)} min`;
  const h = Math.floor(min / 60), m = Math.round(min - 60 * h);
  return m ? `${h} hr ${m} min` : `${h} hr`;
}

const STATS: Stat[] = [
  { key: "moving", label: "Moving", unit: "km/hr",
    value: (s) => (has(s.speed_kmh) ? (s.speed_kmh >= 1 ? `${compass(s.direction_deg ?? 0)} at ${Math.round(s.speed_kmh)} km/hr` : "Nearly still") : null),
    lines: [{ k: "speed", label: "speed", color: OUTLINE }] },
  { key: "area", label: "Area", unit: "km²",
    value: (s) => (has(s.area_km2) ? `${Math.round(s.area_km2).toLocaleString("en-US")} km²` : null),
    lines: [{ k: "area", label: "area", color: OUTLINE }, { k: "core", label: "core", color: SELECTED, dash: "3,2" }] },
  { key: "zh", label: "Max Z<sub>h</sub>", unit: "dBZ", span: 15,
    value: (s) => (has(s.max_zh_dbz) ? `${fmt(s.max_zh_dbz, 1)} dBZ` : null),
    lines: [{ k: "zh", label: "max", color: OUTLINE }] },
  { key: "top", label: "Echo top", unit: "km", span: 5,
    value: (s) => (has(s.max_top18_km) ? `${fmt(s.max_top18_km, 1)} km <span class="muted">(18 dBZ)</span>` : null),
    lines: [{ k: "top", label: "highest 18 dBZ", color: OUTLINE }] },
  { key: "cv", label: "C<sub>v</sub>", domain: [0, 1],
    value: (s) => (has(s.mean_cv) ? `${s.mean_cv.toFixed(2)} mean${has(s.max_cv) ? `, ${s.max_cv.toFixed(2)} max` : ""}` : null),
    lines: [{ k: "cv", label: "mean", color: OUTLINE }, { k: "cvx", label: "max", color: SELECTED }] },
  { key: "rain", label: "Rain rate", unit: "mm/hr",
    value: (s) => (has(s.mean_pr_mmh) ? `${fmt(s.mean_pr_mmh, 1)} mm/hr mean${has(s.max_pr_mmh) ? `, ${fmt(s.max_pr_mmh, 0)} max` : ""}` : null),
    lines: [{ k: "pr", label: "mean", color: OUTLINE }, { k: "prx", label: "max", color: SELECTED }] },
  { key: "types", label: "Echo types", stack: true, domain: [0, 1],
    value: (s) => {
      const t = ([["convective", s.frac_convective], ["mixed", s.frac_mixed], ["stratiform", s.frac_stratiform]] as [string, number | undefined][])
        .filter(([, v]) => has(v) && v >= 0.005).map(([k, v]) => `${Math.round(100 * v!)} % ${k}`).join(", ");
      return t || null;
    } },
];

let plotModule: Promise<typeof PlotNS> | null = null;
const loadPlot = () => (plotModule ??= import("@observablehq/plot"));

interface Chart { x: (v: Date) => number | undefined; y: (v: number) => number | undefined; main: string; now: HTMLElement; dot: HTMLElement }

export class StormPanel {
  private state: PanelState | null = null;
  private built = "";                       // the family the panel was built for
  private folded = false;
  private open: Set<string>;
  private charts = new Map<string, Chart>();
  private chartSeries: Series | null = null;
  private scroll: HTMLElement | null = null;
  private place: (() => void) | null = null;

  constructor(private el: HTMLElement, private onClose: () => void) {
    let saved: string[] = [];
    try { saved = JSON.parse(localStorage.getItem(OPEN_KEY) || "[]"); } catch { /* none */ }
    this.open = new Set(saved.filter((k) => STATS.some((s) => s.key === k)));
  }

  hide() {
    this.el.hidden = true;
    this.state = null;
  }

  show(state: PanelState) {
    this.state = state;
    if (this.built !== state.fam || !this.scroll) this.build();
    this.el.hidden = false;
    this.fill();
  }

  private build() {
    const st = this.state!;
    this.built = st.fam;
    this.charts.clear();
    this.chartSeries = null;
    const chevron = `<svg class="map-stat-chev" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
    this.el.innerHTML = `<div class="map-panel-head"><h2 id="map-storm-h">Selected storm</h2><span class="map-panel-btns">`
      + `<button type="button" class="map-btn map-panel-fold"><svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M3 6l5 5 5-5" fill="none" stroke="currentColor" stroke-width="1.8"/></svg></button>`
      + `<button type="button" class="map-btn map-panel-close" aria-label="Close: show all storms" title="Show all storms">×</button></span></div>`
      + `<div class="map-panel-scroll">`
      + `<p class="map-panel-where"><span class="map-storm-name">Storm <span class="map-storm-id">${esc(st.fam)}</span></span><span class="muted map-storm-sub"></span></p>`
      + `<ul class="map-stats">${STATS.map((s) => `<li data-key="${s.key}">`
        + `<button type="button" class="map-stat" aria-expanded="false" aria-controls="map-stat-${s.key}" title="Its time series">`
        + `<span class="map-stat-k">${chevron}<span>${s.label}</span></span><span class="map-stat-v"></span></button>`
        + `<div id="map-stat-${s.key}" class="map-stat-chart" hidden></div></li>`).join("")}</ul>`
      + `<p class="muted map-storm-note"></p></div>`;
    this.scroll = this.el.querySelector(".map-panel-scroll");
    this.place = vscroll(this.scroll!, this.el);
    this.el.querySelector(".map-panel-close")!.addEventListener("click", () => this.onClose());
    this.el.querySelector(".map-panel-fold")!.addEventListener("click", () => { this.folded = !this.folded; this.fill(); });
    for (const b of this.el.querySelectorAll<HTMLButtonElement>(".map-stat")) {
      b.addEventListener("click", () => {
        const key = b.closest("li")!.dataset.key!;
        if (this.open.has(key)) this.open.delete(key); else this.open.add(key);
        try { localStorage.setItem(OPEN_KEY, JSON.stringify([...this.open])); } catch { /* private mode */ }
        this.fill();
      });
    }
  }

  /** This frame's numbers, the open charts (drawn again only when the series change) and their time marks. */
  private fill() {
    const st = this.state;
    if (!st) return;
    const s = st.focus;
    const fold = this.el.querySelector<HTMLButtonElement>(".map-panel-fold")!;
    fold.setAttribute("aria-expanded", String(!this.folded));
    fold.setAttribute("aria-label", this.folded ? "Show the numbers" : "Fold to one line");
    this.el.dataset.folded = String(this.folded);
    const sub = this.el.querySelector(".map-storm-sub")!;
    sub.innerHTML = s
      ? `${s.family === s.id ? "" : `Now track <span class="map-storm-id">${esc(s.id)}</span> · `}seen ${duration(s.family_age_min ?? 0)}`
        + (st.n > 1 ? ` · ${st.n} storms in its family now` : "")
      : "Not in this scan: its family's tracks are drawn.";
    for (const stat of STATS) {
      const li = this.el.querySelector<HTMLElement>(`li[data-key="${stat.key}"]`)!;
      const v = s ? stat.value(s) : null;
      li.querySelector(".map-stat-v")!.innerHTML = v ?? "—";
      const open = this.open.has(stat.key);
      li.querySelector(".map-stat")!.setAttribute("aria-expanded", String(open));
      const box = li.querySelector<HTMLElement>(".map-stat-chart")!;
      box.hidden = !open;
    }
    const young = s && (s.family_age_min ?? 0) < YOUNG_MIN;
    this.el.querySelector(".map-storm-note")!.textContent = young
      ? `First seen under ${YOUNG_MIN} min ago, so no forecast yet.`
      : st.series && st.series.t.length > 1 ? "Rows open their time series along the storm's main line (UTC); dashed ticks are mergers and splits." : "";
    if (st.series !== this.chartSeries) { this.charts.clear(); this.chartSeries = st.series; }
    for (const key of this.open) {
      if (this.folded) break;
      const box = this.el.querySelector<HTMLElement>(`#map-stat-${key}`)!;
      if (!this.charts.has(key) && box.dataset.series !== String(this.serial(st.series))) this.draw(key, box);
    }
    this.mark();
    this.place?.();
  }

  private serials = new WeakMap<Series, number>();
  private nextSerial = 1;
  private serial(s: Series | null): number {
    if (!s) return 0;
    let n = this.serials.get(s);
    if (!n) this.serials.set(s, (n = this.nextSerial++));
    return n;
  }

  private async draw(key: string, box: HTMLElement) {
    const st = this.state, S = st?.series;
    const stat = STATS.find((x) => x.key === key)!;
    box.dataset.series = String(this.serial(S ?? null));
    if (!S || S.t.length < 2) { box.innerHTML = `<p class="muted map-stat-empty">No time series yet: the tracks file is loading or the storm is new.</p>`; return; }
    box.innerHTML = `<p class="muted map-stat-empty">Drawing…</p>`;
    let Plot: typeof PlotNS;
    try { Plot = await loadPlot(); } catch { box.innerHTML = `<p class="muted map-stat-empty">The chart couldn't load.</p>`; return; }
    if (this.state?.series !== S || !this.open.has(key)) { delete box.dataset.series; return; }
    const W = Math.max(200, Math.round(box.clientWidth || this.scroll?.clientWidth || 260));
    const tickFormat = (d: Date) => `${String(d.getUTCHours()).padStart(2, "0")}`;
    const joins = S.joins.filter((t) => t >= S.t[0] && t <= S.t[S.t.length - 1]).map((t) => new Date(t));
    const common = {
      width: W, height: 96, marginTop: 8, marginRight: 10, marginBottom: 20, marginLeft: 40,
      style: { background: "transparent", fontSize: "10px", fontFamily: "inherit", color: MUTED, overflow: "visible" },
      x: { type: "utc" as const, ticks: 4, tickFormat, label: null },
    };
    let fig: (SVGSVGElement | HTMLElement) & PlotNS.Plot;
    let main = "";
    let keys = "";
    if (stat.stack) {
      const long: { t: Date; type: string; share: number }[] = [];
      S.t.forEach((t, i) => {
        const c = S.v.fc[i], m = S.v.fm[i];
        if (!has(c)) return;
        const mm = has(m) ? m : 0;
        long.push({ t: new Date(t), type: "convective", share: c }, { t: new Date(t), type: "mixed", share: mm },
          { t: new Date(t), type: "stratiform", share: Math.max(0, 1 - c - mm) });
      });
      fig = Plot.plot({ ...common,
        y: { domain: [0, 1], ticks: 3, grid: true, label: null, tickFormat: (v: number) => `${Math.round(v * 100)} %` },
        color: { domain: TYPES.map((x) => x.label), range: TYPES.map((x) => x.color) },
        marks: [
          Plot.areaY(long, { x: "t", y: "share", fill: "type", order: TYPES.map((x) => x.label), curve: "step-after", fillOpacity: 0.85 }),
          Plot.ruleX(joins, { stroke: OUTLINE, strokeOpacity: 0.35, strokeDasharray: "2,2" }),
          Plot.tip(long.filter((d) => d.type === "convective"), Plot.pointerX({ x: "t", y: "share",
            title: (d: { t: Date; share: number }) => `${hhmm(+d.t)} UTC\n${Math.round(d.share * 100)} % convective` })),
        ] });
      main = "fc";
      keys = TYPES.map((x) => `<span><i style="background:${x.color}"></i>${x.label}</span>`).join("");
    } else {
      const lines = stat.lines!;
      const data = S.t.map((t, i) => {
        const row: Record<string, unknown> = { t: new Date(t) };
        for (const l of lines) row[l.k] = S.v[l.k]?.[i] ?? null;
        return row;
      });
      const fmtV = (v: number) => (Math.abs(v) >= 100 ? Math.round(v).toLocaleString("en-US") : v.toFixed(Math.abs(v) < 2 ? 2 : 1));
      let domain = stat.domain;
      if (!domain && stat.span) {
        const vals = lines.flatMap((l) => (S.v[l.k] ?? []).filter(has));
        const lo = Math.min(...vals), hi = Math.max(...vals);
        if (vals.length && hi - lo < stat.span) { const mid = (hi + lo) / 2; domain = [mid - stat.span / 2, mid + stat.span / 2]; }
      }
      fig = Plot.plot({ ...common,
        y: { grid: true, ticks: 3, label: null, nice: true, zero: stat.key === "area" || stat.key === "rain" || stat.key === "moving",
          ...(domain ? { domain } : {}) },
        marks: [
          Plot.ruleX(joins, { stroke: OUTLINE, strokeOpacity: 0.35, strokeDasharray: "2,2" }),
          ...lines.map((l) => Plot.line(data, { x: "t", y: l.k, stroke: l.color, strokeWidth: l === lines[0] ? 1.7 : 1.2,
            strokeDasharray: l.dash })),                // a missing number breaks the line
          Plot.tip(data, Plot.pointerX({ x: "t", y: lines[0].k,
            title: (d: Record<string, unknown>) => `${hhmm(+(d.t as Date))} UTC\n` + lines.map((l) => {
              const v = d[l.k] as number | null;
              return `${l.label} ${has(v) ? fmtV(v) : "—"}${stat.unit ? ` ${stat.unit}` : ""}`;
            }).join("\n") })),
        ] });
      main = lines[0].k;
      keys = lines.length > 1 || stat.unit
        ? lines.map((l) => `<span><b style="border-top-color:${l.color};border-top-style:${l.dash ? "dashed" : "solid"}"></b>${l.label}</span>`).join("")
          + (stat.unit ? `<span class="map-stat-unit">${stat.unit}</span>` : "")
        : "";
    }
    const xs = fig.scale("x")!, ys = fig.scale("y")!;
    const now = document.createElement("span");
    now.className = "map-stat-now";
    const dot = document.createElement("span");
    dot.className = "map-stat-dot";
    const plotBox = document.createElement("div");
    plotBox.className = "map-stat-plot";
    plotBox.append(fig, now, dot);
    box.replaceChildren(...(keys ? [Object.assign(document.createElement("p"), { className: "map-stat-keys", innerHTML: keys })] : []), plotBox);
    this.charts.set(key, {
      x: (v) => xs.apply(v) as number | undefined,
      y: (v) => ys.apply(v) as number | undefined,
      main, now, dot,
    });
    now.style.top = `${common.marginTop}px`;
    now.style.height = `${common.height - common.marginTop - common.marginBottom}px`;
    this.mark();
    this.place?.();
  }

  /** The current time on each open chart: a line, and a dot on its first series. */
  private mark() {
    const st = this.state, S = st?.series;
    if (!st || !S) return;
    let i = -1;
    for (let k = 0; k < S.t.length; k++) if (S.t[k] <= st.T + 1e3) i = k;
    const inside = st.T >= S.t[0] - 60e3 && st.T <= S.t[S.t.length - 1] + 60e3;
    for (const c of this.charts.values()) {
      const x = c.x(new Date(st.T));
      const v = i >= 0 ? S.v[c.main]?.[i] : null;
      const y = has(v) ? c.y(v) : undefined;
      c.now.hidden = !inside || x === undefined || !Number.isFinite(x);
      if (!c.now.hidden) c.now.style.left = `${x}px`;
      c.dot.hidden = c.now.hidden || y === undefined || !Number.isFinite(y);
      if (!c.dot.hidden) { c.dot.style.left = `${x}px`; c.dot.style.top = `${y}px`; }
    }
  }
}
