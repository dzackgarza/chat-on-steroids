use super::{
    Failure, Input, Sender, authorized, budget::Class, iso, now, organize::linked, session,
    upload::refusal,
};
use crate::chat::{detail::held, meta, queries::moment, replica};
use axum::{
    Json,
    extract::{Query, State, rejection::QueryRejection},
    http::StatusCode,
};
use cos_service::files;
use reqwest::Method;
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::sync::Arc;
use url::form_urlencoded::Serializer;

const CONNECTION: &str = "case when status is not null then 'available'
    when code='connection' then 'offline' else 'not known' end";

pub(super) fn facts(db: &Connection, account: &str) -> rusqlite::Result<Value> {
    let connection = db
        .query_row(
            &format!(
                "SELECT {CONNECTION} FROM chat_requests WHERE account=? AND finished IS NOT NULL
                ORDER BY id DESC LIMIT 1"
            ),
            [account],
            |r| r.get::<_, String>(0),
        )
        .optional()?;
    let refused = db
        .query_row(
            "SELECT status=401 FROM chat_requests WHERE account=? AND status IS NOT NULL
            ORDER BY id DESC LIMIT 1",
            [account],
            |r| r.get::<_, bool>(0),
        )
        .optional()?;
    let history = db
        .query_row(
            "SELECT held_until FROM chat_requests h WHERE account=? AND class='detail'
            AND scope='history' AND held_until IS NOT NULL AND NOT EXISTS(
                SELECT 1 FROM chat_requests l WHERE l.account=h.account AND l.class='detail'
                AND l.id>h.id AND l.status=200)
            ORDER BY id DESC LIMIT 1",
            [account],
            |r| r.get::<_, i64>(0),
        )
        .optional()?;
    let send = db
        .query_row(
            "SELECT held_until FROM chat_limits l WHERE account=? AND NOT EXISTS(
                SELECT 1 FROM chat_requests r WHERE r.account=l.account AND r.class='send'
                AND r.status=200 AND r.started>=l.held_until)",
            [account],
            |r| r.get::<_, i64>(0),
        )
        .optional()?;
    let ended = refused == Some(true) || authorized(account).is_err();
    Ok(json!({
        "connection":connection.as_deref().unwrap_or("not known"),
        "session":if ended {"sign-in necessary"} else {"signed in"},
        "historyLimitedUntil":history.and_then(iso),"sendBlockedUntil":send.and_then(iso)}))
}

fn observed(db: &Connection, account: &str) -> rusqlite::Result<Value> {
    let mut value = facts(db, account)?;
    let (since, at) = db.query_row(
        &format!(
            "SELECT min(finished),max(finished) FROM chat_requests WHERE account=?1
            AND finished IS NOT NULL AND id>coalesce((SELECT max(id) FROM chat_requests
                WHERE account=?1 AND finished IS NOT NULL AND {CONNECTION}!=?2),0)"
        ),
        params![account, value["connection"].as_str()],
        |r| Ok((r.get::<_, Option<i64>>(0)?, r.get::<_, Option<i64>>(1)?)),
    )?;
    value["since"] = json!(since.and_then(iso));
    value["at"] = json!(at.and_then(iso));
    Ok(value)
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum List {
    Links,
    Images,
    Files,
    Plugins,
    Tasks,
    Models,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Page {
    list: Option<List>,
    filter: Option<String>,
    cursor: Option<String>,
}

const MODELS: &str = "models";

fn field<'a>(value: &'a Value, path: &str) -> Result<&'a Value, String> {
    path.split('.')
        .try_fold(value, |value, name| value.get(name))
        .ok_or_else(|| format!("The answer of ChatGPT has no field {path}"))
}

fn time(item: &Value, path: &str) -> Result<Value, String> {
    instant(field(item, path)?, path)
}

fn instant(value: &Value, path: &str) -> Result<Value, String> {
    if value.is_null() {
        return Ok(Value::Null);
    }
    replica::timestamp(value)
        .ok()
        .and_then(|seconds| moment(seconds).ok())
        .ok_or_else(|| format!("The answer of ChatGPT has no time in the field {path}"))
}

impl List {
    fn request(self, page: &Page) -> Result<(Method, String, Option<Value>), Failure> {
        let cursor = page.cursor.as_deref();
        let address = |path: &str, next: &str| {
            let mut query = Serializer::new(String::new());
            query.extend_pairs(cursor.map(|cursor| (next, cursor)));
            let query = query.finish();
            let mark = if query.is_empty() { "" } else { "&" };
            format!("{path}{mark}{query}")
        };
        let path = match (self, page.filter.as_deref()) {
            (List::Links, None) => address("shared_conversations?order=created", "offset"),
            (List::Images, None) => address("my/recent/image_gen?limit=25", "after"),
            (List::Plugins, None) => address(
                "ps/plugins/installed?limit=1000&includeExtensions=true",
                "pageToken",
            ),
            (List::Files, None) => {
                let body = json!({"limit":25,"cursor":cursor});
                return Ok((Method::POST, "files/library".into(), Some(body)));
            }
            (List::Tasks, Some(filter @ ("scheduled" | "paused" | "finished"))) => {
                address(&format!("automations?filter={filter}&limit=25"), "cursor")
            }
            (List::Models, None) if cursor.is_none() => MODELS.into(),
            _ => return Err(Failure::Invalid),
        };
        Ok((Method::GET, path, None))
    }

    fn row(self, item: &Value) -> Result<Value, String> {
        let of = |path: &str| field(item, path);
        Ok(match self {
            List::Links => json!({"id":of("id")?,"title":of("title")?,
                "chat":of("conversation_id")?,"createdAt":time(item, "create_time")?}),
            List::Images => {
                let chat = of("conversation_id")?;
                let file = of("asset_pointer")?
                    .as_str()
                    .zip(chat.as_str())
                    .and_then(|(pointer, chat)| files::generated(chat, pointer))
                    .ok_or("The answer of ChatGPT names no file in the field asset_pointer")?;
                json!({"id":file.shown["id"],"title":of("title")?,"chat":chat,
                    "message":of("message_id")?,"width":of("width")?,"height":of("height")?,
                    "createdAt":time(item, "created_at")?})
            }
            List::Files => json!({"id":of("id")?,"name":of("file_name")?,
                "mimeType":of("mime_type")?,"size":of("file_size_bytes")?,
                "category":of("library_file_category")?,"chat":of("origination_thread_id")?,
                "updatedAt":time(item, "updated_at")?}),
            List::Plugins => json!({"id":of("id")?,"name":of("release.display_name")?,
                "description":of("release.interface.short_description")?,
                "developer":of("release.interface.developer_name")?,"scope":of("scope")?,
                "status":of("status")?,"enabled":of("enabled")?}),
            List::Tasks => {
                let next = of("next_run_times")?
                    .get(0)
                    .map_or(Ok(Value::Null), |run| instant(run, "next_run_times"))?;
                let schedule = match of("display_schedule")? {
                    Value::Null => of("schedule")?,
                    shown => shown,
                };
                json!({"id":of("id")?,"title":of("title")?,"schedule":schedule,
                    "timeZone":of("default_timezone")?,"enabled":of("is_enabled")?,
                    "chat":of("conversation_id")?,"nextRunAt":next,
                    "lastRunAt":time(item, "last_run_time")?})
            }
            List::Models => {
                let powers = of("intelligence_presets")?
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter(|preset| preset["preset_type"] == "available")
                    .map(|preset| {
                        let title = field(preset, "title")?;
                        let power = match title.as_str() {
                            Some("Instant") => "instant",
                            Some("Medium") => "medium",
                            Some("High") => "high",
                            Some("Extra High") => "extraHigh",
                            Some("Pro") => "pro",
                            _ => {
                                return Err(format!(
                                    "The service does not know the preset {title}"
                                ));
                            }
                        };
                        Ok(json!({"power":power,"model":field(preset, "model_slug")?,
                            "effort":preset["thinking_effort"]}))
                    })
                    .collect::<Result<Vec<_>, String>>()?;
                json!({"id":of("id")?,"name":of("display_text")?,"powers":powers})
            }
        })
    }

    fn next(self, answer: &Value) -> Result<Value, String> {
        let path = match self {
            List::Links => {
                let number = |name: &str| {
                    field(answer, name)?
                        .as_u64()
                        .ok_or_else(|| format!("The answer of ChatGPT has no number in {name}"))
                };
                let next = number("offset")? + number("limit")?;
                return Ok(json!((next < number("total")?).then(|| next.to_string())));
            }
            List::Plugins => "pagination.next_page_token",
            List::Models => return Ok(Value::Null),
            _ => "cursor",
        };
        Ok(field(answer, path)?.clone())
    }
}

pub(super) fn resolve(account: &str, input: &mut Input) -> Result<(), Failure> {
    let Some((id, power)) = input.preset() else {
        return Ok(());
    };
    let absent = |reason: String| Failure::Refused(StatusCode::CONFLICT, reason);
    let stored = meta(&replica::writer(account)?, &format!("list:{MODELS}"))?
        .ok_or_else(|| absent("The list of model versions is not stored".into()))?;
    let stored: Value = serde_json::from_str(&stored)?;
    let named = |list: &Value, field: &str, name: &Value| {
        list.as_array()?
            .iter()
            .find(|item| item[field] == *name)
            .cloned()
    };
    let version = named(&stored["items"], "id", &json!(id))
        .ok_or_else(|| absent(format!("The stored list has no version {id}")))?;
    let position = json!(power);
    let preset = named(&version["powers"], "power", &position).ok_or_else(|| {
        let position = position.as_str().unwrap_or_default();
        absent(format!("Version {id} has no position {position}"))
    })?;
    let model = preset["model"]
        .as_str()
        .ok_or(Failure::Database)?
        .to_owned();
    input.resolve(model, preset["effort"].clone());
    Ok(())
}

fn kept(
    account: &str,
    key: Option<&str>,
    read: Result<Value, String>,
    absent: Value,
) -> Result<Value, Failure> {
    let db = replica::writer(account)?;
    match read {
        Ok(value) => {
            if let Some(key) = key {
                db.execute(
                    "insert or replace into meta(key,value) values(?,?)",
                    params![key, value.to_string()],
                )?;
            }
            Ok(value)
        }
        Err(reason) => {
            let stored = key.map(|key| meta(&db, key)).transpose()?.flatten();
            let mut value = match stored {
                Some(stored) => serde_json::from_str(&stored)?,
                None => absent,
            };
            value["error"] = json!(reason);
            Ok(value)
        }
    }
}

pub(super) fn settings(gizmo: &Value) -> Result<Value, String> {
    let of = |path: &str| field(gizmo, path);
    Ok(
        json!({"name":of("display.name")?,"instructions":of("instructions")?,
        "emoji":of("display.emoji")?,"theme":of("display.theme")?,
        "memoryScope":of("memory_scope")?}),
    )
}

impl Sender {
    pub(super) async fn linked_project(
        &self,
        account: &str,
        link: &str,
        operation: &str,
        trigger: &str,
    ) -> Result<Value, String> {
        let request = (Method::GET, format!("gizmos/{link}"), None);
        let (status, answer) = self
            .management_request(account, None, operation, trigger, Class::List, request)
            .await?;
        if status != 200 {
            return Err(refusal(status, &answer));
        }
        let mut value = settings(field(&answer, "gizmo")?)?;
        value["files"] = field(&answer, "files")?
            .as_array()
            .ok_or("The answer of ChatGPT has no list in the field files")?
            .iter()
            .map(|file| {
                Ok(
                    json!({"id":field(file, "file_id")?,"name":field(file, "name")?,
                    "mimeType":field(file, "type")?,"size":field(file, "size")?}),
                )
            })
            .collect::<Result<Value, String>>()?;
        value["at"] = json!(iso(now()));
        value["error"] = Value::Null;
        Ok(value)
    }

    async fn list(
        &self,
        account: &str,
        list: List,
        page: &Page,
        request: (Method, String, Option<Value>),
    ) -> Result<Value, String> {
        let operation = uuid::Uuid::new_v4().to_string();
        let read = async |request| {
            let trigger = "owner opened a list";
            let answer = self
                .management_request(account, None, &operation, trigger, Class::List, request)
                .await?;
            match answer {
                (200, body) => Ok(body),
                (status, body) => Err(refusal(status, &body)),
            }
        };
        let answer = read(request).await?;
        let name = match list {
            List::Plugins => "plugins",
            List::Models => "versions",
            _ => "items",
        };
        let items = field(&answer, name)?
            .as_array()
            .ok_or_else(|| format!("The answer of ChatGPT has no list in the field {name}"))?
            .iter()
            .map(|item| list.row(item))
            .collect::<Result<Vec<_>, _>>()?;
        let mut value =
            json!({"items":items,"cursor":list.next(&answer)?,"at":iso(now()),"error":null});
        if matches!(list, List::Files) && page.cursor.is_none() {
            let usage = read((Method::GET, "files/library/storage/usage".into(), None)).await?;
            value["usage"] = json!({"usedBytes":field(&usage, "used_bytes")?,
                "allowedBytes":field(&usage, "allowed_bytes")?});
        }
        Ok(value)
    }

    async fn listed(&self, list: List, page: Page) -> Result<Value, Failure> {
        let account = session()?.account_id;
        let request = list.request(&page)?;
        let key = format!("list:{}", request.1);
        let read = self.list(&account, list, &page, request).await;
        let key = page.cursor.is_none().then_some(key.as_str());
        let absent = json!({"items":null,"cursor":page.cursor,"at":null});
        let mut value = kept(&account, key, read, absent)?;
        if matches!(list, List::Images) {
            let path = replica::path(&account)?;
            for item in value["items"].as_array_mut().into_iter().flatten() {
                item["stored"] = json!(held(&path, item).is_ok());
            }
        }
        Ok(value)
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Project {
    id: String,
}

pub(super) async fn project(
    State(sender): State<Arc<Sender>>,
    query: Result<Query<Project>, QueryRejection>,
) -> Result<Json<Value>, Failure> {
    let Query(Project { id }) = query.map_err(|_| Failure::Invalid)?;
    let account = session()?.account_id;
    let link = linked(&account, &id)?;
    let operation = uuid::Uuid::new_v4().to_string();
    let read = sender
        .linked_project(&account, &link, &operation, "owner opened project settings")
        .await;
    let absent = json!({"name":null,"instructions":null,"emoji":null,"theme":null,
        "memoryScope":null,"files":null,"at":null});
    kept(&account, Some(&format!("project:{link}")), read, absent).map(Json)
}

pub(super) async fn account(
    State(sender): State<Arc<Sender>>,
    page: Result<Query<Page>, QueryRejection>,
) -> Result<Json<Value>, Failure> {
    let Query(page) = page.map_err(|_| Failure::Invalid)?;
    if let Some(list) = page.list {
        return sender.listed(list, page).await.map(Json);
    }
    tokio::task::spawn_blocking(move || {
        let login = session()?;
        let mut value = crate::chat::account(&login)?;
        let facts = observed(&sender.app.store.database(), &login.account_id)?;
        for (field, fact) in facts.as_object().into_iter().flatten() {
            value["upstream"][field] = fact.clone();
        }
        Ok(Json(value))
    })
    .await
    .map_err(|_| Failure::Database)?
}
