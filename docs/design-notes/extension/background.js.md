# Design notes: `extension/background.js`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `removeTabKeepingBrowser`

Chrome exits when its last tab closes, and the browser service then restarts it, dropping

every chat's observer (2026-10-10 00:28: a clean browser exit with no daemon-side close). Every

close in this worker goes through here, which opens a blank tab first when the target is the

last one.

## `PORTS`

Service worker: the only part of the extension that talks to the app.

The pairing token lives here and in chrome.storage.local, never in a content
script and never in the page. A content script that were somehow compromised can
ask this worker to post observations about the page it is already reading; it
cannot read the token, cannot reach the app on its own (the app refuses a
https://chatgpt.com origin), and there is no message that makes the app touch a
file, run a command or change a permission.

Discovery is a scan of five fixed loopback ports for a /hello that identifies the
app. Nothing is broadcast and nothing listens.

This worker also owns the observation journal. A content script lives only as long as
its page: a reload, a navigation or a crash takes its memory with it, and ChatGPT
virtualises old turns, so what is gone is often gone for good. So a content script
hands an observation over immediately and the durable copy lives here, in
chrome.storage.session — which survives this worker being shut down (Chrome does that
after seconds of idling) and dies with the browser, which is the right lifetime for a
record the app has not accepted yet.

## `BRIDGE_PROTOCOL`

Bumped only when the request/response shape changes; the app compares it.

## `MAX_JOURNAL`

Journal caps. The byte figure is what actually matters — chrome.storage.session has a
ten-megabyte budget for the whole extension — and the count keeps a pathological run
of tiny events from making every write expensive.

## `workstreamUnresponsiveProbeTabs`

Browser renders that ignored an archive/recovery probe, not failed conversations.

## `loading`

The one `load()` in flight, shared by everything that has to wait for it.

`loaded` alone is not a guard, because it is only set after two awaited storage reads.
Chrome stops this worker after seconds of idling, so the cold path is the normal path:
two tabs report at the same moment, both see `loaded === false`, and both walk the whole
of load(). The first finishes, its handler enqueues an observation and persists it — and
then the second finishes and assigns the journal it read *before* that write straight
over the global. The entry the first handler already answered `ok` for is gone, and
nothing anywhere reports a loss, because as far as both halves are concerned each did
its job. Serialising initialisation is the whole fix: after this, the second caller
awaits the same promise and never re-reads.

## `disconnected`

Set when the user disconnected on purpose, and cleared only when they connect again.

Without it, "Disconnect" cleared the token and the very next `/hello` handed this
browser a new one — a button whose effect lasted until the next poll, roughly two
seconds. Auto-provisioning is right for a browser that has never connected and wrong
for one that was told to stop, and only this flag can tell those two apart.

## `connectionEpoch`

Monotonic user connection intent for this worker lifetime.

`/pair` is an async mint. A user can press Disconnect after that request has left but
before its response arrives; without an intent fence the old response writes its token and
clears `disconnected`, undoing the newer click. Worker restart needs no persisted generation
because an in-flight fetch cannot survive it; the persisted `disconnected` flag is the
cross-worker authority.

## `pairing`

The `/pair` in flight, shared by everything that wants a token.

Several tabs coming back at once all find no token and all call `/pair`. Each call
mints a fresh credential and invalidates the one before it, so the tabs rotate each
other's tokens: every request 401s, drops its token, and provisions again. One promise
means one credential no matter how many callers arrive together.

## `pairingError`

Most recent pairing failure, for the popup. Process-local and never a credential.

## `portCheckedAt`

When the app was last confirmed to be on `port`, and how long that is believed for.

`discover()` used to run a `/hello` before every authenticated request, which doubled
the bridge traffic of an already-chatty poll and, with several tabs open, could spend
the 900/min budget on nothing but asking whether the app was still there. A failed
request re-checks immediately, so nothing is lost by believing a recent answer.

## `journal`

Observations accepted from content scripts but not yet accepted by the app.

Each entry carries the conversation it was observed in, captured at that moment.
Flushing groups by that field rather than labelling a whole batch with whatever
conversation happens to be current — a tab that moves from chat A to chat B while the
app is unreachable would otherwise file A's messages into B's history.

## `drainWork`

The one journal flush currently talking to the app, if any.

## `delivery`

What the last /events delivery did, kept only so the popup can show it.

Nothing in the transport reads this. It exists because "is my chat actually reaching
the app?" was previously answerable only by reading the app's log, and a popup that
cannot answer it is a popup that gets replaced by guesswork.

## `closeOutbox`

Idempotent conversation-close deliveries awaiting an app ACK.

## `commandAckOutbox`

Command acknowledgements accepted from a content script but not yet accepted by the app.

A fresh ChatGPT page is allowed to disappear immediately after it tells this worker that
its bootstrap was sent. Keeping that result only in the page, or only in the request that
happens to be in flight, creates a classic lost-final-ACK window: the app may commit the
command and the HTTP response may still be lost, after which the page is gone and nobody
retries. This outbox is worker-owned and storage.session-backed for exactly the same reason
as the observation journal. The wire payload is intentionally the existing /commands/ack
body unchanged; durability is a transport concern, not a protocol fork.

## `tabConversations`

Which ChatGPT conversation each browser tab currently represents.

Conversation lifetime is a browser-level fact, not a document-level one. A content
script dies on reload and `pagehide` fires even though the tab and conversation are
still alive; with two tabs on one chat, either document can disappear while the other
remains. Keeping this in the service worker lets a tab reload without closing the
app-side session and lets `/closed` mean the last live tab really left.

Persisted in storage.session because Chrome routinely stops this worker while tabs stay
open. `chrome.tabs.onRemoved` wakes it again and can then retire the right conversation.

## `tabDocuments`

Browser-supplied document owner for each tab, plus bounded retired owners.

## `tabEpochs`

Highest same-document SPA navigation generation accepted for each tab.

## `terminalDocuments`

Durable terminal lease; cleared only when a different browser document speaks.

## `settled`

Command ids this browser has already delivered.

All that is left of the delivery bookkeeping. There used to be an `opened` list beside it,
for a periodic alarm that opened tabs for commands nobody had delivered; the app opens the
chat itself, exactly once, and a command that does not get taken up fails rather than being
arranged for again. This one stays because a marked page that reloads must not type the
same bootstrap into a second conversation.

## `deferredRevivals`

Existing-chat revivals that a content document saw while the target chat was not yet safe for
another user message. Marker + conversation only: the prime's actual text stays exclusively in
the app-side durable command/broker state until a submit-ready page redeems it.

Unlike the observation journal this lives in storage.local. A browser restart clears
storage.session, and "browser closed while the worker's final answer is still settling" is a
normal wait, not permission to lose the wake request. Stale markers are harmless because the
bridge redeem is still the authority fence and rejects commands that no longer exist.

## `deferredRevivalOffers`

One in-flight same-tab offer per deferred command in this MV3 worker lifetime.

## `revivalPreferences`

While the app-opened marked fallback exists, prefer the worker tab that already owned the
conversation. Browser-session only because numeric tab ids do not survive a browser restart.

## `load`

Only ever cleared after loadOnce() has run to completion or thrown. A throw leaves

`loaded` false, so the next caller genuinely retries rather than proceeding on

half-initialised globals.

## `loadOnce`

Deliberately in `local` rather than `session`: a choice to disconnect that a browser

restart undoes is not a choice, it is a delay.

Browser-close durability: a send already accepted by ChatGPT is irreversible. Its final ACK

therefore has to survive storage.session being cleared on browser restart. Prefer the local

copy, while still accepting the old session copy as an upgrade migration path.

Custody of a tab the app opened for a command has to outlive this worker. The service

worker is torn down every few idle seconds, and holding this in memory alone meant the

sweep woke with an empty map: a command that never acknowledged left its tab open for the

life of the browser, and those tabs accumulated one per unacknowledged command.

Tab lifecycle events can wake this worker and deliver the app-opened marker while the

storage read above is still in flight. Those events cannot mutate commandTabs directly —

the restored snapshot would overwrite them — but register_document is waiting on this same

load barrier and needs the marker *before* its continuation runs. Merge the synchronous

pre-load inbox here, inside the barrier, instead of scheduling another .then() behind every

other waiter. This makes "load complete" mean the exact tab custody observed during load is

already visible to registerDocument().

## `persistLive > write`

Only small command-control metadata crosses browser restarts. No transcript and no

revival text is duplicated into extension storage.

## `durabilityGap`

Writes the journal where it will survive this worker being shut down.

Chrome stops the service worker after seconds of idling, so an in-memory journal is
not a journal at all. If the write is refused the size estimate was optimistic, so
compact harder and try once more; only if *that* fails is durability genuinely lost,
and then the journal says so in place rather than pretending it is safe.

## `persistJournal > write`

storage.session.set is asynchronous and whole-snapshot writes may complete out of order.

Serialize them so an older snapshot can never land after a newer one while both callers

were already told their observations were durable.

## `ESSENTIAL`

--------------------------------------------------------------------- journal

Events that are dropped only when there is genuinely nothing else to give up.

Progress lines are not among them: they are dense, repetitive, and their outline can
be inferred from what surrounds them. A user message cannot be inferred from anything.

## `sizeCache`

Cached per-entry serialised size, kept out-of-band so measuring an entry does not
mutate the thing we later write to chrome.storage.session.

The old cache lived as `entry.b`. That made every measured entry several bytes larger
after it had been measured, so the journal could report itself under the 4 MiB cap
while the actual JSON written to Chrome was already over it.

## `sizeOf`

Chrome limits storage by bytes. JS string length counts UTF-16 code units, so German

text, CJK and especially emoji could make the journal several times larger than this

guard believed and turn an acknowledged observation back into volatile RAM.

A malformed observation will be rejected by the app later; keep its pressure

estimate conservative here so it cannot bypass the browser journal cap.

## `totalBytes`

Exact JSON-array size for the journal itself, including commas and brackets.

## `routeOf`

Copies the identity that decides where one queued observation may be delivered.

A fresh chat has no conversation id yet, so `provisional` is just as important as the
eventual id. Worker provenance also has to stay on the exact row that carried it: combining
an agent label from one row with another row's command id would manufacture authority.

## `makeRoom`

Brings the journal back inside both budgets — count *and* bytes.

Both matter and for different reasons: the count keeps a run of tiny events from
making every write expensive, and the byte figure is the one Chrome enforces. Being
under one while over the other is what quietly turned this journal back into plain
RAM, because chrome.storage.session then refused the write.

Progress lines go first, oldest first. Essentials are given up only when dropping
every last progress line still leaves the journal over budget — and when that
happens it is stated in the record, in place, rather than closed over. A history with
an acknowledged hole is usable; one with an invisible hole is not.

`tighten` compacts to roughly three quarters of the budget instead of exactly to it,
used when Chrome has already refused a write and the estimate is evidently optimistic.

## `makeRoom > bytes`

Measure once. sizeOf() is cached, but summing all 4,000 retained entries on every

discarded row still made quota compaction quadratic under a long outage.

## `makeRoom > setGapText`

Updates a gap and keeps the running exact serialised size in sync.

## `makeRoom > progressGaps`

Pass one: progress and other non-essential lines, oldest first. The gap marker is

inserted on the first removal and counts against the limits while we keep trimming,

so pressure can never make the algorithm delete its own evidence of what was lost.

## `makeRoom > lossGaps`

Pass two: essentials themselves have to go. This is real loss, so keep one durable

marker naming exactly what kinds disappeared. As above, the marker is present while

trimming, which guarantees the final journal is genuinely inside both caps.

## `enqueue > provisional`

Observations made before ChatGPT has assigned a conversation id are held under

the tab that saw them; bindProvisional() renames them once the id exists.

## `PROVISIONAL_TTL_MS`

Gives a real conversation id to everything a tab observed before one existed.

A brand new chat has no id until ChatGPT accepts the first message, and that is
exactly when the first user message is observed. Those entries are journalled here
immediately under the tab's key, so a reload in that window does not take them with
it, and this renames them the moment the id turns up.

Only entries observed in the last ten minutes are bound. A tab that sat on an empty
composer this morning and is used for a different chat this afternoon must not have
the morning's observations filed into the afternoon's conversation.

## `bindCommandAckProvisional`

Promotes a fresh command's durable ACK gate once ChatGPT finally assigns /c/<id>.

A command may report `sent` before the fresh route exists. Its observations are still
journalled under this document's provisional key, so if the ACK itself is waiting on a
transient bridge failure we must carry that same identity forward when `bind` happens.
Otherwise the newly named observations could overtake the still-pending command result.

## `noteDelivery`

Delivers what the app has not accepted yet, one conversation at a time.

Nothing leaves the journal until the app answers 200 for that batch. A 413 is the one
case where retrying unchanged is pointless, so the batch is halved instead.

Records one /events attempt for the popup's diagnostics. Never affects delivery.

## `nextJournalBatch`

Finds the next deliverable conversation and its first batch in one journal pass.

Recovery provenance must come from the same journal entry. Older entries can have an

agent label but no command id; keep delivering them, but never upgrade that label into

worker-binding authority by combining it with another row's command id.

## `drainOnce > batch`

A command page deliberately holds its page-local observations until its final ACK is

handed to this worker. Preserve the same ordering after that hand-off: if transport

leaves the ACK in the durable outbox, do not let observations from that command's

concrete conversation overtake it. Other conversations remain independent.

## `drainOnce > half`

Too big for the app to accept. Send half; the remainder stays queued.

## `drainOnce`

A permanently malformed/authenticated item must not hold every later

conversation hostage. Replace it with an explicit gap and continue; transport,

auth, throttling and server failures remain retryable.

## `drain`

Starts a journal drain if one is not already running.

Normal observation delivery deliberately keeps the old contention semantics: once an entry
is durable in storage.session, a second tab should not have to wait for another chat's slow
/events request merely because that request is already in flight. Goal joins explicitly in
deliverConversationJournal(), because its correctness depends on the delivery boundary.

## `deliverConversationJournal`

Proves this conversation has no accepted-but-undelivered transcript before Goal reads it.

One pass can carry 2,000 rows (20 × BATCH). Three attempts cover the full 4,000-row

journal even if the first merely joins a flush that was already serving another chat.

Unlike ordinary journal callers, Goal must join a flush already in flight. Only after

it ends can a targeted pass prove whether this conversation reached the app.

The first pass may only have joined somebody else's in-flight drain. Once a targeted

pass itself makes no progress, transport/ACK ordering prevents us proving the context.

## `fetchBounded`

-------------------------------------------------------------------- transport

## `scheduleRetry`

A tab held for a command is work, exactly like an unsent outbox entry: it is the only thing

that will ever close that tab. Leaving it out of these two predicates cleared the alarm as soon

as the outboxes drained, so the sweep stopped running and every unacknowledged command left its

tab open for the life of the browser.

A later content-script message or browser lifecycle wake still retries.

## `clearRetryIfIdle`

No alarms API in narrow test harnesses.

## `versionHeaders`

Lets the app say plainly when the two halves are out of step.

Not worth failing a request over.

## `discover`

Finds the app, preferring the port that worked last time.

A recent confirmation is believed rather than re-checked. The alternative was a
`/hello` in front of every authenticated request, which doubled the traffic of a poll
that already runs every two seconds in every open tab. Nothing is lost by it: a request
to a port the app has left fails, and a failure re-checks immediately.

## `forgetPort`

Forgets that the app was ever confirmed, so the next call really looks.

## `latchAppDisconnect`

Mirrors an explicit app-side Disconnect into this browser's own durable latch.

`false` from the app is deliberately not authoritative here: this browser may itself have
been disconnected from the popup, and merely observing an app that is willing to pair is
not user intent to reconnect. Only an explicit successful pair clears the local latch.

## `call`

One authenticated request. Returns { ok, status, data } and never throws.

Somebody disconnected this browser on purpose. Quietly getting a new token here is

how "Disconnect" came to mean "disconnect until the next poll".

## `call > got`

First use. Ask the app for a token instead of asking the user for one — see

provision() for why that is not a downgrade.

## `call`

Our token no longer matches the app's — it was reset, or the app's storage was

rebuilt. Drop ours and provision a new one once, rather than retrying forever

with a credential that will never work again or making the user do it by hand.

The request never reached anything, so the belief that the app is on this port is

exactly what has just been disproved. Next call looks properly.

## `provision`

Gets this browser a bearer token, with nothing for the user to type.

There used to be a six-digit code shown in the app and entered in the extension popup.
It bought nothing: the only callers that can reach the app at all are already on this
machine's loopback interface — the app refuses any web origin outright — so the code
was asking the user to prove something the network had already proved. What it did cost
was the first-run path, which failed until somebody found the popup.

The token itself stays: it is what keeps a second local program from driving the bridge
by accident, and it is why the marker in a chat URL is harmless on its own.

## `provision > intent`

Singleflight. Everything that wants a token waits on the same request: `/pair` mints

a fresh credential and invalidates the one before it, so two concurrent callers do

not get two tokens, they get one working token and one that has already been revoked.

A pairing from an *older* connection intent is deliberately not shared: Disconnect may

have happened while it was in flight, and a later explicit Connect must be able to mint

under the new intent without waiting for/accepting that stale result.

## `pairOnce`

The response belongs to the connection state that launched it. A newer Disconnect is

authoritative and must not be undone just because the network answered out of order.

Connecting is the counterpart of disconnecting, and the only thing that clears it.

## `redeemCommand`

-------------------------------------------------------------------- commands

Fetches the one command a marked page was opened for.

Redeeming by id is what replaced the single global "pending bootstrap" slot. That slot
was consumed by whichever fresh tab asked first, so a tab that came up before the slot
was filled got nothing and never asked again, while a later unrelated tab could take a
bootstrap meant for something else. An id in the URL cannot be taken by the wrong page,
survives the tab being reloaded, and can be asked for as many times as it takes.

The app answers 404 for a command that has been cancelled, superseded, or already
sent, so a stale marker types nothing.

The app is holding every send for a ChatGPT usage limit. Nothing to type now, and nothing

to report: the command stays queued and is redeemed after the hold.

Another page already owns this command. Not an error to report: this page simply is not

the one the app is talking to, and it must type nothing.

## `drainCommandAcks`

Retries command ACKs independently of command redemption or page lifetime.

404/409 are terminal ownership answers from the current bridge contract: the command no
longer exists or another document owns it, so replaying the same result can never apply it.
Transport failures, throttling, auth repair and 426 incompatibility remain queued. A later
compatible app/extension pair can therefore finish an ACK that was already durable here.

The ACK remains valid if its tab closed immediately after submission.

The app is authoritative. Settling before its ACK made a transient rejection

blacklist a valid superseding resume command for the rest of the browser session.

A normalized current payload should not get a permanent 4xx other than the ownership

answers above. Do not spin forever if the bridge explicitly rejects one, but preserve

the statuses that can become valid after auth/version/backoff recovery.

## `ackCommand`

One command has one terminal page result. Replace an earlier replay copy rather than

allowing duplicate storage entries to race each other after a worker restart.

Durability is established before any network attempt. If storage itself fails the message

handler rejects and the page is told truthfully that this worker did not take custody.

## `carriedQueuedAt`

A marker's age is the age of the wake it stands for, not of the last time a tab restated its

preference. Re-queuing the same id carries the original stamp forward; stamping Date.now() again

holds the entry permanently under the TTL in recoverDeferredRevivals(), which then reopens that

conversation's tab on every service-worker start for the life of the profile.

## `rememberDeferredRevival > retiredIds`

There can only be one not-yet-redeemed wake for one existing conversation. Seeing a newer

marker for the same chat is app-side proof that an older extension-only recovery marker is

obsolete. Keeping both is worse than redundant: recoverDeferredRevivals() can put the old

marker into the exact document's pre-redeem wait and make the current wake bounce off `busy`.

## `forgetDeferredRevivalsForConversation`

Closing a conversation's tab retires its wake. Dropping only the preference leaves the marker,

and recoverDeferredRevivals() then reopens that conversation on the next service-worker start,

so a closed tab reappears no matter how often it is closed.

## `tabKey`

A stable key for the tab an observation came from.

The tab id, not the page: it survives a reload, which is exactly the window where an
un-bound observation would otherwise be lost. Falls back to a per-worker constant if
Chrome does not name the sender, which only costs precision when several fresh chats
are opened at once and never misfiles anything that already has a conversation id.

## `terminalPredictionWrong`

Whether a terminal lease was a wrong prediction about a document that is still running.

`markTerminal` is speculative by construction: it fires from `chrome.tabs.onUpdated`
the moment Chrome says a navigation is *starting*, and stamps whichever document the tab
currently holds. The design then assumed a replacement document would always arrive and
clear the stamp. When one does not — an aborted navigation, a redirect that reports a
second `loading` after the replacement has already registered, a soft route change, a
prerender that never commits — the stamp lands on the tab's own live document, and from
then on `authorizeDocument` answers `tab_closed` to every message it sends while
`registerDocument` answers `tab_closed` to its attempt to re-register. Nothing in the
browser could clear it, so the tab kept reading ChatGPT perfectly and delivered none of
it until the user happened to reload. That is the 2026-08-21 blackout: a live tab whose
request-id evidence never reached the app, so `agents action=spawn` was refused with
UNIDENTIFIED_CALLER while the popup showed the request id it had already read.

A message arriving here is itself the disproof. Chrome does not deliver `runtime.sendMessage`
from a document that no longer exists, so an inbound message from the tab's *current*
document means that document is alive; a tab that really went away fails `tabs.get`, and a
document that really was replaced is barred by `retiredDocuments`, which this never touches.
Only the speculative half of the lease is given up.

A document can still send extension IPC during the overlap between navigation starting

and Chrome replacing that document. In that window tabs.get() may already describe the

destination ChatGPT URL, so the message proves only that the old document is *dying*, not

that the loading event was a false terminal prediction. Reopen the lease only after

Chrome itself says the tab is settled and has no destination still pending.

## `authorizeDocument`

Establishes one current browser document per tab from Chrome's MessageSender authority.

A body field would be page-controlled and is not accepted. A different document can take
over a live tab (reload/update) and retires the old id permanently. A terminal lease still
rejects delayed IPC from a dying document and a document that was actually superseded;
what it no longer does is outlive the live document it was wrongly stamped on — see
`terminalPredictionWrong`.

## `registerDocument`

Same rule as authorizeDocument, and it matters more here: this is the one message type

that bypasses authorization, so it is the only way a live document that was wrongly

retired can ever come back. Refusing it on the lease alone is what made the blackout

permanent — content.js re-sends `register_document` on every failure and simply got the

same `tab_closed` forever.

## `registerDocument > visibleCommandId`

If the marker is still present on this document, use it directly. This closes the MV3

startup race where the tab lifecycle event arrived before loadOnce() finished restoring

commandTabs and the page reached register_document before deferred custody was installed.

The lifecycle-owned copy remains necessary for ChatGPT's transient `/c/WEB:...` rewrite,

which can erase both query and fragment before content.js starts.

## `registerDocument > commandId`

The app-opened command marker can disappear before this content document starts.

ChatGPT now rewrites a fresh `/?clf=...` tab through a transient `/c/WEB:...` route,

dropping both query and fragment. onCreated/onUpdated already captured the marker in

commandTabs; return that exact tab-owned command here so the replacement document can

redeem it even when the router erased the URL copy. The bridge lease remains the final

single-owner fence, so a stale commandTabs entry can at worst redeem to 404/409 and type

nothing.

## `markTerminal`

Do not purge provisional fresh-chat observations here. A full ChatGPT reload is a document

boundary too, and onUpdated deliberately calls markTerminal() before it knows whether the

replacement document is the same chat. releaseTab() owns the destructive purge because it

runs only after the tab actually closes or concretely leaves ChatGPT.

## `noteTabConversation`

Records a tab's current conversation without writing storage on every poll.

WEB:<uuid> and local-chatgpt:<uuid> are client-only routes resolved to the server id below.

Browser route promotion is controller metadata. Normal close handling below remains

the fail-closed fallback if the bridge cannot accept it.

A same-tab full navigation is not a close until the replacement document proves it is

a different conversation. This keeps ordinary reloads alive while still retiring A

when the new document eventually binds B.

## `webRouteResolutions`

Finds the server conversation behind a tab still on a client-only /c/WEB:<uuid> route.

A WEB route is a send the server has not accepted yet: no server conversation exists until
ChatGPT creates one and rewrites the URL, and the backend rejects the WEB id (400). The
content script reports that rewrite; this is the backstop for a rewrite it missed (dead
script after an extension reload, lost POST). The user message ids ChatGPT renders are created client-side and kept by the
server, so the recent conversation whose mapping holds one of them is exactly this tab's
chat — unambiguous even when several attempts sent identical text.

## `releaseTab`

Removes one tab's ownership and closes the app-side conversation only if it was last.

`expected` protects an old page's delayed close from deleting a mapping that the same
tab has already replaced with a new conversation.

## `releaseTab > provisional`

A fresh chat can have durable provisional observations before ChatGPT assigns /c/<id>.

Once this browser tab concretely leaves ChatGPT (or closes), those observations cannot be

safely rebound to a later unrelated chat that happens to reuse the same tab id.

## `releaseTab`

Deliver anything still queued before telling the app the final browser view is gone.

## `tabOperationQueues`

Serializes every ownership transition and owned side effect for one browser tab.

## `HANDLERS > status`

Provisioning here as well as in call() is what makes the popup show "Connected"

the first time it is opened, rather than a truthful but useless "not paired".

Not after a deliberate disconnect: opening the popup to check is not a request to

undo the thing the popup was opened to check.

## `HANDLERS > pair`

This message exists only behind the popup's Connect/Retry control. Advance the intent

generation so an older silent provision already on the wire cannot win after this

explicit reconnect, then tell the app this /pair is allowed to clear its durable latch.

## `HANDLERS > unpair`

Invalidate any `/pair` already on the wire before changing the visible/persisted state.

Remembered, not just cleared. Otherwise the next request — two seconds away in any

open tab — provisions a new token and the browser is connected again.

## `HANDLERS > overwriteNow`

Ask every eligible ChatGPT tab to rebuild its Chat On Steroids activity stream now.

## `HANDLERS > discovered`

The registry is authoritative for session lifetime, but it is populated only after a

page has bound/observed something. A valid ChatGPT tab can therefore be absent at the

exact moment the user turns Overwrite on. Discover the same host allowlist used by

extension-reload recovery and union it with the durable registry. Host permissions in

manifest.json already authorize URL-filtered tabs.query on these origins.

## `HANDLERS > overwriteNow`

A tab may be between navigations/reloads and temporarily have no receiver. The

registry is tab-lifetime state, so do not retire it merely because one send raced.

## `HANDLERS > tabStatus`

Everything this worker and the visible page know about the chat in front of the user.

Read-only and popup-only. It exists because the three questions people actually have
— did it pick up this chat, what is the chat called, is anything reaching the app —
were previously unanswerable without opening the app's log next to the browser's.

No live recorder in that document: an unreloaded tab from before this extension

was loaded, or a page still starting up. Reported as such rather than as an error.

## `HANDLERS > events`

Takes observations off a content script's hands.

Answering ok means "journalled here", not "the app has it". That is the point: the
page can be reloaded a moment later, and this worker will keep retrying delivery.
Entries with no conversation id yet are journalled too, under the tab that saw
them, so the very first message of a fresh chat is durable before ChatGPT has
decided what to call the conversation.

## `HANDLERS > bind`

The tab now knows which conversation it is in.

Everything it observed beforehand belongs to that conversation, including anything
journalled during a page load that happened before the id existed — the tab key
survives a reload, which is the whole reason it is the tab and not the page.

## `HANDLERS > correlate`

Registers exact request-id ownership for the currently live ChatGPT turn.

Unlike normal transcript events this is an acknowledged identity operation: the app
creates/reuses the conversation session, stores the request-id join, reads it back, and
tells the page which ids are actually confirmed. content.js retries unconfirmed ids on a
later Fiber scan, so a sleeping worker/app can delay attribution but cannot silently turn a
known request into a permanent Unattributed call.

## `HANDLERS > query`

Goal drafts are conversation-scoped in the app but browser writes are tab-scoped. Tell

the app which tab is polling so two tabs showing the same chat cannot both receive and

submit one ready Goal draft.

## `HANDLERS > repair_fiber`

Reinstall the least-trusted MAIN-world reader when a live content script loses it.

## `HANDLERS > closed`

releaseTab drains the queue and posts /closed itself, and only when this was the

last live tab on the conversation.

## `HANDLERS > body`

The capture. `token` names the transaction the page was given when it marked the

compaction turn, and `summary` is that turn's own answer. Both are forwarded

verbatim and only together: the app refuses a brief whose token does not name an

open continuation for this chat, which is what keeps some other tab's text from

ever becoming this session's handoff.

## `HANDLERS > goal_draft`

The goal loop: this page saw its turn genuinely finish and wants the next user message.

The API key never comes near this worker. The app is handed the conversation id and the
generation id and answers with a draft — which is also why `turnId` is forwarded
verbatim: it is the app's idempotency key, and a retried send must not become a second
message in somebody's chat.

Goal builds its prompt from the app's durable session transcript. The final assistant

row that caused this request can still be only in this worker's storage.session journal

when an earlier /events call was delayed or failed. Spend no OpenRouter request until

that row has crossed the same /events boundary normal transcript delivery uses.

## `HANDLERS > goal_focus`

Raises the exact tab whose owned document has just triggered Goal.

The sender is the locator. Never search by conversation and never open a fallback: focus is
only presentation after the content script has independently decided a completed turn is
Goal-worthy. That keeps background visibility out of completion/draft authority and makes a
duplicate tab impossible on this path.

Focus is a courtesy. The page owns Goal regardless, so browser/UI refusal must not turn

a valid hidden completion into a failed continuation.

## `HANDLERS > goal_ack`

Typed, or given up on. Either way that draft is spent.

## `HANDLERS > goal_objective`

This chat's specific goal, set or cleared from the settings sheet.

The text is the user's own and goes straight through; the app bounds and trims it and
answers with what it actually stored, which is what the sheet then draws.

## `HANDLERS > goal_open`

The opening message for a chat ChatGPT has not named yet.

No conversation id, because there is none to send: this is the request whose answer
becomes the message that causes ChatGPT to issue one. Everything else about it is an
ordinary goal draft, and the key stays in the app exactly as it does for those.

## `HANDLERS > settings_get`

The same two settings, for a chat that has no feed to read them from.

`/activity` carries them otherwise, and it needs a conversation id. A New Chat has none
and is still somewhere a goal can be written, so the sheet above that composer asks for
them directly. Read-only, and conversation-free by construction.

## `HANDLERS > settings_set`

The composer's settings menu, which owns exactly two switches.

## `HANDLERS > conversationId`

A named chat's auto-compaction switch is not anonymous global authority. Pass the

document's proven conversation to the app so worker-role policy is enforced there even

if stale UI state somehow reaches this handler.

## `HANDLERS > redeem`

The marked page asking for the one command it was opened for.

## `HANDLERS > defer_revival`

A revival page has positively identified the exact target chat but it is not submit-ready
yet. Persist only its inert correlation marker so a service-worker/browser restart can put
the same durable app command back in front of that conversation. No command text is copied.

The preferred tab may be between query visibility and document registration. Keep the

fallback fenced until a concrete lifecycle event proves that tab really left.

## `HANDLERS > activate_tab`

Raises the exact tab whose document is about to drive the composer.

Field-proven, paid for in lost ticks: in a background tab ChatGPT's send button reports
enabled and the click silently no-ops, leaving an unsent draft that then blocks every
later push into that chat. So the content script asks for activation before every
composer drive — command delivery and stall recovery alike. The sender is the locator;
never a search by conversation. Failure is advisory: the caller still attempts the send
and rolls its own inserted text back if the page refuses it.

## `HANDLERS > custody`

Capture custody before ack cleanup. ChatGPT commonly rewrites `/?clf=<id>` through

`/c/WEB:...`, erasing the URL marker before the content script reports a failure.

The numeric-tab custody map is the durable proof that this tab was opened by this

command; deleting it first made failed fresh tabs impossible to recognise and leaked

one ordinary ChatGPT tab per failed attempt.

## `HANDLERS > ack`

ackCommand first made this irreversible page result durable in the browser-owned outbox.

From that point recovery must never reopen the pre-send marker, even if the bridge HTTP

response itself was lost; the outbox is now the sole retry path.

The app-opened replacement now has a recorded message in the target chat.

Only now can another unresponsive copy be removed without losing the route.

Failed fresh bootstrap pages have no user conversation to preserve. Leaving them open

leaks one tab per transport failure (especially under an account-wide rate limit), which

then degrades Chrome and makes later delivery failures more likely. Existing-chat

revivals carry their target conversation id and are never closed here.

onRemoved/sweep custody will handle an already-gone tab.

## `markerFromUrl`

The command marker the app puts in a URL it opens, from either the query or the fragment.

## `reuseOpenChatTab`

Keeps a revival in the tab that chat is already open in.

The app opens a URL; the browser makes a tab. That is the right answer for the two
commands that open a chat which does not exist yet, and the wrong one for the command that
names a chat the user may well be looking at right now: waking a worker would leave them
with the same conversation open twice, once per revival, which is exactly the pile of
ChatGPT tabs this whole design exists to avoid.

So the marker is intercepted at the moment the tab is created — before it has navigated,
loaded ChatGPT, or run a content script — and, if that conversation is already open
somewhere, handed to the document that has it. Revival routing deliberately does not activate
or focus that existing tab: hidden/background delivery is part of the transport contract, and
visibility must not be required for the content document to redeem and submit the wake. The
empty tab the browser just made is closed again only after the existing document claims.

A ping proves only that an existing recorder is alive. It does not prove command ownership:
while the service worker awaits that ping the newly opened `/c/<id>?clf=...` page can finish
loading and durably redeem the same command. The existing document must therefore redeem the
bridge lease itself and report `claimed:true` before the fallback is removed. Whichever page
wins that durable lease stays alive; a mere health reply can never kill the winner.

Presence is enough to establish preference, even if that document is still starting and

cannot answer a ping yet. Persisting this browser-session fence before probing prevents the

marked fallback from winning merely because the already-open worker tab needed another render.

If browser metadata itself cannot be persisted, keep the fallback alive. The content-side

defer custody gate will retry before either document is allowed to redeem/send.

## `reuseOpenChatTab > frozen`

The browser routinely holds two or three tabs per conversation and only one carries a live

composer, so first-match selection hits a stale duplicate. Probe every copy. The probe

distinguishes two kinds of unusable tab and they are treated very differently: a *rejected*

ping is a dead/remounting content script — the tab itself may be perfectly healthy and about

to recover, so it is skipped but preserved — while a ping that *times out* is a frozen

renderer, the field-proven wedge, and once a working tab for the conversation exists those

frozen copies are verified-stale duplicates to recycle.

## `reuseOpenChatTab`

Two copies of one chat can survive an extension reload differently. A dead first match

must not hide a healthy second one and force a third duplicate to remain open.

It died after the ping but before it could acquire the lease. Try another already-open

copy; if none can claim, the app-opened fallback remains the ordinary delivery path.

This document now owns the command durably. The marked fallback can no longer redeem it,

so removing that tab cannot destroy the only owner or cause duplicate user-message sends.

The fallback may already have been closed by the user. Ownership is still safely here.

Every already-open copy is a frozen renderer — the wedge where nothing in those tabs will

ever answer again. The preference written above would make the marked fallback defer to a

tab that cannot currently redeem. Allow the marked page to proceed. It can still

be blank or fail to load; its successful delivery ACK owns duplicate cleanup.

A dead-but-remounting recorder never takes this path: that tab may recover, so it keeps

both its preference and its tab.

## `PING_TIMEOUT_MS`

How long a tab gets to answer the liveness ping before it counts as frozen.

## `PING_TIMED_OUT`

Distinguishes "no answer yet" from "no answer ever" — only the race can produce it.

## `boundedManagedBrowserOperation`

Bounds browser scripting and tab operations against a renderer that stops
answering Chrome altogether. An unresponsive *other* tab must not prevent
registration or recovery of managed commands in healthy tabs behind it.
Returning a timeout as success would be worse: callers must not record
successful reinjection or a successful reload that Chrome never ACKed.

## `probeTab`

One tab's content-document health: `'live'`, `'dead'`, or `'frozen'`.

`tabs.sendMessage` to a frozen renderer can *hang* rather than reject — Chromium freezes
long-backgrounded tabs wholesale — so the probe is raced against a bounded timer, and the
timeout is the one signature that separates a frozen renderer (recycle candidate) from a
dead/remounting content script (skip, preserve: reload recovery re-injects those).

## `pingTab`

Whether a tab's content document is alive enough to be handed a command right now.

## `ensureManagedTabScripts`

Makes one exact app-owned ChatGPT tab capable of receiving managed commands.

Extension reloads invalidate the isolated worlds of already-open tabs. Chromium can then
reject programmatic reinjection with a misleading host-permission error even though the
loaded manifest and granted origins both include chatgpt.com. A normal navigation restores
the manifest content scripts. Reload only the exact tab already selected by a durable
managed action; never sweep/reload unrelated ChatGPT tabs.

A fresh command tab can be visible to chrome.tabs immediately while its first navigation

exists only as pendingUrl. There is no document to inject into yet, and reloading at that

point restarts/cancels the very navigation that must create one. onUpdated(status=complete)

already re-offers durable command custody, so leave loading tabs entirely alone here.

A restored pre-extension document can reject scripting despite the origin permission.

Reloading this already-authorised managed target lets manifest injection happen normally.

Tab closed/navigated while being recovered.

## `closeStaleDuplicates`

Closes duplicate tabs of one conversation that failed the liveness probe, once a live tab
for that conversation is known to exist.

Only ever called with tabs that were just probed as unresponsive *and* whose conversation
is open elsewhere — the "verified stale duplicate" from the push-path field facts. Each is
re-checked immediately before removal so a tab the user navigated somewhere else meanwhile
is not touched; anything already gone is simply skipped.

Already closed, or the browser refused; either way the duplicate is not ours to force.

## `conversationForTab`

Best current conversation identity for one ChatGPT tab.

A concrete `/c/<id>` URL wins. During full reload/startup Chrome can temporarily expose only
the ChatGPT root, a pending URL, or no URL at all while our tab registry still durably knows
which conversation this numeric tab represents. That transient shape must count as "the exact
worker tab is present" for revival routing, otherwise recovery creates a duplicate tab ~at
random depending on which lifecycle event won the race.

The registry is deliberately ignored when a concrete *different* conversation is in the URL;
that is a real A->B navigation and stale registry state must not keep A artificially present.

## `revivalReuseAttempted`

Chrome may fire tabs.onCreated before either url or pendingUrl is populated, then publish

the real target on tabs.onUpdated. One marked revival gets exactly one reuse attempt per

tab+command: retrying on every loading/status update could hand the same command to the

existing document twice, while keying this only by tab id makes a long-lived worker tab's

*previous* revival look like fallback authority for every later wake.

## `commandTabs`

Tabs the app opened for a command, and when.

The app opens one tab per command and nothing closes it unless the command completes. A
command that is refused or expires therefore leaves its tab behind, and a caller pushing
every twenty minutes accumulates them until the browser is full of identical chats. The app
cannot close a tab; only this worker can, so a tab is closed here once the command that
justified opening it can no longer be alive.

## `pendingCommandTabs`

Synchronous lifecycle custody received before loadOnce() finishes. See the merge in

loadOnce(): keeping this separate is what prevents the restored storage snapshot from erasing

a marker while also preventing register_document from racing ahead of a deferred .then().

## `COMMAND_TAB_TTL_MS`

How long a command tab may live unacknowledged.

The app gives a command ninety seconds, after which it is dropped and the tab is holding
nothing. The sweep runs on the existing one-minute alarm, so the margin keeps a tab that is
seconds away from acknowledging from being closed underneath it.

## `DEFERRED_REVIVAL_TTL_MS`

How long a deferred revival marker can still name a live command.

Recovery opens a tab for every marker it cannot find a tab for, and it runs on every service
worker start. Nothing aged these entries out, so a marker left by a command that died hours
ago was still recovered — and a browser restart after a long day opened one tab per dead
marker, dozens at once. The app never keeps a queued command beyond thirty minutes, so a
marker older than that names nothing and must not open anything.

## `TAB_OPEN_GAP_MIN_MS`

Gap between tabs opened in one recovery pass, in milliseconds.

Opening several conversations at once is a burst of requests from a single account, and the
rate limit it earns lands on the chats themselves: recovering many wakes together is precisely
what stops them working. Randomised so repeated passes do not line up into a burst of their
own.

## `persistCommandTabs`

Custody has its own storage key and its own writer rather than riding persistLive(). That

snapshot write covers every live field at once, so calling it from a tab lifecycle event that

can run before load() would write this worker's empty memory over a previous worker's state.

## `noteCommandTab`

Browser tab events can fire immediately when this MV3 worker wakes, before loadOnce()

has restored storage.session. Record custody synchronously in a side inbox so loadOnce()

merges it before releasing any waiter, especially register_document. Deferring only the

mutation with load().then(...) leaves a race between that callback and registerDocument's

own continuation, which is exactly how a /c/WEB:... page registered with commandId=null.

## `noteCommandTab > pending`

loadOnce normally consumed this entry. If initialization completed without doing so

(for example a future alternate load path), finish the same custody transfer here.

## `noteCommandTab`

If the content document won the startup race and registered before custody became

visible, its one-shot startup lookup may already have returned commandId=null. Present

the now-authoritative tab-owned marker directly to that live document. A document that

has not mounted yet simply rejects this message and will take the ordinary startup path;

a document that already started the same command ignores the duplicate in runCommand().

## `offerFreshCommandToTab`

The tab can navigate between the repair/probe and the offer. Custody remains durable

and the next sweep retries the same command id.

## `reconcileMarkedCommandTabs`

Reconciles app-opened marker tabs with the bridge's durable command set.

commandTabs is custody, not authority. Earlier custody-loss bugs left root clf tabs
alive after their command had already expired, and those invisible orphans eventually
saturated Chrome. Browser truth can recover that map: a live marker regains custody; a
root fresh-chat marker absent from the bridge's live set is app-owned debris and can close.
Concrete conversation tabs are never closed here because they may now be real chats.

Chrome's url filter ignores a tab whose navigation has not committed yet, even though

pendingUrl already contains our fresh-chat clf marker. Those are exactly the tabs left

behind when a browser-open attempt dies while ChatGPT is still loading. Query everything

and apply the ChatGPT/current-or-pending test below so dead pending navigations are

reconciled immediately instead of surviving until the coarse custody TTL.

The tab may already be gone; custody cleanup below is still correct.

## `sweepCommandTabs`

Closes the tabs of commands that can no longer complete.

Custody is durable, but one offer at tab creation is not enough: the content script can

mount a fraction later, or an extension/browser restart can leave the numeric tab alive

after its isolated world was replaced. Re-offer the same inert command id on every

browser retry sweep until the page ACK removes custody. content.js/runCommand() is

idempotent for a command id and the bridge redeem is the single-owner authority, so a

repeated offer cannot duplicate a send; it only closes the startup-ordering gap.

onRemoved normally clears the custody row synchronously with the browser close, but

do not depend on that listener having run before this await resumes. A successful

remove proves this tab no longer needs custody.

A saturated browser can reject/remove-timeout while the tab is still present. The old

code deleted custody *before* attempting the close, so one transient failure made the

tab permanently untracked and leaked it forever. Distinguish "already gone" from

"still there": only the former may forget custody; the latter stays eligible for the

next alarm sweep.

## `DEFERRALS_BEFORE_RELOAD`

How many times a tab the app opened defers to a tab that already holds the chat before that
other tab is reloaded. The waiting document polls about once a second.

Deliberately shorter than the waiting document's own hand-back window. Those two are the
same race: the moment that document stops deferring it takes the command itself, stops
asking, and the held tab is never reloaded — so it has to be reloaded while the asking is
still going on, not at the instant it stops.

## `revivalDeferrals`

Deferrals seen per command, and the commands whose held tab has already been reloaded.

## `reloadHeldTab`

Reloads a tab that holds a chat and will not act on the command for it.

Preferring the tab that already has the conversation is right while that tab is a live,
current document. It can also be one left over from before an extension reload, or one whose
page is stuck behind a turn ChatGPT never finished. Such a tab holds the chat and never
redeems, and until now the only thing that fixed it was a person pressing reload — which is
not a thing the app can ask for every time a chat wedges.

A reload is the one action available from here that fixes both causes at once: it clears the
stuck turn and injects the current content script. Once per command, so a chat that is merely
slow is never reloaded repeatedly, and never a tab the user is typing into — a document with a
draft refuses the command itself, before any of this.

The tab went away, which is the other way this resolves.

## `maybeReuseRevivalTab`

Every marked tab is one the app opened for a command, whether or not it names a chat.

Only ever a marked URL naming a concrete conversation, which is only ever a revival.

## `(file)`

Guarded like every other listener registration here: an older Chrome, or a harness that

stubs only the tab APIs this extension used to need, must not fail to load the worker.

Document unload is not conversation lifetime. A real tab close is: reload keeps the

same tab id, while closing it wakes the service worker and retires only that tab's claim.

A tab closed by hand or by the sweep is no longer ours to close.

## `openElsewhere`

Only the last tab showing a conversation retires its wake; closing a duplicate or an

app-opened fallback leaves the original tab's marker alone. The browser is the authority

here rather than tabConversations, which only knows the tabs that bound a conversation

through this worker's lifetime.

## `(file)`

Without an answer from the browser, keep the marker: a wake that survives is

recoverable, and one dropped in error is not.

A tab can survive while its ChatGPT document does not: navigating it to another site kills

the content script, so neither pagehide nor any later observer can retire this conversation.

onRemoved never fires because the tab itself still exists. Only a URL that is concretely

outside ChatGPT is terminal here; `/c/A -> /` remains deliberately ambiguous and is handled

by the content script when another concrete conversation id appears.

Fresh command custody can arrive before the document is injectable. The first offer then

correctly fails, but a one-minute retry alarm is longer than the workstream command's

acknowledgement deadline. Re-offer immediately when Chrome says this same tab finished

loading; redeem remains the single-owner fence and runCommand is idempotent for the id.

A loading transition is a browser document boundary even when both URLs are ChatGPT.

SPA pushState does not emit it. The replacement document must register with its own

MessageSender.documentId before any identity-sensitive IPC is accepted.

A brand-new chat can be reloaded before ChatGPT has assigned /c/<id>. Keep only that

id-less root reload's provisional journal across the document swap. It is parked under

a reload-only key and adopted by the replacement document when it registers. Known-chat

navigations do not use this path, so chat A cannot hand its provisional observations to B.

This is not an ambiguous reload: Chrome is replacing known chat A with concrete

chat B. Anything still provisional in A's dying document is too old/unbound to be

adopted by B and must be discarded before the replacement document can register.

A fresh root chat can become its first concrete /c/<id> through a real document

navigation rather than pushState. The old document already owns the durable

provisional ACK for the irreversible bootstrap send, but the replacement document

will register under a new documentId. Park that provisional state under the

tab-scoped reload key so registerDocument() can adopt it and bind the ACK when the

new document reports the concrete conversation. Require the pending fresh-command

ACK for the concrete-chat case: an unrelated manual navigation from an id-less root

must never drag stale provisional observations into the destination conversation.

A full ChatGPT navigation may be a normal reload of the same conversation. Block the

dying document immediately, but preserve the conversation until the replacement page

binds and proves whether it is the same chat or a different one.

## `CHATGPT_TAB_URLS`

-------------------------------------------------------------------- recovery

Restores the page half of the bridge after this extension itself is updated/reloaded.

Chrome invalidates an extension's isolated content-script world when the extension is
reloaded, but it does not reload the user's already-open ChatGPT document. The dead
content.js then cannot send observations, request-id evidence or even the conversation's
first /events batch, while fiber.js can remain visibly alive in the page's MAIN world.
That exact split produces a healthy MCP tunnel plus a permanently growing Unattributed
session and no session at all for the ChatGPT tab.

runtime.onInstalled fires for unpacked Reload as an update, so repair only at that real
lifecycle boundary — never from the service worker's ordinary wake/sleep cycle. The
isolated content script has its own one-instance guard because a newly loading page can
receive both its static manifest injection and this recovery injection.

## `offerDeferredRevivalToTab > deferredRecovery`

This is browser-restart recovery of a marker that may already have been superseded by a

later app wake. content.js may abandon it only while it is still pre-redeem; a fresh

reuse handoff is never allowed to preempt an already redeeming/owned command.

## `offerDeferredRevivalToTab`

A claimed response means this document crossed the durable bridge lease and remains

the sole owner until ACK. Every other response means this offer did not take custody;

allow a later document-registration/recovery signal to retry the same existing tab.

## `recoverDeferredRevivals`

Re-presents deferred revival markers after MV3/document/browser lifetime loss.

There is deliberately no command text here and no local "sent" decision. An existing exact
conversation gets first chance to install the content-side readiness waiter; if no such tab
survived the browser restart, a marked exact-chat tab is recreated. Either path still has to
win `/commands/redeem`, so several recovery triggers cannot duplicate or cross-deliver text.

## `recoverDeferredRevivals > ackIds`

A durable terminal page result supersedes its pre-send recovery marker. This matters on a

browser restart between ChatGPT accepting the message and the app accepting the ACK.

## `recoverDeferredRevivals > freshEnough`

An entry with no usable timestamp predates this rule; treat it as expired rather than

immortal, since that is the state that opened tabs for commands nobody remembers.

## `recoverDeferredRevivals > work`

A browser-session preference is stronger than the fallback's temporary visibility.

Do not let recovery pick the marked duplicate just because the original exact tab is

between URL publication and document registration. onRemoved / concrete navigation

clears the preference if that tab genuinely ceases to be the target.

Presence and readiness are separate. Even a temporarily dead/stale recorder means the

exact worker tab exists, so never create another tab merely because sendMessage cannot

answer yet. Probe readiness first so a startup race does not spray repeated run-command

messages at a document that cannot receive them; registration/reload recovery retries

the same tab, and only a current recorder receives the actual command once.

Bounded probe: a frozen renderer hangs sendMessage rather than rejecting it, and an

unbounded ping here parked the whole recovery loop behind one dead tab. Temporary

receiver absence is readiness=false, never absence — the exact tab still exists and

the content-side custody handback reclaims the command if this tab never wakes.

Opened one at a time with a jittered gap. Several conversations loading at once is a

burst of requests from one account, which earns a rate limit — and a rate limit lands on

the chats themselves, so recovering many wakes at once is what stops them working.

Browser policy/window teardown can reject create; the local marker remains for the next

browser/service-worker lifetime instead of turning that transport failure into a wake failure.

## `restoreOpenChatgptTabs > health`

A frozen renderer is neither an absent content script nor a reason to

reload every conversation. Skip it and restore the remaining tabs.

## `restoreOpenChatgptTabs`

Healthy content.js does not prove the independently running MAIN-world helper is

still present. Request-id ownership depends on fiber.js, and re-executing it is

idempotent because the helper keeps one listener per protocol version.

The tab can navigate between the ping and repair. Static injection covers it.

No receiver is the expected signature of an already-open tab whose isolated world

was invalidated by an extension reload. Fall through to deterministic recovery.

Rebuild the isolated-world DOM adapter before the recorder that consumes it.

Keep the React/Fiber reader in ChatGPT's own world, exactly like the static manifest

declaration. An older helper may still answer too; the nonce/version gate in

content.js makes those replies harmless, and a future version bump rejects them.

The tab can close or navigate between query and injection. Static content scripts

cover the next eligible document, so there is nothing useful to retry here.

## `(file)`

`chrome://extensions` Reload does not provide a dependable install/update event across

development/reload paths. The service worker itself *must* start, though. Reconcile retired

workstream frontends before touching every open ChatGPT tab: otherwise a leaked retired-tab

backlog can exhaust Chrome while restoreOpenChatgptTabs() is trying to repair it.

## `archiveChatThroughHost`

One authenticated, idempotent backend archive operation shared by the
immediate handoff and later retry of an unconfirmed archive. The PATCH must
be followed by a GET: HTTP 200 alone has not proved inbox retirement.

## `archiveChatThroughHost > earlier`

A previous attempt may already have archived the chat but lost its

browser ACK. Avoid another mutation when the backend already says

that the desired postcondition holds.

## `archiveChatThroughHost > func`

Gone/removed already meets the desired inbox invariant.

## `archiveChatThroughHost > timeoutId`

Both page fetches and the extension RPC must have finite deadlines.

## `archiveWorkstreamChat`

The app fences the old lease before asking the browser to stop and archive it.

## `archiveWorkstreamChat > conversationId`

Same route grammar as every other controller surface: legacy UUIDs and WEB:<uuid>.

## `archiveWorkstreamChat`

Stopping visible generation is best-effort browser hygiene, not archive authority. A dead

or already-archived route can no longer mount the old conversation DOM at all; requiring

that page to load/inject is precisely what made stale routes impossible to retire.

Chromium may leave scripting calls to a renderer pending indefinitely after the

liveness probe succeeds but the renderer freezes. Hygiene gets one ping-sized budget;

backend retirement below is the authority and must never wait on the old renderer.

Backend retirement below is authoritative.

## `archiveWorkstreamChat > current`

`archiving` already fences the old workstream token before this browser operation starts.

A wedged ChatGPT turn may keep rendering the Stop control indefinitely even after a click;

requiring that visual state to clear makes the exact chat that most needs replacement

unrecoverable. Stop is therefore best-effort. The action-fence recheck below is the

authority that prevents archiving a conversation after a takeover.

Recheck policy after the async stop. A takeover cancels this action, never archives

its new owner, and never opens a second replacement.

## `archiveWorkstreamChat > temporaryHost`

The archive mutation needs authenticated ChatGPT origin, not the old conversation's page.

Prefer the exact tab when live, then another current controller frontend. The fetch below

does not read or mutate the host tab's conversation, so there is no reason to manufacture

a fresh root tab merely because the conversation being archived has a dead renderer. That

old policy leaked one root tab per archive whenever Chrome was too saturated to close the

temporary host.

## `archiveWorkstreamChat`

If there is no current controller frontend, reuse an already-open ChatGPT tab as the

authenticated fetch context before creating anything new. This is invisible page-wise:

executeScript only performs the authenticated backend archive request.

## `acknowledgeWorkstreamArchive`

A lost response is retried from the durable accepted receipt, never by opening

an already archived conversation and trying to click Stop on its error page.

## `cleanupRetiredWorkstreamArchives`

Retry only archived-but-unconfirmed former workstream owners. The app's
durable queue is the sole source of targets; titles, age, and unrelated tabs
never confer permission to archive a conversation. A newly bound successor
supplies an existing authenticated browser tab, so cleanup opens no chats.

## `cleanupRetiredWorkstreamArchives > retry`

ChatGPT can rate-limit archive reads and writes. Preserve the exact durable

queue and observe Retry-After instead of retrying on every minute alarm.

## `cleanupRetiredWorkstreamArchives`

A bounded pass avoids multiplying a ChatGPT 429 into a fleet-wide request storm.

## `cleanupRetiredWorkstreamArchives > check`

An old claimant may have been revived since the first listing; the

producer must still explicitly authorize this exact retired route.

## `cleanupRetiredWorkstreamArchives`

No more browser attempts on this tick after a rate-limit/authentication failure.

exact queue entry stays durable for the next browser alarm

## `reconcileRetiredWorkstreamTabs`

Closes only ChatGPT tabs whose conversation ids the controller has durably retired.

Successful archive/replacement used to rely on one best-effort tabs.remove() call and then
discard its only cleanup state. Under browser saturation that close can fail, leaving an
unmarked normal ChatGPT tab forever. The controller already owns the authoritative durable
retired-conversation ledger, so use that directly instead of inventing another browser-side
ownership database. A failed close remains in that ledger and is retried on the next sweep.

Batch removals release renderer/file-descriptor pressure much faster than hundreds of

sequential RPCs. If one batch is refused, leave every id authoritative in the controller

ledger and retry later; never erase ownership merely because Chrome is overloaded.

Chrome can reject a whole batch because one member closed/navigated between query and

removal, or because an overloaded renderer makes that member temporarily inaccessible.

Do not turn one bad id into 31 retained retired tabs. Fall back to independent closes;

failures remain authoritative in the controller ledger and retry on the next sweep.

Retried by the next one-minute sweep/startup reconciliation.

## `reconcileWorkstreamRoutes`

Reconciles only browser reinjection routes, never tool provenance.

Workstream calls deliberately carry no ChatGPT conversation identity. The controller keeps
a separate current frontend route solely so it can push continuation/recovery messages. A
route ChatGPT now answers 404 for is no longer usable for that purpose, so clear exactly that
stored route. Run infrequently to avoid turning route hygiene into backend polling pressure.

## `reconcileWorkstreamRoutes > work`

Metadata-only recovery lookup does not require ChatGPT's React

renderer. The extension worker itself has chatgpt.com host permission

and can fetch its own authenticated session. Prefer this path so an

unrelated saturated conversation page cannot suppress EVERY claimant

probe. No access token or conversation body leaves this function.

A same-origin session may be valid without carrying the account

selected in the visible ChatGPT tab. Never use an all-404 result

from that ambiguous context to invalidate current workstreams;

fall back to the authenticated page-context lookup instead.

Respect ChatGPT's account-wide throttle; never fan out.

Page-context lookup below remains available for browser profiles

whose auth cookies are not accessible to the extension worker.

A genuine ChatGPT renderer can become permanently unresponsive while

still appearing in chrome.tabs. Do not let that unrelated tab suspend

every workstream's browser reconciliation. A fresh, disposable ChatGPT

home tab is a fallback authenticated fetch host, not a replacement chat.

## `reconcileWorkstreamRoutes > error`

The conversation can exceed ChatGPT's own load ceiling

before any turn or error DOM exists. Only the exact

structured code certifies terminality; an ordinary

413/404/network failure does not authorize replacement.

## `reconcileWorkstreamRoutes > result`

The fetch inside the page has its own network timeout, but Chrome

does not bound executeScript when the entire renderer is wedged.

## `reconcileWorkstreamRoutes > work`

Try another already-open ChatGPT tab; do not create tabs merely for hygiene.

## `reconcileWorkstreamRoutes > restore`

An archived exact claimant is not a failed conversation. The bridge

first checks its unchanged workstream generation and durably reserves

restoration. Only that positive decision permits the browser to

unarchive this particular conversation before same-chat continuation.

## `reconcileWorkstreamRoutes > after`

The PATCH ACK is not the postcondition. A second backend

GET must independently confirm the chat is unarchived.

## `reconcileWorkstreamRoutes > func`

Keep the staged row and retry exact restoration in the

next browser reconciliation. Never fabricate an ACK.

## `reconcileWorkstreamRoutes > work`

A discarded browser tab cannot certify a server mutation; try

the next already-open authenticated tab.

Stamp only after a successful authenticated batch. A rate-limited or inaccessible

browser attempt remains eligible on the next service-worker start instead of suppressing

reconciliation for half an hour.
