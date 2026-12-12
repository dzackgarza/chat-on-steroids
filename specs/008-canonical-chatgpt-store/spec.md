# Feature Specification: One local store of ChatGPT.com conversations

**Feature**: 008-canonical-chatgpt-store | **Created**: 2026-12-05
**Status**: Specification. The owner decided D2 on 2026-12-05 (FR-008).

**Input**: The owner's request of 2026-12-05 to absorb `chatgpt-web-export` into this app.

## Starting point (observed 2026-12-05)

- `chatgpt-web-export` (revision `8f9b48b`) reads ChatGPT.com through a signed-in
  Chromium over CDP and writes a file library (`manifest.json`, and one
  `conversation.json` and `conversation.md` for each chat) at
  `/home/<user>/agent-transcripts/chatgpt-browser`. It runs only when a person starts
  it. Its successor checkout `agent-conversations` (revision `a902cf0`, the same
  remote repository) adds a collector of five transcript sources with an hourly
  timer template; its selector `chatgpt-web` runs the same CDP export. No timer of
  the successor is installed.
- The replica of [003](../003-browser-chat/spec.md) (`src/main/browser-chat/replica.ts`,
  one SQLite file for each account) took its first chats from that library, and its
  synchronization engine (`src/main/browser-chat/sync.ts`) is the port of the change
  detection of the export tool (003 task T017). The replica holds a body for each of
  the 2,201 entries of the library's manifest, which was last written on 2026-11-26.
  It also holds 651 listed chats with no body yet.
- While the service runs, it reads a chat on open, reads again after each local
  operation, and makes a list check each 5 minutes (003 FR-007). No job reads the
  archived list, the project lists or the bodies of listed chats with no body, except
  the first synchronization and an owner Refresh.

The capabilities of the export tool and their dispositions are in
[research.md](research.md). The parts and their paths are the graph
[architecture.dot](architecture.dot).

## User Scenarios & Testing

### US1 — The store stays current with no manual command (P1)

The owner uses ChatGPT.com, other clients and this app. With no command from the
owner, the store gets each chat of the account: live, archived and project chats.
A chat that ChatGPT later deletes stays in the store with its body.

**Independent test**: Start when the sync status (`GET /api/account`,
`upstream.sync`) names no chat left unread. With the interface of the app closed and
the service running, create a chat on ChatGPT.com and archive another, then run
`just chat-sync` at once. The store has the body of the new chat and the archived
state of the other, and the activity log of the run shows one body read, for the new
chat. Load: the run reads each list page (about 30 pages of the live and archived
lists and one list for each of 13 projects on 2026-12-05) and one body. Separately,
`systemctl --user list-timers` shows the timer of FR-002 with its next run; the check
does not wait for it.

### US2 — The export library goes into the store once (P1)

The chats of the existing library go into the store one time. After that, no part of
this app reads the library, and no setting of the app names it.

**Independent test**: Run the import against the library. For each
persistent `conversation.json` in the library, the store holds a body of the same
chat whose `update_time` is equal or newer. Verify that import skips temporary
chats. Start the service: its configuration has no library
setting, and it starts with the store only. Load: none; the import reads local files.

### US3 — Search ChatGPT and CLI conversations together (P1)

The collector in [agent-conversations #4](https://github.com/dzackgarza/agent-conversations/issues/4)
opens the replica file read-only and finds the persistent chats that changed
since its last read, with the body that ChatGPT returned. The read makes no request
to ChatGPT.com and works with or without a running app.

After collection, a researcher can find a passage with
`rg -z -n -F -- 'descent datum' "$HOME/mnt/dropbox/Cloud Archive/agent-transcripts"`
and read the surrounding turns by conversation ID. A second collection reflects
renames and archive changes without duplicating unchanged chats. As in a
[receive-only folder](https://docs.syncthing.net/users/foldertypes.html#receive-only-folder),
edits to archive files never propagate to the source. The archive retains history
when a source disappears. A link to a live database cannot provide this search.

**Independent test**: Start when the sync status (`GET /api/account`,
`upstream.sync`) names no chat left unread. With the service running, open the file
read-only as FR-009
states, record the values of FR-011 for each chat, and read them again: no chat
differs. Change the title of one chat on ChatGPT.com and run `just chat-sync` while
the reader's connection stays open between its transactions: the next read shows
that chat only as changed, and its `body` decompresses to JSON whose `title` is the
new title. Load: the reads make no request (the activity log has none from them);
the run makes the requests of US1.

For cutover, collect the same chat and search the published archive for a known
passage alongside a CLI record. Read its surrounding turns. Collect again after
a rename and archive action. Verify the new metadata, one current record for the
ID, and no temporary chats in the published records.

### US4 — Every interaction with ChatGPT.com goes through this app (P2)

Each program's reads and writes of ChatGPT.com go through this app. Each capability
of the export tool that operates ChatGPT.com is a part of this app (research.md).

**Independent test**: On the laptop after the cutover, the only enabled units that
send requests to ChatGPT.com are the units of this app:
`control-plane-chatgpt-connector.service` (the app),
`control-plane-chatgpt-browser.service` (the dedicated ChatGPT browser of the app's
extension) and `chat-on-steroids-rack-session.timer` (session renewal, FR-004); the
units come from `systemctl --user list-units --all` and `list-timers --all`. No
active collector recipe sends a request to ChatGPT.com. Historical checkouts
remain frozen and have no scheduled writers. `claude-code-proxy.service` is
outside this feature: it sends model requests to the Codex endpoint
`backend-api/codex/responses`, not reads or writes of the website's conversations,
and it is not tooling of the export tool. Each row of the table in research.md with
the disposition "absorbed" or "replaced" names a working part at its stated owner. The collector receipt covers the external selector. Load:
none.

## Requirements

- **FR-001 — One store**: The replica of 003 is the one local store of the account's
  ChatGPT.com conversations. This app writes no second copy of them. A chat whose body
  read answered 404 keeps its stored body in the state `confirmedRemoved`
  ([CachedRecord.tla](../003-browser-chat/machines/CachedRecord.tla)). Records leave
  the store only by the owner's Clear (003 FR-011).
- **FR-002 — Scheduled synchronization**: A systemd user timer on the laptop starts
  `just chat-sync` each hour, with `Persistent=true`, so a run that the laptop missed
  while it slept runs at its next wake. The interval is that of the timer that this
  job replaces (`agent-conversations-sync@.timer`, `OnCalendar=hourly`). The command
  sends `POST /api/sync` (scope `list`, origin `scheduled`) to the running service on
  its owner-only socket, with the key of its private directory, and reads
  `GET /api/events` until the run ends (research.md, Decisions, D1). Each run is one
  complete synchronization run of 003 (the `synchronize` of `sync.ts`): the live and
  archived list pages, the project lists, then body reads of the chats that are
  `absent`, `partial` or `stale`. A list check that runs when the request comes does
  not take the place of this run. A run reads at most 100 bodies with 5 seconds
  between body reads, the bounds of the export tool; the chats that it does not read
  stay in their state for the next run.
- **FR-003 — Result of a run**: `just chat-sync` prints one line: the run id, the
  list entries read, the bodies read, the bodies left, and the time the run took. It
  exits with a nonzero status, and its line names the reason, when the run did not
  start or stopped with an error: no service answers on the socket, the session
  ended (sign-in necessary), or the error of the run. Bodies left at the bound are
  not an error. The activity log (003 FR-016) gives each request of the run the
  trigger `scheduled synchronization`. Print null for unavailable fields. Report failure to start when the socket is unavailable. If the stream ends after acceptance without a terminal event, report an unknown result with the accepted ID and exit nonzero.
- **FR-004 — No browser for background work**: A run uses the session file of 003
  FR-001, which the timer `chat-on-steroids-rack-session.timer` renews. It needs no
  Chromium with a debugging port.
- **FR-005 — What keeps the store current**: The hourly run of FR-002 and the read
  triggers of rule L8 at `2717f808` in [003 ui.md](../003-browser-chat/ui.md)
  keep the store current. These include initial synchronization, client start, five-minute checks, operation completion, stream recovery, and explicit synchronization, opening, scrolling, refresh, retry and attachment reads. A return from an outage or a
  renewed session needs no trigger of its own: the next 5-minute check sees the
  changes, and a change made while the laptop slept comes in with the run at wake.
- **FR-006 — One-time import of the library**: `just chat-import-library ROOT` reads
  each `conversation.json` under `ROOT/conversations/*/*/*/` and
  `ROOT/projects/*/conversations/*/*/*/`, so that a body written by a failed export
  run with no manifest entry is also taken. For each body it stores the body when the
  store has no body of that chat, or holds a body with an older `update_time`; it
  never replaces a body of equal or newer `update_time`. It sets the observed ChatGPT
  project of a chat from the folder name only when the store has none for that chat;
  it does not change local projects or local places (003 data-model.md). It writes
  one reconciliation record (003 FR-016) and the meta record `imported`: the time,
  the SHA-256 of `manifest.json`, the files read, the bodies taken, the bodies kept
  because the store was equal or newer, temporary files skipped and files that failed. Each file counts once. Malformed files and ID mismatches count as failed. An unchanged repeat takes zero bodies and counts prior imports as kept. It exits
  nonzero when a file could not be read or its conversation id differs from its
  folder name. Owner documents in the library (`README.md`, `reviews/`) are not chats
  and are not read.
- **FR-007 — End of the library in this app**: After the verified import, the
  `libraryRoot` setting, the import at service start (`importLibrary` in
  `service.ts`) and the library argument of `server.ts` are deleted. The fixtures of
  the interface checks (`just spike-library`, `scripts/test-browser-chat-spike.ts`,
  `scripts/test-browser-chat-access.ts`, `scripts/browser-chat-spike-page.ts`) are
  small replica files that `just spike-library` copies from the store, not library
  subsets. After the cutover the import command is deleted too.
- **FR-008 — Direct reader: the file** (owner decision D2, 2026-12-05): agent-conversations
  reads the replica file itself. The file is `$XDG_DATA_HOME/chat-on-steroids/browser-chat/<account>.sqlite`
  (`~/.local/share/...` when `XDG_DATA_HOME` is not set; `replicaPath` in
  `transport.ts`), mode 0600 in a directory of mode 0700, with its `-wal` and `-shm`
  files beside it. `<account>` is the account id of the session file; the `meta` row
  `account` holds the same id. The reader runs as the owner's user on the laptop.
- **FR-009 — Direct reader: access**: The service keeps the file in WAL mode
  (`journal_mode = wal`) and writes while readers read. A reader opens it read-only
  (SQLite URI `file:PATH?mode=ro`), never with `immutable=1`, which would hide later
  writes. Each read transaction sees one committed state: the service commits a body
  and its state in one transaction. A reader keeps each read transaction short,
  because an open read transaction stops a checkpoint and the `-wal` file grows. A
  reader changes no row and runs no checkpoint; SQLite itself takes its read locks
  in the `-shm` file. The service needs no lock or signal from a reader, and a reader works
  whether the service runs or not. See [SQLite WAL concurrency](https://www.sqlite.org/wal.html#concurrency).
  A missing database or mismatched account fails collection before publication.
- **FR-010 — Direct reader: the contract**: A reader may rely on these tables and
  columns at `pragma user_version` 6 (`replica.ts` at `2717f808`). The reader
  checks the version before reading chats and selects only `temporary = 0`.
  Import also skips bodies with `is_temporary_chat` set to true.

  | Table | Column | Meaning |
  |---|---|---|
  | `chat` | `id` | ChatGPT conversation id, primary key. |
  | | `temporary` | 1 for a temporary chat and 0 for a persistent chat. |
  | | `title` | Title; a list read, a body store and a rename in this app change it. |
  | | `create_time`, `update_time` | Unix seconds: the times of the last stored body (they stay after the owner's Clear removes the body); for a chat never stored, the times of its first list entry. |
  | | `list_time` | `update_time` of the newest list entry seen, or null. |
  | | `project_id` | The observed ChatGPT project (`g-p-…`), or null. Not the local project tree of 003. |
  | | `archived`, `pinned` | 0 or 1: the last list read, body read or mutation of this app. |
  | | `state` | The CachedRecord state: `absent`, `partial`, `verified`, `stale`, `inaccessible`, `confirmedRemoved` ([CachedRecord.tla](../003-browser-chat/machines/CachedRecord.tla)). |
  | | `body` | Null, or the gzip of the JSON text of the body as ChatGPT returned it (`GET /backend-api/conversation/{id}`). |
  | | `read_at` | ISO 8601 time set when `body` was stored: the time of the body read, or for a body of the library import the modification time of its `manifest.json`; null when `body` is null. |
  | `project` | `id`, `name` | The ChatGPT projects (`g-p-…` id and name). |
  | `meta` | `key`, `value` | The row `account` only. |

  Other tables and columns (`index_hash`, `list_hash`, `chat_text`, `log`, `draft`,
  `send`, and the other `meta` rows) are private to the service. A change of a
  listed table or column (removal, rename, change of meaning or format) increases
  `pragma user_version` and changes this table in the same commit. The tables of the
  local project tree (003 T039) are not in the contract until they are named here.
- **FR-011 — Direct reader: changed chats**: A reader keeps, for each `id`, the
  values it last read of `read_at`, `title`, `archived`, `pinned`, `project_id` and
  `state`. A chat is new when its `id` is not in that record. Its body changed when
  `read_at` differs: each body store sets `read_at`, and the owner's Clear sets it to
  null with `body`. Its metadata changed when one of the other values differs. A
  read of an unchanged body also sets a new `read_at`; a reader that wants only new
  content compares the body. `update_time` alone does not show a change: a chat with
  no body carries the time of a list entry, and a rename does not change it.
  `index_hash` is private (FR-010): it holds the hash of a list entry or of the
  stored body, depending on the state.
- **FR-012 — Inventory**: Each capability of the export tool has the disposition of
  the table in [research.md](research.md). A capability marked "absorbed" or
  "replaced" works at the named owner; a capability marked "dropped"
  has no counterpart, for the reason given.
- **FR-013 — Changes to 003**: At implementation these statements of 003 change to
  agree with FR-006 and FR-007: the import of the library as first replica content
  (plan.md Phase 1; tasks T015), the `libraryRoot` setting and row and the oracle
  read from library files in quickstart.md, the node `library` and its edge in
  architecture.dot, and the spike data in research.md (Decisions, "Spike data").
- **FR-014 — The service runs in the background**: The app that hosts the service
  runs on the laptop as a systemd user unit that starts with the graphical session
  and restarts after a crash (`Restart=on-failure`). On 2026-12-05 that unit is
  `control-plane-chatgpt-connector.service`, which the `control-plane` repository
  writes; it has no `Restart=` setting, and it stayed failed after a crash on
  2026-12-04. Check: `systemctl --user show -p ActiveState,Restart` of the unit gives
  `active` and `on-failure`, and the service answers on its socket.

## Key Entities

| Entity | Change |
|---|---|
| Meta record `imported` | Replaces the time-only record of 003 with the facts of FR-006. |
| Replica file | The contract with agent-conversations per FR-008 to FR-011. |

## Existing read triggers

FR-005 retains rule L8 of feature 003 at `2717f808`. Section and rule numbers in these tables refer to that revision of [the interface specification](../003-browser-chat/ui.md). Join equal reads already in flight. Initial synchronization continues after each full page of 100 entries. A background list check continues only after a full page where every unpinned entry has changed or is absent from the replica. The hourly trigger uses the full list operation with the bounds in FR-002.

Reads with no owner action:

| Read | Trigger | Bound for each trigger | Source |
|---|---|---|---|
| First synchronization: every page of the sidebar list (`conversations`, `limit=100`), live and archived, then every project chat list | The replica has no complete list (client start) | One page at a time, a pause of 0.5 s between pages, by `Continue` of [machines/ListRead.tla](../003-browser-chat/machines/ListRead.tla) (`TLA`) | `EXP` `collect_index`, `sync_library` |
| Background list check: sidebar list page 1, pins list (`pins/content`), project sidebar page 1 | Client start; the end of a local operation; each 5 minutes while the service runs, until T013 observes the times at which the page reads its sidebar list again with no owner action ([research.md](../003-browser-chat/research.md), Decisions) | One request each. A next page of the sidebar list follows only by `Continue` of [machines/ListRead.tla](../003-browser-chat/machines/ListRead.tla) (`TLA`), one page at a time. | `EXP` `collect_index` (pages of 100); `NEW` (the stop rule: the replica holds the pages that `collect_index` reads again) |
| Project chat list page 1 | A trigger of the row above while a local project with a link to a ChatGPT project is open (section 13): the list of that ChatGPT project | One request | `EXP` `sync_library`; `API` |
| Batch call | The open chat and the chat rows in view (10 ids or fewer): the end of a local operation. Each background list check: the chats that the interface opened in this service run, the 10 most recent ([machines/SyncCheck.tla](../003-browser-chat/machines/SyncCheck.tla), phase `batch`) | One call | `API` |
| `f/conversation/resume` | A stream of a send operation ends before its terminal event; a service restart during a send (section 10) | 12 tries: after 300 ms, then each time 1.5 times longer, up to 5 s | `BUNDLE` (resume retry configuration); `API` (send failures, 2026-12-02) |
| `GET conversations/{id}?num_turns=10`, and `stream_status` while its last answer is absent or `IS_STREAMING` | Recovery polling of a send operation (section 10); one read 5 s after the end of each turn | One round every 5 s, for at most 10 minutes (section 10) | `API` (send failures, 2026-12-02); `BUNDLE` |
| Body read; attachment read (`files/download` or `estuary/content`) | A cause `absentOrNotComplete` or `changeEvidence` of rule L3 during background hydration or a synchronization run | The bounds of rule L5 | `EXP` `sync_library`; rule L5 |
| `me`, `accounts/check`, `models`, `settings/user`, pins lists (`pins?item_type=` conversation, project, gizmo) | Client start | One request each | `API` (the page reads the pins lists on load, 2026-12-02) |
| `conversation/init` | Client start | One request | `API` rate limit 2 |

Reads that an owner action starts:

| Read | Owner action | Bound | Source |
|---|---|---|---|
| Every page of the sidebar list, live and archived, then every project chat list | Synchronize of the list (Settings) | As the first synchronization; then body reads by rule L5 | `EXP` `collect_index` |
| Every page of one project chat list | Synchronize of a local project with a link: the list of the linked ChatGPT project | One page at a time, a pause of 0.5 s between pages; then body reads by rule L5 | `EXP` `sync_library` |
| One body read | Synchronize of the open chat | One read (rule L3, cause `ownerRefresh`) | `API` |
| The next sidebar list page (`limit=100`, the next offset) | The list scrolls to its end, the replica has no more rows, and the backend total is larger than the count read (section 2) | One request for each arrival at the end; none while one is in flight, or while upstream is offline or limited | `OW` `loadMoreChats`; `EXP` (pages of 100) |
| Project chat list page 1 | A local project with a link to a ChatGPT project opens in the sidebar: the list of that ChatGPT project | One request | `EXP` `sync_library`; `API` |
| One body read | Open by ID or URL of a chat that is absent (rule L3, cause `absentOrNotComplete`); Refresh (rule L3, cause `ownerRefresh`) | One read | `API` |
| Batch call, sidebar list page 1 | Refresh | One request each | `API` |
| The Retry request of section 10 | Retry on a failed send | One request for each click | `API` (send failures, 2026-12-02) |
| One `files/download` or `estuary/content` read | A click on an attachment that the replica does not hold (section 4) | One read for each attachment; the bytes are stored | `API` (page-side file reads) |
| `gizmos/{id}` | Project settings opens; a GPT id that the replica does not hold is shown | One read for each opening or GPT id | `API` (project read, 2026-12-02) |
| The read of a section 15 view (Shared links, Images, Files, Tasks) | The view or group opens | One read for each opening; for a paged view, one more page for each arrival at the end of the list | section 15 |
| `conversation/init` | Each send (section 8) | One request | `API` rate limit 2 |

All reads in these tables stay outside the history-detail budget, except a body read.

## Resource use

A scheduled command uses one event subscription and one request on the local socket. Both close on completion or error. It opens no browser tabs, holds no browser lease and sends no prompts. FR-002 bounds history reads. The service keeps its account connection until shutdown. Import and collection each close their own connection on return or failure and end each transaction before the next file or remote operation. Import holds one decoded body at a time and a single local set of source JSON files until verification. Release the staging files after verification. Retain the replica, archive and original library.

## Cutover responsibilities

These depend on facts outside this repository. This feature does not edit
`chatgpt-web-export`, `agent-conversations` or agent-transcripts.

1. The cutover requires verified reconciliation and a working read-only
   `chatgpt-web` selector in agent-conversations. Its hourly archive job consumes
   the replica. Only the app synchronizes with ChatGPT.com.
2. Preserve the original library, manifests, reviews and archived repository.
   The collector owns publication of searchable records and its progress.
3. `research-conversation-analysis.md` and `TODO.md` of the export tool are rules and
   a work list for a curated archive of edited notes. They do not operate
   ChatGPT.com, and this app does not take them. Their owner after the export tool
   retires is not stated.
4. The user unit `chatgpt-web-export-sshfs.service` mounts the rack checkout of the
   export tool on the laptop. Its retirement belongs to the retirement of that tool.
