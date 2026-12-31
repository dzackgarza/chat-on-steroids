# Scheduled work: the states of ChatGPT, the browser and the host

This file is the list of external states that scheduled work handles. The Rust service
(`service/src/chat/send/schedule`) owns the schedules, the occurrences, the driven tasks and their
sends. It sends through the private API and opens no page. The rows about a page, a tab, a browser or
the reader page apply only to the one-shots that the `agents` tool of the desktop app starts
(`src/main/scheduled`). Each row has the date of a live observation. A state with no live
observation has no handling of its own: the run records the raw facts as `unknown_state` and
tries again in its window. When that occurs, add a row here with the date and the facts, and
then add the handling.

The interface of ChatGPT that these rows name is in
[chatgpt-backend-api.md](./chatgpt-backend-api.md). OpenAI publishes no specification of it.
Each claim is true for its date only.

**2026-11-30 correction:** this is a catalogue of observed provider states,
not authority for an invocation's lifetime. Apply the [execution contract](workstream-execution-contract.md).
Any legacy row saying that a failed turn finishes a run or that exhaustion starts
another scheduled run is superseded: record the failed attempt and recover the
same invocation, including deep recovery. A start window only bounds initial
delivery. A healthy end, explicit owner stop and interrupted accepted execution
are distinct, and connector activity is supplementary evidence, not proof of
substantive progress. Keep the original dates and observed facts.

## What a run of the service does with an answer

| Fact | Result for the run |
| --- | --- |
| The answer stream of the send names the conversation and the message | `sent` |
| The first connector call of the execution of the run | `working` |
| The request ended with no answer that decides the acceptance | `unresolved`. ChatGPT's records decide it. The run sends nothing before that |
| The service stopped before the request left | `waiting`, `app_restarted`; the same run sends in its window |
| Status 429, or a send hold of the account | `waiting`, `usage_limit` |
| Two confirmed delivery failures of the chat with no accepted message after them ([014, FR-03](../specs/014-typed-evidence/spec.md#functional-requirements)) | `waiting`, `recovery_exhausted`; the run makes no request |
| `conversation_too_large`, `conversation_length_exceeds_limit`, or status 413 with the latter code on a read of the conversation | `waiting` with `handOver`: the same run sends the [bootstrap](../specs/001-scheduled-work/data-model.md#message-of-a-run) one time into a new conversation, and the held claim of its execution is released. The task moves to the new conversation when ChatGPT names it. |
| The same code for that first message of the new conversation | `unresolved` with the turn result `too_long`. No second message is sent, the task keeps its conversation, and the run stays open until it is stopped |
| Another refusal | `waiting`, `unknown_state` with the status and the code; the next try is in the next minute |
| The execution is paused | `execution_paused`; the run goes on after a resume |
| The execution is stopped, or its owner stops the run | No further send |

## Where each fact of a run comes from

| Fact | Source | Rank |
| --- | --- | --- |
| The occurrence is due | The system timer signal | app record |
| The message was accepted | The answer `200 text/event-stream` to the page's `POST /backend-api/f/conversation` | network exchange |
| The conversation and the message | `GET /backend-api/conversation/{id}/messages/{message id}/existence` answers `present` | server record |
| The model replied | The first visible assistant message in the answer stream of the send request (`delta_encoding` events, read through the browser's debugging interface) | network exchange |
| The model works with the connector | A connector call claims the workstream of the run | app record |
| The turn ended, and how | `GET .../stream_status` answers `COMPLETE`; one full read gives `end_turn` and `finish_details` | server record |
| Why a send did not start | A row of the tables below, with the status or code | as given |

A [temporary run](../specs/001-scheduled-work/spec.md#temporary-runs) has no readable record on
ChatGPT's server. Its acceptance and conversation come from the answer stream, or its acceptance from a
connector claim of its workstream. Its end and its answer come from the stream. No existence call or
full read decides it.

Page structure and page text decide no row. The selector library
(`extension/chatgpt-dom.js`) finds and operates controls.

## The send of a message

| State | Seen | How the app knows | Result for the run |
| --- | --- | --- | --- |
| The server accepted the send request | 2026-11-25 | Status 200, content type `text/event-stream` | `sent`, after the existence call confirms the message |
| The server refused the request with a status that is not 200 | 2026-11-25 (413, `detail.code` `conversation_too_large`, in a Pro conversation of 7.4 MB) | Status and `detail.code` | The too-long code: deep recovery in the same run. Other codes: `unknown_state` with the status and the body |
| The server refused the request with status 400 and the text body `Exceeded maximum HTTP header buffer size of 100KB` | 2026-11-26 00:10 to 00:18 (a carry-over drive into a new chat: 9 tries in a row, then the 10th try was accepted with no change by the app; the browser's chatgpt.com cookies were 11.8 KB at 01:10; the cause is not established) | Status and body | `waiting`, `unknown_state`; the app tries again each minute. The run record has the count, total size and six largest headers of the request (`headers`, names and sizes, no values) |
| ChatGPT's page leaves a local-storage key `codex.dictation-history:[...]:pending-binding:local-chatgpt:<id>` behind (seen 2026-11-26: 204 keys of about 200 characters) | 2026-11-26 | Count and characters of the key names, read in the reader page | The desktop app removes these keys in the reader page each minute. The sentinel turnstile token carries every key name of chatgpt.com local storage (an empty profile: 1.2 KB; with 200 such keys: 73.5 KB; one value of 170,000 characters: 1.7 KB), so these keys made the send requests too large. |
| The sentinel turnstile token of the send request is oversized | 2026-11-26 (00:10 first refusals; from 04:00 more than 150 refused sends an hour; the token grew from 77 KB to 81 KB in the app's browser, while a browser with an empty profile and the same session sent a token of 1.3 KB) | Length of the header `openai-sentinel-turnstile-token` at the send gate, above 16,000 characters | The gate stops the request, clears chatgpt.com local storage, session storage and IndexedDB in the page (not the cookies), and the run waits with `oversized_sentinel_token`; the next try sends with a small token. On 2026-11-26 19:17 a clear of that storage (259 keys, 6 databases) brought the token to 1.7 to 2.1 KB and the sends were accepted again. |
| The server refused the message inside a 200 answer | 2026-11-19 (code `conversation_too_large`) | `error_code` in the event stream after it ends | Temporary run, each code: [case 3](../specs/001-scheduled-work/spec.md#result-of-each-interrupted-temporary-run) with the conversation identity, case 1 without it. Same chat: the too-long code gives deep recovery in the same run; other codes give `unknown_state` |
| ChatGPT does not give a Personalized Temporary Chat, or the request of a temporary run does not have the two Temporary Chat fields | not seen (a check of the app before the send) | The Temporary Chat choice on the page; `history_and_training_disabled` and `temporary_chat_requests_personalization`, read before the request leaves | Nothing is sent. `waiting`, `temporary_chat_unavailable` |
| The request names a model or effort that the task does not permit | 2026-11-25 (caused on purpose) | The request body, read before the request leaves | The app stops the request. `waiting`, `wrong_setting_in_request` |
| The request has a different text from the run | 2026-11-25 (each message with Markdown, before the decode) | SHA-256 digest of `messages[0].content.parts` after the decode of the composer's Markdown (below), against the digest of the message; both without trailing whitespace | The app stops the request. `waiting`, `different_text_in_request`; the page path of the present implementation keeps the first difference and the sent text in the run record |
| ChatGPT accepted the message of a temporary run | 2026-12-08 | `history_and_training_disabled` and `temporary_chat_requests_personalization` were true in the request; status 200; the stream names the conversation | `sent` |
| ChatGPT refuses a continuation in a Temporary Chat that carries `temporary_chat_requests_personalization` | 2026-12-12 | Status 422; the validation error names the field. Without the field: status 200 in the same conversation | The continuation omits the field |
| The send control was used and the page sent no request | 2026-09 | No request in 30 seconds; the page is alive | `waiting`, `no_send_request` |
| The page or the browser was lost after the send control was used | 2026-11-25 (caused on purpose) | The browser reports that the page is gone | `unresolved`; ChatGPT's records decide: `sent` or `waiting` |
| The page route shows a temporary name, then the conversation | 2026-11-25 | Route change | The route names the candidate; the existence call confirms it |

The composer does not send the text that the app puts into it. It sends a Markdown
serialization of that text (seen 2026-11-25): it escapes Markdown punctuation with a backslash
(`# ` → `\# `, `1. ` → `1\. `, each backtick, `.txt` → `\.txt`), it makes each URL a link
`[url](url)` and escapes a parenthesis before it, and it drops the last newline. The model gets
the serialized text. `src/main/scheduled/composer.ts` decodes it for the gate and for the match of
a first message in ChatGPT's records: a backslash before ASCII punctuation is removed, and a link
whose label is its URL becomes the URL. When ChatGPT changes the serialization, the gate refuses
with `different_text_in_request`, and the sent text in the run record shows the change.

The bridge (worker launches of the `agents` tool, controller sends) and the run machine (rack
runs, drives) take turns with the browser: a try waits with `bridge_command_in_progress` while a
bridge command holds a tab, and the bridge opens no command tab while a try is in progress (a tab
held with purpose `run`; a page kept between drives has purpose `kept`). On 2026-11-26 the two
ran at once: the run machine opened a new window each minute while a worker launch typed its
brief, the new-chat draft is shared across tabs, and 14 worker launches since 11-24 ended with
"The page redeemed this command but its delivery receipt did not reach the app by the deadline",
with the brief left in the composer.

A worker launch of the `agents` tool opens a marked page (`/?clf=<command>`), and that page
redeems the command, sends the brief, and sends the delivery receipt that names the new chat. The
service worker re-offers a young command to its page on each sweep. A page that is busy loading
ChatGPT can take more than the 3 s of the ping to answer; on 2026-11-27 such a page was injected a
second time and then reloaded in the middle of its bootstrap (02:41:37), its new document could not
redeem the command, and the 90 s deadline failed the worker ("The page redeemed this command but its
delivery receipt did not reach the app by the deadline"). A page that does not answer the ping in
time is left alone; only a page with no live recorder is injected or reloaded.

## The page before the send

| State | Seen | How the app knows | Result for the run |
| --- | --- | --- | --- |
| The browser does not answer or cannot open a window | 2026-11-24 | The debugging port gives no answer | `waiting`, `browser_not_reachable` |
| ChatGPT shows a verification page | 2026-11-24; 2026-11-26 from about 09:00 on most page loads (the hourly runs: 46 and 52 tries) | Document status 403 or the header `cf-mitigated`; the title "Just a moment..." when the prompt box does not come | The try keeps the page open for up to 45 s so that Cloudflare's challenge can finish (`challenge_shown`), and goes on when a later chatgpt.com document has status 200 and no `cf-mitigated` (`challenge_passed`). Otherwise `waiting`, `verification_page`, with the later documents in the run record. A try that closed the page at once never let the challenge finish, so each try was challenged again. |
| The prompt box does not become ready | 2026-11-24 | No prompt box in 150 seconds | `waiting`, `prompt_box_not_ready` |
| The page of the try goes away, or does not answer, before the send control is used | 2026-11-25 (a conversation of about 22 hours: the page went away two times, 9 and 24 seconds after it opened, and one time a call to it had no answer for more than five minutes) | The browser reports that the target detached, was destroyed or crashed; or a call to the page has no answer in 120 seconds | `waiting`, `page_lost`, with the step at which it occurred. Each call to a page has a bound of 120 seconds. |
| A usage limit blocks sends until a published time | 2026-09-26 | `blocked_features` in the answer to the page's own `POST /backend-api/conversation/init` | `waiting`, `usage_limit`; no window is opened before that time |
| The prompt box holds text when the try starts | 2026-09; 2026-11-26 (the page's own stall restart typed "Continue" in the OpenMath chat, and worker briefs of the `agents` tool stayed in the new-chat composer: 2903 characters at 12:05, 1649 at 22:52) | Text length above zero | The app overwrites it and continues. The stage `stuck_draft_overwritten` records its length and its first 160 characters. Only the app types into these pages, so a stuck draft is either the trace of an earlier failure of the app that did not clear its own text (find that failure from the recorded start of the text), or the text of an earlier new-chat send that ChatGPT kept: ChatGPT stores the new-chat draft in IndexedDB `codex-browser-host`, record `codex.browser.persistedAtomState`, atom `chatgpt-conversation-prompt-drafts-v2`, and on 2026-11-26 23:53 and 2026-11-27 05:01 it kept the sent text of a run (9,697 and 11,097 characters) there after the send was accepted and confirmed, with the page open about 10 s after the send; the next new-chat run overwrote it. |
| The address `https://chatgpt.com/` opens a Dot, with a path that starts with `/dots/`, in place of a new chat | 2026-12-23 | The page path | The app types nothing and sends nothing there. For a new ordinary chat it uses the control "New chat" and looks again. When the Dot stays: `waiting`, `prompt_box_not_ready` |
| The power control does not offer the position of the task | 2026-11-24 | `setPower` answers the positions that it saw, and the position of the task is not one of them | `waiting`, `setting_not_offered` |
| The power control does not open | 2026-11-25 (a same-chat send into a long conversation; the page was busy) | `setPower` answers `picker-missing` or `menu-missing` and saw no position | `waiting`, `power_control_not_ready`. `setPower` asks the control to open again each 3 seconds, 7 times. |
| ChatGPT refuses the page's read of the conversation with the too-long code | 2026-11-19 | Status 413 and `conversation_length_exceeds_limit` on the page's own read | Same chat: deep recovery in the same run |
| The conversation of a same-chat task is deleted | 2026-12-04 (disposable chats; [chatgpt-backend-api.md](./chatgpt-backend-api.md), "Server responses of 2026-12-04") | `GET /backend-api/conversation/{id}` answers 404 with `detail.code` `conversation_deleted` | No accepted message: `waiting`, `unknown_state` with the status and the code, and `not_sent` when the window ends. No replacement starts. Accepted run: deep recovery in the same run. |
| The page of the same chat shows a lost turn as generating, so the send control does not come | 2026-11-25 (the OpenMath chat, after the lost turn of 10:32) | The same-chat check found the stream stale; after typing, the send control is not ready in 20 seconds and `CLF_DOM.generating()` is true | No try starts while the stream status is `IS_STREAMING`. An occurrence is `skipped` when the turn belongs to an earlier invocation of the same task. For another turn: `waiting`, `chat_generating`. |
| A read for the result of a turn and a same-chat send wait for the same read limit | 2026-11-25 (the result read of the 13:01 run took the budget each time it came back, from 13:05 to 13:12; the same-chat send waited each minute) | A same-chat run waits with `history_rate_limited` | The send reads first: result reads wait while a send waits, and the send tries again one second after the time that ChatGPT gave, not at the next minute. |
| ChatGPT limits full reads of conversations, and the page cannot load the conversation | 2026-11-25 and 2026-11-27 | Status 429 on the page's own read, with `Retry-After` (7 to 42 seconds seen), the same number in `X-OAI-History-Initial-Retry-After`, and `X-OAI-History-Detail-Rate-Limited: 1`; on 2026-11-27 a reloaded page rendered a temporary history-loading error with no transcript | Same chat: `waiting`, `history_rate_limited`. Before that time the app opens no conversation page and its reader makes no full read. The limit is per account: every full load of any conversation counts, from any page of the managed browser. On 2026-11-27 from 00:06 the page of another chat (a Pro turn that showed as generating) loaded its whole conversation every 30 s for the extension's own stall check, and each same-chat try of the OpenMath orchestrator met 429. The extension makes no full read now: the page's stall check takes the last tool call from the app's connector records (`toolClock` of the live poll). The live check `page-history-reads` fails on any full load that a script of the extension starts. |
| The browser is not signed in to ChatGPT | not seen | — | `unknown_state` |
| ChatGPT shows a capacity or outage page | not seen | — | `unknown_state` |

## After the send

| State | Seen | How the app knows | Result for the run |
| --- | --- | --- | --- |
| Temporary stream resumes without progress | 2026-12-14 | Repeated 200 streams ended without advancing the event offset at 67 and 98. | Count empty streams against the same consecutive failure budget as connection errors. Only new events reset it. Exhaustion leaves observation unresolved and retains ownership. |
| Temporary stream is unavailable for resume | 2026-12-15 | An accepted stream lost observation and its resume returned 404 or 410. Connector calls continued afterward. | End the resume attempts, keep the original claim, and reconcile the original turn. A status flag alone cannot supply an answer or authorize another send. |
| The turn runs with no page attached | 2026-11-25 | Stream status `IS_STREAMING` | `sent` or `working` stays |
| A stop of the turn was requested | 2026-11-25 (an hourly run whose try page was left open by a restart of the app during its first-reply wait; 0 connector calls; who requested the stop is not established) | Stream status `IS_STOP_REQUESTED` | Not generating: the tracker reads the record as for an ended turn |
| The turn ended normally | 2026-11-25 | `finish_details.type` is `stop`, or `end_turn` is true | `finished`, `completed` |
| ChatGPT ended the turn early | 2026-08; 2026-12-23 (Instant temporary turns: one stream that ended with `stop`, and one that a stop request ended with `interrupted` and the reason `client_stopped`) | `finish_details.type` is `interrupted` or `max_tokens`. A stream gives it in one event with three operations: `replace` of `/message/status`, `replace` of `/message/end_turn`, and `append` to `/message/metadata` of an object that holds `finish_details` and `is_complete` | The attempt result is `stopped_early`. A failed turn recovers in the same run (FR-014). After an owner stop or an earlier `done`, the run is `finished` and no recovery follows. |
| ChatGPT says that the turn streams, but its record has not changed for longer than ChatGPT's own page waits (10 minutes; 20 for a Pro model) | 2026-11-25 (the OpenMath chat: the turn stopped at a tool result at 10:32; `IS_STREAMING` and `async_status` 3 for more than two hours; no connector call after 10:31) | Stream status `IS_STREAMING`, and `update_time` of the batch call older than that limit. ChatGPT's page reports such a turn as lost ("Message delivery timed out") | No change of status. An old record does not show that the turn ended (see the live turn of 2026-11-27 below); it can only start a check of a higher source. Same chat: the next occurrence is `skipped` when this turn belongs to an earlier invocation of the same task. For another turn it waits with `chat_generating` and the two facts. |
| The server does not generate and the record has no end of the turn | 2026-11-25 (see the row above) | Two reads one interval apart with the same record | The attempt result is `stopped_early`, code `no_end_of_turn`. The same run recovers (FR-014). |
| The record has an error message | not seen | A message of the type `system_error` | The attempt result is `error`, with its name. The same run recovers (FR-014). |
| A later message was sent to the conversation of the run (a driven task sends its next drive a few seconds after a turn ends) | 2026-11-25 (the OpenMath chat: three drives `working` at once) | A later run of the same conversation has a `sentAt` | The turn of the run ended: the tracker does not read the stream status (it belongs to the later turn) and reads the record up to the later message; a last message with no end of turn is `stopped_early`, `no_end_of_turn` |
| A drive of a driven task meets a turn that the records call lost, in its page | 2026-11-26 (the OpenMath chat: record frozen at 06:59:45; ChatGPT's page ended the turn only at 07:41 after a wait of 10 minutes, and the send then got status 500 from the server); 2026-11-27 (the OpenMath chat: a live Extra High turn kept its record unchanged from 03:19:42 to 03:30:50 while it thought, `IS_STREAMING` and `async_status` 3; the records called it lost at 03:30:01) | Stream status and the record before the try; `CLF_DOM.generating()` in the page | No try starts while the stream status is `IS_STREAMING`: `waiting`, `chat_generating`. The app never uses the Stop control on this evidence, because a turn that thinks for more than 10 minutes looks the same in the records. |
| A full read of ChatGPT's record is rate-limited when the turn ended | 2026-11-25 | Status 429 with the same three headers (28 seconds seen) | No change of status. The run record gets one line with the headers. The tracker asks again at its next interval after that time. The report shows the line. |
| Another read for the end of the turn gives no answer | not seen | The kind of the failure: the reader page, the session, the status and body | No change of status. The run record gets one line when the kind changes, and the report shows it. |
| The same chat generates when an occurrence is due | 2026-11-22; live check `same-chat-busy` 2026-11-25 | Stream status `IS_STREAMING`. The last change of the record is a recorded fact, not a condition. | The turn belongs to an earlier invocation of the same task: `skipped`. Another turn: `waiting`, `chat_generating` |

### The turn of a temporary run

The [specification](../specs/001-scheduled-work/spec.md#result-of-each-interrupted-temporary-run) owns
the four cases.

| State | Seen | How the app knows | Result for the run |
| --- | --- | --- | --- |
| The turn ended normally | 2026-12-08 | `message_stream_complete` in the stream, and the final answer is saved | `finished`, `completed` |
| A history read of the Temporary Chat has no body | 2026-12-05 | Status 404, `conversation_inaccessible` | No change of status. The app makes no such read for a temporary run. |
| `stream_status` after the end of the turn | 2026-12-06 | Status 200, `COMPLETE` | Case 4, third fact, only after the live check of the first three facts below |
| `stream_status` while the turn runs with no observer | 2026-12-23 (V35, two Instant turns, one with a restart of the app: 11 successful reads before the last connector call, one about every 32 s; three more Instant turns gave the same value once each) | Status 200, `IS_STREAMING`, between two connector calls of the workstream | `sent` or `working` stays |
| The turn continues after its observer is lost | 2026-12-23 (V35, two Instant turns: each made all four connector calls of its prompt, the last one 207 s after acceptance; in the second turn the app restarted 3 s after acceptance) | Connector calls of the workstream after the stream was lost and could not be resumed | `sent` or `working` stays. No observed turn stopped because its observer was lost. This does not show that a turn always continues, and no turn of a higher power was observed |
| `COMPLETE` before the end of the turn | not seen (2026-12-23, V35, two Instant turns: `COMPLETE` was first read 17 s and 24 s after the last connector call, and never between two calls) | — | Not established. The exact end of a turn with no observer is not visible, so the reads do not exclude a `COMPLETE` between the last call and the end. `COMPLETE` ends no run |
| The worker calls `done` after the observer is lost | 2026-12-23 (V37, one Instant turn: the observer was lost 35 s after acceptance, and `done` arrived 23 s later) | `done` of the workstream while no stream is observed or resumed | `finished`, `unknown_result`, `temporary_result_unavailable` |
| The worker calls `done` while its stream is observed | 2026-12-23 (V37, one Instant turn, then a stop request) | `done` of the workstream, then the end of the stream | `working` stays until the stream ends. Then `finished` with the result of the stream, `stopped_early`, `interrupted` |
| A stop reached ChatGPT before the first answer text | 2026-12-24, one Instant turn; the stop was sent about 1 s after acceptance and answered 200 | The stored conversation has our user message as `current_node`, `async_status` 4 and no assistant message, unchanged more than 5 minutes later | After an acknowledged stop of that operation: `stopped`, no answer. Without one: the turn stays unconfirmed. |
| The worker sends no `done` | 2026-12-23 (V37, two Instant turns with the same prompt, before and after a refresh of the connector: no `done` with ChatGPT's tool list of 2026-11-16, whose `workstream` tool had only `start` and `continue`; `done` arrived after the refresh) | No `done` in the workstream records | `COMPLETE` does not end the run: it stays `working`. [`AGENTS.md`](../AGENTS.md) owns the rule for ChatGPT's copy of the tool list |
| A continuation in a Temporary Chat after a restart of the app | not seen | — | Not established |
| A complete recovery of a scheduled temporary run | not seen | — | Not established |

## The host and the app

| State | Seen | How the app knows | Result |
| --- | --- | --- | --- |
| The service cannot write its records | 2026-11-24 (the desktop app) | The write of the run record fails | No run starts. The timer call answers status 507 with `RECORDS_UNAVAILABLE` and the timer log has the line. |
| The app did not run in the window of an occurrence | 2026-11-25 (caused on purpose) | The calendar has an occurrence after the last timer signal whose window ended | `missed` |
| The app restarted in a try | 2026-11-25 (caused on purpose) | A run is `sending` at start | Send control not used: `waiting`, `app_restarted`. Used: `unresolved`. |
| The system timer stopped | not seen | No timer signal for three minutes while a task is enabled | The report says that the system timer stopped |

## The power control

Read from live send requests on 2026-11-25. The model names change when ChatGPT replaces its
models. The app checks the effort, and the `-pro` ending for Pro.

| Position | `model` | `thinking_effort` |
| --- | --- | --- |
| Instant | `gpt-6-2` | none |
| Medium | `gpt-6-2-thinking` | `standard` |
| High | `gpt-6-2-thinking` | `extended` |
| Extra High | `gpt-6-2-thinking` | `max` |
| Pro | `gpt-6-pro` | none |

## Timing on the deployed host (2026-11-25)

| Stage | Time from the start of the try |
| --- | --- |
| Window opened | 1 second |
| Prompt box ready | 11 to 18 seconds |
| Power position selected | 14 to 23 seconds |
| Message typed | 15 to 24 seconds |
| Send request left the browser | 16 to 26 seconds |
| Server accepted | 20 to 29 seconds |
| `sent` recorded | 24 to 31 seconds |
| The first reply of the model (2026-11-25, 4 runs: one check on Instant, three hourly tasks on Extra High) | 5.4 to 10.0 seconds after acceptance |

A same-chat send into a long conversation (about four days of work), measured with
`just task-probe` on 2026-11-25: prompt box ready after 34 seconds, power position selected
after 52 seconds.

| Measure | Value |
| --- | --- |
| End of the turn in ChatGPT's record to `finished` in the run record, 5 runs after the change of 2026-11-25 (one wait clock for full reads) | 9 to 43 seconds |
| The same, 28 runs before that change | 1 to 197 seconds, and two runs with 564 and 1128 seconds |
