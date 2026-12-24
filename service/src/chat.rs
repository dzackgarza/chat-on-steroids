mod detail;
mod input;
mod queries;
mod replica;
mod send;
pub(crate) use send::{Agents, Sender, schedule};

use cos_service::{Failure, Reply, budget, evidence, graph};

use crate::App;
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
#[cfg(unix)]
use nix::unistd::Uid;
use rusqlite::{Connection, OpenFlags, OptionalExtension};
use serde::Deserialize;
use serde_json::{Value, json};
use std::sync::Arc;
use std::{collections::HashMap, env, fs, io::ErrorKind, path::PathBuf, time::SystemTime};
use subtle::ConstantTimeEq;
use tokio::task::JoinHandle;

pub(crate) async fn start(app: Arc<App>) -> Result<JoinHandle<Result<()>>> {
    let stop = app.shutdown.clone();
    #[cfg(unix)]
    let (listener, key, path, lock) = {
        use std::os::unix::fs::{DirBuilderExt, FileTypeExt, MetadataExt};
        use tokio::net::{UnixListener, UnixStream};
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
        (listener, key, path, lock)
    };
    #[cfg(windows)]
    let (listener, key) = {
        let dir = app.profile.join("state/cos-browser-chat");
        fs::create_dir_all(&dir)?;
        let key = crate::credential(&dir.join("key"))?;
        let listener = tokio::net::TcpListener::bind("127.0.0.1:8780").await?;
        (listener, key)
    };
    let sends = send::Sender::open(app)?;
    sends.attach()?;
    let router = Router::new()
        .route("/api/{action}", get(read))
        .route("/api/cache", axum::routing::post(replica::clear))
        .route("/api/draft", get(read_draft).post(replica::save_draft))
        .route("/api/view", get(read_view).post(replica::save_view))
        .merge(send::router(sends.clone()))
        .route_layer(middleware::from_fn_with_state(key, authorize));
    Ok(tokio::spawn(async move {
        let served = axum::serve(listener, router)
            .with_graceful_shutdown(stop.cancelled_owned())
            .await;
        sends.drain().await;
        #[cfg(unix)]
        {
            fs::remove_file(path)?;
            drop(lock);
        }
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

async fn read_draft(
    query: Result<Query<queries::Query>, QueryRejection>,
) -> Result<Response, Failure> {
    read(Path("draft".into()), query).await
}

async fn read_view(
    query: Result<Query<queries::Query>, QueryRejection>,
) -> Result<Response, Failure> {
    read(Path("view".into()), query).await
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
    cookies: HashMap<String, String>,
}

fn session() -> Result<Session, Failure> {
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
    DateTime::parse_from_rfc3339(&session.expires).map_err(|_| Failure::InvalidSession)?;
    Ok(session)
}

fn cached(action: &str, query: queries::Query) -> Result<Response, Failure> {
    let session = session()?;
    let id = &session.account_id;
    let expiry =
        DateTime::parse_from_rfc3339(&session.expires).map_err(|_| Failure::InvalidSession)?;
    let path = replica::path(id)?;
    let metadata = fs::metadata(&path).map_err(|e| {
        if e.kind() == ErrorKind::NotFound {
            Failure::NoCache
        } else {
            Failure::Database
        }
    })?;
    let mut connection = Connection::open_with_flags(&path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    let db = connection.transaction()?;
    replica::verify(&db, id)?;
    let meta = |key: &str| {
        db.query_row("SELECT value FROM meta WHERE key=?", [key], |row| {
            row.get::<_, String>(0)
        })
        .optional()
    };
    if action == "log" {
        return Ok(Json(replica::activity(&db, query)?).into_response());
    }
    if action == "receipt" {
        let id = query
            .id
            .as_deref()
            .filter(|id| queries::valid_uuid(id))
            .ok_or(Failure::Invalid)?;
        let value = meta(&format!("mutation:{id}"))?.ok_or(Failure::Missing)?;
        let mut record: Value = serde_json::from_str(&value)?;
        return Ok(Json(record["result"].take()).into_response());
    }
    if action == "draft" {
        return Ok(Json(replica::draft(
            &db,
            query.chat.as_deref().ok_or(Failure::Invalid)?,
        )?)
        .into_response());
    }
    if action == "view" {
        return Ok(Json(replica::view(&db)?).into_response());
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
