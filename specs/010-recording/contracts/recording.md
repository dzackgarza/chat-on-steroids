# Caller contract

Keep the [Core operations](../../009-rust-service/contracts/service.md). On workstream start or continue, encode the optional private registration key as 32 random bytes in URL-safe base64 without padding. Reconcile with the same action, name, original workspace and key. A key conflict, invalid credential or released assignment returns a tool error without admission. Never include the key in history, state or logs.

On workstream receipts with a claim and operation ID, optional cursor and max_bytes select a page of the captured result. Use zero for the first position. Return output, byte length, truncation evidence and next_cursor with the original receipt. Unknown remote receipt stays explicit. A full page that ends on the last byte has null next_cursor. No cursor writes or implicit acknowledgement.

Expose recording health on the authenticated state and event interfaces. Use the [US2 and US3 outcomes](../spec.md). Retain the existing session tool and console operation shapes linked there. Give a recording outage its own error. The execution response continues to describe the actual command.

An omitted cursor starts at byte zero. An omitted max_bytes uses the existing 1 MiB capture limit. Each option works independently. Without either, return the full retained result. Keep the claim and result retirement rules in [US1](../spec.md#recovery-lifetime).
