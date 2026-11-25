# Chat On Steroids Constitution

This document states the rules that every feature specification, plan and change in this
repository obeys. `AGENTS.md` is the architecture record. This document is the short list of
principles that the architecture and every new feature are checked against.

## Core Principles

### I. Instrument, not policy engine

The app gives connected models local capability and reports state. The owner sets the limits.
A steward model makes judgments from evidence.

- The app MUST NOT reduce what a connected model can do.
- The app MUST NOT refuse, block, pause, stop or redirect work because a rule, a detector, a
  threshold or a timer fired.
- The app MUST report facts and MUST supply verbs that do what their names say.
- The app MAY correct its own mechanism. Example: it sends again a message that provably did
  not leave the browser. It MUST NOT judge the quality of the work that a model did.
- Exception, by the owner's instruction of 2026-11-25: a continually driven task is the
  owner's order to keep its work going. Its driver MAY stop a turn, send a message again, and
  move the work to a new conversation, when the evidence of the feature's state table shows
  that the chat does not work (specs/002-continually-driven-tasks, FR-010). Its limits are
  values of the task that the owner sets and the report shows. The driver MUST NOT judge the
  quality of the work, and MUST NOT act on a task that the owner did not set up for driving.

Rationale: a judgment written into the app cannot see if the work is correct. `AGENTS.md` §1,
"Who sets the limits", has the full test.

### II. Evidence has a rank of authority

Each state transition MUST name the evidence that caused it. The sources of evidence have
this rank, most authoritative first:

1. Records that the app owns: the connector call log and the durable ledgers.
2. The network exchange between the ChatGPT page and the ChatGPT server, read at the request
   and the response: the HTTP status, the identifiers and the typed error codes.
3. Records that the ChatGPT server keeps, read through its interface: the conversation list,
   the conversation body, the stream status and the limits.
4. The route (URL) of the page.
5. Page structure and page text.
6. Elapsed time.

- A lower source MUST NOT override a higher source.
- Page structure and page text MAY be used to operate a control: find the composer, type,
  click. They MUST NOT decide whether a message was sent, which conversation it made, whether
  a turn runs or has ended, or why a send failed.
- Elapsed time MUST NOT decide a state. A deadline can end a wait. The result of an expired
  wait is "not known", and the app MUST then ask a higher source.
- When two sources disagree, the app MUST record the disagreement as a finding.

Rationale: page structure changes without notice and does not show the full message. The
server and the connector log are the records of what occurred.

### III. Explicit states

- The known results of an operation MUST be a closed list of named states.
- Code MUST handle each state in the list and MUST assert its invariants.
- An error MUST NOT select ordinary behaviour. A failure MUST NOT open a safety gate. A
  failed read MUST NOT become a default value.
- A result that is not in the list MUST stop the operation with a message that names what
  was seen.
- A state of an external service MUST NOT get handling before it is seen live. Each handled
  external state MUST have a dated live observation in the state catalogue of its feature.

Rationale: a guess about a state that nobody saw is a defect that waits. A state without a
name is hidden by the nearest timeout.

### IV. Live acceptance and short loops

ChatGPT, Chrome and Cloudflare are external authorities that change.

- Acceptance evidence for behaviour that depends on them MUST come from the live service.
- A mock, a fake page, a page in a virtual machine, and a test that plays the part of the
  extension or of ChatGPT are not acceptance evidence.
- A local test is valid where its oracle is independent: a real file, a real process, the
  real crontab, a published standard.
- The smallest live check of a feature MUST complete in less than two minutes. A feature
  MUST supply what that check needs: a fast model, an immediate run, a short prompt.
- A defect is closed only when the live check that showed it shows that it is gone.

Rationale: a simulation of an invented contract proves that the simulation agrees with
itself. A check that takes an hour is run too rarely to find a basic error.

### V. Plain language for each report and refusal

- Each status, error and refusal that a model or the owner reads MUST say what is true now,
  whether an action was done, and the next action.
- Internal words MUST NOT be in that text. A typed code MAY come first. It MUST NOT be the
  full message.

Rationale: the reader has no knowledge of this app.

### VI. Shared resources have limits

Browser tabs, the browser command lease, the ChatGPT history-read budget, the ChatGPT send
quota, disk space and memory are shared and finite.

- Each feature MUST state how much of each resource it holds and when it releases it.
- The number of open ChatGPT tabs MUST equal a count that the app calculates from its state.
- A resource that is held after the work that used it has ended is a defect.

Rationale: a leak of tabs or of history reads stops work that has no relation to the leak.

### VII. Durable evidence and timing

- Each unit of scheduled or controlled work MUST keep a durable record of each transition:
  the time, the source of the evidence and the raw facts.
- The time that each stage took MUST be recorded from the first version and MUST be kept.
- Before a timing problem is optimised, a triage table MUST exist: the operation, the cost
  for each call, the multipliers, the total cost and the remedy.

Rationale: a failure that leaves no record cannot be diagnosed the next day.

## Verification

Verification has two tiers of checks and one audit of real use.

| Tier | Limit | Contents | When |
| --- | --- | --- | --- |
| 1 | 2 minutes | Type check, privacy gate, local checks with an independent oracle, one live check of the changed behaviour | Each change |
| 2 | 15 minutes | The full live matrix of the feature and each fault that can be caused on demand | Each completed user story |

- No check waits for a schedule longer than one minute, and no check runs for hours.
- Evidence about long periods comes from an audit of the records that real use already made.
  The audit adds no load to the external service and can run at any time.
- A check that makes load on the external service states how many requests it makes.
- A test asserts behaviour that a user can see through the path that a user takes.
- A feature specification names the platforms that it supports. Verification runs on those
  platforms. More platforms are added only when the owner asks for them.
- `CONTRIBUTING.md` keeps the lessons from mistakes. Each lesson has a stable identifier, a
  bad example and its good replacement.

## Development Workflow

- A feature starts with a specification that has real user stories. The plan, the tasks and
  the acceptance checks come from those stories.
- A defect starts with a reproduction on the authority that owns the behaviour. The failing
  check is committed before the correction.
- Work goes to `main` in forward commits. History is not rewritten.
- The privacy gate runs before each commit. Real identifiers, real chat text and local paths
  do not go into the repository.
- A change to a tool schema is complete only after ChatGPT has refreshed its copy.

## Governance

- A message from the owner is the source of intent. When a document disagrees with it, the
  document is corrected.
- This constitution has priority over a plan, a task list and a comment in code. `AGENTS.md`
  stays the record of how the system works and of what must hold in each subsystem.
- An amendment is a commit that changes this file and its version. The version uses semantic
  versioning: MAJOR for a removed or redefined principle, MINOR for a new principle or
  section, PATCH for a clarification.
- Each plan has a constitution check. A plan that breaks a principle states the reason and
  the simpler alternative that was rejected.

**Version**: 1.1.0 | **Ratified**: 2026-11-25 | **Last Amended**: 2026-11-25
