use super::{Input, Receipt, Sender, session};
use crate::store::{Claim, Store, granted, permitted};
use anyhow::{Context, Result, bail, ensure};
use rusqlite::{OptionalExtension, params};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{path::Path, sync::Arc};
use uuid::Uuid;

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct Brief {
    label: Option<String>,
    task: String,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
enum Action {
    Spawn,
    Status,
    Continue,
    Stop,
    Release,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct Agents {
    #[serde(skip_serializing)]
    pub(crate) workstream_id: String,
    action: Action,
    run_id: Option<String>,
    operation_id: Option<String>,
    parent_message_id: Option<String>,
    instruction: Option<String>,
    workers: Option<[Brief; 1]>,
    context: Option<String>,
    temporary: Option<bool>,
}

impl Sender {
    pub(super) fn authorize_worker(
        db: &rusqlite::Connection,
        config: &crate::Config,
        operation: &str,
    ) -> Result<()> {
        let Some((owner, workspace)) = db
            .query_row(
                "SELECT c.id,c.workspace FROM worker_turns w
            JOIN claims c ON w.owner=c.id WHERE w.operation=?",
                [operation],
                |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)),
            )
            .optional()?
        else {
            return Ok(());
        };
        granted(db, owner, "agents")?;
        ensure!(config.allows("agents"), "Worker permission revoked");
        config.workspace(Path::new(&workspace))?;
        Ok(())
    }

    pub(crate) async fn worker(self: &Arc<Self>, owner: &Claim, request: Agents) -> Result<Value> {
        let account = session()
            .map_err(|_| anyhow::anyhow!("ChatGPT sign-in required"))?
            .account_id;
        let spawn = matches!(request.action, Action::Spawn);
        let follow = matches!(request.action, Action::Continue);
        ensure!(
            spawn == request.run_id.is_none()
                && spawn == request.workers.is_some()
                && (spawn || request.temporary.is_none() && request.context.is_none())
                && request.temporary != Some(false)
                && (spawn
                    || matches!(request.action, Action::Status)
                    || follow == request.operation_id.is_some())
                && follow == request.parent_message_id.is_some()
                && follow == request.instruction.is_some(),
            "Invalid fields for this agents action"
        );
        let run = if spawn {
            request
                .operation_id
                .clone()
                .unwrap_or_else(|| Uuid::new_v4().to_string())
        } else {
            request.run_id.clone().unwrap()
        };
        if spawn || follow {
            let operation = request.operation_id.as_deref().unwrap_or(&run);
            if let Some((receipt, input)) =
                self.decide(&account, owner, &run, operation, &request)?
            {
                self.spawn(account.clone(), receipt, Some(input));
            }
            return self.worker_status(&account, owner, &run, Some(operation));
        }
        if matches!(request.action, Action::Release) {
            self.release_worker(&account, owner, &run)?;
        }
        let status = self.worker_status(&account, owner, &run, request.operation_id.as_deref())?;
        if matches!(request.action, Action::Stop) {
            let operation = status["operation"].as_str().context("Missing operation")?;
            let mut stopped = self
                .stop(&account, operation, Some(&owner.reference))
                .await
                .map_err(|_| anyhow::anyhow!("Stop unavailable"))?;
            stopped["run_id"] = json!(run);
            stopped["operation"] = json!(operation);
            return Ok(stopped);
        }
        Ok(status)
    }

    fn decide(
        &self,
        account: &str,
        owner: &Claim,
        run: &str,
        operation: &str,
        request: &Agents,
    ) -> Result<Option<(Receipt, Input)>> {
        let digest = Sha256::digest(serde_json::to_vec(request)?);
        let mut db = self.app.store.database();
        let tx = db.transaction()?;
        permitted(&tx, owner, "agents")?;
        let prior = tx
            .query_row(
                "SELECT account=?1 AND reference IS ?2 AND run IS ?3 AND digest=?4
            FROM chat_operations LEFT JOIN worker_turns USING(operation) LEFT JOIN claims ON id=owner
            WHERE operation=?5",
                params![account, owner.reference, run, digest.as_slice(), operation],
                |r| r.get::<_, bool>(0),
            )
            .optional()?;
        if let Some(same) = prior {
            ensure!(same, "Conflicting conversation operation");
            return Ok(None);
        }
        let parent = request.parent_message_id.as_deref().unwrap_or("");
        let (worker, input) = if let Some([brief]) = &request.workers {
            ensure!(
                !brief.task.trim().is_empty(),
                "A worker needs an assignment"
            );
            let name = format!("temporary-{}", Uuid::new_v4());
            let worker = Store::issue_in(&tx, &name, Some(&owner.workspace), None)?;
            let mut text = format!(
                "Your Core workspace is {}. You already hold workstream {}. Use workstream_id {} on Core calls. Read AGENTS.md if present. The caller releases this invocation.\n\n",
                owner.workspace.display(),
                name,
                worker.token
            );
            if let Some(context) = &request.context {
                text.push_str(context);
                text.push_str("\n\n");
            }
            text.push_str(&brief.task);
            (worker.id, Input::worker(operation.into(), None, None, text))
        } else {
            let (worker,raw,active,released)=tx.query_row(
                "SELECT worker,receipt,active,o.released FROM worker_turns w JOIN chat_operations o USING(operation)
                 JOIN claims c ON c.id=owner
                 WHERE account=? AND reference=? AND run=?
                 AND (parent='' OR json_extract(receipt,'$.state') NOT IN ('refused','notSent'))
                 ORDER BY w.rowid DESC LIMIT 1",
                params![account,owner.reference,run],|r|Ok((r.get::<_,i64>(0)?,r.get::<_,String>(1)?,r.get::<_,bool>(2)?,r.get::<_,bool>(3)?))
            ).optional()?.context("No such invocation for this caller")?;
            ensure!(!released, "Invocation released");
            ensure!(!parent.is_empty(), "Supply the observed final message ID");
            if let Some(winner) = tx
                .query_row(
                    "SELECT operation FROM worker_turns JOIN chat_operations USING(operation)
                     WHERE run=? AND parent=?
                     AND json_extract(receipt,'$.state') NOT IN ('refused','notSent')",
                    params![run, parent],
                    |r| r.get::<_, String>(0),
                )
                .optional()?
            {
                bail!("Stale parent. Accepted operation {winner}");
            }
            let prior: Receipt = serde_json::from_str(&raw)?;
            ensure!(
                !active
                    && prior.state == "terminalConfirmed"
                    && prior.outcome["finalMessage"] == parent
                    && self.live.lock().contains_key(&prior.operation),
                "No current live final message with that ID"
            );
            let chat = prior.chat.context("No confirmed conversation identity")?;
            (
                worker,
                Input::worker(
                    operation.into(),
                    Some(chat),
                    Some(parent.into()),
                    request.instruction.clone().unwrap(),
                ),
            )
        };
        ensure!(input.validate(), "Invalid operation UUID or message");
        let receipt = Self::insert(&tx, account, &input, &digest)
            .map_err(|_| anyhow::anyhow!("Could not reserve the operation"))?;
        tx.execute(
            "INSERT INTO worker_turns(operation,run,owner,worker,parent) VALUES (?,?,?,?,?)",
            params![operation, run, owner.id, worker, parent],
        )?;
        tx.commit()?;
        Ok(Some((receipt, input)))
    }

    fn worker_status(
        &self,
        account: &str,
        owner: &Claim,
        run: &str,
        operation: Option<&str>,
    ) -> Result<Value> {
        let ids = {
            let db = self.app.store.database();
            permitted(&db, owner, "agents")?;
            let mut query = db.prepare(
                "SELECT operation FROM worker_turns w JOIN chat_operations USING(operation)
                JOIN claims c ON c.id=owner
                WHERE account=? AND reference=? AND run=? ORDER BY w.rowid",
            )?;
            query
                .query_map(params![account, owner.reference, run], |r| {
                    r.get::<_, String>(0)
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?
        };
        let current = operation
            .or_else(|| ids.last().map(String::as_str))
            .context("No such invocation for this caller")?;
        ensure!(
            ids.iter().any(|id| id == current),
            "No such operation on this invocation"
        );
        let mut status = self
            .status(account, current, Some(&owner.reference))
            .map_err(|_| anyhow::anyhow!("Invocation unavailable"))?;
        status["run_id"] = json!(run);
        status["turns"] = json!(ids);
        status["result"] = Value::Null;
        status["delivery"] = status["state"].take();
        status["state"] = match status["delivery"].as_str() {
            Some("terminalConfirmed") if status["released"] == false => {
                if status["outcome"]["answer"] == true {
                    status["result"] = status["outcome"]["canonical"].clone();
                }
                json!("finished")
            }
            Some("prepared") => json!("scheduled"),
            Some("dispatching") => json!("sending"),
            Some("uncertain") if status["active"] == true => json!("recovering"),
            _ if status["active"] == true => json!("working"),
            _ => status["delivery"].clone(),
        };
        Ok(status)
    }

    fn release_worker(&self, account: &str, owner: &Claim, run: &str) -> Result<()> {
        let mut db = self.app.store.database();
        let tx = db.transaction()?;
        permitted(&tx, owner, "agents")?;
        let worker = tx
            .query_row(
                "SELECT worker FROM worker_turns JOIN chat_operations USING(operation)
            JOIN claims c ON c.id=owner
            WHERE run=? AND reference=? AND account=? LIMIT 1",
                params![run, owner.reference, account],
                |r| r.get::<_, i64>(0),
            )
            .optional()?
            .context("No such invocation for this caller")?;
        ensure!(!tx.prepare("SELECT 1 FROM chat_operations JOIN worker_turns USING(operation) WHERE run=? AND active=1")?.exists([run])?
            && !tx.prepare("SELECT 1 FROM commands WHERE owner=? AND status='running'")?.exists([worker])?, "Invocation still active");
        tx.execute("UPDATE claims SET released=1 WHERE id=?", [worker])?;
        let ids = {
            let mut update = tx.prepare(
                "UPDATE chat_operations SET released=1 WHERE operation IN
                (SELECT operation FROM worker_turns WHERE run=?) RETURNING operation",
            )?;
            update
                .query_map([run], |r| r.get::<_, String>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?
        };
        tx.commit()?;
        let mut live = self.live.lock();
        for id in ids {
            live.remove(&id);
        }
        self.changed.send_modify(|n| *n += 1);
        Ok(())
    }
}
