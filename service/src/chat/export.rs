use super::{Failure, graph, replica};
use axum::{
    http::{StatusCode, header},
    response::{IntoResponse, Response},
};
use chrono::{DateTime, SecondsFormat};
use cos_service::citations::linked_text;
use percent_encoding::{AsciiSet, NON_ALPHANUMERIC, utf8_percent_encode};
use regex::Regex;
use serde_json::Value;
use std::sync::LazyLock;

const GAP: &str = "Messages before this point are not in the local copy. Refresh reads the whole chat from ChatGPT.";
const NAME: &AsciiSet = &NON_ALPHANUMERIC
    .remove(b'-')
    .remove(b'_')
    .remove(b'.')
    .remove(b'!')
    .remove(b'~')
    .remove(b'*')
    .remove(b'\'')
    .remove(b'(')
    .remove(b')');

fn time(seconds: &Value) -> Result<String, Failure> {
    let seconds = seconds.as_f64().ok_or(Failure::Conflict)?;
    let shown = DateTime::from_timestamp_millis((seconds * 1000.0) as i64)
        .ok_or(Failure::Conflict)?
        .to_rfc3339_opts(SecondsFormat::Millis, true);
    Ok(match shown.strip_suffix(".000Z") {
        Some(whole) => format!("{whole}+00:00"),
        None => shown,
    })
}

fn words(message: &Value) -> String {
    static CLOSE: LazyLock<Regex> = LazyLock::new(|| Regex::new("</[A-Za-z][^>]*>").unwrap());
    static OPEN: LazyLock<Regex> = LazyLock::new(|| Regex::new("<[A-Za-z][^>]*>").unwrap());
    let linked = linked_text(message);
    let parts = CLOSE.replace_all(&linked, "\0");
    OPEN.replace_all(&parts, "")
        .split('\0')
        .map(|part| part.trim_matches('\n'))
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join("\n")
}

fn markdown(raw: &Value, id: &str) -> Result<String, Failure> {
    let body = graph::project(raw, id, None)?;
    let mut lines = vec![
        format!("# {}", raw["title"].as_str().unwrap_or_default()),
        String::new(),
        format!("- id: {id}"),
        format!("- created: {}", time(&raw["create_time"])?),
        format!("- updated: {}", time(&raw["update_time"])?),
        String::new(),
    ];
    for message in graph::branch(&body) {
        let gap = message["afterGap"] == true;
        if gap {
            lines.extend([GAP.to_owned(), String::new()]);
        }
        let text = std::iter::once(words(message))
            .chain(
                message["attachments"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|file| file["name"].as_str().map(str::to_owned)),
            )
            .filter(|part| !part.trim().is_empty())
            .collect::<Vec<_>>()
            .join("\n");
        if text.is_empty() && !gap {
            continue;
        }
        let role = message["role"].as_str().unwrap_or_default();
        lines.extend([format!("## {role}"), String::new(), text, String::new()]);
    }
    Ok(format!("{}\n", lines.join("\n").trim_end()))
}

pub(super) fn read(account: &str, id: &str) -> Result<Response, Failure> {
    static RESERVED: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"[\\/:*?"<>|]"#).unwrap());
    let (raw, _) = replica::stored(account, id)?.ok_or_else(|| {
        Failure::Refused(
            StatusCode::NOT_FOUND,
            "The replica has no stored chat with this id.".to_owned(),
        )
    })?;
    let title = match raw["title"].as_str().filter(|title| !title.is_empty()) {
        Some(title) => RESERVED.replace_all(title, "-").into_owned(),
        None => format!("chat-{id}"),
    };
    let name = format!("{title}.md");
    let disposition = format!(
        "attachment; filename*=UTF-8''{}",
        utf8_percent_encode(&name, NAME)
    );
    Ok((
        [
            (header::CONTENT_TYPE, "text/markdown; charset=utf-8"),
            (header::CONTENT_DISPOSITION, disposition.as_str()),
            (header::CACHE_CONTROL, "no-store"),
        ],
        markdown(&raw, id)?,
    )
        .into_response())
}
