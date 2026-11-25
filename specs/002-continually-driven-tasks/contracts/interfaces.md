# Interfaces: Continually Driven Tasks

## 1. Connector: the `workstream` tool

Two new actions. Each needs the current claim of the workstream, as the other actions.

| Action | Arguments | Answer |
| --- | --- | --- |
| `drive` | `brief`, `continuation`, `power`, `stall_minutes`, `state_files`, `reset_minutes`, `enabled` | Sets up or changes the driven task of the claimed workstream and its conversation (this chat). Answers the task and the driver state. A conversation that a rack task sends to is refused with the id of that task and the step to remove it. |
| `done` | `statement` | The driver sends no more messages. Answers one sentence. |

## 2. Local routes (local credential)

| Route | Body | Answer |
| --- | --- | --- |
| `GET /driven-tasks` | | Each driven task, its driver state, its newest drives |
| `GET /driven-tasks/report` | | The report as text |
| `POST /driven-tasks/set` | `{id?, title, brief, workstream, workspace?, power?, stallMinutes?, stateFiles?, resetMinutes?, continuation?, conversation?, enabled?}` | The task. With `conversation`, the task adopts that conversation. |
| `POST /driven-tasks/enable`, `/disable`, `/delete` | `{id}` | `{changed}`. `enable` also clears `stopped`. |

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
| `continuation` | For a task that adopts a conversation, the first continuation says that the app drives the work from now on, then the brief. Otherwise the task's continuation, or: "Continue the work of your brief from the current state of the workspace. Use the connector for each step. When the whole brief is done, call `workstream` with action `done` and a statement of the result." |
| `rescue` | One sentence of what the driver saw (for example "The last turn ended with no connector call."), then the continuation |
| `carry_over` | "This conversation continues work whose earlier conversation reached ChatGPT's maximum length.", the claim instruction, the brief, then the text of each state file with its path |
| `reset` | "The driver stopped the work on its reset interval and starts it again from the brief.", then the brief |

## 5. Selector library

`CLF_DOM.stopControl()` answers `{present, enabled, visible, x, y}` for ChatGPT's Stop control;
the app clicks at `x, y`. It answers no verdict about the turn.
