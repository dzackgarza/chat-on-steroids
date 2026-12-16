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
| **Core** | Approved files, search, patches, terminal, session lookup, explicitly commissioned coordination | `workstream`, `sleep`, `read`, `view_image`, `find`, `apply_patch`, `exec_command`, `write_stdin`, `session`, `agents`, `exec` |
| **Desktop** | **Windows only:** screen, windows, mouse/keyboard and clipboard | `observe`, `computer` |

Core declares eleven possible names but exposes at most ten at once because `find` is the no-shell search fallback and is mutually exclusive with the command pair. Desktop is optional and Windows-only. Revoking a permission takes effect immediately even if ChatGPT still shows a schema cached earlier; refresh the app in ChatGPT and start a new chat when you change the exposed tool shape.

The public tool contract and permission mapping live in [`docs/tool-surface.md`](docs/tool-surface.md).

## Session recording and the extension

Session recording is **on by default for new installs** and can be disabled. It stores the local history needed for the Chat timeline and `session` lookup under the app's per-user data directory: `%APPDATA%\chat-on-steroids\sessions\` on Windows, `~/Library/Application Support/chat-on-steroids/sessions/` on macOS, and `${XDG_CONFIG_HOME:-~/.config}/chat-on-steroids/sessions/` on Linux. The small Activity log is separate, capped, redacted and memory-only. Session retention defaults to 30 days.

The bundled Chrome extension adds browser-side conversation identity, page-visible transcript capture, richer tool rows, Compact & Resume, and worker-tab coordination. It runs only on `chatgpt.com` / `chat.openai.com` plus the app's loopback bridge ports. App and extension versions move together, so after updating the app, use **Reload** for the unpacked extension in `chrome://extensions`.

**Sidebar conversation overview:** Open the extension popup and select **Top 10 sidebar conversations**. The read-only comparison tab lists the first ten unarchived entries in ChatGPT sidebar order (including pins), with a reconciled status, time since last activity, last-active timestamp, clickable title, and recorded conversation size, message and turn-outcome information where the app actually has a recording. Titles are checked against the exact open ChatGPT tab, since even the sidebar and batch metadata can continue to say *New chat* after that tab has its real title. A page `in_progress` marker does not override a completed backend stream; stale `IS_STREAMING` alone does not certify activity. The app preserves visible page errors and recorder outcomes. It never requests full conversation histories. Missing recordings are labeled *Not recorded*; failed metadata and recorder requests expose their errors (including HTTP status) and make the overview report that the refresh was incomplete. Refresh is manual; it does not send messages or manipulate conversations.

All deliberate app- and extension-issued calls to ChatGPT's `/api/auth/session` and `/backend-api/*` endpoints run as jobs in the Electron process and share one durable scheduler. Request starts are at least 30 seconds apart across the Electron process and every extension context, including after a restart. Extension handlers start and poll jobs rather than holding service-worker events open for long operations. This limit does not apply to ChatGPT's own page-originated traffic or the extension's loopback `/activity` polling. The read-only `node scripts/verify-chatgpt-backend-rate.mjs` acceptance check measures the app-recorded start times of real backend jobs during a sidebar refresh.

### Independent local-first ChatGPT client on Linux (Feature 003)

The [owner-directed specification](specs/003-browser-chat/spec.md) requires a locally owned chat interface, direct authenticated ChatGPT web backend reads and writes, durable conversation graphs and cache-first synchronization, real incremental streaming and restart-safe delivery. The official website and its JavaScript/DevTools traces are protocol research references, not runtime chat machinery. See the [implementation plan](specs/003-browser-chat/plan.md) and [acceptance matrix](specs/003-browser-chat/acceptance.md).

The private service in source is the interface spike (tasks T027 and T028): it serves a built reference interface and the export library of `chatgpt-web-export`, and its send route answers that the direct transport is not built. The spike selected a fork of Open WebUI as the interface base ([research.md](specs/003-browser-chat/research.md), Decisions). The service that is installed on rack is the earlier **legacy facade**: it uses a browser-bound reader and native-site send bridge, without a durable account replica. Its [private SSH entry point](specs/003-browser-chat/quickstart.md) stays available: the checkout on rack stays at the last revision of the facade until task T026 installs the service, because the unit starts the service of the checkout with no arguments and the spike service has two required arguments. No public MCP tunnel exposure. The revised service must work without the official frontend, CDP or extension delivery path and coexist with the native integration.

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

Fresh installs enable multi-agent mode. Independent one-shot reviewers receive their own Temporary Chat and invocation identity, without a shared worker-count quota. Actual upstream request pacing and restrictions remain in force. One prime chat can open worker chats and exchange brokered messages with them. Workers cannot message each other directly.

Persistent broker workers are **reusable conversations**, distinct from independent one-shots. When a worker reports its
result, or the app durably observes that its turn has naturally settled, it normally goes to
sleep while keeping the full ChatGPT conversation. Messaging that
sleeping worker wakes the same conversation again. If its tab is still open the extension reuses
and focuses that exact tab; if it was closed, the app reopens the stored `/c/<conversation>` and
types the prime's new instruction there as an ordinary user message. At roughly 400k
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
its exact original chat. Friendly ids such as `worker-1`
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
`workstream action=done workstream="<name>" workstream_id="<id>"` reports that the whole
assignment is complete and releases that claim; the workstream remains for a later claim.

With the `requirePreProvisionedWorkstreams` profile setting enabled (default false),
`workstream action=start` is refused (`workstream_start_disabled`). App-provisioned launches
supply a per-workstream `claimToken` (`ct_` plus 32 random bytes base64url encoded) in their
opening `workstream(action="continue", workstream=..., claim_token=...)` setup instruction;
`continue` requires the matching token (`invalid_claim_token` otherwise), while `claimToken`
is omitted from `GET /workstreams` and `GET /recurring-tasks/run` and redacted from session
recordings and the Activity log.

An optional control-plane `isolation` object on `POST /workstreams/start` and
`POST /recurring-tasks/set` copies selected approved directories into a fresh
`<userdata>/state/isolated-workspaces/<id>/workspace`, confines `exec_command`/`write_stdin`
in Linux `bwrap`, restricts file tools to virtual `/workspace` and read-only `roBinds`, and
refuses isolated `session`/`agents` calls. Isolated workspaces use explicit lifecycle states
with `on_finish` or `retain` cleanup, durable transition evidence, recovery preservation and
startup orphan reaping; `POST /workstreams/cleanup-isolation` deletes a retained workspace.
See [the isolation contract](specs/015-isolated-worker-workspaces/contracts/isolation.md).

After the assignment is actually complete, `workstream action=done workstream="<name>"
workstream_id="<current claim>"` releases that claim and suppresses automatic continuation
of the completed assignment. It preserves the identity, workspace and history. A later
explicit `continue` claims a new execution episode. This is not driver administration.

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

Failure recovery applies to every observable active invocation. Reconcile uncertain
delivery or observation first; recover in the existing conversation when possible.
Persistent irrecoverability or verified context exhaustion requires deep recovery,
with fencing of the old claim and preservation of the original request, workstream,
model settings, workspace and relevant execution history. New tool activity is
evidence, not an automatic cancellation of a pending delivery or proof of recovery.
A healthy answer does not trigger failure recovery. The current implementation's
legacy retry bounds and split paths must conform to the execution contract.
Delivery or archival errors are exposed in workstream status. A bounded, unconfirmed archive
does not strand the workstream: the old owner is fenced, the replacement opens, and an exact
durable backend-archive obligation remains until the browser verifies and acknowledges it.
ChatGPT HTTP 429 retains that exact pending obligation through `Retry-After` (or a
conservative bounded retry delay) rather than making a new request every minute.
An uncommitted fresh-chat receipt that identifies a server conversation records an archive
candidate, but cannot archive it until a distinct successor binds: a failed ACK alone does
not prove the message never arrived. No title/age sweep archives user chats.

### Worker versus control-plane responsibilities

The ordinary worker claims its own workstream and performs the user's assignment. Claiming
an identity does not configure continuation; any existing app/controller driver owns the
conversation lifecycle. Missing frontend binding does not invalidate the tool identity, and
must not be worked around by creating another chat or schedule. The worker neither configures
its own recovery nor takes over another workstream. Explicitly assigned orchestrators manage
the designated fleet with an independent identity. Application maintainers change and verify
the code without operating active workstreams unless separately asked. See
[the role contract](AGENTS.md#roles-and-ownership-of-execution).

The following routes are for explicitly assigned control-plane administration, not routine
repository work. Scripts use the loopback bridge and its existing `state/local-token` bearer credential:

| Request | Body / result |
| --- | --- |
| `POST /workstreams/start` | `{ "id": "research", "context": "Work in /project; objective ..." }`; opens a chat, returning `commandId`; accepts optional `isolation` instead of `workspace` |
| `POST /workstreams/cleanup-isolation` | `{ "id": "research" }`; deletes a retained isolated workspace and marks it cleaned |
| `POST /workstreams/open` | `{ "id": "research", "workspace": "/project", "conversationId": "..." }`; presents only that exact approved native association, without sending, claiming or unpausing |
| `POST /workstreams/auto-advance` | `{ "id": "research", "enabled": true }`; legacy flag coupling normal driving and recovery; subject to the separation in the execution contract |
| `GET /workstreams` | Owner conversation, phase, activity/expiry times, recovery attempts, pending command and error |
| `POST /workstreams/pause` | `{ "id": "research" }`; stops recovery and refuses its tool calls |
| `POST /workstreams/resume` | `{ "id": "research" }`; resumes a paused owner |
| `POST /workstreams/recover` | `{ "id": "research", "reason": "steward diagnosis" }`; same-chat recovery; an independently verified unarchived former claimant may also be identified exactly by `verifiedUnarchivedClaimant`, with the existing expected-row CAS fields |
| `POST /workstreams/replace` | `{ "id": "research" }`; immediately fences the current owner and enters the same archive/replacement path used after failed automatic recovery |
### Scheduled work: recurring rack tasks

This section and the next describe the control plane for explicitly requested lifecycle
configuration. They are not setup steps for a worker that has claimed a workstream.

A recurring rack task is a task of this app, scheduled by the system crontab of this computer.
It is not a recurring web task: those are ChatGPT's own scheduled tasks, which OpenAI's servers
schedule and run, and which this app does not make, start or report.

A local one-shot is one authorized invocation, initially targeting a new chat
(`new_chat`) or an existing chat (`same_chat`). A recurring schedule authorizes
new one-shots. A failed accepted turn is recovered under the original run identity,
including a new conversation if necessary; recovery is not another occurrence.

Control Plane primary provisioning adds `workspace`, a caller `requestId`, explicit `role:"orchestrator"`, and `autoAdvance:false`
to `/workstreams/start`. The existing approved-root resolver checks the directory before it is
reserved and before the browser is opened; the model must still claim the assigned workstream
and read its workspace rules normally. An optional `conversationId` explicitly associates an
existing saved conversation instead of opening a replacement. Existing workstream, path or
conversation ownership is refused rather than displaced. No root approval is added by this API.

`GET /workstreams` exposes the Linux `machineId`, the actual effective `capabilities`, each row's current `canonicalWorkspace`,
`workspaceError`, `orientationComplete`, actual `sessionId`, the optional `isolation` record
(`state`, `enforcement`, `rootPath` when active/retained, never `claimToken`), and the retained
`provisioning: {requestId, commandId, replacesConversationId}` reference. `targetId`, when available, names the actual
browser target opened by that command. Orientation is read from the existing rules coverage;
it does not grant a claim. The existing `/send/outcome` owns command outcome, so a caller can
observe a lost response without repeating the send. The recorder session ID is distinct from
the ChatGPT conversation ID. `/workstreams/open` only presents an existing exact association
and returns the driver's actual `targetId` when available, so authentication redirects retain that target;
`/workstreams/resume` continues to mean unpause.

After explicit stopped-primary forget, `/workstreams/replace` accepts `workspace`, `requestId`,
`expectedConversationId` and `expectedLastActivity` alongside `id`. It validates the current
approved directory and exact observation, and refuses automatic-continuation rows or running
tools. The existing archive/replacement lifecycle retains the logical workspace and recorder
history. The request is durable before archive; `provisioning.commandId` remains null until the
replacement send is queued. An observed request is not restarted if its original reply was lost.

Workstreams auto-advance by default, whether a controller or the model (`action=start`)
started them. For an auto-advancing workstream, the assignment's reported outcome at a normal
turn end decides what follows; a workstream without auto-advance parks instead of continuing.
After `workstream action=done` the claim is released and nothing follows. A final answer line
`Workstream outcome: ready` continues the work; `completed`, `yielded` or `blocked` parks it.
With no report, the app sends one reconciliation prompt that asks the model to judge its
answer against the assignment, and otherwise leaves the outcome `unresolved`. No count of
successful connector calls decides this. A verified failed turn enters the bounded recovery
path, or a rollover when the conversation is too long; an owner stop parks the work. The
contract is [`docs/workstream-execution-contract.md`](docs/workstream-execution-contract.md)
and [`specs/005-workstream-completion-release`](specs/005-workstream-completion-release/spec.md).
Set `autoAdvance:false` on `/workstreams/start` for one-shot controller fixtures. A separate live fixture with `--no-work-loop` tests the no-tool
boundary in ChatGPT itself. Auto-advancing workstreams are kept page-mounted rather than enrolled
in tabless sleep, because their observed turn boundary is the scheduler signal; restart recovery
also remounts any such conversation that had previously been persisted as slept.
### Continually driven tasks

A continual driver supplies the next ordinary message after a healthy turn ends.
Its normal-delivery policy is distinct from automatic failure recovery.

Both local execution modes and interactive work that the user starts on
ChatGPT.com require automatic recovery of interrupted execution. The app first
reconciles uncertain delivery and repairs or resumes the same chat. An exhausted
or persistently irrecoverable chat requires deep recovery into a replacement,
preserving the invocation, its workstream, and relevant execution history. A
healthy interactive or one-shot answer requires no automatic follow-up.

Lifecycle configuration belongs to the local control plane. Ordinary workers
do not install drivers or schedules or manage their own recovery. A worker
that genuinely completes its work may release its claim through `done`.
This preserves future explicit activation of the workstream.

The [execution contract](docs/workstream-execution-contract.md) specifies this
architecture. The current split recovery paths are not yet conformant.

A local program uses `POST /driven-tasks/set` (with `conversation` to adopt an existing
chat), `/enable`, `/disable`, `/delete`, `/stop`, and `GET /driven-tasks` and
`/driven-tasks/report`. `just driven` prints the report; `just drives <task id>` the drives of
one task. The live checks are in `scripts/live-driven-tasks.mjs`.

| Target | What an occurrence does | Made with |
| --- | --- | --- |
| `new_chat` | Starts an independent one-shot invocation. Recovery of that invocation may use the same chat or a replacement. | `POST /recurring-tasks/set` through the control plane |
| `same_chat` | Sends a separately requested timed message into one conversation. A message that is due while the chat generates waits for the end of the turn. | `POST /recurring-tasks/set` through the control plane |

Neither scheduled target is a workstream recovery mechanism. A failed conversation
association must be diagnosed and repaired on that same workstream, not bypassed by
creating an independent recurring job.

Each occurrence is one run. A run has one status: `scheduled`, `waiting`, `sending`,
`unresolved`, `sent`, `working`, `finished`, `not_sent`, `rejected`, `missed` or `skipped`.
A run is `sent` only when ChatGPT's server accepted the send request and ChatGPT's
message-existence call confirms the message. A run that waits has a reason, for example
`verification_page`, `usage_limit` or `chat_generating`, and the app tries again each minute
until the next occurrence. [docs/scheduled-work-states.md](docs/scheduled-work-states.md)
lists each state of ChatGPT, the browser and the host that the app handles, with the date of
its live observation. [specs/001-scheduled-work/](specs/001-scheduled-work/) is the
specification.

Scheduling is configured through the authenticated local control plane, not the Core
connector. Use `POST /recurring-tasks/set` to configure an occurrence, and the local
`/recurring-tasks` routes to inspect, enable, disable, or remove tasks.

A schedule owns authorization for its ordinary occurrences, not recovery.
An active occurrence that fails must be recovered without issuing another
occurrence. Deep recovery moves its execution to a replacement conversation;
future same-chat occurrences follow the replacement route. Independent Goal,
driver or compaction actions must not compete with the current invocation.

| Command | What it prints |
| --- | --- |
| `just tasks` | The state of the system timer, each task, its next occurrence, and its last runs with one sentence each |
| `just runs <task id>` | More runs of one task |
| `just task-run <task id>` | Starts one run now |
| `just schedule-audit [hours]` | Each run for which the run record and ChatGPT's record differ; exit status 1 when one differs |

A local program can use `GET /recurring-tasks`, `/recurring-tasks/runs`, `/run`, `/report`
and `/audit`, and `POST /recurring-tasks/set`, `/run`, `/enable`, `/disable`, `/delete` and
`/archive`. The live checks are in `scripts/live-scheduled-work.mjs`; each check makes real
conversations on the Instant setting and archives them.

State of an older version is converted one time, while the app is stopped:
`node scripts/convert-scheduled-tasks.mjs <state directory>`.

**Auto-continuation is failure recovery.** It is independent of whether a local
agent or the user originated the work. Neither a normal answer nor a low connector
call count establishes a failure. A local continual driver alone authorizes
the next normal message automatically. One-shot occurrences must survive an
accepted request's interruption without being converted into recurring or
continually driven work. An exhausted or irrecoverable conversation must be
replaced without losing the active invocation or workstream.

The current controller exposes legacy `autoAdvance` configuration. Do not infer
the intended mode from that flag or from how the workstream was registered.
The [execution contract](docs/workstream-execution-contract.md) governs its
separation into ordinary driving policy and recovery eligibility.

Rack runs `scripts/workstream_watchdog.py` every 30 minutes. With no arguments
it checks the scheduled messages and required calendars only. Use
`--workstream ID` once per execution to authorize inspection and repair.
Use the exact row ID from the local bridge. Names and roles confer no permissions.
Add `--dry-run` to inspect without intervention.

For selected executions the watchdog reads the bridge's workstream and tool
records and the recorder's recent activity. It reports long calls for diagnosis.
The [execution contract](docs/workstream-execution-contract.md) defines
the evidence required for recovery. The watchdog keeps its observations in
`~/.local/state/chat-on-steroids/workstream-watchdog-state.json`.
An owner can require a schedule by listing it in
`~/.local/state/chat-on-steroids/workstream-watchdog-requirements.json`.
The file maps workstream IDs to objects with `expression` and `timezone`
fields. The watchdog reports an error when the workstream does not have exactly
one enabled same-chat task with that expression, when the expression gives
other instants in that zone than on this computer's clock, when the system
timer of scheduled tasks does not run, and when the newest scheduled message
of a workstream was not delivered. The scheduler owns delivery.

Use `just test-watchdog` for the isolated headless bridge check.

Use `/send/outcome?id=COMMAND_ID` for initial delivery. Workstream status separately tracks
lease activity and recovery. The extension credential cannot manage workstreams through
these local-script routes. Reload the extension and refresh connector discovery after an
upgrade that adds the required lock field.

For changes that depend on ChatGPT or Chrome behavior, the acceptance check is live rather
than simulated:

```sh
COS_LIVE_PLUGIN_NAME="Chat On Steroids Core2" bun run verify:live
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
bun install --frozen-lockfile
bun run rg         # stage the pinned ripgrep runtime
bun run dev        # run the app with hot reload
bun run verify     # the same gate CI runs
```

Source-based headless installs must also stage ripgrep before starting the service. Release packages already bundle the platform-specific executable. Missing ripgrep is a deployment error for file search, not an alternate search implementation.

## Building

```sh
bun run dist:x64          # Windows x64 EXE
bun run dist:arm64        # Windows ARM64 EXE
bun run dist:mac:x64      # macOS Intel DMG + ZIP
bun run dist:mac:arm64    # macOS Apple Silicon DMG + ZIP
bun run dist:linux:x64    # Linux x64 AppImage + DEB
bun run dist:linux:arm64  # Linux ARM64 AppImage + DEB
```

Run platform packaging on that operating system; the reusable release workflow does exactly that on native Windows/macOS/Linux x64/ARM64 runners. Packaging pins and verifies the target-specific tunnel/ripgrep assets, stages matching native dependencies, builds the platform artifacts, and runs the packaged-runtime smoke test. A final **assemble** job downloads all six package jobs, builds the standalone extension ZIP, generates `SHA256SUMS.txt`, and uploads one release-candidate artifact ready for publication.

## Licence

MIT — see [`LICENSE`](LICENSE).

Not affiliated with, endorsed by, or connected to OpenAI. "ChatGPT" is a trademark of
OpenAI; it is used here only to describe what this tool interoperates with.
