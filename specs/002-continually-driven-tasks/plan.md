# Implementation Plan: Continually Driven Tasks

**Branch**: `main` | **Date**: 2026-11-25 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `specs/002-continually-driven-tasks/spec.md`

## Summary

A driven task is work that the owner sets up one time. A driver inside the app examines each
driven task every 30 seconds from ChatGPT's records and the connector log, and makes one of
these drives: a continuation after a turn end, a rescue (lost turn, turn with no progress,
stalled turn, wedged call, undelivered drive, idle after a turn end), or a carry-over to a new
conversation of the same workstream when ChatGPT refuses the conversation as too long. Every
send uses the send path of scheduled work (`trySend`), so each drive has acceptance, a first
reply and the refusals of the state catalogue. The workstream row stays the identity of the
work. The controller's page-based auto-continuation, revive, replacement and the external
watchdog are deleted after the four work-arounds and the two stopped workstreams move to driven
tasks. Decisions: [research.md](./research.md).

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
| I. Instrument, not policy engine | The driver stops and resends by timers. Amended in constitution 1.1.0 for continually driven tasks only, by the owner's instruction; the limits are the task's and are in the report; the driver judges no work. PASS with the amendment. |
| II. Evidence rank | Turn end, progress, acceptance and refusals come from the connector log, the network exchange and ChatGPT's records (research D2). Page text operates controls only. A stall is decided from the absence of progress in higher sources over the limit, and the driver reads the higher sources before it acts. PASS. |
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
src/main/workstreams.ts       # keeps identity, claims, binding; loses advance/revive/replace
src/main/bridge.ts            # mounts /driven-tasks; loses the workstream sweep's sends
src/main/mcp/tools.ts         # workstream tool actions drive and done
extension/chatgpt-dom.js      # stopTurn() for the driver
scripts/live-driven-tasks.mjs # live checks
scripts/driven-tasks.mjs      # just driven, just drives
```

**Structure Decision**: a new module beside `src/main/scheduled/`, which it imports; the
workstream module keeps the identity of the work.

## Complexity Tracking

| Departure | Why needed | Simpler choice rejected because |
| --- | --- | --- |
| The driver stops work by a timer (principle I) | The owner's definition of continual driving requires rescue by the app | No rescue leaves chats stopped for days (research 1.1) |
