# Design notes: `src/main/scheduled/cdp.ts`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `Json`

Chrome DevTools Protocol client for the automation browser.

Scheduled work reads its evidence here: the requests and responses of a ChatGPT page, and
reads of ChatGPT's server from a page of its origin. The protocol reference is
https://chromedevtools.github.io/devtools-protocol/ ; sessions use the flat mode of
`Target.attachToTarget`.

Each expected failure is a tagged result. A thrown error from this module means a state
that the caller did not name.

## `CdpConnection > open`

Connects to the browser endpoint. A browser that does not answer is a named state.

fetch reports "no browser on this port" and "no answer in time" only as a rejection.

## `CdpPage`

One page of the automation browser, attached before its first navigation.

## `CdpPage > contexts`

Execution contexts of this page by id: the main world and each isolated world.

## `CdpPage > open`

Opens a blank page in its own window, attaches, and turns on the event domains. The
caller then navigates, so the first document request is seen. A page in its own window
is the active tab of that window; ChatGPT's send control does nothing in a background tab.

## `CdpPage > subscribe`

Events of this page. When the page closes or crashes, the browser says so on its own
session; the listener gets that as `Inspector.detached`.

## `CdpPage > evaluate`

Evaluates in the page's own world.

## `CdpPage > selectorWorld`

The isolated world in which the extension's selector library is loaded, or null while the
content scripts have not run in the current document.

## `CdpPage > evaluateWithSelectors`

Evaluates in the selector library's world. `extension/chatgpt-dom.js` owns each selector.

## `CdpPage > close`

Stops the page's listeners and closes it with `closeTarget`.

## `closeTarget`

Closes a target with `Target.closeTarget` and answers when Chrome reports the target destroyed
(`Target.targetDestroyed`, with target discovery on). Chrome answers `Target.closeTarget` before the
page is gone, because the close first runs the page's unload; Puppeteer's `Page.close` waits for
the same event (`packages/puppeteer-core/src/cdp/Page.ts`). A target not destroyed within
`NO_ANSWER_MS` gives `no_answer`, like a command without an answer. It also serves a process
that holds no attached page for the target (engine.ts `closeCutOffPage`). A crashed page closes
like any other. The protocol error "No target with given id found" means the target is
already gone, and counts as closed (Puppeteer classifies the same answer in
`packages/puppeteer-core/src/cdp/Extension.ts`). Every other failure is returned to the
caller.
