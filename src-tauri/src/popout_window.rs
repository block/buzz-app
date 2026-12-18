//! Conversation windows. The main page opens a blank window with `window.open`
//! (from the window the click was in) and renders a conversation into it, so
//! the window holds no app of its own: relay, identity and plugins stay in
//! main. The window's label matches no capability, so its own scripts get no IPC.
use std::collections::BTreeMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use tauri::utils::config::WindowConfig;
use tauri::webview::{NewWindowFeatures, NewWindowResponse};
use tauri::{
    AppHandle, Emitter, Manager, Runtime, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};

static NEXT: AtomicU64 = AtomicU64::new(1);
pub(crate) const SIDE_LABEL: &str = "side";
/// The page that draws each conversation window: main or the side window. A
/// window opened from inside another is drawn by that window's page.
static OPENERS: Mutex<BTreeMap<String, String>> = Mutex::new(BTreeMap::new());

fn opener_of(label: &str) -> Option<String> {
    OPENERS
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .get(label)
        .cloned()
}

/// The main window, built here instead of from the config so it can answer
/// `window.open`. Its config entry sets `create: false`.
pub(crate) fn build_main<R: Runtime>(
    app: &AppHandle<R>,
    config: &WindowConfig,
) -> tauri::Result<WebviewWindow<R>> {
    let handle = app.clone();
    WebviewWindowBuilder::from_config(app, config)?
        .on_new_window(move |url, features| open(&handle, "main", &url, features))
        .build()
}

/// Only a blank page opens a window; any other URL goes through the opener.
pub(crate) fn admits(url: &Url) -> bool {
    url.as_str() == "about:blank"
}

fn open<R: Runtime>(
    app: &AppHandle<R>,
    opener: &str,
    url: &Url,
    features: NewWindowFeatures,
) -> NewWindowResponse<R> {
    if !admits(url) {
        return NewWindowResponse::Deny;
    }
    let label = format!("popout-{}", NEXT.fetch_add(1, Ordering::Relaxed));
    let handle = app.clone();
    let page = opener.to_owned();
    let built = WebviewWindowBuilder::new(app, &label, WebviewUrl::External(url.clone()))
        // A click inside a window opens the next one from that window.
        .on_new_window(move |url, features| open(&handle, &page, &url, features))
        .title("Buzz")
        .inner_size(560.0, 760.0)
        .min_inner_size(520.0, 400.0)
        .window_features(features)
        .disable_drag_drop_handler()
        .on_document_title_changed(|window, title| {
            let _ = window.set_title(&title);
        })
        .build();
    match built {
        Ok(window) => {
            OPENERS
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .insert(label.clone(), opener.to_owned());
            window.on_window_event(move |event| {
                if matches!(event, tauri::WindowEvent::Destroyed) {
                    OPENERS
                        .lock()
                        .unwrap_or_else(std::sync::PoisonError::into_inner)
                        .remove(&label);
                }
            });
            NewWindowResponse::Create { window }
        }
        Err(error) => {
            eprintln!("Could not open a Buzz window: {error}");
            NewWindowResponse::Deny
        }
    }
}

/// The side window: a second copy of the Buzz page with its own document,
/// which the page runs in its secondary role (no notifications, local agents
/// or host processes of its own). Opening it again brings it forward.
#[tauri::command]
// Async: building a webview inside a synchronous command deadlocks WebView2.
pub(crate) async fn side_window_open<R: Runtime>(
    window: WebviewWindow<R>,
    owner: String,
    scope: Option<String>,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Only the main window opens the side window".into());
    }
    let app = window.app_handle();
    if let Some(side) = app.get_webview_window(SIDE_LABEL) {
        let _ = side.unminimize();
        let _ = side.show();
        return side.set_focus().map_err(|error| error.to_string());
    }
    let builder = WebviewWindowBuilder::new(
        app,
        SIDE_LABEL,
        WebviewUrl::App(side_page(&owner, scope.as_deref())?.into()),
    )
    // The URL's query can be lost to navigation; the role must not be.
    .initialization_script("window.__BUZZ_WINDOW_ROLE__ = \"secondary\";")
    // Thread and conversation pop-outs open from the side window too.
    .on_new_window({
        let handle = app.clone();
        move |url, features| open(&handle, SIDE_LABEL, &url, features)
    })
    .title("Buzz — Side window")
    .inner_size(1000.0, 800.0)
    .min_inner_size(480.0, 400.0)
    .disable_drag_drop_handler();
    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true)
        .traffic_light_position(tauri::LogicalPosition::new(16.0, 24.0));
    let side = builder.build().map_err(|error| error.to_string())?;
    // Centered and smaller than main, it would sit wholly behind main the
    // moment main takes focus back.
    if let Some(position) = beside(&window, &side) {
        let _ = side.set_position(position);
    }
    let _ = side.set_focus();
    // WebKit doesn't reliably run pagehide when the native window closes, so
    // main hears it from here and takes its sections back.
    let handle = app.clone();
    side.on_window_event(move |event| {
        if matches!(event, tauri::WindowEvent::Destroyed) {
            let _ = handle.emit_to("main", "side-window-closed", ());
        }
    });
    Ok(())
}

/// Closes the side window, even one still loading or not answering.
#[tauri::command]
pub(crate) fn side_window_close<R: Runtime>(window: WebviewWindow<R>) {
    if window.label() != "main" {
        return;
    }
    if let Some(side) = window.app_handle().get_webview_window(SIDE_LABEL) {
        let _ = side.close();
    }
}

/// The side page's address: its role, the main window it belongs to and the
/// community to show first.
fn side_page(owner: &str, scope: Option<&str>) -> Result<String, String> {
    uuid::Uuid::parse_str(owner).map_err(|_| "Invalid side window owner")?;
    let mut url = Url::parse("tauri://localhost/index.html").map_err(|e| e.to_string())?;
    {
        let mut query = url.query_pairs_mut();
        query.append_pair("window", "secondary");
        query.append_pair("owner", owner);
        if let Some(scope) = scope {
            query.append_pair("scope", scope);
        }
    }
    Ok(format!("index.html?{}", url.query().unwrap_or_default()))
}

/// Just right of main when the monitor has room, else offset down and right.
fn beside<R: Runtime>(
    main: &WebviewWindow<R>,
    side: &WebviewWindow<R>,
) -> Option<tauri::PhysicalPosition<i32>> {
    let at = main.outer_position().ok()?;
    let size = main.outer_size().ok()?;
    let own = side.outer_size().ok()?;
    let width = i32::try_from(own.width).ok()?;
    let height = i32::try_from(own.height).ok()?;
    let monitor = main.current_monitor().ok()??;
    let area = monitor.work_area();
    let gap = (12.0 * monitor.scale_factor()) as i32;
    let right = at.x + i32::try_from(size.width).ok()? + gap;
    let edge = area.position.x + i32::try_from(area.size.width).ok()?;
    let bottom = area.position.y + i32::try_from(area.size.height).ok()?;
    let (x, y) = if right + width <= edge {
        (right, at.y)
    } else {
        let offset = (48.0 * monitor.scale_factor()) as i32;
        (at.x + offset, at.y + offset)
    };
    // Keep it on the monitor, title bar included, whatever main's position.
    Some(tauri::PhysicalPosition::new(
        x.min(edge - width).max(area.position.x),
        y.min(bottom - height).max(area.position.y),
    ))
}

/// Closes the conversation windows with this title that the calling page
/// drew, never another page's. WebKit's `window.close()`
/// from the opener doesn't reach wry, so the native window would stay open.
#[tauri::command]
pub(crate) fn popout_window_close<R: Runtime>(window: WebviewWindow<R>, title: String) {
    if !matches!(window.label(), "main" | SIDE_LABEL) {
        return;
    }
    for (label, popout) in window.app_handle().webview_windows() {
        if label.starts_with("popout-")
            && opener_of(&label).as_deref() == Some(window.label())
            && popout.title().is_ok_and(|shown| shown == title)
        {
            let _ = popout.close();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::admits;

    #[test]
    fn side_page_names_its_owner_and_refuses_others() {
        let page = super::side_page(
            "123e4567-e89b-42d3-a456-426614174000",
            Some("https://example.org:abc"),
        )
        .unwrap();
        assert_eq!(
            page,
            "index.html?window=secondary&owner=123e4567-e89b-42d3-a456-426614174000&scope=https%3A%2F%2Fexample.org%3Aabc"
        );
        assert!(super::side_page("../evil", None).is_err());
    }

    #[test]
    fn only_blank_pages_open_windows() {
        assert!(admits(&"about:blank".parse().unwrap()));
        for url in [
            "https://example.com/",
            "about:srcdoc",
            "tauri://localhost/index.html",
            "http://ipc.localhost/",
            "javascript:alert(1)",
        ] {
            assert!(!admits(&url.parse().unwrap()), "{url}");
        }
    }
}
