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

Feature 015 addition: isolated workstream setup instructions and tool arguments may contain a per-workstream claim token in the fixed format `ct_` plus base64url(32 random bytes), 46 characters total. `redact` masks the explicit `\bct_[A-Za-z0-9_-]{43}\b` pattern to `ct_***` before the generic 40+ opaque-string mask, so claim tokens never appear in the Activity log, diagnostics clipboard export or JSON export. The session recorder mirrors this redaction for `claim_token` arguments and recorded text values (Feature 015 FR-012; `docs/design-notes/src/main/logger.ts.md` is the maintained rationale per `AGENTS.md` §3).

## `ECHO_TO_CONSOLE`

Opt-in console echo for troubleshooting a start-up that never reaches the UI. Off unless `CLF_DEBUG=1`, so logs are not exposed by default, and it prints the redacted text so enabling it can never surface a credential.

## `echoFailuresToStderr`

Headless deployments have no diagnostics panel, so this RAM-only ring buffer made every "loud" failure silent: the 2026-09 transport-attribution alarm called `logError` on the rack daemon and not one line reached the systemd journal, because nothing ever read the buffer. Fail-loud that lands in an unread ring buffer is fail-silent.

The headless entrypoint therefore opts error- and warn-level records into an unconditional stderr echo, so journald captures them. Deliberately not gated on `CLF_DEBUG` — that switch is for debug/info chatter, never for errors. Messages are already redacted on insertion, so the echo can never surface a credential. The Electron app never enables this and keeps its panel-only behaviour unchanged.

## `log > listener`

Writing a log line must never be able to break the code that wrote it. Listeners run synchronously on the caller's stack, and the one that matters here reaches the renderer — which can already be gone while teardown is still logging its own progress. A throw from there used to propagate into the shutdown step doing the logging and kill it outright; that is how a force-close timer stopped forcing anything and left the app draining a half-closed socket forever. There is nowhere useful to report this: the log is the reporting channel.

## `formatLogAsJson`

Machine-readable diagnostics export. Messages are already redacted on insertion.
