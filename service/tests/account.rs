#![cfg(target_os = "linux")]

pub mod common;

use common::{offline_profile, rpc, start};
use reqwest::blocking::{Client, RequestBuilder};
use rusqlite::Connection;
use serde_json::{Value, json};
use std::{fs, os::unix::fs::PermissionsExt, path::Path, process::Command, time::Duration};

fn writer(profile: &Path, update: bool) -> Value {
    let result = Command::new("node")
        .current_dir(Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap())
        .env("XDG_CONFIG_HOME", profile)
        .env("XDG_DATA_HOME", profile)
        .env("XDG_RUNTIME_DIR", profile)
        .env("TMPDIR", profile)
        .args(["--import", "tsx", "--input-type=commonjs", "--eval", r#"
const {openReplica} = require("./src/main/browser-chat/replica.ts");
const {replicaPath} = require("./src/main/browser-chat/transport.ts");
const db = openReplica(replicaPath("alpha"), "alpha");
const id = n => "00000000-0000-4000-8000-" + String(n).padStart(12,"0");
if (process.argv[1] === "update") {
    db.setTitle(id(1), "Writer changed the title");
    console.log(JSON.stringify(db.row(id(1)).title));
    db.close();
    process.exitCode = 0;
} else {
    const source = "g-p-Abc";
    for (let n = 1; n <= 106; n++) {
        const message = {id:"answer", author:{role:"assistant"}, recipient:"all", create_time:300.25 + n,
            content:{content_type:"text",parts:[n === 1 ? "rare phrase here" : "other phrase " + n]}};
        const question = {id:"question", author:{role:"user"}, create_time:n === 3 ? 900.5 : 200.25,
            content:{content_type:"text",parts:["Count <|endoftext|> naïve 🧪 " + n]}};
        db.storeBody({
            conversation_id:id(n), title:"Entry " + n, create_time:100, update_time:200 + n,
            is_starred:n === 2, is_archived:n === 104, is_temporary_chat:n === 106,
            gizmo_id:n === 1 ? source : null, current_node:"answer",
            mapping:{
                root:{id:"root",parent:null,children:["question","other"],message:null},
                question:{id:"question",parent:"root",children:["answer"],message:question},
                answer:{id:"answer",parent:"question",children:[],message},
                other:{id:"other",parent:"root",children:[],message:{...question,id:"other",create_time:999.5}}
            }
        }, "Account reader", {});
    }
    db.transition(id(1),"stale","Changed remotely");
    db.transition(id(105),"confirmedRemoved","Confirmed removal");
    db.setProjects(new Map([[source,"Source"]]));
    const project = db.organize({kind:"project.new",name:"Local",parent:source})
        .find(p => p.name === "Local").id;
    db.organize({kind:"chat.place",chats:Array.from({length:101},(_,i)=>id(i+1)),project,position:0});
    db.setMeta("view",JSON.stringify({pins:[
        {kind:"project",id:project,at:5},{kind:"chat",id:id(1),at:7},{kind:"chat",id:id(3),at:2}
    ]}));
    const at = "2026-03-01T13:00:00.000Z";
    db.setMeta("sync_check",JSON.stringify({okAt:at,failedAt:null,error:null}));
    db.setMeta("complete_list_at",at);
    db.setMeta("imported","2026-02-01T13:00:00.000Z");
    db.setMeta("last_sync",JSON.stringify({at,read:7}));
    const page = (filters={},offset=0) => db.summaries({archived:false,pinned:null,...filters},offset);
    const routes = {
        list:page(), "list?offset=100":page({},100), "list?offset=103":page({},103),
        "list?pinned=true":page({pinned:true}), "list?pinned=false":page({pinned:false}),
        "list?archived=true":page({archived:true}), "list?project=none":page({project:null}),
        projects:{items:db.projects()}, ["project?id="+project]:page({project}),
        ["project?id="+project+"&offset=100"]:page({project},100),
        ["status?id="+id(1)]:db.summaryOf(id(1)),
        "search?q=rare%20phrase":{items:db.search("rare phrase",50)},
        "search?q=other":{items:db.search("other",50)}
    };
    console.log(JSON.stringify({routes,temporary:id(106),chats:db.counts(),
        sync:JSON.parse(db.meta("sync_check")),lastSync:JSON.parse(db.meta("last_sync")),
        completeListAt:db.meta("complete_list_at"),importedAt:db.meta("imported")}));
    db.close();
    openReplica(replicaPath("beta"),"beta").close();
}
"#, if update {"update"} else {"seed"}])
        .output().unwrap();
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    serde_json::from_slice(&result.stdout).unwrap()
}

#[test]
fn cached_account() {
    let dir = offline_profile();
    let profile = dir.path();
    let service = start(profile, "first");
    let runtime = profile.join("cos-browser-chat");
    let key = runtime.join("key");
    let nonce = fs::read_to_string(&key).unwrap();
    for path in [&runtime, &key] {
        assert_eq!(fs::metadata(path).unwrap().permissions().mode() & 0o077, 0);
    }
    let socket = runtime.join("http.sock");
    let client = Client::builder()
        .no_proxy()
        .unix_socket(socket.clone())
        .timeout(Duration::from_secs(4))
        .build()
        .unwrap();
    let request = |route: &str| client.get(format!("http://127.0.0.1:8780/api/{route}"));
    let private = |route: &str| request(route).header("x-cos-chat", nonce.trim());
    let read = |req: RequestBuilder, status: u16| {
        let response = req.send().unwrap();
        let actual = response.status();
        let text = response.text().unwrap();
        for secret in [
            nonce.trim(),
            "private-token",
            "private-cookie",
            "chatgpt-session.json",
        ] {
            assert!(!text.contains(secret));
        }
        assert_eq!(actual, status, "{text}");
        let value: Value = serde_json::from_str(&text).unwrap();
        if status != 200 {
            assert!(value["error"].is_string());
        }
        value
    };
    for denied in [
        request("account"),
        request("account").header("x-cos-chat", &service.bearer),
        private("account").header("host", "foreign.example"),
        private("account").header("origin", "http://foreign.example"),
        private("account").header("sec-fetch-site", "cross-site"),
    ] {
        read(denied, 403);
    }
    let missing = read(private("account"), 401);
    let root = profile.join("chat-on-steroids");
    fs::create_dir_all(&root).unwrap();
    let session = root.join("chatgpt-session.json");
    fs::write(&session, r#"{"accessToken":"private-token"}"#).unwrap();
    assert_ne!(read(private("account"), 401), missing);
    let select = |account: &str, expires: &str| {
        fs::write(
            &session,
            json!({"accountId":account,"accessToken":"private-token",
            "cookies":{"session":"private-cookie"},"expires":expires})
            .to_string(),
        )
        .unwrap();
    };
    select("alpha", "2020-01-01T00:00:00Z");
    let no_cache = read(private("list"), 503);
    let file = root.join("browser-chat/alpha.sqlite");
    assert!(!file.exists());
    let expected = writer(profile, false);
    Connection::open(&file)
        .unwrap()
        .execute("delete from chat_stats", [])
        .unwrap();
    let account = read(
        private("account").header("origin", "http://127.0.0.1:8780"),
        200,
    );
    assert_eq!(account["account"], "alpha");
    assert_eq!(account["auth"], "expired");
    assert_eq!(account["cacheBytes"], file.metadata().unwrap().len());
    assert_eq!(account["upstream"]["sync"], expected["sync"]);
    for field in ["chats", "lastSync", "completeListAt", "importedAt"] {
        assert_eq!(account[field], expected[field]);
    }
    for (route, page) in expected["routes"].as_object().unwrap() {
        assert_eq!(&read(private(route), 200), page, "{route}");
    }
    for route in [
        "project",
        "status?id=bad",
        "list?offset=-1",
        "list?pinned=yes",
        "search?q=%20",
    ] {
        read(private(route), 400);
    }
    read(
        private("status?id=00000000-0000-4000-8000-000000000999"),
        404,
    );
    read(
        private(&format!(
            "status?id={}",
            expected["temporary"].as_str().unwrap()
        )),
        404,
    );
    let valid = "2099-01-01T00:00:00Z";
    select("beta", valid);
    assert_eq!(read(private("account"), 200)["account"], "beta");
    assert_eq!(
        read(private("list"), 200),
        json!({"items":[],"total":0,"nextOffset":null})
    );
    select("alpha", valid);
    assert_eq!(read(private("account"), 200)["auth"], "available");
    let status = "status?id=00000000-0000-4000-8000-000000000001";
    let title = writer(profile, true);
    assert_eq!(read(private(status), 200)["title"], title);
    let before = read(private("projects"), 200);
    let cleared = client
        .post("http://127.0.0.1:8780/api/cache")
        .header("x-cos-chat", nonce.trim())
        .json(&json!({"scope":"chat","id":"00000000-0000-4000-8000-000000000001"}));
    read(cleared, 200);
    let summary = read(private(status), 200);
    for field in ["turns", "tokens", "lastMessage", "readAt"] {
        assert_eq!(summary[field], Value::Null, "{field}");
    }
    let after = read(private("projects"), 200);
    let read_chats = |answer: &Value| {
        let mut items = answer["items"].as_array().unwrap().iter();
        let item = items.find(|item| item["name"] == "Local").unwrap();
        item["stats"]["read"].as_u64().unwrap()
    };
    assert_eq!(read_chats(&after) + 1, read_chats(&before));
    drop(service);
    assert!(!socket.exists());
    let restarted = start(profile, "second");
    assert_eq!(fs::read_to_string(key).unwrap(), nonce);
    assert_eq!(read(private(status), 200)["title"], title);
    let db = Connection::open(file).unwrap();
    db.pragma_update(None, "user_version", 7).unwrap();
    assert_ne!(read(private("list"), 503), no_cache);
    db.pragma_update(None, "user_version", 6).unwrap();
    db.execute("UPDATE meta SET value='beta' WHERE key='account'", [])
        .unwrap();
    read(private(status), 409);
    assert!(
        rpc(&restarted.core, "tools/list", json!({}))["tools"]
            .as_array()
            .unwrap()
            .iter()
            .any(|tool| tool["name"] == "exec_command")
    );
    drop(restarted);
    let requests: i64 = db
        .query_row("SELECT count(*) FROM log WHERE kind='request'", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(requests, 0);
    for trace in ["first", "second"] {
        let calls = fs::read_to_string(profile.join(trace)).unwrap();
        assert!(!calls.contains("AF_INET"), "{calls}");
    }
}
