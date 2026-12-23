# Design notes: `src/main/codex/read-backend.ts`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `(file)`

`read`'s filesystem backend, rebuilt on Codex's primitives.

Codex exposes no model-visible `read`, so this tool stays a Chat On Steroids convenience:
the schema, the section headers and the line numbering are unchanged. What changed is
everything underneath. Where the old implementation opened files itself, this module reaches the
disk only through `filesystem.ts` -- `getMetadata`, `readDirectory`, `readFileStream`, `walk` --
so `read` now inherits Codex's open gating (a path that is not a regular file is refused at the
handle, not after the read), its 1 MiB chunking and its bounded breadth-first walk.

The model-visible answer has its own byte budget. That is intentionally separate from Codex's
512 MiB `readFile` ceiling: this backend streams, so a small range or bounded chunk from a file
larger than 512 MiB is safe and does not need to materialize the whole file.

Two consequences worth naming:

- Codex's `FileMetadata` carries no permission bits, so `read` no longer reports
  `readonly: true`. Nothing else in the header changes.
- The path arrives resolved, so a symlink to a file reads as that file instead of coming back as
  "not a regular file".

Decoding stays here rather than moving to Codex's `read_file_text`, which is a strict UTF-8
decode and would turn every UTF-16 file this connector reads today into an error.

## `BINARY_SNIFF_BYTES`

Bytes inspected when deciding whether a file is binary.

## `MAX_LINE_COUNT_BYTES`

Above this a file is reported without a line count rather than read end to end for one.

This budget buys a *fact* rather than more output: knowing a file's length costs a full scan,
and on a range or output-capped read that scan is work nobody asked for. Under the limit the
header can say `of 1308`; over it the header simply stops claiming a total.

## `MAX_DECODED_LINE_CHARS`

A single decoded line is not allowed to become an unbounded V8 string.

## `ReadTextResult`

The `ReadResult` shape `read` has always rendered.

## `ReadTextResult > truncated`

True when the configured output byte budget stopped the read.

## `ReadTextResult > hasMore`

True when at least one line exists after the last line returned.

## `scanFile`

One streamed pass that answers both questions the header needs: is this binary, and how many
lines does it have. The old implementation opened the file three times to learn that; Codex's
chunked read hands over the same bytes once.

## `statInfo`

`statInfo`, over `fs/getMetadata`.

`readOnly` is always false: Codex's metadata does not carry permission bits, and adding a second
stat purely to recover one advisory line would put a non-Codex filesystem call back in the path
this port exists to remove.

## `listDirectoryLevel`

`listDirectory` for one level, over `fs/readDirectory` plus one `fs/getMetadata` per file.

Directories first, then names, which is the order `read` has always printed.

## `BinaryReadError`

Distinguishes read's normal binary-file result from other filesystem failures.

## `walkFiles`

Every file below `realDir`, for glob expansion, over `fs/walk`.

Codex's walk is breadth-first where the old listing was depth-first, so a `**` pattern now
matches shallow files before deep ones. That is the order the entry budget is spent in, and for
a truncated expansion it is the better of the two.

## `readTextFile`

`readTextFile`, over `fs/readFileStream`.

Still streamed, so reading lines 10-20 of a 2 GB file does not load the file; the chunk size is
now Codex's 1 MiB rather than the 64 KiB this used to ask for.

The byte budget bounds what is returned, not what can be opened. This distinction is what makes
a range from a very large log useful: `readFileStream` can stop as soon as the requested/budgeted
lines are satisfied without ever allocating the file as one Buffer.

## `readTextFile > countToEnd`

Past `endLine` the scan keeps going to learn the file's length, but only while that is

cheap enough to be worth a header line — see MAX_LINE_COUNT_BYTES. Over that, stop at the

range and leave the total unknown rather than drag a huge file through memory for a number.

## `readTextFile > passedRange`

Set once a line beyond the requested range exists. Output-budget truncation is tracked separately.

## `readTextFile > pushLine`

Returns whether the stream should keep going, which is no longer the same question as

whether the line was kept: past `endLine` the scan runs on to finish counting the file

while buffering nothing, so the header can state a total the caller can act on.

Returning zero lines and telling the caller to resume at the same line is an infinite

retry loop. Make the remedy explicit when one logical line cannot fit the chosen budget.

## `readTextFile`

The pre-open metadata is only a hint. A live log can grow after that stat, and without

this streamed high-water a 20-line range could keep reading gigabytes solely to compute

an advisory total. Once the actual read crosses the cheap-count budget, finish only the

range/output the caller asked for and stop claiming an EOF-derived line total.

Nothing matched: either an empty file or a range past the end.

## `readTextFile > hasMore`

A line was withheld either because the caller's range ended or because the byte budget did.

## `readTextFile > totalLines`

`sawAllLines` now means only "the stream reached the end of the file", which it does for

every whole-file read and for every ranged read under MAX_LINE_COUNT_BYTES. So a total

is missing in one case: a range inside a file too big to be worth counting.
