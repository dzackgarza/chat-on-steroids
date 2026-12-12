use super::{Failure, Failure::Conflict, Reply, attachment_id, dil};
use regex::Regex;
use serde_json::{Map, Value, json};
use std::{collections::HashSet, mem, sync::LazyLock};
use unicode_normalization::{UnicodeNormalization, char::is_combining_mark};

fn words(text: &str) -> Vec<String> {
    static WORD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[\p{L}\p{N}]+").unwrap());
    let plain: String = text.nfd().filter(|c| !is_combining_mark(*c)).collect();
    WORD.find_iter(&plain.to_lowercase())
        .map(|word| word.as_str().to_owned())
        .collect()
}

fn first_message_with(
    messages: &Map<String, Value>,
    current: Option<&str>,
    phrase: &str,
) -> Option<String> {
    let wanted = words(phrase);
    if wanted.is_empty() {
        return None;
    }
    let mut branch = Vec::new();
    let mut next = current;
    while let Some(id) = next {
        let message = messages.get(id)?;
        branch.push(message);
        next = message["parentId"].as_str();
    }
    branch
        .into_iter()
        .rev()
        .chain(messages.values())
        .find(|message| {
            words(message["text"].as_str().unwrap_or_default())
                .windows(wanted.len())
                .any(|window| window == wanted)
        })?["id"]
        .as_str()
        .map(str::to_owned)
}

fn items(value: &Value) -> Result<&[Value], Failure> {
    match value {
        Value::Null => Ok(&[]),
        Value::Array(list) => Ok(list),
        _ => Err(Conflict),
    }
}

fn string(value: &Value) -> Result<Option<&str>, Failure> {
    match value {
        Value::Null => Ok(None),
        Value::String(text) => Ok(Some(text)),
        _ => Err(Conflict),
    }
}

fn content_text(content: &Value) -> Result<String, Failure> {
    if let Some(text) = string(&content["text"])? {
        return Ok(text.to_owned());
    }
    if let Some(parts) = content["parts"].as_array()
        && let Some(lines) = parts.iter().map(Value::as_str).collect::<Option<Vec<_>>>()
    {
        return Ok(lines.join("\n"));
    }
    Ok(serde_json::to_string_pretty(content)?)
}

fn step(message: &Value, steps: &mut Vec<Value>) -> Result<(), Failure> {
    let id = &message["id"];
    let content = &message["content"];
    let kind = string(&content["content_type"])?.unwrap_or("none");
    let role = string(&message["author"]["role"])?;
    let recipient = string(&message["recipient"])?;
    let next = match (role, kind) {
        (Some("assistant"), "thoughts" | "reasoning_recap") => {
            let recap = kind == "reasoning_recap";
            let text = if recap {
                content["content"].as_str().unwrap_or_default().to_owned()
            } else {
                let mut paragraphs = Vec::new();
                for thought in items(&content["thoughts"])? {
                    let mut parts = Vec::new();
                    if let Some(title) = string(&thought["summary"])?.filter(|s| !s.is_empty()) {
                        parts.push(format!("**{title}**"));
                    }
                    if let Some(body) = string(&thought["content"])?.filter(|s| !s.is_empty()) {
                        parts.push(body.to_owned());
                    }
                    paragraphs.push(parts.join("\n\n"));
                }
                paragraphs.join("\n\n")
            };
            let seconds = if recap {
                &message["metadata"]["finished_duration_sec"]
            } else {
                &Value::Null
            };
            if !seconds.is_null() && !seconds.is_number() {
                return Err(Conflict);
            }
            if let Some(previous) = steps.last_mut().filter(|s| s["kind"] == "reasoning") {
                if recap {
                    previous["seconds"] = seconds.clone();
                } else if let Value::String(body) = &mut previous["text"] {
                    if !body.is_empty() && !text.is_empty() {
                        body.push_str("\n\n");
                    }
                    body.push_str(&text);
                }
                return Ok(());
            }
            json!({"kind":"reasoning", "id":id, "text":text, "seconds":seconds})
        }
        (Some("assistant"), _) if recipient.is_some_and(|s| !s.is_empty() && s != "all") => {
            json!({"kind":"call", "id":id, "name":recipient, "arguments":content_text(content)?})
        }
        (Some("tool"), _) => {
            let call = steps
                .last()
                .filter(|s| s["kind"] == "call")
                .map(|s| &s["id"]);
            json!({"kind":"result", "id":id, "call":call, "name":string(&message["author"]["name"])?,
                "text":content_text(content)?, "error":kind == "system_error"})
        }
        (
            _,
            "text" | "multimodal_text" | "code" | "system_error" | "thoughts" | "reasoning_recap"
            | "execution_output",
        ) => return Ok(()),
        _ if role == Some("user") || role == Some("assistant") && recipient == Some("all") => {
            json!({"kind":"unknown","id":id,"contentType":kind,"text":serde_json::to_string_pretty(content)?})
        }
        _ => return Ok(()),
    };
    steps.push(next);
    Ok(())
}

pub(super) fn hidden(message: &Value) -> Result<bool, Failure> {
    let meta = &message["metadata"];
    let content = &message["content"];
    let kind = string(&content["content_type"])?;
    Ok(content.is_null()
        || matches!(
            kind,
            Some("model_editable_context" | "user_editable_context")
        )
        || string(&message["channel"])? == Some("analysis")
        || [
            "is_visually_hidden_from_conversation",
            "is_visually_hidden",
            "is_user_system_message",
        ]
        .iter()
        .any(|field| !matches!(meta[*field], Value::Null | Value::Bool(false))))
}

pub(super) fn visible(
    id: &str,
    node_id: &str,
    message: &Value,
    steps: &mut Vec<Value>,
) -> Result<Option<Value>, Failure> {
    static MARKER: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"\u{e200}[^\u{e201}]*\u{e201}").unwrap());
    let meta = &message["metadata"];
    let content = &message["content"];
    let kind = string(&content["content_type"])?;
    if hidden(message)? {
        return Ok(None);
    }
    let role = string(&message["author"]["role"])?;
    let assistant = role == Some("assistant") && message["recipient"] == "all";
    let mut text = if (assistant || role == Some("user"))
        && matches!(
            kind,
            Some("text" | "multimodal_text" | "code" | "system_error")
        ) {
        if content["parts"].is_null() {
            string(&content["text"])?.unwrap_or_default().to_owned()
        } else {
            items(&content["parts"])?
                .iter()
                .map(|part| part.as_str().unwrap_or("[Attachment]"))
                .collect::<Vec<_>>()
                .join("\n")
        }
    } else {
        String::new()
    };
    if !text.is_empty() && !meta["model_dil_v2"].is_null() {
        text = dil::render(&meta["model_dil_v2"], &text)?;
    }
    if text.is_empty() {
        step(message, steps)?;
        return Ok(None);
    }
    let mut attachments = Vec::new();
    for (index, file) in items(&meta["attachments"])?.iter().enumerate() {
        let mut entry = json!({"name":string(&file["name"])?.unwrap_or_default(), "mimeType":string(&file["mime_type"])?});
        if let Some(key) = attachment_id(id, node_id, index, file) {
            entry["id"] = Value::String(key);
        }
        attachments.push(entry);
    }
    let mut sources = Vec::new();
    let mut urls = HashSet::new();
    for reference in items(&meta["content_references"])? {
        if let Some(matched) = string(&reference["matched_text"])?.filter(|s| !s.trim().is_empty())
        {
            text = text.replace(matched, string(&reference["alt"])?.unwrap_or_default());
        }
        if assistant {
            for source in items(&reference["items"])?
                .iter()
                .chain(items(&reference["sources"])?)
            {
                if let Some(url) = string(&source["url"])?.filter(|s| !s.is_empty())
                    && urls.insert(url)
                {
                    let title = string(&source["title"])?
                        .filter(|s| !s.is_empty())
                        .unwrap_or(url);
                    sources.push(
                        json!({"title":title, "url":url, "snippet":string(&source["snippet"])?}),
                    );
                }
            }
        }
    }
    let model = if assistant {
        string(&meta["model_slug"])?
    } else {
        None
    };
    let finish = if assistant {
        string(&meta["finish_details"]["type"])?
    } else {
        None
    };
    Ok(Some(
        json!({"id":node_id, "role":role, "text":MARKER.replace_all(&text, ""),
        "model":model, "attachments":attachments, "sources":sources, "finish":finish}),
    ))
}

#[derive(Clone, Default)]
struct Branch {
    parent: Option<String>,
    steps: Vec<Value>,
    gap: bool,
}

impl Branch {
    fn show(
        &mut self,
        messages: &mut Map<String, Value>,
        mut message: Value,
    ) -> Result<(), Failure> {
        let id = message["id"].as_str().ok_or(Conflict)?.to_owned();
        message["parentId"] = json!(self.parent);
        message["steps"] = Value::Array(mem::take(&mut self.steps));
        message["afterGap"] = Value::Bool(mem::take(&mut self.gap));
        if let Some(previous) = messages.get(&id) {
            if previous != &message {
                return Err(Conflict);
            }
        } else {
            messages.insert(id.clone(), message);
        }
        self.parent = Some(id);
        Ok(())
    }

    fn reply(&mut self, messages: &mut Map<String, Value>, id: &str) -> Result<(), Failure> {
        self.show(
            messages,
            json!({"id":id, "role":"assistant", "text":"", "model":null,
            "attachments":[], "sources":[], "finish":null}),
        )
    }
}

pub fn project(raw: &Value, id: &str, find: Option<&str>) -> Reply {
    let nodes = raw["mapping"].as_object().ok_or(Conflict)?;
    let current = string(&raw["current_node"])?;
    if raw["conversation_id"] != id
        || !matches!(raw["is_temporary_chat"], Value::Null | Value::Bool(false))
        || !matches!(raw["is_read_only"], Value::Null | Value::Bool(_))
        || current.is_some_and(|key| !nodes.contains_key(key))
    {
        return Err(Conflict);
    }
    let mut pending = Vec::new();
    for (key, node) in nodes {
        if key.is_empty() || node.get("id").is_some_and(|v| v != key) {
            return Err(Conflict);
        }
        let parent = string(&node["parent"])?;
        if parent.is_none_or(|p| !nodes.contains_key(p)) {
            pending.push((
                key.as_str(),
                Branch {
                    gap: parent.is_some(),
                    ..Branch::default()
                },
            ));
        }
    }
    let mut seen = HashSet::new();
    let mut message_ids = HashSet::new();
    let mut messages = Map::new();
    let mut current_id = None;
    while let Some((key, mut branch)) = pending.pop() {
        if !seen.insert(key) {
            return Err(Conflict);
        }
        let node = &nodes[key];
        let children = node["children"].as_array().ok_or(Conflict)?;
        let message = &node["message"];
        if !message.is_null() {
            let message_id = message["id"].as_str().ok_or(Conflict)?;
            if message_id.is_empty() || !message_ids.insert(message_id) {
                return Err(Conflict);
            }
            if let Some(shown) = visible(id, key, message, &mut branch.steps)? {
                if shown["role"] == "user"
                    && let Some(last) = branch.steps.last()
                {
                    let reply = last["id"].as_str().ok_or(Conflict)?.to_owned();
                    branch.reply(&mut messages, &reply)?;
                }
                branch.show(&mut messages, shown)?;
            }
        }
        if children.is_empty() && !branch.steps.is_empty() {
            branch.reply(&mut messages, key)?;
        }
        if current == Some(key) {
            current_id = branch.parent.clone();
        }
        for (index, child) in children.iter().enumerate().rev() {
            let child = child.as_str().ok_or(Conflict)?;
            if nodes.get(child).is_none_or(|node| node["parent"] != key) {
                return Err(Conflict);
            }
            if index == 0 {
                pending.push((child, branch));
                break;
            }
            pending.push((child, branch.clone()));
        }
    }
    if seen.len() != nodes.len() {
        return Err(Conflict);
    }
    let found =
        find.and_then(|phrase| first_message_with(&messages, current_id.as_deref(), phrase));
    let mut result = json!({"id":id, "title":string(&raw["title"])?, "readOnly":raw["is_read_only"] == true,
        "temporary":false, "currentId":current_id, "found":found});
    result["messages"] = Value::Array(messages.into_iter().map(|(_, m)| m).collect());
    Ok(result)
}
