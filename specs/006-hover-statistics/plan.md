# Implementation Plan: Statistics on hover

**Feature**: 006-hover-statistics | **Date**: 2026-12-05 | **Spec**: [spec.md](spec.md)

## Summary

The service counts the turns, the tokens and the time of the last message of a chat
when it stores the body, and keeps them in the row of the chat. The list routes give
them with each row, and the projects route gives the aggregates of each project. The
sidebar of the fork shows them in the hover card of the reference. A hover reads
nothing.

## Technical Context

- **Service**: TypeScript in the Electron main process, `src/main/browser-chat/`
  (feature 003). The replica is `node:sqlite`, schema version 4
  (`src/main/browser-chat/replica.ts`).
- **Interface**: the Open WebUI fork (`/home/dzack/gitclones/open-webui`, branch
  `cos-spike`), Svelte; bits-ui `LinkPreview`.
- **New dependency**: `gpt-tokenizer` 4.1.2 (MIT), added to `package.json` and
  `package-lock.json` of this repository. Only the service imports it.
- **Tests**: the spike checks of feature 003 (`scripts/test-browser-chat-spike*.ts`,
  which drive the built interface against a replica made from the export library) and
  the replica check (`scripts/test-browser-chat-replica.ts`).
- **Platform**: as feature 003 (Linux, Chromium).

## Constitution Check

| Principle | Result |
|---|---|
| II Evidence | The counts come from the stored body; the card names the time of that read. |
| III Explicit states | The card has one display for each state of `CachedRecord.tla` (spec FR-007). |
| IV Live acceptance | No ChatGPT behaviour is involved: the oracles are independent and local (`tiktoken` for the encoding; the thread data of `GET /api/chat` for the counts). |
| VI Shared resources | No backend request; one count for each stored body. |

## Design

1. **Counts** (`src/main/browser-chat/stats.ts`, new): one function from the raw body to
   `{ turns, tokens, lastMessage }`. It takes the projection `browserChatBodyFrom`
   (`src/main/scheduled/records.ts`), walks from `currentId` to the root by `parentId`,
   counts the user messages and sums `countTokens(text, { disallowedSpecial: new Set() })`
   over the user and assistant messages; it walks the raw mapping from `current_node`
   to the root for the largest `create_time` of a user or assistant message.
2. **Replica** (`replica.ts`): schema version 5 adds the columns `turns`, `tokens` and
   `last_message_time` to `chat`. `storeBody` writes them with the body; the clear of a
   body sets them to null. Opening a file of version 4 adds the columns and counts each
   held body once, in one transaction. `summaries` and `projects` return them;
   `projects` adds the aggregates of spec FR-006 by one SQL query, and whether the chat
   list of the project is complete (the Partial state of ui.md section 13, from the
   sync checkpoint of that list).
3. **Routes** (`service.ts`): `GET /api/list` and `GET /api/project` rows carry
   `turns`, `tokens`, `lastMessage` (null when the body is absent); `GET /api/projects`
   items carry `chats`, `read`, `turns`, `tokens`, `firstChat`, `lastMessage`,
   `complete`. [contracts/http.md](../003-browser-chat/contracts/http.md) of feature 003
   gets these fields.
4. **Interface** (fork): `src/lib/cos.ts` row types get the fields. A chat row
   (`layout/Sidebar/ChatItem.svelte`) and a project row (a folder of the fork,
   `layout/Sidebar/RecursiveFolder.svelte`) are the `LinkPreview.Trigger` of
   a `LinkPreview.Root` as `chat/Placeholder/FolderChatLink.svelte` does; the content
   is two new components copied from `ChatHoverPreview.svelte` and
   `FolderHoverPreview.svelte`, with the rows of spec FR-007 and FR-008 in place of the
   message preview and the folder details.

## Project Structure

```text
specs/006-hover-statistics/   spec.md, research.md, plan.md, tasks.md, checklists/
src/main/browser-chat/        stats.ts (new), replica.ts, service.ts
scripts/                      test-browser-chat-spike-stats.ts (new), test-browser-chat-replica.ts
open-webui (fork)             src/lib/cos.ts, layout/Sidebar/ChatItem.svelte, layout/Sidebar/RecursiveFolder.svelte,
                              layout/Sidebar/CosChatStats.svelte (new), CosProjectStats.svelte (new)
```
