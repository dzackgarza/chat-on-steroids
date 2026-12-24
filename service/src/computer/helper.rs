use crate::{
    computer::{CaptureMode, Rect, tools::Button},
    terminal::SECRETS,
};
use anyhow::{Context, Result, anyhow, bail};
use base64::{Engine, engine::general_purpose::STANDARD};
use process_wrap::tokio::{ChildWrapper, CommandWrap, KillOnDrop};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::Value;
use std::{
    env, fmt,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines},
    process::{ChildStderr, ChildStdin, ChildStdout, Command},
    sync::Mutex,
    task::JoinHandle,
    time::timeout,
};

const SCRIPT: &str = include_str!("../../../src/main/computer/helper.ps1");
const BOOTSTRAP: &str = "Invoke-Expression $env:CLF_HELPER";
const STARTUP: Duration = Duration::from_secs(10);
const EXIT: Duration = Duration::from_secs(2);
const MALFORMED: &str = "The desktop helper returned a malformed protocol response.";

#[derive(Serialize)]
#[serde(tag = "op", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub(super) enum Request<'a> {
    Warm,
    Cursor,
    Windows,
    Active,
    FindUi {
        #[serde(skip_serializing_if = "Option::is_none")]
        id: Option<i64>,
        query: &'a str,
        role: &'a str,
        max_results: i64,
    },
    Snapshot {
        #[serde(skip_serializing_if = "Option::is_none")]
        id: Option<i64>,
        include_screenshot: bool,
        include_ui: bool,
        max_width: i64,
        max_results: i64,
        #[serde(skip_serializing_if = "Option::is_none")]
        file: Option<&'a Path>,
    },
    Capture {
        #[serde(skip_serializing_if = "Option::is_none")]
        id: Option<i64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        region: Option<Rect>,
        full: bool,
        max_width: i64,
        file: &'a Path,
    },
    Act {
        actions: &'a [Step],
        #[serde(skip_serializing_if = "Option::is_none")]
        frame: Option<&'a Frame>,
    },
    ReadClipboard,
    WriteClipboard {
        text: &'a str,
    },
}

impl Request<'_> {
    fn limit(&self) -> Duration {
        Duration::from_secs(match self {
            Self::Windows | Self::Active | Self::Cursor => 5,
            Self::FindUi { .. } => 8,
            Self::Act { .. } => 15,
            Self::Warm
            | Self::Snapshot { .. }
            | Self::Capture { .. }
            | Self::ReadClipboard
            | Self::WriteClipboard { .. } => 10,
        })
    }
}

#[derive(Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub(super) enum Step {
    ClickUi {
        #[serde(flatten)]
        target: Target,
    },
    SetValueUi {
        #[serde(flatten)]
        target: Target,
        value: String,
    },
    Move {
        x: i64,
        y: i64,
    },
    Click {
        x: i64,
        y: i64,
        button: Button,
    },
    DoubleClick {
        x: i64,
        y: i64,
        button: Button,
    },
    Scroll {
        x: i64,
        y: i64,
        scroll_x: i64,
        scroll_y: i64,
    },
    Drag {
        xs: Vec<i64>,
        ys: Vec<i64>,
        button: Button,
    },
    Type {
        text: String,
    },
    Keypress {
        keys: Vec<String>,
    },
    Focus {
        window: i64,
    },
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Target {
    pub window: i64,
    pub snapshot_id: u32,
    pub runtime_key: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Frame {
    pub id: u64,
    pub window: Option<i64>,
    pub region: Rect,
    pub window_geometry: Option<Rect>,
    pub capture_mode: CaptureMode,
    #[serde(skip)]
    pub width: i64,
    #[serde(skip)]
    pub height: i64,
}

#[derive(Debug, Deserialize)]
pub(super) struct Refusal {
    error_code: String,
    message: String,
    #[serde(default)]
    pub completed_count: usize,
    pub failed_index: Option<usize>,
}

impl fmt::Display for Refusal {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.error_code, self.message)
    }
}

impl std::error::Error for Refusal {}

#[derive(Default)]
pub(super) struct Helper(Mutex<Slot>);

#[derive(Default)]
struct Slot {
    process: Option<Process>,
    generation: u64,
}

impl Slot {
    fn live(&mut self) -> Option<Process> {
        let mut process = self.process.take()?;
        matches!(process.child.try_wait(), Ok(None)).then_some(process)
    }
}

impl Helper {
    pub(super) async fn request<T: DeserializeOwned>(&self, request: &Request<'_>) -> Result<T> {
        let mut slot = self.0.lock().await;
        let mut process = match slot.live() {
            Some(process) => process,
            None => {
                let process = Process::start()?;
                slot.generation += 1;
                process
            }
        };
        let (accepted, reply) = match process.exchange(request).await {
            Ok(answer) => answer,
            Err(error) => {
                process.stop().await;
                return Err(error);
            }
        };
        slot.process = Some(process);
        if !accepted {
            let refusal: Refusal = serde_json::from_value(reply).context(MALFORMED)?;
            return Err(refusal.into());
        }
        serde_json::from_value(reply).context(MALFORMED)
    }

    pub(super) async fn generation(&self) -> Option<u64> {
        let mut slot = self.0.lock().await;
        slot.process = slot.live();
        slot.process.is_some().then_some(slot.generation)
    }

    pub(super) async fn shutdown(&self) {
        if let Some(process) = self.0.lock().await.process.take() {
            process.stop().await;
        }
    }
}

struct Process {
    child: Box<dyn ChildWrapper>,
    input: ChildStdin,
    output: Lines<BufReader<ChildStdout>>,
    failure: JoinHandle<Option<String>>,
    ready: bool,
}

impl Process {
    fn start() -> Result<Self> {
        let system: PathBuf = env::var_os("SystemRoot")
            .context("Could not start PowerShell: SystemRoot is not set")?
            .into();
        let bootstrap: Vec<u8> = BOOTSTRAP
            .encode_utf16()
            .flat_map(u16::to_le_bytes)
            .collect();
        let mut cmd = Command::new(system.join(r"System32\WindowsPowerShell\v1.0\powershell.exe"));
        cmd.args([
            "-NoProfile",
            "-NonInteractive",
            "-NoLogo",
            "-EncodedCommand",
        ])
        .arg(STANDARD.encode(bootstrap))
        .env("CLF_HELPER", SCRIPT)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
        for key in SECRETS {
            cmd.env_remove(key);
        }
        let mut group = CommandWrap::from(cmd);
        group.wrap(KillOnDrop);
        #[cfg(unix)]
        group.wrap(process_wrap::tokio::ProcessGroup::leader());
        #[cfg(windows)]
        {
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            group.wrap(process_wrap::tokio::CreationFlags(CREATE_NO_WINDOW));
            group.wrap(process_wrap::tokio::JobObject);
        }
        let mut child = group
            .spawn()
            .map_err(|error| anyhow!("Could not start PowerShell: {error}"))?;
        let input = child.stdin().take().context("Missing helper input")?;
        let output = child.stdout().take().context("Missing helper output")?;
        let errors = child.stderr().take().context("Missing helper errors")?;
        Ok(Self {
            child,
            input,
            output: BufReader::new(output).lines(),
            failure: tokio::spawn(first_error(errors)),
            ready: false,
        })
    }

    async fn exchange(&mut self, request: &Request<'_>) -> Result<(bool, Value)> {
        let grace = if self.ready { Duration::ZERO } else { STARTUP };
        let answer = timeout(request.limit() + grace, self.converse(request))
            .await
            .context("The desktop helper did not answer in time.")??;
        let Some(line) = answer else {
            let cause = match timeout(EXIT, &mut self.failure).await {
                Ok(Ok(Some(line))) => line,
                _ => "the helper process exited unexpectedly".to_owned(),
            };
            bail!("Desktop helper failed: {cause}");
        };
        let reply: Value =
            serde_json::from_str(&line).context("The desktop helper returned malformed JSON.")?;
        let accepted = reply["ok"].as_bool().context(MALFORMED)?;
        self.ready = true;
        Ok((accepted, reply))
    }

    async fn converse(&mut self, request: &Request<'_>) -> Result<Option<String>> {
        let mut line = serde_json::to_vec(request)?;
        line.push(b'\n');
        self.input
            .write_all(&line)
            .await
            .map_err(|error| anyhow!("Could not send a desktop helper request: {error}"))?;
        while let Some(line) = self.output.next_line().await? {
            let line = line.trim().trim_start_matches('\u{feff}');
            if !line.is_empty() {
                return Ok(Some(line.to_owned()));
            }
        }
        Ok(None)
    }

    async fn stop(mut self) {
        drop(self.input);
        let _ = self.child.start_kill();
        let _ = timeout(EXIT, self.child.wait()).await;
    }
}

async fn first_error(stderr: ChildStderr) -> Option<String> {
    let mut lines = BufReader::new(stderr).split(b'\n');
    let mut first = None;
    let mut readable = true;
    while let Ok(Some(line)) = lines.next_segment().await {
        let line = String::from_utf8_lossy(&line);
        readable &= !line.starts_with("#< CLIXML");
        if readable && first.is_none() && !line.trim().is_empty() {
            first = Some(line.trim().chars().take(300).collect());
        }
    }
    first
}
