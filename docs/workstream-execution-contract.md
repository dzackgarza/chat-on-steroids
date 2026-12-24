# Workstream execution contract

**Owner clarification, 2026-11-30.** This is the normative execution model. It
supersedes conflicting descriptions of workstreams, scheduled runs, continually
driven tasks, and auto-continuation in the older specifications and architecture
record. It is not a statement that the present implementation satisfies it.

## Native service boundary

For the Rust service this section takes precedence over earlier host and
delivery requirements below and in Features 003 and 005. The caller owns
coordination and supplies the assignment and any continuation verbatim.
The service preserves independent one-shots, exact execution evidence and
claim fencing. [Direct conversation execution](https://github.com/dzackgarza/chat-on-steroids/issues/11)
replaces tab delivery. Requirements for a persistent browser, internal
swarm or broker relationships, approval workflows and generated semantic
handoffs no longer apply. Retain the claim and completion contract of
Feature 005 and the independent chat operations of Feature 003.

[Work unit #8](https://github.com/dzackgarza/chat-on-steroids/issues/8)
requires one Rust service per configured profile. The operator can start it
without a display. A second start for the same profile must fail without
changing the running instance, its credentials or its published address.
Restore the local claims, correlations and command receipts before admission.
Startup, registration, command execution and retrieval of committed results
must work with the recording store unavailable and without traversing
history. Exercise this with inaccessible history. Preserve evidence of
recording delays separately. #12 owns transactional persistence and #10
owns the installed outage and startup checks.

The operator discovers the local service with `GET /hello`. The owner bearer
authorizes `GET /workstreams`, including the execution reference, workspace
and claim status. Keep claim secrets out of this response. A new client
reads current state from this service. Two clients see the same execution.
Preserve unrelated settings when a client changes one permission. The
service checks current permissions even when the worker cached a tool list.
Missing authority, a stale claim or a workspace outside the approved roots
must leave the command unstarted.

Exercise the surviving administrative operations of
[the console](https://github.com/dzackgarza/chat-on-steroids/blob/246c93bd22b509ce0d4950062f9cd5a9e67a78d1/src/main/ipc.ts#L269-L551)
through authenticated requests to the running service. Read state, add,
rename and remove a disposable root, save a permission patch, set and
clear a disposable tunnel credential, inspect diagnostics and read logs.
Verify that only credential presence is returned. Verify changes from a
second client through events and a fresh state read after reconnect.
Exercise a denied owner request with the public credential. Keep the
recorder's list, page and delete operations (#12) distinct from account
history, search and management through the [chat API](../specs/003-browser-chat/contracts/http.md)
(#11). #23 owns the graphical clients and #7 the installed system.

The public Core URL authorizes MCP access separately. Claim a configured
workspace with `workstream` action `start` and read the applicable instructions.
Call `exec_command` with the claim and a command such as `echo run >> marker && sleep 2 && pwd`
with `yield_time_ms` set to 250. Use a disposable workspace for acceptance.
Close the client while the command runs. With the original claim, call
`write_stdin` with the returned session ID and empty input from a new
connection. Verify the directory and exit code against the real process.
Verify the same service, listeners and tunnel remain available, the command
ran once and another claim cannot collect its result. Repeat a command
under the same claim. Verify revocation and restart with a command whose
execution would leave an observable file.

Separately break the MCP connection after the marker appears but before
the command response arrives. Reconcile the original command from its
receipt under the same execution. Verify the output, exit code and one
line in the marker file without resubmitting. Only an explicit authorized
cancellation requests cancellation. Check missing and invalid endpoint
credentials, stale claims, an unapproved working directory and disabled
commands before and after restart. Confirm each refusal leaves its own
marker absent. A second claim must receive no output from the first.

Closing a client leaves the connector and service running. Explicit
connector disconnect must close public admission. Use the still available
owner interface to reconnect and verify a new authorized call on the same
service process. At service
shutdown, stop admission, drain accepted requests, reap service-owned
children and finish recording and durable writes within the existing
[shutdown budgets](https://github.com/dzackgarza/chat-on-steroids/blob/246c93bd22b509ce0d4950062f9cd5a9e67a78d1/src/main/index.ts#L368-L419).
Report interrupted work accurately. Restart must preserve configured
permissions and committed results.
Exercise shutdown with a request in flight and a live child. Verify that
new work cannot enter, the drain finishes within the shutdown budgets,
the observed child and its descendants exit and a previously committed
result is still readable under its owner after restart.

The distinction between detaching and stopping follows
[Docker attach](https://docs.docker.com/reference/cli/docker/container/attach/#attach-to-and-detach-from-a-running-container).
Keeping execution in the service lets a worker return with its existing
session ID. A library shared between a GUI and a daemon would still leave
two owners. The [Rust MCP SDK](https://github.com/modelcontextprotocol/rust-sdk#stateless-streamable-http)
serves requests independently of that session. [Tokio task tracking](https://docs.rs/tokio-util/latest/tokio_util/task/struct.TaskTracker.html#method.close)
supports draining work, while admission remains the service's responsibility.

## 1. Two independent usage modes

The application serves two simultaneous uses:

- **Local orchestration.** A local agent or program (on rack, laptop, or another
  supported host) directs ChatGPT conversations through the application's local
  control plane. It can send a one-shot request, schedule one-shot occurrences,
  or configure continually driven work. It can observe outcomes and deliberately
  commission, pause, resume, or replace work. These are real app capabilities.
  They are not a worker's MCP setup or recovery workflow.
- **Interactive ChatGPT work.** The user starts work on ChatGPT.com directly.
  A model that needs local capabilities claims a workstream and executes its
  assignment. The application observes the execution and recovers failures. The
  user directs normal subsequent turns; a healthy answer does not install or
  imply a driver.

The two modes may coexist in the same application and browser. They differ in
the authority that supplies ordinary new requests, not in eligibility for
failure recovery. A conversation can be explicitly adopted by a local driver;
ordinary user interaction or workstream registration does not adopt it.
No two independent ordinary-message authorities may drive the same active
execution. Adoption and transfer require explicit authorization and fencing.

[Constitution §V (theory of mind)](../.specify/memory/constitution.md) governs
all these message paths. Continuation means resuming the task already given;
it does not require the application to understand or choose the next work item.
The conversation receives the configured continuation, or the brief on
explicit adoption, verbatim. A replacement receives the original task and
relevant execution facts. Delivery and recovery provenance stay in the
application's records.

The distinction between a local orchestrator and a ChatGPT worker is functional:
it is not an assertion that a model with general shell access is technically
incapable of reaching a local administrative endpoint. An agent explicitly
assigned local orchestration may use that endpoint. A worker is not assigned
orchestration merely because it has a connector, a claim, or an unfinished task.
The local control plane must retain its orchestration, scheduling, and driving
capabilities. Do not remove a legitimate local capability in an attempt to
simplify the worker-facing MCP interface.

### One-shot agents

With multi-agent mode enabled, any admitted agent can give a brief to a fresh
Personalized Temporary Chat through `agents`. An ordinary caller's single-worker
`spawn` opens a one-shot. A designated orchestrator can select the same operation
explicitly. The caller receives a run ID and keeps its own assignment. The child
receives its own workstream in the caller's workspace. It can read the materials
for the brief and complete the work independently.

The caller can use `agents status` with the run ID while the child works and
after it finishes. The completed result includes the child's full final answer.
The app checks ownership before returning the answer or a delivery failure.
Each new invocation opens a fresh Temporary Chat. This lets the caller collect
a long review after the initial connector call returns. Personalized Temporary
Chat supports the plugins the reviewer needs.

Each independent one-shot owns a temporary invocation and a separate child
workstream. It does not acquire an application-wide worker slot. Authorize
and reserve its exact invocation regardless of the number or state of other
independent chats, including unresolved or retained results. The service
must not impose the legacy broker's `multiAgent.maxWorkers`, a fixed global
concurrent-chat count or an equivalent semaphore or waiting queue. External
callers may choose their own concurrency. The service applies the shared
account/request-class budget and actual upstream restrictions to requests,
not a count of active conversations; report genuine resource or provider
failures with their evidence. Preserve the caller's authority and the
independent child claim, not a second claim on the parent's workstream.

Its child holds a recurring-run workstream until completion
or terminal failure and the end of its in-flight connector calls. Native-tab
delivery holds its own tab until delivery and reply observation end. Direct
delivery holds an isolated Chromium process and temporary profile only until
request preparation ends; its in-memory replica and stream are released at
the end of delivery. The caller's existing claim and broker relationship
are not consumed. The live check counts the completed invocation's tasks,
active child claims, and its browser resources after the result is returned;
each count must be zero. The answer and terminal run record remain readable
by the caller.

[Subagents](https://developers.openai.com/codex/subagents/) ·
[Temporary Chat](https://help.openai.com/en/articles/8914046-temporary-chat-faq)

Acceptance uses an ordinary caller and an explicitly designated orchestrator.
For each, verify the actual temporary send, a workspace read by the child, and
the complete answer received by that caller. An independent caller cannot
retrieve the answer with the same run ID. A broker worker can request its own
one-shot while retaining its existing reporting relationship. Demonstrate
admission of distinct authorized invocations beyond the retired broker limit,
including a retained unresolved invocation and independent callers, without
a global capacity refusal. Use isolated local admission evidence and the
existing live caller checks; do not deliberately exhaust the provider's quota.
Verify actual request pacing and scoped holds separately, and retain the
same-workstream capacity and ownership checks.

The workstream and invocation are execution identities, not issue identities.
No issue inventory, dependency graph, readiness or acceptance evaluation is
part of either object. A local caller may use itree independently. The app
must not infer or choose substantive work from the task text or workstream name.

## 2. Identity, invocation, and delivery

Separate the following objects and their lifetimes.

| Object | Meaning |
| --- | --- |
| Workstream | Durable named identity of a body of work, with workspace, execution history, and owner-declared simultaneous-worker capacity (default one). It can be idle and later used again. |
| Claim | Revocable, exclusive authority for one execution lineage of that workstream, with its own generation/token. Different lineages may have simultaneous claims within the declared capacity. |
| Invocation (execution episode) | A particular authorized request to do work. It retains the objective, initiating authority, and execution identity across attempts. |
| Conversation | Replaceable execution environment; neither the workstream nor the invocation. |
| Delivery attempt | An exact action to submit or recover a particular request, with durable acceptance and terminal evidence. |
| Schedule | An authorization for future one-shot invocations; not an execution owner or a recovery mechanism. |
| Continually driven task | A locally configured policy for issuing the next normal request during an ongoing invocation. It is not a second recovery system. |

A one-shot is one logical invocation, not a promise that the provider will
successfully execute it in exactly one network request, one conversation, or one
model turn. The initial prompt is issued once. An accepted turn that fails may
need another recovery prompt or a replacement conversation. These belong to the
original invocation and its run record; they are not new scheduled occurrences.

A continually driven invocation intentionally requests subsequent normal turns
using its configured prompt until the owner stops it or the worker completes its
assignment. The same failure-recovery rules also apply to it. An interactive
invocation comes from the user's accepted message; its normal answer returns
control to the user.

An invocation may exist before the first MCP call. Where the app has exact
conversation and user-request evidence, failure recovery must work even if a
failure occurred before a model could claim a workstream. Association with a
claim, when one exists, must be exact and durable. Lack of observed association
is a routing problem for the application to resolve, not grounds for inventing a
different worker. Neither unobserved chats nor unrelated private conversations
may be guessed to be the target of recovery.

Keep normal-delivery policy, recovery permission and state, transport
observations, and substantive outcome independent. The identity of a scheduler
or a task kind cannot be used to exclude execution from recovery. There is no
exception based on a workstream's name or a model's role.

## 3. Normal requests versus failure recovery

**Auto-continuation means recovery of interrupted execution.** It does not mean
unconditionally prompting a model after a healthy final answer. Deep recovery
is replacing an irrecoverable conversation while preserving the invocation.
Neither is a scheduling policy.

| Evidence / event | Interactive or local one-shot | Continually driven |
| --- | --- | --- |
| Healthy turn generating | Observe; do not send | Observe; do not send |
| Healthy normal answer, with or without connector calls | Record result and return control to user / local caller | Send the configured next normal message if the driver remains enabled and the invocation has not been completed or stopped |
| Normal answer admits incomplete work | Not a transport failure; user / local caller can assess and issue further instructions | Normal driving, not a recovery attempt |
| Confirmed failure during an active invocation | Recover that invocation | Recover that invocation |
| Persistent failure of same-chat recovery or known context exhaustion | Deep recovery of that invocation | Deep recovery of that invocation |
| Explicit worker done | Release the claim and end this invocation's automatic activity | Same; normal driver must cease |
| Owner stop or pause | Suppress recovery while stopped/paused | Suppress both normal driving and recovery while stopped/paused |
| Controller stop during recovery | Continue the existing recovery operation; not an owner stop | Same |
| Unknown delivery/terminal state | Reconcile exact evidence before acting | Same |
| Future explicitly authorized activation | Start the requested work on the appropriate existing or new identity | Start a new invocation only when authorized |

The app does not infer that an objective was fulfilled from a healthy answer.
A normal end means the transport returned a response. It can contain a complete
solution, an incomplete attempt, a legitimate request for information, or a
blocker. The user or local orchestrator judges the substance. A normal final
answer in interactive mode requires neither another prompt nor a special tool
call to prevent rescue. Nor may the controller describe an incomplete answer
as an accepted solution. A continual driver is a specific authorization to
send its next prompt, not evidence that a failed execution needs recovery.

A scheduler's next due occurrence must not displace or duplicate the still
active/recovering invocation on the same workstream. Apply the owner's overlap
policy to new occurrences (e.g. skip or wait); independent new-chat invocations
may coexist where authorized. The start window of a scheduled occurrence does
not impose an unrequested deadline on recovery of a prompt already accepted.

## 4. Recovery protocol shared by both modes

Recovery belongs to the app. The worker does not need to register a schedule,
configure a driver, spawn a successor, publish a claim in prose, or switch its
workstream to regain service.

1. Detect that an authorized invocation is actually active, using its exact
   user request / command, conversation, and turn identity. An idle workstream
   may retain a valid claim; lease age, no recent tool calls, or an absent page
   observer is not an active failed turn.
2. Diagnose the failure from the app's durable tool/delivery records and
   ChatGPT's network/record evidence. Repair the browser observer or route
   when that is the fault. Distinguish lost delivery acknowledgement from an
   accepted request that failed during execution. A timeout triggers inquiry;
   a persistent verified wedge or an explicitly configured operational budget
   can authorize an interruption. Do not equate long thinking, a long but
   authorized tool call, or a normal end with failure. Account-level usage
   limits or browser outages require recovery of that dependency, not futile
   new conversations.
3. Attempt the least disruptive valid recovery. Reconcile uncertain delivery
   against the exact message identifier before retrying submission. If the
   accepted request was interrupted, resume/retry its execution in the same
   conversation when possible. Stop a running turn only for a justified
   recovery or explicit authorized reset/stop, and retain the stop's cause.
4. Use deep recovery when the conversation is known to be exhausted or the
   diagnosis establishes that same-chat recovery cannot salvage the execution.
   Send the fresh conversation only the external bootstrap of
   [Feature 012, FR-08](../specs/012-direct-conversations/spec.md): the claim
   instruction, the saved brief, and the command or link of the workflow state
   if one is configured. Keep the workspace and the model/effort configuration.
   Fence the old claim and side effects, then bind the replacement
   to the same workstream and invocation. A context-limit failure does not
   call for pointless same-chat retries. An archive or a new tab alone is
   not proof of successful recovery.
5. Record the actual accepted recovery and its result. Retry or deepen only
   from reconciled evidence. No fresh scheduled occurrence, competing normal
   continuation, or independently assigned successor may consume the same
   recovery obligation. Late receipts/errors/ends from a retired conversation,
   claim, or turn cannot act on the successor.

This is an availability mechanism for all observable active executions, whether
user-initiated, one-shot, continually driven, or explicitly commissioned worker.
A missed observer event requires backend reconciliation, including after app or
browser restart. Failure recovery is not reserved to locally driven tasks.
Owner-configured recovery disable/pause/stop remains meaningful.

## 5. Interfaces and implementation ownership

The worker-facing workstream operation concerns identity and claim lifecycle:

- start: register and claim a durable workstream. Refused with
  `workstream_start_disabled` when `requirePreProvisionedWorkstreams` is enabled.
- continue: claim a slot of an existing named workstream when explicitly
  assigned to it. An exact execution reference issued by the app targets that
  lineage instead, for an explicit handoff or replacement. Under
  `requirePreProvisionedWorkstreams`, the caller supplies the app-provisioned
  `claim_token` and a missing or mismatched token is refused with
  `invalid_claim_token`.
- done: declare the current assignment genuinely complete, atomically release
  its claim and fence outstanding automatic actions for that invocation. A
  substantive statement may accompany it. Preserve workstream identity,
  history and future explicit activation. Do not require it after every
  healthy answer, or allow it to mean mere progress.

Strict pre-provisioned admission is a single-connector control-plane policy:
every app-provisioned launch (`POST /workstreams/start`, recurring runs,
`makeRun` one-shots, deep-recovery replacements, continually driven tasks and
broker worker bootstraps) carries the workstream's claim token in its opening
setup instruction. The token uses `ct_` plus 32 random bytes base64url encoded,
is retained across same-workstream recovery and replacement, and is omitted from
read APIs. An isolated workstream belongs to the Rust service. Its isolation
record is the single authority, and a scheduled run shows that record. The
service runs `exec_command`/`write_stdin` in Anthropic's `sandbox-runtime`,
gives the worker the actual path of its workspace, limits the file tools to that
workspace and the read-only `roBinds` sources, records an append-only transition
record with time, source, raw facts and stage duration, and refuses `session`
and `agents` with `isolated_session_denied` / `isolated_spawn_denied`.

There is no generic model-facing report action, driver-selection action,
scheduler action, or obligatory terminal-answer marker for ordinary execution.
Ordinary results and blockers belong in the substantive answer. The local
orchestrator can interpret those and authorize further work. Completion of a
particular tool call, final answer, or invocation's transport cannot alone
declare completion of the objective or delete the workstream.

Keep the existing local control-plane capabilities: start/adopt, one-shot,
recurring schedules, continually driven work, inspect, stop, pause, resume,
recover, and deep recovery. Administration of these is an explicit local
orchestration activity, not an implication of being a worker.

### Formal execution and claim authority

The high-level specification is
[ExecutionLifecycle.tla](../specs/005-workstream-completion-release/machines/ExecutionLifecycle.tla).
It starts from an idle execution, not from the Cartesian product of legacy phase labels.
Its state is a product of distinct authorities and observations:

| Component | State represented |
| --- | --- |
| Invocation | Identity, initiating mode, ordinary-message authority, open/returned/completed/stopped lifetime and owner pause |
| Schedule | Authorized occurrence and consumed occurrence identity |
| Environment | Replaceable conversation generation and verified binding |
| Claim | Generation, ownership and handoff eligibility, independent of invocation and conversation |
| Delivery | Exact invocation/environment/message identity, purpose (initial, normal, recovery, replacement), submission and receipt status |
| Provider | Actual message acceptance and actual turn, distinct from the application's observations |
| Observation | Turn identity, observed stream and terminal outcome, availability and loss of evidence |
| Tool execution | Admitted call and the claim, invocation and environment to which it belongs |
| Recovery | Permission, evidence, stop cause and delivery obligation derived from the current invocation |

`View` derives operational states such as awaiting a receipt, reconciling an unknown
delivery, observing a running turn before a claim, executing a tool, returning control,
waiting on a dependency, and recovering the same invocation. These are not independent
labels that callers can assign. The model deliberately permits an accepted upstream
message to exist before its receipt is observed, and distinguishes a lost observer from
a failed turn. A normal terminal answer does not establish substantive completion.

The specification has explicit events for owner messages, scheduled activation,
adoption, claim, tool admission/settlement, provider acceptance/refusal, exact receipts,
stream/terminal observations, restart, owner/controller stop, and deep replacement.
The checker explores reachable histories and checks safety properties on transitions,
including no duplicate acceptance, unauthorized submission, new invocation from
recovery, replacement of an admitted call, or stale receipt affecting a successor.
The finite configurations separately exercise one-shot recovery, continual driving,
reuse of an execution identity, and adoption. They are bounded safety checks, not an
unbounded liveness proof or evidence about the real provider.

[ExecutionFleet.tla](../specs/005-workstream-completion-release/machines/ExecutionFleet.tla)
models the shared resources of two lineages: capacity, claim generations, exclusive
conversation binding, and occurrence consumption. It checks peer isolation and
fencing of admitted calls and pending deliveries. It is a resource-level abstraction
rather than a proven refinement of the complete lifecycle module.

[ClaimAuthority.tla](../specs/005-workstream-completion-release/machines/ClaimAuthority.tla)
specifies the lower-level claim admission and legacy phase transition relation. Its
generated rules drive the production claim interpreter. Invalid, retired and released
tokens are distinct from refusal by a transition or admitted call. No refused admission
dispatches a tool or modifies the workstream.

The production workstream terminal-boundary policy consumes the generated
`ExecutionLifecycle` decision table. Ordinary-message permission is obtained from a
configured driver, not a claim, a tool call, a scheduled observation adapter or text in
a model's answer. Healthy nondriven answers return control without releasing the claim.
The application retains the invocation authority and lifetime in its durable assignment.
The production integration is not yet a refinement of the entire high-level machine:
in particular, pre-claim interactive recovery, scheduled-run terminal tracking and all
browser receipt/retry paths still need to be brought under the same invocation and
delivery ledger. The bounded checks do not establish correctness of those legacy paths.

Run `node --import tsx scripts/check-claim-machine.mjs` to model-check all configurations,
verify the generated rules and compare the low-level interpreter with TLC's decisions.
Use `--write` to regenerate rules after intentionally changing the specification.

### Simultaneous workers

The authenticated local control plane owns the positive integer `maxWorkers`.
The default is one for new and migrated workstreams. Declare it on
`POST /workstreams/start` (along with the existing `id` and `context` fields)
or change it on an existing named workstream with
`POST /workstreams/max-workers` and body
`{"id":"research","maxWorkers":3}`. These are local routes, not MCP tool
parameters. A reduction below the number of unreleased claims/reservations is
rejected (409); existing workers are not evicted. Invalid limits return 400.
Delegated worker identities remain single-owner. This is an owner-declared
capacity for competing claims on a single named workstream, not a cap on
independent invocations. Retire the application-wide swarm agent limit and
its admission, configuration and slot accounting; do not migrate it into
the execution service. Each independent Temporary Chat has its own child
identity.

The primary execution retains the original name as its execution id. Additional
execution rows have distinct internal ids and share that name's workspace and
capacity. Each has independent claim rotation, in-flight call tracking,
recording, terminal sessions, assignment, conversation and recovery actions.
`GET /workstreams` exposes each execution row's `id` (the existing execution
selector), `logicalWorkstream` (shared name), `maxWorkers`, `activeWorkers`
and `executionReference` (stable explicit reclaim selector). Existing local
recovery, pause, resume and other execution operations target the execution id;
capacity changes target the logical name.

A name-based `continue` first uses an available released slot or allocates one
while below capacity. At capacity it can rotate one eligible idle claim after
the existing two-minute handoff grace, provided that execution has no running
tool calls. If no slot is eligible it returns `WORKSTREAM_HELD`. An explicit
controller opening reservation consumes a slot, and its bootstrap/recovery
prompt names the exact execution reference; it cannot accidentally claim
another worker's slot. `done` takes the logical name and exact current token
and releases only that worker. Neither an idle handoff nor a completion may
fence, transfer processes from, or cancel recovery of an active peer.

The local normal-message policies and the interactive user's ordinary requests
remain distinct. The application must share recovery state and mutually
exclusive delivery authorization across them. There is no need for one policy
engine that decides every next substantive task. Use a single authoritative
recovery/action ledger per active invocation; schedulers, driver loops, browser
observers, watchdogs and connector callbacks supply evidence or requests rather
than maintaining rival recovery histories. Persist action identity before
dispatch. The transport adapters may differ, but they must prove acceptance
of the authorized action, not generate a second action. Admission of an
ordinary tool call must not silently cancel a committed delivery or override
its receipt state.

Existing identifiers and ledgers should be consolidated, not supplemented with
another parallel lifecycle system. In particular:

- Remove legacy application-wide worker-slot reservation, admission and
  configuration as the direct conversation service takes over. Neither a
  retained task/receipt nor another independent active invocation consumes
  a global admission entitlement. Use the existing per-workstream claim
  capacity and account-aware request admission at their respective owners.

- Do not exempt a scheduled workstream from recovery. Do not release an
  invocation solely because an individual delivery attempt reaches a terminal
  transport state.
- Associate all attempts, including same-chat and deep recovery, with the
  original invocation. Project invocation state into run/task reports, rather
  than deriving completion by comparing unrelated task and claim timestamps.
- Separate existing normal-driving configuration from the recovery setting.
  Preserve explicitly configured continuous delivery, schedules, power,
  resets, pauses, and genuine opt-outs during migration. Do not infer that
  every old auto-advance flag meant the same thing.
- Eliminate the generic final-answer marker/reconciliation prompt as the
  ordinary healthy-turn mechanism. Remove activity-count completion/failure
  heuristics, and independent revival paths that bypass the recovery ledger.
- Bind claims and delivery attempts from exact connector/backend evidence
  and durable receipts. Workstream attribution must not require the model to
  print a token in a final answer.

## 6. Cross-mode acceptance

These are consequences of the two usage modes, not a substitute for the
user's requested behavior. Use actual ChatGPT/connector evidence where those
systems own the facts; use durable-state tests for local transitions. Exercise
both hosts that support the relevant features.

- In an interactive chat, a normal answer without tools, with tools, or with
  an admission of unfinished work does not trigger automatic recovery. A
  subsequent user request remains usable; done releases the claim.
- An interactive accepted request fails before its first MCP call, and one
  fails after claiming. In both cases the application recovers without the
  worker setting up any administration, and continues the original request.
- A locally scheduled one-shot has an accepted turn fail in the middle of
  the work. Recovery in the same chat, and deep recovery when necessary,
  preserve its occurrence/run and workstream, including across restart. No
  other occurrence is fabricated. A healthy result does not get unsolicited
  additional normal turns.
- A continually driven task sends its configured next normal message even
  after a reasoning-only healthy turn; it does not classify such turns as
  failures. If a turn fails it uses the same recovery mechanism as the
  one-shot and interactive cases. Explicit done stops further driving.
- All three kinds of active invocation survive recoverable browser/connector
  loss, an actual backend failure, and context exhaustion. Uncertain sends
  are reconciled without duplicate delivery; rate limits are not treated as
  dead conversations. Owner stop differs from a controller recovery stop.
- Concurrent local orchestration and user-started work are independently
  attributable and recoverable. Recovery of one does not stop or reassign
  the others. An explicitly authorized new activation can reuse a completed
  workstream; stale tokens and receipts cannot release or drive it.
- The same active invocation cannot receive competing recovery, scheduler,
  watchdog or continual-driver messages. Recovering an occurrence does not
  cause the schedule to issue it again, and no terminal attempt by itself
  releases unfinished execution.

The current implementation must be assessed against this model, not against
historical tests that assume "normal end" is failure or "one shot" means one
accepted message under all circumstances.

## 7. Current implementation and known gaps

Completion uses the `workstream` action `done`
([specification 005](../specs/005-workstream-completion-release/spec.md)). When the entire
current assignment is complete, the current claimant calls `done` with its workstream name,
its current `workstream_id` and an optional statement as its final connector call, then
delivers the substantive result. The app marks the assignment completed, records the
completion, releases the claim and ends automatic activity for that assignment. The
workstream, its conversation and its records remain for a later explicit claim. `done` is
refused, and nothing is released, when the claim is not current, when ordinary calls of the
workstream still run, or when a controller transition is not settled. Backend recovery
(`recoverWorkstreamNow`), explicit replacement and the continual driver refuse a released
claim. A final answer line `Workstream outcome: completed|ready|yielded|blocked` is still read
as an explicit report when a model writes one; the instruction does not ask for it.

The present implementation is not compliant in these respects: the driven-task driver
has a second call-count based policy; browser cancellation causes are not consistently
separated; claim binding relies in part on model-authored prose; and a normal claim can
become a prime via spawn. The structured report of ready, yielded and blocked has no
requested channel: `reportWorkstreamOutcome` has no caller in the application, so such a
turn end is reconciled once on an auto-advancing workstream and otherwise stays unresolved.
A released workstream cannot be retired by `retireWorkstream`. Do not treat documentation
corrections as closure of those runtime defects. Remove the competing lifecycle policies by
integration and migration, not by placing an additional state machine beside them.
