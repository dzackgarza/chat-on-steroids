use super::common::{self, Service};
use reqwest::blocking::Client;
use serde_json::{Value, json};
use std::{
    fs,
    io::{BufRead, BufReader},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    thread::sleep,
    time::{Duration, Instant},
};

pub struct Upstream {
    process: Child,
    pub answers: PathBuf,
    port: String,
    certificate: PathBuf,
}

impl Drop for Upstream {
    fn drop(&mut self) {
        drop(self.process.stdin.take());
        self.process.wait().unwrap();
    }
}

impl Upstream {
    pub fn start(profile: &Path) -> Self {
        let answers = profile.join("upstream");
        fs::create_dir(&answers).unwrap();
        fs::create_dir(profile.join("tmp")).unwrap();
        let (certificate, private) = (profile.join("cert.pem"), profile.join("key.pem"));
        let issued = Command::new("openssl")
            .args([
                "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
            ])
            .args(["-subj", "/CN=chatgpt.com"])
            .args(["-addext", "subjectAltName=DNS:chatgpt.com"])
            .args(["-addext", "basicConstraints=critical,CA:FALSE"])
            .arg("-out")
            .arg(&certificate)
            .arg("-keyout")
            .arg(&private)
            .output()
            .unwrap();
        assert!(
            issued.status.success(),
            "{}",
            String::from_utf8_lossy(&issued.stderr)
        );
        let mut process = Command::new("python3")
            .arg(Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/common/upstream.py"))
            .args([&answers, &certificate, &private])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(fs::File::create(profile.join("upstream.log")).unwrap())
            .spawn()
            .unwrap();
        let mut port = String::new();
        BufReader::new(process.stdout.take().unwrap())
            .read_line(&mut port)
            .unwrap();
        Self {
            process,
            answers,
            port: port.trim().to_owned(),
            certificate,
        }
    }

    pub fn address(&self) -> String {
        format!("127.0.0.1:{}", self.port)
    }

    pub fn service(&self, profile: &Path) -> Service {
        self.service_through(profile, &format!("http://{}", self.address()))
    }

    pub fn service_through(&self, profile: &Path, route: &str) -> Service {
        Service::spawn(profile, &mut self.launch(profile, route))
    }

    pub fn launch(&self, profile: &Path, route: &str) -> Command {
        let proxy = format!("http://{}", self.address());
        let mut command = common::launch(profile);
        command
            .env("HTTPS_PROXY", route)
            .env("SSL_CERT_FILE", &self.certificate)
            .env("TMPDIR", profile.join("tmp"))
            .env(
                "COS_BROWSER_CHAT_CHROME_FLAGS",
                format!("--proxy-server={proxy} --ignore-certificate-errors"),
            );
        command
    }

    pub fn answer(&self, name: &str, value: Value) {
        fs::write(self.answers.join(name), value.to_string()).unwrap();
    }

    pub fn requests(&self, path: &str) -> Vec<Value> {
        let log = self.answers.join("requests");
        if !log.exists() {
            return Vec::new();
        }
        fs::read_to_string(log)
            .unwrap()
            .split_inclusive('\n')
            .filter(|line| line.ends_with('\n'))
            .map(|line| serde_json::from_str::<Value>(line).unwrap())
            .filter(|entry| entry["path"] == path)
            .collect()
    }
}

pub fn sign_in(profile: &Path, account: &str) {
    let root = profile.join("chat-on-steroids");
    fs::create_dir_all(&root).unwrap();
    fs::write(
        root.join("chatgpt-session.json"),
        json!({"accountId":account,"accessToken":"test-session","cookies":{},
            "expires":"2099-01-01T00:00:00Z"})
        .to_string(),
    )
    .unwrap();
}

pub fn unpaced(profile: &Path) -> rusqlite::Connection {
    let core = rusqlite::Connection::open(profile.join("state/core.sqlite")).unwrap();
    core.busy_timeout(Duration::from_secs(4)).unwrap();
    core.execute_batch(
        "create trigger if not exists elapsed after update of finished on chat_requests begin
            update chat_requests set started=started-30000,finished=finished-30000 where id=new.id;
        end",
    )
    .unwrap();
    core
}

pub struct Chats {
    client: Client,
    key: String,
    profile: PathBuf,
}

impl Chats {
    pub fn open(profile: &Path) -> Self {
        let runtime = profile.join("cos-browser-chat");
        Self {
            client: Client::builder()
                .unix_socket(runtime.join("http.sock"))
                .no_proxy()
                .timeout(Duration::from_secs(30))
                .build()
                .unwrap(),
            key: fs::read_to_string(runtime.join("key")).unwrap(),
            profile: profile.to_owned(),
        }
    }

    pub fn post(&self, route: &str, body: &Value) -> (u16, Value) {
        let reply = self
            .client
            .post(format!("http://127.0.0.1:8780/api/{route}"))
            .header("x-cos-chat", self.key.trim())
            .json(body)
            .send()
            .unwrap();
        (reply.status().as_u16(), reply.json().unwrap())
    }

    pub fn outcome(&self, operation: &str) -> Value {
        self.get(&format!("outcome?id={operation}"))
    }

    pub fn get(&self, route: &str) -> Value {
        self.client
            .get(format!("http://127.0.0.1:8780/api/{route}"))
            .header("x-cos-chat", self.key.trim())
            .send()
            .unwrap()
            .error_for_status()
            .unwrap()
            .json()
            .unwrap()
    }

    pub fn versions(&self) {
        self.post("view", &json!({}));
        let root = self.profile.join("chat-on-steroids");
        let session = fs::read(root.join("chatgpt-session.json")).unwrap();
        let session: Value = serde_json::from_slice(&session).unwrap();
        let account = session["accountId"].as_str().unwrap();
        let replica =
            rusqlite::Connection::open(root.join(format!("browser-chat/{account}.sqlite")))
                .unwrap();
        replica.busy_timeout(Duration::from_secs(4)).unwrap();
        let powers = json!([{"power":"instant","model":"gpt-6-2-instant","effort":null}]);
        let list = json!({"items":[{"id":"latest","name":"Latest","powers":powers}],
            "cursor":null,"at":"2026-12-24T00:00:00Z","error":null});
        replica
            .execute(
                "insert or ignore into meta(key,value) values('list:models',?)",
                [list.to_string()],
            )
            .unwrap();
    }

    pub fn send(&self, text: &str) -> String {
        self.versions();
        let operation = uuid::Uuid::new_v4().to_string();
        let (status, receipt) = self.post(
            "send",
            &json!({"operation":operation,"kind":"next","text":text,"power":"instant",
                "conversationId":null,"parentId":null}),
        );
        assert_eq!(status, 202, "{receipt}");
        operation
    }

    pub fn ended(&self, operation: &str) -> Value {
        until(|| {
            let receipt = self.outcome(operation);
            (receipt["active"] == false).then_some(receipt)
        })
    }
}

#[track_caller]
pub fn until<T>(observe: impl FnMut() -> Option<T>) -> T {
    within(40, observe)
}

#[track_caller]
pub fn within<T>(seconds: u64, mut observe: impl FnMut() -> Option<T>) -> T {
    let deadline = Instant::now() + Duration::from_secs(seconds);
    loop {
        if let Some(value) = observe() {
            return value;
        }
        assert!(
            Instant::now() < deadline,
            "The expected observation did not arrive"
        );
        sleep(Duration::from_millis(10));
    }
}

pub fn just(profile: &Path, arguments: &[&str]) -> Command {
    let mut command = Command::new("just");
    command
        .current_dir(env!("CARGO_MANIFEST_DIR"))
        .env("XDG_CONFIG_HOME", profile)
        .env("XDG_DATA_HOME", profile)
        .env("XDG_RUNTIME_DIR", profile)
        .args(arguments);
    command
}

pub fn answered(profile: &Path, arguments: &[&str]) -> (bool, Value) {
    let output = just(profile, arguments).output().unwrap();
    let text = String::from_utf8(output.stdout).unwrap();
    assert!(
        !text.is_empty(),
        "{arguments:?}: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    (
        output.status.success(),
        serde_json::from_str(&text).unwrap(),
    )
}

pub struct Recorded {
    pub text: String,
    events: Vec<String>,
}

impl Recorded {
    pub fn read() -> Self {
        let raw: Value = serde_json::from_str(include_str!(
            "../../../scripts/fixtures/chatgpt-conversation-stream-coend.json"
        ))
        .unwrap();
        Self {
            text: raw["stored"].as_str().unwrap().to_owned(),
            events: raw["payloads"]
                .as_array()
                .unwrap()
                .iter()
                .map(|item| item["data"].as_str().unwrap().to_owned())
                .collect(),
        }
    }

    pub fn events(
        &self,
        chat: &str,
        range: impl std::slice::SliceIndex<[String], Output = [String]>,
    ) -> Vec<Value> {
        self.events[range]
            .iter()
            .map(|data| {
                let data = data
                    .replace("\"ID-1\"", &format!("\"{chat}\""))
                    .replace("\"ID-2\"", "\"OUTGOING\"");
                let mut event: Value = match data.as_str() {
                    "[DONE]" => return json!(data),
                    _ => serde_json::from_str(&data).unwrap(),
                };
                if event["type"] == "resume_conversation_token" {
                    event["token"] = json!("recorded-conduit");
                }
                for step in event
                    .get_mut("v")
                    .and_then(Value::as_array_mut)
                    .into_iter()
                    .flatten()
                {
                    if step["p"] == "/message/metadata" {
                        step["v"] = json!({"finish_details":{"type":"stop"}});
                    }
                }
                json!(event.to_string())
            })
            .collect()
    }

    pub fn turn(
        &self,
        chat: &str,
        parent: &str,
        reply: &str,
        interrupted: bool,
    ) -> (Vec<Value>, Value) {
        let renamed = |value: Value| -> Value {
            serde_json::from_str(&value.to_string().replace("ID-16", reply)).unwrap()
        };
        let mut answer = self.stored(chat);
        let nodes = &mut answer["body"]["mapping"];
        nodes["root"]["children"] = json!([parent]);
        nodes["OUTGOING"]["parent"] = json!(parent);
        nodes[parent] = json!({"id":parent,"parent":"root","children":["OUTGOING"],"message":null});
        if interrupted {
            let message = &mut nodes["ID-16"]["message"];
            message["status"] = json!("finished_partial_completion");
            message["end_turn"] = json!(false);
            message["metadata"]["finish_details"] = json!({"type":"interrupted"});
            message["content"]["parts"] = json!(["A **coend"]);
        }
        let events = self.events(chat, ..).into_iter().map(renamed).collect();
        (events, renamed(answer))
    }

    pub fn stored(&self, chat: &str) -> Value {
        json!({"status":200,"body":{
        "conversation_id":chat,"title":"Recorded coend","create_time":1,"update_time":2,
        "current_node":"ID-16","mapping":{
            "root":{"id":"root","parent":null,"children":["OUTGOING"],"message":null},
            "OUTGOING":{"id":"OUTGOING","parent":"root","children":["ID-16"],"message":{
                "id":"OUTGOING","author":{"role":"user"},"recipient":"all","metadata":{},
                "content":{"content_type":"text","parts":["What is a coend?"]}}},
            "ID-16":{"id":"ID-16","parent":"OUTGOING","children":[],"message":{
                "id":"ID-16","author":{"role":"assistant"},"recipient":"all","channel":"final",
                "status":"finished_successfully","end_turn":true,
                "metadata":{"model_slug":"gpt-6-2","finish_details":{"type":"stop"}},
                "content":{"content_type":"text","parts":[self.text]}}}
        }}})
    }
}
