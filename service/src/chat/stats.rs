use super::{Failure, graph, replica};
use rusqlite::{Connection, params};
use serde_json::Value;
use tiktoken_rs::o200k_base_singleton;

pub(super) fn store(db: &Connection, id: &str, raw: &Value, body: &Value) -> Result<(), Failure> {
    let tokenizer = o200k_base_singleton();
    let tokens = |text: &Value| tokenizer.count_ordinary(text.as_str().unwrap_or_default());
    let mut turns = 0;
    let mut total = 0;
    let mut last: Option<f64> = None;
    for message in graph::branch(body) {
        turns += i64::from(message["role"] == "user");
        total += tokens(&message["text"]);
        for step in message["steps"].as_array().into_iter().flatten() {
            total += tokens(
                &step[if step["kind"] == "call" {
                    "arguments"
                } else {
                    "text"
                }],
            );
        }
        let at = message["id"]
            .as_str()
            .and_then(|key| raw["mapping"][key]["message"]["create_time"].as_f64());
        last = last.into_iter().chain(at).reduce(f64::max);
    }
    db.execute(
        "insert or replace into chat_stats(chat,read_at,turns,tokens,last_message_time)
        select id,read_at,?2,?3,?4 from chat where id=?1",
        params![id, turns, total as i64, last],
    )?;
    Ok(())
}

pub(super) fn update(db: &Connection) -> Result<(), Failure> {
    db.execute(
        "delete from chat_stats where chat not in
        (select id from chat where body is not null and temporary=0)",
        [],
    )?;
    let missing = db
        .prepare(
            "select id from chat where body is not null and temporary=0 and not exists
            (select 1 from chat_stats s where s.chat=chat.id and s.read_at=chat.read_at)",
        )?
        .query_map([], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for id in missing {
        let bytes: Vec<u8> =
            db.query_row("select body from chat where id=?", [&id], |row| row.get(0))?;
        replica::unzip(&bytes)
            .and_then(|raw| {
                let body = graph::project(&raw, &id, None)?;
                store(db, &id, &raw, &body)
            })
            .map_err(|_| Failure::Count(id))?;
    }
    Ok(())
}
