use super::{Failure, Sender, Target, authorized, budget::Class, session, upload::refusal};
use crate::chat::{
    detail::held,
    queries::{Query, valid_uuid},
    read, replica,
};
use axum::{
    Json,
    extract::{Path, Query as Parameters, State, rejection::QueryRejection},
    http::StatusCode,
    response::Response,
};
use cos_service::files::{File, find, listed};
use futures_util::{
    FutureExt,
    future::{BoxFuture, Shared},
};
use reqwest::Method;
use serde_json::{Value, json};
use std::{fs, io::Write, sync::Arc};
use url::Url;

pub(super) type Read = Shared<BoxFuture<'static, Result<(), (StatusCode, String)>>>;

pub(super) async fn open(
    query: Result<Parameters<Query>, QueryRejection>,
) -> Result<Response, Failure> {
    read(Path("attachment".into()), query).await
}

pub(super) async fn store(
    State(sender): State<Arc<Sender>>,
    Json(target): Json<Target>,
) -> Result<Json<Value>, Failure> {
    let account = session()?.account_id;
    let chat = target.id.split_once('.').map(|(chat, _)| chat.to_owned());
    let chat = chat.filter(|id| valid_uuid(id)).ok_or(Failure::Invalid)?;
    let file = match listed(&target.id) {
        Some(file) => file,
        None => {
            let (raw, _) = replica::stored(&account, &chat)?.ok_or(Failure::Unavailable)?;
            find(&raw, &chat, &target.id)?.ok_or(Failure::Unavailable)?
        }
    };
    if let Some(read) = sender.download(account, chat, target.id, file)? {
        read.await
            .map_err(|(status, reason)| Failure::Refused(status, reason))?;
    }
    Ok(Json(json!({"stored":true})))
}

fn signed(answer: &Value) -> Option<String> {
    let address = Url::parse(answer["download_url"].as_str()?).ok()?;
    let own = address.origin() == Url::parse("https://chatgpt.com").ok()?.origin()
        && address.path() == "/backend-api/estuary/content";
    own.then(|| Some(format!("estuary/content?{}", address.query()?)))?
}

impl Sender {
    fn download(
        self: &Arc<Self>,
        account: String,
        chat: String,
        id: String,
        file: File,
    ) -> Result<Option<Read>, Failure> {
        let path = replica::path(&account)?;
        let key = (account.clone(), id);
        let mut reads = self.reads.lock();
        if let Some(read) = reads.get(&key) {
            return Ok(Some(read.clone()));
        }
        if held(&path, &file.shown).is_ok() {
            return Ok(None);
        }
        authorized(&account)?;
        let (owner, entry) = (self.clone(), key.clone());
        let task = self.tasks.spawn(async move {
            let result = tokio::select! {
                _ = owner.app.shutdown.cancelled() => {
                    Err((StatusCode::SERVICE_UNAVAILABLE, "The service stops".into()))
                }
                result = owner.fetch_file(&account, &chat, &file) => result,
            };
            owner.reads.lock().remove(&entry);
            result
        });
        let read = task
            .map(|ended| {
                ended.unwrap_or_else(|error| {
                    Err((StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))
                })
            })
            .boxed()
            .shared();
        reads.insert(key, read.clone());
        Ok(Some(read))
    }

    async fn fetch_file(
        &self,
        account: &str,
        chat: &str,
        file: &File,
    ) -> Result<(), (StatusCode, String)> {
        let failed = |reason: String| (StatusCode::BAD_GATEWAY, reason);
        let refused = |status: u16| {
            let status = StatusCode::from_u16(status).ok();
            let status = status.filter(|status| status.is_client_error());
            status.unwrap_or(StatusCode::BAD_GATEWAY)
        };
        let operation = uuid::Uuid::new_v4().to_string();
        let get = async |path: String| {
            let request = (Method::GET, path, None);
            let trigger = "owner action: read an attachment";
            self.exchange(
                account,
                Some(chat),
                &operation,
                trigger,
                Class::Mutation,
                request,
            )
            .await
            .map_err(failed)
        };
        let path = file.request.clone().ok_or_else(|| {
            (
                StatusCode::NOT_FOUND,
                "ChatGPT names no file to read".to_owned(),
            )
        })?;
        let (status, answer) = get(path).await?;
        let answer = serde_json::from_slice(&answer).unwrap_or(Value::Null);
        if status != 200 || answer["status"] != "success" {
            return Err((refused(status), refusal(status, &answer)));
        }
        let address = signed(&answer)
            .ok_or_else(|| failed("ChatGPT gave no file address of its own".into()))?;
        let (status, bytes) = get(address).await?;
        if status != 200 {
            let answer = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
            return Err((refused(status), refusal(status, &answer)));
        }
        if let Some(size) = file.shown["size"]
            .as_u64()
            .filter(|n| *n != bytes.len() as u64)
        {
            return Err(failed(format!(
                "ChatGPT sent {} bytes of a file of {size} bytes",
                bytes.len()
            )));
        }
        let shown = file.shown.clone();
        let path = replica::path(account)
            .map_err(|_| failed("Cannot find the account directory".into()))?;
        tokio::task::spawn_blocking(move || {
            let folder = path.with_extension("attachments");
            let mut builder = fs::DirBuilder::new();
            #[cfg(unix)]
            std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
            builder.recursive(true).create(&folder)?;
            let mut part = tempfile::NamedTempFile::new_in(&folder)?;
            part.write_all(&bytes)?;
            part.persist(folder.join(shown["id"].as_str().unwrap_or_default()))?;
            held(&path, &shown)
                .map_err(|_| std::io::Error::other("The stored file is not readable"))
        })
        .await
        .map_err(|error| error.to_string())
        .and_then(|written| written.map_err(|error| error.to_string()))
        .map_err(|reason| {
            let reason = format!("Cannot store the file: {reason}");
            (StatusCode::INTERNAL_SERVER_ERROR, reason)
        })?;
        Ok(())
    }
}
