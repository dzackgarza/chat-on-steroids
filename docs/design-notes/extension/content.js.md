# Design notes: `extension/content.js`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `(file)`

What runs on the ChatGPT page.

Three jobs. Observation never changes the conversation; presentation may replace the
visible live activity stream when the user has Overwrite enabled:

 1. Observe. Messages, turn boundaries, live progress lines and visible errors are
    reported to the local app. Nothing is inferred that the page does not show, and
    a turn that stops for no visible reason is reported as exactly that.

 2. Relabel. The app knows what every MCP tool call actually did, because it ran it.
    Each recorded call is matched to one "Called tool" block and given the real thing.
    Matching is per call and incremental: a block that cannot be matched confidently
    keeps ChatGPT's own label, and — this is the part that used to be wrong — it no
    longer suppresses the blocks around it that *can* be matched.

 3. Offer Compact & resume, as a control beside ChatGPT's own composer buttons that
    says what the job is doing rather than vanishing on the next React render.

Every selector lives in chatgpt-dom.js. This file only deals in the shapes that
module returns, so a ChatGPT redesign cannot reach past it.

## `RECORDER_VERSION`

Static content scripts are not re-run in an already-open tab when an unpacked

extension is reloaded/updated. background.js deliberately re-injects this file into

those tabs from runtime.onInstalled. The normal static injection can race that recovery

on a freshly loaded page, so one live isolated-world recorder stays the invariant.

What that used to be, and why it was wrong: a bare `__CLF_CONTENT_RECORDER_ACTIVE__`

boolean with the note that "a real extension reload invalidates the old isolated world,

so its marker disappears with it". It does not. Chrome keys the isolated world by

extension id and leaves that JS context standing when the extension reloads; what it

invalidates is `chrome.runtime`. The orphan therefore keeps its globals — including

this marker — and the recovery injection from runtime.onInstalled returned at this very

line. The document was then left with a recorder that can never send again, which is

precisely the state that produces a healthy MCP tunnel, a visibly alive MAIN-world

fiber.js, and every single call filed under `Unattributed activity`.

So: publish a handle instead of a flag and let a replacement supersede a dead one. A

*healthy* incumbent still wins, so the ordinary static/recovery race is unchanged.

Bump whenever command-delivery / recorder behavior changes incompatibly with a live

already-injected content world. Extension reload does not necessarily destroy that world;

background recovery uses this number to decide whether reinjection must supersede it.

## `(file)`

A handle that throws is not a working recorder.

Best effort. The orphan's loops are inert once its `chrome.runtime` is gone.

Kept only so a recorder from before this handle existed is still visible as "a script

ran here". It is never read as a reason to bail out any more.

## `TRANSCRIPT_OBSERVE_MS`

Streaming mutations are bursty; never run a transcript-wide pass per token.

## `TURN_SETTLE_MS`

How long the stop button must stay gone before a turn is called finished.

Measured on the clock and deliberately *not* counted in observations. observe() is not
only the OBSERVE_MS loop: watchTranscript() also runs it from a MutationObserver, via a
microtask, on every relevant transcript mutation. A React rerender that unmounts the
stop button is itself a burst of such mutations, so a counter of quiet observations can
run out inside the same millisecond as the dropout it exists to filter — measuring the
one thing that cannot be inflated by rerender churn is the whole point.

Four seconds covers the dropouts the live sessions show — 400 ms to 2.7 s, see
`quietSince` — with headroom, while delaying an honest `turn_end` by a few seconds,
which nothing downstream reads as anything but the turn having taken that much longer.

## `LIVE_ACTIVITY_MS`

While ChatGPT is generating, keep the app-owned transcript close enough to feel like a

stream rather than a two-second slideshow. This does not create duplicate rows: /activity

is cursor-based, streamBySeq is keyed by canonical seq, and assistant messages additionally

supersede their previous revision through streamMessageSeq. Session reloads are therefore

allowed to make us poll sooner without being treated as new transcript content.

## `REPLACEMENT_GRACE_MS`

Keep a previously proven full replacement through brief Fiber/feed disagreement.

## `PRESENTATION_SCROLL_IDLE_MS`

User-driven scrolling and ChatGPT's historical virtualization happen in the same burst.
Never change a turn's layout inside that burst; let the viewport settle first.

## `STALL_MS`

A turn that has made no tool call for this long is stalled. Only tool calls reset it:
streamed prose, thinking and other page activity are exactly what a stalled agent does
instead of working.

## `TOOL_CLOCK_READ_MS`

How often the stalled-turn check may re-read ChatGPT's conversation record.

## `STALL_RESTART_TEXT`

What a stalled chat is restarted with. It already holds everything it was doing.

## `STALL_RESTART_RETRY_MS`

How often a stalled turn is restarted again when the first press did not take.

ChatGPT does not always drop a wedged turn when Stop is clicked, and one attempt that
quietly failed left the chat unreachable for as long as the tab stayed open — the stall is
reported once per turn, so nothing ever came back to try again.

## `STALL_RESTART_READY_MS`

How long to wait for the composer after pressing Stop, before giving up on this attempt.

## `STOP_FOR_PUSH_RETRY_MS`

How often Stop is pressed again for a queued message that asked to interrupt the turn.

Same reason as the retry above — ChatGPT ignores a press often enough that one attempt is
not a stop — but on a much shorter clock, because a caller is waiting on this send rather
than a background recovery noticing an abandoned chat.

## `RATE_LIMIT_ERRORS`

Error banners a chat can be brought back from, as lowercase fragments.

A rate limit ends the turn and leaves a banner standing, and while it stands the
conversation refuses new messages. Reopening the tab does not clear it: the banner belongs
to the conversation, so a chat wedged this way stayed wedged, and the app read it as dead
and replaced a chat that was only waiting out a limit.

Seen 2026-09-26 on a sage workstream tab after a burst of recovery sends; the page shows it

with a Retry button in place of the reply. Treated as the same platform throttle.

## `ERROR_RECOVERY_RETRY_MS`

How long to leave a recoverable page error alone before trying to clear it.

Long enough that the limit has plausibly lapsed; retrying inside it just re-earns the same
banner and spends more of the account's capacity.

## `rateLimitError`

Platform throttle: controller transport state, never a page-authored retry signal.

Acknowledge on sight: the throttle clears in about 30 s once dismissed, while an open

notice blocks the composer until someone clicks it.

## `(file)`

A chat already open can be hit by the notice mid-turn; nothing else would dismiss it.

the page is mid-navigation; the next tick checks again

## `CUSTODY_HANDBACK_MS`

How long a tab the app opened for a command defers to a tab that already holds that chat.

Comfortably inside the app's own ninety-second command deadline, so handing the job back
still leaves time to redeem, type and acknowledge it.

## `PRESS_GRACE_MS`

How long the button says "Starting…" before believing something went wrong.

## `RENDER_STREAM_KEY`

Persistent popup preference. On by default as of 1.7.4; the popup can turn it off.

## `SHOW_TIMES_KEY`

Timestamps are useful for debugging, but too noisy for the normal transcript.

## `RENDER_STREAM`

The storage preference is loaded before the first paint, avoiding a one-frame flash.

## `loadRenderPreference`

A storage failure must not leave the renderer permanently waiting. The explicit

production default is ON; the popup can write the preference again on its next use.

## `painted`

Whether any tool row currently wears a label from this app. See unpaint().

## `stopCleanups`

DOM/window bindings owned by this recorder instance and removed on takeover.

## `observed`

Counters the popup reads and nothing else does.

Deliberately inert: every field is written after the fact by code that would behave
identically if this object did not exist. It is here so the popup can say "this chat
is being observed, here is the last thing seen and the request id it carried" without
anyone having to read the app's log to find out.

## `observed > blocked`

Why the service worker last refused to take anything from this document, or null.

The popup's queue counter only ever showed the worker's own journal, so a document the
worker was rejecting outright reported "0 held" and the drawer concluded "Delivered —
the app has not opened a session for this chat yet". Everything was in fact still in
this script's own queue, and the one layer that knew said nothing.

## `TRACE_MAX`

Where each ChatGPT request id got to, for the popup's pipeline view.

A tool call has to survive four hand-offs before the app can label its row: this
script has to read the request id off the page, the service worker has to accept and
journal the observation carrying it, the app has to receive that observation, and the
app has to resolve the id to this conversation. Until now a failure at any one of them
looked identical from the browser — the row simply never got relabelled — so the only
way to tell them apart was to read the app's log beside the browser's. Each stage
stamps its own time here as it happens, which is enough to name the hand-off that did
not complete.

Inert by construction: ids and timestamps only, written after the fact by code that
would behave identically if this map did not exist.

## `agentCommandId`

Exact command paired with `agent`. Friendly worker ids are reused by later swarms, so the

app will only accept lost-ACK recovery when this full random id still names the leased worker

command that opened this document. It comes only from the extension's redeemed command.

## `workstreamCommandId`

The workstream opening command this page redeemed, reported so a late ACK can still bind.

## `MAX_PAGE_QUEUE_BYTES`

Keep page-local outage buffering small enough that it cannot crash the ChatGPT tab.

## `queueGaps`

Page-local overflow markers, one per chat/agent bucket currently waiting for the worker.

## `epoch`

Which conversation this tab is on, counted rather than named.

Every asynchronous thing this script starts belongs to the conversation that was
current when it started. ChatGPT is a single-page app, so `location.pathname` can
name a different chat before that work comes back, and a reply applied afterwards is
applied to the wrong chat. Comparing ids is not enough on its own — A → B → A returns
to the same id — so the counter is what makes "still the same conversation" exact.

## `seenMessages`

Messages already reported from this page load — each as an id *and what it said*.

Not the id alone, and this is the producer half of a bug whose consumer half the app
already fixes. ChatGPT gives streaming assistant prose no id of its own, so an id is
derived from the section's turn id — and the page reuses those. Worse, the mapping
that would make the derived id unique (`settledGenerations`) lives in memory and is
empty after this content script reloads, which is exactly when the whole visible
transcript is offered again. Several genuinely different historical answers then
arrive under one id, and an id-only filter emitted the first and silently dropped the
rest *here*, before the recorder had anything to de-duplicate.

Bounded, because a tab left open for days keeps reporting the same transcript.

## `HASH_LANES`

One reported occurrence: this id having said this.

Four independent lanes, so the identity is 128 bits wide rather than 32. That is not
cryptographic and does not need to be — nobody is choosing these strings adversarially
— but the width matters, because of what a collision costs here. Two different answers
that hashed alike would make the second one look like the first already reported, and
this filter runs *before* the app sees anything: the message would not be de-duplicated,
it would be destroyed, and the log would be silently missing an answer with nothing to
say one was lost. A 32-bit hash reaches even odds of that at a few tens of thousands of
messages, which a long-lived tab genuinely produces. Length is kept alongside, so a
collision has to survive that too.

## `markSeen`

Records an occurrence as reported, oldest evicted first.

## `seenTurns`

Turn ids observed while on the current conversation.

Kept so that, at the moment the URL changes, this script can tell which of the
sections still on screen were rendered by the chat it is leaving. See retireVisible().

## `staleNodes`

Nodes proven to belong to a conversation this tab has already left.

A WeakSet, so holding onto them cannot keep detached DOM alive: once ChatGPT drops a
section, the entry goes with it.

## `retiredMessages`

Message ids of those nodes, bounded, for messages whose section is replaced but id reused.

## `seenErrors`

Error occurrences already emitted: which texts have been reported for which node.

Per node rather than per text, because that is what an occurrence is. Weak, so a
dismissed banner stops being tracked when the page drops it.

## `errorFirstSeen`

The generation an error node was first seen in, so an old banner cannot fail a later turn.

## `pageToolsReported`

The last label sent for each identified ChatGPT-native tool row of this generation.

## `quietSince`

When the stop button was first found missing while a turn was open. 0 while it is there.

The stop button is the only signal ChatGPT gives for "a turn is running", and it is not
continuous: the page tears it down and remounts it across tool phases, streaming
reconnects and plain rerenders. Ending the turn on the first sample that misses it is
what session `2026-08-17-d1354db2` records again and again — `turn_start` at seq 342 and
`turn_end` at 343 four hundred milliseconds later with `outcome: "unknown"`, then the
same run reopened at 347 under a fresh generation id; the same shape at 357/358/360 with
a 2.7 s gap, and at 249/251. `unknown` is the signature: endOutcome() found no answer, no
error and no stall, because nothing had actually ended.

The cost is not just a split log. The app clears `turnStartedAt`, the pending sightings
and the named-call evidence at `turn_end` (recorder.ts), so every connector call made in
the gap grades as `inferred` and is filed into "Unattributed activity" — 54 of that
session's own calls, the first of them 194 ms after a `turn_end` that closed a turn still
in flight.

So a missing stop button opens a settle window instead of ending the turn, and the button
coming back closes the window with the generation intact. Anything stronger — the user
pressing stop — still ends the turn at once.

## `quietTurn`

How the turn looked when its stop button first went missing, and the turn it described.

The outcome is read on the first quiet observation rather than at the close, because the
evidence endOutcome() reads is perishable: an error banner dismissed during the settle
window would turn a failed turn into an `unknown` one, and the assistant section can be
replaced under the turn entirely. Held here, the recorded outcome is exactly the one the
unsettled code would have recorded — only published later, and only if the turn really
did end.

## `settleCheckTimer`

The one-shot timer that re-runs observe() when an open settle window is due to close.

The settle window is measured on the clock, so somebody has to look again once
TURN_SETTLE_MS has passed — and in a background tab neither of the ordinary lookers
can be relied on for that: the page is quiet (a finished turn stops mutating, so the
MutationObserver goes silent) and Chrome's intensive throttling slows the OBSERVE_MS
interval to one tick a minute. The live effect was a `turn_end` arriving up to a
minute after the turn visibly finished, and the app's temporally-unique attribution
moments (recorder.ts) starved on exactly that latency. A fresh one-shot timer armed
from the Stop-removal mutation has timer nesting 0, which intensive throttling leaves
alone, so it fires on schedule even hidden. It only calls observe(); every completion
rule still lives there, and an `unknown` outcome still refuses to close — this never
fabricates a boundary, it only makes sure the already-earned one is noticed on time.

## `completionActionBaselineSections`

Assistant sections that already had a completed-message action before this generation.

Section ownership is deliberately stronger than remembering one HTMLElement. Retry can
reuse an assistant section and React can remount its old Copy button as a new DOM node; node
identity would call that stale action "fresh". Sampled from the previous observation, like
baselineSections below, so a genuinely new section/action mounted on the same tick Stop first
appears is not accidentally classified as history.

## `resumedFirstObservation`

A reloaded page rediscovers historical user messages on its first observation because
the in-memory seen set is new. Those are baseline, not proof that a new turn began.
Cleared after that one observation; every later genuinely new user message while a
generation is still locally open is a definitive turn boundary.

## `RUN_ID`

The identity every event of the turn in flight carries.

This is a *local* key — `g-<run>-<epoch>-<n>` — and not ChatGPT's `data-turn-id`, which is
what it used to be. The live page settled that question: `data-turn-id` on a streaming
turn has the form `request-<conversation>-<n>`, and the page reuses `…-0` for turn after
turn as it virtualises earlier ones out of the DOM. One recorded session has a
`turn_start` for `…-0` after the turns numbered 1 through 4 had all finished, tool rows
from three turns filed under `…-0`, and commentary from four turns folded into one row
because they all carried the same derived id. Nothing downstream could put that back in
order, because the information had already been destroyed at the point of observation.

A counter minted here cannot go backwards and does not depend on the page agreeing with
itself. ChatGPT's own id is still read — as `pageTurnId`, a hint for later
reconciliation — but nothing is identified by it.

The counter alone is not enough to make the key unique, which is the trap a first
version fell into. Both counters live in this document, so reinjecting the content
script into the same conversation — a reload, an extension update — restarts them at
zero and mints `gen-0-1` a second time for a different turn, recreating the reused-id
collision under a new name. `RUN_ID` is a random per-document namespace, so two
injections of the same page can never name the same generation.

## `conversationTransportFailure`

Transport-level error tied to the current generation, not to an alert's

localized prose. MAIN-world fiber.js reads the server's SSE error_code

without forwarding any message body or user content.

## `(file)`

The backend can reject before ChatGPT ever mounts a turn/Stop control.

The server's typed error is an independent event, not an inference from

whether the page happened to start rendering a generation.

## `appActiveTurnId`

What the last activity pull said this chat has open in the app.

Read once, at boot, by resumeOpenTurn(). Reloading a ChatGPT page in the middle of an
assistant turn kills this script and every piece of state in it, `RUN_ID` included — and
`RUN_ID` is the random per-document namespace that makes a generation id unique, so the
new document cannot reconstruct the id the old one was using. Left alone it sees a stop
button, finds no generation of its own, and opens a second one: one assistant run
recorded as two, its progress and prose ids keyed off a name the first half never used,
and the app's live-turn evidence reset underneath the calls still in flight. Session
`2026-08-17-d1354db2` has that at seq 367/368.

The app holds the durable half of that identity, so the new document asks for it before
it observes anything.

## `resumeIdentityPending`

A reloaded identified chat has not yet heard the app's answer to "is one of my durable
turns still open?". While true, observe() may journal stable user history but may not mint
a new local generation merely because ChatGPT still shows Stop. The next successful
/activity response resolves it exactly once; no timeout guesses identity.

## `genNode`

The assistant section this generation is writing into, held as a node.

A node, not an id, for the reason above: the node is the thing with a lifecycle. React
reparenting it keeps it; React replacing it is exactly the event that should force a
rebind, and an id that is reused across turns can signal neither.

## `priorSections`

Assistant sections already on screen when this generation began.

Sampled from the *previous* observation, never from the DOM at the moment the stop
button is first seen. By then ChatGPT has usually already mounted the new turn's
section, so enumerating the page here files the generation's own section under "was
already there" and the generation can then never bind to anything. That is not a
theoretical ordering: it is the common one, and it costs exactly the fast tool turns
whose activity this is all here to place.

## `priorMarks`

What each of those sections said at that moment, as [node, mark] pairs.

The evidence for the one case freshness cannot decide: ChatGPT writing a new turn into
a section that already existed. A prior section whose text has changed since the
generation began is demonstrably being written into now, which is a fact about the page
rather than a timer expiring, and a timer is what this replaced — the old fallback took
the newest assistant section after four seconds whether or not it had moved, which is
false attribution with a delay on it.

## `baselineSections`

Assistant sections present at the end of the last observation. See priorSections.

## `baselineCompletionSections`

Sections from the previous observation which already exposed a completed-message action.

## `baselineMarks`

What the newest of those said then, so a reused section can prove it has moved.

## `settledGenerations`

Assistant section node → the local generation that finished writing into it.

How a settled turn's prose gets the same identity as the rest of that turn, without
asking the page for an id it does not keep stable. Weak, so a section ChatGPT drops
takes its entry with it.

## `pageTurnIds`

Local generation key → ChatGPT's own turn id for it, when the page had one.

A hint, never an identity. Kept so a later reconciliation pass has something to line
the two models up by; bounded, because a tab left open all day would otherwise grow it.

## `lastToolCallAt`

When the running turn last called a tool, or when it started if it has called none.
Read from ChatGPT's own conversation record by refreshToolClock(); page activity never
moves it.

## `toolCallOpen`

A connector call the record shows without its result yet: the turn waits on a tool.

## `toolClockVerifiedAt`

When a record read last succeeded. A stall is declared only from a read past the deadline.

## `stallRestartAt`

When this document last tried to restart a stalled turn. Reset with the turn itself.

## `errorRecoveryAt`

When this document last tried to clear a recoverable error banner.

Deliberately not reset with the turn: a rate limit outlives the turn that earned it, and
retrying inside the limit only re-earns the same banner.

## `fiberTerminalMessageId`

Final public ChatGPT message that already terminalised the local turn while the page's
Stop control was still mounted. A stale Stop must not reopen the same finished turn on
the next observer tick. Cleared only by concrete next-turn evidence (a new user message)
or the Stop control genuinely going away.

## `bySeq`

Recorded tool calls, keyed by the app's sequence number.

A map rather than a list because /activity is asked for everything *from* `since`,
and `since` used to be set to the last sequence number seen rather than the one after
it. Every poll therefore re-delivered the final entry, the turn ended up with more
recorded calls than it had blocks, and the old one-block-per-call check then refused
to relabel anything at all. That off-by-one is why relabelling never appeared. The
fix is the `+ 1` below; the map is the belt to its braces, because a feed that ever
repeats itself again must not be able to break the page a second time.

## `streamBySeq`

App-owned render events, including calls ChatGPT never gave a native row.

## `streamRootsByKey`

Stable render key -> app-owned visible stream.

The stream is a sibling of ChatGPT's React-owned assistant sections. Keeping this map is
what lets a replacement/remounted section reclaim the exact same visible node without
moving it merely because React transiently moved the native host across a user boundary.

## `streamMessageSeq`

Latest delivery seq for each canonical ChatGPT assistant message.

## `userAnchorByMessage`

Stable user-message id → durable event position, used only to anchor page responses.

## `streamRequestTurnOwners`

Exact request id -> one durable local turn, null when the retained stream conflicts.

## `bootstrap`

`'resume' | 'worker' | null` — whether this chat was opened by the app, and how.

From the session record, so it survives a reload of a chat opened days ago.

## `job`

The live state of this chat's Compact & resume job, straight from the app.

## `pendingTools`

Local tool calls the app still has running. Only ever a hint from /activity.

## `managedWorkstream`

Controller-managed repository workstream; its controller owns five-minute recovery.

## `toolClock`

The app's own tool timing for this chat, from `/activity`: the workstream bound to it,
the calls the app is running for it, and the newest call it finished. Null until the app
answers for this chat.

## `autoContinue`

The owner's Home switch: when false, this page types nothing into any chat on its own.

## `pressedAt`

Whitespace-squeezed texts the app itself asked to be typed into this chat, from
`/activity`. A composer draft matching one of these is the app's own manufactured wedge
(a background-tab send click that silently no-oped), never user writing.

## `tokens`

How full this conversation is, and what the app intends to do about it.

`tokens` is the recorder's estimate of what has been said and returned so far;
`context` carries the lines it is measured against — the two the app already draws in
its own session view, and the automatic threshold with the provider that would write
the brief. All of them come from /activity rather than being decided here, so the bar
the user is watching and the number that acts are the same number.

## `autoCompactReady`

The app's answer to "may this chat compact itself right now?", refreshed every poll.

True while the chat is over the configured threshold, still holds its one automatic
compaction, and has a turn open. It is a live reading rather than a remembered edge, so
it goes false again on its own the moment the answer lands.

## `goalConfig`

The goal loop, as this page sees it.

`goalConfig` is the app's answer to "is it on, and can it work" — the switch plus
whether an OpenRouter key exists at all, because the second is the difference between a
feature that is off and one that is broken, and only the app knows it.

`goalDraft` is whatever draft the app currently holds for this chat: its stage, the text
as it streams in, and — once, at `ready` — the message to type. Both arrive on the same
/activity poll as everything else.

## `goalTurnId`

The generation the goal loop has already acted on.

One draft per finished turn, decided here rather than by the app alone: a page that asked
twice for one turn would be asking the app to be idempotent about a message it has
already sent. The app is idempotent anyway — that is what `turnId` is for on /goal/draft —
and this is the near-side half of the same rule.

## `goalPhase`

What this tab is doing about the goal loop right now. '' when it is doing nothing.

## `goalError`

The last goal failure, in the app's own words, kept until the next turn replaces it.

## `goalBusy`

Guards the settle watch and the send, so one finished turn produces one message.

## `goalTypingSince`

When this tab started trying to type a ready draft, so a held composer eventually gives up.

## `dismissedGoalStage`

Terminal Goal card the user dismissed. Keyed to its chat + finished turn across repaints.

## `pendingObjective`

A goal saved for a chat ChatGPT has not named yet.

The app keys a specific goal by conversation, and a New Chat has no conversation until
its first message has been sent. That first message is the one this very goal is about
to produce, so the goal waits here across exactly one gap — from Save until the id
arrives — and is handed to the app the moment there is something to key it to. See the
"same chat has just learned its own id" branch in observe().

## `pendingObjectiveSent`

Whether the opening message written from that goal actually reached ChatGPT. Only a sent

one survives the conversation reset below, because only a sent one is the reason the id

this tab is about to adopt exists at all.

## `objectiveBusy`

Set while a specific goal is being saved or its opening message written.

## `objectiveError`

The last specific-goal failure, in the app's words, until the next attempt replaces it.

## `GOAL_SPENT_STORAGE`

Goal drafts that this tab has already sent to ChatGPT.

Sending and acknowledging are two different network hops. If ChatGPT accepts the message
and the following `/goal/ack` misses the app, `/activity` quite correctly offers the same
unacknowledged draft again. Treating that as permission to type again duplicates the user's
message. Keep a small receipt journal in sessionStorage so the same browser tab also
survives a content-script reload between those two hops; a re-offered spent token retries
only its acknowledgement, never the send.

## `(file)`

A corrupt/blocked sessionStorage entry costs only the reload receipt; normal ACK still works.

## `rememberGoalSpent`

The in-memory receipt still closes the ordinary lost-ACK window for this document.

## `ask`

Talks to the service worker. Returns null once the extension is reloaded.

A new/reloaded document claims its browser-supplied MessageSender.documentId before

any observation or mutation. This is what lets the worker retain a terminal tombstone

across external navigation and still admit the genuinely new page, without accepting

delayed IPC from the dead one merely because both share a numeric tab id.

A sleeping/reloading service worker is transient. Keep the document unregistered

(and therefore fail closed) for this call, but let the next observer tick retry.

## `emit`

------------------------------------------------------------- observing

Records one observation, stamped with the conversation it was observed in.

The conversation id is captured here rather than read at flush time. This tab can
navigate from chat A to chat B in the moment between the two, and labelling a
whole batch with whatever is current then files A's messages into B's history —
silently, permanently, and with no way to tell afterwards which entries were real.

## `emit > wireBudget`

One browser observation must fit the bridge's bounded HTTP body even when JavaScript

character counts badly understate UTF-8 (emoji/CJK). Share one byte budget between

prose and rendered HTML; otherwise a single 413 can never be halved and blocks every

later observation for this conversation.

## `emit > messageId`

Streaming canonical messages replace their older unsent snapshot. Keeping every

revision multiplies one growing answer into quadratic memory during an outage.

## `sendToWorker`

A rejected page-to-worker call retains its operation, observation time, and original browser
exception in sessionStorage and `clf-page-status`. The first failure in an episode is enough;
repeated failures must not create an error storm. After a later call reaches the worker, one
`chat_error` joins the ordinary observation queue. That delayed report does not use the failed
call recursively and does not erase the original exception when the page reloads.

## `PAGE_QUEUE_ESSENTIAL`

Both queues apply the same priority. The page queue drops replaceable activity before user,
assistant, error, and turn-lifecycle observations. This is a loss-order policy, not a promise of
unbounded retention: pressure that continues after only essential observations remain still has
an explicit gap. The live check drives the actual `emit` closure through Chrome's debugger with
450 page-tool observations and requires its user-message witness and gap to survive.

## `emit`

The service-worker journal already records an explicit gap when *its* durable queue has

to evict data. Do the same one layer earlier. Silently splicing the oldest observation

here made a long service-worker outage look like a complete transcript even though item

401 had already erased item 1 before the durable journal ever saw it.

## `flush`

Hands everything observed so far to the service worker, immediately.

The worker journals it durably and owns delivery to the app from there. That split
matters: this script dies with the page, and ChatGPT virtualises old turns, so
anything still held here when the tab reloads is usually unrecoverable.

Observations with no conversation id are handed over too, not held back. On a
brand new chat the first user message is observed *before* ChatGPT has assigned an
id, and holding it here until one arrived meant a reload in that window took the
opening message of the session with it. The worker files those under this tab and
renames them when bindConversation() reports the real id.

## `flush > work`

Freeze overflow markers that enter this delivery attempt. New observations can

arrive while the service worker is answering. If they overflow too, they need a

new marker; mutating one already in flight and then removing that batch would erase

losses the service worker never received.

`ok` means the service worker handled the message, not necessarily that its journal

reached chrome.storage.session. Release page ownership only when the worker says the

batch is durable, or pending=0 proves the local app already accepted it all. Keeping

an ambiguous batch can replay it, which downstream is designed to tolerate; dropping

it here cannot be repaired after a service-worker restart.

## `flush > tracked`

A revival durability fence may be waiting for exact queue entries to leave. Wake it on

every flush completion; it inspects object identity and therefore cannot mistake an

unsuccessful transport attempt for durable custody.

## `boundId`

Tells the worker which conversation this tab turned out to be.

Sent once per id, including after a reload, because the entries waiting to be
renamed may have been journalled by a previous page load of this same tab.

## `bindConversation > reply`

Latch on the worker's answer, never on the attempt. Marking the id bound up front made

a single refused `bind` permanent: the worker kept the tab pointed at the *previous*

conversation, and nothing ever asked again. That is what left the popup showing the

old chat's id beside the new chat's URL while the app had no session for either.

## `adoptOpenTurn`

Picks up a turn this conversation already had open, before anything is observed.

The one thing a reloaded document cannot work out for itself. See `adoptTurnId` for why
the id has to come from the app, and note the ordering this depends on: the conversation
is adopted and *bound* here, ahead of the first observation, so nothing this page load
emits is journalled without an id and then filed as unattributed while the binding
catches up.

What it deliberately does *not* do is decide, from this one moment, whether the turn is
still running. A reload lands mid-rerender as often as not, so a stop button missing at
the instant the script starts is the same unreliable sample the settle window exists to
discount — and here it would be worse than unreliable, because publishing the section
being written as the answer is what closes the turn on the app side. Against that, "the
app has this turn open" is real, durable evidence.

So the generation is restored either way, with no `turn_start` — the app already has one
— and the ordinary lifecycle in observe() decides the rest from there. If the page is
still generating, work carries on under the same id. If it is not, the restored turn
enters the same quiet window as any other, its section stays live for the duration, and
only continuous silence closes it: one final answer under the resumed id, one `turn_end`.
A stop button that comes back inside the window simply cancels it.

## `resumeOpenTurn`

A chat with no id yet has no app-side record to resume: ChatGPT assigns the id when it

accepts the first message, so this is a fresh composer, not a reload into a live turn.

Set before either await. If the service worker/app is still waking up and this first

activity request fails, the ordinary 2s activity poll will resolve the same question

later. Until then observe() refuses to invent a replacement generation id.

The boot pull, brought forward rather than added to: it is the request the start-up

sequence was going to make anyway, and it carries the answer.

## `seedResumeBaseline`

Tells a resumed turn which of the sections on screen it did not write.

`priorSections` is normally sampled from the previous observation, and on the first
observation of a page load there is no previous one — so every section on screen looks
new and the whole visible transcript would be treated as this generation's output.
Seeding it from the DOM here fixes that, with the live turn's own sections deliberately
left out: those are the ones still being written, and calling them history would publish
a half-written answer as the answer.

## `retireVisible`

Forgets what belongs to the chat we just left.

The observation queue is deliberately *not* cleared: every entry in it already
carries the conversation it was observed in, so anything still waiting for the app
is delivered to the right session rather than being thrown away because the tab
moved on.

Marks what is on screen right now as belonging to the chat this tab is leaving.

Called on a genuine move from chat A to chat B, before anything is attributed to B.
ChatGPT changes `/c/<id>` and replaces the transcript as two separate steps, and the
URL can win. In that window `resetConversation()` had cleared `seenMessages` while A's
messages were still rendered, so the very next pass through observe() — the same one,
in fact — saw them as unseen and emitted every one of them under B's id. A whole
conversation could be copied into the session of the chat the user opened next.

The proof used here is neither a timeout nor an assumption about which step wins: a
section still on screen whose turn id this script already observed under A was, as a
matter of record, rendered by A. Those exact nodes are retired, and nothing else is.

That also settles the opposite ordering safely. If ChatGPT had already replaced the
transcript before the URL changed, none of the visible turn ids would have been seen
under A, so nothing is retired and B's opening messages are recorded normally — which
is the behaviour that must not regress, since the first message of a fresh chat is the
one this whole pipeline exists to keep.

A tab that lives all day moving between chats must not grow without limit. Only the

ids matter here; the nodes themselves are held weakly.

## `isStale`

True for anything rendered by a conversation this tab has already left.

## `resetConversation`

A native compaction belongs to the conversation it was started in. Navigating away

abandons this tab's half of it; the app's request expires on its own.

The goal loop's state belongs to the chat it was watching. None of it was cleared

here, so opening a second chat inherited the first one's: its phase and its error were

drawn above the new composer — "The goal loop stopped", about a conversation that is no

longer on screen — and `goalTurnId` carried a finished turn's id across as the id this

chat must not draft twice. The watch loop itself notices the change on its own tick and

exits; what it leaves behind is what this clears.

A specific goal belongs to the chat it was written for. Carrying a pending one into a

different conversation would attach it to whichever chat happened to be opened next.

The settle window names a turn in the conversation being left behind. Carrying it

across would re-read chat B's tree and attribute what it finds to chat A's turn.

Fiber descriptors and per-call request evidence belong to the conversation whose

React tree they were read from. Never carry that cache across an SPA navigation.

## `CLAIM_LINE`

Claim lines the chat has printed, read from the rendered assistant prose.

The `workstream` result tells the claiming chat to print `Workstream claim: wl_…`, and the
app binds a workstream to the chat whose visible message carries its lock. That line used to
reach the app only inside Fiber's assistant_message observations, and Fiber reads no turns
in ChatGPT's 2026-09-27 thread layout. A chat that claimed after that change could never be
bound: on 2026-10-10 research ran unbound for eight hours, unreachable by auto-advance and
by every steward message. The DOM still renders the line, so read it there and report each
lock once per conversation as a `workstream_claim`, which the app does not store as
transcript content.

## `reportClaimLines`

A claim is a routing authorization, not incidental transcript prose.

Its short-lived DOM node may disappear before the next throttled poll;

hand the evidence to the durable extension journal immediately.

## `turnForNode`

The logical turn a given section node currently belongs to, or null once it is gone.

## `assistantSections`

Every assistant section on the page right now, in document order.

## `sectionMark`

A cheap statement of what ChatGPT has put in a section.

Compared, never stored or sent, and the only question it answers is "has *the page*
written into this section since the generation began". Which is why it cannot be the
section's raw text: this script rewrites tool-row labels inside assistant sections as
steps land, so a mark built from raw text let our own relabel of an old row look like
ChatGPT writing a new answer into it, and bound the new generation to a finished
section. See CLF_DOM.sectionSignature for what it is built from instead.

## `generationTurn`

The assistant section this generation is writing into, or null while that is unknown.

Two kinds of evidence, and nothing else. A section that was not on the page before the
generation began is this generation's — that is the ordinary case, and the reason the
baseline has to come from the previous observation rather than from the DOM as it
stands now. Otherwise, a section that *was* there but whose text has changed since is
also this generation's, which covers ChatGPT continuing to write into an existing
section.

Null is a real answer. The version this replaced took the newest assistant section
after four seconds regardless, and a turn whose section genuinely had not appeared yet
then had the previous turn's commentary and tool rows recorded as its own. Recording
nothing for a turn is a gap; recording another turn's work under it is a lie, and the
whole point of this batch is that the local session log stops containing those.

Any node of the logical turn, not just the first. ChatGPT splits one answer across

sibling sections, and a new sibling appended to a section that was already there is

still this generation writing.

## `finalAnswerText`

What one turn actually answered.

Scoped to the turn on purpose. This used to scan the whole conversation for the last
assistant message, which meant that once *any* answer existed anywhere above, every
later turn had evidence of completion whether or not it produced anything — a turn
that failed silently, or was cut off before it wrote a word, was recorded as
`completed`. That outcome is not cosmetic: it is what compaction and the resume
handoff read to decide whether the last turn's work needs redoing.

The settled *final* answer of one turn — the last assistant prose it authored.

Deliberately not `answerText`, which returns the first and only ever answers "did this
turn say anything at all". One logical turn routinely exposes several assistant-authored
messages: interim commentary while it works, then the answer. For an outcome those are
interchangeable; for a compaction they are not, and taking the first would hand the next
chat a line of "let me go through this" in place of the brief.

## `sameTurn`

Whether an error rendered inside a turn belongs to the given one.

Id-less sections cannot be compared by id without merging all of them, so fall back

to the only other thing that is actually true: the error is inside this turn's DOM.

## `unreportedError`

An error occurrence this script has not already emitted for this node and turn.

## `endOutcome`

Why a turn stopped.

Deliberately conservative. "The model hit its output limit" is a claim this page
gives no evidence for, so it is never made: an unexplained stop stays unknown.

## `endOutcome > lifecycle`

ChatGPT's own turn status, where the thread layout exposes it (CLF_DOM.turnLifecycle).

It is the page's statement that the exchange is over, which the transient

`data-interrupted` marker below is not, so it is read first.

## `endOutcome > failures`

Only this turn's failures. An error inside another turn's section is that turn's,

and a toast still on screen from an earlier failure was already on screen when this

turn began — neither says anything about how this one ended.

A node nothing has recorded yet can only have arrived on this tick, which is this

turn's — the same default the clock version had, without the tie.

## `endOutcome`

A connector call this app is still serving keeps the turn open whatever the page says:

the model is waiting on our answer, not finished.

Degraded fallback only. If the MAIN-world Fiber helper has ever answered on this page,

its end_turn bit is the authority on successful completion and mere visible prose is

never enough to close a quiet turn: interim commentary is public assistant prose too.

A browser where Fiber genuinely is unavailable still needs a usable lifecycle, so the

old DOM rule remains there behind this capability check.

Fiber normally supplies the exact `end_turn:true` message and refreshFiber() closes from

that immediately. The live 2026-08-25 failure proved that a visibly final response can

occasionally lose that bit while the page still mounts its completed-message action row.

Use that only as *corroboration*, never as a replacement for Fiber: exact turn ownership,

public prose, no unanswered connector call, a fresh completed-message action, and the

existing Stop-gone settle window must all agree. This keeps the old multi-second tool-phase

Stop dropout open, including its transient data-interrupted marker.

## `fiberQuietTerminal`

The exact public assistant message corroborated as terminal by the quiet page, or null.

Scope both Fiber and the final-action row to the generation-owned DOM node whenever one is
known. ChatGPT reuses data-turn-id across later requests and CLF_DOM intentionally groups
those rendered sections for presentation; asking that merged logical turn for "the" Fiber
descriptor or first Copy button makes an old response mask the new one forever.

## `fiberQuietTerminal > exactNodes`

A single ChatGPT response can grow across several sibling <section> elements. genNode is

intentionally pinned to the first section this local generation touched, and quietTurn is

intentionally a snapshot from the first Stop-gone observation. Neither may therefore be

used as a frozen list of where the response can later finish: the live 2026-08-25

foreground failure put its final prose + Copy action on S2 while both still pointed at S1.

Refresh the *membership*, not the identity. Every section fiber.js says belongs to this

exact descriptor carries the current scanToken:index stamp, so object identity here is a

stronger join than ChatGPT's reused data-turn-id. Never widen to all nodes of the logical

DOM turn: turns() deliberately groups equal page ids globally for recorder compatibility,

and an old response with a recycled id can still have its stale Copy action mounted.

## `fiberQuietTerminal > terminalNode`

Descriptor equality alone is insufficient. One long response can have an earlier sibling

whose completed-message action is already mounted and a newer sibling whose prose is still

live; using "any Copy in exactNodes" would let the old action certify the new prose during

a transient Stop dropout. Require rendered ownership of the *chosen terminal Fiber

message*, then require the action on that exact sibling only.

## `fiberQuietTerminal > owners`

Backward-compatible/fail-closed fallback for a helper reply without sectionIndex (and

for explicit data-message-id renderers): locate the raw model id in one exact sibling.

## `sectionOf`

The turn section a node is rendered in, or null.

## `localGenerationOf`

The local generation a rendered assistant turn belongs to, by node identity.

Deliberately not a reverse lookup through `pageTurnIds`. That map runs generation →
page id, and ChatGPT reuses `data-turn-id` across turns, so inverting it is ambiguous
by construction: several generations can claim one page id and the newest entry is not
reliably the one on screen. The node is unambiguous — the live turn is whichever holds
`genNode`, and a settled section carries the generation that finished writing into it,
seeded for every node of the turn at `turn_end`. The page id stays a hint.

React may reuse the same section node for the next assistant turn. A tombstone is

valid only while the page-authored section signature is still the one that finished

under it; once ChatGPT changes that section, the old generation no longer owns the

node and renderer reconciliation must fall through to fresh Fiber identity/native.

## `reportMessages`

Records the messages on screen that are not still being written.

Called before the generation transition, so what the page already had is journalled
ahead of anything this tick opens, and again the moment a turn settles, so its answer
lands before its `turn_end` rather than a tick later.

Left over from a chat this tab has already navigated away from. Not "probably

old" — the section it is in was one this script watched under the previous

conversation, so filing it here would be filing chat A's transcript into chat B.

Assistant identity/content comes exclusively from the MAIN-world Fiber scan now.

Keeping this DOM fallback would recreate two competing message sources and is the

exact architecture 1.8 removes. User messages remain here because ChatGPT gives

them stable data-message-id values directly in the DOM.

## `finishGeneration`

Closes the local generation exactly once.

`publishFinal` is false only when a new user message proves an otherwise-unknown quiet
turn is over while the next assistant turn may already be mounting. In that case a
whole-page `reportMessages(false)` could promote the next turn's half-written prose to a
final answer. The normal quiet-completion path still publishes the settled answer before
`turn_end` as before.

## `finishGeneration > endedTurnId`

Capture the durable identity before tearing local lifecycle state down. A generation

without one is not something the recorder can reconcile after reload, so it must never

publish a lifecycle boundary (or seed a settled-section mapping) that could close some

other named turn by accident. Modern generations always mint/adopt an id; this is the

fail-closed guard for stale/legacy/reinjected state.

## `finishGeneration > corroboratedTerminalMessageId`

A quiet completed turn whose Fiber object lost end_turn can still have one exact terminal

public message, corroborated by the completed-message action row. Capture that identity

before `generating`/`genNode` are torn down so the post-turn Fiber settle scan may promote

only that message to final. Unknown/interrupted/failed/stopped turns capture nothing.

## `finishGeneration`

Interrupted/stopped/failed turns can leave partial assistant prose visible. Publishing

that snapshot as `final:true` made a reload recovery synthesize a *completed* turn when

the explicit interrupted end was lost. Their prose is already captured as progress;

only a completed generation publishes a final answer.

Open the request-id settle window for every outcome, not only a completed one. The

publish below is about prose and stays gated; ownership evidence is not prose, and an

interrupted or failed turn is exactly the turn whose refused tool call most needs to be

placed in the chat that made it.

`pageTurn` is the live DOM node set, not an id. ChatGPT's virtualized renderer can

omit `data-turn-id` entirely, and the post-turn settle window still has to be able

to find this generation's Fiber descriptor; the node carries fiber.js's own

`data-clf-fiber-turn` stamp, which is present whether or not the page id is.

The compaction turn settling is the moment the brief exists. Read here, from this

generation's own section, while `ended` still names it — a tick later the page is just

a transcript again and this answer is indistinguishable from any other.

Same moment, the other reader: the goal loop wants this turn's answer while `ended`

still names its section. It decides for itself whether the turn is one to answer —

and waits for it to hold still first. See noteGoalTurn.

## `observe > turnSnapshot`

One DOM turn snapshot per observation, created lazily because a transient id-less route

returns before transcript work. Everything below this stack frame that needs `turns()`

receives the same array explicitly; it is never cached across an await or another tick.

Besides avoiding repeated transcript walks, this prevents one observation from combining

section identity from two React frames if ChatGPT mutates synchronously through a hook.

## `observe`

A missing id is not a navigation signal. ChatGPT can transiently unmount the route/

transcript state during React churn while the same conversation and tab are still

alive. Treating that one-frame null as "closed" used to release the background tab

mapping and terminalise a bound worker even though its model kept running. Real tab

lifetime is owned by chrome.tabs.onRemoved in background.js; an SPA move is proven

here only when another concrete conversation id replaces the old one.

## `observe > abandonedOpening`

A goal written into a chat that had no id yet, whose opening message is the reason

this id exists. It has to outlive the reset below — which exists to stop a goal

leaking into whatever chat is opened next, and this is the one case where the next

chat *is* the one the goal was written for. Only a message that actually reached

ChatGPT counts; an abandoned attempt is dropped with everything else.

## `observe > previousId`

A genuine move to another *identified* chat: close the old one out and start

clean. The order matters — what the old chat left on screen is retired before

the new id is adopted, because from the next line onwards everything emitted

carries that id.

## `observe`

ChatGPT's own rewrite of a provisional WEB:<uuid> route to the server id is the

same chat. Bind the server id while the tab still records the WEB route, so the

service worker reports the promotion; `closed` first erased that record and

silently left the controller on a route the backend rejects.

An id-less tab can become concrete in two very different ways: our own proven

opening send created this conversation, or the user opened an already-existing chat.

Only the former owns a pending goal. Without that send receipt, carrying the goal here

would silently attach it to whichever sidebar chat happened to be opened next.

…and this is the moment a goal saved into a New Chat finally has something to be

saved against. The message that produced this id was written from that goal, so the

chat is already one turn into it; binding here is what lets the ordinary loop pick

it up from the next turn onwards. See pendingObjective.

`/c/A` -> `/` is ambiguous by itself: ChatGPT uses that shape both for transient

router churn in A and while opening a genuinely fresh chat B. What is never safe is

continuing to *author* observations as A while the route has stopped proving A. Hold

the exact existing state until a concrete id comes back. If it is A, observation

resumes unchanged; if it is B, the branch above retires A and resets before anything

visible in B is recorded. No timeout and no DOM-position guess participates.

The route no longer proves that the composer on screen belongs to this chat. Keep

the recorder state until another concrete id settles the A -> / -> B ambiguity, but

do not keep A's presentation mounted over an unbound New Chat composer. If the

route returns to A, the normal observer repaint restores any still-live stage.

## `observe > observedTurns`

Every section on screen, not just the assistant's: this is the record of what this

script watched while on this conversation, and it is the whole basis on which

retireVisible() later decides which sections the tab is leaving behind.

## `observe > pageTitle`

ChatGPT commonly assigns the human title after the first answer, not with the route id.

Re-read it so the generic local fallback can be promoted later without using title as

identity or guessing from DOM position.

## `observe > newUserMessage`

The transcript that is already settled goes in first — before this tick can open a

new generation. The recorded order used to be the other way round: `turn_start` for

the live turn at sequence 2, the user message that asked for it at 3, and the

conversation's earlier history at 4 and 5. A log whose first assistant turn precedes

the question that caused it cannot be read back as a session, however complete it is.

## `observe`

A terminal Goal card explains the answer immediately before this user message.

Once the user has continued manually it is history, not current composer state.

Remember its key just like an X click so the next activity repaint cannot revive it.

A new user message after the stop control went quiet is definitive evidence that the

quiet generation is over, even if it never produced final prose or an error. This is

the interruption/follow-up shape that previously merged two user turns because the

stop button for the new generation came back before the old four-second window closed.

## `observe > bounded`

A new user message is an actual boundary, unlike a disappearing Stop control. Once

that boundary is proven, authored prose is enough to classify the old turn as a

completed answer when no stronger failure/interruption/stall outcome exists.

## `observe`

Same previous-observation boundary as priorSections: by the time Stop first appears the

new response may already have mounted its section and its final action. Snapshotting the

current DOM here would call that genuine new evidence stale. Conversely, every section

that *already* had Copy last observation stays stale even if React remounts the button.

What was already there is what this generation must not adopt — as it stood at the

*previous* observation. Reading the DOM here instead is what the first version of

this did, and by this point ChatGPT has usually already mounted the section it is

about to write into, so the generation disowned its own section.

"Wait for this turn to finish" was about a turn that has now been replaced. Keeping

it would make the composer explain, after the fact, a refusal that no longer applies.

Unconditional, unlike before. The old code only announced a turn once it had a

ChatGPT turn id to name it by, so a generation whose section had not mounted yet

was never reported at all — and the app, which places a tool call by asking which

conversation is mid-turn, therefore could not place the calls of exactly the turns

that call tools fastest.

A turn resumed at boot never reaches this branch: resumeOpenTurn() restores

`generating` before the first observation, so there is no transition to open. That is

what keeps the app's `turn_start` the only one — repeating it would clear the very

state the resume exists to keep, since recorder.ts empties `progress`, `pageTools`

and the pending sightings on every turn_start.

The compaction binding is made here and only here: the first generation to open

after the handoff prompt was submitted is the one that is answering it. Everything

afterwards compares against this id, so a later turn — the user carrying on in this

chat, a retry, anything at all — can never satisfy the continuation.

An arming that no generation ever claimed. ChatGPT accepted the message and then did

not answer it; there is nothing to watch and nothing to wait for, so the transaction

is withdrawn rather than left open for whatever the user types next.

## `observe > visibleErrors`

Which generation an error first came into view during, recorded before anything reads

it and after this tick has opened its generation, so a banner arriving with a turn is

that turn's and one already on screen belongs to whatever was running when it

appeared. By generation and not by clock: the previous version stored `Date.now()`

and endOutcome compared it against `turnStartedAt`, two stamps taken microseconds

apart in the same tick. At millisecond resolution they tie, and a tie read as "this

turn's" — so an undismissed banner from an earlier failure could fail the next turn,

which is the exact thing that comparison exists to prevent.

## `observe`

Progress lines are only meaningful while they are moving. Captured live they

give the one thing a page reloaded from history can never reconstruct: the

order things happened in.

Request ownership is a page-model fact, not a rendered-row fact. React can leave the

stop/generation state live while the assistant turn DOM is briefly absent or empty;

that was enough in 1.7.9 to miss metadata.request_id and dump otherwise valid prime /

worker calls into Unattributed. Scan whenever a generation is live. If ChatGPT's

message model is not available yet the helper simply returns no evidence, and the next

observation tries again while the exact MCP request waits in the recorder grace window.

A refused `bind` is not a decision, it is an outage — a sleeping worker, or a tab whose

ownership was wrongly retired. Keep asking until the worker agrees, throttled so a real

outage costs one message every few seconds rather than one per tick.

ChatGPT does not always have `metadata.request_id` on a connector request by the time

the turn it belongs to ends — sometimes it appears seconds later, sometimes only when

the conversation is next synced. Until 1.8.8 the only reader of that field ran while

`generating` was true, so an id that landed a second after the stop button vanished

was never read at all: the call stayed in Unattributed activity until the *next* turn

started, or the user reloaded. Keep scanning after the turn, but only while a call is

actually still missing its id, and never past the ceiling — see `fiberSettleUntil`.

Flushed straight away rather than on the idle 10-second cadence: the app is usually

already blocked waiting for exactly this id, and the wait is measured in seconds.

## `observe > refreshToolClock`

Moves the stall clock to this chat's newest tool call in ChatGPT's conversation record.

The record is the one exact source: it holds every connector call of this conversation,
live while the turn runs, whatever the page renders. An assistant message addressed to a
tool is a call; a message authored by a tool is its result. A call with no result after
it is still running, and a turn waiting on a tool is not stalled.

## `observe > restartStalledTurn`

Restarts a turn that has stopped calling tools, once the stall check proves it.

Reporting the stall is what the user sees, and on its own it changes nothing: ChatGPT is
still showing a running turn, so the composer stays refused and the chat cannot be reached
by anything — not the user, and not a queued message from the app, which is never typed
into a chat with a turn in flight. That makes the state a caller most wants to recover the
one state nothing could recover. Pressing Stop is what a person does here, and the whole
recovery is that press plus the shortest continuation there is.

The draft is read before Stop rather than after. Ending somebody's turn and then declining
to type is a worse outcome than leaving the stall alone, so a composer with anything in it
means this does nothing at all.

There is no turn to continue on ChatGPT's shared New Chat root. Typing the generic

restart text there creates a server/shared draft that hydrates into every later fresh

command tab and is then correctly treated as user writing by runCommand(). That poisoned

the entire fresh-chat transport with an app-authored `Continue` draft.

A tab carrying an app command marker is not an ordinary abandoned chat. Its composer is

exclusively owned by runCommand(): typing a generic "Continue" here manufactures a draft

that the bootstrap correctly refuses to overwrite, permanently blocking the command.

Likewise, once this document has a command attempt in flight, only that attempt may touch

the composer until it succeeds or fails.

Another part of the page is already mid-way through owning this composer. None of them

leaves a turn wedged for five minutes, so this is a collision rather than the stall case.

## `observe > readyBy`

ChatGPT takes the turn down asynchronously; composerSubmitReady() refuses until the

Stop control is gone and the editing host will accept text again.

## `observe > restartStalledTurn`

This recovery fires in hidden tabs by design, which is exactly where ChatGPT's send

button reports enabled and the click silently no-ops. Activate first, and if the send

still fails, take our own text back out rather than leave an unsent draft that blocks

the app's push path afterwards.

## `observe > recoverErroredChat`

Clears a chat wedged behind a recoverable error banner.

The stall recovery above only runs while a turn is generating. A rate limit ends the turn,
so nothing there ever fired, and the chat sat behind its banner indefinitely — unreachable
by the user and by the app, which then read the silence as death and replaced it.

Recovery is the three things a person does, in order: close the notification, stop whatever
the page still thinks is running, then send the shortest continuation there is. Dismissing
alone is not enough, and neither is reopening the tab.

## `observe > recoverableError`

Whether a visible banner or modal names a failure a continuation can get past.

## `observe`

Checked ahead of the generating branch and independently of it.

Stay on the generation we opened. ChatGPT can reorder/replace assistant sections

while a turn is running; re-reading the newest DOM turn here has reproduced

progress from request -7 being filed under the older request -5.

Authored commentary/prose is captured by refreshFiber() as canonical assistant

messages keyed by ChatGPT's own message id. Do not emit a second progress stream.

Native activity is emitted by refreshFiber() from ChatGPT's stable thought-message

identity. DOM rows alone are presentation and never mint durable page_tool ids.

Managed workstreams leave the page observer running but delegate the actual Stop +

continuation to the controller, whose prompt explains the five-minute failure.

Ordinary chats retain the local generic restart.

The stop button came back, so it never went away in the sense that matters: this is

one turn that flickered, not two turns. Everything the generation holds — its id,

its baselines, its reported-progress map — is still the right state to carry on

with, so the settle window is simply abandoned.

The turn as it stood on the first quiet observation, read once. See quietOutcome.

Preserve a failure/interruption captured before its banner disappears, while still

allowing the common opposite transition: the stop control vanishes first and the

final answer appears a beat later. Freezing `unknown` at the first sample is what made

ordinary completed turns end as unknown.

Explicit stop closes now: the user pressed the button, so there is nothing to wait

for and a composer that stays disabled for another four seconds is a bug of its own.

A user stop also overrides the outcome captured on the first quiet observation.

## `observe > markerOnlyInterrupted`

`unknown` means exactly "nothing proves the turn ended". A real

answer/error/interrupt closes after the settle window, and ten minutes of genuine

silence upgrades itself to `stalled` through endOutcome().

ChatGPT also flips `data-interrupted=true` transiently between tool/reasoning phases.

Session 2026-08-19-86fa06c9 proved it: that marker closed a turn as interrupted and

the same website turn emitted commentary 9 ms later, followed by MCP calls for almost

two minutes. The marker is therefore an *outcome* if a terminal boundary is proven,

never a terminal boundary on its own. User stop is already explicit; a new user

message is handled above, and Fiber end_turn closes independently in refreshFiber().

## `observe > corroboratedTerminalBoundary`

`interrupted` itself is only an outcome marker, but a *separate* exact completed-message

proof can supply the missing boundary: current generation-owned Fiber descriptor, no

unanswered calls, and this response's fresh Copy-message action. Keep the latched

interrupted outcome for the record, while no longer forcing the user to type another

message merely to prove the already-finished turn ended.

## `observe > ended`

The turn the end is about is the one that was on screen when it went quiet.

Re-reading it here would pick up whatever ChatGPT has rendered since, which during

a settle window can be a different section entirely.

## `observe`

The close is already earned and only waiting out the settle window. A quiet page

produces no further mutations and a hidden tab's interval is throttled to a tick a

minute, so book the follow-up look explicitly rather than hoping one happens.

An `unknown` outcome deliberately arms nothing: no amount of elapsed time turns

"nothing proves the turn ended" into an ending, and observe() will be woken by the

evidence itself (a mutation, a user message, Fiber) if any ever arrives.

## `observe > recordedTurn`

One rendered occurrence, one record.

The identity is the node the error is rendered in plus its text — never the text on
its own, which was the bug: the same wording failing on turn nine was taken for the
banner already recorded on turn three and dropped, so a repeated failure left no
trace and, because endOutcome() consulted the same filter, was written down as a
completed turn instead.

Deliberately not scoped by turn for a toast. A banner ChatGPT leaves on screen keeps
its node, and scoping by turn would republish that one banner on every turn that
followed it. A banner that is dismissed and shown again is a new node, which is
exactly the difference between the same failure still being displayed and the same
failure happening a second time. Errors rendered inside a turn carry that turn's id
as well, so two turns failing identically stay distinct even in the markdown case.

## `observe`

Last, so the next generation's idea of "what was already on the page" is this tick's

page rather than the one it is about to change. Marks are kept only for the newest

few sections: they exist to answer "has ChatGPT written into this since", and no

generation ever binds to a section further back than that.

A revival can be waiting outside the command lease while this exact turn settles. Its

readiness depends partly on recorder state (`generating`, pending tools/native work), not

only DOM mutations, so wake those waiters whenever an observation publishes a new view of

the lifecycle. They still re-check the exact conversation and every readiness predicate.

## `watchToolRows`

Watches for connector rows as ChatGPT inserts them, rather than waiting for a tick.

The poll cannot carry this on its own. A tool call the app answers immediately can be
consumed, answered and the whole turn finished inside one observe interval, and the
next tick then sees a page that is no longer generating and reports nothing — so the
chat's own call is filed as if it came from another device. Insertion is the moment
the evidence exists, so that is when it is taken.

Rows that are merely *drawn* are not evidence, and this is where that line is held.
Opening an old chat, reloading one, or scrolling back through history all insert
connector rows that were rendered days ago, and reporting those would let yesterday's
work vouch for a call happening right now. The two are told apart by where the row
arrived: ChatGPT creates a turn's section when the turn starts and appends rows into it
as they happen, so a row appended into a section that was already on the page is this
chat working, while a whole section arriving with its rows inside it is history being
drawn. Only that second case has to ask whether the page is generating, and it is the
uncommon one — which matters, because the stop button that answers it is a selector
like any other and a page that stops matching it must not take attribution with it.

## `watchToolRows > observer`

Recorder takeover cannot disconnect observers created by the predecessor's isolated

world, so `alive` is the ownership fence. Without it every extension reload leaves a

watcher behind that still scans connector mutations and starts a MAIN-world Fiber

round-trip even though sendToWorker() has correctly gone inert.

## `watchTranscript`

React also changes visible commentary without inserting a connector row. Observe those
turn-local mutations immediately so the recorder sees short-lived updates instead of
waiting up to a second for the polling tick. Mutations caused by our own stream are
ignored to avoid feeding the renderer back into itself.

## `watchTranscript > observer`

Workstream claims are short-lived assistant text in some ChatGPT

renderers. The ten-second fallback reader can miss a claim that was

written and collapsed between polls, leaving its real chat unbound;

the watchdog then mistook that missing route for an unrevivable chat.

Inspect only mutations whose bounded text contains the claim prefix,

then read the actual assistant prose in a microtask. Never bind from

the tool's instruction or from a guessed active tab.

## `watchTranscript > pageGenerating`

Stop is mounted under the composer, outside TURN_SECTION. In a background tab the final

prose can arrive while Stop still exists (scheduling the throttled debounce below), and

Stop removal can then be the *only* terminal mutation. Check the local->page generation

edge — in BOTH directions — before filtering to transcript mutations, so that

composer-side Stop mount/removal wakes the recorder in a microtask. Microtasks are the

one scheduling primitive Chrome does not throttle in hidden tabs, and MutationObserver

keeps firing there, so this is what makes turn boundaries event-driven instead of

waiting on the OBSERVE_MS interval that intensive throttling slows to one tick a

minute. The opening edge matters as much as the closing one: Stop mounting produces no

TURN_SECTION mutation of its own, so a background tab used to miss `turn_start` until

a throttled tick — and a short turn could start *and* finish between two such ticks,

never being observed at all. observe() still owns every lifecycle rule and therefore

remains conservative on transient tool-phase dropouts.

The third disjunct is the flicker: while a settle window is open, local `generating`

is still true, so Stop remounting is not a local↔page edge — but it is exactly the

evidence that abandons the window (and withdraws the booked settle re-check), and a

hidden tab needs that withdrawal now, not on a throttled tick.

## `watchTranscript > observer`

Background tabs are allowed to throttle setTimeout aggressively. The ordinary 250 ms

debounce below is therefore not a reliable way to notice the one mutation that matters

most: ChatGPT has just dropped its Stop control and the final transcript mutation has

landed. If this document already believed a generation was open, inspect that terminal

candidate in a microtask immediately. `observe()` still fails closed on transient Stop

dropouts, and Fiber `end_turn` remains the exact early-completion proof, so this does not

revive the old interrupted-marker false positive. It only removes a throttled timer from

the path that starts turn_end -> Goal in a hidden tab.

Streaming Markdown can mutate once per token and a virtualized history mount can

deliver hundreds of DOM records in one navigation. Running the full conversation

scan synchronously for every MutationObserver turn is what made clicking a large

chat freeze the tab. Coalesce the burst into one capture pass, and never repaint

Overwrite from the observer itself. Presentation catches up on its normal tick after

the app has durably accepted the transcript.

## `sameChat`

Whether the page is still on the chat these counts were taken from.

A brand-new chat being given its id — `/` to `/c/<id>` — is the same chat, not another
one. ChatGPT assigns the id only once the first turn is under way, so treating that as
a navigation banked the rows of the turn in flight as history and lost the evidence for
the first call a fresh chat makes. In an agent chat that call is the one that says who
the chat is, so this cost every worker its identity.

The document can disappear while an async Fiber refresh is settling. That is not

a navigation to attribute; it is simply a dead observer callback.

## `TOOL_ICON_PATHS`

------------------------------------------------------------ relabelling

## `displayMetric`

Metrics worth showing in the compact browser transcript.

A successful exec can return while its child is still running. In that case the
recorder's `✓ 10.0s` is the duration of the initial wait/tool response, not the duration
of the command the user thinks the row represents. That number is useful forensic data
and stays in the session record, but presenting it as a completion badge is misleading.
Keep concrete output metrics (line deltas, hit counts, exit failures) and suppress only
the green success-duration shape in the extension. See TODO T-129.

## `FIBER_ASK`

----------------------------------------------------------- fiber evidence

What ChatGPT's own client state says about the connector rows on this page.

Supplied by extension/fiber.js, which is the only code we run in the page's own
JavaScript context. Two things come from here that the DOM simply does not carry:
the tool a collapsed row actually ran, and how many further calls that one row is
standing in for.

**This is untrusted input.** The page can post exactly these messages itself, so a
descriptor is never proof that a call happened — it may only change how a row that is
*already on the page* is labelled. It must never reach the app: nothing here writes a
recorded event, decides an agent's identity, or counts as evidence that a tool call in
the app belongs to this chat. `connectorRows()` remains the only thing that vouches
for that, and it reads the DOM. Everything below therefore re-validates shape, type
and length rather than trusting that our own helper is what replied.

## `FIBER_VERSION`

3: adds an exact turn-wide TobisComputer call count so folded api_tool metadata calls

are not mistaken for local MCP calls. Older descriptors are refused rather than mixed.

4: adds a turn-level array naming each local connector request.

5: adds the Fiber conversation id plus canonical rendered assistant messages.

6: adds request-id ownership evidence used by deterministic MCP attribution.

7: keys streaming commentary and native activity by ChatGPT thought/message identity,

   so React row replacement, raw text UUID rotation and refresh cannot mint duplicates.

## `FIBER_MAX_TURNS`

Assistant turns whose per-call evidence is accepted from one scan.

## `FIBER_MAX_CALLS`

Connector requests accepted for one turn.

## `fiberRows`

Descriptors from the last successful scan, keyed by the stamp on their row.

## `fiberTurns`

Per-turn descriptors from the last scan, keyed by the ephemeral stamp on its section.

## `fiberScanToken`

Exact scan frame those two descriptor maps came from.

## `fiberPresent`

Off until the helper answers once, so a browser without it behaves exactly as before.

## `fiberRepairAt`

Avoid turning a missing MAIN-world helper into one script injection per observer tick.

## `FIBER_SETTLE_MS`

How long a finished turn keeps being re-read for request ids that were not there yet.

`metadata.request_id` is the only ownership evidence there is, and ChatGPT publishes it
on its own schedule — usually while the turn runs, sometimes seconds after it ends. The
window is a ceiling, not a schedule: scanning stops the moment every call on screen has
an id, so a normal turn pays nothing for it. Ninety seconds is chosen against the live
failures, where the id landed twenty seconds after the turn completed and, in one case,
only when the page was reloaded two minutes later; anything unresolved by then is not
coming without a reload, and the deterministic repair pass will place it if it ever does.

## `fiberSettled`

The turn identity to attribute a settled-window scan to, from finishGeneration.

## `callsReported`

Message ids whose per-call evidence has already been reported. Every scan re-reads the
whole turn, so without this the same request would be re-sent on every poll.

## `requestOwnersConfirmed`

Exact request ids the app has ACKed as owned by a concrete conversation.

## `requestOwnersPending`

One in-flight ownership handshake per conversation/request id.

## `requestOwnerRetryAt`

Failed handshakes back off briefly instead of retrying on every Fiber mutation.

## `requestOwnerAttempts`

Failed handshake attempts per owner/request pair, so a permanently unplaceable id
 cannot turn refreshFiber() into a 2-second retry pump for the life of the tab.

## `messagesReported`

Last canonical browser snapshot sent for each ChatGPT assistant message id.

## `userAuthoredTimesReported`

ChatGPT-authored create_time already emitted for each stable user-message occurrence.

## `readDescriptor`

One descriptor, rebuilt field by field. Anything unexpected makes the row null.

## `readDescriptor > tool`

Checked, never capped. Everything else here is display text where a truncation is

harmless, but the tool name is an identity: shortening an over-long one until it

fits would turn a value that failed validation into one that passes it.

## `readTurnCalls`

One turn's per-call evidence, rebuilt field by field.

Same trust posture as readDescriptor, and it matters more here: this evidence decides
which *session* a recorded call is written into, so a page that could forge it could
pull another chat's work into this one. Nothing is copied through — the tool name is
checked against its pattern and never trimmed to fit, every other field is rebuilt with
its own bound, and a message id reported twice is dropped rather than resolved, because
two calls sharing one identity is a contradiction and picking one would spend the same
evidence twice.

What this may do is still bounded on the far side: it can say which conversation a call
this app already ran belongs to. It never writes an event, never names an agent, and
carries no argument value.

## `readTurnCalls > requestId`

ChatGPT's own id for the request, and its own creation time. The id is what lets

the app place the call in the chat that issued it; this script's own stamp is a

poll tick and cannot.

## `readTurnCalls > requests`

Bare request ids: every `metadata.request_id` in the turn, with no tool name attached.

`calls` above is the *renderable* view and needs a tool name to be one; this is the

attribution view and needs nothing but the id. ChatGPT stamps the id on the plain

assistant message as soon as a connector request is issued and only materializes the

`api_tool` row once its safety check clears — up to a minute later, long past the app's

fifteen second evidence window. Those ids are readable the entire time, and every one of

them belongs to whatever conversation this document is pinned to.

## `readTurnCalls`

A React replacement can expose the outgoing and incoming raw text messages in the

same model snapshot. They share the stable thought id but disagree on content, so

this scan is transitional. Drop that logical item and let the next scan reconcile it

rather than guessing which sibling is newer by order or text length.

## `askFiber`

Asks the page-context helper what it can see, and waits a moment for an answer.

One request in flight at a time, and a timeout that resolves rather than rejects: a
browser where the MAIN-world script never ran must degrade to the old behaviour, not
stall the paint loop.

## `askFiber > onMessage`

A descriptor frame and its DOM stamps are one transaction. Refuse a reply that

cannot name that frame; legacy numeric-only helpers then time out/repair instead of

being accidentally interpreted against the current descriptor indexes.

A duplicated index is a contradiction; keep neither rather than pick one.

## `settledTurnOwner`

Refreshes the cache. `null` means no answer — keep whatever was last known.

The per-call evidence is reported onwards from here rather than being kept for the
renderer's own use. It is the only thing that can tell the app a call it just ran
belongs to this chat when ChatGPT drew no row for it, and reporting is cumulative and
idempotent by message id, so repeating a turn's evidence on every scan costs nothing.

Which local generation a *settled* website turn belongs to, proved by its request id.

Only the turn this document is currently generating gets its local id from the live
lifecycle. Everything else used to be recorded with no turn at all, and that is a real
gap rather than a tidy conservatism: ChatGPT does not always expose a turn's thinking
headline in its message model while the turn is running, so the headline is first seen
long afterwards — in session `2026-08-21-ce135bff`, three and a half minutes and one page
load after the turn it describes. A row with no turn belongs to no group, and a group
missing a row ChatGPT is visibly showing cannot be proven complete, so one late headline
dropped that entire response back to ChatGPT's native rendering.

The join is ChatGPT's own `metadata.request_id` on the turn's connector calls, matched
against the calls the app has already recorded under a durable local turn. No time, DOM
position or "nearest turn" guess takes part: the answer is a single turn id or nothing.

## `backOffRequestOwner`

Makes request ownership an explicit acknowledged operation for the current live turn.

Fresh-chat ordering is the reason this exists. Live 2026-08-21, the real chat session
`2026-08-21-e24b18f3` existed before the first call, while normalized request
`77186fb4-bdda-4849-8cd7-879bb08a1617` still never reached the correlation registry and
every call fell into `2026-08-21-9d5892a4` (Unattributed activity). ChatGPT can expose a
connector request and its metadata.request_id while its internal clientThreadId still names the provisional
thread, then assign the real /c/<conversation-id> a moment later. Transcript delivery can
safely wait for that convergence; MCP attribution cannot, because the recorder has a finite
evidence window. Once both facts are simultaneously true in this document — a concrete
current route and the request id inside the assistant section this local generation owns —
send the exact pair to the app and require a read-back ACK before considering it placed.

This is intentionally live-turn-only. Historical/reloaded turns keep the stricter Fiber
conversation cross-check, so a stale mounted object from chat A can never be promoted into
chat B merely because B is the route currently open.

## `stampedFiberTurn`

The Fiber turn descriptor for a rendered page turn, resolved through fiber.js's own
scan stamp rather than through ChatGPT's `data-turn-id`.

`data-turn-id` is presentation metadata and the current virtualized renderer omits it
from perfectly readable assistant sections (see the note in fiber.js turnsOf). Every
ownership decision keyed on it therefore evaluates, silently, to `no owned turn` —
which is exactly how a whole chat's exact request ids landed in `Unattributed
activity` while the popup showed them as read: with no owned turn there is no
request-id -> conversation handshake, and the Fiber-conversation fallback is then
stamped onto every call and rejected by the recorder as a disagreement.

fiber.js marks each section it scanned with `data-clf-fiber-turn` = `scanToken:index`,
so the stamp is an exact, non-positional DOM<->Fiber anchor tied to one descriptor frame
whether or not the page id is present. Ambiguity (two nodes of one page turn pointing at
different descriptors, or an index shared by two descriptors) still answers null; no
positional or clock guess is involved. Ephemeral join only — the scan-qualified stamp is
never written into recorder evidence.

## `confirmLiveRequestOwners`

Judge each request id on its own read-back. This additionally required

`data.complete === true`, which is a *batch* verdict: a single id the app could

not place (a sticky conflict, or a call it has not ingested yet) threw away the

confirmation of every other id in the same message and re-queued them all.

`app` becomes green only after the app has read the exact mapping back. This is a

stronger diagnostic than the old "Fiber parser saw an id" indicator.

## `refreshFiber > routeConversation`

A bound chat can briefly lose its /c/<id> route during React/router churn, and a real

navigation to a fresh composer has the exact same pathname until ChatGPT assigns the

new conversation id. While that identity is unresolved, fail closed: emitting Fiber

evidence under the old id is how the first turn of chat B was durably filed into chat

A. A fresh, never-bound composer still scans normally because `conversationId` is null.

## `refreshFiber > askedEpoch`

The page-context round-trip can settle after ChatGPT navigates this tab. Capture the

logical chat before crossing that async boundary so an answer read from chat A can

never be emitted under chat B's conversation id.

## `refreshFiber > now`

One missed reply is not proof the helper is gone: a busy main thread can outlive this

bounded poll. Keep the last proven state while the worker attempts a repair. Only a

completed repair attempt that still cannot round-trip (or an explicit repair failure)

downgrades health; otherwise a transient timeout would flicker Overwrite and could

falsely complete interim prose through the degraded DOM fallback.

## `refreshFiber`

`unknown_message` is compatibility with an older service worker during extension

update. It has not actually tested the helper, so preserve the last proof until the

update recovery path installs the matching worker. Every current worker returns a

definitive success/failure for repair_fiber.

The route can move before observe() has had a chance to update our local conversation

state. Epoch/conversation checks alone therefore are not enough: in that window they

still both say A while the Fiber tree already belongs to B.

## `refreshFiber > ownedPageNode`

Capture the one page turn this document owns before filtering by Fiber's own conversation

field. Ownership can be live *or just settled*: a fresh chat may publish the request id,

finish, and only then receive its real /c/<id>. The local generation/settled tombstone is

exact document evidence, so this one turn may survive that temporary provisional mismatch.

Historical turns still get no exception.

Resolve it from the DOM node, not from `data-turn-id`: the node is what this document

actually owns, and its `data-clf-fiber-turn` stamp names the descriptor exactly even

when the virtualized renderer published no page turn id at all. The page-id match

stays as the fallback for a scan whose stamps have not been applied yet.

## `refreshFiber > requestOwnerTurn`

A connector request first appears on the user-message branch that opened the generation.

ChatGPT can also mount the response section before it mounts the Stop control, which puts

that section in the generation baseline. Both sections have exact scan stamps. Use their

descriptors only for the app-confirmed request-id handshake; neither acquires recorder

ownership through this path.

## `refreshFiber`

Validate ownership per Fiber object, not per scan.

Live failure, 2026-08-21: the popup showed the exact request id for every call in this

chat, yet all of those calls landed in `Unattributed activity`. readTurnCalls() had in

fact read the ids correctly. The loss happened here: one stale React object left mounted

from another conversation made this function reject the *entire* Fiber answer, including

the current conversation's exact request messages. The recorder then waited its bounded

request-id grace period for evidence we had deliberately thrown away and filed the call

as unattributed. A reload/navigation artifact was therefore stronger than exact identity.

The URL is already pinned across the async round-trip above. A descriptor carrying a

different concrete conversation id is individually stale and is discarded, with one

narrow exception: the newest turn already bound to this document's live generation may

still carry the fresh chat's provisional client thread. That turn is retained only so

confirmLiveRequestOwners() can perform the explicit request-id -> real-route handshake;

historical mismatches are still discarded. An absent/non-concrete id keeps the old

conservative behaviour. No clock, active-tab or tool-name fallback enters the decision.

## `refreshFiber > acceptedCalls`

Diagnostics begin only after the scan has passed route/epoch validation and stale

cross-conversation objects have been removed. readTurnCalls() is a validator, not proof

that an object belongs to this tab: marking `read` while parsing was the reason the popup

could show a request id as picked up even though refreshFiber() then discarded it before

the app ever saw it.

## `refreshFiber > activeLocalTurnId`

Fiber names turns with ChatGPT's page `data-turn-id`, which the live page reuses. The

recorder, deliberately, names the live generation with our durable local `g-...` id.

Never write the recycled page id into recorder evidence as though it were that durable

identity. Only the *newest* Fiber turn matching the assistant section this local

generation is currently bound to may inherit `turnId`; historical/reused matches still

prove the conversation made the call, but carry no durable turn id.

## `refreshFiber > ownerCalls`

Ownership evidence is no longer gated on `activeTurnIndex`.

Live failure, 2026-08-21: `activeTurnIndex` required a non-null page turn id, so on

a virtualized render it stayed -1 for the whole conversation and this handshake —

the only path that puts a request id into the app's durable correlation registry —

simply never ran. Every call in the chat then fell to `Unattributed activity`.

The handshake's own safety does not come from the local turn binding; it comes from

`ownerConversation` being this document's pinned concrete route and from the app

reading the exact pair back. So confirm every call whose Fiber descriptor names

exactly this conversation, plus the one turn this document owns (which may still

carry a fresh chat's provisional client thread). A descriptor naming a *different*

concrete conversation is still never promoted. One batched message per scan.

Both views of the turn feed it: the labelled connector rows, and the bare

`metadata.request_id` sightings that have no row yet. The tool name is not part of

the join — the app maps request id -> conversation and nothing else — so requiring

one only delayed the mapping until ChatGPT's safety check released the `api_tool`

message, which is precisely the window the app spends deciding the call is

unattributed. Labelled rows go first so the id carries its tool when both exist.

## `refreshFiber > ownedPageConversation`

`ownedPageTurn` has one deliberately narrow exception to the ordinary conversation

filter: on a fresh chat, the real /c/<id> can exist while that live turn's React branch

still carries a provisional client thread id. The explicit /correlations handshake is

what distinguishes that harmless race from a stale Fiber object belonging to another

chat. Do not let the ordinary fire-and-forget tool_evidence path race ahead of that

verdict: it would re-assert the URL conversation, bypass a rejected handshake and turn

an already-proven request owner into a sticky conflict.

## `refreshFiber`

The ownership read-back added a new async boundary to this scan. Re-prove the same

document/route before any observation from the pre-await Fiber frame can be emitted.

A terminal message can finish the local turn before ChatGPT removes a stale Stop

control. While that latch is active, observe() keeps Fiber probing the newest visible

page turn. If Retry/Regenerate produces a newer public website message, the descriptor's

endMessageId changes (or becomes null) and the old terminal object no longer blocks a

genuine new generation. Exact page-model identity only; no timer/DOM-position guess.

## `refreshFiber > fresh`

A mismatched owned turn is admissible only as a provisional-first-turn candidate.

Its request id must have survived the app's explicit owner read-back before the

transcript channel may repeat that evidence. A rejected/stale id is simply omitted;

the already-proven owner remains authoritative and no sticky conflict is manufactured.

## `refreshFiber`

What the settle window is waiting for, decided from the scan itself rather than from a

timer: a connector request the page model has not yet stamped with its request id. When

every visible call has one there is nothing left to re-read, so the window closes now

and an ordinary turn costs no scans at all after it ends.

## `refreshFiber > settledOwners`

Assistant prose and ChatGPT-native thinking/activity are one interleaved page-model

stream. Fiber validates them separately, but each item carries its original model

ordinal so we can restore the exact order before recording. Keeping two independent

loops here was the first-interim corruption: a scan that discovered a thinking headline

and the paragraph after it always journalled the paragraph first.

Resolve settled-turn ownership across the whole scan before using any of it.

`settledTurnOwner` claims a page turn for the local turn that recorded its request

id, which is exact only while an id names one request. ChatGPT reuses a single

`request_id` across the retries within a turn — live 2026-08-21, session

`2026-08-21-204027d1` had one id on three calls and a second on two — so after a

Retry several distinct page turns resolve to the same local turn, every one of them

emits its prose under that id, and the app paints one answer twice.

A local turn can own exactly one page turn. When more than one claims it, none of

them is proven, so all of them drop to unowned — the same fail-closed answer

`settledTurnOwner` already gives for an ambiguous id. The live generation's own

binding is authoritative and is seeded first, so a settled turn can never take a

turn id out from under the turn currently being written.

## `refreshFiber > localOwner`

The live generation owns the turn it is writing; a settled one is claimed only by

ChatGPT's own request id. See settledTurnOwner().

## `refreshFiber > corroboratedTerminal`

`endMessageId` identifies the one public assistant message that actually ended the

turn. Earlier public updates remain partial even after the turn later completes;

upgrading every message in a completed turn to `final:true` made interim prose look

like a sequence of finished answers and could let recovery treat the wrong one as

completion evidence.

## `refreshFiber > owner`

The transcript is independent of MCP correlation and must be durable as soon as

ChatGPT exposes a public message id. A thought parent is a stronger logical anchor

when available, but it is not permission to record: waiting for it dropped the

first visible interim whenever ChatGPT replaced that native row with a tool block

before the parent became observable. Raw website ids therefore remain valid

canonical ids until/if Fiber can provide the stronger parent identity.

Ownership is part of the observation. A Fiber message can become visible a scan

before generationTurn() can bind the React section; if byte-identical content alone

were the dedupe key, that first unowned snapshot permanently prevented the later

exact local turn id from reaching the recorder. The recorder upsert is expressly

able to promote the same canonical message when stronger ownership arrives.

## `refreshFiber`

create_time is stamped by ChatGPT's server clock while turn/tool events use the

machine clock. They are not guaranteed to agree: the live 2026-08-25 turn recorded

this response 14 seconds before the user message that caused it. For a current or

locally-owned turn, first observation is the comparable clock. Historical backfill

has no local turn anchor, so it keeps authored create_time instead.

ChatGPT's own message model is stronger completion evidence than the renderer's Stop

button. If the final assistant message says `end_turn:true`, close the exact local

generation even if a stale Stop control remains mounted. Final message/activity

revisions above have already been emitted, so do not trigger a second Fiber final pass.

## `fiberFor`

What the page says about this block, or null.

## `fiberTurnFor`

The Fiber turn descriptor attached to this rendered assistant turn, or null.

This is an ephemeral DOM↔scan join only. Durable identity remains the ChatGPT website
ids inside `messages`/`activities`; the scan reference is never written to the recorder.

## `fiberTurnForNode`

Fiber turn descriptor stamped onto exactly one rendered assistant section.

## `recordedCallsFor`

Decides which recorded call belongs to which block. Pure, so it can be tested.

`blocks` is one `{ callId, original, hidden }` per rendered tool block, in DOM order;
`calls` is the app's recorded calls for the same turn, in the order they ran.
Returns `[blockIndex, call, hiddenCalls]` triples to apply.

**A row is a group, not a call.** ChatGPT folds a run of calls into one row — observed
live as `4 earlier tool calls hidden` over a `collapsedSameToolCallCount: 4`, so five
calls behind one row. `hidden` is that count, from the page's own client state (see
fiberFor). It defaults to 0, which is the ordinary row and the behaviour everything had
before. The prop is named for a run of calls to the *same* tool and that name is not
reliable: the live page folded a `list_resources` call under an `agents` row. So
it is a count of what the row stands for and never evidence of which tools those were.

That the row *represents* the last call of its group, not the first, is what the
"earlier … hidden" wording means, and it decides which call's label goes on the row.

The rules, in the order they are tried:

 · A block already bound to a call keeps that call, along with the `hidden` calls
   immediately before it — groups are contiguous in run order by construction, since
   ChatGPT only folds *consecutive* calls to the same tool. Labels must not move
   around between repaints, and a block whose call has scrolled out of the feed keeps
   what it has rather than being handed somebody else's.
 · If the unbound blocks and the unmatched calls come out even — counting each block
   as the `1 + hidden` calls it stands for — they pair up in order. This is the strong
   signal and it is what the old code required, except that the old code counted every
   block as one call and so fired on mismatched sets whenever anything was collapsed.
   That produced confidently wrong labels, which is worse than the wall of "Called
   tool" it replaced.
 · Otherwise only the blocks ChatGPT renders *identically* are matched, in order,
   as far as they go, and the run stops at the first folded row. That is the "wall of
   Called tool" case, where the page is saying nothing that could be overwritten, and
   where nothing has reconciled — so a fold count cannot be spent as if the calls it
   counts were the ones waiting in front of it. Blocks ChatGPT has named itself are
   left alone — and, crucially, no longer stop the rest of the turn being matched.
   A tie between two equally large groups is genuinely ambiguous, so nothing moves.

Over all three, one veto: **a row never takes a call the page says it did not make.**
`block.tool` is the tool named by that row's own Fiber descriptor, and it is evidence
about that row and no other — it needs no counting, no ordering and no reconciliation
to be true. Every rule here is ultimately an argument from position, and position is
exactly what goes wrong when the recorder's view of a turn and the page's view of it
are not the same set of calls. Observed live on two separate chats: a row whose
descriptor said `screenshot` wearing a recorded `list_windows`, and a row whose
descriptor said `run_powershell` wearing a recorded `computer`, each one the single
bound row on its page and each one arrived at by a rule that "fit". A blank row is a
missing label; a wrong row is a lie about what this machine did.

The app's recorded calls for one visible assistant turn.

`data-turn-id` belongs to one page load and to nothing beyond it: a turn streams as
`g-1s6atlm1inbjf2-0-1` and the very same turn comes back as
`request-WEB:<load-uuid>-<n>` once the tab is refreshed. So after a reload the recorded
turn ids matched no visible turn, every block fell through to applyPageLabel, and a
chat that had been fully relabelled a second earlier came back wearing nothing but
ChatGPT's own quiet names. Nothing was switched off; the join had simply expired.

ChatGPT's connector request id is the durable half of that join, and both sides already
hold it: the app records it from the `x-request-id` on the MCP request, and the page
carries the same value on the tool message's own metadata (see readTurnCalls). It is
ChatGPT's identifier for the request, not an observation of ours, so it means the same
thing before and after a refresh.

Two conditions, both the ones anchoredRenderForTurn already relies on. The turn must
name exactly one request — several is a turn this cannot order — and the request must
not already have been claimed by an earlier turn in this pass, since one response's
calls cannot belong to two visible turns. Where either fails the turn keeps ChatGPT's
own labels, which is the same outcome it had before this fallback existed.

Run order, which is the order planLabels pairs against. `seq` is the app's own

append-only sequence, so it says which call ran first without consulting the page.

## `planLabels > hiddenOf`

How many calls this row folded away behind the one it shows.

## `planLabels > group`

`[representative, hidden]` for a run of calls, which the row shows last-first.

## `planLabels > contradicts`

Whether the page's own name for this row rules this call out.

Only when both are known and they differ. An absent descriptor — no helper, an
unreadable row, a truncated payload with no result yet — says nothing either way,
and must leave every rule exactly as it behaved before the helper existed.

## `planLabels`

Its call has scrolled out of the feed. Leave the block alone and, since the call

is not in `calls` either, let the rest of the turn match around it.

This row is already wearing a call the page says it did not make — matched in an

earlier paint, before the descriptor for it had arrived. "Never move a label"

exists so labels do not shuffle between repaints, not so a wrong one can outlive

the evidence against it. A null call is the plan's instruction to take it back

off; the call itself stays unconsumed, so it is free to land where it belongs.

The counts coming out even is the strong signal, but it is still only arithmetic,

and one row whose descriptor names a different tool than the call this pairing

would hand it is proof that the two sequences are not the same sequence. The rest

of the pairing rests on the same assumption, so none of it is applied.

Reaching this branch means the two sets did not reconcile, and a folded row is

exactly where that stops being survivable: `hidden` says how many calls the page

shows this row in place of, and nothing here proves those calls are the entries

sitting in front of it in `pending` — the recorder may never have seen them at

all. Consuming them on that assumption shifts this row's label and every later

one. So stop at the first folded row instead. It does not go generic: it keeps

the name the page's own descriptor gave it, which is evidence about that row

alone and needs no reconciliation to be true.

Same reasoning one row at a time: this is the weakest rule in the file, so the

page naming a different tool ends the run rather than skipping an entry — every

row after this one would be walking at an offset nothing here can measure.

## `originalLabel`

What ChatGPT itself called this block, before we touched it.

## `applyLabel`

Turns ChatGPT's generic tool header into the same semantic shape as the app:
icon + strong title + secondary input/detail + result metric. The app remains the
source of truth for the words; this page code only lays out the summary it receives.

The outcome is an attribute as well as a colour, so a failed call can be made to

look failed without depending on a tone class that also means other things.

## `applyLabel > whoNode`

Which agent ran it. A run with a prime and two workers puts three streams of calls

into one chat, and until now the transcript said three tools ran and nothing about

who ran them — so a worker's mistake read as the prime's. Absent on an ordinary

chat, where there is only one possible answer and a tag saying so is noise.

## `applyLabel > whenNode`

The time the app ran the call, on this machine's clock — the one thing the appended

"Local timeline" block carried that the rows themselves did not. Now that it is here,

the rows are the transcript and the block is not needed (T-16).

## `applyLabel`

ChatGPT draws one row for a run of calls to the same tool, so this row is the last

of several. The other four are not a footnote about this row, they are calls that

happened, so the chip opens them underneath it.

## `agentText`

The agent to name on a row, or '' when there is only one possible answer.

The app attributes this itself, having run the call, so unlike anything from the page
it is authoritative. It is still bounded before going on screen: an id long enough to
push the tool's own name out of the row would hide the thing the row is for.

## `clockText`

`HH:MM:SS` for a recorder timestamp, or '' if there isn't a usable one.

## `setFolded`

Puts the calls a row folded away underneath that row, opened in place.

This is what is left of the appended "Local timeline". That block sat at the bottom of
the turn restating rows which were already on the page a few pixels above it, so it was
a second and worse transcript rather than more of the first one — and ChatGPT's own
progress captions, which made up its other half, are read straight out of the reasoning
box the page is already showing. Copying either back onto the page was duplication.

The calls that genuinely had nowhere to appear are these ones: the calls ChatGPT
collapsed into a neighbour, which exist in the app's record and in no visible row. They
belong inside the row that swallowed them, so that is where they go.

The chip sits inside ChatGPT's own header button, so its click would also open the

row's card. Ours is a separate control with a separate meaning, so it takes the

event: the alternative is a chip that cannot be clicked without doing something else.

## `setFolded > header`

Outside the header button, so the list is not inside a control that toggles the

row's own card, and a click on a line of it does nothing at all.

## `foldedRow`

One folded call, in the same shape as the row it is folded into.

## `foldedRow > who`

A folded run is where agents get mixed up most easily: ChatGPT collapses by tool

name, which says nothing about who called it, so one row can hide two agents' work.

## `applyPageLabel`

Names a row from ChatGPT's own record of the chat, when the app has nothing to say.

This is the case that made relabelling look broken in every chat but one: the local
recorder only ever holds the slice of a conversation it observed live, so a chat that
has been going for days shows connector rows for calls that were never recorded here.
No matching rule can fix that — there is nothing to match against.

What it deliberately does *not* do is dress the result up as the app's own. There is
no result, no duration, no outcome and no summary, because the app did not run this
call; it gets the tool's name, a quieter treatment than a matched row, and a tooltip
that says where the name came from. If a recorded call turns up for this block later,
applyLabel replaces all of this — the recorder is authoritative wherever it has an
entry, and this block stays unbound precisely so that can happen.

## `releaseLabel`

Takes a recorded call's label back off a row, leaving what ChatGPT drew.

The one caller is a row whose own descriptor names a different tool than the call it
is wearing, so the label is known to be wrong rather than merely unproven. Leaving it
would be the single outcome worse than "Called tool": another call's name, in this
app's own styling, with a duration and an outcome, over work it did not describe.

`clfOriginal` is deliberately kept. It is what ChatGPT said before anything here
touched the row, applyPageLabel wants it for the tooltip, and re-reading it from a
label this code has already overwritten would preserve the wrong name forever.

Cleared too, so applyPageLabel treats this as a row it has never named and puts the

page's own tool name on it in this same pass.

## `unpaint`

Gives every row this app has named back to ChatGPT.

The disabled half of paint(), and it runs the restore rather than merely skipping the
loop for the same reason renderStreams() does: a switch flipped off mid-session has to
undo what it did, or our labels stay frozen on the page for the life of the tab.

## `paint`

Presentation, all of it. applyLabel and applyPageLabel overwrite ChatGPT's own tool

name, add this app's classes, title and block styling — so they belong behind the

same user-controlled switch as the stream renderer, not merely alongside it. A

relabelled row is a visible claim about that record, so Overwrite OFF must release it

too. Capture is untouched: the identity stamps reportPageTools writes are

invisible and keep flowing with the renderer off.

With no recorded calls and no page evidence there is nothing any of this could say.

ChatGPT's own request id, which unlike a turn id outlives the page load that saw

the call run. Indexed for every entry that has one, including the calls whose

local turn id was lost — those are exactly the ones a reload leaves stranded.

A call the app could not tie to a turn it can see. Attribution 'inferred' never

carries a turn id, so this one test covers both.

## `paint > spentRequests`

Requests already handed to a turn in this pass. One request, one turn.

## `paint > hidden`

How many calls this row folded away. Only the page's own client state knows,

and only when the MAIN-world helper is there; 0 is the honest default and

is exactly the behaviour this had before that helper existed.

## `paint > tool`

The tool this row's own descriptor names, which lets a match be refused on

evidence about the row rather than on where it sits. null whenever the page

did not say, which is the same as not asking.

## `paint`

Rows the app cannot account for. In a chat older than this app's record of it —

which is most of a long-running chat — that is nearly all of them.

## `trimEntries`

Keeps the newest recorded calls and forgets the rest, feed and index together.

## `chronological`

Pulls this chat's recorded activity from the app and paints it onto the page.

Everything below the first `await` belongs to the conversation that was current when
the request went out, and to nothing else. Without that check a reply requested for
chat A could come back after the tab had moved to chat B and repopulate `entries`,
`job` and `bootstrap` from A, then fold what it took to be the bootstrap
instruction — which in chat B is the user's own first message — and paint A's tool
labels onto B's rows. `resetConversation()` cannot prevent this: it clears state, but
a request already in flight is not state, and it lands afterwards.

Both the id and the epoch are checked. The id alone would pass for A → B → A, which is
one back button away and would apply a reply from a genuinely different visit.

Reading order for one window of the app feed. Mirrors `src/shared/chronology.ts`; the
two must stay identical, because this stream and the desktop transcript are the same
record and may not disagree about its order. See that file for why the reordering is
turn-local and why sorting the whole feed by time would corrupt reloaded history.

## `chronological > rank`

The message that ended a turn is the last thing in that turn by definition, so it is

placed there rather than by the `create_time` ChatGPT stamped when it *opened* the

message — which can precede a connector call the same turn still had to make. See the

long note on `closing()` in src/shared/chronology.ts; the two must not disagree.

## `chronological > activeAnchor`

`bySeq` is already ordered. Carry the newest turn start forward instead of rescanning

the whole retained stream for every untagged row. Starts at the same canonical position

become active only when the position advances, matching the old strict-`<` boundary.

## `trimStream`

Keeps the app-owned render feed bounded while preserving reading order.

Fiber refresh runs every second while generating. Its settled-turn join used to scan

all 4,000 retained stream rows once per visible Fiber turn just to answer one request-id

ownership lookup. Build that exact fail-closed relation once when the stream changes.

## `streamTurnGroups`

Groups the app feed by its own turn lifecycle, ignoring ChatGPT's reusable DOM ids.

This is what makes a reload survivable: `settledGenerations` is a WeakMap owned by one
page lifetime, while the app's `turn_start` / `turn_end` events are durable. Visible
assistant turns and recorded app turns are both chronological lists, so the renderer can
align their newest tails even when no in-memory node→generation mapping survived.

Turns are indexed by their durable id, not tracked with a pointer at the newest one. A
tool call is appended only once attribution has resolved, and the grace window for that
is 5 s — long enough for the user to have sent the next message already. A pointer at the
newest open turn would hand that call to the turn after the one that made it.

## `streamTurnGroups > owner`

Membership is by durable id and nothing else. An event naming a turn this feed

opened belongs to that turn however late it lands and whatever has started since;

an event this feed cannot name belongs to no group at all.

The alternative — dropping an unowned event into whichever turn is open where it was

observed — is a guess, and it is the guess that made reloads swirl: backfill re-reports

historical answers under ChatGPT's own recycled request ids, and by position those land

in the live turn. An unattributed tool call has the same shape with no id at all. The

renderer falls back to ChatGPT's native rendering for a turn it has no group for, so

the cost of refusing is a row rendered natively; the cost of guessing is a wrong

transcript.

## `streamTurnGroups`

Request-id proves which conversation owns a tool call. ChatGPT's own creation/start

timestamps then decide where that already-owned event sits in the conversation's

chronology when a local turn id was lost to reload/lifecycle churn. This is ordering,

not identity: calls with no exact request id stay ungrouped, and there is no seq/DOM/

"nearest turn" fallback. A call before the first known turn likewise stays ungrouped.

## `streamTurnGroups > closing`

Same reading order as chronological(): the message that ended the turn closes it,

whatever `create_time` says, because a turn cannot continue past its own last message.

## `userAnchorForTurn`

The one durable user-message boundary immediately preceding a visible assistant turn.

Image/file attachments can expose their own page message object inside the same

user turn. The recorder intentionally stores only authored user text as a durable

anchor, so an attachment-only id is not a second conversation boundary and must

not make this response ambiguous. Intersect with the app's durable anchors first;

two *recorded* user messages in one visible turn remain ambiguous and fail closed.

A user turn with no stable id cannot anchor anything. More than one stable id is a

renderer transition/branch we also refuse to guess through. Attachment-only page ids

are excluded above because they are not authored-message boundaries in the recording.

## `anchoredRenderForTurn`

Reconstruct one website response from the stable user message that caused it.

The local lifecycle is intentionally allowed to be fragmented. Reloading mid-response,
a transient interrupted marker, or adopting an already-open turn can mint another local
turn_start even though ChatGPT is still answering the same user message. The page's
stable user-message id is the durable boundary the recorder already captured before any
of those local starts.

One group between this user anchor and the next is unambiguous. With several groups we
additionally require the visible Fiber turn's single response request id, then union only
groups in this exact user interval that contain that request id. This handles the live
2026-08-19 failure (one request split by reload/lifecycle churn) without merging a genuine
regenerate/retry, which gets a different response request while sharing the same user.

## `anchoredRenderForTurn > candidates`

A generation that produced nothing is not a candidate reconstruction of a visible

response. ChatGPT re-mounting its stop control for a couple of seconds — which a page

load can do on its own — opens and closes a local generation with no message, no

activity and no call in it. Counting that as a second candidate forces the request-id

tie-break below, and a plain answer that called no tools has no request id to offer,

so a phantom two-second turn could veto the reconstruction of the real one.

## `anchoredRenderForTurn`

During a live turn, do not let an activity pull that has only part of the response hide

the section currently being written. Wait until the app feed includes the exact local

generation this document owns, then reconstruction can safely take over wholesale.

## `visibleStream`

The store already supplies canonical logical items; rendering performs no dedupe.

## `websiteKey`

The exact durable stream key carried by one stable website object.

## `strongStreamIdentityKeys`

Stable turn-local website objects represented by one app-owned stream.

## `priorStreamRootCompatible`

Whether a reused native assistant section may keep pointing at its previous sibling root.

React can move/reuse the same section across a newly-authored user row. The section keeps
`data-clf-stream-key`, but that attribute is only presentation ownership, not response
identity. If Fiber/canonical capture now names a disjoint stable website message/activity,
inheriting the old key rewrites the already-correct sibling *above* the user with the later
response. Request ids are deliberately excluded here because ChatGPT reuses them across
retries/turns; only turn-local website objects can prove continuity.

No stored stable identity means this root predates the guard or was tool-only. A current

stable website object is stronger than that stale section attribute, so fail closed and

let canonical identity mint/choose the correct sibling instead.

## `streamRenderIndex`

One render-pass index over the local stream.

`websiteRenderForTurn()` used to repeatedly filter all 4,000 retained stream entries for
every message/activity/request of every visible turn. A long chat with a few dozen items
per turn therefore turned one one-second repaint into millions of main-thread predicate
calls, exactly while ChatGPT was also trying to virtualize/navigate its own transcript.
Build the exact-id join once and keep each turn lookup proportional to the keys it owns.

## `websiteRenderForTurn`

Exact app-stream reconstruction for one visible Fiber turn.

Stable ChatGPT message/thought/request ids are the join. This deliberately has no time,
DOM-position or tail fallback. Broken 1.8.2 logs can contain canonical assistant/activity
rows with `turnId:null` after a premature local turn_end; those rows are still exact
website objects, so dropping them merely because lifecycle ownership was lost makes
Overwrite swallow text the recorder actually has.

Safety against the historical replay bug is set-complete: without an already-proven
localGroup, *every* stable website key currently visible in the descriptor must exist in
the app stream. A React replacement that briefly exposes an old recorded object plus a
new not-yet-recorded object therefore fails closed instead of replaying the old turn.
When exact keys identify one durable group, orphan exact rows are promoted to that group
for rendering only so chronology can put a prematurely-recorded turn_end back at the end.

Overwrite is presentation, never a reason to make ChatGPT disappear. Without the page

model descriptor we cannot prove that the local stream is complete for this visible

turn, so keep the native turn untouched rather than hiding it behind a partial group.

## `websiteRenderForTurn > strongKeys`

Website message/thought ids are turn-local objects. `metadata.request_id` is not: a

user can interrupt an in-flight response and ChatGPT can keep the same request id

across the next visible assistant turn. Session 2026-08-19-e1052dd7 captured exactly

that shape: one request id across three honest local turn groups plus null-turn calls.

Treating that response-level id as a turn-local join made every historical renderer

reject the turn as soon as a second group existed, which is why a fully reconstructed

turn could collapse back to mostly-native ChatGPT after the next user message.

## `websiteRenderForTurn`

One Fiber turn describing two different response requests is a React transition, not a

durable identity. Fail closed rather than choosing whichever request happens to be last.

Missing one page-authored item means reconstruction is incomplete, even when an

in-memory local turn id is already known. The old exception for `localGroup` is what

let one tool call hide an assistant response that the recorder had not captured yet.

## `websiteRenderForTurn > requestKey`

A request id can prove a group only while it names exactly one group. If stable

message/thought identity (or this document's live/settled node ownership) already chose

a group, the request id is merely corroborating response metadata and must never veto

that stronger choice. In particular, do not add every exact request match to `matched`:

that would paint the next interrupted user turn's calls into this one. Orphan calls are

already recovered into the correct time window by streamTurnGroups(), so selecting the

chosen group's entries below keeps them without guessing here.

## `websiteRenderForTurn`

Exact orphan-only data is sufficient to reconstruct the website-authored rows even if

a broken old log has no surviving local lifecycle group at all.

A stable website object recorded under a *different* explicit local turn contradicts

the chosen group. Null is recoverable; another durable id is not.

## `websiteRenderForTurn > recovered`

Give exact orphan rows the chosen id only in this render copy. That lets the shared

chronology contract place a false-premature turn_end after the later website rows while

leaving the durable session data untouched and auditable as originally recorded.

## `hasUnrepresentedFiberCall`

True only when the local replacement contains every page-authored item we can identify.

The native DOM stays visible on uncertainty. This is intentionally stricter than the old
renderer: an incomplete local transcript is useful in the app, but it is never sufficient
evidence to hide the source transcript the user is currently reading.

Whether Fiber has already exposed a connector call that the local replacement cannot show.

This is different from an ordinary transient incomplete scan: an exact new request appears
in ChatGPT's page model before the MCP handler can return and before recordToolCall() can
append it to /activity. Keeping the previous overwrite mounted in that window hides the only
current representation of the call. A newly observed unidentifiable call is equally unsafe.

## `completeReplacementForTurn > key`

A call without ChatGPT request identity cannot be proven complete. Leave that turn

native instead of falling back to time/position/cardinality matching.

## `completeReplacementForTurn > nativeAssistant`

If ChatGPT visibly has authored assistant prose but Fiber did not identify even one

model message, hiding the native prose would be destructive by definition.

## `appendRenderedHtml`

Captured ChatGPT HTML is preserved semantically but treated as untrusted on replay.

## `OUR_CONNECTORS`

Whether a Fiber descriptor names one of *this* app's connectors.

Kept in one place because getting it wrong is silent and total: 1.7.1 split the model
surface into a Core and a Desktop connector, and while this test still spelled the
single pre-1.7.1 name, no descriptor on any page matched it. Every call then looked
like a stranger's — so it produced no attribution evidence and, worse, local rows were
classified as ChatGPT-native activity and re-recorded as the assistant's own captions.
`app_name` comes from the protected-resource metadata this app serves, not from what
the user typed into ChatGPT, so these are this app naming itself.

Exact names, never a prefix: `Chat On Steroids Backup` would be somebody else's
connector, and a prefix test would have this app vouch for its traffic.

## `presentationScrollContainer`

One visible turn whose viewport position should survive an idle Overwrite repaint.

Prefer a user turn: Overwrite mutates assistant sections only, so the user's question is
a stable ruler below any historical assistant height that changes. The fallback still
helps in a viewport containing only one long assistant response.

Keep walking; the window/document fallback below needs no computed style.

## `presentationViewportAnchor > score`

Prefer the first fully/partly visible turn below the top edge. If every candidate

starts above it, choose the one whose top is closest to the viewport.

## `restorePresentationViewport`

Counteracts only the layout delta caused synchronously by this presentation pass.

Presentation compensation is best effort; never make rendering depend on scroll APIs.

## `renderStreams`

Do not mount chat A's durable stream into a fresh-composer DOM while its future chat B

still has no route id (or after the route changed before observe() processed it).

Keeping the existing DOM untouched also preserves the harmless transient-null case.

## `renderStreams > enabled`

The app owns presentation while Overwrite is on. ChatGPT's DOM stays alive underneath

as the recorder's observation source, but it contributes zero visible ordering or

prose: the local event stream is rendered exactly in the order the app returns it.

## `renderStreams`

Historical sections are mounted/unmounted *because* a user is moving the viewport.

Mutating those fresh mounts during the same wheel/touch/key burst changes document

height underneath browser scroll anchoring and is the source of the live up/down jump.

Existing synthetic roots are frozen for the same reason: Fiber can fill in while the

gesture is active, but presentation waits until the reader has stopped moving.

## `renderStreams > assistantTurns`

A stable `data-turn-id` is not required for presentation. ChatGPT transiently and, in

some renderer builds, permanently exposes assistant sections without one. The preceding

user message id is a stronger durable boundary anyway, so an id-less response with an

exact user anchor must still be reconstructable instead of randomly falling back native.

## `renderStreams > painted`

Which reconstructions have already been painted in this pass. See the dedupe below.

## `renderStreams > localId`

Through the generation key, not the page's turn id. Everything this script reports

is now filed under a locally minted key, because ChatGPT reuses `data-turn-id` from

one turn to the next; comparing the DOM id against that key matches nothing, so the

live turn was never recognised as live and the reconstruction it is for — the page

ordering, the commentary in its own place — never ran at all.

## `renderStreams > identityRender`

The active newest turn is owned only by the local generation this document observed.

While generationTurn() cannot bind it yet, leave ChatGPT native. A stale Fiber stamp

or settled node tombstone can describe the previous turn during React reuse, so

website-id reconciliation is deliberately reserved for historical/reloaded turns.

## `renderStreams > anchorComplete`

A user-message anchor is excellent at finding the right *window*, but it can include

an orphan website row that has not yet been re-homed into the local group. Conversely,

websiteRenderForTurn() deliberately promotes exact orphan rows into the chosen group's

render copy. Preferring anchorRender unconditionally threw that recovery away: one

late/reload-only thinking headline could make the anchor candidate incomplete and drop

the entire turn back to native even though the identity reconstruction was provably

complete. Pick the candidate that can actually replace every page-authored object.

## `renderStreams > raw`

Fallback for old/unit feeds that predate turn_start/turn_end in /activity.

## `renderStreams > groupKey`

The reconstruction this section is about to show, named by what it reconstructs

rather than by the section showing it. Deliberately not `turn.id`: a section with no

id of its own still reconstructs a specific response, and that is the thing that

must not be painted twice.

## `renderStreams > renderedMessageIds`

A reload/history reconstruction can be proven entirely by canonical ChatGPT message

ids even when no local lifecycle group survived. Those ids are already the authority

used by websiteRenderForTurn(); use them as the sibling-root key too so moving the

stream out of the React section does not throw away that identity.

## `renderStreams > compatiblePriorKey`

Once this exact native turn already points at a sibling stream, keep that render key.

Reload-only canonical capture may discover another assistant message on a later scan;

replacing `messages:a` with `messages:a,b` would manufacture a second visible sibling

for the same response until the old root aged out. A real local lifecycle group is

stronger and may replace the fallback key; otherwise prior ownership stays stable only

while the current stable website objects still overlap the root that key names. A React

section reused for the next response keeps its old data attribute, and letting that stale

attribute outrank a disjoint canonical message is the presentation-order bug that painted

a later transcription above the user's newest turn.

## `renderStreams`

Migration/extension-reload compatibility: adopt a stream created by an older content

script that still lives inside the native section, then the successful replacement

below will move it into the stable sibling slot once it is detached/recreated.

One response, however many sections ChatGPT chose to split it into.

`anchoredRenderForTurn` reconstructs from the user message that caused the answer,

so every assistant section between that message and the next one resolves to the

same render. Sections carrying a `data-turn-id` are already folded into one logical

turn by `presentationTurns`; sections rendered without one are not, and each of them

painted the whole reconstruction into itself — the same answer once per section,

stacked down the page under Overwrite, each hiding ChatGPT's own copy beneath it.

The first section to claim a reconstruction owns it. The rest are the same answer:

they stay hidden behind it rather than repeating it, and specifically do not fall

back to native, which would put ChatGPT's copy of prose the stream above already

carries right back on the page.

## `renderStreams > currentCallMissing`

A one-second observer and a two-second activity pull race each other by design.

Once this exact section has already been proven complete, do not tear ownership

down just because one transient Fiber scan or feed page is a beat behind. That

produced the visible full-overwrite -> native -> full-overwrite snap on reload and

during tool phases. Persistent incompleteness still falls back after the grace.

## `renderStreams`

Ownership is being held, not released: the stream mounted here is still on the

page, so it still claims this reconstruction against the sections below it.

## `renderStreams > signature`

Commentary text is part of the signature: one caption grows in place under the same

seq, so a signature made of seq and kind alone would never notice it had changed.

## `renderStreams`

Clear the old selective-hiding state from pre-1.7.4 renderers. The section marker

below now owns visibility wholesale.

## `renderStreams > now`

A virtualized historical turn can disappear from the DOM entirely while its sibling

stream remains. Retain it only for the same grace used for transient incomplete scans;

this is long enough for React's replace/reorder burst to settle, but does not defeat

ChatGPT's long-term history virtualization or leak an unbounded set of visible roots.

## `UPSERT_KINDS`

Mutable structured page rows only. Canonical assistant messages update by messageId.

## `snapshotText`

What a stream entry currently says, whichever field its kind keeps it in.

## `pullSettings`

The two settings, read without a conversation to read them from.

Only for the id-less case. Everywhere else /activity carries the same fields plus the
ones that are per chat — the objective, the block, the draft — and taking them from here
instead would quietly drop those. The goal typed into a New Chat is this tab's own until
ChatGPT issues an id, so it is layered back on rather than read from an app that has
nowhere to store it yet.

## `stopForPushAt`

Presses Stop because a local caller asked for it, ahead of the message it queued.

The stall recovery in observe() decides for itself, on a five-minute clock, and is right
to be that cautious: it is guessing. This one is not guessing. A person or an agent looked at the
chat, decided the turn in it should end, and posted the send that carries this
instruction — so the only judgment left here is the page's own: is there a turn to stop
at all, and is some other part of this document already driving the composer.

Deliberately narrower than the stall recovery: it presses Stop and stops there. It types
nothing and touches no draft, because the send waiting behind it owns the text and owns
the draft-by-authorship rules that decide what may be cleared. A composer with the
user's writing in it is therefore no reason to leave the turn running — that draft is
still preserved, by the send path, exactly as it would have been.

Re-pressed on later polls while the instruction stands, because ChatGPT ignores the first
press often enough that the page's own recovery retries too; `STOP_FOR_PUSH_RETRY_MS`
keeps that to the cadence a person would use rather than once per mutation.

## `stopTurnForPush`

A new instruction starts its own retry clock. Two different sends asking to stop the

same chat are two decisions, and the second must not wait out the first's cooldown.

No Stop control while this document still holds a turn open: the turn ended, stalled

or stopped rendering without this document seeing it end (a tab that adopted the app's

open turn at boot, a chat ChatGPT no longer draws). Nothing on the page will ever close

that recorded turn — an `unknown` quiet outcome never closes — and the queued message

waits on it until the app gives up: every interrupt to such a chat expired on

2026-10-10. The caller already decided this turn ends, so end the recorded one, as a

stop. Typing still waits for a submit-ready composer, which a live turn never has.

The same flag the click listener sets when the user presses Stop: this turn ended

because somebody stopped it, and the recorded turn must say so rather than read as a

turn that finished on its own.

A revival/send waiter blocked on `generating` re-evaluates on DOM mutation, and the

Stop control leaving is one — but say so anyway, so the wait ends on the transition

rather than on whatever happens to repaint next.

## `reloadedForPush`

Reloads this page because a local caller asked for it, ahead of the message it queued.

For a document that is alive enough to poll but stuck behind a turn its renderer will
never resolve: the composer refuses, Stop does nothing, and the only thing that has ever
fixed it is a person pressing reload. The app hands this instruction out exactly once per
command and only before any document has redeemed it, so this cannot cost a redeemed
lease and cannot loop — the document that comes back polls again and is offered nothing.

A renderer frozen hard enough not to poll never reaches here. That tab is not reachable
from inside; the service worker's frozen-duplicate recycle is what owns it.

## `reloadForPush`

Nothing of ours is mid-flight that a reload would strand: no command has been redeemed

in this document (the app only offers this before a document redeems it) and the

observation queue is handed to the service worker, which outlives the page.

A page that will not reload is the state this was trying to fix. The send behind it

still runs, and reports its own outcome.

## `pullActivity`

A New Chat has no feed: /activity is addressed by conversation, and this composer is

in none. The sheet above it still has to say what the settings are, because a goal

can be written here and the first message is what the goal produces. Deliberately

read off the route rather than the id this tab is holding — that id belongs to the

chat before this composer, and so does its goal. See composerChat().

## `pullActivity > retryableIdentityMiss`

Keep waiting only for failures that can genuinely mean "the local app/worker is

not reachable yet". A structured application refusal is an answer to the identity

question, so it must release the gate rather than freezing this page forever.

## `pullActivity`

Popup-only. `sessionId` is the app saying it has a session for this exact chat,

which is the difference between "delivered" and "the app is actually recording it".

The app deliberately bounded an old/reload cursor to its newest presentation

window. Replace, never merge, or stale rows from before the gap would survive

beside the authoritative tail and appear to jump across turns.

The app's own verdict on a request id, arriving on the feed this page already

polls. `request_id` means it resolved the call to this conversation; anything

else means the call reached the app but could not be placed by its id.

## `pullActivity > held`

Commentary and native tool rows arrive again as they change, under the seq they

first appeared at — that is what keeps one caption one row instead of a new row

per redraw, and one tool row instead of one per relabel. So a repeat of a seq we

hold replaces it rather than being discarded as already seen.

Both kinds, not just progress. `page_tool` supersession was added on the app side

and then dropped here, because a held entry of any other kind fell straight

through this guard: `Inspecting files` could never become `Inspected files`.

## `pullActivity`

Ask for what comes *after* this one next time. Asking from `seq` itself is the

bug that made the feed repeat its last entry forever.

Two things a local caller may have asked this page to do before the message it queued

is typed. Both name the command they belong to, and both are absent — null — unless

that caller said so explicitly: nothing here interrupts a turn or reloads a page on

the app's own initiative. The reload is offered once per command by the app, so it is

read before anything else that could navigate this document.

The generation this chat has open in the app, if any. Only ever *read* by

resumeOpenTurn(), on the boot pull, and only to work out whether this document is

standing in the middle of a turn a previous one opened. See adoptTurnId.

The goal loop's settings and, while one is running, the draft itself: its stage, the

text OpenRouter has streamed so far, and — once it is `ready` — the message to type.

Nothing is typed here; maybeSendGoalReply below owns that, after the pull has

finished and the page has been repainted with what the draft is doing.

The local phase describes this tab's part of a native compaction, which is over

the moment the app's job has moved past waiting for the handoff. Leaving it set

would make the button go on saying "ChatGPT is writing…" over a finished job.

Before painting, not after: a row's fold count decides which call goes on it, and

painting first would label from a stale count and then have to move it.

Push page observations immediately after the Fiber pass instead of waiting for the

normal recorder debounce. The next fast live pull can then consume them; emit/flush is

idempotent at the app boundary, so this tightens latency without manufacturing rows.

Checked again: refreshFiber() talks to the page context, so the tab can move

between the check above and the painting below.

A settled compaction brief is durable page state until the app acknowledges it. A

successful activity round trip is also our recovery clock after a transient capture

failure, so retry the same token/bytes here before starting any new automation.

Outside the guard, and last: startCompact runs for tens of seconds and polls this

same endpoint while it works, so firing it with `pulling` still set would deadlock

the run against the poll that started it.

Same reason, same place: this types into the composer and can wait on the page, and it

needs the draft this pull just delivered.

## `controlState`

------------------------------------------------------- composer control

What the Compact & resume control should say right now. Pure, so it can be tested.

The app is the authority on all of it: `job` is this chat's own resume job. The local
fields cover only the seconds before the app has answered at all, so the button never
sits there looking idle immediately after being pressed.

The compaction turn has finished, but its exact brief has not crossed the app's durable

boundary yet. This is still one live transaction even when the activity feed has not

caught up enough to supply a `job`, so never paint an actionable idle/error state that

would invite a second press while the idempotent capture is being retried.

The progress of this is local — interrupting, waiting for tools, typing — and only

the last stretch is something the app can report. `phase` is what this tab is doing

right now; `handoff-pending` is the app saying it has asked and is waiting.

A live turn is not a reason to hide.

This *interrupts* the turn on purpose: the case somebody actually presses it in is a
long turn they no longer want to wait out, and a button that disappears exactly then
is a button that is missing whenever it is wanted.

Off, not hidden: there is nothing to compact yet, and the sheet behind this button is

still where a goal is written — which is the one thing that can start the chat.

## `settingsView`

What the settings sheet says. Pure, so the whole of it can be tested without a composer.

Two switches and one action, and the reason they share a sheet is that they are the same
subject: what this app is allowed to do to this chat while nobody is watching it. The
hover line is the same information in one breath, for the far commoner case of wanting to
know rather than to change.

`context` and `goal` both come from the app on every poll, so this never reports a
setting from memory — a change made in the app's own window shows up here within a tick.

## `settingsView > blocked`

`context.auto` is the global preference. Worker chats are a role-level exception: their

conversation id is the worker identity, so Compact & Resume is never available there.

Keep the sheet truthful even if a generic /settings refresh races the worker-scoped

/activity projection and briefly hands this page the global auto=true value.

## `settingsView > from`

The app's own reason, rather than this tab's guess. Today there is exactly one: a

worker chat, where the prime already writes the user's turns.

## `settingsView > running`

Either half is enough to make the loop run here, which is why the summary line says

"on" for a chat that has a goal even while the standing switch is off.

## `settingsView > tip`

Two short lines rather than a sentence: this is read while reaching for something

else, and the only questions it answers are "is it on" and "at what point".

## `settingsView > note`

The missing key is the note, not a separate warning line. It is the answer to

the only question somebody switching this on has.

So is the worker case, and for a plainer reason: the switch is drawn off there

whatever the setting says, because the prime is the author of a worker's user

turns. Without a word for it, a rule working exactly as designed looked like a

setting that had failed to save — which is precisely how it was reported.

## `settingsView > objective`

The specific goal, under the switch it belongs to.

A link rather than a third switch, because it is not a mode — it is a piece of text,
and until there is one there is nothing to be on. Saving one is what turns it on.

## `settingsView > summary`

Shown instead of the link once a goal exists, so it can be read without opening it.

## `settingsView > action`

The button's old job, kept as a row rather than dropped: pressing the gear must not

have cost anybody the one thing it used to do.

## `clampLine`

One line of somebody else's prose, cut to fit a menu without a mid-word break.

## `themeNow`

Tells our stylesheet which way ChatGPT is currently painted.

Our hover bubble copies colours the page has no variable for, so it carries a light
and a dark set of its own and one of the two has to be chosen. The choice is the
page's: ChatGPT's appearance setting is independent of the operating system's, so a
`prefers-color-scheme` rule put the bubble on the opposite surface from the page for
anyone whose two settings disagree — a white pill on a dark conversation.

Re-read on the observe tick rather than once at startup, because the setting can be
changed while the tab is open, and written only on a change so the common case costs
one string comparison.

## `syncTheme`

On the root, so it reaches both the control in the composer and the bubble and menu,

which live in the body's top layer rather than inside the control.

## `TIP_DELAY_MS`

ChatGPT's hover bubble, for this extension's own controls.

Everything here used the `title` attribute, which the operating system draws: a pale
rectangle in the platform's font, on the platform's delay, looking nothing like the page
around it. This is the same text on the same trigger, drawn the way the page draws its
own — see `.clf-tip` for the measurements, which are the composer's.

One bubble for the document, and the listeners are delegated, because the controls that
use it are rebuilt every time ChatGPT replaces the composer and per-control listeners
would accumulate one set per re-render for as long as the tab is open.

## `placeTip`

Above the control and centred on it, clamped so a control near an edge still reads.

## `showTip`

A name sits on one line; a sentence wraps. Deciding by length rather than by caller

keeps every call site to the one attribute.

## `readContext`

The context settings out of /activity, or null if the app sent none.

## `meterView`

What the meter shows: how full this conversation is, and of what.

Two different questions depending on the settings, which is why the ceiling is not a
constant. With automatic compaction on, the number that matters is the threshold,
because that is where something will actually happen — a bar that filled towards a
limit while the chat was compacted at half of it would be measuring the wrong thing.
With it off, nothing acts, so the bar fills towards the limit the app already warns
about and turns amber at the advisory line on the way.

Returns null when there is nothing honest to draw.

## `meterView > status`

One compact line is enough in the composer. The meter itself already conveys the rest.

## `roundK`

A token count as a person would say it: 12k, 340k, 1.2M.

## `maybeAutoCompact`

Starts automatic compaction in the middle of the work, which is the only place it helps.

The page does not compare `tokens >= threshold` itself — the app owns the number and
says, per poll, whether this chat is over it and still has its one trigger. What the
page adds is the half only it can see: ChatGPT is answering *right now*.

That condition is the exact inverse of what this used to demand, and the inversion is
the point. Waiting for the turn to end meant every automatic compaction landed on a
finished answer — the one moment where a handoff carries nothing across, because the
job is already done. Interrupting is what the user is asking for at the threshold: stop here,
write the brief, carry on in a fresh chat. Mid-tool-call counts as mid-turn, and is
handled by the same settle barrier a manual press goes through.

Belt-and-suspenders with the bridge role gate. A worker must never emit even the

auto-compaction *claim* command: its conversation is its durable agent identity and the

400k ceiling only changes whether the next stop can be revived.

Anything already running owns this chat, including a run started by hand.

Three views of liveness, and any of them is enough. `CLF_DOM.generating()` flickers

false between phases of one answer, so demanding all three would miss long turns at

exactly their busiest moments; the local generation flag and the app's durable

activeTurnId cover that gap. An idle or stale chat has none of the three, which is

what lets an old 500k conversation be opened and read without being compacted.

## `maybeAutoCompact > claimed`

Consume before touching ChatGPT. If the tab vanishes or the barrier fails after this,

this chat's automatic compaction is spent and the user can still press the button.

## `NATIVE_PHASE_LABELS`

Local phases of a ChatGPT-native compaction, as the button says them.

## `ICON`

A gear, because the control is now a settings control.

It used to be the compaction glyph — two arrows folding towards a line — from when
pressing it did exactly one thing. It opens a sheet of switches now, and a button whose
icon promises one action and delivers a menu is worse than either.

Drawn rather than filled: ChatGPT's own composer icons are 20px, 1.7-weight, round-capped
outlines in `currentColor`, and this has to sit in a row of them without announcing that
it came from somewhere else.

## `buildSwitch`

The switch itself, one per settings row. Two nodes so the knob can slide.

## `nativePhase`

Local phase of a ChatGPT-native compaction this tab is driving. '' when idle.

## `nativeBusy`

Guards the whole native run: one press, one interrupt, one injected prompt.

## `buildControl > meter`

The context meter: a bar around the button that fills as the conversation does.

On the control rather than beside it, because it is the same subject — how full the
chat is, and the thing that does something about it. Composer width is scarce, and a
separate widget would have to earn its own space and then explain its relationship
to the button next to it.

## `buildControl`

Every handler stops the event: the composer's own container turns a stray click into

"focus the textarea", and inside a form an unstopped click would try to submit.

## `readToolClock`

The `/activity` tool clock, checked field by field, or null when it is malformed.

## `durationText`

`m:ss`, or `h:mm:ss` from one hour, for an elapsed time in milliseconds.

## `toolClockView`

The composer's tool clock: which workstream this chat is bound to, and how long since
the app last ran a tool for it, or how long the call it is running now has taken.

Every value comes from the app's own call record. The oldest running call is the one
shown, because a call that is taking long is the one a reader needs to see.

## `injectControl`

Puts the control in the composer and keeps it there.

ChatGPT replaces the composer's subtree on its own schedule — switching chats, going
from empty to non-empty, finishing a turn — and the previous attempt at this lived in
the + menu precisely to avoid that fight. It also meant nobody ever found it. So the
node is re-attached whenever it has been detached, from both a MutationObserver and
the one-second tick, and it is never rebuilt while it is still connected so pressing
it cannot be interrupted by a repaint.

## `injectControl > spot`

A brand-new ChatGPT tab used to have nothing to offer — nothing to compact, no feed to

read, and a disabled "send a message first" button is not worth half a composer. It has

something now: a goal written here is what writes the chat's first message, so the sheet

has to be reachable before there is a chat. Compaction stays unavailable and says why.

## `injectControl`

A host that already holds one of ours (a stale node from a previous subtree)

gets cleaned up rather than accumulating copies.

## `menuNode`

The settings sheet the gear opens.

In the body rather than in the composer, and fixed rather than absolute, for the same
reason the hover bubble is: the composer's own subtree is clipped, re-rendered and
re-parented by ChatGPT at will, and a menu that lives inside it is a menu that gets cut
in half by an overflow rule nobody controls.

Built once and re-filled, so an open sheet survives the polls happening underneath it.

## `menuBusy`

Set while a toggle is in flight, so a second click cannot race the first one's write.

## `setSetting`

Writes one switch to the app and shows the result, not the intent.

The row is not painted from the click. The app owns these settings — its own window can
change them, and it is the thing that has to accept the change — so the click asks, and
the answer (or the next poll) is what moves the switch. A toggle that flips optimistically
and then flips back is how a user learns not to trust the control.

## `menuEditing`

The specific-goal editor, open or closed, and what is in it while open.

Held out here rather than read back off the textarea, because renderMenu() rebuilds the
sheet from scratch on every write and would otherwise throw away half a typed sentence
the moment anything else in the sheet changed.

## `saveObjective`

Saves this chat's goal and, if it can, starts on it immediately.

"Immediately" is the point of the feature. Somebody who has just written down where a
chat has to get to should not then have to write its first message as well, and in a
chat already under way they should not have to wait for a turn that may never come. So
saving is also a start signal, and the two shapes it takes are the two shapes a chat can
be in: one that ChatGPT has named, and one that it has not.

The route names a chat this tab has not observed yet. Neither id is safe to write

into, and the next observation is a tick away.

A New Chat. There is no id to save against yet, so the goal is held here and the

opening message is asked for directly; sending it is what makes ChatGPT issue the

id that the goal is then bound to. See the pendingObjective binding in observe().

A chat that is idle right now would otherwise sit on its new goal until ChatGPT

happened to finish a turn of its own — which, in a chat nobody is typing into, is

never. The turn key is the save, so a second save writes a second message and a

retried one does not.

## `openWithObjective`

Writes and sends the first message of a chat that has no id yet.

The one goal draft that is not streamed onto the activity feed, because /activity is
addressed by conversation and this chat has no address. It is a plain awaited request,
and the panel above the composer is driven from here rather than from a polled draft —
the run is still visible, it is simply this tab reporting it rather than the app.

Enough of a config for the panel to draw: the model comes back with the reply, so

until then it says "the model", which is what modelLabel('') is for.

This request never proved that *our* opening message was sent. The route may now be an

unrelated existing chat the user selected while generation was in flight, so discard the

pending ownership claim rather than letting a later observer bind it there.

From here the goal outlives this composer: ChatGPT is about to name the conversation,

and that name is what the goal is finally saved against. See observe().

## `renderMenu > typing`

Every repaint of this sheet is a rebuild, and one of them can now land while somebody

is halfway through typing a goal — an activity poll repaints it on its own cadence. The

text itself survives in menuDraft; the caret and the focus have to be carried by hand,

or the sentence being written jumps to its end a second later.

## `renderMenu`

A browser that will not take a selection on a freshly attached node keeps the

focus, which is the half that matters.

## `buildObjective`

The specific goal, under the switch: a line of text and a way to change it.

Closed it is one link, because most of the time there is no goal and the sheet should
not grow a paragraph to say so. Open it is a box, a Save and a Cancel — and a Clear once
there is something to clear, since the only other way to end a goal is to reach it.

Enter sends, exactly as it does in the composer this sheet sits above. A goal that

genuinely needs paragraphs still has shift+enter.

Typing does not repaint the sheet — it would take the caret with it — so the one thing

in it that depends on what has been typed is kept in step by hand.

## `placeMenu`

Above the gear and right-aligned to it, flipped below only when there is no room.

## `wireMenu`

Closes the sheet on anything that means "I am doing something else now".

Delegated to the document once, for the same reason the tips are: the control itself is
rebuilt every time ChatGPT replaces the composer, and per-instance listeners would
accumulate one set per re-render for as long as the tab is open.

## `wireMenu > keydown`

One Escape at a time: the goal box first, the sheet after. Losing a half-written

goal because the sheet went with it is the mistake worth not making.

## `wireMenu > at`

Scrolling a long goal back into view inside the sheet is not "I am doing something

else now" — it is using the sheet. Only the page moving underneath closes it.

## `renderControl`

Never disabled any more: it opens a sheet, and a sheet that explains why compaction is

unavailable is exactly what somebody clicking a dead button wanted to be told.

## `renderControl > meter`

The meter only while the button is a button. During a run the control is saying what

it is doing, and a fill level is neither the question nor the answer any more.

## `renderControl > settings`

The hover says what the settings are, because that is what the button is now. A run in

progress, or a failure, is the more urgent thing and takes the line back for as long as

it lasts — the pill beside it is already saying so in one word.

## `renderControl > shown`

One word, always. The pill sits inside ChatGPT's composer and has a button's width

to work with; `label · hint` spent all of it on a sentence that then got ellipsed

halfway through, so it read as neither. The hint is on the hover tip, in full.

The one exception is a failure, where the identifying detail *is* the message and a

one-word "Failed" would send the reader hunting for a tooltip to find out why.

## `foldBootstrap`

Folds away the instruction this app typed to start the chat.

A resumed chat opens with the whole handoff brief and a worker chat with "You are
worker agent worker-n …", and both of them arrive as an ordinary user message — a
screenful of machinery at the top of the transcript, sitting where the thing the user
actually asked for belongs. It has to be sent: ChatGPT needs it. It does not have to
be the first thing anybody reads.

Folded, never removed. It is a real message that a real model was given, and a
transcript that quietly hides part of its own input is worse than a long one. The
summary says what it is and opens it in place.

`bootstrap` comes from the session record rather than from this tab's memory of having
typed it, so it still holds when the chat is reopened days later.

Asks the DOM, not a flag. If React re-rendered this message and took our fold with

it, a remembered "already done" would leave the wall of text back on screen forever.

## `foldBootstrap > box`

Only ever the first user message of a chat the app opened. `runCommand` refuses to

run at all once a conversation exists, so by construction that message is ours.

## `foldBootstrap`

Moved into the fold rather than copied: two copies of a several-thousand-character

brief in one page is the problem again, one of them merely hidden.

## `stageView`

What the panel above the composer should show, or null for "not there at all".

Pure, so the decision can be tested without a DOM. Deliberately narrow: the panel
answers "what is it doing right now", and the moment there is no answer it leaves
rather than sitting above the input as an empty box.

Only ever this chat's own work: `job` is reported per conversation, so a tab sitting
idle beside a chat that is compacting shows nothing.

No bar: a compaction is one long wait with no named parts to it, and drawing an

empty track under it would say there are stages nobody is being shown.

## `modelLabel`

The short name of an OpenRouter model id, for a caption a person reads at a glance.

`deepseek/deepseek-v4-flash` is the id the API wants and not what anybody calls it. The
vendor prefix and the `:free`/`:nitro` variant suffix are both routing detail.

## `GOAL_STEPS`

The goal loop's half of the panel.

Split out because it is the half with states in it, and because it is the half worth
testing on its own. The rule throughout: say what is happening in the words of the thing
that is happening, and show the message itself as it arrives — a loop that types into
somebody's chat unattended should never have a step nobody can see.

`phase` is what this tab is doing and `draft.stage` is what the app is doing, and they
describe different halves of the same run, so the tab's own terminal states are read
first and the app's streaming states after.

The stages of one goal run, in the order they happen, as the bar names them.

Four, because four different things can be the one taking the time — ChatGPT finishing
its answer, the request opening, the model writing, the message going into the composer
— and a caption on its own only ever answered "what now". It never answered "how far",
so a run that had stopped and a run that was merely slow looked identical for minutes.

## `GOAL_STEP_AT`

Which of those a phase is.

A run that stops is drawn where it stopped, which means the phase has to survive the
failure — so the failing paths keep their own phase and record the reason beside it
rather than collapsing everything into one `failed`. `failed` itself is the older shape
and still means the request, so a stale state does not draw a bar with nothing lit.

## `goalStageView`

A chat opening on a specific goal. There is no answer to read and no turn to settle,

so the first two steps of the ordinary run simply did not happen; saying "sending the

answer to OpenRouter" about a chat with no answer in it yet would be describing a

different run entirely.

The loop's own success condition, and the one state worth spelling out: nothing was

typed, and that is the answer rather than a failure to produce one. The bar stops at

the reply for the same reason — there was never anything to send.

Streamed, so the wait has something in it. The text is the message being written for

the user, which is exactly the thing worth reading before it is sent.

Written, not yet typed: the third segment is full and the fourth has not started.

## `removeStagePanel`

Removes the currently mounted stage without changing the work that produced it.

## `goalStageDismissKey`

Only terminal Goal cards linger long enough to need dismissal.

## `dismissTerminalGoalStage`

Dismisses only a finished/stopped Goal run; active work is never hidden implicitly.

## `buildStage`

Removing the node alone is not enough: injectStage runs on every activity repaint

and would immediately put the same terminal card back. Remember this exact Goal turn;

the next turn has a different key and is shown normally.

## `paintStageSteps`

The bar under the caption: one named segment per stage, filled up to where the run is.

Built once per set of names and then only re-stamped, because this repaints on every
activity pull and rebuilding four nodes a second is four nodes a second of layout for a
panel whose text has not changed.

`now` is the segment being worked on and the only one that moves; `done` is behind it,
`next` ahead of it, and `stopped` is where a run ended. Nothing here is load-bearing —
the caption above still says the whole truth in a sentence — so reduced motion simply
fills the active segment instead.

## `composerChat`

The chat this composer is really sitting in.

The route is the authority here, not the id this tab is still holding. Clicking New Chat
leaves that id in place on purpose — an id-less route is also ordinary React churn, and
dropping the conversation on it was its own bug — but a goal written into the composer
that follows belongs to the chat about to be created, not to the one before it. The third
state is the honest one: the route names a chat this tab has not observed yet, and
neither id is safe to write a message into.

## `injectStage`

Puts the panel above the composer and keeps it there, on the same terms as the
control beside it: ChatGPT replaces this subtree whenever it feels like it.

## `injectStage > opening`

Stage state is conversation-scoped. A concrete different route is handled by

resetConversation(); an id-less route is the New Chat/transient-router gap. In both

cases the current composer is not proven to belong to the state we would paint.

A chat opening on a specific goal is the one id-less case worth painting: its opening

message is being written right now, and there is no conversation to key it to because

sending that message is what creates one.

## `injectStage > box`

The panel is meant to read as a second composer standing behind the real one, which

only works if it is exactly as wide. Measured rather than assumed: ChatGPT's composer

width follows the window and the sidebar, and the parent centres its children instead

of stretching them, so a fixed `max-width` left this sized to its own caption.

## `injectStage > atEnd`

Measured before the text is replaced, not after: afterwards `scrollHeight` is

already the new content's, so the test would answer a question about the old

scroll position using the new document and follow even when the reader had

scrolled up to read something.

## `startCompact`

A worker's conversation is its agent identity. Usually /activity has already projected

blocked:'worker', and the original worker document also knows `agent` immediately after its

bootstrap. A reloaded worker has a smaller race: checkStatus() can render the composer gear

before the first scheduled /activity (2s), leaving no local role fact yet. Never enter the

destructive stop-and-settle barrier on that uncertainty. Refresh the app's exact-chat role

first; the bridge remains the final authority and still rejects every worker /compact call.

One press, one run. The native path spends tens of seconds interrupting and typing,

and a second press inside that window would submit the instruction twice — which is

the one thing the app cannot fix afterwards, because the second prompt is a second

request the model will try to answer — and then two turns each claim to be the brief.

Role authority is the prerequisite for the destructive barrier. If the app/service

worker is unavailable, interrupting first and discovering later that this was a worker

(or that no compaction could be accepted at all) is strictly worse than leaving the

current ChatGPT turn untouched and letting the user retry once authority is reachable.

Adopt just the role-bearing projection so the already-open menu/control becomes truthful

immediately. The normal activity loop will consume stream/cursor data on its own poll.

## `startCompact > barrier`

The barrier, before the request rather than after it.

What is being summarised is this conversation plus the local recording of the work

done in it, and the app takes its copy of that the moment it accepts this request.

Asking first and stopping afterwards would cut the brief from a conversation whose

last turn was still being written and whose tool calls were still running — a

summary of a machine state that had already moved on.

Automatic runs stop the turn exactly like a press does. They are *started* by a turn

being in flight, so refusing to interrupt one would refuse every automatic run.

## `startCompact`

Every await above can span an SPA navigation. `conversationId` is mutable global

state, so continuing after A -> B would otherwise post B to /compact and type A's

handoff instruction into B's composer. The new chat's reset already owns its UI state;

a stale continuation must not repaint or cancel anything there.

No prompt means the app has already handed one out for this transaction — this tab

pressed twice, or reloaded, or its first request's answer was lost. There is nothing

to submit: submitting a second instruction would start a second turn, and then two

answers would each have a claim on being the brief. Whichever page armed it is

watching it; this one just reports what is already happening.

## `stopAndSettle`

Brings the conversation to a standstill so its recording can be copied.

Returns an empty string when it is standing still, or the reason it would not — which
the caller reports and treats as a refusal to compact at all, because a brief cut from
a moving conversation is worse than no brief.

Two halves, and the second is the one that is easy to forget: stopping ChatGPT stops
ChatGPT. A local call the app is already running — an edit half-written to disk — does
not hear about it, and the handoff would describe a machine that no longer exists by
the time the fresh chat reads it.

INTERRUPTING — stop the turn rather than wait it out. That is the whole request, by

hand or automatically: this happens because the turn is long, not because it is

nearly done.

SETTLING — bounded and fail-closed. A call that is still running at the deadline is

exactly the state this barrier exists to keep out of a handoff: proceeding would copy

a description of a machine while an edit/command is still changing that machine.

## `stopAndSettle > unanswered`

An app that will not say how many calls are running is a different situation from a

busy one, and waiting the full budget for it buys nothing: the budget ends by going

ahead regardless, so the only thing the silence costs is twenty seconds of a control

that says "Finishing local tools…" about an app that is not listening. A couple of

retries covers a dropped answer; past that, refuse because "could not verify zero" is

not the same fact as zero.

## `runNativeCompaction`

ChatGPT-native compaction, from the press to the point the app takes over.

IDLE → REQUESTED → INTERRUPTING → SETTLING → PROMPTING → WAITING. The first four are
startCompact's, because the two before the request are what makes the app's copy of
the recording a still picture; this function is PROMPTING onward. Every exit that is
not WAITING cancels the app-side request. That symmetry is the important part: a
request left open would let a much later turn — the model finally getting round to an
instruction it read minutes ago — hand over a brief and open a fresh chat for a
compaction the user has long since given up on.

Nothing here opens a chat. Submitting the instruction is the last thing this function
does; what happens next is that the turn it started opens, is watched by generation id,
and — when that exact generation settles — hands its own answer to the app as the brief.
See `compactCapture`.

## `runNativeCompaction > abandon`

Withdraw the app-side request so nothing can complete behind our back.

## `runNativeCompaction`

INTERRUPTING and SETTLING already happened, before the request that produced this

prompt — see stopAndSettle, which both providers go through.

PROMPTING — into this same conversation. `insertPrompt` refuses a composer that

already holds text, so a draft the user was writing is never overwritten or sent.

## `runNativeCompaction > composer`

The empty-composer check happened before insertion. During this settle React can

remount/rewrite the editing host, or the user can type into it. Sending without proving

it still contains exactly our prompt turns that unrelated draft into part of the

compaction request. Preserve whatever is there and withdraw the transaction instead.

## `runNativeCompaction`

Armed before the send rather than after it, because the turn can open between the

click and the next line of this function. An arming that is never claimed by a

generation expires on its own — see the observe() branch that binds it.

WAITING — for one generation, the one this send starts, and for nothing else.

The guard is released either way; `nativePhase` is cleared by the app's job

reaching a terminal stage, or by abandon() above.

A stale A continuation must not unlock a new B compaction that started after an SPA

navigation while A was asleep above. Only the epoch that acquired this guard may

release it.

## `compactCapture`

The compaction turn this tab is watching, and the transaction it belongs to.

`{ token, conversationId, generation }`, or null when nothing is being watched. This is
the load-bearing part of Compact & Resume: the brief is whatever the model wrote as its
answer, and this is what makes "its answer" a fact rather than a guess.

The binding is to one *local* generation id — the ids this script mints when it sees a
turn open, which are unique per page load and never reused. Not to "the newest assistant
message", not to "the next thing that appears", not to the longest block on screen: a
conversation that is being compacted is one the user has been talking to for hours, and
every one of those rules can be satisfied by something the model wrote about something
else. Only the generation that this tab started by submitting the handoff prompt may
ever hand a brief to the app, and it may do so once.

`generation` is null between submitting the prompt and seeing the turn open. That window
is the only place the binding is made, it is bounded by COMPACT_ARM_MS, and the first
generation to open in it is ours by construction: the turn was stopped and the machine
settled before the prompt was submitted, so nothing else is starting one.

`priorGeneration` is the generation this tab had open when it armed — normally none, and
otherwise the turn that was just stopped to make room for the compaction. It exists for
one case: a reload inside that same unbound window. See `restoreCapture`.

## `briefDeliveryBusy`

One token-idempotent brief POST at a time.

## `COMPACT_CAPTURE_KEY`

Where the binding is kept so it survives a reload of this tab.

## `COMPACT_ARM_MS`

How long to wait for the submitted prompt to actually open a turn.

## `rememberCapture`

A tab with no session storage simply loses the binding on reload, which the reload

path already treats as "cannot prove it, so do not claim it".

## `releaseCapture`

Forgets a capture only after it was accepted or deliberately abandoned.

## `restoreCapture`

Restores the binding after a reload, or gives up on it honestly.

Called after `resumeOpenTurn`, so `turnId` is already whatever the app says this
conversation still has open. If that is the generation the binding names, the watch
continues exactly as before — the reload cost nothing. If it is not, the compaction turn
ended while this tab was not there to see which output was its own, and there is no
honest way to recover that afterwards: the answer is on screen next to a dozen others
and nothing distinguishes it but a guess. So the transaction is cancelled and the
session stays in this chat, which is the failure the user can act on.

Epochs are document-local. A full reload deliberately adopts the stored binding into

this new document after proving the conversation id still matches; from here onward it

must carry this document's epoch so an A -> B -> A SPA round trip cannot revive it.

Once the exact generation settled, its brief is itself durable page state. The app's

capture endpoint is idempotent by token, so a reload after a lost request/response can

safely retry these exact bytes without re-identifying anything from the transcript.

Reloaded between submitting the prompt and seeing the turn open, so the binding was

never made in the old document. The app still holds the open turn for this

conversation, and `resumeOpenTurn` has already adopted it — so the id is available,

it is just not yet claimed.

It may be claimed only when it is provably not the turn that was stopped to make room

for the compaction: that one can still be the app's open turn, because stopping a turn

and *closing* it are a settle window apart, and adopting it would make some earlier

answer the brief. `priorGeneration` is exactly that id, recorded before the send, so

an open turn that is not it is the one the prompt started.

## `abandonCapture`

Gives up on the watched compaction and withdraws the app-side transaction.

The session stays in this chat. That is the whole failure mode: every way this can go
wrong ends with the user in the conversation they were already in, told why, with a
button they can press again.

Navigation already reset the new chat. Do not let an old asynchronous settle path

repaint it or send a cancellation carrying the wrong conversation through the worker.

## `BRIEF_STABLE_MS`

How long everything about the turn has to stop changing before it is taken to be finished.

Longer than TURN_SETTLE_MS by a wide margin, and deliberately so: the whole reason this
exists is that four seconds of one signal was not evidence. A compaction turn that really
did finish pays this once.

## `BRIEF_POLL_MS`

How often a settling brief is re-read.

## `BRIEF_WATCH_MS`

The ceiling on watching one brief settle, after which it is given up on honestly.

## `briefSoFar`

Everything this generation has written so far, re-read rather than remembered.

The snapshot `finishGeneration` hands over is a set of DOM nodes, and ChatGPT can
remount the section it was writing into while it is still writing. That freezes the
snapshot at whatever it held at the remount, which would read as a brief that has
stopped growing. The transcript's newest assistant answer is the same answer when it
still begins with everything already read; nothing else on screen can satisfy that, so
the prefix is the identity proof and no separate id is needed.

Never shrinks. A section torn down after the answer was complete would otherwise read
as the brief being retracted, and a shorter text is never the better evidence.

## `briefActivityMark`

One reading of everything about this turn that moves while ChatGPT is still working.

Prose is not the only thing a turn produces, and during the phase that caused all of this
it is the one thing that does *not* move: the model had written 28 characters and spent
the next seven minutes making tool calls. Watching the text alone would have found it
perfectly stable and handed over those 28 characters, so the tool rail is read too — how
many blocks the turn has, and how much each of them currently renders. A call starting, a
result streaming in, a block finishing: each of them changes this string.

Read from the live transcript as well as from `ended`, because a remount detaches the
snapshot's nodes and a detached node stops changing for the least interesting reason.

## `settleBrief`

Waits for the brief to stop being written before handing it over.

`turn_end` is not proof that ChatGPT finished writing. The quiet heuristic that produces
it reads exactly one thing — the stop control staying gone for TURN_SETTLE_MS — and a
long agentic turn makes that control flicker between phases. On 2026-08-23 that closed a
compaction turn 28 characters into its brief: the app stored `TASK`, a newline and
`Continue implementing ` as a whole handoff for a session holding 455 events and 318,422
tokens, opened the replacement chat with it, and the conversation it had just declared
finished went on making tool calls for another seven minutes. The replacement chat could
not tell that document from a complete one — no receiver can — and rebuilt the work from
the filesystem instead.

So the settled answer is where this starts, not what it delivers. Four signals have to
agree, and hold agreeing for BRIEF_STABLE_MS, before the brief is taken to be the whole
brief: the stop control absent, the answer text no longer growing, the turn's tool rail
no longer moving, and the app reporting no local call still running.

Every one of the first three can be fooled on its own, and the fourth is why it is here.
The stop control flickers between phases. The text was frozen at 28 characters for seven
minutes. A tool rail goes still in the gap between two calls — and stiller still *during*
one: a build running for three minutes renders one block that does not change a
character, so the whole page looks exactly like a finished turn. Only the app knows the
connector is still holding that call open, and it is the one participant that cannot be
fooled by what the page happens to be rendering.

An unanswerable app is therefore not zero. `peekPendingTools` returns null when it could
not ask, and reading that as "nothing is running" is precisely the inference that lost a
session; it counts as busy and the watch keeps waiting. Nothing is lost by that: an app
that cannot be asked is an app the brief could not have been delivered to either.

The window only ever delays a handover; it cannot produce a brief that was not written.
A turn that really did finish pays it once, in seconds, against a whole session.

Waiting cannot turn a turn that was cut short into one that finished, and what such a

turn left on screen is not a brief. Refused on its outcome, exactly as before.

A navigation, a reload or the app withdrawing the transaction has already released

the capture and told the user why. There is nothing left to deliver against.

Asking took a round trip, and the page may have moved on underneath it.

## `settleBrief > busy`

Any of these on its own is enough. The stop control being back needs no

corroborating — whatever `turn_end` concluded, the turn is demonstrably still

running — and neither does a call the app says it is still holding open.

## `retryableBriefReply`

Whether a failed capture answer can become true after transport/app recovery.

Browser/document ownership failures do not have an HTTP status. In particular a dying

document can be fenced as `stale_document` after ChatGPT has already finished the brief;

keep it in sessionStorage so the replacement document can retry rather than turning a

correct navigation fence into data loss.

## `deliverCapturedBrief`

Retries the exact settled brief until the app accepts or terminally refuses its token.

`/compact` capture is idempotent: a response can disappear after the app has already
stored the handoff, and presenting the same token again simply returns that same handoff.
Keeping the bytes here until an acknowledgement is therefore what makes the boundary
atomic from the page's point of view. Dropping them before the POST made a transient
worker/app failure strand an already-armed continuation in `awaiting-summary` forever.

Cancellation/navigation can happen while the request is in flight. The late answer

belongs to the capture object it started with and may not repaint or release a newer one.

Keep the exact generation-bound bytes in sessionStorage. The normal activity loop is

the retry clock, so there is no second independent timer to race navigation/cancel.

A semantic 4xx means this token cannot become valid by waiting. Retire the local copy

rather than replaying a rejected capture forever.

## `deliverBrief`

Hands the app the brief for the exact generation that was asked for it.

The generation binding is released immediately only when there is intentionally no brief.
A valid settled brief is first persisted beside its token, then retried idempotently until
the app acknowledges it. That keeps duplicate observations harmless without making one
dropped POST destroy the only copy that can finish the transaction.

An interrupted or empty compaction is not a short brief — it is no brief. Half a

handoff reads exactly like a whole one to the chat that receives it, which is why

this is the one place the extension refuses to send something it has.

First settled observer wins. If another observer runs while delivery is in flight it

reuses these bytes rather than replacing the durable identity with a later DOM reading.

## `GOAL_STABLE_MS`

---------------------------------------------------------------- goal loop

How long everything about a finished turn has to stay still before the goal loop
believes it.

The same problem the compaction settle window exists for, and the same four signals —
see settleBrief. The difference is what a mistake costs: a compaction that fires early
hands over half a brief, and a goal reply that fires early types "what about the tests"
into a chat that is still in the middle of writing them, which the model then answers as
if it were a correction. A turn that really did finish pays this once.

Shorter than BRIEF_STABLE_MS on purpose. A brief is written once per session and is worth
fifteen seconds of certainty; the goal loop runs after every turn, and the request it
leads to takes far longer than this window anyway.

## `GOAL_POLL_MS`

How often the settling turn is re-read.

## `GOAL_WATCH_MS`

The ceiling on watching one turn settle before giving up on it quietly.

## `GOAL_TYPING_WINDOW_MS`

How long a ready draft waits for a composer somebody else is using.

## `GOAL_CONTINUABLE`

The turn endings worth writing a next message about. See noteGoalTurn for the rest.

## `MAX_OBJECTIVE_CHARS`

How long a specific goal may be. Matches MAX_GOAL_OBJECTIVE_CHARS in src/shared/goal.ts.

## `currentObjective`

The goal this chat is being driven towards, '' when it has none.

## `goalUsable`

Whether the goal loop could act in this chat at all, before any turn is considered.

Either the standing switch, or this chat's own goal. The app applies the same rule

to the request itself, and reports no goal at all for a chat the loop may not drive.

A worker chat is already being driven — by the prime agent, through the agents

tool. A second author typing into it is two conversations in one composer.

## `noteGoalTurn`

A turn just ended. Decide whether the goal loop wants to answer it.

Called from finishGeneration with that generation's own section and outcome, which is the
only place both are still known. Everything refused here is refused for a reason that
does not change a second later, so nothing retries.

Not a turn to continue from. `stopped` is the user's own hand on the stop button and

is exactly the turn they are about to say something about themselves; `failed` and

`stalled` describe a turn whose text cannot be trusted to say where the work got to.

`interrupted` used to be refused with them, and that was wrong. It does not mean the

user stopped anything — endOutcome() reaches it only when `userStopped` is false — it

means ChatGPT closed its own turn early, which is the single moment this loop exists

for. A retained live regression is the whole argument: four consecutive prime turns

ended `interrupted` with "ChatGPT marked the turn interrupted", the answers said in

as many words that work was still unfinished, and the loop declined every one of them

without drawing anything, so from outside it looked like a feature that never ran.

A compaction owns this turn: its answer is the brief, not a message to reply to, and

the chat is about to be replaced anyway.

One draft per generation, and this is the near half of that rule; the app holds the

other half against a retried request. See /goal/draft.

Goal is now authoritative for this exact completed turn. Raising the sender tab is a

courtesy after that decision, never an input to it: hidden tabs take this same path and a

failed focus request must not stop the draft. Claim goalTurnId first so the visibility

change caused by focusing cannot re-enter this turn and request/focus it twice.

## `maybeRecoverResumeGoalTurn`

Recovers exactly one resume-caused answer that the recorder never saw while it was live.

Chrome may suspend/throttle a hidden replacement tab long enough for React to mount Stop,
render the whole first answer and remove Stop before this isolated world runs another
observation. There is then no local `turn_start`, so the ordinary `finishGeneration()` →
`noteGoalTurn()` edge can never happen. The resume command itself is the missing provenance:
this document sent the only user message in a fresh chat, and the app ACKed the continuation
into that exact conversation. That lets us recover this one new answer without ever treating
an arbitrary historical answer as fresh work.

Goal policy is evaluated only after `/activity` has returned B's post-commit config. If Goal
was not usable at that boundary, consume the hint just like an ordinarily observed turn
would have been skipped; enabling it later must not replay history.

A concrete navigation away ends the one-tab provenance. Do not carry B's first answer

recovery into whichever chat happens to be opened next.

A normally observed generation already entered Goal, or a draft restored from the app

proves another page-side trigger got there first. Either way the recovery hint is spent.

Null means B's post-commit policy has not arrived yet. That is the exact race this helper

exists to bridge, so keep the hint rather than deciding from stale/default settings.

## `maybeRecoverResumeGoalTurn > users`

The resume bootstrap is the only user turn we are entitled to reason from. If somebody

manually continued before recovery ran, the conversation has moved on and the old first

answer must not generate another user message behind theirs.

## `maybeRecoverResumeGoalTurn > fiber`

For a tracked turn refreshFiber() closes directly from endMessageId. This missed turn

has no local generation to close, so read the same exact terminal fact here instead.

## `maybeRecoverResumeGoalTurn > recoveredTurnId`

Stable across a content-script reload, and deliberately a local generation-style id rather

than a website message id. The app's /goal/draft idempotency therefore sees one turn even

if the activity wake/foreground event is delivered twice.

## `maybeRecoverResumeGoalTurn`

noteGoalTurn synchronously claims goalTurnId before its first await. Persist the spent

provenance immediately so a reload cannot synthesize a second id/request for this answer.

## `watchGoalTurn`

Waits for the finished turn to be finished, then asks the app for the next user message.

`turn_end` is where this starts, not what it acts on — for the same reason settleBrief
exists. The stop control flickers between phases of one answer, prose stops growing while
a three-minute build runs, and a tool rail goes still both between calls and during one.
So the answer text, the tool rail, the stop control and the app's own count of running
local calls all have to agree, and hold agreeing, before a word is typed into anybody's
chat. An app that cannot be asked counts as busy, exactly as it does for a brief.

A new generation opening is not a delay — it is the answer: the conversation moved on by
itself, and the message this loop was about to write is about a turn that is no longer
the last one.

Somebody — the user, or a turn ChatGPT started on its own — is talking again.

An answer with nothing in it is not an answer to continue from, and asking a model

to write the user's next message about it would be asking it to invent one.

Two dead ends, and until now neither left a mark: the panel simply went away,

which from outside is indistinguishable from a loop that never ran at all. That is

most of "auto goal didn't fire" — it may well have fired, looked at this turn and

declined it without ever saying so. The three exits above stay silent because each

of them means the conversation moved on and there is nothing to report; these two

mean the loop gave up on a turn it was watching, and now say which.

## `requestGoalDraft`

Asks the app to draft the next user message. The answer arrives on the activity feed.

The phase is kept rather than collapsed into `failed`: it names the step that

stopped, so the bar draws the run where it ended instead of back at the beginning.

From here the draft lives on /activity: its stage, its streaming text and — once — the

message to type. See maybeSendGoalReply, which runs on every pull.

## `maybeSendGoalReply`

Types a ready draft into the composer and sends it, once.

Report the delivery outcome for each retired draft.

The composer belongs to the user. `insertPrompt` refuses one that already holds text, so
a half-written message is never overwritten; this waits a while for it to be free and
then gives up honestly rather than typing over somebody mid-sentence.

The message already crossed the browser's irreversible boundary. A lost ACK may make

the app re-offer it, including after a content-script reload; only retry the receipt.

Settings are live. Turning Goal Mode off (or removing its key) while OpenRouter is

drafting must revoke permission to type the result, even if that result becomes ready

on the very poll that carries the new setting.

The model read the conversation and decided the thing the user asked for is done.

That is the loop ending the way it is meant to, not a failure.

A turn started while the draft was being written — the user typed, or ChatGPT began

something of its own. The draft is about a conversation that has moved on.

Somebody is writing in it. Keep the draft and try again on the next pull, until

the window runs out — at which point the message is dropped rather than queued

behind a draft the user may still be working on.

Sending is the irreversible step. Record it before the fallible ACK hop so a lost

receipt can never turn the same ready draft into a second user message.

Only once the draft is spent. This marks when *this draft* first found the composer

in use, and the retry path above measures its two-minute patience against it — so

clearing it on every pull, as this used to, restarted the window each time and the

give-up could never arrive. A draft that is still waiting keeps its start time.

## `INTERRUPT_WAIT_MS`

How long to wait for ChatGPT to actually stop after the stop button is pressed.

## `TOOL_SETTLE_MS`

How long to wait for local tool calls and their recorder tail to settle before refusing.

The app deliberately keeps an unattributed completed call visible as pending while its
request-id evidence can still land. That recorder grace is 15 seconds in production.
This browser-side deadline therefore must be comfortably larger than that grace or an
otherwise-finished call can deterministically turn a harmless attribution delay into a
refused compaction. Thirty seconds leaves the recorder its full window plus durable-write
headroom without making a genuinely stuck local call wait anywhere near BRIEF_WATCH_MS.

## `TRANSCRIPT_RENDER_WAIT_MS`

How long an app-opened `/c/<id>` page may take to render its transcript.

## `SETTLE_UNKNOWN_TRIES`

How many silent answers about pending calls to sit through before refusing.

## `peekPendingTools`

How many local calls are running right now, asked fresh.

The stored `pendingTools` is only refreshed by the activity loop, which ticks on its
own schedule — far too coarse to wait on, and stalled entirely while a pull is already
in flight. This asks the same endpoint from the cursor the page already holds, which
returns whatever it would return anyway and advances nothing, and reads one number off
the answer. Null means the app could not be asked, which is not the same as zero.

## `waitUntil`

Polls a condition. Resolves true when it holds, false when the budget runs out.

## `cancelCompact`

Cancellation is one-way on the page too. The handoff turn may already be generating,

but once the user cancels its answer must never be delivered as a brief afterwards.

Release before the network await so a turn that settles during that await also sees

no capture to redeem.

## `checkStatus`

-------------------------------------------------------------- commands

## `OPENED_CONVERSATION`

The conversation this document was opened at, read once before ChatGPT rewrites anything.

Historically null for a fresh chat and set only for an existing-chat revival. ChatGPT can
now preallocate an ordinary `/c/<uuid>` for an otherwise empty New Chat before any user
message is sent, so a non-null value is no longer sufficient evidence that this document
was opened onto an existing authored conversation. deliverCommand() combines this immutable
opening route with the authored transcript before deciding revival-vs-fresh authority.

## `markerId`

The command id this page was opened for, from ?clf= or #clf=.

Both, because ChatGPT's router rewrites the query on its own and the fragment
survives that. It is a correlation id and nothing else: redeeming it needs the bearer
token that only the service worker holds, so a copied link is inert.

## `commandAttempt`

Picks up the instruction this tab was opened for. Once per document, and that is all.

On a conversation that does not exist yet — a worker's own chat, or the replacement for
a compacted session — or, for a revival, in the one existing chat the app named when it
opened this page and nowhere else. Never over a composer the user has started typing
into, and never in a chat this command did not name.

One page, one marker, one attempt at a time. The service worker may re-offer the same
inert command id after a startup-ordering miss; the bridge redeem/receipt is the durable
single-owner authority, so a retry after an attempt returns is safe while concurrent
duplicate delivery remains impossible.

A message this tab actually sent is reported as sent even if the conversation id never
turns up, because the alternative would be typing the same instruction twice.

The current page-side command attempt, before or after the durable bridge ownership cut.

A recovered deferred marker is intentionally weaker than a fresh app wake. It may wait here
for a final answer, durable recorder flush, or an existing user draft without owning the
bridge command yet. A later app wake for the same worker must be able to replace that inert
waiter; once redeem starts, however, ownership may already be changing durably and no local
preemption is safe.

## `commandReadinessInitialized`

Existing-chat revivals must not race recorder recovery.

On a reload the Stop control can be missing for one render even though the app still has
this turn open. `resumeOpenTurn()` restores that durable fact before the first observation;
only after that boot handshake is complete may a revival call the page idle.

## `notifyCommandReadiness`

A readiness waiter is advisory until it owns the bridge lease. One broken listener

must never disturb observation/recording of the turn whose completion it is waiting on.

## `RESUME_GOAL_STORAGE`

The one first answer a Compact & Resume bootstrap can make before this hidden page ever
observes a live generation.

This is deliberately page provenance, not "the newest finished answer" recovery. Merely
opening an old resumed conversation must never restart Goal from transcript history. The
marker exists only after this document itself sent a resume bootstrap and the app ACKed the
A→B continuation commit. sessionStorage keeps that proof across a content-script reload in
the same tab without turning it into durable chat state that could fire days later.

## `(file)`

A corrupt/blocked entry loses only this one recovery hint. Ordinary observed turns still

drive Goal exactly as before.

## `clearResumeGoalPending`

In-memory ownership is enough for the live document.

## `persistResumeGoalPending`

The live document can still recover the turn; reload recovery is best effort.

## `bindResumeGoalTurn`

A second local generation means the conversation has already moved beyond the bootstrap

answer this marker was allowed to recover.

## `revivalBlockers`

The exact existing worker chat is genuinely safe for another user message.

Broker terminality is intentionally absent from this predicate. `agents finish` says the
worker may be revived; it does not say ChatGPT has finished rendering the assistant turn
that contains that tool call. The recorder's conservative generation state is the latter.

What currently keeps a revival from submitting, by name (empty when it may submit).

## `waitForRevivalSubmitReady`

Waits without redeeming the per-document bridge lease and without touching the composer.

That ordering is the durability property: if this tab reloads, the service worker restarts,
or the browser disappears while the final answer is still streaming, no dead RUN_ID owns the
command and no half-inserted revival text exists to recover. A replacement document can make
the same readiness proof and race for the one durable redeem later.

## `waitForRevivalSubmitReady > readyEnough`

Ready, or blocked *only* by a composer draft the app's own ledger claims.

Waiting on any draft forever was the wedge: an app-typed draft a background-tab send
click silently failed to submit never changes again, so the revival never redeemed
and never reported anything — silence, in exactly the chat that most needed the push.
`/activity` now carries the squeezed texts this app itself asked to type here; a
blocking draft that matches one is the app's manufactured wedge and ends the wait, so
the redeem path can clear it and proceed. User writing matches nothing in that ledger
and keeps its absolute protection: the wait continues untouched.

## `waitForRevivalSubmitReady > check`

Snapshot exactly what this already-finished turn left in page custody. Later observations

are allowed to exist independently; they must not turn this into an unbounded "queue must

be globally empty" condition. Object identity is stable until the durable flush path

removes an entry, so this is a precise custody fence rather than a queue-length guess.

One flush is capped at 200 entries. Keep draining immediately only after a proven

durable batch; on a non-durable/service-worker failure, leave the exact entries in

place and wait for a later observer/lifecycle signal to retry instead of busy-polling.

A service-worker/app outage is not evidence that the chat is unsafe forever. Keep

the command outside the bridge lease; a later observation/lifecycle wake can retry.

## `waitForRevivalSubmitReady`

Recorder observations still call notifyCommandReadiness(), so MutationObserver is a

latency optimization rather than the only path out of the wait.

## `waitForDeferredRevivalCustody`

Establishes restart-safe browser custody of an inert revival marker before the page is
allowed anywhere near the bridge redeem boundary.

`defer_revival` persists only command id + exact conversation id in extension-local storage.
A failed storage write is therefore a failed custody handoff, not permission to continue in
the current document and hope it survives. Keep retrying while this exact page remains alive;
no command text has been fetched and the composer is still untouched, so retry is safe.

Deferring is not a promise that the other tab will act. The service worker prefers a

document that already holds this chat, which is right while that document is live — and

just as easily names one from before an extension reload, or one whose page is wedged.

That tab holds the chat and never redeems, and this tab, opened by the app for this

exact command and holding its marker, waits behind it until the command expires. Take

the job back instead. Racing the other tab is safe by construction: the bridge hands one

command to one document and answers the second with command_taken.

## `commandJournalGate`

Fresh app-opened chats do not journal their first observations until the command ACK.

For a resume, `/commands/ack` is the transaction commit that moves the durable local
session A→B. `observe()` starts in parallel with `runCommand()`, so without this gate B
could flush its pasted brief first, eagerly creating a second local session; the later
rebind then left that three-event "Resumed …" shadow behind forever. Holding the tiny
opening batch here makes the order exact: send bootstrap → learn B's chat id → ACK/commit
→ release observations into the already-moved session. Workers benefit too: their slot
binding lands before their first recorded event.

## `waitForComposer`

Waits for ChatGPT to expose a connected composer without putting bootstrap delivery
behind a chain of timer samples.

The old readiness gate required `document.readyState === 'complete'` four times in a
row, 250 ms apart. That is unrelated to whether the composer can accept a prompt, and
Chrome deliberately throttles chained timers in background tabs. In practice an
app-opened blank chat could therefore sit there for tens of seconds before we even
tried to insert the handoff. DOM mutation is the event we actually care about: return
immediately when the composer already exists, otherwise wake the instant React mounts
one, with only a bounded timer as the failure deadline.

Close the tiny race between the first lookup and installing the observer.

## `runCommand > source`

Once per command rather than once per document. A worker's tab is opened by a bootstrap

and then lives on, and the prime waking that worker later is a second command for the

same page: a document-wide latch would refuse every revival a worker ever gets.

## `runCommand`

No bridge redeem has started yet, so this is only cancellation of a browser-side waiter.

Wake its readiness observer immediately; its async finally block is identity-guarded and

cannot clear the newer attempt that takes over below.

## `runCommand > requireUrlMarker`

A command recovered from the service worker's numeric-tab custody is still a fresh

app-opened command, but ChatGPT has already erased its ?clf/#clf marker while routing

through /c/WEB:.... Requiring markerId() again after redeem makes that recovery path

self-contradictory: registration successfully recovers the command and the next fence

immediately rejects it. URL-origin commands keep the stricter marker fence; a custody-

recovered command is fenced instead by this document's registered tab ownership plus

the bridge's single-owner redeem and the fresh-chat conversation check below.

## `runCommand > gateJournal`

Only a fresh worker/resume page needs the no-shadow-session journal gate: its first user

message creates/binds a brand-new conversation. A revival stays in the existing worker

session, and its *previous* assistant turn may still be finishing while this command waits.

Gating that existing chat would suppress exactly the final /events we need to durably close

the turn before the new user message is allowed through.

## `markDeliveryStep`

Records a delivery's progress where the steward can read it (html[data-clf-delivery-step],
via the DevTools port). A revival that never redeems used to leave no trace at all: the app
saw only "did not report back", and nothing said which wait or fence stopped it.

## `markDelivery`

Writes a delivery attribute on <html> only when its value changes. Every setAttribute queues
a mutation record even for an unchanged value, and the revival readiness wait observes
attributes on the whole document and re-renders this marker on every record. Writing
unconditionally from there fed the observer its own write: an endless microtask loop that
froze the page's main thread at revival-submit-ready (2026-09-27, every existing-chat send).

## `deliverCommand > openingRoute`

Which conversation, if any, this delivery is entitled to type into.

For a marker in this document's own URL it is the one the app opened the page at, read

before ChatGPT could rewrite anything: `/c/<id>` for a revival, nothing at all for the

two commands that open a chat which does not exist yet. A marker that turns up in an

existing chat with no conversation in its own opening URL is neither of those — a stale

marker carried in by history, a back button or a copied link — and is refused before the

redeem, so it neither types into somebody's chat nor claims a command a genuinely fresh

tab is still holding.

A command handed over by the service worker has no marker in this URL and no useful

opening URL either: a worker's tab was opened at `/` and only became `/c/<id>` when its

own bootstrap was answered, so the page it was opened at says nothing about the chat it

has now. What fences that path instead is the pair of exact conversation checks around

it — the service worker only offers the job to a document already showing the chat the

command names, and the redeemed command's own `conversationId` is compared below.

## `deliverCommand`

An app-opened `/c/<id>` page renders its transcript some time after the route exists; a

long chat on a loaded renderer can take many seconds. Classifying before that made every

slow revival look like a preallocated empty chat and fail as "a different conversation".

A genuinely preallocated fresh chat stays empty, so it only pays this bounded wait.

## `deliverCommand > openedConversation`

A marker-bearing fresh tab may already have a /c/<uuid> even though ChatGPT has not

accepted any user message. That preallocated route is transport state, not evidence that

the command was redirected into an existing chat. Existing authored chats remain revivals.

## `deliverCommand`

runCommand gated the journal while this page could still have been a fresh chat, which is

what an app-opened /c/<id> page looks like until its transcript renders. It is now known to

be a revival of an authored chat, and a revival must not be gated: its readiness fence below

waits for exactly these observations to flush. Left gated, flush() refused forever and every

existing-chat send waited at revival-submit-ready until the app gave up (2026-09-27).

A same-chat command is a revival. Do not cross the per-document redeem boundary merely

because its composer exists: ChatGPT keeps that composer mounted while the worker's final

assistant answer is still streaming. Busy is a waiting state, not a failed revival, and

waiting must leave both the durable command and the user's composer untouched.

Persist only the inert marker/conversation correlation before waiting. If this document,

its MV3 service worker, or the whole browser disappears, the replacement browser process

can put the same marker back in front of this exact chat. The prime's text stays solely in

the app-side command until the later redeem succeeds.

RUN_ID names this document. It is what makes the command single-owner: a second tab

on the same marker is a different document and is refused, while this one's own

request is answered.

From here onward a competing fresh wake must not supersede this attempt: the bridge may

persist this document as owner before the response gets back to us.

The app could not be reached at all, so there is nothing to acknowledge and nothing

to acknowledge it to. Its own deadline ends the command; this page stops here.

Cancelled, superseded, taken by another page, or from a previous run of the app.

A stale marker types nothing.

## `deliverCommand > target`

What this command is for, as the app states it. A revival names the conversation and

will not be typed anywhere else; fresh worker/resume/send commands name none.

## `deliverCommand`

Do not turn an account-wide ChatGPT throttle into a failed worker or a replacement

storm. The bridge will interpret this exact terminal reason as transport backpressure

and hold the logical replacement action for a bounded cooldown before trying once more.

No model/user text has crossed the composer boundary yet.

`/commands/redeem` persists RUN_ID as the command owner before returning `boot`. This is

the exact boundary the service worker needs before it may close the app-opened fallback:

a response here means this document owns the durable lease, not merely that an async

attempt was started. If the fallback got there first, `boot` is null and the false path

above leaves that winning tab alive.

Current bridges reject this before leasing the command. Keep the page-side half too:

an older bridge (or a stale test fixture) must still never let a worker/resume marker

found in an existing chat terminalise the command that belongs to a fresh page.

Only a command that names a conversation is ever handed to an existing document.

The app opens a revival at exactly `/c/<target>`; fresh commands open at `/` and name no

target. So a page whose own opening route is the chat the redeemed command names is that

chat, whatever it has rendered: a stalled chat that ended in a ChatGPT error can show no

transcript at all. Run the same submit-readiness wait a recognised revival gets.

## `deliverCommand > freshRouteStillOwned`

ChatGPT may assign the empty fresh document its first concrete UUID after this function

began. Adopt exactly that route while the conversation is still unauthored. Once a user

or assistant message exists, a different route is somebody's existing chat and cannot

be adopted by a fresh command.

## `deliverCommand > stillOnTarget`

Redeeming the command proves which *document* owns it, not which SPA route that

document will still be showing after the await. ChatGPT can navigate this same

document to an existing conversation while the worker/app answer is in flight. An

empty composer there looks exactly like the marked fresh one, so text checks cannot

fence the irreversible send. Keep proving both facts that made this page eligible:

the marker still names this command, and ChatGPT still shows the same empty fresh route.

A command handed over by the service worker has no marker in this tab's URL to check;

the conversation fence above is the stronger half of the same proof and applies to it.

## `deliverCommand`

Field-proven, paid for in lost ticks: in a background tab ChatGPT's send button reports

enabled and the click silently no-ops, leaving the inserted text as an *unsent draft*

that then blocks every later push into this chat. Activate the tab before driving the

composer, every time. Best-effort — an unfocusable window still gets the attempt, and a

failed send below now rolls its own inserted text back instead of manufacturing a wedge.

## `deliverCommand > squeeze`

Compared with whitespace squeezed out of both sides. The composer is a rich-text

editor: a blank line in the bootstrap becomes a paragraph break, and `textContent`

stitches the paragraphs back together with no separator at all.

## `deliverCommand`

The composer is the readiness signal. Page-level `readyState` says whether every

resource finished loading, not whether this editing host is usable, and waiting on it

is what turned a fresh resume tab into a blank tab for a minute on a throttled page.

## `deliverCommand > requestedWait`

Fresh ChatGPT home pages hydrate the editable composer substantially

later than their shell. On the rack the live recurring-task acceptance

failed after the old 12s deadline even though an independent CDP probe

observed the same home page mount its editor after several seconds.

A system-cron fresh-chat task has an explicitly longer browser deadline,

conveyed by the bridge in its redeemed command. Nothing in this value

changes the normal direct-send, workstream, or worker behavior.

Bound the value even though the bridge is the only expected source.

## `deliverCommand > requiredThinkingEffort`

The exact existing-chat target or replacement action is itself authoritative

continuation metadata; do not depend on a newly added broker field for it.

## `deliverCommand`

Give synchronous React/input work one microtask turn to replace the editing host, then

re-prove the exact draft before the irreversible send. This used to sleep for 100 ms.

Long-hidden Chrome tabs throttle wall-clock timers, so that tiny "stability" delay became

a foreground dependency: the wake could own the durable bridge lease and have its text in

the exact worker composer, yet never reach Send until the user reopened the tab. A

microtask preserves the hydration guard without putting delivery behind tab visibility.

Compare the entire whitespace-normalized value: a prefix proves insertion happened,

but it would also approve user text appended after focus moved into this tab.

The browser opener can focus this fresh tab while the user is typing elsewhere. The

point-in-time empty check above is not enough: any edit after insertion must preserve

the user's draft and abort, never submit a bootstrap/user-text mixture as a worker task.

## `deliverCommand > wedged`

The click ran and nothing on the page accepted it — the background-tab silent no-op

shape. The composer's text was proven to be exactly this command's own just above, so

remove it rather than leave the unsent draft that wedges every later push. Only our

exact text is ever cleared: if the composer changed meanwhile it is left alone.

## `deliverCommand > diagnostic`

The bridge keeps only the first 200 characters of a failure, so lead with the fields

that discriminate a disabled or unfocused send from a slow acceptance.

## `deliverCommand`

A revival already names and repeatedly proved the exact conversation before the send.

Once ChatGPT accepts that user message there is nothing left to discover, and waiting on

a 500 ms timer creates a duplicate-delivery window in background tabs: the page can reload

or be suspended after the send but before the ACK, causing the app to roll the worker back

asleep and type the same prime instruction again on the next wake. Report the irreversible

send immediately with the already-proven target. Fresh worker/resume commands still need

the loop below because ChatGPT has not assigned their new conversation id yet.

A managed workstream replacement is a plain send that opened a fresh chat. Once

ChatGPT accepts the message, delivery is irreversible and the page must not keep the

bridge lease hostage while waiting for the SPA to publish the conversation id. ack is

durable in the extension before it talks to the bridge; without an id it is stored

provisionally under this tab. The ordinary bind/events path fills the id and drains that

same ACK as soon as ChatGPT names the conversation.

The conversation id only exists once ChatGPT has accepted the message, and it is the

whole point of the report: for a worker it is what binds the slot to this chat and

starts it, and for a resume it is what the session is moved onto. Bounded by the same

clock the app is running, so this page never outlives the command it is working on.

The ACK is the continuation commit. Only after it succeeds is B entitled to inherit

A's Goal policy/objective, and only a resume bootstrap can create the missed-first-turn

recovery described by maybeRecoverResumeGoalTurn(). Worker bootstraps are driven by

their prime instead and must never arm Goal.

Sent, but this tab never saw an id, so nothing can be bound to it. Reported honestly:

the app ends the slot or the continuation rather than waiting on a chat it cannot name.

## `noteStopClick`

----------------------------------------------------------------- start

## `notePageHide`

Hand over anything still queued before this script stops existing. The worker

outlives the page, so this is the last chance for these observations to survive.

`persisted` means the page went into the back/forward cache: it is frozen, not

gone, and the same script resumes on pageshow. Reporting that as a close ended the

session and the next observation reopened it, which is where the flood of

"session … reopened" came from — several tabs each cycling with nothing changed.

Conversation lifetime is owned by the service worker's tab tracking. A document

pagehide also happens on reload, so closing here corrupts live turn identity.

## `every > timer`

One bad tick must never stop the loop.

## `scheduleActivityPull`

The next scheduled pass retries after worker/app recovery.

## `scheduleActivityPull > drafting`

A goal draft lives entirely on this feed — its streamed text is what the stage panel

shows, and the finished message only arrives here — so it polls at the live cadence

even in a hidden tab, which is exactly the tab this feature runs in.

## `watchComposer`

Re-attach immediately when React swaps the composer out, rather than up to a second

later. Cheap because it does nothing unless our node has actually been detached.

The one-second tick is the fallback, and it is enough on its own.

## `(file)`

Apply popup changes immediately in every open ChatGPT tab.

Popup commands target this tab directly; no bridge credential is involved.

## `runtimeMessage`

Recorder takeover revokes every browser-facing control channel, not only observation.

A predecessor left registered in this same isolated world can otherwise win a ping or

revival response race against its successor even though sendToWorker() is already inert.

background.js uses this only to distinguish a live isolated-world recorder from the

dead context Chrome leaves behind when an unpacked extension is reloaded while the

ChatGPT document stays open. No page/session data crosses in this health check.

Popup diagnostics. Ids and counters only — no prose, no transcript, no page text.

A revival the service worker wants to hand to the document that already has this chat.

The response is deliberately delayed until `/commands/redeem` made this exact document

the durable owner. background.js may close the app-opened fallback only after that fact,

never merely because this listener managed to start an async function.

Fresh-chat counterpart to the existing revival handoff. The service worker sends this

only to the numeric tab for which it captured the app-opened command marker. This closes

the startup ordering race where the document registered just before that custody became

visible and therefore cached commandId=null. The bridge redeem remains the single-owner

authority, and runCommand() deduplicates a simultaneous ordinary startup attempt.

## `startupCommand`

A marked page has exactly one job before ordinary page restoration: deliver the

bootstrap it was opened for. Do it first. Putting runCommand() behind checkStatus(),

resumeOpenTurn() and restoreCapture() made a fresh empty resume tab wait on completely

unrelated startup traffic before the handoff was even inserted. The command journal

gate stays closed until ACK/commit, so beginning normal observation afterwards also

preserves the no-shadow-session ordering documented above.

On an ordinary existing chat there is no marker and this resolves immediately, after

which the established reload handshake remains unchanged: resumeOpenTurn() is still

awaited before the first observe() so a reloaded live turn cannot be duplicated.

Prefer the marker still present in the URL, but do not require the router to preserve it.

A fresh ChatGPT tab currently passes through `/c/WEB:...` before a stable conversation id

exists and that SPA rewrite can erase both `?clf=` and `#clf=` before this content script

starts. The service worker captured the exact marker against this numeric tab at creation

time; document registration returns that durable tab-owned copy. No text is carried here,

and redeem remains the single-owner authority, so this recovery cannot duplicate a send.

Fresh worker/resume pages still deliver before status restoration: they own an empty New

Chat and need no prior conversation lifecycle. A revival is the opposite. Let the recorder

restore this existing chat's durable open turn first, otherwise a reload during a Stop-button

flicker could call the page idle before it has learned that the previous turn is still open.

## `HISTORY_RETRY_MS`

A conversation page whose history read ChatGPT throttled.

Observed 2026-10-11: with the account's history budget spent, ChatGPT answers the page's
`GET /backend-api/conversations/<id>` with 429 ("Too many requests", Retry-After 12-34 s).
The page then renders no turns and no submit-ready composer, so a command opened into it
waits out its whole deadline and expires, and the app's retry opens another tab that
spends another history read. ChatGPT then shows "Could not load this ChatGPT conversation"
with its own Retry button and does not fetch again by itself, even after a reload.
Pressing that Retry after the backoff loads the conversation; a reload is the fallback
when the error panel is not mounted. The attempt count lives in this tab's sessionStorage
so it survives a reload and is reset once the conversation renders; a pending command's
?clf marker survives the reload too.

## `historyLoadErrorRetry`

ChatGPT's own Retry button beside its history-load error, or null when not shown.

## `(file)`

Relabelling on the observe tick as well as the activity tick: the calls are

already known here, and ChatGPT rendering a block a second after we heard about

its call used to mean waiting for the next poll to see the real label.

Only now, with every binding above initialised, does this recorder answer for itself.

`chrome.runtime.id` is the exact orphan test: an invalidated isolated world keeps its

globals and its timers but loses that property, so a successor can tell a live

recorder it must not disturb from a dead one it must replace.

`alive` gates sendToWorker(), so this is what actually silences the old recorder:

no observation, evidence or command of its can reach the app afterwards. Its

intervals drain themselves on their next tick through every().

Detached DOM and an invalidated extension world are both normal takeover states.

Hand ChatGPT's own labels back before the successor paints its own.

A detached/rewritten DOM is not worth failing a handover over.

Presentation cleanup is best effort; ownership was already revoked by `alive=false`.

## `observe > settledTurn`

The actual 2026-11-23 OpenMath cron successor left its local turn

generating for nine minutes after ChatGPT had displayed a completed

answer: native Stop was absent, the exchange's own

data-talvt-turn-state was "complete", no Core tools were running, and

a final assistant message was visible. The first Stop-dropout had

latched an earlier interruption/unknown result; a completed exchange

could not overrule that latch and this observer kept reporting

"No tool call for five minutes" instead of closing the turn.

This is NOT a time-based stall guess: ChatGPT itself owns the

completed exchange status, and the completion must be on the exact

generation-owned assistant section. Preserve real recorded failures

and unfinished connector calls; never manufacture a new user prompt.
