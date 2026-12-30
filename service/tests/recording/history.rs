use super::*;
use base64::engine::general_purpose::STANDARD;
use sha2::{Digest, Sha256};

const SESSIONS: &str = include_str!("../../recording/queries/sessions.sql");
const TOTALS: &str = include_str!("../../recording/queries/totals.sql");
const SUMMARY: &str = include_str!("../../recording/queries/summary.sql");
const EVENTS: &str = include_str!("../../recording/queries/events.sql");
const EVENT: &str = include_str!("../../recording/queries/event.sql");
const ASSET: &str = include_str!("../../recording/queries/asset.sql");

fn literal(value: &Value) -> String {
    match value {
        Value::Null => "NULL".into(),
        Value::String(text) => format!("'{}'", text.replace('\'', "''")),
        Value::Array(items) => format!(
            "ARRAY[{}]::text[]",
            items.iter().map(literal).collect::<Vec<_>>().join(",")
        ),
        other => other.to_string(),
    }
}

impl Fixture {
    fn script(&self, text: &str) -> String {
        let path = self.dir.path().join("script.sql");
        fs::write(&path, text).unwrap();
        output(self.psql().arg("-f").arg(&path))
    }

    fn contribution(event: &Value, args: &Value, result: &Value, assets: &Value) -> String {
        let mut header = json!({"namespace":"test","occurred_us":1_000_000,"duration_ms":0,
            "status":"ok","final":false,"evidence":[]});
        for (key, value) in event.as_object().unwrap() {
            header[key] = value.clone();
        }
        let parts = [&header, args, result, assets].map(|part| literal(&json!(part.to_string())));
        format!("SELECT recording_apply({});\n", parts.join(","))
    }

    fn apply(&self, event: Value, args: Value, result: Value, assets: Value) {
        self.script(&Self::contribution(&event, &args, &result, &assets));
    }

    fn call(&self, event: Value, result: Value) {
        self.apply(event, json!({}), result, json!([]));
    }

    fn rows(&self, query: &str, values: &[Value]) -> Vec<Value> {
        let values = values.iter().map(literal).collect::<Vec<_>>().join(",");
        self.script(&format!(
            "SET plan_cache_mode = force_custom_plan;
             PREPARE history AS {query};
             CREATE TEMP TABLE page AS EXECUTE history({values});
             SELECT to_json(page) FROM page;"
        ))
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect()
    }

    fn events(&self, session: &Value, from: Value, before: Value, limit: usize) -> Vec<Value> {
        self.rows(
            EVENTS,
            &[
                json!("test"),
                session.clone(),
                from,
                before,
                Value::Null,
                json!(limit),
            ],
        )
    }

    fn sessions(&self, namespace: &str, query: Value, chat: Value, limit: usize) -> Vec<Value> {
        let none = Value::Null;
        let values = [
            json!(namespace),
            query,
            chat,
            none.clone(),
            none.clone(),
            none,
            json!(limit),
        ];
        self.rows(SESSIONS, &values)
    }
}

fn message(id: &str, kind: &str, revision: u64, last: bool) -> Value {
    json!({"id":id,"source":"conversation","tool":kind,"conversation_id":"chat","message_id":kind,
        "revision":revision,"final":last,"status":if last {"finished"} else {"streaming"}})
}

#[test]
fn message_revisions() {
    let f = Fixture::database();
    let steps = [
        ("u", "user_message", 1, true, "question"),
        ("a2", "assistant_message", 7, false, "partial answer"),
        ("a1", "assistant_message", 4, false, "partial"),
        ("a4", "assistant_message", 12, true, "complete answer"),
        (
            "a3",
            "assistant_message",
            9,
            false,
            "partial answer, longer",
        ),
        ("a4", "assistant_message", 12, true, "complete answer"),
        ("a5", "assistant_message", 13, true, "complete answer"),
        ("a6", "assistant_message", 13, true, "another answer"),
    ];
    for (id, kind, revision, last, text) in steps {
        f.call(message(id, kind, revision, last), json!({"text":text}));
    }
    let session = f.sessions("test", Value::Null, json!("chat"), 30);
    assert_eq!(session.len(), 1);
    assert_eq!(session[0]["events"], 3);
    assert_eq!(session[0]["user_messages"], 1);
    let events = f.events(&session[0]["session_id"], Value::Null, Value::Null, 160);
    let seen: Vec<_> = events
        .iter()
        .map(|e| {
            (
                e["id"].as_str().unwrap(),
                e["status"].as_str().unwrap(),
                e["result"]["text"].as_str().unwrap(),
            )
        })
        .collect();
    assert_eq!(
        seen,
        [
            ("u", "finished", "question"),
            ("a2", "finished", "complete answer"),
            ("a6", "conflict", "another answer"),
        ]
    );
    let answer = &events[1];
    assert_eq!(answer["revision"], 13);
    assert!(answer["origin"].as_i64().unwrap() < answer["sequence"].as_i64().unwrap());
    let next = events[2]["sequence"].as_i64().unwrap() + 1;
    assert!(
        f.events(&session[0]["session_id"], json!(next), Value::Null, 160)
            .is_empty()
    );
    let title = |id: &str, revision: u64, title: &str| {
        let mut send =
            json!({"id":id,"source":"conversation","tool":"send","conversation_id":"chat"});
        send["title"] = json!(title);
        send["title_revision"] = json!(revision);
        f.call(send, json!({}));
    };
    title("s2", 20, "Current title");
    title("s1", 10, "Earlier title");
    let summary = f.rows(SUMMARY, &[json!("test"), session[0]["session_id"].clone()]);
    assert_eq!(summary[0]["title"], "Current title");
}

#[test]
fn delayed_evidence() {
    let f = Fixture::database();
    let call = |id: &str, request: &str| {
        f.call(
            json!({"id":id,"source":"mcp","tool":"sleep","request_id":request}),
            json!({}),
        );
    };
    let send = |id: &str, chat: &str, request: &str| {
        f.call(
            json!({"id":id,"source":"conversation","tool":"send","conversation_id":chat,
                "evidence":[{"request_id":request,"message_id":id,"turn_id":"turn"}]}),
            json!({}),
        );
    };
    let owner = |id: &str| {
        f.sql(&format!(
            "SELECT s.conversation_id, e.attribution, e.turn_id FROM recording_events e
             LEFT JOIN recording_sessions s USING (namespace, session_id) WHERE e.id='{id}'"
        ))
    };
    call("before", "one");
    assert_eq!(owner("before"), "||");
    send("send-one", "chat-one", "one");
    call("after", "one");
    assert_eq!(owner("before"), "chat-one|request|turn");
    assert_eq!(owner("after"), "chat-one|request|turn");
    let origin = f.sql("SELECT origin < sequence FROM recording_events WHERE id='before'");
    assert_eq!(origin, "t");
    f.call(
        json!({"id":"claimed","source":"mcp","tool":"read","request_id":"one","claim_id":1,
            "workstream":"worker"}),
        json!({}),
    );
    assert_eq!(
        f.sql(
            "SELECT s.workstream, s.conversation_id IS NULL, e.conversation_id, e.attribution
               FROM recording_events e JOIN recording_sessions s USING (namespace, session_id)
               WHERE e.id='claimed'"
        ),
        "worker|t|chat-one|claim"
    );
    assert_eq!(
        f.sessions("test", Value::Null, json!("chat-one"), 30).len(),
        2
    );
    send("send-two", "chat-two", "one");
    for id in ["before", "after"] {
        assert_eq!(owner(id), "||");
    }
    call("ambiguous", "one");
    assert_eq!(owner("ambiguous"), "||");
}

#[test]
fn history_pages() {
    let f = Fixture::database();
    let mut script = String::new();
    for n in 0..200u64 {
        let event = json!({"id":format!("e{n}"),"source":"mcp","tool":"read","workstream":"long",
            "claim_id":1,"occurred_us":n*1000,"duration_ms":1,"status":if n == 5 {"error"} else {"ok"}});
        let text = if n == 7 {
            "Ligature ﬁrst\nSECOND 100%_é"
        } else {
            "plain"
        };
        script += &Fixture::contribution(&event, &json!({}), &json!({"text":text}), &json!([]));
    }
    for n in 0..40u64 {
        let event = json!({"id":format!("w{n}"),"source":"mcp","tool":"read","claim_id":2,
            "workstream":format!("short-{n}"),"occurred_us":1_000_000 + n * 1000});
        script += &Fixture::contribution(&event, &json!({}), &json!({}), &json!([]));
    }
    let other = json!({"id":"e1","namespace":"other","source":"mcp","tool":"read","claim_id":1,
        "workstream":"long"});
    let large = "x".repeat(300_000) + "needle\0" + r"\\u0000";
    script += &Fixture::contribution(&other, &json!({}), &json!({"text":large}), &json!([]));
    f.script(&script);

    let none = Value::Null;
    let first = f.sessions("test", none.clone(), none.clone(), 30);
    assert_eq!(first.len(), 30);
    assert_eq!(first[0]["workstream"], "short-39");
    let totals = f.rows(TOTALS, &[json!("test")]);
    assert_eq!(totals[0]["total"], 41);
    assert_eq!(totals[0]["active"], first[0]["session_id"]);
    let last = &first[29];
    let page = [
        json!("test"),
        none.clone(),
        none.clone(),
        none.clone(),
        json!(last["last_occurred_us"].as_i64().unwrap() / 1000),
        last["session_id"].clone(),
        json!(30),
    ];
    let rest = f.rows(SESSIONS, &page);
    assert_eq!(rest.len(), 11);
    assert_eq!(rest[10]["workstream"], "long");
    assert_eq!(rest[10]["events"], 200);
    assert_eq!(rest[10]["errors"], 1);
    let id = &rest[10]["session_id"];

    let recent = f.events(id, none.clone(), none.clone(), 160);
    assert_eq!(recent.len(), 160);
    assert_eq!(
        (&recent[0]["id"], &recent[159]["id"]),
        (&json!("e40"), &json!("e199"))
    );
    let older = f.events(id, none.clone(), recent[0]["sequence"].clone(), 1000);
    assert_eq!(older.len(), 40);
    assert_eq!(older[39]["id"], "e39");
    let forward = f.events(id, older[3]["sequence"].clone(), none.clone(), 2);
    assert_eq!(
        (&forward[0]["id"], &forward[1]["id"]),
        (&json!("e3"), &json!("e4"))
    );
    let errors = [
        json!("test"),
        id.clone(),
        none.clone(),
        none.clone(),
        json!(["errors"]),
        json!(10),
    ];
    assert_eq!(f.rows(EVENTS, &errors)[0]["id"], "e5");

    for query in ["ligature first\nsecond", "100%_É"] {
        let found = f.sessions("test", json!(query), none.clone(), 30);
        assert_eq!(found.len(), 1, "{query}");
        assert_eq!(found[0]["session_id"], *id);
        assert_eq!(found[0]["matches"], json!({"tools":1}));
        assert_eq!(found[0]["anchor"], json!([7000, older[7]["sequence"]]));
    }
    assert!(
        f.sessions("test", json!("100_%"), none.clone(), 30)
            .is_empty()
    );
    assert!(
        f.sessions("test", json!("needle"), none.clone(), 30)
            .is_empty()
    );
    let other = f.sessions("other", json!("needle"), none.clone(), 30);
    assert_eq!(other.len(), 1);
    assert!(
        f.rows(SUMMARY, &[json!("test"), other[0]["session_id"].clone()])
            .is_empty()
    );
    let detail = [
        json!("other"),
        other[0]["session_id"].clone(),
        other[0]["anchor"][1].clone(),
    ];
    assert_eq!(f.rows(EVENT, &detail)[0]["result"]["text"], large);
    let plan = f.sql(
        "SET enable_seqscan = off;
         EXPLAIN SELECT id FROM recording_events WHERE search LIKE recording_pattern('needle')",
    );
    assert!(plan.contains("recording_events_search"), "{plan}");
}

fn asset(bytes: &[u8]) -> Value {
    json!({"digest":format!("{:x}", Sha256::digest(bytes)),"mime":"image/png","data":STANDARD.encode(bytes)})
}

#[test]
fn recorded_assets() {
    let f = Fixture::database();
    let bytes: Vec<u8> = (0..8 * 1024 * 1024 / 32)
        .flat_map(|n: u32| Sha256::digest(n.to_le_bytes()))
        .collect();
    let file = asset(&bytes);
    let digest = file["digest"].clone();
    let shot = |id: &str, stream: &str, files: Value| {
        f.apply(
            json!({"id":id,"source":"mcp","tool":"observe","claim_id":1,"workstream":stream}),
            json!({}),
            json!({"content":[{"type":"image","digest":digest}]}),
            files,
        );
    };
    shot("one", "first", json!([file]));
    shot("one", "first", json!([file]));
    shot("two", "second", json!([file]));
    let session = |stream: &str| {
        let id = f.sql(&format!(
            "SELECT session_id FROM recording_sessions WHERE workstream='{stream}'"
        ));
        json!(id)
    };
    let sequence = f
        .sql("SELECT sequence FROM recording_events WHERE id='one'")
        .parse::<i64>();
    let event = f.rows(
        EVENT,
        &[json!("test"), session("first"), json!(sequence.unwrap())],
    );
    assert_eq!(
        event[0]["assets"],
        json!([{"position":1,"digest":digest,"mime":"image/png","size":bytes.len()}])
    );
    let stored = f.rows(ASSET, &[json!("test"), digest.clone()]);
    let hex = stored[0]["content"]
        .as_str()
        .unwrap()
        .strip_prefix("\\x")
        .unwrap();
    let read: Vec<u8> = (0..hex.len())
        .step_by(2)
        .map(|at| u8::from_str_radix(&hex[at..at + 2], 16).unwrap())
        .collect();
    assert!(read == bytes);
    assert!(f.rows(ASSET, &[json!("other"), digest.clone()]).is_empty());

    let assets = || f.sql("SELECT count(*) FROM recording_assets");
    let remove = |stream: &str| {
        let id = literal(&session(stream));
        f.sql(&format!(
            "SELECT recording_remove('test', ARRAY[{id}], '{{}}')"
        ))
    };
    let first = session("first");
    assert_eq!(remove("first"), "1");
    assert_eq!(assets(), "1");
    assert_eq!(remove("second"), "1");
    assert_eq!(assets(), "0");
    assert_eq!(f.sql("SELECT count(*) FROM recording_events"), "0");
    shot("three", "first", json!([]));
    assert_ne!(session("first"), first);
    shot("bare", "first", Value::Null);
    assert_eq!(
        f.sql("SELECT count(*) FROM recording_events WHERE id='bare'"),
        "1"
    );

    f.script(
        "INSERT INTO recording_assets (namespace, digest, content)
         SELECT 'test', encode(sha256(c), 'hex'), c
         FROM (SELECT convert_to(repeat(chr(64 + n), 8388608), 'UTF8') AS c
               FROM generate_series(1, 24) AS n) AS filler;
         INSERT INTO recording_references (namespace, event_id, position, digest, mime)
         SELECT 'test', 'three', row_number() OVER (), digest, 'image/png' FROM recording_assets;",
    );
    shot("over", "first", json!([asset(b"small")]));
    assert_eq!(assets(), "24");
    assert_eq!(
        f.sql("SELECT count(*) FROM recording_events WHERE id='over'"),
        "1"
    );
    shot("elsewhere", "second", json!([asset(b"small")]));
    assert_eq!(assets(), "25");
}

#[test]
fn unattributed_activity() {
    let f = Fixture::database();
    let call = |id: &str, request: &str, at: u64| {
        f.call(
            json!({"id":id,"source":"mcp","tool":"read","request_id":request,"occurred_us":at}),
            json!({"note":format!("text of {id}")}),
        );
    };
    let title = "Unattributed activity";
    call("early", "one", 10);
    call("late", "two", 100);
    let listed = || f.sessions("test", Value::Null, Value::Null, 30);
    let first = listed();
    assert_eq!((first.len(), &first[0]["title"]), (1, &json!(title)));
    let id = &first[0]["session_id"];
    assert_eq!(f.events(id, Value::Null, Value::Null, 160).len(), 2);
    let found = f.sessions("test", json!("text of early"), Value::Null, 30);
    assert_eq!(found[0]["session_id"], *id);
    assert_eq!(f.sql("SELECT recording_retain('test', 50, '{}')"), "0");
    assert_eq!(f.events(id, Value::Null, Value::Null, 160)[0]["id"], "late");
    f.call(
        json!({"id":"send","source":"conversation","tool":"send","conversation_id":"chat",
            "evidence":[{"request_id":"two","message_id":"m","turn_id":"t"}]}),
        json!({}),
    );
    let owned = listed();
    assert_eq!((owned.len(), &owned[0]["title"]), (1, &json!("chat")));
    call("again", "three", 200);
    assert_eq!(listed().len(), 2);
    let again = f.sql("SELECT session_id FROM recording_events WHERE id='again'");
    let removed = format!("SELECT recording_remove('test', ARRAY['{again}'], '{{}}')");
    assert_eq!(f.sql(&removed), "1");
    assert_eq!(listed().len(), 1);
}

#[test]
fn removal_and_retention() {
    let f = Fixture::database();
    let call = |id: &str, stream: Value, at: u64| {
        f.call(
            json!({"id":id,"source":"mcp","tool":"read","workstream":stream,"occurred_us":at}),
            json!({}),
        );
    };
    call("old", json!("old"), 10);
    call("held", json!("held"), 10);
    call("loose", Value::Null, 10);
    call("new", json!("new"), 100);
    f.apply(
        json!({"id":"done","source":"mcp","tool":"workstream","workstream":"new","occurred_us":200}),
        json!({"action":"done","statement":"finished\0"}),
        json!({}),
        json!([]),
    );
    let ended = || f.sql("SELECT ended_us FROM recording_summaries WHERE workstream='new'");
    assert_eq!(ended(), "200");
    call("again", json!("new"), 300);
    assert_eq!(ended(), "");
    let send = || {
        f.call(
            json!({"id":"send","source":"conversation","tool":"send","conversation_id":"chat",
                "occurred_us":10,"evidence":[{"request_id":"r","message_id":"m","turn_id":"t"}]}),
            json!({}),
        );
    };
    send();
    assert_eq!(
        f.sql("SELECT recording_retain('test', 50, ARRAY['held'])"),
        "3"
    );
    send();
    assert_eq!(
        f.sql("SELECT string_agg(id, ',' ORDER BY id) FROM recording_events"),
        "again,done,held,new"
    );
    assert_eq!(f.sql("SELECT count(*) FROM recording_requests"), "0");
    assert_eq!(f.sql("SELECT recording_retain('other', 1000, '{}')"), "0");
}

impl Fixture {
    fn serve(&self, retain_days: u16) -> Service {
        let profile = self.dir.path();
        let config = json!({"roots":[{"name":"home","path":profile.join("workspace")}],
            "capabilities":{},"readOnly":false,"sessions":{"retainDays":retain_days}});
        fs::write(profile.join("config.json"), config.to_string()).unwrap();
        Service::spawn(
            profile,
            launch(profile)
                .env("COS_DATABASE_URL", self.dsn("service"))
                .env("COS_RECORDING_NAMESPACE", "test"),
        )
    }
}

pub(super) fn session(svc: &Service, args: Value) -> (bool, String, Value) {
    let result = rpc(
        &svc.core,
        "tools/call",
        json!({"name":"session","arguments":args}),
    );
    let text = result["content"][0]["text"].as_str().unwrap().to_owned();
    println!("{}\n", text.chars().take(600).collect::<String>());
    (
        result["isError"] == true,
        text,
        result["content"][1].clone(),
    )
}

pub(super) fn shown(svc: &Service, args: Value) -> String {
    let (failed, text, _) = session(svc, args);
    assert!(!failed, "{text}");
    text
}

pub(super) fn field(text: &str, name: &str) -> Option<String> {
    text.lines()
        .find_map(|line| line.trim().strip_prefix(name)?.strip_prefix(": "))
        .map(str::to_owned)
}

pub(super) fn status(svc: &Service, route: &str) -> u16 {
    client()
        .get(format!("{}{route}", svc.admin))
        .bearer_auth(&svc.bearer)
        .send()
        .unwrap()
        .status()
        .as_u16()
}

#[test]
fn session_tool() {
    let f = Fixture::database();
    let image = b"recorded image".as_slice();
    let mut script = String::new();
    let mut add = |event: Value, args: Value, result: Value, assets: Value| {
        script += &Fixture::contribution(&event, &args, &result, &assets);
    };
    add(
        json!({"id":"send","source":"conversation","tool":"send","conversation_id":"chat",
            "occurred_us":1_000_000,"title":"Long task","title_revision":1,
            "evidence":[{"request_id":"r","message_id":"m","turn_id":"t"}]}),
        json!({}),
        json!({}),
        json!([]),
    );
    let mut question = message("question", "user_message", 1, true);
    question["occurred_us"] = json!(2_000_000);
    add(
        question,
        json!({}),
        json!({"text":"é".repeat(20_000)}),
        json!([]),
    );
    for n in 0..40u64 {
        add(
            json!({"id":format!("c{n}"),"source":"mcp","tool":"exec_command","request_id":"r",
                "occurred_us":3_000_000 + n * 1000}),
            json!({"cmd":format!("step-{n}. {}", "x".repeat(700))}),
            json!({"output":if n == 9 {"Needle ".repeat(3000)} else {String::new()}}),
            json!([]),
        );
    }
    add(
        json!({"id":"shot","source":"mcp","tool":"observe","request_id":"r","occurred_us":4_000_000}),
        json!({}),
        json!({}),
        json!([asset(image)]),
    );
    let mut partial = message("partial", "assistant_message", 3, false);
    partial["occurred_us"] = json!(5_000_000);
    add(partial, json!({}), json!({"text":"partial"}), json!([]));
    for n in 0..35u64 {
        add(
            json!({"id":format!("w{n}"),"source":"mcp","tool":"read","claim_id":1,
                "workstream":format!("short-{n}"),"occurred_us":6_000_000 + n * 1000}),
            json!({}),
            json!({}),
            json!([]),
        );
    }
    f.script(&script);
    let svc = f.serve(0);

    let listed = rpc(&svc.core, "tools/list", json!({}));
    let tools = listed["tools"].as_array().unwrap();
    let tool = tools.iter().find(|tool| tool["name"] == "session").unwrap();
    assert_eq!(tool["annotations"]["readOnlyHint"], true);
    assert_eq!(tool["inputSchema"]["required"], json!(["action"]));

    let first = shown(&svc, json!({"action":"search"}));
    assert_eq!(field(&first, "sessions_returned").unwrap(), "30");
    assert_eq!(field(&first, "search_complete").unwrap(), "false");
    assert!(first.contains("short-34") && !first.contains("short-4\n"));
    let next = field(&first, "next_cursor").unwrap();
    let rest = shown(&svc, json!({"action":"search","cursor":next}));
    assert_eq!(field(&rest, "sessions_returned").unwrap(), "6");
    assert_eq!(field(&rest, "search_complete").unwrap(), "true");
    assert!(rest.contains("Long task"));
    assert!(rest.contains("recording_status: possibly behind"));
    let absent = shown(&svc, json!({"action":"search","query":"absent text"}));
    assert_eq!(field(&absent, "sessions_returned").unwrap(), "0");
    let found = shown(&svc, json!({"action":"search","query":"needle"}));
    assert_eq!(field(&found, "matches").unwrap(), "tools 1");
    let chat = f.sql("SELECT session_id FROM recording_sessions WHERE conversation_id='chat'");
    let read = |mut args: Value| {
        args["action"] = json!("read");
        args["session_id"] = json!(chat);
        shown(&svc, args)
    };
    let at = read(json!({"cursor":field(&found, "read_cursor").unwrap()}));
    assert!(at.contains("step-9.") && !at.contains("step-8."));

    let latest = read(json!({}));
    assert!(latest.contains("Latest recorded context") && latest.contains("Title: Long task"));
    assert!(latest.contains("ASSISTANT [unfinished]\npartial\n"));
    let update = field(&latest, "update_cursor").unwrap();
    let mut pages = vec![latest];
    while let Some(cursor) = field(&pages[pages.len() - 1], "continuation_cursor")
        .or_else(|| field(&pages[pages.len() - 1], "older_cursor"))
    {
        assert!(pages.len() < 20);
        pages.push(read(json!({"cursor":cursor})));
    }
    let all = pages.concat();
    for n in 0..40 {
        assert_eq!(all.matches(&format!("step-{n}. ")).count(), 1, "step {n}");
    }
    assert_eq!(all.matches('é').count(), 20_000);

    let idle = read(json!({"cursor":update}));
    assert!(idle.contains("No new recorded activity since checkpoint"));
    f.call(
        message("whole", "assistant_message", 5, true),
        json!({"text":"partial answer"}),
    );
    f.call(
        json!({"id":"bad","source":"mcp","tool":"read","request_id":"r","status":"error"}),
        json!({}),
    );
    let fresh = read(json!({"cursor":update}));
    assert!(
        fresh.contains("ASSISTANT CONTINUED [final]\n answer\n"),
        "{fresh}"
    );
    assert!(fresh.contains("read ERROR") && !fresh.contains("step-"));
    let errors = read(json!({"include":["errors"]}));
    assert!(errors.contains("read ERROR") && !errors.contains("ASSISTANT"));

    let reference = |mark: &str| {
        let line = all.lines().find(|line| line.contains(mark)).unwrap();
        line.split(' ').nth(1).unwrap().to_owned()
    };
    let (_, shot, data) = session(
        &svc,
        json!({"action":"read","session_id":chat,"tool_call":reference(" observe ")}),
    );
    assert!(shot.contains("Attribution: request_id") && shot.contains("caught_up: true"));
    assert_eq!(data["data"], STANDARD.encode(image));
    let place = f.sql("SELECT coalesce(origin, sequence) FROM recording_events WHERE id='c9'");
    let line = all
        .lines()
        .position(|line| line.starts_with("step-9."))
        .unwrap();
    let call = all
        .lines()
        .nth(line - 1)
        .unwrap()
        .split(' ')
        .nth(1)
        .unwrap();
    assert_eq!(
        i64::from_str_radix(&call[1..], 36).unwrap().to_string(),
        place
    );
    let mut detail = vec![read(json!({"tool_call":call}))];
    while let Some(cursor) = field(&detail[detail.len() - 1], "continuation_cursor") {
        detail.push(read(json!({"cursor":cursor})));
    }
    assert_eq!(detail.len(), 2);
    assert_eq!(detail.concat().matches("Needle").count(), 3000);

    let other = f.sql("SELECT session_id FROM recording_sessions WHERE workstream='short-1'");
    for (args, reason) in [
        (json!({"action":"read"}), "session_id is required"),
        (
            json!({"action":"read","session_id":"no-such-session"}),
            "does not exist",
        ),
        (
            json!({"action":"read","session_id":chat,"cursor":"damaged"}),
            "Invalid session read cursor",
        ),
        (
            json!({"action":"read","session_id":chat,"cursor":next}),
            "Invalid session read cursor",
        ),
        (
            json!({"action":"read","session_id":other,"cursor":update}),
            "belongs to another recorded session",
        ),
        (
            json!({"action":"search","cursor":update}),
            "Invalid session search cursor",
        ),
        (
            json!({"action":"search","session_id":chat}),
            "session_id is only valid with action=read",
        ),
    ] {
        let (failed, text, _) = session(&svc, args);
        assert!(failed && text.contains(reason), "{text}");
    }
}

#[test]
fn owner_history() {
    let f = Fixture::database();
    let mut script = String::new();
    for n in 0..200u64 {
        let event = json!({"id":format!("e{n}"),"source":"mcp","tool":"read","workstream":"long",
            "claim_id":1,"occurred_us":n * 1000,"status":if n == 5 {"error"} else {"ok"}});
        script += &Fixture::contribution(&event, &json!({"n":n}), &json!({}), &json!([]));
    }
    let short = json!({"id":"short","source":"mcp","tool":"read","workstream":"short",
        "claim_id":2,"occurred_us":1_000_000});
    script += &Fixture::contribution(&short, &json!({}), &json!({}), &json!([]));
    let foreign = json!({"id":"foreign","namespace":"other","source":"mcp","tool":"read",
        "workstream":"long","claim_id":1});
    script += &Fixture::contribution(&foreign, &json!({}), &json!({}), &json!([]));
    f.script(&script);
    let last = json!({"id":"image","source":"mcp","tool":"observe","workstream":"long",
        "claim_id":1,"occurred_us":200_000});
    let deliver = || {
        f.apply(
            last.clone(),
            json!({}),
            json!({}),
            json!([asset(b"stored")]),
        );
    };
    deliver();
    let svc = f.serve(0);
    let first = svc.get("/sessions?limit=1");
    assert_eq!(first["total"], 2);
    assert_eq!(first["sessions"][0]["title"], "short");
    assert_eq!(first["activeId"], first["sessions"][0]["id"]);
    let next = &first["nextCursor"];
    let rest = svc.get(&format!(
        "/sessions?limit=1&updatedAt={}&id={}",
        next["updatedAt"],
        next["id"].as_str().unwrap()
    ));
    let long = &rest["sessions"][0];
    assert_eq!(rest["nextCursor"], Value::Null);
    assert_eq!(
        (&long["title"], &long["toolCalls"], &long["errors"]),
        (&json!("long"), &json!(201), &json!(1))
    );
    assert_eq!(rest["pressure"][0]["level"], "ok");
    let id = long["id"].as_str().unwrap();
    let page = |query: &str| svc.get(&format!("/sessions/events?id={id}{query}"));
    let recent = page("");
    let events = recent["events"].as_array().unwrap();
    assert_eq!(events.len(), 160);
    assert_eq!(recent["total"], 201);
    assert_eq!(events[159]["call"]["tool"], "observe");
    let digest = events[159]["call"]["assets"][0]["id"].as_str().unwrap();
    assert_eq!(events[0]["time"], 41);
    assert!(
        events
            .windows(2)
            .all(|pair| pair[0]["time"].as_u64() <= pair[1]["time"].as_u64())
    );
    let after = page(&format!("&from={}", recent["nextFrom"]));
    assert_eq!(after["events"], json!([]));
    assert_eq!(after["nextFrom"], recent["nextFrom"]);
    let start = page("&from=0&limit=1000");
    assert_eq!(start["events"].as_array().unwrap().len(), 201);
    assert_eq!(start["events"][5]["call"]["outcome"], "error");
    let image = client()
        .get(format!("{}/sessions/asset?digest={digest}", svc.admin))
        .bearer_auth(&svc.bearer)
        .send()
        .unwrap();
    assert_eq!(image.headers()["content-type"], "image/png");
    assert_eq!(image.bytes().unwrap().as_ref(), b"stored");
    for limit in [0, 1001] {
        let route = format!("/sessions/events?id={id}&limit={limit}");
        assert_eq!(status(&svc, &route), 400);
    }

    assert_eq!(svc.post("/sessions/delete", json!({"id":id})), true);
    assert_eq!(status(&svc, &format!("/sessions/events?id={id}")), 404);
    assert_eq!(
        status(&svc, &format!("/sessions/asset?digest={digest}")),
        404
    );
    deliver();
    assert_eq!(svc.get("/sessions")["total"], 1);
    assert_eq!(
        f.sql("SELECT string_agg(id, ',' ORDER BY id) FROM recording_events"),
        "foreign,short"
    );
    let mut later = last.clone();
    later["id"] = json!("later");
    f.call(later, json!({}));
    let reopened = svc.get("/sessions?workstream=long");
    assert_eq!(reopened["sessions"][0]["events"], 1);
    assert_ne!(reopened["sessions"][0]["id"], id);
}

#[test]
fn owner_client() {
    let mut f = Fixture::database();
    for n in 0..61u64 {
        f.call(
            json!({"id":format!("e{n}"),"source":"mcp","tool":"read","workstream":format!("task-{n}"),
                "claim_id":n + 1,"occurred_us":n * 1000}),
            json!({"n":n}),
        );
    }
    f.call(
        message("reply", "assistant_message", 1, true),
        json!({"text":"Agreed"}),
    );
    let svc = f.serve(0);
    let profile = f.dir.path().to_owned();
    let port = svc.admin.rsplit_once(':').unwrap().1;
    let admin = |args: &[&str]| {
        let output = Command::new(env!("CARGO_BIN_EXE_cos-admin"))
            .args(args)
            .env("COS_DATA_DIR", &profile)
            .env("COS_CONTROL_PORT", port)
            .output()
            .unwrap();
        let view = serde_json::from_slice::<Value>(&output.stdout).unwrap_or(Value::Null);
        (view, String::from_utf8(output.stderr).unwrap())
    };
    let titles = |view: &Value| -> Vec<String> {
        view["sessions"]
            .as_array()
            .unwrap()
            .iter()
            .map(|row| row["title"].as_str().unwrap().to_owned())
            .collect()
    };
    let (first, _) = admin(&["recordings"]);
    assert_eq!(titles(&first).len(), 60);
    let next = &first["nextCursor"];
    let (last, _) = admin(&[
        "recordings",
        &format!("updatedAt={}", next["updatedAt"]),
        &format!("id={}", next["id"].as_str().unwrap()),
    ]);
    assert_eq!(titles(&last), ["task-1", "task-0"]);
    for filter in ["query=task-7", "workstream=task-7"] {
        assert_eq!(titles(&admin(&["recordings", filter]).0), ["task-7"]);
    }
    assert_eq!(
        titles(&admin(&["recordings", "conversationId=chat"]).0),
        ["chat"]
    );
    let id = last["sessions"][1]["id"].as_str().unwrap();
    let (page, _) = admin(&["recording", id, "limit=5"]);
    assert_eq!(page["events"][0]["call"]["tool"], "read");
    assert_eq!(page["summary"]["title"], "task-0");
    let (rest, error) = admin(&["delete-recording", id]);
    assert_eq!((&rest["total"], error.as_str()), (&json!(61), ""));
    for command in ["recording", "delete-recording"] {
        assert!(admin(&[command, id]).1.contains("Session not found"));
    }
    f.stop_pg();
    let (view, error) = admin(&["recordings"]);
    assert_eq!(view, Value::Null);
    assert!(error.contains("Recording history is unavailable"));
    let (_, error) = admin(&["delete-recording", id]);
    assert!(error.contains("The deletion is not confirmed"));
}

#[test]
fn scheduled_retention() {
    let f = Fixture::database();
    let svc = f.serve(30);
    register(&svc, &URL_SAFE_NO_PAD.encode([7u8; 32]));
    drop(svc);
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_micros() as u64;
    let day = 86_400_000_000;
    for (id, stream, at) in [
        ("held", "worker", now - 40 * day),
        ("old", "released", now - 31 * day),
        ("recent", "current", now - 29 * day),
    ] {
        f.call(
            json!({"id":id,"source":"mcp","tool":"read","workstream":stream,"claim_id":1,
                "occurred_us":at}),
            json!({}),
        );
    }
    let kept = || f.sql("SELECT string_agg(id, ',' ORDER BY id) FROM recording_events");
    let _svc = f.serve(30);
    until(|| kept() == "held,recent");
}

#[test]
fn history_unavailable() {
    let mut f = Fixture::database();
    let svc = f.serve(0);
    let timed = |work: &dyn Fn() -> bool| {
        let start = Instant::now();
        (work(), start.elapsed())
    };
    let tool = || {
        let (failed, text, _) = session(&svc, json!({"action":"search"}));
        failed && text.starts_with("Recording history is unavailable: ")
    };
    let route = || status(&svc, "/sessions") == 503;
    let empty = shown(&svc, json!({"action":"search"}));
    assert!(empty.starts_with("No recorded sessions exist"));
    let postgres = f.postgres.as_ref().unwrap();
    pause(postgres);
    let silent = [timed(&tool), timed(&route)];
    let ordinary = rpc(
        &svc.core,
        "tools/call",
        json!({"name":"sleep","arguments":{"seconds":1}}),
    );
    kill(Pid::from_raw(postgres.id() as i32), Signal::SIGCONT).unwrap();
    assert_ne!(ordinary["isError"], true);
    for (explicit, elapsed) in silent {
        assert!(
            explicit && elapsed < Duration::from_secs(5),
            "{explicit} {elapsed:?}"
        );
    }
    f.stop_pg();
    for (explicit, elapsed) in [timed(&tool), timed(&route)] {
        assert!(
            explicit && elapsed < Duration::from_secs(5),
            "{explicit} {elapsed:?}"
        );
    }
}
