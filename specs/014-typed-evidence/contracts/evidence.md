# What each caller receives

Keep the [private and Core operations](../../012-direct-conversations/contracts/runtime.md). A lost submission reply is recoverable by the original UUID. Core status uses the returned run ID. The private caller reads the operation outcome. Both expose the same stage, dispatch evidence, source and outcome for a given attempt. A reason string may explain the result to the operator. Changing that string cannot change recovery or authorization.

For a restricted request, identify the affected resource, reason, deadline if established and whether the deadline was supplied or calculated. Distinguish a confirmed local failure before dispatch from an uncorrelated preparation result. Preserve an unknown cause when only the absence of dispatch is known. Apply [FR-01, FR-03 and FR-06](../spec.md#functional-requirements) at the existing admission and recovery decisions.

A confirmed failure count is derived from the distinct matching same-chat recovery attempts in the original context under FR-03. The caller can distinguish the current counter and decision from a non-counting uncertainty, dependency or stale-holder observation. Where observations disagree, the authorized outcome includes both source identities and times, their scoped facts, and the resolution or unresolved decision. Keep material disagreement durable even after restart. A provider report without a send block is not a release of a still-effective local deadline.

| Destination | Permitted result |
|---|---|
| Authorized caller | The actual result within the existing permission and output bounds |
| Pending recording and committed history | The same action and outcome, with only the content allowed by FR-02 and the owner's recording settings |
| Shared diagnostics | Action, safe reason, outcome, scope and timing only |

Apply the destination rule to each action in a batch, including errors and attachments. Keep display IDs distinct from grants. A clipboard read can return text to its caller and still have no recorded text. A temporary conversation contributes no title or content. Disabled recording publishes nothing.
