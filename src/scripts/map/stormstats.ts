// A tapped storm's numbers (S12, D42; the Dec 13 round): what each one is, how it reads, and how a
// family's storms add up. Shared by the corner panel (stormpanel.ts), the map (storms.ts) and saved
// images (savestorm.ts), so all three say the same thing.
//
// Ian (Dec 13): the numbers follow the tapped storm's own line by default, so they no longer jump
// between branches (the coast and inland in his Dec 13 loop); "Include splits" adds up the whole
// family instead: every storm split off or merged in. And the echo types gave way to precipitation
// type (the storms are convective by definition), as a 100 % chart in the PT layer's colors.
import { palette } from "./colors";
import type { StormProps } from "./storms";
import { OUTLINE, SELECTED } from "./stormstyle";

export type StatsMode = "line" | "family";
export const STATS_MODE_KEY = "precip-map-storm-splits";

/** One scan's numbers, by key (speed, area, ...): what the panel shows and the series hold. */
export type Values = Record<string, number | null>;

/** MRMS PrecipFlag's classes, as the pipeline groups them (titan.PT_GROUPS) and in the PT layer's legend order. */
export const PT = (() => {
  const items = (palette("precip_flag").legend as { kind: "categorical"; items: { label: string; color: string }[] }).items;
  const color = (label: string, fallback: string) => items.find((i) => i.label === label)?.color ?? fallback;
  return [
    { k: "pt_conv", label: "Convective rain", short: "convective rain", color: color("Convective rain", "#C9A60F") },
    { k: "pt_hail", label: "Rain with hail", short: "rain with hail", color: color("Rain with hail", "#711829") },
    { k: "pt_trop_conv", label: "Tropical convective mix", short: "tropical convective mix", color: color("Tropical convective mix", "#226968") },
    { k: "pt_trop_strat", label: "Tropical stratiform mix", short: "tropical stratiform mix", color: color("Tropical stratiform mix", "#7E8C63") },
    { k: "pt_warm_strat", label: "Warm stratiform rain", short: "warm stratiform rain", color: color("Warm stratiform rain", "#7B93D0") },
    { k: "pt_cold_strat", label: "Cold stratiform rain", short: "cold stratiform rain", color: color("Cold stratiform rain", "#503B91") },
    { k: "pt_snow", label: "Snow", short: "snow", color: color("Snow", "#DEECFB") },
  ];
})();
export const PT_KEYS = PT.map((p) => p.k);

/** The echo types, kept for the old panel (the files still carry them). */
export const TYPES = [
  { k: "fc", label: "convective", color: "#A42B22" },
  { k: "fm", label: "mixed", color: "#A6C1B7" },
  { k: "fs", label: "stratiform", color: "#4F6FC5" },
];

export interface Line { k: string; label: string; color: string; dash?: string }
export interface Stat {
  key: string;
  /** HTML (sub- and superscripts) for the panel; `plain` for a canvas. */
  label: string;
  plain: string;
  value: (v: Values) => string | null;
  lines?: Line[];
  unit?: string;
  domain?: [number, number];
  /** The y axis spans at least this much, so a steady number reads as steady. */
  span?: number;
  /** The y axis starts at 0. */
  zero?: boolean;
  /** A 100 % chart of shares: the echo types, or precipitation type. */
  stack?: "types" | "pt";
}

const has = (v: number | null | undefined): v is number => typeof v === "number" && Number.isFinite(v);
export const fmt = (v: number, d: number) => { const s = Math.abs(v).toFixed(d); return v < 0 && Number(s) !== 0 ? `−${s}` : s; };
const COMPASS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
const compass = (deg: number) => COMPASS[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16];

/** The largest shares first, as words: "64 % convective rain, 30 % rain with hail". */
export function ptText(v: Values, max = 3): string | null {
  const parts = PT.map((p) => [p.short, v[p.k]] as [string, number | null]).filter(([, x]) => has(x) && x >= 0.005)
    .sort((a, b) => b[1]! - a[1]!);
  if (!parts.length) return null;
  const shown = parts.slice(0, max).map(([k, x]) => `${Math.round(100 * x!)} % ${k}`);
  return shown.join(", ") + (parts.length > max ? ", …" : "");
}

/** The panel's rows, in order. `next`: the Dec 13 round (precipitation type in place of echo types). */
export function statList(next: boolean): Stat[] {
  const list: Stat[] = [
    { key: "moving", label: "Moving", plain: "Moving", unit: "km/hr", zero: true,
      value: (v) => (has(v.speed) ? (v.speed >= 1 ? `${has(v.dir) ? `${compass(v.dir)} at ` : ""}${Math.round(v.speed)} km/hr` : "Nearly still") : null),
      lines: [{ k: "speed", label: "speed", color: OUTLINE }] },
    { key: "area", label: "Area", plain: "Area", unit: "km²", zero: true,
      value: (v) => (has(v.area) ? `${Math.round(v.area).toLocaleString("en-US")} km²` : null),
      lines: [{ k: "area", label: "area", color: OUTLINE }, { k: "core", label: "core", color: SELECTED, dash: "3,2" }] },
    { key: "zh", label: "Max Z<sub>h</sub>", plain: "Max Zh", unit: "dBZ", span: 15,
      value: (v) => (has(v.zh) ? `${fmt(v.zh, 1)} dBZ` : null),
      lines: [{ k: "zh", label: "max", color: OUTLINE }] },
    { key: "top", label: "Echo top", plain: "Echo top", unit: "km", span: 5,
      value: (v) => (has(v.top) ? `${fmt(v.top, 1)} km <span class="muted">(18 dBZ)</span>` : null),
      lines: [{ k: "top", label: "highest 18 dBZ", color: OUTLINE }] },
    { key: "cv", label: "C<sub>v</sub>", plain: "Cv", domain: [0, 1],
      value: (v) => (has(v.cv) ? `${v.cv.toFixed(2)} mean${has(v.cvx) ? `, ${v.cvx.toFixed(2)} max` : ""}` : null),
      lines: [{ k: "cv", label: "mean", color: OUTLINE }, { k: "cvx", label: "max", color: SELECTED }] },
    { key: "rain", label: "Rain rate", plain: "Rain rate", unit: "mm/hr", zero: true,
      value: (v) => (has(v.pr) ? `${fmt(v.pr, 1)} mm/hr mean${has(v.prx) ? `, ${fmt(v.prx, 0)} max` : ""}` : null),
      lines: [{ k: "pr", label: "mean", color: OUTLINE }, { k: "prx", label: "max", color: SELECTED }] },
  ];
  if (next) list.push({ key: "ptype", label: "Precip type", plain: "Precip type", stack: "pt", domain: [0, 1], value: (v) => ptText(v) });
  else {
    list.push({ key: "types", label: "Echo types", plain: "Echo types", stack: "types", domain: [0, 1],
      value: (v) => {
        const fs = has(v.fc) ? Math.max(0, 1 - v.fc - (has(v.fm) ? v.fm : 0)) : null;
        const t = ([["convective", v.fc], ["mixed", v.fm], ["stratiform", fs]] as [string, number | null][])
          .filter(([, x]) => has(x) && x >= 0.005).map(([k, x]) => `${Math.round(100 * x!)} % ${k}`).join(", ");
        return t || null;
      } });
  }
  return list;
}

/** A storm file's numbers, by the panel's keys. */
export function propsValues(s: StormProps): Values {
  const p = s as unknown as Record<string, number | undefined>;
  const v: Values = {
    speed: p.speed_kmh ?? null, dir: p.direction_deg ?? null, area: p.area_km2 ?? null, core: p.core_area_km2 ?? null,
    zh: p.max_zh_dbz ?? null, top: p.max_top18_km ?? null, cv: p.mean_cv ?? null, cvx: p.max_cv ?? null,
    pr: p.mean_pr_mmh ?? null, prx: p.max_pr_mmh ?? null, fc: p.frac_convective ?? null, fm: p.frac_mixed ?? null,
  };
  for (const k of PT_KEYS) v[k] = p[k] ?? null;
  return v;
}

/**
 * Several storms at one time as one, for "Include splits" (Ian, Dec 13): areas add up; means are
 * area-weighted; maxima are the highest; shares are area-weighted over the storms that have them;
 * motion is the area-weighted mean velocity. `n` counts the storms.
 */
export function addUp(parts: Values[]): Values {
  const out: Values = { n: parts.length };
  if (!parts.length) return out;
  const w = (v: Values) => (has(v.area) && v.area > 0 ? v.area : 1);
  const sum = (k: string) => {
    const xs = parts.map((p) => p[k]).filter(has);
    return xs.length ? xs.reduce((a, b) => a + b, 0) : null;
  };
  const max = (k: string) => {
    const xs = parts.map((p) => p[k]).filter(has);
    return xs.length ? Math.max(...xs) : null;
  };
  const mean = (k: string) => {
    let a = 0, b = 0;
    for (const p of parts) if (has(p[k])) { a += w(p) * p[k]!; b += w(p); }
    return b > 0 ? a / b : null;
  };
  out.area = sum("area");
  out.core = sum("core");
  out.zh = max("zh");
  out.top = max("top");
  out.cv = mean("cv");
  out.cvx = max("cvx");
  out.pr = mean("pr");
  out.prx = max("prx");
  out.fc = mean("fc");
  out.fm = mean("fm");
  for (const k of PT_KEYS) out[k] = mean(k);
  // motion: the area-weighted mean velocity (east and north parts)
  let vx = 0, vy = 0, ww = 0;
  for (const p of parts) {
    if (!has(p.speed)) continue;
    const d = ((has(p.dir) ? p.dir : 0) * Math.PI) / 180;
    vx += w(p) * p.speed * Math.sin(d);
    vy += w(p) * p.speed * Math.cos(d);
    ww += w(p);
  }
  if (ww > 0) {
    out.speed = Math.hypot(vx, vy) / ww;
    out.dir = ((Math.atan2(vx, vy) * 180) / Math.PI + 360) % 360;
  } else out.speed = out.dir = null;
  return out;
}

/** The value of each key at time T in a series (the scan nearest T, within a minute), or null. */
export function seriesAt(series: { t: number[]; v: Record<string, (number | null)[]> } | null, T: number): Values | null {
  if (!series || !series.t.length) return null;
  let best = -1, gap = Infinity;
  for (let i = 0; i < series.t.length; i++) {
    const g = Math.abs(series.t[i] - T);
    if (g < gap) { gap = g; best = i; }
  }
  if (best < 0 || gap > 60e3) return null;
  const out: Values = {};
  for (const [k, xs] of Object.entries(series.v)) out[k] = xs[best] ?? null;
  return out;
}

/** `first`'s numbers, with any it lacks taken from `rest` (a storm file before Dec 13 has no precipitation type). */
export function fillFrom(first: Values | null, ...rest: (Values | null)[]): Values | null {
  if (!first) return rest.find((r) => r) ?? null;
  const out = { ...first };
  for (const r of rest) {
    if (!r) continue;
    for (const [k, v] of Object.entries(r)) if (!has(out[k]) && has(v)) out[k] = v;
  }
  return out;
}

export const hasValue = has;
