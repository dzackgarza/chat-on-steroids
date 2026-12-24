use super::{Failure, Failure::Conflict, Reply, citations, dil, files};
use regex::Regex;
use serde_json::{Map, Value, json};
use std::{
    collections::{HashMap, HashSet},
    iter, mem,
    sync::LazyLock,
};
use unicode_normalization::{UnicodeNormalization, char::is_combining_mark};

fn words(text: &str) -> Vec<String> {
    static WORD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[\p{L}\p{N}]+").unwrap());
    let plain: String = text.nfd().filter(|c| !is_combining_mark(*c)).collect();
    WORD.find_iter(&plain.to_lowercase())
        .map(|word| word.as_str().to_owned())
        .collect()
}

pub fn branch(body: &Value) -> Vec<&Value> {
    let messages: HashMap<_, _> = body["messages"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|message| (&message["id"], message))
        .collect();
    let mut path: Vec<_> = iter::successors(messages.get(&body["currentId"]), |message| {
        messages.get(&message["parentId"])
    })
    .copied()
    .collect();
    path.reverse();
    path
}

fn first_message_with(body: &Value, phrase: &str) -> Option<String> {
    let wanted = words(phrase);
    if wanted.is_empty() {
        return None;
    }
    branch(body)
        .into_iter()
        .chain(body["messages"].as_array()?)
        .find(|message| {
            words(&citations::search_text(message))
                .windows(wanted.len())
                .any(|window| window == wanted)
        })?["id"]
        .as_str()
        .map(str::to_owned)
}

pub(super) fn items(value: &Value) -> Result<&[Value], Failure> {
    match value {
        Value::Null => Ok(&[]),
        Value::Array(list) => Ok(list),
        _ => Err(Conflict),
    }
}

pub(super) fn string(value: &Value) -> Result<Option<&str>, Failure> {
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

fn turn<'a>(nodes: &'a Map<String, Value>, id: &str) -> Vec<&'a Value> {
    iter::successors(nodes.get(id), |node| nodes.get(node["parent"].as_str()?))
        .map(|node| &node["message"])
        .take_while(|message| message["author"]["role"] != "user")
        .collect()
}

pub(super) fn content_shown(message: &Value) -> Result<String, Failure> {
    let content = &message["content"];
    let role = string(&message["author"]["role"])?;
    if role != Some("user") && !(role == Some("assistant") && message["recipient"] == "all")
        || !matches!(
            string(&content["content_type"])?,
            Some("text" | "multimodal_text" | "code" | "system_error")
        )
    {
        return Ok(String::new());
    }
    if content["parts"].is_null() {
        return Ok(string(&content["text"])?.unwrap_or_default().to_owned());
    }
    Ok(items(&content["parts"])?
        .iter()
        .map(|part| part.as_str().unwrap_or("[Attachment]"))
        .collect::<Vec<_>>()
        .join("\n"))
}

pub fn component(raw: &Value, id: &str, calls: &[usize]) -> Result<Option<Value>, Failure> {
    let nodes = raw["mapping"].as_object().ok_or(Conflict)?;
    let message = &raw["mapping"][id]["message"];
    let meta = &message["metadata"];
    if meta["model_dil_v2"].is_null() {
        return Ok(None);
    }
    let Some(text) = dil::render(&meta["model_dil_v2"], &content_shown(message)?, calls)? else {
        return Ok(None);
    };
    let (text, sources) = citations::reply(&text, meta, &|| turn(nodes, id))?;
    Ok(Some(json!({"text": text, "sources": sources})))
}

pub(super) fn visible<'a>(
    id: &str,
    node_id: &str,
    message: &Value,
    turn: &dyn Fn() -> Vec<&'a Value>,
    steps: &mut Vec<Value>,
) -> Result<Option<Value>, Failure> {
    static MARKER: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"\u{e200}[^\u{e201}]*\u{e201}").unwrap());
    let meta = &message["metadata"];
    if hidden(message)? {
        return Ok(None);
    }
    let role = string(&message["author"]["role"])?;
    let assistant = role == Some("assistant");
    let mut text = content_shown(message)?;
    if !text.is_empty() && !meta["model_dil_v2"].is_null() {
        text = dil::render(&meta["model_dil_v2"], &text, &[])?.ok_or(Conflict)?;
    }
    if text.is_empty() {
        step(message, steps)?;
        return Ok(None);
    }
    let attachments: Vec<_> = files::of(id, node_id, message)?
        .into_iter()
        .map(|file| file.shown)
        .collect();
    let (text, sources) = if assistant {
        citations::reply(&text, meta, turn)?
    } else {
        for reference in items(&meta["content_references"])? {
            if let Some(matched) =
                string(&reference["matched_text"])?.filter(|s| !s.trim().is_empty())
            {
                text = text.replace(matched, string(&reference["alt"])?.unwrap_or_default());
            }
        }
        (MARKER.replace_all(&text, "").into_owned(), json!([]))
    };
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
    Ok(Some(json!({"id":node_id, "role":role, "text":text,
        "model":model, "attachments":attachments, "sources":sources, "finish":finish})))
}

#[derive(Clone, Default)]
struct Branch {
    parent: Option<String>,
    steps: Vec<Value>,
    files: Vec<Value>,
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
        if message["role"] == "assistant"
            && let Some(attachments) = message["attachments"].as_array_mut()
        {
            attachments.splice(0..0, mem::take(&mut self.files));
        }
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
            let steps = branch.steps.len();
            let shown = visible(id, key, message, &|| turn(nodes, key), &mut branch.steps)?;
            let steps = steps.min(branch.steps.len());
            if let Some(result) = branch.steps[steps..]
                .iter_mut()
                .find(|step| step["kind"] == "result")
            {
                let (replied, own): (Vec<_>, Vec<_>) = files::of(id, key, message)?
                    .into_iter()
                    .partition(|file| file.replied);
                let shown = |files: Vec<files::File>| files.into_iter().map(|file| file.shown);
                branch.files.extend(shown(replied));
                if !own.is_empty() {
                    result["attachments"] = shown(own).collect();
                }
            }
            if let Some(shown) = shown {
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
    let mut result = json!({"id":id, "title":string(&raw["title"])?, "readOnly":raw["is_read_only"] == true,
        "temporary":false, "currentId":current_id, "found":null});
    result["messages"] = Value::Array(messages.into_iter().map(|(_, m)| m).collect());
    result["found"] = json!(find.and_then(|phrase| first_message_with(&result, phrase)));
    Ok(result)
}
