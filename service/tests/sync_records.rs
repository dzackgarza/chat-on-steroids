#![cfg(target_os = "linux")]

pub mod common;
#[path = "common/upstream.rs"]
pub mod upstream;

use common::offline_profile;
use reqwest::blocking::Client;
use rusqlite::Connection;
use serde_json::{Value, json};
use std::{fs, os::unix::fs::symlink, process::Command};
use upstream::{Recorded, Upstream, just, sign_in};

#[test]
fn sync_records() {
    let dir = offline_profile();
    let profile = dir.path();
    sign_in(profile, "gamma");
    let upstream = Upstream::start(profile);
    let chats = [(); 2].map(|()| uuid::Uuid::new_v4().to_string());
    let row = |id: &str, project: Value, temporary: bool| {
        json!({"id":id,"title":"Recorded coend","create_time":1,"update_time":2,
            "gizmo_id":project,"is_temporary_chat":temporary})
    };
    let mut first = vec![row("temporary", Value::Null, true); 99];
    first.push(row(&chats[0], Value::Null, false));
    let page =
        |items: Value, cursor: Value| json!({"status":200,"body":{"items":items,"cursor":cursor}});
    let project = |id: &str| json!([{"gizmo":{"gizmo":{"id":id,"display":{"name":id}}}}]);
    for (name, answer) in [
        ("conversations.1", page(json!(first), Value::Null)),
        ("conversations.2", json!({"status":500,"body":{}})),
        (
            "conversations.3",
            page(json!([row("temporary", Value::Null, true)]), Value::Null),
        ),
        ("conversations.4", page(json!([]), Value::Null)),
        (
            "gizmos-snorlax-sidebar.1",
            page(project("g-p-one"), json!("a+b/c=")),
        ),
        (
            "gizmos-snorlax-sidebar.2",
            page(project("g-p-two"), Value::Null),
        ),
        (
            "gizmos-g-p-one-conversations.1",
            page(json!([]), json!("next")),
        ),
        (
            "gizmos-g-p-one-conversations.2",
            page(json!([row(&chats[1], json!("g-p-one"), false)]), json!("")),
        ),
        ("gizmos-g-p-two-conversations", page(json!([]), Value::Null)),
    ] {
        upstream.answer(name, answer);
    }
    let recorded = Recorded::read();
    for chat in &chats {
        upstream.answer(chat, recorded.stored(chat));
    }
    let _service = upstream.service(profile);
    let evidence = profile.join("evidence");
    fs::create_dir(&evidence).unwrap();
    let mut lines = String::new();
    let mut synchronize = || -> Value {
        let output = Command::new(env!("CARGO_BIN_EXE_chat-sync"))
            .env("XDG_RUNTIME_DIR", profile)
            .output()
            .unwrap();
        let line = String::from_utf8(output.stdout).unwrap();
        lines.push_str(&line);
        serde_json::from_str(&line).unwrap()
    };
    let interrupted = synchronize();
    assert!(interrupted["error"].is_string(), "{interrupted}");
    let completed = synchronize();
    assert!(completed["error"].is_null(), "{completed}");
    assert_eq!(
        (&completed["read"], &completed["remaining"]),
        (&json!(2), &json!(0))
    );

    let store = profile.join("chat-on-steroids/browser-chat/gamma.sqlite");
    let pages: Vec<Value> = Connection::open(&store)
        .unwrap()
        .prepare("select facts from log where kind='list read' and sync=? order by seq")
        .unwrap()
        .query_map([completed["id"].as_str().unwrap()], |r| {
            r.get::<_, String>(0)
        })
        .unwrap()
        .map(|facts| serde_json::from_str(&facts.unwrap()).unwrap())
        .collect();
    let sidebar = |archived: bool, offset: usize| {
        format!(
            "conversations?exclude_conversation_origin=tpp&expand=false&hide_snorlax=false&is_archived={archived}&is_starred=false&limit=100&order=updated&offset={offset}"
        )
    };
    let projects = "gizmos/snorlax/sidebar?owned_only=true&conversations_per_gizmo=0&";
    let read = |path: String, entries: usize, cursor: Value, resumed: &Value| json!({"path":path,"entries":entries,"cursor":cursor,"resumedFrom":resumed});
    let none = &Value::Null;
    assert_eq!(
        pages,
        [
            read(sidebar(false, 0), 100, Value::Null, &interrupted["id"]),
            read(sidebar(false, 100), 1, Value::Null, none),
            read(sidebar(true, 0), 0, Value::Null, none),
            read(projects.into(), 1, json!("a+b/c="), none),
            read(
                format!("{projects}cursor=a%2Bb%2Fc%3D"),
                1,
                Value::Null,
                none
            ),
            read(
                "gizmos/g-p-one/conversations?cursor=0".into(),
                0,
                json!("next"),
                none
            ),
            read(
                "gizmos/g-p-one/conversations?cursor=next".into(),
                1,
                json!(""),
                none
            ),
            read(
                "gizmos/g-p-two/conversations?cursor=0".into(),
                0,
                Value::Null,
                none
            ),
        ]
    );

    let runtime = profile.join("cos-browser-chat");
    let account = Client::builder()
        .unix_socket(runtime.join("http.sock"))
        .no_proxy()
        .build()
        .unwrap()
        .get("http://127.0.0.1:8780/api/account")
        .header(
            "x-cos-chat",
            fs::read_to_string(runtime.join("key")).unwrap().trim(),
        )
        .send()
        .unwrap()
        .error_for_status()
        .unwrap()
        .text()
        .unwrap();
    fs::write(evidence.join("runs.jsonl"), lines).unwrap();
    fs::write(evidence.join("account.json"), account).unwrap();
    symlink(store, evidence.join("replica.sqlite")).unwrap();
    symlink(
        profile.join("state/core.sqlite"),
        evidence.join("core.sqlite"),
    )
    .unwrap();
    let accepted = just(profile, &["_accept-sync-queue", evidence.to_str().unwrap()])
        .output()
        .unwrap();
    assert!(
        accepted.status.success(),
        "{}",
        String::from_utf8_lossy(&accepted.stderr)
    );
}
