#![cfg(target_os = "linux")]

pub mod common;

use common::*;
use nix::{
    sys::signal::{Signal, kill},
    unistd::Pid,
};
use serde_json::{Value, json};
use std::{
    collections::BTreeSet,
    fs,
    io::{BufRead, BufReader, Read, Write},
    net::{TcpListener, TcpStream},
    path::{Path, PathBuf},
    process::{Child, ChildStdout, Command, Stdio},
    thread::{self, sleep},
    time::{Duration, Instant},
};

struct Client {
    profile: PathBuf,
    port: String,
}

struct Answer {
    success: bool,
    view: Value,
    error: String,
}

impl Client {
    fn new(service: &Service, profile: &Path) -> Self {
        Self {
            profile: profile.to_owned(),
            port: service.admin.rsplit_once(':').unwrap().1.to_owned(),
        }
    }

    fn prepare(&self, command: &mut Command) {
        command
            .env("COS_DATA_DIR", &self.profile)
            .env("COS_CONTROL_PORT", &self.port)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
    }

    fn input(&self, args: &[&str], input: &str) -> Answer {
        let mut command = Command::new("strace");
        command
            .args(["-f", "-qq", "-A", "-e", "trace=connect", "-o"])
            .arg(self.profile.join("client-connections"))
            .arg(env!("CARGO_BIN_EXE_cos-admin"))
            .args(args);
        self.prepare(&mut command);
        let mut process = command.spawn().unwrap();
        process
            .stdin
            .take()
            .unwrap()
            .write_all(input.as_bytes())
            .unwrap();
        let output = process.wait_with_output().unwrap();
        let text = String::from_utf8(output.stdout).unwrap();
        Answer {
            success: output.status.success(),
            view: if text.is_empty() {
                Value::Null
            } else {
                serde_json::from_str(&text).unwrap()
            },
            error: String::from_utf8(output.stderr).unwrap(),
        }
    }

    fn view(&self, args: &[&str]) -> Value {
        let answer = self.input(args, "");
        assert!(answer.success, "{args:?}: {}", answer.error);
        answer.view
    }

    fn refused(&self, args: &[&str]) -> String {
        let answer = self.input(args, "");
        assert!(!answer.success, "{args:?}: {}", answer.view);
        answer.error
    }

    fn follow(&self) -> Follower {
        let mut command = Command::new(env!("CARGO_BIN_EXE_cos-admin"));
        command.arg("follow");
        self.prepare(&mut command);
        let mut process = command.spawn().unwrap();
        let lines = BufReader::new(process.stdout.take().unwrap());
        Follower { process, lines }
    }
}

struct Follower {
    process: Child,
    lines: BufReader<ChildStdout>,
}

impl Follower {
    fn next(&mut self) -> Value {
        let mut line = String::new();
        assert!(self.lines.read_line(&mut line).unwrap() > 0);
        serde_json::from_str(&line).unwrap()
    }

    fn until(&mut self, wanted: impl Fn(&Value) -> bool) -> Value {
        loop {
            let view = self.next();
            if wanted(&view) {
                return view;
            }
        }
    }
}

impl Drop for Follower {
    fn drop(&mut self) {
        let _ = self.process.kill();
        let _ = self.process.wait();
    }
}

fn worker(service: &Service, name: &str) -> (String, String, String) {
    let claim = call(
        &service.core,
        "workstream",
        json!({"action":"start","workstream":name,"path":"/home"}),
    );
    let row = execution(&service.get("/workstreams")["workstreams"], name);
    (
        claim["workstream_id"].as_str().unwrap().to_owned(),
        row["executionReference"].as_str().unwrap().to_owned(),
        row["generation"].to_string(),
    )
}

fn execution(rows: &Value, name: &str) -> Value {
    rows.as_array()
        .unwrap()
        .iter()
        .find(|row| row["id"] == name)
        .unwrap()
        .clone()
}

fn command(claim: &str, operation: &str, text: &str) -> Value {
    json!({"workstream_id":claim,"operation_id":operation,"cmd":text,"login":false,"yield_time_ms":250})
}

fn listeners(pid: u32) -> BTreeSet<String> {
    let owned: BTreeSet<String> = fs::read_dir(format!("/proc/{pid}/fd"))
        .unwrap()
        .filter_map(|entry| fs::read_link(entry.unwrap().path()).ok())
        .filter_map(|link| {
            Some(
                link.to_str()?
                    .strip_prefix("socket:[")?
                    .strip_suffix(']')?
                    .to_owned(),
            )
        })
        .collect();
    fs::read_to_string(format!("/proc/{pid}/net/tcp"))
        .unwrap()
        .lines()
        .skip(1)
        .map(|line| line.split_whitespace().collect::<Vec<_>>())
        .filter(|fields| fields[3] == "0A" && owned.contains(fields[9]))
        .map(|fields| format!("{} {}", fields[1], fields[9]))
        .collect()
}

fn relay(service: &Service) -> (String, thread::JoinHandle<Vec<String>>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port().to_string();
    let target = service.admin.strip_prefix("http://").unwrap().to_owned();
    let relay = thread::spawn(move || {
        let mut routes = Vec::new();
        loop {
            let (mut near, _) = listener.accept().unwrap();
            let mut reader = BufReader::new(near.try_clone().unwrap());
            let mut head = String::new();
            let mut length = 0;
            loop {
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                let lower = line.to_ascii_lowercase();
                if let Some(value) = lower.strip_prefix("content-length:") {
                    length = value.trim().parse().unwrap();
                }
                if line == "\r\n" {
                    head.push_str("connection: close\r\n\r\n");
                    break;
                }
                assert!(!line.is_empty());
                head.push_str(&line);
            }
            let mut body = vec![0; length];
            reader.read_exact(&mut body).unwrap();
            let route = head.split(" HTTP/").next().unwrap().to_owned();
            if route == "GET /finished" {
                return routes;
            }
            let mut far = TcpStream::connect(&target).unwrap();
            far.write_all(head.as_bytes()).unwrap();
            far.write_all(&body).unwrap();
            let mut reply = Vec::new();
            far.read_to_end(&mut reply).unwrap();
            assert!(reply.starts_with(b"HTTP/1.1 200"));
            if route.starts_with("GET ") {
                near.write_all(&reply).unwrap();
            }
            routes.push(route);
        }
    });
    (port, relay)
}

#[test]
fn operations() {
    let dir = offline_profile();
    let profile = dir.path();
    let service = start(profile, "service-connections");
    let client = Client::new(&service, profile);
    assert_eq!(client.view(&["status"]), service.get("/state"));
    assert_eq!(client.view(&["diagnostics"]), service.get("/diagnostics"));

    let extra = profile.join("extra");
    fs::create_dir(&extra).unwrap();
    let extra = extra.canonicalize().unwrap();
    let saved = || -> Value {
        serde_json::from_slice(&fs::read(profile.join("config.json")).unwrap()).unwrap()
    };
    let home = saved()["roots"][0].clone();
    for (args, expected) in [
        (
            vec!["add-root", "aux", extra.to_str().unwrap()],
            json!([home, {"name":"aux","path":extra}]),
        ),
        (
            vec!["rename-root", "aux", "renamed"],
            json!([home, {"name":"renamed","path":extra}]),
        ),
        (vec!["remove-root", "renamed"], json!([home])),
    ] {
        let view = client.view(&args);
        assert_eq!(view, service.get("/state"));
        assert_eq!(view["config"]["roots"], expected);
        assert_eq!(saved()["roots"], expected);
    }

    let secret = "disposable-credential";
    for (input, present) in [(secret, true), ("", false)] {
        let answer = client.input(&["secret"], input);
        assert!(answer.success, "{}", answer.error);
        assert_eq!(answer.view["hasApiKey"], present);
        assert_eq!(answer.view, service.get("/state"));
        assert!(!answer.view.to_string().contains(secret));
    }
    let logs = client.view(&["logs"]);
    assert_eq!(logs, service.get("/logs"));
    assert!(
        logs.as_array()
            .unwrap()
            .contains(&json!("tunnel credential updated"))
    );
    assert!(!logs.to_string().contains(secret));

    let (claim, reference, generation) = worker(&service, "worker");
    let runs = |marker: &str| {
        let arguments = command(&claim, marker, &format!("touch {marker}"));
        let result = rpc(
            &service.core,
            "tools/call",
            json!({"name":"exec_command","arguments":arguments}),
        );
        let ran = result["isError"] != true;
        if ran {
            wait_for(&profile.join("workspace").join(marker));
        }
        assert_eq!(profile.join("workspace").join(marker).exists(), ran);
        ran
    };
    assert!(runs("initial"));
    for (enabled, marker) in [(false, "disabled"), (true, "enabled")] {
        let patch = json!({"capabilities":{"command":enabled}}).to_string();
        let answer = client.input(&["settings"], &patch);
        assert!(answer.success, "{}", answer.error);
        assert_eq!(answer.view, service.get("/state"));
        assert_eq!(answer.view["config"]["capabilities"]["command"], enabled);
        assert_eq!(saved()["capabilities"]["command"], enabled);
        assert_eq!(runs(marker), enabled);
    }
    for (action, extra, allowed) in [
        ("permissions", Some("command"), false),
        ("permissions", None, true),
        ("pause", None, false),
        ("resume", None, true),
        ("stop", None, false),
    ] {
        let mut args = vec![action, &reference, &generation];
        args.extend(extra);
        let view = client.view(&args);
        assert_eq!(view, service.get("/workstreams")["workstreams"]);
        assert!(!view.to_string().contains(&claim));
        assert_eq!(
            runs(&format!("{action}-{}", extra.unwrap_or("none"))),
            allowed
        );
    }

    let pid = service.get("/state")["pid"].clone();
    let view = client.view(&["disconnect"]);
    assert_eq!(view["status"], json!({"state":"disconnected"}));
    assert_eq!(view["pid"], pid);
    assert!(common::client().post(&service.core).send().is_err());
    let view = client.view(&["connect"]);
    assert_eq!(view["status"]["state"], "connected");
    assert_eq!(view["pid"], pid);
    assert_eq!(
        execution(&service.get("/workstreams")["workstreams"], "worker")["phase"],
        "stopped"
    );
    assert!(rpc(&service.core, "tools/list", json!({}))["tools"].is_array());
    for trace in ["client-connections", "service-connections"] {
        let calls = fs::read_to_string(profile.join(trace)).unwrap();
        assert!(calls.contains("AF_INET"));
        for call in calls.lines().filter(|call| call.contains("AF_INET")) {
            assert!(call.contains("\"127.0.0.1\""), "{call}");
        }
    }
}

#[test]
fn clients_leave_the_command_with_the_service() {
    let dir = offline_profile();
    let profile = dir.path();
    let root = profile.join("workspace");
    let mut service = Service::spawn(profile, &mut launch(profile));
    let client = Client::new(&service, profile);
    let (claim, reference, generation) = worker(&service, "worker");
    let mut closed = client.follow();
    let mut crashed = client.follow();
    let mut second = client.follow();
    let initial = closed.next();
    assert_eq!(initial["state"], service.get("/state"));
    assert_eq!(crashed.next(), initial);
    assert_eq!(second.next(), initial);

    let running = call(
        &service.core,
        "exec_command",
        command(
            &claim,
            "first",
            "echo $$ >> marker; while [ ! -e finish ]; do sleep 0.05; done; printf finished; exit 3",
        ),
    );
    assert_eq!(running["status"], "running");
    let session = running["session_id"].to_string();
    let shows = |view: &Value| {
        execution(&view["workstreams"], "worker")["receipts"] == json!([running["session_id"]])
    };
    for follower in [&mut closed, &mut crashed, &mut second] {
        follower.until(shows);
    }
    let pid = service.process.id();
    let sockets = listeners(pid);
    assert_eq!(sockets.len(), 2);
    let child = fs::read_to_string(root.join("marker")).unwrap();
    let intact = |service: &mut Service| {
        assert!(service.process.try_wait().unwrap().is_none());
        assert_eq!(service.get("/state")["pid"], pid);
        assert_eq!(listeners(pid), sockets);
        assert_eq!(
            fs::read_to_string(profile.join("mcp-url")).unwrap().trim(),
            service.core
        );
        assert_eq!(fs::read_to_string(root.join("marker")).unwrap(), child);
    };

    kill(
        Pid::from_raw(closed.process.id() as i32),
        Signal::SIGTERM,
    )
    .unwrap();
    closed.process.wait().unwrap();
    crashed.process.kill().unwrap();
    crashed.process.wait().unwrap();
    intact(&mut service);
    assert!(Path::new("/proc").join(child.trim()).exists());

    let select = ["command", &reference, &generation, &session];
    let during = client.view(&select);
    assert_eq!(during["session_id"], running["session_id"]);
    assert_eq!(during["status"], "running");
    assert!(during["exit_code"].is_null());
    let mut reopened = client.follow();
    assert!(shows(&reopened.next()));

    fs::write(root.join("finish"), "").unwrap();
    let since = Instant::now();
    let (one, two) = loop {
        let (one, two) = thread::scope(|scope| {
            let one = scope.spawn(|| client.view(&select));
            let two = scope.spawn(|| client.view(&select));
            (one.join().unwrap(), two.join().unwrap())
        });
        if one["status"] != "running" && two["status"] != "running" {
            break (one, two);
        }
        assert!(since.elapsed() < Duration::from_secs(10));
        sleep(Duration::from_millis(50));
    };
    assert_eq!(one, two);
    assert_eq!(one["status"], "completed");
    assert_eq!(one["exit_code"], 3);
    assert_eq!(one["output"], "finished");
    let list = client.view(&["command", &reference, &generation]);
    assert_eq!(list.as_array().unwrap().len(), 1);
    assert_eq!(list[0]["exit_code"], 3);
    assert!(list[0]["output"].is_null());
    for view in [&initial, &during, &one, &list] {
        let text = view.to_string();
        assert!(!text.contains(&claim) && !text.contains(&service.bearer));
    }
    assert_eq!(receipt(&service.core, &claim, "first")["output"], "finished");

    let changes = [
        json!({"readOnly":true}),
        json!({"capabilities":{"move":false}}),
    ];
    let before = service.get("/state")["config"].clone();
    assert_eq!(before["readOnly"], false);
    assert_eq!(before["capabilities"]["move"], true);
    thread::scope(|scope| {
        for change in &changes {
            let client = &client;
            scope.spawn(move || {
                let answer = client.input(&["settings"], &change.to_string());
                assert!(answer.success, "{}", answer.error);
            });
        }
    });
    let mut expected = before;
    expected["readOnly"] = json!(true);
    expected["capabilities"]["move"] = json!(false);
    for follower in [&mut second, &mut reopened] {
        follower.until(|view| view["state"]["config"] == expected);
    }
    assert_eq!(client.view(&["status"])["config"], expected);
    intact(&mut service);
}

#[test]
fn lost_reply_is_unknown_and_not_repeated() {
    let dir = offline_profile();
    let profile = dir.path();
    let service = Service::spawn(profile, &mut launch(profile));
    let (port, relay) = relay(&service);
    let client = Client {
        profile: profile.to_owned(),
        port: port.clone(),
    };
    let extra = profile.join("extra");
    fs::create_dir(&extra).unwrap();
    let answer = client.input(&["add-root", "aux", extra.to_str().unwrap()], "");
    assert!(!answer.success);
    assert!(answer.error.contains("outcome is unknown"), "{}", answer.error);
    assert_eq!(answer.view, service.get("/state"));
    assert_eq!(answer.view["config"]["roots"][1]["name"], "aux");
    TcpStream::connect(format!("127.0.0.1:{port}"))
        .unwrap()
        .write_all(b"GET /finished HTTP/1.1\r\n\r\n")
        .unwrap();
    assert_eq!(
        relay.join().unwrap(),
        ["GET /hello", "POST /roots/add", "GET /state"]
    );
}

#[test]
fn stopped_service_leaves_the_result_unresolved() {
    let dir = offline_profile();
    let profile = dir.path();
    let root = profile.join("workspace");
    let mut service = Service::spawn(profile, &mut launch(profile));
    let client = Client::new(&service, profile);
    let (claim, reference, generation) = worker(&service, "worker");
    let running = call(
        &service.core,
        "exec_command",
        command(&claim, "first", "echo run >> marker; exec sleep 5"),
    );
    let session = running["session_id"].to_string();
    let mut follower = client.follow();
    follower.next();
    service.process.kill().unwrap();
    service.process.wait().unwrap();
    assert!(!follower.process.wait().unwrap().success());
    let select = ["command", &reference, &generation, &session];
    assert!(client.refused(&select).contains("does not answer"));
    assert!(
        client
            .refused(&["pause", &reference, &generation])
            .contains("does not answer")
    );

    let service = Service::spawn(profile, &mut launch(profile));
    let client = Client::new(&service, profile);
    let view = client.view(&select);
    assert_eq!(view["session_id"], running["session_id"]);
    assert_eq!(view["status"], "unresolved");
    assert!(view["exit_code"].is_null() && view["cause"].is_string());
    let row = execution(&client.view(&["executions"]), "worker");
    assert_eq!(row["executionReference"], reference);
    assert_eq!(row["generation"].to_string(), generation);
    assert_eq!(row["phase"], "active");
    assert_eq!(fs::read_to_string(root.join("marker")).unwrap(), "run\n");
}

#[test]
fn refusals_change_nothing() {
    let dir = offline_profile();
    let profile = dir.path();
    let service = Service::spawn(profile, &mut launch(profile));
    let client = Client::new(&service, profile);
    let (claim, reference, generation) = worker(&service, "worker");
    let rows = service.get("/workstreams")["workstreams"].clone();
    let state = service.get("/state");
    let stale = (generation.parse::<i64>().unwrap() + 1).to_string();
    for action in ["pause", "stop", "resume", "permissions", "command"] {
        let error = client.refused(&[action, &reference, &stale]);
        assert!(error.contains("409"), "{error}");
    }
    assert!(
        client
            .refused(&["command", &reference, &generation, "999"])
            .contains("404")
    );
    assert!(client.refused(&["unknown"]).contains("Usage"));

    let other = tempfile::tempdir().unwrap();
    fs::create_dir(other.path().join("state")).unwrap();
    let public = service.core.rsplit_once('/').unwrap().1;
    for credential in [public, &claim] {
        fs::write(other.path().join("state/local-token"), credential).unwrap();
        let client = Client::new(&service, other.path());
        for args in [
            vec!["status"],
            vec!["pause", &reference, &generation],
            vec!["command", &reference, &generation],
        ] {
            assert!(client.refused(&args).contains("401"));
        }
    }
    assert_eq!(service.get("/workstreams")["workstreams"], rows);
    assert_eq!(service.get("/state"), state);

    let bridge = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = bridge.local_addr().unwrap().port().to_string();
    let request = thread::spawn(move || {
        let (mut socket, _) = bridge.accept().unwrap();
        let mut request = String::new();
        let mut reader = BufReader::new(socket.try_clone().unwrap());
        while !request.ends_with("\r\n\r\n") {
            assert!(reader.read_line(&mut request).unwrap() > 0);
        }
        let hello = json!({"app":"chat-on-steroids","version":"2.0.2","bridge":1,"compatible":true,"paired":false,"disconnected":false}).to_string();
        write!(
            socket,
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{hello}",
            hello.len()
        )
        .unwrap();
        bridge.set_nonblocking(true).unwrap();
        (request, bridge)
    });
    let client = Client {
        profile: profile.to_owned(),
        port,
    };
    assert!(
        client
            .refused(&["disconnect"])
            .contains("is not the Chat On Steroids service")
    );
    let (request, bridge) = request.join().unwrap();
    assert!(request.starts_with("GET /hello "));
    assert!(!request.contains(&service.bearer));
    assert!(bridge.accept().is_err());
}
