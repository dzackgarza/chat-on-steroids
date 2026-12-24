#[cfg(unix)]
use nix::{
    sys::signal::{Signal, kill},
    unistd::Pid,
};
use reqwest::blocking::{Client, Response};
use serde_json::{Value, json};
#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;
use std::{
    fs,
    io::{BufRead, BufReader, Write},
    net::{TcpListener, TcpStream},
    path::Path,
    process::{Child, Command, Stdio},
    thread::sleep,
    time::{Duration, Instant},
};

pub fn client() -> Client {
    Client::builder()
        .timeout(Duration::from_secs(10))
        .no_proxy()
        .build()
        .unwrap()
}

pub struct Service {
    pub process: Child,
    pub admin: String,
    pub bearer: String,
    pub core: String,
}

impl Drop for Service {
    fn drop(&mut self) {
        if self.process.try_wait().unwrap().is_none() {
            #[cfg(unix)]
            let _ = kill(Pid::from_raw(self.process.id() as i32), Signal::SIGTERM);
            #[cfg(windows)]
            let _ = self.process.kill();
            let _ = self.process.wait();
        }
    }
}

pub fn launch(profile: &Path) -> Command {
    let host = TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap();
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_cos-service"));
    cmd.env_remove("DISPLAY")
        .env_remove("WAYLAND_DISPLAY")
        .env_remove("COS_TOKEN")
        .env_remove("COS_NATS_URL")
        .env_remove("COS_RECORDING_NAMESPACE")
        .env_remove("COS_DATABASE_URL")
        .env("XDG_RUNTIME_DIR", profile)
        .env("XDG_DATA_HOME", profile)
        .env("XDG_CONFIG_HOME", profile)
        .env("XDG_STATE_HOME", profile)
        .env("COS_CRONTAB", profile.join("crontab"))
        .env("COS_DATA_DIR", profile)
        .env("COS_ROOT", profile.join("workspace"))
        .env("COS_EXTERNAL_URL", format!("http://{host}"))
        .env("COS_PORT", host.port().to_string())
        .env("COS_CONTROL_PORT", "0")
        .stdout(Stdio::piped());
    cmd
}

impl Service {
    pub fn spawn(profile: &Path, cmd: &mut Command) -> Self {
        let mut process = cmd.spawn().unwrap();
        let mut ready = String::new();
        BufReader::new(process.stdout.take().unwrap())
            .read_line(&mut ready)
            .unwrap();
        assert!(
            profile.join("mcp-url").is_file(),
            "no Core endpoint published: {ready}"
        );
        let bearer = fs::read_to_string(profile.join("state/local-token")).unwrap();
        let core = fs::read_to_string(profile.join("mcp-url"))
            .unwrap()
            .trim()
            .to_owned();
        Self {
            process,
            admin: ready.trim().to_owned(),
            bearer,
            core,
        }
    }
    pub fn get(&self, route: &str) -> Value {
        client()
            .get(format!("{}{route}", self.admin))
            .bearer_auth(&self.bearer)
            .send()
            .unwrap()
            .error_for_status()
            .unwrap()
            .json()
            .unwrap()
    }
    pub fn reply(&self, route: &str, data: Value) -> (u16, Value) {
        let response = client()
            .post(format!("{}{route}", self.admin))
            .bearer_auth(&self.bearer)
            .json(&data)
            .send()
            .unwrap();
        (response.status().as_u16(), response.json().unwrap())
    }

    pub fn post(&self, route: &str, data: Value) -> Value {
        let response = client()
            .post(format!("{}{route}", self.admin))
            .bearer_auth(&self.bearer)
            .json(&data)
            .send()
            .unwrap();
        assert!(
            response.status().is_success(),
            "{route}: {}",
            response.text().unwrap()
        );
        response.json().unwrap()
    }
}

pub fn send(url: &str, body: Value) -> Response {
    client()
        .post(url)
        .header("Accept", "application/json, text/event-stream")
        .header("MCP-Protocol-Version", "2025-06-18")
        .header("x-request-id", "id-for-recovery")
        .json(&body)
        .send()
        .unwrap()
}

pub fn rpc(url: &str, method: &str, params: Value) -> Value {
    let response = send(
        url,
        json!({"jsonrpc":"2.0","id":1,"method":method,"params":params}),
    );
    let status = response.status();
    let body = response.text().unwrap();
    assert!(status.is_success(), "MCP {status} {body}");
    let msg: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(msg["id"], 1);
    assert!(msg["error"].is_null(), "{msg}");
    msg["result"].clone()
}

pub fn call(url: &str, name: &str, args: Value) -> Value {
    let result = rpc(url, "tools/call", json!({"name":name,"arguments":args}));
    assert_ne!(result["isError"], true, "{result}");
    result["structuredContent"].clone()
}

pub fn refused(url: &str, name: &str, args: Value) {
    let result = rpc(url, "tools/call", json!({"name":name,"arguments":args}));
    assert_eq!(result["isError"], true, "{result}");
}

pub fn receipt(url: &str, claim: &str, key: &str) -> Value {
    page(url, claim, key, json!({}))
}

pub fn page(url: &str, claim: &str, key: &str, mut args: Value) -> Value {
    args["workstream"] = json!("worker");
    args["workstream_id"] = json!(claim);
    args["action"] = json!("receipts");
    args["operation_id"] = json!(key);
    let data = call(url, "workstream", args);
    assert_eq!(data["receipts"].as_array().unwrap().len(), 1);
    data["receipts"][0].clone()
}

pub fn wait_for(path: &Path) {
    let start = Instant::now();
    while !path.exists() {
        assert!(
            start.elapsed() < Duration::from_secs(4),
            "command did not create {}",
            path.display()
        );
        sleep(Duration::from_millis(10));
    }
}

pub fn pending(url: &str, name: &str, args: Value) -> TcpStream {
    let url = url::Url::parse(url).unwrap();
    let host = format!("127.0.0.1:{}", url.port().unwrap());
    let mut socket = TcpStream::connect(&host).unwrap();
    let data=json!({"jsonrpc":"2.0","id":9,"method":"tools/call","params":{"name":name,"arguments":args}}).to_string();
    write!(socket,"POST {} HTTP/1.1\r\nHost: {host}\r\nAccept: application/json, text/event-stream\r\nContent-Type: application/json\r\nMCP-Protocol-Version: 2025-06-18\r\nContent-Length: {}\r\n\r\n{data}",url.path(),data.len()).unwrap();
    socket
}

pub fn start(profile: &Path, trace: &str) -> Service {
    let base = launch(profile);
    let mut cmd = Command::new("strace");
    cmd.args(["-D", "-f", "-qq", "-e", "trace=connect", "-o"])
        .arg(profile.join(trace))
        .arg(base.get_program())
        .args(base.get_args())
        .stdout(Stdio::piped());
    for (name, value) in base.get_envs() {
        if let Some(value) = value {
            cmd.env(name, value);
        } else {
            cmd.env_remove(name);
        }
    }
    Service::spawn(profile, &mut cmd)
}

pub fn offline_profile() -> tempfile::TempDir {
    let mut builder = tempfile::Builder::new();
    #[cfg(unix)]
    builder.permissions(fs::Permissions::from_mode(0o700));
    let dir = builder.tempdir().unwrap();
    fs::create_dir(dir.path().join("workspace")).unwrap();
    fs::write(dir.path().join("sessions"), "not a history directory").unwrap();
    dir
}

pub fn event(stream: &mut BufReader<Response>) -> Value {
    loop {
        let mut line = String::new();
        assert!(stream.read_line(&mut line).unwrap() > 0);
        if let Some(data) = line.strip_prefix("data:") {
            return serde_json::from_str(data.trim()).unwrap();
        }
    }
}
