----------------------------- MODULE CachedRecord -----------------------------
\* The copy of one conversation in the replica, and the causes of a read of
\* its full body. The change test is that of chatgpt-web-export, revision
\* 7e0d479 (library.py: needs_detail_fetch, entry_is_complete,
\* relocate_entry). The answers of the backend are those that
\* docs/chatgpt-backend-api.md records (rate limit 1, archive notes).
EXTENDS Naturals

CONSTANT MaxReads

\* MaxReads bounds the model only.

VARIABLES state, held, limited, reads, cause

vars == <<state, held, limited, reads, cause>>

States == {"absent", "partial", "verified", "stale", "inaccessible",
           "confirmedRemoved"}

\* The only causes of a body read (ui.md, request-load rule L3).
Causes == {"absent or not complete", "change evidence",
           "local operation end", "owner refresh"}

Answers == {"complete", "partial", "404", "413", "429", "other refusal"}

\* The freshness line of the thread header for each state. HH:MM is the time
\* of the body read or of the answer. While a body read is in flight the
\* line is "Checking".
FreshnessLine == [
  absent |-> "No line; the thread view shows the hydration line.",
  partial |-> "Partly loaded",
  verified |-> "Synchronized HH:MM",
  stale |-> "Changed on the server; this copy is from HH:MM",
  inaccessible |-> "The server refused this chat at HH:MM",
  confirmedRemoved |-> "Removed on the server at HH:MM"]

ASSUME DOMAIN FreshnessLine = States

Init ==
  /\ state = "absent"
  /\ held = FALSE
  /\ limited = FALSE
  /\ reads = 0
  /\ cause = "none"

\* absent or not complete: no stored body, or a stored body whose hash
\* differs from its content (entry_is_complete).
\* change evidence: a cheap read showed a change that no body read has
\* applied (needs_detail_fetch).
\* local operation end: one read after the end of each turn of a send
\* operation, and the recovery rounds of SendOperation.tla.
\* owner refresh: Refresh, or Synchronize of the open chat.
CauseHolds(c) ==
  \/ c = "absent or not complete" /\ state \in {"absent", "partial"}
  \/ c = "change evidence" /\ state = "stale"
  \/ c = "local operation end"
  \/ c = "owner refresh"

\* A read of the full body. It uses the history-detail budget, so it needs a
\* cause, and it is not made while the budget is limited. A 413
\* (conversation_length_exceeds_limit) and a 429 leave the record as it is.
BodyRead(c, a) ==
  /\ ~limited
  /\ reads < MaxReads
  /\ CauseHolds(c)
  /\ reads' = reads + 1
  /\ cause' = c
  /\ CASE a = "complete" -> state' = "verified" /\ held' = TRUE /\ UNCHANGED limited
       [] a = "partial" -> state' = "partial" /\ held' = TRUE /\ UNCHANGED limited
       [] a = "404" -> state' = "confirmedRemoved" /\ UNCHANGED <<held, limited>>
       [] a = "413" -> UNCHANGED <<state, held, limited>>
       [] a = "429" -> limited' = TRUE /\ UNCHANGED <<state, held>>
       [] a = "other refusal" -> state' = "inaccessible" /\ UNCHANGED <<held, limited>>

\* A cheap read (sidebar list, project list or batch) gives an index hash
\* that differs from the stored entry, with a different title or create time
\* or a newer update time (needs_detail_fetch). A change of project
\* membership alone is no change evidence (relocate_entry).
CheapReadShowsChange ==
  /\ state = "verified"
  /\ state' = "stale"
  /\ UNCHANGED <<held, limited, reads, cause>>

\* The Retry-After time of a 429 passes.
RetryAfterPasses ==
  /\ limited
  /\ limited' = FALSE
  /\ UNCHANGED <<state, held, reads, cause>>

\* A PATCH of the conversation answers 404.
PatchAnswers404 ==
  /\ state' = "confirmedRemoved"
  /\ UNCHANGED <<held, limited, reads, cause>>

\* The owner clears the local copy (Settings, Cache). The remote chat stays.
OwnerClears ==
  /\ state' = "absent"
  /\ held' = FALSE
  /\ UNCHANGED <<limited, reads, cause>>

Next ==
  \/ \E c \in Causes, a \in Answers : BodyRead(c, a)
  \/ CheapReadShowsChange
  \/ RetryAfterPasses
  \/ PatchAnswers404
  \/ OwnerClears

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ state \in States
  /\ held \in BOOLEAN
  /\ limited \in BOOLEAN
  /\ reads \in 0..MaxReads
  /\ cause \in Causes \cup {"none"}

\* A state that shows content has content.
ShownCopyIsHeld == state \in {"partial", "verified", "stale"} => held

\* Every body read has one of the four causes, and none is made while the
\* history-detail budget is limited.
ReadHasCause ==
  [][reads' # reads =>
       /\ ~limited
       /\ cause' \in Causes
       /\ (cause' = "absent or not complete" => state \in {"absent", "partial"})
       /\ (cause' = "change evidence" => state = "stale")]_vars

\* A failed request never destroys a valid copy: only the owner's Clear
\* removes a held body.
KeepsCopy == [][(held /\ ~held') => (state' = "absent" /\ reads' = reads)]_vars

\* Elapsed time sets no state.
TimeSetsNoState == [][(limited /\ ~limited') => state' = state]_vars
==============================================================================
