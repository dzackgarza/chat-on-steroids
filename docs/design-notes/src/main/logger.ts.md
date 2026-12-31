# Design notes: `src/main/logger.ts`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `(file)`

Minimal in-memory log for the diagnostics panel.

Nothing here is written to disk. Callers are responsible for not passing secrets; as a backstop, anything that looks like an OpenAI key or a tunnel token is masked before it is stored, so a mistake upstream cannot leak a credential into the UI.

A line written while a tool call is running inherits that call's agent, which is what makes the per-agent Activity filter mean anything. Lines written outside a call — startup, the tunnel, the servers — stay unattributed, because they genuinely are.

## `redact`

Masks anything shaped like a credential, wherever it appears in a message.

Long opaque strings are tokens far more often than they are prose.

A claim token of a workstream has the fixed format `ct_` plus 43 base64url characters. `redact` masks it as `ct_***` before the general mask of long strings, so no claim token appears in the Activity log or in a diagnostics export.

## `ECHO_TO_CONSOLE`

Opt-in console echo for troubleshooting a start-up that never reaches the UI. Off unless `CLF_DEBUG=1`, so logs are not exposed by default, and it prints the redacted text so enabling it can never surface a credential.

## `echoFailuresToStderr`

Headless deployments have no diagnostics panel, so this RAM-only ring buffer made every "loud" failure silent: the 2026-09 transport-attribution alarm called `logError` on the rack daemon and not one line reached the systemd journal, because nothing ever read the buffer. Fail-loud that lands in an unread ring buffer is fail-silent.

The headless entrypoint therefore opts error- and warn-level records into an unconditional stderr echo, so journald captures them. Deliberately not gated on `CLF_DEBUG` — that switch is for debug/info chatter, never for errors. Messages are already redacted on insertion, so the echo can never surface a credential. The Electron app never enables this and keeps its panel-only behaviour unchanged.

## `log > listener`

Writing a log line must never be able to break the code that wrote it. Listeners run synchronously on the caller's stack, and the one that matters here reaches the renderer — which can already be gone while teardown is still logging its own progress. A throw from there used to propagate into the shutdown step doing the logging and kill it outright; that is how a force-close timer stopped forcing anything and left the app draining a half-closed socket forever. There is nowhere useful to report this: the log is the reporting channel.

## `formatLogAsJson`

Machine-readable diagnostics export. Messages are already redacted on insertion.
