#![cfg(target_os = "linux")]

pub mod common;

use common::{offline_profile, start};
use reqwest::blocking::{Client, Response};
use rusqlite::Connection;
use serde_json::{Value, json};
use std::{fs, path::Path, process::Command, time::Duration};

fn writer(profile: &Path) -> Value {
    let output = Command::new("node")
        .current_dir(Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap())
        .env("XDG_CONFIG_HOME", profile)
        .env("XDG_DATA_HOME", profile)
        .env("XDG_RUNTIME_DIR", profile)
        .args(["--import", "tsx", "service/tests/replies.ts"])
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    serde_json::from_slice(&output.stdout).unwrap()
}

struct Replies {
    service: Option<common::Service>,
    client: Client,
    key: String,
    expected: Value,
    profile: tempfile::TempDir,
}

impl Replies {
    fn open() -> Self {
        let profile = offline_profile();
        let service = start(profile.path(), "trace");
        let runtime = profile.path().join("cos-browser-chat");
        let root = profile.path().join("chat-on-steroids");
        fs::create_dir_all(&root).unwrap();
        let session = json!({"accountId":"alpha","accessToken":"expired-token",
            "cookies":{},"expires":"2020-01-01T00:00:00Z"});
        fs::write(root.join("chatgpt-session.json"), session.to_string()).unwrap();
        Self {
            service: Some(service),
            client: Client::builder()
                .unix_socket(runtime.join("http.sock"))
                .no_proxy()
                .timeout(Duration::from_secs(4))
                .build()
                .unwrap(),
            key: fs::read_to_string(runtime.join("key")).unwrap(),
            expected: writer(profile.path()),
            profile,
        }
    }

    fn get(&self, route: &str) -> Response {
        self.client
            .get(format!("http://127.0.0.1:8780/api/{route}"))
            .header("x-cos-chat", self.key.trim())
            .send()
            .unwrap()
    }

    fn read(&self, route: &str) -> Value {
        self.get(route).error_for_status().unwrap().json().unwrap()
    }

    fn chat(&self, index: usize) {
        let expected = &self.expected["chats"][index];
        let shown = self.read(&format!("chat?id={}", expected["id"].as_str().unwrap()));
        assert_eq!(shown["state"], expected["state"]);
        for (shown, expected) in shown["messages"]
            .as_array()
            .unwrap()
            .iter()
            .zip(expected["messages"].as_array().unwrap())
        {
            for field in ["id", "text", "sources", "steps"] {
                assert_eq!(shown[field], expected[field], "{} {field}", expected["id"]);
            }
        }
    }

    fn post(&self, route: &str, input: Value) -> Response {
        self.client
            .post(format!("http://127.0.0.1:8780/api/{route}"))
            .header("x-cos-chat", self.key.trim())
            .json(&input)
            .send()
            .unwrap()
    }

    fn click(&self, message: &str, handler: &str) -> Response {
        self.post("component", json!({"message": message, "handler": handler}))
    }

    fn organize(&self, action: Value) -> Value {
        let answer = self.post("organize", action);
        answer.error_for_status().unwrap().json().unwrap()
    }

    fn restart(&mut self) {
        drop(self.service.take());
        self.service = Some(start(self.profile.path(), "second"));
    }

    fn offline(mut self) {
        drop(self.service.take());
        let requests: i64 = self
            .database()
            .query_row("select count(*) from log where kind='request'", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(requests, 0);
        for trace in ["trace", "second"] {
            let calls = fs::read_to_string(self.profile.path().join(trace)).unwrap();
            assert!(!calls.contains("AF_INET"), "{calls}");
        }
    }

    fn database(&self) -> Connection {
        Connection::open(
            self.profile
                .path()
                .join("chat-on-steroids/browser-chat/alpha.sqlite"),
        )
        .unwrap()
    }
}

#[test]
fn citations() {
    let replies = Replies::open();
    replies.chat(0);
    let id = &replies.expected["chats"][0]["id"];
    let found = replies.read(&format!(
        "chat?id={}&find=Fixture%20citations%20begin",
        id.as_str().unwrap()
    ));
    assert_eq!(found["found"], "a2");
    replies
        .database()
        .execute("delete from chat_stats", [])
        .unwrap();
    assert_eq!(replies.read("list")["items"], replies.expected["summaries"]);
}

#[test]
fn components() {
    let replies = Replies::open();
    replies.chat(1);
}

#[test]
fn handlers() {
    let replies = Replies::open();
    let refused = |message: &str, handler: &str| {
        let answer = replies.click(message, handler);
        assert_eq!(answer.status(), 409);
        assert_eq!(
            answer.json::<Value>().unwrap()["error"],
            "The last run of this reply has no such handler. Reload the chat."
        );
    };
    refused("component", "h1");
    for (message, clicks) in replies.expected["clicks"].as_object().unwrap() {
        replies.chat(1);
        for click in clicks.as_array().unwrap() {
            let answer = replies.click(message, click["handler"].as_str().unwrap());
            assert_eq!(answer.status(), 200);
            assert_eq!(answer.json::<Value>().unwrap(), click["answer"]);
        }
        refused(message, "h9");
    }
    refused("plain", "h1");
    assert_eq!(replies.click("toggle", "1").status(), 400);
    replies.chat(1);
}

#[test]
fn export() {
    let replies = Replies::open();
    for expected in replies.expected["exports"].as_array().unwrap() {
        let id = expected["id"].as_str().unwrap();
        let answer = replies.get(&format!("export?id={id}"));
        assert_eq!(answer.status(), 200);
        assert_eq!(
            answer.headers()["content-type"],
            "text/markdown; charset=utf-8"
        );
        assert_eq!(
            answer.headers()["content-disposition"],
            expected["name"].as_str().unwrap()
        );
        assert_eq!(answer.text().unwrap(), expected["text"].as_str().unwrap());
    }
    let missing = replies.get("export?id=c0de0000-0000-4000-8000-000000000009");
    assert_eq!(missing.status(), 404);
    assert_eq!(
        missing.json::<Value>().unwrap()["error"],
        "The replica has no stored chat with this id."
    );
}

#[test]
fn tree() {
    let mut replies = Replies::open();
    let chat = |n: usize| replies.expected["chats"][n]["id"].clone();
    let chats = [chat(0), chat(1), chat(2)];
    replies
        .database()
        .execute_batch(
            "delete from meta where key='projects_seeded';
            insert into project(id,name) values('g-p-red','Red'),('g-p-blue','Blue');
            update chat set project_id='g-p-red' where substr(id,-1) in ('1','2');
            update chat set project_id='g-p-blue' where substr(id,-1)='3';",
        )
        .unwrap();
    let places = |replies: &Replies| -> Vec<Value> {
        let list = replies.read("list");
        chats
            .iter()
            .map(|id| {
                let item = list["items"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|item| item["id"] == *id)
                    .unwrap();
                json!([
                    item["projectId"],
                    item["position"],
                    item["observedProjectId"]
                ])
            })
            .collect()
    };
    let shape = |projects: &Value| -> Vec<Value> {
        let items = projects["items"].as_array().unwrap();
        items
            .iter()
            .map(|item| {
                let parent = items.iter().find(|other| other["id"] == item["parent"]);
                json!([item["name"], parent.map(|p| &p["name"]), item["count"]])
            })
            .collect()
    };
    assert_eq!(
        places(&replies),
        [
            json!(["g-p-red", 2, "g-p-red"]),
            json!(["g-p-red", 1, "g-p-red"]),
            json!(["g-p-blue", 0, "g-p-blue"])
        ]
    );
    assert_eq!(
        shape(&replies.read("projects")),
        [json!(["Blue", null, 1]), json!(["Red", null, 2])]
    );
    let named = |projects: &Value, name: &str| {
        projects["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|item| item["name"] == name)
            .unwrap()["id"]
            .clone()
    };
    let made = replies.organize(json!({"kind":"project.new","name":"Algebra","parent":null}));
    let algebra = named(&made, "Algebra");
    let made = replies.organize(json!({"kind":"project.new","name":"Lattices","parent":algebra}));
    let lattices = named(&made, "Lattices");
    replies.organize(json!({"kind":"chat.place","chats":chats,"project":lattices,"position":null}));
    let refused = |action: Value, reason: &str| {
        let answer = replies.post("organize", action);
        assert_eq!(answer.status(), 409);
        assert_eq!(answer.json::<Value>().unwrap()["error"], reason);
    };
    refused(
        json!({"kind":"project.move","id":algebra,"parent":lattices,"position":0}),
        "A project cannot be moved into its own sub-project.",
    );
    refused(
        json!({"kind":"project.move","id":algebra,"parent":algebra,"position":0}),
        "A project cannot be moved into itself.",
    );
    refused(
        json!({"kind":"project.rename","id":"absent","name":"Any"}),
        "The local tree has no such project.",
    );
    refused(
        json!({"kind":"project.rename","id":algebra,"name":" "}),
        "Name the local project.",
    );
    refused(
        json!({"kind":"chat.place","chats":["c0de0000-0000-4000-8000-000000000009"],
            "project":null,"position":null}),
        "The replica has no such chat.",
    );
    replies.organize(json!({"kind":"project.move","id":lattices,"parent":null,"position":0}));
    replies.organize(json!({"kind":"project.rename","id":algebra,"name":"Rings"}));
    let kept = replies.organize(json!({"kind":"project.delete","id":"g-p-red"}));
    let expected = [
        json!(["Lattices", null, 3]),
        json!(["Blue", null, 0]),
        json!(["Rings", null, 0]),
    ];
    assert_eq!(shape(&kept), expected);
    let placed = [
        json!([lattices, 0, "g-p-red"]),
        json!([lattices, 1, "g-p-red"]),
        json!([lattices, 2, "g-p-blue"]),
    ];
    assert_eq!(places(&replies), placed);
    replies.restart();
    assert_eq!(shape(&replies.read("projects")), expected);
    assert_eq!(places(&replies), placed);
    replies.offline();
}

#[test]
fn pins() {
    let mut replies = Replies::open();
    replies
        .database()
        .execute_batch(
            "with recursive n(i) as (select 11 union all select i+1 from n where i<21)
            insert into chat(id,title,create_time,update_time,archived,pinned,index_hash,state)
            select printf('c0de0000-0000-4000-8000-%012d',i),'Chat '||i,i,i,0,i=21,'','absent' from n;",
        )
        .unwrap();
    let made = replies.organize(json!({"kind":"project.new","name":"Pinned","parent":null}));
    let project = made["items"][0]["id"].clone();
    assert_eq!(made["items"][0]["pinned"], false);
    let id = |n: usize| format!("c0de0000-0000-4000-8000-{n:012}");
    let mut pins: Vec<_> = (0..11)
        .map(|n| json!({"kind":"chat","id":id(if n == 0 { 1 } else { n + 10 }),"at":100 + n}))
        .collect();
    pins.push(json!({"kind":"project","id":project,"at":200}));
    let saved = replies.post("view", json!({"pins": pins}));
    assert_eq!(saved.status(), 200);
    replies.restart();
    let pinned = replies.read("list?pinned=true");
    let shown: Vec<_> = pinned["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|item| json!({"kind":"chat","id":item["id"],"at":item["pinAt"]}))
        .collect();
    assert_eq!(shown, pins[..11].iter().rev().cloned().collect::<Vec<_>>());
    assert_eq!(replies.read("projects")["items"][0]["pinned"], true);
    let other = replies.read("list?pinned=false");
    let only = other["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["id"] == id(21))
        .unwrap();
    assert_eq!(
        (&only["pinned"], &only["serverPinned"]),
        (&json!(false), &json!(true))
    );
    replies.offline();
}
