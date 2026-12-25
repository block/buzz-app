//! Files dropped on the main webview from another program, on Linux.
//!
//! Since 2.50.3 WebKitGTK no longer tells a page that a drag holds files
//! (CVE-2025-13947): the page sees an empty link list, and a drop nobody
//! handles loads the file in place of the app. GTK still hands the widget the
//! files, so this notes them, and once the person let go it picks them in a
//! file input of the page, as a file dialog would. The page then holds the
//! engine's own files: nothing is read until something reads them, and they
//! stay readable for as long as the page keeps them, as after Browse.
//! `src/features/messages/hidden-file-drops.ts` is the page's half;
//! `app_navigation.rs` refuses the load.
//!
//! The page can name no path here, and a drag that began in one of our own
//! webviews is ignored: a page may put any `file://` address in its own drag.

use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// How long after the drop the page may ask for its files, and then pick them.
const CLAIM: Duration = Duration::from_secs(10);
/// What the page's input accepts, with the number the page gave the drop. No
/// other file input does, so those still open their dialog.
#[cfg(target_os = "linux")]
const ACCEPT: &str = "application/x-buzz-dropped-files.";

#[derive(Default)]
pub(crate) struct FileDrops(Mutex<Drops>);

#[derive(Default)]
struct Drops {
    /// The files under the drag now.
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    over: Vec<PathBuf>,
    /// The drag left, which GTK also says right before a drop.
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    left: bool,
    /// The files the person let go of, until the page asks for them.
    dropped: Option<(Instant, Vec<PathBuf>)>,
    /// The ones it asked for, under its number for that drop, until picked.
    offered: Vec<(Instant, u32, Vec<String>)>,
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

    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    fn leave(&self) {
        self.lock().left = true;
    }

    /// A drag that moves after one left is a new one, or is read again.
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    fn moved(&self) {
        let mut drops = self.lock();
        if std::mem::take(&mut drops.left) {
            drops.over.clear();
        }
    }

    /// `files` says whether the drop itself may list files. A drop of something
    /// else must not give out the ones a drag before it only carried across.
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    fn drop(&self, files: bool) {
        let mut drops = self.lock();
        let over = std::mem::take(&mut drops.over);
        // The page never asks for a dropped link.
        if !files || over.is_empty() {
            return;
        }
        // The page has not asked for the drop before this one yet, so it could
        // take these for that drop's. Neither is given then.
        let waiting = drops
            .dropped
            .take()
            .is_some_and(|(at, _)| at.elapsed() <= CLAIM);
        drops.dropped = (!waiting).then(|| (Instant::now(), over));
    }

    /// What was just dropped. Answers once per drop.
    fn claim(&self) -> Option<Vec<PathBuf>> {
        let (at, files) = self.lock().dropped.take()?;
        (at.elapsed() <= CLAIM).then_some(files)
    }

    fn offer(&self, id: u32, files: Vec<String>) {
        let mut drops = self.lock();
        drops.offered.retain(|(at, _, _)| at.elapsed() <= CLAIM);
        drops.offered.push((Instant::now(), id, files));
    }

    /// The files offered for drop `id`, once.
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    fn pick(&self, id: u32) -> Option<Vec<String>> {
        let mut drops = self.lock();
        let at = drops.offered.iter().position(|(_, of, _)| *of == id)?;
        let (at, _, files) = drops.offered.remove(at);
        (at.elapsed() <= CLAIM).then_some(files)
    }
}

/// Folders are left out, as is a name WebKit's text-only API can't take.
fn only_files(paths: Vec<PathBuf>) -> Vec<String> {
    paths
        .into_iter()
        .filter(|path| path.is_file())
        .filter_map(|path| path.into_os_string().into_string().ok())
        .collect()
}

/// Offers the files of the drop that just happened to the page's file input
/// for drop `id`. False when it held none, such as a folder.
#[tauri::command]
pub(crate) async fn offer_dropped_files<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    drops: tauri::State<'_, FileDrops>,
    id: u32,
) -> Result<bool, String> {
    let paths = (window.label() == "main")
        .then(|| drops.claim())
        .flatten()
        .ok_or("No files were just dropped")?;
    // A slow drive must not hold up the window.
    let files = tauri::async_runtime::spawn_blocking(move || only_files(paths))
        .await
        .map_err(|error| error.to_string())?;
    if files.is_empty() {
        return Ok(false);
    }
    drops.offer(id, files);
    // WebKit opens a file input only for a person's action. The page's drop
    // event does not count as one; a script from here does.
    window
        .eval(format!(
            "window.dispatchEvent(new CustomEvent(\"buzz:dropped-files\", {{ detail: {id} }}))"
        ))
        .map_err(|error| error.to_string())?;
    Ok(true)
}

/// Watches the main webview's drags without taking them from WebKit.
#[cfg(target_os = "linux")]
pub(crate) fn watch<R: tauri::Runtime>(webview: &tauri::Webview<R>) {
    use gtk::prelude::*;
    use tauri::Manager;
    use webkit2gtk::{FileChooserRequestExt, WebViewExt};

    let app = webview.app_handle().clone();
    let result = webview.with_webview(move |platform| {
        let view = platform.inner();
        let (seen, dropped) = (app.clone(), app.clone());
        let (moved, left) = (app.clone(), app.clone());
        view.connect_drag_motion(move |_, _, _, _, _| {
            moved.state::<FileDrops>().moved();
            false
        });
        view.connect_drag_leave(move |_, _, _| left.state::<FileDrops>().leave());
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
            dropped.state::<FileDrops>().drop(files && !own);
            // WebKit still handles the drop itself.
            false
        });
        view.connect_run_file_chooser(move |_, request| {
            let accepts = request.mime_types();
            let Some(id) = accepts.iter().find_map(|kind| kind.strip_prefix(ACCEPT)) else {
                return false;
            };
            let files = id
                .parse()
                .ok()
                .and_then(|id| app.state::<FileDrops>().pick(id));
            match files {
                Some(files) => {
                    request.select_files(&files.iter().map(String::as_str).collect::<Vec<_>>())
                }
                None => request.cancel(),
            }
            true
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
    fn only_a_drop_gives_files_and_each_once() {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("notes.txt");
        std::fs::write(&file, "notes").unwrap();
        let drops = FileDrops::default();

        // Passing over the window gives the page nothing, also when something
        // other than files is dropped next.
        drops.over(vec![file.clone()]);
        assert_eq!(drops.claim(), None);
        drops.drop(false);
        assert_eq!(drops.claim(), None);

        drops.over(vec![folder.path().to_owned(), file.clone()]);
        drops.drop(true);
        let files = only_files(drops.claim().unwrap());
        assert_eq!(files, [file.to_str().unwrap()], "the folder is left out");
        assert_eq!(drops.claim(), None);

        drops.offer(1, files.clone());
        assert_eq!(drops.pick(2), None);
        assert_eq!(drops.pick(1), Some(files));
        assert_eq!(drops.pick(1), None);
    }

    #[test]
    fn a_drop_never_answers_for_the_one_before() {
        let (first, second) = (PathBuf::from("/first"), PathBuf::from("/second"));
        let drops = FileDrops::default();
        drops.over(vec![first.clone()]);
        drops.drop(true);
        drops.over(vec![second.clone()]);
        drops.drop(true);
        assert_eq!(drops.claim(), None);

        // A link, which the page never asks for, holds up no files after it.
        drops.over(Vec::new());
        drops.drop(true);

        // Asked for in time, each drop gives its own.
        for path in [first, second] {
            drops.over(vec![path.clone()]);
            drops.drop(true);
            assert_eq!(drops.claim(), Some(vec![path]));
        }
    }

    #[test]
    fn a_drag_that_left_leaves_nothing_to_the_next() {
        let file = PathBuf::from("/file");
        let drops = FileDrops::default();
        // GTK says that a drag left right before it drops.
        drops.moved();
        drops.over(vec![file.clone()]);
        drops.moved();
        drops.leave();
        drops.drop(true);
        assert_eq!(drops.claim(), Some(vec![file.clone()]));

        // This one only passed. What the next one holds never came.
        drops.moved();
        drops.over(vec![file]);
        drops.leave();
        drops.moved();
        drops.leave();
        drops.drop(true);
        assert_eq!(drops.claim(), None);
    }

    #[test]
    fn an_old_drop_gives_nothing() {
        let drops = FileDrops::default();
        let Some(long_ago) = Instant::now().checked_sub(CLAIM * 2) else {
            return;
        };
        drops.lock().dropped = Some((long_ago, vec![PathBuf::from("/old")]));
        assert_eq!(drops.claim(), None);
        drops.lock().offered = vec![(long_ago, 1, vec!["/old".into()])];
        assert_eq!(drops.pick(1), None);
    }
}
