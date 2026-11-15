MFENX Labs browser profiles

`/labs/` is a local verification workspace. Rootprint v1 and PHA v1 checks reuse
the canonical identity construction used by the retained browser instruments.
The extraction into `public/labs/protocols.mjs` does not create a new Power House
identity protocol. The golden four-branch fixture still replays to
`sha256:a3390eead1a21bbdd06259cd48c1ab09d7fce3595095115c06cfa51f1f91bccb`.

Each finding independently records its evidence layer, requirement, execution
state, verdict, binding and source authority. A profile is rejected when a
required completed check fails; it is incomplete when a required operation has
not completed successfully. Optional findings remain visible and cannot satisfy
a missing required operation. Neither selection nor producer-supplied labels
control the outcome.

Supported operations

| Input/profile | Browser operation | Explicitly outside the result |
| --- | --- | --- |
| Rootprint v1 | PHA fingerprints, branch identifiers, ancestry and deterministic replay | Publisher authorization, release policy and real-world truth |
| PHA v1 | Canonical core fingerprint | External proof verification and inferred ancestry |
| Observatory sidecar v1 | SLBIT packet/transcript digests and Rootprint binding | Independent truth of explanatory statements |
| SFCS public fractal v1-draft | Public graph, integer trace and synthesis identities | RISC Zero receipt verification |
| Sextillion / Hyperscale demonstrations | 70 / 4,096 public recurrence equations and final evaluation | Canonical native Fiat–Shamir proof transcript |
| PHSPv1 published fixture | Exact release size and SHA-256 | Parsing and algebraic proof replay |
| PHSMv1 + PHCPv1 published fixtures | Both exact release sizes and SHA-256 digests | Workload-commitment and algebraic replay |

Requiring a native execution receipt in this browser leaves the profile
incomplete. Protocol-specific native verification remains a separate operation.
A receipt, report or screenshot cannot import a current success state.

Input and execution controls

JSON acquisition is restricted to 2 MiB, depth 64 and 50,000 values. Duplicate
object keys, malformed UTF-8, unsafe integers and non-integer numbers are
rejected by this browser profile. These acquisition restrictions do not change
generic PHA canonicalization. The graph profile allows at most 256 branches.
There are at most four files, 20 MiB per file and 40 MiB in total. Verification
runs in a dedicated module worker with a 15-second deadline. Cancellation or
changes to input, policy or public SFCS inputs terminate the worker and
invalidate the prior outcome. Worker messages also require the current request
identifier and input revision.

The Rootprint map and inspector require no WebGL. The list view provides
keyboard-accessible object selection. MFENX Map loads only on request at
`/labs/map/`; it receives no artifact content or identity from the workspace.
Its geographic selection, local clocks and calculated solar context are
independent of artifact verification. The previous scene and instrument shell
have been removed. The former URL redirects to the current map and does not
expose another Labs interface. See [MFENX_MAP.md](MFENX_MAP.md) for map geometry,
rendering, calculations and source identities.

Reproduction and source identity

Reports include exact input digests and lengths, verifier source identity,
selected profile and requirements, individual findings, incomplete scopes and
public SFCS input values. Downloading is explicit. Rerun packages additionally
embed inputs up to 128 KiB each; larger inputs are represented by digest and
length and require reselection. Package import validates embedded input
commitments and requires a fresh run. Instrument links include only the selected
mode; they omit artifact names, claims, digests and contents. No browser storage
is used to retain artifacts between visits. Supplied text and URL strings use the existing observation normalization; the
normalized value is shown with its digest. URLs are not fetched.

`public/labs/build.mjs` identifies an ordered, length-delimited source closure.
It excludes its own generated file and identifies the verifier implementation,
not a signed publisher release or an attestation of the browser process.
After editing a verifier module, regenerate and check it:

```sh
python3 scripts/build_labs_verifier.py
python3 scripts/build_labs_verifier.py --check
node --test tests/test_power_house_canonical.mjs tests/test_labs_workspace.mjs
python3 tests/browser_labs_workspace.py --root public --output /tmp/labs-evidence
python3 tests/browser_research_interfaces.py --root public
python3 tests/browser_site_design.py --root public
```

The browser test records the platform, sample durations and p95 synchronous
selection-to-inspector update time for the published four-branch fixture. It
also exercises real verification with WebGL disabled, semantic/core mutations,
consistent reconstruction, cancellation, stale worker messages, report and
package import, all instrument profiles, keyboard selection, 320–1,440 CSS
pixel widths and intercepted network requests. This is an automated functional
and layout test; it does not establish a five-person comprehension-study result
or performance on unmeasured devices.
