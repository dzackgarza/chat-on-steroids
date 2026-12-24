use anyhow::{Context, Result, bail};
use eventsource_stream::Eventsource;
use futures_util::StreamExt;
use reqwest::{
    Client, StatusCode,
    header::{HeaderMap, HeaderValue},
};
use serde_json::{Value, json};
use std::{env, fs, path::PathBuf, process::ExitCode, time::Instant};
use uuid::Uuid;

fn private_client() -> Result<Client> {
    #[cfg(unix)]
    let dir = PathBuf::from(env::var_os("XDG_RUNTIME_DIR").context("Missing runtime directory")?)
        .join("cos-browser-chat");
    #[cfg(windows)]
    let dir = env::var_os("COS_DATA_DIR")
        .map(PathBuf::from)
        .or_else(|| dirs::config_dir().map(|path| path.join("chat-on-steroids")))
        .context("Missing profile directory")?
        .join("state/cos-browser-chat");
    let mut headers = HeaderMap::new();
    let key = fs::read_to_string(dir.join("key")).context("Cannot read the private service key")?;
    let mut token = HeaderValue::from_str(key.trim())?;
    token.set_sensitive(true);
    headers.insert("x-cos-chat", token);
    let client = Client::builder();
    #[cfg(unix)]
    let client = client.unix_socket(dir.join("http.sock"));
    let client = client
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .default_headers(headers)
        .build()?;
    Ok(client)
}

async fn activity_log(by: &str, id: &str) -> Result<()> {
    if !matches!(by, "chat" | "operation" | "sync") || id.is_empty() {
        bail!("Use chat-log chat|operation|sync ID")
    }
    let client = private_client()?;
    let mut offset = 0;
    loop {
        let page: Value = client
            .get("http://127.0.0.1:8780/api/log")
            .query(&[(by, id), ("offset", &offset.to_string())])
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?;
        let rows = page["items"].as_array().context("Invalid chat log")?;
        for row in rows {
            println!(
                "{} {} {}",
                row["at"].as_str().context("Missing timestamp")?,
                row["kind"].as_str().context("Missing record kind")?,
                row["facts"]
            );
        }
        if rows.len() < 100 {
            return Ok(());
        }
        offset += rows.len();
    }
}

async fn synchronize(result: &mut Value, dispatched: &mut bool) -> Result<()> {
    let client = private_client()?;
    let events = client
        .get("http://127.0.0.1:8780/api/events")
        .send()
        .await
        .context("Cannot connect to the private service")?
        .error_for_status()?;
    let mut stream = events.bytes_stream().eventsource();
    let initial = stream
        .next()
        .await
        .context("Event subscription ended before snapshot")??;
    let snapshot: Value = serde_json::from_str(&initial.data)?;
    if snapshot["kind"] != "snapshot" {
        bail!("Missing subscription snapshot");
    }
    *dispatched = true;
    let response = client
        .post("http://127.0.0.1:8780/api/sync")
        .json(&json!({"scope":"list","origin":"scheduled"}))
        .send()
        .await
        .context("No receipt from the service")?;
    if response.status() != StatusCode::ACCEPTED {
        *dispatched = false;
        bail!("Service refused synchronization ({})", response.status());
    }
    let receipt: Value = response.json().await?;
    let id = receipt["id"]
        .as_str()
        .context("Missing synchronization ID")?;
    Uuid::parse_str(id)?;
    result["id"] = json!(id);
    while let Some(event) = stream.next().await {
        let data: Value =
            serde_json::from_str(&event.context("Event subscription interrupted")?.data)?;
        if data["kind"] == "sync" && data["id"] == id && data["phase"] == "ended" {
            for field in ["listed", "read", "remaining", "error"] {
                result[field] = data
                    .get(field)
                    .context("Incomplete synchronization result")?
                    .clone();
            }
            return Ok(());
        }
    }
    bail!("Event subscription ended")
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> ExitCode {
    let args = env::args().skip(1).collect::<Vec<_>>();
    match args.as_slice() {
        [] => (),
        [command, by, id] if command == "log" => {
            return match activity_log(by, id).await {
                Ok(()) => ExitCode::SUCCESS,
                Err(error) => {
                    eprintln!("{error}");
                    ExitCode::FAILURE
                }
            };
        }
        _ => {
            eprintln!("Use chat-sync or chat-sync log chat|operation|sync ID");
            return ExitCode::FAILURE;
        }
    }
    let start = Instant::now();
    let mut result = json!({"id":null,"listed":null,"read":null,"remaining":null,"error":null});
    let mut dispatched = false;
    if let Err(error) = synchronize(&mut result, &mut dispatched).await {
        let state = if !dispatched {
            "Synchronization did not start"
        } else {
            "Synchronization outcome unknown"
        };
        result["error"] = json!(format!("{state}. {error}"));
    }
    result["elapsedMs"] = json!(start.elapsed().as_millis());
    println!("{result}");
    if result["error"].is_null() {
        ExitCode::SUCCESS
    } else {
        ExitCode::FAILURE
    }
}
