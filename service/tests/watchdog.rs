#![cfg(target_os = "linux")]

pub mod common;

use serde_json::{Value, json};
use std::{
    fs,
    io::{BufRead, BufReader},
    process::{Child, Command, Stdio},
    time::Duration,
};

struct Headless(Child);

impl Drop for Headless {
    fn drop(&mut self) {
        if self.0.try_wait().unwrap().is_none() {
            self.0.kill().unwrap();
            self.0.wait().unwrap();
        }
    }
}

#[test]
fn explicit_watchdog() {
    let home = tempfile::tempdir().unwrap();
    let root = home.path();
    let app = root.join(".config/chat-on-steroids");
    let records = root.join(".local/state/chat-on-steroids");
    let state = records.join("workstream-watchdog-state.json");
    let isolated = |program: &str| {
        let mut command = Command::new(which::which(program).unwrap());
        command
            .current_dir("..")
            .env_clear()
            .env("HOME", root)
            .env("XDG_RUNTIME_DIR", root)
            .env("PATH", root);
        command
    };
    let profile = common::offline_profile();
    let service =
        common::Service::spawn(profile.path(), &mut common::launch(profile.path()));
    let schedule = url::Url::parse(&service.admin).unwrap().port().unwrap();
    let schedule = schedule.to_string();
    fs::create_dir_all(app.join("state")).unwrap();
    fs::write(app.join("state/local-token"), &service.bearer).unwrap();
    let mut server = Headless(
        isolated("node")
            .env("COS_DATA_DIR", &app)
            .env("COS_EXTERNAL_URL", "http://127.0.0.1")
            .env("CLF_BRIDGE_PORTS", "0")
            .env("CHROME_DEVTOOLS_PORT", "0")
            .args(["--import", "tsx", "--eval", r#"
                const { initDurableStore } = require('./src/main/durable.ts');
                const { restoreWorkstreams, startWorkstream, setWorkstreamRole } = require('./src/main/workstreams.ts');
                const assert = require('node:assert/strict');
                const { HOME, COS_DATA_DIR } = process.env;
                initDurableStore(COS_DATA_DIR);
                restoreWorkstreams().then(async () => {
                    const at = Date.now() - 600000;
                    for (const id of ['orchestrator', 'peer'])
                        assert((await startWorkstream(id, HOME, at)).ok);
                    assert(await setWorkstreamRole('peer', 'orchestrator'));
                    require('node:diagnostics_channel').subscribe('http.server.request.start', ({request}) => {
                        if (!request.url.startsWith('/mcp/'))
                            require('node:fs').appendFileSync(HOME + '/requests', request.method + ' ' + request.url + '\n');
                    });
                    require('./src/main/headless.ts');
                });
            "#])
            .stdout(Stdio::piped())
            .spawn()
            .unwrap(),
    );
    let mut lines = BufReader::new(server.0.stdout.as_mut().unwrap()).lines();
    let mut port = |prefix: &str| {
        lines
            .find_map(|line| line.unwrap().strip_prefix(prefix).map(str::to_owned))
            .expect("headless listener")
    };
    let mcp = port("Local MCP endpoint listening on port ");
    let bridge = port("Local bridge listening on port ");
    let mut endpoint =
        url::Url::parse(fs::read_to_string(app.join("mcp-url")).unwrap().trim()).unwrap();
    endpoint.set_port(Some(mcp.parse().unwrap())).unwrap();
    reqwest::blocking::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(5))
        .build()
        .unwrap()
        .post(endpoint)
        .header("Accept", "application/json, text/event-stream")
        .json(&json!({"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}))
        .send()
        .unwrap()
        .error_for_status()
        .unwrap()
        .bytes()
        .unwrap();

    let run = |port: &str, args: &[&str], expected: i32| {
        let out = isolated("python3")
            .args(["scripts/workstream_watchdog.py", "--port", port])
            .args(["--service-port", &schedule])
            .args(args)
            .output()
            .unwrap();
        assert_eq!(out.status.code(), Some(expected), "{args:?}: {out:?}");
        String::from_utf8(out.stdout)
            .unwrap()
            .lines()
            .map(|line| serde_json::from_str::<Value>(line).unwrap())
            .collect::<Vec<_>>()
    };
    let read = || serde_json::from_slice::<Value>(&fs::read(&state).unwrap()).unwrap();
    let empty = run(&bridge, &[], 0);
    assert_eq!(empty.last().unwrap()["inspected"], 0, "{empty:?}");
    assert_eq!(read(), json!({"version":1,"streams":{}}));
    for id in ["orchestrator", "peer"] {
        let before = fs::read(&state).unwrap();
        let dry = run(&bridge, &["--dry-run", "--workstream", id], 0);
        assert_eq!(before, fs::read(&state).unwrap());
        let live = run(&bridge, &["--workstream", id], 0);
        for log in [dry, live] {
            assert_eq!(log.last().unwrap()["inspected"], 1, "{log:?}");
            assert_eq!(log.last().unwrap()["actions"], 0, "{log:?}");
            assert!(
                log.iter().any(|row| row["workstream"] == id
                    && row["phase"] == "active"
                    && row["activityAgeMs"]
                        .as_u64()
                        .is_some_and(|age| age >= 600_000)),
                "{log:?}"
            );
        }
        let saved = read();
        let streams = saved["streams"].as_object().unwrap();
        assert!(streams.contains_key(id), "{saved}");
        assert_eq!(streams.len(), if id == "peer" { 2 } else { 1 }, "{saved}");
    }
    fs::write(
        records.join("workstream-watchdog-requirements.json"),
        json!({"peer":{"expression":"*/30 * * * *","timezone":"UTC"}}).to_string(),
    )
    .unwrap();
    let missing = run(&bridge, &[], 1);
    assert!(
        missing
            .iter()
            .any(|row| row["workstream"] == "peer" && row["matchingTasks"] == 0),
        "{missing:?}"
    );
    let made = service.post(
        "/recurring-tasks/set",
        json!({"title":"Peer","prompt":"Continue.","schedule":"*/30 * * * *","target":"same_chat",
            "conversation":"c0000000-0000-4000-8000-000000000000","workstream":"peer","power":"Instant"}),
    );
    let past = made["task"]["updatedAt"].as_i64().unwrap() - 86_400_000;
    let minute = made["task"]["updatedAt"].as_i64().unwrap() + 3 * 3_600_000;
    service.post("/recurring-tasks/tick", json!({"scheduledAt":past}));
    service.post("/recurring-tasks/tick", json!({"scheduledAt":minute}));
    let late = run(&bridge, &[], 1);
    assert!(
        late.iter().any(|row| row["workstream"] == "peer"
            && row["message"] == "scheduled message was not delivered"
            && row["status"] == "missed"),
        "{late:?}"
    );
    assert!(
        late.iter().all(|row| row["matchingTasks"].is_null()),
        "{late:?}"
    );
    let requests = fs::read_to_string(root.join("requests")).unwrap();
    assert!(
        requests.lines().all(|s| s.starts_with("GET ")),
        "{requests}"
    );
    run(&mcp, &["--workstream", "peer"], 2);
}
