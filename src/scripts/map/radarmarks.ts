// The radar sites' status marks and types (S09), shared by the map's Radars layer (radars.ts)
// and the status page, without pulling MapLibre into the status page.
//
// Shape carries the status as well as color (the S02 rule: red against green never carries a
// distinction): a filled dot, an open ring, a cross, and a small gray ring for no report.

export type SiteStatus = "up" | "late" | "down" | "unknown";
/** NWS: the WSR-88Ds, from the NWS API. ECCC: Canada's radars, from Environment and Climate Change
 *  Canada's feed of new radar images (since Nov 30; files from before then have NWS sites only). */
export type Network = "NWS" | "ECCC";
export interface Site {
  id: string; name: string | null; lat: number; lon: number; status: SiteStatus;
  network?: Network;
  last_utc: string | null;            // NWS: Level II last received; ECCC: the newest image's time
  latency_s?: number | null; rda?: string | null; operability?: string | null;   // NWS only
  mode?: string | null; vcp?: string | null; alarm?: string | null;
  province?: string | null; age_s?: number | null;                             // ECCC only
  notice?: { listed?: string; reason?: string | null; since?: string | null; until?: string | null } | null;
}
export interface NetworkInfo {
  source?: string; updated: string | null; counts?: Partial<Record<SiteStatus, number>>;
  credit?: string; feed_error?: string | null; listening_since?: string | null;
}
export interface RadarDoc {
  schema: number; updated: string; counts: Partial<Record<SiteStatus, number>>;
  rules?: { late_age_s: number; late_latency_s: number; down_age_s: number } | null;
  networks?: Partial<Record<Network, NetworkInfo>>;
  sites: Site[];
}

export const networkOf = (s: Pick<Site, "network">): Network => (s.network === "ECCC" ? "ECCC" : "NWS");
/** The credit ECCC's Data Servers End-use Licence asks for, and the licence to link where possible. */
export const ECCC = {
  name: "Environment and Climate Change Canada",
  credit: "Data Source: Environment and Climate Change Canada",
  licence: "https://eccc-msc.github.io/open-data/licence/readme_en/",
};
export const NWS_API = "https://www.weather.gov/documentation/services-web-api";

export const STATUSES: SiteStatus[] = ["up", "late", "down", "unknown"];
// "up" is umber, not glass blue: a blue dot would sink into blue stratiform echo.
export const C = { up: "#2E241D", late: "#C98A2E", down: "#A3352A", unknown: "#66574A", paper: "#F3ECDE" };
export const STATUS_TEXT: Record<SiteStatus, string> = {
  up: "Sending data", late: "Late", down: "Down", unknown: "No report",
};

export const esc = (s: string) =>
  s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** The marks as small inline SVGs, for legends, popups and the status page. */
export function markSvg(s: SiteStatus, size = 12): string {
  const m = size / 2;
  const body = {
    up: `<circle cx="${m}" cy="${m}" r="${size * 0.34}" fill="${C.up}" stroke="${C.paper}" stroke-width="1"/>`,
    late: `<circle cx="${m}" cy="${m}" r="${size * 0.3}" fill="none" stroke="${C.late}" stroke-width="2"/>`,
    down: `<path d="M${size * 0.22} ${size * 0.22}L${size * 0.78} ${size * 0.78}M${size * 0.78} ${size * 0.22}L${size * 0.22} ${size * 0.78}" stroke="${C.down}" stroke-width="2.2" stroke-linecap="round"/>`,
    unknown: `<circle cx="${m}" cy="${m}" r="${size * 0.22}" fill="none" stroke="${C.unknown}" stroke-width="1.4"/>`,
  }[s];
  return `<svg class="map-radar-mark" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" aria-hidden="true">${body}</svg>`;
}
