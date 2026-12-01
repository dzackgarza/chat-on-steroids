# Native workspace association

The existing `Workstream` row retains `workspace` (approved virtual directory), `conversationId`,
`sessionId`, `claimReleased`, `currentClaimant`, `phase`, and normal claim metadata.

Add nullable `provisioning: {requestId, commandId, replacesConversationId}`. It is persisted during reservation before
delivery, survives claim and restart, and references the existing command receipt owner. Existing
rows load with `null`. A new bound reservation rejects an existing logical ID, another owner of
the workspace, and an existing owner of the requested conversation.

During explicit replacement, `replacesConversationId` retains the old conversation and
`commandId` remains null until the existing owner queues the replacement send. The archive
command is not the replacement command. Both references survive ordinary claim rotation.

Status adds `canonicalWorkspace`, `workspaceError`, `targetId`, and `orientationComplete` as observations,
without writing another state store. Canonical resolution uses the current approved roots;
orientation reads the existing full rules coverage for the row's current native conversation.
Top-level `machineId` is the existing Linux machine ID or null when unavailable. `capabilities`
is the actual existing effective capability set; `targetId` comes from the existing command's
browser-target association and is null when that owner has not observed one.

Presentation requires the exact logical ID, native conversation and canonical workspace. It
returns the same references after asking the existing opener to show the conversation. It neither
changes a claim nor calls resume or send.
