import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { createHash } from "node:crypto";
import {
  solarPosition,
  solarAltitude,
  nextSolarEvents,
  distance,
  parseCoordinates,
  lightState,
} from "../public/labs/map/math.mjs";
import { PLACES } from "../public/labs/map/places.mjs";
const file = (p) => readFileSync(new URL("../public/" + p, import.meta.url));
const c = vm.createContext({});
for (const n of ["d3-array", "d3-geo"])
  vm.runInContext(file("vendor/d3/" + n + ".min.js").toString(), c);
const full = JSON.parse(file("labs/map/countries.geojson")),
  display = JSON.parse(file("labs/map/countries-display.geojson"));
test("source inventories and pinned distributions reproduce their exact identities", () => {
  const manifest = JSON.parse(file("labs/map/sources.json"));
  for (const s of manifest.sources)
    assert.equal(
      createHash("sha256")
        .update(file(s.path.slice(1)))
        .digest("hex"),
      s.sha256,
    );
  assert.equal(full.features.length, 242);
  assert.deepEqual(
    display.features.map((f) => f.id),
    full.features.map((f) => f.id),
  );
  assert.equal(
    new Set(full.features.map((f) => f.id)).size,
    full.features.length,
  );
});
test("detailed and display geometry preserve spherical winding and closed rings", () => {
  for (const data of [full, display])
    for (const f of data.features) {
      const area = c.d3.geoArea(f);
      assert.ok(area > 0 && area < Math.PI * 2, f.properties.name);
      const polygons =
        f.geometry.type === "Polygon"
          ? [f.geometry.coordinates]
          : f.geometry.coordinates;
      for (const p of polygons)
        for (const r of p) {
          assert.ok(r.length >= 4);
          assert.deepEqual(r[0], r.at(-1));
          for (const [lon, lat] of r)
            assert.ok(
              Number.isFinite(lon) &&
                Math.abs(lon) <= 180 &&
                Number.isFinite(lat) &&
                Math.abs(lat) <= 90,
            );
        }
    }
});
test("geographic containment selects real features including small islands and antimeridian crossings", () => {
  const find = (p) => full.features.find((f) => c.d3.geoContains(f, p));
  for (const [point, iso] of [
    [[139.69, 35.68], "JPN"],
    [[-98, 38], "USA"],
    [[3.38, 6.52], "NGA"],
    [[-0.1278, 51.5074], "GBR"],
    [[178, -17.7], "FJI"],
  ])
    assert.equal(find(point)?.properties.iso, iso);
  assert.equal(find([-140, 0]), undefined);
});
test("solar coordinates track equinox and solstices and remain finite in 2090", () => {
  assert.ok(
    Math.abs(solarPosition(new Date("2026-03-20T12:00:00Z")).lat) < 0.3,
  );
  assert.ok(
    Math.abs(solarPosition(new Date("2026-06-21T12:00:00Z")).lat - 23.44) < 0.1,
  );
  assert.ok(
    Math.abs(solarPosition(new Date("2026-12-21T12:00:00Z")).lat + 23.44) < 0.1,
  );
  for (const stamp of [
    "1800-01-01T00:00:00Z",
    "2090-06-21T12:00:00Z",
    "2100-12-31T23:59:00Z",
  ]) {
    const sun = solarPosition(new Date(stamp));
    assert.ok(
      Number.isFinite(sun.lat) &&
        Math.abs(sun.lat) < 24 &&
        Number.isFinite(sun.lon) &&
        Math.abs(sun.lon) <= 180,
    );
    assert.ok(Math.abs(solarAltitude(sun.lat, sun.lon, sun) - 90) < 1e-5);
    assert.ok(
      Math.abs(solarAltitude(-sun.lat, sun.lon + 180, sun) + 90) < 1e-5,
    );
  }
});
test("sunrise and sunset are observed crossings of the declared threshold; polar night has no events", () => {
  const now = new Date("2026-03-20T00:00:00Z"),
    r = nextSolarEvents(51.5074, -0.1278, now);
  for (const stamp of [r.rise, r.set]) {
    assert.ok(stamp);
    const t = new Date(stamp);
    assert.ok(
      Math.abs(solarAltitude(51.5074, -0.1278, solarPosition(t)) + 0.833) <
        0.001,
    );
  }
  const polar = nextSolarEvents(
    78.2232,
    15.6469,
    new Date("2026-12-21T00:00:00Z"),
  );
  assert.deepEqual(polar, { rise: null, set: null });
  assert.equal(lightState(-7), "Nautical twilight");
});
test("distance and coordinate input handle dateline, antipodes and invalid input", () => {
  assert.equal(distance([0, 0], [0, 0]), 0);
  assert.ok(Math.abs(distance([0, 0], [180, 0]) - 20015.114) < 0.01);
  assert.ok(distance([179, 0], [-179, 0]) < 223);
  assert.ok(Math.abs(distance([-0.1278, 51.5074], [-74, 40.71]) - 5570) < 20);
  assert.deepEqual(parseCoordinates("51.5, -0.1"), { lat: 51.5, lon: -0.1 });
  for (const p of ["91, 0", "0, 181", "NaN, 2", "1,2,3", "<script>"])
    assert.equal(parseCoordinates(p), null);
});
test("curated city identifiers are unique and their civil-time zones are supported", () => {
  assert.equal(new Set(PLACES.map((p) => p.id)).size, PLACES.length);
  assert.ok(PLACES.length > 30);
  for (const p of PLACES) {
    assert.ok(Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180);
    assert.doesNotThrow(() =>
      new Intl.DateTimeFormat("en-GB", { timeZone: p.zone }).format(
        new Date("2090-06-21T12:00:00Z"),
      ),
    );
  }
});
