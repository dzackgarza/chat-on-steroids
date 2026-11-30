# Interfaces: Continually Driven Tasks

## 1. Connector: the `workstream` tool

The connector provides identity registration, claiming and completion/release
(`start`, `continue`, `done`). `done` takes the current claim and optionally the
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
| `POST /driven-tasks/set` | `{id?, title, brief, workstream, workspace?, power?, stallMinutes?, stateFiles?, resetMinutes?, continuation?, conversation?, enabled?}` | The task. With `conversation`, the task adopts that conversation. |
| `POST /driven-tasks/enable`, `/disable`, `/delete`, `/stop` | `{id}` | Explicit local policy and stop changes. Re-enable authorizes a new activation; stale completion cannot control it. |

Commands: `just driven` prints the report; `just drives <task id>` prints the drives of one
task.

## 3. Report

```text
<title>   driven   <power>   <driver state>   <task id>
  conversation: <id>   since <time>      earlier: <count>
  last progress: <time> (<source>)      stall limit: <minutes> min
  <time>  <drive kind> (<state>)  <run status>  <first reply, one line>
      <one sentence: why the driver made this drive>
  next: <the next automatic action>
```

## 4. Messages that the driver sends

| Drive | Text |
| --- | --- |
| `opening` | The claim instruction for the workstream, then the brief |
| `continuation` | Configured next normal message after a healthy end. Explicit adoption supplies the brief and driving authorization. Default: continue the assigned work; call `done` only on genuine completion. No mandatory tool call or footer. |
| `rescue` | Shared recovery of the failed accepted request: verified interruption and instruction to resume the original work. A healthy no-tool response is not a rescue. |
| `carry_over` | Shared deep recovery of the same invocation: actual irrecoverability/exhaustion cause, claim instruction, original request, relevant execution history and configured state inputs. Preserve model/effort and workspace. |
| `reset` | "The driver stopped the work on its reset interval and starts it again from the brief.", then the brief |

## 5. Selector library

`CLF_DOM.stopControl()` answers `{present, enabled, visible, x, y}` for ChatGPT's Stop control;
the app clicks at `x, y`. It answers no verdict about the turn.
