# Command input and output

Read one request from stdin and write one JSON value to stdout. Fail explicitly on invalid input. Keep credentials and answers out of diagnostics.

`cos-check` accepts the whole answer verbatim. Return `evidence` as null or an object with `rule`, `reason`, `span`, `start` and `end`. Rule names are present, promise, offer, partial, omission and permission.

`cos-continue` reads the [US2 request](../spec.md#us2-finish-the-same-review-p1) as JSON. Return `original`, `evidence`, `reason` and nullable `followup`. Preserve complete service receipts. Distinguish errors from a valid answer without evidence. If a response is lost, use the identical request, including its original decision ID. Recover the corresponding operation from the service. No command spawns or releases the worker.
