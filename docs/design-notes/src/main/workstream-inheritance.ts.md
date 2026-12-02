# Design notes: `src/main/workstream-inheritance.ts`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `(file)`

The execution record a replacement chat inherits from the chats that held its workstream.

A workstream keeps one recorder session across every chat that holds it, so the exact tool
calls, results and file changes of a stopped or archived predecessor are on disk. Without
them a replacement starts from the static brief alone and repeats the discovery its
predecessor already did: setup, orientation, rereading the same source, relaunching the same
runs (2026-10-19/20: `sage-indefinite-port` re-selected issues twice and rebuilt runners it
already had). This renders that record into the opening message.

It is a projection of recorded facts, never a judgment: the newest calls in order, the
predecessor's own last words, the last instruction it was given, the files it changed and the
processes still running for the workstream. Deciding what matters stays with the model.

## `resultMatters`

Calls whose result the next chat needs verbatim: failures, and anything that changed files,
processes or agents. A clean read or command is fully described by its line and metric.

## `inheritedExecutionRecord`

The inherited record for a workstream's recorder session, or "" when nothing was recorded.
The newest instruction that was not this controller's own continuation prompt is the last
thing the steward or owner asked of the stream.

## `inheritedExecutionRecord > said`

The current frontend's final answers record as bare `::chatgpt-content-reference{…}`

placeholders, which carry no prose (2026-10-21); only real text is the predecessor's word.
