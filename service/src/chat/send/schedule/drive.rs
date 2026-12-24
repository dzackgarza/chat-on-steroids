use super::{
    run::{self, Record, Run, Status},
    task::{self, Finished, Halted, Task},
};
use crate::chat::send::{Sender, now};
use anyhow::{Context, Result};
use rusqlite::{Connection, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{sync::Arc, time::Duration};

const GLANCE: Duration = Duration::from_secs(10);
const COMMAND: Duration = Duration::from_secs(150);
const SHOWN: usize = 12_000;

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Kind {
    Opening,
    Continuation,
    CarryOver,
}

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Drive {
    pub kind: Kind,
    pub evidence: Value,
}

pub(super) fn state(task: &Task, runs: &[Record]) -> &'static str {
    let Some(driven) = &task.driven else {
        return "disabled";
    };
    if !task.enabled {
        return "disabled";
    }
    if driven.finished.is_some() {
        return "finished";
    }
    if driven.stopped.is_some() {
        return "stopped";
    }
    let Some(last) = runs.first().map(|record| &record.run) else {
        return if task.conversation.is_none() {
            "opening"
        } else {
            "turn_ended"
        };
    };
    if last.replacing()
        && matches!(
            last.status,
            Status::Waiting | Status::Sending | Status::Unresolved
        )
    {
        return "carrying_over";
    }
    let opens = last
        .drive
        .as_ref()
        .is_some_and(|drive| drive.kind == Kind::Opening);
    match last.status {
        Status::Scheduled | Status::Waiting | Status::Sending | Status::Unresolved => {
            if opens {
                "opening"
            } else {
                "driving"
            }
        }
        Status::Sent | Status::Working => "turn_running",
        _ => "turn_ended",
    }
}

pub(super) fn next(state: &str) -> &'static str {
    match state {
        "disabled" => "none: the task is disabled",
        "finished" => "none: the model declared the work finished",
        "stopped" => "none: the task is stopped; enable it to drive again",
        "opening" => "the opening drive reaches the conversation",
        "carrying_over" => "the message of the replacement reaches a new conversation",
        "driving" => "the drive reaches the chat",
        "turn_running" => "the service waits for the turn to end",
        _ => {
            "the service sends the next drive, unless the execution is paused or the last result is not known"
        }
    }
}

fn close(db: &Connection, task: &mut Task, last: &Run, statement: Option<String>) -> Result<()> {
    let at = now();
    if let Some(driven) = task.driven.as_mut() {
        if statement.is_some() {
            driven.finished = Some(Finished { at, statement });
        } else {
            driven.stopped = Some(Halted {
                at,
                reason: "assignment_parked".into(),
                facts: json!({"after":last.id,"turnResult":last.turn_result}),
            });
        }
    }
    task::save(db, task)
}

fn decide(db: &Connection, task: &mut Task) -> Result<Option<Drive>> {
    let Some(driven) = &task.driven else {
        return Ok(None);
    };
    if !task.enabled || driven.finished.is_some() || driven.stopped.is_some() {
        return Ok(None);
    }
    let drive = |kind, evidence| Ok(Some(Drive { kind, evidence }));
    let mut last = None;
    for record in run::list(db, Some(&task.id), run::KEPT)? {
        if record.live {
            return Ok(None);
        }
        match record.run.status {
            Status::NotSent | Status::Missed | Status::Skipped
                if record.run.revision != task.revision => {}
            _ => {
                last = Some(record);
                break;
            }
        }
    }
    let phase = run::phase(db, task.workstream.as_deref())?;
    if phase.as_deref() == Some("paused") {
        return Ok(None);
    }
    let Some(last) = last else {
        return match &task.conversation {
            None => drive(Kind::Opening, json!({})),
            Some(chat) => drive(Kind::Continuation, json!({"adopted":chat})),
        };
    };
    let run = &last.run;
    let renewed = run.finished_at.is_none_or(|at| at < task.updated_at);
    if run.status != Status::Finished {
        return Ok(None);
    }
    let after = json!({"after":run.id});
    if let Some(statement) = run::statement(db, &last)? {
        if renewed {
            return drive(Kind::Opening, after);
        }
        close(db, task, run, Some(statement))?;
        return Ok(None);
    }
    if phase.as_deref() == Some("stopped") || run.ended_by.as_deref() == Some("stop") && !renewed {
        close(db, task, run, None)?;
        return Ok(None);
    }
    if renewed || run.turn_result.as_deref() == Some("completed") {
        return drive(Kind::Continuation, after);
    }
    Ok(None)
}

pub(super) fn text(task: &Task, drive: &Drive, claim: &str, state: Option<&str>) -> String {
    let continuation = task
        .driven
        .as_ref()
        .and_then(|driven| driven.continuation.as_deref());
    match drive.kind {
        Kind::Opening => [Some(claim), Some(&task.prompt), state]
            .into_iter()
            .flatten()
            .collect::<Vec<_>>()
            .join("\n\n"),
        Kind::Continuation if drive.evidence["adopted"].is_string() => task.prompt.clone(),
        Kind::Continuation | Kind::CarryOver => continuation
            .unwrap_or("Continue the assigned work.")
            .to_owned(),
    }
}

impl Sender {
    pub(super) fn examine(self: &Arc<Self>, id: &str) -> Result<Value> {
        let (made, state) = {
            let mut db = self.app.store.database();
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let Some(mut task) = task::find(&tx, id)? else {
                return Ok(json!({"state":"disabled"}));
            };
            let made = match decide(&tx, &mut task)? {
                Some(drive) => {
                    let at = now();
                    run::create(&tx, &task, at, true, at, Some(drive))?
                }
                None => None,
            };
            let state = state(&task, &run::list(&tx, Some(id), 1)?);
            tx.commit()?;
            (made, state)
        };
        let mut examined = json!({"state":state});
        if let Some(made) = made {
            examined["run"] = json!(made.id);
            self.begin(&made);
        }
        Ok(examined)
    }

    pub(in crate::chat::send) async fn drive(self: Arc<Self>) {
        let mut changes = self.changed.subscribe();
        loop {
            changes.borrow_and_update();
            let tasks = task::all(&self.app.store.database());
            let examined = tasks.and_then(|tasks| {
                tasks
                    .iter()
                    .filter(|task| task.driven.is_some())
                    .try_for_each(|task| self.examine(&task.id).map(drop))
            });
            if let Err(error) = examined {
                self.app.log(&format!("Driven tasks: {error:#}"));
            }
            tokio::select! {
                _ = self.app.shutdown.cancelled() => return,
                _ = changes.changed() => (),
                _ = tokio::time::sleep(GLANCE) => (),
            }
        }
    }

    pub(super) async fn work_state(&self, task: &Task) -> Result<Option<String>> {
        let Some((command, workspace)) = task
            .driven
            .as_ref()
            .and_then(|driven| driven.state_command.as_deref())
            .zip(task.workspace.as_deref())
        else {
            return Ok(None);
        };
        let folder = super::folder(&self.app.config(), workspace)?;
        let started = tokio::process::Command::new("bash")
            .args(["-lc", command])
            .current_dir(folder)
            .stdin(std::process::Stdio::null())
            .kill_on_drop(true)
            .output();
        let (output, status) = match tokio::time::timeout(COMMAND, started).await {
            Err(_) => (
                String::new(),
                format!("it did not end within {} s", COMMAND.as_secs()),
            ),
            Ok(ended) => {
                let ended = ended.context("The state command did not start")?;
                let mut output = String::from_utf8_lossy(&ended.stdout).into_owned();
                output.push_str(&String::from_utf8_lossy(&ended.stderr));
                let code = ended.status.code();
                let code = code.map_or_else(|| "unknown".into(), |code| code.to_string());
                (output, format!("exit {code}"))
            }
        };
        let mut shown: String = output.chars().take(SHOWN).collect();
        if shown.len() < output.len() {
            shown.push_str(&format!("\n[cut at {SHOWN} characters]"));
        }
        Ok(Some(format!(
            "The state of the work now, from `{command}` in {workspace} ({status}):\n\n{}",
            shown.trim_end()
        )))
    }
}
