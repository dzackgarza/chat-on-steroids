# Design notes: `src/main/mcp/call-context.ts`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `(file)`

Per-tool-call context.

Two problems are solved by the same small store. Tool handlers know things the
generic recorder cannot infer — which files changed by how many lines, what a
command exited with, how many matches a search found — and the recorder wants that
evidence without every handler growing an extra parameter. And in multi-agent mode
every log line and every recorded call has to be attributed to the agent that made
it, which is decided once per request rather than at each call site.

AsyncLocalStorage keeps this correct while several tool calls are in flight: each
call sees its own store, and code running outside a call sees nothing at all.

## `CallEvidence > count`

Result count for searches and listings.

## `CallEvidence > detail`

Free-form qualifier the summariser may use, e.g. "lines 200-420".

## `CallEvidence > durationMs`

Child/process lifetime when the command surface measured it itself.

## `CallEvidence > running`

Explicit child state; null for non-process tools and older call sites.

## `CallEvidence > processSessionId`

Managed-process id when the command continues beyond one MCP response.

## `CallCaller`

Per-call routing/diagnostic metadata.

Ordinary caller authority is `CallContext.workstreamId` plus its opaque claim token. The
browser/request fields below are optional evidence about which ChatGPT frontend displayed a
call; they may support recording diagnostics but never grant tool/agent/workspace authority.

## `CallCaller > workstreamId`

Logical workstream admitted for this call. Ordinary caller identity authority.

## `CallCaller > requestId`

ChatGPT's own id for this request, from the `x-request-id` header the connector
arrives with, trimmed to the part before the `/`.

Historical/diagnostic join only. ChatGPT stamps the same id on the request in its own
message model and the extension may report it from a page.
Measured live on 2026-08-18: header `wfr_01a014bdd7cd7a15b6b533d3ce2b42f2/yqy1`
against page evidence `read#wfr_01a014bdd7cd7a15b6b533d3ce2b42f2`.

## `CallCaller > conversationId`

ChatGPT conversation associated by optional browser/request evidence. Not caller authority.

## `CallCaller > sessionKey`

The opaque connector session key the transport arrived with (`x-openai-session`), when
it sent one. Not identity by itself; see connector-session.ts for how it becomes a
degraded attribution tier.

## `CallCaller > inferredConversationId`

The conversation inferred from degraded evidence at arrival, when exact proof was
absent: the only managed chat generating (`temporal_unique`) or a session key bound at
such a moment (`connector_session`). Charge-scoping and recording diagnostics only.

## `CallContext > startedAt`

Wall-clock start of this MCP request, shared by identity-sensitive handlers.

## `CallContext > tool`

MCP tool name, so an in-flight call can be named in a refusal without a second lookup.

## `CallContext > workstreamId`

Logical workstream admitted for this call, when the connector supplied one.

## `CallContext > workstreamClaimId`

Opaque claim token that admitted this call; rotates on every workstream reclaim.

## `CallContext > workstreamSessionId`

Durable recorder session owned by the logical workstream, when already established.

## `CallContext > transportKey`

Stable per-conversation key when the transport offers one, else null.

## `CallContext > agent`

Resolved agent id in multi-agent mode, else null.

## `CallContext > caller`

Who this call was proven to be, for the broker tools to route by.

## `CallContext > outcome`

Set by the tool guard, which is the only code that can tell a refusal apart from
a genuine failure — both come back to the model as an error result.

## `CallContext > cancellation`

One call's controller-owned cancellation; never shared across workstreams.

## `running`

Tool-call lifetime state, split by what is still capable of changing the machine.

`running` is the request that has not returned from dispatch yet. This is the count the
ChatGPT-native compaction barrier cares about: interrupting the ChatGPT turn does not stop
a command/edit already inside this process, and a handoff written while that work is still
live can describe a machine state that changes underneath the fresh chat.

`settling` is deliberately different. It is a handler that has already returned and whose
MCP result has been released, but whose durable session record is still waiting for late
browser attribution. The recorder can spend REQUEST_ID_GRACE_MS there. Keeping that state
observable is useful for diagnostics and shutdown/orphan accounting, but it is bookkeeping:
it must not make every chat wait ~15 seconds before a compaction may describe an otherwise
settled machine.

Both states are charged per conversation. A proven worker never blocks an unrelated prime;
an unproven owner is charged to every chat that could have issued the call, which without
an injected {@link UnattributedChargeScope} means every chat there is.

## `UnattributedChargeScope`

Whether a conversation could be the origin of an unplaced call that arrived at `arrivedAt`.

Injected rather than imported: this module is the one every tool surface depends on, and
the evidence lives in the session recorder, which depends on *it*. The composition root
(bridge.ts) owns the wiring; passing nothing keeps the original charge-every-chat answer,
which is what the pure unit tests of this module measure.

See `mayOwnUnattributedCall` in session/recorder.ts for the evidence behind a `false`.

## `charged`

Whether `call` counts against `conversationId` (or, for a null id, against the fleet).

An exact owner scopes the charge; a degraded-evidence inferred owner scopes it too — that
is the point of the 2026-09 tiers: the blast radius shrinks exactly where evidence exists.
The truly ambiguous call — no exact and no inferred owner — is the one that used to be
charged against every chat unconditionally, which deadlocked the control path at fleet
width. It is now charged against every chat that could actually have issued it, which is
still every chat whenever the app has no evidence to the contrary.

## `runningToolCalls`

Requests still inside dispatch, and therefore still potentially doing tool work.

## `InFlightCall`

One in-flight call, as a steward reading a refusal needs to see it.

## `InFlightCall > workstreamId`

Stable logical workstream that admitted this call.

## `InFlightCall > workstreamClaimId`

Opaque claim token that admitted this call.

## `InFlightCall > conversationId`

The conversation this call is charged to, or null when nothing has placed it yet.

## `InFlightCall > attribution`

How that owner was established; `unattributed` is the charge-everyone case.

## `inFlightCallCensus`

The calls a refusal is actually about, oldest first.

A bare "3 tool calls in flight" is what drove the composer workaround: it cannot be told
apart from a wedged app, so a steward reading it has no next action. The same refusal
carrying "exec_command, 62 minutes, unattributed" is a decision the steward can make —
which is why the app reports the set and never judges it. Nothing here expires, abandons
or sweeps a call: a long call is a fact about the fleet, and the agent driving the fleet
is the one placed to know whether it is plausible.

A row whose `conversationId` is null is an unplaced call: it is charged against every
conversation the scope predicate cannot rule out, so it is the row to watch when an idle
chat is refused.

## `admittedWorkstreamCalls`

Ordinary calls are counted here inside the same exclusive admission transaction that
accepts their claim. A queued `done` can otherwise run before the caller resumes from
`await admitWorkstreamCall`, so registration after that await leaves a release race
(specification 005 T010). The ordinary and nested kernel paths settle this admission
in `finally` after association and dispatch. `runningToolCallsForWorkstream` counts
both this admission window and `trackInFlight`, so no gap lets completion or a claim
handoff proceed while an accepted call is outstanding.

## `cancelOverlongTerminalCalls`

An explicitly authorized watchdog may abort the owned workstream's already
over-budget terminal calls. Aborting asks the unified exec runtime to end
the specific process it is waiting on; do NOT remove the in-flight record
here. Only the tool's ordinary finally block proves that it settled.
Unsupported operations remain in flight and visible.

## `inFlightCallsForWorkstream`

In-flight calls owned by one logical workstream, oldest first.

## `settlingToolCalls`

Finished tool work whose unattributed durable record is still landing.

## `inFlightToolCalls`

Conservative total used by diagnostics/tests that mean "not fully accounted for yet".
A context can briefly appear in both sets during the handoff to recorder settling, so count
the union rather than summing the two public projections.

## `holdWhileSettling`

Keeps a finished call observable while its record is still being written.

The unidentified path does not await its own recorder: the append may still spend a grace
window waiting for the page to name the conversation, and the model must not wait for
that. But the call is not settled either, and dropping it the moment the handler returned
left a window in which every chat read zero while an unattributed call was still landing —
an attribution/recorder diagnostic would otherwise show a false zero. It is intentionally
not part of `runningToolCalls()`: the handler has returned, so recorder bookkeeping cannot
mutate the workspace the compaction barrier is trying to freeze.

## `inFlightMcpRequests`

MCP requests that have entered dispatch, including time spent waiting for exact browser
request-id evidence and the durable recorder append after the handler itself returns.
Orphan cleanup needs this wider counter so those gaps can never look like global idleness.

## `trackInFlight`

Counts one call for as long as it runs, however it ends.

Takes the context rather than reading the async store, because it wraps `runInCallContext`
rather than running inside it — and holding the object means a conversation identified
part-way through the call is charged correctly from that moment on.

## `currentAgent`

Agent id for the call currently running, or null outside one.

## `currentCaller`

Who the running call was proven to be. Empty outside a call.

## `noteOutcome > rank`

A lower-severity wrapper result must never erase a more specific outcome the tool

already established. The concrete live failure was exec_command: noteExec() marked a

non-zero child exit as `error`, then guard() saw an ordinary (non-isError) ToolResult

and overwrote it with `ok`. Session history consequently showed a failed build as a

successful MCP call. Keep the strongest fact seen during the call instead.

## `noteExec > benignExit`

The caller has proven this non-zero exit is a reported result, not a failure.

Only `exec_command` can know this, because only it has the command line: `rg` spends
exit 1 on "no matches". Left false everywhere else, so `write_stdin` and every older
call site keep the original behaviour exactly.

## `noteExec > failed`

A command that ran and failed is not an `ok` call. The dispatcher's fallback only sees

`result.isError`, and a completed non-zero shell result is not a transport error, so a

failed build was being stored beside a successful one with nothing to tell them apart.

A still-running process has `exitCode === null` and has not failed yet; leave it alone,

and never overwrite an outcome a tool set deliberately.

The `benignExit` exemption is narrow and deliberate: a non-zero exit that the caller

proved is a *result* would otherwise make the error count uninterpretable, which is the

opposite of what marking failures was for. A timeout is never exempt — it is a failure

whatever the program's exit convention says.
