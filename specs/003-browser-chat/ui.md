# Interface specification: replacement client for ChatGPT.com

**Feature**: 003-browser-chat | **Created**: 2026-12-02 | **Spec**: [spec.md](spec.md)

This document is normative for the interface (FR-014). It states each region of
the client, its contents, controls, states and keys, and the operation that each
control starts. No behaviour here is a new design unless its source is `NEW`.
Each behaviour is a copy of a named reference. [research.md](research.md) holds
the repository paths and document addresses for the sources.

The hover card of a chat or project row and its statistics: [006-hover-statistics](../006-hover-statistics/spec.md).

## Sources

| Key | Source |
|---|---|
| `GPT-R` | ChatGPT web behaviour that this repository already records: `extension/chatgpt-dom.js`, `extension/content.js`, `docs/chatgpt-backend-api.md`. |
| `GPT-D` | ChatGPT official help pages. |
| `CDX` | Codex desktop app, official documentation. |
| `CCD` | Claude Code desktop app, official documentation. |
| `CL` | Claude web and desktop app, official help pages. |
| `OW` | Open WebUI source, the base that the spike selected ([research.md](research.md), Decisions): the fork that [UPSTREAM.md](../../interface/open-webui/UPSTREAM.md) records. The named file of `src/lib/` supplies the behaviour. (Open WebUI License; [research.md](research.md) states what a copy carries.) |
| `LC` | LibreChat source (MIT). |
| `LCPP` | llama.cpp web UI source (MIT). |
| `EXP` | `chatgpt-web-export`: `library.py` (`needs_detail_fetch`, `entry_is_complete`, `relocate_entry`) and `sync.py` (`sync_library`, `collect_index`), revision `7e0d479`. |
| `API` | An operation, limit or page observation in `docs/chatgpt-backend-api.md`. |
| `BUNDLE` | A path that the page's JavaScript names (`docs/chatgpt-backend-api.openapi.json`, `x-evidence: bundle`). It is a candidate only. Where a row also gives a method, a body or an answer form with this mark, they are read from the page's scripts, and no request showed that the server accepts them. |
| `LOCAL` | A route in [contracts/http.md](contracts/http.md). |
| `NEW` | No reference shows it. It exists only because this client keeps a local replica, sends through its own transport or recovers a send, or because the owner decided it on the date that the row gives; no other cause permits a `NEW` row. |
| `TLA` | A state machine in [machines/](machines/): a TLA+ module that TLC checks (`just machine specs/003-browser-chat/machines/NAME.cfg`). The module is the only statement of its states, transitions and evidence. |

A source followed by `?` is stated from knowledge of the product and is not yet
confirmed in that source. Confirm it against the live application before the
row is accepted. Where a reference and ChatGPT differ, ChatGPT is correct.

Task T013 (2026-12-24) gave each request of this document one of these marks, with
its evidence in `docs/chatgpt-backend-api.md`: `LIVE` (seen in a live request),
`stopped send` (the page's request was seen and stopped in the browser), `BUNDLE`
(read only from the page's scripts), or "not observable" with the reason. A control whose
request is not `LIVE` or a `stopped send` is not built yet. Until then the control has the state "not available yet": it shows greyed out (disabled) with its own label, the hover tooltip of the control gives the reason "Not available yet", and it starts no request. The interface shows no task id, request mark or other text of this specification; the ids name work in this repository only.

## Rules for all regions

### Request load

| Rule | Statement |
|---|---|
| L1 | The interface calls only `LOCAL` routes. The service alone calls the backend. Its requests count against the quotas of the account, which every local reader of the account shares (FR-007). Their bounds are rules L3 to L8. |
| L2 | A view that the replica can show makes no backend request. This includes the sidebar, an opened chat (also a stale chat), the Versions dialog, search and the model list. |
| L3 | A read of a full conversation body uses the history-detail budget (`API`, rate limit 1). The service makes it only for a cause of `Causes` in [machines/CachedRecord.tla](machines/CachedRecord.tla) (`TLA`; sources `EXP` and `API`), and not while that budget is limited. One body read for each chat and cause; equal requests are joined. |
| L4 | Change evidence comes from the cheap reads: the sidebar list (pages of 100 or fewer), the project sidebar (`gizmos/snorlax/sidebar`), the project chat lists (`gizmos/{id}/conversations`), the pins list, the batch call (10 ids or fewer), and `stream_status`. While the history-detail budget was spent, the sidebar list, the project sidebar, `pins/content`, the batch call and `stream_status` answered 200 (`API`). In the 44 s after a 429 of a conversation read, `POST projects`, `PATCH projects/{id}` and `GET` and `DELETE gizmos/{id}` answered 200 (`API`, 2026-12-24). The project chat lists and `pins?item_type=` are not observed during a 429: a check would spend the history budget of the account on purpose. The scripts of the page use their list block only for the sidebar list, not for these two (`BUNDLE`, 2026-12-24). |
| L5 | No control starts a body read on hover, on scroll or as a prefetch. Background hydration is bounded and resumable (FR-007): at most 100 body reads in one synchronization run (`EXP` refuses a bulk detail fetch above `max_detail_fetches` = 100; a larger run needs an owner action that states the count), a pause of 5 s between two body reads (`EXP` `detail_pause_seconds` = 5.0), and this order: the chat that the owner opened, the chats of the open project, then the newest `update_time` first. Progress is kept in the sync checkpoint. A synchronization run starts at the first synchronization of an account and at the owner's Synchronize; the timed list check starts no run, and reads the body only of a chat with change evidence. An account with more incomplete chats than one run reads gets the rest from the next Synchronize, and each chat that the owner opens hydrates at once. The budget is shared with the official page (`API`). |
| L6 | On HTTP 429 of a rate limit the service obeys `Retry-After`, and the interface shows the time. The rule for the next attempt is [machines/CachedRecord.tla](machines/CachedRecord.tla) (`TLA`; TLC checks `ReadNeedsTrigger` and `TimeGivesNoTrigger`). Cached content stays visible. |
| L7 | A metadata mutation (rename, archive, unarchive, delete) makes the request of its row in the `API` write table and no body read. A change of the local projects or of the place of a chat (section 13) and a local pin (section 2) make no backend request. Its states, the display of each and the evidence that confirms each kind are [machines/Mutation.tla](machines/Mutation.tla) (`TLA`). A send, edit or regenerate gets its state and its reads from section 10. The state of a stop is in [machines/SendOperation.tla](machines/SendOperation.tla). |
| L8 | Every backend request has a trigger and a bound in the two tables below: reads that start with no owner action, and reads that an owner action starts. The requests of a mutation follow rule L7, and a send follows section 8. Each read is joined with an equal read in flight. No trigger outside these tables starts a backend request. |

Reads with no owner action:

| Read | Trigger | Bound for each trigger | Source |
|---|---|---|---|
| First synchronization: every page of the sidebar list (`conversations`, `limit=100`), live and archived, then every project chat list | The replica has no complete list (client start) | One page at a time, a pause of 0.5 s between pages, by `Continue` of [machines/ListRead.tla](machines/ListRead.tla) (`TLA`) | `EXP` `collect_index`, `sync_library` |
| Background list check: sidebar list page 1, pins list (`pins/content`), project sidebar page 1 | Client start; the end of a local operation; each 5 minutes while the service runs, because the page has no timed read of its list (`API`, 2026-12-24; [research.md](research.md), Decisions) | One request each. A next page of the sidebar list follows only by `Continue` of [machines/ListRead.tla](machines/ListRead.tla) (`TLA`), one page at a time. | `EXP` `collect_index` (pages of 100); `NEW` (the stop rule: the replica holds the pages that `collect_index` reads again) |
| Project chat list page 1 | A trigger of the row above while a local project with a link to a ChatGPT project is open (section 13): the list of that ChatGPT project | One request | `EXP` `sync_library`; `API` |
| Batch call | The open chat and the chat rows in view (10 ids or fewer): the end of a local operation. Each background list check: the chats that the interface opened in this service run, the 10 most recent ([machines/SyncCheck.tla](machines/SyncCheck.tla), phase `batch`) | One call | `API` |
| `f/conversation/resume` | A stream of a send operation ends before its terminal event; a service restart during a send (section 10) | 12 tries: after 300 ms, then each time 1.5 times longer, up to 5 s | `BUNDLE` (resume retry configuration); `API` (send failures, 2026-12-02) |
| `GET conversations/{id}?num_turns=10`, and `stream_status` while its last answer is absent or `IS_STREAMING` | Recovery polling of an ordinary send operation (section 10); one read 5 s after the end of each turn | One round every 5 s, for at most 10 minutes (section 10) | `API` (send failures, 2026-12-02); `BUNDLE` |
| Body read; attachment read (`files/download` or `estuary/content`) | A cause `absentOrNotComplete` or `changeEvidence` of rule L3 during background hydration or a synchronization run | The bounds of rule L5 | `EXP` `sync_library`; rule L5 |
| `me`, `accounts/check`, `models`, `settings/user`, pins lists (`pins?item_type=` conversation, project, gizmo) | Client start | One request each | `API` (the page reads the pins lists on load, 2026-12-02) |
| `conversation/init` | Client start | One request | `API` rate limit 2 |

Reads that an owner action starts:

| Read | Owner action | Bound | Source |
|---|---|---|---|
| Every page of the sidebar list, live and archived, then every project chat list | Synchronize of the list (Settings) | As the first synchronization; then body reads by rule L5 | `EXP` `collect_index` |
| Every page of one project chat list | Synchronize of a local project with a link: the list of the linked ChatGPT project | One page at a time, a pause of 0.5 s between pages; then body reads by rule L5 | `EXP` `sync_library` |
| One body read | Synchronize of the open chat | One read (rule L3, cause `ownerRefresh`) | `API` |
| The next sidebar list page (`limit=100`, the next offset) | The list scrolls to its end, the replica has no more rows, and the backend total is larger than the count read (section 2) | One request for each arrival at the end; none while one is in flight, or while upstream is offline or limited | `OW` `loadMoreChats`; `EXP` (pages of 100) |
| Project chat list page 1 | A local project with a link to a ChatGPT project opens in the sidebar: the list of that ChatGPT project | One request | `EXP` `sync_library`; `API` |
| One body read | Open by ID or URL of a chat that is absent (rule L3, cause `absentOrNotComplete`); Refresh (rule L3, cause `ownerRefresh`) | One read | `API` |
| Batch call, sidebar list page 1 | Refresh | One request each | `API` |
| The Retry request of section 10 | Retry on a failed send | One request for each click | `API` (send failures, 2026-12-02) |
| One `files/download` or `estuary/content` read | A click on an attachment that the replica does not hold (section 4) | One read for each attachment; the bytes are stored | `API` (page-side file reads) |
| `gizmos/{id}` | Project settings opens; a GPT id that the replica does not hold is shown | One read for each opening or GPT id | `API` (project read, 2026-12-02) |
| The read of a section 15 view (Shared links, Images, Files, Tasks) | The view or group opens | One read for each opening; for a paged view, one more page for each arrival at the end of the list | section 15 |
| `conversation/init` | Each send (section 8) | One request | `API` rate limit 2 |

All reads in these tables stay outside the history-detail budget, except a body read.

### States

The states of the client are a closed list (constitution III). Each state
machine is one TLA+ module, and that module is the only statement of its
states, transitions and evidence. A backend value that a module does not list
gives the stop state "unknown (value)" of its subject: the display names the
value, no operation uses it as evidence, the operation that read it stops
with a message that names the value, and the service records a finding.

| Subject | Owner of its states |
|---|---|
| Cached record, its freshness line and the causes of a body read | `TLA` [machines/CachedRecord.tla](machines/CachedRecord.tla) |
| Send operation (send, edit, regenerate), its display and its controls | `TLA` [machines/SendOperation.tla](machines/SendOperation.tla) |
| Local connection, upstream facts (connection, session, the two limits) and the banner that shows | `TLA` [machines/Upstream.tla](machines/Upstream.tla) |
| State of a stored message, from its backend fields | `TLA` [machines/MessageState.tla](machines/MessageState.tla) |
| Chat mark | `TLA` [machines/ChatMark.tla](machines/ChatMark.tla) |
| Metadata mutation (rename, archive, unarchive, delete) | `TLA` [machines/Mutation.tla](machines/Mutation.tla) |
| Paged list read (first synchronization, background list check) | `TLA` [machines/ListRead.tla](machines/ListRead.tla) |
| Message, tool call and attachment | `OW`: the message fields `done` and `error`, the tool call state of `common/ToolCallDisplay.svelte`, and the file `status` of `chat/MessageInput.svelte` |
| List, composer, Versions dialog and each other region | The States table of the section of that region: what the region displays in each condition |
| Control | available; disabled with a reason (the blocking state, and its time if the state has one); not available yet: no request. A disabled control is greyed out and keeps its own label (Import, Export, Manage, the name of a menu entry); its hover tooltip gives the reason. No reason text shows beside the control or in place of its label. |

Each status, error and refusal text says what is true now, whether the action
was done, and the next action (constitution V).

## 1. Layout and shell

| Item | Specification | Source |
|---|---|---|
| Regions | A narrow icon rail on the left, a sidebar panel beside it, and one thread view with a composer at its bottom. | `API` (page layout, 2026-12-02); `OW` `components/layout/Sidebar.svelte` and `components/chat/Chat.svelte` |
| Icon rail | From top to bottom: Home, Space, Scheduled, Plugins, Explore, Sites; at the bottom the Settings button. Home opens a new chat. Scheduled opens the Tasks view of section 15. Explore opens a list of Projects, Images, Sites, Maps, GPTs, Daybreak and Codex, each with "Pin to sidebar"; a pinned item gets a place in the rail (Sites is pinned on the observed account). Space (files, pages, slides, sheets, images and sites, with templates and Trash), Plugins (install and manage plugins and skills) and Sites open their views of section 15. | `API` (UI, 2026-12-02) |
| Sidebar collapse | A control and `Ctrl/Cmd+Shift+S` collapse and open the sidebar. The state is local view state (`POST /api/view`). | `OW` `shortcuts.ts`, `LC` |
| Narrow window | The sidebar becomes an overlay that the same control opens. | `OW` `components/layout/Sidebar.svelte` (`$mobile`) |
| Theme | Light, dark, or the system setting. Saved as local view state (`POST /api/view`). | `GPT-R` (`pageTheme`) |
| Settings | The Settings button of the rail has the gear icon, the label "Settings" and its key hint. A click opens the Settings dialog (section 9). | `OW` `layout/Sidebar.svelte` (the Settings button) |
| Shortcut list | `Ctrl/Cmd+/` opens the list of keys in section 14. | `GPT-D`, `OW` |
| Open by ID or URL | The client route `/c/{id}` opens that chat. The Search dialog takes a conversation id or a `chatgpt.com/c/{id}` address. A chat in the replica opens by rule L2. An absent chat starts one body read (rule L3, cause `absentOrNotComplete`). A 404 shows "Removed on the server, or the id is not of this account". | `GPT-R` (page route `/c/{id}`, `API`); FR-002 |

**Acceptance**

1. Given a populated replica and upstream disconnected, when the client opens, then the sidebar and the last selected chat show with zero backend requests.
2. Given a refused session, when the client opens, then the "Sign-in necessary" banner of section 11 shows and cached chats open.
3. Given the address of a chat that is not in the replica, when the owner opens it, then the request log shows one body read and the chat shows.

## 2. Sidebar

Order from top to bottom: Search (in the panel header), New chat, Dot, Activity, Organize, Pinned, Projects, Recents. The panel has no footer; Settings is in the rail (section 1). Dot opens a message thread with the account's persistent agent and its profile panel (messaging and agent reads, not the conversation API); it is an entry of section 15. (`API`, UI 2026-12-02)

| Item | Contents and controls | Operation | Source |
|---|---|---|---|
| New chat | Button and `Ctrl/Cmd+Shift+O`. Opens an empty thread with focus in the composer. No remote chat exists until the first send. | `POST /api/view`; no backend request | `OW` `components/layout/Sidebar.svelte` (New Chat) and key; `LC`, `LCPP` key |
| Search | Button and `Ctrl/Cmd+K`. Opens section 3. | none | `GPT-D` |
| Activity | Button with a count, and `Ctrl/Cmd+Alt+U`. Opens section 12. ChatGPT has no such entry; it comes from Codex. | none | `CDX` |
| Organize | Button. Opens the Organize view (section 13). ChatGPT has no such entry. | none | `NEW` (owner decision 2026-12-05: a full-screen view to browse and organize the chats) |
| Pinned | The local pins: the chats and projects that the owner pinned in this client, in one section before all other chats, newest pin first. The number of pins has no limit. A pinned chat row has a hover button "Unpin chat". The pins of ChatGPT do not show; the replica keeps them ([data-model.md](data-model.md)). | `GET /api/view`; Pin and Unpin save the local pins through `POST /api/view`, with no backend request | `NEW` (local pins, owner decision 2026-12-05); `API` (the hover button, 2026-12-02) |
| Projects | One row for each top-level local project (section 13), with its folder icon, then "Show more" for the rest. A row opens its sub-projects and its chat list (section 13). | `GET /api/projects` | `API` project sidebar and page layout (UI, 2026-12-02); `CDX`; `OW` `Sidebar/RecursiveFolder.svelte` |
| Recents | Chats that are not archived and not pinned, newest update first, in one list with no time groups. A collapsible header. "Chat sidebar options" sets the organisation (By project, or In one list), the sort (Last updated, or Manual order) and the filter (All, Work, Chat; Project chats). | `GET /api/list`; the options are local view state (`POST /api/view`) | `API` (UI, 2026-12-02) |
| List paging | More rows load from the replica when the list scrolls to its end. When the replica has no more rows and the backend total is larger than the count read, one arrival at the end starts one list request (`limit=100`, the next offset). No request starts while one is in flight, or while upstream is offline or limited. | `GET /api/list` with a cursor | `OW` `loadMoreChats`; `EXP` (pages of 100) |
| Chat row | The chat icon, the title, and a state mark (section 11). The chat icon (a speech bubble) marks the row as a chat, as the folder icon marks a project row: it has the size and the place of the folder icon. Every chat row has it: Pinned, Recents, the chats of a project, the Activity view, the search results and the Organize view. The selected row is marked. A click opens the chat. The sidebar list and the batch call can give `New chat` for a chat that has its title (`API`, 2026-11-24). The stream event `title_generation` of the first send gives the title of a new chat (`API`, 2026-12-04). | `GET /api/chat` by rules L2 and L3 | `OW` `Sidebar/ChatItem.svelte`, `icons/ChatBubble.svelte`; `API` (the rows of the search dialog have an icon and the title, 2026-12-02); `NEW` (owner decision 2026-12-05: a chat gets an icon as a project has its folder icon) |
| Row menu | "Chat actions": Pin or Unpin, Rename, Share, Lock, Move to project, Remove from project (in a project), Archive, Delete. | Pin and Unpin change the local pins (row Pinned). Move to project and Remove from project change the local place of the chat (section 13, row Move and reorder), with no backend request. The other entries: `POST /api/operation`; one request of the matching row in the `API` write table, then the confirmation of rule L7. Rename, Archive, Unarchive and Delete answer `200` `{"success": true}` (LIVE, 2026-12-24). Lock is `POST conversation/{id}/lock` after a PIN of the account (`BUNDLE`, 2026-12-24); it is not observable live, because its first use sets that PIN. | `API` menu table (page, 2026-11-25) |
| Select | A Select control in the Recents list marks many rows. Delete and Archive then act on each marked chat, one request for each chat. The scripts of the page count success and failure for each chat and have no request for a selected set (`BUNDLE`, 2026-12-24). | `POST /api/operation` for each chat | `API` (BUNDLE: the ChatGPT desktop app's `sidebarElectron.archiveSelectedThreads` strings, 2026-12-02) |
| Rename | Inline field in the row. Double-click or the menu starts it. Enter saves, Escape cancels. Keys are ignored during text composition. | `POST /api/operation` (rename) | `OW` `ChatItem.svelte`; `CL` 8230524 (menu with Rename and Delete) |
| Delete | A dialog states that deletion is permanent. It has a "Delete files" option for the files of the chat; the request sends it as `delete_generated_artifacts` and `delete_uploaded_artifacts`, both `true`; with the option off the request has no query (`BUNDLE`, 2026-12-04: the page's delete function adds the two parameters only when its `deleteArtifacts` is true, which is its default false). The Delete of a project is local (section 13, Project menu). `Ctrl/Cmd+Shift+Backspace` starts it for the open chat. | `POST /api/operation` (delete) | `API` write notes and delete query; `GPT-D` 8809935 (delete-files option); `CL` 8230524; `OW`, `LC` key |
| Archive | The chat leaves the sidebar. `Ctrl/Cmd+Shift+L` archives the open chat. | `POST /api/operation` (archive) | `GPT-D`; `LC` key |
| Archived chats | A view opened from Settings. Rows have Unarchive and Delete. | `GET /api/list` (archived); Unarchive is one `PATCH` with `is_archived: false`, and the batch field `is_archived` confirms it (rule L7). The body reads before and after the `PATCH` in `extension/background.js` are not copied. | `GPT-D`; `GPT-R` (`extension/background.js` restores an archived chat); `OW` `chat/Settings/ArchivedChats.svelte` |

**States**

| State | Display |
|---|---|
| Empty | No chats in the replica: one line that says so and the Synchronize control. |
| Loading | First synchronization: rows that exist show at once; a progress line gives pages read. |
| Partial | The list is not complete: a line at the end says how many chats are known and that more are not yet read. A partial list is not shown as the whole account (FR-002). |
| Complete | Every list page is read. The end of the list gives the time of the last list read. |
| Sync status | A line at the foot of the sidebar: `StatusLine` of [machines/SyncCheck.tla](machines/SyncCheck.tla) ("Synced 3 min ago"), in the warning colour while `Warning` holds; its title gives the time of the last complete check, the time and the reason of the last check that was not complete, and the interval. A complete check is the list pages, the batch call of the open chats and the body reads of every chat that they showed changed. Source: `upstream.sync` and `upstream.syncEvery` of `GET /api/account`; the times are kept in the replica, so a restart keeps them. |
| Mutation pending | The row shows `Display` of the state of the mutation in [machines/Mutation.tla](machines/Mutation.tla) (rule L7). |
| Offline or rate-limited | The list stays usable. Mutation controls are disabled with the reason. |

**Acceptance**

1. Given pinned and unpinned chats, then the pinned chats show first, and Recents shows the others newest update first in one list, ordered and filtered by the Chat sidebar options.
2. Given a rename that the backend refuses, then the old title returns and the reason shows.
3. Given a list that is read to page 3 of 15, then the end of the list says that more chats are not yet read.
4. Given a click on a cached chat, then the request log shows zero backend requests.

## 3. Search

| Item | Specification | Operation | Source |
|---|---|---|---|
| Open | `Ctrl/Cmd+K` or the Search button in the panel header opens the dialog "Search your chats, projects, images, documents, and spaces" with focus in the field (placeholder "Search…"). Escape or "Close global search" closes it. The page sends `global/search/open` and a connector-link read when the dialog opens; search here is local, so the client sends neither. | none | `API` (search dialog, 2026-12-02); `GPT-D`; `OW`, `LCPP` key |
| Query | Results change while the owner types, after a pause of 500 ms. | `GET /api/search`; no backend request (rule L2) | `LC` `SearchBar.tsx` |
| Scope | Titles and message text of chats in the replica, archived chats included, and project names. An archived chat has an "Archived" mark. The backend search route is not used. | `GET /api/search` | `GPT-D` 10056348 (titles and text; archived chats show in results); `NEW` (local); `API` (backend search did not find a new chat) |
| Filters | Chats, Images, Documents, Projects. Images and Documents search the attachment records of the replica. | `GET /api/search` | `GPT-D` 10056348 |
| Results | Rows with title, project, and a text fragment with the match. Arrow keys move, Enter opens the chat at the matched message. | `GET /api/chat` by rule L2 | `OW` `layout/SearchModal.svelte` (rows with `snippet`) |
| Open by ID or URL | A conversation id or a `chatgpt.com/c/{id}` address in the field gives one result that opens it (section 1). | `GET /api/chat` | FR-002 |

**States**

| State | Display |
|---|---|
| Empty query | One group "Recent chats" with 6 rows: the first 6 Recents of the sidebar, pinned chats left out, each with an icon and the title only. No request. Source: `API` (search dialog, 2026-12-02). |
| Searching | Results of the last query stay until the new results arrive. |
| No result | One line that says so. |
| Index not complete | The replica has titles only for some chats: results show, with one line that says that text search covers only the chats whose text the replica holds. |
| Offline or rate-limited | Search works as usual; it uses no backend request. |
| Local connection lost | The field is disabled and the banner of section 11 shows. |

**Acceptance**

1. Given a word that occurs only in the text of a cached chat, then the chat shows in the results and opens at that message.
2. Given upstream disconnected, then search gives the same results.
3. Given a word in the title of an archived chat and in the name of a project, then both show, with the Archived mark on the chat.

## 4. Thread view

| Item | Specification | Source |
|---|---|---|
| Header | Chat title, the name of its local project when the chat is in one (section 13), the freshness line (section 11), the Export and links button and the chat menu of section 2. | `GPT-R`; `NEW` (freshness) |
| Export and links | A small icon button at the right of the header, before the chat menu, opens a menu with four entries: Copy as Markdown, Save as Markdown, Copy ChatGPT link, Copy app link. Copy as Markdown puts the Markdown of the whole chat on the clipboard. Save as Markdown downloads it as the file `<title>.md` (a character that a file name cannot hold becomes `-`; an empty title gives `chat-<id>.md`). The Markdown has the document form of `render_markdown`: a `#` heading with the title; a list with the id, the creation time and the update time; then, for each message, a `## user` or `## assistant` heading and its text. It holds the messages that the thread shows: the current branch of the server, with no reasoning block, tool row or hidden message. Mathematics stays as its stored TeX, a citation chip becomes a Markdown link `([site](url))` (row Citation markers), and an attachment becomes its name. A component tag of a reply (row ChatGPT components) is removed and its content kept. A partial chat gives the messages that the replica holds, with the line of the gap. Copy ChatGPT link copies `https://chatgpt.com/c/{id}`. Copy app link copies the address of the chat in this client: the client route `/c/{id}` (section 1) on the origin of the page. Each copy shows a short "Copied" message. A chat with no server id (a new chat before its first send is stored) has the four entries disabled with the reason "Not saved yet". Operation: `GET /api/export?id=` gives the Markdown; no backend request (rule L2). | `OW` `layout/Navbar/Menu.svelte` (Download with `saveAs`, Copy with `copyToClipboard`); `EXP` `markdown.py` (`render_markdown`); `NEW` (owner decision 2026-12-05: a small export of the whole chat as Markdown to the clipboard or a file, and copy of the ChatGPT link and of the app link) |
| Messages | The current branch of the server, from the root to `current_node`, in order (section 6). | `API` node; `OW` `chat/Messages.svelte` |
| User message | Text, attachments, and on hover: Copy message, Share prompt, See versions (when the message has versions, section 6), Edit message. Share prompt is `POST share/post` with `attachments_to_create` (`BUNDLE`, 2026-12-24); it is not observable live, because it makes a public post. | `API` (message toolbar, 2026-12-02); `OW` `Messages/UserMessage.svelte` |
| Assistant message | Rendered Markdown, reasoning block, tool rows, sources, attachments, and: Copy, Regenerate and the More actions of section 7. Controls are always visible on the last message and show on hover on the others. | `OW` `Messages/ResponseMessage.svelte` (`isLastMessage`); `GPT-R` ("Copy message") |
| Markdown | GitHub-flavoured Markdown. Code blocks have a language label, highlighting and a Copy control. | `OW` `Messages/Markdown.svelte`, `Messages/CodeBlock.svelte` |
| Mathematics | Inline and display mathematics render with MathJax, SVG output, in the Markdown pass: the `marked` extension `utils/marked/katex-extension.ts` makes one token for each formula, and `Markdown/KatexRenderer.svelte` renders the token. The fork renders there with `mathjax-full` in place of KaTeX, so `\(…\)` and `\[…\]` from ChatGPT render inline and as centred display. Two Markdown rules do not break a formula: a line of only `=` or `-` in display mathematics after a line of text is not a heading underline, and a `*` or `_` in a formula does not start or end emphasis. A diagram that a reply gives as an `<svg>` element, alone or in `<box align="center">`, shows as an image of that SVG, as on the page: the React attribute names become SVG names and `currentColor` takes the text colour of the reply. In a reply with a program, the SVG is the static SVG text of the `svg` subtree of the program's result, which the service runs (row ChatGPT components). A reply renders when it ends, not while it streams (section 10, Reply in progress). The references use KaTeX; the owner's global agent instructions make MathJax the only mathematics renderer. Versions and limits: [research.md](research.md#mathematics-with-mathjax). | `OW` `utils/marked/katex-extension.ts`, `Markdown/KatexRenderer.svelte` (MathJax in the fork); spike 2026-12-04; `API` (`model_dil_v2`, the page draws `svg` as an image, 2026-12-05) |
| Reasoning | Visible reasoning summaries (`thoughts`, `reasoning_recap`) show as one collapsed block with its title and duration. It opens on a click. | `API` content types and metadata; `OW` `common/Collapsible.svelte` (`reasoning`) |
| Sources | Citations of a message show as a list of sources below it: each source that a citation marker of the message names (row Citation markers), once, in the order of its first citation. | `API` metadata; `OW` `Citations.svelte` |
| Citation markers | A reply holds citation markers of four forms: a private-use marker, a `<Cite>` element, a lenticular marker `【…†…】` and the cited-span characters `U+E203`, `U+E204` and `U+E206` (`docs/chatgpt-backend-api.md`, Citation markers in message text). The service resolves each marker when it makes the shown body. A text that is the `matched_text` of a `content_references` entry of the message resolves to that entry, whatever its form (a private-use or a lenticular marker). A `<Cite>` element is a ChatGPT component, and its refs resolve as the row ChatGPT components gives. The service gives the interface each marker in one form: `U+E200` `cite` `U+E202` n `U+E202` m … `U+E201`, where n, m are the positions (from 1) of its sources in the source list of the message. The interface makes a citation token of that form only. It does not match the `[1]` form of Open WebUI, because replies hold text such as the interval `[0,1]`. A token shows as an inline chip: the `attribution` (site name) of its first source, and "+k" for the k other sources. Hover or click opens a card for each source with its title, site, date and snippet, previous and next controls, and a link that opens the source in a new tab. The sources of an entry are its `items` (types `grouped_webpages` and `grouped_webpages_model_predicted_fallback`) or the entry itself (type `webpage_extended`); the site name of a `Cite` item is its `source_label`. An entry of type `file` shows a chip with the file name and its pages, with no link. An entry of another type shows its `alt` as Markdown. An entry of type `hidden`, or with an empty `alt`, shows nothing. The service removes the cited-span characters and keeps the text between them as plain text: their `metadata.citations` entries carry no source, only `invalid_reason` "Unsupported, please upgrade". A private-use marker or a lenticular marker with `†` that is the `matched_text` of no entry, and a ref that does not resolve, show the chip "Source not stored"; its tooltip names the marker or the ref. No marker shows as raw text. Copy of a message gives each chip as the Markdown link `([site](url))`. | `API` (citation markers, read from the replica 2026-12-05); `OW` `utils/marked/citation-extension.ts`, `Markdown/SourceToken.svelte`; `GPT-D` 9237897 (a citation opens its source, a hover on the desktop previews it, and Sources lists all). That ChatGPT shows the site name in the chip is not observed: the page of a chat with a web search stayed empty in three loads on 2026-12-24, and the article does not describe the look |
| ChatGPT components | A reply of the newer models carries a component program, `metadata.model_dil_v2` (`docs/chatgpt-backend-api.md`, Reply components): layout, styled text, mathematics, diagrams, links, citations, charts and images, as the page shows them. Its text part is a Markdown form of the program with JSX-like tags, and that form cannot hold an element that the program builds with a loop or an expression. **Run.** For a reply with `model_dil_v2.code`, the service runs the program, as the page does, with no sandbox: the program comes from OpenAI and is trusted content (owner decision 2026-12-05). It runs it with `new Function` and stubs of `__dil.jsx`, `DIL.render`, `DIL.useConstants`, `DIL.useAppData`, `DIL.useState` and `DIL.useMemo` that build the element tree of the first render, with the `constants` and the `appData` of the message; an element whose type is a function of the program is the result of that function with its props. The service makes the shown text of the reply from the tree. Strings get the Markdown escapes of the program's `fallbackMarkdown`, and `{` is written `\{` so that text does not read as JavaScript, except a TeX span (`\(…\)`, `\[…\]` or `$$…$$`) in a string, which keeps its text with no escapes: some strings hold display formulas that the program leaves as text; `text` with no props, `bold`, `italic` and `code` take their Markdown form, and `math` gives `\(…\)`, or `\[…\]` with `block`. The `svg` subtree gives static SVG text (row Mathematics). The k-th client widget (`__chatgptClientDefinedWidget`: `Chart`, `CodeBlock`, `WritingBlock`) gives the k-th widget tag of the text part, because the program holds only a placeholder for it. Every other element gives a tag of the text-part form, `<name prop={JSON}>` with its children inside, one block on each line, or `<name prop={JSON}/>` with no children; a prop that is a function gives a handler id, `onClick={"h3"}`, and the service keeps the functions of the last run of the reply. A capitalized element gets the `state` of the component result whose key is its `__resolutionId`, as a `state` prop; a `Link` or an `Entity` with no children gets its label as content, so that the export keeps the label. A program whose result is null gives an empty reply. When an element of the result other than `code` has strings that open a formula and do not close it (the program split one formula between elements, as when a line of `=` inside it reads as a heading underline), the shown text of the reply is its text part. A reply with no program shows its text part; a reply with a program uses its text part only for the widget tags. **Parse.** The interface reads the shown text with a `marked` block extension that makes one token for each tag of the vocabulary below that starts a line, up to its matching close tag or its `/>`, on the model of the `details` tokenizer of the fork (`utils/marked/extension.ts`: the matching close tag, then `blockTokens` of the content); an inline extension does the same for a tag inside a line. The content, with its common indentation removed, goes through the same Markdown pass, mathematics included (row Mathematics). A tag in a code block or in inline code stays code. Attribute values: `"text"`, `{number}`, `{true}`, a bare name (true), `{[…]}` and `{{…}}` as JSON, ``{String.raw`…`}`` as TeX. In the text part of a reply with no program, a tag that holds JavaScript (an `onClick`, another `{…}` value or child, a `{#each …}` or `{#if …}` block) shows as the collapsed block of the row Unknown content, with the text of the tag. **Layout**, as the page's implementation: `box`, `col`, `grid-item` and `card` are flex columns, and `row`, or `box` with `direction="row"`, is a flex row. `gap` and `padding` n are n × 0.25 rem, and a string is a CSS length; `align`, `justify` (`between` is space-between), `wrap`, `flex`, `clip`, `width`, `height`, `minWidth` are CSS, and `size` sets both `width` and `height`. `radius` takes the radius of that name of the fork; `background` and `border` take the colour of that token of the fork (`surface-secondary` is the secondary surface). A `card` is a column with the elevated surface, a 1 px border, 1 rem padding and radius `xl`. `grid` has `columns` n equal columns (`repeat(n, minmax(0, 1fr))`); with no `gap`, the row gap is 1 rem and the column gap 0.75 rem. **Text.** `text` is a paragraph, or a span with `inline`; `title` is a semibold heading, `h4` for `size="sm"`, `h3` for `md` (the default), `h2` for `lg`, `h1` for `xl` and `2xl`; `caption` is a small secondary span. `color` `default`, `secondary`, `tertiary`, `success`, `warning` and `danger` take the text, muted, faint, green, amber and red text colours of the fork; `size`, `weight`, `textAlign`, `tabularNums` and `preserveWhitespace` are CSS. `badge` is a pill of medium weight in its `color`; `divider` is a rule (`color="subtle"`: the light border colour); `spacer` takes the free space of its row. `icon` is the Lucide icon whose name or alias is its `name`, `size` `xs` 12, `sm` 14, `md` 16 (the default), `lg` 18, `xl` 20, `2xl` 24 px, in its `color`, in the line with `inline`; a name with no icon shows nothing, as on the page. `table`, `table-row` and `table-cell` (`header`, `align`, `width`) are a table, `list` and `list-item` a list, `math` a formula, display with `block` (row Mathematics), `CodeBlock` a code block of its `language` (row Markdown), `WritingBlock` a block quote of its Markdown. `popover` shows its `popover-trigger`; a click on the trigger opens the `popover-content` below it. `blockquote` is a block quote; `image` is the image of its `src` with its `alt`, `fit`, `radius`, `width` and `height`, or a link with its `alt` when the `src` is on another host; `button` is a button with its `label` or content, `pressable` its content, and `checkbox` a checkbox with its `label`, checked by `checked` or `defaultChecked`. As on the page, a click on a `button` or a `pressable`, or a change of a `checkbox`, runs its handler: the interface sends the handler id (`POST /api/component`), the service calls the function of the last run, which changes the `DIL.useState` state of the reply, runs the program again with that state, and answers the new shown text, which replaces the reply. The state lives in the service run and is not stored: a new start of the service or a reload of the chat shows the first render again. Whether a toggled control of the page keeps its state after a reload is not observable without a stored reply that has one. The scripts give the renderer a `persistState` store, and in the one caller that was read the store is in memory only (`BUNDLE`, 2026-12-24). `svg`, alone or in a `box`: row Mathematics. **Parts with data.** `Cite`: a citation chip (row Citation markers); the service gives it in the private-use form of that row, not as a tag. In a reply with a program, the sources of a `Cite` element are the `items` of the component result whose key is its `__resolutionId`, one for each ref. In a reply with no program, the service resolves each ref of a `<Cite>` tag to the `search_result_groups` entry whose `ref_id` is the ref, first in the reply itself, then in the messages of its turn from the reply back to the user message before it. A ref is not looked up in other turns, because there one id can name another URL. `Link`: a link with its content, else the `title` of its result or of the tag, else its `url`; it opens in a new tab, and on hover a popover shows the site icon, the `url` cut to 40 characters and a Copy URL button. `Entity`: the `value` of its result with a dotted underline. An `Entity` with no result shows nothing. `Chart`: a Chart.js chart of its `chartType` (`line` or `bar`): x labels from `xKey`, one data set for each `series` entry with its `label` and its `valueSuffix` on the values, the y axis from `yAxisMin`, and `meta.title` in bold and `meta.description` in the secondary colour above it. The drawing is 324 px high. The y axis has at most five ticks, 14 px, grey (`#666666`); the x labels are 14 px in the text colour. The grid has horizontal lines only, dashed 3 3, at 5% opacity; no axis line shows. A bar is at most 120 px wide, with four round corners of 8 px and a light vertical gradient, and gets slightly darker on hover. The series colours are colours of the fork. On hover, a small dark box shows the x label in bold, then for each series a dot of its colour, its label and its value. One series has no legend; two or more have a legend below the drawing, a dot and the label for each. `AsyncImage`: a link to the image of its component result (`images[0].content_url`), which shows an image icon and the title of the image and opens the image in a new tab, in a frame (radius `xl`) of the `frame_aspect_ratio` and `frame_max_width` of the result, else of the `aspectRatio` and `maxWidth` of the tag. The address is on another host, and the page loads nothing from another host, so the image itself does not show. A tag with no result or no image (a reply with no program) shows the frame with the tertiary surface and the `image-square` icon, labelled "Image unavailable". `DisplayAutomation`: a card in one row, at least 70 px high, with the tertiary surface, no border, radius `2xl`, 12 px padding and 10 px gap: a black tile of 40 px (radius `lg`) with a clock icon of 24 px, the `title` of its result in medium weight with the `schedule_label` in the secondary colour below it, and at the end a bordered button with the `open_label` that opens the `url` in a new tab. The emoji, the prompt and the status do not show. `MemoryCite` shows nothing. No tag of the vocabulary shows as raw text. Why the program runs and the libraries: [research.md](research.md#decisions), ChatGPT components. | `NEW` (owner decision 2026-12-05: the program is trusted content from OpenAI; the app runs it and renders its result, with no sandbox); `API` (`model_dil_v2` and the text part; the page scripts `656837` (the props of each component), `259288` (the component registry and `link`, `badge`, `spacer`, `table-cell`, `popover`, `blockquote`, `image`, `button`, `checkbox`, `math`, `svg`), `320514` (`box`, `row`, `col`, `grid-item`, `card`, `grid`, `text`, `title`, `caption`, `divider`, `icon`) and `408642` (the component sources of `Link`, `Entity`, `AsyncImage`, `MemoryCite`), read 2026-12-05); `OW` `utils/marked/extension.ts`; `LIVE` (2026-12-24, dark theme, content width 392 px: the look of `DisplayAutomation` and of a bar `Chart` with one series); `BUNDLE` (script `99108`, 2026-12-24: a `Chart` with two series and a line `Chart`; neither was seen on the live page, because no stored reply that was opened has one, so the legend of two series is a choice of the fork); FR-003 (visible structured response data) |
| Images and files | Images show inline. Files show as chips with name and type. Content shows from the replica. Content that the replica does not hold shows as a placeholder with name and type; one owner click, or bounded hydration (rule L5), fetches it once (one `files/download` or `estuary/content` read) and stores the bytes. Opening a chat makes no file request. An expiring address is not stored. A click on a stored file downloads it through `GET /api/attachment`. | `API` (`image_asset_pointer`, page-side file reads); `OW` `common/Image.svelte`, `common/FileItem.svelte`; [data-model.md](data-model.md) (Attachment) |
| Hidden messages | System messages, context messages and messages with the hidden flag do not show. | `API` (`is_visually_hidden_from_conversation`, context content types) |
| Unknown content | A content type with no renderer shows as a collapsed block that names the type and holds its JSON text. Its data stays in the replica. | `EXP` `markdown.py` `content_text` (a part that is not text shows as a JSON block); FR-003 |
| Scroll | The view opens at the end of the branch. It follows the progress row of a streaming reply (section 10), and the reply when it renders, until the owner scrolls up. A control returns to the end. `Ctrl/Cmd+Shift+Up` and `Down` go to the start and end. | `OW` `autoScroll` and `scrollToBottom` (`chat/MessageInput.svelte`); `LC` key |
| Long chat | The view shows the last messages and adds the messages before them in steps when it scrolls to its start. | `OW` `chat/Messages.svelte` (`messagesCount`) |
| Copy keys | `Ctrl/Cmd+Shift+C` copies the last reply. `Ctrl/Cmd+Shift+;` copies the last code block. | `OW`; `GPT-D` |

**States**

| State | Display |
|---|---|
| Empty (new chat) | The composer and a short heading. No suggestions. |
| Absent | The chat is not in the replica: a hydration line with the request that is in progress. No empty transcript shows. |
| Partial | Known messages show; a line marks where content is missing. |
| Stale | Content shows at once with the freshness line of section 11. Opening the chat makes no request (rule L2). Refresh starts one body read. |
| Streaming | The reply shows the progress row of section 10 (Reply in progress) in place of its text. Stop replaces Send in the composer; section 10 gives its effect. |
| Inaccessible | The cached copy stays readable and is marked. The statuses of the refusal are `404` `conversation_deleted` and `404` `conversation_inaccessible`, both with `can_retry: false` (`API`, LIVE), `413` `conversation_length_exceeds_limit` (`API`) and `423` for a locked chat (`BUNDLE`, 2026-12-24). |
| Removed | The cached copy stays readable and is marked. |
| Rate-limited | "The server limits full reads until HH:MM. This copy is from HH:MM." The next attempt follows rule L6. After HH:MM the line says that it is not known whether the limit has ended, until a read shows it. |
| Too long | The body read answered 413 with `conversation_length_exceeds_limit`, or a send stream carried `conversation_too_large`: the line says so and that no new message can be sent to it. |

Sources for the states: `GPT-R` (history load error, "Message delivery timed out", `conversation_too_large`), `API` rate limit 1 and archive notes, `NEW` for the cached-copy lines.

**Acceptance**

1. Given a cached chat, when it is selected, then its last message shows with zero backend requests and the freshness line gives the time of the last body read.
2. Given chats A and B, when the owner selects A, B, A quickly, then only A shows and a late answer for B changes nothing in view.
3. Given a body read that returns HTTP 429, then the cached copy stays and the line gives the retry time.
4. Given a message with display mathematics, a code block and a table, then all three render.
5. Given a cached chat with an image that the replica does not hold, when the chat opens, then a placeholder shows and the request log shows zero backend requests.
6. Given a reply with an SVG diagram in a box, display mathematics with a line of only `=` after a line of text, and bold text with formulas that hold `*`, then the diagram shows as an image with the SVG attribute names, and each formula renders with no heading and no TeX source in view.
7. Given a reply with a `<Cite refs={[…]}/>` element of two refs that resolve in its turn, a private-use `cite` marker, a lenticular marker of a `webpage_extended` entry, a `hidden` marker, a span between `U+E203` and `U+E204` followed by `U+E206`, a ref that does not resolve and the text `[0,1]`, then the reply shows a chip with a site name and "+1", a chip for the private-use marker, a chip for the lenticular marker, nothing for the hidden marker, the text of the span with no mark, the chip "Source not stored", the text `[0,1]`, and no `<Cite`, `【` or private-use character.
8. Given a cached chat, when the owner uses the four entries of Export and links, then the clipboard holds the Markdown of the chat, then its ChatGPT link, then its app link; the downloaded file `<title>.md` equals the copied Markdown; and the request log shows zero backend requests.
9. Given a reply with a component program that builds a `card` holding a `grid columns={2}` of two `grid-item` cells with a `caption`, a `title size="2xl"` and inline and display mathematics, a `row` with an `icon`, a `badge` and a `spacer`, an `svg` diagram whose elements a `.map` loop makes, a `Link` with `url` and `title` and no content, a `Chart` client widget of type `line`, an `AsyncImage` and a `Cite` with their component results, and a `button` with an `onClick`, then the reply shows the card with two columns and each formula rendered, the row with the icon and the pill, the diagram with every element of the loop, the link with its title, a line chart with the series label, the image frame with its link, a chip with the `source_label` of the item, the button with its label, which shows the toggled content of the program when clicked, and no tag, no TeX source and no indented Markdown as raw text. Given a reply with no program whose text part holds a `<box>` with mathematics, a `<box>` inside a code block and a `button` with an `onClick`, then the box renders with its formula, the code block shows its `<box>` text, and the button tag is in a collapsed Unknown content block.

## 5. Tool-call rows

| Item | Specification | Source |
|---|---|---|
| Row | One line for each tool call: tool name, state and duration. Calls that follow each other stack in one group. | `GPT-R` (tool blocks, "Open tool call list"); `OW` `common/ToolCallDisplay.svelte`, `Markdown/ConsecutiveDetailsGroup.svelte` |
| Details | A click opens the arguments and the result. Large values are cut with a control that shows all. | `OW` `common/ToolCallDisplay.svelte` |
| Content | Tool name from the recipient of the call message; arguments from the call; result from the tool message. | `API` message (`recipient`, `author.name`, `code`, `execution_output`) |
| Calls to this app | For a call that this app executed, the row shows the recorded arguments, result, outcome and changed files from the recorder, not only the text that the backend stores. | `GPT-R` (extension tool rows); `src/main/session/recorder.ts` |
| States | running, requires-action, complete, incomplete with the reason. | `OW` `common/ToolCallDisplay.svelte` (the `status` values `pending`, `completed`, `failed`, `incomplete`, `rejected` and the `done` attribute give `needsApproval`, `needsInput`, `isExecuting`, `isDone`, `isError`) |
| Permission | A call that waits for permission shows a card in the thread with the options that the backend supplies. The chat state becomes "needs input". | `CCD` (permission cards); `OW` `common/ToolCallDisplay.svelte` (`needsApproval`: Approve and Reject), `Markdown/MarkdownTokens.svelte` (`resolveChatMessageToolCall`); `BUNDLE` (protocol, 2026-12-24: the answer is a send with a `tool` message and `metadata.jit_plugin_data.from_client`, options `allow`, `always_allow`, `deny`); `LIVE`, 2026-12-24: a write call of the GitHub connector ran with no card, so the card itself is not observed on this account |

**Acceptance**

1. Given a chat with a tool call and its result, then one row shows the tool name and state, and a click shows arguments and result.
2. Given a call that this app executed, then the row agrees with the recorder entry for that call.

## 6. Versions of a message

The thread shows the current branch of the server (`current_node`). The
Versions dialog of a user message changes no selection: moving between
versions sends no request, and after a reload the server branch is the same
(`API`, versions, observed 2026-12-02). The row Versions of a reply gives the
selection of one of several responses. The page itself has the buttons "Previous
response" and "Next response" with a count in its scripts (`BUNDLE`, 2026-12-24). The live page of
2026-12-24 did not show them for a prompt with two replies: it showed "See versions" on the user
message, with the earlier reply in the Versions dialog (`LIVE`).

| Item | Specification | Source |
|---|---|---|
| Thread | The thread shows the branch from the root to the server `current_node`. | `API` (node, `current_node`; versions, 2026-12-02) |
| See versions | A user message that has siblings has See versions in its toolbar. It opens the Versions dialog. The dialog content comes from the replica graph, which holds every branch, so it makes no backend request (rule L2). The page reads `conversations/{id}/versions` instead, because it loads only the last 10 turns. | `API` (versions, 2026-12-02) |
| Versions dialog | Previous version and Next version controls, a label ("Version n" or "Current version") and the user message with its reply. "Return to current version" goes back to the current version. On a version that is not current, "Branch in new chat" (section 7). Moving between versions changes no state in the replica or on the server. | `API` (versions dialog, 2026-12-02) |
| Versions of a reply | A reply that Regenerate made has siblings. The thread shows the reply on the server branch. Choosing a sibling sends `POST /api/operation` (select) with the newest node below it; the service sends `PATCH conversation/{id}` with `current_node_id` and shows the sibling when a read of the chat has it as the current node. The scripts of the page have the controls "Previous response" and "Next response" at the reply, and a click sends the same `PATCH` (`BUNDLE`, 2026-12-24). The live page did not show them; its user message has See versions (`LIVE`, 2026-12-24). | `API` (`message_type: variant`); `BUNDLE` and `API` (selection, 2026-12-04) |
| New versions | Edit and Regenerate make a sibling. The send makes it the current branch on the server, and the thread shows it after the body read of rule L3, cause `localOperationEnd`. | `CL` (edit makes a version); `API` (`message_type: variant`) |

**Acceptance**

1. Given a chat with a fork in the export library, then the fork message has See versions, and the dialog shows the other version with zero backend requests.
2. Given a move to another version in the dialog and a restart, then the thread shows the current branch of the server, and the request log shows no write.

## 7. Message actions: edit, regenerate, stop, copy, more

| Control | Behaviour | Operation | Source |
|---|---|---|---|
| Edit | "Edit message" makes the user message an inline field that holds its text, with Cancel and Send. Escape cancels and returns focus to the composer. Send makes a sibling of that message and starts a reply. The page itself now replaces its last message in place (`LIVE`, 2026-12-24); this client keeps the sibling. | `POST /api/send` (edit): one send request (live, T018, 2026-12-04); then section 10. Opening the field sends `f/conversation/prepare` on the page. | `API` (UI, 2026-12-02); `OW` `Messages/UserMessage.svelte` (edit field) |
| Regenerate | "Retry" in More actions of a reply (`API`, UI 2026-12-02). Makes a sibling of the reply and streams it. | `POST /api/send` (regenerate): one send request (live, T018, 2026-12-04); then section 10 | `OW` `Messages/ResponseMessage.svelte` (Regenerate) |
| Stop | Stop takes the place of Send while this chat streams. Escape in the composer does the same. The reply keeps the text that arrived and is marked as stopped. | `POST /api/operation` (stop), one request of `stop_conversation` (`API`, 2026-12-04); then section 10 | `GPT-R` ("Stop streaming"); `OW` `chat/MessageInput.svelte` (`stopResponse`, Escape); `API` (`finish_details: interrupted`) |
| Copy | Copies the Markdown of the message. | none | `GPT-R`; `OW` `Messages/ResponseMessage.svelte` (Copy) |
| Read aloud | "Read aloud" in the actions of an assistant message reads it aloud. | `POST /api/operation` (read aloud); the page sends `GET synthesize` with `conversation_id`, `message_id` and `format=aac`, which answers `audio/aac` (LIVE, 2026-12-24) | `API` (UI, 2026-12-02; request, 2026-12-24) |
| Branch in new chat | In the Versions dialog on a version that is not current, and in More actions of a reply. Makes a new chat that holds the branch up to that message, and opens it. An unsaved temporary chat does not have it: More actions of a reply there has only the time and Retry (`API`, UI 2026-12-24). | The first send of the new chat: `POST /api/send` with `branchFrom`, one send request with the branching fields of the page (live, T018, 2026-12-04). The new chat enters the replica by rule L3, cause `absentOrNotComplete`. | `API` (new branch, 2026-12-02); `GPT-D` 6825453 (release note 2025-09-03) |

Edit, Regenerate and Send are disabled, with the reason, while a send
operation of the same chat is not at rest (`TLA`
[machines/SendOperation.tla](machines/SendOperation.tla), every state outside
`Rest`), and while sending is blocked (section 11).

**Acceptance**

1. Given an edit of the first user message, then the new reply streams, the message has See versions with two versions, and the server record has both branches.
2. Given Stop during a stream, then the stream ends, the partial text stays, and the server record shows the interrupted reply.

## 8. Composer

| Item | Specification | Operation | Source |
|---|---|---|---|
| Field | A text field that grows with its content. It has focus when a chat opens and when a reply starts. `Shift+Esc` gives it focus. | none | `OW` `chat/MessageInput.svelte` and key; `LC` key |
| Send | Enter sends. Shift+Enter makes a new line. A setting changes the send key to Ctrl/Cmd+Enter. | `POST /api/send`; none for an empty field. The service makes the observed sequence of the page: `sentinel/chat-requirements/prepare` and `finalize`, `conversation/init`, `f/conversation/prepare`, then one `f/conversation` request with `action: "next"`. `conversation/init` is the evidence for "Sending blocked" (`blocked_features`) and gives `limits_progress`. | `OW` `ctrlEnterToSend`; `API` (before a send, the send request, rate limit 2) |
| During a reply | The field stays usable. Enter does not send while this chat has a reply in progress. | none | `GPT-R` (the composer refuses a message during a turn). `OW` puts such a message in a queue (`enableMessageQueue`); ChatGPT is correct. |
| Draft | Text and attachments that are not sent are saved for each chat and for the new chat. They return after a chat switch, a reload and a service restart. A send removes the draft. The draft of an unsaved temporary chat goes when the owner leaves the chat (row Temporary chat). | `POST /api/draft` | `LC` `drafts.ts`, `OW` (`getChatInputKey`, a key for each chat); `NEW` (kept in the replica across a restart; `OW` keeps drafts in `sessionStorage` only) |
| Attachments | Add by the entries Upload Files and Screenshot of the "+" menu of the composer bar, by paste and by drop on the composer. Each file is a chip with its name, a Remove control, and its state: waiting, uploading with progress, complete, error. A send waits for the uploads. An upload that fails keeps the message in the composer. | `POST /api/upload?name=` with the bytes and their type answers the attachment (`id`, `libraryFileId`, `name`, `mime`, `size`) or a refusal with its reason; the send carries the attachments. The service sends `POST files`, the upload of the bytes, and `POST files/process_upload_stream` (`PAGE` and `API`, 2026-12-04). | `OW` `chat/MessageInput.svelte` (`uploadFileHandler`, `onDrop`, `on:paste`, file `status`) |
| Model and effort | "Select ChatGPT model" in the composer bar shows the power of the next message as a slider with the five positions of the page: Instant, Medium, High, Extra High, Pro (arrow keys move it). Each position sends the `model` and `thinking_effort` of the `API` table. The model names come from `models` (`thinking_efforts`), because they change when ChatGPT replaces its models. The "Latest" list, a second view of the same control, has the `versions` of `models`; a chosen version gives the model and the effort of each position through its presets, and a position with no preset cannot be chosen. A version with no preset shows "not available yet". `Ctrl/Cmd+Shift+M` opens it. | `GET /api/account` (cached); no backend request to open it | `API` (power control, `models`; UI 2026-12-02); `OW` `chat/ModelSelector.svelte` and key; `LC` key |
| Tools | The entry Tools of the "+" menu lists the tools and connectors that the account permits for the chat, with their on and off state. | `GET /api/account` | `API` (`enabled_tools` of a model; `disabled_tool_ids` of the conversation body and `system_hints` of `conversation/init`, LIVE); `BUNDLE` (a chosen tool goes into `system_hints`, 2026-12-24). The request that changes the state of a tool is not observed: it changes a setting of the owner |
| Temporary chat | An icon button "Temporary chat" at the top right of the new chat (`API`, UI 2026-12-02), with the choice Personalized or Unpersonalized. A temporary chat is not in the history of the account unless the owner saves it; a Save control does that. It is available with GPTs. The server can keep it for up to 30 days. The replica keeps it only while it is the open chat: when the owner opens another chat or a new chat, the replica deletes its copy unless it was saved. | `POST /api/send` with `history_and_training_disabled: true` and the personalization choice (LIVE, 2026-12-05); Save: `POST /api/operation` with `selected_leaf_id`; the response is the saved `conversation_id` (LIVE, 2026-12-06) | `GPT-D` 8914046; `API` (temporary send and `404 conversation_inaccessible` on a body read, 2026-12-05); `NEW` (when the replica deletes its copy) |

**States**

| State | Display |
|---|---|
| Ready | Send is active when the field has text or a complete attachment. |
| Sending | The message shows in the thread with a pending mark. Its states follow section 10. |
| Sending blocked | `conversation/init` reports a send block until a time: Send is disabled and the composer gives the time. |
| Disabled with a reason | Offline, sign-in necessary or local connection lost: Send is disabled with the reason. The draft is kept. |
| Read-only with a reason | A chat that the server marks as read-only (`is_read_only`) or too long has no active composer and says why. |

Sources for the states: `API` rate limit 2 (the page removes Send), `API` (`is_read_only`), `GPT-R` (`conversation_too_large`).

**Acceptance**

1. Given text in the composer of chat A, when the owner opens B and returns to A, and after a service restart, then the text is in the composer of A.
2. Given a pasted image, then a chip shows its upload state and the send waits for it.
3. Given blocked sending, then Send is disabled and the time of release shows.
4. Given a change of the power control, then the send request carries the `model` and `thinking_effort` of that position.

## 9. Settings

One dialog, opened from the Settings button of the rail (section 1). The table has the groups in their order from top to bottom.

| Group | Controls | Operation | Source |
|---|---|---|---|
| General | Theme, send key. | `POST /api/view` | `OW` `InterfaceSettings` |
| Keyboard | The switch Enable Keyboard Shortcuts, the list of the shortcuts with their keys, and Reset Defaults. | None: the storage of the browser holds the keys | `OW` `chat/Settings/Shortcuts.svelte` |
| Data Controls | Import Chats, Export Chats, Archive All Chats, Delete All Chats and Manage Files, each "not available yet". | None | `OW` `chat/Settings/DataControls.svelte` |
| Archived chats | The list of section 2. | `GET /api/list` | `GPT-D` |
| Shared links | The links of section 15. | section 15 | `API` (UI, 2026-12-02) |
| Cache | Size and count of cached chats, and Clear with its scope (one chat, all chats, the activity log) and effect stated before the action. Clear removes local copies only. Operations that are not resolved and drafts are kept. | `POST /api/cache` | `NEW` (FR-006, FR-011) |
| Synchronize | Start a bounded synchronization of the list, a project or the open chat, with its request count. | `POST /api/sync` | `NEW` (FR-007) |
| Activity log | The log records of the open chat, of one operation or of one synchronization run (FR-016). | `GET /api/log`; no backend request | `NEW` (FR-016) |

**States**

| State | Display |
|---|---|
| Loading | Each group shows the values in the replica with the time of their last read. |
| Error | A read that fails keeps the last values and shows what failed and the next action. A Clear or Synchronize that fails says what was and was not done. |
| Offline or sign-in necessary | Cache and General stay usable. Synchronize is disabled with the reason. |

**Acceptance**

1. Given Clear for one chat, then the local copy is removed, the remote chat is unchanged, and the dialog said so before the action.

## 10. Message delivery states

A sent message shows the state of its send operation (FR-008). Send, edit and
regenerate are send operations. The states, the evidence of each transition,
the display text and the controls of each state, and the recovery are
[machines/SendOperation.tla](machines/SendOperation.tla) (`TLA`). The module
records the observed page behavior (`API`, send failures, 2026-12-02) in
`Evidence`. Feature 012 governs recovery from the retained operation receipt. TLC checks
that no `f/conversation` request follows a failure without a Retry of the
owner, and that every operation comes to rest. The `.cfg` file checks the
model with small bounds; the bounds of the page are those of rule L8. The
Retry constants of the model hold what the page does. `RetryAfterNotSentObserved` is `FALSE`: the page's
Retry after a first send that did not leave sends nothing (`API`, 2026-12-04).
`RetryAfterRecoveryEndedObserved` is `TRUE`: that Retry sends the variant of the next
table (`LIVE`, 2026-12-24).

The requests of the recovery, and the items outside the module:

| Item | Specification | Source |
|---|---|---|
| Resume request | `POST f/conversation/resume` with the conversation id and the last admitted event cursor as `offset`, including after restart. Use zero only if no event was admitted. Restart preserves the remaining L8 attempts. An empty response consumes an attempt without advancing the cursor. | `API` (send failures, 2026-12-02); `BUNDLE` |
| Polling round | The reads and the bounds of rule L8. The partial reply grows with each round. | `API` (send failures, 2026-12-02) |
| Retry request | After a refused send: `f/conversation` with `action: "variant"`, `regeneration_source: "error_retry"` and the failed user message as parent. After the end of recovery of a message that the server has, the page sends the same variant with no other read (`LIVE`, 2026-12-24). Its scripts also have a read of `conversation/{id}/messages/{id}/existence` for an uncertain delivery: for `present` it sends `action: "variant"`, for `absent` the original message again (`BUNDLE`, 2026-12-24). After a first send that did not leave, the page's Retry sends nothing (`API`, 2026-12-04). After a send that did not leave, the composer keeps the text, so Send sends it as a new operation. | `API` (intercepted, 2026-12-02) |
| Newest failure | Only the newest failed message of a chat keeps its row and Retry. | `API` |
| Reply in progress | While a reply streams, the reply shows a progress row in place of its text: a spinner, the count of words received so far and a count-up timer from the send. No partial text, Markdown or mathematics shows. When the operation comes to rest (a stored reply, a stop, an error or the end of recovery), the text that arrived renders once. A percentage or a progress bar shows only when an observed stream field gives the expected length of the reply; no such field is observed, so the row has a spinner. | `NEW` (owner decision 2026-12-05: a streamed partial render is not required; the partial render of a long reply with TeX moved sections and showed garbled formulas until the end) |
| Error in a stream | An error inside the stream shows on the reply with its typed code and text. The partial text stays. | `API` writes (`error_code`); `OW` `Messages/Error.svelte` |
| Reconnect after an interface reload | The interface shows the progress row of the reply, with the words that arrived, and continues from the local event sequence. It makes no new send and no backend request. | `LOCAL` `GET /api/events`; `OW` `chat/Chat.svelte`: when a chat opens it joins the room of the chat (`syncChatRoom`) and reads the active tasks (`getTaskIdsByChatId`); `chatEventHandler` applies the socket events to the open reply |

**Acceptance**

1. Given a stream that drops during a reply, then the message shows "Connection interrupted. Waiting for the complete answer", the request log shows `f/conversation/resume` with the offset, and the reply continues to its end with no new send.
2. Restart after admitting events. Verify that the first resume request uses the nonzero cursor recorded before restart and the same operation budget. No second send occurs. If resume fails definitively or runs out of attempts, only an ordinary send may poll for its exact stored reply.
3. Given a response with a status other than 200, then the message shows the response's text and Retry, and no send is repeated until the owner clicks Retry.
4. For an accepted Temporary Chat, test explicit resume rejection and exhausted attempts separately. Each shows confirmed delivery, interrupted observation and an unavailable final answer with the actual reason and last safe diagnostic. Neither reports a timeout, reads history or resends. Only an ordinary reconciliation timeout shows the elapsed limit and last read or history hold. Retry stays disabled until supported.
5. Given a connection failure before `f/conversation` leaves, then the message shows "No response from ChatGPT. Check your connection." and the composer keeps the text.
6. Given a reply with headings and mathematics that streams, then until its end the reply shows only the spinner, a word count that grows and a timer, and at its end the whole reply renders once, equal to the render of the stored reply.

## 11. Chat state, freshness, offline and limits

**Chat state marks** show on the chat row and in the thread header. The
marks, the evidence of each and the change of the Unread mark are
[machines/ChatMark.tla](machines/ChatMark.tla) (`TLA`): `Shown` gives the marks
of a chat and `MarkMeaning` gives the text and the source of each. TLC checks
that the server flag alone never gives Running, and that Unread comes only
from the end of a reply of this client while the chat is not in view.

**Freshness line** in the thread header: `FreshnessLine` of the record's
state in [machines/CachedRecord.tla](machines/CachedRecord.tla) (`TLA`). For a
stale record a Refresh control starts one body read (rule L3, cause `ownerRefresh`).
While `Warning` of [machines/SyncCheck.tla](machines/SyncCheck.tla) holds, the line of a
verified record adds `FreshnessNote`.

**Banners** above the thread view, one at a time: `Banner` of
[machines/Upstream.tla](machines/Upstream.tla) (`TLA`) selects the banner and
`BannerText` gives its text and source.

**Acceptance**

1. Given a reply that ends in chat B while chat A is open, then the row of B shows Unread, and opening B clears it.
2. Given a chat whose server flag says streaming with no local operation, then the mark is "running not confirmed" and the chat is not in the Activity view.
3. Given upstream disconnected, then the Offline banner shows, cached chats open and Send is disabled with the reason.

## 12. Activity view

| Item | Specification | Operation | Source |
|---|---|---|---|
| Contents | Chats that are Running (local evidence only), Need input or are Unread, across all projects, newest first. Each row has the title, project, state mark and time. A chat with only "running not confirmed" is not listed. | `GET /api/list` and `GET /api/events`; no backend request | `CDX` Activity view (unread, running, waiting for a response) |
| Controls | A click opens the chat. "Mark all as read" clears the unread marks. Both change local state only; no backend request. | `GET /api/chat` by rule L2; `POST /api/view` | `CDX` |
| Operations | Rows with a failed send have its Retry (section 10). | section 10 | section 10 |
| Notification | When a reply ends in a chat that is not in view, the browser shows a notification, if the owner permitted notifications. The notification of a temporary chat holds no title and no message text. | none | `CCD` (notification when a session ends out of view) |

**States**

| State | Display |
|---|---|
| Empty | One line: no chat is running, waits for input or is unread. The count on the sidebar button is absent. |
| Local connection lost | The rows of the last known state show with the banner of section 11; marks do not change until the connection returns. |
| Offline or rate-limited | Rows stay. |

**Acceptance**

1. Given two chats that stream at the same time, then both show as Running, and each moves to Unread when its reply ends out of view.

## 13. Projects and many chats at a time

Projects are local (owner decision 2026-12-05). The client keeps its own tree
of projects and sub-projects, and the place of each chat in it. A change of the
tree or of a place is saved in the replica, makes no backend request and has no
limit. The projects of ChatGPT and the project of each chat on ChatGPT stay in
the replica as observed data and do not show ([data-model.md](data-model.md)).
They give the first tree (row Seed), and the place of a chat that the replica
gets for the first time.

| Item | Specification | Operation | Source |
|---|---|---|---|
| Project list | The top-level local projects in the sidebar, each with its folder icon, in their manual order; pinned projects are in Pinned (section 2). A project row opens and closes in place: first its sub-projects, then its chats. A sub-project has the same row, menu and controls, indented one step. | `GET /api/projects` | `GPT-D` 6825453 (2026-06-18); `CDX` projects; `API` project sidebar (the list); `OW` `Sidebar/RecursiveFolder.svelte` (nested folders) |
| Seed | When the account partition has no local tree and never had one, the service makes one top-level local project for each ChatGPT project in the replica, in name order, with its name and a link to it, and puts in it each chat whose ChatGPT project it is. After that: a ChatGPT project that the replica gets for the first time gets a new top-level local project with a link to it, at the end of the top level; a chat that the replica gets for the first time goes into the local project with a link to its ChatGPT project, or into no project when there is no such local project. A change of the ChatGPT project of a chat that the replica already holds, by any client, changes the observed data only; the chat keeps its local place. A deleted local project does not come back. | No request: the service applies the rule when it stores a list read or a body read | `NEW` (owner decision 2026-12-05: projects are local, and the projects of ChatGPT may stay known); the seed rule: [research.md](research.md), Decisions |
| Project chats | The chats of the project, with the same row and menu as section 2, in the order of the Chat sidebar options (Last updated, or Manual order). A "New chat" control in the project starts a chat; the chat goes into that local project when its first send is stored. The first send carries the ChatGPT project that is linked to the local project or to its nearest ancestor with a link; with no link it carries no project. | `GET /api/project`; the first send has `gizmo_id`, `conversation_mode` `{kind: "gizmo_interaction", gizmo_id}` and the header `chatgpt-project-id` (stopped send, 2026-12-24) | `CDX`; `API` project conversations |
| New project | "New project" in the Projects heading makes a top-level project. "New sub-project" in the project menu makes a project inside that project. Each opens a name field; Enter saves, Escape cancels. | `POST /api/organize` (project new); no backend request | `OW` `Sidebar/RecursiveFolder.svelte` (`createSubFolderHandler`), `Sidebar/Folders/FolderModal.svelte` |
| Project menu | "Project actions" on the project row: New sub-project, Project settings (section 15), Pin project or Unpin project (a local pin, section 2), Share project, Rename project, Project home, Delete project. Rename project opens a dialog "Rename project" with the name field selected, and Cancel and Save; Save renames the local project only. Delete project opens a dialog that says that its sub-projects and chats move to its parent (to the top level and to Recents for a top-level project) and that no chat is deleted; Delete removes the local project only. Project settings and Share project act on the linked ChatGPT project; a project with no link has them disabled with the reason "Not a ChatGPT project". | `POST /api/organize` (project rename, project delete); no backend request. Project settings: section 15. Share project is `POST projects/share` (`BUNDLE`, 2026-12-24); it is not observable live, because it shares the project. Project home has no request of its own (`BUNDLE`, 2026-12-24): a project opens at `/g/{project id}/project` (LIVE). | `API` project menu (2026-12-02); `CDX`; `NEW` (owner decision 2026-12-05: projects are local) |
| Move and reorder | A drag of a project onto the middle of a project row puts it inside that project; onto the upper or lower quarter of a row it puts it before or after that row, in the same parent. A drag of a chat row, or of the marked rows, onto a project row puts the chats in that project; onto the Recents heading it takes them out of every project. With the sort Manual order, a drag between two rows of one list puts the row there. Move to project of the chat menu lists the local tree, without the project of the chat; Remove from project takes the chat out of its project. A drop of a project onto itself or onto one of its sub-projects is refused: the row shows no drop mark, and the tree does not change. | `POST /api/organize` (project move, chat place); no backend request | `OW` `Sidebar/RecursiveFolder.svelte` (`getDropPosition`, `onDrop`, `onItemMove`), `common/DragGhost.svelte`; `API` menu table (Move to project, Remove from project; the menu does not list the current project) |
| Group and sort | The Chat sidebar options of section 2 (Recents). | `POST /api/view` | section 2 |
| Chats in parallel | Each chat has its own composer state, draft and stream. A send in one chat does not block another chat. The service takes the streams when no interface is open. | `POST /api/send` for each chat; `GET /api/events` | `CDX`, `CCD` (parallel sessions); plan Phase 2 |
| Switch | A click in the sidebar or the Activity view. The selected chat is restored after a reload. | `POST /api/view`; `GET /api/chat` by rule L2 | `CCD` |

**States**

| State | Display |
|---|---|
| Empty | No local project: the heading and the New project control. A project with no sub-project and no chat shows one line that says so. |
| Loading | Projects in the replica show at once. A project with a link whose ChatGPT chat list is not yet read shows a progress line when it opens. |
| Partial | A project with a link whose ChatGPT chat list is read in part says at its end that more chats are not yet read. |
| Complete, offline, rate-limited | As in section 2. A change of the tree or of a place shows at once, has no pending state, and stays available while upstream is offline or limited. |

**Acceptance**

1. Given a chat that the replica holds, moved to another ChatGPT project from another session, when the move does not change the index hash of the chat, then after synchronization the replica holds its new ChatGPT project with no body read (rule L3: a change of membership alone is not change evidence), and the chat keeps its local place. On ChatGPT a move and a removal both change `update_time` (LIVE, 2026-12-24), so the index hash changes too; the rule still holds for a change that leaves it as it was.
2. Given a send in chat A, when the owner sends in chat B before the reply of A ends, then both replies stream and each lands in its own chat.
3. Given a new project, a sub-project in it, a drag of three chats into the sub-project, a reorder of the sub-projects and a rename, then the request log shows zero backend requests, and the tree and the places are the same after a service restart.
4. Given a replica with ChatGPT projects and no local tree, when the service starts, then each ChatGPT project is a top-level local project with its chats, in name order. After the owner deletes one of them, its chats show in Recents, and a list check does not bring the project back.
5. Given a drag of a project onto one of its sub-projects, then no drop mark shows and the tree does not change.

### Organize view

A view over the whole window to browse and organize the chats. Its changes are
the changes of the tree and of the places above.

| Item | Specification | Operation | Source |
|---|---|---|---|
| Open and close | Organize in the sidebar (section 2) opens the view at the client route `/organize`. It covers the sidebar and the thread view. Close and Escape return to the chat that was open. | none | `OW` `layout/ChatsModal.svelte` (a dialog that lists every chat with search and sort); `NEW` (owner decision 2026-12-05: a full-screen tab or dialog) |
| Project tree | The left pane: "All chats", "No project", then the local tree with folder icons; each project opens and closes. New project, New sub-project, Rename project, Delete project and the drag rules of the row Move and reorder. A click on an entry selects it as the project filter. | `GET /api/projects`; `POST /api/organize` | `OW` `Sidebar/RecursiveFolder.svelte` |
| Chat table | The right pane: one row for each chat of the filters, with its chat icon, title, project path (for example `Work / Drafts`), creation date and last update. A click on a column header sorts by that column. A click selects a row; Ctrl+click and Shift+click mark many rows. A double click opens the chat and closes the view. A drag of the marked rows onto the tree puts them in that project (row Move and reorder). With a project selected and the sort Manual order, a drag between two rows puts the rows there. The menu of the marked rows has Move to project and Remove from project. | `GET /api/list` (every summary of the replica, in pages); `POST /api/organize` | `OW` `layout/ChatsModal.svelte` (rows, sort by title and by update time) |
| Filters | The project filter (the selected project and its sub-projects), Archived (Live chats, Archived chats, Both; Live chats first), and Pinned only. The filters and the search apply together. | In the page, on the summaries; no request | `NEW` (owner decision 2026-12-05: filters in the view); the set of filters: section 2 (Pinned, Archived chats) and [research.md](research.md), Decisions |
| Search | One field with a scope: Titles, My messages, Replies, or My messages and replies; Titles first. Titles: fuzzy search of the titles of the chats of the filters in the page with Fuse.js 7 (`keys: ['title']`, `threshold: 0.4`), best match first, at each key. The other scopes: fuzzy full-text search of the visible message text in the service with MiniSearch 7, after a pause of 500 ms. Each word of the query matches a word of the text at an edit distance of up to 0.2 of its length (`fuzzy: 0.2`), or as its start (`prefix: true`); the scope is the field of the search (`fields: ['user']`, `['assistant']`, or both). The service builds the index from the replica at the first content search of a service run and changes it with each stored body. Each result row has a fragment of the matched message, best score first; a double click opens the chat at that message. A chat whose text the replica does not hold is not in the content results, and a line gives how many chats of the filters have no text in the replica. | Titles: none. Contents: `GET /api/organize/search`; no backend request (rule L2) | Fuse.js (`krisk/Fuse`, Apache-2.0; a dependency of the fork, used in `OW` `chat/ModelSelector/Selector.svelte` with `threshold: 0.4`); MiniSearch (`lucaong/minisearch`, MIT); `LC` `SearchBar.tsx` (the pause); [research.md](research.md), Decisions |

**States**

| State | Display |
|---|---|
| Empty | The replica has no chat: one line that says so. A filter with no chat: one line that says so. |
| Index in progress | The first content search of a service run waits while the service builds the index: one line says so; title search works. |
| Searching | The rows of the last query stay until the new rows arrive. |
| No result | One line that says so. |
| Local connection lost | The rows of the last state stay with the banner of section 11; the controls that change the tree or a place are disabled with the reason. |
| Offline or rate-limited | The view, its search and its changes work as usual; they use no backend request. |

**Acceptance**

1. Given the Organize view, when the owner makes a project and a sub-project in it, drags two marked chats into the sub-project and drags the sub-project to the top level, then the sidebar shows the same tree and places, and the request log shows zero backend requests.
2. Given a query that is a title with one letter left out, then the scope Titles finds the chat.
3. Given a word of six letters that occurs only in a reply of chat A and only in a user message of chat B, then Replies finds A and not B, My messages finds B and not A, and My messages and replies finds both; the word with one letter changed gives the same results.
4. Given upstream disconnected, then the view, its two kinds of search and its changes work, with zero backend requests.

## 14. Keys

`Ctrl` is `Cmd` on macOS.

| Key | Action | Source |
|---|---|---|
| `Ctrl+Shift+O` | New chat | `OW`, `LC`, `LCPP` |
| `Ctrl+K` | Search | `GPT-D`, `OW`, `LCPP` |
| `Ctrl+Shift+S` | Open or collapse the sidebar | `OW`, `LC` |
| `Ctrl+Alt+U` | Open the Activity view | `CDX` |
| `Shift+Esc` | Focus the composer | `OW`, `LC` |
| `Enter`, `Shift+Enter` | Send, new line | `OW` `chat/MessageInput.svelte` |
| `Esc` | Stop the reply, cancel an edit, close a dialog | `OW` `chat/MessageInput.svelte` |
| `Ctrl+Shift+C` | Copy the last reply | `OW` |
| `Ctrl+Shift+;` | Copy the last code block | `GPT-D`, `OW` |
| `Ctrl+Shift+M` | Open the model control | `OW`, `LC` |
| `Ctrl+Shift+Up`, `Ctrl+Shift+Down` | Go to the start, the end of the chat | `LC` |
| `Ctrl+Shift+L` | Archive the open chat | `LC` |
| `Ctrl+Shift+Backspace` | Delete the open chat | `OW`, `LC` |
| `Ctrl+/` | Show this list | `GPT-D`, `OW` |

`CCD` switches sessions with `Ctrl+Tab`, `Ctrl+Shift+Tab` and makes a session
with `Ctrl+N`. The browser keeps these keys for its own tabs and windows, so
the client does not bind them. `Ctrl+Shift+O` and the sidebar do the same work.

**Acceptance**

1. Each key does its action in the browsers that the feature supports, and the shortcut list shows the same table.

## 15. Other ChatGPT features

These features are in scope because spec.md makes ChatGPT behaviour the
requirement where this document is silent. Each request has the mark that T013 gave it on 2026-12-24. A
`BUNDLE` path is read from the page's scripts; it is not a known request. Every read in this
table is cached in the replica, starts only on the trigger in the "Request
load" column, and stays outside the history-detail budget unless it is a body
read.

| Feature | Specification | Operation and backend request | Request load | Source |
|---|---|---|---|---|
| Project settings | A ChatGPT project has instructions, files and a memory scope. Project settings of a local project with a link (section 13) opens those of the linked ChatGPT project for change. | `GET /api/project`; `POST /api/operation` (project settings): `GET gizmos/{id}`, then `PATCH projects/{id}` with `name`, `instructions`, `emoji`, `theme` and `memory_scope` (`API`: observed live for a rename, 2026-12-02; the bundle sends `memory_scope` when it is set). A change of instructions and of memory scope answers `200`; the four fields `name`, `instructions`, `emoji` and `theme` are required together, else `422` (LIVE, 2026-12-24). Files: `POST files`, `POST files/process_upload_stream`, `POST projects/{id}/files` and `DELETE projects/{id}/files/{file_id}` (LIVE, 2026-12-24). | One read when Project settings opens; one request for each change, then rule L7 | `API` (New project body; settings and files, 2026-12-24); `GPT-D` 10169521 (instructions, files, and default or project-only memory) |
| GPTs and GPT chats | A chat with a `gizmo_id` of type `gpt` shows the name of the GPT in its header. A New chat with a GPT starts from that GPT. | `GET /api/chat`; `POST /api/send` with the GPT: the field is `gizmo_id` (`BUNDLE`, 2026-12-24). A live send is not observable: the one GPT of the account was changed to a plugin, and its page has no composer. The GPT read is `GET gizmos/{id}` (LIVE for a project, 2026-12-02, and for a GPT, 2026-12-24). Explore in the rail lists GPTs (`API`, UI 2026-12-02). | One read for each GPT id that the replica does not hold | `API` (`gizmo_id`, `gizmo_type`; rail, 2026-12-02); `GPT-D` 20001519 (custom GPTs ended on 2026-12-11, for a workspace with a deferral on 2027-02-28) |
| Shared links | Share in the chat menu makes a link to the chat and copies it. Settings, Data controls, Shared links lists the links in a table (Name, Type, Date shared) with "Delete shared link" for each and "Delete all shared links". | `POST /api/operation` (share); `GET /api/account` (`shared_conversations?order=created`, `API`). The share request is `POST share/v2/create` with `conversation_id`, `current_node_id` and `is_anonymous: true`, and `PATCH share/{id}` updates a link (`BUNDLE`, 2026-12-04); its answer has `share_id` and `share_url`, and the deletes are `DELETE share/{id}` and `DELETE share/all` (`BUNDLE`, 2026-12-24). They are not observable live, because a link is public. The list is LIVE (2026-12-24). | One request for each Share; one read when the list opens | `API` (UI, 2026-12-02) |
| Canvas | A canvas document of a chat shows in a panel beside the thread. Not seen in six chats of the observed account (2026-12-02). | `GET /api/chat`. The stored form of a canvas is not observable: the account has no canvas chat, and `GET shared_textdocs` answers an empty list (LIVE, 2026-12-24). A canvas message shows as unknown content (section 4). | No request beyond the body read of rule L3 | `GPT-D` not confirmed: the English address of article 9930697 answered 404 on 2026-12-24 |
| Image generation and library | A send can ask for an image; the image shows inline when the stream ends. Images (from Explore) has the tabs Templates, Trending and My images; My images is a grid of the generated images of the account, and a click opens the chat of an image. | `POST /api/send`; `GET /api/attachment` (`my/recent/image_gen?limit=25`, `API`). | Library: one page read when the view opens, one more page for each arrival at the end of the list; images by the rule of section 4 | `API` (`message_type: image`, `image_asset_pointer`); `API` (UI, 2026-12-02) |
| Space and file library | The Space view of the rail (section 1): the files, pages, slides, sheets, images and sites of the account, with templates and Trash. | `GET /api/account` (`POST files/library`, `GET spaces/v2`, `files/library/storage/usage`, `files/library/favorites` and `files/library/directories/path`; LIVE, 2026-12-24). The writes are `BUNDLE`. | One read for each opening | `API` (UI, 2026-12-02) |
| Plugins | The Plugins view of the rail: install and manage plugins and skills. | `GET ps/plugins/installed`, `ps/plugins/home` and `ps/plugins/list` (LIVE, 2026-12-24); install, uninstall and enable are `BUNDLE`, because they change the plugins of the owner. | One read for each opening | `API` (UI, 2026-12-02) |
| Sites | The Sites view of the rail and of Explore. | `GET websites/pinned` (LIVE, 2026-12-24); the page that was read had no Sites entry in its rail, so the other requests are `BUNDLE` (`GET websites`, `websites/{id}`, publish). | One read for each opening | `API` (UI, 2026-12-02) |
| Dot | The message thread with the account's persistent agent and its profile panel (section 2). | Messaging and agent requests, not the conversation API: `GET tbo`, `GET messaging/rooms/{id}/messages` and others (LIVE, 2026-12-24). A message is `POST messaging/rooms/{id}/messages` (`BUNDLE`); it was not sent, because it writes to the agent of the owner. | Its opening alone sends `POST messaging/rooms/{id}/aeon/prepare` and `POST messaging/rooms/{id}/live` (LIVE, 2026-12-24) | `API` (UI, 2026-12-02) |
| Dictation and voice | The "Dictate" control of the composer. The composer of a new chat, a chat, a temporary chat and a project has no voice conversation control (`API`, UI 2026-12-24). | `POST transcribe` for dictation, and `conversation/voice/status` and `realtime/*` for voice (`BUNDLE`, 2026-12-24). Not observable live: neither was started, because each records sound. | No request before a click on the control | `API` (UI, 2026-12-02) |
| Scheduled tasks | Scheduled in the rail opens the Tasks view: New task, and the sections Active, Paused and Completed; each row has its title and schedule ("Daily at 8:00 AM"); templates when it is empty. A task opens its chat. | `GET /api/account` (`automations?filter=scheduled|paused|finished&limit=25`, `API`); `POST /api/operation` (task): `POST automations/save`, `automations/set_status`, `automations/remove` and `automation/{id}/run` (`BUNDLE`, 2026-12-24); not observable live, because each acts on a task of the owner. | One read for each section when the view opens | `API` (UI, 2026-12-02) |

**Acceptance**

1. Given a feature of this table whose request has only the mark `BUNDLE` or is not observable, then its control shows the state "not available yet" and starts no backend request.
