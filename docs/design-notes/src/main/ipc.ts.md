# Design notes: `src/main/ipc.ts`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `(file)`

IPC surface.

A fixed list of named handlers, each validating its own input with zod. There is no
generic "call this method" or "read this file" channel, so a compromised renderer
gains only the operations listed below — it can never reach the filesystem or spawn
a process directly. Secrets travel one way: the renderer can set or clear the API
key but can never read it back.

## `ALLOWED_LINKS`

The only URLs the renderer may ask the OS to open.

ChatGPT renamed this page from Connectors to Apps and the button followed it; the

allowlist did not, so "Open Apps" had been refused here ever since.

Where the key for the goal loop comes from. The button beside the key field is useless

without this: `link:open` refuses anything not named here, so it threw where nobody

was looking and the button did nothing at all.

## `settingsPatch > desktopTunnelId`

The Desktop connector's own tunnel. Empty is normal and means "not published":

Desktop is optional, and most users will never create a second Secure Tunnel.

## `settingsPatch > autoTokens`

Floored well above what a fresh chat holds, so a threshold cannot be set somewhere

every conversation is already past the moment it opens.

## `settingsPatch > model`

An OpenRouter model id, and validated only as a shape: the catalogue changes weekly,

and an allow-list here would mean this app deciding which models exist.

The leading `~` is OpenRouter's own marker for an alias that always resolves to the

newest model in a family — `~deepseek/deepseek-v4-flash-latest` and eleven others. The

picker lists them because the listing does, so refusing them here meant the one kind

of entry most worth choosing was the one kind that could not be saved.

## `mergeSettings`

Three-way merge for the renderer's settings form.

The Chrome extension is a second writer for Goal/Auto Compact. The renderer previously sent
a blind full snapshot for every checkbox/theme edit, so a snapshot captured just before an
extension write could land just after it and silently undo that newer value. A field which is
unchanged between `base` and `wanted` was not edited by this renderer save and therefore keeps
the current main-process value. A field that differs was deliberately edited here and wins.

## `handle`

Wraps a handler so a thrown error becomes a message the UI can show.

## `registerIpc`

Native package smoke uses this as the end-to-end renderer readiness barrier. Unlike

`did-finish-load`, it can only happen after the renderer's first IPC request has completed

secure-storage availability/decryption probes and the rest of the initial state snapshot.

Renderer palette changes are immediate, so keep OS/Electron-owned chrome in lock-step too.

Without this, selecting Dark on macOS left the title bar, menus and file picker in the

system theme until restart (and startup still defaulted to system before index.ts applies it).

BrowserWindow's native backing color is fixed at construction unless updated explicitly.

Keep it in lock-step too: the default macOS application menu exposes Reload, and after a

live theme switch an old opposite background otherwise flashes behind the renderer while it

paints again. This is also the color Electron shows during any later renderer reload/failure.

Switching multi-agent mode off has to be able to remove the `agents` tool from the

schemas, and the exposed surface only ever widens by default. So the latch is

released here — the one place that knows the user made the decision

deliberately — and the settings screen tells them to reconnect the connector, which

is what makes ChatGPT read the clean schemas.

## `registerIpc > authorityPersistError`

Order matters, and it used to be wrong. Pausing the run and withdrawing worker browser

commands has to happen while the bridge can still cancel those transports; stopping the

bridge first left queued worker/revival commands behind for a later restart to deliver.

## `registerIpc`

Off pauses execution; it is not the destructive Clear swarm action. Preserve every

prime-owned worker history so re-enable/restart can still show and revive exact chats.

Identity and workstream leases need the paired browser even without recording.

Permissions and the second tunnel id both decide whether the optional Desktop

connector should be published. Without this, enabling desktop access or pasting its

tunnel id left the connector unpublished until the user happened to reconnect, with

the card still saying "not published" and nothing explaining why.

The config and runtime side effects above still complete so the app does not stay half-on,

but the UI must not be told the pause was safely accepted when its retained authority

snapshot failed to cross disk. Startup with the feature off restores and canonicalizes

that same history instead of deleting it.

Stores one of the two keys the app holds, by name.

The name is an enum rather than a string, so the renderer can choose *which* credential
it is writing but cannot name a slot nobody defined — and the value still only ever
travels inwards. Nothing reads a key back out over IPC; the state carries a boolean.

The OpenRouter catalogue, newest first, one page at a time.

Fetched here rather than in the renderer for the same reason every other network call
is: the key that authorises it never crosses this boundary. The page size is the
module's own, so the renderer cannot ask for the whole catalogue in one call.

This is a Core transport setting just like changing the method/tunnel id in the form.

Apply it immediately when connected rather than saving a path the running child never

uses until some unrelated future reconnect.

------------------------------------------------------------- sessions

## `registerIpc > limit`

Keep one renderer payload small even when the store can index much more history.

## `registerIpc > cap`

The renderer draws a timeline, not the whole log: the tail is what matters and

the rest stays one click away rather than being pushed over IPC every refresh.

The renderer never paints more than 160 rows. Sending nearly twice that on every first

load was pure cloning/IPC work; later refreshes use the sequence cursor below.

## `registerIpc > detached`

Detach first. The recorder maps live ChatGPT conversations to session ids, so

deleting the folder underneath a live one left it appending to a session that no

longer existed — the events went to a resurrected half-session with no summary.

Forgetting the mapping makes the next observation open a fresh session instead.

## `registerIpc`

---------------------------------------------------------------- bridge

This is a recovery path for the extension bundled with *this installed app*. Never use

releases/latest here: an old app must not fetch a newer extension with a newer protocol.

Opens the folder Chrome should load the extension from.

The renderer never learns the path unless it asks for it here, and all it can do
with the answer is show it; the open itself happens in the main process against a
path the renderer did not choose.

----------------------------------------------------------------- swarm

Clearing one row in the app: the prime ends the run, clearing a worker ends only that worker.

The queued bootstrap is withdrawn here rather than from inside the broker. The broker
deliberately knows nothing about HTTP or tabs, and `drop()` reaches `failAgent` from
inside a delivery — cancelling from there would re-enter it. An IPC call never is.
`tidyCommands()` would retire the command on its own at the next poll; doing it now is
what stops a tab opening for a worker the user has just cleared.

The prime's report stays in the main process: the renderer needs the outcome, not

the message queued for the prime agent.

## `registerIpc > push`

Push updates so the UI reflects tunnel progress without polling. buildState() crosses

async secret/bridge reads, so an older snapshot can otherwise resolve after a newer one and

repaint stale config/status. Latest-request-wins makes the push stream monotonic.

Sends to the renderer, if there still is one.

A null window was always handled; a *destroyed* one was not. Electron keeps the object
alive after the window is gone, so `getWindow()` stays truthy and merely reading
`.webContents` off it throws. That is not just a missed repaint: `onLog` runs inside
`log()`, synchronously, on the caller's own stack — so once the window was destroyed,
every log line written during teardown threw into whatever was writing it. The MCP drain's
force-close timer died on its own `logWarn` before it could force anything, and the app
sat draining a half-closed tunnel socket forever, with no window, no tray, and the
single-instance lock still held.
