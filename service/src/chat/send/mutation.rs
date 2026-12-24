use super::{Class, Failure, Reply, Sender, authorized, organize::linked, transport, upstream};
use crate::chat::{queries::valid_uuid, replica};
use reqwest::Method;
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Value, json};
use std::time::Duration;
use tokio::time::timeout;
use uuid::Uuid;

pub(super) const CONFIRMATION_TRIGGER: &str = "confirmation of a mutation";

struct MutationClaim<'a> {
    sender: &'a Sender,
    key: (String, String),
}

impl Drop for MutationClaim<'_> {
    fn drop(&mut self) {
        self.sender.mutating.lock().remove(&self.key);
    }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum MemoryScope {
    Global,
    #[serde(rename = "project_v2")]
    Project,
}

fn given<'de, D: Deserializer<'de>>(value: D) -> Result<Option<Option<String>>, D::Error> {
    Option::deserialize(value).map(Some)
}

#[derive(Deserialize, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(super) enum Action {
    Rename {
        title: String,
    },
    Archive {},
    Unarchive {},
    Pin {},
    Unpin {},
    Delete {
        delete_files: bool,
    },
    Select {
        node: String,
    },
    Move {
        project: String,
    },
    Unmove {},
    ProjectNew {
        name: String,
        instructions: String,
    },
    ProjectDelete {
        with_chats: bool,
    },
    ProjectSettings {
        #[serde(skip_serializing_if = "Option::is_none")]
        name: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        instructions: Option<String>,
        #[serde(
            default,
            deserialize_with = "given",
            skip_serializing_if = "Option::is_none"
        )]
        emoji: Option<Option<String>>,
        #[serde(
            default,
            deserialize_with = "given",
            skip_serializing_if = "Option::is_none"
        )]
        theme: Option<Option<String>>,
        #[serde(skip_serializing_if = "Option::is_none")]
        memory_scope: Option<MemoryScope>,
    },
    ProjectFileAdd {
        file: String,
        name: String,
        mime: String,
        size: u64,
        last_modified: i64,
    },
    ProjectFileRemove {
        file: String,
    },
    Projects {},
    Save {},
}

#[derive(Deserialize, Serialize)]
pub(super) struct Mutation {
    #[serde(default)]
    id: String,
    operation: Option<String>,
    #[serde(flatten)]
    action: Action,
}

impl Mutation {
    pub(super) fn archive(id: String) -> Self {
        Self {
            id,
            operation: None,
            action: Action::Archive {},
        }
    }
}

fn project_id(id: &str) -> bool {
    id.strip_prefix("g-p-")
        .is_some_and(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_alphanumeric()))
}

fn file_id(id: &str) -> bool {
    !id.is_empty()
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
}

impl Mutation {
    fn request(&self, project: Option<&str>) -> Result<(Method, String, Option<Value>), Failure> {
        match &self.action {
            Action::ProjectFileAdd {
                file,
                name,
                mime,
                size,
                last_modified,
            } if file_id(file) => {
                let project = project.ok_or(Failure::Invalid)?;
                return Ok((
                    Method::POST,
                    format!("projects/{project}/files"),
                    Some(
                        json!({"files":[{"file_id":file,"last_modified":last_modified,
                        "location":"fs","name":name,"size":size,"type":mime}]}),
                    ),
                ));
            }
            Action::ProjectSettings {
                name,
                instructions,
                emoji,
                theme,
                memory_scope,
            } if name.as_ref().is_none_or(|name| !name.trim().is_empty()) => {
                let project = project.ok_or(Failure::Invalid)?;
                let mut body = json!({});
                let mut set = |field: &str, value: Option<Value>| {
                    if let Some(value) = value {
                        body[field] = value;
                    }
                };
                set("name", name.as_ref().map(|name| json!(name.trim())));
                set(
                    "instructions",
                    instructions.as_ref().map(|text| json!(text)),
                );
                set("emoji", emoji.as_ref().map(|emoji| json!(emoji)));
                set("theme", theme.as_ref().map(|theme| json!(theme)));
                set(
                    "memory_scope",
                    memory_scope.as_ref().map(|scope| json!(scope)),
                );
                if body == json!({}) {
                    return Err(Failure::Invalid);
                }
                return Ok((Method::PATCH, format!("projects/{project}"), Some(body)));
            }
            Action::ProjectFileRemove { file } if file_id(file) => {
                let project = project.ok_or(Failure::Invalid)?;
                return Ok((
                    Method::DELETE,
                    format!("projects/{project}/files/{file}"),
                    None,
                ));
            }
            Action::ProjectNew { name, instructions }
                if self.id.is_empty() && !name.trim().is_empty() =>
            {
                return Ok((
                    Method::POST,
                    "projects".into(),
                    Some(
                        json!({"name":name.trim(),"instructions":instructions,"emoji":null,"theme":null,"memory_scope":"unset"}),
                    ),
                ));
            }
            Action::ProjectDelete { .. } if project_id(&self.id) => {
                return Ok((Method::DELETE, format!("gizmos/{}", self.id), None));
            }
            _ => {}
        }
        if !valid_uuid(&self.id) {
            return Err(Failure::Invalid);
        }
        let chat = format!("conversation/{}", self.id);
        let body = match &self.action {
            Action::Rename { title }
                if (1..=500).contains(&title.trim().encode_utf16().count()) =>
            {
                return Ok((
                    Method::POST,
                    format!("conversation/id/{}/rename", self.id),
                    Some(json!({"title":title.trim()})),
                ));
            }
            Action::Archive {} | Action::Unarchive {} => {
                json!({"is_archived":matches!(self.action,Action::Archive{})})
            }
            Action::Pin {} | Action::Unpin {} => {
                json!({"is_starred":matches!(self.action,Action::Pin{})})
            }
            Action::Delete { delete_files } => {
                let query = if *delete_files {
                    "?delete_generated_artifacts=true&delete_uploaded_artifacts=true"
                } else {
                    ""
                };
                return Ok((
                    Method::DELETE,
                    format!("conversation/id/{}{query}", self.id),
                    None,
                ));
            }
            Action::Select { node } if !node.is_empty() => json!({"current_node_id":node}),
            Action::Move { project } if project_id(project) => json!({"gizmo_id":project}),
            Action::Unmove {} => json!({"gizmo_id":""}),
            _ => return Err(Failure::Invalid),
        };
        Ok((Method::PATCH, chat, Some(body)))
    }
    fn confirm(
        &self,
        db: &mut Connection,
        operation: &str,
        status: u16,
        body: Value,
    ) -> Result<bool, Failure> {
        if matches!(self.action, Action::ProjectDelete { .. }) {
            if status != 200
                || !body.as_array().is_some_and(|items| {
                    items.iter().all(|p| {
                        p["gizmo"]["gizmo"]["id"]
                            .as_str()
                            .is_some_and(|id| id != self.id)
                    })
                })
            {
                return Ok(false);
            }
            db.execute("delete from project where id=?", [&self.id])?;
            db.execute(
                "update chat set project_id=null where project_id=?",
                [&self.id],
            )?;
            return Ok(true);
        }
        if matches!(self.action, Action::Delete { .. }) {
            if status != 404 || body["detail"]["code"] != "conversation_deleted" {
                return Ok(false);
            }
            db.execute(
                "update chat set state='confirmedRemoved' where id=?",
                [&self.id],
            )?;
            return Ok(true);
        }
        if status != 200 {
            return Ok(false);
        }
        if let Action::Move { .. } | Action::Unmove {} = &self.action {
            let target = match &self.action {
                Action::Move { project } => Some(project.as_str()),
                _ => None,
            };
            let matches = match body.as_array() {
                Some(items) => {
                    items.iter().all(|row| row["id"].is_string())
                        && items.iter().any(|row| row["id"] == self.id) == target.is_some()
                }
                None => {
                    body["conversation_id"] == self.id
                        && body.get("gizmo_id").is_some()
                        && (body["gizmo_id"] == json!(target)
                            || target.is_none() && body["gizmo_id"] == "")
                }
            };
            if !matches {
                return Ok(false);
            }
            db.execute(
                "update chat set project_id=? where id=?",
                params![target, self.id],
            )?;
            return Ok(true);
        }
        if let Action::Select { node } = &self.action {
            if body["current_node"] != *node {
                return Ok(false);
            }
            replica::store(db, &self.id, body, replica::Source::Operation(operation))
                .map_err(|_| Failure::Database)?;
            return Ok(true);
        }
        let Some(entry) = body
            .as_array()
            .and_then(|entries| entries.iter().find(|entry| entry["id"] == self.id))
        else {
            return Ok(false);
        };
        match &self.action {
            Action::Rename { title } if entry["title"] == title.trim() => {
                db.execute(
                    "update chat set title=? where id=?",
                    params![title.trim(), self.id],
                )?;
                db.execute(
                    "update chat_text set title=? where id=?",
                    params![title.trim(), self.id],
                )?;
            }
            Action::Archive {} | Action::Unarchive {}
                if entry["is_archived"] == matches!(self.action, Action::Archive {}) =>
            {
                db.execute(
                    "update chat set archived=? where id=?",
                    params![entry["is_archived"].as_bool(), self.id],
                )?;
            }
            Action::Pin {} | Action::Unpin {}
                if entry["is_starred"] == matches!(self.action, Action::Pin {}) =>
            {
                db.execute(
                    "update chat set pinned=? where id=?",
                    params![entry["is_starred"].as_bool(), self.id],
                )?;
            }
            _ => return Ok(false),
        }
        Ok(true)
    }
}

impl Sender {
    pub(super) async fn management_request(
        &self,
        account: &str,
        chat: Option<&str>,
        operation: &str,
        trigger: &str,
        class: Class,
        request: (Method, String, Option<Value>),
    ) -> Result<(u16, Value), String> {
        let (status, bytes) = self
            .exchange(account, chat, operation, trigger, class, request)
            .await?;
        let body = if bytes.is_empty() {
            Value::Null
        } else {
            serde_json::from_slice(&bytes).map_err(|_| "Invalid management response")?
        };
        Ok((status, body))
    }

    pub(super) async fn exchange(
        &self,
        account: &str,
        chat: Option<&str>,
        operation: &str,
        trigger: &str,
        class: Class,
        (method, path, body): (Method, String, Option<Value>),
    ) -> Result<(u16, axum::body::Bytes), String> {
        loop {
            let (session, attempt, _guard) = self
                .history_permit(account, operation, trigger, class)
                .await
                .map_err(|e| e.to_string())?;
            let request = transport::request(&self.client, &session, method.clone(), &path);
            let response = match &body {
                Some(data) => request.json(data),
                None => request,
            }
            .send()
            .await;
            self.received(attempt, &response)
                .map_err(|_| "Cannot record response")?;
            let response = match response {
                Ok(response) => {
                    let status = response.status().as_u16();
                    let bytes = response.bytes().await;
                    self.body_finished(attempt)
                        .map_err(|_| "Cannot record response completion")?;
                    Ok((status, bytes))
                }
                Err(_) => Err("No response from ChatGPT"),
            };
            let db = replica::writer(account).map_err(|_| "Cannot open the account database")?;
            let facts = self
                .request_facts(attempt, method.as_str(), &path)
                .map_err(|_| "Missing request evidence")?;
            db.execute("insert into log(at,kind,chat,operation,facts) values(strftime('%Y-%m-%dT%H:%M:%fZ','now'),'request',?,?,?)",params![chat,operation,facts]).map_err(|_|"Cannot record request")?;
            let (status, bytes) = response?;
            if self
                .confirmation_retry(trigger, attempt, status)
                .map_err(|_| "Missing hold evidence")?
            {
                continue;
            }
            let bytes = bytes.map_err(|_| "Connection lost reading confirmation")?;
            return Ok((status, bytes));
        }
    }

    pub(super) async fn mutate(&self, account: &str, action: Mutation) -> Reply {
        if action.operation.as_ref().is_some_and(|op| !valid_uuid(op)) {
            return Err(Failure::Invalid);
        }
        if matches!(action.action, Action::Save {}) && valid_uuid(&action.id) {
            authorized(account)?;
            let operation = action
                .operation
                .unwrap_or_else(|| Uuid::new_v4().to_string());
            return self.keep(account, &action.id, operation).await;
        }
        if matches!(action.action, Action::Projects {}) && action.id.is_empty() {
            authorized(account)?;
            let operation = action
                .operation
                .unwrap_or_else(|| Uuid::new_v4().to_string());
            let pages = self
                .project_pages(
                    account,
                    replica::Source::Operation(&operation),
                    "owner action: projects",
                    None,
                    None,
                )
                .await;
            let mut items = Vec::new();
            let pages = match pages {
                Ok(pages) => pages,
                Err(error) => {
                    return Ok(
                        json!({"state":"refused","reason":error.to_string(),"operation":operation}),
                    );
                }
            };
            for raw in pages {
                let project = &raw["gizmo"]["gizmo"];
                let id = project["id"]
                    .as_str()
                    .filter(|s| project_id(s))
                    .ok_or(Failure::Conflict)?;
                let name = project["display"]["name"]
                    .as_str()
                    .ok_or(Failure::Conflict)?;
                items.push(json!({"id":id,"name":name}));
            }
            return Ok(json!({"state":"confirmed","operation":operation,"items":items}));
        }
        let answered = matches!(
            action.action,
            Action::ProjectFileAdd { .. } | Action::ProjectFileRemove { .. }
        );
        let settings = matches!(action.action, Action::ProjectSettings { .. });
        let link = (answered || settings)
            .then(|| linked(account, &action.id))
            .transpose()?;
        let mut request = action.request(link.as_deref())?;
        authorized(account)?;
        let operation = action
            .operation
            .clone()
            .unwrap_or_else(|| Uuid::new_v4().to_string());
        let key = format!("mutation:{operation}");
        let chat = (link.is_none() && valid_uuid(&action.id)).then_some(action.id.as_str());
        let mut db = replica::writer(account)?;
        let intent = serde_json::to_value(&action)?;
        let mut record = json!({"intent":intent,"result":{"state":"pending","operation":operation,"reason":"Awaiting confirmation"}});
        let new = db.execute(
            "insert or ignore into meta(key,value) values(?,?)",
            params![key, record.to_string()],
        )? != 0;
        if !new {
            let saved: String =
                db.query_row("select value from meta where key=?", [&key], |row| {
                    row.get(0)
                })?;
            record = serde_json::from_str(&saved)?;
            if record["intent"] != intent {
                return Err(Failure::Operation);
            }
            if record["result"]["state"] != "accepted" {
                return Ok(record["result"].take());
            }
        }
        let claim_key = (account.to_owned(), operation.clone());
        if !self.mutating.lock().insert(claim_key.clone()) {
            return Ok(record["result"].take());
        }
        let _claim = MutationClaim {
            sender: self,
            key: claim_key,
        };
        if !new {
            let saved: String =
                db.query_row("select value from meta where key=?", [&key], |row| {
                    row.get(0)
                })?;
            record = serde_json::from_str(&saved)?;
            if record["result"]["state"] != "accepted" {
                return Ok(record["result"].take());
            }
        }
        let project = if let Some(saved) = record.get("confirmationProject") {
            saved.as_str().map(str::to_owned)
        } else {
            match &action.action {
                Action::Move { project } => Some(project.clone()),
                Action::Unmove {} => db
                    .query_row(
                        "select project_id from chat where id=?",
                        [&action.id],
                        |r| r.get::<_, Option<String>>(0),
                    )
                    .optional()?
                    .flatten()
                    .filter(|key| project_id(key)),
                _ => None,
            }
        };
        if new {
            record["confirmationProject"] = json!(project);
            let trigger = format!(
                "owner action: {}",
                intent["kind"].as_str().ok_or(Failure::Invalid)?
            );
            let refusal = if let Action::ProjectDelete { with_chats: false } = action.action {
                let pages = self
                    .project_pages(
                        account,
                        replica::Source::Operation(&operation),
                        &trigger,
                        Some(&action.id),
                        None,
                    )
                    .await;
                match pages {
                    Ok(items) if items.is_empty() => None,
                    Ok(items) => Some(format!(
                        "Project holds {} chats. Move them out or pass --with-chats.",
                        items.len()
                    )),
                    Err(error) => Some(error.to_string()),
                }
            } else if let (true, Some(link), Some(body)) = (settings, &link, &mut request.2) {
                match self
                    .linked_project(account, link, &operation, &trigger)
                    .await
                {
                    Ok(held) => {
                        for field in ["name", "instructions", "emoji", "theme"] {
                            if body.get(field).is_none() {
                                body[field] = held[field].clone();
                            }
                        }
                        None
                    }
                    Err(reason) => Some(reason),
                }
            } else {
                None
            };
            if let Some(reason) = refusal {
                record["result"]["state"] = json!("refused");
                record["result"]["reason"] = json!(reason);
                db.execute(
                    "update meta set value=? where key=?",
                    params![record.to_string(), key],
                )?;
                return Ok(record["result"].take());
            }
            let sent = request.2.clone();
            match self
                .management_request(
                    account,
                    chat,
                    &operation,
                    &trigger,
                    Class::Mutation,
                    request,
                )
                .await
            {
                Ok((200, body)) if body["error"].is_null() && body["success"] != false => {
                    record["result"]["state"] = json!("accepted");
                    record["result"]["reason"] = json!("Waiting for authoritative evidence");
                    if answered {
                        record["result"]["state"] = json!("confirmed");
                        record["result"]["reason"] = Value::Null;
                    }
                    if settings {
                        let held = upstream::settings(&body["resource"]["gizmo"]);
                        let sent = sent.unwrap_or_default();
                        if held.is_ok_and(|held| {
                            ["name", "instructions", "emoji", "theme"]
                                .into_iter()
                                .all(|field| held[field] == sent[field])
                                && sent
                                    .get("memory_scope")
                                    .is_none_or(|scope| held["memoryScope"] == *scope)
                        }) {
                            record["result"]["state"] = json!("confirmed");
                            record["result"]["reason"] = Value::Null;
                        }
                    }
                    if let Action::ProjectNew { name, .. } = &action.action {
                        let gizmo = &body["resource"]["gizmo"];
                        if let Some(id) = gizmo["id"].as_str().filter(|s| project_id(s)) {
                            record["result"]["id"] = json!(id);
                            if gizmo["display"]["name"] == name.trim() {
                                db.execute(
                                    "insert or replace into project(id,name) values(?,?)",
                                    params![id, name.trim()],
                                )?;
                                record["result"]["state"] = json!("confirmed");
                                record["result"]["reason"] = Value::Null;
                            }
                        }
                    }
                }
                Ok((status, body)) => {
                    record["result"]["state"] = json!("refused");
                    record["result"]["status"] = json!(status);
                    if let Some(detail) = body["detail"].as_str() {
                        record["result"]["detail"] = json!(detail);
                    }
                    record["result"]["reason"] =
                        json!(format!("ChatGPT refused the change (HTTP {status})"));
                }
                Err(reason) => {
                    record["result"]["reason"] = json!(reason);
                }
            }
            db.execute(
                "update meta set value=? where key=?",
                params![record.to_string(), key],
            )?;
        }
        if record["result"]["state"] == "accepted" {
            let trigger = CONFIRMATION_TRIGGER;
            if settings || matches!(action.action, Action::ProjectNew { .. }) {
                return Ok(record["result"].take());
            }
            let confirmation = async {
                if project.is_some() || matches!(action.action, Action::ProjectDelete { .. }) {
                    self.project_pages(
                        account,
                        replica::Source::Operation(&operation),
                        trigger,
                        project.as_deref(),
                        None,
                    )
                    .await
                    .map(|items| (200, Value::Array(items)))
                    .map_err(|err| err.to_string())
                } else {
                    let (class, confirmation) = match &action.action {
                        Action::ProjectNew { .. } => unreachable!(),
                        Action::Select { .. }
                        | Action::Delete { .. }
                        | Action::Move { .. }
                        | Action::Unmove {} => (
                            Class::Detail,
                            (Method::GET, format!("conversation/{}", action.id), None),
                        ),
                        _ => (
                            Class::List,
                            (
                                Method::POST,
                                "conversations/batch".into(),
                                Some(
                                    json!({"conversation_ids":[action.id],"include_full_history":false}),
                                ),
                            ),
                        ),
                    };
                    self.management_request(account, chat, &operation, trigger, class, confirmation)
                        .await
                }
            };
            let response = timeout(Duration::from_secs(601), confirmation).await
                .unwrap_or_else(|_| Err("Confirmation timed out; retry the same operation ID to reconcile without resubmitting the change".into()));
            match response {
                Err(reason) => record["result"]["reason"] = json!(reason),
                Ok((status, body)) => {
                    record["result"]["observed"] = match &action.action {
                        Action::Select { .. } => body["current_node"].clone(),
                        Action::Delete { .. } => body["detail"]["code"].clone(),
                        Action::ProjectDelete { .. } => {
                            json!(body.as_array().is_some_and(|items| {
                                items
                                    .iter()
                                    .any(|item| item["gizmo"]["gizmo"]["id"] == action.id)
                            }))
                        }
                        Action::Move { .. } | Action::Unmove {} => json!(
                            body.as_array()
                                .map(|items| items.iter().any(|item| item["id"] == action.id))
                        ),
                        _ => {
                            let row = body.as_array().and_then(|items| {
                                items.iter().find(|item| item["id"] == action.id)
                            });
                            let field = match action.action {
                                Action::Rename { .. } => "title",
                                Action::Archive {} | Action::Unarchive {} => "is_archived",
                                _ => "is_starred",
                            };
                            json!(row.and_then(|row| row.get(field)))
                        }
                    };
                    if action.confirm(&mut db, &operation, status, body)? {
                        record["result"]["state"] = json!("confirmed");
                        record["result"]["reason"] = Value::Null;
                    }
                }
            }
            db.execute("update meta set value=? where key=? and json_extract(value,'$.result.state')='accepted'",params![record.to_string(),key])?;
        }
        Ok(record["result"].take())
    }
}
