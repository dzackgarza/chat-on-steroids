use axum::{
    Json,
    http::StatusCode,
    response::{IntoResponse, Response},
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

pub(super) fn attachment_id(chat: &str, node: &str, index: usize, key: &str) -> Option<String> {
    let file_id = Some(key).filter(|key| !key.is_empty())?;
    let binding = serde_json::to_vec(&(node, index, file_id)).ok()?;
    Some(format!("{chat}.{:x}", Sha256::digest(binding)))
}

#[derive(Debug)]
pub enum Failure {
    Invalid,
    Missing,
    NoSession,
    InvalidSession,
    Account,
    Conflict,
    Operation,
    Busy,
    Unavailable,
    Count(String),
    Refused(StatusCode, String),
    Activity(String),
    NoCache,
    Version,
    Database,
}

pub type Reply = Result<Value, Failure>;

impl From<rusqlite::Error> for Failure {
    fn from(_: rusqlite::Error) -> Self {
        Self::Database
    }
}

impl From<serde_json::Error> for Failure {
    fn from(_: serde_json::Error) -> Self {
        Self::Database
    }
}

impl IntoResponse for Failure {
    fn into_response(self) -> Response {
        use StatusCode as Code;
        let (status, error) = match self {
            Self::Invalid => (Code::BAD_REQUEST, "Invalid chat request"),
            Self::Missing => (Code::NOT_FOUND, "Chat record not found"),
            Self::NoSession => (Code::UNAUTHORIZED, "ChatGPT session missing"),
            Self::InvalidSession => (Code::UNAUTHORIZED, "Invalid ChatGPT session"),
            Self::Account => (Code::CONFLICT, "Chat account mismatch"),
            Self::Conflict => (Code::CONFLICT, "Inconsistent cached conversation"),
            Self::Operation => (Code::CONFLICT, "Conflicting conversation operation"),
            Self::Busy => (Code::CONFLICT, "The previous send is still unresolved"),
            Self::Unavailable => (Code::NOT_FOUND, "Attachment unavailable"),
            Self::Count(id) => {
                let error = format!("The count of chat {id} failed");
                return (Code::INTERNAL_SERVER_ERROR, Json(json!({"error":error}))).into_response();
            }
            Self::Refused(status, error) => {
                return (status, Json(json!({"error":error}))).into_response();
            }
            Self::Activity(cause) => {
                let error = format!("ChatGPT activity unavailable: {cause}");
                return (Code::BAD_GATEWAY, Json(json!({"error":error}))).into_response();
            }
            Self::NoCache => (Code::SERVICE_UNAVAILABLE, "Chat database missing"),
            Self::Version => (
                Code::SERVICE_UNAVAILABLE,
                "Unsupported chat database version",
            ),
            Self::Database => (Code::SERVICE_UNAVAILABLE, "Cannot read the chat database"),
        };
        (status, Json(json!({"error":error}))).into_response()
    }
}
