# Implementation Plan: Statistics on hover

**Feature**: 006-hover-statistics | **Date**: 2026-12-05 | **Spec**: [spec.md](spec.md)

## Summary

The service counts the turns, the tokens and the time of the last message of a chat
when it stores the body, and keeps them in the row of the chat. The routes that give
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
  `package-lock.json` of this repository. Only the service imports it.
- **Tests**: the spike checks of feature 003 (`scripts/test-browser-chat-spike*.ts`,
  which drive the built interface against a replica made from the export library, with
  an ended session and no network) and the replica check
  (`scripts/test-browser-chat-replica.ts`). The token oracle is `tiktoken` through
  `uvx --from tiktoken python`.
- **Order**: the replica changes of feature 003 that this feature builds on come first:
  the local pins (003 T037) and the local project tree (003 T039). The schema version of
  this feature is the next version after the last of those.

## Constitution Check

| Principle | Result |
|---|---|
| II Evidence | The counts come from the stored body; the card names the time of that read. |
| III Explicit states | The card has one display for each pair of (body held, state) of `CachedRecord.tla` (spec FR-007). A count that fails stops the open of the replica with its cause (spec FR-005). |
| IV Live acceptance | No ChatGPT behaviour is involved: the oracles are independent and local (`tiktoken` for the encoding; the thread view and the raw body for the counts). |
| VI Shared resources | No backend request and no body read. Memory: the rank table of `o200k_base` of `gpt-tokenizer`, loaded in the service process at the first count and held until the process ends; T001 measures its resident size and records it. Disk: two integers and one real in each row of `chat`, removed with the body or the row. CPU: one count for each stored body, and one count of each held body when the replica opens a file of the earlier version. |

## Design

1. **Counts** (`src/main/browser-chat/stats.ts`, new): one function from the raw body to
   `{ turns, tokens, lastMessage }`. It takes the projection `browserChatBodyFrom`
   (`src/main/scheduled/records.ts`), walks from `currentId` to the root by `parentId`,
   counts the user messages, and takes the largest `create_time` of the messages of the
   raw mapping with the ids of those messages. It walks the raw mapping from
   `current_node` to the root and sums `countTokens(text, { disallowedSpecial: new Set() })`
   over the text of spec FR-003.
2. **Replica** (`replica.ts`): the next schema version adds the columns `turns`, `tokens`
   and `last_message_time` to `chat`. `storeBody` writes them with the body; the clear of
   a body sets them to null. Opening a file of the earlier version adds the columns and
   counts each held body in one transaction. The summaries carry `create_time` and the
   three columns. The local tree query of `GET /api/projects` adds, for each local
   project, the aggregates of spec FR-006 over the chats whose local place is that
   project or a project below it (one recursive SQL query over the local tree of
   003 T039).
3. **Routes** (`service.ts`): the chat summaries of `GET /api/list`, `GET /api/project`,
   `GET /api/search` and of the Activity view carry `createdAt`, `turns`, `tokens`,
   `lastMessage` (the last three null when the body is absent); each `GET /api/projects`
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
   (`layout/SearchModal.svelte`).

## Project Structure

```text
specs/006-hover-statistics/   spec.md, research.md, plan.md, tasks.md, checklists/
src/main/browser-chat/        stats.ts (new), replica.ts, service.ts
scripts/                      test-browser-chat-spike-stats.ts (new), test-browser-chat-replica.ts
fork src/lib/                 cos.ts; components/layout/Sidebar/ChatItem.svelte, RecursiveFolder.svelte,
                              CosChatStats.svelte (new), CosProjectStats.svelte (new);
                              components/layout/CosActivity.svelte, SearchModal.svelte; the Organize view
```
