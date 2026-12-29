//! Native editing menu for the main webview's chat composer.

use std::sync::Mutex;

use pulldown_cmark::{CodeBlockKind, Event, LinkType, Options, Parser, Tag};
#[cfg(not(target_os = "linux"))]
use tauri::menu::PredefinedMenuItem;
use tauri::{
    menu::{Menu, MenuEvent, MenuItem},
    AppHandle, Manager, PhysicalPosition, Runtime, WebviewWindow,
};
use tokio::sync::oneshot;

#[derive(Default)]
pub(crate) struct OpenMenu {
    open: tokio::sync::Mutex<()>,
    choice: Mutex<Option<Choice>>,
}

struct Choice {
    id: String,
    send: oneshot::Sender<String>,
}

pub(crate) fn handle<R: Runtime>(app: &AppHandle<R>, event: MenuEvent) {
    let Some((id, action)) = event.id().as_ref().split_once(':') else {
        return;
    };
    let state = app.state::<OpenMenu>();
    let mut choice = state.choice.lock().expect("composer menu choice");
    if choice.as_ref().is_some_and(|choice| choice.id == id) {
        if let Some(choice) = choice.take() {
            let _ = choice.send.send(action.to_owned());
        }
    }
}

/// Keep the clipboard in the host until the user selects Paste from Markdown.
#[tauri::command]
pub(crate) async fn composer_context_menu<R: Runtime>(
    window: WebviewWindow<R>,
    x: i32,
    y: i32,
    has_selection: bool,
    format_markdown: bool,
) -> Result<Option<String>, String> {
    if window.label() != "main" || !window.is_focused().unwrap_or(false) {
        return Ok(None);
    }
    let state = window.state::<OpenMenu>();
    let Ok(_open) = state.open.try_lock() else {
        return Ok(None);
    };
    let clipboard = if format_markdown {
        crate::clipboard::context_menu_text()
            .await
            .filter(|text| looks_like_markdown(text))
    } else {
        None
    };

    if !window.is_focused().unwrap_or(false) {
        return Ok(None);
    }
    let id = uuid::Uuid::new_v4().to_string();
    let show = || -> tauri::Result<oneshot::Receiver<String>> {
        let menu = Menu::new(&window)?;
        let item = |action: &str, label, enabled| {
            MenuItem::with_id(
                &window,
                format!("{id}:{action}"),
                label,
                enabled,
                None::<&str>,
            )
        };
        #[cfg(not(target_os = "linux"))]
        {
            let _ = has_selection;
            menu.append_items(&[
                &PredefinedMenuItem::cut(&window, None)?,
                &PredefinedMenuItem::copy(&window, None)?,
                &PredefinedMenuItem::paste(&window, None)?,
            ])?;
        }
        // Muda's predefined editing actions use X11 on Linux. WebKit's
        // editing commands also work on Wayland and keep the native paste event.
        #[cfg(target_os = "linux")]
        menu.append_items(&[
            &item("Cut", "Cut", has_selection)?,
            &item("Copy", "Copy", has_selection)?,
            &item("Paste", "Paste", true)?,
        ])?;
        if clipboard.is_some() {
            menu.append(&item("markdown", "Paste from Markdown", true)?)?;
        }
        #[cfg(not(target_os = "linux"))]
        menu.append(&PredefinedMenuItem::select_all(&window, None)?)?;
        #[cfg(target_os = "linux")]
        menu.append(&item("SelectAll", "Select All", true)?)?;

        let (send, receive) = oneshot::channel();
        *state.choice.lock().expect("composer menu choice") = Some(Choice { id, send });
        window.popup_menu_at(&menu, PhysicalPosition::new(x, y))?;
        Ok(receive)
    };
    let result = match show() {
        Ok(mut receive) => {
            // Tauri queues the menu event while the popup is tracking. Give
            // that event its turn before treating a closed popup as dismissed.
            let (send, drained) = oneshot::channel();
            if window
                .run_on_main_thread(move || {
                    let _ = send.send(());
                })
                .is_ok()
            {
                let _ = drained.await;
            }
            Ok(receive.try_recv().ok())
        }
        Err(error) => Err(error.to_string()),
    };
    state.choice.lock().expect("composer menu choice").take();
    let Some(action) = result? else {
        return Ok(None);
    };
    if action == "markdown" {
        return Ok(clipboard);
    }
    #[cfg(target_os = "linux")]
    if matches!(action.as_str(), "Cut" | "Copy" | "Paste" | "SelectAll") {
        use webkit2gtk::WebViewExt as _;
        window
            .with_webview(move |webview| webview.inner().execute_editing_command(&action))
            .map_err(|error| error.to_string())?;
    }
    Ok(None)
}

fn looks_like_markdown(text: &str) -> bool {
    // The composer cannot send a clipboard of this size. Bound the menu's
    // parse independently of the editor's final serialized length check.
    const MAX_BYTES: usize = 256 * 1024;
    text.len() <= MAX_BYTES
        && Parser::new_ext(text, Options::ENABLE_STRIKETHROUGH).any(|event| {
            matches!(
                event,
                Event::Code(_)
                    | Event::Start(
                        Tag::Strong
                            | Tag::Emphasis
                            | Tag::Strikethrough
                            | Tag::List(_)
                            | Tag::BlockQuote(_)
                            | Tag::CodeBlock(CodeBlockKind::Fenced(_))
                            | Tag::Link {
                                link_type: LinkType::Inline | LinkType::Reference,
                                ..
                            }
                    )
            )
        })
}

#[cfg(test)]
mod tests {
    use super::looks_like_markdown;

    #[test]
    fn offers_formatting_for_markdown_and_hides_it_for_ordinary_text() {
        for markdown in [
            "**bold**",
            "[site](https://example.org)",
            "- one\n- two",
            "`code`",
        ] {
            assert!(looks_like_markdown(markdown), "{markdown}");
        }
        for plain in [
            "",
            "See https://example.org",
            "3 * 4",
            r"\*literal\*",
            "**unfinished",
        ] {
            assert!(!looks_like_markdown(plain), "{plain}");
        }
    }
}
