# The justfile recipes

This file holds the design notes for the recipes in `justfile`. `just --list` shows a one-line
summary of each recipe.

Build, packaging and the QC gate use the package scripts in `package.json` through `bun run`. AGENTS.md §19
documents that workflow.

## Session recordings

`sessions`, `journal`, `journal-ui`, `transcript`, `search`, `tabs`, `tidy` and `who` read the
app's durable recordings. These live outside the repo, in the Electron userData directory
(`~/.config/chat-on-steroids/sessions` on Linux, `~/Library/Application Support/chat-on-steroids/sessions`
on macOS). `src/main/session/store.ts` writes them:

- Tool activity appends to `events.jsonl`.
- Each user or assistant message is one shard under `messages/`. The shard is rewritten in
  place while the message streams.
- Oversized text spills to `assets/`.

A transcript is those producers merged and ordered by `origin ?? seq`.

Tool rows print as headlines. For the exact arguments and result of one call, read its record
from the log:

```sh
jq 'select(.call.callId == "<id>")' <session>/events.jsonl
```

### `journal` and `journal-ui`

`journal` puts the chronological meaningful actions above a continuously refreshed panel of
workstream, turn and tool state and inactivity evidence. Repeated source inspections and
auto-continuation turns are summarized. Edits, tests, failures and process completions keep
their recorded times. It uses Python Rich for the live panel (`apt install python3-rich`).

```sh
just journal
just journal 3 50 sage-indefinite-port
just journal 3 50 sage-indefinite-port verbose
```

`journal-ui` is the full-screen searchable lnav view. Press G to move to the end and follow new
events; scrolling up pauses the displayed position. It needs lnav (`apt install lnav` or
`brew install lnav`).

### `transcript` ordering

Sessions from before the shard migration keep their messages in one legacy map,
`messages.json`, instead of shards. The recipe reads both.

A message shard is rewritten in place as it streams, and a reloaded page reports old messages
again, so `seq` is append order, not conversation order. `origin` holds the first position of a
rewritten item; `src/shared/chronology.ts` orders by the same key. Known limit: tool rows still
sit where `seq` put them, which draws a slow call after the turn it ran under. Port the
`chronology.ts` grouping if that becomes a problem.

A transcript is long and often piped into `head`, so a broken pipe exits quietly.

## `chats`

`chats` covers every chat on the account, whether or not it ever used the connector. Columns:

- `last msg` is the age of the newest message in the conversation itself.
- `state` is `busy` when ChatGPT says that a turn runs and the chat changed in the last ten
  minutes; `idle` when ChatGPT says that no turn runs; `unverified` when the two facts do not
  agree or the turn state is not available; `error` when ChatGPT gave no metadata.
- `model` is the model that answered last. `msgs` and `tools` count messages. `~tok` sizes the
  chat. The last column gives the reason of a state, or the state of the local copy when that copy
  is not current. The id is what `say` wants.

The private service first reads the start of the chat list, so a chat that another client opened
is in the answer. The sidebar list's times are not trusted: they freeze while a long turn runs. So
the recipe takes the `candidates` newest chats (default 20) and checks them with ChatGPT's cheap
metadata and `stream_status` calls. The service then reads the body of a chat that is listed when
it is busy, or when the local copy is absent or old. A generating chat outside the candidates is
missed; raise `candidates` to cover more. `minutes=0` lists every candidate, active or not.
`match` filters on the title.

`~tok` counts user, assistant and tool text at four characters per token. Hidden reasoning,
system prompts and tool schemas are not visible from here, so it sizes a chat; it does not
reproduce ChatGPT's context counter.

It needs no browser: the private service makes each request and records it in the activity log.
With no service the recipe says so and fails. `offline=true` reads only the local copy and needs no
service.

## `chat-log`

`just chat-log chat ID`, `just chat-log operation ID` and `just chat-log sync ID` print the
activity log of the browser chat service for one chat, one operation or one synchronization
run, oldest first: each backend request (trigger, method, path, status, duration, `Retry-After`),
each state transition with its evidence, and each reconciliation with the server. The log holds
no credential and no message text. The interface reads the same records from `GET /api/log`.

## The browser's tabs: `tabs`, `tidy`

`chats` reports what this app recorded; it cannot see a tab. Chromium's DevTools endpoint
(`devtools`, `http://127.0.0.1:9222`) can, and it is the only thing that knows a conversation
is open twice. Every tab the app opens carries a `clf` marker and nothing closes it when the
command ends, so tabs pile up: duplicates of live chats, and chats whose work finished hours
ago. These recipes need Chromium started with `--remote-debugging-port=9222`.

In `tabs`, one conversation in two tabs means a later command opened a second tab and did not
reuse the one already showing that chat. Only the first is worth keeping.

### `tidy`

`keep` is a comma-separated list of conversation ids never to archive, whatever their idle
time. A chat under active management is quiet between pushes, and quiet is not finished.

Archive calls run in a tab opened for the purpose, not in an existing one, for two reasons. A
page wedged enough to be worth archiving cannot run the request. And Chromium freezes the
renderer of a tab left in the background long enough, so an idle tab stops answering CDP
entirely, which is every tab by the time a sweep is worth running. The new page needs about six
seconds before it can run a request at all.

The archive goes through the page's own session, which is the only thing holding the
credentials. The conversation and the operation are both named explicitly, so it cannot land
on delete the way driving the chat's menu could. The JavaScript expression is built by
concatenation, not an f-string: a literal doubled brace is how just opens an interpolation, and
just reads the recipe before Python sees it.

A second tab on a conversation that is still live is closed; the chat is kept.

Every send opens a command tab on bare chatgpt.com, and a send that never redeems leaves its
tab behind. These tabs carry no conversation id, so the main loop never sees them, and they
accumulate one renderer at a time until the host is swapping, which kills the workers' own exec
sessions. A managed chat's own tab is momentarily bare too, between opening and navigating to
the conversation, and closing one of those takes a live worker off the air. The two look the
same in a single snapshot, so `tidy` looks twice: a tab still bare eight seconds later is not
on its way anywhere. It keeps the newest survivor as the app's spare.

## Changing chats and projects

`archive`, `unarchive`, `delete`, `pin`, `unpin`, `rename`, `move`, `unmove`, `projects`,
`project-new` and `project-delete` call `scripts/chat-manage.py`. The private
service sends the request that the chatgpt.com page sends for the same menu action. The requests are in `docs/chatgpt-backend-api.md`, "Chat and project management".
Each recipe takes conversation ids; a project is an id (`g-p-…`) or its exact name.

Archiving is how a chat leaves management, and a chat archived on a wrong call is still a live
worker: it keeps executing, it just stops being reachable. `unarchive` brings it back into the
managed set, so it can be pushed again.

## Driving chats: `say`, `new`, `interrupt`, `revive`, `state`, `who`

These recipes ask the private Rust service on its local socket. They need no browser tab and no
desktop app. With no service each one says so and fails. The routes are in
`specs/003-browser-chat/contracts/http.md`.

A sending recipe prints `operation <id>` on standard error before it sends, and one JSON report on
standard output. `sent` is `true`, `false`, or `null` when the delivery is not known. The exit code is
0 only for `true`. The recipe returns when the chat has the message; the service continues to read
the answer, also when the terminal closes. `just chat-request outcome <operation>` gives the receipt
with the complete answer. Never send again after `null`: read the receipt.

The optional last argument is the power: `instant`, `medium`, `high`, `extraHigh` or `pro`.

### `say` and `new`

`say` sends only when the last turn of the chat is known to have ended. While a turn runs, or while
its end is not established, it refuses, sends nothing and keeps no message for later. It also refuses
a chat that an execution owns. `new` prints the id of the new chat in `chat`.

### `interrupt`

It destroys what the running turn was producing, so it is its own verb and never something `say`
decides to do. The report gives the stop first:

| `stop.state` | Meaning | Sends |
| --- | --- | --- |
| `stopped` | the record of the turn shows the interruption | yes |
| `alreadyEnded` | the turn had ended before the stop | yes |
| `unconfirmed` | the stop was asked, or could not be delivered, and no record shows the end | no |
| `unavailable` | the state of the chat could not be read or the stop could not be asked | no |

A `200` of ChatGPT for the stop does not prove the stop, so only the record of the turn gives
`stopped`.

### `revive`

It recovers the observation of the last operation in the chat, with no new send, and then follows the
rule of `say`. `recovery` in the report names that operation and its result; it is `null` in a chat
that has no operation of this service.

### `state` and `who`

`state` gives the last evidenced state at ChatGPT with its source and time (`chatgpt`), the state of
the observation by this service (`observation`), whether an answer is available (`answer`), and the
execution that owns the chat (`owner`). `who` gives only the owner, or `null`. Neither makes a
request to ChatGPT.

## `live-chat-recovery`

`just live-chat-recovery CASE` starts isolated services with the signed-in ChatGPT session and
checks ordinary delivery with chats that it makes and deletes itself. It sends real messages:
`opening` sends 2, `ordinary` sends 12 (the 2 of `opening` included), `medium` and `pro` send 1
each. A finished step is recorded in `~/.local/state/chat-on-steroids/live-recovery` and is not
sent again while the checked code is unchanged. A step that made a send and did not finish stops
the check: read its receipts, and do not send it again. The commit check reads the retained
evidence of `ordinary` and sends nothing.

## `install`

`bun run dist:*` writes an artifact into `release/` and stops there. That leaves the last step,
putting the artifact where the launcher points and restarting, as something a person does by
hand and forgets. `just install` is that step. It follows the launcher on PATH to find what to
replace, so it upgrades whatever installation this machine has, not a path written in the
justfile.

- The launcher is normally a symlink into the install directory. The recipe replaces what it
  resolves to, so the launcher, the `.desktop` entry and the tray icon keep working.
- An AppImage runs from a mount of its own file, so the app is stopped before that file
  changes. SIGTERM is the app's ordinary shutdown; it drains in-flight MCP work and writes its
  durable state. Its four phases in `src/main/index.ts` have budgets of 75 seconds in total, so the
  recipe waits 90 seconds. The process is matched by name, not by path: the running app's argv holds the
  `/tmp` mount it unpacked itself into, never the file being replaced. Linux truncates a
  process name to 15 characters, so the name is `chat-on-steroid`.
- The new AppImage is written beside the target and renamed, so a failed copy cannot leave a
  half-written file where the launcher points.
- The browser runs the extension from wherever it was loaded unpacked, which the AppImage never
  touches. Skipping this step leaves the browser on an old build while the app reports a
  successful install, and every extension-side fix silently does nothing. The files are copied
  into the loaded directory, not swapped for it: the browser holds that exact path, and a loaded
  copy can carry files of its own that are not ours to remove.
- When the app ran in an installed systemd user service, which the recipe reads from its cgroup before
  the stop, the recipe starts that unit again, with the environment that the unit sets. Otherwise
  the new app starts in its own transient service, `chat-on-steroids-app-<start time>.service`, with
  the environment of the user manager. An install that itself runs in a service would otherwise
  take the app down when that service ends. `ExitType=cgroup` keeps the programs that the app
  opened, such as a browser, alive when the app exits.
- On a launcher host, the bridge answering on a port is the proof that the app came back on the new build.
- On the headless server no launcher is on PATH: the app is this checkout, which the user unit
  `chat-on-steroids.service` runs through tsx. There the recipe restarts that unit, which then runs
  the checkout as it is (the pushed tree plus any uncommitted changes in it), and builds nothing.
  It restarts the unit only when a file the service runs (`src`, `extension`, `resources`,
  `docs/agents`, `package.json`, `bun.lock`, `tsconfig.json`) changed after the unit's main
  process started, or the unit is not active: the running process already runs the checkout
  otherwise. The native delivery workflow runs the install after the accepted publication; no push
  runs it. When each push still ran it, the restarts stopped the daemon before its bridge came up (21 starts in
  one hour on 2026-12-10, the bridge up in 2), so its tab reaper did not run. The recipe does not wait for the bridge: the daemon there takes
  about six minutes to reach it (journal, 2026-12-10: start 10:48:24, bridge 10:54:27). systemd
  reports the unit active once node has started; a tree that crashes at start passes the install, and the journal and unit state show the crash loop. The
  service owns recovery of the invocations that the restart interrupts. A host with neither a
  launcher nor the unit is an error.

## `machine`

A state machine of a spec is a TLA+ module under `specs/*/machines/`, and a graph is a `.dot`
file under `specs/`. `just machine FILE` checks one of them: TLC runs the model that a `.cfg`
file names on the module of the same name, and Graphviz parses a `.dot` file.

- The TLC call, its options and the jar pin are copied from the `machine` recipe of the owner's
  openmath-status repository. That recipe runs a fixed list of models; this one takes one file.
- TLC is the `tla2tools` 1.7.4 jar, downloaded once to `~/.cache/tla2tools/` and checked against
  a pinned SHA-256 before each run. It needs `java` on PATH.
- TLC exits 0 when every invariant and property of the `.cfg` holds, 12 on a broken invariant,
  13 on a broken temporal property and 10 on a false `ASSUME`. Its output goes to the terminal
  and its state files go to a temporary directory that the recipe removes.
- A module with no behaviour (constant operators and `ASSUME` lines only) still has a `.cfg`,
  because TLC evaluates the `ASSUME` lines of the module it loads.
