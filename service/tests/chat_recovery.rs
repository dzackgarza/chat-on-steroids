#![cfg(target_os = "linux")]

pub mod common;

use common::{offline_profile, start};
use cos_service::budget::{self, Class};
use reqwest::blocking::Client;
use serde_json::{Value, json};
use std::{fs, path::Path, process::Command, time::Duration};

#[test]
fn chat_recovery() {
    let dir = offline_profile();
    let profile = dir.path();
    let ledger = profile.join("history.sqlite");
    let db = rusqlite::Connection::open(&ledger).unwrap();
    budget::init(&db).unwrap();
    let headers = reqwest::header::HeaderMap::new();
    for (page, status) in [200, 200, 200, 429].into_iter().enumerate() {
        let at = 1_797_150_490_000 + 503 * page as i64;
        let row = budget::admit(&db, "alpha", "timer", Class::List, "", at)
            .unwrap()
            .unwrap();
        budget::finish(&db, row, Some(status), &headers, None, None, at + 128).unwrap();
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
            1_797_150_491_700
        )
        .unwrap()
        .is_ok()
    );
    drop(db);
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
    let chat = uuid::Uuid::new_v4().to_string();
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
    drop(service);
    let directory = root.join("browser-chat");
    fs::create_dir_all(&directory).unwrap();
    let replica = rusqlite::Connection::open(directory.join("alpha.sqlite")).unwrap();
    replica
        .execute_batch(include_str!("../src/chat/replica.sql"))
        .unwrap();
    replica
        .execute("insert into meta values('account','alpha')", [])
        .unwrap();
    let operation = uuid::Uuid::new_v4().to_string();
    let unresolved = json!({"operation":operation,"state":"accepted","reason":"Waiting for authoritative evidence"});
    let key = format!("mutation:{operation}");
    replica.execute("insert into meta values(?,?)", [&key,&json!({"intent":{"kind":"archive","id":chat,"operation":operation},"result":unresolved}).to_string()]).unwrap();
    let restarted = start(profile, "after");
    let pending = manage(profile, &["chat-receipt", &operation]);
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
    select("beta");
    request(&format!("receipt?id={operation}"), None, 503);
    drop(restarted);
    for trace in ["before", "after"] {
        assert!(
            !fs::read_to_string(profile.join(trace))
                .unwrap()
                .contains("AF_INET")
        );
    }
}

fn signed_in(profile: &Path) -> Command {
    use std::env;
    let mut command = common::launch(profile);
    let config = env::var_os("XDG_CONFIG_HOME")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| dirs::home_dir().unwrap().join(".config"));
    command.env("XDG_CONFIG_HOME", config);
    command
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
    let service = common::Service::spawn(profile, &mut signed_in(profile));
    let runtime = profile.join("cos-browser-chat");
    let key = fs::read_to_string(runtime.join("key")).unwrap();
    let client = Client::builder()
        .unix_socket(runtime.join("http.sock"))
        .no_proxy()
        .timeout(Duration::from_secs(30))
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
    let initial = call("send", Some(&send));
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
    let log = |id: &str| call(&format!("log?operation={id}"), None)["items"].take();
    let select =
        json!({"kind":"select","id":chat,"node":node,"operation":uuid::Uuid::new_v4().to_string()});
    let selected = call("operation", Some(&select));
    eprintln!(
        "Selection {selected} {}",
        log(select["operation"].as_str().unwrap())
    );
    assert_eq!(selected["state"], "confirmed");
    assert_eq!(selected["observed"], node);
    assert_eq!(call(&format!("chat?id={chat}"), None)["currentId"], node);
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
    let (project, created) = cli(&["project-new", &title]);
    assert!(project.starts_with("g-p-"));
    assert_eq!(created["id"], project);
    eprintln!("Disposable project {project}");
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
    assert_eq!(cli(&["project-delete", &project]).1["state"], "refused");
    assert!(stored());
    assert_eq!(cli(&["unmove", chat]).1["observed"], false);
    assert!(row()["project"].is_null());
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
