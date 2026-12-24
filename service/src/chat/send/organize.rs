use super::{Failure, Sender, session};
use crate::chat::{queries, replica, stats, tree};
use axum::{Json, extract::State, http::StatusCode};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::sync::Arc;
use uuid::Uuid;

#[derive(Deserialize)]
#[serde(tag = "kind", deny_unknown_fields)]
pub(super) enum Action {
    #[serde(rename = "project.new")]
    New {
        name: String,
        #[serde(deserialize_with = "Option::deserialize")]
        parent: Option<String>,
    },
    #[serde(rename = "project.rename")]
    Rename { id: String, name: String },
    #[serde(rename = "project.move")]
    Move {
        id: String,
        #[serde(deserialize_with = "Option::deserialize")]
        parent: Option<String>,
        position: u32,
    },
    #[serde(rename = "project.delete")]
    Delete { id: String },
    #[serde(rename = "chat.place")]
    Place {
        chats: Vec<String>,
        #[serde(deserialize_with = "Option::deserialize")]
        project: Option<String>,
        #[serde(deserialize_with = "Option::deserialize")]
        position: Option<u32>,
    },
}

fn refused(reason: &str) -> Failure {
    Failure::Refused(StatusCode::CONFLICT, reason.to_owned())
}

fn name(value: &str) -> Result<&str, Failure> {
    let name = value.trim();
    if name.is_empty() {
        return Err(refused("Name the local project."));
    }
    if name.encode_utf16().count() > 500 {
        return Err(Failure::Invalid);
    }
    Ok(name)
}

fn parent(db: &Connection, id: &str) -> Result<Option<String>, Failure> {
    db.query_row(
        "select parent_id from local_project where id=?",
        [id],
        |row| row.get(0),
    )
    .optional()?
    .ok_or_else(|| refused("The local tree has no such project."))
}

pub(super) fn linked(account: &str, id: &str) -> Result<String, Failure> {
    replica::writer(account)?
        .query_row(
            "select observed_id from local_project where id=?",
            [id],
            |row| row.get::<_, Option<String>>(0),
        )
        .optional()?
        .ok_or_else(|| refused("The local tree has no such project."))?
        .ok_or_else(|| refused("Not a ChatGPT project"))
}

fn order(db: &Connection, group: Option<&str>) -> rusqlite::Result<()> {
    db.execute("with ranked as materialized (
        select id,row_number() over(order by position,name,id)-1 as n from local_project where parent_id is ?)
        update local_project set position=ranked.n from ranked where local_project.id=ranked.id",[group])?;
    Ok(())
}

fn places(db: &Connection, project: &str) -> rusqlite::Result<()> {
    db.execute("with ranked as materialized (
        select chat,row_number() over(order by position,chat)-1 as n from local_place where project=?)
        update local_place set position=ranked.n from ranked where local_place.chat=ranked.chat",[project])?;
    Ok(())
}

pub(super) async fn apply(
    State(sender): State<Arc<Sender>>,
    Json(action): Json<Action>,
) -> Result<Json<Value>, Failure> {
    let account = session()?.account_id;
    let mut db = replica::writer(&account)?;
    tree::ensure(&mut db)?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    match action {
        Action::New {
            name: title,
            parent: group,
        } => {
            if let Some(id) = &group {
                parent(&tx, id)?;
            }
            tx.execute("insert into local_project(id,name,parent_id,position)
                select ?1,?2,?3,coalesce(max(position)+1,0) from local_project where parent_id is ?3",
                params![Uuid::new_v4().to_string(),name(&title)?,group])?;
        }
        Action::Rename { id, name: title } => {
            if tx.execute(
                "update local_project set name=? where id=?",
                params![name(&title)?, id],
            )? != 1
            {
                return Err(refused("The local tree has no such project."));
            }
        }
        Action::Move {
            id,
            parent: group,
            position,
        } => {
            let old = parent(&tx, &id)?;
            if let Some(target) = &group {
                parent(&tx, target)?;
                if *target == id {
                    return Err(refused("A project cannot be moved into itself."));
                }
                if tx.prepare("with recursive ancestors(id) as (
                    select ?1 union select p.parent_id from local_project p join ancestors a on p.id=a.id)
                    select 1 from ancestors where id=?2")?.exists(params![target,id])?{
                    return Err(refused("A project cannot be moved into its own sub-project."))
                }
            }
            tx.execute("update local_project set position=position-1 where parent_id is ? and position>(select position from local_project where id=?)",params![old,id])?;
            tx.execute(
                "update local_project set position=position+1 where parent_id is ? and position>=?",
                params![group, position],
            )?;
            tx.execute(
                "update local_project set parent_id=?,position=? where id=?",
                params![group, position, id],
            )?;
            order(&tx, group.as_deref())?;
        }
        Action::Delete { id } => {
            let group = parent(&tx, &id)?;
            tx.execute(
                "update local_project set parent_id=? where parent_id=?",
                params![group, id],
            )?;
            if let Some(target) = &group {
                tx.execute(
                    "update local_place set project=? where project=?",
                    params![target, id],
                )?;
                places(&tx, target)?;
            } else {
                tx.execute("delete from local_place where project=?", [&id])?;
            }
            tx.execute(
                "insert or replace into meta(key,value)
                select 'project_deleted:'||observed_id,'1' from local_project
                where id=? and observed_id is not null",
                [&id],
            )?;
            tx.execute("delete from local_project where id=?", [id])?;
            order(&tx, group.as_deref())?;
        }
        Action::Place {
            chats,
            project,
            position,
        } => {
            if !(1..=1000).contains(&chats.len()) || !chats.iter().all(|id| queries::valid_uuid(id))
            {
                return Err(Failure::Invalid);
            }
            let ids = serde_json::to_string(&chats)?;
            let found = tx.query_row(
                "select count(*) from chat where temporary=0 and state!='confirmedRemoved'
                and id in (select value from json_each(?))",
                [&ids],
                |row| row.get::<_, u32>(0),
            )?;
            if found != chats.len() as u32 {
                return Err(refused("The replica has no such chat."));
            }
            tx.execute(
                "delete from local_place where chat in (select value from json_each(?))",
                [&ids],
            )?;
            if let Some(target) = project {
                parent(&tx, &target)?;
                places(&tx, &target)?;
                let count = tx.query_row(
                    "select count(*) from local_place where project=?",
                    [&target],
                    |row| row.get::<_, u32>(0),
                )?;
                let start = position.unwrap_or(count).min(count);
                tx.execute(
                    "update local_place set position=position+? where project=? and position>=?",
                    params![found, target, start],
                )?;
                tx.execute("insert into local_place(chat,project,position) select value,?1,?2+key from json_each(?3)",params![target,start,ids])?;
            }
        }
    }
    stats::update(&tx)?;
    let result = queries::read(&tx, "projects", queries::Query::default())?;
    tx.commit()?;
    let _ = sender.notifications.send((account, json!({"kind":"list"})));
    Ok(Json(result))
}
