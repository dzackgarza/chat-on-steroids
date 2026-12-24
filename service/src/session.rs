use crate::{
    App,
    history::{
        Answer, Entry, Failure, Found, History, Key, Kind, Search, Summary, Window, attribution,
        flat, outcome, plain, reading,
    },
};
use base64::{
    Engine,
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
};
use chrono::DateTime;
use rmcp::model::{CallToolResult, ContentBlock};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

const ROWS: usize = 30;
const FOUND: usize = 12_000;
const BODY: usize = 15_000;
const CURSOR: usize = 8_000;
const EVERYTHING: [Include; 5] = [
    Include::User,
    Include::Assistant,
    Include::Tools,
    Include::Errors,
    Include::Agents,
];

#[derive(Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
enum Action {
    Search,
    Read,
}

#[derive(Clone, Copy, Deserialize, JsonSchema, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Include {
    User,
    Assistant,
    Tools,
    Errors,
    Agents,
}

impl Include {
    fn name(self) -> &'static str {
        match self {
            Self::User => "user",
            Self::Assistant => "assistant",
            Self::Tools => "tools",
            Self::Errors => "errors",
            Self::Agents => "agents",
        }
    }
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct Session {
    #[schemars(description = "search discovers recordings; read inspects one explicit recording.")]
    action: Action,
    #[schemars(
        length(max = 500),
        description = "search only. Omit to list the 30 newest recordings."
    )]
    query: Option<String>,
    #[schemars(
        length(min = 8, max = 64),
        description = "read only. Exact id returned by search."
    )]
    session_id: Option<String>,
    #[schemars(
        length(min = 1, max = 5),
        description = "read only. Defaults to user, assistant, tools, errors and agents."
    )]
    include: Option<Vec<Include>>,
    #[schemars(
        length(max = 16),
        regex(pattern = "^[Tt][0-9A-Za-z]+$"),
        description = "read only. Expand one short session-local tool reference such as T2F."
    )]
    tool_call: Option<String>,
    #[schemars(
        length(min = 1, max = CURSOR),
        description = "Opaque continuation, older-history, search-result or update checkpoint returned by this tool."
    )]
    cursor: Option<String>,
}

#[derive(Clone, Deserialize, Serialize)]
struct Open {
    id: String,
    bytes: usize,
    hash: String,
}

#[derive(Clone, Deserialize, Serialize)]
struct Range {
    session: String,
    after: Option<i64>,
    start: Option<Key>,
    offset: usize,
    stop: Option<Key>,
    snapshot: i64,
    include: Vec<Include>,
    older: Option<Key>,
    open: Vec<Open>,
}

#[derive(Clone, Deserialize, Serialize)]
struct Checkpoint {
    session: String,
    after: i64,
    include: Vec<Include>,
    open: Vec<Open>,
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
enum Cursor {
    Search {
        query: Option<String>,
        updated: i64,
        session: String,
    },
    Older {
        session: String,
        before: Key,
        snapshot: i64,
        include: Vec<Include>,
    },
    Range(Range),
    Update(Checkpoint),
    Detail {
        session: String,
        place: i64,
        offset: usize,
        hash: String,
    },
}

impl Cursor {
    fn encode(&self) -> Answer<String> {
        Ok(URL_SAFE_NO_PAD.encode(serde_json::to_vec(self)?))
    }

    fn decode(text: &str) -> Option<Self> {
        serde_json::from_slice(&URL_SAFE_NO_PAD.decode(text).ok()?).ok()
    }
}

fn refused<T>(text: impl Into<String>) -> Answer<T> {
    Err(Failure::Refused(text.into()))
}

fn stamp(us: i64, format: &str) -> String {
    DateTime::from_timestamp_micros(us)
        .unwrap_or_default()
        .format(format)
        .to_string()
}

fn date(us: i64) -> String {
    stamp(us, "%Y-%m-%d %H:%M:%S%.3f UTC")
}

fn hash(text: &str) -> String {
    format!("{:x}", Sha256::digest(text))[..16].to_owned()
}

fn reference(mut place: i64) -> String {
    let mut digits = Vec::new();
    while place > 0 {
        digits.extend(char::from_digit((place % 36) as u32, 36));
        place /= 36;
    }
    digits.iter().rev().fold(String::from("T"), |text, digit| {
        text + &digit.to_ascii_uppercase().to_string()
    })
}

fn place(reference: &str) -> Option<i64> {
    let digits = reference.strip_prefix(['T', 't'])?;
    if !digits.bytes().all(|b| b.is_ascii_alphanumeric()) {
        return None;
    }
    i64::from_str_radix(digits, 36)
        .ok()
        .filter(|place| *place > 0)
}

fn counts(summary: &Summary) -> String {
    format!(
        "{} user · {} tools · {} events · {} errors",
        summary.user_messages, summary.tool_calls, summary.events, summary.errors
    )
}

fn state(summary: &Summary) -> &'static str {
    if summary.ended_us.is_some() {
        "ended"
    } else {
        "active"
    }
}

fn header(summary: &Summary) -> String {
    format!(
        "Session: {}\nTitle: {}\nStarted: {}\nUpdated: {}\nState: {}\nRecorded: {}",
        summary.session_id,
        summary.title,
        date(summary.first_occurred_us),
        date(summary.last_occurred_us),
        state(summary),
        counts(summary)
    )
}

impl Session {
    fn check(&self) -> Answer<()> {
        let length = |text: &Option<String>| text.as_ref().map(|text| text.chars().count());
        if length(&self.query).is_some_and(|n| n > 500) {
            return refused("query accepts at most 500 characters");
        }
        if length(&self.session_id).is_some_and(|n| !(8..=64).contains(&n)) {
            return refused("session_id has 8 to 64 characters");
        }
        if length(&self.cursor).is_some_and(|n| !(1..=CURSOR).contains(&n)) {
            return refused("cursor has 1 to 8000 characters");
        }
        if matches!(self.action, Action::Search) {
            for (field, given) in [
                ("session_id", self.session_id.is_some()),
                ("include", self.include.is_some()),
                ("tool_call", self.tool_call.is_some()),
            ] {
                if given {
                    return refused(format!("{field} is only valid with action=read"));
                }
            }
            if self.cursor.is_some() && self.query.is_some() {
                return refused("A search continuation cursor already contains its query");
            }
            return Ok(());
        }
        if self.query.is_some() {
            return refused("query is only valid with action=search");
        }
        if self.cursor.is_some() && (self.include.is_some() || self.tool_call.is_some()) {
            return refused(
                "A read cursor already contains its filters and mode; do not combine it with include or tool_call",
            );
        }
        if self.tool_call.is_some() && self.include.is_some() {
            return refused("include cannot be combined with tool_call");
        }
        if let Some(include) = &self.include {
            if include.is_empty() {
                return refused("include needs at least one entry");
            }
            if (1..include.len()).any(|at| include[..at].contains(&include[at])) {
                return refused("include entries must be unique");
            }
        }
        Ok(())
    }
}

pub(crate) async fn answer(app: &App, input: Session) -> CallToolResult {
    if !app.config().recording() {
        return CallToolResult::error(vec![ContentBlock::text(
            "FEATURE_DISABLED: Session recording is switched off in Chat On Steroids. Ask the user to enable \"Record sessions\" in the app, then try again.",
        )]);
    }
    let status = app.recording.status();
    let result = async {
        input.check()?;
        reading(async {
            let history = History::snapshot().await?;
            match input.action {
                Action::Search => search(&history, input.query, input.cursor).await,
                Action::Read => {
                    let Some(session) = input.session_id else {
                        return refused("session_id is required with action=read");
                    };
                    let Some(summary) = history.summary(&session).await? else {
                        return refused(format!("Recorded session {session} does not exist."));
                    };
                    let reader = Reader { history, summary };
                    match input.tool_call {
                        Some(call) => match place(&call) {
                            Some(place) => reader.detail(place, 0, None).await,
                            None => {
                                refused(format!("Invalid session-local tool reference {call}."))
                            }
                        },
                        None => reader.read(input.include, input.cursor).await,
                    }
                }
            }
        })
        .await
    }
    .await;
    match result {
        Ok((text, images)) => {
            let text = format!("{}\nrecording_status: {status}", text.trim_end());
            CallToolResult::success([vec![ContentBlock::text(text)], images].concat())
        }
        Err(error) => CallToolResult::error(vec![ContentBlock::text(error.to_string())]),
    }
}

type Reply = Answer<(String, Vec<ContentBlock>)>;

fn row(found: &Found) -> Answer<String> {
    let summary = &found.summary;
    let mut row = format!(
        "{}  {}  {}\n  {}\n  {}",
        summary.session_id,
        date(summary.last_occurred_us),
        state(summary),
        flat(&summary.title, 180),
        counts(summary)
    );
    if let Some(matches) = &found.matches {
        let matches: Vec<_> = matches
            .iter()
            .map(|(kind, count)| format!("{kind} {count}"))
            .collect();
        row += &format!("\n  matches: {}", matches.join(" · "));
    }
    if let Some(anchor) = found.anchor {
        let cursor = Cursor::Range(Range {
            session: summary.session_id.clone(),
            after: None,
            start: Some(anchor),
            offset: 0,
            stop: None,
            snapshot: summary.latest,
            include: EVERYTHING.to_vec(),
            older: Some(anchor),
            open: Vec::new(),
        });
        row += &format!("\n  read_cursor: {}", cursor.encode()?);
    }
    Ok(row)
}

async fn search(history: &History, query: Option<String>, cursor: Option<String>) -> Reply {
    let mut query = query
        .map(|query| query.trim().to_owned())
        .filter(|query| !query.is_empty());
    let mut before = None;
    if let Some(cursor) = &cursor {
        let Some(Cursor::Search {
            query: kept,
            updated,
            session,
        }) = Cursor::decode(cursor)
        else {
            return refused("Invalid session search cursor. Start a new search.");
        };
        query = kept;
        before = Some((updated, session));
    }
    let found = history
        .sessions(&Search {
            query: query.as_deref(),
            before: before
                .as_ref()
                .map(|(updated, session)| (*updated, session.as_str())),
            limit: ROWS as i32 + 1,
            ..Search::default()
        })
        .await?;
    if found.is_empty() {
        if cursor.is_some() {
            return Ok((
                "No older recorded sessions remain.\nsearch_complete: true".into(),
                Vec::new(),
            ));
        }
        if history.empty().await? {
            return Ok((
                "No recorded sessions exist on this machine yet.".into(),
                Vec::new(),
            ));
        }
    }
    let room = FOUND - 900 - 5 * query.as_ref().map_or(0, String::len).min(2000);
    let mut rows = Vec::new();
    let mut used = 0;
    for item in found.iter().take(ROWS) {
        let row = row(item)?;
        if !rows.is_empty() && used + row.len() > room {
            break;
        }
        used += row.len() + 2;
        rows.push(row);
    }
    let complete = rows.len() == found.len();
    let heading = match &query {
        Some(query) => format!(
            "Recorded-session matches for {} — newest sessions first",
            serde_json::to_string(query)?
        ),
        None => "Recorded sessions — newest first".into(),
    };
    let body = if rows.is_empty() {
        "No matches in the recorded sessions.".into()
    } else {
        rows.join("\n\n")
    };
    let mut text = format!(
        "{heading}\n\n{body}\n\nsessions_returned: {}\nsearch_complete: {complete}",
        rows.len()
    );
    if !complete {
        let last = &found[rows.len() - 1].summary;
        let next = Cursor::Search {
            query,
            updated: last.last_occurred_us / 1000,
            session: last.session_id.clone(),
        };
        text += &format!("\nnext_cursor: {}", next.encode()?);
    }
    Ok((text, Vec::new()))
}

struct Reader {
    history: History,
    summary: Summary,
}

impl Reader {
    async fn read(self, include: Option<Vec<Include>>, cursor: Option<String>) -> Reply {
        let Some(cursor) = cursor else {
            let include = include.unwrap_or(EVERYTHING.to_vec());
            return self.latest(None, self.summary.latest, include).await;
        };
        let Some(cursor) = Cursor::decode(&cursor) else {
            return refused("Invalid session read cursor. Start a new read.");
        };
        let session = match &cursor {
            Cursor::Search { .. } => {
                return refused("Invalid session read cursor. Start a new read.");
            }
            Cursor::Older { session, .. } | Cursor::Detail { session, .. } => session,
            Cursor::Range(range) => &range.session,
            Cursor::Update(checkpoint) => &checkpoint.session,
        };
        if *session != self.summary.session_id {
            return refused("This cursor belongs to another recorded session.");
        }
        match cursor {
            Cursor::Older {
                before,
                snapshot,
                include,
                ..
            } => self.latest(Some(before), snapshot, include).await,
            Cursor::Detail {
                place,
                offset,
                hash,
                ..
            } => self.detail(place, offset, Some(hash)).await,
            Cursor::Update(checkpoint) => self.update(checkpoint).await,
            Cursor::Range(range) => self.range(range).await,
            Cursor::Search { .. } => refused("Invalid session read cursor. Start a new read."),
        }
    }

    async fn entries(&self, range: &Range, backward: bool) -> Answer<Vec<Entry>> {
        let include: Vec<_> = range.include.iter().map(|kind| kind.name()).collect();
        self.history
            .timeline(
                &range.session,
                &Window {
                    after: range.after.unwrap_or(0),
                    snapshot: range.snapshot,
                    include: &include,
                    start: range.start,
                    stop: range.stop,
                    backward,
                },
            )
            .await
    }

    async fn latest(&self, stop: Option<Key>, snapshot: i64, include: Vec<Include>) -> Reply {
        let mut range = Range {
            session: self.summary.session_id.clone(),
            after: None,
            start: None,
            offset: 0,
            stop,
            snapshot,
            include,
            older: None,
            open: Vec::new(),
        };
        let mut entries = self.entries(&range, true).await?;
        if entries.is_empty() {
            if stop.is_some() {
                return self.note("Beginning of recorded history reached.");
            }
            return self.settled(
                "No recorded entries match the selected categories.",
                Checkpoint {
                    session: range.session,
                    after: snapshot,
                    include: range.include,
                    open: Vec::new(),
                },
            );
        }
        let mut used = 0;
        let mut taken = 0;
        for entry in &entries {
            used += item(entry, &[], false).map_or(0, |(_, text)| text.len() + 2);
            if taken > 0 && used > BODY {
                break;
            }
            taken += 1;
        }
        let more = taken < entries.len() || entries[taken - 1].more;
        entries.truncate(taken);
        entries.reverse();
        range.start = Some(entries[0].key());
        range.older = range.start.filter(|_| more);
        self.render(range, &entries, false)
    }

    async fn update(&self, checkpoint: Checkpoint) -> Reply {
        let after = checkpoint.after;
        let snapshot = self.summary.latest;
        if snapshot <= after {
            return self.settled(
                &format!("No new recorded activity since checkpoint #{after}."),
                checkpoint,
            );
        }
        let range = Range {
            session: checkpoint.session.clone(),
            after: Some(after),
            start: None,
            offset: 0,
            stop: None,
            snapshot,
            include: checkpoint.include.clone(),
            older: None,
            open: checkpoint.open.clone(),
        };
        let entries = self.entries(&range, false).await?;
        if entries.is_empty() {
            return self.settled(
                &format!("No new selected activity since checkpoint #{after}."),
                Checkpoint {
                    after: snapshot,
                    ..checkpoint
                },
            );
        }
        self.render(range, &entries, entries[entries.len() - 1].more)
    }

    async fn range(&self, range: Range) -> Reply {
        let entries = self.entries(&range, false).await?;
        let first = entries.first().map(Entry::key);
        if range.offset > 0 && first != range.start {
            return refused(
                "This read cursor is stale because the recorded snapshot changed. Start a new read.",
            );
        }
        let more = entries.last().is_some_and(|entry| entry.more);
        self.render(range, &entries, more)
    }

    fn note(&self, text: &str) -> Reply {
        Ok((format!("{}\n\n{text}", header(&self.summary)), Vec::new()))
    }

    fn settled(&self, text: &str, checkpoint: Checkpoint) -> Reply {
        let cursor = Cursor::Update(checkpoint).encode()?;
        let text = format!(
            "{}\n\n{text}\n\ncaught_up: true\nupdate_cursor: {cursor}",
            header(&self.summary)
        );
        Ok((text, Vec::new()))
    }

    fn render(&self, mut range: Range, entries: &[Entry], more: bool) -> Reply {
        let updating = range.after.is_some();
        let heading = match (range.after, range.stop) {
            (Some(after), _) => format!("Session update after checkpoint #{after}"),
            (None, None) => "Latest recorded context".into(),
            (None, Some(_)) => "Recorded context".into(),
        };
        let mut body = String::new();
        let mut next = None;
        for entry in entries {
            if let Some((label, text)) = item(entry, &range.open, updating) {
                let gap = if body.is_empty() { "" } else { "\n\n" };
                let mark = if range.offset > 0 {
                    format!("[continuation of {label}]\n")
                } else {
                    String::new()
                };
                let Some(rest) = text.get(range.offset..) else {
                    return refused(
                        "This read cursor points past the recorded entry. Start a new read.",
                    );
                };
                let room = BODY.saturating_sub(body.len() + gap.len() + mark.len());
                if rest.len() > room {
                    let take = rest.floor_char_boundary(room);
                    if take > 0 {
                        body.extend([gap, &mark, &rest[..take]]);
                    }
                    next = Some((entry.key(), range.offset + take));
                    break;
                }
                body.extend([gap, &mark, rest]);
            }
            range.offset = 0;
            follow(&mut range.open, entry);
        }
        if next.is_none()
            && more
            && let Some(last) = entries.last()
        {
            next = Some((Key(last.key().0, last.place + 1), 0));
        }
        if body.is_empty() {
            body.push_str("(no selected entries)");
        }
        let footer = if let Some((start, offset)) = next {
            range.start = Some(start);
            range.offset = offset;
            let cursor = Cursor::Range(range).encode()?;
            format!("caught_up: false\ncontinuation_cursor: {cursor}")
        } else {
            let mut footer = Vec::new();
            if let Some(before) = range.older {
                let cursor = Cursor::Older {
                    session: range.session.clone(),
                    before,
                    snapshot: range.snapshot,
                    include: range.include.clone(),
                };
                footer.push(format!("older_cursor: {}", cursor.encode()?));
            }
            if range.stop.is_none() {
                let cursor = Cursor::Update(Checkpoint {
                    session: range.session,
                    after: range.snapshot,
                    include: range.include,
                    open: range.open,
                });
                footer.push(format!(
                    "caught_up: true\nupdate_cursor: {}",
                    cursor.encode()?
                ));
            }
            footer.join("\n")
        };
        let text = format!(
            "{}\n\n{heading}\n\n{body}\n\n{footer}",
            header(&self.summary)
        );
        Ok((text, Vec::new()))
    }

    async fn detail(&self, place: i64, offset: usize, expected: Option<String>) -> Reply {
        let session = &self.summary.session_id;
        let reference = reference(place);
        let event = self
            .history
            .detail(session, place)
            .await?
            .filter(|event| event.kind == Kind::Tools && event.tool != "session");
        let Some(event) = event else {
            return refused(format!(
                "{reference} is not a recorded tool call in session {session}."
            ));
        };
        let args = event.args.to_string();
        let result = event.result.to_string();
        let whole = format!(
            "{reference} — {}\nTime: {}\nOutcome: {}\nDuration: {} ms\nAttribution: {}\n\nArguments ({} chars):\n{args}\n\nResult ({} chars):\n{result}",
            event.tool,
            date(event.occurred_us),
            outcome(&event.status),
            event.duration_ms,
            attribution(&event),
            args.chars().count(),
            result.chars().count()
        );
        let hash = hash(&whole);
        if expected.is_some_and(|expected| expected != hash) {
            return refused(
                "This tool-detail cursor is stale because the recorded call changed. Start the detail read again.",
            );
        }
        let Some(rest) = whole.get(offset..) else {
            return refused("This tool-detail cursor points past the recorded call.");
        };
        let take = rest.floor_char_boundary(BODY);
        let mark = if offset > 0 {
            format!("[continuation of {reference} {}]\n", event.tool)
        } else {
            String::new()
        };
        let page = format!("{mark}{}", &rest[..take]);
        if take < rest.len() {
            let cursor = Cursor::Detail {
                session: session.clone(),
                place,
                offset: offset + take,
                hash,
            };
            let text = format!(
                "{page}\n\ncaught_up: false\ncontinuation_cursor: {}",
                cursor.encode()?
            );
            return Ok((text, Vec::new()));
        }
        let mut images = Vec::new();
        for asset in &event.assets {
            if let Some((content, _)) = self.history.asset(&asset.digest).await? {
                images.push(ContentBlock::image(
                    STANDARD.encode(content),
                    asset.mime.clone(),
                ));
            }
        }
        Ok((format!("{page}\n\ncaught_up: true"), images))
    }
}

fn follow(open: &mut Vec<Open>, entry: &Entry) {
    let Some(id) = &entry.message_id else {
        return;
    };
    if entry.kind != Kind::Assistant || entry.status == "conflict" {
        return;
    }
    open.retain(|item| item.id != *id);
    if entry.complete {
        return;
    }
    let text = entry.text();
    open.push(Open {
        id: id.clone(),
        bytes: text.len(),
        hash: hash(&text),
    });
    if open.len() > 4 {
        open.remove(0);
    }
}

fn item(entry: &Entry, open: &[Open], updating: bool) -> Option<(String, String)> {
    let when = stamp(entry.key().0, "%H:%M:%S");
    let text = entry.text();
    let conflict = entry.status == "conflict";
    let mark = if conflict { " [conflict]" } else { "" };
    Some(match entry.kind {
        Kind::User => ("USER message".into(), format!("{when} USER{mark}\n{text}")),
        Kind::Assistant => {
            let known = open
                .iter()
                .find(|item| Some(&item.id) == entry.message_id.as_ref())
                .filter(|_| updating && !conflict);
            let Some(known) = known else {
                let state = if entry.complete { "" } else { " [unfinished]" };
                return Some((
                    "ASSISTANT message".into(),
                    format!("{when} ASSISTANT{state}{mark}\n{text}"),
                ));
            };
            let state = if entry.complete {
                "[final]"
            } else {
                "[unfinished]"
            };
            let kept = text
                .get(..known.bytes)
                .is_some_and(|start| hash(start) == known.hash);
            if !kept {
                return Some((
                    "ASSISTANT replacement".into(),
                    format!(
                        "{when} ASSISTANT REPLACED {state}\nDiscard the previously read unfinished version of this message.\n\n{text}"
                    ),
                ));
            }
            let suffix = &text[known.bytes..];
            if suffix.is_empty() {
                if !entry.complete {
                    return None;
                }
                return Some((
                    "ASSISTANT finalization".into(),
                    format!("{when} ASSISTANT finalized with no textual changes."),
                ));
            }
            (
                "ASSISTANT continuation".into(),
                format!("{when} ASSISTANT CONTINUED {state}\n{suffix}"),
            )
        }
        Kind::Tools => {
            let label = format!("{} {}", reference(entry.place), entry.tool);
            let text = format!(
                "{when} {label} {} · {} ms\n{}",
                outcome(&entry.status).to_uppercase(),
                entry.duration_ms,
                flat(&plain(&entry.body), 600)
            );
            (label, text)
        }
        Kind::Sends => (
            "error".into(),
            format!("{when} ERROR\nSend {}: {text}", entry.status),
        ),
    })
}
