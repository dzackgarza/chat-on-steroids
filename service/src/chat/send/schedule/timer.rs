use anyhow::{Context, Result, bail, ensure};
use serde::Serialize;
use std::{
    env,
    ffi::OsString,
    fs,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::{io::AsyncWriteExt, process::Command, time::timeout};

const BEGIN: &str = "# BEGIN Chat On Steroids recurring tasks";
const END: &str = "# END Chat On Steroids recurring tasks";
const LIMIT: Duration = Duration::from_secs(12);

#[derive(Clone, Default, Serialize)]
pub(in crate::chat::send) struct Timer {
    pub installed: bool,
    pub error: Option<String>,
}

fn program() -> Result<OsString> {
    if let Some(program) = env::var_os("COS_CRONTAB") {
        return Ok(program);
    }
    ensure!(
        env::var_os("COS_DATA_DIR").is_none(),
        "A profile that COS_DATA_DIR names has no system timer."
    );
    Ok("crontab".into())
}

fn log() -> Result<PathBuf> {
    let state = match env::var_os("XDG_STATE_HOME") {
        Some(state) => PathBuf::from(state),
        None => PathBuf::from(env::var_os("HOME").context("HOME is not set")?).join(".local/state"),
    };
    Ok(state.join("chat-on-steroids/recurring-tasks.log"))
}

fn quoted(path: &Path) -> Result<String> {
    let text = path.to_str().context("A path for the timer is not text.")?;
    ensure!(
        !text.contains(['\r', '\n', '%']),
        "A path for the timer has a character that cron cannot hold."
    );
    Ok(format!("'{}'", text.replace('\'', "'\\''")))
}

fn merged(existing: &str, command: Option<&str>) -> Result<String> {
    let mut lines: Vec<&str> = existing.split('\n').collect();
    let at = |mark: &str| -> Vec<usize> {
        (0..lines.len())
            .filter(|index| lines[*index] == mark)
            .collect()
    };
    match (at(BEGIN).as_slice(), at(END).as_slice()) {
        ([], []) => (),
        ([begin], [end]) if begin < end => {
            lines.drain(begin..=end);
        }
        _ => bail!(
            "The crontab has a damaged or repeated Chat On Steroids block. Repair it by hand."
        ),
    }
    let mut text = lines.join("\n");
    if let Some(command) = command {
        if !text.is_empty() && !text.ends_with('\n') {
            text.push('\n');
        }
        text += &format!("{BEGIN}\n* * * * * {command}\n{END}\n");
    }
    Ok(text)
}

struct Answer {
    code: Option<i32>,
    output: String,
    error: String,
}

async fn crontab(argument: &str, input: Option<&str>) -> Result<Answer> {
    let mut child = Command::new(program()?)
        .arg(argument)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .context("The crontab program did not start")?;
    let mut stdin = child.stdin.take().context("No crontab input")?;
    let output = timeout(LIMIT, async {
        if let Some(input) = input {
            stdin.write_all(input.as_bytes()).await?;
        }
        drop(stdin);
        child.wait_with_output().await
    })
    .await
    .context("The crontab program did not end")??;
    Ok(Answer {
        code: output.status.code(),
        output: String::from_utf8(output.stdout).context("The crontab is not text")?,
        error: String::from_utf8_lossy(&output.stderr).trim().to_owned(),
    })
}

fn script(token: &Path) -> Result<String> {
    Ok(format!(
        r#"#!/bin/sh
set -eu
token=$(cat {})
scheduled_at=$(( $(date +%s) / 60 * 60000 ))
payload=$(printf '{{"scheduledAt":%s}}' "$scheduled_at")
for port in 8765 8766 8767 8768 8769; do
  if /usr/bin/curl --fail-with-body --silent --show-error --connect-timeout 2 --max-time 50 \
    --header "authorization: Bearer $token" --header "content-type: application/json" \
    --write-out '\n' --data "$payload" "http://127.0.0.1:$port/recurring-tasks/tick"; then
    exit 0
  fi
done
echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) scheduled work: the service did not accept the timer signal for minute $scheduled_at" >&2
exit 1
"#,
        quoted(token)?
    ))
}

async fn install(state: &Path, wanted: bool) -> Result<()> {
    let tick = state.join("recurring-tasks-tick.sh");
    let log = log()?;
    let command = format!("/bin/sh {} >> {} 2>&1", quoted(&tick)?, quoted(&log)?);
    let existing = crontab("-l", None).await?;
    ensure!(
        existing.code == Some(0) || existing.error.to_lowercase().contains("no crontab for"),
        "The crontab cannot be read: {}",
        existing.error
    );
    let next = merged(&existing.output, wanted.then_some(&command))?;
    if wanted {
        fs::create_dir_all(log.parent().context("No log directory")?)?;
        crate::write_private(&tick, script(&state.join("local-token"))?.as_bytes())?;
    }
    if next == existing.output {
        return Ok(());
    }
    let written = crontab("-", Some(&next)).await?;
    ensure!(
        written.code == Some(0),
        "The crontab cannot be written: {}",
        written.error
    );
    ensure!(
        crontab("-l", None).await?.output == next,
        "The crontab does not hold the timer entry after it was written."
    );
    Ok(())
}

pub(super) async fn sync(state: &Path, wanted: bool) -> Timer {
    match install(state, wanted).await {
        Ok(()) => Timer {
            installed: wanted,
            error: None,
        },
        Err(error) => Timer {
            installed: false,
            error: Some(format!("{error:#}")),
        },
    }
}
