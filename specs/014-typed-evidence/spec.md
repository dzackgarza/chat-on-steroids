# Evidence for recovery, recording and profile limits

[Issue 6](https://github.com/dzackgarza/chat-on-steroids/issues/6) governs the six operational decisions below. The Rust service owns the facts it observes. The operator and authorized caller select work. This feature changes no screens or settings. Each result below appears in the existing `agents` status, the private outcome lookup, the recorded history or `GET /diagnostics`.

## User Scenarios & Testing

### User Story 1 — Continue unrelated work (P1)

An operator starts workers A and B with separate claims. Each caller invokes Core agents with action spawn, one worker and its own operation UUID. The caller uses status with the returned run_id. After a lost submission response the same operation UUID retrieves the original invocation. A private caller uses the outcome lookup with its own operation ID.

If A fails during isolated preparation, A sees that its message did not leave the service. B can still work. A confirmed shared send limit explains why both affected sends must wait. The result gives the affected scope, reason, deadline when known and the source of the deadline. Local Core commands remain available. The operator can restart the service and inspect the same evidence before sending again. When the deadline passes, the service sends nothing by itself. The next request of a caller is admitted.

A second profile has its own holds. If the saved limit state of a profile is damaged, that profile sends nothing. The error names the damaged state and the action that repairs it. Local commands continue.

### User Story 2 — Recover the original invocation (P1)

A worker loses a connection after dispatch. The caller sees that delivery is uncertain. It reconnects to the same invocation and checks for the original message. It can tell a lost transport from a confirmed failure even after restarting. A second confirmed same-chat delivery failure exhausts that recovery path under the existing recovery contract. A timeout alone never establishes that second failure. The caller retains control of pause, stop and release.

The caller reads both failures with their operation IDs in the status, and then selects the next step. If the first caller ends, the next claim of the same execution reads the same two failures. Tabs that the operator uses in ChatGPT stay open, and their titles change no result.

### User Story 3 — Read a private value (P1)

An authorized caller claims work with a registration key and gets a workstream grant. It then runs an ordinary command. The caller receives each actual permitted result within the existing output bounds. With recording enabled, history has the command, its output and the outcome of the claim, and has no key and no grant.

An authorized Windows caller uses computer with read_clipboard. It writes a new value with write_clipboard and reads it back. The caller receives the exact value. History identifies the action and outcome without exposing either value. The Rust service gets its `computer` action from [Feature 009, T005](../009-rust-service/tasks.md), so this clipboard case is the separate unit T005.

A shared diagnostic contains only permitted operational facts. A change to the display label affects none of these results.

### Edge Cases

A new profile can have no hold. Failure to read an existing profile is a distinct error. An unknown provider observation stops the affected operation with an explicit diagnostic. A changed page title proves neither a failed delivery nor a shared limit. A browser resource may become managed after selection for closure. An action can have no rule for its record. A grant can occur inside ordinary command output.

## Requirements

### Functional Requirements

- FR-01. Keep failure kind, source, affected scope and dispatch evidence separate from display text. A local failure affects only its attempt. A confirmed account send restriction covers every affected worker on that account. Retain narrower model, history and operation restrictions at their actual scope. Preserve supplied deadlines and later known resets. Label any deadline calculated under the existing budget. Expiry itself initiates no request. One request budget per account decides each admission and keeps the holds through a restart ([Feature 012, FR-11](https://github.com/dzackgarza/chat-on-steroids/blob/551d796d60eaa210c5cd7cf97ba2c21d77a37877/specs/012-direct-conversations/spec.md#L52)).
- FR-02. Deliver the permitted result to the authorized caller. Make the record from the permitted fields of the typed action before publication. Do not make it from finished text. An action with no rule is recorded with its name, outcome and time, and without content.
  - Exclude clipboard input and output, designated credentials including the fields `secret` and `claim_token`, registration keys and workstream grants, environment values and raw upload fields. Keep the names of environment variables and the size of an upload. These are the fields of the [present recorder](https://github.com/dzackgarza/chat-on-steroids/blob/551d796d60eaa210c5cd7cf97ba2c21d77a37877/src/main/session/recorder.ts#L1096-L1140).
  - Remove the exact grant values that the service holds from each recorded text and structured value. Exclude a registration key as a field. The service stores only its digest and does not store the key for this purpose. Make no general search for secrets. Source text, formulas and revision IDs stay complete.
  - For an action with an excluded value, record the reason code of an error and omit its text. An ordinary action keeps its error text.
  - Apply the rules to mixed action batches, errors, text, structured results, assets, pending deliveries and committed history. Preserve ordinary content and configured retention. Disabled recording publishes nothing. Exclude Temporary Chat content and titles throughout.
  - The shared diagnostic is `GET /diagnostics`. It allows only the action, safe reason, outcome, scope and timing, and the names of the permissions that are on. Exclude raw arguments and results, credentials, clipboard contents, prompts, paths, hosts, account and tunnel identity. Keep display identifiers separate from grants.
- FR-03. Persist each confirmed delivery failure with the current execution, conversation and recovery attempt. Count a given attempt once. Preserve uncertainty separately. Two confirmed failures in the same recovery context must remain distinguishable after restart. Do not transfer the fact to another invocation or count a stale holder's report. The count stays with an authorized successor claim of the same execution ([Feature 012, FR-05](https://github.com/dzackgarza/chat-on-steroids/blob/551d796d60eaa210c5cd7cf97ba2c21d77a37877/specs/012-direct-conversations/spec.md#L22)). Reconcile uncertain delivery by original identity before further dispatch. Respect stop, pause and release.
  - A confirmed delivery failure is a refusal by ChatGPT of the send request for that chat.
  - These results do not count: a failure before dispatch, a rate-only signal, a model or work usage limit whose form has a dated observation in the evidence table, a hold, a refused session, a conversation that is too large, a server error (status 500 or more), an error in an accepted stream, a timeout and a lost connection. A conversation that is too large is known context exhaustion and is reported as such.
  - A refusal that comes while a send block of the account is known does not count, also when that block adds no strike. Each other refusal counts only after a limit check that starts after it answers with no send block. Without such an answer the failure stays unconfirmed and does not count.
  - Default: a recovery context starts at the first confirmed failure in a chat and ends when ChatGPT accepts a message in that chat.
  - After the second confirmed failure the status gives same-chat recovery as exhausted, with both operation IDs. The service starts no send and no replacement. The caller decides. [Feature 012, T011](../012-direct-conversations/tasks.md) reads this fact for deep recovery.
  - The present app selects the second failure from the error text of the workstream row and sets it to exhausted ([source](https://github.com/dzackgarza/chat-on-steroids/blob/551d796d60eaa210c5cd7cf97ba2c21d77a37877/src/main/workstreams.ts#L2513-L2548)). Keep the count of two. Select it from the stored failures.
- FR-04. The direct path uses no execution tab. [Feature 012, FR-12](https://github.com/dzackgarza/chat-on-steroids/blob/551d796d60eaa210c5cd7cf97ba2c21d77a37877/specs/012-direct-conversations/spec.md#L53) removes the browser execution and its callers. Verify that no installed part selects or closes an execution tab. For any surviving independent browser management, identify the actual consumer, carry a stable closure reason and recheck current ownership immediately before closing. Leave a newly protected resource open regardless of log wording.
- FR-05. Verify that no installed part of the bridge, scheduler or extension uses a page title to decide the state of an execution. [Isolated preparation](https://github.com/dzackgarza/chat-on-steroids/blob/551d796d60eaa210c5cd7cf97ba2c21d77a37877/specs/003-browser-chat/spec.md#L83-L91) starts one headless browser with a placeholder text, stops the request of the page, sends no message and ends before the direct request leaves. A proven failure before dispatch gives notSent, a stage and a cause. Never classify delivery by a title variant. An uncorrelated launch or interrupted dispatch remains unresolved.

  | Stage | Cause |
  |---|---|
  | `session` | `sign_in_required` or `session_changed` |
  | `preparation` | `browser_unavailable`: the browser did not start or opened no page. `composer_not_ready`: the page showed no signed-in message box. `not_signed_in`: the prepared request had no authorization. `no_send_request`: the page prepared no request. `unknown`: no such fact was observed. |
  | `admission` | The hold of FR-01, or the damaged state of FR-06 |

  The causes of preparation are the failures that the [present preparation](https://github.com/dzackgarza/chat-on-steroids/blob/551d796d60eaa210c5cd7cf97ba2c21d77a37877/src/main/browser-chat/challenge.ts) detects. `composer_not_ready` does not prove a missing sign-in or a verification page.
- FR-06. Select the profile's transactional control store before the first send decision. Keep each account's hold, strike count and last counted time in that profile. A profile with no saved limit state has no hold and no strikes. Each number that the decision reads must be a finite value that is not negative. Reject malformed or unreadable state before sending. The Rust service uses the typed evidence of the table below to separate a rate-only signal from a usage strike. No presentation string selects a strike.
  - Malformed limit state stops every send of that profile and no local command. If the control database cannot be opened, the service does not start.
  - The error names the control database of the profile and the damaged record or the read failure. It gives the action: stop the service, restore the database from a copy or correct the record, and start the service. If the file cannot be read, make it readable and start the service. The service does not repair or delete the state.

#### Evidence of a send limit

The [provider catalogue](https://github.com/dzackgarza/chat-on-steroids/blob/551d796d60eaa210c5cd7cf97ba2c21d77a37877/docs/chatgpt-backend-api.md#L158-L212) gives the observed forms. The [present policy](https://github.com/dzackgarza/chat-on-steroids/blob/551d796d60eaa210c5cd7cf97ba2c21d77a37877/src/main/chatgpt-limits.ts) gives the two kinds: the text "too many requests" alone is rate-only, and its other limit texts are usage strikes. The first row that applies decides.

| Observation | Class | Effect | Evidence |
|---|---|---|---|
| `blocked_features` entry `send` with `resets_after` in the answer of the limit check | Usage strike | Account send hold with the supplied reset | Observed 2026-09-26 ([scheduled-work states](https://github.com/dzackgarza/chat-on-steroids/blob/551d796d60eaa210c5cd7cf97ba2c21d77a37877/docs/scheduled-work-states.md#L96)) |
| Status 413 or a stream error, with `conversation_too_large` or `conversation_length_exceeds_limit` | Neither | This conversation is too large | Observed: a send refused with 413 and `conversation_too_large`, and the same code in an accepted stream ([scheduled-work states](https://github.com/dzackgarza/chat-on-steroids/blob/551d796d60eaa210c5cd7cf97ba2c21d77a37877/docs/scheduled-work-states.md#L47-L51)); a conversation read refused with 413 and `conversation_length_exceeds_limit` |
| Send refused with 429 and none of the above, with or without a body, a code or `Retry-After` | Rate-only | Account send hold. A later `Retry-After` deadline stays. | Observed 2026-10-03: the text "Too many requests" came nine times while ChatGPT gave no send block and the chats continued ([df614e52](https://github.com/dzackgarza/chat-on-steroids/commit/df614e52), and the [provider catalogue](../../docs/chatgpt-backend-api.md#2-usage-limit-on-sending)). The status and the body of the live refusal were not captured. The account scope is the present policy. |
| `limits_progress` in the answer of the limit check | Neither | None | Observed. Its relation to a refused send is not established. |
| 429 on a conversation read | Neither | History hold for the account | Observed. Sends and other reads continued. |
| 429 on a list, a pin, a resume, a stop, the limit check or another request | Neither | That operation only | Observed for the list, the pin and the stream status. For the others the scope is not established. |
| `wham/usage` | Neither | None. It gives the limits of Codex. | Observed |
| Page texts with "unusual activity", "hit your rate limit" or "temporarily limited access", and the string `chatgpt_rate_limited` | Neither | The text stays in the detail for a person | No typed form is established |
| Any other refusal or stream error of a send, also one that names a limit | Neither | This operation stops with an explicit diagnostic that has the status and the code. The limit check that follows finds a send block, if there is one. | No form is established |

#### Calculation of the hold

For FR-06, ignore signals more than two minutes old. Reset the strike count after more than six hours since the last counted signal. Within five minutes of the last counted signal, do not count another. Both rate-only and usage signals update the time when counted. A rate-only signal holds sends for fifteen minutes without increasing the strike count. A usage strike starts at fifteen minutes and doubles the hold per strike up to four hours. Keep the later deadline. These are the values of the [present policy](https://github.com/dzackgarza/chat-on-steroids/blob/551d796d60eaa210c5cd7cf97ba2c21d77a37877/src/main/chatgpt-limits.ts).

A send block in the answer of the limit check adds one strike, also when the rate-only signal before the check was counted in the last five minutes. A second block inside five minutes of a counted block adds none.

Add thirty seconds to each send reset that the limit check supplies. The result shows the supplied reset and the effective deadline. A `Retry-After` value gets no margin.

The limit check is one `POST /backend-api/conversation/init` with the body `{"gizmo_id":null,"requested_default_model":null,"conversation_id":null,"timezone_offset_min":0}`. It reads the `send` entry of `blocked_features`. The service makes it after a fresh rate-only signal, also when that signal is not counted, and after each other refusal or stream error of a send that is not `conversation_too_large` or `conversation_length_exceeds_limit`. Use at most one check at a time and space these checks by at least two minutes. The check has its own class in the account request budget and appears in the request report. It keeps the existing thirty-second distance from the start of the last send. It does not delay a send that is permitted. An answer with no send block, a failed check and a check that a restart interrupts leave the calculated hold unchanged. The service does not repeat them.

Apply these rules only to the account send restriction. A list refusal and a failed clipboard action never trigger them.

### Key Entities

A delivery observation identifies one attempt, its operation, execution and holder, dispatch evidence, source and known outcome. A confirmed delivery failure is one stored refusal of one attempt in one recovery context. A restriction identifies the profile, account, affected resource, reason and deadline evidence. The private result and the recording summary describe the same call and have separate disclosure rules. History cannot authorize execution.

## Success Criteria

### Measurable Outcomes

- SC-01 covers FR-01 and FR-06. Seed distinct future holds and strike values in two profiles. Restart the service of each. Compare its first decision before any new limit signal. Check a new profile, corrupt state and inaccessible storage. For damaged state require zero sends, working local commands, and an error that names the state and the repair. Verify independent accounts and workers, one local preparation failure, one recorded shared limit and unaffected local commands. Exercise each class of the evidence table, including the bare 429 on a send. Use catalogued observations without inducing a limit. Compare admission and deadlines for affected and unaffected callers after a rate-only signal, a repeat inside its five-minute interval, a stale signal, successive usage strikes through the cap, a six-hour reset and a later provider reset. Require refusal at a supplied reset and admission thirty seconds after it. Compare the count and spacing of the limit checks, and the hold after a check with no block and after a failed check. Verify that expiry allows the next eligible request and sends nothing by itself.
- SC-02 covers FR-03. Verify that the first confirmed failure preserves eligible recovery in the original chat. Restart and check that a duplicate or uncertain report cannot exhaust that path. Put a preparation failure, an account limit and a refusal with no answer of a limit check between the two failures and require the same count. The second distinct confirmed failure for that recovery must exhaust it. Check the original invocation, attempt IDs, effects, stale claim rejection, the same count for a successor claim, no count for another execution, a new context after an accepted message, absence of duplicate sends and identical decisions with changed or localized messages. A shared account failure alone cannot authorize replacement.
- SC-03 covers FR-02. Compare the authorized caller's result with the permitted bytes. Check pending records and committed history independently for the action and outcome, absence of excluded credential values in text and structured content, and preservation of ordinary output. Include a command that prints its own grant, and an action with no rule. Check `GET /diagnostics` against the FR-02 field list. Include environment values, large output, multibyte text, ordinary source, formulas, revision IDs and unknown reasons. Repeat with a changed label and recording disabled. Verify the configured privacy boundaries. For the clipboard case, make the same comparison with clipboard reads and writes through the actual Windows caller.
- SC-04 covers FR-04 and FR-05. Inspect the installed Linux service, bridge, scheduler and extension for the title tests and the closer of execution tabs, and require that none remains. Exercise any surviving closure path with ownership changing after selection. Compare preparation lifetime, dispatch record, provider requests and caller outcome for a known preparation failure, successful direct send and interrupted delivery. Exercise authorization and verification failures through the direct caller. For failures proven before dispatch require zero sends, notSent, the stage and cause of FR-05, and no inferred account hold. Only live evidence establishes remote behavior.

## Assumptions

The default is to use existing receipts and controls. The feature adds no setting, command, screen or manual release of a hold. [#7](https://github.com/dzackgarza/chat-on-steroids/issues/7) owns the packaged clients, native Core on each host and Desktop on Windows. [#10](https://github.com/dzackgarza/chat-on-steroids/issues/10) owns the connector refresh. [Feature 009, T003](../009-rust-service/tasks.md) owns the parts of the TypeScript chat interface and the owner control routes that stay in use.

A second hold file would make the first decision depend on startup order. A global delay would interrupt unrelated work. Parsing a localized log would make wording operational. [PostgreSQL SQLSTATE](https://www.postgresql.org/docs/16/errcodes-appendix.html) illustrates stable classification. [Kubernetes metadata auditing](https://kubernetes.io/docs/tasks/debug/debug-cluster/audit/#audit-policy) illustrates omission of both bodies at collection. [GitHub's rate limit interface](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api) distinguishes resources and supplied deadlines. [RFC 6585 section 4](https://www.rfc-editor.org/rfc/rfc6585#section-4) leaves counting scope to the provider. Only catalogued ChatGPT evidence establishes its scope.
