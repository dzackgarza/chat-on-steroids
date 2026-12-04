# Quickstart and deployment contract

## Current deployment (historical facade, not the target feature)

The 2026-11-28 implementation installed the owner-only rack service
`cos-browser-chat.service`. Its signed-in native browser/CDP reader and legacy
send bridge are implementation dependencies to remove, not prerequisites for
the revised feature. See [acceptance.md](acceptance.md) for the actual prior
results. Do not claim that this service satisfies independent chat acceptance.

The shared-reader ownership repair keeps this historical facade's private surface and
legacy send path. Its native reads delegate through the main app's existing job route
using the existing owner-local credential. The main process alone owns session headers,
30-second request starts and the full-history hold. The sidecar imports only stateless
record decoding; it must not initialize another pacer or durable store. This maintenance
repair is not acceptance of the independent replacement specified below.

Decision: the spike is not installed on rack, and the checkout on rack stays at the
last revision of the facade (`ad127df6`) until task T026 installs the service. The
unit on rack starts `src/main/browser-chat/server.ts` of the checkout with no
arguments. The service in source after that revision is the spike service of the
next section: it has two required arguments and does not have the routes of the
facade, so a start of the unit at a later revision stops with the usage line of the
service. The installation of T026 gives the unit the two arguments.

The existing private entry point can be reached from the workstation:

```bash
uid=$(ssh rack id -u)
ssh -N -o ExitOnForwardFailure=yes -L "127.0.0.1:8780:/run/user/$uid/cos-browser-chat/http.sock" rack
```

Open <http://127.0.0.1:8780/> while SSH runs. Keep the forward loopback-only;
never expose the socket through the MCP tunnel. On rack inspect the current
service with `systemctl --user status cos-browser-chat`. This documents access
to the prior deployment; it is not a claim of live acceptance of the new design.

## Spike (tasks T027 and T028)

The source service is the spike service. It serves one built interface
directory and the export library of `chatgpt-web-export` on its private socket.
`just spike` starts the service and a relay from the loopback port to the
socket:

```bash
just spike BUILT_INTERFACE_DIRECTORY EXPORT_LIBRARY_ROOT
```

The two arguments have the environment variables `COS_SPIKE_INTERFACE` and
`COS_SPIKE_LIBRARY` as their defaults. The service reads the bodies of the
library when it starts (about 10 seconds for 2200 chats), then prints that it
listens. Open <http://127.0.0.1:8780/>.

The interface is the fork of Open WebUI.
[interface/open-webui/UPSTREAM.md](../../interface/open-webui/UPSTREAM.md) gives
its build; the built directory is `build` in the checkout of the fork.

The check of the built interface starts its own service, relay and isolated
headless Chromium. It reads its oracle from the files of the export library:

```bash
COS_SPIKE_INTERFACE=BUILT_INTERFACE_DIRECTORY \
COS_SPIKE_LIBRARY=EXPORT_LIBRARY_ROOT COS_SPIKE_CHAT=CONVERSATION_ID \
COS_SPIKE_SHOTS=SCREENSHOT_DIRECTORY COS_BROWSER_CHAT_CHROME=CHROME \
just test-script scripts/test-browser-chat-spike.ts
```

The conversation must have
two shown versions of one message, and mathematics with no dollar sign outside
code on its current branch. The screenshots show real chat text: keep the
directory out of the repository.

`scripts/test-browser-chat-spike-send.ts` and
`scripts/test-browser-chat-spike-states.ts` take the same variables and check the
delivery states of a send; `scripts/test-browser-chat-spike-actions.ts` checks
regenerate, edit, pin, unpin and delete. The ended session gives `notSent` and the
refusal of a stop with no request to ChatGPT. The other states come from the relay
of the test, which answers `POST /api/send`, `GET /api/sends` and
`POST /api/operation` and adds operation events to `GET /api/events`.
`scripts/browser-chat-spike-page.ts` holds the code that the four files share.

## Target deployment and user flow

Implement and accept the revised service before promoting it. Retain the
private socket entry point, owner-only runtime directory and service lifecycle.
Keep durable account storage in the owner's private persistent data directory,
not the checkout, temporary runtime directory or extension storage. Migrate
compatible records without overwriting unrelated data. The authorized
credential provider is separate from the persistent chat replica.

1. Start the local service. Establish the real account session through the
   verified authorized flow if necessary. No running ChatGPT.com tab, CDP
   server, extension or legacy send bridge is needed for subsequent chat use.
2. Open the local UI. Browse cached conversations and projects, search and
   open by ID; missing state hydrates through direct backend calls.
3. Select a branch, write or restore a draft, choose the available controls
   and send. The local UI receives actual incremental generation events.
   Reopen the UI or restart the service and recover state without resending.
4. Use ordinary conversation management, attachments and enabled tools in
   the local interface. Inspect freshness and sync errors; refresh explicitly
   where needed. During upstream failure, previously cached authorized
   conversations remain readable; account restrictions still apply.
5. Clear local copies separately from remote deletion.
   Check the actual outcome of any uncertain operation before another send.

The implementation must document the verified credential setup/renewal,
persistent store location, private service install/restart and migration
commands and exact deployed acceptance invocation. Do not prescribe guessed
auth steps or claim the current legacy commands prove the new design.

## Verification

Extend `scripts/test-browser-chat-spike.ts` to perform the direct-client smoke and
complete [acceptance matrix](acceptance.md). Use the real UI served over the
private entry point, an isolated test environment without native-site/CDP or
bridge delivery, and independent real backend records. Verify offline cache
and restart, sync and interruption recovery, real ordinary chat workflows,
privacy and legacy coexistence. Record request count and elapsed time; respect
shared limits.
