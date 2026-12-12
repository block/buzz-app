//! Refreshes the packager's managed plugin policy from `BUZZ_BUILD_MANAGED_PLUGINS_URL`.
//! A failed or unusable fetch leaves the last good copy in place.
use buzzodz_plugins::{managed, Manager};
use std::{sync::OnceLock, time::Duration};

const REFRESH: Duration = Duration::from_secs(6 * 60 * 60);
const RETRY: Duration = Duration::from_secs(15 * 60);
const TIMEOUT: Duration = Duration::from_secs(30);

static FETCHING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

pub fn spawn(manager: Manager) {
    if managed::PACKAGED_URL.is_empty() {
        return;
    }
    tauri::async_runtime::spawn(async move {
        loop {
            let wait = if refresh(&manager).await {
                REFRESH
            } else {
                RETRY
            };
            tokio::time::sleep(wait).await;
        }
    });
}

/// Fetches the policy now and records the outcome on `manager`; true when Buzz kept it.
pub async fn refresh(manager: &Manager) -> bool {
    if managed::PACKAGED_URL.is_empty() {
        return false;
    }
    let _fetching = FETCHING.lock().await;
    let fetched = match fetch(managed::PACKAGED_URL).await {
        Ok(bytes) => fetch_signature(managed::PACKAGED_URL)
            .await
            .map(|signature| (bytes, signature)),
        Err(reason) => Err(reason),
    };
    let stored = match fetched {
        Ok((bytes, signature)) => {
            let manager = manager.clone();
            tauri::async_runtime::spawn_blocking(move || {
                manager.store_packaged_policy(&bytes, signature.as_deref())
            })
            .await
            .map_err(|e| e.to_string())
            .and_then(|stored| stored.map(|_| ()))
        }
        Err(reason) => {
            manager.packaged_policy_failed(reason.clone());
            Err(reason)
        }
    };
    if let Err(error) = &stored {
        eprintln!("Could not refresh the packaged plugin policy: {error}");
    }
    stored.is_ok()
}

fn client() -> Result<&'static reqwest::Client, String> {
    static CLIENT: OnceLock<Result<reqwest::Client, String>> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            reqwest::Client::builder()
                .https_only(true)
                .connect_timeout(TIMEOUT)
                .timeout(TIMEOUT)
                .build()
                .map_err(|e| e.to_string())
        })
        .as_ref()
        .map_err(Clone::clone)
}

/// The policy's detached signature, or `None` when the packager publishes none. Any
/// other failure fails the refresh, so a signed policy is never kept as unsigned.
async fn fetch_signature(url: &str) -> Result<Option<Vec<u8>>, String> {
    let url = managed::signature_url(url);
    let response = client()?
        .get(&url)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if response.status() == reqwest::StatusCode::NOT_FOUND {
        return Ok(None);
    }
    read(
        response,
        16 * 1024,
        "Managed plugin policy signature exceeds 16 KiB",
    )
    .await
    .map(Some)
}

async fn fetch(url: &str) -> Result<Vec<u8>, String> {
    let response = client()?.get(url).send().await.map_err(|e| e.to_string())?;
    read(
        response,
        managed::MAX_BYTES,
        "Managed plugin policy exceeds 256 KiB",
    )
    .await
}

async fn read(
    mut response: reqwest::Response,
    limit: u64,
    too_large: &str,
) -> Result<Vec<u8>, String> {
    if !response.status().is_success() {
        return Err(format!("HTTP {}", response.status()));
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|e| e.to_string())? {
        if (body.len() + chunk.len()) as u64 > limit {
            return Err(too_large.into());
        }
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}

#[derive(Clone, Copy, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum MarketplaceFeed {
    Catalog,
    Installs,
}

/// Reads a publisher feed from the HTTPS origin configured at build time.
/// The renderer may select a feed but cannot supply a URL.
#[tauri::command]
pub async fn plugin_marketplace_catalog(feed: Option<MarketplaceFeed>) -> Result<String, String> {
    use sha2::{Digest, Sha256};

    let endpoint = option_env!("BUZZ_BUILD_PLUGIN_CATALOG_URL")
        .ok_or("No plugin catalog configured for this build")?;
    let mut url = reqwest::Url::parse(endpoint).map_err(|_| "Invalid plugin catalog URL")?;
    if url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
        || url.query() != Some("lastModified")
    {
        return Err("Invalid plugin catalog lookup URL".into());
    }
    let feed = feed.unwrap_or(MarketplaceFeed::Catalog);
    let directory = url
        .path()
        .strip_prefix("/artifactory/api/storage/")
        .filter(|path| path.ends_with('/'))
        .ok_or("Invalid plugin catalog directory")?
        .to_owned();
    let directory = match feed {
        MarketplaceFeed::Catalog => directory,
        MarketplaceFeed::Installs => {
            let parent = directory
                .strip_suffix("/catalog/")
                .ok_or("No install counts configured for this catalog")?;
            let sibling = format!("{parent}/installs/");
            url.set_path(&format!("/artifactory/api/storage/{sibling}"));
            sibling
        }
    };
    let client = reqwest::Client::builder()
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .timeout(TIMEOUT)
        .build()
        .map_err(|e| e.to_string())?;
    let lookup = client
        .get(url.clone())
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let lookup: serde_json::Value =
        serde_json::from_slice(&read(lookup, 16 * 1024, "Catalog lookup exceeds 16 KiB").await?)
            .map_err(|e| e.to_string())?;
    let name = lookup["uri"]
        .as_str()
        .and_then(|uri| uri.rsplit('/').next())
        .ok_or("Missing plugin catalog filename")?;
    let pin = marketplace_feed_pin(name, feed).ok_or("Invalid plugin publisher feed filename")?;
    url.set_query(None);
    url.set_path(&format!("/artifactory/{directory}{name}"));
    let response = client.get(url).send().await.map_err(|e| e.to_string())?;
    let body = read(
        response,
        8 * 1024 * 1024,
        "Plugin publisher feed exceeds 8 MiB",
    )
    .await?;
    if !format!("{:x}", Sha256::digest(&body)).starts_with(pin) {
        return Err("Plugin publisher feed does not match its published SHA-256".into());
    }
    String::from_utf8(body).map_err(|e| e.to_string())
}

fn marketplace_feed_pin(name: &str, feed: MarketplaceFeed) -> Option<&str> {
    let lower_hex = |value: &str| {
        value
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
    };
    match feed {
        MarketplaceFeed::Catalog => {
            let filename = name.strip_prefix("catalog-")?.strip_suffix(".json")?;
            let (hash, revision) = filename.split_once('-').unwrap_or((filename, ""));
            (hash.len() == 64
                && lower_hex(hash)
                && (revision.is_empty() || (revision.len() == 12 && lower_hex(revision))))
            .then_some(hash)
        }
        MarketplaceFeed::Installs => {
            let filename = name.strip_prefix("installs-")?.strip_suffix(".json")?;
            let (time, hash) = filename.split_once('-')?;
            let (date, clock) = time.strip_suffix('Z')?.split_once('T')?;
            (date.len() == 8
                && clock.len() == 6
                && date
                    .bytes()
                    .chain(clock.bytes())
                    .all(|b| b.is_ascii_digit())
                && hash.len() == 16
                && lower_hex(hash))
            .then_some(hash)
        }
    }
}
