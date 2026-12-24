use super::{citations, graph};
use anyhow::{Context, Result, bail, ensure};
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashSet},
    sync::LazyLock,
    time::SystemTime,
};

#[derive(Clone, Copy, Default, Serialize, Deserialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Mode {
    #[default]
    Next,
    Retry,
    Regenerate,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Stream {
    pub mode: Mode,
    pub stored_later: bool,
    pub copied: bool,
    pub chat: Option<String>,
    pub parent: Option<String>,
    pub response_id: Option<String>,
    pub resume_token: Option<String>,
    pub complete: bool,
    pub offset: usize,
    pub stopped: bool,
    pub error: Option<Value>,
    message: String,
    input_confirmed: bool,
    channel: Option<u64>,
    path: String,
    operation: String,
    messages: BTreeMap<u64, Value>,
    stored: Vec<Value>,
    chain: Vec<String>,
    conflicts: Vec<Value>,
    unrecognized: Vec<Value>,
    observed: u64,
    pub title: Option<String>,
    pub title_revision: Option<i64>,
    #[serde(skip)]
    recorded: BTreeMap<String, (bool, Value)>,
}

pub struct Message {
    pub id: String,
    pub user: bool,
    pub revision: usize,
    pub complete: bool,
    pub created_us: u64,
    pub request: Option<String>,
    pub turn: Option<String>,
    pub content: Value,
}

fn spoken(message: &Value) -> bool {
    !hidden(message)
        && match message["author"]["role"].as_str() {
            Some("user") => true,
            Some("assistant") => {
                message["recipient"] == "all"
                    && !matches!(
                        message["content"]["content_type"].as_str(),
                        Some("thoughts" | "reasoning_recap")
                    )
            }
            _ => false,
        }
}

fn hidden(message: &Value) -> bool {
    !matches!(graph::hidden(message), Ok(false))
}

fn candidate(message: &Value) -> bool {
    message["author"]["role"] == "assistant"
        && message["recipient"] == "all"
        && !hidden(message)
        && matches!(message["channel"].as_str(), None | Some("final"))
        && !matches!(
            message["content"]["content_type"].as_str(),
            Some("thoughts" | "reasoning_recap")
        )
}

fn partial(message: &Value) -> bool {
    message["status"] == "finished_partial_completion"
        || matches!(
            message["metadata"]["finish_details"]["type"].as_str(),
            Some("interrupted" | "max_tokens" | "skipped")
        )
}

fn finished(message: &Value) -> bool {
    candidate(message)
        && (partial(message)
            || message["status"] == "finished_successfully" && message["end_turn"] == true)
}

pub fn too_large(code: &str) -> bool {
    matches!(
        code,
        "conversation_too_large" | "conversation_length_exceeds_limit"
    )
}

fn system_error(message: &Value) -> Option<Value> {
    let content = &message["content"];
    (content["content_type"] == "system_error" && message["author"]["role"] != "tool" && !hidden(message)).then(|| {
        json!({"code":"system_error","name":content["name"],"detail":content["text"],"contextFull":false})
    })
}

fn text(message: &Value) -> String {
    let content = &message["content"];
    if let Some(parts) = content["parts"].as_array() {
        return parts
            .iter()
            .filter_map(Value::as_str)
            .collect::<Vec<_>>()
            .join("\n");
    }
    content["text"].as_str().unwrap_or_default().to_owned()
}

fn apply(message: &mut Value, path: &str, operation: &str, value: &Value) -> Result<()> {
    let path = path
        .strip_prefix("/message/")
        .context("Unrecognized delta path")?;
    let name = path.split('/').next().unwrap();
    if !matches!(
        name,
        "content" | "status" | "end_turn" | "metadata" | "channel" | "recipient"
    ) {
        return Ok(());
    }
    if name == "metadata" && value.is_null() && operation != "remove" {
        return Ok(());
    }
    let (prefix, key) = match path.rsplit_once('/') {
        Some((dir, name)) => (format!("/{dir}"), name),
        None => (String::new(), path),
    };
    let Some(parent) = message.pointer_mut(&prefix) else {
        ensure!(
            name == "metadata" && value.is_null(),
            "Missing delta parent"
        );
        return Ok(());
    };
    if operation == "remove" {
        if let Some(map) = parent.as_object_mut() {
            map.remove(key);
        } else {
            let list = parent.as_array_mut().context("Invalid removal target")?;
            let index = key.parse::<usize>()?;
            ensure!(index < list.len(), "Invalid removal index");
            list.remove(index);
        }
        return Ok(());
    }
    let slot = if let Some(list) = parent.as_array_mut() {
        let index = key.parse::<usize>()?;
        if operation == "add" && index == list.len() {
            list.push(value.clone());
            return Ok(());
        }
        list.get_mut(index).context("Invalid delta index")?
    } else {
        parent
            .as_object_mut()
            .context("Invalid delta target")?
            .entry(key)
            .or_insert(Value::Null)
    };
    match (operation, slot, value) {
        ("add" | "replace", target, next) | ("append", target @ Value::Null, next) => {
            *target = next.clone()
        }
        ("append", Value::String(s), Value::String(t)) => s.push_str(t),
        ("append", Value::Array(list), Value::Array(items)) => list.extend(items.iter().cloned()),
        ("append", Value::Object(map), Value::Object(fields)) => map.extend(fields.clone()),
        ("truncate", Value::Array(list), n) => {
            list.truncate(n.as_u64().context("Invalid truncation")? as usize)
        }
        ("truncate", Value::String(s), n) => {
            let count = n.as_u64().context("Invalid truncation")? as usize;
            if let Some((index, _)) = s.char_indices().nth(count) {
                s.truncate(index);
            }
        }
        _ => bail!("Unrecognized delta operation"),
    }
    Ok(())
}

pub struct Turn {
    pub state: &'static str,
    pub message: String,
    pub answer: bool,
}

pub fn turn(body: &Value) -> Result<Turn> {
    let nodes = body["mapping"]
        .as_object()
        .context("Missing conversation mapping")?;
    let mut key = body["current_node"]
        .as_str()
        .context("Missing current node")?;
    let mut seen = HashSet::new();
    let message = loop {
        ensure!(seen.insert(key), "Cycle in conversation");
        let node = nodes.get(key).context("Missing branch node")?;
        let message = &node["message"];
        if !message.is_null() && !hidden(message) {
            break message;
        }
        key = node["parent"].as_str().context("No visible message")?;
    };
    let state = if system_error(message).is_some() {
        "failed"
    } else if message["metadata"]["finish_details"]["type"] == "interrupted" {
        "interrupted"
    } else if finished(message) {
        "finished"
    } else if message["author"]["role"] == "user" && body["async_status"] == 4 {
        "unanswered"
    } else {
        "unfinished"
    };
    Ok(Turn {
        state,
        answer: message["author"]["role"] == "assistant",
        message: message["id"]
            .as_str()
            .context("Missing message identity")?
            .to_owned(),
    })
}

impl Stream {
    pub fn new(message: &str, chat: Option<&str>) -> Self {
        Self {
            message: message.to_owned(),
            chat: chat.map(str::to_owned),
            ..Self::default()
        }
    }

    pub fn push(&mut self, payload: &str) -> Result<bool> {
        self.offset += 1;
        if payload == "[DONE]" || payload == r#""v1""# {
            return Ok(false);
        }
        self.observed = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)?
            .as_millis() as u64;
        let event: Value = serde_json::from_str(payload)?;
        if let Some(chat) = event["conversation_id"].as_str() {
            if self.chat.as_deref().is_some_and(|id| id != chat) {
                self.conflicts
                    .push(json!({"source":"stream","chat":chat,"at":self.observed}));
                bail!("Conflicting stream conversation");
            }
            ensure!(!chat.is_empty(), "Empty conversation identity");
            self.chat = Some(chat.to_owned());
        }
        if let Some(code) = event["error_code"].as_str() {
            self.error = Some(
                json!({"code":code, "detail":event.get("detail").or_else(||event.get("error")),
                "type":event["type"],"contextFull":too_large(code) && event["conversation_id"].is_string()}),
            );
            return Ok(true);
        }
        if let Some(kind) = event["type"].as_str() {
            match kind {
                "message_stream_complete" => self.complete = true,
                "input_message" => {
                    let input = &event["input_message"];
                    let parent = &input["metadata"]["parent_id"];
                    if self.mode != Mode::Next
                        || input["id"] != self.message
                        || input["author"]["role"] != "user"
                        || hidden(input)
                        || self.parent.is_none()
                        || !self.stored_later && self.parent.as_deref() != parent.as_str()
                    {
                        self.conflicts
                            .push(json!({"source":"input_message","message":input["id"],
                            "parent":parent,"at":self.observed}));
                        bail!("Conflicting conversation input");
                    }
                    self.input_confirmed = true;
                }
                "resume_conversation_token" => {
                    self.resume_token = event["token"].as_str().map(str::to_owned);
                    return Ok(false);
                }
                "title_generation"
                | "message_marker"
                | "server_ste_metadata"
                | "conversation_detail_metadata"
                | "streaming_parent_patch"
                | "url_moderation" => {}
                _ => {
                    self.unrecognized.push(json!({"source":"stream","type":kind,
                        "fields":event.as_object().map(|item|item.keys().collect::<Vec<_>>()),
                        "code":event.get("code").or_else(||event["detail"].get("code")),"at":self.observed}));
                    ensure!(
                        kind != "error"
                            && event.get("v").is_none()
                            && event.get("message").is_none()
                            && event.get("error").is_none(),
                        "Unrecognized stream event"
                    );
                }
            }
            return Ok(true);
        }
        self.channel = event["c"].as_u64().or(self.channel);
        let channel = self.channel.context("Delta without a channel")?;
        let value = &event["v"];
        if let Some(message) = value.get("message") {
            let id = message["id"]
                .as_str()
                .filter(|id| !id.is_empty())
                .context("Missing message identity")?;
            if self.copied && id != self.message {
                return Ok(true);
            }
            self.copied = false;
            let parent = message["metadata"]["parent_id"].as_str();
            let matches_input = match self.mode {
                Mode::Next => {
                    id == self.message
                        && self
                            .parent
                            .as_deref()
                            .zip(parent)
                            .is_none_or(|(a, b)| self.stored_later || a == b)
                }
                Mode::Retry | Mode::Regenerate => self.parent.as_deref() == Some(id),
            };
            if message["author"]["role"] == "user" && !hidden(message) && !matches_input {
                self.conflicts.push(
                    json!({"source":"stream","message":id,"parent":parent,"at":self.observed}),
                );
                bail!("Conflicting outgoing message");
            }
            if self.mode == Mode::Regenerate && candidate(message) && id == self.message {
                self.conflicts
                    .push(json!({"source":"stream","message":id,"at":self.observed}));
                bail!("The stream returned the replaced message");
            }
            ensure!(
                !self.messages.contains_key(&channel),
                "Repeated message channel"
            );
            self.messages.insert(channel, message.clone());
            if let Some(error) = system_error(message) {
                self.error = Some(error);
            }
            self.path.clear();
            "add".clone_into(&mut self.operation);
            return Ok(true);
        }
        let message = self
            .messages
            .get_mut(&channel)
            .context("Missing stream message")?;
        if event.get("p").is_some() || event.get("o").is_some() {
            if let Some(path) = event["p"].as_str() {
                path.clone_into(&mut self.path);
            }
            event["o"]
                .as_str()
                .with_context(|| {
                    let kind = match value {
                        Value::Array(_) => "an array",
                        Value::Object(_) => "an object",
                        Value::String(_) => "a string",
                        _ => "another value",
                    };
                    format!("Missing delta operation for {kind} at {}", self.path)
                })?
                .clone_into(&mut self.operation);
        }
        if self.operation != "patch" {
            apply(message, &self.path, &self.operation, value)?;
            return Ok(true);
        }
        for step in value.as_array().context("Invalid patch")? {
            let path = step["p"].as_str().context("Patch step without a path")?;
            let operation = step["o"]
                .as_str()
                .context("Patch step without an operation")?;
            apply(message, path, operation, &step["v"])?;
        }
        Ok(true)
    }

    pub fn reconcile(&mut self, body: &Value) -> Result<()> {
        self.observed = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)?
            .as_millis() as u64;
        let branch = self.branch(body);
        if let Err(reason) = &branch {
            self.conflicts
                .push(json!({"source":"stored","chat":body["conversation_id"],
                "current":body["current_node"], "at":self.observed, "reason":reason.to_string()}));
        }
        self.stored = branch?;
        self.chain.clear();
        let mut key = &body["current_node"];
        while let Some(id) = key.as_str() {
            let node = &body["mapping"][id];
            if !node["message"].is_null() {
                self.chain.push(id.to_owned());
            }
            if id == self.stored[0]["id"] {
                break;
            }
            key = &node["parent"];
        }
        self.chain.reverse();
        self.title = body["title"].as_str().map(str::to_owned);
        self.title_revision = body["update_time"].as_f64().map(|at| (at * 1e6) as i64);
        if let Some(error) = self.stored.iter().find_map(system_error) {
            self.error = Some(error);
        }
        Ok(())
    }

    fn branch(&self, body: &Value) -> Result<Vec<Value>> {
        let chat = self
            .chat
            .as_deref()
            .context("Missing conversation identity")?;
        ensure!(
            body["conversation_id"] == chat && body["is_temporary_chat"] != true,
            "Conflicting stored conversation"
        );
        let nodes = body["mapping"]
            .as_object()
            .context("Missing conversation mapping")?;
        let mut key = body["current_node"]
            .as_str()
            .context("Missing current node")?;
        let mut branch = Vec::new();
        let mut seen = HashSet::new();
        loop {
            ensure!(seen.insert(key), "Cycle in conversation");
            let node = nodes.get(key).context("Missing branch node")?;
            ensure!(node["id"] == key, "Conflicting node identity");
            let message = &node["message"];
            if !message.is_null()
                && !graph::hidden(message)
                    .map_err(|_| anyhow::anyhow!("Invalid message visibility"))?
            {
                ensure!(
                    message["id"].as_str().is_some_and(|id| !id.is_empty()),
                    "Missing message identity"
                );
                branch.push(message.clone());
                if message["author"]["role"] == "user" {
                    match self.mode {
                        Mode::Next => {
                            ensure!(message["id"] == self.message, "Another user turn");
                            if let Some(parent) = self.parent.as_deref() {
                                ensure!(node["parent"] == parent, "Another parent");
                            }
                        }
                        Mode::Retry | Mode::Regenerate => {
                            ensure!(
                                self.parent.as_deref() == message["id"].as_str(),
                                "Another variant parent"
                            );
                        }
                    }
                    break;
                }
            }
            let parent = node["parent"]
                .as_str()
                .context("Outside the outgoing branch")?;
            ensure!(
                nodes
                    .get(parent)
                    .and_then(|n| n["children"].as_array())
                    .is_some_and(|ids| ids.iter().any(|id| id == key)),
                "Conflicting parent link"
            );
            key = parent;
        }
        branch.reverse();
        let streamed = self.messages.values().rev().find(|m| candidate(m));
        let expected = streamed
            .and_then(|m| m["id"].as_str())
            .or(self.response_id.as_deref());
        let stored = branch.iter().rev().find(|m| candidate(m));
        if self.mode != Mode::Next {
            let id = expected.context("Missing variant identity")?;
            ensure!(id != self.message, "Variant returned the previous message");
        }
        if let Some(id) = expected {
            ensure!(
                stored.is_some_and(|m| m["id"] == id),
                "Different final message"
            );
        }
        if let (Some(streamed), Some(stored)) = (streamed, stored) {
            for key in ["request_id", "turn_exchange_id"] {
                if let (Some(sent), Some(read)) = (
                    streamed["metadata"][key].as_str(),
                    stored["metadata"][key].as_str(),
                ) {
                    ensure!(sent == read, "Different turn identity");
                }
            }
            if finished(streamed) {
                ensure!(finished(stored), "Stored reply is unfinished");
                ensure!(text(streamed) == text(stored), "Conflicting final text");
            }
        }
        Ok(branch)
    }

    pub fn messages(&mut self) -> Vec<Message> {
        let stored = self.stored.iter().map(|m| (self.offset + 1, m));
        let streamed = self
            .messages
            .values()
            .filter(|m| self.stored.iter().all(|s| s["id"] != m["id"]))
            .map(|m| (self.offset, m));
        let mut changed = Vec::new();
        for (revision, item) in stored.chain(streamed).filter(|(_, m)| spoken(m)) {
            let Some(id) = item["id"].as_str() else {
                continue;
            };
            let complete = matches!(
                item["status"].as_str(),
                Some("finished_successfully" | "finished_partial_completion")
            );
            let meta = &item["metadata"];
            let attached: Vec<_> = item["content"]["parts"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|part| !part.is_string())
                .collect();
            let content = json!({"text":text(item),"parts":attached,"channel":item["channel"],
                "model":meta["model_slug"],"finish":meta["finish_details"]["type"]});
            let state = (complete, content);
            if self.recorded.get(id) == Some(&state) {
                continue;
            }
            self.recorded.insert(id.to_owned(), state.clone());
            changed.push(Message {
                id: id.to_owned(),
                user: item["author"]["role"] == "user",
                revision,
                complete,
                created_us: item["create_time"]
                    .as_f64()
                    .map_or(self.observed * 1000, |at| (at * 1e6) as u64),
                request: meta["request_id"].as_str().map(str::to_owned),
                turn: meta["turn_exchange_id"].as_str().map(str::to_owned),
                content: state.1,
            });
        }
        changed
    }

    pub fn outcome(&self) -> Value {
        static MARKERS: LazyLock<Regex> =
            LazyLock::new(|| Regex::new(r"^(?:\s*:codex-annotation(?:\{[^{}]*\})?\s*)+$").unwrap());
        let stored = self.stored.iter().rev().find(|m| candidate(m));
        let streamed = self.messages.values().rev().find(|m| candidate(m));
        let from_body = stored.is_some_and(finished);
        let accepted = self.input_confirmed
            || !self.stored.is_empty()
            || match self.mode {
                Mode::Next => self.messages.values().any(|m| {
                    m["id"] == self.message && m["author"]["role"] == "user" && !hidden(m)
                }),
                Mode::Retry | Mode::Regenerate => streamed.is_some() && self.parent.is_some(),
            };
        let reply = if from_body {
            stored
        } else {
            streamed.or(stored)
        };
        let message = reply.filter(|_| accepted).unwrap_or(&Value::Null);
        let meta = &message["metadata"];
        let finish = &meta["finish_details"]["type"];
        let known = matches!(
            finish.as_str(),
            None | Some("stop" | "interrupted" | "max_tokens" | "skipped")
        ) && matches!(
            message["status"].as_str(),
            None | Some("finished_successfully" | "finished_partial_completion" | "in_progress")
        );
        let final_record = known && finished(message);
        let terminal = (final_record && (self.complete || from_body) || self.stopped)
            && self.chat.is_some()
            && self.error.is_none();
        let canonical = text(message);
        let mut shown = canonical.clone();
        let mut representation = "missing final record";
        if final_record {
            let projection = graph::visible(
                self.chat.as_deref().unwrap_or_default(),
                message["id"].as_str().unwrap(),
                message,
                &|| self.stored.iter().chain(self.messages.values()).collect(),
                &mut Vec::new(),
            );
            representation = match projection {
                Ok(Some(value)) => {
                    shown = citations::linked_text(&value);
                    if MARKERS.is_match(&shown) {
                        "marker only"
                    } else if shown.trim().is_empty() {
                        "empty"
                    } else if MARKERS.is_match(&canonical) {
                        "resolved annotation"
                    } else {
                        "text"
                    }
                }
                Ok(None)
                    if matches!(
                        message["content"]["content_type"].as_str(),
                        Some("text" | "code" | "multimodal_text")
                    ) && canonical.trim().is_empty() =>
                {
                    "empty"
                }
                _ => "unsupported",
            };
        }
        let diagnostic = if self.error.is_some() {
            Some("provider error")
        } else if self.stopped {
            Some("interrupted")
        } else if !known {
            Some("unknown finish")
        } else if partial(message) {
            Some(finish.as_str().unwrap_or("finished_partial_completion"))
        } else if !matches!(representation, "text" | "resolved annotation") {
            Some(representation)
        } else if !terminal {
            Some("missing terminal evidence")
        } else {
            None
        };
        let native = if self.chain.is_empty() {
            self.messages.values().map(|item| item["id"].clone()).collect()
        } else {
            json!(self.chain)
        };
        let mut tools = Vec::new();
        let mut progress = String::new();
        for item in self.messages.values().chain(self.stored.iter()) {
            if hidden(item) {
                continue;
            }
            let name = match item["author"]["role"].as_str() {
                Some("assistant")
                    if item["recipient"] == "all" && item["channel"] == "commentary" =>
                {
                    progress = text(item);
                    continue;
                }
                Some("assistant")
                    if item["recipient"].is_string() && item["recipient"] != "all" =>
                {
                    &item["recipient"]
                }
                Some("tool") => &item["author"]["name"],
                _ => continue,
            };
            if !tools
                .iter()
                .any(|tool: &Value| tool["message"] == item["id"])
            {
                tools.push(json!({"message":item["id"],"role":item["author"]["role"],"name":name,
                    "request":item["metadata"]["request_id"],"turn":item["metadata"]["turn_exchange_id"],
                    "at":item["create_time"]}));
            }
        }
        json!({
            "accepted":accepted,"streamComplete":self.complete,"upstreamTerminal":self.complete || from_body || self.stopped,
            "terminal":terminal,"reply":reply.and_then(|m|m["id"].as_str()).or(self.response_id.as_deref()),"finalMessage":final_record.then_some(&message["id"]),
            "native":native,"canonical":canonical,"text":shown,"representation":representation,"diagnostic":diagnostic,
            "answer":terminal && diagnostic.is_none(),"progress":progress,"tools":tools,
            "request":meta["request_id"],"turn":meta["turn_exchange_id"],"model":meta["model_slug"],
            "source":if from_body || self.stopped || streamed.is_none() && stored.is_some() {"stored"} else {"stream"},
            "at":self.observed,"status":message["status"],"finish":finish,
            "partial":partial(message),"truncated":finish == "max_tokens","interrupted":self.stopped || finish == "interrupted",
            "error":self.error,"conflicts":self.conflicts,"unrecognized":self.unrecognized
        })
    }
}
