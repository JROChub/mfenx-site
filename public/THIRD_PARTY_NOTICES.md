# Third-Party Notices

MFENX's proprietary rights do not replace or restrict the licenses granted by
the third-party projects listed below.

## Three.js

Deployed components: `vendor/three.core.min.js`, `vendor/three.module.min.js`,
and Three.js code bundled under `tessaryn/assets/`.

Source: <https://github.com/mrdoob/three.js>

License: MIT. The complete license text is published at
[`vendor/three.LICENSE.txt`](vendor/three.LICENSE.txt).

## Lucide

Deployed components: icon modules under `vendor/lucide/` and Lucide code
bundled under `tessaryn/assets/`.

Source: <https://github.com/lucide-icons/lucide>

License: ISC, with specified Feather-derived icons under MIT. The complete
license and derivation notice is published at
[`vendor/lucide/LICENSE`](vendor/lucide/LICENSE).

## ONNX Runtime Web 1.27.0

Deployed components: the ONNX Runtime Web loader and WASM runtime under
`ckodmk/vendor/ort/`.

Source: <https://github.com/microsoft/onnxruntime/tree/v1.27.0/js/web>

License: MIT. The complete license text is published at
[`ckodmk/vendor/ort/LICENSE`](ckodmk/vendor/ort/LICENSE).

D3 geographic rendering

`vendor/d3/d3-geo.min.js` (3.1.1) and `vendor/d3/d3-array.min.js` (3.2.4)
are redistributed with their license texts in the same directory. D3 uses
the ISC license; the bundled GeographicLib MIT notice is also retained in
`d3-geo.LICENSE`. Source:
https://github.com/d3/d3-geo and https://github.com/d3/d3-array. Exact local
digests and package sources are recorded in `labs/map/sources.json`.

MFENX Geographic Context cartography

Country geometry is derived from Natural Earth’s public-domain 1:50m Admin 0
dataset. The source revision, upstream digest, selected display properties,
coordinate rounding and display simplification are recorded in
`labs/map/sources.json`. Terms: https://www.naturalearthdata.com/about/terms-of-use/.
The detailed geometry is retained separately from the display approximation.
