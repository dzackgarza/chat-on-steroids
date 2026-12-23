# Design notes: `electron.vite.config.ts`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `main > plugins`

Keep node_modules external so the MCP SDK ships as real files in the asar

rather than being inlined by the bundler.

## `rawFileSystemForFsSafe`

Electron patches `node:fs` so that an `.asar` file looks like a folder. A library that uses the
patched module cannot read or create a user's `.asar` file, and cannot list a folder that holds a
damaged one. `@openclaw/fs-safe` is therefore bundled, with `original-fs` in place of `node:fs`.

The library finds its Windows helper program beside its own module. A bundled module has a
different location, so `import.meta.url` becomes the location in the installed package, which
`electron-builder.yml` keeps outside the archive.
