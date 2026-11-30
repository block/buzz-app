use crate::update_channel_config::{parse, Config};
use std::time::Duration;
use tauri::Manager;
use tauri_plugin_updater::UpdaterExt;

fn configured() -> Result<Option<Config>, String> {
    parse(
        option_env!("BUZZ_UPDATER_CHANNELS"),
        option_env!("BUZZ_UPDATER_ENDPOINT"),
        option_env!("BUZZ_UPDATER_PUBLIC_KEY").is_some_and(|key| !key.trim().is_empty()),
    )
}

#[tauri::command]
pub(crate) fn update_channels() -> Result<Option<Config>, String> {
    if tauri::is_dev() || !cfg!(buzz_updater_enabled) {
        return Ok(None);
    }
    configured()
}

/// Only compiled feed IDs cross IPC. Download, signature verification and
/// installation remain owned by the updater plugin's resource handles.
#[tauri::command]
pub(crate) async fn update_channel_check<R: tauri::Runtime>(
    webview: tauri::Webview<R>,
    channel: String,
) -> Result<Option<serde_json::Value>, String> {
    let config = update_channels()?.ok_or("Update channels are not available in this build")?;
    let channel = config
        .channels
        .iter()
        .find(|entry| entry.id == channel)
        .ok_or("Unsupported update channel")?;
    let updater = webview
        .updater_builder()
        .endpoints(vec![
            url::Url::parse(&channel.endpoint).map_err(|e| e.to_string())?
        ])
        .map_err(|e| e.to_string())?
        .version_comparator(|current, remote| remote.version > current)
        .header("Cache-Control", "no-cache")
        .map_err(|e| e.to_string())?
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| e.to_string())?;
    let Some(update) = updater.check().await.map_err(|e| e.to_string())? else {
        return Ok(None);
    };
    let mut metadata = serde_json::json!({
        "currentVersion": update.current_version,
        "version": update.version,
        "body": update.body,
        "rawJson": update.raw_json,
    });
    metadata["rid"] = webview.resources_table().add(update).into();
    Ok(Some(metadata))
}
