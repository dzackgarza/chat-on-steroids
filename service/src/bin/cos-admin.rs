use anyhow::{Context, Result, bail, ensure};
use reqwest::{
    blocking::{Client, RequestBuilder, Response},
    redirect::Policy,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    env, fs,
    io::{self, BufRead, BufReader, Read, Write},
    path::PathBuf,
    process::ExitCode,
    time::Duration,
};

const USAGE: &str = "Usage: cos-admin COMMAND
  status | executions | diagnostics | logs | follow
  command REFERENCE GENERATION [SESSION]
  settings (JSON patch on stdin) | secret (value on stdin, empty to clear)
  add-root NAME PATH | rename-root NAME NEW-NAME | remove-root NAME
  connect | disconnect
  pause | stop | resume REFERENCE GENERATION
  permissions REFERENCE GENERATION [DISABLED-CAPABILITY...]
  recordings [query=TEXT] [workstream=NAME] [conversationId=ID] [limit=N] [updatedAt=N id=ID]
  recording ID [from=N] [limit=N] | delete-recording ID";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Hello {
    app: String,
    #[serde(rename = "version")]
    _version: String,
}

struct Service {
    client: Client,
    address: String,
    bearer: String,
}

fn client(timeout: Option<Duration>) -> Result<Client> {
    Ok(Client::builder()
        .no_proxy()
        .redirect(Policy::none())
        .pool_max_idle_per_host(0)
        .connect_timeout(Duration::from_secs(5))
        .timeout(timeout)
        .build()?)
}

fn accepted(response: Response) -> Result<Response> {
    let status = response.status();
    ensure!(
        status.is_success(),
        "The service answered HTTP {status}: {}",
        response.text()?
    );
    Ok(response)
}

fn find(client: &Client) -> Result<String> {
    let ports = match env::var("COS_CONTROL_PORT") {
        Ok(port) => vec![port.parse::<u16>()?],
        Err(env::VarError::NotPresent) => (8765..=8769).collect(),
        Err(error) => return Err(error.into()),
    };
    let mut other = None;
    for port in ports {
        let address = format!("http://127.0.0.1:{port}");
        let Ok(response) = client.get(format!("{address}/hello")).send() else {
            continue;
        };
        if response
            .json::<Hello>()
            .is_ok_and(|hello| hello.app == "chat-on-steroids")
        {
            return Ok(address);
        }
        other = Some(port);
    }
    match other {
        Some(port) => {
            bail!(
                "The program on port {port} is not the Chat On Steroids service. No request sent."
            )
        }
        None => bail!("The service does not answer. No request sent."),
    }
}

impl Service {
    fn open() -> Result<Self> {
        let profile = env::var_os("COS_DATA_DIR")
            .map(PathBuf::from)
            .or_else(|| dirs::config_dir().map(|path| path.join("chat-on-steroids")))
            .context("Missing profile path")?;
        let bearer = fs::read_to_string(profile.join("state/local-token"))
            .context("Cannot read the owner credential of this profile")?;
        let client = client(Some(Duration::from_secs(60)))?;
        Ok(Self {
            address: find(&client)?,
            client,
            bearer: bearer.trim().to_owned(),
        })
    }

    fn get(&self, client: &Client, route: &str) -> RequestBuilder {
        client
            .get(format!("{}{route}", self.address))
            .bearer_auth(&self.bearer)
    }

    fn read(&self, route: &str) -> Result<Value> {
        Ok(accepted(self.get(&self.client, route).send()?)?.json()?)
    }

    fn executions(&self) -> Result<Value> {
        Ok(self.read("/workstreams")?["workstreams"].take())
    }

    fn send(&self, route: &str, body: &Value) -> Result<()> {
        let response = self
            .client
            .post(format!("{}{route}", self.address))
            .bearer_auth(&self.bearer)
            .json(body)
            .send()
            .context("No reply to the change. Its outcome is unknown and it was not repeated")?;
        accepted(response).map(drop)
    }

    fn change(&self, route: &str, body: &Value) -> Result<()> {
        let sent = self.send(route, body);
        let shown = self.read("/state").and_then(|state| show(&state));
        sent.and(shown)
    }

    fn control(&self, action: &str, body: &Value) -> Result<()> {
        let sent = self.send(&format!("/workstreams/{action}"), body);
        let shown = self.executions().and_then(|rows| show(&rows));
        sent.and(shown)
    }

    fn command(&self, reference: &str, generation: i64, session: Option<i64>) -> Result<()> {
        let mut request = self
            .get(&self.client, "/workstreams/commands")
            .query(&[("executionReference", reference)])
            .query(&[("generation", generation)]);
        if let Some(session) = session {
            request = request.query(&[("sessionId", session)]);
        }
        let mut rows = accepted(request.send()?)?.json::<Value>()?["commands"].take();
        if session.is_some() {
            rows = rows[0].take();
        }
        show(&rows)
    }

    fn recorded(&self, route: &str, fields: &[(&str, &str)]) -> Result<()> {
        let request = self.get(&self.client, route).query(fields);
        show(&accepted(request.send()?)?.json()?)
    }

    fn follow(&self) -> Result<()> {
        let events = accepted(self.get(&client(None)?, "/events").send()?)?;
        for line in BufReader::new(events).lines() {
            if let Some(data) = line?.strip_prefix("data:") {
                let state: Value = serde_json::from_str(data)?;
                let view = json!({"state":state,"workstreams":self.executions()?});
                writeln!(io::stdout(), "{view}")?;
            }
        }
        bail!("The event stream closed. Start follow again to read the current state.")
    }
}

fn field(text: &str) -> Result<(&str, &str)> {
    text.split_once('=')
        .with_context(|| format!("Write {text} as NAME=VALUE"))
}

fn show(view: &Value) -> Result<()> {
    Ok(writeln!(io::stdout(), "{view:#}")?)
}

fn input() -> Result<String> {
    let mut text = String::new();
    io::stdin().read_to_string(&mut text)?;
    Ok(text)
}

fn run(args: &[&str]) -> Result<()> {
    let open = Service::open;
    match *args {
        ["status"] => show(&open()?.read("/state")?),
        ["executions"] => show(&open()?.executions()?),
        ["diagnostics"] => show(&open()?.read("/diagnostics")?),
        ["logs"] => show(&open()?.read("/logs")?),
        ["follow"] => open()?.follow(),
        ["command", reference, generation] => {
            open()?.command(reference, generation.parse()?, None)
        }
        ["command", reference, generation, session] => {
            open()?.command(reference, generation.parse()?, Some(session.parse()?))
        }
        ["settings"] => {
            let patch: Value = serde_json::from_str(&input()?)?;
            open()?.change("/settings", &json!({"base":{},"patch":patch}))
        }
        ["secret"] => open()?.change("/secret", &json!({"value":input()?.trim()})),
        ["add-root", name, path] => open()?.change(
            "/roots/add",
            &json!({"name":name,"path":std::path::absolute(path)?}),
        ),
        ["rename-root", name, new] => {
            open()?.change("/roots/rename", &json!({"name":name,"newName":new}))
        }
        ["remove-root", name] => open()?.change("/roots/remove", &json!({"name":name})),
        [action @ ("connect" | "disconnect")] => {
            open()?.change(&format!("/connection/{action}"), &json!({}))
        }
        [action @ ("pause" | "stop" | "resume"), reference, generation] => open()?.control(
            action,
            &json!({"executionReference":reference,"generation":generation.parse::<i64>()?}),
        ),
        ["permissions", reference, generation, ref disabled @ ..] => open()?.control(
            "permissions",
            &json!({"executionReference":reference,"generation":generation.parse::<i64>()?,"disabled":disabled}),
        ),
        ["recordings", ref fields @ ..] => {
            let fields: Vec<_> = fields.iter().map(|text| field(text)).collect::<Result<_>>()?;
            open()?.recorded("/sessions", &fields)
        }
        ["recording", id, ref fields @ ..] => {
            let mut fields: Vec<_> = fields.iter().map(|text| field(text)).collect::<Result<_>>()?;
            fields.push(("id", id));
            open()?.recorded("/sessions/events", &fields)
        }
        ["delete-recording", id] => {
            let service = open()?;
            service.send("/sessions/delete", &json!({"id":id}))?;
            service.recorded("/sessions", &[])
        }
        _ => bail!("{USAGE}"),
    }
}

fn main() -> ExitCode {
    let args: Vec<String> = env::args().skip(1).collect();
    match run(&args.iter().map(String::as_str).collect::<Vec<_>>()) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error:#}");
            ExitCode::FAILURE
        }
    }
}
