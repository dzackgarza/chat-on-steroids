# Research: discover the actual ChatGPT backend, not a page-control adapter

## Existing evidence and reuse

- [Observed API catalogue](../../docs/chatgpt-backend-api.md) distinguishes live,
  wire, page, bundle, archive and repository evidence. Its current conversation
  graph, account list, batch, stream status, rate-limit and write/stream
  descriptions are the starting point, not a stable vendor API guarantee.
- [Generated OpenAPI](../../docs/chatgpt-backend-api.openapi.json) and
  `scripts/chatgpt-openapi.py` extract call sites from real page HTML, loaded
  and lazy JavaScript chunks with tree-sitter, cache content-hashed chunks and
  preserve evidence labels. `scripts/chatgpt-live-schemas.py` and
  `docs/chatgpt-backend-api-live-schemas.json` record observed response shapes.
  Extracted path/method/field names alone do not establish valid requests.
- `src/main/scheduled/reader.ts` contains useful typed projections and history backoff,
  but currently evaluates fetch through a CDP-controlled same-origin page.
  `src/main/scheduled/deliver.ts` and the extension contain real send/stream observations.
  Reuse protocol facts and compatible validation, not their browser execution.
- The original bridge sends via native ChatGPT composer automation; its 4000
  UTF-16 character limit is not evidence of a backend limit. Neither that bridge
  nor the current reader establishes independent direct send/authentication.

## Reference implementations to reuse (FR-013)

The spec requires assembly from references. This section names each reference
and the part to take from it.

### In this repository and its sibling tool

| Reference | Take from it |
|---|---|
| `docs/chatgpt-backend-api.md`, the generated OpenAPI and the live schemas | Observed routes, body and node shapes, content types, rate limits, write and stream behaviour. |
| `extension/` (`chatgpt-dom.js`, `content.js`, `fiber.js`, `background.js`, `sidebar-chats.js`) | Protocol facts and code for the list, batch, body and stream-status reads, archive and restore, typed stream errors, turn lifecycle and the resolution of structured final answers. Take the knowledge and the code; the running service does not load the extension. |
| `src/main/session/recorder.ts`, `src/main/session/correlation.ts`, `src/shared/chronology.ts` | The existing interpretation of backend tool calls and MCP call evidence, and the ordering of a timeline. |
| `src/renderer/chat.ts` (`renderedMessage`) | The allowlist renderer for untrusted captured chat HTML. |
| `chatgpt-web-export`: `library.py` (`needs_detail_fetch`, `entry_is_complete`, `relocate_entry`), `sync.py` (`sync_library`), `markdown.py`, `models.py` | Change detection from an index hash and a detail hash, the test for a complete local copy, project moves without a detail request, the refusal of a bulk detail fetch above a bound, the pause between detail requests, typed index and detail records, and conversion of a body to Markdown. Its page-evaluated fetch is a research tool, not the client transport. |
| [Issue #26](https://github.com/dzackgarza/chat-on-steroids/issues/26) | The inventory of upstream chat interface behaviour and regression cases. Read its row for a control before the work on that control starts. |
| The export library that `chatgpt-web-export` wrote | Real conversation bodies in the backend format. They supply the spike and the first replica import with no backend request. |

### Interaction model

The ChatGPT and Claude desktop apps define the model for many chats: a sidebar
with projects and recent chats, search, archive, one thread view with a composer,
and the state of each chat visible in the list. The Codex and Claude Code desktop
apps define the same model for many concurrent sessions grouped by project.
Reproduce these models. Do not design a new one.

### Open-source interface code (GitHub data captured 2026-12-02)

| Repository | License | Stack | Last push | Use |
|---|---|---|---|---|
| `assistant-ui/assistant-ui` | MIT | TypeScript, React components | 2026-12-02 | The candidate base that the spike did not select (Decisions). |
| `LibreChat-AI/LibreChat` | MIT | TypeScript, React client with its own server | 2026-12-02 | Copy source for single components. |
| `huggingface/chat-ui` | Apache-2.0 | TypeScript, SvelteKit application | 2026-11-30 | Copy source for single components. |
| `ChatGPTNextWeb/NextChat` | MIT | TypeScript, Next.js application | 2026-10-20 | Copy source for single components. |
| `enricoros/big-AGI` | MIT | TypeScript application | 2026-12-02 | Copy source for single components. |
| `mckaywrigley/chatbot-ui` | MIT | TypeScript application | 2024-08-03 | Layout reference only; no recent maintenance. |
| `pionxzh/chatgpt-exporter` | MIT | TypeScript userscript | 2026-11-30 | Reads the same conversation bodies; reference for body-to-document conversion. |
| `openai/codex` | Apache-2.0 | Rust | 2026-12-02 | Source of the Codex client; reference for session and tool-call presentation. |
| `Threadlines/threadlines`, `Dimillian/CodexMonitor` | MIT | TypeScript desktop clients for coding agents | 2026-12-02, 2026-03-26 | Layout reference for many sessions grouped by project. |
| `open-webui/open-webui` | Open WebUI License: the BSD-3-Clause conditions and a branding clause | Svelte application with a Python server | 2026-12-02 | Copy source, and the second candidate for the base (Decisions). A copy keeps the copyright notice and the license text. A deployment keeps the "Open WebUI" branding, except with 50 or fewer end users in a rolling 30-day period, with written permission, or with an enterprise license. This client has one user. |
| `lobehub/lobehub` | LobeHub Community License: Apache-2.0 and added conditions | TypeScript application | 2026-12-02 | Copy source for single components. A copy keeps the Apache-2.0 notices. The added conditions ask for a commercial license to develop and distribute a derivative work. |
| `siteboon/claudecodeui` | AGPL-3.0 | TypeScript | 2026-12-01 | Copy source for single components. A copied part stays AGPL-3.0: its files keep that license and their notices, and a build that contains them is distributed under AGPL-3.0. |
| `ggml-org/llama.cpp` (web UI in `ui/apps/chat`) | MIT | Svelte | 2026-12-02 | Copy source and behaviour reference: keys, conversation tree. |
| `Mintplex-Labs/anything-llm` | MIT | JavaScript | 2026-11-24 | Copy source for single components. Not yet examined. |
| `SillyTavern/SillyTavern` | AGPL-3.0 | JavaScript | 2026-11-22 | Copy source and behaviour reference. A copied part stays AGPL-3.0, as for `claudecodeui`. |
| LM Studio desktop app | Closed source (the `lms` CLI and `lmstudio-js` SDK are MIT) | — | — | Behaviour reference only. |

`assistant-ui`, Open WebUI, LibreChat and the llama.cpp web UI were examined
for the behaviours that [ui.md](ui.md) cites. The fit of every other row is not
yet established; examine the repository before code is copied from it.

### Behaviour sources that ui.md cites (read 2026-12-02)

| Key in ui.md | Location |
|---|---|
| `OW` | `open-webui/open-webui` `src/lib/`: `utils/index.ts` (`getTimeRange`), `shortcuts.ts`, `utils/marked/katex-extension.ts`, `components/layout/Sidebar.svelte` (`loadMoreChats`), `Sidebar/ChatItem.svelte`, `Sidebar/ChatMenu.svelte`, `layout/ChatsModal.svelte`, `layout/SearchModal.svelte`, `components/chat/Chat.svelte` (`getChatInputKey`, `autoScroll`, `chatEventHandler`), `chat/Messages.svelte` (`messagesCount`), `chat/Messages/UserMessage.svelte`, `ResponseMessage.svelte`, `Markdown.svelte`, `CodeBlock.svelte`, `Citations.svelte`, `Error.svelte`, `Markdown/KatexRenderer.svelte`, `Markdown/ConsecutiveDetailsGroup.svelte`, `chat/MessageInput.svelte` (`uploadFileHandler`, `onDrop`, `stopResponse`, `scrollToBottom`), `chat/ModelSelector.svelte`, `chat/Settings/ArchivedChats.svelte`, `common/ToolCallDisplay.svelte`, `chat/Messages/Markdown/MarkdownTokens.svelte`, `common/Collapsible.svelte`, `common/Image.svelte`, `common/FileItem.svelte`, `common/InterfaceSettings.svelte` (`ctrlEnterToSend`), `apis/chats/index.ts` (`resolveChatMessageToolCall`); `backend/open_webui/routers/chats.py` (snippet route `/{id}/search/snippet`). `Chat.svelte` keeps drafts in `sessionStorage`, so they do not survive a browser restart. Read in the fork on 2026-12-05 (commit `f4cd6d25c`): `Sidebar/RecursiveFolder.svelte` (folders inside folders by `parent_id`; `getDropPosition` gives before, inside or after from the upper and lower quarters of the row; `onDrop`, `onItemMove`, `createSubFolderHandler`), `Sidebar/Folders/FolderModal.svelte`, `common/DragGhost.svelte`, `icons/Folder.svelte`, `icons/ChatBubble.svelte`, `utils/marked/citation-extension.ts` (matches `[1]`, `[1,2]` and `[1#x]`), `Markdown/SourceToken.svelte` (an inline chip with the site of the first source and "+k", a card with previous and next), `layout/Navbar/Menu.svelte` (Download of a chat with `saveAs` of `file-saver`, Copy with `copyToClipboard`), `chat/ModelSelector/Selector.svelte` (Fuse.js with `threshold: 0.4`). |
| `LC` | `LibreChat-AI/LibreChat` `client/src/`: `utils/convos.ts` (`getGroupName`), `hooks/useKeyboardShortcuts.ts`, `components/Nav/SearchBar.tsx`, `components/Conversations/ConvoOptions/ConvoOptions.tsx`, `utils/drafts.ts`, `hooks/Messages/useBuildMessageTree.ts`. Its copy keys differ from ChatGPT and Open WebUI: `Ctrl+Shift+;` copies the last response, `Ctrl+Shift+K` copies the last code block, and `Ctrl+Shift+/` shows the shortcut list. ui.md does not take these keys from LC. |
| `LCPP` | `ggml-org/llama.cpp` `ui/apps/chat/src/lib/`: `hooks/use-keyboard-shortcuts.svelte.ts`, `types/database.d.ts` (`currNode`, `parent`, `children`). |
| `GPT-D` | `help.openai.com` articles 6825453 (release notes: shortcut list and copy last code block 2023-08-03, Branch in new chat 2025-09-03, Pinned holds chats and projects 2026-06-18), 10056348 (search: titles and text, archived chats in results, filters Chats, Images, Documents, Projects), 8809935 (archive; delete with a delete-files option), 8914046 (temporary chat: save, Personalized or Unpersonalized, GPTs, retention up to 30 days). |
| `CDX` | `learn.chatgpt.com/codex/projects`, `learn.chatgpt.com/codex/notifications` (Activity: unread, running, waiting for a response; Mark all as read; key `Ctrl+Alt+U`). |
| `CCD` | `code.claude.com/docs/en/desktop` (permission cards, Group and sort, parallel sessions, notification when a session ends out of view, keys `Ctrl+Tab`, `Ctrl+Shift+Tab`, `Ctrl+N`). |
| `CL` | `support.claude.com` articles 17153992 ("What are artifacts and how do I use them?": edit an earlier message to make a version), 8230524 (rename, delete). |
| `EXP` | `chatgpt-web-export` revision `7e0d479`: `library.py` (`needs_detail_fetch`, `entry_is_complete`, `relocate_entry`), `sync.py` (`sync_library`, `collect_index`), `config.toml` (`list_limit` 100, `detail_pause_seconds` 5.0). The index hash covers `id`, `title`, `create_time` and `update_time`; project membership is not in it. `sync_library` refuses more than `max_detail_fetches` (default 100) body reads in one run. |

Not confirmed in an official source, and marked `?` in ui.md where used: the
full shortcut table of ChatGPT, its edit field, the sidebar
sections and branch navigation of Claude, and state icons for each session in
Claude Code desktop. MathJax on each candidate base is tested in a spike; see
the next section.

### Mathematics with MathJax (spike 2026-12-02)

A built Vite application with the chain below rendered inline and display
mathematics in headless Chromium at 1440x900. The screenshots were inspected.

| Part | Version and use |
|---|---|
| `@assistant-ui/react` | 0.15.38, `useExternalStoreRuntime`; `MessagePrimitive.Parts components={{ Text: MarkdownText }}` |
| `@assistant-ui/react-markdown` | 0.14.26 (with `react-markdown` 10.1.0): `<MarkdownTextPrimitive remarkPlugins={[remarkMath]} rehypePlugins={[rehypeMathjax]} preprocess={fenceDisplayMath} />` |
| `remark-math` | 6.0.0, in `remarkPlugins` |
| `rehype-mathjax` | 7.1.0, default export (SVG output), in `rehypePlugins`. It depends on `mathjax-full` 3.2.1 (MathJax 3), not on MathJax 4 (`@mathjax/src` 4.1.3). |

- Rendering is synchronous in the `react-markdown` pass. No typesetting of the
  DOM follows. `rehype-mathjax` adds its own `<style>`; no CSS import is needed.
- Build define: `mathjax-full/js/components/version.js` calls `eval('require')`
  when `PACKAGE_VERSION` is not defined. In a browser bundle that gives
  "require is not defined", and nothing renders. The Vite configuration must
  have `define: { PACKAGE_VERSION: JSON.stringify("3.2.1") }`.
- Display delimiters: ChatGPT writes `\(…\)` and `\[…\]`.
  `normalizeMathDelimiters` (exported by `@assistant-ui/react-markdown`, passed
  through `preprocess`) changes them to `$` and `$$`. `remark-math` 6 parses a
  `$$…$$` on one line as inline mathematics, so a one-line `\[…\]` renders at
  inline size and left-aligned. This also affects the documented KaTeX path.
  The `preprocess` step therefore first puts each `$$` on a line of its own,
  then calls `normalizeMathDelimiters`:

  ```ts
  text.replace(/\\\[([\s\S]+?)\\\]/g, (_m, b) => `\n$$\n${b.trim()}\n$$\n`)
      .replace(/^\$\$([^\n$]+)\$\$$/gm, (_m, b) => `$$\n${b.trim()}\n$$`)
  ```

  With this step the test page had 4
  `mjx-container` elements, 2 of them `display="true"`; without it, 4 and 0.
- Streaming (12 characters each 150 ms into the external store, `isRunning`
  true): finished formulas stay rendered while text arrives; an open `$` shows
  its TeX text for a short time; an open `$$` block renders its partial body as
  display mathematics until it closes. Without the `preprocess` step a one-line
  `$$…$$` changes from display (open) to inline (closed).
- Bundle: about 2.5 MB of JavaScript in one chunk, mostly MathJax SVG output and
  TeX packages.
- Limits: tested in Chromium at desktop width only, SVG output only (CHTML
  output needs `chtml.fontURL`). The `preprocess` expressions are from the
  spike and are not tested on code spans that contain `\[` or on currency `$`.
- Sources: `https://www.assistant-ui.com/docs/guides/latex.md`;
  `https://www.assistant-ui.com/docs/runtimes/custom/external-store.md`;
  `https://raw.githubusercontent.com/remarkjs/remark-math/main/packages/rehype-mathjax/readme.md`;
  the installed sources `@assistant-ui/react-markdown/dist/preprocess.d.ts`,
  `rehype-mathjax/lib/create-renderer.js` and
  `mathjax-full/js/components/version.js`.

On the Open WebUI base (spike 2026-12-04) the `marked` extension
`utils/marked/katex-extension.ts` finds the formulas and gives the display
mode of each: `\(…\)`, `\[…\]` and `$…$` rendered in the spike. No delimiter
step is necessary. `Markdown/KatexRenderer.svelte` renders each token; the
fork renders there with `mathjax-full` 3.2.1 (`TeX` with `AllPackages`, `SVG`
with `fontCache: 'none'`, `liteAdaptor`), adds the style sheet of the output
to the page once, and has the same `PACKAGE_VERSION` define. Open WebUI shows
a user message as Markdown, so a `$…$` in a user message renders as a
formula; `assistant-ui` shows a user message as text. On each base the
Tailwind reset makes each `svg` a block, and the rule
`mjx-container > svg { display: inline; }` returns an inline formula to its
line.

### Open WebUI as a ready interface (source read 2026-12-02; the frontend ran in the spike of 2026-12-04)

| Need | Open WebUI | Gap |
|---|---|---|
| Conversation tree | `chat.history = {currentId, messages{id → parentId, childrenIds, role, content}}` | None in shape. The backend body (`mapping[id] = {parent, children[], message}` plus `current_node`) maps one to one. |
| Import of exported chats | `convertOpenAIChats` in `src/lib/utils/index.ts` detects `mapping` | It drops `system` and `tool` messages and makes one chain from the branches. A converter of our own is necessary. |
| Write from outside | `POST /api/v1/chats/import`, `POST /api/v1/chats/{id}` | Import does not keep the ChatGPT conversation id: `_chat_import_form_to_chat_model` sets `id = str(uuid.uuid4())` (`backend/open_webui/models/chats.py`, read 2026-12-02 at `926f826eae`). A separate map from ChatGPT id to Open WebUI id is necessary. |
| Live update of an open view | Socket events `chat:reload`, `chat:messages`, `chat:message:delta`, `chat:message`, `chat:title`; `POST /api/v1/chats/{id}/messages/{message_id}/event` | Not run. |
| Tool calls | Messages carry `function_call` and `function_call_output` items | A mapping from the recorder is necessary; the rendering is not tested. |

Open WebUI is a SvelteKit application with a Python server and its own
database. Its composer sends to its own model backends. Its license (read
2026-12-03 at `926f826eae`) permits use, change and redistribution of the code
with the copyright notice and the license text. Its branding clause does not
apply to a deployment with 50 or fewer end users. A changed copy that hosts
ChatGPT chats is a fork: its chat store reads from the replica or is fed by
it, and its send path calls the operations of the local service.

## Required empirical work

| Area | Evidence needed before implementation acceptance |
|---|---|
| Account and session | Real account/workspace identity, authorized session establishment and renewal, expiration/revocation, entitlement and rejection semantics. Direct service requests with the official frontend absent. If a provider requires an interactive auth ceremony, keep it separate from the chat runtime; never bypass protections. |
| Discovery and sync | Actual list/archive/project/search paging and ordering, available update indicators and delta/message endpoints, true deletion vs. inaccessible results, branch/current-node semantics, quota and Retry-After behavior. |
| Writes | Real new/existing request and response identities, parent, versions and `new_branch`, model/effort and context fields, edit/regenerate/stop and management mutations, refusal and error semantics. Verify accepted mutation against independent stored records. |
| Streaming | Actual event grammar and ordering, message identity/delta application, structured content/tool events, terminal and error evidence, disconnect/resume behavior, cursor/idempotency only if observed. |
| Rich interaction | Actual attachment upload/metadata/retrieval lifecycle, content schemas, available model controls, tools/connectors and consent/permission workflows. Do not manufacture unsupported feature availability. |

Investigate with DevTools network recording and actual call-site/source
inspection, including lazy modules and their request/response transformations.
Use small authorized disposable conversations and compare wire observations
against later server records. For each operation record date, source/code
reference (including bundle build/hash if available), method, schema, response
and error classes, evidence level, account prerequisites and test references.
Redact credentials, real identifiers and private content from committed
evidence. Generate the machine-readable catalogue via its existing generator
and capture only relevant authorized visible state. Do not commit scraped
website bundles, private data or credential material.

## Decisions

- Interface base: two candidates, and the spike selects between them by a
  measurement. The rule is the construction requirement of spec.md: the base
  that leaves the least new code for FR-001 to FR-014. The source reads above
  give this comparison. They are reads of the documentation and the source,
  and they were made before a candidate ran with account records.

  | | `assistant-ui` with its external-store runtime | Fork of Open WebUI whose chats come from the replica |
  |---|---|---|
  | Supplies | Thread, composer, message actions, branch picker, attachments, tool approval and thread-list elements; examples for an external store, a custom thread list and a resumable stream. It takes a message tree with `id` and `parentId`, the shape of the replica graph, and it keeps the branch head outside the component. The MathJax chain ran in the spike above. | A complete application: sidebar, message controls, keys, a conversation tree in the shape of the backend body, and a live update of an open view through socket events. The owner named it as a likely base on 2026-12-02. |
  | Needs new code for | Each view that is not a thread or a thread list: search, settings, projects, archived chats, the Activity view and the views of ui.md section 15, composed from its elements and from copied components. | The supply of its chat store from the replica (with a map of ids, because its import gives each chat a new id), a converter of its own (its import drops `system` and `tool` messages and the branches), a send path to the local service in place of its model backends, MathJax in place of KaTeX, and the views of ui.md section 15. |
  | Brings to remove or keep | No server and no storage. | A Python server and a second database beside the replica. |

  The reads do not show which base leaves less new code. The spike (T027,
  T028) builds both to the same result, and that result has the parts in
  which the two differ: the sidebar lists (recent, pinned, projects,
  archived), local search, a real conversation with mathematics that MathJax
  renders, a real branch, the settings view, and a send from the composer that
  reaches the send route of the local service. The measure is the count of
  lines that were written for this client to reach that result on a base;
  copied lines and removed lines do not count. The base with the smaller count
  is the base. This section then records the two counts and the result, and
  ui.md takes the source keys of that base.

  Result (2026-12-04): the base is the fork of Open WebUI. ui.md has its
  source keys.

  | | `assistant-ui` | Fork of Open WebUI |
  |---|---|---|
  | Copy | Revision `d640d510` (the tag `@assistant-ui/react@0.15.38`); in this repository from commit `6e06ee5b` to commit `f437f29c` | `dzackgarza/open-webui`, branch `cos-spike`, from revision `926f826eae` (0.13.5) to commit `9bca81d94c` |
  | Lines written for this client | 530 | 222 |
  | Steps of `scripts/test-browser-chat-spike.ts` that pass | 8 of 8 | 8 of 8 |
  | Requests of one run of that check, all to the private origin | 11 | 242 |
  | Written parts | The Vite application around the copied example: a store for the LOCAL routes, the runtime provider, the page with the search and settings dialogs; sidebar sections for pinned chats, projects and recent chats in the thread-list element; the MathJax chain; the answer of the send route. | `src/lib/cos.ts`, a table in the place of `window.fetch` that answers each Open WebUI API path of the reached surfaces from the LOCAL routes, or with a constant for the session, the model and the empty collections; the send in `Chat.svelte`; MathJax in `KatexRenderer.svelte`; a build step that moves the inline scripts of the page to files for the content security policy of the private surface. |
  | Build | `vite build`: one script of 2.9 MB | `bun run cos:build`: two passes of about 80 and 95 seconds with a 6 GB heap, 111 MB of files. The upstream build script asks for a 12 GB heap. |

  Each count is the sum of the added lines between the two commits of the
  Copy row:

  ```sh
  git diff --numstat 6e06ee5b f437f29c -- interface/assistant-ui ':!interface/assistant-ui/bun.lock'
  git diff --numstat 926f826eae 9bca81d94c -- . ':!bun.lock'
  ```

  The first command runs in this repository and the second in a checkout of
  the fork. Commit `6e06ee5b` holds the `assistant-ui` copy with its comments
  removed and no other change. The lock files are not counted, and the
  written files of each base have the Prettier format of that base. The service lines are common to the two bases and are not
  counted. The check ran on each built base against the same conversation of
  the export library, which has two shown versions of one message, and
  mathematics with no dollar sign outside code.

  The comparison table above named a map of ids and a converter for the
  fork. The spike did not need the map: the fork reads through its API
  layer and not through the import of Open WebUI, so the ChatGPT
  conversation id is the chat id. The converter is the `chat` function of
  `src/lib/cos.ts`. These parts of the fork are not in the result and stay
  for the grafts: the controls of Open WebUI that have no LOCAL route
  (Workspace, Playground, Admin Panel, the chat menus, voice and model
  controls) still show, the socket of Open WebUI does not connect, and the
  branch that the owner selects is held in the page only.
- Spike data: the spike reads the export library, not the backend. The records
  are real, the format is the backend body format, and the spike adds no request
  load and needs no browser.
- Synchronization: port the change detection of `chatgpt-web-export` instead of
  a new design. Add only what the direct transport makes possible.
- Request-load rules (ui.md, L1 to L8): the references examined were
  `chatgpt-web-export` (`sync.py` `sync_library` and `collect_index`,
  `library.py` `needs_detail_fetch`, `entry_is_complete` and `relocate_entry`),
  the requests of the ChatGPT page (`docs/chatgpt-backend-api.md`: rate limits
  1 to 3, the send failures and the resume configuration of the
  page's scripts), `assistant-ui`, Open WebUI and LibreChat. The export tool
  supplies the change test, the list pages, the complete-copy test and the
  move with no body read. The page supplies the limits, the read after each
  turn and the recovery requests. `assistant-ui` has no store, and Open WebUI
  and LibreChat own their stores, so none of the three reads a rate-limited
  remote history and none supplies a rule. The one rule with no reference is
  the stop rule of the background list check, which exists because the
  replica already holds the pages that `collect_index` reads again. The
  30-second interval between request starts (`AGENTS.md`) is a rule of the
  extension and of the main app that runs its jobs; the owner set it in
  extension work on 2026-11-29. The bounds of this service are those of the
  export tool and of the page.
- Timed background list check: the service repeats the background list check
  (the sidebar list page 1, the pins list and the project sidebar page 1) at
  the times at which the ChatGPT page reads its sidebar list again with no
  owner action. This is the rule of this section for each bound: the bounds
  of the service are those of the export tool and of the page.
  `chatgpt-web-export` runs once for each call and gives no time, and
  task T013 looked for these times on 2026-12-24: the page has no timed read of
  its list (`docs/chatgpt-backend-api.md`, When the page reads its list again). The check runs while
  the service runs, with or without an open interface (FR-007). Its reads are
  the cheap reads of rule L4, which do not use the history-detail budget, and
  a body read follows only for a chat with change evidence (rule L3). Without
  this trigger, a change that another client makes while the local client is
  idle shows only at the next client start, the next local operation or an
  owner Refresh, and US3 asks that the service detects such a change. Because
  the page has no such read, the interval is 5 minutes: three cheap requests each 5 minutes, which is less
  than the page sends for one open chat (it polled `stream_status` alone 22
  times in one tab, `docs/chatgpt-backend-api.md`). The page also opens a
  user websocket (`celsius/ws/user`). Observed on 2026-12-24 (LIVE): with the
  topic `conversations`, it names a new chat (`conversation-created`) and a
  chat with a finished turn (`conversation-turn-complete`), also for turns of
  other clients. A rename, an archive and an unarchive by another client gave
  no event. So an event is change evidence for a new chat and a finished
  turn, and it does not replace the timer: only a list read shows a rename or
  an archive by another client.
- Local projects (owner decision, 2026-12-05): projects are a local tree, and
  a change of the tree or of the place of a chat makes no backend request
  (ui.md section 13). The fork already has the parts: Open WebUI folders nest
  by `parent_id` and take drops of chats and of folders
  (`Sidebar/RecursiveFolder.svelte`), and `src/lib/cos.ts` already answers
  the folder routes of the fork from `/api/projects`. The decisions that the
  owner did not state are these. The first tree copies the ChatGPT projects
  in name order, the order of the current project list, so the sidebar does
  not change on the first start. A ChatGPT project or a chat that the replica
  gets for the first time takes its place from the observed data; a later
  observed move does not change a local place, because the tree is the
  owner's and the observed data only seeds it. A local delete of a project
  keeps its chats, because a local change must not delete server records.
  The first send of a new chat carries the nearest linked ChatGPT project, so
  that the instructions and files of that project still apply.
- Fuzzy search of the Organize view: two references, one for each size of
  text. The titles (2,884 chats in the replica on 2026-12-05) are searched in
  the page with Fuse.js 7.1.0 (Apache-2.0; the version that `bun.lock` of the
  fork locks), a dependency of the fork that
  `chat/ModelSelector/Selector.svelte` uses. Fuse.js compares the query with
  each string at each query and keeps no inverted index, so it does not fit
  the message text: 67 MB in
  the replica's text index on the same day. The message text is searched in
  the service with MiniSearch 7.2.0 (MIT), an in-memory inverted index with
  fuzzy terms (`fuzzy`, an edit distance as a share of the term length),
  prefix terms and a search restricted to named fields (`fields`). One
  document for each chat with the fields `user` and `assistant` gives the
  three scopes of the view. The SQLite FTS5 table of the Search dialog
  (section 3) matches terms exactly and has one text column for both roles,
  so it gives neither the fuzzy match nor the scopes.
- Filters of the Organize view: the owner asked for easy filters and named
  none. The filters are this specification's choice, made from the lists
  that the client already has: the project of the chat (section 13, with its
  sub-projects, as a project row shows them), the archive state (from the
  Archived chats view of section 2) and the local pin (from the Pinned list
  of section 2).
- Citations: the service resolves the private-use markers, the `<Cite>`
  elements and the lenticular markers, and removes the cited-span characters
  (`docs/chatgpt-backend-api.md`, Citation markers in message text), because
  only the service holds the whole mapping; the tool messages of the turn
  and the component results of `model_dil_v2`, which resolve `<Cite>` refs,
  are not in the shown body. It gives
  the interface one private-use form with positions in the source list, and
  the fork's citation extension matches that form. The `[1]` form of the
  Open WebUI extension is not used: in replies with mathematics `[0,1]` is
  an interval, and the extension would take it for a citation.
- ChatGPT components (ui.md section 4, row ChatGPT components): the service
  runs the program of `model_dil_v2` and the interface renders its result,
  as the page does (owner decision 2026-12-05: the program is trusted content
  from OpenAI; no sandbox). The text part cannot hold an element that the
  program builds with a loop or an expression, such as most SVG diagrams
  (T030). The service gives the result in the tag form of the text part, not
  in the Markdown of `fallbackMarkdown`, because `fallbackMarkdown` drops the
  layout, the charts and the images; so one interface parser reads the
  result of a program and the text part of a reply with no program. The tags
  are read
  by a `marked` extension on the model of the fork's `details` tokenizer
  (`utils/marked/extension.ts`), because the content of a tag is Markdown
  that the same pass must render. `micromark-extension-mdx-jsx` (MIT), the
  MDX parser of JSX in Markdown, is the reference for the tag grammar; it is
  not used, because the fork parses Markdown with `marked`, not `micromark`.
  Charts use `chart.js` (MIT, already a dependency of the fork, 4.5.1 in its
  `bun.lock`). Icons use `@lucide/svelte` (ISC, 1.87.0, for Svelte 5), a new
  dependency of the fork: the `icon` names of the replies (`arrow-down`,
  `check-circle`, `refresh-cw`, `git-branch`, `code-2`, …) are Lucide names
  and aliases (the page maps them to its own icon set), and the fork's own
  icons are a small fixed set.
- Models with no reference: three models of [machines/](machines/) have no
  reference implementation, because each exists only for the replica or the
  operation journal. They are the stop rule of the background list check
  (`ListRead.tla`), the lifecycle of a metadata mutation (`Mutation.tla`) and
  the Pending change mark (`ChatMark.tla`). The owner approved the three on
  2026-12-03, and confirmed the spike on both candidate bases on the same day.
- Build an independently owned backend transport (both read and write), not an
  adapter that forwards to the native website or an alternative use of the
  public model API. If a direct authorized protocol operation is not yet
  understood, investigate and verify it; keep the requirement open rather
  than silently substituting a composer.
- A durable transactionally updated local graph replica is required. Shared
  history-detail limits make cache-first reads and incremental reconciliation
  functional requirements, not optional performance work. The actual delta and
  resume semantics remain evidence-dependent.
- Use real incremental upstream events and local durable operation identities.
  Never infer acceptance from UI text, elapsed time, an HTTP 200 alone or an
  enqueued command; reconcile against the real account. Do not assume server
  idempotency without evidence.
- Keep the private owner-only socket/SSH entry point and explicit operation
  routes; no generic credentialed upstream proxy. Session establishment may
  use an authorized interactive flow, but reading, writing, streaming, sync and
  recovery must work independently of the official frontend.
