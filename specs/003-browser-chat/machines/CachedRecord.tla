----------------------------- MODULE CachedRecord -----------------------------
EXTENDS Naturals

CONSTANT MaxReads

VARIABLES state, held, limited, reads, cause, trigger

vars == <<state, held, limited, reads, cause, trigger>>

States == {"absent", "partial", "verified", "stale", "inaccessible",
           "confirmedRemoved"}

Causes == {"absentOrNotComplete", "changeEvidence", "localOperationEnd",
           "ownerRefresh"}

Answers == {"complete", "partial", "404", "413", "429", "other refusal"}

FreshnessLine == [
  absent |-> "No line; the thread view shows the hydration line.",
  partial |-> "Partly loaded",
  verified |-> "Synced HH:MM",
  stale |-> "Changed on the server; this copy is from HH:MM",
  inaccessible |-> "The server refused this chat at HH:MM",
  confirmedRemoved |-> "Removed on the server at HH:MM"]

ASSUME DOMAIN FreshnessLine = States

CauseMeaning == [
  absentOrNotComplete |-> "No stored body, or a stored body whose hash differs from its content (entry_is_complete).",
  changeEvidence |-> "A cheap read showed a change that no body read has applied (needs_detail_fetch).",
  localOperationEnd |-> "One read after the end of each turn of a send operation, and the polling rounds of SendOperation.",
  ownerRefresh |-> "Refresh, or Synchronize of the open chat."]

Actions == {"NewTrigger", "BodyRead", "CheapReadShowsChange",
            "RetryAfterPasses", "PatchAnswers404", "OwnerClears"}

Evidence == [
  NewTrigger |-> "A trigger of rule L8 or an owner action names this chat. Each trigger starts one body read at most. Elapsed time is no trigger: after a 429 the service waits for the Retry-After time and then for a new trigger, and the automatic retry of the export tool (rate_limit_sleep_seconds, max_rate_limit_retries) is not copied.",
  BodyRead |-> "A read of the full body. Complete gives verified; a part gives partial; 404 gives confirmedRemoved; 413 (conversation_length_exceeds_limit) and 429 change no state; another refusal gives inaccessible.",
  CheapReadShowsChange |-> "The index hash (id, title, create_time, update_time) of a list, project-list or batch entry differs from the stored entry, and the title or create time differs or update_time is newer (needs_detail_fetch). For an entry that only a project chat list gives, a newer update_time counts only when the stored index hash also differs from the hash of the stored body (sync_library calls needs_detail_fetch with check_update_time=False). A batch update_time that is newer than the list update_time counts, because the list value stays frozen while a turn runs (API). A change of project membership alone is no evidence: the replica moves the entry with no body read (relocate_entry). The same holds for a chat that a list read shows in the archived list or in the live list: the replica sets its archive flag with no body read. For a chat that the server refused or removed, the entry differs from the last list entry, and a chat with no stored body becomes absent. A stored chat whose id is in no page of a complete list read has no change evidence: of 2201 stored chats, 232 were in no page of the live list, the archived list and the project chat lists, and the batch call returned each of the 10 that were asked (LIVE, 2026-12-04).",
  RetryAfterPasses |-> "The Retry-After time of a 429 passes.",
  PatchAnswers404 |-> "A PATCH of the conversation answers 404. A stream_status of COMPLETE is not this evidence: it is also the answer for an id that does not exist (API).",
  OwnerClears |-> "The owner clears the local copy in Settings, Cache. The remote chat stays."]

ASSUME DOMAIN Evidence = Actions
ASSUME DOMAIN CauseMeaning = Causes

Init ==
  /\ state = "absent"
  /\ held = FALSE
  /\ limited = FALSE
  /\ reads = 0
  /\ cause = "none"
  /\ trigger = FALSE

CauseHolds(c) ==
  \/ c = "absentOrNotComplete" /\ state \in {"absent", "partial"}
  \/ c = "changeEvidence" /\ state = "stale"
  \/ c = "localOperationEnd"
  \/ c = "ownerRefresh"

NewTrigger ==
  /\ trigger' = TRUE
  /\ UNCHANGED <<state, held, limited, reads, cause>>

BodyRead(c, a) ==
  /\ trigger
  /\ trigger' = FALSE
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

CheapReadShowsChange ==
  /\ state \in {"verified", "inaccessible", "confirmedRemoved"}
  /\ state' = IF held THEN "stale" ELSE "absent"
  /\ UNCHANGED <<held, limited, reads, cause, trigger>>

RetryAfterPasses ==
  /\ limited
  /\ limited' = FALSE
  /\ UNCHANGED <<state, held, reads, cause, trigger>>

PatchAnswers404 ==
  /\ state' = "confirmedRemoved"
  /\ UNCHANGED <<held, limited, reads, cause, trigger>>

OwnerClears ==
  /\ state' = "absent"
  /\ held' = FALSE
  /\ UNCHANGED <<limited, reads, cause, trigger>>

Next ==
  \/ NewTrigger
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
  /\ trigger \in BOOLEAN

ShownCopyIsHeld == state \in {"partial", "verified", "stale"} => held

ReadHasCause ==
  [][reads' # reads =>
       /\ ~limited
       /\ cause' \in Causes
       /\ (cause' = "absentOrNotComplete" => state \in {"absent", "partial"})
       /\ (cause' = "changeEvidence" => state = "stale")]_vars

KeepsCopy == [][(held /\ ~held') => (state' = "absent" /\ reads' = reads)]_vars

TimeSetsNoState == [][(limited /\ ~limited') => state' = state]_vars

ReadNeedsTrigger == [][reads' # reads => (trigger /\ ~trigger')]_vars

TimeGivesNoTrigger == [][(limited /\ ~limited') => trigger' = trigger]_vars
==============================================================================
