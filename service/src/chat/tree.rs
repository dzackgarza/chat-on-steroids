use super::Failure;
use rusqlite::{Connection, TransactionBehavior, params};

pub(super) fn link(db: &Connection) -> rusqlite::Result<()> {
    db.execute(
        "insert or ignore into local_project(id,name,parent_id,position,observed_id)
        select id,name,null,(select coalesce(max(position),-1) from local_project where parent_id is null)
            +row_number() over(order by name,id),id from project
        where not exists(select 1 from meta where key='project_deleted:'||project.id)",
        [],
    )?;
    Ok(())
}

pub(super) fn place(db: &Connection, chat: &str, observed: Option<&str>) -> rusqlite::Result<()> {
    db.execute(
        "insert or ignore into local_place(chat,project,position)
        select ?1,id,(select coalesce(max(position)+1,0) from local_place where project=l.id)
        from local_project l where observed_id=?2",
        params![chat, observed],
    )?;
    Ok(())
}

pub(super) fn ensure(db: &mut Connection) -> Result<(), Failure> {
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    link(&tx)?;
    let seeded = tx
        .prepare("select 1 from meta where key='projects_seeded' and value='1'")?
        .exists([])?;
    if !seeded {
        tx.execute(
            "insert or ignore into local_place(chat,project,position)
            select c.id,l.id,row_number() over(order by l.id,coalesce(c.list_time,c.update_time) desc,c.id)-1
            from chat c join local_project l on l.id=c.project_id",
            [],
        )?;
        tx.execute(
            "insert or replace into meta(key,value) values('projects_seeded','1')",
            [],
        )?;
    }
    tx.commit()?;
    Ok(())
}
