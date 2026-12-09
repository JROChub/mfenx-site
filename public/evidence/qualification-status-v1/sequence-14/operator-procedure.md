Signed qualification status

The authoritative feed is
`https://mfenx.com/.well-known/mfenx-qualification-status-v1.json`, with its
detached `.json.sig` signature. Versioned snapshots and reproduction material
are published under `/evidence/qualification-status-v1/sequence-14/`.
The signature authenticates the release authority's qualification statement.
It does not replace execution-proof verification or operator authorization.

The current operator procedure has its own detached signature over
`MFENX-OPERATOR-PROCEDURE-V1` followed by LF and the exact Markdown bytes,
using the same independently pinned publisher key.

The status signature covers these exact bytes:

```text
MFENX-QUALIFICATION-STATUS-V1 followed by LF, then the complete status.json bytes
```

The established Ed25519 publisher SPKI SHA-256 is
`c11c70a4a29721aec1df7322a5dfae328ff4a60ebed110570cbd27279bca12a2`.
Obtain that pin independently of a model package. Neither an imported status
file nor its accompanying public key may choose its own trust authority.
Published sequence snapshots are immutable. A changed statement requires a
larger sequence. Operator state rejects rollback and same-sequence conflicts.

Evidence and decisions

The manifest identifies the accepted native executable, guest image/program
pairs, backend circuits, verifier-parameter digests and default Groth16 key
identity. RISC Zero parameter identities are tagged SHA-256 digests under its
specified encoding; they are not raw-file checksums. Raw source checksums are
listed separately. `scripts/qualification_backend_identity.py` recomputes the
default key identity and checks it against the upstream Groth16 parameter
identity without compiling Rust.

The approved executable is selected by its SHA-256, not the ambient `julian`
command or its displayed version. The registry Power House 0.4.1 proof backend
predates this migration. Its version string alone cannot distinguish it from
the patched, revision-pinned native distribution. The approved binary uses
RISC Zero 3.1.0 and circuits 4.1.0. Earlier receipts must be regenerated.
An earlier PHA core can retain a valid identity while its proof attachment is
rejected. Generic PHA verification therefore does not imply proof acceptance.

Top-level composite and succinct receipts are qualified for the listed
programs. The replacement Groth16 parameter and key identities are disclosed;
top-level Groth16 model admission remains unqualified until it has its own
retained positive and negative qualification. A development-mode receipt is
never an authorization substitute.

Gate 1.3.1 reports separate outcomes:

| Operation | Established result | Not established |
| --- | --- | --- |
| Receipt v1 verification | Signature, artifact and selected contract bindings | Replay or serving authorization |
| `qualification-status` | Signed status and approved native installation | Verification of any supplied model proof |
| `verify-execution` without qualification arguments | The independently pinned execution relation | Current qualification status or serving authorization |
| `verify-execution` with qualification arguments | The relation and its current approved profile | Serving authorization |
| Policy v3 retained-model admission | Release, policy, current profile and exact loaded bytes | Hostile-kernel protection or general model safety |

The verifier does not infer the backend's security version from unauthenticated
receipt metadata. It executes the independently pinned native verifier against
its current circuits and then applies the selected status policy. The status
report includes the manifest digest and sequence. Unperformed checks remain
unperformed.

Operator installation and reproduction

The qualification kit contains the signed status, pinned SDK wheel and
dependency lock, fresh current receipts, a genuine retired receipt, and
coherent fake/corrupted receipts whose core and transport hashes remain valid.
It obtains the approved CPU executable from the manifest's distribution URL,
or accepts an already retained executable only when its digest matches.
No GPU or proving service is required for verification.

Authenticate the signed kit archive checksum before extraction. Authenticate
its signed internal checksum inventory before executing its installer. Both
inventories use the existing
`MFENX-SFCS-RELEASE-CHECKSUMS-V1` plus LF transcript. The installer repeats
authentication, retains verified input snapshots, installs hash-locked wheels
offline, audits the actual native executable and exercises positive and
negative verification. It refuses a pre-existing installation destination.

Fetch and authenticate the archive in a new protected working directory. These
commands assume OpenSSL with Ed25519 support, curl, GNU coreutils and CPython
3.13. The expected publisher pin must first be confirmed through an independent
trusted channel. A failed command stops the sequence.

```bash
set -euo pipefail
umask 077
mkdir qualification-download
cd qualification-download
base=https://mfenx.com/gate/downloads/qualification/sequence-14
for file in qualification-kit-v1-sequence-14.tar.gz SHA256SUMS SHA256SUMS.sig publisher.pem; do
  curl --fail --location --proto '=https' --proto-redir '=https' "$base/$file" --output "$file"
done
test "$(openssl pkey -pubin -in publisher.pem -outform DER | sha256sum | cut -d' ' -f1)" = c11c70a4a29721aec1df7322a5dfae328ff4a60ebed110570cbd27279bca12a2
{ printf 'MFENX-SFCS-RELEASE-CHECKSUMS-V1\n'; cat SHA256SUMS; } > checksum-message
openssl pkeyutl -verify -pubin -inkey publisher.pem -rawin -in checksum-message -sigfile SHA256SUMS.sig
sha256sum --check SHA256SUMS
mkdir kit
python3.13 -c 'import tarfile; t=tarfile.open("qualification-kit-v1-sequence-14.tar.gz"); t.extractall("kit", filter="data")'
cd kit
{ printf 'MFENX-SFCS-RELEASE-CHECKSUMS-V1\n'; cat SHA256SUMS; } > checksum-message
openssl pkeyutl -verify -pubin -inkey ../publisher.pem -rawin -in checksum-message -sigfile SHA256SUMS.sig
sha256sum --check SHA256SUMS
```

On the qualified Linux x86_64, glibc 2.39-or-newer, CPython 3.13 platform:

```bash
python3.13 install.py \
  --expected-publisher-sha256 sha256:c11c70a4a29721aec1df7322a5dfae328ff4a60ebed110570cbd27279bca12a2 \
  --minimum-sequence 14 \
  --output /protected/new-versioned-qualification-installation \
  --state-directory /protected/persistent-qualification-state
```

The operator protects every ancestor of the installation and state paths.
State directories must be owner-only; symbolic links and writable ancestors
are rejected. Existing state must not be deleted to bypass a minimum sequence.
For recovery, restore the protected state and independently approved floors;
do not substitute an empty database for rollback-resistant recovery.

`reproduction.json` records observed verification effects. Running this kit on
the developer's machine is project conformance. Running it elsewhere does not
automatically establish institutional independence, useful workload scale,
deployment authorization, or a security review.

Quantized CPU qualification

The current INT8 admission profile is `onnx-int8-precise-evaluation/v2`, using
runtime `onnx-cpu-quantized-owned-bytes/v3`. It explicitly sets ONNX Runtime
`session.x64quantprecision=1` with extended graph optimization and one
intra/inter-operation thread. Its configuration digest differs from runtime v1.
The owner must approve that new identity; old approvals are not reinterpreted.
The precision-preserving weight transformation is registered at optimization
level 2. Setting the precision flag while disabling that transformation leaves
the older CPU discrepancy unchanged; the two settings form one approved profile.

Cross-CPU qualification found 15 changed decisions among 1,797 rows under the
older U8S8 runtime on AMD EPYC 7763. ONNX Runtime documents intermediate
saturation on x86 without VNNI and its
[precision-mode option](https://github.com/microsoft/onnxruntime/blob/main/include/onnxruntime/core/session/onnxruntime_session_options_config_keys.h).
Sequence 4 retires the old status profiles and serving combinations. Existing
proofs still establish their mathematical evaluation relation; they do not
establish equivalence to a different serving kernel. The new profile reuses
the unchanged committed model, guest and proof bytes while explicitly selecting
the precision-preserving runtime configuration. Qualification compares every
row through the admitted serving session against the committed decisions.

Policy v3 additionally requires a matching accepted deployment combination in
the authenticated manifest: exact SDK version, runtime profile, runtime version,
proof profile and policy schema. Retiring that combination denies later calls,
independently of whether the mathematical proof remains valid. Policy v1/v2
and the old quantized profile retain their historical interfaces, but cannot
satisfy the current policy-v3 quantized runtime requirement.

Customer-controlled admission

Policy `mfenx/admission-policy/v3` requires the existing execution requirement
and an additional independently pinned qualification policy:

```json
{
  "schema": "mfenx/qualification-policy/v1",
  "publisher_sha256": "sha256:c11c70a4a29721aec1df7322a5dfae328ff4a60ebed110570cbd27279bca12a2",
  "minimum_sequence": 4,
  "maximum_status_age_seconds": 604800,
  "profile": "onnx-fp32-evaluation/v1"
}
```

The complete deployment policy remains separately signed and bound to its
release, model, contract, native runtime, configuration, tenant and lease.
Customer enrollment v2 binds the qualification publisher, profile, sequence
floor and maximum age under the customer's P-256 owner root. A policy-role key
cannot substitute a status publisher, weaken the owner's freshness bound, lower
its status floor or remove required qualification. Enrollment v1 and policy
v1/v2 retain their historical interfaces; they do not acquire this guarantee.

The authority configuration contains only protected file locations:

```json
{
  "manifest": "/protected/qualification/status.json",
  "signature": "/protected/qualification/status.sig",
  "public_key": "/protected/qualification/publisher.pem",
  "state": "/protected/qualification/state/status.sqlite"
}
```

Supply this configuration to `run-onnx --qualification-authority`, or pass the
corresponding `QualificationAuthority` object to `admit_model`. The worker
authenticates it before parsing/loading the model. Serving checks it before
every operation and records the manifest identity in the activation audit.
Installing a retirement or advancing the shared status floor denies later
calls and requires readmission. Already executing native operations may finish.

Freshness, interruption and recovery

The published snapshot expires seven days after issuance. The owner can require
a shorter maximum age. These are bounds on the age of available signed policy,
not evidence that no newer retirement exists. This offline implementation does
not poll a network authority. The operator must authenticate and install status
updates, preserve floors across recovery, and renew signed status before its
accepted age/expiration. Publication alone does not immediately revoke a
disconnected controller. A required expired, missing or superseded status denies
admission and subsequent serving calls.

The customer deployment policy and session retain their existing five-minute
maximum authorization window. That lease does not turn a week-old global
status snapshot into an observation of global revocation within five minutes.
Current authorization depends on both contracts. Kernel, process, dynamic
libraries, protected storage and clock remain trusted in this software profile.
Whole-state rollback by a malicious administrator requires an additional,
separately qualified hardware or external monotonic authority.

Qualified combinations and remaining work

The signed manifest is the source of the supported-combination table. Current
status-enforced serving is qualified by project tests for the declared CPU
FP32 and INT8 profiles. The retained Azure CPU/GPU reference runs preserve
their exact rc4/rc5 images and authorities. They do not automatically qualify
the new policy, a private commercial model, concurrent sustained serving or
new software in those measured images. Checkpoint inventory remains distinct
from sharded-model loading. Unqualified combinations fail rather than inherit
a result from a different profile.

The work is organized by these exit conditions:

1. Authoritative status: install the approved build, authenticate its parameter
   identities, accept current evidence and reject retired evidence reproducibly.
2. Composed deployment contract: trace each serving decision through independently
   approved model, evaluation, policy, runtime, status and retained-object identities.
3. Customer commissioning: an owner controls role enrollment, rotation, revocation,
   floors and recovery; disallowed policy-role changes are rejected at serving.
4. Private-workload qualification: exercise a useful previously undisclosed model
   under a selected threat model, including model scale and actual protected loading.
5. Complete artifact and serving coverage: qualify all consumed assets, transformations,
   lazy reads, accelerator transfers and concurrent session lifecycle under that profile.
6. Operating bounds: retain useful-work denominators, proving/verification and serving
   costs, competent baselines, resource limits, outage behavior and recovery effects.
7. Operator reproduction: execute the published deployment procedure with owner-controlled
   authorities, attempt substitution and rollback, and retain the observed enforcement,
   performance and recovery results.

The signed status and reproduction kit establish the first condition and expose
the implemented parts of the second and third. The remaining conditions are
not marked complete by a successful installation or project-authored test.

Status sequence 6 preserves the accepted proof and runtime identities while combining the external-ONNX distribution qualification with its CPU runtime entry. Sequence 5 listed two entries with the same deployment selector; SDK 1.2.0 correctly denied that ambiguous selection. Operators must install sequence 6 or later before activating this profile. Existing packages remain byte-identical; refresh their bundled status from the authenticated current feed and retain monotonic state.

Status client compatibility

Sequence 8 marks Gate 1.1.4 and 1.2.0 combinations as historical references.
Those clients reject the newer status metadata. Upgrade the software to Gate
1.3.1 before installing the current status into protected monotonic state.
Receipt v1 verification and the bytes of retained packages and snapshots are
unchanged. Runtime 0.6.0 embeds snapshot 7; refresh to the current signed
snapshot before activation. Delivery and qualification counters are separate.

Status renewal

Sequence 9 renews sequence 8 with a new validity interval. Accepted profiles,
verifier identities, deployment combinations and component identities are
unchanged. Sequence 8 expired at 2026-11-25T03:56:17Z. No signed status was
current between that expiry and the issuance of sequence 9; controllers that
require current status denied operations during that interval.

Gate 1.4.0

Sequence 10 adds Gate 1.4.0 as the current SDK and the deployment combinations
qualified with it. Gate 1.4.0 adds Release Receipt v2 with hybrid and ML-DSA-87
signatures and an optional OpenSSL FIPS provider backend; Receipt v1 is
unchanged. Accepted proof profiles and verifier identities are unchanged.
Organization runtime 0.6.0 continues to ship Gate 1.3.1, which remains
qualified and accepts this status. Sequence 9 remained current until its
replacement.

Gate 1.5.0 and the ML-DSA-87 publisher key

Sequence 11 adds Gate 1.5.0 as the current SDK and the deployment
combinations qualified with it. The status is signed twice over the same
bytes: `status.sig` with the Ed25519 publisher key (pin
`sha256:c11c70a4a29721aec1df7322a5dfae328ff4a60ebed110570cbd27279bca12a2`), which every Gate release
verifies, and `status.ml-dsa-87.sig` with a new ML-DSA-87 publisher key
(pin `sha256:a300cdc80d92b3912418a92bbbbaff833fe351b92b31ef06e4f5d9423ae44694`,
`publisher-ml-dsa-87.pem`, context `mfenx:qualification-status:v1`). Gate 1.5.0
selects the profile from the pinned key, so an operator moving to the
post-quantum key replaces both the configured key file and the pin and
points `signature` at `status.ml-dsa-87.sig`. A signature never verifies
under a key of the other profile.

Status renewal (sequence 12)

Sequence 12 renews sequence 11 with a new validity interval, issued
before sequence 11 expired at 2026-12-13T00:15:56Z. Accepted profiles,
verifier identities, deployment combinations, component identities and
both publisher keys are unchanged; the status is again signed with the
Ed25519 and the ML-DSA-87 publisher keys over the same bytes.

Status renewal (sequence 13)

Sequence 13 renews sequence 12 with a new validity interval, issued
before sequence 12 expired at 2026-12-13T06:01:19Z. Accepted profiles,
verifier identities, deployment combinations, component identities and
both publisher keys are unchanged; the status is again signed with the
Ed25519 and the ML-DSA-87 publisher keys over the same bytes.

Status renewal (sequence 14)

Sequence 14 renews sequence 13 with a new validity interval, issued
before sequence 13 expired at 2026-12-15T22:32:38Z. Accepted profiles,
verifier identities, deployment combinations, component identities and
both publisher keys are unchanged; the status is again signed with the
Ed25519 and the ML-DSA-87 publisher keys over the same bytes.
