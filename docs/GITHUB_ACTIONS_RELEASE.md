# GitHub Actions Library Release Flow

## Trigger

- pull request to `main` for validation
- push to `main` for validation plus npm publishing
- manual `Library Release` run for validation

The workflow does not build Electron installers and does not publish GitHub Release assets.

## What the workflow does

1. checks out the full git history for commit analysis
2. installs Node and Rust on `windows-latest`
3. pins the Rust toolchain to `1.94.1` with `rustfmt` and `clippy`
4. runs `yarn install --frozen-lockfile`
5. lints commit messages with `commitlint`
6. runs project release/lint checks
7. runs the Rust correctness gate with `yarn rust:test` and `yarn rust:clippy`
8. builds the native `.node` modules
9. injects optional integrity and license public-key material from GitHub Secrets
10. builds `release/npm/library-package`
11. validates that only the core library package is publishable
12. packs the generated package with Yarn to verify package contents
13. uploads the generated package as a workflow artifact
14. verifies npm authentication with `npm whoami`
15. publishes to npm with `semantic-release` only on `main` push

## Required secrets

### For npm publishing

- `NPM_TOKEN`

Use an npm automation token with permission to publish `the-overlay`.
Add it in GitHub as `Settings > Secrets and variables > Actions > New repository secret` with the exact name `NPM_TOKEN`.

If `Verify npm authentication` fails, the token is missing, expired, or does not have publish permission for the npm package.

## Provenance

NPM provenance is disabled in this workflow because the source repository is private.
NPM currently rejects GitHub Actions provenance bundles from private source repositories.
If the repository is made public later, provenance can be re-enabled by adding `id-token: write` and setting `NPM_CONFIG_PROVENANCE=true`.

### For signed integrity manifests

- `STRATUM_INTEGRITY_PRIVATE_KEY_PEM`

If omitted, `INTEGRITY.json` is still generated but remains unsigned.

### For bundled license verification

- `STRATUM_LICENSE_PUBLIC_KEY_PEM`

If omitted, `LICENSE.pub.pem` is not bundled.

## Commit and release rules

Every commit must use a scoped conventional commit title:

```text
type(scope): subject
```

Release-producing scopes:

- `core`
- `runtime`
- `native`
- `package`
- `security`
- `deps`

Example and maintenance scopes do not create npm releases:

- `examples`
- `renderer`
- `docs`
- `ci`
- `tests`
- `release`

Use `feat(core): ...` for minor releases and `fix(runtime): ...` for patch releases.
Use `BREAKING CHANGE:` in the footer for major releases.

## Local verification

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

## Notes

- The root `package.json` is private to prevent accidental app/example publishing.
- The package manager is pinned to `yarn@1.22.22`; `package-lock.json` is intentionally not used.
- Use `yarn commit` or plain `git commit`; the Git hook routes interactive commits through Commitizen.
- `semantic-release` publishes from `release/npm/library-package`.
- `renderer/`, `dist/`, Windows `.exe`, `.blockmap`, and `win-unpacked` artifacts are rejected by `validate:library-package`.
- Criterion benchmarks are kept out of the GitHub-hosted release workflow because hosted runner
  timing is noisy; run `yarn rust:bench` or `yarn rust:bench:compare` on a stable local or dedicated
  performance machine.
