# Design notes: `scripts/live-chatgpt-workstream.mjs`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `(file)`

Live ChatGPT acceptance for script-driven workstreams.

No ChatGPT/Chrome/bridge dependency is mocked here. The script requires the installed
daemon, paired unpacked extension, authenticated ChatGPT browser profile and DevTools port.
It creates a disposable real conversation, waits for real connector activity, drives the
production archive/replacement path, asks ChatGPT itself whether the old conversation is
archived, and proves that a distinct replacement conversation exists.

## `findBridge`

try the next fixed bridge port

## `cdpEvaluate > expire`

Chrome can discard the chosen page during cleanup, after it was listed but

before this websocket opens or its Runtime.evaluate answers. Without a real

deadline the awaited promise stays pending and Node exits with status 13

(unsettled top-level await), hiding a successful live acceptance result.

## `assertNativeExtraHigh`

Verify the actual native composer, independently of the broker's command metadata.

## `(file)`

A failed live acceptance may never have reached its own `finally`, for example a

crashed Node process or an older unbounded CDP wait. This is the same exact test

ownership predicate as the fixture creation below, not a general-purpose archive

tool: it touches only paused disposable `live-acceptance-<timestamp>` workstreams.

These are page-local draft IDs, never ChatGPT backend conversations;

the backend correctly refuses archive PATCH against them with HTTP 400.

Do not multiply a ChatGPT account-level 429 into N more backend

requests on the other fixtures. They stay paused and recoverable.

A disposable fixture with no outstanding ChatGPT conversation must not

permanently accumulate in the app's durable managed workstream list.

## `blocked`

Real ChatGPT: a completed non-tool turn must be diagnosed instead of

creating a second send, even though this workstream has auto-advance on.

## `first > journal`

An absolute-path connector read needs no inferred cwd. Requiring `row.workspace`

falsely rejected a genuinely working chat even when the exact read was recorded.

The recorder's successful tool event is stronger evidence of execution than a

convenience workspace inference or an activity/lease timestamp alone.

## `(file)`

A successful Core call may complete before the assistant has finished

its turn. Recovery is meant to address a stopped existing chat, not

interrupt a still-writing first answer.

a journal append may be incomplete during this read

ChatGPT can begin the next assistant segment in the SAME millisecond

as a preceding segment's `turn_end`. A quiet segment is not a quiet

conversation; sending recovery then interrupts live generation.

The full acceptance mode checks the entire paused lease boundary. For a focused

archive/replace diagnosis `--replace-only` keeps all real browser, connector and

backend checks, without the unrelated five-minute lease wait.

## `doneMode`

The focused completion acceptance drives a disposable real auto-advancing workstream
without ordinary tools. The model must actually call `done` and finish that turn. The
script then proves that no later turn appears in the recorder and that the workstream has
no command or error before sending a separate explicitly authorized `continue` request.
The second request must issue a fresh claim in the same ChatGPT conversation while
retaining the completion record and retiring the released token. No automatic send after
completion counts as evidence for later reuse, and no fixture process tunes the live
controller's timing or claim state.

## `current`

The fixture can fail before assigning oldConversation, despite having created a

real chat. The durable row owns that chat and gives its exact id for cleanup.
