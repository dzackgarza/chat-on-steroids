use super::{
    Failure, Sender, authorized,
    budget::{self, Class},
    feed::Feed,
    mutation::CONFIRMATION_TRIGGER,
    now, transport,
};
use crate::chat::{queries::valid_uuid, replica, replica::Source};
use anyhow::{Context, Result, bail, ensure};
use axum::{
    Json,
    extract::State,
    http::StatusCode,
    response::{Sse, sse::Event},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{sync::Arc, time::Duration};
use tokio::time::sleep;

#[derive(Deserialize)]
#[serde(tag = "scope", rename_all = "lowercase", deny_unknown_fields)]
pub(super) enum Scope {
    List { origin: Option<Origin> },
    Project { id: String },
    Chat { id: String },
}
#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Origin {
    Scheduled,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Activity {
    account: String,
    chats: Vec<String>,
}

pub(super) async fn activity(
    State(sender): State<Arc<Sender>>,
    Json(input): Json<Activity>,
) -> Result<Json<Value>, Failure> {
    let account = &input.account;
    if !(1..=10).contains(&input.chats.len()) || input.chats.iter().any(|id| !valid_uuid(id)) {
        return Err(Failure::Invalid);
    }
    authorized(account)?;
    let operation = uuid::Uuid::new_v4().to_string();
    let trigger = "active chat list";
    let batch = sender
        .management_request(
            account,
            None,
            &operation,
            trigger,
            Class::List,
            (
                reqwest::Method::POST,
                "conversations/batch".into(),
                Some(json!({"conversation_ids":input.chats,"include_full_history":false})),
            ),
        )
        .await;
    let mut items = json!({});
    let (status, body) = batch.map_err(Failure::Activity)?;
    for chat in &input.chats {
        let row = body
            .as_array()
            .and_then(|entries| entries.iter().find(|row| row["id"] == *chat));
        if status != 200 || row.is_none() {
            items[chat] = json!({"batch_status":status});
            continue;
        }
        let stream = sender
            .management_request(
                account,
                Some(chat),
                &operation,
                trigger,
                Class::List,
                (
                    reqwest::Method::GET,
                    format!("conversation/{chat}/stream_status"),
                    None,
                ),
            )
            .await;
        let state = match stream {
            Ok((200, value)) => value["status"].clone(),
            Ok((code, _)) => json!(format!("HTTP_{code}")),
            Err(_) => json!("ERROR"),
        };
        let row = row.unwrap();
        items[chat] = json!({"update_time":row["update_time"],"stream":state,"async_status":row["async_status"]});
    }
    Ok(Json(json!({"items":items,"operation":operation})))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Recent {
    account: String,
    chat: Option<String>,
}

pub(super) async fn recent(
    State(sender): State<Arc<Sender>>,
    Json(input): Json<Recent>,
) -> Result<Json<Value>, Failure> {
    let account = &input.account;
    authorized(account)?;
    let id = uuid::Uuid::new_v4().to_string();
    let trigger = "active chat list";
    match input.chat.as_deref() {
        Some(chat) if valid_uuid(chat) => {
            sender
                .standing(account, &id, chat, trigger)
                .await
                .map_err(|e| Failure::Activity(e.to_string()))?;
        }
        Some(_) => return Err(Failure::Invalid),
        None => {
            let mut db = replica::writer(account)?;
            sender
                .sidebar_page(&mut db, account, &id, trigger, 0)
                .await
                .map_err(|e| Failure::Activity(e.to_string()))?;
        }
    }
    Ok(Json(json!({"operation":id})))
}

pub(super) fn events(
    sender: Arc<Sender>,
    account: String,
) -> Result<axum::response::Response, Failure> {
    use axum::response::IntoResponse;
    let mut updates = sender.notifications.subscribe();
    let mut changes = sender.changed.subscribe();
    let mut feed = Feed::open(&sender, account.clone())?;
    let stream = async_stream::stream! {
        yield Ok::<_,std::convert::Infallible>(Event::default().data(r#"{"kind":"snapshot"}"#));
        loop{
            let Ok(events)=feed.changes(&sender) else {break};
            for event in events {
                yield Ok(Event::default().data(event.to_string()));
            }
            tokio::select!{
                _=sender.app.shutdown.cancelled()=>break,
                changed=changes.changed()=>if changed.is_err(){break},
                result=updates.recv()=>{
                    let Ok((owner,mut event))=result else {break};
                    if !super::session().is_ok_and(|s|s.account_id==account){break;}
                    if owner==account {
                        if event["kind"]=="chat" && event.get("state").is_none() {
                            let Ok(state)=replica::state(&account,event["id"].as_str().unwrap_or_default()) else {break};
                            event["state"]=json!(state);
                        }
                        yield Ok(Event::default().data(event.to_string()));
                    }
                }
            }
        }
    };
    Ok(Sse::new(stream).into_response())
}

pub(super) async fn submit(
    State(sender): State<Arc<Sender>>,
    Json(scope): Json<Scope>,
) -> Result<(StatusCode, Json<Value>), Failure> {
    let account = super::session()?.account_id;
    let trigger = match &scope {
        Scope::Chat { id } if valid_uuid(id) => "owner Refresh",
        Scope::Project { id }
            if id
                .strip_prefix("g-p-")
                .is_some_and(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_alphanumeric())) =>
        {
            "owner Synchronize of a project"
        }
        Scope::List {
            origin: Some(Origin::Scheduled),
        } => "scheduled synchronization",
        Scope::List { origin: None } => "owner Synchronize",
        _ => return Err(Failure::Invalid),
    };
    let key = (
        account.clone(),
        match &scope {
            Scope::Chat { id } | Scope::Project { id } => id.clone(),
            Scope::List { .. } => "list".into(),
        },
    );
    let mut active = sender.synchronizing.lock();
    if let Some(id) = active.get(&key) {
        return Ok((StatusCode::ACCEPTED, Json(json!({"id":id,"started":true}))));
    }
    let id = uuid::Uuid::new_v4().to_string();
    let receipt = json!({"id":id,"started":true});
    active.insert(key.clone(), id.clone());
    let owner = sender.clone();
    sender.tasks.spawn(async move {
        let mut summary=json!({"kind":"sync","phase":"list","id":id,"listed":null,"read":0,"remaining":null,"error":null});
        let notify=|event:&Value|{let _=owner.notifications.send((account.clone(),event.clone()));};
        notify(&summary);
        let result=tokio::select!{
            _=owner.app.shutdown.cancelled()=>return,
            result=owner.synchronize(&account,&scope,trigger,&id,&mut summary)=>result,
        };
        if let Err(error)=result {summary["error"]=json!(error.to_string());}
        summary["phase"]=json!("ended");
        if let Ok(db)=replica::writer(&account) {
            if let Ok(n)=db.query_row("select count(*) from chat where temporary=0 and state in ('absent','partial','stale')",[],|r|r.get::<_,i64>(0)){
                summary["remaining"]=json!(n);
            }
            if matches!(scope,Scope::List{..}) && record(&db,&summary).is_err(){
                summary["error"]=json!("Cannot record the synchronization result");
            }
        }
        let mut active=owner.synchronizing.lock();
        active.remove(&key);
        notify(&summary);
        notify(&json!({"kind":"upstream"}));
    });
    Ok((StatusCode::ACCEPTED, Json(receipt)))
}

fn record(db: &Connection, summary: &Value) -> Result<()> {
    let at = chrono::DateTime::from_timestamp_millis(now())
        .context("Invalid clock")?
        .to_rfc3339();
    if summary["error"].is_null() {
        let mut report = summary.clone();
        report["at"] = json!(at);
        let tx = db.unchecked_transaction()?;
        if summary.get("listed").is_some() {
            tx.execute(
                "insert or replace into meta(key,value) values('last_sync',?)",
                [report.to_string()],
            )?;
        }
        tx.execute(
            "insert or replace into meta(key,value) values('sync_check',?)",
            [json!({"okAt":at,"failedAt":null,"error":null}).to_string()],
        )?;
        tx.commit()?;
    } else {
        db.execute("insert into meta(key,value) values('sync_check',json_object('okAt',null,'failedAt',?1,'error',?2))
            on conflict(key) do update set value=json_set(value,'$.failedAt',?1,'$.error',?2)",params![at,summary["error"].as_str()])?;
    }
    Ok(())
}
impl Sender {
    pub(super) async fn check_lists(&self) {
        let period = Duration::from_secs(300);
        let mut timer = tokio::time::interval_at(tokio::time::Instant::now() + period, period);
        timer.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            timer.tick().await;
            let Ok(login) = super::session() else {
                continue;
            };
            let account = login.account_id;
            if !self.synchronizing.lock().is_empty() {
                continue;
            }
            let Ok(mut db) = replica::writer(&account) else {
                continue;
            };
            let id = uuid::Uuid::new_v4().to_string();
            let mut summary = json!({"kind":"sync","id":id,"phase":"ended","error":null});
            let result = self.check_sidebar(&mut db, &account, &id).await;
            if let Err(error) = result {
                summary["error"] = json!(error.to_string());
            }
            if record(&db, &summary).is_err() {
                summary["error"] = json!("Cannot save the list check");
            }
            self.notify(&account, summary);
            self.notify(&account, json!({"kind":"upstream"}));
        }
    }

    async fn check_sidebar(&self, db: &mut Connection, account: &str, id: &str) -> Result<()> {
        let mut offset = 0;
        while self
            .sidebar_page(db, account, id, "timed list check", offset)
            .await?
        {
            offset += 100;
        }
        Ok(())
    }

    async fn sidebar_page(
        &self,
        db: &mut Connection,
        account: &str,
        id: &str,
        trigger: &str,
        offset: usize,
    ) -> Result<bool> {
        let page = self.sidebar(account, id, trigger, false, offset).await?;
        let items = page["items"].as_array().context("Missing history page")?;
        let mut changed = items.len() == 100;
        let mut entries = std::collections::BTreeMap::new();
        for raw in items {
            let mut item: replica::Item = serde_json::from_value(raw.clone())?;
            if item.is_temporary_chat == Some(true) {
                continue;
            }
            item.is_archived.get_or_insert(false);
            if item.is_starred != Some(true)
                && db
                    .prepare("select 1 from chat where id=? and list_hash=?")?
                    .exists(params![item.id, item.hash()])?
            {
                changed = false;
            }
            entries.insert(item.id.clone(), (item, true));
        }
        replica::list(db, entries, None, id, None)?;
        self.notify(account, json!({"kind":"list"}));
        Ok(changed)
    }

    async fn sidebar(
        &self,
        account: &str,
        id: &str,
        trigger: &str,
        archived: bool,
        offset: usize,
    ) -> Result<Value> {
        self.fetch_history(
            account,
            Source::Sync(id),
            trigger,
            &sidebar_path(archived, offset),
            Class::List,
        )
        .await
    }

    async fn scan_page(
        &self,
        account: &str,
        id: &str,
        trigger: &str,
        scope: &str,
        path: &str,
    ) -> Result<Value> {
        authorized(account).map_err(|_| anyhow::anyhow!("Please sign in to ChatGPT"))?;
        let db = replica::writer(account)
            .map_err(|_| anyhow::anyhow!("Cannot open the account database"))?;
        let key = format!("sync_page:{scope}:{path}");
        let previous: Option<String> = db
            .query_row("select value from meta where key=?", [&key], |r| r.get(0))
            .optional()?;
        if let Some(previous) = previous {
            let mut record: Value = serde_json::from_str(&previous)?;
            let page = record["page"].take();
            validate_scan_page(path, &page)?;
            db.execute("insert into log(at,kind,sync,facts) values(strftime('%Y-%m-%dT%H:%M:%fZ','now'),'reconciliation',?,?)",
                params![id,json!({"path":path,"resumedFrom":record["sync"]}).to_string()])?;
            list_read(&db, id, path, &page, &record["sync"])?;
            return Ok(page);
        }
        drop(db);
        let page = self
            .fetch_history(account, Source::Sync(id), trigger, path, Class::List)
            .await?;
        validate_scan_page(path, &page)?;
        let db = replica::writer(account)
            .map_err(|_| anyhow::anyhow!("Cannot open the account database"))?;
        db.execute(
            "insert or replace into meta(key,value) values(?,?)",
            params![key, json!({"sync":id,"page":page}).to_string()],
        )?;
        list_read(&db, id, path, &page, &Value::Null)?;
        Ok(page)
    }
    pub(super) async fn history_permit(
        &self,
        account: &str,
        id: &str,
        trigger: &str,
        class: Class,
    ) -> Result<(super::Session, i64, Option<tokio::sync::MutexGuard<'_, ()>>)> {
        let mut changes = self.changed.subscribe();
        loop {
            let guard = match class {
                Class::List => Some(self.list_gate.lock().await),
                Class::Detail => Some(self.detail_gate.lock().await),
                _ => None,
            };
            let login =
                authorized(account).map_err(|_| anyhow::anyhow!("Please sign in to ChatGPT"))?;
            if matches!(
                trigger,
                "timed list check"
                    | "scheduled synchronization"
                    | "owner Synchronize"
                    | "owner Synchronize of a project"
                    | "owner Refresh"
            ) && self
                .app
                .store
                .database()
                .prepare("select 1 from chat_operations where account=? and active=1")?
                .exists([account])?
            {
                drop(guard);
                changes.changed().await?;
                continue;
            }
            let permit = {
                let mut db = self.app.store.database();
                let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
                let permit = budget::admit(&tx, account, id, class, "", now())?;
                if let Ok(row) = &permit {
                    tx.execute(
                        "update chat_requests set cause=? where id=?",
                        params![trigger, row],
                    )?;
                }
                tx.commit()?;
                permit
            };
            match permit {
                Err(hold) if hold.pacing || trigger == CONFIRMATION_TRIGGER => {
                    drop(guard);
                    sleep(Duration::from_millis((hold.until - now()).max(0) as u64)).await
                }
                Err(hold) => {
                    return Err(anyhow::Error::msg(StatusCode::TOO_MANY_REQUESTS)
                        .context(format!("{} until {}", hold.reason, hold.until)));
                }
                Ok(row) => return Ok((login, row, guard)),
            }
        }
    }

    pub(super) fn confirmation_retry(
        &self,
        trigger: &str,
        attempt: i64,
        status: u16,
    ) -> rusqlite::Result<bool> {
        if trigger != CONFIRMATION_TRIGGER || status != 429 {
            return Ok(false);
        }
        self.app.store.database().query_row(
            "select held_until is not null from chat_requests where id=?",
            [attempt],
            |row| row.get(0),
        )
    }

    pub(super) fn request_facts(
        &self,
        attempt: i64,
        method: &str,
        path: &str,
    ) -> rusqlite::Result<String> {
        let path = match path.split_once('?') {
            Some((route @ "estuary/content", _)) => route,
            _ => path,
        };
        self.app.store.database().query_row("select json_object(
            'trigger',cause,'method',?3,'path',?2,'class',class,'status',status,'ms',finished-started,
            'error',code,'retryAfter',retry_after,'resetAt',reset_at,'until',held_until,'scope',scope,
            'reason',reason,'source',source) from chat_requests where id=?1",
            params![attempt,format!("/backend-api/{path}"),method],|row|row.get::<_,String>(0))
    }

    pub(super) async fn fetch_history(
        &self,
        account: &str,
        source: Source<'_>,
        trigger: &str,
        path: &str,
        class: Class,
    ) -> Result<Value> {
        let (id, sync, operation) = match source {
            Source::Sync(id) => (id, Some(id), None),
            Source::Operation(id) => (id, None, Some(id)),
        };
        loop {
            let (login, attempt, _guard) = self.history_permit(account, id, trigger, class).await?;
            let response = transport::history(&self.client, &login, path).await;
            self.received(attempt, &response)?;
            let decoded = match response {
                Ok(response) => {
                    let status = response.status();
                    let body = response.json::<Value>().await;
                    self.body_finished(attempt)?;
                    Some((status, body))
                }
                Err(_) => None,
            };
            let chat = path.strip_prefix("conversation/");
            {
                let facts = self.request_facts(attempt, "GET", path)?;
                let db = replica::writer(account)
                    .map_err(|_| anyhow::anyhow!("Cannot record history request"))?;
                db.execute("insert into log(at,kind,chat,sync,operation,facts) values(strftime('%Y-%m-%dT%H:%M:%fZ','now'),'request',?,?,?,?)",params![chat,sync,operation,facts])?;
            }
            let (status, body) = decoded.context("History request interrupted")?;
            if self.confirmation_retry(trigger, attempt, status.as_u16())? {
                continue;
            }
            if let Some(chat) = chat
                && !matches!(status.as_u16(), 200 | 401 | 413 | 429)
            {
                let deleted = status == 404
                    && body
                        .as_ref()
                        .is_ok_and(|data| data["detail"]["code"] == "conversation_deleted");
                replica::refused(account, chat, id, status.as_u16(), deleted)?;
            }
            if status != StatusCode::OK {
                let code = body
                    .as_ref()
                    .ok()
                    .and_then(|data| data["detail"]["code"].as_str())
                    .map_or_else(String::new, |code| format!(" ({code})"));
                return Err(anyhow::Error::msg(status)
                    .context(format!("ChatGPT returned HTTP {status}{code}")));
            }
            let body = body.map_err(|_| anyhow::anyhow!("Cannot decode history"))?;
            ensure!(
                body["error"].is_null(),
                "ChatGPT returned an error in the history response"
            );
            return Ok(body);
        }
    }

    async fn synchronize(
        &self,
        account: &str,
        scope: &Scope,
        trigger: &str,
        id: &str,
        summary: &mut Value,
    ) -> Result<()> {
        let _lock = self.synchronization.lock().await;
        authorized(account).map_err(|_| anyhow::anyhow!("Please sign in to ChatGPT"))?;
        let mut db = replica::writer(account)
            .map_err(|_| anyhow::anyhow!("Cannot open the account database"))?;
        let queue = if let Scope::Chat { id } = scope {
            vec![id.clone()]
        } else {
            let project = match scope {
                Scope::Project { id } => Some(id.as_str()),
                _ => None,
            };
            let checkpoint = project.unwrap_or("list");
            let pending_key = format!("sync_pending:{checkpoint}");
            let pending = db
                .query_row("select value from meta where key=?", [&pending_key], |r| {
                    r.get::<_, String>(0)
                })
                .optional()?;
            if let Some(pending) = pending {
                summary["listed"] = serde_json::from_str(&pending)?;
            } else {
                let mut entries = std::collections::BTreeMap::new();
                let mut projects = std::collections::BTreeMap::new();
                if let Some(project) = project {
                    projects.insert(project.to_owned(), String::new());
                } else {
                    for archived in [false, true] {
                        let mut offset = 0;
                        loop {
                            let page = self
                                .scan_page(
                                    account,
                                    id,
                                    trigger,
                                    checkpoint,
                                    &sidebar_path(archived, offset),
                                )
                                .await?;
                            let items = page["items"].as_array().context("Missing history page")?;
                            for raw in items {
                                let mut item: replica::Item = serde_json::from_value(raw.clone())
                                    .context("Invalid history entry")?;
                                if !item.is_temporary_chat.unwrap_or(false) {
                                    item.is_archived.get_or_insert(archived);
                                    entries.insert(item.id.clone(), (item, true));
                                }
                            }
                            if items.len() < 100 {
                                break;
                            }
                            offset += 100;
                        }
                    }
                    for raw in self
                        .project_pages(account, Source::Sync(id), trigger, None, Some(checkpoint))
                        .await?
                    {
                        let item = &raw["gizmo"]["gizmo"];
                        let key = item["id"].as_str().context("Missing project ID")?;
                        ensure!(
                            key.starts_with("g-p-")
                                && key.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-'),
                            "Invalid project ID"
                        );
                        projects.insert(
                            key.to_owned(),
                            item["display"]["name"]
                                .as_str()
                                .context("Missing project name")?
                                .to_owned(),
                        );
                    }
                }
                for key in projects.keys() {
                    for raw in self
                        .project_pages(
                            account,
                            Source::Sync(id),
                            trigger,
                            Some(key),
                            Some(checkpoint),
                        )
                        .await?
                    {
                        let item: replica::Item =
                            serde_json::from_value(raw).context("Invalid project entry")?;
                        if item.is_temporary_chat.unwrap_or(false)
                            || item.gizmo_id.as_ref() != Some(key)
                        {
                            continue;
                        }
                        if let Some((previous, sidebar)) = entries.get_mut(&item.id) {
                            if item.update_time > previous.update_time {
                                if *sidebar {
                                    previous.gizmo_id = item.gizmo_id;
                                } else {
                                    *previous = item;
                                }
                            }
                        } else {
                            entries.insert(item.id.clone(), (item, false));
                        }
                    }
                }
                summary["listed"] = json!(entries.len());
                replica::list(
                    &mut db,
                    entries,
                    project.is_none().then_some(projects),
                    id,
                    Some(checkpoint),
                )?;
                self.notify(account, json!({"kind":"list"}));
            }
            let mut stmt=db.prepare("select id from chat where state in ('absent','partial','stale') and temporary=0 and (?1 is null or project_id=?1) order by coalesce(list_time,update_time) desc limit 100")?;
            stmt.query_map([project], |r| r.get::<_, String>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?
        };
        summary["queued"] = json!(queue.len());
        summary["phase"] = json!("bodies");
        let _ = self
            .notifications
            .send((account.to_owned(), summary.clone()));
        let mut stored = 0;
        for chat in queue {
            ensure!(valid_uuid(&chat), "Invalid chat ID");
            let read = self.body(&mut db, account, &chat, id, trigger).await;
            self.announce(account, &chat, &read);
            match read {
                Err(error)
                    if !matches!(scope, Scope::Chat { .. })
                        && error
                            .downcast_ref::<StatusCode>()
                            .is_some_and(|status| !matches!(status.as_u16(), 401 | 429)) =>
                {
                    continue;
                }
                answer => answer?,
            }
            stored += 1;
            summary["read"] = json!(stored);
            let _ = self
                .notifications
                .send((account.to_owned(), summary.clone()));
        }
        let completed = match scope {
            Scope::List { .. } => Some("list"),
            Scope::Project { id } => Some(id.as_str()),
            Scope::Chat { .. } => None,
        };
        if let Some(scope) = completed {
            db.execute(
                "delete from meta where key=?",
                [format!("sync_pending:{scope}")],
            )?;
        }
        Ok(())
    }

    pub(super) async fn project_pages(
        &self,
        account: &str,
        source: Source<'_>,
        trigger: &str,
        project: Option<&str>,
        checkpoint: Option<&str>,
    ) -> Result<Vec<Value>> {
        let mut items = Vec::new();
        let mut cursor = project.map(|_| String::from("0"));
        loop {
            let mut path = match project {
                Some(key) => format!("gizmos/{key}/conversations?"),
                None => "gizmos/snorlax/sidebar?owned_only=true&conversations_per_gizmo=0&".into(),
            };
            if let Some(next) = cursor {
                path.push_str(
                    &url::form_urlencoded::Serializer::new(String::new())
                        .append_pair("cursor", &next)
                        .finish(),
                );
            }
            let mut page = match (source, checkpoint) {
                (Source::Sync(id), Some(scope)) => {
                    self.scan_page(account, id, trigger, scope, &path).await?
                }
                _ => {
                    self.fetch_history(account, source, trigger, &path, Class::List)
                        .await?
                }
            };
            items.append(
                page["items"]
                    .as_array_mut()
                    .context("Missing project page")?,
            );
            match &page["cursor"] {
                Value::Null => break,
                Value::String(next) if next.is_empty() => break,
                Value::String(next) => cursor = Some(next.clone()),
                _ => bail!("Invalid project cursor"),
            }
        }
        Ok(items)
    }
}

fn list_read(db: &Connection, id: &str, path: &str, page: &Value, resumed: &Value) -> Result<()> {
    let entries = page["items"]
        .as_array()
        .context("Missing history page")?
        .len();
    db.execute(
        "insert into log(at,kind,sync,facts) values(strftime('%Y-%m-%dT%H:%M:%fZ','now'),'list read',?,?)",
        params![id,json!({"path":path,"entries":entries,"cursor":page["cursor"],"resumedFrom":resumed}).to_string()],
    )?;
    Ok(())
}

fn sidebar_path(archived: bool, offset: usize) -> String {
    format!(
        "conversations?exclude_conversation_origin=tpp&expand=false&hide_snorlax=false&is_archived={archived}&is_starred=false&limit=100&order=updated&offset={offset}"
    )
}

fn validate_scan_page(path: &str, page: &Value) -> Result<()> {
    let rows = page["items"].as_array().context("Missing history page")?;
    if path.starts_with("gizmos/") {
        ensure!(
            page["cursor"].is_null() || page["cursor"].is_string(),
            "Invalid project cursor"
        );
    }
    for raw in rows {
        if path.starts_with("gizmos/snorlax/sidebar?") {
            let item = &raw["gizmo"]["gizmo"];
            let key = item["id"].as_str().context("Missing project ID")?;
            ensure!(
                key.starts_with("g-p-")
                    && key.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-'),
                "Invalid project ID"
            );
            ensure!(item["display"]["name"].is_string(), "Missing project name");
        } else {
            let item: replica::Item =
                serde_json::from_value(raw.clone()).context("Invalid history entry")?;
            ensure!(
                item.is_temporary_chat == Some(true) || valid_uuid(&item.id),
                "Invalid list identity"
            );
        }
    }
    Ok(())
}
