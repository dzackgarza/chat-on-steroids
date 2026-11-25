# Design notes: `src/main/mcp/tools.ts`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `(file)`

Builds the MCP server for one surface.

There is no "the" tool list any more. Each connector is its own server with its own
`tools/list`, because that list is the unit ChatGPT discovers: a no-query discovery pull
returns everything one server advertises, so the only real way to bound what a
conversation can be handed is to publish less per server (`docs/tool-surface.md` §6.4).

The invariant this file enforces is that the boundary is *real*. A server registers the
tools its surface names and nothing else, so a Core server has no handler for `computer`
and answers a call for it with an unknown-tool error from the protocol layer itself.
There is no hidden acceptance of names a server did not advertise, and there is no
merged list — those would both be ways of claiming a separation the product does not have.

## `rulesNotice`

Tells a chat that claimed a workstream to read its rules first; rules-gate.ts enforces it.

## `claimNotice`

Tells the claiming chat to print the line that binds this workstream to it.

## `workstreamRefusal`

What a refused setup call means for the chat that made it, and what it does next.

## `workstreamRefusal > recheckSeconds`

Do not tell a successor to sleep through the ENTIRE five-minute lease

while the paired browser is checking a known terminal conversation.

The old instruction caused an exhausted claimant to block the scheduled

orchestrator even after an early release had become available.

## `buildServer > nested`

Rebuilt for every child against the live context, so a permission or approved-root

change while a script is awaiting takes effect on its next call.

## `buildServer > declared`

Cheap self-check on a property the tests assert and the design depends on: a surface

may register fewer tools than it declares — permissions decide that — but it may never

register one it does not declare. Logged rather than thrown, because refusing to serve

would turn a naming slip into a dead connector for the user.

## `SLEEP_MAX_SECONDS`

The longest single sleep: the workstream lease, so one call outlasts any held lock.

## `registerSleepTool`

A plain wait. Registered directly on the Core server, like setup, because it touches no
workspace and needs no workstream_id: a chat refused a held lock must be able to wait for
it to free without first holding anything. It admits no workstream call, so it renews no
lease — a holder that sleeps past its lease can lose its lock.

## `registerWorkstreamSetupTool`

The one unscoped setup operation. Deliberately registered directly on the Core server
rather than through `createRegistrar`, because that wrapper scopes every ordinary tool
with a required `workstream_id` — and setup is exactly the operation that must succeed
before any workstream_id exists.

`action=start` registers a new named workstream on the directory it declares, which is
fixed for the life of the workstream; `action=continue` reclaims an existing one after
its short tool-idle grace, including controller-paused workstreams. Either returns the
opaque `workstream_id` required on ordinary calls.
