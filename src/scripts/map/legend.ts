// The legend for the layer on screen, from the palette's legend spec (colormaps.json).
import type { Palette } from "./colors";
import { formatNumber, VIEWS, VIEW_NAMES, type View } from "./layers";

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

function pos(v: number, min: number, max: number, log: boolean): number {
  const f = log ? (Math.log10(v) - Math.log10(min)) / (Math.log10(max) - Math.log10(min)) : (v - min) / (max - min);
  return Math.min(100, Math.max(0, f * 100));
}

function tick(v: number): string {
  if (Math.abs(v) >= 1 || v === 0) return formatNumber(v, 0);
  return formatNumber(v, Number.isInteger(v * 10) ? 1 : 2);     // 0.25 mm, the QPE maps' floor
}

const INFO_SVG = '<svg class="map-info-icon" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><circle cx="8" cy="8" r="6.6" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M8 7.2v4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><circle cx="8" cy="4.9" r="0.95" fill="currentColor"/></svg>';

/** The (i) link to a layer's product page (wishlist item 1, Nov 30). */
export function infoLink(href: string, what: string): string {
  return `<a class="map-info" href="${href}" title="About ${esc(what)}" aria-label="About ${esc(what)}">${INFO_SVG}</a>`;
}

const num = (v: number) => (Number.isInteger(v) ? String(v) : String(v));

/**
 * S20's legend: the 4 x 4 matrix itself, rates up the side (highest at the top), durations along the
 * bottom. The cell under the pointer or the pinned point is outlined (highlightCell).
 */
function matrixHtml(L: Extract<Palette["legend"], { kind: "matrix" }>): string {
  const cells: string[] = [];
  for (let row = 3; row >= 0; row--) {
    for (let col = 0; col < 4; col++) {
      const code = 1 + 4 * col + row;
      cells.push(`<span class="map-cell" data-code="${code}" style="background:${L.colors[code - 1]}"></span>`);
    }
  }
  const rowTicks = [3, 2, 1].map((r) => `<span style="top:${(((3 - r) + 1) * 25).toFixed(0)}%">${num(L.rows[r])}</span>`).join("");
  const colTicks = L.cols.map((c, i) => `<span style="left:${(i * 25).toFixed(0)}%">${num(c)}</span>`).join("");
  return `<div class="map-matrix-wrap" aria-hidden="true">
      <div class="map-matrix-y"><span class="map-axis-name">Average rate (${esc(L.rowUnits)}${L.rowNote ? `, ${esc(L.rowNote)}` : ""})</span><div class="map-matrix-yticks">${rowTicks}</div></div>
      <div><div class="map-matrix">${cells.join("")}</div>
      <div class="map-ticks map-matrix-xticks">${colTicks}</div>
      <p class="map-axis-name">Duration of the wettest period (${esc(L.colUnits)})</p></div>
    </div>
    <p class="visually-hidden">A 4 by 4 grid: duration columns ${L.cols.join(", ")} ${esc(L.colUnits)}; average-rate rows from ${L.rows.join(", ")} ${esc(L.rowUnits)}. Hue shows duration, darkness shows rate.</p>
    <p class="map-legend-foot"><span class="swatch swatch-none"></span>No rain period in the 48 h</p>`;
}

/** Outline the matrix cell with this code (1-16); anything else clears it. */
export function highlightCell(root: HTMLElement, code: number | null) {
  root.querySelectorAll(".map-cell.is-here").forEach((e) => e.classList.remove("is-here"));
  if (code !== null && code >= 1 && code <= 16) root.querySelector(`.map-cell[data-code="${code}"]`)?.classList.add("is-here");
}

/** `short`: the layer's shorthand (HTML, layers.ts), shown before the title. `view`: S20's Rain/Snow/All switch. */
export function legendHtml(title: string, p: Palette, choices: { id: string; label: string }[], page?: string, short?: string, view?: View): string {
  const L = p.legend;
  let body: string;
  if (L.kind === "matrix") {
    body = matrixHtml(L);
  } else if (L.kind === "binned") {
    const n = L.colors.length;
    const boxes = L.colors.map((c) => `<span style="background:${c}"></span>`).join("");
    const ticks = L.edges
      .map((v, i) => (L.labels.includes(v) ? `<span style="left:${((i / n) * 100).toFixed(2)}%">${tick(v)}</span>` : ""))
      .join("");
    body = `<div class="map-bins" aria-hidden="true">${boxes}</div>
      <div class="map-ticks map-ticks-bins" aria-hidden="true">${ticks}</div>
      <p class="visually-hidden">${n} classes from ${tick(L.edges[0])} to over ${tick(L.edges[n - 1])} ${esc(L.units)}.</p>`;
  } else if (L.kind === "categorical") {
    body = `<ul class="map-legend-items">${L.items
      .map((i) => `<li><span class="swatch" style="background:${i.color}"></span>${esc(i.label)}</li>`)
      .join("")}</ul>`;
  } else {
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
    body = `<div class="map-ramp" style="background:linear-gradient(to right, ${grad})" aria-hidden="true"></div>
      <div class="map-ticks" aria-hidden="true">${ticks}</div>
      ${bands ? `<div class="map-bands" aria-hidden="true">${bands}</div>` : ""}
      <p class="visually-hidden">Scale from ${tick(L.min)} to ${tick(L.max)} ${esc(L.units)}${log ? ", logarithmic" : ""}.</p>`;
  }
  const units = L.kind !== "categorical" && L.kind !== "matrix" && L.units ? ` <span class="muted">(${esc(L.units)})</span>` : "";
  const swap = choices.length > 1
    ? `<span class="map-pal" role="radiogroup" aria-label="Colors">${choices
        .map((c) => `<button type="button" role="radio" class="map-pal-btn" data-pal="${c.id}" aria-checked="${c.id === p.id}">${esc(c.label)}</button>`)
        .join("")}</span>`
    : "";
  const views = view
    ? `<span class="map-pal map-views" role="radiogroup" aria-label="View">${VIEWS
        .map((v) => `<button type="button" role="radio" class="map-pal-btn" data-view="${v}" aria-checked="${v === view}">${VIEW_NAMES[v]}</button>`)
        .join("")}</span>`
    : "";
  const info = page ? infoLink(page, title) : "";
  const sym = short ? `<span class="map-short">${short}</span>` : "";
  return `<div class="map-legend-head"><p class="map-legend-title">${sym}${esc(title)}${units}${info}</p>${views}${swap}</div>${body}
    <p class="map-legend-foot"><span class="swatch swatch-nocov"></span>No radar coverage</p>`;
}
