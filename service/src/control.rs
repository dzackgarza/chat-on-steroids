use crate::{
    App,
    config::{self, Config, capabilities},
    history::{self, Failure},
    store::Change,
};
use anyhow::{Context, Result, ensure};
use axum::{
    Json, Router,
    extract::{Query, Request, State},
    http::{StatusCode, header},
    middleware::{self, Next},
    response::{
        IntoResponse, Response, Sse,
        sse::{Event, KeepAlive},
    },
    routing::{get, post},
};
use serde::Deserialize;
use serde_json::{Map, Value, json};
use std::{convert::Infallible, path::PathBuf, sync::Arc, time::Duration};
use subtle::ConstantTimeEq;

type Reply = Result<Json<Value>, ControlError>;

struct ControlError(StatusCode, anyhow::Error);

impl ControlError {
    fn invalid(error: anyhow::Error) -> Self {
        Self(StatusCode::BAD_REQUEST, error)
    }
}

impl From<anyhow::Error> for ControlError {
    fn from(error: anyhow::Error) -> Self {
        Self(StatusCode::INTERNAL_SERVER_ERROR, error)
    }
}

impl From<Failure> for ControlError {
    fn from(failure: Failure) -> Self {
        let status = match failure {
            Failure::Refused(_) => StatusCode::BAD_REQUEST,
            Failure::Unavailable(_) => StatusCode::SERVICE_UNAVAILABLE,
        };
        Self(status, anyhow::anyhow!("{failure}"))
    }
}

impl IntoResponse for ControlError {
    fn into_response(self) -> Response {
        (self.0, Json(json!({"error":self.1.to_string()}))).into_response()
    }
}

pub(crate) fn router(app: Arc<App>, bearer: String) -> Router {
    let owner = Router::new()
        .route("/state", get(state))
        .route("/events", get(events))
        .route("/workstreams", get(workstreams))
        .route("/workstreams/commands", get(commands))
        .route("/workstreams/pause", post(pause))
        .route("/workstreams/stop", post(stop))
        .route("/workstreams/resume", post(resume))
        .route("/workstreams/permissions", post(permissions))
        .route("/diagnostics", get(diagnostics))
        .route("/logs", get(logs))
        .route("/sessions", get(sessions))
        .route("/sessions/events", get(session_events))
        .route("/sessions/delete", post(delete_session))
        .route("/sessions/asset", get(session_asset))
        .route("/settings", post(settings))
        .route("/roots/add", post(add_root))
        .route("/roots/rename", post(rename_root))
        .route("/roots/remove", post(remove_root))
        .route("/secret", post(secret))
        .route("/connection/connect", post(connect))
        .route("/connection/disconnect", post(disconnect))
        .merge(crate::chat::schedule::router())
        .route_layer(middleware::from_fn_with_state(bearer, authorize));
    Router::new()
        .route("/hello", get(hello))
        .merge(owner)
        .with_state(app)
}

async fn authorize(State(bearer): State<String>, request: Request, next: Next) -> Response {
    let authorized = request
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|header| header.to_str().ok())
        .and_then(|header| header.strip_prefix("Bearer "))
        .is_some_and(|token| {
            !token.is_empty() && bool::from(token.as_bytes().ct_eq(bearer.as_bytes()))
        });
    if authorized {
        return next.run(request).await;
    }
    (
        StatusCode::UNAUTHORIZED,
        Json(json!({"error":"unauthorised"})),
    )
        .into_response()
}

async fn hello() -> Json<Value> {
    Json(json!({"app":"chat-on-steroids","version":env!("CARGO_PKG_VERSION")}))
}

fn snapshot(app: &App) -> Result<Value> {
    let config = app.config().view();
    let key = config::secret(&app.profile)?;
    Ok(
        json!({"pid":std::process::id(),"config":config,"status":app.connection(),"hasApiKey":key.is_some(),
            "recording":app.recording.state(config["sessions"]["record"]==true)}),
    )
}

async fn state(State(app): State<Arc<App>>) -> Reply {
    Ok(Json(snapshot(&app)?))
}

async fn workstreams(State(app): State<Arc<App>>) -> Reply {
    let config = app.config();
    let capabilities: Map<String, Value> = capabilities()
        .map(|cap| (cap.to_owned(), Value::Bool(config.allows(cap))))
        .collect();
    Ok(Json(
        json!({"workstreams":app.store.workstreams(&config)?,"capabilities":capabilities,
        "connectorSchema":app.schema.read().clone(),"desktopSchema":app.desktop_schema.read().clone()}),
    ))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ExecutionTarget {
    execution_reference: String,
    generation: i64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Permissions {
    execution_reference: String,
    generation: i64,
    disabled: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Commands {
    execution_reference: String,
    generation: i64,
    session_id: Option<i64>,
}

async fn commands(State(app): State<Arc<App>>, Query(input): Query<Commands>) -> Reply {
    let rows = app
        .store
        .commands(
            &input.execution_reference,
            input.generation,
            input.session_id,
        )?
        .ok_or_else(|| {
            ControlError(
                StatusCode::CONFLICT,
                anyhow::anyhow!(
                    "No matching execution and generation. Refresh the workstream list."
                ),
            )
        })?;
    if input.session_id.is_some() && rows.is_empty() {
        return Err(ControlError(
            StatusCode::NOT_FOUND,
            anyhow::anyhow!("No such command in this execution."),
        ));
    }
    Ok(Json(json!({"commands":rows})))
}

fn control(app: &App, reference: &str, generation: i64, change: Change) -> Reply {
    let Some(row) = app.control_execution(reference, generation, change)? else {
        return Err(ControlError(
            StatusCode::CONFLICT,
            anyhow::anyhow!(
                "No matching execution and generation. No change made. Refresh the workstream list."
            ),
        ));
    };
    app.notify();
    Ok(Json(row))
}

async fn pause(State(app): State<Arc<App>>, Json(target): Json<ExecutionTarget>) -> Reply {
    control(
        &app,
        &target.execution_reference,
        target.generation,
        Change::Pause,
    )
}

async fn stop(State(app): State<Arc<App>>, Json(target): Json<ExecutionTarget>) -> Reply {
    control(
        &app,
        &target.execution_reference,
        target.generation,
        Change::Stop,
    )
}

async fn resume(State(app): State<Arc<App>>, Json(target): Json<ExecutionTarget>) -> Reply {
    control(
        &app,
        &target.execution_reference,
        target.generation,
        Change::Resume,
    )
}

async fn permissions(State(app): State<Arc<App>>, Json(input): Json<Permissions>) -> Reply {
    if input
        .disabled
        .iter()
        .any(|cap| !capabilities().any(|name| name == cap))
    {
        return Err(ControlError::invalid(anyhow::anyhow!(
            "Unknown capability. No change made. Use the capability names in the workstream list."
        )));
    }
    control(
        &app,
        &input.execution_reference,
        input.generation,
        Change::Permissions(input.disabled),
    )
}

async fn events(State(app): State<Arc<App>>) -> Result<Response, ControlError> {
    let mut receiver = app.events.subscribe();
    receiver.borrow_and_update();
    let initial = snapshot(&app)?;
    let stream = async_stream::stream! {
        yield Ok::<Event, Infallible>(Event::default().data(initial.to_string()));
        loop {
            tokio::select! {
                biased;
                _ = app.shutdown.cancelled() => break,
                changed = receiver.changed() => {
                    if changed.is_err() { break; }
                    match snapshot(&app) {
                        Ok(state) => yield Ok(Event::default().data(state.to_string())),
                        Err(_) => break,
                    }
                }
            }
        }
    };
    Ok(Sse::new(stream)
        .keep_alive(KeepAlive::default())
        .into_response())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Settings {
    base: Map<String, Value>,
    patch: Map<String, Value>,
}

fn change_config(
    app: &App,
    change: impl FnOnce(&mut Config) -> Result<()>,
) -> Result<bool, ControlError> {
    let mut current = app.config.write();
    let mut next = current.clone();
    change(&mut next).map_err(ControlError::invalid)?;
    let tunnel_changed = next.tunnel != current.tunnel;
    next.persist(&app.profile)?;
    *current = next;
    Ok(tunnel_changed)
}

async fn settings(State(app): State<Arc<App>>, Json(input): Json<Settings>) -> Reply {
    let tunnel_changed = change_config(&app, |config| config.patch(&input.base, &input.patch))?;
    app.log("settings updated");
    app.notify();
    if tunnel_changed {
        app.apply_tunnel_settings().await?;
    }
    state(State(app)).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AddRoot {
    name: String,
    path: PathBuf,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RenameRoot {
    name: String,
    new_name: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RemoveRoot {
    name: String,
}

async fn add_root(State(app): State<Arc<App>>, Json(root): Json<AddRoot>) -> Reply {
    change_config(&app, |config| config.add_root(&root.name, &root.path))?;
    app.log("approved root added");
    app.notify();
    state(State(app)).await
}

async fn rename_root(State(app): State<Arc<App>>, Json(root): Json<RenameRoot>) -> Reply {
    change_config(&app, |config| {
        config.rename_root(&root.name, &root.new_name)
    })?;
    app.log("approved root renamed");
    app.notify();
    state(State(app)).await
}

async fn remove_root(State(app): State<Arc<App>>, Json(root): Json<RemoveRoot>) -> Reply {
    change_config(&app, |config| config.remove_root(&root.name))?;
    app.log("approved root removed");
    app.notify();
    state(State(app)).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Credential {
    key: Option<String>,
    value: String,
}

async fn secret(State(app): State<Arc<App>>, Json(input): Json<Credential>) -> Reply {
    if input
        .key
        .as_deref()
        .is_some_and(|key| key != "openaiApiKey")
        || input.value.len() > 500
    {
        return Err(ControlError::invalid(anyhow::anyhow!(
            "invalid credential slot or value"
        )));
    }
    {
        let _guard = app.config.write();
        config::set_secret(&app.profile, &input.value)?;
    }
    app.log("tunnel credential updated");
    app.notify();
    state(State(app)).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Empty {}

async fn connect(State(app): State<Arc<App>>, Json(_): Json<Empty>) -> Reply {
    app.connect().await?;
    state(State(app)).await
}

async fn disconnect(State(app): State<Arc<App>>, Json(_): Json<Empty>) -> Reply {
    app.disconnect().await?;
    state(State(app)).await
}

fn missing(text: &'static str) -> ControlError {
    ControlError(StatusCode::NOT_FOUND, anyhow::anyhow!(text))
}

async fn sessions(State(app): State<Arc<App>>, Query(input): Query<history::Listing>) -> Reply {
    let config = app.config();
    let mut page = history::list(input, &config.sessions).await?;
    page["recording"] = app.recording.state(config.recording());
    Ok(Json(page))
}

async fn session_events(State(app): State<Arc<App>>, Query(input): Query<history::Page>) -> Reply {
    let mut page = history::page(input)
        .await?
        .ok_or_else(|| missing("Session not found"))?;
    page["recording"] = app.recording.state(app.config().recording());
    Ok(Json(page))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Recorded {
    id: String,
}

async fn delete_session(State(app): State<Arc<App>>, Json(input): Json<Recorded>) -> Reply {
    if !history::remove(&input.id).await? {
        return Err(missing("Session not found"));
    }
    app.log("recorded session deleted");
    app.notify();
    Ok(Json(json!(true)))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Stored {
    digest: String,
}

async fn session_asset(Query(input): Query<Stored>) -> Result<Response, ControlError> {
    let (content, mime) = history::asset(&input.digest)
        .await?
        .ok_or_else(|| missing("Asset not found"))?;
    Ok(([(header::CONTENT_TYPE, mime)], content).into_response())
}

async fn logs(State(app): State<Arc<App>>) -> Json<Value> {
    Json(json!(&*app.logs.lock()))
}

async fn probe_core(app: &App, port: u16) -> Result<()> {
    let endpoint = std::fs::read_to_string(app.profile.join("mcp-url"))?;
    let url = url::Url::parse(endpoint.trim())?;
    let local = format!("http://127.0.0.1:{port}{}", url.path());
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(3))
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .build()?;
    let response = client.post(local)
        .header(header::ACCEPT,"application/json, text/event-stream")
        .json(&json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{
            "protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"self-test","version":"1"}
        }})).send().await.context("loopback request failed")?;
    ensure!(
        response.status().is_success(),
        "loopback initialization refused"
    );
    let response: Value = response.json().await?;
    ensure!(
        response["id"] == 1
            && response
                .pointer("/result/protocolVersion")
                .is_some_and(Value::is_string)
            && response
                .pointer("/result/serverInfo/name")
                .and_then(Value::as_str)
                == Some("chat-on-steroids-core"),
        "invalid Core initialization result"
    );
    Ok(())
}

async fn diagnostics(State(app): State<Arc<App>>) -> Reply {
    let status = app.connection();
    let probe = match status["port"]
        .as_u64()
        .and_then(|port| u16::try_from(port).ok())
    {
        Some(port) => probe_core(&app, port).await,
        None => Err(anyhow::anyhow!("connector is disconnected")),
    };
    let ok = probe.is_ok();
    let detail = if ok {
        "MCP initialize answered on loopback."
    } else {
        "Core did not return a valid initialize response."
    };
    let config = app.config();
    let caps: Vec<_> = capabilities().filter(|cap| config.allows(cap)).collect();
    Ok(Json(json!({"checks":[
        {"name":"Permissions","status":"pass","ok":true,"detail":caps.join(", ")},
        {"name":"Local server","status":if ok {"pass"} else {"fail"},"ok":ok,"detail":detail}
    ],"summary":detail})))
}
