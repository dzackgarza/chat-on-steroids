use super::{Failure, Reply, graph, replica, session};
use axum::{
    Json,
    extract::{Query, rejection::QueryRejection},
};
use cos_service::citations::search_text;
use rusqlite::{Connection, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    sync::{LazyLock, Mutex},
};

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Scope {
    User,
    Assistant,
    Both,
}

#[derive(Deserialize)]
pub(super) struct Search {
    q: String,
    scope: Scope,
}

struct Index {
    db: Connection,
    chats: HashMap<String, String>,
}

static INDEXES: LazyLock<Mutex<HashMap<String, Index>>> = LazyLock::new(Mutex::default);

pub(super) async fn read(
    query: Result<Query<Search>, QueryRejection>,
) -> Result<Json<Value>, Failure> {
    let Query(query) = query.map_err(|_| Failure::Invalid)?;
    if !(1..=200).contains(&query.q.trim().encode_utf16().count()) {
        return Err(Failure::Invalid);
    }
    let account = session()?.account_id;
    tokio::task::spawn_blocking(move || search(&account, &query))
        .await
        .map_err(|_| Failure::Database)?
        .map(Json)
}

impl Index {
    fn open() -> rusqlite::Result<Self> {
        let db = Connection::open_in_memory()?;
        db.execute_batch(
            "create virtual table text using fts5(user, assistant, chat unindexed,
                message unindexed, tokenize='unicode61 remove_diacritics 0');
            create virtual table word using fts5vocab(text, row);",
        )?;
        Ok(Self {
            db,
            chats: HashMap::new(),
        })
    }

    fn update(&mut self, replica: &Connection) -> Result<(), Failure> {
        let held = replica
            .prepare(
                "select id,read_at from chat where temporary=0 and state!='confirmedRemoved'
                and body is not null",
            )?
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<HashMap<String, String>>>()?;
        let tx = self.db.transaction()?;
        for (chat, at) in &self.chats {
            if held.get(chat) != Some(at) {
                tx.execute("delete from text where chat=?", [chat])?;
            }
        }
        for (chat, at) in &held {
            if self.chats.get(chat) == Some(at) {
                continue;
            }
            let body = "select body from chat where id=?";
            let body: Vec<u8> = replica.query_row(body, [chat], |r| r.get(0))?;
            let shown = graph::project(&replica::unzip(&body)?, chat, None)?;
            for message in shown["messages"].as_array().into_iter().flatten() {
                let text = search_text(message);
                if text.trim().is_empty() {
                    continue;
                }
                let (user, assistant) = match message["role"].as_str() {
                    Some("user") => (text.as_str(), ""),
                    _ => ("", text.as_str()),
                };
                tx.execute(
                    "insert into text(user,assistant,chat,message) values(?,?,?,?)",
                    params![user, assistant, chat, message["id"].as_str()],
                )?;
            }
        }
        tx.commit()?;
        self.chats = held;
        Ok(())
    }

    fn expression(&self, query: &Search) -> rusqlite::Result<Option<String>> {
        let words = self
            .db
            .prepare("select term from word")?
            .query_map([], |r| r.get(0))?
            .collect::<rusqlite::Result<Vec<String>>>()?;
        let lower = query.q.to_lowercase();
        let terms: Vec<String> = lower
            .split(|c: char| !c.is_alphanumeric())
            .filter(|term| !term.is_empty())
            .map(|term| {
                let allowed = (term.chars().count() + 2) / 5;
                let near = words
                    .iter()
                    .filter(|word| allowed > 0 && strsim::levenshtein(term, word) <= allowed)
                    .map(|word| format!(" OR \"{word}\""));
                format!("(\"{term}\" *{})", near.collect::<String>())
            })
            .collect();
        let columns = match query.scope {
            Scope::User => "user",
            Scope::Assistant => "assistant",
            Scope::Both => "user assistant",
        };
        Ok((!terms.is_empty()).then(|| format!("{{{columns}}} : ({})", terms.join(" AND "))))
    }

    fn hits(&self, query: &Search) -> rusqlite::Result<Vec<Value>> {
        let Some(expression) = self.expression(query)? else {
            return Ok(Vec::new());
        };
        let mut seen = HashSet::new();
        let mut items = Vec::new();
        let mut stmt = self.db.prepare(
            "select chat,message,-rank,highlight(text,0,char(1),'')||highlight(text,1,char(1),'')
            from text where text match ? order by rank,rowid",
        )?;
        let mut rows = stmt.query([expression])?;
        while let Some(row) = rows.next()? {
            let chat: String = row.get(0)?;
            if !seen.insert(chat.clone()) {
                continue;
            }
            let marked: String = row.get(3)?;
            let first = marked.chars().take_while(|c| *c != '\u{1}').count();
            let fragment: String = marked
                .chars()
                .filter(|c| *c != '\u{1}')
                .skip(first.saturating_sub(60))
                .take(180)
                .collect();
            items.push(json!({"id":chat,"messageId":row.get::<_, String>(1)?,
                "score":row.get::<_, f64>(2)?,"fragment":fragment}));
        }
        Ok(items)
    }
}

fn search(account: &str, query: &Search) -> Reply {
    let replica = replica::writer(account)?;
    let mut indexes = INDEXES.lock().map_err(|_| Failure::Database)?;
    if !indexes.contains_key(account) {
        indexes.insert(account.to_owned(), Index::open()?);
    }
    let index = indexes.get_mut(account).ok_or(Failure::Database)?;
    index.update(&replica)?;
    let texts = index
        .db
        .prepare("select distinct chat from text")?
        .query_map([], |r| r.get(0))?
        .collect::<rusqlite::Result<HashSet<String>>>()?;
    let missing = replica
        .prepare("select id from chat where temporary=0 and state!='confirmedRemoved'")?
        .query_map([], |r| r.get::<_, String>(0))?
        .filter(|id| id.as_ref().map_or(true, |id| !texts.contains(id)))
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(json!({"items":index.hits(query)?,"missing":missing.len(),"missingIds":missing}))
}
