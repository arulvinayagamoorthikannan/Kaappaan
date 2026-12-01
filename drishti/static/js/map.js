// Open-source situation map: Leaflet + OpenStreetMap tiles. Tooltips are built as DOM nodes (never HTML strings).
import { el, CLASS_COLORS, PRIORITY_COLORS, fmt } from "./util.js";

const LAYERS = [
  { key: "flood", label: "Flood extent", color: "#3b82f6", on: true },
  { key: "zones", label: "Priority zones", color: PRIORITY_COLORS.Critical, on: true },
  { key: "objects", label: "Detected objects", color: CLASS_COLORS.person, on: true },
  { key: "routes", label: "Dispatch routes", color: "#7c3aed", on: true },
  { key: "facilities", label: "Hospitals, shelters, depots", color: "#047857", on: true },
  { key: "closed", label: "Closed roads", color: "#991b1b", on: true },
  { key: "navic", label: "UAV NavIC fixes", color: "#16a34a", on: true },
  { key: "flight", label: "UAV track & footprints", color: "#64748b", on: false },
];

const mapInstances = new WeakMap();
const isCoordinate = (lat, lon) =>
  Number.isFinite(lat) && Number.isFinite(lon) && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180;
const isPoint = (point) => Array.isArray(point) && isCoordinate(point[0], point[1]);
const isPath = (path, minLength = 2) => Array.isArray(path) && path.length >= minLength && path.every(isPoint);

const tip = (...lines) => el("div", {}, ...lines.map((l, i) => (i === 0 ? el("strong", {}, l) : el("div", {}, l))));

export class SituationMap {
  constructor(containerId, togglesId) {
    const container = document.getElementById(containerId);
    if (!container) throw new Error(`Map container #${containerId} was not found.`);
    const existing = mapInstances.get(container);
    if (existing) return existing;
    const toggles = document.getElementById(togglesId);
    if (!toggles) throw new Error(`Map layer controls #${togglesId} were not found.`);

    this.map = L.map(container, { keyboard: true, zoomControl: true, preferCanvas: true, minZoom: 3, maxZoom: 19 })
      .setView([12.9791, 80.2209], 15);
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      minZoom: 3,
      maxZoom: 19,
      attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors (ODbL) · UAV positioning: NavIC',
    }).addTo(this.map);
    this.groups = Object.fromEntries(LAYERS.map((l) => [l.key, L.layerGroup()]));
    this.replayLayer = L.layerGroup().addTo(this.map);
    this.#buildToggles(toggles);

    const resizeMap = () => this.map.invalidateSize({ pan: false });
    if ("ResizeObserver" in window) {
      this.resizeObserver = new ResizeObserver(resizeMap);
      this.resizeObserver.observe(container);
    }
    window.addEventListener("resize", resizeMap, { passive: true });
    mapInstances.set(container, this);
  }

  #buildToggles(fieldset) {
    for (const layer of LAYERS) {
      const id = `layer-${layer.key}`;
      const input = el("input", { type: "checkbox", id, checked: layer.on });
      input.addEventListener("change", () => this.#setVisible(layer.key, input.checked));
      const swatch = el("span", { class: "swatch", "aria-hidden": "true" });
      swatch.style.background = layer.color;
      fieldset.append(el("label", { for: id }, input, swatch, layer.label));
      this.#setVisible(layer.key, layer.on);
    }
  }

  #setVisible(key, visible) {
    const g = this.groups[key];
    if (visible) g.addTo(this.map);
    else g.remove();
  }

  render(result) {
    Object.values(this.groups).forEach((g) => g.clearLayers());
    this.replayLayer.clearLayers();
    const { layers = {}, zones = [], plan = {} } = result;
    const bounds = [];

    for (const z of layers.flood_zones || []) {
      if (!isPath(z.polygon, 3)) continue;
      L.polygon(z.polygon, { color: "#1d4ed8", weight: 1, fillColor: "#3b82f6", fillOpacity: Math.min(0.55, 0.15 + z.depth_m * 0.22) })
        .bindTooltip(tip(z.name, `Water depth ≈ ${z.depth_m} m`))
        .addTo(this.groups.flood);
      bounds.push(...z.polygon);
    }

    for (const seg of layers.closed_roads || []) {
      if (!isPath(seg)) continue;
      L.polyline(seg, { color: "#991b1b", weight: 4, dashArray: "6 6" }).bindTooltip(tip("Road closed", "Flood water ≥ 0.3 m")).addTo(this.groups.closed);
    }

    if (isPath(layers.flight_path)) {
      L.polyline(layers.flight_path, { color: "#64748b", weight: 1.5 }).addTo(this.groups.flight);
      bounds.push(...layers.flight_path);
    }
    for (const f of layers.navic_fixes || []) {
      if (!isCoordinate(f.lat, f.lon)) continue;
      const lines = [`NavIC fix · frame ${f.frame_id}`, fmt.time(f.time) + " UTC", `${fmt.coord(f.lat)}, ${fmt.coord(f.lon)} · ${f.alt_m} m MSL`];
      if (f.satellites != null) lines.push(`${f.satellites} NavIC satellites · HDOP ${f.hdop}`);
      lines.push(f.usable ? "Used for georeferencing" : "Rejected: weak NavIC fix");
      L.circleMarker([f.lat, f.lon], { radius: f.usable ? 3 : 5, color: f.usable ? "#166534" : "#b91c1c", weight: 1, fillColor: f.usable ? "#22c55e" : "#fca5a5", fillOpacity: 0.9 })
        .bindTooltip(tip(...lines))
        .addTo(this.groups.navic);
      bounds.push([f.lat, f.lon]);
    }
    for (const fp of layers.footprints || []) {
      if (!isPath(fp, 3)) continue;
      L.polygon(fp, { color: "#64748b", weight: 1, fill: false, dashArray: "2 4" }).addTo(this.groups.flight);
    }

    for (const t of layers.tracks || []) {
      if (!isCoordinate(t.lat, t.lon)) continue;
      L.circleMarker([t.lat, t.lon], {
        radius: t.cls === "building" ? 6 : 4,
        color: "#111",
        weight: 1,
        fillColor: CLASS_COLORS[t.cls] || "#333",
        fillOpacity: 0.9,
      })
        .bindTooltip(tip(`${t.id} · ${t.cls}`, `Status: ${t.status.replace("_", " ")}`, `${fmt.coord(t.lat)}, ${fmt.coord(t.lon)}`, `${t.observations} view(s), conf ${t.confidence}`))
        .addTo(this.groups.objects);
      bounds.push([t.lat, t.lon]);
    }

    for (const z of zones) {
      if (!isCoordinate(z.center?.lat, z.center?.lon) || !Number.isFinite(z.radius_m) || z.radius_m <= 0) continue;
      const color = PRIORITY_COLORS[z.priority];
      L.circle([z.center.lat, z.center.lon], { radius: z.radius_m, color, weight: 3, fillColor: color, fillOpacity: 0.12 })
        .bindTooltip(tip(`${z.zone_id} — ${z.priority}`, `Score ${z.score}`, `${z.counts.stranded_people} stranded people`))
        .addTo(this.groups.zones);
      bounds.push([z.center.lat, z.center.lon]);
    }

    for (const a of plan.assignments || []) {
      for (const u of a.units || []) {
        if (!isPath(u.route)) continue;
        L.polyline(u.route, { color: u.resource === "boat" ? "#0e7490" : "#7c3aed", weight: 3, opacity: 0.8 })
          .bindTooltip(tip(`${a.zone_id}: ${u.count} ${u.resource.replace("_", " ")}`, `From ${u.from_depot}`, `ETA ≈ ${u.eta_min} min`))
          .addTo(this.groups.routes);
        bounds.push(...u.route);
      }
    }

    for (const f of layers.facilities || []) {
      if (!isCoordinate(f.lat, f.lon)) continue;
      L.circleMarker([f.lat, f.lon], { radius: 8, color: "#fff", weight: 2, fillColor: f.kind === "hospital" ? "#be123c" : "#047857", fillOpacity: 1 })
        .bindTooltip(tip(f.name, f.kind === "hospital" ? `Hospital · ${f.capacity} beds` : `Shelter · capacity ${f.capacity}`))
        .addTo(this.groups.facilities);
      bounds.push([f.lat, f.lon]);
    }
    for (const d of layers.depots || []) {
      if (!isCoordinate(d.lat, d.lon)) continue;
      const res = Object.entries(d.resources).map(([k, v]) => `${v} ${k.replace("_", " ")}`).join(", ");
      L.circleMarker([d.lat, d.lon], { radius: 9, color: "#111", weight: 2, fillColor: "#f4b400", fillOpacity: 1 })
        .bindTooltip(tip(d.name, res))
        .addTo(this.groups.facilities);
      bounds.push([d.lat, d.lon]);
    }

    if (bounds.length === 1) this.map.setView(bounds[0], Math.min(this.map.getZoom(), 17));
    else if (bounds.length > 1) this.map.fitBounds(bounds, { padding: [20, 20], maxZoom: 17 });
  }

  focus(lat, lon) {
    if (!isCoordinate(lat, lon)) return;
    this.map.setView([lat, lon], 18);
    document.getElementById("map").focus();
  }

  showDrone(frame) {
    this.replayLayer.clearLayers();
    if (!isCoordinate(frame.lat, frame.lon)) return;
    if (isPath(frame.fp, 3)) L.polygon(frame.fp, { color: "#f4b400", weight: 2, fillOpacity: 0.15 }).addTo(this.replayLayer);
    L.circleMarker([frame.lat, frame.lon], { radius: 7, color: "#111", weight: 2, fillColor: "#f4b400", fillOpacity: 1 })
      .bindTooltip(tip(`UAV frame ${frame.id} (NavIC)`, `Alt ${frame.alt} m · heading ${Math.round(frame.yaw)}°`, frame.sats != null ? `${frame.sats} NavIC sats · HDOP ${frame.hdop}` : ""))
      .addTo(this.replayLayer);
  }
}
