# Live acceptance — 2026-11-28

All checks used the rack checkout, the real signed-in account reader and the real local app bridge. No conversation contents or authentication tokens are included in this record.

| Requirement | Observed result |
|---|---|
| FR-001 sidebar | HTTP 200: 50 recent, 50 archived, 13 projects, 10 conversations in the first project. Isolated Chrome rendered the recent, archived and project lists and switched among them. |
| FR-002 transcript | Live Chrome requested a selected conversation; the server returned HTTP 429, the client showed the actual retry time, and the next attempt after the time returned another HTTP 429. Current-branch rendering and identity-switch acceptance remain open. |
| FR-003 send and fresh chat | POST to the private surface returned HTTP 202 and the actual app command receipt. GET outcome returned HTTP 200, state queued. The bridge reports an in-flight local tool call and refuses to type while it runs. No turn-start or stored reply was observed; no second test send was submitted. |
| FR-004 updates | UI honors history Retry-After; generation/response update acceptance awaits a successful transcript and send. |
| FR-005 access | Missing nonce and external origin returned HTTP 403; unrecognized API route returned HTTP 404. Browser missing-nonce and unrecognized-route checks also passed. Socket and its directory were owner-only. The isolated test relay is loopback-only, header-protected, and temporary. |
| FR-006 deployment | Enabled systemd user service; app and authenticated browser not restarted. TypeScript check, JavaScript syntax check, repository verification and public-history privacy gate passed. |

The application is installed, not fully accepted. Both unresolved live checks are recorded in the convergence tasks; neither an HTTP 202 nor an HTTP 429 counts as successful chatting.
