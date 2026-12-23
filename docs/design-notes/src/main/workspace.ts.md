# Design notes: `src/main/workspace.ts`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `(file)`

The folder a chat is currently working in, so it can stop spelling out full paths.

A coding session spends its whole life inside one project, and every call was repeating
the same prefix: `/project/chat-on-steroids/src/main/patch.ts` where `src/main/patch.ts`
would do. That prefix is pure overhead — it costs tokens on every call, and it is the
part the model is most likely to get subtly wrong.

So a chat's workspace is *learned* from the absolute paths it already uses, and later
relative paths resolve against it. Nothing is declared, there is no workspace id, and no
tool exists to set one: the workspace is a consequence of working, which is why an
ordinary session gets the benefit without being taught anything.

## Why this is keyed the way it is

Every ordinary connector call has already been admitted under one logical workstream.
That workstream is the workspace key. Browser conversation ids and request correlation do
not participate in workspace ownership; they may disappear or change while the workstream
continues. Nothing here widens what may be reached: every path still goes through
`resolvePath` and the checked file operations behind it.

## `WORKSPACE_TTL_MS`

How long a learned workspace survives without being used or renewed.

## `MAX_WORKSPACES`

Enough for every chat and worker plausibly in flight; oldest is evicted first.

## `PROJECT_MARKERS`

Files that mean "this directory is the top of a project".

The workspace learned from `/project/chat-on-steroids/src/main/patch.ts` should be the
repository, not `src/main` — otherwise the next call has to write `../../src/other.ts`
and nothing has been saved. Walking up to the nearest marker is what makes a relative
path mean the same thing it means in a terminal at the project root.

## `Workspace > virtual`

Virtual path of the folder, e.g. `/project/chat-on-steroids`.

## `workspaceKey`

Who this call is, for workspace purposes only.

Returns null rather than a guess. Callers treat null as "this chat has no workspace",
which refuses relative paths; they never fall back to another chat's.

Internal/unscoped broker operations may still have a friendly agent id, but model-facing

ordinary tools never reach this fallback because workstream admission happens first.

## `currentWorkspace`

The workspace for the call currently running, or null if it has none.

## `setWorkspaceFor`

Sets the workspace for an explicit key. Used by resume and by worker inheritance.

## `setCurrentWorkspace`

Sets the workspace for the call currently running, if it has an identity.

## `inheritWorkspace`

Gives a new worker the prime's workspace to start from.

Inheritance is a copy, not a reference: the worker's own use overwrites its own entry and
never the prime's, which is what lets a worker be sent off into a different project
without dragging its parent along.

## `primeWorkspace`

The prime's workspace, owned by its stable logical workstream.

## `releasePrimeWorkspace`

Compatibility hook at swarm release. Workstream identity survives the run, so there is no
workspace ownership transition to perform.

Workstream identity survives the swarm incarnation, so there is nothing to migrate.

## `resetWorkspaces`

Forgets everything. Tests, and a full disconnect.

## `renameWorkspaceRoot`

Moves every learned workspace when the user renames one approved virtual root.

Workspaces cache the model-facing virtual path as well as the real directory. Renaming only
config would leave every live chat pointing at the old namespace until it happened to use an
absolute path again. The real directory is unchanged, so this is a pure namespace rewrite.

## `forgetWorkspaceRoot`

Drops learned workspaces whose approved virtual root has just been removed.

## `workspaceEntries`

Test seam: what is currently held, for assertions.

## `hasMarker`

A folder that cannot be listed has no marker, and the search continues upward.

## `projectFolderOf`

The project a resolved path belongs to, as a folder to remember.

Walks up the path as the chat spelled it, so a workspace reached through a link keeps the name
of the link. Each step is resolved again. It looks for a project marker, and stops
at the root: the search never leaves the folder the user approved, so a stray `.git` in a
parent directory outside the sandbox cannot pull the workspace out of it.

## `learnWorkspace`

Records where a successful call was working, so the next one can be brief.

Deliberately learned from *absolute* paths only. A workspace inferred from a relative
path would be circular — it would let one loose resolution define where the next loose
resolution points — and a workspace can then only ever name somewhere the chat has
already proven it can reach.
