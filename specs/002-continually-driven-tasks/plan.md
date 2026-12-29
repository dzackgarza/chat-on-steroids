# Implementation Plan: Continually Driven Tasks

**Branch**: `main` | **Date**: 2026-11-25 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `specs/002-continually-driven-tasks/spec.md`

## Outcomes and acceptance

The [task list](tasks.md) gives the work and inspection for each result. The [original checklist](https://github.com/dzackgarza/chat-on-steroids/blob/83734a36024f9a058dae47e9615a960948220f16/specs/002-continually-driven-tasks/tasks.md) retains the dated checks and original order. Keep the applicable live evidence with the task it proves.

The [execution contract](../../docs/workstream-execution-contract.md) applies to interactive, local one-shot and continual work. Earlier checks establish only the behaviour they observed. For T008 verify the refreshed connector and the release checks in [005 T004 and T005](../005-workstream-completion-release/tasks.md). The Rust driver uses the migrated callers of #11 T010. T017 and T018 retain the owner decisions in the specification.

T008 verifies the existing worker actions start, continue and done, plus the read-only receipts action of the Rust contract. For T014 compare the inherited context as well as the first message with FR-012. Use the live Instant cases in [quickstart.md](quickstart.md). The adopt case must finish within two minutes. Exercise the failing case before its repair and preserve the original observation with the correction.

## Summary

A continually driven task is an explicitly configured local normal-message policy.
It supplies the next ordinary message after a verified healthy turn end until stopped
or genuinely completed. Failure of an accepted turn instead uses shared automatic
failure recovery (auto-continuation), including deep recovery if the conversation
cannot be salvaged. Interactive and one-shot work use that same recovery authority.
The delivery adapter may be shared with scheduled work, but a drive is an action
within an ongoing invocation, not a separate scheduled occurrence.
The [execution contract](../../docs/workstream-execution-contract.md), with its
"Native service boundary", and constitution 3.0.0 govern this plan. The Rust service
owns claims, execution, delivery and recovery. The drives move to that owner with
[#11](https://github.com/dzackgarza/chat-on-steroids/issues/11) T010, and recovery in a
replacement conversation with #11 T011. Consolidate duplicate recovery decisions there
rather than delete recovery.
Historical measurements in [research.md](./research.md) are not acceptance of this model.

## Technical Context

**Language/Version**: Rust 2024 in `service/` for the driver policy, execution and recovery; Node for the commands and the live checks in `scripts/`. The TypeScript driver in `src/main/driven` is the behaviour to move, and #11 T006 retires it.

**Primary Dependencies**: the direct sender, receipts and recovery of `service/src/chat/send` and the claims of `service/src/store.rs`. No new dependency.

**Storage**: the service's durable store. A drive refers to the send receipt; it does not copy it.

**Testing**: `just test-chat-recovery` for the configured continuation case, and live checks against chatgpt.com on the Instant setting (`scripts/live-driven-tasks.mjs`). No simulated ChatGPT.

**Target Platform**: the platform that the spec names (Assumptions): the owner's Linux host, the rack.

**Project Type**: service with local routes, connector tools and commands.

**Performance Goals**: a continuation within one minute of a turn end (SC-001).

**Constraints**: one driver per conversation; no open conversation page; the shared request budget of ChatGPT; tool schema changes only with a connector refresh.

**Scale/Scope**: about ten driven tasks.

## Constitution Check

| Principle (3.0.0) | Check |
| --- | --- |
| I. Instrument, not policy engine | The owner configures the driver, and the brief and the continuation are opaque text. Recovery is shared by all active invocations. Neither tool counts nor answer text establish failure or completion. |
| II. Evidence rank | A turn end, an accepted send and a failure come from the answer stream, the receipt and ChatGPT's records. No page is read. Elapsed time prompts a check of a higher source. |
| III. Explicit states | The driver's states and the drive kinds are closed lists ([data-model.md](data-model.md)). |
| IV. Live acceptance and short loops | Each story has a live check on Instant with a short brief. |
| V. Theory of mind | The conversation receives the configured brief and continuation verbatim. The cause of a drive stays in the application's records. |
| VI. Shared resources | A drive holds an isolated browser process only until request preparation ends, and no conversation page. Requests use the shared budget of the service. |
| VII. Durable evidence and timing | Each drive has its receipt with stage times. |
| VIII. Existing owners | The service owns the claim, the receipt and the recovery. The driver adds only the policy that sends the next normal message. |

## Project Structure

### Documentation (this feature)

```text
specs/002-continually-driven-tasks/
├── spec.md
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/interfaces.md
├── checklists/requirements.md
└── tasks.md
```

### Source Code (repository root)

```text
service/src/                  # driver policy with the shared execution, delivery and recovery owner (#11 T010, T011)
service/tests/chat_recovery.rs # configured continuation and recovery cases
scripts/driven-tasks.mjs      # just driven, just drives
scripts/live-driven-tasks.mjs # live checks
src/main/driven/, src/main/scheduled/ # the present implementation; source of the behaviour to move
src/main/workstreams.ts, src/main/bridge.ts # duplicate lifecycle decisions that T019 removes
```

**Structure Decision**: the driver is a policy in the Rust service. It supplies authorized
normal requests to the execution owner that also serves ordinary, one-shot and scheduled
work. It has no recovery state machine of its own. The stop of a turn is the stop operation
of that owner (`POST /api/operation`, #11 FR-07), which confirms the end from ChatGPT's
records.

**Order**: T010 writes the live oracles and records their red results. T012 follows #5 T001 and
#11 T010; T006 follows T012; T008
follows #10 T004 and T005; T013, T014 and T019 follow #11 T011. T009, T013 and T014 hold the
final live runs. The behaviour of the checked tasks is kept by #11 T010, which moves it. Their
evidence remains valid for the present implementation only; T009 and T013 check the moved
behaviour, and T013 checks the report.

| Task | Its distinct result |
| --- | --- |
| #11 T010 | The scheduled and driven callers use the Rust execution owner |
| T012 | One recovery decision in the service for all three modes, with the rule of the stall limits |
| T006 | The decisions of the driver in the service: opening, continuation and reset |
| T019 | No competing recovery decision remains in the bridge, the TypeScript engines, the extension or the watchdog |

Preserve the original invocation and workstream across every drive and replacement.
Correlate completion, stop, receipts and claim rotation by identity, not cross-record
timestamps. A healthy no-tool response is an ordinary continuation boundary only
for an enabled driver; it is not a failure. Explicit `done` releases the claim and
fences automatic actions without deleting the workstream. Owner stop differs from a
controller recovery stop. A configured reset stops no turn (FR-011). Preserve the configured brief, power,
state inputs, continuation, limits, reset policy and pauses.

The local scheduling, driving and recovery interface remains available to locally assigned
orchestrators. Ordinary MCP workers do not configure their own lifecycle. Verify the
refreshed connector schema and all cross-mode live cases in the execution contract,
not merely the earlier no-progress tests.

Periodic examinations use background admission in the existing global request pacer.
Explicit local routes and accepted-run completion callbacks retain foreground admission.
Before reading stream status after a turn, verify the existing workstream, pause/release
state and boundary/conversation match; repeat those checks after a delayed read before
acting. A known ineligible boundary must not spend a request slot every examination tick.
This changes request admission, not the invocation's completion or recovery authority.

## Complexity Tracking

| Departure | Why needed | Simpler choice rejected because |
| --- | --- | --- |
| Shared recovery | Availability of interactive, one-shot and continually driven execution | A separate recovery loop for each normal-delivery policy loses invocation identity and duplicates sends |
