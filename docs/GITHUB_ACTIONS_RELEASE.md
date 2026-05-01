# GitHub Actions Release Flow

## Trigger

- push to `main` for a build verification run with uploaded artifacts
- push a tag like `v0.1.0`
- or run `Release Build` manually from GitHub Actions

## What the workflow does

1. installs Node and Rust on `windows-latest`
2. runs `npm ci`
3. builds the native `.node` modules
4. injects integrity and license keys from GitHub Secrets
5. builds the protected npm packages
6. packs the npm packages into `.tgz`
7. builds Windows installer and portable artifacts
8. uploads artifacts to the workflow run
9. publishes tagged builds to GitHub Releases

Important:

- `electron-builder` publish is forced to `never`
- GitHub Release upload is handled only by the workflow step using `softprops/action-gh-release`

## Trigger behavior

- `main` push:
  - builds artifacts
  - uploads workflow artifacts
  - does not publish a GitHub Release
- `v*` tag push:
  - builds artifacts
  - uploads workflow artifacts
  - publishes GitHub Release assets
- manual run:
  - builds artifacts
  - uploads workflow artifacts
  - does not publish a GitHub Release unless the ref is a tag

## Actions runtime

- the workflow opts into Node 24 for JavaScript-based GitHub Actions
- action versions are pinned to Node 24 capable majors:
- `actions/checkout@v6`
- `actions/setup-node@v6`
- `actions/upload-artifact@v6`

## Required secrets

### For signed integrity manifests

- `STRATUM_INTEGRITY_PRIVATE_KEY_PEM`

This should contain the PEM text of `integrity-private.pem`.

### For bundled license verification

- `STRATUM_LICENSE_PUBLIC_KEY_PEM`

This should contain the PEM text of `license-public.pem`.

### For anonymous unsigned distribution

No Windows code-signing secret is required.

This is the current recommended path if you want to avoid tying the release pipeline to a public code-signing identity.

### Optional Windows code signing

Use one of these approaches:

- `CSC_LINK` and `CSC_KEY_PASSWORD`
- or `CSC_NAME`

Optional:

- `WIN_PUBLISHER_NAME`

## Notes

- If code signing secrets are missing, the Windows build still runs unsigned. This is expected for anonymous distribution.
- If `STRATUM_INTEGRITY_PRIVATE_KEY_PEM` is missing, package integrity manifests are still generated but remain unsigned.
- If `STRATUM_LICENSE_PUBLIC_KEY_PEM` is missing, `LICENSE.pub.pem` is not bundled.
- The workflow uploads both the Windows app artifacts and the packaged npm outputs.

## Recommended anonymous setup

Add these two secrets first:

- `STRATUM_INTEGRITY_PRIVATE_KEY_PEM`
- `STRATUM_LICENSE_PUBLIC_KEY_PEM`

Do not add these unless you later decide to abandon anonymity for Windows trust signaling:

- `CSC_LINK`
- `CSC_KEY_PASSWORD`
- `WIN_PUBLISHER_NAME`

## Recommended companion docs

- `docs/UNSIGNED_WINDOWS_RELEASE.md`
- `docs/RELEASE_NOTES_TEMPLATE.md`
- `docs/RELEASE_CHECKLIST.md`
