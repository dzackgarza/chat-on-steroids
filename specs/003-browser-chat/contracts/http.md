# Owner-only HTTP interface

GET / and fixed static assets. API routes require same-origin UI nonce (no CORS). GET /api/list?offset=0&archived=false, /api/projects?cursor=0, /api/project?id=...&cursor=0, /api/chat?id=..., /api/status?id=..., /api/outcome?id=.... POST /api/send with {conversationId: string|null, text: string}. All errors are JSON with an actionable message; history 429 includes retryAt. Success is the actual upstream projection or app receipt. No arbitrary route forwarding. No browser storage of content or credentials.
