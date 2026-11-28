# Quickstart

The rack deployment runs as the enabled systemd user service `cos-browser-chat.service`. On rack, check it with `systemctl --user status cos-browser-chat`; restart only this service after changes to its TypeScript server. The rack app and its authenticated browser must already be running.

From your workstation:

```bash
uid=$(ssh rack id -u)
ssh -N -o ExitOnForwardFailure=yes -L "127.0.0.1:8780:/run/user/$uid/cos-browser-chat/http.sock" rack
```

Keep SSH running and open <http://127.0.0.1:8780/>. Do not bind the forward to a public interface or expose it through the MCP tunnel.

For a manual installation on another Linux host, from the repository root run `node_modules/.bin/tsx src/main/browser-chat/server.ts` with `XDG_RUNTIME_DIR` set to your private runtime directory. It listens only on `$XDG_RUNTIME_DIR/cos-browser-chat/http.sock`. For a persistent systemd user service, set WorkingDirectory to the checkout, ExecStart to the installed Node executable and the checkout's `node_modules/tsx/dist/cli.mjs src/main/browser-chat/server.ts`, RuntimeDirectory=cos-browser-chat, RuntimeDirectoryMode=0700, UMask=0077, Restart=on-failure, and WantedBy=default.target. Enable the service after creating the unit. Do not launch a second instance on the same socket.

Use Chats, Archived, Projects, Load more, or Open by ID/URL. Select a conversation, read the current branch, and send a text message (up to 4000 characters); New chat uses the existing app's fresh-chat send route. The client polls stored history and generation status rather than streaming tokens. If the app queues a send, wait for its delivery receipt; never assume an unverified send failed and never submit a duplicate automatically. ChatGPT may limit history reads, in which case the retry time is displayed. Attachments are placeholders; model selection and uploads are not included.

Live browser acceptance: set `COS_BROWSER_CHAT_CHROME` to a Chrome executable and run `node_modules/.bin/tsx scripts/live-browser-chat.mts` with the SSH forward already open. On rack add `--rack` to use an isolated test profile and a temporary loopback relay protected by a random test header; the relay and profile are removed after the test. Rack Chrome uses its existing no-sandbox launch convention only in this isolated test profile. Add `--send` only to explicitly create a disposable real chat and send its follow-up. Do not rerun a queued or uncertain test send.
