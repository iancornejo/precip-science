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

/** Minutes from now (negative: before) and their colors. */
export const TIME_STOPS: [number, string][] = [
  [-180, "#8FAADB"],
  [-60, "#2F4B9A"],
  [-15, "#26356C"],
  [0, "#1B1512"],
  [20, "#2C5F48"],
  [60, "#64B08E"],
];

/** Fainter with time: line opacity by minutes from now, either way. */
export const OPACITY_STOPS: [number, number][] = [[0, 1], [60, 0.82], [180, 0.5]];

export const OUTLINE = "#2E241D";       // umber, the site's ink
export const CASING = "#F3ECDE";        // paper, under every line so it reads over the echo
export const SELECTED = "#A3352A";      // Cherokee red: the storm you tapped
