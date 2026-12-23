# Feature Specification: The client keeps the chat features; temporary chats stay temporary

**Feature**: 007-chatgpt-scope-removal | **Created**: 2026-12-05 | **Status**: Draft
**Parent feature**: [003-browser-chat](../003-browser-chat/spec.md) and its
interface specification [ui.md](../003-browser-chat/ui.md)

**Input**: An owner request of 2026-12-05 to delete the controls of the ChatGPT.com
website administration and of other or local models, and to review the temporary chat.

[research.md](research.md) holds the inventory of the controls of ui.md and of the
fork, with the class and the disposition of each, and the semantics of a temporary
chat. Source keys are those of ui.md (Sources). `OW` is the Open WebUI fork
`dzackgarza/open-webui` ([UPSTREAM.md](../../interface/open-webui/UPSTREAM.md)), branch
`cos-spike`. The inventory was made at revision `f4cd6d25c`; the removals are in `1f2fa298d`
(2026-12-06). A path of the fork in the requirements is that of revision `3e7e8cc73`, which
contains both.

**Platforms**: those of feature 003 (spec 003, Scope): an owner-controlled Linux host,
and Chromium on the owner's desktop.

## User Scenarios & Testing

### US1 - The interface has the chat features of the account only (P1)

The owner uses the client and finds only controls that act on the ChatGPT account or on
this client: the rail ends with a Settings button; the composer bar
has the "+" menu (Upload Files, Screenshot, Tools), the power control, Dictate and Send; the
Settings dialog has the groups of FR-003; the project dialog has the controls of FR-004.

**Why this priority**: Controls that do nothing for a ChatGPT account (model parameters
of other servers, profile pages of the website) make the client harder to use and can
mislead the owner into thinking that a setting reached ChatGPT.

**Independent test**: Run the inventory method of [research.md](research.md) (headless
Chromium) on the delivered interface, served by the spike harness of feature 003 (an ended
session, no network). No request leaves the harness: it answers the upload of a file
itself. The list of the controls of
the rail, the composer bar, the "+" menu, the Settings dialog and the project dialog
equals the lists of FR-001 to FR-004.

**Acceptance Scenarios**:

1. **Given** the client is open, **When** the owner looks at the foot of the rail,
   **Then** it has the Settings button; a click on Settings opens
   the Settings dialog.
2. **Given** a new chat, **When** the owner looks at the composer bar, **Then** it has
   the "+" menu, the power control, Dictate and Send, in this order.
3. **Given** the "+" menu is open, **Then** its entries are Upload Files, Screenshot and
   Tools.
4. **Given** the Settings dialog is open, **Then** its groups are those of FR-003, in the
   order of FR-003.
5. **Given** the source of the service and of the fork, **Then** no code makes a read of
   FR-006.
6. **Given** the "+" menu is open, **When** the owner selects Screenshot and a screen,
   **Then** a chip `screen-capture-<time>.png` goes to Complete, and the upload is a PNG
   that shows the screen.
7. **Given** the picker of the browser is open, **When** the owner cancels it, **Then** the
   composer is unchanged and no message shows.
8. **Given** a capture that fails for another reason, **Then** a toast says that the
   screenshot was not attached and gives the reason, and the composer is unchanged.
9. **Given** a regular chat or a temporary chat, **When** the owner adds a PNG with Upload
   Files, by paste or by drop, **Then** its chip goes to Complete, the upload has the bytes
   of the file, and the send carries the attachment.
10. **Given** the page of the interface, **Then** its `Content-Security-Policy` header is the
    one it had before this work.
11. **Given** the project dialog, **When** the owner saves a new name, **Then** the sidebar and
    the dialog when it opens again show the new name, and the dialog has only the controls of
    FR-004.

### US2 - Reviews show that a temporary chat leaves no copy (P1)

The owner can rely on a temporary chat of this client as on a temporary chat of
ChatGPT.com: once the owner leaves a temporary chat that they did not save, this client
holds no copy of its content, and the server keeps it out of the history.

**Why this priority**: A temporary chat that the client keeps, logs or sends as a
regular chat breaks the promise of the feature. At the inventory of 2026-12-05 the fork sent
a "temporary" message as a regular chat ([research.md](research.md), The temporary chat
in this client today); T040 to T043 ended that.

**Independent test**: Task T006 and the review tasks T020 to T030, each with its
Done-when condition.

**Acceptance Scenarios**:

1. **Given** a send of a temporary chat whose page template does not carry the temporary
   field, **Then** the send does not leave (FR-008).
2. **Given** a temporary chat that holds a unique marker text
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
- **A reload, a close of the page or a restart of the service while a temporary chat is
  open**: what the page of ChatGPT does after a reload is not observed; T029 observes it.
  The reviews state what the code of this client does. A departure from FR-007 (a left,
  unsaved temporary chat cannot be reopened) or, for a reload, from the page of ChatGPT
  (T029) gets a correction task.

## Requirements

### Functional Requirements

- **FR-001 — Foot of the rail**: The foot of the icon rail has a Settings button. The
  Settings button has the gear icon and the label "Settings" of the Settings entry of
  `OW` `layout/Sidebar.svelte`, with its key hint (`openSettings`). A click
  opens the Settings dialog (ui.md section 9). The foot has no other control.
- **FR-002 — Composer bar**: From left to right: the "+" menu; the power control
  ("Select ChatGPT model", ui.md section 8); Dictate (ui.md section 15); Send. The "+"
  menu has three entries, from top to bottom: Upload Files, Screenshot (`OW`
  `chat/MessageInput/InputMenu.svelte`) and Tools. Upload Files and Screenshot give
  their file to the attachment upload of ui.md section 8. Tools is the Tools control of
  ui.md section 8; until T013 of feature 003 observes its request it has the state "not
  available yet": greyed out, its tooltip "Not available yet", no request.
  - **Screenshot**: a click closes the menu and opens the picker of the browser. The owner
    selects a screen, a window or a tab. The client takes one frame, stops the capture and
    attaches the frame as the PNG file `screen-capture-<time>.png`. Text in the composer
    stays. A second Screenshot adds a second file.
  - **Upload Files**: a click closes the menu and opens the file dialog of the browser. Each
    selected file is attached. Paste and drop on the composer attach a file in the same way.
    The upload has the bytes of the file that the owner chose: the client does not compress
    or resize an image. HEIC files are not decided here: the fork converts them to JPEG before
    the upload.
  - **Chip**: each attached file, an image also, shows as a chip in the composer with its
    name, its size, its state (Waiting; Uploading with the percentage; Complete; Error with the
    reason) and a Remove control. The send carries each attached file (ui.md section 8). While a
    chip has the state Error, Send sends nothing and a toast names the file and the reason. All
    this is the same in a regular chat and in a temporary chat.
  - **No picture**: when the owner cancels the picker (`NotAllowedError`), the composer is
    unchanged and no message shows. On each other failure, a capture that gives no picture
    included, the composer is unchanged and a toast says that the screenshot was not attached
    and gives the reason: "The screenshot was not attached: <reason>".
  - **Limit**: a refusal of the capture by the operating system or by the policy of the
    browser can also give `NotAllowedError`, and then no message shows. The browser documents
    no property that separates these cases from a cancel: the Screen Capture specification
    defines only the name of the error, and Chromium gives this name to a refusal by the
    system and to a closed picker. When the system prevents the capture after the owner
    selected a source, the error is `NotReadableError` and the toast shows. Sources: W3C
    [Screen Capture](https://www.w3.org/TR/screen-capture/), `getDisplayMedia`;
    [MDN](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getDisplayMedia),
    Exceptions; Chromium `third_party/blink/renderer/modules/mediastream/user_media_request.cc`
    (all read 2026-12-24).
  - **Page policy**: the `Content-Security-Policy` header of the page does not change
    (`connect-src 'self'`).
- **FR-003 — Settings groups**: The Settings dialog has a list of groups and, beside it, the
  content of the selected group; it opens at General. From top to bottom the groups are
  General, Keyboard, Data Controls, Archived Chats, Shared links, Cache, Synchronize and
  Activity log, and no other. This is the order of Open WebUI (`OW`
  `chat/SettingsModal.svelte`, `allSettings`), and the groups of ui.md section 9 keep their
  relative order in it. The contents are those of ui.md section 9. The controls of Keyboard
  and Data Controls are those of the fork, which this feature does not decide (research.md,
  Observations): Keyboard has the switch Enable Keyboard Shortcuts, the list of the shortcuts
  with their keys, and Reset Defaults; Data Controls has Import Chats, Export Chats, Archive
  All Chats, Delete All Chats and Manage Files, each "not available yet". The state of the
  session shows in the banners of ui.md section 11 ("Sign-in necessary").
- **FR-004 — Project dialog**: The dialog of `OW` `layout/Sidebar/Folders/FolderModal.svelte`
  (Edit of the project home) has only the name of the project. From top to bottom: the title
  Edit Folder with Close; Folder Name; Save. Save stores the name and closes the
  dialog; a failed save shows a toast with the reason, and an empty name shows the toast
  "Folder name cannot be empty." and stores nothing; Save closes the dialog in each of these
  cases. Close stores nothing. The dialog has no
  icon button, Description, Folder Background Image, Access button or Advanced section: the
  service stores none of their values. The settings of the linked ChatGPT project are the
  row Project settings of ui.md.
- **FR-005 — ui.md and feature 003 tasks**: ui.md states the interface of FR-001 to
  FR-003: section 1 has a row Settings in the place of the row Account, and its rows
  Icon rail and the sidebar order of section 2 name the Settings button in the place of
  the profile avatar and its menu; section 9 opens from the Settings button; section 9
  has the groups of FR-003, and section 15 has the rows of the inventory with the disposition
  "Kept" only;
  the request-load tables of rule L8 have only the reads of kept controls. Section 8
  places Tools in the "+" menu (FR-002). The rows of a temporary chat state FR-007 and
  FR-009: section 8, row Draft (the draft of a temporary chat goes when the owner leaves
  it); section 7, row Branch in new chat; section 12, row Notification. The open tasks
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
- **FR-008 — The send field**: Each send of a temporary chat carries
  `history_and_training_disabled: true`. A send whose page template does not carry the field
  does not leave. Before the field was observed, the Temporary chat control had the state
  "not available yet" (T006); that state ended with T040 to T043 (2026-12-05).
- **FR-009 — No local copy after leaving**: The owner leaves a temporary chat when they
  open another chat or a new chat (ui.md section 8). After the owner leaves an unsaved
  temporary chat, no store of this client holds its title, the text of a message, the text of a draft or the bytes of an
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

- **Temporary chat**: a chat sent with `history_and_training_disabled: true`. The live
  check shows that it is absent from the sidebar list after the send and that
  `is_temporary_chat` is true in any backend report of that flag. The observed body and
  batch reads and stream events did not report the flag. This is a protocol observation,
  not evidence of a backend `true`. The locally stored body has `is_temporary_chat` true
  and is not a backend report. Local state: open or left; saved or not.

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
| UX flow and states | FR-001 to FR-004: each control, its place, its states, and the cancel and the failure of a capture; FR-008. |
| Accessibility, localization | The kept controls keep their reference labels and keys. |
| Performance, scalability, reliability | No target (runbook, Order of development). |
| Observability | The activity log keeps the records of a temporary chat without text (FR-010). |
| Security, privacy | FR-009 to FR-011; the page policy does not change (FR-002). |
| External dependencies | The screen capture of the browser (FR-002); the temporary send field and the Save request, observed by T040, T043 and T029; the requests of Tools and of Branch in new chat in a temporary chat (T013 of feature 003). |
| Failure handling | A send that cannot carry the temporary field does not leave (FR-008). A capture that fails, and its limit: FR-002. A failed upload: the chip (FR-002). |
| Conflicts | None. |
| Constraints and tradeoffs | The page policy refuses a `fetch` of a `data:` URL, so no file is made with one (Decisions). |
| Terminology | Leave: FR-009. Chip: FR-002. |
| Completion signals | The acceptance scenarios and SC-001 to SC-003. |

## Decisions

- Owner decision (2026-12-05): the Settings Account group (account id, workspace,
  plan label, session state, Refresh) goes with the profile menu.

Design decisions (2026-12-24):

- **Project dialog** (FR-004): the name only. The client sends only the name, so an icon, a
  description or a background image was lost at Save, and the Access button opened a sharing
  dialog with no route. New storage for these values was rejected: no request asks for it.
- **Settings order** (FR-003): the order that the dialog has now. It agrees with Open WebUI
  and with ui.md section 9. Archived Chats before Data Controls, and the ui.md groups before
  the two groups of the fork, were rejected: no source gives a reason for either.
- **Screenshot** (FR-002): the repair of a known interaction. The "+" menu of
  [ChatGPT Classic for Mac](https://help.openai.com/en/articles/9295245-chatgpt-macos-app-screenshot-tool)
  has Take Screenshot, then the choice of a window or screen; the image is attached before the
  question is sent. In a web page the browser shows the choice. The picture becomes a file
  with [`canvas.toBlob`](https://developer.mozilla.org/en-US/docs/Web/API/HTMLCanvasElement/toBlob).
  `data:` in `connect-src` was rejected because it makes the page policy weaker, and a
  decoder of `data:` URLs because the browser already has the function.
- **An image is uploaded as it is** (FR-002): no control or service of this client sets a
  compression size, so the compression of the fork never applied. One upload route for each
  chat also makes the send of a temporary chat carry its image.

Labelled defaults:

- Class B is read as the controls that set or use what the Open WebUI server does with a
  model that it hosts, including the controls that give content to its prompt pipeline
  (research.md, Method).
- The choice Personalized or Unpersonalized of a temporary chat stays: it is a choice of
  the send of a temporary chat.
- The activity log, the session recorder (without message text and title) and the
  connector call log keep the records of a temporary chat (FR-010).
- Tools is an entry of the "+" menu (FR-002); ui.md does not record where the page of
  ChatGPT places it.
- Branch in new chat in an unsaved temporary chat is "not available yet" (FR-007).
