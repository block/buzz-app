//! Start a Google Meet from a conversation.
//!
//! Each person connects their own Google account; "Start a Google Meet" then
//! creates an instant meeting through the Meet API, and the plugin
//! (`src/bundled/google-meet`) posts its join link as an ordinary message.
//!
//! Sign-in uses the app's loopback OAuth host (`oauth_callback`: state,
//! single-use callback, browser focus return) with PKCE. The refresh token is
//! kept in the OS credential store under one item for this OS user and build,
//! so every Buzz profile on the computer shares it. Access and refresh tokens
//! never leave native code.
//!
//! [`GoogleMeet`] owns the sign-in attempt and every write to the saved token
//! under one lock. Cancel and Disconnect invalidate the attempt in progress,
//! and an attempt saves its token only if it is still current, so a late
//! sign-in or a late refused refresh never overwrites or deletes a newer
//! connection.
//!
//! The OAuth client comes from `BUZZ_BUILD_GOOGLE_MEET_CLIENT_ID` and
//! `BUZZ_BUILD_GOOGLE_MEET_CLIENT_SECRET` at build time. A build without both
//! still compiles; the commands then answer "not set up for this build".
use crate::oauth_callback::{OAuthCallbackHost, OAuthRequest};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{sync::Mutex, time::Duration};
use tauri_plugin_opener::OpenerExt;
use zeroize::Zeroizing;

const AUTHORIZE_URL: &str = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
const MEET_SPACES_URL: &str = "https://meet.googleapis.com/v2/spaces";
/// Google authorizes creating meeting spaces and reading or changing metadata
/// of the spaces this app created. Buzz only creates them.
const SCOPE: &str = "https://www.googleapis.com/auth/meetings.space.created";
const CALLBACK_OWNER: &str = "buzz.google-meet";
const NOT_CONFIGURED: &str = "Google Meet is not set up for this build of Buzz.";
const CANCELED: &str = "Google sign-in was canceled.";
const IN_PROGRESS: &str =
    "Google sign-in is already in progress. Finish it in your browser, or cancel it in Settings → Google Meet.";
const RECONNECT: &str =
    "Your Google account connection has expired. Connect it again in Settings → Google Meet.";
const UNAVAILABLE: &str = "Google Meet is unavailable. Restart Buzz and try again.";

#[cfg_attr(test, allow(dead_code))]
const SERVICE: &str = if cfg!(debug_assertions) {
    "xyz.block.buzz.desktop.google-meet.debug"
} else {
    "xyz.block.buzz.desktop.google-meet"
};
#[cfg_attr(test, allow(dead_code))]
const ACCOUNT: &str = "refresh-token";

struct Client {
    id: &'static str,
    /// Google issues a secret for Desktop-app clients and its token endpoint
    /// requires it. It cannot stay secret in an installed app (RFC 8252
    /// §8.5); PKCE is what protects the exchange.
    secret: &'static str,
}

fn client() -> Result<Client, String> {
    let id = option_env!("BUZZ_DESKTOP_BUILD_GOOGLE_MEET_CLIENT_ID").unwrap_or_default();
    let secret = option_env!("BUZZ_DESKTOP_BUILD_GOOGLE_MEET_CLIENT_SECRET").unwrap_or_default();
    if id.is_empty() || secret.is_empty() {
        return Err(NOT_CONFIGURED.into());
    }
    Ok(Client { id, secret })
}

#[derive(Deserialize)]
struct TokenResponse {
    access_token: String,
    #[serde(default)]
    refresh_token: Option<String>,
}

#[derive(Deserialize)]
struct TokenError {
    error: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SpaceResponse {
    #[serde(default)]
    meeting_uri: Option<String>,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GoogleMeeting {
    meeting_uri: String,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GoogleMeetStatus {
    connected: bool,
    connecting: bool,
}

// ── Credential store ─────────────────────────────────────────────────────

#[cfg(not(test))]
fn read_token() -> Result<Option<Zeroizing<String>>, String> {
    match buzz_credential_store::read(SERVICE, ACCOUNT) {
        Ok(bytes) => {
            let text = std::str::from_utf8(&bytes)
                .map_err(|_| "The saved Google connection is damaged".to_string())?;
            let token = text.trim();
            Ok((!token.is_empty()).then(|| Zeroizing::new(token.to_owned())))
        }
        Err(buzz_credential_store::Error::Absent) => Ok(None),
        Err(_) => Err("Could not read the saved Google connection".into()),
    }
}
#[cfg(not(test))]
fn save_token(token: &str) -> Result<(), String> {
    buzz_credential_store::replace(SERVICE, ACCOUNT, token.as_bytes())
        .map_err(|_| "Could not save the Google connection".into())
}
#[cfg(not(test))]
fn delete_token() -> Result<(), String> {
    match buzz_credential_store::delete(SERVICE, ACCOUNT) {
        Ok(()) | Err(buzz_credential_store::Error::Absent) => Ok(()),
        Err(_) => Err("Could not remove the Google connection".into()),
    }
}
#[cfg(test)]
thread_local! {
    static TEST_TOKEN: std::cell::RefCell<Option<String>> = const { std::cell::RefCell::new(None) };
}
#[cfg(test)]
fn read_token() -> Result<Option<Zeroizing<String>>, String> {
    Ok(TEST_TOKEN.with(|t| t.borrow().clone().map(Zeroizing::new)))
}
#[cfg(test)]
fn save_token(token: &str) -> Result<(), String> {
    TEST_TOKEN.with(|t| *t.borrow_mut() = Some(token.to_owned()));
    Ok(())
}
#[cfg(test)]
fn delete_token() -> Result<(), String> {
    TEST_TOKEN.with(|t| *t.borrow_mut() = None);
    Ok(())
}

// ── Connection state ─────────────────────────────────────────────────────

#[derive(Default)]
struct State {
    /// Bumped by every new attempt, Cancel and Disconnect. An attempt may
    /// save its token only while this still equals its own number.
    generation: u64,
    pending: Option<Pending>,
}

struct Pending {
    generation: u64,
    callback: Option<String>,
}

/// The sign-in in progress and every change to the saved token, under one
/// lock so they cannot interleave.
#[derive(Default)]
pub(crate) struct GoogleMeet(Mutex<State>);

impl GoogleMeet {
    fn lock(&self) -> Result<std::sync::MutexGuard<'_, State>, String> {
        self.0.lock().map_err(|_| UNAVAILABLE.to_owned())
    }

    fn connecting(&self) -> Result<bool, String> {
        Ok(self.lock()?.pending.is_some())
    }

    /// Starts an attempt, or refuses while another one is pending.
    fn begin(&self) -> Result<u64, String> {
        let mut state = self.lock()?;
        if state.pending.is_some() {
            return Err(IN_PROGRESS.into());
        }
        state.generation += 1;
        let generation = state.generation;
        state.pending = Some(Pending {
            generation,
            callback: None,
        });
        Ok(generation)
    }

    /// Records the browser callback so Cancel can end it. False when the
    /// attempt was canceled meanwhile; the caller then cancels the callback.
    fn attach(&self, generation: u64, callback: &str) -> Result<bool, String> {
        let mut state = self.lock()?;
        match state.pending.as_mut() {
            Some(pending) if pending.generation == generation => {
                pending.callback = Some(callback.to_owned());
                Ok(true)
            }
            _ => Ok(false),
        }
    }

    /// Ends an attempt. Saves `token` only if the attempt is still current;
    /// a canceled or superseded attempt saves nothing and reports Canceled.
    fn finish(&self, generation: u64, token: Option<&str>) -> Result<(), String> {
        let mut state = self.lock()?;
        let current = state.generation == generation;
        if state
            .pending
            .as_ref()
            .is_some_and(|pending| pending.generation == generation)
        {
            state.pending = None;
        }
        match token {
            Some(token) if current => save_token(token),
            Some(_) => Err(CANCELED.into()),
            None => Ok(()),
        }
    }

    /// Invalidates the attempt in progress. Returns its browser callback, if
    /// any, for the caller to cancel.
    fn cancel(&self) -> Result<Option<String>, String> {
        let mut state = self.lock()?;
        let Some(pending) = state.pending.take() else {
            return Ok(None);
        };
        state.generation += 1;
        Ok(pending.callback)
    }

    /// Invalidates any attempt and deletes the saved token. Returns the
    /// attempt's browser callback, for the caller to cancel even when the
    /// deletion failed, and the deletion's result.
    fn disconnect(&self) -> Result<(Option<String>, Result<(), String>), String> {
        let mut state = self.lock()?;
        state.generation += 1;
        let callback = state.pending.take().and_then(|pending| pending.callback);
        Ok((callback, delete_token()))
    }

    /// Deletes the saved token after Google refused it, unless it has been
    /// replaced since the refused request read it.
    fn forget_refused(&self, refused: &str) -> Result<(), String> {
        let _state = self.lock()?;
        match read_token()? {
            Some(saved) if saved.as_str() == refused => delete_token(),
            _ => Ok(()),
        }
    }
}

// ── Pure helpers ─────────────────────────────────────────────────────────

fn pkce_pair() -> Result<(Zeroizing<String>, String), String> {
    let mut random = Zeroizing::new([0u8; 32]);
    getrandom::fill(random.as_mut()).map_err(|_| "Could not start Google sign-in")?;
    let verifier = Zeroizing::new(URL_SAFE_NO_PAD.encode(random.as_ref()));
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    Ok((verifier, challenge))
}

fn authorization_url(client_id: &str, challenge: &str) -> String {
    let mut url = url::Url::parse(AUTHORIZE_URL).expect("valid Google authorization URL");
    url.query_pairs_mut()
        .append_pair("client_id", client_id)
        .append_pair("response_type", "code")
        .append_pair("scope", SCOPE)
        // A refresh token is issued only with offline access, and on a repeat
        // consent only when consent is asked for again.
        .append_pair("access_type", "offline")
        .append_pair("prompt", "consent")
        .append_pair("code_challenge", challenge)
        .append_pair("code_challenge_method", "S256");
    url.into()
}

/// The authorization code from a callback, or why there is none.
fn callback_code(parameters: &[(String, String)]) -> Result<String, String> {
    let value = |name: &str| {
        parameters
            .iter()
            .find(|(key, _)| key == name)
            .map(|(_, value)| value.clone())
    };
    if let Some(error) = value("error") {
        return Err(if error == "access_denied" {
            CANCELED.into()
        } else {
            format!("Google sign-in failed ({error}).")
        });
    }
    value("code")
        .filter(|code| !code.is_empty())
        .ok_or_else(|| "Google did not return a sign-in code.".into())
}

fn token_form(pairs: &[(&str, &str)]) -> String {
    let mut form = url::form_urlencoded::Serializer::new(String::new());
    for (name, value) in pairs {
        form.append_pair(name, value);
    }
    form.finish()
}

/// How a token request failed. Only Google's `invalid_grant` error code means
/// the grant itself is gone (RFC 6749 §5.2); anything else may be temporary.
#[derive(Debug, PartialEq)]
enum TokenFailure {
    Refused,
    Other(String),
}

fn token_failure(body: &str) -> TokenFailure {
    match serde_json::from_str::<TokenError>(body) {
        Ok(error) if error.error == "invalid_grant" => TokenFailure::Refused,
        _ => TokenFailure::Other("Google refused the request. Try again.".into()),
    }
}

fn parse_meeting(body: &str) -> Result<GoogleMeeting, String> {
    let space: SpaceResponse =
        serde_json::from_str(body).map_err(|_| "Google Meet sent an unexpected reply.")?;
    let meeting_uri = space
        .meeting_uri
        .filter(|uri| uri.starts_with("https://meet.google.com/"))
        .ok_or("Google Meet did not return a join link.")?;
    Ok(GoogleMeeting { meeting_uri })
}

// ── Network ──────────────────────────────────────────────────────────────

fn http() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|_| "Could not reach Google. Try again.".into())
}

async fn token_request(form: String) -> Result<TokenResponse, TokenFailure> {
    let unreachable = || TokenFailure::Other("Could not reach Google. Try again.".into());
    let response = http()
        .map_err(TokenFailure::Other)?
        .post(TOKEN_URL)
        .header("content-type", "application/x-www-form-urlencoded")
        .body(form)
        .send()
        .await
        .map_err(|_| unreachable())?;
    let status = response.status();
    let body = response.text().await.map_err(|_| unreachable())?;
    if !status.is_success() {
        return Err(token_failure(&body));
    }
    serde_json::from_str(&body)
        .map_err(|_| TokenFailure::Other("Google sent an unexpected reply.".into()))
}

/// A fresh access token. A refused refresh forgets that refresh token (only
/// if it is still the saved one) and asks the person to reconnect; any other
/// failure keeps the connection.
async fn access_token(meet: &GoogleMeet) -> Result<Zeroizing<String>, String> {
    let client = client()?;
    let refresh = read_token()?.ok_or("Connect your Google account first.")?;
    let form = token_form(&[
        ("grant_type", "refresh_token"),
        ("refresh_token", refresh.as_str()),
        ("client_id", client.id),
        ("client_secret", client.secret),
    ]);
    match token_request(form).await {
        Ok(token) => Ok(Zeroizing::new(token.access_token)),
        Err(TokenFailure::Refused) => {
            meet.forget_refused(&refresh)?;
            Err(RECONNECT.into())
        }
        Err(TokenFailure::Other(error)) => Err(error),
    }
}

// ── Commands ─────────────────────────────────────────────────────────────

/// Whether this computer holds a Google connection and whether a sign-in is
/// in progress. Whether Google still honours the connection shows on the next
/// meeting.
#[tauri::command]
pub(crate) fn google_meet_status(
    meet: tauri::State<'_, GoogleMeet>,
) -> Result<GoogleMeetStatus, String> {
    client()?;
    Ok(GoogleMeetStatus {
        connected: read_token()?.is_some(),
        connecting: meet.connecting()?,
    })
}

/// Opens Google sign-in in the browser and saves the refresh token it yields.
#[tauri::command]
pub(crate) async fn google_meet_connect<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    callback: tauri::State<'_, OAuthCallbackHost>,
    meet: tauri::State<'_, GoogleMeet>,
) -> Result<(), String> {
    let client = client()?;
    let generation = meet.begin()?;
    let outcome = connect(&app, &callback, &meet, &client, generation).await;
    match outcome {
        Ok(token) => meet.finish(generation, Some(token.as_str())),
        Err(error) => {
            meet.finish(generation, None)?;
            Err(error)
        }
    }
}

/// One sign-in attempt up to the refresh token. Saving it is left to
/// [`GoogleMeet::finish`], which knows whether the attempt is still current.
async fn connect<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    callback: &OAuthCallbackHost,
    meet: &GoogleMeet,
    client: &Client,
    generation: u64,
) -> Result<Zeroizing<String>, String> {
    let (verifier, challenge) = pkce_pair()?;
    let attempt = callback
        .begin(
            CALLBACK_OWNER,
            OAuthRequest {
                authorization_url: authorization_url(client.id, &challenge),
                callback_path: format!("/google-meet/{}", uuid::Uuid::new_v4()),
                use_state: true,
            },
            |url| {
                app.opener()
                    .open_url(url, None::<&str>)
                    .map_err(|_| "Could not open the browser for Google sign-in".to_owned())
            },
        )
        // An attempt canceled moments ago may still hold the host's slot.
        .map_err(|error| {
            if error == "An OAuth callback is already pending" {
                IN_PROGRESS.to_owned()
            } else {
                error
            }
        })?;
    if !meet.attach(generation, &attempt.id)? {
        let _ = callback.cancel(&attempt.id);
        return Err(CANCELED.into());
    }
    let parameters = match callback.wait(&attempt.id).await {
        Ok(callback) => callback.parameters,
        // The host reports a canceled or abandoned attempt in these words;
        // any other failure (such as a timeout) passes through as it is.
        Err(error) => {
            return Err(
                if error == "Sign-in canceled." || error == "Sign-in is no longer available" {
                    CANCELED.into()
                } else {
                    error
                },
            )
        }
    };
    let outcome = async {
        let code = callback_code(&parameters)?;
        let form = token_form(&[
            ("grant_type", "authorization_code"),
            ("code", code.as_str()),
            ("redirect_uri", attempt.callback_url.as_str()),
            ("code_verifier", verifier.as_str()),
            ("client_id", client.id),
            ("client_secret", client.secret),
        ]);
        let token = token_request(form).await.map_err(|failure| match failure {
            TokenFailure::Refused => {
                "Google sign-in expired before it finished. Try again.".to_owned()
            }
            TokenFailure::Other(error) => error,
        })?;
        token.refresh_token.map(Zeroizing::new).ok_or_else(|| {
            "Google did not grant offline access. Connect again and approve the request.".to_owned()
        })
    }
    .await;
    callback.complete(app.clone(), attempt.id).await;
    outcome
}

/// Cancels the sign-in in progress, whichever screen started it.
#[tauri::command]
pub(crate) fn google_meet_connect_cancel(
    callback: tauri::State<'_, OAuthCallbackHost>,
    meet: tauri::State<'_, GoogleMeet>,
) -> Result<(), String> {
    if let Some(id) = meet.cancel()? {
        callback.cancel(&id)?;
    }
    Ok(())
}

/// Forgets the Google connection on this computer and cancels any sign-in in
/// progress. It does not revoke the grant at Google.
#[tauri::command]
pub(crate) fn google_meet_disconnect(
    callback: tauri::State<'_, OAuthCallbackHost>,
    meet: tauri::State<'_, GoogleMeet>,
) -> Result<(), String> {
    let (pending, deleted) = meet.disconnect()?;
    if let Some(id) = pending {
        callback.cancel(&id)?;
    }
    deleted
}

/// Creates an instant meeting (no calendar event) and returns its join link.
#[tauri::command]
pub(crate) async fn google_meet_create(
    meet: tauri::State<'_, GoogleMeet>,
) -> Result<GoogleMeeting, String> {
    let token = access_token(&meet).await?;
    let response = http()?
        .post(MEET_SPACES_URL)
        .bearer_auth(token.as_str())
        .header("content-type", "application/json")
        .body("{}")
        .send()
        .await
        .map_err(|_| "Could not reach Google Meet. Try again.")?;
    let status = response.status();
    let body = response
        .text()
        .await
        .map_err(|_| "Could not reach Google Meet. Try again.")?;
    if status == reqwest::StatusCode::FORBIDDEN {
        return Err("Google refused to create the meeting. Check that the Google Meet API is enabled for this app.".into());
    }
    if !status.is_success() {
        return Err("Google could not create the meeting. Try again.".into());
    }
    parse_meeting(&body)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn saved() -> Option<String> {
        read_token().unwrap().map(|token| token.to_string())
    }

    #[test]
    fn pkce_challenge_is_the_sha256_of_the_verifier() {
        let (verifier, challenge) = pkce_pair().unwrap();
        assert!(verifier.len() >= 43 && verifier.len() <= 128);
        assert_eq!(
            challenge,
            URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
        );
        assert_ne!(challenge, *verifier);
    }

    #[test]
    fn authorization_url_asks_for_offline_access_with_pkce_and_no_redirect() {
        let url = url::Url::parse(&authorization_url("client-1", "chal")).unwrap();
        let pairs: Vec<_> = url.query_pairs().into_owned().collect();
        let get = |name: &str| {
            pairs
                .iter()
                .find(|(k, _)| k == name)
                .map(|(_, v)| v.as_str())
        };
        assert_eq!(get("client_id"), Some("client-1"));
        assert_eq!(get("scope"), Some(SCOPE));
        assert_eq!(get("access_type"), Some("offline"));
        assert_eq!(get("code_challenge_method"), Some("S256"));
        // oauth_callback adds redirect_uri and state; it refuses URLs that carry them.
        assert_eq!(get("redirect_uri"), None);
        assert_eq!(get("state"), None);
    }

    #[test]
    fn callback_code_reads_the_code_or_the_refusal() {
        let p = |pairs: &[(&str, &str)]| {
            pairs
                .iter()
                .map(|(k, v)| (k.to_string(), v.to_string()))
                .collect::<Vec<_>>()
        };
        assert_eq!(
            callback_code(&p(&[("code", "abc"), ("state", "s")])),
            Ok("abc".into())
        );
        assert_eq!(
            callback_code(&p(&[("error", "access_denied")])),
            Err(CANCELED.into())
        );
        assert!(callback_code(&p(&[("error", "server_error")])).is_err());
        assert!(callback_code(&p(&[("code", "")])).is_err());
    }

    #[test]
    fn parse_meeting_accepts_only_a_meet_link() {
        assert_eq!(
            parse_meeting(
                r#"{"meetingUri":"https://meet.google.com/abc-defg-hij","meetingCode":"abc-defg-hij"}"#
            ),
            Ok(GoogleMeeting {
                meeting_uri: "https://meet.google.com/abc-defg-hij".into(),
            })
        );
        assert!(parse_meeting(r#"{"meetingUri":"https://evil.example/x"}"#).is_err());
        assert!(parse_meeting("{}").is_err());
        assert!(parse_meeting("not json").is_err());
    }

    #[test]
    fn only_the_invalid_grant_error_code_means_the_connection_is_gone() {
        assert_eq!(
            token_failure(
                r#"{"error":"invalid_grant","error_description":"Token has been expired or revoked."}"#
            ),
            TokenFailure::Refused
        );
        // Temporary or unrelated failures keep the connection, even if their
        // text mentions invalid_grant.
        for body in [
            r#"{"error":"invalid_request","error_description":"not an invalid_grant"}"#,
            r#"{"error":"temporarily_unavailable"}"#,
            "<html>502 invalid_grant</html>",
        ] {
            assert!(
                matches!(token_failure(body), TokenFailure::Other(_)),
                "{body}"
            );
        }
    }

    #[test]
    fn a_sign_in_canceled_before_its_token_arrives_saves_nothing() {
        let meet = GoogleMeet::default();
        let attempt = meet.begin().unwrap();
        assert!(meet.attach(attempt, "callback-1").unwrap());
        assert_eq!(meet.cancel().unwrap(), Some("callback-1".into()));
        assert_eq!(meet.finish(attempt, Some("late")), Err(CANCELED.into()));
        assert_eq!(saved(), None);
        assert!(!meet.connecting().unwrap());
    }

    #[test]
    fn disconnect_during_sign_in_wins_over_the_late_token() {
        let meet = GoogleMeet::default();
        save_token("old").unwrap();
        let attempt = meet.begin().unwrap();
        meet.disconnect().unwrap().1.unwrap();
        assert_eq!(meet.finish(attempt, Some("late")), Err(CANCELED.into()));
        assert_eq!(saved(), None);
    }

    #[test]
    fn a_stale_attempt_cannot_end_or_overwrite_the_next_one() {
        let meet = GoogleMeet::default();
        let first = meet.begin().unwrap();
        assert_eq!(meet.begin(), Err(IN_PROGRESS.into()));
        meet.cancel().unwrap();
        let second = meet.begin().unwrap();
        assert!(!meet.attach(first, "callback-1").unwrap());
        assert_eq!(meet.finish(first, Some("first")), Err(CANCELED.into()));
        assert!(meet.connecting().unwrap());
        meet.finish(second, Some("second")).unwrap();
        assert_eq!(saved(), Some("second".into()));
        assert!(!meet.connecting().unwrap());
    }

    #[test]
    fn a_refused_refresh_forgets_only_the_token_it_refused() {
        let meet = GoogleMeet::default();
        save_token("newer").unwrap();
        meet.forget_refused("older").unwrap();
        assert_eq!(saved(), Some("newer".into()));
        meet.forget_refused("newer").unwrap();
        assert_eq!(saved(), None);
    }
}
