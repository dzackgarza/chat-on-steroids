use super::super::{evidence::too_large, queries::valid_uuid, replica};
use super::{
    Class, Failure, HeaderMap, Input, Receipt, Reply, Sender, Stream, Unprepared, Unsent,
    authorized, budget,
    failure::{self, Admission, Session},
    now, schedule, transport,
};
use anyhow::{Result, ensure};
use eventsource_stream::{EventStreamError, Eventsource};
use futures_util::StreamExt;
use reqwest::{Response, header};
use rusqlite::{OptionalExtension, params};
use serde_json::{Value, json};
use std::{ops::ControlFlow, sync::Arc, time::Duration};
use tokio::time::{Instant, sleep, timeout_at};

type End = (&'static str, Option<&'static str>);

impl Sender {
    async fn admit(
        &self,
        account: &str,
        receipt: &Receipt,
        class: Class,
    ) -> Result<Result<i64, budget::Hold>> {
        loop {
            authorized(account).map_err(|_| Unprepared {
                failure: Unsent::Session(Session::SignInRequired),
                detail: "Session unavailable".into(),
            })?;
            let permit = {
                let config = self.app.config.read();
                let mut db = self.app.store.database();
                let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
                if matches!(class, Class::Send) {
                    Self::authorize_worker(&tx, &config, &receipt.operation)
                        .and_then(|()| schedule::authorize(&tx, &config, &receipt.operation))
                        .map_err(|error| Unprepared {
                            failure: Unsent::Admission(Admission::NotAuthorized),
                            detail: error.to_string(),
                        })?;
                }
                let result = budget::admit(
                    &tx,
                    account,
                    &receipt.operation,
                    class,
                    &receipt.model,
                    now(),
                )?;
                tx.commit()?;
                result
            };
            match permit {
                Err(hold) if hold.pacing => {
                    sleep(Duration::from_millis((hold.until - now()).max(0) as u64)).await
                }
                other => return Ok(other),
            }
        }
    }

    pub(super) fn received(&self, id: i64, response: &reqwest::Result<Response>) -> Result<()> {
        let mut store = self.app.store.database();
        let db = store.transaction()?;
        match response {
            Ok(r) => budget::finish(&db, id, Some(r.status().as_u16()), r.headers(), None, now()),
            Err(e) => budget::finish(
                &db,
                id,
                None,
                &HeaderMap::new(),
                Some(if e.is_timeout() {
                    "timeout"
                } else {
                    "connection"
                }),
                now(),
            ),
        }?;
        db.commit()?;
        self.changed.send_modify(|n| *n += 1);
        Ok(())
    }

    fn check_limit(self: &Arc<Self>, account: &str, receipt: &Receipt) {
        let (sender, account, receipt) = (self.clone(), account.to_owned(), receipt.clone());
        self.tasks.spawn(async move {
            let checked = tokio::select! {
                _ = sender.app.shutdown.cancelled() => return,
                checked = sender.read_limit(&account, &receipt) => checked,
            };
            if let Err(error) = checked {
                sender.app.log(&format!("Send limit check failed: {error}"));
            }
        });
    }

    async fn read_limit(&self, account: &str, receipt: &Receipt) -> Result<()> {
        let Ok(attempt) = self.admit(account, receipt, Class::Limit).await? else {
            return Ok(());
        };
        let refusals = failure::unconfirmed(&self.app.store.database(), account)?;
        let session = authorized(account).map_err(|_| anyhow::anyhow!("Session unavailable"))?;
        let response = transport::limit(&self.client, &session).await;
        self.received(attempt, &response)?;
        let observed = now();
        let response = response?;
        if response.status() == 200 {
            let answer = response.json::<Value>().await.unwrap_or(Value::Null);
            let mut store = self.app.store.database();
            let db = store.transaction()?;
            let checked = budget::checked(&db, attempt, &answer, observed, now())?;
            failure::checked(&db, &refusals, checked)?;
            db.commit()?;
        }
        self.changed.send_modify(|n| *n += 1);
        Ok(())
    }

    pub(super) fn body_finished(&self, attempt: i64) -> rusqlite::Result<()> {
        self.app.store.database().execute(
            "update chat_requests set finished=? where id=?",
            rusqlite::params![now(), attempt],
        )?;
        Ok(())
    }

    pub(super) async fn deliver(
        self: &Arc<Self>,
        account: &str,
        receipt: &mut Receipt,
        stream: &mut Stream,
        input: &Input,
    ) -> Result<End> {
        let Ok(session) = authorized(account) else {
            receipt.failure = Some(Unsent::Session(Session::SignInRequired));
            return Ok(("notSent", Some("ChatGPT sign-in required")));
        };
        let (headers, template) = transport::prepare(receipt.temporary, &session).await?;
        let body = input.build(template, &receipt.message, now())?;
        if let Some(model) = body["model"].as_str() {
            receipt.model = model.into();
        }
        let attempt = match self.admit(account, receipt, Class::Send).await {
            Err(error) => {
                receipt.failure = Some(match error.downcast_ref::<Unprepared>() {
                    Some(unprepared) => unprepared.failure,
                    None if error.is::<budget::Damaged>() => {
                        Unsent::Admission(Admission::DamagedState)
                    }
                    None => Unsent::Admission(Admission::Unknown),
                });
                receipt.interrupt("admission", error.to_string(), None, 0);
                return Ok(("notSent", Some("Send not admitted")));
            }
            Ok(Ok(id)) => id,
            Ok(Err(held)) => {
                receipt.failure = Some(Unsent::Admission(Admission::Hold));
                receipt.outcome = json!({"hold":held});
                return Ok(("notSent", Some("Send held")));
            }
        };
        if !authorized(account).is_ok_and(|s| s.access_token == session.access_token) {
            budget::finish(
                &self.app.store.database(),
                attempt,
                None,
                &HeaderMap::new(),
                Some("session_changed"),
                now(),
            )?;
            receipt.failure = Some(Unsent::Session(Session::SessionChanged));
            return Ok(("notSent", Some("Session changed during preparation")));
        }
        self.save(receipt, "dispatching", None, true)?;
        let response = transport::post(
            &self.client,
            &session,
            Class::Send,
            Some(&headers),
            None,
            &body,
        )
        .await;
        self.received(attempt, &response)?;
        let response = match response {
            Ok(response) => response,
            Err(error) => {
                receipt.interrupt("connection", cause(error), None, 0);
                return self.recover(account, receipt, stream).await;
            }
        };
        if !is_stream(&response) {
            let status = response.status().as_u16();
            let detail = response.json::<Value>().await.unwrap_or(Value::Null);
            let code = detail["detail"]["code"]
                .as_str()
                .or_else(|| detail["error"]["code"].as_str());
            let large = code.is_some_and(too_large);
            receipt.outcome = json!({"status":status,"code":code,"detail":detail.get("detail").or_else(||detail.get("error")),
                "contextFull":status==413 && large});
            let end = if status == 200 {
                ("unknownAnswer", Some("No event stream"))
            } else {
                ("refused", Some("Provider refused the send"))
            };
            let chat = receipt
                .chat
                .clone()
                .filter(|_| !large && !matches!(status, 200 | 401 | 429 | 500..));
            let operation = receipt.operation.clone();
            self.save_with(receipt, end.0, end.1, false, |db| {
                let at = now();
                budget::finish(db, attempt, Some(status), &HeaderMap::new(), code, at)?;
                if let Some(chat) = chat
                    && !budget::blocked(db, account, at)?
                {
                    failure::refused(db, account, &chat, &operation, at)?;
                }
                Ok(())
            })?;
            if status == 429 || status != 200 && !large {
                self.check_limit(account, receipt);
            }
            return Ok(end);
        }
        self.live
            .lock()
            .get_mut(&receipt.operation)
            .unwrap()
            .headers = Some(headers.clone());
        receipt.accepted_at = Some(now());
        let chat = receipt.chat.clone();
        self.save_with(receipt, "accepted", None, true, |db| {
            if let Some(chat) = chat {
                failure::accepted(db, account, &chat)?;
            }
            Ok(())
        })?;
        match self
            .read(account, receipt, stream, response, attempt, false)
            .await?
        {
            ControlFlow::Continue(()) => {
                self.follow(account, receipt, stream, Some(&headers)).await
            }
            ControlFlow::Break(Some(end)) => Ok(end),
            ControlFlow::Break(None) => self.recover(account, receipt, stream).await,
        }
    }

    pub(super) async fn reopen(
        self: &Arc<Self>,
        account: &str,
        receipt: &mut Receipt,
        stream: &mut Stream,
    ) -> Result<End> {
        let kept = self
            .app
            .store
            .database()
            .query_row(
                "SELECT stream FROM chat_resume WHERE operation=?",
                [&receipt.operation],
                |r| r.get::<_, String>(0),
            )
            .optional()?;
        if let Some(kept) = kept {
            *stream = serde_json::from_str(&kept)?;
            if !stream.complete {
                return self.follow(account, receipt, stream, None).await;
            }
        }
        self.recover(account, receipt, stream).await
    }

    fn checkpoint(&self, receipt: &mut Receipt, stream: &Stream) -> Result<()> {
        receipt.position = stream.offset;
        if !receipt.temporary {
            self.app.store.database().execute(
                "INSERT OR REPLACE INTO chat_resume(operation,stream) VALUES(?,?)",
                params![receipt.operation, serde_json::to_string(stream)?],
            )?;
        }
        Ok(())
    }

    async fn read(
        self: &Arc<Self>,
        account: &str,
        receipt: &mut Receipt,
        stream: &mut Stream,
        response: Response,
        attempt: i64,
        resumed: bool,
    ) -> Result<ControlFlow<Option<End>>> {
        if let Some(token) = response.headers().get("x-conduit-token")
            && let Some(item) = self.live.lock().get_mut(&receipt.operation)
        {
            item.conduit = Some(token.to_str()?.to_owned());
        }
        let first = stream.offset;
        let mut admitted = false;
        let mut kept = Instant::now();
        let mut events = response.bytes_stream().eventsource();
        let (kind, detail) = loop {
            let event = match events.next().await {
                Some(Ok(event)) => event,
                Some(Err(EventStreamError::Transport(error))) => break ("read", cause(error)),
                Some(Err(EventStreamError::Utf8(error))) => break ("decode", error.to_string()),
                Some(Err(EventStreamError::Parser(_))) => {
                    break ("decode", "Invalid event framing".into());
                }
                None if resumed && !admitted => {
                    break ("noProgress", "The stream had no new event".into());
                }
                None => break ("eof", "The stream ended without a terminal event".into()),
            };
            let position = stream.offset;
            match stream.push(&event.data) {
                Ok(true) => admitted = true,
                Ok(false) => continue,
                Err(error) => {
                    stream.offset = position;
                    receipt.outcome = stream.outcome();
                    receipt.interrupt("invalid", error.to_string(), Some(200), position);
                    return Ok(ControlFlow::Break(receipt.temporary.then_some((
                        "unknownAnswer",
                        Some("Conflicting or unsupported stream data"),
                    ))));
                }
            }
            let next = stream.outcome();
            let persist = receipt.state != "streaming"
                || receipt.chat != stream.chat
                || ["reply", "request", "turn"]
                    .iter()
                    .any(|key| receipt.outcome[key] != next[key])
                || kept.elapsed() >= Duration::from_secs(1);
            receipt.chat.clone_from(&stream.chat);
            receipt.outcome = next;
            if let Some(error) = &stream.error {
                budget::finish(
                    &self.app.store.database(),
                    attempt,
                    Some(200),
                    &HeaderMap::new(),
                    error["code"].as_str(),
                    now(),
                )?;
                if !error["code"].as_str().is_some_and(too_large) {
                    self.check_limit(account, receipt);
                }
                return Ok(ControlFlow::Break(Some((
                    "providerError",
                    Some("Provider returned an error in the response stream"),
                ))));
            }
            if stream.complete {
                self.checkpoint(receipt, stream)?;
                let temporary = if receipt.outcome["terminal"] == true {
                    ("terminalConfirmed", None)
                } else {
                    ("unknownAnswer", Some("No matching final message"))
                };
                return Ok(ControlFlow::Break(receipt.temporary.then_some(temporary)));
            }
            if persist {
                kept = Instant::now();
                self.checkpoint(receipt, stream)?;
                self.save(receipt, "streaming", None, true)?;
                self.record_messages(receipt, stream);
            } else if let Some(item) = self.live.lock().get_mut(&receipt.operation) {
                item.outcome = receipt.outcome.clone();
                self.changed.send_modify(|n| *n += 1);
            }
        };
        if resumed && !admitted {
            stream.offset = first;
        }
        self.checkpoint(receipt, stream)?;
        receipt.interrupt(kind, detail, Some(200), stream.offset);
        self.save(receipt, "uncertain", Some("Stream interrupted"), true)?;
        Ok(ControlFlow::Continue(()))
    }

    async fn follow(
        self: &Arc<Self>,
        account: &str,
        receipt: &mut Receipt,
        stream: &mut Stream,
        live: Option<&HeaderMap>,
    ) -> Result<End> {
        while let Some((response, attempt)) = self.resume(account, receipt, stream, live).await? {
            match self
                .read(account, receipt, stream, response, attempt, true)
                .await?
            {
                ControlFlow::Continue(()) => (),
                ControlFlow::Break(Some(end)) => return Ok(end),
                ControlFlow::Break(None) => break,
            }
        }
        self.recover(account, receipt, stream).await
    }

    async fn resume(
        &self,
        account: &str,
        receipt: &mut Receipt,
        stream: &Stream,
        live: Option<&HeaderMap>,
    ) -> Result<Option<(Response, i64)>> {
        let (Some(chat), Some(token)) = (&stream.chat, &stream.resume_token) else {
            return Ok(None);
        };
        loop {
            let tries = self.app.store.database().query_row(
                "SELECT count(*) FROM chat_requests WHERE operation=? AND class='resume'",
                [&receipt.operation],
                |r| r.get::<_, i32>(0),
            )?;
            if tries >= 12 {
                return Ok(None);
            }
            sleep(Duration::from_secs_f64(
                (0.3 * 1.5_f64.powi(tries)).min(5.0),
            ))
            .await;
            let stopping = self
                .live
                .lock()
                .get(&receipt.operation)
                .is_some_and(|item| item.stopping);
            let session = match authorized(account) {
                Ok(session) if !stopping => session,
                _ => return Ok(None),
            };
            let attempt = match self.admit(account, receipt, Class::Resume).await? {
                Ok(attempt) => attempt,
                Err(hold) => {
                    receipt.outcome["hold"] = json!(hold);
                    self.save(receipt, "uncertain", Some("Resume held"), true)?;
                    sleep(Duration::from_millis((hold.until - now()).max(0) as u64)).await;
                    continue;
                }
            };
            let reply = transport::post(
                &self.client,
                &session,
                Class::Resume,
                live,
                Some(token),
                &json!({"conversation_id":chat,"offset":stream.offset}),
            )
            .await;
            self.received(attempt, &reply)?;
            let response = match reply {
                Ok(response) if is_stream(&response) => return Ok(Some((response, attempt))),
                Ok(response) => response,
                Err(error) => {
                    receipt.interrupt("connection", cause(error), None, stream.offset);
                    self.save(receipt, "uncertain", Some("Resume interrupted"), true)?;
                    continue;
                }
            };
            let status = response.status();
            let detail = match response.json::<Value>().await {
                Ok(body) => body["detail"]["code"]
                    .as_str()
                    .or_else(|| body["error"]["code"].as_str())
                    .or_else(|| body["detail"].as_str())
                    .unwrap_or("No provider code")
                    .to_owned(),
                Err(error) => cause(error),
            };
            receipt.interrupt("refused", detail, Some(status.as_u16()), stream.offset);
            self.save(receipt, "uncertain", Some("Resume refused"), true)?;
            if status.is_client_error() && status != 429 {
                return Ok(None);
            }
        }
    }

    pub(super) async fn recover(
        &self,
        account: &str,
        receipt: &mut Receipt,
        stream: &mut Stream,
    ) -> Result<End> {
        self.save(
            receipt,
            "uncertain",
            Some("Awaiting authoritative conversation evidence"),
            true,
        )?;
        if receipt.temporary {
            return Ok((
                "recoveryEnded",
                Some("Temporary Chat has no readable history"),
            ));
        }
        let Some(chat) = receipt.chat.clone() else {
            return Ok(("recoveryEnded", Some("No confirmed conversation identity")));
        };
        ensure!(valid_uuid(&chat), "Invalid provider identity");
        let deadline = Instant::now() + Duration::from_secs(601);
        let poll = async {
            loop {
                let Ok(session) = authorized(account) else {
                    return Ok(("recoveryEnded", Some("Sign in to reconcile this send")));
                };
                let guard = self.detail_gate.lock().await;
                let id = match self.admit(account, receipt, Class::Detail).await? {
                    Ok(id) => id,
                    Err(hold) => {
                        receipt.outcome["hold"] = json!(hold);
                        self.save(receipt, "uncertain", Some("History held"), true)?;
                        drop(guard);
                        sleep(Duration::from_millis((hold.until - now()).max(0) as u64)).await;
                        continue;
                    }
                };
                let response = transport::detail(&self.client, &session, &chat).await;
                self.received(id, &response)?;
                let status = response.as_ref().ok().map(|r| r.status().as_u16());
                let body = match response {
                    Ok(response) => response.json::<Value>().await,
                    Err(error) => Err(error),
                };
                self.body_finished(id)?;
                match (status, body) {
                    (Some(200), Ok(body)) => {
                        let matched = stream.reconcile(&body).is_ok();
                        stream.stopped = matched
                            && self.turn(account, &body).is_ok_and(|turn| {
                                turn.state == "interrupted" && turn.message == receipt.message
                            });
                        receipt.outcome = stream.outcome();
                        if matched && receipt.outcome["terminal"] == true {
                            let cached = match replica::writer(account) {
                                Ok(mut db) => replica::store(
                                    &mut db,
                                    &chat,
                                    body,
                                    replica::Source::Operation(&receipt.operation),
                                ),
                                Err(_) => Err(anyhow::anyhow!("Cannot open the account database")),
                            };
                            if let Err(error) = cached {
                                receipt.outcome["cacheError"] = json!(error.to_string());
                            } else {
                                let _ = self
                                    .notifications
                                    .send((account.to_owned(), json!({"kind":"chat","id":chat})));
                            }
                            return Ok(("terminalConfirmed", None));
                        }
                        if stream.error.is_some() {
                            return Ok(("providerError", Some("Stored provider error")));
                        }
                        self.save(
                            receipt,
                            "uncertain",
                            Some(if matched {
                                "No terminal record yet"
                            } else {
                                "Stored conversation does not match the send"
                            }),
                            true,
                        )?;
                    }
                    (Some(200 | 429 | 503) | None, Err(error)) => {
                        receipt.outcome["history"] = json!({"error":cause(error)});
                    }
                    (Some(429 | 503) | None, Ok(_)) => (),
                    (Some(status), body) => {
                        let body = body.unwrap_or(Value::Null);
                        receipt.outcome["history"] = json!({"status":status,"detail":body["detail"],
                            "contextFull":status==413 && body["detail"]["code"]=="conversation_length_exceeds_limit"});
                        return Ok(("unknownAnswer", Some("Conversation read refused")));
                    }
                }
                drop(guard);
                sleep(Duration::from_secs(5)).await;
            }
        };
        timeout_at(deadline, poll)
            .await
            .unwrap_or(Ok(("recoveryEnded", Some("Reconciliation timed out"))))
    }

    pub(super) async fn stop(&self, account: &str, id: &str, owner: Option<&str>) -> Reply {
        let answer = self.end(account, id, owner).await?;
        schedule::stopped(&self.app.store.database(), id, &answer)
            .map_err(|_| Failure::Database)?;
        self.changed.send_modify(|n| *n += 1);
        Ok(answer)
    }

    async fn end(&self, account: &str, id: &str, owner: Option<&str>) -> Reply {
        let status = self.status(account, id, owner)?;
        let receipt: Receipt = serde_json::from_value(status.clone())?;
        if status["active"] != true {
            return Ok(stopped(&status));
        }
        let Some(chat) = receipt.chat.as_deref().filter(|id| valid_uuid(id)) else {
            return Ok(json!({"stopped":false,"state":"unavailable"}));
        };
        let session = authorized(account)?;
        schedule::stopping(&self.app.store.database(), id).map_err(|_| Failure::Database)?;
        let (headers, conduit, requested) = {
            let mut live = self.live.lock();
            let item = live.get_mut(id).ok_or(Failure::Missing)?;
            (
                item.headers.clone(),
                item.conduit.clone(),
                std::mem::replace(&mut item.stopping, true),
            )
        };
        let mut acknowledged = None;
        if !requested {
            let permit = self.admit(account, &receipt, Class::Stop).await;
            let Ok(Ok(attempt)) = permit else {
                if let Some(item) = self.live.lock().get_mut(id) {
                    item.stopping = false;
                }
                return Ok(json!({"stopped":false,"state":"unavailable"}));
            };
            let response = transport::post(
                &self.client,
                &session,
                Class::Stop,
                headers.as_ref(),
                conduit.as_deref(),
                &json!({"conversation_id":chat,"exclude_async_types":[]}),
            )
            .await;
            self.received(attempt, &response)
                .map_err(|_| Failure::Database)?;
            acknowledged = Some(response.is_ok_and(|r| r.status() == 200));
        }
        if acknowledged == Some(false) {
            if let Some(item) = self.live.lock().get_mut(id) {
                item.stopping = false;
            }
        } else {
            self.settled(account, id, owner, STOP_EVIDENCE).await?;
        }
        let mut result = stopped(&self.status(account, id, owner)?);
        result["acknowledged"] = json!(acknowledged);
        Ok(result)
    }

    pub(super) async fn settled(
        &self,
        account: &str,
        id: &str,
        owner: Option<&str>,
        limit: Duration,
    ) -> Reply {
        let mut changes = self.changed.subscribe();
        let deadline = Instant::now() + limit;
        loop {
            changes.borrow_and_update();
            let status = self.status(account, id, owner)?;
            if status["active"] != true
                || !matches!(timeout_at(deadline, changes.changed()).await, Ok(Ok(())))
            {
                return Ok(status);
            }
        }
    }
}

pub(super) const STOP_EVIDENCE: Duration = Duration::from_secs(20);

fn cause(error: reqwest::Error) -> String {
    let error = error.without_url();
    let mut text = error.to_string();
    let mut next = std::error::Error::source(&error);
    while let Some(source) = next {
        text = format!("{text}: {source}");
        next = source.source();
    }
    text
}

fn is_stream(response: &Response) -> bool {
    response.status() == 200
        && response
            .headers()
            .get(header::CONTENT_TYPE)
            .is_some_and(|v| v.to_str().is_ok_and(|s| s.starts_with("text/event-stream")))
}

fn stopped(status: &Value) -> Value {
    let outcome = &status["outcome"];
    if status["state"] == "terminalConfirmed" {
        if outcome["interrupted"] == true {
            return json!({"stopped":true,"state":"stopped"});
        }
        return json!({"stopped":false,"state":"alreadyEnded"});
    }
    json!({"stopped":false,"state":"unconfirmed"})
}
