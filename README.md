<div align="center">
  <img src="extension/icons/icon128.png" width="88" alt="Chat On Steroids icon" />
  <h1>Chat On Steroids</h1>
  <p><strong>Give ChatGPT a controlled bridge to your computer.</strong></p>
  <p>Local files, commands, durable session history, Compact &amp; Resume, experimental worker chats, and optional Windows desktop control over MCP.</p>
  <p>
    <a href="../../releases/latest"><strong>Download</strong></a>
    · <a href="#three-minute-setup">Setup</a>
    · <a href="#permissions-and-security-boundaries">Security</a>
    · <a href="CHANGELOG.md">Changelog</a>
  </p>
</div>

<p align="center">
  <img src="docs/images/app-home.jpg" width="68%" alt="Chat On Steroids Home screen" />
  <img src="docs/images/extension-popup.jpg" width="23%" alt="Chat On Steroids Chrome extension" />
</p>
<p align="center">
  <img src="docs/images/app-chat.jpg" width="92%" alt="Chat On Steroids session timeline" />
</p>

Chat On Steroids is a Windows, macOS and Linux desktop app that exposes only the folders and capabilities you configure through a local MCP server. You keep using ChatGPT in the browser. The app is the permission boundary and local executor; the companion Chrome extension adds browser-side chat attribution, session capture, richer tool rows, Compact & Resume, and experimental multi-agent coordination. Screen/mouse/keyboard/clipboard automation remains Windows-only and is omitted from the macOS/Linux product surface.

## Download

| Platform | x64 | ARM64 |
| --- | --- | --- |
| **Windows** | [EXE](../../releases/latest/download/Chat-On-Steroids-Setup-x64.exe) | [EXE](../../releases/latest/download/Chat-On-Steroids-Setup-arm64.exe) |
| **macOS** | [DMG](../../releases/latest/download/Chat-On-Steroids-macOS-x64.dmg) · [ZIP](../../releases/latest/download/Chat-On-Steroids-macOS-x64.zip) | [DMG](../../releases/latest/download/Chat-On-Steroids-macOS-arm64.dmg) · [ZIP](../../releases/latest/download/Chat-On-Steroids-macOS-arm64.zip) |
| **Linux** | [AppImage](../../releases/latest/download/Chat-On-Steroids-Linux-x64.AppImage) · [DEB](../../releases/latest/download/Chat-On-Steroids-Linux-x64.deb) | [AppImage](../../releases/latest/download/Chat-On-Steroids-Linux-arm64.AppImage) · [DEB](../../releases/latest/download/Chat-On-Steroids-Linux-arm64.deb) |

Every package is architecture-specific and carries matching Electron/native dependencies, `tunnel-client`, ripgrep and the Chrome extension. Windows uses a per-user-capable assisted installer; macOS ships DMG/ZIP; Linux ships AppImage and Debian packages. **On Debian/Ubuntu, prefer the DEB.** The portable AppImage uses electron-builder's static launcher; if the host disables unprivileged user namespaces, that launcher can fall back to starting Chromium with `--no-sandbox` so the app can still run. On such restrictive hosts, use the DEB when you do not want that AppImage fallback. In packaged builds **Open extension folder** points at a stable per-user copy of the bundled extension, so Chrome's **Load unpacked** path survives AppImage remounts and app upgrades. A standalone [extension zip](../../releases/latest/download/Chat-On-Steroids-Extension.zip) is attached too for manual installs.

Every release includes [`SHA256SUMS.txt`](../../releases/latest/download/SHA256SUMS.txt). Verify an installer before running it, then compare the printed hash with the matching line in that file:

Windows PowerShell:
```powershell
Get-FileHash .\Chat-On-Steroids-Setup-x64.exe -Algorithm SHA256
```

macOS / Linux:
```sh
shasum -a 256 Chat-On-Steroids-macOS-arm64.dmg   # macOS
sha256sum Chat-On-Steroids-Linux-x64.AppImage   # Linux
```

### Beta, with real permissions

> **Fresh installs start with the full Core capability set enabled and read-only mode off.** Review the Home permission panel before connecting ChatGPT. **Run commands** can execute arbitrary programs as your logged-in OS user. Windows also starts the optional Desktop permissions enabled; macOS/Linux do not expose Desktop automation at all.
>
> Use a project folder, not your whole profile, drive or filesystem root. Work on code that is committed or backed up. Path containment is defence in depth, not a kernel sandbox. Release binaries are currently publisher-unsigned; OS/browser trust prompts are expected. See [Permissions and security boundaries](#permissions-and-security-boundaries) and [`SECURITY.md`](SECURITY.md).

## What it adds

| Area | What ChatGPT gets |
| --- | --- |
| Files | Bounded read/search plus preflighted multi-file text patches inside approved roots |
| Commands | Native shell processes and interactive terminal sessions, when enabled |
| Desktop | **Windows only:** screenshots, window/control inspection, mouse, keyboard and clipboard permissions |
| Sessions | Local durable history, real tool-call evidence and Compact & Resume |
| Workers | Experimental prime/worker chats with deterministic local routing |
| Goal loop | Optional: a second model writes your next message until the goal is met (needs an OpenRouter key) |

The app has no replacement chat UI and does not host a model. It runs quietly in the system tray/menu bar and bridges ChatGPT to capabilities on the computer you already use.

## Requirements

- **Windows 10/11**, **macOS 12 Monterey or newer**, or a modern desktop **Linux** distribution, on x64 or ARM64 matching the downloaded build.
- **Chrome 116+** if you want session attribution, Compact & Resume, Overwrite, or worker chats.
- **Linux:** a working Secret Service/keyring backend such as GNOME Keyring or KWallet when you use stored API keys or the companion extension. Electron's unencrypted `basic_text` fallback is deliberately refused.
- A ChatGPT workspace where **Developer mode** and custom MCP apps are available on the web. OpenAI currently documents full MCP support, including write/modify actions, as a **beta rollout for Business, Enterprise and Edu**; **Pro** can connect custom MCPs for read/fetch only. Business developer mode is admin/owner controlled, while Enterprise/Edu can additionally use workspace permissions/RBAC. Availability, policy and UI can change, so check OpenAI's current [Developer mode and MCP apps](https://help.openai.com/en/articles/12584461-developer-mode-and-mcp-apps-in-chatgpt) documentation if your workspace differs.

Use a normal ChatGPT conversation with the custom app enabled. OpenAI's built-in **Agent mode** currently does not use custom apps; Chat On Steroids' experimental worker chats are a separate browser-augmentation feature.

The recommended connection uses OpenAI's Secure MCP Tunnel. Release builds bundle a pinned, checksum-verified [`tunnel-client`](https://github.com/openai/tunnel-client/releases) for the installer's CPU architecture. An **explicit binary path you configure** wins; otherwise the bundled tested copy wins, with `PATH` / normal install locations used only as fallback. Cloudflare and self-hosted HTTPS tunnels remain available as alternatives.

## Three-minute setup

1. Install the build for your CPU and open Chat On Steroids.
2. **Review permissions**, then approve one or more project folders.
3. Create an OpenAI Secure MCP Tunnel and a restricted API key with **Tunnels: Read** and **Use**.
4. In ChatGPT on the web, enable Developer mode and create the Core app. On Windows, create the Desktop app too if you enabled screen/control/clipboard permissions. Your workspace admin may need to grant or enable Developer mode first.
5. In Chat On Steroids, press **Open extension folder**. In `chrome://extensions`, enable Developer mode, choose **Load unpacked**, and select that folder. Pairing is automatic.

The Setup tab tracks each hop and only marks it complete once that side of the chain has actually been observed.

### OpenAI Secure MCP Tunnel

1. In [Platform → Tunnels](https://platform.openai.com/settings/organization/tunnels), create a tunnel in the **same workspace you use in ChatGPT** and copy its ID (`tunnel_…`).
2. In [Platform → API keys](https://platform.openai.com/settings/organization/api-keys), create a **Restricted** key with only **Tunnels: Read** and **Tunnels: Use**.
3. Paste both into the Setup tab and press **Connect**.
4. In ChatGPT on the web, enable Developer mode from **Settings → Apps → Advanced settings**, or from the workspace Apps area. Business workspaces require an admin/owner; Enterprise/Edu may also require RBAC access from an admin.
5. Create a custom app, choose **Tunnel**, select the tunnel, review the discovered actions, and publish/enable it as your workspace requires.

For OpenAI tunnels, Core and the optional **Windows-only** Desktop surface use separate tunnel IDs because ChatGPT addresses each custom app as one endpoint.

### Cloudflare quick tunnel

Press **Connect**, copy the URL the app shows, and use it as the MCP server URL when creating the custom app in ChatGPT. The URL is public and its random path is the capability secret, so treat the complete URL like a password. It changes when the app restarts.

### Run your own tunnel

Point your own HTTPS tunnel at the loopback URL shown by the app and give ChatGPT the public equivalent, including the secret path.

After changing permissions or tool shape, refresh/review the custom app in ChatGPT, or recreate it if your workspace does not expose a refresh action, then start a new conversation. ChatGPT can retain the previously reviewed action set, so the desktop app does not pretend it can hot-rewrite an already cached schema.

### Experimental browser augmentation and OpenAI terms

The MCP connector uses ChatGPT's documented Developer mode and Secure MCP Tunnel path. The **companion extension is different**: it observes ChatGPT's web UI, records browser-rendered conversation state locally, and the experimental worker feature opens and seeds additional ChatGPT tabs. Those browser-augmentation paths are experimental and are **not a documented public ChatGPT automation API**. Depending on the account and workflow, OpenAI terms and policies around automated extraction, rate limits, access controls, safeguards and permitted use may apply. **Review the agreement that governs your account before using the extension or multi-agent mode.** Do not use these features to scrape or bulk-extract ChatGPT data, evade limits or confirmations, or bypass access and safety controls. See OpenAI's [Terms and policies](https://openai.com/policies/), [Services Agreement](https://openai.com/policies/services-agreement/) and current [Developer mode documentation](https://help.openai.com/en/articles/12584461-developer-mode-and-mcp-apps-in-chatgpt).

### Unsigned release builds

Release binaries are not yet publisher-signed, and macOS builds are unnotarized, so Windows SmartScreen, macOS Gatekeeper or your browser may warn about an unverified download. Apple-silicon Mach-O files can contain ad-hoc signatures required by the platform; those do not identify a publisher. Verify the SHA-256 first. On Windows, **More info → Run anyway** is the SmartScreen path; on macOS use the normal system-approved open flow only after verifying the file. If you do not want to run an unverified binary, [build from source](#building) instead.

## Permissions and security boundaries

Fresh installs intentionally start the **Core** surface fully enabled: file/search/write permissions, command execution, session recording and experimental multi-agent mode are on; read-only mode is off. Windows additionally enables the optional Desktop permissions. macOS/Linux force those Desktop capabilities off at runtime while preserving any stored Windows choices in a config moved between machines. Existing installs otherwise keep their stored choices.

The important boundaries are simple:

- **File tools are limited to approved folders.** Paths are validated and canonicalised before access. This is application-level containment, not an OS or VM sandbox; same-user filesystem races remain possible.
- **Commands are not folder-sandboxed.** `exec_command` starts in an approved folder but then runs with your normal logged-in user privileges and can reach anything that account can reach.
- **Desktop control is Windows-only and not folder-scoped.** Screen capture, mouse/keyboard input and clipboard access apply to the Windows desktop when their permissions are enabled.
- **The MCP server is loopback-only.** A random secret path protects each local connector. ChatGPT reaches it through the tunnel you configure; treat any complete public tunnel URL as a secret.
- **Secrets use Electron `safeStorage`**: DPAPI on Windows, Keychain on macOS, and a desktop secret store such as libsecret/KWallet on Linux. The app refuses Linux's unencrypted `basic_text` fallback and explains how to enable a keyring.
- **The browser bridge is separate and loopback-only.** It exists for the companion extension and does not expose file, command or settings routes.

Read-only mode is the fast kill switch for local mutation: it disables file writes, command execution, desktop control and clipboard writes while leaving read-only capabilities available. See [`SECURITY.md`](SECURITY.md) for reporting and scope.

## Connectors and tools

Chat On Steroids publishes Core everywhere and an additional Desktop app on Windows:

| Connector | Purpose | Current tool names |
| --- | --- | --- |
| **Core** | Approved files, search, patches, terminal, session lookup, workers, same-chat timers and independent recurring fresh-chat jobs | `workstream`, `cron`, `recurring_tasks`, `sleep`, `read`, `view_image`, `find`, `apply_patch`, `exec_command`, `write_stdin`, `session`, `agents`, `exec` |
| **Desktop** | **Windows only:** screen, windows, mouse/keyboard and clipboard | `observe`, `computer` |

Core declares thirteen possible names but exposes at most twelve at once because `find` is the no-shell search fallback and is mutually exclusive with the command pair. Desktop is optional and Windows-only. Revoking a permission takes effect immediately even if ChatGPT still shows a schema cached earlier; refresh the app in ChatGPT and start a new chat when you change the exposed tool shape.

The public tool contract and permission mapping live in [`docs/tool-surface.md`](docs/tool-surface.md).

## Session recording and the extension

Session recording is **on by default for new installs** and can be disabled. It stores the local history needed for the Chat timeline and `session` lookup under the app's per-user data directory: `%APPDATA%\chat-on-steroids\sessions\` on Windows, `~/Library/Application Support/chat-on-steroids/sessions/` on macOS, and `${XDG_CONFIG_HOME:-~/.config}/chat-on-steroids/sessions/` on Linux. The small Activity log is separate, capped, redacted and memory-only. Session retention defaults to 30 days.

The bundled Chrome extension adds browser-side conversation identity, page-visible transcript capture, richer tool rows, Compact & Resume, and worker-tab coordination. It runs only on `chatgpt.com` / `chat.openai.com` plus the app's loopback bridge ports. App and extension versions move together, so after updating the app, use **Reload** for the unpacked extension in `chrome://extensions`.

### Compact & Resume

For long recorded sessions, the app estimates context pressure locally. Fresh installs warn around **400k estimated tokens**, use **533k** as the limit marker, and enable automatic compaction at 400k. These are local estimates, not ChatGPT's private context counter.

Compact & Resume asks the current chat to write a handoff, stores it locally, opens a fresh ChatGPT conversation and rebinds the **same local session** to it. The original session remains intact if the handoff cannot be completed.

<p align="center">
  <img src="docs/images/composer-gear-sheet.png" width="52%" alt="Gear sheet beside the ChatGPT composer; in worker chats Auto-compaction and Goal are locked off and Compact and Resume is unavailable" />
</p>

### The goal loop (optional, off by default)

Long tasks are mostly you typing "carry on" for an hour. With the goal loop on, a second model
reads each answer ChatGPT finishes. The shipped prompt is deliberately eager: it keeps going while
any concrete task or question you actually asked for is not yet clearly completed or answered,
including requested checklist items the latest answer simply omitted. It stops only when ChatGPT
clearly presents the whole request as done and all requested questions as answered. That explicit
all-done claim is still authoritative, so the second model does not invent extra testing, polish
or follow-up after a genuinely finished task.

It runs only when a turn has genuinely finished. The strongest signal is ChatGPT's exact Fiber
`end_turn` evidence for the current response. When that bit is missing, the extension stays
conservative: Stop must remain gone through the four-second settle window, the answer and tool
rail must be quiet, no connector call may still be unanswered, and a fresh completed-message
action must belong to the exact terminal assistant section. Hidden tabs do not depend on a
throttled debounce timer to notice the final Stop removal. A message sent into a turn that is
still working would read as a correction to it, so ambiguous/interim states stay open.

**Give one chat a specific goal.** The gear beside the composer has an **add specific goal**
line under the Goal switch. Write what the chat has to reach, press Save, and the same loop
prompts towards that goal until it is reached, then stops without forgetting the goal text. A
goal is enough on its own: you do not have to turn the standing switch on as well. In a **New
Chat** it also writes the first message, so a goal is all you have to type. Goals are durable and
per-chat: reopening an old finished chat restores its goal in the UI without automatically
starting stale work, and **Compact & Resume transfers the same goal to the replacement chat** so
an unattended chain can keep pursuing it across multiple resumptions. The goal stays until you
clear or replace it. A worker chat spawned by an agent run cannot be given one — its prime already
writes its messages, and the sheet says so.

The loop also answers a turn ChatGPT cut short by itself, not only one it finished cleanly. A
turn you stopped by hand is still left alone: you are about to type something yourself.

What is sent is only your messages and ChatGPT's final answers. Tool calls, their results and
the commentary a turn produces while it works never leave the machine; a recorded session holds
file contents and command output, and none of that belongs in a chat message.

It needs an **OpenRouter API key**, which is stored encrypted alongside the app's other secrets
and never reaches the browser: the request is made by the app. Set the key, model, reasoning level
and editable system prompt under **Chat → Settings**; the prompt editor includes a one-click
restore to the eager-but-bounded shipped default. The model picker lists OpenRouter's catalogue newest first,
twenty at a time. The switch is also on the gear beside the ChatGPT composer, together with
automatic compaction. A finished or failed Goal status stays visible above the composer for the
finished turn, can be dismissed immediately with its top-right ×, and clears automatically when
you send the next prompt, open New Chat or switch conversations.

Goal decisions use OpenRouter strict JSON Schema with parameter-aware provider routing,
reasoning excluded from the returned response, and Response Healing for malformed JSON. The app
validates the result again locally: wrapped `NO_REPLY`, tokenizer markers such as
`<|begin_of_sentence|>`, reasoning tags, malformed schemas and empty normalized replies stop or
fail closed and are never typed into ChatGPT.

This spends your OpenRouter credit on every finished turn, and it sends messages to ChatGPT
without asking each time. Turn it off when you are not watching. The terms note in
[Experimental browser augmentation and OpenAI terms](#experimental-browser-augmentation-and-openai-terms)
applies here too.

### Multi-agent mode (experimental)

Fresh installs currently enable multi-agent mode with **two workers** by default; the hard maximum is eight. One prime chat can open worker chats and exchange brokered messages with them. Workers cannot message each other directly.

Workers are **reusable conversations**, not disposable one-shot tabs. When a worker reports its
result, or the app durably observes that its turn has naturally settled, it normally goes to
sleep and frees its worker slot while keeping the full ChatGPT conversation. Messaging that
sleeping worker wakes the same conversation again. If its tab is still open the extension reuses
and focuses that exact tab; if it was closed, the app reopens the stored `/c/<conversation>` and
types the prime's new instruction there as an ordinary user message. Waking consumes a free slot
and is refused before anything is queued or typed when no slot is available. At roughly 400k
recorded context tokens a worker becomes non-revivable after its next stop instead of being
reused indefinitely.

Worker chats **never Compact & Resume themselves**: automatic compaction is disabled for them and
the manual Compact & Resume action is unavailable. Reaching 400k does not interrupt or replace the
worker conversation; it may finish the live task and receive messages normally, then its next stop
becomes permanent and the same chat remains only as non-revivable history.

Sleeping workers belong to the **prime workstream's durable worker history**, not to a global
swarm lock. If the last working worker goes to sleep, that active run is parked immediately and
another prime workstream may start its own workers. The original prime still sees its own full
history in `agents action=status`, including sleeping and permanently non-revivable rows, can spawn
a fresh `worker-N` without reviving an older sleeper, and can later wake any reusable old worker in
its exact original chat once the global execution slot is free. Friendly ids such as `worker-1`
are scoped to that prime history, so two primes may each retain their own `worker-1` without
sharing identity or workspace. Compact & Resume may move the prime's browser frontend, but the
worker history and revival authority remain owned by the same prime workstream. Explicitly clearing the swarm is the action
that discards that retained ownership. Turning Multi-agent **off is only an execution pause**:
queued browser work is withdrawn and active workers are parked, but every prime-owned worker
history stays durable across disabled app restarts and is available again after re-enable.

Every ordinary Core/Desktop tool call requires an opaque `workstream_id`, obtained once from
the unscoped `workstream` identity-registration tool. `workstream action=start
workstream="<name>"` registers and claims a new logical repository/task identity for this
chat; `workstream action=continue workstream="<name>"` claims an already-registered one.
Either returns the `workstream_id` to carry on every subsequent ordinary call.

The workstream id routes recordings, workspaces, terminals and agent messages without
request headers. It is a cooperative routing identifier, so a model must never copy another
chat's id. A **new chat explicitly claiming** an ordinary workstream with
`workstream action=continue` may take over after two minutes without an admitted tool call,
even when automatic scheduling is paused. Running tool calls prevent takeover. This
model-initiated handoff is separate from the controller's five-minute recovery lease.
The new claim invalidates the previous token; already admitted old calls must settle
before the successor may execute.

The logical workstream is the provenance thread. Ordinary tool calls, terminal sessions and
the durable recorder session are grouped by that claimed workstream; ChatGPT conversation ids
and request-id/browser correlation do not determine ownership. The controller separately keeps
the current browser conversation, when known, only so it can route page observations and inject
continuation/recovery messages into the right frontend.

The app gives a stalled workstream one same-chat continuation push and a 30-second recovery
window. New activity cancels recovery; polling and the app's own continuation text do not renew
a lease. If recovery fails, the extension stops and archives the actual ChatGPT conversation,
accepts the successful archive mutation response, and the app opens a fresh frontend for the
same logical workstream.
The opening message includes the saved project context and generic instructions to read
AGENTS.md, TODOs and vault plans as needed, then begin the next unblocked DAG work.
Delivery or archival errors are exposed in workstream status. A bounded, unconfirmed archive
does not strand the workstream: the old owner is fenced, the replacement opens, and an exact
durable backend-archive obligation remains until the browser verifies and acknowledges it.
ChatGPT HTTP 429 retains that exact pending obligation through `Retry-After` (or a
conservative bounded retry delay) rather than making a new request every minute.
An uncommitted fresh-chat receipt that identifies a server conversation records an archive
candidate, but cannot archive it until a distinct successor binds: a failed ACK alone does
not prove the message never arrived. No title/age sweep archives user chats.

Scripts use the loopback bridge and its existing `state/local-token` bearer credential:

| Request | Body / result |
| --- | --- |
| `POST /workstreams/start` | `{ "id": "research", "context": "Work in /project; objective ..." }`; opens a chat, returning `commandId` |
| `POST /workstreams/auto-advance` | `{ "id": "research", "enabled": true }`; controls whether observed turn completion immediately drives the next managed turn |
| `GET /workstreams` | Owner conversation, phase, activity/expiry times, recovery attempts, pending command and error |
| `POST /workstreams/pause` | `{ "id": "research" }`; stops recovery and refuses its tool calls |
| `POST /workstreams/resume` | `{ "id": "research" }`; resumes a paused owner |
| `POST /workstreams/recover` | `{ "id": "research", "reason": "steward diagnosis" }`; same-chat recovery; an independently verified unarchived former claimant may also be identified exactly by `verifiedUnarchivedClaimant`, with the existing expected-row CAS fields |
| `POST /workstreams/replace` | `{ "id": "research" }`; immediately fences the current owner and enters the same archive/replacement path used after failed automatic recovery |
| `POST /workstreams/cron-release` | `{ "id": "research" }`; unpins a cron workstream when its original chat is unusable, cancels its schedules, and returns to manual continuation |
| `POST /workstreams/cron-recover` | `{ "id": "research", "expectedConversationId": "<observed chat>", "expectedLastActivity": 123, "minimumIdleMs": 300000 }`; owner-authenticated recovery of a verified non-executing cron owner, retaining the exact schedule and messages while fencing the old conversation and opening one successor |
| `POST /workstreams/cron-prune-duplicate` | `{ "id": "research", "expectedConversationId": "<active owner>", "keepJobId": "<job>", "removeJobId": "<duplicate>" }`; owner-authenticated removal of one byte-identical cron duplicate, refusing in-flight occurrences or an unrelated owner |

### Workstream cron mode: scheduled wake-ups in the same chat

Cron mode is an alternative to automatic continuation, not another form of it.
**One existing ChatGPT conversation retains its workstream claim.** After a
turn finishes, the app does nothing until one of its configured timers becomes due.
It then sends that timer's configured message as a new user turn into the **same
conversation**. It does not automatically advance, revive, archive, or replace
the chat, and other agents cannot reclaim its pinned workstream.
The current claimant must first print its `Workstream claim: wl_...` line so the
app can observe which exact conversation owns the workstream.

Controller-started workstreams, their continuations and replacements, and scheduled
messages require ChatGPT's native **Extra High** thinking effort. The browser
selects and verifies it before submitting, and refuses to send if it is unavailable.
This applies to app-delivered messages into an existing conversation; messages
entered directly in ChatGPT are unaffected.

The claimant manages schedules through the Core connector's `cron` tool with
its ordinary `workstream_id`:

```text
cron(action="enable", workstream_id="<current token>")
cron(action="set", after_seconds=600, message="Resume the current task.", workstream_id="<current token>")
cron(action="set", expression="0 9 * * 1-5", timezone="Asia/Taipei",
     message="Review the result and continue the proof.", workstream_id="<current token>")
cron(action="set", at="2026-11-24T09:00:00+08:00",
     message="Check the completed run.", workstream_id="<current token>")
cron(action="list", workstream_id="<current token>")
cron(action="remove", id="<job id>", workstream_id="<current token>")
cron(action="disable", workstream_id="<current token>")
```

`set` also accepts `id` to update an existing job. Exactly one of
`after_seconds`, `at` (ISO 8601 with explicit offset), or a five-field
`expression` is required. Cron recurrences use an IANA timezone (default UTC).
The app supports up to 32 jobs per workstream, including one-shot and recurring
schedules. Jobs and pending occurrences survive app restarts. Scheduled messages
are fenced to the claim, job occurrence and exact conversation; a stale or
cancelled occurrence cannot be sent. A scheduled message never presses Stop or
Reload while a chat is working. A confirmed failure before submission keeps the
same occurrence due for retry. An uncertain submission is checked against the
conversation recording. Job history retains the most recent 128 delivery attempts
with their due time, conversation, outcome, error and observed message ID when
available. A `skipped` history entry covers every scheduled time from its
`dueAt` through its `at`, inclusive. This records gaps when a prior delivery
or owner transfer spans additional ticks. A sent outcome requires the browser receipt and the recorded user
message to agree. The assistant response and work products establish what the
agent subsequently did.

If a released schedule loses its browser binding, the local owner can restore it
through `POST /workstreams/cron-recover`. Read the original unarchived
conversation's active branch. Take `observedClaimLine` from the assistant's
published claim message. Send that line with `restoreReleased: true`, the
workstream `id`, `expectedConversationId`, `expectedLastActivity`, and the
intended `expression`, `timezone`, and `message`. The bridge checks the
current claim and the last recorded claimant before it installs the schedule.
Only one occurrence per job may be outstanding; after it completes, the next
recurrence is calculated from the current time, avoiding missed-interval storms.

`disable` cancels jobs and returns the pinned workstream to **manual** continuation
without starting an automatic loop. If the original chat is unusable, the
owner-authenticated local controller can invoke `POST /workstreams/cron-release`
to unpin it.
Do not use `cron-release` as a recovery mechanism: it intentionally destroys
the schedule. For an independently diagnosed, non-executing but responsive cron
owner, use `POST /workstreams/cron-recover` with the current conversation ID
and last-activity generation from `GET /workstreams`. It refuses stale
observations, recent successful work, and calls still in flight. The existing
cron-transfer machinery preserves every registered schedule and prompt across
failed browser delivery and transfers ownership to only one successor.
The replacement's opening message supplies a private `workstream` argument
for its `action=continue` call. Retrying that argument returns the same claim
until the app observes the assistant's claim line. If the replacement ends its
turn without establishing ownership, the local controller can recover that
idle chat through the same endpoint while retaining the calendar.
If the browser loses the handoff acknowledgement, the original invitation can
still be claimed. After checking the actual chat and work, the operator can
send `id` and `supersedeUnclaimedCommandId` to `/workstreams/cron-recover`.
This revokes that exact unclaimed invitation before opening a replacement.
If a legacy cron assignment has already lost its schedule after a release,
the same authenticated endpoint also accepts `restoreReleased:true` and the
original `expression`, `timezone`, and `message` alongside the current
conversation ID and activity generation. This exceptional restoration is
limited to a recorded post-terminal assignment with one existing successor;
it installs one job, never another orchestration workstream, and refuses
duplicate restoration.

### Recurring tasks: system cron starts a fresh chat on every occurrence

**Distinct from `cron` mode:** `recurring_tasks` stores a reusable task definition,
and the operating system's cron scheduler launches a **new ChatGPT conversation** on
each scheduled occurrence. Every run gets its own logical workstream, so a new run
does not take over a prior run even when they work on the same repository. A task
may opt into auto-advancement **within that run**; it never automatically continues
an earlier scheduled run's conversation.

The Core `recurring_tasks` tool offers `set`, `list`, `enable`, `disable`,
`delete` and `run_now` actions. The caller uses its ordinary `workstream_id`.

```text
recurring_tasks(action="set",
    title="Daily research audit",
    prompt="Independently audit the research repository for unsupported mathematical claims. File concrete findings in GitHub.",
    expression="0 9 * * 1-5",
    timezone="Asia/Taipei",
    workspace="/research",
    workstream_prefix="research-audit",
    auto_advance=false,
    workstream_id="<current claim>")
recurring_tasks(action="list", workstream_id="<current claim>")
recurring_tasks(action="run_now", id="<task id>", workstream_id="<current claim>")
recurring_tasks(action="disable", id="<task id>", workstream_id="<current claim>")
```

An authenticated local program can also manage definitions through
`GET /recurring-tasks` and `POST /recurring-tasks/set`, `/enable`,
`/disable`, `/delete`, and `/run`. The app adds one explicitly marked
`* * * * *` entry to the user's actual crontab while any task is enabled,
preserving every unrelated crontab line. The installed runner calls the
localhost-only `POST /recurring-tasks/tick` endpoint with the existing local
sender credential. The bridge evaluates each conventional five-field cron
expression in the task's own IANA timezone, rather than relying on the system
cron timezone. A minute is reserved durably **before** opening its fresh
browser chat. A repeated tick for that minute does not create another run.

Tasks and their bounded run histories survive daemon restarts. Run status
distinguishes a queued browser command, an ACK, the recorder-verified exact
first ChatGPT user message, failures and unconfirmed delivery. Deleting or editing a task
invalidates queued earlier occurrences; earlier completed chats remain
independent history. No missed-minute catch-up storm is generated if the daemon
or host was offline.

Controller-started workstreams auto-advance by default. A `completed` turn queues the next
workstream prompt **only if that workstream completed a successful ordinary connector call
since the previous turn boundary**. Claiming a workstream, receiving a rejected tool response,
and emitting an assistant reply do not constitute execution. A completed turn without that
evidence retains the `active` workstream and tool capability, reports
`auto_continue_without_successful_tool`, and schedules no more automatic prompts.
A steward can correct the obstruction and continue the existing chat without a new claim
or replacement. The external watchdog respects this diagnostic: it does not
revive or replace the same chat just because the withheld automatic prompt
made its nonpolling activity timestamp stale. An observed failed/stopped/interrupted turn
enters the bounded recovery path. `action=start` from the model remains identity registration
only and does not make that chat self-driving. Set `autoAdvance:false` on `/workstreams/start` for
one-shot controller fixtures. A separate live fixture with `--no-work-loop` tests the no-tool
boundary in ChatGPT itself. Auto-advancing workstreams are kept page-mounted rather than enrolled
in tabless sleep, because their observed turn boundary is the scheduler signal; restart recovery
also remounts any such conversation that had previously been persisted as slept.

The owner-authorized external watchdog is `scripts/workstream_watchdog.py`.
It runs once per cron invocation, by default every 30 minutes, without claiming
a workstream. It reads `GET /workstreams`, `/sleep/status` and the existing
workstream recorder; a stalled active conversation is recovered first, then
replaced if the recovery produced no new tool activity. An in-flight tool
older than five minutes is treated as an execution defect, not healthy work.
The locally authenticated POST `/workstreams/cancel-overlong` checks the observed
conversation and minimum call age (five minutes) before aborting that call's
owned terminal process. The watchdog verifies the in-flight call actually settled,
and restarts the headless daemon if native cancellation cannot complete; it then
requests same-chat recovery or fenced replacement. A daemon restart is reserved
for that failure, never merely the existence of a long-lived background process.
Paused streams and the orchestrator are never targeted. It persists retry state under
`~/.local/state/chat-on-steroids/workstream-watchdog-state.json`.
An owner can require a calendar to remain active by listing it in
`~/.local/state/chat-on-steroids/workstream-watchdog-requirements.json`.
The file maps workstream IDs to objects with `expression` and `timezone`
fields. The watchdog reports a missing or duplicate registration and a chat
that no longer holds the required schedule.

Run a read-only check with `python3 scripts/workstream_watchdog.py --dry-run`
and the focused tests with
`PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s scripts -p test_workstream_watchdog.py`.

Use `/send/outcome?id=COMMAND_ID` for initial delivery. Workstream status separately tracks
lease activity and recovery. The extension credential cannot manage workstreams through
these local-script routes. Reload the extension and refresh connector discovery after an
upgrade that adds the required lock field.

For changes that depend on ChatGPT or Chrome behavior, the acceptance check is live rather
than simulated:

```sh
COS_LIVE_PLUGIN_NAME="Chat On Steroids Core2" npm run verify:live
```

This creates a disposable real ChatGPT workstream using the installed daemon and extension,
waits for real connector activity, drives the real archive/replacement path, asks ChatGPT's
current backend whether the old conversation is actually archived, verifies a distinct live
replacement conversation, then pauses/archives the fixture. It intentionally fails when the
external ChatGPT contract has changed; mocked ChatGPT responses are not used for acceptance.
`COS_LIVE_PLUGIN_NAME` must be the actual ChatGPT plugin whose schema has been refreshed against
the daemon being exercised.

This is experimental browser automation, and parallel chats can edit the same files or spend account limits quickly. Use it only on work you can recover, keep worker ownership explicit, and turn the feature off when you do not want ChatGPT tabs opened or coordinated automatically. The terms note in [Experimental browser augmentation and OpenAI terms](#experimental-browser-augmentation-and-openai-terms) applies here.

## Troubleshooting

- **Tools missing or still visible after a permission change:** refresh/review the custom app in ChatGPT, or recreate it if needed, then start a new conversation so it discovers the current schema.
- **Extension says app not found:** session recording or multi-agent mode must be on for the browser bridge to run; then reopen the extension popup.
- **Extension version mismatch:** reload the unpacked extension after every app update.
- **An ordinary tool asks for `workstream_id`:** call the `workstream` identity-registration tool first (`action=start` with `workstream="<name>"` to register and claim a new logical workstream, or `action=continue` with that name to claim an existing one), then use the returned `workstream_id` on every subsequent call.
- **OS/browser warning about an unverified app:** expected for the unsigned beta. Verify `SHA256SUMS.txt` before overriding an OS trust prompt.
- **Linux says secure credential storage is unavailable:** start/unlock GNOME Keyring, KWallet or another Secret Service provider, then restart the app. The insecure Electron `basic_text` fallback is intentionally rejected.
- **Tunnel unavailable:** use Advanced settings to point at an explicit `tunnel-client` / `cloudflared` executable, or use the bundled copy from the release build.

## Contributing

Bug reports, feature requests and PRs are welcome. Please read [`CONTRIBUTING.md`](CONTRIBUTING.md) first. Security issues go through [`SECURITY.md`](SECURITY.md), privately rather than in an issue or PR. Release history is in [`CHANGELOG.md`](CHANGELOG.md).

## Development

```sh
npm ci
npm run dev        # run the app with hot reload
npm run verify     # the same gate CI runs
```

## Building

```sh
npm run dist:x64          # Windows x64 EXE
npm run dist:arm64        # Windows ARM64 EXE
npm run dist:mac:x64      # macOS Intel DMG + ZIP
npm run dist:mac:arm64    # macOS Apple Silicon DMG + ZIP
npm run dist:linux:x64    # Linux x64 AppImage + DEB
npm run dist:linux:arm64  # Linux ARM64 AppImage + DEB
```

Run platform packaging on that operating system; the reusable release workflow does exactly that on native Windows/macOS/Linux x64/ARM64 runners. Packaging pins and verifies the target-specific tunnel/ripgrep assets, stages matching native dependencies, builds the platform artifacts, and runs the packaged-runtime smoke test. A final **assemble** job downloads all six package jobs, builds the standalone extension ZIP, generates `SHA256SUMS.txt`, and uploads one release-candidate artifact ready for publication.

## Licence

MIT — see [`LICENSE`](LICENSE).

Not affiliated with, endorsed by, or connected to OpenAI. "ChatGPT" is a trademark of
OpenAI; it is used here only to describe what this tool interoperates with.
