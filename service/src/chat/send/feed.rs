use super::{Failure, Sender, upstream};
use rusqlite::{Connection, params};
use serde_json::{Value, json};
use std::collections::HashMap;

pub(super) struct Feed {
    account: String,
    after: i64,
    shown: HashMap<String, Value>,
    upstream: Value,
}

fn latest(db: &Connection) -> rusqlite::Result<i64> {
    db.query_row(
        "SELECT coalesce(max(rowid),0) FROM chat_operations",
        [],
        |r| r.get(0),
    )
}

impl Feed {
    pub(super) fn open(sender: &Sender, account: String) -> Result<Self, Failure> {
        let db = sender.app.store.database();
        Ok(Self {
            after: latest(&db)?,
            shown: HashMap::new(),
            upstream: upstream::facts(&db, &account)?,
            account,
        })
    }

    pub(super) fn changes(&mut self, sender: &Sender) -> Result<Vec<Value>, Failure> {
        let (started, facts) = {
            let db = sender.app.store.database();
            let started = db
                .prepare(
                    "SELECT operation FROM chat_operations WHERE account=? AND released=0
                    AND (active=1 OR rowid>?)
                    AND NOT EXISTS(SELECT 1 FROM worker_turns w WHERE w.operation=chat_operations.operation)
                    ORDER BY rowid",
                )?
                .query_map(params![self.account, self.after], |r| r.get::<_, String>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            self.after = latest(&db)?;
            (started, upstream::facts(&db, &self.account)?)
        };
        for id in started {
            self.shown.entry(id).or_default();
        }
        let mut events = Vec::new();
        if facts != self.upstream {
            self.upstream = facts;
            events.push(json!({"kind":"upstream"}));
        }
        let mut open = HashMap::new();
        for (id, last) in std::mem::take(&mut self.shown) {
            let status = sender.status(&self.account, &id, None)?;
            if status["released"] == true {
                continue;
            }
            let event = json!({"kind":"operation","operation":id,"chat":status["chat"],
                "message":status["message"],"state":status["state"],"reason":status["reason"],
                "text":status["outcome"]["text"].as_str().unwrap_or_default(),
                "temporary":status["temporary"]});
            if event != last {
                events.push(event.clone());
            }
            if status["active"] == true {
                open.insert(id, event);
            }
        }
        self.shown = open;
        Ok(events)
    }
}
