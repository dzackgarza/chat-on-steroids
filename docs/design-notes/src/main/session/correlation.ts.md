# Design notes: `src/main/session/correlation.ts`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `(file)`

The single ownership join between ChatGPT's page model and an inbound MCP request.

ChatGPT puts one opaque request id in both places:
  - HTTP `x-request-id` on the MCP request (normalised at ingress), and
  - `message.metadata.request_id` on the connector request in the page model.

Nothing else is ownership evidence. In particular, tool names, timestamps, rendered
connector rows, the active tab and "the only chat generating" never enter this registry.

Once that exact join has been proved, ownership is durable. `request_id` names one ChatGPT
workflow, and the MCP side may keep issuing calls after the page that originally exposed the
id has been reloaded, compacted or closed. Expiring the join after ten minutes was the live
1.8.1 bug: the same still-running request went from correctly attributed to Unattributed
solely because its browser evidence aged out. A proven owner therefore has no time TTL.

## `RequestCorrelation > sessionId`

Durable local session epoch that owned this request when the page first proved it.

## `HeldCorrelation > conflicted`

A contradiction is sticky; null alone must not look absent.

## `CORRELATIONS_STATE_VERSION`

4 drops only the sticky conflicts version 3 wrote while preserving its proven owners.

Version 3 correctly stopped treating a URL/Fiber mismatch itself as a contradiction, but a
second path remained: the content script deliberately retained the currently-owned Fiber
turn across the fresh-chat provisional-client-thread race, asked `/correlations` whether its
request ids really belonged to the new URL, then emitted ordinary `tool_evidence` before that
acknowledged verdict. A stale retained turn could therefore be rejected by the safe handshake
and still immediately poison the registry through the transcript channel. Those v3 conflict
rows cannot be distinguished on disk from a real contradiction. Drop them once and let exact
evidence/history decide again, while retaining all non-conflicted v3 owners so migration does
not throw away the durable index merely to repair two bad rows.

## `merge`

Live ChatGPT gives every connector request in one turn the same request_id. messageId and

tool identify individual calls inside that turn, so differences there are expected and

must not poison the ownership join. Conversation disagreement is the actual conflict.

Session epoch is intentionally first-proof-wins for the same conversation. Compact &

Resume can later leave the old page model mounted while a new local session epoch exists

for that same old conversation id. Re-observing the same request from that stale page must

not move an already-proved in-flight request into the newer stale session.

trim() uses insertion order as the bounded registry's freshness order. Updating the

timestamp without moving this key left a live, repeatedly observed old request at the

eviction head, so enough newer ids could discard it while genuinely stale ids stayed.

Delete+set is only for the already-proved same owner; contradictions remain sticky.

## `restoreRequestCorrelations`

Restores request ownership before the bridge starts accepting page/MCP traffic.

1.8.2 persists this index directly. On the first 1.8.2 launch there is no index yet, so
rebuild it once from already-recorded request_id-attributed tool calls. Those records are
themselves the result of the exact page↔HTTP join, and let an old still-running workflow
remain owned across the upgrade even if its original tab is already gone.

## `restoreRequestCorrelationsOnce`

v3 cannot tell a real contradiction from the provisional-owned-turn bypass fixed in

v4. Forget only that verdict; recent attributed history below can immediately restore

the legitimate first owner. Conflicts created by v4's corrected protocol remain sticky.

## `restoreRequestCorrelationsOnce > sessions`

The durable index is a debounced snapshot, while attributed tool-call JSONL is appended

independently. A crash can therefore leave a perfectly valid *nonempty* snapshot that is

merely behind the session history. Treat the snapshot as a fast baseline, not as proof that

history has nothing newer. Reconcile the durable request-id facts on every restore; merge()

is idempotent for the same conversation and still makes contradictions sticky.

## `restoreRequestCorrelationsOnce`

A valid direct snapshot can be restored before the session store is initialized (some

tests and narrowly scoped consumers do exactly that). In the real app the store is ready

before this function runs, so stale-snapshot reconciliation still happens there. With no

usable snapshot, however, history is the only recovery source and the initialization

error must remain visible rather than silently losing ownership.

The persisted index is the baseline. Reconcile only a bounded newest crash window;

parsing every historical JSONL on every launch made startup proportional to years of

recorded work and could freeze the main process for a minute before the UI appeared.

## `observeRequestCorrelation`

Adds page evidence. `request_id` is a turn/workflow ownership key, not a per-tool-call id:
one ChatGPT turn can legitimately report several message ids/tools under the same key.
Re-reporting that key from the same conversation is therefore idempotent; only a different
conversation is contradictory and makes the key permanently unresolved for this TTL.

## `observeRequestCorrelations`

Adds one page evidence batch while snapshotting the durable registry at most once.

Fiber commonly reports several connector calls from one turn together. Feeding them through
the single-item API one by one cloned the complete (up to 50k-entry) registry after every new
request id, although `writeDurableSoon()` could only keep the newest pending snapshot. Merge
the complete synchronous batch first, then queue exactly one snapshot. Individual callers
keep the API above, so the durable queue boundary stays synchronous everywhere.

## `observeRequestCorrelations > results`

A same-owner observation can still advance durable freshness/order. Persist that too so

an app restart cannot resurrect the pre-refresh eviction order.

## `requestCorrelation`

Exact request-id lookup. A contradiction and an absent request both resolve to null.

## `requestCorrelationConflicted`

Whether this id has contradictory page evidence. Useful only for diagnosis/tests.

## `awaitRequestCorrelation`

Waits only for this exact id. Late Fiber evidence is allowed; no other request or page
state can wake this into a successful ownership decision.
