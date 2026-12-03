# Copied source: assistant-ui

| Item | Value |
|---|---|
| Repository | `https://github.com/assistant-ui/assistant-ui` |
| Revision | `d640d5107d1e12d90047768d2bc6ff6ffbfd0e4b` (2026-11-22), the tag `@assistant-ui/react@0.15.38` |
| License | MIT; the text is [LICENSE](LICENSE) |

| Path here | Path in the repository |
|---|---|
| `src/ui/` | `packages/ui/src/` |
| `src/app/` | `examples/with-external-store/app/` |

The copy is at the revision of the published packages (`@assistant-ui/react`
0.15.38, `@assistant-ui/react-markdown` 0.14.26), so the elements and the
packages have the same interfaces. The base commit is the last commit that
changed the Revision row above. It holds these files with their comments
removed and no other change: `scripts/remove-comments.mjs` moved the comments
to `docs/design-notes/interface/assistant-ui/`, and the `eslint-disable` lines
are deleted, because this repository does not run ESLint on the copy. Each
later change of a copied file, and each file that the copy does not have, is
written for this client:

```sh
base=$(git log -1 --format=%H -G'^\| Revision' -- interface/assistant-ui/UPSTREAM.md)
git diff --numstat "$base" HEAD -- interface/assistant-ui ':!interface/assistant-ui/bun.lock'
```
