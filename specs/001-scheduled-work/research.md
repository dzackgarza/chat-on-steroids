# Research: Scheduled Work

**Historical snapshot.** Retain the measured facts and old decisions as evidence.
The owner's 2026-11-30 clarification in the [execution contract](../../docs/workstream-execution-contract.md)
supersedes decisions that assumed one invocation could have only one accepted
message/conversation, excluded scheduled work from recovery, or exposed schedule
administration as ordinary worker actions. D31 lists the decisions that the direct service
supersedes.

Snapshot: 2026-11-25, source revision `964e6f4d`. This file records what was measured on the
live system, what the code does, and the decisions that follow. Each claim names its
evidence. Identifiers, prompt text and account data are left out on purpose.

## 1. Sources

| Label | Source |
| --- | --- |
| LEDGER | The app's run ledger and same-chat job history on the deployed host |
| CHATGPT | Read-only calls to ChatGPT's server from a signed-in page of the automation browser |
| WIRE | A passive recorder on the browser's debugging interface that logged the requests and responses of new tabs during two real scheduled runs |
| PAGE | The structure of the rendered ChatGPT page in open tabs |
| LOG | The service journal and the timer log |
| CODE | The source at the revision above |
| OWNER | The owner's messages in the agent sessions of 2026-11-24 and 2026-11-25 |

The two feature names in the code are `recurring_tasks` (a new chat for each occurrence,
driven by the system timer) and `cron` mode (a message into one pinned chat, driven by a
timer in the app).

## 2. Measured results

### 2.1 New-chat tasks, 56 occurrences in 25 hours, 4 tasks

LEDGER compared with CHATGPT (the conversation list, matched by creation time, and one
conversation body).

| Ledger status | ChatGPT has the chat | Occurrences |
| --- | --- | --- |
| `verified`, conversation named | Yes | 20 |
| `unconfirmed`, no conversation named | Yes, and the turn ran to its end | 21 |
| `failed`, no conversation named | Yes | 1 |
| `unconfirmed`, no conversation named | No | 7 |
| `failed`, no conversation named | No | 7 |

| Measure | Value |
| --- | --- |
| Occurrences that the timer reserved on time | 56 of 56 |
| Occurrences that started a ChatGPT chat | 42 of 56 |
| Chats that the ledger named | 20 of 42 |
| Ledger rows that state the wrong thing | 22 of 56 |
| Occurrences with two chats | 0 |
| Occurrences that did not start and were tried again | 0 of 14 |

Reasons that the ledger gave for the 14 occurrences that did not start:

| Reason in the ledger | Occurrences |
| --- | --- |
| A verification page ("Just a moment...") or the tab was gone at the deadline | 6 |
| The page did not report in time | 3 |
| The browser could not open a tab in 10 seconds | 2 |
| The prompt box did not become ready | 2 |
| The required effort was not offered | 1 |

One run that the ledger called `unconfirmed` was read in full (CHATGPT). ChatGPT stored the
first message, and its SHA-256 digest is equal to the digest in the ledger row. The model
claimed the run's workstream after 4 seconds, made about 50 connector calls, published its
results and ended the turn after 6 minutes 10 seconds. The ledger had no conversation for it.

One run that the ledger called `verified` ended after 14 seconds. Its final answer said that
no work was done. The ledger has no field for that.

### 2.2 Same-chat schedule, one job, each 15 minutes

LEDGER, 24 history entries in 16 hours.

| Outcome | Entries |
| --- | --- |
| `sent` | 6 |
| `failed` | 7 |
| `unconfirmed` | 5 |
| `skipped` | 6 |

One `skipped` entry covers 12 hours 7 minutes. In that time the pinned conversation was
replaced, the replacement did not claim the schedule, and no message was sent.

### 2.3 Host state at the snapshot

| Fact | Value | Source |
| --- | --- | --- |
| Open ChatGPT tabs | 22 | WIRE |
| Workstream rows for finished runs | 56, of which 38 `active` | LEDGER |
| Memory | 8 GB, 7.6 GB of swap in use | host |
| Disk | 94% full; state writes failed with "no space left" 97 times on 2026-11-24 | LOG |
| Browser process | stopped two times on 2026-11-24 | LOG |

## 3. Findings

**F1. The acceptance check compares displayed text with sent text.** CODE: after the send
control is used, the page script waits 30 seconds for a new user message whose displayed text
is equal to the sent text (`extension/chatgpt-dom.js`, `send`). PAGE: ChatGPT cuts the
displayed message at 10,240 characters and adds a "Show more" control. An 11,131-character
prompt has 10,240 characters in the page. PAGE: ChatGPT shows text in backticks as a code
element without the backticks; a 9,726-character prompt differs from its displayed form at
character 7,060. The check cannot pass for the two tasks with those prompts. Their runs gave
all 21 false `unconfirmed` rows.

**F2. The authority was available and was not read.** WIRE, two real runs: the page sent
`POST /backend-api/f/conversation` and ChatGPT's server answered `200 text/event-stream` 33
to 43 seconds after the tab opened. The route named the real conversation 4 seconds later.
The request names the client message identifier, the model and the effort. CODE: the
MAIN-world script already wraps `fetch` and reads that stream, and forwards one fact from it
(the "conversation too large" code). No code on the delivery path reads the request, the
status or the identifiers.

**F3. A false negative starts harmful actions.** CODE: the text "did not accept the bootstrap
send" is classed as ChatGPT throttling and adds a strike to a hold on new chats for all
workstreams, up to 60 minutes (`bridge.ts`, `freshChatThrottled`). CODE and LOG: a row whose
model already claimed its workstream is put back into "opening retry", which rotates the
claim. CHATGPT: the model in the measured run claimed two times, at +4 s and +44 s; the log
shows the retry at +39 s. CODE: the page script clears the prompt box.

**F4. The page is reloaded after the send.** WIRE, two of two runs: 8 to 10 seconds after the
send request, the tab loaded its document again, in one run two times. After the reload the
page asked to resume the stream and got `404 tokenless_resume_unavailable`, and its read of
the conversation got `429` with a history-rate-limit header. The page then shows no turns.
CODE: the service worker offers the command to the tab again each time the tab reports
"complete". Before each offer it pings the page with a 3-second limit, and when the ping
fails it injects the scripts again or reloads the tab (`background.js`,
`ensureManagedTabScripts`). This is the probable cause. It was not traced in the worker.

**F5. The latest changes add a rescue and leave the first path broken.** LOG, three runs
after the restart of 05:53: each has the line "never acknowledged, but its tab shows
(conversation); bound that chat instead of opening another" at the 4-minute deadline, and the
ledger then shows `verified`. The page acknowledgment did not arrive in any of the three,
and one of them had a 1,947-character prompt with no Markdown. The rescue needs the tab to
be open at the deadline and gives the result 4 minutes late.

**F6. A run has no life after delivery.** CODE: the run statuses are `reserved`, `queued`,
`acknowledged`, `verified`, `failed`, `unconfirmed`. No code records a claim, a turn end, a
result or a final answer on a run. The workstream row of a run stays `active` with no end.
The tab reaper keeps the tab of each `active` row and opens it again each 5 minutes.
`AGENTS.md` gives the pause of each finished row to a steward.

**F7. A failure before the send uses up the occurrence.** CODE: a `failed` run is not looked
at again. An occurrence older than 5 minutes is not made up and gets no row. No code tells a
person. OWNER: a failure before the send must not use up the occurrence in silence.

**F8. A task cannot name its model or effort.** CODE: each scheduled send requires the
effort label "Extra High" and no other value is accepted; the model family is not selected
or read. WIRE: the request carried `model: gpt-6-2-thinking`, `thinking_effort: max`.
CHATGPT (`/backend-api/models`): each thinking model offers `min`, `standard`, `extended`,
`max`; instant models exist. A check that completes in seconds is not possible today.

**F9. One browser lease serves all sends.** CODE: one command that is not a revival holds
the lease for the bridge. A new-chat run can hold it for 4 minutes. A same-chat message then
waits. CODE: the extension closes a command tab with no acknowledgment after 150 seconds,
and a new-chat run has a 180-second wait for the prompt box and a 240-second deadline.

**F10. A same-chat message can wait with no limit.** CODE: a wake is sent only when the
recorder has no open turn for the chat. The recorder closes a turn only after 5 minutes with
no contact from the page. A page that polls and does not report the end of a turn holds each
wake. CODE: after `failed`, the job tries again each 30 seconds with no limit and its
calendar does not move. CODE: a hand-over to a new conversation completes only when the page
reports the claim line; an operator must repair a hand-over that stops.

**F11. One run has two recordings that do not join.** LEDGER: for most runs the recorder has
a session for the workstream (the connector calls, no messages) and a second session for the
conversation (the first message, no connector calls).

**F12. The changes of the last three days were checked against simulations.** CODE and git:
70 commits touched scheduled work from 2026-11-23. 25 are named "Reproduce ...". Each of the
25 changes only an in-process test in which the test plays the extension and ChatGPT, or a
test that runs page functions against an invented page in a virtual machine. `AGENTS.md` §19
says that such tests are not acceptance evidence. The one live script covers a short prompt
on the normal path and was last changed on 2026-11-23. No gate runs these tests.

**F13. States with no handling.** CODE: no handling was found for a signed-out browser, an
expired session, a network error page, a capacity page, a model that ChatGPT changed, or an
error that ChatGPT shows after the message is displayed.

## 4. Live facts about ChatGPT that the design uses

| # | Fact | Source and date |
| --- | --- | --- |
| L1 | A new chat is started by `POST /backend-api/f/conversation`. The body has `action: next`, `model`, `thinking_effort`, `parent_message_id: client-created-root`, and `messages[0]` with a client-made `id` and the full text in `content.parts[0]`. Acceptance is `200 text/event-stream`. | WIRE, 2026-11-25 |
| L2 | Before it, the page calls `sentinel/chat-requirements/prepare` and `finalize`, `conversation/init` and `f/conversation/prepare`. The app must let the page do this itself. | WIRE, 2026-11-25 |
| L3 | `POST /backend-api/conversation/init` returns `blocked_features`, `limits_progress` and `default_model_slug`. | WIRE, 2026-11-25 |
| L4 | `GET /backend-api/conversation/{id}/messages/{message id}/existence` returns `status: present` or `absent`. It answered while full conversation reads returned 429. | CHATGPT, 2026-11-25 |
| L5 | `GET /backend-api/conversation/{id}/stream_status` returns `IS_STREAMING` while a turn runs with no page attached, and `COMPLETE` at rest. An unknown id returns `COMPLETE`. Old chats can stay `IS_STREAMING`. | CHATGPT, 2026-11-25; `docs/chatgpt-backend-api.md` |
| L6 | `POST /backend-api/conversations/batch` returns `update_time` and `async_status` (3 while a turn runs with no page, 4 when it ended unread) for up to 10 chats. | CHATGPT, 2026-11-25 |
| L7 | A full conversation read gives, for each message, `id`, `author.role`, `status`, `end_turn`, `metadata.model_slug`, `metadata.thinking_effort`, `metadata.finish_details.type`. It is under the history-read budget (429 with a wait time). | CHATGPT, 2026-11-25 |
| L8 | `GET /backend-api/models` lists each model slug and its `thinking_efforts`. | CHATGPT, 2026-11-25 |
| L9 | `GET /backend-api/conversations/search?query=` did not find a chat by a token in its first message three minutes after the send. | CHATGPT, 2026-11-25 |
| L10 | After a reload in a running turn, `POST /backend-api/f/conversation/resume` returns `404 tokenless_resume_unavailable`. The turn continues on the server. | WIRE, 2026-11-25 |
| L11 | A turn that uses connector tools runs to its end with no tab. | `docs/tabless-generation-experiment-2026-09-09.md`; CHATGPT, 2026-11-25 |
| L12 | Each run's bootstrap names a workstream that exists in no other place. A connector call that claims it proves that a model read that message. | CODE; CHATGPT, 2026-11-25 |

## 4b. Scheduled one-shots that stand in for continual driving (2026-11-25)

A schedule of one-shot tasks cannot carry work over from one run to the next, watch a chat
for a stall, or rescue it (spec.md, "Terms"). The prompts of the present tasks show which
ones need that and use a frequent one-shot in its place.

| Task | Kind of task | Schedule | What the prompt asks for that a one-shot cannot give |
| --- | --- | --- | --- |
| OpenMath orchestration (`tmux-claude-openmath-status`) | rack | every 15 minutes, one existing chat | "Run one OpenMath orchestration cycle from the current … AGENTS.md, HANDOFF.md and journal": a standing orchestrator kept alive by a timer |
| OpenMath Cognitive Watch | web, enabled | hourly condition watch, one existing chat | a standing auditor of that orchestrator |
| GitHub Issue Specification Audit | rack | hourly, new chat | "resume it on the next scheduled audit where prior progress is accessible", and each run starts with no history |
| Research Mathematical Integrity Watch | rack | hourly, new chat | "continue rotating", "Carry forward unresolved high-consequence mathematical questions", and each run starts with no history |
| Convergence Steward :00/:20/:40, Sage Port Steward :00/:30, Fleet Orchestration :13/:43, Workstream Notify/Check A/B | web, disabled | several each hour | the same pattern on OpenAI's platform |

These are complete in one run: Hourly GitHub Issue Completion Worker ("Do not limit yourself to
repositories or issues selected on previous runs") and Hourly GitHub Pull Request Review.

## 5. Decisions

**D1. A run is one durable state machine and each change names its evidence.**
Rationale: F1, F3, F5. Alternatives: keep the acknowledgment from the page and add checks
(rejected: it is the present design, and each added check was a new guess).

**D2. `sent` comes from the send request of the page (L1), read through the debugging
interface of the automation browser.** The app attaches to the run's page before the page
loads. It pauses `POST /backend-api/f/conversation` before the request leaves the browser,
reads the client message identifier, the model, the effort, the conversation identifier and
the digest of the text, and then lets the request go or stops it. It reads the status of the
answer. It keeps no prompt text, except the text of a request that it stops because the text
differs from the message of the run.
Alternatives: a MAIN-world script in the extension (rejected after the first design: the
report must cross three extension contexts, and a script cannot stop a request with
certainty); the browser's request-observation permission (rejected: it gives no body).
Consequence: scheduled work supports the headless deployment, which has the interface.

**D3. `sent` is confirmed, and `unresolved` is decided, by the existence call (L4).** When
the page reported the request, the app has the message identifier and the conversation
identifier from the stream. When the page was lost before it reported, the app lists the
conversations that ChatGPT made after the send control was used (the list is not under the
history budget) and reads the first message of each candidate through the one reader (D6).
Alternatives: search by token (rejected: L9).

**D4. `working` comes from the connector log (L12).** The claim of the run's workstream is a
record that the app owns. Alternatives: the recorder's page observation (rejected: it needs
a tab). `sent` is already active execution; `working` adds the connector call (FR-013).

**D5. `finished` comes from ChatGPT's server: the stream status (L5) with the batch facts
(L6), then one full read (L7) for the turn result, the model, the effort and the final
answer.** The read waits until the connector log of the run is quiet and the stream status
is `COMPLETE`. Alternatives: the recorder's turn end (rejected: it needs a tab and it gave
F10).

**D6. One reader makes all calls to ChatGPT's server for scheduled work.** It evaluates
`fetch` in one small page of the ChatGPT origin (`/robots.txt`), which holds no conversation.
The session token stays in that page. The page closes after two minutes with no read. Full
conversation reads share one queue and obey the wait time of a 429. Each read has a bounded
wait; a read with no answer closes the page, and the next read opens a new one.
Alternatives: the extension service worker (rejected: the app has no fast path to a
suspended worker); reads from each chat page (rejected: F4 shows that pages already use up
the budget); reads from the app with saved credentials (rejected: the saved session goes
stale).

**D7. A new-chat run holds a tab only until `sent`.** Rationale: L11 and F6. 7 of the 14
occurrences that did not start had the reasons of a loaded browser; the link to the tab
count is probable and was not measured. Alternatives: keep the
tab for the recorder (rejected: the full read of D5 gives the transcript).

**D8. The selector library operates the controls and reports no verdict.** The app calls
`CLF_DOM` functions in the isolated world of the extension through the debugging interface:
the prompt box, `setPower`, `insertPrompt`, `sendControl`, `clearComposer`. The app clicks
the send control with a trusted input event. The app decides from D2 and D3.

**D9. A task names a position of ChatGPT's power control, and can name one exact model. The
request is checked before it leaves the browser.** The positions are Instant, Medium, High,
Extra High and Pro. They stay while ChatGPT replaces model slugs; a task that named a slug
would stop on each replacement. The check compares the `thinking_effort` of the request with
the position, and `model` with the exact model when the task names one. A request that
differs is stopped, and the run records the two settings.
Alternatives: change the request body (rejected: the page's own preparation calls name the
model too, L2).

**D10. The app sends again only when no send request was accepted.** The evidence is: no
request was reported, and D3 finds no conversation. Each try is one row in the run's list of
changes. Tries continue until the window ends.

**D11. One timer source.** The system timer calls the app each minute. The app keeps a
30-second check of its own only to notice that the system timer stopped, and reports that.
Schedules use the host clock (OWNER).

**D12. Each run has its own browser window and its own waits.** No lease is shared between
runs, and runs that are due in the same minute send at the same time. A window of its own is
the active tab of that window; ChatGPT's send control does nothing in a background tab.

**D13. Same chat: the app sends when the stream status is `COMPLETE`.** When the status is
`IS_STREAMING` and the batch `update_time` is older than the previous occurrence, the run
records the two facts and stays `waiting` (when the turn belongs to an earlier
invocation of the same task, the occurrence is `skipped`: US6-3); a steward or the owner decides (constitution,
principle I). The message is sent through the same page path, with the conversation
identifier checked in the request (D9 form).

**D14. Same-chat hand-over uses the new-chat path.** The codes that start it are the
"conversation too large" code in the stream and the 413 code of a full read. The new
conversation gets the continuation prompt. The task moves when the new chat's message is
`sent`. The claim line on the page is not needed.

**D15. The typed prompt stays the full prompt.** With D2 the length and form of the prompt
have no effect on the evidence. Alternatives: a short first message and the prompt through
the connector (not chosen: it changes what the owner sees in the chat, and no measurement
shows a need).

**D16. A run's page is never reloaded and never gets a second copy of the extension's
scripts.** The old command path does not see the page of a run: the page carries no command
marker. Rationale: F4.

**D17. Old mechanisms are deleted, not kept beside the new ones.** The list is in
[plan.md](./plan.md), "Removed code".

**D18. One record of when ChatGPT permits the next full conversation read.** The reader
holds it. A 429 on the reader's read and a 429 on a page's own load of a conversation move
it, and the two obey it: the reader makes no full read and the engine opens no conversation
page before that time. The tracker keeps its interval and does not sleep for the wait time.
Rationale: L17, L18. Alternatives: a clock for each consumer (rejected: it was the first
design, and a page spent the budget that the tracker waited for).

**D19. Each read that gives no answer writes one line to the run evidence.** The line is
written when the kind of the failure changes, and the report prints the last one for a run
that is `sent` or `working`. Rationale: L18; constitution, principle VII.

**D20. The `cron` tool finds the conversation of a scheduled-run chat from the run record.**
For other chats it needs the claim line that the recorder saw. Rationale: L19. A hand-over
run is not used for this, because the old conversation knows the same workstream name.

**D21. The workstream of a new-chat run stays while a schedule sends to its chat.** The run
record has `workstreamHeld`. Each timer signal ends the workstream when no same-chat task
names it and no connector call of it runs. Rationale: the model in that chat needs a current
claim to use tools when the scheduled message arrives.

**D22. The cron mode of a workstream is deleted, and a same-chat task replaces each cron
job.** `scripts/convert-scheduled-tasks.mjs` does the conversion one time while the app is
stopped. The app refuses to start on rows that still have cron fields and names the command.
Rationale: D17, L20.

**D24. A stage probe comes before a whole run.** `POST /recurring-tasks/probe` drives the
real page of a task up to the power setting and sends nothing. A defect in a stage before
the send is then seen in under one minute, with no message and no wait for an occurrence.
Rationale: on 2026-11-25 the power control did not open in a long conversation; the defect
was seen only when the real 15-minute task ran, and each observation of a correction would
have cost 15 minutes. Measured with the probe on that conversation: prompt box 34 seconds,
power setting 52 seconds.

**D25. A run shows that the message took in about 30 seconds: the server accepted it, and
the model's first reply is in the answer stream.** The page of a try stays open after
`sent` until the first visible assistant message is complete, or the stream ends, or 30
seconds after acceptance. The app reads it from the answer of the send request (L21) and
records it in the run (`firstReply`). The send-path live checks pass on that reply; only the
checks about the end of the turn wait for `finished`. Rationale: the owner's stated model of
the loop, "send, and see within about 30 seconds if it took"; the earlier checks waited for
`finished`, which comes from a full conversation read after the end of the turn (D5).
`sent` is still recorded when the existence call confirms the message, before the reply.
This amends D7: a new-chat run holds its page until `sent` and the first reply.

**D26. Each call to a page has a bound, and a lost page ends the try.** Each call through the
debugging interface answers in 120 seconds or ends with `no_answer`. When the browser says
that the page detached, was destroyed or crashed, its calls that wait end at once with
`page_gone`. Before the send control is used, the try ends with `page_lost`. Rationale: L22.

**D27. A timer signal that could not write a run does not move the clock of the last
signal.** The next signal looks at the same occurrences again, so an occurrence whose record
could not be written gets a run when the records can be written: late, or `missed` when its
window ended. Rationale: the check `records`, 2026-11-25. A new run writes its evidence file
before the run state, so that a failed write leaves no run in the state.

**D28. `IS_STREAMING` counts as generating only while the record changes.** When the record
of the conversation (`update_time` of the batch call) is older than the limit after which
ChatGPT's own page reports a streaming turn as lost (`poll_freshness_max_mins`: 10 minutes,
20 for Pro models; `docs/chatgpt-backend-api.md`, "Stream status"), the tracker reads the
record as for a turn that does not generate, and a same-chat occurrence sends. The limit is
ChatGPT's, not the app's. Rationale: L24. Alternatives: trust `IS_STREAMING` (rejected: it is
the defect of L24); a timer of the app (rejected: constitution, principle I).
Superseded by FR-026 and D13: no same-chat message is sent while the status is `IS_STREAMING`.
The occurrence is `skipped` when the turn belongs to an earlier invocation of the same task,
and it waits for another turn (US6-2, US6-3).
The age of the record is elapsed time, and it does not decide a state (constitution, principle
II). On 2026-11-27 a live turn kept its record unchanged for more than 11 minutes
(`docs/scheduled-work-states.md`, "After the send"). Old age can start a check of a higher source.

**D29. A same-chat try into a chat with a lost turn waits for ChatGPT's page to end that turn.**
When the hold found the stream stale (D28) and the page shows the turn as generating after the
text is typed, the try keeps its page for ChatGPT's limit and 5 minutes more, until the send
control comes. Rationale: L25, and the page's own rule (`poll_freshness_max_mins`). The app
does not click Stop: that control can end a real turn.

**D30. A send reads before a result.** While a same-chat send waits for the read limit, the
tracker makes no full read, and the send tries again one second after the time that ChatGPT
gave. Rationale: L26; a late result costs a late record, and a late send costs the owner a
lost wake-up.

**D23. Source files have no comments.** The notes of each source file of this feature are in
`design-notes/<source path>.md`, by function or constant. The notes of other source files
are in `docs/design-notes/`. Write the reason for new code in this specification.

**D31. The Rust service delivers and recovers the messages of scheduled work.** The contract's
"[Native service boundary](../../docs/workstream-execution-contract.md#native-service-boundary)"
says that direct conversation execution
([#11](https://github.com/dzackgarza/chat-on-steroids/issues/11)) replaces tab delivery. The
scheduled callers move with #11 T010, and recovery in a replacement conversation comes with
#11 T011. Rationale: one owner of claims, receipts, request budget and recovery for ordinary,
one-shot, scheduled and driven work (constitution, principle VIII). Alternatives: keep the page
path for scheduled work (rejected: the contract replaces it, and two senders would divide the
receipts and the budget); a sender of its own for scheduled work (rejected for the same reason).

| Decisions | State under the direct service |
| --- | --- |
| D2, D7, D8, D12, D16, D24, D25 (the open page), D26, D29 | Superseded. They describe the page, its tab, its controls or its probe. |
| D28 | Superseded by FR-026 and D13: the age of the record does not permit a send. |
| D3, D14 | The authority stays: ChatGPT's record decides an uncertain send, and exhaustion starts a replacement. The receipt supplies the message ID, and the replacement is an action of the original run. |
| D6, D18, D30 | The rule stays: one owner of reads and holds, and a send goes before a result read. The owner is the request budget of the service. |
| D9, D13 | The rule stays. The service refuses a wrong setting before it sends the request, and it reads the state of the conversation without a page. |
| D25 (the first reply) | The first reply comes from the answer stream that the service reads. |
| D20, D21 | Superseded by the contract: workers do not configure schedules, and the end of a run does not delete its workstream. |
| D1, D4, D5, D10, D11, D15, D17, D19, D22, D23, D27 | They stay, with the amendments of the contract: a failed attempt does not end the run, and a connector call is supplementary evidence. |

**D32. A failed accepted run recovers inside its own run.** Rationale: the occurrence is the
identity of the run, and stable action identities prevent a second initial prompt. Precedent:
[Temporal](https://docs.temporal.io/workflow-execution/workflowid-runid) keeps one Workflow ID
across retries and Continue-As-New, and its schedules by default skip a start while the last
execution is open. Kubernetes gives the same choice for a
[CronJob](https://kubernetes.io/docs/concepts/workloads/controllers/cron-jobs/) with
`concurrencyPolicy: Forbid`. Alternatives: retry as a new occurrence (rejected: it sends a
second initial prompt); a recovery engine for scheduled work only (rejected: it competes with
the shared owner); no recovery for scheduled work (rejected: the contract requires it for each
accepted invocation).

**D33. A `new_chat` one-shot runs in a Personalized Temporary Chat.** The chat stays out of the
history of the account, and "Personalized" keeps the plugins, and thus the connector
([OpenAI, Temporary chat in ChatGPT](https://help.openai.com/en/articles/8914046-temporary-chat-in-chatgpt),
retrieved 2026-12-08). Rationale: this is ChatGPT's own operation for a chat with no history entry, and
the browser client of feature 007 already uses it with its stream as the record. Alternatives: an
ordinary chat that is archived or deleted later (rejected: it is not a Temporary Chat, and it enters the
history first); a change of the entry URL only (rejected: the evidence from history does not exist, and
an unpersonalized chat has no connector); an ordinary chat when the Temporary Chat is not available
(rejected: the run waits, and the record names the reason).

| Decision | For a temporary run |
| --- | --- |
| D3 | The existence call cannot confirm the message or decide `unresolved`. The stream or a connector claim proves acceptance. |
| D5 | `finished` comes from the stream and the saved answer, not from a full read. |
| D7, D25 (the open page) | The page stays open until the answer is saved or observation ends, because its stream is the only copy. |
| D10 | In case 1 of the specification the app does not send again, because no source can then prove nonacceptance. |

| Fact | Date | Evidence |
| --- | --- | --- |
| A scheduled occurrence with "Personalized" kept the power of its task, had both request fields true before the send, and got HTTP 200 with the conversation identity and `message_stream_complete`. Its answer file had a marker that the model read through the connector. The workstream was released, the tab was closed, and the sidebar list did not contain the conversation. | 2026-12-08 | One disposable scheduled run, and the send requests of the owner's enabled tasks |
| A history read of a Temporary Chat answers 404, `conversation_inaccessible`. `stream_status` answers `COMPLETE` after the end of the turn. | 2026-12-05, 2026-12-06 | [ChatGPT backend API](../../docs/chatgpt-backend-api.md), "Temporary chats" |
| A continuation that carries `temporary_chat_requests_personalization` answers 422. Without that field it answers 200 in the same conversation. | 2026-12-12 | The same section |

These observations cover a normal run and a continuation. They do not cover an interrupted scheduled run.
The [specification](./spec.md#result-of-each-interrupted-temporary-run) lists the facts that are not
established; T048 measures the first three.

## 6. Results of the spikes

Each was run on the deployed host on 2026-11-25.

| # | Question | Result |
| --- | --- | --- |
| S1 | How does the app learn the conversation of a new chat? | The page route names the real conversation about 4 seconds after the request. The app confirms it with the message-existence call (L4). The stream is not read. |
| S2 | Can a request be stopped before it leaves? | Yes: the debugging interface pauses the request, and the app fails it. The run then closes its window; a later try opens a new one. |
| S3 | When does the stream status show `COMPLETE`? | On the first read after the turn ended (the app reads each 10 seconds, and each 30 seconds after two minutes). |
| S4 | Does a page of the ChatGPT origin with no conversation reach ChatGPT's server? | Yes. `/robots.txt` reads the session and calls `/backend-api/`. |
| S5 | What reloads a page after the send (F4)? | Not traced. The new path does not have the effect: the old command path does not see the page of a run. |
| S6 | What does each power position give? | The table in data-model.md. Five positions; the control moves with the Left and Right keys. |

More facts from the same day:

| # | Fact |
| --- | --- |
| L13 | A new window of the automation browser has a ready prompt box 11 to 18 seconds after it opens. The whole send takes 24 to 31 seconds. |
| L14 | The message-existence call is rate-limited too: after about four calls in a short time it answered 429. The audit therefore uses the batch call (L6) for all runs and the existence call for the newest three. |
| L15 | A manifest content script of an unpacked extension changes only when the extension is reloaded. A change to `extension/chatgpt-dom.js` needs a reload of the extension. |
| L16 | The page sends `POST /backend-api/f/conversation/prepare` with the model and effort when text is typed. It does not send it again when the power control moves, so it is not a source for the setting. |
| L17 | A 429 on a full conversation read has `Retry-After` (7, 28, 30 and 42 seconds seen), the same number in `X-OAI-History-Initial-Retry-After`, and `X-OAI-History-Detail-Rate-Limited: 1`. A page's own load of a conversation and the reader's read use the same budget: three loads of one conversation in four minutes got two 429 answers. |
| L18 | With one clock for each of the engine and the reader, the time from the end of a turn in ChatGPT's record to `finished` in the run record was 1 to 197 seconds over 28 runs, and 564 and 1128 seconds for two runs. With one shared clock it was 9 to 43 seconds over 5 runs. The old code recorded no read that gave no answer, so the exact sequence of the two long cases is not known. |
| L19 | The workstream name of a new-chat run is in one message of one conversation. A connector call with the current claim of that workstream comes from that conversation, with no page open and no claim line seen. |
| L20 | The last live job of the old cron mode recorded "the chat this app opened did not report back in time" on 2026-11-25 for an occurrence whose message ChatGPT has. |
| L21 | The answer of `POST /backend-api/f/conversation` is a stream of `delta_encoding` events. An event with `o: "add"` and an object with `message` adds a message; later events without `o` continue the last operation; `o: "patch"` carries a list of operations; text arrives as `append` on `/message/content/parts/0`. The stream also has `message_marker`, `title_generation`, `server_ste_metadata` and `message_stream_complete` events. The first visible assistant message (recipient `all`, content type `text`) was complete 5.4 to 10.0 seconds after acceptance in 4 runs. In the hourly tasks it was the claim line and one or two sentences of what the model will do. |
| L22 | The page of one conversation of about 22 hours went away 9 and 24 seconds after it opened, in two tries. In a third try a call to the page had no answer for more than five minutes; the page target was gone from the browser and the call never got an answer. Pages of conversations of 6 and 12 hours loaded in 27 to 33 seconds. |
| L23 | None of the three retired OpenMath conversations (1, 12 and 22 hours) is refused by ChatGPT as too long on 2026-11-25. The conversation that ChatGPT refused on 2026-11-24 is not known by its id. |
| L24 | The 10:00 run of the OpenMath same-chat task: its turn stopped at a tool result at 10:32:29. After that ChatGPT answered `IS_STREAMING`, the batch call gave `update_time` 10:32:45 and `async_status` 3, and no connector call came, for more than two hours. The run stayed `working`, and each later occurrence was `skipped`. |
| L25 | After the fix of D28, the 13:00 same-chat send into that chat opened its page, typed, and found no send control: the page showed the lost turn as generating (`CLF_DOM.generating()` true). |
| L26 | The 13:01 hourly run ended its turn at 13:05:14, and its result read got the record at 13:12:47. In that time the result read made a request each time the read limit ended, got 429 again, and moved the limit; the same-chat send, which tried at each minute, found the limit each time. |

## 7. What the owner said that this feature must do

Paraphrased from OWNER.

| # | Requirement |
| --- | --- |
| O1 | Hourly workers that ran as ChatGPT's own scheduled tasks now run as hourly tasks of this app, each in a new chat. |
| O2 | A same-chat steward checks its chat at least each 15 minutes, tells apart working, waiting, stuck and maximum length, sends only short continuation messages, and at maximum length starts a new chat on the strongest setting with the continuation prompt. |
| O3 | Delivery of the first message is not proof that a run works. The app must check real error states and must not guess. |
| O4 | A failure before the send must not use up the occurrence in silence. |
| O5 | Schedules use the clock of the host. |
| O6 | The owner must be able to learn whether runs did substantive work. |
| O7 | Verification is live: let short schedules fire and look at what occurs. It must not become an audit with no end. |
| O8 | Failure reports use plain language. |
| O9 | Defects in the app's own scheduling are corrected, not only reported. |
