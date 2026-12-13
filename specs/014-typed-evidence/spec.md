# Evidence for recovery, recording and profile limits

[Issue 6](https://github.com/dzackgarza/chat-on-steroids/issues/6) governs the six operational decisions below. The Rust service owns the facts it observes. The operator and authorized caller select work. This feature changes no screens or settings.

## User Scenarios & Testing

### User Story 1 — Continue unrelated work (P1)

An operator starts workers A and B with separate claims. Each caller invokes Core agents with action spawn, one worker and its own operation UUID. The caller uses status with the returned run_id. After a lost submission response the same operation UUID retrieves the original invocation. A private caller uses the outcome lookup with its own operation ID.

If A fails during isolated preparation, A sees that its message did not leave the service. B can still work. A confirmed shared send limit explains why both affected sends must wait. The result gives the affected scope, reason, deadline when known and the source of the deadline. Local Core commands remain available. The operator can restart the service and inspect the same evidence before sending again.

### User Story 2 — Recover the original invocation (P1)

A worker loses a connection after dispatch. The caller sees that delivery is uncertain. It reconnects to the same invocation and checks for the original message. It can tell a lost transport from a confirmed failure even after restarting. A second confirmed same-chat delivery failure exhausts that recovery path under the existing recovery contract. A timeout alone never establishes that second failure. The caller retains control of pause, stop and release.

### User Story 3 — Read a private value (P1)

An authorized Windows caller uses computer with read_clipboard. It writes a new value with write_clipboard and reads it back. The caller receives the actual permitted result within the existing output bounds. With recording enabled, history identifies the action and outcome without exposing either value. A shared diagnostic contains only permitted operational facts. A change to the display label affects none of these results.

### Edge Cases

A new profile can have no hold. Failure to read an existing profile is a distinct error. An unknown provider observation stops the affected operation with an explicit diagnostic. A changed page title proves neither a failed delivery nor a shared limit. A browser resource may become managed after selection for closure.

## Requirements

### Functional Requirements

- FR-01. Keep failure kind, source, affected scope and dispatch evidence separate from display text. A local failure affects only its attempt. A confirmed account send restriction covers every affected worker on that account. Retain narrower model, history and operation restrictions at their actual scope. Preserve supplied deadlines and later known resets. Label any deadline calculated under the existing budget. Expiry itself initiates no request. The [direct request contract](https://github.com/dzackgarza/chat-on-steroids/blob/98ba46750/specs/012-direct-conversations/spec.md#L29-L42) governs admission.
- FR-02. Keep clipboard input and output separate from the summary before recording. Apply this rule to mixed action batches, errors, text, structured results, assets, pending deliveries and committed history. Preserve legitimate private results and configured retention. Disabled recording publishes nothing. Exclude Temporary Chat content and titles throughout. For shared diagnostics allow only the action, safe reason, outcome, scope and timing. Exclude raw arguments and results, credentials, clipboard contents, prompts, paths, hosts, account and tunnel identity. Keep display identifiers separate from grants.
- FR-03. Persist the prior confirmed delivery failure with the current execution, conversation and recovery attempt. Count a given attempt once. Preserve uncertainty separately. Two confirmed failures in the same recovery context must remain distinguishable after restart. Do not transfer the fact to another invocation or count a stale holder's report. Reconcile uncertain delivery by original identity before further dispatch. Respect stop, pause and release. Keep the [same-chat recovery decision](https://github.com/dzackgarza/chat-on-steroids/blob/98ba46750/src/main/workstreams.ts#L2258-L2289) independent of its English error message.
- FR-04. Retire execution-tab selection and cleanup with [direct execution](https://github.com/dzackgarza/chat-on-steroids/blob/98ba46750/specs/012-direct-conversations/spec.md#L30). For any surviving independent browser management, identify the actual consumer, carry a stable closure reason and recheck current ownership immediately before closing. Leave a newly protected resource open regardless of log wording.
- FR-05. Retire the bridge, scheduler and extension verification-title tests for execution. Keep [isolated preparation](https://github.com/dzackgarza/chat-on-steroids/blob/98ba46750/specs/003-browser-chat/spec.md#L83-L91). It uses a placeholder, sends no message and ends before direct dispatch. A proven pre-dispatch failure gives notSent and the preparation stage. Retain an unknown cause when no authority supplies one. Use the same observed verification fact in each surviving consumer. An uncorrelated launch or interrupted dispatch remains unresolved. Never classify delivery by a title variant.
- FR-06. Select the profile's transactional control store before the first send decision. Keep each account's hold, strike count and last strike time in that profile. Preserve finite numeric values and reject malformed or unreadable state before sending. Keep the existing [hold policy](https://github.com/dzackgarza/chat-on-steroids/blob/98ba46750/src/main/chatgpt-limits.ts#L43-L113) for established usage signals. Preserve the distinction between a rate-only signal and a usage strike. The Rust service uses typed evidence for that distinction. No presentation string selects a strike.

For FR-06, ignore signals more than two minutes old. Reset the strike count after more than six hours without a strike. Within five minutes of the last counted signal, do not count another. A rate-only signal holds sends for fifteen minutes without increasing the strike count. A usage strike starts at fifteen minutes and doubles the hold per strike up to four hours. Keep the later deadline. When the authorized check returns a send reset, retain its thirty-second margin. Use at most one check at a time and space these checks by at least two minutes. Apply these rules only to the account send restriction. A list refusal and a failed clipboard action never trigger them.

### Key Entities

A delivery observation identifies one attempt, its operation, execution and holder, dispatch evidence, source and known outcome. A restriction identifies the profile, account, affected resource, reason and deadline evidence. The private result and the recording summary describe the same call and have separate disclosure rules. History cannot authorize execution.

## Success Criteria

### Measurable Outcomes

- SC-01 covers FR-01 and FR-06. Seed distinct future holds and strike values in two profiles. Restart each real host. Compare its first decision before any new limit signal. Check a new profile, corrupt state and inaccessible storage. Verify independent accounts and workers, one local preparation failure, one recorded shared limit and unaffected local commands. Use actual limit observations without inducing a limit.
- SC-02 covers FR-03. Compare the original and recovered attempt IDs and effects after a confirmed failure, restart, duplicate report, uncertain transport and second confirmed failure. Verify stale rejection, no duplicate send and the same decision with changed or localized messages.
- SC-03 covers FR-02. Compare caller bytes, pending records, committed history and shareable diagnostics for clipboard reads and writes, structured and text secrets, large output, multibyte text, ordinary source, formulas, revision IDs and unknown reasons. Repeat with a changed label and recording disabled. Verify the actual Windows caller and configured privacy boundaries.
- SC-04 covers FR-04 and FR-05. Inspect installed callers for removal of each retired consumer. Exercise any surviving closure path with ownership changing after selection. Compare preparation lifetime, dispatch record, provider requests and caller outcome for a known preparation failure, successful direct send and interrupted delivery. Only live evidence establishes remote behavior.

## Assumptions

The default is to use existing receipts and controls. A second hold file would make the first decision depend on startup order. A global delay would interrupt unrelated work. Parsing a localized log would make wording operational. [PostgreSQL SQLSTATE](https://www.postgresql.org/docs/16/errcodes-appendix.html) illustrates stable classification. [Kubernetes metadata auditing](https://kubernetes.io/docs/tasks/debug/debug-cluster/audit/#audit-policy) illustrates omission of both bodies at collection. [GitHub's rate limit interface](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api) distinguishes resources and supplied deadlines. [RFC 6585 section 4](https://www.rfc-editor.org/rfc/rfc6585#section-4) leaves counting scope to the provider. Only catalogued ChatGPT evidence establishes its scope.
