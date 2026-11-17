Customer authority enrollment

The enrolled admission path authenticates release and policy authority against an
operator-provisioned owner root. No qualification key is a default production
root. The bootstrap public key, its SHA-256 pin, tenant and deployment identifiers
must come from protected operator configuration, independently of model packages.
Known retired qualification keys are explicitly rejected for production roles.

Enrollment certificate

An enrollment binds the tenant, deployment, policy scope, distinct release and
policy public keys, approved contract, runtime identity/configuration, minimum
release sequence, minimum policy epoch and approved execution programs. The owner
root signs the complete canonical body. Active enrollment also requires separate
release-key and policy-key possession signatures over role-specific transcripts.
The root signature alone can revoke enrollment without cooperation from a revoked
role holder. Only canonical P-256 SubjectPublicKeyInfo keys are accepted.

The certificate is bound to a fresh, random 256-bit registry challenge, valid for
five minutes and consumed in the same durable transaction that installs enrollment.
Sequence numbers advance exactly once; release and policy floors cannot regress.
Enrollment validity is capped at 90 days. Renewal requires a new challenge and
owner approval. This does not depend on a demonstration key or receipt becoming a
customer trust root.

Operator procedure

Provision the owner root and two role keys through the organization's approved
key-management system. The owner signing key should be isolated from release and
policy publishers. Gate accepts public keys and externally produced ECDSA-SHA256
signatures; it does not need the owner private key in the runtime or model package.

Generate the canonical enrollment body and the three binary signing transcripts
from the independently pinned deployment policy. The prepare operation creates
its own five-minute challenge; complete signing and application within that window.
The output directory must not already exist.

```sh
mfenx-gate enrollment-prepare \
  --state-directory /protected/customer-enrollment \
  --root-public-key /protected/owner-public.der \
  --expected-root-sha256 "$APPROVED_OWNER_SHA256" \
  --tenant "$TENANT" --deployment "$DEPLOYMENT" \
  --policy /protected/deployment-policy.json \
  --expected-policy-sha256 "$APPROVED_POLICY_SHA256" \
  --release-public-key /protected/release-public.der \
  --policy-public-key /protected/policy-public.der \
  --output-directory enrollment-request
```

Review `body.json` through the release authority. Sign `owner-transcript.bin`,
`release-transcript.bin` and `policy-transcript.bin` with the respective external
ECDSA-SHA256 signers, retaining their DER signatures as `owner.sig`, `release.sig`
and `policy.sig`. The command does not acquire signing keys or authorize serving.
A deployment deliberately excluding execution proofs must explicitly add
`--allow-without-proof`; this decision remains visible in the signed body.

```sh
mfenx-gate assemble-enrollment --body enrollment-request/body.json \
  --owner-signature owner.sig --release-signature release.sig \
  --policy-signature policy.sig --output enrollment.json
mfenx-gate enrollment-apply enrollment.json \
  --state-directory /protected/customer-enrollment \
  --root-public-key /protected/owner-public.der \
  --expected-root-sha256 "$APPROVED_OWNER_SHA256" \
  --tenant "$TENANT" --deployment "$DEPLOYMENT" \
  --release-public-key /protected/release-public.der \
  --policy-public-key /protected/policy-public.der
```

The owner transcript is `mfenx:customer-enrollment:v1`, NUL, then the canonical
body. Each role transcript is `mfenx:customer-enrollment:possession:v1`, NUL,
the ASCII role (`release` or `policy`), NUL, then the raw SHA-256 digest of the
body. The assembled envelope contains exactly `body`, `root_signature_base64`,
`release_signature_base64` and `policy_signature_base64`. Applications authenticate
all three signatures rather than trusting the assembly command's output.

The state directory must belong to the runtime operator and have mode 0700;
its database must be an owner-only regular file. Bootstrap identity cannot be
silently replaced when reopening existing state. SQLite uses immediate transactions
and full synchronization for challenge consumption and enrollment updates.

Policy publication and serving

A signed deployment policy contains schema `mfenx/customer-deployment-policy/v1`,
the exact `enrollment_sha256`, the existing policy object, and
`signature_base64`. Sign the canonical envelope excluding the signature, prefixed
by `mfenx:customer-deployment-policy:v1` and NUL. The enrolled policy key must
produce the signature. Generate and sign its exact transcript, then assemble and
authenticate the resulting envelope:

```sh
mfenx-gate enrollment-prepare-policy \
  --state-directory /protected/customer-enrollment \
  --root-public-key /protected/owner-public.der \
  --expected-root-sha256 "$APPROVED_OWNER_SHA256" \
  --tenant "$TENANT" --deployment "$DEPLOYMENT" \
  --policy /protected/deployment-policy.json \
  --expected-policy-sha256 "$APPROVED_POLICY_SHA256" \
  --output-directory policy-request
# External policy signer signs policy-request/policy-transcript.bin as policy.sig.
mfenx-gate assemble-policy --body policy-request/body.json \
  --signature policy.sig --output signed-policy.json
mfenx-gate enrollment-verify-policy signed-policy.json \
  --state-directory /protected/customer-enrollment \
  --root-public-key /protected/owner-public.der \
  --expected-root-sha256 "$APPROVED_OWNER_SHA256" \
  --tenant "$TENANT" --deployment "$DEPLOYMENT"
```

Preparation validates the policy's enrollment bindings before requesting a
signature. Assembly alone does not authenticate that signature or permit serving.
 An unchanged old policy cannot inherit authorization from
a renewed or rotated enrollment.

`open_enrolled_session` constructs authenticated admission and the enrolled serving
authority together. It verifies the signed policy, enforces its enrolled release,
contract, runtime and proof-program bindings, and uses the existing retained model
loader. `EnrolledPolicyAuthority` checks current enrollment before each callable
operation. Revocation, expiry, superseded enrollment or inaccessible protected state
denies further serving calls. Audit entries bind the serving session to the exact
enrollment identity. Already-running native operations are not retroactively undone.

The bounded CPU CLI also accepts `--customer-registry registry.json`; `--policy`
then selects the signed policy envelope, and its independent expected digest pins
that envelope. Registry configuration contains exactly `directory`, `root_public`,
`root_sha256`, `tenant` and `deployment`. Optional `--execution-proof` and
`--proof-verifier` must be supplied together; required evidence cannot be omitted.

This profile trusts the kernel, operator, verifier and loader. Protect authority
state and backups against unauthorized replacement; local SQLite alone does not
resist a privileged administrator restoring an old filesystem snapshot. The state
records a monotonic observed wall-clock floor and rejects detected rollback; it
is not an independent trusted clock. Hardware boot/key-broker enrollment remains
bound to the selected confidential profile's separate protected measurements.

Qualification fixtures use isolated test keys and do not install customer roots.
Production provisioning is the explicit authenticated operation above. License
entitlement keys remain separate from model release, policy and boot authorities.

Current proof-status enrollment

Gate 1.1.1 adds policy v3 and enrollment v2 for status-enforced proof admission.
The owner-signed enrollment binds the status publisher, profile, minimum sequence
and maximum age. Policy-role signatures cannot replace or weaken those owner
bounds. Existing enrollment v1 and policy v1/v2 remain unchanged and do not
acquire current-status enforcement. See [the status contract](qualification-status.md)
for installation, per-call checks, retirement, freshness and recovery assumptions.
