# Copied source: assistant-ui

| Item | Value |
|---|---|
| Repository | `https://github.com/assistant-ui/assistant-ui` |
| Revision | `48afd2edc1a0dbb63996755a48ebd26fa8fb1614` (2026-12-03) |
| License | MIT; the text is [LICENSE](LICENSE) |

| Path here | Path in the repository |
|---|---|
| `src/ui/` | `packages/ui/src/` |
| `src/app/` | `examples/with-external-store/app/` |

The first commit of this directory holds these files with their comments
removed and no other change. `scripts/remove-comments.mjs` moved the comments
to `docs/design-notes/interface/assistant-ui/`; two `eslint-disable` lines are
deleted, because this repository does not run ESLint on the copy. Each later
change of a copied file, and each file that the copy does not have, is written
for this client:

```sh
git diff --numstat "$(git log --diff-filter=A --format=%H -1 -- interface/assistant-ui/LICENSE)" HEAD -- interface/assistant-ui
```
