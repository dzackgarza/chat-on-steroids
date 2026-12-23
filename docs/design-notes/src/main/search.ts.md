# File search

Ripgrep is the single traversal and content-search engine. Release packaging stages
the pinned platform binary; source-based desktop and headless setups run
`bun run rg`. The locator also supports a system installation. Missing executables
and unsuccessful invocations are errors, not empty results or a second backend.

The MCP handler resolves the approved scope before invoking search. Ripgrep runs
without a shell or user configuration, includes hidden and ignored files, and
does not follow child symlinks. Relative results are projected into virtual paths;
native paths and raw child stderr are not returned. Name mode uses NUL-delimited
`--files` output, then applies the product's basename substring and include filter.
Content mode uses ripgrep JSON matches and summary statistics. Both request stable
path order. A directly selected file is already resolved, so name matching needs
no traversal; its include filter is checked explicitly because ripgrep's include
globs do not filter explicitly named files.

The connector's include grammar deliberately supports only *, ?, and **, with
**/ matching zero or more directories; patterns without a slash match basenames.
Literal ripgrep metacharacters are escaped when translating content includes.
Excludes are case-insensitive child directory names with an optional trailing
prefix wildcard. They are not file-name excludes. Default exclusions avoid
dependency, build, VCS, and large tool/profile trees; an explicit exclude list,
including an empty one, replaces them. The explicitly selected root itself is
not excluded.

The connector caps name listing at 40,000 files per scope, caps matches at the
requested limit, and shares a ten-second deadline across roots. Directory
traversal is now owned by ripgrep and bounded by that deadline rather than a
second JavaScript walker with a separate directory counter. Content matching
skips files over 2 MiB; explicitly selecting an oversized file produces a visible
size error. Returned matching lines are trimmed and capped at 300 characters.
A killed process cannot contribute more hits, and a partial trailing output
record is discarded after an intentional stop. Ordinary successful completion
requires complete records. Completed content searches report ripgrep's search
count from its summary; truncated searches may not receive a summary.
