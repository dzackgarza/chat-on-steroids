use crate::{App, token};
use anyhow::Result;
use async_nats::{
    Client, ConnectOptions,
    connection::State,
    jetstream::{
        self, ContextBuilder, consumer::PullConsumer, context::PublishErrorKind,
        message::PublishMessage,
    },
};
use base64::{Engine, engine::general_purpose::STANDARD};
use parking_lot::Mutex;
use rmcp::model::ContentBlock;
use serde::Serialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    env,
    error::Error,
    sync::Arc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokio::time::{interval, timeout};
use tokio_util::task::TaskTracker;
use url::Url;

const STREAM: &str = "COS_RECORDING";
const CAPACITY: usize = 64;
const LIMIT: usize = 16 * 1024 * 1024;
const ASSET: usize = 8 * 1024 * 1024;
const DEADLINE: Duration = Duration::from_secs(2);

pub(crate) fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_micros() as u64
}

#[derive(Serialize)]
pub(crate) struct Evidence {
    pub request_id: String,
    pub message_id: String,
    pub turn_id: Option<String>,
}

#[derive(Serialize)]
pub(crate) struct Asset {
    digest: String,
    mime: String,
    data: String,
}

#[derive(Default, Serialize)]
pub(crate) struct Event {
    pub id: String,
    pub occurred_us: u64,
    pub source: &'static str,
    pub tool: String,
    pub workstream: Option<String>,
    pub claim_id: Option<i64>,
    pub request_id: Option<String>,
    pub operation_id: Option<String>,
    pub terminal_id: Option<i64>,
    pub status: &'static str,
    pub duration_ms: u64,
    pub parent_id: Option<String>,
    pub conversation_id: Option<String>,
    pub turn_id: Option<String>,
    pub message_id: Option<String>,
    pub revision: Option<usize>,
    #[serde(rename = "final")]
    pub complete: bool,
    pub title: Option<String>,
    pub title_revision: Option<i64>,
    pub evidence: Vec<Evidence>,
    pub assets: Vec<Asset>,
    pub args: Value,
    pub result: Value,
}

impl Event {
    pub fn new(source: &'static str, tool: &str) -> Self {
        Self {
            id: token(),
            occurred_us: now(),
            source,
            tool: tool.to_owned(),
            ..Self::default()
        }
    }

    pub fn content(&mut self, blocks: &[ContentBlock]) -> Result<()> {
        let mut content = json!(blocks);
        for (index, block) in blocks.iter().enumerate() {
            let Some(image) = block.as_image() else {
                continue;
            };
            let bytes = STANDARD.decode(&image.data)?;
            let digest = format!("{:x}", Sha256::digest(&bytes));
            content[index] = json!({"type":"image","mimeType":image.mime_type,
                "digest":digest,"size":bytes.len()});
            if bytes.len() <= ASSET {
                self.assets.push(Asset {
                    digest,
                    mime: image.mime_type.clone(),
                    data: image.data.clone(),
                });
            }
        }
        self.result = json!({"content":content});
        Ok(())
    }

    fn storable(&self) -> bool {
        let evidence = self
            .evidence
            .iter()
            .flat_map(|e| [Some(&e.request_id), Some(&e.message_id), e.turn_id.as_ref()]);
        [
            Some(&self.tool),
            self.operation_id.as_ref(),
            self.request_id.as_ref(),
            self.conversation_id.as_ref(),
            self.turn_id.as_ref(),
            self.message_id.as_ref(),
            self.title.as_ref(),
        ]
        .into_iter()
        .chain(evidence)
        .flatten()
        .all(|text| !text.contains('\0'))
    }
}

#[derive(Serialize)]
struct Contribution {
    namespace: String,
    #[serde(flatten)]
    event: Event,
}

enum Publication {
    Accepted,
    Refused(String),
    Unknown(String),
}

impl Contribution {
    async fn publish(&self, context: &jetstream::Context) -> Publication {
        let data = match serde_json::to_vec(self) {
            Ok(data) if data.len() <= LIMIT => data,
            Ok(_) => return Publication::Refused("Recording contribution exceeds 16 MiB".into()),
            Err(err) => return Publication::Refused(err.to_string()),
        };
        let msg = PublishMessage::build()
            .expected_stream(STREAM)
            .message_id(&self.event.id)
            .payload(data.into());
        let ack = match context.send_publish("cos.recording", msg).await {
            Ok(ack) => ack,
            Err(err) => return Publication::Refused(err.to_string()),
        };
        match ack.await {
            Ok(ack) if ack.stream == STREAM && ack.sequence > 0 => Publication::Accepted,
            Ok(_) => Publication::Unknown("Unexpected publish acknowledgement".into()),
            Err(err)
                if matches!(err.kind(), PublishErrorKind::StreamNotFound)
                    || err
                        .source()
                        .is_some_and(|source| source.is::<jetstream::Error>()) =>
            {
                Publication::Refused(err.to_string())
            }
            Err(err) => Publication::Unknown(err.to_string()),
        }
    }
}

#[derive(Default, Serialize)]
struct Health {
    connected: bool,
    pending: usize,
    accepted: u64,
    refused: u64,
    unknown: u64,
    last_accepted: Option<String>,
    last_error: Option<String>,
    backlog: Option<u64>,
}

struct Broker {
    namespace: String,
    client: Client,
    context: jetstream::Context,
}

impl Broker {
    async fn connect() -> Option<Self> {
        let namespace = env::var("COS_RECORDING_NAMESPACE")
            .ok()
            .filter(|name| !name.trim().is_empty())?;
        let mut address = Url::parse(&env::var("COS_NATS_URL").ok()?).ok()?;
        let user = address.username().to_owned();
        if user.is_empty() {
            return None;
        }
        let options = match address.password() {
            Some(pass) => ConnectOptions::with_user_and_password(user, pass.to_owned()),
            None => ConnectOptions::with_token(user),
        };
        address.set_password(None).ok()?;
        address.set_username("").ok()?;
        let client = options
            .client_capacity(CAPACITY)
            .retry_on_initial_connect()
            .connect(address.as_str())
            .await
            .ok()?;
        let context = ContextBuilder::new()
            .timeout(DEADLINE)
            .max_ack_inflight(CAPACITY)
            .backpressure_on_inflight(false)
            .build(client.clone());
        Some(Self {
            namespace,
            client,
            context,
        })
    }

    async fn backlog(&self) -> Option<u64> {
        let consumer: PullConsumer = self
            .context
            .get_consumer_from_stream("sink", STREAM)
            .await
            .ok()?;
        let info = consumer.cached_info();
        Some(info.num_pending + info.num_ack_pending as u64)
    }
}

pub(crate) struct Recording {
    broker: Option<Broker>,
    health: Mutex<Health>,
    pub(crate) tasks: TaskTracker,
}

impl Recording {
    pub async fn new() -> Self {
        let broker = Broker::connect().await;
        let mut health = Health::default();
        if broker.is_none() {
            health.last_error = Some("Missing or invalid recording configuration".into());
        }
        Self {
            broker,
            health: Mutex::new(health),
            tasks: TaskTracker::new(),
        }
    }

    pub fn state(&self, enabled: bool) -> Value {
        let mut state = json!(&*self.health.lock());
        state["enabled"] = json!(enabled);
        state
    }

    pub fn status(&self) -> String {
        let health = self.health.lock();
        match health.backlog {
            Some(0) if health.connected && health.pending == 0 => "current".into(),
            backlog => format!(
                "possibly behind (connected: {}, pending: {}, backlog: {})",
                health.connected,
                health.pending,
                backlog.map_or("unknown".into(), |count| count.to_string())
            ),
        }
    }

    pub async fn shutdown(&self) -> anyhow::Result<()> {
        self.tasks.close();
        timeout(Duration::from_secs(10), self.tasks.wait()).await?;
        Ok(())
    }
}

impl App {
    pub(crate) fn observe_broker(self: &Arc<Self>) {
        if self.recording.broker.is_none() {
            return;
        }
        let app = self.clone();
        self.recording.tasks.spawn(async move {
            let broker = app.recording.broker.as_ref().unwrap();
            let mut poll = interval(Duration::from_secs(1));
            loop {
                tokio::select! {
                    _=app.shutdown.cancelled()=>break,
                    _=poll.tick()=>{}
                }
                let connected = broker.client.connection_state() == State::Connected;
                let backlog = if connected {
                    broker.backlog().await
                } else {
                    None
                };
                let mut health = app.recording.health.lock();
                if health.connected != connected || health.backlog != backlog {
                    health.connected = connected;
                    health.backlog = backlog;
                    app.notify();
                }
            }
        });
    }

    pub(crate) fn record(self: &Arc<Self>, event: Event) {
        if !self.config.read().recording() {
            return;
        }
        if let Some(id) = event.claim_id {
            match self.store.temporary(id) {
                Ok(true) => return,
                Ok(false) => (),
                Err(_) => {
                    self.log("Cannot establish recording permission for the claim");
                    return;
                }
            }
        }
        let id = event.id.clone();
        let mut health = self.recording.health.lock();
        let Some(broker) = &self.recording.broker else {
            health.refused += 1;
            health.last_error = Some(format!("{id}: Missing or invalid recording configuration"));
            self.notify();
            return;
        };
        let reason = if health.pending >= CAPACITY {
            Some("Publisher at capacity")
        } else if !event.storable() {
            Some("Recording identifier cannot be stored as SQL text")
        } else {
            None
        };
        if let Some(reason) = reason {
            health.refused += 1;
            health.last_error = Some(format!("{id}: {reason}"));
            self.notify();
            return;
        }
        health.pending += 1;
        drop(health);
        self.notify();
        let contribution = Contribution {
            namespace: broker.namespace.clone(),
            event,
        };
        let app = self.clone();
        let context = broker.context.clone();
        self.recording.tasks.spawn(async move {
            let result = contribution.publish(&context).await;
            let mut health = app.recording.health.lock();
            health.pending -= 1;
            match result {
                Publication::Accepted => {
                    health.accepted += 1;
                    health.last_accepted = Some(id);
                }
                Publication::Unknown(reason) => {
                    health.unknown += 1;
                    health.last_error = Some(format!("{id}: {reason}"));
                }
                Publication::Refused(reason) => {
                    health.refused += 1;
                    health.last_error = Some(format!("{id}: {reason}"));
                }
            }
            app.notify();
        });
    }
}
