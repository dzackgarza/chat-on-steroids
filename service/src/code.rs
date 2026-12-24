use base64::{Engine, engine::general_purpose::STANDARD};
use rmcp::model::{CallToolResult, ContentBlock};
use rquickjs::{Context, Ctx, Exception, Function, Module, Runtime, promise::PromiseState};
use serde_json::{Value, json};
use std::{
    cell::Cell,
    rc::Rc,
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
        mpsc,
    },
    time::{Duration, Instant},
};
use tokio::{
    sync::{
        Semaphore,
        mpsc::{UnboundedSender, unbounded_channel},
    },
    task::spawn_blocking,
    time::timeout,
};
use tokio_util::sync::CancellationToken;

pub(crate) const CHARS: usize = 64_000;
const CPU: Duration = Duration::from_secs(2);
const WALL: Duration = Duration::from_secs(60);
const HEAP: usize = 32 * 1024 * 1024;
const STACK: usize = 512 * 1024;
const CALLS: usize = 32;
const CONCURRENT: usize = 8;
const ARGUMENT: usize = 1024 * 1024;
const RESULT: usize = 12 * 1024 * 1024;
const RESULTS: usize = 32 * 1024 * 1024;
const OUTPUT: usize = 12 * 1024 * 1024;
const ITEMS: usize = 32;
const TEXT: usize = 40_000;
const IMAGES: usize = 4;
const IMAGE: usize = (8 * 1024 * 1024 - 64 * 1024) / 4 * 3;

static RUNS: Semaphore = Semaphore::const_new(4);

const SETUP: &str = r#"(bridge, [names, entries]) => {
  const { stringify, parse } = JSON, Text = String, Later = Promise;
  const wellFormed = Function.prototype.call.bind(String.prototype.toWellFormed);
  const tools = Object.create(null), pending = Object.create(null);
  for (const name of names) tools[name] = args => {
    const id = bridge("call", name, stringify(args) ?? "null");
    return new Later(resolve => { pending[id] = resolve; }).then(parse);
  };
  for (const entry of entries) Object.freeze(entry);
  Object.defineProperties(globalThis, {
    tools: { value: Object.freeze(tools) },
    ALL_TOOLS: { value: Object.freeze(entries) },
    text: { value: value => {
      const text = typeof value === "string" ? value : stringify(value) ?? Text(value);
      bridge("text", "", wellFormed(text));
    } },
    image: { value: value => { bridge("image", "", stringify(value) ?? "null"); } },
    exit: { value: () => { bridge("exit", "", ""); throw undefined; } },
  });
  return (id, json) => {
    const resolve = pending[id];
    delete pending[id];
    resolve(json);
  };
}"#;

#[derive(Clone, Copy)]
struct Stop {
    reason: &'static str,
    hint: &'static str,
}

const fn stop(reason: &'static str) -> Stop {
    Stop { reason, hint: "" }
}

const PARSE: Stop = Stop {
    reason: "PARSE_ERROR",
    hint: " Source could not be parsed or initialized; check quoting, closing brackets, and unsupported imports.",
};
const SCRIPT: Stop = Stop {
    reason: "SCRIPT_ERROR",
    hint: " Check the JavaScript and available tool names; catch an expected error and explicitly text(...) only the details you need.",
};
const OVERFLOW: Stop = Stop {
    reason: "OUTPUT_LIMIT",
    hint: " Limits: 40000 UTF-8 text bytes, 4 images, 32 output items. Filter results or read smaller ranges; use direct tools for large reads.",
};
const TRUNCATED: Stop = Stop {
    reason: "OUTPUT_LIMIT",
    hint: " Explicit text was truncated. Limits: 40000 UTF-8 text bytes, 4 images, 32 output items. Filter results or read smaller ranges; use direct tools for large reads.",
};

enum Message {
    Call {
        id: usize,
        name: String,
        args: Value,
    },
    Emit(Option<ContentBlock>),
}

struct Script {
    messages: UnboundedSender<Message>,
    end: Cell<Option<Option<Stop>>>,
    used: Cell<Duration>,
    since: Cell<Instant>,
    calls: Cell<usize>,
    pending: Cell<usize>,
    items: Cell<usize>,
    images: Cell<usize>,
    text: Cell<usize>,
    output: Cell<usize>,
}

fn add(count: &Cell<usize>, amount: usize) -> usize {
    count.set(count.get() + amount);
    count.get()
}

impl Script {
    fn enter<T>(&self, work: impl FnOnce() -> T) -> T {
        self.since.set(Instant::now());
        let result = work();
        self.used.set(self.used.get() + self.since.get().elapsed());
        result
    }

    fn interrupted(&self) -> bool {
        self.end.get().is_some() || self.used.get() + self.since.get().elapsed() > CPU
    }

    fn ended(&self) -> Option<Option<Stop>> {
        self.end
            .get()
            .or_else(|| (self.used.get() > CPU).then_some(Some(stop("CPU_LIMIT"))))
    }

    fn send(&self, message: Message) {
        if self.messages.send(message).is_err() {
            self.end.set(Some(None));
        }
    }

    fn call(&self, name: String, payload: &str) -> Result<usize, Stop> {
        let id = add(&self.calls, 1);
        if id > CALLS || self.pending.get() >= CONCURRENT || payload.len() > ARGUMENT {
            return Err(stop("CALL_LIMIT"));
        }
        let args = serde_json::from_str(payload).map_err(|_| stop("BRIDGE_ERROR"))?;
        add(&self.pending, 1);
        self.send(Message::Call { id, name, args });
        Ok(id)
    }

    fn emit(&self, kind: &str, payload: &str) -> Result<usize, Stop> {
        if add(&self.items, 1) > ITEMS || add(&self.output, payload.len()) > OUTPUT {
            return Err(OVERFLOW);
        }
        if kind == "image" {
            if add(&self.images, 1) > IMAGES {
                return Err(OVERFLOW);
            }
            self.send(Message::Emit(image(payload)));
            return Ok(0);
        }
        let room = TEXT - self.text.get();
        let text = &payload[..payload.floor_char_boundary(room)];
        if !text.is_empty() || payload.is_empty() {
            self.send(Message::Emit(Some(ContentBlock::text(text))));
        }
        add(&self.text, text.len());
        if text.len() < payload.len() {
            return Err(TRUNCATED);
        }
        Ok(0)
    }

    fn bridge(
        &self,
        ctx: &Ctx,
        kind: &str,
        name: String,
        payload: &str,
    ) -> rquickjs::Result<usize> {
        if self.end.get().is_some() {
            return Err(Exception::throw_message(ctx, "Script closed"));
        }
        let result = match kind {
            "exit" => {
                self.end.set(Some(None));
                Ok(0)
            }
            "call" => self.call(name, payload),
            _ => self.emit(kind, payload),
        };
        result.map_err(|limit| {
            self.end.set(Some(Some(limit)));
            Exception::throw_message(ctx, "Script limit reached")
        })
    }
}

fn image(payload: &str) -> Option<ContentBlock> {
    let value: Value = serde_json::from_str(payload).ok()?;
    let (mime, data) = match value.as_str().or_else(|| value["image_url"].as_str()) {
        Some(url) => url.strip_prefix("data:")?.split_once(";base64,")?,
        None if value["type"] == "image" => (value["mimeType"].as_str()?, value["data"].as_str()?),
        None => return None,
    };
    if data.len() > IMAGE.div_ceil(3) * 4 {
        return None;
    }
    let actual = match STANDARD.decode(data).ok()?.as_slice() {
        [0x89, b'P', b'N', b'G', b'\r', b'\n', 0x1a, b'\n', ..] => "image/png",
        [0xff, 0xd8, 0xff, ..] => "image/jpeg",
        [b'G', b'I', b'F', b'8', b'7' | b'9', b'a', ..] => "image/gif",
        [
            b'R',
            b'I',
            b'F',
            b'F',
            _,
            _,
            _,
            _,
            b'W',
            b'E',
            b'B',
            b'P',
            ..,
        ] => "image/webp",
        _ => return None,
    };
    (mime == actual || mime == "application/octet-stream")
        .then(|| ContentBlock::image(data, actual))
}

fn interpret(
    code: String,
    tools: &str,
    messages: UnboundedSender<Message>,
    results: &mpsc::Receiver<(usize, String)>,
) -> rquickjs::Result<Option<Stop>> {
    let script = Rc::new(Script {
        messages,
        end: Cell::default(),
        used: Cell::default(),
        since: Cell::new(Instant::now()),
        calls: Cell::default(),
        pending: Cell::default(),
        items: Cell::default(),
        images: Cell::default(),
        text: Cell::default(),
        output: Cell::default(),
    });
    let runtime = Runtime::new()?;
    runtime.set_memory_limit(HEAP);
    runtime.set_max_stack_size(STACK);
    let state = script.clone();
    runtime.set_interrupt_handler(Some(Box::new(move || state.interrupted())));
    Context::full(&runtime)?.with(|ctx| {
        let state = script.clone();
        let bridge = Function::new(
            ctx.clone(),
            move |ctx: Ctx, kind: String, name: String, payload: String| {
                state.bridge(&ctx, &kind, name, &payload)
            },
        )?;
        let settle: Function = script.enter(|| {
            let setup: Function = ctx.eval(SETUP)?;
            setup.call((bridge, ctx.json_parse(tools)?))
        })?;
        let execution = script.enter(|| Module::evaluate(ctx.clone(), "code-mode.mjs", code));
        let mut total = 0;
        loop {
            let jobs = script.enter(|| ctx.drain_jobs());
            if let Some(end) = script.ended() {
                return Ok(end);
            }
            let Ok(execution) = &execution else {
                return Ok(Some(PARSE));
            };
            if jobs.is_err() {
                return Ok(Some(SCRIPT));
            }
            match execution.state() {
                PromiseState::Resolved => return Ok(None),
                PromiseState::Rejected => return Ok(Some(SCRIPT)),
                PromiseState::Pending => (),
            }
            let Ok((id, json)) = results.recv() else {
                return Ok(None);
            };
            total += json.len();
            if json.len() > RESULT || total > RESULTS {
                return Ok(Some(stop("RESULT_LIMIT")));
            }
            script.pending.set(script.pending.get() - 1);
            if script.enter(|| settle.call::<_, ()>((id, json))).is_err() {
                return Ok(script.ended().unwrap_or(Some(SCRIPT)));
            }
        }
    })
}

fn failure(reason: &str) -> CallToolResult {
    CallToolResult::error(vec![ContentBlock::text(format!("CODE_MODE_{reason}"))])
}

pub(crate) async fn run<Reply>(
    code: String,
    tools: &[rmcp::model::Tool],
    cancelled: CancellationToken,
    invoke: impl Fn(String, Value) -> Reply,
) -> CallToolResult
where
    Reply: Future<Output = Option<CallToolResult>> + Send + 'static,
{
    if code.trim().is_empty() || code.encode_utf16().count() > CHARS {
        return failure("CODE_LIMIT");
    }
    let Ok(permit) = RUNS.try_acquire() else {
        return failure("BUSY: too many code executions or unsettled nested calls.");
    };
    if code
        .lines()
        .any(|line| line.trim_start().starts_with("// @exec:"))
    {
        return failure(
            "UNSUPPORTED_PRAGMA: use plain JavaScript; execution is bounded to one call.",
        );
    }
    let names: Vec<_> = tools.iter().map(|tool| &tool.name).collect();
    let entries: Vec<_> = tools
        .iter()
        .filter(|tool| tool.name != "exec")
        .map(|tool| json!({"name":tool.name,"description":tool.description}))
        .collect();
    let catalogue = json!([names, entries]).to_string();
    let permit = Arc::new(permit);
    let running = Arc::new(AtomicUsize::new(0));
    let (messages, mut inbox) = unbounded_channel();
    let (results, settled) = mpsc::channel();
    let results = Arc::new(results);
    let held = permit.clone();
    let script = spawn_blocking(move || {
        let _held = held;
        interpret(code, &catalogue, messages, &settled)
    });
    let mut calls = 0;
    let mut content = Vec::new();
    let mut invalid = false;
    let counted = running.clone();
    let execution = async {
        while let Some(message) = inbox.recv().await {
            match message {
                Message::Emit(Some(block)) if !invalid => content.push(block),
                Message::Emit(_) => invalid = true,
                Message::Call { id, name, args } => {
                    calls += 1;
                    counted.fetch_add(1, Ordering::AcqRel);
                    let work = invoke(name, args);
                    let (permit, counted) = (permit.clone(), counted.clone());
                    let results = Arc::downgrade(&results);
                    tokio::spawn(async move {
                        let _permit = permit;
                        let result = work.await.unwrap_or_else(|| failure("TOOL_ERROR"));
                        let json = json!(result).to_string();
                        counted.fetch_sub(1, Ordering::AcqRel);
                        if let Some(results) = results.upgrade() {
                            let _ = results.send((id, json));
                        }
                    });
                }
            }
        }
        match script.await {
            Ok(Ok(end)) => end,
            Ok(Err(_)) | Err(_) => Some(stop("RUNTIME_ERROR")),
        }
    };
    let end = tokio::select! {
        end = timeout(WALL, execution) => end.unwrap_or(Some(stop("TIME_LIMIT"))),
        _ = cancelled.cancelled() => Some(stop("RUNTIME_ERROR")),
    };
    drop(results);
    if invalid {
        let mut reply = failure("OUTPUT_INVALID: image or text could not be validated.");
        reply.content.append(&mut content);
        return reply;
    }
    let mut diagnostics = Vec::new();
    if let Some(Stop { reason, hint }) = end {
        let effects = if calls > 0 {
            format!(
                "{calls} tool calls already dispatched; side effects were not rolled back. Inspect current state before retrying."
            )
        } else {
            "No tool calls were dispatched.".to_owned()
        };
        diagnostics.push(ContentBlock::text(format!("CODE_MODE_{reason}: execution stopped. {effects}{hint} Unemitted values remain private.")));
    }
    if running.load(Ordering::Acquire) > 0 {
        diagnostics.push(ContentBlock::text("CODE_MODE_UNAWAITED_CALLS: dispatched tool calls are still running and remain recorded. Side effects were not cancelled."));
    }
    let failed = !diagnostics.is_empty();
    diagnostics.append(&mut content);
    if failed {
        CallToolResult::error(diagnostics)
    } else {
        CallToolResult::success(diagnostics)
    }
}
