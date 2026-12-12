use crate::budget::{Class::*, Hold, admit, finish, init, report};
use reqwest::header::{HeaderMap, RETRY_AFTER};
use rusqlite::{Connection, TransactionBehavior};
use serde_json::json;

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
    let block = admit(&db, "blocked", "init", Send, "pro", 1_790_454_839_500)
        .unwrap()
        .unwrap();
    let send_reset = 1_790_491_527_000;
    finish(
        &db,
        block,
        Some(200),
        &empty,
        None,
        Some(send_reset),
        1_790_454_840_000,
    )
    .unwrap();
    let detail = admit(&db, "alpha", "lost", Detail, "pro", start)
        .unwrap()
        .unwrap();
    let mut headers = HeaderMap::new();
    headers.insert(RETRY_AFTER, "28".parse().unwrap());
    headers.insert("x-oai-history-detail-rate-limited", "1".parse().unwrap());
    headers.insert("x-oai-history-initial-retry-after", "28".parse().unwrap());
    finish(&db, detail, Some(429), &headers, None, None, start + 300).unwrap();
    let send = admit(&db, "alpha", "next", Send, "instant", start + 400)
        .unwrap()
        .unwrap();
    finish(&db, send, Some(200), &empty, None, None, start + 500).unwrap();
    finish(
        &db,
        send,
        None,
        &empty,
        Some("conversation_too_large"),
        None,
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
    let send_hold = admit(&db, "blocked", "next", Send, "instant", send_reset - 1)
        .unwrap()
        .unwrap_err();
    assert_eq!(
        send_hold,
        Hold {
            until: send_reset,
            scope: "send".into(),
            reason: "usage_limit".into(),
            source: "reset".into(),
            pacing: false
        }
    );
    let resumed = admit(&db, "blocked", "active", Resume, "pro", send_reset - 500)
        .unwrap()
        .unwrap();
    finish(
        &db,
        resumed,
        Some(200),
        &empty,
        None,
        None,
        send_reset - 350,
    )
    .unwrap();
    let stop = admit(&db, "blocked", "active", Stop, "pro", send_reset - 300)
        .unwrap()
        .unwrap();
    finish(&db, stop, Some(200), &empty, None, None, send_reset - 100).unwrap();
    assert_eq!(
        report(&db, "blocked", "active").unwrap()["counts"],
        json!({"send":0, "detail":0, "resume":1, "stop":1})
    );
    let released = admit(&db, "blocked", "next", Send, "instant", send_reset)
        .unwrap()
        .unwrap();
    finish(
        &db,
        released,
        Some(200),
        &empty,
        None,
        None,
        send_reset + 300,
    )
    .unwrap();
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
            scope: "history".into()
        }
    );
    let paced = admit(&db, "alpha", "other", Send, "pro", start + 30_399)
        .unwrap()
        .unwrap_err();
    assert!(paced.pacing);
    assert_eq!(paced.until, start + 30_400);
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
    finish(&db, other, Some(200), &empty, None, None, start + 950).unwrap();
    let spacing = admit(&db, "beta", "other", Detail, "pro", start + 5_899)
        .unwrap()
        .unwrap_err();
    assert!(spacing.pacing);
    assert_eq!(spacing.until, start + 5_900);
    assert_eq!(
        report(&db, "beta", "lost").unwrap()["requests"][0]["status"],
        200
    );
    let retry = admit(&db, "alpha", "lost", Detail, "pro", reset)
        .unwrap()
        .unwrap();
    finish(&db, retry, Some(429), &empty, None, None, reset + 420).unwrap();
    let calculated = admit(&db, "alpha", "other", Detail, "instant", reset + 60_419)
        .unwrap()
        .unwrap_err();
    assert_eq!(calculated.until, reset + 60_420);
    assert_eq!(calculated.source, "calculated");
    let later = reset + 90_000;
    finish(&db, retry, None, &empty, None, Some(later), reset + 650).unwrap();
    let extended = admit(&db, "alpha", "other", Detail, "instant", later - 1)
        .unwrap()
        .unwrap_err();
    assert_eq!(extended.until, later);
    assert_eq!(extended.source, "reset");
    let next = admit(&db, "alpha", "lost", Detail, "pro", later)
        .unwrap()
        .unwrap();
    headers.clear();
    headers.insert(RETRY_AFTER, "7".parse().unwrap());
    finish(&db, next, Some(503), &headers, None, None, later + 500).unwrap();
    let pending = admit(&db, "alpha", "lost", Detail, "pro", later + 5_000)
        .unwrap()
        .unwrap_err();
    assert_eq!(pending.scope, "operation");
    assert_eq!(pending.until, later + 7_500);
    let peer = admit(&db, "alpha", "other", Detail, "pro", later + 5_000)
        .unwrap()
        .unwrap();
    finish(&db, peer, Some(200), &empty, None, None, later + 5_800).unwrap();
    assert_eq!(report(&db, "alpha", "lost").unwrap()["count"], 3);
    db.commit().unwrap();
}
