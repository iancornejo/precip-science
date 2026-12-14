// The selected storm's panel (S12): its numbers in the corner (Ian, Dec 6), each of which opens its
// time series over the storm's life (Dec 9: "simple line plots with markers showing the current
// time", several open at once to compare them). The series follow the storm's main line (the tapped
// track, back through its largest parents and on through its largest children; storms.ts); dashed
// ticks mark when its family merged or split. Charts are Observable Plot (D43), loaded the first
// time one opens, so the map itself stays light. Which charts are open is remembered in this browser.
//
// The Dec 13 round (map.yaml's next): the numbers are the tapped storm's own line's, or with "Include
// splits" its whole family added up (stormstats.ts), and precipitation type replaces the echo types.
import type * as PlotNS from "@observablehq/plot";

import { CASING, MERGE, OUTLINE, SPLIT, YOUNG_MIN } from "./stormstyle";
import type { StormProps } from "./storms";
import { hasValue as has, PT, statList, TYPES, type Stat, type StatsMode, type Values } from "./stormstats";
import { vscroll } from "./vscroll";

/**
 * Scan times (ms) along the main line, its numbers at each, and the family's merger and split times;
 * in the Dec 13 round (`events`), its line's, and which each was.
 */
export interface Series { t: number[]; v: Record<string, (number | null)[]>; joins: number[]; events?: { t: number; merge: boolean }[] }

interface PanelState { fam: string; focus: StormProps | null; n: number; T: number; series: Series | null; playing: boolean;
  values: Values | null; mode: StatsMode }

const MUTED = "#6E6259";
const OPEN_KEY = "precip-map-storm-charts";

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const hhmm = (t: number) => new Date(t).toISOString().slice(11, 16);
function duration(min: number): string {
  if (min < 60) return `${Math.round(min)} min`;
  const h = Math.floor(min / 60), m = Math.round(min - 60 * h);
  return m ? `${h} hr ${m} min` : `${h} hr`;
}

/** One time's shares for a 100 % chart: each class's share of their sum (rounding leaves a sum near 1), or null. */
export function shares(S: Series, i: number, kind: "types" | "pt"): { k: string; label: string; color: string; share: number }[] | null {
  if (kind === "types") {
    const c = S.v.fc?.[i], m = S.v.fm?.[i];
    if (!has(c)) return null;
    const mm = has(m) ? m : 0;
    return [{ ...TYPES[0], share: c }, { ...TYPES[1], share: mm }, { ...TYPES[2], share: Math.max(0, 1 - c - mm) }];
  }
  const vals = PT.map((p) => ({ k: p.k, label: p.label, color: p.color, share: S.v[p.k]?.[i] ?? null }));
  const sum = vals.reduce((a, x) => a + (has(x.share) ? x.share : 0), 0);
  if (!(sum > 0)) return null;
  return vals.map((x) => ({ ...x, share: has(x.share) ? x.share / sum : 0 }));
}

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
  private readonly STATS: Stat[];

  /** `onMode`: the Dec 13 round's "Include splits" (none before it). */
  constructor(private el: HTMLElement, private onClose: () => void, private onMode: ((m: StatsMode) => void) | null = null) {
    this.STATS = statList(!!onMode);
    let saved: string[] = [];
    try { saved = JSON.parse(localStorage.getItem(OPEN_KEY) || "[]"); } catch { /* none */ }
    if (onMode && saved.includes("types") && !saved.includes("ptype")) saved.push("ptype");   // the echo types' chart was open
    this.open = new Set(saved.filter((k) => this.STATS.some((s) => s.key === k)));
  }

  /** The charts open in the panel (a saved image starts from them). */
  get openKeys(): string[] {
    return this.STATS.filter((s) => this.open.has(s.key)).map((s) => s.key);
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
    // Dec 13: follow the storm's own line, or add up the whole family (Ian: "split stats")
    const splits = this.onMode
      ? `<label class="map-storm-splits" title="Off: the numbers follow this storm's own line. On: they add up its whole family, every storm split off or merged in."><input type="checkbox" class="map-storm-splits-in"${st.mode === "family" ? " checked" : ""} /><span>Include splits</span></label>`
      : "";
    this.el.innerHTML = `<div class="map-panel-head"><h2 id="map-storm-h">Selected storm</h2><span class="map-panel-btns">`
      + `<button type="button" class="map-btn map-panel-fold"><svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M3 6l5 5 5-5" fill="none" stroke="currentColor" stroke-width="1.8"/></svg></button>`
      + `<button type="button" class="map-btn map-panel-close" aria-label="Close: show all storms" title="Show all storms">×</button></span></div>`
      + `<div class="map-panel-scroll">`
      + `<p class="map-panel-where"><span class="map-storm-name">Storm <span class="map-storm-id">${esc(st.fam)}</span></span><span class="muted map-storm-sub"></span></p>`
      + splits
      + `<ul class="map-stats">${this.STATS.map((s) => `<li data-key="${s.key}">`
        + `<button type="button" class="map-stat" aria-expanded="false" aria-controls="map-stat-${s.key}" title="Its time series">`
        + `<span class="map-stat-k">${chevron}<span>${s.label}</span></span><span class="map-stat-v"></span></button>`
        + `<div id="map-stat-${s.key}" class="map-stat-chart" hidden></div></li>`).join("")}</ul>`
      + `<p class="muted map-storm-note"></p></div>`;
    this.scroll = this.el.querySelector(".map-panel-scroll");
    this.place = vscroll(this.scroll!, this.el);
    this.el.querySelector(".map-panel-close")!.addEventListener("click", () => this.onClose());
    this.el.querySelector<HTMLInputElement>(".map-storm-splits-in")?.addEventListener("change", (e) => {
      this.onMode?.((e.target as HTMLInputElement).checked ? "family" : "line");
    });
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
    const fam = this.onMode && st.mode === "family";
    sub.innerHTML = fam
      ? (st.n ? `Whole family: ${st.n} storm${st.n === 1 ? "" : "s"} now` + (s ? ` · seen ${duration(s.family_age_min ?? 0)}` : "") : "No storm of its family in this scan.")
      : s
        ? `${s.family === s.id ? "" : `Now track <span class="map-storm-id">${esc(s.id)}</span> · `}seen ${duration(s.family_age_min ?? 0)}`
          + (st.n > 1 ? ` · ${st.n} storms in its family now` : "")
        : this.onMode ? "Its line has no storm in this scan: its family's tracks are drawn." : "Not in this scan: its family's tracks are drawn.";
    const splitsIn = this.el.querySelector<HTMLInputElement>(".map-storm-splits-in");
    if (splitsIn) splitsIn.checked = st.mode === "family";
    for (const stat of this.STATS) {
      const li = this.el.querySelector<HTMLElement>(`li[data-key="${stat.key}"]`)!;
      const v = st.values ? stat.value(st.values) : null;
      li.querySelector(".map-stat-v")!.innerHTML = v ?? "—";
      const open = this.open.has(stat.key);
      li.querySelector(".map-stat")!.setAttribute("aria-expanded", String(open));
      const box = li.querySelector<HTMLElement>(".map-stat-chart")!;
      box.hidden = !open;
    }
    const young = s && (s.family_age_min ?? 0) < YOUNG_MIN;
    this.el.querySelector(".map-storm-note")!.textContent = young
      ? `First seen under ${YOUNG_MIN} min ago, so no forecast yet.`
      : !(st.series && st.series.t.length > 1) ? ""
        : !this.onMode ? "Rows open their time series along the storm's main line (UTC); dashed ticks are mergers and splits."
          : fam ? "The whole family, added up: areas summed, means weighted by area, the highest maxima. Rows open their time series (UTC); along their bottom, where its storm's line merged (red) or split (blue)."
            : "The numbers follow this storm's own line, through its largest parent and child at each merger and split. Rows open their time series (UTC); along their bottom, where its line merged (red) or split (blue).";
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
    const stat = this.STATS.find((x) => x.key === key)!;
    box.dataset.series = String(this.serial(S ?? null));
    if (!S || S.t.length < 2) { box.innerHTML = `<p class="muted map-stat-empty">No time series yet: the tracks file is loading or the storm is new.</p>`; return; }
    box.innerHTML = `<p class="muted map-stat-empty">Drawing…</p>`;
    let Plot: typeof PlotNS;
    try { Plot = await loadPlot(); } catch { box.innerHTML = `<p class="muted map-stat-empty">The chart couldn't load.</p>`; return; }
    if (this.state?.series !== S || !this.open.has(key)) { delete box.dataset.series; return; }
    const W = Math.max(200, Math.round(box.clientWidth || this.scroll?.clientWidth || 260));
    const tickFormat = (d: Date) => `${String(d.getUTCHours()).padStart(2, "0")}`;
    const joins = S.joins.filter((t) => t >= S.t[0] && t <= S.t[S.t.length - 1]).map((t) => new Date(t));
    // the Dec 13 round: its line's mergers (red) and splits (blue), small diamonds along the bottom in
    // place of the dashed ticks (a big family's made a barcode)
    const evs = (S.events ?? []).filter((e) => e.t >= S.t[0] && e.t <= S.t[S.t.length - 1]).map((e) => ({ t: new Date(e.t), merge: e.merge }));
    const under = S.events ? [] : [Plot.ruleX(joins, { stroke: OUTLINE, strokeOpacity: 0.35, strokeDasharray: "2,2" })];
    const over = [true, false].map((m) => Plot.dot(evs.filter((e) => e.merge === m), { x: "t", frameAnchor: "bottom", dy: -4,
      symbol: "diamond", r: 3.4, fill: m ? MERGE : SPLIT, stroke: CASING, strokeWidth: 1.1 }));
    const common = {
      width: W, height: 96, marginTop: 8, marginRight: 10, marginBottom: 20, marginLeft: 40,
      style: { background: "transparent", fontSize: "10px", fontFamily: "inherit", color: MUTED, overflow: "visible" },
      x: { type: "utc" as const, ticks: 4, tickFormat, label: null },
    };
    let fig: (SVGSVGElement | HTMLElement) & PlotNS.Plot;
    let main = "";
    let keys = "";
    if (stat.stack) {
      // a 100 % chart: the echo types, or (Dec 13) precipitation type; a scan with none leaves a gap
      const classes = stat.stack === "pt" ? PT.map((p) => ({ label: p.label, color: p.color })) : TYPES.map((x) => ({ label: x.label, color: x.color }));
      const long: { t: Date; type: string; share: number }[] = [];
      const tips: { t: Date; text: string; share: number }[] = [];
      S.t.forEach((t, i) => {
        const sh = shares(S, i, stat.stack!);
        if (!sh) return;
        for (const x of sh) long.push({ t: new Date(t), type: x.label, share: x.share });
        const top = sh.filter((x) => x.share >= 0.005).sort((a, b) => b.share - a.share).slice(0, 3);
        tips.push({ t: new Date(t), share: sh[0].share, text: top.map((x) => `${Math.round(x.share * 100)} % ${x.label.toLowerCase()}`).join("\n") });
      });
      const present = classes.filter((c) => long.some((d) => d.type === c.label && d.share > 0));
      fig = Plot.plot({ ...common,
        y: { domain: [0, 1], ticks: 3, grid: true, label: null, tickFormat: (v: number) => `${Math.round(v * 100)} %` },
        color: { domain: classes.map((x) => x.label), range: classes.map((x) => x.color) },
        marks: [
          Plot.areaY(long, { x: "t", y: "share", fill: "type", order: classes.map((x) => x.label), curve: "step-after", fillOpacity: 0.85 }),
          ...under,
          ...over,
          Plot.tip(tips, Plot.pointerX({ x: "t", y: "share", title: (d: { t: Date; text: string }) => `${hhmm(+d.t)} UTC\n${d.text}` })),
        ] });
      main = stat.stack === "pt" ? "" : "fc";
      keys = (stat.stack === "pt" ? present : classes).map((x) => `<span><i style="background:${x.color}"></i>${x.label}</span>`).join("")
        || `<span class="muted">No precipitation type for these times yet.</span>`;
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
        y: { grid: true, ticks: 3, label: null, nice: true, zero: !!stat.zero,
          ...(domain ? { domain } : {}) },
        marks: [
          ...under,
          ...lines.map((l) => Plot.line(data, { x: "t", y: l.k, stroke: l.color, strokeWidth: l === lines[0] ? 1.7 : 1.2,
            strokeDasharray: l.dash })),                // a missing number breaks the line
          ...over,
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
