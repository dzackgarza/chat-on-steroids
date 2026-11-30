# Design notes: `scripts/scheduled-work.mjs`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `(file)`

The local command for scheduled work: the report, the runs of a task, an immediate run, and
the truth audit (specs/001-scheduled-work/contracts/interfaces.md §3).

  node scripts/scheduled-work.mjs tasks [runs-per-task]
  node scripts/scheduled-work.mjs runs <task id> [limit]
  node scripts/scheduled-work.mjs run <task id>
  node scripts/scheduled-work.mjs audit [hours] [--states]
