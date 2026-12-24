use super::{Failure, component, graph, meta, queries, replica};
use axum::{
    Json,
    body::Body,
    http::{StatusCode, header},
    response::{IntoResponse, Response},
};
use cos_service::files;
#[cfg(unix)]
use nix::{
    errno::Errno,
    fcntl::{OFlag, open, openat},
    sys::stat::Mode,
};
use rusqlite::{OptionalExtension, Transaction};
use serde_json::{Value, json};
use std::{fs::File, path::Path};
use tokio_util::io::ReaderStream;

#[derive(Clone)]
pub(super) struct Unnamed(pub(super) String);

pub(super) fn held(path: &Path, shown: &Value) -> Result<File, Failure> {
    let id = shown["id"].as_str().ok_or(Failure::Unavailable)?;
    #[cfg(unix)]
    let file = {
        let flags = OFlag::O_RDONLY | OFlag::O_NOFOLLOW | OFlag::O_CLOEXEC | OFlag::O_NONBLOCK;
        let error = |e| match e {
            Errno::ENOENT => Failure::Unavailable,
            _ => Failure::Conflict,
        };
        let dir = open(
            &path.with_extension("attachments"),
            flags | OFlag::O_DIRECTORY,
            Mode::empty(),
        )
        .map_err(error)?;
        File::from(openat(dir, id, flags, Mode::empty()).map_err(error)?)
    };
    #[cfg(windows)]
    let file = {
        use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
        let dir = path.with_extension("attachments");
        let info = dir.symlink_metadata().map_err(|_| Failure::Unavailable)?;
        if !info.is_dir() || info.file_attributes() & 0x400 != 0 {
            return Err(Failure::Conflict);
        }
        let file = File::options()
            .read(true)
            .custom_flags(0x00200000)
            .open(dir.join(id))
            .map_err(|_| Failure::Unavailable)?;
        if file
            .metadata()
            .map_err(|_| Failure::Unavailable)?
            .file_attributes()
            & 0x400
            != 0
        {
            return Err(Failure::Conflict);
        }
        file
    };
    let info = file.metadata().map_err(|_| Failure::Unavailable)?;
    let size = shown["size"].as_u64();
    if !info.is_file() || size.is_some_and(|n| n != info.len()) {
        return Err(Failure::Conflict);
    }
    Ok(file)
}

fn mark(path: &Path, files: &mut Value) {
    for file in files.as_array_mut().into_iter().flatten() {
        file["stored"] = Value::Bool(held(path, file).is_ok());
    }
}

fn attachment(path: &Path, shown: &Value) -> Result<Response, Failure> {
    let file = held(path, shown)?;
    let stream = ReaderStream::new(tokio::fs::File::from_std(file));
    Ok((
        [
            (header::CONTENT_TYPE, "application/octet-stream"),
            (header::CONTENT_DISPOSITION, "attachment"),
            (header::CACHE_CONTROL, "no-store"),
        ],
        Body::from_stream(stream),
    )
        .into_response())
}

pub(super) fn read(
    db: Transaction<'_>,
    path: &Path,
    action: &str,
    query: queries::Query,
) -> Result<Response, Failure> {
    let target = query.id.as_deref().ok_or(Failure::Invalid)?;
    let asset = action == "attachment";
    let id = if asset {
        target.split_once('.').ok_or(Failure::Invalid)?.0
    } else {
        target
    };
    let find = query.find.as_deref().map(str::trim);
    if !queries::valid_uuid(id)
        || find.is_some_and(|s| !(1..=200).contains(&s.encode_utf16().count()))
    {
        return Err(Failure::Invalid);
    }
    if asset && let Some(file) = files::listed(target) {
        return attachment(path, &file.shown);
    }
    let (state, read_at, state_at, compressed) = db
        .query_row(
            "select state, read_at, (select max(at) from log where chat = ?1
           and kind = 'transition' and json_extract(facts, '$.machine') = 'CachedRecord'), body
         from chat where id = ?1 and temporary = 0",
            [id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, Option<String>>(1)?,
                    row.get::<_, Option<String>>(2)?,
                    row.get::<_, Option<Vec<u8>>>(3)?,
                ))
            },
        )
        .optional()?
        .map_or_else(
            || {
                let temporary = db.prepare("select 1 from chat where id=?")?.exists([id])?;
                if asset || temporary {
                    return Err(Failure::Missing);
                }
                Ok(("absent".into(), None, None, None))
            },
            Ok,
        )?;
    let Some(bytes) = compressed else {
        if asset {
            return Err(Failure::Unavailable);
        }
        if !matches!(
            state.as_str(),
            "absent" | "confirmedRemoved" | "inaccessible"
        ) {
            return Err(Failure::Conflict);
        }
        if state == "absent" {
            let body = Json(json!({"id":id,"state":state}));
            return Ok((StatusCode::ACCEPTED, body).into_response());
        }
        return Ok(
            Json(json!({"id": id, "state": state, "stateAt": state_at, "body":null}))
                .into_response(),
        );
    };
    if !matches!(
        state.as_str(),
        "verified" | "partial" | "stale" | "confirmedRemoved" | "inaccessible"
    ) {
        return Err(Failure::Conflict);
    }
    let raw = replica::unzip(&bytes)?;
    drop(bytes);
    let gpt = raw["gizmo_id"].as_str().filter(|gpt| {
        raw["gizmo_type"] == "gpt"
            && gpt.starts_with("g-")
            && gpt.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
    });
    let name = gpt
        .map(|gpt| meta(&db, &format!("gpt:{gpt}")))
        .transpose()?
        .flatten()
        .map(|name| serde_json::from_str::<Value>(&name))
        .transpose()?;
    drop(db);
    if asset {
        let file = files::find(&raw, id, target)?.ok_or(Failure::Unavailable)?;
        return attachment(path, &file.shown);
    }
    let mut body = graph::project(&raw, id, find)?;
    for message in body["messages"].as_array_mut().into_iter().flatten() {
        mark(path, &mut message["attachments"]);
        for step in message["steps"].as_array_mut().into_iter().flatten() {
            if let Some(files) = step.get_mut("attachments") {
                mark(path, files);
            }
        }
    }
    component::open(id, &body);
    body["state"] = Value::String(state);
    body["readAt"] = json!(read_at);
    body["stateAt"] = json!(state_at);
    body["serverRunning"] = json!(raw["async_status"] == 3);
    body["gpt"] = json!(gpt.map(|id| json!({"id":id,"name":name})));
    let mut answer = Json(body).into_response();
    if let (Some(gpt), None) = (gpt, name) {
        answer.extensions_mut().insert(Unnamed(gpt.to_owned()));
    }
    Ok(answer)
}
