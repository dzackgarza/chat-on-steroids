# Design notes: `src/main/mcp/session-tool.ts`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `(file)`

Model-facing access to the local recording.

One tool, two operations:
 - search discovers recordings and finds which recording contains a term;
 - read returns an exact transcript/tool-call view of one explicit recording.

No operation guesses the calling ChatGPT conversation. That is deliberate: cross-chat
recovery and concurrent-worker observation are the point of this surface, and making either
depend on browser identity recreates the 15-second identity wait this contract replaces.

## `timelineItem`

A read of session A is itself recorded in the caller's session B after the result is

returned. Rendering those introspection calls would copy whole transcript pages back

into later transcript pages, and polling one's own update cursor could never become

quiet because every poll would present the previous poll. Keep the durable audit row,

but omit it from this model-facing projection and from discovery matching.

## `boundResult`

Every producer reserves room for its cursor/footer before adding exact recorded content.

Never cut here: doing so could sever the very cursor needed to recover the remainder, or

silently shorten a user/assistant message. A missed budget calculation is a tool bug and

fails explicitly rather than returning a result that only looks complete.
