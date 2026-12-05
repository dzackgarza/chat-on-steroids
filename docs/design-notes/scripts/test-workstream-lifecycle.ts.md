# Design notes: `scripts/test-workstream-lifecycle.ts`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `(file)`

Deterministic state-owner regression; the independent live ChatGPT acceptance
in live-chatgpt-workstream.mjs covers the browser/extension/backend boundary.

Run: bunx tsx scripts/test-workstream-lifecycle.ts

## `terminal`

A terminal, exhausted ChatGPT conversation must not keep its workstream

lease merely because its controller entered same-chat recovery first.

## `(file)`

The retired chat's delayed network error cannot fence the new opaque

claim while the replacement's browser conversation is still unbound.

## `sse`

The backend may reject before ChatGPT renders a turn_start or turn_end.

That error must enter replacement from the independent typed transport

signal; a human-visible English error alone is not accepted.

## `archivedFixture`

Archived is not terminal: reserve the exact previously claimed chat,

wait for a browser-verified unarchive, then send recovery to that SAME

conversation. No new frontend or lease-based replacement may be queued.

## `stale`

A newer claim fences an older archive-restoration response even if the

earlier claimant's original browser page still exists.

## `terminalUnbound`

The authenticated backend can instead prove the original chat is

terminal, before the page loads. The exact error code bypasses the

revive attempt and lease wait, and enters the existing fresh-chat

bootstrap without ever misclassifying mere archived/404 state.

## `unavailable`

One failed page delivery is not proof of an unusable original chat.

Two distinct failed command receipts do establish the same-chat

browser route cannot currently accept work. This must not loop forever

by decrementing the only recovery-attempt counter each time.

## `(file)`

The logical revive nonce may stay the same across a delivery retry;

the two independent browser commands have distinct command IDs.

## `uncertain`

A lost command/receipt is not a second failed browser observation.

## `blockedBootstrap`

An opening command that never reached any browser page cannot establish

a successor. Earlier builds stranded this as blocked+commandId, so the

original claimant could never be probed again. Clear the failed

rendezvous only when the bridge has proved no page redeemed the command.

## `realNow`

The claim-line provenance belongs to ONE opaque lock, not merely the

historic tail of claimedBy. Typed terminality must be actionable before

lease expiry for that current claimant, but a newly rotated lock must

never be retired by the previous chat's delayed HTTP 413.

## `noOp`

No-op completed turns must not create an unbounded chain of sends.

## `(file)`

A ChatGPT route probe must not erase a current, tool-capable workstream.

## `admitted`

A no-work turn must NOT revoke ordinary tool admission. That earlier

implementation blocked Sage itself after one text-only response.

## `reclaimed`

A later legitimate reclaim also remains available after lease expiry.

## `(file)`

stale claim

## `bootstrap`

A server conversation allocated by an uncommitted bootstrap is a

verifiable orphan. A wrong/stale command cannot nominate one.

## `(file)`

A failed ACK does not prove that a new browser chat never started real

work. Do not archive it until a different successor is bound.

## `first`

A timed-out archive must release the former owner *and* preserve the

unconfirmed backend cleanup until a distinct successor is bound.

## `overlapping`

A successor can finish its first *successful* turn before the browser

acknowledges its opening send. The exact opening command must survive

that turn and become ACK-able; only then may the queued advance run.

## `durable`

The browser ACK belongs to the exact orphan and is idempotent. Persist

and reload the workstream document to validate the restart boundary.

## `(file)`

Force an actual serialization/parse round trip: a same-root restore

would simply reuse the current in-memory map.

## `late`

A late successful ACK can identify the very chat previously thought

orphaned. Never retire or archive it in that case.

## `parked`

The inactive case still permits an explicit stale-route invalidation.

## `stoppedAt`

User opens a new ChatGPT chat after the previous one finished. The earlier

controller's scheduling pause cannot require a separate owner-side resume.

But a recently active claim remains protected for the short handoff grace.

## `ongoingAt`

Each real tool call renews handoff protection. In particular, a current

agent that is still executing cannot be preempted by an impatient successor.
