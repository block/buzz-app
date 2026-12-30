//! A move carries one identity's configuration and Attention progress.
//! Reconstruct the exact key set on both machines. An incoming package
//! cannot name another agent, a general preference, a file or a cache.
use super::{AppAgent, Result, INVALID, LARGE};
use crate::agent_state::AgentState;
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

pub(super) type Records = BTreeMap<String, String>;
const RECORD: &str = "buzz.agent.v1:";
const CATCH_UP: &str = "buzz.agents.catch-up.v1:";
const VALUE_LIMIT: usize = 4 * 1024 * 1024;
const CONFLICT: &str = "This device has different local agent settings";

fn keys(rows: &[AppAgent]) -> Result<BTreeSet<String>> {
    let mut keys = BTreeSet::new();
    let first = rows.first().ok_or(INVALID)?;
    // Shared configuration stays under the home key even after leaving home.
    keys.insert(format!("{RECORD}{}", first.pubkey));
    for row in rows {
        let membership = if row.home.is_some() {
            let host = row.relay.strip_prefix("wss://").ok_or(INVALID)?;
            let encoded = host
                .replace('[', "%5B")
                .replace(']', "%5D")
                .replace(':', "%3A");
            format!("{}@{encoded}", row.pubkey)
        } else {
            row.pubkey.clone()
        };
        keys.insert(format!("{RECORD}{membership}"));
        keys.insert(format!("{CATCH_UP}{membership}"));
    }
    Ok(keys)
}

pub(super) fn snapshot(store: &AgentState, rows: &[AppAgent]) -> Result<Records> {
    let mut raw = Records::new();
    let mut total = 0;
    for key in keys(rows)? {
        if let Some(value) = store.read(&key)? {
            total += value.len();
            if value.len() > VALUE_LIMIT || total > 32 * 1024 * 1024 {
                return Err(LARGE.into());
            }
            raw.insert(key, value);
        }
    }
    Ok(raw)
}

fn timer(state: &mut Value) -> Result<()> {
    let fields = state.as_object_mut().ok_or(INVALID)?;
    fields.retain(|key, _| matches!(key.as_str(), "armedAt" | "nextDue" | "used" | "delivery"));
    if fields.get("delivery").and_then(Value::as_str) == Some("handing-off") {
        fields.insert("delivery".into(), "uncertain".into());
    }
    Ok(())
}

fn record(membership: &str, mut value: Value) -> Result<Value> {
    if value["pubkey"] != membership {
        return Err(INVALID.into());
    }
    let fields = value.as_object_mut().ok_or(INVALID)?;
    fields.retain(|key, _| {
        matches!(
            key.as_str(),
            "pubkey"
                | "config"
                | "modelRoute"
                | "attention"
                | "attentionEnabled"
                | "attentionStorage"
                | "timers"
                | "sourceRuns"
        )
    });
    // Never restore arbitrary harness config, MCP launches, local grants,
    // folder access or approvals. Synced fields are re-read at startup.
    if let Some(config) = fields.get_mut("config") {
        if let Some(config) = config.as_object_mut() {
            config.retain(|key, v| {
                v.is_string()
                    && matches!(
                        key.as_str(),
                        "instructions"
                            | "model"
                            | "effort"
                            | "provider"
                            | "voice"
                            | "scope"
                            | "preset"
                    )
            });
        } else {
            *config = Value::Null;
        }
    }
    if let Some(timers) = fields.get_mut("timers") {
        for state in timers.as_object_mut().ok_or(INVALID)?.values_mut() {
            timer(state)?;
        }
    }
    if let Some(objects) = fields.get_mut("attention") {
        for object in objects.as_object_mut().ok_or(INVALID)?.values_mut() {
            // The normal reader validates these definitions, including
            // source registration config and disabled legacy extensions.
            let Some(watch) = object.get_mut("value").and_then(Value::as_object_mut) else {
                continue;
            };
            if let Some(envelope) = watch
                .get_mut("interest_paused")
                .and_then(Value::as_object_mut)
            {
                envelope.retain(|key, _| matches!(key.as_str(), "timer" | "completed"));
                if let Some(state) = envelope.get_mut("timer") {
                    timer(state)?;
                }
            }
            if let Some(state) = watch.get_mut("timer_state") {
                timer(state)?;
            }
        }
    }
    Ok(value)
}

fn progress(membership: &str, mut value: Value) -> Result<Value> {
    if value["version"] != 1 {
        return Err(INVALID.into());
    }
    let fields = value.as_object_mut().ok_or(INVALID)?;
    fields.retain(|k, _| matches!(k.as_str(), "version" | "streams"));
    for (key, checkpoint) in fields
        .get_mut("streams")
        .and_then(Value::as_object_mut)
        .ok_or(INVALID)?
    {
        let stream: Value = serde_json::from_str(key).map_err(|_| INVALID)?;
        if stream[0] != membership {
            return Err(INVALID.into());
        }
        checkpoint.as_object_mut().ok_or(INVALID)?.retain(|k, _| {
            matches!(
                k.as_str(),
                "through" | "upper" | "read" | "after" | "heard" | "hidden"
            )
        });
    }
    Ok(value)
}

pub(super) fn portable(rows: &[AppAgent], raw: &Records) -> Result<Records> {
    let allowed = keys(rows)?;
    raw.iter()
        .map(|(key, text)| {
            if !allowed.contains(key) || text.len() > VALUE_LIMIT {
                return Err(INVALID.into());
            }
            let value = serde_json::from_str(text).map_err(|_| INVALID)?;
            let safe = if let Some(membership) = key.strip_prefix(RECORD) {
                record(membership, value)?
            } else {
                progress(key.strip_prefix(CATCH_UP).ok_or(INVALID)?, value)?
            };
            let text = serde_json::to_string(&safe).map_err(|_| INVALID)?;
            if text.len() > VALUE_LIMIT {
                return Err(LARGE.into());
            }
            Ok((key.clone(), text))
        })
        .collect()
}

pub(super) fn check(store: &AgentState, rows: &[AppAgent], records: &Records) -> Result<()> {
    let local = snapshot(store, rows)?;
    // An identical copied record may still contain device-only history.
    if portable(rows, &local)?
        .iter()
        .any(|(key, value)| records.get(key) != Some(value))
    {
        return Err(CONFLICT.into());
    }
    Ok(())
}

#[derive(PartialEq)]
pub(super) enum Restore {
    Rollback,
    Fresh,
    Repair,
}

/// Replays and matching local rows are safe. Never replace a changed value,
/// including when a concurrent writer wins between inspection and add.
pub(super) fn restore(
    store: &AgentState,
    rows: &[AppAgent],
    records: &Records,
    mode: Restore,
) -> Result<()> {
    let allowed = keys(rows)?;
    for (key, value) in records {
        if !allowed.contains(key) || value.len() > VALUE_LIMIT {
            return Err(INVALID.into());
        }
        if let Some(existing) = store.add(key, value)? {
            // A missing credential on a copied identity is a key repair.
            // Its own settings and history take priority.
            if mode != Restore::Repair
                && existing != *value
                && (mode == Restore::Rollback
                    || portable(rows, &Records::from([(key.clone(), existing)]))?.get(key)
                        != Some(value))
            {
                return Err(CONFLICT.into());
            }
        }
    }
    Ok(())
}
