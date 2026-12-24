#![cfg(target_os = "linux")]

pub mod common;
#[path = "common/upstream.rs"]
pub mod upstream;

use chrono::{Days, Local, NaiveTime};
use common::{Service, call, launch, offline_profile, rpc};
use regex::Regex;
use serde_json::{Value, json};
use std::{
    fs,
    os::unix::fs::{PermissionsExt, symlink},
    path::{Path, PathBuf},
};
use tempfile::TempDir;
use upstream::{Recorded, Upstream, sign_in, unpaced, until};

fn put(root: &Path, name: &str, text: &str) {
    let path = root.join(name);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, text).unwrap();
}

fn home(profile: &Path) -> PathBuf {
    fs::canonicalize(profile.join("workspace")).unwrap()
}

fn strict(profile: &Path) {
    let names = "browse search read metadata create edit move deleteFile command screen control clipboardRead clipboardWrite";
    let capabilities: serde_json::Map<String, Value> = names
        .split(' ')
        .map(|name| (name.to_owned(), json!(true)))
        .collect();
    let config = json!({"roots":[{"name":"home","path":home(profile)}],"capabilities":capabilities,
        "readOnly":false,"tunnel":{"kind":"cloudflared"},"multiAgent":{"enabled":true},
        "requirePreProvisionedWorkstreams":true});
    fs::write(profile.join("config.json"), config.to_string()).unwrap();
}

struct Desk {
    service: Service,
    upstream: Upstream,
    recorded: Recorded,
    core: rusqlite::Connection,
    dir: TempDir,
}

impl Desk {
    fn new(required: bool) -> Self {
        let dir = offline_profile();
        let profile = dir.path();
        let source = home(profile).join("source");
        put(&source, "request.md", "request");
        put(&source, "hello.txt", "hello from copy");
        put(&source, "audit-1.md", "audit");
        put(&home(profile), "reference/item.txt", "reference item");
        if required {
            strict(profile);
        }
        sign_in(profile, "alpha");
        let upstream = Upstream::start(profile);
        let service = upstream.service(profile);
        let core = unpaced(profile);
        Self {
            service,
            upstream,
            recorded: Recorded::read(),
            core,
            dir,
        }
    }

    fn profile(&self) -> &Path {
        self.dir.path()
    }

    fn folders(&self) -> Vec<String> {
        folders(self.profile())
    }

    fn answer(&self, order: usize, chat: &str) {
        let (events, _) = self
            .recorded
            .turn(chat, "client-created-root", "reply", false);
        self.upstream.answer(
            &format!("f-conversation.{order}"),
            json!({"chat":chat,"events":events}),
        );
        self.upstream.answer(
            &format!("{chat}-stream_status"),
            json!({"status":200,"body":{"status":"COMPLETE"}}),
        );
    }

    fn sent(&self, order: usize) -> String {
        until(|| {
            let sends = self.upstream.requests("f/conversation");
            sends.get(order - 1).map(|send| {
                send["body"]["messages"][0]["content"]["parts"][0]
                    .as_str()
                    .unwrap()
                    .to_owned()
            })
        })
    }

    fn start(&self, id: &str, isolation: Value) -> (u16, Value) {
        self.service.reply(
            "/workstreams/start",
            json!({"id":id,"context":"Do the assigned work.","isolation":isolation}),
        )
    }

    fn isolated(&self, order: usize, id: &str, isolation: Value) -> String {
        self.answer(order, &format!("chat-{id}"));
        let (status, body) = self.start(id, isolation);
        assert_eq!(status, 202, "{body}");
        assert_eq!(body["id"], id);
        assert!(body["commandId"].is_string());
        self.sent(order)
    }

    fn row(&self, id: &str) -> Value {
        row(&self.service, id)
    }

    fn workspace(&self, id: &str) -> PathBuf {
        PathBuf::from(self.row(id)["canonicalWorkspace"].as_str().unwrap())
    }

    fn evidence(&self, id: &str) -> Vec<Value> {
        evidence(self.profile())
            .into_iter()
            .filter(|line| line["workstream"] == id)
            .collect()
    }

    fn task(&self, title: &str, isolation: Value, schedule: &str) -> (u16, Value) {
        self.service.reply(
            "/recurring-tasks/set",
            json!({"title":title,"prompt":"Do the task.","schedule":schedule,
                "target":"new_chat","power":"Instant","isolation":isolation}),
        )
    }

    fn run(&self, id: &str) -> Value {
        self.service.get(&format!("/recurring-tasks/run?id={id}"))
    }
}

fn folders(profile: &Path) -> Vec<String> {
    fs::read_dir(profile.join("state/isolated-workspaces"))
        .map(|items| {
            items
                .map(|item| item.unwrap().file_name().into_string().unwrap())
                .collect()
        })
        .unwrap_or_default()
}

fn evidence(profile: &Path) -> Vec<Value> {
    fs::read_to_string(profile.join("state/workstreams-evidence.jsonl"))
        .unwrap_or_default()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect()
}

fn row(service: &Service, id: &str) -> Value {
    let listed = service.get("/workstreams");
    let rows = listed.as_array().or(listed["workstreams"].as_array());
    rows.unwrap()
        .iter()
        .find(|row| row["id"] == id)
        .unwrap_or_else(|| panic!("{id} is absent from {listed}"))
        .clone()
}

fn bwrap(extra: Value) -> Value {
    let mut spec = json!({"mode":"bwrap","allowCooperativeMode":true,
        "copy":[{"source":"/home/source","dest":"pkg","exclude":["audit-*.md"]}],
        "roBinds":[{"source":"/home/reference","dest":"ref"}]});
    for (name, value) in extra.as_object().unwrap() {
        spec[name] = value.clone();
    }
    spec
}

fn quoted(message: &str, name: &str) -> Option<String> {
    let found = Regex::new(&format!("{name}=\"([^\"]+)\"")).unwrap();
    Some(found.captures(message)?[1].to_owned())
}

fn attempt(service: &Service, tool: &str, args: Value) -> (bool, String) {
    let result = rpc(
        &service.core,
        "tools/call",
        json!({"name":tool,"arguments":args}),
    );
    (
        result["isError"] != true,
        result["content"][0]["text"]
            .as_str()
            .unwrap_or_default()
            .to_owned(),
    )
}

fn claim(service: &Service, message: &str) -> String {
    let mut args = json!({"action":"continue","workstream":quoted(message, "workstream").unwrap()});
    if let Some(token) = quoted(message, "claim_token") {
        args["claim_token"] = json!(token);
    }
    call(&service.core, "workstream", args)["workstream_id"]
        .as_str()
        .unwrap()
        .to_owned()
}

fn shell(service: &Service, owner: &str, cmd: &str, extra: Value) -> Value {
    let mut args = json!({"workstream_id":owner,"cmd":cmd,"login":false,"yield_time_ms":5000});
    for (name, value) in extra.as_object().unwrap() {
        args[name] = value.clone();
    }
    call(&service.core, "exec_command", args)
}

fn denied(service: &Service, owner: &str, cmd: &str, reason: &str) {
    let result = shell(service, owner, cmd, json!({}));
    assert_ne!(result["exit_code"], 0, "{cmd}: {result}");
    assert!(
        result["output"].as_str().unwrap().contains(reason),
        "{result}"
    );
}

#[test]
fn validation() {
    let desk = Desk::new(false);
    let home = home(desk.profile());
    put(&home, "plain.txt", "file");
    let outside = tempfile::tempdir().unwrap();
    let copy = |source: &str, dest: &str| json!({"copy":[{"source":source,"dest":dest}]});
    let cases = [
        ("invalid_isolation_spec", json!({"mode":"docker"})),
        ("invalid_isolation_spec", json!({"copy":[]})),
        ("invalid_isolation_spec", json!({"extra":true})),
        ("invalid_isolation_source", copy("/home/plain.txt", "pkg")),
        ("invalid_isolation_source", copy("/home/missing", "pkg")),
        (
            "invalid_isolation_source",
            copy(outside.path().to_str().unwrap(), "pkg"),
        ),
        ("invalid_isolation_dest", copy("/home/source", "../escape")),
        ("invalid_isolation_dest", copy("/home/source", "/pkg")),
        (
            "invalid_isolation_dest",
            json!({"roBinds":[{"source":"/home/reference","dest":"pkg/sub"}]}),
        ),
    ];
    for (code, extra) in cases {
        let (status, body) = desk.start("refused", bwrap(extra.clone()));
        assert_eq!((status, &body["error"]), (400, &json!(code)), "{extra}");
        assert!(body["message"].as_str().unwrap().starts_with(code));
        let (status, body) = desk.task("refused", bwrap(extra.clone()), "0 0 1 1 *");
        assert_eq!((status, &body["error"]), (400, &json!(code)), "{extra}");
    }
    for (route, given) in [
        ("/workstreams/start", json!({"id":"both","context":"work"})),
        (
            "/recurring-tasks/set",
            json!({"title":"both","prompt":"work","target":"new_chat"}),
        ),
    ] {
        let mut given = given;
        given["workspace"] = json!("/home/source");
        given["isolation"] = bwrap(json!({}));
        let (status, body) = desk.service.reply(route, given);
        assert_eq!(status, 400);
        assert_eq!(body["error"], "mutually_exclusive_workspace_isolation");
    }
    assert!(desk.folders().is_empty());
    assert!(desk.upstream.requests("f/conversation").is_empty());
}

#[test]
fn copy_and_exclusions() {
    let desk = Desk::new(false);
    let tree = home(desk.profile()).join("tree");
    for (name, text) in [
        ("request.md", "request"),
        ("audit-1.md", "audit"),
        ("state.json", "{}"),
        ("sub/audit-2.md", "audit"),
        ("nested/case.txt", "lower"),
        ("nested/CASE.txt", "upper"),
        ("skip/secret.txt", "secret"),
        ("keep/data.txt", "payload"),
        ("keep/drop.txt", "dropped"),
        ("deep/keep/drop.txt", "deeper"),
        ("key.pem", "key"),
        ("deep/key.pem", "key"),
    ] {
        put(&tree, name, text);
    }
    symlink("keep/data.txt", tree.join("link-in")).unwrap();
    let outside = tempfile::tempdir().unwrap();
    put(outside.path(), "secret.txt", "secret");
    symlink(outside.path().join("secret.txt"), tree.join("link-out")).unwrap();
    let spec = bwrap(json!({"copy":[{"source":"/home/tree","dest":"pkg",
        "exclude":["audit-*.md","skip","case.txt","state.json","keep/dr*.txt","**/*.pem"]}]}));
    let owner = claim(&desk.service, &desk.isolated(1, "copied", spec));
    let copy = desk.workspace("copied").join("pkg");
    for (name, text) in [
        ("request.md", "request"),
        ("nested/CASE.txt", "upper"),
        ("keep/data.txt", "payload"),
        ("link-in", "payload"),
        ("deep/keep/drop.txt", "deeper"),
    ] {
        assert_eq!(fs::read_to_string(copy.join(name)).unwrap(), text, "{name}");
    }
    assert!(copy.join("link-in").is_symlink());
    for name in [
        "audit-1.md",
        "state.json",
        "sub/audit-2.md",
        "nested/case.txt",
        "skip",
        "keep/drop.txt",
        "key.pem",
        "deep/key.pem",
    ] {
        assert!(!copy.join(name).exists(), "{name}");
    }

    let read = |path: &str| {
        attempt(
            &desk.service,
            "read",
            json!({"workstream_id":owner,"paths":[path]}),
        )
    };
    assert!(read("pkg/link-in").1.contains("payload"));
    let (ok, text) = read("pkg/link-out");
    assert!(
        !ok && text.contains("outside the approved folders"),
        "{text}"
    );
    denied(&desk.service, &owner, "cat pkg/link-out", "No such file");
}

#[test]
fn confinement() {
    let desk = Desk::new(false);
    let service = &desk.service;
    let outside = home(desk.profile()).join("source/hello.txt");
    let owner = claim(service, &desk.isolated(1, "confined", bwrap(json!({}))));
    let read = shell(
        service,
        &owner,
        "cat pkg/hello.txt ref/item.txt; echo x > ~/a && cat ~/a; dirname $TMPDIR $HOME; pwd",
        json!({}),
    );
    let place = desk.workspace("confined");
    let folder = place.parent().unwrap().display();
    assert_eq!(read["exit_code"], 0, "{read}");
    assert_eq!(
        read["output"],
        format!(
            "hello from copyreference itemx\n{folder}\n{folder}\n{}\n",
            place.display()
        )
    );
    denied(service, &owner, "cat ../settings.json", "No such file");
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    denied(
        service,
        &owner,
        &format!("echo x > /dev/tcp/127.0.0.1/{port}"),
        "Connection refused",
    );
    denied(
        service,
        &owner,
        &format!("cat '{}'", outside.display()),
        "No such file",
    );
    for file in ["pkg/new.txt", "ref/new.txt"] {
        denied(
            service,
            &owner,
            &format!("echo x > {file}"),
            "Read-only file system",
        );
    }
    let started = shell(
        service,
        &owner,
        "read line; echo got:$line",
        json!({"tty":true,"yield_time_ms":250}),
    );
    let ended = call(
        &service.core,
        "write_stdin",
        json!({"workstream_id":owner,"session_id":started["session_id"],
            "chars":"hello\r","yield_time_ms":5000}),
    );
    assert!(
        ended["output"].as_str().unwrap().contains("got:hello"),
        "{ended}"
    );
}

#[test]
fn file_tools() {
    let desk = Desk::new(false);
    let service = &desk.service;
    let source = home(desk.profile()).join("source");
    let writable = bwrap(json!({"readOnly":false,
        "copy":[{"source":"/home/source","dest":"."}]}));
    let (status, body) = desk.start("dot", writable);
    assert_eq!(
        (status, &body["error"]),
        (400, &json!("invalid_isolation_dest"))
    );
    let owner = claim(
        service,
        &desk.isolated(1, "files", bwrap(json!({"readOnly":false}))),
    );
    let host = desk.workspace("files");
    let read = |paths: Value| {
        attempt(
            service,
            "read",
            json!({"workstream_id":owner,"paths":paths}),
        )
    };
    let rules = shell(
        service,
        &owner,
        "echo 'Read these rules.' > AGENTS.md",
        json!({}),
    );
    assert_eq!(rules["exit_code"], 0, "{rules}");
    let (ok, text) = attempt(
        service,
        "exec_command",
        json!({"workstream_id":owner,"cmd":"true","workdir":"pkg","login":false}),
    );
    assert!(!ok && text.contains("RULES_UNREAD"), "{text}");
    assert!(
        read(json!([host.join("AGENTS.md")]))
            .1
            .contains("Read these rules.")
    );
    assert!(
        read(json!([host.join("pkg/hello.txt")]))
            .1
            .contains("hello from copy")
    );
    assert!(
        read(json!([host.join("ref/item.txt")]))
            .1
            .contains("reference item")
    );
    for path in [
        source.join("hello.txt").to_str().unwrap(),
        "/home/source/hello.txt",
        host.join("pkg/audit-1.md").to_str().unwrap(),
    ] {
        let (_, text) = read(json!([path]));
        assert!(
            !text.contains("hello from copy") && !text.contains("audit\n"),
            "{text}"
        );
        assert!(
            text.contains("outside the approved folders") || text.contains("No accessible file"),
            "{text}"
        );
    }
    let inside = json!({"workdir":host.join("pkg")});
    let wrote = shell(service, &owner, "echo changed > hello.txt; pwd", inside);
    assert_eq!(wrote["output"], format!("{}\n", host.join("pkg").display()));
    assert_eq!(
        fs::read_to_string(host.join("pkg/hello.txt")).unwrap(),
        "changed\n"
    );
    assert_eq!(
        fs::read_to_string(source.join("hello.txt")).unwrap(),
        "hello from copy"
    );
    denied(
        service,
        &owner,
        "echo x > ref/item.txt",
        "Read-only file system",
    );
    let (_, missing) = read(json!([host.join("absent.txt")]));
    assert!(missing.contains("No accessible file"), "{missing}");
}

#[test]
fn refused_session_and_agents() {
    let desk = Desk::new(false);
    let service = &desk.service;
    let owner = claim(service, &desk.isolated(1, "alone", bwrap(json!({}))));
    let (ok, text) = attempt(
        service,
        "agents",
        json!({"workstream_id":owner,"action":"spawn","operation_id":"6f2d0f0e-5a55-4a51-9a3b-0c1d8f6f7a01",
            "workers":[{"task":"Work.","label":"one"}]}),
    );
    assert!(!ok && text.contains("isolated_spawn_denied"), "{text}");
    for (tool, args, code) in [
        (
            "session",
            r#"{action:"search",query:"x"}"#,
            "isolated_session_denied",
        ),
        (
            "agents",
            r#"{action:"spawn",operation_id:"6f2d0f0e-5a55-4a51-9a3b-0c1d8f6f7a02",workers:[{task:"Work.",label:"one"}]}"#,
            "isolated_spawn_denied",
        ),
    ] {
        let (_, text) = attempt(
            service,
            "exec",
            json!({"workstream_id":owner,
                "code":format!("try {{ text(await tools.{tool}({args})) }} catch (e) {{ text(String(e)) }}")}),
        );
        assert!(text.contains(code), "{tool}: {text}");
    }
}

#[test]
fn claim_tokens() {
    let desk = Desk::new(true);
    let service = &desk.service;
    let message = desk.isolated(1, "assigned", bwrap(json!({"allowCooperativeMode":false})));
    let token = quoted(&message, "claim_token").unwrap();
    assert!(
        Regex::new("^ct_[A-Za-z0-9_-]{43}$")
            .unwrap()
            .is_match(&token)
    );
    let reference = quoted(&message, "workstream").unwrap();
    let status = service.get("/workstreams").to_string();
    assert!(!status.contains(&token) && !status.contains("claimToken"));
    let wrong = format!("ct_{}", "x".repeat(43));
    for given in [None, Some(&wrong)] {
        let mut args = json!({"action":"continue","workstream":reference});
        if let Some(given) = given {
            args["claim_token"] = json!(given);
        }
        let (ok, text) = attempt(service, "workstream", args);
        assert!(!ok && text.contains("invalid_claim_token"), "{text}");
    }
    let (ok, text) = attempt(
        service,
        "workstream",
        json!({"action":"start","workstream":"own","path":"/home"}),
    );
    assert!(!ok && text.contains("workstream_start_disabled"), "{text}");
    let (ok, text) = attempt(
        service,
        "workstream",
        json!({"action":"continue","workstream":reference,"claim_token":token}),
    );
    assert!(ok, "{text}");
}

#[test]
fn launching() {
    let desk = Desk::new(true);
    let service = &desk.service;
    let (status, body) = desk.task("isolated-task", bwrap(json!({})), "0 0 1 1 *");
    assert_eq!(status, 200, "{body}");
    let task = &body["task"]["id"];
    assert!(desk.folders().is_empty());
    let mut seen = Vec::new();
    for order in 1..=2 {
        let chat = format!("chat-run-{order}");
        desk.answer(order, &chat);
        let started = service.post("/recurring-tasks/run", json!({"id":task}));
        let id = started["run"]["id"].as_str().unwrap().to_owned();
        let message = desk.sent(order);
        assert!(quoted(&message, "claim_token").is_some(), "{message}");
        let shown = desk.run(&id);
        assert_eq!(shown["run"]["isolation"]["state"], "active", "{shown}");
        assert_eq!(shown["run"]["isolation"]["enforcement"], "strict");
        assert!(!shown.to_string().contains("claim_token"), "{shown}");
        let root = PathBuf::from(shown["run"]["isolation"]["rootPath"].as_str().unwrap());
        assert!(root.ends_with(&id));
        assert_eq!(
            fs::read_to_string(root.join("workspace/pkg/request.md")).unwrap(),
            "request"
        );
        assert!(!root.join("workspace/pkg/audit-1.md").exists());
        let place = format!("Workspace: {}\n", root.join("workspace").display());
        assert!(message.starts_with(&place), "{message}");
        assert!(!message.contains(home(desk.profile()).to_str().unwrap()));
        let active = shown["evidence"]
            .as_array()
            .unwrap()
            .iter()
            .find(|line| line["source"] == "isolation" && line["to"] == "active")
            .unwrap()
            .clone();
        assert!(active["stageMs"].is_number() && active["at"].is_number());
        let row = desk.row(&format!("run-{}", id.trim_start_matches("sr_")));
        assert_eq!(row["workspace"], row["canonicalWorkspace"]);
        assert_eq!(row["isolation"]["rootPath"], json!(root));
        assert_eq!(row["canonicalWorkspace"], json!(root.join("workspace")));
        seen.push(root);
    }
    assert_ne!(seen[0], seen[1]);
}

#[test]
fn launching_without_sandbox() {
    let dir = offline_profile();
    let profile = dir.path();
    put(&home(profile), "source/request.md", "request");
    put(&home(profile), "reference/item.txt", "item");
    strict(profile);
    sign_in(profile, "alpha");
    let empty = tempfile::tempdir().unwrap();
    let mut command = launch(profile);
    command.env("PATH", empty.path());
    let service = Service::spawn(profile, &mut command);
    let (status, body) = service.reply(
        "/workstreams/start",
        json!({"id":"absent","context":"Work.","isolation":bwrap(json!({}))}),
    );
    assert_eq!(
        (status, &body["error"]),
        (503, &json!("isolation_unavailable"))
    );
    assert!(folders(profile).is_empty());
    let saved = service.reply(
        "/recurring-tasks/set",
        json!({"title":"unsent","schedule":"0 0 1 1 *","prompt":"Work.","target":"new_chat",
            "power":"Instant","isolation":bwrap(json!({}))}),
    );
    assert_eq!(saved.0, 200, "{}", saved.1);
    let started = service.post("/recurring-tasks/run", json!({"id":saved.1["task"]["id"]}));
    let route = format!(
        "/recurring-tasks/run?id={}",
        started["run"]["id"].as_str().unwrap()
    );
    let ended = until(|| {
        let shown = service.get(&route);
        (shown["run"]["status"] == "not_sent").then_some(shown)
    });
    assert_eq!(ended["run"]["reason"], "isolation_unavailable", "{ended}");
    assert_eq!(ended["run"]["isolation"]["state"], "failed");
    assert!(ended["run"]["conversation"].is_null());
    assert!(folders(profile).is_empty());
}

#[test]
fn scheduled_occurrence() {
    let desk = Desk::new(false);
    let (status, body) = desk.task("daily", bwrap(json!({})), "0 0 * * *");
    assert_eq!(status, 200, "{body}");
    desk.answer(1, "chat-daily");
    let day = Local::now().date_naive() + Days::new(1);
    let midnight = day
        .and_time(NaiveTime::MIN)
        .and_local_timezone(Local)
        .earliest()
        .unwrap();
    let ticked = desk.service.post(
        "/recurring-tasks/tick",
        json!({"scheduledAt":midnight.timestamp_millis()}),
    );
    let id = ticked["runs"][0]["run"]
        .as_str()
        .unwrap_or_else(|| panic!("{ticked}"));
    desk.sent(1);
    let shown = desk.run(id);
    let root = PathBuf::from(shown["run"]["isolation"]["rootPath"].as_str().unwrap());
    assert!(root.ends_with(id));
    assert!(root.join("workspace/pkg/request.md").exists());
}

#[test]
fn lifecycle_and_cleanup() {
    let desk = Desk::new(false);
    let service = &desk.service;
    let owner = claim(service, &desk.isolated(1, "finished", bwrap(json!({}))));
    let root = desk.workspace("finished");
    let running = shell(service, &owner, "sleep 2", json!({"yield_time_ms":250}));
    assert!(running["session_id"].is_number(), "{running}");
    let done = |owner: &str, name: &str| {
        attempt(
            service,
            "workstream",
            json!({"action":"done","workstream":name,"workstream_id":owner,"statement":"Finished."}),
        )
    };
    let (ok, text) = done(&owner, "finished");
    assert!(!ok && text.contains("WORKSTREAM_BUSY"), "{text}");
    assert!(root.exists());
    assert_eq!(desk.row("finished")["isolation"]["state"], "active");
    let clean = |id: &str| service.reply("/workstreams/cleanup-isolation", json!({"id":id}));
    assert_eq!(clean("finished").0, 409);
    until(|| done(&owner, "finished").0.then_some(()));
    assert!(!root.parent().unwrap().exists());
    let row = desk.row("finished");
    assert_eq!(row["isolation"]["state"], "cleaned");
    assert!(row["canonicalWorkspace"].is_null());
    let last = desk.evidence("finished").pop().unwrap();
    assert_eq!(last["cause"], "cleanup");
    assert_eq!(last["facts"]["reason"], "claim_done");

    let kept = bwrap(json!({"cleanup":"retain"}));
    let owner = claim(service, &desk.isolated(2, "kept", kept));
    let (ok, text) = done(&owner, "kept");
    assert!(ok, "{text}");
    let root = desk.workspace("kept");
    assert!(root.join("pkg/request.md").exists());
    assert_eq!(desk.row("kept")["isolation"]["state"], "retained");
    for _ in 0..2 {
        let (status, body) = clean("kept");
        assert_eq!((status, &body["state"]), (200, &json!("cleaned")));
        assert!(!root.exists());
    }
    let (status, body) = clean("unknown");
    assert_eq!(
        (status, &body["error"]),
        (404, &json!("workstream_not_found"))
    );
    for line in desk.evidence("kept") {
        assert_eq!(line["source"], "isolation");
        assert!(line["at"].is_number() && line["stageMs"].is_number());
        assert!(line["facts"].is_object());
    }
    let file = desk.profile().join("state/workstreams-evidence.jsonl");
    assert_eq!(
        fs::metadata(file).unwrap().permissions().mode() & 0o777,
        0o600
    );
}

#[test]
fn restart_removes_unowned_directory() {
    let desk = Desk::new(true);
    let kept = bwrap(json!({"cleanup":"retain"}));
    let owner = claim(&desk.service, &desk.isolated(1, "kept", kept));
    call(
        &desk.service.core,
        "workstream",
        json!({"action":"done","workstream":"kept","workstream_id":owner,"statement":"Finished."}),
    );
    let message = desk.isolated(2, "active", bwrap(json!({})));
    let Desk {
        service,
        upstream,
        dir,
        ..
    } = desk;
    drop(service);
    let profile = dir.path();
    put(
        &profile.join("state/isolated-workspaces"),
        "orphan-startup/stale.txt",
        "stale",
    );
    let service = upstream.service(profile);
    let mut left = folders(profile);
    left.sort();
    assert_eq!(left, ["active", "kept"]);
    let kept = row(&service, "kept");
    let place = Path::new(kept["canonicalWorkspace"].as_str().unwrap());
    assert!(place.join("pkg/request.md").exists());
    let reaped = evidence(profile)
        .into_iter()
        .find(|line| line["workstream"] == "orphan-startup")
        .unwrap();
    assert_eq!(reaped["cause"], "startup_reap");
    assert_eq!(reaped["to"], "cleaned");
    assert!(
        reaped["facts"]["rootPath"]
            .as_str()
            .unwrap()
            .ends_with("orphan-startup")
    );
    let owner = claim(&service, &message);
    assert!(
        attempt(
            &service,
            "read",
            json!({"workstream_id":owner,"paths":["pkg/request.md"]}),
        )
        .1
        .contains("request")
    );
}

#[test]
fn cooperative_admission() {
    let desk = Desk::new(false);
    let (status, body) = desk.start("plain", bwrap(json!({"allowCooperativeMode":false})));
    assert_eq!(
        (status, &body["error"]),
        (409, &json!("strict_admission_required"))
    );
    assert!(desk.folders().is_empty());
    let message = desk.isolated(1, "plain", bwrap(json!({})));
    assert!(quoted(&message, "claim_token").is_none());
    let row = desk.row("plain");
    assert_eq!(row["isolation"]["enforcement"], "cooperative");
    assert_eq!(row["isolation"]["state"], "active");
}

#[test]
fn ordinary_beside_isolated() {
    let desk = Desk::new(true);
    let service = &desk.service;
    desk.answer(1, "chat-ordinary");
    let (status, body) = service.reply(
        "/workstreams/start",
        json!({"id":"ordinary","context":"Work.","workspace":"/home/source"}),
    );
    assert_eq!(status, 202, "{body}");
    let ordinary = desk.sent(1);
    let isolated = desk.isolated(2, "isolated", bwrap(json!({})));
    let tokens = [&ordinary, &isolated].map(|text| quoted(text, "claim_token").unwrap());
    assert_ne!(tokens[0], tokens[1]);
    let (ok, text) = attempt(
        service,
        "workstream",
        json!({"action":"continue","workstream":quoted(&ordinary, "workstream"),
            "claim_token":tokens[1]}),
    );
    assert!(!ok && text.contains("invalid_claim_token"), "{text}");
    let row = desk.row("ordinary");
    assert!(row["isolation"].is_null());
    assert_eq!(row["workspace"], json!(home(desk.profile()).join("source")));
    let owner = claim(service, &ordinary);
    let source = home(desk.profile()).join("source/hello.txt");
    let read = shell(
        service,
        &owner,
        &format!("cat '{}'", source.display()),
        json!({"workdir":"/home/source"}),
    );
    assert_eq!(read["output"], "hello from copy");
    let owner = claim(service, &isolated);
    denied(
        service,
        &owner,
        &format!("cat '{}'", source.display()),
        "No such file",
    );
}

#[test]
fn replacement_keeps_workspace() {
    let desk = Desk::new(true);
    let service = &desk.service;
    let message = desk.isolated(1, "replaced", bwrap(json!({"readOnly":false})));
    let first = claim(service, &message);
    let root = desk.workspace("replaced");
    let wrote = shell(service, &first, "echo kept > note.txt", json!({}));
    assert_eq!(wrote["exit_code"], 0, "{wrote}");
    desk.core
        .execute(
            "UPDATE claims SET activity=unixepoch()-121 WHERE token=?",
            [&first],
        )
        .unwrap();
    let second = claim(service, &message);
    assert_ne!(first, second);
    assert_eq!(desk.workspace("replaced"), root);
    assert_eq!(desk.row("replaced")["isolation"]["state"], "active");
    assert_eq!(
        shell(service, &second, "cat note.txt", json!({}))["output"],
        "kept\n"
    );
    let (ok, text) = attempt(
        service,
        "read",
        json!({"workstream_id":first,"paths":["note.txt"]}),
    );
    assert!(!ok && !text.contains("kept"), "{text}");
}

#[test]
fn finished_run() {
    let desk = Desk::new(false);
    let service = &desk.service;
    for (order, cleanup, ended) in [(1, "on_finish", "cleaned"), (2, "retain", "retained")] {
        let isolation = bwrap(json!({"cleanup":cleanup}));
        let (status, body) = desk.task(cleanup, isolation, "0 0 1 1 *");
        assert_eq!(status, 200, "{body}");
        desk.answer(order, &format!("chat-{cleanup}"));
        let started = service.post("/recurring-tasks/run", json!({"id":body["task"]["id"]}));
        let id = started["run"]["id"].as_str().unwrap();
        let last = |shown: &Value| {
            shown["evidence"]
                .as_array()
                .unwrap()
                .iter()
                .rfind(|line| line["source"] == "isolation")
                .unwrap()
                .clone()
        };
        let shown = until(|| {
            let shown = desk.run(id);
            (last(&shown)["to"] == ended).then_some(shown)
        });
        assert_eq!(shown["run"]["isolation"]["state"], ended, "{shown}");
        assert_eq!(shown["run"]["status"], "finished", "{shown}");
        assert_eq!(last(&shown)["facts"]["reason"], cleanup, "{shown}");
        assert_eq!(desk.folders().len(), order - 1);
        if cleanup == "retain" {
            let name = format!("run-{}", id.trim_start_matches("sr_"));
            let (status, body) =
                service.reply("/workstreams/cleanup-isolation", json!({"id":name}));
            assert_eq!((status, &body["cleaned"]), (200, &json!(true)));
            assert_eq!(desk.run(id)["run"]["isolation"]["state"], "cleaned");
            assert_eq!(last(&desk.run(id))["to"], "cleaned");
            assert!(desk.folders().is_empty());
        }
    }
}
