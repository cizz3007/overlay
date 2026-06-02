# Library Packaging Notes

## What changed

- `processTracking()` is the primary public API.
- `yarn build:library:package` creates a reusable package in `release/npm/library-package`.
- The package exports both `require()` and `import` entry points.
- Native `.node` binaries are copied into the package so runtime-relative loading still works.
- `SHA256SUMS.txt` is generated for tamper verification.
- The repository root package is private. Only `release/npm/library-package` is publishable.
- The Electron renderer and Windows app build remain examples for local testing; they are not release artifacts.

## Release policy

NPM publishing is controlled by conventional commits and semantic-release.
The package manager is pinned to `yarn@1.22.22`; use `yarn install --frozen-lockfile` in CI and do not commit `package-lock.json`.

Release-producing scopes:

- `core`
- `runtime`
- `native`
- `package`
- `security`
- `deps`

Non-release scopes:

- `examples`
- `renderer`
- `docs`
- `ci`
- `tests`
- `release`

Examples:

```text
feat(core): add overlay startup option
fix(runtime): preserve preload resolution for packaged apps
build(package): adjust npm package contents
docs(release): update npm publishing notes
```

`docs`, `ci`, `tests`, `renderer`, and `examples` changes can pass CI without creating an npm release.

Commits are created through Commitizen:

```powershell
yarn commit
```

Plain `git commit` is also routed through the Commitizen prompt by the Husky hook.

## Security posture

This repository can be hardened for distribution, but a client-side package cannot guarantee secrecy.

What is in place:

- minified runtime and bridge files
- no source maps in the packaged library
- reduced public surface through `exports`
- externalized secrets rather than embedding them in bundles
- package integrity manifest
- optional signed integrity manifest support via `STRATUM_INTEGRITY_PRIVATE_KEY_PEM` or `STRATUM_INTEGRITY_PRIVATE_KEY_PATH`

## Signed integrity flow

1. Generate a keypair with `yarn security:generate-integrity-keypair`
2. Keep `release/keys/integrity-private.pem` out of distribution
3. Set `STRATUM_INTEGRITY_PRIVATE_KEY_PATH` to that private key in CI/CD
4. Run `yarn build:library:package` or `yarn build:main:runtime-package`
5. The package will include `INTEGRITY.json` plus `INTEGRITY.pub.pem`

Runtime behavior:

- If `INTEGRITY.pub.pem` is bundled, signature verification is required automatically
- You can also override the public key with `integrityPublicKey` or `STRATUM_INTEGRITY_PUBLIC_KEY_PEM`
- This raises tamper cost, but a fully client-side package is still patchable by a determined attacker

## Server-backed license flow

Recommended shape:

- your server returns `{ payload, signature }`
- `payload.expiresAt` should be short-lived
- `payload.licenseKey` can be forwarded into the native init path
- the package verifies the signature with `LICENSE.pub.pem` or `STRATUM_LICENSE_PUBLIC_KEY_PEM`

Build-time options:

- set `STRATUM_LICENSE_PUBLIC_KEY_PATH` to bundle `LICENSE.pub.pem` into the package

Runtime options:

- pass `license.endpoint` to fetch a signed token from your server
- or pass `license.token` to verify a pre-issued signed token locally
- set `license.required: true` if startup must fail without a valid license

## Windows code signing

This is optional.
If anonymity is more important than Windows publisher identity, keep releases unsigned and rely on integrity signatures plus license-token verification instead.

Recommended CI variables:

- `CSC_LINK`: path or base64/blob reference to a `.pfx` certificate
- `CSC_KEY_PASSWORD`: password for that `.pfx`
- `WIN_PUBLISHER_NAME`: optional comma-separated publisher names

Behavior for local/example Electron builds:

- `yarn build:win` uses `scripts/electron-builder-config.cjs`
- `electron-builder` is run with `--publish never`
- if signing material is present, Electron Builder signs Windows artifacts
- if signing material is absent, the build still succeeds but remains unsigned

The GitHub Actions release workflow no longer builds or publishes Windows application artifacts.

Practical note:

- keep `signAndEditExecutable` enabled only when signing material is actually present
- this avoids local build failures on machines that do not have the certificate

What still requires an external control plane if you need stronger protection:

- license checks backed by a server
- short-lived tokens instead of static secrets
- Windows code signing
- release pipeline key rotation
- telemetry and revocation for abused builds

## Unsigned release expectations

If you distribute without Windows code signing:

- Windows may show SmartScreen or unknown publisher warnings
- integrity verification still protects against simple repackaging and tampering
- users should be given clear download and first-run instructions

## Recommended verification

1. Run `yarn lint`
2. Run `yarn test`
3. Run `yarn rust:clippy`
4. Run `yarn test:generated`
5. Inspect `release/npm/library-package/package.json`
6. Run `yarn pack --filename the-overlay-check.tgz` from `release/npm/library-package`
7. Verify `SHA256SUMS.txt` after packing/unpacking

`yarn test:generated` rebuilds `release/npm/library-package`, validates package structure and
exports, and repeats the runtime/preload/native bridge/visibility/benchmark checks against both the
source files and the generated package surface.
