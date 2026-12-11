# Design notes: `src/main/bridge.ts`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `(file)`

The local bridge between the Chrome extension and this app.

A second loopback server, separate from the MCP endpoint, because the two have
opposite requirements: the MCP endpoint refuses any browser origin on purpose,
while this one exists to be called by a browser extension.

It has a second caller. `/send` is for a program running on this computer — a script or
a local agent driving the user's own chats — and it presents its own credential rather
than the extension's. Everything else here belongs to the extension.

What keeps it safe:
  · 127.0.0.1 only, never 0.0.0.0
  · the only unauthenticated routes are /hello (a fixed identifying string) and
    /pair, which issues the token to a caller on 127.0.0.1 — see the route for what
    that deliberately does and does not buy
  · every extension route needs the bearer token issued by /pair, compared in
    constant time, and stored encrypted rather than in config.json
  · /send needs the separate local token — see readLocalToken — and grants only what
    the person at this keyboard could do by typing into the composer themselves
  · the Origin must be absent or a chrome-extension:// origin, so a web page cannot
    drive any of it
  · bodies are capped and extension requests are rate limited

It is deliberately not a general control API. It accepts observations about a
ChatGPT conversation, hands back activity summaries and queued commands, and puts a
message into a chat. It cannot read a file, run anything, or change a permission.

## `mayOwnUnattributedWorkstreamCall`

The in-flight tool-call charge, as every surface of this app reports it.

`call-context.ts` cannot import the recorder — everything imports call-context — so the
evidence that scopes an *unplaced* call is injected here, at the one place that already
holds both. Always go through these three wrappers: a raw `runningToolCalls(id)` reverts
to charging every unattributed call against every chat, which is the fleet-width deadlock
(see `mayOwnUnattributedCall`), and it would revert silently.

A successfully admitted ordinary call can only belong to the logical workstream whose

current opaque token admitted it. If the target conversation is durably bound to a

different workstream, that call is not merely unlikely to be the target's call: the

workstream admission boundary proves that it cannot be. This is what lets the steward's

orchestrator call invoke the normal send/revive path without deadlocking on itself.

## `mayOwnUnattributedWorkstreamCall > claimed`

The same proof survives a reclaim: the target's own recorded claim line names another

workstream. Without this, one unbound stream's calls blocked every send to every chat

once reclaims had unbound the rows (2026-10-01, math-notes-ipad vs new-qual-site).

## `ToolClock`

What the composer's tool clock shows for one chat, from this app's own call record.

`workstream` is the row bound to this chat, or null while no row is. `running` is every
call this app is executing for the row or for this exact chat. `lastCall` is the newest
finished call in the row's recorder session and in this chat's own session. All times are
this machine's epoch milliseconds; the page reading them runs on the same machine.

## `bindWorkstreamFrontend`

Binds the controller's current ChatGPT frontend for a logical workstream.

Conversation ids are routing/observer state only. The recorder thread is owned by the
model-claimed workstream and browser observations reach it through that routing map.

## `browserRoutePromotions`

Every browser route rewrite the extension has reported (`WEB:<uuid>` → server id).

`WEB:<uuid>` is a client-only route: the ChatGPT backend answers 400 for it, and the tab
moves on to the server id within seconds. A fresh chat's page usually reports that rewrite
*before* its command ACK names the provisional route, so a promotion applied only to rows
already holding the old id is lost and the late ACK binds a dead route permanently: turn
boundaries never match the row, revive targets no tab, and archive is rejected. Remember
every rewrite and resolve late ids through it.

## `browserRoutePromotionAt`

When each promotion was reported in this run. A client route is not unique to one chat:
since 2026-10-11 ChatGPT opens every new chat of a browser profile at the same
`local-chatgpt:<uuid>` route, so a promotion recorded before a fresh-chat command existed
names an earlier chat. Restored promotions have no time here and count as earlier.

## `noteBrowserRoutePromotion`

Durable because a tab can still show its WEB route after a restart; the reaper and every

late ACK must keep resolving it to the chat the controller now records.

## `forgetEarlierBrowserRoutePromotion`

Drops a client route's promotion recorded before `since`, which belongs to an earlier chat
opened at the same route. Returns whether one was dropped.

## `opensFreshChat`

Whether this command types into a chat that does not exist until it is sent.

## `currentBrowserRoute`

ChatGPT can reuse one local-chatgpt:<uuid> route for a subsequent fresh

chat. If that route is now the current frontend of a workstream but its

recorded promotion points to a chat the SAME workstream has retired,

the promotion belongs to its predecessor. Never reopen that retired

chat as the new worker's browser route. This is especially important

when an opening command is superseded by an admitted model tool call:

its normal fresh-chat ACK then cannot clear the earlier promotion.

## `DEFAULT_PORTS`

Fixed candidates so the extension can find the app without being told a port.

## `PORTS`

The shipped range is fixed on purpose. Isolated live-acceptance/dev daemons can run beside
an installed app that already holds 8765; `CLF_BRIDGE_PORTS=0` asks the OS for a free port,
and an explicit list lets an isolated browser profile target a known parallel bridge.

## `STALE_SWARM_MS`

User-requested orphan safety net: slow enough to require durable inactivity, not a heartbeat lease.

## `ABANDONED_TURN_MS`

An open worker turn with no durable write for this long was abandoned by its page.

## `observationWritesInFlight`

/events batches currently between parse and durable/session+worker lifecycle completion.

## `RATE_LIMIT`

Requests allowed per rolling minute, across all routes.

## `COMMAND_DEADLINE_MS`

How long the app waits for the tab it opened to do the job, before failing it.

A deadline, not a retry interval. One command is one delivery: the app opens the exact
chat, and this is how long that page has to redeem the marker, type the bootstrap and
report which conversation it landed in. Long enough for a tab to open, ChatGPT to finish
loading and the composer to accept text on a slow machine.

What happens when it runs out is `drop()`, which is an ending rather than another go:
the continuation is aborted and the session stays in the chat it is already in, or the
worker slot is failed and the prime is told. Someone who wants to try again presses the
button again — one press, one chat — where a background retry loop produced tabs minutes
after everybody had stopped expecting them.

## `PAGE_REPORTING_MS`

A page that has reported within this window is alive; older silence means it is broken.

## `pageReporting`

Whether the chat's page is still reporting to the recorder, i.e. alive rather than wedged.

## `WORKSTREAM_COMMAND_DEADLINE_MS`

Controller-owned workstream sends are unattended; a slow exact-chat/fresh-chat open must
not turn a five-minute stall threshold into another multi-minute wait.

## `WORKSTREAM_SENT_IDENTITY_DEADLINE_MS`

After ChatGPT accepted a fresh managed-workstream message, only route identity remains.
This is a different phase from delivery: the text must never be typed again. Give the page
one fixed minute to publish a conversation id; repeated provisional ACK retries do not renew it.

## `COMMAND_TTL_MS`

Past this age an ordinary bootstrap/restored command is stale.
An exact-chat revival that already opened its target waits for page submit-readiness
under its broker reservation, up to the ceiling below.

## `deliveryErrorText`

Keep the first observation and the final browser state when evidence exceeds the receipt field.

The Codex formatter adds a counted truncation marker outside its byte budget.

## `REVIVAL_WAIT_CEILING_MS`

The ceiling on the exemption above.

A revival waiting for its own chat to become submit-ready is deliberately exempt from the
acknowledgement deadline, because a worker's chat can legitimately stay busy for a long time
and that must not read as a failed wake. Nothing bounded that exemption, so a revival whose
page never came back stayed queued for good: it survived every restart and was re-opened on
each one, and because a waiting revival also does not hold the delivery slot, a queue holding
several of them opened a tab for every one at once. Two hours is past any real chat being
busy, so beyond it the wake is stale rather than patient.

## `MAX_SEND_CHARS`

The longest message a local caller may have typed into a chat.

The same 4000 characters a worker task, a prime->worker message and a chat goal are each
bounded to. This is one user turn in a ChatGPT composer, not a document.

## `SEND_VERIFY_HORIZON_MS`

How long after a send is acknowledged as typed the app keeps expecting the recording to
show a fresh `turn_start` before calling the delivery unverified.

A click receipt is not delivery. The one proof a message actually reached ChatGPT is the
recorder observing the turn it started, and field recovery work measured wedged chats
coming back to `turn_start` within 90 seconds — so that is the default horizon, and a
caller who knows better may widen or narrow it per send within the clamp below.

## `SEND_LEDGER_STATE`

Durable ledger of texts this app itself asked the browser to type, per conversation.

This exists for one field-proven wedge: in a background tab ChatGPT's send button reports
enabled and the click silently no-ops, leaving the just-inserted text as an *unsent draft*
that then blocks every later push into that chat ("the composer already holds something").
A draft that exactly matches a text this app previously asked to type is the app's own
manufactured wedge, not user work, and the page is allowed to clear or send it. A draft
matching nothing here stays untouchable — it is somebody's writing.

## `LOCAL_TOKEN_FILE`

The file a local program reads to find the credential for POST /send.

## `BROWSER_DISCONNECTED`

Durable explicit-disconnect marker stored in the bridge credential slot itself.

Generated bridge tokens are base64url, so `!` can never collide with a real credential.
Keeping the latch in the same encrypted, serialized secret store makes revocation and
pairing one source of truth across app restarts instead of inventing a second state file
that could disagree with the token after a crash.

## `BROWSER_PRESENT_MS`

How recently a ChatGPT tab must have talked to this app to count as open.

Every open tab polls /activity for its own conversation every few seconds, whether or
not anything is happening in it, so this is a direct observation rather than an
inference. Generous enough to survive a throttled background tab missing a couple of
polls.

How recently the extension must have been heard from for "which chats are open" to
be a question this app can answer at all.

Distinct from the above on purpose: silence from one conversation means that chat is
closed only if the browser half is otherwise talking to us. Silence from the whole
extension means we know nothing, and the multi-agent broker treats those two cases
very differently before ending somebody's run.

## `MAX_BRIEF_CHARS`

The longest native compaction brief the browser bridge will carry across.

This used to be 24k characters, which silently forced even a model instructed to write a
large token-budget handoff down to roughly six thousand tokens. The model-side prompt owns
the semantic ceiling (30k tokens); this is deliberately *not* another token approximation.
It is only a generous runaway-input guard, far above a normal 30k-token operational brief.

## `boundBrief`

Cuts an over-long brief down to what will be typed, from the middle.

Truncating the end was worse than not truncating at all: a brief is written TASK first
and NEXT / DO NOT last, so cutting the tail hands the fresh chat pages of history with
the instructions for what to do about it deleted — and nothing in the text says so. The
two ends are the parts that must survive, so the middle goes instead, with a marker in
its place. Both halves therefore end and begin at a line boundary where one is near.

## `boundBrief > headRoom`

The tail is the actionable half, so it gets the larger share.

## `CommandSpec`

What the extension is asked to do: open a ChatGPT chat and type one message into it.

Three kinds. Two of them open a *new* chat; `revive` is the one that deliberately does not.

There used to be a general "type into an existing conversation" command, and it was removed
for good reasons: it was used to nudge workers the app had already given up on and to tell a
doomed worker its run was over, and both were ways of driving a chat the app does not own on
the strength of a guess about what was happening inside it. `revive` is not that. It is
addressed to one exact conversation this app opened itself and has kept bound to a worker
slot ever since; it carries the prime's own words, in a run that prime is still running; and
it happens only because that prime asked for it in a tool call this app authenticated. The
chat is reopened because the worker in it is being given more work, which is the whole of
what a sleeping worker is for.

Only the *spec* is kept, never the finished text. A resume's text belongs to the
continuation transaction, which hands it over exactly once; a revival's is whatever that
worker's inbox holds at hand-out time. Building both there is what keeps that true.

Waking a sleeping worker in the chat it already has.

`conversationId` is the target and the fence at once: the page has to already be showing
that exact chat before anything is typed, so a revival cannot be redirected into a fresh
composer, into another worker's chat, or into whatever the user happened to open. `runId`
stops a revival left over from a retired incarnation from ever reaching the same friendly
worker id in a later run.

The replacement chat for a Compact & Resume.

Carries the continuation's token rather than the brief: the transaction owns the text,
decides whether this command may still have it, and is the only thing that can say the
move happened. Keyed by session, because compacting the same chat twice is one job whose
brief got newer — not two fresh chats, which is what keying on the handoff produced.

One message, typed into a chat, on behalf of a local program.

The agent-free member of this union. `conversationId` is a target when it is set and the
same fence a revival gets — the page types only if it is already showing that chat — and
null when the caller wants a chat that does not exist yet. Nothing here binds a worker
slot or opens a run, so what it lands in is an ordinary chat the recorder sees like any
other. `nonce` is what keeps two sends two sends: the queue folds a repeated worker
bootstrap or resume into one job because those are one chat being opened twice, and two
things the user said must never collapse that way.

`stopFirst` and `reloadFirst` are the two page actions a local caller may ask for
*before* the text is typed, and neither is ever the default.

`stopFirst` presses ChatGPT's Stop control in the tab holding this chat. The composer
refuses a new message while a turn is in flight, so a turn that will never finish makes
the chat unreachable by anything — the whole state a caller most wants to recover was
the one state nothing could recover from outside the page. This is the plain verb for
it: no inference about whether the turn deserved to be stopped, because the agent
driving the fleet decides that with context this app does not have. The app's part is
to report the turn's state truthfully (see conversationTurnState) and to do exactly
what it was told.

`reloadFirst` reloads the page holding this chat once before the message is typed —
the recovery for a document that is alive enough to poll but stuck behind a turn its
renderer will never resolve. It is advertised exactly once per command and only while
no document has redeemed the command, so it can never cost a lease or loop.

## `CommandSpec > requiredThinkingEffort`

Explicit effort for an initial controller-started workstream.

## `Command > claimedAt`

When this command was handed to a page, and so when its deadline started.

Null means nothing is working on it. A command is not retired at the moment it is
handed over — the page still has to type into the chat and tell the app which chat that
was — so this is what `timer` counts from, and what tells a second page that one is
already on it.

## `Command > timer`

The one-shot that ends this command when its deadline passes. Memory only.

One timer per command, armed when it is claimed and cleared when it is retired. There
is no periodic sweep behind it: nothing about a command changes on its own except
running out of time, so the only clock in this file is the one that says so.

## `Command > owner`

The page that redeemed this command, while its lease holds.

One command is one chat, so it is delivered to one page. A second page on the same
marker — a reload restored into a new document, a duplicated tab, "reopen closed tab" —
is refused rather than handed the same bootstrap to type into a second conversation.
Memory only: a command restored from a previous run has no page waiting for it.

## `BridgeCommand`

The wire form the extension receives.

## `BridgeCommand > requiredThinkingEffort`

Exact native composer setting required before an automated continuation.

## `BridgeCommand > type`

Why this chat is being opened.

The content script needs this after a successful fresh-chat ACK: only a Compact & Resume
replacement is allowed to arm the one-turn hidden-tab Goal recovery provenance. A worker
bootstrap must never do that, while a revival already names an existing chat. Keep the
command kind explicit on the wire rather than asking the browser to infer authority from
nullable agent/conversation fields.

## `BridgeCommand > text`

Text to type into the conversation. Short by design.

## `BridgeCommand > agent`

Agent this tab will be, when the command comes from multi-agent mode.

## `BridgeCommand > conversationId`

The conversation this command is *for*, when it is for one that already exists.

Set only for a revival, and the page treats it as a precondition rather than a hint: it
types only if the chat it is looking at is this one. Null is the ordinary case and means
the opposite precondition — a chat with no conversation of its own yet.

## `BridgeCommand > staleDrafts`

Whitespace-squeezed texts this app previously asked to be typed into this exact chat.

The page compares a pre-existing composer draft against these before refusing: a match
is the app's own wedge (a background-tab click that silently no-opped) and may be
cleared or sent; anything else is user writing and stays untouchable. Empty for the
commands that open a chat which does not exist yet.

## `BridgeCommand > composerWaitMs`

Scheduled fresh chats may take longer to hydrate than ordinary direct sends.

## `commandRetirementsAwaitingBroker`

Worker/revival transports already removed from live delivery but still kept in durable
snapshots until the broker-side failed/sleeping transition has crossed its own fsync.

The bridge queue and swarm are separate files. Without this fence a timeout/overflow can
persist "command gone" first, crash, then restore the older `invited`/`waking` broker row
with nothing left to explain or settle it. Keeping the old transport on disk is the safe
crash side: restart can retry/reconcile it; only after broker durability may it disappear.

## `commandRedeems`

Serializes the broker-claim + browser-lease half of one revival redeem.

## `browserPresent`

Whether this app can currently see the browser at all.

False before the extension has ever talked to this process, and again once it has
gone quiet — in both cases "no tab reported that conversation" means nothing.

## `noteBrowserSeen`

Records one authenticated browser sighting and schedules the inverse state transition.

Presence is process-local, unlike pairing. The extension polls frequently, so every new
sighting pushes this deadline out. If those polls stop because Chrome/extension went away,
the timer emits exactly the state change the renderer otherwise has no reason to request.

## `unpair`

Forgets the token, so the next browser to ask gets a new one.

The only remaining manual step in the extension's lifecycle, and it is a revocation
rather than a setup: there is nothing to press to connect.

Clearing the credential is ambiguous: it is also what a fresh install or repaired

secrets store looks like, and those are intentionally allowed to provision silently.

This impossible-as-a-token sentinel preserves the user's explicit intent across both

the extension's next poll and an app restart.

## `json`

------------------------------------------------------------------ helpers

## `originOf`

Decides whether a request may be served at all, and what to echo back for CORS.

The point of the check is to keep web pages out: a page can never suppress or forge
its Origin, so refusing every http(s) origin means chatgpt.com itself — and any
other site the user has open — cannot reach this server. `Origin: null` (a sandboxed
frame) is web content too, and is refused with them.

A missing Origin is allowed, because Chrome does not always attach one to an
extension's own fetch once the extension holds host permission for 127.0.0.1. Those
requests still have to present the bearer token, which is the boundary that actually
carries the weight here; the Origin check is only the anti-web-page layer.

## `readLocalToken`

The credential a local program presents to POST /send.

Deliberately not the extension's bearer token. `/pair` mints that one and reissues it
whenever the browser reconnects, so a CLI holding it would silently lose the route the next
time Chrome came back — and a local caller sharing the browser's credential would also be
able to reach every route the browser can. This is its own secret, for the one route.

It lives in a file rather than the encrypted secret store because the whole point is that a
program which is not this app can read it: there is no other way to hand it over. `0600` is
therefore the entire access control, and the exposure is the one `/pair` already documents —
anything running as this user can obtain it. What it grants is narrower than that route's:
one typed message into a ChatGPT chat, and nothing else on this machine.

## `ensureLocalToken`

Mints the local credential once, at startup, and leaves an existing one alone.

The bridge still starts. Without the file /send answers 401, which is the honest state.

## `extensionProtocol`

Records which extension build is talking, and complains once if it is the wrong one.

An extension a release behind fails in the least helpful way possible — it connects,
it pairs, and then some routes quietly do nothing. One warning naming both versions
turns that into something the Activity log answers directly.

## `readBody`

Past the cap nothing more is kept, but the stream is still consumed and

discarded. Destroying the socket instead would reach the extension as

ECONNRESET, which it cannot tell apart from the app having crashed.

## `tooLarge`

Answers an over-sized body.

A real status is worth more than a dropped connection here: the extension retries on
a network error and would post the same over-sized batch again forever, where a 413
tells it to split the batch. The rest of the body is drained by readBody, and the
request timeout bounds a client that never stops sending.

## `OBSERVATION_KINDS`

---------------------------------------------------------------- validation

Not stored as transcript content. These request records populate the exact

requestId -> conversationId correlation registry.

Not stored either: a claim line the page read from rendered prose, which binds a

workstream to this chat (see the claim-line loop in `/events`).

## `OUTCOMES`

Deliberately excludes `observer_lost`: only the app may append that outcome. An observer

cannot report its own absence, so a page claiming it would be fabricating a closure the

attribution layer treats specially (see recorder.ts closeStaleObserverTurns).

## `MAX_CALL_EVIDENCE`

Connector requests accepted from one turn. Far above any real turn's call count.

## `TOOL_NAME`

The shape of a tool name we are willing to match a recorded call against.

## `parseCallEvidence`

Rebuilds the per-call evidence the page reported, field by field.

The extension read this out of ChatGPT's React state, and the page can post the same
message shape itself, so none of it is trusted: every field is reconstructed rather than
copied, the tool name is *checked* against its pattern and never trimmed to fit (trimming
turns a value that failed validation into one that passes), and duplicate message ids are
dropped on both sides rather than one of them being picked.

What this evidence may do is bounded in the recorder, not here: it can say which
conversation a call this app *already ran* belongs to. It never creates a record, never
names an agent, and never carries an argument value.

@param untooled when true, a sighting with no tool name is kept as long as it carries a
  request id. Attribution and rendering want different things from this list. A tool row
  in the transcript is meaningless without a tool name, so `/events` still requires one;
  the request-id -> conversation join does not use the name at all, and requiring one
  there meant an id ChatGPT had already published was ignored until the `api_tool`
  message it belonged to cleared the safety check — routinely longer than the recorder's
  evidence window, so the call was filed under Unattributed activity while the page had
  been able to name its owner the whole time.

## `parseCallEvidence > requestId`

Rebuilt like everything else here — an opaque id checked for shape, and a finite

number — so the page cannot smuggle anything through them.

## `parseObservations`

Turns whatever the extension posted into observations we are willing to store.

The extension reads an undocumented page that can change under it, so nothing from
it is trusted structurally: unknown kinds are dropped, text is capped, and an impossible
timestamp is replaced with now. Historical transcript timestamps are valid input: opening
a months-old chat is exactly when we need ChatGPT's own creation time so its messages can
be interleaved with already-recorded MCP calls instead of all appearing at reload time.

Long final handoff-style answers are valid transcript content too. Keep this aligned

with the page-side assistant bound so the bridge does not silently become the next

truncation point after Fiber/content.js accepted the whole message.

## `workerFinalAcrossBatches`

Resolves a worker's terminal assistant row across the browser journal's batching boundary.

content.js closes a generation synchronously, but its final Fiber refresh crosses a MAIN-world
async hop. `turn_end` can therefore reach one `/events` batch and the matching final assistant
row the next. Requiring both in one HTTP body turns a completed worker into a zombie even though
the recorder already has both facts durably.

Only turn ids touched by *this* request are candidates, and an older candidate is rejected once
a later turn_start exists. That keeps a reload replaying historical assistant rows from
terminalising a worker that has already moved on to a newer turn.

A replay of turn A after turn B has begun is history, not current completion evidence.

## `conversationId`

Current ChatGPT routes are legacy UUID-shaped ids, WEB:<uuid> or local-chatgpt:<uuid>.

## `goalWorkerChat`

May the goal loop write the next message in this chat?

The switch is one setting, but it is the *prime's* setting. A spawned worker already has
an author for its user turns — the prime, through the agents tool — and its brief is the
whole of the objective it was given. Letting the loop type into it too puts two hands on
one wheel: the worker answers a question its prime never asked, finishes against that
instead, and reports back work nobody ordered. Worse, every worker in a run would be
spending OpenRouter credit in parallel on drafts the prime is about to override anyway.

So: on for the prime, on for an ordinary solo chat that has never been a worker, and off for
every active, dormant or explicitly retired worker, whatever the global switch says. Worker
identity outlives the scarce active-run claim, so this check uses durable ownership/fences
rather than treating `run === null` as proof that a chat is solo.

Active membership is not the whole worker-identity boundary anymore. Once the last worker

stops, its owner history parks and the exact worker chat nevertheless remains a worker

forever (until explicit clear). Goal must not start authoring user turns in it merely because

its run is dormant.

## `goalActiveFor`

May the loop act in this chat at all — by the switch, or by this chat's own goal?

The switch is the standing rule for every chat: keep going whenever ChatGPT itself says
something it was asked for is unfinished. A *specific goal* is one chat's own instruction,
given deliberately, naming the finish line; asking somebody to also find and flip a global
switch before the goal they just typed does anything would be asking them to say yes twice.
So either is enough — and the worker rule still overrides both, because there the prime is
already the author of the user's turns.

## `chatIsWorking`

-------------------------------------------------------------------- routes

Is ChatGPT working in this chat right now?

The live half of the automatic-compaction rule, and the reason it is asked here rather
than remembered in the session: `generating` is a fact about the connection this process
is holding open, so it cannot survive a restart, a closed tab or a crash the way a
durable flag can — which is exactly the property that keeps a stale chat quiet. Reopening
a 500k conversation from last week starts no turn, so it never looks like work.

In-flight tool calls are deliberately *not* counted. They are global to the app rather
than to one chat, and a worker's `exec_command` running elsewhere must not make an idle
chat look busy. It costs nothing: ChatGPT keeps the turn open while it waits for a tool
result, so mid-tool-call is already mid-turn here.

## `handle`

A preflight always carries an Origin, so a missing one here is not our extension.

## `handle > "access-control-allow-private-network"`

Chrome asks for this before letting an extension reach a loopback address.

## `handle`

Identification only. Deliberately says nothing about roots, permissions or state.

## `handle > token`

Silent provisioning on loopback.

There used to be a six-digit code here, so the user had to be looking at the app

before a browser could attach. In practice both halves are the same person on the

same machine, installed together, and the code was a step that failed far more

often than it protected anything — the app was unreachable and the user was typing

numbers. The bearer token is still real and still required on every other route; it

is simply issued to whoever asks on 127.0.0.1 rather than to whoever can read the

window. What that gives up is stated plainly: any program already running as this

user can obtain the token, and with it read recorded ChatGPT activity and queue an

"open a fresh chat" command. It can still not read a file, run anything, or change

a permission — the bridge has no route that does. A web page cannot: originOf

refuses anything that is not a chrome-extension:// origin, above.

## `handle`

The system cron executable owns the cadence; the app owns exact recurrence,

persistence and fresh-chat creation. Local-token auth is deliberately

separate from the Chrome extension's browser credential.

Scheduled work (src/main/scheduled). The system timer calls /recurring-tasks/tick each

minute. The local credential guards each route.

One message, into one chat, for a program running on this computer.

Ahead of the extension's auth wall because it presents a different credential — see
readLocalToken. It is otherwise the same transport a worker bootstrap rides on: the app
opens the chat, the page redeems the marker, types the text and reports which conversation
it landed in. Nothing here binds an agent or moves a session, so the chat this reaches is
an ordinary chat, and the extension records it exactly as it records the user's own.

The only route on this server that a local program may use to *do* anything; its three
siblings — GET /send/outcome, GET /conversation/status and GET /sleep/status — are
read-only and only report on chats. The bridge still has no route that reads a file, runs
a command, or changes a permission, and none of these adds one: this one puts words in a
chat, presses Stop, or reloads a page, all of which the person at this keyboard can
already do by hand; the other three only say what happened.

## `handle > expectedConversation`

Explicit owner-authorized external watchdog. A 30-minute watchdog tick

must not be stuck behind an overlong terminal call merely because

that call holds the exclusive workstream lease. A cancellation is

requested only for the exact bound conversation observed by the watchdog,

and only for terminal calls already at least five minutes old.

The ordinary MCP finally block, not this receipt, proves settlement.

## `handle`

The context is the brief every auto-continuation re-sends. A stale one re-steers a worker

on each advance: on 2026-10-02 new-qual-site's original brief overrode the owner's later

redirect within twelve minutes of auto-continuation being switched on.

## `handle > reason`

Recovery is an explicit steward decision after examining the live chat,

tool-call and repository evidence. The maintenance timer does not infer

a dead model from a quiet lease. Prefer revival of the exact last claimant

over replacing an unbound-but-identifiable conversation unnecessarily.

## `handle > verified`

An explicit local steward who checked the account's unarchived listing

may revive one formerly retired last claimant. The workstream state

still requires exact claimant and expected-row identity matching.

## `handle`

Nothing can redeem a command while the user has the browser disconnected, so this would

open a tab that types nothing and then fails ninety seconds later. Say so instead.

The single-driver invariant of the sleep/wake architecture: while a conversation is

slept or waking, exactly one serialized wake->record->push-next sequence owns it, and

an external push would race that sequence (two drivers collided during the validation

experiment). Refused with a typed reason and a concrete next-check hint rather than

queued into a tab that does not exist. Inert while sleepWake is disabled and nothing

is slept.

## `handle > rawMode`

What this send is allowed to do to a turn that is already running.

`refuse` is the default: it never interrupts a running turn and, when the recorder

already knows that turn is generating, it does not queue a browser command at all.

Opening a second tab and waiting for submit-ready is not a harmless queue: when that

command later expires, its document can become the observer whose disappearance makes a

healthy managed workstream look detached. `stop_first` is the explicit opposite and

must be asked for at the call site every time — a mid-turn stream is producing work,

and destroying it is a deliberate act, never something a default does by accident.

## `handle`

Both page actions name a chat that already exists. A fresh chat has no turn to stop and

no page to reload, so asking for either there is a caller mistake worth saying out loud

rather than a flag that silently does nothing.

## `handle > state`

The facts about the target as this app can actually observe them, attached to every

answer this route gives. Not a judgment and not a gate: the agent driving the fleet

decides whether a turn should be interrupted, and a refusal or an acceptance that does

not say what state the chat was in forces it to guess or to go round the app.

## `handle`

A reload is itself the caller's explicit page action, aimed at exactly the chat whose turn

the recorder still calls generating (a page that stored `chat_error`, or a renderer stuck

behind a turn it will never resolve). Refusing it here left `just revive` unable to reach

the one state it exists for.

Stopping a live turn is rare, deliberate and destructive of work in flight, so it is

recorded here with everything that identifies the turn it ended. This is the honest

record of what the app did on a caller's instruction, not a permission check.

## `handle > rawHorizon`

The caller may bound how long "typed" is allowed to remain unverified before the

outcome route calls it undelivered. Clamped: a sub-second horizon can only produce

false negatives, and an unbounded one is a caller that never learns the truth.

## `handle`

The page refuses to type while this is above zero, and an unattributed call is charged

to every chat until its owner is proven — so a caller whose message is never typed needs

this number to tell "that chat is busy" from "some other chat's call is blocking it".

## `handle > inFlightCalls`

Which calls, and how old. A bare count cannot be told apart from a wedged app, and

that ambiguity is what sent a steward to the composer instead of here.

## `handle`

Echoed rather than assumed. A caller that meant to interrupt and did not say so

should see `refuse` here and not discover the difference from a silent expiry.

## `handle > conversation`

The target's turn state at the moment this was queued. Null for a fresh chat.

## `handle > outcome`

Queueing is not delivery. This is where the caller learns what actually happened.

## `handle`

The typed outcome of one queued send, for the local program that posted it.

A click receipt is never success here. The states, in the order a healthy send moves
through them: `queued` → `delivering` → `typed` (page ACKed, verification pending) →
`sent_verified` (a fresh `turn_start` reached the recording within the horizon). The
terminal alternatives each carry the concrete next action: `typed_unverified`,
`refused` (in-flight tool-call charge rule), `draft_left_in_composer`,
`no_live_composer_tab`, `expired`, `failed`, `unknown_command`.

What this send was asked to do to the page, and what the target chat looks like

now. A `stop_first` send that is still queued has either not been picked up by a

page yet or is waiting on a turn that has not gone down; `conversation` is how a

caller tells those apart without opening the browser.

One conversation's turn state, for the local program deciding what to do about it.

Read-only, local credential, and facts only. `just chats` answers the same question from
the recording on disk and gets one thing wrong that matters: a canonical message keeps
the time it was first seen, so a chat writing a long final answer looks to it exactly
like a chat that stopped. This route reads the live recorder instead, where a streaming
revision is a durable write and moves `lastStoredAt` every time the prose grows.

It reports and does not conclude. There is no "stalled" field here on purpose: whether a
turn open for eleven minutes with no stored observation for four of them is a wedge or an
agent thinking is a judgment that needs the task, and the agent driving the fleet has
that. What it needs from here is the numbers, including the honest nulls — a conversation
this app has never recorded says `known: false` rather than inventing an idle state.

`lastTurnEnd` and `lastChatError` expose the latest durable lifecycle failure and page fault,
including their outcome, detail, text, and observation times. They are facts from the same record,
not a new verdict and not a replacement for inspecting the page when those clocks disagree.

## `handle > pendingTools`

The same two numbers the send path answers with, so a caller deciding whether to

push does not have to queue a message to find out what is in the way.

## `handle > sleeping`

Sleep/wake owns this conversation while it is slept or waking, and a push would be

refused. Null when the feature is off or this chat is not managed.

## `handle`

The sleep/wake fleet projection, for the local program driving pushed conversations.

The fleet-wide read-only local-credential route, beside the per-command
/send/outcome and the per-conversation /conversation/status: per-slept-
conversation state (slept/waking, key bound or keyless, next check time) plus the
typed event ring — `woke_ready` is the signal that a conversation has its finished
turn recorded and accepts the next push. Adds nothing to what the bridge can do: it
reports on tabs, and still cannot read a file, run a command, or change a permission.

The sendOrigin sibling (session/send-origin.ts) is the recent `out_of_band_send` ring:

turns the app did not send, each saying what the app did to its own bookkeeping in

response, so a steward can see what the app currently believes about those chats.

`inFlightCalls` is the whole fleet's in-flight set with ages, oldest first. It is the

one place a steward can see a call that has been open far longer than the work plausibly

takes; the app reports it and never judges it, because whether a long call is plausible

depends on what that worker was asked to do — which the agent knows and the app does not.

A deliberate revocation is different from a stale credential. The extension repairs a

normal 401 by silently provisioning once, so naming this state on the first protected

request is what prevents that repair path from undoing the user's Disconnect click.

Charge only an authenticated extension. A random local process must not be able to

consume the browser's shared budget before failing origin/authentication.

This is NOT an archive/replacement action. A failed or timed-out archive

already released its old owner, and the successor can continue running.

The extension retries the precise former conversation until ChatGPT's

backend confirms its archive, independently of the successor's lifecycle.

## `handle > recoveryCandidates`

A claim rotates the opaque MCP lock before the browser can report the

replacement claim line. It can therefore leave a *live* old frontend

unbound. Neither the missing binding nor an earlier retired flag proves

that ChatGPT archived that conversation. Give the authenticated browser

extension the exact most-recent claimant to verify in ChatGPT itself.

While verification is pending, the retired-tab reaper must not destroy

that candidate. Only the original claimant is eligible; this never

guesses a chat from titles, tabs, clocks or a different workstream.

## `handle > currentClaimProven`

claimedBy alone can name an OLD chat after the opaque token was

rotated. Only a claim line carrying the current token authorizes

terminality inspection before the ordinary lease expires.

## `handle > leaseElapsed`

The authenticated browser must be allowed to inspect a terminal

error code even while the previous lease is still fresh. Waiting for

lease expiry before *detecting* an already-terminal chat is exactly

what stranded the scheduled orchestrator after context exhaustion.

The separate POST transition below still requires lease expiry for

any nonterminal same-chat recovery.

## `handle`

Browser-lifecycle authority only. These ids were current controller frontends in the

past and have been explicitly retired by archive/replacement. The extension may close

matching ChatGPT tabs; unrelated tabs never appear here.

HTTP 413 with ChatGPT's typed conversation-length code is proof

that the original chat cannot be resumed, even if its browser page

never mounted. No English error-string match and no lease wait.

The scheduled orchestrator does not auto-advance on completed turns,

but an authenticated *unarchived* incumbent is still the first chat

to recover before a replacement may be considered. Ignoring it here

left orchestrator active+unbound with an unreachable old claimant.

Do not send a continuation to an archived conversation and treat the

resulting composer failure as proof that the chat is terminal.

Authorize restoring this exact browser-verified claimant first.

## `handle > requestIds`

This is the live-turn ownership handshake, deliberately separate from transcript

delivery. A fresh ChatGPT conversation can expose metadata.request_id before its

internal clientThreadId has converged on the final /c/<id>. Piggybacking ownership on

tool_evidence meant that harmless bootstrap mismatch could cause the recorder to throw

away the exact join, wait fifteen seconds, and file every call under Unattributed.

Live 2026-08-21: conversation `6a88144a-4434-83eb-b06c-5022b77af09e` already had local

session `2026-08-21-e24b18f3` before its first MCP call, and every call carried normalized

request `77186fb4-bdda-4849-8cd7-879bb08a1617`; nevertheless that id never entered the

durable correlation registry and the calls accumulated in `2026-08-21-9d5892a4`

(Unattributed activity). The missing fact was therefore browser -> app ownership, not MCP

request-id parsing.

The content script only invokes this for the *currently generating* page turn after the

browser route itself is concrete. The app atomically ensures/reuses that chat's session,

stores unresolved exact request-id correlations through the existing recorder path, then

reads them back before ACKing. An id already proven for another conversation is refused

here without feeding contradictory evidence into the sticky conflict registry. No tool

name, clock, active-tab or nearest-turn fallback participates.

## `handle > result`

Even an already-confirmed mapping must ensure/reuse the chat session, matching /events'

first-observation semantics and making this one atomic operation from the page's view.

## `handle > reportedAgent`

Normal worker binding happens on the exact command ACK. `/events` is the lost-ACK

recovery path, but the friendly id (`worker-1`) is reused by every later swarm and is

therefore not enough authority on its own. A command-opened document also carries the

exact random command id it redeemed; only that exact (agent, command) pair may recover a

still-leased worker. Old extension builds omit agentCommandId and safely lose recovery

rather than guess from the friendly worker label.

## `handle > revived`

The page reporting for a conversation is the other half of first-hand liveness, and

the reason a worker whose tab is open is never on the silence clock at all. It also

takes back a worker this app gave up on while its tab was gone but its turn was not.

## `handle > workstreamCommandId`

A page opened by a workstream command reports that command's id with every batch. When

the command's deadline passed before its ACK, this is the only exact evidence left of

which chat the row's opening prompt started (2026-10-11: research ran unbound for hours

because every replacement chat's ACK expired and the claim line never reached the app).

## `handle`

The `workstream` result tells the claiming chat to print its lock in a claim line. Only

that chat has the lock, and only a row's current lock binds, so the line pins the row to

exactly the chat whose visible message carries it.

The command acknowledgement normally supplies this origin before the worker's first

observation. Its pending copy lives in recorder memory until a session exists, though,

so an app restart in that narrow gap used to create an origin-less worker session even

though the broker had durably restored the exact worker binding and task. Reconstitute

the same origin from that authoritative binding before the recorder creates the session.

## `handle > terminalErrorObserved`

ChatGPT can reject the POST before mounting a turn. A typed SSE

failure is an independent browser event and must not be gated on the

DOM recorder producing a matching turn_end.

## `handle`

How full this chat is, measured by the app's own session record rather than by

anything the model said about itself, and fed in before the finish reconciliation

below. That ordering is the whole point: a worker that crossed the context ceiling

during the very turn it is now ending has to end for good, and the broker can only

know that if the measurement lands first. Restart re-derives it from the same place,

because the durable session is what carries the figure across a crash, not the

snapshot: the first observation batch from a restored chat puts it back before that

worker's next sleep or revival.

## `handle > workerAgent`

Workers are one-shot jobs. A settled assistant answer plus its matching turn_end is

first-hand page evidence that the worker has completed a turn; waiting for the model

to make another MCP call solely to say `finish` leaves normal final answers as zombie

workers forever. The browser journal is allowed to split those two observations across

adjacent HTTP batches, so reconcile against the just-written durable session rather

than treating one transport envelope as a lifecycle boundary.

## `handle`

The browser treats HTTP 200 as permission to retire this final observation from

its durable journal. The session transcript above is already durable, but the

broker's terminal worker state and exact worker→prime report are a separate crash

boundary. A 200 before that snapshot lands can restore the worker as active after

restart while the browser has no observation left to replay, losing the real final

report. Keep the page's row retryable until the critical broker revision is durable.

Browser-owned completion has no later MCP call whose dispatcher can run the

ordinary quiescent-release hook. If this was the last slot-holder, release/park the

active incarnation here; wakeQueuedStoppedWorkers() runs first so already-accepted

unread work keeps the worker `waking` and therefore keeps the run active.

A browser tab closing is not evidence that the server-side ChatGPT turn has stopped.

In particular, after a swarm ends the retired-worker lease is the only authority fence

that keeps that old worker conversation from immediately becoming an ordinary chat and

continuing to call local mutation tools. Retired leases expire on their own TTL; a page

lifecycle signal must not revoke them early.

The extension owns this lifecycle. A swarm whose prime chat is gone has nobody to

report to, and workers that keep going are tabs writing files for a run nobody is

reading — so the run ends here, rather than the model being asked whether it is

done. A Compact & Resume in flight is the one case this does not apply to, and the

broker knows that because the continuation pinned the prime binding before the old

chat was replaced.

The activity feed the extension uses to relabel ChatGPT's tool blocks. It only

ever returns summaries of calls this app made — never file contents.

## `handle > live`

Every open ChatGPT tab polls this for its own conversation every few seconds, so

this is the app's primary first-hand evidence of which chats exist right now.

## `handle`

`/activity` itself proves that this ChatGPT page is still open. After an app restart

the durable session can keep receiving exact MCP calls while the recorder's live map

is empty; returning an empty feed here leaves Overwrite stale forever. Reattach only

when a durable session already exists, so a random poll cannot manufacture history.

Every poll is first-hand proof the page observer exists, whether or not anything is

generating — the heartbeat the open-turn staleness invariant is measured against.

A throttled background tab still lands here about once a minute; a discarded/frozen

tab or orphaned content script never does, which is exactly the distinction

closeStaleObserverTurns() needs.

## `handle > context`

Worker conversations are never Compact & Resume sources. Keep the page's

own auto-compaction switch projection off even when this worker has no live

recorder attachment yet, so a reload cannot briefly inherit the global

auto=true setting and manufacture a worker compaction attempt.

## `handle`

Old builds could let the recorder create replacement chat B before the resume ACK moved

A's durable projections. Merely opening/polling B (or a later B→C descendant) must be

enough to heal Goal; requiring another agents MCP call leaves Goal visibly on but inert.

The repair itself requires exact resume provenance and refuses worker-owned targets.

Presentation polling must stay available when a historical repair cannot be read.

Nothing is moved unless the repair proves the exact source/target pair first.

## `handle > recent`

A page reload begins at cursor zero. Never turn that into a full JSONL parse/response:

large audited sessions used to freeze the Electron main process here for tens of

seconds. The browser stream is presentation state, so send a bounded newest window and

explicitly tell the page to replace its local projection when its cursor predates it.

## `handle > stream`

App-owned transcript feed. Presentation-only: raw tool I/O stays in the local

session store. This is the source the connected page will render chronologically.

One caption, at the position it first appeared. `origin` is what makes that

work from a cursor: the page has usually already consumed the first record and

will never see it again, so the supersession has to carry the seq it replaces.

Keying the page's own store by that seq is then the whole of "updated in place".

Same supersession contract as `progress`, for the same reason: ChatGPT rewrites

an activity row's label as the step lands, and the page's store keys on the seq

of the first record so the rewrite updates that row instead of adding one.

## `handle > userAnchors`

Stable page-authored boundaries for presentation reconciliation. The extension only

needs identity and order here, never the user's text: a visible assistant response is

exactly the response after one visible user message, even when our own local

turn_start/turn_end lifecycle was split by a reload or a transient terminal marker.

Keeping anchors separate from `stream` means they can participate in the join without

ever becoming synthetic transcript rows.

## `handle > nextSince`

Legacy tool-only view, kept only while the old native-row relabeller is still a

fallback. It is derived from the same stream cursor and contains no raw args/result.

## `handle > turnId`

The extension matches its DOM blocks against this, and refuses to

relabel anything when it is missing.

## `handle > requestId`

ChatGPT's own id for the connector request this call answered, from the

`x-request-id` it sent. `turnId` is a `data-turn-id`, which is minted per

page load — the same turn is `g-…` while it streams and `request-WEB:…`

after a refresh — so it cannot survive a reload, and without this the

relabeller had nothing durable left to match a reloaded transcript on.

## `handle > agent`

Raw arguments stay in the local session store; browser rendering needs only the summary.

## `handle > tokens`

What the *currently attached* chat is carrying, not what the local session has

accumulated over its whole life. A session that has been compacted keeps its

history and its identity across the move, so a meter reading the lifetime figure

would come back full the moment the replacement chat opened and compact it again.

## `handle > autoCompactReady`

Over the line *and* mid-turn. Both halves matter: the level is what makes it

fire at all, and the liveness is what keeps it off a stale chat that is merely

being opened — see chatIsWorking.

Worker tool identity is its logical workstream, but reusable-worker lifecycle still

deliberately keeps one browser conversation so the prime can revive that exact

frontend later. Compact & Resume would replace that frontend and break the revival

contract. Workers therefore stay in their chat until the 400k reuse ceiling makes

their next stop terminal.

## `handle > context`

What the composer's meter fills against, and what its automatic trigger fires

on. Sent from here rather than worked out in the page so that the bar someone

is watching and the threshold that acts are the same number: a meter that

filled against a figure of its own would show a full bar and do nothing, or

compact a conversation that still looked half empty.

Automatic compaction is a prime/solo-chat policy only. A worker keeps the same

conversation until it stops; crossing 400k changes future revive eligibility, not

its browser route. Reporting auto=false here prevents the content script

from ever arming its automatic compaction path for a worker in the first place.

## `handle > bootstrap`

This chat was opened by the app, so its first user message is not the user's —

it is the handoff brief or the worker bootstrap this app typed. The page uses

it to fold that message away. Read off the session record rather than remembered

in the tab, so it still holds after a reload, days later.

## `handle > job`

How this chat's own Compact & Resume is going, so the page can say what is

happening instead of spinning.

## `handle > goal`

The goal loop: whether it is on, whether it *can* be on, and whatever draft this

chat currently has in flight. The draft's text grows on this feed, which is what

the panel above the composer streams — there is no second connection to hold open.

## `handle > objective`

This chat's own goal, and never a worker's: the loop is off there whatever is

stored, and reporting one would let the page offer to drive a chat the prime owns.

## `handle > blocked`

Why the switch is drawn off when the user did not turn it off. Without this the

menu says "Goal off" in a worker chat and looks like a setting that failed to save.

## `handle > pendingTools`

Local calls still executing for *this chat*. ChatGPT-native compaction waits for

this to reach zero after interrupting the turn, so the handoff is written about a

settled machine rather than one mid-edit. Recorder-only attribution settling is

intentionally separate below: once the handler/result have returned, waiting up to

REQUEST_ID_GRACE_MS to file its history cannot change the workspace and must not add

a cross-chat 15-second tax to the machine-settle barrier.

## `handle > staleDrafts`

Whitespace-squeezed texts this app itself asked to be typed into this chat. The

page's revival/send waiter compares a blocking composer draft against these: a

match is the app's own wedge (a background-tab send click that silently no-oped)

and may end the wait so the redeem path can clear it; user writing matches nothing

here and keeps its absolute protection.

## `handle > stopTurn`

The two things a local caller may ask this page to do before its message is typed,

each carrying the command id it belongs to so the page acts once per instruction

rather than once per poll. Null is the ordinary case and the default for both:

nothing here ever interrupts a turn or reloads a page that was not asked for.

## `handle > settlingTools`

Diagnostic only. A finished unattributed call is still being placed into durable

history; unknown ownership is conservatively projected onto every chat until that

attribution finishes, but this number never gates the compaction prompt.

## `handle > activeTurnId`

The generation this chat currently has open, if it has one. A content script that

has just been reloaded into a turn already in flight adopts this instead of

minting a second id for the same run. See liveConversations().

## `handle`

Claims the one durable automatic-compaction edge for this chat.

This is intentionally separate from `/compact`: the browser claims *before* it starts
the stop-and-settle barrier. A failed barrier, reload or lost response can therefore
never turn one threshold crossing into an automatic retry loop.

A claim is only meaningful while this chat is still mid-turn: an automatic compaction

is a handoff *out of work in progress*, and once the answer has landed there is

nothing left to carry across. Checked again inside the durable write, so a turn that

finishes while the claim is queued leaves the trigger unspent for the next one.

Compact & Resume, all of it, in one route.

Three shapes, because it is one button with one transaction behind it:

  open    — `{conversationId}`: start the continuation and hand back the prompt the page
            injects, plus the token every later step quotes.
  capture — `{conversationId, token, summary}`: the page watched the compaction turn
            finish and is handing over the final assistant answer for *that* generation.
            That text is the brief; there is no tool call to make and nothing to save.
  cancel  — `{conversationId, cancel: true}`: give up, and stay in this chat.

Nothing here opens a chat on its own. The replacement is queued only once a brief
exists, which is the whole of "an interrupted or empty compaction leaves you where you
were".

The capture. The page is the only party that can tell which output belongs to the

compaction turn, and it says so by quoting the token it was given when that turn was

marked. A brief for a continuation that has moved on is answered with what is already

stored rather than written again — see attachSummary.

## `handle > source`

Refused here rather than deeper, because this is where the reason can still be said

in words the page will put on screen. A brief that cannot be a brief is a failed

compaction, and a failed compaction leaves the session exactly where it is — which

is strictly better than moving it into a chat that was handed half a document and

has no way to know it. See briefShortfall.

Only the brief that would actually be stored is judged. Once a continuation holds

one, a retry's text is discarded in favour of it, so refusing that text would refuse

a capture that already succeeded.

## `handle`

The semantic refusal is terminal only once its matching abort is durable. Returning

409 here used to make content.js discard the generation-bound brief even though the

continuation was still armed in its previous state. Preserve the same retry contract

as an explicit cancel: the page retains these exact bytes and presents them again

until either the abort lands or the transaction has genuinely moved on.

## `handle > after`

`attachSummary` deliberately turns a rejected continuation-WAL write back into an

`awaiting-summary` transaction so the exact token/brief can be retried. Report that

state as a transport-retryable failure, not a semantic 409: the browser keeps the

settled brief until this boundary acknowledges it, and a 409 would make it throw

away the only safe retry even though the continuation is explicitly still waiting.

## `handle`

The command's leased phase is a crash boundary: do not tell the page capture is fully

accepted until the attempt we are about to open is durable. This also makes the HTTP

response and the browser-open side effect deterministically ordered for callers.

## `handle > already`

The same press arriving again — an impatient second click, a retried request — is the

same transaction, answered with itself. That idempotency lives in openContinuationNow.

## `handle`

Remembered from the press, not from the queued chat: a transaction that fails before

anything is queued still has to be reportable, or the page polls a button that says

nothing about the compaction it just watched fail.

## `handle > armed`

The instruction leaves this route once per transaction. A second request for the same

continuation — a retried POST whose answer was lost, a reloaded tab, an impatient

second press — is answered with the token and nothing to submit, because submitting it

again would start a second compaction turn for one transaction and leave two answers

each claiming to be the brief. A page that already armed one is watching it; a page

that did not can only wait or cancel.

## `handle > prompt`

The prompt the page injects as the compaction turn. Its answer is the brief.

## `handle`

The goal loop, from the page's side.

  draft — `{conversationId, turnId}`: ChatGPT finished that generation and the page has
          satisfied itself that it really finished. Start the one draft for it, or hand
          back the one that is already running. The answer is polled off `/activity`.
  ack   — `{conversationId, token}`: the page has typed it, or has given up on typing it.
          Either way the draft is spent and can never be typed again.

The turn id is the identity, and it is the page's own generation id — not a message id,
not a timestamp. That is what makes a retried POST, a second observer or a reloaded tab
the same draft rather than a second message into somebody's conversation.

Checked here as well as in the page, because the page's copy of the setting is a poll

old and this is the request that spends somebody's OpenRouter credit.

The specific goal one chat is being driven towards.

Set from the composer's settings sheet and persisted per conversation. Empty text clears
it. Reaching the goal stops that run but intentionally leaves the objective in place until
the user clears/replaces it, so reopening the chat still shows the finish line.

Whatever is in flight for this chat is retired on the way through, because a draft is
frozen with the goal it was started under: without this, saving a new goal would still
type the old one's message into the chat one last time.

A worker's user turns are the prime's to write. Refusing to *hold* a goal here, rather

than only refusing to act on one, keeps that rule in one place: nothing downstream has

to remember that this particular stored goal is one it must never use.

The opening message for a chat that has no id yet.

Everything else here is keyed by conversation, and a New Chat has none — ChatGPT assigns
one only when a message is sent, and the message being asked for is that one. So this
route holds nothing, streams nothing and is answered in place: the page waits for it,
types it, and comes back to /goal/objective with the real id once ChatGPT has issued it.

The two switches the composer's settings menu owns.

Deliberately these two and nothing else. Everything else in this app's settings decides
what ChatGPT may reach on this machine, and a route the page can post to must never be
able to widen that; these are the two that only decide what the app does with a chat
that is already recorded.

The same two settings, read rather than written.

`/activity` carries them on every poll, but it is addressed by conversation and a New
Chat has none — and a New Chat is now somewhere a goal can be written, so the sheet
above that composer has to be able to say what the settings are. Nothing here is
conversation-scoped, so nothing here can be: no objective, no block, no draft.

The app's own settings screen is showing these two switches as well.

Read-only bridge authority for browser custody reconciliation. The extension owns the

tabs; the app owns whether a command id can still redeem. Expose ids only, never command

text or conversation payload, so the browser can recover custody after worker/storage

loss and close stale app-opened fresh tabs without guessing from age.

## `handle > held`

Under a usage-limit hold the browser is shown no send or revival to open a tab for.

## `handle`

The targeted-open path: one page, opened by the app, redeeming the one command the

app opened it for. The id is not a credential — this route is behind the same bearer

token as everything else — it is a correlation marker, which is why a leaked URL or a

synced history entry is worth nothing on its own.

Cancelled, superseded, already sent, or from a previous run of the app. The page

does nothing, which is the point: a stale marker must never type anything.

## `handle > heldUntil`

Every typed message passes through here. While a usage-limit hold stands nothing is

typed; the command stays queued and is redeemed after the hold (chatgpt-limits.ts).

## `handle`

tidyCommands() above normally retires these. This is the fail-closed twin of that:

an empty revival has no message of the prime's to type, and a page must never be

handed a command that would put nothing, or scaffolding alone, into a real chat.

An existing ChatGPT page is allowed to claim exactly one thing: a command naming that

exact chat — a revival, or a local send addressed to it. This check happens before the

command acquires an owner, so a copied/stale worker or resume marker cannot steal the

real fresh page's lease merely by being opened inside some already-existing conversation.

One command, one page. `client` is the page's own per-document id, and the first one

to redeem owns the command until its lease lapses — a second tab on the same marker

is told there is nothing for it, while the owner's own retries are the same owner and

are answered every time.

This is what makes the marker safe to be in a URL. A marker can be reloaded, synced,

restored by "reopen closed tab", or opened twice by a user watching a slow tab; every

one of those is a second page that would otherwise be handed the same brief and send

it, and two replacement chats for one session is the failure the whole continuation

transaction exists to make impossible.

## `handle > claimedAt`

Renew rather than count another attempt: the app already spent one opening this page,

and this is that same attempt arriving. The lease is durable *before* the bootstrap is

handed over, so an app restart cannot reopen the same command into a second tab.

## `handle`

A proven MCP call won `waking -> active` before this browser claimed the wake. No

payload has escaped, so the page must not type the same queued words as a second user

message. Retire the now-meaningless bridge command without failing the active worker.

`claim()` armed the original browser-open deadline. A page can legitimately spend a

large part of that window just getting Chrome/ChatGPT started before it redeems the

marker, and content.js then has its own bounded composer + conversation-id wait. Merely

moving `claimedAt` made `isLeased()` say the lease was fresh while the old timer still

expired it at the original wall-clock deadline. Renew both halves of the lease here.

## `handle > raw`

A protocol-1 extension sends no status and only ever acknowledges a success, so

a missing status still means "sent".

## `handle`

A receipt is the final answer to an ambiguous/lost ACK response. It is replayable only

by the exact browser document and exact conversation that completed the command.

Every current page echoes its per-document client. If its command has already expired,

been cancelled or been superseded, accepting the late ACK as success strands a real

tab whose model can never be bound to the worker/session it was opened for. Legacy

protocol pages omitted client and keep their old idempotent no-op response.

Compatibility for an already-open legacy page that predates document ids: historically

an ACK whose command was already gone was an idempotent no-op. Current pages always

send `client`, so they take the receipt/404 path above and never get this ambiguous 2xx.

The document that redeemed the marker is the only document allowed to finish it.

`client` is optional on the wire for compatibility with an extension already open

during an app upgrade, but every current page sends it. When present, fail closed if

the command has since been superseded/released or another document owns it: accepting

a delayed ACK from the old page could otherwise bind a worker or commit a continuation

to the wrong chat after ownership had moved.

## `handle > opened`

The one moment at which the queued command and the conversation it became are

both in hand, and so the only chance to name that chat after the work rather

than after the bootstrap prompt about to be typed into it.

## `handle > afterOriginReceipt`

noteChatOrigin() is an awaited side operation. Cancellation, expiry, or another ACK may

have changed the command while we were there, so the original validation is stale now.

## `handle > managedFreshSend`

A successful page send without a concrete chat id is ambiguous, not terminal.

Fresh managed-workstream sends have already crossed the irreversible composer

boundary at this point. Do not leave them on the pre-send 30s delivery timer and

do not let a repeated provisional ACK renew the wait indefinitely. Persist exactly

one transition into sent-awaiting-route-identity; the extension's durable

provisional ACK is filled by bind when ChatGPT finally exposes the conversation.

## `handle`

A revival still needs the id as proof that the text landed in the exact worker chat;

an ordinary send needs it for its final receipt. In both cases retry the ACK, never

the user message.

Narrowed above.

## `handle > woke`

The send is an *offer*, not an acknowledgement: the words are in the worker's chat,

and the worker's own next authenticated call is what retires them from its inbox.

## `handle`

Only the first two are this revival's to undo. A worker that stopped waking on its

own has already been put somewhere by whatever did that, and failWorkerRevival()

ignores anything that is not still `waking`, so this cannot invent a failure.

Narrowed above: a send without a chat id is retried, not committed. There is nothing

else to do here — no slot to bind, no session to move — which is the whole difference

between this and the three commands the app issues on a model's behalf.

Sleep/wake: the typed ACK is a click receipt, so this only registers the pending

send — the recorder observing the fresh turn_start is what verifies it and starts

the sleep sequence. Inert while sleepWake is disabled.

Narrowed above.

Once the WAL/session commit is non-abortable, a conflicting/lost ACK cannot turn

it into a cancellation just because this HTTP request reached a bad branch.

A command id is precise, but it is not immortal. If the broker run changed while

this page was opening, the old command must not bind the same friendly worker id

in the new run. Normal run teardown removes these commands synchronously; this is

the last fail-closed check for a late ACK racing that teardown.

This is where a worker starts. Do it only after the post-await command ownership

revalidation above; a page cancelled while noteChatOrigin ran must never bind a slot.

The browser command and the swarm snapshot are two durable files describing one

transition. The receipt must be the *second* one: once bridge-commands says this

bootstrap is finished, restart will never redeem it again. If the worker binding /

failure that explains that receipt has not reached disk first, a crash restores an

invited worker with no command left and the broker opens a duplicate chat. Keep the

leased command retryable until the exact critical swarm revision is durable.

A fresh chat's ACK can name the provisional WEB:<uuid> route its tab already left. It can

also name a local-chatgpt:<uuid> route an earlier new chat was opened at: that earlier

chat's promotion must not resolve this one (it bound every fresh send of 2026-10-11 to

the previous throwaway chat and left it typed_unverified).

Send-origin evidence (session/send-origin.ts): every committed ACK that names a

conversation is an app-originated composer push — a local send, a worker bootstrap,

a revival offer, a resume handoff. The recorder cross-checks each observed

turn_start against this registry; a start nothing registered explains is flagged

as an out-of-band send on GET /sleep/status.

Registered *before* the durable receipt write, so no window exists in which the

command has left the in-flight queue but its send is not yet registered — a

turn_start landing there would be flagged out-of-band for a send the page has already

reported typing. The page typed it either way; that is the fact being recorded, and

it is not made less true by a local disk failure on the line below.

The semantic operation may already be committed. 5xx is intentional: old browser

code only settles successful HTTP responses, so it must retry until the app can prove

the receipt itself is durable rather than treating an ambiguous local disk failure as

completion.

The replacement's browser route may have bound before this ACK, and its model may

already have reclaimed the workstream. Release the controller command rendezvous

only after finalizeCommand durably retired the command and wrote its real receipt.

A failed bootstrap/revival can be the transition that frees the final worker slot, and

unlike an MCP call there is no dispatcher epilogue after this ACK. Settle the durable

command first, then release/park the quiescent active incarnation if no slot is occupied.

## `DurableQuiescence`

------------------------------------------------------------ stale swarm

## `wakeQueuedStoppedWorkers`

Turns already-accepted, never-offered worker inbox rows into a browser revival after stop.

The broker stages the `sleeping -> waking` reservation first; this helper owns the matching
durability barrier and only asks the browser after that exact revision is on disk. Failure is
recoverable: rollback leaves the worker sleeping with the original message still unread.

No run id means the worker's run is not active; nothing of its can be woken from here.

## `durableQuiescence`

Durable proof that one bound ChatGPT conversation has been inactive long enough to treat
as orphaned. Silence by itself is never enough: a still-open turn fails this check even if
its last write is hours old.

A turn left open by a page that detached never records its end, so "still open" alone kept

dead workers in their slots forever: lean-categories' worker-9 and worker-11 held both slots

from ~21:30 to 08:00 on 2026-09-26 while every spawn and wake answered NO_FREE_SLOT. An open

turn with no durable write for ABANDONED_TURN_MS is abandoned, not running.

Pre-1.8.8 metadata has no durable open-turn projection. Bound that one migration path

to the newest tail instead of reparsing the full lifetime on every 30-second sweep.

A live-but-idle session needs one durable terminal turn. A session with only a bootstrap

message and no turn_end is not proof that ChatGPT ever finished the worker/prime turn.

## `sweepStaleSwarm`

Retires only runs that durable state proves are quiescent/orphaned.

Immediate cleanup remains the normal path: worker Turn completed terminalises its slot,
and the prime's next authenticated MCP call acknowledges final reports and releases the run.
This sweep exists for the abandoned-tail case where no such next call arrives.

Any fleet-wide in-flight call used to abort the whole sweep, and with four busy

workstreams one almost always is, so dead workers were never reconsidered. Freeing one

worker's slot only needs that worker's own calls to be settled (checked per worker below);

releasing a whole run still waits for global quiet further down.

## `sweepStaleSwarm > stoppedByRun`

A detached worker has no browser page left to publish a turn boundary. Its dedicated

silence clock is therefore the only path that can eventually release the slot when the

server-side turn also stops calling tools. This used to run only on later MCP ingress,

which means the exact worker that became completely silent was never reconsidered. Run it

from the bridge's 30-second maintenance loop as well; attached/background workers are

explicitly excluded inside sleepSilentDetachedWorkers and still require durable turn proof.

## `sweepStaleSwarm > released`

Every prime's run is swept on its own: one run's transfer, calls or workers say nothing

about another's.

## `sweepStaleRun`

{@link sweepStaleSwarm} for one active run.

The one place a worker that never called finish is allowed to stop holding its slot, and

the only one entitled to say so: durable quiescence is proof that no turn is running, which

page heartbeats and wall-clock silence are not. Invited/unbound workers remain the bootstrap

timeout's responsibility; there is no conversation/session whose inactivity we can prove.

Stopping is sleeping. Nothing observed from outside a chat can tell the difference between

a worker that has finished for good and one that is between tasks, so this sweep never

makes that call: it frees the slot, hands the prime a worker it can wake in the chat it

already has, and leaves the ending to the worker's own finish or to the context ceiling.

`sleeping`/`waking` rows are skipped because they have already stopped, or are being woken.

## `sweepStaleRun > generatingNow`

A worker whose page detached can lose its recording (the session is unbound from the

conversation), and then durableQuiescence finds nothing to prove and never releases it.

The broker's own last sight of the worker is the fallback-free fact that still exists:

no running call, no generating page, and silent for ABANDONED_TURN_MS is abandoned.

## `sweepStaleRun > finished`

It answered and stopped. Its own last message is the report, exactly as if it had

remembered to call finish, and the worker keeps everything it knows.

## `sweepStaleRun`

New lifecycle: an active run is capacity currently being consumed, not ownership of every

reusable worker chat. The broker decides whether all slot-holders are gone and, when so,

parks the owner state while releasing the global active claim. Ask it before the legacy

orphan fallback below; under older/terminal-only semantics this simply returns false for a

sleeping worker and leaves the existing checks unchanged.

A sleeping worker is not a finished one, and a run that owns one is not abandoned: its

chats are the thing the prime comes back to. Only a run whose every worker has genuinely

ended — finished, failed, or past the context ceiling — can be released from here at all;

anything else waits for the person to clear it in the app.

## `sweepStaleRun > prime`

Orphan fallback may discard still-pending final reports only after the prime and every

bound terminal worker are themselves durably quiescent for the full grace period.

## `dropSwarmEndListener`

-------------------------------------------------------------------- server

Unsubscribes this module's swarm-end listener. Held so a restart cannot double it.

## `bridgeLifecycleEpoch`

Serializes bridge start/stop transitions while a generation marks the latest desired state.

A stop must invalidate an in-progress start immediately so recovery cannot publish/deliver
browser work during shutdown. But stop -> immediate start is equally real (rapid settings
toggles): that later start must make the queued stop stale rather than joining the cancelled
promise or letting the older stop close the newer server. Desired state + epoch gives both
directions one arbitration rule; the queue ensures their destructive socket work never races.

## `bridgeShutdownRequested`

Final app shutdown is terminal; ordinary settings-driven stop/start is not.

A renderer IPC handler can already be in flight when Electron enters `will-quit`. If that
handler finishes saving settings after shutdown called stopBridge(), its later startBridge()
must not become the newest desired state and resurrect the loopback listener during teardown.
Keep that one-way process-lifetime fence separate from the reversible desired-state epoch.

## `bridgeRecovering`

True while a bound socket is still reconstructing durable command state.

Binding is not publication. Chrome can discover the localhost port the instant listen()
succeeds, while restoreCommands() may still be awaiting a broker fsync. No request may read
or mutate that half-built command state: doing so can persist a snapshot that silently prunes
the other half of an expired revival before its broker transition is durable.

## `startBridgeOnce`

Stored scheduled-work state that cannot be read must not stop the bridge. The routes

then answer that scheduled work has not started, and this line says why.

## `startBridgeOnce > address`

Port 0 means the OS picked one; the socket knows which.

## `startBridgeOnce`

Commands from the previous run come back first, so a bootstrap that has already

failed three times keeps its history. Registering the spawn handler then replays

any worker chat the broker is still owed — a run restored from disk at startup

has nobody to ask until this moment — and queue() folds a replayed worker into

the restored command for the same worker rather than opening a second tab.

Before anything can be queued: a local caller has to be able to read this file to

reach /send at all, and it is written once and then left alone.

Recovery is part of opening the bridge, not best-effort work after it. In particular,

an expired revival cannot be pruned until its broker half is durably stopped. Leaving

the loopback server published after that barrier failed creates a half-started bridge:

later startBridge() calls see `server` and never retry recovery, while unrelated queue

writes can erase the only durable revival row. Close this socket and make the next

start perform recovery from the same durable files again.

Managed auto-advancing workstreams need their page observer at the turn boundary.

Sleep/wake state is durable across daemon restarts, so reconcile it before command

delivery resumes; otherwise a restarted daemon can leave a managed turn waiting on

the generic fallback wake timer instead of observing completion promptly.

A stop can arrive while durable command recovery awaits disk/broker state. Recovery may

finish for consistency, but it must not cross the publication boundary afterwards: no

replay listeners, no timers, and especially no browser delivery belong to a stopped app.

A settings-driven stop/start is not a process restart: the in-memory commands survive,

so restoreCommands() quite correctly skips their durable duplicates. stopBridge(),

however, cleared their memory-only deadline timers. Re-arm those retained leases from

their durable claimedAt before delivery is allowed to inspect the queue; otherwise an

expired lease looks queued again and can open the same bootstrap a second time, while

a still-live lease can sit forever with no timer to end it.

Send-origin wiring (session/send-origin.ts): the recorder needs to know whether a

queued/leased command could still explain an observed turn_start (the page can

report the turn before the ACK that registers the send lands).

The same replay contract for waking a worker that already has a chat. A run restored

from disk can hold a worker left in `waking` by a crash mid-revival; registering here

is the first moment anything can reopen that tab for it.

When a run ends — cleared in the app, finished, or taken over by another chat —

its worker chats must stop existing everywhere at once. A queued bootstrap that

outlives its run is a tab that opens later, introduces itself as a worker of

something that is gone, and cannot join.

`onSwarmEnd` keeps a set of listeners, so the disposer is held and released on

stop. Without that, a settings save that stops and starts the bridge left the

previous listener registered and the next run end cancelled commands and typed

stop notices once per restart the app had ever done.

Cancelling the queue stops the worker chats that have not opened yet. The ones

already open are not typed into: driving somebody's conversation to tell it to

stop is a second control channel, and the app has no business writing into a chat

it did not open for this. A worker whose run is gone finds that out the moment it

calls the connector, which is the only place it can act from anyway.

## `startBridgeOnce > observerSweepAt`

Same maintenance cadence, independent job: close open turns whose page observer

has gone silent, with the honest observer_lost outcome. This is the app-side

half of the turn-lifecycle staleness invariant; a discarded or frozen tab sends

neither /closed nor further observations, and without this its turn stayed open

indefinitely, poisoning temporally-unique attribution moments fleet-wide.

## `startBridgeOnce`

Anything restored from the previous run goes out now rather than waiting for a

browser to come and ask.

## `stopBridge`

Invalidate first, before waiting in the lifecycle queue. The currently executing start sees

this epoch change at its next await boundary and closes itself before replay/delivery.

## `stopBridge > request`

A newer start is the latest user/runtime intent. Do not let this older queued stop close the

server that request is keeping (or is about to bring) up.

A stopped listener cannot currently see the extension. Require one fresh authenticated

request after the next start rather than carrying a recent sighting across bridge lifetimes.

## `stopBridge > settled`

Stop admission and drain accepted extension writes. Abruptly destroying sockets here

could lose an /events or /closed item after Chrome had already handed it to the app.

Keep shutdown bounded because a wedged localhost client must not pin Electron forever.

## `stopBridge > force`

Force first, report second: what breaks the deadlock must not sit behind a call that

can throw. See the same ordering, and the same reason, in mcp/server.ts.

## `stopBridge > sweep`

One sweep is not enough. Chrome holds its keep-alive socket open between polls, so a

connection that is merely *between* requests when stop is called is idle a millisecond

later and would otherwise sit here until the 15s force. Sweeping repeatedly retires each

socket the moment its in-flight request finishes, which is the drain that was intended.

## `shutdownBridge`

Final app teardown: stop the bridge and permanently reject later starts in this process.

## `AppDraftRecord`

------------------------------------------------------------------ commands

----------------------------------------------------- app-typed draft ledger

## `FRESH_CHAT_DRAFT_LEDGER_KEY`

Reserved ledger bucket for ChatGPT's shared New Chat composer before a conversation exists.

## `appDraftLedger`

conversationId (or the fresh-chat bucket) → squeezed app-typed texts, newest last.

## `squeezeDraft`

The composer is a rich-text editor: paragraph breaks vanish under textContent, so drafts compare with all whitespace squeezed out.

## `unredeemedSendFor`

The queued local send for this chat that is still waiting for a page, if there is one.

Fenced on `owner`, not on `claimedAt`: a command is "claimed" the moment this app opens a
tab for it, which is well before any document has redeemed the durable lease and is
exactly the window both actions below live in. Once a document owns the lease it is about
to type, and a reload then would throw that lease away.

## `stopTurnDirective`

Whether the page holding this chat has been asked to press Stop, and for which command.

Re-advertised on every poll while the command waits, deliberately: ChatGPT frequently
ignores the first press, which is why the content script's own stall recovery retries too.
It stops being advertised the moment a document redeems the command or the command
retires, so nothing here can go on stopping turns after the send it belonged to is over.

## `reloadAdvertised`

Commands whose one reload has already been handed to a page. Memory only, by design.

## `reloadDirective`

The one reload this command is entitled to, handed out exactly once.

The latch is here rather than in the page because a page that reloads forgets everything
it knew, and a directive a reloading document keeps re-reading is a reload loop. Held
app-side, the second poll — from the fresh document — sees nothing and gets on with the
ordinary send.

## `restoreAppDraftLedger`

The ledger survives restarts: the wedge it names outlives the process that manufactured it.

Live entries are newer authority than disk; disk only contributes missing conversations.

## `sendVerifyHorizons`

-------------------------------------------------- send outcome verification

Per-command verification horizon, chosen by the caller at POST /send.

## `pruneSendVerifyHorizons`

Horizons for commands the bridge no longer knows are dead weight.

## `appSendInFlight`

Could an app command still put a message into this chat right now?

The send-origin classifier's evidence-gap probe (session/send-origin.ts). A page types
before it ACKs, and its observation of the resulting `turn_start` can reach `/events`
ahead of the ACK that registers the send — so a queued or leased command targeting this
conversation makes the origin honestly `unknown` rather than falsely `out_of_band`.

A command with no conversation of its own opens a *fresh* chat: ChatGPT issues the id
only when the message is typed, so nothing in the queue can name the conversation it will
become. Such a command therefore excuses only the very first turn of a chat this app has
no lifecycle history for — never a later turn, and never a chat it has recorded before,
which is what stops one pending bootstrap from laundering every out-of-band send into
`unknown`.

## `turnStartAfter`

The recorder-observed `turn_start` that proves a typed send actually landed, or null.

Read-only against the session store: the recording is the one witness that is not the
push path grading its own homework. A small backward skew tolerates the page stamping
the observation just before the ACK's HTTP round-trip completed.

## `classifySendFailure`

A typed state name plus the concrete next action, from a terminal receipt's error text.

## `commandKey`

Identity used to fold duplicate browser work.

The display/log key above is intentionally friendly, but worker names are reused between
runs. Dedupe must therefore include the run incarnation or a stale `worker-1` command from
run A can be adopted by run B after a crash/restart and keep A's command id alive.

## `persistCommandLease`

The app-open lease may be finishing just as the marked page redeems it. The page's

owner-bearing renewal is a second durable transition, not a conflict with that write.

## `persistCommandLease > work`

The staged lease did not become authoritative. Supersede durable.ts's retained failed

generation with the still-authoritative queued/current snapshot so a background retry

can never open a lease the bridge itself rejected.

## `persistRevivalRedeem`

Makes `/commands/redeem` the wake arbitration cut, including process crashes.

There are two durable files in this transaction and therefore only one safe write order.
The broker's `waking + revivable=false` claim goes first: after it is on disk, an MCP call
from the old server-side turn can no longer steal the wake. Only then is this browser
document written as the durable command owner, and only after both writes does the route
return the prime's text. A crash between the writes therefore leaves a claimed broker wake
but no browser that has received the payload; a retry may finish leasing it safely. A crash
after the owner write restores both halves and only that owner can receive the payload.

The per-command gate closes the live two-redeemer version of the same split. Without it, two
requests could both observe the idempotent broker claim while the first durability write was
in flight and race for the later command lease.

Publish our own gate *before* waiting. A third redeemer must queue behind this request,

rather than observing the same predecessor and resuming beside us when it completes.

## `persistRevivalRedeem > revival`

Re-check after waiting for a prior redeemer. An MCP call is allowed to win only before

the browser-owned broker claim is installed.

## `persistRevivalRedeem`

No browser payload has escaped. Restore the pre-claim arbitration state and supersede

any failed durable generation with that safe snapshot. If storage itself remains down,

the command is still not handed out; a later retry/restart can recover from either safe

durable side without duplicate injection.

Do NOT roll the broker claim back here. It is already the authoritative durable cut.

Keeping the worker browser-owned prevents an MCP call from taking the queued text while

the same page retries the owner write. If a different page already owns the lease, that

owner remains the only one allowed to finish the wake.

## `finalizeCommand`

The receipt and command retirement are one durable state transition. Publishing either

side in memory first recreates the lost-response ambiguity this tombstone exists to end.

## `queue > superseded`

The same bootstrap arriving twice — a restart re-requesting a worker whose chat was

never bound, or the user pressing Compact & Resume again — is one job, not two tabs.

## `queue`

Once a browser-open attempt exists, the command id + payload are one immutable

transport. Mutating its text and clearing claimedAt while its marked tab is still

alive creates split authority: the extension still owns a tab for this id while the

daemon advertises the same id as queued, so that stale tab can redeem out of order or

the later delivery can open a duplicate. Controller prompt/context changes apply only

to commands that have not crossed the browser-open boundary; an in-flight attempt

finishes with the payload it was opened for, and the next action sees the new text.

Only a genuinely different bootstrap restarts the clock and takes the lease back.

An identical repeat must leave the claim alone: releasing it would let the

deliver() that follows open a second tab for a chat that is already opening,

which is precisely the storm of duplicate chats this queue exists to prevent.

Any page that redeemed the previous payload no longer owns the replacement. Current

pages echo their document client on ACK, so a late result from that old payload is

refused by /commands/ack rather than applied to this newer one.

A newer handoff for the same chat replaces the older one in place. The queued job

stays one job — what changes is which handoff the fresh chat will be told to resume

— and its deadline starts again from this delivery, because this is new work.

## `queue > oldest`

Through drop(), never a raw shift.

A queued command is not just a row in an array: a worker command owns an `invited`

agent slot that only ever ends when something ends it, and a resume command owns a

job the page is sitting there waiting on. Shifting one out left both behind — the

worker counted towards the limit and held the single in-flight agent bootstrap so

nothing after it could open, and the resume job stayed `busy` with no command left

to finish it, which disables Compact & resume until the app restarts. Overflow is

rare, which is exactly why it must not be the one path that skips the cleanup.

## `ResumeStage`

--------------------------------------------------------------- resume jobs

One press of Compact & Resume, followed from the press to the fresh chat.

The button used to be fire-and-forget, and the browser half guessed when it was done
by waiting a second and a half. A real compaction runs for minutes, so the user got an
enabled button back long before anything happened, pressed it again, and every press
became its own handoff and its own fresh tab — tabs that then arrived minutes later,
several at once. The job is the thing the page waits on instead of guessing: one per
session, from the press until the fresh chat has actually been opened, failed or been
cancelled.

ChatGPT was asked for the brief and has not finished writing it yet.

## `ResumeJobView`

What the page is told about a Compact & Resume in flight.

Derived, never stored. The continuation transaction is the state — it knows whether a
brief exists, whether a replacement chat has claimed it and whether the move landed — and
this reads it, adding only the one thing the transaction cannot know: whether the browser
has actually been given the command yet. A job record of its own was a second copy of that
state, and the two could disagree about whether a session had moved.

## `ResumeJobView > busy`

True while the button must stay disabled.

## `sessionTokens`

The token of the last continuation opened for a session.

The transaction itself is the state; this is only how the bridge finds it again, and it is
how a *finished* one can still be reported once — `continuationForSession` answers about
open transactions only, which is right for everything that acts on one, but a page polling
every two seconds still has to be told "that finished" rather than "there is nothing".

## `resumeJobFor`

The job for a session, if there is one worth telling the page about.

## `contextView`

The context-window settings the composer needs, as one object.

Both numbers the meter can fill against, plus whether anything acts on them. `warn` and
`limit` are the lines the app already draws in its own session view; `threshold` is the
one the user set for automatic compaction, and it only means anything while `auto` is
on. The page decides which to show, but it is not allowed to invent any of them.

## `cancelResume`

Stops waiting on a session's resume and withdraws the replacement chat.

The deliberate escape hatch: a compaction that will never finish, or a resume the user
changed their mind about, must not leave a tab to be opened later "when ChatGPT is next in
front of me" — which is exactly how the user ended up closing five chats. Aborting the
transaction is what makes a brief still being written land nowhere, and the session stays
attached to the chat it is in.

The durable transaction crossed its abort boundary. Removing its transport here would

make the UI say "cancelled" while A→B is still landing (or already landed), and would

destroy the only command id a lost ACK can use to recover its final receipt.

## `cancelResumeNow`

Durable cancellation used by the HTTP/UI path. The continuation abort is persisted first;
only then is its browser transport retired. That ordering makes a crash between the two
safe: restoreCommands refuses a resume whose authoritative continuation is already aborted.

The semantic abort already landed. Keeping the failed removal generation queued for

durable.ts retry is safe, and the in-memory transport must still disappear immediately.

## `queueWorkerBootstrap`

Queues the bootstrap for a worker chat.

Called by the broker through onSpawnRequest. The broker has already allocated the worker's
logical workstream. Reserve that workstream under this exact browser command before the
command becomes deliverable, so the eventual ACK can bind only the current frontend route.

A worker bootstrap is authority for one concrete broker incarnation. There is no safe

meaning for one outside an active run, and manufacturing an unscoped command here is

exactly how stale durable work later becomes somebody else's `worker-1`.

## `queueWorkerBootstrap > rebound`

Another identical bootstrap became visible while the durable reservation write was

landing. Restore the row's rendezvous to that already-authoritative command before

either path is allowed to deliver it.

## `queueWorkerBootstrap > command`

Reservation is durable before the command becomes visible to deliver(). If another

identical bootstrap starts after this point, JavaScript runs queue() synchronously before

that other continuation can interleave, so this id remains the browser/workstream rendezvous.

## `queueWorkerRevival`

Queues the reopening of a sleeping worker's own chat.

Called by the broker through onReviveRequest, and carrying nothing the broker did not
already prove: the slot is reserved (`waking`) and the conversation is the one bound to it.
The prime's words are deliberately not copied in here — they are read out of that worker's
inbox when the page asks for them, so a revival that waits in the queue hands over what is
true at hand-out time rather than a stale snapshot.

Same rule as a bootstrap: authority for one concrete active incarnation, or nothing.

## `workstreamSweep`

Queues one message for a local program.

The agent-free twin of the two above, and the only producer here that no model can reach.
A `conversationId` continues that exact chat; null opens a fresh one. Either way the text
is typed as a genuine user message and the chat is recorded like any other, which is what
makes this usable for driving ordinary chats rather than workers.

## `WORKSTREAM_RATE_LIMIT_BACKOFF_MS`

ChatGPT's request-rate notice clears about 30 s after it is acknowledged (the extension now
acknowledges it on sight). Hold long enough to clear it, jittered per attempt so several
workstreams limited together do not retry as one burst and re-trip it.

## `FRESH_CHAT_BACKOFF_MAX_MS`

A flagged account ("unusual activity", 2026-09-26) stayed throttled for hours; a 5-minute

cap kept a fresh-chat attempt going every few minutes the whole time.

## `freshChatBackoff`

Fleet-wide hold on opening fresh chats after ChatGPT throttles one. Per-workstream holds let
three stalled workstreams retry in turn every ~26 s and keep the account at 429 for 15+
minutes (2026-09-25 19:40-19:55). One shared, escalating hold (45 s, doubling to 5 min,
jittered) stops the burst; the first accepted fresh chat clears it.

## `freshChatThrottled`

Whether a failed fresh-chat receipt is ChatGPT backpressure rather than a page defect.

Under a 429 the new composer accepts the click and silently keeps the text: no notice,

no navigation, send button enabled.

Once ChatGPT has throttled, a fresh chat that accepts the text but never becomes a

conversation is the same backpressure. Without this it retried every two minutes with

no strike (2026-09-26 23:55-00:24, strikes stuck at 5 between).

## `foreignComposerDraft`

A fresh chat refused because the composer already held text the app cannot prove it typed.

## `releaseArchivesWithoutExtension`

Reconcile an archive transaction when there is no extension capable of ACKing it.

The archived frontend is browser hygiene, not the fence: the logical workstream has
already left the admitted phases. If the browser is gone, no /workstreams/archive POST
can arrive, so waiting in `archiving` makes the model-facing `continue` refuse *all*
successors indefinitely. Retire the old route as unarchived (with an explicit diagnostic)
using the same guarded completion transition an extension error would take. Do not
fabricate an archive success, a replacement command, or a new conversation identity.
A call that was admitted before the fence still has to settle first.
Any delayed browser ACK is refused by the existing action-id transition guard.

## `sweepWorkstreams`

One recovery driver, owned by the bridge maintenance timer and its shutdown.

Explicit disconnect forbids browser actions but cannot leave an old archive lock

permanently unreclaimable. The next live extension can open the replacement.

A fresh replacement can attach before the browser ACK binds its concrete conversation.

During that narrow window continueWorkstream() deliberately leaves

active + commandId + actionId=null.  Do not let the generic superseded-action cleanup

kill that still-live command.  Conversely, once its command has terminally failed (or

vanished from both the queue and receipt journal), the rendezvous can never complete:

release the stale marker so normal lease recovery can resume.  A committed receipt can

be replayed here to finish the bind after a crash between receipt persistence and row save.

A daemon restart may have landed the command receipt but not the workstream

row's clearing transition. Replay that *same* committed receipt, never invent

a replacement or drop the already-bound conversation.

The actual browser proved no bootstrap was delivered. A model claim that

arrived before this receipt cannot make the absent conversation real.

Re-enter the *existing* opening retry path, rather than stranding an

unbound `active` row with no command and no browser owner.

A lost command with no receipt is ambiguous; do not open a duplicate

until a steward has established that it really sent nothing.

A browser-open attempt with no redeemed page cannot be evidence that

the original claimed conversation is dead. Older controller builds

stranded the row as blocked+commandId, even when a prior unarchived

claimant remained recoverable. Release that exact failed rendezvous

and allow authenticated same-chat recovery; do NOT invent a new chat.

Recover durable rows written by the old code, which already cleared commandId

into lateCommandId after a browser-proven unsent bootstrap. A receipt is

required; a merely missing command is insufficient to authorize replacement.

Off: the state machine above still runs, but nothing reaches a conversation.

The extension still reports presence, but the *specific* archive action

never ACKed. Bound that state using the deadline persisted at archive

entry; the action-id guard also refuses a late browser ACK.

An active extension owns the browser archive/ACK until the deadline.

An inactive extension takes the fail-forward branch above.

A daemon restart can restore an opening replacement row after the bounded command

journal has already forgotten both its queued command and its receipt. Waiting on

that orphaned id is permanent: no browser ACK can ever arrive. Release only this

replacement command marker and let the existing durable replacement action issue a

fresh command on the next sweep.

A failed *fresh* bootstrap may nevertheless have allocated a

concrete ChatGPT conversation. Retire that exact orphan from the

failed command's receipt before freeing its replacement marker.

A throttled fresh chat is ChatGPT's short new-conversation backpressure (the notice

clears in about 30 s); freshChatBackoff below owns it. Feeding it to the account-wide

usage hold also froze every send to every chat: four false holds on 2026-10-02 while

conversation/init reported no send block.

The extension keeps text it cannot prove the app typed (it may be the user's), so

every fresh chat would fail the same way. Retrying hid this for good (2026-09-27).

A failed send, or one whose command and receipt were both lost (restart), can

never report back; release the row to its next bounded step now.

An expired command whose client is null never reached a

page. Two such expiries prove the browser is unavailable,

NOT that the original conversation is terminal. Replacing

that chat only opens another doomed fresh tab.

A normal completed-turn advance may briefly overlap a still-returning tool call. Give

that ordinary under-five-minute action room to finish. Recovery is different: once the

controller has declared a stall, there is no valid "wait for the tool and wake later"

state, so the recovery message must proceed immediately.

## `sweepWorkstreams > existing`

Recovery stops the turn, not the work: the chat keeps its claim and its terminal

sessions, and reads their output when it resumes.

## `sweepWorkstreams`

Opening a ChatGPT conversation requires the paired extension. Retain the

durable `opening` action until it returns; repeatedly queueing commands while

no browser is present creates only expired receipts and phantom tab attempts.

A model can meanwhile explicitly reclaim the workstream from `opening`.

A published usage-limit deadline holds every send, recovery included (chatgpt-limits.ts).

A chat started on an old tool schema cannot do what the gates ask (connector-schema.ts).

## `sweepWorkstreams > inherited`

A replacement opens with its predecessors' recorded execution, so it resumes the work

instead of rediscovering it (workstream-inheritance.ts).

## `sweepWorkstreams > reloadFirst`

Two different stalls. A live page whose model has gone quiet is thinking or

spiralling: press Stop and continue in place. A page that has stopped reporting is

broken (ChatGPT's "Message delivery timed out" state, a frozen renderer) and cannot

take the message without a reload; on 2026-09-25 stop-only pushes to such pages all

expired and fell through to replacement.

## `queueSend > nonce`

Two sends are two messages. See CommandSpec.

## `queueResume`

Queues the replacement chat for a continuation whose brief has been captured.

Keyed by session, and carrying the transaction's token rather than any text: the token is
the single-use authority for this move, so the command cannot become a second way of
claiming a continuation, and a second command for the same session folds into this one.

## `openInBrowser`

----------------------------------------------------------------- delivery

Opens a URL in the user's browser. Wired to Electron's shell at startup.

Injected rather than imported so this module stays testable without Electron, and so
a build with no window (or a test) simply falls back to the polling path instead of
having a browser-launching side effect nobody asked for.

Resolves to the opened tab's browser target id when the opener can name it.

## `BrowserTabs`

Enumerates and closes the automation browser's tabs by target id. Headless only.

The app owns the exact tab tally: one per managed workstream chat, one per live agent chat
and one per in-flight command. Everything else on ChatGPT is a leak, and a leak is what
starved the rack's renderers until fresh chats timed out. See reapBrowserTabs().

## `commandTabTargets`

The browser target each in-flight command's tab was opened as. Memory only.

## `closeInBrowser`

Closes the browser tab the app opened for one command. Wired beside the opener at startup.

A command that expires never redeemed its marker, so no page and no extension path owns the
tab it was opened in; nothing else will ever close it. Each expired send on the headless rack
used to leave one blank `chatgpt.com/?clf=` tab behind, and at 54 of them (2026-09-17) every
further delivery timed out. The closer is given the exact URL the opener was given, and must
close only tabs still carrying that command's marker.

## `openedUrlFor`

The URL `deliver` opens for a command, so its tab can be found again by the marker.

A revival is the one command that must not open a fresh composer: it names the chat the

worker already has, so the page lands on it and the marker it redeems names it back.

## `commandUrl`

Where the app sends the browser. The marker is an id, not a credential.

## `commandUrl > marker`

Both a query and a fragment: ChatGPT is a single-page app that rewrites its own URL

during boot, and which of the two survives has changed between builds. The content

script accepts either, and redeeming still requires the extension's bearer token —

so a copied link, a history entry or a synced tab is worth nothing on its own.

## `commandUrl > base`

A continuation opens the worker's own conversation rather than a new one. The page

still has to redeem the marker, and the command it gets back names this same

conversation, so the two have to agree before anything is typed.

## `deliver`

Sends the next queued bootstrap to the browser, now. The only way one is ever delivered.

This is the whole answer to "the fresh chat opened five minutes late, or only once I
happened to open ChatGPT again". Delivery used to be pull-only: the app queued a command
and waited for some ChatGPT tab's content script to poll for it, which meant a browser
with no ChatGPT tab open — or no browser at all — was a queue that nothing drained, and
which tab picked the job up was whichever one happened to ask. Opening the target chat
directly makes the app the active party: it launches the browser if it is closed, creates
the tab if there is none, and the marker in the URL tells that one page which command it
is for, so no other tab and no global pending slot is involved.

The poll route is gone with it, and so is the recovery it offered. One press opens one
chat; if that does not work, it fails and says so, rather than leaving a job in a queue
for a tab that may open in an hour.

## `deliverOne`

Nothing can open a browser in this process, and nothing will come and ask. Ending it

here is what keeps the failure honest: the continuation stays in the chat it is in and

the worker slot fails, instead of a job sitting in a queue that has no reader.

The recorder can see a brand-new ChatGPT conversation before that page's content script has

redeemed this command. Arm the session-transfer gate before the browser gets any chance to

create B, otherwise that early observation invents a shadow session for B and the real A→B

commit quite correctly refuses to overwrite it. The later durable redeem refreshes the same

gate; commit/abort/drop clears it through the continuation state machine.

## `deliverOne > why`

One command is one browser-open attempt. A rejected opener can never produce an ACK,

so leaving the row unleased merely blocks everything behind it until some unrelated

future action calls deliver() again. End it honestly and immediately, then advance.

## `waitingForRevivalReadiness`

Arms the one-shot that ends this command if its deadline passes.

The whole clock of the delivery path. Unref'd, so a pending bootstrap can never hold
the app (or a test run) open, and disarmed by `retire()` on every path that finishes a
command — so a command that succeeds costs one cleared timer and nothing else.

## `REVIVAL_READINESS_MS`

How long a revival may wait for its worker's page before the slot goes back to the pool.

## `commandDeadlineDelay > claimedAt`

A revival's first lease belongs to the *browser-open attempt*, not yet to a document. The

exact worker chat may still be rendering the assistant message that contains agents.finish,

so the content script deliberately refuses to redeem until that page is submit-ready. That

wait survives a tab reload or browser restart, up to REVIVAL_READINESS_MS. Once a document actually redeems (`owner !== null`), the ordinary

short acknowledgement deadline applies again: text may be about to cross the irreversible

send boundary and a dead document must not own it indefinitely.

## `commandDeadlineDelay`

Bounded, because the `waking` reservation holds a worker slot for as long as this waits.

Unbounded, a revival whose tab was closed or never came up held its slot indefinitely

(lean-categories worker-10 for 12h on 2026-09-26). Ending it is not a worker failure:

failWorkerRevival puts the worker back to sleep with its inbox intact and tells the prime.

## `rearmRetainedCommandDeadlines`

Re-arms leased commands whose timers were intentionally cleared by stopBridge().

## `expire`

The deadline passed. Decide what actually happened, then end it either way.

Two of the three outcomes are quiet successes that simply have no acknowledgement of
their own: a worker whose chat was bound is done being a command, and a command already
gone has nothing left to end. The third is the failure this design chose over retrying —
the tab never redeemed, or redeemed and never typed, or typed into a chat it never named
— and `drop()` is what makes it safe: the continuation is aborted and its session stays
where it is, or the worker slot is failed so the prime stops waiting on a chat that does
not exist. Nothing is left pending for a later sweep to find.

Deadline is a waiting-state policy, not permission to cancel a non-abortable WAL

commit. Recheck shortly; restore/commit will either publish committed or roll back to

a claimable state that a later expiry can honestly abort.

## `expire > timeoutError`

A fresh managed chat is created by its first accepted message, so a command tab that now

shows /c/<id> has already sent. A lost or late ACK must not become a second replacement

chat: bind the chat the tab shows, exactly as the ACK would have.

## `tabConversation`

The conversation a ChatGPT tab URL shows, or null for any other page.

## `bindSentFreshCommand`

Bind a delivered fresh chat, or return the browser evidence for its failed delivery.

## `TAB_REAP_GRACE_MS`

Holds the automation browser to the exact tab tally the app can compute.

Expected: one tab per chat of a managed workstream row, one per live agent chat, and the
tab each in-flight command opened. Any other ChatGPT tab — a duplicate, a retired or
unmanaged chat, an abandoned blank — is a leak, closed and logged loudly because each one
means some path failed to clean up after itself. Closing a tab never touches the chat.
Tabs younger than the grace are left alone so a just-opened tab can register first.

## `noteConversationPage`

The pages the app opened for a conversation: the bridge-start keep-awake (through the
sleep/wake driver) and the reaper's revival. ChatGPT can send such a page elsewhere: on
2026-12-10 the conversations of the `run-*` workstreams went to https://chatgpt.com/, and the
bridge reopened them at each start and every TAB_REOPEN_WINDOW_MS, which kept up to 86
unheld home pages open. When the reaper sees one of these pages show no conversation, it
closes it at once and puts the conversation in `conversationsShownElsewhere`; neither the
bridge start nor the revival opens that conversation again in this process.

## `reapBrowserTabs`

A verification page can load without the content script ever redeeming the

command. Its title is browser evidence available independently of that script.

## `reapBrowserTabs > blanks`

CDP reports no URL for a page that is loading or whose renderer is stuck. Such a tab is

undetermined: it may be a managed chat mid-reload, so it neither counts as missing nor as a

leak until it has stayed blank past TAB_BLANK_DEAD_MS, when it is dead either way.

## `reapBrowserTabs`

A worker's row keeps the phase it was opened in after the worker sleeps, so for worker rows

liveAgentConversations() alone says whether the chat is live. Counting the rows kept every

slept worker's tab mounted: on 2026-10-03 thirteen tabs (ten of them workers, six asleep

under replaced primes) grew renderers to 2.9 GB, and no chat could open until the browser

was restarted at 02:16; 30 minutes later a renderer was back at 1.2 GB.

## `reapBrowserTabs > scheduledTargets`

Tabs that scheduled work holds now: a run's tab until its message is accepted, and the

reader's page. They are in the count, and they are no one's duplicate.

## `reapBrowserTabs > commandConversations`

The chats an in-flight command was opened into, by browser route.

## `reapBrowserTabs > ordered`

Command tabs first, so a chat being revived keeps the tab the command is working in. Plain

tabs newest first: once a command ends, the tab it opened loaded the chat last and is the one

showing its current turn, so an older duplicate is the stale view.

## `reapBrowserTabs > coveredOnlyByCommand`

A command tab opened into an existing chat has not taken that chat over. Its page defers

custody to the tab already holding the chat (`defer_revival`, preferredElsewhere), and

that tab is the one that stops the turn and types. Closing it as a duplicate leaves the

command with no deliverer until it expires: on 2026-09-25 sage-categories lost its

observer mid-turn (closed 01:40:08, expired 01:40:38), and on 2026-10-10 every interrupt

to lean-cas-dsl expired the same way, the custody tab closed the moment its Stop ended the

turn (closed 16:24:49, expired 16:26:17; closed 16:35:19, expired 16:36:19). Keep one

plain tab beside the command tab for as long as the command is in flight.

## `reapBrowserTabs > openTurn`

A tab whose chat has an open turn is live work, not a leak, whatever the row table says

yet. sage-categories' replacement started its turn in WEB:ae891aaf at 09:18:02 on

2026-09-25 before its row bound that route; this reaper closed it at 09:23:08 as

unmanaged, and the workstream sat dead until the lease opened another chat at 09:36.

## `reapBrowserTabs`

The other half of the tally: a managed workstream chat with no tab cannot report its turn

boundaries, so completed turns never advance and stalls surface only through the lease.

Open it once per window; a revive's own command tab supersedes this one if both exist.

Same definition as the closing half above: a worker row's phase does not follow its

worker, so only a managed (live) chat is reopened. Using the row phase here reopened

every slept worker's tab that the closing half had just reaped (2026-10-03 03:02-03:09,

a reopen/close loop of eight worker chats).

## `reapBrowserTabs > survivors`

Chrome exits when its last page closes, and the service then restarts it onto a fresh

chatgpt.com page that the next pass reaps again. On 2026-10-09 08:30-08:38, with no chat

bound, that looped the browser six times in eight minutes. Leave one page standing.

## `retire`

Finishes a command that has nothing left to do, timer and all.

The command may have held the one delivery lease; whatever queued behind it is next.

## `bootstrapText`

The text the extension types, built fresh for each attempt.

A resume is handed the brief itself, as an ordinary first message. There is no tool call
to make, no handoff id to quote and no handshake to get wrong: the model in the new chat
reads what the model in the old chat wrote, which is the only thing the brief was ever
for. Everything the *app* needs to carry across — the session, its history, its workspace,
its swarm — travels through the rebind instead, and none of it depends on the model doing
anything at all.

Verbatim, and deliberately with nothing added. The other three kinds are the app talking

to a model on somebody's behalf; this one is a local program's own words, and a paragraph

of scaffolding appended to them would be the app putting words in its mouth.

Written by the broker, out of that worker's own inbox, at the moment the page asks.

Empty means the broker no longer considers this worker to be waking, and an empty

message is never typed: the redeem route turns that into a stale marker instead.

The brief, then the shortest protocol that still routes: who you are, where reports go,

and that other workers are not reachable. Nothing about identity beyond the name,

because there is nothing for the model to do about it — this chat was opened for a

worker slot and is bound to it by the extension's report before this text is read.

It is short on purpose, and the purpose is not tokens. This paragraph is the first user

message in a brand-new ChatGPT conversation, and a long block of scaffolding about

agents and swarms in that position is exactly the shape ChatGPT's own abuse heuristics

score. A model does not need five sentences to learn a two-verb protocol.

The last word is `ultrathink`, and it is one word for the same reason. A worker is the

one agent here that gets a task with no conversation in front of it and no chance to

ask a clarifying question, so the one thing worth spending a token on is asking it to

think before it starts.

## `revivalFor`

The broker's current plan for waking one worker of one run, or null once it is not waking.

## `describe`

The wire form of a command, and — for a resume — the moment its brief is claimed.

Claiming here rather than at queue time is what makes the transaction's one-claim rule
mean something: the claimant is the page that redeemed the marker, so that page's own
retries are the same claim while a second page is refused — by the redeem route before it
gets here, and by the transaction itself if it somehow does. A continuation that can no
longer be claimed yields no text, and the command carries nothing to type.

## `describe > body`

A resume's claim is persisted by /commands/redeem before this renderer is called. A

command shown to app/UI code without a browser document still carries no brief at all.

## `describe > squeezedOwn`

Earlier app-typed texts for this exact chat, or for ChatGPT's shared New Chat composer

before a conversation id exists. Fresh tabs are not independent editors: ChatGPT mirrors

one unsent New Chat draft across them, so a failed bootstrap in tab A can otherwise block

every later fresh command in tabs B, C, ... as apparent "user writing". The command's own

text is excluded — the page compares that case directly and treats it as "already typed".

## `describe > conversationId`

The fence the page enforces before it types. A revival always names its chat and a

send may; the two bootstraps open a chat that does not exist yet, so there is nothing

for them to compare against.

## `drop`

A resume whose replacement chat never opened has to end its transaction too, or the

session sits "opening" forever with nothing coming. Aborting leaves the session

attached to the chat it is already in, which is the safe side of this failure.

## `drop > target`

The tab this command opened is known exactly by target id; ChatGPT's route rewrite erases

the URL marker the fallback below matches on. A tab that became a real chat is left for

reapBrowserTabs(), which keeps it only if that chat is one the app manages.

## `drop`

The opener identifies the failed tab, even when Chrome lists it first.

Release only that target while the original same-chat tab is still there.

An already-bound workstream or live worker owns this actual ChatGPT tab.

A stale command is not authority to close a living conversation: its command

id and transcript are separate identities. Duplicate-tab cleanup, if needed,

belongs to reapBrowserTabs() and its conversation-aware custody policy.

A failed send's tab is always closed. It did nothing, and keeping it as "the chat's last

tab" left a document holding the dead command's marker and a delivery attempt stuck in

revival custody. The extension then preferred that tab for every later revival of the

chat, and each new reopen waited behind it until its own deadline: research replaced

its chat at every turn end, retiring 220+ conversations (2026-09-27). A managed chat

that needs a tab gets a clean one from reapBrowserTabs().

Only a tab no page ever redeemed from: a redeemed marker stays in the URL of the chat the

page is now working in, and closing that would kill a live turn to tidy a receipt.

Giving up on a worker's chat has to end the worker, not just the command. Deleting

the command alone left the slot `invited` for good: it counted towards the worker

limit, it held the one in-flight agent-bearing bootstrap so the next worker never

opened, it kept the run looking alive to takeover, and the prime went on waiting for

a report from a chat that does not exist.

A revival that never happened is not a worker that failed. Nothing was typed into its

chat, so it goes back to sleeping with its inbox intact and its slot released, and the

prime is told the message it sent is still waiting to be delivered.

A dropped local send must leave a receipt, or its caller polls /send/outcome into

`unknown_command` and learns nothing. Fold in the one cause the caller cannot see from

outside: the in-flight tool-call charge rule, which is the ordinary reason a page

refused to type for the whole deadline.

## `drop > dropReceipt`

Redemption persists the document owner before exposing the prompt.

Dropping an unowned scheduled send fences even an in-flight lease write:

/commands/redeem rechecks membership before returning the payload.

## `drop`

A dropped command frees the delivery lease, and nothing else is guaranteed to come back

for what queued behind it: sage-categories' fresh chat sat unclaimed after lean's

recovery send was dropped at its deadline (2026-09-26 09:44).

A timeout is another last-slot transition with no future MCP epilogue guaranteed. Once the

command is no longer deliverable, let the broker release/park the active incarnation if

every worker is now stopped. Any sibling bootstrap/revival still in flight occupies a slot

and makes this a no-op.

Deliberately no deliver() here: a drop is always either inside a deliver() already or

immediately followed by one (queue() overflow, whose two callers both deliver on the

next line), and the next command — usually the worker that was queued behind this one

— is picked up by the nextDeliverable() that follows the tidy pass. Calling deliver()

from here would reenter it mid-pass instead.

## `tidyCommands`

Retires and expires commands. Run before anything is handed out or delivered.

## `tidyCommands > slotKey`

Worker ids repeat across primes' histories; a run id and worker id together name one slot.

## `tidyCommands`

Run turnover is an identity boundary. A command from the retired incarnation is not

evidence that the same friendly worker id in the current run is already opening.

The slot stopped waking while this waited: the worker called in by itself, the prime's

send rolled back, or the run cleared it. Retiring rather than dropping is deliberate —

whatever ended the reservation has already put the worker somewhere it belongs, and

failWorkerRevival() on top of that would report a failure that did not happen.

The slot was bound (or the run ended) since this was queued, so there is nothing

left for a chat to be opened for.

## `isLeased`

Whether a page is already working on this command, with time still on its deadline.

## `nextDeliverable`

The one command that may go to the browser right now, or null.

One at a time, whatever kind it is. The browser half can only be opening one tab anyway,
and a worker chat is identified by the extension reporting which tab it opened for which
slot — so two bootstraps in flight is precisely the state where that report can be made
about the wrong tab.

A revival whose exact target page is still finishing its prior turn already had its browser

open attempt. It must stay durable without monopolising the global browser-delivery slot:

unrelated workers/resumes can still open their own marker-addressed pages while this one

waits. A document-owned lease remains exclusive and still blocks the next irreversible send.

## `AckStatus`

What a page reports about the one command it was opened for.

Two outcomes, both final. There was a third — `working`, sent from a periodic tick while
the page was still typing — and it existed to push the deadline out; it is gone with the
ticker that sent it. A bootstrap now either lands inside its one deadline or fails, and
failing is an ending rather than a pause: this app opens exactly one chat per press, and
a chat that could not be started is reported rather than quietly retried into existence
minutes later.

## `commandOrigin`

What a queued command says the chat it opened is for. Null once the command is gone.

A revival opens no chat, so it names none. The conversation it lands in was recorded as a

worker chat when it was first opened, and rewriting that origin now would only overwrite

the task this worker was actually created for with whatever it is being asked next.

Same reasoning for a send: the chat it opens is nobody's worker and nobody's replacement,

so it is recorded as what it is rather than being labelled after the command that opened it.

## `cancelWorkerCommands`

Withdraws queued worker chats, immediately.

Cancellation has to reach the browser in the same beat as the app: the queue is
emptied here, and the next /commands poll tells the extension which ids are still
alive so a tab it is already holding a bootstrap for is dropped rather than opened.

With `agent`, only that worker's bootstrap is withdrawn. Clearing one slot must not
take the queued tabs of its siblings with it — the whole-run form is what `onSwarmEnd`
uses, and pointing it at a single agent is what makes a per-worker clear safe.

No deliver() here on purpose. drop() reaches this path from inside a delivery and

documents that its callers are already in one; the next poll picks up whatever was

queued behind the cancelled command.

## `pendingCommands`

What the UI shows about work waiting on the browser.

## `CommandRestorePlan > commands`

Complete post-recovery command set. Nothing here is published until reconciliation ends.

## `CommandRestorePlan > receipts`

Complete post-recovery receipt set, already TTL-pruned and de-duplicated.

## `CommandRestorePlan > expiredRevivals`

Expired durable wake halves whose separately durable broker reservation must be settled first.

## `CommandRestorePlan > resumeTokens`

Resume tokens discovered in the durable command file, published only with the plan.

## `CommandRestorePlan > restored`

Number of durable commands newly reconstructed rather than retained from this process.

## `restoredReceipt`

One durable receipt that is still useful, rebuilt field-by-field.

## `restoredCommandSpec`

Rebuilds one command spec against current durable authority.

Worker/revival rows are scoped to the exact restored run. Resume rows are scoped by the
continuation WAL. Returning null is therefore a retirement decision, not a parse fallback.

## `restoredCommandSpec > workerState`

A retained transport may deliberately outlive its live queue entry while broker failure

is being fsynced. If restart sees the *newer* broker side first, a terminal/sleeping row is

proof this old bootstrap must not be resurrected merely because its run id still matches a

sibling's active incarnation. `active` remains valid for the lost-ACK case: the binding may

already be durable while the leased browser command is still waiting for its retry.

## `restoredCommandSpec`

An empty message is never typed, here as everywhere else in this file.

## `restoredCommandSpec > target`

A target that no longer validates makes this command a different command — one that

opens a fresh chat instead of continuing the one the caller named. Drop it rather than

let a corrupt row become an unexpected new chat after a restart.

## `restoredCommandSpec > stopFirst`

Absent in a snapshot written before these existed, which reads as the default and

is the only safe reading: a restored command must never acquire a page action its

caller did not ask for. `stopFirst` is carried across the restart because the

caller's instruction has not been carried out yet; `reloadFirst` is too, and its

one-shot ledger is in-memory, so a restart genuinely re-offers the one reload.

## `restoredCommandSnapshot`

Snapshot an explicit command set. Restore must never serialize the live globals mid-plan.

## `planCommandRestore`

Pure-with-respect-to-bridge-state reconstruction of the durable file.

A settings stop/start deliberately retains in-memory commands; those are newer authority and
win every duplicate. Disk contributes only missing commands/receipts. Most importantly this
function never pushes into `commands`, arms a timer or publishes a receipt while later recovery
awaits can still fail.

In-memory state survived a settings stop/start and is newer authority than the disk

snapshot it produced. A stale old durable row for the same worker must never cancel or

replace that newer live transport merely because both have the same friendly key.

Corrupt/legacy files can contain two incarnations of one transport key. Pick authority

first, then apply TTL semantics to that one record only. Newer createdAt wins; a later

record wins a tie so reconstruction is deterministic for whole-file duplicates.

## `planCommandRestore > expiredRetainedRevivalIds`

Retained commands normally win over disk, but TTL still applies to transports that have not

crossed the revival readiness boundary. An owner-null leased revival is different: its exact

chat was opened and is intentionally waiting on page submit-readiness, so the broker's durable

`waking` reservation/run identity, not wall time, owns cancellation. A newer retained revival

is not touched by an older expired disk row because disk candidates for its key were discarded

above before expiry was considered.

## `restoreCommands`

Reloads commands left over from a previous run.

Ordinary commands older than the TTL are discarded rather than acted on: reopening the app
the next morning must not spray yesterday's chats across the browser. The exception is a
persisted owner-null revival lease: that exact worker chat has already been opened and the
broker still owns a durable `waking` reservation for it, so browser/page busyness may wait as
long as necessary without manufacturing a failed wake. Run turnover or loss of that broker
reservation retires it instead. Version 2 persists the queued/leased phase and document owner;
version 1 is migrated conservatively, including resume commands whose continuation WAL survived.

The wedge a silent no-op manufactured survives the process that typed it, so the ledger

of app-typed drafts is restored alongside the commands whose texts fed it.

Run id was already validated above. Check the exact conversation too so a stale command

for an earlier binding cannot knock down a newer wake for the same friendly worker id.

`brokerRelevant` deliberately survives a prior failed recovery attempt: that attempt may

already have moved the live worker back to sleeping while the durable swarm is still

waking. A later startup must fsync the *current* broker state before it may prune the old

command, even though pendingWorkerRevivals() no longer lists it.

## `restoreCommands > persisted`

Crash order is load-bearing: durable `sleeping` first, command pruning second. If the

command vanished first and the process died here, the next startup would restore

`waking` with no matching old command and recreate the fresh-TTL bug.

## `restoreCommands > rewriteDurable`

One explicit durable rewrite from the local plan. No live bridge state participates in this

snapshot, so an overlapping callback/request cannot smuggle a half-restored generation onto

disk. If storage fails after broker reconciliation, the safe old disk row remains and

durable.ts retains this exact newer generation for retry; publishing the already-reconciled

plan in memory is safe because admission is still fenced by bridgeRecovering.

## `restoreCommands`

This is the only publication point of restore. Everything above operated on local arrays;

everything below may again use ordinary live command helpers and timers.

Recovery may have just turned the last expired `waking` worker back into a stopped worker.

Do not resurrect the old global active claim merely because no request exists yet to run

the usual dispatcher/stale-sweep release hook.
