# Implementation Plan: Statistics on hover

**Feature**: 006-hover-statistics | **Date**: 2026-12-05 | **Spec**: [spec.md](spec.md)

## Outcomes and acceptance

The [task list](tasks.md) gives the work and inspection for each result. The [original checklist](https://github.com/dzackgarza/chat-on-steroids/blob/83734a36024f9a058dae47e9615a960948220f16/specs/006-hover-statistics/tasks.md) retains the dated checks and original order. Keep the applicable live evidence with the task it proves.

T003 fixes the counting expectations before T002 implements them. After T002, rerun both T003 cases unchanged and compare the results with tiktoken. Run the replica cases in T004 with the stored pins and projects of [003 T037 and T039](../003-browser-chat/tasks.md). The migrated client consumes these results through [003 T063 and T046](../003-browser-chat/tasks.md), after pins, local projects, Activity and Organize in T037, T039, T031 and T042. Keep the same fixtures, screenshots, token oracle and branch and project counts. For T006 and T008 check the actual Activity rows after T031, including the narrow window, the first open and the last close.

## Summary

The TypeScript service counts the turns, the tokens and the time of the last message of
each held body, and keeps them in a table of the replica with the revision of the body.
The routes that give
chat summaries give them with each chat, and the projects route gives the aggregates
of each local project with its sub-projects. Each view of the fork that shows a chat or
a project row shows them in the hover card of the reference. A hover reads nothing.

## Technical Context

- **Service**: TypeScript in the Electron main process, `src/main/browser-chat/`
  (feature 003). The replica is `node:sqlite` (`src/main/browser-chat/replica.ts`).
- **Interface**: the Open WebUI fork `dzackgarza/open-webui`
  ([UPSTREAM.md](../../interface/open-webui/UPSTREAM.md)), branch `cos-spike`, Svelte;
  bits-ui `LinkPreview`.
- **New dependency**: `gpt-tokenizer` 4.1.2 (MIT), added to `package.json` and
  `bun.lock` of this repository. Only the service imports it.
- **Tests**: the spike checks of feature 003 (`scripts/test-browser-chat-spike*.ts`,
  which drive the built interface against a replica made from the export library, with
  an ended session and no network) and the replica check
  (`scripts/test-browser-chat-replica.ts`), and a check of the counts
  (`scripts/test-browser-chat-stats.ts`). `just test-script FILE CASE` runs one case; the
  failing run of each new case of the two service checks is recorded before the code that
  makes it pass. The token oracle is `tiktoken` through `uvx --from tiktoken python`.
- **Schema version**: `PRAGMA user_version` stays 6. `service/src/chat/replica.rs`,
  `scripts/chat-list.py` and the reader contract of
  [008 FR-010](../008-canonical-chatgpt-store/spec.md) require 6. That contract leaves a
  table that it does not list private to the service, so `chat_stats` changes no reader.
- **Rust service**: 003 T046 moves the interface to `service/src/chat` and takes the
  counts, the table and the route fields of the units that landed before it, with the
  same fixtures and assertions. When T046 has landed, `src/main/browser-chat` serves no interface: an
  open unit of this feature returns to planning, which gives it the paths of the Rust
  service, before it starts.
- **Order**: the counts need no open task of feature 003. The project aggregates need the
  local project tree (003 T039). The cards need the Organize view (003 T042, which
  follows the local pins of T037 and the tree of T039). The rows of the Activity view are
  in the fork branch `cos-spike`: the view (`8c069d4a3`), its marks (`4bb93bf82`) and its
  view state (`5aa727e90`). The open remainder of 003 T031 changes nothing that a card
  uses.

## Constitution Check

| Principle | Result |
|---|---|
| II Evidence | The counts come from the stored body; the card names the time of that read. |
| III Explicit states | The card has one display for each pair of (body held, state) of `CachedRecord.tla` (spec FR-007). A value that is not known has its own display (spec FR-007, FR-008). A count that fails stops the store, the open or the answer with its cause (spec FR-005). |
| IV Live acceptance | No ChatGPT behaviour is involved: the oracles are independent and local (`tiktoken` for the encoding; the thread view and the raw body for the counts). |
| VI Shared resources | No backend request and no body read. Memory: the rank table of `o200k_base` of `gpt-tokenizer`, loaded in the service process at the first count and held until the process ends; T001 measures its resident size and records it. Disk: one row of `chat_stats` (the chat, the revision, two integers, one real) for each held body, removed when the body is absent. CPU: one count for each revision of a held body, and one query for bodies with no valid counts before each answer that carries statistics. |

## Design

1. **Counts** (`src/main/browser-chat/stats.ts`, new): one function from the raw body to
   `{ turns, tokens, lastMessage }`. It takes the projection `browserChatBodyFrom`
   (`src/main/scheduled/records.ts`), walks from `currentId` to the root by `parentId`,
   counts the user messages, and takes the largest `create_time` of the messages of the
   raw mapping with the ids of those messages. It sums
   `countTokens(text, { disallowedSpecial: new Set() })` over the text of spec FR-003:
   the `text` and the `steps` of the messages of that path. `lastMessage` is null when no
   message of the path has a `create_time`.
2. **Replica** (`replica.ts`): when the service opens the replica it runs

   ```sql
   create table if not exists chat_stats (
     chat text primary key, read_at text not null,
     turns integer not null, tokens integer not null, last_message_time real)
   ```

   A row is valid when the chat holds a body and `chat_stats.read_at` equals
   `chat.read_at`. `read_at` is the revision because `storeBody` and the `store` of
   `service/src/chat/replica.rs` set it with each body, and each clear sets it to null
   with the body. `index_hash` is not the revision: a list read also changes it.
   `storeBody` writes the row of a chat that is not temporary in the transaction of the body. The clear of a body and the
   removal of a chat delete the row. One function brings the table up to date: it counts
   each held body of a chat that is not temporary and has no valid row, and deletes each
   row whose chat holds no body. The service calls it when the replica opens and before
   each answer that carries statistics, so it covers the bodies that the Rust service
   stores or clears with its own SQL. The Rust service does not read or write the table
   until 003 T046.
   An error of a count is thrown again with the id of the chat and the error. The
   summaries carry `create_time` and the three values. The local tree query of
   `GET /api/projects` adds, for each local project, the aggregates of spec FR-006 over
   the chats whose local place is that project or a project below it (one recursive SQL
   query over the local tree of 003 T039); it leaves out `confirmedRemoved` and temporary
   chats and includes archived chats.
3. **Routes** (`service.ts`): the chat summaries of `GET /api/list`, `GET /api/project`,
   `GET /api/search` and `GET /api/status` (the source of the Activity rows) carry
   `createdAt`, `turns`, `tokens`, `lastMessage` (the last three null when the body is
   absent; `lastMessage` also null when the body gives no time); each `GET /api/projects`
   item carries `stats`: `chats` (the Chats of spec FR-006, sub-projects included),
   `read`, `partial` (the count of read chats in the state `partial`), `turns`,
   `tokens`, `firstChat`, `lastMessage`. The existing count of chats of the item keeps
   its meaning. A project result row of the Search dialog shows the `stats` of that
   project in the `GET /api/projects` tree that the page holds; `GET /api/search` does
   not carry them. [contracts/http.md](../003-browser-chat/contracts/http.md) of
   feature 003 gets the chat fields and `stats`; its
   [data-model.md](../003-browser-chat/data-model.md) (Conversation summary) gets the
   chat fields only.
4. **Interface** (fork): `src/lib/cos.ts` row types get the fields. Two components copied
   from `layout/Sidebar/ChatHoverPreview.svelte` and `FolderHoverPreview.svelte`
   (`CosChatStats.svelte`, `CosProjectStats.svelte`) render the rows of spec FR-007 and
   FR-008 in place of the message preview and the folder details. Each row of spec
   FR-001 is the `LinkPreview.Trigger` of a `LinkPreview.Root` as
   `chat/Placeholder/FolderChatLink.svelte` does: `layout/Sidebar/ChatItem.svelte`,
   `layout/Sidebar/RecursiveFolder.svelte`, the rows of the Organize view, of the
   Activity view (`layout/CosActivity.svelte`) and of the Search dialog
   (`layout/SearchModal.svelte`), the rows of Recent chats on the new-chat screen
   (`chat/RecentChats.svelte`) and the title links of Archived chats in Settings
   (`chat/Settings/ArchivedChats.svelte`). On the page of a project,
   `FolderChatLink.svelte` shows `CosChatStats.svelte` in place of
   `ChatHoverPreview.svelte`, whose message preview reads the body of the chat;
   `chat/Placeholder/ChatList.svelte` (layout List) and
   `chat/Placeholder/FolderBoard.svelte` (layout Board) pass it the values of the chat
   summary, and the placement of spec FR-001 replaces its `side` property.
   `ChatHoverPreview.svelte` and `ChatPreview.svelte` go when no component imports them.
   `CosActivity.svelte` reads `GET /api/status` for its
   rows each time it opens. Every root honors the existing `settings.chatHoverPreview`
   preference (no second setting). The new module `src/lib/cosHoverCard.ts` owns the
   state of the active card: it holds the close function of the open card and calls it
   before another card opens. Each row component above uses it, and `FolderChatLink.svelte`
   uses it in place of its private variable. The primitive opens the card on keyboard focus
   of a row that takes focus; the table rows of the Organize view and the results of the
   Search dialog keep their present focus behavior. While a card is
   open, `cosHoverCard.ts` holds one capture listener for `keydown` on `window`: it closes
   the card and stops the event, so no other key handler of the page sees the first Escape.
   `layout/Sidebar/CosStatsCard.svelte` holds the primitive, the placement and the layout of
   the rows for both cards. Keep the cards available at 500 px and
   other supported desktop widths with the existing viewport cap; pass `side="bottom"`
   when the right side does not fit, because the primitive does not choose the bottom
   itself; do not copy the old message preview's `hidden md:block` exclusion.

## Project Structure

```text
specs/006-hover-statistics/   spec.md, research.md, plan.md, tasks.md, checklists/
src/main/browser-chat/        stats.ts (new), replica.ts, service.ts, export.ts
src/main/scheduled/           records.ts
scripts/                      test-browser-chat-stats.ts (new), test-browser-chat-spike-stats.ts (new),
                              test-browser-chat-replica.ts
fork src/lib/                 cos.ts, cosHoverCard.ts (new);
                              components/layout/Sidebar/ChatItem.svelte, RecursiveFolder.svelte,
                              CosStatsCard.svelte (new), CosChatStats.svelte (new),
                              CosProjectStats.svelte (new);
                              components/layout/CosActivity.svelte, SearchModal.svelte, Sidebar.svelte;
                              components/chat/RecentChats.svelte;
                              components/chat/Placeholder/FolderChatLink.svelte, ChatList.svelte,
                              FolderBoard.svelte;
                              components/chat/Settings/ArchivedChats.svelte; the Organize view
                              (routes/(app)/organize/+page.svelte)
```
