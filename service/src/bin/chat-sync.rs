use anyhow::{Context, Result, ensure};
use reqwest::{
    Method, StatusCode,
    blocking::{Client, Response},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    env, fs,
    io::{BufRead, BufReader},
    path::PathBuf,
    process::ExitCode,
    time::Instant,
};

#[derive(Deserialize)]
struct Receipt {
    id: String,
}

#[derive(Deserialize)]
struct Outcome {
    listed: Option<u64>,
    read: u64,
    remaining: Option<u64>,
    error: Option<String>,
}

struct Service {
    client: Client,
    key: String,
}

impl Service {
    fn open() -> Result<Self> {
        let builder = Client::builder().no_proxy().timeout(None);
        #[cfg(unix)]
        let (builder, directory) = {
            let directory = env::var_os("XDG_RUNTIME_DIR")
                .map(PathBuf::from)
                .context("XDG_RUNTIME_DIR is required")?
                .join("cos-browser-chat");
            (builder.unix_socket(directory.join("http.sock")), directory)
        };
        #[cfg(windows)]
        let directory = env::var_os("COS_DATA_DIR")
            .map(PathBuf::from)
            .or_else(|| dirs::config_dir().map(|path| path.join("chat-on-steroids")))
            .context("Missing profile path")?
            .join("state/cos-browser-chat");
        let key = fs::read_to_string(directory.join("key"))
            .context("Cannot read the private chat key")?;
        Ok(Self {
            client: builder.build()?,
            key: key.trim().to_owned(),
        })
    }

    fn request(
        &self,
        method: Method,
        route: &str,
        body: Option<&Value>,
        expected: StatusCode,
    ) -> Result<Response> {
        let mut request = self
            .client
            .request(method, format!("http://127.0.0.1:8780/api/{route}"))
            .header("x-cos-chat", &self.key);
        if let Some(body) = body {
            request = request.json(body);
        }
        let response = request.send()?;
        let status = response.status();
        ensure!(
            status == expected,
            "The service answered {route} with HTTP {status}: {}",
            response.text()?
        );
        Ok(response)
    }
}

fn start() -> Result<(Response, String)> {
    let service = Service::open()?;
    let events = service.request(Method::GET, "events", None, StatusCode::OK)?;
    let receipt: Receipt = service
        .request(
            Method::POST,
            "sync",
            Some(&json!({"scope":"list","origin":"scheduled"})),
            StatusCode::ACCEPTED,
        )?
        .json()?;
    Ok((events, receipt.id))
}

fn finish(events: Response, id: &str) -> Result<Outcome> {
    for line in BufReader::new(events).lines() {
        let line = line?;
        let Some(data) = line.strip_prefix("data:") else {
            continue;
        };
        let event: Value = serde_json::from_str(data)?;
        if event["kind"] == "sync" && event["phase"] == "ended" && event["id"] == id {
            return Ok(serde_json::from_value(event)?);
        }
    }
    anyhow::bail!("The event stream closed")
}

fn main() -> ExitCode {
    let started = Instant::now();
    let mut report = json!({"id":null,"listed":null,"read":null,"remaining":null});
    let error = match start() {
        Err(cause) => Some(format!("Synchronization did not start. {cause:#}")),
        Ok((events, id)) => {
            report["id"] = json!(id);
            match finish(events, &id) {
                Err(cause) => Some(format!("Synchronization outcome unknown. {cause:#}")),
                Ok(outcome) => {
                    report["listed"] = json!(outcome.listed);
                    report["read"] = json!(outcome.read);
                    report["remaining"] = json!(outcome.remaining);
                    outcome.error
                }
            }
        }
    };
    report["elapsedMs"] = json!(started.elapsed().as_millis() as u64);
    report["error"] = json!(error);
    println!("{report}");
    if error.is_some() {
        ExitCode::FAILURE
    } else {
        ExitCode::SUCCESS
    }
}
