//! On-device speech to text on macOS 26+ with Apple's SpeechAnalyzer, which
//! `native/AppleSpeech.swift` drives. Unlike a hosted provider there is no
//! call: a session opens the default microphone natively and reports text on
//! its channel, and audio never leaves the Mac. Builds without the macOS 26
//! SDK, and other platforms, report `unavailable`.
use serde::Serialize;
use std::collections::BTreeSet;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use tauri::ipc::Channel;

/// What a session reports, in order: `listening` once, `text` while words
/// come, then exactly one of `ended` or `failed`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub(crate) enum Event {
    Listening,
    /// The segment in progress (`settled` false) replaces its earlier text;
    /// a settled segment is final.
    Text {
        text: String,
        settled: bool,
    },
    Ended,
    /// `unavailable`, `unsupported-locale`, `denied` or `service-error`.
    Failed {
        reason: String,
    },
}

/// `ready` once the language's model is installed (it installs it first),
/// `download-failed`, `unavailable` or `unsupported-locale`.
#[tauri::command]
pub(crate) async fn apple_speech_status() -> String {
    platform::status().await
}

static SESSIONS: AtomicU64 = AtomicU64::new(0);
/// Sessions that haven't ended. Each belongs to the page that started it.
static LIVE: Mutex<BTreeSet<u64>> = Mutex::new(BTreeSet::new());

fn live() -> std::sync::MutexGuard<'static, BTreeSet<u64>> {
    LIVE.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Starts a session and gives its id, which `finish` and `cancel` name.
#[tauri::command]
pub(crate) fn apple_speech_start(events: Channel<Event>) -> u64 {
    let id = SESSIONS.fetch_add(1, Ordering::Relaxed) + 1;
    live().insert(id);
    platform::start(id, move |event| {
        if matches!(event, Event::Ended | Event::Failed { .. }) {
            live().remove(&id);
        }
        let _ = events.send(event);
    });
    id
}

/// Cancels every session, when the page that could stop them goes away.
pub(crate) fn cancel_all() {
    let ids = std::mem::take(&mut *live());
    for id in ids {
        platform::cancel(id);
    }
}

/// Stops the microphone; the last words, then `ended`, follow.
#[tauri::command]
pub(crate) fn apple_speech_finish(id: u64) {
    platform::finish(id);
}

/// Stops the microphone and drops the words; `ended` follows.
#[tauri::command]
pub(crate) fn apple_speech_cancel(id: u64) {
    platform::cancel(id);
}

/// The event for a native callback's kind and text, and whether it ends the
/// session. `None` for a kind this build doesn't know.
#[cfg_attr(not(buzz_apple_speech), allow(dead_code))]
fn event(kind: i32, text: String) -> Option<(Event, bool)> {
    Some(match kind {
        0 => (Event::Listening, false),
        1 => (
            Event::Text {
                text,
                settled: false,
            },
            false,
        ),
        2 => (
            Event::Text {
                text,
                settled: true,
            },
            false,
        ),
        3 => (Event::Ended, true),
        4 => (Event::Failed { reason: text }, true),
        _ => return None,
    })
}

#[cfg(buzz_apple_speech)]
mod platform {
    use super::{event, Event};
    use std::ffi::{c_char, c_void, CStr};

    type Callback = extern "C" fn(*mut c_void, i32, *const c_char);
    extern "C" {
        fn buzz_apple_speech_status(context: *mut c_void, callback: Callback);
        fn buzz_apple_speech_start(id: u64, context: *mut c_void, callback: Callback);
        fn buzz_apple_speech_finish(id: u64);
        fn buzz_apple_speech_cancel(id: u64);
    }
    const STATUS: i32 = 5;

    fn text(text: *const c_char) -> String {
        if text.is_null() {
            return String::new();
        }
        // SAFETY: Swift passes a NUL-terminated string valid for the call.
        unsafe { CStr::from_ptr(text) }
            .to_string_lossy()
            .into_owned()
    }

    type Status = tokio::sync::oneshot::Sender<String>;
    extern "C" fn on_status(context: *mut c_void, kind: i32, value: *const c_char) {
        if kind != STATUS {
            return;
        }
        // SAFETY: `status` leaked this box, and Swift answers exactly once.
        let reply = unsafe { Box::from_raw(context.cast::<Status>()) };
        let _ = reply.send(text(value));
    }
    pub(super) async fn status() -> String {
        let (reply, answer) = tokio::sync::oneshot::channel::<String>();
        let context = Box::into_raw(Box::new(reply)).cast::<c_void>();
        // SAFETY: `on_status` frees the context on Swift's one answer.
        unsafe { buzz_apple_speech_status(context, on_status) };
        answer.await.unwrap_or_else(|_| "unavailable".into())
    }

    type Sink = Box<dyn Fn(Event) + Send + Sync>;
    extern "C" fn on_event(context: *mut c_void, kind: i32, value: *const c_char) {
        let Some((event, terminal)) = event(kind, text(value)) else {
            return;
        };
        // SAFETY: `start` leaked this box; Swift never calls back after a
        // terminal event, which frees it.
        let sink = context.cast::<Sink>();
        unsafe { (*sink)(event) };
        if terminal {
            drop(unsafe { Box::from_raw(sink) });
        }
    }
    pub(super) fn start(id: u64, send: impl Fn(Event) + Send + Sync + 'static) {
        let sink: Sink = Box::new(send);
        let context = Box::into_raw(Box::new(sink)).cast::<c_void>();
        // SAFETY: `on_event` frees the context on the terminal event.
        unsafe { buzz_apple_speech_start(id, context, on_event) };
    }
    pub(super) fn finish(id: u64) {
        // SAFETY: an unknown or ended id is ignored.
        unsafe { buzz_apple_speech_finish(id) };
    }
    pub(super) fn cancel(id: u64) {
        // SAFETY: an unknown or ended id is ignored.
        unsafe { buzz_apple_speech_cancel(id) };
    }
}

#[cfg(not(buzz_apple_speech))]
mod platform {
    use super::Event;

    pub(super) async fn status() -> String {
        "unavailable".into()
    }
    pub(super) fn start(_: u64, send: impl Fn(Event)) {
        send(Event::Failed {
            reason: "unavailable".into(),
        });
    }
    pub(super) fn finish(_: u64) {}
    pub(super) fn cancel(_: u64) {}
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn native_kinds_map_to_events_and_only_the_last_ends() {
        assert_eq!(event(0, String::new()), Some((Event::Listening, false)));
        assert_eq!(
            event(1, "the yel".into()),
            Some((
                Event::Text {
                    text: "the yel".into(),
                    settled: false
                },
                false
            ))
        );
        assert_eq!(
            event(2, "The yellow bicycle.".into()),
            Some((
                Event::Text {
                    text: "The yellow bicycle.".into(),
                    settled: true
                },
                false
            ))
        );
        assert_eq!(event(3, String::new()), Some((Event::Ended, true)));
        assert_eq!(
            event(4, "denied".into()),
            Some((
                Event::Failed {
                    reason: "denied".into()
                },
                true
            ))
        );
        assert_eq!(event(9, String::new()), None);
    }

    #[test]
    fn events_serialize_as_the_webview_reads_them() {
        let json = serde_json::to_value(Event::Text {
            text: "Hi".into(),
            settled: true,
        })
        .unwrap();
        assert_eq!(
            json,
            serde_json::json!({ "type": "text", "text": "Hi", "settled": true })
        );
        let json = serde_json::to_value(Event::Failed {
            reason: "denied".into(),
        })
        .unwrap();
        assert_eq!(
            json,
            serde_json::json!({ "type": "failed", "reason": "denied" })
        );
    }
}
