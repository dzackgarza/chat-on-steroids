use super::{
    Failure::{self, Conflict},
    attachment_id,
    graph::{content_shown, hidden, items, string},
};
use markdown::{ParseOptions, mdast::Node, to_mdast};
use percent_encoding::{AsciiSet, NON_ALPHANUMERIC, percent_decode_str, utf8_percent_encode};
use serde_json::{Value, json};
use std::collections::HashSet;

const PART: &AsciiSet = &NON_ALPHANUMERIC
    .remove(b'-')
    .remove(b'_')
    .remove(b'.')
    .remove(b'~');

pub struct File {
    pub shown: Value,
    pub request: Option<String>,
    pub(super) replied: bool,
}

fn links(node: &Node, found: &mut Vec<String>) {
    let address = match node {
        Node::Link(link) => Some(&link.url),
        Node::Image(image) => Some(&image.url),
        Node::Definition(definition) => Some(&definition.url),
        _ => None,
    };
    if let Some(path) = address.and_then(|url| url.strip_prefix("sandbox:"))
        && path.starts_with("/mnt/data/")
    {
        let path = percent_decode_str(path).decode_utf8_lossy().into_owned();
        if !found.contains(&path) {
            found.push(path);
        }
    }
    for child in node.children().into_iter().flatten() {
        links(child, found);
    }
}

fn pointed(pointer: &str) -> Option<(&str, Option<&str>)> {
    let address = pointer
        .strip_prefix("file-service://")
        .or_else(|| pointer.strip_prefix("sediment://"))?;
    match address.split('#').collect::<Vec<_>>()[..] {
        [id] => Some((id, Some("image/png"))),
        [_, id, _] => Some((id, None)),
        _ => None,
    }
}

fn download(chat: &str, id: &str) -> String {
    let id = utf8_percent_encode(id, PART);
    format!("files/download/{id}?conversation_id={chat}&inline=false")
}

pub fn generated(chat: &str, pointer: &str) -> Option<File> {
    let (id, _) = pointed(pointer).filter(|(_, mime)| mime.is_some())?;
    listed(&format!("{chat}.{id}"))
}

pub fn listed(id: &str) -> Option<File> {
    let (chat, file) = id.split_once('.')?;
    let plain = |b: u8| b.is_ascii_alphanumeric() || b"-_".contains(&b);
    (file.starts_with("file") && file.bytes().all(plain)).then(|| File {
        shown: json!({"id":id,"size":null}),
        request: Some(download(chat, file)),
        replied: false,
    })
}

pub(super) fn of(chat: &str, node: &str, message: &Value) -> Result<Vec<File>, Failure> {
    let mut files = Vec::new();
    let mut known = HashSet::new();
    let mut add = |key: Option<&str>, shown: Value, request: Option<String>, replied: bool| {
        let mut shown = shown;
        if let Some(id) = key.and_then(|key| attachment_id(chat, node, files.len(), key)) {
            shown["id"] = Value::String(id);
        }
        shown["stored"] = Value::Bool(false);
        files.push(File {
            shown,
            request,
            replied,
        });
    };
    for file in items(&message["metadata"]["attachments"])? {
        let id = string(&file["id"])?;
        known.extend(id);
        add(
            id,
            json!({"name":string(&file["name"])?.unwrap_or_default(),
                "mimeType":string(&file["mime_type"])?,"size":file["size"].as_u64()}),
            id.map(|id| download(chat, id)),
            file["display_files_from_actions_ext"] == true,
        );
    }
    let content = &message["content"];
    for part in items(&content["parts"])? {
        if part["content_type"] != "image_asset_pointer" {
            continue;
        }
        let pointer = string(&part["asset_pointer"])?.unwrap_or_default();
        let Some((id, mime)) = pointed(pointer) else {
            let shown = json!({"name":pointer,"mimeType":null,"size":null});
            add(None, shown, None, false);
            continue;
        };
        if known.insert(id) {
            let size = mime.and_then(|_| part["size_bytes"].as_u64());
            let shown = json!({"name":id,"mimeType":mime,"size":size});
            add(Some(id), shown, Some(download(chat, id)), false);
        }
    }
    if message["author"]["role"] == "assistant" {
        let text = content_shown(message)?;
        let mut paths = Vec::new();
        if text.contains("sandbox:/mnt/data/") {
            let tree = to_mdast(&text, &ParseOptions::default()).map_err(|_| Conflict)?;
            links(&tree, &mut paths);
        }
        let reply = string(&message["id"])?.ok_or(Conflict)?;
        for path in paths {
            let name = path.rsplit('/').next().unwrap_or_default();
            let request = format!(
                "conversation/{chat}/interpreter/download?message_id={}&sandbox_path={}",
                utf8_percent_encode(reply, PART),
                utf8_percent_encode(&path, PART)
            );
            let shown = json!({"name":name,"mimeType":null,"size":null});
            add(Some(&path), shown, Some(request), false);
        }
    }
    Ok(files)
}

pub fn find(raw: &Value, chat: &str, id: &str) -> Result<Option<File>, Failure> {
    for (node, entry) in raw["mapping"].as_object().ok_or(Conflict)? {
        let message = &entry["message"];
        if message.is_null() || hidden(message)? {
            continue;
        }
        let found = of(chat, node, message)?
            .into_iter()
            .find(|file| file.shown["id"] == id);
        if found.is_some() {
            return Ok(found);
        }
    }
    Ok(None)
}
