// The storm layer's look (S12), shared by the map (storms.ts) and its time legend (legend.ts).
//
// Ian's design (Dec 3): each storm's outline over the composite reflectivity; its track behind it,
// bluer and fainter with age; ahead of it, greener with lead, its forecast (dashed) or, scrolled back
// in time, what it went on to do (solid). Now is black. D44 (Dec 6): the whole track behind, and
// 60 min ahead. Blue against green, and solid against dashed, held up under the S11 CVD checks.

/** G3: a family first seen less than this long ago is drawn faintly and gets no forecast. */
export const YOUNG_MIN = 10;
/** The time legend's past side, in minutes; older parts of a track keep its last color. */
export const PAST_MIN = 180;
/** D44: how far ahead, in minutes (TREND's 60-min forecast, or what the storm did next). */
export const AHEAD_MIN = 60;

/**
 * Minutes from now (negative: before) and their colors. Dec 9 (Ian asked for a contrast check): the
 * ends darkened, since the old light blue sank into the 10-15 dBZ blues and the forecast's green into
 * the 15-20 dBZ greens. Worst cases, as CIEDE2000 differences over every ChaseSpectral color: against
 * faded echo, 3 -> 9 (line) and 9.5 -> 20 (line against its halo); full echo, 1.7 -> 10.6 and 14 -> 27.
 */
export const TIME_STOPS: [number, string][] = [
  [-180, "#7088C2"],
  [-60, "#2F4B9A"],
  [-15, "#26356C"],
  [0, "#1B1512"],
  [20, "#255640"],
  [60, "#3F8A69"],
];

/** Fainter with time: line opacity by minutes from now, either way (not below 0.65, Dec 9). */
export const OPACITY_STOPS: [number, number][] = [[0, 1], [60, 0.85], [180, 0.65]];
/** The paper halo under each line, by minutes from now: firmer than the line's own fading (Dec 9). */
export const HALO_STOPS: [number, number][] = [[0, 0.9], [180, 0.6]];

/** Held still, tracks are drawn through their positions every this many minutes (Ian, Dec 9). */
export const TRACK_STEP_MIN = 15;
/** A tapped storm's hour marks fade out as the storm comes within this many minutes of them. */
export const MARK_FADE_MIN: [number, number] = [10, 30];
/**
 * Ian (Dec 13): a merger or split shows only once it has happened (the ones still ahead cluttered the
 * view), and pops up for this many minutes of storm time, larger and with a ring, then stays as a diamond.
 */
export const POP_MIN = 10;
/**
 * Dec 13, second look (Ian: a big family looked busier, not clearer): off the tapped storm's line, a
 * merger or split goes this long after it happens, fading over the last 15 min; so do the tracks that
 * merged into its line or split off it (its own line's view). The whole family's view draws the last
 * PAST_MIN of its tracks.
 */
export const JOIN_KEEP_MIN = 60;

export const OUTLINE = "#2E241D";       // umber, the site's ink
export const CASING = "#F3ECDE";        // paper, under every line so it reads over the echo
export const SELECTED = "#A3352A";      // Cherokee red: the storm you tapped
/**
 * Ian (Dec 13): mergers red, splits blue, as filled diamonds with a paper rim. The blue is brighter
 * than the tracks' so a split reads on them: CIEDE2000 12 from the nearest track color (7 under the
 * deuteranomaly, protanomaly and tritanomaly simulations), 27 from the faded reflectivity; red against
 * blue 44 or more with and without them.
 */
export const MERGE = SELECTED;
export const SPLIT = "#0B6FD8";

/** The ST layer's trails menu (Ian, Dec 6): none, each storm's last hour (the default), or the whole track. */
export type TrailMode = "off" | "hour" | "whole";
export const TRAIL_MODES: TrailMode[] = ["off", "hour", "whole"];
export const TRAILS_DEFAULT: TrailMode = "hour";
/** The reflectivity under the storms (Ian, Dec 6): faded by default, so tracks and outlines stand out. */
export type EchoMode = "off" | "faded" | "full";
export const ECHO_MODES: EchoMode[] = ["off", "faded", "full"];
export const ECHO_DEFAULT: EchoMode = "faded";
export const ECHO_ALPHA: Record<EchoMode, number> = { off: 0, faded: 0.45, full: 1 };
