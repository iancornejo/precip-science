// Times for the map: UTC first (as meteorologists read them), local time second.

const pad = (n: number) => String(n).padStart(2, "0");
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function utcClock(t: number): string {
  const d = new Date(t);
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

export function utcDay(t: number): string {
  const d = new Date(t);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

/** "Nov 25, 2026, 17:50 UTC": saved images are read later and elsewhere, so always the full date. */
export function utcStamp(t: number): string {
  const d = new Date(t);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}, ${utcClock(t)} UTC`;
}

/** "20261125T1750Z", for file names. */
export function fileStamp(t: number): string {
  return new Date(t).toISOString().slice(0, 16).replace(/[-:]/g, "") + "Z";
}

const localFmt = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit", timeZoneName: "short" });
export function localClock(t: number): string {
  return localFmt.format(new Date(t));
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/**
 * Geom has no tabular figures: wrap each digit so a changing number doesn't jitter (base.css
 * .fixed-digits). `slots` pads on the left with blank digit-wide slots, so "9" and "10" take
 * the same room and what follows them stays put (Ian, Nov 30).
 */
export function fixedDigits(s: string, slots = 0): string {
  const pad = Math.max(0, slots - s.replace(/[^0-9]/g, "").length);
  return "<span></span>".repeat(pad) + s.replace(/[0-9]/g, (d) => `<span>${d}</span>`);
}
const fixed = (s: string, slots = 0) => `<span class="fixed-digits">${fixedDigits(s, slots)}</span>`;

/**
 * The local clock with steady digits. With `pad`, "␣9:58 AM MST" takes the room of "10:02 AM MST"
 * (mid-line, after the UTC time); without, it starts a line cleanly (the phone's second line).
 */
export function localClockHtml(t: number, pad = true): string {
  return localFmt.formatToParts(new Date(t)).map((p) =>
    p.type === "hour" ? fixed(p.value, pad ? 2 : 0) : p.type === "minute" ? fixed(p.value) : esc(p.value)).join("");
}

/** "3 min ago", "1 h 20 min ago". */
export function ago(t: number, now = Date.now()): string {
  const min = Math.max(0, Math.round((now - t) / 60e3));
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h} h ${m} min ago` : `${h} h ago`;
}

/** ago() with steady digits; `pad` gives hours and minutes two slots each, for a line that changes every frame. */
export function agoHtml(t: number, now = Date.now(), pad = false): string {
  const min = Math.max(0, Math.round((now - t) / 60e3));
  const n = (v: number) => fixed(String(v), pad ? 2 : 0);
  if (min < 1) return "just now";
  if (min < 60) return `${n(min)} min ago`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m || pad ? `${n(h)} h ${n(m)} min ago` : `${n(h)} h ago`;
}

/**
 * The full stamp: "17:02 UTC · 10:02 AM MST", with the date when it isn't today (UTC), or on
 * every frame with `withDate` (a loop that reaches back past midnight UTC), so the line keeps
 * one shape as it plays.
 */
export function stamp(t: number, now = Date.now(), withDate = false): { html: string; text: string; local: string; localHtml: string; localLineHtml: string } {
  const showDay = withDate || utcDay(t) !== utcDay(now);
  const d = new Date(t);
  const day = showDay ? `${utcDay(t)}, ` : "";
  const dayHtml = showDay ? `${MONTHS[d.getUTCMonth()]} ${fixed(String(d.getUTCDate()), 2)}, ` : "";
  const text = `${day}${utcClock(t)} UTC · ${localClock(t)}`;
  const localHtml = localClockHtml(t);
  const html = `${dayHtml}${fixed(utcClock(t))} UTC<span class="map-local"> · ${localHtml}</span>`;
  return { html, text, local: localClock(t), localHtml, localLineHtml: localClockHtml(t, false) };
}
