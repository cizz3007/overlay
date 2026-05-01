# Windows Code Signing Guide

This document is optional reference material.
If you are intentionally distributing anonymously, skip Windows code signing and use the unsigned release flow instead.

## What you need

- a real code-signing certificate from a CA
- the certificate exported as a `.pfx`
- the `.pfx` password

Do not use a self-signed certificate for production distribution.
It will not give you real trust on user machines.

## GitHub Secrets mapping

- `CSC_LINK`: base64 of the `.pfx` file
- `CSC_KEY_PASSWORD`: password used when exporting the `.pfx`
- `WIN_PUBLISHER_NAME`: optional publisher display name

## Convert `.pfx` to `CSC_LINK`

### Option 1: helper script in this repo

```powershell
node scripts/prepare-csc-link.mjs C:\path\to\codesign-cert.pfx
```

### Option 2: plain PowerShell

```powershell
[Convert]::ToBase64String([IO.File]::ReadAllBytes("C:\path\to\codesign-cert.pfx"))
```

Copy the full output into the GitHub Secret named `CSC_LINK`.

## Recommended GitHub setup

1. Open repository `Settings`
2. Open `Secrets and variables`
3. Open `Actions`
4. Add:
   - `CSC_LINK`
   - `CSC_KEY_PASSWORD`
   - `WIN_PUBLISHER_NAME` optional

## How to test locally

If you already have a `.pfx`, you can test the conversion only:

```powershell
node scripts/prepare-csc-link.mjs C:\path\to\codesign-cert.pfx > csc-link.txt
```

Then inspect the generated text file length:

```powershell
(Get-Content csc-link.txt -Raw).Length
```

It should be a long string, not a short path-like value.

This repository uses `scripts/electron-builder-config.cjs` for Windows packaging.
