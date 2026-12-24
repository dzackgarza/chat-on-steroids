use crate::budget::{Class::*, Hold, Limit as State, Signal, admit, checked, finish, init, report};
use reqwest::header::{HeaderMap, RETRY_AFTER};
use rusqlite::{Connection, TransactionBehavior};
use serde_json::{Value, json};

const MINUTE: i64 = 60_000;

fn block(reset: &str) -> Value {
    json!({"blocked_features":[{"name":"send","resets_after":reset}],"limits_progress":[]})
}

pub fn calculation() {
    let start = 1_790_454_840_000;
    let rate = Signal::Rate { retry: None };
    let counted = State::default().observe(rate, start, start);
    assert_eq!(
        counted,
        State {
            until: start + 15 * MINUTE,
            strikes: 0,
            counted: start,
            block: false,
            reset: None,
            reason: "rate_limited".into(),
            source: "calculated".into()
        }
    );
    let repeat = start + 5 * MINUTE - 1;
    assert_eq!(counted.clone().observe(rate, repeat, repeat), counted);
    let stale = start + 20 * MINUTE;
    assert_eq!(
        counted.clone().observe(rate, stale - 2 * MINUTE - 1, stale),
        counted
    );
    let retry = start + 60 * MINUTE;
    let supplied = counted
        .clone()
        .observe(Signal::Rate { retry: Some(retry) }, repeat, repeat);
    assert_eq!(
        (supplied.until, supplied.source.as_str(), supplied.counted),
        (retry, "retryAfter", start)
    );

    let reset = start + 16 * MINUTE;
    let checked = start + MINUTE;
    let first = counted.observe(Signal::Block { reset }, checked, checked);
    assert_eq!(
        first,
        State {
            until: reset + 30_000,
            strikes: 1,
            counted: checked,
            block: true,
            reset: Some(reset),
            reason: "usage_limit".into(),
            source: "reset".into()
        }
    );
    let again = checked + 5 * MINUTE - 1;
    let later = reset + 40 * MINUTE;
    let second = first
        .clone()
        .observe(Signal::Block { reset: later }, again, again);
    assert_eq!(
        (second.strikes, second.counted, second.until),
        (1, checked, later + 30_000)
    );
    assert_eq!(first.clone().observe(rate, again, again), first);

    let mut state = State::default();
    let mut now = start;
    for minutes in [15, 30, 60, 120, 240, 240] {
        now = state.until.max(start);
        state = state.observe(Signal::Block { reset: now }, now, now);
        assert_eq!(state.until, now + minutes * MINUTE);
        assert_eq!(state.source, "calculated");
    }
    let kept = now + 360 * MINUTE;
    let block = Signal::Block { reset: 0 };
    assert_eq!(state.clone().observe(block, kept, kept).strikes, 7);
    let cleared = state.observe(block, kept + 1, kept + 1);
    assert_eq!(
        (cleared.strikes, cleared.until),
        (1, kept + 1 + 15 * MINUTE)
    );
}

pub fn evidence() {
    let store = Connection::open_in_memory().unwrap();
    init(&store).unwrap();
    let empty = HeaderMap::new();
    let start = 1_790_454_840_000;
    let held = |account: &str, now: i64| admit(&store, account, "next", Send, "", now).unwrap();
    for (class, status) in [
        (Detail, 429),
        (List, 429),
        (Mutation, 429),
        (Resume, 429),
        (Stop, 429),
        (Limit, 429),
        (Send, 400),
        (Send, 413),
        (Send, 503),
    ] {
        let account = format!("{class:?}-{status}");
        let attempt = admit(&store, &account, "first", class, "", start)
            .unwrap()
            .unwrap();
        finish(&store, attempt, Some(status), &empty, None, start + 100).unwrap();
        assert!(held(&account, start + 30_000).is_ok(), "{account}");
    }

    let refused = admit(&store, "alpha", "first", Send, "", start)
        .unwrap()
        .unwrap();
    finish(&store, refused, Some(429), &empty, None, start + 100).unwrap();
    finish(
        &store,
        refused,
        Some(429),
        &empty,
        Some("named"),
        start + 200,
    )
    .unwrap();
    let hold = Hold {
        until: start + 100 + 15 * MINUTE,
        scope: "send".into(),
        reason: "rate_limited".into(),
        source: "calculated".into(),
        pacing: false,
        reset: None,
    };
    let row = &report(&store, "alpha", "first").unwrap()["requests"][0];
    assert_eq!(row["until"], hold.until);
    assert_eq!(row["reason"], "rate_limited");
    assert_eq!(row["code"], "named");
    let paced = admit(&store, "alpha", "first", Limit, "", start + 29_999)
        .unwrap()
        .unwrap_err();
    assert!(paced.pacing);
    assert_eq!(paced.until, start + 30_000);
    for (index, (status, answer, code)) in [
        (
            200,
            json!({"blocked_features":[],"limits_progress":[{"feature_name":"send","remaining":0}]}),
            json!("no_send_block"),
        ),
        (200, json!({}), json!("invalid_answer")),
        (200, block("soon"), json!("invalid_answer")),
        (500, Value::Null, Value::Null),
    ]
    .into_iter()
    .enumerate()
    {
        let at = start + 30_000 + index as i64 * 2 * MINUTE;
        let operation = format!("check-{index}");
        if index > 0 {
            let recent = admit(&store, "alpha", &operation, Limit, "", at - 1)
                .unwrap()
                .unwrap_err();
            assert!(!recent.pacing);
            assert_eq!((recent.reason.as_str(), recent.until), ("recent_check", at));
        }
        let check = admit(&store, "alpha", &operation, Limit, "", at)
            .unwrap()
            .unwrap();
        finish(&store, check, Some(status), &empty, None, at + 100).unwrap();
        if status == 200 {
            checked(&store, check, &answer, at + 100, at + 200).unwrap();
        }
        assert_eq!(
            report(&store, "alpha", &operation).unwrap()["requests"][0]["code"],
            code
        );
        assert_eq!(held("alpha", at + 300).unwrap_err(), hold);
    }
    assert!(held("alpha", hold.until).is_ok());
    let check = admit(&store, "beta", "check", Limit, "", start)
        .unwrap()
        .unwrap();
    finish(&store, check, Some(200), &empty, None, start + 100).unwrap();
    assert!(held("beta", start + 101).is_ok());
}

pub fn restart() {
    let dir = tempfile::tempdir().unwrap();
    let now = 1_790_454_840_000;
    let paths = [3, 8].map(|hours| {
        let path = dir.path().join(format!("{hours}.sqlite"));
        let store = Connection::open(&path).unwrap();
        init(&store).unwrap();
        store
            .execute(
                "INSERT INTO chat_limits VALUES('alpha',?1,?2,?3,1,?1-30000,'usage_limit','reset')",
                [now + hours * 60 * MINUTE, hours, now - MINUTE],
            )
            .unwrap();
        path
    });
    for (path, hours) in paths.iter().zip([3, 8]) {
        let store = Connection::open(path).unwrap();
        init(&store).unwrap();
        let until = now + hours * 60 * MINUTE;
        let hold = admit(&store, "alpha", "first", Send, "", now)
            .unwrap()
            .unwrap_err();
        assert_eq!((hold.until, hold.reset), (until, Some(until - 30_000)));
        assert!(
            admit(&store, "beta", "first", Send, "", now)
                .unwrap()
                .is_ok()
        );
    }
    let store = Connection::open(&paths[0]).unwrap();
    let saved = store.path().unwrap().to_owned();
    for (column, value) in [
        ("held_until", "'later'"),
        ("held_until", "-1"),
        ("strikes", "9e999"),
        ("strikes", "1.5"),
        ("counted_at", "-1"),
        ("reset_at", "'later'"),
        ("source", "x'00'"),
    ] {
        store.execute_batch("SAVEPOINT damage").unwrap();
        store
            .execute_batch(&format!("UPDATE chat_limits SET {column}={value}"))
            .unwrap();
        for account in ["alpha", "gamma"] {
            let error = admit(&store, account, "damaged", Send, "", now)
                .unwrap_err()
                .to_string();
            for part in [
                saved.as_str(),
                "chat_limits record 1",
                column,
                "Stop the service",
                "start the service",
            ] {
                assert!(error.contains(part), "{error}");
            }
        }
        assert_eq!(report(&store, "gamma", "damaged").unwrap()["count"], 0);
        assert!(
            admit(&store, "gamma", "read", Detail, "", now)
                .unwrap()
                .is_ok()
        );
        store
            .execute_batch("ROLLBACK TO damage; RELEASE damage")
            .unwrap();
    }
    store
        .execute_batch("UPDATE chat_requests SET started='x' WHERE class='send'")
        .unwrap();
    let error = admit(&store, "beta", "damaged", Send, "", now)
        .unwrap_err()
        .to_string();
    assert!(error.contains("last send in chat_requests"), "{error}");
    store.execute_batch("DROP TABLE chat_limits").unwrap();
    let error = admit(&store, "beta", "damaged", Send, "", now)
        .unwrap_err()
        .to_string();
    assert!(
        error.contains("chat_limits cannot be read")
            && error.contains(&saved)
            && error.contains("make an unreadable file readable"),
        "{error}"
    );
}

pub fn check() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("execution.sqlite");
    let start = 1_795_611_900_000;
    let reset = start + 28_300;
    let mut store = Connection::open(&path).unwrap();
    init(&store).unwrap();
    let db = store
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .unwrap();
    let empty = HeaderMap::new();
    let send_reset = 1_790_491_527_000;
    let blocked = 1_790_454_840_000;
    let check = admit(&db, "blocked", "init", Limit, "pro", blocked - 500)
        .unwrap()
        .unwrap();
    finish(&db, check, Some(200), &empty, None, blocked).unwrap();
    let answer = json!({"blocked_features":[{"name":"send","resets_after":"2026-09-27T06:45:27Z"}],
        "limits_progress":[]});
    checked(&db, check, &answer, blocked, blocked + 20).unwrap();
    let detail = admit(&db, "alpha", "lost", Detail, "pro", start)
        .unwrap()
        .unwrap();
    let mut headers = HeaderMap::new();
    headers.insert(RETRY_AFTER, "28".parse().unwrap());
    headers.insert("x-oai-history-detail-rate-limited", "1".parse().unwrap());
    headers.insert("x-oai-history-initial-retry-after", "28".parse().unwrap());
    finish(&db, detail, Some(429), &headers, None, start + 300).unwrap();
    let send = admit(&db, "alpha", "next", Send, "instant", start + 400)
        .unwrap()
        .unwrap();
    finish(&db, send, Some(200), &empty, None, start + 500).unwrap();
    finish(
        &db,
        send,
        None,
        &empty,
        Some("conversation_too_large"),
        start + 800,
    )
    .unwrap();
    db.commit().unwrap();
    drop(store);

    let mut store = Connection::open(&path).unwrap();
    init(&store).unwrap();
    let db = store
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .unwrap();
    let effective = send_reset + 30_000;
    let send_hold = admit(&db, "blocked", "next", Send, "instant", send_reset)
        .unwrap()
        .unwrap_err();
    assert_eq!(
        send_hold,
        Hold {
            until: effective,
            scope: "send".into(),
            reason: "usage_limit".into(),
            source: "reset".into(),
            pacing: false,
            reset: Some(send_reset)
        }
    );
    assert_eq!(
        report(&db, "blocked", "init").unwrap()["requests"],
        json!([{
            "class":"limit", "cause":"send refusal", "model":"pro",
            "startedAt":blocked - 500, "finishedAt":blocked + 20, "durationMs":520,
            "status":200, "code":"send_block", "retryAfter":null, "resetAt":send_reset,
            "until":effective, "scope":"send", "reason":"usage_limit", "source":"reset"
        }])
    );
    admit(&db, "alpha", "unaffected", Send, "instant", start + 30_400)
        .unwrap()
        .unwrap();
    let resumed = admit(&db, "blocked", "active", Resume, "pro", send_reset - 500)
        .unwrap()
        .unwrap();
    finish(&db, resumed, Some(200), &empty, None, send_reset - 350).unwrap();
    let stop = admit(&db, "blocked", "active", Stop, "pro", send_reset - 300)
        .unwrap()
        .unwrap();
    finish(&db, stop, Some(200), &empty, None, send_reset - 100).unwrap();
    assert_eq!(
        report(&db, "blocked", "active").unwrap()["counts"],
        json!({"send":0, "detail":0, "resume":1, "stop":1})
    );
    assert!(
        admit(&db, "blocked", "next", Send, "instant", effective - 1)
            .unwrap()
            .is_err()
    );
    assert_eq!(report(&db, "blocked", "next").unwrap()["count"], 0);
    let released = admit(&db, "blocked", "next", Send, "instant", effective)
        .unwrap()
        .unwrap();
    finish(&db, released, Some(200), &empty, None, effective + 300).unwrap();
    let blocked = admit(&db, "alpha", "other", Detail, "instant", reset - 1)
        .unwrap()
        .unwrap_err();
    assert_eq!(
        blocked,
        Hold {
            until: reset,
            pacing: false,
            reason: "history_rate_limited".into(),
            source: "retryAfter".into(),
            scope: "history".into(),
            reset: None
        }
    );
    let paced = admit(&db, "alpha", "other", Send, "pro", start + 60_399)
        .unwrap()
        .unwrap_err();
    assert!(paced.pacing);
    assert_eq!(paced.until, start + 60_400);
    assert_eq!(report(&db, "alpha", "other").unwrap()["count"], 0);
    let history = report(&db, "alpha", "lost").unwrap();
    assert_eq!(
        history["requests"],
        json!([{
            "class":"detail", "cause":"reconciliation", "model":"pro",
            "startedAt":start, "finishedAt":start + 300, "durationMs":300,
            "status":429, "code":null, "retryAfter":28, "resetAt":null,
            "until":reset, "scope":"history", "reason":"history_rate_limited", "source":"retryAfter"
        }])
    );
    let initial = report(&db, "alpha", "next").unwrap();
    assert_eq!(
        initial["counts"],
        json!({"send":1, "detail":0, "resume":0, "stop":0})
    );
    assert_eq!(initial["requests"][0]["status"], 200);
    assert_eq!(initial["requests"][0]["code"], "conversation_too_large");
    assert_eq!(initial["requests"][0]["durationMs"], 400);
    let other = admit(&db, "beta", "lost", Detail, "instant", start + 900)
        .unwrap()
        .unwrap();
    finish(&db, other, Some(200), &empty, None, start + 950).unwrap();
    let spacing = admit(&db, "beta", "other", Detail, "pro", start + 5_899)
        .unwrap()
        .unwrap_err();
    assert!(spacing.pacing);
    assert_eq!(spacing.until, start + 5_950);
    assert_eq!(
        report(&db, "beta", "lost").unwrap()["requests"][0]["status"],
        200
    );
    let retry = admit(&db, "alpha", "lost", Detail, "pro", reset)
        .unwrap()
        .unwrap();
    finish(&db, retry, Some(429), &empty, None, reset + 420).unwrap();
    let calculated = admit(&db, "alpha", "other", Detail, "instant", reset + 60_419)
        .unwrap()
        .unwrap_err();
    assert_eq!(calculated.until, reset + 60_420);
    assert_eq!(calculated.source, "calculated");
    let later = reset + 90_000;
    let next = admit(&db, "alpha", "lost", Detail, "pro", later)
        .unwrap()
        .unwrap();
    headers.clear();
    headers.insert(RETRY_AFTER, "7".parse().unwrap());
    finish(&db, next, Some(503), &headers, None, later + 500).unwrap();
    let pending = admit(&db, "alpha", "lost", Detail, "pro", later + 5_000)
        .unwrap()
        .unwrap_err();
    assert_eq!(pending.scope, "operation");
    assert_eq!(pending.until, later + 7_500);
    let peer = admit(&db, "alpha", "other", Detail, "pro", later + 5_500)
        .unwrap()
        .unwrap();
    finish(&db, peer, Some(200), &empty, None, later + 5_800).unwrap();
    assert_eq!(report(&db, "alpha", "lost").unwrap()["count"], 3);
    db.commit().unwrap();
}
