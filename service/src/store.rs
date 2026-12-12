use std::path::{Path, PathBuf};

use anyhow::{Context, Result, ensure};
use parking_lot::Mutex;
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

pub struct Store(Mutex<Connection>);

#[derive(Clone)]
pub struct Claim {
    pub id: i64,
    pub name: String,
    pub token: String,
    pub workspace: PathBuf,
}

fn reference(name: &str) -> String {
    format!("ws-exec-{:x}", Sha256::digest(name))
}

impl Claim {
    pub fn reference(&self) -> String {
        reference(&self.name)
    }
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
    pub fn open(path: &Path) -> Result<Self> {
        let db = Connection::open(path)?;
        db.execute_batch("
          PRAGMA foreign_keys=ON;
          CREATE TABLE IF NOT EXISTS claims(
            id INTEGER PRIMARY KEY, name TEXT NOT NULL, reference TEXT NOT NULL,
            token TEXT UNIQUE NOT NULL, workspace TEXT NOT NULL,
            released INTEGER NOT NULL DEFAULT 0, statement TEXT,
            activity INTEGER NOT NULL DEFAULT (unixepoch())
          );
          CREATE INDEX IF NOT EXISTS by_name ON claims(name,id);
          CREATE UNIQUE INDEX IF NOT EXISTS active ON claims(name) WHERE released=0;
          CREATE TABLE IF NOT EXISTS commands(
            session_id INTEGER PRIMARY KEY, owner INTEGER NOT NULL REFERENCES claims(id),
            operation_id TEXT, request_id TEXT, command TEXT NOT NULL, status TEXT NOT NULL,
            output TEXT NOT NULL DEFAULT '', exit_code INTEGER, cause TEXT, elapsed_ms INTEGER,
            UNIQUE(owner,operation_id)
          );
          CREATE TABLE IF NOT EXISTS coverage(
            owner INTEGER NOT NULL REFERENCES claims(id), path TEXT NOT NULL,
            first INTEGER NOT NULL, last INTEGER NOT NULL, total INTEGER NOT NULL,
            PRIMARY KEY(owner,path,first)
          );
          UPDATE commands SET status='unresolved', cause='Service stopped without terminal evidence' WHERE status='running';
        ")?;
        Ok(Self(Mutex::new(db)))
    }

    pub fn start(&self, name: &str, workspace: &Path) -> Result<Claim> {
        self.issue(name, Some(workspace))
    }

    pub fn resume(&self, name: &str) -> Result<Claim> {
        self.issue(name, None)
    }

    fn issue(&self, name: &str, workspace: Option<&Path>) -> Result<Claim> {
        let mut db = self.0.lock();
        let tx = db.transaction()?;
        let previous=tx.query_row("SELECT id,name,workspace,released,unixepoch()-activity FROM claims WHERE name=?1 OR reference=?1 ORDER BY id DESC LIMIT 1",[name],|row|Ok((row.get::<_,i64>(0)?,row.get::<_,String>(1)?,row.get::<_,String>(2)?,row.get::<_,bool>(3)?,row.get::<_,i64>(4)?))).optional()?;
        let (name, workspace) = if let Some(path) = workspace {
            ensure!(
                previous.is_none()
                    && !tx
                        .prepare("SELECT 1 FROM claims WHERE name=?")?
                        .exists([reference(name)])?,
                "WORKSTREAM_ALREADY_EXISTS"
            );
            (
                name.to_owned(),
                path.to_str().context("Invalid workspace path")?.to_owned(),
            )
        } else {
            let (id, name, workspace, released, idle) = previous.context("WORKSTREAM_NOT_FOUND")?;
            ensure!(released || idle >= 120, "WORKSTREAM_HELD");
            ensure!(
                !tx.prepare("SELECT 1 FROM commands WHERE owner=? AND status='running'")?
                    .exists([id])?,
                "WORKSTREAM_BUSY"
            );
            tx.execute("UPDATE claims SET released=1 WHERE id=?", [id])?;
            (name, workspace)
        };
        let token = format!("wl_{}", crate::token());
        tx.execute(
            "INSERT INTO claims(name,reference,workspace,token) VALUES(?,?,?,?)",
            params![name, reference(&name), workspace, token],
        )?;
        let id = tx.last_insert_rowid();
        tx.commit()?;
        Ok(Claim {
            id,
            name,
            token,
            workspace: workspace.into(),
        })
    }

    pub fn claim(&self, token: &str) -> Result<Claim> {
        self.lookup(token, false)
    }
    pub fn completion_claim(&self, token: &str) -> Result<Claim> {
        self.lookup(token, true)
    }

    fn lookup(&self, token: &str, completion: bool) -> Result<Claim> {
        let db = self.0.lock();
        let claim=db.query_row("SELECT id,name,workspace FROM claims c WHERE token=?1 AND (released=0 OR (?2 AND statement IS NOT NULL AND NOT EXISTS(SELECT 1 FROM claims WHERE name=c.name AND id>c.id)))",
          params![token,completion],|row|Ok(Claim{id:row.get(0)?,name:row.get(1)?,workspace:PathBuf::from(row.get::<_,String>(2)?),token:token.to_owned()})).optional()?.context("WORKSTREAM_CLAIM_UNRECOGNIZED")?;
        db.execute(
            "UPDATE claims SET activity=unixepoch() WHERE id=?",
            [claim.id],
        )?;
        Ok(claim)
    }

    pub fn done(&self, claim: &Claim, statement: &str) -> Result<()> {
        let db = self.0.lock();
        ensure!(db.execute("UPDATE claims SET released=1, statement=coalesce(statement,?1) WHERE id=?2 AND token=?3 AND NOT EXISTS(SELECT 1 FROM commands WHERE owner=?2 AND status='running') AND NOT EXISTS(SELECT 1 FROM claims WHERE name=?4 AND id>?2)",params![statement,claim.id,claim.token,claim.name])?==1,"WORKSTREAM_BUSY");
        Ok(())
    }

    pub fn workstreams(&self) -> Result<Vec<Value>> {
        let db = self.0.lock();
        let mut query=db.prepare("SELECT name,reference,workspace,released,(SELECT json_group_array(session_id) FROM commands WHERE owner=c.id) FROM claims c WHERE id=(SELECT max(id) FROM claims WHERE name=c.name) ORDER BY name")?;
        let mut rows = query.query([])?;
        let mut result = Vec::new();
        while let Some(row) = rows.next()? {
            result.push(json!({"id":row.get::<_,String>(0)?,"executionReference":row.get::<_,String>(1)?,"workspace":row.get::<_,String>(2)?,"released":row.get::<_,bool>(3)?,"receipts":serde_json::from_str::<Vec<i64>>(&row.get::<_,String>(4)?)?}));
        }
        Ok(result)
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
        current(&tx, claim)?;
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
    ) -> Result<()> {
        ensure!(self.0.lock().execute("UPDATE commands SET status=?,output=?,exit_code=?,cause=?,elapsed_ms=? WHERE session_id=? AND status='running'",params![status,output,exit,cause,i64::try_from(elapsed_ms)?,id])?==1,"Session is no longer running");
        Ok(())
    }

    pub fn receipt(&self, claim: &Claim, id: i64) -> Result<Value> {
        self.select(claim, Some(id), None)?
            .pop()
            .context("Session is not owned by this claim")
    }

    pub fn receipts(&self, claim: &Claim, operation: Option<&str>) -> Result<Vec<Value>> {
        self.select(claim, None, operation)
    }

    fn select(
        &self,
        claim: &Claim,
        id: Option<i64>,
        operation: Option<&str>,
    ) -> Result<Vec<Value>> {
        let db = self.0.lock();
        current(&db, claim)?;
        let mut query=db.prepare("SELECT json_object('session_id',session_id,'operation_id',operation_id,'request_id',request_id,'status',status,'exit_code',exit_code,'cause',cause,'elapsed_ms',elapsed_ms,'output',CASE WHEN ?2 IS NOT NULL OR ?3 IS NOT NULL THEN output END) FROM commands WHERE owner=?1 AND (?2 IS NULL OR session_id=?2) AND (?3 IS NULL OR operation_id=?3) ORDER BY session_id")?;
        let mut rows = query.query(params![claim.id, id, operation])?;
        let mut result = Vec::new();
        while let Some(row) = rows.next()? {
            result.push(serde_json::from_str(&row.get::<_, String>(0)?)?);
        }
        Ok(result)
    }
}
