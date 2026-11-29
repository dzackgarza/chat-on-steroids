# Design notes for src/main/mcp/instructions.ts

Existing source commentary preserved here to comply with the repository comment gate. These notes explain implementation, not agent role assignments.

### Prior source lines 1–11

```text
/**
 * Server instructions shown to the model once, alongside the tool list.
 *
 * Kept short on purpose: this text is prepended to context on every conversation that uses
 * the connector, and the tool descriptions already carry the per-tool detail. It states
 * what exists and how to be efficient — it is not where security is enforced.
 *
 * Written per surface. Two connectors mean two of these, and each says only what its own
 * tools can do: telling the Core conversation about `computer` would be describing a tool
 * that server does not have, which is exactly the confusion the split exists to end.
 */
```

### Prior source lines 46–49

```text
  // Marked here rather than discovered by the model: `git status` in a folder that is not a
  // repository was one of the most repeated recoverable failures in the recorded sessions,
  // and the answer is one stat the model has no way to perform. Only repositories are
  // labelled, so the line stays short on the common case where every root is one.
```

### Prior source lines 67–69

```text
    // Roots used to be a tool of their own. They are one line of context, they change only
    // when the user changes them, and a tool call to learn them was a round trip every
    // conversation paid before it could do anything.
```

### Prior source lines 73–75

```text
    // Taught once here rather than in every tool description: it is one rule that holds
    // across read, find, exec_command and apply_patch alike, and repeating it per tool would
    // cost more context than the shorthand saves.
```

### Prior source lines 77–79

```text
    // Reading is three milliseconds of work behind a multi-second round trip, so the expensive
    // mistake is splitting one file across calls, not asking for too much in one. The default
    // per-file budget already covers an ordinary source file whole.
```

### Prior source lines 83–84

```text
          // The gap that produced the most repeated shell failures: a POSIX shell expands globs
          // before the program runs and PowerShell does not, so the program receives the asterisk.
```

### Prior source lines 87–89

```text
          // Two bash habits that Windows PowerShell answers with a failure the output does not
          // explain. Neither can be rewritten safely — stripping the redirect changes what the
          // command returns, and `;` is not what `&&` means — so they are said once, up front.
```

### Prior source lines 99–102

```text
    // The recorded sessions show this done by hand — several checks glued together with
    // Write-Output banners inside one cmd — whenever the model happened to think of it, and
    // split across separate calls whenever it did not. `cmds` is that habit made explicit, and
    // it earns its space here because the saving is a round trip per command, not shell time.
```

### Prior source lines 104–105

```text
    // The one exception to the virtual-path rule above, and the model has to be told: cmd
    // is a program, not a path, so it reaches the shell exactly as written.
```

### Prior source lines 119–120

```text
      // Named rather than hinted at: the model can see this connector but not the other, and
      // "I cannot do that" is the wrong answer when the user only has to connect it.
```

### Prior source lines 128–130

```text
    // This connector often runs long local tasks where silence looks like a stalled MCP.
    // Keep progress unusually visible, but do it in compact phase-level updates rather than
    // narrating every cheap read and wasting the context the connector is meant to save.
```

### Prior source lines 141–143

```text
      // A chat continuing compacted work is *opened* with the brief already in it, so there
      // is nothing to fetch and nothing to call first. What it may not know is that the
      // detail behind the brief is still on disk and can be asked for.
```

### Prior source lines 182–184

```text
    // Waiting was the single most repeated desktop pattern in the recorded sessions: a batch of
    // nothing but a fixed sleep plus a screenshot, over and over, because the model had no way to
    // say what it was waiting *for*. verify is that way, and it waits inside the one call.
```

### Prior source lines 188–189

```text
    // Said here as well as in the schema: the clipboard is reached through computer rather
    // than through a tool of its own, and a model looking for a "clipboard" tool finds none.
```
