# Design notes: `src/main/session/recorder.ts`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `(file)`

The bridge between what happens and what is stored.

Two sources feed it. The MCP server reports every tool call with the exact arguments
and result. The Chrome extension reports canonical ChatGPT message observations, turn
lifecycle, visible page-native activity, errors, and request-id evidence.

Ordinary connector tool ownership is established before this recorder runs: the model
explicitly claimed a logical workstream and supplied its opaque current claim id on the
call. That logical workstream selects the durable recording thread. Browser conversation
ids/request ids remain useful page/turn metadata and for legacy/non-workstream surfaces,
but they do not choose the owner of a claimed ordinary call.

## `LiveConversation > turnStartedAt`

Durable local turn lifecycle. Presentation/recovery state first; since the 2026-09
headerless connector platform it is also the evidence behind the honestly-labeled
`temporal_unique` degraded attribution tier (see inferDegradedCaller) — never behind
anything presented as exact request-id ownership.

## `LiveConversation > openTurns`

Turns this session's log started and has not ended.

Only these may be closed by the reload-recovery path. A cold page reports a final
assistant message tagged with whatever turn id it can read, and those ids are reused
turn after turn, so trusting the id alone let a reload append a second completion for
a turn that ended long before. Seeded from the log at pickup, so it is right after an
app restart and not only for a page that stayed open.

## `LiveConversation > knownTurnStarts`

Every local turn boundary already made durable, so at-least-once browser replay is idempotent.

## `LiveConversation > pageTools`

Visible ChatGPT-native activity rows, updated by the page's stable row identity.

## `LiveConversation > lastContactAt`

When this conversation's page last proved it still has a live observer — any
observation batch or /activity poll. A live content script polls at worst about once
a minute even from a throttled background tab, so a mid-turn conversation whose
observer has been silent for several minutes has *lost* its observer (tab discarded,
page frozen, isolated world orphaned) and its open turn is a stale claim, not
evidence. See closeStaleObserverTurns().

## `LiveConversation > restoredWithoutContactAt`

Starts the ordinary observer-silence window on pickup, before any page reports.

## `LiveConversation > observerLostAt`

When this conversation's open turn was closed by the app with `observer_lost`, or
null. While set (and inside OBSERVER_LOST_UNCERTAINTY_MS) the conversation is
*possibly still generating*: the closure was never observed on the page, so ChatGPT's
server turn may be running with nobody watching. soleGeneratingConversation() fails
closed on that ambiguity — an unobserved closure must never manufacture a temporally
unique moment for some other chat. Cleared by fresh page lifecycle evidence.

## `LiveConversation > quiescentSince`

When this conversation was last *observed* to have no turn running, or null if this app
has never seen one of its turns end.

ChatGPT issues connector tool calls only from inside a turn, so a conversation that was
observably quiescent at the moment a call arrived cannot be that call's origin. That is
the fact `mayOwnUnattributedCall()` needs, and nothing else in the recorder held it: the
live entry says whether a turn is open *now*, which cannot answer a question about a
call that arrived four minutes ago.

Set only from observed ends (`turn_end`, or a completion recovered from a final
assistant message). An `observer_lost` closure is deliberately *not* quiescence — the
page stopped watching, ChatGPT did not stop generating — so it leaves this null and the
uncertainty ceiling accounts for the conversation instead.

## `OBSERVER_SILENCE_MS`

How long a mid-turn conversation may go without any page contact before its open turn
is closed as `observer_lost`. A live recorder in the most throttled background tab
still reaches the app about once a minute (`HIDDEN_ACTIVITY_MS` doubled by Chrome's
intensive timer throttling), so five minutes of silence is several missed cycles —
an observer that is gone, not slow. Generous enough that a laptop suspend/resume
blip does not close a genuinely watched turn.

## `OBSERVER_LOST_UNCERTAINTY_MS`

How long after an unobserved closure (`observer_lost`, or a tab that detached while
generating) the conversation is still treated as possibly generating for temporal
uniqueness. The server-side turn nobody was watching can keep running; the longest
such turn measured live ran about fifteen minutes. Past this ceiling the claim
"that old turn is still running" stops being plausible and unique-moment learning
resumes. This bounds how long one lost tab can suppress fleet-wide key binding; it
never attributes anything by itself.

## `detachedWhileGenerating`

Conversations whose page detached (tab closed / navigated away) while a turn was open,
by detach time. closeConversation() deletes the live map entry, so this is the only
memory that such a conversation may still be generating server-side — consulted by
soleGeneratingConversation() with the same uncertainty ceiling. Bounded and pruned.

## `ProgressRecord > seq`

Seq of the first record written for this item — where every reader positions it.

## `ProgressRecord > time`

And the time it was first seen, for the same reason.

## `ProgressRecord > updatedAt`

Most recent observation of this logical item, used only to validate a re-parent alias.

## `ProgressRecord > turnId`

The turn it belongs to, so a re-stamp is only ever matched within its own turn.

## `sessionInitializations`

One full first-sight initialization per ChatGPT conversation at a time.

## `pendingOrigins`

conversationId → what this app opened that chat for, until the session exists.

The extension reports the conversation it just typed a bootstrap into before the page
has told the app anything about that conversation, so the origin routinely arrives
first. Holding it here is what lets the session be named correctly at creation rather
than being created under the bootstrap prompt and renamed a moment later.

## `unattributedSessionId`

Calls whose exact request id never resolves to a conversation are stored here.

## `REOPEN_NOTICE_MS`

How long a session must have been closed before its return is worth a log line.

Reloads, back/forward-cache round-trips and short disconnects all close and reopen a
session; only an absence long enough that the user might have gone and done something
else is news. The reopen itself always happens — this is purely about what is said.

## `sessionForConversation`

------------------------------------------------------------- sessions

The session a conversation writes to, created on first sight.

First sight can race: two extension batches, or an extension batch and another recorder
path, may reach a conversation before either has installed its live map entry. Sharing the
whole initialization promise prevents both callers from independently passing the disk
lookup and creating two durable sessions for the same chat.

A caller that arrived while initialization was in flight may carry evidence the first

caller did not yet have: command origin or the first authored user title. Apply both

after the shared initialization rather than dropping the later evidence.

noteChatOrigin() can race the find/create window too. Its pending entry is authoritative

and must be stamped before this first caller returns even if it arrived after the

initializer sampled pendingOrigins.

## `restoreRecordedConversation`

Reattaches an already-recorded ChatGPT conversation after process-memory loss.

A browser `/activity` poll is first-hand evidence that the page is open, but it must not
create a brand-new session for a conversation this app has never recorded. Check durable
history first, then use the ordinary reopen path so live turn/session state is rebuilt from
the existing log exactly as if the page had just reported an observation.

Browser requests are held until bridge recovery finishes. Rebuild only a

durably open turn so the scheduler cannot open its next send prematurely.

## `RESUME_COMMIT_SETTLE_MS`

How long to let a resume's commit land before recording a conversation it may be about to
claim. Generous next to the milliseconds a commit actually takes, and bounded because a
commit that never lands must not stop the chat being recorded at all.

## `initializeSessionForConversation > routedWorkstream`

Managed workstreams are grouped by the model-claimed logical workstream, never by

ChatGPT conversation identity. The controller's conversation binding is only the current

frontend route: use it to attach page observations to the already-owned workstream session.

## `initializeSessionForConversation > known`

Reuse a session already recorded for this conversation, so closing and reopening

the tab continues the same history instead of fragmenting it.

## `initializeSessionForConversation`

A compaction is opening its replacement chat right now, and this unknown conversation

may be it. Creating a session here is what breaks the move: the commit that follows

finds its own destination owned by a session it has never heard of and refuses to

rebind. Waiting is cheap and lossless — the commit is already in flight and takes

milliseconds, after which this conversation resolves to the session that was moved

onto it and the batch that triggered this is recorded in the right place. See

resume-gate.ts for what this cost the session it was written for.

## `initializeSessionForConversation > origin`

A chat this app opened is named for the command that opened it. The alternative —

the first thing said in the chat — is this app's own bootstrap prompt.

## `initializeSessionForConversation`

Reopening a chat that was closed earlier makes its session live again. Appending

to a session still stamped with an end time left the UI showing a finished session

that was visibly still growing.

Only worth saying when the session was actually away. A reload, a bfcache

round-trip or a brief disconnect closes and reopens within seconds and changes

nothing the user could act on; announcing each one filled the Activity log with

ten identical lines in seventy seconds across five tabs.

`storedHistory()` can take long enough for Compact & Resume to durably move this exact

session from chat A to chat B while first-sight initialisation of A is still in flight.

The lookup at the top of this function is therefore no longer authority after that await.

Re-check the session itself immediately before publishing the live map and returning its

id. If durable metadata no longer names A, this stale initializer must publish nothing and

return nothing; a later observation from A can then take the normal "new session" path

rather than resurrecting the moved session behind B's back.

## `initializeSessionForConversation > turnStartedAt`

A running turn survives an app/content-script restart. The durable log is the only

component that can still know the old document's generation id, so restore it here

and let /activity hand it back to the replacement content script.

## `initializeSessionForConversation > lastContactAt`

Being restored is itself contact: something (an observation, an /activity poll) is

touching this conversation right now. The observer-silence clock starts here, so a

restored-but-never-revisited open turn from hours ago still closes after the normal

silence window rather than instantly on pickup.

## `initializeSessionForConversation > quiescentSince`

A restored conversation whose durable history ends on an observed turn end is

quiescent as of pickup. Everything else — a restored open turn, or a chat with no

recorded lifecycle at all — stays null, which charges it conservatively until this

process sees one of its turns finish for itself.

## `initializeSessionForConversation > current`

There are two awaited metadata niceties above. A rebind that starts after the pre-publish

check can therefore still commit before this initializer returns. Re-check once more and

retract only our own stale A→S publication if durable ownership moved in that window.

No await follows this check before return, so a caller can never receive S from an

initializer that has already observed S belonging to B.

## `promoteGenericTitle`

Fills in the title of a session that had to be created before ChatGPT exposed its first
authored user message.

The exact default string is the proof that nobody has named this session yet. Any app
origin or any other title, including a manual rename, is authoritative and is left alone.

## `promoteConversationTitle`

Prefer ChatGPT's generated human title over either the generic placeholder or the
temporary first-user-message fallback, without overwriting an origin or manual rename.
The fallback is reconstructed from the durable first user event, so this remains correct
across app restarts instead of depending on an in-memory "auto titled" flag.

## `noteChatOrigin`

Records that this app opened a chat, so the session can be named for the work rather
than for the bootstrap prompt.

Called from the bridge the moment the extension acknowledges having typed a command
into a fresh tab — the only point at which the queued command and the conversation it
became are both known.

No session yet is the common case: the ack beats the page's first observation.

sessionForConversation picks the origin up out of pendingOrigins when it creates one.

## `titleForOrigin`

The name for a chat this app opened, taking a resume's name from its source.

## `applyOrigin`

Stamps a pending origin onto an existing session, once.

Already stamped: a worker's bootstrap can be acknowledged more than once, and a

second stamp would rename a session that has since become the user's to name.

## `StoredHistory`

What a session's own log already says, for a conversation being picked up again.

## `StoredHistory > openTurns`

Turns this log started and never ended — the only ones a recovery may close.

## `StoredHistory > knownTurnStarts`

Every durable turn start, including starts whose turn has already ended.

## `StoredHistory > knownTurnEnds`

Every durable turn end, used to make at-least-once browser replay idempotent.

## `StoredHistory > activeTurnId`

Newest still-open local generation, so a reloaded page can adopt it after app restart.

## `StoredHistory > activeTurnStartedAt`

Durable start time of activeTurnId.

## `StoredHistory > pageTools`

Latest stable ChatGPT-native activity row by website thought/message identity.

## `storedHistory`

Reads what a session already contains.

Read once when a conversation is picked up again, so both de-duplication and turn
recovery survive an app restart rather than only a page that was never reloaded.

The open-turn ledger is what stops a reload from resurrecting a finished turn. A cold
page reports a final assistant message carrying whatever turn id the page has, and
those ids are reused; without knowing which turns this log actually left open, the
recovery path appended a second completion for a turn that had ended many turns ago.

An `observer_lost` end is an unobserved closure and deliberately keeps the turn

recoverable — the same supersede rule the live projection applies (see

closeStaleObserverTurns/closeConversation, which keep such turns in `openTurns`

and out of `knownTurnEnds`). Rebuilding used to close them here, which lost only

a nicety while every closure was accidental; the sleep/wake architecture made it

load-bearing: a slept conversation's tab detaches *by design* mid-turn, and the

woken (or restarted) app must still let the remounted page's recovered final

assistant message close that turn as `completed`. A later observed end for the

same turn still lands normally and closes it here on the next rebuild.

## `activeSessionId`

The session the UI opens by default: whatever was written to most recently.

## `sessionIdForConversation`

The live recorded session owned by one concrete ChatGPT conversation.

## `unattributedSession`

The unattributed stream, when one has been created. Shown as its own row in the UI.

## `liveConversations`

`activeTurnId` is the generation id of the turn this conversation currently has open, or
null. It exists so a reloaded content script can adopt the turn it is standing in the
middle of instead of minting a second one.

The extension's turn ids are `g-<run>-<epoch>-<n>`, where `<run>` is a namespace random
per *document*. That is what makes them unique, and it is also why a reload cannot
reconstruct one: the old document's namespace died with it. So the new document sees a
stop button, believes it is watching a turn nobody has reported, and opens another —
splitting one assistant run across two local lifecycle generations. This app holds the
durable half of that lifecycle identity, so this is where it has to come from.

## `lastStored`

When this conversation's recording last actually changed, and what changed it.

Deliberately not `meta.updatedAt` and deliberately not an event's own `time`. The former
moves on any observation of the chat including the recorder's own polling, and the latter
is frozen at first sight for a canonical message — a streaming answer revises the same
row for minutes without its `time` ever moving, which is why `just chats` calls a chat
writing a long final answer "stalled". This clock is the one honest thing in between: it
advances exactly when an observation was durably *stored*, streaming revisions included,
and does not advance when the page is merely alive and polling.

Bounded because a conversation entry can outlive its tab. Only the newest few hundred are
kept; an evicted conversation reports `null`, which is "not known" and never "idle".

## `noteStoredObservation`

Insertion order is close enough to recency here: every write re-inserts the key.

## `ConversationTurnState`

Everything this app can cheaply and truthfully say about one conversation's current turn.

The facts, never a verdict. Whether a turn that has been open for eleven minutes with no
stored observation for four of them deserves to be interrupted is a judgment the steward
driving the fleet makes with context this app does not have; what this app owes it is the
numbers that judgment needs. `null` fields are unknowns and say so — a conversation this
app has never recorded returns `known: false` rather than a fabricated idle state.

## `ConversationTurnState > known`

Whether this app has a live recording for the conversation at all.

## `ConversationTurnState > generating`

A turn this app's recorder opened and has not seen end.

## `ConversationTurnState > generatingForMs`

ms since the open turn started, or null when nothing is open.

## `ConversationTurnState > lastStoredAt`

When the recording last changed, and with what. Null means nothing stored this run.

## `ConversationTurnState > noProgressForMs`

ms since the recording last changed, or null when that is unknown.

## `ConversationTurnState > lastPageToolAt`

When ChatGPT's own activity feed last put a tool row into the recording.

## `ConversationTurnState > lastContactAt`

When the page last proved it still has a live observer. A heartbeat, never progress.

## `ConversationTurnState > observerLostAt`

Set when the app closed an open turn it never saw end — the turn may still be running.

## `soleGeneratingConversation`

The one managed conversation currently mid-generation, or null for zero or several.

"Exactly one" is a claim about the whole managed fleet, so it also fails closed on
*unknowns*: a conversation whose open turn was closed `observer_lost`, or whose tab
detached mid-turn, may still be generating server-side with nobody watching. While any
such conversation is inside its uncertainty ceiling, no moment is provably unique and
nothing may be learned from it. An unobserved closure therefore never counts as a
unique-moment boundary; callers that want to override that must not use this function.

A *slept* conversation with a bound session key is the explicit exception to the

fail-closed rule: its tab was discarded by the sleep/wake architecture on purpose,

its server turn is expected to be running, and its calls carry its bound key — so

they can never be the unidentified call this uniqueness claim is about. Excluding

it from sleep state (never from inference) is what stops one slept generating chat

from poisoning "exactly one generating" for the whole fleet. Slept with NO bound

key stays fail-closed: that chat's calls are indistinguishable.

Same exclusion as above; the sleep state, not the uncertainty ceiling, accounts

for this conversation until it wakes.

Past the ceiling the stale claim expires on its own; clear it so one lost tab

cannot suppress unique-moment learning forever.

## `mayOwnUnattributedCall`

Whether `conversationId` could be the origin of an unattributed call that arrived at
`arrivedAt`.

This is the charge scope for the one call the attribution tiers could not place. Those
calls used to be charged against *every* conversation, and at fleet width that is a
deadlock rather than caution: a handful of workers tool-looping means one unplaced call
is essentially always in flight, the page refuses to type into any chat while a call is
charged to it, and the only way to tell a worker to stop is to type into its chat. The
gate could then only be cleared by the workers finishing, and the workers could not be
told to finish (measured 2026-09-10 08:47–09:03: four repositories, no file written for
ten minutes, every push ending `gave up polling in state 'queued'`).

The narrowing rests on one fact about the platform rather than on a timer: ChatGPT issues
connector tool calls only from inside a turn. A conversation this app *observed* to have
no turn running at the moment the call arrived therefore cannot be its origin, and
charging it is a false positive. Everything short of that observation still charges:

- a conversation with an open turn — it may well be the caller;
- a conversation whose turn was open at any point since the call arrived, which is what
  keeps the ChatGPT-native compaction barrier correct: interrupting a turn does not stop
  the `exec_command` already running inside this process, and that call must go on
  holding its own chat busy after the turn it came from has ended;
  {@link inFlightToolCalls}
- a conversation with unobserved closure uncertainty (`observer_lost`, or a tab that
  detached mid-turn) inside the ceiling — the same fail-closed rule
  {@link soleGeneratingConversation} uses, for the same reason;
- a conversation this app has no live entry for, or has never seen a turn end in. No
  evidence is not evidence of quiescence.

`>=` because the boundary itself is ambiguous: a call stamped at the same millisecond

the turn was observed to end may perfectly well be that turn's last call.

## `inferDegradedCaller`

Places a call from degraded evidence, for the 2026-09 connector platform that sends no
request id at all (measured live: no usable id anywhere in headers or body, and the
page's request UUIDs appear nowhere in the request — the exact join cannot fire).

Honestly-labeled tiers, called at arrival by the dispatcher when exact evidence is
absent, strongest first (exact > push_correlated > temporal_unique > connector_session):

- `push_correlated`: the key was bound inside the bounded window after a send this app
  itself delivered and verified (turn_start observed). Pushes are serialized, so the
  window names exactly one conversation. Rests on what the app *did* rather than on
  fleet appearance, needs zero page evidence, and is therefore the attribution path
  for slept (tab-discarded) conversations. Owned by session/sleep-wake.ts and inert
  while `sleepWake.enabled` is off.
- `temporal_unique`: exactly one managed conversation is generating right now, so the
  call is attributed to it. Zero or several generating conversations attribute nothing —
  ambiguity keeps the conservative unattributed behaviour.
- `connector_session`: the transport's opaque session key was bound to a conversation at
  an earlier temporally unique moment, so this call attributes even while several chats
  generate. Contradictory evidence for a key kills the key (sticky, see
  connector-session.ts); a contradiction observed on this very call attributes nothing.

The result is charge-scoping and recording evidence only. It never grants agent
identity, inbox delivery or workspace authority — those still require exact proof.

Every degraded call is the quiescence heartbeat for whichever slept conversation owns

its key; a no-op while nothing sleeps.

## `inferDegradedCaller > firstSeenAt`

Recorded before any tier reads the key, so "first sighting" means this call. The push

window is the only consumer, and it needs the distinction `byKey` cannot make: an

unbound key is not a new key, it is usually one no tier has ever had evidence about.

## `inferDegradedCaller`

A key bound to a slept conversation is that chat's own call stream. Slept chats are

excluded from the uniqueness computation precisely because their calls carry their

bound key, so whatever `sole` says about the visible fleet is not temporal evidence

about *this* key — running the contradiction check here would assume its own

conclusion and sticky-kill the binding that keeps the slept chat attributable.

## `inferDegradedCaller > claim`

Push-correlated learning outranks temporal learning for a first-seen key. When both

claim the key for different conversations at first sight, the claim is contradictory

and the key is condemned (sticky) inside claimPushCorrelation — neither side wins.

## `inferDegradedCaller`

The key's history and this moment's temporal evidence disagree. Neither side may win.

## `REQUEST_ID_GRACE_MS`

How long a completed MCP call may wait for its exact page-side request id observation.

This wait is request-specific: only the identical normalized x-request-id can satisfy it.
Chrome-off, conflicting, or missing evidence ends in Unattributed activity rather than a
tool/time/generation guess.

## `attributionRepairTimer`

Late exact request-id evidence can arrive after a call already fell into Unattributed.

Correlation is deliberately durable and request-specific, so once that evidence exists
there is no reason to leave the old call stranded until the next app restart. Coalesce a
burst of page evidence into one deterministic repair pass. This never uses timestamps,
active tabs, tool names or turn position: `repairDeterministicAttribution()` moves only
calls carrying the exact request id whose owner the page has proved.

## `queueDeterministicAttributionRepair`

Queues the startup repair on the same serialized chain as late request-evidence repairs.
`flushRecorder()` waits this chain during shutdown, so maintenance can never escape the final
recorder/session flush just because startup deliberately did not block the first window on it.

## `noteCallEvidence`

Feeds the one request-correlation registry.

The outer conversation id comes from the tab URL. `fiberConversationId` comes from the
React tree that also supplied these request messages. When both exist and disagree, none
of the batch is ownership evidence: choosing either side would silently cross-attribute.

Disagreement discards the batch and nothing else. It used to mark every request id in it
as contradictory, which is a permanent verdict — `requestCorrelation` answers null for a
conflicted id forever, and the deterministic repair pass skips it — and the premise was
wrong. Two conversations both claiming one request id is a contradiction, and merge()
still calls that one; a page whose URL and React tree disagree is a page caught in the
middle of something, which is the common case rather than the corrupt one: a chat being
switched, a model still mounted from the conversation before it, a fresh chat whose
client-side thread id is not yet the server's. Every one of those resolves a moment
later, and the old rule spent that moment condemning perfectly provable calls to
Unattributed activity for good.

## `noteCallEvidence > dropped`

Name the discarded ids. Without them this line says a batch was dropped but not

*which* calls it cost, so a chat whose every call lands in Unattributed activity

reads identically in the log to one that lost a single stale sighting — and the

2026-08-21 outage, where this branch swallowed an entire conversation's evidence

because the page turn id was absent, was invisible here for exactly that reason.

## `noteCallEvidence > alreadyConflicted`

One ChatGPT workflow request id can legitimately cover dozens of connector calls. Capture

the pre-batch state once so a single cross-conversation contradiction produces one useful

transition warning, rather than one identical line per call. A later at-least-once replay

of an already-conflicted id contains no new diagnostic fact and stays silent.

## `soleConversationForSession`

The chat a recorded session belongs to, when exactly one live chat is writing to it.

Used by compaction to find the workspace of the chat being compacted, which it otherwise
has no way to name: a compaction request identifies a session, and the mapping only runs
the other way. Ambiguity is answered with null rather than a pick, for the same reason it
is everywhere else in the workspace code.

## `repairDeterministicAttribution`

Repairs every call in an old Unattributed bucket whose deterministic owner is now known.

1.8.1 could forget a previously-proved request id after ten minutes. A historical bucket can
also contain several workflows because all unknown work shared one global sink. Repair is
therefore per exact request id, not all-or-nothing: calls with a proven owner move to that
conversation, while calls that still have no proof remain in Unattributed activity. Several
proven owners in one bucket are split correctly; no tool name, clock or active-tab guess is
ever involved.

Calls keep their original callId, so a crash after copying some rows but before rewriting the
old bucket is idempotent on the next launch. Assets are copied before any history is removed.

## `repairDeterministicAttribution > destinations`

Resolve all destinations and pre-copy every referenced file before appending anything.

If one source asset is gone, leave the bucket untouched rather than making history less

complete merely to clean up its presentation.

## `storeText`

---------------------------------------------------------------- helpers

Stores text for one event: bounded inline, complete in an asset when it overflows.

`truncated` means "not all of it is on this line", never "the rest is gone" — the
whole redacted original goes next to the log and its id travels in the event, so the
exact arguments of an edit or the exact output of a build stay recoverable. The one
case where material really is lost is text beyond even the overflow limit, and then
the inline note says exactly that instead of implying a complete record.

## `CREDENTIAL_FIELDS`

Fields that must never reach disk, whatever tool they arrive on.

Nothing in the multi-agent surface carries a credential any more — an agent *is* the
conversation it runs in, and that id is recorded on purpose — so this is now a guard
against a field named like a secret arriving on some other tool, rather than a rule about
agent identity. Writing one into events.jsonl would publish it to session_history, to the
Activity feed the extension is sent, and to anything built from the raw log.

## `redactArgs`

Removes the argument values that must never be written to disk.

Environment overrides can carry credentials, a base64 blob is megabytes of noise,
and clipboard text is the one input the user may not have meant to hand over.
Everything else is stored verbatim: the point of the record is exact recovery.

Clipboard text arrives inside computer's action list, so the redaction follows the

action rather than the tool name: the text the user copied is theirs, and one of these

steps buried in a batch of clicks must not be the thing that writes it to disk.

## `redactResult`

The other half of the clipboard rule: what was read comes back as its own line in

computer's reply, and only that line is dropped, so the rest of the result — which

actions ran, where the pointer ended up — still says what happened.

## `ToolContentPart`

-------------------------------------------------------------- tool calls

## `ToolCallInput > requestId`

ChatGPT's id for the HTTP request that carried this call, when it sent one.

The page's evidence for the same call carries the same id, so this places the call in
the conversation that issued it outright — including when two workers call one tool at
the same instant, which no window or ordering rule can separate. See inbound.ts.

## `ToolCallInput > conversationId`

Exact conversation already proven for this request by the dispatcher, when available.

## `ToolCallInput > nested`

Called from inside a code-mode `exec` script. See ToolCallRecord.nested.

## `ToolCallInput > workstreamId`

Logical workstream that admitted this ordinary call.

## `ToolCallInput > workstreamSessionId`

Recorder session already installed on that workstream, when known at admission.

## `ToolCallInput > inferredConversationId`

Conversation the dispatcher inferred from degraded evidence at arrival, when no exact
proof exists (see inferDegradedCaller). Used only after the exact tiers have failed,
and always filed under its own honest method label.

## `recordChain`

Writing runs one at a time, so the log keeps call order. See recordToolCall.

## `recordToolCall`

Records one MCP tool call.

Never throws into the caller: a broken recorder must not break the connector, so a
storage failure is logged and the tool result is returned to ChatGPT regardless.

The work is queued rather than run inline. Attribution can have to wait a moment for
the page to report the exact request-id/message evidence that proves where the call came from, and nothing
ChatGPT is waiting on may wait on the browser: with sequential file and command tools
a second of that per call is the difference between a companion that feels immediate
and one that feels broken. The connector fires this and moves on; shutdown awaits the
returned promise through the recorder flush.

The two halves are queued differently on purpose. Every call's request-specific evidence
window opens the moment the call lands, all of them at once, so a burst of calls costs one
grace period rather than one per call. Only the write is serialised, in call order, so the
log stays in order. There is no shared pool of rows/evidence to claim.

The cost of not blocking the connector is a crash window: a call whose evidence has not
resolved yet exists only in memory, so a power loss inside those couple of seconds
loses it, where the old inline write would not have. Quitting flushes. That is the
whole of the tradeoff, and it is bounded by REQUEST_ID_GRACE_MS.

## `recordToolCall > filed`

Exact attribution skips the browser wait, not the write-order/quit-flush barrier. The

old fast path called fileToolCall() directly, so a large first result could finish its

asset/text work after a tiny second call and be appended second despite being invoked

first; flushRecorder() also had no promise covering it. Queue the write like every other

call while keeping attribution itself immediate.

## `recordToolCall > inferredTarget`

The degraded tiers, used only after every exact tier has failed. The dispatcher

resolved these at arrival (see inferDegradedCaller); the recorder's job here is to file

the call in the inferred conversation's own session under its honest method label.

## `recordToolCall > attributing`

Late browser evidence is the only wait left in attribution. It can prove this exact

request after the MCP handler already completed, but no different request/page state can

ever satisfy it. Chrome-off or unmatched modern ids fall back to the degraded tiers,

and only then to Unattributed.

Say which request id gave up, not just that something did. `unattributed` is the

one outcome whose cause always lives in the browser half of the join, so the log

has to carry the id that the page never confirmed — it is the only handle anyone

has for matching this against what the extension believed it sent.

Degraded evidence is never identity authority, so `bind` stays exact-only.

## `recordToolCall > inferred`

The 2026-09 connector platform sends no request id at all, so this branch is now

the normal path rather than an outage: the degraded tiers place what they can.

## `recordToolCall > attributing`

The other half of the loud-failure contract: when the key arrived but the page

never confirmed it, the branch above names the request id that gave up. When no

key arrived at all there is no id to name, but the silence was worse — the live

2026-09 headerless-transport outage filed 20k+ calls here without a word.

## `ensureWorkstreamRecordingSession`

Returns the one durable recorder thread owned by a logical workstream.

The workstream id is the authority. Browser conversation state never chooses or contributes
a candidate recorder session. A race between two first calls is resolved by the durable
workstream row: the loser removes its unused candidate and uses the canonical session id
that won installation.

## `ensureWorkstreamRecordingSession > remembered`

An in-flight call may retain the recorder id admitted before a concurrent

repair. The current durable workstream pointer is the sole authority for

subsequent writes; preferring a stale admitted id would lose every new call.

## `ensureWorkstreamRecordingSession > recovered`

The old directory/history cannot be reconstructed. Create a *new* recorder,

explicitly identifying the unavailable predecessor: never silently claim the

new session contains its history, and never erase the old session identifier.

A concurrent first-call repair wins by exact old-id CAS; the loser discards only

its unused candidate and files the call in the winner's canonical new session.

## `ensureWorkstreamRecordingSession > canonical`

Another first call won the install while this candidate was being prepared.

## `flushRecorder`

Waits for every queued tool call to be written. Called before the app quits.

Every call appends its eventual write to recordChain synchronously, before its attribution

promise resolves. One snapshot therefore already covers every call admitted before shutdown;

the old second await was leftover from the earlier design that queued only after attribution.

## `fileToolCall > eventAgent`

A proven request can outlive the swarm object and even the worker tab that issued it.

Request-id correlation still recovers the exact old conversation/session in that case,

but the live broker can no longer answer `agentForCaller()`. Worker origin is already

durable first-hand evidence: the bridge stamped it when this app opened and bound the

worker chat. Recover only that worker id, never a guessed prime/current agent.

## `fileToolCall`

Request/session ownership is older and stronger than whatever live broker role this

conversation may hold now. A stale request from worker-1 must stay worker-1 even if

the same ChatGPT conversation later participates in another run as prime.

## `fileToolCall > resultText`

Scrub before summarisation too. A failed tool may put the first line of its

result into ActivitySummary.detail; scrubbing only in storeText would keep the

raw capability out of args/result while still leaking it through that summary to

events.jsonl, the renderer and the extension activity feed.

## `Target > sessionId`

Exact durable session epoch carried by request correlation, when proven.

## `targetSession`

The session an event is physically written to.

Anything that could not be tied to a conversation goes to the unattributed stream.
The previous behaviour — fall back to whichever session was written to last — was
the dangerous one: with two workers generating at once it appended one agent's calls
into the other's raw history, and nothing downstream could tell that had happened.

## `targetSession > durable`

Request-id ownership is allowed to outlive the browser tab and a Compact & Resume

rebind. Append to that durable session without calling sessionForConversation(), whose

semantics correctly mean "the page reopened" and would clear endedAt. Historical chat

lineage is safe here only because target.conversationId came from exact request proof.

## `targetSession`

First ever evidence for this exact conversation can still be an MCP call. There is no

existing session to resurrect, so creating one through the ordinary path is correct.

## `ChatObservation`

------------------------------------------------------- extension events

One observation from the ChatGPT page. Validated by the bridge before it lands.

## `ChatObservation > authoredTime`

True when `time` is ChatGPT's own authored create_time, not local observation time.

## `ChatObservation > renderedHtml`

ChatGPT's already-rendered authored markup for this same logical message.

## `ChatObservation > fiberConversationId`

Internal React conversation id used only to cross-check the URL conversation id.

## `ChatObservation > errorCode`

ChatGPT's machine-readable terminal SSE code, never inferred from message text.

## `ChatObservation > calls`

tool_evidence only: the connector requests this turn's message model holds.

## `PageCallEvidence`

One connector request, as the page's own message model describes it.

Deliberately tiny. Request id is the ownership key. Tool/name/order remain diagnostics;
nothing here carries an argument value, result body, or other hidden request payload.

## `PageCallEvidence > messageId`

ChatGPT's message id for the request, which is what makes this idempotent.

## `PageCallEvidence > order`

Position within the turn, recorded only for diagnostics/presentation.

## `PageCallEvidence > answered`

Whether the page has seen a result come back yet. Recorded for diagnosis only.

## `PageCallEvidence > requestId`

ChatGPT's own request id, and its own creation time in seconds.

The id is what ties this request to the MCP call it issued: the connector request
arrives carrying the same `wfr_…`. `at` cannot do that job — it is when the extension
*observed* the row, a poll tick that is phase-shifted per tab, so it cannot even order
two workers' requests reliably, whatever it looks like it is doing.

## `recordPageTool`

Stores one visible ChatGPT-native activity row, superseding the record it already has.

The same contract as `recordProgress`, for the same reason. ChatGPT rewrites an activity
row's label as the step finishes, and the extension used to name each row by its position
in the turn plus a hash of that label — so "Inspecting project files" and "Inspected
project files" were two different rows, and a re-layout that shifted the row's index made
a third. One recorded session held fifty-four `page_tool` events for what the page had
shown as roughly a dozen steps.

## `recordChatObservationsNow`

This batch is hot while ChatGPT is streaming. Collect the three facts needed before the

write loop in one pass instead of find + find + filter + map (the latter two also allocated

an intermediate array for every batch).

Any observation batch is proof the page observer exists; the staleness invariant in

closeStaleObserverTurns() is measured against this heartbeat.

## `recordChatObservationsNow > recoveredFinal`

A cold/reloaded page can discover that a turn finished while the content script was

absent. There is then a new final assistant message but no live `generating -> false`

transition for content.js to report, and nothing would close the turn.

What this must not do is invent a lifecycle event out of a page-supplied turn id. The

page reuses those ids, so a reload showing the whole transcript again carries a final

tagged with an id whose turn ended many turns ago; closing it appended a second

completed turn 6 in the middle of turn 11. So the recovery is state-based: it may only

close a turn this very log opened and never ended, which `openTurns` knows even across

an app restart. Everything else is backfill — historical prose, stored as prose,

changing no turn's lifecycle.

## `recordChatObservationsNow`

Find the newest recovery candidate without cloning and reversing the complete batch.

A message with no ChatGPT identity cannot participate in the canonical transcript.

Dropping it is safer than minting a local id that can collide on reload.

## `recordChatObservationsNow > message`

Keep normal 15k–20k-token handoff-style answers inline rather than making the

local transcript itself look truncated while the continuation carries more.

## `recordChatObservationsNow`

The durable append is the dedupe fact. Mutating this projection first made a

transient disk failure suppress the service worker's at-least-once retry.

Only if this is the turn the page is still holding open. A recovery for an

earlier turn says nothing about what is generating now.

A recovered completion is observed evidence that the turn is over, so it is

quiescence exactly as an explicit turn_end is — but only once nothing else is

still open in this conversation.

Recovered observed evidence — same supersede rule as an explicit turn_end.

Sleep/wake: the whole-turn reconstruction path. A woken tab discovers the

finished answer cold, and this recovered completion is what proves the slept

turn is done and the conversation is ready for its next push.

Lifecycle without a durable local id is not a lifecycle boundary a later reader

can reconcile. In particular, a reloaded page once emitted an unnamed turn_end

between two named generations; accepting it cleared the live turn and made the

next observation open a third copy of the same ChatGPT response. Modern content.js

always mints/adopts a local id before announcing a start, so an unnamed boundary is

stale/legacy noise and must fail closed here as well.

/events is intentionally at-least-once. A response can be lost after commit, so the

service worker may replay the exact same local lifecycle id. Never turn that transport

retry into a second durable boundary or reopen a turn that already ended.

## `recordChatObservationsNow > sendOrigin`

Send-origin attribution (session/send-origin.ts), decided before this turn's own

bookkeeping mutates the evidence it reads: the observer-lost flag is cleared just

below, and the sleep/wake hook at the bottom consumes its pending-send registry.

The verdict is the app's cross-check of its send registry against page evidence —

the page never supplies it.

## `recordChatObservationsNow > firstTurnForConversation`

No local lifecycle history at all — seeded from the durable log at pickup, so

this really is a chat the app has never recorded a turn boundary for. That is

the only kind of turn a fresh-chat command in flight could be: ChatGPT issues

the conversation id when the message is typed, so no queued command can name it.

## `recordChatObservationsNow`

Commit before publishing the lifecycle projection. If append rejects, the same

browser event remains eligible for its normal at-least-once retry.

Turn lifecycle is presentation/recovery state only in 1.8. It is never consulted

for MCP ownership, so a replayed journal timestamp cannot misattribute a call.

Generating again: this conversation can own an arriving call from here until

its next observed end, so it stops being exempt from the unattributed charge.

The page is observably generating again: fresh first-hand lifecycle evidence

ends any observer-lost uncertainty for this conversation.

## `recordChatObservationsNow > sleepCancelled`

Before the sleep/wake hook on purpose: an out-of-band send into a slept

conversation must cancel the sleep state (two drivers — the dangerous case), not

be handed to the hook below and mistaken for a benignly reopened observer.

## `recordChatObservationsNow`

Sleep/wake: a fresh observed turn_start is the verification of a pending push,

or a waking remount showing its turn still generating. Inert while disabled.

Also not stored, and for the same reason: this is the page describing which calls

it made, which is a fact about attribution rather than something that happened in

the chat. The calls themselves are recorded by the connector, once each.

A claim line read from the page: routing evidence for the bridge, not chat content.

An unnamed end closes nothing durable and, worse, used to clear whichever named

turn happened to be live. Ignore it. A stale named end is still useful history for

the turn it names, but it must not tear down a newer active generation.

Before the dedupe guard on purpose: even when the durable record already holds

this exact end — an at-least-once replay, or a boundary the app closed as

observer_lost first — the page *observed* this turn end, and that is the

first-hand evidence that resolves any observer-lost / detached-mid-turn

uncertainty. Dedupe is about not double-writing, never about disbelief.

As above, durable journal state owns idempotency; in-memory state follows it.

The page watched this turn end. That is the one piece of evidence that lets a

later unattributed call be scoped away from this conversation.

Sleep/wake: a page-observed end settles a waking conversation's turn. Inert

while no conversation is sleep-managed.

Reached only by an observation that actually changed the recording — every `continue`

above is a batch item that stored nothing. That is what makes this a progress clock

rather than a liveness one. See conversationTurnState().

## `recordNote`

Records something the app itself decided, e.g. a saved handoff.

## `recordAgentMessage`

Records a brokered message in the relevant agent's own session.

Called twice per message and on purpose. `sent` goes into the sender's history when
the broker accepts it; `delivered` goes into the recipient's when the recipient
proves it received it. Without the second one a worker's report would live only in
the worker's session and the broker's volatile queue, so compacting the prime — the
exact thing Compact & Resume does while workers keep running — would produce a brief
that omits everything the workers had told it.

A message can be offered several times before it is acknowledged; only the single
acknowledgement produces a `delivered` record, so retries never duplicate history.

## `ensureHandoffRecorded`

Repairs the narrow crash window after a continuation WAL committed its prepared handoff
but before the session timeline published it.

Normal publication is one append and does not pay for a journal scan. Recovery is rare and
must be idempotent: blindly appending an old recovered handoff would make it the session's
newest handoff again even when a later compaction already exists. Search by the durable
handoff id first, then append only when that exact semantic event is absent.

## `closeConversation`

Called when a conversation page goes away.

`pagehide` cannot tell a reload from a real tab close, and ChatGPT may keep a server
generation alive while the page is absent. Calling that "interrupted" was therefore
too strong and made a reload look like a failed turn even when the final answer was
waiting on the page a moment later. Record the lifecycle break as unknown; if the
chat reopens with a new final assistant message, recordChatObservations reconciles it
to a later completed turn_end.

The page is gone but ChatGPT's server turn may not be. Until the uncertainty

ceiling passes (or the chat reopens with fresh lifecycle evidence), no other

conversation can be certified as the *only* one generating.

## `noteConversationContact`

Marks first-hand contact from a conversation's page — an /activity poll or an
observation batch. This is the heartbeat the observer-staleness invariant is measured
against; it says the observer exists, deliberately *not* anything about whether
ChatGPT is generating (only lifecycle evidence says that).

## `closeStaleObserverTurns`

The staleness invariant for open turns: an open turn is only evidence while somebody
is actually watching the page.

The turn lifecycle is built from content-script observation, and a content script can
stop existing without any close signal at all — a discarded/frozen background tab, an
orphaned isolated world, a killed browser. `chrome.tabs.onRemoved` never fires for any
of those, so nothing posts /closed and the turn stays open forever. One live session
showed a turn held open fifteen minutes this way, and every such stale claim both
blocks temporally-unique attribution moments fleet-wide and can *falsely create* one
(the stale chat looks like the only generator when a call arrives).

A live recorder polls /activity at worst about once a minute from the deepest
throttled background tab, so several minutes of total silence proves observer loss,
not a slow page. The closure is honest: outcome `observer_lost`, which the
attribution layer treats as "possibly still generating" rather than "stopped"
(see soleGeneratingConversation), and which deliberately does not enter
`knownTurnEnds` — if the page comes back and reports the real boundary (or a final
assistant message), that observed evidence still lands and supersedes this closure
in the record.

Never fabricates a boundary the attribution or quiescence layers could trust: an
`observer_lost` end is not `completed`, is not a unique-moment edge, and keeps the
turn recoverable through `openTurns`.

Page silence is not turn silence while connector work for this conversation is still

executing. Long-running calls can outlive a throttled or temporarily detached background

observer; closing the turn in that state manufactures an observer_lost boundary in the

middle of valid work and can trigger needless workstream recovery/replacement.

Projection follows the durable append, as everywhere else. The turn id stays in

`openTurns` and out of `knownTurnEnds` on purpose: a returning page's real

turn_end or recovered final assistant message may still close it with observed

evidence. (Across an app restart the durable observer_lost end wins instead —

storedHistory() rebuilds from the journal — which loses only the supersede nicety,

never correctness.)

## `rebindConversation`

Points the live recorder at the ChatGPT conversation that has replaced this session's.

The in-memory half of the Compact & Resume commit. Chat B is a different page, so
everything that describes the *page* starts empty — its open turns and page-native row
identities belong to chat A's DOM and would otherwise contaminate B's first observations.
Everything that describes the *session* —
which is to say the session id itself, and through it the whole recorded history — is
exactly what does not move.

Chat A's entry is dropped outright. A stale tab still sitting on A must not go on
appending into a session that has moved; without the mapping its next observation starts
a fresh session of its own, which is the honest outcome.

Pure map work and total, because the commit calls it only once the durable session write
has landed and nothing after that point is allowed to fail.

## `rebindConversation > quiescentSince`

Chat B has no observed lifecycle of its own yet, and its bootstrap turn is about to

start. Null is the conservative answer and the correct one.

## `forgetSession`

Detaches a session from everything still pointing at it, before it is deleted.

Deleting a session whose ChatGPT tab is still open used to leave the conversation
mapped to a folder that no longer existed, so the next observation from that tab
appended into nothing and recording for that chat silently stopped. Forgetting the
mapping means the next event starts a fresh session instead, which is the only
outcome that keeps recording alive.

## `sessionTokens`

Rough token estimate for a session, from the text actually stored.
