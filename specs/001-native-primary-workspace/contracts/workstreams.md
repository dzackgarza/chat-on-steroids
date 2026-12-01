# Primary integration on the authenticated local bridge

All operations retain `localSenderAuthorised`. No route grants or changes approved roots.

## GET /workstreams

Existing rows and connector schema remain. Add top-level `machineId: string|null` and the
existing effective `capabilities` set. Each row also
has `canonicalWorkspace: string|null`, `workspaceError: string|null`, `targetId: string|null`, and
`orientationComplete: boolean`. Existing `conversationId`, `sessionId`, `currentClaimant`,
`claimReleased`, `phase` and durable `provisioning` are authoritative native facts.

## POST /workstreams/start

Existing clients retain their existing behavior. A native workspace request adds
`workspace: string`, `requestId: string`, `autoAdvance: false`, an explicit existing owner
`role: "orchestrator"`, and optionally an exact saved
`conversationId: string` to the existing `id` and `context`. Resolve the existing directory through
current approved roots before queue/reservation. Reserve before delivery; never preclaim for the
model. Reject duplicate logical IDs, held paths, foreign conversations, missing directories or
unapproved roots without a send. Return 202 `{id, commandId, requestId}`. Observe a lost response
through GET; the saved command uses the existing `/send/outcome?id=...` outcome contract.

## POST /workstreams/open

Input `{id, workspace, conversationId}` must match the existing native row and current canonical
approved directory. Open only `https://chatgpt.com/c/<conversationId>` with the existing driver.
Return 200 `{opened: true, id, conversationId, targetId: string|null}` using the existing driver's
actual target; mismatch/refusal has an explicit error and no
side effect. This route sends no text and changes no claim or continuation flag.

`/workstreams/resume` retains its existing unpause semantics.

## POST /workstreams/replace

The existing explicit owner lifecycle additionally accepts `{id, workspace, requestId,
expectedConversationId, expectedLastActivity}` from a native primary. Validate current approved
workspace and the exact native observation, reject automatic-continuation rows or running tools,
then retain the new request and old conversation before archiving. The existing replacement
send supplies `provisioning.commandId`; its value is null while archiving. Return 202
`{replacing:true,id,requestId}`. Repeating an already retained request observes the same lifecycle
without restarting it. Existing callers without a request reference retain their prior contract.
