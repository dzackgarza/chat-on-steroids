# Design notes: `src/main/durable.ts`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `(file)`

Small durable JSON files in the app's user-data folder.

Two things outlive a restart but are not session history: the multi-agent run's
state, and the queue of commands waiting for the Chrome extension. Both are tiny,
both are rewritten whole, and losing either one silently is the failure that matters
— a pending worker→prime message or a "resume in a new chat" command that evaporates
because the app was reopened is exactly the class of loss this app exists to prevent.

So: write to a temp file, rename over the target (atomic on NTFS), and coalesce
bursts on a short timer so a chatty broker does not rewrite the file per message.
Only a missing file represents first startup.

## `durableRoot`

Where durable state lives. The bridge keeps its local-caller credential alongside it.

## `enqueue`

One failed state file must not poison the serialization chain for every later write.

The caller still receives `queued` and therefore sees the real failure.

## `flushOne`

A newer generation may have arrived while this one was on disk. Completing the older

write is still useful, but it must never erase the newer pending snapshot.

## `writeDurableSoon`

Queues a write. Repeated calls before the timer fires collapse into one.

## `writeDurableNow`

Atomically writes one named state before returning.

Used for transaction intent immediately before another durable commit: a debounced
snapshot is correct for ordinary progress, but cannot close a crash window between two
files when recovery needs to know which side of the boundary the process reached.

Flush this exact generation even if a newer debounced value arrives while it waits in

the serialization queue. Transactional callers need proof that *their* boundary landed,

not merely that some later state happened to be written instead.

Keep the newest pending generation recoverable. Callers which deliberately roll a

failed staged transition back can supersede it by queueing their safe snapshot.

## `flushDurable`

Writes everything queued right now before the app quits.

A failed background write deliberately survives without a timer until retry scheduling,

so shutdown must look at pending state itself rather than treating `timers` as authority.

Shutdown is the last chance for every independent state file. One broken target

must not prevent a continuation, correlation or retired-worker snapshot queued

behind it from even being attempted. Keep the failed generation pending for the

ordinary retry path, but finish this pass before surfacing the first real error.
