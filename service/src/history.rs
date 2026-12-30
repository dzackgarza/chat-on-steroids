use crate::{App, config::SessionSettings, recording::now};
use anyhow::anyhow;
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Map, Value, json};
use std::{env, error::Error, sync::Arc, time::Duration};
use tokio::{
    sync::{Semaphore, SemaphorePermit},
    time::{interval, timeout},
};
use tokio_postgres::{Client, Config, NoTls, types::ToSql};
use tokio_util::task::AbortOnDropHandle;

const SESSIONS: &str = include_str!("../recording/queries/sessions.sql");
const TOTALS: &str = include_str!("../recording/queries/totals.sql");
const SUMMARY: &str = include_str!("../recording/queries/summary.sql");
const EVENTS: &str = include_str!("../recording/queries/events.sql");
const EVENT: &str = include_str!("../recording/queries/event.sql");
const TIMELINE: &str = include_str!("../recording/queries/timeline.sql");
const ASSET: &str = include_str!("../recording/queries/asset.sql");
const READ: Duration = Duration::from_millis(4500);
const SWEEP: Duration = Duration::from_secs(60);
const PERIOD: Duration = Duration::from_secs(6 * 3600);
const DAY: i64 = 86_400_000_000;

static CONNECTIONS: Semaphore = Semaphore::const_new(8);

pub(crate) enum Failure {
    Refused(String),
    Unavailable(anyhow::Error),
}

impl<E: Error + Send + Sync + 'static> From<E> for Failure {
    fn from(error: E) -> Self {
        Self::Unavailable(error.into())
    }
}

impl std::fmt::Display for Failure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Refused(text) => f.write_str(text),
            Self::Unavailable(error) => {
                write!(f, "Recording history is unavailable: {error:#}")
            }
        }
    }
}

pub(crate) type Answer<T> = Result<T, Failure>;

#[derive(Clone, Copy, Debug, Deserialize, Eq, Ord, PartialEq, PartialOrd, Serialize)]
pub(crate) struct Key(pub i64, pub i64);

#[derive(Clone, Copy, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Kind {
    User,
    Assistant,
    Tools,
    Sends,
}

#[derive(Deserialize)]
pub(crate) struct Summary {
    pub session_id: String,
    pub title: String,
    conversation_id: Option<String>,
    conversations: Vec<String>,
    pub first_occurred_us: i64,
    pub last_occurred_us: i64,
    pub ended_us: Option<i64>,
    pub events: i64,
    pub latest: i64,
    pub user_messages: i64,
    pub tool_calls: i64,
    pub errors: i64,
    estimated_tokens: i64,
}

#[derive(Deserialize)]
pub(crate) struct Found {
    #[serde(flatten)]
    pub summary: Summary,
    pub matches: Option<Map<String, Value>>,
    pub anchor: Option<Key>,
}

#[derive(Deserialize)]
struct Totals {
    total: i64,
    active: Option<String>,
}

#[derive(Deserialize)]
pub(crate) struct Entry {
    occurred_us: i64,
    pub place: i64,
    pub kind: Kind,
    pub tool: String,
    pub status: String,
    pub duration_ms: i64,
    pub message_id: Option<String>,
    #[serde(rename = "final")]
    pub complete: bool,
    pub more: bool,
    pub body: Value,
}

impl Entry {
    pub fn key(&self) -> Key {
        Key(self.occurred_us, self.place)
    }

    pub fn text(&self) -> String {
        plain(&self.body)
    }
}

#[derive(Deserialize)]
pub(crate) struct Asset {
    pub digest: String,
    pub mime: String,
    size: i64,
}

#[derive(Deserialize)]
pub(crate) struct Detail {
    sequence: i64,
    origin: Option<i64>,
    id: String,
    parent_id: Option<String>,
    pub occurred_us: i64,
    source: String,
    pub kind: Kind,
    pub tool: String,
    pub status: String,
    failed: bool,
    pub duration_ms: i64,
    workstream: Option<String>,
    request_id: Option<String>,
    attribution: Option<String>,
    conversation_id: Option<String>,
    turn_id: Option<String>,
    message_id: Option<String>,
    #[serde(rename = "final")]
    complete: bool,
    pub args: Value,
    pub result: Value,
    pub assets: Vec<Asset>,
}

#[derive(Default)]
pub(crate) struct Search<'a> {
    pub query: Option<&'a str>,
    pub conversation: Option<&'a str>,
    pub workstream: Option<&'a str>,
    pub before: Option<(i64, &'a str)>,
    pub limit: i32,
}

pub(crate) struct Window<'a> {
    pub after: i64,
    pub snapshot: i64,
    pub include: &'a [&'static str],
    pub start: Option<Key>,
    pub stop: Option<Key>,
    pub backward: bool,
}

pub(crate) struct History {
    client: Client,
    _connection: AbortOnDropHandle<Result<(), tokio_postgres::Error>>,
    _permit: SemaphorePermit<'static>,
    namespace: String,
}

fn settings() -> anyhow::Result<(Config, String)> {
    let read = |name| env::var(name).ok().filter(|value| !value.trim().is_empty());
    let (Some(url), Some(namespace)) = (read("COS_DATABASE_URL"), read("COS_RECORDING_NAMESPACE"))
    else {
        return Err(anyhow!(
            "Set COS_DATABASE_URL and COS_RECORDING_NAMESPACE for the service."
        ));
    };
    Ok((url.parse()?, namespace))
}

async fn within<T>(limit: Duration, work: impl Future<Output = Answer<T>>) -> Answer<T> {
    timeout(limit, work).await.unwrap_or_else(|_| {
        Err(Failure::Unavailable(anyhow!(
            "The database gave no result in time."
        )))
    })
}

pub(crate) async fn reading<T>(work: impl Future<Output = Answer<T>>) -> Answer<T> {
    within(READ, work).await
}

impl History {
    async fn open(limit: Duration) -> Answer<Self> {
        let (mut config, namespace) = settings().map_err(Failure::Unavailable)?;
        let permit = CONNECTIONS.acquire().await?;
        let options = config.get_options().unwrap_or_default();
        let options = format!("{options} -c statement_timeout={}", limit.as_millis());
        let (client, connection) = config.options(options).connect(NoTls).await?;
        Ok(Self {
            client,
            _connection: AbortOnDropHandle::new(tokio::spawn(connection)),
            _permit: permit,
            namespace,
        })
    }

    pub async fn snapshot() -> Answer<Self> {
        let history = Self::open(READ).await?;
        history
            .client
            .batch_execute("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY")
            .await?;
        Ok(history)
    }

    async fn rows<T: DeserializeOwned>(
        &self,
        query: &str,
        values: &[&(dyn ToSql + Sync)],
    ) -> Answer<Vec<T>> {
        let query = format!("SELECT to_json(item)::text FROM ({query}) AS item");
        let mut rows = Vec::new();
        for row in self.client.query(&query, values).await? {
            rows.push(serde_json::from_str(row.try_get(0)?)?);
        }
        Ok(rows)
    }

    pub async fn sessions(&self, search: &Search<'_>) -> Answer<Vec<Found>> {
        self.rows(
            SESSIONS,
            &[
                &self.namespace,
                &search.query,
                &search.conversation,
                &search.workstream,
                &search.before.map(|(updated, _)| updated),
                &search.before.map(|(_, session)| session),
                &search.limit,
            ],
        )
        .await
    }

    pub async fn empty(&self) -> Answer<bool> {
        Ok(self.totals().await?.is_none_or(|totals| totals.total == 0))
    }

    async fn totals(&self) -> Answer<Option<Totals>> {
        Ok(self.rows(TOTALS, &[&self.namespace]).await?.pop())
    }

    pub async fn summary(&self, session: &str) -> Answer<Option<Summary>> {
        Ok(self
            .rows(SUMMARY, &[&self.namespace, &session])
            .await?
            .pop())
    }

    pub async fn timeline(&self, session: &str, window: &Window<'_>) -> Answer<Vec<Entry>> {
        self.rows(
            TIMELINE,
            &[
                &self.namespace,
                &session,
                &window.after,
                &window.snapshot,
                &window.include,
                &window.start.map(|key| key.0),
                &window.start.map(|key| key.1),
                &window.stop.map(|key| key.0),
                &window.stop.map(|key| key.1),
                &window.backward,
                &501i32,
            ],
        )
        .await
    }

    pub async fn detail(&self, session: &str, place: i64) -> Answer<Option<Detail>> {
        Ok(self
            .rows(EVENT, &[&self.namespace, &session, &place])
            .await?
            .pop())
    }

    pub async fn asset(&self, digest: &str) -> Answer<Option<(Vec<u8>, String)>> {
        let Some(row) = self
            .client
            .query_opt(ASSET, &[&self.namespace, &digest])
            .await?
        else {
            return Ok(None);
        };
        Ok(Some((row.try_get("content")?, row.try_get("mime")?)))
    }
}

pub(crate) fn plain(value: &Value) -> String {
    value
        .as_str()
        .map_or_else(|| value.to_string(), str::to_owned)
}

pub(crate) fn flat(text: &str, limit: usize) -> String {
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if text.chars().count() <= limit {
        return text;
    }
    text.chars().take(limit - 1).chain(['…']).collect()
}

pub(crate) fn outcome(status: &str) -> &'static str {
    match status {
        "ok" | "running" | "completed" => "ok",
        _ => "error",
    }
}

pub(crate) fn attribution(event: &Detail) -> &'static str {
    match event.attribution.as_deref() {
        Some("claim") => "workstream",
        Some(_) => "request_id",
        None => "unattributed",
    }
}

fn headline(event: &Detail) -> String {
    event.args["cmd"]
        .as_str()
        .map_or_else(|| event.args.to_string(), str::to_owned)
}

fn stored(text: &str, limit: usize) -> Value {
    let chars = text.chars().count();
    let shown: String = text.chars().take(limit).collect();
    json!({"text":shown,"truncated":chars > limit,"chars":chars})
}

fn summary_view(summary: &Summary) -> Value {
    json!({"id":summary.session_id,"title":summary.title,"conversationId":summary.conversation_id,
        "chatIds":summary.conversations,"startedAt":summary.first_occurred_us / 1000,
        "updatedAt":summary.last_occurred_us / 1000,"endedAt":summary.ended_us.map(|at| at / 1000),
        "events":summary.events,"userMessages":summary.user_messages,"toolCalls":summary.tool_calls,
        "errors":summary.errors,"estimatedTokens":summary.estimated_tokens,
        "contextTokens":summary.estimated_tokens,"autoCompactTriggeredAt":null,"lastHandoffId":null,
        "lastHandoffAt":null,"lastTurnOutcome":null,"agents":[],"origin":null})
}

fn event_view(event: &Detail) -> Value {
    let mut view = json!({"seq":event.sequence,"time":event.occurred_us / 1000,
        "source":if event.source == "conversation" {"app"} else {"mcp"},
        "conversationId":event.conversation_id});
    if let Some(turn) = &event.turn_id {
        view["turnId"] = json!(turn);
    }
    match event.kind {
        Kind::User | Kind::Assistant => {
            let user = event.kind == Kind::User;
            view["kind"] = json!(event.tool);
            view["message"] = stored(
                &plain(&event.result["text"]),
                if user { 256_000 } else { 12_000 },
            );
            view["messageId"] = json!(event.message_id);
            if let Some(origin) = event.origin {
                view["origin"] = json!(origin);
            }
            if !user {
                view["final"] = json!(event.complete);
                view["state"] = json!(if event.complete { "final" } else { "streaming" });
            }
        }
        Kind::Sends => {
            view["kind"] = json!(if event.failed { "chat_error" } else { "note" });
            let text = format!("Send {}: {}", event.status, event.result["outcome"]);
            view["message"] = stored(&text, 8_000);
        }
        Kind::Tools => {
            let method = attribution(event);
            let outcome = outcome(&event.status);
            let assets: Vec<_> = event
                .assets
                .iter()
                .map(|asset| json!({"id":asset.digest,"mimeType":asset.mime,"bytes":asset.size}))
                .collect();
            let kind = match event.tool.as_str() {
                "exec_command" | "exec" => "run",
                "write_stdin" => "process",
                "read" => "read",
                "observe" => "screen",
                "computer" => "input",
                "session" => "session",
                "agents" => "agent",
                _ => "other",
            };
            view["kind"] = json!("tool_call");
            view["call"] = json!({"callId":event.id,"tool":event.tool,"attribution":method,
                "attributionMethod":method,"requestId":event.request_id,
                "conversationId":event.conversation_id,"workstreamId":event.workstream,
                "args":stored(&event.args.to_string(), 8_000),
                "result":stored(&event.result.to_string(), 8_000),
                "outcome":outcome,"durationMs":event.duration_ms,
                "summary":{"title":flat(&headline(event), 600),"kind":kind,
                    "tone":if outcome == "ok" {"good"} else {"bad"}},
                "assets":assets,"nested":event.parent_id.is_some()});
        }
    }
    view
}

fn identified(id: &str) -> Answer<()> {
    if (8..=64).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_digit() || b.is_ascii_lowercase() || b == b'-')
    {
        return Ok(());
    }
    Err(Failure::Refused("Invalid session ID.".into()))
}

fn bounded(limit: Option<i32>, default: i32, most: i32) -> Answer<i32> {
    let limit = limit.unwrap_or(default);
    if (1..=most).contains(&limit) {
        return Ok(limit);
    }
    Err(Failure::Refused(format!(
        "Use a limit between 1 and {most}."
    )))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Listing {
    updated_at: Option<i64>,
    id: Option<String>,
    limit: Option<i32>,
    query: Option<String>,
    conversation_id: Option<String>,
    workstream: Option<String>,
}

pub(crate) async fn list(input: Listing, limits: &SessionSettings) -> Answer<Value> {
    let limit = bounded(input.limit, 60, 60)?;
    let before = match (input.updated_at, input.id.as_deref()) {
        (Some(updated), Some(id)) => {
            identified(id)?;
            Some((updated, id))
        }
        (None, None) => None,
        _ => return Err(Failure::Refused("Use updatedAt together with id.".into())),
    };
    let query = input.query.as_deref().map(str::trim);
    let search = Search {
        query: query.filter(|query| !query.is_empty()),
        conversation: input.conversation_id.as_deref(),
        workstream: input.workstream.as_deref(),
        before,
        limit: limit + 1,
    };
    let (mut found, totals) = reading(async {
        let history = History::snapshot().await?;
        Ok((history.sessions(&search).await?, history.totals().await?))
    })
    .await?;
    let more = found.len() > limit as usize;
    found.truncate(limit as usize);
    let next = found.last().filter(|_| more).map(|last| {
        json!({"updatedAt":last.summary.last_occurred_us / 1000,"id":last.summary.session_id})
    });
    let (advisory, most) = (
        i64::from(limits.advisory_tokens),
        i64::from(limits.limit_tokens),
    );
    let pressure: Vec<_> = found
        .iter()
        .map(|item| {
            let estimated = item.summary.estimated_tokens;
            let level = if estimated >= most {
                "huge"
            } else if estimated >= advisory {
                "large"
            } else {
                "ok"
            };
            json!({"id":item.summary.session_id,"estimated":estimated,"advisory":advisory,
                "limit":most,"level":level})
        })
        .collect();
    let sessions: Vec<_> = found
        .iter()
        .map(|item| summary_view(&item.summary))
        .collect();
    Ok(
        json!({"sessions":sessions,"nextCursor":next,"pressure":pressure,
        "total":totals.as_ref().map_or(0, |totals| totals.total),
        "activeId":totals.and_then(|totals| totals.active)}),
    )
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Page {
    id: String,
    from: Option<i64>,
    limit: Option<i32>,
}

pub(crate) async fn page(input: Page) -> Answer<Option<Value>> {
    identified(&input.id)?;
    let limit = bounded(input.limit, 160, 1000)?;
    if input.from.is_some_and(|from| from < 0) {
        return Err(Failure::Refused("Use a sequence of zero or more.".into()));
    }
    reading(async {
        let history = History::snapshot().await?;
        let Some(summary) = history.summary(&input.id).await? else {
            return Ok(None);
        };
        let none: Option<i64> = None;
        let kinds: Option<Vec<String>> = None;
        let events: Vec<Detail> = history
            .rows(
                EVENTS,
                &[
                    &history.namespace,
                    &input.id,
                    &input.from,
                    &none,
                    &kinds,
                    &limit,
                ],
            )
            .await?;
        let next = events
            .iter()
            .map(|event| event.sequence + 1)
            .max()
            .or(input.from)
            .unwrap_or(0);
        let views: Vec<_> = events.iter().map(event_view).collect();
        Ok(Some(
            json!({"summary":summary_view(&summary),"events":views,"total":summary.events,
            "nextFrom":next}),
        ))
    })
    .await
}

pub(crate) async fn remove(id: &str) -> Answer<bool> {
    identified(id)?;
    reading(async {
        let history = History::open(READ).await?;
        let none: Vec<String> = Vec::new();
        let row = history
            .client
            .query_one(
                "SELECT recording_remove($1::text, $2::text[], $3::text[])",
                &[&history.namespace, &vec![id], &none],
            )
            .await?;
        Ok(row.try_get::<_, i64>(0)? > 0)
    })
    .await
    .map_err(|failure| match failure {
        Failure::Unavailable(error) => Failure::Unavailable(
            error.context("The deletion is not confirmed. Read the recording or delete it again: Session not found shows that it is gone"),
        ),
        refused => refused,
    })
}

pub(crate) async fn asset(digest: &str) -> Answer<Option<(Vec<u8>, String)>> {
    reading(async { History::snapshot().await?.asset(digest).await }).await
}

impl App {
    pub(crate) fn retain_history(self: &Arc<Self>) {
        if env::var_os("COS_DATABASE_URL").is_none() {
            return;
        }
        let app = self.clone();
        self.recording.tasks.spawn(async move {
            let mut period = interval(PERIOD);
            loop {
                let sweep = async {
                    period.tick().await;
                    within(SWEEP, app.sweep()).await
                };
                tokio::select! {
                    _ = app.shutdown.cancelled() => break,
                    result = sweep => if let Err(error) = result {
                        app.log(&format!("Recording retention failed. {error}"));
                    }
                }
            }
        });
    }

    async fn sweep(&self) -> Answer<()> {
        let config = self.config();
        let days = i64::from(config.sessions.retain_days);
        if days == 0 {
            return Ok(());
        }
        let held: Vec<String> = self
            .store
            .workstreams(&config)
            .map_err(Failure::Unavailable)?
            .iter()
            .filter(|row| row["released"] == false)
            .filter_map(|row| row["id"].as_str().map(str::to_owned))
            .collect();
        let history = History::open(SWEEP).await?;
        history
            .client
            .query_one(
                "SELECT recording_retain($1::text, $2::bigint, $3::text[])",
                &[&history.namespace, &(now() as i64 - days * DAY), &held],
            )
            .await?;
        Ok(())
    }
}
