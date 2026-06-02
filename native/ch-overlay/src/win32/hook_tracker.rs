use crate::config::TrackerConfig;
use crate::error::ChOverlayError;
use crate::event::OverlayEvent;
use parking_lot::Mutex;
use std::sync::atomic::{AtomicBool, AtomicIsize, AtomicU32, Ordering};
use std::sync::mpsc::sync_channel;
use std::sync::{Arc, Weak};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use super::engine::{
    active_window_matches_foreground, clear_active, focus_last_target as fg_focus,
    new_last_target_store, resolve_foreground, update_active_layout, update_cursor_sample,
    ActiveState,
};
use super::util::ThreadDpiAwarenessScope;
use crate::config::TargetRule;
use windows::Win32::Foundation::*;
use windows::Win32::UI::Accessibility::{SetWinEventHook, UnhookWinEvent, HWINEVENTHOOK};
use windows::Win32::UI::WindowsAndMessaging::*;

// winuser.h
const EVENT_SYSTEM_FOREGROUND: u32 = 0x0003;
const EVENT_SYSTEM_MINIMIZESTART: u32 = 0x0016;
const EVENT_SYSTEM_MINIMIZEEND: u32 = 0x0017;
const EVENT_OBJECT_DESTROY: u32 = 0x8001;
const EVENT_OBJECT_SHOW: u32 = 0x8002;
const EVENT_OBJECT_HIDE: u32 = 0x8003;
const EVENT_OBJECT_LOCATIONCHANGE: u32 = 0x800B;
const LAYOUT_REFRESH_INTERVAL: Duration = Duration::from_millis(250);

static GLOBAL_CTX: Mutex<Option<Weak<TrackerCtx>>> = Mutex::new(None);

pub struct TrackerCtx {
    pub running: AtomicBool,
    pub layout_dirty: AtomicBool,
    pub overlay_hwnd: AtomicIsize,
    pub overlay_pid: AtomicU32,
    pub targets: Arc<Vec<TargetRule>>,
    pub last_target_hwnd: Arc<AtomicIsize>,
    pub on_event: Arc<dyn Fn(OverlayEvent) + Send + Sync>,
}

impl TrackerCtx {
    fn mark_layout_dirty(&self) {
        self.layout_dirty.store(true, Ordering::Release);
    }
}

unsafe extern "system" fn winevent_proc(
    _h_win_event_hook: HWINEVENTHOOK,
    event: u32,
    _hwnd: HWND,
    id_object: i32,
    id_child: i32,
    _id_event_thread: u32,
    _dwms_event_time: u32,
) {
    let mark = match event {
        EVENT_SYSTEM_FOREGROUND | EVENT_SYSTEM_MINIMIZESTART | EVENT_SYSTEM_MINIMIZEEND => true,
        EVENT_OBJECT_DESTROY | EVENT_OBJECT_SHOW | EVENT_OBJECT_HIDE => id_object == 0,
        EVENT_OBJECT_LOCATIONCHANGE => id_object == 0 && id_child == 0,
        _ => false,
    };

    if !mark {
        return;
    }

    let guard = GLOBAL_CTX.lock();
    let Some(wk) = guard.as_ref() else {
        return;
    };
    let Some(ctx) = wk.upgrade() else {
        return;
    };
    drop(guard);
    ctx.mark_layout_dirty();
}

fn pump_messages() {
    unsafe {
        let mut msg = MSG::default();
        while PeekMessageW(&mut msg, HWND::default(), 0, 0, PM_REMOVE).as_bool() {
            let _ = TranslateMessage(&msg);
            let _ = DispatchMessageW(&msg);
        }
    }
}

fn wait_for_input_or_timeout(timeout: Duration) {
    let timeout_ms = timeout.as_millis().min(u32::MAX as u128) as u32;
    unsafe {
        let _ = MsgWaitForMultipleObjectsEx(None, timeout_ms, QS_ALLINPUT, MWMO_INPUTAVAILABLE);
    }
}

fn install_hooks() -> Result<(HWINEVENTHOOK, HWINEVENTHOOK), ChOverlayError> {
    let flags = WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS;
    unsafe {
        let h1 = SetWinEventHook(
            EVENT_SYSTEM_FOREGROUND,
            EVENT_SYSTEM_MINIMIZEEND,
            HMODULE::default(),
            Some(winevent_proc),
            0,
            0,
            flags,
        );
        let h2 = SetWinEventHook(
            EVENT_OBJECT_DESTROY,
            EVENT_OBJECT_LOCATIONCHANGE,
            HMODULE::default(),
            Some(winevent_proc),
            0,
            0,
            flags,
        );

        if h1.is_invalid() || h2.is_invalid() {
            if !h1.is_invalid() {
                let _ = UnhookWinEvent(h1);
            }
            if !h2.is_invalid() {
                let _ = UnhookWinEvent(h2);
            }
            return Err(ChOverlayError::HookInstallFailed);
        }
        Ok((h1, h2))
    }
}

fn run_loop(
    ctx: Arc<TrackerCtx>,
    cursor_tick: Duration,
    idle_sleep: Duration,
    hooks: (HWINEVENTHOOK, HWINEVENTHOOK),
) {
    let (h1, h2) = hooks;
    let mut active: Option<ActiveState> = None;
    // Force an immediate first layout resolve without underflowing `Instant`.
    // On Windows `Instant` is backed by QueryPerformanceCounter (epoch ≈ boot),
    // so `Instant::now() - 1h` panics ("overflow when subtracting duration from
    // instant") whenever system uptime < 1h. `layout_dirty` starts `true`, so the
    // first iteration resolves regardless; fall back to `now` if the subtraction
    // would underflow.
    let mut last_layout = Instant::now()
        .checked_sub(Duration::from_secs(3600))
        .unwrap_or_else(Instant::now);

    pump_messages();

    while ctx.running.load(Ordering::Acquire) {
        pump_messages();

        let dirty = ctx.layout_dirty.swap(false, Ordering::AcqRel);
        let targets = ctx.targets.as_slice();
        let oh = ctx.overlay_hwnd.load(Ordering::Acquire);
        let op = ctx.overlay_pid.load(Ordering::Acquire);
        let last = ctx.last_target_hwnd.as_ref();

        let mut sink = |ev: OverlayEvent| {
            (ctx.on_event)(ev);
        };

        if targets.is_empty() {
            clear_active(&mut active, &mut sink, true);
            wait_for_input_or_timeout(idle_sleep);
            continue;
        }

        if dirty || last_layout.elapsed() >= LAYOUT_REFRESH_INTERVAL {
            last_layout = Instant::now();
            match resolve_foreground(targets, oh, op) {
                None => clear_active(&mut active, &mut sink, true),
                Some((hwnd, name, x, y, w, h)) => {
                    update_active_layout(hwnd, name, x, y, w, h, last, &mut active, &mut sink);
                }
            }
        }

        let active_is_stale = active
            .as_ref()
            .map(|st| !active_window_matches_foreground(st, oh, op))
            .unwrap_or(false);
        if active_is_stale {
            clear_active(&mut active, &mut sink, true);
        }

        if let Some(st) = active.as_mut() {
            update_cursor_sample(st, &mut sink);
            wait_for_input_or_timeout(cursor_tick);
        } else {
            wait_for_input_or_timeout(idle_sleep);
        }
    }

    clear_active(&mut active, &mut |ev| (ctx.on_event)(ev), false);
    unsafe {
        let _ = UnhookWinEvent(h1);
        let _ = UnhookWinEvent(h2);
    }
}

/// Windows in-game overlay helper: **WinEvent hooks** (foreground / move / destroy) + cursor sampling.  
/// No DLL injection, no foreign process memory access.
pub struct WindowsTracker {
    ctx: Arc<TrackerCtx>,
    join: Mutex<Option<JoinHandle<()>>>,
}

impl WindowsTracker {
    pub fn spawn(
        config: TrackerConfig,
        overlay_hwnd: isize,
        overlay_pid: u32,
        on_event: impl Fn(OverlayEvent) + Send + Sync + 'static,
    ) -> Result<Self, ChOverlayError> {
        if config.targets.is_empty() {
            return Err(ChOverlayError::EmptyTargets);
        }

        let targets = Arc::new(config.targets);
        let last_target_hwnd = new_last_target_store();
        // Seed the overlay identity before the worker thread's first foreground
        // resolution so the overlay can never momentarily track itself.
        let ctx = Arc::new(TrackerCtx {
            running: AtomicBool::new(true),
            layout_dirty: AtomicBool::new(true),
            overlay_hwnd: AtomicIsize::new(overlay_hwnd),
            overlay_pid: AtomicU32::new(overlay_pid),
            targets,
            last_target_hwnd: last_target_hwnd.clone(),
            on_event: Arc::new(on_event),
        });

        {
            let mut g = GLOBAL_CTX.lock();
            *g = Some(Arc::downgrade(&ctx));
        }

        let cursor_tick = Duration::from_millis(config.cursor_tick_ms.max(1));
        let idle_sleep = Duration::from_millis(config.idle_sleep_ms.max(1));
        let ctx_thread = ctx.clone();
        let (tx, rx) = sync_channel::<Result<(), ChOverlayError>>(1);

        let handle = thread::Builder::new()
            .name("ch-overlay-hook".into())
            .spawn(move || {
                let _dpi_scope = ThreadDpiAwarenessScope::per_monitor_v2();
                let hooks = match install_hooks() {
                    Ok(h) => h,
                    Err(e) => {
                        let _ = tx.send(Err(e));
                        return;
                    }
                };
                if tx.send(Ok(())).is_err() {
                    unsafe {
                        let _ = UnhookWinEvent(hooks.0);
                        let _ = UnhookWinEvent(hooks.1);
                    }
                    return;
                }
                run_loop(ctx_thread, cursor_tick, idle_sleep, hooks);
            })
            .map_err(|e| {
                *GLOBAL_CTX.lock() = None;
                ChOverlayError::ThreadSpawn(e.to_string())
            })?;

        match rx.recv() {
            Ok(Ok(())) => Ok(Self {
                ctx,
                join: Mutex::new(Some(handle)),
            }),
            Ok(Err(e)) => {
                *GLOBAL_CTX.lock() = None;
                let _ = handle.join();
                Err(e)
            }
            Err(_) => {
                *GLOBAL_CTX.lock() = None;
                let _ = handle.join();
                Err(ChOverlayError::ThreadSpawn(
                    "ch-overlay hook thread exited before reporting status".into(),
                ))
            }
        }
    }

    pub fn set_overlay_pid(&self, pid: u32) {
        self.ctx.overlay_pid.store(pid, Ordering::Release);
        self.ctx.mark_layout_dirty();
    }

    pub fn set_overlay_hwnd(&self, hwnd: isize) {
        self.ctx.overlay_hwnd.store(hwnd, Ordering::Release);
        self.ctx.mark_layout_dirty();
    }

    pub fn focus_last_target(&self) -> bool {
        fg_focus(
            self.ctx.last_target_hwnd.as_ref(),
            self.ctx.overlay_hwnd.load(Ordering::Acquire),
            self.ctx.overlay_pid.load(Ordering::Acquire),
        )
    }

    pub fn stop(&self) {
        self.ctx.running.store(false, Ordering::Release);
        self.ctx.mark_layout_dirty();
        if let Some(h) = self.join.lock().take() {
            let _ = h.join();
        }
        *GLOBAL_CTX.lock() = None;
    }
}

impl Drop for WindowsTracker {
    fn drop(&mut self) {
        self.stop();
    }
}
