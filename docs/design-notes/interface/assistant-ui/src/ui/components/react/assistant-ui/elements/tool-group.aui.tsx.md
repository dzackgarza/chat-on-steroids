# Design notes: `interface/assistant-ui/src/ui/components/react/assistant-ui/elements/tool-group.aui.tsx`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `ToolGroup`

@deprecated This wrapper targets the legacy `components.ToolGroup` prop
on `<MessagePrimitive.Parts>`. Use `<MessagePrimitive.GroupedParts>` with
a `groupBy` returning `"group-tool"` and compose `ToolGroupRoot` /
`ToolGroupTrigger` / `ToolGroupContent` directly. See `thread.tsx`.
