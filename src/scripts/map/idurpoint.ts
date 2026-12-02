// A pinned point's precip periods over the 48 hr ending at the ID map's time (Ian, Dec 2): read from the
// hourly QPE and snow-share frames (pipeline/live/idur_job.py), found with the same rules as the map
// (pipeline/live/intensity_duration.py), and placed on the legend's matrix as dots.
import type { FrameStore } from "./frames";
import { codeAt } from "./sample";
import { cell, DURATION_EDGES_H, RATE_EDGES, rainRate, type View } from "./layers";
import type { Dot } from "./legend";

export interface Period { start: number; hours: number; mm: number; rate: number }

const RAIN_HOUR_MM = 0.25;
const GAP_HOURS = 1;

/** Each hour's amount for the view (mm, or null where it's missing), oldest first. */
async function hourly(store: FrameStore, lon: number, lat: number, end: number, view: View, hours: number): Promise<(number | null)[]> {
  const qpe = new Map(store.all("qpe1h").map((f) => [f.t, f]));
  const share = new Map(store.all("snow_share1h").map((f) => [f.t, f]));
  const times = Array.from({ length: hours }, (_, k) => end - (hours - 1 - k) * 3600e3);
  return Promise.all(times.map(async (t) => {
    const q = qpe.get(t);
    if (!q) return null;
    let code: number;
    try { code = await codeAt(q.url, lon, lat); } catch { return null; }
    if (code > 250) return null;                 // missing, no coverage
    const mm = code === 0 ? 0 : rainRate(code);
    if (view === "all" || mm === 0) return mm;
    let s = 0;
    const sf = share.get(t);
    if (sf) {
      try { const sc = await codeAt(sf.url, lon, lat); s = sc <= 250 ? sc / 250 : 0; } catch { s = 0; }
    }
    return view === "snow" ? mm * s : mm * (1 - s);
  }));
}

/** Precip periods: hours of at least 0.25 mm, joined across a single dry hour (which counts toward the duration). */
export function periods(series: (number | null)[]): Period[] {
  const out: Period[] = [];
  let start = -1, last = -1;
  const close = () => {
    let mm = 0;
    for (let i = start; i <= last; i++) mm += series[i] ?? 0;
    const hours = last - start + 1;
    out.push({ start, hours, mm, rate: mm / hours });
  };
  series.forEach((v, i) => {
    if ((v ?? 0) < RAIN_HOUR_MM) return;
    if (start < 0) start = i;
    else if (i - last > GAP_HOURS + 1) { close(); start = i; }
    last = i;
  });
  if (start >= 0) close();
  return out;
}

/** Where a period sits on the matrix, 0-100 across and down (upper-inclusive edges, the top row open). */
function place(p: Period, view: View): { x: number; y: number; code: number } {
  const d = DURATION_EDGES_H, r = RATE_EDGES[view];
  const col = Math.min(3, d.findIndex((e, i) => i > 0 && p.hours <= e) - 1);
  const fx = (p.hours - d[col]) / (d[col + 1] - d[col]);
  let row = 0;
  for (let i = 1; i < 4; i++) if (p.rate > r[i]) row = i;
  const top = row === 3 ? 2 * r[3] : r[row + 1];
  const fy = Math.min(1, (p.rate - r[row]) / (top - r[row]));
  return { x: 25 * (col + Math.max(0.12, Math.min(0.88, fx))), y: 100 - 25 * (row + Math.max(0.15, Math.min(0.85, fy))), code: 1 + 4 * col + row };
}

/** The point's periods as dots, the wettest ringed (as the map shows it), and a line about them. */
export async function pointDots(store: FrameStore, lon: number, lat: number, end: number, view: View, hours = 48):
    Promise<{ dots: Dot[]; note: string } | null> {
  const series = await hourly(store, lon, lat, end, view, hours);
  if (series.every((v) => v === null)) return null;
  const ps = periods(series);
  // The hourly frames come with the windows (pipeline/live/idur_job.py) and stay online 48 hr, so an
  // older window, or the newest while the server is still catching up, may lack some of its hours.
  // Until all its hours are here the point's wettest period may not be the map's, so nothing is ringed
  // and the note says the outlined cell (the map's) can come from hours not shown (Ian, Dec 2).
  const missing = series.filter((v) => v === null).length;
  const gap = missing ? ` The other ${missing} hr ${missing === 1 ? "isn't" : "aren't"} online, so the map's cell (outlined) can come from a period not shown.` : "";
  if (!ps.length) return { dots: [], note: `No precip periods here in the ${missing ? `${hours - missing} hr online` : `${hours} hr`}.${gap}` };
  let k = 0;
  ps.forEach((p, i) => { if (p.mm > ps[k].mm) k = i; });       // ties keep the earlier, as the map does
  const fmt = (p: Period) => `${p.hours} hr, ${p.mm.toFixed(p.mm < 10 ? 1 : 0)} mm (${p.rate.toFixed(1)} mm/hr)`;
  const dots = ps.map((p, i) => {
    const at = place(p, view);
    return { x: at.x, y: at.y, mapped: i === k && !missing, label: `${fmt(p)}: ${cell(at.code, view)?.text ?? ""}` };
  });
  const n = ps.length === 1 ? "1 precip period" : `${ps.length} precip periods`;
  if (missing) return { dots, note: `${n} in the ${hours - missing} hr online here; the wettest: ${fmt(ps[k])}.${gap}` };
  return { dots, note: `${n} here; the mapped one (ringed): ${fmt(ps[k])}.` };
}
