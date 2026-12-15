//! Keeps the geometry of the main window between starts: restored before the window shows, saved
//! (debounced) while the user moves or resizes it and at once when it closes.

use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use tauri::{Manager, Monitor, PhysicalPosition, PhysicalSize, WebviewWindow, WindowEvent};

use crate::error::AppError;
use crate::session::{Bounds, WindowState};
use crate::settings::{load_window_state, save_window_state};

const SAVE_DELAY: Duration = Duration::from_millis(500);
const MIN_WIDTH: u32 = 400;
const MIN_HEIGHT: u32 = 300;
/// The title bar must stay reachable: this much of the top edge of the window must lie on a monitor.
const TITLE_BAR_HEIGHT: i64 = 40;
const MIN_VISIBLE_WIDTH: i64 = 100;
/// Windows parks a minimized window here.
const MINIMIZED_POSITION: i32 = -32000;

/// What the window looks like now.
struct Observation {
    bounds: Bounds,
    minimized: bool,
    maximized: bool,
}

/// Length of the common part of two ranges; negative when they are apart.
fn overlap(start_a: i64, len_a: i64, start_b: i64, len_b: i64) -> i64 {
    (start_a + len_a).min(start_b + len_b) - start_a.max(start_b)
}

/// Whether a window with `bounds` is worth restoring: not tiny, and its title bar lies on a monitor.
/// A saved position can lie on a monitor the user has since unplugged.
fn is_restorable(bounds: Bounds, monitors: &[Bounds]) -> bool {
    bounds.width >= MIN_WIDTH
        && bounds.height >= MIN_HEIGHT
        && monitors.iter().any(|monitor| {
            overlap(
                i64::from(bounds.x),
                i64::from(bounds.width),
                i64::from(monitor.x),
                i64::from(monitor.width),
            ) >= MIN_VISIBLE_WIDTH
                && overlap(
                    i64::from(bounds.y),
                    TITLE_BAR_HEIGHT,
                    i64::from(monitor.y),
                    i64::from(monitor.height),
                ) >= TITLE_BAR_HEIGHT
        })
}

/// The state to save for `observed`, or `None` to keep the saved one: a minimized window has no
/// useful bounds. A maximized window keeps the saved normal bounds.
fn next_state(previous: Option<WindowState>, observed: &Observation) -> Option<WindowState> {
    let parked = (observed.bounds.x, observed.bounds.y) == (MINIMIZED_POSITION, MINIMIZED_POSITION);
    if observed.minimized || parked {
        return None;
    }
    Some(match previous {
        Some(previous) if observed.maximized => WindowState {
            maximized: true,
            ..previous
        },
        _ => WindowState {
            bounds: observed.bounds,
            maximized: observed.maximized,
        },
    })
}

fn monitor_bounds(monitor: &Monitor) -> Bounds {
    Bounds {
        x: monitor.position().x,
        y: monitor.position().y,
        width: monitor.size().width,
        height: monitor.size().height,
    }
}

fn platform(what: &'static str) -> impl FnOnce(tauri::Error) -> AppError {
    move |e| AppError::Platform(what.into(), e.into())
}

/// Applies the saved geometry unless it would leave the window out of reach. Call before `show`.
pub fn restore(window: &WebviewWindow) -> Result<(), AppError> {
    let Some(state) = load_window_state(window.app_handle())? else {
        return Ok(());
    };
    let monitors: Vec<Bounds> = window
        .available_monitors()
        .map_err(platform("Cannot list the monitors"))?
        .iter()
        .map(monitor_bounds)
        .collect();
    let Bounds {
        x,
        y,
        width,
        height,
    } = state.bounds;
    if !is_restorable(state.bounds, &monitors) {
        return Ok(());
    }
    // Move first: a move to a monitor with another scale factor rescales the window, so the size
    // must be set after it.
    window
        .set_position(PhysicalPosition::new(x, y))
        .map_err(platform("Cannot restore the window position"))?;
    window
        .set_size(PhysicalSize::new(width, height))
        .map_err(platform("Cannot restore the window size"))?;
    if state.maximized {
        window
            .maximize()
            .map_err(platform("Cannot maximize the window"))?;
    }
    Ok(())
}

fn save_now(window: &WebviewWindow) -> Result<(), AppError> {
    let position = window
        .outer_position()
        .map_err(platform("Cannot read the window position"))?;
    let size = window
        .inner_size()
        .map_err(platform("Cannot read the window size"))?;
    let observed = Observation {
        bounds: Bounds {
            x: position.x,
            y: position.y,
            width: size.width,
            height: size.height,
        },
        minimized: window
            .is_minimized()
            .map_err(platform("Cannot read the window state"))?,
        maximized: window
            .is_maximized()
            .map_err(platform("Cannot read the window state"))?,
    };
    let app = window.app_handle();
    match next_state(load_window_state(app)?, &observed) {
        Some(state) => save_window_state(app, state),
        None => Ok(()),
    }
}

/// Saves the geometry 500 ms after the last move or resize: a drag fires many events. The newest
/// `ticket` wins; an older timer does nothing.
fn save_later(window: &WebviewWindow, latest_ticket: &Arc<AtomicU64>) {
    let ticket = latest_ticket.fetch_add(1, Ordering::SeqCst) + 1;
    let window = window.clone();
    let latest_ticket = Arc::clone(latest_ticket);
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(SAVE_DELAY).await;
        if latest_ticket.load(Ordering::SeqCst) == ticket {
            // Best effort: a lost geometry costs the user one drag at the next start.
            let _ = save_now(&window);
        }
    });
}

/// Saves the geometry of `window` from now on.
pub fn track(window: &WebviewWindow) {
    let latest_ticket = Arc::new(AtomicU64::new(0));
    let tracked = window.clone();
    window.on_window_event(move |event| match event {
        WindowEvent::Moved(_) | WindowEvent::Resized(_) => save_later(&tracked, &latest_ticket),
        WindowEvent::CloseRequested { .. } => {
            // Cancels a pending timer: the geometry is saved here.
            latest_ticket.fetch_add(1, Ordering::SeqCst);
            let _ = save_now(&tracked);
        }
        _ => {}
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bounds(x: i32, y: i32, width: u32, height: u32) -> Bounds {
        Bounds {
            x,
            y,
            width,
            height,
        }
    }

    const PRIMARY: Bounds = Bounds {
        x: 0,
        y: 0,
        width: 1920,
        height: 1080,
    };
    const SECOND_LEFT: Bounds = Bounds {
        x: -1280,
        y: 0,
        width: 1280,
        height: 1024,
    };

    #[test]
    fn a_window_on_a_monitor_is_restorable() {
        assert!(is_restorable(bounds(100, 100, 1200, 800), &[PRIMARY]));
        assert!(is_restorable(
            bounds(-1200, 50, 1200, 800),
            &[PRIMARY, SECOND_LEFT]
        ));
    }

    #[test]
    fn a_window_on_an_unplugged_monitor_is_not_restorable() {
        assert!(!is_restorable(bounds(-1200, 50, 1200, 800), &[PRIMARY]));
        assert!(!is_restorable(bounds(100, 100, 1200, 800), &[]));
    }

    #[test]
    fn the_title_bar_and_a_usable_width_must_stay_on_a_monitor() {
        // only 50 px of width on the monitor
        assert!(!is_restorable(bounds(1870, 100, 1200, 800), &[PRIMARY]));
        assert!(is_restorable(bounds(1820, 100, 1200, 800), &[PRIMARY]));
        // title bar below the bottom edge, or above the top edge
        assert!(!is_restorable(bounds(100, 1060, 1200, 800), &[PRIMARY]));
        assert!(!is_restorable(bounds(100, -10, 1200, 800), &[PRIMARY]));
        assert!(is_restorable(bounds(100, 1040, 1200, 800), &[PRIMARY]));
    }

    #[test]
    fn a_tiny_window_is_not_restorable() {
        assert!(!is_restorable(bounds(100, 100, 399, 800), &[PRIMARY]));
        assert!(!is_restorable(bounds(100, 100, 1200, 299), &[PRIMARY]));
    }

    fn observed(bounds: Bounds, minimized: bool, maximized: bool) -> Observation {
        Observation {
            bounds,
            minimized,
            maximized,
        }
    }

    fn normal(bounds: Bounds) -> WindowState {
        WindowState {
            bounds,
            maximized: false,
        }
    }

    #[test]
    fn a_normal_window_saves_its_bounds() {
        let now = bounds(5, 6, 900, 700);
        let previous = Some(normal(bounds(1, 2, 800, 600)));
        assert_eq!(
            next_state(previous, &observed(now, false, false)),
            Some(normal(now))
        );
    }

    #[test]
    fn a_maximized_window_keeps_the_saved_normal_bounds() {
        let saved = bounds(1, 2, 800, 600);
        let screen = bounds(-8, -8, 1936, 1096);
        assert_eq!(
            next_state(Some(normal(saved)), &observed(screen, false, true)),
            Some(WindowState {
                bounds: saved,
                maximized: true
            })
        );
        assert_eq!(
            next_state(None, &observed(screen, false, true)),
            Some(WindowState {
                bounds: screen,
                maximized: true
            })
        );
    }

    #[test]
    fn a_minimized_window_saves_nothing() {
        let previous = Some(normal(bounds(1, 2, 800, 600)));
        assert_eq!(
            next_state(previous, &observed(bounds(100, 100, 800, 600), true, false)),
            None
        );
        let parked = bounds(MINIMIZED_POSITION, MINIMIZED_POSITION, 160, 28);
        assert_eq!(next_state(previous, &observed(parked, false, false)), None);
    }
}
