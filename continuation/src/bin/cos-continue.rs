use cos_continuation::{Evidence, check};
use rmcp::{
    Peer, RoleClient, ServiceExt, model::CallToolRequestParams,
    transport::StreamableHttpClientTransport,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    env, fs,
    io::{self, Write},
    path::PathBuf,
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    workstream_id: String,
    run_id: String,
    decision: Option<Decision>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Decision {
    operation_id: String,
    parent_message_id: String,
    instruction: String,
}

fn evidence(receipt: &Value) -> Option<Evidence<'_>> {
    let outcome = &receipt["outcome"];
    if receipt["delivery"] != "terminalConfirmed"
        || receipt["state"] != "finished"
        || receipt["active"] != false
        || receipt["released"] != false
        || outcome["terminal"] != true
        || outcome["answer"] != true
        || outcome["interrupted"] != false
        || outcome["truncated"] != false
        || outcome["partial"] != false
        || !outcome["finalMessage"].is_string()
        || receipt["result"] != outcome["canonical"]
    {
        return None;
    }
    check(receipt["result"].as_str()?).evidence
}

async fn agents(
    client: &Peer<RoleClient>,
    request: &Request,
    action: &str,
    mut args: Value,
) -> Result<Value, &'static str> {
    args["workstream_id"] = json!(request.workstream_id);
    args["run_id"] = json!(request.run_id);
    args["action"] = json!(action);
    let Value::Object(arguments) = args else {
        unreachable!()
    };
    let call = CallToolRequestParams::new("agents").with_arguments(arguments);
    let result = client
        .call_tool(call)
        .await
        .map_err(|_| "transport unavailable")?;
    if result.is_error == Some(true) {
        return Err("service refused request");
    }
    result.structured_content.ok_or("missing receipt")
}

async fn run(request: Request) -> Result<Value, &'static str> {
    let root = env::var_os("COS_DATA_DIR").ok_or("COS_DATA_DIR required")?;
    let url = fs::read_to_string(PathBuf::from(root).join("mcp-url"))
        .map_err(|_| "endpoint unavailable")?;
    let client =
        ().serve(StreamableHttpClientTransport::from_uri(url.trim()))
            .await
            .map_err(|_| "transport unavailable")?;
    let status = |id: &str| agents(&client, &request, "status", json!({"operation_id":id}));
    let original = status(&request.run_id).await?;
    if original["operation"] != request.run_id
        || original["run_id"] != request.run_id
        || original["turns"][0] != request.run_id
    {
        return Err("invocation mismatch");
    }
    let pending = evidence(&original);
    let mut output =
        json!({"original":original,"evidence":pending,"followup":null,"followup_evidence":null});
    let successor = original["turns"][1].as_str();
    let follow = match &request.decision {
        None => match successor {
            Some(id) => status(id).await,
            None => {
                output["reason"] = json!("no decision");
                return Ok(output);
            }
        },
        Some(decision) => {
            let reason = if pending.is_none() {
                Some("no actionable evidence")
            } else if original["outcome"]["finalMessage"] != decision.parent_message_id {
                Some("stale parent")
            } else if successor.is_some_and(|id| id != decision.operation_id) {
                Some("competing decision")
            } else {
                None
            };
            if let Some(reason) = reason {
                output["reason"] = json!(reason);
                return Ok(output);
            }
            agents(&client, &request, "continue", json!(decision)).await
        }
    };
    match follow {
        Err(reason) => output["error"] = json!(reason),
        Ok(receipt) => {
            let repeated = evidence(&receipt);
            output["reason"] = json!(if repeated.is_some() {
                "unresolved deferral"
            } else if receipt["active"] == true {
                "accepted"
            } else {
                "follow-up receipt"
            });
            output["followup_evidence"] = json!(repeated);
            output["followup"] = receipt;
        }
    }
    Ok(output)
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<(), &'static str> {
    let request: Request =
        serde_json::from_reader(io::stdin()).map_err(|_| "invalid continuation request")?;
    let output = run(request).await.unwrap_or_else(
        |error| json!({"error":error,"original":null,"evidence":null,"followup":null}),
    );
    let mut writer = io::stdout().lock();
    serde_json::to_writer(&mut writer, &output).map_err(|_| "reply lost")?;
    writer.flush().map_err(|_| "reply lost")
}
