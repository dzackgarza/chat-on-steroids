use super::{Failure, graph, queries};
use axum::{
    Json,
    body::Body,
    http::header,
    response::{IntoResponse, Response},
};
use flate2::read::GzDecoder;
#[cfg(unix)]
use nix::{
    errno::Errno,
    fcntl::{OFlag, open, openat},
    sys::stat::Mode,
};
use rusqlite::{OptionalExtension, Transaction};
use serde_json::{Value, json};
use std::{fs::File, io::BufReader, path::Path};
use tokio_util::io::ReaderStream;

fn attachment(path: &Path, id: &str, body: &Value, raw: &Value) -> Result<Response, Failure> {
    let (message, index) = body["messages"]
        .as_array()
        .into_iter()
        .flatten()
        .find_map(|message| {
            let index = message["attachments"]
                .as_array()?
                .iter()
                .position(|a| a["id"] == id)?;
            Some((message["id"].as_str()?, index))
        })
        .ok_or(Failure::Unavailable)?;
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
    let size =
        raw["mapping"][message]["message"]["metadata"]["attachments"][index]["size"].as_u64();
    if !info.is_file() || size.is_some_and(|n| n != info.len()) {
        return Err(Failure::Conflict);
    }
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
        .ok_or(Failure::Missing)?;
    drop(db);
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
    let raw: Value = serde_json::from_reader(BufReader::new(GzDecoder::new(bytes.as_slice())))
        .map_err(|_| Failure::Conflict)?;
    drop(bytes);
    let mut body = graph::project(&raw, id, find)?;
    if asset {
        return attachment(path, target, &body, &raw);
    }
    body["state"] = Value::String(state);
    body["readAt"] = json!(read_at);
    body["stateAt"] = json!(state_at);
    body["serverRunning"] = Value::Bool(false);
    Ok(Json(body).into_response())
}
