# Design notes: `interface/assistant-ui/src/ui/components/react/assistant-ui/elements/reasoning.tsx`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `ReasoningRootProps > streaming`

Whether the reasoning is currently streaming. While `true` the
disclosure is held open with a bottom-pinned live preview; when
streaming ends it returns to `defaultOpen`, and the first manual
toggle takes over the open/close state permanently. The live preview
keeps following the newest tokens while the disclosure is open during
streaming, even after a manual toggle, and pauses while the reader is
scrolled up.

## `ReasoningRootProps > onAnimationStart`

Called right before the disclosure animates, on toggle and on streaming transitions.

## `ReasoningRoot`

A streaming transition only animates the panel when the resting state

is collapsed; with `defaultOpen` the disclosure stays open across it.

## `ReasoningText > onScroll`

A pin's own scroll event can arrive after new content grew the scroll

height and read as "not at bottom"; only an upward move at unchanged

scroll height is user intent.
