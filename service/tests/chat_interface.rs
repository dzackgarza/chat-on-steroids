#![cfg(target_os = "linux")]

pub mod common;
#[path = "common/upstream.rs"]
pub mod upstream;

use common::offline_profile;
use reqwest::blocking::{Client, Response};
use rusqlite::Connection;
use serde_json::{Value, json};
use std::{fs, io::BufReader, path::Path, time::Duration};
use upstream::{Chats, Recorded, Upstream, sign_in, unpaced, until};
use uuid::Uuid;

struct Page {
    client: Client,
    key: String,
}

impl Page {
    fn open(profile: &Path) -> Self {
        let runtime = profile.join("cos-browser-chat");
        Self {
            client: Client::builder()
                .unix_socket(runtime.join("http.sock"))
                .no_proxy()
                .timeout(Duration::from_secs(30))
                .build()
                .unwrap(),
            key: fs::read_to_string(runtime.join("key"))
                .unwrap()
                .trim()
                .to_owned(),
        }
    }

    fn addressed(&self, route: &str, key: &str) -> Response {
        self.client
            .get(format!("http://127.0.0.1:8780/api/{route}?key={key}"))
            .send()
            .unwrap()
    }

    fn events(&self) -> BufReader<Response> {
        let stream = self.addressed("events", &self.key);
        assert_eq!(stream.status(), 200);
        let mut events = BufReader::new(stream);
        assert_eq!(common::event(&mut events)["kind"], "snapshot");
        events
    }

    fn read(&self, route: &str) -> (u16, Value) {
        let reply = self
            .client
            .get(format!("http://127.0.0.1:8780/api/{route}"))
            .header("x-cos-chat", &self.key)
            .send()
            .unwrap();
        (reply.status().as_u16(), reply.json().unwrap())
    }
}

fn next(events: &mut BufReader<Response>, wanted: impl Fn(&Value) -> bool) -> Value {
    loop {
        let event = common::event(events);
        if wanted(&event) {
            return event;
        }
    }
}

#[test]
fn events() {
    let dir = offline_profile();
    let profile = dir.path();
    sign_in(profile, "alpha");
    let upstream = Upstream::start(profile);
    let recorded = Recorded::read();
    let _service = upstream.service(profile);
    unpaced(profile);
    let (page, chats) = (Page::open(profile), Chats::open(profile));
    assert_eq!(page.addressed("list", &page.key).status(), 403);
    assert_eq!(page.addressed("events", "wrong").status(), 403);
    let mut events = page.events();

    let chat = Uuid::new_v4().to_string();
    let (reply, stored) = recorded.turn(&chat, "client-created-root", "reply-1", false);
    let mut held = reply[..30].to_vec();
    held.push(json!({"wait":"continue"}));
    held.extend_from_slice(&reply[30..]);
    upstream.answer("f-conversation", json!({"chat":chat,"events":held}));
    upstream.answer(&chat, stored);
    let operation = chats.send("What is a coend?");
    let running = next(&mut events, |event| {
        event["kind"] == "operation" && event["state"] == "streaming" && event["text"] != ""
    });
    assert_eq!(running["operation"], operation);
    assert_eq!(running["chat"], chat);
    assert_eq!(running["temporary"], false);
    assert!(running["reason"].is_null());
    let item = page.read(&format!("sends?chat={chat}")).1["items"][0].take();
    for (field, value) in [
        ("operation", &json!(operation)),
        ("kind", &json!("next")),
        ("sent", &json!("What is a coend?")),
        ("message", &running["message"]),
        ("state", &json!("streaming")),
        ("parent", &Value::Null),
    ] {
        assert_eq!(&item[field], value, "{field}");
    }
    assert!(recorded.text.starts_with(item["text"].as_str().unwrap()));
    assert!(chrono::DateTime::parse_from_rfc3339(item["at"].as_str().unwrap()).is_ok());
    upstream.answer("continue", json!({}));
    let mut ended = false;
    let mut read = false;
    while !ended || !read {
        let event = common::event(&mut events);
        if event["kind"] == "chat" {
            assert_eq!(event["id"], chat);
            assert_eq!(event["state"], "verified");
            read = true;
        }
        if event["kind"] == "operation" && event["state"] == "terminalConfirmed" {
            let cited = r#"<Cite refs={["turn271283search13"]}/>"#;
            assert_eq!(
                event["text"],
                recorded.text.replace(cited, "(Source not stored)")
            );
            ended = true;
        }
    }
    let (_, stopped) = chats.post("operation", &json!({"kind":"stop","operation":operation}));
    assert_eq!(stopped["stopped"], false);
    assert_eq!(stopped["reason"], "The reply ended before the stop.");
}

#[test]
fn hydration() {
    let dir = offline_profile();
    let profile = dir.path();
    sign_in(profile, "alpha");
    let upstream = Upstream::start(profile);
    let recorded = Recorded::read();
    let _service = upstream.service(profile);
    unpaced(profile);
    let (page, chats) = (Page::open(profile), Chats::open(profile));
    let account = || page.read("account").1["upstream"].take();
    chats.post("view", &json!({}));
    let replica = profile.join("chat-on-steroids/browser-chat/alpha.sqlite");
    Connection::open(&replica)
        .unwrap()
        .execute(
            "insert into project(id,name) values('g-p-first','First')",
            [],
        )
        .unwrap();
    assert_eq!(page.read("projects").1["items"][0]["name"], "First");
    let mut events = page.events();
    let [chat, refused, long, limited] = std::array::from_fn(|_| Uuid::new_v4().to_string());
    let opened = |events: &mut BufReader<Response>, id: &str| {
        let (status, body) = page.read(&format!("chat?id={id}"));
        assert_eq!(status, 202, "{body}");
        assert_eq!(body, json!({"id":id,"state":"absent"}));
        next(events, |event| event["kind"] == "chat" && event["id"] == id)["state"].take()
    };
    let mut answer = recorded
        .turn(&chat, "client-created-root", "reply-1", false)
        .1;
    answer["body"]["async_status"] = json!(3);
    answer["body"]["gizmo_id"] = json!("g-p-first");
    upstream.answer(&chat, answer.clone());
    assert_eq!(opened(&mut events, &chat), "verified");
    next(&mut events, |event| event["kind"] == "list");
    let (status, body) = page.read(&format!("chat?id={chat}"));
    assert_eq!((status, &body["state"]), (200, &json!("verified")));
    assert_eq!(body["serverRunning"], true);
    assert_eq!(body["messages"].as_array().unwrap().len(), 2);
    let row = page.read(&format!("status?id={chat}")).1;
    assert_eq!(row["turns"], 1);
    assert_eq!(row["observedProjectId"], "g-p-first");
    let place = row["projectId"].clone();
    assert!(place.is_string(), "{row}");

    answer["body"]["gizmo_id"] = json!("g-p-second");
    answer["body"]["async_status"] = Value::Null;
    upstream.answer(&chat, answer);
    assert_eq!(
        chats.post("sync", &json!({"scope":"chat","id":chat})).0,
        202
    );
    assert_eq!(
        next(&mut events, |event| event["kind"] == "chat")["state"],
        "verified"
    );
    let row = page.read(&format!("status?id={chat}")).1;
    assert_eq!(row["observedProjectId"], "g-p-second");
    assert_eq!(row["projectId"], place);
    assert_eq!(
        page.read(&format!("chat?id={chat}")).1["serverRunning"],
        false
    );

    let seen = account();
    assert_eq!(seen["connection"], "available");
    assert_eq!(seen["session"], "signed in");
    assert!(seen["since"].is_string() && seen["at"].is_string());
    assert!(seen["historyLimitedUntil"].is_null() && seen["sendBlockedUntil"].is_null());
    assert_eq!(opened(&mut events, &refused), "refused");
    upstream.answer(&long, json!({"status":413,"body":{}}));
    assert_eq!(opened(&mut events, &long), "too long");
    upstream.answer(&limited, json!({"status":429,"body":{}}));
    assert_eq!(opened(&mut events, &limited), "limited");
    assert!(account()["historyLimitedUntil"].is_string());
    let reads = || upstream.requests(&format!("conversation/{limited}")).len();
    assert_eq!(reads(), 1);
    assert_eq!(opened(&mut events, &limited), "limited");
    assert_eq!(reads(), 1);

    chats.post("cache", &json!({"scope":"chat","id":chat}));
    assert!(page.read(&format!("status?id={chat}")).1["turns"].is_null());
    assert_eq!(opened(&mut events, &chat), "limited");
    let view = json!({"sidebar":true,"organisation":"list","chat":chat});
    let (status, kept) = chats.post("view", &view);
    assert_eq!(status, 200, "{kept}");
    assert_eq!(kept["organisation"], "list");
    assert_eq!(chats.post("view", &json!({"organisation":"other"})).0, 400);
}

#[test]
fn temporary() {
    let dir = offline_profile();
    let profile = dir.path();
    sign_in(profile, "alpha");
    let upstream = Upstream::start(profile);
    let recorded = Recorded::read();
    let _service = upstream.service(profile);
    unpaced(profile);
    let (page, chats) = (Page::open(profile), Chats::open(profile));
    chats.versions();
    let [chat, saved] = std::array::from_fn(|_| Uuid::new_v4().to_string());
    let sent = |text: &str, chat: Option<&str>, parent: Option<&str>| {
        let operation = Uuid::new_v4().to_string();
        let (status, receipt) = chats.post(
            "send",
            &json!({"operation":operation,"kind":"next","text":text,"power":"instant",
                "conversationId":chat,"parentId":parent,"temporary":"personalized"}),
        );
        assert_eq!(status, 202, "{receipt}");
        operation
    };
    let turn = |parent: &str, reply: &str| json!({"chat":chat,"events":recorded.turn(&chat, parent, reply, false).0});
    upstream.answer("f-conversation.1", turn("client-created-root", "reply-1"));
    let first = sent("What is a coend?", None, None);
    assert_eq!(chats.ended(&first)["state"], "terminalConfirmed");
    let body = page.read(&format!("chat?id={chat}"));
    assert_eq!(body.0, 200, "{}", body.1);
    assert_eq!(body.1["temporary"], true);
    assert_eq!(body.1["currentId"], "reply-1");
    assert_eq!(body.1["messages"][0]["text"], "What is a coend?");

    upstream.answer("f-conversation.2", turn("reply-1", "reply-2"));
    let second = sent("Name one example", Some(&chat), Some("reply-1"));
    assert_eq!(chats.ended(&second)["state"], "terminalConfirmed");
    let sends = upstream.requests("f/conversation");
    assert_eq!(sends[1]["body"]["parent_message_id"], "reply-1");
    assert_eq!(sends[1]["body"]["history_and_training_disabled"], true);
    let body = page.read(&format!("chat?id={chat}")).1;
    assert_eq!(body["messages"].as_array().unwrap().len(), 4);
    assert_eq!(body["currentId"], "reply-2");
    assert_eq!(page.read("list").1["total"], 0);

    upstream.answer(
        &format!("{chat}-save"),
        json!({"status":200,"body":{"conversation_id":saved}}),
    );
    let regular = recorded
        .turn(&saved, "client-created-root", "reply-1", false)
        .1;
    upstream.answer(&saved, regular);
    let (_, result) = chats.post("operation", &json!({"kind":"save","id":chat}));
    assert_eq!(result["state"], "confirmed", "{result}");
    assert_eq!(result["chat"], saved);
    let request = &upstream.requests(&format!("conversation/{chat}/save"))[0]["body"];
    assert_eq!(*request, json!({"selected_leaf_id":"reply-2"}));
    assert_eq!(page.read("list").1["items"][0]["id"], saved);
    assert_eq!(page.read("sends").1["items"], json!([]));

    let mut held = recorded
        .turn(&chat, "client-created-root", "reply-3", false)
        .0;
    held.insert(30, json!({"wait":"never"}));
    upstream.answer("f-conversation.3", json!({"chat":chat,"events":held}));
    let left = sent("private marker text", None, None);
    until(|| (chats.outcome(&left)["state"] == "streaming").then_some(()));
    let (_, result) = chats.post(
        "operation",
        &json!({"kind":"leave","id":null,"operation":left}),
    );
    assert_eq!(result, json!({"left":true}));
    let receipt = chats.outcome(&left);
    assert_eq!(
        (&receipt["active"], &receipt["released"]),
        (&json!(false), &json!(true))
    );
    assert_eq!(receipt["state"], "unavailable");
    let (_, result) = chats.post(
        "operation",
        &json!({"kind":"leave","id":saved,"operation":null}),
    );
    assert_eq!(result, json!({"left":false}));
    upstream.answer("never", json!({}));
    assert_eq!(chats.outcome(&left)["state"], "unavailable");
    for file in [
        "state/core.sqlite",
        "chat-on-steroids/browser-chat/alpha.sqlite",
    ] {
        for suffix in ["", "-wal"] {
            let bytes = match fs::read(profile.join(format!("{file}{suffix}"))) {
                Err(_) if suffix == "-wal" => continue,
                bytes => bytes.unwrap(),
            };
            let marker = b"private marker text";
            assert!(!bytes.windows(marker.len()).any(|window| window == marker));
        }
    }
}

#[test]
fn upload() {
    let dir = offline_profile();
    let profile = dir.path();
    sign_in(profile, "alpha");
    let upstream = Upstream::start(profile);
    let _service = upstream.service(profile);
    unpaced(profile);
    let page = Page::open(profile);
    Chats::open(profile).post("view", &json!({}));
    let attach = |query: &str, mime: &str| {
        let reply = page
            .client
            .post(format!("http://127.0.0.1:8780/api/upload{query}"))
            .header("x-cos-chat", &page.key)
            .header("content-type", mime)
            .body("hello")
            .send()
            .unwrap();
        (
            reply.status().as_u16(),
            reply.json::<Value>().unwrap_or_default(),
        )
    };
    let address = "/store/raw?sig=x";
    let entry = json!({"status":200,"body":{"status":"success","file_id":"file_00ab",
        "upload_url":format!("https://chatgpt.com{address}")}});
    upstream.answer("files.1", entry.clone());
    let started = json!({"file_id":"file_00ab","event":"file.processing.started","extra":null});
    let indexed = json!({"file_id":"file_00ab","event":"file.indexing.started",
        "extra":{"metadata_object_id":"libfile_00ab"}});
    let completed = json!({"file_id":"file_00ab","event":"file.processing.completed","extra":null});
    upstream.answer(
        "files-process_upload_stream.1",
        json!({"lines":[started,indexed,completed]}),
    );
    assert_eq!(
        attach("?name=note.txt", "text/plain"),
        (
            200,
            json!({"id":"file_00ab","libraryFileId":"libfile_00ab","name":"note.txt",
                "mime":"text/plain","size":5})
        )
    );
    let made = &upstream.requests("files")[0]["body"];
    assert_eq!(made["file_name"], "note.txt");
    assert_eq!(made["file_size"], 5);
    assert_eq!(made["use_case"], "my_files");
    let stored = &upstream.requests(address)[0];
    assert_eq!(stored["body"], "hello");
    assert_eq!(
        stored["headers"],
        json!({"content-type":"text/plain","x-ms-blob-type":"BlockBlob",
            "x-ms-blob-content-type":"text/plain","authorization":null,"cookie":null})
    );
    let processed = &upstream.requests("files/process_upload_stream")[0]["body"];
    assert_eq!(processed["file_id"], "file_00ab");
    assert_eq!(processed["index_for_retrieval"], true);

    upstream.answer(
        "files.2",
        json!({"status":200,"body":{"status":"error","error_code":"over_user_quota"}}),
    );
    assert_eq!(
        attach("?name=note.txt", "text/plain"),
        (
            422,
            json!({"reason":"ChatGPT answered 200: over_user_quota"})
        )
    );
    upstream.answer("files.3", entry.clone());
    upstream.answer(
        "files-process_upload_stream.2",
        json!({"lines":[{"event":"file.processing.started","extra":null}]}),
    );
    let (status, answer) = attach("?name=note.txt", "text/plain");
    assert_eq!(status, 422);
    assert_eq!(
        answer["reason"],
        "ChatGPT answered 200 to the processing of the file, with no completed event."
    );
    upstream.answer("files.4", entry);
    upstream.answer("store", json!({"status":403}));
    let (status, answer) = attach("?name=note.txt", "text/plain");
    assert_eq!(status, 422);
    assert_eq!(
        answer["reason"],
        "The file store answered 403 to the upload."
    );
    let requests = upstream.requests("files").len();
    assert_eq!(attach("?name=%20", "text/plain").0, 400);
    assert_eq!(attach("?name=note.txt", "text").0, 400);
    assert_eq!(upstream.requests("files").len(), requests);
}

#[test]
fn search() {
    let dir = offline_profile();
    let profile = dir.path();
    sign_in(profile, "alpha");
    let upstream = Upstream::start(profile);
    let recorded = Recorded::read();
    let _service = upstream.service(profile);
    unpaced(profile);
    let (page, chats) = (Page::open(profile), Chats::open(profile));
    chats.post("view", &json!({}));
    let mut events = page.events();
    let [reply, user, absent] = std::array::from_fn(|_| Uuid::new_v4().to_string());
    let mut store = |chat: &str, question: &str, answer: &str| {
        let mut stored = recorded
            .turn(chat, "client-created-root", "reply-1", false)
            .1;
        let nodes = &mut stored["body"]["mapping"];
        nodes["OUTGOING"]["message"]["content"] = json!({"content_type":"text","parts":[question]});
        nodes["reply-1"]["message"]["content"] = json!({"content_type":"text","parts":[answer]});
        upstream.answer(chat, stored);
        chats.post("sync", &json!({"scope":"chat","id":chat}));
        let read = next(&mut events, |event| event["kind"] == "chat");
        assert_eq!(read["state"], "verified");
    };
    let long = format!(
        "{} The quasar token belongs only to this reply.",
        "Fixture ".repeat(20)
    );
    store(&reply, "Fixture question alpha.", &long);
    store(
        &user,
        "The walnut token belongs only to this message.",
        "Fixture answer beta.",
    );
    let db = Connection::open(profile.join("chat-on-steroids/browser-chat/alpha.sqlite")).unwrap();
    db.execute(
        "insert into chat(id,title,create_time,update_time,archived,pinned,index_hash,state)
        values(?,'Fixture absent',1,1,0,0,'','absent')",
        [&absent],
    )
    .unwrap();
    let requests = upstream.requests(&format!("conversation/{reply}")).len();
    let find = |text: &str, scope: &str| {
        let (status, result) = page.read(&format!("organize/search?scope={scope}&q={text}"));
        assert_eq!(status, 200, "{result}");
        assert_eq!(result["missing"], 1);
        assert_eq!(result["missingIds"], json!([absent]));
        result["items"].as_array().unwrap().clone()
    };
    let hits = find("quaser", "assistant");
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0]["id"], reply);
    assert_eq!(hits[0]["messageId"], "reply-1");
    assert!(hits[0]["score"].as_f64().unwrap() > 0.0);
    let fragment = hits[0]["fragment"].as_str().unwrap();
    assert!(
        fragment.contains("quasar") && fragment.len() <= 180,
        "{fragment}"
    );
    assert_eq!(find("quaser", "user"), [] as [Value; 0]);
    let hits = find("walnot", "user");
    assert_eq!((hits.len(), &hits[0]["id"]), (1, &json!(user)));
    assert_eq!(find("walnot", "assistant"), [] as [Value; 0]);
    assert_eq!(find("token%20belon", "both").len(), 2);
    assert_eq!(find("quasar%20walnut", "both"), [] as [Value; 0]);
    assert_eq!(find("%22%20-", "both"), [] as [Value; 0]);
    store(
        &reply,
        "Fixture question alpha.",
        "The answer is now a pulsar.",
    );
    assert_eq!(find("quasar", "both"), [] as [Value; 0]);
    assert_eq!(find("pulsar", "both").len(), 1);
    assert_eq!(page.read("organize/search?scope=other&q=a").0, 400);
    assert_eq!(page.read("organize/search?scope=both&q=%20").0, 400);
    assert_eq!(
        upstream.requests(&format!("conversation/{reply}")).len(),
        requests + 1
    );
}

#[test]
fn attachments() {
    let dir = offline_profile();
    let profile = dir.path();
    sign_in(profile, "alpha");
    let upstream = Upstream::start(profile);
    let recorded = Recorded::read();
    let _service = upstream.service(profile);
    unpaced(profile);
    let (page, chats) = (Page::open(profile), Chats::open(profile));
    chats.post("view", &json!({}));
    let mut events = page.events();
    let chat = Uuid::new_v4().to_string();
    let mut stored = recorded
        .turn(&chat, "client-created-root", "reply-1", false)
        .1;
    let nodes = &mut stored["body"]["mapping"];
    let picture = |pointer: &str| json!({"content_type":"image_asset_pointer","asset_pointer":pointer,"size_bytes":4});
    let question = &mut nodes["OUTGOING"]["message"];
    question["metadata"] = json!({"attachments":[{"id":"file-note","name":"note.txt","mime_type":"text/plain","size":5}]});
    question["content"] = json!({"content_type":"multimodal_text","parts":[
        picture("file-service://file-note"), picture("sediment://file_picture"), "Read these."]});
    nodes["OUTGOING"]["children"] = json!(["call"]);
    nodes["call"] = json!({"id":"call","parent":"OUTGOING","children":["result"],"message":{
        "id":"call","author":{"role":"assistant"},"recipient":"files","metadata":{},
        "content":{"content_type":"code","text":"open"}}});
    nodes["result"] = json!({"id":"result","parent":"call","children":["hidden"],"message":{
        "id":"result","author":{"role":"tool","name":"files"},"recipient":"all",
        "metadata":{"attachments":[
            {"id":"file_zip","name":"out.zip","mime_type":"application/zip","size":4},
            {"id":"file_shown","name":"shown.png","mime_type":"image/png","size":7,
                "display_files_from_actions_ext":true}]},
        "content":{"content_type":"multimodal_text","parts":[
            picture("sediment://ab12#file_document#p_1.cd34.jpg"),
            picture("sediment://ab12#file_document#p_2.cd35.jpg")]}}});
    nodes["hidden"] = json!({"id":"hidden","parent":"result","children":["reply-1"],"message":{
        "id":"hidden","author":{"role":"tool","name":"files"},"recipient":"all",
        "metadata":{"is_visually_hidden_from_conversation":true,
            "attachments":[{"id":"file_hidden","name":"hidden.txt","mime_type":"text/plain","size":1}]},
        "content":{"content_type":"text","parts":["private trace"]}}});
    nodes["reply-1"]["parent"] = json!("hidden");
    nodes["reply-1"]["message"]["content"]["parts"] =
        json!(["The table is [here](sandbox:/mnt/data/My%20table.csv)."]);
    upstream.answer(&chat, stored);
    assert_eq!(page.read(&format!("chat?id={chat}")).0, 202);
    next(&mut events, |event| event["kind"] == "chat");

    let opened = || page.read(&format!("chat?id={chat}")).1["messages"].take();
    let shown = |files: &Value| {
        let fields = |file: &Value| {
            assert!(
                file["id"]
                    .as_str()
                    .unwrap()
                    .starts_with(&format!("{chat}."))
            );
            json!([file["name"], file["mimeType"], file["size"], file["stored"]])
        };
        files
            .as_array()
            .unwrap()
            .iter()
            .map(fields)
            .collect::<Value>()
    };
    let messages = opened();
    assert_eq!(
        shown(&messages[0]["attachments"]),
        json!([
            ["note.txt", "text/plain", 5, false],
            ["file_picture", "image/png", 4, false]
        ])
    );
    let results = &messages[1]["steps"][1]["attachments"];
    assert_eq!(
        shown(results),
        json!([
            ["out.zip", "application/zip", 4, false],
            ["file_document", null, null, false]
        ])
    );
    let replied = &messages[1]["attachments"];
    assert_eq!(
        shown(replied),
        json!([
            ["shown.png", "image/png", 7, false],
            ["My table.csv", null, null, false]
        ])
    );
    let reads = || {
        fs::read_to_string(upstream.answers.join("requests"))
            .unwrap()
            .lines()
            .map(|line| serde_json::from_str::<Value>(line).unwrap())
            .filter(|entry| entry["path"] != format!("conversation/{chat}"))
            .collect::<Vec<_>>()
    };
    assert_eq!(reads(), [] as [Value; 0]);

    let success = |address: &str| json!({"status":200,"body":{"status":"success","download_url":address,"mime_type":null}});
    let signed = "https://chatgpt.com/backend-api/estuary/content?id=file_zip&sig=private";
    upstream.answer("files-download-file_zip", success(signed));
    upstream.answer("estuary-content.1", json!({"hex":"00ff0d0a"}));
    let id = &results[0]["id"];
    let store = |id: &Value| chats.post("attachment", &json!({"id":id}));
    let load = |id: &Value| {
        let route = format!(
            "http://127.0.0.1:8780/api/attachment?id={}",
            id.as_str().unwrap()
        );
        let reply = page
            .client
            .get(route)
            .header("x-cos-chat", &page.key)
            .send()
            .unwrap();
        (reply.status().as_u16(), reply.bytes().unwrap())
    };
    assert_eq!(load(id).0, 404);
    std::thread::scope(|scope| {
        let clicks = [(); 2].map(|()| scope.spawn(|| store(id)));
        for click in clicks {
            assert_eq!(click.join().unwrap(), (200, json!({"stored":true})));
        }
    });
    let sent = reads();
    assert_eq!(sent.len(), 2, "{sent:?}");
    assert_eq!(sent[0]["path"], "files/download/file_zip");
    assert_eq!(
        sent[0]["query"],
        format!("conversation_id={chat}&inline=false")
    );
    assert_eq!(sent[1]["path"], "estuary/content");
    assert_eq!(sent[1]["query"], "id=file_zip&sig=private");
    assert!(sent.iter().all(|entry| entry["authorized"] == true));
    let (status, bytes) = load(id);
    assert_eq!((status, bytes.as_ref()), (200, [0, 255, 13, 10].as_slice()));
    assert_eq!(store(id), (200, json!({"stored":true})));
    assert_eq!(reads().len(), 2);
    assert_eq!(opened()[1]["steps"][1]["attachments"][0]["stored"], true);

    let table = &replied[1]["id"];
    assert_eq!(
        store(table),
        (404, json!({"error":"ChatGPT answered 404: absent"}))
    );
    let refused = reads().pop().unwrap();
    assert_eq!(
        refused["path"],
        format!("conversation/{chat}/interpreter/download")
    );
    assert_eq!(
        refused["query"],
        "message_id=reply-1&sandbox_path=%2Fmnt%2Fdata%2FMy%20table.csv"
    );
    assert_eq!(load(table).0, 404);
    let picture = &messages[0]["attachments"][1]["id"];
    for address in [
        "https://chatgpt.com.example.org/backend-api/estuary/content?id=a",
        "https://chatgpt.com/backend-api/me?id=a",
    ] {
        upstream.answer("files-download-file_picture", success(address));
        assert_eq!(store(picture).0, 502);
    }
    upstream.answer("files-download-file_picture", success(signed));
    upstream.answer("estuary-content.2", json!({"hex":"00"}));
    assert_eq!(store(picture).0, 502);
    assert_eq!(store(&json!(format!("{chat}.{}", "0".repeat(64)))).0, 404);
    assert_eq!(store(&json!("../alpha.sqlite")).0, 400);
    let folder = profile.join("chat-on-steroids/browser-chat/alpha.attachments");
    assert_eq!(fs::read_dir(folder).unwrap().count(), 1);
    let log = page.read(&format!("log?chat={chat}")).1.to_string();
    assert!(
        log.contains("/backend-api/estuary/content") && !log.contains("private"),
        "{log}"
    );
}

#[test]
fn list_pages() {
    let dir = offline_profile();
    let profile = dir.path();
    sign_in(profile, "alpha");
    let upstream = Upstream::start(profile);
    let _service = upstream.service(profile);
    unpaced(profile);
    let page = Page::open(profile);
    Chats::open(profile).post("view", &json!({}));
    let chat = Uuid::new_v4().to_string();
    let answer = |name: &str, body: Value| upstream.answer(name, json!({"status":200,"body":body}));
    let read = |query: &str| {
        let (status, answer) = page.read(&format!("account?list={query}"));
        assert_eq!(status, 200, "{answer}");
        assert!(answer["error"].is_null(), "{answer}");
        assert!(chrono::DateTime::parse_from_rfc3339(answer["at"].as_str().unwrap()).is_ok());
        answer
    };
    let sent = |path: &str, field: &str| {
        let requests = upstream.requests(path);
        requests
            .iter()
            .map(|entry| entry[field].clone())
            .collect::<Value>()
    };

    let link = |id: &str| {
        json!({"id":id,"title":"Coends","conversation_id":chat,"create_time":"2026-12-02T10:00:00.000000+00:00",
        "update_time":"2026-12-03T10:00:00.000000+00:00","shared_by":null})
    };
    for (n, id) in ["share-1", "share-2"].into_iter().enumerate() {
        answer(
            &format!("shared_conversations.{}", n + 1),
            json!({"items":[link(id)],"total":2,"limit":1,"offset":n}),
        );
    }
    let shown = |id: &str| json!([{"id":id,"title":"Coends","chat":chat,"createdAt":"2026-12-02T10:00:00.000Z"}]);
    let first = read("links");
    assert_eq!(first["items"], shown("share-1"));
    assert_eq!(first["cursor"], "1");
    let next = read("links&cursor=1");
    assert_eq!(next["items"], shown("share-2"));
    assert!(next["cursor"].is_null());
    assert_eq!(
        sent("shared_conversations", "query"),
        json!(["order=created", "order=created&offset=1"])
    );

    answer(
        "my-recent-image_gen",
        json!({"cursor":"next image","items":[{"id":"gen-1","title":"A torus","conversation_id":chat,
            "message_id":"reply-1","asset_pointer":"sediment://file_torus","url":"https://chatgpt.com/x",
            "width":1024,"height":768,"created_at":1764669600.5,"is_archived":false,"output_blocked":false,
            "encodings":{"thumbnail":{"path":"x"}}}]}),
    );
    let images = read("images");
    assert_eq!(
        images["items"],
        json!([{"id":format!("{chat}.file_torus"),"title":"A torus","chat":chat,"message":"reply-1",
            "width":1024,"height":768,"createdAt":"2025-12-02T10:00:00.500Z","stored":false}])
    );
    assert_eq!(images["cursor"], "next image");
    read("images&cursor=next%20image");
    assert_eq!(
        sent("my/recent/image_gen", "query"),
        json!(["limit=25", "limit=25&after=next+image"])
    );

    answer(
        "files-library",
        json!({"cursor":"more","items":[{"id":"libfile_1","file_id":"file_1","file_name":"notes.pdf",
            "mime_type":"application/pdf","file_size_bytes":2048,"library_file_category":"document",
            "state":"ready","directory_id":null,"origination_thread_id":null,
            "origination_message_id":null,"updated_at":"2026-12-02T10:00:00Z","trashed_at":null}]}),
    );
    answer(
        "files-library-storage-usage",
        json!({"plan_type":"pro","used_bytes":2048,"allowed_bytes":4096,"remaining_bytes":2048}),
    );
    let files = read("files");
    assert_eq!(
        files["items"],
        json!([{"id":"libfile_1","name":"notes.pdf","mimeType":"application/pdf","size":2048,
            "category":"document","chat":null,"updatedAt":"2026-12-02T10:00:00.000Z"}])
    );
    assert_eq!(
        files["usage"],
        json!({"usedBytes":2048,"allowedBytes":4096})
    );
    read("files&cursor=more");
    assert_eq!(
        sent("files/library", "body"),
        json!([{"limit":25,"cursor":null},{"limit":25,"cursor":"more"}])
    );
    assert_eq!(upstream.requests("files/library/storage/usage").len(), 1);

    answer(
        "ps-plugins-installed",
        json!({"pagination":{"limit":1000,"next_page_token":null},"plugins":[{"id":"plugin-1",
            "name":"local-tools","scope":"USER","status":"ENABLED","enabled":true,
            "release":{"display_name":"Local tools","interface":{"short_description":"Tools of this computer",
                "developer_name":"Owner"}}}]}),
    );
    let plugins = read("plugins");
    assert_eq!(
        plugins["items"],
        json!([{"id":"plugin-1","name":"Local tools","description":"Tools of this computer",
            "developer":"Owner","scope":"USER","status":"ENABLED","enabled":true}])
    );
    assert!(plugins["cursor"].is_null());
    assert_eq!(
        sent("ps/plugins/installed", "query"),
        json!(["limit=1000&includeExtensions=true"])
    );

    answer(
        "automations.1",
        json!({"cursor":"later","items":[{"id":"task-1","title":"Read arXiv","schedule":"RRULE:FREQ=DAILY",
            "display_schedule":"Daily at 8:00 AM","default_timezone":"Asia/Manila","is_enabled":true,
            "status":"active","conversation_id":chat,"next_run_times":["2026-12-25T00:00:00Z"],
            "last_run_time":null,"can_run_manually":true,"can_delete":true}]}),
    );
    answer(
        "automations.2",
        json!({"cursor":null,"items":[{"id":"task-2","title":"Read once","schedule":"RRULE:COUNT=1",
            "display_schedule":null,"default_timezone":"Asia/Manila","is_enabled":false,
            "status":"finished","conversation_id":chat,"next_run_times":[],
            "last_run_time":"2026-12-01T00:00:00Z","can_run_manually":false,"can_delete":true}]}),
    );
    let tasks = read("tasks&filter=scheduled");
    assert_eq!(
        tasks["items"],
        json!([{"id":"task-1","title":"Read arXiv","schedule":"Daily at 8:00 AM","timeZone":"Asia/Manila",
            "enabled":true,"chat":chat,"nextRunAt":"2026-12-25T00:00:00.000Z","lastRunAt":null}])
    );
    let finished = read("tasks&filter=finished&cursor=later");
    assert_eq!(
        finished["items"],
        json!([{"id":"task-2","title":"Read once","schedule":"RRULE:COUNT=1","timeZone":"Asia/Manila",
            "enabled":false,"chat":chat,"nextRunAt":null,"lastRunAt":"2026-12-01T00:00:00.000Z"}])
    );
    assert_eq!(
        sent("automations", "query"),
        json!([
            "filter=scheduled&limit=25",
            "filter=finished&limit=25&cursor=later"
        ])
    );
    for query in ["other", "tasks", "links&filter=paused"] {
        assert_eq!(
            page.read(&format!("account?list={query}")).0,
            400,
            "{query}"
        );
    }
}

#[test]
fn list_failure() {
    let dir = offline_profile();
    let profile = dir.path();
    sign_in(profile, "alpha");
    let upstream = Upstream::start(profile);
    let _service = upstream.service(profile);
    unpaced(profile);
    let page = Page::open(profile);
    Chats::open(profile).post("view", &json!({}));
    let read = |query: &str| {
        let (status, answer) = page.read(&format!("account?list={query}"));
        assert_eq!(status, 200, "{answer}");
        answer
    };
    let refused = json!("ChatGPT answered 404: absent");
    assert_eq!(
        read("links"),
        json!({"items":null,"cursor":null,"at":null,"error":refused})
    );
    upstream.answer(
        "shared_conversations.2",
        json!({"status":200,"body":{"items":[{"id":"share-1","title":"Coends",
            "conversation_id":"chat-1","create_time":1,"update_time":1}],"total":2,"limit":1,"offset":0}}),
    );
    let mut stored = read("links");
    assert_eq!(stored["items"][0]["id"], "share-1");
    assert!(stored["error"].is_null());
    assert!(read("links&cursor=1")["items"].is_null());
    stored["error"] = refused;
    assert_eq!(read("links"), stored);
    assert!(read("tasks&filter=paused")["items"].is_null());
    assert_eq!(upstream.requests("shared_conversations").len(), 4);
}

#[test]
fn list_fields() {
    let dir = offline_profile();
    let profile = dir.path();
    sign_in(profile, "alpha");
    let upstream = Upstream::start(profile);
    let _service = upstream.service(profile);
    unpaced(profile);
    let page = Page::open(profile);
    Chats::open(profile).post("view", &json!({}));
    let read = || page.read("account?list=links").1;
    let answer = |n: usize, item: Value| {
        upstream.answer(
            &format!("shared_conversations.{n}"),
            json!({"status":200,"body":{"items":[item],"total":1,"limit":50,"offset":0}}),
        );
    };
    let whole = json!({"id":"share-1","title":"Coends","conversation_id":"chat-1","create_time":1});
    let mut partial = whole.clone();
    partial.as_object_mut().unwrap().remove("conversation_id");
    let reason = "The answer of ChatGPT has no field conversation_id";
    answer(1, partial.clone());
    let lacking = read();
    assert_eq!(lacking["error"], reason);
    assert!(lacking["items"].is_null());
    answer(2, whole);
    let mut stored = read();
    assert!(stored["error"].is_null(), "{stored}");
    partial["id"] = json!("share-2");
    answer(3, partial);
    stored["error"] = json!(reason);
    assert_eq!(read(), stored);
}

#[test]
fn library_image() {
    let dir = offline_profile();
    let profile = dir.path();
    sign_in(profile, "alpha");
    let upstream = Upstream::start(profile);
    let _service = upstream.service(profile);
    unpaced(profile);
    let (page, chats) = (Page::open(profile), Chats::open(profile));
    chats.post("view", &json!({}));
    let chat = Uuid::new_v4().to_string();
    upstream.answer(
        "my-recent-image_gen",
        json!({"status":200,"body":{"cursor":null,"items":[{"id":"gen-1","title":"A torus",
            "conversation_id":chat,"message_id":"reply-1","asset_pointer":"sediment://file_torus",
            "width":2,"height":1,"created_at":1}]}}),
    );
    let image = || page.read("account?list=images").1["items"][0].take();
    let load = |id: &str| {
        let route = format!("http://127.0.0.1:8780/api/attachment?id={id}");
        let request = page.client.get(route).header("x-cos-chat", &page.key);
        let reply = request.send().unwrap();
        (reply.status().as_u16(), reply.bytes().unwrap())
    };
    let shown = image();
    assert_eq!(shown["stored"], false, "{shown}");
    let id = shown["id"].as_str().unwrap();
    assert_eq!(load(id).0, 404);
    let store = || chats.post("attachment", &json!({"id":id}));
    assert_eq!(store().0, 404);
    upstream.answer(
        "files-download-file_torus",
        json!({"status":200,"body":{"status":"success","file_name":"torus.png","file_size_bytes":4,
            "download_url":"https://chatgpt.com/backend-api/estuary/content?id=file_torus&sig=private"}}),
    );
    upstream.answer("estuary-content", json!({"hex":"00ff0d0a"}));
    assert_eq!(store(), (200, json!({"stored":true})));
    let requests = upstream.requests("files/download/file_torus");
    assert_eq!(
        requests[1]["query"],
        format!("conversation_id={chat}&inline=false")
    );
    assert_eq!(load(id), (200, vec![0, 255, 13, 10].into()));
    assert_eq!(store(), (200, json!({"stored":true})));
    assert_eq!(upstream.requests("files/download/file_torus").len(), 2);
    assert_eq!(image()["stored"], true);
}

#[test]
fn project_files() {
    let dir = offline_profile();
    let profile = dir.path();
    sign_in(profile, "alpha");
    let upstream = Upstream::start(profile);
    let _service = upstream.service(profile);
    unpaced(profile);
    let (page, chats) = (Page::open(profile), Chats::open(profile));
    chats.post("view", &json!({}));
    Connection::open(profile.join("chat-on-steroids/browser-chat/alpha.sqlite"))
        .unwrap()
        .execute(
            "insert into project(id,name) values('g-p-first','First')",
            [],
        )
        .unwrap();
    let project = page.read("projects").1["items"][0]["id"].take();
    let project = project.as_str().unwrap();
    upstream.answer(
        "files",
        json!({"status":200,"body":{"status":"success","file_id":"file_00ab",
            "upload_url":"https://chatgpt.com/store/raw?sig=x"}}),
    );
    upstream.answer(
        "files-process_upload_stream",
        json!({"lines":[{"file_id":"file_00ab","event":"file.processing.completed","extra":null}]}),
    );
    let reply = page
        .client
        .post(format!(
            "http://127.0.0.1:8780/api/upload?name=note.txt&project={project}"
        ))
        .header("x-cos-chat", &page.key)
        .header("content-type", "text/plain")
        .body("hello")
        .send()
        .unwrap();
    assert_eq!(reply.status(), 200);
    let file = reply.json::<Value>().unwrap();
    assert_eq!(file["id"], "file_00ab");
    assert_eq!(
        upstream.requests("files")[0]["body"],
        json!({"file_name":"note.txt","file_size":5,"mime_type":"text/plain","gizmo_id":"g-p-first",
            "use_case":"gizmo","reset_rate_limits":false,"supports_direct_azure_multipart":false,
            "timezone_offset_min":0})
    );
    assert_eq!(
        upstream.requests("files/process_upload_stream")[0]["body"],
        json!({"entry_surface":"project_sources","file_id":"file_00ab","file_name":"note.txt",
            "gizmo_id":"g-p-first","index_for_retrieval":true,"mime_type":"text/plain",
            "use_case":"gizmo"})
    );

    let add = json!({"kind":"projectFileAdd","id":project,"operation":Uuid::new_v4(),"file":"file_00ab",
        "name":"note.txt","mime":"text/plain","size":5,"lastModified":1766534400000_i64});
    let done = json!({"status":200,"body":{"resource":{},"error":null}});
    upstream.answer("projects-g-p-first-files", done.clone());
    let (status, added) = chats.post("operation", &add);
    assert_eq!(
        (status, &added["state"]),
        (200, &json!("confirmed")),
        "{added}"
    );
    assert_eq!(chats.post("operation", &add).1, added);
    let requests = upstream.requests("projects/g-p-first/files");
    assert_eq!(requests.len(), 1);
    assert_eq!(
        requests[0]["body"],
        json!({"files":[{"file_id":"file_00ab","last_modified":1766534400000_i64,"location":"fs",
            "name":"note.txt","size":5,"type":"text/plain"}]})
    );

    let remove = json!({"kind":"projectFileRemove","id":project,"file":"file_00ab"});
    let (_, refused) = chats.post("operation", &remove);
    assert_eq!(refused["state"], "refused");
    assert_eq!(refused["reason"], "ChatGPT refused the change (HTTP 404)");
    upstream.answer("projects-g-p-first-files-file_00ab", done);
    assert_eq!(chats.post("operation", &remove).1["state"], "confirmed");
}

#[test]
fn gpt_name() {
    let dir = offline_profile();
    let profile = dir.path();
    sign_in(profile, "alpha");
    let upstream = Upstream::start(profile);
    let recorded = Recorded::read();
    let _service = upstream.service(profile);
    unpaced(profile);
    let (page, chats) = (Page::open(profile), Chats::open(profile));
    chats.post("view", &json!({}));
    let mut events = page.events();
    let mut open = |gpt: &str| {
        let chat = Uuid::new_v4().to_string();
        let mut answer = recorded
            .turn(&chat, "client-created-root", "reply-1", false)
            .1;
        answer["body"]["gizmo_id"] = json!(gpt);
        answer["body"]["gizmo_type"] = json!("gpt");
        upstream.answer(&chat, answer);
        assert_eq!(page.read(&format!("chat?id={chat}")).0, 202);
        next(&mut events, |event| event["kind"] == "chat");
        let mut shown = page.read(&format!("chat?id={chat}")).1;
        if shown["gpt"]["name"].is_null() {
            next(&mut events, |event| {
                event["kind"] == "gpt" && event["id"] == chat
            });
            shown = page.read(&format!("chat?id={chat}")).1;
        }
        shown["gpt"].take()
    };
    upstream.answer(
        "gizmos-g-6b2d",
        json!({"status":200,"body":{"gizmo":{"id":"g-6b2d","display":{"name":"Proof reader"}}}}),
    );
    for _ in 0..2 {
        assert_eq!(open("g-6b2d"), json!({"id":"g-6b2d","name":"Proof reader"}));
    }
    assert_eq!(upstream.requests("gizmos/g-6b2d").len(), 1);
    assert_eq!(open("g-public"), json!({"id":"g-public","name":null}));
    assert_eq!(upstream.requests("gizmos/g-public").len(), 1);
}

#[test]
fn project_settings() {
    let dir = offline_profile();
    let profile = dir.path();
    sign_in(profile, "alpha");
    let upstream = Upstream::start(profile);
    let _service = upstream.service(profile);
    unpaced(profile);
    let (page, chats) = (Page::open(profile), Chats::open(profile));
    chats.post("view", &json!({}));
    Connection::open(profile.join("chat-on-steroids/browser-chat/alpha.sqlite"))
        .unwrap()
        .execute(
            "insert into project(id,name) values('g-p-first','First')",
            [],
        )
        .unwrap();
    let project = page.read("projects").1["items"][0]["id"].take();
    let project = project.as_str().unwrap();
    let read = || {
        let (status, answer) = page.read(&format!("project/settings?id={project}"));
        assert_eq!(status, 200, "{answer}");
        answer
    };
    let refused = json!("ChatGPT answered 404: absent");
    assert_eq!(
        read(),
        json!({"name":null,"instructions":null,"emoji":null,"theme":null,"memoryScope":null,
            "files":null,"at":null,"error":refused})
    );
    let change = |fields: Value| {
        let mut body = json!({"kind":"projectSettings","id":project});
        body.as_object_mut()
            .unwrap()
            .extend(fields.as_object().unwrap().clone());
        chats.post("operation", &body)
    };
    let (_, unread) = change(json!({"instructions":"Use categories."}));
    assert_eq!(
        (&unread["state"], &unread["reason"]),
        (&json!("refused"), &refused)
    );
    assert!(upstream.requests("projects/g-p-first").is_empty());

    let gizmo = |instructions: &str, theme: Value, scope: &str| {
        json!({"id":"g-p-first","instructions":instructions,"memory_scope":scope,
            "display":{"name":"First","emoji":"book","theme":theme}})
    };
    let file = json!({"id":"6b2d3c41","file_id":"file_00ab","name":"note.txt","type":"text/plain","size":10,
        "created_at":"2026-12-24T15:37:37.243821+00:00","last_modified":1766534400000_i64,"location":"fs"});
    upstream.answer(
        "gizmos-g-p-first",
        json!({"status":200,"body":{"gizmo":gizmo("Be brief.", json!("#0088FF"), "global"),
            "tools":[],"files":[file]}}),
    );
    let mut held = read();
    assert!(held["at"].is_string());
    held["at"] = Value::Null;
    assert_eq!(
        held,
        json!({"name":"First","instructions":"Be brief.","emoji":"book","theme":"#0088FF",
            "memoryScope":"global","files":[{"id":"file_00ab","name":"note.txt",
            "mimeType":"text/plain","size":10}],"at":null,"error":null})
    );

    upstream.answer(
        "projects-g-p-first",
        json!({"status":200,"body":{"resource":{"gizmo":gizmo("Use categories.", Value::Null, "project_v2")},
            "error":null}}),
    );
    let (status, done) =
        change(json!({"instructions":"Use categories.","theme":null,"memoryScope":"project_v2"}));
    assert_eq!(
        (status, &done["state"]),
        (200, &json!("confirmed")),
        "{done}"
    );
    let sent = upstream.requests("projects/g-p-first");
    assert_eq!(
        sent[0]["body"],
        json!({"name":"First","instructions":"Use categories.","emoji":"book","theme":null,
            "memory_scope":"project_v2"})
    );
    assert_eq!(change(json!({"name":"Second"})).1["state"], "accepted");
    assert_eq!(
        upstream.requests("projects/g-p-first")[1]["body"],
        json!({"name":"Second","instructions":"Be brief.","emoji":"book","theme":"#0088FF"})
    );
    for fields in [json!({}), json!({"name":" "})] {
        assert_eq!(change(fields).0, 400);
    }
    let unknown = page
        .client
        .post("http://127.0.0.1:8780/api/operation")
        .header("x-cos-chat", &page.key)
        .json(&json!({"kind":"projectSettings","id":project,"memoryScope":"unset"}))
        .send()
        .unwrap();
    assert!(unknown.status().is_client_error());
    assert_eq!(upstream.requests("projects/g-p-first").len(), 2);
}

#[test]
fn project_without_link() {
    let dir = offline_profile();
    let profile = dir.path();
    sign_in(profile, "alpha");
    let upstream = Upstream::start(profile);
    let _service = upstream.service(profile);
    unpaced(profile);
    let (page, chats) = (Page::open(profile), Chats::open(profile));
    let (_, tree) = chats.post(
        "organize",
        &json!({"kind":"project.new","name":"Notes","parent":null}),
    );
    let project = tree["items"][0]["id"].as_str().unwrap();
    let refusal = (409, json!({"error":"Not a ChatGPT project"}));
    for change in [
        json!({"kind":"projectSettings","id":project,"name":"Second"}),
        json!({"kind":"projectFileRemove","id":project,"file":"file_00ab"}),
        json!({"kind":"projectFileAdd","id":project,"file":"file_00ab","name":"note.txt",
            "mime":"text/plain","size":5,"lastModified":0}),
    ] {
        assert_eq!(chats.post("operation", &change), refusal);
    }
    assert_eq!(
        page.read(&format!("project/settings?id={project}")),
        refusal
    );
    let reply = page
        .client
        .post(format!(
            "http://127.0.0.1:8780/api/upload?name=note.txt&project={project}"
        ))
        .header("x-cos-chat", &page.key)
        .header("content-type", "text/plain")
        .body("hello")
        .send()
        .unwrap();
    assert_eq!(
        (reply.status().as_u16(), reply.json::<Value>().unwrap()),
        refusal
    );
    assert!(!upstream.answers.join("requests").exists());
}

fn models() -> Value {
    let preset = |title: &str, slug: &str, effort: Option<&str>| {
        let mut preset =
            json!({"title":title,"model_slug":slug,"lane":"auto","preset_type":"available"});
        if let Some(effort) = effort {
            preset["thinking_effort"] = json!(effort);
        }
        preset
    };
    let version = |id: &str, name: &str, presets: Vec<Value>| {
        json!({"id":id,"display_text":name,"display_text_full":format!("ChatGPT {name}"),
            "slugs":[],"enabled":true,"intelligence_presets":presets})
    };
    let presets = |instant: &str, thinking: &str| {
        vec![
            preset("Instant", instant, None),
            preset("Medium", thinking, Some("standard")),
            preset("High", thinking, Some("extended")),
            preset("Extra High", thinking, Some("max")),
        ]
    };
    let mut latest = presets("gpt-6-2-instant", "gpt-6-2-thinking");
    latest.push(preset("Pro", "gpt-6-pro", None));
    json!({"title":"Latest","models":[],"default_model_slug":"gpt-6-2","versions":[
        version("latest", "Latest", latest),
        version("6", "6", presets("gpt-6-instant", "gpt-6-thinking")),
        version("5.6", "5.6", Vec::new()),
    ]})
}

#[test]
fn version_send() {
    let dir = offline_profile();
    let profile = dir.path();
    sign_in(profile, "alpha");
    let upstream = Upstream::start(profile);
    let recorded = Recorded::read();
    let _service = upstream.service(profile);
    unpaced(profile);
    let (page, chats) = (Page::open(profile), Chats::open(profile));
    upstream.answer("models", json!({"status":200,"body":models()}));
    let (status, list) = page.read("account?list=models");
    assert_eq!(status, 200, "{list}");
    assert!(list["error"].is_null(), "{list}");
    assert!(list["cursor"].is_null());
    assert_eq!(
        list["items"][1],
        json!({"id":"6","name":"6","powers":[
            {"power":"instant","model":"gpt-6-instant","effort":null},
            {"power":"medium","model":"gpt-6-thinking","effort":"standard"},
            {"power":"high","model":"gpt-6-thinking","effort":"extended"},
            {"power":"extraHigh","model":"gpt-6-thinking","effort":"max"}]})
    );
    assert_eq!(list["items"][0]["powers"][4]["power"], "pro");
    assert_eq!(
        list["items"][2],
        json!({"id":"5.6","name":"5.6","powers":[]})
    );

    for (n, (version, power, model, effort)) in [
        (json!("6"), "high", "gpt-6-thinking", json!("extended")),
        (Value::Null, "instant", "gpt-6-2-instant", Value::Null),
    ]
    .into_iter()
    .enumerate()
    {
        let chat = Uuid::new_v4().to_string();
        let (events, stored) = recorded.turn(&chat, "client-created-root", "reply-1", false);
        upstream.answer(
            &format!("f-conversation.{}", n + 1),
            json!({"chat":chat,"events":events}),
        );
        upstream.answer(&chat, stored);
        let operation = Uuid::new_v4().to_string();
        let (status, receipt) = chats.post(
            "send",
            &json!({"operation":operation,"kind":"next","text":"What is a coend?","power":power,
                "version":version,"conversationId":null,"parentId":null}),
        );
        assert_eq!(status, 202, "{receipt}");
        let receipt = chats.ended(&operation);
        assert_eq!(receipt["state"], "terminalConfirmed", "{receipt}");
        let sent = upstream.requests("f/conversation")[n]["body"].take();
        assert_eq!(sent["model"], model);
        assert_eq!(sent["thinking_effort"], effort);
    }
    assert_eq!(upstream.requests("models").len(), 1);
}

#[test]
fn version_absent() {
    let dir = offline_profile();
    let profile = dir.path();
    sign_in(profile, "alpha");
    let upstream = Upstream::start(profile);
    let _service = upstream.service(profile);
    unpaced(profile);
    let (page, chats) = (Page::open(profile), Chats::open(profile));
    let refused = |version: Value, power: Value| {
        chats.post(
            "send",
            &json!({"operation":Uuid::new_v4().to_string(),"kind":"next","text":"What is a coend?",
                "power":power,"version":version,"conversationId":null,"parentId":null}),
        )
    };
    assert_eq!(
        refused(json!("6"), json!("high")),
        (
            409,
            json!({"error":"The list of model versions is not stored"})
        )
    );
    upstream.answer("models", json!({"status":200,"body":models()}));
    assert!(page.read("account?list=models").1["error"].is_null());
    for (version, power, reason) in [
        ("6", "pro", "Version 6 has no position pro"),
        ("5.6", "instant", "Version 5.6 has no position instant"),
        ("4", "high", "The stored list has no version 4"),
    ] {
        assert_eq!(
            refused(json!(version), json!(power)),
            (409, json!({"error":reason}))
        );
    }
    assert_eq!(refused(json!("6"), Value::Null).0, 400);
    assert_eq!(page.read("sends").1["items"], json!([]));
    assert!(upstream.requests("f/conversation").is_empty());
}

#[test]
fn version_view() {
    let dir = offline_profile();
    let profile = dir.path();
    sign_in(profile, "alpha");
    let upstream = Upstream::start(profile);
    let service = upstream.service(profile);
    let chats = Chats::open(profile);
    let (status, saved) = chats.post("view", &json!({"power":"high","version":"6"}));
    assert_eq!(status, 200, "{saved}");
    drop(service);
    let _service = upstream.service(profile);
    let view = Page::open(profile).read("view").1;
    assert_eq!(view["version"], "6");
    assert_eq!(view["power"], "high");
    assert_eq!(
        Chats::open(profile).post("view", &json!({"version":""})).0,
        400
    );
}

#[test]
fn first_view() {
    let dir = offline_profile();
    let profile = dir.path();
    sign_in(profile, "alpha");
    let upstream = Upstream::start(profile);
    let _service = upstream.service(profile);
    let page = Page::open(profile);
    let (status, view) = page.read("view");
    assert_eq!(status, 200, "{view}");
    assert_eq!(view["organisation"], "project");
    let (status, list) = page.read("list?pinned=true&archived=false&offset=0");
    assert_eq!((status, &list["total"]), (200, &json!(0)));
}
