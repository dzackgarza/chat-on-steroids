# Design notes: `interface/assistant-ui/src/ui/components/react/assistant-ui/elements/attachment.aui.tsx`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `AttachmentPreview`

A picture wrapper marks a deliberate native img for the Next.js lint, because

next/image needs per-host config for runtime URLs and only exists in Next.js.
