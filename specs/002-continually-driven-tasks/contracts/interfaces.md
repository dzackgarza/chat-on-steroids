# Interfaces: Continually Driven Tasks

## 1. Connector: the `workstream` tool

The connector provides identity registration, claiming and completion/release
(in the Rust service: `start`, `continue`, `receipts`, `done`). `done` takes the current claim and optionally the
completion statement. It releases the claim, not the durable identity.
Driver configuration, activation, recovery, and rollover are not ordinary worker
MCP actions. No mandatory result footer or completion ceremony follows a healthy
response. Substantive evaluation belongs to the caller; the local driver is authorized
by its configuration. The [execution contract](../../../docs/workstream-execution-contract.md)
governs shared recovery, including interactive and one-shot work.

## 2. Local routes (local credential)

| Route | Body | Answer |
| --- | --- | --- |
| `GET /driven-tasks` | | Each driven task, its driver state, its newest drives |
| `GET /driven-tasks/report` | | The report as text |
| `POST /driven-tasks/set` | `{id?, title, brief, workstream, workspace?, model?, power?, stallMinutes?, stateFiles?, stateCommand?, resetMinutes?, continuation?, conversation?, enabled?}` | The task. With `conversation`, the task adopts that conversation. One request sets up and starts the task (SC-007). `stateCommand` is described in the [data model](../data-model.md). |
| `POST /driven-tasks/enable`, `/disable`, `/delete`, `/stop` | `{id}` | Explicit local policy and stop changes. Re-enable authorizes a new activation; stale completion cannot control it. The first drive of a finished task after re-enable is an `opening` message in the current conversation, because its claim was released. |

`/stop` requests the stop operation of the execution owner and answers its result: stopped,
already ended, unconfirmed or unavailable
([#11](https://github.com/dzackgarza/chat-on-steroids/issues/11), FR-07). An unconfirmed stop
does not permit the next drive.

Commands: `just driven` prints the report; `just drives <task id>` prints the drives of one
task.

Explicit local actions retain foreground admission in the app's existing request pacer.
Periodic examination reads are background work and may share an identical unstarted
internal GET. Check known boundary eligibility before requesting native status and
recheck current task/workstream identity before acting on a delayed answer. These rules
do not authorize closing an old accepted run based on its age.

## 3. Report

```text
<title>   driven   <power>   <driver state>   <task id>
  conversation: <id>   since <time>      earlier: <count>
  last progress: <time> (<source>)      stall limit: <minutes> min
  <time>  <drive kind> (<state>)  <run status>  <first reply, one line>
      <one sentence: why this drive was made>
  next: <the next automatic action>
```

The report shows each rescue, carry-over and reset of the last 24 hours, and the newest drives (the
count that the command gives, default 5). `earlier` counts all earlier conversations.

## 4. Message of each drive

| Drive | Text |
| --- | --- |
| `opening` | The claim instruction for the workstream, then the brief, then the output of the state command if the task has one |
| `continuation` | Configured next normal message after a healthy end. On adoption, send the configured brief verbatim. For subsequent healthy turns send the configured continuation verbatim (default: continue the assigned work). Driving authorization remains in the local controller. |
| `rescue` | Shared recovery of the failed accepted request: instruction to resume the interrupted work. A healthy no-tool response is not a rescue. |
| `carry_over` | The external bootstrap of FR-012: the claim instruction, the saved brief, then the state command and the paths of the state files for the worker to read, if the task has them. Preserve model/effort and workspace. |
| `reset` | The brief, unchanged, in the same conversation, sent when the interval of FR-011 has passed and no turn runs |
