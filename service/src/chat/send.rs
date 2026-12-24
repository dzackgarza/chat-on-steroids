mod attachment;
mod command;
mod delivery;
mod failure;
mod feed;
mod hydrate;
mod mutation;
mod organize;
pub(crate) mod schedule;
mod sync;
mod temporary;
mod transport;
mod upload;
mod upstream;
mod worker;
use failure::{Unprepared, Unsent};
pub(crate) use worker::Agents;

use super::{
    Failure, Reply, Session,
    budget::{self, Class},
    evidence::{Mode, Stream},
    input::{Choice, Input},
    session,
};
use crate::{
    App,
    recording::{Event, Evidence},
};
use anyhow::Result;
use axum::{
    Json, Router,
    extract::{Query, State},
    http::StatusCode,
    routing::{get, post},
};
use chrono::{DateTime, Utc};
use parking_lot::Mutex;
use reqwest::{Client, header::HeaderMap};
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    sync::Arc,
    time::{Duration, SystemTime},
};
use tokio::sync::watch;
use tokio_util::{sync::CancellationToken, task::TaskTracker};

fn now() -> i64 {
    DateTime::<Utc>::from(SystemTime::now()).timestamp_millis()
}

fn iso(at: i64) -> Option<String> {
    Some(DateTime::from_timestamp_millis(at)?.to_rfc3339())
}

fn authorized(account: &str) -> Result<Session, Failure> {
    let current = session()?;
    if current.account_id != account {
        return Err(Failure::Account);
    }
    if DateTime::parse_from_rfc3339(&current.expires)
        .map_err(|_| Failure::InvalidSession)?
        .timestamp_millis()
        <= now()
    {
        return Err(Failure::InvalidSession);
    }
    Ok(current)
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Receipt {
    operation: String,
    message: String,
    mode: Mode,
    parent: Option<String>,
    chat: Option<String>,
    sent: Option<String>,
    temporary: bool,
    model: String,
    state: String,
    started_at: i64,
    updated_at: i64,
    reason: Option<String>,
    accepted_at: Option<i64>,
    outcome: Value,
    #[serde(default)]
    position: usize,
    interruption: Option<Interruption>,
    #[serde(default)]
    failure: Option<Unsent>,
}

#[derive(Clone, Serialize, Deserialize)]
struct Interruption {
    kind: String,
    detail: String,
    status: Option<u16>,
    offset: usize,
    at: i64,
}

impl Receipt {
    fn interrupt(&mut self, kind: &str, detail: String, status: Option<u16>, offset: usize) {
        self.interruption = Some(Interruption {
            kind: kind.into(),
            detail,
            status,
            offset,
            at: now(),
        });
    }

    fn durable(&self) -> Result<String, serde_json::Error> {
        let mut record = serde_json::to_value(self)?;
        if self.temporary {
            record["sent"] = Value::Null;
            let outcome = &self.outcome;
            record["outcome"] = json!({"finalMessage":outcome["finalMessage"],"native":outcome["native"],"request":outcome["request"],
                "turn":outcome["turn"],"terminal":outcome["terminal"],"upstreamTerminal":outcome["upstreamTerminal"],
                "at":outcome["at"]});
        }
        serde_json::to_string(&record)
    }
}

struct Live {
    headers: Option<HeaderMap>,
    conduit: Option<String>,
    outcome: Value,
    stopping: bool,
    sent: Option<String>,
    choice: Option<Choice>,
    left: CancellationToken,
}

pub(crate) struct Sender {
    app: Arc<App>,
    client: Client,
    live: Mutex<HashMap<String, Live>>,
    changed: watch::Sender<u64>,
    notifications: tokio::sync::broadcast::Sender<(String, Value)>,
    synchronizing: Mutex<HashMap<(String, String), String>>,
    mutating: Mutex<HashSet<(String, String)>>,
    synchronization: tokio::sync::Mutex<()>,
    list_gate: tokio::sync::Mutex<()>,
    detail_gate: tokio::sync::Mutex<()>,
    timer: tokio::sync::Mutex<schedule::Timer>,
    reads: Mutex<HashMap<(String, String), attachment::Read>>,
    tasks: TaskTracker,
}

pub(super) fn router(sender: Arc<Sender>) -> Router {
    Router::new()
        .route("/api/account", get(upstream::account))
        .route("/api/chat", get(hydrate::open))
        .route("/api/send", post(submit))
        .route(
            "/api/upload",
            post(upload::attach).layer(axum::extract::DefaultBodyLimit::max(upload::LIMIT)),
        )
        .route(
            "/api/attachment",
            get(attachment::open).post(attachment::store),
        )
        .route("/api/sync", post(sync::submit))
        .route("/api/activity", post(sync::activity))
        .route("/api/recent", post(sync::recent))
        .route("/api/say", post(command::submit))
        .route("/api/state", get(command::state))
        .route("/api/organize", post(organize::apply))
        .route("/api/project/settings", get(upstream::project))
        .route("/api/sends", get(list))
        .route("/api/outcome", get(outcome))
        .route("/api/operation", post(control))
        .route("/api/events", get(events))
        .with_state(sender)
}

#[derive(Deserialize)]
struct Target {
    id: String,
}
#[derive(Deserialize)]
struct Filter {
    chat: Option<String>,
}
#[derive(Deserialize)]
#[serde(untagged)]
enum Control {
    Send(Command),
    Change(mutation::Mutation),
}
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
enum Command {
    Stop {
        operation: String,
    },
    Release {
        operation: String,
    },
    Leave {
        id: Option<String>,
        operation: Option<String>,
    },
}

async fn submit(
    State(sender): State<Arc<Sender>>,
    Json(mut input): Json<Input>,
) -> Result<(StatusCode, Json<Value>), Failure> {
    if !input.validate() {
        return Err(Failure::Invalid);
    }
    let account = session()?.account_id;
    if let Some(chat) = &input.conversation_id {
        input.kept = sender.choice(&account, chat)?;
    }
    let id = input.operation.clone();
    let digest = Sha256::digest(serde_json::to_vec(&input)?);
    if !Sender::known(&sender.app.store.database(), &account, &id, &digest)? {
        upstream::resolve(&account, &mut input)?;
    }
    let created = sender.reserve(&account, &input, &digest)?;
    if let Some(receipt) = created {
        sender.spawn(account.clone(), receipt, Some(input));
    }
    Ok((
        StatusCode::ACCEPTED,
        Json(sender.status(&account, &id, None)?),
    ))
}

async fn list(
    State(sender): State<Arc<Sender>>,
    Query(filter): Query<Filter>,
) -> Result<Json<Value>, Failure> {
    let account = session()?.account_id;
    let ids = {
        let db = sender.app.store.database();
        let mut statement = db.prepare(
            "SELECT operation FROM chat_operations WHERE account=? AND released=0
            AND NOT EXISTS(SELECT 1 FROM worker_turns w WHERE w.operation=chat_operations.operation)
            AND (?2 IS NULL OR json_extract(receipt,'$.chat')=?2) ORDER BY rowid DESC",
        )?;
        statement
            .query_map(params![account, filter.chat], |row| row.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?
    };
    let items = ids
        .iter()
        .map(|id| sender.status(&account, id, None).map(item))
        .collect::<Result<Vec<_>, _>>()?;
    Ok(Json(json!({"items":items})))
}

fn item(mut status: Value) -> Value {
    status["kind"] = status["mode"].clone();
    status["text"] = json!(status["outcome"]["text"].as_str().unwrap_or_default());
    status["sent"] = json!(status["sent"].as_str().unwrap_or_default());
    status["at"] = json!(status["startedAt"].as_i64().and_then(iso));
    status
}

async fn outcome(
    State(sender): State<Arc<Sender>>,
    Query(target): Query<Target>,
) -> Result<Json<Value>, Failure> {
    Ok(Json(sender.status(
        &session()?.account_id,
        &target.id,
        None,
    )?))
}

async fn control(
    State(sender): State<Arc<Sender>>,
    Json(action): Json<Control>,
) -> Result<Json<Value>, Failure> {
    let account = session()?.account_id;
    let result = match action {
        Control::Send(Command::Release { operation }) => sender.release(&account, &operation)?,
        Control::Send(Command::Stop { operation }) => {
            let mut result = sender.stop(&account, &operation, None).await?;
            result["reason"] = match result["state"].as_str() {
                Some("unavailable") => {
                    json!("This send has no running stream that the service can stop.")
                }
                Some("alreadyEnded") => json!("The reply ended before the stop."),
                Some("unconfirmed") => json!("ChatGPT did not confirm the stop."),
                _ => Value::Null,
            };
            result
        }
        Control::Send(Command::Leave { id, operation }) => {
            sender.leave(&account, id.as_deref(), operation.as_deref())?
        }
        Control::Change(change) => {
            let result = sender.mutate(&account, change).await?;
            if result["state"] == "confirmed" {
                sender.notify(&account, json!({"kind":"list"}));
            }
            result
        }
    };
    Ok(Json(result))
}

async fn events(
    State(sender): State<Arc<Sender>>,
    Query(target): Query<HashMap<String, String>>,
) -> Result<axum::response::Response, Failure> {
    use axum::response::{IntoResponse, Sse, sse::Event};
    let account = session()?.account_id;
    let Some(id) = target.get("id") else {
        return sync::events(sender, account);
    };
    let mut changes = sender.changed.subscribe();
    let mut snapshot = sender.status(&account, id, None)?;
    let id = id.clone();
    let stream = async_stream::stream! {
        loop {
            yield Ok::<_,std::convert::Infallible>(Event::default().data(snapshot.to_string()));
            tokio::select!{
                _=sender.app.shutdown.cancelled()=>break,
                changed=changes.changed()=>if changed.is_err(){break}
            }
            if !session().is_ok_and(|s|s.account_id==account){break;}
            let Ok(next)=sender.status(&account,&id,None) else {break};
            if next==snapshot{continue;}
            snapshot=next;
        }
    };
    Ok(Sse::new(stream).into_response())
}

impl Sender {
    pub(super) fn attach(self: &Arc<Self>) -> Result<()> {
        self.app
            .sender
            .set(Arc::downgrade(self))
            .map_err(|_| anyhow::anyhow!("Chat sender already running"))?;
        let owner = self.clone();
        self.tasks.spawn(async move {
            tokio::select! {
                _ = owner.app.shutdown.cancelled() => (),
                _ = owner.check_lists() => (),
            }
        });
        self.resume_runs()?;
        self.tasks.spawn(self.clone().drive());
        let owner = self.clone();
        self.tasks.spawn(async move {
            tokio::select! {
                _ = owner.app.shutdown.cancelled() => (),
                changed = owner.tasks_changed() => if let Err(error) = changed {
                    owner.app.log(&format!("Scheduled work unavailable: {error:#}"));
                },
            }
        });
        Ok(())
    }

    pub(super) fn open(app: Arc<App>) -> Result<Arc<Self>> {
        let sender = Arc::new(Self {
            app,
            client: Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .connect_timeout(Duration::from_secs(60))
                .build()?,
            live: Mutex::new(HashMap::new()),
            changed: watch::channel(0).0,
            notifications: tokio::sync::broadcast::channel(128).0,
            synchronizing: Mutex::new(HashMap::new()),
            mutating: Mutex::new(HashSet::new()),
            synchronization: tokio::sync::Mutex::new(()),
            list_gate: tokio::sync::Mutex::new(()),
            detail_gate: tokio::sync::Mutex::new(()),
            timer: Default::default(),
            reads: Mutex::new(HashMap::new()),
            tasks: TaskTracker::new(),
        });
        let recover = {
            let db = sender.app.store.database();
            budget::init(&db)?;
            failure::init(&db)?;
            db.execute_batch("CREATE TABLE IF NOT EXISTS chat_operations(
                operation TEXT PRIMARY KEY,account TEXT NOT NULL,digest BLOB NOT NULL,
                receipt TEXT NOT NULL,active INTEGER NOT NULL,released INTEGER NOT NULL DEFAULT 0);
              CREATE INDEX IF NOT EXISTS chat_owner ON chat_operations(account,active);
              CREATE TABLE IF NOT EXISTS chat_resume(operation TEXT PRIMARY KEY,stream TEXT NOT NULL);
              UPDATE claims SET released=1 WHERE released=0 AND id IN (SELECT worker FROM worker_turns);
              UPDATE chat_operations SET active=0,receipt=json_set(receipt,'$.state','notSent','$.reason','Service stopped before dispatch',
                '$.failure',json_object('stage','preparation','cause','unknown'))
                WHERE active=1 AND json_extract(receipt,'$.state')='prepared';
              UPDATE chat_operations SET active=0,receipt=json_set(receipt,'$.state','unavailable','$.reason','Temporary content unavailable after exit')
                WHERE released=0 AND json_extract(receipt,'$.temporary')=1
                AND json_extract(receipt,'$.state') NOT IN ('refused','notSent');")?;
            let mut rows =
                db.prepare("SELECT account,receipt FROM chat_operations WHERE active=1")?;
            rows.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
                .collect::<rusqlite::Result<Vec<_>>>()?
        };
        for (account, receipt) in recover {
            sender.spawn(account, serde_json::from_str(&receipt)?, None);
        }
        Ok(sender)
    }

    pub(super) async fn drain(&self) {
        self.tasks.close();
        self.tasks.wait().await;
    }

    fn known(
        db: &rusqlite::Connection,
        account: &str,
        id: &str,
        digest: &[u8],
    ) -> Result<bool, Failure> {
        let prior = db
            .query_row(
                "SELECT account,digest FROM chat_operations WHERE operation=?",
                [id],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, Vec<u8>>(1)?)),
            )
            .optional()?;
        match prior {
            None => Ok(false),
            Some((owner, hash)) if owner == account && hash == digest => Ok(true),
            Some(_) => Err(Failure::Operation),
        }
    }

    fn reserve(
        &self,
        account: &str,
        input: &Input,
        digest: &[u8],
    ) -> Result<Option<Receipt>, Failure> {
        let mut db = self.app.store.database();
        let tx = db.transaction()?;
        if Self::known(&tx, account, &input.operation, digest)? {
            return Ok(None);
        }
        if let Some(chat) = input.conversation_id.as_deref()
            && Self::occupied(&tx, account, chat, input.temporary())?
        {
            return Err(Failure::Busy);
        }
        let receipt = Self::insert(&tx, account, input, digest)?;
        tx.commit()?;
        Ok(Some(receipt))
    }

    fn occupied(
        db: &rusqlite::Connection,
        account: &str,
        chat: &str,
        temporary: bool,
    ) -> rusqlite::Result<bool> {
        db.prepare("SELECT 1 FROM chat_operations WHERE account=? AND json_extract(receipt,'$.chat')=? AND
            (active=1 OR json_extract(receipt,'$.temporary')!=?3 OR json_extract(receipt,'$.state') IN ('uncertain','unknownAnswer','recoveryEnded'))")?
            .exists(params![account, chat, temporary])
    }

    fn insert(
        tx: &rusqlite::Transaction<'_>,
        account: &str,
        input: &Input,
        digest: &[u8],
    ) -> Result<Receipt, Failure> {
        let id = &input.operation;
        let started_at = now();
        let receipt = Receipt {
            operation: id.clone(),
            message: input.message(),
            mode: input.mode(),
            chat: input.conversation_id.clone(),
            parent: input.parent_id.clone(),
            sent: input.text.clone(),
            model: input.model().into(),
            temporary: input.temporary(),
            state: "prepared".into(),
            reason: None,
            started_at,
            updated_at: started_at,
            accepted_at: None,
            outcome: Value::Null,
            position: 0,
            interruption: None,
            failure: None,
        };
        tx.execute("INSERT INTO chat_operations(operation,account,digest,receipt,active) VALUES(?,?,?,?,1)",
            params![id,account,digest,receipt.durable()?])?;
        Ok(receipt)
    }

    fn status(&self, account: &str, id: &str, owner: Option<&str>) -> Reply {
        let db = self.app.store.database();
        let (raw,active,released)=db.query_row("SELECT receipt,active,o.released FROM chat_operations o LEFT JOIN worker_turns USING(operation)
            LEFT JOIN claims c ON c.id=owner WHERE account=? AND operation=? AND reference IS ?",params![account,id,owner],
            |r|Ok((r.get::<_,String>(0)?,r.get::<_,bool>(1)?,r.get::<_,bool>(2)?))).optional()?.ok_or(Failure::Missing)?;
        let mut value: Value = serde_json::from_str(&raw)?;
        value["active"] = Value::Bool(active);
        value["released"] = Value::Bool(released);
        value["requests"] = budget::report(&db, account, id).map_err(|_| Failure::Database)?;
        if let Some(chat) = value["chat"].as_str() {
            value["recovery"] =
                failure::recovery(&db, account, chat).map_err(|_| Failure::Database)?;
        }
        if !released && let Some(live) = self.live.lock().get(id) {
            value["outcome"] = live.outcome.clone();
            value["sent"] = json!(live.sent);
        }
        Ok(value)
    }

    fn release(&self, account: &str, id: &str) -> Reply {
        let db = self.app.store.database();
        if db.execute(
            "UPDATE chat_operations SET released=1 WHERE account=? AND operation=? AND active=0
             AND NOT EXISTS(SELECT 1 FROM worker_turns WHERE operation=chat_operations.operation)",
            params![account, id],
        )? == 0
        {
            return Err(Failure::Busy);
        }
        self.live.lock().remove(id);
        self.changed.send_modify(|n| *n += 1);
        Ok(json!({"released":true,"operation":id}))
    }

    fn save(
        &self,
        receipt: &mut Receipt,
        state: &str,
        reason: Option<&str>,
        active: bool,
    ) -> Result<()> {
        self.save_with(receipt, state, reason, active, |_| Ok(()))
    }

    fn save_with(
        &self,
        receipt: &mut Receipt,
        state: &str,
        reason: Option<&str>,
        active: bool,
        evidence: impl FnOnce(&rusqlite::Transaction<'_>) -> Result<()>,
    ) -> Result<()> {
        receipt.state = state.into();
        receipt.reason = reason.map(str::to_owned);
        receipt.updated_at = now();
        let mut store = self.app.store.database();
        let db = store.transaction()?;
        evidence(&db)?;
        db.execute(
            "UPDATE chat_operations SET receipt=?,active=? WHERE operation=? AND released=0",
            params![receipt.durable()?, active, receipt.operation],
        )?;
        if !active {
            db.execute(
                "DELETE FROM chat_resume WHERE operation=?",
                [&receipt.operation],
            )?;
        }
        db.commit()?;
        let mut live = self.live.lock();
        if let Some(item) = live.get_mut(&receipt.operation) {
            item.outcome = receipt.outcome.clone();
            if !active {
                item.headers = None;
            }
        }
        if !active && !receipt.temporary {
            live.remove(&receipt.operation);
        }
        self.changed.send_modify(|n| *n += 1);
        Ok(())
    }

    fn record_messages(&self, receipt: &Receipt, stream: &mut Stream) {
        if receipt.temporary || receipt.chat.is_none() {
            return;
        }
        for message in stream.messages() {
            self.app.record(Event {
                occurred_us: message.created_us,
                request_id: message.request,
                operation_id: Some(receipt.operation.clone()),
                status: if message.complete {
                    "finished"
                } else {
                    "partial"
                },
                conversation_id: receipt.chat.clone(),
                turn_id: message.turn,
                message_id: Some(message.id),
                revision: Some(message.revision),
                complete: message.complete,
                args: json!({}),
                result: message.content,
                ..Event::new(
                    "conversation",
                    if message.user {
                        "user_message"
                    } else {
                        "assistant_message"
                    },
                )
            });
        }
    }

    fn record_send(
        &self,
        account: &str,
        receipt: &Receipt,
        stream: Stream,
        state: &'static str,
        text: Option<String>,
    ) {
        if receipt.temporary {
            return;
        }
        let word = |value: &Value| value.as_str().map(str::to_owned);
        let mut outcome = receipt.outcome.clone();
        let reply =
            json!({"request":outcome["request"],"message":outcome["reply"],"turn":outcome["turn"]});
        let evidence = outcome["tools"]
            .as_array()
            .into_iter()
            .flatten()
            .chain([&reply])
            .filter_map(|item| {
                Some(Evidence {
                    request_id: word(&item["request"])?,
                    message_id: word(&item["message"])?,
                    turn_id: word(&item["turn"]),
                })
            })
            .filter(|_| receipt.chat.is_some())
            .collect();
        if let Some(fields) = outcome.as_object_mut() {
            for name in ["canonical", "text", "progress"] {
                fields.remove(name);
            }
        }
        self.app.record(Event {
            occurred_us: receipt.started_at as u64 * 1000,
            request_id: word(&outcome["request"]),
            operation_id: Some(receipt.operation.clone()),
            status: state,
            duration_ms: (receipt.updated_at - receipt.started_at).max(0) as u64,
            conversation_id: receipt.chat.clone(),
            turn_id: word(&outcome["turn"]),
            title: stream.title,
            title_revision: stream.title_revision,
            evidence,
            args: json!({"message":receipt.message,"parent":receipt.parent,"text":text}),
            result: json!({"account":account,"chat":receipt.chat,"outcome":outcome}),
            ..Event::new("conversation", "send")
        });
    }

    fn notify(&self, account: &str, event: Value) {
        let _ = self.notifications.send((account.to_owned(), event));
    }

    fn spawn(self: &Arc<Self>, account: String, mut receipt: Receipt, input: Option<Input>) {
        let left = CancellationToken::new();
        self.live.lock().insert(
            receipt.operation.clone(),
            Live {
                headers: None,
                conduit: None,
                outcome: receipt.outcome.clone(),
                stopping: false,
                sent: receipt.sent.clone(),
                choice: input.as_ref().and_then(Input::choice),
                left: left.clone(),
            },
        );
        let sender = self.clone();
        self.tasks.spawn(async move {
            let mut stream = Stream::new(&receipt.message, receipt.chat.as_deref());
            stream.parent = receipt.parent.clone();
            stream.mode = receipt.mode;
            stream.stored_later = !receipt.temporary;
            stream.copied = receipt.chat.is_none() && receipt.parent.is_some();
            stream.response_id = receipt.outcome["reply"].as_str().map(str::to_owned);
            let deliver = async {
                match input.as_ref() {
                    Some(input) => {
                        sender
                            .deliver(&account, &mut receipt, &mut stream, input)
                            .await
                    }
                    None => sender.reopen(&account, &mut receipt, &mut stream).await,
                }
            };
            let result = tokio::select! {
                _ = sender.app.shutdown.cancelled() => return,
                _ = left.cancelled() => {
                    sender.live.lock().remove(&receipt.operation);
                    return;
                }
                result = deliver => result,
            };
            let (state, reason) = match result {
                Ok(end) => end,
                Err(error) if receipt.state == "prepared" => {
                    receipt.failure = Some(error.downcast_ref::<Unprepared>().map_or(
                        Unsent::Preparation(failure::Preparation::Unknown),
                        |unprepared| unprepared.failure,
                    ));
                    receipt.interrupt("preparation", error.to_string(), None, 0);
                    ("notSent", Some("Preparation failed"))
                }
                Err(_) => ("unknownAnswer", Some("Delivery could not be confirmed")),
            };
            if sender.save(&mut receipt, state, reason, false).is_err() {
                sender.app.log("Could not persist conversation outcome");
                return;
            }
            sender.record_messages(&receipt, &mut stream);
            let text = input.and_then(|v| v.text);
            sender.record_send(&account, &receipt, stream, state, text);
        });
    }
}
