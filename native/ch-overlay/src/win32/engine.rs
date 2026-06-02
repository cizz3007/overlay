use crate::config::TargetRule;
use crate::event::OverlayEvent;
use std::sync::atomic::{AtomicIsize, Ordering};
use std::sync::Arc;

use super::util::{
    hwnd_to_isize, is_valid_focus_target, should_ignore, window_bounds, window_title,
};
use windows::Win32::Foundation::*;
use windows::Win32::System::Threading::{AttachThreadInput, GetCurrentThreadId};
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
) -> Option<(isize, &str, i32, i32, i32, i32)> {
    unsafe {
        let fg = GetForegroundWindow();
        if fg.0.is_null() || should_ignore(fg, overlay_hwnd, overlay_pid) {
            return None;
        }
        let title = window_title(fg);
        let matched = targets.iter().find(|t| t.matches_title(&title))?;
        let (x, y, w, h) = window_bounds(fg)?;
        Some((hwnd_to_isize(fg), matched.name.as_str(), x, y, w, h))
    }
}

pub fn update_cursor_sample(st: &mut ActiveState, emit: &mut dyn FnMut(OverlayEvent)) {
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

    let right = st.x.saturating_add(st.width);
    let bottom = st.y.saturating_add(st.height);
    let inside = cx >= st.x && cx < right && cy >= st.y && cy < bottom;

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

pub fn active_window_matches_foreground(
    st: &ActiveState,
    overlay_hwnd: isize,
    overlay_pid: u32,
) -> bool {
    // SAFETY: The stored HWND came from Win32 foreground resolution; this block only queries
    // current window state before allowing cursor sampling to continue.
    unsafe {
        let hwnd = HWND(st.hwnd as *mut _);
        if should_ignore(hwnd, overlay_hwnd, overlay_pid) {
            return false;
        }

        let foreground = GetForegroundWindow();
        !foreground.0.is_null() && hwnd_to_isize(foreground) == st.hwnd
    }
}

pub fn clear_active(
    active: &mut Option<ActiveState>,
    emit: &mut dyn FnMut(OverlayEvent),
    blur: bool,
) {
    if active.is_none() {
        return;
    }
    if blur {
        emit(OverlayEvent::blur());
    }
    *active = None;
}

#[allow(clippy::too_many_arguments)]
pub fn enter_active(
    hwnd: isize,
    target_name: &str,
    x: i32,
    y: i32,
    width: i32,
    height: i32,
    last_target: &AtomicIsize,
    active: &mut Option<ActiveState>,
    emit: &mut dyn FnMut(OverlayEvent),
) {
    last_target.store(hwnd, Ordering::Release);
    *active = Some(ActiveState {
        hwnd,
        target_name: target_name.to_owned(),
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

#[allow(clippy::too_many_arguments)]
pub fn update_active_layout(
    hwnd: isize,
    target_name: &str,
    x: i32,
    y: i32,
    width: i32,
    height: i32,
    last_target: &AtomicIsize,
    active: &mut Option<ActiveState>,
    emit: &mut dyn FnMut(OverlayEvent),
) {
    if active.is_none() {
        enter_active(
            hwnd,
            target_name,
            x,
            y,
            width,
            height,
            last_target,
            active,
            emit,
        );
        return;
    }
    let cur = active.as_ref().unwrap();
    if cur.hwnd != hwnd {
        clear_active(active, emit, true);
        enter_active(
            hwnd,
            target_name,
            x,
            y,
            width,
            height,
            last_target,
            active,
            emit,
        );
        return;
    }

    let emit_focus = cur.target_name != target_name;
    let emit_move =
        !emit_focus && (cur.x != x || cur.y != y || cur.width != width || cur.height != height);

    if let Some(s) = active.as_mut() {
        if emit_focus {
            s.target_name.clear();
            s.target_name.push_str(target_name);
        }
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

pub fn focus_last_target(last: &AtomicIsize, overlay_hwnd: isize, overlay_pid: u32) -> bool {
    let h = last.load(Ordering::Acquire);
    if h == 0 {
        return false;
    }

    let hwnd = HWND(h as *mut _);
    if !is_valid_focus_target(hwnd, overlay_hwnd, overlay_pid) {
        // The remembered window is gone (or is our own overlay). Drop the stale
        // handle so a recycled HWND is never forced to the foreground.
        last.store(0, Ordering::Release);
        return false;
    }

    // A bare SetForegroundWindow from a process that does not own the foreground
    // is subject to Windows' foreground lock and often only flashes the taskbar.
    // Briefly attach our input queue to the foreground and target threads so the
    // activation is actually honored, then detach.
    unsafe {
        let current_tid = GetCurrentThreadId();
        let target_tid = GetWindowThreadProcessId(hwnd, None);
        let foreground = GetForegroundWindow();
        let foreground_tid = if foreground.0.is_null() {
            0
        } else {
            GetWindowThreadProcessId(foreground, None)
        };

        let attached_fg = foreground_tid != 0
            && foreground_tid != current_tid
            && AttachThreadInput(current_tid, foreground_tid, BOOL::from(true)).as_bool();
        let attached_target = target_tid != 0
            && target_tid != current_tid
            && target_tid != foreground_tid
            && AttachThreadInput(current_tid, target_tid, BOOL::from(true)).as_bool();

        let _ = AllowSetForegroundWindow(ASFW_ANY);
        let focused = SetForegroundWindow(hwnd).as_bool();
        let _ = BringWindowToTop(hwnd);

        if attached_target {
            let _ = AttachThreadInput(current_tid, target_tid, BOOL::from(false));
        }
        if attached_fg {
            let _ = AttachThreadInput(current_tid, foreground_tid, BOOL::from(false));
        }

        focused
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use proptest::prelude::*;

    fn collect_event_types(events: &[OverlayEvent]) -> Vec<&str> {
        events
            .iter()
            .map(|event| event.event_type.as_str())
            .collect()
    }

    #[test]
    fn update_active_layout_emits_focus_then_stays_quiet_for_same_state() {
        let last_target = AtomicIsize::new(0);
        let mut active = None;
        let mut events = Vec::new();

        update_active_layout(
            10,
            "GameWindow",
            100,
            200,
            300,
            400,
            &last_target,
            &mut active,
            &mut |event| events.push(event),
        );
        update_active_layout(
            10,
            "GameWindow",
            100,
            200,
            300,
            400,
            &last_target,
            &mut active,
            &mut |event| events.push(event),
        );

        assert_eq!(collect_event_types(&events), vec!["focus"]);
        assert_eq!(last_target.load(Ordering::Acquire), 10);
    }

    #[test]
    fn update_active_layout_emits_move_for_same_window_bounds_change() {
        let last_target = AtomicIsize::new(0);
        let mut active = None;
        let mut events = Vec::new();

        update_active_layout(
            10,
            "GameWindow",
            100,
            200,
            300,
            400,
            &last_target,
            &mut active,
            &mut |event| events.push(event),
        );
        update_active_layout(
            10,
            "GameWindow",
            120,
            220,
            300,
            400,
            &last_target,
            &mut active,
            &mut |event| events.push(event),
        );

        assert_eq!(collect_event_types(&events), vec!["focus", "move"]);
    }

    #[test]
    fn update_active_layout_emits_blur_then_focus_for_window_switch() {
        let last_target = AtomicIsize::new(0);
        let mut active = None;
        let mut events = Vec::new();

        update_active_layout(
            10,
            "GameWindow",
            100,
            200,
            300,
            400,
            &last_target,
            &mut active,
            &mut |event| events.push(event),
        );
        update_active_layout(
            20,
            "GameWindow",
            100,
            200,
            300,
            400,
            &last_target,
            &mut active,
            &mut |event| events.push(event),
        );

        assert_eq!(collect_event_types(&events), vec!["focus", "blur", "focus"]);
        assert_eq!(last_target.load(Ordering::Acquire), 20);
    }

    #[test]
    fn clear_active_emits_blur_and_removes_active_state() {
        let mut active = Some(ActiveState {
            hwnd: 10,
            target_name: "GameWindow".to_owned(),
            x: 100,
            y: 200,
            width: 300,
            height: 400,
            cursor_inside: true,
            last_cx: 12,
            last_cy: 24,
        });
        let mut events = Vec::new();

        clear_active(&mut active, &mut |event| events.push(event), true);

        assert!(active.is_none());
        assert_eq!(collect_event_types(&events), vec!["blur"]);
    }

    #[test]
    fn clear_active_can_remove_state_without_blur_event() {
        let mut active = Some(ActiveState {
            hwnd: 10,
            target_name: "GameWindow".to_owned(),
            x: 100,
            y: 200,
            width: 300,
            height: 400,
            cursor_inside: true,
            last_cx: 12,
            last_cy: 24,
        });
        let mut events = Vec::new();

        clear_active(&mut active, &mut |event| events.push(event), false);

        assert!(active.is_none());
        assert!(events.is_empty());
    }

    #[test]
    fn clear_active_is_noop_when_already_inactive() {
        let mut active = None;
        let mut events = Vec::new();

        clear_active(&mut active, &mut |event| events.push(event), true);

        assert!(active.is_none());
        assert!(events.is_empty());
    }

    proptest! {
        #[test]
        fn identical_layout_for_same_window_never_emits_duplicate_events(
            hwnd in 1isize..100_000,
            target_name in "[a-zA-Z0-9 _.-]{1,64}",
            x in -20_000i32..20_000,
            y in -20_000i32..20_000,
            width in 1i32..20_000,
            height in 1i32..20_000,
        ) {
            let last_target = AtomicIsize::new(0);
            let mut active = None;
            let mut events = Vec::new();

            for _ in 0..4 {
                update_active_layout(
                    hwnd,
                    &target_name,
                    x,
                    y,
                    width,
                    height,
                    &last_target,
                    &mut active,
                    &mut |event| events.push(event),
                );
            }

            prop_assert_eq!(collect_event_types(&events), vec!["focus"]);
            prop_assert_eq!(last_target.load(Ordering::Acquire), hwnd);
            let state = active.as_ref().expect("active state should be present");
            prop_assert_eq!(state.hwnd, hwnd);
            prop_assert_eq!(state.target_name.as_str(), target_name.as_str());
            prop_assert_eq!(state.x, x);
            prop_assert_eq!(state.y, y);
            prop_assert_eq!(state.width, width);
            prop_assert_eq!(state.height, height);
        }

        #[test]
        fn layout_change_for_same_window_emits_focus_then_move(
            hwnd in 1isize..100_000,
            target_name in "[a-zA-Z0-9 _.-]{1,64}",
            x in -20_000i32..20_000,
            y in -20_000i32..20_000,
            width in 1i32..20_000,
            height in 1i32..20_000,
            dx in 1i32..1_000,
            dy in 1i32..1_000,
        ) {
            let last_target = AtomicIsize::new(0);
            let mut active = None;
            let mut events = Vec::new();

            update_active_layout(
                hwnd,
                &target_name,
                x,
                y,
                width,
                height,
                &last_target,
                &mut active,
                &mut |event| events.push(event),
            );
            update_active_layout(
                hwnd,
                &target_name,
                x + dx,
                y + dy,
                width,
                height,
                &last_target,
                &mut active,
                &mut |event| events.push(event),
            );

            prop_assert_eq!(collect_event_types(&events), vec!["focus", "move"]);
            let move_event = events.last().expect("move event should be present");
            prop_assert_eq!(move_event.x, x + dx);
            prop_assert_eq!(move_event.y, y + dy);
        }
    }
}
