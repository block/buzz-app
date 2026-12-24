//! Tray icon on Windows (the notification area) and Linux.
//!
//! Closing the main window there hides it (see the `CloseRequested` handler),
//! so running agents keep working and notifications keep arriving. This icon
//! is the way back: its menu offers Open and Quit, and on Windows a left click
//! opens Buzz. Linux panels show the menu for every click. Once the window is
//! hidden the icon is the way to quit, since Alt+F4 and the taskbar's Close
//! only close the window.
#[cfg(windows)]
use std::{fs::OpenOptions, io::ErrorKind, path::Path};

use std::sync::atomic::{AtomicBool, Ordering};

use tauri::{
    image::Image,
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager, Runtime,
};

/// Until the page reports the saved choice, closing keeps Buzz running.
static KEEP_RUNNING: AtomicBool = AtomicBool::new(true);
/// Whether the icon has a dot, also while it is hidden.
static UNREAD: AtomicBool = AtomicBool::new(false);

const TRAY_ID: &str = "buzz-tray";
const OPEN_ID: &str = "tray-open";
const QUIT_ID: &str = "tray-quit";
/// In the app data dir once the first close has said where Buzz went.
#[cfg(windows)]
const CLOSE_HINT_MARKER: &str = "windows-close-hint-shown";

#[derive(Debug, PartialEq, Eq)]
enum TrayCommand {
    Open,
    Quit,
}

fn command(id: &str) -> Option<TrayCommand> {
    match id {
        OPEN_ID => Some(TrayCommand::Open),
        QUIT_ID => Some(TrayCommand::Quit),
        _ => None,
    }
}

/// Only a left-button release opens Buzz: the right button belongs to the
/// menu, and each click also reports a press.
fn opens(event: &TrayIconEvent) -> bool {
    matches!(
        event,
        TrayIconEvent::Click {
            button: MouseButton::Left,
            button_state: MouseButtonState::Up,
            ..
        }
    )
}

/// Whether the system has an indicator library. The tray panics when it finds
/// none, which would stop Buzz from starting; packaged builds bring their own.
#[cfg(target_os = "linux")]
fn indicator_library() -> bool {
    [
        c"libayatana-appindicator3.so.1",
        c"libappindicator3.so.1",
        c"libayatana-appindicator3.so",
        c"libappindicator3.so",
    ]
    .iter()
    // SAFETY: each name is a valid C string. The handle stays open, as the
    // tray loads the same library next.
    .any(|name| !unsafe { libc::dlopen(name.as_ptr(), libc::RTLD_LAZY) }.is_null())
}

/// Adds Buzz's icon, which lasts as long as the app.
pub(crate) fn install<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    #[cfg(target_os = "linux")]
    if !indicator_library() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::NotFound,
            "no AppIndicator library is installed",
        )
        .into());
    }
    let menu = Menu::with_items(
        app,
        &[
            &MenuItem::with_id(app, OPEN_ID, "Open Buzz", true, None::<&str>)?,
            &MenuItem::with_id(app, QUIT_ID, "Quit Buzz", true, None::<&str>)?,
        ],
    )?;
    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .menu(&menu)
        .tooltip("Buzz")
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match command(event.id.as_ref()) {
            Some(TrayCommand::Open) => crate::deep_links::focus_main(app),
            // The same exit as quitting from the app menu: agents stop with Buzz.
            Some(TrayCommand::Quit) => app.exit(0),
            None => {}
        })
        .on_tray_icon_event(|tray, event| {
            if opens(&event) {
                crate::deep_links::focus_main(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)?;
    Ok(())
}

/// Whether closing the window should hide it: the owner has not turned that
/// off, and Buzz's icon is showing, so a closed window can come back.
pub(crate) fn installed<R: Runtime>(app: &AppHandle<R>) -> bool {
    KEEP_RUNNING.load(Ordering::Relaxed) && app.tray_by_id(TRAY_ID).is_some() && shown()
}

/// The owner's choice in Settings → Notifications. Off, closing the window
/// quits Buzz and the icon goes away. The page reports it only once it has
/// started, so the window may have been closed, and hidden, before that.
#[tauri::command]
pub(crate) fn close_to_tray_set<R: Runtime>(
    window: tauri::WebviewWindow<R>,
    enabled: bool,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Only the main window chooses what closing it does".into());
    }
    let hidden = !window.is_visible().unwrap_or(true);
    choose(&window, enabled, hidden, |on| {
        show_icon(window.app_handle(), on)
    })
}

fn choose<R: Runtime>(
    window: &tauri::WebviewWindow<R>,
    enabled: bool,
    hidden: bool,
    show_icon: impl FnOnce(bool) -> Result<(), String>,
) -> Result<(), String> {
    // Only a close hides the main window here. With the icon gone too, nothing
    // could bring it back, so close it again: now that takes the ordinary way out.
    if hidden && !enabled {
        KEEP_RUNNING.store(false, Ordering::Relaxed);
        return window.close().map_err(|e| e.to_string());
    }
    let shown = show_icon(enabled);
    // Without its icon a hidden window could not come back, so closing quits.
    KEEP_RUNNING.store(enabled && shown.is_ok(), Ordering::Relaxed);
    shown?;
    draw(window.app_handle())
}

fn show_icon<R: Runtime>(app: &AppHandle<R>, visible: bool) -> Result<(), String> {
    let Some(icon) = app.tray_by_id(TRAY_ID) else {
        return Ok(());
    };
    icon.set_visible(visible).map_err(|e| e.to_string())?;
    if visible {
        // On Windows the call above succeeds even when the icon stays hidden;
        // changing a hidden icon is refused, so this tells the two apart.
        icon.set_tooltip(Some("Buzz")).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(windows)]
fn shown() -> bool {
    true
}

/// Linux has an icon only where a panel shows them. Some desktops, such as
/// GNOME without an extension, do not; a hidden window would be stranded there.
/// Asked at each close, since a panel can start after Buzz.
#[cfg(target_os = "linux")]
fn shown() -> bool {
    use gtk::{gio, glib};
    const WATCHER: &str = "org.kde.StatusNotifierWatcher";
    gio::bus_get_sync(gio::BusType::Session, gio::Cancellable::NONE)
        .and_then(|bus| {
            bus.call_sync(
                Some(WATCHER),
                "/StatusNotifierWatcher",
                "org.freedesktop.DBus.Properties",
                "Get",
                Some(&(WATCHER, "IsStatusNotifierHostRegistered").into()),
                Some(glib::VariantTy::new("(v)").expect("a valid type")),
                gio::DBusCallFlags::NONE,
                // The close button waits on this; a stuck panel means no tray.
                500,
                gio::Cancellable::NONE,
            )
        })
        .ok()
        .and_then(|reply| reply.child_value(0).as_variant()?.get::<bool>())
        .unwrap_or(false)
}

/// Whether this is the first close to report. Creating the marker is the
/// claim, so a marker that cannot be written skips the hint instead of
/// repeating it on every close.
#[cfg(windows)]
fn first_close(data_dir: &Path) -> bool {
    let claimed = std::fs::create_dir_all(data_dir).and_then(|()| {
        OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(data_dir.join(CLOSE_HINT_MARKER))
    });
    match claimed {
        Ok(_) => true,
        Err(error) if error.kind() == ErrorKind::AlreadyExists => false,
        Err(error) => {
            eprintln!("Could not record the close hint: {error}");
            false
        }
    }
}

/// Closing quits most Windows apps, so the first close says once that Buzz is
/// still running and where its icon is.
#[cfg(windows)]
pub(crate) fn hint_first_close<R: Runtime>(app: &AppHandle<R>) {
    let Ok(data_dir) = app.path().app_data_dir() else {
        return;
    };
    if !first_close(&data_dir) {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let shown = crate::notifications::toast_app_id(&app).and_then(|id| {
            tauri_winrt_notification::Toast::new(&id)
                .title("Buzz is still running")
                .text1("Closing the window keeps Buzz in the notification area. Right-click its icon to quit.")
                .show()
                .map_err(|e| e.to_string())
        });
        if let Err(error) = shown {
            eprintln!("Could not show the close hint: {error}");
        }
    });
}

/// Marks the icon with a dot while there is unread activity, as the Dock badge
/// does on macOS.
pub(crate) fn unread<R: Runtime>(app: &AppHandle<R>, unread: bool) -> Result<(), String> {
    UNREAD.store(unread, Ordering::Relaxed);
    draw(app)
}

/// Draws the icon as it should look now. Windows refuses to change an icon that
/// is hidden, so that waits until the icon is back.
fn draw<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    if !KEEP_RUNNING.load(Ordering::Relaxed) {
        return Ok(());
    }
    let (Some(tray), Some(icon)) = (app.tray_by_id(TRAY_ID), app.default_window_icon()) else {
        return Ok(());
    };
    let icon = if UNREAD.load(Ordering::Relaxed) {
        dotted(icon)
    } else {
        icon.clone()
    };
    tray.set_icon(Some(icon)).map_err(|e| e.to_string())
}

/// The icon with a small red dot in its top-right corner. The dot has smooth
/// edges and a clear ring around it cut out of the icon, so it never touches
/// the artwork and still reads at the 16 pixels a notification area gives it.
fn dotted(icon: &Image<'_>) -> Image<'static> {
    const RED: [u8; 3] = [0xE5, 0x39, 0x35];
    let (width, height) = (icon.width() as usize, icon.height() as usize);
    let side = width.min(height) as f32;
    let (radius, ring, inset) = (side * 0.15, side * 0.07, side * 0.02);
    let (center_x, center_y) = (width as f32 - radius - inset, radius + inset);
    let mut rgba = icon.rgba().to_vec();
    for (index, pixel) in rgba.as_chunks_mut::<4>().0.iter_mut().enumerate() {
        let (x, y) = ((index % width) as f32 + 0.5, (index / width) as f32 + 0.5);
        let distance = ((x - center_x).powi(2) + (y - center_y).powi(2)).sqrt();
        // How much of this pixel the dot covers, and how much artwork the ring leaves.
        let dot = (radius - distance + 0.5).clamp(0.0, 1.0);
        let kept = (distance - radius - ring + 0.5).clamp(0.0, 1.0);
        if dot == 0.0 && kept == 1.0 {
            continue;
        }
        let under = f32::from(pixel[3]) / 255.0 * kept * (1.0 - dot);
        let alpha = dot + under;
        for channel in 0..3 {
            pixel[channel] = if alpha > 0.0 {
                ((f32::from(RED[channel]) * dot + f32::from(pixel[channel]) * under) / alpha)
                    .round() as u8
            } else {
                0
            };
        }
        pixel[3] = (alpha * 255.0).round() as u8;
    }
    Image::new_owned(rgba, icon.width(), icon.height())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Tests that read or set the owner's choice take turns: it is one per process.
    static CHOICE: std::sync::Mutex<()> = std::sync::Mutex::new(());

    // Linux needs a display and a panel to build and show the icon.
    #[cfg(windows)]
    #[test]
    fn installed_only_after_install() {
        let _choice = CHOICE.lock().unwrap_or_else(|e| e.into_inner());
        let app = tauri::test::mock_builder()
            .build(crate::app_context())
            .expect("mock app");
        assert!(!installed(app.handle()));
        install(app.handle()).expect("tray icon");
        assert!(installed(app.handle()));

        // Unread messages can come while the owner has the icon hidden.
        let main = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .expect("main window");
        let show = |on| show_icon(app.handle(), on);
        choose(&main, false, false, show).expect("turned off");
        let marked = unread(app.handle(), true);
        choose(&main, true, false, show).expect("turned on");
        assert_eq!(marked, Ok(()));
    }

    #[test]
    fn turning_it_off_closes_only_a_hidden_window() {
        let _choice = CHOICE.lock().unwrap_or_else(|e| e.into_inner());
        let app = tauri::test::mock_builder()
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .expect("mock app");
        let main = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .expect("main window");
        let (closed, closes) = std::sync::mpsc::channel();
        let mut turns = 0;
        // The app ends once its only window has closed.
        app.run(move |_, event| match event {
            tauri::RunEvent::Ready => {
                choose(&main, true, true, |_| Ok(())).expect("kept");
                choose(&main, false, false, |_| Ok(())).expect("turned off while open");
            }
            tauri::RunEvent::MainEventsCleared => {
                turns += 1;
                assert!(turns < 4, "the hidden window was never closed");
                if turns == 2 {
                    choose(&main, false, true, |_| Ok(())).expect("turned off while hidden");
                }
            }
            tauri::RunEvent::WindowEvent {
                event: tauri::WindowEvent::CloseRequested { .. },
                ..
            } => closed.send(turns).expect("recorded"),
            _ => {}
        });
        KEEP_RUNNING.store(true, Ordering::Relaxed);
        assert_eq!(closes.iter().collect::<Vec<_>>(), [2]);
    }

    #[test]
    fn closing_hides_only_while_the_icon_could_be_shown() {
        let _choice = CHOICE.lock().unwrap_or_else(|e| e.into_inner());
        let app = tauri::test::mock_builder()
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .expect("mock app");
        let main = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .expect("main window");
        let hides = || KEEP_RUNNING.load(Ordering::Relaxed);
        choose(&main, false, false, |_| Ok(())).expect("turned off");
        choose(&main, true, false, |_| Err("no icon".into())).expect_err("reported");
        let after_failure = hides();
        choose(&main, true, false, |_| Ok(())).expect("tried again");
        let after_retry = hides();
        KEEP_RUNNING.store(true, Ordering::Relaxed);
        assert_eq!((after_failure, after_retry), (false, true));
    }

    #[cfg(windows)]
    #[test]
    fn close_hint_once_per_data_dir() {
        let root = tempfile::tempdir().unwrap();
        // A fresh install can close before anything else creates the dir.
        let data_dir = root.path().join("app");
        assert!(first_close(&data_dir));
        assert!(data_dir.join(CLOSE_HINT_MARKER).exists());
        assert!(!first_close(&data_dir));
    }

    #[cfg(windows)]
    #[test]
    fn close_hint_skipped_when_unrecordable() {
        let root = tempfile::tempdir().unwrap();
        let file = root.path().join("file");
        std::fs::write(&file, b"").unwrap();
        assert!(!first_close(&file));
        assert!(!first_close(&file));
    }
}
