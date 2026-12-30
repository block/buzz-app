use super::*;
use sha2::{Digest, Sha256};

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Rollback {
    rows_hash: [u8; 32],
    records: storage::Records,
}

fn hash(rows: &[AppAgent]) -> Result<[u8; 32]> {
    Ok(Sha256::digest(serde_json::to_vec(rows).map_err(|_| INVALID)?).into())
}

struct Prepared {
    items: Vec<PausedAgent>,
    payloads: Vec<String>,
}

impl Session {
    fn rows(&self, keys: &BTreeSet<String>) -> Result<Vec<Vec<AppAgent>>> {
        let all = self.local.host.agents()?.list()?;
        keys.iter()
            .map(|pk| {
                let rows: Vec<_> = all
                    .iter()
                    .filter(|row| row.pubkey == *pk)
                    .cloned()
                    .collect();
                validate(&self.api.owner, &rows)?;
                Ok(rows)
            })
            .collect()
    }

    pub(super) async fn names(self: &Arc<Self>, keys: &BTreeSet<String>) -> Result<String> {
        let keys = keys.clone();
        self.work(move |s| {
            Ok(s.rows(&keys)?
                .iter()
                .map(|rows| rows[0].name.as_str())
                .collect::<Vec<_>>()
                .join("\n"))
        })
        .await
    }

    fn secret(&self, rows: &[AppAgent]) -> Result<Zeroizing<String>> {
        // Read every membership directly. The runtime cache is keyed by
        // pubkey alone and could conceal a missing individual credential.
        let read = |row: &AppAgent| {
            row.read_key(self.local.host.credentials.as_ref())
                .map_err(|_| KEY)
        };
        let secret = read(&rows[0])?.hex();
        for row in &rows[1..] {
            if read(row)?.hex() != secret {
                return Err(KEY.into());
            }
        }
        Ok(secret)
    }

    fn prepare(
        &self,
        keys: &BTreeSet<String>,
        id: &str,
        key: &Key,
        limits: &client::Limits,
    ) -> Result<Prepared> {
        if keys.len() > limits.max_items_per_transfer {
            return Err(LARGE.into());
        }
        let mut total = 0;
        let mut local = 0;
        let mut items = Vec::new();
        let mut payloads = Vec::new();
        for rows in self.rows(keys)? {
            let item_id = Uuid::new_v4().to_string();
            let context = self.context(id, &item_id, key);
            let raw = Rollback {
                rows_hash: hash(&rows)?,
                records: storage::snapshot(&self.local.state, &rows)?,
            };
            let package = Package {
                records: storage::portable(&rows, &raw.records)?,
                secret: self.secret(&rows)?.to_string(),
                rows: rows.clone(),
            };
            let payload = context.seal(
                Purpose::Send,
                &package,
                limits.max_item_bytes.min(client::MAX_ITEM),
            )?;
            total += payload.len();
            if total > limits.max_transfer_bytes.min(client::MAX_TOTAL) {
                return Err(LARGE.into());
            }
            let rollback = context.seal(Purpose::Rollback, &raw, codec::LOCAL_LIMIT)?;
            local += rollback.len();
            if local > codec::LOCAL_LIMIT {
                return Err(LARGE.into());
            }
            items.push(PausedAgent {
                transfer_id: id.into(),
                item_id,
                rows,
                rollback,
            });
            payloads.push(payload);
        }
        Ok(Prepared { items, payloads })
    }

    fn rollback(&self, item: &PausedAgent, key: &Key) -> Result<storage::Records> {
        let context = self.context(&item.transfer_id, &item.item_id, key);
        let raw: Rollback = context.open(Purpose::Rollback, &item.rollback, codec::LOCAL_LIMIT)?;
        if raw.rows_hash != hash(&item.rows)? {
            return Err(INVALID.into());
        }
        Ok(raw.records)
    }

    fn pause(&self, keys: &BTreeSet<String>, prepared: &Prepared, key: &Key) -> Result<()> {
        self.custody(keys, true, |agents| {
            let mut payloads = prepared.payloads.iter();
            agents.pause_transfer(&self.api.owner, &prepared.items, |item| {
                let context = self.context(&item.transfer_id, &item.item_id, key);
                let payload = payloads.next().ok_or(INVALID)?;
                let package: Package = context.open(Purpose::Send, payload, client::MAX_ITEM)?;
                if package.rows != item.rows
                    || self.secret(&item.rows)?.as_str() != package.secret
                    || storage::snapshot(&self.local.state, &item.rows)?
                        != self.rollback(item, key)?
                {
                    return Err("Agent changed while preparing the move. Please try again.".into());
                }
                self.current()
            })?;
            for row in prepared.items.iter().flat_map(|p| &p.rows) {
                self.local.host.tokens.forget_row(&row.pubkey, &row.relay)?;
            }
            Ok(())
        })
    }

    pub(super) async fn send(self: &Arc<Self>, keys: BTreeSet<String>) -> Result<String> {
        let limits = self.api.list(None).await?.limits;
        let key = self.key().await?;
        let id = Uuid::new_v4().to_string();
        let mut turns = Vec::new();
        for pk in &keys {
            turns.push(self.local.host.profile_turn(pk).lock_owned().await);
        }
        let transfer = id.clone();
        let selected = keys.clone();
        let encryption = key.clone();
        let prepared = self
            .work(move |s| s.prepare(&selected, &transfer, &encryption, &limits))
            .await?;
        // The server knows this ID before the first durable pause. A partial
        // pause always has an explicit cancel path, even after a restart.
        self.api.create(&id, keys.len()).await?;
        let prepared = self
            .work(move |s| {
                s.pause(&keys, &prepared, &key)?;
                Ok(prepared)
            })
            .await;
        drop(turns);
        let prepared = match prepared {
            Ok(prepared) => prepared,
            Err(e) => {
                // A failed write can still have landed. No payload has been
                // released and only a positive receipt can re-enable a row.
                let _ = self.api.cancel(&id).await;
                return Err(e);
            }
        };
        for (item, payload) in prepared.items.iter().zip(&prepared.payloads) {
            self.current()?;
            self.api.put(&id, &item.item_id, payload).await?;
        }
        self.current()?;
        self.api.ready(&id).await?;
        Ok(id)
    }

    /// No selection means Cancel the entire outgoing transfer. With a
    /// selection this is either explicit resume or local-only cleanup.
    pub(super) async fn restore(
        self: &Arc<Self>,
        id: String,
        keys: Option<BTreeSet<String>>,
        cleanup: Option<&AgentEnvs>,
    ) -> Result<()> {
        let cancel = keys.is_none();
        let transfer = id.clone();
        let items = self
            .work(move |s| {
                let items: Vec<_> = s
                    .paused()?
                    .into_iter()
                    .filter(|p| {
                        p.transfer_id == transfer
                            && keys
                                .as_ref()
                                .is_none_or(|keys| keys.contains(&p.rows[0].pubkey))
                    })
                    .collect();
                if items.is_empty() || keys.is_some_and(|keys| keys.len() != items.len()) {
                    return Err(CONFLICT.into());
                }
                Ok(items)
            })
            .await?;
        let receipt = if cancel {
            self.api.cancel(&id).await?
        } else {
            self.api.status(&id).await?
        };
        for item in &items {
            let allowed = if cleanup.is_some() {
                receipt.state == State::Completed
                    && receipt.installed_item_ids.contains(&item.item_id)
            } else {
                receipt.resumable(&item.item_id)
            };
            if !allowed {
                return Err(CONFLICT.into());
            }
        }
        let key = self.key().await?;
        for item in items {
            let pk = item.rows[0].pubkey.clone();
            let host = &self.local.host;
            let _turn = host.profile_turn(&pk).lock_owned().await;
            let encryption = key.clone();
            let remove = cleanup.is_some();
            let (item, raw) = self
                .work(move |s| {
                    let raw = s.rollback(&item, &encryption)?;
                    if remove
                        && s.local
                            .host
                            .agents()?
                            .list()?
                            .iter()
                            .any(|r| r.pubkey == item.rows[0].pubkey)
                    {
                        return Err(CONFLICT.into());
                    }
                    Ok((item, raw))
                })
                .await?;
            if let Some(envs) = cleanup {
                self.current()?;
                host.tokens
                    .forget(&self.api.owner, &pk)
                    .await
                    .map_err(|_| STORAGE)?;
                envs.forget(&pk).await.map_err(|_| STORAGE)?;
            }
            self.work(move |s| {
                let credentials = s.local.host.credentials.as_ref();
                s.custody(&BTreeSet::from([pk]), remove, |agents| {
                    if remove {
                        agents
                            .remove_paused(&item, credentials)
                            .map_err(|_| STORAGE.to_owned())
                    } else {
                        agents.resume_transfer(&item, credentials, || {
                            storage::restore(
                                &s.local.state,
                                &item.rows,
                                &raw,
                                storage::Restore::Rollback,
                            )
                        })?;
                        for row in &item.rows {
                            s.local.host.tokens.reopen_row(&row.pubkey, &row.relay)?;
                        }
                        Ok(())
                    }
                })
            })
            .await?;
        }
        Ok(())
    }
}
