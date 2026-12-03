# Design notes: `interface/assistant-ui/src/ui/components/react/assistant-ui/elements/follow-up-suggestions.aui.tsx`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `FollowupSuggestionsRow > fromStart`

scrollLeft runs 0..-max in RTL; normalize to hidden width per physical edge.

## `FollowupSuggestionsRow > rtl`

getComputedStyle forces a style recalc per scroll event; direction is stable, read it once.

## `FollowupSuggestionsRow`

overflow-x clips both axes; py-1/-my-1 gives focus rings vertical room without changing outer height.
