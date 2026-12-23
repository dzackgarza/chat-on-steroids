# Design notes: `src/main/agents.ts`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code. They describe the legacy broker,
not the direct-service admission contract. The owner has superseded the app-wide
worker-slot pool, including its application to temporary invocations; see the
[one-shot execution contract](../../../workstream-execution-contract.md#one-shot-agents)
and Feature 012. Retire it rather than reproducing it in the service.

## `(file)`

The multi-agent broker.

Experimental and disabled by default. One claimed logical workstream is the prime agent;
it spawns worker workstreams, each of which currently has a ChatGPT tab the extension opens
as its frontend. All state lives here, in this app: the browser only opens/routes tabs and
types user messages.

## One active run per prime; durable history per prime workstream

Every prime workstream owns its own subtree of workers, and each prime may have one
*executing* run at a time, concurrently with other primes. What is global is capacity, not
ownership: `multiAgent.maxWorkers` bounds how many worker chats are invited, active, detached
or waking across every run together, because that is the load this app puts on ChatGPT. Slots
go first-come; a prime that finds none free is told NO_FREE_SLOT, never another prime's
business. (There used to be a single fleet-wide run, and a second prime was told AGENTS_BUSY
for as long as the first had one worker running — a review worker could wait a day behind
another workstream's audit.)

Ownership lasts longer than execution. When a run's final slot-holder stops, that active
incarnation is parked immediately and its entire agent map becomes dormant history keyed by
the exact prime workstream. The prime still sees every worker it ever created and may later
wake a recently sleeping worker in its exact old ChatGPT conversation. Older sleepers
become terminal history so a days-old chat is never presented as work ready to resume.

Internally each exported operation first finds the run it concerns — by the caller's
workstream, a conversation, or a browser command's run id — and runs inside that scope, so
the rest of this module still reads one `run` at a time.

A prime is established only by a successful `spawn` from an already-admitted logical
workstream. Compact & Resume may move its browser route A→B, but the prime workstream
identity never moves. Nothing infers a prime from browser state, promotes one, or takes one over.

That makes every other question a lookup rather than a guess:

  · a call from an active run's `primeWorkstreamId` is that run's prime;
  · a call from a dormant owner may inspect only that owner's history;
  · a call from an active worker's workstream is that worker;
  · a dormant worker workstream remains worker-owned identity but cannot act until its own
    prime explicitly wakes it;
  · every other workstream is a stranger to every run: it may start its own by spawning,
    and it is never shown another prime's history.

## Why spawn is atomic

`spawn` used to create workers and then work out who the prime was, which is how a chat
that was not the prime ended up owning worker chats. Here the order is fixed and every
step that can fail happens before the first mutation: use the already-admitted caller
workstream → check it is not a worker → check the app-wide worker slots → reactivate this
prime's own dormant history or create a new owner → create workers. The staged durability
boundary can roll a reactivated history back to dormant without losing its old workers.

## Workstream identity; browser routing is separate

Every agent is identified by its logical workstream. The model claims that workstream
through the same setup boundary as every other Core/Desktop caller and supplies the current
opaque claim id on ordinary calls. A worker's ChatGPT conversation is only its current
frontend route: the broker keeps it so it can reopen the same worker chat, observe page
lifecycle and inject prime messages. It is never tool or agent ownership authority.

## A worker is a worker before it speaks

The extension opens the tab, learns its exact `/c/<id>`, and reports it so browser
lifecycle/revival can target that frontend. The bootstrap also tells the worker the exact
logical workstream name allocated by the broker; before its first ordinary tool call the
worker claims that workstream and thereafter its workstream identity, not its browser
location, determines ownership.

## Workers sleep briefly, then end

A worker used to be one job in one throwaway chat. It reported, its slot became a
tombstone, and more work meant another `spawn` — another conversation, discarded again
minutes later. That is exactly the pattern ChatGPT itself pushes back on, and it threw away
the most valuable thing the run had: a chat that already understood the task.

So the end of a worker's *turn* is not the end of the worker. It goes to `sleeping` in the
chat it already has, keeping its conversation, its transcript, its workspace and its inbox,
and it releases its slot while it is there. `agents action=message` to a sleeping worker is
a revival: the broker reserves a slot, the app reopens that exact `/c/<id>`, and the
extension types the prime's message into it as an ordinary user message. None of that needs
the tab to still be open, and none of it needs the model to remember anything.

Three things put a worker to sleep, and they are all the app's observations rather than the
model's assertions: an explicit `agents action=finish`, a settled final assistant answer in
its chat, and silence long enough that no turn can still be running. Waking is symmetric —
a revival the prime asked for, or a proven tool call from a worker that turned out not to
have been asleep after all.

The one thing that is genuinely terminal is the worker's own context. Past
{@link WORKER_CONTEXT_CEILING_TOKENS} there is nothing left to reuse, so the next time that
worker stops working it stops for good. Crossing the ceiling never *stops* a worker
mid-task: it only decides what the end of that task means.

## `MAX_QUEUE`

Unacknowledged messages held per agent before the broker pushes back.

Reached only if an agent stops calling tools entirely while the other side keeps talking.
Dropping the oldest to make room quietly destroyed exactly the messages most likely to
matter while still telling the sender "Sent", so the limit is a refusal instead.

## `WORKER_SLEEP_RETENTION_MS`

Reuse is limited to the same working session; older chats require a fresh worker.

## `MAX_INBOX_OFFER_CHARS`

Maximum broker prose appended to one MCP result.

The queue can legitimately hold 200 × 4k messages. Offering that whole backlog at once
makes the delivery mechanism itself an ~800k-character tool result; if the client refuses or
truncates it, at-least-once semantics faithfully re-offer the same impossible payload forever.
Deliver a bounded oldest-first slice instead. The next authenticated call acknowledges only
that offered slice, then the following result advances to the next one.

## `MAX_BATCH_MESSAGES`

Messages one `message` call may carry.

Sized to the run rather than to nothing in particular: the worker limit is 8, and the
batch that exists to redirect a whole run needs room for one message to each of them plus
a couple of corrections.

## `MAX_CONTEXT_CHARS`

A sleeping worker may satisfy an exact repeated spawn only while the original spawn result
could realistically still be the result being retried. Beyond this window the same task is
new intent: history is persistent now, so lifetime sleeper matching would make it impossible
to deliberately create another worker with the same brief.

The shared preamble one spawn may put in front of every worker's task.

Its own budget rather than a share of the task's: the context is written once and the
tasks are written per worker, so charging one against the other would make adding a fourth
worker silently shrink the room for the standing instructions all four of them need.

## `TRANSFER_TTL_MS`

How long a Compact & Resume handover may stay open before the prime binding is released.

The handover is the only window in which `primeConversationId` moves, so it is deliberately
short-lived: an unfinished one must not leave the run transferable to whatever chat opens
next, and an abandoned one must eventually let the prime's disappearance end the run.

## `DETACHED_SILENCE_MS`

How long a detached worker may make no proven tool call before the run puts it to sleep.

The counterweight to {@link workerConversationGone} no longer being fatal. A closed tab is
not evidence that a worker stopped — the turn runs on OpenAI's servers — but it does remove
the page evidence that would otherwise report the turn ending, so silence is the only
ending left for a worker nobody is watching. Long enough to sit through a slow model turn
and a long tool call, short enough that an abandoned slot frees itself without the user
having to clear it.

It is no longer a failure, because it no longer has to be: a slept worker keeps its chat and
the prime can wake it. Silence now costs the run a slot back, not a worker.

## `WORKER_CONTEXT_CEILING_TOKENS`

The context a worker chat may reach before it stops being worth reviving.

The same 400k figure the app uses for its own context ceiling, and for the same reason: it
is where ChatGPT has actually been observed to stop accepting more. Past it a revival would
reopen a chat with no room left to work in, so that worker's next stop is its last one.

It is never a stop signal. A worker that crosses the line mid-task keeps its slot, keeps its
inbox and keeps working until that work is done; all the crossing changes is that the sleep
at the end of it is `finished` instead.

## `APP_FAULT`

For states only a broker bug can reach: the model did nothing wrong and cannot fix it.

## `IdentityLostError`

Raised when a broker action somehow reached this layer without an admitted logical workstream.

## `isOver`

An agent that will not act again, whichever way it ended.

`finished` and `failed` differ only in what the user is told. Everything that asks "is
this run still going", "may this worker still be messaged", "does this worker still owe
us a tab" wants both.

`detached` is deliberately *not* here. That is the state of a worker whose ChatGPT tab is
gone while its turn is not: it still holds its slot, still resolves for its own
conversation, still has an inbox, and still reports the ordinary way. Every caller of
this function has to keep treating it as live — that is the whole reason the state exists.

Nor is `sleeping`. A sleeping worker is a member of the run in every sense except that it
is not working: it keeps its conversation, its transcript and its queue, and the prime can
wake it by messaging it. Terminal means *this worker will never work again*, and only the
context ceiling, a bootstrap that never came up, and a person clearing the row mean that.

## `occupiesSlot`

Whether this state consumes one of the run's worker slots.

The slot is capacity to be *working*, not membership of the run. `invited` and `waking` are
both "a chat is being opened or typed into for this worker right now", and both have to hold
a slot or two concurrent revivals could claim the same one. `sleeping` holds nothing: that
is what lets a run own more workers than it can ever run at once.

## `ceilingCrossed`

Whether this worker's own chat has grown past the point where reviving it buys anything.

## `hasStopped`

Whether this agent has stopped working, whether or not it can be started again.

The question `finish` idempotence asks. A worker that has already reported and gone to sleep
must answer a repeated `finish` as the retry it is: taking the second call literally would
queue the prime a second copy of the same report with no way to tell that from two genuine
ones, which is the bug the original terminal-state check existed to prevent and which
sleeping would otherwise reopen.

## `PrimeTransfer`

One prime's executing run.

`primeConversationId` is immutable for the lifetime of a run except through
{@link commitPrimeTransfer}, which is only ever reached from the commit step of the app's
own Compact & Resume session rebind.

## `Run > transfer`

An open Compact & Resume handover, at most one.

Bookkeeping only: the authority is the session layer's continuation transaction, and
this just records that the prime chat is expected to go away right now.

`frozen` is what makes the commit safe. A handover expires while it is merely *open* —
an abandoned one must not leave the run transferable forever — but the session layer
freezes it before it starts the durable write, so time spent on disk can never turn a
preflighted handover into an expired one and split the session from its swarm.

## `Run > primeGoneAt`

When the prime's ChatGPT chat was last reported gone, or null while it is there.

Telemetry, not a deadline. There is deliberately no clock attached to it: the case this
whole mode now exists to serve is a prime that stops, gets feedback from the user hours
later, and carries on with the same workers, and any timeout at all would turn a long
enough pause back into the destroyed-run bug. Cleared the instant the prime chat proves
it exists again.

## `runs`

Every executing run, keyed by the prime workstream that owns it.

## `run`

The run the current broker operation is scoped to, or null.

Exported entry points find the run they concern and enter it with {@link inRun}; internal
helpers then read this one binding exactly as they did when there was only one run. Every
change of which run exists goes through {@link setRun}, which keeps {@link runs} in step.

## `setRun`

Makes `next` the scoped run, adding it to — or, for null, removing the scoped run from — {@link runs}.

## `inRun`

Runs `body` with `scope` as the current run, restoring the caller's scope afterwards.

Synchronous only: nothing may await inside a scope, or another operation could run under it.
If `body` ended the outer run, the outer scope is restored as null rather than as a run that
no longer exists.

## `runForWorkstream`

The one active run whose members include this logical workstream.

## `runForConversation`

The one active run the prime or a worker of which is bound to this conversation.

## `runById`

The active run with this incarnation id.

## `runForAgentId`

The run a bare worker id belongs to.

Worker ids are friendly names, and histories created before runs were per prime can hold the
same `worker-1` under two primes, so a browser command names its run id and that decides.
Without one, the id must be unambiguous across the active runs; an ambiguous id resolves to
nothing rather than to a guess.

## `DormantRun`

A prime-owned worker family while none of its workers is currently running.

This is deliberately separate from {@link runs}. An active run holds worker slots out of the
app-wide pool while its workers run. A dormant run is only durable ownership. It keeps the
worker workstreams, browser routes, queues, results and context accounting under the prime
workstream that created them, but holds no slot at all.

When the last working worker of a run stops, that active incarnation is parked here and
leaves {@link runs} immediately. The prime can still inspect this row, and it can wake one of
these exact chats whenever a slot is free; that creates a fresh run incarnation so stale
browser commands from the old incarnation can never bind to the revived worker.

## `DormantRun > transfer`

Compact & Resume may move ownership while no worker is running.

## `dormantRuns`

Prime-owned histories keyed by logical workstream, never browser conversation.

## `livenessFloor`

The earliest instant this process can honestly claim to have been watching a conversation.

`lastSeenAt` is stamped on every proven call but only written to disk when something else
asks for a write, so a restored run can carry a stale one. Failing a detached worker on
that number would end a live worker because of a write that never happened; the floor makes
a restart start the silence clock again instead.

## `unpublishedAgents`

Worker objects created by a spawn whose public durable acceptance has not succeeded yet.

## `unpublishedRun`

A brand-new run is itself unpublished until its staged spawn crosses the acceptance barrier.

## `SpawnStageState > resumedDormant`

Existing dormant history temporarily reactivated for this staged spawn, if any.

## `SpawnStageState > createdFreshRun`

True only when this staged spawn created a brand-new owner history.

## `activeSpawnStage`

Only one topology transaction may be open; otherwise rollback could erase dependent work.

## `unpublishedMessages`

Messages that are present in the broker snapshot but are not visible to their recipient yet.

`agents action=message` has a real durable acceptance barrier. The message has to be part of
the snapshot *before* that barrier can write it, but exposing it to offerMessages() before
the write succeeds lets a recipient consume work the sender was just told failed. Keep the
actual queue object staged until disk accepts the revision. This bit is intentionally not
serialized: restoring a message from a durable snapshot is itself proof that acceptance won.

## `FinishStageState`

Worker finishes waiting for their immediate durable acceptance barrier.

Unlike a staged message, a finish changes both an AgentInfo row and the prime's queue. Keep
neither mutation in the live objects until disk accepts the exact projected snapshot. The
critical snapshot overlays these plans; ordinary/debounced snapshots, status and inbox
readers continue to see the pre-finish state until commit.

## `FinishStageState > acknowledgedMessageIds`

Normal inbox rows whose delivery this finish observation itself proves.

Explicit `agents finish` gets this proof later from the kernel's ordinary
acknowledgeOffers() call. Browser-owned finalization has no next MCP call, so its settled
assistant answer is the only acknowledgement point. Keep these ids in the same staged
durability projection as the sleeping state/report; mutating the live queue before that
write succeeds would silently lose work on a crash/rejected write.

## `onSwarmChange`

------------------------------------------------------------------ listeners

## `onSwarmPersist`

The store registers here so the broker needs to know nothing about files.

## `onSwarmPersistNow`

Registers the durable barrier for broker mutations whose loss changes identity, topology,
terminal state, or accepted messages. The existing `onSwarmPersist` callback remains the
cheap/debounced path for every mutation; this second hook is explicit so callers performing
a user-visible critical transition can await disk durability before publishing success.

The callback receives the exact snapshot for the revision being drained. That avoids a
persistence adapter re-reading mutable broker state after an await and accidentally claiming
a different generation durable.

## `persistCriticalSwarmNow`

Durably drains all critical broker revisions observed through the end of the write loop.
Returns false when the host has not wired an immediate persistence sink yet; it never
silently treats the debounced callback as an fsync-equivalent barrier.

## `persistCriticalSwarmNow > snapshot`

Critical acceptance is the one persistence lane allowed to see staged messages.

The ordinary/debounced snapshot deliberately hides them: its write can reach disk

while this fsync-equivalent barrier is still waiting, and recovering an unpublished

message after a crash would make a send durable before the sender was told it

succeeded. See snapshotSwarm() and stageMessages().

## `onRetiredWorkersPersistNow`

Immediate persistence sink for the post-run worker authority fences.

## `persistRetiredWorkersNow`

Makes the current retired-worker fence set durable before a caller publishes teardown.

A run ending creates two pieces of authority state: the active swarm disappears and every
bound worker conversation becomes a short-lived retired lease. Persisting only the first is
unsafe: after a crash the old worker chat can otherwise come back as an ordinary chat and use
local mutation tools. The lease file is deliberately written first; an extra/stale fence is a
temporary refusal, while a missing fence is unintended authority.

## `persistAgentAuthorityNow`

Durability barrier for a user-visible broker/worker-authority transition.

## `onSwarmEnd`

Called when a run ends, for any reason, with that run's incarnation id.

The bridge listens so worker bootstraps queued for the run that just ended are cancelled
in the same tick; without it the browser kept opening tabs for workers of a swarm that no
longer existed. Other primes' runs are untouched, so their commands must be too.

## `RetiredChat`

A worker chat whose run ended and whose conversation must not immediately become an ordinary chat.

## `WorkerSpawn`

A worker whose chat still has to be opened. Carries no credential.

## `WorkerSpawn > runId`

The incarnation the bootstrap is authority for; worker ids alone repeat across primes.

## `pendingWorkerSpawns`

Workers that exist but have not joined, in every run: their chat is still owed.

## `onSpawnRequest`

The bridge registers here, so the broker never has to know about HTTP or tabs.

Registration replays whatever is already owed: startup restores the run before the bridge
exists, so the restore itself has nobody to ask for a tab.

## `Caller`

------------------------------------------------------------------ identity

What a caller can offer as proof of who it is. No field is ever an agent id.

## `Caller > workstreamId`

Logical workstream admitted by the connector for this ordinary call.

## `Caller > conversationId`

Current browser route for that workstream, when known. Never identity authority.

## `agentForConversationId`

The live agent bound to a conversation, prime included.

## `agentForWorkstreamId`

The live agent owned by one claimed logical workstream.

## `dormantRunForPrime`

Browser-lifecycle lookup for a dormant prime by its current/last frontend conversation.

## `dormantRunForPrimeWorkstream`

Prime-owned dormant state addressed by the prime's stable logical workstream.

## `dormantRunForWorkerConversation`

Dormant worker ownership lookup by exact ChatGPT conversation.

Worker conversation ids are created by ChatGPT and bound exactly once, so a duplicate across
owners would indicate corrupted state. Fail closed by returning null rather than choosing an
arbitrary owner in that impossible shape.

## `reactivateDormantRun`

Reclaims one dormant owner as that prime's active run, and scopes to it.

The worker family survives; the run incarnation does not. A fresh UUID is mandatory because
independently durable browser commands carry the old run id as their stale-command fence.

## `reactivateDormantRun > startedAt`

The browser-command fence gets a new incarnation id, but this is still the same prime's

worker history. Keep the original history start instead of pretending the workers were

created again when one of them wakes.

## `reactivateDormantRunForConversation`

Kernel ingress hook: first-hand activity from a dormant prime/worker reclaims its family as
that prime's active run. The subsequent noteAgentAlive() call decides whether a worker that
was thought asleep is actually still running.

## `swarmStateForCaller`

Caller-scoped history state. Unlike the renderer's `swarmState()`, this never exposes another
prime's workers.

## `CallerSwarmStatus > runId`

Null while this owner's history is parked and holds no worker slot.

## `CallerSwarmStatus > freeWorkerSlots`

App-wide worker slots free right now; every run draws on the same pool.

## `statusForCaller`

One caller-scoped status snapshot, so no other owner's run id or workers can leak.

## `resolve`

Who is calling, or null, within the scoped run.

One lookup, because there is one authority: the logical workstream already admitted by the
connector. Browser conversation routing is not consulted.

## `agentForCaller`

Attribution for an ordinary tool call: only ever a binding, never a claim.

## `agentForFinishCaller`

Identity for the one control call a terminal worker is allowed to retry: `agents finish`.

Ordinary resolution deliberately hides terminal workers so an ended worker workstream cannot
keep using local tools as a live member of the run. A lost `finish` result is different:
the broker must recognise the same workstream's tombstone so the dispatcher can re-offer
anything that rode on that lost result without reviving the worker or authorising another
action.

Keep this as a separate lookup rather than widening {@link agentForCaller}. The dispatcher
selects it only for the literal finish action; every other call retains the fail-closed live
membership rule.

## `requireMember`

Resolves the caller to a member of the scoped run, or refuses.

Two refusals, deliberately different. A caller with no run of its own is told how to start
one — and is never told anything about another prime's run. A call that somehow reached this
layer without an admitted workstream gets `WORKSTREAM_SETUP_REQUIRED`.

## `identify`

Resolves who is calling, or refuses with something the model can act on.

## `briefFor`

-------------------------------------------------------------------- state

The one message a worker is opened with: the run's shared context, then its own task.

Labelled, because the two halves are addressed differently — the context is standing
instruction for everyone in the run, the task is this worker's job — and a worker that
cannot tell them apart is one that reports back on the house rules.

## `slotHolders`

--------------------------------------------------------------------- slots

Workers of one run currently holding a slot, awake or being woken.

## `workingWorkers`

Workers of the scoped run currently holding a slot.

## `allWorkingWorkers`

Slot-holding workers across every run: the load the app-wide limit bounds.

## `freeWorkerSlots`

How many more workers may be awake at once, across every prime's run.

Sleeping workers are deliberately not counted. A run that has spawned eight workers and put
seven of them to sleep frees seven slots and keeps eight chats it can go back to, which is
the whole shape this mode is now built around. The pool is shared because it bounds the load
on ChatGPT, which does not care which prime a chat belongs to.

## `slotWaitGuidance`

What a model refused a worker slot should do next.

Written for a chat that knows nothing about this app: what is true right now, and the exact
next step. A bare "no free slot" left workers retrying in a tight loop or stalling; the only
useful answers are "keep working yourself" and "here is how to see when to try again".

## `endRun`

Ends the run: agents, queues, credentials, and — through the end listeners — any worker
bootstrap the browser has not opened yet.

Half-clearing is what produced the worst observed behaviour, a browser opening tabs for
workers of a run that no longer had a prime to report to.

Workstream ownership survives run teardown, so this is only the workspace release hook.

## `endRun > retired`

Keep the workstream fence after the active-run tombstone disappears. Browser routing is

optional here: a worker whose tab never bound still owns a logical workstream that must

not become an ordinary caller after the run ends.

## `parkRun`

Releases only the scoped run's active incarnation while preserving the prime's complete
worker history. No worker is retired and no browser command is cancelled here: callers may
park only after every slot-holder (invited/active/detached/waking) is gone.

## `SpawnInput`

-------------------------------------------------------------------- spawn

## `SpawnInput > context`

What every worker in this spawn needs to know, written once.

A worker starts with none of the prime's conversation, so the repository, the house
rules, the branch, the things it must not touch and how to validate had to be repeated
inside every single task. That is the prime paying output tokens to say the same
paragraph four times, and it is the paragraph most likely to drift between copies.
Written here, this app puts it in front of each worker's own task instead.

## `SpawnResult > becamePrime`

True on the call that established the run, so the caller can say what happened.

## `StagedSpawn`

A spawn planned in memory but not yet accepted publicly.

The immediate persistence lane can see this topology; ordinary/debounced snapshots and
browser bootstrap readers cannot until commit. Rollback removes the plan and emits a newer
safe snapshot, exactly like staged agent messages.

## `SpawnOptions > deferDelivery`

Keep browser side effects behind an explicit durable acceptance barrier.

## `SpawnOptions > stageTopology`

Internal half of stageSpawn(): hide new topology from ordinary publication until commit.

## `settleSpawnStage`

The exact topology already crossed the immediate durable barrier. Publishing it changes

only live readers and the ordinary/debounced mirror, not the critical durability revision.

A rejected first spawn had no accepted owner state at all; a rejected spawn into dormant

history must instead put that exact history back where it came from. Treating both as

`run = null` loses every old worker of the resumed prime.

A failed write generation can remain queued for retry in durable.ts. This newer public

snapshot supersedes it so a rejected spawn cannot resurrect after restart.

## `stageSpawn`

Plans a worker spawn behind the same durable acceptance boundary used by agents::message.

Production must call persistCriticalSwarmNow(), then commit() on success or rollback() on
any failure, and only after commit ask the browser to open the returned worker ids.

An exact retry can match workers that were already accepted earlier. That is not a new

mutation and therefore needs no publication transaction.

## `requestWorkerBootstraps`

Publishes browser bootstraps only for worker ids that are still genuinely invited.

Production MCP spawn uses this as the second half of its transaction: broker state is
planned first, that exact revision is made durable, and only then are browser tabs requested.
A retry after a failed disk barrier is safe because already-running workers are ignored.
`runId` is the one the spawn returned: worker ids alone repeat across primes.

## `spawn`

Claims the calling logical workstream as prime and creates its workers, atomically.

Every step that can fail happens before the first mutation, in a fixed order:

  1. the request itself is valid (all of it, not the prefix that happened to parse);
  2. the ordinary connector already admitted the caller's workstream;
  3. that workstream is not a worker of any active run;
  4. the app-wide worker slots have room for the whole request;
  5. only then is the prime bound and the workers created.

So a spawn that fails for any reason leaves zero workers behind, and no workstream ever
becomes prime as a by-product of some other outcome.

## `spawn > planned`

Composed once, here, and stored as *the* task. Everything downstream — the bootstrap

the browser types, the repeated-spawn match, the status table, the snapshot — then

sees the same single string a worker actually receives, with no second field to keep

in step and no way for the two halves to be delivered apart.

## `spawnInScope`

The mutating half of {@link spawn}, scoped to the caller's own run if it has one.

## `spawnInScope > runId`

This is an incarnation key, not a display id. Browser bootstrap commands persist

independently and quote it so a late `worker-1` from run A can never bind `worker-1`

in run B. Truncating a UUID to eight hex characters made that safety boundary only

32 bits wide; keep the full UUID and shorten it only where a UI chooses to render it.

## `spawnInScope > live`

Slot accounting, not membership. Sleeping workers are part of the run and are not counted:

a run may own far more of them than it can ever have awake at once, and that is the point.

## `spawnInScope > repeat`

The same request arriving twice is one request. A tool result that never reached

ChatGPT leaves a model with no idea its workers exist, and the obvious thing for it to

do is ask again; creating a second identical set is how a user ends up with four

sub-agent chats they asked for twice. This fold applies only while those workers are still

slot-holding/in flight. Once a worker has stopped and become part of durable history,

`spawn` means exactly what it says: create a fresh worker. Reusing an old sleeper is an

explicit `message` operation, never an implicit side effect of another spawn.

## `spawnInScope > working`

The limit is app-wide: every prime's slot-holders count, because the limit exists to bound

how many worker chats this app drives in ChatGPT at once.

## `spawnInScope`

Historical rows are intentionally never reused or deleted merely because the worker is

asleep/terminal. The old fixed 64-id scan therefore became a lifetime cap on one prime,

even though maxWorkers is only a *concurrency* limit. The first free positive suffix is

bounded by history size + this request, so this loop remains finite without an artificial

lifetime ceiling. The suffix is kept unique across every prime's history, active or dormant,

so a bare worker id names one worker wherever it appears.

A worker starts in the folder the prime was working in, so its first call can use the

same shorthand. It is a copy: a worker sent into another project overwrites its own

entry and never the prime's.

## `workerIdTaken`

Whether any prime's history, active or dormant, already has a worker by this id.

## `matchExistingRequest`

Finds the workers a repeated spawn is really asking about.

All or nothing, matched on the request as written. A request that asks for anything new is
a new request and creates everything it asks for, so a prime that genuinely wants a third
worker still gets one; only an exact repetition of work already under way is folded back.

## `matchExistingRequest > shape`

An unambiguous encoding of the (label, task) pair rather than a separator character.

Any separator is only as good as the assumption that it cannot occur in the operands, and

both of these are free text a model wrote; JSON removes the assumption entirely, so

("a", "b c") and ("a b", "c") can never shape-collide into one match. It also keeps this

file plain text: the NUL that used to do this job was a literal byte, which made every

text tool treat the source as binary.

## `matchExistingRequest > found`

The stored label defaults to the worker id, so an unlabelled request has to match the

way spawn would have written it.

## `retiredAgent`

----------------------------------------------------------------- recovery

The over-and-done slot a caller belongs to, if it belongs to one.

Terminal agents are invisible to ordinary resolution on purpose — nothing in a run should
route to them — but a retried `finish` still has to be answered honestly. This is the one
lookup that can see them.

## `assertRoute`

------------------------------------------------------------------ routing

Star topology, enforced.

Two workers talking directly is the thing this mode must not allow: it is how a swarm
silently negotiates a plan the user never sees and the prime cannot report.

## `assertRoom`

Adds a message to a recipient's queue, or refuses.

Refusing is the point. Dropping the oldest waiting message to make room would throw away a
task or a result while still telling the sender it was sent.

## `sendMessage`

Sends a message from the caller — whoever the broker says that is — to `toId`.

There is deliberately no "from" parameter. The sender is derived from the caller's
binding, so the star topology cannot be sidestepped by writing someone else's id.

## `StagedAgentMessages > messages`

Stable copies for the caller to record/report after commit.

## `StagedAgentMessages > waking`

Sleeping workers this batch reserved a slot for.

Their chats are reopened only after commit, for the same reason worker tabs are: a browser
side effect must never happen for a broker revision that disk went on to reject.

## `StagedAgentMessages > runId`

The sender's run, which {@link requestWorkerRevivals} needs to find those workers.

## `StagedAgentMessages > commit`

Makes the already-durable queue entries visible to the recipient. Pure in-memory publish.

## `StagedAgentMessages > rollback`

Removes an unaccepted batch and supersedes any failed durable snapshot with the safe state.

## `stageMessages`

Sends several messages from the caller in one operation, all or nothing.

One `agents` call is one proof of who is calling. Sending three corrections used to be
three MCP round trips and three separate identity resolutions — each of which can be
refused on its own, so a prime redirecting its whole run could get two of its three
messages delivered and no way to tell which.

Everything that can be checked is checked across the whole batch before anything is
queued, including how much room each recipient has left, so a batch either lands complete
or changes nothing. Two messages to the same worker keep their written order.

## `stageMessagesActive`

A finished worker keeps its conversation so a lost finish result can be recognised as a

retry. Without this guard that same binding let it go on queueing work for the prime

after it had reported and stopped.

## `stageMessagesActive > reserved`

Sleeping recipients this batch is about to wake, and therefore about to take a slot for.

## `stageMessagesActive`

A revival already crossing the browser is its own in-flight transaction, exactly like a

spawn or a finish, and for the same reason: this call's `waking` list is what causes the

browser to be asked for anything at all. A second message would see the worker already

reserved, report nothing to wake, and be durably queued behind a revival that may yet

roll back to `sleeping` — leaving the prime's words in a chat nothing is going to open.

Waking is the one send that needs capacity, because the recipient is not running. The

slot is reserved here, synchronously, so two messages to two sleeping workers cannot

both be told the same last slot is theirs. Refused rather than queued: a message that

sits unread in a chat nobody is going to open is worse than being told to wait.

## `stageMessagesActive > already`

Counted per recipient across the batch: three messages to one worker with two slots

left has to be refused here, not half-delivered and then refused by enqueue.

## `stageMessagesActive`

Reservation is part of the same all-or-nothing plan as the queue entries: every check

above has passed by now, so no recipient can still turn out to be unreachable.

## `stageMessagesActive > commit`

No new durable fact: the exact queue entries were already in the snapshot that crossed

the acceptance barrier. This only publishes them to live inbox readers and the UI.

## `stageMessagesActive > rollback`

The slot goes back with the message it was reserved for. A rejected write must not

leave a worker `waking` with nothing on its way to wake it.

writeDurableNow deliberately retains a failed generation for retry. Queue a *newer*

safe snapshot immediately so that failed generation can never later persist a message

whose tool call reported failure.

## `sendMessages`

Immediate broker API used by internal/unit callers that do not expose a durable-acceptance result.

## `offerMessages`

Messages to put in this agent's next tool result, including anything already offered but
not yet acknowledged.

That is the deliberate at-least-once trade: if the previous result never reached ChatGPT —
the connector dropping mid-turn is a failure this project has reproduced — the message
comes round again instead of vanishing. `offers > 1` lets the caller label a repeat.

`onFinish` records that this offer rode on a `finish` result, the one result whose loss is
answered by an identical retry and whose acknowledgement therefore proves nothing.

## `offerAgentMessages > browserOwnsWake`

Once the browser owns a wake, its queued text has exactly one delivery path: the real user

message the content script is about to submit. Letting an MCP result carry the same inbox

while `waking` would duplicate that instruction before the browser ACK. And after the ACK,

`offeredViaRevival` is stronger evidence than an ordinary result offer: that text was

already accepted by ChatGPT and must never be injected into a tool result again.

## `offerMessagesForConversation`

Caller-scoped inbox offer that remains safe when another owner has an active worker-1.

A dormant worker is stopped and must never receive ordinary broker work through an MCP

result. The sole exception is an exact retry of its own finish call after the first finish

result was lost: rows offered on that finish result must be re-offered rather than silently

abandoned merely because the same finish also parked the run.

## `offerMessagesForWorkstream`

Caller-scoped inbox offer by authoritative logical workstream identity.

## `acknowledgeOffers`

Retires everything previously offered to this agent, except what this call cannot honestly
be said to have proven.

Called at the start of that agent's next authenticated call, because that call is the best
evidence available that the previous tool result made it back into the conversation.
Evidence, not proof — so a message offered on a `finish` result is not retired by another
`finish`, which would otherwise let a worker's own retry count an unread message as
delivered and then terminalise it.

## `acknowledgeAgentOffers > offered`

A call proves only what was already delivered before that call began. This matters for

revival ACKs because the browser can submit the user message while an older MCP handler

is still running. Letting that older call retire the newly offered row would make a

post-crash retry indistinguishable from successful acknowledgement. Strictly earlier,

rather than <=, also closes the same-millisecond ordering ambiguity.

## `acknowledgeOffersForConversation`

Caller-scoped acknowledgement counterpart to {@link offerMessagesForConversation}.

## `acknowledgeOffersForWorkstream`

Caller-scoped acknowledgement by authoritative logical workstream identity.

## `releaseQuiescentRun`

Parks every active run — or only `options.runId` — that no longer has a slot-holding worker.

Ownership and execution are intentionally different lifetimes. Prime reports, sleeping
workers, terminal rows and their exact conversation bindings all remain in the owner's
dormant history. What disappears is only the active incarnation. Returns true when any run
was parked.

The legacy options remain in the signature for bridge callers compiled against the previous
terminal-only release policy; pending reports are never discarded now.

## `releaseScopedRunIfQuiescent`

`pending` intentionally hides messages that are still behind an immediate durability

barrier. That visibility rule must not make them look nonexistent to lifecycle teardown:

a parallel worker finish + prime ACK can otherwise make pending=0 and destroy the run while

another agents::message call is still staged. Its later commit would then report success

into an Agent object no longer reachable from the broker. A staged queue entry is therefore

outstanding work even though it is not yet an offerable inbox item.

## `FinishResult`

------------------------------------------------------------------- finish

## `FinishResult > report`

The report produced for the prime, so the caller can record it durably after acceptance.

## `FinishResult > repeat`

This call found the agent already terminal and changed nothing.

## `FinishResult > runId`

The run the agent is in, where the caller could not otherwise know which.

## `StagedFinish`

A finish planned for the critical persistence lane but not yet published to live readers.

## `finishTarget > agent`

The one call that also answers from a workstream whose slot has already ended: this

connector loses tool results, so a retry of *this* call is exactly what that looks like,

and telling the chat that had genuinely finished that it was a stranger was worse than

useless.

## `finishTarget`

A dormant worker may only be here as a retry of a finish that already stopped it. Never

treat an unexpected dormant worker call as authority to resume or mutate its history.

## `planFinish > unconfirmed`

What the prime told this worker and cannot be shown to have reached it. Taken before

terminalisation and said out loud, because this app cannot prove a tool result arrived —

the guarantee it can keep is "either the worker got it or you are told it may not have".

This finish call is itself the acknowledgement for anything that was offered on the

worker's preceding *ordinary* tool result. Kernel retires those rows immediately after the

handler returns; counting them here produces a final report that says "never confirmed"

about the very messages this call confirms. A row never offered is still uncertain, and a

row offered on an earlier finish result is deliberately still uncertain because this may be

the retry of that lost finish result (see acknowledgeOffers(byFinish=true)).

## `planFinish > terminal`

A finish is evidence that this piece of work is over, and nothing more than that. The

worker's chat is still there, still holds everything it learned, and is still the cheapest

place to put the next piece of work — so it sleeps rather than ends, unless its own context

has grown past the point where reopening it would achieve anything.

## `planFinish > max`

A worker that stops is a freed slot, and the prime is the only party that can use it —

but nothing in the final report ever said so. The recorded runs show the consequence: a

prime that has just been told a worker ended sits on remaining work rather than putting

that capacity back to use, because "finished" reads as an ending rather than as capacity

coming back. Counting is done against the workers that outlive this one, since `agent`

still holds its slot at plan time.

## `planFinish > capacity`

The one line in this whole file the prime reliably acts on, so it says the thing that

changed: this worker is reusable. Spawning a replacement for work its own chat already

understands is both the expensive answer and the one that fills ChatGPT with abandoned

conversations, which is the behaviour reusable workers exist to stop.

## `upgradeStagedFinishAtCeiling`

Upgrades a finish that is still behind its immediate durability barrier when session
accounting proves the worker crossed the 400k ceiling in the meantime.

The live Agent intentionally stays active until commit, so the staged overlay is the state
that is about to become authoritative. Leaving that overlay at sleeping/revivable=true while
writing contextTokens>=400k creates a crash snapshot that revives a worker which should be
terminal. Keep the staged report identity stable and update only its projected authority and
wording.

## `publishFinish`

Only the authority fields are committed from the plan. Liveness/detach telemetry may

legitimately have advanced while an immediate disk write was awaiting I/O and must not be

rewound to the copy captured before that await.

## `publishFinish > prime`

The conversation is kept either way, and for two reasons now: a retried finish from that

same chat is recognised as the retry it is, and — while the worker is only sleeping — that

id is the whole of what a later revival needs to reopen the chat and type into it.

## `publishFinish`

Over the queue limit on purpose: the worker is about to stop calling tools and has no way

to retry its own report.

## `runProjectionStillOwned`

Whether this exact run object still owns its agent map, active or parked.

## `stageFinish`

This critical revision is represented only as an overlay in the immediate snapshot. Live

status/inbox readers and the ordinary debounce still see the active worker until commit.

## `stageFinish > settle`

The exact projected terminal row + report already crossed the immediate durable barrier.

Publishing those same facts changes only live readers and the debounced mirror.

Feature-disable parking may already have put the live row into `sleeping`. The staged

finish is still the accepted authority projection and carries the worker's real result

plus its prime report, so publish it into the same parked owner map rather than dropping

it merely because the active incarnation was released while the fsync was in flight.

A failed write generation can remain queued for durable.ts retry. Emit a newer safe

pre-finish snapshot after removing the overlay so the rejected finish cannot resurrect.

## `stageFinish > info`

These are the staged authority objects themselves. A session measurement may cross the

context ceiling while the fsync is in flight; upgradeStagedFinishAtCeiling() then updates

these same objects so both the durable snapshot and the eventual tool/bridge result say

what actually committed.

## `stageFinishAgent`

Plans an explicit worker finish behind its durable acceptance barrier.

## `finishAgent`

Finishes the calling worker. An agent can only ever finish itself.

Finishing twice is one finish. This connector loses tool results, so a worker whose result
never came back simply calls again, usually with slightly different wording. Taking the
second call literally rewrote `finishedAt` and queued a *second* final report, so the
prime was told the same thing twice with no way to tell that from two genuine reports.

## `finishWorkerConversation`

App-owned terminal cleanup for a worker whose ChatGPT turn produced a settled answer.

Broker messages ride on later tool results, so a worker that simply answers and then goes
idle has no future execution point at which an explicit `agents finish` can be required.
Leaving that worker `active` permanently consumed a slot and made the UI promise a worker
was still working when its chat had plainly finished. Treat workers as one-shot jobs: the
browser's settled assistant answer releases the slot, while an explicit finish remains the
same idempotent path when the model does call it first.

Identity is the worker's logical workstream; the chat only found which worker it is.

## `stageWorkerConversationFinish`

Browser-owned counterpart to stageFinishAgent(), resolved from the worker's bound chat.

## `stageScopedWorkerConversationFinish > acknowledged`

A settled browser answer is evidence the worker got past the preceding ordinary tool

result. Those are exactly the rows the next authenticated MCP call would retire. There is

no such next call when the worker simply answers and stops, so stage their retirement with

the browser-owned finish itself. Rows offered by a finish result remain excluded for the

same lost-result retry reason as acknowledgeOffers(byFinish=true).

## `failAgent`

Ends a worker that never got off the ground, definitively.

Called by whoever owns the bootstrap once it has run out of retries or time. Before this
existed, giving up only deleted the queued command: the worker stayed `invited`, still
counted towards the worker limit, still blocked the next bootstrap, and still promised the
prime a report that could never arrive.

## `failScopedAgent`

A final answer/explicit finish is stronger evidence than a concurrent timeout/cleanup.

The callers that can legitimately race this path are themselves retryable after the

in-flight acceptance barrier settles, so never publish two incompatible terminal reports.

Only a failure that says nothing about the turn itself may be undone by the turn proving

otherwise. A tab that never opened, a worker a person cleared, and a bootstrap that ran

out of retries are all verdicts about the work; a chat that was closed is not.

A revivable failure keeps whatever the prime said to it. If the worker comes back, those

messages are still the instructions it never acknowledged; throwing them away here and

then reviving the worker would silently drop them.

## `sleepAgent`

-------------------------------------------------------------- sleep / wake

Puts a worker to sleep on evidence that it stopped working, without ending it.

The app-owned half of the lifecycle, and the reason a run can outlive any individual piece
of work. Every caller here is an observation rather than a verdict — a settled final answer,
a chat that went quiet with its tab gone, a durably quiescent turn — so none of them may
throw anything away. The conversation, the transcript, the workspace and the unacknowledged
queue all survive, because the next thing that happens to this worker is most likely the
prime waking it up in that same chat.

The context ceiling is the one thing that makes a stop final, and it is read here rather
than enforced anywhere earlier: a worker that crossed it mid-task was never interrupted, it
simply has no room left for another task once this one ends.

A finish crossing its own durable acceptance barrier is the stronger, more specific

statement about the same transition. Never publish two of them.

## `sleepWorkerConversation`

Sleeps a worker the browser proved has stopped, addressed by its own chat.

The counterpart of {@link finishWorkerConversation} for the paths that have an observation
but no result text of the worker's own.

## `retirePrimeRuns`

Ends the worker runs a retired prime chat owned.

Replacing a prime leaves its run attached to a chat no one will ever read from again, while the
replacement spawns a run of its own. On 2026-10-02 fifteen such workers (nine runs) sat idle for
up to six hours, each kept tab-mounted, until the shared renderer starved every page and no new
chat could open. Sleeping the workers and parking the run releases their tabs; their reports and
bindings stay in dormant history as for any parked run. Returns the number of workers slept.

A run follows its workstream across prime replacements and keeps the prime chat it was

started from, so the replaced chat's id alone rarely matches (2026-10-02: runs still named

a never-promoted WEB: route and a chat replaced six hours earlier). Sleeping is reversible:

the new prime can wake any worker it still needs by messaging it.

## `sleepWorker`

Sleeps a worker by slot id. Used by sweeps that already know which row they proved quiet,
and which run it is in.

## `WorkerRevival`

What the app has to do in the browser to wake one worker, and which messages ride on it.

Carries the conversation because that *is* the worker: reviving is reopening one exact
`/c/<id>` and typing into it. Carries the ids as well as the text so that acceptance can
mark exactly the messages that were typed as offered, rather than whatever happened to be
queued by the time the browser answered — a message marked offered but never delivered is
retired by the worker's next call and lost.

## `onReviveRequest`

The bridge registers here, exactly as it does for spawn bootstraps.

Registration replays whatever is already owed, for the same reason: a restart restores the
run before the bridge exists, so a worker left mid-revival has nobody to ask for a tab.

## `pendingWorkerRevivals`

Workers, in every run, whose slot is reserved and whose chat has not been typed into yet.

## `workerByIdAndConversation`

The worker bound to this exact conversation, if it is `id`, in whichever run holds it.

## `claimWorkerRevival`

Gives the browser exclusive ownership of an in-flight wake before it receives the text.

`waking + revivable=true` is the arbitration window: a late MCP call from the old server-side
turn may still prove that worker never really stopped and take it back to `active`. Once the
exact revival command has been durably redeemed, however, that same late call must not steal
the transaction after the browser already owns its payload. Reuse `revivable=false` only while
state is `waking`; every other state already gives that bit its ordinary meaning.

The bridge makes this mutation durable before returning the command body. If that barrier
fails it calls {@link rollbackWorkerRevivalClaim}, restoring the pre-claim arbitration state.

## `rollbackWorkerRevivalClaim`

Rolls back only the browser-claim marker while the wake is otherwise still untouched.

## `workerRevivalClaimed`

True only while a browser-owned wake is between durable redeem and sent/failed ACK.

## `workerRevivalDeliveredSince`

Durable evidence that a browser-owned wake already crossed its semantic send boundary.

`/commands/ack` writes the worker snapshot before it writes the bridge receipt. A crash in
between therefore restores the leased command but may restore the worker as active/sleeping
rather than `waking`. The browser must be able to retry that ACK without the bridge turning a
successful send into a terminal failure. A revival-offer stamped no earlier than this
command's owner lease is the exact broker-side evidence of that prior send; acknowledged rows
count too, because the worker may have made its next call before the browser's HTTP retry.

Backward-compatible evidence for a snapshot written between introduction of durable

revival offers and the exact command-id marker. New sends always take the exact branch.

## `planRevivalText`

The user message the extension types into a woken worker's chat.

The prime's own words, delivered the way a person would deliver them, because that is what
they are: this app is not asking the worker to go and fetch something, it is handing it the
instruction. The short parenthetical afterwards exists only because the worker's last turn
ended with it being told to stop — without it, a well-behaved worker reads a new user turn
and still believes it is finished.

A browser `sent` ACK is stronger than an ordinary MCP offer: ChatGPT already accepted

this row as a real user message in the worker chat. It remains in the queue only until

the worker's next authenticated call proves receipt, but it must never be typed again by

a later revival in the meantime. This matters especially across feature-disable parking:

an active revived worker can be put back to sleep before it makes another tool call.

## `beginRevival`

Reserves a slot for a sleeping worker and asks the browser to wake it, or refuses.

Slot reservation is the whole reason this is a state transition rather than a side effect.
Two messages to two sleeping workers arriving at once must not both see the same last free
slot, so the transition into `waking` — which {@link occupiesSlot} counts — happens here,
synchronously, before anything touches the browser.

True only for the pre-claim arbitration window. A proven tool call may still show that the

old server-side turn never stopped and take the worker active; `/commands/redeem` flips this

false durably before it returns any payload, after which the browser owns the wake instead.

## `stageQueuedWorkerRevivals`

Reserves workers that have stopped with prime work which was never offered to them.

A message sent while a worker is `detached` cannot safely be injected immediately: its
server-side turn may still be running. Once that worker is later proved stopped, however,
leaving the already-accepted message in a sleeping inbox strands it until the prime happens
to send a *second* message. This stages the missing handoff from "stopped" to "waking".

No browser side effect happens here. The caller must persist this critical revision, commit
it, and only then call requestWorkerRevivals(). That keeps the same durable-before-publish
boundary as an ordinary message-to-sleeping-worker revival.

## `stageQueuedWorkerRevivals > owners`

Without a run id every run is searched. That is safe even where an old history repeats a

worker id: the predicate below only ever wakes a worker that is itself stopped with unseen

accepted work, and each revival carries its own run id to the browser.

## `stageQueuedWorkerRevivals > hasUnseen`

Only work newer than a failed revival: that revival already tried to deliver the rest.

## `requestWorkerRevivals`

Publishes revival bootstraps for workers that are still genuinely waking.

The second half of the `message` transaction, mirroring {@link requestWorkerBootstraps}: the
broker plans and reserves first, that revision is made durable, and only then is a browser
asked to open anything. A retry after a failed disk barrier is safe because a worker that is
already awake is skipped.

## `noteWorkerRevived`

The browser proved it typed the prime's message into the worker's own chat.

That send is the delivery, so it is recorded as an *offer* rather than an acknowledgement,
on exactly the terms every other inbox offer gets: the worker's next authenticated call is
what retires those rows. Nothing here is taken on trust from the model — the conversation
the extension reports has to be the one this slot is bound to, or the revival is not this
worker's.

## `finishStoppedWorkerAtCeiling`

Permanently closes a worker that is already stopped and is now known to be at the context
ceiling. This can happen after it was first reported sleeping, or while a wake transaction
is being rolled back.

Messages never offered to the worker cannot ever be consumed once this state is terminal.
Remove those rows and tell the prime exactly what became undeliverable rather than leaving a
finished worker with a permanently nonzero inbox. Already-offered rows stay for the existing
lost-result retry semantics: they may genuinely have reached the worker.

## `primeForOwnedAgent`

Finds the prime row that owns this exact Agent object, active or dormant.

## `returnWakingWorkerToStopped`

Returns a failed/rolled-back wake to the only stopped state its current context permits.

## `failWorkerRevival`

The browser could not wake this worker, so the slot it was holding goes back.

Deliberately not a failure of the worker. Nothing was typed into its chat, its queue is
untouched and still unacknowledged, and the chat itself is exactly as reusable as it was a
moment ago — so it returns to `sleeping` and the prime can try again. The prime is told,
because it is holding a message it believes was delivered.

## `noteAgentContextTokens`

What the local session store measured this agent's own chat to be carrying.

Fed from the durable session that records this exact conversation, never from anything a
model said about itself. Monotonic within a run: a conversation's context only grows, and a
transient read of a half-rebuilt summary must not be able to un-cross the ceiling and make a
worker revivable again after the prime was told it was finished.

Crossing never stops anything. A worker in the middle of a task keeps its slot, its inbox

and its right to report; all that changes is that it can no longer be woken afterwards,

which is only decided the next time it stops.

The crossing can revoke wake authority or rewrite a staged finish projection. That is a

critical state edge, not optional telemetry: crash recovery must never resurrect the old

revivable state after this process has already measured the terminal ceiling.

## `swarmRunning`

-------------------------------------------------------- prime lifecycle

Whether any prime has an active run.

## `activeRunIds`

The incarnation ids of every active run.

## `runIsActive`

Whether this incarnation is still active. Browser commands quote the run id they were queued
for, and are authority only while it is.

## `runIdForConversation`

The run id of the active run that a conversation (prime or worker chat) belongs to.

## `swarmStateForRun`

One active run as the UI and the bridge's sweeps see it.

## `swarmTransferActive`

Whether Compact & Resume currently owns a prime binding transition — of `runId`'s prime, or of
any active run's when no id is given.

An abandoned unfrozen handover is no longer authority after its existing 10-minute TTL.

Clear it lazily here so it cannot turn into a permanent swarm lock. Frozen commits never

expire and transferExpired() already preserves that invariant.

## `primeConversationGone`

The prime chat's tab has gone.

Called by the bridge when the prime's tab reports that it closed or navigated away with no
transfer open. It used to end the run on the spot, and with one-shot workers that was right:
a swarm whose coordinator is gone has nobody to report to, and workers that keep going are
tabs writing files for a run nobody is reading.

Reusable workers change what a closed prime tab means. The run's whole value is now the
chats it has accumulated — workers that already understand the task, asleep and waiting for
the next thing to do — and the user's own loop is *the prime stops, I read something else, I
come back and give it feedback*. Closing that tab in between is a pause, not a decision, and
ending the run over it destroyed every sleeping worker in it. There is deliberately no
timeout on the pause either: a run that is worth resuming after ten minutes is worth
resuming the next morning, and any clock here would only move the same bug further out.

So the prime detaches, exactly as a worker does, and the run waits. It ends here only when
there is genuinely nothing left to come back to — no worker still working and none that
could be woken — which is the same condition the run would have ended on anyway. Otherwise
the user's escape hatch is the explicit one: Clear swarm in the app.

## `scopedPrimeConversationGone`

A handover in flight is the one case where the prime chat is *supposed* to go away.

## `scopedPrimeConversationGone > pendingPrimeReport`

A terminal worker report is still part of the run until the prime has actually received

and acknowledged it. Ending the run merely because every worker is now terminal destroys

exactly the result their terminalisation produced. A closed prime tab therefore remains a

pause while any prime inbox row is outstanding; reopening the same chat can collect it and

ordinary releaseQuiescentRun() retires the run once delivery is safe.

## `canBeRevived`

Whether the prime may wake this agent by messaging it.

## `workerConversationGone`

Detaches a bound worker when the browser reports its final tab closed.

**A closed tab is not a finished worker.** The turn belongs to OpenAI's servers, not to the
page: a worker whose chat is closed mid-task keeps thinking, keeps calling this connector,
and its calls keep arriving stamped with the same `x-request-id` workflow that
correlation.ts has already proved belongs to this exact conversation. Terminalising the
slot here was reading the browser's lifecycle as if it were the turn's — the run declared a
failure, told the prime to do that work itself, and freed a slot belonging to a worker that
was at that moment still writing files.

So the browser event is recorded as what it actually is: the view went away. The worker
keeps its slot, its binding, its inbox and its right to `finish`, and it ends only when
something says something about the *work* — a `finish`, a durably completed turn, a person
clearing the row, or {@link failSilentDetachedWorkers} once the calls stop too.

## `scopedWorkerConversationGone`

A sleeping worker's tab closing is not an event: it was not working, it holds no slot, and

the chat is reopened from its id the next time the prime wants it.

Nothing is queued for the prime here on purpose. The prime cannot act on "a tab closed",

and it is told the one thing it can act on either way: the worker's result when it

finishes, or the failure report when it goes quiet. `status` shows `detached` meanwhile.

## `AliveResult`

What one piece of first-hand liveness evidence did to the agent it names.

## `AliveResult > revived`

True only on the call that brought a given-up-on agent back.

## `AliveResult > report`

Queued for the prime when the prime had already been told this worker was gone.

## `noteAgentAlive`

First-hand liveness, and the revival it can justify.

Fed by the two things that prove a conversation still exists, and by nothing else: an MCP
call this app *proved* came from it (the request-id join), and its own page reporting to
the bridge. Both mean the same thing here, which is why there is one clock rather than a
browser one and a connector one that disagree — a worker whose tab is open is never on the
silence clock at all, because its page keeps stamping this.

Two things follow from that evidence:

  - the agent bound to that conversation was alive at this instant, which is the clock
    {@link failSilentDetachedWorkers} measures; and
  - if that agent had been given up on *because its chat went away*, this is direct
    evidence that giving up was wrong, so it is taken back.

Revival is deliberately never something a model can ask for. It is the same evidence that
routes every other call — a stored request id, or the extension's own report — arriving at
a slot that was closed underneath a turn which never stopped.

A revival can put a run one worker over the configured limit, when the prime spawned a
replacement in the meantime. That is the honest reading: the worker *is* running, the limit
governs how many chats this app will start, and refusing to recognise one that is already
working would only make its calls unattributable.

## `noteAgentAliveForWorkstream`

First-hand model/tool activity under an admitted logical workstream.

## `noteAgentAliveAgent > returned`

The prime chat is back. Whether it was closed and reopened or merely lost its extension

for a moment, the run is attended again and nothing about it is abandoned.

## `noteAgentAliveAgent > sleeping`

A sleeping worker's *page* is not evidence that it is working. Its tab stays open after

its turn settles and keeps reporting the same transcript, so waking on that would undo

every sleep the moment it happened and hand the slot straight back. A proven tool call is

different: the model in that chat is running, whatever the app decided a moment ago.

## `noteAgentAliveAgent`

A model turn can keep making connector calls after its browser tab was closed. That call

proves the server-side worker is still alive, but it does not prove a page exists again.

Keeping `detached` preserves the silence-based escape hatch for a turn whose final call is

the last thing this app ever sees; a real page observation below is what clears detachment.

A worker that was ended on the work's own evidence stays ended: its chat calling again is

a model that has not stopped, not a slot to reopen.

## `noteAgentAliveAgent > report`

Two revivals need saying, and both for the same reason: the prime was told something

about this worker that has just stopped being true, and left standing it is how the same

work gets done twice or a slot gets counted free while somebody is using it. A worker

coming back from `detached` needs nothing said — the prime was never told it had gone.

## `boundAgent`

Every agent bound to a conversation, terminal ones included. Revival has to see those.

## `boundAgentForWorkstream`

Every agent owned by a logical workstream, terminal ones included.

## `boundAgentAnywhere`

{@link boundAgent} in whichever active run holds that conversation.

## `boundAgentForWorkstreamAnywhere`

{@link boundAgentForWorkstream} in whichever active run holds that workstream.

## `activeRunForPrime`

The active run whose prime is bound to this conversation.

## `endedWorkerNotice`

The verdict an ordinary tool call from a bound worker's chat deserves, if it deserves one.

A worker that is genuinely over used to learn nothing: its slot was a tombstone, its calls
were attributed to nobody, and the file writes went through as if some unrelated chat had
made them. So the chat kept working — the one thing nobody wanted — and the user watched a
worker it had ended carry on. This is the sentence that tells it, on its own next call.

`null` for everything else, including a `detached` worker (still working, still welcome), a
revivable one (about to be revived by this very call instead) and a sleeping one — a call
from a sleeping worker's chat means it was not asleep, and {@link noteAgentAlive} has
already taken its slot back by the time this is asked.

## `sleepSilentDetachedWorkers`

Sleeps detached workers that have also stopped being seen.

The other half of "a closed tab is not a finished worker": with the tab gone, page evidence
can no longer report the turn ending, so silence is the only ending left. Nothing here is a
heartbeat lease — the clock is the last moment this app had first-hand evidence of that
conversation, and a restart restarts it rather than inheriting an unpersisted one, so a
worker is never stopped on the strength of a number that was merely never written down.

It sleeps rather than fails, which is what makes being wrong here cheap. A worker that was
quiet for six minutes and then calls again was evidently still working, and its own call
takes the slot straight back; a worker that really had stopped is exactly as reusable as one
that reported properly. Nothing is thrown away either way.

This is the one silence clock left in the broker, and it exists only because a detached
worker has no page to prove anything about its turn. An *attached* worker is never slept on
silence here: its tab can sit open reporting nothing while a long tool-free generation runs,
so freeing that slot needs durable proof that no turn is open — which lives with the session
store, in the bridge's quiescence sweep, not here.

## `transferExpired`

A frozen handover never expires: it is mid-commit, and the commit must be able to finish.

## `beginPrimeTransfer`

Notes that the app's own Compact & Resume is moving this session to a new chat.

Deliberately *not* a second one-time-token system. The single continuation transaction
lives in the session layer, which owns the durable local session and its one-time token;
the swarm binding is one of the things that transaction moves, alongside the workspace and
the recorded history. All this flag does is stop {@link primeConversationGone} from
killing the run while chat A is being replaced, which is the one moment the prime chat is
*supposed* to disappear.

## `cancelPrimeTransfer`

Abandons an open handover, so the prime stays where it is.

## `freezePrimeTransfer`

What the session layer must know *before* it starts writing, and the point of no expiry.

The commit is a fallible durable write followed by moves that have to be total, and the
swarm move is the one that used to be neither: it re-checked its own deadline inside the
total phase, so a commit that preflighted fine, then spent a second on disk, could leave
the durable session in chat B with the swarm still bound to chat A. So the decision is
taken here, once, before the write:

  `absent`      — this chat is not the prime of any run. There is nothing to move, and the
                  session rebind is free to proceed.
  `unavailable` — it *is* the prime, but no usable handover is open. The caller must refuse
                  the whole commit; a session that moved without its swarm is the split this
                  exists to prevent.
  `frozen`      — the handover is now pinned and {@link commitPrimeTransfer} will succeed
                  for this pair unless the run itself ends in the meantime, which is a
                  terminal state rather than a half-commit: there is no prime left in chat A
                  to be inconsistent with.

A freeze whose commit does not happen is released with {@link thawPrimeTransfer}, which
restarts the clock without abandoning the handover, so a retry is still possible.

## `thawPrimeTransfer`

Undoes a freeze whose commit did not happen, leaving the handover open but expiring again.

## `commitPrimeTransfer`

Moves the prime binding as part of the session rebind commit.

Called only from the commit step of the session continuation transaction, after
{@link freezePrimeTransfer} authorised it and after that transaction has proven chat B is
real and usable. Deliberately has no deadline of its own — the freeze is the deadline — so
the only way this can now decline is that the run ended entirely while the write was in
flight, and a run that no longer exists cannot be left behind in chat A.

Returns false, changing nothing, when there is no handover open from that exact
conversation, which is what stops a stray chat from inheriting a swarm.

## `conversationOwnedOutside`

No prime transfer may land on a worker conversation or another prime owner's history.

## `dormantWorkerNotice`

A stopped-but-reusable worker in dormant history is still a worker conversation, not an
ordinary chat. Kernel integration uses this to fail closed if that old tab unexpectedly calls
a local tool while another prime owns the single active execution slot.

## `workerWorkstreamsOf`

Whether a swarm worker, live or dormant, owns this logical workstream.

A worker's lifecycle (spawn, sleep, revive, finish) belongs to this module. Workstream
recovery must never drive such a row: it re-opened parked workers' chats with a
"Continue workstream … RECOVERY NOTICE" prompt, every tool there was then refused with
WORKER_SLEEPING, and the fleet accumulated dozens of near-empty chats (2026-09-27).

The workstream rows of every worker in runs, live or dormant, primed by this workstream.

## `promoteWorkerConversation`

Replace a client-only worker route once the extension proves its server conversation id.

## `failUnroutableSleepingWorkers`

A sleeping worker still on a client-only route has no chat the bridge can reopen.

## `expireSleepingWorkers`

Close stale sleepers without erasing their transcript, result, or undelivered inbox.

## `workerEndedForWorkstream`

Whether the worker behind this workstream row has ended for good: failed or finished, and not
revivable. Its row then has nothing left to open or recover.

## `hasDormantWorkerLeases`

Any dormant worker conversation remains a browser-lifecycle fence, reusable or terminal.

## `repairPrimeConversationAfterRecovery`

Recovery-only repair for the one crash ordering normal transfer cannot represent.

Compact & Resume durably moves session S from chat A to chat B before publishing the
in-memory swarm move. If the process dies between those two steps, restore intentionally
brings the swarm back without its volatile transfer flag, so {@link commitPrimeTransfer}
must (and does) refuse. Continuation recovery can nevertheless prove from its WAL plus the
durable session metadata that A→B already committed. This hook lets that recovery authority
repair the projection without inventing a new transfer.

It is deliberately not a general takeover API and is never exposed to MCP. The caller must
already have durable proof of this exact A→B transition. We additionally fail closed if B is
bound to any worker in the restored run. Repeating the same proven repair is idempotent.

## `stateForAgents`

-------------------------------------------------------------------- state

## `swarmState`

Every active run's agents, for the app's own UI. Each row carries its logical workstream, so
two primes' `worker-1` rows stay distinguishable; model-facing status is caller-scoped
instead ({@link swarmStateForCaller}).

## `swarmState > visible`

Presentation follows publication, not merely in-memory planning. A stage exists so the

immediate writer can persist exactly what is about to be accepted; surfacing that plan in

status/UI before commit would tell a concurrent caller that workers exist even if the

acceptance barrier is about to fail and roll them back.

## `liveAgentConversations`

Every chat this run currently needs a browser tab for: the prime and each worker that is
running or being woken. A sleeping or terminal worker needs none; waking one is a command,
and the command's own tab carries it until the worker is active again.

## `agentForConversation`

Reverse lookup used to file a recorded event into the right session.

## `agentForOwnedConversation`

Exact browser conversation routing for presentation/revival, active or dormant.

This deliberately does not reactivate anything and is not a command-authority lookup. A
sleeping/terminal worker keeps the same recorder identity after its active run parks, while
independently durable browser commands continue to use {@link agentForConversation} plus the
current run-id fence so old transport rows can never attach to dormant history.

## `agentInfoForOwnedConversation`

Read-only exact owner metadata for recorder/origin reconstruction across parked histories.

## `bindConversation`

Binds a worker to the ChatGPT conversation it is running in, and starts it.

This *is* the worker lifecycle transition. Called by the bridge when the extension
acknowledges the tab it opened — the one party that knows the mapping first-hand, and knows
it before the model in that tab has said anything — so by the time the worker reads its task
the app already knows which frontend presents that worker. Tool/provenance identity is still
the worker's preallocated logical workstream, which the bootstrap requires it to claim.

It can never move the prime: that binding is set once by `spawn` and moved only by an
authenticated transfer. It can never move a worker either — see
{@link bindWorkerConversation} for why one binding per slot and one slot per conversation
is an invariant rather than a preference.

## `activateWorker`

Binds a worker to its conversation and makes it active, in one indivisible step.

One step on purpose. A slot that is bound but not yet active is a state nothing can act
on and everything has to special-case: the bridge cannot tell whether its bootstrap
succeeded, `pendingWorkerSpawns` still owes it a tab, and the prime waits on a worker that
is, in every sense that matters, already running. Activation on binding is what makes
"the app opened this chat for this slot" and "this worker is running" the same fact.

Binding and activation are one durable state transition. Persisting from

bindWorkerConversation used to expose an impossible intermediate snapshot — a worker with

a conversation while still `invited`. A crash after that first snapshot made restart open

a second tab for the already-bound worker and then fail the slot when the new chat could

not steal its binding.

## `bindWorkerConversation`

The one place a worker's conversation is ever set. Exactly once, and to a free chat.

Two invariants, both load-bearing for browser routing:

  *One binding per slot.* A worker already running in a conversation stays there. Every
  later report of a different chat is either a mistake or someone else's tab. A binding is
  only re-set to the identical value, which is a no-op.

  *One slot per conversation.* A conversation already holding the prime or another live
  worker cannot be bound again, or revival/page-lifecycle events would become ambiguous.

The second check counts finished workers too. Their chats are tombstones: still readable,
never re-usable, and a new worker inheriting one would make the transcript of a worker that
is over look like the transcript of the one that replaced it.

## `bindWorkerConversation > taken`

Checked across every run: one conversation is one slot app-wide, whichever prime owns it.

## `resetSwarm`

Explicit destructive clear. Feature-off uses pauseSwarmForDisable() and preserves histories.

## `pauseSwarmForDisable`

Turns live multi-agent execution off without deleting the prime-owned worker histories.

A feature toggle is not the destructive "Clear swarm" action. Bound workers become stopped
but reusable (or terminal if their exact chat is already full); a bootstrap that never got a
conversation becomes a terminal historical row. The whole owner map then parks normally, so
stale worker tabs remain fenced while the feature is off and the same exact chats can be
resumed after re-enable/restart.

An unpublished spawn has not been accepted/launched yet, so cancel that topology transaction
first rather than preserving rows ChatGPT was never told existed.

## `ClearResult`

What a clear actually did, so the UI can say it rather than guess.

## `ClearResult > runId`

The run the cleared row was in, so only that run's browser commands are withdrawn.

## `clearAgent`

The user clearing one row in the app.

The prime *is* the run, so clearing it ends everything — there is no such thing as a run
whose prime was removed but whose workers continue. A worker is one slot: it is
terminalised, never deleted, so the row stays visible and honestly labelled as over while
its queued bootstrap is retired and the slot frees up.

Rows carry their logical workstream, and `workstreamId` says which prime's row this is. Without
it, the id has to be unambiguous across the active runs; an ambiguous row is not guessed at.

## `clearScopedAgent > reason`

Row-level clear is scoped to the active owner the row belongs to. `resetSwarm()` is the

explicit global "Clear swarm" operation and intentionally destroys every dormant owner

history too; using it here would let clearing Prime B's visible row erase parked Prime A

workers that are not even present in this renderer list.

Clearing a sleeping worker is the user saying they are done with that chat for good. It is

still a terminalisation, so it goes through failAgent like any other; what makes it worth

saying separately is that the row was not costing the run a slot.

## `RetiredWorkersSnapshot`

-------------------------------------------------------------- persistence

## `restoreRetiredWorkers`

Every still-live lease is authority state. The old `slice(-64)` matched the previous

lifetime worker-id ceiling, but histories are now intentionally unbounded; after explicit

clear a long-lived prime can retire more than 64 worker conversations at once. Dropping the

oldest rows on restart would let those still-open worker chats become ordinary callers.

## `SerializedAgent`

What survives a restart.

Agent state and unacknowledged messages are the parts that cannot be reconstructed: the
session log is the audit trail, but it does not know which messages were still in flight.
Agent authority is the persisted logical workstream id. Conversation ids are retained only
as browser-routing/lifecycle metadata for reopen, revival and presentation.

## `SwarmSnapshot > version`

7 = one active run per prime (`runs`), plus dormant histories.
6 held at most one active run in top-level fields; {@link restoreSwarm} still reads it.
Earlier snapshots are discarded because they persisted conversation ids as agent identity,
which cannot be migrated without reintroducing browser inference.

## `SwarmSnapshotV6`

The single-run shape written before runs were per prime.

## `SwarmSnapshotV6 > runId`

Top-level fields are the active incarnation; all are null/empty while only history remains.

## `snapshotSwarmIncludingUnpublished`

Snapshot used only by the explicit critical acceptance barrier.

A staged agent message has to be present in exactly the generation whose successful
immediate write publishes acceptance. It must be absent from every ordinary/debounced
generation, because those can reach disk before the immediate writer succeeds. Keeping
this helper private makes that distinction structural rather than a convention callers can
accidentally bypass.

## `buildSwarmSnapshot > agents`

Critical acceptance can race with feature-toggle parking. Staged finishes/messages still

belong to this exact agent map after it moves from `run` to dormant history, so the

immediate snapshot must carry them; ordinary/debounced snapshots must still hide them.

## `restoreSwarm`

Restores a run from disk.

Messages that were in an ordinary MCP result come back unoffered rather than delivered: the
app cannot know whether that result ever arrived, and offering one twice is the recoverable
half of that uncertainty. A browser revival is different: its `sent` ACK proves ChatGPT
accepted the prime's words as a real user message, so that row keeps its offer marker and is
acknowledgement-only after restart. An open transfer is deliberately not restored — a
handover interrupted by a restart is abandoned, and the prime stays where it was.

## `restoreSwarm > snapshot`

Version 6 kept at most one active run in top-level fields. It becomes the one entry of

version 7's `runs`, unchanged, and the next write stores it in the new shape.

## `restoreSwarm`

A dormant history can never contain a slot-holder. If disk says otherwise, choosing to

run it beside another owner or silently sleeping live work would both be guesses.

This process has been watching for exactly no time. Every `lastSeenAt` that came back

from disk predates the restart and cannot be evidence of silence since it.

## `restoreSwarm > restoredActive`

A crash can land after a run's final worker's sleeping snapshot but before the cheap parking

write. Reconstruct ownership first, then complete that lifecycle edge deterministically.

## `restoreSwarm > stranded`

A worker that was invited but whose chat was never bound needs it opened again. If the

bridge is not registered yet — at startup it is not, because the run is restored first —

this is replayed by onSpawnRequest the moment it registers.

## `migrateSwarmSnapshotV6`

Reads a version-6 snapshot as version 7: its one top-level active run becomes `runs[0]`.
