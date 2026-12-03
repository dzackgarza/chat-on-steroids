# Design notes: `interface/assistant-ui/src/ui/components/react/assistant-ui/utils/href.ts`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `RELATIVE`

Link targets the elements take from a model or a tool.

React 19 refuses a `javascript:` href but React 18 only warns, and neither
blocks `data:` or `vbscript:`, so an element passes a caller's URL through
here before it becomes an `href` or a navigation target.

## `safeHref`

`url` when a browser following it runs no script: an `http:`, `https:`, or
`mailto:` URL, or one relative to the page. Anything else, including a
string that is not a URL at all, is `undefined`.

## `hostOf`

The host `url` points at, without a leading `www.`, or `undefined`.

## `LOCAL_SCHEME`

Resources an element fetches as soon as it renders: images, posters,
media metadata, CSS backgrounds.

When the URL comes from a model or a tool, fetching it on render tells that
host the chat was viewed. The elements fetch local URLs right away, and a
remote URL only when its origin is in the caller's `origins` list. Pass
`["*"]` to allow every `http:` and `https:` origin.

## `canPreload`

Whether `url` may be fetched without a user action: a URL relative to the
page, a `data:` image, audio or video, a `blob:` URL, or an `http:` or
`https:` URL whose origin is listed in `origins`.

Resolve the way a browser does, so `//host`, `/\host` and URLs with

tabs or newlines inside count as the other host they reach. `https:host`

stays on the page under an `https:` page but reaches `host` under an

`http:` one, so the URL must stay local or be listed under both.

## `INDIRECT_CSS`

CSS that can load or substitute an image without a plain `url(...)`.

## `safeBackgroundImage`

`value` when every `url(...)` in this CSS `background-image` value passes
`canPreload`, otherwise `undefined`. Escapes, `image-set()`, `var()`,
`env()`, `attr()` and `src()` are refused, since they can name a URL
without a plain `url(...)`.

CSS closes an unterminated `url(` or string at the end of the value, so

any `url(` or quote left unmatched could still name a URL.
