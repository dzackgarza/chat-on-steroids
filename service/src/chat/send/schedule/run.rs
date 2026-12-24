use super::{
    drive::{self, Drive},
    task::{self, DAY, Driven, MINUTE, Position, Target, Task},
};
use crate::{
    chat::{
        budget::Class,
        evidence::too_large,
        input::Input,
        send::{Sender, authorized, command::Kind, failure, now, session},
    },
    config::Config,
    isolation,
    store::{Claim, Store},
};
use anyhow::{Context, Result, bail, ensure};
use rusqlite::{Connection, OptionalExtension, Row, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{path::Path, sync::Arc, time::Duration};
use uuid::Uuid;

const TOO_LONG: &str = "conversation_length_exceeds_limit";
pub(super) const KEPT: i64 = 100;
const GLANCE: i64 = 10_000;
const EXCERPT: usize = 500;
const CONTINUE: &str =
    "Continue the task that this conversation already has, from the last step that you completed.";

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Status {
    Scheduled,
    Waiting,
    Sending,
    Unresolved,
    Sent,
    Working,
    Finished,
    NotSent,
    Missed,
    Skipped,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Recovery {
    pub conversation: String,
    pub parent: String,
    pub message: String,
    pub at: i64,
    pub count: i64,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct HandOver {
    pub from: String,
    pub to: Option<String>,
    pub code: Option<String>,
    pub at: i64,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Run {
    pub id: String,
    pub task: String,
    pub revision: String,
    pub title: String,
    pub target: Target,
    pub temporary: bool,
    pub immediate: bool,
    pub scheduled_at: i64,
    pub window_ends_at: i64,
    pub created_at: i64,
    pub power: Position,
    pub model: Option<String>,
    pub text_digest: Option<String>,
    pub text_length: Option<usize>,
    pub status: Status,
    pub reason: Option<String>,
    pub reason_facts: Value,
    pub workstream: Option<String>,
    pub floor: i64,
    pub account: Option<String>,
    pub conversation: Option<String>,
    pub message_id: Option<String>,
    pub turn_message_ids: Option<Value>,
    pub operations: Vec<String>,
    pub sent_at: Option<i64>,
    pub finished_at: Option<i64>,
    pub turn_result: Option<String>,
    pub turn_result_code: Option<String>,
    pub ended_by: Option<String>,
    pub observation_lost: bool,
    pub last_stream_status: Option<Value>,
    pub final_answer_excerpt: Option<String>,
    pub recovery: Option<Recovery>,
    pub bootstrap: Option<String>,
    pub hand_over: Option<HandOver>,
    pub retry_at: Option<i64>,
    pub drive: Option<Drive>,
}

#[derive(Clone)]
pub(super) struct Record {
    pub run: Run,
    pub live: bool,
    pub operation: Option<String>,
    reference: Option<String>,
    pub calls: i64,
    first_call: Option<i64>,
    last_call: Option<i64>,
    stop: Option<String>,
    renewal: bool,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Block {
    Done,
    Stopped,
    Changed,
    Closed,
    Paused,
}

enum Next {
    Again,
    Wait(i64),
    End(Status),
}

const COLUMNS: &str = "SELECT data,live,operation,reference,calls,first_call,last_call,stop,renewal
    FROM schedule_runs";

fn decoded(row: &Row<'_>) -> Result<Record> {
    Ok(Record {
        run: serde_json::from_str(&row.get::<_, String>(0)?)?,
        live: row.get(1)?,
        operation: row.get(2)?,
        reference: row.get(3)?,
        calls: row.get(4)?,
        first_call: row.get(5)?,
        last_call: row.get(6)?,
        stop: row.get(7)?,
        renewal: row.get(8)?,
    })
}

pub(super) fn find(db: &Connection, id: &str) -> Result<Option<Record>> {
    db.prepare(&format!("{COLUMNS} WHERE id=?"))?
        .query_and_then([id], decoded)?
        .next()
        .transpose()
}

pub(super) fn list(db: &Connection, task: Option<&str>, limit: i64) -> Result<Vec<Record>> {
    db.prepare(&format!(
        "{COLUMNS} WHERE ?1 IS NULL OR task=?1 ORDER BY scheduled DESC,rowid DESC LIMIT ?2"
    ))?
    .query_and_then(params![task, limit], decoded)?
    .collect()
}

pub(super) fn since(db: &Connection, at: i64) -> Result<Vec<Run>> {
    db.prepare(
        "SELECT data FROM schedule_runs WHERE scheduled>=? ORDER BY scheduled DESC,rowid DESC",
    )?
    .query_and_then([at], |row| {
        Ok(serde_json::from_str(&row.get::<_, String>(0)?)?)
    })?
    .collect()
}

pub(super) fn events(db: &Connection, id: &str) -> Result<Vec<Value>> {
    db.prepare("SELECT json_set(data,'$.at',at) FROM schedule_events WHERE run=? ORDER BY rowid")?
        .query_and_then([id], |row| {
            Ok(serde_json::from_str(&row.get::<_, String>(0)?)?)
        })?
        .collect()
}

pub(super) fn event(db: &Connection, id: &str, data: &Value) -> Result<()> {
    db.execute(
        "INSERT INTO schedule_events(run,at,data) VALUES(?,?,?)",
        params![id, now(), data.to_string()],
    )?;
    Ok(())
}

fn base36(mut value: i64) -> String {
    let mut digits = Vec::new();
    while value > 0 {
        digits.push(char::from_digit((value % 36) as u32, 36).unwrap_or_default());
        value /= 36;
    }
    digits.iter().rev().collect()
}

fn next_minute(at: i64) -> i64 {
    (at.div_euclid(MINUTE) + 1) * MINUTE
}

fn live(db: &Connection, task: &str) -> Result<bool> {
    Ok(db
        .prepare("SELECT 1 FROM schedule_runs WHERE task=? AND live=1")?
        .exists([task])?)
}

pub(super) fn create(
    db: &Connection,
    task: &Task,
    scheduled_at: i64,
    immediate: bool,
    at: i64,
    drive: Option<Drive>,
) -> Result<Option<Run>> {
    let window_ends_at = task.window_end(scheduled_at)?;
    let instant = if immediate {
        format!("m{}", base36(scheduled_at))
    } else {
        base36(scheduled_at / MINUTE)
    };
    let status = if window_ends_at <= at {
        Status::Missed
    } else if task.target == Target::SameChat && live(db, &task.id)? {
        Status::Skipped
    } else {
        Status::Scheduled
    };
    let live = status == Status::Scheduled;
    let run = Run {
        id: format!("sr_{}_{instant}", task.id.trim_start_matches("rt_")),
        task: task.id.clone(),
        revision: task.revision.clone(),
        title: task.title.clone(),
        target: task.target,
        temporary: task.target == Target::NewChat,
        immediate,
        scheduled_at,
        window_ends_at,
        created_at: now(),
        power: task.power,
        model: task.model.clone(),
        text_digest: None,
        text_length: None,
        status,
        reason: None,
        reason_facts: json!({}),
        workstream: task.workstream.clone(),
        floor: 0,
        account: None,
        conversation: task.conversation.clone(),
        message_id: None,
        turn_message_ids: None,
        operations: Vec::new(),
        sent_at: None,
        finished_at: (!live).then(now),
        turn_result: None,
        turn_result_code: None,
        ended_by: None,
        observation_lost: false,
        last_stream_status: None,
        final_answer_excerpt: None,
        recovery: None,
        bootstrap: None,
        hand_over: None,
        retry_at: None,
        drive,
    };
    let added = db.execute(
        "INSERT OR IGNORE INTO schedule_runs(id,task,scheduled,live,data) VALUES(?,?,?,?,?)",
        params![
            run.id,
            run.task,
            scheduled_at,
            live,
            serde_json::to_string(&run)?
        ],
    )?;
    if added == 0 {
        return Ok(None);
    }
    event(db, &run.id, &json!({"source":"timer","status":status}))?;
    if !live {
        retire(db, &run)?;
    }
    Ok(Some(run))
}

fn retire(db: &Connection, run: &Run) -> Result<()> {
    if !run.immediate
        && let Some(task) = task::find(db, &run.task)?
        && task.once_at.is_some()
        && task.revision == run.revision
    {
        task::delete(db, &task.id)?;
    }
    db.execute(
        "DELETE FROM schedule_runs WHERE task=?1 AND live=0 AND id NOT IN
            (SELECT id FROM schedule_runs WHERE task=?1 AND live=0 ORDER BY scheduled DESC LIMIT ?2)",
        params![run.task, KEPT],
    )?;
    Ok(())
}

pub(super) fn statement(db: &Connection, record: &Record) -> Result<Option<String>> {
    Ok(db
        .query_row(
            "SELECT statement FROM claims WHERE reference=? AND id>? ORDER BY id DESC LIMIT 1",
            params![record.reference, record.run.floor],
            |row| row.get(0),
        )
        .optional()?
        .flatten())
}

pub(super) fn phase(db: &Connection, name: Option<&str>) -> Result<Option<String>> {
    Ok(db
        .query_row(
            "SELECT phase FROM executions JOIN claims USING(reference)
             WHERE name=?1 OR reference=?1 ORDER BY id DESC LIMIT 1",
            [name],
            |row| row.get(0),
        )
        .optional()?)
}

fn block(db: &Connection, record: &Record, at: i64) -> Result<Option<Block>> {
    let run = &record.run;
    if statement(db, record)?.is_some() {
        return Ok(Some(Block::Done));
    }
    let phase = phase(db, record.reference.as_deref())?;
    if record.stop.is_some() || phase.as_deref() == Some("stopped") {
        return Ok(Some(Block::Stopped));
    }
    let bound = run.recovery.is_some() || run.hand_over.is_some() && run.bootstrap.is_some();
    if (!bound || run.temporary)
        && task::find(db, &run.task)?.is_none_or(|task| task.revision != run.revision)
    {
        return Ok(Some(Block::Changed));
    }
    if !run.recovering() && at >= run.window_ends_at {
        return Ok(Some(Block::Closed));
    }
    Ok((phase.as_deref() == Some("paused")).then_some(Block::Paused))
}

pub(in crate::chat::send) fn authorize(
    db: &Connection,
    config: &Config,
    operation: &str,
) -> Result<()> {
    let Some(record) = db
        .prepare(&format!("{COLUMNS} WHERE operation=?"))?
        .query_and_then([operation], decoded)?
        .next()
        .transpose()?
    else {
        return Ok(());
    };
    ensure!(record.live, "The scheduled run ended");
    if let Some(reference) = &record.reference {
        let workspace = db.query_row(
            "SELECT workspace FROM claims WHERE reference=? ORDER BY id DESC LIMIT 1",
            [reference],
            |row| row.get::<_, String>(0),
        )?;
        isolation::view(db, config, reference)?.workspace(Path::new(&workspace))?;
    }
    match block(db, &record, now())? {
        None => Ok(()),
        Some(Block::Done) => bail!("The assignment of the scheduled run is done"),
        Some(Block::Stopped) => bail!("The scheduled run was stopped"),
        Some(Block::Changed) => bail!("The scheduled task was changed, disabled or deleted"),
        Some(Block::Closed) => bail!("The window of the scheduled run ended"),
        Some(Block::Paused) => bail!("The execution of the scheduled run is paused"),
    }
}

pub(in crate::chat::send) fn stopping(db: &Connection, operation: &str) -> Result<()> {
    db.execute(
        "UPDATE schedule_runs SET stop='requested' WHERE operation=? AND live=1",
        [operation],
    )?;
    Ok(())
}

pub(in crate::chat::send) fn stopped(
    db: &Connection,
    operation: &str,
    answer: &Value,
) -> Result<()> {
    let run = db
        .query_row(
            "UPDATE schedule_runs SET stop=?1 WHERE operation=?2 AND live=1 RETURNING id",
            params![answer["state"].as_str(), operation],
            |row| row.get::<_, String>(0),
        )
        .optional()?;
    if let Some(run) = run {
        event(db, &run, &json!({"source":"stop","answer":answer}))?;
    }
    Ok(())
}

impl Run {
    pub fn recovering(&self) -> bool {
        self.recovery.is_some() || self.hand_over.is_some()
    }

    pub fn replacing(&self) -> bool {
        self.hand_over
            .as_ref()
            .is_some_and(|moved| moved.to.is_none())
    }
}

impl Record {
    fn wait(&mut self, reason: &str, facts: Value, until: i64) -> Next {
        self.run.status = Status::Waiting;
        self.run.reason = Some(reason.into());
        self.run.reason_facts = facts;
        self.run.retry_at = Some(until);
        self.operation = None;
        Next::Again
    }

    fn finish(&mut self, ended_by: Option<&str>, code: Option<&str>) -> Next {
        let run = &mut self.run;
        run.reason = None;
        run.ended_by = ended_by.map(str::to_owned);
        if run.turn_result.is_none() {
            run.turn_result = Some("unknown_result".into());
            run.turn_result_code = code.map(str::to_owned);
        }
        Next::End(Status::Finished)
    }

    fn ended(&mut self, block: Option<Block>) -> Option<Next> {
        let lost = self.run.temporary.then_some("temporary_result_unavailable");
        match block {
            Some(Block::Done) => Some(self.finish(Some("done"), lost)),
            Some(Block::Stopped) => Some(self.finish(Some("stop"), Some("authorized_stop"))),
            _ => None,
        }
    }

    fn unsent(&mut self, status: &Value, blocked: bool) -> Next {
        let at = now();
        let retry = if blocked { at } else { next_minute(at) };
        let facts = json!({"reason":status["reason"],"failure":status["failure"],
            "interruption":status["interruption"]});
        if status["failure"]["cause"] == "hold" {
            let hold = &status["outcome"]["hold"];
            return self.wait(
                "usage_limit",
                json!({"resetsAt":hold["until"],"hold":hold}),
                hold["until"].as_i64().unwrap_or(next_minute(at)),
            );
        }
        match status["reason"].as_str() {
            Some("Service stopped before dispatch") => self.wait("app_restarted", json!({}), at),
            _ => self.wait("unknown_state", facts, retry),
        }
    }

    fn refused(&mut self, status: &Value) -> Next {
        let outcome = &status["outcome"];
        let code = outcome["code"].as_str();
        if outcome["contextFull"] == true || code.is_some_and(too_large) {
            return self.exhausted(code);
        }
        let reason = if outcome["status"] == 429 {
            "usage_limit"
        } else {
            "unknown_state"
        };
        self.wait(reason, outcome.clone(), next_minute(now()))
    }

    fn exhausted(&mut self, code: Option<&str>) -> Next {
        self.run.turn_result = Some("too_long".into());
        self.run.turn_result_code = code.map(str::to_owned);
        self.replace(code)
    }

    fn replace(&mut self, code: Option<&str>) -> Next {
        let run = &mut self.run;
        run.reason_facts = json!({});
        let Some(from) = run.conversation.take() else {
            return self.retained();
        };
        let at = now();
        if let Some(drive) = run.drive.as_mut() {
            drive.kind = drive::Kind::CarryOver;
            drive.evidence["replaced"] = json!({"conversation":from,"code":code});
        }
        run.hand_over = Some(HandOver {
            from,
            to: None,
            code: code.map(str::to_owned),
            at,
        });
        run.status = Status::Waiting;
        run.reason = None;
        run.retry_at = Some(at);
        self.operation = None;
        Next::Again
    }

    fn retained(&mut self) -> Next {
        self.run.status = Status::Unresolved;
        self.run.reason = None;
        Next::Wait(now() + DAY)
    }

    fn settled(&mut self, status: &Value, block: Option<Block>) -> Next {
        let outcome = &status["outcome"];
        let word = |value: &Value| value.as_str().map(str::to_owned);
        let run = &mut self.run;
        run.observation_lost = false;
        run.reason_facts = json!({});
        let (result, code) = if status["state"] == "providerError" {
            let code = word(&outcome["error"]["code"]);
            let result = if code.as_deref().is_some_and(too_large) {
                "too_long"
            } else {
                "error"
            };
            (result, code)
        } else if outcome["interrupted"] == true {
            ("stopped_early", Some("interrupted".into()))
        } else if outcome["truncated"] == true {
            ("stopped_early", Some("max_tokens".into()))
        } else if outcome["answer"] == true {
            ("completed", None)
        } else {
            (
                "unknown_result",
                run.temporary
                    .then(|| "temporary_result_unavailable".to_owned())
                    .or(word(&outcome["finish"])),
            )
        };
        run.turn_result = Some(result.into());
        run.turn_result_code = code;
        run.final_answer_excerpt = word(&outcome["text"])
            .filter(|text| !text.is_empty())
            .map(|text| text.chars().take(EXCERPT).collect());
        if matches!(result, "completed" | "unknown_result") {
            let ended_by = match block {
                Some(Block::Done) => Some("done"),
                Some(Block::Stopped) => Some("stop"),
                _ => None,
            };
            return self.finish(ended_by, None);
        }
        if let Some(next) = self.ended(block) {
            return next;
        }
        if result == "too_long" {
            let code = self.run.turn_result_code.clone();
            return self.exhausted(code.as_deref());
        }
        let run = &mut self.run;
        let (Some(conversation), Some(message)) =
            (run.conversation.clone(), run.message_id.clone())
        else {
            return self.retained();
        };
        let at = now();
        let count = run.recovery.as_ref().map_or(0, |recovery| recovery.count) + 1;
        run.recovery = Some(Recovery {
            conversation,
            parent: word(&outcome["finalMessage"])
                .or(word(&outcome["reply"]))
                .unwrap_or_else(|| message.clone()),
            message,
            at,
            count,
        });
        run.status = Status::Waiting;
        run.reason = None;
        run.retry_at = Some(at + (count - 1).min(30) * MINUTE);
        self.operation = None;
        Next::Again
    }
}

impl Sender {
    pub(super) fn tick(self: &Arc<Self>, at: i64) -> Result<Vec<Value>> {
        let minute = at.div_euclid(MINUTE) * MINUTE;
        let mut made = Vec::new();
        {
            let mut db = self.app.store.database();
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let last = task::last_signal(&tx)?;
            let since = last.unwrap_or(minute - MINUTE);
            for task in task::all(&tx)? {
                if !task.enabled || task.driven.is_some() {
                    continue;
                }
                for due in task.occurrences(since.max(task.updated_at - 1), minute, 100)? {
                    made.extend(create(&tx, &task, due, false, now().max(minute), None)?);
                }
            }
            tx.execute(
                "INSERT INTO schedule_clock(only,last) VALUES(0,?1)
                 ON CONFLICT(only) DO UPDATE SET last=max(last,excluded.last)",
                [minute],
            )?;
            tx.commit()?;
        }
        Ok(made.iter().map(|run| self.begin(run)).collect())
    }

    pub(super) fn begin(self: &Arc<Self>, run: &Run) -> Value {
        if run.status == Status::Scheduled {
            self.pursue(run.id.clone());
        }
        json!({"task":run.task,"run":run.id,"status":run.status})
    }

    pub(in crate::chat::send) fn resume_runs(self: &Arc<Self>) -> Result<()> {
        let runs: Vec<String> = self
            .app
            .store
            .database()
            .prepare("SELECT id FROM schedule_runs WHERE live=1")?
            .query_map([], |row| row.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        for run in runs {
            self.pursue(run);
        }
        Ok(())
    }

    fn pursue(self: &Arc<Self>, id: String) {
        let sender = self.clone();
        self.tasks.spawn(async move {
            let mut changes = sender.changed.subscribe();
            loop {
                changes.borrow_and_update();
                let stepped = tokio::select! {
                    _ = sender.app.shutdown.cancelled() => return,
                    stepped = sender.step(&id) => stepped,
                };
                let until = match stepped {
                    Ok(Some(until)) => until,
                    Ok(None) => break,
                    Err(error) => {
                        sender.app.log(&format!("Scheduled run {id}: {error:#}"));
                        next_minute(now())
                    }
                };
                let pause = (until - now()).clamp(0, GLANCE) as u64;
                tokio::select! {
                    _ = sender.app.shutdown.cancelled() => return,
                    _ = changes.changed() => (),
                    _ = tokio::time::sleep(Duration::from_millis(pause)) => (),
                }
            }
            sender.changed.send_modify(|revision| *revision += 1);
        });
    }

    async fn step(self: &Arc<Self>, id: &str) -> Result<Option<i64>> {
        loop {
            let found = find(&self.app.store.database(), id)?;
            let Some(mut record) = found.filter(|record| record.live) else {
                return Ok(None);
            };
            let before = record.clone();
            let next = match self.advance(&mut record).await {
                Err(error) if before.operation.is_none() => {
                    record = before.clone();
                    let facts = json!({"reason":format!("{error:#}")});
                    record.wait("unknown_state", facts, next_minute(now()))
                }
                next => next?,
            };
            let run = &mut record.run;
            if let Next::End(status) = next {
                run.status = status;
                run.finished_at = Some(now());
                run.retry_at = None;
                record.live = false;
            }
            self.record_change(&before, &record)?;
            match next {
                Next::Again => (),
                Next::Wait(until) => return Ok(Some(until)),
                Next::End(_) => return Ok(None),
            }
        }
    }

    fn record_change(&self, before: &Record, record: &Record) -> Result<()> {
        let run = &record.run;
        let data = serde_json::to_string(run)?;
        if data == serde_json::to_string(&before.run)?
            && record.operation == before.operation
            && record.live == before.live
        {
            return Ok(());
        }
        {
            let mut db = self.app.store.database();
            let tx = db.transaction()?;
            tx.execute(
                "UPDATE schedule_runs SET data=?1,live=?2,operation=coalesce(?3,operation),
                    renewal=iif(?4,0,renewal) WHERE id=?5",
                params![
                    data,
                    record.live,
                    record.operation,
                    run.replacing() && !before.run.replacing(),
                    run.id
                ],
            )?;
            if record.operation.is_none() && record.live {
                tx.execute(
                    "UPDATE schedule_runs SET operation=NULL WHERE id=?",
                    [&run.id],
                )?;
            }
            if (run.status, &run.reason, &run.turn_result)
                != (
                    before.run.status,
                    &before.run.reason,
                    &before.run.turn_result,
                )
            {
                event(
                    &tx,
                    &run.id,
                    &json!({"source":"run","status":run.status,"reason":run.reason,
                        "facts":run.reason_facts,"handOver":run.hand_over,"turnResult":run.turn_result,
                        "turnResultCode":run.turn_result_code,"endedBy":run.ended_by,
                        "operation":before.operation.as_ref().or(record.operation.as_ref())}),
                )?;
            }
            if !record.live {
                retire(&tx, run)?;
            }
            tx.commit()?;
        }
        if !record.live
            && let Err(error) = isolation::settle(&self.app, &run.id)
        {
            self.app
                .log(&format!("Workspace of {} remains: {error:#}", run.id));
        }
        if run.temporary
            && let Some(operation) = before.operation.as_deref()
            && (!record.live || record.operation.is_none())
        {
            let account = run.account.as_deref().context("The run has no account")?;
            let _ = self.release(account, operation);
        }
        Ok(())
    }

    async fn advance(self: &Arc<Self>, record: &mut Record) -> Result<Next> {
        let blocked = block(&self.app.store.database(), record, now())?;
        let Some(operation) = record.operation.clone() else {
            return self.launch(record, blocked).await;
        };
        let account = record
            .run
            .account
            .clone()
            .context("The run has no account")?;
        let status = self
            .status(&account, &operation, None)
            .map_err(|error| anyhow::anyhow!("{error:?}"))?;
        let active = status["active"] == true;
        let started = status["startedAt"].as_i64().unwrap_or_default();
        let called = record.last_call.is_some_and(|at| at >= started);
        let run = &mut record.run;
        run.message_id = status["message"].as_str().map(str::to_owned);
        if let Some(chat) = status["chat"].as_str() {
            run.conversation = Some(chat.to_owned());
            let db = self.app.store.database();
            if let Some(moved) = run.hand_over.as_mut().filter(|moved| moved.to.is_none()) {
                moved.to = Some(chat.to_owned());
                task::follow(&db, &run.task, &moved.from, chat)?;
            }
            if run.drive.is_some()
                && let Some(mut task) =
                    task::find(&db, &run.task)?.filter(|task| task.conversation.is_none())
            {
                task.conversation = Some(chat.to_owned());
                task::save(&db, &task)?;
            }
        }
        let native = &status["outcome"]["native"];
        if status["outcome"]["upstreamTerminal"] == true
            && native.as_array().is_some_and(|ids| !ids.is_empty())
        {
            run.turn_message_ids = Some(native.clone());
        }
        let state = status["state"].as_str().unwrap_or_default();
        match state {
            "prepared" | "dispatching" if active => {
                run.status = Status::Sending;
                run.reason = None;
                return Ok(Next::Wait(now() + DAY));
            }
            "notSent" => return Ok(record.unsent(&status, blocked.is_some())),
            "refused" if run.turn_result.as_deref() == Some("too_long") => {
                return Ok(record.ended(blocked).unwrap_or(Next::Wait(now() + DAY)));
            }
            "refused" => return Ok(record.refused(&status)),
            "terminalConfirmed" | "providerError" => {
                self.answered(record, &status)?;
                return Ok(record.settled(&status, blocked));
            }
            _ => (),
        }
        let run = &mut record.run;
        let accepted = if run.temporary {
            status["acceptedAt"].is_i64() && status["chat"].is_string() || called
        } else {
            status["acceptedAt"].is_i64()
        };
        run.reason = None;
        run.reason_facts = json!({"observation":state,"detail":status["reason"]});
        run.observation_lost = accepted && !active;
        run.status = match (accepted, called) {
            (false, _) => Status::Unresolved,
            (true, false) => Status::Sent,
            (true, true) => Status::Working,
        };
        if accepted {
            run.sent_at = run
                .sent_at
                .or(status["acceptedAt"].as_i64())
                .or(record.first_call);
        }
        if active {
            return Ok(Next::Wait(now() + DAY));
        }
        if let Some(next) = record.ended(blocked) {
            return Ok(next);
        }
        let outcome = &status["outcome"];
        if record.run.conversation.is_some() {
            let history = &outcome["history"];
            if history["contextFull"] == true {
                return Ok(record.exhausted(history["detail"]["code"].as_str()));
            }
            if record.renewal {
                return Ok(record.replace(None));
            }
        }
        if record.run.temporary {
            if accepted && (outcome["terminal"] == true || outcome["upstreamTerminal"] == true) {
                return Ok(record.finish(None, Some("temporary_result_unavailable")));
            }
            return Ok(Next::Wait(self.watch(&account, record).await?));
        }
        let due = record.run.retry_at.unwrap_or(record.run.window_ends_at);
        if now() < due {
            return Ok(Next::Wait(due));
        }
        let again = task::find(&self.app.store.database(), &record.run.task)?
            .map_or(Ok(now() + DAY), |task| task.window_end(now()))?;
        record.run.retry_at = Some(again);
        self.reconcile(&account, &operation)
            .map_err(|error| anyhow::anyhow!("{error:?}"))?;
        Ok(Next::Wait(again))
    }

    fn answered(&self, record: &Record, status: &Value) -> Result<()> {
        let text = &status["outcome"]["text"];
        if text.as_str().is_none_or(str::is_empty) {
            return Ok(());
        }
        event(
            &self.app.store.database(),
            &record.run.id,
            &json!({"source":"answer","operation":status["operation"],"text":text}),
        )
    }

    async fn watch(&self, account: &str, record: &mut Record) -> Result<i64> {
        let run = &mut record.run;
        let Some(chat) = run.conversation.clone() else {
            return Ok(now() + DAY);
        };
        if let Some(due) = run.retry_at.filter(|due| now() < *due) {
            return Ok(due);
        }
        let operation = record.operation.as_deref().context("No operation")?;
        let read = self
            .management_request(
                account,
                Some(&chat),
                operation,
                "scheduled run",
                Class::List,
                (
                    reqwest::Method::GET,
                    format!("conversation/{chat}/stream_status"),
                    None,
                ),
            )
            .await;
        let at = now();
        run.last_stream_status = Some(match read {
            Ok((200, body)) => json!({"status":body["status"],"at":at}),
            Ok((code, _)) => json!({"status":null,"error":format!("HTTP {code}"),"at":at}),
            Err(error) => json!({"status":null,"error":error,"at":at}),
        });
        let due = at + MINUTE;
        run.retry_at = Some(due);
        Ok(due)
    }

    async fn launch(self: &Arc<Self>, record: &mut Record, blocked: Option<Block>) -> Result<Next> {
        let run = &mut record.run;
        let recovering = run.recovering();
        match blocked {
            Some(Block::Done | Block::Stopped) if recovering => {
                return record.ended(blocked).context("The run did not end");
            }
            Some(Block::Done) => return Ok(record.finish(Some("done"), None)),
            Some(Block::Stopped) => {
                run.reason = Some("execution_stopped".into());
                return Ok(Next::End(Status::NotSent));
            }
            Some(Block::Changed) if run.recovery.is_some() || run.sent_at.is_some() => {
                run.reason_facts = json!({"recoveryStopped":true});
                return Ok(record.retained());
            }
            Some(Block::Changed) => {
                run.reason = Some("task_changed".into());
                return Ok(Next::End(Status::NotSent));
            }
            Some(Block::Closed) => return Ok(Next::End(Status::NotSent)),
            Some(Block::Paused) => {
                run.status = Status::Waiting;
                run.reason = Some("execution_paused".into());
                run.reason_facts = json!({});
                return Ok(Next::Wait(now() + DAY));
            }
            None => (),
        }
        if record.renewal && run.conversation.is_some() {
            return Ok(record.replace(None));
        }
        if let Some(due) = run.retry_at.filter(|due| now() < *due) {
            return Ok(Next::Wait(due.min(if recovering {
                due
            } else {
                run.window_ends_at
            })));
        }
        let account = session()
            .and_then(|session| authorized(&session.account_id).map(|_| session.account_id));
        let account = match account {
            Ok(account) => account,
            Err(error) => {
                let facts = json!({"reason":format!("ChatGPT sign-in required: {error:?}")});
                return Ok(record.wait("unknown_state", facts, next_minute(now())));
            }
        };
        if let Some(chat) = run.conversation.as_deref() {
            let recovery = failure::recovery(&self.app.store.database(), &account, chat)?;
            if recovery["exhausted"] == true {
                return Ok(record.wait("recovery_exhausted", recovery, next_minute(now())));
            }
        }
        if !recovering {
            let task = task::find(&self.app.store.database(), &run.task)?;
            if let Some(spec) = task.and_then(|task| task.isolation) {
                let (app, id) = (self.app.clone(), run.id.clone());
                let made = tokio::task::spawn_blocking(move || {
                    isolation::provision(&app, &spec, &name(&id), Some(&id))
                })
                .await?;
                if let Err(error) = made {
                    let fault = error.downcast::<isolation::Fault>()?;
                    run.reason = Some(fault.code.into());
                    run.reason_facts = json!({"message":fault.to_string()});
                    return Ok(Next::End(Status::NotSent));
                }
            }
        }
        let operation = Uuid::new_v4().to_string();
        let mut parent = run
            .recovery
            .as_ref()
            .filter(|_| !run.replacing())
            .map(|recovery| recovery.parent.clone());
        if let Some(chat) = run.conversation.clone().filter(|_| !run.temporary) {
            let kind = if recovering { Kind::Revive } else { Kind::Say };
            let mut report = json!({});
            parent = match self
                .clear(
                    &account,
                    &operation,
                    kind,
                    &chat,
                    "scheduled run",
                    &mut report,
                )
                .await
            {
                Ok(parent) => parent,
                Err(error) => {
                    report["reason"] = json!(format!("{error:?}"));
                    None
                }
            };
            if parent.is_none() {
                let refused = report["reason"].as_str().unwrap_or_default();
                if refused.contains(TOO_LONG) {
                    return Ok(record.exhausted(Some(TOO_LONG)));
                }
                let reason = match refused {
                    text if text.contains("not established") => "chat_generating",
                    text if text.contains("429") || text.contains("history_rate_limited") => {
                        "history_rate_limited"
                    }
                    _ => "unknown_state",
                };
                return Ok(record.wait(reason, report, next_minute(now())));
            }
        }
        let opened = match &run.drive {
            Some(drive) if !recovering && drive.kind == drive::Kind::Opening => {
                let task = task::find(&self.app.store.database(), &run.task)?;
                match task {
                    Some(task) => self.work_state(&task).await?,
                    None => None,
                }
            }
            _ => None,
        };
        self.send_run(record, &account, operation, parent, opened.as_deref())
    }

    pub(super) async fn stop_run(&self, id: &str) -> Result<Value> {
        let (operation, account) = {
            let db = self.app.store.database();
            let taken = db
                .query_row(
                    "UPDATE schedule_runs SET stop=iif(operation IS NULL,'stopped','requested')
                     WHERE id=? AND live=1 RETURNING operation,json_extract(data,'$.account')",
                    [id],
                    |row| {
                        Ok((
                            row.get::<_, Option<String>>(0)?,
                            row.get::<_, Option<String>>(1)?,
                        ))
                    },
                )
                .optional()?;
            match taken {
                Some((Some(operation), account)) => {
                    (operation, account.context("The run has no account")?)
                }
                Some((None, _)) => {
                    let answer = json!({"stopped":true,"state":"stopped"});
                    event(&db, id, &json!({"source":"stop","answer":answer}))?;
                    drop(db);
                    self.changed.send_modify(|revision| *revision += 1);
                    return Ok(answer);
                }
                None => return Ok(json!({"stopped":false,"state":"alreadyEnded"})),
            }
        };
        self.stop(&account, &operation, None)
            .await
            .map_err(|error| anyhow::anyhow!("{error:?}"))
    }

    pub(super) fn renew_run(
        &self,
        reference: &str,
        generation: i64,
    ) -> Result<Result<Value, &'static str>> {
        let db = self.app.store.database();
        let found = db
            .prepare(&format!(
                "{COLUMNS} WHERE reference=?1 AND live=1 AND
                 ?2=(SELECT max(id) FROM claims WHERE reference=?1)"
            ))?
            .query_and_then(params![reference, generation], decoded)?
            .next()
            .transpose()?;
        let Some(record) = found.filter(|record| record.run.conversation.is_some()) else {
            return Ok(Err(
                "No live run of this execution and generation has a conversation. Nothing was changed.",
            ));
        };
        if db
            .prepare("SELECT 1 FROM chat_operations WHERE operation=? AND active=1")?
            .exists([&record.operation])?
        {
            return Ok(Err(
                "The turn of the run is active. Stop it first. Nothing was changed.",
            ));
        }
        db.execute(
            "UPDATE schedule_runs SET renewal=1 WHERE id=?",
            [&record.run.id],
        )?;
        event(
            &db,
            &record.run.id,
            &json!({"source":"owner","action":"replace"}),
        )?;
        self.changed.send_modify(|revision| *revision += 1);
        Ok(Ok(json!({"replacing":true,"run":record.run.id})))
    }

    fn send_run(
        self: &Arc<Self>,
        record: &mut Record,
        account: &str,
        operation: String,
        parent: Option<String>,
        opened: Option<&str>,
    ) -> Result<Next> {
        let (receipt, input) = {
            let config = self.app.config.read();
            let mut db = self.app.store.database();
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            if block(&tx, record, now())?.is_some() {
                return Ok(Next::Again);
            }
            let run = &mut record.run;
            if let Some(chat) = run.conversation.as_deref().filter(|_| !run.temporary)
                && Self::occupied(&tx, account, chat, false)?
            {
                return Ok(record.wait("chat_generating", json!({}), next_minute(now())));
            }
            let text = if run.replacing() {
                run.turn_result = None;
                run.turn_result_code = None;
                if run.bootstrap.is_none() {
                    let task = task::find(&tx, &run.task)?.context("The task is absent")?;
                    assign(&tx, &config, record, &task)?;
                    record.run.bootstrap = Some(bootstrap(&tx, &config, record, &task)?);
                }
                tx.execute(
                    "UPDATE claims SET released=1 WHERE reference=? AND released=0",
                    [&record.reference],
                )?;
                record
                    .run
                    .bootstrap
                    .clone()
                    .context("The run has no bootstrap")?
            } else if run.recovery.is_some() {
                if run.temporary {
                    format!("{CONTINUE} Do not repeat completed effects.")
                } else {
                    CONTINUE.to_owned()
                }
            } else {
                let task = task::find(&tx, &run.task)?.context("The task is absent")?;
                assign(&tx, &config, record, &task)?;
                record.run.bootstrap = Some(bootstrap(&tx, &config, record, &task)?);
                message(&tx, &config, record, &task, opened)?
            };
            let run = &mut record.run;
            let mut input = if run.temporary {
                Input::worker(
                    operation.clone(),
                    run.conversation.clone(),
                    parent,
                    text.clone(),
                )
            } else {
                Input::ordinary(
                    operation.clone(),
                    run.conversation.clone(),
                    parent,
                    text.clone(),
                    None,
                )
            };
            input = input.scheduled(run.power.power(), run.model.clone());
            let digest = Sha256::digest(&text);
            let receipt = Self::insert(&tx, account, &input, &digest)
                .map_err(|error| anyhow::anyhow!("{error:?}"))?;
            run.text_digest = Some(digest.iter().map(|byte| format!("{byte:02x}")).collect());
            run.text_length = Some(text.chars().count());
            run.account = Some(account.to_owned());
            run.message_id = Some(receipt.message.clone());
            run.turn_message_ids = None;
            run.operations.push(operation.clone());
            run.status = Status::Sending;
            run.reason = None;
            run.reason_facts = json!({});
            run.retry_at = None;
            let taken = tx.execute(
                "UPDATE schedule_runs SET operation=?,reference=?,data=?
                 WHERE id=? AND live=1 AND operation IS NULL",
                params![
                    operation,
                    record.reference,
                    serde_json::to_string(run)?,
                    run.id
                ],
            )?;
            ensure!(taken == 1, "The run already has a send");
            event(
                &tx,
                &run.id,
                &json!({"source":"run","status":run.status,"operation":operation,
                    "textDigest":run.text_digest,"recovery":run.recovery,"handOver":run.hand_over}),
            )?;
            tx.commit()?;
            record.operation = Some(operation);
            (receipt, input)
        };
        self.spawn(account.to_owned(), receipt, Some(input));
        Ok(Next::Again)
    }
}

fn assign(
    tx: &rusqlite::Transaction<'_>,
    config: &Config,
    record: &mut Record,
    task: &Task,
) -> Result<()> {
    let run = &mut record.run;
    if task.target == Target::SameChat {
        let Some(name) = &task.workstream else {
            return Ok(());
        };
        record.reference = tx
            .query_row(
                "SELECT reference FROM claims WHERE name=?1 OR reference=?1 ORDER BY id DESC LIMIT 1",
                [name],
                |row| row.get(0),
            )
            .optional()?;
        if record.reference.is_none() && run.drive.is_some() {
            record.reference = Some(
                reserve(tx, name, &super::chosen(config, task.workspace.as_deref())?)?.reference,
            );
        }
        run.floor = tx.query_row(
            "SELECT coalesce(max(id),0) FROM claims WHERE reference=? AND statement IS NOT NULL",
            [&record.reference],
            |row| row.get(0),
        )?;
    } else if record.reference.is_none() {
        let name = name(&run.id);
        let workspace = if task.isolation.is_some() {
            isolation::workspace(tx, &run.id)?
        } else {
            super::chosen(config, task.workspace.as_deref())?
        };
        let claim = reserve(tx, &name, &workspace)?;
        if task.isolation.is_some() {
            isolation::link(tx, &run.id, &claim.reference)?;
        }
        run.floor = claim.id;
        run.workstream = Some(name);
        record.reference = Some(claim.reference);
    }
    Ok(())
}

fn name(run: &str) -> String {
    format!("run-{}", run.trim_start_matches("sr_"))
}

fn reserve(tx: &rusqlite::Transaction<'_>, name: &str, workspace: &Path) -> Result<Claim> {
    let claim = Store::issue_in(tx, name, Some(workspace), None)?;
    tx.execute("UPDATE claims SET released=1 WHERE id=?", [claim.id])?;
    Ok(claim)
}

fn claiming(tx: &rusqlite::Transaction<'_>, config: &Config, reference: &str) -> Result<String> {
    let token = isolation::suffix(tx, config, reference)?;
    Ok(format!(
        "Before using any other Core/Desktop connector tool, call the Core workstream tool with action=\"continue\" and workstream=\"{reference}\"{token}. Then use that returned workstream_id for all ordinary connector calls."
    ))
}

fn message(
    tx: &rusqlite::Transaction<'_>,
    config: &Config,
    record: &Record,
    task: &Task,
    state: Option<&str>,
) -> Result<String> {
    let drive = record.run.drive.as_ref();
    if task.target == Target::SameChat && drive.is_none() {
        return Ok(task.prompt.clone());
    }
    let reference = record
        .reference
        .as_deref()
        .context("The run has no execution")?;
    let claim = claiming(tx, config, reference)?;
    if let Some(drive) = drive {
        return Ok(drive::text(task, drive, &claim, state));
    }
    let workspace = workspace(tx, record, task)?;
    Ok(joined([workspace, Some(claim), Some(task.prompt.clone())]))
}

fn bootstrap(
    tx: &rusqlite::Transaction<'_>,
    config: &Config,
    record: &Record,
    task: &Task,
) -> Result<String> {
    let claim = record
        .reference
        .as_deref()
        .map(|reference| claiming(tx, config, reference))
        .transpose()?;
    Ok(joined([
        workspace(tx, record, task)?,
        claim.map(|claim| format!("{claim} Do not repeat completed effects.")),
        Some(
            task.continuation_prompt
                .as_ref()
                .unwrap_or(&task.prompt)
                .clone(),
        ),
        task.driven.as_ref().and_then(Driven::sources),
    ]))
}

fn workspace(
    tx: &rusqlite::Transaction<'_>,
    record: &Record,
    task: &Task,
) -> Result<Option<String>> {
    let path = match (&task.workspace, &record.reference) {
        (Some(path), _) => path.clone(),
        (None, Some(reference)) if task.isolation.is_some() => {
            isolation::workspace(tx, reference)?.display().to_string()
        }
        _ => return Ok(None),
    };
    Ok(Some(format!("Workspace: {path}")))
}

fn joined<const N: usize>(parts: [Option<String>; N]) -> String {
    parts.into_iter().flatten().collect::<Vec<_>>().join("\n\n")
}

impl Sender {
    pub(super) fn start(
        self: &Arc<Self>,
        account: &str,
        id: &str,
        workspace: Option<&str>,
        context: &str,
        isolated: bool,
    ) -> Result<Value> {
        let operation = Uuid::new_v4().to_string();
        let (reference, receipt, input) = {
            let config = self.app.config.read();
            let mut db = self.app.store.database();
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            if phase(&tx, Some(id))?.is_some() {
                return isolation::fault(
                    "WORKSTREAM_ALREADY_EXISTS",
                    format!("{id} is already a workstream"),
                );
            }
            let workspace = if isolated {
                isolation::workspace(&tx, id)?
            } else {
                super::chosen(&config, workspace)?
            };
            let reference = reserve(&tx, id, &workspace)?.reference;
            if isolated {
                isolation::link(&tx, id, &reference)?;
            }
            let token = isolation::suffix(&tx, &config, &reference)?;
            let text = format!(
                "{context}\n\nBefore using ordinary connector tools, call workstream with action=\"continue\" and workstream=\"{reference}\"{token}. Use the returned workstream_id on ordinary connector calls."
            );
            let digest = Sha256::digest(&text);
            let input = Input::ordinary(operation.clone(), None, None, text, None)
                .scheduled(Position::ExtraHigh.power(), None);
            let receipt = Self::insert(&tx, account, &input, &digest)
                .map_err(|error| anyhow::anyhow!("{error:?}"))?;
            tx.commit()?;
            (reference, receipt, input)
        };
        self.spawn(account.to_owned(), receipt, Some(input));
        Ok(json!({"id":id,"executionId":reference,"commandId":operation}))
    }

    pub(super) fn shown(&self, record: &Record) -> Result<Value> {
        let mut value = serde_json::to_value(&record.run)?;
        if let Some(run) = value.as_object_mut() {
            run.remove("bootstrap");
        }
        value["callCount"] = json!(record.calls);
        value["firstCallAt"] = json!(record.first_call);
        value["lastCallAt"] = json!(record.last_call);
        value["stop"] = json!(record.stop);
        if let Some(isolation) = isolation::shown(&self.app.store.database(), &record.run.id)? {
            value["isolation"] = isolation;
        }
        value["send"] = match (&record.run.account, &record.operation) {
            (Some(account), Some(operation)) => self
                .status(account, operation, None)
                .map_err(|error| anyhow::anyhow!("{error:?}"))?,
            _ => Value::Null,
        };
        if let Some(send) = value["send"].as_object_mut() {
            send.remove("sent");
        }
        value["model"] = value["send"]["model"].clone();
        value["effort"] = json!(
            record
                .operation
                .as_ref()
                .and_then(|_| record.run.power.power().effort())
        );
        Ok(value)
    }
}
