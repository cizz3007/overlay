# In-Game Overlay Project Reference

## 1. Overview

This repository contains the reusable `the-overlay` Electron overlay runtime plus a local
Electron/React example app that validates it.
It combines:

- `Electron` main process for native windows and IPC
- `React + Vite` renderer for overlay UI and control UI
- `main/runtime.js` for the public `processTracking()` runtime
- local/native bridges for Windows and macOS target window tracking, focus recovery, and screen color capture

The root package is private. The publishable library surface is generated into
`release/npm/library-package` by `yarn build:library:package`.

## 2. Stack

| Area | Technology | Notes |
| --- | --- | --- |
| Desktop shell | Electron 28 | Main process creates a dashboard window and an overlay window |
| Renderer | React 18 | Overlay UI and dashboard UI |
| Bundler/dev server | Vite 5 | Renderer root is `renderer/`, dev port is `3000` |
| Router | `react-router-dom` 6 | Uses `HashRouter` so Electron can load `#/main` and `#/overlay` |
| Drag UI | `react-draggable` | Two draggable overlay panels |
| Overlay runtime | `main/runtime.js` | Exposes `processTracking()` and creates control/overlay windows |
| Native overlay bridge | `main/ch-overlay-bridge.js` + `native/ch-overlay-node` (N-API) + `main/macos-window-tracker.js` | Windows window tracking via WinEvent; macOS tracking via Accessibility/System Events |
| Color capture bridge | `main/screen-color-bridge.js` + `main/dxgi-color-bridge.js` + `main/macos-screen-color-bridge.js` | Windows DXGI color sampling and macOS ScreenCaptureKit color sampling |

## 3. Directory Map

| Path | Role |
| --- | --- |
| `main/index.js` | Electron main process entry point |
| `main/runtime.js` | Reusable overlay runtime and public `processTracking()` implementation |
| `main/ch-overlay-bridge.js` | JavaScript loader/adapter for `ch-overlay-node` |
| `main/macos-window-tracker.js` | macOS Accessibility/System Events tracker adapter |
| `main/screen-color-bridge.js` | OS selector for screen color capture backends |
| `main/dxgi-color-bridge.js` | JavaScript loader/adapter for `dxgi-color-node` |
| `main/macos-screen-color-bridge.js` | JavaScript adapter for the ScreenCaptureKit Swift helper |
| `main/macos-screen-color-helper.swift` | ScreenCaptureKit helper source compiled at runtime on macOS |
| `main/integrity.js` | Package integrity manifest verification |
| `main/license.js` | Optional signed license-token/server-response verification |
| `main/preload.js` | Safe renderer bridge via `contextBridge` |
| `renderer/index.html` | Shared renderer HTML shell |
| `renderer/src/main.jsx` | React bootstrap |
| `renderer/src/App.jsx` | Hash routes for control and overlay pages |
| `renderer/src/pages/main/UserDashboard.jsx` | Dashboard window UI |
| `renderer/src/pages/GameOverlay/index.jsx` | Overlay UI, hit-test logic, drag/focus handling |
| `vite.config.js` | Vite root/output/dev-server config |
| `package.json` | Scripts and dependencies |

## 4. How It Starts

### Scripts

| Command | What it does |
| --- | --- |
| `yarn dev` | Starts Vite only |
| `yarn electron` | Starts Electron only |
| `yarn start` | Starts Vite on port `3000`, waits for it, then launches Electron |
| `yarn build` | Builds the renderer into `dist/` |
| `yarn build:native` | Builds both native `.node` modules |
| `yarn test` | Runs JS runtime/preload/bridge/visibility/benchmark checks plus Rust correctness tests |
| `yarn test:generated` | Builds and validates the generated library package surface |
| `yarn pack:win` | Builds the renderer and creates unpacked Windows app output |
| `yarn build:win` | Builds the renderer and creates Windows installer and portable EXE |

### Startup flow

```mermaid
flowchart TD
    A[yarn start] --> B[Vite dev server on :3000]
    B --> C[Electron main process]
    C --> D[processTracking runtime init]
    C --> E[Create control window]
    C --> F[Create overlay window]
    C --> G[startTracking targets]
    G --> H[Native target events]
    H --> C
    C --> I[IPC event to renderer]
```

### Runtime windows

1. `controlWindow`
   Loads `http://localhost:3000/#/main` in development
   Loads `dist/index.html#/main` in packaged builds

2. `overlayWindow`
   Loads `http://localhost:3000/#/overlay` in development
   Loads `dist/index.html#/overlay` in packaged builds

The overlay window is transparent, frameless, always-on-top, hidden from the taskbar, and initially click-through.

### Packaging output

Windows packaging is handled by `electron-builder` and writes release artifacts to `release/`.

Expected outputs:

- `release/win-unpacked/`
- `release/Stratum RS Overlay Demo App Setup <version>.exe`
- `release/Stratum RS Overlay Demo App <version>.exe`
- `release/*.blockmap`

## 5. Main Process Reference

File: `main/runtime.js`

### 5.1 Global state

The main process keeps several runtime flags:

- `overlayReady`: whether the overlay renderer finished loading
- `pendingBounds`: last target bounds waiting to be applied after load
- `inputMode`: whether overlay text input currently owns focus
- `trackingStarted`: prevents duplicate native tracking registration
- `overlayMouseIgnored`: current Electron click-through state
- `interactionGraceUntil`: short grace window that prevents immediate hide/reset while interaction is starting

### 5.2 License and environment loading

The code calls:

```js
const envPath = path.join(__dirname, '..', '.env');
require('dotenv').config({ path: envPath });
```

With the current folder structure, this resolves to the repository root:

- project `.env`: `C:\Users\cizz3\Downloads\examples2\.env`

`main/index.js` loads `.env` and calls `processTracking()`. The runtime then performs package
integrity verification, optional signed license verification, and native bridge initialization.

### 5.3 `createOverlayWindow()`

This function creates the real overlay surface.

Important window options:

- `transparent: true`
- `frame: false`
- `resizable: false`
- `movable: false`
- `skipTaskbar: true`
- `alwaysOnTop: true`
- `fullscreenable: false`
- `contextIsolation: true`
- `nodeIntegration: false`

Additional overlay-specific behavior:

- `setAlwaysOnTop(true, 'screen-saver')`
- `setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })`
- `setIgnoreMouseEvents(true, { forward: true })`
- `setFocusable(false)`

The window starts hidden and is only shown when a tracked target emits usable bounds.
When click-through is disabled, the main process also keeps the overlay surfaced and applies a short interaction grace period so the overlay does not immediately hide again on transient `blur`.

### 5.4 Overlay identity sync

The code tries to bind the Electron overlay window to the compatibility layer in two ways:

1. `setOverlayPid(pid)`
   Uses the overlay renderer OS process ID

2. `setOverlayHwnd(hwnd)`
   Uses the overlay window native handle if the method exists

This improves target tracking and focus restoration.

### 5.5 Target tracking

Tracked targets are passed to `processTracking()` from `main/index.js`:

| Target name | Match mode |
| --- | --- |
| `메모장` | `contains` |
| `마비노기 모바일` | `exact` |
| `MapleStory` | `exact` |
| `Brood War` | `exact` |

Tracking starts automatically through the `processTracking()` call after `app.whenReady()`.
The dashboard button does not trigger tracking.

### 5.6 Native event handling

The main process callback passed to `startTracking()` handles:

- `focus`
- `move`
- `blur`

Behavior:

- `focus` or `move`
  Converts target bounds to DIP, resizes/repositions the overlay, shows the overlay without activating it, and moves it to the top
- `blur`
  Hides the overlay only when the overlay is still click-through, is not in input mode, and is outside the active interaction grace window

All native events are forwarded to the renderer via:

```js
overlayWindow.webContents.send('stratum:event', event);
```

### 5.7 DPI conversion

`toDIPRect()` converts native physical screen rectangles into Electron DIP rectangles using `screen.screenToDipRect(null, rect)`.
If that API is unavailable, throws, or returns invalid dimensions, the runtime falls back to two-point conversion with `screen.screenToDipPoint()`.
Only if both conversions fail does the code fall back to sanitized native values.

This is important on Windows systems with display scaling enabled.

Current builds use the stricter model documented in `docs/DPI_COORDINATE_MODEL.md`:

- native tracking emits physical screen pixels
- Electron main converts physical screen rects with `screen.screenToDipRect(null, rect)` before `BrowserWindow.setBounds()`
- renderer hit testing keeps both native-style and CSS-space rectangles

## 6. Preload and IPC Contract

File: `main/preload.js`

The renderer only sees `window.overlayAPI`.

| Renderer API | Main handler | Purpose |
| --- | --- | --- |
| `onEvent(cb)` | IPC event listener | Receives native overlay events and returns an unsubscribe function |
| `setIgnore(ignore)` | `overlay:set-ignore` | Toggle click-through mode |
| `setInputMode(enabled)` | `overlay:set-input-mode` | Toggle focusability and input ownership |
| `focusLastTarget()` | `overlay:focus-last-target` | Return focus to the last tracked game/app |
| `debugLog(payload)` | `overlay:debug-log` | Emit renderer-side debug state to the main-process console |

This is the entire cross-process contract used by the overlay page.

## 7. Renderer Reference

## 7.1 App routing

File: `renderer/src/App.jsx`

The renderer uses `HashRouter` with three route outcomes:

| Route | Screen |
| --- | --- |
| `#/main` | `UserDashboard` |
| `#/overlay` | `GameOverlay` |
| anything else | `UserDashboard` |

`HashRouter` is appropriate here because Electron loads a single HTML entry and route state stays in the hash fragment.

## 7.2 Dashboard window

File: `renderer/src/pages/main/UserDashboard.jsx`

This screen is currently informational only.

- Displays a title and a button
- Button only logs `Start Tracking...`
- No IPC call is connected
- No settings persistence exists

In other words, the dashboard is a placeholder for future control/configuration work.

## 7.3 Overlay page

File: `renderer/src/pages/GameOverlay/index.jsx`

This file contains most of the project logic.

### Responsibilities

- maintain draggable overlay panels
- calculate interactive hit areas
- switch click-through on and off
- enter and exit focused input mode
- restore focus to the last tracked target
- keep panels inside overlay bounds

### Internal state and refs

Important refs/state:

- `rectsRef`: cached hit-test rectangles for interactive overlay zones
- `isDraggingRef`: blocks cursor-driven toggling during drag
- `isFocusedRef`: blocks blur handling while text input is active
- `pointerInsideOverlayRef`: remembers whether DOM pointer events are currently inside the overlay
- `ignoreStateRef` / `inputModeRef`: mirror the last requested main-process interaction state
- `interactionGraceUntilRef`: renderer-side grace window used to ignore transient `blur`
- `suppressBlurRef`: avoids duplicate blur behavior during drag start
- `panelPos`, `panel2Pos`: controlled drag positions
- `dragResetKey`: forces `Draggable` remount after native blur
- `debugState`: on-screen HUD state for native cursor coordinates, DOM coordinates, hit result, and input flags
- `todos`: demo overlay content

### Interactive zone model

The overlay scans the DOM for elements with `data-stratum-id`.

Each matching element becomes a hit-test zone:

```js
const nodes = Array.from(document.querySelectorAll('[data-stratum-id]'));
```

For each zone it stores:

- `id`
- CSS-space bounds
- native-style bounds multiplied by `window.devicePixelRatio`

The visible draggable panels are no longer the hit-test nodes themselves.
Each panel now contains an absolutely positioned child hit zone carrying `data-stratum-id`, so the UI can stay interactive while the overlay still has an explicit native hit region.

The renderer first tries native-style hit-testing against the scaled rectangles.
If that misses, it falls back to CSS-coordinate hit-testing by dividing the native cursor payload by the current DPR.
This makes the overlay tolerant to coordinate mismatches between the tracker payload and DOM layout.

Current interactive zones:

- `panel`
- `panel2`

### Why `data-stratum-id` matters

The project uses `data-stratum-id` as the marker for "overlay areas that should receive mouse interaction".
If an element does not carry this attribute, the cursor event logic will not treat it as a hot zone.
In the current build, `data-stratum-id` should be attached to dedicated hit-zone elements rather than the visible UI container itself.

### Layout observers

The overlay refreshes hit-test rectangles on:

- initial mount
- `ResizeObserver` on `document.body`
- `MutationObserver` on `document.body`
- window `resize`
- window `scroll`

This ensures drag, DOM changes, or viewport changes keep hit-test rectangles aligned.

### Cursor event handling

The renderer reacts to these forwarded event types:

- `cursor`
- `cursor-leave`
- `blur`

Behavior summary:

1. `cursor`
   The renderer checks native-space zones first, then a CSS fallback path.
   If either path hits, the overlay becomes interactive with `setIgnore(false)`.
   Otherwise it returns to click-through with `setIgnore(true)`.

2. `cursor-leave`
   The overlay always returns to click-through mode.

3. `blur`
   If the overlay does not currently own focused input, is not dragging, has no transient control active, has no live DOM pointer inside the overlay, and is outside the grace window, it resets drag state, exits input mode, and becomes click-through again.

4. DOM pointer movement
   The overlay also monitors `pointermove` on the renderer side and updates the same hot/click-through state.
   This provides a second interaction path even if the native cursor payload and DOM coordinates diverge.

### Debug instrumentation

The overlay now exposes two live debugging surfaces:

- an on-screen HUD in the bottom-right corner showing native cursor coordinates, DOM cursor coordinates, hit result, DPR, and interaction flags
- throttled console logging through `overlayAPI.debugLog()` into the main-process terminal using channels such as `native`, `dom`, and `zones`

This instrumentation is intended for reverse-engineering and alignment work and is useful when validating new targets or DPI scenarios.

### Drag interaction

Both overlay panels use `react-draggable` with:

- `bounds="parent"`
- `grid={[10, 10]}`
- custom drag handles

Drag start:

- marks dragging as active
- blurs the input first if needed
- disables click-through so drag works

Drag stop:

- recalculates hit-test rectangles
- clamps panels inside the container
- re-enables click-through
- calls `focusLastTarget()` so the game regains focus

### Input focus behavior

The text input is the only explicit focus-owning control.

On input focus or mouse down:

- `setInputMode(true)`
- `setIgnore(false)`

On input blur:

- `setInputMode(false)`
- `setIgnore(true)`
- `focusLastTarget()`

This is the key mechanism that allows temporary overlay interaction without permanently stealing focus from the game.

Checkboxes in the task panel use a transient-control path.
That path temporarily enables input ownership for the control interaction and then returns focus to the tracked target when the interaction ends.

### Visual state

The first panel border changes depending on state:

- dark red: idle
- bright red: cursor hot
- brighter red: focused input

The second panel reflects only hot state, not input focus state.

## 8. Event Flow Reference

### 8.1 Window tracking flow

```mermaid
sequenceDiagram
    participant Native as ch-overlay-node
    participant Main as Electron Main
    participant Overlay as Overlay Renderer

    Native->>Main: target event
    Main->>Main: focus/move -> setBounds()
    Main->>Main: blur -> hide() only when ignore=true and grace expired
    Main->>Overlay: stratum:event
    Overlay->>Main: setIgnore()/setInputMode()
    Overlay->>Main: debugLog()
    Overlay->>Main: focusLastTarget()
```

### 8.2 Click-through control flow

```mermaid
flowchart LR
    A[Native cursor event] --> B{Native hit or CSS fallback hit?}
    B -- Yes --> C[setIgnore false]
    B -- No --> D[setIgnore true]
    H[DOM pointermove] --> B
    E[cursor-leave] --> D
    F[input focus] --> C
    G[input blur or drag stop] --> D
```

## 9. Current Behavior Summary

What the app does today:

1. Launches a normal dashboard window and a hidden overlay window
2. Initializes the platform tracking and screen color bridges when available
3. Starts tracking the target window list passed to `processTracking()`
4. When a target is focused or moved, resizes the overlay to match it
5. Lets the overlay stay click-through until the cursor reaches a marked UI zone
6. Temporarily allows drag/text input
7. Gives focus back to the tracked target after interaction

## 10. Maintenance Notes and Risks

These are important for future work.

### 10.1 `.env` loading is now root-relative

The main process now loads `.env` from the repository root (for other settings you may add later).

### 10.2 Native module on Windows

Tracking needs a built `ch-overlay-node` binary (`yarn build:ch-overlay`). Without it, the app still runs but window tracking stays disabled.

### 10.3 Dashboard is not wired

The dashboard button does not start or stop tracking.
Tracking already starts automatically during app startup.

### 10.4 Event type names are implicit

The compatibility layer keeps `eventType` as a string-based contract.
The concrete event names used here are inferred from this codebase:

- `focus`
- `move`
- `blur`
- `cursor`
- `cursor-leave`

If the native package changes event naming, this app will need matching updates.

### 10.5 Renderer listener cleanup

`overlayAPI.onEvent()` now returns an unsubscribe function and the overlay page removes the listener on unmount.
Window `resize` and `scroll` listeners are also registered with stable callbacks and cleaned up correctly.
This closes the earlier listener-leak gap in the overlay route.

### 10.6 Mutation observer scope is broad

`MutationObserver` watches the whole body subtree and all attributes.
That is convenient for a demo but may become noisy in a more complex overlay UI.

### 10.7 Debug HUD is always visible

The reverse-engineering HUD is currently always rendered in the overlay.
That is useful for coordinate validation, but it is developer-facing instrumentation and will likely need a feature flag or environment toggle before distribution.

### 10.8 Windows packaging is configured, but minimally

`electron-builder` is now configured in `package.json`.
Current packaging behavior:

- output directory: `release/`
- targets: `nsis`, `portable`
- no native `.node` unpack step is required
- `signAndEditExecutable` is enabled only when code-signing material is present

This is enough to produce local Windows artifacts, but it is still a minimal distribution setup.
Production packaging would usually add:

- custom app icon
- `author` and `description` metadata
- code signing configuration
- versioning/release policy

### 10.9 Platform tracking and native robustness

Windows uses the native `ch-overlay-node` and `dxgi-color-node` bridges. macOS window tracking uses the JS Accessibility/System Events adapter in `main/macos-window-tracker.js`, and macOS color capture uses the ScreenCaptureKit helper backend in `main/macos-screen-color-bridge.js`. Recent hardening:

- **Focus restoration** (`focusLastTarget`) validates the remembered HWND before use: a destroyed/recycled or overlay-owned handle is dropped and `false` is returned instead of foregrounding an unrelated window. Activation uses an `AttachThreadInput` + `AllowSetForegroundWindow` sequence to bypass the Windows foreground lock, so it succeeds more reliably than a bare `SetForegroundWindow`.
- **macOS tracking** polls the frontmost Accessibility window, matches `targets` against the window title or app name, and emits the same `focus` / `move` / `blur` payload shape as the Windows tracker.
- **Title matching** reads the full window title via `GetWindowTextLengthW` (no fixed 512-char buffer), so `exact` matches work for long titles.
- **Overlay identity** (PID/HWND) is seeded before the tracker thread starts, removing a brief window where the overlay could track itself.
- **Screen color capture** rejects regions beyond a dimension/byte cap (`MAX_CAPTURE_DIMENSION` / `MAX_CAPTURE_BYTES`) with a clean error instead of overflowing or aborting the process. Windows uses DXGI through `dxgi-color-node`; macOS uses ScreenCaptureKit through a runtime-compiled Swift helper.

## 11. Recommended Extension Points

If this project is expanded, the cleanest next steps are:

1. move target list and startup options into configuration
2. give the dashboard real controls through IPC
3. formalize event types in a shared constants/types module
4. extract overlay hit-test and focus logic into reusable hooks
5. gate the debug HUD and terminal logging behind a runtime flag
6. harden packaging metadata, icon, and signing for distribution

## 12. Quick Reference by File

| File | What to look for |
| --- | --- |
| `main/index.js` | overlay window creation, tracking startup, target bounds sync, IPC handlers |
| `main/preload.js` | safe API exposed to renderer |
| `renderer/src/App.jsx` | route mapping between dashboard and overlay |
| `renderer/src/pages/main/UserDashboard.jsx` | future control-panel entry point |
| `renderer/src/pages/GameOverlay/index.jsx` | hit-test logic, drag, focus, click-through toggling |
| `renderer/index.html` | transparent renderer shell and CSP |
| `vite.config.js` | renderer root, output dir, port `3000` |
| `package.json` | runtime scripts and package versions |

## 13. One-Sentence Architecture Summary

This project overlays a transparent Electron window on top of tracked Windows applications, uses a local Stratum-compatible tracking bridge for target tracking and focus restoration, and lets a React renderer selectively disable click-through only when the cursor reaches marked overlay UI zones.
