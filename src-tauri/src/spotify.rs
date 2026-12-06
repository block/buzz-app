use objc2_app_kit::NSRunningApplication;
use objc2_foundation::NSString;
use std::time::Duration;
use tokio::{process::Command, sync::Mutex, time};

const SPOTIFY_BUNDLE_ID: &str = "com.spotify.client";
static OPENING: Mutex<()> = Mutex::const_new(());

#[tauri::command]
pub(crate) async fn open_spotify_track<R: tauri::Runtime>(
    webview: tauri::Webview<R>,
    track_id: String,
) -> Result<(), String> {
    if webview.label() != "main"
        || track_id.len() != 22
        || !track_id.bytes().all(|byte| byte.is_ascii_alphanumeric())
    {
        return Err("Invalid Spotify track request".into());
    }

    let _opening = OPENING.lock().await;
    if !spotify_finished_launching() {
        open_spotify(None).await?;
        time::timeout(Duration::from_secs(10), async {
            while !spotify_finished_launching() {
                time::sleep(Duration::from_millis(100)).await;
            }
        })
        .await
        .map_err(|_| "Spotify did not finish launching".to_string())?;

        // Spotify can drop the URL while its UI is still initialising after launch.
        time::sleep(Duration::from_secs(2)).await;
    }

    open_spotify(Some(&format!("spotify:track:{track_id}"))).await
}

fn spotify_finished_launching() -> bool {
    NSRunningApplication::runningApplicationsWithBundleIdentifier(&NSString::from_str(
        SPOTIFY_BUNDLE_ID,
    ))
    .firstObject()
    .is_some_and(|app| app.isFinishedLaunching())
}

async fn open_spotify(url: Option<&str>) -> Result<(), String> {
    let mut command = Command::new("/usr/bin/open");
    command.args(["-b", SPOTIFY_BUNDLE_ID]);
    command.args(url);

    match command.output().await {
        Ok(output) if output.status.success() => Ok(()),
        _ => Err("Could not open Spotify".into()),
    }
}
