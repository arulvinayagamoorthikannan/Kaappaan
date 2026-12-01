// KAAPPAAN dashboard controller.
import { SituationMap } from "./map.js?v=kaappaan-map-2";
import { MissionReplay } from "./replay.js";
import { VideoAnalytics } from "./video.js";
import { el, replace, fmt, fetchJSON, downloadBlob } from "./util.js?v=kaappaan-svg-icons-1";

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const $ = (id) => document.getElementById(id);

const app = {
  result: null,
  mission: null, // uploaded mission body (null = built-in demo)
  map: null,
  analysisCount: 0,
};

const KPI_ICON_PATHS = {
  analyses: "M4 19V5m0 14h16m-12-3 3-4 3 2 5-7",
  objects: "M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z",
  buildings: "M4 21V5l8-2 8 2v16M8 9h.01M16 9h.01M8 13h.01M16 13h.01M10 21v-4h4v4",
  risk: "M12 3 2.8 20h18.4L12 3zM12 9v5m0 3h.01",
};

function kpiIcon(name) {
  return el(
    "span",
    { class: `kpi-icon kpi-icon-${name}`, "aria-hidden": "true" },
    el("svg", { viewBox: "0 0 24 24", focusable: "false" }, el("path", { d: KPI_ICON_PATHS[name] })),
  );
}

function setStatus(message, isError = false) {
  const s = $("status");
  s.textContent = message;
  s.dataset.state = isError ? "error" : "ok";
}

// ---------------------------------------------------------------- rendering

function renderKpis(r) {
  const d = r.damage || {};
  const buildings = d.buildings || {};
  const affectedBuildings = (buildings.severe || 0) + (buildings.moderate || 0) + (buildings.minor || 0);
  const highRisk = (r.zones || []).filter((z) => z.priority === "Critical" || z.priority === "High").length;
  const items = [
    ["Total Analyses", fmt.int(app.analysisCount), "This session", "analyses", null],
    ["Objects Detected", fmt.int(r.detections_count), "Georeferenced records", "objects", null],
    ["Affected Buildings", d.available ? fmt.int(affectedBuildings) : "n/a", "Flood damage assessment", "buildings", null],
    ["High-Risk Zones", fmt.int(highRisk), `${fmt.int((r.zones || []).length)} zones assessed`, "risk", highRisk ? "alert" : null],
  ];
  replace(
    $("kpis"),
    items.map(([label, value, note, icon, tone]) =>
      el(
        "li",
        { class: "kpi", dataset: tone ? { tone } : {} },
        el("span", { class: "kpi-value" }, value),
        el("span", { class: "kpi-label" }, label),
        kpiIcon(icon),
        el("span", { class: `kpi-note${tone === "ok" ? " positive" : ""}` }, note),
      ),
    ),
  );
}

function renderRiskDistribution(r) {
  const zones = r.zones || [];
  const priorities = [
    ["Critical", "critical"],
    ["High", "high"],
    ["Medium", "medium"],
    ["Low", "low"],
  ];
  const counts = priorities.map(([label]) => zones.filter((zone) => zone.priority === label).length);
  const total = zones.length;
  $("risk-total").textContent = `${fmt.int(total)} zones`;
  if (!total) {
    replace($("risk-distribution"), el("li", { class: "empty-state" }, "No risk zones were returned for this mission."));
    return;
  }
  replace(
    $("risk-distribution"),
    priorities.map(([label, key], index) =>
      el(
        "li",
        { class: "risk-row" },
        el("div", { class: "risk-row-head" }, el("span", { class: "risk-row-label" }, el("i", { class: `risk-dot ${key}`, "aria-hidden": "true" }), label), el("strong", {}, fmt.int(counts[index]))),
        el("div", { class: "risk-track" }, el("progress", { class: `risk-fill ${key}`, value: counts[index], max: total, "aria-label": `${label}: ${counts[index]} of ${total} zones` })),
      ),
    ),
  );
}

function renderActivity(r) {
  const levels = { Critical: 4, High: 3, Medium: 2, Low: 1 };
  const highest = (r.zones || []).reduce((current, zone) => (levels[zone.priority] || 0) > (levels[current] || 0) ? zone.priority : current, "");
  const received = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date());
  const missionId = app.mission?.mission_id || r.mission_id;
  const source = app.mission ? "Uploaded mission" : "Synthetic demo mission";
  replace(
    $("activity-body"),
    el(
      "tr",
      {},
      el("td", {}, el("div", { class: "activity-mission" }, el("span", { class: "mission-thumb", "aria-hidden": "true" }, "UAV"), el("span", {}, el("strong", {}, missionId), el("small", {}, source)))),
      el("td", {}, el("span", { class: "activity-status" }, "Analysis complete")),
      el("td", {}, fmt.int(r.detections_count)),
      el("td", {}, highest ? el("span", { class: `badge badge-${highest}` }, highest) : "Unrated"),
      el("td", {}, received),
    ),
  );
}

function renderNotifications(r) {
  const highRisk = (r.zones || []).filter((zone) => zone.priority === "Critical" || zone.priority === "High").length;
  const warnings = r.warnings || [];
  const messages = warnings.map((warning) => typeof warning === "string" ? warning : warning.message || "Mission warning");
  if (highRisk) messages.unshift(`${highRisk} critical or high-priority zones need response coordination.`);
  $("notification-count").textContent = fmt.int(messages.length);
  replace(
    $("notification-list"),
    messages.length ? messages.map((message) => el("li", {}, message)) : el("li", {}, "No active mission alerts."),
  );
}

function renderRecommendations(r) {
  const recs = r.report?.recommendations || [];
  if (!recs.length) {
    replace($("recommendations"), el("li", {}, "No response zones were generated for this mission."));
    return;
  }
  replace(
    $("recommendations"),
    recs.map((rec) =>
      el(
        "li",
        { class: "rec", dataset: { priority: rec.priority } },
        el("p", { class: "meta" }, el("span", { class: `badge badge-${rec.priority}` }, rec.priority), ` ${rec.zone_id} · score ${fmt.num(rec.score)}`, rec.eta_min != null ? ` · first unit ≈ ${rec.eta_min} min` : ""),
        el("h3", {}, `${rec.rank}. ${rec.title}`),
        el("p", { class: "meta" }, rec.accessibility),
        el("ul", {}, rec.actions.map((a) => el("li", { class: a.startsWith("SHORTFALL") ? "shortfall" : null }, a))),
        el("details", { class: "why" }, el("summary", {}, "Why this priority?"), el("ul", {}, rec.rationale.map((x) => el("li", {}, x)))),
        el("button", { type: "button", class: "btn btn-link", onclick: () => app.map.focus(rec.location.lat, rec.location.lon) }, `Show ${rec.zone_id} on map`),
      ),
    ),
  );
}

function renderSitrep(r) {
  $("narrative").textContent = r.report?.narrative || "";
  $("sitrep-source").textContent = r.report?.narrative_source === "gemini" ? "Written by Gemini" : "Generated from agent findings";
  replace($("advisories"), (r.report?.advisories || []).map((a) => el("li", {}, a)));
  const alerts = r.report?.navic_alerts || [];
  replace(
    $("navic-alerts"),
    alerts.length
      ? alerts.map((a) => el("li", {}, el("span", { class: `badge badge-${a.priority}` }, a.priority), el("code", {}, a.text), el("span", { class: "hint" }, `${a.chars} chars`)))
      : el("li", {}, "No critical or high-priority zones need a broadcast alert."),
  );
}

function renderAgents(r) {
  replace(
    $("agents"),
    (r.report?.timings || []).map((t) => el("li", {}, el("strong", {}, t.agent), el("div", {}, t.role), el("div", { class: "ms" }, `${fmt.num(t.ms, 1)} ms`))),
  );
  replace($("trace"), (r.trace || []).map((s) => el("li", {}, el("span", { class: "agent-name" }, `${s.agent} › ${s.action}: `), s.detail)));
}

function renderTracks() {
  const filter = $("class-filter").value;
  const tracks = (app.result?.layers?.tracks || []).filter((t) => !filter || t.cls === filter);
  $("detections-summary").textContent = `${app.result?.detections_count ?? 0} per-frame detection records fused into ${app.result?.layers?.tracks?.length ?? 0} objects. Showing ${tracks.length}.`;
  replace(
    $("tracks-body"),
    tracks.map((t) =>
      el(
        "tr",
        {},
        el("th", { scope: "row" }, t.id),
        el("td", {}, t.cls),
        el("td", {}, t.status.replace("_", " ")),
        el("td", { class: "num" }, fmt.coord(t.lat)),
        el("td", { class: "num" }, fmt.coord(t.lon)),
        el("td", { class: "num" }, fmt.num(t.flood_depth_m, 1)),
        el("td", { class: "num" }, fmt.num(t.confidence)),
        el("td", { class: "num" }, t.observations),
        el("td", {}, fmt.time(t.first_seen)),
      ),
    ),
  );
}

function table(caption, headers, rows) {
  return el(
    "table",
    {},
    el("caption", {}, caption),
    el("thead", {}, el("tr", {}, headers.map((h, i) => el("th", { scope: "col", class: i ? "num" : null }, h)))),
    el("tbody", {}, rows.map((row) => el("tr", {}, row.map((c, i) => (i ? el("td", { class: "num" }, c) : el("th", { scope: "row" }, c)))))),
  );
}

function renderDamage(r) {
  const d = r.damage || {};
  if (!d.available) {
    replace($("damage"), el("p", {}, "No flood extent or GIS context covers this mission area, so damage could not be graded. Detections are still georeferenced and exportable."));
    return;
  }
  const b = d.buildings;
  replace(
    $("damage"),
    table("Building damage (post-event)", ["Grade", "Buildings"], [
      ["Severe (≥ 1 m water)", b.severe], ["Moderate (0.3–1 m)", b.moderate], ["Minor (< 0.3 m)", b.minor], ["Not affected", b.not_affected], ["Missing since pre-event", b.missing_since_pre_event],
    ]),
    table("Flood zones", ["Zone", "Depth (m)", "Area (km²)"], d.flood_zones.map((z) => [`${z.zone_id} ${z.name}`, z.depth_m, z.area_km2])),
    table("People & vehicles", ["Category", "Count"], [
      ["People stranded in water", d.people.stranded], ["People on dry ground", d.people.safe], ["Vehicles submerged", d.vehicles.submerged], ["Vehicles on dry ground", d.vehicles.safe],
    ]),
    table("Multi-temporal change: buildings no longer visible", ["Building", "Latitude", "Longitude", "Depth (m)"],
      d.missing_buildings.length ? d.missing_buildings.map((m) => [m.building_id, fmt.coord(m.lat), fmt.coord(m.lon), m.flood_depth_m]) : [["None", "—", "—", "—"]]),
  );
}

function renderAccuracy(r) {
  const a = r.accuracy || {};
  if (!a.available) {
    replace($("accuracy"), el("p", {}, "No ground-truth positions were supplied with this mission, so positional error cannot be measured. Include a ground_truth list and object_id on detections to evaluate."));
    return;
  }
  const pd = a.per_detection, fo = a.fused_objects;
  const max = Math.max(1, ...a.histogram.map((h) => h.count));
  const pass = fo.meets_target;
  replace(
    $("accuracy"),
    el("p", {}, el("span", { class: `badge ${pass ? "badge-pass" : "badge-fail"}` }, pass ? "Target met" : "Target missed"), ` Mean positional error of fused objects: ${fmt.num(fo.mean_m)} m (target ≤ ${a.target_mean_m} m). Object recall: ${a.recall_pct}%.`),
    table("Positional error against surveyed ground truth", ["Metric", "Per detection", "Fused objects"], [
      ["Samples", pd.n, fo.n], ["Mean (m)", pd.mean_m, fo.mean_m], ["Median (m)", pd.median_m, fo.median_m], ["RMSE (m)", pd.rmse_m, fo.rmse_m],
      ["90th percentile (m)", pd.p90_m, fo.p90_m], ["Max (m)", pd.max_m, fo.max_m], ["Within 10 m (%)", pd.within_10m_pct, fo.within_10m_pct],
    ]),
    el("h3", { id: "hist-heading" }, "Per-detection error distribution"),
    el("ul", { class: "hist", "aria-labelledby": "hist-heading" }, a.histogram.map((h) =>
      el("li", {}, el("span", {}, h.label), el("progress", { class: "bar", value: h.count, max, "aria-label": `${h.label}: ${h.count}` }), el("span", {}, `${h.count}`)),
    )),
    el("p", { class: "hint" }, "Simulated sensor noise: NavIC position error as a slowly varying bias (σ 2 m horizontal, 3 m vertical) plus receiver noise (σ 0.8 m / 1.2 m), yaw σ = 0.5°, pitch/roll σ = 0.3°, box jitter σ = 3 px, lens distortion k1 = −0.05. Frames with a weak NavIC fix (fewer than 4 satellites or HDOP above 5) are rejected."),
  );
}

function render(result) {
  app.result = result;
  app.analysisCount += 1;
  $("mission-id").textContent = result.mission_id;
  $("mission-area").textContent = result.area || "Outside GIS coverage";
  $("mission-positioning").textContent = result.positioning || "NavIC";
  renderKpis(result);
  renderRiskDistribution(result);
  renderActivity(result);
  renderNotifications(result);
  app.map.render(result);
  renderRecommendations(result);
  renderSitrep(result);
  renderAgents(result);
  renderTracks();
  renderDamage(result);
  renderAccuracy(result);
}

// ---------------------------------------------------------------- actions

async function loadDemo() {
  setStatus("Running the six-agent pipeline on the demo flood mission…");
  try {
    const result = await (await fetchJSON("/api/demo")).json();
    app.mission = null;
    render(result);
    setStatus(`Demo mission analysed: ${result.zones.length} response zones, ${result.detections_count} georeferenced detections.`);
  } catch (err) {
    setStatus(`Could not load the demo: ${err.message}`, true);
  }
}

async function analyseFile(file) {
  if (!file) return;
  if (file.size > MAX_UPLOAD_BYTES) return setStatus("Mission file is larger than 5 MB.", true);
  let body;
  try {
    body = JSON.parse(await file.text());
  } catch {
    return setStatus("That file is not valid JSON.", true);
  }
  await analyseMission(body);
}

async function analyseMission(body) {
  setStatus("Analysing uploaded mission…");
  try {
    const res = await fetchJSON("/api/missions/analyze", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }, 60000);
    app.mission = body;
    const result = await res.json();
    render(result);
    setStatus(`Mission “${result.mission_id}” analysed: ${result.detections_count} georeferenced detections.`);
  } catch (err) {
    setStatus(`Analysis failed: ${err.message}`, true);
  }
}

async function exportDetections(format) {
  try {
    if (!app.mission) {
      window.location.assign(`/api/demo/detections.${format}`);
      return;
    }
    const res = await fetchJSON(`/api/missions/analyze?format=${format}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(app.mission) }, 60000);
    downloadBlob(await res.blob(), `${app.result.mission_id}-detections.${format}`);
  } catch (err) {
    setStatus(`Export failed: ${err.message}`, true);
  }
}

// ---------------------------------------------------------------- tabs (WAI-ARIA pattern)

function setupTabs(onSelect) {
  const tabs = [...document.querySelectorAll('[role="tab"]')];
  const select = (tab) => {
    for (const t of tabs) {
      const on = t === tab;
      t.setAttribute("aria-selected", String(on));
      t.tabIndex = on ? 0 : -1;
      $(t.getAttribute("aria-controls")).hidden = !on;
    }
    onSelect(tab.id);
  };
  tabs.forEach((tab, i) => {
    tab.addEventListener("click", () => select(tab));
    tab.addEventListener("keydown", (e) => {
      const next = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[e.key];
      if (next === undefined) return;
      e.preventDefault();
      const target = tabs[(next + tabs.length) % tabs.length];
      target.focus();
      select(target);
    });
  });
}

function setupDashboardControls() {
  const navLinks = [...document.querySelectorAll(".nav-link")];
  const setActiveLink = (link) => {
    navLinks.forEach((item) => {
      const active = item === link;
      item.classList.toggle("is-active", active);
      if (active) item.setAttribute("aria-current", "page");
      else item.removeAttribute("aria-current");
    });
    $("current-page-title").textContent = link.dataset.title;
  };

  navLinks.forEach((link) => {
    link.addEventListener("click", (event) => {
      if (link.dataset.tab) {
        event.preventDefault();
        $(link.dataset.tab).click();
      }
      setActiveLink(link);
      document.body.classList.remove("sidebar-open");
      $("mobile-nav-toggle").setAttribute("aria-expanded", "false");
      $("sidebar-backdrop").hidden = true;
    });
  });

  $("sidebar-toggle").addEventListener("click", (event) => {
    const expanded = event.currentTarget.getAttribute("aria-expanded") === "true";
    document.body.classList.toggle("sidebar-collapsed", expanded);
    event.currentTarget.setAttribute("aria-expanded", String(!expanded));
    event.currentTarget.setAttribute("aria-label", expanded ? "Expand sidebar" : "Collapse sidebar");
  });

  const closeMobileNav = () => {
    document.body.classList.remove("sidebar-open");
    $("mobile-nav-toggle").setAttribute("aria-expanded", "false");
    $("sidebar-backdrop").hidden = true;
  };
  $("mobile-nav-toggle").addEventListener("click", () => {
    const open = !document.body.classList.contains("sidebar-open");
    document.body.classList.toggle("sidebar-open", open);
    $("mobile-nav-toggle").setAttribute("aria-expanded", String(open));
    $("sidebar-backdrop").hidden = !open;
  });
  $("sidebar-backdrop").addEventListener("click", closeMobileNav);

  const notifications = $("notifications-toggle");
  notifications.addEventListener("click", () => {
    const open = notifications.getAttribute("aria-expanded") !== "true";
    notifications.setAttribute("aria-expanded", String(open));
    $("notifications-panel").hidden = !open;
  });
  document.addEventListener("click", (event) => {
    if (!event.target.closest(".notification-wrap")) {
      notifications.setAttribute("aria-expanded", "false");
      $("notifications-panel").hidden = true;
    }
  });

  const search = $("dashboard-search");
  const applySearch = () => {
    const query = search.value.trim().toLocaleLowerCase();
    document.querySelectorAll(".rec, .activity-table tbody tr").forEach((item) => {
      item.hidden = Boolean(query) && !item.textContent.toLocaleLowerCase().includes(query);
    });
  };
  search.addEventListener("input", applySearch);
  document.addEventListener("keydown", (event) => {
    if (event.key === "/" && !["INPUT", "TEXTAREA"].includes(document.activeElement.tagName)) {
      event.preventDefault();
      search.focus();
    }
    if (event.key === "Escape") {
      notifications.setAttribute("aria-expanded", "false");
      $("notifications-panel").hidden = true;
      closeMobileNav();
    }
  });

  $("compact-mode").addEventListener("change", (event) => {
    $("activity-body").closest(".table-wrap").classList.toggle("compact-tables", event.currentTarget.checked);
  });
  $("current-date").textContent = new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric" }).format(new Date());
}

// ---------------------------------------------------------------- boot

function init() {
  if (!window.L) {
    setStatus("The map library failed to load; check your connection. Tables and plans still work.", true);
    app.map = { render() {}, focus() {}, showDrone() {} };
  } else {
    app.map = new SituationMap("map", "layer-toggles");
  }

  const replay = new MissionReplay({
    canvas: $("replay-canvas"), slider: $("replay-slider"), play: $("replay-play"), info: $("replay-info"),
    record: $("replay-record"), download: $("replay-download"), map: app.map, onStatus: setStatus,
  });
  new VideoAnalytics({
    form: $("video-form"),
    onStatus: setStatus,
    onResult: (result, mission) => {
      app.mission = mission;
      render(result);
      setStatus(`Video detections georeferenced: ${result.detections_count} records, ${result.layers.tracks.length} objects on the map.`);
    },
  });

  setupTabs((id) => {
    if (id === "tab-replay") replay.load().catch((err) => setStatus(`Replay unavailable: ${err.message}`, true));
  });
  setupDashboardControls();
  $("run-demo").addEventListener("click", loadDemo);
  $("mission-file").addEventListener("change", (e) => {
    analyseFile(e.target.files[0]);
    e.target.value = "";
  });
  $("class-filter").addEventListener("change", renderTracks);
  $("export-geojson").addEventListener("click", () => exportDetections("geojson"));
  $("export-csv").addEventListener("click", () => exportDetections("csv"));
  loadDemo();
}

init();
