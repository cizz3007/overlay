use thiserror::Error;

#[derive(Debug, Error)]
pub enum ChOverlayError {
  #[error("ch-overlay is only supported on Windows")]
  UnsupportedPlatform,

  #[error("tracker thread failed to start: {0}")]
  ThreadSpawn(String),

  #[error("WinEvent hook installation failed (SetWinEventHook)")]
  HookInstallFailed,

  #[error("target list is empty")]
  EmptyTargets,
}
