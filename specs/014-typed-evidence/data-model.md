# Evidence at the Rust boundaries

[Issue 6](https://github.com/dzackgarza/chat-on-steroids/issues/6) · Service and direct conversations · 2026-12-13

## Identity

An operation UUID identifies one submission. The run ID identifies a worker invocation across turns. Neither grants permission. Validate the current claim in the [execution owner](../011-execution-control/contracts/control.md). Use the profile's control database and the authenticated account. A recovery attempt belongs to the execution, conversation and specific recovery context. The original operation and attempt identity must survive restart and duplicate reports.

## Values and decisions

| Value | Required information | Example of an invalid inference |
|---|---|---|
| Delivery observation | Operation, attempt, stage, source, dispatch evidence and observed outcome | A timeout proves refusal |
| Confirmed delivery failure | Matched attempt, recovery identity and authoritative failure evidence | Two reports of one attempt count twice |
| Restriction | Account and affected resource, typed reason, observation time and any supported deadline with its source | A model limit applies to every send |
| Usage evidence | Rate-only or usage signal, last counted time, strike count and effective hold in the owning profile | An unreadable row means a new account |
| Recorded action | Action identity, outcome and the permitted projection of the arguments and result | A rendered result is suitable for every destination |

Use the [send model](../003-browser-chat/machines/SendOperation.tla) and [one-shot model](../003-browser-chat/machines/OneShot.tla). A preparation failure can establish no dispatch with an unknown cause. An unknown cause alone says nothing about dispatch. Store distinct attempt identities with the receipt and enforce uniqueness transactionally. Keep confirmed failures separate from uncertain observations. Compare deadlines as integer milliseconds on the budget clock. Preserve the source of the effective deadline.

## Admission fields

The profile database selected by `Store` is the authority. Extend the existing `chat_requests` ledger, not a home-directory file. These are canonical storage identities (new fields are proposed in this plan, not claims about current implementation).

| Field | Constraint |
| --- | --- |
| `chat_requests.id`, `chat_requests.operation`, `chat_requests.account` | Integer primary key; operation UUID associated with the authenticated account; immutable attempt identity. |
| `chat_requests.class`, `chat_requests.model` | Closed request class and exact requested model; never a display label. |
| `chat_requests.started`, `chat_requests.finished`, `chat_requests.status`, `chat_requests.code` | Integer epoch milliseconds for times, optional valid HTTP status and typed provider code; missing differs from refusal. |
| `chat_requests.retry_after`, `chat_requests.reset_at`, `chat_requests.held_until` | Optional nonnegative checked durations in seconds and absolute milliseconds respectively; keep supplied and effective deadlines distinct. |
| `chat_requests.scope`, `chat_requests.reason`, `chat_requests.source` | Closed alternatives for actual resource, observation classification and source of deadline; retain exact model/operation identity. |
| `chat_send_holds.account`, `chat_send_holds.blocked_until`, `chat_send_holds.strikes`, `chat_send_holds.last_strike_at`, `chat_send_holds.deadline_source`, `chat_send_holds.last_check_at` (new account-budget state) | One row per authenticated account in the selected profile; checked integer timestamps and nonnegative count; deadline provenance; reserve check start transactionally, at most one in flight and minimum two-minute spacing. Missing row differs from unreadable or malformed row. |
| `chat_requests.observations` (new structured observation collection at the existing ledger owner) | Retain source observation identity, observed time, scoped fact, conflict and resolution without destructive overwrite. The decision cites the observations on which it depends. No raw private payload. |

## Receipt and recovery fields

| Field | Constraint |
| --- | --- |
| `chat_operations.operation`, `chat_operations.account`, `worker_turns.operation`, `worker_turns.run`, `worker_turns.owner`, `worker_turns.worker`, `worker_turns.parent`, `claims.reference` | Immutable operation UUID and invocation/run association, account and current authorized claim/execution, original parent identity; preserve existing primary key and uniqueness. |
| `Receipt.operation`, `Receipt.message`, `Receipt.chat`, `Receipt.parent`, `Receipt.state`, `Receipt.started_at`, `Receipt.updated_at`, `Receipt.accepted_at` | Operation and matched provider message/conversation/parent identifiers; closed outcome state; checked integer times; absence of acceptance is not a refusal. |
| `Receipt.evidence` (new typed structured field in the existing durable receipt) | Each observation has a stable ID, matching request attempt, source, observed time, dispatch evidence and outcome. Preserve conflicts and the decision/resolution citing both records. Temporary receipts retain only permitted operational facts. |
| `Receipt.recovery` (new typed field in the existing durable receipt) | Context identity from original invocation/run, execution, original failed operation and conversation; distinct counted attempt IDs and their authoritative matching evidence, current recovery decision. Check current claim at each change, preserve the history of completed contexts. Derive count from distinct qualifying attempts, not an independently mutable counter. |

## Disclosure fields

At the Core action owner, use the existing event owner in `service/src/recording.rs` and the existing `Event.tool`, `Event.status`, `Event.args`, `Event.result`, `Event.duration_ms` and action identity fields. The typed action selects a permitted projection before any overflow serialization. Distinguish the authorized action result from the permitted event arguments/result and from the five allowed shared diagnostic facts (FR-02); never use the rendered label as an authorization grant. The projection must apply identically to each applicable text, structured, asset, pending and committed representation.

## Parsing and effects

Parse the operation UUID, provider status, headers and structured reason at their existing Rust adapters. Use Serde enums for closed alternatives and checked numeric conversions for persisted times and counts. Preserve an unrecognized observation as unresolved at its actual scope. Reject corrupt saved state. The admission calculation takes typed evidence and time. It performs no network or storage operations.

The SQLite transaction owns the resulting decision and its evidence. The transport owns the actual request and response. Derive each permitted disclosure from the typed action before serialization. The recording publisher receives only its projection. Use the actual Rust receipt and event types in the service build. Exhaustive matches must cover every variant. No unchecked casts, adapter stubs or type exceptions are needed.
