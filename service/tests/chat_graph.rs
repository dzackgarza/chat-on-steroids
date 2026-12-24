#![cfg(target_os = "linux")]

pub mod common;

use common::{offline_profile, start};
use flate2::read::GzDecoder;
use reqwest::blocking::Client;
use rusqlite::{Connection, OpenFlags};
use serde_json::{Value, json};
use std::{fs, os::unix::fs::symlink, path::Path, process::Command, thread, time::Duration};

fn writer(profile: &Path, operation: &str) -> Value {
    let output = Command::new("node")
        .current_dir(Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap())
        .env("XDG_CONFIG_HOME", profile)
        .env("XDG_DATA_HOME", profile)
        .env("XDG_RUNTIME_DIR", profile)
        .args(["--import","tsx","--input-type=commonjs","--eval", r#"
const {openReplica,firstMessageWith} = require("./src/main/browser-chat/replica.ts");
const {replicaPath} = require("./src/main/browser-chat/transport.ts");
const db = openReplica(replicaPath("alpha"),"alpha");
const raw = require("./service/tests/branches.json");
const id = raw.conversation_id;
const action = process.argv[1];
if (action === "clear") db.clear("chat",id);
else {
    if (action === "update") {
        raw.current_node = "n4";
        raw.mapping.n0.message.content.parts = ["Visible change"];
        raw.mapping.n0.message.metadata = {model_dil_v2:{
            code:'const h=__dil.jsx; const row=(a,b)=>h("row",null,h("cell",null,a),h("cell",{align:"right"},b)); DIL.render(h("table",null,row("Visible change","Size"),row("note","5")))',
            constants:{},appData:{}
        }};
        raw.mapping.n1.message.metadata = {attachments:[
            {id:"file-note",name:"note.txt",mime_type:"text/plain",size:5}
        ]};
        raw.mapping.n2.message.metadata = {model_slug:"observed",finish_details:{type:"stop"},
            content_references:[{matched_text:"[ref]",type:"grouped_webpages",alt:"source",items:[{title:"Example",url:"https://example.org"}]}]};
        raw.mapping.n2.message.content.parts = ["Café version n2 [ref]"];
        raw.mapping.n4.message.metadata = {model_dil_v2:{
            code:'DIL.render(__dil.jsx("text",null,"Visible ",__dil.jsx("bold",null,DIL.useConstants().label)))',
            constants:{label:"component"},appData:{}
        }};
        raw.mapping.n1.children[0] = "call";
        raw.mapping.call = {id:"call",parent:"n1",children:["result"],message:{
            id:"call",author:{role:"assistant"},recipient:"read",content:{content_type:"code",text:"note.txt"}}};
        raw.mapping.result = {id:"result",parent:"call",children:["hidden"],message:{
            id:"result",author:{role:"tool",name:"read"},content:{content_type:"text",parts:["hello"]}}};
        raw.mapping.hidden = {id:"hidden",parent:"result",children:["n4"],message:{
            id:"hidden",author:{role:"assistant"},recipient:"all",metadata:{is_visually_hidden_from_conversation:true},
            content:{content_type:"text",parts:["private trace"]}}};
        raw.mapping.n4.parent="hidden";
    }
    if (action === "gap") delete raw.mapping.n3;
    db.storeBody(raw,new Date().toISOString(),{});
    if (action === "update") db.transition(id,"stale","External client update");
}
const chat = db.chat(id);
console.log(JSON.stringify(chat.body ? {...chat.body,state:chat.state,readAt:chat.readAt,
    stateAt:chat.stateAt,serverRunning:false,gpt:null,found:firstMessageWith(chat.body,"CAFE version n2")} :
    {id,state:chat.state,stateAt:chat.stateAt,body:null}));
db.close();
"#,operation]).output().unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    serde_json::from_slice(&output.stdout).unwrap()
}

#[test]
fn chat_graph() {
    let dir = offline_profile();
    let profile = dir.path();
    let service = start(profile, "first");
    let runtime = profile.join("cos-browser-chat");
    let key = fs::read_to_string(runtime.join("key")).unwrap();
    let client = Client::builder()
        .unix_socket(runtime.join("http.sock"))
        .no_proxy()
        .timeout(Duration::from_secs(4))
        .build()
        .unwrap();
    let request = |route: &str| {
        client
            .get(format!("http://127.0.0.1:8780/api/{route}"))
            .header("x-cos-chat", key.trim())
            .send()
            .unwrap()
    };
    let read = |route: &str, status: u16| {
        let response = request(route);
        assert_eq!(response.status(), status, "{route}");
        response.json::<Value>().unwrap()
    };
    let root = profile.join("chat-on-steroids");
    fs::create_dir_all(&root).unwrap();
    fs::write(
        root.join("chatgpt-session.json"),
        json!({"accountId":"alpha","accessToken":"expired-token",
        "cookies":{},"expires":"2020-01-01T00:00:00Z"})
        .to_string(),
    )
    .unwrap();
    let expected = writer(profile, "seed");
    let raw: Value = serde_json::from_str(include_str!("branches.json")).unwrap();
    let id = raw["conversation_id"].as_str().unwrap();
    let route = format!("chat?id={id}&find=CAFE%20version%20n2");
    let path = root.join("browser-chat/alpha.sqlite");
    let db = Connection::open_with_flags(&path, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
    let stored = || {
        let bytes: Vec<u8> = db
            .query_row("select body from chat where id = ?", [id], |r| r.get(0))
            .unwrap();
        serde_json::from_reader::<_, Value>(GzDecoder::new(bytes.as_slice())).unwrap()
    };
    assert_eq!(stored(), raw);
    let body = read(&route, 200);
    assert_eq!(body, expected);
    assert_eq!(body["currentId"], "n2");
    assert_eq!(body["found"], "n2");
    let messages = body["messages"].as_array().unwrap();
    assert_eq!(messages.len(), 4);
    for (message, node) in messages[1..]
        .iter()
        .zip(raw["mapping"]["n1"]["children"].as_array().unwrap())
    {
        assert_eq!(message["id"], *node);
        assert_eq!(message["parentId"], "n1");
        assert_eq!(
            message["text"],
            raw["mapping"][node.as_str().unwrap()]["message"]["content"]["parts"][0]
        );
    }
    read("chat?id=bad", 400);
    read(&format!("chat?id={id}&find=%20"), 400);
    db.execute_batch("begin").unwrap();
    assert_eq!(stored(), raw);
    let mut updated = writer(profile, "update");
    assert_eq!(stored(), raw);
    let body = read(&route, 200);
    assert_eq!(body["state"], "stale");
    assert_eq!(body["currentId"], "n4");
    assert_eq!(body["messages"][1]["text"], "Visible **component**\n");
    assert_eq!(body["messages"][1]["steps"][1]["call"], "call");
    assert!(
        body["messages"][2]["text"]
            .as_str()
            .unwrap()
            .contains("<cell>Visible change</cell>")
    );
    assert_eq!(body["messages"][3]["sources"][0]["title"], "Example");
    assert!(!body.to_string().contains("private trace"));
    let asset = body["messages"][0]["attachments"][0]["id"]
        .as_str()
        .unwrap();
    let file = &mut updated["messages"][0]["attachments"][0];
    file["id"] = json!(asset);
    file["size"] = json!(5);
    file["stored"] = json!(false);
    assert_eq!(body, updated);
    db.execute_batch("commit").unwrap();
    assert_eq!(stored()["current_node"], "n4");
    let download = format!("attachment?id={asset}");
    let unavailable = read(&download, 404);
    assert_eq!(unavailable["error"], "Attachment unavailable");
    let folder = path.with_extension("attachments");
    fs::create_dir(&folder).unwrap();
    let file = folder.join(asset);
    symlink(root.join("chatgpt-session.json"), &file).unwrap();
    read(&download, 409);
    fs::remove_file(&file).unwrap();
    fs::write(&file, "wrong size").unwrap();
    read(&download, 409);
    assert_eq!(read(&route, 200), updated);
    fs::write(&file, "hello").unwrap();
    updated["messages"][0]["attachments"][0]["stored"] = json!(true);
    read("attachment?id=../chatgpt-session.json", 400);
    let inspect = || {
        assert_eq!(read("search?q=Visible%20change", 200)["items"][0]["id"], id);
        assert_eq!(read("list", 200)["items"][0]["id"], id);
        assert_eq!(read(&route, 200), updated);
        let response = request(&download).error_for_status().unwrap();
        assert_eq!(response.bytes().unwrap().as_ref(), b"hello");
    };
    thread::scope(|scope| {
        scope.spawn(inspect);
        inspect();
    });
    drop(service);
    let restarted = start(profile, "second");
    inspect();
    let expected = writer(profile, "gap");
    assert_eq!(read(&route, 200), expected);
    assert_eq!(expected["state"], "partial");
    assert_eq!(expected["messages"][0]["afterGap"], true);
    assert_eq!(read(&download, 404), unavailable);
    let cleared = writer(profile, "clear");
    assert_eq!(read(&route, 202), json!({"id":id,"state":cleared["state"]}));
    assert_eq!(cleared["state"], "absent");
    assert_eq!(read("search?q=version", 200), json!({"items":[]}));
    let direct = Connection::open(&path).unwrap();
    for state in ["inaccessible", "confirmedRemoved"] {
        direct.execute("update chat set state=?", [state]).unwrap();
        let missing = read(&route, 200);
        assert_eq!(missing["state"], state);
        assert!(missing["body"].is_null());
    }
    for (pointer, value) in [
        ("/conversation_id", json!("another")),
        ("/mapping/n1/children", json!(["n0", "n0"])),
        ("/current_node", json!("missing")),
        ("/mapping/n0/message/id", json!("n1")),
        ("/is_temporary_chat", json!(true)),
    ] {
        let mut bad = raw.clone();
        bad["is_temporary_chat"] = json!(false);
        *bad.pointer_mut(pointer).unwrap() = value;
        let mut encoder = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
        serde_json::to_writer(&mut encoder, &bad).unwrap();
        direct
            .execute(
                "update chat set state='verified',body=?",
                [encoder.finish().unwrap()],
            )
            .unwrap();
        read(&route, 409);
    }
    direct.execute("update chat set temporary=1", []).unwrap();
    read(&route, 404);
    drop(restarted);
    let requests: i64 = db
        .query_row("select count(*) from log where kind='request'", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(requests, 0);
    for trace in ["first", "second"] {
        let calls = fs::read_to_string(profile.join(trace)).unwrap();
        assert!(!calls.contains("AF_INET"), "{calls}");
    }
}
