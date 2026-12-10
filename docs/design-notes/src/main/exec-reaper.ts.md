# Design notes: `src/main/exec-reaper.ts`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `(file)`

The exec orphan reaper.

At the 2026-09-09 daemon restart the app's cgroup held 52 processes — ~40 orphaned
exec_command wait-loops (several of them `pgrep -f` loops matching their own command
line, structurally unable to exit) and about a dozen stranded pandoc servers — at 6.0 G
peak memory on a 7 GB box. Nothing reaped them while the daemon ran; the restart cleared
them only as an accident of cgroup teardown. `docs/exec-orphan-audit-2026-09-09.md` is
the defect record. This module makes both cleanups deliberate:

 - **Periodic sweep.** Every session in the unified exec manager whose owning tool call
   ended more than a bounded lifetime ago is killed as a whole process tree, unless the
   session was declared persistent (`declareSessionPersistent`). A `pgrep` self-loop is
   subsumed: its owning call ended long ago, so the lifetime bound reaps it without any
   pattern inspection.
 - **Escapee sweep** (Linux). Descendants that outlived their session — the shell exited,
   the backgrounded server did not — are found through the `CLF_EXEC_SPAWN` marker every
   spawn injects (see exec-spawn-marker.ts) and killed once their session's end is older
   than the same lifetime.
 - **Startup sweep.** On boot the same marker scan reaps leftovers from a previous run:
   a marker minted by a different run whose owner process is gone.

Ownership discipline: only processes carrying the app's own marker are ever signalled,
and a marker whose minting process is still alive belongs to that process — logged and
skipped, never killed. Every reap is logged at warn level with pid, age and command
line. No silent kills, no heuristics about what "looks" orphaned.

Config (environment, read at start):
  COS_EXEC_REAP_INTERVAL_MS    sweep cadence; 0 disables the periodic sweep (default 10 min)
  COS_EXEC_ORPHAN_LIFETIME_MS  how long past its owning call a process may live (default 10 min)

## `MIN_EXEC_ORPHAN_LIFETIME_MS`

Floor on the configurable lifetime, so a typo cannot reap a session mid-command.

## `MarkedProcess`

--------------------------------------------------------------------------- /proc scan

## `MarkedProcess > pgid`

The process group, from /proc/<pid>/stat, or null when unreadable.

## `MarkedProcess > ageSeconds`

Seconds since the process started, or null when unreadable.

## `readStat`

pgrp and starttime out of /proc/<pid>/stat, parsed from after the `(comm)` field.

## `readStat > fields`

Fields after the comm: state ppid pgrp session tty tpgid flags minflt ... — pgrp is

index 2 and starttime index 19 of this remainder (stat fields 5 and 22).

## `CLOCK_TICKS_PER_SECOND`

Linux USER_HZ is 100 on every supported platform; fine for a log line's age.

## `scanMarkedProcesses`

Every process this user can inspect that carries the app's spawn marker.

Returns an empty list where /proc does not exist (Windows, macOS); the registry-based
periodic sweep still covers those platforms, because the manager kills by pid/taskkill.

## `pidAlive`

--------------------------------------------------------------------------- killing

EPERM means it exists but is not ours — alive, and decisively not reapable.

## `ownPgid`

This process's own group, so an escapee kill can never signal the app itself.

## `killEscapee`

Kills an escaped descendant and its group.

An escapee is usually *not* its own group leader — its group is the dead session
leader's — so `terminateProcessTree`'s `kill(-pid)` would miss its siblings. The group
read from /proc is the tree that matters: it was created by the session's detached
spawn, so everything in it is the app's own offspring.

group already gone

already gone

## `SweepResult`

--------------------------------------------------------------------------- sweeps

## `reportedForeignSkips`

Foreign-owner skips already reported, so a live neighbour is not re-logged every tick.

## `SweepOptions > now`

Injectable clock, so tests can age sessions without waiting the lifetime out.

## `SweepOptions > ownerAlive`

Injectable owner-liveness check, so tests can fabricate a dead previous run safely.

## `sweepExecOrphans`

One full reaper pass: aged registry sessions first, then escaped descendants.

## `sweepExecOrphans > what`

A session whose process already finished was not killed: its command completed and the

caller simply never read the result. Saying "killed" there reads as a hung command.

## `sweepExecOrphans`

Another run's spawn. Reapable only once the process that minted the marker is

gone; while it lives, the process is that run's business, not this one's.

## `startupExecOrphanSweep`

The boot-time sweep: reap what a previous run left behind, deliberately and logged,
instead of relying on cgroup teardown to have happened to clean it.

The startup sweep begins with a fresh manager. The scan reads one process at a
time and yields during file I/O. The same owner and session checks apply to a
marked process found while the daemon is starting.

## `reaperTimer`

--------------------------------------------------------------------------- lifecycle

## `startExecReaper`

The startup sweep and the periodic timer share one in-flight flag. A timer
tick during a pending scan leaves that scan running.

Idempotent; the timer is unref'd so it never keeps the process alive, and its shutdown
owner is `stopExecReaper` (wired into the process-cleanup phase of both teardown paths,
desktop index.ts and headless.ts, right before `terminateAllProcesses` empties its subject).
