# Release Notes Template

## Summary

- Version: `vX.Y.Z`
- Platform: Windows
- Distribution: unsigned

## Downloads

- Installer: `Stratum RS Overlay Demo App-X.Y.Z-x64.exe`
- Portable: `Stratum RS Overlay Demo App-X.Y.Z-x64.exe` or the matching portable artifact name from the workflow

Download only from this GitHub Releases page.

## Important Notice

This release is intentionally unsigned to avoid tying distribution to a public publisher identity.
Windows may show a SmartScreen or unknown publisher warning on first run.

The build still includes:

- internal integrity verification
- signed integrity manifest support
- signed license-token verification support

## First Run on Windows

1. Download the file from this official GitHub Releases page
2. Run the installer or portable executable
3. If Windows shows a warning, click `More info`
4. Click `Run anyway` only if the file came from this release page

## Changes

- change 1
- change 2
- change 3

## Known Notes

- unsigned builds may trigger Windows reputation warnings
- first launch may require manual confirmation through SmartScreen

## Verification

- release artifacts were produced by GitHub Actions
- package integrity metadata was generated during the release build
