# Workstream execution contract (target architecture)

Status: normative design for replacing the legacy continuation paths. This is not a claim
that the current controllers implement the contract.

## 1. Identity and authority

A workstream is the durable identity of work on a workspace, including its repository
context, records and ownership. A claim is an exclusive, revocable execution capability
for that workstream; a conversation is only one frontend holding that claim. None of these
is an assignment, a delegation, a schedule, or evidence of unfinished work.

An assignment is an instruction from the owner or an explicitly authorized orchestrator
to execute a particular objective on a workstream. The assignment defines its scope and
whether independent episodes are expected. A workstream can have successive assignments.
An execution episode is a particular activation of an assignment; its end is not the
destruction of the workstream, nor necessarily completion of a standing objective.

Role is an explicit property of the assignment, not a consequence of making a tool call:

- Worker (default): execute the assigned objective on the claimed workstream. Do not
  create or dispatch other agents, pass off work, configure a driver, or administer the
  caller's conversation. If impeded, investigate and address the actual impediment.
- Orchestrator: explicitly authorized to assign and supervise workstreams. Operate under
  its own identity and do not execute a worker's assignment merely by claiming it.
- Application maintainer: implement and validate the app. This does not confer authority
  to administer the production fleet.

The old prime/swarm facility is a legacy implementation of explicitly commissioned
coordination, not the ordinary worker model. Spawning must not implicitly confer the
orchestrator role. A worker cannot create a child coordination hierarchy by starting a
new claim. Authorization is supplied by the assignment's issuer, not inferred from a
name, path, available tool, previous prime status or a self-selected role argument.
A designated orchestrator is itself subject to the same application-owned execution
lifecycle as any other workstream; no recursive supervisory conversation is required.

A workstream and an execution episode are execution identities, not issue identities.
The assignment is opaque caller-supplied content. No issue inventory, dependency graph,
readiness or acceptance evaluation is part of these objects. A local caller may use itree
independently. The app must not infer or choose substantive work from the assignment text
or the workstream name.

## 2. Orthogonal state

Persist separate facts, not a single overloaded status:

| Axis | States or data | Authority |
| --- | --- | --- |
| Workstream identity | ID, workspace, record, current claim generation | Workstream registry |
| Assignment | ID/revision, objective, issuing authority, role, standing or bounded objective | Owner/authorized orchestrator |
| Episode disposition | active; completed; yielded; blocked; cancelled; unresolved | Explicit task outcome, owner instruction, or attributable semantic judgment |
| Transport | unbound; bound; generating; normal end; observed failure; owner stop; controller stop; unknown; conversation exhausted | Exact frontend/backend/connector evidence |
| Delivery | no action; pending; accepted; acknowledged; ambiguous; rejected | Controller's durable action ledger |

Episode disposition is not determined by transport. Completed means the assigned objective
has been reported complete, with its acceptance evidence; it is not a verification of
mathematical or engineering correctness. Yielded means an intentionally completed current
episode of standing work; future work remains eligible for a future explicit activation.
Blocked means a concrete unmet prerequisite remains after attempts to resolve it, with
the reason and condition for resumption. Cancelled means an authorized stop. Unresolved
means insufficient evidence to classify a terminal turn, not completed or failed.

An active assignment may explicitly say that more work is ready now. That is semantic
unfinished work, not a browser or ChatGPT error. A finite run-until-complete assignment
remains open until its acceptance condition is met; taking a turn boundary or writing a
progress summary cannot change it into a different assignment or complete it.

## 3. One execution authority

The application owns all delivery, recovery, continuation and conversation rollover.
Registering a workstream makes its active execution eligible for this recovery; the worker
does not install a driver. Its normal completion/idle behavior is determined by the
assignment, not by the provenance of registration (controller-created vs model-created).
The owner may explicitly pause or cancel execution. Mere inactivity, elapsed time, number
of successful calls, a lease expiring, or an ended turn do not authorize an inferred failure
or a fresh execution owner.

All legacy mechanisms must feed one durable decision path. A scheduler supplies a new
authorized activation at the requested time; it cannot independently keep a worker alive.
A continual-work setting supplies assignment semantics, not a second driver. Watchdogs
supply observations and diagnoses to the same path, not independent sends. Swarm delivery
must not circumvent this path. The worker never calls a scheduler, driver or browser
management action as part of continuing its assignment.

Decision matrix (in each row, check current claim, assignment/episode revision and exact
conversation/turn identity before acting):

| Established facts | Controller decision |
| --- | --- |
| Active work and healthy turn still generating | No send; allow execution |
| Active work and verified recoverable service/transport failure | Recover the same episode and conversation; retain objective and claim unless fencing is necessary |
| Active work and verified conversation exhaustion | Roll over the same workstream and assignment with preserved context; fence the superseded claim, then bind the successor |
| Normal end, assignment remains open and work ready now | Continue the same episode; this is normal continuation, not recovery |
| Normal end, bounded objective reported complete | End the episode; no automatic message; preserve the workstream |
| Current claimant called `done` | Mark the assignment completed and release that claim; ignore that claim's later turn end; no automatic message; preserve the workstream |
| Normal end, intentionally yielded standing work | Park the episode; wait for its next authorized activation |
| Normal end, genuine blocker | Park with the specific resumption condition; resume when that condition is verified or the issuer supplies new information |
| Owner stops/cancels or pauses execution | Respect the stop; no rescue |
| Controller interrupts a turn for a verified recovery | Preserve the same active episode and existing recovery intent; do not interpret the controller's stop as an owner cancellation |
| Ambiguous stop, missing terminal evidence, unknown disposition | Reconcile the exact evidence; do not fabricate completion, classify silence as a crash, or create a second owner |
| New authorized assignment/activation after completion, yield or blocker resolution | Reactivate the existing workstream; no requirement to create a new identity or conversation |

A successful ordinary tool call proves only that the tool executed. Zero calls can be
consistent with a completed reasoning task, a genuine blocker or an incomplete turn.
Prose admitting unfinished work must not be converted to completion by the transport
layer; it is semantic evidence of an open obligation. In particular, an ordinary answer
saying that requested implementation is still incomplete is not an authorized handoff.

## 4. Evidence and protocol

Task outcome is a work report, not a control-plane command. The worker should produce
its result and the relevant substantive evidence, including an explicit distinction
between complete, work ready now, a deliberate end of the current episode, and a real
blocker. A common task-outcome protocol may carry that report as structured data tied
to the assignment and claim, but it must not require ordinary workers to manage scheduling,
leases, browsers or other agents. No separate mandatory ceremony or progress ledger is
a substitute for the work itself.

Current implementation (commit `7c9bf484`): completion uses the `workstream` action `done`
([specification 005](../specs/005-workstream-completion-release/spec.md)). When the entire
current assignment is complete, the current claimant calls `done` with its workstream name,
its current `workstream_id` and an optional statement as its final connector call, then
delivers the substantive result. The app marks the assignment completed, records the
completion, releases the claim and ends automatic activity for that assignment. The
workstream, its conversation and its records remain for a later explicit claim. `done` is
refused, and nothing is released, when the claim is not current, when ordinary calls of the
workstream still run, or when a controller transition is not settled. A worker does not call
`done` for partial progress or for a blocker. It states ready work, a deliberate end of the
current episode, or a real blocker in its answer, and the next paragraph applies. A final
answer line `Workstream outcome: completed|ready|yielded|blocked` is still read as an explicit
report when a model writes one; the instruction no longer asks for it.

When only normal prose is available, classify its meaning against the actual assignment
using an attributable semantic judgment, not a regex for "done", elapsed time, a successful
tool-count threshold, or the mere presence of an assistant message. Preserve unresolved
when the classification is not known. The same decision authority can request a bounded
reconciliation from the existing execution, or consume a designated orchestrator's
judgment. It must not commission a new worker just to classify a turn. Repeated normal
ends with unfinished ready work are not completion, not automatically transport failures,
and not an excuse to loop forever without diagnosing the obstruction.

Obtain exact frontend association from authenticated connector/ChatGPT evidence or
controller-issued delivery receipts; do not use a guess or a different workstream.
A temporary unbound claim is an app-owned routing problem, not a worker responsibility.
If evidence is unavailable, keep that uncertainty and retry the association safely.
A completion, stop, or delivery receipt from an old claim/assignment/turn must not change
a new episode. Persist the decision and its provenance before delivery; reconcile ambiguous
delivery against the exact message/command before retrying. Never dispatch two competing
continuations for one boundary.

## 5. Acceptance requirements

Use disposable workstreams and actual ChatGPT/connector behavior for externally owned
facts; test pure state transitions independently using real durable state. These cases
must apply to model-started and controller-started workstreams, and both host variants:

1. An ordinary worker is not instructed to spawn or manage chats and cannot implicitly
   become the designated orchestrator by claiming/spawning. An explicitly commissioned
   orchestrator can coordinate authorized work without self-delegation or recursive
   worker-created agent chains.
2. A model registers once, works, suffers a verified service error, and resumes the exact
   objective without invoking any meta-management action.
3. A turn ends normally after a substantive call and a `done` call for a finished bounded
   objective: no continuation follows; a later assignment reuses the workstream with a new
   claim.
4. A reasoning-only task ends normally with a finished result and no connector call:
   no false stall or replacement follows.
5. A normal turn explicitly admits incomplete ready work, including in prose with no tool
   calls, on an assignment requiring completion: the controller continues that assignment;
   it neither marks it finished nor creates another workstream.
6. An intentionally finished episode of standing work parks even if more work may arrive
   later; a verified new activation uses the existing workstream.
7. A genuine blocked episode remains open without repeated futile sends; a verified
   prerequisite change resumes it.
8. Owner Stop suppresses automatic recovery; an app-issued recovery stop does not cancel
   the assignment; ambiguous interruption remains unresolved until reconciled.
9. Exhausted context preserves the exact assignment, role, durable work and exclusive
   claim ownership across rollover. A stale event from the predecessor cannot revive it.
10. A missing frontend association causes internal reconciliation without prompting a
    worker to print another claim, set a schedule, spawn, or register a different identity.
11. Concurrent scheduler, watchdog, turn observer and recovery events produce at most one
    accepted continuation for the same assignment boundary. Delivery ambiguity and restart
    preserve that invariant.
12. Existing schedules, active claims, paused work and historical recordings migrate
    without silently changing ownership, reviving intentionally inactive work, or abandoning
    active assignments. Owner-defined recurrence remains distinct from continuation.

## 6. Known legacy violations

The present implementation is not compliant: rack's driven-task driver has a second
call-count based policy;
browser cancellation causes are not consistently separated; claim binding relies in part
on model-authored prose; and a normal claim can become a prime via spawn. The structured
report of ready, yielded and blocked has no requested channel: `reportWorkstreamOutcome`
has no caller in the application, and the instruction asks only for `done` and prose, so
such a turn end is reconciled once on an auto-advancing workstream and otherwise stays
unresolved. A released workstream cannot be retired by `retireWorkstream`. Backend recovery
and explicit replacement do not check a released claim
([specification 005](../specs/005-workstream-completion-release/spec.md), gap 5). Do not treat
documentation corrections as closure of those runtime defects. Remove the competing
lifecycle policies by integration and migration, not by placing an additional state
machine beside them.
