MFENX Map

`/labs/map/` is the geographic context instrument opened by Labs. It does not
receive artifacts, proof attachments, fingerprints or labels from the workspace.
The earlier scene, bootstrap and interface implementation have been removed.
The former context URL redirects to this map; query parameters cannot restore
the removed interface.
When embedded in Labs, the map omits navigation back into another workspace
inside the frame. Its explicit export and full-map controls are permitted by
the frame configuration. Full-map navigation opens an independent window with
`noopener`; no artifact content is transferred.

Geometry and rendering

Natural Earth 1:50m Admin 0 geometry is pinned to a source commit and SHA-256
in `public/labs/map/sources.json`. Display properties are selected explicitly;
coordinates are rounded to four decimal degrees. Country/territory feature
count follows the dataset and is not a claim about sovereign-state counts.
The map uses source names and generalized boundaries rather than asserting
current legal status or administrative precision.

Two geometry levels have separate digests. Detailed geometry supports point
containment and settled high zoom. The display approximation uses deterministic
Douglas–Peucker simplification at 0.08 coordinate degrees with longitude
unwrapping, ring closure and orientation preservation. Geographic containment
continues to use the detailed geometry. Small rings that cannot be simplified
safely retain their source vertices. Spherical caps conservatively omit
features wholly behind the globe; D3’s spherical clipping handles the visible
limb and antimeridian.

The globe uses a custom analytic WebGL sphere when available. Each fragment
intersects the visible sphere, reconstructs geographic coordinates, samples a
source-derived cartographic texture and evaluates the solar direction against
the surface normal. The texture is bounded to 4,096 × 2,048 pixels, with a
smaller allocation on constrained devices. Geographic selection remains based
on the detailed geometry, independently of raster sampling.

Canvas 2D provides an orthographic fallback and the Equal Earth atlas. Loss of
the WebGL context activates the fallback; restoration rebuilds the geographic
texture. Either path remains usable without a GPU service or external renderer. Labels, country borders,
selected places and the day/night field have defined geographic meanings.
There are no decorative routes, particle fields or unattended camera rotation.
Pointer and keyboard input control orientation and zoom. Search provides a
selection path independent of pointer precision and canvas rendering.

Solar illumination is calculated from the current sun direction and the visible
sphere normal, with a smooth twilight transition. This is a visual encoding of
calculated solar geometry, not a terrain, cloud or weather observation. The
unselected map rests without continuous animation. Rendering is requested by
interaction, resizing or minute-level solar updates; hidden views stop drawing.

Time and location

The default clock is the device clock. The time slider explores ±24 hours from
its base instant. An explicit UTC input accepts dates from 1800 through 2100;
this mode is labeled as a fixed instant. Selecting another year changes the
calculated sky and time, not the geography’s source snapshot.

Solar coordinates use Meeus equations described in NOAA’s calculation notes.
Solar elevation is geometric. Sunrise and sunset search for crossings of
−0.833° during the following 24 hours, refining brackets by bisection. Polar
cases report absence of a crossing in that interval. These are approximations;
atmospheric conditions and terrain are not modeled.

City coordinates are a curated, approximate reference list, extended from the
existing MFENX city index. Civil-time conversion uses the browser’s IANA
time-zone database, including its historical and future rule assumptions.
A country selection does not invent a country-wide time zone. A coastal city
may fall outside a generalized country polygon; missing containment remains
absent rather than being assigned to an invented nearest country.

Comparisons show civil clocks and shortest spherical-arc distance using a mean
Earth radius of 6,371.0088 km. They do not represent flights, network connections,
validator locations or artifact movement. Explicit JSON exports record the UTC
instant, mode, orientation, selection, comparison, layers and geography digest.
The UTC field and controls can reproduce the recorded view. No private workspace
state is included, and no map account or external tile service is required.

Reproduction and checks

```sh
python3 scripts/build_map_cartography.py
node --test tests/test_mfenx_map.mjs
python3 tests/browser_mfenx_map.py --root public --output /tmp/mfenx-map-evidence
python3 tests/browser_labs_workspace.py --root public
python3 tests/browser_site_design.py --root public
```

The source check verifies every pinned local data and distribution digest.
Browser acquisition bounds the detailed geometry to 4 MB, display geometry to
2 MB and source metadata to 64 kB before complete allocation. Hash mismatches
leave the geographic layer unavailable while city/time inspection remains usable.
`--rebuild` additionally downloads the pinned upstream GeoJSON, authenticates
its recorded digest, and reproduces both local geometry levels. Normal CI does
not fetch upstream map data. The D3 distributions and their licenses are vendored.

Tests cover spherical orientation and closed rings, geographic containment,
source hashes, equinoxes and solstices, antipodal solar geometry, sunrise/sunset
crossings, polar night, dateline distances, fixed UTC instants including 2090,
keyboard/drag selection, projection switching, exports, local network handling,
320–1,440 CSS pixel layouts, unavailable-data behavior and WebGL context loss
and restoration. CI exercises WebGL through SwiftShader; this is not a
performance measurement of a particular physical GPU. Browser evidence
retains CPU wall time spent in the draw function and environment information.
WebGL samples measure command submission, not GPU completion; startup texture
work is retained in the samples. They do not establish completed-frame timing,
performance on unmeasured devices or future scientific novelty.
