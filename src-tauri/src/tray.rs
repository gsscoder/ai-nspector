//! Keeps the app resident: a close hides the main window, and the tray icon shows it again or exits.

use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use tauri::menu::{MenuBuilder, MenuEvent};
use tauri::tray::{MouseButton, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, WebviewWindow};

use crate::error::AppError;
use crate::window::{MAIN_WINDOW, bring_to_front, platform};

const SHOW_ITEM: &str = "show";
const EXIT_ITEM: &str = "exit";
/// A frontend that runs takes an exit request at once: after this time, it is crashed or hung.
const EXIT_ANSWER_TIMEOUT: Duration = Duration::from_secs(10);

/// Managed only while the app has a tray icon.
#[derive(Default)]
struct Tray {
    /// The number of the `Exit` that the next close must obey; 0: none.
    exit_requested: AtomicU64,
    last_exit_request: AtomicU64,
}

impl Tray {
    fn request_exit(&self) -> u64 {
        let request = self.last_exit_request.fetch_add(1, Ordering::SeqCst) + 1;
        self.exit_requested.store(request, Ordering::SeqCst);
        request
    }

    /// Consumes the request, so that a close after a cancelled exit hides the window again.
    fn take_exit_request(&self) -> bool {
        self.exit_requested.swap(0, Ordering::SeqCst) != 0
    }

    /// Consumes `request` if no close took it and no later `Exit` replaced it.
    fn take_unanswered(&self, request: u64) -> bool {
        self.exit_requested
            .compare_exchange(request, 0, Ordering::SeqCst, Ordering::SeqCst)
            .is_ok()
    }
}

/// Adds the tray icon. Without it, a close ends the app.
pub fn attach(app: &AppHandle) -> Result<(), AppError> {
    let icon = app
        .default_window_icon()
        .cloned()
        .ok_or_else(|| AppError::Invalid("The app has no icon for the tray".into()))?;
    let menu = MenuBuilder::new(app)
        .text(SHOW_ITEM, "Show App")
        .separator()
        .text(EXIT_ITEM, "Exit")
        .build()
        .map_err(platform("Cannot create the tray menu"))?;
    TrayIconBuilder::new()
        .icon(icon)
        .tooltip("ai-nspector")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(on_menu_event)
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::DoubleClick {
                button: MouseButton::Left,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        })
        .build(app)
        .map_err(platform("Cannot create the tray icon"))?;
    app.manage(Tray::default());
    Ok(())
}

fn on_menu_event(app: &AppHandle, event: MenuEvent) {
    match event.id().as_ref() {
        SHOW_ITEM => show_main_window(app),
        EXIT_ITEM => exit(app),
        _ => {}
    }
}

/// Shows the main window for a caller that has no way to report an error.
pub fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
        // Best effort: the user can try again from the tray.
        let _ = bring_to_front(&window);
    }
}

/// Closes the window instead of ending the process, so that the close guard of the frontend runs.
fn exit(app: &AppHandle) {
    let (Some(tray), Some(window)) = (app.try_state::<Tray>(), app.get_webview_window(MAIN_WINDOW))
    else {
        return;
    };
    let request = tray.request_exit();
    if window.close().is_err() {
        tray.take_exit_request();
        return;
    }
    exit_unless_answered(app.clone(), request);
}

/// Ends the app when the frontend does not answer the close: it cannot be closed in another way.
fn exit_unless_answered(app: AppHandle, request: u64) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(EXIT_ANSWER_TIMEOUT).await;
        let unanswered = app
            .try_state::<Tray>()
            .is_some_and(|tray| tray.take_unanswered(request));
        if unanswered {
            app.exit(0);
        }
    });
}

#[cfg(not(target_os = "linux"))]
async fn has_tray_host() -> bool {
    true
}

/// Whether the desktop shows tray icons now. No answer counts as no: a hidden window without an
/// icon would be out of reach.
#[cfg(target_os = "linux")]
async fn has_tray_host() -> bool {
    match zbus::connection::Builder::session() {
        Ok(session_bus) => has_tray_host_on(session_bus).await,
        Err(_) => false,
    }
}

#[cfg(target_os = "linux")]
async fn has_tray_host_on(bus: zbus::connection::Builder<'_>) -> bool {
    const ANSWER_TIMEOUT: Duration = Duration::from_secs(1);

    matches!(
        tokio::time::timeout(ANSWER_TIMEOUT, is_status_notifier_host_registered(bus)).await,
        Ok(Ok(true))
    )
}

#[cfg(target_os = "linux")]
async fn is_status_notifier_host_registered(
    bus: zbus::connection::Builder<'_>,
) -> zbus::Result<bool> {
    let connection = bus.build().await?;
    let watcher: zbus::Proxy<'_> = zbus::proxy::Builder::new(&connection)
        .destination("org.kde.StatusNotifierWatcher")?
        .path("/StatusNotifierWatcher")?
        .interface("org.kde.StatusNotifierWatcher")?
        .cache_properties(zbus::proxy::CacheProperties::No)
        .build()
        .await?;
    watcher.get_property("IsStatusNotifierHostRegistered").await
}

/// Hides the main window on a close. `false`: the app must exit, because the user chose `Exit` or
/// no tray icon can show the window again.
#[tauri::command]
pub async fn hide_to_tray(window: WebviewWindow) -> Result<bool, AppError> {
    let Some(tray) = window.try_state::<Tray>() else {
        return Ok(false);
    };
    if tray.take_exit_request() || !has_tray_host().await {
        return Ok(false);
    }
    window.hide().map_err(platform("Cannot hide the window"))?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_exit_request_applies_to_one_close() {
        let tray = Tray::default();
        assert!(!tray.take_exit_request());
        tray.request_exit();
        assert!(tray.take_exit_request());
        assert!(!tray.take_exit_request());
    }

    #[test]
    fn only_a_request_that_no_close_took_is_unanswered() {
        let tray = Tray::default();
        let answered = tray.request_exit();
        tray.take_exit_request();
        assert!(!tray.take_unanswered(answered));
        let replaced = tray.request_exit();
        let latest = tray.request_exit();
        assert!(!tray.take_unanswered(replaced));
        assert!(tray.take_unanswered(latest));
        assert!(!tray.take_exit_request());
    }

    #[cfg(target_os = "linux")]
    mod tray_host {
        use std::io::{BufRead, BufReader};
        use std::process::{Child, Command, Stdio};
        use std::time::Duration;

        use tempfile::TempDir;
        use zbus::Connection;
        use zbus::connection::Builder;

        use super::super::has_tray_host_on;

        /// A private bus: the tests do not see the tray of the desktop that runs them.
        struct TestBus {
            daemon: Child,
            address: String,
            _dir: TempDir,
        }

        impl TestBus {
            /// The config has no service folder, so the bus cannot start a real watcher on demand.
            fn start() -> Self {
                let dir = tempfile::tempdir().unwrap();
                let config = dir.path().join("bus.conf");
                std::fs::write(
                    &config,
                    format!(
                        r#"<busconfig>
  <type>session</type>
  <listen>unix:path={}</listen>
  <policy context="default">
    <allow send_destination="*"/>
    <allow receive_sender="*"/>
    <allow own="*"/>
  </policy>
</busconfig>"#,
                        dir.path().join("bus").display()
                    ),
                )
                .unwrap();
                let mut daemon = Command::new("dbus-daemon")
                    .arg("--nofork")
                    .arg("--print-address")
                    .arg("--config-file")
                    .arg(&config)
                    .stdout(Stdio::piped())
                    .spawn()
                    .expect("the tray host tests need `dbus-daemon`");
                let mut address = String::new();
                // The daemon prints the address when it is ready for connections.
                BufReader::new(daemon.stdout.take().unwrap())
                    .read_line(&mut address)
                    .unwrap();
                Self {
                    daemon,
                    address: address.trim().to_owned(),
                    _dir: dir,
                }
            }

            fn client(&self) -> Builder<'_> {
                Builder::address(self.address.as_str()).unwrap()
            }

            /// The watcher is on the bus until the caller drops the connection.
            async fn serve(&self, watcher: Watcher) -> Connection {
                self.client()
                    .serve_at("/StatusNotifierWatcher", watcher)
                    .unwrap()
                    .name("org.kde.StatusNotifierWatcher")
                    .unwrap()
                    .build()
                    .await
                    .unwrap()
            }
        }

        impl Drop for TestBus {
            fn drop(&mut self) {
                let _ = self.daemon.kill();
                let _ = self.daemon.wait();
            }
        }

        enum Watcher {
            WithHost,
            WithoutHost,
            Silent,
        }

        #[zbus::interface(name = "org.kde.StatusNotifierWatcher")]
        impl Watcher {
            #[zbus(property)]
            async fn is_status_notifier_host_registered(&self) -> bool {
                match self {
                    Self::WithHost => true,
                    Self::WithoutHost => false,
                    Self::Silent => std::future::pending().await,
                }
            }
        }

        #[tokio::test]
        async fn a_registered_host_shows_icons() {
            let bus = TestBus::start();
            let _watcher = bus.serve(Watcher::WithHost).await;
            assert!(has_tray_host_on(bus.client()).await);
        }

        #[tokio::test]
        async fn a_watcher_without_a_host_shows_no_icons() {
            let bus = TestBus::start();
            let _watcher = bus.serve(Watcher::WithoutHost).await;
            assert!(!has_tray_host_on(bus.client()).await);
        }

        #[tokio::test]
        async fn a_desktop_without_a_watcher_shows_no_icons() {
            let bus = TestBus::start();
            assert!(!has_tray_host_on(bus.client()).await);
        }

        #[tokio::test]
        async fn a_host_that_stops_is_seen_at_the_next_close() {
            let bus = TestBus::start();
            let watcher = bus.serve(Watcher::WithHost).await;
            assert!(has_tray_host_on(bus.client()).await);
            watcher.close().await.unwrap();
            assert!(!has_tray_host_on(bus.client()).await);
        }

        #[tokio::test]
        async fn a_silent_watcher_does_not_block_the_close() {
            let bus = TestBus::start();
            let _watcher = bus.serve(Watcher::Silent).await;
            let answer =
                tokio::time::timeout(Duration::from_secs(10), has_tray_host_on(bus.client())).await;
            assert_eq!(answer, Ok(false));
        }

        #[tokio::test]
        async fn a_session_without_a_bus_shows_no_icons() {
            let dir = tempfile::tempdir().unwrap();
            let address = format!("unix:path={}", dir.path().join("bus").display());
            let client = Builder::address(address.as_str()).unwrap();
            assert!(!has_tray_host_on(client).await);
        }
    }
}
