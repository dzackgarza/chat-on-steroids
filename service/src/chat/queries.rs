use super::{Failure, Reply};
use chrono::{DateTime, SecondsFormat};
use rusqlite::{Connection, Row, params};
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::{Uuid, Variant};

#[derive(Default, Deserialize)]
pub(super) struct Query {
    pub(super) chat: Option<String>,
    pub(super) sync: Option<String>,
    pub(super) operation: Option<String>,
    pub(super) id: Option<String>,
    pub(super) find: Option<String>,
    q: Option<String>,
    project: Option<String>,
    archived: Option<bool>,
    pinned: Option<bool>,
    pub(super) offset: Option<String>,
}

#[derive(Deserialize)]
struct View {
    #[serde(default)]
    pins: Vec<Pin>,
}

#[derive(Deserialize)]
struct Pin {
    kind: String,
    id: String,
    #[serde(rename = "at")]
    _at: u64,
}

pub(super) fn valid_uuid(id: &str) -> bool {
    id.len() == 36
        && Uuid::parse_str(id).is_ok_and(|uuid| {
            uuid.is_nil()
                || uuid.is_max()
                || (uuid.get_variant() == Variant::RFC4122
                    && (1..=8).contains(&uuid.get_version_num()))
        })
}

const PINS: &str = "with recursive pins as (
    select value ->> '$.id' as target, value ->> '$.kind' as kind, value ->> '$.at' as pin_at, min(key)
    from json_each(?1, '$.pins') group by kind, target
)";

const CHAT: &str = "select c.id, c.title, c.state, c.archived, c.pinned, p.project, p.position, c.project_id,
                           c.read_at, c.create_time, coalesce(c.list_time, c.update_time) as updated, pin_at,
                           s.turns, s.tokens, s.last_message_time
                    from chat c left join local_place p on p.chat = c.id
                    left join chat_stats s on s.chat = c.id and s.read_at = c.read_at
                    left join pins on pins.kind = 'chat' and pins.target = c.id";

const PROJECT_STATS: &str = "below(root, project) as (
    select id, id from local_project
    union all
    select below.root, l.id from below join local_project l on l.parent_id = below.project
), totals as (
    select below.root, count(c.id) as chats, count(s.chat) as read,
        count(case when c.state = 'partial' then s.chat end) as partial,
        coalesce(sum(s.turns), 0) as turns, coalesce(sum(s.tokens), 0) as tokens,
        min(c.create_time) as first_chat, max(s.last_message_time) as last_message
    from below left join local_place p on p.project = below.project
    left join chat c on c.id = p.chat and c.state != 'confirmedRemoved' and c.temporary = 0
    left join chat_stats s on s.chat = c.id and s.read_at = c.read_at
    group by below.root
)";

fn time(row: &Row, column: &str) -> Reply {
    row.get::<_, Option<f64>>(column)?
        .map_or(Ok(Value::Null), moment)
}

pub(super) fn moment(seconds: f64) -> Reply {
    let time =
        DateTime::from_timestamp_millis((seconds * 1000.0) as i64).ok_or(Failure::Database)?;
    Ok(Value::String(
        time.to_rfc3339_opts(SecondsFormat::Millis, true),
    ))
}

fn summary(row: &Row, pin: Option<i64>) -> Reply {
    let state: String = row.get("state")?;
    if !matches!(
        state.as_str(),
        "absent" | "partial" | "verified" | "stale" | "inaccessible" | "confirmedRemoved"
    ) {
        return Err(Failure::Database);
    }
    Ok(json!({
        "id": row.get::<_, String>("id")?,
        "title": row.get::<_, String>("title")?,
        "state": state,
        "archived": row.get::<_, bool>("archived")?,
        "pinned": pin.is_some(),
        "serverPinned": row.get::<_, bool>("pinned")?,
        "createdAt": time(row, "create_time")?,
        "projectId": row.get::<_, Option<String>>("project")?,
        "position": row.get::<_, Option<i64>>("position")?,
        "observedProjectId": row.get::<_, Option<String>>("project_id")?,
        "readAt": row.get::<_, Option<String>>("read_at")?,
        "updatedAt": time(row, "updated")?,
        "pinAt": pin,
        "turns": row.get::<_, Option<i64>>("turns")?,
        "tokens": row.get::<_, Option<i64>>("tokens")?,
        "lastMessage": row.get::<_, Option<f64>>("last_message_time")?,
    }))
}

pub(super) fn read(db: &Connection, action: &str, query: Query) -> Reply {
    let view: String = db.query_row(
        "select coalesce((select value from meta where key = 'view'), '{}')",
        [],
        |row| row.get(0),
    )?;
    for pin in serde_json::from_str::<View>(&view)?.pins {
        if !matches!(pin.kind.as_str(), "project" | "chat")
            || !(1..=100).contains(&pin.id.encode_utf16().count())
        {
            return Err(Failure::Database);
        }
    }
    match action {
        "projects" => {
            let mut statement = db.prepare(&format!(
                "{PINS}, {PROJECT_STATS} select l.*, t.*, pin_at is not null as pinned,
                     (select count(*) from local_place p join chat c on c.id = p.chat
                     where p.project = l.id and c.temporary = 0 and c.state != 'confirmedRemoved') as n
                 from local_project l join totals t on t.root = l.id
                 left join pins on pins.kind = 'project' and pins.target = l.id
                 order by parent_id, position, name, id"
            ))?;
            let mut rows = statement.query([&view])?;
            let mut items = Vec::new();
            while let Some(row) = rows.next()? {
                let id: String = row.get("id")?;
                items.push(json!({
                    "id": id,
                    "name": row.get::<_, String>("name")?,
                    "parent": row.get::<_, Option<String>>("parent_id")?,
                    "position": row.get::<_, i64>("position")?,
                    "observedId": row.get::<_, Option<String>>("observed_id")?,
                    "count": row.get::<_, i64>("n")?,
                    "pinned": row.get::<_, bool>("pinned")?,
                    "stats": {
                        "chats": row.get::<_, i64>("chats")?,
                        "read": row.get::<_, i64>("read")?,
                        "partial": row.get::<_, i64>("partial")?,
                        "turns": row.get::<_, i64>("turns")?,
                        "tokens": row.get::<_, i64>("tokens")?,
                        "firstChat": time(row, "first_chat")?,
                        "lastMessage": row.get::<_, Option<f64>>("last_message")?,
                    },
                }));
            }
            Ok(json!({"items": items}))
        }
        "status" => {
            let id = query
                .id
                .filter(|id| valid_uuid(id))
                .ok_or(Failure::Invalid)?;
            let mut statement = db.prepare(&format!(
                "{PINS} {CHAT} where c.temporary = 0 and c.id = ?2"
            ))?;
            let mut rows = statement.query([&view, &id])?;
            let row = rows.next()?.ok_or(Failure::Missing)?;
            summary(row, row.get("pin_at")?)
        }
        "search" => {
            let text = query.q.as_deref().ok_or(Failure::Invalid)?.trim();
            if !(1..=200).contains(&text.encode_utf16().count()) {
                return Err(Failure::Invalid);
            }
            let phrase = format!("\"{}\"", text.replace('"', "\"\""));
            let mut statement = db.prepare(&format!(
                "{PINS} select hits.*, nullif(snippet(chat_text, 2, '', '', ' … ', 24), '') as fragment
                 from ({CHAT} where c.temporary = 0) hits join chat_text on hits.id = chat_text.id
                 where chat_text match ?2 and hits.state != 'confirmedRemoved'
                 order by rank limit 50"
            ))?;
            let mut rows = statement.query([view, phrase])?;
            let mut items = Vec::new();
            while let Some(row) = rows.next()? {
                let mut item = summary(row, row.get("pin_at")?)?;
                item["fragment"] = json!(row.get::<_, Option<String>>("fragment")?);
                items.push(item);
            }
            Ok(json!({"items": items}))
        }
        "list" | "project" => page(db, action, query, &view),
        _ => Err(Failure::Missing),
    }
}

fn page(db: &Connection, action: &str, query: Query, view: &str) -> Reply {
    let offset = query.offset.as_deref().unwrap_or("0");
    if offset.len() > 8 || !offset.bytes().all(|b| b.is_ascii_digit()) {
        return Err(Failure::Invalid);
    }
    let offset = offset.parse::<i64>().map_err(|_| Failure::Invalid)?;
    let project = if action == "project" {
        let id = query.id.ok_or(Failure::Invalid)?;
        if !valid_uuid(&id)
            && !id.strip_prefix("g-p-").is_some_and(|suffix| {
                !suffix.is_empty() && suffix.bytes().all(|b| b.is_ascii_alphanumeric())
            })
        {
            return Err(Failure::Invalid);
        }
        Some(id)
    } else {
        if query
            .project
            .as_deref()
            .is_some_and(|value| value != "none")
        {
            return Err(Failure::Invalid);
        }
        None
    };
    let order = if query.pinned == Some(true) {
        "pin_at desc, c.id"
    } else if project.is_some() {
        "p.position, c.id"
    } else {
        "updated desc"
    };
    let filter = "where c.temporary = 0 and c.state != 'confirmedRemoved' and c.archived = ?2
        and (?3 is null or p.project = ?3) and (not ?4 or p.project is null)
        and (?5 is null or (pin_at is not null) = ?5)";
    let args = params![
        view,
        query.archived.unwrap_or(false),
        project,
        action == "list" && query.project.is_some(),
        query.pinned,
    ];
    let total: i64 = db.query_row(
        &format!("{PINS} select count(*) from ({CHAT} {filter})"),
        args,
        |row| row.get(0),
    )?;
    let mut statement = db.prepare(&format!(
        "{PINS} {CHAT} {filter} order by {order} limit 100 offset {offset}"
    ))?;
    let mut rows = statement.query(args)?;
    let mut items = Vec::new();
    let end = offset + 100;
    while let Some(row) = rows.next()? {
        items.push(summary(row, row.get("pin_at")?)?);
    }
    Ok(json!({"items": items, "total": total, "nextOffset": (end < total).then_some(end)}))
}
