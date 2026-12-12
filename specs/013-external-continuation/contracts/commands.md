# Command input and output

Return the accepted receipt without waiting for the final answer. A decision-free read after acceptance returns both the initial receipt and the existing successor. Show repeated deferral as unresolved, with the new evidence, without another send.

Read one request from stdin and write one JSON value to stdout. Fail explicitly on invalid input. Keep credentials and answers out of diagnostics.

`cos-check` accepts the whole answer verbatim. Return `evidence` as null or an object with `rule`, `reason`, `span`, `start` and `end`. Rule names are present, promise, offer, partial, omission and permission.

`cos-continue` reads the [US2 request](../spec.md#us2-finish-the-same-review-p1) as JSON. Return `original`, `evidence`, `reason` and nullable `followup`. Preserve complete service receipts. Distinguish errors from a valid answer without evidence. If a response is lost, use the identical request, including its original decision ID. Recover the corresponding operation from the service. No command spawns or releases the worker.
