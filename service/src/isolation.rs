use crate::{App, config::Config};
use anyhow::{Context, Result, ensure};
use axum::http::StatusCode;
use rusqlite::{Connection, OptionalExtension, Transaction, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    fmt, fs,
    io::{ErrorKind, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
};
use subtle::ConstantTimeEq;

#[derive(Debug)]
pub(crate) struct Fault {
    pub code: &'static str,
    message: String,
}

impl fmt::Display for Fault {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for Fault {}

impl Fault {
    pub(crate) fn status(&self) -> StatusCode {
        match self.code {
            "isolation_unavailable" => StatusCode::SERVICE_UNAVAILABLE,
            "strict_admission_required" | "WORKSTREAM_ALREADY_EXISTS" => StatusCode::CONFLICT,
            _ => StatusCode::BAD_REQUEST,
        }
    }
}

pub(crate) fn fault<T>(code: &'static str, message: impl Into<String>) -> Result<T> {
    Err(Fault {
        code,
        message: message.into(),
    }
    .into())
}

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Mode {
    Bwrap,
}

#[derive(Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Cleanup {
    #[default]
    OnFinish,
    Retain,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Tree {
    source: String,
    dest: String,
    #[serde(default)]
    exclude: Vec<String>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Bind {
    source: String,
    dest: String,
}

fn yes() -> bool {
    true
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Spec {
    mode: Mode,
    #[serde(default = "yes")]
    read_only: bool,
    copy: Vec<Tree>,
    #[serde(default)]
    ro_binds: Vec<Bind>,
    #[serde(default)]
    cleanup: Cleanup,
    #[serde(default)]
    allow_cooperative_mode: bool,
}

#[derive(Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum State {
    Provisioning,
    Active,
    Retained,
    Cleaned,
    Failed,
}

#[derive(Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Enforcement {
    Strict,
    Cooperative,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Record {
    state: State,
    enforcement: Enforcement,
    root_path: PathBuf,
    workspace_path: PathBuf,
    read_only: bool,
    ro_bind_dests: Vec<String>,
    spec: Spec,
    created_at: i64,
    updated_at: i64,
    cleaned_at: Option<i64>,
    stage_started_at: i64,
}

struct Entry {
    id: String,
    name: String,
    run: Option<String>,
    record: Record,
}

fn now() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

pub(crate) fn exclusive(workspace: bool, isolation: bool) -> Result<()> {
    if workspace && isolation {
        return fault(
            "mutually_exclusive_workspace_isolation",
            "workspace and isolation cannot both be supplied",
        );
    }
    Ok(())
}

fn destination(text: &str) -> Result<()> {
    if text.starts_with('/') || text.contains(['\\', '\0']) {
        return fault(
            "invalid_isolation_dest",
            format!("\"{text}\" must be a normalized relative path"),
        );
    }
    if text.split('/').any(|part| matches!(part, "" | "." | "..")) {
        return fault(
            "invalid_isolation_dest",
            format!("\"{text}\" contains an invalid path segment"),
        );
    }
    Ok(())
}

fn source(config: &Config, text: &str) -> Result<String> {
    let target = match config.resolve(text, None) {
        Ok(target) => target,
        Err(error) => return fault("invalid_isolation_source", format!("{text}: {error}")),
    };
    match (target.metadata(), target.path.to_str()) {
        (Ok(data), Some(path)) if data.is_dir() => Ok(path.to_owned()),
        _ => fault(
            "invalid_isolation_source",
            format!("{text} is not an existing directory"),
        ),
    }
}

pub(crate) fn check(config: &Config, value: &Value) -> Result<Spec> {
    let mut spec: Spec = match serde_json::from_value(value.clone()) {
        Ok(spec) => spec,
        Err(error) => return fault("invalid_isolation_spec", error.to_string()),
    };
    let within = |text: &str, limit| (1..=limit).contains(&text.chars().count());
    let paths = |spec: &Spec| -> Vec<(String, String)> {
        let copied = spec.copy.iter().map(|tree| (&tree.source, &tree.dest));
        let bound = spec.ro_binds.iter().map(|bind| (&bind.source, &bind.dest));
        copied
            .chain(bound)
            .map(|(source, dest)| (source.clone(), dest.clone()))
            .collect()
    };
    let given = paths(&spec);
    let sized = (1..=32).contains(&spec.copy.len())
        && spec.ro_binds.len() <= 32
        && given
            .iter()
            .all(|(source, dest)| within(source, 4096) && within(dest, 4096))
        && spec.copy.iter().all(|tree| {
            tree.exclude.len() <= 100 && tree.exclude.iter().all(|glob| within(glob, 512))
        });
    if !sized {
        return fault(
            "invalid_isolation_spec",
            "use 1 to 32 copy entries, at most 32 roBinds, paths of 1 to 4096 characters and at most 100 exclude patterns of 1 to 512 characters",
        );
    }
    for (index, (_, dest)) in given.iter().enumerate() {
        destination(dest)?;
        let beneath = |a: &str, b: &str| Path::new(a).starts_with(b);
        if let Some((_, other)) = given[..index]
            .iter()
            .find(|(_, other)| beneath(dest, other) || beneath(other, dest))
        {
            return fault(
                "invalid_isolation_dest",
                format!("\"{other}\" overlaps \"{dest}\""),
            );
        }
    }
    for tree in &mut spec.copy {
        tree.source = source(config, &tree.source)?;
    }
    for bind in &mut spec.ro_binds {
        bind.source = source(config, &bind.source)?;
    }
    Ok(spec)
}

fn run(command: &mut Command, refusal: &'static str) -> Result<()> {
    let program = command.get_program().to_string_lossy().into_owned();
    match command.stdin(Stdio::null()).output() {
        Ok(done) if done.status.success() => Ok(()),
        Ok(done) => fault(
            refusal,
            format!(
                "{program} ended with {}: {}",
                done.status,
                String::from_utf8_lossy(&done.stderr).trim()
            ),
        ),
        Err(error) => fault(
            "isolation_unavailable",
            format!("{program} could not start: {error}"),
        ),
    }
}

fn package() -> Result<PathBuf> {
    let place = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../node_modules/@anthropic-ai/sandbox-runtime"
    );
    fs::canonicalize(place)
        .or_else(|error| fault("isolation_unavailable", format!("sandbox-runtime: {error}")))
}

pub(crate) fn command(
    directory: &Path,
    words: impl IntoIterator<Item = String>,
) -> Result<(PathBuf, Vec<String>)> {
    if !cfg!(target_os = "linux") {
        return fault(
            "isolation_unavailable",
            "isolated workspaces are only available on Linux",
        );
    }
    let node = which::which("node")
        .or_else(|error| fault("isolation_unavailable", format!("node: {error}")))?;
    let home = directory.join("home");
    let mut args = vec![
        "-i".to_owned(),
        "PATH=/usr/local/bin:/usr/bin:/bin".to_owned(),
        "SHELL=/bin/bash".to_owned(),
        "TERM=dumb".to_owned(),
        "LANG=C.UTF-8".to_owned(),
        "TMPDIR=/tmp".to_owned(),
        format!("HOME={}", home.display()),
        format!("CLAUDE_CODE_TMPDIR={}", home.display()),
        node.display().to_string(),
        package()?.join("dist/cli.js").display().to_string(),
        "--settings".to_owned(),
        directory.join("settings.json").display().to_string(),
        "--".to_owned(),
    ];
    args.extend(words);
    Ok((PathBuf::from("/usr/bin/env"), args))
}

fn folder(path: &Path) -> Result<()> {
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
    Ok(builder.create(path)?)
}

fn materialize(record: &Record) -> Result<()> {
    let (directory, workspace) = (&record.root_path, &record.workspace_path);
    let home = directory.join("home");
    folder(workspace)?;
    folder(&home)?;
    let mut readable = vec![
        PathBuf::from("/usr"),
        PathBuf::from("/etc/ld.so.cache"),
        package()?,
        workspace.clone(),
        home.clone(),
    ];
    readable.extend(
        record
            .spec
            .ro_binds
            .iter()
            .map(|b| PathBuf::from(&b.source)),
    );
    let mut writable = vec![home];
    if !record.read_only {
        writable.push(workspace.clone());
    }
    let settings = json!({"network":{"allowedDomains":[],"deniedDomains":[]},
        "filesystem":{"denyRead":["/"],"allowRead":readable,"allowWrite":writable,"denyWrite":[]}});
    fs::write(directory.join("settings.json"), settings.to_string())?;
    let (program, args) = command(directory, ["/usr/bin/true".to_owned()])?;
    run(
        Command::new(program).args(args).current_dir(workspace),
        "isolation_unavailable",
    )?;
    for tree in &record.spec.copy {
        let to = workspace.join(&tree.dest);
        folder(&to)?;
        let mut copy = Command::new("rsync");
        copy.arg("-a");
        for pattern in &tree.exclude {
            let anchor = if pattern.contains('/') && !pattern.starts_with("**") {
                "/"
            } else {
                ""
            };
            copy.arg(format!("--exclude={anchor}{pattern}"));
        }
        copy.arg("--").arg(format!("{}/", tree.source)).arg(to);
        run(&mut copy, "invalid_isolation_source")?;
    }
    for bind in &record.spec.ro_binds {
        let to = workspace.join(&bind.dest);
        folder(to.parent().context("Invalid destination")?)?;
        #[cfg(unix)]
        std::os::unix::fs::symlink(&bind.source, to)?;
    }
    Ok(())
}

fn root(app: &App) -> Result<PathBuf> {
    Ok(fs::canonicalize(app.profile.join("state"))?.join("isolated-workspaces"))
}

fn note(app: &App, db: &Connection, run: Option<&str>, mut event: Value) -> Result<()> {
    let at = now();
    event["at"] = json!(at);
    event["source"] = json!("isolation");
    event["run"] = json!(run);
    let recorded = db.execute(
        "INSERT INTO schedule_events(run,at,data) SELECT id,?2,?3 FROM schedule_runs WHERE id=?1",
        params![run, at, event.to_string()],
    )?;
    if recorded == 0 {
        let mut options = fs::OpenOptions::new();
        options.append(true).create(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        writeln!(
            options.open(app.profile.join("state/workstreams-evidence.jsonl"))?,
            "{event}"
        )?;
    }
    Ok(())
}

fn find(db: &Connection, key: &str) -> Result<Option<Entry>> {
    db.query_row(
        "SELECT id,name,run,data FROM isolations WHERE reference=?1 OR id=?1",
        [key],
        |row| {
            Ok((
                row.get(0)?,
                row.get(1)?,
                row.get(2)?,
                row.get::<_, String>(3)?,
            ))
        },
    )
    .optional()?
    .map(|(id, name, run, data)| {
        Ok(Entry {
            id,
            name,
            run,
            record: serde_json::from_str(&data)?,
        })
    })
    .transpose()
}

fn transition(
    app: &App,
    db: &Connection,
    entry: Entry,
    to: State,
    cause: &str,
    facts: Value,
) -> Result<()> {
    let Entry {
        id,
        name,
        run,
        mut record,
    } = entry;
    let at = now();
    let event = json!({"workstream":name,"from":record.state,"to":to,"cause":cause,"facts":facts,
        "stageMs":(at - record.stage_started_at).max(0)});
    record.state = to;
    record.updated_at = at;
    record.stage_started_at = at;
    if to == State::Cleaned {
        record.cleaned_at = Some(at);
    }
    db.execute(
        "UPDATE isolations SET data=? WHERE id=?",
        params![serde_json::to_string(&record)?, id],
    )?;
    note(app, db, run.as_deref(), event)
}

pub(crate) fn provision(app: &App, spec: &Spec, name: &str, run: Option<&str>) -> Result<()> {
    let id = run.unwrap_or(name);
    let config = app.config();
    let root_path = root(app)?.join(id);
    let at = now();
    let record = Record {
        state: State::Provisioning,
        enforcement: if config.require_pre_provisioned_workstreams {
            Enforcement::Strict
        } else {
            Enforcement::Cooperative
        },
        workspace_path: root_path.join("workspace"),
        root_path,
        read_only: spec.read_only,
        ro_bind_dests: spec.ro_binds.iter().map(|bind| bind.dest.clone()).collect(),
        spec: spec.clone(),
        created_at: at,
        updated_at: at,
        cleaned_at: None,
        stage_started_at: at,
    };
    let facts = json!({"copy":spec.copy.len(),"roBinds":spec.ro_binds.len()});
    {
        let db = app.store.database();
        let taken = db.execute(
            "INSERT INTO isolations(id,run,name,data) VALUES(?,?,?,?)
             ON CONFLICT(id) DO UPDATE SET run=excluded.run,name=excluded.name,data=excluded.data
             WHERE isolations.reference IS NULL
                AND json_extract(isolations.data,'$.state') IN ('failed','cleaned')",
            params![id, run, name, serde_json::to_string(&record)?],
        )?;
        if taken == 0 {
            let held = find(&db, id)?.is_some_and(|entry| entry.record.state == State::Active);
            if run.is_some() && held {
                return Ok(());
            }
            return fault(
                "WORKSTREAM_ALREADY_EXISTS",
                format!("{id} already has an isolated workspace"),
            );
        }
        note(
            app,
            &db,
            run,
            json!({"workstream":name,"from":null,"to":State::Provisioning,
                "cause":"materialization","facts":facts,"stageMs":0}),
        )?;
    }
    let made = (|| {
        if record.enforcement == Enforcement::Cooperative && !spec.allow_cooperative_mode {
            return fault(
                "strict_admission_required",
                "requirePreProvisionedWorkstreams is disabled; set isolation.allowCooperativeMode: true to run cooperatively.",
            );
        }
        check(&config, &serde_json::to_value(spec)?)?;
        materialize(&record)
    })();
    let made = made.map_err(|error| {
        error.downcast::<Fault>().unwrap_or_else(|error| Fault {
            code: "invalid_isolation_source",
            message: format!("{error:#}"),
        })
    });
    if made.is_err() {
        remove(&record.root_path)?;
    }
    let db = app.store.database();
    let entry = find(&db, id)?.context("The isolation record is absent")?;
    match made {
        Ok(()) => transition(app, &db, entry, State::Active, "materialization", facts),
        Err(error) => {
            let cause = if error.code == "isolation_unavailable" {
                "bwrap_probe"
            } else {
                "materialization"
            };
            let facts = json!({"code":error.code,"message":error.message});
            transition(app, &db, entry, State::Failed, cause, facts)?;
            Err(error.into())
        }
    }
}

pub(crate) fn link(tx: &Transaction<'_>, id: &str, reference: &str) -> Result<()> {
    let linked = tx.execute(
        "UPDATE isolations SET reference=?2 WHERE id=?1",
        [id, reference],
    )?;
    ensure!(linked == 1, "The isolated workspace is absent");
    Ok(())
}

fn remove(path: &Path) -> Result<()> {
    match fs::remove_dir_all(path) {
        Err(error) if error.kind() != ErrorKind::NotFound => {
            Err(error).with_context(|| format!("Cannot remove {}", path.display()))
        }
        _ => Ok(()),
    }
}

fn set_aside(root_path: &Path) -> Result<PathBuf> {
    let aside = root_path.with_file_name(format!("~{}", crate::token()));
    match fs::rename(root_path, &aside) {
        Err(error) if error.kind() != ErrorKind::NotFound => Err(error.into()),
        _ => Ok(aside),
    }
}

fn clean(app: &App, db: &Connection, entry: Entry, facts: Value) -> Result<PathBuf> {
    let aside = set_aside(&entry.record.root_path)?;
    transition(app, db, entry, State::Cleaned, "cleanup", facts)?;
    Ok(aside)
}

pub(crate) fn discard(app: &App, id: &str, code: &str) -> Result<()> {
    let aside = {
        let db = app.store.database();
        let entry = find(&db, id)?.context("The isolation record is absent")?;
        clean(
            app,
            &db,
            entry,
            json!({"reason":"reserve_refused","code":code}),
        )?
    };
    remove(&aside)
}

pub(crate) fn settle(app: &App, key: &str) -> Result<()> {
    let aside = {
        let db = app.store.database();
        let due = db
            .query_row(
                "SELECT id,stated FROM (SELECT id,run,
                    (SELECT statement FROM claims WHERE reference=i.reference ORDER BY id DESC LIMIT 1)
                        IS NOT NULL AS stated,
                    EXISTS(SELECT 1 FROM commands JOIN claims c ON owner=c.id
                        WHERE c.reference=i.reference AND status='running') AS busy
                    FROM isolations i
                    WHERE (reference=?1 OR id=?1) AND json_extract(data,'$.state')='active')
                 WHERE NOT busy AND (stated OR run IS NOT NULL AND NOT EXISTS(
                    SELECT 1 FROM schedule_runs r WHERE r.id=run AND r.live=1))",
                [key],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, bool>(1)?)),
            )
            .optional()?;
        let Some((id, stated)) = due else {
            return Ok(());
        };
        let entry = find(&db, &id)?.context("The isolation record is absent")?;
        let retain = entry.record.spec.cleanup == Cleanup::Retain;
        let reason = match (stated, retain) {
            (true, _) => "claim_done",
            (false, true) => "retain",
            (false, false) => "on_finish",
        };
        let facts = json!({"reason":reason});
        if retain {
            return transition(app, &db, entry, State::Retained, "cleanup", facts);
        }
        clean(app, &db, entry, facts)?
    };
    remove(&aside)
}

pub(crate) fn cleanup(app: &App, name: &str) -> Result<(StatusCode, Value)> {
    let aside = {
        let db = app.store.database();
        let held = db
            .query_row(
                "SELECT i.id,EXISTS(SELECT 1 FROM commands JOIN claims c ON owner=c.id
                    WHERE c.reference=i.reference AND status='running')
                 FROM isolations i WHERE i.name=? AND i.reference IS NOT NULL",
                [name],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, bool>(1)?)),
            )
            .optional()?;
        let Some((id, busy)) = held else {
            return Ok((
                StatusCode::NOT_FOUND,
                json!({"error":"workstream_not_found"}),
            ));
        };
        let entry = find(&db, &id)?.context("The isolation record is absent")?;
        match entry.record.state {
            State::Cleaned => None,
            State::Retained if !busy => {
                Some(clean(app, &db, entry, json!({"via":"cleanup-isolation"}))?)
            }
            _ => return Ok((StatusCode::CONFLICT, json!({"error":"workstream_active"}))),
        }
    };
    if let Some(aside) = aside {
        remove(&aside)?;
    }
    Ok((StatusCode::OK, json!({"cleaned":true,"state":"cleaned"})))
}

pub(crate) fn reap(app: &App) -> Result<()> {
    let recorded = |db: &Connection| -> Result<Vec<(String, bool)>> {
        Ok(db
            .prepare("SELECT id,reference IS NULL AND run IS NULL FROM isolations")?
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?)
    };
    let ids = recorded(&app.store.database())?;
    let mut kept = Vec::new();
    for (id, unowned) in ids {
        {
            let db = app.store.database();
            let entry = find(&db, &id)?.context("The isolation record is absent")?;
            let facts = json!({"reason":"service_restart"});
            match entry.record.state {
                State::Provisioning => {
                    transition(app, &db, entry, State::Failed, "recovery", facts)?;
                }
                State::Active if unowned => {
                    transition(app, &db, entry, State::Cleaned, "recovery", facts)?;
                }
                _ => (),
            }
        }
        settle(app, &id)?;
        let entry = find(&app.store.database(), &id)?;
        if entry.is_some_and(|e| matches!(e.record.state, State::Active | State::Retained)) {
            kept.push(id);
        }
    }
    let folders = match fs::read_dir(root(app)?) {
        Ok(folders) => folders,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error.into()),
    };
    for folder in folders {
        let folder = folder?;
        let name = folder.file_name().to_string_lossy().into_owned();
        if kept.contains(&name) {
            continue;
        }
        remove(&folder.path())?;
        note(
            app,
            &app.store.database(),
            None,
            json!({"workstream":name,"from":null,"to":State::Cleaned,"cause":"startup_reap",
                "facts":{"rootPath":folder.path()},"stageMs":0}),
        )?;
    }
    Ok(())
}

pub(crate) fn view(db: &Connection, config: &Config, reference: &str) -> Result<Config> {
    let Some(Entry { record, .. }) = find(db, reference)? else {
        return Ok(config.clone());
    };
    ensure!(
        matches!(record.state, State::Active | State::Retained),
        "The isolated workspace of this workstream was removed."
    );
    let mut folders = vec![("workspace".to_owned(), record.workspace_path)];
    folders.extend(
        record
            .spec
            .ro_binds
            .into_iter()
            .map(|bind| (bind.dest, PathBuf::from(bind.source))),
    );
    Ok(config.confined(record.root_path, folders))
}

pub(crate) fn workspace(db: &Connection, id: &str) -> Result<PathBuf> {
    let entry = find(db, id)?.context("The isolated workspace is absent")?;
    Ok(entry.record.workspace_path)
}

pub(crate) fn shown(db: &Connection, key: &str) -> Result<Option<Value>> {
    Ok(find(db, key)?.map(|Entry { record, .. }| {
        let mut view = json!({"state":record.state,"enforcement":record.enforcement,
            "readOnly":record.read_only,"roBindDests":record.ro_bind_dests,
            "createdAt":record.created_at,"updatedAt":record.updated_at,
            "cleanedAt":record.cleaned_at});
        if matches!(record.state, State::Active | State::Retained) {
            view["rootPath"] = json!(record.root_path);
        }
        view
    }))
}

pub(crate) fn suffix(tx: &Transaction<'_>, config: &Config, reference: &str) -> Result<String> {
    if !config.require_pre_provisioned_workstreams {
        return Ok(String::new());
    }
    tx.execute(
        "INSERT OR IGNORE INTO admissions(reference,token) VALUES(?,?)",
        params![reference, format!("ct_{}", crate::token())],
    )?;
    let token: String = tx.query_row(
        "SELECT token FROM admissions WHERE reference=?",
        [reference],
        |row| row.get(0),
    )?;
    Ok(format!(" claim_token=\"{token}\""))
}

pub(crate) fn admit(
    db: &Connection,
    config: &Config,
    name: &str,
    given: Option<&str>,
) -> Result<()> {
    if !config.require_pre_provisioned_workstreams {
        return Ok(());
    }
    let expected: Option<String> = db
        .query_row(
            "SELECT token FROM admissions WHERE reference=
                (SELECT reference FROM claims WHERE name=?1 OR reference=?1 ORDER BY id DESC LIMIT 1)",
            [name],
            |row| row.get(0),
        )
        .optional()?;
    let matches = expected
        .zip(given)
        .is_some_and(|(expected, given)| expected.as_bytes().ct_eq(given.as_bytes()).into());
    if !matches {
        return fault(
            "invalid_claim_token",
            "the claim token is missing or does not match this workstream. No claim was issued. Use the exact claim_token from the assigned workstream setup without changing it.",
        );
    }
    Ok(())
}
