# Design notes: `src/main/session/store.ts`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `MAX_USER_MESSAGE_CHARS`

Durable session history.

Deliberately separate from the in-memory diagnostics log in logger.ts. That log
stays small, redacted and RAM-only; this one is an explicit opt-in feature that
writes what actually happened to disk so a five-hour session can be recovered.

Structured activity is append-only JSONL. ChatGPT messages are different: streaming
changes the content of one logical message, so storing each snapshot as another event
creates duplicate transcript rows by construction. New writes live as one atomically
replaceable shard per stable logical website identity. A legacy messages.json map is read
as an overlay until each record is naturally rewritten, avoiding a startup-wide migration.
Identity is decided by the page/Fiber producer before it gets here; this store never guesses
that two different website ids are one message from their text, turn or timing.

 sessions/<id>/events.jsonl    tool/turn/error/activity events, append-only
 sessions/<id>/messages/*.json canonical user/assistant messages, one logical id per shard
 sessions/<id>/messages.json   legacy canonical map, read during lazy migration
 sessions/<id>/meta.json       the summary, rewritten atomically
 sessions/<id>/assets/<id>     screenshots and other binaries
 sessions/<id>/handoffs/<id>.json

Caps on how much of a value is written *inline*, into the JSONL line itself.

These are not caps on what is kept. Anything longer is written whole, redacted, as a
`.txt` asset beside the log and referenced by `StoredText.assetId`, so the exact
arguments of an edit and the exact output of a command stay recoverable however
large they were — which is the entire premise of calling this history the source of
truth. What the caps buy is a log whose lines a reader can still parse and a summary
pass can still skim.

A Compact & Resume handoff becomes the next chat's opening user message. This is a wire /

storage safety bound, not a token budget; keep it comfortably above the model's 30k-token

handoff ceiling so the recorder does not immediately turn the carried brief into an inline

stub plus asset reference. Truly runaway messages still spill to assets through storeText().

## `MAX_OVERFLOW_ASSET_CHARS`

Nothing is spilled to an overflow asset past this; a note records the shortfall.

## `MAX_LINE_BYTES`

A single line that cannot be parsed back is dropped; this bounds the damage.

## `MAX_LISTED_SESSIONS`

How many sessions the UI shows. Lookups and pruning still see every session.

## `MAX_SCANNED_SESSIONS`

Bound for legacy/model-facing full-list scans. Identity and retention use the uncapped cached catalog.

## `ATTACHMENT_CATALOG_READ_CONCURRENCY`

Keep the uncapped authoritative scan fast without opening thousands of files at once.

## `missingCurrentConversations`

Current-conversation misses already proven against this process's durable catalog.

Browser activity polls repeatedly ask about chats this app has never recorded. Re-scanning
every session folder for the same negative answer is pure work. Positive ownership remains
sourced from metadata; this cache only remembers a miss, and every operation that can create
that exact current attachment invalidates its key before a later lookup may trust it.

## `AttachmentCatalog`

Durable summary projection used for attachment identity and the renderer summary index.

Durable closed-session order. Open sessions are overlaid live and excluded while paging.

## `attachmentCatalog`

Derived, rebuildable attachment index. Durable `meta.json` remains the authority.

Some model-facing compatibility reads intentionally cap directory scans at 5,000. Conversation
identity and retention cannot use that cap: an arbitrary readdir prefix is not proof that an
older chat has no owner or is exempt from expiry. The catalog performs one uncapped,
crash-reconciling pass on first authoritative lookup, then normal `/activity`, renderer and
retention reads reuse it. Attachment mutations update it only after their durable write lands.

## `attachmentEpoch`

Invalidates an in-flight catalog build on ownership changes or when a live overlay retires.
Ordinary event/meta ticks do not touch it.

## `assertReady`

Refuses to touch the disk before somebody has said where.

`root` starts empty, and `path.join('', id)` is a *relative* path — so an uninitialised
store does not fail, it writes real session folders into whatever the process's working
directory happens to be. That stayed invisible for as long as recording was off by
default; the moment it was switched on, a test run began scattering recordings through
the repository. In the app proper this cannot happen — `initSessionStore` is called
during start-up — which is exactly why it needs to be loud rather than left to chance.

## `assertSessionId`

Ids are generated here and never taken from a caller, so this is a sanity check.

## `OpenSession`

------------------------------------------------------------------ state

Highest durable journal/message seq already reflected by `summary`.

Recent durable events, so incremental /activity polls do not reread the whole JSONL.

Serialises appends so two events can never interleave inside one line.

Canonical ChatGPT messages. A later streaming/final snapshot replaces by stable id.

## `opening`

One disk reconstruction per session; direct concurrent callers must share it.

## `reconciling`

Read-only recovery also shares one durable high-water check/rebuild per session.

## `MAX_RECENT_READ_BYTES`

Hard ceiling for a bounded recent-history disk read.

## `META_HISTORY_SEQ`

Internal checkpoint field persisted beside the public summary projection.

## `MetaCheckpoint`

Null means metadata written by a version that did not yet persist a history watermark.

## `storedTextEqual`

Exact equality for the fixed StoredText wire shape without serialising large prose.

## `writeSummary`

Persists one summary atomically, without any live-entry bookkeeping.

Split out so a *staged* summary can be written before it is published into memory. That
ordering is what makes the compaction rebind safe to fail: see rebindSession.

Preserve the last validated checkpoint. Never copy arbitrary corrupt bytes over the

backup: parse/id validation is what makes this a recovery source rather than a second

name for the same damage.

First write, or an already damaged primary. Keep any existing valid backup.

## `writeMeta`

The attachment catalog is also the process-lifetime summary index used by the paged UI.

Ordinary event ticks stay in `open` and are overlaid live, but once metadata is actually

written keep the cached durable projection current too. Do not rebuild attachment maps:

rename/end/token changes do not change conversation ownership.

## `scheduleMeta`

The summary is rewritten on a short delay rather than on every event. A long agent
session appends thousands of events; rewriting the summary for each one would turn
an append-only log into a write-amplified one for no benefit.

## `flushSessions`

Flushes any pending summary write. Called before the app quits and before reads.

## `flushSession`

Waits only for mutations that belong to one session, then makes its summary current on disk.

A read of session A must not become a global write barrier for every other open session.
Besides the avoidable latency, the old `flushSessions()` call meant polling one chat could
force metadata churn for dozens of unrelated generating chats. The per-session queue already
is the serialization boundary, so joining that target queue is both sufficient and stronger:
it also waits for an in-flight reconstruction of this exact session before deciding whether
there is anything live to flush.

## `createSession`

----------------------------------------------------------------- create

Invalidate before exposing the in-flight live entry. A cached miss must never hide a

session that this process has started creating, even while its first durable write awaits.

## `lastSeqOnDisk`

----------------------------------------------------------------- append

Reads the highest seq already on disk, so a restart never reuses a number.

One valid event line may be almost MAX_LINE_BYTES and a crash can leave another

almost-full torn line after it. Read enough for both, otherwise the only parseable

predecessor can sit outside the tail window and restart would reuse sequence 1.

A torn final line is expected after a crash; keep looking backwards.

No file yet, or unreadable: start from zero and let the append recreate it.

## `sealTornTail`

Closes off a torn last line before anything is appended after it.

A crash mid-append leaves a line with no newline. Appending straight onto it would
glue a perfectly good new event onto the wreckage and lose that one too, so the
damage is sealed with a newline first: one event lost, which is the promise.

No file yet, or unreadable: the append will recreate it.

## `readCanonicalMessages`

Canonical message snapshot file. Unknown/legacy shapes are ignored, never guessed.

Incremental shards overlay the legacy whole-map snapshot. This makes migration lazy:

the first post-upgrade revision writes only its own logical message, while untouched

history remains readable from messages.json.

## `rebuildSummaryFromHistory`

Explicit slow-path reconstruction from the durable journal plus canonical message shards.

A stale metadata checkpoint cannot be patched incrementally for canonical revisions: the
shard contains only the newest body, so the token weight of the superseded revision is gone.
Rebuild the history-derived projection exactly, then preserve metadata-only facts (title,
attachment lineage, compaction latch, close state) from the last valid checkpoint.

## `accept`

Once a stable website message has a canonical shard, any old append-only snapshot with

the same identity is legacy storage for that same logical event, not another event.

A torn or corrupt line costs that line, not the complete session projection.

## `summary`

`contextTokens` may have been reset by a durable rebind, which is metadata-only and

therefore cannot be reconstructed from the event log. Every history mutation changes

lifetime/context token totals by the same delta, so applying the rebuilt lifetime delta

to the checkpoint preserves that reset while still recovering message revisions exactly.

## `readDurableSnapshot`

Reads the durable source of truth without making the session live.

`meta.json` is a projection and can legitimately lag the journal or a canonical message
shard after a crash. Read-only callers still need the repaired projection, but routing them
through `ensureOpen()` would change lifetime semantics: merely viewing old history would put
it in `open` and make retention skip it. This helper performs the same high-water recovery
while leaving `open` untouched.

## `work`

Legacy empty session: there is no history to replay, only a missing watermark.

## `readAuthoritativeSummary`

If a process-lifetime catalog already exists, or one is concurrently being built and may

already have passed this row, invalidate/update it after a recovery write. The catalog's own

build calls readDurableSnapshot directly, so its normal stale-row repairs do not self-loop.

## `applyToSummary`

Never backwards. A tool call is written once the app knows which chat it belongs to,

which can be after the page has already reported the end of the turn it ran in, and

the call carries the time it started. Taking that literally would age a session back

to before its own last event and drop it down a list sorted by recency.

What the attached chat is carrying. Reset by a compaction rebind; see rebindSession.

## `autoCompactionReady`

Whether this chat is over its automatic-compaction line and still has its one trigger.

A level, and deliberately not the edge this used to be. The edge version armed on the
below-to-above crossing and then waited for that turn to end cleanly, which had two
consequences the design never wanted: a single interrupted turn destroyed the trigger
forever (a counter that only grows never crosses the same line twice), and every
compaction it did manage to fire landed *after* the model had finished answering — the
one moment where a handoff is pointless, because the work it would carry across is
already done.

So this half of the rule is just "over the line, not yet used". The other half — that
the model is working *right now* — is a fact about the open browser connection rather
than about the recording, so it is asked at the point of use, in bridge.ts. That is what
keeps a stale 500k chat quiet when it is merely opened: it is over the line all day, and
nothing is running in it.

## `claimAutoCompaction`

Atomically consumes the one automatic trigger before the browser starts doing anything.

Consumption is durable and happens before ChatGPT is stopped or prompted. If the browser
then disappears, the stop barrier fails, or the user cancels, reopening the same old chat
cannot replay the automatic trigger. A manual Compact & Resume is still always available.

## `claim`

Asked here rather than by the caller beforehand, because the answer decides whether

the one-shot is spent. A turn that ended while this claim was queued must leave the

trigger untouched: under the level rule the chat stays over the line, so the next

turn it opens can still have it. Spending it on a race would silently retire

automatic compaction for the whole chat.

## `appendEvent`

Appends one event and returns it with its assigned sequence number.

The sequence number, not the timestamp, defines order: the extension and the MCP
server both feed this store and their clocks are the same clock, but events can
arrive out of order when the browser batches its observations.

Sequence assignment, durable append and projection update are one serial operation.

The previous implementation incremented nextSeq and mutated the summary *before* the

append succeeded. A disk failure therefore created a permanent seq gap and could even

persist meta.json claiming events/tool calls/tokens that never existed in events.jsonl.

Keep the append-only journal authoritative: nothing in memory advances until the line

is on disk.

## `write`

Windows/filesystem errors are allowed to be uncertain commits: the write may have

reached disk before the promise rejected. Reconcile the authoritative tail before

another queued writer is admitted. A complete line is treated as committed; a torn

line is sealed and the normal browser/MCP retry may safely reuse that absent seq.

## `upsertMessageEvent`

Creates or revises one canonical ChatGPT message by its own stable id.

`seq` is the revision/cursor sequence so an incremental reader notices an update. `origin`
preserves the sequence/time position where that stable website message first appeared, so
revisions cannot move either a user response boundary or assistant prose through later work.

## `write`

Final is terminal for one canonical ChatGPT message. The page can briefly re-report

an older streaming DOM snapshot after settling/remounting; accepting that snapshot

would turn a completed answer back into a partial one and could replace its text.

Message bodies can be hundreds of kilobytes. The old path JSON.stringify-compared the

same StoredText pair once while preserving rendered HTML and then again while deciding

whether the observation changed at all. StoredText has a fixed five-field shape, so a

direct comparison is exact and avoids repeated full-string serialisation/allocation on

every streaming observation.

## `nextEvent`

The producer already supplied the stable website identity. Keep that exact

identity through every revision; a different id is a different logical row.

`final` is a compatibility mirror of state, not an independent truth.

A sparse re-observation of the same prose must not throw away the richer

representation we already captured. If the prose itself changed, omitting

HTML deliberately falls back to the new plain text instead of showing stale

markup for different content.

## `write`

A canonical assistant message belongs to exactly one generation permanently. Ownership

may still be *promoted* from "not known yet" to a durable generation id when the

recorder learns it late, but a settled assistant answer may never move to another turn.

User messages are different: their page-side turn marker is a boundary hint and can be

revised as ChatGPT re-homes the same stable user object, so preserve that existing

behaviour instead of freezing it under the first marker we happened to observe.



Live 2026-08-21, session `ce135bff`: ChatGPT re-mounted its stop control for two

seconds well after a page load, the extension minted generation `g-11kz85q585v4s-0-1`

for it, and the re-observation of the already finished 08:40:34 answer re-filed that

answer under a turn that started at 08:45:22. The consequences are not cosmetic — the

answer is torn away from the eight tool calls that produced it, so the extension can

no longer prove its reconstruction of that turn complete and drops the whole response

back to ChatGPT's native rendering, and the desktop timeline draws an empty turn with

a five-minute-old message inside it.

## `full`

First appearance is chronology; current seq is delivery cursor/revision.

A page-model authored timestamp is stronger than a DOM first-sight timestamp. The

recorder opts into that correction explicitly; ordinary revisions still keep the

original first-seen time forever.

## `write`

A revision is not another logical event. Only its text/token weight and recency

replace what the previous snapshot contributed to the session projection.

## `journalLines`

------------------------------------------------------------------- read

One session journal, line by line, forwards, without ever holding the whole file.

A missing journal yields nothing — an unwritten log and an empty one are the same fact to
every reader here, and that is the behaviour the old `readFile` + ENOENT guard had.

A line longer than {@link MAX_LINE_BYTES} is a torn write, not an event, and is dropped
here rather than handed on to be parsed. `readRecentEvents` applies the identical guard on
its backwards scan; without it one corrupt run of bytes with no newline in it could pull
an arbitrary amount of the file into memory, which is the failure this whole change is
about.

Each chunk is one turn of the event loop for everything else in the process. That is

the property being bought here; the chunk size only decides how often it is paid.

An unterminated run this long is not a pending final line, it is damage. Drop it and

resynchronise on the next newline rather than growing `carry` without bound.

## `ReadOptions`

First sequence number to return, inclusive.

## `readEvents`

Reads events back.

A malformed line is skipped and counted rather than throwing: the whole point of
an append-only log is that a half-written final line costs one event, not the
session.

The journal is *streamed*, never materialised. It used to be one `readFile` plus one
`split('\n')` plus one synchronous parse loop, on the assumption that "the sizes the caps
allow" kept that cheap. The caps do not hold: two live journals on this machine reached
63 MB and 49 MB, and at 63 MB that path blocked the event loop for **1.5 seconds** per
call (measured 2026-09-10: 544 ms in `split`, 975 ms parsing 21,482 lines; the async read
itself cost 13 ms of loop lag, so the file I/O was never the problem — the synchronous
work after it was). Every other request in the process queues behind that, which is what
made a healthy daemon answer `/hello` outside a second about one probe in twenty and
occasionally not at all, and what made `just say` report a running app as absent.

Reading line by line off a stream keeps both halves bounded: no 63 MB string is ever
allocated, and the loop gets a turn at every chunk boundary. It is slightly slower
end to end and that is the correct trade — this is a background read competing with a
live fleet, not a latency-critical path.

/activity is an incremental feed. Canonical messages use their latest revision seq for

the cursor while preserving their first-appearance time/origin for chronology.

`from` is a sequence cursor. Page in sequence order first and only then apply the

presentation chronology inside that bounded page; otherwise chronology may move a later

row ahead of an earlier seq at the slice boundary and advancing the cursor would skip it.

Once a message has a canonical record, a pre-1.8 append-only snapshot with the same

ChatGPT identity is legacy journal history, not another transcript item.

`seq` is the immutable cursor domain; logical chronology is only allowed to reorder a

bounded turn whose `turn_start` is present in this read window. Global time sorting used

to move unrelated/replayed page history across turn boundaries and disagreed with the

extension renderer, which already used the shared rule. One function now defines the

transcript order everywhere.

## `readRecentEvents`

Reads only the newest matching presentation window without materialising the whole JSONL journal.

This exists for UI/default-history tails. Full-text search, call expansion and explicit old
cursors still use `readEvents()` because they genuinely need older rows. The scan walks the
journal backwards and stops once it has enough matching rows (or reaches the bounded byte
budget), so `limit: 1` cannot turn into a 40 MB read. Canonical messages are merged by seq.

Pre-canonical sessions could append every streaming revision of one stable website

message to events.jsonl. This reader builds a *presentation* tail, so those revisions are

one logical row here just as a canonical message is one row today. Because the journal is

scanned newest-first, the first key seen is the latest revision; duplicates must not spend

the row cap or a long old answer can hide every earlier user turn from Goal/history tails.

A corrupt/no-newline tail used to repeatedly copy the complete 8 MiB budget:

64 KiB + 128 KiB + ... . Retain only one maximum event while seeking a boundary.

## `rewriteUnattributedToolCalls`

Atomically keeps only the supplied tool calls in an Unattributed activity session.

This is deliberately not a general history editor. 1.8.2 uses it for one deterministic
migration: calls whose exact request-id owner is now known are copied to that owner's
session, then removed from the legacy Unattributed bucket. Unknown calls remain under the
same local session id. Re-sequencing is safe here because this bucket has no ChatGPT
conversation, canonical messages, or turn lifecycle: it is only a holding area for calls.

## `rewrite`

`calls` is the repairer's snapshot of rows that were still unattributed. New MCP calls can

append to this same holding bucket while the repair is pre-copying assets/destinations. The

session queue orders those appends before this rewrite, but blindly writing only the old

snapshot would then erase them. Read the now-serialized journal and retain every tool call

that appeared after the snapshot's high-water seq. Appends that arrive after this operation

has been queued naturally run after the rewrite and receive fresh sequence numbers.

Legacy damaged rows were already excluded by the deterministic repair snapshot. The

general reader reports those separately; do not make this narrowly-scoped migration

fail after all destination copies succeeded because of an unrelated torn legacy line.

## `normalizeSummary`

A meta.json written before agents, app-opened chats or the session lineage existed

has no such field. A session recorded before the lineage was a single chat by

definition, and everything it holds was in that chat's context, so both defaults are

the truth rather than a placeholder.

Older summaries predate successful-resume provenance. Missing means unknown, never

"use lastHandoffId": capture publication happens before the continuation rebind.

## `readMetaCheckpoint`

Try the last validated checkpoint below.

No recovery checkpoint.

## `publishCachedSummary`

Refreshes only the summary projection; attachment ownership is unchanged.

## `publishAttachmentSummary`

Update the derived index only after an attachment mutation is durable.

## `publishAttachmentRemoval`

Remove one durable session from the derived ownership index.

## `publishClosedSummary`

A closing live session must become the durable ordered row before its live overlay vanishes.

If the first catalog pass already read this row before close, force that in-flight snapshot

to retry. Once a catalog exists, this is just one binary-positioned row update.

## `ensureAttachmentCatalog`

Builds the identity catalog from every valid session metadata folder, without the UI's
5,000-session cap. If create/rebind/delete lands while the pass is reading disk, its epoch
change invalidates the pass and it is repeated, so a completed catalog is never a snapshot
that silently predates a concurrent ownership mutation.

## `loading`

A fresh install legitimately has no sessions directory yet. Any other failure is not

evidence that the durable catalog is empty. Caching EBUSY/EACCES/IO errors here poisons

every ownership, retention and latest-handoff lookup for the rest of the process.

## `readAllSummaries`

Every readable session, newest first. Live summaries win over what is on disk.

Legacy/model-facing bounded list. Do not use this for correctness properties that promise
to see every retained session; identity, latest-handoff recovery and retention use the
uncapped process catalog instead.

## `readEverySummary`

Every valid session summary, with no maintenance/UI scan cap.

Most callers deliberately stop after 5,000 folders so a pathological history cannot make a
routine UI refresh unbounded. `latestHandoff()` is different: its answer is a recovery
authority. Missing the newest resumable handoff because `readdir()` happened to return that
folder after an arbitrary cap can resume the wrong work. Keep the expensive path explicit
and use it only where "every session" is part of the contract.

Live projections are authoritative between debounced meta writes.

## `listSessionPage`

One bounded UI page from a process-lifetime summary index.

The first call pays the one metadata discovery pass that identity already needs. Every hot
refresh after that is memory-only in the number of retained summaries plus the tiny live
overlay; no coalesced recorder tick rereads thousands of meta.json files. The cursor is the
last visible sort key rather than an offset, so a live session moving to the front cannot make
history pagination duplicate/skip the boundary it already crossed.

Open summaries are authoritative between debounced metadata writes. There are normally one

or a handful, so overlay them explicitly instead of rebuilding/sorting every retained row.

The durable order is already maintained incrementally. Collect only one page plus one

sentinel; a hot first-page refresh therefore stays O(page + open sessions), even with

thousands of retained sessions. Deep pages scan to their cursor only when the user asks.

## `listSessions`

Newest first, capped for older internal/UI callers.

## `listAllSessions`

Full bounded compatibility/model-facing view. Never use it for retention or identity.

## `findSessionByConversation`

Finds the durable session that owns one ChatGPT conversation id.

`listSessions()` is intentionally capped for the UI and therefore must never be used as an
ownership index: once a chat falls outside the UI's current display cap, doing so silently turns "not in
the list" into "never existed" and can fork a second session for the same conversation.

Page/browser reopen paths use the default current-only lookup. A proven late MCP request may
opt into `includeHistorical` so a conversation that was superseded by Compact & Resume still
resolves to the durable session whose `chatIds` lineage contains it. Ambiguity fails closed.

A create is deliberately visible to this process from the moment its live entry exists.

That prevents a concurrent recorder batch from manufacturing a second session while the

first session's initial files are still being written. Rebinds never expose B here early:

they mutate the live summary only after durable meta says B.

Browser/page reopen semantics historically used the newest current session. Keep that

deterministic choice rather than manufacturing a third session. Safety-sensitive

callers (orphan retirement) opt into requireUnique above.

## `sessionDurableModifiedAt`

Filesystem time of the newest durable mutation belonging to a session.

Session event timestamps describe when an action happened, not when it finally reached
disk. A five-minute MCP call therefore appends today with a `startedAt` from five minutes
ago. Stale/orphan cleanup must not look only at that semantic clock and immediately retire
work that was just written. The max mtime of the three mutable session projections is the
durable inactivity clock it needs.

A session can legitimately predate messages.json or have no structured events yet.

## `reopenSession`

Marks a session live again.

Closing a ChatGPT tab ends its session, and reopening the same conversation
continues it — deliberately, so a chat is one history rather than a fragment per
visit. Without this the reopened session kept the `endedAt` from the close, and
everything after it was appended to a session the UI still drew as finished.

Nothing about automatic compaction is reset here. Reopening a stale chat cannot fire

it — that takes a turn running in the page right now — and `autoCompactTriggeredAt`

is a fact about this chat that a reopen must not forget, or every reopen would hand

the same conversation another automatic compaction.

## `setSessionOrigin`

Records that this app opened the chat, and names the session accordingly.

One write rather than a rename followed by a stamp, because the two are the same
fact: the origin is where the name came from, and a session that carried one without
the other would either show the bootstrap prompt as its name or claim a role the
name contradicts.

## `detachSessionConversation`

Detaches the durable session from its current ChatGPT frontend while preserving chatIds.

Managed workstreams own their recorder session independently of browser conversation ids.
Historical sessions created before that invariant may still carry a current conversation
attachment; clear only that attachment in place, preserving the full event history and
conversation lineage as metadata.

## `staged`

Ownership migration is not new model/session activity; preserve ordering.

## `noteSessionConversationLineage`

Records one browser conversation in a durable session's lineage without making it the
session's owner/current identity.

Workstream recorder sessions are conversation-neutral. This is metadata only, useful for
history/debugging after a replacement frontend is gone.

## `staged`

Metadata attachment is not new model/session work; preserve ordering.

## `rebindSession`

Attaches this durable session to a different ChatGPT conversation.

The single canonical session-transfer primitive: Compact & Resume does not create a
second session and copy state into it, it moves the one session's frontend from chat A
to chat B. Everything the session owns — its recorded history, its title, its origin, its
handoffs, and by extension the workspace and swarm binding keyed off it — follows for
free, precisely because none of it was ever keyed on the ChatGPT conversation.

`contextTokens` is the one figure that resets, and it is not an exception to that rule:
it measures what the *attached chat* is carrying, and chat B is carrying only the
handoff. `estimatedTokens` keeps counting the session's whole life.

Refuses rather than guesses when the session is not attached where the caller thinks it
is. That check is what makes the commit safe to retry and impossible to apply twice.

## Commit on success, never before

The move is staged on a *clone* and only published into the live summary once the durable
write has actually landed. Mutating the live summary first and writing afterwards looked
equivalent and was not: a failed `writeMeta` returned false while memory already said
chat B, and the next scheduled flush then wrote that state to disk anyway — so a commit
that reported failure completed itself a second later. The requirement is absolute in the
other direction: a failed A→B commit leaves the session attached to A, in memory and on
disk alike. Publishing is a field-by-field copy into the existing object, because callers
hold that reference.

Same rule as createSession: once a mutation may attach B, no pre-existing cached miss for

B is authoritative. Clearing it early is safe even if the move later refuses or fails.

Browser conversation ids are UUID-like or WEB:<uuid>. A handful of store unit tests deliberately

use short symbolic ids and reuse them across retained temp sessions; ownership safety

applies to the real identity domain rather than manufacturing a test-only collision.

## `staged`

A session whose chat was closed during the handover is live again the moment its new

chat is attached; leaving `endedAt` set would draw a visibly growing session as over.

## `rebindSession`

Past this point nothing can fail: the durable record already says chat B.

## `ensureCommittedResumeHandoff`

Repairs successful-resume provenance after recovery proves the A→B session move already landed.

Normal continuation commit writes this id atomically inside {@link rebindSession}. A crash can
leave the continuation WAL in `committing` after that metadata write, and older builds could
move the session before this field existed. In either case, the durable continuation's handoff
id plus the session already being attached to B authorises this one-field repair. Any other
current attachment is refused rather than inferred.

## `staged`

This is recovery of an already-landed semantic move, not new user/session activity.

Preserve the original recency rather than making an app restart reorder old sessions.

## `writeAsset`

----------------------------------------------------------------- assets

Stores a binary beside the log and returns a reference.

Content-addressed, so a screenshot taken twice costs one file. This is the whole
reason the log stays readable: a 300 KB PNG never becomes a 400 KB base64 string
inside a line that a summary pass then has to skip over.

## `directoryFileBytes`

A concurrent delete simply removes it from the durable total.

## `writeOverflowText`

Stores text too long to sit inline, and returns the reference to put in the event.

Content-addressed like any other asset, so a command run twice with the same enormous
output costs one file. Returns null only when the text is beyond even this — at which
point the event says so rather than pretending the record is complete.

## `readOverflowText`

Reads back text spilled by writeOverflowText.

## `saveHandoff`

--------------------------------------------------------------- handoffs

## `latestHandoff`

The newest handoff across every session — what a fresh chat asks for by default.

Deliberately over every session rather than the capped UI list: the point of "the last
handoff" is that it is the last one, and "unless you happen to have more than two
hundred sessions" is not a property worth shipping.

## `pruneSessions`

------------------------------------------------------------------ prune

Deletes sessions older than the retention window.

A session that holds the newest handoff is kept regardless: deleting the thing a
fresh conversation is about to resume from would be the one unrecoverable mistake
this store can make.

Retention is a completeness contract, not a UI query. Reuse the uncapped process-lifetime

catalog so an arbitrary `readdir()` prefix can never make session 5,001 immortal.
