// The place search's box (Ian, Nov 30): it opens beside the map's magnifier button, suggests as
// you type, and hands the chosen place to the map to pin. The data and the matching are find.ts.
import { Finder, type Hit, type PlaceData, type ZipData } from "./find";

const PLACES_URL = "/map/geo/places-v1.json";
const ZIPS_URL = "/map/geo/zips-v1.json";
const NO_PLACES = new Finder({ big: 0, rows: [] });       // coordinates still work without the list

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

async function getJson<T>(url: string): Promise<T> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${r.status} for ${url}`);
  return r.json() as Promise<T>;
}

export class FindBox {
  private finder: Finder | null = null;
  private placesReq: Promise<Finder | null> | null = null;
  private zipsReq: Promise<void> | null = null;
  private failed = false;
  private hits: Hit[] = [];
  private active = -1;
  private timer = 0;
  private opener: HTMLElement | null = null;
  private input: HTMLInputElement;
  private list: HTMLUListElement;

  constructor(private form: HTMLFormElement, private onPick: (h: Hit) => void) {
    this.input = form.querySelector("input")!;
    this.list = form.querySelector("ul")!;
    this.input.addEventListener("input", () => {
      clearTimeout(this.timer);
      this.timer = window.setTimeout(() => this.update(), 60);
    });
    this.input.addEventListener("keydown", (e) => this.key(e));
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (this.timer) { clearTimeout(this.timer); await this.update(); }
      this.choose(this.active);
    });
    this.list.addEventListener("pointerdown", (e) => e.preventDefault());     // keep the input's focus
    this.list.addEventListener("click", (e) => {
      const li = (e.target as Element).closest<HTMLElement>("[data-i]");
      if (li) this.choose(Number(li.dataset.i));
    });
    form.querySelector(".map-find-close")!.addEventListener("click", () => this.close());
    document.addEventListener("pointerdown", (e) => {
      const t = e.target as Node;
      if (this.isOpen && !form.contains(t) && !this.opener?.contains(t)) this.close(false);
    });
    window.addEventListener("resize", () => { if (this.isOpen) this.place(); });
  }

  get isOpen() { return !this.form.hidden; }

  open(opener: HTMLElement) {
    this.opener = opener;
    this.form.hidden = false;
    this.place();
    opener.setAttribute("aria-expanded", "true");
    this.input.focus();
    this.input.select();
    this.load();
    if (this.input.value.trim()) this.update();
  }

  close(refocus = true) {
    if (!this.isOpen) return;
    clearTimeout(this.timer);
    this.timer = 0;
    this.form.hidden = true;
    this.opener?.setAttribute("aria-expanded", "false");
    this.show([]);
    if (refocus) this.opener?.focus();
  }

  /** Beside its button: the box's right edge just left of the button, its top level with it. */
  private place() {
    const r = this.opener!.getBoundingClientRect();
    const vw = document.documentElement.clientWidth;
    this.form.style.top = `${Math.round(r.top)}px`;
    this.form.style.right = `${Math.round(vw - r.left + 6)}px`;
    this.form.style.width = `${Math.round(Math.min(340, r.left - 14))}px`;
  }

  private load(): Promise<Finder | null> {
    this.placesReq ??= getJson<PlaceData>(PLACES_URL)
      .then((p) => (this.finder = new Finder(p)))
      .catch((e) => { console.warn(e); this.failed = true; this.placesReq = null; return null; });
    return this.placesReq;
  }

  private loadZips(): Promise<void> {
    this.zipsReq ??= this.load()
      .then((f) => getJson<ZipData>(ZIPS_URL).then((z) => { (f ?? NO_PLACES).setZips(z); }))
      .catch((e) => { console.warn(e); this.zipsReq = null; });
    return this.zipsReq;
  }

  private async update() {
    this.timer = 0;
    const q = this.input.value;
    if (!q.trim()) { this.show([]); return; }
    const zip = /^\s*\d{1,5}\s*$/.test(q);
    const waitZips = zip ? this.loadZips() : null;
    const f = this.finder ?? (await this.load()) ?? NO_PLACES;
    let hits = f.search(q);
    if (zip && hits[0]?.kind === "note" && waitZips) {
      this.show(hits);                                      // "Loading ZIP codes…"
      await waitZips;
      if (this.input.value !== q) return;
      hits = f.search(q);
    }
    if (this.input.value !== q) return;                     // typed on in the meantime
    if (!hits.length) {
      hits = [{
        kind: "note", lat: 0, lon: 0, pinLabel: null,
        label: this.failed ? "Couldn't load the list of places" : "No places match",
        detail: this.failed ? "Latitude and longitude still work, such as 40.59, -105.08" : "Try a town and state, a ZIP code, or a latitude and longitude",
      }];
    }
    this.show(hits);
  }

  private show(hits: Hit[]) {
    this.hits = hits;
    this.active = hits.findIndex((h) => h.kind !== "note");
    this.list.innerHTML = hits.map((h, i) => {
      const note = h.kind === "note";
      return `<li id="map-find-o${i}" role="option"${note ? ` aria-disabled="true" class="map-find-note"` : ` data-i="${i}"`}>`
        + `<span class="map-find-label">${esc(h.label)}</span>${h.detail ? `<span class="map-find-detail">${esc(h.detail)}</span>` : ""}</li>`;
    }).join("");
    this.list.hidden = !hits.length;
    this.input.setAttribute("aria-expanded", String(hits.length > 0));
    this.mark();
  }

  private mark() {
    this.list.querySelectorAll("[role=option]").forEach((li, i) => li.setAttribute("aria-selected", String(i === this.active)));
    if (this.active >= 0) this.input.setAttribute("aria-activedescendant", `map-find-o${this.active}`);
    else this.input.removeAttribute("aria-activedescendant");
  }

  private key(e: KeyboardEvent) {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();                                  // not the map's Esc (unpin)
      this.close();
      return;
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const pick = this.hits.flatMap((h, i) => (h.kind === "note" ? [] : [i]));
    if (!pick.length) return;
    const k = pick.indexOf(this.active);
    this.active = pick[(k + (e.key === "ArrowDown" ? 1 : -1) + pick.length) % pick.length];
    this.mark();
    document.getElementById(`map-find-o${this.active}`)?.scrollIntoView({ block: "nearest" });
  }

  private choose(i: number) {
    const h = this.hits[i];
    if (!h || h.kind === "note") return;
    this.close(false);
    this.onPick(h);
  }
}
