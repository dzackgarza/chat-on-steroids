mod drive;
mod report;
mod run;
mod task;
mod timer;
pub(super) use run::{authorize, stopped, stopping};
pub(super) use timer::Timer;

use super::{Sender, authorized, mutation::Mutation, now, session};
use crate::{App, config::Config, isolation, mcp::valid_name};
use anyhow::{Context, Result};
use axum::{
    Json, Router,
    body::Bytes,
    extract::{Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::{get, post},
};
use serde::{Deserialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::{path::PathBuf, sync::Arc};
use task::{MINUTE, Task};

const LISTED: i64 = 10;

pub(crate) struct Refusal {
    status: StatusCode,
    body: Value,
}

type Reply = Result<Json<Value>, Refusal>;

fn refuse(status: StatusCode, code: &'static str, message: impl Into<String>) -> Refusal {
    Refusal {
        status,
        body: json!({"error":message.into(),"code":code}),
    }
}

impl IntoResponse for Refusal {
    fn into_response(self) -> Response {
        (self.status, Json(self.body)).into_response()
    }
}

impl<E: Into<anyhow::Error>> From<E> for Refusal {
    fn from(error: E) -> Self {
        let error = error.into();
        if let Some(fault) = error.downcast_ref::<isolation::Fault>() {
            return Refusal {
                status: fault.status(),
                body: json!({"error":fault.code,"message":fault.to_string()}),
            };
        }
        refuse(
            StatusCode::INSUFFICIENT_STORAGE,
            "RECORDS_UNAVAILABLE",
            format!("{error:#}"),
        )
    }
}

fn parsed<T: DeserializeOwned>(body: &Bytes) -> Result<T, Refusal> {
    serde_json::from_slice(body).map_err(|error| {
        refuse(
            StatusCode::BAD_REQUEST,
            "BODY_INVALID",
            format!("The body is not valid: {error}."),
        )
    })
}

fn sender(app: &App) -> Result<Arc<Sender>, Refusal> {
    app.sender
        .get()
        .and_then(std::sync::Weak::upgrade)
        .ok_or_else(|| {
            refuse(
                StatusCode::SERVICE_UNAVAILABLE,
                "CHAT_UNAVAILABLE",
                "The private chat service did not start.",
            )
        })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Named {
    id: String,
}

pub(crate) fn router() -> Router<Arc<App>> {
    Router::new()
        .route("/workstreams/start", post(open))
        .route("/workstreams/cleanup-isolation", post(cleanup))
        .route("/recurring-tasks", get(tasks))
        .route("/recurring-tasks/runs", get(runs))
        .route("/recurring-tasks/run", get(run).post(start))
        .route("/recurring-tasks/report", get(report))
        .route("/recurring-tasks/audit", get(audit))
        .route("/recurring-tasks/tick", post(tick))
        .route("/recurring-tasks/stop", post(stop))
        .route("/recurring-tasks/archive", post(archive))
        .route("/recurring-tasks/set", post(set))
        .route("/recurring-tasks/enable", post(enable))
        .route("/recurring-tasks/disable", post(disable))
        .route("/recurring-tasks/delete", post(delete))
        .route("/workstreams/replace", post(replace))
        .route("/driven-tasks", get(driven))
        .route("/driven-tasks/report", get(driven_report))
        .route("/driven-tasks/set", post(set_driven))
        .route("/driven-tasks/stop", post(stop_driven))
        .route("/driven-tasks/enable", post(enable_driven))
        .route("/driven-tasks/disable", post(disable_driven))
        .route("/driven-tasks/delete", post(delete_driven))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Assignment {
    id: String,
    #[serde(default)]
    context: String,
    workspace: Option<String>,
    isolation: Option<Value>,
}

async fn open(
    State(app): State<Arc<App>>,
    body: Bytes,
) -> Result<(StatusCode, Json<Value>), Refusal> {
    let sender = sender(&app)?;
    let Assignment {
        id,
        context,
        workspace,
        isolation: wanted,
    } = parsed(&body)?;
    if !valid_name(&id) {
        return Err(refuse(
            StatusCode::BAD_REQUEST,
            "WORKSTREAM_INVALID",
            "Use a workstream name of 1 to 128 letters, digits, dots, underscores or hyphens starting with a letter or digit.",
        ));
    }
    if context.is_empty() || context.encode_utf16().count() > 40_000 {
        isolation::fault::<()>(
            "context_required_max_40000",
            "use a context of 1 to 40000 characters",
        )?;
    }
    isolation::exclusive(workspace.is_some(), wanted.is_some())?;
    if let Some(workspace) = &workspace {
        approved(&app, workspace)?;
    }
    let spec = wanted
        .map(|value| isolation::check(&app.config(), &value))
        .transpose()?;
    let account = session()
        .and_then(|session| authorized(&session.account_id).map(|_| session.account_id))
        .map_err(|error| anyhow::anyhow!("ChatGPT sign-in required: {error:?}"))?;
    let isolated = spec.is_some();
    if let Some(spec) = spec {
        let (app, id) = (app.clone(), id.clone());
        tokio::task::spawn_blocking(move || isolation::provision(&app, &spec, &id, None)).await??;
    }
    let opened = sender.start(&account, &id, workspace.as_deref(), &context, isolated);
    if isolated && let Err(error) = &opened {
        let code = error
            .downcast_ref::<isolation::Fault>()
            .map_or("RECORDS_UNAVAILABLE", |fault| fault.code);
        isolation::discard(&app, &id, code)?;
    }
    let opened = opened?;
    app.notify();
    Ok((StatusCode::ACCEPTED, Json(opened)))
}

async fn cleanup(
    State(app): State<Arc<App>>,
    body: Bytes,
) -> Result<(StatusCode, Json<Value>), Refusal> {
    let Named { id } = parsed(&body)?;
    let (status, answer) =
        tokio::task::spawn_blocking(move || isolation::cleanup(&app, &id)).await??;
    Ok((status, Json(answer)))
}

async fn tasks(State(app): State<Arc<App>>) -> Reply {
    let sender = sender(&app)?;
    let timer = sender.timer_status().await?;
    Ok(Json(json!({"timer":timer,"tasks":sender.scheduled()?})))
}

#[derive(Deserialize)]
struct Selection {
    task: Option<String>,
    limit: Option<i64>,
}

async fn runs(State(app): State<Arc<App>>, Query(selection): Query<Selection>) -> Reply {
    let sender = sender(&app)?;
    let limit = selection.limit.unwrap_or(20);
    let found = run::list(&app.store.database(), selection.task.as_deref(), limit)?;
    let shown = found
        .iter()
        .map(|record| sender.shown(record))
        .collect::<Result<Vec<_>>>()?;
    Ok(Json(json!({"runs":shown})))
}

async fn run(State(app): State<Arc<App>>, Query(named): Query<Named>) -> Reply {
    let sender = sender(&app)?;
    let record = made(&app, &named.id)?;
    let evidence = run::events(&app.store.database(), &named.id)?;
    Ok(Json(
        json!({"run":sender.shown(&record)?,"evidence":evidence}),
    ))
}

fn made(app: &App, id: &str) -> Result<run::Record, Refusal> {
    run::find(&app.store.database(), id)?.ok_or_else(|| {
        refuse(
            StatusCode::NOT_FOUND,
            "RUN_NOT_FOUND",
            "No run has that id.",
        )
    })
}

#[derive(Deserialize)]
struct Shown {
    runs: Option<i64>,
    drives: Option<i64>,
    hours: Option<i64>,
}

async fn report(State(app): State<Arc<App>>, Query(shown): Query<Shown>) -> Reply {
    let text = sender(&app)?.report(shown.runs.unwrap_or(8))?;
    Ok(Json(json!({"text":text})))
}

async fn audit(State(app): State<Arc<App>>, Query(shown): Query<Shown>) -> Reply {
    Ok(Json(sender(&app)?.audit(shown.hours.unwrap_or(24)).await?))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Chosen {
    run: String,
}

async fn stop(State(app): State<Arc<App>>, body: Bytes) -> Reply {
    let sender = sender(&app)?;
    let Chosen { run } = parsed(&body)?;
    let record = made(&app, &run)?;
    if !record.live {
        return Err(refuse(
            StatusCode::CONFLICT,
            "RUN_ENDED",
            "The run is at an end. Nothing was stopped.",
        ));
    }
    Ok(Json(
        json!({"outcome":sender.stop_run(&record.run.id).await?}),
    ))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Execution {
    execution_reference: String,
    generation: i64,
}

async fn replace(
    State(app): State<Arc<App>>,
    body: Bytes,
) -> Result<(StatusCode, Json<Value>), Refusal> {
    let sender = sender(&app)?;
    let Execution {
        execution_reference,
        generation,
    } = parsed(&body)?;
    let made = sender
        .renew_run(&execution_reference, generation)?
        .map_err(|message| refuse(StatusCode::CONFLICT, "NOT_REPLACED", message))?;
    Ok((StatusCode::ACCEPTED, Json(made)))
}

async fn archive(State(app): State<Arc<App>>, body: Bytes) -> Reply {
    let sender = sender(&app)?;
    let Chosen { run } = parsed(&body)?;
    let run = made(&app, &run)?.run;
    let Some((account, chat)) = run.account.zip(run.conversation).filter(|_| !run.temporary) else {
        return Err(refuse(
            StatusCode::CONFLICT,
            "RUN_HAS_NO_CHAT",
            "The run has no ordinary conversation.",
        ));
    };
    let receipt = sender
        .mutate(&account, Mutation::archive(chat))
        .await
        .map_err(|error| anyhow::anyhow!("{error:?}"))?;
    Ok(Json(json!({"receipt":receipt})))
}

async fn start(State(app): State<Arc<App>>, body: Bytes) -> Reply {
    let sender = sender(&app)?;
    let Named { id } = parsed(&body)?;
    let made = {
        let mut db = app.store.database();
        let tx = db.transaction()?;
        let task = task::find(&tx, &id)?
            .filter(|task| task.driven.is_none())
            .ok_or_else(|| missing(&id))?;
        let at = now();
        let made = run::create(&tx, &task, at, true, at, None)?;
        tx.commit()?;
        made
    };
    let made = made.ok_or_else(|| {
        refuse(
            StatusCode::CONFLICT,
            "RUN_EXISTS",
            "The task already has a run of this instant.",
        )
    })?;
    sender.begin(&made);
    let record = self::made(&app, &made.id)?;
    Ok(Json(json!({"run":sender.shown(&record)?})))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Signal {
    scheduled_at: Option<i64>,
}

async fn tick(State(app): State<Arc<App>>, body: Bytes) -> Reply {
    let sender = sender(&app)?;
    let signal: Signal = parsed(&body)?;
    let made = sender.tick(signal.scheduled_at.unwrap_or_else(now))?;
    Ok(Json(json!({"runs":made})))
}

fn missing(id: &str) -> Refusal {
    refuse(
        StatusCode::NOT_FOUND,
        "TASK_NOT_FOUND",
        format!("No task has the id {id}."),
    )
}

async fn set(State(app): State<Arc<App>>, body: Bytes) -> Reply {
    let sender = sender(&app)?;
    let mut input: task::TaskInput = parsed(&body)?;
    if let Some(Some(workspace)) = &input.workspace {
        approved(&app, workspace)?;
    }
    if let Some(Some(value)) = &mut input.isolation {
        *value = serde_json::to_value(isolation::check(&app.config(), value)?)?;
    }
    let task = {
        let mut db = app.store.database();
        let tx = db.transaction()?;
        if let Some(id) = &input.id
            && task::find(&tx, id)?.is_some_and(|task| task.driven.is_some())
        {
            return Err(refuse(
                StatusCode::CONFLICT,
                "TASK_DRIVEN",
                "A continually driven task is set up with /driven-tasks/set, not with this route. Nothing was saved.",
            ));
        }
        let task = task::set(&tx, input, None, now())?;
        tx.commit()?;
        task
    };
    sender.tasks_changed().await?;
    Ok(Json(
        json!({"task":task,"timer":sender.timer_status().await?}),
    ))
}

async fn enable(State(app): State<Arc<App>>, body: Bytes) -> Reply {
    change(&app, &body, "enable", false).await
}

async fn disable(State(app): State<Arc<App>>, body: Bytes) -> Reply {
    change(&app, &body, "disable", false).await
}

async fn delete(State(app): State<Arc<App>>, body: Bytes) -> Reply {
    change(&app, &body, "delete", false).await
}

#[derive(Deserialize)]
struct Drives {
    drives: Option<i64>,
}

async fn driven(State(app): State<Arc<App>>, Query(shown): Query<Drives>) -> Reply {
    let sender = sender(&app)?;
    let tasks = task::all(&app.store.database())?;
    let shown = tasks
        .iter()
        .filter(|task| task.driven.is_some())
        .map(|task| {
            let limit = shown.drives.unwrap_or(5).max(1);
            let runs = run::list(&app.store.database(), Some(&task.id), limit)?;
            let drives = runs
                .iter()
                .map(|record| sender.shown(record))
                .collect::<Result<Vec<_>>>()?;
            Ok(json!({"task":task,"state":drive::state(task, &runs),"drives":drives}))
        })
        .collect::<Result<Vec<_>>>()?;
    Ok(Json(json!({"tasks":shown})))
}

async fn driven_report(State(app): State<Arc<App>>, Query(shown): Query<Shown>) -> Reply {
    let text = sender(&app)?.driven_report(shown.drives.unwrap_or(5))?;
    Ok(Json(json!({"text":text})))
}

async fn set_driven(State(app): State<Arc<App>>, body: Bytes) -> Reply {
    let sender = sender(&app)?;
    let input: task::DrivenInput = parsed(&body)?;
    if let Some(Some(workspace)) = &input.workspace {
        approved(&app, workspace)?;
    }
    let task = {
        let mut db = app.store.database();
        let tx = db.transaction()?;
        let old = match &input.id {
            Some(id) => Some(held(&tx, id)?),
            None => None,
        };
        let (input, driven) = input.split(old.as_ref());
        let task = task::set(&tx, input, Some(driven), now())?;
        tx.commit()?;
        task
    };
    sender.tasks_changed().await?;
    let examined = sender.examine(&task.id)?;
    Ok(Json(json!({"task":task,"examined":examined})))
}

fn held(db: &rusqlite::Connection, id: &str) -> Result<Task, Refusal> {
    task::find(db, id)?
        .filter(|task| task.driven.is_some())
        .ok_or_else(|| {
            refuse(
                StatusCode::NOT_FOUND,
                "TASK_NOT_FOUND",
                format!("No driven task has the id {id}."),
            )
        })
}

async fn stop_driven(State(app): State<Arc<App>>, body: Bytes) -> Reply {
    let sender = sender(&app)?;
    let Named { id } = parsed(&body)?;
    let last = {
        let db = app.store.database();
        held(&db, &id)?;
        run::list(&db, Some(&id), 1)?.pop()
    };
    let Some(record) = last.filter(|record| record.live) else {
        return Err(refuse(
            StatusCode::CONFLICT,
            "RUN_ENDED",
            "The task has no open turn. Nothing was stopped.",
        ));
    };
    Ok(Json(
        json!({"outcome":sender.stop_run(&record.run.id).await?}),
    ))
}

async fn enable_driven(State(app): State<Arc<App>>, body: Bytes) -> Reply {
    change(&app, &body, "enable", true).await
}

async fn disable_driven(State(app): State<Arc<App>>, body: Bytes) -> Reply {
    change(&app, &body, "disable", true).await
}

async fn delete_driven(State(app): State<Arc<App>>, body: Bytes) -> Reply {
    change(&app, &body, "delete", true).await
}

async fn change(app: &App, body: &Bytes, action: &str, driven: bool) -> Reply {
    let sender = sender(app)?;
    let Named { id } = parsed(body)?;
    let changed = {
        let mut db = app.store.database();
        let tx = db.transaction()?;
        if driven {
            held(&tx, &id)?;
        } else if task::find(&tx, &id)?.is_some_and(|task| task.driven.is_some()) {
            return Err(refuse(
                StatusCode::CONFLICT,
                "TASK_DRIVEN",
                format!(
                    "{id} is a continually driven task. Use /driven-tasks/{action} for it. Nothing was changed."
                ),
            ));
        }
        let changed = match action {
            "delete" => task::delete(&tx, &id)?,
            _ => task::enable(&tx, &id, action == "enable", now())?,
        };
        tx.commit()?;
        changed
    };
    if !changed {
        return Err(missing(&id));
    }
    sender.tasks_changed().await?;
    Ok(Json(json!({"changed":true})))
}

fn chosen(config: &Config, workspace: Option<&str>) -> Result<PathBuf> {
    let root = config.roots().into_iter().next();
    let workspace = workspace
        .map(str::to_owned)
        .or(root)
        .context("No approved folder is configured")?;
    folder(config, &workspace)
}

fn folder(config: &Config, workspace: &str) -> Result<PathBuf> {
    Ok(config.workspace(&config.locate(workspace, None)?)?.path)
}

fn approved(app: &App, workspace: &str) -> Result<(), Refusal> {
    folder(&app.config(), workspace).map_err(|error| {
        refuse(
            StatusCode::BAD_REQUEST,
            "WORKSPACE_REFUSED",
            format!("The workspace is not usable: {error}"),
        )
    })?;
    Ok(())
}

impl Sender {
    async fn timer_status(&self) -> Result<Value> {
        let timer = self.timer.lock().await.clone();
        let last = task::last_signal(&self.app.store.database())?;
        Ok(
            json!({"installed":timer.installed,"error":timer.error,"lastSignalAt":last,
            "stopped":last.is_some_and(|last| now() - last > 3 * MINUTE)}),
        )
    }

    pub(super) async fn tasks_changed(&self) -> Result<()> {
        let mut timer = self.timer.lock().await;
        let wanted = task::all(&self.app.store.database())?
            .iter()
            .any(|task| task.enabled && task.driven.is_none());
        *timer = timer::sync(&self.app.profile.join("state"), wanted).await;
        self.changed.send_modify(|revision| *revision += 1);
        Ok(())
    }

    fn scheduled(&self) -> Result<Vec<Value>> {
        let mut tasks: Vec<Task> = task::all(&self.app.store.database())?
            .into_iter()
            .filter(|task| task.driven.is_none())
            .collect();
        tasks.sort_by(|a, b| a.title.cmp(&b.title));
        tasks
            .into_iter()
            .map(|task| {
                let next = if task.enabled {
                    task.next(now())?
                } else {
                    None
                };
                let found = run::list(&self.app.store.database(), Some(&task.id), LISTED)?;
                let runs = found
                    .iter()
                    .map(|record| {
                        let (sentence, next) = report::sentence(record);
                        let mut shown = self.shown(record)?;
                        shown["sentence"] = json!(sentence);
                        shown["next"] = json!(next);
                        Ok(shown)
                    })
                    .collect::<Result<Vec<_>>>()?;
                Ok(json!({"task":task,"nextAt":next,"runs":runs}))
            })
            .collect()
    }
}
