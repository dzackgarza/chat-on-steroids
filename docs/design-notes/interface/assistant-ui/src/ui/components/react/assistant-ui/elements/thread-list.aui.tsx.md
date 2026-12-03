# Design notes: `interface/assistant-ui/src/ui/components/react/assistant-ui/elements/thread-list.aui.tsx`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `getServerStartOfToday`

A server render and hydration see no day start, so a prerender never reads

the clock; a client-only mount groups on its first render.

## `useThreadListGroups`

Filters the thread list by title and buckets the matches by last activity
(Today, Yesterday, Earlier). `groups` is null when no thread carries a date
or while the local day start is unknown during server render and hydration,
in which case `filteredIndices` keeps the runtime order.

## `ThreadListItemRename > commit`

Handlers read the input from their event because React 18 drops a `ref` passed to the function component `Input`.

Deferred so a synchronous throw lands on the rejection path too.
