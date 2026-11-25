# Scheduled work: the states of ChatGPT, the browser and the host

This file is the list of external states that scheduled work handles
(`src/main/scheduled`). Each row has the date of a live observation. A state with no live
observation has no handling of its own: the run records the raw facts as `unknown_state` and
tries again in its window. When that occurs, add a row here with the date and the facts, and
then add the handling.

The interface of ChatGPT that these rows name is in
[chatgpt-backend-api.md](./chatgpt-backend-api.md). OpenAI publishes no specification of it.
Each claim is true for its date only.

## Where each fact of a run comes from

| Fact | Source | Rank |
| --- | --- | --- |
| The occurrence is due | The system timer signal | app record |
| The message was accepted | The answer `200 text/event-stream` to the page's `POST /backend-api/f/conversation` | network exchange |
| The conversation and the message | `GET /backend-api/conversation/{id}/messages/{message id}/existence` answers `present` | server record |
| The model works | A connector call claims the workstream of the run | app record |
| The turn ended, and how | `GET .../stream_status` answers `COMPLETE`; one full read gives `end_turn` and `finish_details` | server record |
| Why a send did not start | A row of the tables below, with the status or code | as given |

Page structure and page text decide no row. The selector library
(`extension/chatgpt-dom.js`) finds and operates controls.

## The send of a message

| State | Seen | How the app knows | Result for the run |
| --- | --- | --- | --- |
| The server accepted the send request | 2026-11-25 | Status 200, content type `text/event-stream` | `sent`, after the existence call confirms the message |
| The server refused the request with a status that is not 200 | not seen | Status and `detail.code` | `unknown_state` with the status and the body |
| The server refused the message inside a 200 answer | 2026-11-19 (code `conversation_too_large`) | `error_code` in the event stream after it ends | Same chat and the too-long code: `rejected`, then a hand-over. Other codes: `unknown_state` |
| The request names a model or effort that the task does not permit | 2026-11-25 (caused on purpose) | The request body, read before the request leaves | The app stops the request. `waiting`, `wrong_setting_in_request` |
| The request has a different text from the run | not seen | SHA-256 digest of `messages[0].content.parts` | The app stops the request. `unknown_state` |
| The send control was used and the page sent no request | 2026-09 | No request in 30 seconds; the page is alive | `waiting`, `no_send_request` |
| The page or the browser was lost after the send control was used | 2026-11-25 (caused on purpose) | The browser reports that the page is gone | `unresolved`; ChatGPT's records decide: `sent` or `waiting` |
| The page route shows a temporary name, then the conversation | 2026-11-25 | Route change | The route names the candidate; the existence call confirms it |

## The page before the send

| State | Seen | How the app knows | Result for the run |
| --- | --- | --- | --- |
| The browser does not answer or cannot open a window | 2026-11-24 | The debugging port gives no answer | `waiting`, `browser_not_reachable` |
| ChatGPT shows a verification page | 2026-11-24 | Document status 403 or the header `cf-mitigated`; the title "Just a moment..." when the prompt box does not come | `waiting`, `verification_page` |
| The prompt box does not become ready | 2026-11-24 | No prompt box in 150 seconds | `waiting`, `prompt_box_not_ready` |
| A usage limit blocks sends until a published time | 2026-09-26 | `blocked_features` in the answer to the page's own `POST /backend-api/conversation/init` | `waiting`, `usage_limit`; no window is opened before that time |
| The prompt box holds text that the app did not type | 2026-09 | Text length above zero; its digest is not a digest of a message that the app typed | `waiting`, `foreign_draft`. The text stays. |
| The prompt box holds a message that the app typed and did not send | not seen | The digest of the text, with no whitespace, is a draft digest of a run | The app removes it and continues |
| The power control does not offer the position of the task | 2026-11-24 | `setPower` answers the positions that it saw | `waiting`, `setting_not_offered` |
| ChatGPT refuses the page's read of the conversation with the too-long code | 2026-11-19 | Status 413 and `conversation_length_exceeds_limit` on the page's own read | Same chat: `rejected`, then a hand-over |
| The browser is not signed in to ChatGPT | not seen | — | `unknown_state` |
| ChatGPT shows a capacity or outage page | not seen | — | `unknown_state` |

## After the send

| State | Seen | How the app knows | Result for the run |
| --- | --- | --- | --- |
| The turn runs with no page attached | 2026-11-25 | Stream status `IS_STREAMING` | `sent` or `working` stays |
| The turn ended normally | 2026-11-25 | `finish_details.type` is `stop`, or `end_turn` is true | `finished`, `completed` |
| ChatGPT ended the turn early | 2026-08 | `finish_details.type` is `interrupted` or `max_tokens` | `finished`, `stopped_early` |
| The server does not generate and the record has no end of the turn | not seen | Two reads one interval apart with the same record | `finished`, `stopped_early`, code `no_end_of_turn` |
| The record has an error message | not seen | A message of the type `system_error` | `finished`, `error`, with its name |
| A read of ChatGPT's records is rate-limited | 2026-11-25 | Status 429 and the wait time | The read waits for that time. No change of status. |
| The same chat generates when an occurrence is due | 2026-11-22 | Stream status `IS_STREAMING`, with the last change and the async status | `waiting`, `chat_generating` |

## The host and the app

| State | Seen | How the app knows | Result |
| --- | --- | --- | --- |
| The app cannot write its records | 2026-11-24 | The write of the run record fails | No run starts. The timer call answers status 507 and the timer log has the line. |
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
