/// Title match mode for a [`TargetRule`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MatchMode {
  Exact,
  Contains,
}

impl MatchMode {
  pub fn from_str(s: &str) -> Self {
    match s.to_ascii_lowercase().as_str() {
      "exact" => MatchMode::Exact,
      _ => MatchMode::Contains,
    }
  }
}

#[derive(Debug, Clone)]
pub struct TargetRule {
  pub name: String,
  pub mode: MatchMode,
}

impl TargetRule {
  pub fn matches_title(&self, title: &str) -> bool {
    match self.mode {
      MatchMode::Exact => self.name == title,
      MatchMode::Contains => title.contains(&self.name),
    }
  }
}

/// Tuning for the Windows tracker (hook + cursor sampling).
#[derive(Debug, Clone)]
pub struct TrackerConfig {
  pub targets: Vec<TargetRule>,
  /// Ms between cursor samples while a target is active (default 16).
  pub cursor_tick_ms: u64,
  /// Ms to sleep when no target matches (default 100).
  pub idle_sleep_ms: u64,
}

impl Default for TrackerConfig {
  fn default() -> Self {
    Self {
      targets: Vec::new(),
      cursor_tick_ms: 16,
      idle_sleep_ms: 100,
    }
  }
}

impl TrackerConfig {
  pub fn new(targets: Vec<TargetRule>) -> Self {
    Self {
      targets,
      ..Default::default()
    }
  }
}
