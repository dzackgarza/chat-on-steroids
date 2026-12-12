# Chat On Steroids Constitution

This document states the rules that every feature specification, plan and change in this
repository obeys. `AGENTS.md` is the architecture record. This document is the short list of
principles that the architecture and every new feature are checked against.

## Core Principles

### I. Instrument, not policy engine

The app gives connected models local capability and reports state. The owner sets
the limits. The user or an explicitly authorized local orchestrator directs the
work and judges its substance.

Assignments are opaque caller-supplied content. Issue selection, issue ordering,
dependencies, readiness, acceptance and issue mutations belong to itree and the
authorized caller, not the application. No feature may require an issue-shaped
identifier or inspect an issue tracker to execute, continue or recover an
assignment. Explicitly configured generic drivers remain supported.

- The app MUST NOT reduce the owner's legitimate local orchestration capabilities
  in order to simplify the ordinary worker's interface.
- The app MUST NOT judge the quality or completeness of a model's substantive
  work from a rule, tool count, textual marker, threshold, or timer.
- The app MUST report facts and MUST supply verbs that do what their names say.
- The app MUST recover interrupted execution in every observable active invocation:
  interactive ChatGPT work, locally submitted one-shots, scheduled one-shots, and
  continually driven work. Recovery is infrastructure, not authorization for
  additional normal requests. A healthy final answer is not a failure.
- The app MUST distinguish ordinary delivery policy from failure recovery. Only
  an explicitly configured local driver is authorized to issue the next normal
  turn automatically. A schedule authorizes its occurrences; it does not govern
  recovery of an already accepted occurrence.
- The app MAY interrupt a confirmed wedge or apply an explicitly configured
  operational budget, reconcile uncertain delivery, resume in the same chat,
  and replace an irrecoverable or exhausted conversation. It MUST preserve the
  active invocation and any workstream identity, honor owner stop/pause, and
  fence stale attempts. It MUST NOT manufacture a new invocation as recovery.
- The worker's genuine completion and release of its claim MUST end that
  invocation's automatic activity without destroying the durable workstream.

The owner's clarification of 2026-11-30 establishes these independent axes.
[The workstream execution contract](../../docs/workstream-execution-contract.md)
defines their identities, transitions, and cross-mode acceptance. The evidence
rules below govern recovery and ordinary delivery alike.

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

### V. Theory of mind in every communication

Model-facing communication MUST be authored from the recipient's perspective,
including prompts, tool descriptions and results, refusals, recovery messages,
handoffs and delegated assignments. The recipient is a model working on a task,
not a maintainer of this application unless that is its actual assignment.

- Determine what the recipient already knows from the conversation and what it
  needs to know to act. Do not assume knowledge of application internals or of
  another conversation. Supply missing task facts and actionable tool instructions,
  not implementation history or an explanation of the message's origin.
- An app-generated user message MUST read as a direct instruction from the
  requester to the model. Preserve caller-supplied prompts verbatim; supplement
  them only with task context or connector setup genuinely needed by the recipient.
  Message provenance, schedule state, run identifiers and delivery mechanics
  belong in application records, not in the task prompt, unless they are
  themselves relevant to the requested work.
- Continuation presupposes a task already given to the model. Continue that
  task without inventing a new objective, next work item, role or completion
  condition. A usable conversation already has its instructions; send the
  continuation itself. If context was lost, restore the original task and the
  relevant facts about its execution. The app's method of restoring context is
  not part of the task.
- A status, error or refusal read by a model or the owner MUST say what is
  true now, whether the requested
  action happened, and what the recipient can do next, when action is needed.
  A typed code MAY come first, but cannot replace that explanation. Internal
  terminology is appropriate only when it is necessary to the recipient's
  actual task or to use the exposed interface.
- Instructions to a model MUST NOT transfer responsibility for automatic
  continuation, scheduling, routing or recovery to that model merely because
  it receives a message through those mechanisms. Preserve the distinct,
  explicitly assigned work of agents that actually administer such systems.

Rationale: a message is an input to someone else's reasoning. Facts available
to its producer are not necessarily known to its recipient or relevant to the
recipient's decision. Communicating an irrelevant mechanism can change the
model's understanding of its task, even when the mechanism works correctly.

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

### VIII. Existing owners and native mechanisms

- The service MUST own workstream claims, approved roots, conversation association,
  rules-read coverage and command receipts. It MUST commit execution decisions at
  their transactional authority independently of recording storage.
- The service MUST define recording identities, evidence, content and order.
  The broker MUST retain accepted contributions until the integration service
  acknowledges the database commit. PostgreSQL MUST own committed recorder history,
  indexing and recovery on the designated storage.
- An integration MUST use the same reservation, claim, admission and delivery
  evidence as the service. It MUST NOT create a second claim system, widen roots
  implicitly or infer permission from a conversation identifier.
- The authenticated browser bridge MUST NOT expose general filesystem or terminal
  execution.
- Workstreams MUST keep their durable identities and recorder history.

Rationale: a second owner for the same fact disagrees with the first one, and the
disagreement is found only in production.

## Verification

Verification has two tiers of checks and one audit of real use.

| Tier | Limit | Contents | When |
| --- | --- | --- | --- |
| 1 | 2 minutes | Type check, privacy gate, local checks with an independent oracle, one live check of the changed behaviour | Each change |
| 2 | 15 minutes | The full live matrix of the feature and each fault that can be caused on demand | Each completed user story |

- [`specs/000-feedback-loop/spec.md`](../../specs/000-feedback-loop/spec.md) names the
  commands that carry each tier, their bounds and where run timings are recorded.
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

**Version**: 3.0.0 | **Ratified**: 2026-11-25 | **Last Amended**: 2026-12-12
