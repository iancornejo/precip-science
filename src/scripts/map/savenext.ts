// Saving, the Dec 13 round (map.yaml's next; Ian: "an overhaul of the entire saving functionality").
//
// What changed from save.ts's drawOverlays, which the map keeps using until the round goes public:
// - The storm layer's saved legend is its time legend (trail colors from 3 hr back to 1 hr ahead,
//   track and forecast, new storms; with a storm tapped, its hour marks, mergers and splits and the
//   storms its numbers count), with the reflectivity under the storms as a small scale. Before, a
//   saved storm loop carried only the composite's dBZ bar.
// - A tapped storm's numbers and their time series go into the image, the ones picked in the save
//   form: over the map, beside it (right of a wide image, under a tall one, for phones), or as a video
//   of their own that plays in step with the map's (Ian, Dec 13).
// - Every layer: the radar sites' key when they're on; ID's matrix marks a cell shown alone; ECCO and
//   the intensity-duration method are credited on the images that use them (main.ts).
import type { Palette } from "./colors";
import type { SiteStatus } from "./radarmarks";
import { iconCanvas } from "./radars";
import {
  ACCENT, card, crosshair, drawLines, drawLogo, font, layout, legendCard, LOGO_H, logoWidth, M,
  PAPER, PAPER_LIGHT, pointCard, RULE, setSpacing, tick, timeCard, UMBER, UMBER_MUTED, type PointInfo, type Scene,
} from "./save";
import { shares } from "./stormpanel";
import { hasValue as has, PT, statList, type Stat, type StatsMode } from "./stormstats";
import type { StormSnapshot } from "./storms";
import { AHEAD_MIN, CASING, MERGE, PAST_MIN, SELECTED, SPLIT, TIME_STOPS, YOUNG_MIN, type EchoMode } from "./stormstyle";

export type Place = "over" | "beside" | "own";
type Rect = { x: number; y: number; w: number; h: number };

/** A tapped storm, as the save form asks for it. */
export interface StormSave {
  keys: string[];                   // the numbers picked, in the panel's order
  charts: boolean;                  // with their time series, or the numbers alone
  place: Place;
  span: [number, number];           // the loop's first and last frame times
  snap: StormSnapshot | null;       // the storm at the frame being drawn (storms.ts snapshot())
  /** the precipitation types the whole series has, fixed at the start so every frame has the same height */
  classes?: string[];
}

/** A pinned point's numbers, as the save form asks for them (Ian, Dec 13: numbers on every save, his pick of them). */
export interface PointSave {
  keys: string[];                   // the layers whose values go in
  charts: boolean;                  // with the histories (convectivity, precipitation rate) of those picked
  place: Place;
}

/** A pinned point's card with only the values and histories picked. */
export function pickPoint(pt: PointInfo, ps: PointSave): PointInfo {
  const k = new Set(ps.keys);
  const h = pt.history;
  return { ...pt, rows: pt.rows.filter((r) => !r.key || k.has(r.key)),
    history: h && ps.charts ? { ...h, conv: k.has("convectivity") ? h.conv : null, rate: k.has("precip_rate") ? h.rate : null } : null };
}

/** What the Dec 13 round adds to a scene. */
export interface Extras {
  /** a pinned point's numbers: which, and where (null: none, or the storm layer) */
  point: PointSave | null;
  /** the color bar (Ian, Dec 13: optional); without it the credits go in the bottom-left corner */
  legend: boolean;
  storms: { selected: boolean; echo: EchoMode; zPal: Palette; mode: StatsMode } | null;
  radars: { counts: { s: SiteStatus; n: number; word: string }[]; who: string } | null;
  isolate: number | null;
  storm: StormSave | null;
}

const STATS = statList(true);
const statOf = (k: string) => STATS.find((s) => s.key === k)!;
const plain = (html: string | null) => (html ?? "—").replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
const hh = (t: number) => String(new Date(t).getUTCHours()).padStart(2, "0");
function dur(min: number): string {
  if (min < 60) return `${Math.round(min)} min`;
  const h = Math.floor(min / 60), m = Math.round(min - 60 * h);
  return m ? `${h} hr ${m} min` : `${h} hr`;
}

/** Text cut to fit maxW, with an ellipsis. */
function fitText(ctx: CanvasRenderingContext2D, text: string, maxW: number): string {
  if (ctx.measureText(text).width <= maxW) return text;
  let s = text;
  while (s.length > 1 && ctx.measureText(`${s}…`).width > maxW) s = s.slice(0, -1);
  return `${s.trimEnd()}…`;
}

/** About n round ticks between lo and hi, and the range widened to them. */
function niceTicks(lo: number, hi: number, n = 3): { lo: number; hi: number; ticks: number[] } {
  const span = hi - lo || Math.abs(hi) || 1;
  const raw = span / n, mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((k) => k * mag).find((k) => k >= raw) ?? 10 * mag;
  const a = Math.floor(lo / step + 1e-9) * step, b = Math.ceil(hi / step - 1e-9) * step;
  const ticks: number[] = [];
  for (let v = a; v <= b + step / 2; v += step) ticks.push(Math.abs(v) < 1e-9 ? 0 : v);
  return { lo: a, hi: b === a ? a + step : b, ticks };
}

// ---------------------------------------------------------------- the storm layer's legend
const LINE_W = 24;

function keyLine(ctx: CanvasRenderingContext2D, x: number, y: number, color: string, dash: boolean, alpha = 1) {
  ctx.save();
  ctx.lineCap = "round";
  ctx.strokeStyle = CASING;
  ctx.lineWidth = 4.4;
  ctx.globalAlpha = alpha;
  ctx.beginPath(); ctx.moveTo(x + 1, y); ctx.lineTo(x + LINE_W - 1, y); ctx.stroke();
  ctx.strokeStyle = color;
  ctx.lineWidth = 2.2;
  if (dash) { ctx.lineCap = "butt"; ctx.setLineDash([3.5, 3]); }
  ctx.beginPath(); ctx.moveTo(x + 1, y); ctx.lineTo(x + LINE_W - 1, y); ctx.stroke();
  ctx.restore();
}

/** A diamond: a paper one with an ink edge, or (Dec 13) a merger's red or a split's blue with a paper rim. */
function diamond(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, stroke: string, fill: string = CASING, width = 1.4) {
  ctx.save();
  ctx.fillStyle = fill;
  ctx.strokeStyle = stroke;
  ctx.lineWidth = width;
  ctx.lineJoin = "round";
  ctx.beginPath(); ctx.moveTo(x, y - r); ctx.lineTo(x + r, y); ctx.lineTo(x, y + r); ctx.lineTo(x - r, y); ctx.closePath();
  if (fill !== CASING) {               // a hairline of ink around the rim, as on the map
    ctx.strokeStyle = "rgba(46,36,29,0.45)";
    ctx.lineWidth = width + 1;
    ctx.stroke();
    ctx.strokeStyle = stroke;
    ctx.lineWidth = width;
  }
  ctx.stroke(); ctx.fill();
  ctx.restore();
}

function outlineKey(ctx: CanvasRenderingContext2D, x: number, y: number, color: string, width: number, alpha = 1) {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = CASING;
  ctx.lineWidth = width + 2;
  ctx.strokeRect(x + 1, y - 5, 14, 10);
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.strokeRect(x + 1, y - 5, 14, 10);
  ctx.restore();
}

/** The storm layer's legend for a saved image (Ian, Dec 13: the dBZ bar alone was lacking). */
export function stormLegendCard(ctx: CanvasRenderingContext2D, title: string, w: number, o: NonNullable<Extras["storms"]>,
  notes: string[] = []): { h: number; draw: (x: number, y: number) => void } {
  const padX = 12, padY = 10, innerW = w - 2 * padX, noteLh = 13.5;
  const noteLines = notes.flatMap((n) => layout(ctx, [{ text: n, font: font(400, 10.5), color: UMBER_MUTED }], innerW));
  const head = layout(ctx, [{ text: title, font: font(600, 14), color: UMBER }], innerW);
  type Key = { w: number; label: string; mark: (x: number, y: number) => void };
  const keys: Key[] = [
    { w: LINE_W, label: "Track", mark: (x, y) => keyLine(ctx, x, y, TIME_STOPS[1][1], false) },
    { w: LINE_W, label: "Forecast", mark: (x, y) => keyLine(ctx, x, y, TIME_STOPS[4][1], true) },
    { w: 16, label: `New, under ${YOUNG_MIN} min`, mark: (x, y) => outlineKey(ctx, x, y, UMBER, 1, 0.45) },
  ];
  if (o.selected) {
    keys.push(
      { w: 12, label: "Each hour", mark: (x, y) => {
        ctx.beginPath(); ctx.arc(x + 6, y, 4, 0, 2 * Math.PI); ctx.fillStyle = CASING; ctx.fill();
        ctx.strokeStyle = TIME_STOPS[2][1]; ctx.lineWidth = 2; ctx.stroke();
      } },
      { w: 12, label: "Merger", mark: (x, y) => diamond(ctx, x + 6, y, 5.2, CASING, MERGE, 1.6) },
      { w: 12, label: "Split", mark: (x, y) => diamond(ctx, x + 6, y, 5.2, CASING, SPLIT, 1.6) },
      { w: 16, label: "Its storm now", mark: (x, y) => outlineKey(ctx, x, y, SELECTED, 2) },
      { w: 16, label: o.mode === "family" ? "Rest of its family, added up too" : "Rest of its family", mark: (x, y) => outlineKey(ctx, x, y, UMBER, 1.3) },
    );
  }
  ctx.font = font(400, 12);
  const placed: { x: number; y: number; k: Key }[] = [];
  let kx = 0, ky = 0;
  for (const k of keys) {
    const iw = k.w + 6 + ctx.measureText(k.label).width;
    if (kx > 0 && kx + iw > innerW) { kx = 0; ky += 19; }
    placed.push({ x: kx, y: ky, k });
    kx += iw + 14;
  }
  const keysH = ky + 15;
  const zL = o.zPal.legend;
  const zH = o.echo !== "off" && zL.kind === "continuous" ? 10 + 15 + 9 + 13 : 0;
  const notesH = noteLines.length ? 8 + noteLines.length * noteLh : 0;
  const h = padY + head.length * 19 + 2 + 10 + 15 + 8 + keysH + zH + 8 + 15 + notesH + padY - 4;
  return {
    h,
    draw(x0, y0) {
      card(ctx, x0, y0, w, h);
      const x = x0 + padX;
      let y = y0 + padY + 13;
      drawLines(ctx, head, x, y, 19);
      y += (head.length - 1) * 19 + 8;
      // the time ramp: minutes from now (−3 hr … now … +1 hr), as the trails are colored
      const span = PAST_MIN + AHEAD_MIN;
      const at = (m: number) => (Math.max(-PAST_MIN, Math.min(AHEAD_MIN, m)) + PAST_MIN) / span;
      const g = ctx.createLinearGradient(x, 0, x + innerW, 0);
      for (const [m, c] of TIME_STOPS) g.addColorStop(at(m), c);
      ctx.fillStyle = g;
      ctx.fillRect(x, y, innerW, 10);
      ctx.strokeStyle = "rgba(46, 36, 29, 0.28)";
      ctx.strokeRect(x + 0.5, y + 0.5, innerW - 1, 9);
      ctx.font = font(400, 11.5);
      ctx.fillStyle = UMBER;
      for (const m of [-PAST_MIN, -60, 0, AHEAD_MIN]) {
        ctx.textAlign = m === -PAST_MIN ? "left" : m === AHEAD_MIN ? "right" : "center";
        ctx.fillText(m === 0 ? "now" : `${m < 0 ? "−" : "+"}${Math.abs(m) / 60} hr`, x + at(m) * innerW, y + 10 + 13);
      }
      ctx.textAlign = "left";
      y += 10 + 15 + 8;
      ctx.font = font(400, 12);
      for (const p of placed) {
        const cy = y + p.y + 6;
        p.k.mark(x + p.x, cy);
        ctx.fillStyle = UMBER;
        ctx.font = font(400, 12);
        ctx.fillText(p.k.label, x + p.x + p.k.w + 6, cy + 4);
      }
      y += keysH;
      if (zH && zL.kind === "continuous") {
        // the reflectivity under the storms, as drawn there (faded by default)
        y += 10;
        ctx.font = font(500, 11.5);
        ctx.fillStyle = UMBER;
        ctx.fillText("Reflectivity", x, y + 2);
        const lw = ctx.measureText("Reflectivity").width;
        ctx.font = font(400, 11.5);
        ctx.fillStyle = UMBER_MUTED;
        ctx.fillText(` (dBZ)${o.echo === "faded" ? ", faded under the storms" : ""}`, x + lw, y + 2);
        y += 6;
        const pos = (v: number) => Math.min(1, Math.max(0, (v - zL.min) / (zL.max - zL.min)));
        const zg = ctx.createLinearGradient(x, 0, x + innerW, 0);
        for (const st of zL.stops) zg.addColorStop(pos(st.v), st.color);
        ctx.fillStyle = PAPER;
        ctx.fillRect(x, y, innerW, 8);
        ctx.globalAlpha = o.echo === "faded" ? 0.45 * 0.9 : 0.9;
        ctx.fillStyle = zg;
        ctx.fillRect(x, y, innerW, 8);
        ctx.globalAlpha = 1;
        ctx.strokeStyle = "rgba(46, 36, 29, 0.22)";
        ctx.strokeRect(x + 0.5, y + 0.5, innerW - 1, 7);
        ctx.font = font(400, 10.5);
        ctx.fillStyle = UMBER_MUTED;
        zL.ticks.forEach((v, i) => {
          ctx.textAlign = i === 0 ? "left" : i === zL.ticks.length - 1 ? "right" : "center";
          ctx.fillText(tick(v), x + pos(v) * innerW, y + 8 + 11);
        });
        ctx.textAlign = "left";
        y += 8 + 13 + 6;
      }
      // no radar coverage
      y += 8;
      ctx.fillStyle = "rgba(46, 36, 29, 0.08)";
      ctx.fillRect(x, y, 12, 12);
      ctx.strokeStyle = "rgba(46, 36, 29, 0.28)";
      ctx.strokeRect(x + 0.5, y + 0.5, 11, 11);
      ctx.font = font(400, 12);
      ctx.fillStyle = UMBER_MUTED;
      ctx.fillText("No radar coverage", x + 18, y + 11);
      y += 12;
      if (noteLines.length) {
        y += 8;
        ctx.fillStyle = RULE;
        ctx.fillRect(x, y - 3, innerW, 1);
        drawLines(ctx, noteLines, x, y + 11, noteLh);
      }
    },
  };
}

/** The radar sites' key, a slim card (any layer with Radars on). */
export function radarKeyCard(ctx: CanvasRenderingContext2D, w: number, r: NonNullable<Extras["radars"]>): { h: number; draw: (x: number, y: number) => void } {
  const padX = 12, innerW = w - 2 * padX;
  ctx.font = font(400, 12);
  type Item = { s: SiteStatus | null; text: string; w: number };
  const items: Item[] = [{ s: null, text: "Radars", w: 0 }, ...r.counts.map((c) => ({ s: c.s, text: `${c.n} ${c.word}`, w: 0 }))];
  for (const it of items) {
    ctx.font = it.s ? font(400, 12) : font(600, 12);
    it.w = (it.s ? 16 : 0) + ctx.measureText(it.text).width;
  }
  const placed: { x: number; y: number; it: Item }[] = [];
  let x = 0, y = 0;
  for (const it of items) {
    if (x > 0 && x + it.w > innerW) { x = 0; y += 18; }
    placed.push({ x, y, it });
    x += it.w + 12;
  }
  ctx.font = font(400, 10.5);
  const who = fitText(ctx, r.who, innerW);
  const h = 8 + y + 16 + 14 + 6;
  return {
    h,
    draw(x0, y0) {
      card(ctx, x0, y0, w, h);
      for (const p of placed) {
        const bx = x0 + padX + p.x, by = y0 + 8 + p.y;
        if (p.it.s) ctx.drawImage(iconCanvas(p.it.s), bx, by, 14, 14);
        ctx.font = p.it.s ? font(400, 12) : font(600, 12);
        ctx.fillStyle = UMBER;
        ctx.fillText(p.it.text, bx + (p.it.s ? 16 : 0), by + 11);
      }
      ctx.font = font(400, 10.5);
      ctx.fillStyle = UMBER_MUTED;
      ctx.fillText(who, x0 + padX, y0 + 8 + y + 16 + 10);
    },
  };
}

// ---------------------------------------------------------------- a tapped storm's numbers and charts
interface CardFit {
  /** the charts' height, overlay px */
  chartH: number;
  /** columns of charts (a wide band under a tall image) */
  cols: number;
}

const HEAD_H = 10 + 18 + 18 + 16 + 4;    // caps line, name, sub line, gap
const TITLE_H = 17, XLAB_H = 13, GAP = 9, ROW_H = 18;

function ptKeysH(ctx: CanvasRenderingContext2D, w: number, present: typeof PT): number {
  ctx.font = font(400, 10.5);
  let x = 0, y = 0;
  for (const p of present) {
    const iw = 13 + ctx.measureText(p.label).width;
    if (x > 0 && x + iw > w) { x = 0; y += 14; }
    x += iw + 10;
  }
  return present.length ? y + 14 + 2 : 0;
}

/** The precipitation types a series has at all. */
export function ptPresent(save: StormSave): typeof PT {
  if (save.classes) return PT.filter((p) => save.classes!.includes(p.k));
  const S = save.snap?.series;
  if (!S) return [];
  return PT.filter((p) => (S.v[p.k] ?? []).some((v) => has(v) && v >= 0.005));
}

/** The card's height for a width and fit (overlay px). */
export function stormCardHeight(ctx: CanvasRenderingContext2D, save: StormSave, w: number, f: CardFit): number {
  const innerW = w - 24;
  const keys = save.keys.filter((k) => STATS.some((s) => s.key === k));
  if (!save.charts || !save.snap?.series || save.snap.series.t.length < 2) return 10 + HEAD_H + keys.length * ROW_H + 10 + (save.charts ? 16 : 0);
  const cols = Math.max(1, f.cols);
  const colW = (innerW - (cols - 1) * 14) / cols;
  const blockH = (k: string) => TITLE_H + f.chartH + (k === "ptype" ? ptKeysH(ctx, colW, ptPresent(save)) : 0) + GAP;
  const perCol: number[] = Array(cols).fill(0);
  keys.forEach((k, i) => { perCol[i % cols] += blockH(k); });
  return 10 + HEAD_H - 6 + Math.max(0, ...perCol) - GAP + XLAB_H + 10;
}

/** Choose the charts' height so the card fits `hMax` (overlay px) where it can: between 34 and 76 px. */
export function fitCard(ctx: CanvasRenderingContext2D, save: StormSave, w: number, hMax: number | null, cols = 1): CardFit {
  let chartH = 58;
  if (hMax !== null) {
    for (chartH = 76; chartH > 34; chartH -= 2) if (stormCardHeight(ctx, save, w, { chartH, cols }) <= hMax) break;
  }
  return { chartH, cols };
}

/** The card: the storm's name, then each number picked, with its time series (Ian, Dec 13). */
export function stormCard(ctx: CanvasRenderingContext2D, save: StormSave, w: number, f: CardFit, framed = true): { h: number; draw: (x: number, y: number) => void } {
  const h = stormCardHeight(ctx, save, w, f);
  const snap = save.snap;
  return {
    h,
    draw(x0, y0) {
      if (framed) card(ctx, x0, y0, w, h);
      const padX = 12, innerW = w - 2 * padX, x = x0 + padX;
      let y = y0 + 10 + 9;
      setSpacing(ctx, "1.6px");
      ctx.font = font(600, 10.5);
      ctx.fillStyle = ACCENT;
      ctx.fillText("SELECTED STORM", x, y);
      const modeText = snap?.mode === "family" ? "WHOLE FAMILY" : "ITS LINE";
      ctx.fillStyle = UMBER_MUTED;
      ctx.textAlign = "right";
      ctx.fillText(modeText, x + innerW, y);
      ctx.textAlign = "left";
      setSpacing(ctx, "0px");
      y += 18;
      ctx.font = font(600, 14);
      ctx.fillStyle = UMBER;
      ctx.fillText(fitText(ctx, `Storm ${snap?.fam ?? ""}`, innerW), x, y);
      y += 17;
      ctx.font = font(400, 11.5);
      ctx.fillStyle = UMBER_MUTED;
      const s = snap?.focus;
      const sub = !snap ? "" : snap.mode === "family"
        ? (snap.n ? `${snap.n} storm${snap.n === 1 ? "" : "s"} in its family now, added up` : "No storm of its family now")
        : s ? `${s.family === s.id ? "" : `Track ${s.id} · `}seen ${dur(s.family_age_min ?? 0)}${snap.n > 1 ? ` · ${snap.n} in its family now` : ""}`
          : "Its line has no storm now";
      ctx.fillText(fitText(ctx, sub, innerW), x, y);
      y += 4 + 12;
      const keys = save.keys.filter((k) => STATS.some((st) => st.key === k));
      const v = snap?.values ?? null;
      const S = snap?.series ?? null;
      if (!save.charts || !S || S.t.length < 2) {
        // the numbers alone
        for (const k of keys) {
          const st = statOf(k);
          ctx.font = font(400, 12);
          ctx.fillStyle = UMBER_MUTED;
          ctx.fillText(st.plain, x, y);
          ctx.font = font(500, 12.5);
          ctx.fillStyle = UMBER;
          ctx.textAlign = "right";
          ctx.fillText(fitText(ctx, plain(v ? st.value(v) : null), innerW - 84), x + innerW, y);
          ctx.textAlign = "left";
          y += ROW_H;
        }
        if (save.charts) {
          ctx.font = font(400, 11);
          ctx.fillStyle = UMBER_MUTED;
          ctx.fillText("No time series yet: the tracks file is loading or the storm is new.", x, y);
        }
        return;
      }
      const cols = Math.max(1, f.cols);
      const colW = (innerW - (cols - 1) * 14) / cols;
      const t0 = Math.min(S.t[0], save.span[0]), t1 = Math.max(S.t[S.t.length - 1], save.span[1]);
      const present = ptPresent(save);
      const colY: number[] = Array(cols).fill(y);
      const lastInCol = new Map<number, number>();
      keys.forEach((_, i) => lastInCol.set(i % cols, i));
      keys.forEach((k, i) => {
        const c = i % cols, cx = x + c * (colW + 14);
        let cy = colY[c];
        const st = statOf(k);
        // title: the label, and its value now
        ctx.font = font(600, 12);
        ctx.fillStyle = UMBER;
        ctx.fillText(st.plain, cx, cy + 10);
        const lw = ctx.measureText(st.plain).width;
        ctx.font = font(400, 12);
        ctx.textAlign = "right";
        ctx.fillText(fitText(ctx, plain(v ? st.value(v) : null), colW - lw - 10), cx + colW, cy + 10);
        ctx.textAlign = "left";
        cy += TITLE_H;
        const xl = lastInCol.get(c) === i;             // the hours under the last chart of a column
        drawChart(ctx, st, S, cx, cy, colW, f.chartH, snap!.T, t0, t1, xl);
        cy += f.chartH + (xl ? XLAB_H : 0);
        if (k === "ptype" && present.length) {
          ctx.font = font(400, 10.5);
          let kx = 0, ky = cy + 4;
          for (const p of present) {
            const iw = 13 + ctx.measureText(p.label).width;
            if (kx > 0 && kx + iw > colW) { kx = 0; ky += 14; }
            ctx.fillStyle = p.color;
            ctx.fillRect(cx + kx, ky, 9, 9);
            ctx.strokeStyle = "rgba(46, 36, 29, 0.3)";
            ctx.strokeRect(cx + kx + 0.5, ky + 0.5, 8, 8);
            ctx.fillStyle = UMBER_MUTED;
            ctx.fillText(p.label, cx + kx + 13, ky + 8.5);
            kx += iw + 10;
          }
          cy += ptKeysH(ctx, colW, present);
        }
        colY[c] = cy + GAP;
      });
    },
  };
}

/** One time series: lines (or a 100 % chart), mergers and splits as dashed ticks, now in red. */
function drawChart(ctx: CanvasRenderingContext2D, stat: Stat, S: NonNullable<StormSnapshot["series"]>, x: number, y: number,
  w: number, h: number, T: number, t0: number, t1: number, xLabels: boolean) {
  const L = 30;
  const px = x + L, pw = Math.max(20, w - L - 2);
  const sx = (t: number) => px + ((t - t0) / Math.max(1, t1 - t0)) * pw;
  ctx.fillStyle = PAPER_LIGHT;
  ctx.fillRect(px, y, pw, h);
  // the y range
  let lo = 0, hi = 1, yt: number[] = [0, 0.5, 1];
  const lines = stat.lines ?? [];
  if (!stat.stack) {
    const vals = lines.flatMap((l) => (S.v[l.k] ?? []).filter(has));
    if (stat.domain) { [lo, hi] = stat.domain; }
    else if (vals.length) {
      lo = Math.min(...vals); hi = Math.max(...vals);
      if (stat.zero) lo = Math.min(0, lo);
      if (stat.span && hi - lo < stat.span) { const mid = (hi + lo) / 2; lo = mid - stat.span / 2; hi = mid + stat.span / 2; }
    }
    const n = niceTicks(lo, hi, h >= 52 ? 3 : 2);
    if (!stat.domain) { lo = n.lo; hi = n.hi; }
    yt = n.ticks.filter((v) => v >= lo - 1e-9 && v <= hi + 1e-9);
  }
  const sy = (v: number) => y + h - ((v - lo) / Math.max(1e-9, hi - lo)) * h;
  ctx.save();
  ctx.beginPath(); ctx.rect(px, y, pw, h); ctx.clip();
  // each UTC hour, faintly
  ctx.strokeStyle = "rgba(46, 36, 29, 0.08)";
  ctx.lineWidth = 1;
  for (let t = Math.ceil(t0 / 3600e3) * 3600e3; t <= t1; t += 3600e3) { ctx.beginPath(); ctx.moveTo(sx(t), y); ctx.lineTo(sx(t), y + h); ctx.stroke(); }
  let none = !!stat.stack;
  if (stat.stack) {
    // a 100 % chart, step by step (precipitation type, Dec 13)
    for (let i = 0; i < S.t.length; i++) {
      const sh = shares(S, i, stat.stack);
      if (!sh) continue;
      none = false;
      const xa = sx(S.t[i]), xb = sx(i + 1 < S.t.length ? Math.min(S.t[i + 1], S.t[i] + 6 * 60e3) : S.t[i] + 2 * 60e3);
      let cum = 0;
      for (const p of sh) {
        if (p.share <= 0) continue;
        ctx.fillStyle = p.color;
        ctx.globalAlpha = 0.88;
        ctx.fillRect(xa, sy(cum + p.share), Math.max(0.6, xb - xa + 0.4), sy(cum) - sy(cum + p.share));
        cum += p.share;
      }
      ctx.globalAlpha = 1;
    }
  } else {
    ctx.strokeStyle = "rgba(46, 36, 29, 0.10)";
    for (const v of yt) { ctx.beginPath(); ctx.moveTo(px, sy(v)); ctx.lineTo(px + pw, sy(v)); ctx.stroke(); }
    lines.forEach((l, li) => {
      ctx.strokeStyle = l.color;
      ctx.lineWidth = li === 0 ? 1.7 : 1.2;
      ctx.setLineDash(l.dash ? l.dash.split(",").map(Number) : []);
      ctx.lineJoin = "round";
      let open = false;
      ctx.beginPath();
      S.t.forEach((t, i) => {
        const v = S.v[l.k]?.[i];
        if (!has(v)) { open = false; return; }
        if (open) ctx.lineTo(sx(t), sy(v)); else { ctx.moveTo(sx(t), sy(v)); open = true; }
      });
      ctx.stroke();
      ctx.setLineDash([]);
    });
  }
  if (none) {
    ctx.font = font(400, 10.5);
    ctx.fillStyle = UMBER_MUTED;
    ctx.textAlign = "center";
    ctx.fillText("No precipitation type for these times yet", px + pw / 2, y + h / 2 + 3.5);
    ctx.textAlign = "left";
  }
  // mergers and splits: its line's, red and blue along the bottom (Dec 13, second look), or dashed ticks
  if (S.events) {
    for (const e of S.events) if (e.t >= t0 && e.t <= t1) diamond(ctx, sx(e.t), y + h - 5, 3.6, CASING, e.merge ? MERGE : SPLIT, 1.6);
  } else {
    ctx.strokeStyle = "rgba(46, 36, 29, 0.4)";
    ctx.setLineDash([2, 2]);
    for (const t of S.joins) if (t >= t0 && t <= t1) { ctx.beginPath(); ctx.moveTo(sx(t) + 0.5, y); ctx.lineTo(sx(t) + 0.5, y + h); ctx.stroke(); }
    ctx.setLineDash([]);
  }
  ctx.restore();
  ctx.strokeStyle = RULE;
  ctx.lineWidth = 1;
  ctx.strokeRect(px + 0.5, y + 0.5, pw - 1, h - 1);
  // y labels
  ctx.font = font(400, 9.5);
  ctx.fillStyle = UMBER_MUTED;
  ctx.textAlign = "right";
  const yl = stat.stack ? [0, 0.5, 1] : yt;
  for (const v of yl) {
    const label = stat.stack ? `${Math.round(v * 100)}%` : Math.abs(v) >= 1000 ? `${Math.round(v / 1000)}k` : tick(v);
    ctx.fillText(label, px - 4, Math.min(y + h, Math.max(y + 7, sy(v) + 3)));
  }
  ctx.textAlign = "left";
  // a small key for two lines
  if (lines.length > 1) {
    ctx.font = font(400, 9.5);
    let kx = px + 5;
    const ky = y + 9;
    for (const l of lines) {
      const tw = ctx.measureText(l.label).width;
      ctx.fillStyle = "rgba(247, 242, 232, 0.85)";
      ctx.fillRect(kx - 2, ky - 8, 16 + tw + 4, 11);
      ctx.strokeStyle = l.color;
      ctx.lineWidth = 1.6;
      ctx.setLineDash(l.dash ? l.dash.split(",").map(Number) : []);
      ctx.beginPath(); ctx.moveTo(kx, ky - 3); ctx.lineTo(kx + 12, ky - 3); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = UMBER_MUTED;
      ctx.fillText(l.label, kx + 15, ky);
      kx += 16 + tw + 10;
    }
  }
  // now
  if (T >= t0 - 60e3 && T <= t1 + 60e3) {
    const xn = Math.min(px + pw, Math.max(px, sx(T)));
    ctx.strokeStyle = ACCENT;
    ctx.lineWidth = 1.4;
    ctx.beginPath(); ctx.moveTo(xn, y); ctx.lineTo(xn, y + h); ctx.stroke();
    if (!stat.stack && lines.length) {
      let i = -1;
      for (let k = 0; k < S.t.length; k++) if (S.t[k] <= T + 1e3) i = k;
      const v = i >= 0 ? S.v[lines[0].k]?.[i] : null;
      if (has(v)) {
        ctx.beginPath(); ctx.arc(xn, sy(v), 3, 0, 2 * Math.PI);
        ctx.fillStyle = ACCENT; ctx.fill();
        ctx.strokeStyle = PAPER_LIGHT; ctx.lineWidth = 1.2; ctx.stroke();
      }
    }
  }
  // the hours along the bottom
  if (xLabels) {
    const hours: number[] = [];
    for (let t = Math.ceil(t0 / 3600e3) * 3600e3; t <= t1; t += 3600e3) hours.push(t);
    const stepH = Math.max(1, Math.ceil(hours.length / Math.max(1, Math.floor(pw / 34))));
    ctx.font = font(400, 9.5);
    ctx.fillStyle = UMBER_MUTED;
    ctx.textAlign = "center";
    const utcW = ctx.measureText("UTC").width;
    for (const t of hours) {
      if (stepH > 1 && new Date(t).getUTCHours() % stepH) continue;
      if (sx(t) > px + pw - utcW - 12) continue;          // leave the corner to "UTC"
      ctx.fillText(hh(t), sx(t), y + h + 10);
    }
    ctx.textAlign = "right";
    ctx.fillText("UTC", px + pw, y + h + 10);
    ctx.textAlign = "left";
  }
}

// ---------------------------------------------------------------- the corner mark
/**
 * The logo and "Experimental and unofficial. Not a forecast or warning." in the bottom-right corner,
 * right-aligned, with no box (Ian, Dec 13: "just have it watermarked"); a paper glow keeps them legible
 * over the map. The credits moved to the foot of the legend card.
 */
function watermark(ctx: CanvasRenderingContext2D, notice: string): { w: number; h: number; draw: (right: number, bottom: number) => void } {
  ctx.font = font(500, 11);
  const nw = ctx.measureText(notice).width;
  const lw = logoWidth(ctx);
  const w = Math.max(lw, nw), h = LOGO_H + 4 + 12;
  return {
    w, h,
    draw(right, bottom) {
      const top = bottom - h;
      ctx.save();
      ctx.shadowColor = "rgba(243, 236, 222, 0.95)";
      for (const blur of [6, 3]) {                     // twice: a firmer glow
        ctx.shadowBlur = blur;
        drawLogo(ctx, right - lw, top);
        ctx.font = font(500, 11);
        ctx.fillStyle = UMBER;
        ctx.textAlign = "right";
        ctx.fillText(notice, right, bottom - 2);
        ctx.textAlign = "left";
      }
      ctx.restore();
    },
  };
}

// ---------------------------------------------------------------- where things go
export interface Plan {
  w: number; h: number;             // output px
  u: number;                        // output px per overlay px
  map: Rect;                        // where the map image goes (output px): all of it
  cssW: number;                     // the map's width in CSS px (widened, for "beside")
  extend: number;                   // beside: the CSS px added to the map's right, where the numbers go
}

/**
 * "Beside the map" (Ian, Dec 13): the map is widened while it's saved, and the storm's numbers go over
 * the new part. A phone's map doubles ("extend the map to double the x and then putting the stats over
 * it"; a tall image with the numbers under it read badly); a wide screen's gains a column.
 */
export const extensionFor = (css: { w: number; h: number }) => (css.w < css.h * 0.95 ? Math.round(css.w) : 340);

/**
 * The output's size: the (widened) map at most `cap` px on its long side, never beyond the screen's own
 * pixels (`dpr`); overlays keep at least CSS size (u >= 1), as before, so a small GIF stays readable.
 */
export function plan(dpr: number, css: { w: number; h: number }, cap: number, extend = 0): Plan {
  const even = (v: number) => Math.max(2, 2 * Math.round(v / 2));
  const k = Math.min(dpr, cap / Math.max(css.w, css.h));
  const w = even(css.w * k), h = even(css.h * k);
  return { w, h, u: Math.max(1, w / css.w), map: { x: 0, y: 0, w, h }, cssW: css.w, extend };
}

/** Lines of small text with a paper glow, no box: the credits when there's no color bar. */
function glowLines(ctx: CanvasRenderingContext2D, notes: string[], maxW: number): { h: number; draw: (x: number, bottom: number) => void } {
  const lines = notes.flatMap((n) => layout(ctx, [{ text: n, font: font(500, 10.5), color: UMBER }], maxW));
  const lh = 13.5, h = lines.length * lh;
  return {
    h,
    draw(x, bottom) {
      ctx.save();
      ctx.shadowColor = "rgba(243, 236, 222, 0.95)";
      for (const blur of [6, 3]) {
        ctx.shadowBlur = blur;
        drawLines(ctx, lines, x, bottom - h + 10, lh);
      }
      ctx.restore();
    },
  };
}

/** The overlays on the map, and a tapped storm's numbers over it or over its widened part. */
export function compose(out: HTMLCanvasElement, p: Plan, s: Scene, x: Extras) {
  const ctx = out.getContext("2d")!;
  const u = p.u, k = p.map.w / p.cssW;
  const vw = p.map.w / u, vh = p.map.h / u;
  ctx.save();
  ctx.setTransform(u, 0, 0, u, p.map.x, p.map.y);
  ctx.textAlign = "left";
  if (s.point) crosshair(ctx, (s.point.x * k) / u, (s.point.y * k) / u);
  const legendW = Math.min(x.storms ? 300 : 290, vw - 2 * M);
  const [notice, ...credits] = s.notes;
  const mark = watermark(ctx, notice);
  const wide = M + legendW + 12 + mark.w + M <= vw;
  const time = timeCard(ctx, s, vw - 2 * M, !wide);
  time.draw(M, M);
  let legendTop: number;
  if (!x.legend) {
    // no color bar (Ian, Dec 13): the credits as small lines in the bottom-left corner
    const g = glowLines(ctx, wide ? credits : s.notes, Math.min(wide ? vw - 3 * M - mark.w : vw - 2 * M, 520));
    legendTop = vh - M - g.h;
    g.draw(M, vh - M);
    if (wide) mark.draw(vw - M, vh - M);
  } else if (wide) {
    // the credits at the foot of the legend card, the logo and notice as a mark in the corner (Dec 13)
    const legend = x.storms ? stormLegendCard(ctx, s.title, legendW, x.storms, credits) : legendCard(ctx, s.palette, s.title, legendW, credits, x.isolate);
    legendTop = vh - M - legend.h;
    legend.draw(M, legendTop);
    mark.draw(vw - M, vh - M);
  } else {
    // narrow (phones): the logo joins the time card and the notes the legend's card (Ian, Nov 27)
    ctx.font = font(400, 10.5);
    const notesW = Math.max(0, ...s.notes.map((n) => ctx.measureText(n).width));
    const lw = Math.min(vw - 2 * M, Math.max(legendW, notesW + 24));
    const legend = x.storms ? stormLegendCard(ctx, s.title, lw, x.storms, s.notes) : legendCard(ctx, s.palette, s.title, lw, s.notes, x.isolate);
    legendTop = vh - M - legend.h;
    legend.draw(M, legendTop);
  }
  if (x.radars) {
    const rk = radarKeyCard(ctx, legendW, x.radars);
    rk.draw(M, legendTop - 8 - rk.h);
  }
  // the numbers: a tapped storm's or a pinned point's, over the map or over its widened part
  const place = x.storm?.snap ? x.storm.place : s.point && x.point ? x.point.place : null;
  if (place === "over" || place === "beside") {
    let cw: number, cx: number, top: number;
    if (place === "beside" && p.extend > 0) {
      // over the widened part, right of the view the reader framed
      cw = Math.max(220, (p.extend * k) / u - 2 * M);
      cx = vw - M - cw;
      top = M;
    } else {
      cw = Math.min(300, vw - 2 * M);
      cx = vw >= 640 ? vw - M - cw : M;
      top = vw >= 640 ? M : M + time.h + 8;
    }
    const bottom = wide ? vh - M - mark.h - 10 : legendTop - 8;
    if (x.storm?.snap) stormCard(ctx, x.storm, cw, fitCard(ctx, x.storm, cw, bottom - top)).draw(cx, top);
    else if (s.point && x.point) pointCard(ctx, pickPoint(s.point, x.point), s.t, Math.min(cw, 340)).draw(place === "beside" ? vw - M - Math.min(cw, 340) : cx, top);
  }
  ctx.restore();
}

// ---------------------------------------------------------------- the charts as a video of their own
export const PAGE_W = 360;          // overlay px: a phone's width

/** The page's numbers: a tapped storm's, or a pinned point's (the scene's). */
type PageSubject = { storm: StormSave } | { point: PointSave };

/** The chart page's height (overlay px). */
export function pageHeight(ctx: CanvasRenderingContext2D, sub: PageSubject, s: Scene): number {
  const f: CardFit = { chartH: 66, cols: 1 };
  const lines = s.notes.flatMap((n) => layout(ctx, [{ text: n, font: font(400, 10.5), color: UMBER_MUTED }], PAGE_W - 2 * M));
  const cardH = "storm" in sub ? stormCardHeight(ctx, sub.storm, PAGE_W - 2 * M, f)
    : s.point ? pointCard(ctx, pickPoint(s.point, sub.point), s.t, PAGE_W - 2 * M).h : 0;
  return M + LOGO_H + 8 + 36 + 8 + cardH + 8 + lines.length * 13.5 + M;
}

/** A page of the numbers alone (a storm's or a point's), frame by frame in step with the map's video (Ian, Dec 13). */
export function composePage(out: HTMLCanvasElement, u: number, s: Scene, sub: PageSubject) {
  const ctx = out.getContext("2d")!;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = PAPER;
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.save();
  ctx.setTransform(u, 0, 0, u, 0, 0);
  ctx.textAlign = "left";
  const W = PAGE_W - 2 * M;
  let y = M;
  drawLogo(ctx, M, y);
  y += LOGO_H + 8;
  ctx.font = font(600, 15);
  ctx.fillStyle = UMBER;
  ctx.fillText(s.time, M, y + 14);
  ctx.font = font(400, 13);
  ctx.fillStyle = UMBER_MUTED;
  ctx.fillText(s.local, M, y + 32);
  y += 36 + 8;
  const f: CardFit = { chartH: 66, cols: 1 };
  const sc = "storm" in sub ? stormCard(ctx, sub.storm, W, f) : s.point ? pointCard(ctx, pickPoint(s.point, sub.point), s.t, W) : null;
  sc?.draw(M, y);
  y += (sc?.h ?? 0) + 8;
  const lines = s.notes.flatMap((n) => layout(ctx, [{ text: n, font: font(400, 10.5), color: UMBER_MUTED }], W));
  drawLines(ctx, lines, M, y + 10, 13.5);
  ctx.restore();
}
