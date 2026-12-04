# Design notes: `src/shared/types.ts`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `CAPABILITIES`

Types shared between the main process and the renderer. No runtime logic here.

One capability per user-facing checkbox. Tools are only registered on the MCP
server when their capability is enabled, so a disabled capability is invisible
to the model rather than merely refused.

Two permissions were removed when the tools were consolidated, because no tool could
honour them any more and a checkbox that grants nothing — or worse, less than its
label promises — is a lie about the security boundary:

- `powershell` and `command` were one tool each. `exec_command` replaced both, and it
  runs PowerShell by default, so leaving the pair in place meant "Run executable" was
  silently also "Run PowerShell" while the PowerShell checkbox granted nothing at all.
  One permission for running commands is what the single tool can actually enforce.
- `deleteFolder` had no implementation left: `apply_patch` deletes files, and the patch
  format has no way to express removing a directory. Deleting a folder now needs
  `exec_command`, which is a permission the user grants deliberately.

`config.ts` migrates both keys off existing configs; see the note there.

## `DESKTOP_CAPABILITIES`

Model-facing Desktop permissions. The macOS/Linux port intentionally leaves these out.

## `WRITE_CAPABILITIES`

Capabilities that change something outside this app — files on disk, code that
runs, or the desktop itself. Blocked outright by read-only mode.

`screen` is not here: looking at the screen changes nothing. `control` is, because
driving the mouse and keyboard can do anything the user can.

## `PlatformFamily`

Host family reported to the renderer. Desktop automation is intentionally Windows-only.

## `PlatformInfo > name`

Friendly operating-system name for setup/help copy.

## `PlatformInfo > desktopAutomation`

Whether the model-facing Desktop connector can be used on this host.

## `SecureStorageInfo`

Whether this host can protect the credentials/tokens the app persists.

## `SecureStorageInfo > detail`

Actionable explanation when unavailable; null when the backend is safe to use.

## `Root > name`

Virtual name exposed to the model, e.g. "project" for /project.

## `Root > path`

Absolute host path. Never sent to the model.

## `TunnelSettings > tunnelId`

OpenAI tunnel id for the Core connector, format tunnel_<32 hex>. Not a secret.

Named without a surface prefix because it predates the split and every existing
config on disk carries it; it is migrated to mean Core, which is what it always was.

## `TunnelSettings > desktopTunnelId`

OpenAI tunnel id for the optional Desktop connector. Empty when the user has not set
one up, which is the normal case.

A second id rather than a second channel on the first: `tunnel-client` really does
multiplex channels, but ChatGPT's connector UI addresses a tunnel id and normalises
everything to the `main` channel, so the extra channels are reachable only from Codex
and the API (`docs/tool-surface.md` §6.5). One id per connector is what actually works.

## `TunnelSettings > connectorName`

The name the owner gave the Core connector in ChatGPT. Workstream messages name it.

## `TunnelSettings > binaryPath`

Optional explicit path to tunnel-client / cloudflared.

## `UiPrefs > privacyScreenshots`

Default screenshots to the active window instead of the whole primary monitor.

## `UiPrefs > theme`

Explicit choice, never inherited from the OS: the window looks how you left it.

## `SessionSettings`

Session recording. On by default: unlike the diagnostics log this one writes what
happened to disk and keeps it, but the timeline, Compact & resume and the agent
features are all reads of that record, so an app with it off is an app with its
reason for existing switched off. It stays a switch, and an explicit `false` is
never overridden.

The same switch starts the local bridge the Chrome extension talks to: recording
without the extension only sees our own tool calls, and the extension has nothing
to report to if nothing is recording.

## `SessionSettings > retainDays`

Days of history kept. 0 keeps everything.

## `SessionSettings > advisoryTokens`

Estimated tokens at which the app starts suggesting a compaction.

## `SessionSettings > limitTokens`

Estimated tokens at which that suggestion becomes urgent.

## `CompactionSettings`

Automatic Compact & Resume.

The whole of it: whether it fires, and at what size. There is no provider to choose and
no model to configure, because there is one way a session is compacted — the chat writes
its own brief and the app moves the session to a fresh chat carrying it.

## `CompactionSettings > auto`

Compact without being asked, once a conversation grows past `autoTokens`.

On, at the ceiling. Compaction ends the chat someone is working in and opens a fresh
one; that is the right trade when the alternative is hitting the ceiling mid-thought.

## `CompactionSettings > autoTokens`

Estimated recorded tokens at which automatic compaction fires.

## `GOAL_REASONING_LEVELS`

The reasoning budget asked of the goal model, in OpenRouter's own vocabulary.

`default` sends no `reasoning` block at all, which is what the provider's own default
means. Every other value is passed through as `reasoning: { effort }` — a model that has
no reasoning mode ignores it, so the setting is safe to leave alone.

## `GoalSettings`

The goal loop: a second model, standing in for the user, that keeps a chat going.

When ChatGPT finishes a turn, the recorded conversation — every user message and every
final ChatGPT answer, and nothing else — is sent to an OpenRouter model with an editable
continuation-gate instruction. A completion claim produces `NO_REPLY`; only a concrete
requested item the final answer explicitly leaves unfinished becomes a user message.

Off by default, and useless without an OpenRouter API key: the key is the credential the
whole feature runs on, so the UI says so rather than failing quietly at the first turn.

## `GoalSettings > model`

An OpenRouter model id, exactly as its `/models` listing spells it.

## `GoalSettings > prompt`

Editable continuation-gate instruction sent as the OpenRouter system message.

## `GoalSettings > objectivePrompt`

Editable driver instruction used instead of `prompt` once a chat carries its own goal.

Two prompts rather than one switch, because the two jobs disagree about where the finish
line comes from: the gate infers it from the conversation, the driver is handed it. Both
are editable for the same reason the gate always was — the shipped wording is a starting
point, and the person whose chat gets typed into is the one who should own it.

## `MultiAgentSettings`

Experimental multi-agent mode. Disabled by default and deliberately hard to turn on
by accident: several ChatGPT tabs driving the same filesystem is a real risk.

## `MultiAgentSettings > maxWorkers`

Upper bound on workers the prime agent may create.

## `SleepWakeSettings`

Sleep/wake tab architecture for pushed fleets, validated by
docs/tabless-generation-experiment-2026-09-09.md: a ChatGPT tool-looping turn runs
entirely server-side, so the tab is needed only at turn boundaries. When enabled, a
conversation's tab is discarded after a push is *verified* (a fresh `turn_start` in the
recording), its calls are attributed by a push-correlated session-key binding, and the
tab is remounted once its call stream goes quiet so the recorder can capture the
finished turn.

Off by default: with `enabled: false` every hook is inert and behavior is identical to
an app without the feature.

## `SleepWakeSettings > graceMs`

How long after a verified send the tab lives before it is discarded.

## `SleepWakeSettings > quietMs`

Call-stream silence that triggers a wake for a slept conversation with a bound
session key. Legitimate mid-turn gaps measured up to ~80s, and the final text-writing
phase is call-silent — quiescence is the wake trigger, never proof of completion.

## `SleepWakeSettings > fallbackWakeMs`

Wake timer for a slept conversation with NO bound key (quiescence unobservable).

## `SleepWakeSettings > correlationWindowMs`

How long after a verified send a first-seen session key may still be claimed as that
conversation's. Pushes are serialized, so at most one window is ever open.

## `Config > autoContinue`

Whether the workstream controller may inject into conversations at all.

## `Config > sleepWake`

Optional on purpose: the renderer and IPC settings paths build patches that predate
this section, and an absent section always means the shipped defaults (off).

## `ConnectionState`

Server and tunnel are up, but this PC currently cannot reach OpenAI.

## `TunnelHealth`

What the tunnel program reports about itself, refreshed on the same 15s tick that
decides connected-vs-offline. Every field is null when it could not be read, so the
UI can say "unknown" instead of inventing a number.

## `TunnelHealth > pollErrors`

Failed control-plane polls since the tunnel started.

## `TunnelHealth > route`

Where and how it reaches OpenAI, e.g. "api.openai.com · direct".

## `TunnelHealth > probe`

Whether the tunnel can reach our own local server: "ok" or a failure word.

## `ConnectionStatus > detail`

Short human-readable explanation, safe to display. Never contains secrets.

## `ConnectionStatus > publicUrl`

Public URL to paste into ChatGPT, for the cloudflared/manual paths only.

## `ConnectionStatus > localUrl`

Loopback URL of the local MCP endpoint, shown for the manual path.

## `ConnectionStatus > handshakeAt`

Epoch ms of the last round trip to OpenAI the tunnel actually completed, or null
when nothing has been proven yet. This is what separates "we think we are
connected" from "we know we were connected N seconds ago".

## `ConnectionStatus > lastRequestAt`

Epoch ms of the last request ChatGPT sent to this app, end-to-end proof.

## `ConnectionStatus > lastToolCallAt`

Epoch ms of the last tool ChatGPT actually ran. Requests arriving with no tool
call ever following is the signature of Developer mode being off in ChatGPT.

## `ConnectionStatus > health`

The tunnel's own view of itself, or null when no tunnel is running.

## `ConnectionStatus > surfaces`

One entry per model-facing connector, in setup order.

This app publishes more than one MCP server — a required coding connector and an
optional desktop one — and the user has to create each in ChatGPT by hand. So the
status carries everything that setup needs as data rather than as prose the user has
to reconstruct: the exact name to type, the exact description to paste, the URL, and
whether that particular connector is currently live.

## `SurfaceId`

The identifiers of the connectors this app publishes. Mirrors `mcp/surfaces.ts`.

## `SurfaceStatus > connectorName`

Exactly what the user should name the connector in ChatGPT.

## `SurfaceStatus > description`

Exactly what the user should paste as its description.

## `SurfaceStatus > cardSummary`

One line in the app's own voice, for the setup card.

## `SurfaceStatus > optional`

False for a connector the app cannot work without.

## `SurfaceStatus > available`

Whether this connector can do anything under the current permissions. A Desktop
connector with neither screen nor control access would advertise an empty tool list,
which is worse for the user than not being offered at all.

## `SurfaceStatus > localUrl`

Loopback URL of this surface's MCP endpoint, or null when the server is stopped.

## `SurfaceStatus > publicUrl`

Public URL to paste into ChatGPT, when the transport in use produces one.

## `SurfaceStatus > tools`

Tools this connector will advertise right now.

## `SurfaceStatus > detail`

Short human-readable explanation. Never contains secrets.

## `SurfaceStatus > lastRequestAt`

When ChatGPT last reached *this* connector, and last ran one of its tools.

`state` is only ever our side of the wire — whether we published it. These two are the
other side: proof the user really created this connector in ChatGPT and that the model
is allowed to call it. With an optional second connector the difference matters, since
a healthy Core says nothing about whether Desktop was ever added.

## `SurfaceConnectionState`

Not being published: unavailable, or optional and not configured.

## `Check`

One link in the chain from ChatGPT to this PC, as reported by the self-test.

## `Check > status`

Explicit execution state; unknown is never presented as a pass.

## `Check > ok`

Backward-compatible boolean projection used by older renderer/test consumers.

## `Diagnosis > summary`

One-line verdict for the top of the UI.

## `LogEntry > agent`

Agent that caused this line, in multi-agent mode only. Absent otherwise.

## `BridgeStatus`

What the renderer needs to know about the extension bridge, without any secrets.

## `BridgeStatus > paired`

Durable authorization: true once a browser extension has been issued this app's token.

## `BridgeStatus > present`

Live presence: true only while this app process has heard from the extension recently.

## `BridgeStatus > lastSeenAt`

Epoch ms of the last message from the extension, or null.

## `browserExtensionRequired`

Whether the enabled product surface currently needs the companion browser extension.

Recording consumes browser observations, and multi-agent uses the browser to open/bind
worker chats. Goal and compaction also execute through that bridge, but both depend on a
recorded session, so they are not independently viable reasons to require a browser when
recording itself is off.

## `AppState > hasApiKey`

True when an OpenAI control-plane API key is stored. The key itself never leaves the main process.

## `AppState > hasGoalKey`

True when an OpenRouter key is stored, which is what the goal loop spends. Same rule: the key stays here.

## `AppState > resolvedBinary`

Resolved path of the tunnel binary we would run, or null if we cannot find one.

## `AppState > bundledTunnelVersion`

Version of the tunnel-client copy shipped inside the app, for diagnostics.

## `CAPABILITY_DETAILS`

One short line per capability, shown under its checkbox when the group is expanded.

A clause, not a paragraph. Which MCP tools a permission actually turns on is a separate
fact and is listed separately — see CAPABILITY_TOOLS — because that list is the part
that goes stale when the tool surface is consolidated, and a sentence with the tool name
buried in it is a sentence nobody rewrites when the tool is renamed.

## `CAPABILITY_TOOLS`

The MCP tools each permission actually exposes.

Kept beside the capability list rather than written into the prose above, so the tool
selector shows what this build really registers. `read` carries `view_image` as well as
`read`; `find` exists only where running commands is switched off, which is why it is
marked rather than listed flatly (see SurfaceRegistrar.findExposed).
