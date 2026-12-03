# Design notes: `interface/assistant-ui/src/ui/hooks/use-attachment-src.ts`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `useFileSrc`

The object URL is a browser resource whose lifetime has to straddle

commit, so allocation, revocation, and clearing the entry that names a

revoked URL all belong to the effect.
