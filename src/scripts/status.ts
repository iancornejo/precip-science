// The status page (/status/, S09): live/status.json and live/radars.json, refreshed every minute.
import { BASE_LAYERS, isHourly, LAYERS, VIEWS, type LayerId } from "./map/layers";
import { ECCC, esc, markSvg, networkOf, STATUSES, STATUS_TEXT, type RadarDoc, type SiteStatus } from "./map/radarmarks";
import { ago, localClock } from "./map/timefmt";

interface Report {
  updated: string;
  pipeline: { commit: string; ecconus2d: string; alerts: "on" | "off"; uploads: "running" | "paused"; fallback_until: string | null };
  layers: Partial<Record<LayerId, { latest: string | null; age_min: number | null }>>;
  jobs: Record<string, string | null>;
  server: { power: "charger" | "battery" | null; battery_pct: number | null; cpu_c: number | null;
            disk_pct: Record<string, number | null>; uptime_h: number | null; load1: number | null };
  r2: { writes_today: number; online_frames: number; online_gb: number;
        month: { checked: string; month: string; class_a_pct: number; class_b_pct: number; storage_gb_avg: number;
                 class_a_projected_pct: number; class_b_projected_pct: number } | null };
  radars: ({ updated: string; networks?: Record<string, Partial<Record<SiteStatus, number>>> }
           & Partial<Record<SiteStatus, number>>) | null;
  checks: Record<string, string>;
  last_backup: string | null;
}

const cfg = JSON.parse(document.getElementById("st-config")!.textContent!) as { status: string; radars: string };
// Local testing: ?data=http://localhost:8787/ reads a local copy of the bucket.
const params = new URLSearchParams(location.search);
const override = /^(localhost|127\.0\.0\.1)$/.test(location.hostname) ? params.get("data") : null;
const url = (name: "status" | "radars") => (override ? new URL(`live/${name}.json`, override).href : cfg[name]);

const $ = (id: string) => document.getElementById(id)!;
const SILENT_MIN = 10;          // no report for this long: the server is probably off, frozen or offline

const CHECK_NAMES: Record<string, string> = {
  layers: "Map layers are current", hourly: "Hourly maps are current", storms: "Storms are current",
  power: "On the charger", battery: "Battery above 20 %",
  disk: "Disk under 80 %", cpu: "CPU under 90 °C", cleanup: "Hourly cleanup ran",
  "r2-50": "R2 under 50 % of the free tier", "r2-80": "R2 under 80 % of the free tier", backup: "Weekly backup landed",
};
const DISK_NAMES: Record<string, string> = { ssd: "Internal SSD", archive: "4 TB drive" };
const JOB_NAMES: Record<string, string> = {
  fetch: "Download (every minute)", process: "Processing", publish: "Upload", cleanup: "Cleanup (hourly)",
  titan: "Storms (TITAN 2D, every scan)",
};

type Tone = "ok" | "warn" | "bad" | "off";
const badge = (tone: Tone, text: string) => `<span class="st-badge st-${tone}">${esc(text)}</span>`;
const when = (iso: string | null | undefined) => {
  if (!iso) return "never";
  const t = Date.parse(iso);
  return Number.isFinite(t) ? `${ago(t)} <span class="muted st-nowrap">(${localClock(t)})</span>` : "unknown";
};
const row = (k: string, v: string) => `<div><dt>${esc(k)}</dt><dd>${v}</dd></div>`;
const pct = (v: number | null | undefined) => (v == null ? "?" : `${v.toFixed(v < 10 ? 1 : 0)} %`);

function uptime(h: number | null): string {
  if (h == null) return "unknown";
  if (h < 48) return `${h.toFixed(h < 10 ? 1 : 0)} hr`;
  return `${Math.floor(h / 24)} days ${Math.round(h % 24)} hr`;
}

/** "8 min", "1 hr 30 min". */
const ageText = (min: number) => {
  const m = Math.round(min);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} hr${m % 60 ? ` ${m % 60} min` : ""}`;
};

/**
 * One row per layer on the map: the 2-min layers, then S20's two (Ian, Dec 2). Each S20 layer comes in
 * All, Rain and Snow views made together, so its row shows the oldest of the three.
 */
function renderLayers(r: Report, now: number) {
  const groups: { label: string; ids: LayerId[] }[] = [
    ...BASE_LAYERS.map((id) => ({ label: LAYERS[id].label, ids: [id] })),
    ...(["idur", "qpe48"] as const).map((f) => ({ label: LAYERS[`${f}_all` as LayerId].label, ids: VIEWS.map((v) => `${f}_${v}` as LayerId) })),
  ];
  const rows = groups.map(({ label, ids }) => {
    const known = ids.filter((id) => r.layers[id]);
    if (!known.length && ids.length > 1) return "";            // S20 not running yet
    const oldest = known.map((id) => r.layers[id]!).sort((a, b) => (a.latest ?? "").localeCompare(b.latest ?? ""))[0];
    const t = oldest?.latest ? Date.parse(oldest.latest) : NaN;
    const age = Number.isFinite(t) ? (now - t) / 60e3 : null;
    // the same points as the server's checks: "Map layers are current" at 10 min (rain rate is often 4-7 min
    // old), and for S20's hourly maps "Hourly maps are current", an hour past their expected lateness
    // (age_min leaves it out: a window comes about 70 min after its hour, then waits an hour for the next)
    const late = oldest?.age_min != null && age != null ? oldest.age_min : age;
    const limit = isHourly(ids[0]) ? 60 : 10;
    const state = age == null ? badge("bad", "No frames") : late! < limit ? badge("ok", "Current") : badge("bad", "Behind");
    return `<tr><th scope="row">${esc(label)}</th><td class="st-nowrap">${Number.isFinite(t) ? localClock(t) : "none"}</td>
      <td class="st-num st-nowrap">${age == null ? "" : ageText(age)}</td><td>${state}</td></tr>`;
  }).join("") + stormsRow(r, now);
  const hourly = groups.some(({ ids }) => ids.length > 1 && ids.some((id) => r.layers[id]));
  $("st-layers").innerHTML = `<table class="st-table"><thead><tr><th scope="col">Layer</th><th scope="col">Newest frame</th>
    <th scope="col">Age</th><th scope="col">State</th></tr></thead><tbody>${rows}</tbody></table>
    ${hourly ? `<p class="st-note">Intensity–duration and 48-hr precip come once an hour, in All, Rain and Snow views, about 70 minutes after the hour they end on; each covers the 48 hours up to that hour. They count as current until they're an hour overdue.</p>` : ""}
    ${r.pipeline.uploads === "paused" ? `<p class="st-note">${badge("warn", "Uploads paused")} New frames wait on the server until uploads resume.</p>` : ""}`;
}

/** S11's storm files (TITAN 2D, one a scan), once they're live; current under 10 min, like the map's layers. */
function stormsRow(r: Report, now: number): string {
  const s = (r.layers as Record<string, { latest: string | null; age_min: number | null } | undefined>)["storms"];
  if (!s) return "";
  const t = s.latest ? Date.parse(s.latest) : NaN;
  const age = Number.isFinite(t) ? (now - t) / 60e3 : null;
  const state = age == null ? badge("bad", "No files") : age < 10 ? badge("ok", "Current") : badge("bad", "Behind");
  return `<tr><th scope="row">Storms (TITAN 2D)</th><td class="st-nowrap">${Number.isFinite(t) ? localClock(t) : "none"}</td>
      <td class="st-num st-nowrap">${age == null ? "" : ageText(age)}</td><td>${state}</td></tr>`;
}

function renderChecks(r: Report) {
  const rows = Object.keys(CHECK_NAMES).map((k) => {
    const s = r.checks[k];
    const b = s === "up" ? badge("ok", "OK") : s === "down" ? badge("bad", "Down") : badge("off", "Not reporting yet");
    return `<tr><th scope="row">${esc(CHECK_NAMES[k])}</th><td>${b}</td></tr>`;
  }).join("");
  $("st-checks").innerHTML = `<table class="st-table"><tbody>${rows}</tbody></table>`;
}

function renderServer(r: Report) {
  const s = r.server;
  const power = s.power === "charger" ? `On the charger${s.battery_pct != null ? ` · battery ${s.battery_pct} %` : ""}`
    : s.power === "battery" ? `${badge("bad", "On battery")} ${s.battery_pct != null ? `${s.battery_pct} % left` : ""}` : "unknown";
  const disks = Object.entries(s.disk_pct ?? {}).map(([k, v]) => `${esc(DISK_NAMES[k] ?? k)}: ${pct(v)} full`).join("<br>") || "unknown";
  $("st-server").innerHTML = [
    row("Power", power),
    row("CPU temperature", s.cpu_c == null ? "unknown" : `${s.cpu_c} °C`),
    row("Disk", disks),
    row("Running for", uptime(s.uptime_h)),
    row("Load (1 min)", s.load1 == null ? "unknown" : String(s.load1)),
  ].join("");
}

function renderR2(r: Report) {
  const m = r.r2.month;
  const month = m
    ? `${pct(m.class_a_pct)} of the free writes and ${pct(m.class_b_pct)} of the free reads so far this month; storage ${m.storage_gb_avg.toFixed(1)} GB on average of the free 10 GB <span class="muted">(checked ${ago(Date.parse(m.checked))})</span>`
    : "not checked yet";
  $("st-r2").innerHTML = [
    row("Online now", `${r.r2.online_frames.toLocaleString()} frames, ${r.r2.online_gb.toFixed(2)} GB`),
    row("Writes today (UTC)", r.r2.writes_today.toLocaleString()),
    row("This month", month),
  ].join("");
}

function renderPipeline(r: Report) {
  const p = r.pipeline;
  const jobs = Object.keys(JOB_NAMES).map((j) => `${esc(JOB_NAMES[j])}: ${when(r.jobs[j])}`).join("<br>");
  $("st-pipe").innerHTML = [
    row("Last runs", jobs),
    row("Uploads", p.uploads === "paused" ? badge("warn", "Paused") : "Running"),
    ...(p.fallback_until ? [row("Cadence", `Every 4 min until ${localClock(Date.parse(p.fallback_until))} (the fallback)`)] : []),
    row("Alerts", p.alerts === "on" ? "On" : badge("off", "Not set up yet")),
    row("Last backup", when(r.last_backup)),
    row("Versions", `EcConus 2D ${esc(p.ecconus2d)} · pipeline ${esc(p.commit)}`),
  ].join("");
}

function renderRadars(doc: RadarDoc | null, failed: boolean) {
  if (!doc) {
    $("st-radars").innerHTML = `<p>${failed ? "Couldn’t load the radar list." : "Loading…"}</p>`;
    return;
  }
  const counts = STATUSES.map((s) => ({ s, n: doc.sites.filter((x) => x.status === s).length })).filter(({ n }) => n > 0);
  const notUp = doc.sites.filter((x) => x.status !== "up")
    .sort((a, b) => STATUSES.indexOf(b.status) - STATUSES.indexOf(a.status) || a.id.localeCompare(b.id));
  const list = notUp.map((x) => {
    const last = x.last_utc ? Date.parse(x.last_utc) : NaN;
    const ca = networkOf(x) === "ECCC";
    const parts = [`<strong>${esc(x.id)}</strong> ${esc(x.name ?? "")}${ca && x.province ? `, ${esc(x.province)}` : ""}`,
      STATUS_TEXT[x.status],
      Number.isFinite(last) ? `${ca ? "newest image" : "Level II"} ${ago(last)}` : ca ? "no image seen yet" : "",
      !ca && x.latency_s != null ? `latency ${Math.round(x.latency_s)} s` : "",
      ca && x.notice?.reason ? `ECCC lists it: ${esc(x.notice.reason)}` : ""]
      .filter(Boolean).map((v) => `<span class="st-nowrap">${v}</span>`).join(" · ");
    return `<li>${markSvg(x.status)} ${parts}</li>`;
  }).join("");
  const nNws = doc.sites.filter((x) => networkOf(x) === "NWS").length;
  const nCa = doc.sites.length - nNws;
  const clock = (iso: string | null | undefined) => (iso ? localClock(Date.parse(iso)) : "—");
  const sources = [`${nNws} WSR-88Ds, from the National Weather Service’s status report as of ${clock(doc.networks?.NWS?.updated ?? doc.updated)}`];
  if (nCa) {
    sources.push(`${nCa} Canadian radars, from the images ${esc(ECCC.name)} posted, as of ${clock(doc.networks?.ECCC?.updated)} `
      + `(${esc(ECCC.credit)}, <a class="link" href="${ECCC.licence}">licence</a>)`);
  } else if (doc.networks?.ECCC) {
    sources.push("Canada’s radars once the server’s feed from Environment and Climate Change Canada connects");
  }
  $("st-radars").innerHTML = `<p class="st-counts">${counts.map(({ s, n }) => `<span>${markSvg(s)} ${n} ${STATUS_TEXT[s].toLowerCase()}</span>`).join("")}</p>
    <p class="st-note">${sources.join("; ")}. On the <a class="link" href="/map/">map</a>, turn on <strong>Radars</strong>.</p>
    ${list ? `<ul class="st-list">${list}</ul>` : `<p>Every site is sending data.</p>`}`;
}

function summary(r: Report | null, failed: boolean, now: number) {
  const el = $("st-summary");
  if (!r) {
    el.dataset.tone = failed ? "bad" : "wait";
    el.textContent = failed ? "Couldn’t reach data.precip.science. Trying again every minute." : "Loading the latest report…";
    return;
  }
  const t = Date.parse(r.updated);
  const mins = (now - t) / 60e3;
  if (mins >= SILENT_MIN) {
    el.dataset.tone = "bad";
    el.innerHTML = `No report from the server since ${localClock(t)} (${ago(t)}). It may be off, frozen or offline; the map shows its newest frames until it’s back.`;
    return;
  }
  const down = Object.entries(r.checks).filter(([, s]) => s === "down").map(([k]) => CHECK_NAMES[k] ?? k);
  el.dataset.tone = down.length ? "bad" : "ok";
  el.innerHTML = (down.length ? `${down.length} check${down.length > 1 ? "s" : ""} down: ${down.map(esc).join(", ")}.` : "All checks normal.")
    + ` <span class="st-when">Report from ${ago(t)} (${localClock(t)}).</span>`;
}

let report: Report | null = null;
let radars: RadarDoc | null = null;
let failed = false, radarsFailed = false;

function render() {
  const now = Date.now();
  summary(report, failed, now);
  if (report) {
    $("st").dataset.state = "ready";
    renderLayers(report, now);
    renderChecks(report);
    renderServer(report);
    renderR2(report);
    renderPipeline(report);
  }
  renderRadars(radars, radarsFailed);
}

async function load() {
  const get = async (name: "status" | "radars") => {
    const res = await fetch(url(name), { cache: "no-cache" });
    if (!res.ok) throw new Error(`${res.status} for ${name}.json`);
    return res.json();
  };
  const [s, rd] = await Promise.allSettled([get("status"), get("radars")]);
  if (s.status === "fulfilled") { report = s.value as Report; failed = false; } else { failed = true; console.warn(s.reason); }
  if (rd.status === "fulfilled") { radars = rd.value as RadarDoc; radarsFailed = false; } else { radarsFailed = true; console.warn(rd.reason); }
  render();
}

load();
setInterval(() => { if (!document.hidden) load(); }, 60e3);
document.addEventListener("visibilitychange", () => { if (!document.hidden) load(); });
