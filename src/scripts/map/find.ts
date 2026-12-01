// The place search (Ian, Nov 30): a city and state, a ZIP code, or a latitude and longitude, to
// a point to pin. Places are GeoNames' (CC BY 4.0), U.S. places of 500 or more people, most
// populous first; ZIP codes are the Census Bureau's ZIP Code Tabulation Areas (design/map/places.py).
// Both files load only when the search opens, and the search runs here: no query leaves the browser.
// No imports, so `node find.ts` can test it on its own.

export interface Hit {
  kind: "place" | "zip" | "coords" | "note";
  label: string;            // "Fort Collins, CO", "80521", "40.59° N, 105.08° W"
  detail: string;           // "near Fort Collins, CO", or the note itself
  lat: number;
  lon: number;
  pinLabel: string | null;  // what the point panel calls the pinned point
}

export interface PlaceData { big: number; rows: [string, string, number, number][] }
export interface ZipData { rows: [string, number, number][] }

// The MRMS grid (the map's frames), a little inside its edges.
const GRID = { west: -129.99, east: -60.01, south: 20.01, north: 54.99 };
export const inGrid = (lat: number, lon: number) =>
  lat >= GRID.south && lat <= GRID.north && lon >= GRID.west && lon <= GRID.east;

export const STATES: Record<string, string> = {
  AL: "Alabama", AZ: "Arizona", AR: "Arkansas", CA: "California", CO: "Colorado", CT: "Connecticut",
  DE: "Delaware", DC: "District of Columbia", FL: "Florida", GA: "Georgia", ID: "Idaho", IL: "Illinois",
  IN: "Indiana", IA: "Iowa", KS: "Kansas", KY: "Kentucky", LA: "Louisiana", ME: "Maine", MD: "Maryland",
  MA: "Massachusetts", MI: "Michigan", MN: "Minnesota", MS: "Mississippi", MO: "Missouri", MT: "Montana",
  NE: "Nebraska", NV: "Nevada", NH: "New Hampshire", NJ: "New Jersey", NM: "New Mexico", NY: "New York",
  NC: "North Carolina", ND: "North Dakota", OH: "Ohio", OK: "Oklahoma", OR: "Oregon", PA: "Pennsylvania",
  RI: "Rhode Island", SC: "South Carolina", SD: "South Dakota", TN: "Tennessee", TX: "Texas", UT: "Utah",
  VT: "Vermont", VA: "Virginia", WA: "Washington", WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming",
};

/** Lower case, no accents or punctuation, single spaces: "Cañon City" -> "canon city". */
export function normalize(s: string): string {
  return s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/[’'`.]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
}

// Both spellings match: "St. Louis" under "st louis" and "saint louis", "Fort Collins" under "ft collins" too.
const SWAPS: [RegExp, string][] = [
  [/\bsaint\b/g, "st"], [/\bst\b/g, "saint"], [/\bsainte\b/g, "ste"], [/\bste\b/g, "sainte"],
  [/\bfort\b/g, "ft"], [/\bft\b/g, "fort"], [/\bmount\b/g, "mt"], [/\bmt\b/g, "mount"],
];
function spellings(n: string): string[] {
  const out = new Set([n]);
  for (const [re, to] of SWAPS) if (re.test(n)) out.add(n.replace(re, to));
  return [...out];
}

const STATE_BY_NAME = new Map(Object.entries(STATES).map(([ab, name]) => [normalize(name), ab]));

/** "Fort Collins, CO" or "fort collins colorado" -> name "fort collins", state CO. */
function splitState(q: string): { name: string; states: string[] | null }[] {
  const out: { name: string; states: string[] | null }[] = [];
  const comma = q.lastIndexOf(",");
  if (comma >= 0) {
    const name = normalize(q.slice(0, comma));
    const st = normalize(q.slice(comma + 1));
    if (!st) return [{ name, states: null }];
    const ab = st.toUpperCase();
    const states = Object.keys(STATES).filter((s) => s === ab || s.startsWith(ab) || normalize(STATES[s]).startsWith(st));
    return [{ name, states: states.length ? states : [] }];
  }
  const n = normalize(q);
  const words = n.split(" ");
  for (let k = Math.min(3, words.length - 1); k >= 1; k--) {      // the last 1 to 3 words as a state
    const tail = words.slice(-k).join(" ");
    const ab = k === 1 && tail.length === 2 ? tail.toUpperCase() : null;
    const st = ab && STATES[ab] ? ab : STATE_BY_NAME.get(tail);
    if (st) { out.push({ name: words.slice(0, -k).join(" "), states: [st] }); break; }
  }
  out.push({ name: n, states: null });
  return out;
}

const KM_PER_DEG = 111.2;
function km(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const x = (lon2 - lon1) * Math.cos(((lat1 + lat2) / 2) * (Math.PI / 180));
  return Math.hypot(x, lat2 - lat1) * KM_PER_DEG;
}

export const fmtCoord = (lat: number, lon: number) =>
  `${Math.abs(lat).toFixed(2)}° ${lat >= 0 ? "N" : "S"}, ${Math.abs(lon).toFixed(2)}° ${lon >= 0 ? "E" : "W"}`;

/**
 * A latitude and longitude in most of the ways people write them: "40.59, -105.08",
 * "40.59 -105.08", "40.59N 105.08W", "N40.59 W105.08", "40°35'N 105°5'W", "40 35 24 N 105 5 W".
 * Without N/S/E/W the first number is the latitude, unless only the second can be. On this
 * map a longitude typed without its minus sign is read as west when only west lands on the map.
 */
export function parseLatLon(raw: string): { lat: number; lon: number; westAssumed: boolean } | null {
  const s = raw.trim().toUpperCase()
    .replace(/[−–—]/g, "-").replace(/[º˚]/g, "°").replace(/[′’‘]/g, "'").replace(/[″“”]|''/g, '"');
  if (!/^[\s\d.,;°'"+\-NSEW]*$/.test(s) || !/\d/.test(s)) return null;
  type Tok = { num?: number; neg?: boolean; mark?: string; hemi?: string; sep?: boolean };
  const toks: Tok[] = [];
  const re = /([NSEW])|([+-]?)(\d+(?:\.\d+)?)\s*([°'"]?)|([,;])|(\s+)/gy;
  let m: RegExpExecArray | null;
  let pos = 0;
  while (pos < s.length && (m = re.exec(s))) {
    pos = re.lastIndex;
    if (m[1]) toks.push({ hemi: m[1] });
    else if (m[3]) toks.push({ num: Number(m[3]), neg: m[2] === "-", mark: m[4] });
    else if (m[5]) toks.push({ sep: true });
  }
  if (pos < s.length) return null;
  // Split into two groups: at a comma, else after a hemisphere letter that ends a group, else
  // where a new degrees value starts, else in half.
  const groups: Tok[][] = [[]];
  const hasSep = toks.some((t) => t.sep);
  const nums = toks.filter((t) => t.num !== undefined);
  const prefixStyle = toks[0]?.hemi !== undefined;
  for (const t of toks) {
    let g = groups[groups.length - 1];
    if (t.sep) { if (g.length) groups.push([]); continue; }
    if (!hasSep) {
      const gNums = g.filter((x) => x.num !== undefined);
      const startsNew = prefixStyle
        ? t.hemi !== undefined && g.length > 0
        : (g.some((x) => x.hemi !== undefined) && t.num !== undefined)
          || (t.num !== undefined && t.mark === "°" && gNums.some((x) => x.mark === "°"));
      if (startsNew) { groups.push([]); g = groups[groups.length - 1]; }
    }
    g.push(t);
  }
  let gs = groups.filter((g) => g.length);
  if (gs.length === 1 && !gs[0].some((t) => t.hemi) && !gs[0].some((t) => t.mark) && [2, 4, 6].includes(nums.length)) {
    const h = nums.length / 2;                                        // "40 35 105 5" or "40.6 -105.1"
    gs = [nums.slice(0, h), nums.slice(h)];
  }
  if (gs.length !== 2) return null;
  const value = (g: Tok[]): { v: number; hemi: string | null } | null => {
    const ns = g.filter((t) => t.num !== undefined);
    const hs = g.filter((t) => t.hemi !== undefined);
    if (!ns.length || ns.length > 3 || hs.length > 1) return null;
    const [d, mi = { num: 0 }, se = { num: 0 }] = ns;
    if (ns.length > 1 && (!Number.isInteger(d.num) || mi.num! >= 60 || se.num! >= 60 || (ns.length > 2 && !Number.isInteger(mi.num)))) return null;
    if (ns.slice(1).some((t) => t.neg)) return null;
    let v = d.num! + mi.num! / 60 + se.num! / 3600;
    const hemi = hs[0]?.hemi ?? null;
    if (d.neg) v = -v;
    if (hemi === "S" || hemi === "W") { if (d.neg) return null; v = -v; }
    return { v, hemi };
  };
  const a = value(gs[0]), b = value(gs[1]);
  if (!a || !b) return null;
  const isLat = (h: string | null) => h === "N" || h === "S";
  const isLon = (h: string | null) => h === "E" || h === "W";
  let lat: number, lon: number;
  if (a.hemi || b.hemi) {
    if ((isLat(a.hemi) && isLat(b.hemi)) || (isLon(a.hemi) && isLon(b.hemi))) return null;
    [lat, lon] = isLon(a.hemi) || isLat(b.hemi) ? [b.v, a.v] : [a.v, b.v];
  } else {
    [lat, lon] = Math.abs(a.v) > 90 && Math.abs(b.v) <= 90 ? [b.v, a.v] : [a.v, b.v];
  }
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  let westAssumed = false;
  if (!a.hemi && !b.hemi && lon > 0 && !inGrid(lat, lon) && inGrid(lat, -lon)) { lon = -lon; westAssumed = true; }
  return { lat, lon, westAssumed };
}

export class Finder {
  private places: PlaceData;
  private zips: ZipData | null;
  private keys: string[][];

  constructor(places: PlaceData, zips: ZipData | null = null) {
    this.places = places;
    this.zips = zips;
    this.keys = places.rows.map((r) => spellings(normalize(r[0])));
  }

  setZips(z: ZipData) { this.zips = z; }

  /** The nearest place of 2,500 or more people within 30 km, else the nearest place within 40 km. */
  near(lat: number, lon: number): string | null {
    let best = -1, bestD = 30, any = -1, anyD = 40;
    this.places.rows.forEach((r, i) => {
      if (Math.abs(r[2] - lat) > 0.4) return;
      const d = km(lat, lon, r[2], r[3]);
      if (i < this.places.big && d < bestD) { best = i; bestD = d; }
      if (d < anyD) { any = i; anyD = d; }
    });
    const i = best >= 0 ? best : any;
    return i >= 0 ? `${this.places.rows[i][0]}, ${this.places.rows[i][1]}` : null;
  }

  search(q: string, limit = 7): Hit[] {
    const raw = q.trim();
    if (!raw) return [];
    const ll = parseLatLon(raw);
    if (ll) {
      const where = inGrid(ll.lat, ll.lon) ? this.near(ll.lat, ll.lon) : null;
      return [{
        kind: "coords", label: fmtCoord(ll.lat, ll.lon), lat: ll.lat, lon: ll.lon, pinLabel: null,
        detail: !inGrid(ll.lat, ll.lon) ? "outside the radar map" : `${ll.westAssumed ? "read as west · " : ""}${where ? `near ${where}` : "latitude, longitude"}`,
      }];
    }
    if (/^\d{1,5}$/.test(raw)) return this.zipHits(raw, limit);
    const seen = new Set<number>();
    const hits: Hit[] = [];
    for (const { name, states } of splitState(raw)) {
      if (!name || (states && !states.length)) continue;
      const tiers: number[][] = [[], [], []];
      this.places.rows.forEach((r, i) => {
        if (seen.has(i) || (states && !states.includes(r[1]))) return;
        let t = 3;
        for (const k of this.keys[i]) {
          if (k === name) { t = 0; break; }
          if (k.startsWith(name)) t = Math.min(t, 1);
          else if (t > 2 && k.includes(` ${name}`)) t = 2;
        }
        if (t < 3 && tiers[t].length < limit) tiers[t].push(i);
      });
      for (const i of tiers.flat()) {
        if (hits.length >= limit) break;
        seen.add(i);
        const [n, st, lat, lon] = this.places.rows[i];
        hits.push({ kind: "place", label: `${n}, ${st}`, detail: STATES[st], lat, lon, pinLabel: `${n}, ${st}` });
      }
    }
    return hits;
  }

  private zipHits(z: string, limit: number): Hit[] {
    if (!this.zips) return [{ kind: "note", label: "Loading ZIP codes…", detail: "", lat: 0, lon: 0, pinLabel: null }];
    if (z.length < 3) return [{ kind: "note", label: "Type at least 3 digits of a ZIP code", detail: "", lat: 0, lon: 0, pinLabel: null }];
    const rows = this.zips.rows;
    let lo = 0, hi = rows.length;                         // rows are sorted: binary search for the prefix
    while (lo < hi) { const mid = (lo + hi) >> 1; if (rows[mid][0] < z) lo = mid + 1; else hi = mid; }
    const hits: Hit[] = [];
    for (let i = lo; i < rows.length && rows[i][0].startsWith(z) && hits.length < limit; i++) {
      const [code, lat, lon] = rows[i];
      const where = this.near(lat, lon);
      hits.push({ kind: "zip", label: code, detail: where ? `ZIP code near ${where}` : "ZIP code", lat, lon, pinLabel: `ZIP ${code}` });
    }
    if (!hits.length) {
      hits.push({
        kind: "note", label: z.length === 5 ? `No mapped ZIP code ${z}` : `No ZIP codes start ${z}`, lat: 0, lon: 0, pinLabel: null,
        detail: z.length === 5 ? "P.O. box and single-building ZIP codes have no area; try the town" : "",
      });
    }
    return hits;
  }
}
