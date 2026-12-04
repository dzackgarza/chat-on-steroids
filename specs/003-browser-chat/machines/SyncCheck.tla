------------------------------- MODULE SyncCheck -------------------------------
EXTENDS Naturals

CONSTANT MaxStale

VARIABLES phase, stale, everComplete, lastFailed, behind

vars == <<phase, stale, everComplete, lastFailed, behind>>

Phases == {"idle", "list", "batch", "bodies"}

PhaseMeaning == [
  idle |-> "No check runs. A check is the background list check, which starts at client start, at the end of a local operation and each 5 minutes (ui.md, rule L8), or a synchronization run of the whole list: the first synchronization at client start, or Synchronize of the list.",
  list |-> "The sidebar list pages of the background list check (machines/ListRead.tla, mode backgroundListCheck), or every list page and every project chat list of a synchronization run of the whole list. An entry that differs from the stored chat makes it stale (machines/CachedRecord.tla, CheapReadShowsChange).",
  batch |-> "In the background list check: one batch call with the ids of the chats that the interface opened in this service run, the 10 most recent. A newer update_time makes the chat stale, as for a list entry. This covers an open chat that the sidebar list pages do not hold, a project chat among them. A synchronization run of the whole list reads every list, so it makes no batch call and goes on at once.",
  bodies |-> "Body reads of the stale chats, cause changeEvidence, within the bounds of rule L5."]

Results == {"complete", "notComplete"}

ResultMeaning == [
  complete |-> "The list pages and the batch call answered, and the body reads left no chat stale. The replica keeps the time of the check.",
  notComplete |-> "A list page or the batch call did not answer 200, or a body read answered 429, or the bound of rule L5 ended the reads with stale chats left. The replica keeps the time of the check and its reason, and keeps the time of the last complete check."]

ASSUME DOMAIN PhaseMeaning = Phases
ASSUME DOMAIN ResultMeaning = Results

Warning == lastFailed \/ (everComplete /\ behind)

StatusLine ==
  CASE lastFailed /\ everComplete -> "Sync failed AGE; last complete sync AGE"
    [] lastFailed -> "Sync failed AGE; no sync has completed"
    [] ~everComplete -> "Not yet synced"
    [] behind -> "Last synced AGE; may be out of date"
    [] OTHER -> "Synced AGE"

StatusMeaning == [
  line |-> "A line at the foot of the sidebar. AGE is the age of the time: just now, N min ago, N h ago, or the date and time. Its title gives the time of the last complete check, the time and the reason of the last check that was not complete, and the interval of the check.",
  warning |-> "When Warning holds the line is in the warning colour, and the freshness line of a verified chat (machines/CachedRecord.tla) adds FreshnessNote."]

FreshnessNote == "sync behind, may be out of date"

Init ==
  /\ phase = "idle"
  /\ stale \in 0..MaxStale
  /\ everComplete \in BOOLEAN
  /\ lastFailed \in BOOLEAN
  /\ behind \in BOOLEAN
  /\ (behind => everComplete)

Start ==
  /\ phase = "idle"
  /\ phase' = "list"
  /\ UNCHANGED <<stale, everComplete, lastFailed, behind>>

EndNotComplete ==
  /\ phase' = "idle"
  /\ lastFailed' = TRUE
  /\ UNCHANGED <<stale, everComplete, behind>>

ListAnswers ==
  /\ phase = "list"
  /\ stale' \in stale..MaxStale
  /\ phase' = "batch"
  /\ UNCHANGED <<everComplete, lastFailed, behind>>

ListRefused ==
  /\ phase = "list"
  /\ EndNotComplete

BatchAnswers ==
  /\ phase = "batch"
  /\ stale' \in stale..MaxStale
  /\ phase' = "bodies"
  /\ UNCHANGED <<everComplete, lastFailed, behind>>

BatchRefused ==
  /\ phase = "batch"
  /\ EndNotComplete

BodyRead ==
  /\ phase = "bodies"
  /\ stale > 0
  /\ stale' = stale - 1
  /\ UNCHANGED <<phase, everComplete, lastFailed, behind>>

BodyReadsStop ==
  /\ phase = "bodies"
  /\ stale > 0
  /\ EndNotComplete

EndComplete ==
  /\ phase = "bodies"
  /\ stale = 0
  /\ phase' = "idle"
  /\ everComplete' = TRUE
  /\ lastFailed' = FALSE
  /\ behind' = FALSE
  /\ UNCHANGED stale

TwoIntervalsPass ==
  /\ everComplete
  /\ ~behind
  /\ behind' = TRUE
  /\ UNCHANGED <<phase, stale, everComplete, lastFailed>>

Next ==
  \/ Start
  \/ ListAnswers \/ ListRefused
  \/ BatchAnswers \/ BatchRefused
  \/ BodyRead \/ BodyReadsStop
  \/ EndComplete
  \/ TwoIntervalsPass

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ phase \in Phases
  /\ stale \in 0..MaxStale
  /\ everComplete \in BOOLEAN
  /\ lastFailed \in BOOLEAN
  /\ behind \in BOOLEAN

SyncedMeansCurrent ==
  StatusLine = "Synced AGE" => (everComplete /\ ~lastFailed /\ ~behind)

BehindNeedsCompleteCheck == behind => everComplete

CompleteLeavesNoStale ==
  [][(lastFailed' = FALSE /\ phase # "idle" /\ phase' = "idle") => stale = 0]_vars

FailureKeepsLastComplete == [][everComplete => everComplete']_vars

OnlyCompleteClearsWarning ==
  [][(Warning /\ ~Warning') => (phase = "bodies" /\ stale = 0 /\ phase' = "idle")]_vars
================================================================================
