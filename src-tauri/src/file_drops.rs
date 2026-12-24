//! Files dropped on the main webview from another program, on Linux.
//!
//! Since 2.50.3 WebKitGTK no longer tells a page that a drag holds files
//! (CVE-2025-13947): the page sees an empty link list, and a drop nobody
//! handles loads the file in place of the app. GTK still hands the widget the
//! files, so this notes them and gives them to the page once, right after the
//! person let go. `src/features/messages/hidden-file-drops.ts` is the page's
//! half; `app_navigation.rs` refuses the load.
//!
//! The page can name no path here, and a drag that began in one of our own
//! webviews is ignored: a page may put any `file://` address in its own drag.

use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// How long after the drop the page may ask for its files.
const CLAIM: Duration = Duration::from_secs(10);

#[derive(Default)]
pub(crate) struct FileDrops(Mutex<Drops>);

#[derive(Default)]
struct Drops {
    /// The files under the drag now.
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    over: Vec<PathBuf>,
    /// The files the person let go of, until the page asks what they are.
    dropped: Option<(Instant, Vec<PathBuf>)>,
    /// The ones the page was told of, each read once.
    told: Vec<Option<PathBuf>>,
}

#[derive(serde::Serialize)]
pub(crate) struct DroppedFile {
    index: usize,
    name: String,
    size: u64,
}

impl FileDrops {
    fn lock(&self) -> std::sync::MutexGuard<'_, Drops> {
        self.0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    fn over(&self, files: Vec<PathBuf>) {
        self.lock().over = files;
    }

    /// `files` says whether the drop itself lists files. A drop of something
    /// else must not give out the ones a drag before it only carried across.
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    fn drop(&self, files: bool) {
        let mut drops = self.lock();
        let over = std::mem::take(&mut drops.over);
        if files {
            drops.dropped = Some((Instant::now(), over));
        }
    }

    /// What was just dropped, folders left out. Answers once per drop.
    fn claim(&self) -> Vec<DroppedFile> {
        let mut drops = self.lock();
        drops.told.clear();
        let Some((at, files)) = drops.dropped.take() else {
            return Vec::new();
        };
        if at.elapsed() > CLAIM {
            return Vec::new();
        }
        let mut told = Vec::new();
        for path in files {
            let (Ok(meta), Some(name)) = (path.metadata(), path.file_name()) else {
                continue;
            };
            if !meta.is_file() {
                continue;
            }
            told.push(DroppedFile {
                index: drops.told.len(),
                name: name.to_string_lossy().into_owned(),
                size: meta.len(),
            });
            drops.told.push(Some(path));
        }
        told
    }

    fn take(&self, index: usize) -> Option<PathBuf> {
        self.lock().told.get_mut(index).and_then(Option::take)
    }
}

/// The files of the drop that just happened.
#[tauri::command]
pub(crate) fn dropped_files<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    drops: tauri::State<'_, FileDrops>,
) -> Vec<DroppedFile> {
    if window.label() == "main" {
        drops.claim()
    } else {
        Vec::new()
    }
}

/// One of them, whole.
#[tauri::command]
pub(crate) async fn dropped_file<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    drops: tauri::State<'_, FileDrops>,
    index: usize,
) -> Result<tauri::ipc::Response, String> {
    let path = (window.label() == "main")
        .then(|| drops.take(index))
        .flatten()
        .ok_or("That file was not just dropped")?;
    tauri::async_runtime::spawn_blocking(move || std::fs::read(path))
        .await
        .map_err(|error| error.to_string())?
        .map(tauri::ipc::Response::new)
        .map_err(|error| format!("Could not read the dropped file: {error}"))
}

/// Watches the main webview's drags without taking them from WebKit.
#[cfg(target_os = "linux")]
pub(crate) fn watch<R: tauri::Runtime>(webview: &tauri::Webview<R>) {
    use gtk::prelude::*;
    use tauri::Manager;

    let app = webview.app_handle().clone();
    let result = webview.with_webview(move |platform| {
        let view = platform.inner();
        let seen = app.clone();
        view.connect_drag_data_received(move |_, context, _, _, data, _, _| {
            let uris = data.uris();
            // WebKit also asks for the drag's other formats, which hold none.
            if uris.is_empty() {
                return;
            }
            let own = context.drag_get_source_widget().is_some();
            seen.state::<FileDrops>().over(if own {
                Vec::new()
            } else {
                uris.iter()
                    .filter_map(|uri| gtk::glib::filename_from_uri(uri).ok())
                    .map(|(path, _)| path)
                    .collect()
            });
        });
        view.connect_drag_drop(move |_, context, _, _, _| {
            let files = context
                .list_targets()
                .iter()
                .any(|target| target.name() == "text/uri-list");
            let own = context.drag_get_source_widget().is_some();
            app.state::<FileDrops>().drop(files && !own);
            // WebKit still handles the drop itself.
            false
        });
    });
    if let Err(error) = result {
        eprintln!("Could not watch for dropped files: {error}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_drop_is_told_once_and_each_file_read_once() {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("notes.txt");
        std::fs::write(&file, "notes").unwrap();
        let drops = FileDrops::default();

        // Passing over the window gives the page nothing, also when something
        // other than files is dropped next.
        drops.over(vec![file.clone()]);
        assert!(drops.claim().is_empty());
        drops.drop(false);
        assert!(drops.claim().is_empty());
        assert_eq!(drops.take(0), None);

        drops.over(vec![folder.path().to_owned(), file.clone()]);
        drops.drop(true);
        let told = drops.claim();
        assert_eq!(told.len(), 1, "the folder is left out");
        assert_eq!((told[0].name.as_str(), told[0].size), ("notes.txt", 5));
        assert_eq!(drops.take(told[0].index), Some(file));
        assert_eq!(drops.take(told[0].index), None);
        assert!(drops.claim().is_empty());
    }

    #[test]
    fn an_old_drop_is_not_told() {
        let drops = FileDrops::default();
        let file = tempfile::NamedTempFile::new().unwrap();
        let Some(long_ago) = Instant::now().checked_sub(CLAIM * 2) else {
            return;
        };
        drops.lock().dropped = Some((long_ago, vec![file.path().to_owned()]));
        assert!(drops.claim().is_empty());
    }
}
