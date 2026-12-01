---
# Product page: /products/intensity-duration/ (see ecconus.md for how these files work)
title: Rainfall intensity and duration
order: 2
stage: planned
icon: intensity-duration
summary: >-
  How hard and how long it has rained over the last 48 hours across the contiguous United
  States: each spot's heaviest rain period, mapped by its duration and average rain rate.
facts:
  - label: Input
    value: MRMS hourly precipitation (gauge-corrected Pass 2) and precipitation type
  - label: Method
    value: Rain periods after Cornejo et al. (2024)
  - label: Window
    value: The last 48 hours, a new map every hour
credits: [mrms, intensity-duration]
---

## What it is

Heavy rain comes from rain that is intense, long-lasting or both. This product maps the two together. At every grid point it finds the rain periods of the last 48 hours, takes the one with the most rain, and colors it by how long it lasted and how hard it rained on average, so short convective downpours and long, steady rain stand apart at a glance.

## How it works

- Each hour's total comes from MRMS's gauge-corrected hourly precipitation (Pass 2), and MRMS's precipitation type splits it into rain and snow.
- A rain period is a run of hours with at least 0.25 mm each, allowing a single dry hour inside it.
- A period's total divided by its length gives its average rate. The period with the most rain goes on a 4 × 4 color grid: durations of up to 6, 6–12, 12–24 and 24–48 hours, and average rates split at 2.5, 7.5 and 12.5 mm/h (0.5, 1 and 2.5 mm/h of liquid equivalent for snow).
- Rain, Snow and All views each run on their own part of the precipitation, so a storm that turns from rain to snow shows each part in its own view. Each map comes with the window's total.

The method comes from a study of extreme mei-yu rainfall over Taiwan (Cornejo et al. 2024). The limits above are set for the United States as a whole; limits relative to each place's own climate may come later.

## Where it stands

Planned next. Pinning a point on the map will list every rain period there, with the mapped one highlighted.
