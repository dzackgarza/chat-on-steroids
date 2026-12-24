use super::{Failure, Sender, authorized, iso, session};
use axum::{Json, extract::State};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use std::sync::Arc;

const CONNECTION: &str = "case when status is not null then 'available'
    when code='connection' then 'offline' else 'not known' end";

pub(super) fn facts(db: &Connection, account: &str) -> rusqlite::Result<Value> {
    let connection = db
        .query_row(
            &format!(
                "SELECT {CONNECTION} FROM chat_requests WHERE account=? AND finished IS NOT NULL
                ORDER BY id DESC LIMIT 1"
            ),
            [account],
            |r| r.get::<_, String>(0),
        )
        .optional()?;
    let refused = db
        .query_row(
            "SELECT status=401 FROM chat_requests WHERE account=? AND status IS NOT NULL
            ORDER BY id DESC LIMIT 1",
            [account],
            |r| r.get::<_, bool>(0),
        )
        .optional()?;
    let history = db
        .query_row(
            "SELECT held_until FROM chat_requests h WHERE account=? AND class='detail'
            AND scope='history' AND held_until IS NOT NULL AND NOT EXISTS(
                SELECT 1 FROM chat_requests l WHERE l.account=h.account AND l.class='detail'
                AND l.id>h.id AND l.status=200)
            ORDER BY id DESC LIMIT 1",
            [account],
            |r| r.get::<_, i64>(0),
        )
        .optional()?;
    let send = db
        .query_row(
            "SELECT held_until FROM chat_limits l WHERE account=? AND NOT EXISTS(
                SELECT 1 FROM chat_requests r WHERE r.account=l.account AND r.class='send'
                AND r.status=200 AND r.started>=l.held_until)",
            [account],
            |r| r.get::<_, i64>(0),
        )
        .optional()?;
    let ended = refused == Some(true) || authorized(account).is_err();
    Ok(json!({
        "connection":connection.as_deref().unwrap_or("not known"),
        "session":if ended {"sign-in necessary"} else {"signed in"},
        "historyLimitedUntil":history.and_then(iso),"sendBlockedUntil":send.and_then(iso)}))
}

fn observed(db: &Connection, account: &str) -> rusqlite::Result<Value> {
    let mut value = facts(db, account)?;
    let (since, at) = db.query_row(
        &format!(
            "SELECT min(finished),max(finished) FROM chat_requests WHERE account=?1
            AND finished IS NOT NULL AND id>coalesce((SELECT max(id) FROM chat_requests
                WHERE account=?1 AND finished IS NOT NULL AND {CONNECTION}!=?2),0)"
        ),
        params![account, value["connection"].as_str()],
        |r| Ok((r.get::<_, Option<i64>>(0)?, r.get::<_, Option<i64>>(1)?)),
    )?;
    value["since"] = json!(since.and_then(iso));
    value["at"] = json!(at.and_then(iso));
    Ok(value)
}

pub(super) async fn account(State(sender): State<Arc<Sender>>) -> Result<Json<Value>, Failure> {
    tokio::task::spawn_blocking(move || {
        let login = session()?;
        let mut value = crate::chat::account(&login)?;
        let facts = observed(&sender.app.store.database(), &login.account_id)?;
        for (field, fact) in facts.as_object().into_iter().flatten() {
            value["upstream"][field] = fact.clone();
        }
        Ok(Json(value))
    })
    .await
    .map_err(|_| Failure::Database)?
}
