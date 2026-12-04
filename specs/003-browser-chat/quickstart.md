# Quickstart and deployment contract

## Deployment

The browser chat runs on the computer where the owner uses it, the laptop. Its data
source is ChatGPT. The rack has no part in it: workstreams on the rack can own some of
the chats, and the interface shows those chats as chats of the account.

The app hosts it (plan.md, Phase 3). When the configuration of a copy of the app has a
`browserChat` section, the main process of that copy (the desktop app or the headless
daemon) starts the service at its own start, stops it at quit, and gives the app's
recorder the evidence of each send. The service listens on its owner-only socket
`$XDG_RUNTIME_DIR/cos-browser-chat/http.sock` and on <http://127.0.0.1:8780/>. The
section of the laptop's `~/.config/chat-on-steroids/config.json`:

```json
"browserChat": {
  "interfaceDir": "/home/<user>/gitclones/open-webui/build",
  "libraryRoot": "/home/<user>/agent-transcripts/chatgpt-browser",
  "chrome": "/bin/chromium"
}
```

| Value | Place |
| --- | --- |
| Built interface | `interfaceDir`; the service reads the directory again on each page load, so a new build needs no restart |
| Export library | `libraryRoot`; an empty replica takes its first chats from it |
| Chromium of the send challenge | `chrome` |
| Replica | `~/.local/share/chat-on-steroids/browser-chat/<account>.sqlite` (owner-only) |
| Session | `~/.config/chat-on-steroids/chatgpt-session.json` |

A change of the service code takes effect when the app is built and installed again
(`just install` on the laptop) and restarted. The log of the app has the start and its
failures ("browser chat did not start: …").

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
headless Chromium. It reads its oracle from the files of an export library, and
the service imports that library into the empty replica directory
`COS_SPIKE_DATA`. The full library is too large for a check of 60 seconds, so
the checks read a local subset of it. Build the subset once:

```bash
just spike-library CONVERSATION_ID EXPORT_LIBRARY_ROOT
```

The subset is in `~/.cache/chat-on-steroids/spike-library` (owner-only). It
holds the chat `CONVERSATION_ID`, the 110 newest recent chats, the 10 newest
pinned chats, the 10 newest archived chats and the newest chat of each project,
with all project directories and a manifest of only these chats. The build
reads the chats of the full library from the newest to the oldest and stops when
it has these numbers. To build again, move the directory
to the trash first. Then:

```bash
COS_SPIKE_PORT=FREE_LOOPBACK_PORT COS_SPIKE_INTERFACE=BUILT_INTERFACE_DIRECTORY \
COS_SPIKE_LIBRARY=~/.cache/chat-on-steroids/spike-library \
COS_SPIKE_DATA=EMPTY_REPLICA_DIRECTORY COS_SPIKE_CHAT=CONVERSATION_ID \
COS_SPIKE_SHOTS=SCREENSHOT_DIRECTORY COS_BROWSER_CHAT_CHROME=CHROME \
just test-script scripts/test-browser-chat-spike.ts
```

The check serves the page on `COS_SPIKE_PORT`, because the app holds port 8780; its
relay sends each request to the service with the host and origin of port 8780. The conversation must have
two shown versions of one message, and mathematics with no dollar sign outside
code on its current branch. The subset and the screenshots hold real chat text:
keep them out of the repository.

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
