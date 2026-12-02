# Design notes: `src/main/workstreams.ts`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `(file)`

Exclusive workstream leases and their bounded recovery policy. The bridge owns delivery.

## `provisionalRoute`

ChatGPT's client-only routes (`WEB:<uuid>`, `local-chatgpt:<uuid>`), later rewritten to a server id.

## `SERVER_CONVERSATION_ID`

Same backend route grammar the paired browser extension accepts.

## `WORKSTREAM_LEASE_MS`

The controller's recovery lease: five minutes after the last admitted tool call.
Expiry never initiates recovery by itself; the steward owns that decision.

## `WORKSTREAM_HANDOFF_IDLE_MS`

Explicit, model-requested handoff is not controller recovery. A fresh ChatGPT chat
directed to continue a workstream may take it over after two minutes without a tool
call, even if the previous controller had paused auto-advancement. A tool call still
running prevents takeover regardless of age. This is a claim handoff, not a stall
diagnosis, and it never initiates a browser send on its own.

## `REVIVE_RESPONSE_MS`

How long a delivered revive gives the worker to resume before the chat is replaced.

## `ARCHIVE_ACK_TIMEOUT_MS`

Bound the extension archive ACK even when it remains connected but stops draining.

## `rowSchema > scope`

Independent recurring-task occurrences may share a repository path.

## `rowSchema > claimReleased`

A recorded terminal orchestrator turn fences its claim before the idle lease ends.
The current claimant's `done` call also sets it ([spec 005](../../../../specs/005-workstream-completion-release/spec.md)).

## `rowSchema > lastSuccessfulToolAt`

Last successful ordinary MCP call, not a claim, tool rejection, or browser turn.

## `rowSchema > lateCommandId`

The opening command whose delivery deadline passed with the row still unbound. ChatGPT
can start that chat anyway; its page then reports this id with its observations, which
is the same exact rendezvous the ACK would have been. Only the latest failed command is
kept, and only an unbound row with no newer command pending accepts it.

## `rowSchema > pendingArchives`

Exact former owner conversations whose backend archive was not acknowledged.

## `rowSchema > orphanedBootstraps`

Fresh-chat receipts that failed without a committed ACK; delivery may be ambiguous.

## `rowSchema > claimedBy`

Chats whose recorded claim line named this row, under its current lock or a retired
one. Exact evidence of which workstream a chat holds, kept across reclaims.

## `rowSchema > currentClaimant`

Only a conversation that displayed the CURRENT opaque lock. The history
in claimedBy survives lock rotation, but it is never enough to preempt a
fresh claim before that claimant has had its ordinary lease.

## `rowSchema > contextReceivedBy`

The conversation that demonstrably received the current `context`: the bind ACK of the
opening message that carried it, or the first call a carrying send started. `context` is
the steward's steering channel, so it reaches each conversation once per revision.
Re-sending it after every turn re-injected obsolete PIDs and source revisions as current
instructions (2026-10-20); never sending it to a bound chat drops the steward's redirect.

## `REMOVED_CRON_FIELDS`

Fields that a workstream row had for the cron mode. `scripts/convert-scheduled-tasks.mjs` removes them.

## `hasSchedule`

A workstream whose conversation gets scheduled messages (a same-chat task). The schedule is
its only driver: the app does not continue, revive or replace its chat here. When the
conversation takes no more messages, src/main/scheduled starts the new one.

## `restoreWorkstreams`

Headless starts MCP before restoring the broker, then starts the bridge. The second

restore is when terminal worker ownership is finally known.

A no-work turn suppresses automatic sends, not ordinary tool access.

Repair rows persisted by the earlier overrestrictive transition.

Builds before the archive-route fix left a successfully archived frontend in

conversationId while the row was already opening its replacement. This shape is

unambiguous: opening + replace-* is reachable only after archive success, so the old

route is definitively retired and must not survive restart as the current reinjection

target.

A row's currently bound conversation is, by definition, its live owner-facing

browser conversation. Older builds could add that same id to retiredConversations

during an ordinary same-chat `continue`, which made parallel calls self-fence.

Terminal agents retain their transcript in the swarm history, but their connector

claims are dead. Do not restore those claims as resumable workstreams.

## `managedWorkstreamForConversation`

Whether this exact conversation holds a workstream, which the controller manages.

## `workstreamForConversation`

Current browser route for one logical workstream, for observer/reinjection only.

## `workstreamConversation`

Current browser route for one logical workstream, when the controller knows one.

## `invalidateWorkstreamConversation`

Clears an inactive stale browser reinjection route. Backend lookup alone is
NOT allowed to retire an active workstream's browser identity: a real Sage
conversation remained unarchived in ChatGPT while an erroneous browser
invalidation cleared its active route and closed its tab. A live claimant
can only be replaced through the explicit fenced workstream lifecycle.

## `promoteWorkstreamConversation`

Promotes the current browser route when ChatGPT rewrites the same frontend tab from a
provisional WEB:<uuid> route to its stable conversation id.

This is routing state only. Logical workstream identity, opaque claim, recorder session,
workspace and activity are untouched. Exact old-route matching is the authority: a page
cannot move an unrelated workstream merely by naming a new conversation id.

## `autoAdvancingWorkstreamForCommand`

Whether this bridge command is the controller's own send for an auto-advancing
workstream. Needed for the initial fresh-chat bootstrap, before its conversation id is
known and bound back to the workstream row.

## `WorkstreamSetupResult > freesAt`

WORKSTREAM_HELD: when the holder's lease runs out, or null while a call of its is running.

## `startWorkstream`

Model-facing setup, `action=start`: register and claim a brand-new named logical
workstream on the path it declares, and issue its opaque attachment id. The path is fixed
for the life of the workstream.

## `continueWorkstream`

Model-facing setup, `action=continue`: explicitly reclaim an idle logical workstream,
including one paused for automatic scheduling, and issue a FRESH opaque attachment id.
The previous id becomes invalid immediately. A running tool call or a tool call received
within WORKSTREAM_HANDOFF_IDLE_MS refuses the claim (except a controller bootstrap in
`opening`, which must be claimable immediately, or a definitively blocked delivery).

The claim is itself a received tool call, so it starts the new holder's lease. The holder's
conversation is unknown until a generating page reports the new id from its own record
(bindWorkstreamConversation); a row reserved in `opening` keeps the replacement chat its command ACK bound.

## `continueWorkstream > result`

Setup has no browser-provenance dependency. A `blocked` row is a controller-side

delivery failure (e.g. the app-opened chat's conversation never bound); the model's own

explicit `continue` is the attach that reclaims it. Only an in-flight replacement

(`archiving`) genuinely refuses, because a distinct thread already owns the handoff.

Controller pause stops automatic scheduling, not user-directed replacement. Do not

give the former chat back its paused claim: rotate it, so that an old chat's late

tool calls cannot run alongside the explicitly instructed successor.

## `continueWorkstream > commandId`

Keep the controller's commandId only while the row is still `opening`, so a late

browser ACK can fill the conversation without rotating the issued attachment id.

## `reserveWorkstream`

Controller-opened reservation. Creates (or reuses) a logical workstream in `opening`
phase before the worker's own `workstream action=continue` attaches it. No model-facing
attachment id is issued here — the bridge never pre-claims for a future model.

## `reserveWorkstream > workspace`

A recurring task creates a fresh, independently owned workstream for every run.

## `claimedConversation`

The conversation that showed the current claim of a workstream. The claim is a secret that
only the claim's own tool result carries, so a page record that shows it names the chat that
holds the workstream. A same-chat schedule sends its messages to that conversation.

## `reserveRunWorkstream`

The identity of one scheduled run. The model in the run's chat claims it with
`workstream action=continue` at once. Nothing drives this row: it has no command and no
action, so no sweep sends, revives or replaces a chat for it (src/main/scheduled).

## `endRunWorkstream`

Removes the identity of a scheduled run that ended. Its recording stays in the session
store. A call that is still in flight under the identity must settle first.

## `admitWorkstreamCall`

Re-attachment fenced the former opaque claim. Execution waits for calls already

admitted under retired claim ids to settle; their retained terminal sessions pass to

this claim, which inherits the running work instead of relaunching it.

## `admitWorkstreamCall > pendingReplacementBind`

A replacement chat can begin executing before the browser ACK that names the concrete

conversation reaches the bridge. `continueWorkstream()` deliberately carries the

opening command id across that race while clearing its action id; keep that one marker

alive until bindWorkstreamReplacement() consumes the ACK. Clearing it on the first

ordinary call strands the row on the archived conversation, so the replacement's turn

boundaries can never auto-advance it and the controller eventually revives the wrong

chat. Recovery/advance commands still have an action id and are cancelled normally.

## `noteSuccessfulWorkstreamTool`

A returned, successful ordinary connector call is evidence of execution; a
workstream claim, rejected tool, or model turn completion is not. Automatic
continuation needs one durable witness per advanced turn.

The exact claim check prevents a late result from a retired chat from making
its successor's otherwise-empty turn appear productive.

## `workstreamForSession`

The logical workstream whose recorder session this is, or null for an ordinary chat.

## `workstreamRecordingSession`

Recorder session durably owned by one logical workstream, independent of browser routing.

## `setWorkstreamRecordingSession`

Installs the recorder session for a logical workstream exactly once.

A browser conversation may come and go; this id is the durable grouping thread for the
workstream's model/tool history. Refuse sharing one recorder session between logical
workstreams rather than silently merging provenance.

## `repairMissingWorkstreamRecordingSession`

Repair a workstream's recorder pointer only after its old session is provably absent.

A missing on-disk recorder must not cause every subsequent tool call to be dropped
forever. Never silently overwrite a readable older session, and never share a new
session between workstreams. The recorder retains the missing id in the recovered
session's title, so this continuity break is explicit instead of fabricated history.
The exact old-id comparison is a CAS against concurrent repairs or chat claims.

Metadata recovery and journal reconstruction are the session owner's decision;

only when it returns no session may this pointer be replaced.

## `bindWorkstreamConversation`

Binds an execution lineage to the one chat whose ChatGPT record holds its current lock. The lock is
a 256-bit secret that only the claim's own tool result carries, so the match is exact. A
chat holds one execution; a binding may not displace a simultaneously admitted peer of the same named workstream.

## `bindWorkstreamConversation > claimed`

Only the CURRENT lock is an ownership claim. A historical assistant

message can be re-rendered after a newer chat has reclaimed the same

workstream. Letting that retired lock reorder claimedBy used to mark the

real latest claimant retired and made the watchdog replace its chat.

## `bindWorkstreamConversation > bound`

The exact current lock, not historical claimedBy membership, permits

terminality probes to bypass the ordinary lease. Persist this even if

the browser route was already bound before the claim line rendered.

Reclaiming a workstream from a formerly recorded chat MUST move it

back to the tail. Membership alone does not express claim order.

A new chat claiming the workstream is a prime change whichever path opened it.

A reclaimed frontend is no longer an eligible cleanup target.

## `scheduleWorkstreamAfterTurn`

Turns a freshly observed managed turn boundary into the next controller action.
Completed work advances immediately. An observed abnormal end recovers immediately.
An outcome that only says the page lost sight of the turn changes nothing: the lease,
renewed by received tool calls alone, decides whether the holder stalled.

## `scheduleWorkstreamAfterTurn > row`

A live model can resume a controller-unbound row with its retained

claim, perform real work, and complete a turn without emitting the

NEW claim line. The old line identifies its last recorded claimant

but cannot bind the newly rotated lock. At that exact terminal

boundary, restore routing only for the sole unretired claimant of

an active row with a recently admitted workstream tool call.

Otherwise the tab reaper closes the completed chat as unmanaged

and the controller never advances its next turn.

Recovery can already be queued when ChatGPT reports that this

conversation has exhausted its length. The authoritative failed

turn must still retire the terminal holder immediately; otherwise

a successor unnecessarily waits for its old five-minute lease.

The advance may have reached ChatGPT but its turn can end before

the new worker makes a Core call.  Ignoring that terminal result

strands the row in `advancing` with a committed command forever.

## `scheduleWorkstreamAfterTurn > awaitingReplacementReceipt`

A replacement can claim its workstream, run its first tools and finish

the turn before Chrome acknowledges the opening send. The claim moved

opening -> active, leaving commandId with no actionId as the exact ACK

rendezvous. An old claimant's late turn must NEVER rebind that unbound

row while its successor's opening command is still awaiting receipt.

## `scheduleWorkstreamAfterTurn`

The unbound last claimant was authenticated by its existing claim-line

provenance plus fresh Core tool execution; it is not a new worker claim.

Restore only its browser route, leaving the opaque lock and lease intact.

A real terminal turn frees the next scheduled tick. A call still executing

retains its claim until it settles (and the ordinary idle lease then applies).

## `scheduleWorkstreamAfterTurn > noSuccessfulCall`

In an auto-driven code workstream, a completed *model turn* is not proof

that any tool ran. The research incident emitted 88 such completions

while all actual reads had failed. The old active→advancing loop accepted

those completed turns indefinitely. Only a successful ordinary call since

the preceding turn boundary authorizes another automatic continuation.

Keep the tool claim active for an owner/steward correction. It must not

archive, revoke execution, or manufacture further automatic messages.

## `scheduleWorkstreamAfterTurn`

This command is still the browser's property until its exact receipt.

Clearing it here made workstreamCommandCurrent() revoke a successfully

typed fresh-chat bootstrap and close the new chat as "superseded".

ChatGPT explicitly rejected this *conversation*, not just this turn. Reviving

it returns to the same exhausted context and can repeat forever while ordinary

Core calls keep the workstream claim healthy. Enter the existing fenced

archive/replace state machine instead, once no tool call is in flight.

## `observeWorkstreamTerminalError`

ChatGPT's own conversation SSE reported a typed terminal error. Unlike a
rendered turn_end, this also arrives when the backend rejected the request
before the page ever mounted a generation. The exact conversation route must
be the CURRENT binding. A retained historical claimant is insufficient: a
successor's new opaque lock may be issued before its own browser route binds,
and a delayed error from the previous chat must never fence that new claim.

The old model cannot be sent another request, but already-admitted

connector calls must still settle before its opaque claim is fenced.

## `pauseWorkstream > paused`

The steward controls worker pauses. Subjecting its own chat to the worker pause

boundary leaves it unable to run the tick that would resume the fleet.

A paused stream's swarm workers stop with it. Pausing only the prime row left 23

math-notes-ipad worker rows active for up to 86 hours after the owner paused that

stream (found 2026-10-09).

## `retireWorkstream`

Retire an abandoned logical workstream after its owner has stopped it. Recordings and
broker history stay in their own stores; only this connector claim is removed.

## `resumeWorkstream > resumed`

Resume the existing holder without inventing activity or interpreting an intentional

wait as a failed conversation. Older controllers persisted timer-only diagnoses.

## `replaceWorkstream`

Script-owned hard recovery: fence the current owner and enter the same archive/replacement
path used after automatic revival exhaustion. This exists so an external steward can replace
a demonstrably dead workstream without reproducing the bridge's private state machine.

A row whose chat never bound (opened by `just new`, so the app never saw it acknowledge)

has no chat to archive and no holder recovery can find. An explicit replace is the

steward's decision that no other chat holds it, so open a fresh one directly; automatic

recovery still blocks instead (2026-10-09: lean-cas-dsl stuck conversation_unbound).

The steward may replace an unclaimed advance after verifying the old

conversation has ended; the stranded command is not a surviving holder.

## `recoverWorkstreamNow`

A browser-binding failure can block a still-unarchived original

conversation. Only an independently verified exact claimant may

recover that state; an ordinary unverified recovery still refuses.

## `recoverWorkstreamNow > conversation`

Explicit steward recovery is also needed after an automation-owned chat has

claimed this workstream without a live page to rebind the browser route.

A previously observed claim line identifies the exact chat to revive. Do

not guess an earlier claimant or revive a retired/provisional conversation

without independent account-level evidence of the exact unarchived chat.

One erroneous browser invalidation retired an actually live Sage route;

a locally authorized steward must be able to recover that same chat

without manufacturing another replacement.

## `prepareArchivedWorkstreamRecovery`

The authenticated browser found the latest claimant, but the conversation
is archived. Reserve restoration without claiming that an ordinary tool
executed or prematurely opening a replacement. The browser must unarchive
and verify the exact chat, then submit its normal verified recovery.

The persisted lastActivity is a compare-and-swap generation: any intervening
model claim or ordinary MCP call invalidates a stale restoration receipt.

## `terminalizeUnboundWorkstreamClaimant`

An authenticated backend history GET identified a terminal conversation
without ever loading the ChatGPT page or producing a turn_end. The explicit
machine error is sufficient to rule out another same-chat send; absence of
a browser route, age, or an archived flag alone is never sufficient.

A successor can rotate the lock before its claim line is visible.

The old claimant remains in claimedBy, but cannot authorize early

retirement of the successor's brand-new lease.

The next scheduled steward tick may acquire immediately, regardless

of the old lease; it never needs another send to a terminal chat.

## `FRESH_CHAT_ORIENTATION`

A fresh chat has no conversational memory, but a replacement workstream already has a durable

brief/handoff. Forcing every replacement to reread AGENTS.md + TODO from the top recreated the

exact setup loop the controller is supposed to prevent: a worker could spend successive fresh

turns rebuilding state instead of resuming implementation. The durable workstream context names

the inherited unit and any repository-specific continuity surface; start there and read only the

repository sections needed for the concrete edit. A genuinely new workstream's context remains

responsible for asking for full orientation when that is actually necessary.

## `workstreamPrompt`

The message the controller sends for one action. `connector` is the name the owner gave
this app's connector in ChatGPT, so a chat that has several connectors calls this one.
A bound chat is the proven holder of the lock and is handed it again; a fresh chat claims
the workstream itself.

## `nextWorkstreamActions`

Persistent action intent is written before delivery. The action id is its idempotency key.

A schedule is the only driver of the chat that it sends to. Never infer

continuation, recovery or fresh-chat replacement from its turn boundary.

The system cron scheduler owns the one initial send for each task-run

workstream. The ordinary controller must not independently bootstrap

another ChatGPT chat for the same occurrence.

Swarm workers are driven by agents.ts alone (see workerOwnsWorkstream).

An archive is performed by the extension, which is offered none while auto-continuation

is off (GET /workstreams/archive), so a row already parked there would never leave it.

Return it to `recovering` with its attempts intact; switching the owner's flag back on

re-enters the same archive on the next sweep.

Older builds permanently blocked an auto-advancing replacement when the fresh-chat

send itself expired. `commandId` still being present distinguishes that case from an

archive failure (which clears it), while attempts===3 and an existing conversation

distinguish it from an initial bootstrap. Repair that durable state in place so an

newer controller immediately resumes the already-archived logical workstream.

That conversation is the already-archived frontend, not a delivered replacement.

Older builds made every failed archive terminal, which is how the fleet stopped on

WEB:<uuid> routes the extension refused to archive. That shape (revival exhausted, old

route still current, no command) is reachable only from a failed archive. Re-enter the

same fenced archive; finishWorkstreamArchive() now opens the replacement either way.

Upgrade legacy archive transactions with no deadline exactly once; subsequent

sweeps must not renew this durable deadline, even across daemon restarts.

A revive in flight is judged by its own outcome, never by a timer racing its delivery:

the command's deadline bounds the wait, a failed or lost command releases the row

immediately, and a delivered one starts the response window below.

Every reclaim clears the binding, and a slept or chat_error page rarely stores the new

claim line, so an unbound row usually still has exact evidence of its holder: the last

chat whose recorded claim line named it. Revive that chat rather than block (2026-10-02:

new-qual-site and math-notes-ipad both blocked as unbound with their holders recorded).

The holder's chat was never found, so there is no chat to revive. A fresh chat would

be a second holder of work the first may still be doing: stop and say so.

A WEB:<uuid> route is a send ChatGPT had not accepted when it was bound, and it was

never promoted to a server conversation. There is nothing to revive (reopening the

route lands on an empty page) and nothing to archive (the backend rejects the id):

retire it and open the replacement directly.

With auto-continuation off nothing delivers a revive or performs an archive, so

escalating would spend the attempts on sends that are dropped and then park the row in

an `archiving` no browser action will ever finish, where the chat's own `continue` is

refused. The row stays `recovering`: the steward's signal, and still attachable.

Under a usage-limit hold the bridge delivers no revive (chatgpt-limits.ts), so an

attempt spent now is a revive never sent. 2026-10-02 23:50: strike 2 held sends for 30

minutes, and the throttled chats of all three streams ran out of attempts undelivered and

were archived for fresh chats, which the same throttling then kept from opening. The row

waits in `recovering` with its pending revive, which goes out when the hold lifts.

Terminal context exhaustion or exhausted revives must not archive a

chat while a connector call accepted under its claim is still running.

An opening row whose replacement chat already bound has been delivered; it waits for

that chat's `continue` (or the lease above), never for another fresh chat.

## `claimedWorkstreamOf`

The workstream a chat last claimed by a recorded claim line, or null without that evidence.

## `releaseFailedWorkstreamDelivery`

A controller send reached a terminal delivery failure before ChatGPT could start the
intended turn. Do not spend the remainder of that attempt's model-response backoff on a
command that can no longer make progress: release the dead command and make recovery
eligible to retry delivery to the SAME conversation. One failed delivery
never proves the old chat is unusable; two failures acknowledged by an
actual page for that exact chat can authorize a bounded replacement.
An expired *unredeemed* send instead proves the browser command was not
delivered, not that the chat is terminal. Preserve same-chat recovery.
A missing/lost receipt is ambiguous, not another browser failure.

Both independent commands were redeemed by a browser document and

acknowledged as failed to submit. They did not start a model turn,

so do not miscount them as failed model revives.

First failed page delivery gets one independent retry. A missing

receipt or transport ambiguity does not accumulate terminal evidence.

## `noteWorkstreamRecoveryDelivered`

A revive message reached the stalled chat. The worker now has REVIVE_RESPONSE_MS from that
moment to make an ordinary claimed call (which reactivates the row); silence past it is the
failed revival that escalates to archive-and-replace.

The revive was delivered. Its action is complete; only the response

deadline remains. Leaving actionId set makes nextWorkstreamActions() return

the same row on the very next sweep and queues another stop-first send,

interrupting the newly restarted ChatGPT turn before it can re-attach.

## `retryFailedWorkstreamReplacementDelivery`

Replacement-chat delivery failed after the old owner had already been archived. The
archive transaction is complete at this point, so blocking the logical workstream would
make a transient browser/open-chat failure terminal. Keep the same replacement action
identity, release only the failed command, and let the next sweep issue a fresh command.

## `queueFailedBootstrapArchive`

A fresh-chat command may create a server conversation before its bootstrap
ACK is committed. Only the exact failed command receipt may identify this
candidate, never a timer or a guessed chat title. A failed receipt is NOT
proof that the message never arrived: cleanup must wait until a distinct
successor has bound the workstream, or it could archive the actual worker.

A failed send ACK is ambiguous. Do NOT mark the candidate retired yet:

the extension's retired-tab reaper otherwise closes a chat that might

still be starting legitimate work. Wait for a distinct successor.

## `retireReplacedPrimeRuns`

Sleeps the worker runs of a workstream whose prime chat was just replaced, and says so.

## `finishWorkstreamArchive`

Archiving is browser hygiene, not the fence. The old frontend lost admission when this row

left active/recovering, and the replacement's `continue` rotates the claim it holds. A

failed ChatGPT archive therefore must never strand the logical workstream: retire the old

route (the retired-tab sweep closes it) and open the replacement either way.

An unconfirmed archive is visible as a diagnostic, not reported as a successful

browser mutation. It does not prevent replacement or an explicit model reclaim.

A timeout/absent extension may have left the ChatGPT backend conversation

unarchived. Persist an exact cleanup obligation *before* releasing the old

route. The replacement must not wait for this unrelated browser hygiene,

but the obligation survives every replacement/daemon restart.

The old frontend stops being a valid reinjection route here. Do not keep it as

"current" while the replacement bootstrap is still opening: if that fresh bootstrap

fails, or an independently running claimant renews the logical workstream before the

ACK arrives, retaining the old id would later make recovery revive/archive the wrong

frontend. The replacement ACK installs the next route in bindWorkstreamReplacement().

## `pendingWorkstreamArchives`

Only formerly owned, unconfirmed archives; never infer targets from titles or age.

Both former owners and failed fresh-chat ACKs require a *different bound

successor*. "Terminal failure" is an ACK observation, not proof that the

ChatGPT page never sent a message; an orphan candidate must not be

archived while it could still be the sole live implementation chat.

## `acknowledgeWorkstreamArchiveCleanup`

Browser ACK after a verified backend archive (or an authoritative 404).

## `WorkstreamReplacementBinding`

Records which concrete ChatGPT conversation the controller opened for a reserved
(`opening`) workstream. This is observation/orchestration state only: it must never
rotate the issued model-facing workstream_id, and it never counts as model attachment —
the worker's own `workstream action=continue` is what activates the row.

## `bindWorkstreamReplacement > row`

A failed opening command whose chat ChatGPT started anyway (see `lateCommandId`).

## `bindWorkstreamReplacement`

This may precede the command's durable receipt: an extension observation can

identify the chat before /commands/ack finishes. Retain commandId so the still-live

bootstrap remains valid if the model has already claimed the workstream and cleared

actionId. Otherwise the bridge drops the send as superseded and closes its live tab.

The receipt-completion transition below is the only writer that clears this marker.

## `completeWorkstreamReplacementReceipt`

Finish binding a replacement only AFTER its send receipt was durably committed.

The browser can report the new conversation and the model can reclaim its workstream
while the original send is still awaiting acknowledgement. Clearing the pending command
at either earlier boundary is incorrect: the command and its tab still belong to this
live chat. Match both the exact command and conversation before clearing its rendezvous.
A crash between command-receipt persistence and this row save is replayed by the bridge's
receipt reconciliation. A stale acknowledgment from a superseded command cannot mutate
another claimant's workstream.

## `completeWorkstreamReplacementReceipt > row`

Its first turn may have already completed while Chrome was

committing the send receipt. The queued advance still belongs

to this same chat; clearing this exact old command admits it.

## `releaseFailedWorkstreamReplacementBind`

Releases the late-ACK rendezvous after its browser command became impossible.

A replacement model can attach while the browser is still waiting to ACK the concrete
conversation id.  That intentionally leaves an active row with commandId set and actionId
cleared.  If the browser command later fails (or disappears across restart before producing
any receipt), no future ACK can consume that marker.  Clear only that marker; liveness and
recovery remain governed by the ordinary workstream lease.

## `releaseUnredeemedBlockedBootstrap`

A replacement/opening command failed before ANY page redeemed it. When the
durable row already has an exact historical claimant and the blocked row
has no bound successor, the failed command does not prove the old chat is
dead. Clear only that impossible bootstrap rendezvous, and let the browser
verify/resume the original claimant before requesting another replacement.

A missing receipt or a receipt with a page client is ambiguous and never
authorizes this transition. A newer claim and an in-flight tool both fence
the old candidate through the usual row predicates.

## `reopenUnsentWorkstreamReplacement`

Reopen the existing replacement transaction after a *proved unsuccessful* bootstrap.

A model can claim an `opening` workstream before the browser's send acknowledges,
leaving `active + commandId + actionId=null`. If the browser then reports a terminal
failure and no conversation was ever bound, there is no chat to continue. Leaving this
row `active` with no command invents a worker and strands the logical workstream.

Restore `opening` using the current claim and retain the failed command id for one
controller sweep. Its durable receipt then takes the existing `opening` retry/backoff
path. No replacement is reported as created, and an absent/ambiguous receipt cannot
authorize this transition.


## Named capacity and execution references

Capacity is owner-declared on the primary row; extra rows reference that durable
name and retain separate execution identifiers. This extends the existing
invocation state machine instead of keeping parallel claim and recovery ledgers.
The row id is the unit of in-flight accounting, terminal ownership transfer,
recording, conversation binding and controller delivery. Group selection and
claim rotation happen in the same serialized durable transition. A new slot
does not inherit the primary's recording or outstanding command. A stable
execution reference disambiguates recovery/bootstraps from name-based capacity
admission without adding any MCP schema fields. The local bridge projects
capacity and active count from the same group and rejects a capacity reduction
that would evict a live claim.
