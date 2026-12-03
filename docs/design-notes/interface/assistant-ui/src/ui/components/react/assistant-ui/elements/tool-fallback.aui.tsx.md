# Design notes: `interface/assistant-ui/src/ui/components/react/assistant-ui/elements/tool-fallback.aui.tsx`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `ToolFallbackTrigger > isInterrupted`

The run stopped before the call returned and no tool error was

reported, so the outcome of the call is unknown: its request may

still have reached the tool.

## `isQuestion`

A request that declares how it wants to be presented is asking a question,
not gating an action, so a refusal is not one of the answers it accepts
unless the request declares itself dismissible.

## `approvalReceipt`

A settled request reads as a past-tense record of what happened to it, so
scrolling back never shows a live control for a decision already made.

## `ToolFallbackApprovalImpl > declaredOptions`

A declared option list is a host constraint: the kit never adds an

approval path beyond it, and preserves a refusal path only where the

request is an action the user may refuse.

## `ToolFallbackApprovalImpl > submit`

A refused response leaves the request open, so the controls come back

rather than staying spent on a decision the runtime never recorded.

## `ToolFallbackApprovalImpl > respondWithOption`

A custom kind has no decision class for the runtime to derive, and

responding without one throws; picking a declared option is an answer,

so it resolves as approved.

## `ToolFallbackApprovalImpl > submitAnswer`

The kit does not validate an answer the request never constrained: a host

that cannot record an empty one rejects it, which reopens the controls.

## `ToolFallbackApprovalImpl > dismiss`

A dismissal is no answer at all, so a typed draft does not travel with it.

## `ToolFallbackApprovalImpl`

A question carries no decision to fabricate, so it renders only what the

request declared, even when that leaves nothing to act on here.
