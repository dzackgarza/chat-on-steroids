# Evidence at the Rust boundaries

[Issue 6](https://github.com/dzackgarza/chat-on-steroids/issues/6) · Service and direct conversations · 2026-12-13

## Identity

An operation UUID identifies one submission. The run ID identifies a worker invocation across turns. Neither grants permission. Validate the current claim in the [execution owner](../011-execution-control/contracts/control.md). Use the profile's control database and the authenticated account. A recovery attempt belongs to the execution, conversation and specific recovery context. A successor claim of the same execution keeps that context. The original operation and attempt identity must survive restart and duplicate reports.

## Values and decisions

| Value | Required information | Example of an invalid inference |
|---|---|---|
| Delivery observation | Operation, attempt, stage, source, dispatch evidence and observed outcome | A timeout proves refusal |
| Confirmed delivery failure | Matched attempt, recovery identity, the refusal of the send by ChatGPT and the answer of the limit check with no send block | Two reports of one attempt count twice. A preparation failure or an account limit counts |
| Restriction | Account and affected resource, typed reason, observation time and any supported deadline with its source | A model limit applies to every send |
| Usage evidence | Class from the [evidence table](spec.md#evidence-of-a-send-limit), supplied reset, last counted time, strike count and effective hold in the owning profile | An unreadable row means a new account |
| Recorded action | Action identity, outcome and the permitted projection of the arguments and result | A rendered result is suitable for every destination |

Use the [send model](../003-browser-chat/machines/SendOperation.tla) and [one-shot model](../003-browser-chat/machines/OneShot.tla). A failure before dispatch has a stage and a cause of FR-05. A preparation failure can establish no dispatch with an unknown cause. An unknown cause alone says nothing about dispatch. Store distinct attempt identities with the receipt and enforce uniqueness transactionally. Keep confirmed failures separate from uncertain observations. Compare deadlines as integer milliseconds on the budget clock. Preserve the source of the effective deadline and the supplied reset.

## Parsing and effects

Parse the operation UUID, provider status, headers and structured reason at their existing Rust adapters. Use Serde enums for closed alternatives and checked numeric conversions for persisted times and counts. Preserve an unrecognized observation as unresolved at its actual scope. Reject corrupt saved state with an error that names the record and the repair action. The admission calculation takes typed evidence and time. It performs no network or storage operations. The limit check is a separate request with its own class in the request budget.

The SQLite transaction owns the resulting decision and its evidence. The transport owns the actual request and response. Derive each permitted disclosure from the typed action before serialization. The recording publisher receives only its projection. Use the actual Rust receipt and event types in the service build. Exhaustive matches must cover every variant. No unchecked casts, adapter stubs or type exceptions are needed.
