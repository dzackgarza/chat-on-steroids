use super::{Failure, Sender, authorized, budget::Class, organize::linked, session};
use axum::{
    Json,
    body::Bytes,
    extract::{Query, State, rejection::BytesRejection},
    http::{HeaderMap, StatusCode, header},
};
use regex::Regex;
use reqwest::Method;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    sync::{Arc, LazyLock},
    time::Duration,
};

pub(super) const LIMIT: usize = 512 << 20;

pub(super) async fn attach(
    State(sender): State<Arc<Sender>>,
    Query(query): Query<HashMap<String, String>>,
    headers: HeaderMap,
    bytes: Result<Bytes, BytesRejection>,
) -> Result<(StatusCode, Json<Value>), Failure> {
    static MIME: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^[A-Za-z0-9_.+-]+/[A-Za-z0-9_.+-]+$").unwrap());
    let name = query
        .get("name")
        .map(|name| name.trim())
        .filter(|name| (1..=255).contains(&name.encode_utf16().count()));
    let mime = headers
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .filter(|mime| MIME.is_match(mime));
    let (Some(name), Some(mime)) = (name, mime) else {
        let reason = "Name the file and give its type.";
        return Err(Failure::Refused(StatusCode::BAD_REQUEST, reason.into()));
    };
    let bytes = bytes.map_err(|error| {
        let status = error.status();
        let reason = match status {
            StatusCode::PAYLOAD_TOO_LARGE => {
                "The file is larger than 512 MiB. It was not attached.".into()
            }
            _ => error.body_text(),
        };
        Failure::Refused(status, reason)
    })?;
    let account = session()?.account_id;
    authorized(&account)?;
    let project = query
        .get("project")
        .map(|id| linked(&account, id))
        .transpose()?;
    let sent = sender
        .upload(&account, project.as_deref(), name, mime, bytes)
        .await;
    Ok(match sent {
        Ok(file) => (StatusCode::OK, Json(file)),
        Err(reason) => (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(json!({"reason":reason})),
        ),
    })
}

pub(super) fn refusal(status: u16, answer: &Value) -> String {
    let detail = &answer["detail"];
    let words = [
        &answer["error_code"],
        detail,
        &detail["message"],
        &detail["code"],
    ];
    let words = words.iter().find_map(|value| value.as_str());
    let words = words.map(|words| format!(": {words}")).unwrap_or_default();
    format!("ChatGPT answered {status}{words}")
}

impl Sender {
    async fn upload(
        &self,
        account: &str,
        project: Option<&str>,
        name: &str,
        mime: &str,
        bytes: Bytes,
    ) -> Result<Value, String> {
        let operation = uuid::Uuid::new_v4().to_string();
        let size = bytes.len();
        let base = match project {
            Some(id) => json!({"file_name":name,"mime_type":mime,"gizmo_id":id,"use_case":"gizmo"}),
            None => {
                json!({"entry_surface":"chat_composer","file_name":name,"mime_type":mime,
                    "use_case":"my_files","library_persistence_mode":"opportunistic"})
            }
        };
        let post = async |path: &str, extra: Value| {
            let mut body = base.clone();
            for (field, value) in extra.as_object().into_iter().flatten() {
                body[field] = value.clone();
            }
            let request = (Method::POST, path.to_owned(), Some(body));
            let trigger = "owner action: attach a file";
            self.exchange(account, None, &operation, trigger, Class::Mutation, request)
                .await
        };
        let details = match project {
            Some(_) => json!({"file_size":size,"reset_rate_limits":false,
                "supports_direct_azure_multipart":false,"timezone_offset_min":0}),
            None => json!({"file_size":size,"client_resolved_mime_type":mime,
                "mime_resolution_source":"filename_extension","reset_rate_limits":false,
                "supports_direct_azure_multipart":false,
                "supports_web_upload_transport_layer":false,
                "supports_direct_azure_multipart_connection_sharding":false,
                "timezone_offset_min":0,"store_in_library":true}),
        };
        let (status, answer) = post("files", details).await?;
        let entry = serde_json::from_slice(&answer).unwrap_or(Value::Null);
        let made = (status == 200 && entry["status"] == "success")
            .then(|| Some((entry["file_id"].as_str()?, entry["upload_url"].as_str()?)))
            .flatten();
        let Some((file, address)) = made else {
            return Err(refusal(status, &entry));
        };
        let stored = self
            .client
            .put(address)
            .timeout(Duration::from_secs(300))
            .header(header::CONTENT_TYPE, mime)
            .header("x-ms-blob-type", "BlockBlob")
            .header("x-ms-blob-content-type", mime)
            .body(bytes)
            .send()
            .await
            .map_err(|error| {
                let cause = error.without_url();
                format!("The file store did not answer the upload: {cause}")
            })?
            .status();
        if stored != StatusCode::CREATED {
            let stored = stored.as_u16();
            return Err(format!("The file store answered {stored} to the upload."));
        }
        let details = match project {
            Some(_) => json!({"entry_surface":"project_sources","file_id":file,
                "index_for_retrieval":true}),
            None => json!({"file_id":file,"index_for_retrieval":true,
                "metadata":{"store_in_library":true,"is_project_thread":false}}),
        };
        let (status, answer) = post("files/process_upload_stream", details).await?;
        let events: Vec<Value> = String::from_utf8_lossy(&answer)
            .lines()
            .map(|line| line.strip_prefix("data: ").unwrap_or(line).trim())
            .filter(|line| !line.is_empty() && *line != "[DONE]")
            .map(serde_json::from_str)
            .collect::<Result<_, _>>()
            .unwrap_or_default();
        let completed = events
            .iter()
            .any(|event| event["event"] == "file.processing.completed");
        if status != 200 || !completed {
            return Err(format!(
                "ChatGPT answered {status} to the processing of the file, with no completed event."
            ));
        }
        let library = events
            .iter()
            .find_map(|event| event["extra"]["metadata_object_id"].as_str());
        Ok(json!({"id":file,"libraryFileId":library,"name":name,"mime":mime,"size":size}))
    }
}
