use crate::{App, code, config::Config, isolation, recording::Event, session, store::Claim};
use anyhow::{Context, Result, ensure};
use axum::{
    Json, Router,
    body::{Body, to_bytes},
    extract::Request,
    http::{HeaderMap, StatusCode, header, request::Parts, uri::Authority},
    response::{IntoResponse, Response},
};
use parking_lot::RwLock;
use rmcp::{
    ErrorData, RoleServer, ServerHandler,
    handler::server::{
        tool::{ToolCallContext, ToolRouter},
        wrapper::Parameters,
    },
    model::{
        CallToolRequestParams, CallToolResponse, CallToolResult, ContentBlock, Implementation,
        ListToolsResult, PaginatedRequestParams, ServerCapabilities, ServerConfig, Tool,
    },
    service::RequestContext,
    tool, tool_router,
    transport::streamable_http_server::{
        StreamableHttpServerConfig, StreamableHttpService, session::never::NeverSessionManager,
    },
};
use schemars::JsonSchema;
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    io::{BufRead, BufReader, Read},
    path::{Path, PathBuf},
    sync::{
        Arc, OnceLock,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};
use subtle::ConstantTimeEq;
use tokio_util::sync::CancellationToken;

const MAX_BODY: usize = 8 * 1024 * 1024;
const MAX_READ: usize = 512 * 1024;
const PRM: &str = "/.well-known/oauth-protected-resource";

#[derive(Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
enum Action {
    Start,
    Continue,
    Done,
    Receipts,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct Workstream {
    action: Action,
    #[schemars(regex(pattern = "^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$"))]
    workstream: String,
    path: Option<String>,
    #[schemars(
        description = "For start or continue, generate 32 random bytes and encode as unpadded URL-safe base64. Keep this key private. Repeat the same request with it to recover a lost claim."
    )]
    registration_key: Option<String>,
    workstream_id: Option<String>,
    #[schemars(length(max = 4000))]
    statement: Option<String>,
    operation_id: Option<String>,
    #[schemars(
        description = "For receipts with an operation_id, start at this byte offset. Use next_cursor from the previous page or zero for the first page."
    )]
    cursor: Option<usize>,
    #[schemars(
        description = "For receipts with an operation_id, limit the output page to this many UTF-8 bytes. Defaults to the full capture limit."
    )]
    max_bytes: Option<usize>,
    #[schemars(
        description = "For continue, supply the exact claim_token from the assigned workstream setup, when the setup gives one."
    )]
    claim_token: Option<String>,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct ReadFiles {
    workstream_id: String,
    #[schemars(length(min = 1, max = 20))]
    paths: Vec<String>,
    start_line: Option<usize>,
    end_line: Option<usize>,
    max_bytes: Option<usize>,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct Exec {
    workstream_id: String,
    #[schemars(
        description = "Supply a unique key to recover this command without repeating its effects."
    )]
    operation_id: Option<String>,
    cmd: Option<String>,
    #[schemars(length(min = 1, max = 20))]
    cmds: Option<Vec<String>>,
    workdir: Option<String>,
    shell: Option<String>,
    tty: Option<bool>,
    login: Option<bool>,
    yield_time_ms: Option<u64>,
    max_output_tokens: Option<usize>,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct Stdin {
    workstream_id: String,
    session_id: i64,
    chars: Option<String>,
    yield_time_ms: Option<u64>,
    max_output_tokens: Option<usize>,
    declare_persistent: Option<bool>,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct Sleep {
    #[schemars(range(min = 1, max = 300))]
    seconds: u64,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct Code {
    workstream_id: String,
    #[schemars(
        length(min = 1, max = code::CHARS),
        description = "Raw JavaScript source with top-level await. Emit results with text(...) or image(...)."
    )]
    code: String,
}

#[derive(Clone)]
struct Nested;

#[derive(Clone)]
pub(crate) struct Core {
    pub(crate) app: Arc<App>,
    tools: ToolRouter<Self>,
    pub(crate) stop: CancellationToken,
    surface: &'static Surface,
}

pub(crate) struct Surface {
    id: &'static str,
    title: &'static str,
    instructions: &'static str,
    capabilities: &'static [(&'static str, &'static [&'static str])],
    tools: fn() -> ToolRouter<Core>,
    schema: fn(&App) -> &RwLock<Value>,
}

pub(crate) static CORE: Surface = Surface {
    id: "core",
    title: "Chat On Steroids Core",
    instructions: r#"Claim a workstream before reading files or running commands. Use its workstream_id on every ordinary call. After a lost reply, look up receipts before you consider repeating an operation.

Code mode: use exec with JavaScript to compose this connector's tools by their listed names and argument schemas. Inspect content, structuredContent and isError in each MCP result. Only text(...) and image(...) emit output. For a requests array you define:
const results = await Promise.all(requests.map(({name, args}) => tools[name](args)));
text(results.map((result, index) => ({index, isError: result.isError ?? false, content: result.content})));
Keep emitted text within 40,000 UTF-8 bytes total. For large read batches, request smaller max_bytes or line ranges, filter the returned content, or use read directly. Forward images with image(...), not text(result); base64 serialized as text consumes the text limit. An oversized text emission returns an explicitly truncated preview and stops the script; inspect already dispatched calls before retrying.
Run independent calls in parallel only when they cannot conflict; await mutations before dependent work. Forward native images with image(result.content.find(item => item.type === "image")). Children keep the parent's claim and request identity, recheck live permissions and record separately. No text/image means no emitted output. Call agents action=finish directly. Prefer direct tools for simple calls. No persistent state or wait tool; long-running tools use their usual continuation IDs."#,
    capabilities: &[
        ("agents", &["agents"]),
        ("read", &["read", "browse"]),
        ("exec_command", &["command"]),
        ("write_stdin", &["command"]),
    ],
    tools: || {
        let mut tools = Core::tool_router();
        tools.merge(Core::agent_tools());
        tools
    },
    schema: |app| &app.schema,
};

pub(crate) static DESKTOP: Surface = Surface {
    id: "desktop",
    title: "Chat On Steroids Desktop",
    instructions: "See and control this Windows desktop, including its clipboard. Claim a workstream with the Core connector first and use its workstream_id on every call.",
    capabilities: &[
        ("observe", &["screen"]),
        ("computer", &["control", "clipboardRead", "clipboardWrite"]),
    ],
    tools: Core::desktop_tools,
    schema: |app| &app.desktop_schema,
};

impl Surface {
    pub(crate) fn path(&self, secret: &str) -> String {
        format!("/mcp/{}/{secret}", self.id)
    }
}

#[derive(Clone, Default)]
pub(crate) struct Attribution {
    owner: Arc<OnceLock<(i64, String)>>,
    call: Option<String>,
    temporary: Arc<AtomicBool>,
}

impl Attribution {
    pub(crate) fn identify(&self, claim: &Claim) {
        self.owner.get_or_init(|| (claim.id, claim.name.clone()));
    }
}

pub(crate) fn attribution(context: &RequestContext<RoleServer>) -> Attribution {
    context
        .extensions
        .get::<Attribution>()
        .cloned()
        .unwrap_or_default()
}

fn request_id(context: &RequestContext<RoleServer>) -> Option<String> {
    let parts = context.extensions.get::<Parts>()?;
    let mut ids = parts.headers.get_all("x-request-id").iter();
    let id = ids.next()?.to_str().ok()?.trim();
    (ids.next().is_none() && !id.is_empty() && id.len() <= 300).then(|| id.to_owned())
}

pub(crate) fn reply(result: Result<CallToolResult>) -> CallToolResult {
    result
        .unwrap_or_else(|error| CallToolResult::error(vec![ContentBlock::text(error.to_string())]))
}

fn terminal_reply(app: &App, mut value: Value) -> Result<CallToolResult> {
    let status = match value["status"].as_str() {
        Some("running") => format!("Process running with session ID {}", value["session_id"]),
        Some("completed") => format!("Process exited with code {}", value["exit_code"]),
        _ => format!(
            "Session {} is {}. {}",
            value["session_id"], value["status"], value["cause"]
        ),
    };
    let text = format!(
        "Wall time: {} seconds\n{status}\nOutput:\n{}",
        value["wall_time_seconds"],
        value["output"].as_str().unwrap_or_default()
    );
    let mut result = CallToolResult::success(vec![ContentBlock::text(text)]);
    record_offer(app, &mut value)?;
    result.structured_content = Some(value);
    Ok(result)
}

fn record_offer(app: &App, value: &mut Value) -> Result<()> {
    if value["status"] != "running" && value["offered_at"].is_null() {
        let id = value["session_id"]
            .as_i64()
            .context("Missing terminal session ID")?;
        value["offered_at"] = json!(app.store.offer(id)?);
    }
    Ok(())
}

fn rules_file(cfg: &Config, claim: &Claim) -> Result<Option<PathBuf>> {
    match cfg.workspace(&claim.workspace)?.entry_metadata("AGENTS.md") {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
        Ok(_) => Ok(Some(cfg.resolve("AGENTS.md", Some(&claim.workspace))?.path)),
    }
}

pub(crate) fn valid_name(name: &str) -> bool {
    (1..=128).contains(&name.len())
        && name.as_bytes()[0].is_ascii_alphanumeric()
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
}

impl Core {
    fn setup(&self, input: Workstream, attribution: Attribution) -> Result<CallToolResult> {
        let Workstream {
            action,
            workstream,
            path,
            registration_key,
            workstream_id,
            statement,
            operation_id,
            cursor,
            max_bytes,
            claim_token,
        } = input;
        let name = workstream.as_str();
        ensure!(
            valid_name(name),
            "Use a workstream name of 1 to 128 letters, digits, dots, underscores or hyphens starting with a letter or digit."
        );
        let store = &self.app.store;
        ensure!(
            (cursor.is_none() && max_bytes.is_none())
                || (matches!(action, Action::Receipts) && operation_id.is_some()),
            "Use cursor and max_bytes only with receipts and an operation_id."
        );
        ensure!(
            claim_token.is_none() || matches!(action, Action::Continue),
            "Only continue accepts a claim_token."
        );
        if matches!(action, Action::Done | Action::Receipts) {
            ensure!(
                path.is_none() && registration_key.is_none(),
                "Omit path and registration_key when completing work or retrieving receipts."
            );
            let token =
                workstream_id.context("Supply the current workstream_id for this assignment.")?;
            let done = matches!(action, Action::Done);
            let claim = if done {
                store.completion_claim(&token)?
            } else {
                store.claim(&token)?
            };
            ensure!(
                claim.name == name || claim.reference == name,
                "The claim belongs to a different workstream. Check your workstream and workstream_id."
            );
            attribution.identify(&claim);
            if done {
                ensure!(
                    operation_id.is_none(),
                    "Omit operation_id when completing work."
                );
                let text = statement.unwrap_or_default();
                ensure!(
                    text.chars().count() <= 4000,
                    "Use at most 4000 characters for the completion statement."
                );
                store.done(&claim, &text)?;
                if let Err(error) = isolation::settle(&self.app, &claim.reference) {
                    self.app
                        .log(&format!("Workspace of {name} remains: {error:#}"));
                }
                self.app.notify();
                return Ok(CallToolResult::success(vec![ContentBlock::text(
                    "Assignment complete; claim released.",
                )]));
            }
            ensure!(
                statement.is_none(),
                "Only done accepts a completion statement."
            );
            let mut receipts =
                store.receipts(&claim, operation_id.as_deref(), cursor, max_bytes)?;
            if let Some(page) = receipts.first_mut().filter(|_| operation_id.is_some()) {
                record_offer(&self.app, page)?;
            }
            return Ok(CallToolResult::structured(json!({"receipts":receipts})));
        }
        ensure!(
            workstream_id.is_none() && statement.is_none() && operation_id.is_none(),
            "Omit workstream_id, statement and operation_id when claiming work."
        );
        let claim = if matches!(action, Action::Start) {
            ensure!(
                !self.app.config().require_pre_provisioned_workstreams,
                "workstream_start_disabled: starting a new workstream is disabled while requirePreProvisionedWorkstreams is enabled. Use the pre-provisioned workstream and its claim_token."
            );
            let path =
                path.context("Use start with the absolute path of an approved directory.")?;
            ensure!(
                Path::new(&path).is_absolute() || path.starts_with('/'),
                "Use an absolute workspace path."
            );
            let cfg = self.app.config();
            let dir = cfg.locate(&path, None)?;
            cfg.workspace(&dir)?;
            store.start(name, &dir, registration_key.as_deref())?
        } else {
            ensure!(
                path.is_none(),
                "Use continue without a path. The workstream retains its directory."
            );
            isolation::admit(
                &store.database(),
                &self.app.config(),
                name,
                claim_token.as_deref(),
            )?;
            store.resume(name, registration_key.as_deref())?
        };
        self.app.notify();
        attribution.identify(&claim);
        let reference = claim.reference;
        let text = format!(
            "Claimed workstream {}.\nWorkstream claim: {}\nUse this workstream_id on ordinary calls. Read AGENTS.md in the workspace if present. Use {} for an authorized handoff. Call workstream with action done only after the assignment is complete.",
            claim.name, claim.token, reference
        );
        let mut result = CallToolResult::success(vec![ContentBlock::text(text)]);
        result.structured_content = Some(
            json!({"workstream":claim.name, "workstream_id":claim.token,"executionReference":reference}),
        );
        Ok(result)
    }

    pub(crate) fn acting_owner(
        &self,
        token: &str,
        capabilities: &[&str],
    ) -> Result<(Claim, Config)> {
        let claim = self.app.store.claim(token)?;
        let cfg = isolation::view(
            &self.app.store.database(),
            &self.app.config(),
            &claim.reference,
        )?;
        for capability in capabilities {
            self.app.store.authorize(&claim, capability)?;
            ensure!(
                cfg.allows(capability),
                "TOOL_DISABLED: {capability} is disabled. No action taken."
            );
        }
        if let Some(path) = rules_file(&cfg, &claim)? {
            ensure!(
                self.app.store.was_read(&claim, &path)?,
                "RULES_UNREAD: Call read with paths=[\"AGENTS.md\"] and read every line before retrying."
            );
        }
        Ok((claim, cfg))
    }
}

#[tool_router(router = agent_tools)]
impl Core {
    #[tool(
        description = "Spawn one independent Personalized Temporary Chat with workers=[{task,label}] and a fresh operation_id UUID. Keep run_id for status, stop or release. To continue the same chat, supply run_id, the observed parent_message_id, instruction and a new operation_id UUID. Repeat the same UUID to recover a lost submission. A finished turn can lack an answer. Release after retrieving the result."
    )]
    async fn agents(
        &self,
        Parameters(input): Parameters<crate::chat::Agents>,
        context: RequestContext<RoleServer>,
    ) -> CallToolResult {
        reply(
            async {
                let (claim, cfg) = self.acting_owner(&input.workstream_id, &["agents"])?;
                attribution(&context).identify(&claim);
                ensure!(
                    cfg.isolated.is_none(),
                    "isolated_spawn_denied: agents is refused for an isolated workstream."
                );
                let sender = self
                    .app
                    .sender
                    .get()
                    .and_then(std::sync::Weak::upgrade)
                    .context("Chat service unavailable")?;
                let value = sender.worker(&claim, input).await?;
                Ok(CallToolResult::structured(value))
            }
            .await,
        )
    }
}

#[tool_router]
impl Core {
    #[tool(
        description = "Use start with a new name and approved directory path, or continue with an assigned name. Keep the returned workstream_id. Use receipts with your name, claim and optional operation_id to recover command results. Use done with name, claim and optional statement to release completed work."
    )]
    fn workstream(
        &self,
        Parameters(input): Parameters<Workstream>,
        context: RequestContext<RoleServer>,
    ) -> CallToolResult {
        reply(self.setup(input, attribution(&context)))
    }

    #[tool(
        description = "Read numbered text lines or list a directory. Paths may be relative to the claimed workspace. Line ranges are inclusive.",
        annotations(
            read_only_hint = true,
            destructive_hint = false,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn read(
        &self,
        Parameters(input): Parameters<ReadFiles>,
        context: RequestContext<RoleServer>,
    ) -> CallToolResult {
        let app = self.app.clone();
        let owner = attribution(&context);
        reply(
            tokio::task::spawn_blocking(move || read_files(&app, input, owner))
                .await
                .map_err(anyhow::Error::from)
                .and_then(|result| result),
        )
    }

    #[tool(
        description = "Run exactly one cmd or a batch of 1 to 20 cmds in a shared shell. Use workdir to choose an approved directory. A running result gives a session_id for write_stdin. Set tty for interactive input."
    )]
    async fn exec_command(
        &self,
        Parameters(input): Parameters<Exec>,
        context: RequestContext<RoleServer>,
    ) -> CallToolResult {
        let request = request_id(&context);
        reply(
            async {
                let (claim, cfg) = self.acting_owner(&input.workstream_id, &["command"])?;
                let owner = attribution(&context);
                owner.identify(&claim);
                let cwd = {
                    let target = cfg.resolve(
                        input.workdir.as_deref().unwrap_or("."),
                        Some(&claim.workspace),
                    )?;
                    ensure!(
                        target.metadata()?.is_dir(),
                        "The workdir must be an approved directory. No command ran."
                    );
                    target.path
                };
                ensure!(
                    input
                        .operation_id
                        .as_ref()
                        .is_none_or(|key| !key.trim().is_empty()),
                    "Use a nonempty operation_id for receipt recovery."
                );
                let result = self
                    .app
                    .exec(
                        claim,
                        cfg.isolated,
                        cwd,
                        input.cmd,
                        input.cmds,
                        input.shell,
                        input.tty.unwrap_or(false),
                        input.login.unwrap_or(!cfg!(windows)),
                        input.yield_time_ms.unwrap_or(10_000).clamp(250, 30_000),
                        input.max_output_tokens,
                        input.operation_id,
                        request,
                        owner.call,
                    )
                    .await?;
                terminal_reply(&self.app, result)
            }
            .await,
        )
    }

    #[tool(
        description = "Poll a running command with empty chars, send terminal input or interrupt it with Ctrl-C. Use the claim and session_id from the original command."
    )]
    async fn write_stdin(
        &self,
        Parameters(input): Parameters<Stdin>,
        context: RequestContext<RoleServer>,
    ) -> CallToolResult {
        reply(
            async {
                let (claim, _) = self.acting_owner(&input.workstream_id, &["command"])?;
                attribution(&context).identify(&claim);
                let chars = input.chars.unwrap_or_default();
                let requested = input.yield_time_ms.unwrap_or(250);
                let persistent = input.declare_persistent.unwrap_or(false);
                let wait = if chars.is_empty() && !persistent {
                    requested.clamp(5000, 300_000)
                } else {
                    requested.clamp(250, 30_000)
                };
                let result = self
                    .app
                    .stdin(
                        claim,
                        input.session_id,
                        chars,
                        wait,
                        input.max_output_tokens,
                        persistent,
                    )
                    .await?;
                terminal_reply(&self.app, result)
            }
            .await,
        )
    }

    #[tool(
        title = "Run JavaScript",
        description = "Run JavaScript to compose this connector’s tools. Arguments: {workstream_id, code: \"raw JavaScript\"}. Inside code, use await tools.<tool_name>(args), await Promise.all([...]), text(value), and image(dataUrlOrMcpImageContent). Nested calls use the workstream_id of this call unless args supply one. tools return their normal MCP result objects, including content and isError. Only explicit text/image output reaches the model; intermediate results stay in the runtime and recording. ALL_TOOLS lists {name,description}; use the individual tools’ schemas for arguments. Fresh isolated JavaScript runtime, top-level await, no Node, filesystem, network, console or imports. Limits: 64k source characters, 32 MiB JS memory, 2s active JS time, 60s total, 32 calls, 8 concurrent calls, 40k text bytes, 4 images, 12 MiB emitted payload. Await every call. Termination stops JavaScript/new calls, not actions already dispatched. Individual tools remain available. agents action=finish must be a direct call. No recursive exec, pragma, wait/yield or persistent globals. See the connector instructions for examples.",
        annotations(
            read_only_hint = false,
            destructive_hint = true,
            idempotent_hint = false,
            open_world_hint = true
        )
    )]
    async fn exec(
        &self,
        Parameters(input): Parameters<Code>,
        mut context: RequestContext<RoleServer>,
    ) -> CallToolResult {
        let owner = attribution(&context);
        match self.acting_owner(&input.workstream_id, &[]) {
            Ok((claim, _)) => owner.identify(&claim),
            Err(error) => return reply(Err(error)),
        }
        context.extensions.insert(Nested);
        let invoke = |name: String, args: Value| {
            if name == "agents" {
                owner.temporary.store(true, Ordering::Release);
            }
            let core = self.clone();
            let context = context.clone();
            let claim = input.workstream_id.clone();
            async move { core.nested(name, args, claim, context).await }
        };
        code::run(
            input.code,
            &self.tools.list_all(),
            self.stop.clone(),
            invoke,
        )
        .await
    }

    #[tool(
        title = "Recorded sessions",
        description = "Search and read this app’s local recordings, including other and concurrently running chats. action=search lists the 30 newest sessions when query is omitted, or finds recordings containing a term. action=read requires session_id and returns exact user/assistant text plus compact tool headlines. Save update_cursor and pass it later to receive only activity not already read; pass a short T… reference as tool_call to inspect exact arguments and result.",
        annotations(
            read_only_hint = true,
            destructive_hint = false,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn session(&self, Parameters(input): Parameters<session::Session>) -> CallToolResult {
        session::answer(&self.app, input).await
    }

    #[tool(
        description = "Wait between 1 and 300 seconds without a workstream claim. This does not renew a claim."
    )]
    async fn sleep(&self, Parameters(input): Parameters<Sleep>) -> Result<String, String> {
        if !(1..=300).contains(&input.seconds) {
            return Err("Choose between 1 and 300 seconds.".into());
        }
        tokio::select! {
            _ = self.stop.cancelled() => Err("The connector stopped before the wait finished.".into()),
            _ = tokio::time::sleep(Duration::from_secs(input.seconds)) => Ok(format!("Slept {} s.", input.seconds))
        }
    }
}

fn read_files(app: &App, input: ReadFiles, owner: Attribution) -> Result<CallToolResult> {
    let first = input.start_line.unwrap_or(1);
    let end = input.end_line.unwrap_or(100_000_000);
    let max = input.max_bytes.unwrap_or(MAX_READ / 2);
    ensure!(
        first >= 1 && first <= end && end <= 100_000_000,
        "Use an inclusive line range starting at line 1 or later."
    );
    ensure!(
        (1..=20).contains(&input.paths.len()) && (1..=MAX_READ).contains(&max),
        "Provide between 1 and 20 paths and max_bytes between 1 and 524288."
    );
    let claim = app.store.claim(&input.workstream_id)?;
    owner.identify(&claim);
    let cfg = isolation::view(&app.store.database(), &app.config(), &claim.reference)?;
    let rules = rules_file(&cfg, &claim)?;
    let mut coverage = None;
    let mut text = String::new();
    for name in input.paths {
        let target = cfg.resolve(&name, Some(&claim.workspace))?;
        let metadata = target.metadata()?;
        let header = format!("{name} ({} bytes)\n", metadata.len());
        if text.len() + header.len() + 128 > MAX_READ {
            text.push_str("Read the remaining paths in a separate call.");
            break;
        }
        text.push_str(&header);
        let remaining = max.min(MAX_READ - text.len() - 128);
        if metadata.is_dir() {
            app.store.authorize(&claim, "browse")?;
            ensure!(
                cfg.allows("browse"),
                "TOOL_DISABLED: Folder listings are disabled. Ask the owner to enable browsing."
            );
            let start = text.len();
            for item in target.read_dir()? {
                let line = format!("{}\n", item?.file_name().to_string_lossy());
                if text.len() - start + line.len() > remaining {
                    text.push_str("Directory listing truncated.\n");
                    break;
                }
                text.push_str(&line);
            }
            continue;
        }
        ensure!(
            metadata.is_file(),
            "Read accepts regular files and directories."
        );
        ensure!(
            cfg.allows("read"),
            "TOOL_DISABLED: File reading is disabled. Ask the owner to enable reading."
        );
        app.store.authorize(&claim, "read")?;
        let mut file = BufReader::new(target.open()?);
        let mut line = String::new();
        let mut total = 0;
        let mut last = first - 1;
        let start = text.len();
        loop {
            if total + 1 < first || total >= end || last < total {
                if file.skip_until(b'\n')? == 0 {
                    break;
                }
                total += 1;
                continue;
            }
            line.clear();
            let bytes = file
                .by_ref()
                .take((remaining + 1) as u64)
                .read_line(&mut line)?;
            if bytes == 0 {
                break;
            }
            total += 1;
            let formatted = format!("{total}: {}\n", line.trim_end_matches(['\r', '\n']));
            if text.len() - start + formatted.len() > remaining {
                if !line.ends_with('\n') {
                    file.skip_until(b'\n')?;
                }
                continue;
            }
            text.push_str(&formatted);
            last = total;
        }
        text.push_str(&format!("{total} lines.\n"));
        if last < first && first <= total {
            text.push_str("The first requested line exceeds the byte budget. Increase max_bytes or read this path separately.\n");
        } else if last < total {
            text.push_str(&format!(
                "More lines follow. Continue at start_line={}.\n",
                last + 1
            ));
        }
        if Some(&target.path) == rules.as_ref() && (last >= first || total == 0) {
            coverage = Some((last, total));
        }
    }
    if let (Some(path), Some((last, total))) = (rules, coverage) {
        app.store.mark_read(&claim, &path, first, last, total)?;
    }
    Ok(CallToolResult::success(vec![ContentBlock::text(text)]))
}

impl ServerHandler for Core {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build())
            .with_server_info(Implementation::new(
                format!("chat-on-steroids-{}", self.surface.id),
                env!("CARGO_PKG_VERSION"),
            ))
            .with_instructions(self.surface.instructions)
    }

    fn get_tool(&self, name: &str) -> Option<Tool> {
        self.tools.get(name).cloned()
    }

    async fn list_tools(
        &self,
        _request: Option<PaginatedRequestParams>,
        context: RequestContext<RoleServer>,
    ) -> Result<ListToolsResult, ErrorData> {
        if let Some(publication) = context
            .extensions
            .get::<Parts>()
            .and_then(|p| p.extensions.get::<Arc<AtomicBool>>())
        {
            publication.store(true, Ordering::Release);
        }
        Ok(ListToolsResult::with_all_items(self.tools.list_all()))
    }

    async fn call_tool(
        &self,
        request: CallToolRequestParams,
        mut context: RequestContext<RoleServer>,
    ) -> Result<CallToolResponse, ErrorData> {
        let started = Instant::now();
        let current = Attribution {
            call: Some(crate::token()),
            ..Attribution::default()
        };
        let observation =
            (request.name != "agents" && self.app.config.read().recording()).then(|| {
                let mut args = request.arguments.clone().unwrap_or_default();
                args.remove("registration_key");
                args.remove("workstream_id");
                let mut event = Event::new("mcp", &request.name);
                event.id = current.call.clone().unwrap_or_default();
                event.parent_id = attribution(&context).call;
                event.request_id = request_id(&context);
                event.operation_id = args
                    .get("operation_id")
                    .and_then(Value::as_str)
                    .map(str::to_owned);
                event.args = Value::Object(args);
                context.extensions.insert(current.clone());
                event
            });
        let response = self.dispatch(request, context).await;
        if let Some(mut event) = observation {
            let read = match &response {
                Ok(CallToolResponse::Complete(reply)) => {
                    event.status = if reply.is_error == Some(true) {
                        "error"
                    } else {
                        "ok"
                    };
                    event.content(&reply.content).map(|()| {
                        if let Some(value) = &reply.structured_content {
                            event.result = value.clone();
                        }
                    })
                }
                Err(error) => {
                    event.status = "error";
                    event.result = json!({"code":error.code});
                    Ok(())
                }
                _ => {
                    event.status = "unresolved";
                    Ok(())
                }
            };
            if let Err(error) = read {
                self.app.log(&format!("Cannot record an image: {error}"));
            }
            if let Some(data) = event.result.as_object_mut() {
                data.remove("workstream_id");
            }
            if current.temporary.load(Ordering::Acquire) {
                event.args = json!({});
                event.result =
                    json!({"omitted":"The script used agents, so its content is not recorded"});
                event.assets.clear();
            }
            if let Some((id, name)) = current.owner.get() {
                event.claim_id = Some(*id);
                event.workstream = Some(name.clone());
            }
            event.terminal_id = event.result["session_id"]
                .as_i64()
                .or_else(|| event.args["session_id"].as_i64());
            event.duration_ms = started.elapsed().as_millis() as u64;
            self.app.record(event);
        }
        response
    }
}

impl Core {
    async fn nested(
        self,
        name: String,
        args: Value,
        claim: String,
        context: RequestContext<RoleServer>,
    ) -> Option<CallToolResult> {
        let Value::Object(mut args) = args else {
            return Some(CallToolResult::error(vec![ContentBlock::text(
                "INVALID_ARGUMENTS: expected an object",
            )]));
        };
        if name == "session" {
            let owned =
                self.app.store.claim(&claim).and_then(|claim| {
                    isolation::shown(&self.app.store.database(), &claim.reference)
                });
            match owned {
                Ok(None) => (),
                Ok(Some(_)) => {
                    return Some(CallToolResult::error(vec![ContentBlock::text(
                        "isolated_session_denied: session lookup is refused for an isolated workstream.",
                    )]));
                }
                Err(error) => return Some(reply(Err(error))),
            }
        }
        let scoped = self.tools.get(&name).is_some_and(|tool| {
            tool.input_schema
                .get("required")
                .and_then(Value::as_array)
                .is_some_and(|fields| fields.iter().any(|field| field == "workstream_id"))
        });
        if scoped {
            args.entry("workstream_id").or_insert(Value::String(claim));
        }
        let request = CallToolRequestParams::new(name).with_arguments(args);
        match self.call_tool(request, context).await {
            Ok(CallToolResponse::Complete(result)) => Some(result),
            _ => None,
        }
    }

    async fn dispatch(
        &self,
        request: CallToolRequestParams,
        context: RequestContext<RoleServer>,
    ) -> Result<CallToolResponse, ErrorData> {
        if self.stop.is_cancelled() || self.app.shutdown.is_cancelled() {
            return Ok(CallToolResult::error(vec![ContentBlock::text(
                "The connector is stopping. No tool ran. Reconnect before retrying.",
            )])
            .into());
        }
        if self.tools.is_disabled(&request.name) {
            return Ok(CallToolResult::error(vec![ContentBlock::text(
                "TOOL_DISABLED: No tool ran. Check the current permissions before retrying.",
            )])
            .into());
        }
        if context.extensions.get::<Nested>().is_some() {
            let action = request
                .arguments
                .as_ref()
                .and_then(|args| args.get("action"));
            let refusal = match request.name.as_ref() {
                "exec" => Some("CODE_MODE_RECURSION: exec cannot call exec. No tool was run."),
                "agents" if action.is_some_and(|action| action == "finish") => Some(
                    "CODE_MODE_FINISH: call agents action=finish directly, not from exec. No tool was run.",
                ),
                _ => None,
            };
            if let Some(refusal) = refusal {
                return Ok(CallToolResult::error(vec![ContentBlock::text(refusal)]).into());
            }
        }
        self.tools
            .call(ToolCallContext::new(self, request, context))
            .await
    }
}

fn local_headers(headers: &HeaderMap) -> bool {
    let local = |host: &str| {
        matches!(host, "127.0.0.1" | "[::1]") || host.eq_ignore_ascii_case("localhost")
    };
    let host = headers
        .get(header::HOST)
        .and_then(|h| h.to_str().ok())
        .and_then(|h| h.parse::<Authority>().ok());
    host.is_some_and(|host| local(host.host()))
        && headers.get_all(header::ORIGIN).iter().all(|value| {
            value
                .to_str()
                .ok()
                .and_then(|value| url::Url::parse(value).ok())
                .is_some_and(|url| {
                    matches!(url.scheme(), "http" | "https") && url.host_str().is_some_and(local)
                })
        })
}

fn serve(
    surface: &'static Surface,
    app: Arc<App>,
    stop: CancellationToken,
) -> StreamableHttpService<Core, NeverSessionManager> {
    let config = StreamableHttpServerConfig::default()
        .with_legacy_session_mode(false)
        .with_json_response(true)
        .with_max_request_body_bytes(MAX_BODY)
        .with_allowed_origins([
            "http://127.0.0.1:*",
            "http://localhost:*",
            "http://[::1]:*",
            "https://127.0.0.1:*",
            "https://localhost:*",
            "https://[::1]:*",
        ]);
    let mut initial = (surface.tools)();
    for (tool, _) in surface.capabilities {
        initial.disable_route(*tool);
    }
    let exposed = parking_lot::Mutex::new(initial);
    StreamableHttpService::new(
        move || {
            let cfg = app.config();
            let mut exposed = exposed.lock();
            for (tool, capabilities) in surface.capabilities {
                if capabilities.iter().any(|capability| cfg.allows(capability)) {
                    exposed.enable_route(tool);
                }
            }
            let mut tools = exposed.clone();
            if let Some(read) = tools.map.get_mut("read") {
                let description = read.attr.description.as_deref().unwrap_or_default();
                read.attr.description = Some(
                    format!("{description} Approved roots: {}", cfg.roots().join(", ")).into(),
                );
            }
            Ok(Core {
                app: app.clone(),
                tools,
                stop: stop.clone(),
                surface,
            })
        },
        Arc::new(NeverSessionManager::default()),
        config,
    )
}

pub(crate) fn router(app: Arc<App>, secret: &str, stop: CancellationToken) -> Router {
    let surfaces: Arc<[_]> = [&CORE]
        .into_iter()
        .chain(cfg!(windows).then_some(&DESKTOP))
        .map(|surface| {
            (
                surface.path(secret),
                surface,
                serve(surface, app.clone(), stop.clone()),
            )
        })
        .collect();

    Router::new().fallback(move |mut request:Request| {
        let surfaces = surfaces.clone();
        let app = app.clone();
        async move {
            let actual = request.uri().path();
            let metadata = actual.starts_with(PRM);
            let target = actual.strip_prefix(PRM).unwrap_or(actual).as_bytes();
            let Some((path, surface, service)) = surfaces
                .iter()
                .find(|(path, ..)| bool::from(target.ct_eq(path.as_bytes())))
            else {
                return (StatusCode::NOT_FOUND,Json(json!({"error":"not_found"}))).into_response();
            };
            if !local_headers(request.headers()) {
                return (StatusCode::FORBIDDEN,Json(json!({"error":"forbidden"}))).into_response();
            }
            if metadata {
                let resource = format!("http://127.0.0.1:{}{path}",app.connection()["port"]);
                return ([(header::CACHE_CONTROL,"no-store")],Json(json!({"resource":resource,"resource_name":surface.title,"authorization_servers":[],"scopes_supported":[]}))).into_response();
            }
            let publication = Arc::new(AtomicBool::new(false));
            request.extensions_mut().insert(publication.clone());
            let response = service.handle(request).await.map(Body::new);
            if !publication.load(Ordering::Acquire) || !response.status().is_success() {
                return response;
            }
            let (parts,body) = response.into_parts();
            let Ok(bytes) = to_bytes(body,MAX_BODY).await else {
                return StatusCode::INTERNAL_SERVER_ERROR.into_response();
            };
            if let Ok(message) = serde_json::from_slice::<Value>(&bytes)
                && message["result"]["tools"].is_array() {
                *(surface.schema)(&app).write() = message["result"].clone();
            }
            Response::from_parts(parts,Body::from(bytes))
        }
    })
}
