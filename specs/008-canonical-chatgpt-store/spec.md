# Feature Specification: One local store of ChatGPT.com conversations

**Feature**: 008-canonical-chatgpt-store | **Created**: 2026-12-05
**Status**: Specification. Two decisions of the owner are pending ([Decisions](#decisions-for-the-owner)).

**Input**: The owner's request of 2026-12-05. This app becomes the one place where
the local copies of the owner's ChatGPT.com conversations are kept. Background jobs
and the use of the app keep the copies current. agent-transcripts reads them through
an index into this store, or takes them as a sink, and agent-transcripts decides how it
takes them. The tooling of `chatgpt-web-export` that operates ChatGPT.com moves into
this app; every operation on ChatGPT.com then has one owner.

## Starting point (observed 2026-12-05)

- `chatgpt-web-export` (revision `8f9b48b`) reads ChatGPT.com through a signed-in
  Chromium over CDP and writes a file library (`manifest.json`, and one
  `conversation.json` and `conversation.md` for each chat) at
  `~/agent-transcripts/chatgpt-browser`, a link into the owner's Dropbox. It runs only
  when a person starts it. Its successor checkout `agent-conversations` (revision
  `a902cf0`, the same remote repository) adds a collector of five transcript sources
  with an hourly timer template; its selector `chatgpt-web` runs the same CDP export.
  No timer of the successor is installed.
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

**Independent test**: With the interface of the app closed and the service running,
create a chat on ChatGPT.com and archive another. After the next scheduled run, the
store has the body of the new chat and the archived state of the other. The activity
log of the run shows body reads only for chats with no body or with change evidence.

### US2 — The export library goes into the store once (P1)

The chats of the existing library go into the store one time. After that, no part of
this app reads the library, and no setting of the app names it.

**Independent test**: Run the import against the library. For each
`conversation.json` of the library, the store holds a body of the same chat whose
`update_time` is equal or newer. Start the service: its configuration has no library
setting, and it starts with the store only.

### US3 — agent-transcripts takes the chats from one interface (P1)

agent-transcripts asks this repository for the chats that changed since its last
read, and it gets each chat as the body that ChatGPT returned and as Markdown. The
read makes no request to ChatGPT.com and works with or without a running app.

**Independent test**: Read the changes with no cursor, then again with the returned
cursor. The second read returns no chat. Change one chat on ChatGPT.com and wait for a
synchronization: the next read returns that chat only. The activity log has no
backend request from the reads.

### US4 — One program operates ChatGPT.com (P2)

Each capability of the export tool that operates ChatGPT.com is a part of this app
(research.md). After the cutover, no program of the owner other than this app reads
conversation data from ChatGPT.com.

**Independent test**: On the laptop after the cutover, no enabled timer, service or
recipe outside this repository runs a ChatGPT.com export, and each row of the table
in research.md with the disposition "absorbed" or "replaced" names a part that
exists and works.

## Requirements

- **FR-001 — One store**: The replica of 003 is the one local store of the account's
  ChatGPT.com conversations. This app writes no second copy of them. A chat whose body
  read answered 404 keeps its stored body in the state `confirmedRemoved`
  ([CachedRecord.tla](../003-browser-chat/machines/CachedRecord.tla)). Records leave
  the store only by the owner's Clear (003 FR-011).
- **FR-002 — Scheduled synchronization**: A systemd user timer on the laptop starts
  `just chat-sync` each hour, with `Persistent=true`, so a run that the laptop missed
  while it slept runs at its next wake. The interval is that of the timer that this
  job replaces (`agent-conversations-sync@.timer`, `OnCalendar=hourly`). Each run is
  one complete synchronization run of 003 (the `synchronize` of `sync.ts`): the live
  and archived list pages, the project lists, then body reads of the chats that are
  `absent`, `partial` or `stale`. A run reads at most 100 bodies with 5 seconds
  between body reads, the bounds of the export tool; the chats that it does not read
  stay in their state for the next run. The form of the job is decision D1; the
  recommended form sends the run to the running service.
- **FR-003 — Result of a run**: `just chat-sync` waits for the end of its run. It
  prints one line: the run id, the list entries read, the bodies read, the bodies
  left, and the time the run took. It exits with a nonzero status, and its line names
  the reason, when the run did not start or stopped with an error: no service, the
  session ended (sign-in necessary), or the error of the run. Bodies left at the bound
  are not an error. The activity log (003 FR-016) gives each request of the run the
  trigger `scheduled synchronization`.
- **FR-004 — No browser for background work**: A run uses the session file of 003
  FR-001, which the timer `chat-on-steroids-rack-session.timer` renews. It needs no
  Chromium with a debugging port.
- **FR-005 — Synchronization while the app is used**: As 003 FR-007 states. This
  feature adds nothing to it.
- **FR-006 — One-time import of the library**: `just chat-import-library ROOT` reads
  each `conversation.json` under `ROOT/conversations/*/*/*/` and
  `ROOT/projects/*/conversations/*/*/*/`, so that a body written by a failed export
  run with no manifest entry is also taken. For each body it stores the body when the
  store has no body of that chat, or holds a body with an older `update_time`; it
  never replaces a body of equal or newer `update_time`. It sets the project of a
  chat from the folder name only when the store has no project for that chat. It
  writes one reconciliation record (003 FR-016) and the meta record `imported`: the
  time, the SHA-256 of `manifest.json`, the files read, the bodies taken, the bodies
  kept because the store was newer, and the files that it could not read. It exits
  nonzero when a file could not be read or its conversation id differs from its
  folder name. Owner documents in the library (`README.md`, `reviews/`) are not chats
  and are not read.
- **FR-007 — End of the library in this app**: After the verified import, the
  `libraryRoot` setting, the import at service start (`importLibrary` in
  `service.ts`) and the library argument of `server.ts` are deleted. The fixtures of
  the interface checks (`just spike-library`, `scripts/test-browser-chat-spike.ts`,
  `scripts/test-browser-chat-access.ts`) are small replica files that
  `just spike-library` copies from the store, not library subsets. After the cutover
  the import command is deleted too.
- **FR-008 — Change feed for consumers**: `just chat-export changes [CURSOR]` writes
  JSON Lines to standard output: one record for each chat whose stored record
  changed after `CURSOR` (all chats when it is absent), then one last record with
  the new cursor. A chat record has `v` (the format version, 1), `id`, `title`,
  `create_time`, `update_time`, `project` (`id` and `name`, or null), `archived`,
  `state` (the CachedRecord state), `has_body` and `revision`. A change of the record
  format increases `v`.
- **FR-009 — Body for consumers**: `just chat-export body ID json` writes the stored
  body as ChatGPT returned it. `just chat-export body ID markdown` writes the
  Markdown of the one converter of the app, which the full-conversation Markdown
  export (the owner's request of 2026-12-05, specified separately) owns. This
  feature adds no second converter. For a chat with no stored body, the command
  exits nonzero and says that the store has no body of that chat and its state.
- **FR-010 — Read-only consumers**: The commands of FR-008 and FR-009 open the
  replica read-only. They make no request to ChatGPT.com and work whether the app
  runs or not.
- **FR-011 — Revision of a chat**: The replica has one revision counter. Each change
  of a chat's stored body, title, project, archived state or CachedRecord state gives
  the chat the next revision in the same transaction. The cursor of FR-008 is the
  highest revision that a read returned.
- **FR-012 — Inventory**: Each capability of the export tool has the disposition of
  the table in [research.md](research.md). A capability marked "absorbed" or
  "replaced" works in the named part of this app; a capability marked "dropped"
  has no counterpart, for the reason given.
- **FR-013 — Changes to 003**: At implementation these statements of 003 change to
  agree with FR-006 and FR-007: the import of the library as first replica content
  (plan.md Phase 1; tasks T015), the `libraryRoot` row and setting of
  quickstart.md, the node `library` and its edge in architecture.dot, and the spike
  data in research.md (Decisions, "Spike data").

## Key Entities

| Entity | Change |
|---|---|
| Chat record of the replica | Adds `revision` (FR-011). |
| Meta record `revision` | The last revision given. |
| Meta record `imported` | Replaces the time-only record of 003 with the facts of FR-006. |
| Change record and body output | The consumer interface of FR-008 and FR-009. Its format is the contract with agent-transcripts. |

## Success Criteria

- **SC-001**: US1 passes on the real account, and its run line and activity log
  agree with the store.
- **SC-002**: After the import, each `conversation.json` of the library has a body
  in the store with an equal or newer `update_time`, and the service runs with no
  library setting.
- **SC-003**: Two change reads with the cursor between them return no record the
  second time when nothing changed, and the activity log shows no backend request
  from either read.
- **SC-004**: Each row of the table in research.md holds: the named part exists and
  works, or the reason for the drop is true.

## Decisions for the owner

Both are pending. research.md, Decisions, gives the alternatives and the evidence.

- **D1 — Form of the background job.** Recommended: the timer runs `just chat-sync`,
  which asks the running service for the run through its owner-only socket and fails
  when no service answers.
- **D2 — Interface for agent-transcripts.** Recommended: the commands of FR-008 and
  FR-009.

## Open questions

These depend on facts outside this repository. This feature does not edit
`chatgpt-web-export`, `agent-conversations` or agent-transcripts.

1. agent-transcripts plans ChatGPT collection through the CDP export: its
   `specs/002-transcript-funnel` (contract `contracts/sources.md`, row "ChatGPT web"),
   the selector `chatgpt-web` of `agent-conversations`, and the recipe `chatgpt` of
   its own justfile, which runs the export tool. With this feature that source reads
   the interface of FR-008 and FR-009. Until agent-transcripts changes it, two
   programs can read ChatGPT.com, against US4. The cutover waits for that change.
2. After the cutover no program writes the library. Whether agent-transcripts keeps
   it as a frozen archive, rebuilds it from FR-008 and FR-009, or both, is for
   agent-transcripts to decide. Its `README.md` and `reviews/` are documents of the
   owner, not chats.
3. `research-conversation-analysis.md` and `TODO.md` of the export tool are rules and
   a work list for a curated archive of edited notes. They do not operate
   ChatGPT.com, and this app does not take them. Their owner after the export tool
   retires is not stated.
4. The user unit `chatgpt-web-export-sshfs.service` mounts the rack checkout of the
   export tool on the laptop. Its retirement belongs to the retirement of that tool.
