#![cfg(target_os = "linux")]

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use nix::{
    sys::signal::{Signal, kill},
    unistd::Pid,
};
use reqwest::blocking::{Client, Response};
use rusqlite::{Connection, OptionalExtension};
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
    page(url, claim, key, json!({}))
}

fn page(url: &str, claim: &str, key: &str, mut args: Value) -> Value {
    args["workstream"] = json!("worker");
    args["workstream_id"] = json!(claim);
    args["action"] = json!("receipts");
    args["operation_id"] = json!(key);
    let data = call(url, "workstream", args);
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

fn pending(url: &str, name: &str, args: Value) -> TcpStream {
    let url = url::Url::parse(url).unwrap();
    let host = format!("127.0.0.1:{}", url.port().unwrap());
    let mut socket = TcpStream::connect(&host).unwrap();
    let data=json!({"jsonrpc":"2.0","id":9,"method":"tools/call","params":{"name":name,"arguments":args}}).to_string();
    write!(socket,"POST {} HTTP/1.1\r\nHost: {host}\r\nAccept: application/json, text/event-stream\r\nContent-Type: application/json\r\nMCP-Protocol-Version: 2025-06-18\r\nContent-Length: {}\r\n\r\n{data}",url.path(),data.len()).unwrap();
    socket
}

fn offline_profile() -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    fs::create_dir(dir.path().join("workspace")).unwrap();
    fs::write(dir.path().join("sessions"), "not a history directory").unwrap();
    dir
}

fn check_pages(svc: &Service, claim: &str, full: &Value) {
    let read = |options| page(&svc.core, claim, "lost", options);
    let first = read(json!({"max_bytes":11}));
    assert_eq!(first["output"], "recovered\n");
    assert_eq!(first["next_cursor"], 10);
    let middle = thread::scope(|s| {
        let replay = s.spawn(|| read(json!({"cursor":0,"max_bytes":11})));
        let observer = s.spawn(|| svc.get("/workstreams"));
        let middle = read(json!({"cursor":first["next_cursor"],"max_bytes":7}));
        assert_eq!(replay.join().unwrap(), first);
        let state = observer.join().unwrap();
        let worker = state["workstreams"]
            .as_array()
            .unwrap()
            .iter()
            .find(|w| w["id"] == "worker")
            .unwrap();
        assert!(
            worker["receipts"]
                .as_array()
                .unwrap()
                .contains(&full["session_id"])
        );
        assert!(!state.to_string().contains(claim));
        middle
    });
    assert_eq!(middle["output"], "é界");
    assert_eq!(middle["next_cursor"], 15);
    let last = read(json!({"cursor":middle["next_cursor"]}));
    assert_eq!(last["output"], "🦀");
    assert_eq!(last.get("next_cursor"), Some(&Value::Null));
    assert_eq!(read(json!({"cursor":15,"max_bytes":4})), last);
    for part in [first, middle, last] {
        assert_eq!(part["session_id"], full["session_id"]);
        assert_eq!(part["byte_length"], full["byte_length"]);
        assert_eq!(part["remote_receipt"], "unknown");
    }
    for (cursor, budget) in [(11, 4), (15, 3)] {
        refused(
            &svc.core,
            "workstream",
            json!({"workstream":"worker","action":"receipts","workstream_id":claim,"operation_id":"lost","cursor":cursor,"max_bytes":budget}),
        );
    }
    assert_eq!(read(json!({})), *full);
}

fn lost_registration(
    profile: &Path,
    svc: &mut Service,
    db: &Connection,
    request: &Value,
) -> String {
    let socket = pending(&svc.core, "workstream", request.clone());
    socket.shutdown(Shutdown::Read).unwrap();
    let since = Instant::now();
    let original: String = loop {
        if let Some(token) = db
            .query_row(
                "SELECT token FROM claims WHERE name='worker' AND released=0",
                [],
                |row| row.get(0),
            )
            .optional()
            .unwrap()
        {
            break token;
        }
        assert!(
            since.elapsed() < Duration::from_secs(4),
            "registration never committed"
        );
        sleep(Duration::from_millis(10));
    };
    drop(socket);
    svc.stop();
    *svc = Service::start(profile);
    let recovered = call(&svc.core, "workstream", request.clone());
    assert_eq!(recovered["workstream_id"], original);
    assert_eq!(call(&svc.core, "workstream", request.clone()), recovered);
    for route in ["/workstreams", "/state", "/logs"] {
        let state = svc.get(route).to_string();
        assert!(!state.contains(&original));
        assert!(!state.contains(request["registration_key"].as_str().unwrap()));
    }
    original
}

#[test]
fn registration_recovery_and_result_retirement() {
    let dir = offline_profile();
    let profile = dir.path();
    fs::create_dir(profile.join("workspace/sub")).unwrap();
    let mut svc = Service::start(profile);
    let db = Connection::open(profile.join("state/core.sqlite")).unwrap();
    let peer = call(
        &svc.core,
        "workstream",
        json!({"action":"start","workstream":"peer","path":"/home"}),
    );
    let key = || URL_SAFE_NO_PAD.encode(rand::random::<[u8; 32]>());
    let start =
        json!({"action":"start","workstream":"worker","path":"/home","registration_key":key()});
    let claim = lost_registration(profile, &mut svc, &db, &start);
    let url = &svc.core;
    let reference = call(url, "workstream", start.clone())["executionReference"].clone();
    for request in [
        json!({"action":"start","workstream":"worker","path":"/home"}),
        json!({"action":"start","workstream":"worker","path":"/home","registration_key":key()}),
        json!({"action":"start","workstream":"worker","path":"/home/sub","registration_key":start["registration_key"]}),
        json!({"action":"start","workstream":"different","path":"/home","registration_key":start["registration_key"]}),
        json!({"action":"start","workstream":"invalid","path":"/home","registration_key":URL_SAFE_NO_PAD.encode([1u8;31])}),
        json!({"action":"continue","workstream":reference}),
        json!({"action":"receipts","workstream":"worker"}),
    ] {
        refused(url, "workstream", request);
    }
    refused(url, "exec_command", json!({"cmd":"touch unclaimed"}));
    refused(
        url,
        "exec_command",
        json!({"cmd":"touch unclaimed","workstream_id":reference}),
    );
    assert!(!profile.join("workspace/unclaimed").exists());
    let run = |svc: &Service, token: &str| {
        let args = json!({"cmd":"printf retained","login":false,"workstream_id":token,"operation_id":"keep"});
        let result = call(&svc.core, "exec_command", args);
        assert_eq!(result["output"], "retained");
        result["session_id"].as_i64().unwrap()
    };
    let retired = |session: i64| {
        assert!(db.prepare("SELECT 1 FROM commands WHERE session_id=? AND operation_id='keep' AND status='completed' AND command='' AND output=''").unwrap().exists([session]).unwrap());
    };
    let first = run(&svc, &claim);
    let done = json!({"action":"done","workstream":"worker","workstream_id":claim});
    let tty = call(
        url,
        "exec_command",
        json!({"cmd":"stty -echo; printf early; touch ready; read line; printf 'late=%s' \"$line\"","login":false,"shell":"bash","workstream_id":claim,"operation_id":"tty","tty":true,"yield_time_ms":250}),
    );
    wait_for(&profile.join("workspace/ready"));
    assert_eq!(tty["status"], "running");
    assert!(tty["offered_at"].is_null());
    refused(url, "workstream", done.clone());
    assert_eq!(receipt(url, &claim, "keep")["output"], "retained");
    let finished = call(
        url,
        "write_stdin",
        json!({"session_id":tty["session_id"],"workstream_id":claim,"chars":"hello\n","yield_time_ms":3000}),
    );
    let terminal = receipt(url, &claim, "tty");
    assert_eq!(terminal["session_id"], tty["session_id"]);
    assert_eq!(terminal["output"], "earlylate=hello");
    assert_eq!(terminal["exit_code"], 0);
    assert_eq!(terminal["offered_at"], finished["offered_at"]);
    assert!(terminal["offered_at"].as_i64().unwrap() > 0);
    assert_eq!(terminal["remote_receipt"], "unknown");
    db.execute(
        "UPDATE claims SET activity=unixepoch()-121 WHERE token=?",
        [&claim],
    )
    .unwrap();
    refused(
        url,
        "workstream",
        json!({"action":"continue","workstream":"worker","registration_key":start["registration_key"]}),
    );
    call(url, "workstream", done);
    retired(first);
    refused(url, "workstream", start.clone());
    let resume = json!({"action":"continue","workstream":"worker","registration_key":key()});
    let next = lost_registration(profile, &mut svc, &db, &resume);
    let second = run(&svc, &next);
    assert_ne!(first, second);
    db.execute(
        "UPDATE claims SET activity=unixepoch()-121 WHERE token=?",
        [&next],
    )
    .unwrap();
    let replacement = call(
        &svc.core,
        "workstream",
        json!({"action":"continue","workstream":reference}),
    );
    retired(second);
    for (request, token) in [(start, claim), (resume, next)] {
        refused(&svc.core, "workstream", request);
        refused(
            &svc.core,
            "workstream",
            json!({"action":"receipts","workstream":"worker","workstream_id":token,"operation_id":"keep"}),
        );
        refused(
            &svc.core,
            "exec_command",
            json!({"workstream_id":token,"cmd":"touch stale"}),
        );
    }
    assert!(!profile.join("workspace/stale").exists());
    let third = run(&svc, replacement["workstream_id"].as_str().unwrap());
    assert_ne!(second, third);
    run(&svc, peer["workstream_id"].as_str().unwrap());
    let count: i64 = db
        .query_row(
            "SELECT count(*) FROM claims WHERE name='worker'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(count, 3);
}

#[test]
fn terminal_evidence() {
    let dir = offline_profile();
    let svc = Service::start(dir.path());
    let url = &svc.core;
    let worker = call(
        url,
        "workstream",
        json!({"action":"start","workstream":"worker","path":"/home"}),
    );
    let claim = worker["workstream_id"].as_str().unwrap();
    let execute = |operation: &str, cmd: &str| {
        let result = call(
            url,
            "exec_command",
            json!({"cmd":cmd,"shell":"bash","login":false,"workstream_id":claim,"operation_id":operation}),
        );
        let stored = receipt(url, claim, operation);
        assert_eq!(stored["session_id"], result["session_id"]);
        assert_eq!(stored["request_id"], "id-for-recovery");
        assert_eq!(stored["remote_receipt"], "unknown");
        assert_eq!(stored["offered_at"], result["offered_at"]);
        stored
    };
    let empty = execute("silent", "true");
    assert_eq!(empty["status"], "completed");
    assert_eq!(empty["exit_code"], 0);
    assert_eq!(empty["output"], "");
    assert_eq!(empty["byte_length"], 0);
    assert_eq!(empty.get("next_cursor"), Some(&Value::Null));
    let signal = execute("signal", "printf stopping; kill -TERM $$");
    assert_eq!(signal["status"], "interrupted");
    assert!(signal["exit_code"].is_null());
    assert_eq!(signal["output"], "stopping");
    let exit = Command::new("bash")
        .args(["-c", "kill -TERM $$"])
        .status()
        .unwrap();
    assert_eq!(
        signal["cause"],
        portable_pty::ExitStatus::from(exit).to_string()
    );
    let large = execute(
        "large",
        "printf start; head -c 1048576 /dev/zero | tr '\\0' x; printf end",
    );
    assert_eq!(large["raw_bytes"], 1048584);
    assert_eq!(large["truncated"], true);
    let output = large["output"].as_str().unwrap();
    assert_eq!(large["byte_length"], output.len());
    assert!(
        output.len() <= 1048576 && output.starts_with("startxxx") && output.ends_with("xxxend")
    );
}

#[test]
fn service() {
    let dir = offline_profile();
    let profile = dir.path();
    let root = profile.join("workspace");
    fs::write(root.join("AGENTS.md"), "first line\nsecond line\n").unwrap();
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
        "exec_command",
        json!({"workstream_id":claim,"cmd":"echo once >> lost && sleep 1 && printf 'recovered\né界🦀'","login":false,"operation_id":"lost","yield_time_ms":5000}),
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
    assert_eq!(recovered["output"], "recovered\né界🦀");
    assert_eq!(recovered["raw_bytes"], 19);
    assert_eq!(recovered["byte_length"], 19);
    assert_eq!(recovered["truncated"], false);
    assert_eq!(recovered.get("next_cursor"), Some(&Value::Null));
    assert_eq!(recovered["remote_receipt"], "unknown");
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
        "exec_command",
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
    check_pages(&svc, &claim, &recovered);
    assert_eq!(fs::read_to_string(root.join("lost")).unwrap(), "once\n");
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
        "exec_command",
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
