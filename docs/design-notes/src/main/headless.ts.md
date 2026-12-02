# Design notes: `src/main/headless.ts`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `(file)`

Headless server entrypoint for running Chat On Steroids as a standalone daemon.

Runs the core MCP server and Cloudflare tunnel without any Electron UI, display server,
or browser dependencies.

## `main`

The daemon has no diagnostics panel, so the in-memory log is unreadable in production.

Echo error/warn records to stderr unconditionally so the systemd journal captures them;

without this the 2026-09 attribution alarm "fired" into a buffer nobody could see.

token file optional

Request ownership must exist before either the MCP server or the bridge can race in —

the same startup contract the desktop entrypoint honors (see index.ts). Skipping this

left the in-memory registry empty after every daemon restart, and because the durable

snapshot is overwritten wholesale on the next live observation, it also destroyed every

previously proven owner on disk.

Configure browser opener for headless environments via Chrome DevTools Protocol

## `main > opened`

/json/new answers with the new target; its id is how the app tracks this exact tab.

## `main`

deliverOne() must receive the failure. Returning undefined falsely

reports a successful browser-open attempt and leaves its workstream

waiting for an ACK from a tab that was never created.

## `main > closing`

The tab an expired command was opened in. The marker is unique per command, so matching

on it can only ever reach the tab the opener above created for that command.

Chrome exits when its last page closes, and every close below can be the last one: a

command tab given up on, a reaped duplicate, a slept chat, a remount. On 2026-10-09 that

exited the browser at 10:30 (a give-up closed the page the reaper had left) and again at

10:33. Every close goes through here, which opens a blank page first when the target is the

only page, so closing a tab never closes the browser.

Closes run one at a time: two concurrent closes (the reaper and a sleep) each saw two pages,

each closed one, and together left none (browser exit at 14:00:52 on 2026-10-09).

## `main`

Exact tab accounting for the tab reaper, over the same CDP HTTP endpoint.

The sleep/wake tab driver, over the same CDP HTTP endpoint. Unlike the opener above it

throws on failure on purpose: sleep-wake.ts treats a failed close/open as the loud

abort of that sleep or wake, never as something to paper over. /json/new is PUT-only on

current Chrome, and /json/close/<id> is the HTTP form of Target.closeTarget.

Slept conversations survive a daemon restart as durable state; restore them (keyless,

on the fallback timer) before the bridge starts refusing or accepting pushes for them.

The headless daemon never wired the broker's persistence, so every agents action=spawn

failed its durable acceptance barrier (persistCriticalSwarmNow() had no sink) and no run

could survive a restart. Mirror index.ts: sinks from startup, then restore before the bridge.

## `main > shutdown`

Same phase order as the desktop teardown (index.ts): only after the listeners have

stopped admitting work may the request handlers' owned child processes go. Exiting

without this left every live exec session — shells, servers, watchers — running

until cgroup teardown happened to clear them, the exact accumulation recorded in

docs/exec-orphan-audit-2026-09-09.md.
