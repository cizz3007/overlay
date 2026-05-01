# Unsigned Windows Release Guide

## Why this exists

If you want to preserve anonymity, do not use a publicly trusted Windows code-signing certificate.

That means Windows may warn users that:

- the publisher is unknown
- the app is not commonly downloaded

This is normal for unsigned distribution.

## What to keep enabled

- signed `INTEGRITY.json`
- bundled `INTEGRITY.pub.pem`
- bundled `LICENSE.pub.pem`
- server-issued short-lived license tokens when possible

## What to tell users

Recommended release note text:

```text
This build is intentionally unsigned to avoid tying the distribution to a public publisher identity.
The package still includes internal integrity verification and signed license verification.
Windows may show a SmartScreen warning on first run.
```

## SmartScreen instructions for users

Recommended user-facing steps:

1. Download the release from the official GitHub Releases page
2. Verify you downloaded the expected version
3. Run the installer or portable executable
4. If Windows shows a warning, click `More info`
5. Click `Run anyway` only if the file came from the official release page

## Operational advice

- publish only from the official GitHub Releases page
- keep version numbers and release notes clean and consistent
- do not mirror binaries to random file hosts unless you also control the verification story
- keep integrity-signing keys and license-signing keys separate
