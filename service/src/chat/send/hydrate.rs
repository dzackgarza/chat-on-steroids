use super::{Failure, Sender, budget::Class, session};
use crate::chat::{detail::Unnamed, queries::Query, read, replica, replica::Source};
use anyhow::Result;
use axum::{
    Json,
    extract::{Path, Query as Parameters, State, rejection::QueryRejection},
    http::StatusCode,
    response::{IntoResponse, Response},
};
use reqwest::Method;
use rusqlite::Connection;
use serde_json::{Value, json};
use std::sync::Arc;

pub(super) async fn open(
    State(sender): State<Arc<Sender>>,
    query: Result<Parameters<Query>, QueryRejection>,
) -> Result<Response, Failure> {
    let Parameters(query) = query.map_err(|_| Failure::Invalid)?;
    let account = session()?.account_id;
    let chat = query.id.clone().ok_or(Failure::Invalid)?;
    if let Some(body) = sender.temporary(&account, &chat, query.find.as_deref())? {
        return Ok(Json(body).into_response());
    }
    let answer = read(Path("chat".into()), Ok(Parameters(query))).await?;
    if let Some(Unnamed(gpt)) = answer.extensions().get() {
        sender.name(account, chat, gpt.clone());
    } else if answer.status() == StatusCode::ACCEPTED {
        sender.hydrate(account, chat);
    }
    Ok(answer)
}

impl Sender {
    fn name(self: &Arc<Self>, account: String, chat: String, gpt: String) {
        let key = (account.clone(), gpt.clone());
        let id = uuid::Uuid::new_v4().to_string();
        if self
            .synchronizing
            .lock()
            .insert(key.clone(), id.clone())
            .is_some()
        {
            return;
        }
        let owner = self.clone();
        self.tasks.spawn(async move {
            let request = (Method::GET, format!("gizmos/{gpt}"), None);
            let trigger = "owner opened a chat of an unnamed GPT";
            let read =
                owner.management_request(&account, Some(&chat), &id, trigger, Class::List, request);
            let answer = tokio::select! {
                _ = owner.app.shutdown.cancelled() => return,
                answer = read => answer,
            };
            owner.synchronizing.lock().remove(&key);
            let name = match answer {
                Ok((200, body)) => body["gizmo"]["display"]["name"].clone(),
                Ok((404, _)) => Value::Null,
                _ => return,
            };
            let stored = replica::writer(&account).and_then(|db| {
                Ok(db.execute(
                    "insert or replace into meta(key,value) values(?,?)",
                    [format!("gpt:{gpt}"), name.to_string()],
                )?)
            });
            if stored.is_ok() {
                owner.notify(&account, json!({"kind":"gpt","id":chat,"name":name}));
            }
        });
    }

    fn hydrate(self: &Arc<Self>, account: String, chat: String) {
        let key = (account.clone(), chat.clone());
        let id = uuid::Uuid::new_v4().to_string();
        {
            let mut active = self.synchronizing.lock();
            if active.contains_key(&key) {
                return;
            }
            active.insert(key.clone(), id.clone());
        }
        let owner = self.clone();
        self.tasks.spawn(async move {
            let read = async {
                let mut db = replica::writer(&account)
                    .map_err(|_| anyhow::anyhow!("Cannot open the account database"))?;
                owner
                    .body(&mut db, &account, &chat, &id, "owner opened chat")
                    .await
            };
            let result = tokio::select! {
                _ = owner.app.shutdown.cancelled() => return,
                result = read => result,
            };
            owner.synchronizing.lock().remove(&key);
            owner.announce(&account, &chat, &result);
        });
    }

    pub(super) async fn body(
        &self,
        db: &mut Connection,
        account: &str,
        chat: &str,
        id: &str,
        trigger: &str,
    ) -> Result<()> {
        let path = format!("conversation/{chat}");
        let raw = self
            .fetch_history(account, Source::Sync(id), trigger, &path, Class::Detail)
            .await?;
        replica::store(db, chat, raw, Source::Sync(id))
    }

    pub(super) fn announce(&self, account: &str, chat: &str, result: &Result<()>) {
        let held = || replica::state(account, chat).ok().flatten();
        let state = match result {
            Ok(()) => held(),
            Err(error) => match error.downcast_ref::<StatusCode>().map(StatusCode::as_u16) {
                Some(429) => Some("limited".into()),
                Some(413) => Some("too long".into()),
                Some(_) => held().or(Some("refused".into())),
                None => Some("absent".into()),
            },
        };
        self.notify(account, json!({"kind":"chat","id":chat,"state":state}));
        self.notify(account, json!({"kind":"list"}));
    }
}
