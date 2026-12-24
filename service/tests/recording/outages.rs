use super::{
    Fixture,
    common::*,
    history::{session, shown, status},
    until,
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::{
    fs,
    net::Shutdown,
    path::Path,
    sync::Barrier,
    thread,
    time::{Duration, Instant},
};

const INPUT: &str = include_str!("../../../README.md");
const PAIRS: usize = 12;
const NESTED: usize = 4;
const OUTAGE: Duration = Duration::from_secs(60);

#[test]
#[ignore = "A1 milestone with PostgreSQL disconnected for 60 seconds"]
fn disconnected() {
    exercise(false);
}

#[test]
#[ignore = "A1 milestone with a PostgreSQL commit blocked for 60 seconds"]
fn blocked() {
    exercise(true);
}

fn burst(url: &str, name: &str, claim: &str, offset: usize) -> Vec<Duration> {
    let mut numbered = format!("README.md ({} bytes)\n", INPUT.len());
    for (i, line) in INPUT.lines().enumerate() {
        numbered.push_str(&format!("{}: {line}\n", i + 1));
    }
    numbered.push_str(&format!("{} lines.\n", INPUT.lines().count()));
    let expected = numbered.as_str();
    let barrier = &Barrier::new(2 * PAIRS + NESTED);
    thread::scope(|scope| {
        let mut calls = Vec::new();
        for i in offset..offset + PAIRS {
            calls.push(scope.spawn(move || {
                let args = json!({"workstream_id":claim,"paths":["README.md"]});
                barrier.wait();
                let start = Instant::now();
                let reply = rpc(url, "tools/call", json!({"name":"read","arguments":args}));
                let elapsed = start.elapsed();
                assert_eq!(reply["content"][0]["text"], expected);
                elapsed
            }));
            calls.push(scope.spawn(move || {
                let key = format!("{name}-{i}");
                let cmd = format!("printf x >> {key} && cat README.md");
                let args = json!({"workstream_id":claim,"operation_id":key,"cmd":cmd,
                    "login":false,"max_output_tokens":65536});
                barrier.wait();
                let start = Instant::now();
                let reply = call(url, "exec_command", args);
                let elapsed = start.elapsed();
                assert_eq!(reply["exit_code"], 0);
                assert_eq!(reply["output"], INPUT);
                elapsed
            }));
        }
        for i in offset / PAIRS * NESTED..(offset / PAIRS + 1) * NESTED {
            calls.push(scope.spawn(move || {
                let key = format!("{name}-nested-{i}");
                let cmd = format!("printf x >> {key} && cat README.md");
                let code = format!(
                    "const [file, made] = await Promise.all([
                         tools.read({{paths: ['README.md']}}),
                         tools.exec_command({{operation_id: '{key}', cmd: '{cmd}', login: false,
                             max_output_tokens: 65536}})]);
                     const lines = made.structuredContent.output.split('\\n');
                     text(lines.map((line, i) => i + 1 + ': ' + line).join('\\n').slice(0, 9000)
                         === file.content[0].text.split('\\n').slice(1).join('\\n').slice(0, 9000));
                     text(lines.length);"
                );
                let args = json!({"workstream_id":claim,"code":code});
                barrier.wait();
                let start = Instant::now();
                let reply = rpc(url, "tools/call", json!({"name":"exec","arguments":args}));
                let elapsed = start.elapsed();
                assert_eq!(reply["content"][0]["text"], "true", "{reply}");
                assert_eq!(
                    reply["content"][1]["text"],
                    INPUT.split('\n').count().to_string()
                );
                elapsed
            }));
        }
        calls.into_iter().map(|t| t.join().unwrap()).collect()
    })
}

fn lost_reply(svc: &Service, root: &Path, claim: &str) -> u64 {
    let socket = pending(
        &svc.core,
        "exec_command",
        json!({"workstream_id":claim,"operation_id":"lost","login":false,
            "cmd":"printf x >> lost && while [ ! -f proceed ]; do sleep 0.02; done && printf 'é界🦀'"}),
    );
    wait_for(&root.join("lost"));
    socket.shutdown(Shutdown::Both).unwrap();
    drop(socket);
    fs::write(root.join("proceed"), b"").unwrap();
    let start = Instant::now();
    let mut requests = 0;
    let done = loop {
        requests += 1;
        let r = receipt(&svc.core, claim, "lost");
        if r["status"] != "running" {
            break r;
        }
        assert!(start.elapsed() < Duration::from_secs(4));
        thread::sleep(Duration::from_millis(20));
    };
    assert_eq!(done["status"], "completed");
    assert_eq!(done["exit_code"], 0);
    assert_eq!(done["output"], "é界🦀");
    assert_eq!(done["remote_receipt"], "unknown");
    thread::scope(|scope| {
        let peer = scope.spawn(|| receipt(&svc.core, claim, "lost"));
        let first = page(&svc.core, claim, "lost", json!({"max_bytes":5}));
        assert_eq!(first["output"], "é界");
        assert_eq!(first["next_cursor"], 5);
        let last = page(&svc.core, claim, "lost", json!({"cursor":5}));
        assert_eq!(last["output"], "🦀");
        assert_eq!(last["session_id"], done["session_id"]);
        let other = peer.join().unwrap();
        assert_eq!(other["session_id"], done["session_id"]);
        assert_eq!(other["output"], done["output"]);
        assert_eq!(other["remote_receipt"], "unknown");
    });
    requests + 3
}

fn distribution(name: &str, mut times: Vec<Duration>) -> Duration {
    times.sort_unstable();
    let count = times.len();
    let mean = times.iter().sum::<Duration>() / count as u32;
    let p95 = times[(95 * count).div_ceil(100) - 1];
    eprintln!("{name} n={count} mean={mean:?} p95={p95:?} samples={times:?}");
    p95
}

fn verify_commits(f: &Fixture, name: &str, seq: u64, claim: &str, key: &str) {
    assert_eq!(
        f.sql("SELECT count(*) FROM recording_events"),
        seq.to_string()
    );
    assert_eq!(
        f.sql("SELECT count(DISTINCT id) FROM recording_events"),
        seq.to_string()
    );
    let mut effects: Vec<_> = (0..2 * PAIRS)
        .map(|i| format!("{name}-{i}"))
        .chain((0..2 * NESTED).map(|i| format!("{name}-nested-{i}")))
        .collect();
    effects.sort();
    let digest = format!("{:x}", Sha256::digest(INPUT.as_bytes()));
    assert_eq!(
        f.sql(&format!(
            "SELECT count(*) FROM recording_events
             WHERE workstream='{name}' AND tool='exec_command' AND operation_id <> 'lost'
               AND encode(sha256(convert_to(result->>'output','UTF8')),'hex')='{digest}'"
        )),
        (4 * (PAIRS + NESTED)).to_string()
    );
    let calls = f.sql(&format!(
        "SELECT operation_id FROM recording_events
         WHERE source='mcp' AND tool='exec_command' AND workstream='{name}'
           AND operation_id <> 'lost' ORDER BY operation_id COLLATE \"C\""
    ));
    assert_eq!(calls, effects.join("\n"));
    assert_eq!(
        f.sql(&format!(
            "SELECT count(*) FROM recording_events
             WHERE source='mcp' AND tool='read' AND workstream='{name}'"
        )),
        (2 * (PAIRS + NESTED)).to_string()
    );
    assert_eq!(
        f.sql(&format!(
            "SELECT string_agg(DISTINCT tools, ';') || count(*) FROM (
               SELECT string_agg(e.tool, ',' ORDER BY e.tool COLLATE \"C\") AS tools
               FROM recording_events p JOIN recording_events e
                 ON e.parent_id = p.id AND e.request_id = p.request_id AND e.source = 'mcp'
               WHERE p.tool = 'exec' AND p.workstream = '{name}' GROUP BY p.id) calls"
        )),
        format!("exec_command,read{}", 2 * NESTED)
    );
    if name == "worker" {
        assert_eq!(
            f.sql(
                "SELECT result->>'output' FROM recording_events
                   WHERE source='terminal' AND workstream='worker' AND operation_id='lost'
                     AND status='completed' AND result->>'exit_code'='0'"
            ),
            "é界🦀"
        );
        effects.push("lost".into());
        effects.sort();
    }
    let rows = f.sql(&format!(
        "SELECT operation_id FROM recording_events
         WHERE source='terminal' AND workstream='{name}' ORDER BY operation_id COLLATE \"C\""
    ));
    assert_eq!(rows, effects.join("\n"));
    let root = f.dir.path().join("workspace");
    for marker in &effects {
        assert_eq!(fs::read(root.join(marker)).unwrap(), b"x", "{marker}");
    }
    let records = f.sql("SELECT row_to_json(e) FROM recording_events e");
    assert!(!records.contains(claim) && !records.contains(key));
    eprintln!("{name} committed={seq} once={effects:?}");
}

fn exercise(locked: bool) {
    let total = Instant::now();
    let mut f = Fixture::new(1000);
    let root = f.dir.path().join("workspace");
    fs::write(root.join("README.md"), INPUT).unwrap();
    let mut baseline = Duration::ZERO;
    let mut previous = 0;
    for name in ["healthy", "worker"] {
        let fault = name == "worker";
        if fault && !locked {
            f.stop_pg();
        }
        let gate = (fault && locked).then(|| f.lock());
        let start = Instant::now();
        let svc = f.start();
        let startup = start.elapsed();
        let key = URL_SAFE_NO_PAD.encode(rand::random::<[u8; 32]>());
        let before = Instant::now();
        let registration = call(
            &svc.core,
            "workstream",
            json!({"action":"start","workstream":name,"path":"/home","registration_key":key}),
        );
        let claim = registration["workstream_id"].as_str().unwrap();
        eprintln!(
            "{name} startup={startup:?} admission={:?}",
            before.elapsed()
        );
        assert!(start.elapsed() < OUTAGE);
        if gate.is_some() {
            f.blocked();
        }
        let observed = Instant::now();
        let mut times = burst(&svc.core, name, claim, 0);
        let per_burst = (3 * PAIRS + 4 * NESTED) as u64;
        until(|| svc.get("/state")["recording"]["accepted"] == 1 + per_burst);
        let mut expected = 1 + 2 * per_burst;
        if fault {
            expected += 2 + lost_reply(&svc, &root, claim);
            let query = Instant::now();
            if locked {
                assert!(!shown(&svc, json!({"action":"search"})).contains(name));
            } else {
                let (failed, text, _) = session(&svc, json!({"action":"search"}));
                assert!(failed && text.starts_with("Recording history is unavailable: "));
                assert_eq!(status(&svc, "/sessions"), 503);
            }
            assert!(query.elapsed() < Duration::from_secs(10));
            let first = f.state()["messages"].as_u64().unwrap();
            assert!(first >= 1 + per_burst);
            thread::sleep(Duration::from_secs(55).saturating_sub(observed.elapsed()));
            assert!(f.state()["messages"].as_u64().unwrap() >= first);
        }
        times.extend(burst(&svc.core, name, claim, PAIRS));
        let p95 = distribution(name, times);
        if fault {
            assert!(p95 <= baseline + Duration::from_millis(250));
        } else {
            baseline = p95;
        }
        until(|| {
            let state = &svc.get("/state")["recording"];
            state["pending"] == 0 && state["accepted"].as_u64().unwrap() >= expected
        });
        let state = &svc.get("/state")["recording"];
        let accepted = state["accepted"].as_u64().unwrap();
        assert_eq!(state["refused"], 0);
        assert_eq!(state["unknown"], 0);
        assert!((expected..=expected + u64::from(fault)).contains(&accepted));
        let seq = previous + accepted;
        assert_eq!(f.state()["last_seq"], seq);
        if fault {
            thread::sleep(OUTAGE.saturating_sub(observed.elapsed()));
            until(|| svc.get("/state")["recording"]["backlog"] == accepted);
            if gate.is_some() {
                f.blocked();
                assert_eq!(
                    f.sql("SELECT count(*) FROM recording_events"),
                    previous.to_string()
                );
            }
            let backlog = &f.state()["messages"];
            assert_eq!(*backlog, accepted);
            eprintln!(
                "fault={:?} backlog={backlog} accepted={accepted}",
                observed.elapsed()
            );
            drop(gate);
            if !locked {
                f.start_pg();
            }
        }
        let recovery = Instant::now();
        f.drained(seq);
        until(|| svc.get("/state")["recording"]["backlog"] == 0);
        assert_eq!(f.state()["messages"], 0);
        eprintln!("{name} drain={:?} backlog=0", recovery.elapsed());
        verify_commits(&f, name, seq, claim, &key);
        let found = shown(&svc, json!({"action":"search","query":name}));
        let id = found.lines().nth(2).unwrap().split_once(' ').unwrap().0;
        let page = shown(&svc, json!({"action":"read","session_id":id}));
        assert!(page.contains(&format!("{name}-nested-")), "{page}");
        previous = seq + 2;
        f.drained(previous);
        if fault {
            let base = svc.get("/state")["config"].clone();
            svc.post(
                "/settings",
                json!({"base":base,"patch":{"sessions":{"record":false}}}),
            );
            assert_eq!(svc.get("/state")["recording"]["enabled"], false);
            let private = call(
                &svc.core,
                "exec_command",
                json!({"workstream_id":claim,"cmd":"printf private","login":false}),
            );
            assert_eq!(private["output"], "private");
        }
        drop(svc);
        assert_eq!(f.state()["last_seq"], previous);
    }
    eprintln!("A1 elapsed={:?}", total.elapsed());
}
