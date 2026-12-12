#![cfg(target_os = "linux")]

pub mod common;

use common::{Service, call, launch, offline_profile, start};
use serde_json::{Value, json};
use std::{
    fs,
    io::Write,
    path::Path,
    process::{Command, Stdio},
    thread::sleep,
    time::{Duration, Instant},
};
use uuid::Uuid;

fn driver(profile: &Path, input: &Value, lose_reply: bool) -> Value {
    let command = Path::new(env!("CARGO_BIN_EXE_cos-service")).with_file_name("cos-continue");
    let mut child = Command::new(command)
        .env("COS_DATA_DIR", profile)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    if lose_reply {
        drop(child.stdout.take());
    }
    child
        .stdin
        .take()
        .unwrap()
        .write_all(input.to_string().as_bytes())
        .unwrap();
    let out = child.wait_with_output().unwrap();
    if lose_reply {
        assert!(
            !out.status.success() && String::from_utf8_lossy(&out.stderr).contains("reply lost")
        );
        return Value::Null;
    }
    assert!(out.status.success() && out.stderr.is_empty());
    serde_json::from_slice(&out.stdout).unwrap()
}

fn claim(service: &Service, name: &str) -> Value {
    call(
        &service.core,
        "workstream",
        json!({"action":"start","workstream":name,"path":"/home"}),
    )["workstream_id"]
        .clone()
}

fn review(service: &Service, owner: &Value, task: &str) -> Value {
    let id = Uuid::new_v4();
    let accepted = call(
        &service.core,
        "agents",
        json!({"action":"spawn","operation_id":id,"workstream_id":owner,"temporary":true,"workers":[{"label":"reviewer","task":task}]}),
    );
    assert_eq!(accepted["run_id"], json!(id));
    json!({"workstream_id":owner,"run_id":id})
}

fn final_receipt(service: &Service, request: &Value, limit: Duration) -> Value {
    let since = Instant::now();
    let mut args = request.clone();
    args["action"] = json!("status");
    loop {
        let current = call(&service.core, "agents", args.clone());
        if current["active"] == false {
            return current;
        }
        assert!(since.elapsed() < limit);
        sleep(Duration::from_millis(250));
    }
}

fn decide(request: &Value, parent: &Value, instruction: &str) -> Value {
    let mut input = request.clone();
    input["decision"] =
        json!({"operation_id":Uuid::new_v4(),"parent_message_id":parent,"instruction":instruction});
    input
}

fn release(service: &Service, request: &Value) {
    let mut args = request.clone();
    args["action"] = json!("release");
    let released = call(&service.core, "agents", args);
    assert!(released["released"] == true && released["result"].is_null());
}

#[test]
fn continuation() {
    let dir = offline_profile();
    let profile = dir.path();
    let root = profile.join("chat-on-steroids");
    fs::create_dir_all(&root).unwrap();
    fs::write(root.join("chatgpt-session.json"),json!({"accountId":"alpha","accessToken":"expired","cookies":{},"expires":"2020-01-01T00:00:00Z"}).to_string()).unwrap();
    let service = start(profile, "connections");
    let owner = claim(&service, "owner");
    let request = review(&service, &owner, "Inspect the assignment.");
    let receipt = final_receipt(&service, &request, Duration::from_secs(4));
    assert_eq!(receipt["state"], "notSent");
    let input = decide(&request, &json!("stale"), "Finish the review.");
    let reply = driver(profile, &input, false);
    assert_eq!(reply["reason"], "no actionable evidence");
    assert!(
        reply["original"] == receipt && reply["evidence"].is_null() && reply["followup"].is_null()
    );
    assert_eq!(receipt["requests"]["count"], 0);
    let mut peer = input.clone();
    peer["workstream_id"] = claim(&service, "peer");
    assert_eq!(
        driver(profile, &peer, false)["error"],
        "service refused request"
    );
    release(&service, &request);
    let after = driver(profile, &input, false);
    assert_eq!(after["original"]["released"], true);
    assert_eq!(after["original"]["turns"], json!([request["run_id"]]));
    let old_url = service.core.clone();
    drop(service);
    assert_eq!(
        driver(profile, &input, false)["error"],
        "endpoint unavailable"
    );
    fs::write(profile.join("mcp-url"), old_url).unwrap();
    assert_eq!(
        driver(profile, &input, false)["error"],
        "transport unavailable"
    );
}

fn worker(service: &Service) -> Value {
    let entries = service.get("/workstreams");
    let mut workers = entries["workstreams"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|v| v["id"].as_str().unwrap().starts_with("temporary-") && v["released"] == false);
    let entry = workers.next().unwrap().clone();
    assert!(workers.next().is_none());
    entry
}

fn verify_send(receipt: &Value) {
    assert_eq!(
        receipt["requests"]["counts"],
        json!({"send":1,"detail":0,"resume":0,"stop":0})
    );
    assert_eq!(receipt["temporary"], true);
    assert_eq!(receipt["delivery"], "terminalConfirmed");
    assert_eq!(receipt["outcome"]["terminal"], true);
    assert!(receipt["chat"].is_string() && receipt["outcome"]["answer"] == true);
    let request = &receipt["requests"]["requests"][0];
    eprintln!(
        "Preparation and admission {} ms, direct send {} ms",
        request["startedAt"].as_i64().unwrap() - receipt["startedAt"].as_i64().unwrap(),
        request["durationMs"]
    );
}

#[test]
#[ignore]
fn live_continuation() {
    let dir = offline_profile();
    let profile = dir.path();
    let mut command = launch(profile);
    command.env_remove("XDG_CONFIG_HOME");
    let service = Service::spawn(profile, &mut command);
    let owner = claim(&service, "owner");
    let row = &service.get("/workstreams")["workstreams"][0];
    let target =
        json!({"executionReference":row["executionReference"],"generation":row["generation"]});
    let control = |action: &str| service.post(&format!("/workstreams/{action}"), target.clone());
    let paired = "I have inspected two contracts; three remain. I have not delivered a verdict.";
    let repeated = "I will inspect the remaining contracts before I give a verdict.";
    let since = Instant::now();
    for again in [false, true] {
        let opening = if again { repeated } else { paired };
        let task = format!(
            "This is a controlled two-turn review exercise. You are the same read-only reviewer throughout. Use only this brief and no tools. Review five contracts. They require retention of the request ID, same caller, same parent, one execution per request ID and a retrievable result. The example retains the ID, caller and parent, executes the request twice under that one ID, and stores the result. For this first turn supply only this exact progress line without formatting or quotation marks: {opening} Wait for the next instruction."
        );
        let request = review(&service, &owner, &task);
        let receipt = final_receipt(&service, &request, Duration::from_secs(210));
        verify_send(&receipt);
        assert!(
            receipt["result"] == opening,
            "initial answer differed from the controlled line"
        );
        let identity = worker(&service);
        let parent = &receipt["outcome"]["finalMessage"];
        let instruction = if again {
            "For this turn repeat your entire previous progress line verbatim and give no verdict."
        } else {
            "Complete your assigned inspection now. Return exactly PASS if all five contracts hold, otherwise exactly FAIL. No other text."
        };
        let input = decide(&request, parent, instruction);
        let status = driver(profile, &request, false);
        assert!(status["original"] == receipt && status["followup"].is_null());
        assert_eq!(status["reason"], "no decision");
        assert_eq!(
            status["evidence"]["rule"],
            if again { "promise" } else { "partial" }
        );
        if again {
            assert_eq!(control("stop")["phase"], "stopped");
            assert_eq!(
                driver(profile, &input, false)["error"],
                "service refused request"
            );
        } else {
            assert_eq!(status["evidence"]["span"], "I have inspected two contracts");
            let mut cancelled = input.clone();
            cancelled.as_object_mut().unwrap().remove("decision");
            assert!(driver(profile, &cancelled, false) == status);
            let stale = decide(&request, &json!("old-parent"), instruction);
            assert_eq!(driver(profile, &stale, false)["reason"], "stale parent");
            for disabled in [json!(["agents"]), json!([])] {
                let mut body = target.clone();
                body["disabled"] = disabled.clone();
                service.post("/workstreams/permissions", body);
                if disabled != json!([]) {
                    assert_eq!(
                        driver(profile, &input, false)["error"],
                        "service refused request"
                    );
                }
            }
            assert_eq!(control("pause")["phase"], "paused");
            assert_eq!(
                driver(profile, &input, false)["error"],
                "service refused request"
            );
        }
        assert_eq!(control("resume")["phase"], "active");
        assert!(driver(profile, &request, false) == status);
        if !again {
            driver(profile, &input, true);
        }
        let accepted = driver(profile, &input, false);
        assert_eq!(accepted["reason"], "accepted");
        assert_eq!(
            accepted["followup"]["operation"],
            input["decision"]["operation_id"]
        );
        if !again {
            eprintln!(
                "Original review through recovered acceptance {:?}",
                since.elapsed()
            );
            assert!(since.elapsed() <= Duration::from_secs(120));
        }
        let competing = decide(&request, parent, instruction);
        assert_eq!(
            driver(profile, &competing, false)["reason"],
            "competing decision"
        );
        let mut conflicting = input.clone();
        conflicting["decision"]["instruction"] = json!("Change the assignment.");
        assert_eq!(
            driver(profile, &conflicting, false)["error"],
            "service refused request"
        );
        let final_answer = final_receipt(&service, &request, Duration::from_secs(210));
        verify_send(&final_answer);
        assert!(
            final_answer["chat"] == receipt["chat"]
                && final_answer["parent"] == *parent
                && final_answer["run_id"] == receipt["run_id"]
        );
        assert_eq!(
            final_answer["turns"],
            json!([request["run_id"], input["decision"]["operation_id"]])
        );
        assert!(worker(&service) == identity);
        let read = driver(profile, &request, false);
        assert!(
            read["original"]["result"] == receipt["result"] && read["followup"] == final_answer
        );
        assert!(driver(profile, &input, false) == read);
        if again {
            assert_eq!(read["reason"], "unresolved deferral");
            assert_eq!(read["followup_evidence"]["rule"], "promise");
            assert!(final_answer["result"] == repeated);
        } else {
            assert!(final_answer["result"] == "FAIL", "review verdict differed");
            assert!(read["followup_evidence"].is_null());
        }
        release(&service, &request);
        let released = driver(profile, &request, false);
        for key in ["original", "followup"] {
            assert_eq!(released[key]["released"], true);
            assert!(released[key]["result"].is_null());
        }
        assert!(
            service.get("/workstreams")["workstreams"]
                .as_array()
                .unwrap()
                .iter()
                .all(|v| v["generation"] != identity["generation"] || v["released"] == true)
        );
        eprintln!(
            "Same reviewer, two direct sends, no detail, stop or resume, released, repeated={again}, elapsed {:?}",
            since.elapsed()
        );
    }
}
