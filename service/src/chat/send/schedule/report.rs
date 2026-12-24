use super::{
    drive,
    run::{self, Record, Run, Status},
    task::{self, Target, Task},
};
use crate::chat::{
    budget::Class,
    replica::Source,
    send::{Sender, now},
};
use anyhow::{Context, Result};
use chrono::{SecondsFormat, TimeZone, Utc};
use serde_json::{Value, json};

const HISTORIES: usize = 3;

pub(super) fn time(at: i64) -> String {
    Utc.timestamp_millis_opt(at).single().map_or_else(
        || at.to_string(),
        |at| at.to_rfc3339_opts(SecondsFormat::Secs, true),
    )
}

fn duration(milliseconds: i64) -> String {
    let seconds = (milliseconds + 500) / 1000;
    if seconds < 60 {
        format!("{seconds}s")
    } else {
        format!("{}m {}s", seconds / 60, seconds % 60)
    }
}

fn first_line(text: &str, limit: usize) -> String {
    text.lines()
        .find(|line| !line.trim().is_empty() && !line.starts_with("Workstream claim:"))
        .unwrap_or_default()
        .chars()
        .take(limit)
        .collect()
}

fn reason(run: &Run) -> String {
    let (until, before) = if run.recovering() {
        (String::new(), String::new())
    } else {
        let end = time(run.window_ends_at);
        (format!(" until {end}"), format!(" if it is before {end}"))
    };
    let retry = format!("The service tries again each minute{until}.");
    match run.reason.as_deref() {
        Some("usage_limit") => {
            let resets = run.reason_facts["resetsAt"]
                .as_i64()
                .map_or_else(|| "a time it did not give".into(), time);
            format!("ChatGPT blocks sends until {resets}. Nothing was sent. The service sends after that time{before}.")
        }
        Some("history_rate_limited") => format!("ChatGPT limits how often a conversation can be read. Nothing was sent. {retry}"),
        Some("chat_generating") => format!("The chat was generating. The message is sent when the turn ends{until}."),
        Some("recovery_exhausted") => format!("ChatGPT refused two messages of this chat with no usage limit. The service sends nothing in this chat until ChatGPT accepts a message in it. The two operations are in the run record. {retry}"),
        Some("task_changed") => "The task was changed, disabled or deleted. Nothing was sent.".into(),
        Some("app_restarted") => format!("The service restarted before the message was sent. {retry}"),
        Some("execution_paused") => "The execution of the run is paused. Nothing was sent. The message is sent after the owner resumes it.".into(),
        Some("execution_stopped") => "The run was stopped on request. Nothing was sent.".into(),
        Some("unknown_state") => format!("ChatGPT or the connection to it was in a state that the service has no name for. Nothing was sent. The facts are in the run record. {retry}"),
        Some(other) => other.to_owned(),
        None => "The window ended.".into(),
    }
}

pub(super) fn sentence(record: &Record) -> (String, &'static str) {
    let run = &record.run;
    let calls = record.calls;
    let code = run.turn_result_code.as_deref().unwrap_or("no code");
    let result = run.turn_result.as_deref().unwrap_or("not known");
    match run.status {
        Status::Scheduled => (
            "The occurrence is recorded.".into(),
            "The service sends the message now.",
        ),
        Status::Sending => (
            "The service sends the message of this run.".into(),
            "The answer of ChatGPT's server decides the result.",
        ),
        Status::Waiting if run.reason.is_none() && run.replacing() => (
            run.hand_over
                .as_ref()
                .and_then(|moved| moved.code.as_deref())
                .map_or_else(
                    || "The owner replaces the conversation. The service continues the same run in a new conversation.".into(),
                    |code| format!("The conversation is too long ({code}). The service continues the same run in a new conversation."),
                ),
            "The service sends the first message of the new conversation.",
        ),
        Status::Waiting if run.reason.is_none() => (
            format!("The turn that ChatGPT accepted ended early ({result}: {code}). The service continues the same run in the same conversation."),
            "The service sends the recovery message.",
        ),
        Status::Waiting => (reason(run), "The service tries again at the next minute."),
        Status::Unresolved if run.reason_facts["recoveryStopped"] == true => (
            "ChatGPT accepted the message, and its turn failed. Recovery stopped because the task was changed, disabled or deleted.".into(),
            "none",
        ),
        Status::Unresolved if result == "too_long" => (
            format!("ChatGPT refused the first message of a new conversation as too long ({code}). No conversation has the work of this run."),
            "The run stays open until it is stopped.",
        ),
        Status::Unresolved if run.temporary => (
            "The message left, and it is not known if ChatGPT accepted it. No second message is sent. ChatGPT's history cannot decide it, because the chat is temporary.".into(),
            "The service waits for a connector call of the run.",
        ),
        Status::Unresolved => (
            "The message left, and the answer of ChatGPT's server was not read. No second message is sent.".into(),
            "The service reads ChatGPT's record of the conversation.",
        ),
        Status::Sent | Status::Working if run.observation_lost => {
            let last = run
                .last_stream_status
                .as_ref()
                .and_then(|last| Some((last["status"].as_str()?, last["at"].as_i64()?)))
                .map_or_else(
                    || "not known".into(),
                    |(status, at)| format!("{status} at {}", time(at)),
                );
            (
                format!("ChatGPT accepted the message. The service lost the stream of the answer. Last stream status: {last}."),
                "The service reads the stream status and the connector records.",
            )
        }
        Status::Sent => (
            "ChatGPT's server accepted the message. The model made no connector call yet.".into(),
            "The service reads the end of the turn from ChatGPT's server.",
        ),
        Status::Working => (
            format!("The model works. {calls} connector calls."),
            "The service reads the end of the turn from ChatGPT's server.",
        ),
        Status::Finished if code == "temporary_result_unavailable" => (
            format!("The turn ended, and its answer was not captured. ChatGPT cannot supply it, because the chat is temporary. The run made {calls} connector calls."),
            "none",
        ),
        Status::Finished if code == "authorized_stop" => (
            "The run was stopped on request. The service did not see the end of its turn, and a turn at ChatGPT can still run.".into(),
            "none",
        ),
        Status::Finished if run.ended_by.is_some() && result != "completed" => (
            format!(
                "The run ended by {}. The recorded result of its turn is {result} ({code}). No recovery message is sent.",
                if run.ended_by.as_deref() == Some("stop") {
                    "a stop on request"
                } else {
                    "the done of the worker"
                }
            ),
            "none",
        ),
        Status::Finished => {
            let answer = run.final_answer_excerpt.as_deref().map_or_else(
                || "No final answer.".into(),
                |text| format!("Answer: {}", first_line(text, 200)),
            );
            (format!("The turn ended ({result}). {answer}"), "none")
        }
        Status::NotSent => {
            let why = reason(run);
            let why = why.split(". ").next().unwrap_or_default().trim_end_matches('.');
            (format!("No message was sent. {why}."), "none")
        }
        Status::Missed => (
            "The service did not run in the window of this occurrence.".into(),
            "none",
        ),
        Status::Skipped => (
            "The turn of the last occurrence had not ended.".into(),
            "none",
        ),
    }
}

fn block(task: &Task, runs: &[Record]) -> Result<String> {
    let next = if task.enabled {
        task.next(now())?
    } else {
        None
    };
    let schedule = task
        .schedule
        .clone()
        .unwrap_or_else(|| format!("one time, {}", task.once_at.map_or_else(String::new, time)));
    let mut lines = vec![
        format!(
            "{}   {}   {}{}   {}   {}",
            task.title,
            match task.target {
                Target::NewChat => "one-shot, Personalized Temporary Chat",
                Target::SameChat => "one-shot, existing chat",
            },
            task.power.name(),
            task.model
                .as_ref()
                .map_or_else(String::new, |model| format!(" ({model})")),
            if task.enabled { "enabled" } else { "disabled" },
            task.id
        ),
        format!(
            "  next: {}      schedule: {schedule}",
            next.map_or_else(|| "none".into(), time)
        ),
    ];
    if let Some(conversation) = &task.conversation {
        lines.push(format!("  conversation: {conversation}"));
    }
    for record in runs {
        let run = &record.run;
        let span = run
            .sent_at
            .zip(run.finished_at)
            .map_or_else(|| "-".into(), |(sent, ended)| duration(ended - sent));
        let (text, next) = sentence(record);
        lines.push(format!(
            "  {}  {}  {span}  {} calls  {}  {}\n      {text}\n      next: {next}",
            time(run.scheduled_at),
            json!(run.status).as_str().unwrap_or_default(),
            record.calls,
            run.turn_result.as_deref().unwrap_or("-"),
            run.conversation.as_deref().unwrap_or("-"),
        ));
    }
    Ok(lines.join("\n"))
}

impl Sender {
    pub(super) fn report(&self, limit: i64) -> Result<String> {
        let db = self.app.store.database();
        let mut tasks = task::all(&db)?;
        tasks.retain(|task| task.driven.is_none());
        tasks.sort_by(|a, b| a.title.cmp(&b.title));
        let blocks = tasks
            .iter()
            .map(|task| block(task, &run::list(&db, Some(&task.id), limit)?))
            .collect::<Result<Vec<_>>>()?;
        Ok(if blocks.is_empty() {
            "No scheduled task exists.".into()
        } else {
            blocks.join("\n\n")
        })
    }

    pub(super) fn driven_report(&self, limit: i64) -> Result<String> {
        let db = self.app.store.database();
        let mut blocks = Vec::new();
        for task in task::all(&db)? {
            let Some(driven) = &task.driven else {
                continue;
            };
            let runs = run::list(&db, Some(&task.id), limit.max(1))?;
            let state = drive::state(&task, &runs);
            let last: Option<i64> = db.query_row(
                "SELECT max(last_call) FROM schedule_runs WHERE task=?",
                [&task.id],
                |row| row.get(0),
            )?;
            let mut lines = vec![
                format!(
                    "{}   driven   {}   {state}   {}",
                    task.title,
                    task.power.name(),
                    task.id
                ),
                format!(
                    "  conversation: {}   workstream: {}",
                    task.conversation.as_deref().unwrap_or("none yet"),
                    task.workstream.as_deref().context("No workstream")?
                ),
                format!(
                    "  last progress: {}   stall limit: {} min",
                    last.map_or_else(
                        || "none yet".into(),
                        |at| format!("{} (connector call)", time(at))
                    ),
                    driven.stall_minutes
                ),
            ];
            if let Some(finished) = &driven.finished {
                lines.push(format!(
                    "  finished {}: {}",
                    time(finished.at),
                    first_line(finished.statement.as_deref().unwrap_or_default(), 200)
                ));
            }
            if let Some(stopped) = &driven.stopped {
                lines.push(format!(
                    "  stopped {}: {}",
                    time(stopped.at),
                    stopped.reason
                ));
            }
            for record in runs.iter().take(usize::try_from(limit)?) {
                let run = &record.run;
                lines.push(format!(
                    "  {}  {}  {}{}  {} calls\n      {}",
                    time(run.created_at),
                    json!(run.drive)
                        .pointer("/kind")
                        .and_then(Value::as_str)
                        .unwrap_or("message"),
                    json!(run.status).as_str().unwrap_or_default(),
                    run.reason
                        .as_ref()
                        .map_or_else(String::new, |reason| format!(" ({reason})")),
                    record.calls,
                    sentence(record).0
                ));
            }
            lines.push(format!("  next: {}", drive::next(state)));
            blocks.push(lines.join("\n"));
        }
        Ok(if blocks.is_empty() {
            "No driven task exists.".into()
        } else {
            blocks.join("\n\n")
        })
    }

    pub(super) async fn audit(&self, hours: i64) -> Result<Value> {
        let since = now() - hours * 3_600_000;
        let runs = run::since(&self.app.store.database(), since)?;
        let mut rows = Vec::new();
        let mut histories = 0;
        for run in runs {
            let sent = run.sent_at.is_some();
            let (found, detail) = match (&run.account, &run.conversation, &run.message_id) {
                _ if run.temporary => (
                    None,
                    "A Temporary Chat has no readable history. The run record holds its captured evidence.".to_owned(),
                ),
                (Some(account), Some(chat), Some(message)) => {
                    let operation = run.operations.last().context("The run has no operation")?;
                    if histories < HISTORIES {
                        histories += 1;
                        self.holds(account, operation, chat, message).await
                    } else {
                        self.lists(account, operation, chat).await
                    }
                }
                _ => (None, "The run made no send.".to_owned()),
            };
            let agrees = found.map(|found| found == sent);
            let compared = !run.temporary && run.message_id.is_some();
            rows.push(json!({
                "run":run.id,"task":run.task,"scheduledAt":run.scheduled_at,"status":run.status,
                "conversation":run.conversation,"agrees":agrees,"detail":detail,
                "chatgpt":match found {
                    Some(true) => "present",
                    Some(false) => "absent",
                    None if compared => "not_read",
                    None => "not_compared",
                },
            }));
        }
        let differences = rows.iter().filter(|row| row["agrees"] == false).count();
        let unread = rows
            .iter()
            .filter(|row| row["chatgpt"] == "not_read")
            .count();
        Ok(json!({"rows":rows,"differences":differences,"notRead":unread}))
    }

    async fn holds(
        &self,
        account: &str,
        operation: &str,
        chat: &str,
        message: &str,
    ) -> (Option<bool>, String) {
        let path = format!("conversation/{chat}");
        let source = Source::Operation(operation);
        match self
            .fetch_history(account, source, "schedule audit", &path, Class::Detail)
            .await
        {
            Ok(body) => {
                let held = body["mapping"].get(message).is_some();
                (Some(held), "The conversation was read.".into())
            }
            Err(error) => (None, error.to_string()),
        }
    }

    async fn lists(&self, account: &str, operation: &str, chat: &str) -> (Option<bool>, String) {
        let body = json!({"conversation_ids":[chat],"include_full_history":false});
        let read = self
            .management_request(
                account,
                None,
                operation,
                "schedule audit",
                Class::List,
                (
                    reqwest::Method::POST,
                    "conversations/batch".into(),
                    Some(body),
                ),
            )
            .await;
        match read {
            Ok((200, Value::Array(items))) => (
                Some(items.iter().any(|item| item["id"] == chat)),
                "Only the existence of the conversation was read.".into(),
            ),
            Ok((status, _)) => (None, format!("ChatGPT returned HTTP {status}")),
            Err(error) => (None, error),
        }
    }
}
