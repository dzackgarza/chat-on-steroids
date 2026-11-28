# Research

- Use `scheduled/reader.ts` rather than a new account session. See `docs/chatgpt-backend-api.md` (live list, stream status, batch, stored branch, archive and project paging). Whole-history reads share a scarce account limit; the browser uses cheap status/metadata and only reloads history on changes at a bounded cadence.
- Reuse `POST /send` and `GET /send/outcome`, the same app routes used by just say/new. These preserve current delivery/limit logic. The bridge credential never goes into the client or logs.
- SSH local forwarding to a owner-only Unix socket in a mode-0700 directory avoids public exposure and avoids a daemon restart. Exact Host, origin and a per-process CSRF nonce prevent cross-origin access. Fixed routes, no arbitrary fetch.
