# Research: the capabilities of chatgpt-web-export and where each goes

Sources read on 2026-12-05: `chatgpt-web-export` at revision `8f9b48b` (the rack
checkout that the laptop mounts) and its successor checkout `agent-conversations` at
revision `a902cf0` (same remote repository; it adds `funnel.py`, the `collect` command
and the systemd templates); agent-transcripts at revision `ce81b45` (README, AGENTS,
PLAN, justfile, `scripts/`, `specs/001-transcript-retrieval`,
`specs/002-transcript-funnel`); in this repository `src/main/browser-chat/` and the
export-library readers named below.

agent-transcripts sends no request to ChatGPT.com itself. Its recipe `chatgpt` (a
step of `just sync`) runs the export tool's `sync-chatgpt` in the other checkout, and
`scripts/transcripts.py` (`status`, `doctor`, the corpus manifest) reads the library
files. `scripts/claude_web_export.py` reads claude.ai, not ChatGPT.com, and is outside
this feature.

## Inventory and disposition

Paths are relative to the export tool's repository; `src/` means
`src/chatgpt_web_export/`. "Absorbed": the capability is in this app, ported from the
tool. "Replaced": the named component provides the capability another way.
"Dropped": no counterpart, for the reason given.

| Capability | Path | Disposition | Responsible component or reason |
|---|---|---|---|
| Check of configuration, CDP connection and sign-in (`doctor`) | `src/cli.py` | Replaced | `GET /api/account` (connection, session, plan) and the reason line of `just chat-sync` (spec FR-003). |
| One synchronization run (`sync`) | `src/cli.py` | Replaced | `synchronize` of `src/main/browser-chat/sync.ts` (003 T017), started by `just chat-sync` (FR-002) and the owner's Refresh. |
| Refusal of a run with more than `--max-detail-fetches` (100) queued bodies | `src/cli.py`, `src/sync.py` | Replaced | A run reads at most 100 bodies (`runBodyReads` in `sync.ts`) and leaves the rest for the next run; the sync status names the count left. A refusal would stop a scheduled job for good. |
| CDP endpoint, origin and timeout settings | `config.toml` `[browser]`, `src/config.py` | Dropped | 003 forbids CDP and page execution for conversation operations; the direct transport reads the session file. |
| Page size 100, order `updated` | `config.toml` `[api]` | Absorbed | `pageLimit` and the list path of `sync.ts`. |
| Pause of 5 s between body reads, 0.5 s between list pages | `config.toml`, `src/sync.py` | Absorbed | `pagePauses` of `sync.ts` (body 5,000 ms, page 500 ms). |
| Fixed sleep of 300 s and 5 tries on HTTP 429 or a failed fetch | `config.toml`, `src/cdp.py` | Replaced | A 429 sets the backoff from its `Retry-After` (`history_limited_until` in `sync.ts`); a connection error ends the run, shows in the upstream state and the next run tries again (003 FR-007). |
| Library root setting | `config.toml` `[library]` | Dropped | The store is the replica (`replicaPath` in `transport.ts`). |
| Session interface (`ChatGptSession`) | `src/session.py` | Replaced | The `Backend` type of `transport.ts`. |
| Page-evaluated fetch through CDP `Runtime.evaluate`, target discovery | `src/cdp.py` | Dropped | 003 architectural requirement: no CDP connection in the running service. |
| Access token from `/api/auth/session` in the page | `src/cdp.py` | Replaced | The session file that `scripts/sync-rack-session.ts` writes (003 FR-001). |
| List read `GET /backend-api/conversations` (offset, limit, order, `is_archived`) | `src/cdp.py`, `src/sync.py` (`collect_index`) | Absorbed | `pages` in `sync.ts`. |
| Body read `GET /backend-api/conversation/{id}` | `src/cdp.py` | Absorbed | `bodyRead` in `sync.ts`. |
| Project list `GET /backend-api/gizmos/snorlax/sidebar` and project chats `GET /backend-api/gizmos/{id}/conversations` | `src/cdp.py` | Absorbed | `listRead` in `sync.ts`. |
| Archived chats stored in full | `src/sync.py` | Absorbed | `listRead` reads the archived list; bodies follow by the same rules. |
| Project membership: newest listing wins; a project chat absent from the main list is stored | `src/sync.py` | Absorbed | `listRead` in `sync.ts`. |
| Change test from the index hash (id, title, create time, update time) and the update time check for project-only listings (`needs_detail_fetch`) | `src/library.py`, `src/models.py` | Absorbed | `indexHash`, `listItemFrom`, `applyListItem` in `replica.ts`. |
| Test for a complete local copy (`entry_is_complete`: two files and the detail hash) | `src/library.py` | Replaced | The CachedRecord state of each chat; a transaction stores a body and its state together, so no two files can disagree. |
| Recovery of files from a failed run (`hydrate_manifest_from_library`, `existing_detail_path`, `relocate_unlisted_directories`) | `src/library.py` | Dropped | No orphan files exist in a transactional store. The import (FR-006) reads the same two folder patterns one time. |
| Project move with no body read (`relocate_entry`) | `src/library.py` | Replaced | `setProject` in `replica.ts` changes the project of the record; no body read. |
| File layout, slugs, atomic writes, manifest (`directory_for`, `slugify`, `project_folder_name`, `write_detail`, `write_manifest`, `write_text_atomic`, `move_directory`), and the size and time check of the successor (`file_stat`) | `src/library.py` | Dropped | The store is one database. The file layout of a sink is for its consumer to choose (spec, US3). |
| Typed index and detail records, manifest, run result (`ConversationIndexItem`, `ConversationDetail`, `Manifest`, `SyncResult`) | `src/models.py` | Replaced | zod schemas of `replica.ts` and `sync.ts`, the `chat` table, the `last_sync` meta record and the activity log. |
| Body to Markdown (`render_markdown`) | `src/markdown.py` | Absorbed | The converter of `GET /api/export` of 003 (ui.md section 4, row Export and links), which has the document form of `render_markdown` over the current branch. |
| JSON validation and hashing | `src/json_tools.py` | Replaced | zod and `node:crypto`. |
| Progress bar and log lines of a run | `src/sync.py`, `src/cli.py` | Replaced | `sync` events of `GET /api/events`, the activity log, and the line of `just chat-sync`. |
| Wrapper scripts `doctor` then `sync`, with log files | `scripts/chatgpt-browser/orchestrate.sh`, `download.sh`, `README.md` | Replaced | The timer unit of FR-002; its output goes to the journal. |
| Recipe `sync-chatgpt` | `justfile` | Replaced | `just chat-sync`. |
| Tests with a fake CDP page | `tests/test_cdp.py` | Dropped | They test the dropped transport, and the test plays ChatGPT (`TEST001`). |
| Tests of the sync rules on a fake session | `tests/test_library.py` | Replaced | The rules that the port keeps are accepted on the real account and by audit of the activity log of real runs (constitution IV and Verification). |
| Collector of Codex, Claude Code, AGY and OpenCode transcripts, publication to Dropbox, `absorb`, hourly timer templates | successor: `src/funnel.py`, `src/cli.py` (`collect`, `absorb`), `systemd/` | Not taken | They do not operate ChatGPT.com; they are agent-transcripts' funnel. |
| Selector `chatgpt-web` of `collect` and its check of the Dropbox mount | successor: `src/cli.py` | Replaced | The agent-conversations selector reads the replica file (FR-008 to FR-011). T005 verifies the published result. |
| Rules and work list of the curated research archive | `research-conversation-analysis.md`, `TODO.md` | Not taken | Editorial work on notes; no operation of ChatGPT.com (spec, open question 3). |
| Repository tooling (`.specify/`, `.serena/`, `CONTRIBUTING.md`, `pyproject.toml`, `uv.lock`, package entry points) | root, `src/__init__.py`, `src/__main__.py` | Dropped | Tooling of the Python tool. |

The export library itself is data, not a capability: spec FR-006 takes it into the
store one time.

## Readers of the library in this repository

`importLibrary` of `replica.ts`, called by `service.ts` when the replica is empty;
the `libraryRoot` setting (`src/main/config.ts`, `src/shared/types.ts`); the library
argument of `src/main/browser-chat/server.ts` and the recipe `spike`;
`scripts/spike-library.ts` and the checks that read its subset
(`scripts/test-browser-chat-spike.ts`, `scripts/test-browser-chat-access.ts`,
`scripts/browser-chat-spike-page.ts`). FR-007 removes each. `docs/chatgpt-backend-api.md`
cites the export tool as evidence (`REPO`, `ARCHIVE`); the citations stay, because
they record where a fact came from.

## Decisions

### Import rule (decided)

A body of the library replaces a stored body only when its `update_time` is newer,
and a project from a folder name is used only when the store has none. 003 asks the
import to merge and not destroy (plan.md Phase 1), and the store is already newer
than the library for each chat that both hold. The SQLite replica held a body for
each of the 2,201 manifest entries on 2026-12-05, so the import at the cutover only
takes bodies that the export tool wrote after the first import.

### Interval and bounds (decided)

Hourly with `Persistent=true`, from `agent-conversations-sync@.timer`, the timer that
this job replaces; agent-transcripts chose hourly because its request gives no
interval. 100 bodies for each run and 5 seconds between body reads, from the export
tool. One hourly run reads all list pages, which is the load of the export tool's
run: the replica listed 2,885 chats on 2026-12-05, about 30 pages of 100, and 13
projects with one list each.

### D1 — Form of the background job (decided: B)

| | A: timer in the service | B: systemd timer asks the service (selected) | C: systemd timer runs its own process |
|---|---|---|---|
| What runs | A second interval in `sync.ts` starts `synchronize` each hour. | The timer runs `just chat-sync`; the command sends `POST /api/sync` with the scheduled origin on the owner-only socket, with the key of the private directory, and reads `GET /api/events` until the run ends. | The command opens the replica and runs the sync engine itself. |
| Writers of the replica | One | One | Two processes; they need a lock between them and a rule for a run of each. That is a new protocol, which needs a TLA+ model and the owner's approval. |
| Laptop asleep | Node timers run on `CLOCK_MONOTONIC` (libuv), which does not count suspend (`clock_gettime(2)`), so a run is late by the sleep time. | `Persistent=true` runs the missed run at wake. | As B. |
| App not running | No run | The job fails and says so; `systemctl --user --failed` shows it. | Runs |
| Owner's words | Not a systemd or cron job | A systemd job | A systemd job |

The owner named systemd or cron jobs, which A is not. C needs a new protocol between
two writers, and the global rules require the owner's approval for a new state
machine. B is the form that remains: one writer, and a missed run comes at wake.
B runs only while the app runs. On 2026-12-05 the user unit
`control-plane-chatgpt-connector.service`, which starts the app with the graphical
session, was in the state `failed`; the app ran as desktop instances that the owner
started, and the service answered on its socket. While no app runs, each run fails
and `systemctl --user --failed` shows it. Spec FR-014 makes the app run as a user
unit that restarts after a crash.

### D2 — Interface for agent-transcripts (decided by the owner, 2026-12-05)

agent-transcripts reads the replica file directly, read-only. Spec FR-008 to FR-011
state what this app guarantees to that reader: the place of the file, read-only
access in WAL mode while the service writes, the tables and columns of the contract,
and the test for a changed chat.
