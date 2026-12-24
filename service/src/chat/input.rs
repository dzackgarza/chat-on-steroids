use super::evidence::Mode;
use super::queries::valid_uuid;
use anyhow::{Result, ensure};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Input {
    pub operation: String,
    #[serde(deserialize_with = "Option::deserialize")]
    pub conversation_id: Option<String>,
    #[serde(deserialize_with = "Option::deserialize")]
    pub parent_id: Option<String>,
    #[serde(
        default,
        deserialize_with = "text",
        skip_serializing_if = "Option::is_none"
    )]
    pub text: Option<String>,
    power: Option<Power>,
    #[serde(skip)]
    exact: Option<String>,
    #[serde(skip)]
    effort: Option<Value>,
    version: Option<String>,
    #[serde(flatten)]
    action: Action,
    #[serde(skip)]
    pub kept: Option<Choice>,
}

fn text<'de, D: Deserializer<'de>>(data: D) -> Result<Option<String>, D::Error> {
    String::deserialize(data).map(|s| Some(s.trim().to_owned()))
}

#[derive(Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Action {
    Next {
        branch_from: Option<Branch>,
        #[serde(default)]
        attachments: Vec<Attachment>,
        temporary: Option<Choice>,
    },
    Retry {},
    Regenerate {
        replaces: String,
    },
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Branch {
    conversation: String,
    message: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Attachment {
    id: String,
    #[serde(deserialize_with = "Option::deserialize")]
    library_file_id: Option<String>,
    name: String,
    mime: String,
    size: u64,
}

impl Attachment {
    fn valid(&self) -> bool {
        self.id
            .strip_prefix("file_")
            .is_some_and(|id| !id.is_empty() && id.bytes().all(|b| b.is_ascii_alphanumeric()))
            && self
                .library_file_id
                .as_ref()
                .is_none_or(|id| !id.is_empty())
            && (1..=255).contains(&self.name.encode_utf16().count())
            && !self.mime.is_empty()
            && self.size < 1 << 53
    }

    fn metadata(&self) -> Value {
        let mut file = json!({
            "id": self.id, "name": self.name, "mime_type": self.mime,
            "size": self.size, "source": "local"
        });
        if let Some(id) = &self.library_file_id {
            file["library_file_id"] = json!(id);
        }
        file
    }
}

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum Choice {
    Personalized,
    Unpersonalized,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum Power {
    Instant,
    Medium,
    High,
    ExtraHigh,
    Pro,
}

impl Power {
    fn settings(&self) -> (&'static str, Option<&'static str>) {
        match self {
            Self::Instant => ("gpt-6-2", None),
            Self::Medium => ("gpt-6-2-thinking", Some("standard")),
            Self::High => ("gpt-6-2-thinking", Some("extended")),
            Self::ExtraHigh => ("gpt-6-2-thinking", Some("max")),
            Self::Pro => ("gpt-6-pro", None),
        }
    }

    pub fn effort(&self) -> Option<&'static str> {
        self.settings().1
    }
}

impl Input {
    pub fn ordinary(
        operation: String,
        conversation_id: Option<String>,
        parent_id: Option<String>,
        text: String,
        power: Option<Power>,
    ) -> Self {
        Self {
            operation,
            conversation_id,
            parent_id,
            text: Some(text),
            power,
            exact: None,
            effort: None,
            version: None,
            action: Action::Next {
                branch_from: None,
                attachments: Vec::new(),
                temporary: None,
            },
            kept: None,
        }
    }

    pub fn worker(
        operation: String,
        conversation_id: Option<String>,
        parent_id: Option<String>,
        text: String,
    ) -> Self {
        Self {
            operation,
            conversation_id,
            parent_id,
            text: Some(text),
            power: Some(Power::Medium),
            exact: None,
            effort: None,
            version: None,
            action: Action::Next {
                branch_from: None,
                attachments: Vec::new(),
                temporary: Some(Choice::Personalized),
            },
            kept: None,
        }
    }

    pub fn scheduled(self, power: Power, exact: Option<String>) -> Self {
        Self {
            power: Some(power),
            exact,
            ..self
        }
    }

    pub fn mode(&self) -> Mode {
        match self.action {
            Action::Next { .. } => Mode::Next,
            Action::Retry {} => Mode::Retry,
            Action::Regenerate { .. } => Mode::Regenerate,
        }
    }

    pub fn validate(&self) -> bool {
        if !valid_uuid(&self.operation)
            || self
                .conversation_id
                .as_deref()
                .is_some_and(|id| !valid_uuid(id))
            || self.parent_id.as_ref().is_some_and(String::is_empty)
            || self.conversation_id.is_some() && self.parent_id.is_none()
            || self.version.is_some() && self.power.is_none()
        {
            return false;
        }
        match &self.action {
            Action::Next {
                branch_from,
                attachments,
                ..
            } => {
                self.text.as_ref().is_some_and(|s| !s.is_empty())
                    && branch_from.as_ref().is_none_or(|branch| {
                        valid_uuid(&branch.conversation)
                            && self.conversation_id.is_none()
                            && self.parent_id.as_ref() == Some(&branch.message)
                    })
                    && attachments.len() <= 20
                    && attachments.iter().all(Attachment::valid)
            }
            Action::Retry {} => self.conversation_id.is_some() && self.text.is_none(),
            Action::Regenerate { replaces } => {
                self.conversation_id.is_some() && self.text.is_none() && !replaces.is_empty()
            }
        }
    }

    pub fn choice(&self) -> Option<Choice> {
        match self.action {
            Action::Next { temporary, .. } => temporary,
            Action::Retry {} | Action::Regenerate { .. } => self.kept,
        }
    }

    pub fn temporary(&self) -> bool {
        self.choice().is_some()
    }

    pub fn preset(&self) -> Option<(&str, &Power)> {
        let version = self.version.as_deref().unwrap_or("latest");
        self.power.as_ref().map(|power| (version, power))
    }

    pub fn resolve(&mut self, model: String, effort: Value) {
        self.exact = Some(model);
        self.effort = Some(effort);
    }

    pub fn model(&self) -> &str {
        self.exact.as_deref().unwrap_or_else(|| {
            self.power
                .as_ref()
                .map_or("auto", |power| power.settings().0)
        })
    }

    pub fn message(&self) -> String {
        match &self.action {
            Action::Next { .. } => Uuid::new_v4().to_string(),
            Action::Retry {} => self
                .parent_id
                .clone()
                .expect("Retry requires a parent message"),
            Action::Regenerate { replaces } => replaces.clone(),
        }
    }

    pub fn build(&self, mut template: Value, message: &str, now_ms: i64) -> Result<Value> {
        ensure!(
            template["messages"]
                .as_array()
                .is_some_and(|messages| messages.len() == 1 && messages[0].is_object()),
            "ChatGPT did not prepare a single message. Nothing was sent."
        );
        ensure!(
            (template["history_and_training_disabled"] == true) == self.temporary(),
            "ChatGPT prepared a different chat mode. Nothing was sent."
        );
        if let Some(power) = &self.power {
            let effort = self
                .effort
                .clone()
                .unwrap_or_else(|| json!(power.settings().1));
            template["model"] = json!(self.model());
            if effort.is_null() {
                template.as_object_mut().unwrap().remove("thinking_effort");
            } else {
                template["thinking_effort"] = effort;
            }
        }
        if let Some(chat) = &self.conversation_id {
            template["conversation_id"] = json!(chat);
            template
                .as_object_mut()
                .unwrap()
                .remove("temporary_chat_requests_personalization");
        }
        template["parent_message_id"] =
            json!(self.parent_id.as_deref().unwrap_or("client-created-root"));
        match &self.action {
            Action::Next {
                branch_from,
                attachments,
                temporary,
            } => {
                if self.conversation_id.is_none()
                    && let Some(choice) = temporary
                {
                    template["temporary_chat_requests_personalization"] =
                        json!(matches!(choice, Choice::Personalized));
                }
                if let Some(branch) = branch_from {
                    template["branching_from_conversation_id"] = json!(branch.conversation);
                    template["branching_from_message_id"] = json!(branch.message);
                }
                let outgoing = &mut template["messages"][0];
                outgoing["id"] = json!(message);
                outgoing["content"] = json!({"content_type":"text", "parts":[self.text]});
                outgoing["create_time"] = json!(now_ms as f64 / 1000.0);
                outgoing["metadata"] = json!({
                    "automation_creation_attribution":{"origin":"conversation", "flow_id":message}
                });
                if !attachments.is_empty() {
                    outgoing["metadata"]["attachments"] =
                        Value::Array(attachments.iter().map(Attachment::metadata).collect());
                }
            }
            Action::Retry {} | Action::Regenerate { .. } => {
                let body = template.as_object_mut().unwrap();
                body.remove("turn_attribution");
                body.remove("local_function_names");
                template["action"] = json!("variant");
                template["messages"] = json!([]);
                template["client_prepare_state"] = json!("none");
                if matches!(self.action, Action::Regenerate { .. }) {
                    template["regeneration_source"] = json!("try_again");
                    template["variant_purpose"] = json!("comparison_implicit");
                    template["enable_message_followups"] = json!(true);
                } else {
                    template["regeneration_source"] = json!("error_retry");
                }
            }
        }
        Ok(template)
    }
}
