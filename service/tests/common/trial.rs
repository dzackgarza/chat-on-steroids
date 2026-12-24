use super::{
    common::{self, Service},
    tunnel::Tunnel,
    upstream::{Chats, just, within},
};
use rusqlite::{Connection, OpenFlags};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, DirBuilder, OpenOptions},
    io::Write,
    os::unix::fs::{DirBuilderExt, OpenOptionsExt},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    thread::sleep,
    time::Duration,
};

const PROFILES: [&str; 2] = ["a", "b"];

fn private(path: &Path) {
    DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(path)
        .unwrap();
}

fn ledger(profile: &Path) -> Option<Connection> {
    let path = profile.join("state/core.sqlite");
    path.exists()
        .then(|| Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap())
}

fn receipts(profile: &Path, after: i64) -> Vec<(i64, Value)> {
    let Some(db) = ledger(profile) else {
        return Vec::new();
    };
    let mut query = db
        .prepare("select rowid,receipt from chat_operations where rowid>? order by rowid")
        .unwrap();
    query
        .query_map([after], |row| Ok((row.get(0)?, row.get::<_, String>(1)?)))
        .unwrap()
        .map(|row| {
            let (id, receipt) = row.unwrap();
            (id, serde_json::from_str(&receipt).unwrap())
        })
        .collect()
}

pub struct Trial {
    root: PathBuf,
}

impl Trial {
    pub fn open() -> Self {
        let inputs = Command::new("just")
            .current_dir(env!("CARGO_MANIFEST_DIR"))
            .args(["_chat-inputs", "recovery"])
            .output()
            .unwrap();
        assert!(inputs.status.success());
        let digest = format!("{:x}", Sha256::digest(&inputs.stdout));
        let root = dirs::state_dir()
            .unwrap()
            .join("chat-on-steroids/live-recovery")
            .join(&digest[..16]);
        private(&root);
        eprintln!("Private records {}", root.display());
        Self { root }
    }

    pub fn party(&self, name: &str) -> Party {
        let profile = self.root.join(name);
        private(&profile.join("workspace"));
        fs::write(profile.join("sessions"), "not a history directory").unwrap();
        let tunnel = Tunnel::open(
            std::env::var("HTTPS_PROXY")
                .ok()
                .map(|url| url.replace("http://", "")),
        );
        let scratch = tempfile::tempdir().unwrap();
        let service = Some(serve(&profile, &tunnel, scratch.path()));
        let models = Chats::open(&profile).get("account?list=models");
        assert!(models["error"].is_null(), "{models}");
        Party {
            profile,
            tunnel,
            scratch,
            service,
        }
    }

    fn journal(&self) -> Vec<Value> {
        fs::read_to_string(self.root.join("journal"))
            .unwrap_or_default()
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect()
    }

    fn note(&self, line: &Value) {
        let mut file = OpenOptions::new()
            .create(true)
            .append(true)
            .mode(0o600)
            .open(self.root.join("journal"))
            .unwrap();
        writeln!(file, "{line}").unwrap();
        file.sync_all().unwrap();
    }

    pub fn done(&self, step: &str) -> Option<Value> {
        self.journal()
            .into_iter()
            .find(|line| line["step"] == step && line["phase"] == "end")
            .map(|line| line["facts"].clone())
    }

    pub fn step(&self, step: &str, act: impl FnOnce() -> Value) -> Value {
        let retained = self.done(step);
        let kept = retained.is_some();
        let facts = retained.unwrap_or_else(|| {
            let begun = self
                .journal()
                .into_iter()
                .rfind(|line| line["step"] == step && line["phase"] == "begin");
            if let Some(begun) = begun {
                for name in PROFILES {
                    for (_, receipt) in receipts(
                        &self.root.join(name),
                        begun["after"][name].as_i64().unwrap(),
                    ) {
                        assert!(
                            matches!(receipt["state"].as_str(), Some("notSent" | "refused")),
                            "Step {step} made a send before. It is not sent again: {receipt}"
                        );
                    }
                }
            }
            let after: serde_json::Map<String, Value> = PROFILES
                .iter()
                .map(|name| {
                    let last = receipts(&self.root.join(name), 0).pop();
                    ((*name).to_owned(), json!(last.map_or(0, |(id, _)| id)))
                })
                .collect();
            self.note(&json!({"step":step,"phase":"begin","after":after}));
            let facts = act();
            self.note(&json!({"step":step,"phase":"end","facts":facts}));
            facts
        });
        eprintln!(
            "Step {step}{}: {}",
            if kept { ", retained" } else { "" },
            facts.to_string().chars().take(6000).collect::<String>()
        );
        facts
    }

    pub fn read(&self, chats: &[&str]) -> Value {
        let mut answers = self.fetch(chats);
        for _ in chats {
            let Some(pause) = answers
                .iter()
                .find(|answer| answer["status"] == 429)
                .and_then(|answer| answer["retryAfter"].as_u64())
            else {
                break;
            };
            sleep(Duration::from_secs(pause));
            let (places, left): (Vec<usize>, Vec<&str>) = chats
                .iter()
                .enumerate()
                .filter(|(place, _)| answers[*place]["status"] != 200)
                .unzip();
            for (place, answer) in places.into_iter().zip(self.fetch(&left)) {
                answers[place] = answer;
            }
        }
        answers.into()
    }

    fn fetch(&self, chats: &[&str]) -> Vec<Value> {
        let requests: Vec<Value> = chats
            .iter()
            .map(|chat| json!({"method":"GET","path":format!("/backend-api/conversation/{chat}")}))
            .collect();
        let input = json!({"trigger":"live recovery check","parallel":1,"stopAt429":true,
            "requests":requests});
        let answers = self.script(&["scripts/chat-backend.ts"], &input.to_string());
        answers.as_array().unwrap().clone()
    }

    pub fn attach(&self, name: &str, text: &str) -> Value {
        let program = r#"
            import { azurePut, uploadFile } from "./src/main/browser-chat/upload.ts";
            import { openTransport, sessionPath } from "./src/main/browser-chat/transport.ts";
            import { text } from "node:stream/consumers";
            const file = JSON.parse(await text(process.stdin));
            const backend = openTransport(sessionPath(), () => {});
            const answer = await uploadFile(backend, azurePut,
                { name: file.name, mime: "text/plain", bytes: new TextEncoder().encode(file.text) }, {});
            process.stdout.write(JSON.stringify(answer));
        "#;
        let answer = self.script(
            &["--input-type=module", "-e", program],
            &json!({"name":name,"text":text}).to_string(),
        );
        assert_eq!(answer["ok"], true, "{answer}");
        answer["attachment"].clone()
    }

    fn script(&self, arguments: &[&str], input: &str) -> Value {
        let mut process = Command::new("node")
            .current_dir(Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap())
            .env("XDG_DATA_HOME", self.root.join("reader"))
            .args(["--import", "tsx"])
            .args(arguments)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        process
            .stdin
            .take()
            .unwrap()
            .write_all(input.as_bytes())
            .unwrap();
        let output = process.wait_with_output().unwrap();
        assert!(output.status.success());
        serde_json::from_slice(&output.stdout).unwrap()
    }

    pub fn totals(&self) -> Value {
        PROFILES
            .iter()
            .filter_map(|name| {
                let db = ledger(&self.root.join(name))?;
                let counts: String = db
                    .query_row(
                        "select json_group_object(class,n) from
                            (select class,count(*) as n from chat_requests group by class)",
                        [],
                        |row| row.get(0),
                    )
                    .unwrap();
                Some((
                    (*name).to_owned(),
                    serde_json::from_str::<Value>(&counts).unwrap(),
                ))
            })
            .collect::<serde_json::Map<_, _>>()
            .into()
    }
}

fn config() -> PathBuf {
    std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| dirs::home_dir().unwrap().join(".config"))
}

pub fn signed_in(profile: &Path) -> Command {
    let mut command = common::launch(profile);
    command.env("XDG_CONFIG_HOME", config());
    command
}

fn serve(profile: &Path, tunnel: &Tunnel, scratch: &Path) -> Service {
    Service::spawn(
        profile,
        signed_in(profile)
            .env("HTTPS_PROXY", tunnel.url())
            .env("TMPDIR", scratch)
            .env("COS_BROWSER_CHAT_CHROME_FLAGS", "--no-proxy-server"),
    )
}

pub struct Party {
    profile: PathBuf,
    pub tunnel: Tunnel,
    scratch: tempfile::TempDir,
    service: Option<Service>,
}

impl Party {
    pub fn restart(&mut self) {
        drop(self.service.take());
        self.service = Some(serve(&self.profile, &self.tunnel, self.scratch.path()));
    }

    pub fn command(&self, arguments: &[&str]) -> Command {
        let mut command = just(&self.profile, arguments);
        command.env("XDG_CONFIG_HOME", config());
        command
    }

    pub fn run(&self, arguments: &[&str]) -> (bool, Value) {
        let output = self.command(arguments).output().unwrap();
        let text = String::from_utf8(output.stdout).unwrap();
        eprint!(
            "just {} {}: {}",
            arguments[0],
            output.status,
            String::from_utf8_lossy(&output.stderr)
        );
        (
            output.status.success(),
            serde_json::from_str(&text).unwrap_or(Value::String(text)),
        )
    }

    pub fn unhurried(&self, arguments: &[&str]) -> (bool, Value) {
        let mut first = self.run(arguments);
        let limited = !first.0
            && ledger(&self.profile)
                .unwrap()
                .query_row(
                    "select status is 429 and class in ('detail','list')
                     from chat_requests order by id desc limit 1",
                    [],
                    |row| row.get::<_, bool>(0),
                )
                .unwrap();
        if !limited {
            return first;
        }
        sleep(Duration::from_secs(60));
        let mut again = self.run(arguments);
        if first.1["stop"]["state"] == "stopped" {
            again.1["stop"] = first.1["stop"].take();
        }
        again
    }

    pub fn listed(&self, title: &str) -> Value {
        self.unhurried(&["chats", "10", title, "20", "false", "true"])
            .1
    }

    pub fn chats(&self) -> Chats {
        Chats::open(&self.profile)
    }

    pub fn sends(&self) -> usize {
        receipts(&self.profile, 0).len()
    }

    pub fn begun(&self, sends: usize) -> Option<Value> {
        receipts(&self.profile, 0)
            .into_iter()
            .nth(sends)
            .map(|(_, receipt)| receipt)
    }

    pub fn preparing(&self) -> bool {
        fs::read_dir(self.scratch.path()).unwrap().any(|entry| {
            entry
                .unwrap()
                .file_name()
                .to_string_lossy()
                .starts_with("cos-prepare-")
        })
    }

    pub fn observed(&self, operation: &str, seen: impl Fn(&Value) -> bool) -> Value {
        let chats = self.chats();
        within(1500, || {
            let receipt = chats.outcome(operation);
            (seen(&receipt) || receipt["active"] == false).then_some(receipt)
        })
    }

    pub fn ended(&self, operation: &str) -> Value {
        let receipt = self.observed(operation, |_| false);
        assert!(
            !matches!(receipt["state"].as_str(), Some("notSent" | "refused")),
            "ChatGPT did not accept the send: {receipt}"
        );
        receipt
    }

    pub fn send(&self, mut body: Value) -> Value {
        let operation = uuid::Uuid::new_v4().to_string();
        body["operation"] = json!(operation);
        let (status, receipt) = self.chats().post("send", &body);
        assert_eq!(status, 202, "{receipt}");
        self.ended(&operation)
    }
}
