#![cfg(target_os = "linux")]

use cos_service::{budget, evidence};
#[path = "chat_send/budget.rs"]
mod budget_cases;
pub mod common;
#[path = "chat_send/evidence.rs"]
mod evidence_cases;

use common::{offline_profile, start};
use reqwest::blocking::Client;
use serde_json::{Value, json};
use std::{
    fs,
    thread::sleep,
    time::{Duration, Instant},
};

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
