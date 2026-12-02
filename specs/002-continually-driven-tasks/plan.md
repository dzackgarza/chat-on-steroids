# Implementation Plan: Continually Driven Tasks

**Branch**: `main` | **Date**: 2026-11-25 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `specs/002-continually-driven-tasks/spec.md`

## Summary

A continually driven task is an explicitly configured local normal-message policy.
It supplies the next ordinary message after a verified healthy turn end until stopped
or genuinely completed. Failure of an accepted turn instead uses shared automatic
failure recovery (auto-continuation), including deep recovery if the conversation
cannot be salvaged. Interactive and one-shot work use that same recovery authority.
The delivery adapter may be shared with scheduled work, but a drive is an action
within an ongoing invocation, not a separate scheduled occurrence.
The [execution contract](../../docs/workstream-execution-contract.md) and constitution
2.0.0 govern this correction. Retain existing workstream, task, recorder and delivery
machinery; consolidate duplicate recovery decisions rather than delete recovery.
Historical measurements in [research.md](./research.md) are not acceptance of this model.

## Technical Context

**Language/Version**: TypeScript on Node 25 (the daemon in `src/main`); the MV3 extension only for its selector library.

**Primary Dependencies**: zod (schemas), the Chrome DevTools Protocol through `src/main/scheduled/cdp.ts`.

**Storage**: durable JSON state through `src/main/durable.ts`: `driven-tasks` (tasks) and an evidence file for each drive, as for runs of scheduled work.

**Testing**: live checks against chatgpt.com on the Instant setting (`scripts/live-driven-tasks.mjs`), the stage probe, and the audit of drives against ChatGPT's records. No simulated ChatGPT.

**Target Platform**: the owner's Linux host (the rack), headless daemon and the automation Chrome.

**Project Type**: daemon with local routes, connector tools and an extension.

**Performance Goals**: a continuation within one minute of a turn end (SC-001).

**Constraints**: one driver per conversation; at most one page for each drive; the shared read limit of ChatGPT; tool schema changes only with a connector refresh.

**Scale/Scope**: about ten driven tasks.

## Constitution Check

| Principle | Check |
| --- | --- |
| I. Instrument, not policy engine | Constitution 2.0.0 authorizes shared recovery for all active invocations. A configured local policy authorizes ordinary driving; neither tool counts nor answer text establish failure or substantive completion. |
| II. Evidence rank | Record exact accepted requests, provider results, and current action/claim identities. Reconcile uncertain acceptance or observations. Timers prompt investigation or an explicitly authorized operational budget; inactivity alone is not a failed turn. |
| III. Explicit states | The driver's states and the drive kinds are closed lists (data-model.md); the external states are those of the state catalogue; a new state is recorded as `unknown_state`. PASS. |
| IV. Live acceptance and short loops | Each story has a live check on Instant with a short brief and a short stall limit; each check ends in minutes. PASS. |
| V. Plain language | Each report line and refusal states the fact, what was done, and the next step (contracts). PASS. |
| VI. Shared resources | One page for one drive, closed at its end; reads through the one reader and its clock; sends before result reads. PASS. |
| VII. Durable evidence and timing | Each drive has an evidence file with stage times. PASS. |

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
src/main/driven/
├── driver.ts     # the loop: examine each task, decide the state, make the drive
├── stop.ts       # stop a running turn through a page, confirmed by the stream status
├── messages.ts   # the texts of the drives, the carry-over from the brief and the state files
├── report.ts     # report text of driven tasks
└── routes.ts     # /driven-tasks routes
src/main/scheduled/tasks.ts   # the task store gets the block `driven`
src/main/scheduled/runs.ts    # a run gets the block `drive`
src/main/scheduled/engine.ts  # makes drives, tells the driver when a run changes; no occurrences for driven tasks
src/main/workstreams.ts       # retains identity, claims, binding and shared recovery authority
src/main/bridge.ts            # local routes, browser evidence and authorized delivery adapter
src/main/mcp/tools.ts         # workstream claim actions start, continue, done
extension/chatgpt-dom.js      # stopTurn() for the driver
scripts/live-driven-tasks.mjs # live checks
scripts/driven-tasks.mjs      # just driven, just drives
```

**Structure Decision**: retain the existing driven module for local normal-message
policy and reporting. It supplies authorized normal requests and observations to
the shared execution/recovery authority; the scheduled module supplies occurrences
and delivery. Neither owns a rival recovery state machine.

Preserve the original invocation and workstream across every drive and replacement.
Correlate completion, stop, receipts and claim rotation by identity, not cross-record
timestamps. A healthy no-tool response is an ordinary continuation boundary only
for an enabled driver; it is not a failure. Explicit `done` releases the claim and
fences automatic actions without deleting the workstream. Owner stop differs from a
controller recovery stop or configured reset. Preserve the configured brief, power,
state inputs, continuation, limits, reset policy and pauses.

The local scheduling, driving and recovery API remains available to locally assigned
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
