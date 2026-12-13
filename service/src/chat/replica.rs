use super::{Failure, Reply};
use rusqlite::{Connection, OpenFlags, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{env, fs, io::ErrorKind, os::unix::fs::DirBuilderExt, path::PathBuf};

pub(super) fn path(account: &str) -> Result<PathBuf, Failure> {
    let data = env::var_os("XDG_DATA_HOME")
        .map(PathBuf::from)
        .or_else(|| dirs::home_dir().map(|p| p.join(".local/share")))
        .ok_or(Failure::NoCache)?;
    Ok(data
        .join("chat-on-steroids/browser-chat")
        .join(format!("{account}.sqlite")))
}

pub(super) fn verify(db: &Connection, account: &str) -> Result<(), Failure> {
    if db.query_row("pragma user_version", [], |r| r.get::<_, i64>(0))? != 6 {
        return Err(Failure::Version);
    }
    if !db
        .prepare("select 1 from meta where key='account' and value=?")?
        .exists([account])?
    {
        return Err(Failure::Account);
    }
    Ok(())
}

pub(super) fn writer(account: &str) -> Result<Connection, Failure> {
    let path = path(account)?;
    let dir = path.parent().ok_or(Failure::NoCache)?;
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(dir)
        .map_err(|_| Failure::Database)?;
    if !path.try_exists().map_err(|_| Failure::Database)? {
        let file = tempfile::NamedTempFile::new_in(dir).map_err(|_| Failure::Database)?;
        let mut initial = Connection::open(file.path())?;
        let tx = initial.transaction()?;
        tx.execute_batch(include_str!("replica.sql"))?;
        tx.execute("insert into meta(key,value) values('account',?)", [account])?;
        tx.commit()?;
        initial.close().map_err(|_| Failure::Database)?;
        if let Err(error) = file.persist_noclobber(&path)
            && error.error.kind() != ErrorKind::AlreadyExists
        {
            return Err(Failure::Database);
        }
    }
    let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
    verify(&db, account)?;
    db.pragma_update(None, "journal_mode", "wal")?;
    db.pragma_update(None, "secure_delete", true)?;
    Ok(db)
}

use anyhow::{Context, Result, ensure};
use sha2::{Digest, Sha256};
#[derive(Deserialize)]
struct Item {
    title: Option<String>,
    #[serde(deserialize_with = "timestamp")]
    create_time: f64,
    #[serde(deserialize_with = "timestamp")]
    update_time: f64,
    gizmo_id: Option<String>,
    is_archived: Option<bool>,
    is_starred: Option<bool>,
}

fn timestamp<'de, D: serde::Deserializer<'de>>(data: D) -> Result<f64, D::Error> {
    use serde::de::Error;
    let value = Value::deserialize(data)?;
    match value {
        Value::String(text) => Ok(chrono::DateTime::parse_from_rfc3339(&text)
            .map_err(D::Error::custom)?
            .timestamp_micros() as f64
            / 1_000_000.0),
        Value::Number(n) => n
            .as_f64()
            .ok_or_else(|| D::Error::custom("Invalid timestamp")),
        _ => Err(D::Error::custom("Missing timestamp")),
    }
}

fn hash(id: &str, title: &str, created: f64, updated: f64) -> String {
    let key = json!({"create_time":created,"id":id,"title":title,"update_time":updated});
    format!("{:x}", Sha256::digest(key.to_string()))
}

pub(super) fn store(db: &mut Connection, id: &str, raw: Value, operation: &str) -> Result<()> {
    ensure!(
        raw["conversation_id"] == id && raw["is_temporary_chat"] != true,
        "Unexpected conversation"
    );
    let graph = super::graph::project(&raw, id, None)
        .map_err(|_| anyhow::anyhow!("Cannot read conversation graph"))?;
    let messages = graph["messages"].as_array().context("Missing messages")?;
    let state = if messages.iter().any(|m| m["afterGap"] == true) {
        "partial"
    } else {
        "verified"
    };
    let text = messages
        .iter()
        .filter_map(|m| m["text"].as_str())
        .collect::<Vec<_>>()
        .join("\n");
    let mut zipped = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
    serde_json::to_writer(&mut zipped, &raw)?;
    let bytes = zipped.finish()?;
    let item: Item = serde_json::from_value(raw).context("Invalid conversation metadata")?;
    let title = item.title.unwrap_or_default();
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let old = tx
        .query_row("select state from chat where id=?", [id], |r| {
            r.get::<_, String>(0)
        })
        .optional()?;
    tx.execute("insert into chat(id,title,create_time,update_time,project_id,archived,pinned,index_hash,state,body,read_at)
        values(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
        on conflict(id) do update set title=excluded.title,create_time=excluded.create_time,update_time=excluded.update_time,
        project_id=coalesce(excluded.project_id,chat.project_id),archived=excluded.archived,pinned=excluded.pinned,
        index_hash=coalesce(chat.list_hash,excluded.index_hash),state=excluded.state,body=excluded.body,read_at=excluded.read_at",
        params![id,title,item.create_time,item.update_time,item.gizmo_id.filter(|s|s.starts_with("g-p-")),
        item.is_archived.unwrap_or(false),item.is_starred.unwrap_or(false),hash(id,&title,item.create_time,item.update_time),state,bytes])?;
    tx.execute("delete from chat_text where id=?", [id])?;
    tx.execute(
        "insert into chat_text(id,title,text) values(?,?,?)",
        params![id, title, text],
    )?;
    tx.execute("insert into log(at,kind,chat,operation,facts) values(strftime('%Y-%m-%dT%H:%M:%fZ','now'),'transition',?,?,?)",
        params![id,operation,json!({"machine":"CachedRecord","from":old.as_deref().unwrap_or("absent"),"to":state,"evidence":"Conversation read returned HTTP 200"}).to_string()])?;
    tx.commit()?;
    Ok(())
}
pub(super) fn activity(db: &Connection, query: super::queries::Query) -> Reply {
    let (field, id) = match (query.chat, query.operation, query.sync) {
        (Some(id), None, None) => ("chat", id),
        (None, Some(id), None) => ("operation", id),
        (None, None, Some(id)) => ("sync", id),
        _ => return Err(Failure::Invalid),
    };
    if !(1..=100).contains(&id.encode_utf16().count()) {
        return Err(Failure::Invalid);
    }
    let offset = query
        .offset
        .as_deref()
        .unwrap_or("0")
        .parse::<u32>()
        .map_err(|_| Failure::Invalid)?;
    let mut stmt=db.prepare(&format!("select seq,at,kind,chat,operation,sync,facts from log where {field}=? order by seq limit 100 offset ?"))?;
    let mut rows = stmt.query(params![id, offset])?;
    let mut items = Vec::new();
    while let Some(row) = rows.next()? {
        let facts: Value = serde_json::from_str(&row.get::<_, String>(6)?)?;
        items.push(json!({"seq":row.get::<_,i64>(0)?,"at":row.get::<_,String>(1)?,"kind":row.get::<_,String>(2)?,
        "chat":row.get::<_,Option<String>>(3)?,"operation":row.get::<_,Option<String>>(4)?,"sync":row.get::<_,Option<String>>(5)?,"facts":facts}));
    }
    Ok(json!({"items":items}))
}
