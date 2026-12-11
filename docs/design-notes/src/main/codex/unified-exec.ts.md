# Design notes: `src/main/codex/unified-exec.ts`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `(file)`

Codex "unified exec": the runtime behind `exec_command` and `write_stdin`.

Ported from `codex-rs/core/src/unified_exec/` — `mod.rs`, `process.rs`, `process_manager.rs`
and `errors.rs` — together with `ExecCommandToolOutput` from `codex-rs/core/src/tools/context.rs`.

Nothing here shells out to Codex or depends on a Codex install. The Rust tokio machinery
(`Notify`, `CancellationToken`, `watch`, an interaction `Mutex`) is reproduced with the
JavaScript equivalents so the observable semantics survive: one shared output buffer that
a poll *drains*, a head/tail cap on what is retained, a yield deadline with a short
post-exit grace, and a session that outlives the call that created it.

Two Windows adaptations, both about launching rather than about behaviour:
  - `cmd.exe` gets a verbatim command line. Node (like Rust) would otherwise escape inner
    quotes as `\"`, which cmd has never understood, and cmd exits 0 after failing to run
    it — a command that silently does nothing.
  - `interrupt()` on a pipe session sends SIGINT through Node, because a Windows console
    control event cannot be delivered to a child that owns no console.

## `UnifiedExecErrorKind`

--------------------------------------------------------------------------- errors

## `UnifiedExecError`

`UnifiedExecError`, with both of the Rust renderings it is shown through.

`message` is the `Display` form, which is what `write_stdin failed: {err}` prints; `debug()`
is the derived `Debug` form, which is what `exec_command failed for ...: {err:?}` prints.
They differ, and both reach the model, so both are reproduced.

## `UnifiedExecError > debug`

The `{err:?}` rendering of the Rust enum.

## `Notify`

--------------------------------------------------------------------------- notify

`tokio::sync::Notify`, minus the stored permit: waiters registered before the notify.

## `Notify > notified`

A one-shot wait that must be disposed, so a lost race does not leak its resolver.

## `Mutex`

An async mutex standing in for the per-process `interaction_lock`.

## `Mutex > lock`

Count the request before the first await. A holder releases synchronously, while the next

queued lock only resumes in a microtask; without this bit of state tryLock() can barge into

that handoff gap even though a waiter is already entitled to the lock.

## `Mutex > tryLock`

`try_lock_owned`: null when someone else holds it, so pruning can skip busy sessions.

## `PtyProcess`

--------------------------------------------------------------------------- pty loading

The slice of node-pty this module uses, declared locally so an absent module is not a build edge.

## `SpawnParams`

--------------------------------------------------------------------------- process

## `SpawnParams > command`

The derived argv; element 0 is the executable.

## `applyUnifiedExecEnv`

Applies `UNIFIED_EXEC_ENV` over the caller's environment, as `apply_unified_exec_env`.

## `quoteWindowsArgument`

MSVCRT-style quoting for one argument, for the verbatim `cmd.exe` command line only.

## `UnifiedExecProcess`

One running unified exec session.

The output buffer is *drained* by whoever polls it, which is the property the whole design
rests on: a chunk is delivered to exactly one call, so two consecutive `write_stdin` polls
never see the same bytes twice and never silently drop them either.

## `UnifiedExecProcess > pid`

The session leader's OS pid, read through to the live handle rather than snapshotted.

node-pty's Windows ConPTY backend connects asynchronously: `pty.spawn()` hands back a
handle whose `pid` is still 0, and it is filled in later, when the conout pipe reports
`ready_datapipe` — comfortably after `EARLY_EXIT_GRACE_PERIOD_MS`. Recording it at
construction therefore stored 0 for every Windows tty session for the session's whole
life. That made `list_processes` advertise a pid nobody can act on, and, worse, made
`terminate()` fail its own `pid > 0` test and skip `terminateProcessTree` entirely — so
whenever node-pty had deferred its internal `kill()` (it queues the call until the pty is
ready), nothing ever killed the shell, and its console host outlived the app. Every
consumer reads this well after connect, so reading through is both correct and enough.

## `UnifiedExecProcess > spawn`

cmd.exe needs the command line it will actually parse; everything else is

quoted by node-pty from the argument list.

## `UnifiedExecProcess > detached`

Codex sessions must own descendants as well as the shell process. On POSIX a

detached child is a process-group leader, which lets interrupt/terminate signal

the whole session without changing Windows' existing taskkill semantics.

## `UnifiedExecProcess > stdio`

`stdin_open: tty` in Codex: a pipe session has no stdin, which is what makes

write_stdin answer StdinClosed rather than pretending the write landed.

## `UnifiedExecProcess > spawn`

stdout and stderr are combined into one stream, exactly as `combine_output_receivers`

does on the local Codex path, so interleaving is preserved in arrival order.

Node reports an OS-level spawn failure (for example ENOENT for a missing

executable) through the ChildProcess `error` event instead of throwing

from spawn(). Codex's spawn_process returns that same failure from the

creation boundary, so it is a CreateProcess error rather than a later

ProcessFailed error. The event necessarily arrives before a successful

`spawn` event, well inside Codex's 150 ms early-exit grace window.

## `UnifiedExecProcess > waitForEarlyExit`

`EARLY_EXIT_GRACE_PERIOD`: a command that is already over must not be stored as live.

## `UnifiedExecProcess > takeBuffer`

`std::mem::take` of the shared buffer.

## `UnifiedExecProcess > write`

A pipe session was spawned without stdin, so there is nothing to write to. Codex

reaches the same answer through `StdinClosed` before ever calling write.

## `UnifiedExecProcess > interrupt`

Windows cannot deliver a console control event to a child with no console, so

Node's SIGINT is the closest available equivalent for a pipe session. POSIX pipe

sessions are process-group leaders, so Ctrl-C reaches their descendants too.

The managed session can outlive the OS process for the tiny window before Node's

ChildProcess `exit` event reaches us. Ctrl+C in that window used to turn a successful

natural exit into `kill ESRCH`, while the next empty poll immediately returned DONE.

"Already gone" is exactly the terminal state the interrupt was trying to reach.

## `UnifiedExecProcess > terminate`

already gone

node-pty queues `kill()` until the pty reports ready and drops it silently if that

never happens, so the process tree is the authority here, not the handle. `pid` is a

live read for exactly this reason.

## `ExecCommandToolOutput`

--------------------------------------------------------------------------- tool output

## `ExecCommandToolOutput > processId`

The session id, present only while the process is still running.

## `ExecCommandToolOutput > outputOmittedBytes`

Bytes the 1 MiB collection cap dropped, before model-facing truncation.

## `truncatedOutput`

`ExecCommandToolOutput::truncated_output`.

## `execCommandResponseText`

`ExecCommandToolOutput::response_text` — exactly what the model is handed.

## `execCommandStructuredOutput`

`ExecCommandToolOutput::code_mode_result`, which is also the tool's declared output schema.

## `execCommandStructuredOutput > output`

This adapter emits structuredContent beside the text result, so both representations

must obey the same policy/default budget. Returning the retained raw buffer here made

the schema path bypass the model-visible truncation entirely.

## `ExecCommandRequest`

--------------------------------------------------------------------------- manager

## `ExecCommandRequest > displayCwd`

The virtual path this ran in, kept only so `session status` can name it.

## `ExecCommandRequest > cancelSignal`

Abort the *current call* by terminating its own process, not another session.

## `ProcessEntry > persistent`

Declared long-lived: the orphan reaper must leave this session alone.

## `ReapedExecSession`

What the reaper killed, so its log line can carry pid, age and command.

## `ReapedExecSession > exitedWith`

Exit code when the process had already finished and only its unread result was dropped.

## `ENDED_SESSION_LEDGER_CAP`

How many ended session ids keep their end timestamp for the escapee sweep.

## `UnifiedExecProcessManager > endedSessions`

When a session id stopped being live, insertion-ordered and capped. The exec reaper
uses this to bound the lifetime of descendants that outlived their session: a marked
process whose session ended more than the configured lifetime ago is an orphan.

## `UnifiedExecProcessManager > allocateProcessId`

`rand::rng().random_range(1_000..100_000)`, retried against the reservations.

## `UnifiedExecProcessManager > releaseProcessId`

Record when the id stopped being live, even for a reservation that never launched:

an early-exit spawn (`sh -c 'server &'`) is released without ever being stored, and

its backgrounded survivors are precisely what the ledger exists to put a clock on.

## `UnifiedExecProcessManager > sessionDisposition`

What the manager knows about a session id, for the reaper's escapee sweep.

A reserved id counts as active: reservation happens before the child is stored, so a
sweep racing that window must not read "not registered" as "the call ended". `unknown`
means the id fell off the capped ledger, which only happens well after it ended.

## `UnifiedExecProcessManager > declareSessionPersistent`

Declares a live session deliberately long-lived, exempting it from the idle reap.

This is the declaration the reaper honors instead of guessing which servers are wanted.
It is per-session and dies with the session; nothing survives a daemon restart, and the
startup sweep deliberately does not consult it.

## `UnifiedExecProcessManager > reapIdleSessions`

Kills every session whose owning tool call ended more than `lifetimeMs` ago.

"Owning tool call ended" is read off `lastUsed`: exec_command stamps it at launch and
every write_stdin poll refreshes it, so a session the model still talks to is never
aged. Spared outright: sessions declared persistent, sessions whose initial
exec_command is still collecting its first yield, and sessions whose interaction lock
is held by an in-flight write_stdin. Everything else past the bound gets its whole
process tree terminated — including sessions whose leader already exited, because on
POSIX the leader's process group can still hold backgrounded survivors that
`terminateProcess` deliberately skips.

terminate() runs the tree kill whether or not the leader has exited, which is

what clears a dead shell's surviving group members along with a live loop.

## `UnifiedExecProcessManager > command`

`UnifiedExecRuntime::run` prefixes every PowerShell script before it reaches the

process launcher so pipe-mode output is UTF-8 just like PTY output.

## `UnifiedExecProcessManager > env`

The reaper's ownership proof. Descendants inherit it, so a server the shell

backgrounded before exiting stays attributable to this session and this run.

## `UnifiedExecProcessManager > terminateOnCancellation`

The call-specific signal owns this precise process instance, not a

reusable numeric session id. A cancellation that raced spawn still ends

this child. The process remains registered until its normal exit path

has observed the termination, so no subsequent workstream runs over it.

## `UnifiedExecProcessManager > processStartedAlive`

Stored before the yield wait, so interrupting the call cannot drop the session.

## `UnifiedExecProcessManager > release`

Reads and writes against one session must not overlap: they share a draining buffer.

## `UnifiedExecProcessManager > writeStdin`

A brief window so the child's reaction is more likely to land in the poll below.

## `UnifiedExecProcessManager > collected`

Empty calls are polls, not collection windows. Once the process produces anything,

returning it immediately saves the caller another multi-second connector round trip;

bytes that arrive later remain in the draining buffer for the next poll. Non-empty

writes keep Codex's collection-window behavior so one interactive response is gathered.

## `UnifiedExecProcessManager > listProcesses`

Live sessions, oldest id first.

## `UnifiedExecProcessManager > terminateProcess`

Match Codex's InitialExecCommandGuard: the initial exec response still

owns this entry until it has refreshed the process's terminal state.

Removing it here would turn a successful concurrent termination into

an UnknownProcessId error in that original exec_command call.

## `UnifiedExecProcessManager > terminateAllProcesses`

App shutdown is the caller that matters, so this has to behave like `terminateProcess`

does for one id: skip the sessions that are already gone rather than spending a taskkill

on each. Awaiting them one after another also made a quit cost the *sum* of every

termination, and let a single rejection abandon every session queued behind it.

## `UnifiedExecProcessManager > ensureProcessCapacity`

The soft cap on stored sessions.

Protects the eight most recently used, prefers an exited least-recently-used session, and
never evicts one whose interaction lock is held — that lock is what a concurrent
`write_stdin` holds, and evicting under it would delete a session mid-call.

Reservations participate in the hard cap, so concurrent exec_command calls cannot

each observe one free slot and collectively insert a 65th live process.

## `collectOutputUntilDeadline`

`collect_output_until_deadline`, port for port.

The post-exit grace is the subtle part: once the process has signalled exit, the loop stops
waiting the full deadline and gives the output stream at most 50 ms more to close, so a
command that finished in 20 ms does not spend the whole 10 s yield window proving it.

## `collectOutputUntilDeadline > drained`

Drained and re-armed in one synchronous step, so a chunk arriving between the two

cannot be missed by the wait that follows.

## `raceWithTimeout`

Resolves true when the timeout won the race.
