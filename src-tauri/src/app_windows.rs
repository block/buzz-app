//! Extra app windows: each runs the whole app on its own page. The main window
//! keeps what happens once per app (agents, deep links, notifications, the
//! Dock badge, updates); see `src/app/app-window.ts`.
use tauri::{AppHandle, Manager, Runtime, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

/// Labels of the extra windows, in the order they are handed out.
const EXTRA: [&str; 4] = ["window-2", "window-3", "window-4", "window-5"];
const CASCADE: f64 = 28.0;

/// A webview that runs the whole app: the main window or an extra one.
pub(crate) fn is_app_window(label: &str) -> bool {
    label == "main" || EXTRA.contains(&label)
}

/// The navigation address to start on (`buzz=…`, see
/// `src/features/navigation/browser-history.ts`), when it is one. It is
/// `encodeURIComponent` output, so the check keeps quotes and markup out.
fn start_address(fragment: Option<&str>) -> Option<&str> {
    fragment.filter(|fragment| {
        fragment.starts_with("buzz=")
            && fragment.len() <= 16_384
            && fragment.bytes().all(|byte| {
                byte.is_ascii_alphanumeric()
                    || matches!(
                        byte,
                        b'%' | b'-' | b'_' | b'.' | b'!' | b'~' | b'*' | b'\'' | b'(' | b')' | b'='
                    )
            })
    })
}

fn initialization_script(label: &str, address: Option<&str>) -> String {
    let label = serde_json::to_string(label).expect("labels are JSON strings");
    let address = serde_json::to_string(&address).expect("addresses are JSON strings");
    // Document start, before the app reads its address. A reload keeps the
    // window's own address, so only an empty one takes the opener's.
    format!(
        "window.__BUZZ_WINDOW__ = Object.freeze({{ label: {label} }});\n\
         {{ const address = {address}; if (address && !location.hash) history.replaceState(null, \"\", \"#\" + address); }}"
    )
}

/// Opens an extra window on the page `from` shows, or on Home.
pub(crate) fn open<R: Runtime>(
    app: &AppHandle<R>,
    from: Option<&WebviewWindow<R>>,
) -> Result<WebviewWindow<R>, String> {
    let label = EXTRA
        .iter()
        .find(|label| app.get_webview_window(label).is_none())
        .ok_or("Buzz can have up to 5 windows open")?;
    let url = from.and_then(|window| window.url().ok());
    let address = start_address(url.as_ref().and_then(|url| url.fragment()));
    let mut builder = WebviewWindowBuilder::new(app, *label, WebviewUrl::App("index.html".into()))
        .title("Buzz")
        .min_inner_size(480.0, 400.0)
        .disable_drag_drop_handler()
        .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled)
        .initialization_script(initialization_script(label, address));
    // As the configured main window (tauri.*.conf.json).
    #[cfg(target_os = "macos")]
    {
        builder = builder
            .title_bar_style(tauri::TitleBarStyle::Overlay)
            .hidden_title(true)
            .traffic_light_position(tauri::LogicalPosition::new(16.0, 24.0));
    }
    #[cfg(not(target_os = "macos"))]
    {
        builder = builder.decorations(false);
    }
    // Cascade from the opener, at its size, as other Mac apps do.
    let frame = from.and_then(|window| {
        let scale = window.scale_factor().ok()?;
        let position = window.outer_position().ok()?.to_logical::<f64>(scale);
        let size = window.inner_size().ok()?.to_logical::<f64>(scale);
        Some((position, size))
    });
    builder = match frame {
        Some((position, size)) => builder
            .inner_size(size.width, size.height)
            .position(position.x + CASCADE, position.y + CASCADE),
        None => builder.inner_size(1200.0, 800.0).center(),
    };
    builder.build().map_err(|error| error.to_string())
}

/// Opens an extra window on the page the calling window shows.
#[tauri::command]
pub(crate) fn app_window_open<R: Runtime>(window: WebviewWindow<R>) -> Result<(), String> {
    if !is_app_window(window.label()) {
        return Err("Only a Buzz window can open another".into());
    }
    open(window.app_handle(), Some(&window)).map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_only_app_windows() {
        for label in ["main", "window-2", "window-5"] {
            assert!(is_app_window(label), "{label}");
        }
        for label in [
            "huddle",
            "browser-content",
            "window-1",
            "window-6",
            "window-2x",
        ] {
            assert!(!is_app_window(label), "{label}");
        }
    }

    #[test]
    fn starts_only_on_a_navigation_address() {
        let address = "buzz=%7B%22version%22%3A1%2C%22kind%22%3A%22home%22%7D";
        assert_eq!(start_address(Some(address)), Some(address));
        for fragment in [
            None,
            Some(""),
            Some("other=1"),
            Some("buzz=\"</script>"),
            Some("buzz=a b"),
        ] {
            assert_eq!(start_address(fragment), None, "{fragment:?}");
        }
    }

    #[test]
    fn script_carries_label_and_address_as_json() {
        let script = initialization_script("window-2", Some("buzz=%7B%7D"));
        assert!(script.contains("label: \"window-2\""));
        assert!(script.contains("const address = \"buzz=%7B%7D\""));
        assert!(initialization_script("window-3", None).contains("const address = null"));
    }
}
