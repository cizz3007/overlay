use crate::config::TargetRule;
use crate::event::OverlayEvent;
use std::sync::atomic::{AtomicIsize, Ordering};
use std::sync::Arc;

use super::util::{hwnd_to_isize, should_ignore, window_bounds, window_title};
use windows::Win32::Foundation::*;
use windows::Win32::UI::WindowsAndMessaging::*;

pub struct ActiveState {
  pub hwnd: isize,
  pub target_name: String,
  pub x: i32,
  pub y: i32,
  pub width: i32,
  pub height: i32,
  pub cursor_inside: bool,
  pub last_cx: i32,
  pub last_cy: i32,
}

pub fn resolve_foreground(
  targets: &[TargetRule],
  overlay_hwnd: isize,
  overlay_pid: u32,
) -> Option<(isize, String, i32, i32, i32, i32)> {
  unsafe {
    let fg = GetForegroundWindow();
    if fg.0.is_null() || should_ignore(fg, overlay_hwnd, overlay_pid) {
      return None;
    }
    let title = window_title(fg);
    let matched = targets.iter().find(|t| t.matches_title(&title))?;
    let (x, y, w, h) = window_bounds(fg)?;
    Some((hwnd_to_isize(fg), matched.name.clone(), x, y, w, h))
  }
}

pub fn update_cursor_sample(
  st: &mut ActiveState,
  emit: &mut dyn FnMut(OverlayEvent),
) {
  let cursor = unsafe {
    let mut p = POINT::default();
    if GetCursorPos(std::ptr::addr_of_mut!(p)).is_err() {
      None
    } else {
      Some((p.x, p.y))
    }
  };

  let Some((cx, cy)) = cursor else {
    if st.cursor_inside {
      emit(OverlayEvent::cursor_leave(st.target_name.clone()));
      st.cursor_inside = false;
    }
    return;
  };

  let inside = cx >= st.x
    && cx <= st.x + st.width
    && cy >= st.y
    && cy <= st.y + st.height;

  if !inside {
    if st.cursor_inside {
      emit(OverlayEvent::cursor_leave(st.target_name.clone()));
    }
    st.cursor_inside = false;
    return;
  }

  let rx = cx - st.x;
  let ry = cy - st.y;
  if !st.cursor_inside || st.last_cx != rx || st.last_cy != ry {
    emit(OverlayEvent::cursor(st.target_name.clone(), rx, ry));
  }
  st.cursor_inside = true;
  st.last_cx = rx;
  st.last_cy = ry;
}

pub fn clear_active(active: &mut Option<ActiveState>, emit: &mut dyn FnMut(OverlayEvent), blur: bool) {
  if active.is_none() {
    return;
  }
  if blur {
    emit(OverlayEvent::blur());
  }
  *active = None;
}

pub fn enter_active(
  hwnd: isize,
  target_name: String,
  x: i32,
  y: i32,
  width: i32,
  height: i32,
  last_target: &AtomicIsize,
  active: &mut Option<ActiveState>,
  emit: &mut dyn FnMut(OverlayEvent),
) {
  last_target.store(hwnd, Ordering::SeqCst);
  *active = Some(ActiveState {
    hwnd,
    target_name: target_name.clone(),
    x,
    y,
    width,
    height,
    cursor_inside: false,
    last_cx: 0,
    last_cy: 0,
  });
  emit(OverlayEvent::focus(target_name, x, y, width, height));
}

pub fn update_active_layout(
  hwnd: isize,
  target_name: String,
  x: i32,
  y: i32,
  width: i32,
  height: i32,
  last_target: &AtomicIsize,
  active: &mut Option<ActiveState>,
  emit: &mut dyn FnMut(OverlayEvent),
) {
  if active.is_none() {
    enter_active(hwnd, target_name, x, y, width, height, last_target, active, emit);
    return;
  }
  let cur = active.as_ref().unwrap();
  if cur.hwnd != hwnd {
    clear_active(active, emit, true);
    enter_active(hwnd, target_name, x, y, width, height, last_target, active, emit);
    return;
  }

  let emit_focus = cur.target_name != target_name;
  let emit_move =
    !emit_focus && (cur.x != x || cur.y != y || cur.width != width || cur.height != height);

  if let Some(s) = active.as_mut() {
    s.target_name = target_name.clone();
    s.x = x;
    s.y = y;
    s.width = width;
    s.height = height;
  }

  if emit_focus {
    emit(OverlayEvent::focus(target_name, x, y, width, height));
    return;
  }

  if emit_move {
    emit(OverlayEvent::move_rect(target_name, x, y, width, height));
  }
}

/// Shared handle for `focus_last_target` from any thread.
pub type LastTargetStore = Arc<AtomicIsize>;

pub fn new_last_target_store() -> LastTargetStore {
  Arc::new(AtomicIsize::new(0))
}

pub fn focus_last_target(last: &AtomicIsize) -> bool {
  let h = last.load(Ordering::SeqCst);
  if h == 0 {
    return false;
  }
  unsafe {
    let hwnd = HWND(h as *mut _);
    SetForegroundWindow(hwnd).as_bool()
  }
}
