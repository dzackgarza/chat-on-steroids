# Design notes: `src/main/scheduled/reader.ts`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `(file)`

The one reader of ChatGPT's server records for scheduled work.

Each deliberate backend request runs in the app through the existing
`chatgpt-backend.ts` job owner, `chatgpt-limits.ts` session-header owner and
`chatgpt-request-pacer.ts` global queue. All callers share starts at least 30 seconds
apart and the existing durable last-start record across restarts. No backend or session
request is injected into the reader page. That page serves only origin localStorage work.

Full conversation reads retain their existing serial queue in `chatgpt-backend.ts` and
obey the wait time that ChatGPT gives with a 429 (docs/chatgpt-backend-api.md,
"History-detail budget").
ChatGPT's own page-originated requests remain outside the deliberate-request queue.

## `Read`

The type and all response transformations live in stateless `records.ts`, shared with the
private sidecar without importing an executor. When ChatGPT refuses the read with status
429, `limits` holds each answer header whose name has `retry`, `rate` or `limit` in it.
It is null when the app made no request because an earlier answer said to wait until `retryAt`.

## `READER_URL`

A small page of the ChatGPT origin. It holds no conversation.

## `READER_IDLE_MS`

The reader's page closes after this long with no localStorage operation, so an idle app
holds no reader tab.

## `READ_WAIT_MS`

A localStorage operation that has no answer after this long ends; the reader then opens a
new page. App backend jobs retain their existing 60-second fetch timeout after their turn
in the global pacing queue.

## `historyReadsBlockedUntil`

Full conversation reads have one budget for the account. The app's reader and each ChatGPT
page use it. This re-exports the backend owner's one record of when ChatGPT permits the
next reader full read. The scheduler and private sidecar share this hold. Extension jobs
retain their existing native HTTP/error outcomes while sharing the global pacing clock.

## `holdHistoryReads`

A ChatGPT page got status 429 on its own read of a conversation. The backend owner receives
the same hold through this re-export, including while an app request waits for a grant.

## `WAIT_WITHOUT_RETRY_AFTER_MS`

The wait after a 429 that has no `Retry-After` header. Each live 429 until 2026-11-25 had one.

## `retryTime`

When a 429 with these headers permits the next request.

## `LIMIT_HEADER`

The headers of an answer that say how ChatGPT limits the request. The backend response
owner collects them; the reader re-exports the same pattern for the delivery observer.

## `inPage`

Runs localStorage inspection or removal in the reader's page. It supplies no request
function, acquires no session token and issues no backend fetch.

The page gave no answer: it was closed or it does not run scripts. The next read opens a new one.

## `appRead`

Submits one job to the existing app backend owner and awaits that job's completion.
The response retains its actual status, JSON body, JSON parse error, first 600 characters
of raw body, limit headers and transport error. The reader maps those observations to
the existing `Read` variants; it never reports a missing read as an empty successful one.

The existing bounded request history includes job ID, method and trusted caller source.
It contains no response body or credentials. The existing authenticated job-result route
retains the same response the reader consumed, allowing native acceptance to identify that
response without issuing another full-history request. The public request parser's
extension allowlist is unchanged and cannot accept internal source or priority. Only
unstarted identical background GETs from internal readers can share an existing completion;
no accepted external ID is rewritten and no native history entry is duplicated.

## Full-history reads in the backend owner

Full conversation reads: one at a time, and none before the time ChatGPT asked to wait.
The existing hold is checked before enqueueing and again by the app owner immediately
before dispatch, because a real page can report a 429 while the job waits for its turn.
A held job carries the known hold time without claiming an HTTP response or adding a
request-history entry. A real 429 retains the returned headers and existing reset fallback.

## `messageExists`

Whether ChatGPT's record of a conversation has a message with this identifier.

## `streamStatus`

Whether ChatGPT's server is generating in a conversation. An unknown id reads COMPLETE.
The caller defaults to foreground and may explicitly classify a periodic read as background.

## `conversationFacts`

Title, times and the async status of up to ten conversations. Outside the full-history
hold, within the app's global request pacing.
The optional priority is carried to the same request owner. Metadata batches do not share
the completion of another pending read.

## `conversationsSince`

Conversations that ChatGPT made at or after `since`. Outside the full-history hold, within
the app's global request pacing. Each of the existing two bounded pages is a separate job.

## `firstUserMessage`

Identifier and SHA-256 digest of the first user message. A full read: budgeted.

## `turnFacts > last`

The last message on the current branch.

## `turnFactsOf`

The state of the turn that answers one message: how the branch ends, which model and effort
the answer used, and the final answer. A full read: budgeted.

`messageIds` retains the requested native user message and the following messages on the
current parent chain, stopping before the next user. It uses the same authenticated
response as the other turn facts. An absent message, or a requested message that is not a
user message, has no turn facts.

`turnFactsFrom` is re-exported from stateless `records.ts` and performs this same projection
directly on the authenticated job response.
The current parent chain is validated for missing or cyclic parents. The projection keeps
the existing final-answer, model, effort, message-count and terminal metadata semantics;
it does not construct a substitute graph or infer identities from rendered text.

## `sendLimit`

Whether ChatGPT blocks sends for this account now, and until when.

## `archiveConversation`

Archives one conversation in ChatGPT. The conversation and its record stay.
