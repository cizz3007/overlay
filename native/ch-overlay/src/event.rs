/// Payload aligned with the Electron overlay renderer (`stratum:event` / PS tracker JSON).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OverlayEvent {
  pub event_type: String,
  pub target_name: String,
  pub x: i32,
  pub y: i32,
  pub width: i32,
  pub height: i32,
}

impl OverlayEvent {
  pub fn focus(target_name: impl Into<String>, x: i32, y: i32, width: i32, height: i32) -> Self {
    Self {
      event_type: "focus".into(),
      target_name: target_name.into(),
      x,
      y,
      width,
      height,
    }
  }

  pub fn move_rect(target_name: impl Into<String>, x: i32, y: i32, width: i32, height: i32) -> Self {
    Self {
      event_type: "move".into(),
      target_name: target_name.into(),
      x,
      y,
      width,
      height,
    }
  }

  pub fn blur() -> Self {
    Self {
      event_type: "blur".into(),
      target_name: String::new(),
      x: 0,
      y: 0,
      width: 0,
      height: 0,
    }
  }

  pub fn cursor(target_name: impl Into<String>, rel_x: i32, rel_y: i32) -> Self {
    Self {
      event_type: "cursor".into(),
      target_name: target_name.into(),
      x: rel_x,
      y: rel_y,
      width: 0,
      height: 0,
    }
  }

  pub fn cursor_leave(target_name: impl Into<String>) -> Self {
    Self {
      event_type: "cursor-leave".into(),
      target_name: target_name.into(),
      x: 0,
      y: 0,
      width: 0,
      height: 0,
    }
  }
}
