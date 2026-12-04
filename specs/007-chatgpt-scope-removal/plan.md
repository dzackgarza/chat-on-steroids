# Implementation Plan: chat features only; temporary chats stay temporary

**Feature**: 007-chatgpt-scope-removal | **Date**: 2026-12-05 | **Spec**: [spec.md](spec.md)

## Summary

Part 1 deletes the controls of the inventory with the disposition "Removed" from the fork,
and their rows from ui.md and from T013 of feature 003. The service has no code for
them: a search of `src/main/browser-chat/` for the reads of spec FR-005 finds none.
Part 2 is a set of reviews. Each review reads one store of this client against the
semantics of a temporary chat (spec FR-006 to FR-010) and records its result under
its task in [tasks.md](tasks.md). A review that finds a departure gets its correction as a
new task of this feature, with a red check first (the bug route of the runbook). The
live part of the reviews waits for T013 of feature 003 to observe the send field and
the Save request of a temporary chat.

## Technical Context

- **Interface**: the Open WebUI fork (`/home/dzack/gitclones/open-webui`, branch
  `cos-spike`), Svelte.
- **Service**: `src/main/browser-chat/` (feature 003); the session recorder
  (`src/main/session/recorder.ts`, `store.ts`).
- **Inventory check**: the method of research.md (Playwright with the system Chromium,
  only `GET` requests), run against the built interface on the local service.
- **Store checks**: `grep -c` of a unique marker over the replica file and its WAL file,
  the recorder store, the output of the service, the profile of the interface origin;
  `sqlite3` reads of the replica tables.

## Constitution Check

| Principle | Result |
|---|---|
| I Instrument | The deleted controls act on no ChatGPT feature; no capability of the owner is lost. |
| II Evidence | The reviews read the stores themselves. |
| IV Live acceptance | The live reviews use a real temporary chat of the account after T013 of feature 003. |
| VIII Existing owners | The connector call log keeps its records (spec FR-009). |

## Design

1. **Rail** (`layout/Sidebar.svelte`, `layout/Sidebar/UserMenu.svelte`): the avatar and
   its dropdown give their place to one button with the gear icon and label of the
   Settings entry of `UserMenu.svelte`; its click is the click handler of that entry.
   `UserMenu.svelte` and the `Unavailable` entries of the menu are deleted with it.
2. **Settings** (`chat/SettingsModal.svelte`, `chat/Settings/LocalCopy.svelte`): the
   tab `personalization` and the group `cos_personalization` are deleted, with the files
   that only they import (`chat/Settings/Personalization.svelte`,
   `Personalization/MemoryModal.svelte`).
3. **Composer** (`chat/MessageInput.svelte`, `chat/MessageInput/InputMenu.svelte`): the
   `ModelControls` button is deleted with `ModelControls.svelte`, `ModelControlSlider.svelte`,
   `chat/Controls/Controls.svelte`, `Controls/Valves.svelte`,
   `chat/Settings/Advanced/AdvancedParams.svelte` and `CustomParams.svelte` when no other
   kept file imports them. The "+" menu keeps Upload Files and the Screenshot entry,
   moved out of the Capture submenu; the Capture submenu, Record, Capture Audio and the
   Attachments submenu are deleted, with `VoiceRecording.svelte` and
   `AttachWebpageModal.svelte` when no kept file imports them. The `TOGGLE_CONTROLS`
   shortcut of `src/lib/shortcuts.ts` is deleted with the panel that it opens.
4. **Temporary chat control** (`chat/Navbar.svelte`): the button gets the state "not
   available yet" of ui.md (the `Unavailable` pattern of the fork) until the send field
   is observed (spec FR-007).
5. **ui.md and tasks.md of feature 003**: the rows of spec FR-004 change. This is done in
   one commit when no other worker has edits of ui.md in progress (check `git diff` and
   `git log` of the file first).
