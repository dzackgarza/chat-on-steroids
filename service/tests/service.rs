#![cfg(target_os = "linux")]

use nix::{
    sys::signal::{Signal, kill},
    unistd::Pid,
};
use reqwest::blocking::{Client, Response};
use serde_json::{Value, json};
use std::{
    fs,
    io::{BufRead, BufReader, Write},
    net::{Shutdown, TcpListener, TcpStream},
    path::Path,
    process::{Child, Command, Stdio},
    thread::{self, sleep},
    time::{Duration, Instant},
};

fn client() -> Client {
    Client::builder()
        .timeout(Duration::from_secs(10))
        .no_proxy()
        .build()
        .unwrap()
}

struct Service {
    process: Child,
    admin: String,
    bearer: String,
    core: String,
}

impl Drop for Service {
    fn drop(&mut self) {
        if self.process.try_wait().unwrap().is_none() {
            let _ = kill(Pid::from_raw(self.process.id() as i32), Signal::SIGTERM);
            let _ = self.process.wait();
        }
    }
}

fn launch(profile: &Path) -> Command {
    let host = TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap();
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_cos-service"));
    cmd.env_remove("DISPLAY")
        .env_remove("WAYLAND_DISPLAY")
        .env_remove("COS_TOKEN")
        .env("COS_DATA_DIR", profile)
        .env("COS_ROOT", profile.join("workspace"))
        .env("COS_EXTERNAL_URL", format!("http://{host}"))
        .env("COS_PORT", host.port().to_string())
        .env("COS_CONTROL_PORT", "0")
        .stdout(Stdio::piped());
    cmd
}

impl Service {
    fn start(profile: &Path) -> Self {
        let mut process = launch(profile).spawn().unwrap();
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
    fn get(&self, route: &str) -> Value {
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
    fn post(&self, route: &str, data: Value) -> Value {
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
    fn command_enabled(&self, enabled: bool) {
        let base = self.get("/state")["config"].clone();
        let state = self.post(
            "/settings",
            json!({"base":base,"patch":{"capabilities":{"command":enabled}}}),
        );
        assert_eq!(state["config"]["capabilities"]["command"], enabled);
        assert_eq!(state["config"]["roots"], base["roots"]);
    }
    fn stop(&mut self) {
        let since = Instant::now();
        kill(Pid::from_raw(self.process.id() as i32), Signal::SIGTERM).unwrap();
        assert!(self.process.wait().unwrap().success());
        assert!(since.elapsed() < Duration::from_secs(55));
    }
}

fn send(url: &str, body: Value) -> Response {
    client()
        .post(url)
        .header("Accept", "application/json, text/event-stream")
        .header("MCP-Protocol-Version", "2025-06-18")
        .header("x-request-id", "id-for-recovery")
        .json(&body)
        .send()
        .unwrap()
}

fn rpc(url: &str, method: &str, params: Value) -> Value {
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

fn call(url: &str, name: &str, args: Value) -> Value {
    let result = rpc(url, "tools/call", json!({"name":name,"arguments":args}));
    assert_ne!(result["isError"], true, "{result}");
    result["structuredContent"].clone()
}

fn refused(url: &str, name: &str, args: Value) {
    let result = rpc(url, "tools/call", json!({"name":name,"arguments":args}));
    assert_eq!(result["isError"], true, "{result}");
}

fn receipt(url: &str, claim: &str, key: &str) -> Value {
    let data = call(
        url,
        "workstream",
        json!({"workstream":"worker","workstream_id":claim,"action":"receipts","operation_id":key}),
    );
    assert_eq!(data["receipts"].as_array().unwrap().len(), 1);
    data["receipts"][0].clone()
}

fn event(stream: &mut BufReader<Response>) -> Value {
    loop {
        let mut line = String::new();
        assert!(stream.read_line(&mut line).unwrap() > 0);
        if let Some(data) = line.strip_prefix("data:") {
            return serde_json::from_str(data.trim()).unwrap();
        }
    }
}

fn wait_for(path: &Path) {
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

fn pending(url: &str, args: Value) -> TcpStream {
    let url = url::Url::parse(url).unwrap();
    let host = format!("127.0.0.1:{}", url.port().unwrap());
    let mut socket = TcpStream::connect(&host).unwrap();
    let data=json!({"jsonrpc":"2.0","id":9,"method":"tools/call","params":{"name":"exec_command","arguments":args}}).to_string();
    write!(socket,"POST {} HTTP/1.1\r\nHost: {host}\r\nAccept: application/json, text/event-stream\r\nContent-Type: application/json\r\nMCP-Protocol-Version: 2025-06-18\r\nContent-Length: {}\r\n\r\n{data}",url.path(),data.len()).unwrap();
    socket
}

#[test]
fn service() {
    let dir = tempfile::tempdir().unwrap();
    let profile = dir.path();
    let root = profile.join("workspace");
    fs::create_dir(&root).unwrap();
    fs::write(root.join("AGENTS.md"), "first line\nsecond line\n").unwrap();
    fs::write(profile.join("sessions"), "not a history directory").unwrap();
    let mut svc = Service::start(profile);
    let url = &svc.core;
    let pid = svc.process.id();
    assert!(
        client()
            .get(format!("{}/hello", svc.admin))
            .send()
            .unwrap()
            .status()
            .is_success()
    );
    assert!(!launch(profile).output().unwrap().status.success());
    assert_eq!(
        fs::read_to_string(profile.join("mcp-url")).unwrap().trim(),
        url
    );
    assert_eq!(svc.get("/state")["pid"], pid);
    let (base, public) = url.rsplit_once('/').unwrap();
    for key in ["", public] {
        assert_eq!(
            client()
                .get(format!("{}/state", svc.admin))
                .bearer_auth(key)
                .send()
                .unwrap()
                .status(),
            401
        );
    }
    let mut events = BufReader::new(
        client()
            .get(format!("{}/events", svc.admin))
            .bearer_auth(&svc.bearer)
            .send()
            .unwrap(),
    );
    assert_eq!(event(&mut events), svc.get("/state"));
    let secret = "disposable-credential";
    let state = svc.post("/secret", json!({"value":secret}));
    assert_eq!(state["hasApiKey"], true);
    assert!(!state.to_string().contains(secret));
    assert_eq!(event(&mut events), state);
    assert_eq!(
        svc.post("/secret", json!({"key":"openaiApiKey","value":""}))["hasApiKey"],
        false
    );
    assert_eq!(event(&mut events)["hasApiKey"], false);
    drop(events);
    assert_eq!(svc.get("/diagnostics")["checks"][1]["ok"], true);
    let logs = svc.get("/logs");
    assert!(!logs.as_array().unwrap().is_empty() && !logs.to_string().contains(secret));
    let list = || rpc(url, "tools/list", json!({}));
    let initial = list();
    assert_eq!(svc.get("/workstreams")["connectorSchema"], initial);
    let extra = profile.join("extra");
    fs::create_dir(&extra).unwrap();
    svc.post("/roots/add", json!({"name":"aux","path":extra}));
    let added = list();
    assert!(added.to_string().contains("/aux"));
    let raced = thread::scope(|s| {
        let request = s.spawn(list);
        svc.post("/roots/rename", json!({"name":"aux","newName":"renamed"}));
        request.join().unwrap()
    });
    assert_eq!(svc.get("/workstreams")["connectorSchema"], raced);
    let renamed = list();
    assert!(raced == added || raced == renamed);
    assert!(renamed.to_string().contains("/renamed"));
    let start = |name: &str, path: &str| {
        call(
            url,
            "workstream",
            json!({"action":"start","workstream":name,"path":path}),
        )["workstream_id"]
            .as_str()
            .unwrap()
            .to_owned()
    };
    let other = start("other", "/renamed");
    let claim = start("worker", "/home");
    let info = svc.get("/workstreams");
    assert!(!info.to_string().contains(&claim));
    assert_eq!(info["workstreams"].as_array().unwrap().len(), 2);
    assert_eq!(svc.get("/workstreams"), info);
    let deny = |key: &str, marker: &str, cwd: &str| {
        let file = root.join(marker);
        refused(
            url,
            "exec_command",
            json!({"workstream_id":key,"cmd":format!("touch {}",file.display()),"workdir":cwd}),
        );
        assert!(!file.exists());
    };
    call(
        url,
        "read",
        json!({"workstream_id":claim,"paths":["AGENTS.md"],"end_line":1}),
    );
    deny(&claim, "unread", ".");
    call(
        url,
        "read",
        json!({"workstream_id":claim,"paths":["AGENTS.md"],"start_line":2}),
    );
    deny(&claim, "outside", "/tmp");
    for (suffix, marker) in [("", "missing"), ("/invalid", "invalid")] {
        let body = json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"exec_command","arguments":{"workstream_id":claim,"cmd":format!("touch {marker}")}}});
        assert!(!send(&format!("{base}{suffix}"), body).status().is_success());
        assert!(!root.join(marker).exists());
    }
    let args = json!({"cmd":"echo run >> marker && sleep 1 && pwd","operation_id":"first","workstream_id":claim,"yield_time_ms":250,"login":false});
    let running = call(url, "exec_command", args.clone());
    assert_eq!(running["status"], "running");
    let id = &running["session_id"];
    let poll = json!({"workstream_id":claim,"session_id":id,"chars":""});
    let result = thread::scope(|s| {
        let request = s.spawn(|| call(url, "write_stdin", poll.clone()));
        refused(
            url,
            "write_stdin",
            json!({"workstream_id":other,"session_id":id,"chars":""}),
        );
        request.join().unwrap()
    });
    assert_eq!(result["exit_code"], 0);
    assert_eq!(
        result["output"].as_str().unwrap().trim(),
        root.to_str().unwrap()
    );
    assert_eq!(
        receipt(url, &claim, "first")["request_id"],
        "id-for-recovery"
    );
    assert_eq!(call(url, "exec_command", args.clone())["session_id"], *id);
    assert_eq!(fs::read_to_string(root.join("marker")).unwrap(), "run\n");
    let mut repeat = args;
    repeat["operation_id"] = json!("second");
    repeat["yield_time_ms"] = json!(4000);
    assert_ne!(call(url, "exec_command", repeat)["session_id"], *id);
    assert_eq!(
        fs::read_to_string(root.join("marker")).unwrap(),
        "run\nrun\n"
    );
    let socket = pending(
        url,
        json!({"workstream_id":claim,"cmd":"echo once >> lost && sleep 1 && echo recovered","login":false,"operation_id":"lost","yield_time_ms":5000}),
    );
    wait_for(&root.join("lost"));
    socket.shutdown(Shutdown::Both).unwrap();
    drop(socket);
    let since = Instant::now();
    let recovered = loop {
        let r = receipt(url, &claim, "lost");
        if r["status"] != "running" {
            break r;
        }
        assert!(since.elapsed() < Duration::from_secs(4));
        sleep(Duration::from_millis(50));
    };
    assert_eq!(recovered["status"], "completed");
    assert_eq!(recovered["exit_code"], 0);
    assert_eq!(recovered["output"], "recovered\n");
    assert!(recovered["request_id"].is_null());
    assert_eq!(fs::read_to_string(root.join("lost")).unwrap(), "once\n");
    assert_eq!(svc.get("/state")["pid"], pid);
    refused(
        url,
        "workstream",
        json!({"action":"receipts","workstream_id":other,"workstream":"worker","operation_id":"lost"}),
    );
    svc.post("/roots/remove", json!({"name":"renamed"}));
    deny(&other, "revoked-root", ".");
    svc.post("/roots/add", json!({"name":"restored","path":extra}));
    call(
        url,
        "workstream",
        json!({"action":"done","workstream":"other","workstream_id":other}),
    );
    let renewed = call(
        url,
        "workstream",
        json!({"action":"continue","workstream":"other"}),
    );
    assert_ne!(renewed["workstream_id"], other);
    deny(&other, "released", ".");
    let stale = thread::scope(|s| {
        let request = s.spawn(list);
        svc.command_enabled(false);
        request.join().unwrap()
    });
    deny(&claim, "revoked", ".");
    assert!(stale.to_string().contains("exec_command"));
    assert_eq!(svc.get("/workstreams")["connectorSchema"], stale);
    svc.post("/connection/disconnect", json!({}));
    assert!(client().post(url).send().is_err());
    assert!(!profile.join("mcp-url").exists());
    assert_eq!(svc.post("/connection/connect", json!({}))["pid"], pid);
    assert_eq!(receipt(url, &claim, "lost"), recovered);
    svc.command_enabled(true);
    let inflight = pending(
        url,
        json!({"workstream_id":claim,"cmd":"sleep 120 & echo $$ $! > children; wait","login":false,"operation_id":"stop","yield_time_ms":1500}),
    );
    wait_for(&root.join("children"));
    svc.command_enabled(false);
    svc.stop();
    drop(inflight);
    assert!(!profile.join("mcp-url").exists());
    for pid in fs::read_to_string(root.join("children"))
        .unwrap()
        .split_whitespace()
    {
        assert!(
            !Path::new("/proc").join(pid).exists(),
            "remaining child {pid}"
        );
    }
    let mut svc = Service::start(profile);
    assert_eq!(
        svc.get("/state")["config"]["capabilities"]["command"],
        false
    );
    refused(
        &svc.core,
        "exec_command",
        json!({"workstream_id":claim,"cmd":"touch after-restart"}),
    );
    assert!(!root.join("after-restart").exists());
    let interrupted = receipt(&svc.core, &claim, "stop");
    assert_eq!(interrupted["status"], "interrupted");
    assert!(interrupted["exit_code"].is_null() && interrupted["cause"].is_string());
    assert_eq!(receipt(&svc.core, &claim, "lost"), recovered);
    svc.command_enabled(true);
    for (key, dir, marker) in [
        (&other, ".", "stale-restart"),
        (&claim, "/tmp", "outside-restart"),
    ] {
        let path = root.join(marker);
        refused(
            &svc.core,
            "exec_command",
            json!({"workstream_id":key,"workdir":dir,"cmd":format!("touch {}",path.display())}),
        );
        assert!(!path.exists());
    }
    let lost = pending(
        &svc.core,
        json!({"workstream_id":claim,"cmd":"touch uncertain; sleep 0.5","login":false,"operation_id":"incomplete","yield_time_ms":2500}),
    );
    wait_for(&root.join("uncertain"));
    svc.process.kill().unwrap();
    svc.process.wait().unwrap();
    drop(lost);
    let mut svc = Service::start(profile);
    let uncertain = receipt(&svc.core, &claim, "incomplete");
    assert_eq!(uncertain["status"], "unresolved");
    assert!(uncertain["exit_code"].is_null() && uncertain["cause"].is_string());
    svc.stop();
}
