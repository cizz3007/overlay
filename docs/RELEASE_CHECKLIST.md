# Release Checklist

## Before merging

- confirm commits use `type(scope): subject`
- create commits with `yarn commit` or plain `git commit`, which opens Commitizen through the hook
- use a release-producing scope only for public library changes
- keep renderer/demo-only work under `examples` or `renderer`
- confirm local changes are committed

## Required GitHub secrets

- `NPM_TOKEN`

Optional:

- `STRATUM_INTEGRITY_PRIVATE_KEY_PEM`
- `STRATUM_LICENSE_PUBLIC_KEY_PEM`

## Validate locally

```powershell
yarn install --frozen-lockfile
yarn lint
yarn build:native
yarn test
yarn rust:clippy
yarn test:generated
Push-Location release\npm\library-package
yarn pack --filename the-overlay-check.tgz
Remove-Item -LiteralPath the-overlay-check.tgz
Pop-Location
```

If the change touches native dependencies, security posture, or `unsafe` boundaries, also run:

```powershell
yarn rust:security
```

## Publish

Merge or push a valid release-producing commit to `main`.

The `Library Release` workflow publishes to npm through `semantic-release` only after commitlint,
project lint, Rust correctness/clippy checks, native build, package validation, and pack dry-run
checks pass.

## After publishing

- confirm the npm package version is available on npm
- inspect the published package files
- confirm renderer/example artifacts are not included
