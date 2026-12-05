import { SphereRenderer } from "./sphere.mjs";
import { PLACES } from "./places.mjs";
import {
  solarPosition,
  solarAltitude,
  lightState,
  nextSolarEvents,
  coordinates,
  parseCoordinates,
  distance,
  longitude,
  clamp,
} from "./math.mjs";
if (window.self !== window.top) document.body.dataset.embedded = "true";
const contextProtocol = window.self !== window.top &&
  new URL(location.href).searchParams.get("instrument") === "geographic-context-v1";
let contextStatus = "loading";
function notifyContext(status, received = 0) {
  contextStatus = status;
  if (contextProtocol)
    window.parent.postMessage({type: "mfenx.geographic-context/state", status, received}, location.origin);
}
window.addEventListener("message", event => {
  if (contextProtocol && event.origin === location.origin && event.source === window.parent &&
      event.data?.type === "mfenx.geographic-context/ping") notifyContext(contextStatus);
});
window.addEventListener("keydown", event => {
  if (!contextProtocol || event.key !== "Escape") return;
  event.preventDefault();
  event.stopPropagation();
  const results = document.getElementById("search-results");
  if (!results.hidden) {
    results.hidden = true;
    document.getElementById("map-search").focus();
    return;
  }
  window.parent.postMessage({type: "mfenx.geographic-context/close"}, location.origin);
}, true);
const d3 = globalThis.d3,
  $ = (id) => document.getElementById(id),
  node = (tag, value = "", cls = "") => {
    const n = document.createElement(tag);
    n.textContent = value;
    if (cls) n.className = cls;
    return n;
  };
const canvas = $("map-canvas"),
  ctx = canvas.getContext("2d", { alpha: true }),
  reduced = matchMedia("(prefers-reduced-motion: reduce)");
const state = {
  features: [],
  display: [],
  mode: "globe",
  center: [15, 18],
  zoom: 1,
  offset: 0,
  fixedTime: null,
  selected: null,
  compare: null,
  hover: null,
  width: 0,
  height: 0,
  projection: null,
  frame: null,
  tween: null,
  drag: null,
  active: true,
  dataHash: null,
  drawTimes: [],
  rendered: 0,
  error: null,
};
const formatters = new Map();
const gpuCanvas = document.createElement("canvas");
gpuCanvas.className = "map-gpu-surface";
gpuCanvas.setAttribute("aria-hidden", "true");
gpuCanvas.hidden = true;
canvas.before(gpuCanvas);
const sphere = new SphereRenderer(gpuCanvas, () => schedule());

const shadowCanvas = document.createElement("canvas");
shadowCanvas.width = 256;
shadowCanvas.height = 256;
const shadowContext = shadowCanvas.getContext("2d"),
  shadowImage = shadowContext?.createImageData(256, 256),
  normals = new Float32Array(256 * 256 * 3);
for (let y = 0; y < 256; y++)
  for (let x = 0; x < 256; x++) {
    const i = y * 256 + x,
      px = (x + 0.5) / 128 - 1,
      py = 1 - (y + 0.5) / 128,
      z = 1 - px * px - py * py;
    normals[i * 3] = px;
    normals[i * 3 + 1] = py;
    normals[i * 3 + 2] = z >= 0 ? Math.sqrt(z) : -1;
  }
function shadeGlobe(cx, cy, radius) {
  if (!shadowContext) return;
  const sun = solarPosition(date()),
    r = Math.PI / 180,
    l = (sun.lon - state.center[0]) * r,
    a = sun.lat * r,
    c = state.center[1] * r,
    right = Math.cos(a) * Math.sin(l),
    up = Math.cos(c) * Math.sin(a) - Math.sin(c) * Math.cos(a) * Math.cos(l),
    front = Math.sin(c) * Math.sin(a) + Math.cos(c) * Math.cos(a) * Math.cos(l),
    data = shadowImage.data;
  for (let i = 0; i < 256 * 256; i++) {
    const k = i * 4,
      z = normals[i * 3 + 2];
    data[k] = 3;
    data[k + 1] = 20;
    data[k + 2] = 38;
    if (z < 0) {
      data[k + 3] = 0;
      continue;
    }
    const dot = right * normals[i * 3] + up * normals[i * 3 + 1] + front * z;
    const t = clamp((0.1 - dot) / 0.3, 0, 1);
    data[k + 3] = Math.round(t * t * (3 - 2 * t) * 0.44 * 255);
  }
  shadowContext.putImageData(shadowImage, 0, 0);
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.clip();
  ctx.drawImage(shadowCanvas, cx - radius, cy - radius, radius * 2, radius * 2);
  ctx.restore();
}
function geometryInfo(f) {
  const center = d3.geoCentroid(f);
  let radius = 0;
  function scan(c) {
    if (typeof c[0] === "number") {
      radius = Math.max(radius, d3.geoDistance(center, c));
      return;
    }
    for (const item of c) scan(item);
  }
  scan(f.geometry.coordinates);
  return {
    bounds: d3.geoBounds(f),
    area: d3.geoArea(f),
    capCenter: center,
    capRadius: radius + 0.14,
  };
}

function localTime(date, zone, kind = "clock") {
  const key = zone + kind;
  if (!formatters.has(key))
    formatters.set(
      key,
      new Intl.DateTimeFormat("en-GB", {
        timeZone: zone,
        ...(kind === "clock"
          ? {
              hour: "2-digit",
              minute: "2-digit",
              second: "2-digit",
              hourCycle: "h23",
            }
          : { weekday: "short", day: "numeric", month: "short" }),
      }),
    );
  return formatters.get(key).format(date);
}
function date() {
  return new Date((state.fixedTime ?? Date.now()) + state.offset * 3600000);
}
function announce(value) {
  $("map-announcement").textContent = value;
}
function dl(rows) {
  const list = node("dl");
  for (const [label, value] of rows)
    list.append(node("dt", label), node("dd", value));
  return list;
}
function action(label, fn) {
  const b = node("button", label);
  b.type = "button";
  b.addEventListener("click", fn);
  return b;
}
function safeName(f) {
  return f.properties.name;
}
function point() {
  return state.selected ? [state.selected.lon, state.selected.lat] : null;
}
function currentPlace() {
  return state.selected?.kind === "city" ? state.selected : null;
}
function countryAt(p) {
  return (
    state.features.find((f) => {
      const b = f.bounds;
      if (p[1] < b[0][1] || p[1] > b[1][1]) return false;
      const inLon =
        b[0][0] <= b[1][0]
          ? p[0] >= b[0][0] && p[0] <= b[1][0]
          : p[0] >= b[0][0] || p[0] <= b[1][0];
      return inLon && d3.geoContains(f, p);
    }) ?? null
  );
}
function selectCountry(f, p = f.properties.label) {
  select({
    kind: "country",
    id: f.id,
    name: safeName(f),
    lon: p[0],
    lat: p[1],
    feature: f,
  });
}
function select(value) {
  if (!value.feature) value.feature = countryAt([value.lon, value.lat]);
  state.selected = value;
  state.hover = null;
  $("search-results").hidden = true;
  $("map-search").value = "";
  renderInspector();
  focusPoint([value.lon, value.lat]);
  announce("Selected " + value.name + ". " + coordinates(value.lat, value.lon));
}
function selectPlace(place) {
  select({ ...place, kind: "city" });
}
function focusPoint(p) {
  if (state.mode === "atlas") {
    schedule();
    return;
  }
  const target = [longitude(p[0]), clamp(p[1], -72, 72)];
  if (reduced.matches) {
    state.center = target;
    schedule();
    return;
  }
  state.tween = {
    start: performance.now(),
    from: [...state.center],
    to: target,
  };
  schedule();
}
function clear() {
  state.selected = null;
  state.hover = null;
  $("search-results").hidden = true;
  renderInspector();
  schedule();
  announce("Selection cleared.");
}
function updateClocks() {
  const now = date();
  $("map-time").dateTime = now.toISOString();
  $("map-time").textContent =
    now.toISOString().slice(0, 10) +
    " / " +
    now.toISOString().slice(11, 19) +
    " UTC";
  $("time-mode").textContent =
    state.fixedTime !== null
      ? "FIXED UTC INSTANT"
      : state.offset === 0
        ? "DEVICE CLOCK"
        : "TIME EXPLORATION";
  $("time-offset-label").textContent =
    state.offset === 0
      ? state.fixedTime !== null
        ? "Selected instant"
        : "Current time"
      : (state.offset > 0 ? "+" : "") + state.offset + " h from now";
  for (const n of document.querySelectorAll("[data-zone]"))
    n.textContent = localTime(now, n.dataset.zone);
}
function clock(place, holder) {
  const e = node("div", "", "place-clock");
  e.dataset.zone = place.zone;
  e.textContent = localTime(date(), place.zone);
  holder.append(
    e,
    node("div", place.name + " · " + place.zone, "clock-caption"),
  );
}
function dayProfile(lat, lon, holder) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 240 42");
  svg.setAttribute("class", "day-profile");
  svg.setAttribute("role", "img");
  svg.setAttribute(
    "aria-label",
    "Calculated daylight across the selected UTC day. Light bars indicate daylight, dark bars night.",
  );
  const base = new Date(date());
  base.setUTCHours(0, 0, 0, 0);
  for (let i = 0; i < 96; i++) {
    const altitude = solarAltitude(
      lat,
      lon,
      solarPosition(new Date(base.getTime() + (i + 0.5) * 900000)),
    );
    const r = document.createElementNS(svg.namespaceURI, "rect");
    r.setAttribute("x", i * 2.5);
    r.setAttribute("y", altitude >= -0.833 ? 3 : altitude >= -6 ? 12 : 23);
    r.setAttribute("width", "1.65");
    r.setAttribute(
      "height",
      altitude >= -0.833 ? 34 : altitude >= -6 ? 25 : 14,
    );
    r.setAttribute(
      "fill",
      altitude >= -0.833 ? "#467e76" : altitude >= -6 ? "#a07f45" : "#59718b",
    );
    svg.append(r);
  }
  holder.append(svg);
  const legend = node("div", "", "profile-caption");
  legend.append(
    node("span", "00 UTC"),
    node("span", "12 UTC"),
    node("span", "24 UTC"),
  );
  holder.append(legend);
}
function renderInspector() {
  const value = state.selected,
    detail = $("selection-detail"),
    solar = $("solar-detail");
  detail.replaceChildren();
  solar.replaceChildren();
  if (!value) {
    $("selection-kind").textContent = "GEOGRAPHIC INDEX";
    $("selection-title").textContent = "Earth, in context.";
    $("selection-subtitle").textContent =
      "Select a country, explore a city, or enter latitude, longitude.";
    for (const id of ["tyo", "los", "nyc", "rek"]) {
      const place = PLACES.find((p) => p.id === id);
      if (!place) continue;
      const b = action(place.name, () => selectPlace(place));
      b.className = "place-shortcut";
      const span = node("span", localTime(date(), place.zone));
      span.dataset.zone = place.zone;
      b.append(span);
      detail.append(b);
    }
    renderComparison();
    return;
  }
  $("selection-kind").textContent = {
    country: "COUNTRY / TERRITORY",
    city: "SELECTED CITY",
    point: "SELECTED COORDINATES",
  }[value.kind];
  $("selection-title").textContent = value.name;
  const feature = value.feature ?? countryAt([value.lon, value.lat]);
  $("selection-subtitle").textContent = feature
    ? feature.properties.region + " · " + feature.properties.continent
    : "Geographic point";
  if (value.zone) clock(value, detail);
  detail.append(
    dl([
      ["Coordinates", coordinates(value.lat, value.lon)],
      ...(value.zone
        ? [["Time zone", value.zone]]
        : [["Civil time", "Choose a city"]]),
      ...(feature ? [["Map feature", safeName(feature)]] : []),
    ]),
  );
  const altitude = solarAltitude(value.lat, value.lon, solarPosition(date())),
    heading = node("div", "", "solar-heading");
  heading.append(
    node("span", "Solar context"),
    node("span", lightState(altitude), "light-indicator"),
  );
  solar.append(heading);
  dayProfile(value.lat, value.lon, solar);
  const events = nextSolarEvents(value.lat, value.lon, date());
  const eventText = (stamp) =>
    stamp
      ? localTime(new Date(stamp), value.zone ?? "UTC").slice(0, 5) +
        (value.zone ? "" : " UTC")
      : "None within 24 h";
  solar.append(
    dl([
      ["Solar elevation", altitude.toFixed(1) + "°"],
      ["Next sunrise", eventText(events.rise)],
      ["Next sunset", eventText(events.set)],
    ]),
  );
  renderComparison();
}
function renderComparison() {
  const holder = $("comparison-detail");
  holder.replaceChildren();
  if (!state.compare) return;
  clock(state.compare, holder);
  if (point()) {
    const delta = distance(point(), [state.compare.lon, state.compare.lat]);
    holder.append(
      dl([
        ["Surface distance", Math.round(delta).toLocaleString() + " km"],
        ["Distance model", "Shortest spherical arc"],
      ]),
    );
  } else holder.append(node("p", "Select a place to compare its location."));
  schedule();
}
function search() {
  const query = $("map-search").value.trim().toLocaleLowerCase(),
    holder = $("search-results");
  holder.replaceChildren();
  if (!query) {
    holder.hidden = true;
    return;
  }
  const coords = parseCoordinates(query),
    results = [];
  if (coords)
    results.push({
      label: coordinates(coords.lat, coords.lon),
      type: "Coordinates",
      fn: () =>
        select({ kind: "point", name: "Selected coordinates", ...coords }),
    });
  for (const p of PLACES.filter((p) =>
    (p.name + " " + p.zone + " " + p.id).toLocaleLowerCase().includes(query),
  ).slice(0, 6))
    results.push({
      label: p.name,
      type: "City · local time",
      fn: () => selectPlace(p),
    });
  for (const f of state.features
    .filter((f) =>
      (safeName(f) + " " + f.properties.admin + " " + f.properties.iso)
        .toLocaleLowerCase()
        .includes(query),
    )
    .slice(0, 10))
    results.push({
      label: safeName(f),
      type: "Country / territory",
      fn: () => selectCountry(f),
    });
  for (const r of results) {
    const b = action("", r.fn);
    b.append(node("span", r.label), node("span", r.type));
    holder.append(b);
  }
  if (!results.length)
    holder.append(
      node(
        "p",
        "No matching place. Try a country, city, or “51.5, −0.1” using a minus sign.",
      ),
    );
  holder.hidden = false;
}
function projection() {
  const w = state.width,
    h = state.height;
  const scale = Math.min(w * 0.42, (h - 125) * 0.48) * state.zoom;
  return state.mode === "globe"
    ? d3
        .geoOrthographic()
        .rotate([-state.center[0], -state.center[1], 0])
        .scale(scale)
        .translate([w / 2, (h - 65) / 2])
        .precision(0.4)
        .clipAngle(90)
    : d3
        .geoEqualEarth()
        .scale(Math.min(w / 5.8, (h - 130) / 2.7) * state.zoom)
        .translate([w / 2, (h - 65) / 2])
        .rotate([0, 0, 0])
        .precision(0.4);
}
function paintGeometry(obj, fill, stroke = null, width = 0.5) {
  ctx.beginPath();
  d3.geoPath(state.projection, ctx)(obj);
  if (fill) {
    ctx.fillStyle = fill;
    ctx.fill();
  }
  if (stroke) {
    ctx.lineWidth = width;
    ctx.strokeStyle = stroke;
    ctx.stroke();
  }
}
function visible(p) {
  return (
    state.mode !== "globe" ||
    d3.geoDistance(state.center, p) < Math.PI / 2 - 0.02
  );
}
function marker(p, label, color) {
  if (!visible(p)) return;
  const xy = state.projection(p);
  if (!xy) return;
  const [x, y] = xy;
  if (x < 12 || x > state.width - 12 || y < 45 || y > state.height - 100)
    return;
  ctx.beginPath();
  ctx.arc(x, y, 4, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = "#10293d";
  ctx.stroke();
  ctx.font = "11px Arial";
  const size = ctx.measureText(label).width + 14,
    left = clamp(x + 11, 8, state.width - size - 8);
  ctx.fillStyle = "#102b3ef0";
  ctx.fillRect(left, y - 12, size, 23);
  ctx.fillStyle = "#e7f1f7";
  ctx.fillText(label, left + 7, y + 3);
}
function draw() {
  state.frame = null;
  if (!ctx || !state.active) return;
  const began = performance.now();
  if (state.tween) {
    const t = clamp((began - state.tween.start) / 650, 0, 1),
      e = 1 - (1 - t) ** 3;
    state.center = [
      longitude(
        state.tween.from[0] +
          longitude(state.tween.to[0] - state.tween.from[0]) * e,
      ),
      state.tween.from[1] + (state.tween.to[1] - state.tween.from[1]) * e,
    ];
    if (t === 1) state.tween = null;
  }
  const { width: w, height: h } = state;
  state.projection = projection();
  const p = state.projection,
    [cx, cy] = p.translate(),
    radius = p.scale();
  ctx.setTransform(canvas.width / w, 0, 0, canvas.height / h, 0, 0);
  const selectedFeature = state.selected?.feature?.id;
  let gpu = false;
  if (
    state.mode === "globe" &&
    state.features.length &&
    sphere.available &&
    sphere.setCartography(
      state.features,
      selectedFeature,
      $("borders-layer").checked,
      d3,
    )
  ) {
    gpu = sphere.draw({
      width: w,
      height: h,
      ratio: canvas.width / w,
      cx,
      cy,
      radius,
      rotation: state.center,
      sun: solarPosition(date()),
      daylight: $("daylight-layer").checked,
    });
  }
  gpuCanvas.hidden = !gpu;
  state.renderer = gpu ? "webgl" : "canvas2d";
  ctx.clearRect(0, 0, w, h);
  if (!gpu) {
    ctx.fillStyle = "#0b1e2d";
    ctx.fillRect(0, 0, w, h);
    if (state.mode === "globe") {
      const shadow = ctx.createRadialGradient(
        cx,
        cy + radius * 0.9,
        4,
        cx,
        cy + radius * 0.9,
        radius * 0.75,
      );
      shadow.addColorStop(0, "#010b1490");
      shadow.addColorStop(1, "#010b1400");
      ctx.save();
      ctx.translate(0, (cy + radius * 0.9) * 0.75);
      ctx.scale(1, 0.25);
      ctx.fillStyle = shadow;
      ctx.fillRect(cx - radius, cy - radius, radius * 2, radius * 2);
      ctx.restore();
    }
    const ocean = ctx.createRadialGradient(
      cx - radius * 0.3,
      cy - radius * 0.45,
      radius * 0.06,
      cx,
      cy,
      radius * 1.25,
    );
    ocean.addColorStop(0, "#4c8795");
    ocean.addColorStop(0.5, "#2d627c");
    ocean.addColorStop(1, "#102f4c");
    paintGeometry({ type: "Sphere" }, ocean, "#85b8c05c", 0.7);
    const selected = state.selected?.feature?.id;
    const geometry =
      state.drag || state.tween || state.zoom <= 1.5
        ? state.display
        : state.features;
    for (const f of geometry) {
      if (
        state.mode === "globe" &&
        d3.geoDistance(state.center, f.capCenter) > Math.PI / 2 + f.capRadius
      )
        continue;
      const fill =
        f.id === selected
          ? "#edcf91"
          : f.id === state.hover?.id
            ? "#e3f0e9"
            : "#bcd9d3";
      paintGeometry(
        f,
        fill,
        $("borders-layer").checked ? "#4b7c826e" : null,
        0.4,
      );
    }
    if ($("daylight-layer").checked) {
      if (state.mode === "globe") shadeGlobe(cx, cy, radius);
      else {
        const sun = solarPosition(date()),
          anti = [longitude(sun.lon + 180), -sun.lat];
        paintGeometry(
          d3.geoCircle().center(anti).radius(90).precision(2)(),
          "#03172a60",
        );
      }
    }
    if (state.mode === "globe") {
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx.clip();
      const shade = ctx.createRadialGradient(
        cx - radius * 0.2,
        cy - radius * 0.2,
        radius * 0.15,
        cx,
        cy,
        radius,
      );
      shade.addColorStop(0, "#00142600");
      shade.addColorStop(0.8, "#00142608");
      shade.addColorStop(1, "#00142675");
      ctx.fillStyle = shade;
      ctx.fillRect(cx - radius, cy - radius, radius * 2, radius * 2);
      ctx.restore();
    }
  }
  ctx.textAlign = "center";
  ctx.font = "10px Arial";
  ctx.fillStyle = "#d9e8ed";
  const oceans = [
    ["ATLANTIC", [-32, 8]],
    ["PACIFIC", [-145, 0]],
    ["INDIAN OCEAN", [77, -25]],
  ];
  for (const [name, pnt] of oceans)
    if (visible(pnt)) {
      const xy = p(pnt);
      if (xy && xy[0] > 65 && xy[0] < w - 65 && xy[1] > 70 && xy[1] < h - 130)
        ctx.fillText(name, ...xy);
    }
  let labels = 0;
  const labelBoxes = [];
  for (const f of state.features) {
    if (labels >= 7) break;
    const pt = f.properties.label;
    if (
      !visible(pt) ||
      f.area < 0.045 ||
      (state.mode === "globe" && d3.geoDistance(state.center, pt) > 1.3)
    )
      continue;
    const xy = p(pt);
    if (!xy || xy[0] < 45 || xy[0] > w - 45 || xy[1] < 70 || xy[1] > h - 130)
      continue;
    ctx.fillStyle = f.id === selectedFeature ? "#263d43" : "#204b55";
    ctx.font = "10px Arial";
    const width = ctx.measureText(safeName(f)).width + 8,
      rect = { x: xy[0] - width / 2, y: xy[1] - 10, w: width, h: 15 };
    if (
      rect.x < 8 ||
      rect.x + rect.w > w - 8 ||
      labelBoxes.some(
        (b) =>
          rect.x < b.x + b.w + 7 &&
          rect.x + rect.w + 7 > b.x &&
          rect.y < b.y + b.h + 5 &&
          rect.y + rect.h + 5 > b.y,
      )
    )
      continue;
    if (state.selected && visible(point())) {
      const selectedXY = p(point());
      if (Math.hypot(xy[0] - selectedXY[0], xy[1] - selectedXY[1]) < 60)
        continue;
    }
    labelBoxes.push(rect);
    ctx.fillStyle = "#dcece6df";
    ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
    ctx.fillStyle = "#204b55";
    ctx.fillText(safeName(f), xy[0], xy[1]);
    labels++;
  }
  ctx.textAlign = "left";
  if (state.compare)
    marker(
      [state.compare.lon, state.compare.lat],
      state.compare.name,
      "#a4d4e7",
    );
  if (state.selected) marker(point(), state.selected.name, "#f2d091");
  $("projection-label").textContent =
    state.mode === "globe" ? "ORTHOGRAPHIC / EARTH" : "EQUAL EARTH / ATLAS";
  $("view-center").textContent =
    state.mode === "globe"
      ? coordinates(state.center[1], state.center[0])
      : "Equal-area projection";
  $("render-status").textContent = state.features.length + " mapped features";
  state.rendered++;
  const ms = performance.now() - began;
  state.drawTimes.push(ms);
  if (state.drawTimes.length > 120) state.drawTimes.shift();
  if (state.tween) schedule();
}
function schedule() {
  if (!state.frame && state.active && state.width)
    state.frame = requestAnimationFrame(draw);
}
function resize() {
  const r = canvas.getBoundingClientRect();
  state.width = r.width;
  state.height = r.height;
  const ratio = Math.min(devicePixelRatio || 1, 2);
  canvas.width = Math.round(r.width * ratio);
  canvas.height = Math.round(r.height * ratio);
  schedule();
}
function screenPoint(event) {
  const r = canvas.getBoundingClientRect(),
    xy = [event.clientX - r.left, event.clientY - r.top];
  if (!state.projection) return null;
  if (state.mode === "globe") {
    const [cx, cy] = state.projection.translate();
    if (Math.hypot(xy[0] - cx, xy[1] - cy) > state.projection.scale())
      return null;
  }
  const p = state.projection.invert(xy);
  if (!p || !Number.isFinite(p[0]) || Math.abs(p[1]) > 90) return null;
  const check = state.projection(p);
  return check && Math.hypot(check[0] - xy[0], check[1] - xy[1]) < 2 ? p : null;
}
function setMode(mode) {
  state.mode = mode;
  state.zoom = 1;
  state.tween = null;
  $("globe-view").setAttribute("aria-pressed", String(mode === "globe"));
  $("atlas-view").setAttribute("aria-pressed", String(mode === "atlas"));
  $("follow-sun").disabled = mode !== "globe";
  schedule();
  announce(
    mode === "globe"
      ? "Globe projection selected."
      : "Equal Earth atlas selected.",
  );
}
function setOffset(v) {
  state.offset = clamp(Number(v) || 0, -24, 24);
  $("map-time-offset").value = state.offset;
  updateClocks();
  renderInspector();
  schedule();
}
$("map-search").addEventListener("input", search);
$("map-search").addEventListener("keydown", (e) => {
  if (e.key === "Escape") $("search-results").hidden = true;
  if (e.key === "ArrowDown") {
    e.preventDefault();
    $("search-results").querySelector("button")?.focus();
  }
  if (e.key === "Enter") $("search-results").querySelector("button")?.click();
});
$("search-results").addEventListener("keydown", (e) => {
  const buttons = [...$("search-results").querySelectorAll("button")],
    i = buttons.indexOf(document.activeElement);
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    buttons[
      (i + (e.key === "ArrowDown" ? 1 : buttons.length - 1)) % buttons.length
    ]?.focus();
  }
  if (e.key === "Escape") {
    $("search-results").hidden = true;
    $("map-search").focus();
  }
});
document.addEventListener("click", (e) => {
  if (!e.target.closest(".search-wrap")) $("search-results").hidden = true;
});
for (const place of [...PLACES].sort((a, b) => a.name.localeCompare(b.name))) {
  const o = node("option", place.name);
  o.value = place.id;
  $("compare-place").append(o);
}
$("compare-place").addEventListener("change", () => {
  state.compare = PLACES.find((p) => p.id === $("compare-place").value) ?? null;
  renderComparison();
  schedule();
});
$("globe-view").addEventListener("click", () => setMode("globe"));
$("atlas-view").addEventListener("click", () => setMode("atlas"));
$("clear-selection").addEventListener("click", clear);
$("zoom-in").addEventListener("click", () => {
  state.zoom = clamp(state.zoom * 1.2, 0.7, 2.5);
  schedule();
});
$("zoom-out").addEventListener("click", () => {
  state.zoom = clamp(state.zoom / 1.2, 0.7, 2.5);
  schedule();
});
$("reset-view").addEventListener("click", () => {
  state.center = [15, 18];
  state.zoom = 1;
  state.tween = null;
  schedule();
});
$("follow-sun").addEventListener("click", () => {
  const s = solarPosition(date());
  focusPoint([s.lon, s.lat]);
});
for (const id of ["daylight-layer", "borders-layer"])
  $(id).addEventListener("change", schedule);
$("map-time-offset").addEventListener("input", (e) =>
  setOffset(e.target.value),
);
$("time-back").addEventListener("click", () => setOffset(state.offset - 1));
$("time-forward").addEventListener("click", () => setOffset(state.offset + 1));
$("time-now").addEventListener("click", () => {
  state.fixedTime = null;
  $("map-instant").value = new Date().toISOString().slice(0, 16);
  setOffset(0);
});
$("map-instant").value = new Date().toISOString().slice(0, 16);
$("apply-instant").addEventListener("click", () => {
  const value = $("map-instant").value;
  if (
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(value) ||
    !$("map-instant").checkValidity()
  ) {
    $("instant-message").textContent =
      "Choose a UTC instant between 1800 and 2100.";
    return;
  }
  const time = Date.parse(value + "Z");
  if (!Number.isFinite(time)) return;
  state.fixedTime = time;
  setOffset(0);
  $("instant-message").textContent =
    "Inspecting " +
    new Date(time).toISOString() +
    ". Geography remains the documented source snapshot.";
  announce("Fixed UTC instant selected.");
});
$("sources-open").addEventListener("click", () => {
  const open = $("map-sources").hidden;
  $("map-sources").hidden = !open;
  $("sources-open").setAttribute("aria-expanded", String(open));
});
canvas.addEventListener("pointerdown", (e) => {
  state.tween = null;
  state.drag = {
    id: e.pointerId,
    x: e.clientX,
    y: e.clientY,
    center: [...state.center],
    moved: false,
  };
  canvas.setPointerCapture(e.pointerId);
});
canvas.addEventListener("pointermove", (e) => {
  if (state.drag) {
    const dx = e.clientX - state.drag.x,
      dy = e.clientY - state.drag.y;
    if (Math.hypot(dx, dy) > 4) state.drag.moved = true;
    if (state.mode === "globe") {
      state.center = [
        longitude(
          state.drag.center[0] -
            (dx * 180) / (Math.PI * state.projection.scale()),
        ),
        clamp(
          state.drag.center[1] +
            (dy * 180) / (Math.PI * state.projection.scale()),
          -85,
          85,
        ),
      ];
      schedule();
    }
    return;
  }
  const p = screenPoint(e);
  $("pointer-position").textContent = p
    ? coordinates(p[1], p[0])
    : "Drag to explore · select a country";
  const country = p ? countryAt(p) : null;
  if (country !== state.hover) {
    state.hover = country;
    schedule();
  }
  const tip = $("map-tooltip");
  tip.hidden = !country;
  if (country) {
    tip.textContent = safeName(country);
    const r = canvas.getBoundingClientRect();
    tip.style.left =
      clamp(e.clientX - r.left + 12, 5, state.width - 180) + "px";
    tip.style.top =
      clamp(e.clientY - r.top + 15, 50, state.height - 120) + "px";
  }
});
canvas.addEventListener("pointerup", (e) => {
  const drag = state.drag;
  state.drag = null;
  if (!drag || drag.moved) return;
  const p = screenPoint(e);
  if (!p) return;
  const country = countryAt(p);
  if (country) selectCountry(country, p);
  else
    select({
      kind: "point",
      name: "Selected coordinates",
      lat: p[1],
      lon: longitude(p[0]),
    });
});
canvas.addEventListener("pointercancel", () => (state.drag = null));
canvas.addEventListener("pointerleave", () => {
  state.hover = null;
  $("map-tooltip").hidden = true;
  schedule();
});
canvas.addEventListener(
  "wheel",
  (e) => {
    if (!e.ctrlKey && !document.fullscreenElement) return;
    e.preventDefault();
    state.zoom = clamp(state.zoom * Math.exp(-e.deltaY * 0.001), 0.7, 2.5);
    schedule();
  },
  { passive: false },
);
canvas.addEventListener("keydown", (e) => {
  if (
    ![
      "ArrowLeft",
      "ArrowRight",
      "ArrowUp",
      "ArrowDown",
      "+",
      "=",
      "-",
      "Home",
      "Enter",
    ].includes(e.key)
  )
    return;
  e.preventDefault();
  state.tween = null;
  const step = e.shiftKey ? 15 : 5;
  if (e.key === "ArrowLeft")
    state.center[0] = longitude(state.center[0] - step);
  if (e.key === "ArrowRight")
    state.center[0] = longitude(state.center[0] + step);
  if (e.key === "ArrowUp")
    state.center[1] = clamp(state.center[1] + step, -85, 85);
  if (e.key === "ArrowDown")
    state.center[1] = clamp(state.center[1] - step, -85, 85);
  if (e.key === "+" || e.key === "=")
    state.zoom = clamp(state.zoom * 1.2, 0.7, 2.5);
  if (e.key === "-") state.zoom = clamp(state.zoom / 1.2, 0.7, 2.5);
  if (e.key === "Home") {
    state.center = [15, 18];
    state.zoom = 1;
  }
  if (e.key === "Enter") {
    const f = countryAt(state.center);
    if (f) selectCountry(f, state.center);
  }
  schedule();
});
$("export-view").addEventListener("click", () => {
  const value = {
    schema: "mfenx/map-view/v1",
    time: date().toISOString(),
    clock_source:
      state.fixedTime !== null ? "user-selected UTC instant" : "device clock",
    time_offset_hours: state.offset,
    projection: state.mode,
    center: state.center,
    zoom: state.zoom,
    layers: {
      daylight: $("daylight-layer").checked,
      borders: $("borders-layer").checked,
    },
    selection: state.selected
      ? {
          kind: state.selected.kind,
          name: state.selected.name,
          lat: state.selected.lat,
          lon: state.selected.lon,
          zone: state.selected.zone ?? null,
        }
      : null,
    comparison: state.compare,
    geography_sha256: state.dataHash,
    renderer: state.renderer,
    solar_position: solarPosition(date()),
    scope:
      "Geographic context; not authenticated time, network telemetry, or artifact verification.",
  };
  const url = URL.createObjectURL(
      new Blob([JSON.stringify(value, null, 2) + "\n"], {
        type: "application/json",
      }),
    ),
    a = node("a");
  a.href = url;
  a.download = "mfenx-map-view.json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  announce("Map view exported locally.");
});
const observer = new IntersectionObserver((entries) => {
  state.active = entries[0].isIntersecting;
  if (state.active) {
    updateClocks();
    schedule();
  } else if (state.frame) {
    cancelAnimationFrame(state.frame);
    state.frame = null;
  }
});
observer.observe(canvas);
new ResizeObserver(resize).observe(canvas);
let lastMinute = "";
setInterval(() => {
  if (document.hidden || (!state.active && ctx)) return;
  updateClocks();
  const minute = date().toISOString().slice(0, 16);
  if (minute !== lastMinute) {
    lastMinute = minute;
    renderInspector();
    schedule();
  }
}, 1000);
async function boundedBody(response, max, progress) {
  if (Number(response.headers.get("Content-Length")) > max)
    throw Error("Geographic source exceeds its size limit.");
  const reader = response.body?.getReader();
  if (!reader) throw Error("Streaming map acquisition is unavailable.");
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.length;
      if (size > max) throw Error("Geographic source exceeds its size limit.");
      chunks.push(part.value);
      progress?.(part.value.length);
    }
  } catch (e) {
    await reader.cancel().catch(() => {});
    throw e;
  }
  const bytes = new Uint8Array(size);
  let cursor = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, cursor);
    cursor += chunk.length;
  }
  return bytes;
}
let loadSequence = 0, loadController = null;
async function load() {
  const sequence = ++loadSequence;
  loadController?.abort();
  const controller = new AbortController();
  loadController = controller;
  let received = 0, lastProgress = 0;
  const progress = size => {
    if (sequence !== loadSequence) return;
    received += size;
    if (performance.now() - lastProgress > 100) {
      lastProgress = performance.now();
      notifyContext("loading", received);
    }
  };
  notifyContext("loading");
  try {
    const [response, manifestResponse, displayResponse] = await Promise.all([
      fetch("/labs/map/countries.geojson", {signal: controller.signal}),
      fetch("/labs/map/sources.json", {signal: controller.signal}),
      fetch("/labs/map/countries-display.geojson", {signal: controller.signal}),
    ]);
    if (!response.ok || !manifestResponse.ok || !displayResponse.ok)
      throw Error("Geographic source unavailable.");
    const [bytes, displayBytes, manifestBytes] = await Promise.all([
      boundedBody(response, 4000000, progress),
      boundedBody(displayResponse, 2000000, progress),
      boundedBody(manifestResponse, 64000, progress),
    ]);
    const manifest = JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(manifestBytes),
      ),
      expected = manifest.sources.find(
        (s) => s.path === "/labs/map/countries.geojson",
      );
    const digest = Array.from(
      new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
      (v) => v.toString(16).padStart(2, "0"),
    ).join("");
    if (digest !== expected.sha256)
      throw Error("Geographic source differs from its recorded digest.");
    const geo = JSON.parse(new TextDecoder().decode(bytes));
    if (
      geo.type !== "FeatureCollection" ||
      geo.features.length !== expected.features
    )
      throw Error("Invalid geographic inventory.");
    const displayHash = Array.from(
      new Uint8Array(await crypto.subtle.digest("SHA-256", displayBytes)),
      (v) => v.toString(16).padStart(2, "0"),
    ).join("");
    if (
      displayHash !==
      manifest.sources.find(
        (s) => s.path === "/labs/map/countries-display.geojson",
      ).sha256
    )
      throw Error("Display geography differs from its recorded digest.");
    if (sequence !== loadSequence) return;
    state.display = JSON.parse(new TextDecoder().decode(displayBytes)).features;
    state.features = geo.features;
    const byId = new Map();
    for (const f of state.features) {
      Object.assign(f, geometryInfo(f));
      byId.set(f.id, f);
    }
    for (const f of state.display) {
      const source = byId.get(f.id);
      for (const key of ["bounds", "area", "capCenter", "capRadius"])
        f[key] = source[key];
    }
    state.dataHash = "sha256:" + digest;
    $("data-summary").textContent =
      state.features.length + " geographic features · Natural Earth 1:50m";
    state.error = null;
    document.querySelector(".map-error")?.remove();
    renderInspector();
    schedule();
    document.body.dataset.mapReady = "true";
    notifyContext("ready");
  } catch (error) {
    if (sequence !== loadSequence || error.name === "AbortError") return;
    controller.abort();
    state.error = error.message;
    const box = node("div", "", "map-error");
    box.append(
      node(
        "p",
        error.message + " City search and time inspection remain available.",
      ),
      action("Retry geographic data", () => {
        box.remove();
        load();
      }),
    );
    $("map-canvas").parentElement.append(box);
    $("render-status").textContent = "Geographic layer unavailable";
    document.body.dataset.mapReady = "limited";
    notifyContext("limited");
  }
}
if (!ctx) {
  canvas.hidden = true;
  $("canvas-fallback").hidden = false;
}
Object.defineProperty(window, "mfenxMap", {
  value: Object.freeze({
    snapshot: () => ({
      projection: state.mode,
      center: [...state.center],
      zoom: state.zoom,
      selection: state.selected?.name ?? null,
      offset: state.offset,
      fixedTime:
        state.fixedTime === null
          ? null
          : new Date(state.fixedTime).toISOString(),
      features: state.features.length,
      geography: state.dataHash,
      renderer: state.renderer,
      rendered: state.rendered,
      drawTimes: [...state.drawTimes],
      error: state.error,
    }),
  }),
});
updateClocks();
renderInspector();
resize();
load();
