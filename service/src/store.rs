use std::{
    path::{Path, PathBuf},
    time::Instant,
};

use anyhow::{Context, Result, ensure};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use parking_lot::Mutex;
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use crate::{
    config::{Config, capabilities},
    isolation,
    terminal::LIMIT,
};

pub struct Store(Mutex<Connection>);

#[derive(Clone)]
pub struct Claim {
    pub id: i64,
    pub name: String,
    pub reference: String,
    pub token: String,
    pub workspace: PathBuf,
}

pub(crate) enum Change {
    Pause,
    Stop,
    Resume,
    Permissions(Vec<String>),
}

fn called(db: &Connection, reference: &str) -> Result<()> {
    db.execute(
        "UPDATE schedule_runs SET calls=calls+1,last_call=unixepoch('subsec')*1000,
            first_call=coalesce(first_call,unixepoch('subsec')*1000)
         WHERE live=1 AND reference=?",
        [reference],
    )?;
    Ok(())
}

pub(crate) fn permitted(db: &Connection, claim: &Claim, capability: &str) -> Result<()> {
    current(db, claim)?;
    granted(db, claim.id, capability)
}

pub(crate) fn granted(db: &Connection, holder: i64, capability: &str) -> Result<()> {
    let (phase, disabled): (String, bool) = db
        .query_row(
            "WITH RECURSIVE holders(id) AS (
                SELECT ?1 UNION SELECT owner FROM worker_turns JOIN holders ON worker=holders.id
             )
             SELECT phase, EXISTS(SELECT 1 FROM json_each(disabled) WHERE value=?2 OR (c.id!=?1 AND value='agents'))
             FROM holders JOIN claims c USING(id) JOIN executions USING(reference)
             WHERE NOT EXISTS(SELECT 1 FROM holders JOIN claims USING(id)
                WHERE released=1 AND id IN (SELECT worker FROM worker_turns))
             ORDER BY phase='active', 2 DESC LIMIT 1",
            params![holder, capability],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?
        .context("WORKSTREAM_CLAIM_SUPERSEDED")?;
    ensure!(
        phase == "active",
        "Execution is {phase}. The owner must resume it before work can continue."
    );
    ensure!(
        !disabled,
        "TOOL_DISABLED: {capability} is disabled for this execution."
    );
    Ok(())
}

fn current(db: &Connection, claim: &Claim) -> Result<()> {
    ensure!(
        db.prepare("SELECT 1 FROM claims WHERE id=? AND token=? AND released=0")?
            .exists(params![claim.id, claim.token])?,
        "WORKSTREAM_CLAIM_SUPERSEDED"
    );
    Ok(())
}

impl Store {
    pub(crate) fn database(&self) -> parking_lot::MutexGuard<'_, Connection> {
        self.0.lock()
    }

    pub fn open(path: &Path) -> Result<Self> {
        let db = Connection::open(path)?;
        db.execute_batch("
          PRAGMA foreign_keys=ON;
          CREATE TABLE IF NOT EXISTS executions(
            reference TEXT PRIMARY KEY,
            phase TEXT NOT NULL DEFAULT 'active' CHECK(phase IN ('active','paused','stopped')),
            disabled TEXT NOT NULL DEFAULT '[]'
          );
          CREATE TABLE IF NOT EXISTS claims(
            id INTEGER PRIMARY KEY, name TEXT NOT NULL, reference TEXT NOT NULL REFERENCES executions,
            token TEXT UNIQUE NOT NULL, workspace TEXT NOT NULL,
            released INTEGER NOT NULL DEFAULT 0, statement TEXT,
            activity INTEGER NOT NULL DEFAULT (unixepoch())
          );
          CREATE INDEX IF NOT EXISTS by_name ON claims(name,id);
          CREATE INDEX IF NOT EXISTS by_execution ON claims(reference,id);
          CREATE TABLE IF NOT EXISTS worker_turns(
            operation TEXT PRIMARY KEY, run TEXT NOT NULL,
            owner INTEGER NOT NULL REFERENCES claims(id),
            worker INTEGER NOT NULL REFERENCES claims(id),
            parent TEXT NOT NULL
          );
          CREATE INDEX IF NOT EXISTS worker_run ON worker_turns(run,parent);
          CREATE INDEX IF NOT EXISTS worker_claim ON worker_turns(worker);
          CREATE INDEX IF NOT EXISTS worker_owner ON worker_turns(owner);
          CREATE UNIQUE INDEX IF NOT EXISTS active ON claims(name) WHERE released=0;
          CREATE TABLE IF NOT EXISTS control_events(
            generation INTEGER NOT NULL REFERENCES claims(id),
            action TEXT NOT NULL, source TEXT NOT NULL, occurred_at REAL NOT NULL,
            before_state TEXT NOT NULL, after_state TEXT NOT NULL, decision_us INTEGER NOT NULL
          );
          CREATE TABLE IF NOT EXISTS registrations(
            digest BLOB PRIMARY KEY, owner INTEGER UNIQUE NOT NULL REFERENCES claims(id),
            requested_name TEXT NOT NULL, started INTEGER NOT NULL
          );
          CREATE TABLE IF NOT EXISTS commands(
            session_id INTEGER PRIMARY KEY, owner INTEGER NOT NULL REFERENCES claims(id),
            operation_id TEXT, request_id TEXT, command TEXT NOT NULL, status TEXT NOT NULL,
            output TEXT NOT NULL DEFAULT '', exit_code INTEGER, cause TEXT, elapsed_ms INTEGER,
            UNIQUE(owner,operation_id)
          );
          CREATE TABLE IF NOT EXISTS results(
            session_id INTEGER PRIMARY KEY REFERENCES commands(session_id),
            raw_bytes INTEGER, truncated INTEGER, offered_at INTEGER
          );
          CREATE TRIGGER IF NOT EXISTS retire_results AFTER UPDATE OF released ON claims
          WHEN old.released=0 AND new.released=1 BEGIN
            UPDATE commands SET command='', output='' WHERE owner=new.id;
          END;
          CREATE TABLE IF NOT EXISTS coverage(
            owner INTEGER NOT NULL REFERENCES claims(id), path TEXT NOT NULL,
            first INTEGER NOT NULL, last INTEGER NOT NULL, total INTEGER NOT NULL,
            PRIMARY KEY(owner,path,first)
          );
          CREATE TABLE IF NOT EXISTS schedule_tasks(id TEXT PRIMARY KEY, data TEXT NOT NULL);
          CREATE TABLE IF NOT EXISTS schedule_runs(
            id TEXT PRIMARY KEY, task TEXT NOT NULL, scheduled INTEGER NOT NULL, live INTEGER NOT NULL,
            operation TEXT, reference TEXT REFERENCES executions,
            calls INTEGER NOT NULL DEFAULT 0, first_call INTEGER, last_call INTEGER, stop TEXT,
            renewal INTEGER NOT NULL DEFAULT 0, data TEXT NOT NULL
          );
          CREATE INDEX IF NOT EXISTS schedule_task ON schedule_runs(task,scheduled);
          CREATE INDEX IF NOT EXISTS schedule_live ON schedule_runs(live,reference);
          CREATE INDEX IF NOT EXISTS schedule_operation ON schedule_runs(operation);
          CREATE TABLE IF NOT EXISTS schedule_events(
            run TEXT NOT NULL REFERENCES schedule_runs ON DELETE CASCADE, at INTEGER NOT NULL, data TEXT NOT NULL
          );
          CREATE INDEX IF NOT EXISTS schedule_history ON schedule_events(run,at);
          CREATE TABLE IF NOT EXISTS schedule_clock(only INTEGER PRIMARY KEY CHECK(only=0), last INTEGER NOT NULL);
          CREATE TABLE IF NOT EXISTS isolations(
            id TEXT PRIMARY KEY, reference TEXT UNIQUE REFERENCES executions,
            run TEXT, name TEXT NOT NULL, data TEXT NOT NULL
          );
          CREATE TABLE IF NOT EXISTS admissions(
            reference TEXT PRIMARY KEY REFERENCES executions, token TEXT NOT NULL
          );
          UPDATE commands SET status='unresolved', cause='Service stopped without terminal evidence' WHERE status='running';
        ")?;
        Ok(Self(Mutex::new(db)))
    }

    pub fn start(&self, name: &str, workspace: &Path, key: Option<&str>) -> Result<Claim> {
        self.issue(name, Some(workspace), key)
    }

    pub fn resume(&self, name: &str, key: Option<&str>) -> Result<Claim> {
        self.issue(name, None, key)
    }

    fn issue(&self, name: &str, workspace: Option<&Path>, key: Option<&str>) -> Result<Claim> {
        let mut db = self.0.lock();
        let tx = db.transaction()?;
        let claim = Self::issue_in(&tx, name, workspace, key)?;
        tx.commit()?;
        Ok(claim)
    }

    pub(crate) fn issue_in(
        tx: &rusqlite::Transaction<'_>,
        name: &str,
        workspace: Option<&Path>,
        key: Option<&str>,
    ) -> Result<Claim> {
        let digest = if let Some(key) = key {
            let bytes = URL_SAFE_NO_PAD
                .decode(key)
                .context("Invalid registration key")?;
            ensure!(bytes.len() == 32, "Invalid registration key");
            Some(Sha256::digest(bytes))
        } else {
            None
        };
        let requested_name = name;
        let started = workspace.is_some();
        if let Some(hash) = &digest {
            let prior = tx
                .query_row(
                    "SELECT c.id,c.name,c.workspace,c.token,c.released,r.requested_name,r.started,c.reference
                 FROM registrations r JOIN claims c ON r.owner=c.id WHERE r.digest=?",
                    [hash.as_slice()],
                    |row| {
                        Ok((
                            Claim {
                                id: row.get(0)?,
                                name: row.get(1)?,
                                reference: row.get(7)?,
                                workspace: PathBuf::from(row.get::<_, String>(2)?),
                                token: row.get(3)?,
                            },
                            row.get::<_, bool>(4)?,
                            row.get::<_, String>(5)?,
                            row.get::<_, bool>(6)?,
                        ))
                    },
                )
                .optional()?;
            if let Some((claim, released, original, was_start)) = prior {
                ensure!(
                    !released
                        && original == name
                        && started == was_start
                        && workspace.is_none_or(|path| path == claim.workspace),
                    "Registration key is no longer valid for this request"
                );
                tx.execute(
                    "UPDATE claims SET activity=unixepoch() WHERE id=?",
                    [claim.id],
                )?;
                return Ok(claim);
            }
        }
        let previous = tx
            .query_row(
                "SELECT id,name,workspace,released,unixepoch()-activity,reference,phase
             FROM claims JOIN executions USING(reference)
             WHERE name=?1 OR reference=?1 ORDER BY id DESC LIMIT 1",
                [name],
                |r| {
                    Ok((
                        r.get::<_, i64>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, bool>(3)?,
                        r.get::<_, i64>(4)?,
                        r.get::<_, String>(5)?,
                        r.get::<_, String>(6)?,
                    ))
                },
            )
            .optional()?;
        let (name, workspace, reference) = if let Some(path) = workspace {
            let reference = format!("ws-exec-{}", crate::token());
            ensure!(
                previous.is_none()
                    && !tx
                        .prepare("SELECT 1 FROM claims WHERE name=?")?
                        .exists([&reference])?,
                "WORKSTREAM_ALREADY_EXISTS"
            );
            tx.execute("INSERT INTO executions(reference) VALUES(?)", [&reference])?;
            (
                name.to_owned(),
                path.to_str().context("Invalid workspace path")?.to_owned(),
                reference,
            )
        } else {
            let (id, name, workspace, released, idle, reference, phase) =
                previous.context("WORKSTREAM_NOT_FOUND")?;
            ensure!(
                !tx.prepare("SELECT 1 FROM worker_turns WHERE worker=?")?
                    .exists([id])?,
                "A temporary invocation belongs to its original caller."
            );
            ensure!(
                phase == "active",
                "Execution is {phase}. The owner must resume it before handoff."
            );
            ensure!(released || idle >= 120, "WORKSTREAM_HELD");
            ensure!(
                !tx.prepare("SELECT 1 FROM commands WHERE owner=? AND status='running'")?
                    .exists([id])?,
                "WORKSTREAM_BUSY"
            );
            tx.execute("UPDATE claims SET released=1 WHERE id=?", [id])?;
            (name, workspace, reference)
        };
        let token = format!("wl_{}", crate::token());
        tx.execute(
            "INSERT INTO claims(name,reference,workspace,token) VALUES(?,?,?,?)",
            params![name, reference, workspace, token],
        )?;
        let id = tx.last_insert_rowid();
        if let Some(hash) = digest {
            tx.execute(
                "INSERT INTO registrations(digest,owner,requested_name,started) VALUES(?,?,?,?)",
                params![hash.as_slice(), id, requested_name, started],
            )?;
        }
        called(tx, &reference)?;
        Ok(Claim {
            id,
            name,
            reference,
            token,
            workspace: workspace.into(),
        })
    }

    pub fn claim(&self, token: &str) -> Result<Claim> {
        self.lookup(token, false)
    }
    pub(crate) fn temporary(&self, id: i64) -> Result<bool> {
        Ok(self
            .0
            .lock()
            .prepare("SELECT 1 FROM worker_turns WHERE worker=?")?
            .exists([id])?)
    }
    pub fn completion_claim(&self, token: &str) -> Result<Claim> {
        self.lookup(token, true)
    }

    fn lookup(&self, token: &str, completion: bool) -> Result<Claim> {
        let db = self.0.lock();
        let claim = db.query_row(
            "SELECT id,name,workspace,reference FROM claims c WHERE token=?1 AND
             (released=0 OR (?2 AND statement IS NOT NULL AND NOT EXISTS(SELECT 1 FROM claims WHERE name=c.name AND id>c.id)))",
            params![token,completion], |row| Ok(Claim {
                id:row.get(0)?, name:row.get(1)?, workspace:PathBuf::from(row.get::<_,String>(2)?),
                reference:row.get(3)?, token:token.to_owned()
            }),
        ).optional()?.context("WORKSTREAM_CLAIM_UNRECOGNIZED")?;
        db.execute(
            "UPDATE claims SET activity=unixepoch() WHERE id=?",
            [claim.id],
        )?;
        called(&db, &claim.reference)?;
        Ok(claim)
    }

    pub fn done(&self, claim: &Claim, statement: &str) -> Result<()> {
        let db = self.0.lock();
        ensure!(db.execute("UPDATE claims SET released=1, statement=coalesce(statement,?1) WHERE id=?2 AND token=?3 AND NOT EXISTS(SELECT 1 FROM commands WHERE owner=?2 AND status='running') AND NOT EXISTS(SELECT 1 FROM claims WHERE name=?4 AND id>?2)",params![statement,claim.id,claim.token,claim.name])?==1,"WORKSTREAM_BUSY");
        Ok(())
    }

    pub(crate) fn authorize(&self, claim: &Claim, capability: &str) -> Result<()> {
        permitted(&self.0.lock(), claim, capability)
    }

    pub(crate) fn workstreams(&self, config: &Config) -> Result<Vec<Value>> {
        Self::entries(&self.0.lock(), config, None)
    }

    fn entries(db: &Connection, config: &Config, generation: Option<i64>) -> Result<Vec<Value>> {
        let mut query = db.prepare(
            "SELECT name,reference,workspace,released,
             (SELECT json_group_array(session_id) FROM commands WHERE owner=c.id),id,phase,disabled
             FROM claims c JOIN executions USING(reference)
             WHERE (?1 IS NULL OR c.id=?1) AND c.id=(SELECT max(id) FROM claims WHERE reference=c.reference)
             ORDER BY name",
        )?;
        let mut rows = query.query([generation])?;
        let mut result = Vec::new();
        while let Some(row) = rows.next()? {
            let disabled: Vec<String> = serde_json::from_str(&row.get::<_, String>(7)?)?;
            let capabilities = capabilities()
                .map(|name| {
                    (
                        name.to_owned(),
                        Value::Bool(config.allows(name) && !disabled.iter().any(|d| d == name)),
                    )
                })
                .collect::<serde_json::Map<_, _>>();
            let reference: String = row.get(1)?;
            let isolation = isolation::shown(db, &reference)?;
            let mut entry = json!({
                "id":row.get::<_,String>(0)?, "executionReference":reference,
                "workspace":row.get::<_,String>(2)?, "released":row.get::<_,bool>(3)?,
                "receipts":serde_json::from_str::<Vec<i64>>(&row.get::<_,String>(4)?)?,
                "generation":row.get::<_,i64>(5)?, "phase":row.get::<_,String>(6)?,
                "disabled":disabled, "capabilities":capabilities
            });
            if let Some(isolation) = isolation {
                if let Some(root) = isolation["rootPath"].as_str() {
                    entry["canonicalWorkspace"] = json!(Path::new(root).join("workspace"));
                }
                entry["isolation"] = isolation;
            }
            result.push(entry);
        }
        Ok(result)
    }

    pub(crate) fn control(
        &self,
        reference: &str,
        generation: i64,
        change: &Change,
        config: &Config,
    ) -> Result<Option<Value>> {
        let started = Instant::now();
        let mut db = self.0.lock();
        let tx = db.transaction()?;
        let before = tx
            .query_row(
                "SELECT json_object('phase',phase,'disabled',json(disabled))
             FROM executions JOIN claims c USING(reference)
             WHERE reference=?1 AND c.id=?2 AND NOT EXISTS
             (SELECT 1 FROM claims WHERE reference=?1 AND id>?2)",
                params![reference, generation],
                |row| row.get::<_, String>(0),
            )
            .optional()?;
        let Some(before) = before else {
            return Ok(None);
        };
        let (action, phase, disabled) = match change {
            Change::Pause => ("pause", Some("paused"), None),
            Change::Stop => ("stop", Some("stopped"), None),
            Change::Resume => ("resume", Some("active"), None),
            Change::Permissions(names) => {
                ("permissions", None, Some(serde_json::to_string(names)?))
            }
        };
        let after: String = tx.query_row(
            "UPDATE executions SET phase=coalesce(?1,phase),disabled=coalesce(?2,disabled)
             WHERE reference=?3 RETURNING json_object('phase',phase,'disabled',json(disabled))",
            params![phase, disabled, reference],
            |row| row.get(0),
        )?;
        tx.execute(
            "INSERT INTO control_events(generation,action,source,occurred_at,before_state,after_state,decision_us)
             VALUES(?1,?2,'owner',unixepoch('subsec'),?3,?4,?5)",
            params![generation,action,before,after,i64::try_from(started.elapsed().as_micros())?],
        )?;
        let entry = Self::entries(&tx, config, Some(generation))?
            .pop()
            .context("Missing execution")?;
        tx.commit()?;
        Ok(Some(entry))
    }

    pub fn mark_read(
        &self,
        claim: &Claim,
        path: &Path,
        first: usize,
        last: usize,
        total: usize,
    ) -> Result<()> {
        let db = self.0.lock();
        current(&db, claim)?;
        db.execute("INSERT INTO coverage VALUES(?,?,?,?,?) ON CONFLICT(owner,path,first) DO UPDATE SET last=max(last,excluded.last),total=excluded.total",params![claim.id,path.to_str(),i64::try_from(first)?,i64::try_from(last)?,i64::try_from(total)?])?;
        Ok(())
    }

    pub fn was_read(&self, claim: &Claim, path: &Path) -> Result<bool> {
        let db = self.0.lock();
        let mut query = db.prepare(
            "SELECT first,last,total FROM coverage WHERE owner=? AND path=? ORDER BY first",
        )?;
        let mut rows = query.query(params![claim.id, path.to_str()])?;
        let mut end = 0;
        while let Some(row) = rows.next()? {
            if row.get::<_, i64>(0)? > end + 1 {
                break;
            }
            end = end.max(row.get::<_, i64>(1)?);
            if end >= row.get::<_, i64>(2)? {
                return Ok(true);
            }
        }
        Ok(false)
    }

    pub fn admit(
        &self,
        claim: &Claim,
        operation: Option<&str>,
        request: Option<&str>,
        cmd: &str,
    ) -> Result<(i64, bool)> {
        let mut db = self.0.lock();
        let tx = db.transaction()?;
        permitted(&tx, claim, "command")?;
        let inserted=tx.execute("INSERT INTO commands(owner,operation_id,request_id,command,status) VALUES(?,?,?,?,'running') ON CONFLICT(owner,operation_id) DO NOTHING",params![claim.id,operation,request,cmd])?==1;
        let id = if inserted {
            tx.last_insert_rowid()
        } else {
            tx.query_row(
                "SELECT session_id FROM commands WHERE owner=? AND operation_id=? AND command=?",
                params![claim.id, operation, cmd],
                |row| row.get(0),
            )
            .optional()?
            .context("Operation ID already used with a different command")?
        };
        tx.commit()?;
        Ok((id, inserted))
    }

    pub fn finish(
        &self,
        id: i64,
        status: &str,
        output: &str,
        exit: Option<i32>,
        cause: Option<&str>,
        elapsed_ms: u64,
        raw_bytes: usize,
        truncated: bool,
    ) -> Result<()> {
        let mut db = self.0.lock();
        let tx = db.transaction()?;
        ensure!(tx.execute("UPDATE commands SET status=?,output=?,exit_code=?,cause=?,elapsed_ms=? WHERE session_id=? AND status='running'",params![status,output,exit,cause,i64::try_from(elapsed_ms)?,id])?==1,"Session is no longer running");
        tx.execute(
            "INSERT INTO results(session_id,raw_bytes,truncated) VALUES(?,?,?)",
            params![id, i64::try_from(raw_bytes)?, truncated],
        )?;
        tx.commit()?;
        Ok(())
    }

    pub fn offer(&self, id: i64) -> Result<i64> {
        Ok(self.0.lock().query_row(
            "INSERT INTO results(session_id,offered_at) VALUES(?,unixepoch())
             ON CONFLICT(session_id) DO UPDATE SET offered_at=coalesce(offered_at,excluded.offered_at)
             RETURNING offered_at",
            [id], |row| row.get(0))?)
    }

    pub fn receipt(&self, claim: &Claim, id: i64) -> Result<Value> {
        self.select(claim, Some(id), None)?
            .pop()
            .context("Session is not owned by this claim")
    }

    pub fn receipts(
        &self,
        claim: &Claim,
        operation: Option<&str>,
        cursor: Option<usize>,
        max_bytes: Option<usize>,
    ) -> Result<Vec<Value>> {
        ensure!(
            operation.is_some() || (cursor.is_none() && max_bytes.is_none()),
            "Select an operation_id to page a result"
        );
        let mut results = self.select(claim, None, operation)?;
        let start = cursor.unwrap_or_default();
        let budget = max_bytes.unwrap_or(LIMIT);
        ensure!((1..=LIMIT).contains(&budget), "Invalid result page size");
        if let Some(result) = results.first_mut().filter(|_| operation.is_some()) {
            let output = result["output"]
                .as_str()
                .context("Missing captured output")?;
            ensure!(output.is_char_boundary(start), "Invalid result cursor");
            let end = output.floor_char_boundary((start + budget).min(output.len()));
            ensure!(
                end > start || end == output.len(),
                "Increase max_bytes to fit the next character"
            );
            let next = (end < output.len()).then_some(end);
            if start > 0 || next.is_some() {
                result["output"] = json!(&output[start..end]);
            }
            result["next_cursor"] = json!(next);
        }
        Ok(results)
    }

    pub(crate) fn commands(
        &self,
        reference: &str,
        generation: i64,
        id: Option<i64>,
    ) -> Result<Option<Vec<Value>>> {
        let db = self.0.lock();
        let latest: Option<i64> = db.query_row(
            "SELECT max(id) FROM claims WHERE reference=?",
            [reference],
            |row| row.get(0),
        )?;
        if latest != Some(generation) {
            return Ok(None);
        }
        Self::results(&db, generation, id, None).map(Some)
    }

    fn select(
        &self,
        claim: &Claim,
        id: Option<i64>,
        operation: Option<&str>,
    ) -> Result<Vec<Value>> {
        let db = self.0.lock();
        current(&db, claim)?;
        Self::results(&db, claim.id, id, operation)
    }

    fn results(
        db: &Connection,
        owner: i64,
        id: Option<i64>,
        operation: Option<&str>,
    ) -> Result<Vec<Value>> {
        let mut query = db.prepare(
            "SELECT session_id, operation_id, request_id, status, exit_code, cause,
            elapsed_ms, CASE WHEN ?2 IS NOT NULL OR ?3 IS NOT NULL THEN output END,
            octet_length(output),raw_bytes,offered_at,truncated
            FROM commands LEFT JOIN results USING(session_id)
            WHERE owner=?1 AND (?2 IS NULL OR session_id=?2) AND (?3 IS NULL OR operation_id=?3)
            ORDER BY session_id",
        )?;
        let mut rows = query.query(params![owner, id, operation])?;
        let mut result = Vec::new();
        while let Some(row) = rows.next()? {
            result.push(json!({
                "session_id":row.get::<_,i64>(0)?,
                "operation_id":row.get::<_,Option<String>>(1)?,
                "request_id":row.get::<_,Option<String>>(2)?,
                "status":row.get::<_,String>(3)?,
                "exit_code":row.get::<_,Option<i32>>(4)?,
                "cause":row.get::<_,Option<String>>(5)?,
                "elapsed_ms":row.get::<_,Option<i64>>(6)?,
                "output":row.get::<_,Option<String>>(7)?,
                "byte_length":row.get::<_,i64>(8)?,
                "raw_bytes":row.get::<_,Option<i64>>(9)?,
                "truncated":row.get::<_,Option<bool>>(11)?,
                "offered_at":row.get::<_,Option<i64>>(10)?,
                "remote_receipt":"unknown"
            }));
        }
        Ok(result)
    }
}
