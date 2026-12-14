// Saving the map: a PNG of the frame on screen, or the loop as a video (MP4, or WebM where the
// browser can't make H.264) or a GIF. Everything happens in the reader's browser.
//
// main.ts draws the map's own canvas into an output canvas; this file draws what a saved image
// needs on top of it, kept to the corners so the map stays clear (Ian, Nov 27): the time top left,
// the color bar bottom left, the logo bottom right with the lines a copy must carry (unofficial,
// not endorsed by NOAA, OpenStreetMap), and, if asked, the pinned point's values and history.
// Sizes are in "overlay pixels", which match CSS pixels on screen and never get smaller than that,
// so the text stays readable in a small GIF. The encoders load only when a loop is saved.
import type { Palette } from "./colors";
import { cssColor } from "./colors";
import { formatNumber, getPrecipUnits, inchText } from "./layers";
import type { Series } from "./panel";
import { utcClock } from "./timefmt";
import { DROP_DOME, DROP_VIEWBOX, DROP_WAVE } from "../../lib/dropmark";

export const PAPER_CARD = "rgba(247, 242, 232, 0.95)";
export const PAPER = "#F3ECDE";
export const PAPER_LIGHT = "#F7F2E8";
export const UMBER = "#2E241D";
export const UMBER_MUTED = "#66574A";
export const ACCENT = "#A3352A";
export const RULE = "rgba(46, 36, 29, 0.24)";
export const RULE_STRONG = "rgba(46, 36, 29, 0.38)";
const FAMILY = 'Geom, system-ui, -apple-system, "Segoe UI", sans-serif';
export const font = (weight: number, px: number) => `${weight} ${px}px ${FAMILY}`;
export const M = 12;                // margin, overlay px

export interface PointInfo {
  x: number; y: number;             // map CSS px
  where: string;                    // "41.60° N, 95.80° W"
  place?: string | null;            // the place search's name for it ("Fort Collins, CO"), on a line above
  rows: { label: string; text: string; muted: boolean; swatch: string | null; note: string | null; at: number | null; key?: string }[];
  /** Dec 13: either history can be left out (the save form's picks) */
  history: { conv: Series | null; rate: Series | null; t0: number; t1: number; windowLabel: string; convPal: Palette } | null;
}

export interface Scene {
  title: string;                    // the color bar's title: "Echo type (ECCO)"
  time: string;                     // "Nov 25, 2026, 17:50 UTC"
  local: string;                    // "10:50 AM MST"
  t: number;
  palette: Palette;
  notes: string[];                  // the small lines under the logo
  point: PointInfo | null;
}

/** Output size for a map canvas of w × h device px: at most `cap` px on the long side, even (H.264). */
export function outputSize(w: number, h: number, cap: number): { w: number; h: number } {
  const k = Math.min(1, cap / Math.max(w, h));
  const even = (v: number) => Math.max(2, 2 * Math.round((v * k) / 2));
  return { w: even(w), h: even(h) };
}

export async function loadFonts() {
  try {
    await Promise.all([document.fonts.load(font(400, 12)), document.fonts.load(font(600, 12))]);
  } catch { /* the fallback fonts will do */ }
}

// ---------------------------------------------------------------- text helpers
export type Run = { text: string; font: string; color: string };

/** Lay runs of text out in lines no wider than maxW; words never split. */
export function layout(ctx: CanvasRenderingContext2D, runs: Run[], maxW: number): { x: number; run: Run; text: string }[][] {
  const lines: { x: number; run: Run; text: string }[][] = [[]];
  let x = 0;
  for (const run of runs) {
    ctx.font = run.font;
    for (const word of run.text.match(/[^ ]+ *| +/g) ?? []) {      // words keep their trailing spaces; no-break spaces hold
      const w = ctx.measureText(word).width;
      const trimmed = ctx.measureText(word.trimEnd()).width;
      if (x > 0 && x + trimmed > maxW) {
        lines.push([]);
        x = 0;
        if (!word.trim()) continue;
      }
      lines[lines.length - 1].push({ x, run, text: word });
      x += w;
    }
  }
  // a separator never ends or starts a line
  for (const line of lines) {
    while (line.length && line[line.length - 1].text.trim() === "·") line.pop();
    if (line.length && line[0].text.trim() === "·") {
      const dx = line[1] ? line[1].x - line[0].x : 0;
      line.shift();
      for (const p of line) p.x -= dx;
    }
  }
  return lines;
}

export function drawLines(ctx: CanvasRenderingContext2D, lines: ReturnType<typeof layout>, x: number, y: number, lh: number) {
  ctx.textBaseline = "alphabetic";
  lines.forEach((line, i) => {
    for (const p of line) {
      ctx.font = p.run.font;
      ctx.fillStyle = p.run.color;
      ctx.fillText(p.text, x + p.x, y + i * lh);
    }
  });
}

export function lineWidth(ctx: CanvasRenderingContext2D, line: { x: number; run: Run; text: string }[]): number {
  const last = line[line.length - 1];
  if (!last) return 0;
  ctx.font = last.run.font;
  return last.x + ctx.measureText(last.text.trimEnd()).width;
}

export function card(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number) {
  ctx.fillStyle = PAPER_CARD;
  ctx.fillRect(x, y, w, h);
  ctx.strokeStyle = RULE_STRONG;
  ctx.lineWidth = 1;
  ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
}

export function setSpacing(ctx: CanvasRenderingContext2D, v: string) {
  if ("letterSpacing" in ctx) (ctx as unknown as { letterSpacing: string }).letterSpacing = v;
}

export const tick = (v: number) => formatNumber(v, Number.isInteger(v) || Math.abs(v) >= 100 ? 0 : Number.isInteger(v * 10) ? 1 : 2);

// ---------------------------------------------------------------- the pieces
// The drop mark and "precip.science", 20 px tall.
const MARK_H = 17, MARK_W = (MARK_H * DROP_VIEWBOX.w) / DROP_VIEWBOX.h, LOGO_GAP = 7;
export const LOGO_H = 20;

export function logoWidth(ctx: CanvasRenderingContext2D): number {
  ctx.font = font(600, 15);
  return MARK_W + LOGO_GAP + ctx.measureText("precip.science").width;
}

/** The logo with its top-left corner at (x, y). */
export function drawLogo(ctx: CanvasRenderingContext2D, x: number, y: number) {
  const k = MARK_H / DROP_VIEWBOX.h;
  ctx.save();
  ctx.translate(x, y + 1);
  ctx.scale(k, k);
  ctx.translate(-DROP_VIEWBOX.x, -DROP_VIEWBOX.y);       // the mark, from its SVG paths
  ctx.fillStyle = DROP_DOME.fill;
  ctx.fill(new Path2D(DROP_DOME.d));
  ctx.strokeStyle = DROP_WAVE.stroke;
  ctx.lineWidth = DROP_WAVE.width;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.stroke(new Path2D(DROP_WAVE.d));
  ctx.restore();
  ctx.textBaseline = "alphabetic";
  ctx.font = font(600, 15);
  ctx.fillStyle = UMBER;
  ctx.fillText("precip.science", x + MARK_W + LOGO_GAP, y + 14);
}

/** The time; with `logo`, the logo too: beside the time if it fits, else under it. */
export function timeCard(ctx: CanvasRenderingContext2D, s: Scene, maxW: number, logo: boolean): { w: number; h: number; draw: (x: number, y: number) => void } {
  const padX = 12, padY = 9, gap = 18;
  ctx.font = font(600, 15);
  const w1 = ctx.measureText(s.time).width;
  ctx.font = font(400, 13);
  const w2 = ctx.measureText(s.local).width;
  const tw = Math.max(w1, w2), lw = logo ? logoWidth(ctx) : 0;
  const beside = logo && tw + gap + lw + 2 * padX <= maxW;
  const w = (beside ? tw + gap + lw : Math.max(tw, lw)) + 2 * padX;
  const h = 2 * padY + 36 + (logo && !beside ? LOGO_H + 6 : 0);
  return {
    w, h,
    draw(x, y) {
      card(ctx, x, y, w, h);
      ctx.textBaseline = "alphabetic";
      ctx.font = font(600, 15);
      ctx.fillStyle = UMBER;
      ctx.fillText(s.time, x + padX, y + padY + 14);
      ctx.font = font(400, 13);
      ctx.fillStyle = UMBER_MUTED;
      ctx.fillText(s.local, x + padX, y + padY + 32);
      if (logo) {
        if (beside) drawLogo(ctx, x + w - padX - lw, y + (h - LOGO_H) / 2);
        else drawLogo(ctx, x + padX, y + padY + 36 + 6);
      }
    },
  };
}

/** `isolate` (Dec 13): the ID matrix cell shown alone on the map, so the saved legend shows it too. */
export function legendCard(ctx: CanvasRenderingContext2D, p: Palette, title: string, w: number, notes: string[] = [],
  isolate: number | null = null): { h: number; draw: (x: number, y: number) => void } {
  const L = p.legend;
  const padX = 12, padY = 10, innerW = w - 2 * padX, noteLh = 13.5;
  const noteLines = notes.flatMap((n) => layout(ctx, [{ text: n, font: font(400, 10.5), color: UMBER_MUTED }], innerW));
  const inches = L.kind === "binned" && L.units === "mm" && getPrecipUnits() === "in";     // P48's switch
  const units = L.kind === "binned" || L.kind === "continuous" ? (L.units ? ` (${inches ? "in" : L.units})` : "") : "";
  const head = layout(ctx, [{ text: title, font: font(600, 14), color: UMBER }, { text: units, font: font(400, 14), color: UMBER_MUTED }], innerW);
  let bodyH = 0;
  let items: { x: number; y: number; color: string; label: string }[] = [];
  if (L.kind === "categorical") {
    ctx.font = font(400, 13);
    let x = 0, y = 0;
    for (const it of L.items) {
      const iw = 18 + ctx.measureText(it.label).width;
      if (x > 0 && x + iw > innerW) { x = 0; y += 19; }
      items.push({ x, y, color: it.color, label: it.label });
      x += iw + 14;
    }
    bodyH = y + 17;
  } else if (L.kind === "matrix") {
    bodyH = 4 * 16 + 18 + 15;          // S20: the 4 x 4 grid, its duration ticks, an axis line
  } else {
    bodyH = 12 + 17 + (L.kind === "continuous" && L.bands?.length ? 15 : 0);
  }
  // "No radar coverage" goes on the title row when there's room (a row less), else under the scale
  ctx.font = font(400, 12);
  const covW = 18 + ctx.measureText("No radar coverage").width;
  const covInHead = head.length === 1 && lineWidth(ctx, head[0]) + 16 + covW <= innerW;
  const covH = covInHead ? 0 : 8 + 15;
  const notesH = noteLines.length ? 8 + noteLines.length * noteLh : 0;
  const h = padY + head.length * 19 + 4 + bodyH + covH + notesH + padY - 2;
  const noCoverage = (x: number, top: number) => {
    ctx.fillStyle = "rgba(46, 36, 29, 0.08)";
    ctx.fillRect(x, top, 12, 12);
    ctx.strokeStyle = "rgba(46, 36, 29, 0.28)";
    ctx.strokeRect(x + 0.5, top + 0.5, 11, 11);
    ctx.font = font(400, 12);
    ctx.fillStyle = UMBER_MUTED;
    ctx.fillText("No radar coverage", x + 18, top + 11);
  };
  return {
    h,
    draw(x0, y0) {
      card(ctx, x0, y0, w, h);
      const x = x0 + padX;
      let y = y0 + padY + 13;
      drawLines(ctx, head, x, y, 19);
      if (covInHead) noCoverage(x + innerW - covW, y - 11);
      y += (head.length - 1) * 19 + 10;
      if (L.kind === "categorical") {
        ctx.font = font(400, 13);
        for (const it of items) {
          ctx.fillStyle = it.color;
          ctx.fillRect(x + it.x, y + it.y + 1, 12, 12);
          ctx.strokeStyle = "rgba(46, 36, 29, 0.28)";
          ctx.strokeRect(x + it.x + 0.5, y + it.y + 1.5, 11, 11);
          ctx.fillStyle = UMBER;
          ctx.fillText(it.label, x + it.x + 18, y + it.y + 12);
        }
      } else if (L.kind === "matrix") {
        const cw = 26, ch = 16, gx = x + 34;      // rates up the side, durations along the bottom
        for (let row = 3; row >= 0; row--) {
          for (let col = 0; col < 4; col++) {
            const alone = isolate !== null && isolate !== 1 + 4 * col + row;   // dimmed: not on the map
            ctx.globalAlpha = alone ? 0.22 : 1;
            ctx.fillStyle = L.colors[4 * col + row];
            ctx.fillRect(gx + col * cw, y + (3 - row) * ch, cw - 1, ch - 1);
            ctx.globalAlpha = 1;
            if (isolate === 1 + 4 * col + row) {
              ctx.strokeStyle = UMBER;
              ctx.lineWidth = 2;
              ctx.strokeRect(gx + col * cw + 1, y + (3 - row) * ch + 1, cw - 3, ch - 3);
              ctx.lineWidth = 1;
            }
          }
        }
        ctx.font = font(400, 11);
        ctx.fillStyle = UMBER;
        ctx.textAlign = "right";
        for (const r of [3, 2, 1]) ctx.fillText(tick(L.rows[r]), gx - 5, y + (4 - r) * ch + 4);
        ctx.textAlign = "center";
        L.cols.forEach((c, i) => { if (i > 0) ctx.fillText(tick(c), gx + i * cw, y + 4 * ch + 13); });
        ctx.textAlign = "left";
        ctx.fillStyle = UMBER_MUTED;
        ctx.fillText(`Average rate (${L.rowUnits}) by duration (${L.colUnits})`, x, y + 4 * ch + 30);
      } else if (L.kind === "binned") {
        const n = L.colors.length, bw = innerW / n;
        L.colors.forEach((c, i) => { ctx.fillStyle = c; ctx.fillRect(x + i * bw, y, Math.ceil(bw), 12); });
        ctx.strokeStyle = "rgba(46, 36, 29, 0.28)";
        ctx.strokeRect(x + 0.5, y + 0.5, innerW - 1, 11);
        ctx.font = font(400, 12);
        ctx.fillStyle = UMBER;
        L.edges.forEach((v, i) => {
          if (!L.labels.includes(v) || (inches && v === L.labels[1])) return;
          ctx.textAlign = i === 0 ? "left" : "center";
          ctx.fillText(inches ? inchText(v) : v === 0.25 ? "¼" : tick(v), x + i * bw, y + 12 + 14);
        });
        ctx.textAlign = "left";
      } else {
        const log = L.scale === "log";
        const pos = (v: number) => {
          const f = log ? (Math.log10(v) - Math.log10(L.min)) / (Math.log10(L.max) - Math.log10(L.min)) : (v - L.min) / (L.max - L.min);
          return Math.min(1, Math.max(0, f));
        };
        const g = ctx.createLinearGradient(x, 0, x + innerW, 0);
        for (const s of L.stops) g.addColorStop(pos(s.v), s.color);
        ctx.fillStyle = g;
        ctx.fillRect(x, y, innerW, 12);
        ctx.strokeStyle = "rgba(46, 36, 29, 0.28)";
        ctx.strokeRect(x + 0.5, y + 0.5, innerW - 1, 11);
        ctx.font = font(400, 12);
        ctx.fillStyle = UMBER;
        L.ticks.forEach((v, i) => {
          ctx.textAlign = i === 0 ? "left" : i === L.ticks.length - 1 ? "right" : "center";
          ctx.fillText(tick(v), x + pos(v) * innerW, y + 12 + 14);
        });
        if (L.bands?.length) {
          ctx.font = font(400, 11);
          ctx.fillStyle = UMBER_MUTED;
          ctx.textAlign = "center";
          for (const b of L.bands) ctx.fillText(b.label, x + ((pos(b.from) + pos(b.to)) / 2) * innerW, y + 12 + 14 + 15);
        }
        ctx.textAlign = "left";
      }
      y += bodyH;
      if (!covInHead) {
        noCoverage(x, y + 8);
        y += 8 + 12;
      }
      if (noteLines.length) {
        y += 8;
        ctx.fillStyle = RULE;
        ctx.fillRect(x, y - 3, innerW, 1);
        drawLines(ctx, noteLines, x, y + 11, noteLh);
      }
    },
  };
}

/** The logo with the notes under it, right-aligned (wide images). */
export function brandBlock(ctx: CanvasRenderingContext2D, notes: string[], maxW: number): { w: number; h: number; draw: (x: number, y: number) => void } {
  const padX = 10, padY = 8, lh = 13.5;
  const lw = logoWidth(ctx);
  const lines = notes.flatMap((n) => layout(ctx, [{ text: n, font: font(400, 10.5), color: UMBER_MUTED }], maxW - 2 * padX));
  const w = Math.min(maxW, Math.max(lw, ...lines.map((l) => lineWidth(ctx, l))) + 2 * padX);
  const h = 2 * padY + LOGO_H + (lines.length ? 4 + lines.length * lh : 0) - 2;
  return {
    w, h,
    draw(x, y) {
      card(ctx, x, y, w, h);
      const right = x + w - padX;
      drawLogo(ctx, right - lw, y + padY);
      lines.forEach((line, i) => {
        const tw = lineWidth(ctx, line);
        drawLines(ctx, [line], right - tw, y + padY + LOGO_H + 4 + 10 + i * lh, 0);
      });
    },
  };
}

/** The crosshair, as on screen (main.ts pin()). */
export function crosshair(ctx: CanvasRenderingContext2D, x: number, y: number) {
  const pass = (color: string, width: number) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.arc(x, y, 7, 0, 2 * Math.PI);
    for (const [dx, dy] of [[0, -1], [0, 1], [-1, 0], [1, 0]]) {
      ctx.moveTo(x + dx * 15, y + dy * 15);
      ctx.lineTo(x + dx * 8, y + dy * 8);
    }
    ctx.stroke();
  };
  pass("#F7F2E8", 5);
  pass(UMBER, 2);
  ctx.lineWidth = 1;
  ctx.lineCap = "butt";
}

function spark(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, series: Series, kind: "conv" | "rate",
  tNow: number, t0: number, t1: number, convPal: Palette) {
  const P = 2;
  const sx = (t: number) => x + P + ((t - t0) / Math.max(1, t1 - t0)) * (w - 2 * P);
  const lo = Math.log10(0.1), hi = Math.log10(100);
  const sy = (v: number) => {
    const f = kind === "rate" ? (Math.log10(Math.max(0.1, Math.min(100, v))) - lo) / (hi - lo) : v;
    return y + h - P - f * (h - 2 * P);
  };
  ctx.fillStyle = PAPER_LIGHT;
  ctx.fillRect(x, y, w, h);
  if (kind === "conv") {
    ctx.globalAlpha = 0.18;
    for (const [a, b, code] of [[0, 0.4, 51], [0.4, 0.5, 113], [0.5, 1, 200]]) {
      ctx.fillStyle = cssColor(convPal, code);
      ctx.fillRect(x, sy(b), w, sy(a) - sy(b));
    }
    ctx.globalAlpha = 1;
  } else {
    ctx.strokeStyle = "rgba(46, 36, 29, 0.2)";
    ctx.setLineDash([2, 3]);
    for (const v of [1, 10]) { ctx.beginPath(); ctx.moveTo(x, sy(v)); ctx.lineTo(x + w, sy(v)); ctx.stroke(); }
    ctx.setLineDash([]);
  }
  ctx.strokeStyle = UMBER;
  ctx.fillStyle = UMBER;
  ctx.lineWidth = 1.6;
  ctx.lineJoin = "round";
  let run: [number, number][] = [];
  const flush = () => {
    if (run.length > 1) { ctx.beginPath(); run.forEach(([px, py], i) => (i ? ctx.lineTo(px, py) : ctx.moveTo(px, py))); ctx.stroke(); }
    else if (run.length === 1) { ctx.beginPath(); ctx.arc(run[0][0], run[0][1], 1.8, 0, 2 * Math.PI); ctx.fill(); }
    run = [];
  };
  for (const p of series) {
    if (p.v === null) { flush(); continue; }
    run.push([sx(p.t), sy(kind === "rate" && p.v === 0 ? 0.1 : p.v)]);
  }
  flush();
  ctx.strokeStyle = ACCENT;
  ctx.lineWidth = 1.2;
  ctx.beginPath(); ctx.moveTo(sx(tNow), y); ctx.lineTo(sx(tNow), y + h); ctx.stroke();
  ctx.strokeStyle = RULE;
  ctx.lineWidth = 1;
  ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
}

export function pointCard(ctx: CanvasRenderingContext2D, pt: PointInfo, t: number, w: number): { h: number; draw: (x: number, y: number) => void } {
  const padX = 12, padY = 10, innerW = w - 2 * padX, labelW = 94, rowH = 18;
  const hist = pt.history && (pt.history.conv || pt.history.rate) ? pt.history : null;
  const sparkH = 34;
  const histH = hist ? 10 + 17 + ((hist.conv ? 1 : 0) + (hist.rate ? 1 : 0)) * (15 + sparkH + 6) : 0;
  const h = padY + 12 + 18 + (pt.place ? 18 : 0) + pt.rows.length * rowH + histH + padY - 2;
  return {
    h,
    draw(x0, y0) {
      card(ctx, x0, y0, w, h);
      const x = x0 + padX;
      let y = y0 + padY + 9;
      setSpacing(ctx, "1.6px");
      ctx.font = font(600, 10.5);
      ctx.fillStyle = ACCENT;
      ctx.fillText("PINNED POINT", x, y);
      setSpacing(ctx, "0px");
      y += 18;
      if (pt.place) {
        ctx.font = font(600, 13);
        ctx.fillStyle = UMBER;
        ctx.fillText(pt.place, x, y);
        y += 18;
      }
      ctx.font = font(500, 13);
      ctx.fillStyle = UMBER;
      ctx.fillText(pt.where, x, y);
      y += 6;
      for (const r of pt.rows) {
        y += rowH;
        ctx.font = font(400, 12);
        ctx.fillStyle = UMBER_MUTED;
        ctx.fillText(r.label, x, y);
        let vx = x + labelW;
        if (r.swatch) {
          ctx.fillStyle = r.swatch;
          ctx.fillRect(vx, y - 10, 11, 11);
          ctx.strokeStyle = "rgba(46, 36, 29, 0.28)";
          ctx.strokeRect(vx + 0.5, y - 9.5, 10, 10);
          vx += 17;
        }
        const runs: Run[] = [{ text: r.text, font: font(r.muted ? 400 : 500, 13), color: r.muted ? UMBER_MUTED : UMBER }];
        if (r.note) runs.push({ text: ` ${r.note}`, font: font(400, 13), color: UMBER_MUTED });
        if (r.at !== null) runs.push({ text: ` (${utcClock(r.at)})`, font: font(400, 12), color: UMBER_MUTED });
        const line = layout(ctx, runs, 1e6)[0];
        drawLines(ctx, [line], vx, y, 0);
      }
      if (!hist) return;
      y += 10;
      ctx.fillStyle = RULE;
      ctx.fillRect(x, y, innerW, 1);
      y += 17;
      drawLines(ctx, layout(ctx, [
        { text: `Last ${hist.windowLabel} `, font: font(600, 12.5), color: UMBER },
        { text: `· ${utcClock(hist.t0)}–${utcClock(hist.t1)} UTC`, font: font(400, 12), color: UMBER_MUTED },
      ], 1e6), x, y - 2, 0);
      for (const [label, kind, series] of [["Convectivity", "conv", hist.conv], ["Precipitation rate (mm/hr, log)", "rate", hist.rate]] as const) {
        if (!series) continue;
        y += 15;
        ctx.font = font(400, 11.5);
        ctx.fillStyle = UMBER_MUTED;
        ctx.fillText(label, x, y);
        spark(ctx, x, y + 4, innerW, sparkH, series, kind, t, hist.t0, hist.t1, hist.convPal);
        y += 4 + sparkH + 2;
      }
    },
  };
}

// ---------------------------------------------------------------- the composition
/**
 * Draw the overlays onto `out`, which already holds the map image. `mapCssW` is the map's width in
 * CSS px, so the pinned point can be placed on the output.
 */
export function drawOverlays(out: HTMLCanvasElement, mapCssW: number, s: Scene) {
  const ctx = out.getContext("2d")!;
  const k = out.width / mapCssW;                 // output px per map CSS px
  const u = Math.max(1, k);                      // output px per overlay px
  const vw = out.width / u, vh = out.height / u; // the output in overlay px
  ctx.save();
  ctx.setTransform(u, 0, 0, u, 0, 0);
  ctx.textAlign = "left";

  if (s.point) crosshair(ctx, (s.point.x * k) / u, (s.point.y * k) / u);

  const legendW = Math.min(290, vw - 2 * M);
  const brand = brandBlock(ctx, s.notes, Math.min(380, vw - 2 * M));
  let time: ReturnType<typeof timeCard>;
  if (M + legendW + 12 + brand.w + M <= vw) {
    // wide: time top left, color bar bottom left, logo and notes bottom right
    time = timeCard(ctx, s, vw - 2 * M, false);
    time.draw(M, M);
    const legend = legendCard(ctx, s.palette, s.title, legendW);
    legend.draw(M, vh - M - legend.h);
    brand.draw(vw - M - brand.w, vh - M - brand.h);
  } else {
    // narrow (phones): the logo joins the time card and the notes the color bar's card, so the
    // map gets the height between them (Ian, Nov 27); the card widens to keep each note on a line
    time = timeCard(ctx, s, vw - 2 * M, true);
    time.draw(M, M);
    ctx.font = font(400, 10.5);
    const notesW = Math.max(0, ...s.notes.map((n) => ctx.measureText(n).width));
    const legend = legendCard(ctx, s.palette, s.title, Math.min(vw - 2 * M, Math.max(legendW, notesW + 24)), s.notes);
    legend.draw(M, vh - M - legend.h);
  }

  if (s.point) {
    const pw = Math.min(290, vw - 2 * M);
    const pc = pointCard(ctx, s.point, s.t, pw);
    if (vw >= 640) pc.draw(vw - M - pw, M);
    else pc.draw(M, M + time.h + 8);
  }
  ctx.restore();
}

// ---------------------------------------------------------------- loops
export interface LoopWriter {
  ext: string;
  mime: string;
  label: string;
  add(ms: number): Promise<void>;     // the canvas as it is now, shown for ms
  finish(): Promise<Blob>;
  cancel(): Promise<void>;
}

/** H.264 in MP4 where the browser can make it, else VP9 or VP8 in WebM; null if neither. Loads on demand. */
export async function videoWriter(canvas: HTMLCanvasElement): Promise<LoopWriter | null> {
  if (typeof VideoEncoder === "undefined") return null;
  return (await import("./video")).videoWriter(canvas);
}

export async function gifWriter(canvas: HTMLCanvasElement): Promise<LoopWriter> {
  return (await import("./gif")).gifWriter(canvas);
}
