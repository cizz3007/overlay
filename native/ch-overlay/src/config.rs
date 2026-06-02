/// Title match mode for a [`TargetRule`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MatchMode {
    Exact,
    Contains,
}

impl MatchMode {
    pub fn from_mode_str(s: &str) -> Self {
        s.parse().unwrap_or(MatchMode::Contains)
    }
}

impl std::str::FromStr for MatchMode {
    type Err = ();

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        Ok(match s.to_ascii_lowercase().as_str() {
            "exact" => MatchMode::Exact,
            _ => MatchMode::Contains,
        })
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

#[cfg(test)]
mod tests {
    use super::*;
    use proptest::prelude::*;

    proptest! {
        #[test]
        fn exact_match_requires_the_same_title(name in "[a-zA-Z0-9 _.-]{1,64}") {
            let rule = TargetRule {
                name: name.clone(),
                mode: MatchMode::Exact,
            };

            prop_assert!(rule.matches_title(&name));
            let suffix_title = format!("{} ", name);
            let prefix_title = format!(" {}", name);
            prop_assert!(!rule.matches_title(&suffix_title));
            prop_assert!(!rule.matches_title(&prefix_title));
        }

        #[test]
        fn contains_match_accepts_embedded_title(
            name in "[a-zA-Z0-9 _.-]{1,64}",
            prefix in "[a-zA-Z0-9 _.-]{0,16}",
            suffix in "[a-zA-Z0-9 _.-]{0,16}",
        ) {
            let rule = TargetRule {
                name: name.clone(),
                mode: MatchMode::Contains,
            };
            let title = format!("{prefix}{name}{suffix}");

            prop_assert!(rule.matches_title(&title));
        }
    }

    #[test]
    fn unknown_match_mode_defaults_to_contains() {
        assert_eq!(MatchMode::from_mode_str("exact"), MatchMode::Exact);
        assert_eq!(MatchMode::from_mode_str("EXACT"), MatchMode::Exact);
        assert_eq!(MatchMode::from_mode_str("contains"), MatchMode::Contains);
        assert_eq!(MatchMode::from_mode_str("invalid"), MatchMode::Contains);
    }
}
