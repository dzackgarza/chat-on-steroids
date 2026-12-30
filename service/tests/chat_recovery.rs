#![cfg(target_os = "linux")]

pub mod common;

use common::{offline_profile, start};
use cos_service::budget::{self, Class};
use reqwest::blocking::Client;
use serde_json::{Value, json};
use std::{fs, path::Path, process::Command, time::Duration};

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

fn scheduled_sync(profile: &Path) -> (bool, Value) {
    let binary = Path::new(env!("CARGO_BIN_EXE_chat-sync"));
    let path = std::env::join_paths(
        std::iter::once(binary.parent().unwrap().to_path_buf())
            .chain(std::env::split_paths(&std::env::var_os("PATH").unwrap())),
    )
    .unwrap();
    let trace = profile.join("scheduled-http.trace");
    let output = Command::new("strace")
        .args([
            "-f",
            "-qq",
            "-s",
            "96",
            "-e",
            "trace=write,writev,sendto,sendmsg",
            "-o",
        ])
        .arg(&trace)
        .args(["just", "chat-sync"])
        .current_dir(env!("CARGO_MANIFEST_DIR"))
        .env("PATH", path)
        .env("XDG_RUNTIME_DIR", profile)
        .output()
        .unwrap();
    let report: Value = serde_json::from_slice(&output.stdout).unwrap_or_else(|_| {
        panic!(
            "scheduled command did not return JSON: {}",
            String::from_utf8_lossy(&output.stderr)
        )
    });
    let evidence = fs::read_to_string(trace).unwrap();
    let subscription = "GET /api/events HTTP/1.1";
    let submission = "POST /api/sync HTTP/1.1";
    assert_eq!(evidence.matches(subscription).count(), 1);
    assert_eq!(evidence.matches(submission).count(), 1);
    assert!(evidence.find(subscription).unwrap() < evidence.find(submission).unwrap());
    (output.status.success(), report)
}

fn verify_sync_units() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
    let service = root.join("systemd/chat-on-steroids-sync.service");
    let timer = root.join("systemd/chat-on-steroids-sync.timer");
    let verification = Command::new("systemd-analyze")
        .args(["--user", "verify"])
        .args([&service, &timer])
        .output()
        .unwrap();
    assert!(
        verification.status.success(),
        "{}",
        String::from_utf8_lossy(&verification.stderr)
    );
    let service_text = fs::read_to_string(service).unwrap();
    let timer_text = fs::read_to_string(timer).unwrap();
    for setting in [
        "WorkingDirectory=%h/gitclones/chat-on-steroids",
        "ExecStart=just chat-sync",
    ] {
        assert!(
            service_text.lines().any(|line| line == setting),
            "{setting}"
        );
    }
    for setting in [
        "OnCalendar=hourly",
        "Persistent=true",
        "Unit=chat-on-steroids-sync.service",
    ] {
        assert!(timer_text.lines().any(|line| line == setting), "{setting}");
    }
    let calendar = Command::new("systemd-analyze")
        .args(["calendar", "hourly"])
        .output()
        .unwrap();
    assert!(calendar.status.success());
    assert!(String::from_utf8_lossy(&calendar.stdout).contains("*-*-* *:00:00"));
}

fn offline_chats(profile: &Path, fixture: bool) -> Vec<Value> {
    offline_chats_kind(profile, fixture, false)
}

fn offline_chats_kind(profile: &Path, fixture: bool, archived: bool) -> Vec<Value> {
    let mut command = Command::new("just");
    if fixture {
        command.env("XDG_CONFIG_HOME", profile);
    }
    let output = command
        .current_dir(env!("CARGO_MANIFEST_DIR"))
        .env("XDG_DATA_HOME", profile)
        .env_remove("XDG_RUNTIME_DIR")
        .args([
            "chats",
            "0",
            "",
            "0",
            if archived { "true" } else { "false" },
            "true",
            "true",
        ])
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
fn chat_recovery() {
    verify_sync_units();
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
    let (ok, expired) = scheduled_sync(profile);
    assert!(!ok);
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
    assert!(offline_chats(profile, true).is_empty());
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
        400,
    );
    request(
        "organize",
        Some(json!({"kind":"chat.place","chats":[chat],"project":first,"position":null})),
        400,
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
    budget::finish(&core, detail, Some(429), &headers, None, None, at).unwrap();
    drop(core);
    drop(service);
    let directory = root.join("browser-chat");
    fs::create_dir_all(&directory).unwrap();
    let replica = rusqlite::Connection::open(directory.join("alpha.sqlite")).unwrap();
    replica.execute("insert into chat(id,title,create_time,update_time,archived,pinned,index_hash,state) values(?,'pending',1,2,0,0,'','absent')",[&chat]).unwrap();
    assert_eq!(offline_chats(profile, true)[0]["id"], chat);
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
    let direct = offline_chats(profile, true);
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
    assert_eq!(records.len(), 1);
    assert_eq!(records[0]["facts"]["resumedFrom"], "retained-test-page");
    assert_eq!(records[0]["kind"], "reconciliation");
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
    assert!(request(&format!("chat?id={source}"), None, 200)["body"].is_null());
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
fn live_chat_sync() {
    use rusqlite::{Connection, OpenFlags};
    let mut dir = offline_profile();
    dir.disable_cleanup(true);
    let profile = dir.path();
    eprintln!("Private sync profile {}", profile.display());
    let service = common::Service::spawn(profile, &mut signed_in(profile));
    let (ok, report) = scheduled_sync(profile);
    eprintln!("Scheduled result {report}");
    let id = report["id"].as_str().expect("Missing sync id");
    let runtime = profile.join("cos-browser-chat");
    let key = fs::read_to_string(runtime.join("key")).unwrap();
    let client = Client::builder()
        .unix_socket(runtime.join("http.sock"))
        .no_proxy()
        .timeout(Duration::from_secs(5))
        .build()
        .unwrap();
    let get = |route: &str| {
        client
            .get(format!("http://127.0.0.1:8780/api/{route}"))
            .header("x-cos-chat", key.trim())
            .send()
            .unwrap()
            .error_for_status()
            .unwrap()
            .json::<Value>()
            .unwrap()
    };
    let account = get("account");
    let db = Connection::open_with_flags(
        profile
            .join("chat-on-steroids/browser-chat")
            .join(format!("{}.sqlite", account["account"].as_str().unwrap())),
        OpenFlags::SQLITE_OPEN_READ_ONLY,
    )
    .unwrap();
    let core = Connection::open_with_flags(
        profile.join("state/core.sqlite"),
        OpenFlags::SQLITE_OPEN_READ_ONLY,
    )
    .unwrap();
    let count = |class: &str| {
        core.query_row("select count(*), min(spacing) from
        (select started-lag(finished) over(order by id) spacing from chat_requests where operation=? and class=?)",
        [id,class],|r|Ok((r.get::<_,i64>(0)?,r.get::<_,Option<i64>>(1)?))).unwrap()
    };
    let (pages, page_ms) = count("list");
    let (bodies, body_ms) = count("detail");
    eprintln!(
        "Pages {pages} minimum spacing {page_ms:?} ms, bodies {bodies} minimum spacing {body_ms:?} ms"
    );
    let mut recorded = 0;
    let mut ordinary = false;
    let mut archived = false;
    let mut project_list = false;
    let mut project_memberships = std::collections::BTreeSet::new();
    let mut body_ids = std::collections::BTreeSet::new();
    loop {
        let page = get(&format!("log?sync={id}&offset={recorded}"));
        let items = page["items"].as_array().unwrap();
        for request in items.iter().filter(|item| item["kind"] == "request") {
            assert_eq!(request["facts"]["trigger"], "scheduled synchronization");
            let facts = &request["facts"];
            if facts["status"] != 200 {
                eprintln!("Refusal {}", facts);
                continue;
            }
            let path = facts["path"].as_str().unwrap();
            if facts["class"] == "detail" {
                assert!(body_ids.insert(request["chat"].as_str().unwrap().to_owned()));
            } else if facts["class"] == "list" {
                ordinary |= path.contains("is_archived=false");
                archived |= path.contains("is_archived=true");
                project_list |= path.contains("gizmos/snorlax/sidebar?");
                if let Some((project, _)) = path.split_once("/conversations?") {
                    if let Some((_, id)) = project.rsplit_once("/gizmos/") {
                        project_memberships.insert(id.to_owned());
                    }
                }
            }
        }
        recorded += items.len();
        if items.len() < 100 {
            break;
        }
    }
    let observed = db
        .query_row(
            "select count(*) from log where kind='request' and sync=?",
            [id],
            |r| r.get::<_, i64>(0),
        )
        .unwrap();
    assert_eq!(observed, pages + bodies);
    assert!(page_ms.is_none_or(|n| n >= 500));
    assert!(body_ms.is_none_or(|n| n >= 5000));
    assert!(bodies <= 100);
    assert!(ok, "{}", report["error"]);
    let (entries,held,left)=db.query_row("select count(*), count(body),sum(state in ('stale','absent','partial')) from chat where temporary=0",[],|r|Ok((r.get::<_,i64>(0)?,r.get::<_,i64>(1)?,r.get::<_,i64>(2)?))).unwrap();
    assert_eq!(report["listed"], entries);
    assert_eq!(report["read"], held);
    assert_eq!(report["remaining"], left);
    assert_eq!(account["lastSync"]["id"], id);
    assert!(account["upstream"]["sync"]["okAt"].is_string());
    assert!(entries > 100 && left > 0);
    assert_eq!(bodies, 100);
    assert_eq!(body_ids.len(), 100);
    assert_eq!(
        db.query_row("pragma user_version", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        6
    );
    assert!(ordinary && archived && project_list);
    let projects = db
        .prepare("select id from project")
        .unwrap()
        .query_map([], |r| r.get::<_, String>(0))
        .unwrap()
        .collect::<Result<std::collections::BTreeSet<_>, _>>()
        .unwrap();
    assert_eq!(project_memberships, projects);
    assert!(
        db.query_row(
            "select count(*) from chat where project_id is not null",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap()
            > 0
    );
    let pending: String = db
        .query_row(
            "select value from meta where key='sync_pending:list'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&pending).unwrap(),
        report["listed"]
    );
    let transitions = db.prepare("select distinct chat from log where sync=? and kind='transition' and chat in (select id from chat where body is not null)").unwrap().query_map([id], |r| r.get::<_,String>(0)).unwrap().collect::<Result<std::collections::BTreeSet<_>,_>>().unwrap();
    assert_eq!(transitions, body_ids);
    let mut offline_ids = std::collections::BTreeSet::new();
    for archived in [false, true] {
        for row in offline_chats_kind(profile, false, archived) {
            if row["state"] == "verified" {
                offline_ids.insert(row["id"].as_str().unwrap().to_owned());
            }
        }
    }
    assert_eq!(offline_ids, body_ids);
    assert_eq!(held, bodies);
    assert!(report["elapsedMs"].as_u64().unwrap() <= 900_000);
    drop(service);
}
