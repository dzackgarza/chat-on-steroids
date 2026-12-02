------------------------------ MODULE Mutation ------------------------------
EXTENDS TLC

VARIABLES kind, state, shown, mark

vars == <<kind, state, shown, mark>>

Kinds == {"rename", "archive", "unarchive", "pin", "unpin", "moveToProject",
          "removeFromProject", "delete", "projectNew", "projectRename",
          "projectDelete"}

ConfirmedByResponse == {"projectRename", "delete"}

Confirmation ==
  "rename" :> "The batch call shows the new title."
  @@ "archive" :> "The batch call shows is_archived true."
  @@ "unarchive" :> "The batch call shows is_archived false."
  @@ "pin" :> "The pins list holds the chat."
  @@ "unpin" :> "The pins list does not hold the chat."
  @@ "moveToProject" :> "Page 1 of the chat list of the target project holds the chat."
  @@ "removeFromProject" :> "The read that confirms it is not yet observed (T013)."
  @@ "delete" :> "The response of the delete request; its form is not yet observed (T013)."
  @@ "projectNew" :> "The read that confirms it is not yet observed (T013)."
  @@ "projectRename" :> "The response of the PATCH carries the changed project. The service first reads the project (gizmos/{id}), as the page does, so that the PATCH sends the current instructions, emoji and theme."
  @@ "projectDelete" :> "The read that confirms it is not yet observed (T013)."

ASSUME DOMAIN Confirmation = Kinds

States == {"pending", "accepted", "confirmed", "refused"}

Display == [
  pending |-> "The row shows the new value with a pending mark.",
  accepted |-> "The row shows the new value with a pending mark.",
  confirmed |-> "The row shows the new value.",
  refused |-> "The old value returns and the row shows the reason of the refusal."]

ASSUME DOMAIN Display = States

Actions == {"RequestRefused", "RequestAnswered", "ResponseConfirms",
            "CheapReadConfirms"}

Evidence == [
  RequestRefused |-> "The request of the row in the API write table answers a refusal.",
  RequestAnswered |-> "The request of the row in the API write table answers success. The service makes no body read.",
  ResponseConfirms |-> "For a kind of ConfirmedByResponse, the response of the request is the confirmation.",
  CheapReadConfirms |-> "One cheap read shows the new value (Confirmation). Terminal completion needs stored evidence (API, standalone driver boundary)."]

ASSUME DOMAIN Evidence = Actions

Init ==
  /\ kind \in Kinds
  /\ state = "pending"
  /\ shown = "new"
  /\ mark = TRUE

RequestRefused ==
  /\ state = "pending"
  /\ state' = "refused"
  /\ shown' = "old"
  /\ mark' = FALSE
  /\ UNCHANGED kind

RequestAnswered ==
  /\ state = "pending"
  /\ kind \notin ConfirmedByResponse
  /\ state' = "accepted"
  /\ UNCHANGED <<kind, shown, mark>>

ResponseConfirms ==
  /\ state = "pending"
  /\ kind \in ConfirmedByResponse
  /\ state' = "confirmed"
  /\ mark' = FALSE
  /\ UNCHANGED <<kind, shown>>

CheapReadConfirms ==
  /\ state = "accepted"
  /\ state' = "confirmed"
  /\ mark' = FALSE
  /\ UNCHANGED <<kind, shown>>

Next == RequestRefused \/ RequestAnswered \/ ResponseConfirms \/ CheapReadConfirms

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ kind \in Kinds
  /\ state \in States
  /\ shown \in {"old", "new"}
  /\ mark \in BOOLEAN

MarkWhileNotConfirmed == mark <=> state \in {"pending", "accepted"}

OldValueOnlyAfterRefusal == (shown = "old") <=> (state = "refused")

ConfirmedNeedsEvidence ==
  [][(state' = "confirmed" /\ state # "confirmed") =>
       \/ state = "accepted"
       \/ state = "pending" /\ kind \in ConfirmedByResponse]_vars
==============================================================================
