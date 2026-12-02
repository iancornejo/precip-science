// Tucking the map's cards away (Ian, Nov 30): each card has a three-bar tab, like a file folder's.
// A click slides the card to its edge of the map, leaving a sliver and the tab, and another brings
// it back. The layer menu and the color bar go left, the time bar goes down. Which cards are
// tucked is remembered in this browser (an inline script in map.astro applies it before the first
// paint, so nothing slides at load). The site header starts tucked on every visit, with its own
// tab at the top right.

export type DrawerId = "layers" | "legend" | "time";
export const DRAWERS: DrawerId[] = ["layers", "legend", "time"];
export const DRAWERS_KEY = "precip-map-drawers";
const WHAT: Record<DrawerId, string> = { layers: "the layer menu", legend: "the color bar", time: "the time controls" };
const SLIDE_MS = 240;          // map.css .map-drawer

export class Drawers {
  private el = {} as Record<DrawerId, HTMLElement>;

  /**
   * `beforeTuck` closes what shouldn't stay open in a card that's going (the Map menu, the time
   * picker); `settled` runs once a card has finished moving (the map's corner controls follow).
   */
  constructor(root: ParentNode, private beforeTuck: (id: DrawerId) => void, private settled: () => void) {
    for (const id of DRAWERS) {
      const d = root.querySelector<HTMLElement>(`.map-drawer[data-drawer="${id}"]`)!;
      this.el[id] = d;
      d.querySelector(".map-tab")!.addEventListener("click", () => this.set(id, !this.tucked(id)));
      this.apply(id, this.tucked(id));
    }
    // A tucked time bar keeps its sliver as its height changes.
    new ResizeObserver(() => { if (this.tucked("time")) this.measure("time"); }).observe(this.card("time"));
  }

  tucked(id: DrawerId): boolean { return this.el[id].dataset.tucked === "true"; }

  /** After something else set `inert` on the cards (saving holds the page still), tucked ones stay out of reach. */
  syncInert() { for (const id of DRAWERS) this.card(id).inert = this.tucked(id); }

  private card(id: DrawerId) { return this.el[id].querySelector<HTMLElement>(".map-card")!; }

  /** A bottom drawer slides by its own height (map.css uses it for the negative margin). */
  private measure(id: DrawerId) { this.el[id].style.setProperty("--drawer-h", `${this.card(id).offsetHeight}px`); }

  set(id: DrawerId, tucked: boolean, save = true) {
    if (tucked === this.tucked(id)) return;
    if (tucked) this.beforeTuck(id);
    this.apply(id, tucked);
    setTimeout(() => this.settled(), SLIDE_MS + 30);
    if (save) this.save();
  }

  /** H: tuck all three if any is out, else bring all three back. */
  toggleAll() {
    const tuck = DRAWERS.some((id) => !this.tucked(id));
    for (const id of DRAWERS) this.set(id, tuck, false);
    this.save();
  }

  private apply(id: DrawerId, tucked: boolean) {
    const d = this.el[id];
    if (tucked && d.dataset.side === "bottom") this.measure(id);
    d.dataset.tucked = String(tucked);
    this.card(id).inert = tucked;
    const tab = d.querySelector<HTMLButtonElement>(".map-tab")!;
    const label = `${tucked ? "Show" : "Hide"} ${WHAT[id]}`;
    tab.setAttribute("aria-expanded", String(!tucked));
    tab.setAttribute("aria-label", label);
    tab.title = `${label} (H for all)`;
  }

  private save() {
    const v: Partial<Record<DrawerId, boolean>> = {};
    for (const id of DRAWERS) v[id] = this.tucked(id);
    try { localStorage.setItem(DRAWERS_KEY, JSON.stringify(v)); } catch { /* private mode */ }
  }
}

/** The site header on the map page (Header.astro, compact): tucked to a sliver until its tab opens it. */
export function siteHeaderTab(tab: HTMLButtonElement, header: HTMLElement | null) {
  if (!header) { tab.hidden = true; return; }
  const set = (tucked: boolean) => {
    header.dataset.tucked = String(tucked);
    const label = tucked ? "Show the site menu" : "Hide the site menu";
    tab.setAttribute("aria-expanded", String(!tucked));
    tab.setAttribute("aria-label", label);
    tab.title = label;
  };
  set(header.dataset.tucked !== "false");
  tab.addEventListener("click", () => { peek(false); set(header.dataset.tucked !== "true"); });

  // With a mouse (desktop), resting the pointer on the top edge or the tab shows the header over the
  // map without resizing it, and moving away hides it again; the tab still pins it open (Ian, Dec 2).
  // Touch screens keep the tab alone.
  let timer = 0;
  function peek(on: boolean) {
    clearTimeout(timer);
    if (on && header!.dataset.tucked === "true") header!.dataset.peek = "true";
    else delete header!.dataset.peek;
  }
  if (!matchMedia("(hover: hover) and (pointer: fine)").matches) return;
  for (const el of [header, tab]) {
    el.addEventListener("mouseenter", () => { clearTimeout(timer); timer = window.setTimeout(() => peek(true), 120); });
    el.addEventListener("mouseleave", () => { clearTimeout(timer); timer = window.setTimeout(() => peek(false), 350); });
  }
}
