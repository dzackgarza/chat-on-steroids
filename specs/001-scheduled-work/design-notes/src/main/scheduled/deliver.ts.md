# Design notes: `src/main/scheduled/deliver.ts`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `(file)`

One try to send the message of one run.

The app opens one window for the run, operates ChatGPT's own controls through the selector
library (`extension/chatgpt-dom.js`), and reads the outcome from the page's own send request:
`POST /backend-api/f/conversation` (docs/scheduled-work-states.md). Page structure is used to
operate a control. It decides no outcome.

The request is paused before it leaves the browser and is compared with the run: the text,
the power setting, and for the same chat the conversation. A request that differs does not
leave the browser.

## `TryInput > conversation`

`same_chat`: the conversation that gets the message.

## `TryInput > ownDrafts`

Draft digests of messages that the app typed before: text in a prompt box that is the app's.

## `TryInput > stage`

Records a step of the page work. A step is not a change of status. The `tab_opened` step names
the target of the page it opened (`targetId`), so that a later process can close a page that a
cut-off try left (engine.ts `closeCutOffPage`). The try records it as soon as the page exists:
`Page.navigate` can take tens of seconds, and an app stop in that time must still find the page.
`page_navigated` records the address after the navigation.

## `HISTORY_URL`

The page's own read of the conversation that it shows.

## `TOO_LONG_CODES`

ChatGPT's codes for a conversation that takes no more messages (AGENTS.md §11).

## `DOCUMENT_WAIT_MS`

Waits. An expired wait is not a verdict: the caller records the facts it has.

## `Wire`

What the app has read from the page's exchange with ChatGPT's server.

## `Wire > stopped`

Why the app stopped the request before it left the browser.

## `Wire > streamEnded`

The answer to the send request ended. Its body can be read then.

## `Wire > history`

The page's own read of its conversation: the status, and for a refusal the body and the wait time.

## `parseJson`

JSON text from the page or the server. Text that is not JSON gives undefined.

JSON.parse reports text that is not JSON only by a throw.

## `watch > why`

A message for the same chat goes to that conversation, after a message of it. A page

that did not load the conversation names no conversation or the root as the parent.

## `streamErrorCode`

The error code that ChatGPT's server put into the event stream of a send, or null.

## `trySend`

Makes one try. The page is closed before this returns, whatever the outcome.
A page that crashed, hung or detached is closed too: Chrome keeps a crashed page as a target
until `Target.closeTarget` closes it. When the close fails, the try records the stage
`tab_not_closed` with the target and Chrome's message; the outcome does not change.

## `trySend > selectorError`

The last failure of a call into the selector library, for the facts of an outcome.

## `trySend > withdrawDraft`

Leaves no text of this run in the prompt box. ChatGPT keeps such text as a draft.

## `trySend > held`

The prompt box holds text. ChatGPT keeps a draft of a message that was typed and not

sent. A draft that the app typed for a run is the app's to remove. Any other text stays.

## `trySend`

Text that the app did not type. It stays; `withdrawDraft` must not run.

## `trySend > onDot`

`https://chatgpt.com/` can open the Dot of the owner at `/dots/`. Nothing is typed,
cleared or sent there. The try clicks "New chat", waits 1.5 seconds and looks again. A Dot
that stays gives `prompt_box_not_ready`. A few milliseconds remain between the last look
and the click.

## `trySend > history`

The page reads the conversation before a message can go into it. The answer to that

read says if the conversation takes messages.

## `trySend > conversation`

The server accepted the message. Name the conversation and confirm it by the message id.

## `trySend > refused`

An event stream that ended with an error code is a refusal inside a 200 answer.

## `trySend`

A failure that has no name must not leave the tab open or held.
