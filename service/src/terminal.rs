use std::{
    collections::{HashMap, VecDeque},
    env,
    io::{self, Read, Write},
    path::{Path, PathBuf},
    process::Stdio,
    sync::Arc,
    time::{Duration, Instant},
};

use anyhow::{Context, Result, bail, ensure};
use parking_lot::Mutex;
use portable_pty::{CommandBuilder, PtySize, native_pty_system};
use process_wrap::tokio::{ChildWrapper, CommandWrap};
use serde_json::{Value, json};
use tokio::{
    process::Command,
    sync::{Mutex as AsyncMutex, Notify},
    task::spawn_blocking,
    time::{sleep, timeout},
};
use tokio_util::{sync::CancellationToken, task::TaskTracker};

use crate::{
    App, isolation,
    recording::Event,
    store::{Change, Claim},
};

pub(crate) const LIMIT: usize = 1024 * 1024;
const SLOTS: usize = 64;
pub(crate) const SECRETS: [&str; 10] = [
    "COS_TOKEN",
    "COS_NATS_URL",
    "COS_DATABASE_URL",
    "CONTROL_PLANE_API_KEY",
    "OPENAI_API_KEY",
    "OPENAI_ADMIN_KEY",
    "CLOUDFLARED_TOKEN",
    "CLOUDFLARED_TUNNEL_TOKEN",
    "MCP_SERVER_URL",
    "MCP_DISCOVERY_EXTRA_HEADERS",
];

#[derive(Default)]
pub(crate) struct Terminal {
    sessions: Mutex<HashMap<i64, Arc<Session>>>,
    cursors: Mutex<VecDeque<(i64, usize)>>,
    stop: CancellationToken,
    tasks: TaskTracker,
    errors: Mutex<Vec<String>>,
}

impl Terminal {
    pub(crate) async fn shutdown(&self) -> Result<()> {
        {
            let _sessions = self.sessions.lock();
            self.stop.cancel();
            self.tasks.close();
        }
        self.tasks.wait().await;
        let errors = self.errors.lock();
        ensure!(errors.is_empty(), "{}", errors.join("\n"));
        Ok(())
    }
}

#[derive(Default)]
struct Capture {
    head: Vec<u8>,
    tail: VecDeque<u8>,
    total: usize,
    consumed: usize,
}

impl Capture {
    fn append(&mut self, bytes: &[u8]) {
        self.total += bytes.len();
        let head = bytes.len().min(LIMIT / 2 - self.head.len());
        self.head.extend_from_slice(&bytes[..head]);
        self.tail.extend(&bytes[head..]);
        self.tail.drain(..self.tail.len().saturating_sub(LIMIT / 2));
    }

    fn text(&mut self, from: usize) -> (String, bool) {
        let tail_start = self.total - self.tail.len();
        let mut bytes = self.head[from.min(self.head.len())..].to_vec();
        bytes.extend_from_slice(&self.tail.make_contiguous()[from.saturating_sub(tail_start)..]);
        let omitted = self.total - from - bytes.len();
        let text = String::from_utf8_lossy(&bytes);
        if omitted == 0 && text.len() <= LIMIT {
            return (text.into_owned(), false);
        }
        let half = LIMIT / 2 - 32;
        let left = text.floor_char_boundary(self.head.len().saturating_sub(from).min(half));
        let right = text.ceil_char_boundary(text.len().saturating_sub(half).max(left));
        let dropped = omitted + right - left;
        (
            format!(
                "{}\n... {dropped} bytes omitted ...\n{}",
                &text[..left],
                &text[right..]
            ),
            true,
        )
    }
}

struct Session {
    generation: i64,
    owner_stop: CancellationToken,
    output: Mutex<Capture>,
    writer: Option<Arc<Mutex<Box<dyn Write + Send>>>>,
    changed: Notify,
    done: CancellationToken,
    interrupt: Notify,
    interaction: AsyncMutex<()>,
    last_used: Mutex<Option<Instant>>,
}

impl Session {
    fn read(&self, mut pipe: Box<dyn Read + Send>) -> io::Result<()> {
        let mut buf = [0; 8192];
        loop {
            match pipe.read(&mut buf) {
                Ok(0) => return Ok(()),
                Ok(size) => {
                    self.output.lock().append(&buf[..size]);
                    self.changed.notify_one();
                }
                Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                Err(e) => return Err(e),
            }
        }
    }

    async fn stop_reason(&self, stop: &CancellationToken) -> &'static str {
        let duration = |name| {
            Duration::from_millis(
                env::var(name)
                    .ok()
                    .and_then(|s| s.parse().ok())
                    .unwrap_or(600_000),
            )
        };
        let interval = duration("COS_EXEC_REAP_INTERVAL_MS");
        let lifetime = duration("COS_EXEC_ORPHAN_LIFETIME_MS").max(Duration::from_secs(60));
        loop {
            tokio::select! {
                _ = self.owner_stop.cancelled() => return "Owner stopped execution",
                _ = stop.cancelled() => return "Service shutdown",
                _ = sleep(interval), if !interval.is_zero() => {
                    if self.interaction.try_lock().is_ok()
                        && self.last_used.lock().is_some_and(|last| last.elapsed() > lifetime) {
                        return "Idle terminal expired";
                    }
                }
            }
        }
    }
}

enum Child {
    Pipe(Box<dyn ChildWrapper>),
    Pty(
        Box<dyn portable_pty::Child + Send + Sync>,
        Box<dyn portable_pty::MasterPty + Send>,
    ),
}

struct Process {
    child: Child,
    reader: Box<dyn Read + Send>,
    writer: Option<Box<dyn Write + Send>>,
}

fn spawn(shell: &Path, args: &[String], cwd: &Path, tty: bool) -> Result<Process> {
    let locale = if cfg!(target_os = "macos") {
        "en_US.UTF-8"
    } else {
        "C.UTF-8"
    };
    let vars = [
        ("LANG", locale),
        ("LC_ALL", locale),
        ("LC_CTYPE", locale),
        ("TERM", "dumb"),
        ("NO_COLOR", "1"),
        ("COLORTERM", ""),
        ("PAGER", "cat"),
        ("GIT_PAGER", "cat"),
        ("GH_PAGER", "cat"),
        ("CODEX_CI", "1"),
    ];
    if tty {
        let pair = native_pty_system().openpty(PtySize::default())?;
        let mut command = CommandBuilder::new(shell);
        command.args(args);
        command.cwd(cwd);
        for key in SECRETS {
            command.env_remove(key);
        }
        for (k, v) in vars {
            command.env(k, v);
        }
        let reader = pair.master.try_clone_reader()?;
        let writer = Some(pair.master.take_writer()?);
        let child = Child::Pty(pair.slave.spawn_command(command)?, pair.master);
        return Ok(Process {
            child,
            reader,
            writer,
        });
    }

    let (reader, writer) = io::pipe()?;
    let mut command = Command::new(shell);
    command
        .current_dir(cwd)
        .envs(vars)
        .stdin(Stdio::null())
        .stdout(writer.try_clone()?)
        .stderr(writer);
    for key in SECRETS {
        command.env_remove(key);
    }
    #[cfg(windows)]
    if args[0] == "/c" {
        command.arg("/c").raw_arg(&args[1]);
    } else {
        command.args(args);
    }
    #[cfg(unix)]
    command.args(args);
    let mut command = CommandWrap::from(command);
    #[cfg(unix)]
    command.wrap(process_wrap::tokio::ProcessGroup::leader());
    #[cfg(windows)]
    command.wrap(process_wrap::tokio::JobObject);
    Ok(Process {
        child: Child::Pipe(command.spawn()?),
        reader: Box::new(reader),
        writer: None,
    })
}

impl Child {
    async fn wait(
        self,
        session: &Session,
        stop: &CancellationToken,
    ) -> Result<(portable_pty::ExitStatus, Option<&'static str>)> {
        let stopping = session.stop_reason(stop);
        tokio::pin!(stopping);
        match self {
            Self::Pipe(mut child) => loop {
                tokio::select! {
                    biased;
                    status = child.wait() => return Ok((status?.into(), None)),
                    reason = &mut stopping => {
                        let killed = child.start_kill().is_ok();
                        return Ok((child.wait().await?.into(), killed.then_some(reason)));
                    }
                    _ = session.interrupt.notified() => {
                        #[cfg(unix)]
                        child.signal(nix::libc::SIGINT).or_else(|err| {
                            if err.raw_os_error() == Some(nix::libc::ESRCH) { Ok(()) } else { Err(err) }
                        })?;
                        #[cfg(windows)]
                        child.start_kill()?;
                    }
                }
            },
            Self::Pty(mut child, _master) => {
                let pid = child.process_id().context("Missing terminal process ID")?;
                let mut exit = spawn_blocking(move || child.wait());
                tokio::select! {
                    biased;
                    status = &mut exit => Ok((status??, None)),
                    reason = &mut stopping => {
                        #[cfg(unix)]
                        let killed = {
                            use nix::{sys::signal::{Signal, killpg}, unistd::Pid};
                            match killpg(Pid::from_raw(pid as i32), Signal::SIGKILL) {
                                Ok(()) => true,
                                Err(nix::errno::Errno::ESRCH) => false,
                                Err(e) => return Err(e.into()),
                            }
                        };
                        #[cfg(windows)]
                        let killed = Command::new("taskkill.exe")
                            .args(["/T", "/F", "/PID", &pid.to_string()])
                            .status().await?.success();
                        let status = exit.await??;
                        #[cfg(target_os = "linux")]
                        spawn_blocking(move || {
                            use nix::{sys::wait::waitpid, unistd::Pid};
                            while waitpid(Pid::from_raw(-(pid as i32)), None).is_ok() {}
                        }).await?;
                        Ok((status, killed.then_some(reason)))
                    }
                }
            }
        }
    }
}

fn supported(path: &Path) -> bool {
    matches!(
        path.file_stem().and_then(|s| s.to_str()),
        Some("sh" | "bash" | "zsh" | "pwsh" | "powershell" | "cmd")
    )
}

fn shell_path(cwd: &Path, explicit: Option<&str>) -> Result<PathBuf> {
    let lookup = |name: &str| which::which_in(name, env::var_os("PATH"), cwd);
    if let Some(name) = explicit {
        let path = lookup(name).context("SHELL_NOT_FOUND")?;
        ensure!(supported(&path), "Unsupported shell");
        return Ok(path);
    }
    if !cfg!(windows)
        && let Ok(name) = env::var("SHELL")
        && let Ok(path) = lookup(&name)
        && supported(&path)
    {
        return Ok(path);
    }
    let defaults = if cfg!(windows) {
        ["pwsh", "powershell", "cmd"]
    } else if cfg!(target_os = "macos") {
        ["zsh", "bash", "sh"]
    } else {
        ["bash", "zsh", "sh"]
    };
    defaults
        .into_iter()
        .find_map(|name| lookup(name).ok())
        .context("No supported shell found")
}

fn batch(shell: &str, commands: &[String]) -> Result<String> {
    ensure!(
        (1..=20).contains(&commands.len()),
        "Supply 1 to 20 commands"
    );
    let marker = format!("[clf-batch:{:024x}]", rand::random::<u128>() >> 32);
    let (mut script, end) = match shell {
        "pwsh" | "powershell" => (String::from("$__cos_exit=0\n"), "exit $__cos_exit"),
        "cmd" => (
            String::from("@echo off\r\nset __cos_exit=0\r\n"),
            "exit /b %__cos_exit%",
        ),
        _ => (String::from("__cos_exit=0\n"), "exit \"$__cos_exit\""),
    };
    for (index, command) in commands.iter().enumerate() {
        let banner = format!("--- command {}/{} --- {marker}", index + 1, commands.len());
        match shell {
            "pwsh"|"powershell" => script.push_str(&format!(r#"[Console]::Out.WriteLine('{banner}')
$global:LASTEXITCODE=0
try {{
    . ([ScriptBlock]::Create('{}'))
    $__cos_code=if ($LASTEXITCODE -ne 0) {{ $LASTEXITCODE }} elseif ($?) {{ 0 }} else {{ 1 }}
}} catch {{
    [Console]::Error.WriteLine($_.ToString())
    $__cos_code=1
}}
[Console]::Out.WriteLine("--- exit code $__cos_code --- {marker}")
if ($__cos_exit -eq 0) {{ $__cos_exit=$__cos_code }}
"#,command.replace('\'', "''"))),
            "cmd" => script.push_str(&format!("echo {banner}\r\ncall {command}\r\nset __cos_code=%errorlevel%\r\necho --- exit code %__cos_code% --- {marker}\r\nif \"%__cos_exit%\"==\"0\" set __cos_exit=%__cos_code%\r\n")),
            _ => script.push_str(&format!(r#"printf '%s\n' '{banner}'
eval '{}'
__cos_code=$?
printf '%s\n' "--- exit code $__cos_code --- {marker}"
if [ "$__cos_exit" -eq 0 ]; then __cos_exit=$__cos_code; fi
"#,command.replace('\'', "'\\''"))),
        }
    }
    script.push_str(end);
    Ok(script)
}

fn arguments(shell: &str, login: bool, script: String) -> Vec<String> {
    match shell {
        "pwsh" | "powershell" => {
            let mut args = Vec::new();
            if !login {
                args.push("-NoProfile".into());
            }
            args.push("-Command".into());
            args.push(format!(
                "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8\n{script}"
            ));
            args
        }
        "cmd" => vec!["/c".into(), script],
        _ => vec![if login { "-lc" } else { "-c" }.into(), script],
    }
}

fn response(mut receipt: Value, elapsed: Duration, max_tokens: Option<usize>) -> Value {
    let output = receipt["output"].as_str().unwrap_or_default();
    let count = output.len().div_ceil(4);
    let budget = max_tokens.unwrap_or(10_000).min(LIMIT / 4) * 4;
    let clipped = output.len() > budget;
    if clipped {
        let left = output.floor_char_boundary(budget / 2);
        let right = output.ceil_char_boundary(output.len() - budget / 2);
        let omitted = (right - left).div_ceil(4);
        receipt["output"] = json!(format!(
            "{}…{omitted} tokens truncated…{}",
            &output[..left],
            &output[right..]
        ));
    }
    receipt["response_truncated"] = json!(clipped);
    receipt["original_token_count"] = json!(count);
    receipt["wall_time_seconds"] = json!(elapsed.as_secs_f64());
    receipt["chunk_id"] = json!(format!("{:06x}", rand::random::<u32>() >> 8));
    receipt
}

impl App {
    pub(crate) fn control_execution(
        &self,
        reference: &str,
        generation: i64,
        change: Change,
    ) -> Result<Option<Value>> {
        let sessions = self.terminal.sessions.lock();
        let row = self
            .store
            .control(reference, generation, &change, &self.config())?;
        if row.is_some() && matches!(change, Change::Stop) {
            for session in sessions.values().filter(|s| s.generation == generation) {
                session.owner_stop.cancel();
            }
        }
        Ok(row)
    }

    pub(crate) async fn exec(
        self: &Arc<Self>,
        claim: Claim,
        jail: Option<PathBuf>,
        cwd: PathBuf,
        cmd: Option<String>,
        cmds: Option<Vec<String>>,
        shell: Option<String>,
        tty: bool,
        login: bool,
        yield_ms: u64,
        max_tokens: Option<usize>,
        operation: Option<String>,
        request: Option<String>,
        call: Option<String>,
    ) -> Result<Value> {
        let started = Instant::now();
        let path = if jail.is_some() {
            let path = PathBuf::from(shell.as_deref().unwrap_or("/bin/bash"));
            ensure!(supported(&path), "Unsupported shell");
            path
        } else {
            shell_path(&cwd, shell.as_deref())?
        };
        let name = path
            .file_stem()
            .and_then(|s| s.to_str())
            .context("Invalid shell")?;
        let (original, script) = match (cmd, cmds) {
            (Some(command), None) => (command.clone(), command),
            (None, Some(commands)) => (serde_json::to_string(&commands)?, batch(name, &commands)?),
            _ => bail!("Supply exactly one of cmd or cmds"),
        };
        let args = arguments(name, login, script);
        let (program, args) = if let Some(directory) = jail {
            let shell = path.display().to_string();
            isolation::command(&directory, std::iter::once(shell).chain(args))?
        } else {
            (path, args)
        };
        let (id, session) = {
            let mut sessions = self.terminal.sessions.lock();
            ensure!(
                !self.shutdown.is_cancelled() && !self.terminal.stop.is_cancelled(),
                "Service stopping"
            );
            ensure!(
                sessions.len() < SLOTS,
                "All {SLOTS} terminal sessions are in use"
            );
            ensure!(
                self.config().allows("command"),
                "TOOL_DISABLED: Commands are disabled."
            );
            let (id, fresh) =
                self.store
                    .admit(&claim, operation.as_deref(), request.as_deref(), &original)?;
            if !fresh {
                return Ok(response(
                    self.store.receipt(&claim, id)?,
                    started.elapsed(),
                    max_tokens,
                ));
            }
            let Process {
                child,
                reader,
                writer,
            } = match spawn(&program, &args, &cwd, tty) {
                Ok(process) => process,
                Err(error) => {
                    self.store.finish(
                        id,
                        "unresolved",
                        "",
                        None,
                        Some(&format!("Launch failed: {error}")),
                        started.elapsed().as_millis() as u64,
                        0,
                        false,
                    )?;
                    return Err(error.context("Command did not start"));
                }
            };
            let session = Arc::new(Session {
                generation: claim.id,
                owner_stop: CancellationToken::new(),
                output: Mutex::default(),
                writer: writer.map(|w| Arc::new(Mutex::new(w))),
                changed: Notify::new(),
                done: CancellationToken::new(),
                interrupt: Notify::new(),
                interaction: AsyncMutex::new(()),
                last_used: Mutex::new(Some(started)),
            });
            sessions.insert(id, session.clone());
            let app = self.clone();
            let live = session.clone();
            let recording = self.config.read().recording().then(|| Event {
                workstream: Some(claim.name.clone()),
                claim_id: Some(claim.id),
                request_id: request,
                operation_id: operation,
                terminal_id: Some(id),
                parent_id: call,
                args: json!({"cmd":original}),
                ..Event::new("terminal", "exec_command")
            });
            let reference = claim.reference.clone();
            self.terminal.tasks.spawn(async move {
                let capture = live.clone();
                let reading = spawn_blocking(move || capture.read(reader));
                let result = child.wait(&live, &app.terminal.stop).await;
                let read = reading.await;
                let (status, code, cause) = match (result, read) {
                    (Err(error), _) => ("unresolved", None, Some(error.to_string())),
                    (_, Err(error)) => ("unresolved", None, Some(error.to_string())),
                    (_, Ok(Err(error))) => ("unresolved", None, Some(error.to_string())),
                    (Ok((exit, reason)), _)
                        if exit.signal().is_some() || (cfg!(windows) && reason.is_some()) =>
                    {
                        (
                            "interrupted",
                            None,
                            Some(
                                reason
                                    .map(str::to_owned)
                                    .unwrap_or_else(|| exit.to_string()),
                            ),
                        )
                    }
                    (Ok((exit, _)), _) => ("completed", Some(exit.exit_code() as i32), None),
                };
                let mut output = live.output.lock();
                let (text, truncated) = output.text(0);
                let raw_bytes=output.total;
                let duration_ms=started.elapsed().as_millis() as u64;
                let consumed = output.consumed;
                if consumed != 0 {
                    let mut cursors = app.terminal.cursors.lock();
                    if cursors.len() == SLOTS {
                        cursors.pop_front();
                    }
                    cursors.push_back((id, output.text(consumed).0.len()));
                }
                if let Err(error) = app.store.finish(
                    id,
                    status,
                    &text,
                    code,
                    cause.as_deref(),
                    duration_ms,
                    raw_bytes,
                    truncated,
                ) {
                    let message = format!("Session {id} receipt failed: {error}");
                    app.log(&message);
                    app.terminal.errors.lock().push(message);
                }
                live.done.cancel();
                drop(output);
                app.terminal.sessions.lock().remove(&id);
                if let Err(error) = isolation::settle(&app, &reference) {
                    app.log(&format!("Workspace of session {id} remains: {error:#}"));
                }
                app.notify();
                if let Some(mut event) = recording {
                    event.status = status;
                    event.duration_ms = duration_ms;
                    event.result = json!({"output":text,"exit_code":code,"cause":cause,"raw_bytes":raw_bytes,"truncated":truncated});
                    app.record(event);
                }
            });
            (id, session)
        };
        self.notify();
        let _guard = session.interaction.lock().await;
        let _ = timeout(Duration::from_millis(yield_ms), session.done.cancelled()).await;
        self.collect(&claim, id, Some(&session), started.elapsed(), max_tokens)
    }

    pub(crate) async fn stdin(
        self: &Arc<Self>,
        claim: Claim,
        id: i64,
        chars: String,
        yield_ms: u64,
        max_tokens: Option<usize>,
        persistent: bool,
    ) -> Result<Value> {
        let started = Instant::now();
        self.store.receipt(&claim, id)?;
        let live = self.terminal.sessions.lock().get(&id).cloned();
        let Some(session) = live else {
            ensure!(
                !persistent && (chars.is_empty() || chars == "\x03"),
                "Terminal closed. No input written"
            );
            return self.collect(&claim, id, None, started.elapsed(), max_tokens);
        };
        let _guard = session.interaction.lock().await;
        self.store.authorize(&claim, "command")?;
        ensure!(
            self.config().allows("command"),
            "TOOL_DISABLED: Commands are disabled."
        );
        ensure!(
            !persistent || !session.done.is_cancelled(),
            "Cannot preserve a finished session"
        );
        {
            let mut last = session.last_used.lock();
            if persistent {
                *last = None;
            } else if last.is_some() {
                *last = Some(Instant::now());
            }
        }
        let wait = Duration::from_millis(yield_ms);
        if chars.is_empty() {
            let _ = timeout(wait, async {
                loop {
                    if session.done.is_cancelled() {
                        break;
                    }
                    let pending = {
                        let output = session.output.lock();
                        output.total > output.consumed
                    };
                    if pending {
                        let _ = timeout(Duration::from_millis(50), session.done.cancelled()).await;
                        break;
                    }
                    tokio::select! {
                        _ = session.changed.notified() => (),
                        _ = session.done.cancelled() => break,
                    }
                }
            })
            .await;
        } else {
            if let Some(writer) = session.writer.clone() {
                spawn_blocking(move || writer.lock().write_all(chars.as_bytes())).await??;
            } else {
                ensure!(
                    chars == "\x03",
                    "stdin is closed. Use tty=true for interactive commands"
                );
                session.interrupt.notify_one();
            }
            let _ = timeout(wait, session.done.cancelled()).await;
        }
        self.collect(&claim, id, Some(&session), started.elapsed(), max_tokens)
    }

    fn collect(
        &self,
        claim: &Claim,
        id: i64,
        live: Option<&Session>,
        elapsed: Duration,
        max_tokens: Option<usize>,
    ) -> Result<Value> {
        let capture = live.map(|s| s.output.lock());
        let mut receipt = self.store.receipt(claim, id)?;
        if receipt["status"] == "running" {
            ensure!(
                live.is_some_and(|s| !s.done.is_cancelled()),
                "Command result was not recorded"
            );
            let mut capture = capture.context("No running session")?;
            let consumed = capture.consumed;
            let (text, truncated) = capture.text(consumed);
            receipt["raw_bytes"] = json!(capture.total - consumed);
            receipt["byte_length"] = json!(text.len());
            receipt["truncated"] = json!(truncated);
            receipt["output"] = json!(text);
            capture.consumed = capture.total;
        } else {
            let mut cursors = self.terminal.cursors.lock();
            if let Some((_, remaining)) = cursors
                .iter()
                .position(|(key, _)| *key == id)
                .and_then(|pos| cursors.remove(pos))
            {
                let output = receipt["output"]
                    .as_str()
                    .context("Missing command output")?;
                receipt["output"] = json!(
                    &output[output.ceil_char_boundary(output.len().saturating_sub(remaining))..]
                );
            }
        }
        Ok(response(receipt, elapsed, max_tokens))
    }
}
