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
