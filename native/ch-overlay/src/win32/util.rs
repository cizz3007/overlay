use windows::Win32::Foundation::*;
use windows::Win32::Graphics::Dwm::*;
use windows::Win32::UI::HiDpi::{
  SetThreadDpiAwarenessContext, DPI_AWARENESS_CONTEXT, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
};
use windows::Win32::UI::WindowsAndMessaging::*;

pub struct ThreadDpiAwarenessScope {
  previous: DPI_AWARENESS_CONTEXT,
}

impl ThreadDpiAwarenessScope {
  pub fn per_monitor_v2() -> Self {
    let previous =
      unsafe { SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) };
    Self { previous }
  }
}

impl Drop for ThreadDpiAwarenessScope {
  fn drop(&mut self) {
    if !self.previous.is_invalid() {
      unsafe {
        let _ = SetThreadDpiAwarenessContext(self.previous);
      }
    }
  }
}

pub fn hwnd_to_isize(hwnd: HWND) -> isize {
  hwnd.0 as isize
}

pub fn window_title(hwnd: HWND) -> String {
  // Query the length first so long titles are not silently truncated. A fixed
  // 512-unit buffer previously broke `exact` matches for longer window titles.
  let len = unsafe { GetWindowTextLengthW(hwnd) };
  if len <= 0 {
    return String::new();
  }
  let mut buf = vec![0u16; len as usize + 1];
  let n = unsafe { GetWindowTextW(hwnd, &mut buf) };
  if n <= 0 {
    return String::new();
  }
  String::from_utf16_lossy(&buf[..(n as usize).min(buf.len())])
}

pub fn window_pid(hwnd: HWND) -> u32 {
  let mut pid = 0u32;
  unsafe {
    GetWindowThreadProcessId(hwnd, Some(std::ptr::addr_of_mut!(pid)));
  }
  pid
}

pub fn window_bounds(hwnd: HWND) -> Option<(i32, i32, i32, i32)> {
  unsafe {
    let mut rect = RECT::default();
    let cb = std::mem::size_of::<RECT>() as u32;
    let ptr = std::ptr::addr_of_mut!(rect) as *mut std::ffi::c_void;
    if DwmGetWindowAttribute(hwnd, DWMWA_EXTENDED_FRAME_BOUNDS, ptr, cb).is_ok() {
      let w = rect.right - rect.left;
      let h = rect.bottom - rect.top;
      if w > 0 && h > 0 {
        return Some((rect.left, rect.top, w, h));
      }
    }
    let mut rect2 = RECT::default();
    if GetWindowRect(hwnd, std::ptr::addr_of_mut!(rect2)).is_ok() {
      let w = rect2.right - rect2.left;
      let h = rect2.bottom - rect2.top;
      if w > 0 && h > 0 {
        return Some((rect2.left, rect2.top, w, h));
      }
    }
  }
  None
}

pub fn should_ignore(hwnd: HWND, overlay_hwnd: isize, overlay_pid: u32) -> bool {
  if hwnd.0.is_null() {
    return true;
  }
  let h = hwnd_to_isize(hwnd);
  if overlay_hwnd != 0 && h == overlay_hwnd {
    return true;
  }
  // SAFETY: The HWND is supplied by Win32 foreground/hook APIs and is only queried here.
  unsafe {
    if !IsWindow(hwnd).as_bool() {
      return true;
    }
    if !IsWindowVisible(hwnd).as_bool() {
      return true;
    }
    if IsIconic(hwnd).as_bool() {
      return true;
    }
    if overlay_pid > 0 && window_pid(hwnd) == overlay_pid {
      return true;
    }
  }
  false
}

/// Lightweight validity check for `focus_last_target`: the handle must still be a
/// real window and must not be our own overlay. Intentionally does NOT check
/// visibility/iconic so a minimized target can still be reactivated.
pub fn is_valid_focus_target(hwnd: HWND, overlay_hwnd: isize, overlay_pid: u32) -> bool {
  if hwnd.0.is_null() {
    return false;
  }
  let h = hwnd_to_isize(hwnd);
  if overlay_hwnd != 0 && h == overlay_hwnd {
    return false;
  }
  // SAFETY: The HWND comes from the tracker's last-target store and is only queried here.
  unsafe {
    if !IsWindow(hwnd).as_bool() {
      return false;
    }
    if overlay_pid > 0 && window_pid(hwnd) == overlay_pid {
      return false;
    }
  }
  true
}
