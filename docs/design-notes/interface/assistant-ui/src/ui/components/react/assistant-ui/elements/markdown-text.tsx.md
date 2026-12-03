# Design notes: `interface/assistant-ui/src/ui/components/react/assistant-ui/elements/markdown-text.tsx`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `MarkdownTextProps > imageOrigins`

Origins whose images load as the message renders. An image from any
other origin waits for a click, since its URL comes from the model and
loading it tells that host the chat was viewed. Same-page paths always
load; `["*"]` loads every `http:` and `https:` origin.

## `defaultComponents > img`

A picture wrapper marks a deliberate native img for the Next.js lint, because

next/image needs per-host config for runtime URLs and only exists in Next.js.
