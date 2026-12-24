#![cfg(target_os = "linux")]

pub mod common;

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use common::*;
use nix::{
    sys::signal::{Signal, kill},
    unistd::Pid,
};
use rusqlite::{Connection, OptionalExtension};
use serde_json::{Value, json};
use std::{
    fs,
    io::BufReader,
    net::Shutdown,
    path::Path,
    process::Command,
    thread::{self, sleep},
    time::{Duration, Instant},
};

impl Service {
    fn start(profile: &Path) -> Self {
        Self::spawn(profile, &mut launch(profile))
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

#[test]
fn nested_calls() {
    let dir = offline_profile();
    let root = dir.path().join("workspace");
    fs::write(root.join("AGENTS.md"), "Read this first.\n").unwrap();
    fs::write(root.join("input"), "approved contents\n").unwrap();
    let svc = Service::start(dir.path());
    let claimed = call(
        &svc.core,
        "workstream",
        json!({"action":"start","workstream":"worker","path":"/home"}),
    );
    let claim = claimed["workstream_id"].as_str().unwrap();
    let run = |code: &str| {
        let result = rpc(
            &svc.core,
            "tools/call",
            json!({"name":"exec","arguments":{"workstream_id":claim,"code":code}}),
        );
        let texts: Vec<String> = result["content"]
            .as_array()
            .unwrap()
            .iter()
            .map(|block| block["text"].as_str().unwrap().to_owned())
            .collect();
        (result["isError"] == true, texts)
    };
    let command = |file: &str| {
        run(&format!(
            "const made = await tools.exec_command({{cmd:'touch {file}', login:false}});
             text(made.isError); text(made.content[0].text);"
        ))
    };

    let (failed, unread) = command("unread");
    assert!(
        failed && unread[0].starts_with("RULES_UNREAD"),
        "{unread:?}"
    );
    call(
        &svc.core,
        "read",
        json!({"workstream_id":claim,"paths":["AGENTS.md"]}),
    );

    let recorded = || svc.get("/state")["recording"]["refused"].as_u64().unwrap();
    let before = recorded();
    let (failed, texts) = run(r#"
        const [file, made] = await Promise.all([
            tools.read({paths: ["input"]}),
            tools.exec_command({cmd: "printf x >> marker; printf made", login: false, operation_id: "nested"}),
        ]);
        text(file.content[0].text);
        text(made.structuredContent.output);
        const again = await tools.exec({code: "text(1)"});
        text(again.isError);
        text(again.content[0].text);
        text(ALL_TOOLS.some(tool => tool.name === "read") && !ALL_TOOLS.some(tool => tool.name === "exec"));
    "#);
    assert!(!failed, "{texts:?}");
    assert_eq!(
        texts,
        [
            "input (18 bytes)\n1: approved contents\n1 lines.\n",
            "made",
            "true",
            "CODE_MODE_RECURSION: exec cannot call exec. No tool was run.",
            "true"
        ]
    );
    assert_eq!(fs::read_to_string(root.join("marker")).unwrap(), "x");
    let kept = receipt(&svc.core, claim, "nested");
    assert_eq!(kept["request_id"], "id-for-recovery");
    assert_eq!(kept["output"], "made");
    assert_eq!(recorded() - before, 6);

    let (failed, texts) =
        run("tools.exec_command({cmd:'sleep 1; touch late', login:false}); text('sent');");
    assert!(failed && texts[0].starts_with("CODE_MODE_UNAWAITED_CALLS"));
    assert_eq!(texts[1], "sent");
    wait_for(&root.join("late"));
    let (failed, texts) = run("text('é'.repeat(20001)); await tools.sleep({seconds: 1});");
    assert!(failed && texts[0].starts_with("CODE_MODE_OUTPUT_LIMIT: execution stopped. No tool calls were dispatched. Explicit text was truncated."));
    assert_eq!(texts[1], "é".repeat(20000));
    for (code, reason) in [
        ("for (;;) {}", "CPU_LIMIT"),
        ("text(", "PARSE_ERROR"),
        ("import 'fs'", "PARSE_ERROR"),
        ("await tools.missing({})", "SCRIPT_ERROR"),
        ("image('data:image/png;base64,AAAA')", "OUTPUT_INVALID"),
        ("// @exec: yield", "UNSUPPORTED_PRAGMA"),
        (
            "await Promise.all(Array.from({length: 9}, () => tools.sleep({seconds: 1})))",
            "CALL_LIMIT",
        ),
    ] {
        let (failed, texts) = run(code);
        assert!(
            failed && texts[0].starts_with(&format!("CODE_MODE_{reason}")),
            "{code}: {texts:?}"
        );
    }
    assert_eq!(
        run("text('kept'); exit(); text('lost')"),
        (false, vec!["kept".to_owned()])
    );

    svc.command_enabled(false);
    let (failed, denied) = command("forbidden");
    assert!(!failed);
    assert_eq!(denied[0], "true");
    assert!(denied[1].starts_with("TOOL_DISABLED"), "{denied:?}");
    assert!(!root.join("forbidden").exists());
}

#[test]
fn independent_executions() {
    fn entry(svc: &Service, name: &str) -> Value {
        svc.get("/workstreams")["workstreams"]
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["id"] == name)
            .unwrap()
            .clone()
    }
    fn target(row: &Value) -> Value {
        json!({"executionReference":row["executionReference"],"generation":row["generation"]})
    }
    fn control(svc: &Service, action: &str, body: Value, token: &str) -> u16 {
        client()
            .post(format!("{}/workstreams/{action}", svc.admin))
            .bearer_auth(token)
            .json(&body)
            .send()
            .unwrap()
            .status()
            .as_u16()
    }
    fn command(token: &Value, cmd: &str) -> Value {
        json!({"workstream_id":token,"cmd":cmd,"login":false,"shell":"bash"})
    }
    fn denied(svc: &Service, token: &Value, root: &Path) {
        refused(&svc.core, "exec_command", command(token, "touch forbidden"));
        assert!(!root.join("forbidden").exists());
    }
    fn read(svc: &Service, args: Value, expected: &str) {
        let result = rpc(
            &svc.core,
            "tools/call",
            json!({"name":"read","arguments":args}),
        );
        assert_ne!(result["isError"], true, "{result}");
        assert!(
            result["content"][0]["text"]
                .as_str()
                .unwrap()
                .contains(expected),
            "{result}"
        );
    }
    for (name, peer) in [("orchestrator", "worker"), ("worker", "orchestrator")] {
        let dir = offline_profile();
        let profile = dir.path();
        let root = profile.join("workspace");
        fs::write(root.join("input"), "approved contents").unwrap();
        let mut svc = Service::start(profile);
        assert_eq!(svc.get("/workstreams")["workstreams"], json!([]));
        let start = |id: &str| json!({"action":"start","workstream":id,"path":"/home"});
        let mut request = start(name);
        request["registration_key"] = json!(URL_SAFE_NO_PAD.encode(rand::random::<[u8; 32]>()));
        let first = call(&svc.core, "workstream", request.clone());
        let token = &first["workstream_id"];
        let other = call(&svc.core, "workstream", start(peer));
        let peer_token = &other["workstream_id"];
        let initial = entry(&svc, name);
        let selector = target(&initial);
        assert_eq!(initial["workspace"], json!(root.canonicalize().unwrap()));
        assert_eq!(initial["executionReference"], first["executionReference"]);
        assert_eq!(initial["phase"], "active");
        assert_eq!(initial["capabilities"]["command"], true);
        assert_eq!(initial["capabilities"]["screen"], false);
        let permissions = |disabled: Value| {
            let mut body = selector.clone();
            body["disabled"] = disabled;
            body
        };
        {
            let remote_dir = offline_profile();
            let remote = Service::start(remote_dir.path());
            call(&remote.core, "workstream", start(name));
            let foreign = entry(&remote, name);
            assert_eq!(foreign["generation"], initial["generation"]);
            assert_ne!(foreign["executionReference"], first["executionReference"]);
            assert_eq!(
                control(&remote, "pause", selector.clone(), &remote.bearer),
                409
            );
            assert_eq!(entry(&remote, name), foreign);
            for secret in [remote.bearer.as_str(), token.as_str().unwrap()] {
                assert_eq!(
                    control(&svc, "permissions", permissions(json!(["read"])), secret),
                    401
                );
            }
        }
        assert_eq!(
            client()
                .post(format!("{}/workstreams/pause", svc.admin))
                .json(&selector)
                .send()
                .unwrap()
                .status(),
            401
        );
        for body in [
            json!({}),
            json!({"id":name,"generation":initial["generation"]}),
            json!({"executionReference":first["executionReference"]}),
        ] {
            assert!((400..500).contains(&control(&svc, "pause", body, &svc.bearer)));
        }
        assert!((400..500).contains(&control(
            &svc,
            "permissions",
            permissions(json!(["unrecognized"])),
            &svc.bearer
        )));
        assert_eq!(entry(&svc, name), initial);
        let listed = rpc(&svc.core, "tools/list", json!({}));
        assert!(
            listed["tools"]
                .as_array()
                .unwrap()
                .iter()
                .any(|tool| tool["name"] == "exec_command")
        );
        let started = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs() as f64;
        let limits = svc.post(
            "/workstreams/permissions",
            permissions(json!(["command", "browse"])),
        );
        assert_eq!(limits["capabilities"]["command"], false);
        assert_eq!(limits["capabilities"]["browse"], false);
        assert_eq!(limits["capabilities"]["read"], true);
        let file = json!({"workstream_id":token,"paths":["input"]});
        let folder = json!({"workstream_id":token,"paths":["."]});
        read(&svc, file.clone(), "approved contents");
        refused(&svc.core, "read", folder.clone());
        denied(&svc, token, &root);
        call(
            &svc.core,
            "exec_command",
            command(peer_token, "printf peer > progress"),
        );
        assert_eq!(fs::read_to_string(root.join("progress")).unwrap(), "peer");
        let changed = svc.post("/workstreams/permissions", permissions(json!(["read"])));
        assert_eq!(changed["capabilities"]["read"], false);
        assert_eq!(changed["capabilities"]["browse"], true);
        refused(&svc.core, "read", file.clone());
        read(&svc, folder, "input");
        svc.command_enabled(false);
        for (id, key) in [(name, token), (peer, peer_token)] {
            assert_eq!(entry(&svc, id)["capabilities"]["command"], false);
            denied(&svc, key, &root);
        }
        svc.command_enabled(true);
        let read_only = |enabled: bool| {
            let base = svc.get("/state")["config"].clone();
            svc.post(
                "/settings",
                json!({"base":base,"patch":{"readOnly":enabled}}),
            );
        };
        read_only(true);
        denied(&svc, token, &root);
        read_only(false);
        let mut write = command(token, "printf once >> runs; printf original");
        write["operation_id"] = json!("original");
        let original = call(&svc.core, "exec_command", write);
        assert_eq!(original["exit_code"], 0);
        let receipts = json!({"action":"receipts","workstream":name,"workstream_id":token,"operation_id":"original"});
        let paused = svc.post("/workstreams/pause", selector.clone());
        assert_eq!(paused["phase"], "paused");
        assert_eq!(paused["receipts"], json!([original["session_id"]]));
        svc.stop();
        svc = Service::start(profile);
        assert_eq!(entry(&svc, name), paused);
        denied(&svc, token, &root);
        let db = Connection::open(profile.join("state/core.sqlite")).unwrap();
        db.execute(
            "UPDATE claims SET activity=unixepoch()-121 WHERE token=?",
            [token.as_str().unwrap()],
        )
        .unwrap();
        let takeover = json!({"action":"continue","workstream":first["executionReference"]});
        refused(&svc.core, "workstream", takeover.clone());
        let retained = call(&svc.core, "workstream", receipts.clone());
        assert_eq!(retained["receipts"][0]["output"], "original");
        call(
            &svc.core,
            "exec_command",
            command(peer_token, "printf continued >> progress"),
        );
        call(
            &svc.core,
            "workstream",
            json!({"action":"done","workstream":peer,"workstream_id":peer_token}),
        );
        let next = call(
            &svc.core,
            "workstream",
            json!({"action":"continue","workstream":peer}),
        );
        assert_eq!(next["executionReference"], other["executionReference"]);
        let peer_key = &next["workstream_id"];
        let mut interactive = command(
            peer_key,
            "touch ready; read line; printf %s \"$line\" >> progress",
        );
        interactive["tty"] = json!(true);
        interactive["yield_time_ms"] = json!(250);
        let live = call(&svc.core, "exec_command", interactive);
        wait_for(&root.join("ready"));
        assert_eq!(live["status"], "running");
        let resumed = svc.post("/workstreams/resume", selector.clone());
        assert_eq!(resumed["phase"], "active");
        assert_eq!(svc.post("/workstreams/resume", selector.clone()), resumed);
        assert_eq!(call(&svc.core, "workstream", receipts.clone()), retained);
        refused(&svc.core, "read", file);
        assert_eq!(call(&svc.core, "workstream", request.clone()), first);
        let mut task = command(
            token,
            "echo $$ > pid; touch started; read line; printf %s \"$line\" > forbidden",
        );
        task["tty"] = json!(true);
        task["yield_time_ms"] = json!(250);
        task["operation_id"] = json!("stop");
        let running = call(&svc.core, "exec_command", task);
        assert_eq!(running["status"], "running");
        wait_for(&root.join("started"));
        let pid = fs::read_to_string(root.join("pid")).unwrap();
        let process = Path::new("/proc").join(pid.trim());
        assert!(process.exists());
        svc.post("/workstreams/pause", selector.clone());
        refused(
            &svc.core,
            "write_stdin",
            json!({"workstream_id":token,"session_id":running["session_id"],"chars":"denied\n"}),
        );
        assert!(process.exists());
        let stop = svc.post("/workstreams/stop", selector.clone());
        assert_eq!(stop["phase"], "stopped");
        let since = Instant::now();
        let stopped = loop {
            let result = call(
                &svc.core,
                "workstream",
                json!({"action":"receipts","workstream":name,"workstream_id":token,"operation_id":"stop"}),
            );
            let receipt = &result["receipts"][0];
            if receipt["status"] != "running" {
                break receipt.clone();
            }
            assert!(since.elapsed() < Duration::from_secs(4), "{receipt}");
            sleep(Duration::from_millis(10));
        };
        assert_eq!(stopped["status"], "interrupted");
        assert_eq!(stopped["session_id"], running["session_id"]);
        assert!(stopped["exit_code"].is_null() && stopped["cause"].is_string());
        assert!(!process.exists());
        denied(&svc, token, &root);
        let completed = call(
            &svc.core,
            "write_stdin",
            json!({"workstream_id":peer_key,"session_id":live["session_id"],"chars":"finished\n","yield_time_ms":3000}),
        );
        assert_eq!(completed["exit_code"], 0);
        assert_eq!(
            fs::read_to_string(root.join("progress")).unwrap(),
            "peercontinuedfinished"
        );
        let done = json!({"action":"done","workstream":name,"workstream_id":token});
        call(&svc.core, "workstream", done.clone());
        assert_eq!(entry(&svc, name)["released"], true);
        refused(&svc.core, "workstream", takeover.clone());
        refused(&svc.core, "workstream", start(name));
        let restricted = svc.post("/workstreams/permissions", permissions(json!(["command"])));
        assert_eq!(restricted["phase"], "stopped");
        assert_eq!(restricted["released"], true);
        svc.stop();
        svc = Service::start(profile);
        assert_eq!(entry(&svc, name), restricted);
        let mut query = db
            .prepare(
                "SELECT action,source,occurred_at,before_state,after_state,decision_us
             FROM control_events WHERE generation=? ORDER BY rowid",
            )
            .unwrap();
        let mut events = query
            .query([initial["generation"].as_i64().unwrap()])
            .unwrap();
        let mut prior = json!({"phase":"active","disabled":[]});
        for (action, facts) in [
            ("permissions", &limits),
            ("permissions", &changed),
            ("pause", &paused),
            ("resume", &resumed),
            ("resume", &resumed),
            ("pause", &paused),
            ("stop", &stop),
            ("permissions", &restricted),
        ] {
            let event = events.next().unwrap().unwrap();
            assert_eq!(event.get::<_, String>("action").unwrap(), action);
            assert_eq!(event.get::<_, String>("source").unwrap(), "owner");
            assert!(event.get::<_, f64>("occurred_at").unwrap() >= started);
            assert!(event.get::<_, i64>("decision_us").unwrap() >= 0);
            let state = |key: &str| {
                serde_json::from_str::<Value>(&event.get::<_, String>(key).unwrap()).unwrap()
            };
            assert_eq!(state("before_state"), prior);
            prior = json!({"phase":facts["phase"],"disabled":facts["disabled"]});
            assert_eq!(state("after_state"), prior);
        }
        assert!(events.next().unwrap().is_none());
        svc.post("/workstreams/resume", selector.clone());
        let successor = call(&svc.core, "workstream", takeover);
        assert_eq!(successor["executionReference"], first["executionReference"]);
        let new_token = &successor["workstream_id"];
        assert_ne!(new_token, token);
        let current = entry(&svc, name);
        assert_ne!(current["generation"], initial["generation"]);
        assert_eq!(current["disabled"], json!(["command"]));
        denied(&svc, new_token, &root);
        assert_eq!(control(&svc, "pause", selector, &svc.bearer), 409);
        assert_eq!(entry(&svc, name), current);
        let mut grant = target(&current);
        grant["disabled"] = json!([]);
        svc.post("/workstreams/permissions", grant);
        let mut fresh = command(new_token, "printf successor >> runs");
        fresh["operation_id"] = json!("original");
        assert_eq!(call(&svc.core, "exec_command", fresh)["exit_code"], 0);
        denied(&svc, token, &root);
        for rejected in [receipts, done, request] {
            refused(&svc.core, "workstream", rejected);
        }
        assert_eq!(
            fs::read_to_string(root.join("runs")).unwrap(),
            "oncesuccessor"
        );
        let state = svc.get("/workstreams").to_string();
        assert!(!state.contains(&svc.bearer));
        for key in [token, new_token, peer_token, peer_key] {
            assert!(!state.contains(key.as_str().unwrap()));
        }
    }
}
