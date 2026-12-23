# What each caller receives

Keep the [private and Core operations](../../012-direct-conversations/contracts/runtime.md). A lost submission reply is recoverable by the original UUID. Core status uses the returned run ID. The private caller reads the operation outcome. Both expose the same stage, dispatch evidence, source and outcome for a given attempt. A reason string may explain the result to the operator. Changing that string cannot change recovery or authorization.

For a restricted request, identify the affected resource, reason, deadline if established and whether the deadline was supplied or calculated. For a supplied send reset give the reset and the effective deadline, which is thirty seconds later. For damaged limit state name the control database, the damaged record and the repair action. Distinguish a confirmed local failure before dispatch from an uncorrelated preparation result, and give its stage and cause. Preserve an unknown cause when only the absence of dispatch is known. Apply [FR-01, FR-03 and FR-06](../spec.md#functional-requirements) at the existing admission and recovery decisions.

The status gives the confirmed delivery failures of the present recovery context, each with its operation ID and time, and whether same-chat recovery is exhausted. Each present claim of the same execution gets the same list. A stale claim and another execution get a refusal.
