# Copied source: Open WebUI

| Item | Value |
|---|---|
| Repository | `https://github.com/open-webui/open-webui` |
| Revision | `926f826eaef6179c092a936eede6c7363e425975` (2026-12-02), version 0.13.5 |
| License | Open WebUI License: the BSD-3-Clause conditions and a branding clause. The text is `LICENSE` in the fork. [research.md](../../specs/003-browser-chat/research.md) states what a copy carries. |
| Fork | `https://github.com/dzackgarza/open-webui`, branch `cos-spike` |

The copy is a fork, not a directory of this repository: the frontend has 1077
source files, and a change of a vendored library goes to a fork. The branch
starts at the revision above. Each commit after that revision is written for
this client. The fork uses the frontend only; the Python server of Open WebUI
does not run.

Count of the lines written for the spike result, in a checkout of the fork
(commit `9bca81d94c` is the spike result; the next commit removes the comments
of the changed files with `scripts/cos-remove-comments.mjs`):

```sh
git diff --numstat 926f826eaef6179c092a936eede6c7363e425975 9bca81d94c -- . ':!bun.lock'
```

Build, in a checkout of the fork (a 6 GB heap; the result is `build/`):

```sh
bun install --ignore-scripts
bun run cos:build
```

The local service serves `build/` as its interface directory. The check of the
built interface is `scripts/test-browser-chat-spike.ts`
([quickstart.md](../../specs/003-browser-chat/quickstart.md)).
