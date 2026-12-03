# Design notes: `interface/assistant-ui/src/ui/components/react/assistant-ui/elements/file.tsx`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `getFileDataKind`

A stored part can carry any value here; only the two literals count.

## `getDataUrlSize`

Each percent escape is one byte, including octets that are not valid UTF-8.

## `FileImpl > data`

History from storage can carry fields of the wrong type; render a generic

file instead of throwing. Without string data there is nothing to play,

size or download.
