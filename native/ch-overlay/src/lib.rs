//! **ch-overlay** — process/window detection for in-game overlays (Windows).
//!
//! - Uses **`SetWinEventHook`** (`WINEVENT_OUTOFCONTEXT`) for foreground, move, show/hide, destroy signals.
//! - Refreshes layout and emits **`focus` / `move` / `blur`** consistent with common Electron overlay demos.
//! - Samples the cursor on a timer for **`cursor` / `cursor-leave`** (no low-level mouse hook).
//! - Does **not** inject code or read memory of the game process.
//!
//! # Platform
//! The tracker is implemented only on **Windows**. On other platforms [`ChOverlayError::UnsupportedPlatform`] is returned.

#![deny(clippy::all)]

mod config;
mod error;
mod event;

#[cfg(windows)]
mod win32;

pub use config::{MatchMode, TargetRule, TrackerConfig};
pub use error::ChOverlayError;
pub use event::OverlayEvent;

#[cfg(windows)]
pub use win32::WindowsTracker;

#[cfg(all(windows, feature = "internal-bench"))]
pub mod bench_support {
    pub use crate::win32::engine::{clear_active, update_active_layout, ActiveState};
}

#[cfg(not(windows))]
#[derive(Debug)]
pub struct WindowsTracker;

#[cfg(not(windows))]
impl WindowsTracker {
    pub fn spawn(
        _config: TrackerConfig,
        _overlay_hwnd: isize,
        _overlay_pid: u32,
        _on_event: impl Fn(OverlayEvent) + Send + Sync + 'static,
    ) -> Result<Self, ChOverlayError> {
        Err(ChOverlayError::UnsupportedPlatform)
    }

    pub fn set_overlay_pid(&self, _pid: u32) {}

    pub fn set_overlay_hwnd(&self, _hwnd: isize) {}

    pub fn focus_last_target(&self) -> bool {
        false
    }

    pub fn stop(&self) {}
}
