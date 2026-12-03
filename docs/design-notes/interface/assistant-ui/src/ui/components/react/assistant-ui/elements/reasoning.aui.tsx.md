# Design notes: `interface/assistant-ui/src/ui/components/react/assistant-ui/elements/reasoning.aui.tsx`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `ReasoningRoot`

`ReasoningRoot` with the thread viewport scroll locked during disclosure animations.

## `ReasoningGroup`

@deprecated This wrapper targets the legacy `components.ReasoningGroup`
prop on `<MessagePrimitive.Parts>`. Use `<MessagePrimitive.GroupedParts>`
with a `groupBy` returning `"group-reasoning"` and compose `ReasoningRoot`
/ `ReasoningTrigger` / `ReasoningContent` / `ReasoningText` directly.
See `thread.aui.tsx` for an example.
