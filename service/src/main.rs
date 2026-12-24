mod chat;
mod code;
mod computer;
mod config;
mod control;
mod history;
mod isolation;
mod mcp;
mod recording;
mod session;
mod store;
mod terminal;
mod tunnel;

use anyhow::{Context, Result, bail, ensure};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use config::Config;
use parking_lot::{Mutex, RwLock};
use serde_json::{Value, json};
use std::{
    collections::VecDeque,
    env, fs,
    io::{ErrorKind, Write},
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};
use store::Store;
use terminal::Terminal;
use tokio::{net::TcpListener, sync::watch, task::JoinHandle, time::timeout};
use tokio_util::sync::CancellationToken;

struct Endpoint {
    stop: CancellationToken,
    http: JoinHandle<std::io::Result<()>>,
    tunnel: tunnel::Tunnel,
    desktop: tunnel::Tunnel,
}

struct App {
    sender: std::sync::OnceLock<std::sync::Weak<chat::Sender>>,
    profile: PathBuf,
    config: RwLock<Config>,
    store: Store,
    recording: recording::Recording,
    terminal: Terminal,
    computer: computer::Desktop,
    shutdown: CancellationToken,
    events: watch::Sender<u64>,
    logs: Mutex<VecDeque<String>>,
    schema: RwLock<Value>,
    desktop_schema: RwLock<Value>,
    status: RwLock<Value>,
    endpoint: tokio::sync::Mutex<Option<Endpoint>>,
}

fn token() -> String {
    URL_SAFE_NO_PAD.encode(rand::random::<[u8; 32]>())
}

fn write_private(path: &Path, bytes: &[u8]) -> Result<()> {
    let mut file =
        tempfile::NamedTempFile::new_in(path.parent().context("Missing profile directory")?)?;
    file.write_all(bytes)?;
    file.as_file().sync_all()?;
    file.persist(path)?;
    Ok(())
}

fn credential(path: &Path) -> Result<String> {
    match fs::read_to_string(path) {
        Ok(value) => {
            let value = value.trim();
            ensure!(
                !value.is_empty()
                    && value
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b)),
                "Invalid credential file"
            );
            Ok(value.to_owned())
        }
        Err(error) if error.kind() == ErrorKind::NotFound => {
            let value = token();
            write_private(path, value.as_bytes())?;
            Ok(value)
        }
        Err(error) => Err(error.into()),
    }
}

impl App {
    fn config(&self) -> Config {
        self.config.read().clone()
    }
    fn connection(&self) -> Value {
        self.status.read().clone()
    }
    fn notify(&self) {
        self.events.send_modify(|revision| *revision += 1)
    }
    fn log(&self, message: &str) {
        let mut logs = self.logs.lock();
        if logs.len() == 500 {
            logs.pop_front();
        }
        logs.push_back(message.to_owned());
    }
    fn unpublish(&self) -> Result<()> {
        for name in ["mcp-url", "desktop-mcp-url"] {
            if let Err(error) = fs::remove_file(self.profile.join(name))
                && error.kind() != ErrorKind::NotFound
            {
                return Err(error.into());
            }
        }
        Ok(())
    }

    async fn connect(self: &Arc<Self>) -> Result<()> {
        let mut active = self.endpoint.lock().await;
        self.start(&mut active).await
    }

    async fn apply_tunnel_settings(self: &Arc<Self>) -> Result<()> {
        let mut active = self.endpoint.lock().await;
        if active.is_some() {
            self.stop(&mut active).await?;
            self.start(&mut active).await?;
        }
        Ok(())
    }

    async fn start(self: &Arc<Self>, active: &mut Option<Endpoint>) -> Result<()> {
        ensure!(!self.shutdown.is_cancelled(), "Service stopping");
        if active.is_some() {
            return Ok(());
        }
        let secret = match env::var("COS_TOKEN") {
            Ok(value) => value,
            Err(env::VarError::NotPresent) => credential(&self.profile.join("token"))?,
            Err(e) => return Err(e.into()),
        };
        ensure!(
            !secret.is_empty()
                && secret
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b)),
            "Invalid COS_TOKEN"
        );
        let port = env::var("COS_PORT")
            .ok()
            .map(|s| s.parse::<u16>())
            .transpose()?
            .unwrap_or(0);
        let listener = TcpListener::bind(("127.0.0.1", port)).await?;
        let address = listener.local_addr()?;
        let path = mcp::CORE.path(&secret);
        let tunnel_id = self.config().tunnel.tunnel_id;
        let stop = CancellationToken::new();
        let guard = stop.clone().drop_guard();
        *self.schema.write() = Value::Null;
        *self.desktop_schema.write() = Value::Null;
        let router = mcp::router(self.clone(), &secret, stop.clone());
        let drain = stop.clone().cancelled_owned();
        let http = tokio::spawn(async move {
            axum::serve(listener, router)
                .with_graceful_shutdown(drain)
                .await
        });
        let host = address.to_string();
        let pending = tunnel::start(self, &host, &path, &tunnel_id);
        let (base, provider) = tokio::select! {
            result=pending=>result?,
            _=self.shutdown.cancelled()=>bail!("Service stopping"),
        };
        write_private(
            &self.profile.join("mcp-url"),
            format!("{base}{path}\n").as_bytes(),
        )?;
        *active = Some(Endpoint {
            stop: guard.disarm(),
            http,
            tunnel: provider,
            desktop: tunnel::Tunnel::default(),
        });
        *self.status.write() = json!({"state":"connected","port":address.port()});
        self.log("Core connected");
        self.notify();
        if cfg!(windows)
            && let Some(endpoint) = active.as_mut()
        {
            self.warm_desktop();
            tokio::select! {
                result = self.publish_desktop(&host, &base, &secret) => match result {
                    Ok(provider) => endpoint.desktop = provider,
                    Err(error) => self.log(&format!("Desktop unavailable: {error}")),
                },
                _ = self.shutdown.cancelled() => (),
            }
        }
        Ok(())
    }

    async fn publish_desktop(
        self: &Arc<Self>,
        host: &str,
        base: &str,
        secret: &str,
    ) -> Result<tunnel::Tunnel> {
        let path = mcp::DESKTOP.path(secret);
        let provider = if tunnel::shares_origin(self) {
            tunnel::Tunnel::default()
        } else {
            let tunnel_id = self.config().tunnel.desktop_tunnel_id;
            tunnel::start(self, host, &path, &tunnel_id).await?.1
        };
        write_private(
            &self.profile.join("desktop-mcp-url"),
            format!("{base}{path}\n").as_bytes(),
        )?;
        Ok(provider)
    }

    fn warm_desktop(self: &Arc<Self>) {
        let config = self.config();
        if !config.allows("screen") && !config.allows("control") {
            return;
        }
        let app = self.clone();
        tokio::spawn(async move {
            tokio::select! {
                result = app.computer.warm() => if let Err(error) = result {
                    app.log(&format!("Desktop helper unavailable: {error}"));
                },
                _ = app.shutdown.cancelled() => (),
            }
        });
    }

    async fn disconnect(&self) -> Result<()> {
        let mut active = self.endpoint.lock().await;
        self.stop(&mut active).await
    }

    async fn stop(&self, active: &mut Option<Endpoint>) -> Result<()> {
        if let Some(mut endpoint) = active.take() {
            endpoint.stop.cancel();
            let publication = self.unpublish();
            *self.status.write() = json!({"state":"disconnected"});
            self.log("Core disconnected");
            self.notify();
            let tunnel = endpoint.tunnel.stop().await;
            let desktop = endpoint.desktop.stop().await;
            match timeout(Duration::from_secs(40), &mut endpoint.http).await {
                Ok(result) => result??,
                Err(_) => {
                    endpoint.http.abort();
                    bail!("Core drain exceeded 40 seconds")
                }
            }
            tunnel?;
            desktop?;
            publication?;
        }
        Ok(())
    }
}

async fn controls() -> Result<TcpListener> {
    if let Ok(port) = env::var("COS_CONTROL_PORT") {
        return Ok(TcpListener::bind(("127.0.0.1", port.parse::<u16>()?)).await?);
    }
    for port in 8765..=8769 {
        match TcpListener::bind(("127.0.0.1", port)).await {
            Ok(listener) => return Ok(listener),
            Err(e) if e.kind() == ErrorKind::AddrInUse => continue,
            Err(e) => return Err(e.into()),
        }
    }
    bail!("Local control ports are in use")
}

async fn signal() -> Result<()> {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{SignalKind, signal};
        let mut term = signal(SignalKind::terminate())?;
        tokio::select! {_=term.recv()=>(), result=tokio::signal::ctrl_c()=>result?}
    }
    #[cfg(windows)]
    tokio::signal::ctrl_c().await?;
    Ok(())
}

fn main() -> Result<()> {
    #[cfg(target_os = "linux")]
    {
        use nix::{errno::Errno, sys::wait::wait};
        nix::sys::prctl::set_child_subreaper(true)?;
        let mut args = env::args_os().skip(1);
        if args.next().as_deref() == Some(std::ffi::OsStr::new("--wait-for-node")) {
            let status = std::process::Command::new("node").args(args).status()?;
            loop {
                match wait() {
                    Ok(_) | Err(Errno::EINTR) => continue,
                    Err(Errno::ECHILD) => break,
                    Err(error) => return Err(error.into()),
                }
            }
            std::process::exit(status.code().unwrap_or(1));
        }
    }
    run()
}

#[tokio::main]
async fn run() -> Result<()> {
    let profile = env::var_os("COS_DATA_DIR")
        .map(PathBuf::from)
        .or_else(|| dirs::config_dir().map(|d| d.join("chat-on-steroids")))
        .context("Missing profile path")?;
    let state = profile.join("state");
    fs::create_dir_all(&state)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&state, fs::Permissions::from_mode(0o700))?;
    }
    let lock = fs::File::options()
        .create(true)
        .truncate(false)
        .write(true)
        .open(state.join("service.lock"))?;
    lock.try_lock().context("Profile is already in use")?;
    let listener = controls().await?;
    let address = listener.local_addr()?;
    let bearer = credential(&state.join("local-token"))?;
    let app = Arc::new(App {
        sender: Default::default(),
        config: RwLock::new(Config::load(&profile)?),
        store: Store::open(&state.join("core.sqlite"))?,
        recording: recording::Recording::new().await,
        profile,
        terminal: Terminal::default(),
        computer: computer::Desktop::default(),
        shutdown: CancellationToken::new(),
        events: watch::channel(0).0,
        logs: Mutex::default(),
        schema: RwLock::default(),
        desktop_schema: RwLock::default(),
        status: RwLock::new(json!({"state":"disconnected"})),
        endpoint: tokio::sync::Mutex::new(None),
    });
    app.unpublish()?;
    isolation::reap(&app)?;
    app.observe_broker();
    app.retain_history();
    let chat = match chat::start(app.clone()).await {
        Ok(listener) => Some(listener),
        Err(error) => {
            app.log(&format!("Private chat unavailable: {error}"));
            None
        }
    };
    let owner = control::router(app.clone(), bearer);
    let drain = app.shutdown.clone().cancelled_owned();
    let mut admin = tokio::spawn(async move {
        axum::serve(listener, owner)
            .with_graceful_shutdown(drain)
            .await
    });
    let running = async {
        if let Err(error) = app.connect().await {
            app.log("Core unavailable. Check tunnel settings and credentials.");
            eprintln!("Core connection failed: {error}");
        }
        println!("http://{address}");
        std::future::pending::<()>().await
    };
    let reason = tokio::select! {
        _=running=>Ok(()),
        result=signal()=>result,
        result=&mut admin=>Err(anyhow::anyhow!("Owner listener ended: {result:?}")),
    };
    app.shutdown.cancel();
    let drained = timeout(Duration::from_secs(40), async {
        let disconnect = app.disconnect().await;
        if !admin.is_finished() {
            admin.await??;
        }
        if let Some(listener) = chat {
            listener.await??;
        }
        disconnect
    })
    .await;
    let cleaned = timeout(Duration::from_secs(15), async {
        app.computer.shutdown().await;
        app.terminal.shutdown().await
    })
    .await;
    app.recording.shutdown().await?;
    cleaned.context("Child cleanup exceeded 15 seconds")??;
    drained.context("HTTP drain exceeded 40 seconds")??;
    reason
}
