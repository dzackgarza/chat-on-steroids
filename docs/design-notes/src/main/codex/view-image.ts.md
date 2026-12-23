# Design notes: `src/main/codex/view-image.ts`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `(file)`

Port of `codex-rs/core/src/tools/handlers/view_image.rs` and its spec in
`view_image_spec.rs`.

Two adaptations, both forced by the transport:

- Codex's internal result carries an `image_url`; MCP already has a native `image` content
  block, so the connector sends the bytes once through that transport instead of duplicating
  the same base64 again in structuredContent. The accepted formats are PNG, JPEG, GIF and WebP,
  which matches the format features enabled for Codex's `image` dependency in the current workspace.
- `image::load_from_memory` fully decodes the file to prove it is an image. The connector now
  does the same semantic check through Sharp/libvips for PNG, JPEG, GIF and WebP, under an
  explicit decoded-pixel/memory ceiling so a small compressed file cannot amplify without bound.

Getting this wrong is not cosmetic. An `image` content block the consumer cannot decode breaks
the ChatGPT message stream and kills the whole turn, so anything short of proof is a rejection.

`MAX_VIEW_IMAGE_BYTES` has no counterpart in Codex, whose only limit is the 512 MiB
`read_file` cap. MCP base64 expands the raw bytes by about 4/3, so the raw-byte ceiling
budgets the one native image copy plus ordinary JSON/result metadata inside an 8 MiB wire
envelope instead of pretending an 8 MiB source file is an 8 MiB response.

## `MAX_VIEW_IMAGE_WIRE_BYTES`

Wire budget for the serialized base64 image plus ordinary JSON/result metadata.

## `MAX_VIEW_IMAGE_BYTES`

The connector's raw-image transport limit; see the module comment.

## `MAX_DECODED_IMAGE_BYTES`

Bound decoded pixels independently of the compressed transport/file ceiling.

## `ImageDetail`

`ImageDetail`, restricted to the two variants `view_image` can return.

## `DEFAULT_IMAGE_DETAIL`

`DEFAULT_IMAGE_DETAIL`.

## `ViewImageError`

`FunctionCallError::RespondToModel`: the message goes to the model verbatim.

## `ViewImageResult`

`ViewImageOutput`, plus the pieces an MCP `image` content block needs.

## `ViewImageResult > imageUrl`

`image_url`: Codex's `data:application/octet-stream;base64,{encoded}`.

## `ViewImageResult > detail`

`detail`.

## `ViewImageOptions`

`ViewImageToolOptions`. `unified_image_budget` covers a history path that has no analogue here.

## `DEFAULT_VIEW_IMAGE_OPTIONS`

`ViewImageToolOptions::default`.

## `parseViewImageDetail`

The handler's detail parsing. Codex keeps accepting `high` and `original` after they disappear
from the advertised schema, and rejects anything else.

## `dataUrlFromBytes`

`data_url_from_bytes`.

## `decodesToPixels`

Proves that the encoded bytes actually decode to pixels before they can enter an MCP image
result. This is the semantic boundary Codex gets from `image::load_from_memory`.

Structural validators are useful for precise framing errors but they are not decoders: a WebP
can carry a plausible VP8 key-frame prefix and dimensions while the compressed bitstream after
that prefix is garbage. Sharp/libvips decodes PNG/JPEG/GIF/WebP here under an explicit pixel
ceiling. `raw().toBuffer()` is intentional; metadata-only parsing would reproduce the same bug.

## `validateImageBytes`

Shared transport boundary for filesystem images and explicitly emitted code-mode images.

## `viewImage`

`ViewImageHandler::handle_call`, minus the parts that belong to systems out of scope: the
input-modality gate, environment resolution, the sandbox context and the turn-item events.

`target` arrives resolved; Codex joins the relative path onto the environment cwd before
this point, and the connector resolves it against the approved roots instead.

Enforce the image transport ceiling on the opened file handle too. The metadata check above

gives the useful error before opening in the common case, while this closes the growth race

between stat and read without ever allocating up to the generic 512 MiB file-read limit.

## `viewImage > mimeType`

Reject non-images before their bytes can reach the model.

## `describe`

anyhow's `Display`, which prints the outermost context only.

Native fs errors commonly repeat the host path. Preserve Codex's message shape without

exposing the connector's sandbox-internal Windows path to the model.
