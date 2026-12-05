# Website operations

## Hosting

`https://mfenx.com/` is served by the MFENX publication service operated at
`mfenx.org`. The website is the `mfenx` project on that service. Each response
carries `X-MFENX-Release` (the active signed release) and `X-MFENX-Object` (the
SHA-256 digest of the returned file).

This GitHub repository mirrors the released source. It does not publish the
production site.

## Release path

1. Record the complete website change as a source revision of the `mfenx`
   project on mfenx.org.
2. Create a signed release from that revision's `public/` directory and
   authorize its deployment.
3. Confirm `https://mfenx.com/` reports the new release and run the external
   route and browser checks against it.
4. Open a pull request here containing the same tree. Require the
   `Validate production payload` check.
5. Merge to `main`. The `Verify mirror equals production bytes` job compares
   every file under `public/` with `https://mfenx.com/`; a failure means the
   mirror and production differ and must be reconciled before further changes.

Publish on mfenx.org first. A mirror commit that is ahead of production fails
the byte comparison by design.

No workflow in this repository may dispatch, push to, or check out Power House
or a private product repository.

## Rollback

Roll back production with a new signed deployment event on mfenx.org that
selects the earlier release. A revoked release cannot be reactivated. Then
revert the corresponding commit here through a pull request so the mirror
matches production again; do not force-push `main`.

## Standby copy

Each push to `main` also uploads `public/` to GitHub Pages without a custom
domain. The copy exists for continuity only. Its project URL serves the site
under a path prefix, so root-relative links resolve correctly only after the
domain is attached.

To serve from the standby during an extended outage of the primary host:

1. Confirm the latest `Refresh GitHub Pages standby copy` job succeeded for the
   intended commit.
2. Set `mfenx.com` as the custom domain in this repository's Pages settings.
3. Point the apex records at GitHub Pages and `www` at the Pages host, then
   wait for the certificate before enforcing HTTPS.
4. To return, restore the original DNS records and remove the custom domain.

Standby responses do not carry the release headers above, and services hosted
on mfenx.org are unavailable while the primary host is down.

## Domain controls

- Canonical host: `mfenx.com`, resolving to the primary host.
- `www.mfenx.com` redirects to the canonical apex domain.
- TLS certificates for both names are issued and renewed on the primary host.
- Keep the domain verified in the owning GitHub account with its DNS TXT
  challenge record present, so that no other account can attach it to Pages.
- Avoid wildcard DNS records for the domain.

## Required repository controls

- Require pull requests and the validation check for `main`.
- Require signed commits, linear history, and resolved review conversations.
- Block branch deletion and force pushes.
- Limit the `github-pages` environment to `main`.
- Keep the default workflow token read-only; grant `pages: write` and
  `id-token: write` only to the standby job.
- Require third-party Actions to be pinned to full commit SHAs.
- Enable secret-scanning push protection and private vulnerability reporting.
