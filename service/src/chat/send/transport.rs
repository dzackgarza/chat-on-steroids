use super::{
    Class, Session, Unprepared, Unsent,
    failure::{self, Preparation},
};
use anyhow::{Result, bail, ensure};
use process_wrap::tokio::{CommandWrap, KillOnDrop};
use reqwest::{
    Client, Response,
    header::{self, HeaderMap},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{path::Path, process::Stdio, time::Duration};
use tokio::{io::AsyncReadExt, process::Command, time::timeout};

const BROWSER: &str = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36";

#[derive(Deserialize)]
struct Problem {
    #[serde(default)]
    cause: Preparation,
    message: String,
}

fn unprepared(cause: Preparation, detail: String) -> Unprepared {
    Unprepared {
        failure: Unsent::Preparation(cause),
        detail: format!("Session preparation unavailable: {detail}"),
    }
}

pub(super) async fn prepare(temporary: bool, session: &Session) -> Result<(HeaderMap, Value)> {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
    let dir = tempfile::Builder::new().prefix("cos-prepare-").tempdir()?;
    #[cfg(target_os = "linux")]
    let mut command = {
        let mut child = Command::new(std::env::current_exe()?);
        child.arg("--wait-for-node");
        child
    };
    #[cfg(not(target_os = "linux"))]
    let mut command = Command::new("node");
    command
        .current_dir(root)
        .env("TMPDIR", dir.path())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .args([
            "--import",
            "tsx",
            "--input-type=commonjs",
            "--eval",
            r#"
const {pageChallenge}=require('./src/main/browser-chat/challenge.ts');
const {sessionPath}=require('./src/main/browser-chat/transport.ts');
const chrome=process.env.COS_BROWSER_CHAT_CHROME||"chromium";
const flags=(process.env.COS_BROWSER_CHAT_CHROME_FLAGS||"").split(" ").filter(Boolean);
pageChallenge(sessionPath(),chrome,flags)(process.argv[1]==="temporary")
  .then(template=>process.stdout.write(JSON.stringify(template),()=>process.exit(0)))
  .catch(error=>process.stdout.write(JSON.stringify({cause:error.cause,message:error.message}),()=>process.exit(1)));
"#,
            if temporary { "temporary" } else { "ordinary" },
        ]);
    let mut wrap = CommandWrap::from(command);
    wrap.wrap(KillOnDrop);
    #[cfg(unix)]
    wrap.wrap(process_wrap::tokio::ProcessGroup::leader());
    #[cfg(windows)]
    wrap.wrap(process_wrap::tokio::JobObject);
    let mut child = wrap.spawn()?;
    let (mut bytes, mut detail) = (Vec::new(), String::new());
    let mut stdout = child.stdout().take().unwrap();
    let mut stderr = child.stderr().take().unwrap();
    let result = timeout(Duration::from_secs(160), async {
        tokio::try_join!(
            stdout.read_to_end(&mut bytes),
            stderr.read_to_string(&mut detail)
        )?;
        child.wait().await
    })
    .await;
    if result.is_err() {
        child.start_kill()?;
        child.wait().await?;
    }
    let Ok(status) = result else {
        bail!(unprepared(
            Preparation::Unknown,
            "No answer in 160 s".into()
        ));
    };
    if !status?.success() {
        bail!(match serde_json::from_slice::<Problem>(&bytes) {
            Ok(problem) => unprepared(problem.cause, problem.message),
            Err(_) => unprepared(Preparation::Unknown, detail),
        });
    }
    let mut template: Value = serde_json::from_slice(&bytes)?;
    let headers: HeaderMap = serde_json::from_value::<std::collections::HashMap<String, String>>(
        template["headers"].take(),
    )?
    .iter()
    .map(|(k, v)| {
        Ok((
            header::HeaderName::from_bytes(k.as_bytes())?,
            header::HeaderValue::from_str(v)?,
        ))
    })
    .collect::<Result<_>>()?;
    if !headers.contains_key(header::AUTHORIZATION) {
        bail!(unprepared(
            Preparation::NotSignedIn,
            "The prepared request had no authorization".into()
        ));
    }
    ensure!(
        headers
            .get("chatgpt-account-id")
            .is_none_or(|h| h == session.account_id.as_str()),
        Unprepared {
            failure: Unsent::Session(failure::Session::SessionChanged),
            detail: "Account mismatch".into(),
        }
    );
    Ok((headers, template["body"].take()))
}

pub(super) async fn post(
    client: &Client,
    session: &Session,
    class: Class,
    live: Option<&HeaderMap>,
    conduit: Option<&str>,
    body: &Value,
) -> reqwest::Result<Response> {
    let path = match class {
        Class::Send => "f/conversation",
        Class::Resume => "f/conversation/resume",
        Class::Stop => "stop_conversation",
        Class::Detail | Class::List | Class::Mutation | Class::Limit => unreachable!(),
    };
    let mut req = match live {
        Some(headers) => {
            let mut headers = headers.clone();
            for name in [
                header::CONTENT_LENGTH,
                header::HOST,
                header::ACCEPT_ENCODING,
                header::ACCEPT,
            ] {
                headers.remove(name);
            }
            if conduit.is_some() {
                headers.remove("x-conduit-token");
            }
            client
                .post(format!("https://chatgpt.com/backend-api/{path}"))
                .headers(headers)
        }
        None => signed(client, session, reqwest::Method::POST, path),
    }
    .header(header::ACCEPT, "text/event-stream")
    .json(body);
    if let Some(token) = conduit {
        req = req.header("x-conduit-token", token);
    }
    if class == Class::Stop {
        req = req.timeout(Duration::from_secs(60));
    }
    req.send().await
}

pub(super) async fn limit(client: &Client, session: &Session) -> reqwest::Result<Response> {
    request(client, session, reqwest::Method::POST, "conversation/init")
        .json(&json!({"gizmo_id":null,"requested_default_model":null,
        "conversation_id":null,"timezone_offset_min":0}))
        .send()
        .await
}

pub(super) async fn detail(
    client: &Client,
    session: &Session,
    chat: &str,
) -> reqwest::Result<Response> {
    history(client, session, &format!("conversation/{chat}")).await
}

pub(super) async fn history(
    client: &Client,
    session: &Session,
    path: &str,
) -> reqwest::Result<Response> {
    request(client, session, reqwest::Method::GET, path)
        .send()
        .await
}

pub(super) fn request(
    client: &Client,
    session: &Session,
    method: reqwest::Method,
    path: &str,
) -> reqwest::RequestBuilder {
    signed(client, session, method, path).timeout(Duration::from_secs(60))
}

fn signed(
    client: &Client,
    session: &Session,
    method: reqwest::Method,
    path: &str,
) -> reqwest::RequestBuilder {
    let cookies = session
        .cookies
        .iter()
        .map(|(k, v)| format!("{k}={v}"))
        .collect::<Vec<_>>()
        .join("; ");
    client
        .request(method, format!("https://chatgpt.com/backend-api/{path}"))
        .bearer_auth(&session.access_token)
        .header("ChatGPT-Account-Id", &session.account_id)
        .header(header::COOKIE, cookies)
        .header(header::USER_AGENT, BROWSER)
        .header(header::ORIGIN, "https://chatgpt.com")
        .header(header::REFERER, "https://chatgpt.com/")
}
