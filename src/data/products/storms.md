---
# Product page: /products/storms/ (see ecconus.md for how these files work)
title: Storm objects
order: 3
stage: live
map: /map/#layer=storms
icon: storms
summary: >-
  Individual storms found and tracked with TITAN every 2 minutes, each with its path, its family of
  mergers and splits, and the history of its numbers, using ECCO convectivity to keep stratiform rain
  from counting as a storm.
facts:
  - label: Input
    value: MRMS composite reflectivity, EcConus convectivity, MRMS 18 dBZ echo tops and rain rate
  - label: Method
    value: TITAN, from LROSE, with ECCO convectivity of at least 0.5 as a second threshold
  - label: Output
    value: Storm outlines and tracks every 2 minutes, with 30 and 60 min extrapolations, and every track of the last 48 hours with its numbers
  - label: Version
    value: v0.1, live since December 10, 2026
credits: [mrms, titan, lrose, ecco, eccopy]
---

## What it is

TITAN (Thunderstorm Identification, Tracking, Analysis and Nowcasting) finds storms as connected areas of strong reflectivity, matches them from one radar update to the next, and follows them as they move, merge and split. Each storm keeps a history of its size, peak reflectivity, echo top and motion.

## How it works

- Every 2 minutes TITAN looks for storms in the MRMS composite, with its own default settings plus one more test: ECCO convectivity of at least 0.5, so the bright band in stratiform rain doesn't turn into spurious storms. The threshold was checked on archived case days, a derecho among them, before it went live.
- Each storm is matched to the one before it, so it keeps its track ID as it moves. When storms merge or split, all the pieces belong to one family, named for its oldest track. Track IDs carry across TITAN's restart at 00 UTC each day.
- Each storm's numbers come from the fields inside its outline: its area and core area, strongest reflectivity, highest 18 dBZ echo top (from MRMS), mean and maximum convectivity, mean and maximum rain rate (from MRMS), its shares of each MRMS precipitation type (warm and cold stratiform rain, snow, convective rain, rain with hail, and the tropical stratiform and convective mixes), and its shares of convective, mixed and stratiform echo.
- TITAN also extrapolates each storm's motion and size 30 and 60 minutes ahead. These are experimental extrapolations, not forecasts.

## On the map

Choose **ST**. Each storm's outline sits over the reflectivity, which is faded so the tracks stand out (full or off under ST). Behind each storm is its last hour of track, bluer with age, and ahead of it its extrapolation as a dashed line, greener with lead. Under ST you can show each storm's whole track instead, or none. Storms first seen under 10 minutes ago are faint and have no extrapolation yet.

Tap or click a storm to see its family alone, with the storm's 30 and 60 minute outlines. Its numbers go in the corner, and each opens a chart of that number over the storm's life. They follow the storm's own line, back through its largest parent and on through its largest child at each merger and split; the map draws that line bold, with a mark at each whole hour in UTC, and for an hour after each merger (a red diamond) or split (a blue one) the track that came in or went off. **Include splits** adds up the whole family instead and draws all its tracks over the last 3 hours. The time bar then plays the storm's life at every 2-minute scan, and **Save** can put the storm's numbers and their charts beside the map in a saved image or video.

## Where it stands

Live since December 10, 2026, as v0.1, on the 2D composite. TITAN moves to the 3D mosaic later, alongside EcConus 3D. A storm-relative intensity–duration view and, once MRMS has Z<sub>DR</sub>, a Z–Z<sub>DR</sub> view of each storm may follow.
