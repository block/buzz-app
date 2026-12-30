use super::*;
use buzz_agent_controller::TransferPlan;

/// Persist a random claim *before* contacting the service, then atomically
/// stage the exact acceptance set before complete. A crash in either window
/// resumes only this claim. Payloads remain owner-encrypted on disk.
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Pending {
    claim_id: String,
    accepted: Option<BTreeMap<String, String>>,
}

impl Pending {
    fn owns(&self, receipt: &Receipt) -> bool {
        receipt.claim_id.as_ref() == Some(&self.claim_id)
    }
    fn can_resume(&self, receipt: &Receipt) -> bool {
        self.owns(receipt)
            && (receipt.state == State::Claimed
                || matches!(receipt.state, State::ClaimExpired | State::Completed)
                    && self.accepted.is_some())
    }
}

fn outcome(row: &AppAgent, status: &'static str, message: &'static str) -> Outcome {
    Outcome {
        pubkey: row.pubkey.clone(),
        name: row.name.clone(),
        status,
        message,
    }
}

impl Session {
    fn stage_path(&self, id: &str) -> Result<PathBuf> {
        client::uuid(id)?;
        Ok(self.root.join("receiving").join(format!("{id}.json")))
    }
    fn read_stage(&self, id: &str) -> Result<Option<Pending>> {
        let path = self.stage_path(id)?;
        match fs::metadata(&path) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Ok(info) if info.len() <= (client::MAX_TOTAL * 2) as u64 => (),
            _ => return Err(STORAGE.into()),
        }
        let pending: Pending =
            serde_json::from_slice(&fs::read(path).map_err(|_| STORAGE)?).map_err(|_| STORAGE)?;
        client::uuid(&pending.claim_id)?;
        if let Some(items) = &pending.accepted {
            if items.len() > client::MAX_ITEMS
                || items.values().map(String::len).sum::<usize>() > client::MAX_TOTAL
            {
                return Err(INVALID.into());
            }
            for id in items.keys() {
                client::uuid(id)?;
            }
        }
        Ok(Some(pending))
    }
    fn save_stage(&self, id: &str, pending: &Pending) -> Result<()> {
        let bytes = serde_json::to_vec(pending).map_err(|_| STORAGE)?;
        buzz_fs::atomic_write(&self.stage_path(id)?, &bytes).map_err(|_| STORAGE.into())
    }
    fn discard(&self, id: &str) -> Result<()> {
        match fs::remove_file(self.stage_path(id)?) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(STORAGE.into()),
            _ => Ok(()),
        }
    }

    pub(super) fn receivable(&self, receipt: &Receipt) -> Result<bool> {
        if receipt.state == State::Ready {
            return Ok(true);
        }
        Ok(self
            .read_stage(&receipt.transfer_id)?
            .is_some_and(|stage| stage.can_resume(receipt)))
    }

    fn begin(&self, receipt: &Receipt) -> Result<Pending> {
        let id = &receipt.transfer_id;
        if self.paused()?.iter().any(|p| p.transfer_id == *id) {
            return Err(CONFLICT.into());
        }
        if let Some(pending) = self.read_stage(id)? {
            if pending.can_resume(receipt)
                || (receipt.state == State::Ready && pending.accepted.is_none())
            {
                return Ok(pending);
            }
            self.discard(id)?;
            return Err(CONFLICT.into());
        }
        if receipt.state != State::Ready {
            return Err(CONFLICT.into());
        }
        let pending = Pending {
            claim_id: Uuid::new_v4().to_string(),
            accepted: None,
        };
        self.save_stage(id, &pending)?;
        Ok(pending)
    }

    fn unpack(&self, id: &str, item: &str, payload: &str, key: &Key) -> Result<(Package, Secret)> {
        let package: Package =
            self.context(id, item, key)
                .open(Purpose::Send, payload, client::MAX_ITEM)?;
        let row =
            AppAgents::validate_transfer(&self.api.owner, &package.rows).map_err(|_| INVALID)?;
        let secret = Secret::parse(&package.secret, &row.pubkey).map_err(|_| INVALID)?;
        if storage::portable(&package.rows, &package.records)? != package.records {
            return Err(INVALID.into());
        }
        Ok((package, secret))
    }

    /// Prepare changes only. No incoming key, state or identity is installed,
    /// even for a repair of an otherwise runnable local row.
    fn stage(
        &self,
        id: &str,
        pending: &mut Pending,
        payloads: BTreeMap<String, String>,
        key: &Key,
    ) -> Result<Vec<Outcome>> {
        let host = &self.local.host;
        let mut seen = BTreeSet::new();
        let mut accepted = BTreeMap::new();
        let mut blocked = Vec::new();
        for (item, payload) in payloads {
            let (package, secret) = self.unpack(id, &item, &payload, key)?;
            let row = &package.rows[0];
            if !seen.insert(row.pubkey.clone()) {
                return Err(INVALID.into());
            }
            let verify = || {
                // A recipient's community restrictions can differ. Refuse
                // just this item so the sender can resume it immediately.
                validate(&self.api.owner, &package.rows)?;
                let agents = host.agents()?;
                if row.protection.is_some() {
                    super::super::confirm_protection_storage(
                        &agents,
                        &host.protection_upgrade,
                        super::super::protection_upgrade_dialog,
                    )?;
                }
                self.custody(&BTreeSet::from([row.pubkey.clone()]), false, |agents| {
                    let plan = agents.check_transfer(
                        &self.api.owner,
                        &package.rows,
                        &secret,
                        host.credentials.as_ref(),
                    )?;
                    if plan == TransferPlan::Install {
                        storage::check(&self.local.state, &package.rows, &package.records)?;
                    }
                    Ok(())
                })
            };
            if verify().is_ok() {
                accepted.insert(item, payload);
            } else {
                blocked.push(outcome(row,"blocked","Check local identities, settings, protection and key access. Resume this agent on the sending device."));
            }
        }
        self.current()?;
        pending.accepted = Some(accepted);
        self.save_stage(id, pending)?;
        Ok(blocked)
    }

    async fn activate(
        self: &Arc<Self>,
        id: String,
        item: String,
        payload: String,
        key: Key,
    ) -> Result<Outcome> {
        let (package, secret) = self
            .work(move |s| {
                let (package, secret) = s.unpack(&id, &item, &payload, &key)?;
                validate(&s.api.owner, &package.rows)?;
                Ok((package, secret))
            })
            .await?;
        let row = package.rows[0].clone();
        let pk = row.pubkey.clone();
        let host = &self.local.host;
        let _turn = host.profile_turn(&pk).lock_owned().await;
        let installed = self
            .work(move |s| {
                let host = &s.local.host;
                let plan = s.custody(&BTreeSet::from([pk]), false, |agents| {
                    agents.install_transfer(
                        &s.api.owner,
                        &package.rows,
                        &secret,
                        host.credentials.as_ref(),
                        |plan| {
                            s.current()?;
                            let mode = if plan == TransferPlan::Repair {
                                storage::Restore::Repair
                            } else {
                                storage::Restore::Fresh
                            };
                            storage::restore(&s.local.state, &package.rows, &package.records, mode)
                        },
                    )
                })?;
                for membership in &package.rows {
                    host.tokens
                        .reopen_row(&membership.pubkey, &membership.relay)?;
                }
                Ok((plan, package.rows.clone()))
            })
            .await;
        let Ok((plan, rows)) = installed else {
            return Ok(outcome(&row,"blocked","Keep this transfer on this device. Check local settings and key access, then retry Receive."));
        };
        if plan == TransferPlan::Existing {
            return Ok(outcome(
                &row,
                "existing",
                "Already on this device. Nothing was replaced.",
            ));
        }
        // The ordinary signer obtains evidence using this device's session,
        // the verified owner attestation and the newly installed agent key.
        for membership in rows {
            self.current()?;
            if host
                .signer(membership.pubkey, membership.relay)
                .await
                .is_err()
            {
                return Ok(outcome(
                    &row,
                    "relink",
                    "Installed. Check the community connection and relink this agent if needed.",
                ));
            }
        }
        Ok(if plan == TransferPlan::Repair {
            outcome(&row, "repaired", "Restored the missing key.")
        } else {
            outcome(&row, "installed", "Installed on this device.")
        })
    }

    pub(super) async fn receive(self: &Arc<Self>, id: String) -> Result<Vec<Outcome>> {
        let status = self.api.status(&id).await?;
        let key = self.key().await?;
        let (mut pending, mut receipt) =
            self.work(move |s| Ok((s.begin(&status)?, status))).await?;
        if receipt.state == State::Ready {
            receipt = self.api.claim(&id, &pending.claim_id).await?;
        }
        if !pending.can_resume(&receipt) {
            return Err(CONFLICT.into());
        }
        let mut outcomes = Vec::new();
        if pending.accepted.is_none() {
            let mut payloads = BTreeMap::new();
            let mut total = 0;
            for item in &receipt.item_ids {
                let payload = self.api.get(&id, &pending.claim_id, item).await?;
                total += payload.len();
                if total > client::MAX_TOTAL {
                    return Err(LARGE.into());
                }
                payloads.insert(item.clone(), payload);
            }
            let transfer = id.clone();
            let encryption = key.clone();
            (pending, outcomes) = self
                .work(move |s| {
                    let results = s.stage(&transfer, &mut pending, payloads, &encryption)?;
                    Ok((pending, results))
                })
                .await?;
        }
        let accepted = pending.accepted.ok_or(INVALID)?;
        let installed: Vec<_> = accepted.keys().cloned().collect();
        if installed
            .iter()
            .any(|item| !receipt.item_ids.contains(item))
        {
            return Err(INVALID.into());
        }
        self.current()?;
        // Repeat complete even after a lost ACK. Only a verified 200 for
        // this claim and this exact set permits any activation.
        if let Err(error) = self.api.complete(&id, &pending.claim_id, &installed).await {
            if error == client::LOST_CLAIM {
                self.work(move |s| s.discard(&id)).await?;
            }
            return Err(error);
        }
        let mut retry = false;
        for (item, payload) in accepted {
            let result = self
                .activate(id.clone(), item, payload, key.clone())
                .await?;
            retry |= result.status == "blocked";
            outcomes.push(result);
        }
        if !retry {
            self.work(move |s| s.discard(&id)).await?;
        }
        Ok(outcomes)
    }
}
