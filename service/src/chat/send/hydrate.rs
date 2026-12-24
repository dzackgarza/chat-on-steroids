use super::{Failure, Sender, budget::Class, session};
use crate::chat::{queries::Query, read, replica, replica::Source};
use anyhow::Result;
use axum::{
    Json,
    extract::{Path, Query as Parameters, State, rejection::QueryRejection},
    http::StatusCode,
    response::{IntoResponse, Response},
};
use rusqlite::Connection;
use serde_json::json;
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
    if answer.status() == StatusCode::ACCEPTED {
        sender.hydrate(account, chat);
    }
    Ok(answer)
}

impl Sender {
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
