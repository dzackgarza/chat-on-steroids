use super::{
    Class, Failure, Filter, Input, Sender, authorized, delivery::STOP_EVIDENCE, session, transport,
};
use crate::chat::{
    evidence::{self, Turn},
    input::Power,
    queries::valid_uuid,
    replica,
};
use anyhow::Result;
use axum::{
    Json,
    extract::{Query, State},
};
use chrono::DateTime;
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{sync::Arc, time::Duration};
use tokio::time::{Instant, sleep};

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Kind {
    New,
    Say,
    Interrupt,
    Revive,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Say {
    operation: String,
    kind: Kind,
    chat: Option<String>,
    text: String,
    power: Option<Power>,
}

struct Last {
    status: Value,
    owner: Value,
}

impl Last {
    fn active(&self) -> bool {
        self.status["active"] == true
    }

    fn unresolved(&self) -> bool {
        matches!(
            self.status["state"].as_str(),
            Some("uncertain" | "unknownAnswer" | "recoveryEnded")
        )
    }
}

struct Fact {
    at: i64,
    provider: Value,
    answer: Value,
}

pub(super) async fn submit(
    State(sender): State<Arc<Sender>>,
    Json(command): Json<Say>,
) -> Result<Json<Value>, Failure> {
    let text = command.text.trim();
    if !valid_uuid(&command.operation)
        || text.is_empty()
        || (command.kind == Kind::New) != command.chat.is_none()
        || command.chat.as_deref().is_some_and(|id| !valid_uuid(id))
    {
        return Err(Failure::Invalid);
    }
    let account = session()?.account_id;
    authorized(&account)?;
    let digest = Sha256::digest(serde_json::to_vec(&command)?);
    let id = command.operation.as_str();
    let mut report = json!({"operation":id,"chat":command.chat,"stop":null,"recovery":null,
        "sent":false,"state":null,"reason":null});
    let known = Sender::known(&sender.app.store.database(), &account, id, &digest)?;
    if !known {
        let mut parent = None;
        if let Some(chat) = command.chat.as_deref() {
            parent = sender
                .clear(
                    &account,
                    id,
                    command.kind,
                    chat,
                    "owner command",
                    &mut report,
                )
                .await?;
            if parent.is_none() {
                return Ok(Json(report));
            }
        }
        let input = Input::ordinary(
            id.into(),
            command.chat.clone(),
            parent,
            text.into(),
            command.power,
        );
        if let Some(receipt) = sender.reserve(&account, &input, &digest)? {
            sender.spawn(account.clone(), receipt, Some(input));
        }
    }
    let status = sender.placed(&account, id).await?;
    report["chat"] = status["chat"].clone();
    report["state"] = status["state"].clone();
    report["reason"] = status["reason"].clone();
    report["sent"] = match status["state"].as_str() {
        _ if status["acceptedAt"].is_i64() => json!(true),
        Some("prepared" | "notSent" | "refused") => json!(false),
        _ => Value::Null,
    };
    if status["active"] != true {
        report["outcome"] = status["outcome"].clone();
    }
    Ok(Json(report))
}

pub(super) async fn state(
    State(sender): State<Arc<Sender>>,
    Query(filter): Query<Filter>,
) -> Result<Json<Value>, Failure> {
    let account = session()?.account_id;
    let chat = filter
        .chat
        .filter(|id| valid_uuid(id))
        .ok_or(Failure::Invalid)?;
    let last = sender.last(&account, &chat)?;
    let live = last.as_ref().and_then(|last| streamed(&last.status));
    let kept = sender.stored(&account, &chat)?;
    let active = last.as_ref().is_some_and(Last::active);
    let fact = match (live, kept) {
        (Some(live), Some(kept)) if active || live.at >= kept.at => Some(live),
        (live, kept) => kept.or(live),
    };
    let (mut provider, answer) = fact.map_or(
        (json!({"state":null}), json!({"available":false})),
        |fact| {
            let mut provider = fact.provider;
            provider["at"] =
                json!(DateTime::from_timestamp_millis(fact.at).map(|at| at.to_rfc3339()));
            (provider, fact.answer)
        },
    );
    if provider["state"].is_null() {
        provider["at"] = Value::Null;
    }
    let observation = last.as_ref().map(|Last { status, .. }| {
        json!({"operation":status["operation"],"state":status["state"],"active":status["active"],
            "reason":status["reason"],"interruption":status["interruption"],
            "position":status["position"],"resumes":status["requests"]["counts"]["resume"]})
    });
    Ok(Json(
        json!({"chat":chat,"chatgpt":provider,"observation":observation,"answer":answer,
        "owner":last.map(|last| last.owner)}),
    ))
}

fn streamed(status: &Value) -> Option<Fact> {
    let outcome = &status["outcome"];
    let state = if !outcome["error"].is_null() {
        "failed"
    } else if outcome["terminal"] != true {
        "running"
    } else if outcome["interrupted"] == true {
        "interrupted"
    } else {
        "finished"
    };
    let source = match outcome["source"].as_str()? {
        "stored" => "history",
        source => source,
    };
    Some(Fact {
        at: outcome["at"].as_i64().filter(|at| *at > 0)?,
        provider: json!({"state":state,"source":source}),
        answer: json!({"available":outcome["answer"],"message":outcome["finalMessage"],
            "partial":outcome["partial"]}),
    })
}

impl Sender {
    pub(super) fn turn(&self, account: &str, body: &Value) -> Result<Turn> {
        let mut turn = evidence::turn(body)?;
        if turn.state == "unanswered" {
            let stopped = self
                .app
                .store
                .database()
                .prepare(
                    "SELECT 1 FROM chat_operations JOIN chat_requests USING(account,operation)
                    WHERE account=? AND json_extract(receipt,'$.message')=? AND class='stop'
                    AND status=200",
                )?
                .exists([account, &turn.message])?;
            turn.state = if stopped { "interrupted" } else { "unfinished" };
        }
        Ok(turn)
    }

    fn stored(&self, account: &str, chat: &str) -> Result<Option<Fact>, Failure> {
        let Some((body, at)) = replica::stored(account, chat)? else {
            return Ok(None);
        };
        let turn = self.turn(account, &body).map_err(|_| Failure::Conflict)?;
        let interrupted = turn.state == "interrupted";
        let ended = turn.answer && (interrupted || turn.state == "finished");
        Ok(Some(Fact {
            at,
            provider: json!({"state":turn.state,"source":"history"}),
            answer: json!({"available":turn.state == "finished",
                "message":ended.then_some(turn.message),"partial":ended && interrupted}),
        }))
    }

    fn last(&self, account: &str, chat: &str) -> Result<Option<Last>, Failure> {
        let row = self
            .app
            .store
            .database()
            .query_row(
                "SELECT operation,c.reference,CASE WHEN o.released=0 AND c.id IS NOT NULL THEN
                    json_object('run',run,'name',c.name,'reference',c.reference) ELSE 'null' END
                FROM chat_operations o LEFT JOIN worker_turns USING(operation)
                LEFT JOIN claims c ON c.id=owner
                WHERE account=? AND json_extract(receipt,'$.chat')=? ORDER BY o.rowid DESC LIMIT 1",
                params![account, chat],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, Option<String>>(1)?,
                        r.get::<_, String>(2)?,
                    ))
                },
            )
            .optional()?;
        let Some((operation, owner, fact)) = row else {
            return Ok(None);
        };
        Ok(Some(Last {
            status: self.status(account, &operation, owner.as_deref())?,
            owner: serde_json::from_str(&fact)?,
        }))
    }

    pub(super) async fn clear(
        self: &Arc<Self>,
        account: &str,
        operation: &str,
        kind: Kind,
        chat: &str,
        trigger: &str,
        report: &mut Value,
    ) -> Result<Option<String>, Failure> {
        let last = self.last(account, chat)?;
        if let Some(last) = &last {
            if !last.owner.is_null() {
                report["reason"] = json!("An execution owns this chat");
                return Ok(None);
            }
            if last.status["temporary"] == true {
                report["reason"] = json!("This is a temporary chat");
                return Ok(None);
            }
        }
        let mut turn = None;
        if kind == Kind::Interrupt {
            let (stop, seen) = self.halt(account, operation, chat, last.as_ref()).await?;
            let ended = matches!(stop["state"].as_str(), Some("stopped" | "alreadyEnded"));
            report["stop"] = stop;
            if !ended {
                report["reason"] = json!("The end of the turn is not established");
                return Ok(None);
            }
            turn = seen;
        }
        if matches!(kind, Kind::Interrupt | Kind::Revive) {
            report["recovery"] = self.recovered(account, chat).await?;
        }
        if let Some(last) = self.last(account, chat)? {
            report["state"] = last.status["state"].clone();
            if last.active() || last.unresolved() {
                report["reason"] = json!("The result of the last send is not established");
                return Ok(None);
            }
        }
        let turn = match turn {
            Some(turn) => Ok(turn),
            None => self.standing(account, operation, chat, trigger).await,
        };
        match turn {
            Ok(turn) if turn.state != "unfinished" => Ok(Some(turn.message)),
            Ok(_) => {
                report["reason"] = json!("The end of the turn is not established");
                Ok(None)
            }
            Err(error) => {
                report["reason"] = json!(error.to_string());
                Ok(None)
            }
        }
    }

    pub(super) async fn standing(
        &self,
        account: &str,
        operation: &str,
        chat: &str,
        trigger: &str,
    ) -> Result<Turn> {
        let source = || replica::Source::Operation(operation);
        let body = self
            .fetch_history(
                account,
                source(),
                trigger,
                &format!("conversation/{chat}"),
                Class::Detail,
            )
            .await?;
        let turn = self.turn(account, &body)?;
        let mut db = replica::writer(account)
            .map_err(|_| anyhow::anyhow!("Cannot open the account database"))?;
        replica::store(&mut db, chat, body, source())?;
        let _ = self
            .notifications
            .send((account.to_owned(), json!({"kind":"chat","id":chat})));
        Ok(turn)
    }

    async fn halt(
        &self,
        account: &str,
        operation: &str,
        chat: &str,
        last: Option<&Last>,
    ) -> Result<(Value, Option<Turn>), Failure> {
        if let Some(last) = last.filter(|last| last.active()) {
            let id = last.status["operation"].as_str().ok_or(Failure::Conflict)?;
            return Ok((self.stop(account, id, None).await?, None));
        }
        let fact = |state: &str| json!({"stopped":state == "stopped","state":state});
        let trigger = "owner command";
        let turn = match self.standing(account, operation, chat, trigger).await {
            Ok(turn) => turn,
            Err(error) => {
                let mut stop = fact("unavailable");
                stop["reason"] = json!(error.to_string());
                return Ok((stop, None));
            }
        };
        if turn.state != "unfinished" {
            return Ok((fact("alreadyEnded"), Some(turn)));
        }
        let target = last
            .and_then(|last| last.status["operation"].as_str())
            .unwrap_or(operation);
        let Ok((login, attempt, _)) = self
            .history_permit(account, target, trigger, Class::Stop)
            .await
        else {
            return Ok((fact("unavailable"), None));
        };
        let response = transport::post(
            &self.client,
            &login,
            Class::Stop,
            None,
            None,
            &json!({"conversation_id":chat,"exclude_async_types":[]}),
        )
        .await;
        self.received(attempt, &response)
            .map_err(|_| Failure::Database)?;
        if !response.is_ok_and(|response| response.status() == 200) {
            return Ok((fact("unconfirmed"), None));
        }
        let deadline = Instant::now() + STOP_EVIDENCE;
        while Instant::now() < deadline {
            let Ok(turn) = self.standing(account, operation, chat, trigger).await else {
                break;
            };
            match turn.state {
                "unfinished" => sleep(Duration::from_secs(1)).await,
                "interrupted" => return Ok((fact("stopped"), Some(turn))),
                _ => return Ok((fact("alreadyEnded"), Some(turn))),
            }
        }
        Ok((fact("unconfirmed"), None))
    }

    pub(super) fn reconcile(self: &Arc<Self>, account: &str, id: &str) -> Result<(), Failure> {
        let receipt = self
            .app
            .store
            .database()
            .query_row(
                "UPDATE chat_operations SET active=1 WHERE operation=? AND active=0
                RETURNING receipt",
                [id],
                |r| r.get::<_, String>(0),
            )
            .optional()?;
        if let Some(receipt) = receipt {
            self.spawn(account.into(), serde_json::from_str(&receipt)?, None);
        }
        Ok(())
    }

    async fn recovered(self: &Arc<Self>, account: &str, chat: &str) -> Result<Value, Failure> {
        let Some(last) = self.last(account, chat)? else {
            return Ok(Value::Null);
        };
        let id = last.status["operation"].as_str().ok_or(Failure::Conflict)?;
        if !last.active() && last.unresolved() {
            self.reconcile(account, id)?;
        }
        let status = self.settled(account, id, None, STOP_EVIDENCE).await?;
        Ok(
            json!({"operation":id,"state":status["state"],"active":status["active"],
            "reason":status["reason"]}),
        )
    }

    async fn placed(&self, account: &str, id: &str) -> Result<Value, Failure> {
        let mut changes = self.changed.subscribe();
        loop {
            changes.borrow_and_update();
            let status = self.status(account, id, None)?;
            if status["active"] != true
                || status["chat"].is_string()
                    && !matches!(status["state"].as_str(), Some("prepared" | "dispatching"))
            {
                return Ok(status);
            }
            tokio::select! {
                _ = self.app.shutdown.cancelled() => return Ok(status),
                _ = changes.changed() => (),
            }
        }
    }
}
