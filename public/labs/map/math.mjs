const DEG = Math.PI / 180;
export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const longitude = (v) => ((((v + 180) % 360) + 360) % 360) - 180;
// Meeus solar-position equations. Geometric center; no atmospheric correction.
export function solarPosition(date) {
  const t = (date.getTime() / 86400000 + 2440587.5 - 2451545) / 36525;
  const l =
    (((280.46646 + t * (36000.76983 + t * 0.0003032)) % 360) + 360) % 360;
  const m = 357.52911 + t * (35999.05029 - 0.0001537 * t),
    e = 0.016708634 - t * (0.000042037 + 0.0000001267 * t);
  const center =
    Math.sin(m * DEG) * (1.914602 - t * (0.004817 + 0.000014 * t)) +
    Math.sin(2 * m * DEG) * (0.019993 - 0.000101 * t) +
    Math.sin(3 * m * DEG) * 0.000289;
  const omega = 125.04 - 1934.136 * t,
    apparent = l + center - 0.00569 - 0.00478 * Math.sin(omega * DEG);
  const obliquity =
    23 +
    (26 + (21.448 - t * (46.815 + t * (0.00059 - t * 0.001813))) / 60) / 60 +
    0.00256 * Math.cos(omega * DEG);
  const lat =
      Math.asin(Math.sin(obliquity * DEG) * Math.sin(apparent * DEG)) / DEG,
    y = Math.tan((obliquity * DEG) / 2) ** 2;
  const equation =
    (4 / DEG) *
    (y * Math.sin(2 * l * DEG) -
      2 * e * Math.sin(m * DEG) +
      4 * e * y * Math.sin(m * DEG) * Math.cos(2 * l * DEG) -
      0.5 * y * y * Math.sin(4 * l * DEG) -
      1.25 * e * e * Math.sin(2 * m * DEG));
  const minutes =
    date.getUTCHours() * 60 +
    date.getUTCMinutes() +
    date.getUTCSeconds() / 60 +
    date.getUTCMilliseconds() / 60000;
  return {
    lat,
    lon: longitude(180 - (minutes + equation) / 4),
    equationOfTime: equation,
  };
}
export function solarAltitude(lat, lon, sun) {
  return (
    Math.asin(
      clamp(
        Math.sin(lat * DEG) * Math.sin(sun.lat * DEG) +
          Math.cos(lat * DEG) *
            Math.cos(sun.lat * DEG) *
            Math.cos((lon - sun.lon) * DEG),
        -1,
        1,
      ),
    ) / DEG
  );
}
export function lightState(altitude) {
  return altitude >= -0.833
    ? "Daylight"
    : altitude >= -6
      ? "Civil twilight"
      : altitude >= -12
        ? "Nautical twilight"
        : altitude >= -18
          ? "Astronomical twilight"
          : "Night";
}
export function distance(a, b) {
  const f =
    Math.sin(((b[1] - a[1]) * DEG) / 2) ** 2 +
    Math.cos(a[1] * DEG) *
      Math.cos(b[1] * DEG) *
      Math.sin(((b[0] - a[0]) * DEG) / 2) ** 2;
  return (
    6371.0088 *
    2 *
    Math.atan2(Math.sqrt(clamp(f, 0, 1)), Math.sqrt(clamp(1 - f, 0, 1)))
  );
}
export function nextSolarEvents(lat, lon, date) {
  const threshold = -0.833,
    events = { rise: null, set: null };
  let previous = date.getTime(),
    before =
      solarAltitude(lat, lon, solarPosition(new Date(previous))) - threshold;
  for (let i = 1; i <= 96; i++) {
    let next = date.getTime() + i * 900000,
      after =
        solarAltitude(lat, lon, solarPosition(new Date(next))) - threshold;
    if ((before < 0 && after >= 0) || (before >= 0 && after < 0)) {
      let lo = previous,
        hi = next;
      for (let j = 0; j < 18; j++) {
        const mid = (lo + hi) / 2,
          at =
            solarAltitude(lat, lon, solarPosition(new Date(mid))) - threshold;
        if (at >= 0 === before >= 0) lo = mid;
        else hi = mid;
      }
      const key = before < 0 ? "rise" : "set";
      if (!events[key]) events[key] = new Date((lo + hi) / 2).toISOString();
    }
    previous = next;
    before = after;
  }
  return events;
}
export function coordinates(lat, lon) {
  return `${Math.abs(lat).toFixed(2)}° ${lat < 0 ? "S" : "N"} · ${Math.abs(lon).toFixed(2)}° ${lon < 0 ? "W" : "E"}`;
}
export function parseCoordinates(raw) {
  const m = raw.trim().match(/^(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)$/);
  if (!m) return null;
  const lat = Number(m[1]),
    lon = Number(m[2]);
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { lat, lon } : null;
}
