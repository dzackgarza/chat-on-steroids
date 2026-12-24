use super::evidence::{Mode, Stream};
use serde_json::{Value, json};

pub fn check() {
    let coend: Value = serde_json::from_str(include_str!(
        "../../../scripts/fixtures/chatgpt-conversation-stream-coend.json"
    ))
    .unwrap();
    let events = coend["payloads"].as_array().unwrap();
    let data = |index: usize| events[index]["data"].as_str().unwrap();
    let mut stream = Stream::new("ID-2", None);
    for index in 0..events.len() {
        stream.push(data(index)).unwrap();
        match index {
            22 => {
                assert_eq!(stream.outcome()["text"], "A **coend");
                let messages = stream.messages();
                let partial = messages.last().unwrap();
                assert_eq!((partial.id.as_str(), partial.user), ("ID-16", false));
                assert_eq!((partial.complete, partial.revision), (false, 23));
                assert_eq!(partial.content["text"], "A **coend");
                assert!(stream.messages().is_empty());
            }
            354 => {
                let dropped = stream.outcome();
                assert_eq!(dropped["terminal"], false);
                assert_eq!(dropped["truncated"], false);
                assert_eq!(dropped["finalMessage"], Value::Null);
            }
            356 => {
                let pending = stream.outcome();
                assert_eq!(pending["finalMessage"], "ID-16");
                assert_eq!(pending["terminal"], false);
            }
            _ => {}
        }
    }
    let result = stream.outcome();
    assert_eq!(result["terminal"], true);
    assert_eq!(result["finalMessage"], "ID-16");
    assert_eq!(result["canonical"], coend["stored"]);
    assert_eq!(
        result["text"],
        coend["stored"].as_str().unwrap().replace(
            r#"<Cite refs={["turn271283search13"]}/>"#,
            "(Source not stored)"
        )
    );
    assert_eq!(result["tools"][0]["message"], "ID-18");
    assert_eq!(result["tools"][0]["name"], "web.run");
    assert_eq!(result["tools"][2]["message"], "ID-20");
    assert_eq!(stream.offset, events.len());
    let messages = stream.messages();
    assert_eq!(messages.len(), 1);
    assert_eq!(messages[0].id, "ID-16");
    assert!(messages[0].complete);
    assert_eq!(messages[0].content["text"], coend["stored"]);

    let mut commentary = Stream::new("ID-2", None);
    let mut record: Value = serde_json::from_str(data(17)).unwrap();
    record["v"]["message"]["channel"] = json!("commentary");
    for payload in [
        data(1),
        data(2),
        &record.to_string(),
        data(22),
        data(356),
        data(360),
    ] {
        commentary.push(payload).unwrap();
    }
    let missing = commentary.outcome();
    assert_eq!(missing["streamComplete"], true);
    assert_eq!(missing["progress"], "A **coend");
    assert_eq!(missing["terminal"], false);
    assert_eq!(missing["diagnostic"], "missing final record");

    let mut body: Value = serde_json::from_str(include_str!("../branches.json")).unwrap();
    let chat = body["conversation_id"].as_str().unwrap().to_owned();
    let recovered = |snapshot: &Value| {
        let mut turn = Stream::new("n1", Some(&chat));
        turn.parent = Some("n3".into());
        turn.reconcile(snapshot).unwrap();
        turn.outcome()
    };
    let reply = &mut body["mapping"]["n2"]["message"];
    reply["status"] = json!("finished_successfully");
    reply["end_turn"] = json!(true);
    reply["channel"] = json!("final");
    body["title"] = json!("Stored title");
    body["update_time"] = json!(1766533447.5);
    let mut stored = Stream::new("n1", Some(&chat));
    stored.parent = Some("n3".into());
    stored.reconcile(&body).unwrap();
    assert_eq!(stored.title.as_deref(), Some("Stored title"));
    assert_eq!(stored.title_revision, Some(1_766_533_447_500_000));
    let messages = stored.messages();
    assert_eq!(messages.len(), 2);
    assert!(messages[0].user && messages[0].id == "n1");
    assert!(messages[1].complete && messages[1].id == "n2");
    for (text, representation) in [
        (":codex-annotation", "marker only"),
        ("  :codex-annotation\n", "marker only"),
        (r#":codex-annotation{index="1" id="x"}"#, "marker only"),
        (
            r#":codex-annotation :codex-annotation{index="2" id="x"}"#,
            "marker only",
        ),
        ("", "empty"),
        ("Answer :codex-annotation", "text"),
        (":codex-annotation is the marker ChatGPT uses", "text"),
        ("text\n:codex-annotation{index=\"1\" id=\"x\"}", "text"),
        (":codex-annotations", "text"),
    ] {
        body["mapping"]["n2"]["message"]["content"]["parts"][0] = json!(text);
        let output = recovered(&body);
        assert_eq!(output["terminal"], true);
        assert_eq!(output["finalMessage"], "n2");
        assert_eq!(output["canonical"], text);
        assert_eq!(output["representation"], representation);
        assert_eq!(output["answer"], representation == "text");
    }
    let reply = &mut body["mapping"]["n2"]["message"];
    reply["content"]["parts"][0] = json!(":codex-annotation");
    reply["metadata"] =
        json!({"content_references":[{"matched_text":":codex-annotation","alt":"source"}]});
    let resolved = recovered(&body);
    assert_eq!(resolved["representation"], "resolved annotation");
    assert_eq!(resolved["text"], "source");
    assert_eq!(resolved["canonical"], ":codex-annotation");
    for mode in [Mode::Retry, Mode::Regenerate] {
        let previous = if mode == Mode::Retry { "n1" } else { "n4" };
        let mut variant = Stream::new(previous, Some(&chat));
        variant.mode = mode;
        variant.parent = Some("n1".into());
        assert!(variant.reconcile(&body).is_err());
        variant.response_id = Some("n0".into());
        assert!(variant.reconcile(&body).is_err());
        variant.response_id = Some("n2".into());
        variant.reconcile(&body).unwrap();
        let answer = variant.outcome();
        assert_eq!(answer["terminal"], true);
        assert_eq!(answer["finalMessage"], "n2");
        assert_eq!(answer["text"], "source");
    }
    body["mapping"]["n2"]["message"]["metadata"]["finish_details"] = json!({"type":"max_tokens"});
    assert_eq!(recovered(&body)["truncated"], true);
    body["mapping"]["n2"]["message"]["metadata"]["finish_details"]["type"] = json!("interrupted");
    let interrupted = recovered(&body);
    assert_eq!(interrupted["interrupted"], true);
    assert_eq!(interrupted["truncated"], false);
    assert_eq!(interrupted["answer"], false);
    let reply = &mut body["mapping"]["n2"]["message"];
    reply["metadata"] = json!({});
    reply["content"] = json!({"content_type":"execution_output","text":"result"});
    let unsupported = recovered(&body);
    assert_eq!(unsupported["terminal"], true);
    assert_eq!(unsupported["representation"], "unsupported");
    assert_eq!(unsupported["answer"], false);
    let mut wrong_parent = Stream::new("n1", Some(&chat));
    wrong_parent.parent = Some("n0".into());
    assert!(wrong_parent.reconcile(&body).is_err());
    assert_eq!(wrong_parent.outcome()["terminal"], false);
    body["current_node"] = json!("n3");
    let mut wrong_branch = Stream::new("n1", Some(&chat));
    assert!(wrong_branch.reconcile(&body).is_err());
    assert_eq!(wrong_branch.outcome()["conflicts"][0]["current"], "n3");

    let mut refusal = Stream::new("ID-2", Some("ID-1"));
    refusal.push(r#"{"conversation_id":"ID-1","error_code":"conversation_too_large","error":"human-readable message is irrelevant"}"#).unwrap();
    let failure = refusal.outcome();
    assert_eq!(failure["error"]["contextFull"], true);
    assert_eq!(failure["error"]["code"], "conversation_too_large");
    assert_eq!(failure["terminal"], false);
}
