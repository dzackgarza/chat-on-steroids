# Design notes: `src/main/mcp/kernel.ts`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `(file)`

The machinery every model-facing tool sits on, independent of which surface it lives on.

The tools themselves are split by connector — `tools-core.ts` and `tools-desktop.ts` —
because a connector is a discovery boundary and that split is the whole point of the
design (see `docs/tool-surface.md` §6.4). None of what is in this file is surface-shaped:
error mapping, the call clock, the recording context, the agent key and the result
formatters behave identically wherever a tool is registered, and duplicating them per
surface is how two connectors would quietly start reporting the same thing differently.

A tool first appears when its capability is enabled. For the lifetime of a running MCP
endpoint the exposed surface is monotonic: if that permission is later revoked, the tool
stays registered so a cached ChatGPT tool snapshot does not break, while the live handler
returns TOOL_DISABLED. Read-only mode is applied upstream in effectiveCapabilities, so a
fresh endpoint starts with every write tool absent.

Annotations matter for real behaviour, not just documentation: ChatGPT treats a tool
without readOnlyHint as a write action and asks the user to confirm each call, so every
genuinely read-only tool is marked as such.

## `ToolContext > caps`

Capabilities currently allowed by the live settings.

## `ToolContext > exposedCaps`

Capabilities whose tools must remain registered for the lifetime of the local MCP
endpoint. This prevents an already-cached ChatGPT tool snapshot from turning into
UNKNOWN when the user disables a permission mid-session. Calls are still checked
against `caps` and return TOOL_DISABLED instead of executing.

## `ToolContext > privacyScreenshots`

When on, an unspecified screenshot captures only the foreground window.

## `ToolContext > sessionTools`

Whether session recording is live right now. Defaults to the live setting.

## `ToolContext > agentTools`

Whether multi-agent mode is live right now. Defaults to the live setting.

## `ToolContext > exposedSessionTools`

Whether these feature tools must stay registered for the lifetime of the endpoint,
for the same reason as `exposedCaps`: ChatGPT caches a tools/list snapshot, and a
tool that disappears from under a cached snapshot surfaces as a transport-level
failure rather than a tidy error. Default to the live values.

## `ToolContext > exposedFind`

Whether `find` must stay registered for the lifetime of the endpoint.

`find` and the exec pair are mutually exclusive, and that choice cannot be derived
from `exposedCaps.command` on each request: `exposedCaps` only ever widens, so a user
switching command execution on mid-run would silently *delete* `find` from under a
cached ChatGPT snapshot — the exact stale-snapshot failure the monotonic rule exists
to prevent. So the decision is made once, from the live capabilities, and then only
ever added to. Defaults to the live answer when the caller does not track it.

## `friendlyError`

Maps runtime errors to short model-facing text without ever exposing real paths.

Node filesystem errors routinely embed the absolute host path in `err.message`.

Unknown errno values (ELOOP, ENAMETOOLONG, EINVAL, ENOSPC, …) used to fall through

verbatim and violate the model-facing virtual-path contract. Keep the errno useful

without echoing the path Windows supplied.

## `toolCallSeenAt`

Epoch ms of the last tool ChatGPT actually ran, or null if it never has.

Deliberately separate from "a request arrived". ChatGPT connects, initialises and
lists tools on every connect even when the model is then forbidden to use them —
which is precisely what an account with Developer mode switched off looks like from
here. Only a tool that ran proves the whole chain, model included, works.

Kept per surface as well as overall. "Has ChatGPT ever run a tool here" is the only
honest proof a connector was created and works, and with two connectors the answer for
one says nothing about the other — a user whose Core connector is fine and whose
Desktop connector was never added would otherwise see setup reported as finished.

## `resetToolClock`

Cleared with the server, so the answer is always about the current session.

## `guard`

Turns any thrown error into a tool execution error the model can act on, and keeps
unexpected internals out of the response. Error results are logged with only their
first line, so Activity stays useful without copying command output or file contents.

Counted before the work, and counted even when the tool is disabled or fails:

the question this answers is whether the model may call us at all.

A rejected edit, disabled permission, stale cursor, etc. is a normal tool

outcome, not evidence that the connector itself is unhealthy.

## `noteOutcomeSafely`

noteOutcome is only meaningful inside a call context. Internal paths can have none, and a

missing context must not turn into an error.

no call context: nothing to record against

## `McpCallContext`

The only SDK handler context field this layer consumes; request identity comes from ingress ALS.

## `requestIdOf`

ChatGPT's id for this request, from `x-request-id`, without the per-attempt suffix.

The header arrives as `wfr_<id>/<suffix>` and ChatGPT's own message model holds the
`wfr_<id>` half, so the suffix is dropped rather than matched on. Measured live on
2026-08-18: header `wfr_01a014bdd7cd7a15b6b533d3ce2b42f2/yqy1`, page evidence
`read#wfr_01a014bdd7cd7a15b6b533d3ce2b42f2`.

This is what makes caller identity a lookup instead of an inference. Before it, two
workers of the same run calling `agents` seconds apart were indistinguishable — both
conversations had named an unclaimed `agents` request inside the same window — and both
were refused WORKER_IDENTITY_LOST. Nothing about timing needs to be assumed now.

server.ts normalizes x-request-id exactly once at raw HTTP ingress and binds that value

to this async request. Re-reading the SDK header here would create a second parser/source

of truth for the correlation key.

## `transportIdentity`

Diagnostic only: caller routing uses the app-issued key, regardless of transport.

## `withInbox`

Appends the messages waiting for this agent to the tool result.

This is the push-like delivery: an agent gets whatever has been said to it since its last
call, at the end of every result, with no polling loop. It works for a call this app could
place in a conversation, which is most of them and never all of them — so nothing is
retired here, and a message the page could not confirm is simply offered again next time.

Messages are *offered* here, not retired. They are retired when this agent calls
again, because that is the first real evidence this result reached ChatGPT.

## `dispatch`

Runs one tool call inside a recording context.

Registration is wrapped rather than each handler, so the arguments and the result
recorded are exactly the ones that crossed the wire — the recorder never has to
reconstruct a call from a log line — and so identity is resolved in one place.

`finishing` replaces the old `name === 'finish_agent'` test: with the collapsed
`agents` tool the terminal call is an *action* rather than a tool name, and the
re-offer rule has to follow the action.

## `dispatch > context`

The context is built here, one layer out from where the work happens, because the

compaction barrier asks about the whole request and not just the handler. A call is

still unsettled while its outcome is being recorded and its result is on the way back — and a handoff written in any of

those gaps describes a machine that has not finished changing. The counter therefore

opens with the request and closes with it.

## `dispatchTracked`

Recorded here rather than in `guard` because only this layer knows which server

answered, and "was this connector ever actually used from ChatGPT" is a per-connector

question the setup screen has to answer honestly.

## `dispatchTracked > quietWorkers`

Workstream admission already established caller identity before dispatch. Browser

conversation/request evidence is irrelevant here. Two things about liveness happen before

the agent is resolved so the answer this call gets reflects the state this call established.

A detached worker that has also stopped calling is put to sleep here rather than on a

timer: nothing about a run changes while nothing is happening, and this is the moment

something is happening. Sleep rather than failure, so being early about a slow worker

costs the run nothing — its own next call takes the slot straight back.

## `dispatchTracked > alive`

The admitted workstream is first-hand evidence that this agent is active. It says nothing

about whether the browser route currently has a live page.

## `dispatchTracked > deferredWake`

A prime message accepted while a worker's tab was closed could not safely be injected while

that server-side turn might still be running. If the silence check above has now proved the

worker stopped, carry that already-durable unread work into a revival instead of leaving it

stranded until the prime happens to send a second message. Do this after noteAgentAlive so a

tool call from the supposedly quiet worker wins and simply keeps the worker active.

## `dispatchTracked`

Never erase an identity a handler proved more strongly (agents::callerNow). The old

post-handler pass could fail to rediscover evidence that callerNow had already reserved

and then set agent back to null, which is the live WORKER_IDENTITY_LOST / missing-inbox

split brain worker-1 observed.

## `dispatchTracked > acknowledgedForWorkstream`

This call is the best evidence there is that the previous result reached the agent's

conversation, so anything offered then can be retired and written to its history —

except what was offered on a finish result, which this call may itself be the model's

retry after a lost result. The SDK exposes the JSON-RPC id, but a model-issued retry is

a new MCP request with a new id, so that id cannot prove the previous finish result was

seen. The broker therefore re-offers rather than assuming; see acknowledgeOffers.

## `dispatchTracked`

Delivery ownership was already resolved by the admitted workstream above. Recording must

not re-resolve a parked prime through whichever browser conversation happens to be active.

## `dispatchTracked > durationMs`

This is the MCP call's wall-clock latency. A managed child can outlive the call, and

its own lifetime is process evidence; letting that number overwrite ToolCallRecord's

duration is what made a 10s yield read like a command that had completed in 10s.

## `dispatchTracked > delivered`

Inbox messages are part of the MCP result ChatGPT actually receives. Build the delivered

result before recording so session(action=read, tool_call=T…) is genuine wire forensics rather than a

subtly earlier internal value that omits the worker report most likely to matter later.

## `dispatchTracked`

The admitted workstream supplies identity before execution. Recording belongs to this

request's completion boundary, with no browser grace window or fleet-wide charge.

Retire a completed run only after this call has had every chance to acknowledge and

receive its inbox. Doing it inside acknowledgeOffers would let `agents status` destroy

the run halfway through identifying itself; here the handler and result are already done.

## `workerFenceRefusal`

Why a call from this workstream may not run a local tool, or null when it may.

## `workerFenceRefusal > dormantWorker`

Parking a run releases its global execution claim without retiring its worker chats. Those

exact conversations remain workers, though: a stale sleeping/terminal worker tab must not

turn into an ordinary unidentified chat and keep running local tools merely because another

prime currently owns the active run (or because no run is active at all). Only the owning

prime's explicit agents message may wake a sleeping worker.

## `workerFenceRefusal`

A worker that really is over learns so on its own next call. Without this its calls

resolved to nobody and ran anyway, so a chat the user had ended went on writing files

in the name of no agent at all.

A terminal worker may do exactly one thing: retry its own idempotent finish after a lost

result. It still has a tombstone identity for that call so the dispatcher can re-offer the

inbox that rode on the missing result. Every other tool call from the same chat is refused

by endedWorkerNotice as before.

## `dispatchNested`

One tool call made from inside a code-mode `exec` script.

The child runs under the workstream claim that admitted its `exec` call; the registrar
re-admits that claim first, so a workstream reclaimed while the script awaits refuses its
next child. The child does not acknowledge or carry the worker inbox — that rides on the
outer result. It passes the same worker fences, the handler's live permission checks and
the per-tool gates, and it is recorded as its own tool call, marked nested.

## `adoptAgent`

Adopts an identity established *inside* a tool call.

The dispatcher can only resolve a caller from what the call carried, which for the prime
is nothing at all. The `agents` tool proves who is calling from evidence rendered after
that call began, and this is how that answer gets back to the layers that need it: the
record this call will be filed under, and the inbox attached to its result. Called only
from the one tool that does that work, and only with an id it has just proven.

Identity adoption is intentionally pure. A handler may prove identity more strongly than

ingress could, but it must not also retire inbox state: the dispatcher owns exactly one ACK

point after the handler, where it knows whether this call is a finish retry and can apply

the finish-specific at-least-once rule correctly.

## `resolveIn`

A path named by a tool call, resolved against the chat's workspace when it is relative.

Every path argument in every tool goes through here rather than calling `resolvePath`
directly, for two reasons. Shorthand then means the same thing in `read` as in `exec` as in
`apply_patch` — a model that learns it once has learned it everywhere — and the workspace is
learned from every absolute path a call has *proved* it can reach, so no tool has to
remember to teach it.

The sandbox underneath is untouched. `resolvePath` still performs every root, containment,
`..` and symlink check it ever did; the workspace only supplies a prefix for a path that
arrived without one, before any of that runs. A chat with no workspace gets the same
refusal it would have got for a relative path before, which is why ambiguity here costs a
retry rather than reaching the wrong file.

## `resolveIn > base`

An explicit adapter-supplied base beats the workspace; otherwise the workspace is the base.

Either way the joining happens inside `resolvePath`, ahead of validation,

so a `..` in the caller's text still meets `checkSegment` instead of being normalised

away first. Doing that join here is how a relative patch path could climb out of the

workspace: `posix.normalize('/root/a/../../elsewhere')` is a perfectly clean-looking

`/elsewhere`, and nothing downstream can tell it apart from a path that was always that.

## `resolveIn`

Absolute only: a workspace learned from a relative path would let one loose resolution

decide where the next loose resolution points. See workspace.ts.

## `ResolvedCwd > defaulted`

True when the caller named no folder, so the workspace or first root was used instead.

## `resolveCwd`

The working directory a command tool may use, restricted to an approved root.

The caller is told which folder this turned out to be, and whether it was a default,
because omitting `workdir` while working inside a nested project is a quiet way to run the
wrong build: a live run meant for `…/minecraft-web-demo` fell back to the first root and
rebuilt the parent Electron app instead, and nothing in the reply said so.

## `resolveCwd > workspace`

The chat's own folder before the first root: a command with no `workdir` should run where the

chat has been working, which is the whole point of the workspace and is exactly the case

the note above describes going wrong.

## `resolveCwd > provided`

Codex treats an explicitly empty workdir exactly like an omitted one.

## `pathArg`

------------------------------------------------------------------ shared args

## `pointArg`

Zod's plain object parser strips unknown keys even though its generated JSON Schema says

additionalProperties=false. Keep runtime validation as strict as the wire contract so a

misspelled coordinate/crop field cannot be silently discarded.

## `ToolAnnotations`

------------------------------------------------------------------ registration

## `SurfaceRegistrar`

What a surface module is handed to register its tools with.

Passing a small object rather than the raw `McpServer` is what keeps the two surface
modules from being able to diverge on the things that must not differ: every tool goes
through `dispatch`, every tool gets the agent key under the same condition, and every
capability refusal reads the same. A surface decides *which* tools exist, never how a
tool is wired up.

## `SurfaceRegistrar > findExposed`

Whether `find` is part of this endpoint's surface. See ToolContext.exposedFind.

## `SurfaceRegistrar > guarded`

Runs `fn` only while `cap` is live, and explains the refusal otherwise.

## `SurfaceRegistrar > featureDisabled`

Refusal used when a whole feature is off but its tool is still exposed.

## `SurfaceRegistrar > registered`

Names actually registered on this server, in registration order.

## `SurfaceRegistrar > invokeNested`

Runs a registered tool from inside a code-mode `exec` script under its parent's claim.

## `recoveryConversationKey`

------------------------------------------------------------------ emergency recovery bypass

Temporary, exact-chat maintenance exception, installed only while the unscoped

setup/attachment operation was absent. Gated entirely on process environment so it is

inert everywhere unless the daemon is launched with the recovery credentials.

It does NOT create, claim, renew, retire, or otherwise touch a workstream, and it does

NOT alter conversation-key bindings. It lets a single known chat reach the four

filesystem/execution tools directly, bypassing workstream admission. Remove this block

and its systemd drop-in once the `workstream` setup tool is confirmed live.

## `isEmergencyRecoveryCall`

The recovery sentinel rides the ordinary workstream_id slot on this exact chat. It is

the value of the old `workstream_lock` recovery credential, now carried in the single

identity field the ordinary-tool schema exposes.

## `gatedHandler`

The per-tool gates every admitted call passes before its handler runs.

`exec` passes none itself: it does no local work, and each child it dispatches passes them
under its own tool name.

## `gatedHandler > unread`

A chat acts only after it has read its repository's rules (rules-gate.ts).

## `gatedHandler > workstreamId`

Shell commands can mint definitions without apply_patch; see reuse-gate.ts.

No workspace: the workstream has no repository to watch. A workspace that fails

to resolve is an error for this call, never an unwatched command.

## `createRegistrar`

`server` is null for the per-child registrar code mode builds against live permissions.

## `createRegistrar > sessionToolsLive`

These two do not follow a capability checkbox: they are whole features the user

switches on in the app, and neither touches the filesystem. Like the capability

tools they are exposed monotonically and disabled at the handler, so switching a

feature off does not delete a tool a cached ChatGPT snapshot still believes in.

## `createRegistrar > register`

The MCP SDK validates wire arguments; a code-mode child arrives without that layer,

so it is validated here against the same schema. Zod issues omit input values.

## `MAX_HANDOFF_CHARS`

------------------------------------------------------------------ formatters

Largest brief a handoff save will accept.

Generous on purpose. A brief that hits this is a symptom — the compaction of a very
long session — and refusing it there would throw away the one artefact the whole flow
exists to produce. The bound is only to keep a runaway generation from being written
to disk unbounded; at roughly four characters per token this is comfortably past any
single ChatGPT answer.

## `expandStored`

Recovers the complete text behind a stored field.

A long tool argument or result is bounded inline in the log and written whole beside
it; this reads the whole one back so recovery means the exact payload rather than
its first eight thousand characters. `complete` is false only when even the overflow
copy could not be written, and the caller says so instead of implying otherwise.

## `chunkText`

Splits on blank lines so a part never ends mid-sentence unless a block is huge.

## `formatFileInfo`

The per-path header `read` prints. This is what `file_info` used to be.
