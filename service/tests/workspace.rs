#![cfg(target_os = "linux")]

pub mod common;

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use common::{Service, client, launch, offline_profile, rpc};
use nix::{
    fcntl::{AT_FDCWD, RenameFlags, renameat2},
    sys::signal::{Signal, kill},
    unistd::Pid,
};
use reqwest::blocking::Client;
use serde_json::{Value, json};
use std::{
    fs,
    net::TcpListener,
    os::unix::fs::{MetadataExt, symlink},
    path::Path,
    process::{Child, Command, Stdio},
    sync::atomic::{AtomicBool, Ordering},
    thread::{self, sleep},
    time::{Duration, Instant},
};

struct Server(Child);
impl Drop for Server {
    fn drop(&mut self) {
        let _ = kill(Pid::from_raw(self.0.id() as i32), Signal::SIGTERM);
        self.0.wait().unwrap();
    }
}

#[test]
fn scratch_workspace() {
    for native in [true, false] {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("root");
        let nested = root.join("review");
        fs::create_dir_all(&nested).unwrap();
        assert!(
            Command::new("git")
                .args(["init", "--quiet"])
                .arg(&nested)
                .status()
                .unwrap()
                .success()
        );
        fs::write(root.join("AGENTS.md"), "Scratch instructions\n").unwrap();
        let addr = TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap();
        let trace = dir.path().join("git.trace");
        let mut command = if native {
            Command::new(env!("CARGO_BIN_EXE_cos-service"))
        } else {
            let mut c = Command::new("node");
            c.current_dir("..")
                .args(["--import", "tsx", "src/main/headless.ts"]);
            c
        };
        let mut server = Server(
            command
                .env_remove("COS_TOKEN")
                .env_remove("COS_NATS_URL")
                .env("HOME", dir.path())
                .env("XDG_RUNTIME_DIR", dir.path())
                .env("XDG_CONFIG_HOME", dir.path())
                .env("XDG_DATA_HOME", dir.path())
                .env("COS_DATA_DIR", dir.path())
                .env("COS_ROOT", &root)
                .env("COS_EXTERNAL_URL", format!("http://{addr}"))
                .env("COS_PORT", addr.port().to_string())
                .env("COS_CONTROL_PORT", "0")
                .env("CLF_BRIDGE_PORTS", "0")
                .env("GIT_TRACE2_EVENT", &trace)
                .stdout(Stdio::null())
                .spawn()
                .unwrap(),
        );
        let published = dir.path().join("mcp-url");
        let start = Instant::now();
        while !published.exists() {
            assert!(
                server.0.try_wait().unwrap().is_none() && start.elapsed() < Duration::from_secs(12)
            );
            sleep(Duration::from_millis(20));
        }
        let endpoint = fs::read_to_string(published).unwrap();
        let client = Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(10))
            .build()
            .unwrap();
        let call = |tool: &str, args: Value| {
            let response=client.post(endpoint.trim()).header("Accept","application/json, text/event-stream")
                .header("MCP-Protocol-Version","2025-06-18")
                .json(&json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":tool,"arguments":args}}))
                .send().unwrap().error_for_status().unwrap().text().unwrap();
            let body = response
                .lines()
                .find_map(|s| s.strip_prefix("data: "))
                .unwrap_or(&response);
            let mut value: Value = serde_json::from_str(body).unwrap();
            assert!(value["error"].is_null(), "{value}");
            value["result"].take()
        };
        let setup = call(
            "workstream",
            json!({"action":"start","workstream":"review","path":"/home"}),
        );
        let claim = setup["content"][0]["text"]
            .as_str()
            .unwrap()
            .split_once("Workstream claim: ")
            .unwrap()
            .1
            .split_whitespace()
            .next()
            .unwrap();
        let read = call("read", json!({"workstream_id":claim,"paths":["AGENTS.md"]}));
        assert!(
            read["content"][0]["text"]
                .as_str()
                .unwrap()
                .contains("Scratch instructions")
        );
        for (wd, expected) in [(".", &root), ("review", &nested)] {
            let result = call(
                "exec_command",
                json!({"cmd":"sleep 0.6 && pwd","workstream_id":claim,"workdir":wd,"yield_time_ms":250,"login":false}),
            );
            assert_ne!(result["isError"], true, "{wd}: {result}");
            let id = result["structuredContent"]["session_id"]
                .as_i64()
                .expect("running terminal");
            let deadline = Instant::now() + Duration::from_secs(5);
            let mut output = String::new();
            loop {
                let remaining = deadline
                    .saturating_duration_since(Instant::now())
                    .as_millis();
                assert!(remaining > 0, "session {id} still running in {wd}");
                let poll = call(
                    "write_stdin",
                    json!({"workstream_id":claim,"session_id":id,"chars":"","yield_time_ms":remaining}),
                );
                assert_ne!(poll["isError"], true, "{poll}");
                let result = &poll["structuredContent"];
                output.push_str(result["output"].as_str().unwrap());
                if !result["exit_code"].is_null() {
                    assert_eq!(result["exit_code"], 0, "{poll}");
                    break;
                }
                assert_eq!(result["session_id"], id, "{poll}");
            }
            assert_eq!(output.trim(), expected.to_str().unwrap());
        }
        eprintln!("native={native} scratch and nested checkout completed");
        for (token, path) in [(claim, ".."), ("invalid", ".")] {
            let denied = call(
                "exec_command",
                json!({"workstream_id":token,"workdir":path,"cmd":"touch refused","login":false}),
            );
            assert_eq!(denied["isError"], true, "{denied}");
        }
        assert!(!dir.path().join("refused").exists() && !root.join("refused").exists());
        if !native {
            let patch = call(
                "apply_patch",
                json!({"workstream_id":claim,"patch":"*** Begin Patch\n*** Add File: review/sample.rs\n+fn sample() {}\n*** End Patch"}),
            );
            assert_ne!(patch["isError"], true, "{patch}");
            assert_eq!(
                fs::read_to_string(nested.join("sample.rs")).unwrap(),
                "fn sample() {}\n"
            );
        }
        assert!(
            !trace.exists(),
            "unexpected Git invocation: {}",
            fs::read_to_string(trace).unwrap()
        );
        assert!(!root.join(".git").exists());
    }
}

fn boot(profile: &Path) -> Service {
    Service::spawn(profile, &mut launch(profile))
}

fn share(service: &Service, name: &str, path: &Path) {
    service.post("/roots/add", json!({"name":name,"path":path}));
}

fn invoke(service: &Service, tool: &str, args: Value) -> Result<Value, String> {
    let result = rpc(
        &service.core,
        "tools/call",
        json!({"name":tool,"arguments":args}),
    );
    if result["isError"] == true {
        return Err(result["content"][0]["text"].as_str().unwrap().to_owned());
    }
    Ok(result)
}

fn register(service: &Service, name: &str, path: &str) -> Result<String, String> {
    invoke(
        service,
        "workstream",
        json!({"action":"start","workstream":name,"path":path}),
    )
    .map(|result| {
        result["structuredContent"]["workstream_id"]
            .as_str()
            .unwrap()
            .to_owned()
    })
}

fn read(service: &Service, claim: &str, path: &str) -> Result<String, String> {
    invoke(
        service,
        "read",
        json!({"workstream_id":claim,"paths":[path]}),
    )
    .map(|result| result["content"][0]["text"].as_str().unwrap().to_owned())
}

fn numbered(path: &str, line: &str) -> String {
    format!("{path} ({} bytes)\n1: {line}\n1 lines.\n", line.len() + 1)
}

fn run(service: &Service, claim: &str, cwd: &str, cmd: &str) -> Result<Value, String> {
    invoke(
        service,
        "exec_command",
        json!({"workstream_id":claim,"workdir":cwd,"cmd":cmd,"login":false,"shell":"bash"}),
    )
    .map(|result| result["structuredContent"].clone())
}

fn working_directories(service: &Service, claim: &str, cwd: &str, expected: &Path) {
    let actual = fs::metadata(expected).unwrap();
    for tty in [false, true] {
        let started = invoke(
            service,
            "exec_command",
            json!({"workstream_id":claim,"workdir":cwd,"tty":tty,"login":false,"shell":"bash",
                "cmd":"sleep 2 & echo $$ $! .; wait","yield_time_ms":1000}),
        )
        .unwrap()["structuredContent"]
            .clone();
        assert_eq!(started["status"], "running", "{started}");
        let output = started["output"].as_str().unwrap();
        let pids: Vec<&str> = output.split_whitespace().take(2).collect();
        assert_eq!(pids.len(), 2, "{started}");
        for pid in pids {
            let observed = Path::new("/proc").join(pid).join("cwd");
            assert_eq!(fs::read_link(&observed).unwrap(), expected);
            let directory = fs::metadata(observed).unwrap();
            assert_eq!(
                (directory.dev(), directory.ino()),
                (actual.dev(), actual.ino())
            );
        }
        let finished = invoke(
            service,
            "write_stdin",
            json!({"workstream_id":claim,"session_id":started["session_id"],"yield_time_ms":5000}),
        )
        .unwrap();
        assert_eq!(finished["structuredContent"]["exit_code"], 0, "{finished}");
    }
}

fn workspace_of(service: &Service, name: &str) -> Value {
    service.get("/workstreams")["workstreams"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entry| entry["id"] == name)
        .unwrap()["workspace"]
        .clone()
}

fn read_only(service: &Service, enabled: bool) {
    let base = service.get("/state")["config"].clone();
    service.post(
        "/settings",
        json!({"base":base,"patch":{"readOnly":enabled}}),
    );
}

#[test]
fn relocated_checkout() {
    let dir = offline_profile();
    let profile = dir.path();
    let folders = tempfile::tempdir().unwrap();
    let area = folders.path().canonicalize().unwrap();
    let (checkouts, storage) = (area.join("checkouts"), area.join("storage"));
    let (logical, moved) = (checkouts.join("project"), storage.join("project"));
    fs::create_dir_all(logical.join("nested")).unwrap();
    fs::create_dir_all(storage.join("other")).unwrap();
    fs::write(logical.join("AGENTS.md"), "Project instructions\n").unwrap();
    fs::write(logical.join("nested/notes"), "relocated contents\n").unwrap();
    fs::write(storage.join("other/AGENTS.md"), "Other instructions\n").unwrap();
    fs::write(profile.join("workspace/unrelated"), "unrelated contents\n").unwrap();
    symlink(&moved, area.join("alias")).unwrap();
    let mut service = boot(profile);
    share(&service, "checkouts", &checkouts);
    share(&service, "storage", &storage);
    let request = json!({"action":"start","workstream":"worker","path":"/checkouts/project",
        "registration_key":URL_SAFE_NO_PAD.encode(rand::random::<[u8; 32]>())});
    let registered =
        invoke(&service, "workstream", request.clone()).unwrap()["structuredContent"].clone();
    let claim = registered["workstream_id"].as_str().unwrap();
    let unrelated = register(&service, "unrelated", "/home").unwrap();
    let notes = numbered("nested/notes", "relocated contents");
    assert_eq!(read(&service, claim, "nested/notes").unwrap(), notes);

    fs::rename(&logical, &moved).unwrap();
    symlink(&moved, &logical).unwrap();
    assert_eq!(read(&service, claim, "nested/notes").unwrap(), notes);
    for base in [
        "/checkouts/project",
        "/storage/project",
        logical.to_str().unwrap(),
        moved.to_str().unwrap(),
        area.join("alias").to_str().unwrap(),
    ] {
        let path = format!("{base}/nested/notes");
        assert_eq!(
            read(&service, claim, &path).unwrap(),
            numbered(&path, "relocated contents")
        );
    }
    let listing = read(&service, claim, ".").unwrap();
    let mut listed: Vec<&str> = listing.lines().skip(1).collect();
    listed.sort_unstable();
    assert_eq!(listed, ["AGENTS.md", "nested"]);
    assert_eq!(
        read(&service, claim, "AGENTS.md").unwrap(),
        numbered("AGENTS.md", "Project instructions")
    );
    working_directories(&service, claim, ".", &moved);
    working_directories(&service, claim, "nested", &moved.join("nested"));
    let created = run(&service, claim, ".", "printf 'made here\\n' > created").unwrap();
    assert_eq!(created["exit_code"], 0, "{created}");
    assert_eq!(
        fs::read_to_string(moved.join("created")).unwrap(),
        "made here\n"
    );
    assert_eq!(
        read(&service, claim, "created").unwrap(),
        numbered("created", "made here")
    );
    assert_eq!(
        invoke(&service, "workstream", request).unwrap()["structuredContent"],
        registered
    );
    register(&service, "successor", "/checkouts/project").unwrap();
    for name in ["worker", "successor"] {
        assert_eq!(workspace_of(&service, name), json!(logical));
    }

    let archived = storage.join("archive/project");
    fs::create_dir(storage.join("archive")).unwrap();
    fs::rename(&moved, &archived).unwrap();
    fs::remove_file(&logical).unwrap();
    symlink(&archived, &logical).unwrap();
    drop(service);
    service = boot(profile);
    assert_eq!(workspace_of(&service, "worker"), json!(logical));
    assert_eq!(read(&service, claim, "nested/notes").unwrap(), notes);
    read(&service, claim, "AGENTS.md").unwrap();
    working_directories(&service, claim, ".", &archived);

    fs::remove_file(&logical).unwrap();
    symlink(storage.join("other"), &logical).unwrap();
    run(&service, claim, ".", "touch unread").unwrap_err();
    assert!(!storage.join("other/unread").exists());
    assert_eq!(
        read(&service, claim, "AGENTS.md").unwrap(),
        numbered("AGENTS.md", "Other instructions")
    );
    working_directories(&service, claim, ".", &storage.join("other"));

    read_only(&service, true);
    run(&service, claim, ".", "touch readonly").unwrap_err();
    assert!(!storage.join("other/readonly").exists());
    assert_eq!(
        read(&service, claim, "AGENTS.md").unwrap(),
        numbered("AGENTS.md", "Other instructions")
    );
    read_only(&service, false);

    fs::remove_file(&logical).unwrap();
    read(&service, claim, "AGENTS.md").unwrap_err();
    read(&service, claim, "/storage/other/AGENTS.md").unwrap_err();
    run(&service, claim, "/storage/other", "touch missing").unwrap_err();
    assert!(!storage.join("other/missing").exists());
    symlink(&archived, &logical).unwrap();
    assert_eq!(read(&service, claim, "nested/notes").unwrap(), notes);

    invoke(
        &service,
        "workstream",
        json!({"action":"done","workstream":"worker","workstream_id":claim}),
    )
    .unwrap();
    read(&service, claim, "nested/notes").unwrap_err();
    run(&service, claim, ".", "touch stale").unwrap_err();
    assert!(!archived.join("stale").exists());
    assert_eq!(
        read(&service, &unrelated, "unrelated").unwrap(),
        numbered("unrelated", "unrelated contents")
    );
}

#[test]
fn overlapping_folders() {
    for parent_first in [false, true] {
        let dir = offline_profile();
        let profile = dir.path();
        let folders = tempfile::tempdir().unwrap();
        let area = folders.path().canonicalize().unwrap();
        let (parent, outside) = (area.join("parent"), area.join("outside"));
        let child = parent.join("child");
        fs::create_dir_all(&child).unwrap();
        fs::create_dir_all(parent.join("sibling")).unwrap();
        fs::create_dir(&outside).unwrap();
        for (folder, line) in [
            (&child, "child contents\n"),
            (&parent.join("sibling"), "sibling contents\n"),
            (&outside, "outside contents\n"),
        ] {
            fs::write(folder.join("file"), line).unwrap();
        }
        let mut grants = [("child", &child), ("parent", &parent)];
        if parent_first {
            grants.reverse();
        }
        let service = boot(profile);
        for (name, path) in grants {
            share(&service, name, path);
        }
        let expected = json!([
            {"name":"home","path":profile.join("workspace").canonicalize().unwrap()},
            {"name":grants[0].0,"path":grants[0].1},
            {"name":grants[1].0,"path":grants[1].1}
        ]);
        assert_eq!(service.get("/state")["config"]["roots"], expected);
        drop(service);
        let service = boot(profile);
        assert_eq!(service.get("/state")["config"]["roots"], expected);
        let claim = register(&service, "worker", "/child").unwrap();
        for path in ["file", "/child/file", "/parent/child/file"] {
            assert_eq!(
                read(&service, &claim, path).unwrap(),
                numbered(path, "child contents")
            );
        }
        let sibling = "/parent/sibling/file";
        assert_eq!(
            read(&service, &claim, sibling).unwrap(),
            numbered(sibling, "sibling contents")
        );

        service.post("/roots/remove", json!({"name":"child"}));
        read(&service, &claim, "/child/file").unwrap_err();
        assert_eq!(
            read(&service, &claim, "file").unwrap(),
            numbered("file", "child contents")
        );
        working_directories(&service, &claim, ".", &child);
        share(&service, "child", &child);
        service.post("/roots/remove", json!({"name":"parent"}));
        read(&service, &claim, sibling).unwrap_err();
        read(
            &service,
            &claim,
            parent.join("sibling/file").to_str().unwrap(),
        )
        .unwrap_err();
        assert_eq!(
            read(&service, &claim, "file").unwrap(),
            numbered("file", "child contents")
        );

        fs::rename(&child, parent.join("moved")).unwrap();
        symlink(&outside, &child).unwrap();
        read(&service, &claim, "file").unwrap_err();
        read(&service, &claim, "/child/file").unwrap_err();
        run(&service, &claim, ".", "touch substituted").unwrap_err();
        assert!(!outside.join("substituted").exists());
        fs::remove_file(&child).unwrap();
        symlink(parent.join("moved"), &child).unwrap();
        read(&service, &claim, "file").unwrap_err();
        share(&service, "parent", &parent);
        for path in ["file", "/child/file", "/parent/moved/file"] {
            assert_eq!(
                read(&service, &claim, path).unwrap(),
                numbered(path, "child contents")
            );
        }
        service.post("/roots/remove", json!({"name":"parent"}));
        service.post("/roots/remove", json!({"name":"child"}));
        read(&service, &claim, "file").unwrap_err();
        run(&service, &claim, ".", "touch revoked").unwrap_err();
        assert!(!parent.join("moved/revoked").exists());
    }
}

#[test]
fn outside_destinations() {
    let dir = offline_profile();
    let profile = dir.path();
    let folders = tempfile::tempdir().unwrap();
    let outside = folders.path().canonicalize().unwrap();
    let root = profile.join("workspace").canonicalize().unwrap();
    fs::write(outside.join("data"), "outside contents\n").unwrap();
    fs::write(outside.join("private-name"), "outside contents\n").unwrap();
    fs::write(root.join("data"), "inside contents\n").unwrap();
    symlink(&outside, root.join("escape")).unwrap();
    symlink(outside.join("data"), root.join("file")).unwrap();
    symlink(outside.join("absent"), root.join("dangling")).unwrap();
    symlink(root.join("absent"), root.join("unfinished")).unwrap();
    let service = boot(profile);
    let claim = register(&service, "worker", "/home").unwrap();
    let native = outside.to_str().unwrap();
    let traversal = format!("{}/../data", root.display());
    let direct = format!("{native}/data");
    for path in [
        "escape",
        "escape/data",
        "/home/escape/data",
        "file",
        "dangling",
        "unfinished",
        "../data",
        "/home/../data",
        traversal.as_str(),
        native,
        direct.as_str(),
    ] {
        let refusal = read(&service, &claim, path).unwrap_err();
        for hidden in ["outside contents", "private-name", native] {
            assert!(!refusal.contains(hidden), "{path}: {refusal}");
        }
    }
    assert_eq!(
        read(&service, &claim, "escape/data").unwrap_err(),
        read(&service, &claim, "escape/absent").unwrap_err()
    );
    for path in ["escape", "dangling", "..", native] {
        run(&service, &claim, path, "touch escaped").unwrap_err();
    }
    for path in ["/home/escape", "/home/dangling", "/home/..", native] {
        register(&service, "outsider", path).unwrap_err();
    }
    assert!(!outside.join("absent").exists());
    assert!(!outside.join("escaped").exists() && !root.join("escaped").exists());
    fs::write(root.join("absent"), "now present\n").unwrap();
    assert_eq!(
        read(&service, &claim, "unfinished").unwrap(),
        numbered("unfinished", "now present")
    );

    fs::create_dir(root.join("live")).unwrap();
    fs::write(root.join("live/data"), "inside contents\n").unwrap();
    symlink(&outside, root.join("spare")).unwrap();
    let finished = AtomicBool::new(false);
    thread::scope(|scope| {
        scope.spawn(|| {
            while !finished.load(Ordering::Relaxed) {
                renameat2(
                    AT_FDCWD,
                    &root.join("live"),
                    AT_FDCWD,
                    &root.join("spare"),
                    RenameFlags::RENAME_EXCHANGE,
                )
                .unwrap();
            }
        });
        let http = client();
        let deadline = Instant::now() + Duration::from_secs(5);
        let (mut allowed, mut refused, mut disclosed) = (0, 0, Vec::new());
        while Instant::now() < deadline {
            for path in ["live/data", "live"] {
                let body = http
                    .post(&service.core)
                    .header("Accept", "application/json, text/event-stream")
                    .header("MCP-Protocol-Version", "2025-06-18")
                    .json(
                        &json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{
                        "name":"read","arguments":{"workstream_id":claim,"paths":[path]}}}),
                    )
                    .send()
                    .unwrap()
                    .text()
                    .unwrap();
                let reply: Value = serde_json::from_str(&body).unwrap();
                if reply["result"]["isError"] == true {
                    refused += 1;
                } else {
                    allowed += 1;
                }
                if body.contains("outside contents") || body.contains("private-name") {
                    disclosed.push(body);
                }
            }
        }
        finished.store(true, Ordering::Relaxed);
        eprintln!(
            "retargeting: {allowed} allowed, {refused} refused, {} disclosed",
            disclosed.len()
        );
        assert!(allowed > 0 && refused > 0);
        assert!(disclosed.is_empty(), "{}", disclosed[0]);
    });
    assert_eq!(
        read(&service, &claim, "data").unwrap(),
        numbered("data", "inside contents")
    );
}
