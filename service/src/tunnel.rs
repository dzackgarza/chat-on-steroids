use crate::{App, config};
use anyhow::{Context, Result, bail, ensure};
use process_wrap::tokio::{ChildWrapper, CommandWrap, KillOnDrop};
use std::{env, process::Stdio, sync::Arc, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, BufReader},
    process::Command,
    time::{sleep, timeout},
};

#[derive(Default)]
pub struct Tunnel(Option<Box<dyn ChildWrapper>>);

impl Tunnel {
    pub async fn stop(&mut self) -> Result<()> {
        if let Some(mut child) = self.0.take()
            && child.try_wait()?.is_none()
        {
            child.start_kill()?;
            timeout(Duration::from_secs(3), child.wait()).await??;
        }
        Ok(())
    }
}

impl Drop for Tunnel {
    fn drop(&mut self) {
        if let Some(child) = self.0.as_mut() {
            let _ = child.start_kill();
        }
    }
}

pub fn shares_origin(app: &App) -> bool {
    env::var_os("COS_EXTERNAL_URL").is_some() || app.config().tunnel.kind != "openai"
}

pub async fn start(
    app: &Arc<App>,
    host: &str,
    path: &str,
    tunnel_id: &str,
) -> Result<(String, Tunnel)> {
    let origin = format!("http://{host}");
    let cfg = app.config().tunnel;
    if let Ok(external) = env::var("COS_EXTERNAL_URL") {
        let url = url::Url::parse(&external).context("Invalid COS_EXTERNAL_URL")?;
        ensure!(
            matches!(url.scheme(), "https" | "http")
                && url.host().is_some()
                && url.query().is_none()
                && url.fragment().is_none(),
            "Expected an external HTTP base URL"
        );
        return Ok((external.trim_end_matches('/').to_owned(), Tunnel(None)));
    }
    if cfg.kind == "manual" {
        return Ok((origin, Tunnel(None)));
    }
    let openai = cfg.kind == "openai";
    let binary = if !cfg.binary_path.is_empty() {
        &cfg.binary_path
    } else if openai {
        "tunnel-client"
    } else {
        "cloudflared"
    };
    let mut cmd = Command::new(binary);
    cmd.stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .env_clear();
    for key in [
        "PATH",
        "HOME",
        "USERPROFILE",
        "SystemRoot",
        "TMP",
        "TEMP",
        "TMPDIR",
        "SSL_CERT_FILE",
        "SSL_CERT_DIR",
    ] {
        if let Some(value) = env::var_os(key) {
            cmd.env(key, value);
        }
    }
    let work = tempfile::tempdir()?;
    let health = work.path().join("health.url");
    if openai {
        let credential = config::secret(&app.profile)?.context("Missing tunnel credential")?;
        ensure!(!tunnel_id.is_empty(), "Missing tunnel ID");
        cmd.args([
            "run",
            "--control-plane.tunnel-id",
            tunnel_id,
            "--health.listen-addr",
            "127.0.0.1:0",
            "--health.url-file",
        ])
        .arg(&health)
        .args(["--log.format", "json", "--log.level", "info"])
        .env("CONTROL_PLANE_API_KEY", credential)
        .env("MCP_SERVER_URL", format!("url={origin}{path},channel=main"));
    } else {
        cmd.args([
            "tunnel",
            "--no-autoupdate",
            "--url",
            &origin,
            "--http-host-header",
            host,
        ])
        .stderr(Stdio::piped());
    }
    let mut group = CommandWrap::from(cmd);
    group.wrap(KillOnDrop);
    #[cfg(unix)]
    group.wrap(process_wrap::tokio::ProcessGroup::leader());
    #[cfg(windows)]
    group.wrap(process_wrap::tokio::JobObject);
    let mut provider = Tunnel(Some(group.spawn()?));
    let child = provider.0.as_mut().unwrap();
    let base = if openai {
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(3))
            .no_proxy()
            .build()?;
        timeout(Duration::from_secs(60), async {
            loop {
                ensure!(
                    child.try_wait()?.is_none(),
                    "Tunnel client stopped before readiness"
                );
                if let Ok(base) = tokio::fs::read_to_string(&health).await
                    && base.starts_with("http://127.0.0.1:")
                    && client
                        .get(format!("{}/readyz", base.trim().trim_end_matches('/')))
                        .send()
                        .await
                        .is_ok_and(|r| r.status().is_success())
                {
                    return Ok::<_, anyhow::Error>(origin);
                }
                sleep(Duration::from_millis(250)).await;
            }
        })
        .await
        .context("Tunnel client readiness timed out")??
    } else {
        let mut lines =
            BufReader::new(child.stderr().take().context("Missing tunnel output")?).lines();
        let base = timeout(Duration::from_secs(45), async {
            while let Some(line) = lines.next_line().await? {
                if let Some(url) = line
                    .split_whitespace()
                    .find(|s| s.starts_with("https://") && s.ends_with(".trycloudflare.com"))
                {
                    return Ok(url.to_owned());
                }
            }
            bail!("Cloudflare exited before publishing the tunnel")
        })
        .await
        .context("Cloudflare tunnel timed out")??;
        tokio::spawn(async move { while let Ok(Some(_)) = lines.next_line().await {} });
        base
    };
    Ok((base, provider))
}
