#![deny(clippy::all)]

use napi::bindgen_prelude::*;
use napi::threadsafe_function::{
    ErrorStrategy, ThreadSafeCallContext, ThreadsafeFunction, ThreadsafeFunctionCallMode,
};
use napi::JsFunction;
use napi::JsObject;
use napi_derive::napi;
use parking_lot::Mutex;
use std::sync::atomic::{AtomicIsize, AtomicU32, Ordering};

#[cfg(windows)]
use ch_overlay::{MatchMode, OverlayEvent, TargetRule, TrackerConfig, WindowsTracker};

static PENDING_OVERLAY_PID: AtomicU32 = AtomicU32::new(0);
static PENDING_OVERLAY_HWND: AtomicIsize = AtomicIsize::new(0);

#[cfg(windows)]
static TRACKER: Mutex<Option<WindowsTracker>> = Mutex::new(None);

#[napi(object)]
pub struct TargetConfigJs {
    pub name: String,
    pub mode: String,
}

#[napi(js_name = "init")]
pub fn init(_license_key: Option<String>) -> bool {
    true
}

#[napi(js_name = "setOverlayPid")]
pub fn set_overlay_pid(pid: u32) {
    PENDING_OVERLAY_PID.store(pid, Ordering::Release);
    #[cfg(windows)]
    {
        if let Some(t) = TRACKER.lock().as_ref() {
            t.set_overlay_pid(pid);
        }
    }
}

#[napi(js_name = "setOverlayHwnd")]
pub fn set_overlay_hwnd(hwnd: i64) {
    PENDING_OVERLAY_HWND.store(hwnd as isize, Ordering::Release);
    #[cfg(windows)]
    {
        if let Some(t) = TRACKER.lock().as_ref() {
            t.set_overlay_hwnd(hwnd as isize);
        }
    }
}

#[napi(js_name = "focusLastTarget")]
pub fn focus_last_target() -> bool {
    #[cfg(windows)]
    {
        if let Some(t) = TRACKER.lock().as_ref() {
            return t.focus_last_target();
        }
        return false;
    }
    #[cfg(not(windows))]
    false
}

#[napi(js_name = "stopTracking")]
pub fn stop_tracking() {
    #[cfg(windows)]
    {
        drop(TRACKER.lock().take());
    }
}

fn overlay_event_to_object(env: &Env, e: &OverlayEvent) -> Result<JsObject> {
    let mut o = env.create_object()?;
    o.set_named_property("eventType", env.create_string(&e.event_type)?)?;
    o.set_named_property("targetName", env.create_string(&e.target_name)?)?;
    o.set_named_property("x", env.create_int32(e.x)?)?;
    o.set_named_property("y", env.create_int32(e.y)?)?;
    o.set_named_property("width", env.create_int32(e.width)?)?;
    o.set_named_property("height", env.create_int32(e.height)?)?;
    Ok(o)
}

#[cfg(windows)]
fn call_mode_for_event(event: &OverlayEvent) -> ThreadsafeFunctionCallMode {
    match event.event_type.as_str() {
        "focus" | "blur" | "cursor-leave" => ThreadsafeFunctionCallMode::Blocking,
        _ => ThreadsafeFunctionCallMode::NonBlocking,
    }
}

#[cfg(windows)]
#[napi(js_name = "startTracking")]
pub fn start_tracking(targets: Vec<TargetConfigJs>, callback: JsFunction) -> Result<()> {
    stop_tracking();

    let rules: Vec<TargetRule> = targets
        .into_iter()
        .map(|t| TargetRule {
            name: t.name,
            mode: MatchMode::from_str(&t.mode),
        })
        .filter(|t| !t.name.is_empty())
        .collect();

    if rules.is_empty() {
        return Err(Error::from_reason("ch-overlay: targets must not be empty"));
    }

    let config = TrackerConfig::new(rules);

    let tsfn: ThreadsafeFunction<OverlayEvent, ErrorStrategy::CalleeHandled> = callback
        .create_threadsafe_function(256, |ctx: ThreadSafeCallContext<OverlayEvent>| {
            let env = ctx.env;
            let o = overlay_event_to_object(&env, &ctx.value)?;
            Ok(vec![o.into_unknown()])
        })?;

    let tracker = WindowsTracker::spawn(config, move |ev| {
        let mode = call_mode_for_event(&ev);
        let _ = tsfn.call(Ok(ev), mode);
    })
    .map_err(|e| Error::from_reason(e.to_string()))?;

    tracker.set_overlay_pid(PENDING_OVERLAY_PID.load(Ordering::Acquire));
    tracker.set_overlay_hwnd(PENDING_OVERLAY_HWND.load(Ordering::Acquire));

    *TRACKER.lock() = Some(tracker);
    Ok(())
}

#[cfg(not(windows))]
#[napi(js_name = "startTracking")]
pub fn start_tracking(_targets: Vec<TargetConfigJs>, _callback: JsFunction) -> Result<()> {
    Err(Error::from_reason("ch-overlay-node requires Windows"))
}
