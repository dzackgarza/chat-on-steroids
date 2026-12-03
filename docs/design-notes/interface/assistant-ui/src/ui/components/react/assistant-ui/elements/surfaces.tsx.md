# Design notes: `interface/assistant-ui/src/ui/components/react/assistant-ui/elements/surfaces.tsx`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `codeScroll`

Scroll region for content that keeps its own whitespace. `whitespace-pre` in
a bounded box clips a long line with no way to reach it, so the rows scroll
instead.

`codeSurface` wraps all the rows as one block, and the rows are its children.
It cannot go on each row: `min-width: 100%` resolves against the scroll
container's visible width rather than its scroll width, so a per-row width
leaves every row except the longest ending its background at the fold.
