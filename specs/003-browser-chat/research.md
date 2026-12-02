# Research: discover the actual ChatGPT backend, not a page-control adapter

## Existing evidence and reuse

- [Observed API catalogue](../../docs/chatgpt-backend-api.md) distinguishes live,
  wire, page, bundle, archive and repository evidence. Its current conversation
  graph, account list, batch, stream status, rate-limit and write/stream
  descriptions are the starting point, not a stable vendor API guarantee.
- [Generated OpenAPI](../../docs/chatgpt-backend-api.openapi.json) and
  `scripts/chatgpt-openapi.py` extract call sites from real page HTML, loaded
  and lazy JavaScript chunks with tree-sitter, cache content-hashed chunks and
  preserve evidence labels. `scripts/chatgpt-live-schemas.py` and
  `docs/chatgpt-backend-api-live-schemas.json` record observed response shapes.
  Extracted path/method/field names alone do not establish valid requests.
- `scheduled/reader.ts` contains useful typed projections and history backoff,
  but currently evaluates fetch through a CDP-controlled same-origin page.
  `scheduled/deliver.ts` and the extension contain real send/stream observations.
  Reuse protocol facts and compatible validation, not their browser execution.
- The original bridge sends via native ChatGPT composer automation; its 4000
  UTF-16 character limit is not evidence of a backend limit. Neither that bridge
  nor the current reader establishes independent direct send/authentication.

## Reference implementations to reuse (FR-013)

The spec requires assembly from references. This section names each reference
and the part to take from it.

### In this repository and its sibling tool

| Reference | Take from it |
|---|---|
| `docs/chatgpt-backend-api.md`, the generated OpenAPI and the live schemas | Observed routes, body and node shapes, content types, rate limits, write and stream behaviour. |
| `extension/` (`chatgpt-dom.js`, `content.js`, `fiber.js`, `background.js`, `sidebar-chats.js`) | Protocol facts and code for the list, batch, body and stream-status reads, archive and restore, typed stream errors, turn lifecycle and the resolution of structured final answers. Take the knowledge and the code; the running service does not load the extension. |
| `src/main/session/recorder.ts`, `src/main/session/correlation.ts`, `src/shared/chronology.ts` | The existing interpretation of backend tool calls and MCP call evidence, and the ordering of a timeline. |
| `src/renderer/chat.ts` (`renderedMessage`) | The allowlist renderer for untrusted captured chat HTML. |
| `chatgpt-web-export`: `library.py` (`needs_detail_fetch`, `entry_is_complete`, `relocate_entry`), `sync.py` (`sync_library`), `markdown.py`, `models.py` | Change detection from an index hash and a detail hash, the test for a complete local copy, project moves without a detail request, the refusal of a bulk detail fetch above a bound, the pause between detail requests, typed index and detail records, and conversion of a body to Markdown. Its page-evaluated fetch is a research tool, not the client transport. |
| The export library that `chatgpt-web-export` wrote | Real conversation bodies in the backend format. They supply the spike and the first replica import with no backend request. |

### Interaction model

The ChatGPT and Claude desktop apps define the model for many chats: a sidebar
with projects and recent chats, search, archive, one thread view with a composer,
and the state of each chat visible in the list. The Codex and Claude Code desktop
apps define the same model for many concurrent sessions grouped by project.
Reproduce these models. Do not design a new one.

### Open-source interface code (GitHub data captured 2026-12-02)

| Repository | License | Stack | Last push | Use |
|---|---|---|---|---|
| `assistant-ui/assistant-ui` | MIT | TypeScript, React components | 2026-12-02 | **Selected base.** See Decisions. |
| `LibreChat-AI/LibreChat` | MIT | TypeScript, React client with its own server | 2026-12-02 | Copy source for single components. |
| `huggingface/chat-ui` | Apache-2.0 | TypeScript, SvelteKit application | 2026-11-30 | Copy source for single components. |
| `ChatGPTNextWeb/NextChat` | MIT | TypeScript, Next.js application | 2026-10-20 | Copy source for single components. |
| `enricoros/big-AGI` | MIT | TypeScript application | 2026-12-02 | Copy source for single components. |
| `mckaywrigley/chatbot-ui` | MIT | TypeScript application | 2024-08-03 | Layout reference only; no recent maintenance. |
| `pionxzh/chatgpt-exporter` | MIT | TypeScript userscript | 2026-11-30 | Reads the same conversation bodies; reference for body-to-document conversion. |
| `openai/codex` | Apache-2.0 | Rust | 2026-12-02 | Source of the Codex client; reference for session and tool-call presentation. |
| `Threadlines/threadlines`, `Dimillian/CodexMonitor` | MIT | TypeScript desktop clients for coding agents | 2026-12-02, 2026-03-26 | Layout reference for many sessions grouped by project. |
| `open-webui/open-webui` | Own license with a branding condition | Svelte application | 2026-12-02 | Do not copy before the license is read against this repository's MIT license. |
| `lobehub/lobehub` | LobeHub Community License | TypeScript application | 2026-12-02 | Do not copy before the license is read. |
| `siteboon/claudecodeui` | AGPL-3.0 | TypeScript | 2026-12-01 | Do not copy: the license is not compatible with MIT. |

Only `assistant-ui` was examined beyond license and activity. The fit of every
other row is not yet established; examine the repository before code is copied
from it.

## Required empirical work

| Area | Evidence needed before implementation acceptance |
|---|---|
| Account and session | Real account/workspace identity, authorized session establishment and renewal, expiration/revocation, entitlement and rejection semantics. Direct service requests with the official frontend absent. If a provider requires an interactive auth ceremony, keep it separate from the chat runtime; never bypass protections. |
| Discovery and sync | Actual list/archive/project/search paging and ordering, available update indicators and delta/message endpoints, true deletion vs. inaccessible results, branch/current-node semantics, quota and Retry-After behavior. |
| Writes | Real new/existing request and response identities, parent/branch selection, model/effort and context fields, edit/regenerate/stop and management mutations, refusal and error semantics. Verify accepted mutation against independent stored records. |
| Streaming | Actual event grammar and ordering, message identity/delta application, structured content/tool events, terminal and error evidence, disconnect/resume behavior, cursor/idempotency only if observed. |
| Rich interaction | Actual attachment upload/metadata/retrieval lifecycle, content schemas, available model controls, tools/connectors and consent/permission workflows. Do not manufacture unsupported feature availability. |

Investigate with DevTools network recording and actual call-site/source
inspection, including lazy modules and their request/response transformations.
Use small authorized disposable conversations and compare wire observations
against later server records. For each operation record date, source/code
reference (including bundle build/hash if available), method, schema, response
and error classes, evidence level, account prerequisites and test references.
Redact credentials, real identifiers and private content from committed
evidence. Generate the machine-readable catalogue via its existing generator
and capture only relevant authorized visible state. Do not commit scraped
website bundles, private data or credential material.

## Decisions

- Interface base: `assistant-ui` with its external-store runtime (recommended;
  the owner can select a different row). The local service already owns the
  messages, so the base must take an external message store. This runtime takes a
  message tree in which each message has an `id` and a `parentId`, which is the
  shape of the conversation graph in the replica. It shows the edit, regenerate,
  stop and branch controls when the matching callback (`onEdit`, `onReload`,
  `onCancel`, `setMessages`) is supplied, and it keeps the selected branch head
  outside the component. Its repository has examples for an external store, a
  custom thread list, a resumable stream and tool approval. It has no server or
  storage to remove. The complete applications in the table bring their own
  server, storage and model transport, which this client must not adopt; they
  stay copy sources for single components. This assessment is from the
  documentation and the repository, not from a run. The spike confirms the base
  or replaces it and records the reason here.
- Spike data: the spike reads the export library, not the backend. The records
  are real, the format is the backend body format, and the spike adds no request
  load and needs no browser.
- Synchronization: port the change detection of `chatgpt-web-export` instead of
  a new design. Add only what the direct transport makes possible.
- Build an independently owned backend transport (both read and write), not an
  adapter that forwards to the native website or an alternative use of the
  public model API. If a direct authorized protocol operation is not yet
  understood, investigate and verify it; keep the requirement open rather
  than silently substituting a composer.
- A durable transactionally updated local graph replica is required. Shared
  history-detail limits make cache-first reads and incremental reconciliation
  functional requirements, not optional performance work. The actual delta and
  resume semantics remain evidence-dependent.
- Use real incremental upstream events and local durable operation identities.
  Never infer acceptance from UI text, elapsed time, an HTTP 200 alone or an
  enqueued command; reconcile against the real account. Do not assume server
  idempotency without evidence.
- Keep the private owner-only socket/SSH entry point and explicit operation
  routes; no generic credentialed upstream proxy. Session establishment may
  use an authorized interactive flow, but reading, writing, streaming, sync and
  recovery must work independently of the official frontend.
