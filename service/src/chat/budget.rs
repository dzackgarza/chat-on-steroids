use anyhow::{Result, ensure};
use reqwest::header::{HeaderMap, RETRY_AFTER};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;
use serde_json::{Value, json};
use std::collections::BTreeMap;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Class {
    Send,
    Resume,
    Stop,
    Detail,
    List,
    Mutation,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct Hold {
    pub until: i64,
    pub scope: String,
    pub reason: String,
    pub source: String,
    pub pacing: bool,
}

pub fn init(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS chat_requests(
            id INTEGER PRIMARY KEY, account TEXT NOT NULL, operation TEXT NOT NULL,
            class TEXT NOT NULL, cause TEXT NOT NULL, model TEXT NOT NULL,
            started INTEGER NOT NULL, finished INTEGER, status INTEGER, code TEXT,
            retry_after INTEGER, reset_at INTEGER, held_until INTEGER,
            scope TEXT, reason TEXT, source TEXT
        );
        CREATE INDEX IF NOT EXISTS chat_spacing ON chat_requests(account,class,started);
        CREATE INDEX IF NOT EXISTS chat_read_pause ON chat_requests(account,class,finished)
            WHERE class IN ('list','detail');
        CREATE INDEX IF NOT EXISTS chat_holds ON chat_requests(account,class,held_until)
            WHERE held_until IS NOT NULL;
        CREATE INDEX IF NOT EXISTS chat_attempts ON chat_requests(account,operation);",
    )?;
    Ok(())
}

pub fn admit(
    db: &Connection,
    account: &str,
    operation: &str,
    class: Class,
    model: &str,
    now: i64,
) -> Result<Result<i64, Hold>> {
    let (name, cause, spacing) = match class {
        Class::Send => ("send", "owner send", 30_000),
        Class::Resume => ("resume", "resume of a send", 0),
        Class::Stop => ("stop", "owner Stop", 0),
        Class::Detail => ("detail", "reconciliation", 5_000),
        Class::List => ("list", "synchronization", 500),
        Class::Mutation => ("mutation", "owner action", 0),
    };
    let held = db
        .query_row(
            "SELECT held_until, scope, reason, source FROM chat_requests
             WHERE account=?1 AND class=?2 AND held_until>?3
             AND (scope!='operation' OR operation=?4)
             ORDER BY held_until DESC LIMIT 1",
            params![account, name, now, operation],
            |r| {
                Ok(Hold {
                    until: r.get(0)?,
                    scope: r.get(1)?,
                    reason: r.get(2)?,
                    source: r.get(3)?,
                    pacing: false,
                })
            },
        )
        .optional()?;
    if let Some(hold) = held {
        return Ok(Err(hold));
    }
    let until = db.query_row(
        "SELECT max(at)+?3 FROM (
            SELECT max(started) AS at FROM chat_requests WHERE account=?1 AND class=?2
            UNION ALL
            SELECT max(finished) FROM chat_requests
             WHERE account=?1 AND class=?2 AND class IN ('list','detail')
         ) WHERE ?3>0",
        params![account, name, spacing],
        |r| r.get::<_, Option<i64>>(0),
    )?;
    if let Some(until) = until.filter(|at| *at > now) {
        return Ok(Err(Hold {
            until,
            scope: name.into(),
            reason: "pacing".into(),
            source: "calculated".into(),
            pacing: true,
        }));
    }
    db.execute(
        "INSERT INTO chat_requests(account,operation,class,cause,model,started)
         VALUES (?,?,?,?,?,?)",
        params![account, operation, name, cause, model, now],
    )?;
    Ok(Ok(db.last_insert_rowid()))
}

pub fn finish(
    db: &Connection,
    attempt: i64,
    status: Option<u16>,
    headers: &HeaderMap,
    error: Option<&str>,
    reset_at: Option<i64>,
    now: i64,
) -> Result<()> {
    let (class, first_status, first_deadline, previous_reset) = db.query_row(
        "SELECT class,status,held_until,reset_at FROM chat_requests WHERE id=?",
        [attempt],
        |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, Option<u16>>(1)?,
                r.get::<_, Option<i64>>(2)?,
                r.get::<_, Option<i64>>(3)?,
            ))
        },
    )?;
    let status = first_status.or(status);
    let reset_at = previous_reset.max(reset_at);
    let retry_after = headers
        .get(RETRY_AFTER)
        .map(|header| -> Result<i64> { Ok(i64::from(header.to_str()?.parse::<u32>()?)) })
        .transpose()?;
    let retry = match (first_deadline, retry_after) {
        (Some(_), _) => None,
        (None, Some(seconds)) => Some((now + seconds * 1000, "retryAfter")),
        (None, None) if class == "detail" && status == Some(429) => {
            Some((now + 60_000, "calculated"))
        }
        (None, None) => None,
    };
    let reset = reset_at.filter(|at| Some(*at) > first_deadline);
    let (deadline, source) = retry.max(reset.map(|at| (at, "reset"))).unzip();
    let (scope, reason) = match (class.as_str(), status) {
        ("detail", Some(429)) => ("history", "history_rate_limited"),
        ("list", Some(429)) => ("operation", "list_rate_limited"),
        ("send", _) if reset_at.is_some() => ("send", "usage_limit"),
        ("send", Some(429)) => ("send", "rate_limited"),
        (_, Some(429)) => ("operation", "rate_limited"),
        (_, Some(503)) => ("operation", "unavailable"),
        _ => ("operation", "retry_after"),
    };
    let updated = db.execute(
        "UPDATE chat_requests SET finished=?2, status=?3, code=coalesce(?4,code),
         retry_after=coalesce(retry_after,?5), reset_at=?6,
         held_until=coalesce(?7,held_until), scope=coalesce(?8,scope),
         reason=coalesce(?9,reason), source=coalesce(?10,source)
         WHERE id=?1",
        params![
            attempt,
            now,
            status,
            error,
            retry_after,
            reset_at,
            deadline,
            (deadline.is_some() || matches!(status, Some(429 | 503))).then_some(scope),
            (deadline.is_some() || matches!(status, Some(429 | 503))).then_some(reason),
            source
        ],
    )?;
    ensure!(updated == 1, "Missing request attempt");
    Ok(())
}

pub fn report(db: &Connection, account: &str, operation: &str) -> Result<Value> {
    let mut statement = db.prepare(
        "SELECT class,cause,model,started,finished,finished-started,status,code,
             retry_after,reset_at,held_until,scope,reason,source
         FROM chat_requests WHERE account=? AND operation=? ORDER BY id",
    )?;
    let mut rows = statement.query([account, operation])?;
    let mut counts = BTreeMap::from([
        ("send".to_owned(), 0),
        ("resume".to_owned(), 0),
        ("stop".to_owned(), 0),
        ("detail".to_owned(), 0),
    ]);
    let mut requests = Vec::new();
    while let Some(row) = rows.next()? {
        let class: String = row.get(0)?;
        *counts.entry(class.clone()).or_default() += 1;
        requests.push(json!({
            "class":class, "cause":row.get::<_,String>(1)?, "model":row.get::<_,String>(2)?,
            "startedAt":row.get::<_,i64>(3)?, "finishedAt":row.get::<_,Option<i64>>(4)?,
            "durationMs":row.get::<_,Option<i64>>(5)?, "status":row.get::<_,Option<u16>>(6)?,
            "code":row.get::<_,Option<String>>(7)?, "retryAfter":row.get::<_,Option<i64>>(8)?,
            "resetAt":row.get::<_,Option<i64>>(9)?, "until":row.get::<_,Option<i64>>(10)?,
            "scope":row.get::<_,Option<String>>(11)?, "reason":row.get::<_,Option<String>>(12)?,
            "source":row.get::<_,Option<String>>(13)?
        }));
    }
    Ok(json!({"count": requests.len(), "counts":counts, "requests":requests}))
}
