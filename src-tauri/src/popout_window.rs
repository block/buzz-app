//! Conversation windows. The main page opens a blank window with `window.open`
//! (from the window the click was in) and renders a conversation into it, so
//! the window holds no app of its own: relay, identity and plugins stay in
//! main. The window's label matches no capability, so its own scripts get no IPC.
use std::sync::atomic::{AtomicU64, Ordering};
use tauri::utils::config::WindowConfig;
use tauri::webview::{NewWindowFeatures, NewWindowResponse};
use tauri::{AppHandle, Manager, Runtime, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

static NEXT: AtomicU64 = AtomicU64::new(1);

/// The main window, built here instead of from the config so it can answer
/// `window.open`. Its config entry sets `create: false`.
pub(crate) fn build_main<R: Runtime>(
    app: &AppHandle<R>,
    config: &WindowConfig,
) -> tauri::Result<WebviewWindow<R>> {
    let handle = app.clone();
    WebviewWindowBuilder::from_config(app, config)?
        .on_new_window(move |url, features| open(&handle, &url, features))
        .build()
}

/// Only a blank page opens a window; any other URL goes through the opener.
pub(crate) fn admits(url: &Url) -> bool {
    url.as_str() == "about:blank"
}

fn open<R: Runtime>(
    app: &AppHandle<R>,
    url: &Url,
    features: NewWindowFeatures,
) -> NewWindowResponse<R> {
    if !admits(url) {
        return NewWindowResponse::Deny;
    }
    let label = format!("popout-{}", NEXT.fetch_add(1, Ordering::Relaxed));
    let handle = app.clone();
    let built = WebviewWindowBuilder::new(app, label, WebviewUrl::External(url.clone()))
        // A click inside a window opens the next one from that window.
        .on_new_window(move |url, features| open(&handle, &url, features))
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
        Ok(window) => NewWindowResponse::Create { window },
        Err(error) => {
            eprintln!("Could not open a Buzz window: {error}");
            NewWindowResponse::Deny
        }
    }
}

/// Closes the conversation windows with this title. WebKit's `window.close()`
/// from the opener doesn't reach wry, so the native window would stay open.
#[tauri::command]
pub(crate) fn popout_window_close<R: Runtime>(window: WebviewWindow<R>, title: String) {
    if window.label() != "main" {
        return;
    }
    for (label, popout) in window.app_handle().webview_windows() {
        if label.starts_with("popout-") && popout.title().is_ok_and(|shown| shown == title) {
            let _ = popout.close();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::admits;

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
