pub mod common;

use common::*;
use serde_json::{Value, json};

fn grant(svc: &Service, capabilities: Value) {
    let base = svc.get("/state")["config"].clone();
    svc.post(
        "/settings",
        json!({"base":base,"patch":{"capabilities":capabilities}}),
    );
}

fn claim(svc: &Service) -> String {
    let started = call(
        &svc.core,
        "workstream",
        json!({"action":"start","workstream":"worker","path":"/home"}),
    );
    started["workstream_id"].as_str().unwrap().to_owned()
}

fn listed(url: &str) -> Vec<String> {
    rpc(url, "tools/list", json!({}))["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|tool| tool["name"].as_str().unwrap().to_owned())
        .collect()
}

#[cfg(not(windows))]
#[test]
fn desktop_tools_are_absent() {
    let dir = offline_profile();
    let svc = Service::spawn(dir.path(), &mut launch(dir.path()));
    grant(
        &svc,
        json!({"screen":true,"control":true,"clipboardRead":true,"clipboardWrite":true}),
    );
    let claim = claim(&svc);
    let tools = listed(&svc.core);
    assert!(tools.contains(&"read".to_owned()), "{tools:?}");
    for (name, arguments) in [
        ("observe", json!({"workstream_id":claim})),
        (
            "computer",
            json!({"workstream_id":claim,"actions":[{"type":"read_clipboard"}]}),
        ),
    ] {
        assert!(!tools.contains(&name.to_owned()), "{tools:?}");
        let request = json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":name,"arguments":arguments}});
        let answer: Value = send(&svc.core, request).json().unwrap();
        assert_eq!(answer["error"]["message"], "tool not found", "{answer}");
        assert!(answer["result"].is_null(), "{answer}");
    }
    let desktop = svc.core.replace("/mcp/core/", "/mcp/desktop/");
    let listing = json!({"jsonrpc":"2.0","id":1,"method":"tools/list"});
    assert_eq!(send(&desktop, listing).status(), 404);
    assert!(!dir.path().join("desktop-mcp-url").exists());
}

#[cfg(windows)]
mod desktop {
    use super::*;
    use base64::{Engine, engine::general_purpose::STANDARD};
    use std::{
        fs,
        path::{Path, PathBuf},
        process::{Child, Command, Stdio},
        thread::sleep,
        time::{Duration, Instant},
    };

    const SPECIMEN: &str = r"
Add-Type -AssemblyName System.Windows.Forms
$form = New-Object System.Windows.Forms.Form
$form.Text = $env:SPECIMEN_TITLE
$form.StartPosition = 'Manual'
$form.SetBounds(120, 120, 480, 240)
$box = New-Object System.Windows.Forms.TextBox
$box.AccessibleName = 'Specimen'
$box.Dock = 'Top'
$form.Controls.Add($box)
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 50
$timer.Add_Tick({
  if ([System.IO.File]::Exists($env:SPECIMEN_MOVE)) {
    $form.Left += 60
    [System.IO.File]::Delete($env:SPECIMEN_MOVE)
  }
})
$timer.Start()
[void]$form.ShowDialog()
";

    struct Specimen {
        process: Child,
        title: String,
        flag: PathBuf,
    }

    impl Specimen {
        fn open(dir: &Path) -> Self {
            let title = format!("Specimen {}", uuid::Uuid::new_v4());
            let flag = dir.join("move");
            let process = Command::new("powershell.exe")
                .args(["-NoProfile", "-STA", "-Command", SPECIMEN])
                .env("SPECIMEN_TITLE", &title)
                .env("SPECIMEN_MOVE", &flag)
                .stdin(Stdio::null())
                .spawn()
                .unwrap();
            Self {
                process,
                title,
                flag,
            }
        }

        fn shift(&self) {
            fs::write(&self.flag, "").unwrap();
            let started = Instant::now();
            while self.flag.exists() {
                assert!(
                    started.elapsed() < Duration::from_secs(5),
                    "the window did not move"
                );
                sleep(Duration::from_millis(20));
            }
        }
    }

    impl Drop for Specimen {
        fn drop(&mut self) {
            let _ = self.process.kill();
            let _ = self.process.wait();
        }
    }

    struct Tools {
        url: String,
        claim: String,
    }

    impl Tools {
        fn run(&self, name: &str, mut arguments: Value) -> Value {
            arguments["workstream_id"] = json!(self.claim);
            let body = json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":name,"arguments":arguments}});
            let response = reqwest::blocking::Client::builder()
                .timeout(Duration::from_secs(40))
                .no_proxy()
                .build()
                .unwrap()
                .post(&self.url)
                .header("Accept", "application/json, text/event-stream")
                .header("MCP-Protocol-Version", "2025-06-18")
                .json(&body)
                .send()
                .unwrap();
            let status = response.status();
            let body = response.text().unwrap();
            let answer: Value =
                serde_json::from_str(&body).unwrap_or_else(|_| panic!("{name}: {status} {body}"));
            assert!(answer["error"].is_null(), "{answer}");
            answer["result"].clone()
        }

        fn succeed(&self, name: &str, arguments: Value) -> (String, Value) {
            let result = self.run(name, arguments);
            assert_ne!(result["isError"], true, "{result}");
            (text(&result), result)
        }

        fn refuse(&self, name: &str, arguments: Value, cause: &str) {
            let result = self.run(name, arguments);
            assert_eq!(result["isError"], true, "{result}");
            assert!(text(&result).contains(cause), "{result}");
        }

        fn act(&self, actions: Value) -> String {
            self.succeed("computer", json!({"actions":actions})).0
        }

        fn clipboard(&self) -> String {
            clipped(&self.act(json!([{"type":"read_clipboard"}])))
        }

        fn typed(&self, reference: &str) -> String {
            clipped(&self.act(json!([
                {"type":"click_ref","ref":reference},
                {"type":"keypress","keys":["home"]},
                {"type":"keypress","keys":["shift","end"]},
                {"type":"keypress","keys":["ctrl","c"]},
                {"type":"wait","ms":300},
                {"type":"read_clipboard"}
            ])))
        }
    }

    fn text(result: &Value) -> String {
        result["content"][0]["text"].as_str().unwrap().to_owned()
    }

    fn clipped(reply: &str) -> String {
        let value = reply
            .lines()
            .find_map(|line| line.strip_prefix("Clipboard read 1: "))
            .unwrap_or_else(|| panic!("no clipboard text: {reply}"));
        serde_json::from_str(value).unwrap_or_else(|_| panic!("{reply}"))
    }

    fn field(reply: &str, name: &str) -> u64 {
        reply
            .lines()
            .find_map(|line| line.strip_prefix(name))
            .and_then(|rest| rest.split_whitespace().next())
            .unwrap_or_else(|| panic!("no {name} {reply}"))
            .parse()
            .unwrap()
    }

    fn reference(reply: &str) -> String {
        reply
            .lines()
            .find(|line| line.contains("Edit \"Specimen\""))
            .and_then(|line| line.split_whitespace().next())
            .unwrap_or_else(|| panic!("no text box: {reply}"))
            .to_owned()
    }

    #[test]
    fn tools_drive_a_disposable_window() {
        let dir = offline_profile();
        let svc = Service::spawn(dir.path(), &mut launch(dir.path()));
        grant(
            &svc,
            json!({"screen":true,"control":true,"clipboardRead":true,"clipboardWrite":true}),
        );
        let url = fs::read_to_string(dir.path().join("desktop-mcp-url")).unwrap();
        let tools = Tools {
            url: url.trim().to_owned(),
            claim: claim(&svc),
        };
        assert_eq!(listed(&tools.url), ["computer", "observe"]);
        let core = listed(&svc.core);
        assert!(!core.contains(&"observe".to_owned()), "{core:?}");
        assert!(!core.contains(&"computer".to_owned()), "{core:?}");

        let specimen = Specimen::open(dir.path());
        let (seen, picture) = tools.succeed(
            "observe",
            json!({"wait_for":specimen.title,"timeout_ms":20000}),
        );
        let window = field(&seen, "window: ");
        let frame = field(&seen, "frame: ");
        let edit = reference(&seen);
        let image = &picture["content"][1];
        assert_eq!(image["mimeType"], "image/png");
        let png = STANDARD.decode(image["data"].as_str().unwrap()).unwrap();
        assert!(png.starts_with(b"\x89PNG\r\n\x1a\n"));

        let (windows, _) =
            tools.succeed("observe", json!({"what":"windows","match":specimen.title}));
        assert!(
            windows
                .lines()
                .any(|line| line.starts_with(&format!("{window}  "))
                    && line.ends_with(&specimen.title)),
            "{windows}"
        );

        tools.act(json!([{"type":"set_value","ref":edit,"text":"set by reference"}]));
        assert_eq!(tools.typed(&edit), "set by reference");
        tools.act(json!([
            {"type":"click_ref","ref":edit},
            {"type":"keypress","keys":["home"]},
            {"type":"keypress","keys":["shift","end"]},
            {"type":"type","text":"é界 typed"}
        ]));
        assert_eq!(tools.typed(&edit), "é界 typed");

        let unique = format!("clipboard é {}", uuid::Uuid::new_v4());
        tools.act(json!([{"type":"write_clipboard","text":unique}]));
        assert_eq!(tools.clipboard(), unique);

        specimen.shift();
        tools.refuse(
            "computer",
            json!({"frameId":frame,"actions":[
                {"type":"click","x":20,"y":50},
                {"type":"type","text":"after the move"}
            ]}),
            "STALE_FRAME",
        );
        assert_eq!(tools.typed(&edit), "é界 typed");
        tools.act(json!([{"type":"write_clipboard","text":unique}]));

        let set = json!({"type":"set_value","ref":edit,"text":"refused"});
        let read = json!({"type":"read_clipboard"});
        let write = json!({"type":"write_clipboard","text":"refused"});
        for (capability, name, arguments) in [
            (
                "screen",
                "observe",
                json!({"window":window,"what":"window"}),
            ),
            (
                "screen",
                "computer",
                json!({"actions":[set,write],"captureAfter":true}),
            ),
            ("control", "computer", json!({"actions":[write,set]})),
            ("clipboardRead", "computer", json!({"actions":[set,read]})),
            ("clipboardWrite", "computer", json!({"actions":[set,write]})),
        ] {
            grant(&svc, json!({capability:false}));
            tools.refuse(
                name,
                arguments,
                &format!("TOOL_DISABLED: {capability} is disabled."),
            );
            grant(&svc, json!({capability:true}));
            assert_eq!(tools.clipboard(), unique, "{capability}");
            assert_eq!(tools.typed(&edit), "é界 typed", "{capability}");
            tools.act(json!([{"type":"write_clipboard","text":unique}]));
        }
    }
}
