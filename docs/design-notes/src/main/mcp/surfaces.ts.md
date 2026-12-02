# Design notes: `src/main/mcp/surfaces.ts`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `(file)`

The model-facing surfaces this app publishes, and what each one is for.

ChatGPT connects to one MCP server per connector, and the *whole* of that server's
tool list is one discovery unit: `api_tool.list_resources(paths=["Name"])` with no
query returns every schema the server advertises. A query narrows it, but nothing
guarantees the harness will ask a narrow one, so the honest planning number for a
surface is its complete tools/list — not the subset a lucky query would return.

That is the entire reason this file exists. Splitting into separate servers is the
only mechanism that actually bounds the worst case, because a separate server is a
separate discovery boundary that no query can cross.

It is deliberately not a splitting free-for-all. Every extra surface is another
connector the user has to create, name, describe and keep connected, and on the
OpenAI tunnel it is another tunnel id as well (see `docs/tool-surface.md` §6.4).
A surface has to earn that. The test applied here is: a distinct capability boundary
the user already thinks in, plus enough schema weight that folding it into Core
would meaningfully raise Core's no-query cost.

Two surfaces pass that test today.

## `CONNECTOR_BRAND`

Brand shown to the user and pasted into ChatGPT.

One constant because it appears in the MCP server name, the suggested connector
name and the setup cards, and those three drifting apart is how a user ends up with
a connector whose name does not match the thing the instructions told them to type.

## `SurfaceDefinition > serverName`

MCP server name. Stable; ChatGPT keys its cached metadata off it.

## `SurfaceDefinition > connectorName`

Exactly what the user should type as the connector name in ChatGPT.

Offered as copyable text rather than described, because the name is also the
retrieval handle: `paths=["…"]` is matched against it, and a user who invents
"my pc" gets a surface the model cannot address by name.

## `SurfaceDefinition > description`

Exactly what the user should paste as the connector description.

This is the single most load-bearing string in the whole design. Before any
discovery has happened the model holds the server name and this sentence and
nothing else, and it decides from them alone whether to pull this surface's
schemas at all. So it is written as vocabulary, not as prose: the words a person
would actually use for the work live in here, because a query that misses is
indistinguishable to the model from a capability that does not exist.

## `SurfaceDefinition > cardSummary`

Short line for the setup card, in the app's own voice.

## `SurfaceDefinition > required`

Whether the app is usable without it. Core is required; Desktop is opt-in and
most sessions never want it.

## `SurfaceDefinition > tools`

Every tool this surface can ever advertise, in listing order.

The authority for the setup UI's "what you get" list and server registration. A tool
that appears here and nowhere else is a bug in one direction; a tool registered on a
server that does not name it here is a bug in the other.

## `CORE`

Core — the coding loop.

`session` and `agents` live here rather than on surfaces of their own, and that is a
decision with a concrete reason rather than a tidiness preference:

 - `session` is how a chat discovers and reads local recordings of past or concurrently
   running work — including exact authored messages and the arguments/result of one call.
   That is part of the coding loop rather than an extra connector.
 - `agents` is one flat tool and is registered only while multi-agent mode is on.
   Fresh installs enable it; an existing config that keeps it off still pays nothing for
   it here. A dedicated connector for one conditional schema is pure setup overhead with
   no discovery benefit.

Core declares 13 possible tool names below, but at most 12 schemas are live at once. `find`
and the exec pair are mutually exclusive — `find` exists only when command execution is
off — so no runtime tools/list reaches all 13 declarations. `workstream` is the
unscoped setup tool; `cron` and the ordinary tools require its issued claim.

## `DESKTOP`

Desktop — seeing and driving Windows itself.

This one earns its boundary twice over. It is gated on permissions the user grants
separately and can switch off independently; its two schemas are the largest we publish, since
`computer` alone carries thirteen action variants; and the majority of coding sessions
never touch the desktop at all. Folding it into Core would put its weight into every
no-query discovery of the coding surface, for a capability most conversations do not
want.

## `surfaceIsUseful`

Whether a surface has anything to offer under these capabilities.

Desktop with neither screen, control nor clipboard access would advertise an empty tool list,
which is worse than not being offered: the user pays the whole setup cost for a
connector that can do nothing, and ChatGPT shows them a working connection. The
setup UI uses this to grey the card out and say why.

Core remains the required surface even when its live tool list is temporarily empty. Keeping
that identity stable is what lets permissions be enabled again without changing connectors.

Clipboard counts: it is reached through `computer`, so granting only the clipboard

still gives this surface something real to advertise.

## `usefulSurfaces`

Surfaces worth connecting under these capabilities, in setup order.
