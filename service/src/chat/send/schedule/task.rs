use super::{Refusal, refuse};
use crate::{
    chat::input::Power,
    isolation::{self, Spec},
};
use anyhow::{Context, Result};
use axum::http::StatusCode;
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use chrono::{DateTime, Local, TimeZone};
use croner::{
    Cron,
    parser::{CronParser, Seconds, Year},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;

pub(super) const MINUTE: i64 = 60_000;
pub(super) const DAY: i64 = 24 * 60 * MINUTE;
const MAX_TASKS: usize = 64;

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Target {
    NewChat,
    SameChat,
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub(super) enum Position {
    Instant,
    Medium,
    High,
    #[serde(rename = "Extra High")]
    ExtraHigh,
    Pro,
}

impl Position {
    pub fn power(self) -> Power {
        match self {
            Self::Instant => Power::Instant,
            Self::Medium => Power::Medium,
            Self::High => Power::High,
            Self::ExtraHigh => Power::ExtraHigh,
            Self::Pro => Power::Pro,
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::Instant => "Instant",
            Self::Medium => "Medium",
            Self::High => "High",
            Self::ExtraHigh => "Extra High",
            Self::Pro => "Pro",
        }
    }

    fn stall(self) -> i64 {
        match self {
            Self::Instant => 3,
            Self::Medium | Self::High | Self::ExtraHigh => 10,
            Self::Pro => 30,
        }
    }
}

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Finished {
    pub at: i64,
    pub statement: Option<String>,
}

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Halted {
    pub at: i64,
    pub reason: String,
    pub facts: Value,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Driven {
    pub continuation: Option<String>,
    pub stall_minutes: i64,
    pub state_files: Vec<String>,
    pub state_command: Option<String>,
    pub reset_minutes: Option<i64>,
    pub no_progress_turns: i64,
    pub finished: Option<Finished>,
    pub stopped: Option<Halted>,
    pub conversations: Vec<String>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Task {
    pub id: String,
    pub revision: String,
    pub title: String,
    pub prompt: String,
    pub schedule: Option<String>,
    pub once_at: Option<i64>,
    pub target: Target,
    pub conversation: Option<String>,
    pub continuation_prompt: Option<String>,
    pub workstream: Option<String>,
    pub power: Position,
    pub model: Option<String>,
    pub workspace: Option<String>,
    #[serde(default)]
    pub isolation: Option<Spec>,
    pub enabled: bool,
    pub driven: Option<Driven>,
    pub created_at: i64,
    pub updated_at: i64,
}

fn given<'de, D: Deserializer<'de>, V: Deserialize<'de>>(
    data: D,
) -> Result<Option<Option<V>>, D::Error> {
    Option::deserialize(data).map(Some)
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub(super) struct TaskInput {
    pub id: Option<String>,
    pub title: Option<String>,
    pub prompt: Option<String>,
    #[serde(deserialize_with = "given")]
    pub schedule: Option<Option<String>>,
    #[serde(deserialize_with = "given")]
    pub once_at: Option<Option<i64>>,
    pub target: Option<Target>,
    #[serde(deserialize_with = "given")]
    pub conversation: Option<Option<String>>,
    #[serde(deserialize_with = "given")]
    pub continuation_prompt: Option<Option<String>>,
    #[serde(deserialize_with = "given")]
    pub workstream: Option<Option<String>>,
    pub power: Option<Position>,
    #[serde(deserialize_with = "given")]
    pub model: Option<Option<String>>,
    #[serde(deserialize_with = "given")]
    pub workspace: Option<Option<String>>,
    #[serde(deserialize_with = "given")]
    pub isolation: Option<Option<Value>>,
    pub enabled: Option<bool>,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub(super) struct DrivenInput {
    pub id: Option<String>,
    pub title: Option<String>,
    pub brief: Option<String>,
    pub workstream: Option<String>,
    #[serde(deserialize_with = "given")]
    pub workspace: Option<Option<String>>,
    #[serde(deserialize_with = "given")]
    pub model: Option<Option<String>>,
    pub power: Option<Position>,
    pub stall_minutes: Option<i64>,
    pub state_files: Option<Vec<String>>,
    #[serde(deserialize_with = "given")]
    pub state_command: Option<Option<String>>,
    #[serde(deserialize_with = "given")]
    pub reset_minutes: Option<Option<i64>>,
    #[serde(deserialize_with = "given")]
    pub continuation: Option<Option<String>>,
    #[serde(deserialize_with = "given")]
    pub conversation: Option<Option<String>>,
    pub enabled: Option<bool>,
}

impl Driven {
    pub fn sources(&self) -> Option<String> {
        let command = self.state_command.as_ref().map(|command| {
            format!("Read the state of the work. Run this command in the workspace: {command}")
        });
        let files = (!self.state_files.is_empty()).then(|| {
            format!(
                "Read these files in the workspace: {}",
                self.state_files.join(", ")
            )
        });
        let parts: Vec<_> = command.into_iter().chain(files).collect();
        (!parts.is_empty()).then(|| parts.join("\n"))
    }
}

impl DrivenInput {
    pub fn split(self, old: Option<&Task>) -> (TaskInput, Driven) {
        let before = old.and_then(|task| task.driven.clone());
        let power = self
            .power
            .or(old.map(|task| task.power))
            .unwrap_or(Position::ExtraHigh);
        let driven = Driven {
            continuation: self
                .continuation
                .unwrap_or_else(|| before.as_ref().and_then(|d| d.continuation.clone())),
            stall_minutes: self
                .stall_minutes
                .or(before.as_ref().map(|d| d.stall_minutes))
                .unwrap_or(power.stall()),
            state_files: self
                .state_files
                .or(before.as_ref().map(|d| d.state_files.clone()))
                .unwrap_or_default(),
            state_command: self
                .state_command
                .unwrap_or_else(|| before.as_ref().and_then(|d| d.state_command.clone())),
            reset_minutes: self
                .reset_minutes
                .unwrap_or_else(|| before.as_ref().and_then(|d| d.reset_minutes)),
            no_progress_turns: before.as_ref().map_or(0, |d| d.no_progress_turns),
            finished: before.as_ref().and_then(|d| d.finished.clone()),
            stopped: before.as_ref().and_then(|d| d.stopped.clone()),
            conversations: before.map_or_else(Vec::new, |d| d.conversations),
        };
        let input = TaskInput {
            id: self.id,
            title: self.title,
            prompt: self.brief,
            target: Some(Target::SameChat),
            conversation: self.conversation,
            workstream: self.workstream.map(Some),
            power: Some(power),
            model: self.model,
            workspace: self.workspace,
            enabled: self.enabled,
            ..TaskInput::default()
        };
        (input, driven)
    }
}

pub(super) fn random(prefix: &str, bytes: usize) -> String {
    let data: [u8; 16] = rand::random();
    format!("{prefix}{}", URL_SAFE_NO_PAD.encode(&data[..bytes]))
}

fn parse(schedule: &str) -> Result<Cron, String> {
    if schedule.split_whitespace().count() != 5 {
        return Err("Use five cron fields: minute hour day-of-month month day-of-week.".into());
    }
    CronParser::builder()
        .seconds(Seconds::Disallowed)
        .year(Year::Disallowed)
        .build()
        .parse(schedule)
        .map_err(|error| format!("The cron expression is not valid: {error}"))
}

fn next_cron(schedule: &str, after: i64) -> Result<i64> {
    let start: DateTime<Local> = Local
        .timestamp_millis_opt(after)
        .single()
        .context("The instant is outside the calendar")?;
    let next = parse(schedule)
        .map_err(anyhow::Error::msg)?
        .find_next_occurrence(&start, false)
        .with_context(|| format!("The schedule {schedule} has no later occurrence."))?;
    Ok(next.timestamp_millis())
}

impl Task {
    pub fn next(&self, after: i64) -> Result<Option<i64>> {
        if let Some(schedule) = &self.schedule {
            return next_cron(schedule, after).map(Some);
        }
        Ok(self
            .once_at
            .map(|at| (at + MINUTE - 1).div_euclid(MINUTE) * MINUTE)
            .filter(|at| *at > after))
    }

    pub fn occurrences(&self, after: i64, until: i64, limit: usize) -> Result<Vec<i64>> {
        let mut found = Vec::new();
        let mut cursor = after;
        while found.len() < limit
            && let Some(next) = self.next(cursor)?
            && next <= until
        {
            found.push(next);
            cursor = next;
        }
        Ok(found)
    }

    pub fn window_end(&self, scheduled: i64) -> Result<i64> {
        self.schedule
            .as_deref()
            .map_or(Ok(scheduled + DAY), |schedule| {
                next_cron(schedule, scheduled)
            })
    }

    fn problems(&self) -> Vec<&'static str> {
        let within = |text: &str, limit: usize| {
            let count = text.encode_utf16().count();
            count > 0 && count <= limit
        };
        let mut found = Vec::new();
        let mut check = |holds: bool, problem: &'static str| {
            if !holds {
                found.push(problem);
            }
        };
        check(within(&self.title, 160), "title: use 1 to 160 characters");
        check(
            within(&self.prompt, 40_000),
            "prompt: use 1 to 40000 characters",
        );
        check(
            self.conversation
                .as_deref()
                .is_none_or(crate::chat::queries::valid_uuid),
            "conversation: use the identifier of a ChatGPT conversation",
        );
        check(
            self.model
                .as_deref()
                .is_none_or(|model| model.ends_with("-pro") == (self.power == Position::Pro)),
            "model: only the power position Pro uses a model whose name ends with -pro",
        );
        match &self.driven {
            None => {
                check(
                    (self.target == Target::SameChat) == self.conversation.is_some(),
                    "task: a same_chat task names its conversation, and a new_chat task names none",
                );
                check(
                    self.schedule.is_none() != self.once_at.is_none(),
                    "task: a task has a schedule or one instant, not the two and not none",
                );
            }
            Some(driven) => {
                check(
                    self.workstream.is_some(),
                    "task: a driven task names its workstream",
                );
                check(
                    (1..=240).contains(&driven.stall_minutes),
                    "stallMinutes: use 1 to 240",
                );
                check(
                    driven
                        .reset_minutes
                        .is_none_or(|minutes| (5..=1440).contains(&minutes)),
                    "resetMinutes: use 5 to 1440",
                );
                check(
                    driven.state_files.len() <= 4
                        && driven.state_files.iter().all(|path| within(path, 512)),
                    "stateFiles: use at most 4 paths of 1 to 512 characters",
                );
                check(
                    driven
                        .state_command
                        .as_deref()
                        .is_none_or(|command| within(command, 2_000)),
                    "stateCommand: use 1 to 2000 characters",
                );
                check(
                    driven
                        .continuation
                        .as_deref()
                        .is_none_or(|text| within(text, 40_000)),
                    "continuation: use 1 to 40000 characters",
                );
            }
        }
        found
    }

    fn holder(&self, tasks: &[Task]) -> Option<String> {
        if self.target != Target::SameChat {
            return None;
        }
        tasks
            .iter()
            .filter(|other| other.id != self.id && other.target == Target::SameChat)
            .find_map(|other| {
                let conversation =
                    self.conversation.is_some() && other.conversation == self.conversation;
                let workstream = self.driven.is_some()
                    && other.driven.is_some()
                    && other.workstream == self.workstream;
                if !conversation && !workstream
                    || self.driven.is_none() && other.driven.is_none()
                {
                    return None;
                }
                let (id, title) = (&other.id, &other.title);
                Some(if other.driven.is_some() {
                    let held = if conversation { "conversation" } else { "workstream" };
                    format!("The driven task {id} (\"{title}\") holds this {held}. One conversation has one driver. Nothing was saved. Disable or delete {id} first.")
                } else {
                    format!("The rack task {id} (\"{title}\") sends to this conversation. One conversation has one driver. Nothing was saved. Delete {id} first.")
                })
            })
    }
}

pub(super) fn all(db: &Connection) -> Result<Vec<Task>> {
    db.prepare("SELECT data FROM schedule_tasks ORDER BY rowid")?
        .query_map([], |row| row.get::<_, String>(0))?
        .map(|data| Ok(serde_json::from_str(&data?)?))
        .collect()
}

pub(super) fn find(db: &Connection, id: &str) -> Result<Option<Task>> {
    db.query_row("SELECT data FROM schedule_tasks WHERE id=?", [id], |row| {
        row.get::<_, String>(0)
    })
    .optional()?
    .map(|data| Ok(serde_json::from_str(&data)?))
    .transpose()
}

pub(super) fn save(db: &Connection, task: &Task) -> Result<()> {
    db.execute(
        "INSERT INTO schedule_tasks(id,data) VALUES(?1,?2)
         ON CONFLICT(id) DO UPDATE SET data=excluded.data",
        params![task.id, serde_json::to_string(task)?],
    )?;
    Ok(())
}

pub(super) fn follow(db: &Connection, id: &str, from: &str, to: &str) -> Result<()> {
    let Some(mut task) = find(db, id)?.filter(|task| task.conversation.as_deref() == Some(from))
    else {
        return Ok(());
    };
    task.conversation = Some(to.to_owned());
    if let Some(driven) = task.driven.as_mut() {
        driven.conversations.push(from.to_owned());
    }
    save(db, &task)
}

pub(super) fn delete(db: &Connection, id: &str) -> Result<bool> {
    Ok(db.execute("DELETE FROM schedule_tasks WHERE id=?", [id])? == 1)
}

pub(super) fn enable(db: &Connection, id: &str, enabled: bool, now: i64) -> Result<bool> {
    let Some(mut task) = find(db, id)? else {
        return Ok(false);
    };
    task.enabled = enabled;
    task.updated_at = now;
    task.revision = random("rv_", 8);
    if let Some(driven) = task.driven.as_mut().filter(|_| enabled) {
        driven.stopped = None;
        driven.finished = None;
        driven.no_progress_turns = 0;
    }
    save(db, &task)?;
    Ok(true)
}

pub(super) fn set(
    db: &Connection,
    input: TaskInput,
    driven: Option<Driven>,
    now: i64,
) -> Result<Task, Refusal> {
    let tasks = all(db)?;
    let old = input
        .id
        .as_ref()
        .and_then(|id| tasks.iter().find(|task| task.id == *id));
    if let Some(id) = input.id.as_ref().filter(|_| old.is_none()) {
        return Err(refuse(
            StatusCode::NOT_FOUND,
            "TASK_NOT_FOUND",
            format!("No task has the id {id}."),
        ));
    }
    if old.is_none() && tasks.len() >= MAX_TASKS {
        return Err(refuse(
            StatusCode::CONFLICT,
            "TASK_LIMIT",
            format!(
                "No more than {MAX_TASKS} configured scheduled tasks can exist. Delete one first."
            ),
        ));
    }
    let text = |value: Option<String>, kept: Option<&String>| {
        value
            .or_else(|| kept.cloned())
            .unwrap_or_default()
            .trim()
            .to_owned()
    };
    let replaces = |value: &Option<Option<String>>| value.as_ref().is_some_and(Option::is_some);
    let instant = input.once_at.is_some_and(|at| at.is_some());
    let cron = replaces(&input.schedule);
    let task = Task {
        id: old.map_or_else(|| random("rt_", 9), |task| task.id.clone()),
        revision: random("rv_", 8),
        title: text(input.title, old.map(|task| &task.title)),
        prompt: text(input.prompt, old.map(|task| &task.prompt)),
        schedule: match input.schedule {
            Some(schedule) => schedule.map(|text| text.trim().to_owned()),
            None if instant => None,
            None => old.and_then(|task| task.schedule.clone()),
        },
        once_at: match input.once_at {
            Some(at) => at,
            None if cron => None,
            None => old.and_then(|task| task.once_at),
        },
        target: input
            .target
            .or(old.map(|task| task.target))
            .unwrap_or(Target::NewChat),
        conversation: input
            .conversation
            .unwrap_or_else(|| old.and_then(|task| task.conversation.clone())),
        continuation_prompt: input
            .continuation_prompt
            .unwrap_or_else(|| old.and_then(|task| task.continuation_prompt.clone())),
        workstream: input
            .workstream
            .unwrap_or_else(|| old.and_then(|task| task.workstream.clone())),
        power: input
            .power
            .or(old.map(|task| task.power))
            .unwrap_or(Position::ExtraHigh),
        model: input
            .model
            .unwrap_or_else(|| old.and_then(|task| task.model.clone())),
        workspace: input
            .workspace
            .unwrap_or_else(|| old.and_then(|task| task.workspace.clone())),
        isolation: match input.isolation {
            Some(value) => value.map(serde_json::from_value).transpose()?,
            None => old.and_then(|task| task.isolation.clone()),
        },
        enabled: input
            .enabled
            .or(old.map(|task| task.enabled))
            .unwrap_or(true),
        driven,
        created_at: old.map_or(now, |task| task.created_at),
        updated_at: now,
    };
    isolation::exclusive(task.workspace.is_some(), task.isolation.is_some())?;
    if task.isolation.is_some() && task.target == Target::SameChat {
        isolation::fault::<()>(
            "invalid_isolation_spec",
            "isolation needs the target new_chat",
        )?;
    }
    let problems = task.problems();
    if !problems.is_empty() {
        return Err(refuse(
            StatusCode::CONFLICT,
            "TASK_INVALID",
            problems.join("; "),
        ));
    }
    if let Some(schedule) = &task.schedule {
        next_cron(schedule, now)
            .map_err(|error| refuse(StatusCode::CONFLICT, "SCHEDULE_INVALID", error.to_string()))?;
    }
    if let Some(message) = task.holder(&tasks) {
        return Err(refuse(StatusCode::CONFLICT, "CONVERSATION_HELD", message));
    }
    save(db, &task)?;
    Ok(task)
}

pub(super) fn last_signal(db: &Connection) -> Result<Option<i64>> {
    Ok(db
        .query_row("SELECT last FROM schedule_clock", [], |row| row.get(0))
        .optional()?)
}
