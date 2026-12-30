#![cfg(target_os = "linux")]

mod common;
#[path = "recording/outages.rs"]
mod outages;

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use common::*;
use nix::{
    sys::signal::{Signal, kill},
    unistd::Pid,
};
use serde_json::{Value, json};
use std::{
    fs,
    io::{BufReader, Write},
    net::TcpListener,
    os::unix::process::ExitStatusExt,
    process::{Child, Command, Stdio},
    thread::sleep,
    time::{Duration, Instant},
};

#[track_caller]
fn until(mut observed: impl FnMut() -> bool) {
    let start = Instant::now();
    while !observed() {
        assert!(
            start.elapsed() < Duration::from_secs(10),
            "observation deadline"
        );
        sleep(Duration::from_millis(50));
    }
}

fn output(command: &mut Command) -> String {
    let result = command.output().unwrap();
    assert!(
        result.status.success(),
        "{:?} {result:?}",
        command.get_program()
    );
    String::from_utf8(result.stdout)
        .unwrap()
        .trim_end()
        .to_owned()
}

fn crash(child: &mut Child) {
    child.kill().unwrap();
    assert_eq!(child.wait().unwrap().signal(), Some(9));
}

fn pause(child: &Child) {
    kill(Pid::from_raw(child.id() as i32), Signal::SIGSTOP).unwrap();
    let status = format!("/proc/{}/status", child.id());
    until(|| fs::read_to_string(&status).unwrap().contains("State:\tT"));
}

struct Fixture {
    dir: tempfile::TempDir,
    host: String,
    token: String,
    postgres: Option<Child>,
    broker: Option<Child>,
    sink: Option<Child>,
}

impl Drop for Fixture {
    fn drop(&mut self) {
        if std::thread::panicking() {
            self.dir.disable_cleanup(true);
            eprintln!(
                "Private recording evidence retained in {}",
                self.dir.path().display()
            );
        }
        for child in [&mut self.sink, &mut self.broker].into_iter().flatten() {
            if child.try_wait().unwrap().is_none() {
                crash(child);
            }
        }
        if self.postgres.is_some() {
            self.stop_pg();
        }
    }
}

struct Gate(Child);

impl Drop for Gate {
    fn drop(&mut self) {
        drop(self.0.stdin.take());
        assert!(self.0.wait().unwrap().success());
    }
}

impl Fixture {
    fn new(messages: usize) -> Self {
        let host = TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .to_string();
        let mut f = Self {
            dir: offline_profile(),
            host,
            token: format!("{:032x}", rand::random::<u128>()),
            postgres: None,
            broker: None,
            sink: None,
        };
        output(f.command("initdb").args([
            "-D",
            "pg",
            "--auth-local=peer",
            "--auth-host=reject",
            "--encoding=UTF8",
            "--no-locale",
        ]));
        f.start_pg();
        f.sql(include_str!("../recording/migrations/0001_recording.sql"));
        f.sql(include_str!("../recording/migrations/0002_history.sql"));
        f.sql(
            "CREATE FUNCTION gate_commit() RETURNS trigger LANGUAGE plpgsql AS $$
               BEGIN PERFORM pg_advisory_xact_lock(123); RETURN NEW; END; $$;
               CREATE CONSTRAINT TRIGGER pause_commit AFTER INSERT ON recording_events
               DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION gate_commit()",
        );
        fs::write(
            f.dir.path().join("server.conf"),
            format!(
            "listen: \"{}\"\nauthorization {{ token: $NATS_TOKEN }}\nmax_payload: 32MB\njetstream {{
                store_dir: \"./js\"
                max_file_store: 512MB
                max_memory_store: 16MB
                sync_interval: always
            }}\n",f.host),
        )
        .unwrap();
        f.start_broker();
        f.nats(&[
            "stream",
            "add",
            "COS_RECORDING",
            "--subjects=cos.recording",
            "--storage=file",
            "--retention=work",
            "--discard=new",
            "--max-bytes=256MB",
            &format!("--max-msgs={messages}"),
            "--defaults",
        ]);
        f.nats(&[
            "consumer",
            "add",
            "COS_RECORDING",
            "sink",
            "--pull",
            "--ack=explicit",
            "--wait=5s",
            "--max-pending=1",
            "--filter=cos.recording",
            "--defaults",
        ]);
        f.start_sink();
        f
    }

    fn command(&self, bin: &str) -> Command {
        let mut cmd = Command::new(bin);
        cmd.current_dir(self.dir.path())
            .env_clear()
            .env("PATH", std::env::var_os("PATH").unwrap())
            .env("HOME", self.dir.path())
            .env("LANG", "C.UTF-8")
            .env("GOMAXPROCS", "2");
        cmd
    }

    fn server(&self, cmd: &mut Command, ready: &str) -> Child {
        let path = self
            .dir
            .path()
            .join(cmd.get_program())
            .with_extension("log");
        let mut process = cmd
            .stderr(fs::File::create(&path).unwrap())
            .spawn()
            .unwrap();
        until(|| {
            let log = fs::read_to_string(&path).unwrap();
            assert!(process.try_wait().unwrap().is_none(), "{log}");
            log.contains(ready)
        });
        process
    }

    fn start_pg(&mut self) {
        self.postgres = Some(
            self.server(
                self.command("postgres")
                    .args(["-D", "pg", "-h", "", "-k"])
                    .arg(self.dir.path())
                    .args([
                        "-p",
                        "55437",
                        "-c",
                        "shared_buffers=16MB",
                        "-c",
                        "client_connection_check_interval=100ms",
                    ]),
                "database system is ready to accept connections",
            ),
        );
    }

    fn stop_pg(&mut self) {
        let mut pg = self.postgres.take().unwrap();
        kill(Pid::from_raw(pg.id() as i32), Signal::SIGINT).unwrap();
        assert!(pg.wait().unwrap().success());
    }

    fn psql(&self) -> Command {
        let mut cmd = self.command("psql");
        cmd.args([
            "-X",
            "-Atq",
            "-v",
            "ON_ERROR_STOP=1",
            "-p",
            "55437",
            "-d",
            "postgres",
            "-h",
        ])
        .arg(self.dir.path());
        cmd
    }

    fn sql(&self, query: &str) -> String {
        output(self.psql().args(["-c", query]))
    }

    fn lock(&self) -> Gate {
        let mut gate = Gate(self.psql().stdin(Stdio::piped()).spawn().unwrap());
        writeln!(
            gate.0.stdin.as_mut().unwrap(),
            "SELECT pg_advisory_lock(123);"
        )
        .unwrap();
        until(|| {
            self.sql(
                "SELECT count(*) FROM pg_locks WHERE locktype='advisory' AND objid=123 AND granted",
            ) == "1"
        });
        gate
    }

    fn blocked(&self) {
        until(|| {
            self.sql("SELECT count(*) FROM pg_stat_activity WHERE application_name='sink' AND wait_event='advisory'")=="1"
        });
        assert_eq!(self.info()["num_ack_pending"], 1);
    }

    fn start_broker(&mut self) {
        self.broker = Some(
            self.server(
                self.command("nats-server")
                    .env("NATS_TOKEN", &self.token)
                    .args(["-c", "server.conf"]),
                "Server is ready",
            ),
        );
    }

    fn nats(&self, args: &[&str]) -> String {
        output(
            self.command("nats")
                .env("NATS_TOKEN", &self.token)
                .args([
                    "--no-context",
                    "--server",
                    &format!("nats://{}", self.host),
                    "--timeout=2s",
                ])
                .args(args),
        )
    }

    fn state(&self) -> Value {
        let mut info: Value =
            serde_json::from_str(&self.nats(&["stream", "info", "COS_RECORDING", "-j"])).unwrap();
        info["state"].take()
    }

    fn info(&self) -> Value {
        serde_json::from_str(&self.nats(&["consumer", "info", "COS_RECORDING", "sink", "-j"]))
            .unwrap()
    }

    fn drained(&self, seq: u64) {
        until(|| self.info()["ack_floor"]["stream_seq"] == seq);
        let c = self.info();
        assert_eq!(c["num_pending"], 0);
        assert_eq!(c["num_ack_pending"], 0);
        assert_eq!(self.state()["messages"], 0);
        eprintln!("drained {}", c["ack_floor"]);
    }

    fn url(&self) -> String {
        format!("nats://{}@{}", self.token, self.host)
    }

    fn start_sink(&mut self) {
        let dsn = format!(
            "host={} port=55437 user={} dbname=postgres application_name=sink sslmode=disable",
            self.dir.path().display(),
            self.sql("SELECT current_user")
        );
        self.sink = Some(
            self.command("bento")
                .env("COS_DATABASE_URL", dsn)
                .env("COS_NATS_URL", self.url())
                .args([
                    "-c",
                    concat!(env!("CARGO_MANIFEST_DIR"), "/recording/sink.yaml"),
                ])
                .spawn()
                .unwrap(),
        );
    }

    fn start(&self) -> Service {
        let profile = self.dir.path();
        let mut database = url::Url::parse("postgresql:///postgres").unwrap();
        database
            .query_pairs_mut()
            .append_pair("host", profile.to_str().unwrap())
            .append_pair("port", "55437")
            .append_pair("sslmode", "disable");
        let svc = Service::spawn(
            profile,
            launch(profile)
                .env("COS_DATABASE_URL", database.as_str())
                .env("COS_NATS_URL", self.url())
                .env("COS_RECORDING_NAMESPACE", "test"),
        );
        until(|| svc.get("/state")["recording"]["connected"] == true);
        svc
    }
}

fn register(svc: &Service, key: &str) -> String {
    let result = call(
        &svc.core,
        "workstream",
        json!({"action":"start","workstream":"worker","path":"/home","registration_key":key}),
    );
    result["workstream_id"].as_str().unwrap().to_owned()
}

#[test]
fn direct_recording() {
    let f = Fixture::new(100);
    let svc = f.start();
    let mut stream = BufReader::new(
        client()
            .get(format!("{}/events", svc.admin))
            .bearer_auth(&svc.bearer)
            .send()
            .unwrap()
            .error_for_status()
            .unwrap(),
    );
    assert_eq!(event(&mut stream)["recording"]["enabled"], true);
    let key = URL_SAFE_NO_PAD.encode(rand::random::<[u8; 32]>());
    let claim = register(&svc, &key);
    let cmd = r#"test -z "$COS_NATS_URL$COS_DATABASE_URL" && stty -echo && touch ready && read input && printf 'é\000%s' "$input""#;
    let running = call(
        &svc.core,
        "exec_command",
        json!({"workstream_id":claim,"operation_id":"interactive","cmd":cmd,"login":false,"shell":"bash","tty":true,"yield_time_ms":250}),
    );
    wait_for(&f.dir.path().join("workspace/ready"));
    let id = &running["session_id"];
    let done = call(
        &svc.core,
        "write_stdin",
        json!({"workstream_id":claim,"session_id":id,"chars":"word\n","yield_time_ms":3000}),
    );
    assert_eq!(done["output"], "é\0word");
    assert_eq!(done["exit_code"], 0);
    refused(
        &svc.core,
        "read",
        json!({"workstream_id":"invalid","paths":["ready"]}),
    );
    call(&svc.core, "sleep", json!({"seconds":1}));
    let last = loop {
        let state = event(&mut stream);
        let h = &state["recording"];
        assert_eq!(h["refused"], 0, "{h}");
        assert_eq!(h["unknown"], 0, "{h}");
        if h["accepted"] == 6 {
            break h["last_accepted"].clone();
        }
    };
    drop(stream);
    f.drained(6);
    let rows = f.sql("SELECT row_to_json(e) FROM recording_events e ORDER BY sequence");
    assert!(!rows.contains(&key) && !rows.contains(&claim));
    let events: Vec<Value> = rows
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    let find = |tool: &str, source: &str| {
        events
            .iter()
            .find(|r| r["tool"] == tool && r["source"] == source)
            .unwrap()
    };
    assert_eq!(events.len(), 6);
    assert!(events.iter().any(|e| e["id"] == last));
    let session =
        serde_json::from_str::<Value>(&f.sql("SELECT row_to_json(s) FROM recording_sessions s"))
            .unwrap();
    assert_eq!(session["workstream"], "worker");
    let owner: i64 = rusqlite::Connection::open(f.dir.path().join("state/core.sqlite"))
        .unwrap()
        .query_row("SELECT id FROM claims WHERE token=?", [&claim], |row| {
            row.get(0)
        })
        .unwrap();
    for e in &events {
        assert_eq!(e["namespace"], "test");
        assert_eq!(e["request_id"], "id-for-recovery");
        if matches!(e["tool"].as_str(), Some("read" | "sleep")) {
            assert!(
                e["session_id"].is_null() && e["claim_id"].is_null() && e["workstream"].is_null()
            );
        } else {
            assert_eq!(e["workstream"], "worker");
            assert_eq!(e["session_id"], session["session_id"]);
            assert_eq!(e["claim_id"], owner);
        }
    }
    assert_eq!(find("read", "mcp")["status"], "error");
    assert!(find("sleep", "mcp")["duration_ms"].as_u64().unwrap() >= 1000);
    assert_eq!(
        find("workstream", "mcp")["args"],
        json!({"action":"start","workstream":"worker","path":"/home"})
    );
    assert_eq!(find("exec_command", "mcp")["result"]["status"], "running");
    assert_eq!(
        find("write_stdin", "mcp")["result"]["output"],
        done["output"]
    );
    let terminal = find("exec_command", "terminal");
    assert_eq!(terminal["terminal_id"], *id);
    assert_eq!(terminal["operation_id"], "interactive");
    assert_eq!(terminal["args"]["cmd"], cmd);
    assert_eq!(terminal["status"], "completed");
    assert_eq!(terminal["result"]["output"], done["output"]);
    assert_eq!(terminal["result"]["raw_bytes"], 7);
    f.sql(
        "INSERT INTO recording_sessions(namespace,workstream,first_occurred_us,last_occurred_us)
           VALUES ('other','worker',1,1)",
    );
    let sessions = svc.get("/sessions");
    assert_eq!(sessions["total"], 1);
    assert_eq!(sessions["sessions"][0]["id"], session["session_id"]);
    assert!(sessions["nextCursor"].is_null());
    let session_id = session["session_id"].as_str().unwrap();
    let path = format!("/sessions/{session_id}/events");
    let page = svc.get(&path);
    let attributed: Vec<_> = events
        .iter()
        .filter(|e| e["session_id"] == session["session_id"])
        .collect();
    assert_eq!(page["events"], json!(attributed));
    assert_eq!(page["total"], attributed.len());
    assert_eq!(page["summary"], sessions["sessions"][0]);
    let recent = svc.get(&format!("{path}?limit=2"));
    assert_eq!(recent["events"], json!(&attributed[attributed.len() - 2..]));
    let next = recent["nextFrom"].as_i64().unwrap();
    assert_eq!(
        next,
        attributed.last().unwrap()["sequence"].as_i64().unwrap() + 1
    );
    let empty = svc.get(&format!("{path}?from={next}"));
    assert_eq!(empty["nextFrom"], next);
    assert_eq!(empty["events"], json!([]));
    let first = svc.get(&format!("{path}?from=0&limit=1"));
    assert_eq!(first["events"], json!(&attributed[..1]));
    let foreign = f.sql("SELECT session_id FROM recording_sessions WHERE namespace='other'");
    for (route, status) in [
        (format!("/sessions/{foreign}/events"), 404),
        (format!("{path}?limit=1001"), 400),
        (format!("{path}?limit=0"), 400),
    ] {
        let response = client()
            .get(format!("{}{route}", svc.admin))
            .bearer_auth(&svc.bearer)
            .send()
            .unwrap();
        assert_eq!(response.status(), status);
    }
    let base = svc.get("/state")["config"].clone();
    svc.post(
        "/settings",
        json!({"base":base,"patch":{"sessions":{"record":false}}}),
    );
    assert_eq!(
        receipt(&svc.core, &claim, "interactive")["output"],
        done["output"]
    );
    drop(svc);
    assert_eq!(f.state()["last_seq"], 6);
}

fn execute(svc: &Service, claim: &str, operation: &str) -> Value {
    let cmd = format!("printf '{operation}\\n' >> marker && printf '{operation}'");
    let result = call(
        &svc.core,
        "exec_command",
        json!({"workstream_id":claim,"cmd":cmd,"login":false,"operation_id":operation}),
    );
    assert_eq!(result["output"], operation);
    assert_eq!(result["exit_code"], 0);
    result["session_id"].clone()
}

#[test]
fn deleted_session_stays_deleted_on_redelivery() {
    let mut f = Fixture::new(10);
    let svc = f.start();
    let gate = f.lock();
    let key = URL_SAFE_NO_PAD.encode(rand::random::<[u8; 32]>());
    let claim = register(&svc, &key);
    f.blocked();
    pause(f.sink.as_ref().unwrap());
    drop(gate);
    until(|| f.sql("SELECT count(*) FROM recording_events") == "1");
    assert_eq!(f.info()["num_ack_pending"], 1);
    let id = f.sql("SELECT session_id FROM recording_sessions");
    let other = f.sql(
        "INSERT INTO recording_sessions(namespace,workstream,first_occurred_us,last_occurred_us)
         VALUES ('other','worker',1,1) RETURNING session_id",
    );
    let delete = |session: &str, bearer: &str| {
        client()
            .delete(format!("{}/sessions/{session}", svc.admin))
            .bearer_auth(bearer)
            .send()
            .unwrap()
    };
    assert_eq!(delete(&id, "wrong").status(), 401);
    assert_eq!(delete(&other, &svc.bearer).status(), 404);
    let reply = delete(&id, &svc.bearer);
    assert_eq!(reply.status(), 200);
    assert_eq!(reply.json::<Value>().unwrap(), true);
    assert_eq!(f.sql("SELECT session_id FROM recording_sessions"), other);
    assert_eq!(f.sql("SELECT count(*) FROM recording_events"), "0");
    crash(f.sink.as_mut().unwrap());
    f.start_sink();
    f.drained(1);
    assert_eq!(f.info()["ack_floor"]["consumer_seq"], 2);
    assert_eq!(svc.get("/sessions")["total"], 0);
    assert_eq!(f.sql("SELECT count(*) FROM recording_events"), "0");
    let terminal = execute(&svc, &claim, "after");
    f.drained(3);
    let sessions = svc.get("/sessions");
    assert_eq!(sessions["total"], 1);
    let fresh = sessions["sessions"][0]["id"].as_str().unwrap();
    assert_ne!(fresh, id);
    let page = svc.get(&format!("/sessions/{fresh}/events"));
    assert_eq!(page["total"], 2);
    for event in page["events"].as_array().unwrap() {
        assert_eq!(event["terminal_id"], terminal);
        assert_eq!(event["operation_id"], "after");
    }
}

#[test]
fn delivery_recovery() {
    let mut f = Fixture::new(2);
    let mut svc = f.start();
    let gate = f.lock();
    let key = URL_SAFE_NO_PAD.encode(rand::random::<[u8; 32]>());
    let claim = register(&svc, &key);
    f.blocked();
    crash(f.sink.as_mut().unwrap());
    until(|| f.sql("SELECT count(*) FROM pg_stat_activity WHERE application_name='sink'") == "0");
    drop(gate);
    assert_eq!(f.sql("SELECT (SELECT count(*) FROM recording_events), (SELECT count(*) FROM recording_sessions)"),"0|0");
    assert_eq!(f.state()["messages"], 1);
    f.start_sink();
    f.drained(1);
    assert_eq!(f.info()["ack_floor"]["consumer_seq"], 2);
    assert_eq!(f.sql("SELECT s.workstream,e.tool FROM recording_sessions s JOIN recording_events e USING (namespace,session_id)"),"worker|workstream");

    let gate = f.lock();
    fs::write(f.dir.path().join("workspace/sample"), "a\n").unwrap();
    let read = || {
        rpc(
            &svc.core,
            "tools/call",
            json!({"name":"read","arguments":{"workstream_id":claim,"paths":["sample"]}}),
        )
    };
    let result = read();
    assert_eq!(
        result["content"][0]["text"],
        "sample (2 bytes)\n1: a\n1 lines.\n"
    );
    f.blocked();
    pause(f.sink.as_ref().unwrap());
    drop(gate);
    let query = "SELECT row_to_json(e) FROM recording_events e WHERE tool='read'";
    until(|| !f.sql(query).is_empty());
    let committed = f.sql(query);
    let row: Value = serde_json::from_str(&committed).unwrap();
    assert_eq!(row["result"]["content"], result["content"]);
    assert_eq!(f.info()["num_ack_pending"], 1);
    crash(f.sink.as_mut().unwrap());
    f.start_sink();
    f.drained(2);
    assert_eq!(f.info()["ack_floor"]["consumer_seq"], 4);
    assert_eq!(f.sql(query), committed);

    crash(f.sink.as_mut().unwrap());
    let id = execute(&svc, &claim, "persist");
    let health = || svc.get("/state")["recording"].clone();
    until(|| health()["accepted"] == 4 && health()["backlog"] == 2);
    let accepted = health()["last_accepted"].clone();
    execute(&svc, &claim, "full");
    until(|| health()["pending"] == 0);
    let full = health();
    eprintln!("broker saturated {full}");
    assert_eq!(full["refused"], 2);
    assert_eq!(full["unknown"], 0);
    assert_eq!(full["accepted"], 4);
    assert_eq!(f.state()["first_seq"], 3);
    assert_eq!(f.state()["last_seq"], 4);

    crash(f.broker.as_mut().unwrap());
    until(|| health()["connected"] == false);
    let offline = execute(&svc, &claim, "offline");
    assert_eq!(receipt(&svc.core, &claim, "offline")["session_id"], offline);
    refused(
        &svc.core,
        "workstream",
        json!({"action":"receipts","workstream":"worker","workstream_id":"stale","operation_id":"persist"}),
    );
    until(|| health()["pending"] == 0);
    let disconnected = health();
    eprintln!("broker disconnected {disconnected}");
    assert_eq!(disconnected["accepted"], 4);
    assert_eq!(
        disconnected["unknown"].as_u64().unwrap() + disconnected["refused"].as_u64().unwrap(),
        6
    );
    assert!(disconnected["backlog"].is_null());
    crash(&mut svc.process);

    f.start_broker();
    assert_eq!(f.state()["messages"], 2);
    assert_eq!(f.state()["first_seq"], 3);
    assert_eq!(f.state()["last_seq"], 4);
    let mut svc = f.start();
    f.start_sink();
    f.drained(4);
    let records = f.sql(
        "SELECT row_to_json(e) FROM recording_events e WHERE tool='exec_command' ORDER BY source",
    );
    let records: Vec<Value> = records
        .lines()
        .map(|row| serde_json::from_str(row).unwrap())
        .collect();
    assert_eq!(records.len(), 2);
    assert_eq!(records[0]["source"], "mcp");
    assert_eq!(records[1]["source"], "terminal");
    assert!(records.iter().any(|event| event["id"] == accepted));
    for event in records {
        assert_eq!(event["operation_id"], "persist");
        assert_eq!(event["result"]["output"], "persist");
        assert_eq!(event["terminal_id"], id);
    }
    assert_eq!(register(&svc, &key), claim);
    assert_eq!(receipt(&svc.core, &claim, "persist")["session_id"], id);
    f.drained(6);
    pause(f.broker.as_ref().unwrap());
    let rss = || {
        let status = fs::read_to_string(format!("/proc/{}/status", svc.process.id())).unwrap();
        status
            .lines()
            .find_map(|line| line.strip_prefix("VmRSS:"))
            .unwrap()
            .split_whitespace()
            .next()
            .unwrap()
            .parse::<u64>()
            .unwrap()
    };
    let initial = rss();
    for _ in 0..96 {
        let response = rpc(
            &svc.core,
            "tools/call",
            json!({"name":"read","arguments":{"workstream_id":claim,"paths":["sample"]}}),
        );
        assert_eq!(response, result);
    }
    let h = &svc.get("/state")["recording"];
    eprintln!(
        "publisher saturated {h} rss KiB before={initial} now={}",
        rss()
    );
    assert_eq!(h["pending"], 64);
    assert_eq!(h["refused"], 32);
    assert!(rss().saturating_sub(initial) < 64 * 1024);
    until(|| svc.get("/state")["recording"]["pending"] == 0);
    let h = &svc.get("/state")["recording"];
    eprintln!("publisher deadline {h}");
    assert_eq!(h["accepted"], 2);
    assert_eq!(h["unknown"], 64);
    let unconfirmed = execute(&svc, &claim, "unconfirmed");
    let h = &svc.get("/state")["recording"];
    assert_eq!(h["pending"], 2);
    assert_eq!(h["accepted"], 2);
    crash(&mut svc.process);
    crash(f.broker.as_mut().unwrap());
    crash(f.sink.as_mut().unwrap());
    f.start_broker();
    f.start_sink();
    let svc = f.start();
    assert_eq!(
        receipt(&svc.core, &claim, "unconfirmed")["session_id"],
        unconfirmed
    );
    f.drained(7);
    assert_eq!(f.sql("SELECT count(*) FROM recording_events WHERE operation_id='unconfirmed' AND tool='exec_command'"),"0");
    assert_eq!(
        fs::read_to_string(f.dir.path().join("workspace/marker")).unwrap(),
        "persist\nfull\noffline\nunconfirmed\n"
    );
}
