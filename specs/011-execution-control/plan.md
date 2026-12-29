# Control through the Rust service

Use [the approved behavior](spec.md) and the [owner API](contracts/control.md). Extend the existing Rust 2024 service on main. Keep the external workflow independent. The [identity model](data-model.md) records the control and attribution owners. The [design choices](research.md) explain why the two hosts need different execution references.

## Outcomes and acceptance

The [task list](tasks.md) gives the work and inspection for each result. The [original checklist](https://github.com/dzackgarza/chat-on-steroids/blob/83734a36024f9a058dae47e9615a960948220f16/specs/011-execution-control/tasks.md) retains the dated checks and original order. Keep the applicable live evidence with the task it proves.

Verify [decision evidence and release](spec.md#evidence-and-release) across pause, resume, release and restart in T001. T002 requires `just test-watchdog` in the selected commit checks and the actual Rack crontab invocation. T003 consumes the removal of global slots from #11 T006, retaining per-workstream capacity and provider accounting. Check retirement, re-registration and conflicting observations with the [live selectors and loads](quickstart.md#live-selectors-and-load). T003 retains the complete transfer cases, models and real platform checks. Keep selectors, timings, request counts and private evidence in the run.

## Delivery and verification

- Deliver independent control of real local executions with authenticated Axum routes in service/src/control.rs, the SQLite transactions in store.rs and live access checks in mcp.rs, config.rs and terminal.rs. The existing claim and process machinery owns recovery, cancellation and receipts. Exercise the direct Core tools with the existing service process fixture. Observe the filesystem and completed child independently. Use the [focused check](quickstart.md) during work. The workflow runs test-commit including _service-acceptance, then test-push.
- Exercise the external watchdog with the actual caller and explicit target set. Inspect the caller before changing selection. Keep its independent schedule checks. Preserve every authorized recovery operation when replacing the external consumer with Rust. Align the surviving operations with the [claim and execution models](../005-workstream-completion-release/machines/) and check modified models with TLC. Retire obsolete service roles and browser-specific recovery together with #11 once the control and conversation consumers have moved.
- Complete control of nested and direct conversation operations with their actual producers. Exercise [the transfer cases](https://github.com/dzackgarza/chat-on-steroids/issues/5#issuecomment-7650759554) across the real installations. Keep private identifiers and records local. Coordinate deployment with #10 and #7, then verify native Core on Linux, macOS and Windows and Desktop on Windows. Retain the owner’s deferral of automatic push CI.

## Constitution check

I–III and VIII require independent live authority, accurate outcomes and separate credentials. IV requires real calls and observable effects. V keeps assignments opaque. VI–VII require release of each resource and preserve evidence under the limits in the specification. A local process proves local behavior only. Use the existing tier limits and retain exact selectors, elapsed time and upstream request counts with the run.
