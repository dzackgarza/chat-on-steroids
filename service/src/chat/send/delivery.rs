use super::super::{queries::valid_uuid, replica};
use super::{
    Class, Failure, HeaderMap, Input, Receipt, Reply, Sender, Stream, authorized, budget, now,
    transport,
};
use anyhow::{Result, ensure};
use chrono::DateTime;
use eventsource_stream::Eventsource;
use futures_util::StreamExt;
use reqwest::{Response, header};
use serde_json::{Value, json};
use std::time::Duration;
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
            authorized(account).map_err(|_| anyhow::anyhow!("Session unavailable"))?;
            let permit = {
                let config = self.app.config.read();
                let mut db = self.app.store.database();
                let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
                if matches!(class, Class::Send) {
                    Self::authorize_worker(&tx, &config, &receipt.operation)?;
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
        let db = self.app.store.database();
        match response {
            Ok(r) => budget::finish(
                &db,
                id,
                Some(r.status().as_u16()),
                r.headers(),
                None,
                None,
                now(),
            ),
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
                None,
                now(),
            ),
        }
    }

    pub(super) fn body_finished(&self, attempt: i64) -> rusqlite::Result<()> {
        self.app.store.database().execute(
            "update chat_requests set finished=? where id=?",
            rusqlite::params![now(), attempt],
        )?;
        Ok(())
    }

    pub(super) async fn deliver(
        &self,
        account: &str,
        receipt: &mut Receipt,
        stream: &mut Stream,
        input: &Input,
    ) -> Result<End> {
        let Ok(session) = authorized(account) else {
            return Ok(("notSent", Some("ChatGPT sign-in required")));
        };
        let (headers, template) = transport::prepare(receipt.temporary, &session).await?;
        let body = input.build(template, &receipt.message, now())?;
        if let Some(model) = body["model"].as_str() {
            receipt.model = model.into();
        }
        let attempt = match self.admit(account, receipt, Class::Send).await? {
            Ok(id) => id,
            Err(held) => {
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
                None,
                now(),
            )?;
            return Ok(("notSent", Some("Session changed during preparation")));
        }
        self.save(receipt, "dispatching", None, true)?;
        let response = transport::post(&self.client, Class::Send, headers.clone(), &body).await;
        self.received(attempt, &response)?;
        let Ok(mut response) = response else {
            return self.recover(account, receipt, stream).await;
        };
        if !is_stream(&response) {
            let status = response.status().as_u16();
            let detail = response.json::<Value>().await.unwrap_or(Value::Null);
            let code = detail["detail"]["code"]
                .as_str()
                .or_else(|| detail["error"]["code"].as_str());
            budget::finish(
                &self.app.store.database(),
                attempt,
                Some(status),
                &HeaderMap::new(),
                code,
                reset(&detail),
                now(),
            )?;
            receipt.outcome = json!({"status":status,"code":code,"detail":detail.get("detail").or_else(||detail.get("error")),
                "contextFull":status==413 && code==Some("conversation_length_exceeds_limit")});
            return if status == 200 {
                Ok(("unknownAnswer", Some("No event stream")))
            } else {
                Ok(("refused", Some("Provider refused the send")))
            };
        }
        self.live
            .lock()
            .get_mut(&receipt.operation)
            .unwrap()
            .headers = Some(headers.clone());
        receipt.accepted_at = Some(now());
        self.save(receipt, "accepted", None, true)?;
        let mut attempt_id = attempt;
        let mut resumes = 0;
        loop {
            let mut events = response.bytes_stream().eventsource();
            while let Some(Ok(event)) = events.next().await {
                if stream.push(&event.data).is_err() {
                    receipt.outcome = stream.outcome();
                    return Ok((
                        "unknownAnswer",
                        Some("Conflicting or unsupported stream data"),
                    ));
                }
                let next = stream.outcome();
                let persist = receipt.state != "streaming"
                    || receipt.chat != stream.chat
                    || receipt.outcome["reply"] != next["reply"]
                    || receipt.outcome["request"] != next["request"]
                    || receipt.outcome["turn"] != next["turn"];
                receipt.chat = stream.chat.clone();
                receipt.outcome = next;
                if let Some(error) = &stream.error {
                    budget::finish(
                        &self.app.store.database(),
                        attempt_id,
                        Some(200),
                        &HeaderMap::new(),
                        error["code"].as_str(),
                        reset(error),
                        now(),
                    )?;
                    return Ok((
                        "providerError",
                        Some("Provider returned an error in the response stream"),
                    ));
                }
                if stream.complete {
                    break;
                }
                if persist {
                    self.save(receipt, "streaming", None, true)?;
                } else if let Some(item) = self.live.lock().get_mut(&receipt.operation) {
                    item.outcome = receipt.outcome.clone();
                    self.changed.send_modify(|n| *n += 1);
                }
            }
            drop(events);
            if stream.complete {
                if receipt.temporary {
                    return if receipt.outcome["terminal"] == true {
                        Ok(("terminalConfirmed", None))
                    } else {
                        Ok(("unknownAnswer", Some("No matching final message")))
                    };
                }
                break;
            }
            self.save(receipt, "uncertain", Some("Stream interrupted"), true)?;
            let (Some(chat), Some(token)) = (&stream.chat, &stream.resume_token) else {
                break;
            };
            let mut resumed = None;
            while resumes < 12 {
                sleep(Duration::from_secs_f64(
                    (0.3 * 1.5_f64.powi(resumes)).min(5.0),
                ))
                .await;
                resumes += 1;
                let Ok(id) = self.admit(account, receipt, Class::Resume).await? else {
                    break;
                };
                let mut auth = headers.clone();
                auth.insert("x-conduit-token", token.parse()?);
                let reply = transport::post(
                    &self.client,
                    Class::Resume,
                    auth,
                    &json!({"conversation_id":chat,"offset":stream.offset}),
                )
                .await;
                self.received(id, &reply)?;
                if let Ok(response) = reply {
                    if is_stream(&response) {
                        resumed = Some((response, id));
                        break;
                    }
                    if response.status().is_client_error() {
                        break;
                    }
                }
            }
            let Some((next, id)) = resumed else { break };
            response = next;
            attempt_id = id;
        }
        self.recover(account, receipt, stream).await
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
                if let Ok(response) = response {
                    let status = response.status().as_u16();
                    if status == 200 {
                        let body = response.json::<Value>().await;
                        self.body_finished(id)?;
                        let body = body?;
                        let matched = stream.reconcile(&body).is_ok();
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
                    } else if status != 429 && status != 503 {
                        let body = response.json::<Value>().await.unwrap_or(Value::Null);
                        self.body_finished(id)?;
                        receipt.outcome["history"] = json!({"status":status,"detail":body["detail"],
                            "contextFull":status==413 && body["detail"]["code"]=="conversation_length_exceeds_limit"});
                        return Ok(("unknownAnswer", Some("Conversation read refused")));
                    } else {
                        let _ = response.bytes().await;
                        self.body_finished(id)?;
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

    pub(super) async fn stop(&self, account: &str, id: &str, owner: Option<i64>) -> Reply {
        let status = self.status(account, id, owner)?;
        let receipt: Receipt = serde_json::from_value(status.clone())?;
        if status["active"] != true {
            return Ok(stopped(&status));
        }
        let Some(chat) = receipt.chat.as_deref().filter(|id| valid_uuid(id)) else {
            return Ok(json!({"stopped":false,"state":"unavailable"}));
        };
        authorized(account)?;
        let headers = {
            let mut live = self.live.lock();
            let item = live.get_mut(id).ok_or(Failure::Missing)?;
            if item.stopping {
                return Ok(stopped(&status));
            }
            let Some(headers) = item.headers.clone() else {
                return Ok(json!({"stopped":false,"state":"unavailable"}));
            };
            item.stopping = true;
            headers
        };
        let Ok(attempt) = self
            .admit(account, &receipt, Class::Stop)
            .await
            .map_err(|_| Failure::InvalidSession)?
        else {
            return Ok(stopped(&status));
        };
        let response = transport::post(
            &self.client,
            Class::Stop,
            headers,
            &json!({"conversation_id":chat}),
        )
        .await;
        self.received(attempt, &response)
            .map_err(|_| Failure::Database)?;
        let mut result = stopped(&self.status(account, id, owner)?);
        result["acknowledged"] = json!(response.is_ok_and(|r| r.status() == 200));
        Ok(result)
    }
}

fn is_stream(response: &Response) -> bool {
    response.status() == 200
        && response
            .headers()
            .get(header::CONTENT_TYPE)
            .is_some_and(|v| v.to_str().is_ok_and(|s| s.starts_with("text/event-stream")))
}

fn reset(body: &Value) -> Option<i64> {
    let hold = body["blocked_features"]
        .as_array()?
        .iter()
        .find(|item| item["name"] == "send")?;
    DateTime::parse_from_rfc3339(hold["resets_after"].as_str()?)
        .ok()
        .map(|t| t.timestamp_millis())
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
