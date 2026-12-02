# Interface specification: replacement client for ChatGPT.com

**Feature**: 003-browser-chat | **Created**: 2026-12-02 | **Spec**: [spec.md](spec.md)

This document is normative for the interface (FR-014). It states each region of
the client, its contents, controls, states and keys, and the operation that each
control starts. No behaviour here is a new design unless its source is `NEW`.
Each behaviour is a copy of a named reference. [research.md](research.md) holds
the repository paths and document addresses for the sources.

## Sources

| Key | Source |
|---|---|
| `GPT-R` | ChatGPT web behaviour that this repository already records: `extension/chatgpt-dom.js`, `extension/content.js`, `docs/chatgpt-backend-api.md`. |
| `GPT-D` | ChatGPT official help pages. |
| `CDX` | Codex desktop app, official documentation. |
| `CCD` | Claude Code desktop app, official documentation. |
| `CL` | Claude web and desktop app, official help pages. |
| `AUI` | `assistant-ui`, the selected interface base. The named primitive or element supplies the behaviour. |
| `OW` | Open WebUI source. Behaviour reference only; its code is not copied (license). |
| `LC` | LibreChat source (MIT). |
| `LCPP` | llama.cpp web UI source (MIT). |
| `EXP` | `chatgpt-web-export`: `library.py` (`needs_detail_fetch`, `entry_is_complete`, `relocate_entry`) and `sync.py` (`sync_library`, `collect_index`), revision `7e0d479`. |
| `API` | An operation, limit or page observation in `docs/chatgpt-backend-api.md`. |
| `BUNDLE` | A path that the page's JavaScript names (`docs/chatgpt-backend-api.openapi.json`, `x-evidence: bundle`). It is a candidate only: method, body and response are not known. |
| `LOCAL` | A route in [contracts/http.md](contracts/http.md). |
| `NEW` | No reference shows it. It exists because of the replica, the operation journal or the request-load rules. |

A source followed by `?` is stated from knowledge of the product and is not yet
confirmed in that source. Confirm it against the live application before the
row is accepted. Where a reference and ChatGPT differ, ChatGPT is correct.

A request marked "request not yet observed (T013)" has no live or wire
observation in `docs/chatgpt-backend-api.md`. Task T013 observes it before the
control is built. Until then the control has the state "not yet available (T013)": it shows, disabled, with that reason, and starts no request.

## Rules for all regions

### Request load

| Rule | Statement |
|---|---|
| L1 | The interface calls only `LOCAL` routes. The service alone calls the backend, through the shared request budget of the app. |
| L2 | A view that the replica can show makes no backend request. This includes the sidebar, an opened chat (also a stale chat), the Versions dialog, search and the model list. |
| L3 | A read of a full conversation body uses the history-detail budget (`API`, rate limit 1). The service makes it only for one of these causes: (a) the chat is absent from the replica, or its stored body is not complete (`EXP` `entry_is_complete`: the stored body hash differs); (b) change evidence from a cheap read (`EXP` `needs_detail_fetch`): the index hash of a list, project-list or batch entry (`id`, `title`, `create_time`, `update_time`) differs from the stored entry, and the title or create time differs or `update_time` is newer. For an entry that only a project chat list gives (not the sidebar list), a newer `update_time` is change evidence only when the stored index hash also differs from the hash of the stored body's `id`, `title`, `create_time` and `update_time` (`EXP` `sync_library` calls `needs_detail_fetch` with `check_update_time=False` for these entries); (c) a confirmation read of a send operation (section 10 transition table: a terminal stream event, `stream_status` `COMPLETE`, or the poll limit) (cause "local operation end"); (d) an explicit owner Refresh, or Synchronize of the open chat. A batch `update_time` that is newer than the list `update_time` is change evidence, because the list value stays frozen while a turn runs (`API`). A change of project membership alone is not change evidence: the replica moves the entry with no body read (`EXP` `relocate_entry`). One body read for each chat and cause; equal requests are joined. |
| L4 | Change evidence comes from the cheap reads: the sidebar list (pages of 100 or fewer), the project sidebar (`gizmos/snorlax/sidebar`), the project chat lists (`gizmos/{id}/conversations`), the pins list, the batch call (10 ids or fewer), `stream_status` and the message-existence check. While the history-detail budget was spent, the sidebar list, the project sidebar, `pins/content`, the batch call, `stream_status` and the message-existence check answered 200 (`API`). The project chat lists and `pins?item_type=` are not observed during a 429 (T013). The message-existence check has a limit of its own: after about four calls in a short time it answers 429 (`API`). |
| L5 | No control starts a body read on hover, on scroll or as a prefetch. Background hydration is bounded and resumable (FR-007): at most 100 body reads in one synchronization run (`EXP` refuses a bulk detail fetch above `max_detail_fetches` = 100; a larger run needs an owner action that states the count), a pause of 5 s between two body reads (`EXP` `detail_pause_seconds` = 5.0), and this order: the chat that the owner opened, the chats of the open project, then the newest `update_time` first. Progress is kept in the sync checkpoint. The budget is shared with the official page (`API`). |
| L6 | On HTTP 429 of a rate limit the service obeys `Retry-After`. (The 429 of the pin limit is a refusal, not a rate limit: see the Upstream states.) The interface shows the time. The service makes no repeated attempt until the time passes and a new cause exists (a rule L3 or L8 trigger, or an owner action). The automatic retry of `EXP` (`rate_limit_sleep_seconds`, `max_rate_limit_retries`) is not copied. Cached content stays visible. |
| L7 | A metadata mutation (rename, pin, unpin, archive, unarchive, move to project, remove from project, delete, project new, rename and delete) makes the request of its row in the `API` write table and no body read. One cheap read confirms it: the batch call for title and `is_archived`, the pins list for a pin, page 1 of the target project chat list for a move. A project rename first reads the project (`gizmos/{id}`), as the page does, so that the `PATCH` sends the current instructions, emoji and theme; its response carries the changed project and is the confirmation. The confirmation of a delete is the response of the delete request; its form is not yet observed (T013). A send, edit or regenerate gets its state from the section 10 transition table; its confirmation read is one body read under rule L3 (c), or one message-existence check while the history-detail budget is spent. The state of a stop is not yet observed (T013). Terminal completion needs stored evidence (`API` standalone driver boundary; [data-model.md](data-model.md)). |
| L8 | Every backend request has a trigger and a bound in the two tables below: reads that start with no owner action, and reads that an owner action starts. The requests of a mutation follow rule L7, and a send follows section 8. Each read is joined with an equal read in flight. No trigger outside these tables starts a backend request. |

Reads with no owner action:

| Read | Trigger | Bound for each trigger | Source |
|---|---|---|---|
| First synchronization: every page of the sidebar list (`conversations`, `limit=100`), live and archived, then every project chat list | The replica has no complete list (client start) | One page at a time, a pause of 0.5 s between pages, until a page has fewer than 100 entries | `EXP` `collect_index`, `sync_library` |
| Background list check: sidebar list page 1, pins list (`pins/content`), project sidebar page 1 | Client start; window focus; the end of a local operation | One request each, and not more than one each in 60 s. The next list page follows only while every entry of the page that is not pinned has change evidence or is absent from the replica, one page at a time. Pinned chats come first in the sidebar list (`API`), so they are not counted. | `EXP` `collect_index` (pages of 100); `NEW` (stop rule, bound) |
| Project chat list page 1 | A trigger of the row above while a project is open | One request | `EXP` `sync_library`; `API` |
| Batch call | The open chat and the chat rows in view (10 ids or fewer): window focus, the end of a local operation | One call | `API`; `NEW` (bound) |
| `stream_status` | A send operation in the uncertain state that has a conversation id (section 10) | One read in 30 s for each such operation, until `COMPLETE` or the poll limit of the page (`poll_freshness_max_mins`: 10 minutes, 20 for pro models), counted from the entry into uncertain (section 10). No read while the live stream runs. Each answer selects a row of the section 10 transition table, or the row "Answer outside the listed shapes". | `API` (the page polls and then reports `unconfirmed`); constitution II; `NEW` (interval) |
| Message existence | A confirmation read of section 10 while the history-detail budget is spent | One call for each message and confirmation read. A 429 stops it until the time passes (rule L6). | `API` |
| Body read; attachment read (`files/download` or `estuary/content`) | A rule L3 (a) or (b) cause during background hydration or a synchronization run | The bounds of rule L5 | `EXP` `sync_library`; rule L5 |
| `me`, `accounts/check`, `models`, `settings/user`, pins lists (`pins?item_type=` conversation, project, gizmo) | Client start | One request each | `API` (the page reads the pins lists on load, 2026-12-02) |
| `wham/usage` | Client start; the end of a send | One request, and not more than one in 60 s | `API` rate limit 3 |
| `conversation/init` | Client start | One request | `API` rate limit 2 |

Reads that an owner action starts:

| Read | Owner action | Bound | Source |
|---|---|---|---|
| Every page of the sidebar list, live and archived, then every project chat list | Synchronize of the list (Settings) | As the first synchronization; then body reads by rule L5 | `EXP` `collect_index` |
| Every page of one project chat list | Synchronize of a project | One page at a time, a pause of 0.5 s between pages; then body reads by rule L5 | `EXP` `sync_library` |
| One body read | Synchronize of the open chat | One read (rule L3 d) | `API` |
| The next sidebar list page (`limit=100`, the next offset) | The list scrolls to its end, the replica has no more rows, and the backend total is larger than the count read (section 2) | One request for each arrival at the end; none while one is in flight, or while upstream is offline or limited | `OW` `loadMoreChats`; `EXP` (pages of 100) |
| Project chat list page 1 | A project opens in the sidebar | One request | `EXP` `sync_library`; `API` |
| One body read | Open by ID or URL of a chat that is absent (rule L3 a); Refresh (rule L3 d) | One read | `API` |
| Batch call, sidebar list page 1 | Refresh | One request each | `API` |
| Message existence, then `stream_status` | Check now (section 10) | One call each for each Check now | `API` |
| One `files/download` or `estuary/content` read | A click on an attachment that the replica does not hold (section 4) | One read for each attachment; the bytes are stored | `API` (page-side file reads) |
| `me`, `accounts/check`, `models`, `settings/user`, `wham/usage` | Refresh in Settings; Settings opens (`wham/usage` only) | One request each, and not more than one each in 60 s | `API` |
| `profiles/me/stats/streak`, `user_segments`, `pageConfigs/usage_limits`, `wham/accounts/check` | The profile menu opens | One request each, and not more than one each in 60 s | `API` (profile menu, 2026-12-02) |
| `gizmos/{id}` | Project settings opens; a GPT id that the replica does not hold is shown | One read for each opening or GPT id | `API` (project read, 2026-12-02) |
| The read of a section 15 view (Personalization, Shared links, Images, Files, Tasks) | The view or group opens | One read for each opening, and not more than one in 60 s; for a paged view, one more page for each arrival at the end of the list | section 15 |
| `conversation/init` | Each send (section 8) | One request | `API` rate limit 2 |

All reads in these tables stay outside the history-detail budget, except a body read.

### State words

The closed list of states (constitution III) is this table together with the
States table of each section and the banners of section 11. Every state that
ui.md uses is in one of them. A backend value that the mapping tables below do
not list gives the stop state "unknown (value)" of its subject: the display
names the value, no operation uses it as evidence, the operation that read it
stops with a message that names the value, and the service records a finding.
For a send operation, "stops" means the result row "Answer outside the
listed shapes" of section 10.

| Subject | States | Source |
|---|---|---|
| Cached record | absent, partial, verified, stale, inaccessible, confirmed removed | [data-model.md](data-model.md) |
| Operation (send) | prepared, dispatching, accepted, streaming, uncertain (delivery), uncertain (reply), terminal-confirmed, refused, not sent | [data-model.md](data-model.md); section 10 |
| Message and tool call | running, requires-action, complete, incomplete (cancelled, length, content-filter, error, other), unknown (value) | `AUI` message status; `NEW` (unknown) |
| Chat mark (section 11) | none, Running, running not confirmed, Needs input, Unread, Error, Pending change | `CDX`; `NEW` |
| Versions dialog (section 6) | closed, current version, other version | `API` (versions, 2026-12-02) |
| Freshness line (section 11) | Synchronized, Changed on the server, Checking, Partly loaded, Refused by the server, Removed on the server | `NEW` |
| List (sidebar, project, archived, search results) | Empty, Loading, Partial, Complete | `NEW` (FR-002) |
| Composer (section 8) | Ready, Sending, Sending blocked, Disabled with a reason, Read-only with a reason | `AUI`; `API` |
| Attachment | waiting, uploading, complete, error | `AUI` attachment states |
| Control | available; disabled with a reason (the blocking state, and its time if the state has one); not yet available (T013): shown disabled with that reason, no request | `NEW` |
| Local connection | online, dropped, reconnecting, resumed | `AUI` `connection-state` element |
| Upstream | available, offline, sign-in necessary, history reads limited until a time, existence checks limited until a time, `stream_status` reads limited until a time, sending blocked until a time, quota reached until a time, pin limit reached, not known, unknown (value) | `API` rate limits 1 to 3, message existence, pin limit |

Upstream evidence: "offline" needs a connection error (name resolution, refused
or reset connection, TLS failure). A timeout alone gives "not known", and the
next trigger of rule L8 asks again (constitution II). "Sign-in necessary" needs
a refused session. "History reads limited" needs a 429 of a body read. "Sending
blocked" needs `blocked_features` with `name: send` from `conversation/init`.
"Quota reached" needs `rate_limit.limit_reached` from `wham/usage`, with
`reset_at` as the time. When the time of a timed state passes, the state
becomes "not known"; it is not "available" until the next read of rule L8 or
an owner action shows it (constitution II). "Pin limit reached" needs a 429 to a pin with the
detail "You cannot pin more than 10 conversations" (`API`, 2026-12-02); a pins
list with fewer than 10 chats ends it. Pin controls then say that 10 chats are
pinned and that one must be unpinned first.

**Message state from the backend.** The stored message of a body read maps as
follows. A message of a live local stream takes "running". The state of a message of a send operation after its stream follows the section 10 transition table. A body read during a live stream does not change the operation state; the streamed message stays running.
The rows apply in order; the first row that matches gives the state.

| Backend value | Message state |
|---|---|
| `message_type: timeout_interrupt` | incomplete (error): "Message delivery timed out". |
| `message_type: system_error_interrupt`, `content_type: system_error`, a stream event with `error_code` | incomplete (error) with the code and text |
| A tool message that waits for permission | requires-action (protocol from T013) |
| `finish_details.type: interrupted` | incomplete (cancelled) |
| `finish_details.type: max_tokens` | incomplete (length) |
| `finish_details.type: skipped` | incomplete (other); the line names `skipped`. Its meaning is not established (T013). |
| `finish_details.type: stop` | complete |
| `status: finished_successfully` with no `finish_details`, at any `end_turn` value (user, tool, `thoughts`, `code` and other messages) | complete |
| `status: finished_partial_completion` | incomplete (other) |
| `status: in_progress` of the reply to the operation's client message, read by a confirmation read of section 10, or by a body read whose result selects a confirmation result (section 10, row "uncertain (either), with a conversation id; a body read for another cause") | section 10 reply rule (c); the operation state follows the section 10 confirmation results. |
| Any other `status: in_progress` | incomplete (other) with "stored as in progress". A stored `in_progress` is not proof of a running turn (`API`). |
| `status` values seen in the wider archive sample (`completed`, `success`, `requested`, `done`, `resolved`, `pending`, `running`, `finished`) | Not yet mapped (T013): unknown (value). |
| Any other value | unknown (value) |

Each status, error and refusal text says what is true now, whether the action
was done, and the next action (constitution V).

## 1. Layout and shell

| Item | Specification | Source |
|---|---|---|
| Regions | A narrow icon rail on the left, a sidebar panel beside it, and one thread view with a composer at its bottom. | `API` (page layout, 2026-12-02); `AUI` `threadlist-sidebar` and `thread` elements |
| Icon rail | From top to bottom: Home, Space, Scheduled, Plugins, Explore, Sites; at the bottom the Usage button and the profile avatar. The content of every rail item except Usage and the avatar is not yet observed (T013): Home, Space, Scheduled, Plugins, Explore and Sites show with the state "not yet available (T013)" until T013 observes them. Section 15 names the expected content of Scheduled (`GPT-D`?). | `API` (page layout, 2026-12-02) |
| Sidebar collapse | A control and `Ctrl/Cmd+Shift+S` collapse and open the sidebar. The state is local view state (`POST /api/view`). | `OW` `shortcuts.ts`, `LC` |
| Narrow window | The sidebar becomes an overlay that the same control opens. | `AUI` `threadlist-sidebar` |
| Theme | Light, dark, or the system setting. Saved as local view state (`POST /api/view`). | `GPT-R` (`pageTheme`) |
| Usage | The Usage button of the rail opens a menu: the plan as the usage source, "Weekly limit" with the share left, "Credits", and "Manage usage". In this client Manage usage opens Settings, Usage (`NEW`; the target of the page is not yet observed, T013). It shows values from the replica and starts no request. | `GET /api/account`; `API` (Usage menu, 2026-12-02) |
| Account | The profile avatar of the rail shows the initials of the account, no name. Its menu has the account (name and plan label), Upgrade plan, Personalization, Profile (with the streak), Settings, Help and Log out. Opening it starts the reads of rule L8. Upgrade plan and Help open the chatgpt.com page in a new browser tab. Log out ends the local session of the service. | `GET /api/account`; `API` (profile menu, 2026-12-02); `NEW` (what Upgrade plan, Help and Log out do in this client) |
| Sign-in necessary | When the session is absent or refused, the thread view shows what is true, that no request was sent, and the sign-in step. Cached chats stay readable. | `NEW` (FR-001, FR-006) |
| Shortcut list | `Ctrl/Cmd+/` opens the list of keys in section 14. | `GPT-D`, `OW` |
| Open by ID or URL | The client route `/c/{id}` opens that chat. The Search dialog takes a conversation id or a `chatgpt.com/c/{id}` address. A chat in the replica opens by rule L2. An absent chat starts one body read (rule L3 a). A 404 shows "Removed on the server, or the id is not of this account". | `GPT-R` (page route `/c/{id}`, `API`); FR-002 |

**Acceptance**

1. Given a populated replica and upstream disconnected, when the client opens, then the sidebar and the last selected chat show with zero backend requests.
2. Given a refused session, when the client opens, then the sign-in state shows and cached chats open.
3. Given the address of a chat that is not in the replica, when the owner opens it, then the request log shows one body read and the chat shows.

## 2. Sidebar

Order from top to bottom: Search (in the panel header), New chat, the assistant entry, Activity, Pinned, Projects, Recents. The panel has no footer; the account controls are in the rail (section 1). The assistant entry is not yet observed (T013) and shows with the state "not yet available (T013)" until then.

| Item | Contents and controls | Operation | Source |
|---|---|---|---|
| New chat | Button and `Ctrl/Cmd+Shift+O`. Opens an empty thread with focus in the composer. No remote chat exists until the first send. | `POST /api/view`; no backend request | `OW`, `LC`, `LCPP` key; `AUI` `ThreadList.New` |
| Search | Button and `Ctrl/Cmd+K`. Opens section 3. | none | `GPT-D` |
| Activity | Button with a count, and `Ctrl/Cmd+Alt+U`. Opens section 12. ChatGPT has no such entry; it comes from Codex. | none | `CDX` |
| Pinned | Pinned chats, projects and GPTs in one section, before all other chats. At most 10 chats can be pinned. A pinned chat row has a hover button "Unpin chat". | `GET /api/list`, `GET /api/projects` | `API` (pins lists by `item_type`, `pinned_at`, the limit of 10, the hover button; 2026-12-02); `GPT-D` 6825453 (2026-06-18) |
| Projects | One row for each project, then "Show more" for the rest. A row opens its chat list (section 13). | `GET /api/projects` | `API` project sidebar and page layout (UI, 2026-12-02); `CDX` |
| Recents | Chats that are not archived and not pinned, newest update first. Groups by the time of the last update: Today, Yesterday, Previous 7 days, Previous 30 days, then month names, then years. T013 confirms them on the page. | `GET /api/list` | `API` (Recents, UI 2026-12-02); `GPT-D`? and `OW` `getTimeRange`, `LC` `getGroupName` (groups) |
| List paging | More rows load from the replica when the list scrolls to its end. When the replica has no more rows and the backend total is larger than the count read, one arrival at the end starts one list request (`limit=100`, the next offset). No request starts while one is in flight, or while upstream is offline or limited. | `GET /api/list` with a cursor | `OW` `loadMoreChats`; `AUI` `ThreadList.LoadMore`; `EXP` (pages of 100) |
| Chat row | Title, and a state mark (section 11). The selected row is marked. A click opens the chat. | `GET /api/chat` by rules L2 and L3 | `AUI` `ThreadListItem` |
| Row menu | "Chat actions": Pin or Unpin, Rename, Share, Lock, Move to project, Remove from project (in a project), Archive, Delete. | `POST /api/operation`; one request of the matching row in the `API` write table, then the confirmation of rule L7. Observed server responses: Pin past the limit answers 429 (pin limit reached); `PATCH {"is_starred": false}` answers 200 `{"success": true}`. The other rows were recorded with a fake `200`, so their responses, a successful Pin, and the Lock request are not yet observed (T013). | `API` menu table (page, 2026-11-25; Pin and Unpin 2026-12-02) |
| Rename | Inline field in the row. Double-click or the menu starts it. Enter saves, Escape cancels. Keys are ignored during text composition. | `POST /api/operation` (rename) | `OW` `ChatItem.svelte`; `CL` 8230524 (menu with Rename and Delete) |
| Delete | A dialog states that deletion is permanent. It has a "Delete files" option for the files of the chat; the request sends it as `delete_generated_artifacts` and `delete_uploaded_artifacts`. Only the request with both set to `true` is observed; the request with the option off is not yet observed (T013). For a project it states that all chats of the project are deleted. `Ctrl/Cmd+Shift+Backspace` starts it for the open chat. | `POST /api/operation` (delete) | `API` write notes and delete query; `GPT-D` 8809935 (delete-files option); `CL` 8230524; `OW`, `LC` key |
| Select | A Select control in the Recents list marks many rows. Delete and Archive then act on each marked chat, one request for each chat. The page request for many chats is not yet observed (T013). | `POST /api/operation` for each chat | `GPT-D`? |
| Archive | The chat leaves the sidebar. `Ctrl/Cmd+Shift+L` archives the open chat. | `POST /api/operation` (archive) | `GPT-D`; `LC` key |
| Archived chats | A view opened from Settings. Rows have Unarchive and Delete. | `GET /api/list` (archived); Unarchive is one `PATCH` with `is_archived: false`, and the batch field `is_archived` confirms it (rule L7). The body reads before and after the `PATCH` in `extension/background.js` are not copied. | `GPT-D`; `GPT-R` (`extension/background.js` restores an archived chat); `AUI` `ThreadList.Items archived` |

**States**

| State | Display |
|---|---|
| Empty | No chats in the replica: one line that says so and the Synchronize control. |
| Loading | First synchronization: rows that exist show at once; a progress line gives pages read. |
| Partial | The list is not complete: a line at the end says how many chats are known and that more are not yet read. A partial list is not shown as the whole account (FR-002). |
| Complete | Every list page is read. The end of the list gives the time of the last list read. |
| Mutation pending | The row shows the new value with a pending mark until the confirmation read of rule L7 shows it. On refusal the old value returns and the row shows the reason. |
| Offline or rate-limited | The list stays usable. Mutation controls are disabled with the reason. |

**Acceptance**

1. Given chats updated today, yesterday and last month, then they show under the matching groups, with pinned chats above them.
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
| Results | Rows with title, project, a text fragment with the match, and the time group. Arrow keys move, Enter opens the chat at the matched message. | `GET /api/chat` by rule L2 | `AUI` `thread-search` element (title filter); `OW` `ChatsModal.svelte` and the snippet route `/{id}/search/snippet` (fragment) |
| Open by ID or URL | A conversation id or a `chatgpt.com/c/{id}` address in the field gives one result that opens it (section 1). | `GET /api/chat` | FR-002 |
| Completeness | A line says how many chats have their text in the replica and how many have only a title. | `GET /api/search` | `NEW` (FR-002) |

**States**

| State | Display |
|---|---|
| Empty query | One group "Recent chats" with 6 rows: the first 6 Recents of the sidebar, pinned chats left out, each with an icon and the title only. No request. Source: `API` (search dialog, 2026-12-02). |
| Searching | Results of the last query stay until the new results arrive. |
| No result | One line that says so, with the completeness line. |
| Index not complete | The replica has titles only for some chats: results show, and the completeness line says that text search does not cover those chats. |
| Offline or rate-limited | Search works as usual; it uses no backend request. |
| Local connection lost | The field is disabled and the banner of section 11 shows. |

**Acceptance**

1. Given a word that occurs only in the text of a cached chat, then the chat shows in the results and opens at that message.
2. Given upstream disconnected, then search gives the same results.
3. Given a word in the title of an archived chat and in the name of a project, then both show, with the Archived mark on the chat.

## 4. Thread view

| Item | Specification | Source |
|---|---|---|
| Header | Chat title, project name when the chat is in a project, the freshness line (section 11) and the chat menu of section 2. | `GPT-R`; `NEW` (freshness) |
| Messages | The current branch of the server, from the root to `current_node`, in order (section 6). | `API` node; `AUI` `Thread.Messages` |
| User message | Text, attachments, and on hover: Copy message, Share prompt, See versions (when the message has versions, section 6), Edit message. The Share prompt request is not yet observed (T013). | `API` (message toolbar, 2026-12-02); `AUI` `ActionBar` |
| Assistant message | Rendered Markdown, reasoning block, tool rows, sources, attachments, and: Copy, Regenerate and the More actions of section 7. Controls are always visible on the last message and show on hover on the others. | `AUI` `ActionBar` (`autohide="not-last"`); `GPT-R` ("Copy message") |
| Markdown | GitHub-flavoured Markdown. Code blocks have a language label, highlighting and a Copy control. | `AUI` `markdown-text`, `shiki-highlighter` |
| Mathematics | Inline and display mathematics render with MathJax, SVG output, in the Markdown pass: `MarkdownTextPrimitive` with `remarkPlugins={[remarkMath]}`, `rehypePlugins={[rehypeMathjax]}` and a `preprocess` step. The preprocess puts the `$$` of a display formula on lines of their own, then calls `normalizeMathDelimiters`, so `\(…\)` and `\[…\]` from ChatGPT render inline and as centred display. While a reply streams, finished formulas stay rendered; an open `$` shows its TeX text until it closes. The references use KaTeX; MathJax is the renderer that the owner selected. Versions and limits: [research.md](research.md#mathematics-with-mathjax). | `AUI` `guides/latex` (plugin slot), `react-markdown` `preprocess`; spike 2026-12-02 |
| Reasoning | Visible reasoning summaries (`thoughts`, `reasoning_recap`) show as one collapsed block with its title and duration. It opens on a click. | `API` content types and metadata; `AUI` `reasoning` element |
| Sources | Citations of a message show as a list of sources below it. | `API` metadata; `AUI` `sources` element; `OW` `Citations.svelte` |
| Images and files | Images show inline. Files show as chips with name and type. Content shows from the replica. Content that the replica does not hold shows as a placeholder with name and type; one owner click, or bounded hydration (rule L5), fetches it once (one `files/download` or `estuary/content` read) and stores the bytes. Opening a chat makes no file request. An expiring address is not stored. A click on a stored file downloads it through `GET /api/attachment`. | `API` (`image_asset_pointer`, page-side file reads); `AUI` `attachment`; [data-model.md](data-model.md) (Attachment) |
| Hidden messages | System messages, context messages and messages with the hidden flag do not show. | `API` (`is_visually_hidden_from_conversation`, context content types) |
| Unknown content | A content type with no renderer shows as a collapsed block that names the type. Its data stays in the replica. | `NEW` (FR-003) |
| Scroll | The view opens at the end of the branch. It follows new text while a reply streams, until the owner scrolls up. A control returns to the end. `Ctrl/Cmd+Shift+Up` and `Down` go to the start and end. | `AUI` `Thread.Viewport`, `ScrollToBottom`; `OW` `autoScroll`; `LC` key |
| Long chat | The message list is virtual when the chat is long. | `AUI` `with-virtualized-thread` example |
| Copy keys | `Ctrl/Cmd+Shift+C` copies the last reply. `Ctrl/Cmd+Shift+;` copies the last code block. | `OW`; `GPT-D` |

**States**

| State | Display |
|---|---|
| Empty (new chat) | The composer and a short heading. No suggestions. |
| Absent | The chat is not in the replica: a hydration line with the request that is in progress. No empty transcript shows. |
| Partial | Known messages show; a line marks where content is missing. |
| Stale | A cheap read showed change evidence that no body read has applied. Content shows at once with the freshness line "Changed on the server". Opening the chat makes no request (rule L2). Refresh starts one body read (rule L3 d). |
| Streaming | The reply grows in place with a progress mark. Stop replaces Send in the composer; it has the state "not yet available (T013)" (section 10). |
| Inaccessible | A body read was refused with a status other than 404, 413 and 429. The statuses are not yet observed (T013). The cached copy stays readable and is marked. |
| Removed | A body read or a `PATCH` answered 404 (`API`). A `stream_status` of `COMPLETE` is not evidence: it is also the answer for an id that does not exist (`API`). The cached copy stays readable and is marked. |
| Rate-limited | "The server limits full reads until HH:MM. This copy is from HH:MM." No repeated attempt (rule L6). After HH:MM the line says that it is not known whether the limit has ended, until a read shows it. |
| Too long | The body read answered 413 with `conversation_length_exceeds_limit`, or a send stream carried `conversation_too_large`: the line says so and that no new message can be sent to it. |

Sources for the states: `GPT-R` (history load error, "Message delivery timed out", `conversation_too_large`), `API` rate limit 1 and archive notes, `NEW` for the cached-copy lines.

**Acceptance**

1. Given a cached chat, when it is selected, then its last message shows with zero backend requests and the freshness line gives the time of the last body read.
2. Given chats A and B, when the owner selects A, B, A quickly, then only A shows and a late answer for B changes nothing in view.
3. Given a body read that returns HTTP 429, then the cached copy stays and the line gives the retry time.
4. Given a message with display mathematics, a code block and a table, then all three render.
5. Given a cached chat with an image that the replica does not hold, when the chat opens, then a placeholder shows and the request log shows zero backend requests.

## 5. Tool-call rows

| Item | Specification | Source |
|---|---|---|
| Row | One line for each tool call: tool name, state and duration. Calls that follow each other stack in one group. | `GPT-R` (tool blocks, "Open tool call list"); `AUI` `tool-fallback` |
| Details | A click opens the arguments and the result. Large values are cut with a control that shows all. | `AUI` `tool-fallback` |
| Content | Tool name from the recipient of the call message; arguments from the call; result from the tool message. | `API` message (`recipient`, `author.name`, `code`, `execution_output`) |
| Calls to this app | For a call that this app executed, the row shows the recorded arguments, result, outcome and changed files from the recorder, not only the text that the backend stores. | `GPT-R` (extension tool rows); `src/main/session/recorder.ts` |
| States | running, requires-action, complete, incomplete with the reason (state tables above). | `AUI` tool status |
| Permission | A call that waits for permission shows a card in the thread with the options that the backend supplies. The chat state becomes "needs input". | `CCD` (permission cards); `AUI` tool approval; protocol from task T013 |

**Acceptance**

1. Given a chat with a tool call and its result, then one row shows the tool name and state, and a click shows arguments and result.
2. Given a call that this app executed, then the row agrees with the recorder entry for that call.

## 6. Versions of a message

The thread shows the current branch of the server (`current_node`). The
Versions dialog of a user message changes no selection: moving between
versions sends no request, and after a reload the server branch is the same
(`API`, versions, observed 2026-12-02). Two things are not observed: the
selection of one of several responses, for which the bundle names
`PATCH conversation/{id}` with `current_node_id` (`BUNDLE` candidate), and the
control and request for the versions of a regenerated reply. Both are in T013;
until then the client has no control for them.

| Item | Specification | Source |
|---|---|---|
| Thread | The thread shows the branch from the root to the server `current_node`. | `API` (node, `current_node`; versions, 2026-12-02) |
| See versions | A user message that has siblings has See versions in its toolbar. It opens the Versions dialog. The dialog content comes from the replica graph, which holds every branch, so it makes no backend request (rule L2). The page reads `conversations/{id}/versions` instead, because it loads only the last 10 turns. | `API` (versions, 2026-12-02) |
| Versions dialog | Previous version and Next version controls, a label ("Version n" or "Current version") and the user message with its reply. "Return to current version" goes back to the current version. On a version that is not current, "Branch in new chat" (section 7). Moving between versions changes no state in the replica or on the server. | `API` (versions dialog, 2026-12-02) |
| Versions of a reply | A reply that Regenerate made has siblings. Their control and request are not yet observed (T013). The thread shows the reply on the server branch. | `API` (`message_type: variant`) |
| New versions | Edit and Regenerate make a sibling. The send makes it the current branch on the server, and the thread shows it after the body read of rule L3 (c). | `CL` (edit makes a version); `API` (`message_type: variant`) |

**Acceptance**

1. Given a chat with a fork in the export library, then the fork message has See versions, and the dialog shows the other version with zero backend requests.
2. Given a move to another version in the dialog and a restart, then the thread shows the current branch of the server, and the request log shows no write.

## 7. Message actions: edit, regenerate, stop, copy, more

| Control | Behaviour | Operation | Source |
|---|---|---|---|
| Edit | The user message becomes an inline field with Send and Cancel. Escape cancels and returns focus to the composer. Send makes a sibling of that message and starts a reply. | `POST /api/operation` (edit); one send request, request not yet observed (T013); then rule L7 | `AUI` `EditComposer`, `onEdit`; `OW` inline edit; `GPT-D`? |
| Regenerate | Makes a sibling of the reply and streams it. | `POST /api/operation` (regenerate); one send request, request not yet observed (T013); then rule L7 | `AUI` `ActionBar.Reload`, `onReload` |
| Stop | Not yet available (T013): shown disabled with that reason, and no request, until the stop request is observed. Then: Stop takes the place of Send while this chat streams. Escape in the composer does the same. The reply keeps the text that arrived and is marked as stopped. | `POST /api/operation` (stop); request not yet observed (T013; `BUNDLE` names `stop_conversation`); then rule L7 | `GPT-R` ("Stop streaming"); `AUI` `Composer.Cancel`, `cancelOnEscape`; `API` (`finish_details: interrupted`) |
| Copy | Copies the Markdown of the message. | none | `GPT-R`; `AUI` `ActionBar.Copy` |
| Feedback | Thumbs up and thumbs down on an assistant message. | `POST /api/operation` (feedback); request not yet observed (T013; `BUNDLE` names `conversation/message_feedback`) | `GPT-D`? |
| Read aloud | Reads the message aloud. | `POST /api/operation` (read aloud); request not yet observed (T013) | `GPT-D`? |
| Branch in new chat | In the Versions dialog on a version that is not current, and in More actions of a reply. Makes a new chat that holds the branch up to that message, and opens it. | `POST /api/operation` (branch in new chat): `POST conversation/new_branch` with `conversation_id` and the `message_id` of the last assistant message of the version (intercepted, 2026-12-02); its response is not yet observed (T013). The new chat enters the replica by rule L3 (a). | `API` (new branch, 2026-12-02); `GPT-D` 6825453 (release note 2025-09-03) |

Edit, Regenerate and Send are disabled, with the reason, while an operation of
the same chat is prepared, dispatching, accepted, streaming or uncertain, and while sending is
blocked (section 11).

**Acceptance**

1. Given an edit of the first user message, then the new reply streams, the message has See versions with two versions, and the server record has both branches.
2. (Depends on T013: the stop request.) Given Stop during a stream, then the stream ends, the partial text stays, and the server record shows the interrupted reply.

## 8. Composer

| Item | Specification | Operation | Source |
|---|---|---|---|
| Field | A text field that grows with its content. It has focus when a chat opens and when a reply starts. `Shift+Esc` gives it focus. | none | `AUI` `Composer.Input`; `OW`, `LC` key |
| Send | Enter sends. Shift+Enter makes a new line. A setting changes the send key to Ctrl/Cmd+Enter. | `POST /api/send`; none for an empty field. The service makes the observed sequence of the page: `sentinel/chat-requirements/prepare` and `finalize`, `conversation/init`, `f/conversation/prepare`, then one `f/conversation` request with `action: "next"`. `conversation/init` is the evidence for "Sending blocked" (`blocked_features`) and gives `limits_progress`. | `AUI` `submitMode`; `OW` `ctrlEnterToSend`; `API` (before a send, the send request, rate limit 2) |
| During a reply | The field stays usable. Enter does not send while this chat has a reply in progress. | none | `AUI` `ComposerInput`; `GPT-R` (the composer refuses a message during a turn) |
| Draft | Text and attachments that are not sent are saved for each chat and for the new chat. They return after a chat switch, a reload and a service restart. A send removes the draft. | `POST /api/draft` | `LC` `drafts.ts`, `OW` (`getChatInputKey`, a key for each chat); `NEW` (kept in the replica across a restart; `OW` keeps drafts in `sessionStorage` only) |
| Attachments | Add by a button, by paste and by drop on the composer. Each file is a chip with its name, a Remove control, and its state: waiting, uploading with progress, complete, error. A send waits for the uploads. An upload that fails keeps the message in the composer. | `POST /api/attachment`; upload request not yet observed (T013; `BUNDLE` names `files` and `files/upload_reservations`) | `AUI` `AddAttachment`, `AttachmentDropzone`, `addAttachmentOnPaste`, attachment states |
| Model and effort | A control in the composer bar shows the power of the next message with the five positions of the page: Instant, Medium, High, Extra High, Pro. Each position sends the `model` and `thinking_effort` of the `API` table. The model names come from `models` (`thinking_efforts`), because they change when ChatGPT replaces its models. A list of the other models of the account is a second view of the same control. `Ctrl/Cmd+Shift+M` opens it. | `GET /api/account` (cached); no backend request to open it | `API` (power control, `models`); `GPT-D`? (second view); `OW`, `LC` key; `AUI` `model-selector` |
| Tools | A control lists the tools and connectors that the account permits for the chat, with their on and off state. | `GET /api/account` | `API` (`enabled_tools`); protocol from task T013 |
| Temporary chat | A switch on the new chat, with the choice Personalized or Unpersonalized. A temporary chat is not in the history of the account unless the owner saves it; a Save control does that. It is available with GPTs. The server can keep it for up to 30 days. The replica keeps it only while it is the open chat: when the owner opens another chat or a new chat, the replica deletes its copy unless it was saved. | `POST /api/send` (flag; the send field is not yet observed, T013); Save: `POST /api/operation`, request not yet observed (T013) | `GPT-D` 8914046; `API` (`is_temporary_chat` in list and body); `NEW` (when the replica deletes its copy) |
| Study mode | A switch on the new chat. The header of a study-mode chat says so. | `POST /api/send` (flag; the send field is not yet observed, T013) | `API` (`is_study_mode`); `GPT-D`? |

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

One dialog, opened from Settings in the profile menu (section 1).

| Group | Controls | Operation | Source |
|---|---|---|---|
| General | Theme, send key. | `POST /api/view` | `OW` `InterfaceSettings` |
| Account | Account, workspace, plan and session state. Sign-in step when necessary. | `GET /api/account` | `API` `me`, `accounts/check` |
| Usage | The quota windows of the account with the used share and the reset time. | `GET /api/account` | `API` rate limit 3; `AUI` `quota-banner` |
| Personalization | Custom instructions and memory (section 15). | section 15 | `GPT-D`? |
| Archived chats | The list of section 2. | `GET /api/list` | `GPT-D` |
| Shared links | The links of section 15. | section 15 | `GPT-D`? |
| Cache | Size and count of cached chats, retention, and Clear with its scope and effect stated before the action. Clear removes local copies only. Operations that are not resolved and drafts are kept. | `POST /api/cache` | `NEW` (FR-006, FR-011) |
| Synchronize | Start a bounded synchronization of the list, a project or the open chat, with its request count. | `POST /api/sync` | `NEW` (FR-007) |

**States**

| State | Display |
|---|---|
| Loading | Each group shows the values in the replica with the time of their last read. |
| Read time | Each account and usage value shows the time of its last read. A Refresh control reads them again (rule L8). |
| Error | A read that fails keeps the last values and shows what failed and the next action. A Clear or Synchronize that fails says what was and was not done. |
| Offline or sign-in necessary | Cache and General stay usable. Synchronize is disabled with the reason. |

**Acceptance**

1. Given Clear for one chat, then the local copy is removed, the remote chat is unchanged, and the dialog said so before the action.

## 10. Message delivery states

A sent message shows the state of its send operation. This is the display of
FR-008. The transition table below is the one source for the lifecycle of a
send operation (send, edit, regenerate). Rule L8, the message-state table,
section 7 and the acceptance below refer to it.

**States.** The operation states of [data-model.md](data-model.md):

| State | Meaning |
|---|---|
| prepared | The intent is in the journal. The `f/conversation` request has not left. |
| dispatching | The journal records that the `f/conversation` request leaves (written before the request). No response yet. |
| accepted | The response is `200` with `text/event-stream`: the server took the message (`API`, Acceptance). The live stream has sent no event yet. |
| streaming | Events arrive on the live stream. |
| uncertain (delivery) | No acceptance evidence, and no evidence of non-delivery. |
| uncertain (reply) | Acceptance evidence exists (`200` with `text/event-stream`, a stream event, or an existence check `present`), and no stored terminal reply is confirmed. |
| terminal-confirmed | A body read holds the client message id and a reply with a terminal message state. |
| refused | The server refused the request with a typed error before acceptance. No row enters this state yet: a status moves to refused only after T013 observes it as a refusal before acceptance. |
| not sent | Non-delivery is established (the request never left), or the owner closed the operation. |

The two forms of uncertain are one data-model state, `uncertain`, with a
recorded flag for acceptance evidence. Terminal-confirmed, refused and not sent
end the operation.

**Evidence rank** (constitution II): 1 the operation journal of this app (a durable ledger); 2 the network
exchange (HTTP status, content type, stream events, typed error codes,
connection errors); 3 server records (`stream_status`, message existence, the
body). Elapsed time (6) only ends a wait; its result is "not known", and the
next row asks a higher source.

**Confirmation read.** The rows marked "confirmation read" start one body read
under rule L3 (c), or one message-existence check while the history-detail
budget is spent (rule L8). Its result selects a row of the block
"Confirmation read results". When the history-detail budget is spent and
existence checks are limited, the read starts when the earlier of the two
times passes. Until then the operation takes the state, display and controls
of the result row for an existence check that answers 429.

**Reply rule.** The transition table and the confirmation results refer to
this rule by its letters. A cell names a state only where its row differs
from the rule.

- (a) At a terminal stream event, the reply takes the state that the
  message-state table gives for the last streamed message; an `error_code`
  event gives incomplete (error) with the code and text. This state holds
  until the confirmation read.
- (b) When an operation that was accepted or streaming becomes uncertain
  (reply), and no stored terminal reply is read, its reply takes incomplete
  (error) with the code and text if the stream gave, or the journal records,
  an `error_code` event; otherwise incomplete (other). Terminal completion
  needs stored evidence (rule L7). The display is "The server has this message. Its reply is not confirmed (HH:MM)." The controls are
  Check now and Mark as not sent.
- (c) A body that holds the client message id and stores the reply as
  `in_progress` gives the reply state, display and controls of (b), with
  "stored as in progress", also for an operation that was uncertain.
- (d) An operation that was already uncertain keeps its reply state, and the
  display and controls it had before the read or check, or, after earlier
  result rows of the same check, the display and controls that the latest
  of them gave, unless the row names new evidence.
- (e) No display states that the server has the message without acceptance
  evidence. In a display that says the server had the message, HH:MM is the
  time of the acceptance evidence (the response, the stream event, the
  existence check or the body read), not a time at which the server took it.

**Transitions.** A state and event that the table does not list does not
change the state; the service records it as a finding.

| From | Event | Evidence (rank) | Next state | Reply message state | Display | Controls |
|---|---|---|---|---|---|---|
| prepared | The pre-send sequence of section 8 reports a send block, or one of its requests fails | `conversation/init` `blocked_features`, HTTP status (2) | not sent | none | "Not sent: <reason>." | Edit and send again, Remove |
| prepared | The service writes "request leaves" to the journal and sends `f/conversation` | journal (1) | dispatching | none | "Sending" | none |
| prepared | Service restart | journal: no "request leaves" (1) | not sent | none | "Not sent: the service stopped before the message left." | Edit and send again, Remove |
| dispatching | Response `200` with `text/event-stream` | HTTP status and content type (2) | accepted | running | "Sending" mark removed | Stop (not yet available, T013) |
| dispatching | Response with a status other than 200 | HTTP status and body (2); the meaning of each status is not yet observed (T013) | uncertain (delivery); no automatic step (constitution III) | none | "Delivery not confirmed (HH:MM): the server answered unknown (<status>): <text>." | Check now, Mark as not sent |
| dispatching | Response `200` with another content type | HTTP status and content type (2) | uncertain (delivery); no automatic step (constitution III) | none | "Delivery not confirmed (HH:MM): the server gave an unknown answer (unknown (<content type>))." | Check now, Mark as not sent |
| dispatching | Connection error, or no response before the request timeout (its value is not yet observed, T013) | connection error (2); timeout: elapsed time (6), result not known | uncertain (delivery); after a timeout the service aborts the request, so no live stream remains | none | "Delivery not confirmed (HH:MM): the server may or may not have this message." | Check now, Mark as not sent |
| dispatching | Service restart | journal: "request leaves" with no response (1) | uncertain (delivery) | none | as the row above | Check now, Mark as not sent |
| accepted | First stream event that is not terminal | stream event (2) | streaming | running | the reply grows in place | Stop (not yet available, T013) |
| streaming | Stream event that is not terminal | stream event (2) | streaming | running | the reply grows | Stop (not yet available, T013) |
| accepted, streaming | Terminal stream event: `data: [DONE]`, or an event with `error_code` (`API` writes) | stream event (2) | unchanged; confirmation read. For a new chat with no conversation id, no read can start: uncertain (reply), with the display and controls of the row "new chat with no conversation id yet" | reply rule (a); for a new chat with no conversation id, reply rule (b) | the reply as streamed | none during the read |
| accepted, streaming | The live stream ends with no terminal event: a connection error, a close of the response before `[DONE]` or an `error_code` event, or no event before the stream timeout (its value is not yet observed, T013) | connection error or close of the response (2); timeout: elapsed time (6), result not known | uncertain (reply); after a timeout the service aborts the request, so no live stream remains | reply rule (b) | reply rule (b) | reply rule (b) |
| accepted, streaming | Service restart | journal: acceptance recorded, and no confirmation-read result recorded (1) | uncertain (reply); `f/conversation/resume` is not called (it answers 404 `tokenless_resume_unavailable`, `API`) | reply rule (b); it uses an `error_code` event that the journal records | reply rule (b) | reply rule (b) |
| uncertain (either), a read in flight (a confirmation read, the reads of Check now, a `stream_status` read, or a body read for another cause) | Service restart | journal: the read started, and no result recorded (1) | unchanged | reply rule (d) | the display of the state without the read | the controls of the state without the read |
| accepted, streaming, before a terminal stream event | A body read for another cause (Refresh, Synchronize of the open chat). After the terminal event, such a read is joined with the confirmation read, and its result selects a row of the confirmation results | body (3) | unchanged | the streamed message stays running | unchanged | unchanged |
| uncertain (either), with a conversation id | A body read for another cause (Refresh, Synchronize, hydration) that is not joined with a confirmation read | body (3) | its result selects a row of the confirmation results; a 429 obeys rule L6 and starts no existence check | as that row | as that row | as that row |
| uncertain (either), with a conversation id | `stream_status` answers `IS_STREAMING`, or 404 (`UNAVAILABLE`) | `stream_status` (3); it is not proof (`API`) | unchanged | reply rule (d) | reply rule (d) | reply rule (d) |
| uncertain (either), with a conversation id | A `stream_status` read answers 429, another error status, a connection error, or no response before the request timeout (its value is not yet observed, T013) | HTTP status or connection error (2); timeout: elapsed time (6), result not known | unchanged. After a timeout the service aborts the read. A 429 obeys rule L6 and gives "`stream_status` reads limited until a time". The next read follows the `stream_status` row of rule L8. | reply rule (d) | reply rule (d); for a 429 the time of the limit is added | reply rule (d); Check now is available again after the time of a 429 |
| uncertain (either), with a conversation id | `stream_status` answers `COMPLETE` | `stream_status` (3); it is also the answer for an id that does not exist (`API`) | unchanged; confirmation read | reply rule (d) | "Checking" | none during the read |
| uncertain (either), with a conversation id | The poll limit passes (10 minutes, 20 for pro models, counted from the entry into uncertain: the time of any row whose next state is uncertain, when the operation was not already uncertain) and no `COMPLETE` came | elapsed time (6), result not known | unchanged; confirmation read; `stream_status` reads stop | reply rule (d) | "Checking" | none during the read |
| uncertain (either), with a conversation id | Check now | owner action (1) | unchanged; one existence check, then one `stream_status` read (rule L8); the existence result selects a row of the block below; the `stream_status` answer selects its `stream_status` row (a `COMPLETE` selects the `COMPLETE` row), or the row "Answer outside the listed shapes". The check ends with that answer or, after a `COMPLETE`, with the result of its confirmation read. When `stream_status` reads are limited at the time of that read, the check makes no `stream_status` read and ends with the existence result; the `stream_status` failure row for a 429 then gives the time and the Check now control. | reply rule (d) | "Checking" | none during the check |
| uncertain (either), new chat with no conversation id yet | any event except Mark as not sent | the request has no conversation id and the stream gave none (`API`) | unchanged; `stream_status`, the existence check and the body read need the id, so no request is made. The reconciliation request for this case is not yet observed (T013). | reply rule (d); at the entry, the reply state of the entering row | delivery flag: "Delivery not confirmed (HH:MM). This client cannot check a new chat yet."; reply flag: "The server had this message at HH:MM. This client cannot check a new chat yet." | Check now has the state "not yet available (T013)"; Mark as not sent. This display and these controls apply from the entry into uncertain; they replace those of the entering row. |
| uncertain (delivery) | Send again (after an existence check `absent`; not yet available, T013) | owner action (1) | not sent; a new send operation starts in prepared | none | the new operation's display | — |
| uncertain (either) | Mark as not sent | owner action (1); it records the action and is not evidence about delivery | not sent (closed by the owner). With acceptance evidence the service records a finding. | reply rule (d) | delivery flag: "Closed by you. The server may have this message; a new send can make a second copy."; reply flag: "Closed by you. The server had this message at HH:MM; a new send makes a second copy." | Edit and send again (can make a second copy), Remove |
| refused, not sent | Edit and send again | owner action (1) | ends; the text returns to the composer (`POST /api/draft`); a send is a new operation | none | — | — |
| refused, not sent | Remove | owner action (1) | ends; the message leaves the thread (`POST /api/operation`, resolve) | none | — | — |

**Confirmation read results** (and the existence check of Check now). The
reply rule applies to every row.

| Result | Evidence (rank) | Next state | Reply message state | Display | Controls |
|---|---|---|---|---|---|
| Body holds the client message id, and its reply has a terminal message state (message-state table) | body (3) | terminal-confirmed | from the message-state table (stored terminal reply) | the stored message and reply | section 7 |
| Body holds the client message id, and its reply is stored as `in_progress` | body (3); the stored message is acceptance evidence | uncertain (reply) | reply rule (c) | reply rule (c) | reply rule (c) |
| Body does not hold the client message id | body (3); it does not establish absence | uncertain (reply) if accepted or streaming; otherwise unchanged | reply rule (b) if accepted or streaming; (d) if uncertain | reply rule (b) if accepted or streaming; (d) if uncertain | reply rule (b) if accepted or streaming; (d) if uncertain |
| Body read answers 429, or another error status, or a connection error, or no response before the request timeout (its value is not yet observed, T013) | HTTP status or connection error (2); timeout: elapsed time (6), result not known | uncertain (reply) if accepted or streaming; otherwise unchanged. After a timeout the service aborts the read. A 429 obeys rule L6; for a confirmation read it starts one existence check (rule L8 row Message existence), whose result selects its row below | reply rule (b) if accepted or streaming; (d) if uncertain | reply rule (b) if accepted or streaming; (d) if uncertain; for a 429 the "Rate-limited" line of section 4 is added | reply rule (b) if accepted or streaming; (d) if uncertain |
| Existence check `present` | existence (3); acceptance evidence | uncertain (reply) | reply rule (b) if accepted or streaming; (d) if uncertain | "The server has this message. Its reply is not confirmed (HH:MM)." New evidence: it also replaces the display of an uncertain (delivery) operation. | Check now, Mark as not sent |
| Existence check `absent`, no acceptance evidence | existence (3) | uncertain (delivery) | none (no reply is known) | "The server does not have this message now (HH:MM)." New evidence. | Send again (not yet available, T013), Mark as not sent |
| Existence check `absent`, with acceptance evidence | existence (3); it does not establish non-delivery after acceptance | uncertain (reply); the service records a finding | reply rule (b) if accepted or streaming; (d) if uncertain | "The server had this message at HH:MM but does not show it now." New evidence. | Check now, Mark as not sent |
| Existence check answers 429 (limited), another error status, a connection error, or no response before the request timeout (its value is not yet observed, T013) | HTTP status or connection error (2); timeout: elapsed time (6), result not known | uncertain (reply) if accepted or streaming; otherwise unchanged. After a timeout the service aborts the check. A 429 gives "existence checks limited until a time" | reply rule (b) if accepted or streaming; (d) if uncertain | reply rule (b) if accepted or streaming; (d) if uncertain; for a 429 the time of the limit is added | reply rule (b) if accepted or streaming; (d) if uncertain; Check now is available again after the time of a 429 |
| Answer outside the listed shapes: a body that holds the client message id with no reply message, or with a reply in the requires-action or unknown (value) state; a 200 answer of the existence check or of `stream_status` with a value that this spec does not list | the read (2 or 3) | uncertain (reply) if the operation was accepted or streaming or the body holds the client message id; otherwise unchanged. The service records a finding that names the value | for a body: from the message-state table when the body has a reply message; otherwise, and for an existence or `stream_status` answer, reply rule (b) if the operation was accepted or streaming, reply rule (d) if it was uncertain | reply rule (b) if the operation was accepted or streaming; reply rule (d) if it was uncertain. A body that holds the client message id is new evidence and gives the display and controls of reply rule (b). The display names the unknown value | reply rule (b) if the operation was accepted or streaming, or if a body holds the client message id; reply rule (d) otherwise |

Send again is planned only for uncertain (delivery) after `absent`. Whether
`absent` establishes non-delivery (FR-008) is not yet observed: a send whose
response was lost could later answer `present` (T013). Until then Send again
has the state "not yet available (T013)". No row repeats a send automatically.
Whether ChatGPT gives the same client message id a second time, or a stored
message to an uncertain new chat, is not observed (T013).

**Other items**

| Item | Specification | Source |
|---|---|---|
| Error in a stream | An error that arrives inside the stream shows on the reply with its typed code and text. The partial text stays. The transition is the terminal-event row. | `API` writes (`error_code`); `AUI` `MessagePrimitive.Error` |
| Check now | The Check now row of the transition table. | `POST /api/sync` (conversation); `API` (message existence, its limit) |
| Reconnect after an interface reload | The interface shows the text that arrived and continues from the local event sequence. It makes no new send and no backend request; the operation state does not change. | `LOCAL` `GET /api/events`; `AUI` resumable stream example |
| Reconnect after a service restart | The service-restart rows of the transition table. It makes no new send. | `API` (resume, `stream_status`) |

**Acceptance**

1. Given a service stop during dispatch of a send to an existing chat (row dispatching, service restart), when it restarts, then the message shows "Delivery not confirmed", Check now selects a row of the confirmation results from the server record, and the server has one copy of the message.
2. Given a response with a status other than 200 (row dispatching, status other than 200), then the message shows "Delivery not confirmed" with the status and text, Check now and Mark as not sent, and no send is repeated.
3. Given a service restart during a stream (row accepted, streaming, service restart), when `stream_status` answers `COMPLETE`, then the confirmation read selects its row, and the request log shows no resume call and one body read.
4. Given a service restart during a stream, when the poll limit passes before `COMPLETE`, then the request log shows one body read (or one existence check), and the message shows the state of the selected confirmation-result row.
5. Given a Refresh of the open chat while its reply streams, then the operation stays streaming and the streamed message stays running.

## 11. Chat state, freshness, offline and limits

**Chat state marks** show on the chat row and in the thread header.

| Mark | Meaning | Evidence | Source |
|---|---|---|---|
| Running | A reply of this chat is in progress. | A local operation in accepted or streaming state. | `CDX` (Running) |
| running not confirmed | The server flag says that a turn runs, and no local operation runs in the chat. | `stream_status` `IS_STREAMING` or batch `async_status` 3, read only by rule L8. The flag is not proof (`API`: 79 old chats answered `IS_STREAMING`). | `API` stream status |
| Needs input | A permission card or an uncertain send waits for the owner. | Message state requires-action; operation state uncertain. | `CDX` (Needs input) |
| Unread | A reply of a local operation ended while the chat was not in view. Opening the chat clears it. The mark is local only. | Terminal event of a local operation; the local last-read time. The server `async_status` 4 is not used: the page shows no unread mark, opening a chat does not clear the flag, and no request clears it (`API`, 2026-12-02). | `CDX` (unread); `OW` `ChatItem` (last-read time) |
| Error | The last operation was refused or failed. | Operation state refused; typed error. | `NEW` |
| Pending change | A rename, move, pin or archive waits for the server. | Operation journal. | `NEW` |

**Freshness line** in the thread header, one of:

| Line | Condition |
|---|---|
| "Synchronized HH:MM" | The record is verified. The time is that of the body read. |
| "Changed on the server; this copy is from HH:MM" | The record is stale (rule L3 b). A Refresh control starts one body read (rule L3 d). |
| "Checking" | A check is in progress. |
| "Partly loaded" | The record is partial. |
| "The server refused this chat at HH:MM" or "Removed on the server at HH:MM" | Inaccessible, or removal confirmed by a 404 (section 4). |

**Banners** above the thread view, one at a time, most severe first. At the time of a timed banner it changes to "not known since HH:MM" and stays until a read of rule L8 or an owner action shows the state (Upstream states).

| Banner | Text content | Source |
|---|---|---|
| Local connection lost | The interface lost the service; it connects again; sends are disabled until then. | `AUI` `connection-state` |
| Sign-in necessary | The session ended; cached chats are readable; the sign-in step. | `NEW` |
| Offline | A connection error stops all requests to the server since a time; cached chats are readable; sends are disabled. | `NEW` (FR-006) |
| Rate-limited | Full reads are limited until a time; cached chats are readable; sends are not affected. | `API` rate limit 1 |
| Sending blocked | The account cannot send until a time; reads are not affected. | `API` rate limit 2 |
| Quota reached | A quota window of the account is used up until its reset time; reads are not affected. | `API` rate limit 3 (`limit_reached`, `reset_at`) |

**Acceptance**

1. Given a reply that ends in chat B while chat A is open, then the row of B shows Unread, and opening B clears it.
2. Given a chat whose server flag says streaming with no local operation, then the mark is "running not confirmed" and the chat is not in the Activity view.
3. Given upstream disconnected, then the Offline banner shows, cached chats open and Send is disabled with the reason.

## 12. Activity view

| Item | Specification | Operation | Source |
|---|---|---|---|
| Contents | Chats that are Running (local evidence only), Need input, are Unread or have an Error, across all projects, newest first. Each row has the title, project, state mark and time. A chat with only "running not confirmed" is not listed. | `GET /api/list` and `GET /api/events`; no backend request | `CDX` Activity view (unread, running, waiting for a response); `NEW` (Error rows) |
| Controls | A click opens the chat. "Mark all as read" clears the unread marks. Both change local state only; no backend request. | `GET /api/chat` by rule L2; `POST /api/view` | `CDX` |
| Operations | Rows with an uncertain send have the controls of their section 10 row. | section 10 | section 10 |
| Notification | When a reply ends in a chat that is not in view, the browser shows a notification, if the owner permitted notifications. | none | `CCD` (notification when a session ends out of view) |

**States**

| State | Display |
|---|---|
| Empty | One line: no chat is running, waits for input, is unread or has an error. The count on the sidebar button is absent. |
| Local connection lost | The rows of the last known state show with the banner of section 11; marks do not change until the connection returns. |
| Offline or rate-limited | Rows stay. Check now is disabled with the reason when it needs a read that the server limits. |

**Acceptance**

1. Given two chats that stream at the same time, then both show as Running, and each moves to Unread when its reply ends out of view.

## 13. Projects and many chats at a time

| Item | Specification | Operation | Source |
|---|---|---|---|
| Project list | Projects in the sidebar; pinned projects are in Pinned (section 2). A project row opens and closes its chat list in place. | `GET /api/projects` | `GPT-D` 6825453 (2026-06-18); `CDX` projects; `API` project sidebar (the list) |
| Project chats | The chats of the project, with the same row and menu as section 2. A "New chat" control in the project starts a chat in that project. | `GET /api/project`; the first send carries the project (send field not yet observed, T013) | `CDX`; `API` project conversations |
| Project menu | "Project actions" on the project row: Project settings (section 15), Pin project, Share project, Rename project, Project home, Delete project (with the dialog of section 2). New project is a control in the Projects heading. Rename project opens a dialog "Rename project" with the name field selected, and Cancel and Save. | `POST /api/operation`. Rename: `GET gizmos/{id}`, then `PATCH projects/{id}` with the new `name` and the current `emoji`, `instructions` and `theme` (`API`, 2026-12-02); the response confirms it (rule L7). New and Delete are rows of the `API` write table; their responses are not yet observed (T013). The Pin project, Share project and Project home requests are not yet observed (T013). | `API` write table, project rename and menu (2026-12-02); `CDX` |
| Group and sort | A control on the list heading selects grouping by project or by time. | `POST /api/view` | `CCD` ("Group and sort") |
| Chats in parallel | Each chat has its own composer state, draft and stream. A send in one chat does not block another chat. The service takes the streams when no interface is open. | `POST /api/send` for each chat; `GET /api/events` | `CDX`, `CCD` (parallel sessions); plan Phase 2 |
| Switch | A click in the sidebar or the Activity view. The selected chat is restored after a reload. | `POST /api/view`; `GET /api/chat` by rule L2 | `CCD` |

**States**

| State | Display |
|---|---|
| Empty | The account has no project: the heading and the New project control. A project with no chat shows one line that says so. |
| Loading | Projects in the replica show at once. A project whose chat list is not yet read shows a progress line when it opens. |
| Partial | A project chat list that is read in part says at its end that more chats are not yet read. |
| Complete, offline, rate-limited, mutation pending | As in section 2. |

**Acceptance**

1. Given a chat moved to a project from another session, when the move does not change the index hash of the chat, then after synchronization it shows under that project with no body read (rule L3: a change of membership alone is not change evidence). Whether a move changes `update_time` is not yet observed (T013).
2. Given a send in chat A, when the owner sends in chat B before the reply of A ends, then both replies stream and each lands in its own chat.

## 14. Keys

`Ctrl` is `Cmd` on macOS.

| Key | Action | Source |
|---|---|---|
| `Ctrl+Shift+O` | New chat | `OW`, `LC`, `LCPP` |
| `Ctrl+K` | Search | `GPT-D`, `OW`, `LCPP` |
| `Ctrl+Shift+S` | Open or collapse the sidebar | `OW`, `LC` |
| `Ctrl+Alt+U` | Open the Activity view | `CDX` |
| `Shift+Esc` | Focus the composer | `OW`, `LC` |
| `Enter`, `Shift+Enter` | Send, new line | `AUI` |
| `Esc` | Stop the reply (not yet available, T013), cancel an edit, close a dialog | `AUI` |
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
requirement where this document is silent. Voice is out of scope (spec.md,
Scope). Each request is "not yet observed (T013)" unless it names `API`. A
`BUNDLE` path is a candidate for T013, not a known request. Every read in this
table is cached in the replica, starts only on the trigger in the "Request
load" column, and stays outside the history-detail budget unless it is a body
read.

| Feature | Specification | Operation and backend request | Request load | Source |
|---|---|---|---|---|
| Project settings | A project has instructions, files and a memory scope. Project settings opens them for change. | `GET /api/project`; `POST /api/operation` (project settings): `GET gizmos/{id}`, then `PATCH projects/{id}` with `name`, `instructions`, `emoji`, `theme` and `memory_scope` (`API`: observed live for a rename, 2026-12-02; the bundle sends `memory_scope` when it is set). A change of instructions or memory scope and the file requests are not yet observed (T013; `BUNDLE` names `projects/{project_id}/files`). | One read when Project settings opens; one request for each change, then rule L7 | `API` (New project body); `GPT-D`? |
| GPTs and GPT chats | A chat with a `gizmo_id` of type `gpt` shows the name of the GPT in its header. A New chat with a GPT starts from that GPT. | `GET /api/chat`; `POST /api/send` with the GPT (send field not yet observed, T013). The GPT read is `GET gizmos/{id}`, observed live for a project (2026-12-02); for a GPT it is not yet observed (T013). Pinned GPTs show in Pinned; Explore in the rail is not yet observed (T013). | One read for each GPT id that the replica does not hold | `API` (`gizmo_id`, `gizmo_type`; pins `item_type=gizmo`, rail, 2026-12-02); `GPT-D`? |
| Custom instructions | Settings, Personalization: the instructions and the profile text of the account. A chat that used them keeps the `user_editable_context` message hidden (section 4). | `GET /api/account`; `POST /api/operation` (custom instructions). Requests not yet observed (T013; `BUNDLE` names `user_system_messages`). | One read when the group opens | `API` (`user_editable_context`); `GPT-D`? |
| Memory | Settings, Personalization: the saved memories, with Delete for each; the memory state of a chat (`is_do_not_remember`, `memory_scope`) shows in its header. | `GET /api/account`; `POST /api/operation` (memory). Requests not yet observed (T013; `BUNDLE` names `memories`, `memories/{memory_id}`). | One read when the group opens | `API` (`memory_scope`, `is_do_not_remember`); `GPT-D`? |
| Shared links | Share in the chat menu makes a link to the chat and copies it. Settings, Shared links lists the links with Delete. | `POST /api/operation` (share); `GET /api/account`. Requests not yet observed (T013; `BUNDLE` names `share/create`, `shared_conversations`). | One request for each Share; one read when the list opens | `GPT-D`? |
| Canvas | A canvas document of a chat shows in a panel beside the thread. | `GET /api/chat`. The stored form of a canvas is not yet observed (T013; `BUNDLE` names `shared_textdocs`). Until then a canvas message shows as unknown content (section 4). | No request beyond the body read of rule L3 | `GPT-D`? |
| Image generation and library | A send can ask for an image; the image shows inline when the stream ends. An Images view lists the generated images of the account, newest first, and a click opens the chat of an image. | `POST /api/send`; `GET /api/attachment`. The library read is not yet observed (T013; `BUNDLE` names `my/recent/image_gen`). | Library: one page read when the view opens, one more page for each arrival at the end of the list; images by the rule of section 4 | `API` (`message_type: image`, `image_asset_pointer`); `GPT-D` 10056348 (Images filter); `GPT-D`? |
| File library | A Files view lists the files of the account. Search uses the Documents filter. | `GET /api/attachment`. The read is not yet observed (T013; `BUNDLE` names `files/library`). | One page read when the view opens, one more page for each arrival at the end | `GPT-D` 10056348 (Documents filter); `GPT-D`? |
| Branch in new chat | Section 7. | Section 7 | Section 7 | `GPT-D` 6825453 |
| Feedback and read aloud | Section 7. | Section 7 | One request for each owner action | `GPT-D`? |
| Study mode | Section 8. | Section 8 | No request beyond the send | `API` (`is_study_mode`); `GPT-D`? |
| Scheduled tasks | Scheduled in the rail is expected to open a Tasks view (not yet observed, T013) that lists the scheduled tasks of the account with their next run; a task opens its chat. | `GET /api/account`; `POST /api/operation` (task). Requests not yet observed (T013; `BUNDLE` names `automations`, `automation/{automation_id}`). | One read when the view opens | `GPT-D`? |
| Select and delete many, delete files | Section 2 (Select, Delete). | Section 2 | One request for each chat | `GPT-D` 8809935; `GPT-D`? |
| Open by ID or URL | Sections 1 and 3. | Section 1 | Rule L2, or one body read by rule L3 (a) | FR-002 |

**Acceptance**

1. Given a feature of this table whose request T013 has not observed, then its control shows the state "not yet available (T013)" and starts no backend request.
