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
 * .fixed-digits). Numbers stay left-aligned; `slots` adds blank digit-wide slots after them, so
 * "9" takes the room of "10" and the units that follow keep their place (Ian, Nov 30).
 */
export function fixedDigits(s: string, slots = 0): string {
  const pad = Math.max(0, slots - s.replace(/[^0-9]/g, "").length);
  return s.replace(/[0-9]/g, (d) => `<span>${d}</span>`) + "<span></span>".repeat(pad);
}
const fixed = (s: string, slots = 0) => `<span class="fixed-digits">${fixedDigits(s, slots)}</span>`;
const BLANK = `<span class="fixed-digits"><span></span></span>`;    // one digit's width

/** The local clock with steady digits, left-aligned: "9:58␣ AM MST", so AM and the zone sit where they do after "10:02". */
export function localClockHtml(t: number): string {
  const parts = localFmt.formatToParts(new Date(t));
  const short = parts.find((p) => p.type === "hour")?.value.length === 1;
  return parts.map((p) =>
    p.type === "hour" ? fixed(p.value) : p.type === "minute" ? fixed(p.value) + (short ? BLANK : "") : esc(p.value)).join("");
}

/** "3 min ago", "1 hr 20 min ago" (Ian, Dec 2: hours are "hr" across the site). */
export function ago(t: number, now = Date.now()): string {
  const min = Math.max(0, Math.round((now - t) / 60e3));
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h} hr ${m} min ago` : `${h} hr ago`;
}

/** ago() with steady digits; `pad` gives hours and minutes two slots each (left-aligned), for a line that changes every frame. */
export function agoHtml(t: number, now = Date.now(), pad = false): string {
  const min = Math.max(0, Math.round((now - t) / 60e3));
  const n = (v: number) => fixed(String(v), pad ? 2 : 0);
  if (min < 1) return "just now";
  if (min < 60) return `${n(min)} min ago`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m || pad ? `${n(h)} hr ${n(m)} min ago` : `${n(h)} hr ago`;
}

/**
 * The full stamp: "17:02 UTC · 10:02 AM MST", with the date when it isn't today (UTC), or on
 * every frame with `withDate` (a loop that reaches back past midnight UTC), so the line keeps
 * one shape as it plays.
 */
export function stamp(t: number, now = Date.now(), withDate = false): { html: string; text: string; local: string; localHtml: string } {
  const showDay = withDate || utcDay(t) !== utcDay(now);
  const d = new Date(t);
  const day = showDay ? `${utcDay(t)}, ` : "";
  const date = d.getUTCDate();
  const dayHtml = showDay ? `${MONTHS[d.getUTCMonth()]} ${fixed(String(date))},${date < 10 ? BLANK : ""} ` : "";
  const text = `${day}${utcClock(t)} UTC · ${localClock(t)}`;
  const localHtml = localClockHtml(t);
  const html = `${dayHtml}${fixed(utcClock(t))} UTC<span class="map-local"> · ${localHtml}</span>`;
  return { html, text, local: localClock(t), localHtml };
}

// no blank digit slot after a one-digit date here: a window's time doesn't change as a loop plays
const dayHtml = (t: number) => {
  const d = new Date(t);
  return `${MONTHS[d.getUTCMonth()]} ${fixed(String(d.getUTCDate()))}, `;
};

/**
 * S20's maps cover a period, not a moment (Ian, Dec 2): the 48 hr ending at the frame's time. `html`
 * is the time bar's first line ("48 hr ending Dec 2, 19:00 UTC · 12:00 PM MST"; phones, short of room,
 * keep "19:00 UTC" and give the dates on the second line), `startHtml` the start for wider screens'
 * second line ("Nov 30, 19:00", UTC as the first line says), `datesText` the phones' ("Nov 30 – Dec 2").
 * A window starts and ends at the same clock time, 48 hr apart.
 */
export function windowStamp(end: number, hours: number): { html: string; startHtml: string; datesText: string; localHtml: string; text: string; short: string; start: number } {
  const start = end - hours * 3600e3;
  const short = `${hours} hr ending ${utcDay(end)}, ${utcClock(end)} UTC`;
  return {
    html: `<span class="map-wide">${hours} hr ending ${dayHtml(end)}</span>${fixed(utcClock(end))} UTC<span class="map-local"> · ${localClockHtml(end)}</span>`,
    startHtml: `${dayHtml(start)}${fixed(utcClock(start))}`,
    datesText: `${utcDay(start)} – ${utcDay(end)}`,
    localHtml: localClockHtml(end),
    text: `${short} (${localClock(end)}), from ${utcDay(start)}, ${utcClock(start)} UTC`,
    short,
    start,
  };
}
