# DPI and Coordinate Model

This document records the coordinate contract used by `ch-overlay`, `ch-overlay-node`, and the Electron runtime.
The goal is to keep the overlay aligned with the tracked window across Windows display scaling, multi-monitor layouts, and monitor moves.

## Coordinate Spaces

The runtime crosses three coordinate spaces.

| Space | Owner | Unit | Used for |
| --- | --- | --- | --- |
| Physical screen pixels | Win32 / DWM / DXGI / ScreenCaptureKit | physical pixel | target window bounds, cursor samples, color sampling |
| Logical pixels / DPI-scaled coordinates | Windows DPI virtualization | depends on caller DPI awareness | compatibility layer that must be avoided for tracker output |
| DIP | Electron / Chromium | device-independent pixel | `BrowserWindow.setBounds()`, `Display.bounds`, renderer CSS layout |

The invariant is:

```text
native tracker emits physical screen pixels
Electron main converts physical screen rect -> DIP rect
BrowserWindow receives DIP rect
renderer receives cursor coordinates relative to the overlay content
```

## Native Tracker Contract

`native/ch-overlay` treats target bounds and cursor positions as physical screen pixels.

Relevant calls:

- `DwmGetWindowAttribute(hwnd, DWMWA_EXTENDED_FRAME_BOUNDS, ...)`
- `GetWindowRect(hwnd, ...)` fallback
- `GetCursorPos(...)`

The tracking thread enters `DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2` via `SetThreadDpiAwarenessContext`.
This prevents the tracker thread from receiving DPI-virtualized coordinates when Windows would otherwise virtualize Win32 API results for a less-aware caller.

The scope is thread-local and restored on drop.
It is intentionally applied inside the tracking thread, before installing WinEvent hooks and before the message loop begins.

## Event Payload Units

All native events use the same JS shape:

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

Unit meanings by event:

| Event | `x` / `y` | `width` / `height` |
| --- | --- | --- |
| `focus` | absolute physical screen pixels | physical pixel size |
| `move` | absolute physical screen pixels | physical pixel size |
| `cursor` | physical pixels relative to the active target top-left | zero |
| `cursor-leave` | zero | zero |
| `blur` | zero | zero |

## Electron Bounds Conversion

Electron `BrowserWindow.setBounds()` expects DIP coordinates.
The runtime must not pass native physical pixels directly to `setBounds()`.

Current conversion path in `main/runtime.js`:

```text
OverlayEvent focus/move
  -> physicalScreenRectFromEvent()
  -> screen.screenToDipRect(null, physicalRect)
  -> sanitizeDIPRect()
  -> overlayWindow.setBounds(dipRect, false)
```

`screen.screenToDipRect(null, rect)` is preferred over converting two points manually because Electron performs rectangle scaling relative to the display matching the rectangle.
Manual top-left / bottom-right point conversion can produce wrong dimensions when points fall on displays with different scale factors.

If `screenToDipRect` is unavailable, throws, or returns an invalid rectangle, the runtime falls back to `screen.screenToDipPoint()` two-point conversion.
That fallback is compatibility-only and is less robust near monitor boundaries.

## Renderer Hit Testing

The renderer receives `cursor` events relative to the tracked target window.
Because the overlay window is resized to match the target, those coordinates are also relative to the overlay's top-left.

Renderer DOM hit testing is CSS/DIP based, while native cursor events are physical-pixel based.
The renderer therefore keeps both:

- CSS-space rectangles from `getBoundingClientRect()`
- native-style rectangles scaled by `window.devicePixelRatio`

The current renderer first tests native-style rectangles and then falls back to CSS-space testing.
This makes interaction tolerant of small coordinate mismatches while preserving the native tracker contract.

## Multi-Monitor Behavior

Expected behavior:

- Moving a target between monitors with different scale factors emits new physical bounds.
- Electron main converts those physical bounds to DIP bounds for the monitor matching the rect.
- The overlay BrowserWindow is moved and resized in DIP coordinates.
- Cursor hit testing remains relative to the overlay.

Known limitation:

- If a target window spans multiple monitors with different scale factors, a single Electron `BrowserWindow` still has one bounds rectangle. Electron chooses a display basis for rect conversion. Pixel-perfect alignment across both monitors at once is not guaranteed by this model.

For the intended overlay use case, the target window should be considered attached to the display containing most of the target rect.

## Screen Color Sampling

Screen color capture and sampling operate in physical pixels.
Renderer client points or regions must be converted from Electron DIP/client coordinates to physical screen coordinates before calling the active backend. Windows uses `dxgi-color-node`; macOS uses the ScreenCaptureKit helper.

Current path:

```text
renderer client region
  -> hostWindow.getContentBounds() in DIP
  -> screen.dipToScreenPoint()
  -> screenColor.sample/capture in physical pixels
```

This is the inverse of the overlay bounds path.

## Validation Checklist

Use this checklist when changing tracking, bounds conversion, or renderer hit testing.

1. Run `cargo test --manifest-path native\ch-overlay\Cargo.toml`.
2. Run `node --check main\runtime.js`.
3. Run `yarn build:ch-overlay`.
4. Test on 100% scale single monitor.
5. Test on 125% or 150% scale single monitor.
6. Test with two monitors using different scale factors.
7. Move the target window between monitors and confirm the overlay stays aligned.
8. Confirm cursor hot zones with elements marked by `data-stratum-id`.
9. Confirm client-region color sampling still targets the same visible pixels on the active OS backend.

## Rules for Future Changes

- Native `focus` and `move` events must stay in physical screen pixels.
- Native `cursor` events must stay relative to the active target top-left.
- Electron window placement must convert physical rects to DIP rects before `setBounds()`.
- Renderer DOM hit testing must not assume native cursor coordinates are CSS pixels unless explicitly converted.
- Avoid setting process-wide DPI awareness late in app startup. DPI awareness should be set through Electron/manifest early, or thread-local scopes should be used for native worker threads.
