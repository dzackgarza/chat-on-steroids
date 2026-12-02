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
| `API` | An operation or limit in `docs/chatgpt-backend-api.md`. |
| `LOCAL` | A route in [contracts/http.md](contracts/http.md). |
| `NEW` | No reference shows it. It exists because of the replica, the operation journal or the request-load rules. |

A source followed by `?` is stated from knowledge of the product and is not yet
confirmed in that source. Confirm it against the live application before the
row is accepted. Where a reference and ChatGPT differ, ChatGPT is correct.

## Rules for all regions

### Request load

| Rule | Statement |
|---|---|
| L1 | The interface calls only `LOCAL` routes. The service alone calls the backend, through the shared request budget of the app. |
| L2 | A view that the replica can show makes no backend request. This includes the sidebar, an opened chat, a branch switch, search and the model list. |
| L3 | A read of a full conversation body uses the history-detail budget (`API`, rate limit 1). The service makes it only when the chat is absent from the replica or change evidence exists: a newer `update_time` in the list or batch, an event of a local operation, or an explicit owner refresh. One body read for each chat and cause; equal requests are joined. |
| L4 | Change evidence comes from the cheap reads: the sidebar list (pages of 100 or fewer), the batch call (10 ids or fewer) and `stream_status`. These reads stay available when the history-detail budget is spent (`API`). |
| L5 | No control starts a body read on hover, on scroll or as a prefetch. Background hydration is bounded and resumable (FR-007). |
| L6 | On HTTP 429 the service obeys `Retry-After`. The interface shows the time and makes no repeated attempt. Cached content stays visible. |
| L7 | A mutation makes the backend requests of its row in the `API` write table and no read of the body after it. The stream or the response supplies the new state. |

### State words

| Subject | States | Source |
|---|---|---|
| Cached record | absent, partial, verified, stale, inaccessible, confirmed removed | [data-model.md](data-model.md) |
| Operation | prepared, dispatching, accepted, streaming, terminal-confirmed, refused, uncertain | [data-model.md](data-model.md) |
| Message | running, requires-action, complete, incomplete (cancelled, error, length, content-filter) | `AUI` message status |
| Local connection | online, dropped, reconnecting, resumed | `AUI` `connection-state` element |
| Upstream | available, offline, sign-in necessary, rate-limited until a time, sending blocked until a time | `API` rate limits 1 to 3 |

Each status, error and refusal text says what is true now, whether the action
was done, and the next action (constitution V).

## 1. Layout and shell

| Item | Specification | Source |
|---|---|---|
| Regions | A sidebar on the left and one thread view with a composer at its bottom. | `GPT-R`; `AUI` `threadlist-sidebar` and `thread` elements |
| Sidebar collapse | A control and `Ctrl/Cmd+Shift+S` collapse and open the sidebar. The state is local view state (`POST /api/view`). | `OW` `shortcuts.ts`, `LC` |
| Narrow window | The sidebar becomes an overlay that the same control opens. | `AUI` `threadlist-sidebar` |
| Theme | Light, dark, or the system setting. | `GPT-R` (`pageTheme`) |
| Account | The sidebar footer shows the account name and plan from the replica (`GET /api/account`). It opens Settings. | `GPT-D`? |
| Sign-in necessary | When the session is absent or refused, the thread view shows what is true, that no request was sent, and the sign-in step. Cached chats stay readable. | `NEW` (FR-001, FR-006) |
| Shortcut list | `Ctrl/Cmd+/` opens the list of keys in section 14. | `GPT-D`, `OW` |

**Acceptance**

1. Given a populated replica and upstream disconnected, when the client opens, then the sidebar and the last selected chat show with zero backend requests.
2. Given a refused session, when the client opens, then the sign-in state shows and cached chats open.

## 2. Sidebar

Order from top to bottom: New chat, Search, Activity, Projects, Pinned, Chats, footer.

| Item | Contents and controls | Operation | Source |
|---|---|---|---|
| New chat | Button and `Ctrl/Cmd+Shift+O`. Opens an empty thread with focus in the composer. No remote chat exists until the first send. | `POST /api/view`; no backend request | `OW`, `LC`, `LCPP` key; `AUI` `ThreadList.New` |
| Search | Button and `Ctrl/Cmd+K`. Opens section 3. | none | `GPT-D` |
| Activity | Button with a count. Opens section 12. | none | `CDX` |
| Projects | One row for each project. A row opens its chat list (section 13). | `GET /api/projects` | `CDX`; `API` project sidebar |
| Pinned | Pinned chats, before all other chats. | `GET /api/list` | `API` (`is_starred`, the pins list with `pinned_at`, pinned chats first); `OW`, `LC` |
| Chats | Chats that are not archived, in groups by the time of the last update: Today, Yesterday, Previous 7 days, Previous 30 days, then month names, then years. | `GET /api/list` | `OW` `getTimeRange`, `LC` `getGroupName` |
| List paging | More rows load from the replica when the list scrolls to its end. | `GET /api/list` with a cursor; backend list pages only by rule L4 | `OW` `loadMoreChats`; `AUI` `ThreadList.LoadMore` |
| Chat row | Title, and a state mark (section 11). The selected row is marked. A click opens the chat. | `GET /api/chat` by rules L2 and L3 | `AUI` `ThreadListItem` |
| Row menu | Rename, Move to project, Remove from project, Pin or Unpin, Archive, Delete. | `POST /api/operation`; one request of the matching row in the `API` write table. The Unpin request is not yet observed (task T013). | `API` menu table (page, 2026-11-25) |
| Rename | Inline field in the row. Double-click or the menu starts it. Enter saves, Escape cancels. Keys are ignored during text composition. | `POST /api/operation` (rename) | `OW` `ChatItem.svelte` |
| Delete | A dialog states that deletion is permanent. For a project it states that all chats of the project are deleted. `Ctrl/Cmd+Shift+Backspace` starts it for the open chat. | `POST /api/operation` (delete) | `API` write notes; `OW`, `LC` key |
| Archive | The chat leaves the sidebar. `Ctrl/Cmd+Shift+L` archives the open chat. | `POST /api/operation` (archive) | `GPT-D`; `LC` key |
| Archived chats | A view opened from Settings. Rows have Unarchive and Delete. | `GET /api/list` (archived); Unarchive is one request with `is_archived: false` | `GPT-D`; `GPT-R` (`extension/background.js` restores an archived chat); `AUI` `ThreadList.Items archived` |

**States**

| State | Display |
|---|---|
| Empty | No chats in the replica: one line that says so and the Synchronize control. |
| Loading | First synchronization: rows that exist show at once; a progress line gives pages read. |
| Partial | The list is not complete: a line at the end says how many chats are known and that more are not yet read. A partial list is not shown as the whole account (FR-002). |
| Stale | The time of the last list check shows in the footer. |
| Mutation pending | The row shows the new value with a pending mark until the backend accepts it. On refusal the old value returns and the row shows the reason. |
| Offline or rate-limited | The list stays usable. Mutation controls are disabled with the reason. |

**Acceptance**

1. Given chats updated today, yesterday and last month, then they show under the matching groups, with pinned chats above them.
2. Given a rename that the backend refuses, then the old title returns and the reason shows.
3. Given a list that is read to page 3 of 15, then the end of the list says that more chats are not yet read.
4. Given a click on a cached chat, then the request log shows zero backend requests.

## 3. Search

| Item | Specification | Operation | Source |
|---|---|---|---|
| Open | `Ctrl/Cmd+K` or the sidebar button opens a dialog with focus in the field. Escape closes it. | none | `GPT-D`; `OW`, `LCPP` key |
| Query | Results change while the owner types, after a pause of 500 ms. | `GET /api/search`; no backend request (rule L2) | `LC` `SearchBar.tsx` |
| Scope | Titles and message text of chats in the replica. | `GET /api/search` | `GPT-D` (titles and text); `NEW` (local) |
| Results | Rows with title, a text fragment with the match, and the time group. Arrow keys move, Enter opens the chat at the matched message. | `GET /api/chat` by rule L2 | `AUI` `thread-search` element; `OW` `ChatsModal.svelte` |
| Completeness | A line says how many chats have their text in the replica and how many have only a title. | `GET /api/search` | `NEW` (FR-002) |

**States**

| State | Display |
|---|---|
| Empty query | Recent chats from the replica. Source: `GPT-D`?. |
| Searching | Results of the last query stay until the new results arrive. |
| No result | One line that says so, with the completeness line. |
| Index not complete | The replica has titles only for some chats: results show, and the completeness line says that text search does not cover those chats. |
| Offline or rate-limited | Search works as usual; it uses no backend request. |
| Local connection lost | The field is disabled and the banner of section 11 shows. |

**Acceptance**

1. Given a word that occurs only in the text of a cached chat, then the chat shows in the results and opens at that message.
2. Given upstream disconnected, then search gives the same results.

## 4. Thread view

| Item | Specification | Source |
|---|---|---|
| Header | Chat title, project name when the chat is in a project, the freshness line (section 11) and the chat menu of section 2. | `GPT-R`; `NEW` (freshness) |
| Messages | The selected branch from the root to its end, in order. | `API` node; `AUI` `Thread.Messages` |
| User message | Text, attachments, and on hover: Copy, Edit, branch control. | `AUI` `ActionBar`; `OW` `UserMessage.svelte` |
| Assistant message | Rendered Markdown, reasoning block, tool rows, sources, attachments, and: Copy, Regenerate, branch control. Controls are always visible on the last message and show on hover on the others. | `AUI` `ActionBar` (`autohide="not-last"`); `GPT-R` ("Copy message") |
| Markdown | GitHub-flavoured Markdown. Code blocks have a language label, highlighting and a Copy control. | `AUI` `markdown-text`, `shiki-highlighter` |
| Mathematics | Inline and display mathematics render with MathJax through the Markdown plugin slot. The references use KaTeX; MathJax is the renderer that the owner selected. Confirm the plugin in task T027. | `AUI` `guides/latex` (plugin slot) |
| Reasoning | Visible reasoning summaries (`thoughts`, `reasoning_recap`) show as one collapsed block with its title and duration. It opens on a click. | `API` content types and metadata; `AUI` `reasoning` element |
| Sources | Citations of a message show as a list of sources below it. | `API` metadata; `AUI` `sources` element; `OW` `Citations.svelte` |
| Images and files | Images show inline. Files show as chips with name and type. A click downloads through `GET /api/attachment`. | `API` (`image_asset_pointer`, file reads); `AUI` `attachment` |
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
| Stale | Content shows at once with the freshness line. A check uses rule L4, and a body read follows only on change evidence. |
| Streaming | The reply grows in place with a progress mark. Stop replaces Send in the composer. |
| Inaccessible or removed | A line says that the server refused the chat or confirmed its removal. The cached copy stays readable and is marked. |
| Rate-limited | "The server limits full reads until HH:MM. This copy is from HH:MM." No repeated attempt (rule L6). |
| Too long | The server refuses the chat as too long: the line says so and that no new message can be sent to it. | 

Sources for the states: `GPT-R` (history load error, "Message delivery timed out", `conversation_too_large`), `API` rate limit 1, `NEW` for the cached-copy lines.

**Acceptance**

1. Given a cached chat, when it is selected, then its last message shows with zero backend requests and the freshness line gives the time of the last check.
2. Given chats A and B, when the owner selects A, B, A quickly, then only A shows and a late answer for B changes nothing in view.
3. Given a body read that returns HTTP 429, then the cached copy stays and the line gives the retry time.
4. Given a message with display mathematics, a code block and a table, then all three render.

## 5. Tool-call rows

| Item | Specification | Source |
|---|---|---|
| Row | One line for each tool call: tool name, state and duration. Calls that follow each other stack in one group. | `GPT-R` (tool blocks, "Open tool call list"); `AUI` `tool-fallback` |
| Details | A click opens the arguments and the result. Large values are cut with a control that shows all. | `AUI` `tool-fallback` |
| Content | Tool name from the recipient of the call message; arguments from the call; result from the tool message. | `API` message (`recipient`, `author.name`, `code`, `execution_output`) |
| Calls to this app | For a call that this app executed, the row shows the recorded arguments, result, outcome and changed files from the recorder, not only the text that the backend stores. | `GPT-R` (extension tool rows); `src/main/session/recorder.ts` |
| States | running, requires-action, complete, incomplete with the reason. | `AUI` tool status |
| Permission | A call that waits for permission shows a card in the thread with the options that the backend supplies. The chat state becomes "needs input". | `CCD` (permission cards); `AUI` tool approval; protocol from task T013 |

**Acceptance**

1. Given a chat with a tool call and its result, then one row shows the tool name and state, and a click shows arguments and result.
2. Given a call that this app executed, then the row agrees with the recorder entry for that call.

## 6. Branch navigation

| Item | Specification | Source |
|---|---|---|
| Control | A message that has siblings shows Previous, Next and "n / m". | `AUI` `BranchPicker`; `OW` counter |
| Switch | A switch shows the selected sibling and the branch below it. It reads the replica only (rule L2) and saves the selection (`POST /api/view`). | `AUI` `setMessages`, branch head; `API` node (`children`) |
| Server branch | The replica keeps the current node of the server apart from the local selection. When they differ, the header says that the view is not the current branch of the server and gives a control to go to it. | [data-model.md](data-model.md); `NEW` |
| New branches | Edit and Regenerate make a sibling and select it. | `CL` (edit makes a version); `API` (`message_type: variant`) |

**Acceptance**

1. Given a chat with a fork in the export library, then the fork message shows "1 / 2", and Next shows the other branch with zero backend requests.
2. Given a restart, then the same branch is selected.

## 7. Edit, regenerate, stop, copy

| Control | Behaviour | Operation | Source |
|---|---|---|---|
| Edit | The user message becomes an inline field with Send and Cancel. Escape cancels and returns focus to the composer. Send makes a sibling of that message and starts a reply. | `POST /api/operation` (edit); one send request | `AUI` `EditComposer`, `onEdit`; `OW` inline edit |
| Regenerate | Makes a sibling of the reply and streams it. | `POST /api/operation` (regenerate); one send request | `AUI` `ActionBar.Reload`, `onReload` |
| Stop | Stop takes the place of Send while this chat streams. Escape in the composer does the same. The reply keeps the text that arrived and is marked as stopped. | `POST /api/operation` (stop) | `GPT-R` ("Stop streaming"); `AUI` `Composer.Cancel`, `cancelOnEscape`; `API` (`finish_details: interrupted`) |
| Copy | Copies the Markdown of the message. | none | `GPT-R`; `AUI` `ActionBar.Copy` |

Edit, Regenerate and Send are disabled, with the reason, while an operation of
the same chat is dispatching, streaming or uncertain, and while sending is
blocked (section 11).

**Acceptance**

1. Given an edit of the first user message, then the message shows "2 / 2", the new reply streams, and the server record has both branches.
2. Given Stop during a stream, then the stream ends, the partial text stays, and the server record shows the interrupted reply.

## 8. Composer

| Item | Specification | Operation | Source |
|---|---|---|---|
| Field | A text field that grows with its content. It has focus when a chat opens and when a reply starts. `Shift+Esc` gives it focus. | none | `AUI` `Composer.Input`; `OW`, `LC` key |
| Send | Enter sends. Shift+Enter makes a new line. A setting changes the send key to Ctrl/Cmd+Enter. | `POST /api/send`; one send request, and none for an empty field | `AUI` `submitMode`; `OW` `ctrlEnterToSend` |
| During a reply | The field stays usable. Enter does not send while this chat has a reply in progress. | none | `AUI` `ComposerInput`; `GPT-R` (the composer refuses a message during a turn) |
| Draft | Text and attachments that are not sent are saved for each chat and for the new chat. They return after a chat switch, a reload and a service restart. A send removes the draft. | `POST /api/draft` | `LC` `drafts.ts`, `OW` (`getChatInputKey`); storage in the replica |
| Attachments | Add by a button, by paste and by drop on the composer. Each file is a chip with its name, a Remove control, and its state: waiting, uploading with progress, complete, error. A send waits for the uploads. An upload that fails keeps the message in the composer. | `POST /api/attachment` | `AUI` `AddAttachment`, `AttachmentDropzone`, `addAttachmentOnPaste`, attachment states |
| Model and effort | A control in the composer bar shows the model and thinking effort of the next message. It lists the models of the account with their descriptions, and the efforts that the model permits. `Ctrl/Cmd+Shift+M` opens it. | `GET /api/account` (cached); no backend request to open it | `API` `models` (`thinking_efforts`); position: upstream issue 2241 (2026-11); `OW`, `LC` key; `AUI` `model-selector` |
| Tools | A control lists the tools and connectors that the account permits for the chat, with their on and off state. | `GET /api/account` | `API` (`enabled_tools`); protocol from task T013 |
| Temporary chat | A switch on the new chat. A temporary chat is not saved to the history of the account, and the replica drops it when it ends. | `POST /api/send` (flag) | `GPT-D`; `API` (`is_temporary_chat`) |

**States**

| State | Display |
|---|---|
| Ready | Send is active when the field has text or a complete attachment. |
| Sending | The message shows in the thread with a pending mark. Its states follow section 10. |
| Sending blocked | The server blocks sending until a time: Send is disabled and the composer gives the time. | 
| Offline or sign-in necessary | Send is disabled with the reason. The draft is kept. |
| Read-only chat | A chat that the server marks as read-only or too long has no active composer and says why. |

Sources for the states: `API` rate limit 2 (the page removes Send), `API` (`is_read_only`), `GPT-R` (`conversation_too_large`).

**Acceptance**

1. Given text in the composer of chat A, when the owner opens B and returns to A, and after a service restart, then the text is in the composer of A.
2. Given a pasted image, then a chip shows its upload state and the send waits for it.
3. Given blocked sending, then Send is disabled and the time of release shows.
4. Given a model change, then the send request carries the selected model and effort.

## 9. Settings

One dialog, opened from the account row.

| Group | Controls | Operation | Source |
|---|---|---|---|
| General | Theme, send key. | `POST /api/view` | `OW` `InterfaceSettings` |
| Account | Account, workspace, plan and session state. Sign-in step when necessary. | `GET /api/account` | `API` `me`, `accounts/check` |
| Usage | The quota windows of the account with the used share and the reset time. | `GET /api/account` | `API` rate limit 3; `AUI` `quota-banner` |
| Archived chats | The list of section 2. | `GET /api/list` | `GPT-D` |
| Cache | Size and count of cached chats, retention, and Clear with its scope and effect stated before the action. Clear removes local copies only. Operations that are not resolved and drafts are kept. | `POST /api/cache` | `NEW` (FR-006, FR-011) |
| Synchronize | Start a bounded synchronization of the list, a project or the open chat, with its request count. | `POST /api/sync` | `NEW` (FR-007) |

**States**

| State | Display |
|---|---|
| Loading | Each group shows the values in the replica with the time of their last read. |
| Stale | Account and usage values that are not read in this session carry their time. A Refresh control reads them again. |
| Error | A read that fails keeps the last values and shows what failed and the next action. A Clear or Synchronize that fails says what was and was not done. |
| Offline or sign-in necessary | Cache and General stay usable. Synchronize is disabled with the reason. |

**Acceptance**

1. Given Clear for one chat, then the local copy is removed, the remote chat is unchanged, and the dialog said so before the action.

## 10. Message delivery states

A sent message shows its operation state. This is the display of FR-008.

| Operation state | Display in the thread | Controls and their operations |
|---|---|---|
| prepared, dispatching | The message with a "sending" mark. | none |
| accepted, streaming | The message without a mark; the reply streams. | Stop: `POST /api/operation` (stop) |
| terminal-confirmed | Message and reply as stored by the server. | section 7 |
| refused | The message with the reason and "not sent". | Edit and send again: the text returns to the composer (`POST /api/draft`), and a send is a new `POST /api/send`. Remove: `POST /api/operation` (resolve). No backend request for either until the new send. |
| uncertain | The message with "delivery not confirmed" and the time. No automatic repeat. | Check now: `POST /api/sync` (conversation). After a check that finds no stored message: Send again or Mark as not sent, both `POST /api/operation` (resolve an uncertain send). |

| Item | Specification | Source |
|---|---|---|
| Error in a stream | An error that arrives inside the stream shows on the reply with its typed code and text. The partial text stays. | `API` writes (`error_code`); `AUI` `MessagePrimitive.Error` |
| Check now | Reads the cheap evidence first, then one body read if necessary (rules L3, L4). | `POST /api/sync` (conversation) |
| Reconnect | A reload of the interface or a restart of the service during a stream shows the text that arrived and continues from the local event sequence. It makes no new send. | `LOCAL` `GET /api/events`; `AUI` resumable stream example |

**Acceptance**

1. Given a service stop during dispatch, when it restarts, then the message shows "delivery not confirmed", Check now resolves it from the server record, and the server has one copy of the message.
2. Given a refusal, then the reason shows and no reply is expected.

## 11. Chat state, freshness, offline and limits

**Chat state marks** show on the chat row and in the thread header.

| Mark | Meaning | Evidence | Source |
|---|---|---|---|
| Running | A reply of this chat is in progress. | A local operation in accepted or streaming state. A server flag alone shows as "running, not confirmed". | `CDX` (Running); `API` stream status (the flag is not proof) |
| Needs input | A permission card or an uncertain send waits for the owner. | Message state requires-action; operation state uncertain. | `CDX` (Needs input) |
| Unread | A reply ended while the chat was not in view. Opening the chat clears it. | Terminal event of a local operation; server unread flag. | `CDX` (unread); `OW` `ChatItem` (last-read time); `API` (`async_status`) |
| Error | The last operation was refused or failed. | Operation state refused; typed error. | `CDX` (Blocked) |
| Pending change | A rename, move, pin or archive waits for the server. | Operation journal. | `NEW` |

**Freshness line** in the thread header, one of:

| Line | Condition |
|---|---|
| "Synchronized HH:MM" | The record is verified. |
| "Copy from HH:MM, not checked since" | The record is stale. A Refresh control starts a check by rules L3 and L4. |
| "Checking" | A check is in progress. |
| "Partly loaded" | The record is partial. |
| "The server refused this chat at HH:MM" or "Removed on the server at HH:MM" | Inaccessible, or removal confirmed. |

**Banners** above the thread view, one at a time, most severe first.

| Banner | Text content | Source |
|---|---|---|
| Local connection lost | The interface lost the service; it connects again; sends are disabled until then. | `AUI` `connection-state` |
| Sign-in necessary | The session ended; cached chats are readable; the sign-in step. | `NEW` |
| Offline | The server cannot be reached since a time; cached chats are readable; sends are disabled. | `NEW` (FR-006) |
| Rate-limited | Full reads are limited until a time; cached chats are readable; sends are not affected. | `API` rate limit 1 |
| Sending blocked | The account cannot send until a time; reads are not affected. | `API` rate limit 2 |

**Acceptance**

1. Given a reply that ends in chat B while chat A is open, then the row of B shows Unread, and opening B clears it.
2. Given a chat whose server flag says streaming with no local operation, then the mark is "running, not confirmed".
3. Given upstream disconnected, then the Offline banner shows, cached chats open and Send is disabled with the reason.

## 12. Activity view

| Item | Specification | Operation | Source |
|---|---|---|---|
| Contents | All chats that are running, need input, are unread or have an error, across all projects, newest first. Each row has the title, project, state mark and time. | `GET /api/list` and `GET /api/events`; no backend request | `CDX` Activity view |
| Controls | A click opens the chat. "Mark all as read" clears the unread marks. | `GET /api/chat` by rule L2; `POST /api/view` | `CDX` |
| Operations | Rows with an uncertain send have Check now. Rows with a refusal show the reason. | section 10 | section 10 |
| Notification | When a reply ends or needs input in a chat that is not in view, the browser shows a notification, if the owner permitted notifications. | none | `CCD` (notification when a session ends out of view) |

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
| Project list | Projects in the sidebar, pinned projects first. A project row opens and closes its chat list in place. | `GET /api/projects` | `CDX` projects (pinned first); `API` project sidebar (the list) |
| Project chats | The chats of the project, with the same row and menu as section 2. A "New chat" control in the project starts a chat in that project. | `GET /api/project`; the first send carries the project | `CDX`; `API` project conversations |
| Project menu | New project, Rename, Delete (with the dialog of section 2). | `POST /api/operation`. New and Delete are rows of the `API` write table. The Rename request is not yet observed (task T013). | `API` write table; `CDX` |
| Group and sort | A control on the list heading selects grouping by project or by time. | `POST /api/view` | `CCD` ("Group and sort") |
| Chats in parallel | Each chat has its own composer state, draft and stream. A send in one chat does not block another chat. The service takes the streams when no interface is open. | `POST /api/send` for each chat; `GET /api/events` | `CDX`, `CCD` (parallel sessions); plan Phase 2 |
| Switch | A click in the sidebar or the Activity view. The selected chat and its scroll position are restored. | `POST /api/view`; `GET /api/chat` by rule L2 | `CCD` |

**States**

| State | Display |
|---|---|
| Empty | The account has no project: the heading and the New project control. A project with no chat shows one line that says so. |
| Loading | Projects in the replica show at once. A project whose chat list is not yet read shows a progress line when it opens. |
| Partial | A project chat list that is read in part says at its end that more chats are not yet read. |
| Stale, offline, rate-limited, mutation pending | As in section 2. |

**Acceptance**

1. Given a chat moved to a project from another session, then after synchronization it shows under that project with no body read (rule L3: a project move changes membership only).
2. Given a send in chat A, when the owner sends in chat B before the reply of A ends, then both replies stream and each lands in its own chat.

## 14. Keys

`Ctrl` is `Cmd` on macOS.

| Key | Action | Source |
|---|---|---|
| `Ctrl+Shift+O` | New chat | `OW`, `LC`, `LCPP` |
| `Ctrl+K` | Search | `GPT-D`, `OW`, `LCPP` |
| `Ctrl+Shift+S` | Open or collapse the sidebar | `OW`, `LC` |
| `Shift+Esc` | Focus the composer | `OW`, `LC` |
| `Enter`, `Shift+Enter` | Send, new line | `AUI` |
| `Esc` | Stop the reply, cancel an edit, close a dialog | `AUI` |
| `Ctrl+Shift+C` | Copy the last reply | `OW` |
| `Ctrl+Shift+;` | Copy the last code block | `GPT-D`, `OW` |
| `Ctrl+Shift+M` | Open the model control | `OW`, `LC` |
| `Ctrl+Shift+Up`, `Ctrl+Shift+Down` | Go to the start, the end of the chat | `LC` |
| `Ctrl+Shift+L` | Archive the open chat | `LC` |
| `Ctrl+Shift+Backspace` | Delete the open chat | `OW`, `LC` |
| `Ctrl+/` | Show this list | `GPT-D`, `OW` |

**Acceptance**

1. Each key does its action in the browsers that the feature supports, and the shortcut list shows the same table.
