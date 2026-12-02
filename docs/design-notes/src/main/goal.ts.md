# Design notes: `src/main/goal.ts`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `(file)`

The goal loop — a second model, standing in for the user, that keeps a chat moving.

ChatGPT finishes a long turn. Somebody has to decide whether all concrete work/questions the
user actually requested were clearly completed, and for an unattended run that somebody is an
OpenRouter model given the same conversation and a strict continuation-gate instruction. The
stock policy keeps going while a requested item is not clearly resolved, but still treats an
explicit whole-job completion claim as authoritative and never invents extra work.
OpenRouter is asked for a strict `{ action, reply }` decision and the app validates it before
anything reaches the browser; provider reasoning, tokenizer markers and malformed protocol
output are never user messages. That is the whole feature, and the two halves live in different
places for a reason:

  · The *page* owns "the turn is really over". Only the browser can tell a finished answer
    from a mid-turn redraw, a tool call, or a reload replaying yesterday's transcript, and
    it already has that machinery — the same settle barrier a compaction goes through.
  · This module owns everything after that: the context, the credential, the request, and
    the one draft per chat that the page is allowed to send.

## Why the app makes the call and not the extension

The API key is a real credential. It lives in the same DPAPI blob as everything else the
app holds and never leaves the main process, so the extension is handed a *reply* rather
than a key. That also means the context is built from the local recording, which is the
authoritative copy of what was said — the page's DOM is a rendering of it, and a rendering
that has been scrolled, virtualised and re-mounted for six hours.

## What is sent

Every authored user message and every final ChatGPT answer of this session, in order, plus
the Compact & Resume bootstrap that the replacement chat actually received. No tool calls,
no arguments, no results, no file contents. The goal model is deciding whether the user's
request has been satisfied, and the conversation is the only evidence it needs for that;
the rest is this machine's business and does not leave it.

## One draft per chat

A draft is keyed by the generation it answers. A second request for the same turn is the
same draft — a retried POST, a reloaded tab, two observers of one settle — and is answered
with what already exists rather than by asking the model twice and sending two messages
into somebody's conversation.

## `OPENROUTER_BASE`

Where OpenRouter lives. One host, both routes.

## `ATTRIBUTION_HEADERS`

Sent so a key's owner can see which application spent it, which OpenRouter asks for and
uses to attribute traffic. Neither header carries anything about the user or the chat.

## `MAX_CONTEXT_MESSAGES`

How many messages of history the goal model is given, newest kept.

## `MAX_CONTEXT_CHARS`

…and how many characters of them, so one 200k-character answer cannot be the whole prompt.

## `MAX_MESSAGE_CHARS`

The per-message cut. Long enough to carry an answer's substance, short enough to fit many.

## `REQUEST_TIMEOUT_MS`

How long one draft may take before it is abandoned as failed.

## `MODEL_LIST_TIMEOUT_MS`

The catalogue is UI data; a dead provider must not leave the picker request hanging forever.

## `MAX_SSE_RECORD_CHARS`

A single SSE record should be tiny; this still leaves ample room around the 12k reply cap.

## `MAX_ERROR_BODY_BYTES`

Error prose is diagnostic only. Never buffer an arbitrary provider-controlled failure body.

## `MAX_GOAL_BODY_BYTES`

A Goal decision is tiny. Bound the successful provider envelope just like failure prose.

## `MAX_MODEL_LIST_BODY_BYTES`

The model catalogue is bounded UI metadata, not an unlimited provider document.

## `MAX_MODELS`

Cache/picker cardinality and field bounds for provider-controlled model metadata.

## `DRAFT_TTL_MS`

How long a finished draft stays available to the page that has to type it.

## `MODEL_CACHE_MS`

The model listing is small and changes daily, not by the second.

## `MODEL_PAGE_SIZE`

The page shows models in pages of this size, and asks for them the same way.

## `NO_REPLY`

The word that means "say nothing".

Exact legacy spelling. The broader protocol guard below also treats a standalone sentinel
inside surrounding scratchpad text as stop: a false stop is recoverable, while typing model
plumbing into ChatGPT starts an unintended turn.

## `NO_REPLY_TOKEN`

Standalone protocol sentinel anywhere in legacy output means stop, never "type this".

## `MODEL_CONTROL_TOKEN`

Common raw tokenizer/control markers that must never be submitted to ChatGPT.

## `UNSAFE_REASONING_TAG`

Reasoning wrappers are not formatting; their contents are never a user message.

## `GOAL_OUTPUT_PROTOCOL`

App-owned transport contract. The editable prompt decides policy, never wire syntax.

## `goalSystemPrompt`

The persisted instruction used for the next draft. Exported for focused contract tests.

## `goalObjectivePrompt`

The persisted driver instruction, used instead of the gate once a chat carries a goal.

## `GoalStage`

How a draft is going, in the order it goes.

Building the context and opening the request.

The model is writing; `text` grows.

There is a message to type.

The model said the goal is met. Nothing is typed, and the loop ends here.

## `GoalDraftView > turnId`

The generation this draft answers. One draft per generation, ever.

## `GoalDraftView > text`

What the model has written so far, for the panel above the composer.

## `GoalDraftView > reply`

The message to type, present only at `ready`.

## `GoalDraftView > error`

A short machine-readable reason, shown by the page when the stage is `failed`.

## `GoalDraft > systemPrompt`

Frozen with the draft, just like its model, so one request never mixes two settings saves.

## `GoalDraft > objectiveSystemPrompt`

The driver instruction, frozen for the same reason. Used only when `objective` is set.

## `GoalDraft > objective`

This chat's specific goal, frozen with the draft. Empty for an ordinary Goal Mode run.

Present means a different instruction, a different default (continue rather than stop),
and one thing the gate never allows: a conversation with no user message in it yet.

## `GoalDraft > clientId`

Browser tab that owns the right to type/ack this draft. Empty only for legacy callers.

## `GoalDraft > acknowledged`

Set once the page has been told to type this, so it can never be typed twice.

## `drafts`

At most one draft per conversation. A new turn replaces the old chat's finished draft.

## `GOAL_OBJECTIVES_STATE`

Durable state file for per-chat Goal objectives.

## `goalObjectives`

The specific goal a chat is being driven towards, keyed by conversation.

This is deliberately not app configuration: it is chat/session state. It does survive an
app restart so reopening the same chat restores the field, but restoration alone never asks
OpenRouter for a draft. The page still owns the only trigger, a newly observed turn ending;
a stale finished chat therefore displays its goal without silently starting work.

Compact & Resume explicitly moves this entry from chat A to chat B as part of the same live
projection as the session/workspace move. Continuation recovery repeats that move after a
crash, so an unattended chain of resumptions keeps pursuing one objective without making the
user type it again.

## `goalObjectiveFor`

This chat's specific goal, or '' when it has none.

## `setGoalObjective`

Sets or clears one chat's goal. Empty text clears it.

Returns what is now stored, already trimmed and bounded, so the caller reports the stored
value rather than the one it sent — the two differ whenever the text was over the cap.

## `setGoalObjectiveNow`

Durable acceptance boundary for a user-visible Goal save/clear.

`/goal/objective` tells the page the value was saved, so returning before the ordinary
300 ms durable debounce leaves a real crash window where a successfully acknowledged goal
disappears on restart. Stage the in-memory value, make that exact snapshot durable, and only
then let the bridge publish success. If the write fails, restore the previous live value and
supersede durable.ts's retained failed generation with the still-authoritative snapshot.

## `moveGoalObjective`

Moves one chat-owned objective to the replacement conversation used by Compact & Resume.

## `view > reply`

The reply is handed over only while it is still the thing to do. Once acknowledged it

is history, and a page that polls again must not find a message to type a second time.

## `expireDraftPayload`

The TTL is for the *payload*, not the idempotency key. A ready draft can have crossed

ChatGPT's irreversible send boundary while its local ACK was lost. Keep this turn's token

as a spent tombstone until a genuinely newer generation supersedes it.

## `goalViewFor`

What the page should be told about this chat right now, or null when there is nothing.

An acknowledged draft has already been acted on — typed, or decided against. It is kept

here only so the turn it belongs to cannot be drafted a second time, and reporting it

would leave the page polling fast and the panel above the composer describing something

that finished minutes ago.

## `ackGoalDraft`

Retire a draft with the delivery outcome reported by its owning tab.

An acknowledgement can also mean "this draft will never be sent" (Goal Mode was switched

off, the chat moved on, or the composer stayed occupied). Do not keep spending the user's

OpenRouter key after the browser has explicitly retired the draft. If the request has not

reached fetch yet, run() observes `acknowledged` at its next await boundary; if it has,

aborting the controller closes the stream immediately.

## `retireGoalDrafts`

Retires every outstanding generation when Goal authority/settings are revoked or replaced.

Disabling Goal, changing the model/reasoning, or replacing its credential must affect work
that is already in flight, not only the next draft. Each entry stays as a spent tombstone so
a reload cannot re-draft the same finished ChatGPT turn after the cancellation.

## `retireGoalDraftsFor`

Retires whatever one chat has in flight, leaving every other chat alone.

A draft is frozen with the instruction and the goal it was started under. Changing that
chat's goal therefore has to reach the request already running, or the last thing typed
into the conversation would be a message written against the goal the user just replaced.

## `StartGoalDraftInput > turnId`

The generation whose answer triggered this. The draft's identity.

## `StartGoalDraftInput > clientId`

Browser-tab ownership fence. Omitted only by direct/legacy callers.

## `startGoalDraft`

Starts one draft for one finished turn, or hands back the one that already exists.

Returns immediately: drafting takes tens of seconds and the page is polling `/activity`
anyway, so the stream lands there rather than being held open on one request that a
service-worker restart would drop.

A Goal reply is an irreversible browser-side write. Conversation identity alone is not

enough because two tabs can show the same ChatGPT chat and both poll /activity. Keep one

tab as the writer until that draft is spent/expired; a second observer must not abort it,

replace its local generation id, or receive its token to type independently.

Same turn, same draft. This is the idempotency that keeps a retried POST or a second

request from the owning tab from putting two messages into one conversation.

A different turn supersedes whatever the last one left behind, including an unfinished

request: the answer it was writing was about a conversation that has since moved on.

## `settle`

A draft that was superseded is no longer this chat's draft, and must not be able to

publish a reply into the one that replaced it.

## `GoalRequest`

One OpenRouter decision, with none of the draft bookkeeping around it.

Two callers want exactly this and nothing more: `run`, answering a finished turn inside a
chat the app is recording, and `draftOpeningMessage`, answering a chat that does not exist
yet and therefore has no draft, no session and no conversation id at all. Sharing one
request is what keeps the opening message under the same protocol guard, the same body
caps and the same refusal rules as every other message this app has ever typed.

## `GoalRequest > system`

In order, ahead of the conversation. The wire protocol is appended here, not by callers.

## `GoalRequest > trailer`

The closing reminder, placed after the transcript rather than before it.

Everything in `system` is read before a conversation that can run to hundreds of messages,
and a long transcript is exactly the case where an instruction that far up stops steering
the answer. This is the same policy restated where the model saw it last. It is app-owned
placement, not app-owned policy: the text comes from whichever editable prompt is driving.

## `GoalRequest > publish`

Called as legacy SSE text arrives, so a streaming panel can show it being written.

## `requestGoalDecision > stream`

Response Healing works only for non-streaming structured responses. Goal decisions

are tiny; correctness at the composer boundary matters more than token-by-token UI.

## `requestGoalDecision > provider`

OpenRouter otherwise may route to a provider that silently ignores response_format.

## `requestGoalDecision`

Reasoning may still be used, but it is never part of the response body this app parses.

OpenRouter documents `exclude` as supported across models even when effort selection is

not. `default` therefore means "provider-selected effort", not "return its scratchpad".

## `run`

Goal Mode is supposed to continue *the user's objective*. A partially recovered recorder

can contain assistant prose without the user row that gave it meaning; treating that as a

usable conversation asks the second model to invent what the user wants and can create a

brand-new task. Fail closed until at least one recorded user message anchors the request.

A chat carrying a specific goal is the one case where that anchor is neither needed nor

evidence of a recovery failure: the user stated the request themselves, before the

conversation existed, and writing its opening message is the whole job. See setGoalObjective.

Reaching the goal ends this Goal run, not the user's saved objective. Keeping the text

lets a reopened chat show what it was pursuing and lets a later manual correction such

as "that did not work" continue against the same objective. Nothing auto-restarts here:

the browser still needs a genuinely new turn ending before it can request another draft.

Typed rather than written. See humanReply: the em dashes go, and a couple of the

mistakes a person leaves behind go in. After the NO_REPLY test above, never before it.

## `draftOpeningMessage`

The opening message for a chat that does not exist yet.

Every other draft in this module belongs to a conversation: it is keyed by one, streamed
onto that conversation's activity feed, and acknowledged against it. A New Chat given a
goal has none of that — ChatGPT assigns an id only once a message has been sent, which is
the very message being asked for here — so this one is a plain request and a plain answer,
awaited by the page that will type it.

It is deliberately not idempotent, because there is nothing yet to key idempotency to. The
page holds that end: one save, one call, and the result goes into an empty composer.

Stopping before the first word has been said is the model refusing the goal rather

than meeting it, and an empty opening message would leave somebody looking at a chat

that never started with nothing on screen to say why.

## `httpFailure`

The failure in words the page can put on screen, without leaking the key back out.

A body that is neither JSON nor readable adds nothing the status code does not say.

Oversize is worth naming because it explains why otherwise useful provider prose was

intentionally not read.

## `boundedResponseText`

Reads one provider response under a byte ceiling without ever first materialising an
unbounded string/ArrayBuffer. `Content-Length` is an early refusal only; streaming bytes are
counted too because a chunked or dishonest response is just as untrusted.

Best effort only; the size refusal itself is authoritative.

## `GoalCompletion > legacy`

Compatibility seam for the pre-structured SSE tests/older gateways.

## `readGoalCompletion`

Reads the structured non-streaming response OpenRouter was asked for, under a hard cap.

Older gateways and retained parser regressions can still answer in the previous shape.

The normalizer below applies stricter sentinel/control-token rules to this path.

## `cleanGoalReply`

Removes provider/tokenizer wrappers while preserving the proposed human message itself.

## `normalizeGoalDecision`

Converts untrusted model output into the only two states the browser may act on.

Production responses must be strict JSON. Legacy SSE remains readable for compatibility,
but is fail-closed around the stop sentinel: `NO_REPLY` anywhere means stop, so scratchpad
prefixes such as "Counting flush: NO_REPLY" can never become a user message. Raw tokenizer
markers are removed; an empty or still-marked result is refused rather than typed.

A continue decision that leaks the stop protocol is ambiguous. Stopping is the only safe

interpretation: it spends no prompt and cannot make ChatGPT act on internal machinery.

## `readStream`

Reads an SSE completion stream, publishing as it goes.

OpenRouter sends `data:` lines with an OpenAI-shaped delta, `: ` comment lines as
keep-alives, and `data: [DONE]` at the end. A chunk can split a line anywhere, so the tail
of every chunk is carried into the next one; the version that assumed chunk boundaries were
line boundaries dropped whichever token happened to straddle one.

## `readStream > consume`

True means the OpenAI-compatible stream declared this completion finished.

A non-empty data record is protocol, not decoration. Ignoring malformed JSON after

valid deltas promotes a provider-truncated sentence to a ready user message.

OpenRouter can surface an upstream failure *inside* an already-200 SSE response,

including after some deltas were emitted. Ignoring that event turns a truncated

completion into a ready Goal message and types a sentence the model never finished.

Published as it arrives: this is what the panel above the composer is streaming.

## `readStream`

`[DONE]` is a terminal protocol record, not a keep-alive. Do not wait for a proxy

to close the HTTP body and never accept provider/proxy junk after the declared end

as part of the user message. Cancelling also stops an otherwise lingering body from

spending the rest of the request timeout transferring bytes we will not consume.

TextDecoder can still be holding the last bytes of a split UTF-8 code point, and an SSE

producer is allowed to close after its final `data:` record without a trailing newline.

The old parser discarded both pieces at EOF and turned an otherwise valid completion into

`empty_reply` (or silently lost its last token).

Stop pulling a stream we have already refused. Without this, an upstream model that

ignored the short-reply instruction could keep transferring bytes after the draft had

become unusable locally.

## `firstUserCache`

The recent reader is deliberately tail-bounded. Once that tail saturates, preserve the one
old row Goal still semantically requires: what the user originally asked for. Cache only
successful lookups because a missing first user may simply mean recording is not there yet.

## `legacyCommittedResumeCache`

Positive-only compatibility proof for sessions resumed before committed provenance existed.

## `committedResumeHandoffId`

Which handoff is proven to have become a replacement chat's user bootstrap.

Current sessions get this from the atomic continuation rebind metadata. For sessions created
by an older build, infer conservatively only when the exact browser bootstrap is itself present
somewhere in durable authored user-message history and the session lineage spans more than one
ChatGPT chat. A published handoff event alone is never proof: capture precedes commit and an
aborted continuation deliberately leaves that event behind.

## `conversationMessages`

The conversation as the goal model sees it: what the user asked, and what ChatGPT answered.

Read from the local recording rather than from the page. Only *final* assistant messages
count — a streaming snapshot is the same answer half-written, and including both would
show the model the same reply twice with the shorter one second.

## `conversationMessages > stableId`

Current recordings are canonicalized by the session store before they get here. Older

append-only sessions are still valid history, though, and can contain two final snapshots

of the same stable ChatGPT message after a remount/replay. Keep its first position but

replace the content with the newest snapshot. Id-less legacy rows remain distinct because

there is no identity strong enough to merge them safely.

## `conversationMessages > firstUserAt`

A saturated recent read does not prove it reached the start of the conversation. Its first

user can merely be the oldest follow-up still inside the tail, which makes the system

prompt's "what you originally asked for" instruction false. Resolve the actual first user

once in that case, while keeping everything sent to the provider bounded below.

## `conversationMessages`

Equality by content is sufficient for the outgoing ChatMessage projection. If the

first recent user has the same text as the original, keeping that one avoids a duplicate;

otherwise the original lives outside the tail and gets its own reserved slot.

## `conversationMessages > totalChars`

If the whole bounded read fits and contains the true first-user anchor, preserve it exactly.

Otherwise Goal Mode needs two anchors at once: the newest work tells it what just happened,

while the first user message tells it what the work was for.

## `conversationMessages > anchors`

Preserve anchors without disturbing chronology. An anchor still present in `ordered` keeps

its real index. One recovered from outside the tail sorts before every recent row but after

an original user request which itself came from outside the tail.

## `seedOf`

---------------------------------------------------------------------------------------
Typing it, rather than writing it
---------------------------------------------------------------------------------------

Two things give away a chat message a model composed, and neither of them survives being
asked nicely in a system prompt.

The first is the em dash. It is not on a keyboard, nobody reaches for it halfway through
firing off a follow-up, and one of them in a lowercase two-sentence message is the whole
tell on its own.

The second is that the message is *clean*. Real messages in a conversation like this one
have a dropped apostrophe or a transposed pair in them, because the person typing them did
not go back to fix it. A model asked to write casually still writes correctly.

Both are applied to the finished reply, after `NO_REPLY` has been ruled out: the stopping
condition is matched against what the model actually said, never against a string this
file has been editing.

## Why none of it is random

One finished turn is one message. A retried POST, a second observer and a reloaded tab all
ask for the same draft again, and the idempotency that keeps two messages out of somebody's
conversation only holds if asking twice returns the identical string. Anything drawn from a
clock or `Math.random` would quietly turn one draft into several different messages
depending on who asked and when. So the seed is the draft itself.

FNV-1a over the draft, so every choice below is the draft's own and never a clock's.

## `stepped`

xorshift32. Small, and the only thing it decides is which words carry the mistakes.

## `undash`

The em dash, and the spaced en dash that is the same move by another character.

A comma is what that sentence looks like when it is typed instead, so that is the default.
The exceptions are the shapes where a comma would be wrong or doubled: a dash opening or
closing a line is a bullet or a trailing thought and simply goes, a dash already sitting
against punctuation leaves a space behind, and a dash between two digits is a range and
becomes the hyphen somebody would actually have reached for.

The whitespace class is horizontal only. A plain `\s*` would have swallowed the newlines
around a dash at the start of a line and welded a list into one paragraph.

## `PROTECTED`

Text a mistake must never be put into.

A typo is only harmless in prose. Inside a path, a command, a URL or a file name it is a
different instruction, and the whole point of this message is that ChatGPT acts on it.

## `CANDIDATE`

One plain lowercase word: no capitals, so an acronym or a model id is never a candidate.

## `mistyped`

The mistake this word would carry, or null when it has none available.

In the order a real one happens. The dropped apostrophe is far and away the commonest and
the least jarring to read, so it is tried first; the collapsed double letter next; the
transposition last, because it is the most visible and a message full of them reads as
broken rather than as fast.

Never the first or last letter: those are the two a reader recognises a word by at a

glance, and swapping either reads as a different word rather than as a slip.

## `typoSites`

Every word that could carry a mistake, with where it is and what it becomes.

## `humanReply`

The finished draft, as it would have been typed.

`undash` always runs. The mistakes are deliberately few — one, and one more for every
couple of hundred characters after that, never more than three — because a message with a
slip in every sentence is a tell of its own in the other direction. They are spread by
dividing the candidate words into that many buckets and taking one from each, so two of
them never land in the same breath.

Back to front, so an edit never moves the offset of one still to come.

## `clip > marker`

Goal Mode is specifically trying to decide what still remains after ChatGPT's *finished*

answer. Long answers commonly put the verification/result/conclusion at the end, so keeping

only the prefix can remove the exact evidence needed to stop the loop and make it ask for

work that is already done. Preserve both ends inside the same hard per-message budget.

## `GoalModel > created`

Unix seconds, as OpenRouter publishes it. 0 when the listing did not say.

## `listGoalModels`

The models OpenRouter currently publishes, newest first.

Sorted by release date rather than alphabetically or by popularity, because the question
this picker answers is "what is new" — the whole reason to open it is that a better model
exists than the one already chosen. Paged, because the listing is several hundred long and
nobody scrolls that.

## `allGoalModels > keyScope`

OpenRouter may return a key-restricted catalogue. A cache filled under key A is therefore

not valid under key B. Keep only a one-way fingerprint beside the models rather than the

credential itself; replacing a key immediately changes the cache scope without retaining

either secret for the five-minute listing TTL.

## `allGoalModels > headers`

The listing is public; the key is sent when there is one so a key with a restricted

model set sees its own set rather than the catalogue.

## `allGoalModels`

Newest first, and ties broken by id so the order is stable between two identical calls

rather than dependent on the listing's own arrival order.
