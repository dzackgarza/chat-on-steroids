# Feature Specification: Statistics on hover for chats and projects

**Feature**: 006-hover-statistics | **Created**: 2026-12-05 | **Status**: Draft
**Parent feature**: [003-browser-chat](../003-browser-chat/spec.md) (the local client and its replica)

**Input**: An owner request of 2026-12-05 for statistics in a hover card of chat and
project rows. The statistics of a project are a proposal of this specification
(FR-006, labelled).

Source keys are those of [ui.md](../003-browser-chat/ui.md) (Sources): `OW` is the
Open WebUI fork `dzackgarza/open-webui` ([UPSTREAM.md](../../interface/open-webui/UPSTREAM.md)),
branch `cos-spike`, revision `f4cd6d25c`; `NEW` is a behaviour that no reference shows.
[research.md](research.md) holds the evidence for the tokenizer and the hover card.
A project is a local project of ui.md section 13 (the local tree of projects and
sub-projects).

**Platforms**: those of feature 003 (spec 003, Scope): an owner-controlled Linux host,
and Chromium on the owner's desktop.

## User Scenarios & Testing

### US1 - Statistics of a chat on hover (P1)

The owner moves the pointer onto a row that shows a chat (FR-001). After the open delay,
a card shows beside the row with the title of the chat, its turns, its tokens, its
creation date and the date of its last message. The card closes when the pointer leaves
the row and the card.

**Why this priority**: It is the request of the owner for chats.

**Independent test**: Hover the rows of chats of the replica. Compare each card with the
oracle of SC-001. The browser makes no request during the hovers.

**Acceptance Scenarios**:

1. **Given** a chat whose body the replica holds, **When** the pointer rests on its row,
   **Then** the card shows Turns, Tokens, Created and Last message, equal to the oracle
   of SC-001.
2. **Given** a chat whose body the replica does not hold, **When** the pointer rests on
   its row, **Then** the card shows Created and the line "Turns, tokens and last
   message: not read yet", and no read starts.
3. **Given** a chat whose stored body has a gap (the state `partial` of
   [CachedRecord.tla](../003-browser-chat/machines/CachedRecord.tla)), **When** the
   card shows, **Then** Turns and Tokens have the prefix "at least" and the foot starts
   with "Partly loaded".
4. **Given** the replica stores a new body of a chat (a body read, or the body read at
   the end of a send), or clears it, **When** the list of the interface reloads, **Then**
   the next card of that row shows the counts of the new state.
5. **Given** any hover on any row, **Then** the browser makes no request between the
   start of the hover and the close of the card (FR-009).

---

### US2 - Statistics of a project on hover (P2)

The owner moves the pointer onto a row that shows a project (FR-001). A card shows the
name of the project, the count of its chats, how many of them the replica has read, the
sum of their turns and tokens, the creation date of its oldest chat and the date of its
newest message. The chats of its sub-projects count with it.

**Why this priority**: The owner asked for statistics of projects and left their
content to this specification.

**Independent test**: Hover project rows. Compare each card with the oracle of SC-003.

**Acceptance Scenarios**:

1. **Given** a project with read chats and a sub-project with read chats, **When** the
   pointer rests on its row, **Then** the card shows Chats, Turns, Tokens, First chat and
   Last message over the chats of both, equal to the oracle of SC-003.
2. **Given** a project in which some chats are not read, **Then** the card shows Read,
   less than Chats, and Turns, Tokens and Last message have the prefix "at least".
3. **Given** a project with no chat in it or in its sub-projects, **Then** the card shows
   "No chats".

### Edge Cases

- **Body not held**: Created comes from the summary of the chat. Turns, Tokens and Last
  message are not known; the card says "not read yet". The hover does not start a read
  (ui.md rule L5: no body read on hover).
- **Body held, any state other than `partial`** (`verified`, `stale`, `inaccessible`,
  `confirmedRemoved`): the card shows the counts of the held body, and its foot gives the
  time of the read of that body, so the owner sees their age.
- **Several branches**: the counts cover the current branch of the server, the branch
  that the thread shows (ui.md section 6).
- **Hidden messages**: messages that the thread does not show (ui.md section 4, Hidden
  messages) do not count, for Turns, Tokens and Last message.
- **Text that holds a special-token string** (for example `<|endoftext|>`): it counts as
  ordinary text (FR-003).
- **A reply in progress**: the counts change only when the replica stores the body that
  holds the reply.
- **Temporary chat**: it has no row in the lists of FR-001, so it has no card.
- **Narrow window**: the card does not show below the `md` width, as the reference
  (`OW` `Sidebar/ChatHoverPreview.svelte`, class `hidden md:block`).

## Requirements

### Functional Requirements

- **FR-001 — Where the card shows**: Every row that shows one chat or one project has a
  hover card: in the sidebar, the chat rows of Pinned, Recents and the chat lists of the
  projects, and the project rows of Projects and Pinned (ui.md section 2 and 13); in the
  Organize view, the entries of the project tree and the rows of the chat table (ui.md
  section 13, Organize view); the rows of the Activity view (section 12); the result
  rows of the Search dialog that show a chat or a project (section 3). The card is the
  `LinkPreview` card of bits-ui as `OW` `chat/Placeholder/FolderChatLink.svelte` uses
  it: `openDelay` 300 ms, `closeDelay` 0; on the right of the row, aligned to its top,
  `sideOffset` 12; 20 rem wide (`OW` `layout/Sidebar/ChatHoverPreview.svelte`,
  `layout/Sidebar/FolderHoverPreview.svelte`). It closes when the pointer leaves the
  row and the card.
- **FR-002 — Turns of a chat**: The count of the user messages on the current branch of
  the server that the thread shows. The branch is the path from the root to
  `currentId` of the body projection `browserChatBodyFrom`
  (`src/main/scheduled/records.ts`), following `parentId`. A message of that projection
  is a message that the thread shows; hidden messages are not in it.
- **FR-003 — Tokens of a chat**: The total over all the text of the current branch that
  the thread shows: the messages, the reasoning block and the tool rows (ui.md sections
  4 and 5). The branch is the path from the root to `current_node` of the stored raw
  body. A message with `is_visually_hidden_from_conversation`, `is_visually_hidden` or
  `is_user_system_message` in its metadata is not shown and does not count. The text of
  a message is, by its `content_type` (`docs/chatgpt-backend-api.md`, message content):
  each string of `parts` (`text`, `multimodal_text`); `text` (`code`,
  `execution_output`, `system_error`); the `content` of each entry of `thoughts`
  (`thoughts`); `content` (`reasoning_recap`). The other content kinds hold no text that
  the thread shows, and do not count. The token count of each text is
  `countTokens(text, { disallowedSpecial: new Set() })` of the library `gpt-tokenizer`
  (MIT) with the encoding `o200k_base`, so that the text of a special token counts as
  ordinary text, as `tiktoken` does with `disallowed_special=()`.
  [research.md](research.md) gives the evidence for the encoding and the library.
- **FR-004 — Dates of a chat**: Created is the `create_time` of the chat. Last message is
  the largest `create_time` that the stored body gives to a message of the branch of
  FR-002 (the message of the raw body with the id of that message). Each time of a card
  (Created, Last message, First chat, the time of the foot) shows in the local time zone
  of the browser as `toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })`.
- **FR-005 — Where the counts are computed**: The service computes Turns, Tokens and Last
  message in `storeBody` of the replica, which every path that stores a body uses (a
  body read, the import of the export library, the body read at the end of a send). It
  stores them in the row of the chat with the body, and the clear of a body clears them.
  A chat whose body the replica does not hold has no counts. A held body has passed
  `browserChatBodyFrom` when it was stored (`storeBody` stores no body that the
  projection refuses), so each held body has counts. When the replica opens a file of
  the earlier schema version, it computes the counts of each held body once; if one
  count fails, the open stops with a message that names the chat and the error
  (constitution III). The routes that give chat summaries (`GET /api/list`,
  `GET /api/project`, `GET /api/search`, and the rows of the Activity view) give
  `createdAt`, `turns`, `tokens` and `lastMessage` with each chat; `GET /api/projects`
  gives the aggregates of FR-006 with each project. The card shows the values that the
  view already holds, and the values change when the view reloads its list.
- **FR-006 — Statistics of a project (proposal of this specification)**: Over the chats
  whose local place is the project or one of its sub-projects, at any depth: Chats,
  their count; Read, the count of those whose body the replica holds; Turns and Tokens,
  the sums of FR-002 and FR-003 over the read chats; First chat, the smallest Created;
  Last message, the largest Last message over the read chats. The values are consistent
  with the statistics of a chat: each is a count, a sum of counts, or an extreme of
  their dates.
- **FR-007 — Card of a chat**: Arrangement from top to bottom: a header line with the
  title (truncated to one line, as `ChatHoverPreview.svelte`); four rows, each a label at
  the left and the value at the right: Turns, Tokens, Created, Last message; a foot line
  in the secondary text colour. Numbers have the grouping of the browser locale
  (`toLocaleString()`). The Tokens value has the title "o200k_base tokens of the text
  of this branch". The display depends on whether the body is held and on its state:

  | Body | Rows | Foot |
  |---|---|---|
  | Held, state `partial` | "at least {n}" for Turns and Tokens; Created; Last message | "Partly loaded. Counted from the copy read at {time}" |
  | Held, any other state | the four values | "Counted from the copy read at {time}" |
  | Not held, any state | Created; then one line "Turns, tokens and last message: not read yet" | none |

- **FR-008 — Card of a project**: Arrangement: a header line with the folder icon of the
  project row (ui.md section 13) and the name, which wraps (`break-words`, as
  `FolderHoverPreview.svelte`); rows Chats, Read (only when it is less than Chats),
  Turns, Tokens, First chat, Last message; a foot line "Counts cover the chats that this
  copy holds, sub-projects included." Turns, Tokens and Last message have the prefix
  "at least" when Read is less than Chats or when a read chat is `partial`. A project
  with no chat in it or in its sub-projects shows the single row "No chats".
- **FR-009 — No load**: A hover makes no request to the local service and none to the
  backend. The feature adds no backend request and no body read, and changes no rule L1
  to L8 of ui.md.

### Key Entities

- **Chat statistics**: Turns (integer), Tokens (integer), Last message (time); stored in
  the row of the chat in the replica with the body they come from; absent when the body
  is absent. Created is the existing `create_time` of the row.
- **Project statistics**: computed at each read of `GET /api/projects` from the chat
  statistics of the chats of the project and its sub-projects; not stored.

## Success Criteria

- **SC-001**: For four chats of the replica (one with branches, one `partial`, one with
  tool calls, one not held), each card equals the oracle. Turns: the user messages of
  the chat opened in the thread view of the interface. Tokens: a script separate from
  the service reads the raw body from the replica, collects the text of FR-003, and
  counts it with OpenAI's `tiktoken` (`o200k_base`, `disallowed_special=()`). Last
  message: the largest `create_time` in the raw body of the messages of the thread. For
  the chat that is not held, the oracle is the `create_time` of its summary in the
  replica; the check does not open it.
- **SC-002**: During hovers of chat and project rows in each view of FR-001, the browser
  makes no request.
- **SC-003**: For one project with a sub-project, the card equals the sum and the
  extremes of the SC-001 oracle over the chats of the project and its sub-project.
- **SC-004**: On a fixed text with Markdown, TeX, code, non-Latin script and the string
  `<|endoftext|>`, the token count of the service equals the count of `tiktoken` with
  `o200k_base` and `disallowed_special=()`.

## Coverage of the clarification taxonomy

| Category | Answer |
|---|---|
| Scope and goals | US1, US2; every row that shows one chat or one project (FR-001). |
| Roles | One owner (spec 003, FR-011). |
| Data model | Key Entities; storage in the row of the chat (FR-005). |
| Lifecycle | The counts follow the body: they change when the replica stores or clears a body. |
| Volume | Every chat of the replica gets counts; the replica counts the held bodies once when it opens a file of the earlier version (FR-005). No number is set (runbook, Order of development). |
| UX flow and states | FR-007, FR-008, Edge Cases. |
| Accessibility, localization | The card copies the reference card; dates and numbers use the browser locale (FR-004, FR-007). |
| Performance, scalability, reliability | No target (runbook, Order of development). |
| Observability | No new log record: the feature makes no request and no state transition. |
| Security, privacy | The card shows only data that the view already holds; no message text leaves the replica. |
| External dependencies | `gpt-tokenizer` (MIT), encoding `o200k_base` (research.md). |
| Failure handling | A held body always has counts (FR-005); a count that fails when an earlier file opens stops the open with a message that names the chat. |
| Conflicts | None: the counts are derived from the stored body. |
| Constraints and tradeoffs | Counts at body store time in place of counts at hover time: a hover makes no request (FR-005). |
| Terminology | Turn = user message (the owner's definition). Token = a token of `o200k_base`. Project = local project (ui.md section 13). |

## Decisions (labelled defaults)

- The encoding is `o200k_base` for every model of the account, the GPT-6 family included
  ([research.md](research.md), Tokenizer).
- Tokens count all the text of the current branch that the thread shows: messages,
  reasoning and tool rows (FR-003).
- The project statistics of FR-006 are a proposal of this specification; the chats of
  the sub-projects count with the project.
