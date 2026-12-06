// The five map layers and how their 8-bit frame codes turn back into values.
// Mirrors pipeline/live/encode.py (D28): 255 = no coverage, 254 = missing, 0 = no echo or
// no precipitation. Keep the two in step if the encoding ever changes (index.json carries
// each layer's encoding too, as a check).

export type View = "all" | "rain" | "snow";
export type LayerId = "echo_type" | "convectivity" | "composite" | "precip_rate" | "precip_flag"
  | `idur_${View}` | `qpe48_${View}` | "qpe1h" | "snow_share1h" | "storms";
export const VIEWS: View[] = ["all", "rain", "snow"];
export const VIEW_NAMES: Record<View, string> = { all: "All", rain: "Rain", snow: "Snow" };
/** The 2-min layers, then S20's hourly ones (intensity-duration and 48-h precipitation, per view). */
export const BASE_LAYERS: LayerId[] = ["echo_type", "convectivity", "composite", "precip_rate", "precip_flag"];
export const LAYER_ORDER: LayerId[] = [...BASE_LAYERS, ...VIEWS.map((v) => `idur_${v}` as LayerId), ...VIEWS.map((v) => `qpe48_${v}` as LayerId), "storms"];
/** S12: TITAN's storms, drawn over the composite reflectivity at the same time (storms.ts). */
export const isStorms = (layer: LayerId) => layer === "storms";
/** The layer whose frames are drawn as the raster: the storm layer's is the composite. */
export const rasterOf = (layer: LayerId): LayerId => (layer === "storms" ? "composite" : layer);
/** Not drawn: each hour's QPE and snow share, for a pinned point's precip periods (idurpoint.ts). */
export const HOURLY_INPUTS: LayerId[] = ["qpe1h", "snow_share1h"];

/** S20's layers: hourly, about 90 min after the hour, in Rain, Snow and All views (D61, D62). */
export type Family = "idur" | "qpe48";
export function family(layer: LayerId): Family | null {
  return layer.startsWith("idur_") ? "idur" : layer.startsWith("qpe48_") ? "qpe48" : null;
}
export function viewOf(layer: LayerId): View | null {
  const f = family(layer);
  return f ? (layer.slice(f.length + 1) as View) : null;
}
export const isHourly = (layer: LayerId) => family(layer) !== null;
/** The menu's radio for a layer: one per family (its All entry stands for the three views). */
export const menuValue = (layer: LayerId): string => (family(layer) ? `${family(layer)}_all` : layer);

export const NO_COVERAGE = 255;
export const MISSING = 254;

export interface LayerInfo {
  label: string;          // menu and panel label
  short: string;          // shorthand, HTML (Ian, Nov 30): the phone chips show only this
  title: string;          // legend title
  page: string;           // its product page, linked by the (i) beside the legend title
  group: "EcConus 2D" | "MRMS" | "Intensity–duration" | "Storms";
  key: string;            // keyboard shortcut
}

// Shorthands: EC is the echo class (ECCO's echo type; ET would read as echo tops), C_v convectivity,
// Z_h reflectivity (the column's strongest), PR precipitation rate, PT precipitation type.
export const LAYERS: Record<LayerId, LayerInfo> = {
  echo_type: { label: "Echo type", short: "EC", title: "Echo type (ECCO)", page: "/products/ecconus/", group: "EcConus 2D", key: "1" },
  convectivity: { label: "Convectivity", short: "C<sub>v</sub>", title: "Convectivity (ECCO)", page: "/products/ecconus/", group: "EcConus 2D", key: "2" },
  composite: { label: "Reflectivity", short: "Z<sub>h</sub>", title: "Composite reflectivity", page: "/products/ecconus/#the-raw-mrms-layers", group: "MRMS", key: "3" },
  precip_rate: { label: "Precip rate", short: "PR", title: "Precipitation rate", page: "/products/ecconus/#the-raw-mrms-layers", group: "MRMS", key: "4" },
  precip_flag: { label: "Precip type", short: "PT", title: "Precipitation type", page: "/products/ecconus/#the-raw-mrms-layers", group: "MRMS", key: "5" },
  ...Object.fromEntries(VIEWS.flatMap((v) => [
    [`idur_${v}`, { label: "Intensity–duration", short: "ID", title: `Intensity and duration (${v})`,
      page: "/products/intensity-duration/", group: "Intensity–duration", key: v === "all" ? "6" : "" }],
    [`qpe48_${v}`, { label: "48-hr precip", short: "P<sub>48</sub>", title: `Precipitation, 48 hr (${v})`,
      page: "/products/intensity-duration/", group: "Intensity–duration", key: v === "all" ? "7" : "" }],
  ])),
  qpe1h: { label: "1-hr precip", short: "P<sub>1</sub>", title: "Precipitation, 1 hr", page: "/products/intensity-duration/", group: "Intensity–duration", key: "" },
  snow_share1h: { label: "Snow share", short: "S", title: "Snow share of the hour", page: "/products/intensity-duration/", group: "Intensity–duration", key: "" },
  storms: { label: "Storms", short: "ST", title: "Storms (TITAN)", page: "/products/storms/", group: "Storms", key: "8" },
} as Record<LayerId, LayerInfo>;

/** P48's units: mm by default, inches on its legend's switch (Ian, Dec 2; the ID map stays metric). */
export type PrecipUnits = "mm" | "in";
let precipUnits: PrecipUnits = "mm";
export const getPrecipUnits = () => precipUnits;
export function setPrecipUnits(u: PrecipUnits) { precipUnits = u; }
/** mm -> inches, as text: 0.01, 0.4, 2.8, 12 */
export function inchText(mm: number): string {
  const v = mm / 25.4;
  return v < 0.1 ? v.toFixed(2) : v < 10 ? v.toFixed(1) : String(Math.round(v));
}

/** D60 (decided Dec 1): the matrix's duration columns (hr) and rate rows (mm/hr; snow liquid equivalent). */
export const DURATION_EDGES_H = [0, 6, 12, 24, 48];
/** Each S20 map covers the 48 hr ending at its time (the frame's time is the window's end). */
export const WINDOW_HOURS = 48;
export const RATE_EDGES: Record<View, number[]> = { all: [0, 2.5, 7.5, 12.5], rain: [0, 2.5, 7.5, 12.5], snow: [0, 0.5, 1, 2.5] };

/** A matrix code (1-16) -> its column and row, and words for it. */
export function cell(code: number, view: View): { col: number; row: number; text: string } | null {
  if (code < 1 || code > 16) return null;
  const col = Math.floor((code - 1) / 4), row = (code - 1) % 4;
  const d = DURATION_EDGES_H, r = RATE_EDGES[view];
  const dur = `${d[col]}–${d[col + 1]} hr`;
  const rate = row === 3 ? `over ${r[3]} mm/hr` : `${r[row]}–${r[row + 1]} mm/hr`;
  return { col, row, text: `${dur} at ${rate}` };
}

/** Layers that share the composite's times (one frame per MRMS composite). */
export const COMPOSITE_LAYERS: LayerId[] = ["echo_type", "convectivity", "composite"];

const ECHO_NAMES: Record<number, string> = { 0: "No echo", 1: "Stratiform", 2: "Mixed", 3: "Convective" };
export const FLAG_NAMES: Record<number, string> = {
  0: "No precipitation", 1: "Warm stratiform rain", 2: "Warm stratiform rain", 3: "Snow", 4: "Snow",
  6: "Convective rain", 7: "Rain with hail", 10: "Cold stratiform rain",
  91: "Tropical stratiform mix", 96: "Tropical convective mix",
};

export const convectivity = (code: number) => (code - 1) / 250;
export const dbz = (code: number) => code * 0.5 - 30.5;
export const rainRate = (code: number) => 0.1 * 10 ** ((code - 1) / 60);

/**
 * A value for the panel, or null where there's nothing to say (no coverage, missing). Numbers also
 * come in parts (`pre`, `num`, `unit`), so the panel can hold the number in a fixed-width slot and
 * the units stay put as the value changes (Ian, Nov 30).
 */
export interface Reading { text: string; value: number | null; code: number; pre?: string; num?: string; unit?: string }

/** The number slot's width in em for each numeric layer: its widest usual value in fixed digits (0.64 em, a point 0.3 em). */
export const NUM_WIDTH: Partial<Record<LayerId, number>> = {
  composite: 2.86,        // −30.0
  convectivity: 2.22,     // 0.62
  precip_rate: 2.22,      // 0.25, 2.5, 23, 100 (the code's ceiling, 1412, would push its units a little)
  qpe48_all: 2.22, qpe48_rain: 2.22, qpe48_snow: 2.22,   // 0.25, 2.5, 23, 140 mm
};

export function describe(layer: LayerId, code: number): Reading {
  if (code === NO_COVERAGE) return { text: "No coverage", value: null, code };
  if (code === MISSING) return { text: "Missing", value: null, code };
  if (layer === "storms") return describe("composite", code);
  switch (layer) {
    case "echo_type":
      return { text: ECHO_NAMES[code] ?? `Code ${code}`, value: code, code };
    case "convectivity": {
      if (code === 0) return { text: "No echo", value: null, code };
      const n = convectivity(code).toFixed(2);
      return { text: n, value: convectivity(code), code, num: n, unit: "" };
    }
    case "composite": {
      if (code === 0) return { text: "No echo", value: null, code };
      if (code === 1) return { text: "≤ −30 dBZ", value: -30, code, pre: "≤ ", num: "−30", unit: "dBZ" };
      const n = formatNumber(dbz(code), 1);
      return { text: `${n} dBZ`, value: dbz(code), code, num: n, unit: "dBZ" };
    }
    case "precip_rate": {
      if (code === 0) return { text: "None", value: 0, code };
      if (code === 1) return { text: "≤ 0.1 mm/hr", value: 0.1, code, pre: "≤ ", num: "0.1", unit: "mm/hr" };
      const n = formatRate(rainRate(code));
      return { text: `${n} mm/hr`, value: rainRate(code), code, num: n, unit: "mm/hr" };
    }
    case "precip_flag":
      return { text: FLAG_NAMES[code] ?? `Type ${code}`, value: code, code };
  }
  const v = viewOf(layer)!;
  if (family(layer) === "idur") {
    if (code === 0) return { text: "No precip period", value: null, code };
    const c = cell(code, v);
    return { text: c ? c.text : `Code ${code}`, value: code, code };
  }
  if (code === 0 || rainRate(code) < 0.25) return { text: "None", value: 0, code };
  const mm = rainRate(code);
  const n = precipUnits === "in" ? inchText(mm) : formatRate(mm);
  return { text: `${n} ${precipUnits}`, value: mm, code, num: n, unit: precipUnits };
}

/** Convectivity's class, from the EccoPy thresholds (0.4 and 0.5). */
export function convectivityClass(c: number): string {
  return c >= 0.5 ? "convective" : c >= 0.4 ? "mixed" : "stratiform";
}

export function formatRate(r: number): string {
  return r >= 10 ? Math.round(r).toString() : r >= 1 ? r.toFixed(1) : r.toFixed(2);
}

/** Numbers with a true minus sign (U+2212), as the site's typography uses. */
export function formatNumber(v: number, digits: number): string {
  const s = Math.abs(v).toFixed(digits);
  return v < 0 && Number(s) !== 0 ? `−${s}` : s;
}
