use super::{
    Sender, authorized,
    budget::{self, Class},
    now,
};
use anyhow::{Context, Result, bail, ensure};
use reqwest::Method;
use rusqlite::params;
use serde_json::Value;
use std::time::Duration;
use tokio::time::sleep;
impl Sender {
    pub(super) async fn history_permit(
        &self,
        account: &str,
        id: &str,
        trigger: &str,
        class: Class,
    ) -> Result<(super::Session, i64)> {
        loop {
            let login =
                authorized(account).map_err(|_| anyhow::anyhow!("Please sign in to ChatGPT"))?;
            let permit = {
                let mut db = self.app.store.database();
                let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
                let permit = budget::admit(&tx, account, id, class, "", now())?;
                if let Ok(row) = &permit {
                    tx.execute(
                        "update chat_requests set cause=? where id=?",
                        params![trigger, row],
                    )?;
                }
                tx.commit()?;
                permit
            };
            match permit {
                Err(hold) if hold.pacing => {
                    sleep(Duration::from_millis((hold.until - now()).max(0) as u64)).await
                }
                Err(hold) => bail!("{} until {}", hold.reason, hold.until),
                Ok(row) => return Ok((login, row)),
            }
        }
    }

    pub(super) fn request_facts(
        &self,
        attempt: i64,
        method: &str,
        path: &str,
    ) -> rusqlite::Result<String> {
        self.app.store.database().query_row("select json_object(
            'trigger',cause,'method',?3,'path',?2,'class',class,'status',status,'ms',finished-started,
            'error',code,'retryAfter',retry_after,'resetAt',reset_at,'until',held_until,'scope',scope,
            'reason',reason,'source',source) from chat_requests where id=?1",
            params![attempt,format!("/backend-api/{path}"),method],|row|row.get::<_,String>(0))
    }

    pub(super) async fn project_pages(
        &self,
        account: &str,
        operation: &str,
        trigger: &str,
        project: Option<&str>,
    ) -> Result<Vec<Value>> {
        let mut items = Vec::new();
        let mut cursor = project.map(|_| String::from("0"));
        loop {
            let mut path = match project {
                Some(key) => format!("gizmos/{key}/conversations?"),
                None => "gizmos/snorlax/sidebar?owned_only=true&conversations_per_gizmo=0&".into(),
            };
            if let Some(next) = cursor {
                path.push_str(
                    &url::form_urlencoded::Serializer::new(String::new())
                        .append_pair("cursor", &next)
                        .finish(),
                );
            }
            let (status, mut page) = self
                .management_request(
                    account,
                    None,
                    operation,
                    trigger,
                    Class::List,
                    (Method::GET, path, None),
                )
                .await
                .map_err(anyhow::Error::msg)?;
            ensure!(status == 200, "Project list returned HTTP {status}");
            items.append(
                page["items"]
                    .as_array_mut()
                    .context("Missing project page")?,
            );
            match &page["cursor"] {
                Value::Null => break,
                Value::String(next) if next.is_empty() => break,
                Value::String(next) => cursor = Some(next.clone()),
                _ => bail!("Invalid project cursor"),
            }
        }
        Ok(items)
    }
}
