# Specification Quality Checklist — 2026-12-03 revision

- [x] Owner intent explicitly requires an independent local interface and direct real ChatGPT web backend operations in both directions.
- [x] Official frontend source and DevTools are research/verification inputs, not runtime operation executors.
- [x] Durable account-scoped conversation graphs, cache-first reads, drafts, incremental sync, streams and interruption recovery are mandatory.
- [x] Real account identity, branches, model/effort, attachments, rich content, tools and ordinary mutations have testable user stories.
- [x] Architecture, data model, local interface, tasks and acceptance agree; no legacy composer fallback, flattened text-only final scope or no-storage requirement.
- [x] Evidence-dependent protocol details are identified for live investigation; no unverified route, authentication workaround, cursor or idempotency assumption is acceptance.
- [x] Existing owner-only deployment and MCP/workstream boundaries are retained without conflating recorder sessions with account conversation storage.
- [x] Independent live acceptance explicitly disables the native frontend, CDP and browser delivery path for direct operations; restart, quota, privacy and coexistence checks are required.
- [x] Historical facade results are preserved as history, not credited to the revised feature.
- [x] The client is stated as a replacement interface for ChatGPT.com; the replica's role in keeping backend request load low and the scope of the reverse-engineering are explicit.
- [x] Reuse-first construction is mandatory: named references for the interaction model, interface code, protocol, tool calls and chat comparison; a spike assembled from references comes first; new code is limited to functions no reference supplies.
- [x] The interface is specified region by region in ui.md: contents, controls, states, keys, the operation and request-load rule of each control, the reference of each behaviour, and acceptance scenarios for each region.
- [x] Each state machine is a TLA+ module that TLC checks and each graph is a DOT file; the documents link to them and do not restate them.
- [x] Open questions are settled from the references (the interval of the timed list check: research.md, Decisions). Each view of the signed-in page is in scope.
- [x] The command-line list of active chats, with model and length, is a requirement (FR-015).
- [ ] All target implementation and live acceptance tasks complete (see tasks.md and acceptance.md).
