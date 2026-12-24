use super::{Failure, graph, replica, session};
use axum::{Json, extract::rejection::JsonRejection, http::StatusCode};
use regex::Regex;
use serde::Deserialize;
use serde_json::Value;
use std::{
    collections::HashMap,
    sync::{LazyLock, Mutex},
};

struct Run {
    chat: String,
    calls: Vec<usize>,
}

static RUNS: LazyLock<Mutex<HashMap<String, Run>>> = LazyLock::new(Mutex::default);

pub(super) fn open(chat: &str, body: &Value) {
    let messages = body["messages"].as_array().into_iter().flatten();
    RUNS.lock().unwrap().extend(messages.filter_map(|message| {
        let run = Run {
            chat: chat.to_owned(),
            calls: Vec::new(),
        };
        Some((message["id"].as_str()?.to_owned(), run))
    }));
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Click {
    message: String,
    handler: String,
}

pub(super) async fn click(
    input: Result<Json<Click>, JsonRejection>,
) -> Result<Json<Value>, Failure> {
    let Json(input) = input.map_err(|_| Failure::Invalid)?;
    tokio::task::spawn_blocking(move || run(&input))
        .await
        .map_err(|_| Failure::Database)?
}

fn run(input: &Click) -> Result<Json<Value>, Failure> {
    static HANDLER: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^h([1-9]\d{0,5})$").unwrap());
    let handler = HANDLER.captures(&input.handler).ok_or(Failure::Invalid)?;
    if !(1..=200).contains(&input.message.encode_utf16().count()) {
        return Err(Failure::Invalid);
    }
    let missing = || {
        Failure::Refused(
            StatusCode::CONFLICT,
            "The last run of this reply has no such handler. Reload the chat.".to_owned(),
        )
    };
    let mut runs = RUNS.lock().unwrap();
    let run = runs.get_mut(&input.message).ok_or_else(missing)?;
    let (raw, _) = replica::stored(&session()?.account_id, &run.chat)?.ok_or_else(missing)?;
    let mut calls = run.calls.clone();
    calls.push(handler[1].parse().map_err(|_| Failure::Invalid)?);
    let answer = graph::component(&raw, &input.message, &calls)?.ok_or_else(missing)?;
    run.calls = calls;
    Ok(Json(answer))
}
