# Release Checklist

## Before tagging

- confirm `STRATUM_INTEGRITY_PRIVATE_KEY_PEM` exists in GitHub Actions secrets
- confirm `STRATUM_LICENSE_PUBLIC_KEY_PEM` exists in GitHub Actions secrets
- confirm the release version is updated where needed
- confirm local changes are committed

## Create release

```powershell
git tag vX.Y.Z
git push origin vX.Y.Z
```

## Test on main before tagging

```powershell
git push origin main
```

Then confirm the `Release Build` workflow finishes successfully before creating the tag.

## After workflow starts

- open GitHub Actions
- open `Release Build`
- confirm the workflow reaches:
  - native build
  - protected npm package build
  - Windows artifact build
  - artifact upload

## Before publishing to users

- inspect uploaded workflow artifacts
- confirm GitHub Release contains expected `.exe`, `.blockmap`, and `.tgz` files
- paste and edit `docs/RELEASE_NOTES_TEMPLATE.md`
- include the unsigned Windows warning in the release notes

## User-facing reminders

- tell users to download only from the official GitHub Releases page
- tell users SmartScreen warnings are expected for unsigned builds
- do not claim the app is code-signed
