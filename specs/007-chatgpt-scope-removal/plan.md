# Implementation Plan: chat features only; temporary chats stay temporary

**Feature**: 007-chatgpt-scope-removal | **Date**: 2026-12-05 | **Spec**: [spec.md](spec.md)

## Summary

Part 1 deletes the controls of the inventory with the disposition "Removed" from the fork,
and their rows from ui.md and from the tasks of feature 003. The service has no code for
them: a search of `src/main/browser-chat/` for the reads of spec FR-006 finds none.
Part 2 is a set of reviews. Each review reads one store of this client against the
semantics of a temporary chat (spec FR-007 to FR-011) and records its result under
its task in [tasks.md](tasks.md). A review that finds a departure gets its correction as a
new task of this feature, with a red check first (the bug route of the runbook). The
live part of the reviews waits for T013 of feature 003 to observe the send field and
the Save request of a temporary chat.

## Technical Context

- **Interface**: the Open WebUI fork `dzackgarza/open-webui`
  ([UPSTREAM.md](../../interface/open-webui/UPSTREAM.md)), branch `cos-spike`, Svelte.
- **Service**: `src/main/browser-chat/` (feature 003); the session recorder
  (`src/main/session/recorder.ts`, `store.ts`).
- **Inventory check**: the method of research.md (Playwright with the system Chromium,
  only `GET` requests), run on the spike harness of feature 003 (a replica made from the
  export library, an ended session, no network), so that it makes no backend request.
- **Store checks**: `grep -c` of a unique marker over the replica file and its WAL file,
  the recorder store, the export library, the output of the service, the profile of the
  interface origin; `sqlite3` reads of the replica tables.
- **Tests**: the spike checks of feature 003 (`scripts/test-browser-chat-spike.ts`,
  `scripts/test-browser-chat-spike-states.ts`).

## Constitution Check

| Principle | Result |
|---|---|
| I Instrument | The deleted controls act on no ChatGPT feature; no capability of the owner is lost. |
| II Evidence | The reviews read the stores themselves. |
| IV Live acceptance | The live reviews use a real temporary chat of the account after T013 of feature 003. |
| VI Shared resources | Part 1, the code reviews and T031 run on the spike harness or read code: no backend request. In the client, T028 and T029 make the backend requests that ui.md rule L8 and section 8 give to their triggers, and no other: two sends (one in T028, one in T029), one attachment upload (T028), one Save (T029), the wait for one background list check (T028), and one Refresh (T029). On the page of ChatGPT, T029 makes the requests of one page load, one send and one reload in one tab of the owner's Chromium, closed at the end; ui.md does not count them, so T029 records their count from the network log of the tab. The ChatGPT send quota: three sends. Browser: one headless Chromium for each client send, released at the end of the send (`challenge.ts`), and the one tab above. Disk: the copies of the marker chats, which the checks themselves show deleted. |
| VIII Existing owners | The session recorder and the connector call log keep their records (spec FR-010). |

## Design

1. **Rail** (`layout/Sidebar.svelte`, `layout/Sidebar/UserMenu.svelte`): the avatar and
   its dropdown give their place to one button with the gear icon and label of the
   Settings entry of `UserMenu.svelte`; its click is the click handler of that entry.
   `UserMenu.svelte` and the `Unavailable` entries of the menu are deleted with it.
2. **Settings** (`chat/SettingsModal.svelte`, `chat/Settings/LocalCopy.svelte`): the
   tabs `personalization` and `audio` and the group `cos_personalization` are deleted,
   with the files that only they import (`chat/Settings/Personalization.svelte`,
   `Personalization/MemoryModal.svelte`, `chat/Settings/Audio.svelte`). The assertions
   of the Personalization group in `scripts/test-browser-chat-spike.ts` are deleted
   with it.
3. **Composer** (`chat/MessageInput.svelte`, `chat/MessageInput/InputMenu.svelte`): the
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
4. **Project dialog** (`layout/Sidebar/Folders/FolderModal.svelte`): the Advanced
   section (Machine, Working directory, Default Model, System Prompt, Knowledge) and the
   directory picker are deleted.
5. **Temporary chat control** (`chat/Navbar.svelte`): the button gets the state "not
   available yet" of ui.md (the `Unavailable` pattern of the fork) until the send field
   is observed (spec FR-008).
6. **Leave rule** (`src/main/browser-chat/service.ts`, `replica.ts`), after T013 of
   feature 003 observes the send field: the service deletes the copy of an unsaved
   temporary chat (its rows in `chat`, `chat_text`, `send`, `draft`, and its attachment
   bytes) when another chat or a new chat opens, when the interface reports a leave
   (`navigator.sendBeacon` on `pagehide`), when a page of the interface loads, and when
   the service starts (spec FR-009). A send of that chat in progress stops first, and
   the resume and recovery polling of section 10 skip it.
7. **ui.md and tasks.md of feature 003**: the rows and tasks of spec FR-005 change. This
   is done in one commit when no other worker has edits of those files in progress
   (check `git diff` and `git log` of the files first).
