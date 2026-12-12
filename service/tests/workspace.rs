#![cfg(target_os = "linux")]

use nix::{
    sys::signal::{Signal, kill},
    unistd::Pid,
};
use reqwest::blocking::Client;
use serde_json::{Value, json};
use std::{
    fs,
    net::TcpListener,
    process::{Child, Command, Stdio},
    thread::sleep,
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
                let remaining = deadline.saturating_duration_since(Instant::now()).as_millis();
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
