# Implementation Plan: chat features only; temporary chats stay temporary

**Feature**: 007-chatgpt-scope-removal | **Date**: 2026-12-05 | **Spec**: [spec.md](spec.md)

## Outcomes and acceptance

The [task list](tasks.md) gives the work and inspection for each result. The [original checklist](https://github.com/dzackgarza/chat-on-steroids/blob/83734a36024f9a058dae47e9615a960948220f16/specs/007-chatgpt-scope-removal/tasks.md) retains the dated checks and original order. Keep the applicable live evidence with the task it proves.

The rail inventory in T001 precedes the Settings inspection in T002. Keep the fork revisions, visible picker evidence and request searches in the individual checks. Run the inventory with the system Chromium and the built interface on the offline spike harness. For temporary chats retain the initial failing checks. Review each storage writer at its recorded revision and identify the file and line, check for unsaved content and repair any departure from FR-007–011 with a failing case first. The temporary send and Save use the observed fields of [003 T013](../003-browser-chat/tasks.md).

## Summary

Part 1 deletes the controls of the inventory with the disposition "Removed" from the fork
(done in fork commit `1f2fa298d`), and their rows from ui.md and from the tasks of feature 003
(done in T004). What remains of Part 1: the route from a picture to an upload (Design 3),
the order of the Settings groups in the check (Design 2), the fields of the project dialog
that the client does not store (Design 4), and the acceptance. The services
have no code for the deleted controls: a search of `src/main/` and `service/src/` for the reads
of spec FR-006 finds none.
Part 2 is a set of reviews. Each review reads one store of this client against the
semantics of a temporary chat (spec FR-007 to FR-011) and records its result under
its task in [tasks.md](tasks.md). A review that finds a departure gets its correction as a
new task of this feature, with a red check first (the bug route of the runbook). The
live part of the reviews used the send field and the Save request that T040, T043 and T029
observed.

## Technical Context

- **Interface**: the Open WebUI fork `dzackgarza/open-webui`
  ([UPSTREAM.md](../../interface/open-webui/UPSTREAM.md)), branch `cos-spike`, Svelte.
- **Service**: `src/main/browser-chat/` (feature 003); the session recorder
  (`src/main/session/recorder.ts`, `store.ts`).
- **Inventory check**: the method of research.md (Playwright with the system Chromium),
  run on the spike harness of feature 003 (a replica made from the export library, an ended
  session, no network). No request leaves the harness: it answers `POST /api/upload` itself.
- **Store checks**: `grep -c` of a unique marker over the replica file and its WAL file,
  the recorder store, the export library, the output of the service, the profile of the
  interface origin; `sqlite3` reads of the replica tables.
- **Tests**: the spike checks of feature 003 (`scripts/test-browser-chat-spike.ts`,
  `scripts/test-browser-chat-spike-states.ts`) and their harness
  `scripts/browser-chat-spike-page.ts`.

## Constitution Check

| Principle | Result |
|---|---|
| I Instrument | The deleted controls act on no ChatGPT feature; no capability of the owner is lost. |
| II Evidence | The reviews read the stores themselves. |
| IV Live acceptance | The live reviews use a real temporary chat of the account after T040 and T043. |
| VI Shared resources | Part 1 and the code reviews run on the spike harness or read code: no backend request. In the client, T028 and T029 make the backend requests that ui.md rule L8 and section 8 give to their triggers, and no other: two sends (one in T028, one in T029), one attachment upload (T028), one Save (T029), the wait for one background list check (T028), and one Refresh (T029). On the page of ChatGPT, T029 makes the requests of one page load, one send and one reload in one tab of the owner's Chromium, closed at the end; ui.md does not count them, so T029 records their count from the network log of the tab. The ChatGPT send quota: three sends. Browser: one headless Chromium for each client send, released at the end of the send (`challenge.ts`), and the one tab above. Disk: the copies of the marker chats, which the checks themselves show deleted. |
| VIII Existing owners | The session recorder and the connector call log keep their records (spec FR-010). |

## Design

1. **Rail** (`layout/Sidebar.svelte`, `layout/Sidebar/UserMenu.svelte`), done in fork commit
   `1f2fa298d`: the avatar and its dropdown give their place to one button with the gear icon and label of the
   Settings entry of `UserMenu.svelte`; its click is the click handler of that entry.
   `UserMenu.svelte` and the `Unavailable` entries of the menu are deleted with it.
2. **Settings** (`chat/SettingsModal.svelte`, `chat/Settings/LocalCopy.svelte`), the deletions
   done in fork commit `1f2fa298d`: the
   tabs `personalization`, `audio` and `account` and the groups `cos_personalization` and
   `cos_account` are deleted,
   with the files that only they import (`chat/Settings/Personalization.svelte`,
   `Personalization/MemoryModal.svelte`, `chat/Settings/Audio.svelte`). The assertions
   of the Personalization group in `scripts/test-browser-chat-spike.ts` are deleted
   with it.
   Remaining: the dialog already shows the order of spec FR-003, because
   `getAvailableSettings` keeps the order of `allSettings`. The group list in
   `scripts/test-browser-chat-spike.ts` gets that order, and `sectionNine` gets it too, so that
   the source states one order. The dialog does not change.
3. **Composer** (`chat/MessageInput.svelte`, `chat/MessageInput/InputMenu.svelte`), the
   deletions done in fork commit `1f2fa298d`: the
   `ModelControls` button is deleted with `ModelControls.svelte`, `ModelControlSlider.svelte`,
   `chat/Controls/Controls.svelte`, `Controls/Valves.svelte`,
   `chat/Settings/Advanced/AdvancedParams.svelte` and `CustomParams.svelte` when no other
   kept file imports them. The "+" menu keeps Upload Files and the Screenshot entry,
   moved out of the Capture submenu; the Capture submenu, Record, Capture Audio, the
   Attachments submenu, the `terminal` and `integrations` slots with
   `IntegrationsMenu.svelte` and `MachineMenu.svelte`, and the Chat Variables and Valves
   buttons with their modals are deleted, with
   `VoiceRecording.svelte` and `AttachWebpageModal.svelte` when no kept file imports
   them. The `TOGGLE_CONTROLS` shortcut of `src/lib/shortcuts.ts` is deleted with the
   panel that it opens. The "+" menu gets the entry Tools with the `Unavailable`
   pattern of the fork (spec FR-002).
   Remaining, all in `chat/MessageInput.svelte`:
   - `screenCaptureHandler` makes the file from `canvas.toBlob` (PNG) in the place of
     `toDataURL` and `fetch`. A null Blob is a failure. `NotAllowedError` ends the handler with
     no message; each other error shows the toast of spec FR-002.
   - `inputFilesHandler` gives each image to `uploadFileHandler` as it is, after the present
     HEIC conversion. The `FileReader`, compression, `fetch` and temporary-chat branches of the
     image route are deleted. The image item without the `cos` mark, which `cosSubmit` does not
     send, goes with them.
   - The harness starts Chromium with `--use-fake-ui-for-media-stream` (answers the capture
     prompt) and `--use-fake-device-for-media-stream` (gives a synthetic picture of 800x450).
     With the first flag alone the picture is 2x2 and its PNG has 95 bytes; the check requires
     more than 100. The flags do not repair the product: with both, the chip is absent until
     the first change of this list is made. The harness cannot show the actual picker.
   - The page policy of the service does not change.
4. **Project dialog** (`layout/Sidebar/Folders/FolderModal.svelte`): fork commit `1f2fa298d`
   deleted the Advanced section (Machine, Working directory, Default Model, System Prompt,
   Knowledge) and the directory picker. Remaining: delete the icon button, Description,
   Folder Background Image and the Access button with its `FolderShareModal`, and the code
   that only they use. `FolderShareModal.svelte` goes when no kept file imports it.
5. **Temporary chat control** (`chat/Navbar.svelte`): the button had the state "not
   available yet" of ui.md (the `Unavailable` pattern of the fork) until the send field
   was observed (T006). Design 7 replaced that state (T040 to T043).
6. **ui.md and tasks.md of feature 003**: the rows and tasks of spec FR-005 change. This
   is done in one commit when no other worker has edits of those files in progress
   (check `git diff` and `git log` of the files first).
7. **Temporary chats** (after the send field is observed, T040). The page of ChatGPT at
   `https://chatgpt.com/?temporary-chat=true` sends `history_and_training_disabled: true`
   and `temporary_chat_requests_personalization` (the choice Personalized) in
   `f/conversation` and in its `prepare` and `conversation/init` calls.
   - Service, `send.ts` and `challenge.ts`: `POST /api/send` takes `temporary`
     (`{personalized}` or null) on each kind of send. A temporary send takes its page
     template from the page at `/?temporary-chat=true` and leaves only when that
     template carries `history_and_training_disabled: true` (else `notSent`); its body
     sets `temporary_chat_requests_personalization` to the choice. A send into a chat
     that the replica marks temporary without `temporary` answers 400. The operation
     events carry `temporary`.
   - Service, `replica.ts` (schema 5): the columns `chat.temporary` and `send.temporary`,
     from `is_temporary_chat` of a stored body and from the send input. A temporary chat
     has no `chat_text` row and is not in the list, search, counts or the reads of
     `pending` and `stale`; a list or batch item with `is_temporary_chat` true is not
     applied. `pragma secure_delete = on`, so a delete overwrites the freed content.
   - Leave, `service.ts` and `sync.ts`: `POST /api/operation` `{kind: "leave", id}` (a
     chat) or `{kind: "leave", operation}` (a new temporary chat with no id yet) deletes
     the chat row, its sends and its draft, removes the id from the opened chats, makes
     each later step of its sends and each body read of it a no-op, and ends with
     `wal_checkpoint(truncate)`. At start, the service deletes every temporary row,
     because no page holds a temporary chat across a restart of the service.
   - Recorder, `evidence.ts`: a temporary send gives `turn_start`, `tool_evidence` and
     `turn_end` only (spec FR-010).
   - Fork: the Temporary chat control toggles again; the empty temporary chat has the
     choice Personalized or Unpersonalized; `start()` of `cos.ts` sends `temporary` on each
     send of a temporary chat; the draft of a temporary chat is not saved to the service;
     a change of the open chat away from a temporary chat posts the leave; the
     notification of a temporary chat has the title "Temporary chat"; Branch in
     new chat in an unsaved temporary chat have the `Unavailable` state (their requests
     are not observed, 003 T013); the Activity view has no row of a temporary chat.
      Save consumes the returned `conversation_id`, confirms its regular body and forgets
      the old temporary row; the fork navigates to that saved id.
