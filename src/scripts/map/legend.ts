// The legend for the layer on screen, from the palette's legend spec (colormaps.json).
import type { Palette } from "./colors";
import { formatNumber, inchText, VIEWS, VIEW_NAMES, type PrecipUnits, type View } from "./layers";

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
      <div><div class="map-matrix-box"><div class="map-matrix" role="group" aria-label="Matrix cells: choose one to show only it on the map">${cells.join("")}</div><svg class="map-matrix-dots" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"></svg></div>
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
  const svg = root.querySelector<SVGSVGElement>(".map-matrix-dots");
  if (!box || !svg) return;
  box.classList.toggle("has-dots", !!dots);
  svg.innerHTML = (dots ?? []).map((d) => d.mapped
    ? `<circle cx="${d.x.toFixed(1)}" cy="${d.y.toFixed(1)}" r="5.2" class="dot-ring" vector-effect="non-scaling-stroke"><title>${esc(d.label)}</title></circle><circle cx="${d.x.toFixed(1)}" cy="${d.y.toFixed(1)}" r="2.6" class="dot dot-mapped"/>`
    : `<circle cx="${d.x.toFixed(1)}" cy="${d.y.toFixed(1)}" r="2.4" class="dot"><title>${esc(d.label)}</title></circle>`).join("");
  const n = root.querySelector<HTMLElement>(".map-matrix-note");
  if (n) n.textContent = dots ? note : "";
}

/** `short`: the layer's shorthand (HTML, layers.ts), shown before the title. `view`: S20's Rain/Snow/All switch. */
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
  const units = L.kind !== "categorical" && L.kind !== "matrix" && L.units ? ` <span class="muted">(${inches ? "in" : esc(L.units)})</span>` : "";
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
  const unitSwitch = precip
    ? `<span class="map-pal map-units" role="radiogroup" aria-label="Units">${(["mm", "in"] as const)
        .map((u) => `<button type="button" role="radio" class="map-pal-btn" data-units="${u}" aria-checked="${u === precip}">${u}</button>`)
        .join("")}</span>`
    : "";
  const info = page ? infoLink(page, title) : "";
  const sym = short ? `<span class="map-short">${short}</span>` : "";
  return `<div class="map-legend-head"><p class="map-legend-title">${sym}${esc(title)}${units}${info}</p>${views}${unitSwitch}${swap}</div>${body}
    <p class="map-legend-foot"><span class="swatch swatch-nocov"></span>No radar coverage</p>`;
}
