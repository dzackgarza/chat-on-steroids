use super::super::budget::Checked;
use anyhow::Result;
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::fmt;

const EXHAUSTED: usize = 2;

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(tag = "stage", content = "cause", rename_all = "snake_case")]
pub(super) enum Unsent {
    Session(Session),
    Preparation(Preparation),
    Admission(Admission),
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Session {
    SignInRequired,
    SessionChanged,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Preparation {
    BrowserUnavailable,
    ComposerNotReady,
    NotSignedIn,
    NoSendRequest,
    #[default]
    Unknown,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Admission {
    Hold,
    DamagedState,
    NotAuthorized,
    Unknown,
}

#[derive(Debug)]
pub(super) struct Unprepared {
    pub failure: Unsent,
    pub detail: String,
}

impl fmt::Display for Unprepared {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.detail)
    }
}

impl std::error::Error for Unprepared {}

pub(super) fn init(db: &Connection) -> rusqlite::Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS chat_failures(
            operation TEXT PRIMARY KEY, account TEXT NOT NULL, chat TEXT NOT NULL,
            at INTEGER NOT NULL, confirmed INTEGER, closed INTEGER NOT NULL DEFAULT 0);
         CREATE INDEX IF NOT EXISTS chat_recovery ON chat_failures(account,chat,closed);",
    )
}

pub(super) fn refused(
    db: &Connection,
    account: &str,
    chat: &str,
    operation: &str,
    at: i64,
) -> rusqlite::Result<()> {
    db.execute(
        "INSERT INTO chat_failures(operation,account,chat,at) VALUES(?,?,?,?)
         ON CONFLICT DO NOTHING",
        params![operation, account, chat, at],
    )?;
    Ok(())
}

pub(super) fn accepted(db: &Connection, account: &str, chat: &str) -> rusqlite::Result<()> {
    db.execute(
        "UPDATE chat_failures SET closed=1 WHERE account=? AND chat=? AND closed=0",
        [account, chat],
    )?;
    Ok(())
}

pub(super) fn unconfirmed(db: &Connection, account: &str) -> rusqlite::Result<Vec<String>> {
    db.prepare("SELECT operation FROM chat_failures WHERE account=? AND confirmed IS NULL")?
        .query_map([account], |row| row.get(0))?
        .collect()
}

pub(super) fn checked(
    db: &Connection,
    operations: &[String],
    answer: Checked,
) -> rusqlite::Result<()> {
    let confirmed = match answer {
        Checked::Open => true,
        Checked::Blocked => false,
        Checked::Invalid => return Ok(()),
    };
    for operation in operations {
        db.execute(
            "UPDATE chat_failures SET confirmed=? WHERE operation=? AND confirmed IS NULL",
            params![confirmed, operation],
        )?;
    }
    Ok(())
}

pub(super) fn recovery(db: &Connection, account: &str, chat: &str) -> Result<Value> {
    let failures = db
        .prepare(
            "SELECT operation,at FROM chat_failures
             WHERE account=? AND chat=? AND closed=0 AND confirmed=1 ORDER BY at,rowid",
        )?
        .query_map([account, chat], |row| {
            Ok(json!({"operation":row.get::<_, String>(0)?,"at":row.get::<_, i64>(1)?}))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(json!({"exhausted":failures.len() >= EXHAUSTED,"failures":failures}))
}
