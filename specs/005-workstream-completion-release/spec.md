# Feature Specification: Workstream Completion and Claim Release

**Feature Branch**: `main`

**Created**: 2026-12-02

**Status**: Implemented on `main`. Independent checkpoint review and the specified refusal/routing
repairs are complete. The FR-007 reservation regression/repair (T011) and live refreshed-schema
acceptance (T005) are outstanding ([tasks.md](tasks.md)).

**Input**: Specify the existing `workstream` action `done` (checkpoint `7c9bf484`) as built. A
worker that has finished its whole assignment reports completion through the connector. The app
then releases that worker's claim and stops automatic activity for the assignment. The
workstream itself stays. This specification records the behaviour of that checkpoint; it does
not change it.

## Governing sources

- [Constitution](../../.specify/memory/constitution.md) 2.2.0, principle I: "The worker's genuine
  completion and release of its claim MUST end that invocation's automatic activity without
  destroying the durable workstream."
- [Workstream execution contract](../../docs/workstream-execution-contract.md) §2–§5: episode
  disposition, the decision matrix and the evidence protocol.
- [002 continually driven tasks](../002-continually-driven-tasks/spec.md) FR-008 (the model
  declares the work finished through the connector, with a statement) and the FR-010 row "Owner
  stop or done". This feature is the workstream-level connector completion that those
  requirements name.

## Terms

| Term | Meaning |
| --- | --- |
| Claim | The current `workstream_id` token that `start` or `continue` returned. Ordinary tools run under it. |
| Released claim | A claim after `done` succeeded. No tool runs under it, and the app sends nothing for it. |
| Completion record | `lastCompletion` on the workstream: the released claim, assignment revision, episode, time and statement. |

## User Scenarios & Testing

### User Story 1 - Finish the assignment and release the claim (Priority: P1)

A worker finishes its whole current assignment. As its final connector call it calls
`workstream` with `action="done"`, the workstream name, its current `workstream_id` and an
optional statement. Then it writes its substantive result. The app records the completion,
releases the claim and sends no continuation, recovery or reconciliation for that assignment.

**Why this priority**: Without a completion signal, an auto-advancing workstream continues or
reconciles after each normal turn end, and the owner must stop finished work by hand.

**Independent Test**: Claim a disposable auto-advancing workstream and give it a bounded
assignment. Let the model call `done` and end its turn. Observe that the row has disposition
`completed`, `claimReleased: true` and a `lastCompletion` with the released claim. Observe that
no message reaches the conversation after the turn end.

**Acceptance Scenarios**:

1. **Given** a current claim with no running ordinary tool call and no pending controller
   transition, **When** the worker calls `done`, **Then** the reply says that the assignment is
   complete and the claim is released, and the workstream, its conversation, workspace and
   recorder history remain.
2. **Given** a released claim, **When** the turn that called `done` ends, **Then** the app
   neither continues nor reconciles nor recovers that turn.
3. **Given** a released claim, **When** the same `done` call is repeated, **Then** the reply is
   the same success and nothing changes.

### User Story 2 - Refuse a release that is not safe (Priority: P1)

The app refuses `done` and keeps the claim when the caller is not the current claimant, when its
own tool calls still run, or when a controller transition is not settled.

**Why this priority**: A release from a stale claim, or a release in the middle of a send,
would end another chat's work or leave a sent message with no owner.

**Independent Test**: For each refusal, call `done` in that state and observe the named refusal,
an unchanged claim and an unchanged assignment.

**Acceptance Scenarios**:

1. **Given** a `workstream_id` that is not the current claim, **When** `done` is called,
   **Then** the reply says the claim is not current and no workstream was released.
2. **Given** an ordinary tool call still running under the workstream, **When** `done` is
   called, **Then** the reply says to finish those calls first.
3. **Given** a workstream whose phase is not `active`, `advancing` or `recovering` (for example
   paused, blocked, opening or archiving), or that has a controller action with a recorded
   command, **When** `done` is called, **Then** the reply says that the app must settle the
   transition first.

### User Story 3 - Claim the workstream again for new work (Priority: P2)

After completion, the owner or an authorized orchestrator gives the same workstream a new
assignment. A chat claims it with `continue`, or the controller reopens it. The app issues a new
claim at once and starts a new assignment. The old claim stays retired.

**Why this priority**: Completion ends an assignment, not the workstream. Later work must reuse
the same identity and history (execution contract §3, last row of the decision matrix).

**Independent Test**: After User Story 1, call `continue` on the same workstream. Observe a new
claim without a lease wait, a new episode, the old claim in the retired keys, and the completion
record kept.

**Acceptance Scenarios**:

1. **Given** a released claim on a completed bounded or unspecified assignment, **When**
   `continue` is called, **Then** a new claim is issued, the assignment starts again with an
   empty objective, and `lastCompletion` is kept.
2. **Given** a released claim on a completed standing assignment, **When** `continue` is called,
   **Then** the new assignment keeps the standing objective and its revision with a new episode.
3. **Given** a released claim on a completed assignment, **When** the controller reserves the
   workstream again, **Then** the reservation immediately gets a new claim and episode without
   waiting for the old lease, applies the bounded/unspecified or standing objective rule of FR-006,
   keeps `lastCompletion`, and adds the released claim to the retired keys.

### Edge Cases

- `done` with `path`, or without `workstream_id`: refused; nothing is released.
- `workstream_id` or `statement` on `start` or `continue`: refused.
- `done` with no statement: the completion keeps the statement already on the assignment, or
  none.
- A worker that reports partial progress or a blocker: the instruction says not to call `done`.
  The app does not check this; it cannot judge substance (constitution principle I).
- A swarm worker conversation whose workstream disposition is `completed`: the bridge stages the
  worker's finish report as for the legacy outcome line.

## Requirements

### Functional Requirements

- **FR-001**: The `workstream` tool MUST accept `action` `start`, `continue` or `done`. `done`
  takes the workstream name, the required current `workstream_id`, and an optional `statement`
  of at most 4000 characters, and takes no `path`. `start` and `continue` MUST refuse
  `workstream_id` and `statement`.
- **FR-002**: After the argument checks of FR-001, `done` MUST return exactly one of the named
  results `done`, `not_current`, `busy` or `transition_pending` (constitution principle III).
  Principle V requires every refusal to say what is true, that nothing was released, and the
  next action. Checkpoint `7c9bf484` did not meet this; T006 repaired it.
  - `not_current`: the workstream does not exist; or the `workstream_id` is not its current
    claim; or the claim is already released and its completion record names another claim (for
    example an orchestrator claim that a terminal turn released).
  - `busy`: an ordinary tool call still runs under the workstream.
  - `transition_pending`: the phase is not `active`, `advancing` or `recovering`, or a
    controller action with a recorded command is in flight.
  - The argument refusals of FR-001 come first and are not one of these four results.
  - `done` again for an already released claim whose completion record names that claim:
    success with no change.
- **FR-003**: A successful `done` MUST, in one durable write, set the assignment disposition to
  `completed` with the given statement (or the existing assignment statement, or none), record
  `lastCompletion` with claim, revision, episode, time and statement, set `claimReleased`, set the
  phase to `active`, and clear the observed turn, pending requests, controller action, command,
  attempts, next check and error.
- **FR-004**: A successful `done` MUST keep the workstream, its workspace, conversation, recorder
  session, role, auto-advance setting and history.
- **FR-005**: For a released claim the app MUST NOT observe a turn start or turn end, continue,
  reconcile, recover, recover from archive, terminalize an unbound claimant, record a command,
  return a current controller action, change auto-advance or retire the workstream. Since the
  merge of the scheduled line, which carried the same mechanism as `b803d838`,
  `recoverWorkstreamNow` and `replaceWorkstream` refuse a released claim; T007 also excludes
  released rows from the recovery candidate projection.
- **FR-006**: `continue` on a released claim MUST NOT wait for the claim lease. If the released
  assignment is `completed`, `continue` MUST start a new assignment: for a standing assignment it
  keeps the objective and revision, otherwise it starts with an empty objective. It MUST keep
  `lastCompletion` and retire the released claim.
- **FR-007**: A controller reservation of a released workstream MUST immediately issue a new
  claim without waiting for the old lease and MUST start a new episode under the same rules as
  FR-006: bounded and unspecified assignments start with an empty objective; standing assignments
  keep their objective and revision. It MUST keep `lastCompletion` and add the released claim to
  the retired keys (most recent 16 kept).
- **FR-008**: The model-facing outcome instruction MUST tell the worker to call `done` as its
  final connector call only when the entire current assignment is complete, then deliver the
  result, and not to call it for partial progress or a blocker. It MUST tell the worker to
  continue actionable work otherwise and to distinguish ready work, an authorized end of an
  episode and a concrete blocker in its answer.
- **FR-009**: The app MUST keep reading a final answer line `Workstream outcome: completed|ready|
  yielded|blocked` when a model writes one, as before this feature. The instruction no longer
  asks for it.

### Key Entities

- **Assignment**: existing; `done` sets disposition `completed`.
- **Completion record** (`lastCompletion`): `{claim, revision, episode, at, statement}` or null.
  Existing rows load with null. It survives `continue` and reservation.
- **Claim release** (`claimReleased`): existing flag; `done` is a new way to set it.

## Success Criteria

### Measurable Outcomes

- **SC-001**: After a live `done` and turn end on an auto-advancing workstream, zero controller
  messages reach the conversation.
- **SC-002**: Each refusal of FR-002 leaves the claim, assignment and completion record
  byte-identical.
- **SC-003**: A later `continue` gets a new claim in one call, with zero new workstreams or
  conversations.

## Open owner decisions and repaired gaps

These are facts about checkpoint `7c9bf484` as merged with the scheduled line. Items 1–3 need an
owner decision. Items 4–5 were gaps against FR-002 and FR-005 and are now repaired. T002 also
found and T008–T010 repaired empty-path acceptance, a shortened outcome instruction, and a
release race between admission and dispatch tracking.

1. **No structured report for ready, yielded or blocked.** The instruction asks for these in the
   answer prose. A turn end without `done` and without the legacy line is reconciled once on an
   auto-advancing workstream and is otherwise left `unresolved` (`decideWorkstreamBoundary`).
   `reportWorkstreamOutcome` still exists but no source path calls it.
2. **The legacy final line is still read but no longer requested** (FR-009). Keep it as an
   accepted report, or remove it.
3. **A released workstream cannot be retired** by `retireWorkstream` (FR-005). Decide whether
   completed work needs a retirement path.
4. **Refusal texts fell short of principle V** (`src/main/mcp/tools.ts`, `done` branch).
   `not_current` gave no next action. `busy` and the argument refusal did not say that nothing
   was released. T006 repaired the texts, and T004 checks them with unchanged durable rows.
5. **The recovery candidate list ignored the release.** `recoverWorkstreamNow` and
   `replaceWorkstream` refuse a released claim. Before T007, `/workstreams/routes` could probe
   the last claimant of a released, unbound row. T007 filters it and retains a real active
   control candidate in the bridge regression.

## Assumptions

The ChatGPT connector refreshes its tool schema before the new action is usable. The
constitution's development workflow requires this before the change is complete.
