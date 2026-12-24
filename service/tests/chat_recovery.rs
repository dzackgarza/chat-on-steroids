#![cfg(target_os = "linux")]

pub mod common;
#[path = "common/trial.rs"]
mod trial;
#[path = "common/tunnel.rs"]
mod tunnel;
#[path = "common/upstream.rs"]
pub mod upstream;

use common::{Service, offline_profile, start};
use cos_service::budget::{self, Class};
use reqwest::blocking::Client;
use serde_json::{Value, json};
use std::{
    fs,
    io::BufRead,
    os::unix::process::CommandExt,
    path::Path,
    process::{Command, Stdio},
    time::Duration,
};
use trial::{Party, Trial, signed_in};
use tunnel::Tunnel;
use upstream::{Chats, Recorded, Upstream, answered, just, sign_in, unpaced, until, within};

fn sync(client: &Client, key: &str, scope: Value) -> Value {
    let stream = client
        .get("http://127.0.0.1:8780/api/events")
        .header("x-cos-chat", key.trim())
        .send()
        .unwrap()
        .error_for_status()
        .unwrap();
    let mut events = std::io::BufReader::new(stream);
    assert_eq!(common::event(&mut events)["kind"], "snapshot");
    let response = client
        .post("http://127.0.0.1:8780/api/sync")
        .header("x-cos-chat", key.trim())
        .json(&scope)
        .send()
        .unwrap();
    assert_eq!(response.status(), 202);
    let receipt: Value = response.json().unwrap();
    loop {
        let event = common::event(&mut events);
        if event["phase"] == "ended" && event["id"] == receipt["id"] {
            return event;
        }
    }
}

fn trace(profile: &Path, name: &str, program: &str) -> Command {
    let mut command = Command::new("strace");
    command
        .args(["-f", "-qq", "-s", "24"])
        .args(["-e", "trace=execve,write,writev,sendto,recvfrom", "-o"])
        .arg(profile.join(name))
        .arg(program)
        .env("XDG_RUNTIME_DIR", profile);
    command
}

fn scheduled(profile: &Path, name: &str) -> Command {
    trace(profile, name, env!("CARGO_BIN_EXE_chat-sync"))
}

fn report(output: std::process::Output) -> (bool, Value) {
    let text = String::from_utf8(output.stdout).unwrap();
    assert_eq!(
        text.lines().count(),
        1,
        "{text}{}",
        String::from_utf8_lossy(&output.stderr)
    );
    (
        output.status.success(),
        serde_json::from_str(&text).unwrap(),
    )
}

fn requests(profile: &Path, name: &str) -> Vec<String> {
    fs::read_to_string(profile.join(name))
        .unwrap()
        .lines()
        .filter_map(|line| {
            let start = line.find("\"GET ").or_else(|| line.find("\"POST "))?;
            line[start + 1..]
                .split(" HTTP")
                .next()
                .map(|request| request.split('?').next().unwrap().to_owned())
        })
        .collect()
}

fn schedule(profile: &Path) -> Command {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
    let units = root.join("systemd");
    let service = "chat-on-steroids-sync.service";
    let timer = "chat-on-steroids-sync.timer";
    let checked = Command::new("systemd-analyze")
        .args(["--user", "verify"])
        .args([units.join(service), units.join(timer)])
        .output()
        .unwrap();
    assert!(
        checked.status.success() && checked.stderr.is_empty(),
        "{}",
        String::from_utf8_lossy(&checked.stderr)
    );
    let loaded = Command::new("/usr/lib/systemd/systemd")
        .env("SYSTEMD_UNIT_PATH", &units)
        .args(["--user", "--test", "--no-pager", "--unit", timer])
        .output()
        .unwrap();
    assert!(loaded.status.success());
    let text = String::from_utf8(loaded.stdout).unwrap();
    let settings = |unit: &str| -> Vec<String> {
        let mut lines = text.lines().map(str::trim);
        assert!(lines.any(|line| line == format!("→ Unit {unit}:")));
        lines
            .take_while(|line| !line.starts_with("→ Unit "))
            .map(str::to_owned)
            .collect()
    };
    let hourly = settings(timer);
    for expected in [
        "OnCalendar: *-*-* *:00:00",
        "Persistent: yes",
        &format!("Unit: {service}"),
        &format!("Fragment Path: {}", units.join(timer).display()),
    ] {
        assert!(hourly.iter().any(|line| line == expected), "{expected}");
    }
    let job = settings(service);
    let setting = |name: &str| {
        let values: Vec<_> = job
            .iter()
            .filter_map(|line| line.strip_prefix(name)?.strip_prefix(": "))
            .collect();
        assert_eq!(values.len(), 1, "{name}");
        values[0]
    };
    assert_eq!(setting("Type"), "oneshot");
    assert_eq!(setting("Command Line"), "/usr/bin/just chat-sync");
    let directory = Path::new(setting("WorkingDirectory"));
    assert_eq!(
        directory.canonicalize().unwrap(),
        root.canonicalize().unwrap()
    );
    let services: Vec<_> = job
        .iter()
        .filter(|line| {
            [
                "After",
                "Wants",
                "Requires",
                "Requisite",
                "BindsTo",
                "PartOf",
            ]
            .iter()
            .any(|name| line.starts_with(&format!("{name}: ")))
                && line.contains(".service")
        })
        .collect();
    assert!(services.is_empty(), "{services:?}");
    let search = setting("Environment").strip_prefix("PATH=").unwrap();
    let mut command = trace(profile, "unit", "/usr/bin/just");
    command
        .arg("chat-sync")
        .current_dir(directory)
        .env("PATH", search);
    command
}

fn retain_pages(db: &rusqlite::Connection, second: Value) {
    let sidebar = |archived: bool| {
        format!(
            "conversations?exclude_conversation_origin=tpp&expand=false&hide_snorlax=false&is_archived={archived}&is_starred=false&limit=100&order=updated&offset=0"
        )
    };
    let project =
        |id: &str, name: &str| json!({"gizmo":{"gizmo":{"id":id,"display":{"name":name}}}});
    for (path, items) in [
        (sidebar(false), json!([])),
        (sidebar(true), json!([])),
        (
            "gizmos/snorlax/sidebar?owned_only=true&conversations_per_gizmo=0&".into(),
            json!([
                project("g-p-first", "First"),
                project("g-p-second", "Second")
            ]),
        ),
        ("gizmos/g-p-first/conversations?cursor=0".into(), json!([])),
        ("gizmos/g-p-second/conversations?cursor=0".into(), second),
    ] {
        db.execute(
            "insert into meta(key,value) values(?,?)",
            [
                format!("sync_page:list:{path}"),
                json!({"sync":"retained-test-page","page":{"items":items,"cursor":null}})
                    .to_string(),
            ],
        )
        .unwrap();
    }
}

fn closed_terminal(mut command: Command, sent: impl Fn() -> bool) -> String {
    let mut terminal = command
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .process_group(0)
        .spawn()
        .unwrap();
    let mut line = String::new();
    std::io::BufReader::new(terminal.stderr.take().unwrap())
        .read_line(&mut line)
        .unwrap();
    within(200, || sent().then_some(()));
    assert!(terminal.try_wait().unwrap().is_none());
    let closed = Command::new("kill")
        .args(["-HUP", "--", &format!("-{}", terminal.id())])
        .status()
        .unwrap();
    assert!(closed.success());
    assert!(!terminal.wait().unwrap().success());
    line.split_whitespace().last().unwrap().to_owned()
}

fn listed(upstream: &Upstream, chats: &[(&str, &str)]) {
    let now = chrono::DateTime::<chrono::Utc>::from(std::time::SystemTime::now()).to_rfc3339();
    let rows: Vec<Value> = chats
        .iter()
        .map(|(id, _)| {
            json!({"id":id,"title":"Recorded coend","create_time":now,"update_time":now,
            "is_archived":false})
        })
        .collect();
    upstream.answer("conversations-batch", json!({"status":200,"body":rows}));
    upstream.answer(
        "conversations",
        json!({"status":200,"body":{"items":rows,"total":rows.len()}}),
    );
    for (id, status) in chats {
        upstream.answer(
            &format!("{id}-stream_status"),
            json!({"status":200,"body":{"status":status}}),
        );
    }
}

fn interrupted(events: &[Value], chat: &str, gate: &str) -> Vec<Value> {
    let mut open = events[..20].to_vec();
    open.extend([
        json!({"wait":gate}),
        json!(
            json!({"c":14,"p":"","o":"patch","v":[
                {"p":"/message/content/parts/0","o":"append","v":"A **coend"},
                {"p":"/message/status","o":"replace","v":"finished_partial_completion"},
                {"p":"/message/end_turn","o":"replace","v":false},
                {"p":"/message/metadata","o":"append","v":{"finish_details":
                    {"type":"interrupted","reason":"client_stopped"}}}
            ]})
            .to_string()
        ),
        json!(json!({"type":"message_stream_complete","conversation_id":chat}).to_string()),
    ]);
    open
}

#[test]
fn commands() {
    let dir = offline_profile();
    let profile = dir.path();
    sign_in(profile, "alpha");
    let upstream = Upstream::start(profile);
    let recorded = Recorded::read();
    let _service = upstream.service(profile);
    unpaced(profile);
    let sends = || upstream.requests("f/conversation");
    let stops = || upstream.requests("stop_conversation");
    let run = |arguments: &[&str]| answered(profile, arguments);
    let [chat, absent] = std::array::from_fn(|_| uuid::Uuid::new_v4().to_string());
    let state = |chat: &str| run(&["state", chat]).1;

    let (events, _) = recorded.turn(&chat, "client-created-root", "reply-1", false);
    let open = interrupted(&events, &chat, "stopped");
    upstream.answer(
        "f-conversation.1",
        json!({"chat":chat,"events":open,"conduit":"stop-conduit"}),
    );
    let (sent, created) = run(&["new", "What is a coend?", "instant"]);
    assert!(sent, "{created}");
    assert_eq!(created["chat"], chat);
    let first = created["operation"].as_str().unwrap().to_owned();
    until(|| (state(&chat)["observation"]["state"] == "streaming").then_some(()));
    let running = state(&chat);
    assert_eq!(running["chatgpt"]["state"], "running");
    assert_eq!(running["observation"]["state"], "streaming");
    assert_eq!(running["observation"]["operation"], first);
    assert_eq!(running["answer"]["available"], false);
    assert_eq!(
        run(&["who", &chat]),
        (true, json!({"chat":chat,"owner":null}))
    );
    let (said, refused) = run(&["say", &chat, "Name one example", "instant"]);
    assert!(!said && refused["sent"] == false, "{refused}");
    assert_eq!(sends().len(), 1);
    assert_eq!(upstream.requests(&format!("conversation/{chat}")).len(), 0);

    upstream.answer(&chat, json!({"status":503,"body":{}}));
    upstream.answer("stop_conversation.1", json!({"status":200,"body":{}}));
    let (events, stored) = recorded.turn(&chat, "reply-1", "reply-2", false);
    upstream.answer("f-conversation.2", json!({"events":events}));
    let (continued, result) = std::thread::scope(|scope| {
        let interrupt = scope.spawn(|| run(&["interrupt", &chat, "Name one example", "instant"]));
        until(|| (stops().len() == 1).then_some(()));
        upstream.answer("stopped", json!({}));
        let ended = until(|| {
            let seen = state(&chat);
            (seen["chatgpt"]["state"] != "running").then_some(seen)
        });
        assert_eq!(ended["chatgpt"]["state"], "interrupted");
        assert_eq!(ended["chatgpt"]["source"], "stream");
        assert_eq!(ended["answer"]["partial"], true);
        upstream.answer(
            &chat,
            recorded
                .turn(&chat, "client-created-root", "reply-1", true)
                .1,
        );
        interrupt.join().unwrap()
    });
    assert_eq!(stops()[0]["conduit"], "stop-conduit");
    assert_eq!(
        stops()[0]["body"],
        json!({"conversation_id":chat,"exclude_async_types":[]})
    );
    assert!(continued, "{result}");
    assert_eq!(result["stop"]["state"], "stopped");
    assert_eq!(result["sent"], true);
    upstream.answer(&chat, stored);
    let chats = Chats::open(profile);
    assert_eq!(chats.ended(&first)["outcome"]["interrupted"], true);
    let second = chats.ended(result["operation"].as_str().unwrap());
    assert_eq!(second["state"], "terminalConfirmed");
    assert_eq!(second["outcome"]["canonical"], recorded.text);
    assert_eq!(sends()[1]["body"]["parent_message_id"], "reply-1");

    let (events, stored) = recorded.turn(&chat, "reply-2", "reply-3", false);
    let mut open = events[..20].to_vec();
    open.push(json!({"wait":"lost"}));
    upstream.answer("f-conversation.3", json!({"events":open}));
    let (continued, result) = run(&["interrupt", &chat, "And its dual?", "instant"]);
    assert!(continued, "{result}");
    assert_eq!(result["stop"]["state"], "alreadyEnded");
    assert_eq!(stops().len(), 1);
    let third = result["operation"].as_str().unwrap().to_owned();
    upstream.answer("stop_conversation.2", json!({"status":500,"body":{}}));
    let (continued, result) = run(&["interrupt", &chat, "Stop now", "instant"]);
    assert!(!continued && result["sent"] == false, "{result}");
    assert_eq!(result["stop"]["state"], "unconfirmed");
    let (continued, result) = run(&["interrupt", &absent, "Stop now", "instant"]);
    assert!(!continued && result["sent"] == false, "{result}");
    assert_eq!(result["stop"]["state"], "unavailable");
    assert_eq!((stops().len(), sends().len()), (2, 3));

    upstream.answer(&chat, json!({"status":500,"body":{}}));
    upstream.answer("lost", json!({}));
    chats.ended(&third);
    let lost = state(&chat);
    assert_eq!(lost["chatgpt"]["state"], "running");
    assert_eq!(lost["observation"]["state"], "unknownAnswer");
    assert_eq!(lost["observation"]["interruption"]["kind"], "refused");
    assert_eq!(lost["answer"]["available"], false);
    let (said, refused) = run(&["say", &chat, "Continue", "instant"]);
    assert!(!said && refused["sent"] == false, "{refused}");
    assert_eq!(sends().len(), 3);
    upstream.answer(&chat, stored);
    let (events, stored) = recorded.turn(&chat, "reply-3", "reply-4", false);
    upstream.answer("f-conversation.4", json!({"events":events}));
    let (revived, result) = run(&["revive", &chat, "Continue", "instant"]);
    assert!(revived, "{result}");
    assert_eq!(result["recovery"]["operation"], third);
    assert_eq!(result["recovery"]["state"], "terminalConfirmed");
    assert_eq!(chats.outcome(&third)["outcome"]["canonical"], recorded.text);
    assert_eq!(sends()[3]["body"]["parent_message_id"], "reply-3");
    upstream.answer(&chat, stored);
    chats.ended(result["operation"].as_str().unwrap());
    assert_eq!(sends().len(), 4);
    assert!(sends().iter().all(|send| send["preparing"] == false));
}

#[test]
fn early_stop() {
    let dir = offline_profile();
    let profile = dir.path();
    sign_in(profile, "alpha");
    let upstream = Upstream::start(profile);
    let recorded = Recorded::read();
    let _service = upstream.service(profile);
    unpaced(profile);
    let chats = Chats::open(profile);
    let sends = || upstream.requests("f/conversation");
    let chat = uuid::Uuid::new_v4().to_string();
    let command = |kind: &str| {
        let operation = uuid::Uuid::new_v4().to_string();
        let body = json!({"operation":operation,"kind":kind,"chat":chat,
            "text":"Name one example","power":"instant"});
        let (status, report) = chats.post("say", &body);
        assert_eq!(status, 200, "{report}");
        report
    };
    let unanswered = |parent: &str, status: u8| {
        let (_, mut answer) = recorded.turn(&chat, parent, "reply", false);
        let body = &mut answer["body"];
        body["mapping"].as_object_mut().unwrap().remove("reply");
        body["mapping"]["OUTGOING"]["children"] = json!([]);
        body["current_node"] = json!("OUTGOING");
        body["async_status"] = json!(status);
        answer
    };
    let mut open = recorded.events(&chat, ..3);
    open.push(json!({"cut":""}));

    upstream.answer(&chat, unanswered("client-created-root", 4));
    upstream.answer("stop_conversation", json!({"status":200,"body":{}}));
    upstream.answer("f-conversation.1", json!({"chat":chat,"events":open}));
    let first = chats.send("What is a coend?");
    let waiting = until(|| {
        let receipt = chats.outcome(&first);
        (receipt["reason"] == "No terminal record yet").then_some(receipt)
    });
    assert_eq!(waiting["state"], "uncertain");
    assert_eq!(command("say")["sent"], false);
    assert_eq!(upstream.requests("stop_conversation").len(), 0);
    assert_eq!(sends().len(), 1);

    let (events, stored) = recorded.turn(
        &chat,
        waiting["message"].as_str().unwrap(),
        "reply-1",
        false,
    );
    upstream.answer("f-conversation.2", json!({"events":events}));
    let result = command("interrupt");
    assert_eq!(result["stop"]["state"], "stopped", "{result}");
    assert_eq!(result["sent"], true, "{result}");
    let stopped = chats.outcome(&first);
    assert_eq!(stopped["state"], "terminalConfirmed");
    assert_eq!(stopped["outcome"]["interrupted"], true);
    assert_eq!(stopped["outcome"]["answer"], false);
    assert_eq!(stopped["outcome"]["finalMessage"], Value::Null);
    assert_eq!(sends()[1]["body"]["parent_message_id"], waiting["message"]);
    upstream.answer(&chat, stored);
    let second = chats.ended(result["operation"].as_str().unwrap());
    assert_eq!(second["state"], "terminalConfirmed");
    assert_eq!(second["outcome"]["canonical"], recorded.text);

    upstream.answer("f-conversation.3", json!({"events":open}));
    let result = command("say");
    assert_eq!(result["sent"], true, "{result}");
    upstream.answer(&chat, unanswered("reply-1", 3));
    let third = result["operation"].as_str().unwrap().to_owned();
    until(|| (chats.outcome(&third)["reason"] == "No terminal record yet").then_some(()));
    upstream.answer(&chat, unanswered("reply-1", 4));
    let (status, stop) = chats.post("operation", &json!({"kind":"stop","operation":third}));
    assert_eq!((status, &stop["state"]), (200, &json!("stopped")));
    let seen = chats.get(&format!("state?chat={chat}"));
    assert_eq!(seen["chatgpt"]["state"], "interrupted");
    assert_eq!(seen["answer"]["available"], false);
    assert_eq!(seen["answer"]["message"], Value::Null);
    assert_eq!(sends().len(), 3);
}

#[test]
fn preparation_error() {
    let dir = offline_profile();
    let profile = dir.path();
    sign_in(profile, "alpha");
    let mut command = common::launch(profile);
    command.env("COS_BROWSER_CHAT_CHROME", profile.join("absent"));
    let _service = Service::spawn(profile, &mut command);
    let chats = Chats::open(profile);
    let receipt = chats.ended(&chats.send("What is a coend?"));
    assert_eq!(receipt["state"], "notSent");
    assert_eq!(receipt["reason"], "Preparation failed");
    assert_eq!(receipt["interruption"]["kind"], "preparation");
    let detail = receipt["interruption"]["detail"].as_str().unwrap();
    assert!(
        detail.contains("The headless Chromium gave no DevTools connection"),
        "{detail}"
    );
    assert_eq!(receipt["requests"]["count"], 0);
    let limits: i64 = rusqlite::Connection::open(profile.join("state/core.sqlite"))
        .unwrap()
        .query_row("select count(*) from chat_limits", [], |row| row.get(0))
        .unwrap();
    assert_eq!(limits, 0);
}

#[test]
fn search_stream() {
    let dir = offline_profile();
    let profile = dir.path();
    sign_in(profile, "alpha");
    let upstream = Upstream::start(profile);
    let recorded = Recorded::read();
    let _service = upstream.service(profile);
    unpaced(profile);
    let chats = Chats::open(profile);
    let chat = uuid::Uuid::new_v4().to_string();
    let source = |site: &str| {
        json!([{"type":"web_search_source","url":format!("https://{site}/"),"title":site,
            "attribution":site,"siteDomain":site}])
    };
    let mut events = recorded.events(&chat, ..);
    let search = [
        json!({"c":40,"v":{"message":{"id":"thoughts","author":{"role":"assistant"},
            "recipient":"all","channel":null,"content":{"content_type":"thoughts","thoughts":[]},
            "metadata":{"dil_v2_reasoning":{"appData":{"items":[{"resources":[]}]}}}}}}),
        json!({"c":40,"o":"append","v":source("one.example"),
            "p":"/message/metadata/dil_v2_reasoning/appData/items/0/resources"}),
        json!({"v":source("two.example")}),
        json!({"v":source("three.example")}),
        json!({"v":source("four.example")}),
    ];
    events.splice(19..19, search.map(|event| json!(event.to_string())));
    upstream.answer(&chat, recorded.stored(&chat));
    upstream.answer("f-conversation", json!({"chat":chat,"events":events}));
    let receipt = chats.ended(&chats.send("What is a coend?"));
    assert_eq!(receipt["interruption"], Value::Null);
    assert_eq!(receipt["position"], events.len() - 2);
    assert_eq!(receipt["state"], "terminalConfirmed");
    assert_eq!(receipt["outcome"]["canonical"], recorded.text);
}

#[test]
fn branch_history() {
    let dir = offline_profile();
    let profile = dir.path();
    sign_in(profile, "alpha");
    let upstream = Upstream::start(profile);
    let recorded = Recorded::read();
    let _service = upstream.service(profile);
    unpaced(profile);
    let chats = Chats::open(profile);
    let [origin, chat, question, parent] = [(); 4].map(|()| uuid::Uuid::new_v4().to_string());
    let (events, stored) = recorded.turn(&chat, &parent, "answer-1", false);
    let mut events: Vec<Value> = events
        .iter()
        .map(|event| {
            let Ok(mut event) = serde_json::from_str::<Value>(event.as_str().unwrap()) else {
                return event.clone();
            };
            if let Some(channel) = event["c"].as_u64() {
                event["c"] = json!(channel + 2);
            }
            json!(event.to_string())
        })
        .collect();
    let copied = [
        json!({"c":0,"o":"add","p":"","v":{"message":{"id":question,"author":{"role":"user"},
            "recipient":"all","status":"finished_successfully","metadata":{},
            "content":{"content_type":"text","parts":["What is an end?"]}}}}),
        json!({"c":1,"v":{"message":{"id":parent,"author":{"role":"assistant"},
            "recipient":"all","channel":"final","status":"finished_successfully","end_turn":true,
            "metadata":{"parent_id":question},
            "content":{"content_type":"text","parts":["An end is a universal wedge."]}}}}),
    ];
    let first = events
        .iter()
        .position(|event| event.as_str().unwrap().contains("\"message\":{"))
        .unwrap();
    let mut late = vec![json!({"wait":"resumed"})];
    late.extend(events.split_off(first));
    events.extend(copied.map(|event| json!(event.to_string())));
    let replayed = events.len();
    upstream.answer("f-conversation", json!({"chat":chat,"events":events}));
    upstream.answer("f-conversation-resume.1", json!({"events":late}));
    upstream.answer(&chat, stored);
    let operation = uuid::Uuid::new_v4().to_string();
    chats.versions();
    let (status, sent) = chats.post(
        "send",
        &json!({"operation":operation,"kind":"next","text":"What is a coend?","power":"instant",
            "conversationId":null,"parentId":parent,
            "branchFrom":{"conversation":origin,"message":parent}}),
    );
    assert_eq!(status, 202, "{sent}");
    let waiting = until(|| {
        let receipt = chats.outcome(&operation);
        let resumed = upstream.requests("f/conversation/resume").len() == 1;
        (resumed || receipt["active"] == false).then_some(receipt)
    });
    assert_eq!(waiting["interruption"]["kind"], "eof", "{waiting}");
    assert_eq!(waiting["interruption"]["offset"], replayed);
    assert_eq!(waiting["chat"], chat);
    assert_eq!(waiting["outcome"]["accepted"], false);
    assert_eq!(waiting["outcome"]["reply"], Value::Null);
    upstream.answer("resumed", json!({}));
    let receipt = chats.ended(&operation);
    assert_eq!(receipt["state"], "terminalConfirmed", "{receipt}");
    assert_eq!(receipt["outcome"]["finalMessage"], "answer-1");
    assert_eq!(receipt["outcome"]["canonical"], recorded.text);
    assert_eq!(receipt["outcome"]["conflicts"], json!([]));
}

#[test]
fn network_loss() {
    let dir = offline_profile();
    let profile = dir.path();
    sign_in(profile, "alpha");
    let upstream = Upstream::start(profile);
    let recorded = Recorded::read();
    let tunnel = Tunnel::open(Some(upstream.address()));
    let _service = upstream.service_through(profile, &tunnel.url());
    let core = unpaced(profile);
    let sends = || upstream.requests("f/conversation");
    let stops = || upstream.requests("stop_conversation");
    let run = |arguments: &[&str]| answered(profile, arguments);
    let chat = uuid::Uuid::new_v4().to_string();
    let absent = json!({"status":503,"body":{}});

    let (events, _) = recorded.turn(&chat, "client-created-root", "reply-1", false);
    let mut open = events[..20].to_vec();
    open.push(json!({"wait":"end"}));
    upstream.answer(&chat, absent);
    upstream.answer("f-conversation.1", json!({"chat":chat,"events":open}));
    let (sent, created) = run(&["new", "What is a coend?", "instant"]);
    assert!(sent, "{created}");
    until(|| (run(&["state", &chat]).1["observation"]["state"] == "streaming").then_some(()));
    tunnel.cut();
    let (continued, result) = run(&["interrupt", &chat, "Name one example", "instant"]);
    assert!(!continued && result["sent"] == false, "{result}");
    assert_eq!(result["stop"]["state"], "unconfirmed");
    assert_eq!((stops().len(), sends().len()), (0, 1));

    tunnel.restore();
    upstream.answer("stop_conversation", json!({"status":200,"body":{}}));
    let (events, stored) = recorded.turn(&chat, "reply-1", "reply-2", false);
    upstream.answer("f-conversation.2", json!({"events":events}));
    let (continued, result) = std::thread::scope(|scope| {
        let interrupt = scope.spawn(|| run(&["interrupt", &chat, "Name one example", "instant"]));
        until(|| (stops().len() == 1).then_some(()));
        upstream.answer(
            &chat,
            recorded
                .turn(&chat, "client-created-root", "reply-1", true)
                .1,
        );
        interrupt.join().unwrap()
    });
    assert!(continued, "{result}");
    assert_eq!(result["stop"]["state"], "stopped");
    upstream.answer(&chat, stored);
    let chats = Chats::open(profile);
    chats.ended(result["operation"].as_str().unwrap());

    let (events, stored) = recorded.turn(&chat, "reply-2", "reply-3", false);
    upstream.answer("f-conversation.3", json!({"events":events}));
    let (continued, result) = std::thread::scope(|scope| {
        let interrupt = scope.spawn(|| run(&["interrupt", &chat, "And its dual?", "instant"]));
        until(|| {
            core.query_row("select count(*)=3 from chat_operations", [], |row| {
                row.get::<_, bool>(0)
            })
            .unwrap()
            .then_some(())
        });
        tunnel.lose_answers_after(1);
        until(|| (tunnel.lost() > 0).then_some(()));
        tunnel.cut();
        upstream.answer(&chat, stored);
        let refused = interrupt.join().unwrap();
        tunnel.restore();
        refused
    });
    assert!(!continued, "{result}");
    assert_eq!(result["stop"]["state"], "alreadyEnded");
    assert_eq!(result["sent"], Value::Null);
    let lost = chats.ended(result["operation"].as_str().unwrap());
    assert_eq!(lost["state"], "terminalConfirmed");
    assert_eq!(lost["acceptedAt"], Value::Null);
    assert_eq!(lost["interruption"]["kind"], "connection");
    assert_eq!(lost["outcome"]["canonical"], recorded.text);
    assert_eq!(lost["requests"]["counts"]["send"], 1);
    assert_eq!((stops().len(), sends().len()), (1, 3));
}

#[test]
fn external_commands() {
    let dir = offline_profile();
    let profile = dir.path();
    sign_in(profile, "alpha");
    let upstream = Upstream::start(profile);
    let recorded = Recorded::read();
    let service = upstream.service(profile);
    let core = unpaced(profile);
    let sends = || upstream.requests("f/conversation");
    let run = |arguments: &[&str]| answered(profile, arguments);
    let [chat, external] = std::array::from_fn(|_| uuid::Uuid::new_v4().to_string());

    upstream.answer(
        &external,
        recorded
            .turn(&external, "client-created-root", "outside", false)
            .1,
    );
    upstream.answer(
        &chat,
        recorded
            .turn(&chat, "client-created-root", "reply-1", true)
            .1,
    );
    listed(
        &upstream,
        &[(&chat, "IS_STREAMING"), (&external, "COMPLETE")],
    );
    let (shown, rows) = run(&["chats", "10", "", "20", "false", "true"]);
    assert!(shown);
    let row = |id: &str| {
        let rows = rows.as_array().unwrap();
        rows.iter().find(|row| row["id"] == id).unwrap().clone()
    };
    assert_eq!(row(&chat)["state"], "busy");
    let seen = row(&external);
    assert_eq!(seen["state"], "idle");
    assert_eq!(seen["model"], "gpt-6-2");
    assert_eq!((&seen["user"], &seen["assistant"]), (&json!(1), &json!(1)));
    let length = "What is a coend?".chars().count() + recorded.text.chars().count();
    assert_eq!(seen["tokens"], length.div_ceil(4));

    let (_, mut opened) = recorded.turn(&external, "client-created-root", "outside", false);
    opened["body"]["mapping"]["outside"]["children"] = json!(["outside-part"]);
    opened["body"]["mapping"]["outside-part"] = json!({"id":"outside-part","parent":"outside",
        "children":[],"message":{"id":"outside-part","author":{"role":"assistant"},
        "recipient":"all","channel":"final","status":"finished_successfully","end_turn":true,
        "metadata":{"is_visually_hidden_from_conversation":true},
        "content":{"content_type":"text","parts":["last part"]}}});
    opened["body"]["current_node"] = json!("outside-part");
    upstream.answer(&external, opened);
    let chats = Chats::open(profile);
    let (mut events, stored) = recorded.turn(&external, "outside", "answer-1", false);
    let input = json!({"type":"input_message","conversation_id":external,"input_message":{
        "id":"OUTGOING","author":{"role":"user"},"content":{"content_type":"text"},
        "metadata":{"parent_id":"outside-part"}}});
    events.insert(1, json!(input.to_string()));
    upstream.answer("f-conversation.1", json!({"events":events}));
    let (revived, result) = run(&["revive", &external, "Name one example", "instant"]);
    assert!(revived, "{result}");
    assert_eq!(result["recovery"], Value::Null);
    assert_eq!(sends()[0]["body"]["parent_message_id"], "outside");
    upstream.answer(&external, stored);
    let first = chats.ended(result["operation"].as_str().unwrap());
    assert_eq!(first["state"], "terminalConfirmed");
    assert_eq!(first["interruption"], Value::Null);

    let (events, stored) = recorded.turn(&external, "answer-1", "answer-2", false);
    let mut late = vec![json!({"wait":"closed"})];
    late.extend(events);
    upstream.answer("f-conversation.2", json!({"events":late}));
    let closed = closed_terminal(
        just(profile, &["say", &external, "And its dual?", "instant"]),
        || sends().len() == 2,
    );
    upstream.answer(&external, stored);
    upstream.answer("closed", json!({}));
    let complete = chats.ended(&closed);
    assert_eq!(complete["state"], "terminalConfirmed");
    assert_eq!(complete["outcome"]["finalMessage"], "answer-2");
    assert_eq!(complete["outcome"]["canonical"], recorded.text);
    let (_, answer) = run(&["state", &external]);
    assert_eq!(answer["chatgpt"]["state"], "finished");
    assert_eq!(answer["answer"]["available"], true);
    assert_eq!(answer["answer"]["message"], "answer-2");

    core.execute_batch(
        "insert into executions(reference) values('retained-execution');
        insert into claims(name,reference,token,workspace) values('Review','retained-execution','retained','/');",
    )
    .unwrap();
    core.execute(
        "insert into worker_turns select ?1,'retained-run',id,id,'' from claims where token='retained'",
        [&closed],
    )
    .unwrap();
    let (_, owned) = run(&["who", &external]);
    assert_eq!(
        owned["owner"],
        json!({"run":"retained-run","name":"Review","reference":"retained-execution"})
    );
    let (said, refused) = run(&["say", &external, "Continue", "instant"]);
    assert!(!said && refused["sent"] == false, "{refused}");
    assert_eq!(sends().len(), 2);
    assert!(sends().iter().all(|send| send["preparing"] == false));

    drop(service);
    let known = offline_chats(profile, false);
    assert!(known.iter().any(|row| row["id"] == external.as_str()));
    for arguments in [
        &["chats"][..],
        &["new", "What is a coend?"],
        &["say", &chat, "Continue"],
        &["state", &chat],
        &["who", &chat],
        &["interrupt", &chat, "Continue"],
        &["revive", &chat, "Continue"],
    ] {
        let output = just(profile, arguments).output().unwrap();
        assert!(!output.status.success() && output.stdout.is_empty());
        let said = String::from_utf8(output.stderr).unwrap();
        assert!(said.contains("chat service does not answer"), "{said}");
    }
}

#[test]
fn recent_list() {
    let dir = offline_profile();
    let profile = dir.path();
    sign_in(profile, "alpha");
    let upstream = Upstream::start(profile);
    let recorded = Recorded::read();
    let _service = upstream.service(profile);
    let _core = unpaced(profile);
    let chat = uuid::Uuid::new_v4().to_string();
    upstream.answer(
        &chat,
        recorded
            .turn(&chat, "client-created-root", "reply-1", false)
            .1,
    );
    listed(&upstream, &[(&chat, "COMPLETE")]);
    let now = chrono::DateTime::<chrono::Utc>::from(std::time::SystemTime::now()).to_rfc3339();
    let mut page = vec![json!({"id":chat,"title":"Recorded coend","create_time":now,
        "update_time":now,"is_archived":false})];
    page.extend((1..100).map(|_| {
        json!({"id":uuid::Uuid::new_v4().to_string(),"title":"Earlier work","create_time":now,
            "update_time":now,"is_archived":false})
    }));
    upstream.answer(
        "conversations",
        json!({"status":200,"body":{"items":page,"total":1400}}),
    );
    let (shown, rows) = answered(profile, &["chats", "10", "coend", "20", "false", "true"]);
    assert!(shown);
    assert_eq!(rows[0]["id"], chat);
    assert_eq!(upstream.requests("conversations").len(), 1);
    upstream.answer("conversations", json!({"status":429,"body":{}}));
    let refused = just(profile, &["chats", "10", "coend"]).output().unwrap();
    assert!(!refused.status.success());
    let error = String::from_utf8(refused.stderr).unwrap();
    assert!(
        error.contains("ChatGPT activity unavailable: ChatGPT returned HTTP 429"),
        "{error}"
    );
}

fn offline_chats(profile: &Path, archived: bool) -> Vec<Value> {
    let output = Command::new("just")
        .current_dir(env!("CARGO_MANIFEST_DIR"))
        .env("XDG_CONFIG_HOME", profile)
        .env("XDG_DATA_HOME", profile)
        .env_remove("XDG_RUNTIME_DIR")
        .args(["chats", "0", "", "0", &archived.to_string(), "true", "true"])
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    serde_json::from_slice(&output.stdout).unwrap()
}

#[test]
fn resume_limit() {
    let dir = offline_profile();
    let profile = dir.path();
    sign_in(profile, "alpha");
    let upstream = Upstream::start(profile);
    let recorded = Recorded::read();
    let chat = uuid::Uuid::new_v4().to_string();
    upstream.answer(
        "f-conversation",
        json!({"chat":chat,"events":recorded.events(&chat, ..20)}),
    );
    upstream.answer("f-conversation-resume.1", json!({"events":[]}));
    upstream.answer("f-conversation-resume.2", json!({"events":[]}));
    upstream.answer(
        "f-conversation-resume.3",
        json!({"events":[{"wait":"restarted"}]}),
    );
    upstream.answer(
        "f-conversation-resume.4",
        json!({"status":404,"body":{"detail":{"code":"conduit_miss"}}}),
    );
    upstream.answer("f-conversation-resume", json!({"events":[]}));
    upstream.answer(&chat, recorded.stored(&chat));
    let service = upstream.service(profile);
    let core = unpaced(profile);
    let chats = Chats::open(profile);
    let operation = chats.send("What is a coend?");
    let resumes = || upstream.requests("f/conversation/resume");
    until(|| (resumes().len() == 3).then_some(()));
    let waiting = chats.outcome(&operation);
    assert_eq!(waiting["state"], "uncertain");
    assert_eq!(waiting["interruption"]["kind"], "noProgress");
    assert_eq!(waiting["interruption"]["status"], 200);
    assert_eq!(waiting["interruption"]["offset"], 20);
    drop(service);
    upstream.answer("restarted", json!({}));
    let service = upstream.service(profile);
    let receipt = Chats::open(profile).ended(&operation);
    assert_eq!(receipt["state"], "terminalConfirmed");
    assert_eq!(receipt["outcome"]["canonical"], recorded.text);
    assert_eq!(receipt["interruption"]["kind"], "refused");
    assert_eq!(receipt["interruption"]["status"], 404);
    assert_eq!(receipt["requests"]["counts"]["resume"], 4);
    assert_eq!(receipt["requests"]["counts"]["send"], 1);
    for resume in resumes() {
        assert_eq!(
            resume["body"],
            json!({"conversation_id":chat,"offset":20}),
            "a resume changed the admitted position"
        );
        assert_eq!(resume["conduit"], "recorded-conduit");
        assert_eq!(resume["authorized"], true);
    }

    let bounded = uuid::Uuid::new_v4().to_string();
    upstream.answer(
        "f-conversation.2",
        json!({"chat":bounded,"events":recorded.events(&bounded, ..20)}),
    );
    upstream.answer(
        "f-conversation-resume.5",
        json!({"events":[{"wait":"exhausted"}]}),
    );
    upstream.answer(&bounded, recorded.stored(&bounded));
    let operation = Chats::open(profile).send("What is a coend?");
    until(|| (resumes().len() == 5).then_some(()));
    drop(service);
    upstream.answer("exhausted", json!({}));
    for _ in 0..10 {
        core.execute(
            "insert into chat_requests(account,operation,class,cause,model,started,finished,status)
            select account,operation,class,cause,model,started,finished,200 from chat_requests
            where operation=? and class='resume' limit 1",
            [&operation],
        )
        .unwrap();
    }
    let _service = upstream.service(profile);
    let receipt = Chats::open(profile).ended(&operation);
    assert_eq!(receipt["requests"]["counts"]["resume"], 12);
    assert_eq!(resumes().len(), 6);
    assert_eq!(receipt["interruption"]["kind"], "noProgress");
    assert_eq!(receipt["state"], "terminalConfirmed");
    assert_eq!(receipt["outcome"]["canonical"], recorded.text);
    let sends = upstream.requests("f/conversation");
    assert_eq!(sends.len(), 2);
    for send in sends {
        assert_eq!(
            send["preparing"], false,
            "a preparation outlived the dispatch"
        );
        assert_eq!(
            send["body"]["messages"][0]["content"]["parts"][0],
            "What is a coend?"
        );
        assert_eq!(send["body"]["model"], "gpt-6-2-instant");
    }
}

#[test]
fn interruption_sources() {
    let dir = offline_profile();
    let profile = dir.path();
    sign_in(profile, "alpha");
    let upstream = Upstream::start(profile);
    let recorded = Recorded::read();
    let _service = upstream.service(profile);
    let _core = unpaced(profile);
    let chats = Chats::open(profile);
    let deliver = |first: Vec<Value>, ending: Value, resumed: Option<Value>, stored: bool| {
        let chat = uuid::Uuid::new_v4().to_string();
        let number = upstream.requests("f/conversation").len() + 1;
        let mut events: Vec<Value> = first
            .into_iter()
            .map(|event| json!(event.as_str().unwrap().replace("CHAT", &chat)))
            .collect();
        events.push(ending);
        upstream.answer(
            &format!("f-conversation.{number}"),
            json!({"chat":chat,"events":events}),
        );
        if let Some(resumed) = resumed {
            let next = upstream.requests("f/conversation/resume").len() + 1;
            let text = resumed.to_string().replace("CHAT", &chat);
            upstream.answer(
                &format!("f-conversation-resume.{next}"),
                serde_json::from_str(&text).unwrap(),
            );
        }
        if stored {
            upstream.answer(&chat, recorded.stored(&chat));
        }
        chats.ended(&chats.send("What is a coend?"))
    };
    let resumes = || upstream.requests("f/conversation/resume");

    let advancing = deliver(
        recorded.events("CHAT", ..100),
        json!({"cut":""}),
        Some(json!({"events":recorded.events("CHAT", 100..)})),
        true,
    );
    assert_eq!(advancing["state"], "terminalConfirmed");
    assert_eq!(advancing["interruption"]["kind"], "read");
    assert_eq!(advancing["interruption"]["offset"], 100);
    assert!(
        !advancing["interruption"]["detail"]
            .as_str()
            .unwrap()
            .is_empty()
    );
    assert_eq!(resumes().last().unwrap()["body"]["offset"], 100);
    assert_eq!(advancing["requests"]["counts"]["resume"], 1);
    assert_eq!(advancing["requests"]["counts"]["send"], 1);
    assert_eq!(advancing["outcome"]["answer"], true);
    assert_eq!(advancing["outcome"]["canonical"], recorded.text);

    let provider = deliver(
        recorded.events("CHAT", ..20),
        json!({"hex":"ff"}),
        Some(
            json!({"events":[json!({"error_code":"internal_server_error",
            "detail":"The recorded provider failure","conversation_id":"CHAT"}).to_string()]}),
        ),
        true,
    );
    assert_eq!(provider["state"], "providerError");
    assert_eq!(provider["interruption"]["kind"], "decode");
    assert_eq!(provider["interruption"]["offset"], 20);
    assert_eq!(
        provider["outcome"]["error"]["code"],
        "internal_server_error"
    );
    assert_eq!(
        provider["outcome"]["error"]["detail"],
        "The recorded provider failure"
    );
    assert_eq!(provider["requests"]["counts"]["resume"], 1);

    let before = resumes().len();
    let invalid = deliver(
        recorded.events("CHAT", ..20),
        json!("{\"c\":14,\"p\":\"/message/metadata/search_result_groups\",\"v\":[]}"),
        None,
        true,
    );
    assert_eq!(invalid["interruption"]["kind"], "invalid");
    assert_eq!(invalid["interruption"]["offset"], 20);
    assert_eq!(
        invalid["interruption"]["detail"],
        "Missing delta operation for an array at /message/metadata/search_result_groups"
    );
    assert_eq!(resumes().len(), before, "invalid data was read again");
    assert_eq!(invalid["state"], "terminalConfirmed");
    assert_eq!(invalid["outcome"]["canonical"], recorded.text);
    assert_eq!(upstream.requests("f/conversation").len(), 3);
}

#[test]
fn chat_recovery() {
    let dir = offline_profile();
    let profile = dir.path();
    let ledger = profile.join("history.sqlite");
    let db = rusqlite::Connection::open(&ledger).unwrap();
    budget::init(&db).unwrap();
    let headers = reqwest::header::HeaderMap::new();
    for (page, status) in [200, 200, 200, 429].into_iter().enumerate() {
        let at = 1_797_150_490_000 + (128 + 500) * page as i64;
        let row = budget::admit(&db, "alpha", "timer", Class::List, "", at)
            .unwrap()
            .unwrap();
        budget::finish(&db, row, Some(status), &headers, None, at + 128).unwrap();
    }
    drop(db);
    let db = rusqlite::Connection::open(&ledger).unwrap();
    let history = budget::report(&db, "alpha", "timer").unwrap();
    assert_eq!(history["counts"]["list"], 4);
    assert_eq!(history["counts"]["detail"], 0);
    let refusal = &history["requests"][3];
    assert_eq!(refusal["status"], 429);
    assert_eq!(refusal["scope"], "operation");
    assert_eq!(refusal["reason"], "list_rate_limited");
    for key in ["retryAfter", "resetAt", "until", "source"] {
        assert_eq!(refusal.get(key), Some(&Value::Null));
    }
    assert!(
        budget::admit(
            &db,
            "alpha",
            "refresh",
            Class::Detail,
            "",
            1_797_150_492_012
        )
        .unwrap()
        .is_ok()
    );
    drop(db);
    assert!(
        Client::builder()
            .unix_socket(profile.join("cos-browser-chat/http.sock"))
            .no_proxy()
            .timeout(Duration::from_secs(1))
            .build()
            .unwrap()
            .get("http://127.0.0.1:8780/api/account")
            .send()
            .is_err()
    );
    let missing = Command::new("just")
        .args(["--justfile", "../justfile", "--working-directory"])
        .arg(profile)
        .arg("chat-sync")
        .current_dir(env!("CARGO_MANIFEST_DIR"))
        .env("XDG_RUNTIME_DIR", profile)
        .output()
        .unwrap();
    assert!(!missing.status.success());
    assert!(missing.stdout.is_empty());
    let message = String::from_utf8(missing.stderr).unwrap();
    assert!(
        message.contains("target/debug/chat-sync is missing")
            && message.contains("just _prepare-service-test chat_recovery"),
        "{message}"
    );
    for (mut command, name) in [
        (scheduled(profile, "absent"), "absent"),
        (schedule(profile), "unit"),
    ] {
        let (success, outcome) = report(command.output().unwrap());
        assert!(!success);
        assert!(outcome["id"].is_null());
        assert!(outcome["read"].is_null());
        assert!(
            outcome["error"].as_str().unwrap().contains("did not start"),
            "{outcome}"
        );
        assert!(requests(profile, name).is_empty());
    }
    assert!(
        fs::read_to_string(profile.join("unit"))
            .unwrap()
            .contains("target/debug/chat-sync\", [")
    );
    let root = profile.join("chat-on-steroids");
    fs::create_dir_all(&root).unwrap();
    let login = root.join("chatgpt-session.json");
    let select = |account: &str| {
        fs::write(
            &login,
            json!({"accountId":account,"accessToken":"expired-test-session",
            "cookies":{},"expires":"2020-01-01T00:00:00Z"})
            .to_string(),
        )
        .unwrap();
    };
    select("alpha");
    let service = start(profile, "before");
    let runtime = profile.join("cos-browser-chat");
    let key = fs::read_to_string(runtime.join("key")).unwrap();
    let client = Client::builder()
        .unix_socket(runtime.join("http.sock"))
        .no_proxy()
        .timeout(Duration::from_secs(4))
        .build()
        .unwrap();
    let request = |route: &str, data: Option<Value>, expected: u16| {
        let url = format!("http://127.0.0.1:8780/api/{route}");
        let response = match data {
            Some(body) => client.post(url).json(&body),
            None => client.get(url),
        }
        .header("x-cos-chat", key.trim())
        .send()
        .unwrap();
        assert_eq!(response.status(), expected, "{route}");
        if expected == 422 {
            return Value::Null;
        }
        response.json::<Value>().unwrap()
    };
    request("list", None, 503);
    let (success, denied) = report(scheduled(profile, "denied").output().unwrap());
    assert!(!success);
    uuid::Uuid::parse_str(denied["id"].as_str().unwrap()).unwrap();
    assert!(denied["error"].as_str().unwrap().contains("sign in"));
    assert_eq!(denied["read"], 0);
    assert!(denied["listed"].is_null());
    assert_eq!(
        requests(profile, "denied"),
        ["GET /api/events", "POST /api/sync"]
    );
    let expired = sync(&client, &key, json!({"scope":"list"}));
    let id = expired["id"].as_str().unwrap();
    uuid::Uuid::parse_str(id).unwrap();
    assert!(expired["error"].as_str().unwrap().contains("sign in"));
    assert_eq!(expired["read"], 0);
    assert!(expired["listed"].is_null());
    let account = request("account", None, 200);
    assert_eq!(account["auth"], "expired");
    assert_eq!(account["upstream"]["sync"]["error"], expired["error"]);
    assert!(account["upstream"]["sync"]["failedAt"].is_string());
    request("sync", Some(json!({"scope":"chat","id":"not-an-id"})), 400);
    request("sync", Some(json!({"scope":"list","origin":"other"})), 422);
    assert_eq!(
        request(&format!("log?sync={id}"), None, 200)["items"],
        json!([])
    );
    let chat = uuid::Uuid::new_v4().to_string();
    request(
        "activity",
        Some(json!({"account":"alpha","chats":[chat]})),
        401,
    );
    request(
        "activity",
        Some(json!({"account":"beta","chats":[chat]})),
        409,
    );
    assert!(offline_chats(profile, false).is_empty());
    request("operation", Some(json!({"kind":"archive","id":chat})), 401);
    request(
        "operation",
        Some(json!({"kind":"rename","id":chat,"title":" "})),
        400,
    );
    request("operation", Some(json!({"kind":"delete","id":chat})), 422);
    request(
        "operation",
        Some(json!({"kind":"delete","id":chat,"deleteFiles":false})),
        401,
    );
    request(
        "operation",
        Some(json!({"kind":"select","id":chat,"node":"response"})),
        401,
    );
    request(
        "operation",
        Some(json!({"kind":"unarchive","id":"invalid"})),
        400,
    );
    request("operation", Some(json!({"kind":"pin","id":chat})), 401);
    request("operation", Some(json!({"kind":"unpin","id":chat})), 401);
    request(
        "operation",
        Some(json!({"kind":"move","id":chat,"project":"g-p-../bad"})),
        400,
    );
    request(
        "operation",
        Some(json!({"kind":"projectDelete","id":"g-p-abc"})),
        422,
    );
    request(
        "operation",
        Some(json!({"kind":"projectDelete","id":"g-p-abc","withChats":false})),
        401,
    );
    request(
        "operation",
        Some(json!({"kind":"projectNew","name":"new","instructions":""})),
        401,
    );
    let refused = manage(profile, &["archive", &chat]);
    assert!(!refused.status.success());
    assert!(String::from_utf8_lossy(&refused.stderr).contains("Invalid ChatGPT session"));
    let organize = |action: Value| request("organize", Some(action), 200)["items"].take();
    let projects = organize(json!({"kind":"project.new","name":"Main","parent":null}));
    let first = &projects[0]["id"];
    let projects = organize(json!({"kind":"project.new","name":"Child","parent":first}));
    let second = &projects[1]["id"];
    assert_eq!(projects[1]["parent"], *first);
    request(
        "organize",
        Some(json!({"kind":"project.move","id":first,"parent":second,"position":0})),
        409,
    );
    request(
        "organize",
        Some(json!({"kind":"chat.place","chats":[chat],"project":first,"position":null})),
        409,
    );
    assert_eq!(request("projects", None, 200)["items"], projects);
    let moved = organize(json!({"kind":"project.move","id":second,"parent":null,"position":0}));
    assert_eq!(moved[0]["id"], *second);
    assert_eq!(moved[1]["position"], 1);
    organize(json!({"kind":"project.move","id":second,"parent":first,"position":0}));
    organize(json!({"kind":"project.rename","id":second,"name":" New name "}));
    let remaining = organize(json!({"kind":"project.delete","id":first}));
    assert_eq!(remaining.as_array().unwrap().len(), 1);
    assert!(remaining[0]["parent"].is_null());
    assert_eq!(remaining[0]["name"], "New name");
    request(
        "view",
        Some(json!({"pins":[{"kind":"chat","id":chat,"at":42}]})),
        200,
    );
    request(
        "draft",
        Some(json!({"chat":"new","text":"pending revision"})),
        200,
    );
    request("view", Some(json!({"theme":"dark","power":"high"})), 200);
    request("view", Some(json!({"power":null})), 200);
    let kept = json!({"sidebar":true,"organisation":"list","chat":chat});
    let view = request("view", None, 200);
    assert_eq!(
        json!([view["sidebar"], view["organisation"], view["chat"]]),
        json!([false, "project", null])
    );
    request("view", Some(kept.clone()), 200);
    request("view", Some(json!({"chat":"not-a-uuid"})), 400);
    let core = rusqlite::Connection::open(profile.join("state/core.sqlite")).unwrap();
    let at = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64;
    let detail = budget::admit(&core, "alpha", "limited", Class::Detail, "", at)
        .unwrap()
        .unwrap();
    let mut headers = reqwest::header::HeaderMap::new();
    headers.insert(
        reqwest::header::RETRY_AFTER,
        reqwest::header::HeaderValue::from_static("51"),
    );
    budget::finish(&core, detail, Some(429), &headers, None, at).unwrap();
    drop(core);
    drop(service);
    let directory = root.join("browser-chat");
    fs::create_dir_all(&directory).unwrap();
    let replica = rusqlite::Connection::open(directory.join("alpha.sqlite")).unwrap();
    replica.execute("insert into chat(id,title,create_time,update_time,archived,pinned,index_hash,state) values(?,'pending',1,2,0,0,'','absent')",[&chat]).unwrap();
    assert_eq!(offline_chats(profile, false)[0]["id"], chat);
    let library = profile.join("library");
    let imported: Value = serde_json::from_str(include_str!("branches.json")).unwrap();
    let source = imported["conversation_id"].as_str().unwrap();
    let folder = library.join(format!("conversations/2026/12/example--{source}"));
    fs::create_dir_all(&folder).unwrap();
    fs::write(
        library.join("manifest.json"),
        json!({"entries":{}}).to_string(),
    )
    .unwrap();
    fs::write(folder.join("conversation.json"), imported.to_string()).unwrap();
    let import = Command::new("just")
        .current_dir(env!("CARGO_MANIFEST_DIR"))
        .env("XDG_CONFIG_HOME", profile)
        .env("XDG_DATA_HOME", profile)
        .arg("chat-import-library")
        .arg(&library)
        .output()
        .unwrap();
    assert!(
        import.status.success(),
        "{}",
        String::from_utf8_lossy(&import.stderr)
    );
    assert_eq!(
        serde_json::from_slice::<Value>(&import.stdout).unwrap()["taken"],
        1
    );
    let direct = offline_chats(profile, false);
    let summary = direct.iter().find(|row| row["id"] == source).unwrap();
    assert_eq!(summary["user"], 1);
    assert_eq!(summary["assistant"], 1);
    let operation = uuid::Uuid::new_v4().to_string();
    let unresolved = json!({"operation":operation,"state":"accepted","reason":"Waiting for authoritative evidence"});
    let record =
        json!({"intent":{"kind":"archive","id":chat,"operation":operation},"result":unresolved});
    replica
        .execute(
            "insert into meta values(?,?)",
            [format!("mutation:{operation}"), record.to_string()],
        )
        .unwrap();
    let checkpoint = "sync_page:g-p-recovery:gizmos/g-p-recovery/conversations?cursor=0";
    replica
        .execute(
            "insert into meta values(?,?)",
            [
                checkpoint,
                r#"{"sync":"retained-test-page","page":{"items":[],"cursor":null}}"#,
            ],
        )
        .unwrap();
    let restarted = start(profile, "after");
    let core = rusqlite::Connection::open(profile.join("state/core.sqlite")).unwrap();
    let held = budget::admit(&core, "alpha", "next", Class::Detail, "", at + 1000)
        .unwrap()
        .unwrap_err();
    assert_eq!(held.until, at + 51000);
    assert_eq!(held.scope, "history");
    assert_eq!(held.source, "retryAfter");
    let transaction = core.unchecked_transaction().unwrap();
    for (class, pause) in [(Class::List, 500), (Class::Detail, 5000)] {
        let started = at - 6000;
        let read = budget::admit(&transaction, "history", "first", class, "", started)
            .unwrap()
            .unwrap();
        budget::finish(
            &transaction,
            read,
            Some(200),
            &reqwest::header::HeaderMap::new(),
            None,
            at,
        )
        .unwrap();
        let wait = budget::admit(&transaction, "history", "next", class, "", at + pause - 1)
            .unwrap()
            .unwrap_err();
        assert!(wait.pacing);
        assert_eq!(wait.until, at + pause);
        assert!(
            budget::admit(&transaction, "history", "next", class, "", at + pause)
                .unwrap()
                .is_ok()
        );
    }
    for (account, class) in [
        ("beta", Class::Detail),
        ("alpha", Class::Send),
        ("alpha", Class::List),
    ] {
        assert!(
            budget::admit(&transaction, account, "unrelated", class, "", at + 1000)
                .unwrap()
                .is_ok()
        );
    }
    transaction.rollback().unwrap();
    let mut renewed: Value = serde_json::from_slice(&fs::read(&login).unwrap()).unwrap();
    renewed["expires"] = json!("2099-01-01T00:00:00Z");
    fs::write(&login, renewed.to_string()).unwrap();
    assert_eq!(request("account", None, 200)["auth"], "available");
    let resumed = sync(
        &client,
        &key,
        json!({"scope":"project","id":"g-p-recovery"}),
    );
    assert!(resumed["error"].is_null(), "{resumed}");
    assert_eq!(resumed["listed"], 0);
    assert_eq!(resumed["read"], 0);
    assert!(
        !replica
            .prepare("select 1 from meta where key=?")
            .unwrap()
            .exists([checkpoint])
            .unwrap()
    );
    let logs = request(
        &format!("log?sync={}", resumed["id"].as_str().unwrap()),
        None,
        200,
    );
    let records = logs["items"].as_array().unwrap();
    assert_eq!(records.len(), 2, "{logs}");
    for kind in ["reconciliation", "list read"] {
        let record = records.iter().find(|record| record["kind"] == kind);
        assert_eq!(
            record.unwrap()["facts"]["resumedFrom"],
            "retained-test-page"
        );
    }
    assert!(
        !replica
            .prepare("select 1 from meta where key='sync_pending:g-p-recovery'")
            .unwrap()
            .exists([])
            .unwrap()
    );

    let pending_key = "sync_pending:g-p-recovery";
    replica
        .execute("insert into meta values(?,?)", [pending_key, "1"])
        .unwrap();
    replica
        .execute(
            "update chat set project_id='g-p-recovery' where id=?",
            [&chat],
        )
        .unwrap();
    let interrupted = sync(
        &client,
        &key,
        json!({"scope":"project","id":"g-p-recovery"}),
    );
    assert_eq!(
        interrupted["error"],
        format!("history_rate_limited until {}", at + 51000)
    );
    assert_eq!(interrupted["listed"], 1);
    assert_eq!(interrupted["read"], 0);
    assert!(
        replica
            .prepare("select 1 from meta where key=?")
            .unwrap()
            .exists([pending_key])
            .unwrap()
    );
    assert_eq!(
        replica
            .query_row("select state from chat where id=?", [&chat], |r| r
                .get::<_, String>(0))
            .unwrap(),
        "absent"
    );
    let log = request(
        &format!("log?sync={}", interrupted["id"].as_str().unwrap()),
        None,
        200,
    );
    assert!(
        log["items"]
            .as_array()
            .unwrap()
            .iter()
            .all(|item| item["kind"] != "request")
    );
    replica
        .execute("delete from meta where key=?", [pending_key])
        .unwrap();
    replica
        .execute("update chat set project_id=null where id=?", [&chat])
        .unwrap();
    let stream = client
        .get("http://127.0.0.1:8780/api/events")
        .header("x-cos-chat", key.trim())
        .send()
        .unwrap()
        .error_for_status()
        .unwrap();
    let mut events = std::io::BufReader::new(stream);
    assert_eq!(common::event(&mut events)["kind"], "snapshot");
    let refresh = request("sync", Some(json!({"scope":"chat","id":chat})), 202);
    loop {
        let event = common::event(&mut events);
        if event["phase"] == "ended" {
            assert_eq!(event["id"], refresh["id"]);
            assert_eq!(
                event["error"],
                format!("history_rate_limited until {}", at + 51000)
            );
            assert_eq!(event["read"], 0);
            break;
        }
    }
    drop(events);
    select("alpha");
    assert!(
        common::rpc(&restarted.core, "tools/list", json!({}))["tools"]
            .as_array()
            .unwrap()
            .iter()
            .any(|t| t["name"] == "exec_command")
    );
    let pending = manage(profile, &["chat-receipt", &operation]);
    let graph = request(&format!("chat?id={source}"), None, 200);
    assert_eq!(graph["title"], summary["title"]);
    assert_eq!(graph["currentId"], imported["current_node"]);
    assert_eq!(graph["messages"].as_array().unwrap().len(), 4);
    assert_eq!(
        request("search?q=Caf%C3%A9%20version", None, 200)["items"][0]["id"],
        source
    );
    request("cache", Some(json!({"scope":"chat","id":source})), 200);
    assert_eq!(
        request(&format!("status?id={source}"), None, 200)["state"],
        "absent"
    );
    assert_eq!(
        request("search?q=Caf%C3%A9%20version", None, 200)["items"],
        json!([])
    );
    assert!(!pending.status.success());
    let message = String::from_utf8(pending.stderr).unwrap();
    assert!(
        message.contains(&format!(
            "{operation} accepted. Waiting for authoritative evidence"
        )),
        "{message}"
    );
    assert_eq!(
        request(&format!("receipt?id={operation}"), None, 200),
        unresolved
    );
    assert_eq!(
        request(&format!("log?operation={operation}"), None, 200)["items"],
        json!([])
    );
    assert_eq!(request("projects", None, 200)["items"], remaining);
    let view = request("view", None, 200);
    assert_eq!(view["theme"], "dark");
    assert_eq!(view["pins"][0]["id"], chat);
    assert_eq!(view["power"], Value::Null);
    for (field, value) in kept.as_object().unwrap() {
        assert_eq!(&view[field], value, "{field}");
    }
    let placed =
        organize(json!({"kind":"chat.place","chats":[chat],"project":second,"position":0}));
    assert_eq!(placed[0]["count"], 1);
    let page = request(
        &format!("project?id={}", second.as_str().unwrap()),
        None,
        200,
    );
    assert_eq!(page["items"][0]["id"], chat);
    assert!(page["items"][0]["observedProjectId"].is_null());
    assert_eq!(page["items"][0]["pinned"], true);
    let list = request("list", None, 200);
    assert_eq!(list["total"], 2);
    assert_eq!(list["items"][0]["id"], source);
    assert_eq!(list["items"][1]["id"], chat);
    assert_eq!(
        request("list?pinned=true", None, 200)["items"][0]["id"],
        chat
    );
    assert_eq!(
        request(&format!("status?id={chat}"), None, 200)["state"],
        "absent"
    );
    request("cache", Some(json!({"scope":"chat","id":chat})), 200);
    assert!(
        request(&format!("log?chat={chat}"), None, 200)["items"]
            .as_array()
            .unwrap()
            .iter()
            .any(|item| item["facts"]["machine"] == "CachedRecord")
    );
    select("beta");
    request("list", None, 503);
    select("alpha");
    assert_eq!(request("account", None, 200)["auth"], "expired");
    assert_eq!(
        request("draft?chat=new", None, 200)["draft"]["text"],
        "pending revision"
    );
    assert_eq!(
        request("account", None, 200)["upstream"]["sync"],
        account["upstream"]["sync"]
    );
    select("beta");
    request(&format!("receipt?id={operation}"), None, 503);
    request("draft?chat=new", None, 503);
    select("alpha");
    request("draft", Some(json!({"chat":"new","text":""})), 200);
    assert!(request("draft?chat=new", None, 200)["draft"].is_null());
    let session = json!({"accountId":"gamma","accessToken":"expired-test-session",
        "cookies":{},"expires":"2099-01-01T00:00:00Z"});
    fs::write(&login, session.to_string()).unwrap();
    organize(json!({"kind":"project.new","name":"Kept","parent":null}));
    let gamma = rusqlite::Connection::open(directory.join("gamma.sqlite")).unwrap();
    let names = || -> Vec<String> {
        request("projects", None, 200)["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|item| item["name"].as_str().unwrap().to_owned())
            .collect()
    };
    let synchronized = |remaining: i64| {
        let (success, run) = report(scheduled(profile, "scheduled").output().unwrap());
        assert!(success, "{run}");
        assert!(run["error"].is_null());
        assert!(run["elapsedMs"].is_u64());
        for (field, count) in [("listed", 0), ("read", 0), ("remaining", remaining)] {
            assert_eq!(run[field], count, "{run}");
        }
        assert_eq!(
            requests(profile, "scheduled"),
            ["GET /api/events", "POST /api/sync"]
        );
        let account = request("account", None, 200);
        assert_eq!(account["lastSync"]["id"], run["id"]);
        assert!(account["upstream"]["sync"]["error"].is_null());
        assert!(account["completeListAt"].is_string());
        let log = request(
            &format!("log?sync={}", run["id"].as_str().unwrap()),
            None,
            200,
        );
        let records = log["items"].as_array().unwrap();
        assert_eq!(records.len(), 10, "{log}");
        for kind in ["reconciliation", "list read"] {
            let pages = records.iter().filter(|record| record["kind"] == kind);
            assert_eq!(pages.count(), 5, "{log}");
        }
    };
    retain_pages(&gamma, json!([]));
    synchronized(0);
    assert_eq!(names(), ["Kept", "First", "Second"]);
    gamma
        .execute_batch(
            "delete from local_project where observed_id='g-p-first';
            insert into meta(key,value) values('project_deleted:g-p-first','1')",
        )
        .unwrap();
    retain_pages(&gamma, json!([]));
    synchronized(0);
    assert_eq!(names(), ["Kept", "Second"]);
    organize(json!({"kind":"project.delete","id":"g-p-second"}));
    retain_pages(&gamma, json!([]));
    synchronized(0);
    assert_eq!(names(), ["Kept"]);
    gamma
        .execute_batch(
            "create trigger arrival after delete on meta when old.key='sync_pending:list' begin
                insert into chat(id,title,create_time,update_time,archived,pinned,index_hash,state)
                values('arrived','Arrived',1,2,0,0,'','absent');
            end",
        )
        .unwrap();
    retain_pages(&gamma, json!([]));
    synchronized(1);
    gamma
        .execute_batch("drop trigger arrival; delete from chat where id='arrived'")
        .unwrap();
    let limited = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64;
    let detail = budget::admit(&core, "gamma", "limited", Class::Detail, "", limited)
        .unwrap()
        .unwrap();
    budget::finish(&core, detail, Some(429), &headers, None, limited).unwrap();
    let member = uuid::Uuid::new_v4().to_string();
    retain_pages(
        &gamma,
        json!([{"id":member,"title":"Member","create_time":1,"update_time":2,"gizmo_id":"g-p-second"}]),
    );
    let mut identities = Vec::new();
    for _ in 0..2 {
        let (success, held) = report(scheduled(profile, "held").output().unwrap());
        assert!(!success);
        assert_eq!(
            held["error"],
            format!("history_rate_limited until {}", limited + 51000)
        );
        assert_eq!(held["listed"], 1);
        assert_eq!(held["read"], 0);
        assert_eq!(held["remaining"], 1);
        assert_eq!(
            request("account", None, 200)["upstream"]["sync"]["error"],
            held["error"]
        );
        assert_eq!(
            gamma
                .query_row(
                    "select value from meta where key='sync_pending:list'",
                    [],
                    |r| r.get::<_, String>(0)
                )
                .unwrap(),
            "1"
        );
        identities.push(held["id"].clone());
    }
    assert_ne!(identities[0], identities[1]);
    assert_eq!(names(), ["Kept"]);
    assert_eq!(request("list", None, 200)["items"][0]["id"], member);
    assert_eq!(
        gamma
            .query_row(
                "select (select count(*) from local_place),user_version from pragma_user_version",
                [],
                |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?))
            )
            .unwrap(),
        (0, 6)
    );
    gamma
        .execute("delete from meta where key='sync_pending:list'", [])
        .unwrap();
    core.execute(
        "insert into chat_operations(operation,account,digest,receipt,active) values('active','gamma',x'','{}',1)",
        [],
    )
    .unwrap();
    let interrupted = scheduled(profile, "interrupted")
        .stdout(std::process::Stdio::piped())
        .spawn()
        .unwrap();
    let start = std::time::Instant::now();
    while !fs::read_to_string(profile.join("interrupted"))
        .is_ok_and(|text| text.contains("HTTP/1.1 202"))
    {
        assert!(start.elapsed() < Duration::from_secs(4));
        std::thread::sleep(Duration::from_millis(20));
    }
    let coalesced = request(
        "sync",
        Some(json!({"scope":"list","origin":"scheduled"})),
        202,
    );
    assert_eq!(
        core.query_row(
            "select count(*) from chat_requests where account='gamma' and operation!='limited'",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
    drop(restarted);
    let (success, unknown) = report(interrupted.wait_with_output().unwrap());
    assert!(!success);
    assert_eq!(unknown["id"], coalesced["id"]);
    assert!(unknown["read"].is_null());
    assert!(
        unknown["error"]
            .as_str()
            .unwrap()
            .contains("outcome unknown"),
        "{unknown}"
    );
    core.execute("delete from chat_operations where operation='active'", [])
        .unwrap();
    let upstream = Upstream::start(profile);
    let mut login_delta = session.clone();
    login_delta["accountId"] = json!("delta");
    fs::write(&login, login_delta.to_string()).unwrap();
    let service = upstream.service(profile);
    organize(json!({"kind":"project.new","name":"Kept","parent":null}));
    let delta = rusqlite::Connection::open(directory.join("delta.sqlite")).unwrap();
    core.execute_batch(
        "create trigger elapsed after update of finished on chat_requests
        when new.account='delta' and new.class='detail' begin
            update chat_requests set started=started-5000,finished=finished-5000 where id=new.id;
        end",
    )
    .unwrap();
    let chats = [(); 3].map(|()| uuid::Uuid::new_v4().to_string());
    let entry = |id: &str, title: &str, updated: i64| json!({"id":id,"title":title,"create_time":1,"update_time":updated,"gizmo_id":"g-p-second"});
    let answer = |id: &str, status: u16, title: &str, updated: i64| {
        let body = if status == 200 {
            let mut body = imported.clone();
            body["conversation_id"] = json!(id);
            body["title"] = json!(title);
            body["create_time"] = json!(1);
            body["update_time"] = json!(updated);
            body
        } else {
            json!({"detail":"refused"})
        };
        fs::write(
            upstream.answers.join(id),
            json!({"status":status,"body":body}).to_string(),
        )
        .unwrap();
    };
    let states = || {
        chats.each_ref().map(|id| {
            delta
                .query_row(
                    "select state,body is not null from chat where id=?",
                    [id],
                    |r| Ok((r.get::<_, String>(0)?, r.get::<_, bool>(1)?)),
                )
                .unwrap()
        })
    };
    let state = |name: &str, held: bool| (name.to_owned(), held);
    let attempted = |entries: Value| {
        retain_pages(&delta, entries);
        let (success, run) = report(scheduled(profile, "refusals").output().unwrap());
        let reads: Vec<(String, u16)> = delta
            .prepare(
                "select chat,json_extract(facts,'$.status') from log
                where kind='request' and sync=? order by seq",
            )
            .unwrap()
            .query_map([run["id"].as_str().unwrap()], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .unwrap()
            .map(Result::unwrap)
            .collect();
        (success, run, reads)
    };
    let [first, second, third] = &chats;
    answer(first, 500, "First", 4);
    answer(second, 413, "Second", 3);
    answer(third, 200, "Third", 2);
    let (success, run, reads) = attempted(json!([
        entry(first, "First", 4),
        entry(second, "Second", 3),
        entry(third, "Third", 2)
    ]));
    assert!(
        run["error"].is_null(),
        "a refused body ended the run: {run}"
    );
    assert!(success);
    assert_eq!(
        reads,
        [
            (first.clone(), 500),
            (second.clone(), 413),
            (third.clone(), 200)
        ]
    );
    assert_eq!(run["read"], 1);
    assert_eq!(run["remaining"], 1);
    assert_eq!(
        states(),
        [
            state("inaccessible", false),
            state("absent", false),
            state("verified", true)
        ]
    );
    answer(second, 200, "Second", 3);
    answer(third, 500, "Third", 2);
    let (success, run, reads) = attempted(json!([
        entry(first, "First", 4),
        entry(second, "Second", 3),
        entry(third, "Renamed", 2)
    ]));
    assert!(success && run["error"].is_null(), "{run}");
    assert_eq!(reads, [(second.clone(), 200), (third.clone(), 500)]);
    assert_eq!(run["read"], 1);
    assert_eq!(run["remaining"], 0);
    assert_eq!(
        states(),
        [
            state("inaccessible", false),
            state("verified", true),
            state("inaccessible", true)
        ]
    );
    answer(first, 200, "First", 6);
    answer(third, 200, "Renamed", 5);
    let (success, run, reads) = attempted(json!([
        entry(first, "First", 6),
        entry(second, "Second", 3),
        entry(third, "Renamed", 5)
    ]));
    assert!(success && run["error"].is_null(), "{run}");
    assert_eq!(reads, [(first.clone(), 200), (third.clone(), 200)]);
    assert_eq!(run["read"], 2);
    assert_eq!(states(), [(); 3].map(|()| state("verified", true)));
    answer(third, 500, "Renamed", 5);
    let refresh = sync(&client, &key, json!({"scope":"chat","id":third}));
    assert_eq!(
        refresh["error"],
        "ChatGPT returned HTTP 500 Internal Server Error"
    );
    assert_eq!(states()[2], state("inaccessible", true));
    answer(first, 401, "Changed", 6);
    let (success, run, reads) = attempted(json!([
        entry(first, "Changed", 6),
        entry(second, "Changed", 3),
        entry(third, "Renamed", 5)
    ]));
    assert!(!success);
    assert_eq!(run["error"], "ChatGPT returned HTTP 401 Unauthorized");
    assert_eq!(reads, [(first.clone(), 401)]);
    assert_eq!(run["read"], 0);
    assert_eq!(states()[0], state("stale", true));
    drop(service);
    drop(upstream);
    for trace in ["before", "after"] {
        assert!(
            !fs::read_to_string(profile.join(trace))
                .unwrap()
                .contains("AF_INET")
        );
    }
}

fn manage(profile: &Path, args: &[&str]) -> std::process::Output {
    Command::new("just")
        .current_dir(env!("CARGO_MANIFEST_DIR"))
        .env("XDG_RUNTIME_DIR", profile)
        .args(args)
        .output()
        .unwrap()
}

#[test]
#[ignore]
fn live_chat_projects() {
    use std::{thread::sleep, time::Instant};
    let mut dir = offline_profile();
    dir.disable_cleanup(true);
    let profile = dir.path();
    eprintln!("Private profile {}", profile.display());
    let launched = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64;
    let service = common::Service::spawn(profile, &mut signed_in(profile));
    let runtime = profile.join("cos-browser-chat");
    let key = fs::read_to_string(runtime.join("key")).unwrap();
    let client = Client::builder()
        .unix_socket(runtime.join("http.sock"))
        .no_proxy()
        .timeout(Duration::from_secs(120))
        .build()
        .unwrap();
    let operation = uuid::Uuid::new_v4().to_string();
    let send = json!({"kind":"next","operation":operation,"conversationId":null,"parentId":null,"power":"instant","text":format!("Return only this verification code. {operation}")});
    eprintln!("Project check operation {operation}");
    let api = "http://127.0.0.1:8780/api";
    let call = |route: &str, data: Option<&Value>| {
        let url = format!("{api}/{route}");
        match data {
            Some(body) => client.post(url).json(body),
            None => client.get(url),
        }
        .header("x-cos-chat", key.trim())
        .send()
        .unwrap()
        .error_for_status()
        .unwrap()
        .json::<Value>()
        .unwrap()
    };
    let log = |id: &str| call(&format!("log?operation={id}"), None)["items"].take();
    let cli = |args: &[&str]| {
        let output = manage(profile, args);
        let err = String::from_utf8(output.stderr).unwrap();
        let stdout = String::from_utf8(output.stdout).unwrap();
        eprintln!("{} {} {err}", args[0], output.status);
        let id = err
            .lines()
            .find_map(|line| line.strip_prefix("Operation "))
            .unwrap();
        let evidence = log(id);
        eprintln!("requests {evidence}");
        let writes = evidence
            .as_array()
            .unwrap()
            .iter()
            .filter(|row| row["facts"]["class"] == "mutation")
            .count();
        if args[0] == "projects" {
            assert!(output.status.success());
            assert_eq!(writes, 0);
            return (stdout.trim().to_owned(), Value::Null);
        }
        let result = call(&format!("receipt?id={id}"), None);
        eprintln!("receipt {result}");
        assert_eq!(result["operation"], id);
        assert_eq!(output.status.success(), result["state"] == "confirmed");
        if args[0] == "project-delete" && result["state"] == "refused" {
            assert_eq!(writes, 0);
            assert!(err.contains("Project holds 1 chats"));
        } else {
            assert_eq!(writes, 1);
            if args[0] == "pin" && result["state"] == "refused" {
                assert_eq!(result["status"], 429);
                assert!(
                    result["detail"]
                        .as_str()
                        .unwrap()
                        .contains("maximum number of pinned")
                );
            } else {
                assert_eq!(result["state"], "confirmed");
            }
        }
        (stdout.trim().to_owned(), result)
    };
    let title = format!("Service test {operation}");
    let (project, created) = cli(&["project-new", &title]);
    assert!(project.starts_with("g-p-"));
    assert_eq!(created["id"], project);
    eprintln!("Disposable project {project}");
    let stream = client
        .get(format!("{api}/events"))
        .header("x-cos-chat", key.trim())
        .send()
        .unwrap()
        .error_for_status()
        .unwrap();
    let mut events = std::io::BufReader::new(stream);
    assert_eq!(common::event(&mut events)["kind"], "snapshot");
    assert!(call("account?list=models", None)["error"].is_null());
    let initial = call("send", Some(&send));
    assert_eq!(initial["active"], true);
    let priority_scope = json!({"scope":"project","id":project});
    let waiting = call("sync", Some(&priority_scope));
    assert_eq!(call("sync", Some(&priority_scope))["id"], waiting["id"]);
    assert_eq!(
        call(&format!("outcome?id={operation}"), None)["active"],
        true
    );
    let ledger = rusqlite::Connection::open_with_flags(
        profile.join("state/core.sqlite"),
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
    )
    .unwrap();
    let waiting_id = waiting["id"].as_str().unwrap();
    let request_count = || {
        ledger
            .query_row(
                "select count(*) from chat_requests where operation=?",
                [waiting_id],
                |r| r.get::<_, i64>(0),
            )
            .unwrap()
    };
    assert_eq!(request_count(), 0);
    let start = Instant::now();
    let receipt = loop {
        let status = call(&format!("outcome?id={operation}"), None);
        if status["active"] == false {
            break status;
        }
        assert!(start.elapsed() < Duration::from_secs(790));
        sleep(Duration::from_secs(1));
    };
    eprintln!(
        "Project check state {} reason {} requests {} chat {} message {}",
        receipt["state"],
        receipt["reason"],
        receipt["requests"],
        receipt["chat"],
        receipt["message"]
    );
    assert_eq!(receipt["state"], "terminalConfirmed");
    let priority = loop {
        let event = common::event(&mut events);
        if event["phase"] == "ended" && event["id"] == waiting["id"] {
            break event;
        }
    };
    drop(events);
    assert!(priority["error"].is_null(), "{priority}");
    assert_eq!(priority["listed"], 0);
    assert_eq!(request_count(), 1);
    let first_list: i64 = ledger
        .query_row(
            "select min(started) from chat_requests where operation=? and class='list'",
            [waiting_id],
            |r| r.get(0),
        )
        .unwrap();
    assert!(first_list >= receipt["updatedAt"].as_i64().unwrap());
    eprintln!(
        "Coalesced project refresh {waiting_id} deferred until the active send reconciled: first request {first_list}, terminal {}",
        receipt["updatedAt"]
    );
    assert_eq!(initial["operation"], operation);
    assert_eq!(receipt["operation"], operation);
    assert!(receipt["outcome"]["cacheError"].is_null());
    let chat = receipt["chat"].as_str().unwrap();
    assert_eq!(initial["message"], receipt["message"]);
    assert_eq!(receipt["requests"]["counts"]["send"], 1);
    assert!(
        receipt["requests"]["requests"]
            .as_array()
            .unwrap()
            .iter()
            .any(|r| r["class"] == "detail" && r["status"] == 200)
    );
    let graph = call(&format!("chat?id={chat}"), None);
    assert_eq!(graph["id"], chat);
    assert_eq!(graph["temporary"], false);
    assert!(
        graph["messages"]
            .as_array()
            .unwrap()
            .iter()
            .any(|m| m["id"] == initial["message"]
                && m["role"] == "user"
                && m["text"] == send["text"])
    );
    let node = receipt["outcome"]["finalMessage"].as_str().unwrap();
    assert_eq!(graph["currentId"], node);
    eprintln!(
        "Verified saved chat {chat} operation {operation} outgoing {}",
        initial["message"]
    );
    let account = call("account", None);
    let db = rusqlite::Connection::open_with_flags(
        profile
            .join("chat-on-steroids/browser-chat")
            .join(format!("{}.sqlite", account["account"].as_str().unwrap())),
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
    )
    .unwrap();
    let row = || {
        let text:String=db.query_row("select json_object('title',title,'archived',archived,'pinned',pinned,'project',project_id,'state',state) from chat where id=?",[chat],|r|r.get(0)).unwrap();
        serde_json::from_str::<Value>(&text).unwrap()
    };
    let select =
        json!({"kind":"select","id":chat,"node":node,"operation":uuid::Uuid::new_v4().to_string()});
    let selected = call("operation", Some(&select));
    let selection_id = select["operation"].as_str().unwrap();
    let selection_requests = log(selection_id);
    eprintln!("Selection {selected} {selection_requests}");
    let selection_attempts = selection_requests.as_array().unwrap();
    assert_eq!(
        selection_attempts
            .iter()
            .filter(|r| r["facts"]["class"] == "mutation")
            .count(),
        1
    );
    let confirmations: Vec<_> = selection_attempts
        .iter()
        .filter(|r| r["facts"]["class"] == "detail")
        .collect();
    assert_eq!(confirmations.last().unwrap()["facts"]["status"], 200);
    let mut confirmation_times = ledger.prepare("select started,status,held_until from chat_requests where operation=? and class='detail' order by id").unwrap();
    let attempts: Vec<(i64, Option<i64>, Option<i64>)> = confirmation_times
        .query_map([selection_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .unwrap()
        .map(Result::unwrap)
        .collect();
    for pair in attempts.windows(2) {
        if pair[0].1 == Some(429) {
            assert!(pair[1].0 >= pair[0].2.expect("recorded hold deadline"));
        }
    }
    assert_eq!(call("operation", Some(&select)), selected);
    assert_eq!(log(selection_id), selection_requests);
    assert_eq!(selected["state"], "confirmed");
    assert_eq!(selected["observed"], node);
    assert_eq!(call(&format!("chat?id={chat}"), None)["currentId"], node);
    let (_, rename) = cli(&["rename", chat, &title]);
    assert_eq!(rename["observed"], title);
    assert_eq!(row()["title"], title);
    for (command, state) in [("archive", true), ("unarchive", false)] {
        let (_, result) = cli(&[command, chat]);
        assert_eq!(result["observed"], state);
        assert_eq!(row()["archived"], i32::from(state));
    }
    let (_, pin) = cli(&["pin", chat]);
    if pin["state"] == "confirmed" {
        assert_eq!(pin["observed"], true);
        assert_eq!(row()["pinned"], 1);
    } else {
        assert_eq!(row()["pinned"], 0);
    }
    assert_eq!(cli(&["unpin", chat]).1["observed"], false);
    assert_eq!(row()["pinned"], 0);
    let stored = || {
        db.prepare("select 1 from project where id=? and name=?")
            .unwrap()
            .exists([&project, &title])
            .unwrap()
    };
    assert!(stored());
    assert!(
        cli(&["projects"])
            .0
            .lines()
            .any(|line| line == format!("{project}  {title}"))
    );
    assert_eq!(cli(&["move", &project, chat]).1["observed"], true);
    assert_eq!(row()["project"], project);
    let scope = json!({"scope":"project","id":project});
    let refresh_body = |previous: &Value| {
        let mut result = sync(&client, &key, scope.clone());
        if !result["error"].is_null() {
            let refused = result;
            let refused_id = refused["id"].as_str().unwrap();
            let owner = account["account"].as_str().unwrap();
            let observed = budget::report(&ledger, owner, refused_id).unwrap();
            assert_eq!(observed["counts"]["list"], 1, "{observed}");
            assert_eq!(observed["counts"]["detail"], 1, "{observed}");
            let rejection = observed["requests"].as_array().unwrap().last().unwrap();
            assert_eq!(rejection["class"], "detail", "{observed}");
            assert_eq!(rejection["status"], 429, "{observed}");
            assert_eq!(rejection["scope"], "history", "{observed}");
            assert_eq!(rejection["reason"], "history_rate_limited", "{observed}");
            assert_eq!(rejection["source"], "retryAfter", "{observed}");
            let retry = rejection["retryAfter"].as_i64().unwrap();
            assert!((1..=60).contains(&retry), "{observed}");
            let until = rejection["until"].as_i64().unwrap();
            assert_eq!(refused["listed"], 1);
            assert_eq!(refused["queued"], 1);
            assert_eq!(refused["read"], 0);
            assert_eq!(row()["state"], "stale");
            let pending = format!("sync_pending:{project}");
            assert_eq!(
                db.query_row("select value from meta where key=?", [&pending], |r| r
                    .get::<_, String>(
                    0
                ))
                .unwrap(),
                "1"
            );
            let cached = call(&format!("chat?id={chat}"), None);
            assert_eq!(cached["messages"], previous["messages"]);
            assert_eq!(cached["readAt"], previous["readAt"]);
            let before: i64 = ledger
                .query_row(
                    "select count(*) from chat_requests where account=? and class='detail'",
                    [owner],
                    |r| r.get(0),
                )
                .unwrap();
            let now = || {
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_millis() as i64
            };
            let wait = (until - now()).max(0);
            assert!(wait <= 60_000, "{observed}");
            sleep(Duration::from_millis(wait as u64));
            assert_eq!(
                ledger
                    .query_row(
                        "select count(*) from chat_requests where account=? and class='detail'",
                        [owner],
                        |r| r.get::<_, i64>(0)
                    )
                    .unwrap(),
                before
            );
            assert_eq!(
                budget::report(&ledger, owner, refused_id).unwrap(),
                observed
            );
            result = sync(&client, &key, scope.clone());
            assert_ne!(result["id"], refused["id"]);
            assert!(result["error"].is_null(), "{result}");
            let resumed = budget::report(&ledger, owner, result["id"].as_str().unwrap()).unwrap();
            assert_eq!(resumed["count"], 1, "{resumed}");
            assert_eq!(resumed["counts"]["detail"], 1, "{resumed}");
            assert!(
                resumed["requests"][0]["startedAt"].as_i64().unwrap() >= until,
                "{resumed}"
            );
            assert_eq!(resumed["requests"][0]["status"], 200, "{resumed}");
            assert!(
                !db.prepare("select 1 from meta where key=?")
                    .unwrap()
                    .exists([&pending])
                    .unwrap()
            );
            eprintln!(
                "Observed history hold and explicit checkpoint resumption: {observed} {resumed}"
            );
        }
        result
    };
    let previous = call(&format!("chat?id={chat}"), None);
    let first = refresh_body(&previous);
    assert!(first["error"].is_null(), "{first}");
    assert_eq!(first["listed"], 1);
    let original = call(&format!("chat?id={chat}"), None);
    let original_read = original["readAt"].clone();
    let unchanged = sync(&client, &key, scope.clone());
    assert!(unchanged["error"].is_null(), "{unchanged}");
    assert_eq!(unchanged["read"], 0);
    assert_eq!(
        call(&format!("chat?id={chat}"), None)["readAt"],
        original_read
    );
    let external = offline_profile();
    let external_service = common::Service::spawn(external.path(), &mut signed_in(external.path()));
    let renamed = format!("External verification {operation}");
    let output = manage(external.path(), &["rename", chat, &renamed]);
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    eprintln!(
        "External rename confirmed {}",
        String::from_utf8_lossy(&output.stderr)
    );
    drop(external_service);
    assert_eq!(
        call(&format!("chat?id={chat}"), None)["title"],
        original["title"]
    );
    let changed = refresh_body(&original);
    assert!(changed["error"].is_null(), "{changed}");
    assert_eq!(changed["read"], 1);
    let updated = call(&format!("chat?id={chat}"), None);
    assert_eq!(updated["title"], renamed);
    assert_eq!(updated["messages"], original["messages"]);
    assert_ne!(updated["readAt"], original_read);
    let unchanged = sync(&client, &key, scope);
    assert!(unchanged["error"].is_null(), "{unchanged}");
    assert_eq!(unchanged["read"], 0);
    assert_eq!(
        call(&format!("chat?id={chat}"), None)["readAt"],
        updated["readAt"]
    );
    for report in [&first, &changed, &unchanged] {
        let id = report["id"].as_str().unwrap();
        let actual = ledger
            .query_row(
                "select count(*) from chat_requests where operation=? and class='detail'",
                [id],
                |r| r.get::<_, i64>(0),
            )
            .unwrap();
        assert_eq!(actual, report["read"].as_i64().unwrap());
        let log = call(&format!("log?sync={id}"), None);
        let recorded = log["items"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|row| row["kind"] == "request")
            .count();
        let counted = ledger
            .query_row(
                "select count(*) from chat_requests where operation=?",
                [id],
                |r| r.get::<_, i64>(0),
            )
            .unwrap();
        assert_eq!(i64::try_from(recorded).unwrap(), counted);
    }
    let count = || {
        ledger
            .query_row("select count(*) from chat_requests", [], |r| {
                r.get::<_, i64>(0)
            })
            .unwrap()
    };
    let before_reads = count();
    for route in [
        "account".to_owned(),
        "list".to_owned(),
        "projects".to_owned(),
        "view".to_owned(),
        "draft?chat=new".to_owned(),
        format!("chat?id={chat}"),
        format!("status?id={chat}"),
        format!("search?q={operation}"),
        format!("log?chat={chat}"),
    ] {
        call(&route, None);
    }
    assert_eq!(count(), before_reads);
    eprintln!(
        "External change, unchanged-body reuse and cached reads verified: {first} {changed} {unchanged}"
    );

    assert_eq!(cli(&["project-delete", &project]).1["state"], "refused");
    assert!(stored());
    assert_eq!(cli(&["unmove", chat]).1["observed"], false);
    assert!(row()["project"].is_null());
    if let Some(baseline) = std::env::var_os("COS_CHAT_LIST_BASELINE") {
        let baseline = rusqlite::Connection::open_with_flags(
            baseline,
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
        )
        .unwrap();
        assert_eq!(
            baseline
                .pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))
                .unwrap(),
            6
        );
        let baseline_account: String = baseline
            .query_row("select value from meta where key='account'", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(Some(baseline_account.as_str()), account["account"].as_str());
        let mut replica = rusqlite::Connection::open_with_flags(
            profile
                .join("chat-on-steroids/browser-chat")
                .join(format!("{baseline_account}.sqlite")),
            rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE,
        )
        .unwrap();
        let tx = replica.transaction().unwrap();
        let mut rows = baseline.prepare("select id,title,create_time,update_time,list_time,project_id,archived,pinned,index_hash,list_hash from chat where list_hash is not null and temporary=0 and archived=0 and pinned=0 order by list_time desc limit 100").unwrap();
        let mut rows = rows.query([]).unwrap();
        let mut seeded = 0;
        while let Some(row) = rows.next().unwrap() {
            seeded += tx.execute("insert or ignore into chat(id,title,create_time,update_time,list_time,project_id,archived,pinned,index_hash,list_hash,state) values(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,'absent')", rusqlite::params_from_iter((0..10).map(|i| row.get::<_, rusqlite::types::Value>(i).unwrap()))).unwrap();
        }
        assert!(seeded > 0, "no independent list baseline");
        tx.commit().unwrap();
        eprintln!(
            "Imported {seeded} previously observed list entries for incremental timed check; no bodies or request evidence imported"
        );
    }
    let wait = Instant::now();
    loop {
        let timed = ledger.query_row("select min(started),count(*) from chat_requests where cause='timed list check' and finished is not null and status=200", [], |r| Ok((r.get::<_,Option<i64>>(0)?,r.get::<_,i64>(1)?))).unwrap();
        if let Some(at) = timed.0 {
            assert!(
                at >= launched + 300_000,
                "check occurred before five minutes"
            );
            let result = call("account", None);
            assert!(
                result["upstream"]["sync"]["error"].is_null(),
                "{}",
                result["upstream"]["sync"]
            );
            if result["upstream"]["sync"]["okAt"].is_string() {
                eprintln!(
                    "Five-minute check: first request {} ms after launch; {} completed requests",
                    at - launched,
                    timed.1
                );
                break;
            }
        }
        assert!(
            wait.elapsed() < Duration::from_secs(330),
            "five-minute check did not complete"
        );
        sleep(Duration::from_millis(250));
    }
    assert_eq!(cli(&["delete", chat]).1["observed"], "conversation_deleted");
    assert_eq!(row()["state"], "confirmedRemoved");
    assert_eq!(cli(&["project-delete", &project]).1["observed"], false);
    assert!(!stored());
    let before = db
        .query_row("select count(*) from log", [], |row| row.get::<_, i64>(0))
        .unwrap();
    drop(service);
    let restarted = common::Service::spawn(profile, &mut signed_in(profile));
    let mut stmt = db
        .prepare("select value from meta where key like 'mutation:%'")
        .unwrap();
    let mut checked = 0;
    for item in stmt.query_map([], |row| row.get::<_, String>(0)).unwrap() {
        let record: Value = serde_json::from_str(&item.unwrap()).unwrap();
        assert_eq!(call("operation", Some(&record["intent"])), record["result"]);
        checked += 1;
    }
    assert_eq!(checked, 12);
    assert_eq!(
        db.query_row("select count(*) from log", [], |row| row.get::<_, i64>(0))
            .unwrap(),
        before
    );
    eprintln!("Verified {checked} receipts across restart. No new requests.");
    drop(restarted);
    dir.disable_cleanup(false);
}

#[test]
#[ignore]
fn live_chat_sync_run() {
    let mut dir = offline_profile();
    dir.disable_cleanup(true);
    let profile = dir.path();
    eprintln!("Private profile {}", profile.display());
    let service = common::Service::spawn(profile, &mut signed_in(profile));
    let (success, outcome) = report(schedule(profile).output().unwrap());
    eprintln!("Scheduled synchronization {outcome}");
    assert!(success);
    let ledger = rusqlite::Connection::open_with_flags(
        profile.join("state/core.sqlite"),
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
    )
    .unwrap();
    let owner: String = ledger
        .query_row("select distinct account from chat_requests", [], |r| {
            r.get(0)
        })
        .unwrap();
    let db = rusqlite::Connection::open_with_flags(
        profile
            .join("chat-on-steroids/browser-chat")
            .join(format!("{owner}.sqlite")),
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
    )
    .unwrap();
    let (project, waiting): (String, i64) = db
        .query_row(
            "select project_id,sum(state in ('absent','partial','stale') and id not in
                (select chat from log where kind='request' and chat is not null)) as waiting
            from chat where project_id is not null group by project_id
            having waiting>0 and sum(state='verified')>0 order by waiting limit 1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    let runtime = profile.join("cos-browser-chat");
    let next: Value = Client::builder()
        .unix_socket(runtime.join("http.sock"))
        .no_proxy()
        .build()
        .unwrap()
        .post("http://127.0.0.1:8780/api/sync")
        .header(
            "x-cos-chat",
            fs::read_to_string(runtime.join("key")).unwrap().trim(),
        )
        .json(&json!({"scope":"project","id":project}))
        .send()
        .unwrap()
        .json()
        .unwrap();
    let start = std::time::Instant::now();
    while !db
        .query_row(
            "select stored>0 and stored+refused>=min(?2,2) from (select
                count(*) filter (where kind='transition'
                    and json_extract(facts,'$.evidence')='Conversation read returned HTTP 200') as stored,
                count(*) filter (where kind='request' and chat is not null
                    and json_extract(facts,'$.status')!=200) as refused
            from log where sync=?1)",
            rusqlite::params![next["id"].as_str().unwrap(), waiting],
            |r| r.get::<_, bool>(0),
        )
        .unwrap()
    {
        assert!(start.elapsed() < Duration::from_secs(60));
        std::thread::sleep(Duration::from_millis(50));
    }
    drop(service);
}

#[test]
#[ignore]
fn live_chat_sync() {
    use std::collections::{BTreeMap, BTreeSet};
    let record = Command::new("git")
        .current_dir(env!("CARGO_MANIFEST_DIR"))
        .args([
            "rev-parse",
            "--path-format=absolute",
            "--git-path",
            "chat-sync_run.log",
        ])
        .output()
        .unwrap();
    let record = fs::read_to_string(String::from_utf8(record.stdout).unwrap().trim()).unwrap();
    let field = |name: &str| {
        record
            .lines()
            .find_map(|line| line.strip_prefix(name))
            .unwrap()
    };
    let profile = Path::new(field("Private profile "));
    let outcome: Value = serde_json::from_str(field("Scheduled synchronization ")).unwrap();
    assert!(outcome["error"].is_null());
    let remaining = outcome["remaining"].as_i64().unwrap();
    assert!(remaining > 0);
    assert_eq!(
        requests(profile, "unit"),
        ["GET /api/events", "POST /api/sync"]
    );
    assert!(
        fs::read_to_string(profile.join("unit"))
            .unwrap()
            .contains("target/debug/chat-sync\", [")
    );
    let run = outcome["id"].as_str().unwrap();
    let ledger = rusqlite::Connection::open_with_flags(
        profile.join("state/core.sqlite"),
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
    )
    .unwrap();
    let count = || {
        ledger
            .query_row("select count(*) from chat_requests", [], |r| {
                r.get::<_, i64>(0)
            })
            .unwrap()
    };
    let recorded = count();
    let owner: String = ledger
        .query_row("select distinct account from chat_requests", [], |r| {
            r.get(0)
        })
        .unwrap();
    fs::write(
        profile.join("chat-on-steroids/chatgpt-session.json"),
        json!({"accountId":owner,"accessToken":"expired-test-session",
            "cookies":{},"expires":"2020-01-01T00:00:00Z"})
        .to_string(),
    )
    .unwrap();
    let service = start(profile, "audit");
    let runtime = profile.join("cos-browser-chat");
    let key = fs::read_to_string(runtime.join("key")).unwrap();
    let client = Client::builder()
        .unix_socket(runtime.join("http.sock"))
        .no_proxy()
        .timeout(Duration::from_secs(120))
        .build()
        .unwrap();
    let account: Value = client
        .get("http://127.0.0.1:8780/api/account")
        .header("x-cos-chat", key.trim())
        .send()
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .unwrap();
    for field in ["id", "listed", "read", "remaining"] {
        assert_eq!(account["lastSync"][field], outcome[field], "{field}");
    }
    assert!(account["upstream"]["sync"]["error"].is_null());
    assert!(account["completeListAt"].is_string());
    assert_eq!(account["account"], owner);
    let (next, cause, first): (String, String, i64) = ledger
        .query_row(
            "select operation,cause,min(started) from chat_requests
            where operation!=? and cause!='timed list check'",
            [run],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .unwrap();
    assert_eq!(cause, "owner Synchronize of a project");
    assert_eq!(
        ledger
            .query_row(
                "select count(*) from chat_requests
                where operation not in (?,?) and cause!='timed list check'",
                [run, &next],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
        0
    );
    let evidence = budget::report(&ledger, &owner, run).unwrap();
    let attempts = evidence["requests"].as_array().unwrap();
    assert_eq!(evidence["counts"]["detail"], 100);
    eprintln!("Provider requests {}", evidence["counts"]);
    for attempt in attempts {
        let status = attempt["status"].as_u64().unwrap();
        assert!(
            status == 200 || attempt["class"] == "detail" && ![401, 429].contains(&status),
            "{attempt}"
        );
        assert_eq!(attempt["cause"], "scheduled synchronization");
        assert!(attempt["finishedAt"].as_i64().unwrap() <= first);
        assert!(attempt["until"].is_null());
    }
    for (class, pause) in [("list", 500), ("detail", 5000)] {
        let reads: Vec<_> = attempts
            .iter()
            .filter(|row| row["class"] == class)
            .collect();
        let shortest = reads
            .windows(2)
            .map(|pair| {
                pair[1]["startedAt"].as_i64().unwrap() - pair[0]["finishedAt"].as_i64().unwrap()
            })
            .min()
            .unwrap();
        eprintln!("Shortest {class} pause {shortest} ms");
        assert!(shortest >= pause);
    }
    let db = rusqlite::Connection::open_with_flags(
        profile
            .join("chat-on-steroids/browser-chat")
            .join(format!("{owner}.sqlite")),
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
    )
    .unwrap();
    assert_eq!(
        db.query_row(
            "select json_extract(value,'$.id') from meta where key='last_sync'",
            [],
            |r| r.get::<_, String>(0)
        )
        .unwrap(),
        run
    );
    let texts = |sql: &str, id: &str| -> Vec<String> {
        db.prepare(sql)
            .unwrap()
            .query_map([id], |r| r.get(0))
            .unwrap()
            .map(Result::unwrap)
            .collect()
    };
    let number = |sql: &str| db.query_row(sql, [], |r| r.get::<_, i64>(0)).unwrap();
    let logged = "select facts from log where kind='request' and sync=? order by seq";
    let facts: Vec<Value> = texts(logged, run)
        .iter()
        .map(|text| serde_json::from_str(text).unwrap())
        .collect();
    assert_eq!(facts.len(), attempts.len());
    let mut lists = Vec::new();
    let mut read = BTreeSet::new();
    let mut refused = BTreeMap::new();
    for (fact, attempt) in facts.iter().zip(attempts) {
        assert_eq!(fact["class"], attempt["class"]);
        assert_eq!(fact["status"], attempt["status"]);
        let path = fact["path"].as_str().unwrap();
        match path.strip_prefix("/backend-api/conversation/") {
            Some(id) => {
                assert_eq!(fact["class"], "detail");
                assert!(
                    !read.contains(id) && !refused.contains_key(id),
                    "repeated body read"
                );
                if fact["status"] == 200 {
                    read.insert(id.to_owned());
                } else {
                    refused.insert(id.to_owned(), fact["status"].as_u64().unwrap());
                }
            }
            None => lists.push(path.strip_prefix("/backend-api/").unwrap()),
        }
    }
    assert_eq!(outcome["read"], read.len());
    assert_eq!(read.len() + refused.len(), 100);
    eprintln!("Refused bodies {refused:?}");
    for (id, status) in &refused {
        let recorded: Vec<String> = db
            .prepare(
                "select json_extract(facts,'$.to') from log where kind='transition' and sync=? and chat=?
                and json_extract(facts,'$.evidence')='Conversation read returned HTTP '||?",
            )
            .unwrap()
            .query_map(rusqlite::params![run, id, *status as i64], |r| r.get(0))
            .unwrap()
            .map(Result::unwrap)
            .collect();
        match status {
            413 => assert!(recorded.is_empty()),
            404 => assert!(recorded == ["inaccessible"] || recorded == ["confirmedRemoved"]),
            _ => assert_eq!(recorded, ["inaccessible"]),
        }
    }
    for archived in ["is_archived=false", "is_archived=true"] {
        let offsets: Vec<usize> = lists
            .iter()
            .filter(|path| path.starts_with("conversations?") && path.contains(archived))
            .map(|path| path.rsplit_once("offset=").unwrap().1.parse().unwrap())
            .collect();
        assert!(!offsets.is_empty());
        assert!(
            offsets
                .iter()
                .enumerate()
                .all(|(page, offset)| *offset == page * 100)
        );
        eprintln!("{archived} pages {}", offsets.len());
    }
    assert!(
        lists
            .iter()
            .any(|path| path.starts_with("gizmos/snorlax/sidebar?"))
    );
    let projects = texts("select id from project where id!=?", "");
    assert!(!projects.is_empty());
    for project in &projects {
        assert!(lists.contains(&format!("gizmos/{project}/conversations?cursor=0").as_str()));
    }
    assert!(number("select count(*) from chat where project_id in (select id from project)") > 0);
    assert_eq!(
        db.pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))
            .unwrap(),
        6
    );
    assert_eq!(
        number("select count(*) from chat"),
        outcome["listed"].as_i64().unwrap()
    );
    let (changed, resumed_at): (i64, String) = db
        .query_row(
            "select coalesce(sum((json_extract(facts,'$.to') in ('absent','partial','stale'))
            -(json_extract(facts,'$.from') in ('absent','partial','stale'))),0),min(at) from log
            where kind='transition' and seq>(select max(seq) from log where sync=?)",
            [run],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(
        number("select count(*) from chat where state in ('absent','partial','stale')"),
        remaining + changed
    );
    let requested: BTreeSet<_> = texts(
        "select chat from log where kind='request' and chat is not null and sync=?",
        &next,
    )
    .into_iter()
    .collect();
    let stored: BTreeSet<_> = texts(
        "select chat from log where kind='request' and chat is not null and sync=?
        and json_extract(facts,'$.status')=200",
        &next,
    )
    .into_iter()
    .collect();
    let bodies: BTreeSet<_> = read.union(&stored).cloned().collect();
    let committed: BTreeSet<_> = texts(
        "select id from chat where state!=? and body is not null and read_at is not null",
        "absent",
    )
    .into_iter()
    .collect();
    assert_eq!(committed, bodies);
    let mut offline = offline_chats(profile, false);
    offline.append(&mut offline_chats(profile, true));
    assert!(offline.len() as i64 >= outcome["listed"].as_i64().unwrap());
    let offline: BTreeSet<_> = offline
        .iter()
        .filter(|row| row["user"].is_i64())
        .map(|row| row["id"].as_str().unwrap().to_owned())
        .collect();
    assert_eq!(offline, bodies);
    let stale: BTreeSet<_> = texts(
        "select chat from log where kind='transition' and json_extract(facts,'$.evidence')='List entry changed' and sync!=?",
        run,
    )
    .into_iter()
    .collect();
    let mut unchanged = 0;
    for id in texts(
        "select id from chat where project_id=(select chat.project_id from log
        join chat on chat.id=log.chat where log.kind='request' and log.sync=? limit 1)",
        &next,
    ) {
        if read.contains(&id) && !stale.contains(&id) {
            assert!(!requested.contains(&id), "unchanged body read again");
            assert!(texts("select read_at from chat where id=?", &id)[0] < resumed_at);
            unchanged += 1;
        }
    }
    assert!(unchanged > 0);
    for (id, status) in &refused {
        assert!(
            *status == 413 || stale.contains(id) || !requested.contains(id),
            "refused body read again"
        );
    }
    let started = attempts[0]["startedAt"].as_i64().unwrap() as f64 / 1000.0;
    let pending: Vec<_> = stored.difference(&read).collect();
    assert!(!pending.is_empty());
    for id in &pending {
        let created: f64 = db
            .query_row("select create_time from chat where id=?", [id], |r| {
                r.get(0)
            })
            .unwrap();
        assert!(created < started);
    }
    drop(service);
    assert_eq!(count(), recorded);
    assert!(
        !fs::read_to_string(profile.join("audit"))
            .unwrap()
            .contains("AF_INET")
    );
    eprintln!(
        "Incremental run {next} read {} pending bodies and kept {unchanged} unchanged bodies",
        pending.len()
    );
}

fn ended(party: &Party, answer: (bool, Value)) -> Value {
    assert!(answer.0, "{}", answer.1);
    party.ended(answer.1["operation"].as_str().unwrap())
}

fn opening(trial: &Trial, party: &mut Party) -> (Value, Value) {
    let new = trial.step("new", || {
        let sends = party.sends();
        let text = "Write an essay of 3000 words about the history of the printing press.";
        let operation = closed_terminal(party.command(&["new", text, "instant"]), || {
            party
                .begun(sends)
                .is_some_and(|receipt| receipt["state"] != "prepared")
        });
        let position = |receipt: &Value| receipt["position"].as_u64().unwrap();
        party.observed(&operation, |receipt| {
            receipt["state"] == "streaming" && position(receipt) >= 20
        });
        party.tunnel.cut();
        let lost = party.observed(&operation, |receipt| receipt["interruption"].is_object());
        party.tunnel.restore();
        let advanced = party.observed(&operation, |receipt| position(receipt) > position(&lost));
        party.restart();
        let restarted = party.observed(&operation, |receipt| {
            position(receipt) > position(&advanced)
        });
        json!({"lost":lost,"advanced":advanced,"restarted":restarted,
            "ended":party.ended(&operation)})
    });
    let (lost, advanced, restarted) = (&new["lost"], &new["advanced"], &new["restarted"]);
    for running in [lost, advanced, restarted] {
        assert_eq!(
            running["active"], true,
            "the turn ended too early: {running}"
        );
    }
    let resumes = |receipt: &Value| receipt["requests"]["counts"]["resume"].as_u64().unwrap();
    assert!(lost["interruption"]["detail"].is_string(), "{lost}");
    assert!(resumes(advanced) > 0);
    assert!(resumes(restarted) > resumes(advanced));
    assert!(resumes(&new["ended"]) <= 12);

    let chat = new["ended"]["chat"].as_str().unwrap();
    let say = trial.step("say", || {
        let text = "Search the web for the current stable release of the Rust compiler. \
            Give the version and one source.";
        ended(party, party.unhurried(&["say", chat, text, "instant"]))
    });
    assert_eq!(say["parent"], new["ended"]["outcome"]["finalMessage"]);
    assert!(
        !say["outcome"]["tools"].as_array().unwrap().is_empty(),
        "{say}"
    );
    for receipt in [&new["ended"], &say] {
        delivered(receipt);
    }
    (new["ended"].clone(), say)
}

fn delivered(receipt: &Value) {
    assert_eq!(receipt["state"], "terminalConfirmed", "{receipt}");
    assert_eq!(receipt["requests"]["counts"]["send"], 1, "{receipt}");
}

fn matched(receipt: &Value, body: &Value) {
    delivered(receipt);
    let (nodes, outcome) = (&body["mapping"], &receipt["outcome"]);
    let answer = outcome["finalMessage"].as_str().unwrap();
    let mut path = vec![answer];
    while let Some(parent) = nodes[*path.last().unwrap()]["parent"].as_str() {
        path.push(parent);
    }
    let parent = receipt["parent"].as_str();
    if receipt["mode"] == "next" {
        let sent = receipt["message"].as_str().unwrap();
        assert!(path.contains(&sent), "{path:?} without {sent}");
        assert_eq!(nodes[sent]["message"]["author"]["role"], "user");
        if let Some(parent) = parent {
            assert_eq!(nodes[sent]["parent"], parent);
        }
    } else {
        assert!(path.contains(&parent.unwrap()));
        assert_ne!(receipt["message"], answer);
    }
    let message = &nodes[answer]["message"];
    let parts: Vec<&str> = message["content"]["parts"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(Value::as_str)
        .collect();
    assert_eq!(outcome["canonical"], parts.join("\n"));
    assert_eq!(outcome["model"], message["metadata"]["model_slug"]);
}

#[test]
#[ignore]
fn live_chat_recovery_opening() {
    let trial = Trial::open();
    let mut party = trial.party("a");
    opening(&trial, &mut party);
    eprintln!("Requests {}", trial.totals());
}

#[test]
#[ignore]
fn live_chat_recovery_ordinary() {
    let trial = Trial::open();
    let mut party = trial.party("a");
    let (new, say) = opening(&trial, &mut party);
    let party = party;
    let chat = new["chat"].as_str().unwrap();
    let marker = new["operation"]
        .as_str()
        .unwrap()
        .split('-')
        .next()
        .unwrap();
    let title = format!("Recovery check {marker}");
    let away = format!("External check {marker}");
    let interval = || std::thread::sleep(Duration::from_secs(30));

    let interrupt = trial.step("interrupt", || {
        assert!(party.run(&["rename", chat, &title]).0);
        let text = "Write an essay of 3000 words about the history of paper. \
            Write it in the answer. Do not use a tool.";
        let (sent, long) = party.unhurried(&["say", chat, text, "instant"]);
        let operation = long["operation"].as_str().unwrap();
        party.observed(operation, |receipt| receipt["state"] == "streaming");
        let refused = party.run(&["say", chat, "Stop.", "instant"]);
        let who = party.run(&["who", chat]).1;
        let state = party.run(&["state", chat]).1;
        let ended_long = party.ended(operation);
        let listed = party.listed(&title);
        let next = "Which city did Gutenberg work in? Answer with one sentence.";
        let stopped = party.unhurried(&["interrupt", chat, next, "instant"]);
        json!({"sent":sent,"refused":refused,"who":who,"state":state,"listed":listed,
            "stopped":stopped.1,"long":ended_long,"next":ended(&party, stopped.clone())})
    });
    let external = trial.step("external", || {
        interval();
        let other = trial.party("b");
        let sent = other.send(json!({"kind":"next","conversationId":null,"parentId":null,
            "text":"What is a lattice? Answer with one sentence.","power":"instant"}));
        let id = sent["chat"].as_str().unwrap();
        assert!(other.run(&["rename", id, &away]).0);
        let listed = party.listed(&away);
        let state = party.run(&["state", id]).1;
        json!({"sent":sent,"listed":listed,"state":state})
    });
    let outside = external["sent"]["chat"].as_str().unwrap();
    let stop = trial.step("stop", || {
        interval();
        let text = "Write an essay of 3000 words about the history of bookbinding. \
            Write it in the answer. Do not use a tool.";
        let (sent, revived) = party.unhurried(&["revive", outside, text, "instant"]);
        let operation = revived["operation"].as_str().unwrap();
        party.observed(operation, |receipt| {
            receipt["position"].as_u64().unwrap() >= 20
        });
        let sends = party.sends();
        let next = "Name one example. Answer with one sentence.";
        party.tunnel.cut();
        let unconfirmed = party.run(&["interrupt", outside, next, "instant"]);
        let held = party.sends() - sends;
        party.tunnel.restore();
        let stopped = party.unhurried(&["interrupt", outside, next, "instant"]);
        json!({"sent":sent,"revived":revived,"unconfirmed":unconfirmed,"held":held,
            "stopped":stopped.1,"long":party.ended(operation),
            "next":ended(&party, stopped.clone())})
    });
    let edit = trial.step("edit", || {
        let word = uuid::Uuid::new_v4().simple().to_string();
        let file = trial.attach("word.txt", &format!("The word is {word}.\n"));
        let sends = party.sends();
        let body = json!({"kind":"next","conversationId":chat,"parentId":say["parent"],
            "text":"Give only the word that the attached file states.","power":"instant",
            "attachments":[file]});
        std::thread::scope(|scope| {
            let send = scope.spawn(|| party.send(body));
            within(120, || {
                party
                    .begun(sends)
                    .filter(|receipt| receipt["state"] == "prepared")
            });
            party.tunnel.lose_answers_after(2500);
            let left = within(200, || {
                party
                    .begun(sends)
                    .filter(|receipt| receipt["state"] != "prepared")
            });
            assert_eq!(left["state"], "dispatching", "{left}");
            let preparing = party.preparing();
            let before = party.tunnel.lost();
            within(60, || (party.tunnel.lost() > before).then_some(()));
            std::thread::sleep(Duration::from_secs(5));
            party.tunnel.cut();
            party.tunnel.restore();
            json!({"word":word,"preparing":preparing,"sent":send.join().unwrap()})
        })
    });
    let branch = trial.step("branch", || {
        let message = &say["outcome"]["finalMessage"];
        party.send(
            json!({"kind":"next","conversationId":null,"parentId":message,
            "branchFrom":{"conversation":chat,"message":message},
            "text":"Who maintains it? Answer with one sentence.","power":"instant"}),
        )
    });
    let retry = trial.step("retry", || {
        party.send(
            json!({"kind":"retry","conversationId":chat,"power":"instant",
            "parentId":interrupt["long"]["message"]}),
        )
    });
    let again = trial.step("regenerate", || {
        party.send(
            json!({"kind":"regenerate","conversationId":chat,"power":"instant",
            "parentId":say["message"],"replaces":say["outcome"]["finalMessage"]}),
        )
    });
    let split = branch["chat"].as_str().unwrap();
    let made = trial.step("receipts", || {
        (0..party.sends())
            .filter_map(|index| party.begun(index))
            .filter(|receipt| receipt["state"] != "notSent")
            .map(|receipt| party.ended(receipt["operation"].as_str().unwrap()))
            .collect()
    });
    let read = trial.step("read", || {
        let read = trial.read(&[chat, outside, split]);
        for answer in read.as_array().unwrap() {
            assert_eq!(answer["status"], 200, "{answer}");
        }
        read
    });
    let cached = trial.step("cached", || {
        let chats = party.chats();
        json!([chat, outside].map(|id| chats.get(&format!("chat?id={id}"))))
    });
    let gone = trial.step("unavailable", || {
        assert!(party.run(&["delete", split]).0);
        let sends = party.sends();
        let answer = party.unhurried(&["interrupt", split, "Is it free?", "instant"]);
        json!({"answer":answer,"held":party.sends() - sends})
    });
    trial.step("delete", || {
        assert!(party.run(&["delete", chat, outside]).0);
        json!({"deleted":[chat, outside, split]})
    });
    eprintln!("Requests {}. No disposable chat remains.", trial.totals());

    assert_eq!(interrupt["sent"], true);
    assert_eq!(interrupt["refused"][0], false);
    assert_eq!(interrupt["refused"][1]["sent"], false);
    assert_eq!(interrupt["who"]["owner"], Value::Null);
    assert_eq!(interrupt["state"]["chatgpt"]["state"], "running");
    assert_eq!(interrupt["state"]["observation"]["active"], true);
    assert_eq!(interrupt["state"]["answer"]["available"], false);
    let listed = &interrupt["listed"][0];
    assert_eq!(
        (&listed["id"], &listed["state"]),
        (&json!(chat), &json!("idle"))
    );
    assert!(
        listed["last_at"].is_number() && listed["model"].is_string(),
        "{listed}"
    );
    assert!(
        listed["user"].is_u64() && listed["tokens"].is_u64(),
        "{listed}"
    );
    assert_eq!(interrupt["stopped"]["stop"]["state"], "alreadyEnded");
    assert_eq!(interrupt["long"]["outcome"]["interrupted"], false);

    assert_eq!(stop["sent"], true);
    assert_eq!(stop["revived"]["recovery"], Value::Null);
    assert_eq!(stop["unconfirmed"][0], false);
    assert_eq!(stop["unconfirmed"][1]["stop"]["state"], "unconfirmed");
    assert_eq!(stop["held"], 0);
    assert_eq!(stop["stopped"]["stop"]["state"], "stopped");
    assert_eq!(stop["long"]["outcome"]["interrupted"], true);

    assert_eq!(edit["preparing"], false);
    assert_eq!(edit["sent"]["acceptedAt"], Value::Null);
    assert_eq!(edit["sent"]["interruption"]["kind"], "connection");

    let listed = &external["listed"][0];
    assert_eq!(listed["id"], outside);
    assert_eq!(external["state"]["observation"], Value::Null);
    assert_eq!(external["state"]["chatgpt"]["source"], "history");
    assert_eq!(external["state"]["chatgpt"]["state"], "finished");
    let word = edit["word"].as_str().unwrap();
    let answer = edit["sent"]["outcome"]["canonical"].as_str().unwrap();
    assert!(answer.contains(word), "{answer}");
    assert_eq!(gone["answer"][1]["stop"]["state"], "unavailable");
    assert_eq!(
        gone["answer"][1]["stop"]["reason"],
        "ChatGPT returned HTTP 404 Not Found"
    );
    assert_eq!(
        (&gone["answer"][0], &gone["held"]),
        (&json!(false), &json!(0))
    );

    let made = made.as_array().unwrap();
    for sent in [
        &new,
        &say,
        &interrupt["long"],
        &interrupt["next"],
        &stop["long"],
        &stop["next"],
        &edit["sent"],
        &branch,
        &retry,
        &again,
    ] {
        assert!(
            made.iter()
                .any(|receipt| receipt["operation"] == sent["operation"])
        );
    }
    for (index, id) in [chat, outside, split].into_iter().enumerate() {
        let body = &read[index]["body"];
        let nodes = body["mapping"].as_object().unwrap();
        let sent: Vec<&Value> = made
            .iter()
            .chain([&external["sent"]])
            .filter(|receipt| receipt["chat"] == id)
            .collect();
        for receipt in &sent {
            if receipt["outcome"]["interrupted"] == true {
                delivered(receipt);
                let answer = receipt["outcome"]["finalMessage"].as_str().unwrap();
                let end = &nodes[answer]["message"]["metadata"]["finish_details"];
                assert_eq!(end["type"], "interrupted");
            } else {
                matched(receipt, body);
            }
        }
        if id == split {
            continue;
        }
        let users: std::collections::BTreeSet<&str> = nodes
            .iter()
            .filter(|(_, node)| {
                let message = &node["message"];
                message["author"]["role"] == "user"
                    && message["metadata"]["is_visually_hidden_from_conversation"] != true
            })
            .map(|(id, _)| id.as_str())
            .collect();
        let expected = sent
            .iter()
            .filter(|receipt| receipt["mode"] == "next")
            .map(|receipt| receipt["message"].as_str().unwrap())
            .collect();
        assert_eq!(users, expected);
    }
    let last = [&again, &stop["next"]];
    for (index, receipt) in last.into_iter().enumerate() {
        let answer = &receipt["outcome"]["finalMessage"];
        let standing = cos_service::evidence::turn(&read[index]["body"]).unwrap();
        assert_eq!(standing.message, *answer);
        assert_eq!(cached[index]["currentId"], *answer);
        assert!(
            cached[index]["messages"]
                .as_array()
                .unwrap()
                .iter()
                .any(|message| message["id"] == *answer
                    && message["text"] == receipt["outcome"]["text"])
        );
    }
}

fn powered(power: &str, model: &str) {
    let trial = Trial::open();
    let party = trial.party("a");
    let sent = trial.step(power, || {
        party.send(
            json!({"kind":"next","conversationId":null,"parentId":null,"power":power,
            "text":"Is 1729 a sum of two cubes in two ways? Answer with one sentence."}),
        )
    });
    let chat = sent["chat"].as_str().unwrap();
    let read = trial.step(&format!("{power} read"), || trial.read(&[chat]));
    trial.step(&format!("{power} delete"), || {
        assert!(party.run(&["delete", chat]).0);
        json!({"deleted":chat})
    });
    eprintln!("Requests {}. No disposable chat remains.", trial.totals());
    assert_eq!(sent["model"], model);
    matched(&sent, &read[0]["body"]);
}

#[test]
#[ignore]
fn live_chat_recovery_medium() {
    powered("medium", "gpt-6-2-thinking");
}

#[test]
#[ignore]
fn live_chat_recovery_pro() {
    powered("pro", "gpt-6-pro");
}

fn midnight(days: u64) -> chrono::DateTime<chrono::Local> {
    let day = chrono::Local::now().date_naive() + chrono::Days::new(days);
    day.and_time(chrono::NaiveTime::MIN)
        .and_local_timezone(chrono::Local)
        .earliest()
        .unwrap()
}

#[test]
fn scheduled_tasks() {
    use chrono::{Datelike, Weekday};
    let dir = offline_profile();
    let profile = dir.path();
    let table = profile.join("table");
    fs::write(&table, "5 4 * * * kept\n").unwrap();
    let program = profile.join("crontab");
    fs::write(
        &program,
        format!(
            "#!/bin/sh\nif [ \"$1\" = -l ]; then cat {0}; else cat > {0}.new; mv {0}.new {0}; fi\n",
            table.display()
        ),
    )
    .unwrap();
    fs::set_permissions(
        &program,
        std::os::unix::fs::PermissionsExt::from_mode(0o700),
    )
    .unwrap();
    let service = common::Service::spawn(profile, &mut common::launch(profile));
    let set = |data: Value| service.reply("/recurring-tasks/set", data);
    let listed = || service.get("/recurring-tasks")["tasks"].clone();
    let signals = || {
        fs::read_to_string(&table)
            .unwrap()
            .lines()
            .filter(|line| line.contains("recurring-tasks-tick.sh"))
            .count()
    };

    let daily = json!({"title":"Digest","prompt":"Write the digest.","schedule":"0 0 13 * 5",
        "workspace":profile.join("workspace"),"power":"High"});
    let (status, made) = set(daily.clone());
    assert_eq!(status, 200, "{made}");
    assert_eq!(made["timer"]["installed"], true, "{made}");
    assert_eq!(signals(), 1);
    let first = made["task"].clone();
    let id = first["id"].as_str().unwrap().to_owned();
    assert_eq!(first["target"], "new_chat");
    let due = (1..8)
        .map(midnight)
        .find(|day| day.day() == 13 || day.weekday() == Weekday::Fri)
        .unwrap();
    assert_eq!(listed()[0]["nextAt"], due.timestamp_millis());

    let instant = midnight(2).timestamp_millis() + 1;
    let (_, once) = set(json!({"id":id,"onceAt":instant}));
    assert_eq!(once["task"]["schedule"], Value::Null);
    assert_eq!(once["task"]["prompt"], first["prompt"]);
    assert_ne!(once["task"]["revision"], first["revision"]);
    assert_eq!(listed()[0]["nextAt"], instant - 1 + 60_000);

    let chat = uuid::Uuid::new_v4().to_string();
    let changed = |field: &str, value: Value| {
        let mut task = daily.clone();
        task[field] = value;
        task
    };
    for (data, status, code) in [
        (changed("schedule", json!("0 0 0 13 * 5")), 409, "SCHEDULE_INVALID"),
        (changed("schedule", json!("61 0 * * *")), 409, "SCHEDULE_INVALID"),
        (changed("schedule", json!("0 0 30 2 *")), 409, "SCHEDULE_INVALID"),
        (changed("conversation", json!(chat)), 409, "TASK_INVALID"),
        (changed("target", json!("same_chat")), 409, "TASK_INVALID"),
        (changed("model", json!("gpt-6-pro")), 409, "TASK_INVALID"),
        (changed("onceAt", json!(instant)), 409, "TASK_INVALID"),
        (changed("id", json!("rt_AAAAAAAAAAAA")), 404, "TASK_NOT_FOUND"),
        (changed("workspace", json!("/etc")), 400, "WORKSPACE_REFUSED"),
        (changed("later", json!(true)), 400, "BODY_INVALID"),
    ] {
        let (found, answer) = set(data.clone());
        assert_eq!((found, &answer["code"]), (status, &json!(code)), "{data} {answer}");
    }
    assert_eq!(listed().as_array().unwrap().len(), 1);

    let act = |action: &str| {
        service.reply(&format!("/recurring-tasks/{action}"), json!({"id":id}))
    };
    assert_eq!(act("disable"), (200, json!({"changed":true})));
    assert_eq!(listed()[0]["nextAt"], Value::Null);
    assert_eq!(fs::read_to_string(&table).unwrap(), "5 4 * * * kept\n");
    assert_eq!(act("enable"), (200, json!({"changed":true})));
    assert_eq!(signals(), 1);

    drop(service);
    let service = common::Service::spawn(profile, &mut common::launch(profile));
    let kept = service.get("/recurring-tasks");
    assert_eq!(kept["tasks"][0]["task"]["id"], json!(id));
    assert_eq!(kept["timer"]["installed"], true);
    assert_eq!(
        service.reply("/recurring-tasks/delete", json!({"id":id})),
        (200, json!({"changed":true}))
    );
    assert_eq!(service.get("/recurring-tasks")["tasks"], json!([]));
    assert_eq!(fs::read_to_string(&table).unwrap(), "5 4 * * * kept\n");
}

#[test]
fn scheduled_runs() {
    let dir = offline_profile();
    let profile = dir.path();
    sign_in(profile, "alpha");
    let upstream = Upstream::start(profile);
    let recorded = Recorded::read();
    let mut service = upstream.service(profile);
    let _core = unpaced(profile);
    let sends = || upstream.requests("f/conversation");
    let chat = uuid::Uuid::new_v4().to_string();
    let answers = |parent: &str, reply: &str, interrupted: bool, gate: &str| {
        let (events, stored) = recorded.turn(&chat, parent, reply, interrupted);
        let mut gated = vec![json!({"wait":gate})];
        gated.extend(events);
        (json!({"events":gated}), stored)
    };
    let turn = |parent: &str, reply: &str| recorded.turn(&chat, parent, reply, false).1;
    upstream.answer(&chat, turn("client-created-root", "reply-0"));
    let (first, cut) = answers("reply-0", "reply-1", true, "never");
    let (second, whole) = answers("reply-1", "reply-2", false, "recovered");
    upstream.answer("f-conversation.1", first);
    upstream.answer("f-conversation.2", second);

    let (status, made) = service.reply(
        "/recurring-tasks/set",
        json!({"title":"Digest","prompt":"Write the digest.","schedule":"0 0 * * *",
            "target":"same_chat","conversation":chat,"power":"High"}),
    );
    assert_eq!(status, 200, "{made}");
    let id = made["task"]["id"].as_str().unwrap().to_owned();
    let tick = |service: &Service, days: u64| {
        service.post(
            "/recurring-tasks/tick",
            json!({"scheduledAt":midnight(days).timestamp_millis()}),
        )["runs"]
            .clone()
    };
    let made: Vec<Value> = std::thread::scope(|scope| {
        let ticks = [(); 2].map(|()| scope.spawn(|| tick(&service, 1)));
        ticks
            .into_iter()
            .flat_map(|tick| tick.join().unwrap().as_array().unwrap().clone())
            .collect()
    });
    assert_eq!(made.len(), 1, "{made:?}");
    let run = made[0]["run"].as_str().unwrap().to_owned();
    let shown = |service: &Service| service.get(&format!("/recurring-tasks/run?id={run}"));
    until(|| (sends().len() == 1).then_some(()));
    let body = &sends()[0]["body"];
    assert_eq!(body["parent_message_id"], "reply-0");
    assert_eq!(
        body["messages"][0]["content"]["parts"],
        json!(["Write the digest."])
    );
    assert_eq!(tick(&service, 2)[0]["status"], "skipped");

    upstream.answer(&chat, cut);
    service.post(
        "/recurring-tasks/set",
        json!({"id":id,"prompt":"Write another digest.","enabled":false}),
    );
    drop(service);
    service = upstream.service(profile);
    until(|| (sends().len() == 2).then_some(()));
    let recovery = &sends()[1]["body"];
    assert_eq!(recovery["conversation_id"], chat);
    assert_eq!(recovery["parent_message_id"], "reply-1");
    let text = recovery["messages"][0]["content"]["parts"][0]
        .as_str()
        .unwrap();
    assert!(!text.contains("digest"), "{text}");
    upstream.answer(&chat, whole);
    upstream.answer("recovered", json!({}));
    let ended = until(|| {
        let shown = shown(&service);
        (shown["run"]["status"] == "finished").then_some(shown)
    });
    assert_eq!(ended["run"]["turnResult"], "completed");
    let cited = r#"<Cite refs={["turn271283search13"]}/>"#;
    let saved = recorded.text.replace(cited, "(Source not stored)");
    let excerpt: String = saved.chars().take(500).collect();
    assert_eq!(ended["run"]["finalAnswerExcerpt"], excerpt);
    let native = ended["run"]["turnMessageIds"].as_array().unwrap();
    assert_eq!(native.first(), Some(&recovery["messages"][0]["id"]));
    assert_eq!(native.last(), Some(&json!("reply-2")));
    assert!(
        ended["evidence"]
            .as_array()
            .unwrap()
            .iter()
            .any(|entry| entry["source"] == "answer" && entry["text"] == saved)
    );
    assert_eq!(ended["run"]["operations"].as_array().unwrap().len(), 2);
    assert!(recovery["thinking_effort"].is_string(), "{recovery}");
    assert_eq!(ended["run"]["effort"], recovery["thinking_effort"]);
    assert_eq!(ended["run"]["model"], recovery["model"]);
    let operation = ended["run"]["send"]["operation"].as_str().unwrap();
    let mut outcome = Chats::open(profile).outcome(operation);
    outcome.as_object_mut().unwrap().remove("sent");
    assert_eq!(ended["run"]["send"], outcome);

    let runs = service.get(&format!("/recurring-tasks/runs?task={id}"))["runs"].clone();
    let statuses: Vec<&str> = runs
        .as_array()
        .unwrap()
        .iter()
        .map(|run| run["status"].as_str().unwrap())
        .collect();
    assert_eq!(statuses, ["skipped", "finished"]);
    let listed = service.get("/recurring-tasks")["tasks"][0]["runs"].clone();
    assert_eq!(listed[0]["id"], runs[0]["id"]);
    assert_eq!(
        listed[0]["sentence"],
        "The turn of the last occurrence had not ended."
    );
    assert_eq!(listed[1]["next"], "none");
    assert_eq!(tick(&service, 3), json!([]));
    assert_eq!(sends().len(), 2);
}

#[test]
fn scheduled_read_limit() {
    let dir = offline_profile();
    let profile = dir.path();
    sign_in(profile, "alpha");
    let upstream = Upstream::start(profile);
    let service = upstream.service(profile);
    let _core = unpaced(profile);
    let begin = |answer: Value| {
        let chat = uuid::Uuid::new_v4().to_string();
        upstream.answer(&chat, answer);
        let made = service.post(
            "/recurring-tasks/set",
            json!({"title":"Digest","prompt":"Write the digest.","schedule":"0 0 1 1 *",
                "target":"same_chat","conversation":chat,"power":"Instant"}),
        );
        let started = service.post("/recurring-tasks/run", json!({"id":made["task"]["id"]}));
        let run = started["run"]["id"].as_str().unwrap().to_owned();
        (chat, shows(&service, &run, |run| run["status"] == "waiting"))
    };
    let (_, refused) = begin(json!({"status":429,"body":{}}));
    assert_eq!(refused["reason"], "history_rate_limited", "{refused}");
    let (chat, held) = begin(json!({}));
    assert_eq!(held["reason"], "history_rate_limited", "{held}");
    assert!(upstream.requests(&format!("conversation/{chat}")).is_empty());
    assert!(upstream.requests("f/conversation").is_empty());
}

#[test]
fn scheduled_exhausted() {
    let dir = offline_profile();
    let profile = dir.path();
    sign_in(profile, "alpha");
    let upstream = Upstream::start(profile);
    let service = upstream.service(profile);
    let core = unpaced(profile);
    let chat = uuid::Uuid::new_v4().to_string();
    let operations = [(); 2].map(|()| uuid::Uuid::new_v4().to_string());
    for (at, operation) in (0_i64..).zip(&operations) {
        core.execute(
            "insert into chat_failures values(?,'alpha',?,?,1,0)",
            rusqlite::params![operation, chat, at],
        )
        .unwrap();
    }
    let made = service.post(
        "/recurring-tasks/set",
        json!({"title":"Digest","prompt":"Write the digest.","schedule":"0 0 1 1 *",
            "target":"same_chat","conversation":chat,"power":"Instant"}),
    );
    let started = service.post("/recurring-tasks/run", json!({"id":made["task"]["id"]}));
    let run = started["run"]["id"].as_str().unwrap();
    let held = shows(&service, run, |run| run["status"] == "waiting");
    assert_eq!(held["reason"], "recovery_exhausted", "{held}");
    assert_eq!(
        held["reasonFacts"],
        json!({"exhausted":true,"failures":[
            {"operation":operations[0],"at":0},{"operation":operations[1],"at":1}]})
    );
    for path in ["f/conversation", &format!("conversation/{chat}")] {
        assert!(upstream.requests(path).is_empty(), "{path}");
    }
}

fn wrote(send: &Value) -> &str {
    send["body"]["messages"][0]["content"]["parts"][0]
        .as_str()
        .unwrap()
}

fn assigned(send: &Value) -> &str {
    let text = wrote(send);
    text.split("workstream=\"").nth(1).unwrap().split('"').next().unwrap()
}

fn shows(service: &Service, run: &str, holds: impl Fn(&Value) -> bool) -> Value {
    let deadline = std::time::Instant::now() + Duration::from_secs(30);
    loop {
        let shown = service.get(&format!("/recurring-tasks/run?id={run}"))["run"].clone();
        if holds(&shown) {
            return shown;
        }
        assert!(std::time::Instant::now() < deadline, "{shown}");
        std::thread::sleep(Duration::from_millis(20));
    }
}

#[test]
fn scheduled_temporary() {
    let dir = offline_profile();
    let profile = dir.path();
    sign_in(profile, "alpha");
    let upstream = Upstream::start(profile);
    let recorded = Recorded::read();
    let mut service = upstream.service(profile);
    let _core = unpaced(profile);
    let sends = || upstream.requests("f/conversation");
    let chats = [(); 2].map(|()| uuid::Uuid::new_v4().to_string());
    for (index, chat) in chats.iter().enumerate() {
        let (mut events, _) = recorded.turn(chat, "client-created-root", "reply", false);
        events.insert(events.len() / 2, json!({"wait":format!("gate-{index}")}));
        upstream.answer(
            &format!("f-conversation.{}", index + 1),
            json!({"chat":chat,"events":events}),
        );
        upstream.answer(
            &format!("{chat}-stream_status"),
            json!({"status":200,"body":{"status":"COMPLETE"}}),
        );
    }
    let start = |service: &Service, title: &str| {
        let made = service.post(
            "/recurring-tasks/set",
            json!({"title":title,"prompt":"Check the sources.","schedule":"0 0 1 1 *",
                "target":"new_chat","power":"Instant"}),
        );
        let started = service.post("/recurring-tasks/run", json!({"id":made["task"]["id"]}));
        started["run"]["id"].as_str().unwrap().to_owned()
    };
    let attach = |service: &Service, send: &Value| {
        common::call(
            &service.core,
            "workstream",
            json!({"action":"continue","workstream":assigned(send)}),
        )["workstream_id"]
            .clone()
    };

    let lost = start(&service, "Lost");
    shows(&service, &lost, |_| sends().len() == 1);
    let first = sends()[0].clone();
    assert_eq!(first["body"]["history_and_training_disabled"], true);
    assert!(wrote(&first).ends_with("Check the sources."));
    shows(&service, &lost, |run| {
        run["status"] == "sent" && run["conversation"] == chats[0].as_str()
    });
    drop(service);
    service = upstream.service(profile);
    let seen = shows(&service, &lost, |run| run["lastStreamStatus"]["status"] == "COMPLETE");
    assert_eq!(seen["status"], "sent");
    assert_eq!(seen["observationLost"], true);
    assert_eq!(seen["send"]["active"], false);

    let whole = start(&service, "Whole");
    until(|| (sends().len() == 2).then_some(()));
    attach(&service, &sends()[1]);
    let working = shows(&service, &whole, |run| run["status"] == "working");
    assert_eq!(working["callCount"], 1);
    upstream.answer("gate-1", json!({}));
    let ended = shows(&service, &whole, |run| run["status"] == "finished");
    assert_eq!(ended["turnResult"], "completed");
    let excerpt: String = recorded.text.chars().take(500).collect();
    assert_eq!(ended["finalAnswerExcerpt"], excerpt);

    let claim = attach(&service, &first);
    common::call(
        &service.core,
        "workstream",
        json!({"action":"done","workstream":assigned(&first),"workstream_id":claim}),
    );
    let ended = shows(&service, &lost, |run| run["status"] == "finished");
    assert_eq!(ended["turnResult"], "unknown_result");
    assert_eq!(ended["turnResultCode"], "temporary_result_unavailable");
    assert_eq!(ended["endedBy"], "done");
    let audit = service.get("/recurring-tasks/audit?hours=1");
    assert_eq!(audit["rows"].as_array().unwrap().len(), 2);
    for row in audit["rows"].as_array().unwrap() {
        assert_eq!(row["chatgpt"], "not_compared");
    }
    assert_eq!(sends().len(), 2);
}

#[test]
fn scheduled_controls() {
    let dir = offline_profile();
    let profile = dir.path();
    sign_in(profile, "alpha");
    let upstream = Upstream::start(profile);
    let recorded = Recorded::read();
    let service = upstream.service(profile);
    let _core = unpaced(profile);
    let sends = || upstream.requests("f/conversation");
    common::call(
        &service.core,
        "workstream",
        json!({"action":"start","workstream":"digest","path":"/home"}),
    );
    let row = service.get("/workstreams")["workstreams"][0].clone();
    let phase = |name: &str| {
        service.post(
            &format!("/workstreams/{name}"),
            json!({"executionReference":row["executionReference"],"generation":row["generation"]}),
        )
    };
    let begin = |title: &str| {
        let chat = uuid::Uuid::new_v4().to_string();
        let events = interrupted(
            &recorded.turn(&chat, "reply-0", "reply-1", false).0,
            &chat,
            "halted",
        );
        let (_, stored) = recorded.turn(&chat, "client-created-root", "reply-0", false);
        upstream.answer(&chat, stored);
        let made = service.post(
            "/recurring-tasks/set",
            json!({"title":title,"prompt":"Write the digest.","schedule":"0 0 1 1 *",
                "target":"same_chat","conversation":chat,"workstream":"digest","power":"Instant"}),
        );
        let id = made["task"]["id"].as_str().unwrap().to_owned();
        let started = service.post("/recurring-tasks/run", json!({"id":id}));
        let run = started["run"]["id"].as_str().unwrap().to_owned();
        (id, run, chat, events)
    };
    let ended = |run: &str, reason: &str| {
        let shown = shows(&service, run, |run| run["status"] == "not_sent");
        assert_eq!(shown["reason"], reason);
        assert_eq!(shown["send"], Value::Null);
    };

    phase("pause");
    let (_, held, chat, events) = begin("Held");
    let (changed, before, ..) = begin("Changed");
    let (_, halted, ..) = begin("Halted");
    for run in [&held, &before, &halted] {
        shows(&service, run, |run| run["reason"] == "execution_paused");
    }
    let asked = upstream.requests("models").len();
    service.post("/recurring-tasks/disable", json!({"id":changed}));
    ended(&before, "task_changed");
    let stopped = service.post("/recurring-tasks/stop", json!({"run":halted}));
    assert_eq!(stopped["outcome"]["state"], "stopped");
    ended(&halted, "execution_stopped");
    assert_eq!(sends().len(), 0);
    assert_eq!(upstream.requests("models").len(), asked);

    upstream.answer("f-conversation.1", json!({"events":events}));
    let paused = shows(&service, &held, |run| run["reason"] == "execution_paused");
    let clock = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap();
    assert!(
        i128::from(paused["retryAt"].as_i64().unwrap()) <= clock.as_millis() as i128,
        "{paused}"
    );
    phase("resume");
    shows(&service, &held, |run| run["status"] == "sent");
    upstream.answer("stop_conversation", json!({"status":200,"body":{}}));
    let answer = std::thread::scope(|scope| {
        let stop = scope.spawn(|| service.post("/recurring-tasks/stop", json!({"run":held})));
        until(|| (upstream.requests("stop_conversation").len() == 1).then_some(()));
        let asked = service.get(&format!("/recurring-tasks/run?id={held}"))["run"].clone();
        upstream.answer(
            &chat,
            recorded.turn(&chat, "reply-0", "reply-1", true).1,
        );
        upstream.answer("halted", json!({}));
        assert_eq!(asked["stop"], "requested");
        stop.join().unwrap()
    });
    assert_eq!(answer["outcome"]["state"], "stopped");
    let stopped = shows(&service, &held, |run| run["status"] == "finished");
    assert_eq!(stopped["endedBy"], "stop");
    assert_eq!(stopped["turnResult"], "stopped_early");
    assert_eq!(sends().len(), 1);
}

fn driven(service: &Service, id: &Value) -> Value {
    let tasks = service.get("/driven-tasks?drives=20")["tasks"].clone();
    let found = tasks.as_array().unwrap().iter().find(|row| row["task"]["id"] == *id);
    found.unwrap().clone()
}

fn becomes(service: &Service, id: &Value, state: &str) {
    until(|| (driven(service, id)["state"] == state).then_some(()));
}

fn phase(service: &Service, name: &str) {
    let row = service.get("/workstreams")["workstreams"][0].clone();
    service.post(
        &format!("/workstreams/{name}"),
        json!({"executionReference":row["executionReference"],"generation":row["generation"]}),
    );
}

#[test]
fn driven_steps() {
    let dir = offline_profile();
    let profile = dir.path();
    sign_in(profile, "alpha");
    let upstream = Upstream::start(profile);
    let recorded = Recorded::read();
    let mut service = upstream.service(profile);
    let _core = unpaced(profile);
    let sends = || upstream.requests("f/conversation");
    let chat = uuid::Uuid::new_v4().to_string();
    let answers = |index: usize, parent: &str, interrupted: bool| {
        let reply = format!("reply-{index}");
        let (events, stored) = recorded.turn(&chat, parent, &reply, interrupted);
        let cut = if interrupted { events.len() / 2 } else { 0 };
        let mut gated = events;
        gated.insert(cut, json!({"wait":format!("gate-{index}")}));
        upstream.answer(
            &format!("f-conversation.{index}"),
            json!({"chat":chat,"events":gated}),
        );
        stored
    };
    let cut = answers(1, "client-created-root", true);
    let recovered = answers(2, "reply-1", false);
    let stepped = answers(3, "reply-2", false);
    answers(4, "reply-3", false);
    common::call(
        &service.core,
        "workstream",
        json!({"action":"start","workstream":"proof","path":"/home"}),
    );

    let made = service.post(
        "/driven-tasks/set",
        json!({"title":"Proof","brief":"Prove the theorem.","workstream":"proof",
            "workspace":"/home","power":"Instant","stateCommand":"printf 'open lemmas: 3'",
            "continuation":"Prove the next lemma."}),
    );
    let id = made["task"]["id"].clone();
    until(|| (sends().len() == 1).then_some(()));
    let opening = sends()[0].clone();
    assert_ne!(opening["body"]["history_and_training_disabled"], true);
    let row = service.get("/workstreams")["workstreams"][0].clone();
    assert_eq!(assigned(&opening), row["executionReference"].as_str().unwrap());
    assert!(wrote(&opening).contains("Prove the theorem."));
    assert!(wrote(&opening).contains("open lemmas: 3"));
    becomes(&service, &id, "turn_running");

    upstream.answer(&chat, cut);
    drop(service);
    service = upstream.service(profile);
    until(|| (sends().len() == 2).then_some(()));
    let recovery = sends()[1].clone();
    assert_eq!(recovery["body"]["conversation_id"], chat);
    assert_eq!(recovery["body"]["parent_message_id"], "reply-1");
    assert!(!wrote(&recovery).contains("Prove"));
    let drives = |service: &Service| driven(service, &id)["drives"].as_array().unwrap().len();
    assert_eq!(drives(&service), 1);

    upstream.answer(&chat, recovered);
    upstream.answer("gate-2", json!({}));
    until(|| (sends().len() == 3).then_some(()));
    let next = sends()[2].clone();
    assert_eq!(next["body"]["parent_message_id"], "reply-2");
    assert_eq!(wrote(&next), "Prove the next lemma.");
    assert_eq!(drives(&service), 2);

    phase(&service, "pause");
    upstream.answer(&chat, stepped);
    upstream.answer("gate-3", json!({}));
    becomes(&service, &id, "turn_ended");
    service.post("/driven-tasks/set", json!({"id":id}));
    assert_eq!(drives(&service), 2);
    assert_eq!(sends().len(), 3);
    phase(&service, "resume");
    until(|| (sends().len() == 4).then_some(()));
    assert_eq!(sends()[3]["body"]["parent_message_id"], "reply-3");
    assert_eq!(drives(&service), 3);
}

#[test]
fn driven_ends() {
    let dir = offline_profile();
    let profile = dir.path();
    sign_in(profile, "alpha");
    let upstream = Upstream::start(profile);
    let recorded = Recorded::read();
    let service = upstream.service(profile);
    let _core = unpaced(profile);
    let sends = || upstream.requests("f/conversation");
    let chat = uuid::Uuid::new_v4().to_string();
    let turn = |parent: &str, reply: &str, cut: bool| recorded.turn(&chat, parent, reply, cut);
    upstream.answer(&chat, turn("client-created-root", "reply-0", false).1);
    let halted = interrupted(&turn("reply-0", "reply-1", false).0, &chat, "halted");
    upstream.answer("f-conversation.1", json!({"events":halted}));
    let (mut events, stored) = turn("reply-1", "reply-2", false);
    events.insert(0, json!({"wait":"done"}));
    upstream.answer("f-conversation.2", json!({"events":events}));
    upstream.answer("stop_conversation", json!({"status":200,"body":{}}));
    let claim = common::call(
        &service.core,
        "workstream",
        json!({"action":"start","workstream":"proof","path":"/home"}),
    )["workstream_id"]
        .clone();

    let made = service.post(
        "/driven-tasks/set",
        json!({"title":"Proof","brief":"Prove the theorem.","workstream":"proof",
            "conversation":chat,"power":"Instant"}),
    );
    let id = made["task"]["id"].clone();
    becomes(&service, &id, "turn_running");
    assert_eq!(wrote(&sends()[0]), "Prove the theorem.");
    std::thread::scope(|scope| {
        let stop = scope.spawn(|| service.post("/driven-tasks/stop", json!({"id":id})));
        until(|| (upstream.requests("stop_conversation").len() == 1).then_some(()));
        upstream.answer(&chat, turn("reply-0", "reply-1", true).1);
        upstream.answer("halted", json!({}));
        stop.join().unwrap()
    });
    becomes(&service, &id, "stopped");
    assert_eq!(sends().len(), 1);

    service.post("/driven-tasks/enable", json!({"id":id}));
    until(|| (sends().len() == 2).then_some(()));
    assert_eq!(wrote(&sends()[1]), "Continue the assigned work.");
    common::call(
        &service.core,
        "workstream",
        json!({"action":"done","workstream":"proof","workstream_id":claim}),
    );
    upstream.answer(&chat, stored);
    upstream.answer("done", json!({}));
    becomes(&service, &id, "finished");
    assert_eq!(sends().len(), 2);
}

fn bootstrap(reference: &str, brief: &str) -> String {
    format!(
        "Workspace: /home\n\nBefore using any other Core/Desktop connector tool, call the Core workstream tool with action=\"continue\" and workstream=\"{reference}\". Then use that returned workstream_id for all ordinary connector calls. Do not repeat completed effects.\n\n{brief}"
    )
}

fn held(service: &Service) -> (Value, String) {
    let claim = common::call(
        &service.core,
        "workstream",
        json!({"action":"start","workstream":"proof","path":"/home"}),
    )["workstream_id"]
        .clone();
    let row = service.get("/workstreams")["workstreams"][0].clone();
    (claim, row["executionReference"].as_str().unwrap().to_owned())
}

fn listing(claim: &Value) -> Value {
    json!({"workstream_id":claim,"paths":["/home"]})
}

#[test]
fn replaced_conversation() {
    let dir = offline_profile();
    let profile = dir.path();
    sign_in(profile, "alpha");
    let upstream = Upstream::start(profile);
    let recorded = Recorded::read();
    let service = upstream.service(profile);
    let _core = unpaced(profile);
    let sends = || upstream.requests("f/conversation");
    let [full, fresh] = [(); 2].map(|()| uuid::Uuid::new_v4().to_string());
    upstream.answer(&full, recorded.turn(&full, "client-created-root", "reply-0", false).1);
    upstream.answer(
        "f-conversation.1",
        json!({"status":413,"body":{"detail":{"code":"conversation_too_large"}}}),
    );
    let (mut events, stored) = recorded.turn(&fresh, "client-created-root", "reply-1", false);
    events.insert(events.len() / 2, json!({"wait":"read"}));
    upstream.answer("f-conversation.2", json!({"chat":fresh,"events":events}));
    let (mut events, _) = recorded.turn(&fresh, "reply-1", "reply-2", false);
    events.insert(events.len() / 2, json!({"wait":"never"}));
    upstream.answer("f-conversation.3", json!({"events":events}));
    let (old, reference) = held(&service);
    common::call(&service.core, "read", listing(&old));

    let made = service.post(
        "/driven-tasks/set",
        json!({"title":"Proof","brief":"Prove the theorem.","workstream":"proof","workspace":"/home",
            "conversation":full,"power":"Instant","continuation":"Prove the next lemma.",
            "stateCommand":"just state","stateFiles":["plan.md","tasks.md"]}),
    );
    let id = made["task"]["id"].clone();
    until(|| (sends().len() == 2).then_some(()));
    let [refused, second] = [0, 1].map(|index| sends()[index].clone());
    assert_eq!(refused["body"]["conversation_id"], full);
    assert!(second["body"]["conversation_id"].is_null(), "{second}");
    let brief = "Prove the theorem.\n\nRead the state of the work. Run this command in the workspace: just state\nRead these files in the workspace: plan.md, tasks.md";
    assert_eq!(wrote(&second), bootstrap(&reference, brief));
    assert_eq!(second["body"]["model"], refused["body"]["model"]);

    becomes(&service, &id, "turn_running");
    common::refused(&service.core, "read", listing(&old));
    let new = common::call(
        &service.core,
        "workstream",
        json!({"action":"continue","workstream":assigned(&second)}),
    )["workstream_id"]
        .clone();
    common::call(&service.core, "read", listing(&new));
    let shown = driven(&service, &id);
    assert_eq!(shown["task"]["conversation"], fresh);
    assert_eq!(shown["task"]["driven"]["conversations"], json!([full]));
    let drives = shown["drives"].as_array().unwrap();
    assert_eq!(drives.len(), 1);
    assert_eq!(drives[0]["drive"]["kind"], "carry_over");
    assert_eq!(drives[0]["handOver"]["from"], full);
    assert_eq!(drives[0]["handOver"]["to"], fresh);
    assert_eq!(drives[0]["handOver"]["code"], "conversation_too_large");
    assert_eq!(drives[0]["operations"].as_array().unwrap().len(), 2);

    upstream.answer(&fresh, stored);
    upstream.answer("read", json!({}));
    until(|| (sends().len() == 3).then_some(()));
    let next = sends()[2].clone();
    assert_eq!(next["body"]["conversation_id"], fresh);
    assert_eq!(next["body"]["parent_message_id"], "reply-1");
    assert_eq!(wrote(&next), "Prove the next lemma.");
    assert_eq!(service.get("/workstreams")["workstreams"].as_array().unwrap().len(), 1);
}

#[test]
fn replacement_refused() {
    let dir = offline_profile();
    let profile = dir.path();
    sign_in(profile, "alpha");
    let upstream = Upstream::start(profile);
    let service = upstream.service(profile);
    let _core = unpaced(profile);
    let sends = || upstream.requests("f/conversation");
    let full = uuid::Uuid::new_v4().to_string();
    upstream.answer(
        &full,
        json!({"status":413,"body":{"detail":{"code":"conversation_length_exceeds_limit"}}}),
    );
    upstream.answer(
        "f-conversation",
        json!({"status":413,"body":{"detail":{"code":"conversation_too_large"}}}),
    );
    let (old, reference) = held(&service);
    common::call(&service.core, "read", listing(&old));
    let made = service.post(
        "/recurring-tasks/set",
        json!({"title":"Digest","prompt":"Write the digest.","continuationPrompt":"Finish the digest.",
            "schedule":"0 0 * * *","target":"same_chat","conversation":full,"workstream":"proof",
            "workspace":"/home","power":"Instant"}),
    );
    let started = service.post("/recurring-tasks/run", json!({"id":made["task"]["id"]}));
    let run = started["run"]["id"].as_str().unwrap();
    let failed = shows(&service, run, |run| run["status"] == "unresolved");
    assert_eq!(failed["turnResult"], "too_long");
    assert_eq!(failed["handOver"]["from"], full);
    assert_eq!(failed["handOver"]["to"], Value::Null);
    assert_eq!(failed["handOver"]["code"], "conversation_length_exceeds_limit");
    assert_eq!(failed["sentAt"], Value::Null);
    assert_eq!(sends().len(), 1);
    assert!(sends()[0]["body"]["conversation_id"].is_null());
    assert_eq!(wrote(&sends()[0]), bootstrap(&reference, "Finish the digest."));

    common::refused(&service.core, "read", listing(&old));
    let rows = service.get("/workstreams")["workstreams"].clone();
    assert_eq!(rows.as_array().unwrap().len(), 1);
    assert_eq!(rows[0]["released"], true);
    let signal = json!({"scheduledAt":midnight(1).timestamp_millis()});
    let ticked = service.post("/recurring-tasks/tick", signal);
    assert_eq!(ticked["runs"][0]["status"], "skipped");
    let kept = service.get("/recurring-tasks")["tasks"][0]["task"].clone();
    assert_eq!(kept["conversation"], full);
    service.post("/recurring-tasks/stop", json!({"run":run}));
    let ended = shows(&service, run, |run| run["status"] == "finished");
    assert_eq!(ended["endedBy"], "stop");
    assert_eq!(sends().len(), 1);
}

#[test]
fn owner_replaces() {
    let dir = offline_profile();
    let profile = dir.path();
    sign_in(profile, "alpha");
    let upstream = Upstream::start(profile);
    let recorded = Recorded::read();
    let service = upstream.service(profile);
    let _core = unpaced(profile);
    let sends = || upstream.requests("f/conversation");
    let [stuck, fresh] = [(); 2].map(|()| uuid::Uuid::new_v4().to_string());
    upstream.answer(&stuck, recorded.turn(&stuck, "client-created-root", "reply-0", false).1);
    upstream.answer(
        "f-conversation.1",
        json!({"status":400,"body":{"detail":{"code":"unknown_refusal"}}}),
    );
    let (mut events, _) = recorded.turn(&fresh, "client-created-root", "reply-1", false);
    events.insert(events.len() / 2, json!({"wait":"never"}));
    upstream.answer("f-conversation.2", json!({"chat":fresh,"events":events}));
    let (_, reference) = held(&service);
    let row = service.get("/workstreams")["workstreams"][0].clone();
    let target = json!({"executionReference":reference,"generation":row["generation"]});
    assert_eq!(service.reply("/workstreams/replace", target.clone()).0, 409);

    let made = service.post(
        "/recurring-tasks/set",
        json!({"title":"Digest","prompt":"Write the digest.","schedule":"0 0 1 1 *",
            "target":"same_chat","conversation":stuck,"workstream":"proof","workspace":"/home",
            "power":"Instant"}),
    );
    let started = service.post("/recurring-tasks/run", json!({"id":made["task"]["id"]}));
    let run = started["run"]["id"].as_str().unwrap();
    shows(&service, run, |run| run["reason"] == "unknown_state");
    let (status, taken) = service.reply("/workstreams/replace", target.clone());
    assert_eq!(status, 202, "{taken}");
    assert_eq!(taken["run"], run);
    let moved = shows(&service, run, |run| run["conversation"] == fresh.as_str());
    assert_eq!(moved["handOver"]["from"], stuck);
    assert_eq!(moved["handOver"]["code"], Value::Null);
    assert_eq!(moved["turnResult"], Value::Null);
    assert_eq!(wrote(&sends()[1]), bootstrap(&reference, "Write the digest."));
    let kept = service.get("/recurring-tasks")["tasks"][0]["task"].clone();
    assert_eq!(kept["conversation"], fresh);
    assert_eq!(service.reply("/workstreams/replace", target).0, 409);
    assert_eq!(sends().len(), 2);
}
