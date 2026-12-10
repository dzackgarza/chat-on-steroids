# Design notes: `src/main/mcp/server.ts`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `(file)`

The local MCP endpoint.

Bound to 127.0.0.1 on an ephemeral port, never 0.0.0.0, so nothing on the LAN can
reach it. Four independent checks run before any MCP handling:
  1. the request path must carry the per-session secret token
  2. the Host header must be loopback (DNS rebinding protection)
  3. a present Origin header must be loopback (a browser cannot drive this endpoint)
  4. the body must be within a sane size

The MCP handler is built per request from live config, so toggling a permission in
the UI takes effect on the very next call without restarting anything.

Two things here exist purely because of what talks to this server. tunnel-client
runs OAuth discovery (RFC 9728) against it on every start and decodes whatever
comes back as JSON without looking at the status code, so this server answers the
protected-resource metadata request properly and never emits a non-JSON body.

## `McpEndpoint > url`

The Core surface's URL, including its secret path segment.

Kept as a named field because Core is the connector the app cannot work without and
most callers mean exactly it.

## `McpEndpoint > urls`

One URL per surface, each with its own token.

Separate paths rather than separate ports: one listener is simpler to start, stop and
firewall, and a public tunnel that publishes the origin publishes both surfaces with no
extra process. What matters for the design is not which socket a request arrived on but
which MCP server answers it, and each path is wired to exactly one (see `buildServer`).

## `McpEndpoint > stop`

Stops accepting new requests and drains accepted ones.

Ordinary disconnect/reconnect callers omit `forceAfterMs`: severing an active response
after its mutation committed creates an ambiguous retry boundary. Final process shutdown
may opt into a bounded force because the process is exiting either way.

## `PRM_PREFIX`

RFC 9728 §3.1: the metadata for a resource at /x lives at /.well-known/…/x.

## `jsonError`

Everything that is not the MCP endpoint answers with JSON.

The reason is not tidiness. tunnel-client's OAuth discovery decodes the body of
these probes as JSON whatever the status code is, so a plain-text "Not found"
surfaced as `invalid character 'N' looking for beginning of value` and left the
client's OAuth state permanently in a failed state.

## `listsTools`

Buffers an HTTP body only when its size is not already bounded by Content-Length.

The MCP Node adapter otherwise concatenates a chunked/missing-length request to an
unbounded JS string before parsing it. Stop retaining bytes at the same 8 MiB limit the
header guard advertises, answer immediately, and drain the remaining socket bytes without
keeping them in memory.

Whether a JSON-RPC body (single or batch) asks for tools/list.

## `listTools`

The handler's own tools/list answer, asked for exactly as a client would ask.

## `readBoundedJsonBody > onData`

Do not leave the unread request applying backpressure to this connection. Its

remaining bytes are discarded by Node rather than accumulated by us.

## `protectedResourceMetadata`

RFC 9728 protected resource metadata.

This server is not protected by OAuth — the unguessable path token is what
authorises a caller — so the document names the resource and lists no
authorization server. That is the truthful "no OAuth here" answer, and it is what
stops a client from either failing discovery or trying to start an OAuth flow.

It is served only at the token-qualified URL. Anyone who can form that URL already
knows the token, so the `resource` field gives nothing away; serving it at the bare
/.well-known root would hand the token to any local process that asked.

## `requestSeenAt`

When ChatGPT last actually reached this app, epoch ms.

This is the only end-to-end proof that exists: the tunnel can be up and OpenAI
reachable while ChatGPT still refuses to call the connector, and only a request
landing here distinguishes those two.

## `surfaceRequestAt`

The same clock per connector.

With two connectors, "ChatGPT reached this app" no longer means "both connectors were
created and work". A user whose Core connector is healthy and who never added the
optional Desktop one would otherwise be shown a finished setup, so the setup screen
asks each surface for itself.

## `SELF_TEST_HEADER`

Lets the self-test call this server without being mistaken for ChatGPT.

The self-test drives the loopback endpoint over real HTTP, so without this it would
set the clock above and turn the one honest end-to-end signal into a green light
this app switched on itself. The value is random per session and never leaves the
process, so nothing outside can claim to be the self-test.

## `tunnelProbeHeaders`

Header injected only into tunnel-client's own discovery/startup probes.

## `SurfaceExposure`

Starts the local MCP server.

`getContext` is called on every request so that roots and capabilities are read
fresh; nothing about the permission state is captured at startup.

## `surfaceExposure`

What each independently discoverable connector has already exposed.

Core and Desktop share one loopback listener, but they are separate MCP servers to the
client. Keeping this as one global snapshot let a Desktop request freeze Core's mutually
exclusive `find`/exec choice before Core had ever been discovered, and it could similarly
preserve Core-only feature exposure solely because the other connector was queried first.
Monotonicity therefore has to be per surface, which is the same boundary ChatGPT caches.

## `forgetExposedSurface`

Forgets what this endpoint has ever exposed, so the next snapshot is built from the
settings as they stand now.

The monotonic rule above is about not deleting a tool from under a *cached* snapshot, and
that is the right default — but it made switching multi-agent mode off a decision the app
could never carry out: the `agents` tool stayed registered for as long as the app kept
running, so a user who tried the feature once was stuck with it.

So turning a feature off calls this, and the app tells the user to reconnect the connector
in ChatGPT. That reconnect is what makes it clean: ChatGPT re-reads the tool list, and what
it reads has no trace of the feature. The cost is the one thing the monotonic rule was
buying — a call from the stale snapshot in an already-open chat now fails as an unknown
tool rather than as a tidy refusal — which is why this is only ever called for a
deliberate settings change and never on its own.

## `startMcpServer`

A per-session token in the path is what authorises callers. It is regenerated on

every app start, so a URL that leaks stops working when the app restarts.

## `startMcpServer > surfacePaths`

One path per surface, each with its own token. Distinct tokens rather than one shared

secret because the two connectors are configured separately in ChatGPT and may be

shared, revoked or re-pasted at different times; a single token would make "give me

Desktop" and "give me everything" the same act.

## `startMcpServer`

ChatGPT can keep a cached tools/list snapshot for the lifetime of a connector

session. If a permission is disabled after that snapshot was loaded, removing the

tool immediately makes the old snapshot call an unknown tool and some clients

surface that as a transport-level UNKNOWN/TaskGroup failure. Keep the exposed

surface monotonic for this local endpoint instead: newly enabled tools appear,

previously exposed tools remain registered, and their handlers return the clear

TOOL_DISABLED result while the live capability is off. A fresh app/server start

resets the surface to the permissions that are enabled at that point.

## `startMcpServer > routes`

One handler per surface, and the routing below is the only thing that decides which

one sees a request. This is what makes the discovery boundary real rather than

advertised: the Core handler has no `computer` registered at all, so a call for it

fails as an unknown tool inside the protocol layer, with nothing here to "helpfully"

forward it to the other surface.

## `startMcpServer > route`

Logged for every request, so the Activity tab shows what actually arrived and

what it was answered with. The path is reduced to a shape — it carries the

session token — and nothing from the body is logged.

## `startMcpServer > optional`

Streamable HTTP makes the server-opened SSE stream and session deletion

optional, and 405 is the prescribed answer for a server that offers

neither. ChatGPT probes for both on every connect, so treating those two

as failures would put a pair of red lines in the log on a healthy

connection and bury the errors that do matter.

## `startMcpServer > server`

Count only a validated request to the actual MCP endpoint. OAuth metadata,

404s, our own self-test and tunnel-client's startup initialize probe are not

evidence that ChatGPT itself reached the connector.

## `startMcpServer > identity`

Retain transport metadata for diagnostics and historical correlation. Current

caller identity comes from the admitted workstream id.

## `startMcpServer > server`

Observe before adapter dispatch; never log header values or the secret URL.

Bound chatter by the finite set of surface/header states per endpoint lifetime.

## `startMcpServer > chatGptCore`

ChatGPT's tools/list through the managed tunnel is the moment its schema snapshot changes

(connector-schema.ts). The OpenAI tunnel is outbound and does not supply a Cloudflare

forwarding header. The same boundary used above for requestSeenAt is the evidence here:

exclude this process's self-test and tunnel-client's marked startup probe; any remaining

request to the secret Core MCP endpoint arrived through the configured connector path.

## `startMcpServer`

Reject slow or oversized bodies rather than holding sockets open indefinitely.

Known only once the OS has handed us a port, and needed by each metadata document as

that surface's canonical resource identifier.

## `startMcpServer > settled`

Stop accepting new work, but let requests already accepted by the MCP adapter

finish and deliver their result. Destroying active sockets here created ambiguous

commits: the caller saw `fetch failed` and could retry while the original mutation

continued in this process. `server.close()` drains active connections. There is no

force deadline for an ordinary disconnect/reconnect; only final process shutdown

opts into one explicitly, where remaining work cannot outlive the app anyway.

## `startMcpServer > force`

Force first, report second. This timer is the only thing between a wedged

peer and a shutdown that never ends, so nothing it depends on may sit behind

a call that could throw — and logging reaches the renderer, which by this

point in a quit is already gone.
