# ChatGPT web backend API (as observed)

[chatgpt-bundle-requests.md](chatgpt-bundle-requests.md) lists the request templates (method and path) in the page's scripts (`BUNDLE`, 2026-12-04).

This file records what this project knows about the HTTP API that the chatgpt.com web page
calls. OpenAI publishes no specification for it. Everything here comes from observation and can
change without notice. Treat each claim as true only for the evidence it names.

Snapshot: **2026-11-22**, with dated additions to **2026-12-24**. Re-verify before relying on a field that matters.

## Evidence labels

| Label | Meaning |
| --- | --- |
| **LIVE** | A request sent from a signed-in chatgpt.com tab on 2026-11-22 returned this. A LIVE fact with another date names it. |
| **INTERCEPTED** | A real click in a signed-in tab sent this request. The DevTools `Fetch` domain held it and answered a fake `200`, so the server did not receive it. The request is observed; the response is not. |
| **PAGE** | The chatgpt.com page itself requested this URL (browser resource-timing entries of a live tab, 2026-11-22). |
| **REPO** | Code in this repository calls it; the cited file is the source. |
| **ARCHIVE** | A sample of 1,249 raw conversation bodies (2022-12 to 2026-11) archived by the sibling `chatgpt-web-export` tool. Field presence is a share of those files. |
| **WIRE** | The Chrome DevTools Protocol showed this request or response of a chatgpt.com page that the app drove, on 2026-11-25 (`src/main/scheduled/deliver.ts`). |
| **UI** | What a signed-in chatgpt.com page showed (controls, menus, labels, layout), read from the page through the DevTools protocol on the date given. It is page observation, not a request. |
| **BUNDLE** | The path appears as a string in the page's JavaScript bundles. This proves the name exists in the client. It does not prove the method, the body or whether the path is a backend route or a page route. |

Where a statement has no label, it is a definition or a consequence of labelled facts.

## Transport and authentication

### Direct synchronization and management (LIVE, 2026-12-13)

The scheduled Rust caller read the live sidebar with `limit=100` and
`order=updated`. Offsets 0, 100 and 200 succeeded. Offset 300 returned
HTTP 429 without `Retry-After`. The shortest interval between request starts
was 503 ms. The caller stopped before reading any bodies. This observation
establishes a refusal of a list request. The reset time and the extent of
the provider's limit are unknown.

In a separate scheduled run, the live list completed. The archived list
returned HTTP 429 at offset 200 on request 21. The shortest interval
between starts was 610 ms. The response supplied no retry or reset time.
The service recorded the failed check. It read no bodies and marked no
chats as removed.

In one disposable saved chat, the Rust service sent one new turn and one
reply. A full read confirmed each turn. The rename endpoint returned HTTP
200 and the batch read showed the new title. After archive and unarchive,
the corresponding batch reads showed the requested `is_archived` values.
Deletion without the artifact flags returned HTTP 200. The subsequent full
read returned HTTP 404.

In a separate disposable chat, a full read confirmed the outgoing message
ID and text. After selection, the full read showed the chosen node. A pin
attempt returned HTTP 429 with the ten-conversation limit. Unpin returned
HTTP 200 and the batch read showed `is_starred: false`.

The creation response and the owned-project list agreed on the project
ID and name. The project's conversation list contained the chat after the
move. The CLI refused to delete the occupied project before making a
DELETE request. After removal, the project list of conversations was
empty. Deleting the chat with both artifact flags produced
`conversation_deleted` on the next read. Deleting the empty project
returned HTTP 200. The complete owned-project list then omitted its ID.

### Direct conversation evidence (LIVE, 2026-12-12)

The Rust service on rack submitted a personalized Temporary Chat through
the private interface. The send used `history_and_training_disabled` and
`temporary_chat_requests_personalization` set to true. The stream returned
HTTP 200 and a matching final message. The canonical content matched the
requested text byte for byte. The rendered Markdown ended in a newline.
A second submission with the same operation ID and a lost status response
left one send. After exit the receipt retained the message IDs. No history
read was made for the temporary operation.

In a second personalized Temporary Chat, the upstream final message
contained only `:codex-annotation`. The stream and the message were
terminal. The canonical field contained exactly that marker. The service
reported `marker only` and no available answer. On release the receipt
retained the final message ID and dropped the content. There was one send
and no history read. The same service process had refused a missing
session and an expired session before the current account session became
available.

On an ordinary new conversation the service exited during streaming after
receiving the conversation ID. Its first conversation read after restart
returned HTTP 429 with `Retry-After: 1`. A read 5.225 seconds after the
first started returned HTTP 200. The selected branch contained the original
outgoing message and the expected answer, with request and turn IDs.
The service made one send across both processes.

On the next message in that conversation the stream included an
`input_message` event. The event type alone did not identify the outgoing
message. A stop request returned HTTP 200 while the stream remained active.
The stream subsequently ended. A conversation read supplied a reply with
`status` equal to `finished_successfully` and `finish_details.type` equal to
`interrupted`. The interruption is the evidence for a stopped turn.

The HTTP 200 stream error `conversation_too_large`, the HTTP 413 read
error `conversation_length_exceeds_limit` and the send block with
`resets_after` have separate dated observations in
[scheduled work](scheduled-work-states.md). A history read limit by itself
gives no evidence of a model quota.

### Session

- **Origin.** `https://chatgpt.com`. Every route below is relative to it. Backend routes start with
  `/backend-api/`. (PAGE, REPO)
- **Session.** `GET /api/auth/session` (cookies only) returns the session object. (LIVE)
  Its fields: `accessToken` (JWT), `expires`, `sessionToken`, `authProvider`, `user`
  (`id`, `email`, `name`, `iat`, `amr`, `acr`, `mfa`), `account` (`id`, `planType`, `structure`,
  `isDelinquent`, residency fields, workspace flags), `statsigContext` (`locale`, `userAgent`,
  `ip`, `country`, `region`, `regionCode`, `deviceId`, `adsSegmentId`), `marketingEligibility`,
  `WARNING_BANNER`. The body is about 37 KB and contains credentials. Never log it.
- **Backend calls.** Send `Authorization: Bearer <accessToken>` with `credentials: 'include'`,
  from inside a page on the chatgpt.com origin. (LIVE, REPO: `extension/background.js`,
  `scripts/chat-list.py`)
- **Calls from outside a page.** `/api/auth/session` answers 403 to scripts. A script instead
  needs the saved credentials and these headers: `Authorization`, `ChatGPT-Account-Id`, `Cookie`,
  a browser `User-Agent`, `Origin: https://chatgpt.com`, `Referer: https://chatgpt.com/`.
  (REPO: `src/main/chatgpt-limits.ts`)
  With these headers and no browser, `GET /backend-api/me` and
  `GET /backend-api/conversations?offset=0&limit=1&order=updated&is_archived=false` answered
  `200`. (LIVE, 2026-12-04; `src/main/browser-chat/transport.ts` sends them.)
- **The `User-Agent` selects the form of the stored text.** Two reads of one finished chat with
  `GET /backend-api/conversation/{id}` differed only in this header. With the browser value, the
  text parts were equal to the streamed text, byte for byte. With no value, the headings had an
  escaped number (`## 1\. Title`) and the component elements (`<AsyncImageGroup …/>`) were
  private-use markers (`U+E200` `image_group` `U+E202` …). The ids and the tree were equal. A
  comparison of a stored text with a streamed text needs the same `User-Agent` in both requests.
  (LIVE, 2026-12-23)
- **The send challenge needs the scripts of the page.** With the same headers,
  `POST /backend-api/sentinel/chat-requirements/prepare` and
  `POST /backend-api/sentinel/chat-requirements` (body `{}`) answer `200` with
  `turnstile.required: true` (a `dx` program of about 30 KB), `proofofwork.required: true`
  (`seed`, `difficulty`), `so.required: true` (`collector_dx`, `snapshot_dx`), a `prepare_token`
  or `token`, `expire_after`, `expire_at` and `persona`. (LIVE, 2026-12-04) The scripts of the
  page compute the answers. A send with no answers is not observed.
- **A headless page computes the answers; the send itself is direct.** An isolated headless
  Chromium that gets the cookies of the session file (`Network.setCookies`) and the
  `User-Agent` of the transport opens `https://chatgpt.com/` signed in. Text in the composer
  and Enter make the page call `sentinel/chat-requirements/prepare` and `finalize`,
  `conversation/init`, `f/conversation/prepare`, and then `POST /backend-api/f/conversation`
  with the headers `OpenAI-Sentinel-Chat-Requirements-Token`, `OpenAI-Sentinel-Proof-Token`,
  `OpenAI-Sentinel-Turnstile-Token` and `x-conduit-token`. When that request is stopped in the
  browser (`Fetch.failRequest`) and a script outside the browser sends the same headers with
  the same body and another message id and text, the server answers `200 text/event-stream`
  and the chat has the reply. The tokens of the new-chat page also send a follow-up: the body
  then has `conversation_id` and the `parent_message_id` of the current node. One preparation
  takes about 13 s. (LIVE, 2026-12-04: one new chat and one follow-up by a probe script, and
  the same through `POST /api/send` of the service; `src/main/browser-chat/challenge.ts`,
  `send.ts`)
- **The page ignores an Enter that comes too early.** The composer takes the text while the
  page still loads. An Enter at that time has no effect, also not later: the text stayed in the
  field for 12 s with no `f/conversation` request, until a second Enter made the request at
  once. A preparation thus repeats Enter until the request comes. (LIVE, 2026-12-24)
- **The send stream** (`delta_encoding` `v1`). Each `data:` line is `"v1"`, `[DONE]`, or one
  JSON object. Objects with `type`: `resume_conversation_token`, `message_marker`,
  `title_generation`, `server_ste_metadata`, `message_stream_complete` (the terminal event)
  and `conversation_detail_metadata`; each has `conversation_id`. An object with `v.message`
  starts a message (`p: ""`, `o: "add"` on the first). `o: "patch"` has a list of
  `{p, o, v}` steps, such as `append` on `/message/content/parts/0` and `replace` on
  `/message/status`. A later object can have the list in `v` alone, or one step as
  `{p, o, v}`. (LIVE, 2026-12-04, two short replies)
- **A stream event with no `p`, `o` or `c` takes them from the event before it.** In the stream of
  an Instant answer with a web search, the found pages came as four events. The first was
  `{p, o, v, c}` with `p` `/message/metadata/dil_v2_reasoning/appData/items/0/resources`, `o`
  `append`, and `v` an array of one object `{type, url, title, attribution, siteDomain}`
  (`type` `web_search_source`). Each of the next three had the key `v` only, again an array of
  one such object: these objects are values, not `{p, o, v}` steps. The stored conversation has
  at that path an array of the four objects, in the order of the stream. The path is on a message
  with `content_type` `thoughts`, whose stream channel is `c` 14; a `tool` message on channel 16
  started immediately before the first of these events, so the `c` of the event selects the
  message. (LIVE, 2026-12-24, one new chat, 47 data lines)
  The decoder of the page does the same: an absent `c`, `p` or `o` takes the value of the last
  event that it applied (at the start: `c` 0, `p` `""`, `o` `add`), and `v` is never taken from
  it. The last event counts, not the last step of its `patch` list, and a step of a list takes
  nothing. Thus an event with only `v` after a `patch` event is another list of steps, and after
  an `append` event it appends again. `append` joins strings, adds the items of an array to an
  array, and merges the fields of an object into an object; `add` in an array inserts at the
  index; `truncate` cuts a string or an array to the length `v`; an absent parent is made.
  (BUNDLE, 2026-12-24)
- **Drive a signed-in tab.** This project reaches the page through the Chromium DevTools
  protocol on `127.0.0.1:9222` and evaluates `fetch` in the tab. `chatgpt-web-export`
  (`src/chatgpt_web_export/cdp.py`) does the same.
- **Not part of the API.** The page also calls `ab.chatgpt.com/v1/initialize` (HTTP 204), and
  `/ces/v1/rgstr`, `/ces/v1/telemetry/intake`, `/ces/statsc/flush` for analytics. (PAGE)

## Rate limits

Two separate limits apply to ChatGPT chat. Do not mix them.

### 1. History-detail budget (HTTP 429)

- **What it limits.** Reads of a whole conversation: `GET /backend-api/conversation/{id}` and
  `GET /backend-api/conversations/{id}?num_turns=…`. (LIVE)
- **Answer.** `429` with body `{"detail":"Too many requests"}`, header `Retry-After: 50` or `51`
  (seconds), and header `X-OAI-History-Detail-Rate-Limited: 1`. (LIVE)
  `extension/content.js` records `Retry-After` of 12 to 34 s on 2026-10-11. (REPO)
  On 2026-12-04 a body read of the service (the read after a send) answered `429` with
  `Retry-After: 4`. (LIVE)
  On 2026-11-25 the answer had `Retry-After` 7, 28, 30 and 42, and a header
  `X-OAI-History-Initial-Retry-After` with the same number. (WIRE)
- **One budget for the account.** A page's own load of a conversation and a read from a
  different tab use the same budget. Three loads of one conversation in four minutes got two
  429 answers. (WIRE)
- **What it does not limit.** While both reads answered 429, these answered 200: the sidebar
  list, `stream_status`, `wham/usage`, `conversation/init`, `me`, `models`, `accounts/check`,
  `settings/user`, `pins/content`, `tbo`, `pets`, `gizmos/snorlax/sidebar`. (LIVE)
- **Cost per read.** The page's own reads of a conversation moved 663 KB (largest
  `conversation/{id}` transfer) and 2.6 MB (largest `conversations/{id}?num_turns=…` transfer).
  (PAGE)
- **The page is limited too.** When the budget is spent the page renders no turns and shows
  "Could not load this ChatGPT conversation". (REPO: `extension/content.js`)
- **Unmeasured.** The size of the budget, its refill rate, and whether failed attempts consume
  it. On 2026-11-22 it stayed exhausted across repeated attempts over many minutes (not timed).
  Honour `Retry-After`. Do not retry in a loop.
- **2026-12-24 (LIVE).** Three `GET conversation/{id}` reads in a few minutes answered `429` with
  `Retry-After` 19, 44 and 4. In the 44 s after the second answer these answered 200: `POST
  projects`, `PATCH projects/{id}`, `GET` and `DELETE gizmos/{id}`, and `GET
  files/library/recents`. The live answer of `gizmos/{id}/conversations` and `pins?item_type=`
  during a 429 is not observed: a check would spend the history budget of the account on purpose. BUNDLE: the page keeps a block with the key `history-list` for the `GET conversations` lists
  only, for the longer of 60 s and the retry time; the project chat lists and the pins do not use it.
- **2026-12-24 (LIVE).** The first page of `GET conversations` answered `429` with no
  `Retry-After`. The same request answered 200 after 71 s.
- **2026-12-24 (LIVE).** The `Retry-After` of seven `GET conversation/{id}` answers ended at the same
  second of a minute. The number of reads that one such minute permitted became smaller with use:
  at least four at 22:43 UTC, one from 22:44 to 22:51, and one at 22:55 after three minutes with no
  read. About 75 such reads came in the 47 minutes before. A read that answered 404 used the
  minute too. When the number increases again is not known.
- **2026-12-23 and 2026-12-24 (LIVE).** The scheduled synchronization read conversation bodies
  one at a time, five seconds or more apart. At this same pace the first `429` came at a
  different count each time. The time of rest before the runs was not controlled.

  | Start (UTC) | Bodies read before the first `429` | `Retry-After` |
  | --- | --- | --- |
  | 2026-12-23 16:09 | 101, no `429` | |
  | 2026-12-23 17:08 | 99 | not recorded |
  | 2026-12-24 01:39 | 61 | 11 |
  | 2026-12-24 02:58 | 47 | 3 |

  Thus the pace alone does not keep a run below the limit, and an hour without body reads did not
  restore the earlier number.

### 2. Usage limit on sending

`POST /backend-api/conversation/init` returns `blocked_features: [{name: "send", resets_after}]`
while the seat is blocked from sending. The deadline is fixed and does not slide. The page then
removes its send button. (REPO: `src/main/chatgpt-limits.ts`, `AGENTS.md`)
On 2026-10-03 the text "Too many requests" came nine times while the answer had no `send` block, and
the chats continued. This is a short limit on the rate of requests, not the usage limit. (LIVE,
commit `df614e52`)
`POST conversation/init` also returns `limits_progress: [{feature_name, remaining,
reset_after}]`. (LIVE)

### Codex usage

`GET /backend-api/wham/usage` is the usage endpoint of Codex. Its windows are limits of Codex,
not limits of ChatGPT chat. The Codex client reads `{base}/wham/usage` for its rate limits
(openai/codex `codex-rs/backend-client/src/client/rate_limit_resets.rs`,
`rate_limit_status_url`, revision `363d8bcd7`). The answer has `rate_limit.allowed`,
`rate_limit.limit_reached`, `rate_limit.primary_window` (`used_percent`, `limit_window_seconds`,
`reset_after_seconds`, `reset_at`), `rate_limit.secondary_window`, `credits`, `spend_control`,
`rate_limit_reached_type`, `rate_limit_upsell`, `rate_limit_reset_credits`. (LIVE)
On 2026-12-05 one read had the top-level keys `user_id`, `account_id`, `email`, `plan_type`
(`"prolite"`), `rate_limit`, `code_review_rate_limit`, `additional_rate_limits`,
`model_usage`, `credits`, `spend_control`, `rate_limit_reached_type`, `rate_limit_upsell`,
`promo` and `rate_limit_reset_credits`. `rate_limit.limit_reached` was `true`;
`rate_limit.primary_window` had `limit_window_seconds` 604800 (one week) and `used_percent`
100, and its `reset_at` was on 2026-12-10, the weekly Codex reset of the account;
`rate_limit.secondary_window` was null. (LIVE, 2026-12-05)

## Sidebar list

`GET /backend-api/conversations`. (LIVE unless marked)

| Parameter | Observed behaviour |
| --- | --- |
| `order=updated` | Accepted. |
| `order=created` | **HTTP 500** `{"detail": …}`. Do not send it. |
| `is_archived=false` / `true` | Accepted. Selects live or archived chats. |
| `offset`, `limit` | `limit` above 100 returns **HTTP 422** (`type: less_than_equal`, `ctx.le: 100`). `chatgpt-web-export` pages with `limit=100`. (REPO) |

Response: `{items: [...], total, limit, offset}`. Each item has these keys:
`id`, `title`, `create_time`, `update_time`, `latest_assistant_turn_created_at`, `pinned_time`,
`mapping` (null), `current_node` (null), `conversation_template_id`, `gizmo_id`, `is_archived`,
`is_starred`, `is_temporary_chat`, `is_do_not_remember`, `memory_scope`, `context_scopes`,
`context_scopes_v2` (`{context_scopes: [...]}`), `workspace_id`, `async_status`, `safe_urls`,
`blocked_urls`, `conversation_origin`, `trial_conversation_type`, `snippet`, `summary_metadata`,
`sugar_item_id`, `sugar_item_visible`.

Facts about the list:

- `create_time` and `update_time` are **ISO-8601 strings** here. In the conversation body they
  are **epoch seconds** (float). (LIVE, ARCHIVE)
- `update_time` equals the conversation's own `update_time` at rest. It stays **frozen while a
  long turn runs** (measured: list 20:04, conversation 20:38). It does not decide whether a chat
  is active. (measured in this repository's development; `AGENTS.md`)
- **Title can lag the live tab.** On 2026-11-24 the first-page list and ten-id batch
  returned `New chat` for the same conversation whose verified open page already had
  a specific Lean CAS milestone `document.title`. A browser-side title must be joined
  by the exact conversation route, not borrowed from another tab. (LIVE)
- The sequence is not strictly newest first. Pinned chats come first. A prefix of the list is
  not "the newest N chats". (measured in this repository's development)
- `latest_assistant_turn_created_at` was null in every item sampled (4 items). Its meaning is
  not established.
- Reading the whole list took 52 s for 1,409 chats (15 requests of 100). (measured)

### When the page reads its list again (2026-12-24)

- **No timed read.** A page with no owner action sent no list read in about 40 s (LIVE). BUNDLE: the
  list query has no interval. Its data stays fresh for 58 min; the page reads a stale list again on
  focus or reconnection, on an event of the user websocket, and after a local operation, and never
  while the block `history-list` runs. The project pins have the same 58 min with no read on focus;
  the GPT and feature pins have 1 min.
- **User websocket (LIVE).** The page opens the `websocket_url` of `GET celsius/ws/user`
  (`wss://ws.chatgpt.com/…`), although `conversation/init` answers `enable_websocket: false`. It sends
  `{"command": {"type": "subscribe", "topic_id": …}, "id"}`. Topics seen: `conversations`,
  `alder-conversations`, `app_notifications`, `pages`, `resource-updates`,
  `calpico-chatgpt-messaging`, `calpico-room-live:<room>`, `calpico-dot-header-working-status`,
  `codex-work-notification-inbox-v1` and `codex-work-usage-push-v1`.
- **Events of the topic `conversations` (LIVE).** `conversation-created` with `conversation_id`, and
  `conversation-turn-complete` with `conversation_id` and `current_message_id`. They also come for
  chats and turns of other clients. After each one the page reads two lists: `GET conversations` with
  `exclude_conversation_origin=tpp` and with `conversation_origin=tpp`, each with `offset=0&limit=20&
  order=updated&is_archived=false&is_starred=false&expand=false` (the first also has
  `hide_snorlax=false`).
- **Changes with no event (LIVE).** With that subscription active, a rename, an archive and an
  unarchive of a chat from outside the page gave no event and no list read within about 3.5 s each,
  and the open page kept the old title.
- **More event types (BUNDLE, none seen).** `conversation-history-update` with `update_type`
  `conversation-deleted`, `conversation-locked`, `conversation-archived`, `summary-update` or
  `inbox-update`; `conversation-update` with `conversation_id`, `update_type` and `update_content`
  (`model-selection-updated`, `stream-handoff`, `update-widget-state`, `async-task-completed`,
  `async-task-update-message`, `async-task-insert-message`, `add-messages`,
  `refetch-conversation`, `set-conversation-async-status`); `conversation-updates`;
  `voice-conversation-commit`.

## Stream status

`GET /backend-api/conversation/{id}/stream_status` answers `200` with `{"status": "COMPLETE"}`.
The reply is 21 bytes and took 0.2 to 0.4 s. The page polls it (22 calls in one tab). (LIVE, PAGE)

- A conversation id that does not exist also answers `200 {"status":"COMPLETE"}`. `COMPLETE`
  does not prove the chat exists. (LIVE) A deleted chat answers the same. (LIVE, 2026-12-24)
- A turn that is running answers `{"status":"IS_STREAMING"}`. (LIVE, one chat, 2026-11-22; the
  same chat's batch `update_time` was 41 minutes newer than its sidebar-list `update_time`.)
- `IS_STREAMING` is not proof of a live turn. On 2026-11-22, 79 chats answered
  `IS_STREAMING` while their newest update was 28 hours to 516 days old, with no open tab and
  no recorded turn. The same chats answer `async_status` 3 in the batch call (2 other chats
  answered 4, `UNREAD`; every other chat omits the field). Opening one in a fresh tab showed
  `in_progress` for about 13 minutes, then the banner "Message delivery timed out. Please try
  again." (LIVE, one chat, 2026-11-23). The page's bundle explains it: it resumes the stream on
  load, polls until `poll_freshness_max_mins` (default 10, 20 for pro models), then reports
  `unconfirmed`. (PAGE) `just chats` labels an old flag `unverified`.
- The page maps a 404 from this route to `UNAVAILABLE`. (PAGE)
- It stayed available while the history-detail budget was exhausted. (LIVE)
- On 2026-11-24 an open tab retained an `in_progress` page marker while this
  endpoint returned `COMPLETE`; a separate overlength chat displayed an actual
  terminal error banner. These are independent observations, not three
  mutually valid execution states: the completed backend stream cannot be
  reclassified as generating solely from the page marker. (LIVE)

- A turn that runs with no page attached answers `IS_STREAMING`, and `COMPLETE` after it
  ends. (LIVE, 2026-11-25, runs of `scripts/live-scheduled-work.mjs`)

## Send failures and recovery (2026-12-02)

One new chat on the Instant model, deleted afterwards. LIVE is the page and its network. INTERCEPTED
is a CDP Fetch answer or failure, so the server got nothing. SIMULATED is a stream cut by a wrapper
of `window.fetch`, because CDP offline emulation does not cut an open event stream in Chrome 158.
BUNDLE is the page's scripts.

- **Normal turn (LIVE).** Typing sends `f/conversation/prepare` (answer `{"status":"ok",
  "conduit_token":…}`; BUNDLE: sent later as `x-conduit-token`). The send is `f/conversation`
  with `action: "next"`. About 5 s after the end the page reads
  `GET conversations/{id}?num_turns=10&include_has_versions=true`. The thread read is now plural
  (`conversations/{id}`); `conversation/{id}/stream_status` stays singular.
- **Stream drop (SIMULATED drop, LIVE recovery).** The page sends `POST f/conversation/resume`
  with `{"conversation_id":…,"offset":<events received>}` at growing delays. The first try after the
  network returns answers `200 text/event-stream` and the reply continues from the offset. No
  banner, no `stream_status`, no Retry. BUNDLE: 300 ms first delay, factor 1.5, 5000 ms maximum,
  12 tries; 60 s to open the stream and 60 s between bytes.
- **Resume from outside a page (LIVE, 2026-12-04, disposable chat).** The stream starts with
  the data event `"v1"`, then `{"type": "resume_conversation_token", "conversation_id", "token",
  "kind"}`; the delta events after it carry a counter `c` from 0. A client that read 6 data
  events and closed the stream sent `POST f/conversation/resume` with
  `{"conversation_id", "offset": 6}` and the token as header `x-conduit-token`, with the other
  headers of the send. The answer was `200 text/event-stream`; its first event had `c: 4`, the
  next after the last one read, and the reply went on to `message_stream_complete`. So the
  offset counts every data event, the `"v1"` and token events included. BUNDLE: the page sends
  the resume token as the conduit token, and with no token it sends no resume
  (`allowTokenlessResume` false).
- **Title of a new chat (LIVE, 2026-12-04).** The stream of a first send has an event
  `{"type": "title_generation", "conversation_id", "title"}` before `message_stream_complete`.
- **Reload in a turn (LIVE).** The page reads `conversations/{id}`, `conversation/init` and
  `stream_status` (`IS_STREAMING`). `f/conversation/resume` with offset 0 answers `404`
  `tokenless_resume_unavailable`. The page then polls `stream_status` and `conversations/{id}`
  together about every 5.4 s until `COMPLETE`; the reply grows at each round. BUNDLE: resume
  tokens are kept in `localStorage` key `chatgpt-conversation-resume-tokens-v1` for 4 h; a 404
  `tokenless_resume_unavailable` or `conduit_miss` before any event starts polling.
- **Status other than 200 (INTERCEPTED).** For `500 {"detail":"x"}` and `429 {"detail":"Too many
  requests"}` the user message stays, the composer empties, and a red `role="alert"` row shows the
  `detail` word for word with a Retry button. Nothing is retried by itself. Retry sends
  `f/conversation` with `action: "variant"`, `regeneration_source: "error_retry"` and the failed
  message as parent. From outside a page (LIVE, 2026-12-04, disposable chat) that body with
  the tokens of a new-chat page answered `200` and made a second reply below the user message.
  BUNDLE: an automatic retry of the send request exists behind
  `retry_stream_requests`, default off.
- **Connection failure of `f/conversation` (INTERCEPTED).** No resume. The page polls
  `conversations/{id}` about every 6 s and shows the grey `role="status"` row "Connection
  interrupted. Waiting for the complete answer" with no button. After 601 s the row becomes red
  "Message delivery timed out. Please try again." with Retry.
- **Connection lost during a reply (LIVE, 2026-12-24, disposable chat, a local relay cut each
  connection of the browser for 70 s).** The page sent `f/conversation/resume` 12 times in 25 s, each with
  the same `offset`. It then read `stream_status`, `conversations/{id}?num_turns=10` and
  `conversation/{id}` in rounds 2 to 8 s apart. The text received before the cut stayed, with the row
  "Connection interrupted. Waiting for the complete answer" and no Retry. After the connection
  returned, the next round showed the complete reply, and no `f/conversation` was sent. With the
  connection away for longer, the page stopped after 30 failed rounds, 331 s after the cut. The row was
  then "Failed to fetch" with Retry, not the text "Message delivery timed out". After the connection
  returned, Retry sent `f/conversation` with `action: "variant"`, `regeneration_source: "error_retry"`,
  `variant_purpose: "comparison_implicit"`, the user message as `parent_message_id`, `messages: []` and
  `client_prepare_state: "failure"`. The answer was `200 text/event-stream`. The page sent no
  `existence` read before it. That click came 8 s after the connection returned. In another run a click
  0.3 s after the return sent no `f/conversation`, and the failed row stayed.
- **Offline before the send (LIVE).** `sentinel/chat-requirements/prepare` fails and
  `f/conversation` does not leave. A red row shows "No response from ChatGPT. Check your
  connection." with Retry; the composer keeps the text. Nothing is resent when the network
  returns.
- **Retry after a send that did not leave (INTERCEPTED, 2026-12-04, `scripts/chatgpt-page-probe.ts`
  with the page's `f/conversation` failed as `BlockedByClient`).** In a new chat the user message
  stays and the red row "No response from ChatGPT. Check your connection." has Retry. Retry
  sends `conversation/init` with `conversation_id: null`, shows an empty new chat with an empty
  composer, and sends no `f/conversation` in the next 20 s. In an existing disposable chat the
  same failure showed no error row and no Retry within 9 s.
- **Only the newest failed message** of a chat keeps its error row (LIVE).
- **Recovery rules (BUNDLE).** A round reads `conversations/{id}`, and `stream_status` while its
  last answer is absent or `IS_STREAMING` (a 404 is `UNAVAILABLE`). The interval is
  `poll_interval_ms` of the message metadata, else 5000 ms (10000 for image generation), never
  below 5000 ms. The limit is `poll_freshness_max_mins`, else 10 min (15 for image generation, 20
  for pro models). `stream_status` is skipped for image generation and pro models. `COMPLETE` or
  `async_status` 4 with a finished assistant message ends it. `FAILURE` with no finished message,
  the time limit, or 30 failed rounds (a flag can raise this to 60 or 90) give "Message delivery
  timed out. Please try again." A 429 or 503 with a retry time waits and does not count.
- **Error texts (BUNDLE).** The `detail` or `error` of the JSON body; "No response from ChatGPT.
  Check your connection." for a network error with no status; else "Unknown error". The page
  gives no Retry for `model_cap_exceeded`, `work_usage_limit_exceeded`, a deleted or not-found
  conversation, or `detail.can_retry: false` (classifier read, not proven to drive the button).
- **Second reading of the scripts (BUNDLE, 2026-12-24).** These points differ from, or add to, the two
  bullets above:
  - *Polling.* `COMPLETE` and `FAILURE` both lead to a normal read of the chat. `IS_STREAMING` sets
    the count of failed rounds back to 0. A 429 or 503 has no wait of its own: the failed read counts
    as a failed round. After 30 failed rounds or the time limit the loop stops, and the loop itself
    writes no error text. The red row after 601 s is the INTERCEPTED observation above.
  - *Retry when the delivery is uncertain.* The page first reads `GET
    conversation/{id}/messages/{message id}/existence`. For `present` it sends `action: "variant"`; for
    `absent` it sends the original message again. With no conversation id it reports "Missing matching
    conversation or message for delivery check". The request after a real end of the recovery is LIVE in the
    bullet Connection lost during a reply: a variant with no `existence` read.
  - *No Retry* for `can_retry: false`, a deleted or not-found conversation, and the codes
    `model_incompatibility`, `content_policy`, `content_regurgitation`, `bio_safety_content_policy`,
    `cyber_safety_content_policy`, `sensitive_conversations_content_policy`,
    `default_safety_limited_content_policy` and `work_usage_limit_exceeded`; in a Work chat also
    `conversation_too_large`. `model_cap_exceeded` keeps Retry with the default model, and the button is
    disabled when there is no default model.
  - *`finish_details.type`.* The scripts name `interrupted` (reasons `client_stopped` and
    `user_interrupted`), `error`, `length`, `max_tokens` and `content_filter`. They name no type
    `skipped`: the skip control sends a regeneration. Only `stop` and `interrupted` were seen live.
- **Statuses of a chat that cannot be read.** `404` `conversation_deleted` and `404`
  `conversation_inaccessible`, both with `can_retry: false` (LIVE); `413`
  `conversation_length_exceeds_limit` (REPO); `423` for a locked chat (BUNDLE).

## Temporary chats

- **Continuation (LIVE, 2026-12-12).** A direct personalized Temporary Chat
  returned HTTP 200 and a final message. A follow-up naming its conversation
  and final message returned HTTP 422. The validation error named
  `temporary_chat_requests_personalization` as a creation-only field.
  The preparation template contains this field for a fresh chat. Omit it
  when using a conversation ID. With this change, a direct follow-up
  returned HTTP 200 in the original conversation. The stream carried
  `input_message` with top-level fields `type`, `input_message` and
  `conversation_id`, a reply and `message_stream_complete`.
  On the first ordinary send after a confirmed stop, the nested
  `input_message` was a visible user message. Its `id` matched the outgoing
  message ID and `metadata.parent_id` matched the selected final message.
  After an answer with a web search, `metadata.parent_id` was a hidden node
  that the stored conversation did not keep: the stored parent was the
  selected final message. (LIVE, 2026-12-23)
  The stored conversation independently confirmed the reply.
  In a separate two-turn Temporary Chat exercise the second send named the
  first final message as its parent. The input event matched that parent
  and the new outgoing message. The stream supplied a new final message
  with the requested one-word verdict in the same conversation. The service
  made one send per turn and no history requests.

- **Fields (BUNDLE and stopped send, 2026-12-05).** The page at `/?temporary-chat=true`
  builds `history_and_training_disabled: !!isTemporaryChat`. Its `f/conversation`,
  `f/conversation/prepare`, and `conversation/init` bodies carry that field and
  `temporary_chat_requests_personalization`, which holds the Personalized choice. A stopped
  `f/conversation` carried `history_and_training_disabled: true`.
- **Direct temporary send (LIVE, 2026-12-05 and 2026-12-06,
  `scripts/live-browser-chat-temporary.ts`).**
  The service sent `history_and_training_disabled: true` and
  `temporary_chat_requests_personalization: false` (Unpersonalized), with one attachment. The
  answer was `200`, with `message_stream_complete`. The first page of the sidebar list did not
  contain the chat. After the local leave, the real `sync.listCheck` returned a first page that
  did not contain it and no sync error; no later request named the chat. The unique marker count
  was zero in the replica file, its WAL file, the recorder, the export library and the headless
  profile. Full output: /tmp/opencode/e938ab61-t043-t028-live-5.log.
- **No readable server body (LIVE, 2026-12-05).** `GET /backend-api/conversation/{id}` of the
  temporary chat answered `404` with `detail.code: "conversation_inaccessible"` and
  `can_retry: false`. `conversations/batch` contained no item for it. The stream event types were
  `conversation_detail_metadata`, `message_marker`, `message_stream_complete`,
  `resume_conversation_token`, and `server_ste_metadata`; none carried `is_temporary_chat`.
  Consequently a caller cannot confirm this flag through a readable body of a temporary chat.
  On 2026-12-06 the plural `GET /backend-api/conversations/{id}` route also answered `404`,
  and `GET /backend-api/conversation/{id}/stream_status` answered `200` with only
  `{"status":"COMPLETE"}`. The completed temporary send is the stream record, not a later body read.

- **Save (BUNDLE, 2026-12-05; LIVE, 2026-12-06).** A temporary Save is
  `POST /backend-api/conversation/{id}/save` with only `selected_leaf_id`. The live response
  was 200 with a **new** `conversation_id`. Reading that returned ordinary conversation gave
  `is_temporary_chat: false`; its replica was searchable and could not subsequently be left as
  temporary. A parallel Save uses the stored current leaf, not the old conversation id, to
  confirm the returned identity.
- **Reload (LIVE, 2026-12-06, one page send and one reload).** The page's own temporary route
  showed the text and Temporary Chat label before reload, then after reload had neither marker
  nor label. No reload path reopened unsaved content. The startup-deletion behavior of this
  client matches that result. Earlier direct Refresh calls answered 429 `Too many requests`
  with no `Retry-After`; those answers were preserved as refusals, not treated as absence. The
  later bounded live check obtained the first page after leaving with status 200 and no chat.
- **Controls of an unsaved temporary chat (UI and LIVE, 2026-12-24, one Instant send of the page).**
  The page at `/c/{id}?temporary-chat=true` has Save chat. The reply has Copy, Feedback, Read aloud
  and More actions, and More actions has only the time and Retry: no "Branch in new chat" and no
  Share. The `f/conversation/prepare` for the second message has `conversation_id` and no
  `temporary_chat_requests_personalization`.

## Page regions (UI, 2026-12-02)

Read-only observation in a signed-in tab; menus and dialogs were opened, read and closed. Side
effects of opening: the Space promo sent `beacons/event`, closing the Sites terms sent
`settings/announcement_viewed`, the Memory summary dialog generated its text with
`memories/about_you/summary/stream`, and Personalization sent `personality_settings_impression`.

- **Rail.** Home opens a new chat (heading, composer with "Add files and more", "Select ChatGPT
  model", "Dictate", Send; a "Temporary chat" icon button at the top right). Space
  (`/space`) lists files, pages, slides, sheets, images and sites with templates and Trash
  (`POST files/library`). Scheduled (`/scheduled`) has New task and the sections Active, Paused
  and Completed (`automations?filter=scheduled|paused|finished&limit=25`). Plugins (`/plugins`)
  installs and manages plugins and skills (`ps/plugins/*`). Explore opens a list: Projects,
  Images, Sites, Maps, GPTs, Daybreak, Codex, each with "Pin to sidebar". Sites is Space with the
  Sites tab (`websites?limit=20`).
- **Sidebar.** Below New chat is "Dot", a message thread with the account's persistent agent
  (`messaging/rooms/*`, `tbo/*`). Recents is one flat list with no time groups;
  "Chat sidebar options" has Organize sidebar (By project, In one list), Sort by (Last updated,
  Manual order) and Show (All, Work, Chat; Project chats). The web sidebar has no Select control;
  bulk strings in the bundle carry the prefix `sidebarElectron`.
- **Chat row menu.** Pin, Rename, Share, Lock, Move to project, Archive, Delete. Lock was not
  clicked; BUNDLE: it opens a locked-chats flow behind an account PIN. On 2026-12-24 the menu in the
  header of an open chat has Pin, Rename, Share, Copy link, Lock, Move to project, Archive and
  Delete, and its opening sends `GET live/conversations/{id}/session-sharing` (LIVE).
- **Message actions.** User message: Copy message, Share prompt, Edit message (an inline field
  with Cancel and Send; opening it sends `f/conversation/prepare`). Assistant message: Copy, Read
  aloud, Share, More actions (Retry, Branch conversation with "Branch in new chat", View sources,
  Add to project sources). No feedback buttons in six chats. No study mode in the composer, the
  model picker or the loaded bundles.
- **Model picker.** "Select ChatGPT model": a slider of five positions (arrow keys) and a "Latest"
  list of other models.
- **Usage.** Manage usage opens `/settings/usage?tab=overview` in the same tab: plan, plan limits
  with the weekly limit and its reset, usage-limit resets, credits.
- **Settings** (`/settings/<pane>`). Personalization: "Enable ChatGPT memory", Memory summary,
  "Saved memories" (Search, sort Newest or Oldest first, Delete for each, "Delete all memories";
  `memories?include_memory_entries=true`), custom instructions (ChatGPT instructions, Nickname,
  Occupation, More about you; Cancel, Save). Data controls, Shared links: a table of Name, Type,
  Date shared with "Delete shared link" and "Delete all shared links"
  (`shared_conversations?order=created`).
- **Images** (`/images`): tabs Templates, Trending, My images (`my/recent/image_gen?limit=25`).
- **Canvas** not seen in six chats.

## Message existence

`GET /backend-api/conversation/{id}/messages/{message id}/existence` answers `200` with
`{"status": "present"}` or `{"status": "absent"}`. (LIVE, 2026-11-25) On 2026-12-24 the answer also
has `conversation_id` and `message_id`; an unknown message id answers `absent`. (LIVE)

- The message id is the one that the client made for the send request (`messages[0].id`).
  `present` proves that ChatGPT's server has that message in that conversation.
- It answered while full conversation reads answered 429. (LIVE, 2026-11-25)
- It has a limit of its own: after about four calls in a short time it answered 429. (LIVE,
  2026-11-25)

## Conversation batch

`POST /backend-api/conversations/batch` with `{"conversation_ids": [...], "include_full_history": false}`
answers `200` with a JSON array of chat metadata, about 0.5 KB per chat, in 0.5 s for 10 chats. (LIVE, PAGE)

- More than 10 ids answers `422` "conversation_ids must contain at most 10 elements". (LIVE)
- Item keys: `id`, `title`, `create_time`, `update_time`, `latest_assistant_turn_created_at`
  (absent when null), `async_status` (absent for some chats), `is_archived`, `is_temporary_chat`,
  `is_do_not_remember`, `memory_scope`, `context_scopes_v2.context_scopes[]`, `safe_urls[]`,
  `blocked_urls[]`, `sugar_item_visible`. It has no `mapping`. (LIVE) The item of a chat in a
  project also has `gizmo_id` and `conversation_template_id`. (LIVE, 2026-12-24)
- Times are ISO strings. For 9 of 10 chats `update_time` equals the sidebar list's; for a chat
  with a running turn it was newer. (LIVE)
- It answered while the history-detail budget was exhausted. (LIVE)
- `async_status` was 3 while a turn ran with no page attached, and 4 after the turn ended and
  no page had shown it. (LIVE, 2026-11-25)

## Conversation search

`GET /backend-api/conversations/search?query=` did not find a conversation by a token in its
first message three minutes after the send. Do not use it to find a new conversation. (LIVE,
2026-11-25)

## Conversation body

`GET /backend-api/conversation/{id}`. Shape from ARCHIVE; this is the stored form, which can
differ in small ways from a live read. HTTP 413 with `code` (or `detail.code`)
`conversation_length_exceeds_limit` rejects an oversized conversation. (REPO: `extension/fiber.js`)

### Top level

All keys below were present in 100% of sampled bodies unless a share is given.

| Key | Type | Notes |
| --- | --- | --- |
| `conversation_id` | string | Same as the id in the URL. |
| `title` | string or null | |
| `create_time`, `update_time` | float epoch seconds | `update_time` is occasionally an int. |
| `current_node` | string | Id of the newest node on the current branch. The node can be hidden: in an answer with a web search, the visible final message held the whole text, and its hidden child, the last part of that text with `end_turn: true`, was `current_node`. ChatGPT removed that child later: a message sent with it as `parent_message_id` was accepted and stored below the visible message. Send the visible message as the parent. (LIVE, 2026-12-23) |
| `mapping` | object | Node id → node. The whole tree, including branches. |
| `default_model_slug` | string or null | |
| `is_archived`, `is_study_mode`, `is_temporary_chat`, `sugar_item_visible` | bool | |
| `is_do_not_remember`, `is_read_only` | bool or null | |
| `memory_scope` | string | `global_enabled` in every sampled body. |
| `gizmo_id`, `gizmo_type`, `conversation_origin`, `conversation_template_id`, `voice` | string or null | `gizmo_type` was `gpt`, `conversation_origin` was `tpp` where set. |
| `async_status` | int or null | 3 or 4 where set. |
| `safe_urls`, `blocked_urls`, `disabled_tool_ids`, `moderation_results` | list | |
| `context_scopes` | list or null | |
| `plugin_ids`, `owner`, `pinned_time`, `is_starred`, `sugar_item_id`, `atlas_mode_enabled` | null | Null in every sampled body. |
| `context_truncation_continuation` (57%), `sectioned_conversation` (54%) | null | |

### Node

`mapping[<id>]` = `{id, parent, children[], message}`. `parent` is null for the root. `message`
is null for the root node. In 445 of 500 sampled bodies the root id is `client-created-root`.
The current branch is the chain of `parent` links from `current_node` to the root. `children`
holds every branch below a node.

### Message

| Key | Type | Notes |
| --- | --- | --- |
| `id` | string | |
| `author` | object | `{role, name, metadata}`. `role` is `user`, `assistant`, `tool` or `system`. `name` is the tool name for tool messages (for example `container.exec`, `web.run`, `api_tool.call_tool`). |
| `create_time`, `update_time` | float or null | |
| `content` | object | Discriminated by `content_type`. See below. |
| `status` | string | `finished_successfully` (99%), `in_progress`, `finished_partial_completion`. No message has another value. `completed`, `success`, `requested`, `done`, `resolved`, `running` and `finished` are the `status` of objects inside `metadata` (work-activity items, permissions, the code result, content references, generated-interface results, `metadata.status`) (2,204 library bodies, 2026-12-03). |
| `end_turn` | bool or null | True on the message that ends an assistant turn. |
| `weight` | int | 1 (93% of messages) or 0. The meaning of 0 is not established. |
| `recipient` | string | `all` for ordinary text. A tool name when the message calls a tool. |
| `channel` | string or null | `commentary` or `final`. |
| `metadata` | object | See below. |

In 7 of 500 sampled bodies the newest message on the current branch had `status: in_progress`.
A stored `in_progress` can also be a turn that stopped without finishing, so it is a hint and
not proof that a chat is generating.

### Content types

`content_type` and the other keys of `content` (ARCHIVE, 500-body sample, share of messages):

| `content_type` | Keys besides `content_type` | Share |
| --- | --- | --- |
| `code` | `language`, `text`, `response_format_name` | 65% |
| `thoughts` | `thoughts[]`, `source_analysis_msg_id` | 12% |
| `text` | `parts[]` (strings) | 11% |
| `execution_output` | `text` | 6% |
| `multimodal_text` | `parts[]` (strings, or objects with `content_type: image_asset_pointer`) | 4% |
| `reasoning_recap` | `content` | 1% |
| `model_editable_context` | `model_set_context`, `repo_summary`, `repository`, `structured_context` | under 1% |
| `user_editable_context` | `user_instructions`, `user_profile` | under 1% |
| `system_error` | `name`, `text` | under 1% |
| `computer_output` | `computer_id`, `is_ephemeral`, `screenshot`, `state`, `tether_id` | under 1% |
| `tether_browsing_display` | `assets`, `result`, `summary`, `tether_id` | under 1% |
| `tether_quote` | `domain`, `tether_id`, `text`, `title`, `url` | under 1% |

Common role and type pairs: assistant `code` (tool calls), tool `code`, assistant `thoughts`,
tool `execution_output`, assistant `text`, user `text`.

### Message metadata

Share of messages that carry the key (ARCHIVE). `model_slug` and `request_id` identify the model
and request for assistant messages.

- **Always present:** `can_save`, `model_switcher_deny`.
- **Most messages (over 90%):** `model_slug`, `parent_id`, `request_id`, `message_source`,
  `content_references`, `message_type`, `citations`, `default_model_slug`.
- **Turn state (over 50%):** `finish_details` (`{type: stop | interrupted | max_tokens | skipped}`),
  `is_complete`, `serialization_metadata`, `reasoning_status` (`is_reasoning`, `reasoning_ended`,
  `reasoning_cancelled`), `turn_exchange_id`, `working_turn_id`, `resolved_model_slug`.
- **Reasoning display:** `reasoning_title`, `reasoning_titles`, `reasoning_start_time`,
  `reasoning_end_time`, `finished_duration_sec`, `cot_version`, `thinking_effort`,
  `skip_reasoning_title`, `reasoning_recap_type`, `reasoning_group_id`.
- **UI flags:** `hide_inline_actions`, `disable_turn_actions`, `is_visually_hidden_from_conversation`,
  `is_thinking_preamble_message`, `is_user_system_message`, `chime_version`, `tool_icons`,
  `tool_summary_type`, `tool_invoking_message`, `tool_invoked_message`.
- **Tools and sources:** `invoked_plugin`, `invoked_resource`, `connector_tool_payload`,
  `search_result_groups`, `search_queries`, `selected_sources`, `selected_github_repos`,
  `command`, `permissions`, `system_hints`, `async_source`.
- **Other:** `classifier_response`, `timestamp_` (`absolute`), `summary_type`, `view_state`,
  `model_dil_v2`, `aggregate_result`, `safe_urls`, `debug_sonic_thread_id`, `turn_id`.

`model_dil_v2` (2026-12-05: 6,130 of the 30,019 assistant text messages of the replica; the
page's async scripts `259288` and `656837`, read with `scripts/chatgpt-page-probe.ts`) is
`{code, constants}`: a JSX program whose elements are the parts of the reply (`text`, `bold`,
`italic`, `title`, `math` with `value` and `block`, `table`, `table-row`, `table-cell`, `box`,
`svg` and its SVG children, `Link`, `Cite`). The page renders the reply from it. The text part
is a Markdown form of the same program: `math` is `\(…\)` or `\[…\]`, and the other elements
are JSX-like tags such as `<box align="center">`, `<svg …>` and `<Cite …/>`. The page draws an
`svg` element as an image: it builds the SVG from the element tree, changes the React names
`alignmentBaseline`, `className`, `clipPath`, `clipRule`, `colorInterpolation`,
`colorInterpolationFilters`, `dominantBaseline`, `fillOpacity`, `fillRule`, `floodColor`,
`floodOpacity`, `fontFamily`, `fontSize`, `fontStyle`, `fontWeight`, `letterSpacing`,
`lightingColor`, `markerEnd`, `markerMid`, `markerStart`, `pointerEvents`, `stopColor`,
`stopOpacity`, `strokeDasharray`, `strokeDashoffset`, `strokeLinecap`, `strokeLinejoin`,
`strokeMiterlimit`, `strokeOpacity`, `strokeWidth`, `textAnchor`, `vectorEffect`, `wordSpacing`
and `xlinkHref` to the SVG names, skips `children`, `ref` and the `on…` props, sets
`font-family` and `font-weight` from the computed style, and serializes the SVG into the `src`
of an `<img>`. The other keys of `model_dil_v2`, the whole component vocabulary and the forms of
the text part: [Reply components](#reply-components-model_dil_v2).

`message_type` values of a message: `next` (98%), `variant`, and null. The values `stream`,
`image`, `timeout_interrupt` and `system_error_interrupt` are in the output records of the code
tool (`aggregate_result.messages[].message_type`) and in no message (2,204 library bodies,
2026-12-03). `model_slug` values seen: `gpt-5-6-thinking`, `gpt-6-pro`,
`gpt-6-thinking`, `gpt-6`, `gpt-5-5-thinking`, `gpt-5-6-pro`, `gpt-5-2-thinking`, `gpt-5-6`,
`gpt-5-5-pro`, `gpt-4o`, `auto` (as a default slug). New slugs appear often; never match on a
fixed list.

### Citation markers in message text

Evidence: the 2,232 bodies of the replica of the browser-chat service, read on 2026-12-05
(ARCHIVE form; counts are of markers or refs, not of messages). The text parts of an assistant
message hold citation markers in four forms. No form is Markdown; a client that does not
resolve them shows them as raw text.

**Form 1, private-use marker:** `U+E200` kind `U+E202` ref (`U+E202` ref …) `U+E201`. The whole
marker is equal to the `matched_text` of one entry of `metadata.content_references` of the same
message; 5 markers have no such entry. The `type` of that entry gives its data:

| Kind | Count | `content_references[].type` | Data of the entry |
| --- | --- | --- | --- |
| `cite` | 12,371 | `grouped_webpages` (11,577), `hidden` (574), `grouped_webpages_model_predicted_fallback` (217) | `items[]` with `title`, `url`, `attribution` (the site name), `snippet`, `pub_date`, `supporting_websites`; `alt` is Markdown, `([title](url))` or a list of such links in one pair of parentheses. |
| `filecite` | 7,273 | `file` (2,077), `hidden` (5,196) | `name`, `snippet`, `page_range_start`, `page_range_end`, `library_file_id`, `source`. |
| `url`, `entity`, `genui`, `navlist`, `i`, `video`, `link`, `product_entity`, `products`, `message_reaction` | 87, 57, 39, 12, 12, 9, 7, 3, 1, 2 | `url`, `entity`, `alt_text`, `client_defined_widget`, `nav_list`, `image_v2`, `video`, `grouped_webpages`, `product_entity`, `products`, `hidden` | `alt` (Markdown); the other fields differ by type. |

An entry of type `hidden` has an empty `alt`. The refs inside a form 1 marker (`turn0search1`)
are not needed: the entry carries the sources.

**Form 2, `<Cite>` element:** `<Cite ref="ID"/>` (843, 4 of them with a space before `/>`) or
`<Cite refs={["ID","ID"]}/>` with 2 to 7 IDs (383). There are 1,226 elements in 478 assistant
messages of 68 chats, in messages from 2026-08-03 to 2026-12-04, of the models
`gpt-6-thinking` (441 messages), `gpt-6-2-thinking`, `gpt-6`, `gpt-5-6-thinking` and
`gpt-5-6-pro`. No `content_references` entry has an element as its `matched_text`. 1,191 of the
1,222 text lines that hold an element end with it; no element is in a code block.

Each ID has the form `turn{t}{type}{i}`: `search` (1,042 refs), `view` (595), `academia` (58).
It names the entry of `metadata.search_result_groups[].entries[]` whose `ref_id` is
`{turn_index: t, ref_type: type, ref_index: i}`. A group is `{type: "search_result_group",
domain, entries[]}`. An entry is `{type: "search_result", url, title, snippet, attribution,
pub_date, ref_id}`, some with `thumbnail_url`, `source_name`, `authors`, `result_type`. The
`ref_type` values of all entries are `search`, `view`, `academia`, `news`, `reddit` and
`youtube`.

Where an ID resolves (read again on 2026-12-05 after the `model_dil_v2` finding):

| Place of the entry | Refs |
| --- | --- |
| The item of the `Cite` component results of the reply whose `ref_id` is the ref (`model_dil_v2`, [Reply components](#reply-components-model_dil_v2)) | 1,617 |
| Else the `search_result_groups` of the reply that holds the element | 19 |
| Else the `search_result_groups` of a message of the same turn, from the reply back to the user message before it (each a `web.run` tool message) | 64 |
| None of them | 5 |
| All refs | 1,705 |

| Check | Result |
| --- | --- |
| Refs that resolve only by a `Cite` item | 67 |
| A `Cite` item and a `search_result_groups` entry of the same ref give the same URL, the suffix `utm_source=chatgpt.com` of the item URL ignored | 1,550 of 1,550 |
| Inside one turn, the reply and a tool message that both hold an ID give the same URL | 1,103 of 1,103 |
| IDs of the 68 chats that name more than one URL across the chat | 1,848 of 24,626 |

So a ref is never looked up in another turn.

**Form 3, lenticular marker:** `【` … `†` … `】`. There are 892 in 17 assistant messages of 10
chats: `【N†LN-LN】` (880), `【turnNviewN†LN-LN】` (7), `【N†screenshot】` (3) and
`【N:N†<file name>】` (2). As in form 1, the whole marker is the `matched_text` of one entry of
`content_references`: `webpage_extended` (873), `hidden` (7), `image_inline` (3), `file` (2). A
`webpage_extended` entry is one source: `title`, `url`, `attribution`, `snippet`, `pub_date`,
`icon_type`, sometimes `source_name` and `category`. The 7 markers of the form
`【turnNviewN†LN-LN】` have no entry, and their ref is in no `search_result_groups` entry of
their turn.

**Form 4, cited-span characters:** `U+E203` (1,515), `U+E204` (1,520) and `U+E206` (893) in 96
assistant messages of 38 chats, from 2025-05-27 to 2025-09-04, of the models `gpt-4o`,
`gpt-4-1-mini`, `gpt-5-mini` and `gpt-4`. `U+E203` and `U+E204` enclose a span of text, and
`U+E206` follows a span at the end of a sentence or line; a form 1 marker can follow a
span. Each of these characters is the one character of an entry of `metadata.citations`
(`start_ix`, `end_ix`): every entry of these messages has only `start_ix`, `end_ix` and
`invalid_reason`, which is `"Unsupported, please upgrade"` in all 4,253 entries. So the
characters carry no source; they only mark the span.

**Handling in this repository and its sibling:** `browserChatBodyFrom`
(`src/main/scheduled/records.ts`) gives the text of each assistant message to `citedReply`
(`src/main/scheduled/citations.ts`), which changes each marker to one form:
`U+E200 cite U+E202 n … U+E201`, where each n is a position, from 1, in the `sources` of the
message. It resolves a marker as follows:

- A text that is the `matched_text` of a `content_references` entry gives the web pages of the
  entry, or the file with its pages. An entry with neither gives its `alt`.
- A `<Cite>` with `__resolutionId` gives the items of its component result. A `<Cite>` with
  `ref` or `refs` gives, for each ref, the source in the component results of the message, or
  else in the `search_result_groups` of the messages of its turn.
- A ref with no source, and a form 1 or form 3 marker with no entry, give a source with
  `stored: false`, which the interface shows as "Source not stored".
- The form 4 characters are removed, and the text of the span stays.

`linkedText` (the same file) changes the positions to Markdown links for the search index,
`chat_text` and the export. In a user message, `citedQuestion` (`records.ts`) replaces each
`matched_text` by the `alt` of its entry and removes the `U+E200` … `U+E201` spans that remain.
`chatgpt-web-export` (`markdown.py`) has no handling of any form.

### Reply components (`model_dil_v2`)

Evidence: the bodies of the replica, read on 2026-12-05; the page's scripts under
`https://chatgpt.com/cdn/assets/startup-v2/optimized/assets/async/`, the same day:
`259288.3a6bd0d518.js`, `656837.4df4cc3c37.js` and `320514.b1ee27142b.js` (the page loads the
three together).

| Count | Value |
| --- | --- |
| Bodies | 2,235 |
| Assistant text messages with text | 30,028 |
| Of these, with `metadata.model_dil_v2` | 6,137 |
| Programs that start with the `__dilSafe(evaluate, failureValue)` helper | 1,825 |
| Messages whose `fallbackMarkdown` differs from the text part | 4,508 |
| Of these, still different with the escapes removed and each `<Cite>` as a marker | 3,041 |
| Of these, with component tags in the text part | 494 |
| Messages that keep an `svg` in `fallbackMarkdown` | 5 |
| Messages with `requiredComponents`, `clientDefinedWidgets`, `recoveryDiagnostics`, `validationWarnings` | 1,819, 95, 15, 6 |
| Assistant messages with no `model_dil_v2` whose text part holds component tags | 52 |

The keys of `model_dil_v2`:

| Key | Content |
| --- | --- |
| `code` | A JavaScript program, `DIL.render(__dil.jsx(() => { … return __dil.jsx(…) }))`. Elements are `__dil.jsx(name, props, ...children)`; strings are `__dilConstants["n"]`. Most programs are one element tree; a few hold conditionals, `.map`, `DIL.useState` and event handlers. |
| `constants` | The strings and values of the program by number. |
| `appData.opGenui.componentResults` | The data of each capitalized component, by its `__resolutionId`: `componentName` and `state`. |
| `fallbackMarkdown` (`fallbackMarkdownVersion` 1) | Markdown of the reply with no component tags: Markdown escapes such as `\.`, and each `<Cite>` as a form 1 `cite` marker. |
| `requiredComponents`, `clientDefinedWidgets`, `recoveryDiagnostics`, `validationWarnings` | Names of the capitalized components used; ids of client widgets; diagnostics. |

**The page scripts.** Script `656837` holds the props that each lowercase component allows
(`box`, `row`, `col`, `grid`, `grid-item`, `card`, `text`, `title`, `caption`, `badge`, `icon`,
`divider`, `spacer`, `list`, `list-item`, `table`, `table-row`, `table-cell`, `math`, `svg`,
`button`, `popover` and about 80 more). Script `259288` holds the registry of the components
and implements `math`, `table`, `table-row`, `table-cell`, `list`, `list-item`, `badge`,
`code`, `blockquote`, `spacer`, `svg`, `image`, `link`, `button`, `popover` and others. Script
`320514` implements `box`, `row`, `col`, `grid-item`, `card`, `grid`, `text`, `title`,
`caption`, `divider` and `icon`. Each rendered element carries `data-d-component` with its name. What the
implementations do:

| Component | Implementation |
| --- | --- |
| `box`, `row`, `col`, `grid-item` | One flex box; `direction` is `col` by default, and a `row` is a row. `gap` and `padding`: a number n is `calc(var(--spacing, 0.25rem) * n)`, a string is a CSS length. `size` sets both `width` and `height`; `width`, `height`, `minWidth`, `maxWidth`, `minHeight`, `maxHeight`, `flex` and `wrap` are CSS. `radius` `2xs` … `4xl` is `var(--dil-radius-…)`, `full` is `9999px`, a number is px. `background` and `border` name a colour token of the page (`surface`, `info`, `warning`, `success`, `danger` and others). A `grid-item` with one child and no props has no gap. |
| `card` | A column. `variant` `default`: background `surface-elevated`, a 1 px `default` border, padding 4, radius `xl`; `soft`: background `surface-tertiary`, no border, padding 3. |
| `grid` | CSS grid. `columns` n is `repeat(n, minmax(0, 1fr))`; `sm`, `md`, `lg` change with the width. With no `gap`, the row gap is 4 steps and the column gap 3 steps. |
| `text` | A `p`, or a `span` with `inline`; `color`, `size`, `weight`, `italic`, `lineThrough`, `textAlign`, `tabularNums`, `preserveWhitespace` and `maxLines` style it. |
| `title` | A heading: `size` `sm` is `h4`, `md` (the default) `h3`, `lg` `h2`, `xl` and `2xl` `h1`; semibold. |
| `caption` | A `span` in the caption style, normal weight. |
| `badge` | A pill (`pill` is true by default), medium weight; `color` `secondary`, `success`, `danger`, `warning`, `info`, `discovery`. |
| `divider` | A rule; `color` is `default` by default. |
| `icon` | The page maps the `name`, a Lucide name or alias (`check-circle-2` and `circle-check` are `check-circle`, `code-2` is `code`), to its own icon set; a name with no icon renders nothing. `size` `xs` 12, `sm` 14, `md` 16 (the default), `lg` 18, `xl` 20, `2xl` 24, `3xl` 32 px; `inline` puts it in the line. |
| `svg` | An `<img>` of the SVG (above). |

Script `408642.97bbcd8396.js`, loaded with the three, holds the component sources (`*.dil.tsx`)
of the capitalized components `Cite`, `Link`, `Entity`, `AsyncImage` and `MemoryCite`:

| Component | Source |
| --- | --- |
| `Cite` | A pill with the `source_label` (else `title`, else "Source") of the active item, and "+k" for the k other items when there are more than one; hover opens a list of the items: site icon, `source_label`, `title`, the `source_name`, `metadata_label` and authors, the `snippet` and the thumbnail. No result renders nothing. |
| `Link` | Its content, else the `title` of its result or of the tag, else its `url`; on desktop a hover popover with the site icon, the `url` cut to 40 characters and a Copy URL button. With no content, no `title` and no result it renders nothing. |
| `Entity` | The `value` of its result with a dotted underline; with `entity_data`, a hover card: name, image, rating, categories, price, open state, Directions and Website buttons. No result renders nothing. |
| `AsyncImage` | The first image of its result in a frame of the `frame_aspect_ratio`, `frame_max_width` and `frame_width` of the result, else of the tag; cover fit, radius `xl`. No image: a `surface-tertiary` box with the `image-square` icon, labelled "Image unavailable". |
| `MemoryCite` | Renders nothing. |

The implementation of `DisplayAutomation` is not in the scripts read.

**Chart content** (page script `99108`, read 2026-12-24). The script holds a chart renderer that
names itself `recharts` and takes a JSON content with the props of the `Chart` tag. That the
`Chart` tag uses this renderer is an inference from the equal props.

- A series with no `label` takes its `dataKey`. A series with no `valueSuffix`, `valuePrefix` or
  `valueFormat` takes the one of the content.
- `valueFormat` is `compact` (the default: compact notation, at most one decimal), `integer` (no
  decimals) or `raw`. A formatted value is the prefix, the number and the suffix.
- With no `series`, the chart has one series, of `valueKey`.
- Other props: `nameKey`, `axes`, `layout` (`vertical`), `stack` of a series, and for a line chart
  `band` of a series and `xAxisScale` (`linear`).

**State.** The first argument of the `onChange` of a `checkbox` is the new checked value, a
boolean: the wrapper that ChatGPT generates in a stored program (read 2026-12-24) accepts only a
boolean there. The page script `544584` (read 2026-12-24) gives a `persistState` prop to the
component renderer. In the one caller whose store was read (the row of a Work turn), the store is a
`Map` in the memory of the page (`rowStorage`), so its state goes with a reload (BUNDLE,
2026-12-24). For an ordinary reply the store was not read; a stored reply has the key
`metadata.view_state`, an empty object in the one reply that was looked at (LIVE, 2026-12-24). A
control that was set and then reloaded was not seen: that needs a stored reply with a control.

**The text part** is a Markdown form of the same program. Plain text, bold, italic, code,
headings, lists, tables and `math` mostly become Markdown (`**…**`, `\(…\)`, `\[…\]`, `|…|`).
Layout and the capitalized components stay as JSX-like tags, one tag per line, the content
indented for each level. The content of a tag is Markdown, often with mathematics. Attribute
values have the forms `name="text"`, `name={number}`, `name={true}`, a bare `name` (true),
`name={[…]}` and `name={{…}}` (JSON), and ``name={String.raw`…`}`` (TeX of `math`). A few
replies hold the program's JavaScript in the text part: `button` and `pressable` with
`onClick={()=>…}`, a child or a value such as `{expanded?"Collapse":"Show all"}`, and the
blocks `{#each …}` and `{#if …}`. A client that renders the text part as Markdown shows each tag
as raw text and the indented content as a code block. Tags outside code, with the props seen
and the `state` of the component result:

| Tag | With `model_dil_v2` | Without | Props seen | `state` of its component result |
| --- | --- | --- | --- | --- |
| `Cite` | 1,181 | 51 | `ref`, `refs` | `items[]`: `ref_id` (the ref, such as `turnNviewN`), `refs` (`[{turn_index, ref_type, ref_index}]`), `url`, `title`, `snippet`, `source_label` (the site name), `metadata_label` (the date as text), `pub_timestamp`, some `thumbnail_url`, `source_name`, `authors`; `sources_title`, `active_index`. As many items as refs in each of the 1,175 program elements. |
| `caption` | 746 | 80 | `textAlign` | — |
| `box` | 685 | 56 | `radius`, `gap`, `background`, `padding`, `height`, `width`, `border`, `align`, `flex`, `clip`, `size`, `direction`, `justify`, `minWidth` | — |
| `text` | 643 | 54 | `color` (`secondary`, `success`, `danger`, `warning`, `default`), `size`, `weight`, `inline`, `preserveWhitespace`, `textAlign`, `tabularNums` | — |
| `title` | 591 | 73 | `size` (`2xl`, `xl`, `lg`, `md`, `sm`), `color` (`danger`, `default`, `success`, `warning`), `tabularNums` | — |
| `Link` | 533 | 18 | `url`, `title` | `url`, `title`, `domain`, `snippet`, `source_label` |
| `grid-item` | 530 | 67 | — | — |
| `row` | 298 | 38 | `align`, `gap`, `justify` (`center`, `between`), `wrap` | — |
| `icon` | 169 | 14 | `name` (`arrow-down`, `check-circle`, `refresh-cw`, `git-branch`, `code-2`, `chevron-down`, …), `color` (`secondary`, `success`, `tertiary`, `danger`), `size`, `inline` | — |
| `grid` | 151 | 18 | `columns` (2, 3, 4), `gap` | — |
| `table-cell`, `table-row`, `table` | 89, 33, 12 | 6, 2, 1 | `align` (`end`), `header`, `width` | — |
| `spacer` | 84 | 13 | — | — |
| `divider` | 79 | 10 | `color` (`subtle`) | — |
| `badge` | 60 | 5 | `color` (`success`, `warning`, `danger`, `secondary`) | — |
| `card` | 57 | 11 | `gap` | — |
| `Entity` | 38 | 5 | `category`, `value`, `disambig` | `value`, `entity_data`, `image_url`, `click_action` and others |
| `Chart` | 27 | 0 | `content={{chartType, meta: {title, description}, xKey, series: [{dataKey, label, valueSuffix}], yAxisMin, data: […]}}`; `chartType` `line` or `bar` | none: the program has a client widget (`__chatgptClientDefinedWidget`) and no data; the text part holds the only copy |
| `svg` and its children `path`, `g`, `rect`, `line`, `circle`, `tspan`, `defs`, `marker` | 20, … | 1 | SVG attributes in React names | — |
| `AsyncImage` | 16 | 3 | `query`, `aspectRatio`, `maxWidth` | `images[]` (`content_url`, `content_size`, `thumbnail_url`, `original_content_url`, `url`, `title`), frame sizes; one image each; the k-th tag of the text takes the k-th result of the program, in the same `query` order (16 of 16) |
| `DisplayAutomation` | 7 | 0 | `automation_id` | `title`, `schedule_label`, `status`, `url` and others |
| `math`, `CodeBlock`, `WritingBlock`, `MemoryCite`, `list-item`, `col` | 5, 5, 5, 5, 4, 3 | 0, 2, 0, 0, 0, 0 | `value`, `block`; `language`, `editable`; `id`, `variant`; none; none; `align`, `gap` | `MemoryCite`: an empty `state` |
| `popover`, `popover-trigger`, `popover-content`, `button`, `pressable`, `list` | 2, 2, 2, 2, 1, 1 | 0, 0, 0, 1, 0, 0 | `button`: `size`, `variant`, `onClick`; `pressable`: `onClick` | — |

The replies with no `model_dil_v2` are of the models `gpt-6-2-thinking`, `gpt-6-thinking`,
`gpt-6` and `gpt-6-2`, from 2026-10-08 to 2026-12-04; they have no component results.

## Other responses (LIVE)

Shapes list keys and types only.

- **`POST /backend-api/conversation/init`** — body
  `{gizmo_id: null, requested_default_model: null, conversation_id: null, timezone_offset_min: 0}`.
  Response: `{type: "conversation_detail_metadata", banner_info, blocked_features: [{name,
  resets_after}], model_limits: [], limits_progress: [{feature_name, remaining, reset_after}],
  default_model_slug, intended_default_model_slug, atlas_mode_enabled, enable_websocket}`.
- **`GET /backend-api/me`** — `{object: "user", id, name, email, phone_number, picture, created,
  is_test_user, chatgpt_eval_data, ads_segment_id, country, region, region_code, first_name,
  email_domain_type}`.
- **`GET /backend-api/models`** — `{title, secondary_title, models[], internal_groups[],
  categories[], versions, icons, default_model_slug, model_picker_version}`. Each model:
  `slug`, `max_tokens`, `title`, `description`, `tags[]`, `capabilities`, `product_features`,
  `enable_infer`, `enable_infer_opt_out`, `reasoning_type`, `configurable_thinking_effort`,
  `thinking_efforts[]`, `is_work_mode_model`, `artifact_capabilities`, `enabled_tools[]`,
  `daybreak`. 25 models in this snapshot.
  Groups of the model picker (LIVE, 2026-12-24, a direct read with the session): `title` is
  "Latest" and `versions[]` has `{id, display_text, display_text_full, slugs[], enabled,
  intelligence_presets[]}`, here with the ids `latest`, `6.2`, `6` and `5.6`. A preset has `title`
  (Instant, Medium, High, Extra High, Pro), `model_slug`, `lane`, `thinking_effort` (absent for
  Instant and Pro) and `preset_type` (`available` in each preset read). Medium, High and Extra High
  are `standard`, `extended` and `max` of one slug. Version `6.2` has no Pro, and `5.6` has no
  preset. The Instant preset of `latest` names `gpt-6-2-instant`; the page sent `gpt-6-2` on
  2026-12-04, which is `default_model_slug`. The request that the page sends for a version other than
  `latest` was not observed.
- **`GET /backend-api/accounts/check/v4-2023-04-27`** — `{accounts: {<account id>: {account,
  features[], entitlement, last_active_subscription, eligible_offers, …}}, account_ordering[]}`.
  `account` has `account_user_role`, `account_id`, `plan_type`, `plan_display_name`, `structure`,
  `created_time`, `is_deactivated`, residency fields, workspace flags, `tbo_config`. `features`
  is a list of 64 feature-flag strings.
- **`GET /backend-api/settings/user`** — `{beta_settings, announcements, eligible_announcements,
  eligible_announcement_strings, persistent_announcements, settings, available_options,
  permissions, flags}`.
- **`GET /backend-api/gizmos/snorlax/sidebar`** — `{items: [{gizmo: {gizmo, tools[], files[],
  product_features, has_tpp_conversation, is_space_backing, project_file_limits,
  project_connector_scope_limits}, conversations: {items[], cursor}}], cursor}`. `cursor` pages
  the call. `chatgpt-web-export` reads `gizmo.gizmo.id` and `gizmo.gizmo.display.name`.
  (REPO)
- **`GET /backend-api/gizmos/{project id}/conversations?cursor={c}`** — project chat list;
  `cursor` starts at `"0"`; items carry `gizmo_id`. (REPO: `chatgpt-web-export`)
- **`GET /backend-api/pins/content?…`** — `{items[], cursor}`.
- **`GET /backend-api/tbo?limit={n}&include_room_preview=false`** — `{items: [{id, display_name,
  avatar_*, messaging_room_id, status, last_check_in_at, created_at, updated_at,
  active_root_thread_id, owner_account_user_id, is_primary, model_options[], …}], …}`.
  Related PAGE calls: `tbo/{id}`, `tbo/by-thread/{id}`, `messaging/rooms/{id}`,
  `messaging/rooms/{id}/messages?limit={n}`.
- **`GET /backend-api/pets?limit={n}`** — `{pets: [{id, name, description, spritesheet_url,
  spritesheet_url_expires_at, artwork_revision, shared_pet_id, updated_at}], cursor}`.
- **`GET /backend-api/celsius/ws/user`** — `{websocket_url}`. What it carries: Sidebar list, When the
  page reads its list again.

## Views, GPTs, permissions and voice (2026-12-24)

LIVE is a request that a headless signed-in page sent when a view opened, with the keys of its
answer. BUNDLE is read from the page's scripts and was not sent. A path has no `/backend-api` here.

- **Fields of the account lists (LIVE, 2026-12-24, direct reads with the session).**
  An item of `GET /shared_conversations?order=created` has `id` (the share), `conversation_id`,
  `title`, `create_time` and `update_time`. An item of `GET /my/recent/image_gen?limit=25` has
  `id`, `title`, `conversation_id`, `message_id`, `asset_pointer`, `url`, `width`, `height`,
  `created_at` (epoch seconds), `is_archived`, `output_blocked` and `encodings.thumbnail.path`; the
  answer has a `cursor`. An item of `GET /automations?filter=…&limit=25` has `id`, `title`,
  `schedule`, `display_schedule` (null for a finished task), `default_timezone`, `is_enabled`,
  `status`, `conversation_id`, `next_run_times[]`, `last_run_time`, `can_run_manually` and
  `can_delete`. A plugin of `GET /ps/plugins/installed` has its shown name in
  `release.display_name`, its short text in `release.interface.short_description` and its maker in
  `release.interface.developer_name`. `POST /files/library` with `{limit, cursor}` alone answers
  `{items, cursor}`; an item has `id`, `file_id`, `file_name`, `mime_type`, `file_size_bytes`,
  `library_file_category`, `state`, `directory_id`, `origination_thread_id`,
  `origination_message_id`, `updated_at` and `trashed_at`.
- **Space (`/space`, LIVE).** `POST /files/library` with `ranking_enabled`, `home_tab`,
  `include_sites`, `include_site_projects`, `include_pinned_sites` and `cursor` answers
  `{home_incomplete_site_sources, items, cursor, home_items: [{key, aliases, node, favorite,
  last_used_at, current_version}]}`. `GET /spaces/v2?limit=100&include_edit_hint=false` answers
  `{items: [{id, backing_type, root_directory_id, root_page_id, symbol, name, interaction_mode, …}],
  next_cursor, next_page_source, archive_retention_days}`. `GET /files/library/storage/usage` answers
  `{plan_type, limit_tier, used_bytes, allowed_bytes, remaining_bytes, is_over_limit,
  breakdown_by_file_type, breakdown_by_source}`. `GET
  /files/library/favorites?limit=1&include_sites=true` answers `{items, cursor,
  metadata_refresh_keys}`. `POST /files/library/favorites/status` with `target_refs: [{type,
  library_file_id}]` answers `{items: [{target_ref, availability, retryable, favorite}]}`. `GET
  /files/library/directories/path?directory_id=` answers `{items: [{access_kind, id, name,
  parent_directory_id, is_root}]}`. The view also reads `GET /files/library/mounted/capabilities`,
  `GET /pages/{page id}`, `GET /pages/sharing-badges?page_ids=` and `GET /pages/child-hints?page_ids=`,
  and sends `POST /ps/apps/batch` (`app_ids`, `include_tools`) and `POST /aip/connectors/batch`.
  BUNDLE: the writes are under `/spaces/v2/{id}`, `/files/library/files/{id}` and `/pages/{id}`.
- **Plugins (`/plugins`, LIVE).** `GET /ps/plugins/installed?limit=1000&includeExtensions=true`
  answers `{plugins: [{id, name, scope, status, enabled, release, …}], pagination: {limit,
  next_page_token}}`. `GET /ps/plugins/home` answers `{sections: [{id, url_slug, title, description,
  plugins}]}`. The view also reads `GET /ps/plugins/list?scope=USER&limit=9`, `GET
  /ps/plugins/canonical-app/{app id}`, `GET /ps/plugins/{plugin id}` and `GET /plugins/{plugin
  id}/instances?scope=USER&limit=50`. BUNDLE: `POST /ps/plugins/{plugin id}/install`, `/uninstall`
  and `/enable`, and `/ps/plugins/search`.
- **Sites.** The rail of this page had Dot, Space, Plugins and More, and no Sites. The page sent `GET
  /websites/pinned?limit=20` (LIVE); the view was not opened. BUNDLE: `GET /websites`,
  `/websites/{project id}`, `/websites/shared` and `/websites/access`; `POST /websites/{project
  id}/versions/{version id}/publish`; `/websites/{project id}/share_access`. A publish makes a public
  site, so it was not sent.
- **Dot (`/dots/…`, LIVE, nothing typed).** `GET /tbo?limit=10&include_room_preview=false` answers
  `{items, cursor}`; `GET /tbo/{tbo id}` and `/tbo/by-thread/{id}` read one agent. `GET
  /messaging/rooms/{id}` and `/messaging/rooms/{id}/messages?limit=20` (also 32) read the thread:
  `{items: [{id, created_at, updated_at, role, account_user_id, content, message_metadata, reactions,
  reply_to, deleted_at, …}], prev_cursor, next_cursor}`. Its opening alone sends `POST
  /messaging/rooms/{id}/aeon/prepare` (`202`) and `POST /messaging/rooms/{id}/live`. `GET
  /messaging/rooms/{id}/messages/{message id}/elicitation` answers `{aeon_id, elicitation: {request_id,
  thread_id, turn_id, params, status}, request_fingerprint, can_respond, runtime_status}`. The profile
  panel reads `/tbo/{tbo id}/activity/header`, `/activity/topics`, `/activity/topics/{topic id}/items`,
  `/threads`, `/channels/slack` and `/channels/email`. BUNDLE: a message is `POST
  /messaging/rooms/{id}/messages`; it was not sent.
- **Scheduled tasks (BUNDLE; the lists are LIVE).** `POST /automations/save` with `{jawbone_id, title,
  is_enabled, prompt, schedule, default_timezone, notifications_enabled, email_enabled}`; `POST
  /automations/set_status` with `{jawbone_id, is_enabled}`; `POST /automations/remove` with
  `{automation_id}`; `POST /automation/{automation id}/run` with `idempotency_key`; `POST
  /automations/query`; `GET /automation/{automation id}/runs`, `/runs/latest` and
  `/latest_backing_run`. None was sent: each acts on a task of the owner.
- **Permission of a tool call (BUNDLE).** The approval card of a reply has `actions[]` of type `allow`,
  `always_allow`, `deny` (each with `target_message_id`) or `oauth_redirect`. The answer is a normal
  `f/conversation` send with an empty prompt and one message: `author: {role: "tool", name: <the
  recipient of the call, for example api_tool.call_tool>}`, an empty text, `recipient: "all"`, and
  `metadata.jit_plugin_data.from_client` with `type`, `target_message_id`, `remember_answer` and
  optionally `user_took_over`. The other form is `metadata.codex_mcp_elicitation_response` with
  `action`, `request_id`, `target_message_id` and `persist` or `content`. LIVE, 2026-12-24: in a
  disposable Instant chat a write call of the GitHub connector (a comment on an issue number that does
  not exist) ran with no card, and GitHub answered 404. This account showed no permission card for that
  write call, so the card and its `deny` request are not observed.
- **Tools of a chat (LIVE).** The conversation body has `disabled_tool_ids` (a list, empty in the body
  that was read), `conversation/init` takes `system_hints`, and a model of `GET /models` has
  `enabled_tools`. BUNDLE: a chosen tool of the composer goes into `system_hints`, for example
  `picture_v2`. A change of the on or off state of a tool was not observed: it is a setting of the
  owner.
- **GPTs.** Custom GPTs ended on 2026-12-11 at 10:00 Pacific time, and a workspace with a deferral ends
  on 2027-02-28 (help article 20001519). `GET /gizmos/{gpt id}` of the one GPT of the account answers
  `200` `{gizmo: {…, migrated_plugin_id}, tools, files, …}`; a public GPT answers `404` `{detail}`;
  `GET /gizmos/discovery` answers `{cuts: [{info, list: {items, cursor}}], workspace_filtered, locale}`.
  Opening `/g/{gpt id}` reads `GET /gizmos/{gpt id}/migrate/plugin` (`{deleted_plugin_id,
  gizmo_config_id}`), sends `conversation/init` with `gizmo_id`, and goes to the plugin page, which has
  no composer (LIVE). So no first send with a GPT can be observed on this account.
- **Canvas (BUNDLE).** The scripts have only `GET /shared_textdocs`, `DELETE /shared_textdocs` and
  `DELETE` and `POST …/report` of `/textdoc/shared/{id}`. The stored form cannot be observed without a
  canvas chat, and the account shows none.
- **Dictation and voice (BUNDLE).** Dictation is `POST /transcribe` (multipart), which answers `{text}`,
  and `POST /dictation/upload-asset`. A voice conversation uses `POST /conversation/voice/status`,
  `/realtime/status` and `/realtime/wm`, and `GET /settings/voices`. UI: the composer of a new chat, a
  chat, a temporary chat and a project had "Dictate" and Send and no voice conversation control.
  Neither was started.
- **Citation chip.** The page of a disposable chat with a web search stayed empty in three loads, so the
  chip was not seen live. Help article 9237897: a citation opens its source, a desktop hover previews
  it, and Sources lists all of them; it does not describe the look of the chip.

## Writes and streaming (REPO unless marked)

- **Send a message:** `POST /backend-api/f/conversation` answers `200` with `text/event-stream`.
  Each event is a line `data: {json}`. The stream ends with `data: [DONE]`. Application
  failures arrive **inside the HTTP-200 stream** as an event carrying `error_code` and
  `conversation_id`; `conversation_too_large` is the code this project recognises. (`extension/fiber.js`,
  `scripts/test-conversation-error-protocol.mjs`)
- **The send request.** The body of `POST /backend-api/f/conversation` has `action: "next"`,
  `model`, `thinking_effort` (absent for a model with no effort), `conversation_id` (absent
  for a new chat), `parent_message_id` (`client-created-root` for a new chat), and
  `messages[0]` with a client-made `id` and the full text in `content.parts[0]`. A text of
  14,746 characters with Markdown was in the body complete. (WIRE)
- **Regenerate (INTERCEPTED and LIVE, 2026-12-04).** The entry Retry in the More actions menu
  of a reply makes the page send `f/conversation` with `action: "variant"`,
  `regeneration_source: "try_again"`, `variant_purpose: "comparison_implicit"`,
  `enable_message_followups: true`, the `conversation_id`, `parent_message_id` = the id of the
  user message above the reply, `messages: []` and `client_prepare_state: "none"`; the body has
  no `turn_attribution` and no `local_function_names`. The same body from outside a page, with
  the tokens of a new-chat page, answers `200 text/event-stream`, and the chat then has a
  second reply below the same user message. The same menu has Branch conversation. On 2026-12-24 the
  page sent `variant_purpose: "none"`, its answer was `200 text/event-stream` (LIVE), and the entry had
  the name "Branch in new chat".
- **Edit (LIVE, 2026-12-04).** A second `action: "next"` send with the `parent_message_id` of
  an existing user message's parent makes a sibling of that message with its own reply; the
  stored mapping holds both branches.
- **Edit control of the page (LIVE, 2026-12-24, disposable chat).**
  Send in the edit field reads `GET conversation/{id}/messages/{message id}/edit-revision?
  expected_current_node={node}&mode=replace_latest`, which answers `200` `{history_revision,
  parent_message_id}` (LIVE). A dialog says "You'll lose ChatGPT's original reply with this edit". Its
  Send sends `f/conversation` with `action: "next"`, `conversation_id`, no `parent_message_id`, `edit:
  {mode: "replace_latest", prompt_id, history_revision}`, `model_selection: {picker, group_id, model,
  thinking_effort, service_tier}` and `messages[0]` with a new id. The answer is `200 text/event-stream`; the new
  message and its reply then stand in the place of the old ones, and the new message has no See
  versions. When the chat had only its first user message (with two replies), the same read answered
  `409` `{detail: "invalid_edit_target"}`. The page then showed no dialog and sent the form with
  `parent_message_id: "paginated-root:{conversation id}"` and no `edit`. The new message and its reply
  came below the old ones, also after a reload, and the next `edit-revision` read gave the old reply
  as the parent of the new message. BUNDLE: `replace_latest` is for the
  last user message; an earlier one uses `branch_before_prompt` and `branching_from_conversation_id`.
  Refusals are `409` `ambiguous_edit_target`, `edit_target_continued`, `invalid_edit_target` or
  `stale_prompt_edit`, and `404` `prompt_edit_revision_unavailable`; another `404` makes the page use
  the form with `parent_message_id`.
- **First send in a project (2026-12-24, the send was stopped in the browser).** `f/conversation` has
  `gizmo_id: "g-p-…"` and `conversation_mode: {kind: "gizmo_interaction", gizmo_id}`, and the header
  `chatgpt-project-id` (INTERCEPTED). `f/conversation/prepare` has the same two fields and
  `conversation/init` has `gizmo_id`; both answered `200` (LIVE). For a GPT the scripts use the same
  `gizmo_id` and no project header (BUNDLE).
- **Acceptance.** Status `200` with content type `text/event-stream` means that the server
  took the message. The page route then changes to `/c/{conversation id}` for a new chat, and
  the message-existence call answers `present`. (WIRE)
- **What the power control sends.** Read from send requests on 2026-11-25. The model names
  change when ChatGPT replaces its models. (WIRE)

  | Position | `model` | `thinking_effort` |
  | --- | --- | --- |
  | Instant | `gpt-6-2` | absent |
  | Medium | `gpt-6-2-thinking` | `standard` |
  | High | `gpt-6-2-thinking` | `extended` |
  | Extra High | `gpt-6-2-thinking` | `max` |
  | Pro | `gpt-6-pro` | absent |

  On 2026-12-04 (headless page, sends stopped in the browser): Instant gives `gpt-6-2` and no
  `thinking_effort`; Medium chosen on the control gives `standard`; Extra High gives `max`;
  Pro gives `gpt-6-pro` and no `thinking_effort`. A fresh page at the saved Medium position
  sends no `thinking_effort`. The control is a slider (`aria-label="Power"`, "Medium, 2 of 5",
  ArrowLeft and ArrowRight) in the menu of the button "Select ChatGPT model". **The page saves
  the position to the account:** a new profile opens at the position that the last page chose.
  A send from outside a page with `model: "gpt-6-2"` and no `thinking_effort` got a reply
  with `model_slug: "gpt-6-2"` (LIVE, disposable chat).

- **Before a send:** the page calls `sentinel/chat-requirements/prepare` and `finalize`,
  `POST /backend-api/conversation/init`, and `POST /backend-api/f/conversation/prepare` (200,
  PAGE, WIRE). The page sends `f/conversation/prepare` with the model and effort when text is
  typed. It does not send it again when the power control moves, so that call does not show
  the setting of the send. (WIRE)
- **A conversation that is too long.** The page's own load answers `413` with
  `detail.code: conversation_length_exceeds_limit`, or the send stream carries
  `error_code: conversation_too_large`. (REPO, 2026-11-19)
- **After a reload in a running turn:** `POST /backend-api/f/conversation/resume` answers
  `404` with `tokenless_resume_unavailable`. The turn continues on the server. (WIRE)
- **A turn with connector tools needs no page.** It runs to its end after the page that sent
  the message closes. (LIVE, 2026-11-25; `docs/tabless-generation-experiment-2026-09-09.md`)
- **Archive:** `PATCH /backend-api/conversation/{id}` with JSON `{"is_archived": true}`. A
  following `GET` shows `is_archived: true`. A `404` on `GET` or `PATCH` means the chat is gone.
  (`scripts/live-chatgpt-workstream.mjs`)
- **Chat and project management.** Rows are PAGE (2026-11-25) unless marked. Each PAGE row is the
  request the page sent when a menu action was clicked in a signed-in tab. A fetch wrapper in the
  tab recorded each request and answered it with a fake `200`, so the server never received it. A
  later `GET` showed every chat and project unchanged. The answers of
  the server are in the bullets below the table, dated 2026-12-02 to 2026-12-24. A successful pin is
  the one row with no observed answer.

  | Menu action | Request | Body |
  | --- | --- | --- |
  | Delete (chat) | `DELETE /backend-api/conversation/id/{id}?delete_generated_artifacts=true&delete_uploaded_artifacts=true` | none |
  | Archive | `PATCH /backend-api/conversation/{id}` | `{"is_archived": true}` |
  | Pin | `PATCH /backend-api/conversation/{id}` | `{"is_starred": true}` |
  | Unpin (INTERCEPTED, 2026-12-02; row menu and the hover button "Unpin chat") | `PATCH /backend-api/conversation/{id}` | `{"is_starred": false}` |
  | Rename project (LIVE, 2026-12-02; see below) | `PATCH /backend-api/projects/{project id}` | `{"emoji", "instructions", "name", "theme"}` |
  | Rename (chat) | `POST /backend-api/conversation/id/{id}/rename` | `{"title": "…"}` |
  | Move to project | `PATCH /backend-api/conversation/{id}` | `{"gizmo_id": "g-p-…"}` |
  | Remove from project | `PATCH /backend-api/conversation/{id}` | `{"gizmo_id": ""}` |
  | New project | `POST /backend-api/projects` | `{"name", "instructions": "", "emoji": null, "theme": null, "memory_scope": "unset"}` |
  | Delete project | `DELETE /backend-api/gizmos/{project id}` | none |

  - Delete chat cannot be undone. Its dialog says "This will permanently delete … This can't be
    undone."
  - Delete project also deletes **every chat in the project**. Its dialog says so. Move the chats
    out first to keep them.
  - The Move to project menu does not list the chat's current project.
  - Pinning is `is_starred` on the conversation, and `GET /backend-api/pins?item_type=conversation`
    lists pinned chats with `pinned_at`. (LIVE)
  - **Server responses of 2026-12-02 (LIVE).** A pin when 10 chats are pinned answers `429`
    `{"detail":"You have reached the maximum number of pinned conversations. You cannot pin more
    than 10 conversations."}` and changes nothing; the page then reads `GET
    /backend-api/pins/content?include_checkpoint_cdn=true&prefer_lite_checkpoint=true` again. A
    `PATCH {"is_starred": false}` to a chat that is not pinned answers `200` `{"success": true}`;
    after it the batch item of that chat has `is_starred: false`, where before the key was absent.
    The bundle retries a pin after 1, 2 and 4 s on a `404` `conversation_inaccessible`. A successful
    pin and a real unpin of a pinned chat are not observed.
  - **Server responses of 2026-12-04 (LIVE, disposable chats, from outside a page).**
    `DELETE /backend-api/conversation/id/{id}?delete_generated_artifacts=true&delete_uploaded_artifacts=true`
    answers `200`, and so does the same request with no query (the "Delete files" option off;
    BUNDLE: the page adds the two parameters only when its `deleteArtifacts` is true); after
    either, `GET /backend-api/conversation/{id}` answers `404` with
    `detail.code: conversation_deleted` and `detail.message: "Conversation has been deleted.
    Start a new chat."`, and the batch call still returns the item. A `PATCH` to a deleted chat
    answers the same `404`. `PATCH {"is_visible": false}` also answers `200` and deletes the chat.
    `PATCH {"is_starred": false}` answers `200` and the batch item shows `is_starred: false`.
    `POST /backend-api/pins/conversation/{id}` with 10 pinned items answers `429` `{"detail":"You
    have reached the maximum number of pinned items. You cannot pin more than 10 items."}`;
    `DELETE /backend-api/pins/conversation/{id}` answers `200` `{"success": true}`. BUNDLE
    (2026-12-04): the page has `POST` and `DELETE /pins/{item_type}/{item_id}` next to the
    `PATCH`. A successful pin is not observed: the account has 10 pinned items.
  - **Attach a file (PAGE and LIVE, 2026-12-04, disposable chat and files).** The page, given a
    file in its "Attach files" input, sends three requests:
    1. `POST /backend-api/files` with `file_name`, `file_size`, `mime_type`, `use_case:
       "my_files"`, `entry_surface: "chat_composer"`, `store_in_library: true` and
       `library_persistence_mode: "opportunistic"`. It answers `status: "success"`, `file_id` and
       a short-lived signed `upload_url` on `*.oaiusercontent.com`. A refusal answers
       `status: "error"` with `error_code` (the scripts name `over_user_quota`, `file_empty` and
       `file_zero_bytes`).
    2. `PUT <upload_url>` with the bytes and the headers `x-ms-blob-type: BlockBlob`,
       `x-ms-blob-content-type` and `Content-Type`; the store answers `201`.
    3. `POST /backend-api/files/process_upload_stream` with `file_id`, `file_name`, `mime_type`,
       `use_case`, `index_for_retrieval: true` and `metadata.store_in_library`. It answers
       `text/event-stream` with one JSON object for each line and no `data:` prefix. The events
       are `file.processing.started`, `file.processing.file_ready`, `file.indexing.started`
       (whose `extra.metadata_object_id` is the `libfile_…` id of the library) and
       `file.processing.completed`.

    The send names the file in `messages[0].metadata.attachments` as `{id, library_file_id,
    mime_type, name, size, source: "local"}`. From outside a page, these three requests and a send
    with the attachment gave a reply that quoted the file. The file stays in the library
    (`GET /files/library/recents`) until the delete of its chat with
    `delete_uploaded_artifacts=true`, or `DELETE /files/library/files/{libfile}?file_id=…&
    file_name=…&soft_delete=false`, which the scripts send for a permanent delete and which
    answered `{"success": true}`.
  - **Selection of a response (BUNDLE and LIVE, 2026-12-04, disposable chat).** The page sends
    `PATCH /backend-api/conversation/{id}` with `{"current_node_id": <the newest node below the
    chosen response>}`. From outside a page, on a chat with a regenerated reply, the request with
    the first reply answered `200`, and the next read of the chat had it as `current_node`.
  - **Share (BUNDLE, 2026-12-04).** `POST /backend-api/share/v2/create` with
    `{"conversation_id", "current_node_id", "is_anonymous": true}` answers `share_id`,
    `share_url` and `current_node_id`; `PATCH /backend-api/share/{share_id}` with
    `current_node_id`, `highlighted_message_id`, `is_anonymous` and `is_public: true` updates a
    link.
  - **Share and shared links (2026-12-24).** The scripts give the writes; none was sent, because a link
    is public (BUNDLE). `POST /share/create` and `POST /share/v2/create` answer `share_id`, `share_url`,
    `current_node_id`, `is_public`, `is_visible`, `title`, `moderation_state`, `is_anonymous` and
    `highlighted_message_id`. Share prompt is `POST /share/post` with `attachments_to_create:
    [{conversation_id, kind: "prompt", message_ids}]`, and the answer has `post: {id, permalink,
    permissions: {share_setting}}`. The deletes are `DELETE /share/{share_id}`, `/share/post/{id}` and
    `/textdoc/shared/{id}`; "Delete all" is `DELETE /share/all` with `{"confirm": true}`, `DELETE
    /shared_textdocs` and `DELETE /share/posts/mine`. The lists answer `200` (LIVE): `GET
    /shared_conversations?order=created` with `{items: [{id, title, conversation_id, shared_by,
    first_opened_at, last_opened_at, …}], total, limit, offset}`; `GET /share/posts/mine?limit=10` with
    `{items: [{id, posted_at, text, attachments[], permalink, permissions, …}], cursor}`; `GET
    /shared_textdocs` with `{shared_textdocs: []}`.
  - **Lock (BUNDLE, 2026-12-24).** The dialog "Lock this chat?" asks for a PIN of four digits. `POST
    /locked_chats/unlock` with `{pin, pin_confirmation}` answers `project_id` (refusals 400, 403, 409,
    423 and 429); then `POST /conversation/{id}/lock` with `{}` and the headers `ChatGPT-Account-ID` and
    `chatgpt-project-id`. `POST /conversation/{id}/unlock_permanently` removes the lock. `GET
    /locked_chats/status` answers `200` `{has_pin, project_id, pin_lockout_retry_after_seconds,
    pin_reset_status, pin_reset_id}` (LIVE). Lock was not clicked through: the first use sets a PIN for
    the account.
  - **Many chats (BUNDLE, 2026-12-24).** The scripts have the texts "Archived # chats" and "# failed"
    with a count for each chat, and no request for a selected set was found. `PATCH /conversations` acts
    on all chats of the account: `{is_archived: true}`, `{is_visible: false}`, or
    `{delete_confirmation: "prepare"}` with the header `X-OpenAI-Bulk-Delete-Request-ID`.
  - **Personalization and memory (BUNDLE, 2026-12-04).**
    - The custom instructions save is `PATCH /backend-api/user_system_messages` with the whole
      personalization object as the body (`GET /user_system_messages` reads it).
    - The delete of one memory is `DELETE /backend-api/memories/{memory_id}`. It answers
      `success`; a `404` or the code `memory_not_found` means already deleted. `GET /memories`
      lists them.
    - The memory switch off sends `PATCH /backend-api/settings/account_user_setting?feature=m3m&value=false`,
      also `feature=memory_in_search&value=false` when that is on, and then
      `POST /backend-api/memories/about_you/summary/cache/delete` with `{"disableMemory": true}`.
      Each account setting is a `PATCH settings/account_user_setting` with `feature` and `value`
      in the query (also `chat_theme` and `model_picker_reasoning_effort_visibility`).
  - **Read aloud (LIVE, 2026-12-24, disposable chat).** A click on "Read aloud" of a reply sends
    `GET /backend-api/synthesize?conversation_id={id}&message_id={id}&format=aac`, which answers `200`
    `audio/aac`. BUNDLE: for a text that is not stored, `POST /backend-api/read-aloud/synthesize?format=`
    with `text`; a `422` `unsupported_audio_format` makes the page ask again with no format.
    `POST /backend-api/pronunciation/synthesize?format=mp3` is the pronunciation of a word, not Read
    aloud.
  - **Move to and remove from a project (LIVE, 2026-12-04, disposable chat, from outside a
    page).** `PATCH /backend-api/conversation/{id}` with `{"gizmo_id": "g-p-…"}` and then with
    `{"gizmo_id": ""}` answer `200`; the first page of
    `GET /backend-api/gizmos/{project id}/conversations?cursor=0` has the chat after the move and
    not after the removal. The batch item of a chat in a project has `gizmo_id` and
    `conversation_template_id` (LIVE, 2026-12-24).
  - **Answers of the menu writes (LIVE, 2026-12-24, disposable chats and projects, from outside a
    page).** Rename, Archive, Unarchive, Move to project, Remove from project and Delete (chat) each
    answer `200` `{"success": true}`; Delete project answers `200` `{"deleted": true}`. Rename, a move
    and a removal change `update_time` of the chat; Archive and Unarchive do not. New project answers
    `200` `{resource: {gizmo, …}}`. After Delete project, `GET gizmos/{project id}` answers `404` "This
    project can't be found. Check the link and try again."
  - **Branch in new chat (UI and LIVE, 2026-12-04, disposable chat).** Branch conversation of
    the More actions menu of a reply is a submenu: Branch into Work mode, Branch in new chat.
    Branch in new chat sends `POST /backend-api/conversation/new_branch` with
    `{"conversation_id", "message_id": <the reply>}`; the answer is `{"conversation": {...}}`, a
    copy of the chat up to that reply with a new `conversation_id`, title `Branch · <title>`.
    That chat is not stored: its read answers `404` and no list has it. The page opens it at
    `/c/local-chatgpt:<uuid>`. Its first send is `f/conversation` with `action: "next"`, no
    `conversation_id`, `parent_message_id` = the reply, and `branching_from_conversation_id`
    and `branching_from_message_id`. From outside a page that send alone, with no
    `new_branch`, answered `200` and made a new stored chat.
  - **Stream of the first send of a branch (LIVE, 2026-12-24, disposable chat).** After the resume
    token the stream gives each message of the copied history as one finished message on its own
    channel, the visible questions and replies of the original chat with their original ids too. Then
    come the new user message, its `input_message` event and the reply. The `conversation_id` is
    that of the new chat from the first event.
  - **Stop (BUNDLE and LIVE, 2026-12-04).** The page calls `POST /backend-api/stop_conversation`
    with the conduit token header. From outside a page, with the headers of the send and the
    body `{"conversation_id": "…"}`, it answers `200` while the reply streams; the stream then
    ends with its terminal event, and the stored reply has the text up to the stop (690
    characters of a reply that was asked to be far longer).
  - **Stop, corrected (BUNDLE and LIVE, 2026-12-23).** The page sends `{conversation_id,
    exclude_async_types: []}`. It adds `turn_exchange_id` only when it holds a best-of-n turn
    identity. Its `x-conduit-token` is the stop token that it received for the stream, else
    the token of the prepare answer. A `200` is not evidence that the turn stopped. Five stops
    of Instant temporary turns from outside a page: with the headers of a session read, one
    answered `200` and the turn did not stop. With the headers of the send and only
    `conversation_id`, two answered `200`; one turn ended after 1012 characters, and the other
    ran to its normal end. With `turn_exchange_id` of the user message, one answered `409`.
    With the body of the page and the `x-conduit-token` of the answer to the send, one
    answered `200`, and the stream ended at once. That run changed the body and the token
    together, so it does not show which of them is necessary. The stream gives the end in one
    event: `replace` of `/message/status`, `replace` of `/message/end_turn`, and `append` to
    `/message/metadata` of an object with `finish_details`. Its type is `interrupted` with the
    reason `client_stopped` after a stop, and `stop` after a normal end.
    A stop that was sent about 1 s after the send was accepted, before the first answer text,
    answered `200`. The stored conversation then had the user message as `current_node`,
    `async_status` 4 and no assistant message, unchanged more than 5 minutes later. (LIVE,
    2026-12-24)
  - **Pins lists (LIVE, 2026-12-02).** `GET /backend-api/pins?item_type=conversation` answers a bare
    array of `{item_type, item, pinned_at, is_goal_conversation, shows_goal_icon}`. On load the
    page also reads `item_type=project`, `item_type=gizmo` and `item_type=feature`. The Pinned
    section of the sidebar holds chats, projects and GPTs (UI).
  - **Chat row menu (UI, 2026-12-02).** Pin or Unpin, Rename, Share, Lock, Move to project, Remove
    from project (in a project), Archive, Delete.
  - **Project rename (UI and LIVE, 2026-12-02).** The project menu (UI) has Project settings, Pin project,
    Share project, Rename project, Project home and Delete project. Save in the Rename project
    dialog sends `GET /backend-api/gizmos/{project id}` (`200`, the whole project), then
    `PATCH /backend-api/projects/{project id}` with the new `name` and the current `emoji`,
    `instructions` and `theme`. `memory_scope` is not sent on a rename; the bundle sends it when it
    is set. The answer is `200` `{resource: {gizmo, tools, files, product_features, …}, error,
    sharing_targets}`; `gizmo.short_url` follows the new name and `version_updated_at` is the time
    of the change. The page reports a failure when `error` is not null. (LIVE, BUNDLE)
  - **Project settings and files (LIVE, 2026-12-24, disposable projects).** `PATCH
    /projects/{project id}` needs `name`, `emoji`, `theme` and `instructions` together; without one of
    them it answers `422` with `detail[]` "Field required". With the four and `memory_scope:
    "project_v2"` it answered `200`, and `GET /gizmos/{project id}` then had that scope and
    `memory_enabled: false`; `global` answered `200` and set both back, each other value answers `422`, and a
    change without the field keeps the scope (LIVE, 2026-12-24). The answer `resource.gizmo` holds the new
    settings; a new project made with `memory_scope: "unset"` had `global`. `GET
    /projects/{project id}` answers `405`; the read is `GET /gizmos/{project id}`. It answers `{gizmo,
    tools[], files[], product_features, …}`, and the settings are `gizmo.instructions`,
    `gizmo.display.name`, `gizmo.display.emoji`, `gizmo.display.theme` (null when not set, except
    the name; observed `book` and `#0088FF`) and `gizmo.memory_scope`. An item of `files[]` has `id`,
    `file_id`, `name`, `type`, `size`, `created_at` (RFC 3339), `last_modified` (milliseconds),
    `location`, `metadata`, `library_file_id`, `file_size_tokens` and `file_response_type`. The page adds a file
    in three requests: `POST /files` with `file_name`, `file_size`, `mime_type`, `gizmo_id`, `use_case:
    "gizmo"`, `reset_rate_limits`, `supports_direct_azure_multipart` and `timezone_offset_min`; `POST
    /files/process_upload_stream` with `entry_surface: "project_sources"`, `file_id`, `file_name`,
    `gizmo_id`, `index_for_retrieval`, `mime_type` and `use_case`; and `POST /projects/{project
    id}/files` with `files: [{file_id, last_modified, location: "fs", name, size, type}]`. `DELETE
    /projects/{project id}/files/{file_id}` removes it. The last two answer `200` `{resource, …}`.
  - **Project page (UI and LIVE, 2026-12-24).** A project opens at `/g/{project id}/project` with Share,
    Chats and Sources. Its chats are `GET /gizmos/{project id}/conversations?limit=50&owned_only=false&
    include_local_thread_placeholders=true` (the sidebar uses `limit=5`), which answers `{items[],
    cursor}`; the items also have `owner`. BUNDLE: "Project home" is a menu text, and no request of its
    own was found. Share project is `POST /projects/share` with `{project_id, add_or_replace: [{type,
    capabilities}], remove: []}`, which answers `{resource, error}`; it was not sent, because it shares
    the project.
- **Versions of a message (UI and LIVE, 2026-12-02).** The thread has no inline version control
  (UI). A user message has Copy message, Share prompt, See versions and Edit message. See versions sends
  `GET /backend-api/conversations/{id}/versions?message_id={user message on the current branch}`,
  which answers `200` with an array of the versions that are not current; each is an array of
  message objects (user, assistant). A Versions dialog then moves between versions with no
  request, and it sends no change of `current_node`: after a reload the server branch is the same.
  So the Versions dialog of a user message does not persist a selection. BUNDLE (2026-12-24): a reply
  whose prompt has two or more replies has the buttons "Previous response" and "Next response" with a
  count; a click sends `PATCH /conversation/{id}` with `current_node_id`. That request from outside a
  page is LIVE (see Selection of a response). LIVE (2026-12-24, disposable chat): after Retry in the
  More actions menu gave a second reply, the page showed neither button, also after a reload. It showed
  See versions on the user message, and its dialog held the first reply as "Version 1" with Previous
  version, Next version, Return to current version and Branch in new chat.
- **Branch in new chat (INTERCEPTED, 2026-12-02).** In the Versions dialog, on a version that is not
  current: `POST /backend-api/conversation/new_branch` with `{"conversation_id", "message_id"}`, where
  `message_id` is the last assistant message of the chosen version. The bundle reads `conversation`
  from the response. The answer is in the bullet Branch in new chat of 2026-12-04 above.
- **Opening a chat (LIVE, 2026-12-02).** The page sends `GET
  /backend-api/conversations/{id}?num_turns=10&include_has_versions=true` (the last 10 turns),
  `POST /backend-api/conversation/init` with `{conversation_id, conversation_origin, gizmo_id,
  requested_default_model, system_hints, timezone, timezone_offset_min}`, and `POST
  /backend-api/amphora/clear_settings_cache`.
- **Unread (LIVE, 2026-12-02).** `async_status` 4 is not cleared by opening a chat: two chats with
  status 4 kept it after the page opened them, with `update_time` unchanged. The page sends no
  request that clears it and shows no unread mark in the sidebar. The bundle uses `async_status`
  4 only to decide whether to resume or poll the stream on load. In one list of 100 chats, 25 had
  status 4, 6 had status 3, and 69 had none.
- **Search dialog (UI; requests LIVE; 2026-12-02).** The sidebar Search button opens a dialog "Search your chats,
  projects, images, documents, and spaces" with the field in focus. With an empty query it shows
  one group, "Recent chats", with 6 rows: the first 6 recent chats of the sidebar that are not
  pinned, title and icon only. Opening sends `POST /backend-api/global/search/open` (`204`, no body)
  and `POST /backend-api/aip/connectors/links/list_accessible` (`{links: [...]}`); no list request.
- **Account controls (UI; requests LIVE; 2026-12-02).** A left icon rail holds Home, Space, Scheduled, Plugins,
  Explore, Sites, a Usage button and the profile avatar; the sidebar panel has no footer. The
  sidebar panel has New chat, an assistant entry, Pinned, Projects (with "Show more") and Recents.
  The record does not say whether Recents has groups by time. The Usage
  menu shows the plan as the usage source, "Weekly limit" with the share left, "Credits" and "Manage
  usage", with no new request. The avatar shows initials only. Its menu has the account (name,
  plan label), Upgrade plan, Personalization, Profile, Settings, Help and Log out. Opening it sends
  `GET /backend-api/profiles/me/stats/streak` (`{current_streak_days}`), `GET
  /backend-api/user_segments` (`{segments}`), `GET /backend-api/pageConfigs/usage_limits` (four
  booleans) and `GET /backend-api/wham/accounts/check` (`{accounts: [{id, account_user_id,
  account_user_role, structure, plan_type, is_zdr, …}]}`). The plan label can differ from
  `plan_type`.
- **Page-side file reads:** the page calls `files/download/{file id}?download_intent=false&inline=true`
  and `estuary/content?id={file id}&…` for attached files. (PAGE)
- **File reads with the session (LIVE; 2026-12-24).** `GET /backend-api/files/download/{file id}` answers
  200 with `{status: "success", download_url, file_name, file_size_bytes, mime_type, metadata, …}`, of
  which every field after `download_url` can be null. It answered so for a text file and an image of the
  owner, an image that a tool opened and a ZIP file that an app returned; the last three reads carried
  `conversation_id={chat}&inline=false`. `download_url` is a signed `/backend-api/estuary/content?id=…&ts=…&sig=…`
  address on `chatgpt.com`; a read of one with the session answered 200. A file that a reply names with a
  `sandbox:/mnt/data/…` link answers the same form from `GET
  /backend-api/conversation/{chat}/interpreter/download?message_id={message}&sandbox_path={path}`,
  observed for a file that the reply wrote on 2026-10-03. A read for a chat that ChatGPT no longer holds answers 404,
  `detail.code` `conversation_not_found`.
- **Image pointers.** `asset_pointer` is `file-service://{file id}`, `sediment://{file id}` or
  `sediment://{hex}#{file id}#p_{page}.{hash}.jpg`. The last form names a page image of a document: the
  read of its file id gave the whole PDF, not the image (LIVE, 2026-12-24). The read that gives the page
  image is not known.

## Standalone driver boundary

A driver that calls these backend routes directly has a different architecture from one that
automates ChatGPT in Chromium. Browser automation needs page observation and control. A standalone
backend driver can perform those duties without a page:

- Consume the send stream and conversation bodies instead of reading the DOM and React state.
- Join requests to conversation ids in the app instead of maintaining tab and browser journals.
- Send messages and archive conversations through backend routes instead of browser commands.
- Run without MV3 worker suspension, discarded tabs, frozen renderers, or tabless sleep/wake
  machinery.

The Chrome extension then becomes optional presentation integration for people who use
`chatgpt.com` directly: richer tool rows, page controls, and the popup overview. The app can render
its own recordings without the extension. The MCP server, local permissions, workstream ownership,
session recording, agent coordination, and Compact & Resume transactions remain app
responsibilities.

A backend driver must obtain and renew credentials, parse errors inside HTTP-200 event streams,
and reconcile interrupted sends by conversation and message identity instead of repeating a send
blindly. It must read the final conversation state because `stream_status` alone does not prove
terminality. The history-detail budget also limits recovery reads. This document records the observed
protocol; it does not establish that those driver duties are already implemented.

Embedding Chromium or controlling it over CDP retains the browser-automation boundary. Running the
extension inside an embedded browser changes its host, not its role.

## Machine-readable specification

`docs/chatgpt-backend-api.openapi.json` is an OpenAPI 3.1 description of the API. It holds every
call the page's JavaScript makes to the backend: method, path, path
parameters, the query and body keys the call site names, and `x-evidence` for what else confirms
the operation. Types, enums and response schemas are filled in only where a live request or an
archived body confirmed them (the sidebar list, batch, `stream_status`, the conversation body,
and the 429 response). An empty schema means the type is unknown. A listed operation exists in
the client; it does not prove the server accepts the call for this account. Do not call one
without first observing the page call it. Regenerate it with `scripts/chatgpt-openapi.py`; the
file is generated, so edit the script's `OBSERVED` table, not the JSON.

The bundle also contains a route-label table used for the page's own telemetry, which pairs
these route shapes with IDs: `conversations` (CONV-02), `conversation/{id}/stream_status`
(CONV-05), `conversation/{id}` (CONV-03), `conversations/{id}` and `conversations/{id}/messages`
(CONV-26). The routes `conversation/{id}` and `conversation/{id}/stream_status` are separate
routes from `conversations/{id}`.

The page builds a request URL by joining a base (`https://chatgpt.com/backend-api`) with a
relative path, so a path can appear in the bundle without a leading `/backend-api`.

## How to refresh this file

1. **Live shapes.** With Chromium signed in on port 9222, run `scripts/chatgpt-live-schemas.py`.
   It records JSON types of read-only calls (never values) in
   `docs/chatgpt-backend-api-live-schemas.json`, which the generator merges into the OpenAPI file.
2. **Page traffic.** In the tab, read `performance.getEntriesByType('resource')` and group the
   names by path shape. This lists the routes the page itself calls and the status codes and
   transfer sizes it saw. It makes no API request.
3. **Bundles.** Run `scripts/chatgpt-openapi.py --cache <dir>`. It parses the page HTML, the
   entry chunks and every lazy chunk the webpack runtime maps with tree-sitter, keeps each
   `.safeGet/.safePost/…("/path", {…})` call site, and rewrites the OpenAPI file. Extracted
   calls are cached per content-hashed chunk URL, so a rerun fetches only new chunks.
   It reads only static CDN files and needs no signed-in browser. Asset names are relative to the
   webpack public path `<runtime>.p` (on 2026-12-02 `/cdn/assets/startup-v2/optimized/`), and the
   lazy chunk map uses template literals since that build. A route that the page calls through
   another helper (for example `postResponse("/global/search/open")`) is not mined; add it to
   `OBSERVED`.
   The script exits with a message, and caches nothing for that URL, when a script that the page
   or the chunk map names answers 404, when the public path is missing, or when the chunk map
   gives no direct or no async chunk. The minifier writes some chunk ids in exponent form
   (`253e3` for 253000); the script reads that form.
   `--check` compares a regeneration with the committed file and exits 1 on a difference.
4. **Conversation body.** Aggregate key paths and the value sets of enum-like keys over archived
   bodies (`chatgpt-web-export` stores them under its library root).
5. Add what you confirmed to `OBSERVED` in `scripts/chatgpt-openapi.py`; `info.version` is the
   generation date.
