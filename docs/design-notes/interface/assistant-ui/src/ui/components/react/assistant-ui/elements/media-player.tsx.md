# Design notes: `interface/assistant-ui/src/ui/components/react/assistant-ui/elements/media-player.tsx`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `AudioPlayerProps > mediaOrigins`

Origins this player may fetch from before the user presses play. A
remote `src` from another origin loads only on play, and its artwork or
poster is not shown. Same-page paths, `blob:` URLs and `data:` image,
audio or video URLs always load.

## `VideoPlayerProps > mediaOrigins`

Origins this player may fetch from before the user presses play. A
remote `src` from another origin loads only on play, and its artwork or
poster is not shown. Same-page paths, `blob:` URLs and `data:` image,
audio or video URLs always load.

## `useDeferredSource`

`arm` sets the attribute outside React, and removing `src` leaves the

element playing what it loaded, so reset it when the source is held.

## `useMediaDuration`

A server-rendered media element can load metadata before hydration attaches onLoadedMetadata.

## `AudioPlayer`

A picture wrapper marks a deliberate native img for the Next.js lint, because

next/image needs per-host config for runtime URLs and only exists in Next.js.
