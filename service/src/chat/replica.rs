use super::{Failure, Reply, queries::valid_uuid, session, tree};
use chrono::DateTime;
use flate2::read::GzDecoder;
use rusqlite::{Connection, OpenFlags, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
#[cfg(unix)]
use std::os::unix::fs::DirBuilderExt;
use std::{
    env, fs,
    io::{BufReader, ErrorKind},
    path::PathBuf,
};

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

pub(super) fn state(account: &str, chat: &str) -> Result<Option<String>, Failure> {
    let sql = "select state from chat where id=?";
    Ok(writer(account)?
        .query_row(sql, [chat], |r| r.get(0))
        .optional()?)
}

pub(super) fn unzip(body: &[u8]) -> Reply {
    serde_json::from_reader(BufReader::new(GzDecoder::new(body))).map_err(|_| Failure::Conflict)
}

pub(super) fn stored(account: &str, chat: &str) -> Result<Option<(Value, i64)>, Failure> {
    let path = path(account)?;
    if !path.try_exists().map_err(|_| Failure::Database)? {
        return Ok(None);
    }
    let db = Connection::open_with_flags(&path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    verify(&db, account)?;
    let row = db
        .query_row(
            "select body,read_at from chat where id=? and temporary=0
            and body is not null and read_at is not null",
            [chat],
            |r| Ok((r.get::<_, Vec<u8>>(0)?, r.get::<_, String>(1)?)),
        )
        .optional()?;
    let Some((body, at)) = row else {
        return Ok(None);
    };
    let body = unzip(&body)?;
    let at = DateTime::parse_from_rfc3339(&at).map_err(|_| Failure::Conflict)?;
    Ok(Some((body, at.timestamp_millis())))
}

pub(super) fn writer(account: &str) -> Result<Connection, Failure> {
    let path = path(account)?;
    let dir = path.parent().ok_or(Failure::NoCache)?;
    let mut builder = fs::DirBuilder::new();
    #[cfg(unix)]
    builder.mode(0o700);
    builder
        .recursive(true)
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
    db.execute_batch(
        "create table if not exists chat_stats(
            chat text primary key,read_at text not null,
            turns integer not null,tokens integer not null,last_message_time real)",
    )?;
    Ok(db)
}

pub(super) fn draft(db: &Connection, chat: &str) -> Reply {
    if chat != "new" && !valid_uuid(chat) {
        return Err(Failure::Invalid);
    }
    let draft = db
        .query_row("select text,at from draft where chat=?", [chat], |r| {
            Ok(json!({"text":r.get::<_,String>(0)?,"at":r.get::<_,String>(1)?}))
        })
        .optional()?;
    Ok(json!({"draft":draft}))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Draft {
    chat: String,
    text: String,
}

pub(super) async fn save_draft(
    axum::Json(input): axum::Json<Draft>,
) -> Result<axum::Json<Value>, Failure> {
    if input.chat != "new" && !valid_uuid(&input.chat)
        || input.text.encode_utf16().count() > 1_048_576
    {
        return Err(Failure::Invalid);
    }
    let db = writer(&session()?.account_id)?;
    if input.text.is_empty() {
        db.execute("delete from draft where chat=?", [input.chat])?;
    } else {
        db.execute(
            "insert into draft(chat,text,at) values(?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
            on conflict(chat) do update set text=excluded.text,at=excluded.at",
            params![input.chat, input.text],
        )?;
    }
    Ok(axum::Json(json!({"saved":true})))
}

pub(super) fn view(db: &Connection) -> Reply {
    let saved: String = db.query_row(
        "select coalesce((select value from meta where key='view'),'{}')",
        [],
        |r| r.get(0),
    )?;
    let mut value = json!({"theme":"system","power":null,"version":null,"ctrlEnterToSend":false,"unread":[],"pins":[],
        "sidebar":false,"organisation":"project","chat":null});
    merge_view(&mut value, serde_json::from_str(&saved)?).map_err(|_| Failure::Database)?;
    Ok(value)
}

fn merge_view(value: &mut Value, patch: Value) -> Result<(), Failure> {
    for (field, entry) in patch.as_object().ok_or(Failure::Invalid)? {
        let valid = match field.as_str() {
            "theme" => matches!(entry.as_str(), Some("system" | "dark" | "light")),
            "ctrlEnterToSend" | "sidebar" => entry.is_boolean(),
            "organisation" => matches!(entry.as_str(), Some("project" | "list")),
            "chat" => entry.is_null() || entry.as_str().is_some_and(valid_uuid),
            "power" => {
                entry.is_null()
                    || matches!(
                        entry.as_str(),
                        Some("instant" | "medium" | "high" | "extraHigh" | "pro")
                    )
            }
            "version" => entry.is_null() || entry.as_str().is_some_and(|id| !id.is_empty()),
            "unread" | "pins" => entry.as_array().is_some_and(|items| {
                let pin = field == "pins";
                (pin || items.len() <= 10_000)
                    && items.iter().all(|item| {
                        let Some(id) = item["id"].as_str() else {
                            return false;
                        };
                        item["at"].is_u64()
                            && if pin {
                                matches!(item["kind"].as_str(), Some("chat" | "project"))
                                    && (1..=100).contains(&id.encode_utf16().count())
                                    && item.as_object().is_some_and(|o| o.len() == 3)
                            } else {
                                valid_uuid(id) && item.as_object().is_some_and(|o| o.len() == 2)
                            }
                    })
            }),
            _ => false,
        };
        if !valid {
            return Err(Failure::Invalid);
        }
        value[field] = entry.clone();
    }
    Ok(())
}

pub(super) async fn save_view(
    axum::Json(patch): axum::Json<Value>,
) -> Result<axum::Json<Value>, Failure> {
    let mut db = writer(&session()?.account_id)?;
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let mut value = view(&tx)?;
    merge_view(&mut value, patch)?;
    tx.execute("insert into meta(key,value) values('view',?) on conflict(key) do update set value=excluded.value",[value.to_string()])?;
    tx.commit()?;
    Ok(axum::Json(value))
}
use anyhow::{Context, Result, ensure};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;

#[derive(Deserialize)]
pub(super) struct Item {
    pub id: String,
    title: Option<String>,
    #[serde(deserialize_with = "timestamp")]
    create_time: f64,
    #[serde(deserialize_with = "timestamp")]
    pub update_time: f64,
    pub gizmo_id: Option<String>,
    pub is_archived: Option<bool>,
    pub is_starred: Option<bool>,
    pub is_temporary_chat: Option<bool>,
}

impl Item {
    pub(super) fn hash(&self) -> String {
        hash(
            &self.id,
            self.title.as_deref().unwrap_or_default(),
            self.create_time,
            self.update_time,
        )
    }
}

pub(super) fn timestamp<'de, D: serde::Deserializer<'de>>(data: D) -> Result<f64, D::Error> {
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

pub(super) fn list(
    db: &mut Connection,
    items: BTreeMap<String, (Item, bool)>,
    projects: Option<BTreeMap<String, String>>,
    sync: &str,
    checkpoint: Option<&str>,
) -> Result<()> {
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    if let Some(projects) = &projects {
        tx.execute("delete from project", [])?;
        for (id, name) in projects {
            tx.execute(
                "insert into project(id,name) values(?,?)",
                params![id, name],
            )?;
        }
        tree::link(&tx)?;
    }
    let listed = items.len();
    for (id, (item, sidebar)) in items {
        ensure!(valid_uuid(&id), "Invalid list identity");
        let title = item.title.unwrap_or_default();
        let index = hash(&id, &title, item.create_time, item.update_time);
        let project = item
            .gizmo_id
            .filter(|id| projects.as_ref().is_none_or(|p| p.contains_key(id)));
        let before=tx.query_row("select title,create_time,update_time,index_hash,body is not null,state,list_time,list_hash from chat where id=?",[&id],|r|
            Ok((r.get::<_,String>(0)?,r.get::<_,f64>(1)?,r.get::<_,f64>(2)?,r.get::<_,String>(3)?,r.get::<_,bool>(4)?,r.get::<_,String>(5)?,r.get::<_,Option<f64>>(6)?,r.get::<_,Option<String>>(7)?))).optional()?;
        if let Some((name, created, updated, old, held, state, list_time, list_hash)) = before {
            if list_time.is_some_and(|latest| item.update_time < latest) {
                continue;
            }
            let changed = held
                && index != old
                && (title != name
                    || created != item.create_time
                    || item.update_time > updated
                        && (sidebar || old != hash(&id, &name, created, updated)));
            tx.execute("update chat set title=?2,list_time=?3,list_hash=?4,archived=coalesce(?5,archived),pinned=coalesce(?6,pinned),project_id=?7,
                index_hash=case when ?8 then ?4 else index_hash end where id=?1",
                params![id,title,item.update_time,index,item.is_archived,item.is_starred,project,held&&!changed])?;
            let refused = matches!(state.as_str(), "inaccessible" | "confirmedRemoved");
            if changed && state == "verified" || refused && list_hash.as_ref() != Some(&index) {
                let next = if held { "stale" } else { "absent" };
                tx.execute("update chat set state=? where id=?", [next, &id])?;
                transition(
                    &tx,
                    &id,
                    Source::Sync(sync),
                    &state,
                    next,
                    "List entry changed",
                )?;
            }
        } else {
            tx.execute("insert into chat(id,title,create_time,update_time,list_time,archived,pinned,project_id,index_hash,list_hash,state)
                values(?1,?2,?3,?4,?4,?5,?6,?7,?8,?8,'absent')",
                params![id,title,item.create_time,item.update_time,item.is_archived.unwrap_or(false),item.is_starred.unwrap_or(false),project,index])?;
            tree::place(&tx, &id, project.as_deref())?;
        }
    }
    if projects.is_some() {
        tx.execute("insert or replace into meta(key,value) values('complete_list_at',strftime('%Y-%m-%dT%H:%M:%fZ','now'))",[])?;
    }
    if let Some(scope) = checkpoint {
        let prefix = format!("sync_page:{scope}:");
        tx.execute(
            "delete from meta where substr(key,1,length(?1))=?1",
            [prefix],
        )?;
        tx.execute(
            "insert or replace into meta(key,value) values(?,?)",
            params![format!("sync_pending:{scope}"), listed.to_string()],
        )?;
    }
    tx.commit()?;
    Ok(())
}

#[derive(Clone, Copy)]
pub(super) enum Source<'a> {
    Sync(&'a str),
    Operation(&'a str),
}

fn transition(
    db: &Connection,
    id: &str,
    source: Source<'_>,
    from: &str,
    to: &str,
    evidence: &str,
) -> Result<()> {
    let (sync, operation) = match source {
        Source::Sync(key) => (Some(key), None),
        Source::Operation(key) => (None, Some(key)),
    };
    db.execute("insert into log(at,kind,chat,sync,operation,facts) values(strftime('%Y-%m-%dT%H:%M:%fZ','now'),'transition',?,?,?,?)",
        params![id,sync,operation,json!({"machine":"CachedRecord","from":from,"to":to,"evidence":evidence}).to_string()])?;
    Ok(())
}

pub(super) fn store(
    db: &mut Connection,
    id: &str,
    mut raw: Value,
    source: Source<'_>,
) -> Result<()> {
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
        .map(cos_service::citations::search_text)
        .collect::<Vec<_>>()
        .join("\n");
    let mut zipped = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
    serde_json::to_writer(&mut zipped, &raw)?;
    let bytes = zipped.finish()?;
    raw["id"] = json!(id);
    let item = Item::deserialize(&raw).context("Invalid conversation metadata")?;
    let title = item.title.unwrap_or_default();
    let project = item.gizmo_id.filter(|id| id.starts_with("g-p-"));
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
        params![id,title,item.create_time,item.update_time,project,
        item.is_archived.unwrap_or(false),item.is_starred.unwrap_or(false),hash(id,&title,item.create_time,item.update_time),state,bytes])?;
    if old.is_none() {
        tree::place(&tx, id, project.as_deref())?;
    }
    tx.execute("delete from chat_text where id=?", [id])?;
    tx.execute(
        "insert into chat_text(id,title,text) values(?,?,?)",
        params![id, title, text],
    )?;
    super::stats::store(&tx, id, &raw, &graph)
        .map_err(|_| anyhow::anyhow!("The count of chat {id} failed"))?;
    transition(
        &tx,
        id,
        source,
        old.as_deref().unwrap_or("absent"),
        state,
        "Conversation read returned HTTP 200",
    )?;
    tx.commit()?;
    Ok(())
}

#[derive(Deserialize)]
#[serde(tag = "scope", rename_all = "lowercase", deny_unknown_fields)]
pub(super) enum Cache {
    Chat {
        id: String,
    },
    #[serde(rename = "all chats")]
    All,
    #[serde(rename = "activity log")]
    Log,
}

pub(super) async fn clear(
    axum::Json(scope): axum::Json<Cache>,
) -> Result<axum::Json<Value>, Failure> {
    let mut db = writer(&session()?.account_id)?;
    let (label, chat) = match scope {
        Cache::Log => {
            db.execute("delete from log", [])?;
            return Ok(axum::Json(json!({"cleared":"activity log"})));
        }
        Cache::All => ("all chats", None),
        Cache::Chat { id } if valid_uuid(&id) => ("chat", Some(id)),
        _ => return Err(Failure::Invalid),
    };
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    tx.execute("insert into log(at,kind,chat,facts)
        select strftime('%Y-%m-%dT%H:%M:%fZ','now'),'transition',id,
        json_object('machine','CachedRecord','from',state,'to','absent','evidence','The owner cleared the local copy.')
        from chat where id=?1 or (?1 is null and body is not null)",[&chat])?;
    tx.execute("delete from chat_text where id=?1 or (?1 is null and id in (select id from chat where body is not null))",[&chat])?;
    tx.execute("update chat set state='absent',body=null,read_at=null where id=?1 or (?1 is null and body is not null)",[&chat])?;
    tx.execute(
        "delete from chat_stats where chat not in (select id from chat where body is not null)",
        [],
    )?;
    tx.commit()?;
    Ok(axum::Json(json!({"cleared":label})))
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

pub(super) fn refused(
    account: &str,
    chat: &str,
    sync: &str,
    status: u16,
    deleted: bool,
) -> Result<()> {
    let mut db =
        writer(account).map_err(|_| anyhow::anyhow!("Cannot record conversation refusal"))?;
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    if let Some(previous) = tx
        .query_row("select state from chat where id=?", [chat], |r| {
            r.get::<_, String>(0)
        })
        .optional()?
    {
        let state = if deleted {
            "confirmedRemoved"
        } else {
            "inaccessible"
        };
        tx.execute("update chat set state=? where id=?", params![state, chat])?;
        transition(
            &tx,
            chat,
            Source::Sync(sync),
            &previous,
            state,
            &format!("Conversation read returned HTTP {status}"),
        )?;
    }
    tx.commit()?;
    Ok(())
}
