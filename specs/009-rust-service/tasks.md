# GitHub work unit #8 [dzackgarza/chat-on-steroids#8](https://github.com/dzackgarza/chat-on-steroids/issues/8)
<!-- GENERATED FROM plan.json — DO NOT EDIT -->

- **Feature:** `009-rust-service`
- **Workflow:** `owner-sdd`

<!-- itree-task-document:v1:start -->
## Milestone v1.1: Run a command under its existing folder grants without an open window
Deliverable: The owner can start a command through Core, close the client and retrieve the same result. A relocated workspace has exactly the access granted to its destination.
Inspect: Run the service acceptance exercises and the relocated-directory cases. Lose the first reply, reconnect and compare side effects, claim, permissions and tunnel continuity with the running process.
Acceptance: just test

### Unit U01: T001, T002
Paths: service/**, .gitignore, justfile, .github/workflows/ci.yml
Budget: 1h
Agent: standard
- [x] T001 id = "T001"
    order = 0
    prerequisites = []
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "b2dd6b71402ea2741850609bc2f52d7da79d0721", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/b2dd6b71402ea2741850609bc2f52d7da79d0721"}]}
    goals = []
    description = "[US1] Implement the headless service, profile, public MCP and tunnel in `service/src/`. Preserve execution identity, configured authority, rules coverage, local transactional claims and receipts, command admission and result retrieval."
    acceptance = "In `service/tests/service.rs` exercise real command side effects, unavailable history, claim isolation, denied requests, dropped first response and reconnect without replay. Record a real tunnel continuity check separately."
- [x] T002 id = "T002"
    order = 1
    prerequisites = ["T001"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "b2dd6b71402ea2741850609bc2f52d7da79d0721", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/b2dd6b71402ea2741850609bc2f52d7da79d0721"}]}
    goals = []
    description = "[US2] Serve the authenticated controls in `service/src/` from that same process."
    acceptance = "In `service/tests/service.rs` exercise two clients, settings and events, roots, credentials, diagnostics, explicit disconnect/reconnect, second-start refusal, shutdown under load, child cleanup, committed receipts and permissions after restart. Run the same check in Linux CI."

### Unit U03: T004
Paths: service/**, src/main/**, src/renderer/**, scripts/test-sandbox-approved-alias.ts, package.json, bun.lock, electron-builder.yml, docs/**, AGENTS.md, justfile, specs/009-rust-service/**
Budget: 1h
Agent: standard
- [x] T004 id = "T004"
    order = 2
    prerequisites = ["T001", "T002"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "25d353601f2bd33e22128b14d367a1e4c19e5f39", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/25d353601f2bd33e22128b14d367a1e4c19e5f39"}]}
    goals = []
    description = "[US1] [US2] Give a relocated workspace the same access under the owner's current grants ([Relocated workspaces](spec.md#relocated-workspaces), [plan](plan.md#workspace-repair-for-18)). Select an independently approved destination and use its directory capability at each file operation of `service/src/` and of the Core tools that still serve the connector. In Core use the root operations of `@openclaw/fs-safe`; in the Rust service use `cap-std`. Let the owner add a folder that contains or lies in an approved folder. A claim keeps the directory as the worker spelled it. Delete the enforcement that this replaces."
    acceptance = "In `service/tests/workspace.rs` first show the refusal across two approved folders, then pass the same case and the cases that the plan lists: both grant orders, nested and moved folders, new files, dangling links, traversal, retargeting during use, revocation, stale claims, read-only mode and restart. `scripts/test-sandbox-approved-alias.ts` adds a parent folder over an approved child through the owner operation of Core, then calls its real tools for read, list, search, patch, image, registration and the starting directory of a command, with a target changed during use and a destination outside each grant that is refused with no content and no change. An unrelated folder stays usable. `just install` delivers Core, and the read that failed in #18 succeeds on the installed connector for a disposable checkout that was moved and linked, while an outside destination is refused. #7 verifies the installed Rust service and the other hosts."

## Milestone v1.2: Inspect and operate the selected Windows desktop
Deliverable: The owner can identify a real window and use the Desktop tools against its current frame. A refused action reports which controls remain available.
Inspect: Use the interactive Windows runner to enumerate windows, inspect a frame and act on the selected target. Repeat with stale bounds and denied permissions. Compare the refusal with the real tool list.
Acceptance: just test

### Unit U04: T005
Paths: service/**, src/main/computer/helper.ps1, src/main/computer/helper.ts, electron.vite.config.ts, .github/workflows/ci.yml, justfile, specs/009-rust-service/**
Budget: 1h
Agent: standard
- [x] T005 id = "T005"
    order = 3
    prerequisites = ["T001", "T002"]
    requirements = []
    evidence = {"pending": "009-rust-service T005 acceptance"}
    goals = []
    description = "[US1] Serve the two Windows Desktop tools, `observe` and `computer`, from the Rust service ([Desktop tools](spec.md#desktop-tools)). Move the script of `src/main/computer/helper.ts` to one file that both programs start, and keep its JSON requests and replies. In `service/src/computer` keep the action list, the checks of the frame and of the window, the bounds and the permissions of `src/main/mcp/tools-desktop.ts` and `src/main/computer/index.ts`."
    acceptance = "In `service/tests/computer.rs`, on the Windows runner of `.github/workflows/ci.yml` with an interactive desktop, call the tools through MCP: list the windows, take a screenshot of a disposable window, set and read its text by reference, type text with a character outside ASCII, write and read a unique clipboard value, and refuse an action on a moved window. With each of the permissions screen, control, clipboardRead and clipboardWrite off, the service refuses its actions and they have no effect. On Linux and macOS the service lists neither tool and refuses a call. #7 verifies the installed service on the owner's Windows host."

### Unit U06: T007
Paths: service/**, docs/design-notes/**, specs/009-rust-service/**
Budget: 1h
Agent: standard
- [x] T007 id = "T007"
    order = 4
    prerequisites = ["T005"]
    requirements = []
    evidence = {"pending": "009-rust-service T007 acceptance"}
    goals = []
    description = "[US1] Correct the texts that the model reads from the Desktop tools. A refusal names only tools that the service has, and the schema of `observe` states what `match` compares and both default limits. Move the design notes of `src/main/computer/helper.ps1` to `docs/design-notes` with the reasons for the extended keys and the clipboard thread."
    acceptance = "No text of `service/src/computer` names a tool that the service does not serve. The schema of `observe` agrees with the [contract](contracts/desktop.md). `service/tests/computer.rs` passes on the Windows runner of `.github/workflows/ci.yml`."

## Milestone v1.3: Run ordinary and isolated work under one service after migration
Deliverable: An administrator can run a scheduled isolated job beside an ordinary workstream. The installed callers keep working after the older hosts close.
Inspect: Run the feature 015 scenarios, restart and inspect cleanup. Exercise the real chat and administrative clients and confirm only the designated service owns the running operations after retirement.
Acceptance: just test

### Unit U08: T008
Paths: service/**, package.json, bun.lock, AGENTS.md, scripts/scheduled-work.mjs, src/main/bridge.ts, src/main/isolation.ts, src/main/scheduled/**, scripts/test-isolated-workspaces.ts, justfile, docs/**, specs/015-isolated-worker-workspaces/**, specs/009-rust-service/**
Budget: 4h
Agent: standard
- [ ] T008 id = "T008"
    order = 5
    prerequisites = ["dzackgarza/chat-on-steroids#11:T010", "dzackgarza/chat-on-steroids#11:T011"]
    requirements = []
    evidence = {"pending": "009-rust-service T008 acceptance"}
    goals = []
    description = "Prepare an isolated invocation in its own copied workspace using the existing isolation contract, rsync and sandbox-runtime. Enforce the validated roots, exclusions and file-tool restrictions."
    acceptance = "Run the Linux service cases for validation, copy, exclusions and confinement with the real sandbox. Check that the ordinary workstream still sees its approved roots."

### Unit U09: T009
Paths: service/**, package.json, bun.lock, AGENTS.md, scripts/scheduled-work.mjs, src/main/bridge.ts, src/main/isolation.ts, src/main/scheduled/**, scripts/test-isolated-workspaces.ts, justfile, docs/**, specs/015-isolated-worker-workspaces/**, specs/009-rust-service/**
Budget: 3h
Agent: standard
- [ ] T009 id = "T009"
    order = 6
    prerequisites = ["dzackgarza/chat-on-steroids#11:T010", "dzackgarza/chat-on-steroids#11:T011", "T008"]
    requirements = []
    evidence = {"pending": "009-rust-service T009 acceptance"}
    goals = []
    description = "Bind the isolated directory to the scheduled occurrence and its claim. Enforce the tool refusals and release the workspace on termination or restart."
    acceptance = "Exercise distinct scheduled runs, a rejected stale token, session and agents refusals and cleanup of an unowned directory. Check the contract codes and evidence."

### Unit U05: T006
Paths: service/**, package.json, bun.lock, AGENTS.md, scripts/scheduled-work.mjs, src/main/bridge.ts, src/main/isolation.ts, src/main/scheduled/**, scripts/test-isolated-workspaces.ts, justfile, docs/**, specs/015-isolated-worker-workspaces/**, specs/009-rust-service/**
Budget: 4h
Agent: standard
- [ ] T006 id = "T006"
    order = 7
    prerequisites = ["dzackgarza/chat-on-steroids#11:T010", "dzackgarza/chat-on-steroids#11:T011", "T008", "T009"]
    requirements = []
    evidence = {"pending": "009-rust-service T006 acceptance"}
    goals = []
    description = "[US1] [US2] Serve the isolated workspaces of [feature 015](../015-isolated-worker-workspaces/spec.md) from the Rust service, with the routes, tool refusals, error codes, states and evidence of its [contract](../015-isolated-worker-workspaces/contracts/isolation.md). A task of the service scheduler accepts `isolation`, also with a schedule. Confine commands with Anthropic's `sandbox-runtime` 0.0.84 and copy with `rsync`, as [research D1, D3 and D6](../015-isolated-worker-workspaces/research.md) of feature 015 state. Write no sandbox launcher, pattern matcher or recursive copy, and do not port those of `src/main/isolation.ts`. Then delete the isolated task route of `src/main/bridge.ts` and the desktop code that only it uses."
    acceptance = "In `service/tests/isolation.rs`, on Linux with the real `sandbox-runtime`, repeat the cases of `scripts/test-isolated-workspaces.ts` through the running service: validation, copy and exclusions, confinement, file tools, refused `session` and `agents` calls, claim tokens, launch, lifecycle and cleanup, and an ordinary workstream beside an isolated one. SC-001 to SC-005 of feature 015 hold. A scheduled occurrence of an isolated task gets its own directory. A restart with an unowned directory removes it. The recipe of these cases runs one named case in at most 60 seconds."

### Unit U10: T010
Paths: src/**, scripts/**, docs/**, AGENTS.md, README.md, package.json, electron.vite.config.ts, justfile, .github/**, service/**, specs/003-browser-chat/**
Budget: 4h
Agent: standard
- [ ] T010 id = "T010"
    order = 8
    prerequisites = ["T001", "T002", "T005", "T006", "dzackgarza/chat-on-steroids#11:T012", "dzackgarza/chat-on-steroids#11:T011", "dzackgarza/chat-on-steroids#12:T003", "dzackgarza/chat-on-steroids#23:T046", "dzackgarza/chat-on-steroids#23:T047", "dzackgarza/chat-on-steroids#11:T014"]
    requirements = []
    evidence = {"pending": "009-rust-service T010 acceptance"}
    goals = []
    description = "Move the live administrator, chat and bridge callers to the authenticated service. Exercise them while the previous hosts are still available for comparison."
    acceptance = "Use real administrator and chat operations. Reconnect both callers and compare the durable result, recorder and process identity. Check the Desktop helper through its new service owner."

### Unit U02: T003
Paths: src/**, scripts/**, docs/**, AGENTS.md, README.md, package.json, electron.vite.config.ts, justfile, .github/**, service/**, specs/003-browser-chat/**
Budget: 4h
Agent: standard
- [ ] T003 id = "T003"
    order = 9
    prerequisites = ["T001", "T002", "T005", "T006", "dzackgarza/chat-on-steroids#11:T012", "dzackgarza/chat-on-steroids#11:T011", "dzackgarza/chat-on-steroids#12:T003", "dzackgarza/chat-on-steroids#23:T046", "dzackgarza/chat-on-steroids#23:T047", "dzackgarza/chat-on-steroids#11:T014", "T010"]
    requirements = []
    evidence = {"pending": "009-rust-service T003 acceptance"}
    goals = []
    description = "[US1] [US2] Move surviving consumers of `src/main/ipc.ts`, the callers of `src/main/browser-chat` and its host, and the callers of each owner control route of `src/main/bridge.ts` that is still in use to the running service. Then delete those parts. Then delete also the TypeScript Desktop tools: `src/main/mcp/tools-desktop.ts`, the `desktop` surface of `src/main/mcp/surfaces.ts` and `src/main/computer/`, except `helper.ps1`. Retire runtime construction and teardown in `src/main/index.ts` and `src/main/headless.ts` and update their launch references and architecture map."
    acceptance = "Verify existing chat and administrator callers against real operations before removing their hosts. Preserve the direct chat, recorder and client obligations in #11, #12 and #23. Check type, privacy and applicable real connector behavior at delivery. Both unit checkpoints require the same service behavior. #7 owns final installed cross-host verification."

<!-- itree-task-document:v1:end -->
