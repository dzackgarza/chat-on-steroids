use anyhow::{Context, Result, anyhow, ensure};
use chrono::DateTime;
use reqwest::header::{HeaderMap, RETRY_AFTER};
use rusqlite::{Connection, OptionalExtension, Row, params, types::FromSql};
use serde::Serialize;
use serde_json::{Value, json};
use std::{collections::BTreeMap, fmt};

const MINUTE: i64 = 60_000;
const SEND_SPACING: i64 = 30_000;
const RESET_MARGIN: i64 = 30_000;
const CHECK_SPACING: i64 = 2 * MINUTE;
const FRESH: i64 = 2 * MINUTE;
const COUNT_SPACING: i64 = 5 * MINUTE;
const FIRST_HOLD: i64 = 15 * MINUTE;
const LONGEST_HOLD: i64 = 240 * MINUTE;
const STRIKE_LIFE: i64 = 360 * MINUTE;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Class {
    Send,
    Resume,
    Stop,
    Detail,
    List,
    Mutation,
    Limit,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct Hold {
    pub until: i64,
    pub scope: String,
    pub reason: String,
    pub source: String,
    pub pacing: bool,
    #[serde(rename = "resetAt")]
    pub reset: Option<i64>,
}

#[derive(Clone, Copy)]
pub enum Signal {
    Rate { retry: Option<i64> },
    Block { reset: i64 },
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Limit {
    pub until: i64,
    pub strikes: i64,
    pub counted: i64,
    pub block: bool,
    pub reset: Option<i64>,
    pub reason: String,
    pub source: String,
}

impl Limit {
    pub fn observe(mut self, signal: Signal, observed: i64, now: i64) -> Self {
        if now - observed > FRESH {
            return self;
        }
        let (block, reason) = match signal {
            Signal::Rate { .. } => (false, "rate_limited"),
            Signal::Block { .. } => (true, "usage_limit"),
        };
        let since = now - self.counted;
        if since > STRIKE_LIFE {
            self.strikes = 0;
        }
        if since >= COUNT_SPACING || block && !self.block {
            self.counted = now;
            self.block = block;
            let mut hold = FIRST_HOLD;
            if block {
                self.strikes = self.strikes.saturating_add(1);
                hold = LONGEST_HOLD.min(FIRST_HOLD << (self.strikes - 1).min(4));
            }
            self.hold(now + hold, reason, "calculated");
        }
        match signal {
            Signal::Rate { retry: Some(at) } => self.hold(at, reason, "retryAfter"),
            Signal::Rate { retry: None } => (),
            Signal::Block { reset } => {
                self.reset = Some(reset);
                self.hold(reset + RESET_MARGIN, reason, "reset");
            }
        }
        self
    }

    fn hold(&mut self, until: i64, reason: &str, source: &str) {
        if until > self.until {
            self.until = until;
            self.reason = reason.into();
            self.source = source.into();
        }
    }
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
        CREATE INDEX IF NOT EXISTS chat_attempts ON chat_requests(account,operation);
        CREATE TABLE IF NOT EXISTS chat_limits(
            account TEXT PRIMARY KEY, held_until INTEGER NOT NULL, strikes INTEGER NOT NULL,
            counted_at INTEGER NOT NULL, block INTEGER NOT NULL, reset_at INTEGER,
            reason TEXT NOT NULL, source TEXT NOT NULL
        );",
    )?;
    Ok(())
}

#[derive(Debug)]
pub struct Damaged(String);

impl fmt::Display for Damaged {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.0)
    }
}

impl std::error::Error for Damaged {}

fn damaged(db: &Connection, problem: &str) -> anyhow::Error {
    anyhow!(Damaged(format!(
        "The send limit state in the control database {} is damaged: {problem}. Stop the service. \
         Restore the database from a copy, correct the record, or make an unreadable file \
         readable. Then start the service.",
        db.path().unwrap_or_default()
    )))
}

fn column<T: FromSql>(db: &Connection, row: &Row, name: &str, record: &str) -> Result<T> {
    row.get(name)
        .map_err(|_| damaged(db, &format!("{record} has an invalid {name}")))
}

fn number(db: &Connection, row: &Row, name: &str, record: &str) -> Result<Option<i64>> {
    let value: Option<i64> = column(db, row, name, record)?;
    if value.is_some_and(|value| value < 0) {
        return Err(damaged(db, &format!("{record} has a negative {name}")));
    }
    Ok(value)
}

fn limits(db: &Connection) -> Result<BTreeMap<String, Limit>> {
    let failed =
        |error: rusqlite::Error| damaged(db, &format!("chat_limits cannot be read ({error})"));
    let mut statement = db
        .prepare("SELECT rowid AS record,* FROM chat_limits")
        .map_err(failed)?;
    let mut rows = statement.query([]).map_err(failed)?;
    let mut limits = BTreeMap::new();
    while let Some(row) = rows.next().map_err(failed)? {
        let record = format!(
            "chat_limits record {}",
            row.get::<_, i64>("record").map_err(failed)?
        );
        let value = |name| number(db, row, name, &record).map(Option::unwrap_or_default);
        limits.insert(
            column(db, row, "account", &record)?,
            Limit {
                until: value("held_until")?,
                strikes: value("strikes")?,
                counted: value("counted_at")?,
                block: value("block")? != 0,
                reset: number(db, row, "reset_at", &record)?,
                reason: column(db, row, "reason", &record)?,
                source: column(db, row, "source", &record)?,
            },
        );
    }
    Ok(limits)
}

pub fn blocked(db: &Connection, account: &str, now: i64) -> Result<bool> {
    Ok(limits(db)?
        .remove(account)
        .is_some_and(|limit| limit.block && limit.until > now))
}

fn last_send(db: &Connection, account: &str) -> Result<Option<i64>> {
    let mut statement = db.prepare(
        "SELECT max(started) AS started FROM chat_requests WHERE account=? AND class='send'",
    )?;
    let mut rows = statement.query([account])?;
    let row = rows.next()?.context("No answer for the last send")?;
    number(db, row, "started", "the last send in chat_requests")
}

fn observe(
    db: &Connection,
    account: &str,
    signal: Signal,
    observed: i64,
    now: i64,
) -> Result<Limit> {
    let saved = limits(db)?.remove(account).unwrap_or_default();
    let limit = saved.clone().observe(signal, observed, now);
    if limit != saved {
        db.execute(
            "INSERT OR REPLACE INTO chat_limits(
                account,held_until,strikes,counted_at,block,reset_at,reason,source)
             VALUES(?,?,?,?,?,?,?,?)",
            params![
                account,
                limit.until,
                limit.strikes,
                limit.counted,
                limit.block,
                limit.reset,
                limit.reason,
                limit.source
            ],
        )?;
    }
    Ok(limit)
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
        Class::Send => ("send", "owner send", 0),
        Class::Resume => ("resume", "resume of a send", 0),
        Class::Stop => ("stop", "owner Stop", 0),
        Class::Detail => ("detail", "reconciliation", 5_000),
        Class::List => ("list", "synchronization", 500),
        Class::Mutation => ("mutation", "owner action", 0),
        Class::Limit => ("limit", "send refusal", 0),
    };
    let held = if class == Class::Send {
        limits(db)?
            .remove(account)
            .filter(|limit| limit.until > now)
            .map(|limit| Hold {
                until: limit.until,
                scope: name.into(),
                reason: limit.reason,
                source: limit.source,
                pacing: false,
                reset: limit.reset.filter(|at| at + RESET_MARGIN > now),
            })
    } else {
        db.query_row(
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
                    reset: None,
                })
            },
        )
        .optional()?
    };
    if let Some(hold) = held {
        return Ok(Err(hold));
    }
    let until = if matches!(class, Class::Send | Class::Limit) {
        last_send(db, account)?.map(|at| at + SEND_SPACING)
    } else {
        db.query_row(
            "SELECT max(at)+?3 FROM (
                SELECT max(started) AS at FROM chat_requests WHERE account=?1 AND class=?2
                UNION ALL
                SELECT max(finished) FROM chat_requests
                 WHERE account=?1 AND class=?2 AND class IN ('list','detail')
             ) WHERE ?3>0",
            params![account, name, spacing],
            |r| r.get::<_, Option<i64>>(0),
        )?
    };
    if let Some(until) = until.filter(|at| *at > now) {
        return Ok(Err(Hold {
            until,
            scope: name.into(),
            reason: "pacing".into(),
            source: "calculated".into(),
            pacing: true,
            reset: None,
        }));
    }
    if class == Class::Limit {
        let checked = db.query_row(
            "SELECT max(started)+?3 FROM chat_requests WHERE account=?1 AND class=?2",
            params![account, name, CHECK_SPACING],
            |r| r.get::<_, Option<i64>>(0),
        )?;
        if let Some(until) = checked.filter(|at| *at > now) {
            return Ok(Err(Hold {
                until,
                scope: name.into(),
                reason: "recent_check".into(),
                source: "calculated".into(),
                pacing: false,
                reset: None,
            }));
        }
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
    now: i64,
) -> Result<()> {
    let (account, class, first_status, first_deadline) = db.query_row(
        "SELECT account,class,status,held_until FROM chat_requests WHERE id=?",
        [attempt],
        |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, Option<u16>>(2)?,
                r.get::<_, Option<i64>>(3)?,
            ))
        },
    )?;
    let first = first_status.is_none();
    let status = first_status.or(status);
    let retry_after = headers
        .get(RETRY_AFTER)
        .map(|header| -> Result<i64> { Ok(i64::from(header.to_str()?.parse::<u32>()?)) })
        .transpose()?;
    let retry = retry_after.map(|seconds| now + seconds * 1000);
    let limited = matches!(status, Some(429 | 503));
    let (deadline, scope, reason, source) = if first_deadline.is_some() {
        (None, None, None, None)
    } else if first && class == "send" && status == Some(429) {
        let limit = observe(db, &account, Signal::Rate { retry }, now, now)?;
        (
            Some(limit.until),
            Some("send"),
            Some(limit.reason),
            Some(limit.source),
        )
    } else {
        let (scope, reason) = match (class.as_str(), status) {
            ("detail", Some(429)) => ("history", "history_rate_limited"),
            ("list", Some(429)) => ("operation", "list_rate_limited"),
            (_, Some(429)) => ("operation", "rate_limited"),
            (_, Some(503)) => ("operation", "unavailable"),
            _ => ("operation", "retry_after"),
        };
        let (deadline, source) = match retry {
            Some(at) => (Some(at), Some("retryAfter")),
            None if class == "detail" && status == Some(429) => {
                (Some(now + MINUTE), Some("calculated"))
            }
            None => (None, None),
        };
        let named = deadline.is_some() || limited;
        (
            deadline,
            named.then_some(scope),
            named.then(|| reason.to_owned()),
            source.map(str::to_owned),
        )
    };
    let updated = db.execute(
        "UPDATE chat_requests SET finished=?2, status=?3, code=coalesce(?4,code),
         retry_after=coalesce(retry_after,?5), held_until=coalesce(?6,held_until),
         scope=coalesce(?7,scope), reason=coalesce(?8,reason), source=coalesce(?9,source)
         WHERE id=?1",
        params![
            attempt,
            now,
            status,
            error,
            retry_after,
            deadline,
            scope,
            reason,
            source
        ],
    )?;
    ensure!(updated == 1, "Missing request attempt");
    Ok(())
}

fn send_block(answer: &Value) -> Result<Option<i64>> {
    let features = answer["blocked_features"]
        .as_array()
        .context("No blocked_features list")?;
    let Some(block) = features.iter().find(|item| item["name"] == "send") else {
        return Ok(None);
    };
    let reset = DateTime::parse_from_rfc3339(
        block["resets_after"]
            .as_str()
            .context("No resets_after time")?,
    )?
    .timestamp_millis();
    ensure!(reset >= 0, "Negative resets_after time");
    Ok(Some(reset))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Checked {
    Open,
    Blocked,
    Invalid,
}

pub fn checked(
    db: &Connection,
    attempt: i64,
    answer: &Value,
    observed: i64,
    now: i64,
) -> Result<Checked> {
    let (checked, code) = match send_block(answer) {
        Ok(Some(reset)) => {
            let account: String = db.query_row(
                "SELECT account FROM chat_requests WHERE id=?",
                [attempt],
                |r| r.get(0),
            )?;
            let limit = observe(db, &account, Signal::Block { reset }, observed, now)?;
            db.execute(
                "UPDATE chat_requests SET reset_at=?2,held_until=?3,scope='send',reason=?4,source=?5
                 WHERE id=?1",
                params![attempt, reset, limit.until, limit.reason, limit.source],
            )?;
            (Checked::Blocked, "send_block")
        }
        Ok(None) => (Checked::Open, "no_send_block"),
        Err(_) => (Checked::Invalid, "invalid_answer"),
    };
    db.execute(
        "UPDATE chat_requests SET finished=?2,code=?3 WHERE id=?1",
        params![attempt, now, code],
    )?;
    Ok(checked)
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
