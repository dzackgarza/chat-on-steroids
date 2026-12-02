# Design notes: `src/main/scheduled/routes.ts`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `(file)`

The local routes of scheduled work (specs/001-scheduled-work/contracts/interfaces.md §2).
The bridge checks the local credential before it calls this.

## `approvedWorkspace`

The workspace of a task must be a directory inside a folder that the owner approved.

## `approvedWorkspace > resolved`

The sandbox reports a path outside the approved folders, and the file system reports a

missing path, only by a throw.

## `scheduledRoute`

`path` is the route below the mount point: "", "/runs", "/set", and so on.

## `scheduledRoute > parsed`

Archives the conversation of one run in ChatGPT. The live checks use it for their chats.
