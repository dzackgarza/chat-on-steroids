#![cfg(target_os = "linux")]

use cos_service::{budget, evidence};
#[path = "chat_send/budget.rs"]
mod budget_cases;
pub mod common;
#[path = "chat_send/evidence.rs"]
mod evidence_cases;
#[path = "common/upstream.rs"]
pub mod upstream;

use common::{Service, launch, offline_profile, start};
use reqwest::blocking::Client;
use rusqlite::Connection;
use serde_json::{Value, json};
use std::{
    fs,
    thread::sleep,
    time::{Duration, Instant},
};
use tempfile::TempDir;
use upstream::{Chats, Recorded, Upstream, sign_in, unpaced, until};

fn requests(receipt: &Value, class: &str) -> Vec<Value> {
    receipt["requests"]["requests"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|row| row["class"] == class)
        .cloned()
        .collect()
}

#[test]
fn limit_calculation() {
    budget_cases::calculation();
    budget_cases::evidence();
    budget_cases::restart();
}

#[test]
fn send_block() {
    let dir = offline_profile();
    let profile = dir.path();
    sign_in(profile, "alpha");
    let upstream = Upstream::start(profile);
    let service = upstream.service(profile);
    unpaced(profile);
    let reset = chrono::DateTime::<chrono::Utc>::from(std::time::SystemTime::now())
        .timestamp_millis()
        / 1000
        * 1000
        + 5 * 3_600_000;
    let resets_after = chrono::DateTime::from_timestamp_millis(reset)
        .unwrap()
        .to_rfc3339();
    upstream.answer(
        "f-conversation",
        json!({"status":429,"body":{"detail":"Too many requests"}}),
    );
    upstream.answer(
        "init",
        json!({"status":200,"body":{"blocked_features":[{"name":"send","resets_after":resets_after}],
            "limits_progress":[]}}),
    );
    let chats = Chats::open(profile);
    let first = chats.send("What is a coend?");
    let refused = chats.ended(&first);
    assert_eq!(refused["state"], "refused");
    let sent = &requests(&refused, "send")[0];
    assert_eq!(
        json!([
            sent["status"],
            sent["scope"],
            sent["reason"],
            sent["source"]
        ]),
        json!([429, "send", "rate_limited", "calculated"])
    );
    let checked = until(|| {
        requests(&chats.outcome(&first), "limit")
            .into_iter()
            .find(|row| row["code"].is_string())
    });
    assert_eq!(
        json!([
            checked["code"],
            checked["resetAt"],
            checked["until"],
            checked["source"]
        ]),
        json!(["send_block", reset, reset + 30_000, "reset"])
    );
    let held = |chats: &Chats| {
        let receipt = chats.ended(&chats.send("Next"));
        assert_eq!(receipt["state"], "notSent");
        assert_eq!(
            receipt["outcome"]["hold"],
            json!({"until":reset + 30_000,"scope":"send","reason":"usage_limit",
                "source":"reset","pacing":false,"resetAt":reset})
        );
    };
    held(&chats);
    drop(service);
    let _restarted = upstream.service(profile);
    held(&Chats::open(profile));
    assert_eq!(upstream.requests("f/conversation").len(), 1);
    let checks = upstream.requests("conversation/init");
    assert_eq!(checks.len(), 1);
    assert_eq!(
        checks[0]["body"],
        json!({"gizmo_id":null,"requested_default_model":null,"conversation_id":null,
            "timezone_offset_min":0})
    );
    sign_in(profile, "beta");
    let chats = Chats::open(profile);
    upstream.answer(
        "f-conversation",
        json!({"status":413,"body":{"detail":{"code":"conversation_too_large"}}}),
    );
    let large = chats.ended(&chats.send("Other account"));
    assert_eq!(large["state"], "refused");
    assert_eq!(large["outcome"]["contextFull"], true);
    upstream.answer(
        "f-conversation",
        json!({"status":400,"body":{"detail":{"code":"unknown_refusal"}}}),
    );
    upstream.answer("init", json!({"status":500,"body":{}}));
    let other = chats.send("Other refusal");
    assert_eq!(chats.ended(&other)["outcome"]["code"], "unknown_refusal");
    let failed = until(|| requests(&chats.outcome(&other), "limit").pop());
    assert_eq!(failed["until"], Value::Null);
    assert_eq!(
        requests(
            &chats.outcome(large["operation"].as_str().unwrap()),
            "limit"
        ),
        Vec::<Value>::new()
    );
    let next = chats.send("Permitted");
    assert_eq!(chats.ended(&next)["outcome"]["code"], "unknown_refusal");
    assert_eq!(upstream.requests("conversation/init").len(), 2);
}

#[test]
fn saved_limits() {
    let now =
        chrono::DateTime::<chrono::Utc>::from(std::time::SystemTime::now()).timestamp_millis();
    for (hours, strikes) in [(3, 1), (8, 4)] {
        let dir = offline_profile();
        let profile = dir.path();
        sign_in(profile, "alpha");
        let upstream = Upstream::start(profile);
        drop(upstream.service(profile));
        let until = now + hours * 3_600_000;
        rusqlite::Connection::open(profile.join("state/core.sqlite"))
            .unwrap()
            .execute(
                "INSERT INTO chat_limits VALUES('alpha',?1,?2,?3,1,NULL,'usage_limit','calculated')",
                [until, strikes, now],
            )
            .unwrap();
        let _service = upstream.service(profile);
        let chats = Chats::open(profile);
        let receipt = chats.ended(&chats.send("First after the start"));
        assert_eq!(receipt["state"], "notSent");
        assert_eq!(receipt["outcome"]["hold"]["until"], until);
        assert_eq!(upstream.requests("f/conversation").len(), 0);
        assert_eq!(upstream.requests("conversation/init").len(), 0);
    }
}

#[test]
fn damaged_limit() {
    let dir = offline_profile();
    let profile = dir.path();
    sign_in(profile, "alpha");
    let upstream = Upstream::start(profile);
    drop(upstream.service(profile));
    let path = profile.join("state/core.sqlite");
    rusqlite::Connection::open(&path)
        .unwrap()
        .execute_batch(
            "INSERT INTO chat_limits VALUES('beta','later',1,0,1,NULL,'usage_limit','reset')",
        )
        .unwrap();
    let service = upstream.service(profile);
    let chats = Chats::open(profile);
    let receipt = chats.ended(&chats.send("What is a coend?"));
    assert_eq!(receipt["state"], "notSent");
    assert_eq!(receipt["interruption"]["kind"], "admission");
    let detail = receipt["interruption"]["detail"].as_str().unwrap();
    for part in [
        path.to_str().unwrap(),
        "record 1",
        "held_until",
        "Stop the service",
    ] {
        assert!(detail.contains(part), "{detail}");
    }
    assert_eq!(upstream.requests("f/conversation").len(), 0);
    assert_eq!(chats.get("sends")["items"].as_array().unwrap().len(), 1);
    assert!(common::rpc(&service.core, "tools/list", json!({}))["tools"].is_array());
    drop(service);

    let mode = |bits| {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&path, fs::Permissions::from_mode(bits)).unwrap();
    };
    mode(0o000);
    let status = launch(profile)
        .stderr(std::process::Stdio::null())
        .status()
        .unwrap();
    assert!(!status.success());
    mode(0o600);
}

fn clear() -> Value {
    json!({"status":200,"body":{"blocked_features":[],"limits_progress":[]}})
}

fn failures(receipt: &Value) -> Vec<&str> {
    receipt["recovery"]["failures"]
        .as_array()
        .unwrap()
        .iter()
        .map(|failure| {
            assert!(failure["at"].is_i64(), "{failure}");
            failure["operation"].as_str().unwrap()
        })
        .collect()
}

struct Trial {
    upstream: Upstream,
    core: Connection,
    chat: String,
    parent: String,
    dir: TempDir,
}

impl Trial {
    fn start() -> (Self, Service) {
        let dir = offline_profile();
        let profile = dir.path();
        sign_in(profile, "alpha");
        let upstream = Upstream::start(profile);
        let service = upstream.service(profile);
        let core = unpaced(profile);
        let [chat, parent] = std::array::from_fn(|_| uuid::Uuid::new_v4().to_string());
        let trial = Self {
            upstream,
            core,
            chat,
            parent,
            dir,
        };
        (trial, service)
    }

    fn chats(&self) -> Chats {
        Chats::open(self.dir.path())
    }

    fn submit(&self, operation: &str) {
        let chats = self.chats();
        chats.versions();
        let (status, receipt) = chats.post(
            "send",
            &json!({"operation":operation,"kind":"next","text":"What is a coend?","power":"instant",
                "conversationId":self.chat,"parentId":self.parent}),
        );
        assert_eq!(status, 202, "{receipt}");
    }

    fn say(&self) -> (String, Value) {
        let operation = uuid::Uuid::new_v4().to_string();
        self.submit(&operation);
        let receipt = self.chats().ended(&operation);
        (operation, receipt)
    }

    fn refuse(&self, call: usize, status: u16, detail: Value, check: Value) -> (String, Value) {
        self.core
            .execute(
                "update chat_requests set started=started-120000 where class='limit'",
                [],
            )
            .unwrap();
        self.upstream.answer(
            &format!("f-conversation.{call}"),
            json!({"status":status,"body":{"detail":detail}}),
        );
        self.upstream.answer("init", check);
        let (operation, receipt) = self.say();
        assert_eq!(receipt["state"], "refused");
        assert_eq!(receipt["failure"], Value::Null);
        until(|| {
            requests(&self.chats().outcome(&operation), "limit")
                .iter()
                .any(|row| row["code"].is_string() || row["status"] == 500)
                .then_some(())
        });
        let checked = self.chats().outcome(&operation);
        (operation, checked)
    }
}

#[test]
fn refusal_counted() {
    let (trial, service) = Trial::start();
    let profile = trial.dir.path();
    let (first, one) = trial.refuse(
        1,
        400,
        json!({"code":"invalid_request","message":"The message could not be sent"}),
        clear(),
    );
    assert_eq!(failures(&one), [&first]);
    assert_eq!(one["recovery"]["exhausted"], false);
    let same = |receipt: &Value| assert_eq!(receipt["recovery"], one["recovery"]);
    trial.submit(&first);
    same(&trial.chats().outcome(&first));
    drop(service);

    let service = Service::spawn(
        profile,
        launch(profile).env("COS_BROWSER_CHAT_CHROME", profile.join("absent")),
    );
    let (_, unprepared) = trial.say();
    assert_eq!(unprepared["state"], "notSent");
    assert_eq!(
        unprepared["failure"],
        json!({"stage":"preparation","cause":"browser_unavailable"})
    );
    same(&unprepared);
    drop(service);

    let _service = trial.upstream.service(profile);
    let (_, uncertain) = trial.refuse(
        2,
        400,
        json!({"code":"invalid_request"}),
        json!({"status":500,"body":{}}),
    );
    same(&uncertain);
    assert_eq!(trial.upstream.requests("f/conversation").len(), 2);
}

#[test]
fn refusal_limited() {
    let (trial, _service) = Trial::start();
    let (_, one) = trial.refuse(1, 400, json!({"code":"invalid_request"}), clear());
    let (_, limited) = trial.refuse(2, 429, json!("Too many requests"), clear());
    let (_, held) = trial.say();
    assert_eq!(held["state"], "notSent");
    assert_eq!(held["failure"], json!({"stage":"admission","cause":"hold"}));
    for receipt in [&limited, &held] {
        assert_eq!(receipt["recovery"], one["recovery"]);
    }
    assert_eq!(failures(&one).len(), 1);
    assert_eq!(trial.upstream.requests("f/conversation").len(), 2);
}

#[test]
fn refusal_excluded() {
    let (trial, _service) = Trial::start();
    let none = json!({"failures":[],"exhausted":false});
    let (_, blocked) = trial.refuse(
        1,
        400,
        json!({"code":"invalid_request"}),
        json!({"status":200,"body":{"blocked_features":[{"name":"send",
            "resets_after":"2099-01-01T00:00:00Z"}],"limits_progress":[]}}),
    );
    assert_eq!(blocked["recovery"], none);
    trial
        .core
        .execute_batch("delete from chat_limits;update chat_requests set held_until=null")
        .unwrap();
    let (_, unavailable) = trial.refuse(2, 502, json!("Bad gateway"), clear());
    assert_eq!(unavailable["recovery"], none);
    assert_eq!(trial.upstream.requests("f/conversation").len(), 2);
}

#[test]
fn recovery_exhausted() {
    let (trial, service) = Trial::start();
    let (first, uncertain) = trial.refuse(
        1,
        400,
        json!("Die Nachricht konnte nicht gesendet werden"),
        json!({"status":500,"body":{}}),
    );
    let none = json!({"failures":[],"exhausted":false});
    assert_eq!(uncertain["recovery"], none);
    let (second, two) = trial.refuse(2, 422, json!("メッセージを送信できません"), clear());
    assert_eq!(failures(&two), [&first, &second]);
    assert_eq!(two["recovery"]["exhausted"], true);
    drop(service);
    let _service = trial.upstream.service(trial.dir.path());
    for operation in [&first, &second] {
        let receipt = trial.chats().outcome(operation);
        assert_eq!(receipt["recovery"], two["recovery"]);
    }
    assert_eq!(trial.upstream.requests("f/conversation").len(), 2);

    let (events, stored) = Recorded::read().turn(&trial.chat, &trial.parent, "reply-1", false);
    trial.upstream.answer(&trial.chat, stored);
    trial.upstream.answer(
        "f-conversation.3",
        json!({"chat":trial.chat,"events":events}),
    );
    let (_, accepted) = trial.say();
    assert_eq!(accepted["state"], "terminalConfirmed", "{accepted}");
    assert_eq!(accepted["recovery"], none);
    let (later, renewed) = trial.refuse(4, 400, json!({"code":"invalid_request"}), clear());
    assert_eq!(failures(&renewed), [&later]);
    assert_eq!(renewed["recovery"]["exhausted"], false);
    assert_eq!(trial.upstream.requests("f/conversation").len(), 4);
}

#[test]
fn preparation_causes() {
    let dir = offline_profile();
    let profile = dir.path();
    sign_in(profile, "alpha");
    let upstream = Upstream::start(profile);
    let _service = upstream.service(profile);
    let core = unpaced(profile);
    let chats = Chats::open(profile);
    let unsent = |operation: &str, failure: Value| {
        let receipt = chats.ended(operation);
        assert_eq!(receipt["state"], "notSent");
        assert_eq!(receipt["failure"], failure);
        assert_eq!(receipt["recovery"], Value::Null);
    };
    upstream.answer("unsigned", json!({}));
    unsent(
        &chats.send("What is a coend?"),
        json!({"stage":"preparation","cause":"not_signed_in"}),
    );
    fs::remove_file(upstream.answers.join("unsigned")).unwrap();
    let operation = chats.send("What is a coend?");
    until(|| {
        fs::read_dir(profile.join("tmp"))
            .unwrap()
            .next()
            .is_some()
            .then_some(())
    });
    let session = profile.join("chat-on-steroids/chatgpt-session.json");
    let renewed = fs::read_to_string(&session)
        .unwrap()
        .replace("test-session", "renewed-session");
    fs::write(&session, renewed).unwrap();
    unsent(
        &operation,
        json!({"stage":"session","cause":"session_changed"}),
    );
    core.execute(
        "insert into chat_limits values('alpha',-1,0,0,0,null,'usage_limit','reset')",
        [],
    )
    .unwrap();
    unsent(
        &chats.send("What is a coend?"),
        json!({"stage":"admission","cause":"damaged_state"}),
    );
    core.execute("delete from chat_limits", []).unwrap();
    assert_eq!(upstream.requests("f/conversation").len(), 0);
    assert_eq!(upstream.requests("conversation/init").len(), 0);
}

#[test]
fn chat_send() {
    evidence_cases::check();
    budget_cases::check();
    let dir = offline_profile();
    let profile = dir.path();
    let service = start(profile, "before");
    let runtime = profile.join("cos-browser-chat");
    let key = fs::read_to_string(runtime.join("key")).unwrap();
    let client = Client::builder()
        .unix_socket(runtime.join("http.sock"))
        .no_proxy()
        .timeout(Duration::from_secs(4))
        .build()
        .unwrap();
    let request = |route: &str, data: Option<&Value>, expected: u16| {
        let url = format!("http://127.0.0.1:8780/api/{route}");
        let response = match data {
            Some(body) => client.post(url).json(body),
            None => client.get(url),
        }
        .header("x-cos-chat", key.trim())
        .send()
        .unwrap();
        assert_eq!(response.status(), expected, "{route}");
        response.json::<Value>().unwrap()
    };
    let id = uuid::Uuid::new_v4().to_string();
    let marker = "temporary private test data";
    let input = json!({"operation":id,"kind":"next","text":marker,"conversationId":null,"parentId":null,"temporary":"personalized"});
    let route = format!("outcome?id={id}");
    request("send", Some(&input), 401);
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
    let first = request("send", Some(&input), 202);
    let repeat = request("send", Some(&input), 202);
    assert_eq!(first["message"], repeat["message"]);
    let mut conflict = input.clone();
    conflict["text"] = json!("different operation");
    request("send", Some(&conflict), 409);
    let deadline = Instant::now() + Duration::from_secs(3);
    let receipt = loop {
        let status = request(&route, None, 200);
        if status["active"] == false {
            break status;
        }
        assert!(Instant::now() < deadline);
        sleep(Duration::from_millis(10));
    };
    assert_eq!(receipt["requests"]["count"], 0);
    assert_eq!(receipt["state"], "notSent");
    assert_eq!(receipt["reason"], "ChatGPT sign-in required");
    assert_eq!(
        receipt["failure"],
        json!({"stage":"session","cause":"sign_in_required"})
    );
    assert_eq!(receipt["temporary"], true);
    assert_eq!(receipt["operation"], id);
    assert_eq!(
        request("sends", None, 200)["items"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    login("beta");
    request(&route, None, 404);
    request("send", Some(&input), 409);
    assert_eq!(request("sends", None, 200)["items"], json!([]));
    login("alpha");
    drop(service);
    let restarted = start(profile, "after");
    let after = request("send", Some(&input), 202);
    assert_eq!(after["message"], first["message"]);
    assert_eq!(after["state"], "notSent");
    assert_eq!(after["active"], false);
    assert_eq!(
        request(
            "operation",
            Some(&json!({"kind":"release","operation":id})),
            200
        )["released"],
        true
    );
    assert_eq!(request(&route, None, 200)["released"], true);
    assert_eq!(request("sends", None, 200)["items"], json!([]));
    drop(restarted);
    for file in ["before", "after", "state/core.sqlite"] {
        let bytes = fs::read(profile.join(file)).unwrap();
        for needle in [marker, "test-token", "AF_INET"] {
            assert!(
                !bytes
                    .windows(needle.len())
                    .any(|window| window == needle.as_bytes()),
                "{file}"
            );
        }
    }
}
