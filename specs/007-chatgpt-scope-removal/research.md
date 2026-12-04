# Research: inventory of the controls, and the semantics of a temporary chat

## Method

The inventory comes from two sources:

1. [ui.md](../003-browser-chat/ui.md) of feature 003 at revision `92ab3ff6` of this
   repository: sections 1, 2, 8, 9, 15 and the request-load tables of rule L8.
2. The rendered interface of the Open WebUI fork (`dzackgarza/open-webui` ([UPSTREAM.md](../../interface/open-webui/UPSTREAM.md)),
   branch `cos-spike`, revision `f4cd6d25c`), served by the local service at
   `http://127.0.0.1:8780` on 2026-12-05. A headless Chromium (Playwright) opened the
   page, opened each menu, popover and Settings group, and listed each visible button,
   menu entry, tab, field and switch with its accessible name. The script aborted each
   request other than `GET`, so it changed no state of the service. The source file of
   each control is named below.
3. The source of the fork at the same revision, for the controls that the run did not
   open: the project dialog, the Settings tabs that the dialog filters out, and the
   composer menus that the configuration of the fork turns off. Each such row says
   "source".

Two classes are in scope:

- **Class A, features only for the ChatGPT.com website**: the features that the owner
  named: the profile and the account, Upgrade plan, Personalization, Help, and the
  system prompt.
- **Class B, features for other or local models**: a control that sets or uses what the
  Open WebUI server does with a model that it hosts: the model parameters ("advanced
  params"), the system prompt, and the controls that give content to the prompt
  pipeline of that server (its retrieval store, its speech-to-text model, its file and
  chat store). The ChatGPT send has no field for any of them: the body of
  `f/conversation` has `action`, `model`, `thinking_effort`, `conversation_id`,
  `parent_message_id` and `messages` (`docs/chatgpt-backend-api.md`, the send request,
  WIRE).

## Inventory and disposition

### Rail: the profile control (ui.md section 1, rows Account and Usage)

| Control | Source | Class | Disposition |
|---|---|---|---|
| Profile avatar with the initials of the account | ui.md section 1 Account; `OW` `layout/Sidebar.svelte` ("Open User Profile Menu") | A | Removed. The rail gets a Settings button in its place (spec FR-001). |
| Menu entry Account (name and plan label) | ui.md section 1; `OW` `layout/Sidebar/UserMenu.svelte` | A | Removed |
| Menu entry Upgrade plan | ui.md sections 1 and 15; `UserMenu.svelte` | A | Removed |
| Menu entry Personalization | ui.md section 1; `UserMenu.svelte` | A | Removed |
| Menu entry Profile (with the streak) | ui.md section 1; `UserMenu.svelte` | A | Removed |
| Menu entry Help | ui.md sections 1 and 15; `UserMenu.svelte` | A | Removed |
| Menu entry Settings | ui.md section 1; `UserMenu.svelte` | none | Kept: it becomes the Settings button of the rail. |
| Usage button and its menu | ui.md section 1 Usage | none | Kept: the quota windows of the account limit the sends of this client. |
| Reads when the profile menu opens: `profiles/me/stats/streak`, `user_segments`, `pageConfigs/usage_limits`, `wham/accounts/check` | ui.md L8, owner-action table | A | Removed with the menu |

### Settings dialog (ui.md section 9)

| Group or control | Source | Class | Disposition |
|---|---|---|---|
| Personalization: Custom instructions (Edit), Memory (Manage) | ui.md section 9 and section 15 rows Custom instructions and Memory; `OW` `chat/Settings/LocalCopy.svelte` group `cos_personalization`; `chat/SettingsModal.svelte` tab `personalization` | A | Removed, with the reads `memories?include_memory_entries=true` and `memories/about_you/summary/stream` of section 15 and the memory state of a chat in its header (section 15, Memory) |
| Account: account id, workspace, plan, session state, sign-in step, Refresh | ui.md section 9 Account; `LocalCopy.svelte` group `cos_account` | none | Kept: it is the state of the session of this client (spec 003 FR-001: the session file, the account partition of the replica, "Sign-in necessary"), not a profile of the ChatGPT.com account. It edits nothing. |
| Usage: quota windows, Refresh | ui.md section 9 Usage | none | Kept: as the Usage button. |
| General, Archived chats, Shared links, Cache, Synchronize, Activity log | ui.md section 9 | none | Kept |
| Audio (speech-to-text and text-to-speech engines and voices) | source: `chat/SettingsModal.svelte` tab `audio`, `chat/Settings/Audio.svelte`; the list `sectionNine` of the same file leaves it out of the dialog | B | Removed: the engines are those of the Open WebUI server. Its tab entry and `Audio.svelte` are deleted. |

### Composer (ui.md section 8)

| Control | Source | Class | Disposition |
|---|---|---|---|
| Model controls button (knobs icon) and its popover "Controls" | `OW` `chat/MessageInput/ModelControls.svelte`, `chat/Controls/Controls.svelte` | B | Removed (its whole content is in the rows below) |
| System Prompt field | `Controls.svelte` | A and B | Removed: the owner named it; the ChatGPT send has no system prompt field. |
| Advanced Params: Stream Chat Response, Stream Delta Chunk Size, Function Calling, Reasoning Tags, Seed, Stop Sequence, Temperature, logit_bias, max_tokens, top_k, top_p, min_p, frequency_penalty, presence_penalty, mirostat, mirostat_eta, mirostat_tau, repeat_last_n, tfs_z, repeat_penalty, use_mmap, use_mlock, think, format, num_keep, num_ctx, num_batch, num_thread, num_gpu, keep_alive (the last seven marked "(Ollama)"), Add Custom Parameter | `OW` `chat/Settings/Advanced/AdvancedParams.svelte`, `CustomParams.svelte` | B | Removed: parameters of a model that the Open WebUI server hosts; the ChatGPT send has no field for them. |
| Advanced Params: Reasoning Effort | `AdvancedParams.svelte` | B | Removed: the ChatGPT field `thinking_effort` that it would set is set by the power control (below), which is the one control for it. |
| Power control ("Select ChatGPT model": Instant, Medium, High, Extra High, Pro) | ui.md section 8, Model and effort; `OW` `chat/CosPower.svelte` | none | Kept: it sends `model` and `thinking_effort`, real fields of the send. |
| "+" menu: Upload Files | ui.md section 8, Attachments; `OW` `chat/MessageInput/InputMenu.svelte` | none | Kept: the attachment upload of the send. |
| "+" menu, Capture: Screenshot | `InputMenu.svelte`; `MessageInput.svelte` `screenCaptureHandler` gives the image to `inputFilesHandler` and the upload of this client | none | Kept: it makes an image attachment that the send carries. |
| "+" menu, Capture: Record, Capture Audio | `InputMenu.svelte`; `chat/MessageInput/VoiceRecording.svelte` (speech-to-text of the Open WebUI server) | B | Removed: the speech-to-text model of the Open WebUI server writes the text. ChatGPT's own Dictate control is the composer's Dictate (ui.md section 15). |
| "+" menu, Attachments: Attach Webpage, Attach Files, Attach Knowledge, Reference Chats (and Attach Notes where the notes feature is on) | `InputMenu.svelte` (`chat.attach_webpage`, `chat.attach_knowledge`, `chat.reference_chats`) | B | Removed: each gives content from the Open WebUI server (a web page that it reads, its file store, its knowledge store, its chats and notes) to the prompt pipeline of that server. The ChatGPT send has no field for them. |
| Integrations menu: Web Search, Image Generation, Video Generation, Code Interpreter, Tools, Skills, the filter toggles; and the Machine menu | source: `chat/MessageInput/IntegrationsMenu.svelte`, `chat/MessageInput/MachineMenu.svelte`, slots of `InputMenu.svelte` in `chat/MessageInput.svelte`; not rendered, because the configuration of the fork (`src/lib/cos.ts`, `features`) turns on none of their flags and the tool and skill stores are empty | B | Removed: each turns on a function or a tool server of the Open WebUI server. The two files and their slots are deleted. |
| Chat Variables button (`#chat-variables-button`) | source: `chat/MessageInput.svelte`, shown when a selected model of the Open WebUI server has a `chat_variables_schema`; not rendered | B | Removed: variables of the prompt of a model that the Open WebUI server hosts. The button and its `chatVariables` event are deleted. |
| Valves button (`#model-valves-button`) | source: `chat/MessageInput.svelte`, shown when a selected model of the Open WebUI server has `has_user_valves`; not rendered | B | Removed: settings of a function of the Open WebUI server. The button and its modal are deleted. |
| Tools (the tools and connectors that the account permits) | ui.md section 8, Tools | none | Kept: a ChatGPT control (`enabled_tools` of the account); its request waits for T013. The fork has no Tools control yet; it becomes an entry of the "+" menu (spec FR-002). |
| Dictate | ui.md section 15, Dictation and voice | none | Kept: a ChatGPT control ("not available yet"). |
| Temporary chat | ui.md section 8 | none | Kept: a ChatGPT feature; see the temporary-chat review below. Its choice Personalized or Unpersonalized is kept: it is a choice of the send of a temporary chat (help article 8914046), not the Personalization settings. |

### Project dialog

Source: `OW` `layout/Sidebar/Folders/FolderModal.svelte`, opened by Edit of the menu of
the project home (`chat/Placeholder/FolderTitle.svelte`, `FolderMenu`).

| Field | Class | Disposition |
|---|---|---|
| Advanced: Machine, Working directory | B | Removed: a tool server of the Open WebUI server. |
| Advanced: Default Model | B | Removed: a model of the Open WebUI server; the ChatGPT model of a send is the power control. |
| Advanced: System Prompt | A and B | Removed: the owner named it; the ChatGPT send has no system prompt field. The instructions of a ChatGPT project are Project settings (ui.md section 15). |
| Advanced: Knowledge (files of the project) | B | Removed: the knowledge store of the Open WebUI server. |

### Section 15 of ui.md

| Row | Class | Disposition |
|---|---|---|
| Custom instructions | A | Removed |
| Memory | A | Removed |
| Upgrade plan and Help | A | Removed |
| Project settings, GPTs and GPT chats, Shared links, Canvas, Image generation and library, Space and file library, Plugins, Sites, Dot, Dictation and voice, Scheduled tasks | none | Kept: views and features of the signed-in page that spec 003 (Scope) puts in scope; the owner's list does not name them. |

### Observations outside the two classes

The fork also shows controls that ui.md does not state and that neither class covers:
the Settings groups Keyboard and Data Controls (Import Chats, Export Chats, Archive All
Chats, Delete All Chats, Manage Files), and the Split screen and New tab controls of
the header. The source also has controls that the run did not show and that neither
class covers: the Settings tabs Notifications and About (left out by `sectionNine`);
the name, icon, description and background image of the project dialog; and the
dialog of input variables (`chat/MessageInput/InputVariablesModal.svelte`), which
opens when inserted text holds a `{{variable}}`. This feature does not decide them.

## Temporary chat in ChatGPT

Source: OpenAI help article 8914046, "Temporary chat in ChatGPT"
(<https://help.openai.com/en/articles/8914046-temporary-chat-faq>), read 2026-12-05,
marked "Updated: 3 days ago". Its statements:

- A temporary chat stays out of the chat history. If the owner does not save it, it does
  not appear in the history and cannot be reopened from the history after the owner
  leaves it.
- Before the first message the owner chooses Personalized (existing memories, custom
  instructions and plugins apply) or Unpersonalized (they do not). The choice cannot
  change after the conversation starts. Neither choice creates or updates memories
  while the chat is temporary.
- Save makes it a regular chat in the history; from then on it follows the settings of
  the account. Eligible uploaded files can go to Library or Space when it is saved.
- It is not used to improve OpenAI models while it is temporary. OpenAI can keep a copy
  for up to 30 days for safety purposes.
- It is available with GPTs; data that a GPT action sends to a third party follows the
  policy of that third party.

## The temporary chat in this client today

Read from the code at the revisions above (no live send):

- The fork shows the Temporary Chat button enabled (`components/chat/Navbar.svelte`,
  `#temporary-chat-button`; the Open WebUI store `temporaryChat`). The send of this
  client (`src/lib/cos.ts`, `start`, `POST /api/send`) carries no temporary field, and
  the service has no temporary handling (`src/main/browser-chat/`). A message sent with
  the button on therefore goes out as a regular chat. ui.md section 8 says that the
  send field of a temporary chat is not yet observed (T013 of feature 003); by the rule
  of ui.md (Sources), such a control has the state "not available yet".
- The stores of this client that can hold the content of a chat:
  - the replica (`src/main/browser-chat/replica.ts`, one SQLite file for each account):
    the table `chat` (title and gzip body), the full-text table `chat_text` (title and
    text), the table `send` (the text of each send), the table `draft` (the text of an
    unsent message), and the table `log` (ids and facts, no message text, FR-016);
    SQLite keeps deleted content in free pages and in the WAL file until they are
    overwritten;
  - the session recorder of the app (`src/main/session/recorder.ts`), which
    `src/main/browser-chat/evidence.ts` gives the user message text, the final reply
    text, the title and the tool evidence of each send of this client;
  - the export library of `chatgpt-web-export`, which the replica imports;
  - the storage of the interface origin in the browser (local storage, session storage,
    IndexedDB, Cache Storage), and the browser notification at the end of a reply
    (ui.md section 12);
  - the output of the service process (`console.error` lines name chat ids);
  - the temporary profile of the headless Chromium of each send
    (`src/main/browser-chat/challenge.ts`, `cos-challenge-*` in the temporary
    directory, removed at the end of the send), which prepares a request with a
    placeholder text.
