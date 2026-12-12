mod detail;
mod dil;
mod graph;
mod queries;

use detail::attachment_id;

use anyhow::{Context, Result, ensure};
use axum::{
    Json, Router,
    extract::{Path, Query, Request, State, rejection::QueryRejection},
    http::{StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::get,
};
use chrono::{DateTime, Utc};
use nix::unistd::Uid;
use rusqlite::{Connection, OpenFlags, OptionalExtension};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    env, fs,
    io::ErrorKind,
    os::unix::fs::{DirBuilderExt, FileTypeExt, MetadataExt},
    path::PathBuf,
    time::SystemTime,
};
use subtle::ConstantTimeEq;
use tokio::{
    net::{UnixListener, UnixStream},
    task::JoinHandle,
};
use tokio_util::sync::CancellationToken;

pub(crate) async fn start(stop: CancellationToken) -> Result<JoinHandle<Result<()>>> {
    let runtime = env::var_os("XDG_RUNTIME_DIR")
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
        .context("No private runtime directory")?;
    let dir = runtime.join("cos-browser-chat");
    if let Err(e) = fs::DirBuilder::new().mode(0o700).create(&dir) {
        ensure!(
            e.kind() == ErrorKind::AlreadyExists,
            "Cannot create the chat directory"
        );
    }
    let info = fs::symlink_metadata(&dir)?;
    ensure!(
        info.is_dir() && info.uid() == Uid::effective().as_raw() && info.mode() & 0o077 == 0,
        "The chat directory must be private to its owner"
    );
    let lock = fs::File::open(&dir)?;
    lock.try_lock().context("Chat service already running")?;
    let path = dir.join("http.sock");
    if let Ok(info) = fs::symlink_metadata(&path) {
        ensure!(
            info.file_type().is_socket(),
            "Another file occupies the chat socket"
        );
        match UnixStream::connect(&path).await {
            Err(e) if e.kind() == ErrorKind::ConnectionRefused => fs::remove_file(&path)?,
            _ => anyhow::bail!("Chat socket already in use"),
        }
    }
    let key = crate::credential(&dir.join("key"))?;
    let listener = UnixListener::bind(&path)?;
    let router = Router::new()
        .route("/api/{action}", get(read))
        .route_layer(middleware::from_fn_with_state(key, authorize));
    Ok(tokio::spawn(async move {
        let served = axum::serve(listener, router)
            .with_graceful_shutdown(stop.cancelled_owned())
            .await;
        fs::remove_file(path)?;
        drop(lock);
        Ok(served?)
    }))
}

async fn authorize(State(key): State<String>, request: Request, next: Next) -> Response {
    let headers = request.headers();
    let host = "127.0.0.1:8780";
    if !headers.get(header::HOST).is_some_and(|v| v == host)
        || request
            .uri()
            .authority()
            .is_some_and(|v| v.as_str() != host)
        || request.uri().scheme_str().is_some_and(|v| v != "http")
        || headers
            .get_all(header::ORIGIN)
            .iter()
            .any(|v| v != "http://127.0.0.1:8780")
        || headers
            .get_all("sec-fetch-site")
            .iter()
            .any(|v| v == "cross-site")
        || !headers
            .get("x-cos-chat")
            .is_some_and(|v| bool::from(v.as_bytes().ct_eq(key.as_bytes())))
    {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({"error":"Private chat access denied"})),
        )
            .into_response();
    }
    next.run(request).await
}

enum Failure {
    Invalid,
    Missing,
    NoSession,
    InvalidSession,
    Account,
    Conflict,
    Unavailable,
    NoCache,
    Version,
    Database,
}

type Reply = Result<Value, Failure>;

impl From<rusqlite::Error> for Failure {
    fn from(_: rusqlite::Error) -> Self {
        Self::Database
    }
}

impl From<serde_json::Error> for Failure {
    fn from(_: serde_json::Error) -> Self {
        Self::Database
    }
}

impl IntoResponse for Failure {
    fn into_response(self) -> Response {
        use StatusCode as Code;
        let (status, error) = match self {
            Self::Invalid => (Code::BAD_REQUEST, "Invalid chat request"),
            Self::Missing => (Code::NOT_FOUND, "Chat record not found"),
            Self::NoSession => (Code::UNAUTHORIZED, "ChatGPT session missing"),
            Self::InvalidSession => (Code::UNAUTHORIZED, "Invalid ChatGPT session"),
            Self::Account => (Code::CONFLICT, "Chat account mismatch"),
            Self::Conflict => (Code::CONFLICT, "Inconsistent cached conversation"),
            Self::Unavailable => (Code::NOT_FOUND, "Attachment unavailable"),
            Self::NoCache => (Code::SERVICE_UNAVAILABLE, "Chat database missing"),
            Self::Version => (
                Code::SERVICE_UNAVAILABLE,
                "Unsupported chat database version",
            ),
            Self::Database => (Code::SERVICE_UNAVAILABLE, "Cannot read the chat database"),
        };
        (status, Json(json!({"error":error}))).into_response()
    }
}

async fn read(
    Path(action): Path<String>,
    query: Result<Query<queries::Query>, QueryRejection>,
) -> Result<Response, Failure> {
    let Query(query) = query.map_err(|_| Failure::Invalid)?;
    tokio::task::spawn_blocking(move || cached(&action, query))
        .await
        .map_err(|_| Failure::Database)?
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Session {
    account_id: String,
    access_token: String,
    expires: String,
    #[serde(rename = "cookies")]
    _cookies: HashMap<String, String>,
}

fn cached(action: &str, query: queries::Query) -> Result<Response, Failure> {
    let config = env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .or_else(|| dirs::home_dir().map(|p| p.join(".config")))
        .ok_or(Failure::NoSession)?;
    let bytes = fs::read(config.join("chat-on-steroids/chatgpt-session.json")).map_err(|e| {
        if e.kind() == ErrorKind::NotFound {
            Failure::NoSession
        } else {
            Failure::InvalidSession
        }
    })?;
    let session: Session = serde_json::from_slice(&bytes).map_err(|_| Failure::InvalidSession)?;
    let id = &session.account_id;
    if session.access_token.is_empty()
        || id.is_empty()
        || !id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
    {
        return Err(Failure::InvalidSession);
    }
    let expiry =
        DateTime::parse_from_rfc3339(&session.expires).map_err(|_| Failure::InvalidSession)?;
    let data = env::var_os("XDG_DATA_HOME")
        .map(PathBuf::from)
        .or_else(|| dirs::home_dir().map(|p| p.join(".local/share")))
        .ok_or(Failure::NoCache)?;
    let path = data
        .join("chat-on-steroids/browser-chat")
        .join(format!("{id}.sqlite"));
    let metadata = fs::metadata(&path).map_err(|e| {
        if e.kind() == ErrorKind::NotFound {
            Failure::NoCache
        } else {
            Failure::Database
        }
    })?;
    let mut connection = Connection::open_with_flags(&path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    let db = connection.transaction()?;
    if db.query_row("PRAGMA user_version", [], |row| row.get::<_, i64>(0))? != 6 {
        return Err(Failure::Version);
    }
    let meta = |key: &str| {
        db.query_row("SELECT value FROM meta WHERE key=?", [key], |row| {
            row.get::<_, String>(0)
        })
        .optional()
    };
    if meta("account")?.as_ref() != Some(id) {
        return Err(Failure::Account);
    }
    if matches!(action, "chat" | "attachment") {
        return detail::read(db, &path, action, query);
    }
    if action != "account" {
        return Ok(Json(queries::read(&db, action, query)?).into_response());
    }
    let mut stmt =
        db.prepare("SELECT state, count(*) FROM chat WHERE temporary=0 GROUP BY state")?;
    let counts = stmt
        .query_map([], |r| {
            Ok(json!({"state":r.get::<_,String>(0)?,"n":r.get::<_,i64>(1)?}))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let sync = meta("sync_check")?
        .map(|s| serde_json::from_str::<Value>(&s))
        .transpose()?;
    let last = meta("last_sync")?
        .map(|s| serde_json::from_str::<Value>(&s))
        .transpose()?;
    let auth = if expiry > DateTime::<Utc>::from(SystemTime::now()) {
        "available"
    } else {
        "expired"
    };
    Ok(Json(json!({
        "account":id,"auth":auth,"chats":counts,"cacheBytes":metadata.len(),
        "completeListAt":meta("complete_list_at")?,"importedAt":meta("imported")?,
        "lastSync":last,"upstream":{"sync":sync.unwrap_or_else(||json!({"okAt":null,"failedAt":null,"error":null})), "syncEvery":300000}
    })).into_response())
}
