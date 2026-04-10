# Stratum Native Reconstruction

**Current tree:** tracking is implemented by `native/ch-overlay` / `ch-overlay-node`, not the npm `stratum-rs-overlay` package. This document remains a historical reconstruction of the original vendor binary.

This document reconstructs the behavior of `stratum-rs-overlay` from:

- the shipped JS/TS wrapper
- the Electron app's real call sites
- static analysis of `dist/index.win32-x64-msvc.node`
- PE import/disassembly inspection

This is a behavior spec, not a source recovery.

## Public API

The actual exports are:

- `init(licenseKeyHex: string): boolean`
- `setOverlayPid(pid: number): void`
- `setOverlayHwnd(hwnd: number): void`
- `focusLastTarget(): boolean`
- `startTracking(targets: Array<{ name: string, mode: "exact" | "contains" }>, callback): void`

`README.md` is stale. It mentions `setClickThrough`, but the real binary does not export it.

## Event Types

The native binary contains these event type strings:

- `focus`
- `move`
- `blur`
- `cursor`
- `cursor-leave`

The app only documents `focus`, `move`, and `blur`, but the overlay renderer also depends on `cursor` and `cursor-leave`.

## Event Payload Semantics

All events use the same shape:

```ts
{
  eventType: string
  targetName: string
  x: number
  y: number
  width: number
  height: number
}
```

The fields mean different things depending on `eventType`.

### `focus`

- `targetName`: matched target config name
- `x`, `y`, `width`, `height`: absolute screen-space window bounds

### `move`

- `targetName`: matched target config name
- `x`, `y`, `width`, `height`: absolute screen-space window bounds

### `blur`

- `targetName`: effectively empty in the observed code path
- `x`, `y`, `width`, `height`: zeroed

### `cursor`

- `targetName`: matched target config name
- `x`, `y`: cursor position relative to the tracked target window's top-left
- `width`, `height`: zeroed

This relative-coordinate behavior is required by `renderer/src/pages/GameOverlay/index.jsx`, which compares `event.x/y` directly against DOM hit rects inside the overlay.

### `cursor-leave`

- `targetName`: matched target config name if available
- `x`, `y`, `width`, `height`: zeroed

## Core Tracking Model

The native module has two distinct tracking paths.

### 1. WinEvent hook path

The tracking thread installs two `SetWinEventHook` hooks:

- system events `0x0003` through `0x0017`
- object events `0x8001` through `0x800B`

The callback used for both hooks is at `0x180005B4D`.

Observed behavior:

- On `EVENT_SYSTEM_FOREGROUND (0x0003)`, `EVENT_SYSTEM_MINIMIZESTART (0x0016)`, and `EVENT_SYSTEM_MINIMIZEEND (0x0017)`, it re-runs foreground target resolution.
- On `EVENT_OBJECT_DESTROY (0x8001)`, `EVENT_OBJECT_SHOW (0x8002)`, and `EVENT_OBJECT_HIDE (0x8003)` with `idObject == 0`, it re-runs foreground target resolution.
- On `EVENT_OBJECT_LOCATIONCHANGE (0x800B)` with `idObject == 0`, it handles tracked window movement/resizing and can emit `move`.

### 2. Cursor poll loop

There is a separate loop starting at `0x18000BFBF`.

Observed behavior:

- It periodically refreshes the active target state.
- It calls `GetCursorPos()`.
- It computes the current tracked window bounds with `DwmGetWindowAttribute(DWMWA_EXTENDED_FRAME_BOUNDS)` and falls back to `GetWindowRect()`.
- It checks whether the cursor is inside the active target window.
- It emits:
  - `cursor` when inside, with relative coordinates
  - `cursor-leave` once when transitioning from inside to outside

Timing inferred from constants:

- active cursor polling path waits about `16ms`
- idle/no-target path waits about `100ms`

The same loop also periodically triggers a foreground re-check.

## Foreground Target Resolution

The main foreground resolution function starts at `0x180005E51`.

Observed behavior:

1. Calls `GetForegroundWindow()`.
2. If there is no foreground window, returns.
3. Compares the foreground HWND against a stored overlay HWND at `0x1800637A8`.
4. If the foreground HWND is the overlay window, returns immediately.
5. Calls `IsIconic()`.
6. If minimized, it does not attempt title matching.
7. Otherwise:
   - calls `GetWindowTextLengthW()`
   - calls `GetWindowTextW()`
   - converts the title to UTF-8
   - iterates the configured target list
   - applies `Exact` or `Contains` matching
8. For a matched target, it computes window bounds and updates internal state.

Matching behavior confirmed from the disassembly:

- `mode == exact`: title equality
- `mode == contains`: substring search

## Bounds Helper

Bounds resolution helper is at `0x180007696`.

Observed behavior:

- first tries `DwmGetWindowAttribute(hwnd, 9, ...)`
- if that fails, falls back to `GetWindowRect(hwnd, ...)`
- outputs:
  - `x = left`
  - `y = top`
  - `width = right - left`
  - `height = bottom - top`

## Focus Recovery

`focusLastTarget()` is implemented at `0x18000B1DA`.

Observed behavior:

- reads the currently stored active target HWND from tracking state
- calls `SetForegroundWindow(hwnd)`
- returns `true` on success, `false` otherwise

This matches the renderer usage when input focus is released after dragging or text entry.

## `setOverlayHwnd`

`setOverlayHwnd()` is implemented at `0x18000AFA1`.

Confirmed behavior:

- parses one numeric argument
- stores it into global `0x1800637A8`

That global is later compared against `GetForegroundWindow()` in the main tracking function, which proves this is the overlay HWND exclusion path.

## `setOverlayPid`

`setOverlayPid()` is implemented at `0x18000AD83`.

What is known:

- it parses one numeric argument
- the public JS app calls it with `overlayWindow.webContents.getOSProcessId()`

What is not yet confirmed:

- there is no obvious direct global store in the exported callback body
- there is no `GetWindowThreadProcessId` import in the binary

Current conclusion:

- `setOverlayPid()` is either forwarded into an internal helper that is not obvious from this pass, or it is effectively unused in the current build
- no observed tracking path depends on PID comparison

For a compatible reimplementation, `setOverlayPid()` should be treated as optional unless dynamic testing proves otherwise.

## Internal State That Is Definitely Used

The following globals are directly involved in tracking:

- `0x1800637A8`: overlay HWND set by `setOverlayHwnd`
- `0x180063830`: active tracked target HWND
- `0x180063838`: refcount/usage counter for active target state
- `0x18006383C`: guard byte / lock flag for active target state

The cursor loop and focus recovery both read the active target HWND path.

## License Verification

`init()` is not a network check.

Evidence:

- the binary does not import any network stack DLLs for license verification
- strings include:
  - `curve25519-dalek`
  - `VerifyMismatchedKeypair`
  - a fixed hex public key

Observed key structure from the demo app's hardcoded value:

- total decoded length: `94` bytes
- first `30` bytes are ASCII-like message
- last `64` bytes look like an Ed25519 signature

Decoded prefix from the app's hardcoded key:

```text
data"test@test.com|2026-03-31"
```

Current high-confidence reconstruction:

- `init()` hex-decodes the input
- interprets the tail as a 64-byte signature
- verifies the signed message with a baked-in public key
- parses an expiration date from the signed message
- returns a boolean verification result

This document intentionally does not cover bypass or patching.

## Practical Contract For Replacement

A compatible replacement only needs to preserve the behavior actually used by this app:

- `init()` returns a boolean
- `setOverlayHwnd(hwnd)` excludes the overlay from target detection
- `focusLastTarget()` re-activates the last tracked target window
- `startTracking()` emits:
  - `focus`
  - `move`
  - `blur`
  - `cursor`
  - `cursor-leave`

Required payload rules:

- `focus`/`move`: absolute window bounds
- `cursor`: relative cursor coordinates inside the tracked target window
- `blur`/`cursor-leave`: zeroed coordinates are acceptable for this app

Likely sufficient event model:

1. Detect foreground changes and tracked-window movement.
2. Maintain a single active tracked target HWND.
3. Poll cursor while a target is active.
4. Emit `cursor` only when inside the active target.
5. Emit `cursor-leave` only on inside -> outside transition.

## Live Verification

The replacement layer was validated against a controlled WinForms test window (manual / PowerShell-driven scenarios).

Observed event sequence from the compatibility layer:

1. `focus`
2. `cursor`
3. `move`
4. `cursor`
5. `move`
6. `cursor-leave`
7. `blur`
8. `focus`
9. `blur`

This confirms the replacement emits all event types the app depends on:

- `focus`
- `move`
- `blur`
- `cursor`
- `cursor-leave`

The live run also confirmed the payload contract:

- `focus` and `move` carried absolute bounds
- `cursor` carried relative coordinates
- `cursor-leave` and `blur` carried zeroed coordinates

## Confidence

High confidence:

- export list
- event names
- `cursor` and `cursor-leave` existence
- relative coordinate semantics for `cursor`
- bounds helper behavior
- `focusLastTarget()` using `SetForegroundWindow`
- `setOverlayHwnd()` storing overlay HWND
- offline Ed25519-style license verification

Medium confidence:

- exact sequencing of `focus` vs `move` on some target transitions
- exact idle/active sleep granularity

Low confidence:

- the real runtime effect of `setOverlayPid()`
