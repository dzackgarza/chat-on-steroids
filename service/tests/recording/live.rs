use super::{Fixture, common::*, history::shown, register, until};
use crate::upstream::{Chats, Recorded, Upstream, sign_in, unpaced};
use base64::{
    Engine,
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
};
use flate2::read::GzDecoder;
use rusqlite::{Connection, OpenFlags};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{fs, path::Path, process::Stdio, thread, time::Duration};
use uuid::Uuid;

const PNG: &[u8] = b"\x89PNG\r\n\x1a\n";
const EMITTED: usize = 6_242_304;

fn replica(path: &Path) -> Vec<(String, String, Value, i64)> {
    let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
    let mut chats = db
        .prepare("select id,title,body,temporary from chat order by id")
        .unwrap();
    chats
        .query_map([], |row| {
            let body: Vec<u8> = row.get(2)?;
            let body = serde_json::from_reader(GzDecoder::new(body.as_slice())).unwrap();
            Ok((row.get(0)?, row.get(1)?, body, row.get(3)?))
        })
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap()
}

fn downloaded(svc: &Service, digest: &str) -> Vec<u8> {
    client()
        .get(format!("{}/sessions/asset?digest={digest}", svc.admin))
        .bearer_auth(&svc.bearer)
        .timeout(Duration::from_secs(10))
        .send()
        .unwrap()
        .error_for_status()
        .unwrap()
        .bytes()
        .unwrap()
        .to_vec()
}

fn sha(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

#[test]
fn accounts_tools_and_readers() {
    let mut f = Fixture::new(1000);
    let profile = f.dir.path().to_owned();
    sign_in(&profile, "alpha");
    let upstream = Upstream::start(&profile);
    let mut command = upstream.launch(&profile, &format!("http://{}", upstream.address()));
    let svc = Service::spawn(
        &profile,
        command
            .env("COS_NATS_URL", f.url())
            .env("COS_DATABASE_URL", f.dsn("service"))
            .env("COS_RECORDING_NAMESPACE", "test"),
    );
    until(|| svc.get("/state")["recording"]["connected"] == true);
    unpaced(&profile);
    let chats = Chats::open(&profile);
    let recorded = Recorded::read();
    let [chat, secret] = std::array::from_fn(|_| Uuid::new_v4().to_string());
    let (events, stored) = recorded.turn(&chat, "client-created-root", "reply-1", false);
    upstream.answer("f-conversation.1", json!({"chat":chat,"events":events}));
    upstream.answer(&chat, stored);
    let sent = chats.send("What is a coend?");
    let outcome = chats.ended(&sent);
    assert_eq!(outcome["state"], "terminalConfirmed", "{outcome}");

    let hidden = recorded.turn(&secret, "client-created-root", "reply-2", false);
    upstream.answer("f-conversation.2", json!({"chat":secret,"events":hidden.0}));
    let private = Uuid::new_v4().to_string();
    let marker = "private marker of the temporary chat";
    let (status, receipt) = chats.post(
        "send",
        &json!({"operation":private,"kind":"next","text":marker,"power":"instant",
            "conversationId":null,"parentId":null,"temporary":"personalized"}),
    );
    assert_eq!(status, 202, "{receipt}");
    let outcome = chats.ended(&private);
    assert_eq!(outcome["state"], "terminalConfirmed", "{outcome}");

    let path = profile.join("chat-on-steroids/browser-chat/alpha.sqlite");
    let account = replica(&path);
    let own: Vec<_> = account.iter().filter(|row| row.0 == chat).collect();
    assert_eq!(own.len(), 1);
    assert_eq!(
        own[0].2["mapping"]["reply-1"]["message"]["content"]["parts"][0],
        recorded.text
    );

    let claim = register(&svc, &URL_SAFE_NO_PAD.encode([9u8; 32]));
    let mut emitted = PNG.to_vec();
    emitted.resize(EMITTED, 0);
    let code = format!(
        "const [made] = await Promise.all([
             tools.exec_command({{operation_id: 'nested', cmd: 'printf nested', login: false}}),
             tools.sleep({{seconds: 1}})]);
         text(made.structuredContent.output);
         image('data:image/png;base64,iVBORw0KGgoA' + 'A'.repeat({}));",
        EMITTED / 3 * 4 - 12
    );
    let result = rpc(
        &svc.core,
        "tools/call",
        json!({"name":"exec","arguments":{"workstream_id":claim,"code":code}}),
    );
    assert_ne!(result["isError"], true, "{}", result["content"][0]);
    assert_eq!(result["content"][0]["text"], "nested");
    let returned = STANDARD.decode(result["content"][1]["data"].as_str().unwrap());
    assert_eq!(sha(&returned.unwrap()), sha(&emitted));

    let code =
        format!("await tools.agents({{action: 'status', run_id: '{private}'}}); text('{marker}');");
    let result = rpc(
        &svc.core,
        "tools/call",
        json!({"name":"exec","arguments":{"workstream_id":claim,"code":code}}),
    );
    assert_eq!(result["content"][0]["text"], marker, "{result}");

    let largest: Vec<u8> = (0..8 * 1024 * 1024 / 32)
        .flat_map(|n: u32| Sha256::digest(n.to_le_bytes()))
        .collect();
    let envelope = json!({"namespace":"test","id":"largest","occurred_us":2_000_000,"source":"mcp",
        "tool":"observe","claim_id":1,"workstream":"largest","status":"ok","duration_ms":0,"final":false,
        "evidence":[],"args":{},"result":{},
        "assets":[{"digest":sha(&largest),"mime":"image/png","data":STANDARD.encode(&largest)}]});
    let file = profile.join("envelope");
    fs::write(&file, envelope.to_string()).unwrap();
    eprintln!(
        "envelope of 8 MiB asset = {} bytes",
        envelope.to_string().len()
    );
    let published = f
        .command("nats")
        .env("NATS_TOKEN", &f.token)
        .args(["--no-context", "--server"])
        .arg(format!("nats://{}", f.host))
        .args(["pub", "--jetstream", "--force-stdin", "cos.recording"])
        .stdin(Stdio::from(fs::File::open(&file).unwrap()))
        .output()
        .unwrap();
    assert!(published.status.success(), "{published:?}");

    until(|| svc.get("/state")["recording"]["pending"] == 0);
    let health = svc.get("/state")["recording"].clone();
    assert_eq!(health["refused"], 0, "{health}");
    assert_eq!(health["unknown"], 0, "{health}");
    let count = health["accepted"].as_u64().unwrap() + 1;
    f.drained(count);
    until(|| svc.get("/state")["recording"]["backlog"] == 0);

    thread::scope(|scope| {
        for reader in 0..12 {
            let (svc, claim, chat) = (&svc, &claim, &chat);
            let (emitted, largest) = (sha(&emitted), sha(&largest));
            scope.spawn(move || match reader % 4 {
                0 => {
                    let found = shown(svc, json!({"action":"search","query":"coend"}));
                    assert!(found.contains("Recorded coend"), "{found}");
                }
                1 => {
                    for digest in [&emitted, &largest] {
                        assert_eq!(&sha(&downloaded(svc, digest)), digest);
                    }
                }
                2 => {
                    let args = json!({"workstream_id":claim,"operation_id":format!("during-{reader}"),
                        "cmd":"printf during","login":false});
                    assert_eq!(call(&svc.core, "exec_command", args)["output"], "during");
                }
                _ => assert_eq!(chats_row(svc, chat)["toolCalls"], 0),
            });
        }
    });
    until(|| svc.get("/state")["recording"]["pending"] == 0);
    let count = svc.get("/state")["recording"]["accepted"].as_u64().unwrap() + 1;
    f.drained(count);

    let id = chats_row(&svc, &chat)["id"].as_str().unwrap().to_owned();
    let page = svc.get(&format!("/sessions/events?id={id}&from=0&limit=1000"));
    let said = |kind: &str| -> Vec<&Value> {
        let events = page["events"].as_array().unwrap();
        events.iter().filter(|e| e["kind"] == kind).collect()
    };
    let (asked, replies) = (said("user_message"), said("assistant_message"));
    assert_eq!(asked.len(), 1, "{page}");
    assert_eq!(asked[0]["message"]["text"], "What is a coend?");
    assert_eq!(replies.len(), 1, "{page}");
    assert_eq!(replies[0]["messageId"], "reply-1");
    assert_eq!(replies[0]["final"], true);
    assert_eq!(
        f.sql(
            "SELECT count(DISTINCT p.id) || ',' || count(*) FROM recording_events p
               JOIN recording_events e ON e.parent_id = p.id AND e.source = 'mcp'
               WHERE p.tool = 'exec' AND p.workstream = 'worker'"
        ),
        "1,2"
    );
    let omitted = f.sql(
        "SELECT args::text || (result ->> 'omitted') FROM recording_events
         WHERE tool = 'exec' AND result ->> 'omitted' IS NOT NULL",
    );
    assert_eq!(
        omitted,
        "{}The script used agents, so its content is not recorded"
    );
    let everything = f.sql(
        "SELECT row_to_json(e) FROM recording_events e
         UNION ALL SELECT row_to_json(s) FROM recording_sessions s
         UNION ALL SELECT row_to_json(r) FROM recording_requests r",
    );
    for text in [marker, &secret, &private, &claim, "test-session"] {
        assert!(!everything.contains(text), "{text}");
    }
    assert!(everything.contains(&sent));

    f.stop_pg();
    assert_eq!(replica(&path), account);
    assert_eq!(
        chats.get(&format!("chat?id={chat}"))["currentId"],
        "reply-1"
    );
    drop(svc);
    assert_eq!(replica(&path), account);
}

fn chats_row(svc: &Service, chat: &str) -> Value {
    let list = svc.get("/sessions?limit=60");
    let sessions = list["sessions"].as_array().unwrap();
    let row = sessions.iter().find(|row| row["conversationId"] == chat);
    row.unwrap_or_else(|| panic!("{list}")).clone()
}
