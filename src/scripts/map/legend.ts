// The legend for the layer on screen, from the palette's legend spec (colormaps.json).
import type { Palette } from "./colors";
import { formatNumber, inchText, type PrecipUnits, type View } from "./layers";
import { AHEAD_MIN, PAST_MIN, TIME_STOPS, YOUNG_MIN } from "./stormstyle";

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

function pos(v: number, min: number, max: number, log: boolean): number {
  const f = log ? (Math.log10(v) - Math.log10(min)) / (Math.log10(max) - Math.log10(min)) : (v - min) / (max - min);
  return Math.min(100, Math.max(0, f * 100));
}

function tick(v: number): string {
  if (v === 0.25) return "¼";                                     // the QPE maps' floor (Ian, Dec 2)
  if (Number.isInteger(v)) return formatNumber(v, 0);
  return formatNumber(v, Number.isInteger(v * 10) ? 1 : 2);     // 0.25 mm, the QPE maps' floor
}

const INFO_SVG = '<svg class="map-info-icon" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><circle cx="8" cy="8" r="6.6" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M8 7.2v4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><circle cx="8" cy="4.9" r="0.95" fill="currentColor"/></svg>';

/** The (i) link to a layer's product page (wishlist item 1, Nov 30). */
export function infoLink(href: string, what: string): string {
  return `<a class="map-info" href="${href}" title="About ${esc(what)}" aria-label="About ${esc(what)}">${INFO_SVG}</a>`;
}

/**
 * S20's legend: the 4 x 4 matrix itself, rates up the side (highest at the top), durations along the
 * bottom (Ian, Dec 2). With nothing pinned, each cell shows its share of the precip area in view and a
 * click isolates it on the map; with a point pinned, the shares give way to that point's precip periods
 * as dots, the mapped one ringed. The cell under the pointer is outlined (highlightCell).
 */
function matrixHtml(L: Extract<Palette["legend"], { kind: "matrix" }>): string {
  const cells: string[] = [];
  for (let row = 3; row >= 0; row--) {
    for (let col = 0; col < 4; col++) {
      const code = 1 + 4 * col + row;
      const hex = L.colors[code - 1];
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
      const dark = 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.45;      // white numbers on the darker cells
      cells.push(`<button type="button" class="map-cell${dark ? " is-dark" : ""}" data-cell="${code}" style="background:${L.colors[code - 1]}" aria-pressed="false"><span class="map-cell-pct"></span></button>`);
    }
  }
  const rowTicks = [3, 2, 1].map((r) => `<span style="top:${(((3 - r) + 1) * 25).toFixed(0)}%">${tick(L.rows[r])}</span>`).join("");
  const colTicks = L.cols.map((c, i) => i === 0 ? "" : `<span style="left:${(i * 25).toFixed(0)}%">${tick(c)}</span>`).join("");   // no 0 hr tick (Ian, Dec 2)
  return `<div class="map-matrix-wrap">
      <div class="map-matrix-y" aria-hidden="true"><span class="map-axis-name"><span class="ovl">rate</span> (${esc(L.rowUnits)}${L.rowNote ? `, ${esc(L.rowNote)}` : ""})</span><div class="map-matrix-yticks">${rowTicks}</div></div>
      <div><div class="map-matrix-box"><div class="map-matrix" role="group" aria-label="Matrix cells: choose one to show only it on the map">${cells.join("")}</div><div class="map-matrix-dots" aria-hidden="true"></div></div>
      <div class="map-ticks map-matrix-xticks" aria-hidden="true">${colTicks}</div>
      <p class="map-axis-name map-matrix-xname" aria-hidden="true">Duration (${esc(L.colUnits)})</p></div>
    </div>
    <p class="map-matrix-note muted"></p>
    <p class="visually-hidden">A 4 by 4 grid: duration columns ${L.cols.join(", ")} ${esc(L.colUnits)}; average-rate rows from ${L.rows.join(", ")} ${esc(L.rowUnits)}. Hue shows duration, darkness shows rate.</p>`;
}

/** Outline the matrix cell with this code (1-16); anything else clears it. */
export function highlightCell(root: HTMLElement, code: number | null) {
  root.querySelectorAll(".map-cell.is-here").forEach((e) => e.classList.remove("is-here"));
  if (code !== null && code >= 1 && code <= 16) root.querySelector(`.map-cell[data-cell="${code}"]`)?.classList.add("is-here");
}

/** Each cell's share (0-1) of the precip area in view, or null to clear them. */
export function setShares(root: HTMLElement, shares: number[] | null) {
  root.querySelectorAll<HTMLElement>(".map-cell").forEach((el) => {
    const s = shares ? shares[Number(el.dataset.cell) - 1] : null;
    el.querySelector(".map-cell-pct")!.textContent = s === null ? "" : s === 0 ? "" : s < 0.005 ? "<1" : String(Math.round(100 * s));
  });
  const note = root.querySelector<HTMLElement>(".map-matrix-note");
  if (note && !root.querySelector(".map-matrix-box.has-dots")) note.textContent = shares ? "% of the precip area in view · choose a cell to show only it" : "";
}

/** The cell shown alone on the map (1-16), or null for all. */
export function setIsolated(root: HTMLElement, code: number | null) {
  root.querySelector(".map-matrix")?.classList.toggle("is-isolating", code !== null);
  root.querySelectorAll<HTMLElement>(".map-cell").forEach((el) => el.setAttribute("aria-pressed", String(Number(el.dataset.cell) === code)));
}

export interface Dot { x: number; y: number; mapped: boolean; label: string }

/** A pinned point's precip periods on the matrix (x, y in 0-100 of the grid), or null to clear. */
export function setDots(root: HTMLElement, dots: Dot[] | null, note = "") {
  const box = root.querySelector(".map-matrix-box");
  const layer = root.querySelector<HTMLElement>(".map-matrix-dots");
  if (!box || !layer) return;
  box.classList.toggle("has-dots", !!dots);
  // HTML dots placed in % of the grid, so they stay round however wide the grid is (Ian, Dec 2: an SVG
  // stretched to the grid drew them as ovals)
  layer.innerHTML = (dots ?? []).map((d) =>
    `<span class="map-dot${d.mapped ? " is-mapped" : ""}" style="left:${d.x.toFixed(1)}%;top:${d.y.toFixed(1)}%"></span>`).join("");
  const n = root.querySelector<HTMLElement>(".map-matrix-note");
  if (n) n.textContent = dots ? note : "";
}

/** A continuous palette's color ramp, its ticks and bands. */
function rampHtml(L: Extract<Palette["legend"], { kind: "continuous" }>): string {
  const log = L.scale === "log";
  const grad = L.stops.map((s) => `${s.color} ${pos(s.v, L.min, L.max, log).toFixed(2)}%`).join(", ");
  const ticks = L.ticks
    .map((v) => `<span style="left:${pos(v, L.min, L.max, log).toFixed(2)}%">${tick(v)}</span>`)
    .join("");
  const bands = (L.bands ?? [])
    .map((b) => {
      const a = pos(b.from, L.min, L.max, log);
      const w = pos(b.to, L.min, L.max, log) - a;
      return `<span style="left:${(a + w / 2).toFixed(2)}%">${esc(b.label)}</span>`;
    })
    .join("");
  return `<div class="map-ramp" style="background:linear-gradient(to right, ${grad})" aria-hidden="true"></div>
      <div class="map-ticks" aria-hidden="true">${ticks}</div>
      ${bands ? `<div class="map-bands" aria-hidden="true">${bands}</div>` : ""}
      <p class="visually-hidden">Scale from ${tick(L.min)} to ${tick(L.max)} ${esc(L.units)}${log ? ", logarithmic" : ""}.</p>`;
}

/**
 * The storm layer's legend (S12): a time legend in place of a color bar (Ian, Dec 3). Behind each
 * storm its whole track (D44), bluer and fainter with age; ahead of it, greener with lead, its
 * forecast (dashed) or, scrolled back in time, what it went on to do (solid). Under the storms, the
 * composite reflectivity's color bar, smaller.
 */
export function stormLegendHtml(title: string, short: string, page: string, selected = false, next = false): string {
  const span = PAST_MIN + AHEAD_MIN;
  const at = (m: number) => (((Math.max(-PAST_MIN, Math.min(AHEAD_MIN, m)) + PAST_MIN) / span) * 100).toFixed(2);
  const grad = TIME_STOPS.map(([m, c]) => `${c} ${at(m)}%`).join(", ");
  const hours = (m: number) => (m === 0 ? "now" : `${m < 0 ? "−" : "+"}${Math.abs(m) / 60} hr`);
  const ticks = [-PAST_MIN, -60, 0, AHEAD_MIN].map((m) => `<span style="left:${at(m)}%">${hours(m)}</span>`).join("");
  const line = (dash: boolean, color: string, faint = false) =>
    `<svg width="26" height="10" viewBox="0 0 26 10" aria-hidden="true"><path d="M1 5h24" stroke="#F3ECDE" stroke-width="4.4" stroke-linecap="round"/><path d="M1 5h24" stroke="${color}" stroke-width="2.2"${dash ? ' stroke-dasharray="3.5 3"' : ' stroke-linecap="round"'}${faint ? ' opacity="0.4"' : ""}/></svg>`;
  // no reflectivity bar (Ian, Dec 6): the reflectivity under the storms is faded by default, for context
  return `<div class="map-legend-head"><p class="map-legend-title"><span class="map-short">${short}</span>${esc(title)}${infoLink(page, title)}</p></div>
    <div class="map-ramp map-time-ramp" style="background:linear-gradient(to right, ${grad})" aria-hidden="true"></div>
    <div class="map-ticks" aria-hidden="true">${ticks}</div>
    <ul class="map-legend-items map-storm-keys">
      <li>${line(false, TIME_STOPS[1][1])}Track</li>
      <li>${line(true, TIME_STOPS[4][1])}Forecast</li>
      <li><span class="map-storm-young" aria-hidden="true"></span>New, under ${YOUNG_MIN} min</li>${selected ? `
      <li><span class="map-storm-hourkey" aria-hidden="true"><i></i><b>18 UTC</b></span>Each hour</li>
      ${next ? `<li><span class="map-storm-joinkey" data-k="m" aria-hidden="true"></span>Merger</li>
      <li><span class="map-storm-joinkey" data-k="s" aria-hidden="true"></span>Split</li>`
        : `<li><span class="map-storm-joinkey" aria-hidden="true"></span>Merger or split</li>`}` : ""}
    </ul>
    <p class="visually-hidden">Storm outlines over the composite reflectivity. Behind each storm, its track (the last hour, its whole track, or none, as the Trails menu says), bluer and fainter with age; ahead of it, greener with lead, its forecast to ${AHEAD_MIN} min (dashed). Storms first seen under ${YOUNG_MIN} min ago are faint and have no forecast. Tap or click a storm for its family alone, with a mark at each hour along its track, its numbers and their time series, and its life on the time bar.</p>
    <p class="map-legend-foot"><span class="swatch swatch-nocov"></span>No radar coverage</p>
    <p class="map-legend-foot map-storm-tip">Tap or click a storm for its family and history.</p>`;
}

/**
 * `short`: the layer's shorthand (HTML, layers.ts), shown before the title. `precip`: P48's units for
 * its ticks. The card's only switch is the color map (Ian, Dec 9); a layer's other choices (S20's
 * Rain, Snow and All, P48's units) are in the layer card.
 */
export function legendHtml(title: string, p: Palette, choices: { id: string; label: string }[], page?: string, short?: string, view?: View,
  precip?: PrecipUnits): string {
  const L = p.legend;
  const inches = precip === "in" && L.kind === "binned" && L.units === "mm";
  let body: string;
  if (L.kind === "matrix") {
    body = matrixHtml(L);
  } else if (L.kind === "binned") {
    const n = L.colors.length;
    const boxes = L.colors.map((c) => `<span style="background:${c}"></span>`).join("");
    const ticks = L.edges
      .map((v, i) => (L.labels.includes(v) && !(inches && v === L.labels[1])     // in inches, 0.01 and 0.08 (0.04 for snow) would touch
        ? `<span style="left:${((i / n) * 100).toFixed(2)}%">${inches ? inchText(v) : tick(v)}</span>` : ""))
      .join("");
    body = `<div class="map-bins" aria-hidden="true">${boxes}</div>
      <div class="map-ticks map-ticks-bins" aria-hidden="true">${ticks}</div>
      <p class="visually-hidden">${n} classes from ${tick(L.edges[0])} to over ${tick(L.edges[n - 1])} ${esc(L.units)}.</p>`;
  } else if (L.kind === "categorical") {
    body = `<ul class="map-legend-items">${L.items
      .map((i) => `<li><span class="swatch" style="background:${i.color}"></span>${esc(i.label)}</li>`)
      .join("")}</ul>`;
  } else {
    body = rampHtml(L);
  }
  const units = L.kind !== "categorical" && L.kind !== "matrix" && L.units ? ` <span class="muted">(${inches ? "in" : esc(L.units)})</span>` : "";
  const swap = choices.length > 1
    ? `<span class="map-pal" role="radiogroup" aria-label="Colors">${choices
        .map((c) => `<button type="button" role="radio" class="map-pal-btn" data-pal="${c.id}" aria-checked="${c.id === p.id}">${esc(c.label)}</button>`)
        .join("")}</span>`
    : "";
  const info = page ? infoLink(page, title) : "";
  const sym = short ? `<span class="map-short">${short}</span>` : "";
  return `<div class="map-legend-head"><p class="map-legend-title">${sym}${esc(title)}${units}${info}</p>${swap}</div>${body}
    <p class="map-legend-foot"><span class="swatch swatch-nocov"></span>No radar coverage</p>`;
}
