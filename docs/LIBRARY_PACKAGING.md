# Library Packaging Notes

## What changed

- `processTracking()` is the primary public API.
- `npm run build:library:package` creates a reusable package in `release/npm/library-package`.
- The package exports both `require()` and `import` entry points.
- Native `.node` binaries are copied into the package so runtime-relative loading still works.
- `SHA256SUMS.txt` is generated for tamper verification.

## Security posture

This repository can be hardened for distribution, but a client-side package cannot guarantee secrecy.

What is in place:

- minified runtime and bridge files
- no source maps in the packaged library
- reduced public surface through `exports`
- externalized secrets rather than embedding them in bundles
- package integrity manifest

What still requires an external control plane if you need stronger protection:

- license checks backed by a server
- short-lived tokens instead of static secrets
- Windows code signing
- release pipeline key rotation
- telemetry and revocation for abused builds

## Recommended verification

1. Run `npm run build:library:package`
2. Inspect `release/npm/library-package/package.json`
3. Run `npm pack ./release/npm/library-package`
4. Verify `SHA256SUMS.txt` after packing/unpacking
