# Design notes: `interface/assistant-ui/src/ui/components/react/assistant-ui/elements/thread.aui.tsx`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `ThreadComponents`

Optional component overrides for the thread. `AssistantMessage` and
`Welcome` replace whole sections; the message slots override tool calls,
part groups, and the pending indicator. Tool UIs registered
by name (toolkit `render`, `useAssistantDataUI`) take precedence over
`ToolFallback`. When `TaskGroup` is set, tool calls that carry a nested
conversation and have no registered UI render through it instead of the
tool group; without it they render like any other tool call.
`ComposerExtra` renders in the composer's action row beside the attach
button.

## `isNewChatView`

Startup exposes a loading placeholder thread; treat it as a new chat so

the composer mounts centered. Loads after startup keep the docked layout.

## `isHistoryLoadingView`

A switched thread that is still fetching its history: skeleton, not welcome.

## `ThreadLoadEarlier`

The last page removes the button; a keyboard user on it continues from the

next control in tab order rather than from the document body.

## `ComposerAction > isSending`

The stop control only cancels the send while no run it could stop is going.

## `AssistantMessage > ACTION_BAR_HEIGHT`

Keep the action bar inside the contained root's paint box, then cancel its reserved space in flow.
