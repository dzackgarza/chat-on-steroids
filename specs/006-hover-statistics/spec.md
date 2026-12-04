# Feature Specification: Statistics on hover for chats and projects

**Feature**: 006-hover-statistics | **Created**: 2026-12-05 | **Status**: Draft
**Parent feature**: [003-browser-chat](../003-browser-chat/spec.md) (the local client and its replica)

**Input**: The owner's request of 2026-12-05. When the pointer rests on a chat or a project
in the sidebar of the local client, a card shows statistics. For a chat: the number of
turns (the count of the user messages), the length of the chat in tokens of the
tokenizer that current GPT models use, the creation date and the date of the last
message. The statistics of a project are a proposal of this specification
(FR-006, labelled).

Source keys are those of [ui.md](../003-browser-chat/ui.md) (Sources): `OW` is the
Open WebUI fork at `/home/dzack/gitclones/open-webui`, branch `cos-spike`, revision
`f4cd6d25c`; `NEW` is a behaviour that no reference shows. [research.md](research.md)
holds the evidence for the tokenizer and the hover card.

## User Scenarios & Testing

### US1 - Statistics of a chat on hover (P1)

The owner moves the pointer onto a chat row in the sidebar (Pinned, Recents, or the
chat list of a project). After the open delay of the card, a card shows beside the row
with the title of the chat, its turns, its tokens, its creation date and the date of
its last message. The card closes when the pointer leaves the row and the card. The
hover sends no request to the backend and no request to the local service.

**Why this priority**: It is the request of the owner for chats.

**Independent test**: With a replica that holds the body of a chat, hover its row. The
card shows the four values. Compare them with an independent count over the stored
body of that chat (T006). The request log of the service (`GET /api/log`) and the
network panel of the browser show no request during the hover.

**Acceptance Scenarios**:

1. **Given** a chat whose body the replica holds, **When** the pointer rests on its row,
   **Then** the card shows Turns, Tokens, Created and Last message, and the values
   equal the independent count of T006.
2. **Given** a chat whose body the replica does not hold, **When** the pointer rests on
   its row, **Then** the card shows Created from the list record and the line
   "Turns, tokens and last message: not read yet", and no body read starts.
3. **Given** a chat whose stored body has a gap (the state `partial` of
   [CachedRecord.tla](../003-browser-chat/machines/CachedRecord.tla)), **When** the
   card shows, **Then** Turns and Tokens have the prefix "at least" and the foot says
   "Partly loaded".
4. **Given** a chat that the owner sent a message to, **When** the reply is stored by
   the body read at the end of the operation, **Then** the next card of that row
   shows the new counts.
5. **Given** any hover on any row, **Then** the request log shows zero backend requests
   and the browser shows zero requests to the local service caused by the hover.

---

### US2 - Statistics of a project on hover (P2)

The owner moves the pointer onto a project row (Projects, or Pinned). A card shows the
name of the project, the count of its chats, how many of them the replica has read,
the sum of their turns and tokens, the creation date of its oldest chat and the date
of its newest message.

**Why this priority**: The owner asked for statistics of projects and left their
content to this specification.

**Independent test**: Hover a project row. Compare each value with an independent
aggregation over the replica for the chats of that project (T009).

**Acceptance Scenarios**:

1. **Given** a project with chats that the replica holds, **When** the pointer rests on
   its row, **Then** the card shows Chats, Read, Turns, Tokens, First chat and Last
   message, equal to the independent aggregation.
2. **Given** a project in which some chats are not read, **Then** Read is less than
   Chats, and Turns, Tokens and Last message cover the read chats only, with the
   prefix "at least".
3. **Given** a project with no chat in the replica, **Then** the card shows "No chats".

### Edge Cases

- **Body not held**: Created comes from the list record. Turns, Tokens and Last message
  are not known; the card says "not read yet". The hover does not start a read (rule L5
  of ui.md: no body read on hover).
- **Stale body** (change evidence, body not yet read again): the card shows the counts of
  the held body; its foot gives the time of the read of that body ("Counted from the
  copy read at …"), so the owner sees their age.
- **Inaccessible or removed on the server**: the card shows the counts of the held copy
  with the same foot.
- **Several branches**: the counts cover the current branch of the server, the branch
  that the thread shows (ui.md section 6).
- **Hidden messages**: messages that the thread does not show (ui.md section 4, Hidden
  messages) do not count.
- **Text that holds a special-token string** (for example `<|endoftext|>`): it counts as
  ordinary text (FR-003).
- **A reply in progress**: the counts change only when the replica stores the body that
  holds the reply.
- **Temporary chat**: it has no sidebar row, so it has no card.
- **Narrow window**: the card does not show; the reference card is hidden below the `md`
  width (`OW` `Sidebar/ChatHoverPreview.svelte`, class `hidden md:block`).

## Requirements

### Functional Requirements

- **FR-001 — Where the card shows**: A chat row of the sidebar (Pinned, Recents, the
  chat list of a project) and a project row (Projects, Pinned) have a hover card. The
  card is the `LinkPreview` card of bits-ui as the reference uses it: it opens after
  the open delay of `LinkPreview.Root`, on the right of the row, aligned to its top,
  12 px from it, 20 rem wide; it closes when the pointer leaves the row and the card.
  Source: `OW` `layout/Sidebar/ChatHoverPreview.svelte`,
  `layout/Sidebar/FolderHoverPreview.svelte`, `chat/Placeholder/FolderChatLink.svelte`.
- **FR-002 — Turns of a chat**: The count of the user messages on the current branch of
  the server that the thread shows. The branch is the path from the root to
  `currentId` of the body projection `browserChatBodyFrom`
  (`src/main/scheduled/records.ts`), following `parentId`. A message of that projection
  is a message that the thread shows; hidden messages are not in it.
- **FR-003 — Tokens of a chat**: The sum, over the user and assistant messages of the
  branch of FR-002, of the token count of the `text` of each message, with the encoding
  `o200k_base`. The count is `countTokens(text, { disallowedSpecial: new Set() })` of the
  library `gpt-tokenizer` (MIT), so that the text of a special token counts as ordinary
  text, as `tiktoken` does with `disallowed_special=()`. Tool calls, tool results and
  reasoning summaries do not count (labelled default: the count is the text of the
  conversation that the thread shows as messages). [research.md](research.md) gives the
  evidence for the encoding and the library.
- **FR-004 — Dates of a chat**: Created is the `create_time` of the chat record. Last
  message is the largest `create_time` among the user and assistant messages on the
  path from the root to `current_node` of the stored body. Both show in the local time
  zone of the browser, as date and time to the minute
  (`toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })`).
- **FR-005 — Where the counts are computed**: The service computes Turns, Tokens and
  Last message when it stores a body in the replica (each path that stores a body: a
  body read, the import of the export library, the body read at the end of a send). It
  stores them in the row of the chat, with the body. A chat whose body the replica does
  not hold has no counts. When the replica opens a file that has bodies with no counts,
  it computes the counts of those bodies once. The list routes (`GET /api/list`,
  `GET /api/project`) give the counts with each row; `GET /api/projects` gives the
  aggregates of FR-006 with each project. The card shows the values that the sidebar
  already holds: a hover sends no request to the local service and none to the backend.
  The counts change when the sidebar list reloads after the body changes.
- **FR-006 — Statistics of a project (proposal of this specification)**: Over the chats
  that the sidebar lists in the project (the rows of `GET /api/project` for it):
  Chats, their count; Read, the count of those whose body the replica holds; Turns and
  Tokens, the sums of FR-002 and FR-003 over the read chats; First chat, the smallest
  Created; Last message, the largest Last message over the read chats. The values are
  consistent with the statistics of a chat: each is a count or a sum of them, or an
  extreme of their dates.
- **FR-007 — Card of a chat**: Arrangement from top to bottom: a header line with the
  title (truncated to one line, as the reference); four rows, each a label at the left
  and the value at the right: Turns, Tokens, Created, Last message; a foot line in the
  secondary text colour. Numbers have the grouping of the browser locale
  (`toLocaleString()`). The Tokens value has the title "o200k_base tokens of the
  message text". States:

  | State of the chat | Rows | Foot |
  |---|---|---|
  | Body held, `verified` | the four values | "Counted from the copy read at {time}" |
  | Body held, `stale`, `inaccessible` or `confirmedRemoved` | the four values | the same line |
  | Body held, `partial` | "at least {n}" for Turns and Tokens; Created; Last message | "Partly loaded. Counted from the copy read at {time}" |
  | Body not held (`absent`) | Created; then one line "Turns, tokens and last message: not read yet" | none |

- **FR-008 — Card of a project**: Arrangement: a header line with the project icon and
  name (as `OW` `FolderHoverPreview.svelte`); rows Chats, Read (only when it is less
  than Chats), Turns, Tokens, First chat, Last message; then a foot line "Counts cover
  the chats that this copy holds." When Read is less than Chats, Turns, Tokens and Last
  message have the prefix "at least". When the chat list of the project is not
  complete (state Partial of ui.md section 13), Chats has the prefix "at least". A
  project with no chat shows the single row "No chats".
- **FR-009 — No load**: The feature adds no backend request and no body read. It changes
  no rule L1 to L8 of ui.md.

### Key Entities

- **Chat statistics**: Turns (integer), Tokens (integer), Last message (time); stored in
  the row of the chat in the replica with the body they come from; absent when the body
  is absent. Created is the existing `create_time` of the row.
- **Project statistics**: computed at each read of `GET /api/projects` from the chat
  statistics of the chats of the project; not stored.

## Success Criteria

- **SC-001**: For three chats of the replica (one with branches, one with a gap, one
  with tool calls), the card values equal the independent count of T006.
- **SC-002**: During hovers of chat and project rows, the request log of the service and
  the network panel of the browser show zero requests caused by the hover.
- **SC-003**: For one project, the card values equal the independent aggregation of
  T009.
- **SC-004**: On a fixed sample text, the token count of the service equals the count of
  OpenAI's `tiktoken` with `o200k_base` (T003).

## Coverage of the clarification taxonomy

| Category | Answer |
|---|---|
| Scope and goals | US1, US2; the card is on sidebar rows only (FR-001). Search results, the Activity view and the thread header have no card. |
| Roles | One owner (003 spec, FR-011). |
| Data model | Key Entities; storage in the row of the chat (FR-005). |
| Lifecycle | The counts follow the body: they change when the replica stores a new body. |
| Volume | Every chat of the replica gets counts; the replica opens and counts the bodies once (FR-005). No number is set (runbook, Order of development). |
| UX flow and states | FR-007, FR-008, Edge Cases. |
| Accessibility, localization | The card copies the reference card; dates and numbers use the browser locale (FR-004, FR-007). |
| Performance, scalability, reliability | No target (runbook, Order of development). |
| Observability | No new log record: the feature makes no request and no state transition. |
| Security, privacy | The card shows only data that the sidebar already holds; no message text leaves the replica. |
| External dependencies | `gpt-tokenizer` (MIT), encoding `o200k_base` (research.md). |
| Failure handling | A body that the projection cannot parse has no counts and shows as not read; the replica records the error as it does for the body itself. |
| Conflicts | None: the counts are derived from the stored body. |
| Constraints and tradeoffs | Counts at body store time in place of counts at hover time: a hover makes no request (FR-005). |
| Terminology | Turn = user message (the owner's definition). Token = a token of `o200k_base`. |

## Decisions (labelled defaults)

- The encoding is `o200k_base` for every model of the account, the GPT-6 family included
  ([research.md](research.md), Tokenizer).
- Tokens count the message text of the current branch only (FR-003).
- The project statistics of FR-006 are a proposal of this specification.
- The card shows on sidebar rows only (FR-001).
