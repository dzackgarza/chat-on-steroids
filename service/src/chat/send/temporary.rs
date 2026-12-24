use super::{Choice, Failure, Reply, Sender, budget::Class, iso, mutation::CONFIRMATION_TRIGGER};
use crate::chat::{graph, queries::valid_uuid, replica, replica::Source};
use reqwest::Method;
use rusqlite::params;
use serde_json::{Map, Value, json};

const ROOT: &str = "client-created-root";

fn add(
    nodes: &mut Map<String, Value>,
    item: &Value,
    id: &str,
    parent: &str,
    role: &str,
    text: &Value,
) {
    if !nodes.contains_key(parent) {
        nodes.insert(
            parent.into(),
            json!({"id":parent,"parent":ROOT,"children":[]}),
        );
        nodes[ROOT]["children"]
            .as_array_mut()
            .unwrap()
            .push(json!(parent));
    }
    nodes[parent]["children"]
        .as_array_mut()
        .unwrap()
        .push(json!(id));
    let time = item["startedAt"].as_i64().unwrap_or_default() as f64 / 1000.0;
    nodes.insert(
        id.into(),
        json!({"id":id,"parent":parent,"children":[],"message":{"id":id,"author":{"role":role},
            "recipient":"all","create_time":time,"metadata":{},
            "content":{"content_type":"text","parts":[text]}}}),
    );
}

impl Sender {
    fn temporaries(&self, account: &str, chat: &str) -> rusqlite::Result<Vec<String>> {
        self.app
            .store
            .database()
            .prepare(
                "SELECT operation FROM chat_operations WHERE account=? AND released=0
                AND json_extract(receipt,'$.temporary')=1 AND json_extract(receipt,'$.chat')=?
                AND NOT EXISTS(SELECT 1 FROM worker_turns w WHERE w.operation=chat_operations.operation)
                ORDER BY rowid",
            )?
            .query_map([account, chat], |r| r.get(0))?
            .collect()
    }

    pub(super) fn choice(&self, account: &str, chat: &str) -> Result<Option<Choice>, Failure> {
        let ids = self.temporaries(account, chat)?;
        let live = self.live.lock();
        Ok(ids.iter().rev().find_map(|id| live.get(id)?.choice))
    }

    pub(super) fn temporary(
        &self,
        account: &str,
        chat: &str,
        find: Option<&str>,
    ) -> Result<Option<Value>, Failure> {
        let ids = self.temporaries(account, chat)?;
        if ids.is_empty() {
            return Ok(None);
        }
        let mut nodes = Map::new();
        nodes.insert(ROOT.into(), json!({"id":ROOT,"parent":null,"children":[]}));
        let mut current = ROOT.to_owned();
        let mut read_at = None;
        for id in ids {
            if !self.live.lock().contains_key(&id) {
                return Err(Failure::Missing);
            }
            let item = self.status(account, &id, None)?;
            let parent = item["parent"].as_str().unwrap_or(ROOT);
            let message = item["message"].as_str().ok_or(Failure::Database)?;
            let next = item["mode"] == "next";
            if next {
                add(&mut nodes, &item, message, parent, "user", &item["sent"]);
                current = message.into();
            }
            let outcome = &item["outcome"];
            if let Some(reply) = outcome["reply"].as_str() {
                let parent = if next { message } else { parent };
                add(
                    &mut nodes,
                    &item,
                    reply,
                    parent,
                    "assistant",
                    &outcome["canonical"],
                );
                current = reply.into();
            }
            read_at = item["updatedAt"].as_i64().and_then(iso);
        }
        let raw = json!({"conversation_id":chat,"title":"","current_node":current,"mapping":nodes});
        let mut body = graph::project(&raw, chat, find)?;
        body["temporary"] = json!(true);
        body["state"] = json!("verified");
        body["readAt"] = json!(read_at);
        body["stateAt"] = json!(read_at);
        body["serverRunning"] = json!(false);
        Ok(Some(body))
    }

    pub(super) fn leave(
        &self,
        account: &str,
        chat: Option<&str>,
        operation: Option<&str>,
    ) -> Reply {
        if chat.or(operation).is_none()
            || [chat, operation]
                .into_iter()
                .flatten()
                .any(|id| !valid_uuid(id))
        {
            return Err(Failure::Invalid);
        }
        let named = chat.map(str::to_owned).or_else(|| {
            let status = self.status(account, operation?, None).ok()?;
            Some(status["chat"].as_str()?.to_owned())
        });
        let left = self
            .app
            .store
            .database()
            .prepare(
                "UPDATE chat_operations SET released=1,active=0,receipt=CASE active WHEN 1 THEN
                json_set(receipt,'$.state','unavailable','$.reason','The owner left the temporary chat')
                ELSE receipt END WHERE account=?1 AND released=0
                AND json_extract(receipt,'$.temporary')=1
                AND (operation=?2 OR json_extract(receipt,'$.chat')=?3)
                AND NOT EXISTS(SELECT 1 FROM worker_turns w WHERE w.operation=chat_operations.operation)
                RETURNING operation",
            )?
            .query_map(params![account, operation, named], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        if left.is_empty() {
            return Ok(json!({"left":false}));
        }
        {
            let mut live = self.live.lock();
            for id in &left {
                if let Some(item) = live.remove(id) {
                    item.left.cancel();
                }
            }
        }
        replica::writer(account)?.execute(
            "delete from draft where chat=?",
            [named.as_deref().unwrap_or("new")],
        )?;
        self.changed.send_modify(|n| *n += 1);
        Ok(json!({"left":true}))
    }

    pub(super) async fn keep(&self, account: &str, chat: &str, operation: String) -> Reply {
        let body = self
            .temporary(account, chat, None)?
            .ok_or(Failure::Missing)?;
        let answer = |state: &str, reason: Option<String>, saved: Option<&str>| {
            Ok(json!({"operation":operation,"state":state,"reason":reason,"chat":saved}))
        };
        let leaf = &body["currentId"];
        let request = (
            Method::POST,
            format!("conversation/{chat}/save"),
            Some(json!({"selected_leaf_id":leaf})),
        );
        let trigger = "owner action: save";
        let reply = self
            .management_request(account, None, &operation, trigger, Class::Mutation, request)
            .await;
        let saved = match &reply {
            Ok((200, body)) => body["conversation_id"].as_str().filter(|id| valid_uuid(id)),
            Ok((status, _)) => {
                return answer("refused", Some(format!("ChatGPT answered {status}")), None);
            }
            Err(reason) => return answer("refused", Some(reason.clone()), None),
        };
        let Some(saved) = saved else {
            let reason = "Save answered 200 without a conversation id.";
            return answer("refused", Some(reason.into()), None);
        };
        let source = Source::Operation(&operation);
        let path = format!("conversation/{saved}");
        let read = self
            .fetch_history(account, source, CONFIRMATION_TRIGGER, &path, Class::Detail)
            .await
            .and_then(|raw| {
                let mut db = replica::writer(account)
                    .map_err(|_| anyhow::anyhow!("Cannot open the account database"))?;
                replica::store(&mut db, saved, raw, source)
            });
        self.announce(account, saved, &read);
        if let Err(error) = read {
            return answer("accepted", Some(error.to_string()), Some(saved));
        }
        self.leave(account, Some(chat), None)?;
        answer("confirmed", None, Some(saved))
    }
}
