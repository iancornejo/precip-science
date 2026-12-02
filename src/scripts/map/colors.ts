// Color tables (design/map/colormaps.py writes colormaps.json) turned into PNG palettes.
import data from "./colormaps.json";
import { paletteChunks } from "./png";
import type { LayerId } from "./layers";

export interface LegendItem { label: string; color: string }
export interface LegendStop { v: number; color: string }
export type Legend =
  | { kind: "categorical"; items: LegendItem[] }
  | { kind: "binned"; units: string; edges: number[]; colors: string[]; labels: number[] }
  | { kind: "matrix"; cols: number[]; rows: number[]; colors: string[]; colUnits: string; rowUnits: string; rowNote: string }
  | { kind: "continuous"; scale: "linear" | "log"; min: number; max: number; units: string;
      stops: LegendStop[]; ticks: number[]; bands?: { from: number; to: number; label: string }[] };

export interface Palette {
  id: string;
  label: string;
  rgba: Uint8Array;                     // 256 x RGBA, the whole table (legend, panel swatches)
  chunks: { plte: Uint8Array; trns: Uint8Array };   // echo only: missing and no-coverage clear
  legend: Legend;
}

/** Codes drawn as a wash rather than as echo: 254 missing, 255 no coverage. */
export const WASH_CODES = [254, 255];

function echoOnly(rgba: Uint8Array): Uint8Array {
  const out = rgba.slice();
  for (const c of WASH_CODES) out[4 * c + 3] = 0;
  return out;
}

type Raw = { layers: Record<string, { default: string; palettes: Record<string, { label: string; lut: string; legend: Legend }> }> };
const raw = data as unknown as Raw;

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(2 * i, 2), 16);
  return out;
}

const cache = new Map<string, Palette>();

/** The palette for a layer: `wanted` if it exists (?palette=artglass), else the layer's default. */
export function palette(layer: LayerId, wanted?: string | null): Palette {
  const iso = wanted ? /^iso(\d+)$/.exec(wanted) : null;
  if (iso) return isolated(layer, Number(iso[1]));
  const entry = raw.layers[layer];
  const id = wanted && entry.palettes[wanted] ? wanted : entry.default;
  const key = `${layer}/${id}`;
  let p = cache.get(key);
  if (!p) {
    const rgba = hexToBytes(entry.palettes[id].lut);
    p = { id, label: entry.palettes[id].label, rgba, chunks: paletteChunks(echoOnly(rgba)), legend: entry.palettes[id].legend };
    cache.set(key, p);
  }
  return p;
}

/**
 * The ID map with one matrix cell shown alone (Ian, Dec 2: choose a cell in the legend): the other
 * cells go clear; missing and no coverage keep their wash.
 */
function isolated(layer: LayerId, code: number): Palette {
  const key = `${layer}/iso${code}`;
  let p = cache.get(key);
  if (!p) {
    const base = palette(layer);
    const rgba = base.rgba.slice();
    for (let c = 1; c <= 16; c++) if (c !== code) rgba[4 * c + 3] = 0;
    p = { ...base, id: `iso${code}`, rgba, chunks: paletteChunks(echoOnly(rgba)) };
    cache.set(key, p);
  }
  return p;
}

const washCache = new Map<string, { plte: Uint8Array; trns: Uint8Array }>();

/**
 * The wash (missing and no-coverage codes only) for a layer. It's drawn by its own layers, which
 * switch frames instantly: it barely changes between frames, and two semi-transparent washes
 * overlapping during a crossfade would darken it for a moment on every frame.
 */
export function washChunks(layer: LayerId): { plte: Uint8Array; trns: Uint8Array } {
  let w = washCache.get(layer);
  if (!w) {
    const full = palette(layer).rgba;
    const rgba = new Uint8Array(1024);
    for (const c of WASH_CODES) rgba.set(full.subarray(4 * c, 4 * c + 4), 4 * c);
    w = paletteChunks(rgba);
    washCache.set(layer, w);
  }
  return w;
}

export function isDefaultPalette(layer: LayerId, id: string): boolean {
  return raw.layers[layer].default === id;
}

/** The palettes a layer offers, default first: [{id, label}]. */
export function paletteChoices(layer: LayerId): { id: string; label: string }[] {
  const e = raw.layers[layer];
  const ids = [e.default, ...Object.keys(e.palettes).filter((k) => k !== e.default)];
  return ids.map((id) => ({ id, label: e.palettes[id].label }));
}

export function cssColor(p: Palette, code: number): string {
  const i = 4 * code;
  return `rgb(${p.rgba[i]} ${p.rgba[i + 1]} ${p.rgba[i + 2]} / ${(p.rgba[i + 3] / 255).toFixed(3)})`;
}
