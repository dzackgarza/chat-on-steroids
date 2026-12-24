#![cfg(target_os = "linux")]

pub mod common;
#[path = "common/upstream.rs"]
pub mod upstream;

use common::{call, offline_profile, pending, refused, start};
use reqwest::blocking::Client;
use serde_json::{Value, json};
use std::{
    fs,
    io::Read,
    path::Path,
    thread::sleep,
    time::{Duration, Instant},
};
use upstream::{Recorded, Upstream, sign_in, unpaced, until};
use uuid::Uuid;

fn check_privacy(dir: &Path, markers: &[&str]) {
    for entry in fs::read_dir(dir).unwrap() {
        let entry = entry.unwrap();
        let kind = entry.file_type().unwrap();
        let path = entry.path();
        if kind.is_dir() {
            check_privacy(&path, markers);
        } else if kind.is_file() {
            let bytes = fs::read(&path).unwrap();
            for marker in markers {
                assert!(
                    !bytes.windows(marker.len()).any(|w| w == marker.as_bytes()),
                    "temporary content persisted in {path:?}"
                );
            }
        }
    }
}

#[test]
fn chat_worker() {
    let echo = json!({"type":"input_message","conversation_id":"chat",
        "input_message":{"id":"outgoing","author":{"role":"user"},
            "content":{"content_type":"text"},"metadata":{"parent_id":"selected"}}});
    let mut stream = cos_service::evidence::Stream::new("outgoing", Some("chat"));
    stream.parent = Some("selected".into());
    stream.push(&echo.to_string()).unwrap();
    assert_eq!(stream.outcome()["accepted"], true);
    assert_eq!(stream.outcome()["terminal"], false);
    let mut stale = cos_service::evidence::Stream::new("outgoing", Some("chat"));
    stale.parent = Some("another".into());
    assert!(stale.push(&echo.to_string()).is_err());
    assert_eq!(stale.outcome()["accepted"], false);
    let dir = offline_profile();
    let profile = dir.path();
    let service = start(profile, "before");
    let url = &service.core;
    let root = profile.join("chat-on-steroids");
    fs::create_dir_all(&root).unwrap();
    let login = |account: &str| {
        fs::write(
            root.join("chatgpt-session.json"),
            json!({"accountId":account,"accessToken":"test-token",
                "cookies":{},"expires":"2020-01-01T00:00:00Z"})
            .to_string(),
        )
        .unwrap();
    };
    login("alpha");
    let claim = |name: &str| {
        call(
            url,
            "workstream",
            json!({"action":"start","workstream":name,"path":"/home"}),
        )["workstream_id"]
            .clone()
    };
    let owner = claim("worker");
    let row = &service.get("/workstreams")["workstreams"][0];
    let target =
        json!({"executionReference":row["executionReference"],"generation":row["generation"]});
    let peer = claim("peer");
    let id = Uuid::new_v4();
    let task = format!("Review the changes for {}", Uuid::new_v4());
    let label = format!("review-{}", Uuid::new_v4());
    let spawn = json!({"action":"spawn","workstream_id":owner,"operation_id":id,
        "workers":[{"label":label,"task":task}]});
    let status = json!({"action":"status","workstream_id":owner,"run_id":id});
    let release = json!({"action":"release","workstream_id":owner,"run_id":id});
    let instruction = format!("Check the evidence for {}", Uuid::new_v4());
    let follow = json!({"action":"continue","workstream_id":owner,"run_id":id,
        "operation_id":Uuid::new_v4(),"parent_message_id":Uuid::new_v4(),"instruction":instruction});

    fs::write(profile.join("workspace/AGENTS.md"), "Read the brief.").unwrap();
    refused(url, "agents", spawn.clone());
    for token in [&owner, &peer] {
        call(
            url,
            "read",
            json!({"workstream_id":token,"paths":["AGENTS.md"]}),
        );
    }
    service.post("/workstreams/pause", target.clone());
    refused(url, "agents", spawn.clone());
    service.post("/workstreams/resume", target.clone());
    refused(url, "agents", status.clone());
    let first = call(url, "agents", spawn.clone());
    assert_eq!(first["run_id"], json!(id));
    let message = first["message"].as_str().unwrap();
    let mut lost = pending(url, "agents", status.clone());
    lost.set_read_timeout(Some(Duration::from_secs(4))).unwrap();
    lost.read_exact(&mut [0]).unwrap();
    drop(lost);
    let deadline = Instant::now() + Duration::from_secs(3);
    let receipt = loop {
        let current = call(url, "agents", status.clone());
        if current["active"] == false {
            break current;
        }
        assert!(Instant::now() < deadline, "{current}");
        sleep(Duration::from_millis(10));
    };
    assert_eq!(receipt["run_id"], json!(id));
    assert_eq!(receipt["operation"], json!(id));
    assert_eq!(receipt["message"], message);
    assert_eq!(receipt["temporary"], true);
    assert_eq!(receipt["released"], false);
    assert_eq!(receipt["state"], "notSent");
    assert_eq!(receipt["requests"]["count"], 0);
    assert_eq!(receipt.get("result"), Some(&Value::Null));
    assert_eq!(call(url, "agents", spawn.clone())["message"], message);
    let mut conflict = spawn.clone();
    conflict["workers"][0]["task"] = json!("Review another change");
    refused(url, "agents", conflict);
    refused(url, "agents", follow.clone());
    for mut request in [
        spawn.clone(),
        status.clone(),
        release.clone(),
        follow.clone(),
        json!({"action":"stop","run_id":id}),
    ] {
        request["workstream_id"] = peer.clone();
        refused(url, "agents", request);
    }
    login("beta");
    refused(url, "agents", status.clone());
    refused(url, "agents", spawn.clone());
    login("alpha");

    let runtime = profile.join("cos-browser-chat");
    let key = fs::read_to_string(runtime.join("key")).unwrap();
    let client = Client::builder()
        .unix_socket(runtime.join("http.sock"))
        .no_proxy()
        .timeout(Duration::from_secs(4))
        .build()
        .unwrap();
    let private = |route: &str| {
        client
            .get(format!("http://127.0.0.1:8780/api/{route}"))
            .header("x-cos-chat", key.trim())
            .send()
            .unwrap()
    };
    assert_eq!(private(&format!("outcome?id={id}")).status(), 404);
    assert_eq!(
        private("sends").json::<Value>().unwrap()["items"],
        json!([])
    );

    let permissions = |disabled: Value| {
        let mut body = target.clone();
        body["disabled"] = disabled;
        service.post("/workstreams/permissions", body);
    };
    permissions(json!(["agents"]));
    refused(url, "agents", status.clone());
    refused(url, "agents", release.clone());
    permissions(json!([]));
    let enable = |enabled: bool| {
        let base = service.get("/state")["config"].clone();
        service.post(
            "/settings",
            json!({"base":base,"patch":{"multiAgent":{"enabled":enabled}}}),
        );
    };
    enable(false);
    refused(url, "agents", status.clone());
    enable(true);
    assert_eq!(call(url, "agents", status.clone())["released"], false);
    let markers = [task.as_str(), label.as_str(), instruction.as_str()];
    check_privacy(profile, &markers);
    drop(service);

    let restarted = start(profile, "after");
    let url = &restarted.core;
    let recovered = call(url, "agents", spawn.clone());
    assert_eq!(recovered["message"], message);
    assert_eq!(recovered["state"], "notSent");
    assert_eq!(recovered["active"], false);
    call(
        url,
        "workstream",
        json!({"action":"done","workstream":"worker","workstream_id":owner}),
    );
    for request in [&spawn, &status, &release, &follow] {
        refused(url, "agents", request.clone());
    }
    let successor = call(
        url,
        "workstream",
        json!({"action":"continue","workstream":"worker"}),
    );
    let token = &successor["workstream_id"];
    call(
        url,
        "read",
        json!({"workstream_id":token,"paths":["AGENTS.md"]}),
    );
    let succeed = |mut request: Value| {
        request["workstream_id"] = token.clone();
        request
    };
    let inherited = call(url, "agents", succeed(status.clone()));
    for field in ["run_id", "operation", "message", "state", "turns", "released"] {
        assert_eq!(inherited[field], recovered[field], "{field}");
    }
    assert_eq!(call(url, "agents", succeed(spawn))["message"], message);
    for mut request in [status.clone(), release.clone()] {
        request["workstream_id"] = peer.clone();
        refused(url, "agents", request);
    }
    refused(url, "agents", status.clone());
    assert_eq!(
        call(url, "agents", succeed(release))["released"],
        true
    );
    let released = call(url, "agents", succeed(status));
    assert_eq!(released["released"], true);
    assert_eq!(released["message"], message);
    refused(url, "agents", succeed(follow));
    drop(restarted);
    check_privacy(profile, &markers);
}

#[test]
fn worker_failures() {
    let dir = offline_profile();
    let profile = dir.path();
    sign_in(profile, "alpha");
    let upstream = Upstream::start(profile);
    let recorded = Recorded::read();
    let service = upstream.service(profile);
    let core = unpaced(profile);
    let url = &service.core;
    let claim = |action: &str, name: &str| {
        call(
            url,
            "workstream",
            json!({"action":action,"workstream":name,"path":"/home"}),
        )["workstream_id"]
            .clone()
    };
    let owner = claim("start", "worker");
    let row = &service.get("/workstreams")["workstreams"][0];
    let target =
        json!({"executionReference":row["executionReference"],"generation":row["generation"]});
    let peer = claim("start", "peer");
    let chat = Uuid::new_v4().to_string();
    let turn = |call: usize, chat: &str, parent: &str, reply: &str| {
        let (events, _) = recorded.turn(chat, parent, reply, false);
        upstream.answer(
            &format!("f-conversation.{call}"),
            json!({"chat":chat,"events":events}),
        );
    };
    let refuse = |call: usize| {
        core.execute(
            "update chat_requests set started=started-120000 where class='limit'",
            [],
        )
        .unwrap();
        upstream.answer(
            &format!("f-conversation.{call}"),
            json!({"status":400,"body":{"detail":{"code":"invalid_request"}}}),
        );
    };
    upstream.answer(
        "init",
        json!({"status":200,"body":{"blocked_features":[],"limits_progress":[]}}),
    );
    let run = Uuid::new_v4().to_string();
    let status = |token: &Value, operation: &str| {
        json!({"action":"status","workstream_id":token,"run_id":run,"operation_id":operation})
    };
    let follow = |operation: &str, parent: &Value| {
        json!({"action":"continue","workstream_id":owner,"run_id":run,"operation_id":operation,
            "parent_message_id":parent,"instruction":"Check the evidence"})
    };
    let ended = |operation: &str| {
        until(|| {
            let receipt = call(url, "agents", status(&owner, operation));
            (receipt["active"] == false).then_some(receipt)
        })
    };
    let counted = |operation: &str, count: usize| {
        until(|| {
            let receipt = call(url, "agents", status(&owner, operation));
            (receipt["recovery"]["failures"].as_array().unwrap().len() == count).then_some(receipt)
        })
    };

    turn(1, &chat, "client-created-root", "reply-1");
    call(
        url,
        "agents",
        json!({"action":"spawn","workstream_id":owner,"operation_id":run,
            "workers":[{"label":"Review","task":"Review the changes"}]}),
    );
    let first = ended(&run);
    assert_eq!(first["state"], "finished", "{first}");
    let parent = &first["outcome"]["finalMessage"];
    let operations = [(); 4].map(|()| Uuid::new_v4().to_string());

    refuse(2);
    call(url, "agents", follow(&operations[0], parent));
    assert_eq!(ended(&operations[0])["state"], "refused");
    let one = counted(&operations[0], 1);
    assert_eq!(one["recovery"]["exhausted"], false);
    call(url, "agents", follow(&operations[0], parent));
    assert_eq!(ended(&operations[0])["recovery"], one["recovery"]);

    service.post("/workstreams/pause", target.clone());
    refused(url, "agents", follow(&operations[1], parent));
    service.post("/workstreams/resume", target);
    refuse(3);
    call(url, "agents", follow(&operations[1], parent));
    assert_eq!(ended(&operations[1])["state"], "refused");
    let two = counted(&operations[1], 2);
    assert_eq!(two["recovery"]["exhausted"], true);
    let named = |index: usize| &two["recovery"]["failures"][index]["operation"];
    assert_eq!([named(0), named(1)], [&operations[0], &operations[1]]);
    assert_eq!(two["turns"], json!([run, operations[0], operations[1]]));
    assert_eq!(two["chat"], first["chat"]);
    assert_eq!(upstream.requests("f/conversation").len(), 3);

    refused(url, "agents", status(&peer, &operations[1]));
    let other = Uuid::new_v4().to_string();
    turn(4, &other, "client-created-root", "reply-1");
    let spawned = call(
        url,
        "agents",
        json!({"action":"spawn","workstream_id":peer,"operation_id":Uuid::new_v4(),
            "workers":[{"label":"Review","task":"Review the changes"}]}),
    );
    let own = until(|| {
        let receipt = call(
            url,
            "agents",
            json!({"action":"status","workstream_id":peer,"run_id":spawned["operation"]}),
        );
        (receipt["active"] == false).then_some(receipt)
    });
    assert_eq!(own["chat"], other);
    assert_eq!(own["recovery"], json!({"failures":[],"exhausted":false}));
    call(
        url,
        "workstream",
        json!({"action":"done","workstream":"worker","workstream_id":owner}),
    );
    let successor = call(
        url,
        "workstream",
        json!({"action":"continue","workstream":"worker"}),
    )["workstream_id"]
        .clone();
    refused(url, "agents", status(&owner, &operations[1]));
    assert_eq!(
        call(url, "agents", status(&successor, &operations[1]))["recovery"],
        two["recovery"]
    );

    turn(5, &chat, parent.as_str().unwrap(), "reply-2");
    let mut accepted = follow(&operations[2], parent);
    accepted["workstream_id"] = successor.clone();
    call(url, "agents", accepted);
    let renewed = until(|| {
        let receipt = call(url, "agents", status(&successor, &operations[2]));
        (receipt["active"] == false).then_some(receipt)
    });
    assert_eq!(renewed["state"], "finished", "{renewed}");
    assert_eq!(
        renewed["recovery"],
        json!({"failures":[],"exhausted":false})
    );
    let mut stale = follow(&operations[3], parent);
    stale["workstream_id"] = successor.clone();
    refused(url, "agents", stale);
    let release = json!({"action":"release","workstream_id":successor,"run_id":run});
    assert_eq!(call(url, "agents", release)["released"], true);
    let mut late = follow(&operations[3], &renewed["outcome"]["finalMessage"]);
    late["workstream_id"] = successor;
    refused(url, "agents", late);
    assert_eq!(upstream.requests("f/conversation").len(), 5);
}

#[test]
#[ignore]
fn live_agent_one_shot() {
    use std::{env, io::Write};
    let profile =
        env::var_os("COS_DATA_DIR").expect("Set COS_DATA_DIR to the configured service profile");
    let workspace = fs::canonicalize(
        env::var_os("COS_LIVE_WORKSPACE")
            .expect("Set COS_LIVE_WORKSPACE to the approved disposable directory"),
    )
    .unwrap();
    let connector = env::var("COS_LIVE_CONNECTOR")
        .expect("Set COS_LIVE_CONNECTOR to the refreshed ChatGPT app name");
    let url = fs::read_to_string(Path::new(&profile).join("mcp-url")).unwrap();
    let mut url = url::Url::parse(url.trim()).unwrap();
    if let Ok(origin) = env::var("COS_MCP_LOCAL_ORIGIN") {
        url = url::Url::parse(&origin).unwrap().join(url.path()).unwrap();
    }
    let url = url.as_str();
    let mut fixture = tempfile::NamedTempFile::new_in(&workspace).unwrap();
    let marker = Uuid::new_v4().to_string();
    writeln!(fixture, "{marker}").unwrap();
    let path = fixture.path().file_name().unwrap().to_str().unwrap();
    let name = format!("live-one-shot-{}", Uuid::new_v4());
    let owner = call(
        url,
        "workstream",
        json!({"action":"start","workstream":name,"path":workspace}),
    );
    let claim = &owner["workstream_id"];
    if workspace.join("AGENTS.md").exists() {
        call(
            url,
            "read",
            json!({"workstream_id":claim,"paths":["AGENTS.md"]}),
        );
    }
    let run = Uuid::new_v4().to_string();
    let task = format!(
        "Use {connector} to read {path} in your workspace. Give a short progress update before reading. Return only the exact text from the file."
    );
    let accepted = call(
        url,
        "agents",
        json!({"action":"spawn","workstream_id":claim,"operation_id":run,"temporary":true,
        "workers":[{"label":"Workspace reader","task":task}]}),
    );
    assert_eq!(accepted["run_id"], run);
    println!("Accepted invocation {run}");
    let deadline = Instant::now() + Duration::from_secs(600);
    let status = loop {
        let observed = call(
            url,
            "agents",
            json!({"action":"status","workstream_id":claim,"run_id":run}),
        );
        assert_eq!(observed["message"], accepted["message"]);
        if observed["active"] == false {
            break observed;
        }
        assert!(
            Instant::now() < deadline,
            "Inspect the existing invocation {run}"
        );
        sleep(Duration::from_secs(2));
    };
    let release = call(
        url,
        "agents",
        json!({"action":"release","workstream_id":claim,"run_id":run}),
    );
    assert_eq!(release["released"], true);
    assert!(release["result"].is_null());
    call(
        url,
        "workstream",
        json!({"action":"done","workstream":name,"workstream_id":claim}),
    );
    let outcome = &status["outcome"];
    assert_eq!(status["state"], "finished");
    assert_eq!(status["temporary"], true);
    assert_eq!(status["requests"]["counts"]["send"], 1);
    assert_eq!(status["requests"]["counts"]["detail"], 0);
    assert_eq!(outcome["streamComplete"], true);
    assert!(outcome["finalMessage"].is_string());
    assert!(outcome["progress"].as_str().is_some_and(|s| !s.is_empty()));
    assert!(outcome["tools"].as_array().unwrap().iter().any(|tool| {
        tool["name"]
            .as_str()
            .is_some_and(|name| name.ends_with("read"))
    }));
    assert_eq!(outcome["canonical"], marker);
    assert_eq!(status["result"], outcome["canonical"]);
}
