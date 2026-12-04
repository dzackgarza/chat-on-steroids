# Feature Specification: The client keeps the chat features; temporary chats stay temporary

**Feature**: 007-chatgpt-scope-removal | **Created**: 2026-12-05 | **Status**: Draft
**Parent feature**: [003-browser-chat](../003-browser-chat/spec.md) and its
interface specification [ui.md](../003-browser-chat/ui.md)

**Input**: The owner's request of 2026-12-05, in two parts.

1. The client loses the features that only the ChatGPT.com website has: the profile and
   the account, Upgrade plan, Personalization, Help and the system prompt; and the
   features for other or local models, among them most of the advanced parameters of
   Open WebUI.
2. Reviews make sure that a temporary chat is actually temporary.

[research.md](research.md) holds the inventory of the controls of ui.md and of the
fork, with the class and the disposition of each, and the semantics of a temporary
chat. Source keys are those of ui.md (Sources). `OW` is the Open WebUI fork
`dzackgarza/open-webui` ([UPSTREAM.md](../../interface/open-webui/UPSTREAM.md)), branch
`cos-spike`, revision `f4cd6d25c`.

**Platforms**: those of feature 003 (spec 003, Scope): an owner-controlled Linux host,
and Chromium on the owner's desktop.

## User Scenarios & Testing

### US1 - The interface has the chat features of the account only (P1)

The owner uses the client and finds only controls that act on the ChatGPT account or on
this client: the rail ends with the Usage button and a Settings button; the composer bar
has the "+" menu (Upload Files, Screenshot, Tools), the power control, Dictate and Send; the
Settings dialog has the groups of FR-003; the project dialog has the fields of FR-004.

**Why this priority**: Controls that do nothing for a ChatGPT account (model parameters
of other servers, profile pages of the website) make the client harder to use and can
mislead the owner into thinking that a setting reached ChatGPT.

**Independent test**: Run the inventory method of [research.md](research.md) (headless
Chromium, only `GET` requests) on the delivered interface, served by the spike harness
of feature 003 (an ended session, no network). The list of the controls of
the rail, the composer bar, the "+" menu, the Settings dialog and the project dialog
equals the lists of FR-001 to FR-004.

**Acceptance Scenarios**:

1. **Given** the client is open, **When** the owner looks at the foot of the rail,
   **Then** it has the Usage button and the Settings button; a click on Settings opens
   the Settings dialog.
2. **Given** a new chat, **When** the owner looks at the composer bar, **Then** it has
   the "+" menu, the power control, Dictate and Send, in this order.
3. **Given** the "+" menu is open, **Then** its entries are Upload Files, Screenshot and
   Tools.
4. **Given** the Settings dialog is open, **Then** its groups are those of FR-003.
5. **Given** the source of the service and of the fork, **Then** no code makes a read of
   FR-006.

### US2 - Reviews show that a temporary chat leaves no copy (P1)

The owner can rely on a temporary chat of this client as on a temporary chat of
ChatGPT.com: once the owner leaves a temporary chat that they did not save, this client
holds no copy of its content, and the server keeps it out of the history.

**Why this priority**: A temporary chat that the client keeps, logs or sends as a
regular chat breaks the promise of the feature. The code of the fork today sends a
"temporary" message as a regular chat ([research.md](research.md), The temporary chat
in this client today).

**Independent test**: Tasks T006 and T031 and the review tasks T020 to T030, each with its
Done-when condition.

**Acceptance Scenarios**:

1. **Given** the send field of a temporary chat is not observed (T013 of feature 003),
   **Then** the Temporary chat control has the state "not available yet" and no send
   leaves as temporary.
2. **Given** the field is observed and a temporary chat that holds a unique marker text
   is sent and answered, **When** the owner leaves it (FR-009), **Then** a search for
   the marker in each store of FR-009 finds nothing, and the list of the account does
   not hold the chat.
3. **Given** the owner saves a temporary chat, **Then** it is a regular chat in the
   replica and in the sidebar.

### Edge Cases

- **The power control and Reasoning Effort**: the power control sets `thinking_effort`;
  it is the one control for it.
- **A temporary chat that called a tool of this app**: the connector call log of this
  app keeps its records (FR-010).
- **A temporary chat with an upload**: the bytes and the attachment record of the
  replica go with the chat (FR-009).
- **A reload of the interface or a restart of the service while a temporary chat is
  open**: each leaves the chat (FR-009). What the page of ChatGPT does after a reload of
  a temporary chat is not observed; T029 observes it, and a difference gets a correction
  task.
- **A reply in progress when the owner leaves**: the send stops, and the copy goes
  (FR-009).

## Requirements

### Functional Requirements

- **FR-001 — Foot of the rail**: The foot of the icon rail has the Usage button
  (ui.md section 1, Usage) and under it a Settings button. The Settings button has the
  gear icon and the label "Settings" of the Settings entry of `OW`
  `layout/Sidebar/UserMenu.svelte`, with its key hint (`openSettings`). A click opens
  the Settings dialog (ui.md section 9).
- **FR-002 — Composer bar**: From left to right: the "+" menu; the power control
  ("Select ChatGPT model", ui.md section 8); Dictate (ui.md section 15); Send. The "+"
  menu has three entries: Upload Files, Screenshot (`OW`
  `chat/MessageInput/InputMenu.svelte`) and Tools. Upload Files and Screenshot give
  their file to the attachment upload of ui.md section 8. Tools is the Tools control of
  ui.md section 8; until T013 of feature 003 observes its request it has the state "not
  available yet".
- **FR-003 — Settings groups**: The Settings dialog has the groups of ui.md section 9:
  General, Account, Usage, Archived chats, Shared links, Cache, Synchronize and Activity
  log, with the contents of that section; and the groups Keyboard and Data Controls of
  the fork, which this feature does not decide (research.md, Observations). The Account
  group shows the state of the session of this client (spec 003 FR-001) and edits
  nothing.
- **FR-004 — Project dialog**: The dialog of `OW` `layout/Sidebar/Folders/FolderModal.svelte`
  (Edit of the project home) has the name, the icon, the description and the background
  image of the project; this feature does not decide them (research.md, Observations).
- **FR-005 — ui.md and feature 003 tasks**: ui.md states the interface of FR-001 to
  FR-003: section 1 has a row Settings in the place of the row Account, and its rows
  Icon rail and the sidebar order of section 2 name the Settings button in the place of
  the profile avatar and its menu; section 9 opens from the Settings button; sections 9
  and 15 have the groups and rows of the inventory with the disposition "Kept" only;
  the request-load tables of rule L8 have only the reads of kept controls. Section 8
  places Tools in the "+" menu (FR-002). The rows of a temporary chat state FR-007 and
  FR-009: section 8, rows Temporary chat (the rule of leaving) and Draft (the draft of a
  temporary chat goes when the owner leaves it); section 7, row Branch in new chat;
  section 10, row Reconnect after an interface reload, and the rows of the resume and
  recovery polling of a send (they do not apply to an unsaved temporary chat that the
  owner left); section 12, row Notification; section 13, row Switch (the selected chat
  that is restored after a reload is never an unsaved temporary chat). The open tasks
  003 T013, 003 T029 and 003 T032 name only kept controls and their requests, and
  003 T013 also observes Branch in new chat in a temporary chat on the page of ChatGPT
  (FR-007); the evidence of the completed tasks of feature 003 stays as it is.
- **FR-006 — Requests**: The client sends none of these reads, which only the deleted
  controls used: `profiles/me/stats/streak`, `user_segments`,
  `pageConfigs/usage_limits`, `wham/accounts/check` (the profile menu),
  `memories?include_memory_entries=true` and `memories/about_you/summary/stream`
  (Memory).
- **FR-007 — Temporary chat semantics**: A temporary chat of this client has the
  semantics of help article 8914046 ([research.md](research.md), Temporary chat in
  ChatGPT): it stays out of the history of the account; when the owner leaves it unsaved
  it cannot be reopened; Save makes it a regular chat; the choice Personalized or
  Unpersonalized is made before the first message and does not change. A temporary chat
  has no row in the sidebar, the Search dialog, the Organize view or the Activity view,
  and no local place and no local pin (ui.md section 13), until it is saved. In an
  unsaved temporary chat, Branch in new chat (ui.md section 7) has the state "not
  available yet" until T013 of feature 003 observes it on the page of ChatGPT.
- **FR-008 — The control before the send field is known**: Until T013 of feature 003
  observes the send field of a temporary chat, the Temporary chat control has the state
  "not available yet" (ui.md, Sources): greyed out, its tooltip "Not available yet", no
  request.
- **FR-009 — No local copy after leaving**: The owner leaves a temporary chat when they
  open another chat or a new chat (ui.md section 8); when the page of the interface is
  closed or reloaded (its `pagehide` event sends the leave to the service); when a page
  of the interface loads; and when the service starts. A lost local connection that
  returns (ui.md, Local connection lost) does not leave the chat. A send of the chat
  that is in progress when the owner leaves it stops, as the Stop control of ui.md
  section 7 does, and the service does not resume it or poll for it. After the owner
  leaves an unsaved temporary chat, no store of this
  client holds its title, the text of a message, the text of a draft or the bytes of an
  attachment: the replica file and its WAL file, the session recorder store, the export
  library, the storage of the interface origin in the browser, the browser notifications
  of this client, the output of the service process, and the temporary profile of the
  headless Chromium. The draft of a temporary chat (ui.md section 8, Draft) is deleted
  when the owner leaves it. The browser notification at the end of a reply of a
  temporary chat (ui.md section 12) holds no title and no message text.
- **FR-010 — Records that stay**: The activity log keeps the records of a temporary
  chat, because they hold ids and request facts and no message text (spec 003 FR-016);
  they also hold no title. The session recorder keeps its records of the sends of a
  temporary chat (constitution VIII: the connector owns session recording); the evidence
  that this client gives it for such a send holds ids, times and tool evidence, and no
  message text and no title. The connector call log of this app keeps the records of a
  tool call that the temporary chat made, because it is the record of what was done on
  the owner's computer (constitution II and VIII).
- **FR-011 — No read after leaving**: No background read (the list check, the batch call
  of the opened chats, recovery polling, the import of the export library) reads or
  stores a temporary chat that the owner left.

### Key Entities

- **Temporary chat**: a chat with `is_temporary_chat` true in the list and the body
  (`API`). Local state: open or left; saved or not.

## Success Criteria

- **SC-001**: The inventory of the delivered interface equals FR-001 to FR-004, and a
  search of the source of the service and of the fork finds no read of FR-006.
- **SC-002**: The review tasks T020 to T030 each have their Done-when condition met, with
  the command and its output recorded under the task in [tasks.md](tasks.md).
- **SC-003**: A live temporary chat with a unique marker, left unsaved, leaves zero
  occurrences of the marker in the stores of FR-009.

## Coverage of the clarification taxonomy

| Category | Answer |
|---|---|
| Scope | The controls of the two classes of research.md; the temporary-chat reviews. Controls outside both classes are not decided here (research.md, Observations). |
| Roles | One owner. |
| Data model | No new entity; Temporary chat (Key Entities). |
| Lifecycle | Open, left, saved (FR-007, FR-009). |
| UX flow and states | FR-001 to FR-004, FR-008. |
| Accessibility, localization | The kept controls keep their reference labels and keys. |
| Performance, scalability, reliability | No target (runbook, Order of development). |
| Observability | The activity log keeps the records of a temporary chat without text (FR-010). |
| Security, privacy | FR-009 to FR-011. |
| External dependencies | The temporary send field and Save request (T013 of feature 003). |
| Failure handling | A send that cannot carry the temporary field does not leave (FR-008). |
| Conflicts | None. |
| Constraints and tradeoffs | The Account group stays as the state of the session (research.md). |
| Terminology | Leave: FR-009. |

## Decisions (labelled defaults)

- Class B is read as the controls that set or use what the Open WebUI server does with a
  model that it hosts, including the controls that give content to its prompt pipeline
  (research.md, Method).
- The Settings Account group stays: it is the state of the session of this client.
- The choice Personalized or Unpersonalized of a temporary chat stays: it is a choice of
  the send of a temporary chat.
- The activity log, the session recorder (without message text and title) and the
  connector call log keep the records of a temporary chat (FR-010).
- A close, a reload or a load of the page of the interface and a start of the service
  leave a temporary chat; a send in progress stops (FR-009).
- Tools is an entry of the "+" menu (FR-002); ui.md does not record where the page of
  ChatGPT places it.
- Branch in new chat in an unsaved temporary chat is "not available yet" (FR-007).
