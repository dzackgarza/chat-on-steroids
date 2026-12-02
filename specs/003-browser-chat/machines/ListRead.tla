------------------------------ MODULE ListRead ------------------------------
EXTENDS Naturals

CONSTANT MaxPages

VARIABLES mode, page, reads, lastFull, lastAllChanged, done

vars == <<mode, page, reads, lastFull, lastAllChanged, done>>

Modes == {"firstSynchronization", "backgroundListCheck"}

ModeMeaning == [
  firstSynchronization |-> "Every page of a list (sidebar list live and archived, then each project chat list), one page at a time with a pause of 0.5 s between pages. Trigger: the replica has no complete list, or Synchronize of the list or of a project. Source: EXP collect_index and sync_library.",
  backgroundListCheck |-> "Page 1 of the sidebar list, and a next page only by Continue. Trigger: client start; the end of a local operation. Source: EXP collect_index for the pages; NEW for the stop, because the replica holds the pages that collect_index reads again."]

ASSUME DOMAIN ModeMeaning = Modes

AnswerMeaning == [
  full |-> "The page has 100 entries, the page size of the request. A page with fewer entries is the last page (EXP collect_index).",
  allChanged |-> "Every entry of the page that is not pinned has change evidence or is absent from the replica (CachedRecord). Pinned chats come first in the sidebar list (API), so they are not counted."]

Continue(m, full, allChanged) ==
  IF m = "firstSynchronization" THEN full ELSE full /\ allChanged

Init ==
  /\ mode \in Modes
  /\ page = 1
  /\ reads = 0
  /\ lastFull = TRUE
  /\ lastAllChanged = TRUE
  /\ done = FALSE

ReadPage(full, allChanged) ==
  /\ ~done
  /\ reads' = reads + 1
  /\ lastFull' = full
  /\ lastAllChanged' = allChanged
  /\ IF Continue(mode, full, allChanged) /\ page < MaxPages
       THEN page' = page + 1 /\ done' = FALSE
       ELSE page' = page /\ done' = TRUE
  /\ UNCHANGED mode

Next == \E full \in BOOLEAN, allChanged \in BOOLEAN : ReadPage(full, allChanged)

Spec == Init /\ [][Next]_vars /\ WF_vars(Next)

TypeOK ==
  /\ mode \in Modes
  /\ page \in 1..MaxPages
  /\ reads \in 0..MaxPages
  /\ lastFull \in BOOLEAN
  /\ lastAllChanged \in BOOLEAN
  /\ done \in BOOLEAN

OnePageAtATime == reads \in {page - 1, page}

NextPageNeedsContinue ==
  [][page' # page => Continue(mode, lastFull', lastAllChanged')]_vars

CheckStopsAtKnownPage ==
  [][(mode = "backgroundListCheck" /\ ~lastAllChanged') => done']_vars

Ends == <>[]done
==============================================================================
