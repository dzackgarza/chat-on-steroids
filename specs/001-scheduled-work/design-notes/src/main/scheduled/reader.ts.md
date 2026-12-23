# Design notes: `src/main/scheduled/reader.ts`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `(file)`

The one reader of ChatGPT's server records for scheduled work.

Each read is a `fetch` that a page of the ChatGPT origin makes with the signed-in session.
The session token stays in that page. Full conversation reads share one queue and obey the
wait time that ChatGPT gives with a 429 (docs/chatgpt-backend-api.md, "History-detail
budget").

## `Read`

ChatGPT refused the read with status 429. `limits` holds each header of the answer whose
name has `retry`, `rate` or `limit` in it. It is null when the app made no request, because
an earlier answer said to wait until `retryAt`.

## `READER_URL`

A small page of the ChatGPT origin. It holds no conversation.

## `READER_IDLE_MS`

The reader's page closes after this long with no read, so an idle app holds no tab.

## `READ_WAIT_MS`

A read that has no answer after this long ends; the reader then opens a new page.

## `historyReadsBlockedUntil`

Full conversation reads have one budget for the account. The app's reader and each ChatGPT
page use it. This is the one record of when ChatGPT permits the next full read.

## `holdHistoryReads`

A ChatGPT page got status 429 on its own read of a conversation.

## `WAIT_WITHOUT_RETRY_AFTER_MS`

The wait after a 429 that has no `Retry-After` header. Each live 429 until 2026-11-25 had one.

## `retryTime`

When a 429 with these headers permits the next request.

## `LIMIT_HEADER`

The headers of an answer that say how ChatGPT limits the request.

## `inPage`

Runs `body` in the reader's page. `body` is the source of an async function
`(call, args) => value`. `call(path, init)` makes one request to `/backend-api/` and returns
its parsed JSON; any status other than 200 ends the read with that status.

The page gave no answer: it was closed or it does not run scripts. The next read opens a new one.

## `historyRead`

Full conversation reads: one at a time, and none before the time ChatGPT asked to wait.

## `messageExists`

Whether ChatGPT's record of a conversation has a message with this identifier.

## `streamStatus`

Whether ChatGPT's server is generating in a conversation. An unknown id reads COMPLETE.

## `conversationFacts`

Title, times and the async status of up to ten conversations. Not under the history budget.

## `conversationsSince`

Conversations that ChatGPT made at or after `since`. Not under the history budget.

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

## `sendLimit`

Whether ChatGPT blocks sends for this account now, and until when.

## `archiveConversation`

Archives one conversation in ChatGPT. The conversation and its record stay.
